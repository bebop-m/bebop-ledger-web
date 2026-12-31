/* G1：历年收益、记录以来年化、逐月、归因与标普 500 对比。答案都是手算的，写在注释里。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { annualize, yearsBetween } = await import('../../src/selectors/returns.js');
const { compareLife, compareYear, readBenchmark } = await import('../../src/selectors/benchmark.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');

const A = '600900.SH'; const HK = '00941.HK';
const near = (left, right, say = '', slack = 1e-9) => assert.ok(Math.abs(left - right) <= slack, `${say} ${left} ≠ ${right}`);
const RATES = { CNY: 1, USD: 7, HKD: 0.9 };
const quote = (symbol, price) => ({ symbol, name: symbol, price, previousClose: price, dividendPerShareTtm: 0, market: symbol.endsWith('.HK') ? 'HK' : 'CN', currency: symbol.endsWith('.HK') ? 'HKD' : 'CNY', dividends: [] });
const market = (day, prices, rates = RATES) => ({ ok: true, updatedAt: `${day}T07:00:00Z`, rates, quotes: Object.fromEntries(Object.entries(prices).map(([symbol, price]) => [symbol, quote(symbol, price)])) });
const base = (parts) => ({ type: 'portfolio-snapshot', version: 5, holdings: [], rates: RATES, nextId: 9, showAmounts: true, activePage: 'home', liabilityCny: 0, currentCashCny: null, currentCashAsOfDate: '', positionOpeningDate: '', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerTombstones: [], recordTombstones: { cashFlowIds: [], tradeIds: [], ipoRoundIds: [], holdingSymbols: [], holdingDeletes: [] }, lastUpdatedAt: '', ...parts });
const at = (day) => `${day}T02:00:00Z`;
const hold = (symbol, quantity, more = {}) => ({ localId: 1, symbol, quantity, bucket: 'core', accountType: 'default', taxRateOverride: '0', dividendPerShareTtmOverride: '', createdAt: at('2020-01-01'), updatedAt: at('2020-01-01'), ...more });
const flow = (date, amountCny, more = {}) => ({ id: `cf_${date}_${amountCny}`, date, type: amountCny < 0 ? 'withdrawal' : 'deposit', amountCny: Math.abs(amountCny), cashTrackedCny: null, note: '', createdAt: at(date), updatedAt: at(date), ...more });
const deal = (date, symbol, side, shares, price, more = {}) => ({ id: `tr_${date}_${symbol}_${side}`, date, symbol, side, shares, price, currency: 'CNY', fxRate: 1, feeCny: 0, cashTrackedCny: null, bucket: 'core', note: '', createdAt: at(date), updatedAt: at(date), ...more });
const paid = (date, symbol, netCny, shares = 100) => ({ id: `dv_${date}`, symbol, exDate: date, payDate: date, receivedDate: date, amountPerShare: netCny / shares, shares, netCny, grossCny: netCny, sourceId: `${symbol}|${date}|${netCny / shares}|CNY`, currency: 'CNY', eventSource: 'eastmoney', sharesSource: 'snapshotReplay', fxRate: 1, taxRate: 0, bucket: 'core', cashTrackedCny: null, receiptStatus: 'received', confidence: 'confirmed', confirmed: true, note: '', createdAt: at(date), updatedAt: at(date) });
const shot = (date, stockCny, cashCny, more = {}) => { const { transit = 0, liabilityCny = 0, holdings = [], ...rest } = more; return { date, netCny: stockCny + cashCny + transit - liabilityCny, totalMarketValueCny: stockCny, cashCny, liabilityCny, cashModelActive: true, rates: RATES, holdings: holdings.map(([symbol, shares]) => ({ symbol, shares, bucket: 'core', taxRate: 0 })), ...rest }; };
const read = (parts, today, prices = {}, more = {}) => openLedger(JSON.stringify(base(parts)), { market: market(more.quotedOn || today, prices, more.rates), today: new Date(`${today}T04:00:00`), prices: more.prices, fundamentals: more.fundamentals, supported: LEDGER_VERSION }).view;
const manual = (year, values) => ({ year, source: 'manual', ...values });
const cash = (amount, on = '2020-01-01') => ({ currentCashCny: amount, currentCashAsOfDate: on });
const of = (view, year) => view.returns.years.find((item) => item.year === year);
/* 只用现金的账本：今天的净资产就是现金 */
const purse = (yearlyManual, today, net, more = {}) => read({ ...cash(net, today), yearlyManual, ...more }, today);

