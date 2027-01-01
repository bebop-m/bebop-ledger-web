/* 历史价格（G1）：某只证券某一天的收盘价和汇率。只取当天或之前十天内最近的一次，不拿后来的价格去补。
   三个来源：公开的每日价格文件、账本每年留下的持仓快照、手上的行情。哪个的报价日离那天最近就用哪个，同一天的按这个顺序。
   行情按每只自己的报价日算，周末打开时，它就是周五的收盘。今天的用现价。
   same 为真，说明就是那天的价格；为假的是沿用更早的，只能当估计。
   价格文件的 dates 是取到的那天，不是成交的那天：美股当天的收盘，到第二天那一行才有。
   哪天成交的只认写明的：行情里的 tradedOn，和文件里的 closes（每只按成交日记收盘价和报价时刻，可以没有）。 */
import { MAX_GAP_DAYS, daysBetween, positive } from './history.js';
import { closedBy, weekdayOf } from './market-days.js';

const rows = (value) => (Array.isArray(value) ? value : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const chinaDay = (stamp) => new Date(stamp + 8 * 3600000).toISOString().slice(0, 10);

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
  /* 写明了成交日的价格，at 是它自己的报价时刻：价格文件里留下的收盘，这台设备自己取到时留下的收盘（K2b），和手上的行情。
     traded 那一列没有时刻，写了就是核实过的收盘，按那天结束时看到的算 */
  const datedOf = (symbol) => {
    const now = live.get(symbol); const column = rows(file?.prices?.[symbol]);
    return [
      ...rows(file?.traded?.[symbol]).map((on, index) => ({ price: column[index], on, at: Date.parse(`${dates[index]}T16:00:00Z`) })),
      ...Object.entries(file?.closes?.[symbol] || {}).map(([on, item]) => ({ price: item?.[0], on, at: Date.parse(item?.[1]) })),
      ...Object.entries(now?.closes || {}).map(([on, item]) => ({ price: item?.[0], on, at: Date.parse(item?.[1]) })),
      ...(now?.quotedAt ? [{ price: now.price, on: now.tradedOn, at: now.quotedAt }] : [])
    ].filter((item) => positive(item.price) && DATE.test(item.on || ''));
  };
  /* 那天最后成交的价格：最近一次成交不晚于那天，报价时刻又过了那天的收盘，才说得准。
     只是国内过了零点不算，美股那时还在盘中。有几个的，取成交日最近的；同一天成交的，取报价时刻最晚的，
     所以晚送到的旧报价顶不掉新的，真有更正的顶得掉。说不准的返回 null */
  const closeOn = (symbol, date) => {
    const due = closedBy(currencyOf(symbol), date);
    const best = datedOf(symbol).filter((item) => item.on <= date && daysBetween(item.on, date) <= MAX_GAP_DAYS && item.at >= due)
      .reduce((found, item) => (!found || item.on > found.on || (item.on === found.on && item.at >= found.at) ? item : found), null);
    return best && { price: best.price, on: best.on, seen: chinaDay(best.at) };
  };
  /* 没有收盘凭据时，过了那天取到过哪些价格：里面可能有那天的成交，也可能都是以后的，分不清。
     价格文件里的一直在，不会因为日子过去、现价换了就没有。文件里没有这一只的，看现价。
     没有文件，或者文件在那天以后没再更新，就无从核对：只看去年年末，只看现价；写明是后来成交的，不是那天的价，不算可疑 */
  const laterPrices = (symbol, date) => {
    const checked = dates[0] <= date && dates.at(-1) > date;
    const now = live.get(symbol); const column = rows(file?.prices?.[symbol]);
    const after = [
      ...dates.map((seen, index) => ({ price: positive(column[index]), seen })),
      ...(now?.seenOn && (checked || !(now.tradedOn > date)) ? [{ price: now.price, seen: now.seenOn }] : [])
    ].filter((item) => item.price && item.seen > date).sort((left, right) => (left.seen < right.seen ? -1 : left.seen > right.seen ? 1 : 0));
    const near = after.filter((item) => daysBetween(date, item.seen) <= MAX_GAP_DAYS);
    const covered = checked || Number(date.slice(0, 4)) === Number(today.slice(0, 4)) - 1;
    return (near.length || !covered ? near : after.slice(-1)).map((item) => item.price);
  };
  /* 那天的快照当时看到的价格：价格文件那天的一行，或者年底留下的持仓 */
  const seenOn = (symbol, date) => { const at = dates.indexOf(date); return (at < 0 ? null : positive(file?.prices?.[symbol]?.[at])) ?? positive(yearly.find((item) => item.date === date)?.holdings.find((one) => one.symbol === symbol)?.price); };
  /* 原币价格和汇率。两样都有才算数。年末已经按成交日补上收盘的，用补上的（year-close.js） */
  const closed = new Map(points.filter((point) => point.closing?.items).map((point) => [point.date, new Map(point.closing.items.map((item) => [item.symbol, item]))]));
  const on = (symbol, date) => {
    const now = live.get(symbol);
    if (date >= today && now) return { price: now.price, rate: now.rate, same: true };
    const fixed = closed.get(date)?.get(symbol);
    if (fixed) return { price: fixed.price, rate: fixed.rate, same: true };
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
  return { on, rateOn, closeOn, laterPrices, seenOn, quotesIn, cnyAt, cnyOn: (symbol, date) => cnyAt(symbol, date)?.value ?? null };
}
