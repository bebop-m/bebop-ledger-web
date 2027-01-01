/* V3 读模型：在现有计算之上组合视图，不写存储，也不另立一套收益账。
   数值沿用旧版计算；旧版把「不知道」当 0 的地方，这里给出 null 并注明原因。
   仅依赖 state 与计算模块，不得引入 main / render / modal / network / sync。 */
import { adjustmentsOf } from './activity.js';
import { state, applySnapshot, invalidateComputeCache, migrateIpoTradesToRounds, pruneIgnoredDividendLedgerRows, pruneOrphanHoldings } from '../state.js';
import {
  computeCashFlowRecords, computeDividendRecords, computeHoldings,
  computeIncomeSummary, getEffectiveHoldingQuantityAtDate, getIpoBuyCashImpactCny, getIpoSellCashImpactCny, getLedgerCalendarDate, getLedgerNetCny, getNormalizedDividendLedgerEntries, inferQuote, isCashModelActive, validateTradeInventory
} from '../compute.js';
import { settleRevenueData } from '../revenue.js';
import { computeYearAnnals } from '../annals.js';
import { DEFAULT_RATES } from '../constants.js';
import { canonicalDividendSourceId, formatLocalDate, mergeQuotes, normalizeQuoteDividends, normalizeSymbol, resolveQuoteCurrency, roundMoney, safeNumber, sanitizeYearlyManualEntry } from '../utils.js';
import { inspectLedger } from '../storage/ledger-inspect.js';
import { ASKS, STALE_DAYS, buildHistory, daysBetween, positive, settledCny, unsettled } from './history.js';
import { buildReports } from './reports.js';
import { buildBusiness } from './business.js';
import { buildSources, dividendKnown, laggingOn, quotedAt, quotedOn, seenDay, tradeDays, tradedDay, valuedDay } from './sources.js';
import { getDividendChangeReview } from '../diagnostics.js';
import { yearlyPerShare } from './company.js';
import { closedCompanies, lateReceipts, pastPayouts } from './dividends.js';
import { dividendCalendar, dividendTotals, rateOn, refreshWaiting, setAsideGone, taxOf, byHand } from './arrivals.js';
import { ipoRounds, ipoYear, readRounds, settleOldMarks } from './ipo.js';
import { chained, covered, optionMoves, optionViews, optionsOwed, readOptions } from './options.js';
import { buildLong } from './long.js';
import { taxHistory } from './tax-then.js';
import { buildReturns } from './returns.js';
import { buildContribution } from './contribution.js';
import { buildChange } from './change.js';
import { createPriceBook } from './prices.js';
import { readBenchmark } from './benchmark.js';
import { yearBook } from './year-book.js';
import { yearlyEntries } from './yearly.js';
import { birthsOf, decisionsOf, modelVersions } from './decisions.js';
import { earlyOnly, isEarly, readOpeningCosts, tradeSummary, withCosts } from './costs.js';

const EPSILON = 0.000001;

/* 打开账本：判别 → 载入内存 → 接行情 → 结算。读不懂时 view 为 null，不退回模板。 */
export function openLedger(raw, { market = null, reports = null, fundamentals = null, prices = null, benchmark = null, today = new Date(), supported } = {}) {
  const inspection = inspectLedger(raw, { supported });
  if (inspection.status !== 'ok') return { inspection, view: null };
  const feed = load(inspection.snapshot, market, today);
  return { inspection, view: buildView({ feed, reports, fundamentals, prices, benchmark, original: inspection.snapshot, today }) };
}
function load(snapshot, market, today) {
  const feed = readFeed(market, snapshot.rates);
  loadIntoMemory(snapshot, feed);
  state.optionsOn = formatLocalDate(today);
  const own = setAsideGone();
  settleRevenueData(today);
  feed.notices = refreshWaiting(formatLocalDate(today), { ...own, snapshot, updatedAt: feed.updatedAt });
  invalidateComputeCache();
  return feed;
}

/* 临时换上另一份账本算点东西，算完换回来。试算走的载入和结算与打开账本是同一套，
   所以试算出来的数，就是真正入账后页面上的数。work 里可以随意改内存，出来就还原。
   yearly 是只有年度回填不同时用的：派息、归档和持仓都不看它，不必重新结算，换上新的几条就行 */
export function withLedger(snapshot, { market = null, today = new Date(), reuse = false, yearly = null }, work) {
  const kept = { ...state };
  try {
    const feed = reuse ? loadOnce(snapshot, market, today) : load(snapshot, market, today);
    if (yearly) { state.yearlyManual = yearly.map(sanitizeYearlyManualEntry).filter(Boolean); invalidateComputeCache(); }
    return work(feed);
  } finally { Object.assign(state, kept); invalidateComputeCache(); }
}

/* 边填边算时，“改之前”那份账每次都一样，结算过一次就记住。换了账本、行情或日期就重算。
   用它的人只能给 state 的字段换新值，不能改里面的记录 */
let settled = null;
function loadOnce(snapshot, market, today) {
  const day = formatLocalDate(today);
  if (settled?.snapshot === snapshot && settled.market === market && settled.day === day) { Object.assign(state, settled.state); invalidateComputeCache(); return settled.feed; }
  const feed = load(snapshot, market, today);
  settled = { snapshot, market, day, feed, state: { ...state } };
  return feed;
}

/* 看一眼另一份账是什么样，不动正在用的这份（G3） */
export const previewOf = (snapshot, { market = null, reports = null, fundamentals = null, prices = null, benchmark = null, today = new Date() } = {}) =>
  withLedger(snapshot, { market, today }, (feed) => buildView({ feed, reports, fundamentals, prices, benchmark, original: snapshot, today }));

