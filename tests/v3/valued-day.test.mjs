/* G2 观察项：净资产算到哪一天。只刷新抓取时间不往后挪，真有新报价、汇率变了、到账或校准才往后。答案写在注释里 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { openLedger } = await import('../../src/selectors/read-model.js');

/* 2026-08-13 周四、14 周五、15 周六、16 周日、17 周一 */
const [THU, FRI, SAT, SUN, MON, TUE] = ['2026-08-13', '2026-08-14', '2026-08-15', '2026-08-16', '2026-08-17', '2026-08-18'];
const [A, H] = ['600900.SH', '00700.HK'];
const at = (day) => `${day}T07:00:00Z`;
/* held：每只多少股；quotes：每只什么时候成交、多少钱；hkd：这次取到的港元汇率；shots：[日期, 净值, 港元汇率] */
function open({ today, fetched = today, held = { [A]: 100 }, quotes, hkd = 0.9, shots = [], ...more }) {
  const rates = { CNY: 1, USD: 7, HKD: hkd };
  const holdings = Object.entries(held).map(([symbol, quantity], index) => ({ localId: index + 1, symbol, quantity, bucket: 'core', accountType: 'default', taxRateOverride: '0', dividendPerShareTtmOverride: '', createdAt: at('2020-01-01'), updatedAt: at('2020-01-01') }));
  const snap = ([date, netCny, rate = 0.9]) => ({ date, netCny, totalMarketValueCny: netCny, cashCny: 0, liabilityCny: 0, cashModelActive: true, rates: { ...rates, HKD: rate }, holdings: Object.entries(held).map(([symbol, shares]) => ({ symbol, shares, bucket: 'core', taxRate: 0 })) });
  const ledger = { type: 'portfolio-snapshot', version: 5, holdings, rates, nextId: 9, showAmounts: true, activePage: 'home', liabilityCny: 0, currentCashCny: 0, currentCashAsOfDate: '2020-01-01', positionOpeningDate: '2020-01-01', dividendLedger: [], dailySnapshots: [['2025-12-31', 1000], ...shots].map(snap), cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerPostponed: [], ...more };
  const listed = Object.fromEntries(Object.entries(quotes).map(([symbol, [tradedOn, price]]) => [symbol, { symbol, name: symbol, price, previousClose: price, dividendPerShareTtm: 0, market: symbol === H ? 'HK' : 'CN', currency: symbol === H ? 'HKD' : 'CNY', dividends: [], tradedOn, priceUpdatedAt: at(fetched) }]));
  return openLedger(JSON.stringify(ledger), { market: { ok: true, updatedAt: at(fetched), rates, quotes: listed }, today: new Date(`${today}T16:00:00`), supported: LEDGER_VERSION }).view.returns.years[0];
}

test('周末只刷新了抓取时间：日期、收益率都停在周五；周一有了新报价才往后', () => {
  const quotes = { [A]: [FRI, 11] }; const shots = [[THU, 1000], [FRI, 1100]];
  for (const today of [FRI, SAT, SUN]) { const row = open({ today, quotes, shots }); assert.deepEqual([row.to, row.gainCny], [FRI, 100], today); assert.ok(Math.abs(row.rate - 0.1) < 1e-9); }
  // 周一打开，行情还没更新：仍是周五
  assert.equal(open({ today: MON, fetched: SUN, quotes, shots }).to, FRI);
  const next = open({ today: MON, quotes: { [A]: [MON, 12] }, shots }); assert.deepEqual([next.to, next.gainCny], [MON, 200]);
});
test('周末虽然没有新报价，存了钱或校准过现金，就算到那一天', () => {
  const quotes = { [A]: [FRI, 11] }; const shots = [[FRI, 1100]];
  const flow = { id: 'cf_1', date: SAT, type: 'deposit', amountCny: 500, cashTrackedCny: null, note: '', createdAt: at(SAT), updatedAt: at(SAT) };
  const paid = open({ today: SUN, quotes, shots, cashFlows: [flow], currentCashCny: 500, currentCashAsOfDate: SAT }); assert.deepEqual([paid.to, paid.netInflowCny, paid.gainCny], [SAT, 500, 100]);
});
test('港股休市、汇率没变：停在最后一次报价；汇率变了就算到变的那天', () => {
  const held = { [H]: 10 }; const quotes = { [H]: [THU, 110] }; const shots = [[THU, 990, 0.9]];
  assert.equal(open({ today: FRI, held, quotes, shots, hkd: 0.9 }).to, THU);
  // 10 股 × 110 × 0.91 ＝ 1,001
  const moved = open({ today: FRI, held, quotes, shots, hkd: 0.91 }); assert.deepEqual([moved.to, moved.endNetCny], [FRI, 1001]);
});
test('周六汇率变了：周六算到周六，周日再打开还是周六，不会再往后挪', () => {
  const held = { [H]: 10 }; const quotes = { [H]: [FRI, 110] };
  assert.equal(open({ today: SAT, held, quotes, shots: [[FRI, 990, 0.9]], hkd: 0.91 }).to, SAT);
  assert.equal(open({ today: SUN, held, quotes, shots: [[FRI, 990, 0.9], [SAT, 1001, 0.91]], hkd: 0.91 }).to, SAT);
  // 周末没有留下可比的记录，说不清是哪天变的，沿用周五
  assert.equal(open({ today: SUN, held, quotes, shots: [], hkd: 0.91 }).to, FRI);
});
test('A 股和港股都有：哪边的报价新就到哪天；人民币持仓不受汇率影响', () => {
  assert.equal(open({ today: TUE, fetched: MON, held: { [A]: 100, [H]: 10 }, quotes: { [A]: [MON, 11], [H]: [FRI, 110] }, shots: [[FRI, 2090, 0.9]], hkd: 0.9 }).to, MON);
  assert.equal(open({ today: SAT, quotes: { [A]: [FRI, 11] }, shots: [[FRI, 1100, 0.9]], hkd: 0.95 }).to, FRI);
});
