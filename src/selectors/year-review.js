/* 年报（G2）：某一年的买卖与打新合计，以及分享图上放哪几项。只读。 */
import { roundMoney } from '../utils.js';
import { soldProfits } from './company.js';

const known = (value) => value !== null && value !== undefined;
const sum = (list, of) => roundMoney(list.reduce((total, item) => total + of(item), 0));

/* 只数这一年里逐笔记下的。realizedCny 不含缺少买入成本的那几笔，unknown 是有几笔缺；一笔都算不出时给 null */
export function yearTrades(view, year) {
  const own = (date) => date.startsWith(String(year));
  const profits = soldProfits(view);
  const trades = view.trades.filter((item) => own(item.date)).map((item) => ({ ...item, realizedCny: profits.get(item.id) ?? null }));
  const [buys, sells] = ['buy', 'sell'].map((side) => trades.filter((item) => (item.side === 'sell') === (side === 'sell')));
  const priced = sells.filter((item) => known(item.realizedCny));
  const rounds = view.ipoRounds.filter((round) => own(round.buyDate) || round.sells.some((sell) => own(sell.date)));
  const sold = view.ipoRounds.flatMap((round) => round.sells).filter((sell) => own(sell.date));
  // 期权的收益算在了结那年；跨年没了结的，那年只有估值变化，在归因里
  const settled = view.options.flatMap((item) => item.events).filter((event) => own(event.date));
  // 在途说的是现在，只放在今年
  const open = own(view.today) ? view.ipoRounds.filter((round) => round.isOpen) : [];
  return {
    trades, buyCny: sum(buys, (item) => Math.abs(item.cashImpactCny)), sellCny: sum(sells, (item) => item.cashImpactCny),
    realizedCny: sells.length && !priced.length ? null : sum(priced, (item) => item.realizedCny), unknown: sells.length - priced.length, sells: sells.length,
    options: { opened: view.options.filter((item) => own(item.date)).length, settled: settled.length, realizedCny: sum(settled, (event) => event.realizedCny), open: own(view.today) ? view.options.filter((item) => item.status !== 'closed').length : 0 },
    ipo: { rounds: rounds.length, sold: sold.length, realizedCny: sum(sold, (sell) => sell.realizedPnlCny), open: open.length, remainingCny: sum(open, (round) => round.remainingCostCny) }
  };
}

/* ── 分享图 ──
   能放上去的只有这几项：年份、起止、收益率、近三年收益率、两个金额，和选了才有的持仓比例。账号、备注、依据从一开始就不拿。
   持仓比例只给排名和百分比，不给市值、股数和代码；公司名称另外选了才给。
   没有选“展示实际金额”时，金额连数都不给，图和文字里都不会有。全局隐藏金额时收益率也不给。 */
const TOP = 5;
const RANKS = ['一', '二', '三', '四', '五'];
/* 前五大和其余各占多少，单位是千分之一，加起来正好 1000（最大余数法）。
   分母是那份快照里全部股票的市值，和年度持仓页一样。有一只没有市值就不给，免得把其余的当成全部。why 是不给的原因 */
export function mixOf(item) {
  if (!item.book) return { why: item.emptied ? 'emptied' : 'blank', date: item.emptied || '' };
  const worth = new Map();
  item.book.items.forEach(({ symbol, valueCny }) => worth.set(symbol, (worth.get(symbol) ?? 0) + (valueCny > 0 ? valueCny : NaN)));
  const list = [...worth].map(([symbol, value]) => ({ symbol, value })).sort((left, right) => right.value - left.value);
  if (list.some(({ value }) => !Number.isFinite(value))) return { why: 'price', date: item.book.date };
  const rest = list.slice(TOP);
  const parts = [...list.slice(0, TOP), ...(rest.length ? [{ symbol: '', value: rest.reduce((sum_, { value }) => sum_ + value, 0) }] : [])];
  const whole = parts.reduce((sum_, { value }) => sum_ + value, 0);
  const exact = parts.map(({ value }) => (value / whole) * 1000);
  const tenths = exact.map(Math.floor);
  const short = 1000 - tenths.reduce((sum_, value) => sum_ + value, 0);
  // 四舍五入各算各的会凑成 99.9 或 100.1，差的几份补给零头最大的
  exact.map((value, index) => ({ index, part: Math.round((value - tenths[index]) * 1e9) })).sort((left, right) => right.part - left.part || left.index - right.index).slice(0, short).forEach(({ index }) => { tenths[index] += 1; });
  return { why: '', date: item.book.date, parts: parts.map(({ symbol }, index) => ({ symbol, tenths: tenths[index] })) };
}
/* 图上的那几行。没选名称的写持仓一到五；没有名字的公司也这样写，不拿代码顶上 */
function sharesOf(item, { named, nameOf }) {
  const { why, date, parts } = mixOf(item);
  if (why) return null;
  return { date, named, rows: parts.map(({ symbol, tenths }, index) => { const name = named && symbol ? String(nameOf(symbol) || '').trim() : ''; return { label: !symbol ? '其余' : name && name !== symbol ? name : `持仓${RANKS[index]}`, tenths, rest: !symbol }; }) };
}
export function posterOf(view, item, { reveal = false, hidden = false, ratio = false, names = false, nameOf = () => '' } = {}) {
  const money = reveal && !hidden;
  const rate = (one) => (hidden ? null : one.rate);
  const bars = view.returns.years.filter((one) => one.year <= item.year && one.year > item.year - 3 && known(one.rate)).map((one) => ({ year: one.year, rate: rate(one), rough: !hidden && one.unsettled === true })).reverse();
  return {
    year: item.year, from: item.partial.from ? item.from : '', to: item.current || item.partial.to ? item.to : '', hidden, money,
    // 现金或持股还有说不清的差额，图上的收益写明是估算
    rough: !hidden && item.unsettled === true, hasRate: known(item.rate), rate: rate(item), bars,
    hasGain: known(item.gainCny), gainCny: money ? item.gainCny : null, hasDividend: known(item.dividendCny), dividendCny: money ? item.dividendCny : null,
    // 全部隐藏时整块不给，连有几行、哪天的都不留
    shares: ratio && !hidden ? sharesOf(item, { named: names, nameOf }) : null
  };
}
