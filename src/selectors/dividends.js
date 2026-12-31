/* 股息页与台账用的汇总。只在读模型已有的逐笔派息上按年度、仓位相加，不另算金额，也不改旧版的筛选状态。 */
import { roundMoney } from '../utils.js';

export const BUCKETS = ['', 'core', 'income'];
/* 三段：已到账、已公告未收、预估。待核对和待派付都还没收到，归在第二段 */
export const partOf = (status) => (status === 'received' ? 0 : status === 'forecast' ? 2 : 1);
export const dateOf = (item) => item.payDate || item.exDate;
export const sumOf = (items) => roundMoney(items.reduce((total, item) => total + item.netCny, 0));
export const byDate = (left, right) => (dateOf(left) < dateOf(right) ? -1 : dateOf(left) > dateOf(right) ? 1 : 0);

/* 一个年度的合计。bucket 为 0 时是全部仓位。已经结束的年份只认确认到账的，不追加预估 */
export function dividendYear(view, year, bucket = 0) {
  const { dividends } = view;
  const live = year === dividends.past.year + 1;
  const match = (item) => !bucket || item.bucket === BUCKETS[bucket];
  const items = (live ? dividends.items : dividends.past.items).filter(match).sort(byDate);
  const parts = [0, 1, 2].map((part) => sumOf(items.filter((item) => partOf(item.status) === part)));
  if (live) {
    const total = roundMoney(parts.reduce((sum, value) => sum + value, 0));
    // 与旧版同一口径：去年有逐笔记录就用逐笔的；只有年度合计时分不出仓位，只在看全部时比较
    const before = bucket ? sumOf(dividends.past.items.filter((item) => match(item) && item.status === 'received')) : dividends.lastYearTotalCny;
    return { year, live, items, parts, totalCny: total, growth: before > 0 ? total / before - 1 : null, onlyTotal: false, recordedCny: parts[0] };
  }
  // 年度合计可能是手填的，以它为准。它分不出仓位，筛选后只能用逐笔记录
  const annual = view.years.find((item) => item.year === year)?.dividendCny ?? null;
  const received = items.some((item) => item.status === 'received');
  const onlyTotal = !received && annual > 0;
  // 什么记录都没有，是不知道，不是 0
  const known = received || items.length ? parts[0] : null;
  const total = bucket ? (onlyTotal ? null : known) : annual ?? known;
  return { year, live, items, parts: [total, parts[1], 0], totalCny: total, growth: null, onlyTotal, recordedCny: parts[0] };
}

/* 旧版曾按当前持股倒推开始记账以前的派息。那时持有多少并不知道，不是使用者的收款，也不用核对 */
export const guessed = (entry, openingDate) => entry.confirmed !== true && entry.sharesSource === 'current' && Boolean(openingDate) && entry.exDate < openingDate;

/* 去年的逐笔派息：确认到账的，以及到了派付日却一直没有确认的 */
export function pastPayouts(entries, year, { dateOfEntry, netOf, openingDate = '', isLate = () => false }) {
  return entries.filter((entry) => !guessed(entry, openingDate)).map((entry) => ({ entry, date: dateOfEntry(entry) })).filter(({ date }) => date.slice(0, 4) === String(year)).map(({ entry, date }) => ({
    sourceId: entry.sourceId, symbol: entry.symbol, bucket: entry.bucket === 'income' ? 'income' : 'core', status: entry.confirmed === true ? 'received' : 'due',
    exDate: entry.exDate, payDate: date, shares: entry.shares, netCny: roundMoney(netOf(entry)),
    amountPerShare: entry.amountPerShare, currency: entry.currency, late: entry.confirmed === true && isLate(entry.symbol, date)
  }));
}

/* 到了派付日、还没确认的。去年底该到的，过了年也还在这里 */
export const waitingOf = ({ dividends }) => [...dividends.past.items, ...dividends.items].filter((item) => item.status === 'due').sort(byDate);

/* 某一天为止该到的 */
export const waitingBy = (view, day) => waitingOf(view).filter((item) => item.payDate <= day);
/* 刚到派付日的，平时按今天到账。从补填以前某天的余额点进来，说明那天钱已经在账上，改按派付日 */
export const arrivedBy = (item, day, today) => (day && day < today && item?.payDate <= day ? { date: item.payDate } : {});

/* 首页和“记一笔”只提最近的，更早的在台账里核对。标题、明细和一起确认的都是这同一组 */
const RECENT_DAYS = 90;
export const recentWaiting = (view) => waitingOf(view).filter((item) => (Date.parse(view.today) - Date.parse(item.payDate)) / 86400000 <= RECENT_DAYS);

/* 某笔股息到账时是不是已经清仓。当天清仓、当天到账的不算 */
export function lateReceipts({ trades, sharesOn }) {
  const sells = trades.filter((trade) => trade.side === 'sell');
  return (symbol, date) => {
    const last = sells.reduce((latest, trade) => (trade.symbol === symbol && trade.date <= date && trade.date > latest ? trade.date : latest), '');
    return Boolean(last) && last < date && sharesOn(symbol, date) < 0.000001;
  };
}

/* 已清仓的公司。清仓后才到账的股息单独给出，总回报是已实现盈亏加全部实收，缺成本时不给 */
export function closedCompanies({ positions, trades, receipts, active }) {
  return positions.filter((item) => item.shares < 0.000001 && !active.has(item.symbol)).map((item) => {
    const closedOn = trades.filter((trade) => trade.symbol === item.symbol && trade.side === 'sell').reduce((last, trade) => (trade.date > last ? trade.date : last), '');
    const mine = receipts.filter((receipt) => receipt.symbol === item.symbol);
    const sum = (list) => roundMoney(list.reduce((total, receipt) => total + receipt.amountCny, 0));
    const received = sum(mine);
    return {
      symbol: item.symbol, closedOn, receivedCny: received, receivedAfterCny: sum(mine.filter((receipt) => receipt.date > closedOn)),
      totalReturnCny: item.realizedPnlComplete && item.realizedPnlCny !== null ? roundMoney(item.realizedPnlCny + received) : null
    };
    // 只补了更早的买入、卖出还没补上的，不算清仓
  }).filter((item) => item.closedOn).sort((left, right) => (left.closedOn === right.closedOn ? (left.symbol < right.symbol ? -1 : 1) : left.closedOn < right.closedOn ? 1 : -1));
}