/* 一只持仓的市值、年股息、成本和浮动盈亏。算不出的给 null，和持仓页同一个规则 */
function figuresOf(symbol, summary, position) {
  const item = summary.holdings.find((one) => one.symbol === symbol);
  if (!item || item.quantity <= EPSILON) return { averageCostCny: null, valueCny: 0, annualCny: 0, unrealizedCny: null };
  const priced = safeNumber(item.price, 0) > 0;
  const known = Boolean(position) && Math.abs(position.shares - item.quantity) < EPSILON && position.unknownCostShares <= EPSILON;
  return {
    averageCostCny: known ? position.averageCostCny : null, valueCny: priced ? roundMoney(item.marketValueCny) : null,
    annualCny: dividendKnown(item, item.effectiveDividendPerShareTtm) ? roundMoney(item.netAnnualDividendCny) : null, unrealizedCny: known && priced ? position.unrealizedPnlCny : null
  };
}

/* 没了结的期权现在欠多少。旧版的合计不认识它，净资产在这里减，只减一次 */
/* 合约现在的样子，连同备兑差几股、展期前后是哪几张、正股现在的报价 */
const contracts = (today) => chained(covered(optionViews(state.options, { today, rateOf: (currency) => safeNumber(state.rates[currency], 0) }), getEffectiveHoldingQuantityAtDate))
  .map((item) => ({ ...item, stock: { price: positive(state.quotes[item.symbol]?.price), currency: resolveQuoteCurrency(inferQuote(item.symbol), item.symbol) } }));
const owedNow = () => (state.options.length ? optionsOwed(state.options, state.optionsOn, (currency) => safeNumber(state.rates[currency], 0)) : 0);

/* 一笔记录会牵动的几个数。取法与 buildView 相同，不另写公式 */
export function measure({ symbols = [], year = 0, today = '', dividendYears = null, round = '', account = false, option = '', rolled = '' }) {
  const summary = computeHoldings();
  const trades = tradeSummary();
  const positions = positionsWithClosed(trades);
  return {
    cashCny: isCashModelActive() ? summary.cashBalanceCny : null,
    symbols: Object.fromEntries(symbols.map((symbol) => {
      const position = positions.find((item) => item.symbol === symbol);
      return [symbol, { shares: getEffectiveHoldingQuantityAtDate(symbol), realizedCny: position ? position.realizedPnlCny : 0, realizedComplete: position ? position.realizedPnlComplete : true, ...figuresOf(symbol, summary, position && { ...position, ...trades.positions.find((item) => item.symbol === symbol) }), ...(trades.starts.get(symbol)?.early ? { early: { opening: trades.starts.get(symbol).opening, recorded: trades.starts.get(symbol).recorded, unknown: trades.starts.get(symbol).unknown } } : {}) }];
    })),
    netInflowCny: year ? computeCashFlowRecords(year).netInflowCny : null,
    ...(round ? { round: ipoRounds().find((item) => item.id === round) || null } : {}),
    ...(option ? { option: contracts(state.optionsOn).find((item) => item.id === option) || null } : {}),
    ...(rolled ? { rolled: contracts(state.optionsOn).find((item) => item.id === rolled) || null } : {}),
    ...(account ? { netCny: summary.holdings.some((item) => item.quantity > EPSILON && !(safeNumber(item.price, 0) > 0)) ? null : roundMoney(summary.netMarketValueCny - owedNow()), liabilityCny: roundMoney(state.liabilityCny) } : {}),
    ...(dividendYears ? { dividends: dividendTotals(today, dividendYears) } : {})
  };
}

/* 逐年与记录以来的收益，和历程页是同一次计算。只在 withLedger 里用。
   改之前那份账边填边算时每次都一样，算过一次就记住 */
let figured = null;
export function returnsOf(snapshot, feed, { prices = null, today }) {
  const day = formatLocalDate(today);
  if (figured && figured.snapshot === snapshot && figured.feed === feed && figured.prices === prices && figured.day === day) return figured.returns;
  const { returns } = buildView({ feed, prices, original: snapshot, today });
  if (settled?.snapshot === snapshot && settled.feed === feed) figured = { snapshot, feed, prices, day, returns };
  return returns;
}

/* 先把这次行情整理一遍再用。空值、0 和负数都不算取到，数值和来源在这里一起定下来，
   后面折算用的、页面写的是同一个。汇率：本次行情 > 账本所存 > 出厂默认，默认值不是真实汇率。 */
function readFeed(market, ledgerRates) {
  const quotes = new Map();
  Object.entries(market?.quotes || {}).forEach(([key, raw]) => {
    const symbol = normalizeSymbol(key);
    if (symbol && raw) quotes.set(symbol, { raw, price: positive(raw.price), previousClose: positive(raw.previousClose) });
  });
  // 写明了汇率时间却是空的，说明从来没取到过，文件里的只是默认值
  const fetched = market?.ratesUpdatedAt !== '';
  const rate = (currency) => {
    const [source, value] = [['market', fetched ? positive(market?.rates?.[currency]) : null], ['ledger', positive(ledgerRates?.[currency])]].find(([, amount]) => amount !== null) || ['default', DEFAULT_RATES[currency]];
    return { source, value };
  };
  return { updatedAt: market?.updatedAt, ratesUpdatedAt: market?.ratesUpdatedAt ?? market?.updatedAt, quotes, rates: { CNY: { source: 'base', value: 1 }, HKD: rate('HKD'), USD: rate('USD') } };
}

