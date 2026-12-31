/* 手动补录派息（F1）：数据源还没收录、钱已经到账的。
   只要填哪家公司、哪天、到账多少，当时的持股、每股、汇率都自动算。
   账上已经有同一次待收的，就直接确认那一笔；已经记过的，不再记第二笔。
   以后数据源收录了同一次，由 selectors/arrivals.js 认出来，仍只有这一笔。 */
import { state } from '../state.js';
import { addDaysToDateLabel, buildDividendSourceId, dividendIgnoreKey, formatDateLabel, marketFromSymbol, normalizeSymbol, parsePercentOverride, resolveFxRate, roundMoney } from '../utils.js';
import { PAYDATE_LAG_DAYS } from '../constants.js';
import { closestNotice, noticeGroups, rateOn, usualCurrency } from '../selectors/arrivals.js';
import { quoteOf } from '../selectors/read-model.js';
import { EPSILON, amount, dateOf, payoutKey, stop } from './basis.js';
import { sharesBefore } from './entitlements.js';
import { currencyOf, symbolOf } from './security.js';

const ALIKE = 0.68; // 除权日相同、金额相差不超过税和手续费的，看作同一笔
const TWICE_DAYS = 7; // 到账日差几天、金额又一样的，是同一笔
const days = (left, right) => Math.abs(Date.parse(left) - Date.parse(right)) / 86400000;
const blank = (value) => !String(value ?? '').trim();

/* 那次派息登记了多少股。除权时已经卖光的，按清仓前最后持有的算 */
function sharesFor(symbol, exDate) {
  const held = sharesBefore({ symbol, exDate });
  if (held > EPSILON) return held;
  const sells = state.trades.filter((item) => item.symbol === symbol && item.side === 'sell' && item.date <= exDate).sort((left, right) => (left.date < right.date ? 1 : -1));
  for (const { date, shares } of sells) return sharesBefore({ symbol, exDate: date }) || shares;
  return sharesBefore({ symbol, exDate: '9999-12-31' }) || state.trades.find((item) => item.symbol === symbol)?.shares || 0;
}
/* 收这家公司的股息习惯用什么币种 */
export const payoutCurrency = (symbol) => usualCurrency({ symbol, currency: quoteOf(symbol).currency || currencyOf(symbol) });

const near = (left, right, room) => Math.abs(left - right) <= room;
/* 已经记过的同一笔：到账日差不多、金额一样；或除权日相同、金额也说得通。
   同一天派两种的，另一种还没收，金额又差得远，就不是重复 */
function recorded({ own, known, date, netCny }) {
  const done = own.filter((item) => item.confirmed === true);
  const same = done.find((item) => near(days(item.receivedDate || item.payDate || item.exDate, date), 0, TWICE_DAYS) && near(item.netCny, netCny, Math.max(0.02, netCny * 0.01)));
  if (same || !known) return { same };
  const that = done.filter((item) => item.exDate === known && item.exDateFrom !== 'estimated');
  const like = (total) => netCny / total >= ALIKE && total / netCny >= ALIKE;
  return { alike: that.find((item) => like(item.netCny) || (item.sameAs?.length > 1 && netCny < item.netCny)) || (that.length > 1 && like(that.reduce((sum, item) => sum + item.netCny, 0)) ? that[0] : null) };
}
/* 账上待收的哪一笔，或同一天的哪几笔。填了除权日就只在那天里找：只有一笔就是它，
   有几笔时比金额、税和币种，都不太像就取金额最接近的 */
function awaited({ own, known, date, like }) {
  const waiting = own.filter((item) => item.confirmed !== true && item.shares > EPSILON && item.exDate <= date);
  const that = known ? waiting.filter((item) => item.exDate === known) : [];
  const groups = noticeGroups(that.length ? that : waiting);
  const sure = closestNotice(like, groups);
  if (sure || !that.length) return { sure, group: sure };
  const off = (group) => Math.abs(Math.log(like.netCny / group.reduce((sum, item) => sum + item.netCny, 0)));
  return { sure: null, group: groups.filter((group) => group.some((item) => item.netCny > 0)).sort((left, right) => off(left) - off(right))[0] || [that[0]] };
}

