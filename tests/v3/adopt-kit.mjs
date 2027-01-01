/* 第一次接上云端用的合成账本（K1）：同一本旧账，云端集中对过一次账，这台设备还是对账以前的样子。跨年，元旦打开。
   数都是手算的，写在注释里。只用虚构的股数和金额 */
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

const sample = SAMPLES.find((item) => item.id === 'normal');
const NORMAL = JSON.parse(sampleRaw(sample));
export const TODAY = '2027-01-01';
export const FIXED = 24; // 费用更正的买卖
export const LATER = 6; // 到账日更正的股息
/* 行情用同一份，只把时间挪到年末 */
export const market = { ...sample.market, updatedAt: '2026-12-31T07:00:00Z' };
const edited = (book, change) => { const next = structuredClone(book); change(next); return next; };
const day = (index) => new Date(Date.UTC(2026, 8, 1 + index)).toISOString().slice(0, 10);
const trade = (id, date, shares, price, more = {}) => ({ id, date, symbol: '600900.SH', side: 'buy', shares, price, currency: 'CNY', fxRate: 1, feeCny: 0, cashTrackedCny: -shares * price, bucket: 'core', note: '', createdAt: `${date}T02:00:00Z`, updatedAt: `${date}T02:00:00Z`, ...more });
/* 每笔买 10 股、20 元，共 −200 一笔，24 笔共 −4,800 */
const common = edited(NORMAL, (book) => {
  book.trades = [...Array.from({ length: FIXED }, (_, index) => trade(`tr_k1_${index}`, day(index), 10, 20)), ...book.trades];
  book.currentCashCny -= FIXED * 200;
});
const shot = (book, date, cashCny, netCny) => ({ ...structuredClone(book.dailySnapshots.at(-1)), date, cashCny, netCny, totalMarketValueCny: Math.round((netCny - cashCny + 10000 - 5000) * 100) / 100, holdings: book.dailySnapshots.at(-1).holdings.map((item) => (item.symbol === '600900.SH' ? { ...item, shares: item.shares + FIXED * 10 } : item)) });
/* 现价下的股票市值：343,000 + 240 × 28.65 = 349,876；打新在途 5,000；负债 10,000 */
const STOCK = 349876;
const net = (cash) => Math.round((STOCK + cash + 5000 - 10000) * 100) / 100;
/* 对账以前：现金 30,420.60 − 4,800 = 25,620.60 */
export const OLD_CASH = 25620.6;
export const OLD_NET = net(OLD_CASH);
/* 对账以后：24 笔各补 5 元费用 −120；余额另外对平 +300；补录一笔出金 −1,000。25,620.60 − 120 + 300 − 1,000 = 24,800.60 */
export const NEW_CASH = 24800.6;
export const NEW_NET = net(NEW_CASH);
const days = (book, cash, list) => { book.dailySnapshots = [...book.dailySnapshots, ...list.map((date) => shot(book, date, cash, net(cash)))]; };
/* 这台设备：旧版留下的。12 月 30 日那天云端没有，是按旧数算的 */
export const oldBook = edited(common, (book) => days(book, OLD_CASH, ['2026-12-29', '2026-12-30', '2026-12-31']));
export const newBook = edited(common, (book) => {
  book.trades = book.trades.map((item) => (item.id.startsWith('tr_k1_') ? { ...item, feeCny: 5, cashTrackedCny: -205 } : item));
  let left = LATER;
  book.dividendLedger = book.dividendLedger.map((item) => (item.confirmed && left > 0 ? (left -= 1, { ...item, receivedDate: new Date(Date.parse(`${item.receivedDate}T00:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10) }) : item));
  book.cashFlows = [{ id: 'cf_k1_out', date: '2026-10-20', type: 'withdrawal', amountCny: 1000, cashTrackedCny: -1000, note: '补录', createdAt: '2026-12-31T08:00:00Z', updatedAt: '2026-12-31T08:00:00Z' }, ...book.cashFlows];
  book.currentCashCny = NEW_CASH;
  days(book, NEW_CASH, ['2026-12-29', '2026-12-31']);
});
export const change = edited;
export const OLD = JSON.stringify(oldBook);
export const NEW = JSON.stringify(newBook);
