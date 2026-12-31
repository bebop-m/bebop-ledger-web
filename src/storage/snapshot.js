/* 快照协议（E1）：账本在 V3 里长什么样、怎样变成文字、怎样确认没有坏。
   账本按原文保存，不清洗、不改写、不认识的字段原样留着；清洗只发生在读模型载入内存时。
   版本 6 只比版本 5 多一个 ledgerInfo，旧字段的含义不变。 */
import { PORTFOLIO_SNAPSHOT_VERSION } from '../constants.js';

export const LEDGER_VERSION = PORTFOLIO_SNAPSHOT_VERSION + 1;
/* 能写的最新一代内容（J1）。记过期权的账本要由认得期权的程序来写，写法仍是版本 6。
   早先的 V3 读到它会当成“由更新的版本保存”，原样留着，不会存回一份少了合约的账。没记过期权的不受影响 */
export const OPTION_WRITER = LEDGER_VERSION + 1;
/* 又新一代（J4）：投资模型、决策记录和生活支出。只记过期权的仍是上一代，免得认得期权的程序也打不开 */
export const WRITER_VERSION = OPTION_WRITER + 1;
const some = (list) => Array.isArray(list) && list.length > 0;
const NOTED = ['investModels', 'decisions'];
const usesNotes = (snapshot) => NOTED.some((family) => some(snapshot?.[family])) || ['modelIds', 'decisionIds'].some((list) => some(snapshot?.recordTombstones?.[list])) || (some(snapshot?.cashFlows) && snapshot.cashFlows.some((item) => item?.use)) || (some(snapshot?.revisions) && snapshot.revisions.some((item) => NOTED.includes(item?.family) || (item?.family === 'cashFlows' && (item.before?.use || item.after?.use))));
export const usesOptions = (snapshot) => [snapshot?.options, snapshot?.recordTombstones?.optionIds].some((list) => Array.isArray(list) && list.length > 0) || (Array.isArray(snapshot?.revisions) && snapshot.revisions.some((item) => item?.family === 'options'));
/* 这份内容最低要哪一代程序来写 */
export const writerFor = (snapshot) => (usesNotes(snapshot) ? WRITER_VERSION : usesOptions(snapshot) ? OPTION_WRITER : LEDGER_VERSION);
/* 写明最低要求。只往上提，不往下降 */
export function withWriter(snapshot) {
  const need = writerFor(snapshot);
  return isRecord(snapshot.ledgerInfo) && !(snapshot.ledgerInfo.minWriterVersion >= need) ? { ...snapshot, ledgerInfo: { ...snapshot.ledgerInfo, minWriterVersion: need } } : snapshot;
}

/* 意外损坏的校验和，不防有意篡改。同步、不依赖 crypto.subtle（局域网预览没有它） */
export function checksum(text) {
  let [a, b] = [0xdeadbeef ^ text.length, 0x41c6ce57 ^ text.length];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [a, b].map((value) => (value >>> 0).toString(16).padStart(8, '0')).join('');
}

export const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/* JSON 会把 NaN 写成 null，把 undefined 和函数直接丢掉。写之前先找出来，返回第一处的位置 */
export function unsafePath(value, path = '') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : path || '/';
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) { const found = unsafePath(value[index], `${path}/${index}`); if (found) return found; }
    return null;
  }
  const plain = isRecord(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && typeof value.toJSON !== 'function';
  if (!plain) return path || '/';
  for (const key of Object.keys(value)) { const found = unsafePath(value[key], `${path}/${key}`); if (found) return found; }
  return null;
}

/* 旧账本升到版本 6。同一份来源升几次都一样，所以账本标识取自来源内容，不用随机数。
   version 留在 ledgerInfo.source 里，旧格式的迁移仍由读模型按字段判断。 */
export function upgradeSnapshot(snapshot, sourceText = JSON.stringify(snapshot)) {
  if (snapshot.version === LEDGER_VERSION) return snapshot;
  const mark = checksum(sourceText);
  return { ...snapshot, version: LEDGER_VERSION, ledgerInfo: { id: `lg_${mark}`, revision: 0, minWriterVersion: LEDGER_VERSION, source: { version: snapshot.version ?? null, checksum: mark }, savedAt: '' } };
}

/* 从零开始的账，现金从最早能记的那天算起，以后补记哪天的收支都算数 */
export const ALWAYS = '1990-01-01';
/* 一份空白的账。逐项写出来，不从出厂模板复制，也就不会带进示例持仓 */
export const blankSnapshot = (id) => ({
  type: 'portfolio-snapshot', version: LEDGER_VERSION, holdings: [], quotes: {}, rates: {}, nextId: 1, showAmounts: true, activePage: 'home',
  dividendCalendarBucket: 'all', activeDividendMonth: null, activeAnnualYear: null, sortField: 'marketValueCny', sortDirection: 'desc', legendExpanded: false,
  liabilityCny: 0, currentCashCny: 0, currentCashAsOfDate: ALWAYS, positionOpeningDate: '',
  dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [],
  dividendLedgerIgnored: [], dividendLedgerTombstones: [], recordTombstones: { cashFlowIds: [], tradeIds: [], ipoRoundIds: [], holdingSymbols: [], holdingDeletes: [] },
  lastUpdatedAt: '', ledgerInfo: { id, revision: 0, minWriterVersion: LEDGER_VERSION, source: { version: null, checksum: '' }, savedAt: '' }
});

/* 这一份能不能由现在的程序读写。newer 表示由更新的版本保存，只能原样留着 */
export function versionState(snapshot) {
  if (!isRecord(snapshot)) return 'damaged';
  const { version, ledgerInfo } = snapshot;
  // 停写过的账本带着 sealed，不论写明的是哪一代，都不能再写
  if (version > LEDGER_VERSION || (isRecord(ledgerInfo) && (ledgerInfo.minWriterVersion > WRITER_VERSION || isRecord(ledgerInfo.sealed)))) return 'future';
  return version === LEDGER_VERSION && isRecord(ledgerInfo) && typeof ledgerInfo.id === 'string' && ledgerInfo.id && Array.isArray(snapshot.holdings) ? 'ok' : 'damaged';
}