function loadIntoMemory(snapshot, feed) {
  // applySnapshot 会以内存里现有报价为底，先清空，避免上一份账本的报价串进来
  state.quotes = {};
  applySnapshot(snapshot);
  state.openingCosts = readOpeningCosts(snapshot, normalizeSymbol);
  migrateIpoTradesToRounds();
  state.ipoRounds = readRounds(state.ipoRounds, snapshot);
  if (state.currentCashCny !== null) state.ipoRounds = settleOldMarks(state.ipoRounds, state.currentCashAsOfDate);
  state.loanFlows = (Array.isArray(snapshot.loanFlows) ? snapshot.loanFlows : []).filter((item) => item?.id && item.date && Number.isFinite(item.amountCny));
  state.options = readOptions(snapshot);
  state.cashDayClosed = closedDay(snapshot) === state.currentCashAsOfDate && Boolean(state.currentCashAsOfDate);
  pruneOrphanHoldings();
  pruneIgnoredDividendLedgerRows();
  state.rates = { CNY: 1, USD: feed.rates.USD.value, HKD: feed.rates.HKD.value };
  const merged = mergeQuotes(state.quotes, Object.fromEntries([...feed.quotes].map(([symbol, item]) => [symbol, { ...item.raw, price: item.price ?? undefined }])));
  /* 现价可以沿用账本上次保存的，昨收不行：旧昨收配新价格，会算出一个从没发生过的涨跌。
     这一次没取到、沿用旧价的，那天的涨跌也不是现在的 */
  state.quotes = Object.fromEntries(Object.entries(merged).map(([symbol, quote]) => {
    const item = feed.quotes.get(symbol);
    return [symbol, { ...quote, previousClose: (item?.price && !laggingOn(item.raw, feed.updatedAt) && item.previousClose) || 0 }];
  }));
  invalidateComputeCache();
}

/* 最近一次校准补填的是以前某天的余额时，给出那一天：当天的收支都已经在余额里 */
function closedDay(snapshot) {
  const last = (Array.isArray(snapshot.revisions) ? snapshot.revisions : []).findLast((item) => item?.family === 'account' && item.recordId === 'cash')?.after;
  return last?.closed ? last.date : '';
}

/* 在 V3 里校准现金和撤销校准，各在哪天、余额差了多少 */
const calibrationsOf = (snapshot) => (Array.isArray(snapshot.revisions) ? snapshot.revisions : []).filter((item) => item?.family === 'account' && item.recordId === 'cash' && item.effect?.cash?.delta)
  .map((item) => { const date = formatLocalDate(new Date(item.at)); return { date, amount: item.effect.cash.delta, touchedOn: date }; });

/* 校准和负债修订让净资产变了多少、是什么时候的事。只在手填的净资产和快照衔接时用得上。
   借入、归还时现金一起变，净资产不动。校准后来撤销了的，until 是撤销的时间 */
function adjustedOn(snapshot) {
  const list = (Array.isArray(snapshot.revisions) ? snapshot.revisions : []).filter((item) => item?.family === 'account');
  const on = (item) => formatLocalDate(new Date(item.at));
  return {
    calibrations: list.filter((item) => item.recordId === 'cash' && item.effect?.cash?.delta).map((item) => ({ on: on(item), at: item.at, delta: item.effect.cash.delta, until: item.undoes ? item.at : list.find((other) => other.undoes === item.id)?.at || '', upTo: item.after?.date || '', closed: item.after?.closed === true })),
    debts: list.filter((item) => item.recordId === 'liability').map((item) => ({ on: on(item), jump: safeNumber(item.tracked?.after, 0) - safeNumber(item.tracked?.before, 0) - (item.after.amountCny - item.before.amountCny) }))
  };
}

/* 归档会把「没有记录」冻结成 0，所以来源是归档且为 0 时，同样按没有记录处理。 */
function hasDividendRecord(row) {
  const source = row.fieldSources.dividendCny;
  return source !== 'missing' && !(source === 'archive' && row.dividendCny === 0);
}

/* 卖出的股份里有多少有成本。期初基准股没有成本，按旧版口径先卖出，
   所以没有成本的部分就是期初股数与累计卖出中较小的那个。 */
function soldCoverage(records, starts) {
  const sold = new Map();
  records.filter((item) => !isEarly(item)).forEach(({ symbol, side, shares }) => { if (side === 'sell') sold.set(symbol, safeNumber(sold.get(symbol), 0) + shares); });
  return (symbol) => {
    const total = safeNumber(sold.get(symbol), 0);
    const opening = starts.get(symbol)?.unknown ?? Math.max(0, safeNumber(state.holdings.find((item) => item.symbol === symbol)?.quantity, 0));
    const unknown = Math.min(opening, total);
    return { known: total - unknown > EPSILON, unknown: unknown > EPSILON };
  };
}

/* 已实现盈亏分三种：全部有成本，给数且标完整；部分有成本，只给已知部分且标不完整；
   全部没有成本，留空。旧版对最后一种给 0。
   旧版还会从汇总里丢掉「已清仓、无费用、盈亏恰好为 0」的公司，保本和成本未知都在其中，
   所以不能凭它不在汇总里就断定成本未知，要看成交本身。清仓后仍要能查到，这里补回来。 */
function positionsWithClosed(trades) {
  const { starts } = trades;
  const coverageOf = soldCoverage(trades.records, starts);
  // 更早的买卖还没补齐时，那一段赚了多少说不准
  const loose = (symbol) => starts.get(symbol)?.usable === false;
  const realized = (symbol, amount) => { const { known, unknown } = coverageOf(symbol); return (unknown || loose(symbol)) && !known && !starts.get(symbol)?.realizedCny ? null : amount; };
  const listed = trades.positions.map((item) => ({
    symbol: item.symbol, shares: item.shares, unknownCostShares: item.unknownCostShares,
    costCny: item.costCny, realizedPnlCny: realized(item.symbol, item.realizedPnlCny), realizedPnlComplete: item.realizedPnlComplete && !loose(item.symbol)
  }));
  const present = new Set(listed.map((item) => item.symbol));
  const omitted = [...new Set(trades.records.map((item) => item.symbol))].filter((symbol) => !present.has(symbol)).sort();
  return listed.concat(omitted.map((symbol) => ({
    // 被丢掉的前提就是已知部分的盈亏为 0
    symbol, shares: 0, unknownCostShares: 0, costCny: 0, realizedPnlCny: realized(symbol, 0), realizedPnlComplete: !coverageOf(symbol).unknown && !loose(symbol)
  })));
}

