/* 历史价格（G1）：某只证券某一天的收盘价和汇率。只取当天或之前十天内最近的一次，不拿后来的价格去补。
   三个来源：公开的每日价格文件、账本每年留下的持仓快照、手上的行情。哪个的报价日离那天最近就用哪个，同一天的按这个顺序。
   行情按每只自己的报价日算，周末打开时，它就是周五的收盘。今天的用现价。
   same 为真，说明就是那天的价格；为假的是沿用更早的，只能当估计。 */
import { MAX_GAP_DAYS, daysBetween, positive } from './history.js';
import { weekdayOf } from './market-days.js';

const rows = (value) => (Array.isArray(value) ? value : []);

/* 价格文件：dates 从早到晚，prices 与 rates 里每只一列，和 dates 对齐，缺的是空 */
export function createPriceBook({ file = null, yearly = [], points = [], live = new Map(), today, currencyOf }) {
  const dates = rows(file?.dates);
  const lookup = (column, date) => {
    if (!Array.isArray(column)) return null;
    for (let index = dates.findLastIndex((item) => item <= date); index >= 0 && daysBetween(dates[index], date) <= MAX_GAP_DAYS; index -= 1) { const value = positive(column[index]); if (value) return { value, date: dates[index] }; }
    return null;
  };
  const rateOn = (currency, date) => {
    if (currency === 'CNY') return 1;
    const point = points.findLast((item) => !item.live && item.date <= date && item.rates?.[currency]);
    return (point && daysBetween(point.date, date) <= MAX_GAP_DAYS ? point.rates[currency] : null) ?? lookup(file?.rates?.[currency], date)?.value ?? null;
  };
  /* 原币价格和汇率。两样都有才算数 */
  const on = (symbol, date) => {
    const now = live.get(symbol);
    if (date >= today && now) return { price: now.price, rate: now.rate, same: true };
    const near = (from) => from && from <= date && daysBetween(from, date) <= MAX_GAP_DAYS;
    const kept = yearly.filter((item) => near(item.date)).map((item) => ({ value: positive(item.holdings.find((one) => one.symbol === symbol)?.price), date: item.date })).find((item) => item.value);
    const quoted = near(now?.date) ? { value: now.price, date: now.date, rate: now.rate } : null;
    // 同一天的留前面的
    const found = [lookup(file?.prices?.[symbol], date), kept, quoted].filter(Boolean).reduce((best, item) => (!best || item.date > best.date ? item : best), null);
    const rate = rateOn(currencyOf(symbol), date) ?? found?.rate;
    return found && rate ? { price: found.value, rate, same: found.date >= weekdayOf(date) } : null;
  };
  /* 折成人民币 */
  const cnyAt = (symbol, date) => { const found = on(symbol, date); return found ? { value: found.price * found.rate, same: found.same } : null; };
  /* 一段日子里每天记下的原币价格，从早到晚。看有没有拆过股用 */
  const quotesIn = (symbol, from, to) => { const column = file?.prices?.[symbol]; return Array.isArray(column) ? dates.map((date, index) => ({ date, value: positive(column[index]) })).filter((item) => item.value && item.date >= from && item.date <= to) : []; };
  return { on, rateOn, quotesIn, cnyAt, cnyOn: (symbol, date) => cnyAt(symbol, date)?.value ?? null };
}
