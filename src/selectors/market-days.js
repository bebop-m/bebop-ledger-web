/* 美股哪天开市（G1）。用来分清“那天休市”和“指数还没更新”：休市可以沿用前一个收盘，没更新不行。
   按纽约交易所的休市规则推算，再加上几次临时休市。和 2005 年以来的实际交易日逐日对过。 */
const at = (date) => new Date(`${date}T00:00:00Z`);
const iso = (year, month, day) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
export const addDays = (date, count) => new Date(at(date).getTime() + count * 86400000).toISOString().slice(0, 10);
const weekday = (date) => at(date).getUTCDay();
/* 周六、周日退到周五，各地股市都一样 */
export const weekdayOf = (date) => (date ? addDays(date, { 6: -1, 0: -2 }[weekday(date)] || 0) : null);
const nth = (year, month, day, count) => { const first = iso(year, month, 1); return addDays(first, (day - weekday(first) + 7) % 7 + 7 * (count - 1)); };
const lastOf = (year, month, day) => { const end = iso(year, month + 1, 0); return addDays(end, -((weekday(end) - day + 7) % 7)); };
/* 周六的提前到周五，周日的顺延到周一 */
const observed = (date) => addDays(date, { 6: -1, 0: 1 }[weekday(date)] || 0);
function easter(year) {
  const [a, b, c] = [year % 19, Math.floor(year / 100), year % 100];
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((8 * b + 13) / 25) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return iso(year, Math.floor(n / 31), n % 31 + 1);
}
// 国葬日与飓风
const ONCE = ['2007-01-02', '2012-10-29', '2012-10-30', '2018-12-05', '2025-01-09'];
const years = new Map();
function closedIn(year) {
  if (!years.has(year)) {
    const newYear = iso(year, 1, 1);
    years.set(year, new Set([
      // 元旦在周六时不补休
      weekday(newYear) === 6 ? '' : observed(newYear), nth(year, 1, 1, 3), nth(year, 2, 1, 3), addDays(easter(year), -2), lastOf(year, 5, 1), year >= 2022 ? observed(iso(year, 6, 19)) : '',
      observed(iso(year, 7, 4)), nth(year, 9, 1, 1), nth(year, 11, 4, 4), observed(iso(year, 12, 25)), ...ONCE
    ]));
  }
  return years.get(year);
}
/* 各市场那天的收盘价什么时候起算准，毫秒。收盘竞价和行情延迟都留了余地，美股按冬令时算，夏天只会晚认一小时。
   不知道是哪个市场的，按最晚的算。scripts 里存价格文件的用同一组时刻 */
export const closedBy = (currency, date) => Date.parse(`${date}T${{ CNY: '07:30', HKD: '08:30' }[currency] || '21:30'}:00Z`);
export const isTradingDay = (date) => weekday(date) % 6 !== 0 && !closedIn(Number(date.slice(0, 4))).has(date);

/* 各市场当地几点开市（K2b）。只用来决定什么时候去取新报价、报价该不该是刚才的，不拿来猜哪天休市：
   A 股和港股的假日没有表，那几天照样去取，取回来的成交日没变，页面就照原来的写。时间用当地时间的分钟数 */
const PLACE = { CNY: 'Asia/Shanghai', HKD: 'Asia/Hong_Kong', USD: 'America/New_York' };
const HOURS = { CNY: [[570, 690], [780, 900]], HKD: [[570, 720], [780, 970]], USD: [[570, 960]] };
const clocks = new Map();
export const currencyOfSymbol = (symbol) => (/\.HK$/.test(symbol) ? 'HKD' : /\.(SH|SZ)$/.test(symbol) ? 'CNY' : 'USD');
export const openMinutes = (currency) => HOURS[currency][0][0];
/* 那一刻当地是哪天、几点。夏令时由浏览器的时区表管 */
export function localTime(currency, stamp) {
  if (!clocks.has(currency)) clocks.set(currency, new Intl.DateTimeFormat('en-CA', { timeZone: PLACE[currency], hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  const part = Object.fromEntries(clocks.get(currency).formatToParts(stamp).map(({ type, value }) => [type, value]));
  return { day: `${part.year}-${part.month}-${part.day}`, minute: Number(part.hour) * 60 + Number(part.minute) };
}
/* 按钟点是不是在交易。extra 是收盘后再多看几分钟，好拿到最后一笔 */
export function inSession(currency, stamp, extra = 0) {
  const { day, minute } = localTime(currency, stamp);
  return (currency === 'USD' ? isTradingDay(day) : weekday(day) % 6 !== 0) && HOURS[currency].some(([from, to]) => minute >= from && minute < to + extra);
}
/* 到现在为止，最近一次收盘价算准的时刻 */
export function lastClose(currency, stamp) {
  let { day } = localTime(currency, stamp);
  while (weekday(day) % 6 === 0 || closedBy(currency, day) > stamp) day = addDays(day, -1);
  return closedBy(currency, day);
}
