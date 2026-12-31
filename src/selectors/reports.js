/* 财报日程。来源是公开数据 report_calendar.json，只留账本里现在持有的公司。
   日期分三种：已披露或公告确认、交易所预约、第三方估计。估计的日期要让人看得出来。
   过了日期不等于已经披露，只有来源标为确认的才算；其余写「未见披露确认」。 */
import { formatDateLabel, formatLocalDate, normalizeSymbol } from '../utils.js';
import { STALE_DAYS, daysBetween } from './history.js';

const STATUS = ['confirmed', 'scheduled', 'estimated'];
/* 过去一年收录过四次以上披露的公司，各次财报都齐了，才按去年的日期推下一次。
   只见过一次中期业绩的，下一次多半是没收录过的年报，推出来会错 */
const FULL_YEAR = 4;

function clean(item) {
  const symbol = normalizeSymbol(item?.symbol);
  const date = formatDateLabel(item?.reportDate);
  if (!symbol || !date) return null;
  return {
    symbol, date, type: String(item.reportType || '').trim() || '财报',
    period: formatDateLabel(item.fiscalPeriodEnd) || '', certainty: STATUS.includes(item.dateStatus) ? item.dateStatus : 'estimated'
  };
}

function expect(list, today) {
  const past = list.filter((item) => item.date < today && daysBetween(item.date, today) <= 366);
  if (new Set(past.map((item) => `${item.date}|${item.type}`)).size < FULL_YEAR) return null;
  const next = past.map((item) => ({ ...item, date: `${Number(item.date.slice(0, 4)) + 1}${item.date.slice(4)}`, type: item.type.replace(/^\d{4}\s*/, '').replace('年中报', '中报'), period: '', certainty: 'inferred' })).sort((left, right) => left.date.localeCompare(right.date));
  const first = next.find((item) => item.date >= today);
  // 年报和一季报常在同一天出
  return first ? { ...first, type: [...new Set(next.filter((item) => item.date === first.date).map((item) => item.type))].join('、') } : null;
}

export function buildReports(payload, { symbols, today }) {
  const loaded = Boolean(payload && Array.isArray(payload.events));
  const stamp = loaded && payload.updatedAt ? new Date(payload.updatedAt) : null;
  const updatedOn = stamp && !Number.isNaN(stamp.getTime()) ? formatLocalDate(stamp) : null;
  const held = new Set(symbols);
  const events = (loaded ? payload.events : []).map(clean).filter((item) => item && held.has(item.symbol));
  const nearest = (list) => { const first = new Map(); list.forEach((item) => { if (!first.has(item.symbol)) first.set(item.symbol, item); }); return [...first.values()]; };
  // 同一天的按持仓顺序排，和持仓页一致
  const rank = new Map(symbols.map((symbol, index) => [symbol, index]));
  const byRank = (left, right) => (rank.get(left.symbol) ?? 0) - (rank.get(right.symbol) ?? 0);
  const soonest = (left, right) => left.date.localeCompare(right.date) || byRank(left, right);
  const latest = (left, right) => right.date.localeCompare(left.date) || byRank(left, right);
  const upcoming = nearest(events.filter((item) => item.date >= today).sort(soonest));
  const past = nearest(events.filter((item) => item.date < today).sort(latest));
  const waiting = symbols.filter((symbol) => !upcoming.some((item) => item.symbol === symbol));
  const expected = waiting.map((symbol) => expect(events.filter((item) => item.symbol === symbol), today)).filter(Boolean).sort(soonest);
  // 每家公司最近的一次，没有持有的也算，给公司档案用
  const company = {};
  (loaded ? payload.events : []).map(clean).filter(Boolean).forEach((item) => { (company[item.symbol] ||= []).push(item); });
  Object.entries(company).forEach(([symbol, list]) => { company[symbol] = { next: list.filter((item) => item.date >= today).sort(soonest)[0] || expect(list, today), last: list.filter((item) => item.date < today).sort(latest)[0] || null }; });
  return {
    company, loaded, updatedOn, stale: loaded && (!updatedOn || daysBetween(updatedOn, today) > STALE_DAYS),
    upcoming, past, expected, undated: waiting.filter((symbol) => !expected.some((item) => item.symbol === symbol))
  };
}
