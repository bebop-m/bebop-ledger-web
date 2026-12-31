/* 企业经营（D2）：年报指标、历年分红，以及现在的股息率、市盈率与过去各年相比处在什么位置。
   来源是公开数据 fundamentals.json。历史上的每个点都是一个完整年度：当年每股派息或每股收益，对当年平均股价。
   没有逐日价格，所以不画逐日曲线。年数不够时只给见过的范围，不排名次。 */
import { summarizeDividendOnDate } from '../compute.js';
import { formatDateLabel, formatLocalDate, normalizeSymbol, resolveFxRate } from '../utils.js';

/* 少于五年就不说“高于几年”，少于三年连范围也不给 */
export const RANK_YEARS = 5;
const RANGE_YEARS = 3;
const GROWTH_SPAN = 5;
/* 盈利年均增速超过两成，或年均、最近一年降了一成以上，过去的速度就说明不了什么，不和股息率相加 */
const FAST = 0.2;
const DROP = -0.1;
/* 至少四份年报，才把盈利增速和股息率相加 */
const SUM_REPORTS = 4;
const DAY_MS = 86400000;

const number = (value) => (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);
const tidy = (value) => Number(value.toFixed(6));

/* 头尾两个完整年度之间的年均增速，最多回看五年。头尾都要大于 0 */
function growthOf(rows) {
  const last = rows.at(-1);
  if (!last || !(last.value > 0)) return null;
  const first = rows.find((item) => item.value > 0 && last.year - item.year <= GROWTH_SPAN && last.year - item.year >= 2);
  if (!first) return null;
  const before = rows.find((item) => item.year === last.year - 1);
  return { from: first.year, to: last.year, rate: (last.value / first.value) ** (1 / (last.year - first.year)) - 1, recent: before?.value > 0 ? last.value / before.value - 1 : null };
}

/* 现在的数放在过去各年里比 */
function standing(points, now) {
  if (now === null || points.length < RANGE_YEARS) return null;
  const sorted = [...points].sort((left, right) => left.value - right.value);
  return { years: points.length, ranked: points.length >= RANK_YEARS, below: points.filter((item) => item.value < now).length, low: sorted[0], high: sorted.at(-1), mean: points.reduce((sum, item) => sum + item.value, 0) / points.length };
}

/* 近 12 个月里的特别股息。和过去比时要去掉，否则一次性的钱会让现价显得便宜 */
function specialWithinYear(quote, currency, today) {
  const from = formatLocalDate(new Date(Date.parse(`${today}T00:00:00Z`) - 365 * DAY_MS));
  const dates = [...new Set((quote?.dividends || []).map((item) => formatDateLabel(item?.exDate)))].filter((date) => date > from && date <= today);
  return dates.reduce((sum, date) => { const { total, regular } = summarizeDividendOnDate(quote.dividends, date, currency, { skipAnnounced: true }); return sum + total - regular; }, 0);
}

