/* 收益从哪里来（G1）。一家公司赚了多少 ＝ 期末市值 − 期初市值 ＋ 买卖收支 ＋ 实收股息，再拆成股价、汇率、股息和费用。
   期初成本不影响：这里比的是年初值多少，不是当初花了多少。
   记账起点以前没有逐笔持股，从起点那天算起；算不到的部分单独列一行，各项加起来正好是全年收益。 */
import { roundMoney } from '../utils.js';
import { daysBetween } from './history.js';
import { openedCny, owedOn, settledCny } from './options.js';

const SHARE = 0.000001;
const MIN_DAYS = 30;
const sum = (list, of = (item) => item) => list.reduce((total, item) => total + of(item), 0);
const before = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/* 从期初走到期末，每两次成交之间股价变化和汇率变化分开算。年度归因和区间明细用的都是这一段 */
export function walk({ shares: held, start, end, within, currency, prices }) {
  let [shares, last, priceCny, fxCny] = [held, start, 0, 0];
  const step = (next) => {
    if (shares && last) { priceCny += shares * (next.price - last.price) * next.rate; fxCny += shares * last.price * (next.rate - last.rate); }
    last = next;
  };
  within.forEach((item) => {
    // 港股用人民币成交的，按当天汇率换回报价币种，才分得出股价和汇率
    const rate = item.currency === currency ? item.fxRate : prices.rateOn(currency, item.date) ?? last?.rate ?? 1;
    step({ price: item.price * item.fxRate / rate, rate });
    shares += item.side === 'sell' ? -item.shares : item.shares;
    if (Math.abs(shares) < SHARE) shares = 0;
  });
  if (end) step(end);
  return { priceCny, fxCny, shares };
}
/* 同一天先买后卖 */
export const inOrder = (list) => [...list].sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : left.side === right.side ? 0 : left.side === 'buy' ? -1 : 1));

/* 从 from 日终到 to 日终。股数按成交往回推，每两次成交之间股价变化和汇率变化分开算 */
function companyOf(symbol, { from, to, pricedOn, trades, sharesNow, prices, currency }) {
  const own = trades.filter((item) => item.symbol === symbol);
  const sharesOn = (date) => { const left = sharesNow - sum(own.filter((item) => item.date > date), (item) => (item.side === 'sell' ? -item.shares : item.shares)); return Math.abs(left) < SHARE ? 0 : left; };
  const within = inOrder(own.filter((item) => item.date > from && item.date <= to));
  const [held, kept] = [sharesOn(from), sharesOn(to)];
  if (!held && !kept && !within.length) return null;
  const [start, end] = [held ? prices.on(symbol, from) : null, kept ? prices.on(symbol, pricedOn) : null];
  const feeCny = -sum(within, (item) => item.feeCny);
  if ((held && !start) || (kept && !end)) return { covered: false, held, kept, startCny: null, priceCny: 0, fxCny: 0, feeCny: 0 };
  const { priceCny, fxCny } = walk({ shares: held, start, end, within, currency, prices });
  return { covered: true, held, kept, startCny: start ? held * start.price * start.rate : 0, startPrice: start?.price ?? null, endPrice: end?.price ?? null, priceCny, fxCny, feeCny };
}

/* 全年都拿着、两年每股收益都为正的，把股价变化再分成盈利和估值。盈利增长多少，股价就该涨多少，其余是估值 */
function splitOf(item, symbol, year, fundamentals) {
  const eps = (of) => { const row = fundamentals?.companies?.[symbol]?.years?.find((one) => one?.year === of); return Number(row?.eps) > 0 ? Number(row.eps) : null; };
  const [now, past] = [eps(year), eps(year - 1)];
  if (!item.held || !item.kept || !item.startPrice || now === null || past === null) return null;
  return Math.min(1, item.kept / item.held) * item.startCny * (now / past - 1);
}

/* 一家公司的期权在这段时间里赚了多少：收付的钱，减去欠的比期初多了多少。股票那一头不在里面，两边不重复 */
function optionGain(options, { from, to, valuedOn, rate }) {
  const inside = (date) => date > from && date <= to;
  return roundMoney(sum(options, (item) => (inside(item.date) ? openedCny(item) : 0) + sum(item.events.filter((one) => inside(one.date)), settledCny)
    - owedOn(item, to, rate(item.currency, valuedOn) || item.fxRate) + owedOn(item, from, rate(item.currency, from) || item.fxRate)));
}