test('两个完整年度 +20%、−10%：累计 +8%，年化约 +3.92%', () => {
  const { life } = purse([manual(2024, { capitalReturnRate: 0.2, yearEndNetCny: 1200 }), manual(2025, { capitalReturnRate: -0.1, yearEndNetCny: 1080 })], '2025-12-31', 1080).returns;
  near(life.rate, 0.08); near(life.annual, 1.08 ** 0.5 - 1); assert.equal((life.annual * 100).toFixed(2), '3.92'); assert.deepEqual([life.from, life.to, life.years], ['2023-12-31', '2025-12-31', 2]);
});
test('去年 +10%，今年截至年中 −10%：累计 −1%，年化为负，今年的跌幅算在里面', () => {
  // 去年末 1,100，今天 990，没有出入金。到 7 月 2 日正好 183 天，1 + 183/365 年
  const view = purse([manual(2025, { capitalReturnRate: 0.1, yearEndNetCny: 1100 })], '2026-07-02', 990); const { life } = view.returns;
  near(of(view, 2026).rate, -0.1); near(of(view, 2026).gainCny, -110); near(life.rate, -0.01); near(life.years, 1 + 183 / 365); near(life.annual, 0.99 ** (1 / (1 + 183 / 365)) - 1); assert.ok(life.annual < 0);
});
test('只是存进一笔钱：收益 0，收益率 0；取出来也一样', () => {
  for (const amount of [500, -500, 50000]) {
    const view = read({ ...cash(1000 + amount, '2025-12-31'), yearlyManual: [manual(2025, { yearEndNetCny: 1000 })], cashFlows: [flow('2026-03-10', amount)], dailySnapshots: [] }, '2026-06-30');
    const row = of(view, 2026); assert.equal(view.totals.cashCny, 1000 + amount); assert.deepEqual([row.gainCny, row.rate, row.netInflowCny], [0, 0, amount], String(amount)); assert.equal(view.returns.life.rate, 0);
  }
});
test('手填的 0% 是有效的一年：之后 +21%，两年年化 +10%，零收益的那年还在', () => {
  const view = purse([manual(2024, { capitalReturnRate: 0, yearEndNetCny: 1000 }), manual(2025, { capitalReturnRate: 0.21, yearEndNetCny: 1210 })], '2025-12-31', 1210);
  near(view.returns.life.annual, 0.1); assert.deepEqual([of(view, 2024).rate, of(view, 2024).gainCny, of(view, 2024).sources.rate], [0, 0, 'manual']); assert.equal(view.returns.life.count, 2);
  // 收益金额、股息、净入金填 0 也一样算数，不退回归档或推算
  const zero = purse([manual(2025, { capitalReturnCny: 0, dividendCny: 0, netInflowCny: 0, yearEndNetCny: 1000 })], '2025-12-31', 1000, { yearlyArchives: [{ year: 2025, dividendCny: 88, capitalReturnCny: 99, capitalReturnRate: 0.09, netInflowCny: 5 }] });
  assert.deepEqual([of(zero, 2025).gainCny, of(zero, 2025).rate, of(zero, 2025).dividendCny, of(zero, 2025).netInflowCny], [0, 0, 0, 0]);
});
test('没填的才往下找：手填 > 手填率推算 > 快照推算 > 归档，逐项替换，写明来源', () => {
  // 年初 1,000，入金 100，年末 1,300：推算 200。手填率 25% → 金额 250，推算的 200 另外留着
  const parts = { ...cash(1300, '2026-12-31'), yearlyManual: [manual(2025, { yearEndNetCny: 1000 }), manual(2026, { capitalReturnRate: 0.25 })], cashFlows: [flow('2026-07-01', 100, { cashTrackedCny: 0 })] };
  const row = of(read(parts, '2026-12-31'), 2026); assert.deepEqual([row.gainCny, row.rate, row.sources.gain, row.sources.rate, row.estimate.gainCny, row.otherCny], [250, 0.25, 'rate', 'manual', 200, -50]);
  const auto = of(read({ ...parts, yearlyManual: parts.yearlyManual.slice(0, 1) }, '2026-12-31'), 2026); near(auto.gainCny, 200);
  // 改进的迪茨法：入金占用 183 天，200 ÷ (1,000 + 100 × 183/365)
  near(auto.rate, 200 / (1000 + 100 * 183 / 365)); assert.equal(auto.sources.gain, 'values');
  const kept = of(purse([], '2026-02-01', 1000, { yearlyArchives: [{ year: 2025, capitalReturnCny: 60, capitalReturnRate: 0.06, dividendCny: 12, yearEndNetCny: 1000 }] }), 2025); assert.deepEqual([kept.gainCny, kept.rate, kept.dividendCny, kept.sources.gain], [60, 0.06, 12, 'archive']);
});
test('单有旧交易、倒推的股息或年末余额，不算那一年有收益', () => {
  const view = purse([manual(2023, { yearEndNetCny: 900 }), manual(2025, { yearEndNetCny: 1000 })], '2026-03-01', 1010, { cashFlows: [], dividendLedger: [paid('2024-06-01', A, 30)] });
  assert.equal(of(view, 2023), undefined); assert.deepEqual([of(view, 2024).gainCny, of(view, 2024).rate, of(view, 2024).dividendCny], [null, null, 30]);
  assert.deepEqual([view.returns.life.from, view.returns.life.gainCny, view.returns.life.annual], ['2025-12-31', 10, null]);
});
test('中间缺一年：不跳过、不按 0 填，只算能连上的那一段；更早那年自己的结果还在', () => {
  const view = purse([manual(2022, { capitalReturnRate: 0.3 }), manual(2024, { capitalReturnRate: 0.1 }), manual(2025, { capitalReturnRate: 0.1, yearEndNetCny: 1000 })], '2025-12-31', 1000);
  const { life } = view.returns; near(life.rate, 0.21); near(life.annual, 0.1); assert.deepEqual([life.from, life.firstYear, life.earlier, of(view, 2022).rate], ['2023-12-31', 2024, true, 0.3]);
  // 早年只有收益率，金额从有金额的那年累计
  assert.equal(of(view, 2024).gainCny, null); near(life.gainCny, 1000 - 1000 / 1.1, '', 0.005); assert.equal(life.gainFrom, 2025);
});
test('不写死起始年份：2009 年的手填也列得出来', () => {
  const view = purse(Array.from({ length: 17 }, (_, index) => manual(2009 + index, { capitalReturnRate: 0.05, ...(index === 16 ? { yearEndNetCny: 1000 } : {}) })), '2025-12-31', 1000);
  assert.equal(view.returns.years.length, 17); near(view.returns.life.annual, 0.05); assert.equal(view.returns.life.years, 17);
});
test('实际年数：整年算 1，闰年按 366 天，首尾按覆盖的天数', () => {
  assert.equal(yearsBetween('2023-12-31', '2024-12-31'), 1); assert.equal(yearsBetween('2022-12-31', '2025-12-31'), 3);
  near(yearsBetween('2024-06-30', '2025-12-31'), 184 / 366 + 1); near(yearsBetween('2023-12-31', '2024-02-29'), 60 / 366); near(yearsBetween('2024-11-30', '2025-01-31'), 31 / 366 + 31 / 365);
  assert.equal(annualize(1.2, 0.99), null); near(annualize(1.21, 2), 0.1); assert.equal(annualize(0, 2), -1);
});