function readCompany(raw, { price, dividendPerShare, quote, rates, thisYear, today }) {
  const rows = (Array.isArray(raw.years) ? raw.years : []).filter((item) => item && number(item.year)).map((item) => ({ ...item, year: Number(item.year) })).sort((left, right) => left.year - right.year);
  const { currency } = raw;
  const statementCurrency = raw.statementCurrency || currency;
  const bank = /bank/i.test(raw.industry || '');

  // 年报只出整年的，有每股收益的那几年就是有年报的
  const reports = rows.filter((item) => number(item.eps) !== null).map((item, index, list) => {
    const previous = list[index - 1];
    const eps = Number(item.eps);
    return {
      year: item.year, eps, roe: number(item.roe), debtRatio: number(item.debtRatio), payoutRatio: eps > 0 ? number(item.payoutRatio) : null,
      // 银行的经营现金主要是存贷款进出，和分红能力无关
      coverage: bank ? null : number(item.fcfDividendCoverage),
      epsGrowth: previous?.year === item.year - 1 && Number(previous.eps) > 0 ? eps / Number(previous.eps) - 1 : null
    };
  });
  const report = reports.at(-1) || null;

  // 今年还没派完，不和整年比。开始派息以后，有股价却没派息的年份是 0
  const whole = rows.filter((item) => item.year < thisYear);
  const paying = whole.slice(Math.max(0, whole.findIndex((item) => number(item.dividendPerShare) > 0)));
  const dividends = paying.some((item) => number(item.dividendPerShare) > 0) ? paying.map((item) => {
    const amount = number(item.dividendPerShare) || 0;
    const special = Math.min(amount, number(item.specialDividendPerShare) || 0);
    return { year: item.year, amount, special, regular: tidy(amount - special) };
  }) : [];
  const averages = new Map(whole.map((item) => [item.year, number(item.avgPrice)]));

  const yieldRate = price && dividendPerShare !== null ? dividendPerShare / price : null;
  const special = Math.min(dividendPerShare || 0, specialWithinYear(quote, currency, today));
  const regularYield = yieldRate === null ? null : (dividendPerShare - special) / price;
  // 整年只有特别股息的年份，常规部分是多少分不清，不算进来
  const yields = dividends.filter((item) => averages.get(item.year) > 0 && !(item.special > 0 && item.regular === 0)).map((item) => ({ year: item.year, value: item.regular / averages.get(item.year) }));

  const exchange = resolveFxRate(currency, rates) / resolveFxRate(statementCurrency, rates);
  const pe = price && report?.eps > 0 ? price * exchange / report.eps : null;
  const multiples = reports.filter((item) => item.eps > 0 && averages.get(item.year) > 0).map((item) => ({ year: item.year, value: averages.get(item.year) * exchange / item.eps }));

  const growth = {
    dividend: growthOf(dividends.map((item) => ({ year: item.year, value: item.regular }))),
    eps: growthOf(reports.map((item) => ({ year: item.year, value: item.eps }))),
    shares: growthOf(rows.filter((item) => number(item.sharesOutstanding) > 0).map((item) => ({ year: item.year, value: Number(item.sharesOutstanding) })))
  };
  // 股本一年变动过半多半是拆股，不是回购或增发
  if (growth.shares && Math.abs(growth.shares.rate) > 0.5) growth.shares = null;
  // 首尾相隔三年不等于有四份年报。份数不够，或者最近一年的变化算不出来，就不相加
  const filed = growth.eps ? reports.filter((item) => item.year >= growth.eps.from && item.year <= growth.eps.to).length : 0;
  const steady = filed >= SUM_REPORTS && growth.eps.rate <= FAST && growth.eps.rate > DROP && growth.eps.recent !== null && growth.eps.recent > DROP;

  const [previous, latest] = dividends.slice(-2);
  return {
    symbol: raw.symbol, currency, statementCurrency, industry: raw.industry || '', price, priceCny: price ? price * resolveFxRate(currency, rates) : null,
    dividendPerShare, dividendPerShareCny: dividendPerShare === null ? null : dividendPerShare * resolveFxRate(currency, rates),
    report, reports, dividends, dividendChange: latest && previous.regular > 0 ? latest.regular / previous.regular - 1 : null,
    yieldRate, regularYield, special, yields, yieldStanding: regularYield > 0 ? standing(yields, regularYield) : null,
    pe, loss: Boolean(report) && report.eps <= 0, multiples, peStanding: standing(multiples, pe),
    growth, reference: steady && yieldRate !== null ? regularYield + growth.eps.rate : null
  };
}

/* now(symbol) 给出现价与近 12 个月每股股息，和持仓页用的是同一份 */
export function buildBusiness(payload, { now, quotes, rates, today }) {
  const loaded = Boolean(payload && payload.companies && typeof payload.companies === 'object');
  const stamp = loaded && payload.updatedAt ? new Date(payload.updatedAt) : null;
  const companies = {};
  Object.entries(loaded ? payload.companies : {}).forEach(([key, raw]) => {
    const symbol = normalizeSymbol(key);
    if (!symbol || !raw || typeof raw !== 'object') return;
    const item = readCompany({ ...raw, symbol }, { ...now(symbol), quote: quotes[symbol], rates, today, thisYear: Number(today.slice(0, 4)) });
    if (item.report || item.dividends.length) companies[symbol] = item;
  });
  return { loaded, updatedOn: stamp && !Number.isNaN(stamp.getTime()) ? formatLocalDate(stamp) : null, companies };
}

/* 同一行业里收录了的公司，股息率高的在前 */
export function peersOf(view, symbol) {
  const { companies } = view.business;
  const { industry } = companies[symbol] || {};
  if (!industry) return [];
  return Object.values(companies).filter((item) => item.industry === industry).sort((left, right) => (right.yieldRate ?? -1) - (left.yieldRate ?? -1));
}

/* 排行。没有这项数据的、亏损的不排 */
export const MEASURES = [
  { name: '股息率', value: (item) => item.yieldRate, better: 'high' },
  { name: '市盈率', value: (item) => item.pe, better: 'low' },
  { name: '净资产收益率', value: (item) => item.report?.roe ?? null, better: 'high' }
];
export function rankCompanies(items, measure) {
  const { value, better } = MEASURES[measure];
  const known = items.map((item) => ({ item, score: value(item) })).filter(({ score }) => score > 0);
  return known.sort((left, right) => (better === 'low' ? left.score - right.score : right.score - left.score));
}