/* 读用户填的，算出要新记的这一条；其实是账上已有的那次，就给出它的标识和要确认的内容 */
export function readPayout(values, { today, stamp, op }) {
  const symbol = symbolOf(values.symbol);
  if (!symbol) stop('blank', { field: 'symbol' });
  const date = dateOf(values, today);
  const currency = ['CNY', 'HKD', 'USD'].includes(values.currency) ? values.currency : payoutCurrency(symbol);
  const net = roundMoney(amount(values, 'amount'));
  if (net <= 0) stop('too-small', { field: 'amount' });
  const tax = blank(values.tax) ? null : roundMoney(amount(values, 'tax', { open: false }));
  const auto = rateOn(currency, date);
  const fxRate = currency === 'CNY' ? 1 : amount(values, 'fxRate');
  const fxFrom = currency === 'CNY' ? 'base' : Math.abs(fxRate - auto.value) < 1e-9 ? auto.from : 'entered';
  const known = blank(values.exDate) ? '' : formatDateLabel(values.exDate);
  if (!blank(values.exDate) && !known) stop('blank', { field: 'exDate' });
  if (known > date) stop('ex-after', { field: 'exDate', date });
  const netCny = roundMoney(net * fxRate);
  if (netCny <= 0) stop('too-small', { field: 'amount' });
  const gross = roundMoney(net + (tax ?? 0));
  const note = String(values.note ?? '').trim();
  const receipt = { currency, gross, tax, net, fxRate, fxFrom, taxFrom: tax === null ? 'unknown' : 'entered', estimated: false };

  const own = state.dividendLedger.filter((item) => item.symbol === symbol);
  const like = { symbol, receivedDate: date, exDate: known, exDateFrom: known ? 'entered' : 'estimated', netCny, receipt, shares: 0 };
  let together = null;
  if (values.separate !== true) {
    const { same, alike } = recorded({ own, known, date, netCny });
    const { sure, group } = same ? {} : awaited({ own, known, date, like });
    const twin = same || (!sure && alike);
    if (twin) stop('payout-recorded', { field: 'amount', id: payoutKey(twin), date: twin.receivedDate || twin.payDate || twin.exDate });
    // 几笔合着收的，新记一笔，写明它就是哪几次，那几次不再等着收
    if (group?.length > 1) together = group;
    else if (group) return { existing: payoutKey(group[0]), values: { date, amount: values.amount, currency, ...(currency === 'CNY' ? {} : { fxRate: values.fxRate }), ...(tax === null ? {} : { gross: String(gross), tax: values.tax }), ...(note ? { note } : {}) } };
  }

  const lag = PAYDATE_LAG_DAYS[marketFromSymbol(symbol)] || 0;
  let exDate = known || together?.[0].exDate || addDaysToDateLabel(date, -lag);
  // 除权日是估的，和别的派息撞在同一天就往前让一天，免得被当成同一次
  const used = new Set([...state.dividendLedger.map((item) => item.sourceId), ...state.dividendLedgerIgnored, ...state.dividendLedgerTombstones.map((item) => item.sourceId)].map(dividendIgnoreKey));
  while (!known && !together && used.has(`${symbol}|${exDate}`)) exDate = addDaysToDateLabel(exDate, -1);
  const shares = sharesFor(symbol, exDate);
  if (!(shares > EPSILON)) stop('never-held', { field: 'symbol', symbol });
  const paidIn = quoteOf(symbol).currency || currencyOf(symbol);
  const each = gross * (paidIn === currency ? 1 : fxRate / (resolveFxRate(paidIn, { ...state.rates, [paidIn]: rateOn(paidIn, date).value }) || 1)) / shares;
  const amountPerShare = Math.max(0.000001, Number(each.toFixed(6)));
  const holding = state.holdings.find((item) => item.symbol === symbol);
  const bucket = (holding?.bucket || state.trades.find((item) => normalizeSymbol(item.symbol) === symbol)?.bucket) === 'income' ? 'income' : 'core';
  return {
    next: {
      id: `dv_${op}`, sourceId: buildDividendSourceId({ symbol, exDate, amountPerShare, currency: paidIn }), symbol, exDate, exDateFrom: known || together ? 'entered' : 'estimated', ...(together ? { sameAs: together.map(payoutKey) } : {}), payDate: '', receivedDate: date, amountPerShare, currency: paidIn, shares, sharesSource: 'manual',
      fxRate: paidIn === currency ? fxRate : rateOn(paidIn, date).value, taxRate: tax === null ? Math.min(1, (parsePercentOverride(holding?.taxRateOverride) ?? 0) / 100) : roundMoney(tax / gross * 10000) / 10000,
      grossCny: roundMoney(gross * fxRate), netCny, bucket, receiptStatus: 'received', confidence: 'confirmed', confirmed: true, manualEntry: true, eventSource: 'manual', receipt, note, createdAt: stamp, updatedAt: stamp
    }
  };
}
/* 填的内容是不是和已经记下的那笔一样 */
export function payoutContent(values, record) {
  const own = record.receipt || {};
  const same = { symbol: symbolOf(record.symbol), date: record.receivedDate, amount: own.net, tax: own.tax, fxRate: own.fxRate, currency: own.currency, note: String(record.note || ''), exDate: record.exDate };
  return Object.entries(values).every(([key, value]) => (key === 'separate' || blank(value) ? true : ['date', 'currency', 'note', 'symbol', 'exDate'].includes(key) ? String(value).trim() === String(same[key]) : Number(String(value).replaceAll(',', '')) === same[key]));
}