/* ── 逐日估值 ── */
test('中途入金按日末分段：先涨 10% 再入金翻倍再涨 10%，收益率 21%，不受入金大小影响', () => {
  // 100 股 10 元 → 11 元；次日入金 1,100 并买 100 股；再涨到 12.1
  for (const size of [100, 700]) {
    const parts = { positionOpeningDate: '2025-12-31', holdings: [hold(A, 100)], ...cash(0, '2025-12-31'), cashFlows: [flow('2026-01-05', 11 * size)], trades: [deal('2026-01-05', A, 'buy', size, 11)], dailySnapshots: [shot('2025-12-31', 1000, 0, { holdings: [[A, 100]] }), shot('2026-01-04', 1100, 0, { holdings: [[A, 100]] }), shot('2026-01-05', 1100 + 11 * size, 0, { holdings: [[A, 100 + size]] })] };
    const view = read(parts, '2026-01-08', { [A]: 12.1 }); const row = of(view, 2026); near(row.rate, 0.21); near(row.gainCny, 100 + 1.1 * (100 + size), '', 0.005); near(row.startNetCny + row.netInflowCny + row.gainCny + row.otherCny, row.endNetCny, '', 0.005);
  }
});
test('股息、手续费、汇率各算一次', () => {
  // 100 股港股，10 港元 × 0.9 = 900。涨到 11 港元，汇率 0.95 → 1,045；到账 45；卖出另一只的费用 5
  const hk = { currency: 'HKD', fxRate: 0.9 };
  const parts = { positionOpeningDate: '2025-12-31', holdings: [hold(HK, 100), hold(A, 100, { localId: 2 })], ...cash(1950, '2025-12-31'), trades: [deal('2026-01-06', A, 'sell', 100, 10, { feeCny: 5 }), deal('2026-01-06', HK, 'buy', 10, 10, hk)], dividendLedger: [paid('2026-01-07', HK, 45)], dailySnapshots: [shot('2025-12-31', 1900, 1000, { holdings: [[HK, 100], [A, 100]] })] };
  const prices = { dates: ['2025-12-31'], rates: { HKD: [0.9], USD: [7] }, prices: { [HK]: [10], [A]: [10] } };
  const view = read(parts, '2026-01-09', { [HK]: 11, [A]: 10 }, { rates: { CNY: 1, USD: 7, HKD: 0.95 }, prices }); const row = of(view, 2026);
  // 110 × 11 × 0.95 − 1,900 + 995 − 90 + 45 = 199.5
  near(row.gainCny, 199.5, '', 0.005); near(row.endNetCny - row.startNetCny, 199.5, '', 0.005);
  const items = Object.fromEntries(row.sourcesOfGain.items.map((item) => [item.key, item.amountCny]));
  // 汇率 110 × 10 × 0.05 = 55；股价 110 × 1 × 0.95 = 104.5；股息 45；费用 −5
  assert.deepEqual(items, { dividend: 45, price: 104.5, fx: 55, fee: -5 }); assert.equal(row.sourcesOfGain.companyRestCny, 0);
  assert.deepEqual(row.sourcesOfGain.companies.map((item) => [item.symbol, item.gainCny]), [[HK, 204.5], [A, -5]]);
});
test('跨年打新：缴款、在途和卖出不重复，收益落在卖出那年', () => {
  // 去年 12 月缴款 1,000 在途；今年卖 1,500
  const round = { id: 'ipo_x', name: '示例新股', buyDate: '2025-12-20', shares: 100, costPerShare: 10, cashTrackedCny: null, note: '', sells: [{ id: 's1', date: '2026-01-06', shares: 100, price: 15, cashTrackedCny: null }], createdAt: at('2025-12-20'), updatedAt: at('2026-01-06') };
  const parts = { ...cash(2500, '2025-12-01'), ipoRounds: [round], dailySnapshots: [shot('2025-12-10', 0, 2000), shot('2025-12-31', 0, 1000, { transit: 1000 }), shot('2026-01-05', 0, 1000)] };
  const view = read(parts, '2026-01-08'); assert.deepEqual([of(view, 2025).gainCny, of(view, 2026).gainCny, view.totals.netCny], [0, 500, 2500]);
  assert.deepEqual(of(view, 2026).sourcesOfGain.items, [{ key: 'ipo', amountCny: 500 }]); near(of(view, 2026).rate, 0.25);
});
test('校准、借还款和改负债都不算收益，总览的区间和这里是同一个数', async () => {
  const DAY = '2026-08-18'; const item = SAMPLES.find((one) => one.id === 'normal'); const backend = createMemoryBackend(); let hour = 0;
  const env = () => { const today = new Date(`${DAY}T04:00:00`); return { market: item.market, today, now: today.getTime() + (hour += 1) }; };
  const ledger = createLedger({ store: createLedgerStore({ backend, readLegacy: () => sampleRaw(item) }), env, pause: async () => {} }); await ledger.open();
  const view = () => openLedger(ledger.text, { market: item.market, today: new Date(`${DAY}T04:00:00`), supported: LEDGER_VERSION }).view;
  const ok = async (intent) => { const answer = await ledger.submit(intent, { op: newOperation(), shown: ledger.preview(intent).effect }); assert.ok(answer.ok, JSON.stringify(answer)); };
  const before = of(view(), 2026); assert.equal(before.gainCny, 32700); let other = 0;
  for (const [intent, change] of [
    [{ kind: 'calibrate', values: { date: DAY, amountCny: '20000', note: '' } }, 20000 - 30420.6], [{ kind: 'liability', values: { date: DAY, amountCny: '25000', note: '', cash: 'move' } }, 0],
    [{ kind: 'liability', values: { date: DAY, amountCny: '5000', note: '', cash: 'keep' } }, 20000], [{ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: '7000', note: '' } }, 0]
  ]) {
    await ok(intent); other += change; const row = of(view(), 2026); assert.equal(row.gainCny, 32700, intent.kind); near(row.rate, before.rate, intent.kind, 1e-3); near(row.otherCny, other, intent.kind, 0.005); near(row.startNetCny + row.netInflowCny + row.gainCny + row.otherCny, row.endNetCny, '', 0.005);
    near(view().history.ranges[3].returnCny, 32700, '', 0.005);
  }
});
test('手填的年末数接着真实的快照：校准的差额照样排除，校准后补记的不重复扣', () => {
  // 年末手填 1,000。2 月 1 日校准多出 200；之后补记 1 月的出金 50。今天现金 1,200
  const DAY = '2026-02-01'; const revision = { id: 'rv_a', at: at(DAY), action: 'calibrate', family: 'account', recordId: 'cash', date: DAY, before: { date: '2025-12-31', amountCny: 1000 }, after: { date: DAY, amountCny: 1200 }, effect: { cash: { before: 1000, after: 1200, delta: 200 } } };
  const row = (parts) => of(read({ ...cash(1200, DAY), yearlyManual: [manual(2025, { yearEndNetCny: 1000 })], revisions: [revision], ...parts }, '2026-03-01'), 2026);
  assert.deepEqual([row({}).gainCny, row({}).otherCny], [0, 200]);
  const late = row({ cashFlows: [flow('2026-01-10', -50, { cashTrackedCny: 0, createdAt: at('2026-02-05'), updatedAt: at('2026-02-05') })] }); assert.deepEqual([late.gainCny, late.otherCny], [0, 250]);
});
test('更正期初股数不算收益，送股不算亏', () => {
  const parts = (shares, price, before) => [{ positionOpeningDate: '2025-12-31', holdings: [hold(A, shares)], ...cash(0, '2025-12-31'), dailySnapshots: [shot('2025-12-31', 1000, 0, { holdings: [[A, 100]] }), shot('2026-01-05', 100 * before, 0, { holdings: [[A, 100]] })] }, '2026-01-06', { [A]: price }, { prices: { dates: ['2025-12-31', '2026-01-05'], rates: { HKD: [0.9, 0.9], USD: [7, 7] }, prices: { [A]: [10, before] } } }];
  // 100 股改成 150 股，价格 10 → 10：没赚。10 送 10，价格 10 → 5：没亏
  assert.equal(of(read(...parts(150, 10, 10)), 2026).gainCny, 0); assert.equal(of(read(...parts(200, 5, 10)), 2026).gainCny, 0); assert.equal(of(read(...parts(100, 12, 10)), 2026).gainCny, 200);
});
test('周末看：估值日是周五，不多算两天；缺报价时退到最近一次可靠的快照', () => {
  const parts = { positionOpeningDate: '2024-12-31', holdings: [hold(A, 100)], ...cash(0, '2024-12-31'), dailySnapshots: [shot('2025-12-31', 1000, 0, { holdings: [[A, 100]] }), shot('2026-08-14', 1100, 0, { holdings: [[A, 100]] })] };
  const view = read(parts, '2026-08-16', { [A]: 11 }, { quotedOn: '2026-08-14' }); assert.equal(view.returns.asOf, '2026-08-14'); near(of(view, 2026).rate, 0.1); assert.equal(view.returns.life.to, '2026-08-14');
  const none = read(parts, '2026-08-16', {}, { quotedOn: '2026-08-14' }); assert.equal(none.totals.netCny, null); near(of(none, 2026).rate, 0.1); assert.equal(none.returns.asOf, '2026-08-14');
});
test('本金不是正数时不给收益率，金额照给；换一年还是能看', () => {
  const view = read({ positionOpeningDate: '2025-12-31', holdings: [hold(A, 100)], ...cash(0, '2025-12-31'), liabilityCny: 1200, dailySnapshots: [shot('2025-12-31', 1000, 0, { liabilityCny: 1200, holdings: [[A, 100]] })] }, '2026-01-06', { [A]: 11 });
  assert.deepEqual([of(view, 2026).gainCny, of(view, 2026).rate, view.returns.life], [100, null, null]);
});
test('没有记现金的账本：只按股票算，买入不算赚，股息照算', () => {
  const plain = (date, stock, shares) => shot(date, stock, 0, { cashCny: null, cashModelActive: false, holdings: [[A, shares]] });
  const view = read({ positionOpeningDate: '2025-12-31', holdings: [hold(A, 100)], trades: [deal('2026-01-05', A, 'buy', 100, 10)], dividendLedger: [paid('2026-01-06', A, 50)], dailySnapshots: [plain('2025-12-31', 1000, 100), plain('2026-01-05', 2000, 200)] }, '2026-01-07', { [A]: 11 });
  // 买入 1,000 是新投入；股价 +200，股息 50。股息在两天里的中间转出，占用一半：250 ÷ (2,000 − 25)
  assert.equal(of(view, 2026).gainCny, 250); near(of(view, 2026).rate, 250 / 1975);
});
test('当天成交还没记进快照的，那几天并进后面算，不出现假的涨跌', () => {
  // 1 月 5 日买 100 股，7 日才补记：5、6 日的快照没有这 100 股
  // 记账时间看得出是补记的，和看不出来的，都一样
  for (const made of ['2026-01-07', '2026-01-05']) {
  const late = deal('2026-01-05', A, 'buy', 100, 10, { createdAt: at(made), updatedAt: at(made) });
  const view = read({ positionOpeningDate: '2025-12-31', holdings: [hold(A, 100)], ...cash(1000, '2025-12-31'), trades: [late], dailySnapshots: [shot('2025-12-31', 1000, 1000, { holdings: [[A, 100]] }), shot('2026-01-05', 1000, 1000, { holdings: [[A, 100]] }), shot('2026-01-06', 1000, 1000, { holdings: [[A, 100]] }), shot('2026-01-07', 2000, 0, { holdings: [[A, 200]] })] }, '2026-01-08', { [A]: 10 });
  assert.equal(of(view, 2026).gainCny, 0); assert.equal(of(view, 2026).rate, 0); assert.ok(of(view, 2026).links.every((item) => Math.abs(item.gain) < 0.005), made);
  }
});

