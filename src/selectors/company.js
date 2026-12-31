/* 公司档案用的汇总（D1）。只整理读模型里已有的成交、实收与持仓，不另算一套成本或收益。
   公司以证券代码为准：清仓后再买回，仍是同一份档案，旧记录一直都在。 */
import { summarizeDividendOnDate } from '../compute.js';
import { roundMoney } from '../utils.js';
import { byDate, dateOf, sumOf } from './dividends.js';

const EPSILON = 0.000001;
const YEARS_OF_FEED = 5;
const total = (items, key) => roundMoney(items.reduce((sum, item) => sum + item[key], 0));

/* 历年每股分红，按除权日归年，只给完整的年份。行情最多回看五年，最早那一年多半不全，不列；
   开始派息以后某年没派是 0，开始之前不补 0 */
export function yearlyPerShare(quotes, today) {
  const now = Number(today.slice(0, 4));
  const from = now - YEARS_OF_FEED + 1;
  return Object.fromEntries(Object.entries(quotes).map(([symbol, quote]) => {
    const list = (quote.dividends || []).filter((item) => item && item.exDate);
    const dates = [...new Set(list.map((item) => item.exDate))];
    const amount = (year) => Number(dates.filter((date) => Number(date.slice(0, 4)) === year).reduce((sum, date) => sum + summarizeDividendOnDate(list, date, quote.currency, { skipAnnounced: true }).total, 0).toFixed(6));
    const years = Array.from({ length: now - from }, (_, index) => ({ year: from + index, amount: amount(from + index) }));
    const first = years.findIndex((item) => item.amount > 0);
    return [symbol, { currency: quote.currency, years: first < 0 ? [] : years.slice(first) }];
  }).filter(([, item]) => item.years.length));
}

/* 账本里出现过的公司，持有的在前，按市值；清仓的在后，最近清仓的在前 */
export function companyIndex(view) {
  const active = view.holdings.filter((item) => item.shares > EPSILON).sort((left, right) => (right.marketValueCny ?? -1) - (left.marketValueCny ?? -1));
  const closed = view.closed.map((item) => ({ ...item, bucket: view.trades.find((trade) => trade.symbol === item.symbol)?.bucket || 'core' }));
  const seen = new Set([...active, ...closed].map((item) => item.symbol));
  const others = [...new Set(view.receipts.map((item) => item.symbol))].filter((symbol) => !seen.has(symbol));
  return { active, closed, others };
}

const startOf = (view, symbol) => view.openings.find((item) => item.symbol === symbol) || { shares: 0, unknown: 0, costCny: 0, rest: 0 };
/* 从头回放这家公司的成交，说出每一笔是首次买入、再次买入还是全部卖出，并给出每次卖出的盈亏。
   先后与成本算法都照旧版汇总：没有成本的期初股份先卖，其余按平均成本，所以逐笔加起来就是汇总数 */
function steps(view, symbol, opening) {
  // 开始记账以前的买卖自成一段，从 0 股算起；之后从期初持股接着算
  let [shares, unknown, cost, traded, started] = [0, 0, 0, false, false];
  const begin = () => { if (!started) { started = true; shares = opening.shares; unknown = opening.unknown; cost = opening.costCny; traded ||= shares > 0; } };
  // 读模型里从近到远
  return view.trades.filter((item) => item.symbol === symbol).reverse().map((item) => {
    if (!item.early) begin();
    const before = shares;
    let profitCny = null;
    if (item.side === 'sell') {
      const blind = Math.min(item.shares, unknown);
      const priced = Math.max(0, shares - unknown);
      const out = priced > 0 ? cost / priced * (item.shares - blind) : 0;
      // 卖出的股份里只要有一股没有成本，这笔的盈亏就不给
      if (blind < EPSILON) profitCny = roundMoney(item.cashImpactCny - out);
      unknown -= blind;
      cost -= out;
    } else cost -= item.cashImpactCny;
    shares = Math.max(0, shares + (item.side === 'sell' ? -item.shares : item.shares));
    if (shares < EPSILON) { shares = 0; cost = 0; }
    const label = item.side === 'sell' ? (shares < EPSILON ? '全部卖出' : '卖出') : before >= EPSILON ? '买入' : traded ? '再次买入' : '首次买入';
    traded = true;
    return { kind: 'trade', label, profitCny, ...item };
  });
}

