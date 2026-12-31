/* 开始记账时已有的那些股份值多少成本（F1）。
   成本有两个来源：补录的更早买卖，和填在持仓上的期初成本。先用买卖说明，剩下的用填的那个数。
   算法仍是旧版的移动平均：把知道成本的期初股份当成开始记账那天的一笔买入，交给原来的汇总去算，这里不另立公式。
   只读内存里的账本，算完就换回来。 */
import { state, invalidateComputeCache } from '../state.js';
import { computeTradeSummary, validateTradeInventory } from '../compute.js';
import { roundMoney, safeNumber } from '../utils.js';

const EPSILON = 0.000001;
const FIRST_DAY = '1900-01-01';

function swap(parts, work) {
  const kept = Object.fromEntries(Object.keys(parts).map((key) => [key, state[key]]));
  Object.assign(state, parts); invalidateComputeCache();
  try { return work(); } finally { Object.assign(state, kept); invalidateComputeCache(); }
}
const shares = (holding) => Math.max(0, safeNumber(holding?.quantity, 0));

/* 填在持仓上的期初成本。旧版清洗持仓时会丢掉不认识的字段，所以从原文里读 */
export function readOpeningCosts(snapshot, nameOf) {
  const list = (Array.isArray(snapshot.holdings) ? snapshot.holdings : []).filter((item) => item?.openingCost && safeNumber(item.openingCost.price, 0) > 0 && safeNumber(item.openingCost.fxRate, 0) > 0);
  return Object.fromEntries(list.map((item) => [nameOf(item.symbol), { ...item.openingCost, price: Number(item.openingCost.price), fxRate: Number(item.openingCost.fxRate) }]));
}

/* 开始记账以前的买卖。它们已经包含在期初持股里，只用来说明成本，不再改变现在的持股 */
export const isEarly = (trade, since = state.positionOpeningDate) => Boolean(since) && trade.date < since;

/* 只看起点以前的买卖，从 0 股算起 */
export function earlyOnly(work) {
  const early = state.trades.filter((item) => isEarly(item));
  return early.length ? swap({ trades: early, holdings: state.holdings.map((item) => ({ ...item, quantity: 0 })) }, work) : null;
}

/* 每只证券的期初：几股、几股有成本、成本多少，更早的买卖已经赚了多少。
   gap 是更早的买卖加起来比期初多出的股数，说明还有卖出没补上，这时先不拿它算成本 */
export function startings() {
  const early = state.trades.filter((item) => isEarly(item));
  const symbols = [...new Set([...early.map((item) => item.symbol), ...Object.keys(state.openingCosts || {})])];
  if (!symbols.length) return new Map();
  const replayed = new Map((earlyOnly(computeTradeSummary)?.positions || []).map((item) => [item.symbol, item]));
  return new Map(symbols.map((symbol) => {
    const own = early.filter((item) => item.symbol === symbol);
    const opening = shares(state.holdings.find((item) => item.symbol === symbol));
    const past = own.length ? replayed.get(symbol) || { shares: 0, costCny: 0, realizedPnlCny: 0 } : { shares: 0, costCny: 0, realizedPnlCny: 0 };
    const usable = past.shares <= opening + EPSILON && validateTradeInventory(own, [], '').valid;
    const rest = Math.max(0, opening - (usable ? past.shares : 0));
    const cost = state.openingCosts?.[symbol];
    return [symbol, {
      symbol, opening, recorded: past.shares, gap: Math.max(0, past.shares - opening), usable, rest, cost: cost || null, early: own.length,
      unknown: cost ? 0 : rest, costCny: roundMoney((usable ? past.costCny : 0) + (cost ? rest * cost.price * cost.fxRate : 0)),
      realizedCny: usable ? past.realizedPnlCny : 0
    }];
  }));
}

/* 换成期初有成本的样子再算。开始记账那天的一笔买入排在当天所有记录之前 */
export function withCosts(starts, work) {
  if (!starts.size || (!state.positionOpeningDate && state.trades.length)) return work();
  const date = state.positionOpeningDate || FIRST_DAY;
  const bought = [...starts.values()].filter((item) => item.opening - item.unknown > EPSILON).map((item) => {
    const count = item.opening - item.unknown;
    return { id: '', createdAt: '', date, symbol: item.symbol, side: 'buy', shares: count, price: item.costCny / count, fxRate: 1, currency: 'CNY', feeCny: 0, bucket: state.holdings.find((one) => one.symbol === item.symbol)?.bucket || 'core' };
  });
  return swap({
    positionOpeningDate: date, trades: [...bought, ...state.trades.filter((item) => !isEarly(item))],
    holdings: state.holdings.map((item) => (starts.has(item.symbol) ? { ...item, quantity: starts.get(item.symbol).unknown } : item))
  }, work);
}