/* ── 定稿样本 ── */
const sample = (id) => { const item = SAMPLES.find((one) => one.id === id); return openLedger(sampleRaw(item), { market: item.market, prices: item.prices, fundamentals: item.fundamentals, today: new Date(`${item.today}T04:00:00`), supported: LEDGER_VERSION }).view; };
test('定稿样本：三年、逐月和公司归因各自加得回总额', () => {
  const view = sample('normal'); const { years, life } = view.returns; const row = years[0];
  assert.deepEqual(years.map((item) => [item.year, item.gainCny, item.dividendCny]), [[2026, 32700, 7440], [2025, 24200, 10000], [2024, 15520.6, 7300]]); assert.equal(life.gainCny, 72420.6); assert.equal(life.from, '2023-12-31');
  assert.deepEqual(row.periods.map((item) => item.gainCny), [4600, -3100, 7020, 5150, -2260, 9980, 8670, 2640]); near(row.periods.reduce((total, item) => total * (1 + item.rate), 1) - 1, row.rate);
  row.periods.forEach((item, index) => near(item.startNetCny + item.gainCny + item.netInflowCny, item.endNetCny, String(index), 0.005));
  // 净股息 7,440 ＋ 股价 25,260。股价 ＝ 期末 343,000 − 期初 303,376 ＋ 卖出 11,920 − 买入 26,284
  assert.deepEqual(row.sourcesOfGain.items, [{ key: 'dividend', amountCny: 7440 }, { key: 'price', amountCny: 25260 }]); near(row.sourcesOfGain.companies.reduce((total, item) => total + item.gainCny, 0), 32700, '', 0.005);
  // 长江电力 57,300 − 52,400 − 12,400 ＋ 11,920 ＋ 720
  assert.equal(row.sourcesOfGain.companies.find((item) => item.symbol === A).gainCny, 5140);
});
test('每个样本：年度、逐月、归因、公司贡献都加得回总额', () => {
  for (const { id, ledger } of SAMPLES) {
    if (!ledger) continue;
    for (const row of sample(id).returns.years) {
      if (row.otherCny !== null) near(row.startNetCny + row.netInflowCny + row.gainCny + row.otherCny, row.endNetCny, `${id} ${row.year}`, 0.005);
      if (row.gainCny !== null) { near(row.sourcesOfGain.items.reduce((total, item) => total + item.amountCny, 0), row.gainCny, `${id} ${row.year} 归因`, 0.005); near(row.sourcesOfGain.companies.reduce((total, item) => total + item.gainCny, row.sourcesOfGain.ipoCny + row.sourcesOfGain.companyRestCny), row.gainCny, `${id} ${row.year} 公司`, 0.005); }
      if (row.periods.length) near(row.periods.reduce((total, item) => total + item.gainCny, 0), row.estimate.gainCny, `${id} ${row.year} 逐月`, 0.05);
      row.sourcesOfGain.companies.forEach((item) => near(item.dividendCny + item.priceCny + item.fxCny + item.feeCny, item.gainCny, `${id} ${item.symbol}`, 0.005));
    }
  }
});
test('盈利与估值：两年每股收益都有时才拆，拆完仍是同一笔股价变化', () => {
  // 100 股 10 → 12，+200；每股收益 1 → 1.1，盈利占 1,000 × 10% = 100，估值 100
  const parts = { positionOpeningDate: '2024-12-31', holdings: [hold(A, 100)], ...cash(0, '2024-12-31'), yearlyHoldings: [{ year: 2024, date: '2024-12-31', holdings: [{ symbol: A, shares: 100, price: 10, currency: 'CNY' }] }, { year: 2025, date: '2025-12-31', holdings: [{ symbol: A, shares: 100, price: 12, currency: 'CNY' }] }], dailySnapshots: [shot('2024-12-31', 1000, 0, { holdings: [[A, 100]] }), shot('2025-12-31', 1200, 0, { holdings: [[A, 100]] })] };
  const fundamentals = { companies: { [A]: { symbol: A, years: [{ year: 2024, eps: 1 }, { year: 2025, eps: 1.1 }] } } };
  const { sourcesOfGain } = of(read(parts, '2026-01-05', { [A]: 12 }, { fundamentals }), 2025); assert.deepEqual(sourcesOfGain.items, [{ key: 'earnings', amountCny: 100 }, { key: 'valuation', amountCny: 100 }]); assert.equal(sourcesOfGain.splitCoverage, 1);
});