/* 每一笔卖出赚了多少，和公司档案里写的是同一个数。缺少买入成本的给 null */
export function soldProfits(view) {
  const symbols = new Set(view.trades.filter((item) => item.side === 'sell').map((item) => item.symbol));
  return new Map([...symbols].flatMap((symbol) => steps(view, symbol, startOf(view, symbol)).filter((item) => item.side === 'sell').map((item) => [item.id, item.profitCny])));
}

export function companyProfile(view, symbol) {
  const holding = view.holdings.find((item) => item.symbol === symbol) || null;
  const position = view.positions.find((item) => item.symbol === symbol) || null;
  const receipts = view.receipts.filter((item) => item.symbol === symbol);
  const start = startOf(view, symbol);
  const opening = start.shares;
  const held = Boolean(holding) && holding.shares > EPSILON;
  if (!held && !position && !receipts.length) return null;

  const trades = steps(view, symbol, start);
  const closed = held ? null : view.closed.find((item) => item.symbol === symbol) || null;
  const waiting = [...view.dividends.past.items, ...view.dividends.items].filter((item) => item.symbol === symbol && item.status !== 'received').sort(byDate);
  const receivedCny = total(receipts, 'amountCny');
  const lateCny = total(receipts.filter((item) => item.late), 'amountCny');

  /* 三项：浮动、已实现、实收股息。缺成本的股份不参与前两项，其余照算 */
  const unrealizedCny = !held ? 0 : holding.unrealizedPnlCny ?? holding.knownUnrealizedPnlCny;
  const realizedCny = position ? position.realizedPnlCny : 0;
  const complete = (!held || holding.unrealizedPnlCny !== null) && (!position || position.realizedPnlComplete);
  const parts = [unrealizedCny, realizedCny, receivedCny];

  // 已经发生的事按时间倒排；同一天里，后记的成交在前
  const events = [
    ...trades.map((item, index) => ({ ...item, order: index })),
    ...receipts.map((item) => ({ kind: 'receipt', order: -1, ...item })),
    ...waiting.filter((item) => item.status === 'due').map((item) => ({ kind: 'payout', order: -1, date: dateOf(item), ...item })),
    // 更早的买卖已经说明来历的，不再重复列
    ...(start.rest > EPSILON ? [{ kind: 'opening', order: -2, date: view.openingDate || '', shares: start.rest, priced: start.unknown < EPSILON }] : [])
  ].sort((left, right) => (left.date === right.date ? right.order - left.order : left.date < right.date ? 1 : -1));
  const byYear = (items) => Object.entries(Object.groupBy(items, (item) => item.date.slice(0, 4))).sort(([left], [right]) => (left < right ? 1 : -1)).map(([year, list]) => ({ year, items: list }));

  return {
    symbol, held, holding, closed, opening, start, gap: view.earlyGaps.find((item) => item.symbol === symbol) || null, trades, waiting, receipts,
    bucket: held ? holding.bucket : trades.at(-1)?.bucket || 'core',
    receivedCny, lateCny, unrealizedCny, realizedCny, complete,
    returnCny: complete ? roundMoney(parts.reduce((sum, value) => sum + value, 0)) : null,
    // 缺成本时，已经知道的部分合计。只有股息知道，就是股息
    knownCny: roundMoney(parts.reduce((sum, value) => sum + (value ?? 0), 0)),
    // 已卖出的股份里有没有缺成本的
    soldUnknown: Boolean(position) && !position.realizedPnlComplete,
    perShare: view.perShare[symbol] || null,
    events, years: byYear(events), receiptYears: byYear(receipts).map((item) => ({ ...item, amountCny: total(item.items, 'amountCny') })),
    waitingCny: sumOf(waiting)
  };
}
