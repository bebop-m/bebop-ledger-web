/* 某一年年末（今年是现在）拿着哪些股票（G1）。
   先用账本每年留下的持仓快照，没有就用年底那几天的每日快照配历史价格。股数有、价格没有的，只列股数，不猜市值。
   只认那一年里的日期。年底前最后一次记的是一只都没有，就是清仓了，不往前找还有股票的那天。 */
import { roundMoney } from '../utils.js';
import { MAX_GAP_DAYS, daysBetween } from './history.js';

const isNumber = (value) => value !== null && value !== '' && Number.isFinite(Number(value));
/* 一只都没列，只有股票市值也记着 0 才是真的没有。没有这一项的，说明不了什么 */
const bare = (raw) => Array.isArray(raw?.holdings) && !raw.holdings.some((item) => Number(item?.shares) > 0) && isNumber(raw.totalMarketValueCny) && Number(raw.totalMarketValueCny) === 0;
const sharesIn = (list) => JSON.stringify([...list.reduce((all, { symbol, shares }) => (shares > 0 ? all.set(symbol, (all.get(symbol) || 0) + shares) : all), new Map())].sort());

const total = (items) => (items.length && items.every((item) => item.valueCny !== null) ? roundMoney(items.reduce((sum, item) => sum + item.valueCny, 0)) : null);

/* 返回 { book, emptied }：book 是那时的持仓，emptied 是确知一只都没有的日期。两个都空，就是没有留下 */
export function yearBook(row, { holdings, points, yearly, stated = [], prices, currencyOf, asOf }) {
  const end = `${row.year}-12-31`;
  const make = (date, list, stockCny = null) => {
    const items = list.filter((item) => item.shares > 0).sort((left, right) => (right.valueCny ?? -1) - (left.valueCny ?? -1));
    return items.length ? { date, items, stockCny: stockCny ?? total(items) } : null;
  };
  /* 年末按成交日补过收盘的（year-close.js），持仓和占比也用同一个价，合计和那天的净资产对得上 */
  const settle = (book) => {
    const point = book && points.find((item) => item.date === book.date && item.closing?.items);
    if (!point) return book;
    const closes = new Map(point.closing.items.map((item) => [item.symbol, item]));
    const items = book.items.map((item) => { const close = closes.get(item.symbol); return close ? { ...item, price: close.price, currency: close.currency, valueCny: roundMoney(close.price * close.rate * item.shares) } : item; });
    return { ...book, items: items.sort((left, right) => (right.valueCny ?? -1) - (left.valueCny ?? -1)), stockCny: point.stockCny };
  };
  const answer = (found, emptied = '') => { const book = row.current ? found : settle(found); return wrap(book, emptied); };
  const wrap = (book, emptied) => ({ book, emptied: book ? '' : emptied });
  if (row.current) return answer(make(asOf, holdings.map((item) => ({ symbol: item.symbol, shares: item.shares, bucket: item.bucket, price: item.price, currency: item.currency, valueCny: item.marketValueCny }))), asOf);

  const near = (date) => Boolean(date) && date.startsWith(String(row.year)) && date <= end && daysBetween(date, end) <= MAX_GAP_DAYS;
  const kept = yearly.find((item) => item.year === row.year && item.holdings.length && near(item.date));
  const point = points.findLast((item) => !item.live && item.sharesKnown && near(item.date));
  const gone = [...stated].map((item) => ({ raw: item, date: String(item?.date || '').slice(0, 10) })).filter(({ raw, date }) => Number(raw?.year) === row.year && near(date) && bare(raw)).map(({ date }) => date).sort().at(-1) || '';
  const last = [kept?.date || '', point?.holdings.length ? point.date : ''].sort().at(-1);
  const emptied = [gone, point && !point.holdings.length ? point.date : ''].sort().at(-1);
  if (emptied && emptied > last) return answer(null, emptied);
  // 年度快照以后又买卖过的，用后来那天的
  if (kept && !(point && point.date > kept.date && sharesIn(point.holdings) !== sharesIn(kept.holdings))) {
    return answer(make(kept.date, kept.holdings.map(({ symbol, shares, bucket, price, currency, marketValueCny }) => {
      const found = prices.cnyOn(symbol, kept.date);
      return { symbol, shares, bucket, price: price || null, currency, valueCny: marketValueCny || (found === null ? null : roundMoney(found * shares)) };
    }), kept.totalMarketValueCny || null));
  }
  return answer(point?.holdings.length ? make(point.date, point.holdings.map(({ symbol, shares, bucket = '' }) => {
    const found = prices.on(symbol, point.date);
    return { symbol, shares, bucket, price: found?.price ?? null, currency: currencyOf(symbol), valueCny: found ? roundMoney(found.price * found.rate * shares) : null };
  }), point.stockCny) : null);
}
