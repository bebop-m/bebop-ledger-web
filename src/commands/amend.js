/* 改期初（G3）：接着改同一份账，不是另建一份。以前真实记下的每日快照、报价和汇率都留着。
   只改成本的，过去的记录一字不动。股数、现金或负债当初填错了的，那几天的合计跟着更正，
   用的是那一天自己的价格，不拿今天的去补。查不到那天价格的，那一天就空着，不留一个已知是错的数。 */
import { roundMoney, safeNumber } from '../utils.js';
import { positive } from '../selectors/history.js';
import { createPriceBook } from '../selectors/prices.js';
import { EPSILON, rows } from './basis.js';
import { currencyOf, symbolOf } from './security.js';

const sharesIn = (row) => new Map(rows(row.holdings).map((item) => [symbolOf(item?.symbol), safeNumber(item?.shares ?? item?.quantity, 0)]).filter(([, shares]) => shares > EPSILON));
const same = (left, right) => left.size === right.size && [...left].every(([symbol, shares]) => Math.abs((right.get(symbol) || 0) - shares) < EPSILON);

/* old 是改以前的账，next 是改以后的，today 是按改以后算出的今天那两行，新加的持仓照它的样子写进以前的记录 */
export function pastRows(old, next, { prices = null, today, daily = null, yearly = null }) {
  const since = next.positionOpeningDate;
  // 改成从零记起的，或起点挪到了后面的，起点以前不留
  const kept = (family) => rows(old[family]).filter((item) => since && String(item?.date || '') >= since);
  const shares = new Map(next.holdings.map((item) => [symbolOf(item.symbol), item.quantity]));
  const [cash, debt] = [next.currentCashCny, next.liabilityCny];
  const currency = (symbol) => next.quotes[symbol]?.currency || currencyOf(symbol);
  const book = createPriceBook({ file: prices, points: kept('dailySnapshots'), today, currencyOf: currency });
  const found = (symbol, date) => { const own = book.on(symbol, date); return own?.same ? own : null; };
  const write = (row, template) => [...shares].map(([symbol, count]) => ({ ...(rows(row.holdings).find((item) => symbolOf(item?.symbol) === symbol) || rows(template?.holdings).find((item) => item.symbol === symbol) || { symbol, bucket: 'core' }), shares: count }));

  /* 那天每股折合多少人民币：当天留下的持仓明细，只有一只时由合计反推，再查那天的收盘价 */
  const unitOn = (row, had, symbol) => {
    const held = rows(old.yearlyHoldings).find((item) => item?.date === row.date)?.holdings;
    const own = rows(held).find((item) => symbolOf(item?.symbol) === symbol);
    if (own?.shares > 0 && own.marketValueCny > 0) return own.marketValueCny / own.shares;
    if (had.size === 1 && had.has(symbol)) return positive(row.totalMarketValueCny / had.get(symbol));
    const close = found(symbol, row.date);
    return close && close.price * close.rate;
  };
  const day = (row) => {
    const had = sharesIn(row);
    const [still, money] = [same(had, shares), (row.cashCny ?? null) === cash && safeNumber(row.liabilityCny, 0) === debt];
    if (still && money) return row;
    let stock = safeNumber(row.totalMarketValueCny, 0);
    if (!still) {
      for (const symbol of new Set([...had.keys(), ...shares.keys()])) {
        const more = (shares.get(symbol) || 0) - (had.get(symbol) || 0);
        if (Math.abs(more) < EPSILON) continue;
        const unit = unitOn(row, had, symbol);
        if (!unit) return null;
        stock += more * unit;
      }
      stock = shares.size ? roundMoney(stock) : 0;
    }
    return { ...row, totalMarketValueCny: stock, liabilityCny: debt, cashCny: cash, cashModelActive: cash !== null, netCny: roundMoney(stock + (cash ?? 0) - debt), ...(still ? {} : { holdings: write(row, daily) }) };
  };
  const year = (row) => {
    if (same(sharesIn(row), shares)) return row;
    const holdings = write(row, yearly).map((item) => {
      const own = rows(row.holdings).find((one) => symbolOf(one?.symbol) === item.symbol);
      if (own?.shares > 0) return { ...item, marketValueCny: roundMoney(own.marketValueCny / own.shares * item.shares) };
      const close = found(item.symbol, row.date);
      return close && { ...item, price: close.price, marketValueCny: roundMoney(close.price * close.rate * item.shares) };
    });
    return holdings.length && holdings.every(Boolean) ? { ...row, holdings, totalMarketValueCny: roundMoney(holdings.reduce((sum, item) => sum + item.marketValueCny, 0)) } : null;
  };
  return { dailySnapshots: kept('dailySnapshots').map(day).filter(Boolean), yearlyHoldings: kept('yearlyHoldings').map(year).filter(Boolean) };
}
