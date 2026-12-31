/* 子进程入口：在干净进程里读一份账本，输出摊平后的字段。
   参数 old|new 与源码目录；标准输入为 { raw, market, today }。
   旧侧刻意不使用新读模型的任何代码，直接走旧版恢复流程并从旧计算结果取数。 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installFixedClock } from '../../../src/app/fixed-clock.js';
import { flattenView, originalDeletions, putKeyed } from './fields.mjs';

const [side, srcDir] = process.argv.slice(2);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { raw, market, today } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
installFixedClock(today, { frozen: true });

let stored = raw;
globalThis.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage = { getItem: (key) => (key === 'bopup-ledger-web-state' ? stored : null), setItem: (key, value) => { if (key === 'bopup-ledger-web-state') stored = value; }, removeItem() {} };
const load = (name) => import(pathToFileURL(join(srcDir, name)).href);

/* 每条记录一个摘要，金额与内容不进报告。时间戳类字段在固定时钟下两侧相同。 */
const canonical = (value) => (Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value));
/* 删除标记是集合，先后顺序没有含义 */
const MARKS = ['recordTombstones', 'dividendLedgerIgnored', 'dividendLedgerTombstones'];
const sorted = (items) => items.map((item) => [canonical(item), item]).sort(([a], [b]) => (a < b ? -1 : Number(a > b))).map(([, item]) => item);
const sortMarks = (key, value) => (!MARKS.includes(key) ? value
  : Array.isArray(value) ? sorted(value) : Object.fromEntries(Object.entries(value).map(([name, items]) => [name, sorted(items)])));
function recordDigests(snapshot) {
  const keys = { holdings: 'symbol', trades: 'id', cashFlows: 'id', ipoRounds: 'id', dividendLedger: 'id', dailySnapshots: 'date', yearlyManual: 'year', yearlyArchives: 'year', yearlyHoldings: 'year' };
  const fields = {};
  const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, 16);
  // 存档里没有单独列出的字段也一律比，新增字段不必记得来这里登记。行情是输入，不是账本
  Object.keys(snapshot).filter((key) => !(key in keys) && key !== 'quotes').forEach((key) => { fields[`snapshotFields/${key}`] = snapshot[key] === undefined ? null : digest(sortMarks(key, snapshot[key])); });
  Object.entries(keys).forEach(([family, id]) => {
    fields[`records/${family}/count`] = snapshot[family].length;
    snapshot[family].forEach((item, index) => {
      const path = `records/${family}/${item[id] ?? index}`;
      fields[path in fields ? `${path}#${index}` : path] = digest(item);
    });
  });
  return fields;
}

async function readNew() {
  const { openLedger } = await load('selectors/read-model.js');
  const { inspection, view } = openLedger(raw, { market, today: new Date() });
  if (!view) return flattenView(inspection, null);
  const { getPersistedSnapshot } = await load('state.js');
  return { ...flattenView(inspection, view), ...originalDeletions(raw), ...recordDigests(getPersistedSnapshot()) };
}

/* 每家卖出过的公司，旧版自己算出的已实现盈亏与完整标记，以及卖出的股份有没有成本。
   旧汇总会丢掉盈亏为 0 的已清仓公司。临时补一笔 1 股买入让它留在汇总里，
   买入不影响已实现盈亏，于是能拿到旧版的原始结论，而不必在这里另写一套算法。 */
