/* G1 验收整改（G1-01 至 G1-04、G1-01b）。答案手算或用另一套算法得出，写在注释里。全部用合成账本。
   多跑几组：RETURN_SEEDS=11-40 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { compareLife, compareYear, readBenchmark } = await import('../../src/selectors/benchmark.js');
const { createPriceBook } = await import('../../src/selectors/prices.js');
const { isTradingDay, addDays } = await import('../../src/selectors/market-days.js');
const { PAGES } = await import('../../src/pages/index.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { createFormat } = await import('../../src/ui/format.js');

const [A, B] = ['600900.SH', '601006.SH'];
const near = (left, right, say = '', slack = 1e-9) => assert.ok(Math.abs(left - right) <= slack, `${say} ${left} ≠ ${right}`);
const RATES = { CNY: 1, USD: 7, HKD: 0.9 };
const at = (day) => `${day}T02:00:00Z`;
const cents = (value) => Math.round(value * 100) / 100;
const quotes = (prices) => Object.fromEntries(Object.entries(prices).map(([symbol, price]) => [symbol, { symbol, name: symbol, price, previousClose: price, dividendPerShareTtm: 0, market: 'CN', currency: 'CNY', dividends: [] }]));
const base = (parts) => ({ type: 'portfolio-snapshot', version: 5, holdings: [], rates: RATES, nextId: 9, showAmounts: true, activePage: 'home', liabilityCny: 0, currentCashCny: 0, currentCashAsOfDate: '2020-01-01', positionOpeningDate: '2020-01-01', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerTombstones: [], recordTombstones: { cashFlowIds: [], tradeIds: [], ipoRoundIds: [], holdingSymbols: [], holdingDeletes: [] }, lastUpdatedAt: '', ...parts });
const hold = (symbol, quantity, localId = 1) => ({ localId, symbol, quantity, bucket: 'core', accountType: 'default', taxRateOverride: '0', dividendPerShareTtmOverride: '', createdAt: at('2020-01-01'), updatedAt: at('2020-01-01') });
const flow = (date, amountCny) => ({ id: `cf_${date}_${amountCny}`, date, type: amountCny < 0 ? 'withdrawal' : 'deposit', amountCny: Math.abs(amountCny), cashTrackedCny: null, note: '', createdAt: at(date), updatedAt: at(date) });
const deal = (date, symbol, shares, price) => ({ id: `tr_${date}_${symbol}`, date, symbol, side: 'buy', shares, price, currency: 'CNY', fxRate: 1, feeCny: 0, cashTrackedCny: null, bucket: 'core', note: '', createdAt: at(date), updatedAt: at(date) });
const paid = (date, symbol, netCny, shares = 100) => ({ id: `dv_${date}`, symbol, exDate: date, payDate: date, receivedDate: date, amountPerShare: netCny / shares, shares, netCny, grossCny: netCny, sourceId: `${symbol}|${date}|${netCny / shares}|CNY`, currency: 'CNY', eventSource: 'eastmoney', sharesSource: 'snapshotReplay', fxRate: 1, taxRate: 0, bucket: 'core', cashTrackedCny: null, receiptStatus: 'received', confidence: 'confirmed', confirmed: true, note: '', createdAt: at(date), updatedAt: at(date) });
/* 某天收盘时的快照：各持多少股、价格多少、现金多少 */
const shot = (date, held, cashCny = 0) => { const stock = cents(held.reduce((total, [, shares, price]) => total + shares * price, 0)); return { date, netCny: cents(stock + cashCny), totalMarketValueCny: stock, cashCny: cents(cashCny), liabilityCny: 0, cashModelActive: true, rates: RATES, holdings: held.map(([symbol, shares]) => ({ symbol, shares, bucket: 'core', taxRate: 0 })) }; };
const read = (parts, today, prices, { quotedOn = today, benchmark = null, files = null } = {}) => openLedger(JSON.stringify(base(parts)), { market: { ok: true, updatedAt: `${quotedOn}T07:00:00Z`, rates: RATES, quotes: quotes(prices) }, today: new Date(`${today}T04:00:00`), prices: files, benchmark, supported: LEDGER_VERSION }).view;
const manual = (year, values) => ({ year, source: 'manual', ...values });
const of = (view, year) => view.returns.years.find((item) => item.year === year);
const index = (rows) => ({ kind: 'total-return', currency: 'CNY', dates: rows.map(([date]) => date), index: rows.map(([, value]) => value) });
const page = (view, name, more = {}) => String(PAGES[name]({ view, f: createFormat(false), ui: {}, params: {}, nameOf: (symbol) => symbol, compare: true, ...more })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const joined = (life) => life.links.every((item, at_, list) => !at_ || item.from >= list[at_ - 1].to);
const has = (text, ...parts) => parts.forEach((part) => assert.ok(text.includes(part), `没有“${part}”：${text.slice(0, 600)}`));
const lacks = (text, ...parts) => parts.forEach((part) => assert.ok(!text.includes(part), `多了“${part}”`));

/* ── G1-01 大额入金 ── */
test('收盘存进多少钱都不改变已经赚到的收益率：分月、年度、全期和对比用的都是 10%', () => {
  const benchmark = index([['2025-12-31', 100], ['2026-12-31', 105]]);
  for (const size of [0, 1, 999, 1000, 1001, 2000, 1e6, -500, -1100]) {
    const view = read({ holdings: [hold(A, 100)], currentCashCny: size, currentCashAsOfDate: '2026-12-31', cashFlows: size ? [flow('2026-12-31', size)] : [], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-12-30', [[A, 100, 10]])] }, '2026-12-31', { [A]: 11 }, { benchmark });
    const row = of(view, 2026); assert.deepEqual([row.gainCny, row.netInflowCny, row.otherCny], [100, size, 0], String(size)); near(row.rate, 0.1, `年度 ${size}`); near(view.returns.life.annual, 0.1, `年化 ${size}`); near(row.periods.at(-1).rate, 0.1, `12 月 ${size}`); assert.equal(compareLife(view.returns.life, view.benchmark).lead, 5);
  }
});
test('当天存、当天就买了股票的，从买入那一刻起算进本金', () => {
  // 原有 A 100 股 10 元，当天收 11 元；存 size 元，以 price 买入
  const rate = (size, symbol, price, close = 11) => of(read({ holdings: [hold(A, 100), hold(B, 0, 2)], cashFlows: [flow('2026-06-30', size)], trades: [deal('2026-06-30', symbol, size / price, price)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-06-29', [[A, 100, 10]])] }, '2026-06-30', { [A]: 11, [B]: close }), 2026).rate;
  for (const size of [1100, 2200, 110000]) {
    // 都是同一只股票：开盘买、盘中买、收盘买，当天都是涨 10%
    near(rate(size, A, 10), 0.1, `开盘 ${size}`, 1e-6); near(rate(size, A, 11), 0.1, `收盘 ${size}`, 1e-6); near(rate(size, A, 10.5), 0.1, `盘中 ${size}`, 1e-5);
    // 买另一只，买入后没有涨跌：原来那 10% 不被摊薄
    near(rate(size, B, 11), 0.1, `另一只 ${size}`, 1e-6);
  }
  // 原来只有 1,000，存 110,000 买另一只，当天涨 1%（赚 1,100）：先 10%，再 1,100 ÷ 111,100。不会算成赚了 120%
  near(rate(110000, B, 11, 11.11), 1.1 * (1 + 1100 / 111100) - 1, '', 1e-6);
  // 收益率随入金连续变化，不在某个金额突然跳
  let last = rate(11, B, 11, 11.55); for (let size = 110; size < 4000; size += 110) { const next = rate(size, B, 11, 11.55); assert.ok(Math.abs(next - last) < 0.006, `${size} ${last} → ${next}`); last = next; }
});
test('原来没有本金：从第一笔存进来的钱算起；最后一天才存的也算得出', () => {
  for (const before of ['2026-06-29', '2026-06-20']) {
    const view = read({ holdings: [hold(A, 0)], cashFlows: [flow('2026-06-30', 1000)], trades: [deal('2026-06-30', A, 100, 10)], dailySnapshots: [shot('2025-12-31', []), shot(before, [])] }, '2026-06-30', { [A]: 10.5 });
    assert.equal(of(view, 2026).gainCny, 50); near(of(view, 2026).rate, 0.05, before);
  }
});
test('没有记现金的账本：当天大笔买入也不改变原来股票的收益率', () => {
  const plain = (...args) => ({ ...shot(...args), cashCny: null, cashModelActive: false });
  for (const shares of [10, 100, 1000]) {
    const view = read({ holdings: [hold(A, 100)], currentCashCny: null, currentCashAsOfDate: '', trades: [deal('2026-06-30', A, shares, 11)], dailySnapshots: [plain('2025-12-31', [[A, 100, 10]]), plain('2026-06-29', [[A, 100, 10]])] }, '2026-06-30', { [A]: 11 });
    assert.equal(of(view, 2026).gainCny, 100); near(of(view, 2026).rate, 0.1, String(shares));
  }
});

/* ── G1-01b 周末重开 ── 2026-08-14 是周五。原有 A 100 股，周四 10 元、周五收 11 元，收盘前后存钱加买 100 股 */
const [THU, FRI, SAT, SUN, MON] = ['2026-08-13', '2026-08-14', '2026-08-15', '2026-08-16', '2026-08-17'];
const priceFile = (dates, prices) => ({ dates, prices, rates: { USD: dates.map(() => 7), HKD: dates.map(() => 0.9) } });
/* 价格文件的几种情况：没有、停在周四、有了周五 */
const FILES = { 缺文件: null, 到周四: priceFile([THU], { [A]: [10], [B]: [20] }), 到周五: priceFile([THU, FRI], { [A]: [10, 11], [B]: [20, 21] }) };
const bought = ({ price = 11, saved = true, day = FRI, close = 11, more = [] } = {}) => ({
  holdings: [hold(A, 100), ...more.map(([symbol, shares], index_) => hold(symbol, shares, index_ + 2))], cashFlows: [flow(day, 100 * price)], trades: [deal(day, A, 100, price)], yearlyManual: [manual(2025, { capitalReturnRate: 0 })],
  dailySnapshots: [shot('2024-12-31', [[A, 100, 10], ...more]), shot('2025-12-31', [[A, 100, 10], ...more]), shot(THU, [[A, 100, 10], ...more]), ...(saved ? [shot(FRI, [[A, 200, close], ...more.map(([symbol, shares, , last]) => [symbol, shares, last])])] : [])]
});
const figures = (view) => { const { life } = view.returns; const row = of(view, 2026); return [row.gainCny, life.gainCny, life.to, ...[row.rate, life.rate, life.annual, row.periods.at(-1).rate, compareLife(life, view.benchmark).ownRate].map((value) => value.toFixed(9)), compareLife(life, view.benchmark).lead]; };
const against = index([['2024-12-31', 100], ['2025-12-31', 100], [FRI, 115]]);

test('周五收盘加仓：周五、周六、周日、周一行情未更新时打开，历史价格缺不缺，结果都一样', () => {
  // 原来 100 股从 10 涨到 11，赚 100 ÷ 1,000 ＝ 10%。新买的收盘时没有盈亏
  const annual = 1.1 ** (1 / (1 + 226 / 365)) - 1;
  for (const saved of [true, false]) for (const [name, files] of Object.entries(FILES)) for (const today of [FRI, SAT, SUN, MON]) {
    const view = read(bought({ saved }), today, { [A]: 11 }, { quotedOn: FRI, files, benchmark: against }); const row = of(view, 2026); const say = `${name} ${today} ${saved}`;
    assert.deepEqual([view.totals.netCny, row.gainCny, row.to], [2200, 100, FRI], say); near(row.rate, 0.1, say); near(view.returns.life.annual, annual, say); near(row.periods.at(-1).rate, 0.1, say); assert.equal(compareLife(view.returns.life, view.benchmark).lead, -2.96, say);
  }
});
test('盘中买入、还有别的持仓时同样稳定：价格文件少了最后一天，数字一位不变', () => {
  for (const price of [10, 10.4, 11.5]) for (const more of [[], [[B, 50, 20, 21]]]) {
    // 原有的先涨到买入价，之后连新买的一起涨到收盘。别的持仓当天的涨跌算在买入以前
    const own = 1000 + (more.length ? 1000 : 0); const early = 100 * (price - 10) + (more.length ? 50 : 0); const rate = (1 + early / own) * (1 + 200 * (11 - price) / (own + early + 100 * price)) - 1;
    const shown = Object.values(FILES).flatMap((files) => [FRI, SAT, SUN].map((today) => figures(read(bought({ price, more }), today, { [A]: 11, [B]: 21 }, { quotedOn: FRI, files, benchmark: against }))));
    near(Number(shown[0][3]), rate, `${price} ${more.length}`, 1e-8); shown.forEach((item) => assert.deepEqual(item, shown[0], `${price} ${more.length}`));
  }
});
test('周末又取了一次行情：写着周六的仍是周五的收盘；写了成交日的以成交日为准', () => {
  const ask = (files, change) => { const quoted = quotes({ [A]: 11 }); change(quoted[A]); return of(openLedger(JSON.stringify(base(bought())), { market: { ok: true, updatedAt: `${SAT}T01:10:00Z`, rates: RATES, quotes: quoted }, today: new Date(`${SUN}T12:00:00`), prices: files, supported: LEDGER_VERSION }).view, 2026); };
  for (const files of Object.values(FILES)) for (const change of [() => {}, (item) => { item.tradedOn = FRI; }, (item) => { item.priceUpdatedAt = `${SAT}T01:10:00Z`; }]) { const row = ask(files, change); assert.equal(row.gainCny, 100); near(row.rate, 0.1); }
});
test('下一周的新报价不倒填上周五：周一涨到 12，周五那段仍是 10%', () => {
  // 1.1 × 12 ÷ 11 ＝ 1.2。拿 12 当周五收盘，会把 100 元算成买入后赚的
  for (const [name, files] of Object.entries(FILES)) for (const more of [[], [[B, 50, 20, 20]]]) {
    const view = read(bought({ more }), MON, { [A]: 12, [B]: 20 }, { files: files && (more.length ? { ...files, prices: { ...files.prices, [B]: files.dates.map(() => 20) } } : files) });
    const row = of(view, 2026); assert.equal(row.gainCny, 300, name);
    if (!more.length) { near(row.rate, 0.2, name); assert.deepEqual(row.links.map((item) => Number(item.rate.toFixed(9))).slice(-2), [0.1, Number((12 / 11 - 1).toFixed(9))], name); }
    // 有别的持仓，价格文件又停着：当天的成交价、别家更早的价格，加起来正好是快照里的 3,200
    else if (files) near(row.rate, 1.05 * (1 + 200 / 3200) - 1, name);
    // 一个价格都没有：按当天一开始就投入算
    else near(row.rate, (1 + 100 / 3100) * (1 + 200 / 3200) - 1, name);
  }
});
test('只缺刚买的这一只：不猜，也不拿更早的价格充当当天收盘，按当天一开始就投入算', () => {
  // 周五别的都有，A 只有周四的 10 元。拿它当收盘，会凭空多出买入后亏 100
  const files = priceFile([THU, FRI], { [A]: [10, null], [B]: [20, 20] });
  const view = read(bought({ more: [[B, 50, 20, 20]] }), MON, { [A]: 11, [B]: 20 }, { files }); const row = of(view, 2026);
  assert.equal(row.gainCny, 100); near(row.rate, 100 / 3100);
  // 行情里的报价正好是周五的，就不缺
  near(of(read(bought({ more: [[B, 50, 20, 20]] }), MON, { [A]: 11, [B]: 20 }, { files, quotedOn: FRI }), 2026).rate, 0.05);
});
test('两地开市日不同、汇率也变：按每只自己的报价日，周末打开不变', () => {
  // 周五港股休市，仍是周四的 50 港元；A 股照常。汇率 0.9 → 0.92 算在买入以前
  const HK = '00700.HK'; const more = [[HK, 40, 45]]; const parts = bought({ more }); parts.dailySnapshots.pop();
  const ask = (today, files) => { const quoted = quotes({ [A]: 11, [HK]: 50 }); Object.assign(quoted[A], { tradedOn: FRI }); Object.assign(quoted[HK], { tradedOn: THU, currency: 'HKD', market: 'HK' }); return figures(openLedger(JSON.stringify(base(parts)), { market: { ok: true, updatedAt: `${FRI}T07:00:00Z`, rates: { ...RATES, HKD: 0.92 }, quotes: quoted }, today: new Date(`${today}T12:00:00`), prices: files, benchmark: against, supported: LEDGER_VERSION }).view); };
  const first = ask(FRI, null); assert.equal(first[0], 140); near(Number(first[3]), 140 / 2800, '', 1e-8);
  for (const today of [FRI, SAT, SUN]) for (const files of [null, priceFile([THU], { [A]: [10], [HK]: [50] }), priceFile([THU, FRI], { [A]: [10, 11], [HK]: [50, 50] })]) assert.deepEqual(ask(today, files), first, today);
});

test('行情停在周四、周五又买了：市值用的是周四的价，拆分买入前后也用它，不去另取周五的', () => {
  // 原有的先从 10 到成交价 11，再连新买的一起回到 10：1.1 × 2,000 ÷ 2,200 ＝ 1，一共 0%。拿周五的 11 去拆会变成 −10%
  for (const [name, files] of Object.entries(FILES)) for (const today of [FRI, SAT]) { const row = of(read(bought({ saved: false }), today, { [A]: 10 }, { quotedOn: THU, files }), 2026); assert.deepEqual([row.gainCny, row.to], [-100, FRI], name); near(row.rate, 0, `${name} ${today}`); }
});
test('价格文件只缺刚买的这一只，但行情里正好是周五的收盘：补得上那天的快照', () => {
  // 周五 A 涨 10%，B 不动：100 ÷ 2,000。之后 A 没有新成交
  const files = priceFile([THU, FRI], { [A]: [10, null], [B]: [20, 20] });
  const ask = (day, tradedOn) => { const quoted = quotes({ [A]: 11, [B]: 20 }); if (tradedOn) quoted[A].tradedOn = tradedOn; return of(openLedger(JSON.stringify(base(bought({ more: [[B, 50, 20, 20]] }))), { market: { ok: true, updatedAt: `${day}T01:10:00Z`, rates: RATES, quotes: quoted }, today: new Date(`${day}T12:00:00`), prices: files, supported: LEDGER_VERSION }).view, 2026).rate; };
  near(ask(SAT, ''), 0.05, '周六取到'); near(ask(SUN, ''), 0.05, '周日取到'); near(ask(MON, FRI), 0.05, '周一停牌，成交日仍是周五');
  // 周一取到、又没写成交日的，说不清是哪天的，不倒填
  near(ask(MON, ''), 100 / 3100, '周一取到');
});
test('记在周六的买入：周五的收盘就是那天的价格', () => {
  const parts = bought({ day: SAT, more: [[B, 50, 20, 20]] }); parts.dailySnapshots.at(-1).date = SAT;
  near(of(read(parts, MON, { [A]: 11, [B]: 20 }, { files: priceFile([THU, FRI, SAT], { [A]: [10, 11, null], [B]: [20, 20, 20] }) }), 2026).rate, 0.05);
});
test('补改股数遇上价格文件停更：多出来的股份按快照里的价格扣，不算赚的', () => {
  // 100 股改成 200 股，没有成交。赚的只有原来 100 股从 10 到 11 的 100；拿周四的 10 元去扣会变成 200
  const parts = { ...bought(), holdings: [hold(A, 200)], cashFlows: [], trades: [] };
  assert.deepEqual(Object.values(FILES).slice(1).map((files) => of(read(parts, MON, { [A]: 11 }, { files }), 2026).gainCny), [100, 100]);
});
test('取哪天的价：离那天最近的一次；同一天的先用价格文件；不用以后的；缺汇率用行情的', () => {
  const HK = '00700.HK'; const TUE = '2026-08-18'; const currencyOf = (symbol) => (symbol === HK ? 'HKD' : 'CNY'); const yearly = [{ date: FRI, holdings: [{ symbol: B, price: 21 }] }];
  const live = new Map([[A, { price: 11, rate: 1, date: FRI }], [B, { price: 22, rate: 1, date: MON }], [HK, { price: 50, rate: 0.92, date: FRI }]]);
  const book = createPriceBook({ file: { dates: [THU, FRI], prices: { [A]: [10, null], [B]: [20, null] } }, yearly, live, today: TUE, currencyOf });
  assert.deepEqual([[A, THU], [A, FRI], [A, SUN], [A, MON], [B, THU], [B, FRI], [B, MON], [B, TUE]].map(([symbol, date]) => { const { value, same } = book.cnyAt(symbol, date); return [value, same]; }), [[10, true], [11, true], [11, true], [11, false], [20, true], [21, true], [22, true], [22, true]]);
  near(book.cnyAt(HK, FRI).value, 46); assert.equal(book.cnyAt(HK, THU), null);
  const both = createPriceBook({ file: { dates: [FRI], prices: { [A]: [10.9], [B]: [20.9] } }, yearly, live, today: TUE, currencyOf }); assert.deepEqual([both.cnyOn(A, FRI), both.cnyOn(B, FRI)], [10.9, 20.9]);
});

/* ── G1-02 跨年 ── */
test('上年手填全年、快照只到年中：下一年从推算的年末数接，不重复', () => {
  // 1,000 → 全年赚 200 → 年末 1,200。今年到 net，赚 net − 1,200
  for (const typed of [{ capitalReturnRate: 0.2 }, { capitalReturnCny: 200 }, { capitalReturnRate: 0.2, capitalReturnCny: 200 }]) for (const mid of ['2025-03-31', '2025-06-30', '2025-11-30']) for (const price of [11, 12, 15]) {
    const view = read({ holdings: [hold(A, 100)], yearlyManual: [manual(2024, { yearEndNetCny: 1000 }), manual(2025, typed)], dailySnapshots: [shot(mid, [[A, 100, 10]]), shot('2026-06-30', [[A, 100, price]])] }, '2026-12-31', { [A]: price });
    const [now, past] = [of(view, 2026), of(view, 2025)]; const { life } = view.returns; const say = `${JSON.stringify(typed)} ${mid} ${price}`;
    assert.deepEqual([past.gainCny, past.endNetCny, now.startNetCny, now.gainCny, life.gainCny], [200, 1200, 1200, price * 100 - 1200, price * 100 - 1000], say); near(past.rate, 0.2, say); near(life.rate, price / 10 - 1, say); near(life.annual, (price / 10) ** 0.5 - 1, say); assert.ok(joined(life), say); assert.deepEqual([life.years, now.from], [2, '2025-12-31']);
  }
});
test('年初数没填，但手填了收益和收益率：年初、年末都推得出来，照样接得上', () => {
  // 200 ÷ 20% ＝ 1,000，年末 1,200；后来 1,320
  const view = read({ holdings: [hold(A, 100)], yearlyManual: [manual(2025, { capitalReturnRate: 0.2, capitalReturnCny: 200 })], dailySnapshots: [shot('2025-06-30', [[A, 100, 10]]), shot('2026-06-30', [[A, 100, 13]])] }, '2026-12-31', { [A]: 13.2 });
  assert.deepEqual([of(view, 2025).startNetCny, of(view, 2025).endNetCny, of(view, 2026).gainCny], [1000, 1200, 120]); near(view.returns.life.rate, 0.32); assert.ok(joined(view.returns.life));
});
test('推不出年末数：只填了收益率，年中的快照不冒充年末，两年各写各的范围，不硬接', () => {
  const view = read({ holdings: [hold(A, 100)], yearlyManual: [manual(2025, { capitalReturnRate: 0.2 })], dailySnapshots: [shot('2025-06-30', [[A, 100, 10]]), shot('2026-06-30', [[A, 100, 12]])] }, '2026-12-31', { [A]: 13.2 });
  const [now, past] = [of(view, 2026), of(view, 2025)]; assert.deepEqual([past.rate, past.gainCny, past.endNetCny], [0.2, null, null]); assert.deepEqual([now.from, now.gainCny, now.partial.from], ['2026-06-30', 120, true]); near(now.rate, 0.1);
  assert.deepEqual([view.returns.life.from, view.returns.life.gainCny, view.returns.life.earlier], ['2026-06-30', 120, true]); has(page(view, 'income'), '2026 年 6 月 30 日起 +¥120', '2025 年 +20.00%');
});
test('没有年末数、也没有手填：跨年那段写明从哪天起，不叫“今年”，合计不重不漏', () => {
  const view = read({ holdings: [hold(A, 100)], currentCashCny: 300, currentCashAsOfDate: '2026-08-18', cashFlows: [flow('2025-10-01', 300)], dailySnapshots: [shot('2025-03-31', [[A, 100, 9]]), shot('2025-06-30', [[A, 100, 10]]), shot('2026-06-30', [[A, 100, 12]], 300)] }, '2026-08-18', { [A]: 12 });
  const [now, past] = [of(view, 2026), of(view, 2025)]; assert.deepEqual([past.to, past.gainCny, past.netInflowCny, now.from, now.gainCny, now.netInflowCny], ['2025-06-30', 100, 0, '2025-06-30', 200, 300]); for (const row of [now, past]) assert.equal(row.otherCny, 0); assert.equal(view.returns.life.gainCny, 300); assert.ok(joined(view.returns.life));
  const text = page(view, 'income'); has(text, '2025 年 6 月 30 日起 +¥200'); lacks(text, '今年至今'); has(page(view, 'annual', { params: { year: '2026' } }), '2025 年 6 月 30 日起账面收益', '期初净资产 ¥1,000'); has(page(view, 'income', { ui: { tab: 1 } }), '2025 年 6 月 30 日起账面收益');
});
test('快照停在年底前几天：那几天已经在手填里的，下一年不再算一次；下一年真实的涨跌不受手填误差影响', () => {
  const run = (typed, points, more = {}) => read({ holdings: [hold(A, 100)], yearlyManual: [manual(2024, { yearEndNetCny: 1000 }), manual(2025, typed)], dailySnapshots: points.map(([date, price, cash]) => shot(date, [[A, 100, price]], cash)), ...more }, '2026-06-30', { [A]: 12 });
  // 12 月 29 日 1,100，全年手填 200，最后两天涨到 1,200：今年是 0
  const same = run({ capitalReturnCny: 200 }, [['2025-12-29', 11], ['2026-01-05', 12]]); assert.deepEqual([of(same, 2025).endNetCny, of(same, 2026).gainCny, same.returns.life.gainCny], [1200, 0, 200]); assert.ok(joined(same.returns.life));
  // 手填 150，和快照差 50，可是跨年那几天没有涨跌：今年仍是实际的 100，差额留在去年
  const off = run({ capitalReturnCny: 150 }, [['2025-12-29', 11], ['2026-01-05', 11]]); assert.deepEqual([of(off, 2026).gainCny, of(off, 2025).otherCny], [100, -50]); near(of(off, 2026).rate, 12 / 11 - 1);
  // 跨年那几天实际只涨了 10：最多认 10 是重复的，今年是 1,200 − 1,110
  const small = run({ capitalReturnCny: 150 }, [['2025-12-29', 11], ['2026-01-05', 11.1]]); assert.deepEqual([of(small, 2025).endNetCny, of(small, 2026).gainCny], [1110, 90]);
  // 12 月 30 日又存了 500：只算在去年的净入金里
  const late = run({ capitalReturnCny: 100 }, [['2025-12-29', 11], ['2026-01-05', 11, 500]], { currentCashCny: 500, currentCashAsOfDate: '2026-06-30', cashFlows: [flow('2025-12-30', 500)] }); assert.deepEqual([of(late, 2025).netInflowCny, of(late, 2025).endNetCny, of(late, 2026).netInflowCny, of(late, 2026).gainCny, of(late, 2026).otherCny], [500, 1600, 0, 100, 0]); assert.equal(of(late, 2026).periods[0].netInflowCny, 0); assert.ok(joined(late.returns.life));
  // 正好有 12 月 31 日的快照，就用它
  const exact = run({ capitalReturnCny: 150 }, [['2025-12-31', 11]]); assert.deepEqual([of(exact, 2025).endNetCny, of(exact, 2025).sources.end, of(exact, 2026).gainCny], [1100, 'snapshot', 100]);
});
test('手填漏了入金：推出来的年末数和快照差太远，不拿它当真，今年不会凭空赚几倍', () => {
  const view = read({ holdings: [hold(A, 500)], yearlyManual: [manual(2024, { yearEndNetCny: 1000 }), manual(2025, { capitalReturnRate: 0.2 })], dailySnapshots: [shot('2025-06-30', [[A, 500, 10]]), shot('2026-06-30', [[A, 500, 10.4]])] }, '2026-12-31', { [A]: 10.4 });
  assert.equal(of(view, 2026).gainCny, 200); near(of(view, 2026).rate, 0.04);
});

/* ── G1-03 标普 ── */
test('开市日历：周末、长假、感恩节、耶稣受难日和临时休市都认得', () => {
  for (const day of ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25', '2026-08-15', '2025-01-09', '2021-12-24']) assert.equal(isTradingDay(day), false, day);
  for (const day of ['2025-12-31', '2021-12-31', '2026-01-02', '2026-04-06', '2026-07-06', '2026-11-27', '2026-12-24', '2021-06-18']) assert.equal(isTradingDay(day), true, day);
});
test('随包的指数逐日和日历对得上，一天不多一天不少', { skip: !existsSync(new URL('../../data/benchmark.json', import.meta.url)) && '这份代码没有带标普数据' }, async () => {
  const { readFile } = await import('node:fs/promises'); const { dates } = JSON.parse(await readFile(new URL('../../data/benchmark.json', import.meta.url), 'utf8')); const own = new Set(dates);
  for (let day = dates[0]; day <= dates.at(-1); day = addDays(day, 1)) assert.equal(own.has(day), isTradingDay(day), day);
});
/* 8 月 13 日周四。组合 10 → 9 → 10 → 14 → 15 */
const lagging = (rows, today = '2026-08-18') => read({ holdings: [hold(A, 100)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-08-13', [[A, 100, 9]]), shot('2026-08-14', [[A, 100, 10]]), shot('2026-08-17', [[A, 100, 14]])].filter((item) => item.date < today) }, today, { [A]: 15 }, { benchmark: index([['2025-12-31', 100], ...rows]) });
test('指数停更：双方一起退到都有数的那天；当天还没收盘和休市不算停更', () => {
  const check = (view, to, own, lead) => { for (const found of [compareLife(view.returns.life, view.benchmark), compareYear(of(view, 2026), view.benchmark)]) { assert.deepEqual([found.to, found.lead], [to, lead]); near(found.ownRate, own); } };
  check(lagging([['2026-08-13', 110]]), '2026-08-13', -0.1, -20); check(lagging([['2026-08-13', 110], ['2026-08-14', 110]]), '2026-08-14', 0, -10);
  // 17 日有了，18 日是今天，美股还没开：就比到今天
  check(lagging([['2026-08-13', 110], ['2026-08-14', 110], ['2026-08-17', 120]]), '2026-08-18', 0.5, 30);
  assert.equal(compareLife(lagging([['2026-08-13', 110]]).returns.life, lagging([['2026-08-13', 110]]).benchmark).years, 225 / 365);
});
test('中间缺一天也看得出来：起点那天没有数，不拿前一天的顶', () => {
  const view = read({ holdings: [hold(A, 100)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-01-30', [[A, 100, 11]])] }, '2026-08-18', { [A]: 12.1 }, { benchmark: index([['2025-12-30', 90], ['2026-01-02', 95], ['2026-01-30', 100], ['2026-08-17', 105]]) });
  const found = compareYear(of(view, 2026), view.benchmark); assert.deepEqual([found.from, found.whole, found.lead], ['2026-01-30', false, 5]);
});
test('年度那一行：比较的范围较短时，全年的数和横条不变，另写双方同期各是多少；不足一年写明是同期累计', () => {
  const view = lagging([['2026-08-13', 110]]); const raw = String(PAGES.income({ view, f: createFormat(false), ui: {}, params: {}, nameOf: () => '', compare: true })); const text = page(view, 'income');
  has(text, '2026 年 今年至今 +¥500 +50.00%', '截至 8 月 13 日 组合 −10.00% 标普 500 +10.00%', '落后 20.00 个百分点', '不满一年，比的是同期累计。双方都从 2026 年初算到 8 月 13 日。'); assert.ok(!raw.includes('class="index"'), '短的那段不画进全年的横条');
  has(page(view, 'annual'), '落后 20.00 个百分点'); const full = page(lagging([['2026-08-17', 120]]), 'income'); has(full, '标普 500 +20.00%', '领先 30.00 个百分点', '同期累计'); lacks(full, '双方都从', '截至 8 月 13 日');
});

/* ── G1-04 截至日 ── */
test('行情停在周五，周一又收了股息：日期写到周一，金额、分月、归因、对比是同一天', () => {
  const parts = { holdings: [hold(A, 100)], currentCashCny: 100, currentCashAsOfDate: '2026-08-17', dividendLedger: [paid('2026-08-17', A, 100)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-08-14', [[A, 100, 11]]), shot('2026-08-17', [[A, 100, 11]], 100)] };
  const files = { dates: ['2025-12-31'], rates: { HKD: [0.9], USD: [7] }, prices: { [A]: [10] } }; const benchmark = index([['2025-12-31', 100], ['2026-08-14', 105], ['2026-08-17', 110]]);
  for (const quotedOn of ['2026-08-14', '2026-08-18']) {
    const view = read(parts, '2026-08-18', { [A]: 11 }, { quotedOn, files, benchmark }); const row = of(view, 2026); const day = quotedOn > '2026-08-17' ? quotedOn : '2026-08-17';
    assert.deepEqual([view.returns.asOf, row.to, view.returns.life.to, row.periods.at(-1).to, row.sourcesOfGain.to, row.book.date, row.gainCny], [day, day, day, day, day, day, 200]); near(row.rate, 0.2); assert.deepEqual(row.sourcesOfGain.items, [{ key: 'dividend', amountCny: 100 }, { key: 'price', amountCny: 100 }]); assert.equal(compareLife(view.returns.life, view.benchmark).lead, 10); assert.equal(row.links.at(-1).to, day);
  }
  // 没有新的收支：仍是周五
  const calm = read({ ...parts, currentCashCny: 0, dividendLedger: [], dailySnapshots: [...parts.dailySnapshots.slice(0, 2), shot('2026-08-15', [[A, 100, 11]])] }, '2026-08-16', { [A]: 11 }, { quotedOn: '2026-08-14' }); assert.deepEqual([calm.returns.asOf, of(calm, 2026).gainCny, of(calm, 2026).periods.at(-1).to], ['2026-08-14', 100, '2026-08-14']);
});
test('行情停下以后的入金、校准、改负债，截至日都跟到最后一笔，收益不变', () => {
  const revision = { id: 'rv_a', at: at('2026-08-15'), action: 'calibrate', family: 'account', recordId: 'cash', date: '2026-08-15', before: { date: '2025-12-31', amountCny: 0 }, after: { date: '2026-08-15', amountCny: 300 }, effect: { cash: { before: 0, after: 300, delta: 300 } } };
  const parts = { holdings: [hold(A, 100)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-08-14', [[A, 100, 11]])] };
  const flowed = read({ ...parts, currentCashCny: 5000, currentCashAsOfDate: '2026-08-16', cashFlows: [flow('2026-08-16', 5000)] }, '2026-08-16', { [A]: 11 }, { quotedOn: '2026-08-14' }); assert.deepEqual([flowed.returns.asOf, of(flowed, 2026).gainCny, of(flowed, 2026).otherCny], ['2026-08-16', 100, 0]); near(of(flowed, 2026).rate, 0.1);
  const fixed = read({ ...parts, currentCashCny: 300, currentCashAsOfDate: '2026-08-15', revisions: [revision] }, '2026-08-16', { [A]: 11 }, { quotedOn: '2026-08-14' }); assert.deepEqual([fixed.returns.asOf, of(fixed, 2026).gainCny, of(fixed, 2026).otherCny], ['2026-08-15', 100, 300]);
});
test('手上的行情比快照旧：用快照里更新的价格，日期就是快照那天', () => {
  const view = read({ holdings: [hold(A, 100)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-08-14', [[A, 100, 11]]), shot('2026-08-17', [[A, 100, 12]])] }, '2026-08-18', { [A]: 11 }, { quotedOn: '2026-08-14' });
  assert.deepEqual([view.returns.asOf, of(view, 2026).gainCny, of(view, 2026).endNetCny], ['2026-08-17', 200, 1200]);
});
test('月初的周末：最近一个月仍是上个月，不多出一个空的月份', () => {
  // 2026-07-31 是周五
  const view = read({ holdings: [hold(A, 100)], dailySnapshots: [shot('2025-12-31', [[A, 100, 10]]), shot('2026-06-30', [[A, 100, 10]]), shot('2026-07-31', [[A, 100, 11]])] }, '2026-08-02', { [A]: 11 }, { quotedOn: '2026-07-31' });
  assert.deepEqual(of(view, 2026).periods.map((item) => [item.last, item.gainCny, item.to]), [[6, 0, '2026-06-30'], [7, 100, '2026-07-31']]);
  // 元旦：行情是去年的，去年全年照常，今年从零开始
  const eve = read({ holdings: [hold(A, 100)], dailySnapshots: [shot('2024-12-31', [[A, 100, 10]]), shot('2025-12-31', [[A, 100, 11]])] }, '2026-01-01', { [A]: 11 }, { quotedOn: '2025-12-31' }); assert.deepEqual([of(eve, 2025).gainCny, of(eve, 2026).gainCny, eve.returns.life.to, eve.returns.life.years], [100, 0, '2025-12-31', 1]);
  // 周末才开始记账
  const fresh = read({ holdings: [hold(A, 100)], positionOpeningDate: '2026-08-15', dailySnapshots: [shot('2026-08-15', [[A, 100, 11]])] }, '2026-08-16', { [A]: 11 }, { quotedOn: '2026-08-14' }); assert.deepEqual([of(fresh, 2026).gainCny, of(fresh, 2026).from, of(fresh, 2026).to], [0, '2026-08-15', '2026-08-15']);
});

/* ── 随机核对 ── 逐日走一条净值，指数也逐日走。快照随便丢，手填随便填，指数随便停在哪天。
   对照答案直接取自逐日净值，不经过产品算法 */
const rng = (seed) => { let value = seed; return () => { value = (value * 48271) % 2147483647; return value / 2147483647; }; };
const [low, high] = (process.env.RETURN_SEEDS || '1-10').split('-').map(Number);
test('随机账本：区间不重叠，合计等于实际赚的，对比双方同起同止', () => {
  for (let seed = low * 12; seed < (high + 1) * 12; seed += 1) {
    const next = rng(seed * 6007); const roll = (max) => Math.floor(next() * max);
    let [day, price, cash, spx, gained, unit] = ['2024-12-31', 10, 0, 1000, 0, 1]; const today = addDays('2026-01-05', roll(300)); const [shots, flows, rows, truth] = [[], [], [], {}];
    const save = () => { truth[day] = { net: 1000 * price + cash, gained, unit, spx }; if (isTradingDay(day)) rows.push([day, spx]); };
    save(); shots.push(shot(day, [[A, 1000, price]], cash));
    while (day < today) {
      day = addDays(day, 1); const before = 1000 * price + cash; const open = isTradingDay(day); if (open) { price = cents(price * (0.97 + next() * 0.061)); spx = cents(spx * (0.98 + next() * 0.041)); }
      const gain = 1000 * price + cash - before; gained += gain; unit *= 1 + gain / before; // 每单位净值：先涨跌，收盘再存取
      if (roll(40) === 0) { const amount = [500, 3000, 40000, 200000][roll(4)]; cash += amount; flows.push(flow(day, amount)); }
      save(); if (day < today) shots.push(shot(day, [[A, 1000, price]], cash));
    }
    const cut = rows.length - roll(4); const kept = index(rows.slice(0, cut).filter(([date]) => date < today));
    const sum = (from, to) => truth[to].gained - truth[from].gained; const inflow = (from, to) => flows.filter((item) => item.date > from && item.date <= to).reduce((total, item) => total + item.amountCny, 0);
    const parts = { holdings: [hold(A, 1000)], cashFlows: flows, currentCashCny: cents(cash), currentCashAsOfDate: today };
    // 每天都有快照：收益率就是逐日净值，和入金大小无关
    const daily = read({ ...parts, dailySnapshots: shots }, today, { [A]: price }, { benchmark: kept }); near(daily.returns.life.gainCny, gained, `${seed} 金额`, 0.05); near(daily.returns.life.rate, unit - 1, `${seed} 收益率`, 1e-6);
    const found = compareLife(daily.returns.life, daily.benchmark); near(found.own, truth[found.to].unit / truth[found.from].unit, `${seed} 组合同期`, 1e-6); const closed = found.to === today ? addDays(today, -1) : found.to; near(found.growth, truth[closed].spx / truth[found.from].spx, `${seed} 指数同期`, 1e-9);
    // 去年手填全年收益，去年的快照停在某一天，今年的随便丢
    const stop = addDays('2025-01-31', roll(334)); const full = cents(sum('2024-12-31', '2025-12-31'));
    const typed = read({ ...parts, yearlyManual: [manual(2024, { yearEndNetCny: 10000 }), manual(2025, { capitalReturnCny: full })], dailySnapshots: shots.filter((item) => (item.date <= stop && next() > 0.5) || (item.date > '2025-12-31' && next() > 0.5)) }, today, { [A]: price });
    const { life } = typed.returns; const say = `${seed} 停在 ${stop}`; assert.ok(joined(life), say); assert.equal(life.from, '2024-12-31', say); near(of(typed, 2025).gainCny, full, say, 0.01);
    for (const row of typed.returns.years) near(row.startNetCny + row.netInflowCny + row.gainCny + row.otherCny, row.endNetCny, `${say} ${row.year}`, 0.011);
    // 离年底还远的，年末数全靠推算，合计分文不差；只差几天的，误差不超过那几天的涨跌
    const far = !typed.returns.years.some((row) => row.year === 2025 && row.estimate && row.estimate.to >= '2025-12-21'); if (far && of(typed, 2025).endNetCny && Math.abs(of(typed, 2025).endNetCny - truth['2025-12-31'].net) < 0.05) near(life.gainCny, gained, say, 0.05);
    near(of(typed, 2025).netInflowCny + of(typed, 2026).netInflowCny, inflow('2024-12-31', today), say, 0.01);
  }
});
test('怎么算的：推算出来的年末数写明来历', () => {
  const view = read({ holdings: [hold(A, 100)], yearlyManual: [manual(2024, { yearEndNetCny: 1000 }), manual(2025, { capitalReturnRate: 0.2 })], dailySnapshots: [shot('2025-06-30', [[A, 100, 10]])] }, '2026-12-31', { [A]: 12 });
  const text = String(SHEETS.yearInfo({ view, f: createFormat(false), params: { id: '2025' }, ui: {}, compare: false }).body).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); has(text, '年末净资产 由快照与全年收益推算 ¥1,200'); lacks(text, '仅供对照');
});
