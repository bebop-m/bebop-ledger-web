/* 和标普 500 比（G1）。指数用含股息再投资的总回报，按每美元兑人民币折成人民币，不做汇率对冲。
   双方同一天起、同一天止、同一个年化公式。指数只盖住一段时，账本也只按那一段重算。
   休市日取之前最近一次收盘，不取后来的；开了市却没有数的，是还没更新，那天不能比，双方一起退到都有数的那天。
   全部在本机算，账本不外传。 */
import { positive } from './history.js';
import { addDays, isTradingDay } from './market-days.js';
import { annualize, growthOf, yearsBetween } from './returns.js';

const parsed = new WeakMap();
/* 不是总回报指数的不用。已经是人民币的不再换汇。today 当天的美股还没收盘，没有数是正常的 */
export function readBenchmark(raw, today = '') {
  if (!raw || typeof raw !== 'object') return null;
  if (!parsed.has(raw)) parsed.set(raw, parse(raw));
  const found = parsed.get(raw);
  if (!found) return null;
  const { rows, ...rest } = found;
  const at = (date) => {
    const row = rows.findLast((item) => item.date <= date);
    if (!row) return null;
    for (let day = addDays(row.date, 1); day <= date; day = addDays(day, 1)) if (day !== today && isTradingDay(day)) return null;
    return row;
  };
  return { ...rest, at };
}
function parse(raw) {
  if (raw?.kind !== 'total-return' || !Array.isArray(raw.dates) || !Array.isArray(raw.index)) return null;
  const local = raw.currency === 'CNY';
  if (!local && (raw.currency !== 'USD' || !Array.isArray(raw.usdcny))) return null;
  const rows = raw.dates.map((date, at) => { const [index, rate] = [positive(raw.index[at]), local ? 1 : positive(raw.usdcny[at])]; return index && rate && /^\d{4}-\d\d-\d\d$/.test(date) ? { date, value: index * rate } : null; }).filter(Boolean).sort((left, right) => (left.date < right.date ? -1 : 1));
  if (!rows.length) return null;
  return { from: rows[0].date, to: rows.at(-1).date, hedged: false, local, rows };
}

const percent = (rate) => Math.round((rate * 100 + Number.EPSILON) * 100) / 100;
/* 把一串首尾相接的分段和指数放在一起，取两边都有数的最长一段。to 是最后一段说到哪天 */
function match(links, to, benchmark) {
  if (!benchmark) return null;
  const last = (item, index) => (index === links.length - 1 ? to : item.to);
  const first = links.findIndex((item) => benchmark.at(item.from));
  // 最后一次估值可以晚于最后一个收盘（周末、休市、当天还没收）；中途停更的，停在有数的那天
  const final = links.findLastIndex((item, index) => benchmark.at(last(item, index)) && (index === links.length - 1 || item.to <= benchmark.to));
  if (first < 0 || final < first) return null;
  const [start, end] = [links[first].from, last(links[final], final)];
  const [open, close] = [benchmark.at(start), benchmark.at(end)];
  if (open.date >= close.date) return null;
  const own = growthOf(links.slice(first, final + 1));
  if (own === null) return null;
  const growth = close.value / open.value;
  const years = yearsBetween(start, end);
  return { from: start, to: end, whole: first === 0 && final === links.length - 1, openedOn: open.date, closedOn: close.date, years, own, growth };
}
const lead = (own, other) => Math.round((percent(own) - percent(other)) * 100) / 100;

/* 全期：满一年的比年化，不满的比累计。领先多少按显示出来的两位小数相减，和看到的对得上 */
export function compareLife(life, benchmark) {
  const found = life && match(life.links, life.to, benchmark);
  if (!found) return null;
  const [own, other] = [annualize(found.own, found.years), annualize(found.growth, found.years)];
  const annual = own !== null && other !== null;
  const [ownRate, rate] = annual ? [own, other] : [found.own - 1, found.growth - 1];
  return { ...found, annual, ownRate, rate, lead: lead(ownRate, rate), ownTotal: found.own - 1, total: found.growth - 1 };
}
/* 某一年：同期指数涨跌 */
export function compareYear(row, benchmark) {
  const found = row.links.length ? match(row.links, row.to, benchmark) : null;
  return found && { ...found, ownRate: found.own - 1, rate: found.growth - 1, lead: lead(found.own - 1, found.growth - 1) };
}
