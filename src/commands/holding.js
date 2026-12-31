/* 持仓设置（F1）：归仓、税率、每股分红、期初股数和期初成本。
   只改账上这只持仓的几项，不产生现金流。没动过的几项照原样留着，撤销也只退回当时改过的那几项。
   成本可以照券商显示的平均成本填，程序反推出开始记账时的那个数存下来，以后再有买卖也不用重填。 */
import { state, invalidateComputeCache } from '../state.js';
import { safeNumber } from '../utils.js';
import { rateOn } from '../selectors/arrivals.js';
import { averageFrom, openingFrom, startings, withOpening } from '../selectors/costs.js';
import { measure, quoteOf } from '../selectors/read-model.js';
import { EPSILON, amount, canUndo, cashBase, rows, seenOf, stampAfter, stop, text } from './basis.js';
import { applyDividends, reviseDividends } from './entitlements.js';
import { currencyOf, symbolOf } from './security.js';

const FAMILY = 'holdings';
const FIELDS = ['bucket', 'taxRateOverride', 'dividendPerShareTtmOverride', 'dividendPerShareTtmOverrideTouched', 'openingCost', 'quantity'];
const typed = (values, key) => values[key] !== undefined;
const empty = (value) => !String(value ?? '').trim();
const rowOf = (snapshot, symbol) => rows(snapshot.holdings).find((item) => symbolOf(item?.symbol) === symbol) || null;
const sharesOf = (raw) => safeNumber(raw.quantity ?? raw.shares, 0);

/* 开始记账那天的汇率，填期初成本时默认用它 */
export const costRate = (currency) => rateOn(currency, state.positionOpeningDate || '9999-12-31');
export const costCurrency = (symbol) => quoteOf(symbol).currency || currencyOf(symbol);
/* 成本能按哪几种说法填：现在的平均成本，或开始记账时的成本。之后没有买卖过的，两者是同一个数 */
export function costKinds(symbol) {
  const own = state.trades.filter((item) => item.symbol === symbol);
  if (!own.some((item) => item.date >= state.positionOpeningDate)) return ['opening'];
  const currency = costCurrency(symbol);
  return own.every((item) => (item.currency || 'CNY') === currency) && openingFrom(symbol, 1) !== null ? ['average', 'opening'] : ['opening'];
}
/* 当时照券商填的平均成本，现在还是不是这个数。后来又买过就不是了 */
const averageHolds = (symbol, cost) => Boolean(cost?.average) && Math.abs((openingFrom(symbol, cost.average) ?? 0) - cost.price) < 1e-6;
/* 期初股数更正以后，成本跟着怎么变。照券商填的平均成本还作数的，它不变，重新反推期初；否则期初每股成本不变。
   只在期初股数已经换成新的时候用，holds 是换以前问好的 */
function carried(symbol, cost, holds) {
  if (!holds) return cost;
  const price = openingFrom(symbol, cost.average);
  if (price > 0) return { ...cost, price };
  const { average, ...rest } = cost;
  return rest;
}
/* 表单上成本一格显示什么。同一张表里正在改期初股数的，按改以后的算；还没填好的先不管 */
export function shownCost(snapshot, symbol, kind, opening) {
  const raw = rowOf(snapshot, symbol);
  const old = raw?.openingCost;
  if (!old) return '';
  let count = sharesOf(raw);
  if (opening !== undefined) try { count = amount({ opening }, 'opening'); } catch (error) { if (!error.detail) throw error; }
  const holds = kind === 'average' && averageHolds(symbol, old);
  return withOpening(symbol, count, () => {
    const cost = carried(symbol, old, holds);
    const value = kind !== 'average' ? cost.price : holds && cost.average ? cost.average : averageFrom(symbol, cost.price);
    return value === null ? '' : String(Number(value.toFixed(4)));
  });
}

/* 改成什么样。values 只含用户动过的几项 */
function change(symbol, raw, values) {
  const next = { ...raw };
  if (typed(values, 'bucket')) next.bucket = values.bucket === 'income' ? 'income' : 'core';
  if (typed(values, 'taxRate')) {
    const rate = empty(values.taxRate) ? '' : amount(values, 'taxRate', { open: false });
    if (rate > 100) stop('rate-too-large', { field: 'taxRate' });
    next.taxRateOverride = String(rate);
  }
  if (typed(values, 'perShare')) {
    const paid = empty(values.perShare) ? '' : String(amount(values, 'perShare', { open: false }));
    next.dividendPerShareTtmOverride = paid; next.dividendPerShareTtmOverrideTouched = paid !== '';
  }
  if (typed(values, 'opening')) next.quantity = amount(values, 'opening');
  const holds = typed(values, 'opening') && values.costKind !== 'opening' && averageHolds(symbol, raw.openingCost);
  withOpening(symbol, sharesOf(next), () => changeCost(symbol, next, holds, values));
  return next;
}
/* 成本这一项。这时期初股数已经是改过的 */
function changeCost(symbol, next, holds, values) {
  if (holds) next.openingCost = carried(symbol, next.openingCost, holds);
  if (typed(values, 'cost') || typed(values, 'costKind') || typed(values, 'costRate')) {
    const old = next.openingCost;
    const kind = values.costKind || costKinds(symbol)[0];
    if (typed(values, 'cost') ? empty(values.cost) : !old) delete next.openingCost;
    else {
      const currency = costCurrency(symbol);
      const auto = costRate(currency);
      const rate = currency === 'CNY' ? { value: 1, from: 'base' } : typed(values, 'costRate') && !empty(values.costRate) ? { value: amount(values, 'costRate'), from: 'entered' } : old && !typed(values, 'costRate') ? { value: old.fxRate, from: old.fxFrom } : auto;
      const value = typed(values, 'cost') ? amount(values, 'cost') : null;
      const price = value === null ? old.price : kind === 'average' ? openingFrom(symbol, value) : value;
      // 后来买入的价格已经比填的平均成本还高，期初的成本不可能是负数
      if (!(price > 0)) stop('cost-too-low', { field: 'cost' });
      next.openingCost = { price, currency, fxRate: rate.value, fxFrom: rate.from, ...(kind === 'average' && value !== null ? { average: value } : value === null && old.average ? { average: old.average } : {}) };
    }
  }
}
const touched = (from, to) => FIELDS.filter((key) => text(from?.[key]) !== text(to?.[key]) && !(empty(from?.[key]) && empty(to?.[key])));
/* 填的内容是不是和账上现在的一样 */
export function holdingContent(values, record) {
  try { return touched(record, change(symbolOf(record.symbol), record, values)).length === 0; } catch (error) { if (error.detail) return false; throw error; }
}

