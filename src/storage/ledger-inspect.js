/* 只读判别一份账本原文，不改动、不修复、不落库。
   旧版 restoreState 遇到读不懂的内容会退回出厂模板，用户看到的是一份假账本；
   这里把每种情况分开说清，读不懂就停在原文，由上层决定怎么展示。 */
import { DEFAULT_HOLDINGS, PORTFOLIO_SNAPSHOT_VERSION } from '../constants.js';
import {
  formatDateLabel, normalizeSymbol, safeNumber, sanitizeCashFlowEntry, sanitizeDailySnapshotEntry,
  sanitizeDividendLedgerEntry, sanitizeHolding, sanitizeIpoRoundEntry, sanitizeTradeEntry,
  sanitizeYearlyArchiveEntry, sanitizeYearlyHoldingsEntry, sanitizeYearlyManualEntry
} from '../utils.js';
import { cleanDecision, cleanModel } from '../selectors/decisions.js';
import { cleanOption } from '../selectors/options.js';

/* 记录族：字段名 → [中文名, 清洗函数, 唯一键]。清洗返回 null 的条目旧版会静默丢弃。 */
export const RECORD_FAMILIES = {
  holdings: ['持仓', sanitizeHolding, null],
  trades: ['交易', sanitizeTradeEntry, 'id'],
  cashFlows: ['出入金', sanitizeCashFlowEntry, 'id'],
  ipoRounds: ['打新', sanitizeIpoRoundEntry, 'id'],
  options: ['期权', cleanOption, 'id'],
  investModels: ['投资模型', cleanModel, 'id'],
  decisions: ['决策记录', cleanDecision, 'id'],
  dividendLedger: ['股息台账', sanitizeDividendLedgerEntry, 'id'],
  dailySnapshots: ['每日快照', sanitizeDailySnapshotEntry, 'date'],
  yearlyManual: ['年度回填', sanitizeYearlyManualEntry, 'year'],
  yearlyArchives: ['年度归档', sanitizeYearlyArchiveEntry, 'year'],
  yearlyHoldings: ['年度持仓', sanitizeYearlyHoldingsEntry, 'year']
};

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const rows = (snapshot, key) => (Array.isArray(snapshot[key]) ? snapshot[key] : []);

function hasTombstones(snapshot) {
  const marks = isRecord(snapshot.recordTombstones) ? snapshot.recordTombstones : {};
  return Object.values(marks).some((list) => Array.isArray(list) && list.length)
    || rows(snapshot, 'dividendLedgerIgnored').length > 0
    || rows(snapshot, 'dividendLedgerTombstones').length > 0;
}

/* 出厂模板：持仓与模板逐只相同，且没有任何用户动过的痕迹。
   自动结算写下的每日快照、年度持仓不算用户痕迹，否则模板跑过一天就认不出来了。 */
function isFactoryTemplate(snapshot) {
  const holdings = rows(snapshot, 'holdings');
  return holdings.length === DEFAULT_HOLDINGS.length
    && holdings.every((item, index) => isRecord(item)
      && normalizeSymbol(item.symbol) === DEFAULT_HOLDINGS[index].symbol
      && safeNumber(item.quantity, 0) === DEFAULT_HOLDINGS[index].quantity
      && !item.updatedAt && !item.createdAt)
    && !['trades', 'cashFlows', 'ipoRounds', 'options', 'investModels', 'decisions', 'yearlyManual'].some((key) => rows(snapshot, key).length)
    && !hasTombstones(snapshot)
    && (snapshot.currentCashCny === null || snapshot.currentCashCny === undefined)
    && safeNumber(snapshot.liabilityCny, 0) === 0;
}