function closingEvidence(S, C, summary) {
  const { state } = S;
  const fields = {};
  const actual = state.trades;
  const listed = new Set(summary.positions.map((item) => item.symbol));
  [...new Set(actual.map((item) => item.symbol))].forEach((symbol) => {
    const mine = actual.filter((item) => item.symbol === symbol).sort((a, b) => `${a.date}|${a.createdAt}|${a.id}`.localeCompare(`${b.date}|${b.createdAt}|${b.id}`));
    if (!mine.some((item) => item.side === 'sell') && listed.has(symbol)) return;
    let unknownLeft = state.holdings.find((item) => item.symbol === symbol)?.quantity || 0;
    let known = 0;
    mine.filter((item) => item.side === 'sell').forEach((item) => { const out = Math.min(unknownLeft, item.shares); unknownLeft -= out; known += item.shares - out; });
    state.trades = [...actual, { ...mine[0], id: 'zz-probe', side: 'buy', date: '9999-12-31', shares: 1, price: 1, feeCny: 0 }];
    S.invalidateComputeCache();
    const row = C.computeTradeSummary().positions.find((item) => item.symbol === symbol);
    Object.entries({ omitted: !listed.has(symbol), closed: row.shares === 1, realizedPnlCny: row.realizedPnlCny, complete: row.realizedPnlComplete, someKnown: known > 0.000001 })
      .forEach(([key, value]) => { fields[`evidence/positions/${symbol}/${key}`] = value; });
  });
  state.trades = actual;
  S.invalidateComputeCache();
  return fields;
}