function buildYears(income, starts, rounds) {
  return income.rows.map((row) => {
    const annals = withCosts(starts, () => computeYearAnnals(row.year));
    // 记账起点以前的买卖自成一段，那几年的已实现盈亏单独算
    const past = earlyOnly(() => computeYearAnnals(row.year));
    return {
      year: row.year, dividendCny: hasDividendRecord(row) ? row.dividendCny : null,
      netInflowCny: row.netInflowCny, capitalReturnCny: row.capitalReturnCny,
      capitalReturnRate: row.capitalReturnRate, yearStartNetCny: row.yearStartNetCny, yearEndNetCny: row.yearEndNetCny,
      hasManualBackfill: row.hasManualBackfill, sources: row.fieldSources,
      tradePnlCny: annals ? roundMoney(annals.realizedPnlCny + (past ? past.realizedPnlCny : 0)) : null,
      // 沿用旧年鉴口径：一笔卖出只要混有缺成本的股份，整笔都不计入上面的合计。展示时要标明范围
      tradePnlComplete: annals ? annals.trades.every((item) => item.realizedPnlComplete) : null,
      ipoPnlCny: annals ? ipoYear(rounds, row.year) : null
    };
  });
}

/* 行情是什么时候的。涨跌只有在行情就是今天的时候才能叫「今日」；停更太久时，净资产也只代表那一天的价格。
   行情文件里没有的公司，用的是账本上次保存的报价，单独列出来。 */
function buildMarket({ feed, today, active, days, summary, missingPrevious }) {
  const stamp = feed.updatedAt ? new Date(feed.updatedAt) : null;
  const known = Boolean(stamp) && !Number.isNaN(stamp.getTime());
  const date = known ? formatLocalDate(stamp) : null;
  const base = roundMoney(summary.dailyPnlBaseCny);
  const fromLedger = active.filter((item) => item.price !== null && !feed.quotes.get(item.symbol)?.price).map((item) => item.symbol);
  const complete = !missingPrevious.length && !fromLedger.length;
  const rate = ({ source, value }) => ({ value: source === 'default' ? null : value, source });
  return {
    loaded: feed.quotes.size > 0, date, time: known ? `${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}` : null,
    // 今天以前取到的文件，里面不会有今天的成交
    isToday: !days.mixed && !days.vague && (days.on || date) === today && !(date < today && known), stale: !date || daysBetween(date, today) > STALE_DAYS,
    // 行情比今天还晚，不是文件时间错了就是设备日期错了，说不清是哪天的价格
    ahead: Boolean(date) && date > today,
    fromLedger, dailyPnlCny: complete ? roundMoney(summary.totalDailyPnlCny) : null,
    dailyBaseCny: complete ? base : null,
    dailyRate: complete && base > 0 ? summary.totalDailyPnlCny / base : null,
    rates: { HKD: rate(feed.rates.HKD), USD: rate(feed.rates.USD) }
  };
}

/* 删掉买入后，除权日前其实没有持股的派息会留一行 0 股，免得下次结算又按旧快照长回来。这样的行不显示 */
const owed = (item) => item.confirmed === true || safeNumber(item.shares, 0) > 0 || safeNumber(item.netCny, 0) > 0;

/* 每笔记录最后一次改动的日子。快照早于这一天，就可能还没含这一笔 */
const lastOf = (...stamps) => { const time = Math.max(...stamps.map((value) => Date.parse(value) || 0)); return time ? formatLocalDate(new Date(time)) : ''; };
const touchedOn = (item) => lastOf(item.createdAt, item.updatedAt);

/* 打新各轮，供按日期算在途 */
const ipoHistory = (rounds) => rounds.map((item) => ({ date: item.buyDate, shares: item.shares, costPerShare: item.costPerShare, sells: item.sells.map(({ date, shares }) => ({ date, shares })) }));

/* 今年的手填数。与快照推算不一致时两边都要给出来 */
function manualOf(years, today) {
  const year = Number(today.slice(0, 4));
  const row = years.find((item) => item.year === year);
  const before = years.find((item) => item.year === year - 1);
  if (!row) return null;
  return {
    returnCny: ['manual', 'derivedFromManualRate'].includes(row.sources.capitalReturnCny) ? row.capitalReturnCny : null,
    inflowCny: row.sources.netInflowCny === 'manual' ? row.netInflowCny : null,
    startNetCny: before?.sources.yearEndNetCny === 'manual' ? before.yearEndNetCny : null
  };
}