function hasEffectiveShares(snapshot) {
  const opening = formatDateLabel(snapshot.positionOpeningDate || snapshot.openingDate);
  const shares = new Map();
  const add = (symbol, value) => shares.set(symbol, safeNumber(shares.get(symbol), 0) + value);
  rows(snapshot, 'holdings').forEach((item) => {
    if (isRecord(item)) add(normalizeSymbol(item.symbol), safeNumber(item.quantity ?? item.shares, 0));
  });
  rows(snapshot, 'trades').map(sanitizeTradeEntry).filter(Boolean).forEach((trade) => {
    if (opening && trade.date >= opening) add(trade.symbol, trade.side === 'sell' ? -trade.shares : trade.shares);
  });
  return [...shares.values()].some((value) => value > 0.000001);
}

function classify(snapshot) {
  if (isFactoryTemplate(snapshot)) return 'template';
  if (hasEffectiveShares(snapshot)) return 'ledger';
  const hasCash = snapshot.currentCashCny !== null && snapshot.currentCashCny !== undefined;
  const hasHistory = ['trades', 'dividendLedger', 'ipoRounds', 'options', 'investModels', 'decisions', 'cashFlows', 'yearlyManual', 'yearlyArchives']
    .some((key) => rows(snapshot, key).length);
  if (hasCash) return 'cash-only';
  return hasHistory || hasTombstones(snapshot) || safeNumber(snapshot.liabilityCny, 0) > 0 ? 'ledger' : 'empty';
}

const failed = (status, code, message, version = null) => ({
  status, kind: null, version, issues: [{ code, message }], counts: {}, dropped: {}, snapshot: null
});

/* status：ok 可以打开；absent 没有存档；damaged 读不懂；future 版本比当前新。
   只有 ok 带 snapshot，其余一律不给上层可用的数据，避免误当成空账。 */
export function inspectLedger(raw, { supported = PORTFOLIO_SNAPSHOT_VERSION } = {}) {
  if (raw === null || raw === undefined) return failed('absent', 'absent', '这里没有账本');
  let snapshot;
  try { snapshot = JSON.parse(raw); }
  catch { return failed('damaged', 'invalid-json', '内容不完整，无法解析'); }
  if (!isRecord(snapshot)) return failed('damaged', 'not-a-ledger', '内容不是账本');

  const hasVersion = snapshot.version !== undefined && snapshot.version !== null;
  const version = hasVersion && Number.isInteger(snapshot.version) && snapshot.version > 0 ? snapshot.version : null;
  if (hasVersion && version === null) return failed('damaged', 'invalid-version', '版本号无法识别');
  if (version > supported) {
    return failed('future', 'future-version', `账本版本 ${version} 高于当前支持的 ${supported}`, version);
  }
  if (!Array.isArray(snapshot.holdings)) return failed('damaged', 'holdings-missing', '缺少持仓列表', version);
  const malformed = Object.keys(RECORD_FAMILIES)
    .filter((key) => snapshot[key] !== undefined && !Array.isArray(snapshot[key]));
  if (malformed.length) {
    return failed('damaged', 'family-malformed', `${malformed.map((key) => RECORD_FAMILIES[key][0]).join('、')}的格式不对`, version);
  }

  const issues = [];
  if (version === null) issues.push({ code: 'version-missing', message: '没有版本号，按旧格式读取' });
  else if (version < PORTFOLIO_SNAPSHOT_VERSION) issues.push({ code: 'version-old', message: `旧格式，版本 ${version}` });
  if (!isRecord(snapshot.rates)) issues.push({ code: 'rates-missing', message: '没有保存汇率' });

  const counts = {};
  const dropped = {};
  Object.entries(RECORD_FAMILIES).forEach(([key, [label, sanitize, idKey]]) => {
    const list = rows(snapshot, key);
    const kept = list.map((item, index) => sanitize(item, index)).filter(Boolean);
    counts[key] = list.length;
    if (kept.length < list.length) {
      dropped[key] = list.length - kept.length;
      issues.push({ code: 'records-unreadable', message: `${label}有 ${dropped[key]} 条读不出来` });
    }
    if (idKey && new Set(kept.map((item) => item[idKey])).size < kept.length) {
      issues.push({ code: 'records-duplicate', message: `${label}有重复记录` });
    }
  });
  return { status: 'ok', kind: classify(snapshot), version, issues, counts, dropped, snapshot };
}