/* 买卖汇总。流水照原样，持仓成本与盈亏把期初的成本算进去 */
export function tradeSummary() {
  const plain = computeTradeSummary();
  const starts = startings();
  if (!starts.size) return { ...plain, starts };
  const positions = withCosts(starts, computeTradeSummary).positions;
  const listed = new Set(positions.map((item) => item.symbol));
  const extra = [...starts.values()].filter((item) => item.realizedCny && !listed.has(item.symbol)).map((item) => ({ symbol: item.symbol, shares: 0, unknownCostShares: 0, costCny: 0, averageCostCny: 0, unrealizedPnlCny: 0, realizedPnlCny: 0, costBasisComplete: true, realizedPnlComplete: true }));
  return { ...plain, starts, positions: [...positions, ...extra].map((item) => (starts.get(item.symbol)?.realizedCny ? { ...item, realizedPnlCny: roundMoney(item.realizedPnlCny + starts.get(item.symbol).realizedCny) } : item)) };
}

/* 起点以前的买卖从 0 股按先后回放，第一处卖超的日期和差多少股。没有就给 null */
export function earlyShortage(symbol) {
  const result = validateTradeInventory(state.trades.filter((item) => item.symbol === symbol && isEarly(item)), [], '');
  return result.valid ? null : { symbol, date: result.entry.date, id: result.entry.id, shares: -result.after };
}

/* 某一天最多能卖几股：那天收盘后，以及以后每一天，都不能卖成负数。更正旧单时先当它不在。
   开始记账以前的日子只看那时候的买卖，期初股数是后来才有的，不能提前拿去卖 */
export function sellableOn(symbol, date, except = '') {
  const early = isEarly({ date });
  const opening = early ? 0 : shares(state.holdings.find((item) => item.symbol === symbol));
  const own = state.trades.filter((item) => item.symbol === symbol && item.id !== except && isEarly(item) === early).map((item) => ({ date: item.date, change: item.side === 'sell' ? -item.shares : item.shares }));
  const at = (day) => own.filter((item) => item.date <= day).reduce((sum, item) => sum + item.change, opening);
  return Math.max(0, Number(Math.min(at(date), ...own.filter((item) => item.date > date).map((item) => at(item.date))).toFixed(6)));
}

/* ── 现在的每股成本与期初的每股成本互相换算，都用原币 ──
   券商给的是现在这些股份的平均成本，它随期初成本等比例变动，取两点就能反推 */
/* 期初股数改成这个数以后再算。股数和成本一起更正时，要按新的股数反推 */
export function withOpening(symbol, quantity, work) {
  return swap({ holdings: state.holdings.map((item) => (item.symbol === symbol ? { ...item, quantity } : item)) }, work);
}
function totalNative(symbol, price) {
  const start = startings().get(symbol) || { symbol, opening: shares(state.holdings.find((item) => item.symbol === symbol)), recorded: 0, usable: true };
  const native = (item) => (item.symbol === symbol ? { ...item, feeCny: safeNumber(item.feeCny, 0) / (item.fxRate || 1), fxRate: 1 } : item);
  return swap({ trades: state.trades.filter((item) => item.symbol === symbol).map(native), openingCosts: { [symbol]: { price, fxRate: 1 } } }, () => {
    const own = startings();
    const position = withCosts(own, computeTradeSummary).positions.find((item) => item.symbol === symbol);
    return { shares: position?.shares || 0, cost: position?.costCny || 0, rest: own.get(symbol)?.rest ?? start.opening };
  });
}
export function averageFrom(symbol, openingPrice) {
  const { shares: count, cost } = totalNative(symbol, openingPrice);
  return count > EPSILON ? cost / count : null;
}
/* 给出期初每股成本。期初的股份都卖掉了时，现在的成本与它无关，给 null */
export function openingFrom(symbol, average) {
  const [low, high] = [totalNative(symbol, 0), totalNative(symbol, 1000)];
  const slope = (high.cost - low.cost) / 1000;
  return high.shares > EPSILON && slope > EPSILON ? (average * high.shares - low.cost) / slope : null;
}