function buildView({ feed, reports, fundamentals, prices: priceFile, benchmark, original, today }) {
  const summary = computeHoldings();
  const trades = tradeSummary();
  const rounds = ipoRounds();
  const calendar = dividendCalendar(today);
  const income = computeIncomeSummary(today, { filterKey: 'all' });
  const inventory = validateTradeInventory();
  const costs = new Map(trades.positions.map((row) => [row.symbol, row]));
  const optionCny = owedNow();
  const options = contracts(calendar.today);
  const netCny = summary.netMarketValueCny - optionCny;

  const holdings = summary.holdings.map((item) => {
    const held = item.quantity > EPSILON;
    const priced = safeNumber(item.price, 0) > 0;
    const hasPrevious = safeNumber(item.previousClose, 0) > 0;
    const cost = costs.get(item.symbol);
    /* 成本按成交记录回放。期初基准股没有成本，只要还有一股未知，成本价和浮动盈亏就都不给。
       回放股数与当前持股对不上时同样不给，说明交易与期初起点有出入。 */
    const replayMatches = Boolean(cost) && Math.abs(cost.shares - item.quantity) < EPSILON;
    const costKnown = held && replayMatches && cost.costBasisComplete;
    // 只有一部分股份有成本时，这部分的成本和盈亏照样算得出来
    const knownShares = held && replayMatches ? Math.max(0, cost.shares - cost.unknownCostShares) : 0;
    // 没有取到每股股息时旧版按 0 算，这里留空
    const paid = dividendKnown(item, item.effectiveDividendPerShareTtm);
    return {
      symbol: item.symbol, name: item.name, bucket: item.bucket, currency: item.currency,
      shares: item.quantity,
      price: priced ? item.price : null,
      marketValueCny: priced || !held ? roundMoney(item.marketValueCny) : null,
      dailyPnlCny: !held ? 0 : (priced && hasPrevious ? roundMoney(item.dailyPnlCny) : null),
      netAssetWeight: !(priced || !held) ? null : !optionCny ? item.netAssetWeight : netCny > 0 ? item.marketValueCny / netCny : 0,
      fxRate: item.fxRate, fxSource: feed.rates[item.currency].source,
      priceCny: priced ? item.price * item.fxRate : null,
      dividendPerShareCny: paid ? item.effectiveDividendPerShareTtm * item.fxRate : null,
      yieldRate: paid && priced ? item.currentYield : null,
      annualDividendCny: paid ? roundMoney(item.netAnnualDividendCny) : null,
      averageCostCny: costKnown ? cost.averageCostCny : null,
      unrealizedPnlCny: costKnown && priced ? cost.unrealizedPnlCny : null,
      costCoverage: !held ? null : (costKnown ? 'complete' : (replayMatches && cost.unknownCostShares < cost.shares ? 'partial' : 'missing')),
      knownCostShares: knownShares, knownAverageCostCny: knownShares > EPSILON ? cost.averageCostCny : null,
      knownUnrealizedPnlCny: knownShares > EPSILON && priced ? cost.unrealizedPnlCny : null,
      taxRateKnown: item.taxRateKnown
    };
  });

  const active = holdings.filter((item) => item.shares > EPSILON);
  const missingPrice = active.filter((item) => item.price === null).map((item) => item.symbol);
  const missingPrevious = active.filter((item) => item.dailyPnlCny === null).map((item) => item.symbol);
  const defaultFx = active.filter((item) => item.fxSource === 'default').map((item) => item.symbol);
  const savedFx = active.filter((item) => item.fxSource === 'ledger').map((item) => item.symbol);
  const pricesComplete = missingPrice.length === 0;
  const cashKnown = isCashModelActive();

  const totals = {
    // 缺价时合计只是已知部分，不能当作完整净资产展示
    netCny: pricesComplete ? roundMoney(netCny) : null,
    stockCny: pricesComplete ? roundMoney(summary.totalMarketValueCny) : null,
    knownNetCny: roundMoney(netCny),
    knownStockCny: roundMoney(summary.totalMarketValueCny),
    cashCny: cashKnown ? summary.cashBalanceCny : null,
    cashAsOfDate: state.currentCashAsOfDate || null,
    inTransitCny: summary.ipoInTransitCny,
    liabilityCny: roundMoney(state.liabilityCny),
    ...(options.length ? { optionCny } : {}),
    dailyPnlCny: missingPrevious.length ? null : roundMoney(summary.totalDailyPnlCny),
    knownDailyPnlCny: roundMoney(summary.totalDailyPnlCny)
  };
  const isLate = lateReceipts({ trades: trades.records, sharesOn: getEffectiveHoldingQuantityAtDate });
  const receiptRecords = computeDividendRecords().records;
  const receipts = receiptRecords.map((item) => ({
    id: item.id, symbol: item.symbol, date: item.date, shares: item.shares, amountCny: item.amountCny,
    sourceId: item.sourceId, exDate: item.exDate, amountPerShare: item.amountPerShare, currency: item.currency, late: isLate(item.symbol, item.date)
  }));
  const flowRecords = computeCashFlowRecords().records;
  const cashFlows = flowRecords.map((item) => ({ id: item.id, date: item.date, signedCny: item.signedCny, note: String(item.note || '').trim(), ...(item.use ? { use: item.use } : {}) }));
  const tradeRows = trades.records.map((item) => ({
    id: item.id, date: item.date, symbol: item.symbol, side: item.side, shares: item.shares, cashImpactCny: item.cashImpactCny, bucket: item.bucket === 'income' ? 'income' : 'core',
    price: item.price, currency: item.currency || 'CNY', fxRate: safeNumber(item.fxRate, 1), feeCny: safeNumber(item.feeCny, 0), ...(isEarly(item) ? { early: true } : {})
  }));
  const years = buildYears(income, trades.starts, rounds);
  const positions = positionsWithClosed(trades);
  const lastYear = Number(calendar.today.slice(0, 4)) - 1;
  const days = tradeDays({ active, feed });
  const quotes = buildMarket({ feed, today: calendar.today, active, days, summary, missingPrevious });
  const sources = buildSources({ feed, active, market: quotes, days, missingPrice, missingPrevious, quotes: state.quotes, options });
  const lagging = sources.prices.filter((item) => item.state === 'lagging').map((item) => item.symbol);
  const moves = [
    ...flowRecords.map((item) => ({ kind: 'flow', madeAt: item.createdAt, date: item.date, amount: item.signedCny, flowId: item.id, touchedOn: touchedOn(item) })),
    ...receiptRecords.map((item) => ({ kind: 'dividend', id: item.id, madeAt: item.createdAt, date: item.date, amount: item.amountCny, touchedOn: touchedOn(item) })),
    // 记账起点以前的买卖不改变现在的持股和现金
    ...trades.records.filter((item) => !isEarly(item)).map((item) => ({ kind: 'trade', id: item.id, madeAt: item.createdAt, date: item.date, amount: settledCny(item, item.cashImpactCny), symbol: item.symbol, shares: item.side === 'sell' ? -item.shares : item.shares, price: item.price * item.fxRate, touchedOn: touchedOn(item) })),
    // 借入、归还：负债和现金一起变
    ...state.loanFlows.map((item) => ({ kind: 'loan', madeAt: item.createdAt, date: item.date, amount: item.amountCny, touchedOn: touchedOn(item) })),
    ...rounds.flatMap((round) => [
      { kind: 'ipo', round: round.id, madeAt: round.createdAt, date: round.buyDate, amount: settledCny(round, getIpoBuyCashImpactCny(round)), transit: roundMoney(round.shares * round.costPerShare), touchedOn: touchedOn(round), bookedOn: lastOf(round.createdAt) },
      ...round.sells.map((sell) => ({ kind: 'ipo', round: round.id, madeAt: round.updatedAt, date: sell.date, amount: settledCny(sell, getIpoSellCashImpactCny(sell)), transit: -sell.costCny, touchedOn: touchedOn(round) }))
    ]),
    ...optionMoves(state.options, touchedOn)
  ];
  const currencyOf = (symbol) => resolveQuoteCurrency(inferQuote(symbol), symbol);
  // 当天买了又卖光的也要有现价。行情里没有、沿用账本旧价的，不知道是哪天的
  const nowAt = new Map(Object.entries(state.quotes).filter(([, quote]) => positive(quote.price)).map(([symbol, quote]) => { const fresh = feed.quotes.get(symbol); return [symbol, { price: positive(quote.price), rate: feed.rates[currencyOf(symbol)].value, date: fresh?.price ? quotedOn(fresh.raw, feed.updatedAt) : null, ...(fresh?.price ? { tradedOn: tradedDay(fresh.raw), seenOn: seenDay(fresh.raw, feed.updatedAt), quotedAt: quotedAt(fresh.raw, feed.updatedAt), ...(fresh.raw.closes ? { closes: fresh.raw.closes } : {}) } : {}) }]; }));
  const pricesOf = (points) => createPriceBook({ file: priceFile, yearly: state.yearlyHoldings, points, today: calendar.today, currencyOf, live: nowAt });
  const { starts, ...history } = buildHistory({
    originals: Array.isArray(original.dailySnapshots) ? original.dailySnapshots : [], today: calendar.today,
    live: {
      netCny: totals.netCny, missing: pricesComplete ? '' : 'price', stockCny: totals.stockCny, cashCny: totals.cashCny, liabilityCny: totals.liabilityCny, cashModel: cashKnown, transitCny: totals.inTransitCny, optionCny,
      rates: { HKD: quotes.rates.HKD.value, USD: quotes.rates.USD.value }, holdings: active.map(({ symbol, shares }) => ({ symbol, shares }))
    },
    flows: cashFlows, receipts, manual: manualOf(years, calendar.today),
    calibrations: calibrationsOf(original), loans: state.loanFlows.map((item) => ({ amount: item.amountCny, bookedOn: touchedOn(item), firstOn: lastOf(item.createdAt) })), rounds: ipoHistory(rounds), currencyOf, pricesFor: (points) => pricesOf(points).cnyAt, bookFor: pricesOf,
    moves, options: state.options, bookedOn: (item) => lastOf(item.createdAt),
    // 股票的价格、汇率或股数本身说不准时，算出来的变化也不能当成收益。
    // 只看持股实际用了哪里的价格和汇率：行情文件的时间再新，里面没有这只，用的仍是旧的
    quality: [
      ...(active.length && quotes.stale ? [{ code: 'quotes-stale', date: quotes.date }] : []),
      ...(active.length && quotes.ahead ? [{ code: 'quotes-ahead', date: quotes.date }] : []),
      ...(quotes.fromLedger.length || lagging.length ? [{ code: 'quotes-saved', symbols: [...quotes.fromLedger, ...lagging] }] : []),
      ...(savedFx.length ? [{ code: 'fx-saved', symbols: savedFx }] : []),
      ...(defaultFx.length ? [{ code: 'fx-default', symbols: defaultFx }] : []),
      ...(inventory.valid ? [] : [{ code: 'oversold', date: inventory.entry.date }])
    ]
  });

  const prices = pricesOf(history.points);
  const { since, ...returns } = buildReturns({
    points: history.points, moves, receipts, flows: cashFlows, manual: state.yearlyManual, archives: state.yearlyArchives, today: calendar.today,
    valuedOn: active.length ? valuedDay({ active, feed, points: history.points }) || quotes.date || calendar.today : calendar.today, fetchedOn: active.length ? quotes.date || calendar.today : calendar.today, stale: active.length > 0 && quotes.stale, ...adjustedOn(original), priceAt: prices.cnyAt
  });
  /* 区间收益改用同一个算法：校准现金和改负债带来的变化不算赚的。
     有记录对不上、说不清是不是收益的区间照旧只给扣除净入金后的变化 */
  history.ranges.forEach((range) => {
    if (range.returnCny === null || range.reasons.some((item) => ASKS.has(item.code))) return;
    const gain = since(range.start.date);
    if (gain === null) return;
    const outside = roundMoney(range.returnCny - gain);
    if (outside) range.outsideCny = outside;
    range.returnCny = gain;
    if (range.manual?.diffCny !== null && range.manual) range.manual.diffCny = roundMoney(range.manual.returnCny - gain);
  });
  const evidence = { points: history.points, moves, calibrations: calibrationsOf(original) };
  returns.years.forEach((row) => {
    // 自己填的收益以填的为准；由记录推算的，要说得清才算数
    row.unsettled = [row.sources.gain, row.sources.rate].includes('values') && ((row.current && !inventory.valid) || unsettled(evidence, row.from, row.to));
    const realized = roundMoney(ipoYear(rounds, row.year));
    row.sourcesOfGain = buildContribution(row, { trades: tradeRows, receipts, holdings, prices, currencyOf, openingDate: state.positionOpeningDate, ipoPnlCny: realized, options: state.options, optionRate: (currency, date) => prices.rateOn(currency, date) ?? safeNumber(state.rates[currency], 0), fundamentals, today: calendar.today });
    /* 年末按成交日补过收盘的，这一年从哪里起、到哪里止都写明；分不清的算暂估 */
    const [opening, closing] = [row.year - 1, row.year].map((year) => history.points.findLast((point) => !point.live && point.date.startsWith(`${year}-`))?.closing);
    const edges = { ...(opening && row.sources.start === 'snapshot' ? { opening } : {}), ...(closing && row.sources.end === 'snapshot' ? { closing } : {}) };
    if (Object.keys(edges).length) { row.edges = edges; if (Object.values(edges).some((item) => item.open || item.undated || item.missed) && [row.sources.gain, row.sources.rate].includes('values')) row.unsettled = true; }
    Object.assign(row, yearBook(row, { holdings, points: history.points, yearly: state.yearlyHoldings, stated: Array.isArray(original.yearlyHoldings) ? original.yearlyHoldings : [], prices, currencyOf, asOf: returns.asOf }));
  });

  const view = {
    today: calendar.today,
    totals, market: quotes, history, sources, returns, benchmark: readBenchmark(benchmark, calendar.today),
    payoutChanges: getDividendChangeReview(),
    reports: buildReports(reports, { symbols: active.map((item) => item.symbol), today: calendar.today }),
    completeness: {
      cashKnown, missingPrice, missingPrevious, defaultFx, savedFx,
      inventoryValid: inventory.valid,
      oversoldOn: inventory.valid ? null : inventory.entry.date
    },
    holdings,
    dividends: {
      ...calendar.metrics,
      items: calendar.allDetails.filter(owed).map((item) => ({
        sourceId: item.sourceId, symbol: item.symbol, status: item.status, bucket: item.bucket === 'income' ? 'income' : 'core',
        exDate: item.exDate, payDate: item.payDate, shares: item.shares, netCny: item.netCny,
        amountPerShare: item.amountPerShare, currency: item.currency, late: item.status === 'received' && isLate(item.symbol, item.payDate)
      })),
      past: {
        year: lastYear,
        items: pastPayouts(getNormalizedDividendLedgerEntries().filter(owed), lastYear, { dateOfEntry: (entry) => getLedgerCalendarDate(entry).date || entry.exDate || '', netOf: getLedgerNetCny, openingDate: state.positionOpeningDate, isLate })
      }
    },
    closed: closedCompanies({ positions, trades: tradeRows, receipts, active: new Set(active.map((item) => item.symbol)) }),
    receipts, cashFlows, trades: tradeRows, adjustments: adjustmentsOf(original.revisions, state),
    openingDate: state.positionOpeningDate || null,
    openings: state.holdings.filter((item) => safeNumber(item.quantity, 0) > EPSILON).map((item) => {
      const start = trades.starts.get(item.symbol);
      return { symbol: item.symbol, shares: item.quantity, unknown: start ? start.unknown : item.quantity, costCny: start ? start.costCny : 0, rest: start ? start.rest : item.quantity };
    }),
    earlyGaps: [...trades.starts.values()].filter((item) => !item.usable).map(({ symbol, opening, recorded }) => ({ symbol, opening, recorded })),
    perShare: yearlyPerShare(state.quotes, calendar.today),
    business: buildBusiness(fundamentals, { now: latestOf(holdings), quotes: state.quotes, rates: state.rates, today: calendar.today }),
    positions,
    ipoRounds: rounds.map((item) => ({
      id: item.id, name: item.name, remainingShares: item.remainingShares,
      remainingCostCny: item.remainingCostCny, realizedPnlCny: item.realizedPnlCny, isOpen: item.isOpen,
      buyDate: item.buyDate, shares: item.shares, soldShares: item.soldShares, price: item.paidPerShare ?? item.costPerShare, feeCny: item.feeCny ?? null, costCny: item.costCny, note: item.note,
      sells: item.sells.map((sell) => ({ id: sell.id, date: sell.date, shares: sell.shares, price: sell.dealPrice ?? sell.price, feeCny: sell.feeCny ?? null, netCny: sell.proceedsCny, costCny: sell.costCny, realizedPnlCny: sell.realizedPnlCny }))
    })),
    options, years, yearly: yearlyEntries(original),
    // 没用过的账本不多这两项
    ...(original.investModels?.length ? { models: modelVersions(original), births: birthsOf(original) } : {}), ...(original.decisions?.length ? { decisions: decisionsOf(original, { trades: tradeRows, options }) } : {}),
    deletions: {
      tradeIds: [...state.recordTombstones.tradeIds], cashFlowIds: [...state.recordTombstones.cashFlowIds],
      ipoRoundIds: [...(state.recordTombstones.ipoRoundIds || [])], ...(options.length || original.recordTombstones?.optionIds ? { optionIds: [...(original.recordTombstones?.optionIds || [])] } : {}), holdingSymbols: [...state.recordTombstones.holdingSymbols],
      dividendSourceIds: [...state.dividendLedgerIgnored],
      // 同步合并按删除时间决定记录去留，时间与来源都要带上
      holdingDeletes: state.recordTombstones.holdingDeletes.map(({ symbol, deletedAt }) => ({ symbol, deletedAt })),
      dividendTombstones: state.dividendLedgerTombstones.map(({ sourceId, incomeDate }) => ({ sourceId, incomeDate }))
    },
    snapshotDates: state.dailySnapshots.map((item) => item.date)
  };
  /* 某一个月的收益从哪里来，看复盘时才算。和全年用同一个算法；一个月分不出盈利和估值，只列股价 */
  const [{ options: optionsNow, rates: ratesNow, positionOpeningDate: openedOn }, soldIn] = [state, (from, to) => roundMoney(rounds.flatMap((round) => round.sells).filter((sell) => sell.date > from && sell.date <= to).reduce((total, sell) => total + sell.realizedPnlCny, 0))];
  gainsIn.set(view, (year, period) => buildContribution({ ...period, year, live: false, sources: { dividend: 'records' } }, { trades: tradeRows, receipts, holdings, prices, currencyOf, openingDate: openedOn, ipoPnlCny: soldIn(period.from, period.to), options: optionsNow, optionRate: (currency, date) => prices.rateOn(currency, date) ?? safeNumber(ratesNow[currency], 0), today: calendar.today }));
  /* 一段时间的变化从哪里来（K2a），点开才算。起点用那一段实际用的那份快照，和页面上的期初是同一个数 */
  const made = new Map(); const ratesAt = quotes.rates;
  changeIn.set(view, (index) => { if (!made.has(index)) made.set(index, buildChange({ range: history.ranges[index], start: starts[index], view, moves, prices, currencyOf, options: optionsNow, rates: ratesNow, rateInfo: ratesAt, quoted: nowAt, calibrations: calibrationsOf(original) })); return made.get(index); });
  /* 长期复盘（J6）也是看的时候才算，视图里不多字段。用到的几样先拿在手里，以后内存里换了别的账也不受影响 */
  const kept = { quotes: state.quotes, dividendLedger: state.dividendLedger, ignored: new Set([...state.dividendLedgerIgnored].map(canonicalDividendSourceId)) };
  const links = feed.notices?.links || new Map(); const keyOf = (item) => canonicalDividendSourceId(item.sourceId);
  // 待收的在内存里按现在的税率重算过，除权时记下的税只认存进账本的原文，还要是期限那天以前记下的
  const taxSet = taxHistory(original); const written = (key) => (Array.isArray(original.dividendLedger) ? original.dividendLedger : []).find((entry) => entry && canonicalDividendSourceId(entry.sourceId) === key);
  /* 账上的派息：哪天起知道实际到手多少。收到的看到账日，手填过金额的看哪天填的，其余的没有 */
  const ownPayouts = (symbol) => [...receipts.map((item) => ({ ...item, knownOn: item.date })), ...view.dividends.items.filter((item) => ['due', 'pending'].includes(item.status)).map((item) => ({ ...item, amountCny: item.netCny }))]
    .filter((item) => item.symbol === symbol && item.exDate && item.shares > 0).map((item) => {
      const key = keyOf(item); const raw = kept.dividendLedger.find((entry) => (item.id ? entry.id === item.id : keyOf(entry) === key)) || {}; const typed = raw.manualEntry === true; const saved = typed ? null : written(key);
      return { key, on: item.exDate, shares: item.shares, amountCny: item.amountCny, amount: item.amountPerShare, currency: item.currency, typed, taxRate: safeNumber(saved?.taxRate, 0), saved: String(saved?.taxRate ?? '').trim() !== '', taxOn: saved?.createdAt ? formatLocalDate(new Date(saved.createdAt)) : '', knownOn: item.knownOn || (byHand(raw) && raw.updatedAt ? formatLocalDate(new Date(raw.updatedAt)) : '') };
    });
  const payoutsOf = (symbol) => ({
    own: ownPayouts(symbol),
    // 税率用那天为止设的；说不清那时怎么设的，看那天以前到账的实扣过多少，再看除权时记下的；都没有才用后来最早留下的
    taxAt: (item, until) => {
      const set = taxSet(symbol, until); const dividendLedger = kept.dividendLedger.filter((entry) => getLedgerCalendarDate(entry).date <= until);
      const by = (taxRateOverride, taxRate) => taxOf({ ...item, symbol, taxRate }, { holdings: [{ symbol, taxRateOverride }], dividendLedger }); const then = by(set.sure ? set.value : '', item.noted ? item.taxRate : null);
      return then === null ? { rate: by(set.value, 0), later: set.later } : { rate: then, later: null };
    },
    known: dividendKnown(kept.quotes[symbol]), asOf: String(kept.quotes[symbol]?.dividendUpdatedAt || '').slice(0, 10),
    list: normalizeQuoteDividends(kept.quotes[symbol]?.dividends, symbol).filter((item) => item.amountPerShare > 0 && item.exDate <= calendar.today && !kept.ignored.has(canonicalDividendSourceId(item.sourceId))).map((item) => ({ on: item.exDate, amount: item.amountPerShare, currency: item.currency, key: keyOf(item), sameAs: links.get(keyOf(item)) || [] }))
  });
  let long = null; longIn.set(view, () => { long ||= buildLong({ view, options: optionsNow, prices, currencyOf, payoutsOf }); return long; });
  return view;
}
const longIn = new WeakMap();
export const longReview = (view) => longIn.get(view)?.() || null;
const changeIn = new WeakMap();
export const changeOf = (view, index) => changeIn.get(view)?.(index) || null;
const gainsIn = new WeakMap();
export const monthGains = (view, year, period) => gainsIn.get(view)?.(year, period) || null;