/* ── 标普 500 ── */
const index = (rows, more = {}) => ({ kind: 'total-return', currency: 'USD', dates: rows.map(([date]) => date), index: rows.map(([, value]) => value), usdcny: rows.map(([, , rate]) => rate), ...more });
test('美元指数 +10%，美元兑人民币 −5%：人民币收益 +4.5%，已是人民币的不再换汇', () => {
  const view = purse([manual(2025, { capitalReturnRate: 0.082, yearEndNetCny: 1082 })], '2025-12-31', 1082); const row = of(view, 2025);
  const found = compareYear(row, readBenchmark(index([['2024-12-31', 100, 7], ['2025-12-31', 110, 6.65]]))); near(found.rate, 0.045); assert.equal(found.lead, 3.7);
  near(compareYear(row, readBenchmark(index([['2024-12-31', 100, 7], ['2025-12-31', 104.5, 6.65]], { currency: 'CNY' }))).rate, 0.045);
});
test('年化 8.20% 对 6.70%：领先 1.50 个百分点；落后给负数', () => {
  const life = (rate) => purse([manual(2024, { capitalReturnRate: rate }), manual(2025, { capitalReturnRate: rate, yearEndNetCny: 1000 })], '2025-12-31', 1000).returns.life;
  const bench = readBenchmark(index([['2023-12-29', 100, 7], ['2024-12-31', 106.7, 7], ['2025-12-31', 100 * 1.067 ** 2, 7]]));
  const found = compareLife(life(0.082), bench); assert.deepEqual([found.annual, found.lead, found.whole, found.openedOn], [true, 1.5, true, '2023-12-29']); near(found.rate, 0.067); assert.equal(compareLife(life(0.05), bench).lead, -1.7);
});
test('价格指数不能冒充总回报；坏数据、缺汇率、空文件都当没有', () => {
  const rows = [['2024-12-31', 100, 7], ['2025-12-31', 110, 7]];
  for (const raw of [null, {}, index(rows, { kind: 'price' }), index(rows, { kind: undefined }), index(rows, { usdcny: undefined }), index(rows, { currency: 'EUR' }), index([['2025-01-01', 0, 7], ['x', 5, 7]])]) assert.equal(readBenchmark(raw), null);
  assert.equal(compareLife(null, readBenchmark(index(rows))), null);
});
test('休市取之前最近一次收盘，不取后来的；指数只盖住一段时，双方按同一段重算，个人全期不变', () => {
  const view = purse([manual(2023, { capitalReturnRate: 0.5 }), manual(2024, { capitalReturnRate: 0.1 }), manual(2025, { capitalReturnRate: 0.21, yearEndNetCny: 1000 })], '2025-12-31', 1000); const { life } = view.returns;
  // 指数 2023-12-29 才有；今天是 2025-12-31，美股还没收盘
  const found = compareLife(life, readBenchmark(index([['2023-12-29', 100, 7], ['2024-01-02', 300, 7], ['2024-12-31', 110, 7], ['2025-12-30', 121, 7]]), '2025-12-31'));
  assert.deepEqual([found.from, found.to, found.whole, found.openedOn, found.closedOn], ['2023-12-31', '2025-12-31', false, '2023-12-29', '2025-12-30']); near(found.ownRate, 1.331 ** 0.5 - 1); near(found.rate, 0.1); near(life.rate, 1.5 * 1.331 - 1); near(life.annual, 1.9965 ** (1 / 3) - 1);
  assert.equal(compareYear(of(view, 2023), readBenchmark(index([['2023-12-29', 100, 7], ['2025-12-31', 120, 7]]))), null);
  // 指数停在半年前：去年不能比，前年照样比
  const stopped = readBenchmark(index([['2023-12-29', 100, 7], ['2024-12-31', 110, 7], ['2025-06-30', 121, 7]])); assert.equal(compareYear(of(view, 2025), stopped), null); near(compareYear(of(view, 2024), stopped).rate, 0.1); assert.equal(compareLife(life, stopped).to, '2024-12-31');
});