export function buildContribution(row, { trades: all, receipts, holdings, prices, currencyOf, openingDate, ipoPnlCny, options = [], optionRate = () => 0, fundamentals, today }) {
  const start = row.from;
  const { to } = row;
  // 今年算到现在的，用现价
  const pricedOn = row.live ? today : to;
  const opened = !openingDate || openingDate > to ? null : openingDate > start ? before(openingDate) : start;
  // 记账没几天就过年的，那几天的股价变化说明不了这一年，不列
  const from = opened && opened !== start && daysBetween(opened, to) < Math.min(MIN_DAYS, daysBetween(start, to) / 2) ? null : opened;
  const trades = all.filter((item) => !item.early);
  const paid = receipts.filter((item) => item.date > start && item.date <= to);
  const dividendOf = (symbol) => sum(paid.filter((item) => item.symbol === symbol), (item) => item.amountCny);
  const symbols = [...new Set([...holdings.filter((item) => item.shares > 0).map((item) => item.symbol), ...trades.map((item) => item.symbol), ...paid.map((item) => item.symbol), ...options.map((item) => item.symbol)])];
  const companies = symbols.map((symbol) => {
    const own = from ? companyOf(symbol, { from, to, pricedOn, trades, sharesNow: holdings.find((item) => item.symbol === symbol)?.shares || 0, prices, currency: currencyOf(symbol) }) : null;
    const dividendCny = roundMoney(dividendOf(symbol));
    const optionCny = optionGain(options.filter((item) => item.symbol === symbol), { from: start, to, valuedOn: pricedOn, rate: optionRate });
    if (!own && !dividendCny && !optionCny) return null;
    const [priceCny, fxCny, feeCny] = own ? [own.priceCny, own.fxCny, own.feeCny].map(roundMoney) : [0, 0, 0];
    const earnings = own?.covered ? splitOf(own, symbol, row.year, fundamentals) : null;
    return { symbol, covered: own ? own.covered : Boolean(dividendCny || optionCny) && Boolean(from), startCny: own?.startCny ?? null, dividendCny, ...(optionCny ? { optionCny } : {}), priceCny, fxCny, feeCny, earningsCny: earnings === null ? null : roundMoney(earnings), valuationCny: earnings === null ? null : roundMoney(priceCny - roundMoney(earnings)), gainCny: roundMoney(dividendCny + optionCny + priceCny + fxCny + feeCny) };
  }).filter(Boolean).sort((left, right) => right.gainCny - left.gainCny);

  const add = (key) => roundMoney(sum(companies, (item) => item[key] ?? 0));
  const known = companies.filter((item) => item.earningsCny !== null);
  const total = row.gainCny;
  // 手填的全年股息以手填为准；逐笔记着的，只算进这段时间里的
  const dividendCny = ['manual', 'rate', 'archive'].includes(row.sources.dividend) ? row.dividendCny : add('dividendCny');
  const split = known.length > 0;
  const items = [
    ['dividend', dividendCny], ...(split ? [['earnings', add('earningsCny')], ['valuation', add('valuationCny')]] : []),
    ['price', roundMoney(sum(companies.filter((item) => item.earningsCny === null), (item) => item.priceCny))], ['fx', add('fxCny')], ['option', add('optionCny')], ['ipo', ipoPnlCny ?? 0], ['fee', add('feeCny')]
  ].filter(([, value]) => value);
  const rest = total === null ? null : roundMoney(total - sum(items, ([, value]) => value));
  if (rest) items.push(['rest', rest]);
  const listed = roundMoney(sum(companies, (item) => item.gainCny) + (ipoPnlCny ?? 0));
  const held = companies.filter((item) => item.startCny);
  return {
    from, to, whole: from === start, items: items.map(([key, amountCny]) => ({ key, amountCny })), companies, ipoCny: ipoPnlCny ?? 0,
    // 公司合计之外的：起点以前的、手填与逐笔的差额、没有价格的
    companyRestCny: total === null ? null : roundMoney(total - listed), uncovered: companies.filter((item) => !item.covered).map((item) => item.symbol),
    splitCoverage: split ? sum(known, (item) => item.startCny) / Math.max(1, sum(held, (item) => item.startCny)) : 0
  };
}