/* 现价与近 12 个月每股股息，原币。持有过的沿用持仓里的数，只是关注的取自行情 */
const latestOf = (holdings) => (symbol) => {
  const own = holdings.find((item) => item.symbol === symbol);
  if (own) return { price: own.price, dividendPerShare: own.dividendPerShareCny === null ? null : own.dividendPerShareCny / own.fxRate };
  const quote = state.quotes[symbol];
  const price = positive(quote?.price);
  return { price, dividendPerShare: dividendKnown(quote) ? safeNumber(quote.dividendPerShareTtm, 0) : null };
};

/* 公司名称。没有登记名称的证券给代码，不用「未识别」之类的占位当公司名 */
export function companyName(symbol) {
  const name = String(inferQuote(symbol).name || '').trim();
  return !name || name.startsWith('未识别') ? symbol : name;
}

/* 可以记账的证券：行情里有的和账上有的 */
export function securities() {
  return [...new Set([...state.holdings.map((item) => item.symbol), ...Object.keys(state.quotes)])].map((symbol) => ({ symbol, name: companyName(symbol) }));
}
/* 某一天的汇率，取自账上每天留下的快照。那天没有就用前几天最近的，并说明是哪天的；都没有给 null */
export function rateFor(currency, date) {
  const { value, from, on } = rateOn(currency, date);
  return from === 'day' ? { value, on } : null;
}
export { sellableOn } from './costs.js';
/* 一只证券的现价与报价币种。没有报价时都给 null */
export function quoteOf(symbol) {
  const quote = state.quotes[symbol];
  const currency = String(quote?.currency || '').trim().toUpperCase();
  return { price: positive(quote?.price), currency: ['CNY', 'HKD', 'USD'].includes(currency) ? currency : null };
}