function readOne(snapshot, intent, list) {
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    if (!canUndo(list, past)) stop('later-change', { family: FAMILY });
    const raw = rowOf(snapshot, past.recordId);
    if (!raw) stop('gone');
    const fields = touched(past.before, past.after);
    // 当时改的那几项，后来又在别处改过，就不能直接退回去
    if (touched(raw, past.after).some((key) => fields.includes(key))) stop('later-change', { family: FAMILY });
    const next = { ...raw };
    fields.forEach((key) => { if (past.before[key] === undefined) delete next[key]; else next[key] = past.before[key]; });
    return { symbol: past.recordId, raw, next, past };
  }
  const symbol = symbolOf(intent.id);
  const raw = rowOf(snapshot, symbol);
  if (!raw) stop('gone');
  if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
  try { return { symbol, raw, next: change(symbol, raw, intent.values) }; } catch (error) { if (error.detail) error.detail.symbol = symbol; throw error; }
}

/* 一次可以改一只，也可以一起补几只的成本。每只各留一条修订，互不影响撤销 */
export function buildHolding(snapshot, intent, { today, now, op }) {
  const list = rows(snapshot.revisions);
  const jobs = (intent.kind === 'costs' ? intent.list : [intent]).map((item) => readOne(snapshot, item, list)).filter(({ raw, next }) => touched(raw, next).length);
  if (!jobs.length) stop(intent.kind === 'costs' ? 'blank' : 'unchanged', { field: 'cost' });
  const stamp = stampAfter(now, list);
  const symbols = jobs.map((item) => item.symbol);
  const before = measure({ symbols });
  const [cashOn, base] = [state.currentCashCny === null ? null : state.currentCashAsOfDate, cashBase()];
  const result = { ...snapshot };
  const removes = [];
  const dividends = { changes: [], kept: [] };
  const revisions = jobs.map(({ symbol, raw, next: wanted, past }, index) => {
    const next = { ...wanted, updatedAt: stamp };
    const others = [];
    if (sharesOf(raw) !== sharesOf(next)) {
      const own = reviseDividends({
        symbols: [symbol], from: '', today, stamp, restore: rows(past?.others).filter((item) => item.family === 'dividendLedger'),
        apply() { state.holdings = state.holdings.map((item) => (item.symbol === symbol ? { ...item, quantity: sharesOf(next) } : item)); invalidateComputeCache(); }
      });
      applyDividends({ dividendLedger: result.dividendLedger }, result, own.changes, { removes, others, stamp });
      dividends.changes.push(...own.changes); dividends.kept.push(...own.kept);
    }
    // 有意去掉的几项要说明，存储层才不当成丢失
    FIELDS.filter((key) => !empty(raw[key]) && empty(next[key])).forEach((key) => removes.push(`${FAMILY}|${symbol}|${key}`));
    if (raw.openingCost && next.openingCost && raw.openingCost.average && !next.openingCost.average) removes.push(`${FAMILY}|${symbol}|openingCost/average`);
    result.holdings = result.holdings.map((item) => (item === raw ? next : item));
    return {
      id: `rv_${op}${index ? `_${index}` : ''}`, at: stamp, action: past ? 'undo' : 'edit', ...(past ? { undoes: past.id } : {}), family: FAMILY, recordId: symbol, date: today,
      before: raw, after: next, tracked: { before: 0, after: 0 }, cashOn, cashBase: base, others
    };
  });
  const short = shortage(symbols);
  if (short) stop('oversold', { ...short, own: false, field: 'opening' });
  return { snapshot: result, removes, restores: [], before, year: 0, symbols, family: FAMILY, dividends, scope: { symbols }, revisions };
}
/* 期初股数改少以后，后面的卖出还够不够 */
function shortage(symbols) {
  for (const symbol of symbols) {
    let left = safeNumber(state.holdings.find((item) => item.symbol === symbol)?.quantity, 0);
    const own = state.trades.filter((item) => item.symbol === symbol && item.date >= state.positionOpeningDate).sort((a, b) => `${a.date}|${a.createdAt}|${a.id}`.localeCompare(`${b.date}|${b.createdAt}|${b.id}`));
    for (const item of own) { left += item.side === 'sell' ? -item.shares : item.shares; if (left < -EPSILON) return { symbol, date: item.date, id: item.id, shares: -left }; }
  }
  return null;
}
/* 期初股份里还有多少没有成本 */
export const uncosted = (symbol) => startings().get(symbol)?.unknown ?? safeNumber(state.holdings.find((item) => item.symbol === symbol)?.quantity, 0);
