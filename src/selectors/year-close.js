/* 年末那份快照按成交日补上最后的收盘价（K2a）。
   美股 12 月 31 日的收盘，国内元旦早上才收到，当晚的快照用的还是前一个交易日的价格。
   不补的话，这一段涨跌会算进新的一年。补了以后归上一年，跨年的总数不变；存着的快照不改，原来记的数另外留着。
   只认写明了成交日的报价，不靠节假日表去猜。汇率仍用那份快照自己的。
   逐只补，再算合计：一涨一跌正好抵消的，合计不变，每只仍按自己的收盘。
   知道有晚到的收盘、却说不清当时用的是什么价格的，不动那份快照，标上 open；年后取到的价格没有凭据的，标上 undated，以后一直标着。
   两种都由页面写明暂估，不说成新一年刚赚的。 */
import { roundMoney } from '../utils.js';
import { MAX_GAP_DAYS, daysBetween } from './history.js';

const SLACK = 0.02;
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const differs = (left, right) => Math.abs(left - right) > 1e-6 * right;

function closeYear(point, { closeOn, seenOn, laterPrices, currencyOf }) {
  const list = point.holdings.map(({ symbol, shares }) => {
    const currency = currencyOf(symbol); const close = closeOn(symbol, point.date);
    return { symbol, shares, currency, rate: currency === 'CNY' ? 1 : point.rates[currency], close, seen: seenOn(symbol, point.date), later: close ? [] : laterPrices(symbol, point.date) };
  });
  const worth = (item, price) => item.shares * price * item.rate;
  const slack = Math.max(SLACK, list.length * 0.01);
  // 记下的价加起来对不上那天的股票总市值，快照当时用的就不是它们，一只都不能信
  if (list.every((item) => item.seen && item.rate) && Math.abs(point.stockCny - sum(list, (item) => worth(item, item.seen))) > slack) list.forEach((item) => { item.seen = null; });
  // 只差一只不知道当时按多少算的，从股票总市值里减出来
  const lacking = list.filter((item) => !item.seen); const rated = list.every((item) => item.rate);
  const rest = rated ? point.stockCny - sum(list.filter((item) => item.seen), (item) => worth(item, item.seen)) : null;
  const derived = lacking.length === 1 && rest > slack;
  if (derived) { lacking[0].seen = rest / worth(lacking[0], 1); lacking[0].derived = true; }
  const known = (item, price) => item.seen && (item.derived ? Math.abs(worth(item, price) - worth(item, item.seen)) <= slack : !differs(price, item.seen));
  const undated = list.filter((item) => item.later.some((price) => !known(item, price))).map((item) => item.symbol);
  const plain = undated.length ? { ...point, closing: { undated } } : point;
  const late = list.filter((item) => item.close);
  if (!late.length) return plain;
  const giveUp = () => { const symbols = late.filter((item) => item.close.seen > point.date && !known(item, item.close.price)).map((item) => item.symbol); return symbols.length ? { ...point, closing: { ...plain.closing, open: true, symbols } } : plain; };
  if (!rated) return giveUp();
  const told = late.filter((item) => !known(item, item.close.price));
  if (!told.length) return plain;
  // 每只当时按多少钱算的都说得清，逐只的差额就是准的，差一分也是真的；说不清的，只有全部都有收盘才能拿合计去比
  const clear = list.every((item) => item.seen) && (derived || Math.abs(rest) <= slack);
  if (!clear && late.length < list.length) return giveUp();
  const moved = clear ? sum(told, (item) => roundMoney(worth(item, item.close.price)) - roundMoney(worth(item, item.seen))) : sum(list, (item) => worth(item, item.close.price)) - point.stockCny;
  const deltaCny = clear || Math.abs(moved) > slack ? roundMoney(moved) : 0;
  // 合计在零头以内、又说不清逐只原来按多少算的：价格照收盘，不说成补过什么
  const quiet = !clear && !deltaCny;
  return {
    ...point, stockCny: roundMoney(point.stockCny + deltaCny), netCny: roundMoney(point.netCny + deltaCny),
    closing: { ...plain.closing, deltaCny, beforeCny: point.netCny, ...(quiet ? { quiet } : {}), items: late.map(({ symbol, currency, rate, close }) => ({ symbol, currency, rate, price: close.price, on: close.on, seenOn: close.seen })) }
  };
}

/* 年底最后一份停在 31 日以前的：那天的数不能改成后来的价，只标出之后到年底还有哪几只成交过，这段涨跌算在了下一年。
   没有凭据、后来的价又变过的，同样说不清 */
function missedClose(point, { closeOn, seenOn, laterPrices }) {
  const end = `${point.date.slice(0, 4)}-12-31`; const near = daysBetween(point.date, end) <= MAX_GAP_DAYS;
  const closes = point.holdings.map(({ symbol }) => ({ symbol, close: closeOn(symbol, end), seen: seenOn(symbol, point.date) }));
  const missed = closes.filter(({ close, seen }) => close && close.on > point.date && close.price !== seen).map((item) => item.symbol);
  const undated = near ? closes.filter(({ symbol, close, seen }) => !close && laterPrices(symbol, end).some((price) => !seen || differs(price, seen))).map((item) => item.symbol) : [];
  return missed.length || undated.length ? { ...point, closing: { ...(missed.length ? { missed } : {}), ...(undated.length ? { undated } : {}) } } : point;
}

/* points 从早到晚。只看每年最后一份，后面还有记录的 */
export const closeYears = (points, book) => points.map((point, index) => {
  const last = !point.live && points[index + 1]?.date.slice(0, 4) > point.date.slice(0, 4);
  if (!last || !point.sharesKnown || !point.holdings.length || point.netCny === null || !(point.stockCny > 0) || !['whole', 'added'].includes(point.makeup)) return point;
  return point.date.endsWith('-12-31') ? closeYear(point, book) : missedClose(point, book);
});