async function readOld() {
  const S = await load('state.js');
  const C = await load('compute.js');
  const { settleRevenueData } = await load('revenue.js');
  const { computeYearAnnals } = await load('annals.js');
  const { mergeQuotes, roundMoney, safeNumber } = await load('utils.js');
  const { state } = S;
  const list = (values) => [...values].map(String).sort().join(',');

  // 与旧版 main.js 的启动顺序一致：模板 → 恢复 → 自愈 → 行情 → 结算
  S.applySnapshot(S.createDefaultSnapshot());
  const restored = S.restoreState();
  if (S.migrateIpoTradesToRounds() + S.pruneOrphanHoldings() + S.pruneIgnoredDividendLedgerRows() > 0) S.saveState();
  S.invalidateComputeCache();
  if (market && market.rates) state.rates = { CNY: 1, USD: safeNumber(market.rates.USD, state.rates.USD), HKD: safeNumber(market.rates.HKD, state.rates.HKD) };
  if (market && market.quotes) state.quotes = mergeQuotes(state.quotes, market.quotes);
  settleRevenueData(new Date());
  S.saveState();
  const fields = { 'inspect/status': restored ? 'ok' : 'template-fallback' };
  if (!restored) return fields;

  const sum = C.computeHoldings();
  const put = (prefix, values) => Object.entries(values).forEach(([key, value]) => { fields[`${prefix}/${key}`] = value; });
  put('totals', {
    netCny: roundMoney(sum.netMarketValueCny), stockCny: roundMoney(sum.totalMarketValueCny), cashCny: sum.cashBalanceCny,
    cashAsOfDate: state.currentCashAsOfDate || null, inTransitCny: sum.ipoInTransitCny,
    liabilityCny: roundMoney(state.liabilityCny), dailyPnlCny: roundMoney(sum.totalDailyPnlCny)
  });
  fields['holdings/count'] = sum.holdings.length;
  sum.holdings.forEach((item) => put(`holdings/${item.symbol}`, {
    name: item.name, bucket: item.bucket, currency: item.currency, shares: item.quantity, price: safeNumber(item.price, 0),
    marketValueCny: roundMoney(item.marketValueCny), dailyPnlCny: roundMoney(item.dailyPnlCny),
    netAssetWeight: item.netAssetWeight, fxRate: item.fxRate, taxRateKnown: item.taxRateKnown,
    dividendPerShareCny: item.effectiveDividendPerShareTtm * item.fxRate, yieldRate: item.currentYield, annualDividendCny: roundMoney(item.netAnnualDividendCny)
  }));
  sum.holdings.forEach((item) => { fields[`evidence/dividends/${item.symbol}/missing`] = item.dividendStatus === 'missing' && !(item.effectiveDividendPerShareTtm > 0) && (item.dividendSource === 'cache' || !item.dividendUpdatedAt || Boolean(item.dividendFetchError)); });
  // 到账时是否已经清仓：用旧版的按日持股，另看之前有没有卖出
  const lateOn = (symbol, date) => C.getEffectiveHoldingQuantityAtDate(symbol, date) < 0.000001 && state.trades.some((item) => item.symbol === symbol && item.side === 'sell' && item.date < date) && !state.trades.some((item) => item.symbol === symbol && item.side === 'sell' && item.date === date);
  fields.openingDate = state.positionOpeningDate || null;
  const opened = state.holdings.filter((item) => item.quantity > 0.000001);
  fields['openings/count'] = opened.length;
  opened.forEach((item) => { fields[`openings/${item.symbol}/shares`] = item.quantity; });
  const calendar = C.computeDividendCalendar(new Date(), 'all');
  put('dividends', calendar.metrics);
  fields['payouts/count'] = calendar.allDetails.length;
  calendar.allDetails.forEach((item) => put(`payouts/${item.sourceId}`, {
    symbol: item.symbol, status: item.status, bucket: item.bucket === 'income' ? 'income' : 'core', exDate: item.exDate, payDate: item.payDate, shares: item.shares, netCny: item.netCny,
    amountPerShare: item.amountPerShare, currency: item.currency, late: item.status === 'received' && lateOn(item.symbol, item.payDate)
  }));
  // 去年的逐笔派息，直接从旧台账取
  const lastYear = String(new Date().getFullYear() - 1);
  const past = C.getNormalizedDividendLedgerEntries().map((entry) => [entry, C.getLedgerCalendarDate(entry).date || entry.exDate || '']).filter(([entry, date]) => date.startsWith(lastYear)
    // 开始记账以前、按当前持股倒推又没确认的，不是收款
    && !(entry.confirmed !== true && entry.sharesSource === 'current' && state.positionOpeningDate && entry.exDate < state.positionOpeningDate));
  fields['pastPayouts/count'] = past.length;
  past.forEach(([entry, date]) => put(`pastPayouts/${entry.sourceId}`, { symbol: entry.symbol, bucket: entry.bucket === 'income' ? 'income' : 'core', status: entry.confirmed === true ? 'received' : 'due', exDate: entry.exDate, payDate: date, shares: entry.shares, netCny: roundMoney(C.getLedgerNetCny(entry)), amountPerShare: entry.amountPerShare, currency: entry.currency, late: entry.confirmed === true && lateOn(entry.symbol, date) }));
  const receipts = C.computeDividendRecords().records;
  fields['receipts/count'] = receipts.length;
  receipts.forEach((item) => put(`receipts/${item.id}`, { symbol: item.symbol, date: item.date, shares: item.shares, amountCny: item.amountCny, sourceId: item.sourceId, exDate: item.exDate, amountPerShare: item.amountPerShare, currency: item.currency, late: lateOn(item.symbol, item.date) }));
  const flows = C.computeCashFlowRecords().records;
  fields['cashFlows/count'] = flows.length;
  flows.forEach((item) => put(`cashFlows/${item.id}`, { date: item.date, signedCny: item.signedCny, note: String(item.note || '').trim() }));
  const trades = C.computeTradeSummary();
  fields['trades/count'] = trades.records.length;
  trades.records.forEach((item) => put(`trades/${item.id}`, {
    date: item.date, symbol: item.symbol, side: item.side, shares: item.shares, cashImpactCny: item.cashImpactCny, bucket: item.bucket === 'income' ? 'income' : 'core',
    price: item.price, currency: item.currency, fxRate: item.fxRate, feeCny: item.feeCny
  }));
  fields['positions/count'] = trades.positions.length;
  trades.positions.forEach((item) => put(`positions/${item.symbol}`, {
    shares: item.shares, unknownCostShares: item.unknownCostShares, costCny: item.costCny,
    realizedPnlCny: item.realizedPnlCny, realizedPnlComplete: item.realizedPnlComplete
  }));
  Object.assign(fields, closingEvidence(S, C, trades));
  // 已清仓：按旧持仓剩余股数和旧成交逐家核对，不经过新版的汇总
  const gone = [...new Set(trades.records.map((item) => item.symbol))].filter((symbol) => fields[`evidence/positions/${symbol}/closed`] && !sum.holdings.some((item) => item.symbol === symbol && item.quantity > 0.000001));
  fields['closed/count'] = gone.length;
  gone.forEach((symbol) => {
    const closedOn = trades.records.filter((item) => item.symbol === symbol && item.side === 'sell').map((item) => item.date).sort().at(-1);
    const mine = receipts.filter((item) => item.symbol === symbol);
    const total = (items) => roundMoney(items.reduce((amount, item) => amount + item.amountCny, 0));
    put(`closed/${symbol}`, {
      closedOn, receivedCny: total(mine), receivedAfterCny: total(mine.filter((item) => item.date > closedOn)),
      totalReturnCny: fields[`evidence/positions/${symbol}/complete`] ? roundMoney(fields[`evidence/positions/${symbol}/realizedPnlCny`] + total(mine)) : null
    });
  });
  const ipo = C.computeIpoRounds().rounds;
  fields['ipoRounds/count'] = ipo.length;
  // 旧版没有单列费用，费用一律是空的
  ipo.forEach((item) => {
    put(`ipoRounds/${item.id}`, {
      name: item.name, remainingShares: item.remainingShares, remainingCostCny: item.remainingCostCny, realizedPnlCny: item.realizedPnlCny, isOpen: item.isOpen,
      buyDate: item.buyDate, shares: item.shares, soldShares: item.soldShares, price: item.costPerShare, feeCny: null, costCny: item.costCny, note: item.note
    });
    putKeyed(fields, `ipoRounds/${item.id}/sells`, item.sells.map((sell) => ({ id: sell.id, date: sell.date, shares: sell.shares, price: sell.price, feeCny: null, netCny: sell.proceedsCny, costCny: roundMoney(sell.shares * item.costPerShare), realizedPnlCny: sell.realizedPnlCny })), 'id');
  });
  const years = C.computeIncomeSummary(new Date(), { filterKey: 'all' }).rows;
  fields['years/count'] = years.length;
  years.forEach((row) => {
    const annals = computeYearAnnals(row.year);
    put(`years/${row.year}`, {
      dividendCny: row.dividendCny, netInflowCny: row.netInflowCny, capitalReturnCny: row.capitalReturnCny, capitalReturnRate: row.capitalReturnRate,
      yearStartNetCny: row.yearStartNetCny, yearEndNetCny: row.yearEndNetCny, hasManualBackfill: row.hasManualBackfill,
      tradePnlCny: annals ? roundMoney(annals.realizedPnlCny) : null, ipoPnlCny: annals ? roundMoney(annals.ipoRealizedPnlCny) : null
    });
    put(`years/${row.year}/sources`, row.fieldSources);
  });
  const marks = state.recordTombstones;
  put('deletions', {
    tradeIds: list(marks.tradeIds), cashFlowIds: list(marks.cashFlowIds), ipoRoundIds: list(marks.ipoRoundIds || []),
    holdingSymbols: list(marks.holdingSymbols), dividendSourceIds: list(state.dividendLedgerIgnored)
  });
  putKeyed(fields, 'deletions/holdingDeletes', marks.holdingDeletes, 'symbol');
  putKeyed(fields, 'deletions/dividendTombstones', state.dividendLedgerTombstones, 'sourceId');
  put('snapshots', { count: state.dailySnapshots.length, dates: list(state.dailySnapshots.map((item) => item.date)) });
  return { ...fields, ...originalDeletions(raw), ...recordDigests(S.getPersistedSnapshot()) };
}

const fields = side === 'old' ? await readOld() : await readNew();
process.stdout.write(JSON.stringify(fields));
