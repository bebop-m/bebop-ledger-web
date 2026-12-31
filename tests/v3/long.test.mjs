/* J6：长期复盘。答案都是手算的，写在注释里。全部用合成账本，没写明时港元汇率按 1、费用为零 */
import test from 'node:test';
import assert from 'node:assert/strict';
import './sync-kit.mjs';
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { longReview, openLedger } = await import('../../src/selectors/read-model.js');
const { plan } = await import('../../src/commands/plan.js');
const { groupsOf, horizonEnd, totalOf } = await import('../../src/selectors/long.js');
const { PAGES } = await import('../../src/pages/index.js'); const { longRow } = await import('../../src/pages/long.js'); const { SHEETS } = await import('../../src/pages/sheets.js'); const { createFormat } = await import('../../src/ui/format.js');

const HK = '00700.HK'; const US = 'AAPL'; const DAY = '2026-08-18'; const D = '2026-01-05'; // 周一。30 天到 2 月 4 日，90 天到 4 月 5 日（周日），180 天到 7 月 4 日（周六）
const copy = (value) => JSON.parse(JSON.stringify(value)); const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const payout = (exDate, amountPerShare, currency = 'HKD') => ({ exDate, payDate: exDate, amountPerShare, currency, source: 'sample', kind: 'regular' });
const quote = (symbol, price, currency, dividends = []) => ({ symbol, name: symbol, price, previousClose: price, dividendPerShareTtm: 0, dividendSource: 'yahoo', dividendUpdatedAt: `${DAY}T07:00:00Z`, market: currency === 'USD' ? 'US' : 'HK', currency, dividends, tradedOn: DAY });
/* 价格文件：没写的日子是空的 */
const book = (prices, rates = {}) => { const dates = [...new Set([...Object.values(prices), ...Object.values(rates)].flatMap((item) => Object.keys(item)))].sort(); const column = (item) => dates.map((date) => item[date] ?? null); return { version: 1, updatedAt: '', dates, prices: Object.fromEntries(Object.entries(prices).map(([key, item]) => [key, column(item)])), rates: { HKD: dates.map((date) => rates.HKD?.[date] ?? 1), USD: dates.map((date) => rates.USD?.[date] ?? 7) } }; };
const purse = (more = {}) => ({ type: 'portfolio-snapshot', version: 5, holdings: [], quotes: {}, rates: { CNY: 1, USD: 7, HKD: 1 }, nextId: 1, liabilityCny: 0, currentCashCny: 1000000, currentCashAsOfDate: '2026-01-01', positionOpeningDate: '2026-01-01', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], ...more });
const PRICES = { [HK]: { '2026-01-05': 150, '2026-02-04': 140, '2026-04-03': 160, '2026-07-03': 120 } };
const DAILY = { HKD: Object.fromEntries(['2026-01-05', '2026-01-12', '2026-01-20', '2026-02-02', '2026-02-04'].map((date) => [date, 1])) };
function desk({ raw = purse(), prices = PRICES, rates = DAILY, dividends = [], day = DAY, hk = {} } = {}) {
  let snapshot = upgradeSnapshot(raw); let turn = 0; const now = { day, prices, rates, dividends };
  const env = (on = now.day) => { const today = new Date(`${on}T12:00:00`); return { today, now: today.getTime() + turn * 1000, prices: book(now.prices, now.rates), market: { ok: true, updatedAt: `${on}T07:00:00Z`, rates: { CNY: 1, USD: 7, HKD: 1 }, quotes: { [HK]: { ...quote(HK, 130, 'HKD', now.dividends), ...hk }, [US]: quote(US, 100, 'USD', now.us) } } }; };
  const run = (intent, op, on) => { turn += 1; const answer = plan(snapshot, intent, { ...env(on), op: op || `t${turn}` }); assert.equal(answer.ok, true, JSON.stringify(answer.problem || answer.problems)); snapshot = copy(answer.snapshot); return answer; };
  const view = () => openLedger(JSON.stringify(snapshot), { ...env(), supported: LEDGER_VERSION }).view; const review = () => longReview(view());
  const context = (more = {}) => ({ view: view(), f: createFormat(more.hidden === true), ui: {}, range: 3, year: 2026, params: {}, nameOf: (symbol) => symbol, ledger: { snapshot, revisions: () => [], find: () => null }, drafts: { get: () => null }, feeds: () => ({}), ...more });
  return { now, run, view, review, context, get book() { return snapshot; }, at: (index, id) => review().samples(index).find((item) => item.id === id), page: (name, more) => clean(PAGES[name](context(more))), sheet: (name, id, more) => { const { title, body } = SHEETS[name](context({ params: { id }, ...more })); return `${title} ${clean(body)}`; } };
}
const buy = (values = {}) => ({ kind: 'trade', values: { date: D, symbol: HK, side: 'buy', shares: '200', price: '150', fxRate: '1', feeCny: '', bucket: 'core', note: '', ...values } });
const sell = (values = {}) => buy({ side: 'sell', ...values });
const put = (values = {}) => ({ kind: 'option', values: { right: 'put', symbol: HK, expiry: '2026-01-30', strike: '145', contracts: '1', multiplier: '200', date: D, price: '5', net: '', fee: '', fxRate: '1', code: '', note: '', ...values } });
const call = (values = {}) => put({ right: 'call', strike: '155', price: '3', ...values });
const end = (kind, option, values = {}) => ({ kind, option, values: { date: '2026-01-30', contracts: '1', price: '', fee: '', fxRate: '1', ...values } });
const linesOf = (part) => assert.ok(part) || Object.fromEntries(part.lines.map((item) => [item.key, item.cny]));
const gains = (item) => assert.equal(item.missing, undefined) || [item.capitalCny, item.actual.gainCny, item.other?.gainCny ?? null];

/* ── 期限 ── */
test('四个期限：一年是第二年同一天，闰日算到 28 日；那一天过完才算到期', () => {
  assert.deepEqual([0, 1, 2, 3].map((index) => horizonEnd(D, index)), ['2026-02-04', '2026-04-05', '2026-07-04', '2027-01-05']); assert.equal(horizonEnd('2028-02-29', 3), '2029-02-28');
  const own = desk({ day: '2026-02-04' }); own.run(buy(), 'a'); assert.equal(own.at(0, 'tr_a').state, 'pending'); own.now.day = '2026-02-05'; assert.equal(own.at(0, 'tr_a').state, 'ok'); assert.equal(own.at(1, 'tr_a').state, 'pending');
});
/* ── 买入 ── */
test('买入：按到期限那天的价格，之后的涨跌不算进来；周末用前一个周五', () => {
  const own = desk(); own.run(buy({ feeCny: '30' }), 'a');
  // 本金 30,030。140 → 28,000，−2,030；160 → 32,000，+1,970；120 → 24,000，−6,030
  assert.deepEqual([0, 1, 2].map((index) => gains(own.at(index, 'tr_a'))), [[30030, -2030, null], [30030, 1970, null], [30030, -6030, null]]); assert.deepEqual([own.at(1, 'tr_a').rough, own.at(1, 'tr_a').status], [false, 'held']); assert.equal(own.at(3, 'tr_a').state, 'pending');
});
test('先买的先卖，期初的最先卖；卖完的按卖出时收的钱算，不再随股价变，缺后来的价格也不影响', () => {
  const own = desk({ raw: purse({ holdings: [{ localId: 1, symbol: HK, quantity: 100, bucket: 'core' }] }) }); own.run(buy(), 'a'); own.run(buy({ date: '2026-01-12', price: '148' }), 'b'); own.run(sell({ date: '2026-01-20', shares: '250', price: '160' }), 'c');
  // 250 股先用掉期初 100，再是 a 的 150：收 24,000，剩 50 股 × 140 = 7,000，共 31,000 − 30,000 = 1,000
  assert.deepEqual(gains(own.at(0, 'tr_a')), [30000, 1000, null]); assert.equal(own.at(0, 'tr_a').status, 'part'); assert.equal(own.at(0, 'tr_b').status, 'held');
  own.run(sell({ date: '2026-01-21', shares: '50', price: '150' }), 'd'); own.now.prices = { [HK]: { '2026-01-05': 150 } }; const done = own.at(0, 'tr_a'); assert.deepEqual([done.status, done.actual.gainCny], ['sold', 1500], '24,000 + 7,500 − 30,000'); assert.equal(own.at(0, 'tr_b').missing, 'price', '还拿着的缺价格');
});
test('股息按除权日算进来：除权以后才买的没有，除权当天卖的有；税和收到的一样', () => {
  const own = desk({ prices: { [HK]: { ...PRICES[HK], '2026-02-18': 140 } }, dividends: [payout('2026-01-05', 9), payout('2026-01-20', 2)], raw: purse({ holdings: [{ localId: 1, symbol: HK, quantity: 0, bucket: 'core', taxRateOverride: '10' }] }) }); own.run(buy(), 'a'); own.run(buy({ date: '2026-01-20' }), 'b');
  // 200 × 2 × 0.9 = 360；−2,000 + 360
  assert.deepEqual(linesOf(own.at(0, 'tr_a').actual), { stock: -2000, dividend: 360 }); assert.deepEqual(linesOf(own.at(0, 'tr_b').actual), { stock: -2000 });
  own.run(sell({ date: '2026-01-20', price: '150' }), 'c'); assert.deepEqual(linesOf(own.at(0, 'tr_a').actual), { dividend: 360 });
});
test('外币用各自当天的汇率', () => {
  const own = desk({ prices: { [US]: { '2026-01-05': 100, '2026-02-04': 110 } }, rates: { USD: { '2026-01-05': 7, '2026-02-04': 7.2 } } }); own.run(buy({ symbol: US, shares: '10', price: '100', fxRate: '7' }), 'a'); assert.deepEqual(gains(own.at(0, 'tr_a')), [7000, 920, null], '10 × 110 × 7.2 − 7,000'); assert.equal(own.at(0, 'tr_a').market, 'US');
});
/* ── 卖 Put 对比同日买入 ── */
test('Put 接货：同一笔本金、同一段时间，和同日买入比', () => {
  const own = desk(); own.run(put(), 'p'); own.run(end('assign', 'op_p'), 'x'); const item = own.at(0, 'op_p');
  // 本金 145 × 200 = 29,000。实际：+1,000，股票 28,000 − 29,000，合计 0。假设：29,000 ÷ 150 = 193 股，193 × (140 − 150) = −1,930
  assert.deepEqual(gains(item), [29000, 0, -1930]); assert.deepEqual(linesOf(item.actual), { premium: 1000, stock: -1000 }); assert.deepEqual([item.status, item.otherShares, item.feeRate], ['assign', 193, null]);
  // 90 天 160：1,000 + 3,000；193 × 10
  assert.deepEqual(gains(own.at(1, 'op_p')), [29000, 4000, 1930]); const other = own.review().samples(0); assert.deepEqual(other.map((one) => one.kind), ['put'], '接货生成的买入不再单独算一个');
});
test('Put 作废和亏钱平仓的都留在样本里；费用两边都算', () => {
  const own = desk(); own.run(buy({ date: '2026-01-02', price: '100', feeCny: '20' }), 'a'); own.run(put({ fee: '10' }), 'p'); own.run(end('expire', 'op_p'), 'x'); own.run(put({ strike: '150' }), 'q'); own.run(end('close', 'op_q', { date: '2026-01-20', price: '12', fee: '3' }), 'y');
  // 费率 20 ÷ 20,000 = 0.1%。29,000 ÷ 150.15 = 193 股，手续费 28.95，−1,930 − 28.95
  const [p, q] = ['op_p', 'op_q'].map((id) => own.at(0, id)); assert.deepEqual(gains(p), [29000, 990, -1958.95]); assert.equal(p.status, 'expire');
  // 1,000 − 2,403 = −1,403；30,000 ÷ 150.15 = 199 股，−1,990 − 29.85
  assert.deepEqual(gains(q), [30000, -1403, -2019.85]); assert.deepEqual(linesOf(q.actual), { premium: 1000, settle: -2403 });
  const total = totalOf([p, q]); assert.deepEqual([total.capitalCny, total.gainCny, total.otherCny, total.ahead, total.ok], [59000, -413, -3978.8, 2, 2]); assert.ok(Math.abs(total.rate + 413 / 59000) < 1e-12);
});
test('没接货的那段没有股息，同日买入的有', () => {
  const own = desk({ dividends: [payout('2026-01-20', 2), payout('2026-02-02', 1)] }); own.run(put(), 'p'); own.run(end('assign', 'op_p'), 'x'); const item = own.at(0, 'op_p');
  assert.deepEqual(linesOf(item.actual), { premium: 1000, stock: -1000, dividend: 200 }); assert.deepEqual(linesOf(item.other), { stock: -1930, dividend: 579 }); // 193 × 3
});
test('没了结的：那天前后有估值才算，负债用那天的；没有估值、过期没结果都写明', () => {
  const own = desk(); own.run(put({ expiry: '2026-03-30' }), 'p'); assert.equal(own.at(0, 'op_p').missing, 'mark');
  own.run({ kind: 'quote', option: 'op_p', values: { date: '2026-02-02', price: '8' } }, 'm1'); const item = own.at(0, 'op_p'); assert.deepEqual(linesOf(item.actual), { premium: 1000, owed: -1600 }); assert.equal(item.status, 'open'); assert.equal(own.at(1, 'op_p').missing, 'unsettled');
  own.run({ kind: 'quote', option: 'op_p', values: { date: '2026-02-05', price: '1' } }, 'm2'); assert.equal(linesOf(own.at(0, 'op_p').actual).owed, -1600, '后来的估值不拿来用');
});
test('接货以后另外卖掉的，按卖出时收的钱算', () => {
  const own = desk(); own.run(put(), 'p'); own.run(end('assign', 'op_p'), 'x'); own.run(sell({ date: '2026-02-02', price: '150' }), 's'); assert.deepEqual(linesOf(own.at(0, 'op_p').actual), { premium: 1000, stock: 1000 });
});
test('关联原来的买入：关联的股数归 Put，多出来的仍算买入', () => {
  const own = desk(); own.run(buy({ date: '2026-01-30', shares: '300', price: '145' }), 'b'); own.run(put(), 'p'); own.run(end('assign', 'op_p', { trade: 'tr_b' }), 'x');
  assert.deepEqual(gains(own.at(0, 'op_p')), [29000, 0, -1930]); own.now.prices = { [HK]: { ...PRICES[HK], '2026-02-27': 150 } }; assert.deepEqual(gains(own.at(0, 'tr_b')), [14500, 500, null], '100 股，3 月 1 日没有价格时用前几天的');
});
test('分几次了结的、展期的：各张按自己的结果，展期出去的另算一个', () => {
  const own = desk(); own.run(put({ contracts: '2' }), 'p'); own.run(end('assign', 'op_p'), 'x'); own.run(end('expire', 'op_p', { date: '2026-01-31' }), 'y'); const item = own.at(0, 'op_p');
  // 本金 58,000。权利金 2,000，接 200 股 28,000 − 29,000；假设 386 股 × −10
  assert.deepEqual([...gains(item), item.status], [58000, 1000, -3860, 'mixed']);
  const next = desk(); next.run(put(), 'p'); next.run({ kind: 'roll', option: 'op_p', values: { date: '2026-01-20', contracts: '1', price: '7', fee: '', fxRate: '1', expiry: '2026-02-10', strike: '140', newPrice: '8', openPrice: '8' } }, 'r'); const list = next.review().samples(0).filter((one) => one.kind === 'put');
  assert.equal(list.length, 2); assert.deepEqual(linesOf(next.at(0, 'op_p').actual), { premium: 1000, settle: -1400 });
});
test('大跌时接货是亏得最多的样本，不能当成拆股剔掉', () => {
  const own = desk({ prices: { [HK]: { '2026-01-05': 150, '2026-01-16': 110, '2026-01-30': 73, '2026-02-04': 72 } } }); own.run(put(), 'p'); own.run(end('assign', 'op_p'), 'x'); assert.deepEqual(gains(own.at(0, 'op_p')), [29000, -13600, -15054], '1,000 + 200 × (72 − 145)；193 × (72 − 150)');
});
test('一年：跨年的样本照样算', () => {
  const own = desk({ day: '2027-01-06', prices: { [HK]: { '2026-01-05': 150, '2027-01-05': 180 } }, rates: { HKD: { '2026-01-05': 1, '2027-01-05': 0.9 } } }); own.run(buy(), 'a'); assert.deepEqual(gains(own.at(3, 'tr_a')), [30000, 2400, null], '200 × 180 × 0.9');
});
/* ── 备兑 Call 对比一直持股 ── */
test('备兑 Call：交了股停在交股价，假设一直拿着', () => {
  const own = desk({ prices: { [HK]: { '2026-01-02': 100, '2026-01-05': 150, '2026-02-04': 170, '2026-04-03': 140 } } }); own.run(buy({ date: '2026-01-02', price: '100' }), 'a'); own.run(call(), 'c'); own.run(end('assign', 'op_c'), 'x');
  // 本金 200 × 150。实际 600 + 200 × (155 − 150) = 1,600；假设 200 × 20 = 4,000
  const item = own.at(0, 'op_c'); assert.deepEqual(gains(item), [30000, 1600, 4000]); assert.equal(item.status, 'assign'); assert.deepEqual(gains(own.at(1, 'op_c')), [30000, 1600, -2000]);
  assert.deepEqual(gains(own.at(0, 'tr_a')), [20000, 11000, null], '买入那一个按交股价卖出，不含权利金'); assert.deepEqual(own.review().samples(0).map((one) => one.kind), ['call', 'buy']);
});
test('备兑作废：两边股票一样，差的就是权利金；持股不够的不算备兑，同一批股票不重复占', () => {
  const own = desk(); own.run(buy({ date: '2026-01-02' }), 'a'); own.run(call({ fee: '4' }), 'c'); own.run(end('expire', 'op_c'), 'x'); const item = own.at(0, 'op_c'); assert.deepEqual(gains(item), [30000, -1404, -2000]);
  own.run(call({ strike: '160', date: '2026-01-06' }), 'd'); assert.equal(own.at(0, 'op_d').missing, 'naked', 'c 还占着那 200 股'); own.run(call({ strike: '165', contracts: '2' }), 'e'); assert.equal(own.at(0, 'op_e').missing, 'naked');
});
test('备兑期间另外卖股票，先算没有备兑的；不够才算到这一批', () => {
  const own = desk(); own.run(buy({ date: '2026-01-02', shares: '300' }), 'a'); own.run(call(), 'c'); own.run(end('expire', 'op_c'), 'x'); own.run(sell({ date: '2026-02-02', shares: '100', price: '180' }), 's'); assert.equal(linesOf(own.at(0, 'op_c').actual).stock, -2000, '卖的是多出来的 100 股');
  own.run(sell({ date: '2026-02-03', shares: '50', price: '180' }), 't'); assert.equal(linesOf(own.at(0, 'op_c').actual).stock, 0 || undefined, '50 × 30 − 150 × 10 = 0'); assert.equal(own.at(0, 'op_c').other.gainCny, -2000);
});
/* ── 卖出 ── */
test('卖出：看没有卖会怎样，本金是收到的钱', () => {
  const own = desk({ dividends: [payout('2026-01-05', 5), payout('2026-01-20', 1)] }); own.run(buy({ date: '2026-01-02', price: '100' }), 'a'); own.run(sell({ feeCny: '30', shares: '100' }), 's'); const item = own.at(0, 'tr_s');
  // 收 14,970；100 × 140 − 14,970 = −970，再加 100 股息。当天除权的已经是自己的，不算进来
  assert.deepEqual([item.capitalCny, item.actual.gainCny, linesOf(item.other)], [14970, 0, { stock: -970, dividend: 100 }]); assert.equal(totalOf([item]).ahead, 1);
});
/* ── 缺数据 ── */
test('不能比的逐个写明原因，也算进覆盖率', () => {
  const own = desk({ raw: purse({ positionOpeningDate: '2026-01-05' }) }); own.run(buy(), 'a'); own.run(buy({ symbol: US, shares: '10', price: '100', fxRate: '7' }), 'u'); own.run(put({ symbol: US, multiplier: '100', strike: '90', fxRate: '7' }), 'p'); own.run(end('expire', 'op_p', { fxRate: '7' }), 'x');
  const list = own.review().samples(0); assert.deepEqual(Object.fromEntries(list.map((item) => [item.id, item.missing || item.state])), { tr_a: 'ok', tr_u: 'price', op_p: 'start' }); const total = totalOf(list.filter((item) => item.kind === 'buy')); assert.deepEqual([total.due, total.ok, total.coverage], [2, 1, 0.5]); assert.equal(total.gainCny, -2000);
});
test('假设持有的那段查不到派息，不当成没有派息', () => {
  const own = desk({ hk: { dividendUpdatedAt: '', dividendStatus: 'missing' } }); own.run(put(), 'p'); own.run(end('expire', 'op_p'), 'x'); assert.equal(own.at(0, 'op_p').missing, 'dividend');
  const old = desk({ hk: { dividendUpdatedAt: '2026-01-20T07:00:00Z' } }); old.run(put(), 'p'); old.run(end('expire', 'op_p'), 'x'); assert.equal(old.at(0, 'op_p').missing, 'dividend', '资料停在 1 月 20 日'); old.run(buy(), 'a'); assert.equal(old.at(0, 'tr_a').state, 'ok', '真的持有的看账上收过的');
});
test('像拆股的不比，真的大涨大跌照比', () => {
  const own = desk({ prices: { [HK]: { '2026-01-05': 150, '2026-01-20': 148, '2026-01-21': 37, '2026-02-04': 36 } } }); own.run(buy(), 'a'); assert.equal(own.at(0, 'tr_a').missing, 'split');
  own.now.prices = { [HK]: { '2026-01-05': 150, '2026-01-20': 148, '2026-01-21': 96, '2026-02-04': 90 } }; assert.equal(own.at(0, 'tr_a').actual.gainCny, -12000);
  own.now.prices = { [HK]: { '2026-01-05': 30, '2026-02-04': 28 } }; assert.equal(own.at(0, 'tr_a').missing, 'split', '成交价是收盘价的 5 倍');
});
/* ── 分组 ── */
test('理由和模型只认当天写下的，事后补的另放一组', () => {
  const own = desk({ day: D }); own.run({ kind: 'model', values: { date: D, stockMax: '20' } }, 'm'); own.run(buy({ whyTag: 'price', whyText: '' }), 'a'); own.run(buy({ bucket: 'income' }), 'b'); own.now.day = DAY; own.run({ kind: 'decision', values: { link: { family: 'trades', id: 'tr_b' }, tag: 'growth', text: '', date: D, symbol: HK } }, 'w');
  assert.deepEqual(['tr_a', 'tr_b'].map((id) => own.at(0, id).reason), ['tag:price', 'late']); assert.equal(own.at(0, 'tr_a').model, 'im_m');
  own.run(buy({ date: '2026-01-02' }), 'c'); assert.deepEqual([own.at(0, 'tr_c').model, own.at(0, 'tr_c').reason], ['none', 'none']);
  const list = own.review().samples(0); for (const dim of ['bucket', 'market', 'reason', 'model']) { const groups = groupsOf(list, dim); assert.equal(groups.reduce((sum, item) => sum + item.gainCny, 0), totalOf(list).gainCny, dim); assert.equal(groups.reduce((sum, item) => sum + item.due, 0), 3); }
  assert.deepEqual(groupsOf(list, 'bucket').map((item) => [item.key, item.due]), [['core', 2], ['income', 1]]);
});
/* ── 不影响原来的 ── */
test('视图里不多字段，也不动账本；两份账交替打开不串', () => {
  const own = desk(); own.run(buy(), 'a'); const before = JSON.stringify(own.book); const view = own.view(); const plain = JSON.stringify(view); const other = desk(); other.run(put(), 'p'); const late = other.view(); assert.equal(longReview(late).count, 1); assert.deepEqual(longReview(view).samples(0).map((item) => item.id), ['tr_a']); assert.equal(longReview(view).samples(0)[0].actual.gainCny, -2000);
  assert.equal(JSON.stringify(view), plain); assert.equal(JSON.stringify(own.book), before); assert.ok(!('long' in view)); assert.equal(longReview(desk().view()).count, 0);
});
/* ── 页面 ── */
test('页面：实际和假设分两栏，写明覆盖率、没算进来的和还没到期的', () => {
  const own = desk(); own.run(put(), 'p'); own.run(end('assign', 'op_p'), 'x'); own.run(put({ expiry: '2026-03-30', date: '2026-01-06' }), 'q'); own.run(buy({ date: '2026-08-10', price: '130' }), 'n');
  const page = own.page('long', { ui: { horizon: 0 } }); assert.match(page, /卖 Put 可比 1 \/ 2 实际 0\.0% 假设 · 同日买入 −6\.7% 相差 \+6\.7 个百分点 1 个缺数据，没有算进来。/); assert.match(page, /1 个还没满 30 天，最早的到 9 月 9 日/);
  const kind = own.page('longKind', { params: { kind: 'put', horizon: '0' } }); assert.match(kind, /核心仓 可比 1 \/ 2/); assert.match(kind, /没有算进来 1 个 .*合约没了结，那天前后没有估值/); assert.ok(!kind.includes('模型'));
  const sheet = own.sheet('longSample', '0~options~op_p'); assert.match(sheet, /卖 Put · 30 天/); assert.match(sheet, /1 月 5 日至 2 月 4 日 本金 ¥29,000 实际 · 接货 权利金 \+¥1,000 股票涨跌 −¥1,000 合计 ¥0 · 0\.0% 假设 · 同日买入 股票涨跌 −¥1,930/); assert.match(sheet, /买入 193 股.*手续费按零算/);
  assert.match(own.sheet('longSample', '0~options~nope'), /没有找到/); assert.match(own.sheet('longSample', '9~options~op_p'), /没有找到/); assert.match(own.sheet('longInfo', ''), /先买的先卖.*没接成货的一样算/); assert.match(clean(longRow(own.context())), /长期复盘/); assert.equal(String(longRow(desk().context())), ''); assert.match(desk().page('long'), /还没有可以复盘的决定/);
});
test('没选过期限时，停在有结果的最长那一档', () => {
  const own = desk(); own.run(buy(), 'a'); assert.match(String(PAGES.long(own.context())), /ui:horizon:2" aria-pressed="true"/); assert.match(String(PAGES.longKind(own.context({ params: { kind: 'buy', horizon: '1' } }))), /ui:horizon:1" aria-pressed="true"/);
});
test('隐藏金额时，收益率、谁比谁好和理由都不说', () => {
  const own = desk({ day: D }); own.run(buy({ whyTag: 'price', whyText: '' }), 'a'); own.run(put(), 'p'); own.now.day = DAY; own.run(end('assign', 'op_p'), 'x'); const hide = { hidden: true, ui: { horizon: 0, dim: 2 } };
  const all = [PAGES.long(own.context(hide)), PAGES.longKind(own.context({ ...hide, params: { kind: 'buy', horizon: '0' } })), PAGES.longKind(own.context({ ...hide, params: { kind: 'put', horizon: '0' } })), SHEETS.longSample(own.context({ ...hide, params: { id: '0~options~op_p' } })).body].map(String).join(' ');
  assert.doesNotMatch(clean(all), /\d%|¥|比同日买入好|赚了|价格合适/); assert.doesNotMatch(all, /class="[^"]*\b(up|down)\b/);
});
test('浏览器检查用的样例账本，手算一致', async () => {
  const { OPTION_SAMPLES, sampleRaw } = await import('../fixtures/v3/samples.mjs'); const [item] = OPTION_SAMPLES; const { view } = openLedger(sampleRaw(item), { market: item.market, prices: item.prices, today: new Date(`${item.today}T12:00:00`), supported: LEDGER_VERSION }); const list = longReview(view).samples(0); const of = (kind) => totalOf(list.filter((one) => one.kind === kind));
  assert.deepEqual(['buy', 'put', 'call', 'sell'].map((kind) => { const { ok, due, pending, capitalCny, gainCny, otherCny } = of(kind); return [ok, due, pending, capitalCny, gainCny, otherCny]; }), [[1, 2, 1, 40008, 1492, null], [2, 2, 0, 63000, -2400, -5859.6], [1, 1, 0, 41000, 1600, 3000], [1, 1, 0, 20000, 0, -800]]);
});

/* ── 反证补的 ── */
const rawTrade = (id, date, side, shares, price, more = {}) => ({ id, date, symbol: HK, side, shares, price, currency: 'HKD', fxRate: 1, feeCny: 0, cashTrackedCny: null, bucket: 'core', note: '', createdAt: `${date}T02:00:00Z`, updatedAt: `${date}T02:00:00Z`, ...more });
const rawPut = (more = {}) => ({ id: 'op_p', symbol: HK, right: 'put', side: 'short', date: D, expiry: '2026-01-30', strike: 145, currency: 'HKD', multiplier: 200, contracts: 1, price: 5, net: null, fee: 0, fxRate: 1, included: false, quotes: [], events: [{ id: 'oe_1', kind: 'expire', date: '2026-01-30', contracts: 1, price: 0, fee: 0, fxRate: 1 }], cashTrackedCny: null, createdAt: `${D}T02:00:00Z`, updatedAt: `${D}T02:00:00Z`, ...more });
const paid = (exDate, netCny, more = {}) => ({ id: `dv_${exDate}`, symbol: HK, exDate, payDate: exDate, receivedDate: exDate, amountPerShare: 2, shares: 200, netCny, grossCny: netCny, sourceId: `${HK}|${exDate}|2|HKD`, currency: 'HKD', eventSource: 'yahoo', fxRate: 1, taxRate: 0, bucket: 'core', cashTrackedCny: null, receiptStatus: 'received', confidence: 'confirmed', confirmed: true, note: '', createdAt: `${exDate}T02:00:00Z`, updatedAt: `${exDate}T02:00:00Z`, ...more });
test('当天先卖后买的照样对得上；卖超的写明先核对', () => {
  const same = desk({ raw: purse({ trades: [rawTrade('a', D, 'sell', 200, 160, { createdAt: `${D}T01:00:00Z` }), rawTrade('b', D, 'buy', 200, 150)] }) }); assert.deepEqual(gains(same.at(0, 'b')), [30000, 2000, null]);
  const over = desk({ raw: purse({ trades: [rawTrade('b', D, 'buy', 200, 150), rawTrade('s', '2026-01-06', 'sell', 300, 160)] }) }); assert.equal(over.at(0, 'b').missing, 'oversold');
});
test('同一次派息，账上和行情的除权日差一天只算一次；手改过金额的以账上为准', () => {
  const trades = [rawTrade('b', D, 'buy', 200, 150)]; const moved = desk({ raw: purse({ trades, dividendLedger: [paid('2026-01-19', 390)] }), dividends: [payout('2026-01-20', 2)] }); assert.equal(linesOf(moved.at(0, 'b').actual).dividend, 390);
  const typed = desk({ raw: purse({ trades, dividendLedger: [paid('2026-01-20', 300, { receivedDate: '', receiptStatus: 'due', confidence: 'manual', confirmed: false })] }), dividends: [payout('2026-01-20', 2)] }); assert.equal(linesOf(typed.at(0, 'b').actual).dividend, 300);
});
test('假设买入的股息：扣同样的税、用除权那天的汇率，到期限以后的和删掉的不算；外币本金折成人民币', () => {
  const dividends = ['2026-01-08', '2026-01-12', '2026-02-06'].map((day) => payout(day, 1, 'USD')); const raw = purse({ positionOpeningDate: '2026-01-15', holdings: [{ localId: 1, symbol: US, quantity: 1, bucket: 'core', taxRateOverride: '10' }], options: [rawPut({ symbol: US, currency: 'USD', fxRate: 7, strike: 90, multiplier: 100, price: 2 })], dividendLedgerIgnored: [`${US}|2026-01-08|1|USD`] });
  const own = desk({ raw, prices: { [US]: { '2026-01-05': 100, '2026-02-04': 110 } }, rates: { USD: { '2026-01-05': 7, '2026-01-12': 7.1, '2026-02-04': 7.2, '2026-02-06': 7.2 } } }); own.now.us = dividends; const item = own.at(0, 'op_p');
  // 本金 90 × 100 × 7 = 63,000，买 90 股。90 × (110 × 7.2 − 700) = 8,280；90 × 0.9 × 7.1 = 575.10
  assert.deepEqual([item.capitalCny, item.otherShares, linesOf(item.actual), linesOf(item.other)], [63000, 90, { premium: 1400 }, { stock: 8280, dividend: 575.1 }]);
});
test('开仓当天就交股的；备兑以后又买的，另外卖时先算后买的', () => {
  const holdings = [{ localId: 1, symbol: HK, quantity: 0, bucket: 'core' }]; const quick = desk({ raw: purse({ holdings, trades: [rawTrade('b', '2026-01-02', 'buy', 200, 150)] }) }); quick.run(call(), 'c'); quick.run(end('assign', 'op_c', { date: D }), 'x'); assert.deepEqual(gains(quick.at(0, 'op_c')), [30000, 1600, -2000]);
  const more = desk({ raw: purse({ holdings, trades: [rawTrade('b', '2026-01-02', 'buy', 200, 150)] }) }); more.run(call(), 'c'); more.run(end('expire', 'op_c'), 'x'); more.run(buy({ date: '2026-01-12', shares: '100' }), 'd'); more.run(sell({ date: '2026-02-02', shares: '100', price: '180' }), 's'); assert.equal(linesOf(more.at(0, 'op_c').actual).stock, -2000);
});
test('估值隔得太久的不用；接货没有对应买入、本金不够一股的写明', () => {
  const old = desk(); old.run(put({ expiry: '2026-03-30' }), 'p'); old.run({ kind: 'quote', option: 'op_p', values: { date: '2026-01-24', price: '8' } }, 'q'); assert.equal(old.at(0, 'op_p').missing, 'mark', '隔了 11 天');
  const assigned = (right, trade) => desk({ raw: purse({ trades: [rawTrade('b', '2026-01-02', 'buy', 200, 150), rawTrade('n', '2026-01-30', right === 'put' ? 'buy' : 'sell', 100, 145)], options: [rawPut({ right, events: [{ id: 'oe_1', kind: 'assign', date: '2026-01-30', contracts: 1, price: 0, fee: 0, fxRate: 1, trade }] })] }) }).at(0, 'op_p').missing;
  assert.deepEqual([assigned('put', ''), assigned('put', 'n'), assigned('call', '')], ['stock', 'stock', 'stock']);
  const tiny = desk({ raw: purse({ options: [rawPut({ multiplier: 1 })] }) }); assert.equal(tiny.at(0, 'op_p').missing, 'small', '145 元买不到 150 元一股的');
});
test('假设的手续费只看那天以前、不是接货来的那一笔', () => {
  const own = desk({ raw: purse({ trades: [rawTrade('a', '2025-12-30', 'buy', 100, 100, { feeCny: 10 }), rawTrade('n', '2026-01-02', 'buy', 200, 150, { feeCny: 600 }), rawTrade('z', '2026-01-20', 'buy', 100, 150, { feeCny: 900 })], options: [rawPut(), rawPut({ id: 'op_o', date: '2025-12-29', expiry: '2026-01-02', strike: 150, events: [{ id: 'oe_9', kind: 'assign', date: '2026-01-02', contracts: 1, price: 0, fee: 0, fxRate: 1, trade: 'n' }] })], positionOpeningDate: '2025-12-01' }) }); assert.equal(own.at(0, 'op_p').feeRate, 0.001);
});
test('开始记账以前的买卖列进没算进来的；合约的仓位看那天以前最近一笔；还没满期限的不进分组', () => {
  const own = desk({ raw: purse({ holdings: [{ localId: 1, symbol: HK, quantity: 100, bucket: 'core' }], trades: [rawTrade('e', '2025-12-01', 'buy', 100, 100), rawTrade('b', '2026-01-02', 'buy', 100, 150, { bucket: 'income' }), rawTrade('c', '2026-01-20', 'buy', 100, 150)], options: [rawPut()] }) }); assert.equal(own.at(0, 'e').missing, 'early'); assert.equal(own.at(0, 'op_p').bucket, 'income');
  const list = own.review().samples(3); assert.ok(list.some((item) => item.state === 'pending')); assert.deepEqual(groupsOf(list.filter((item) => item.id !== 'e'), 'bucket'), []);
});
test('当天又改过模型、补录的分不清是哪一版；期限以后才拆股的照比', () => {
  const own = desk({ day: '2026-01-02' }); own.run({ kind: 'model', values: { date: '2026-01-02', stockMax: '20' } }, 'm'); own.now.day = D; own.run({ kind: 'model', values: { date: D, stockMax: '30' } }, 'n'); own.now.day = DAY; own.run(buy(), 'a'); assert.equal(own.at(0, 'tr_a').model, 'unclear');
  own.now.prices = { [HK]: { ...PRICES[HK], '2026-02-05': 140, '2026-02-06': 35 } }; assert.equal(own.at(0, 'tr_a').state, 'ok');
});
test('隐藏金额时，几个里几个更好也不说', () => {
  const own = desk(); own.run(buy(), 'a'); own.run(buy(), 'b'); const ui = { horizon: 1 }; assert.match(own.page('long', { ui }), /2 个里 2 个赚了/); assert.doesNotMatch(own.page('long', { ui, hidden: true }), /个里/);
});

/* ── 首轮整改：J6-01 同时开着的几张 Call 各占各的股票，一笔卖出只算一次 ── */
/* 1 月 2 日 400 股，1 月 5 日 150 元开两张各 200 股的 Call，各收 600；2 月 4 日 140 */
const twin = (ends = ['expire', 'expire'], more = [{}, {}]) => { const own = desk(); own.run(buy({ date: '2026-01-02', shares: '400' }), 's'); ['c', 'd'].forEach((id, index) => own.run(call({ strike: String(155 + index * 5), ...more[index] }), id)); ends.forEach((kind, index) => kind && own.run(end(kind, `op_${'cd'[index]}`), `x${index}`)); return own; };
const callsOf = (own, index = 0) => own.review().samples(index).filter((item) => item.kind === 'call');
test('J6-01 两张备兑、部分卖出：合计等于这 400 股实际的变动，和一笔两张的一样', () => {
  [0, 100, 200, 300, 400].forEach((sold) => {
    const [two, one] = [twin(), desk()]; one.run(buy({ date: '2026-01-02', shares: '400' }), 's'); one.run(call({ contracts: '2' }), 'c'); one.run(end('expire', 'op_c', { contracts: '2' }), 'x');
    [two, one].forEach((own) => { if (sold) own.run(sell({ date: '2026-02-02', shares: String(sold), price: '180' }), 'z'); const { capitalCny, gainCny, otherCny } = totalOf(callsOf(own)); assert.deepEqual([capitalCny, gainCny, otherCny], [60000, 1200 + sold * 30 - (400 - sold) * 10, -4000], `卖 ${sold} 股`); });
  });
  // 5,200 ÷ 60,000 = 8.7%。早开的那张先轮到：600 + 6,000 与 600 − 2,000
  const own = twin(); own.run(sell({ date: '2026-02-02', price: '180' }), 'z'); assert.deepEqual(['op_c', 'op_d'].map((id) => own.at(0, id).actual.gainCny), [6600, -1400]);
  assert.match(own.page('longKind', { params: { kind: 'call', horizon: '0' } }), /可比 2 \/ 2 实际 \+8\.7% 假设 · 一直持股 −6\.7%/); assert.match(own.sheet('longSample', '0~options~op_c'), /权利金 \+¥600 股票涨跌 \+¥6,000/);
});
test('J6-01 一张交了股、另一张作废：交的是自己那批，另外卖的落在另一批上', () => {
  // c：600 + 200 × 5；d：600 + 100 × 30 − 100 × 10
  const own = twin(['assign', 'expire']); own.run(sell({ date: '2026-02-02', shares: '100', price: '180' }), 'z'); assert.deepEqual(['op_c', 'op_d'].map((id) => own.at(0, id).actual.gainCny), [1600, 2600]);
  const late = twin(['expire', 'assign']); late.run(sell({ date: '2026-01-30', shares: '100', price: '180' }), 'z'); assert.deepEqual(['op_c', 'op_d'].map((id) => late.at(0, id).actual.gainCny), [2600, 2600], '同一天交股和卖出，600 + 200 × 10');
  assert.deepEqual(['op_c', 'op_d'].map((id) => twin(['expire', 'assign']).at(0, id).actual.gainCny), [-1400, 2600], '交的是后开的那张自己的');
});
test('J6-01 后来加仓的先算卖出；加的不够，才轮到备兑过的', () => {
  const own = twin(); own.run(buy({ date: '2026-01-12', shares: '100' }), 'n'); own.run(sell({ date: '2026-02-02', shares: '100', price: '180' }), 'z'); assert.equal(totalOf(callsOf(own)).gainCny, -2800);
  own.run(sell({ date: '2026-02-03', shares: '100', price: '180' }), 'y'); assert.equal(totalOf(callsOf(own)).gainCny, 1200);
  const after = twin(); after.run(sell({ date: '2026-02-02', shares: '100', price: '180' }), 'z'); after.run(buy({ date: '2026-02-03', shares: '100', price: '150' }), 'n'); assert.equal(totalOf(callsOf(after)).gainCny, 1200, '卖掉以后再买的，不补回去');
  const fresh = twin(); fresh.run(buy({ date: '2026-02-02', shares: '100' }), 'n'); fresh.run(sell({ date: '2026-02-03', shares: '100', price: '180' }), 'z'); assert.equal(totalOf(callsOf(fresh)).gainCny, -2800, '了结以后才买的，也比备兑过的先卖');
});
test('J6-01 还开着的最后才轮到；了结过的先算', () => {
  const own = twin(['', 'expire'], [{ expiry: '2026-03-30' }, {}]); own.run({ kind: 'quote', option: 'op_c', values: { date: '2026-02-02', price: '1' } }, 'q'); own.run(sell({ date: '2026-02-02', price: '180' }), 'z');
  // c 还开着：600 − 200 − 2,000；d：600 + 6,000
  assert.deepEqual(['op_c', 'op_d'].map((id) => own.at(0, id).actual.gainCny), [-1600, 6600]);
});
test('J6-01 同一批股票先后备兑两次，后来的卖出两张都看得到；了结几张就腾出几张', () => {
  const own = desk({ prices: { [HK]: { ...PRICES[HK], '2026-02-02': 145, '2026-03-04': 140 } } }); own.run(buy({ date: '2026-01-02' }), 's'); own.run(call(), 'c'); own.run(end('expire', 'op_c'), 'x'); own.run(call({ date: '2026-02-02', expiry: '2026-02-27' }), 'd'); own.run(end('expire', 'op_d', { date: '2026-02-27' }), 'y'); own.run(sell({ date: '2026-02-03', shares: '100', price: '180' }), 'z');
  // c：600 + 3,000 − 1,000；d 从 145 算起：600 + 3,500 − 500
  assert.deepEqual([own.at(0, 'op_c').actual.gainCny, own.at(0, 'op_d').actual.gainCny], [2600, 3600]);
  const part = desk({ prices: { [HK]: { ...PRICES[HK], '2026-01-12': 150, '2026-02-11': 140 } } }); part.run(buy({ date: '2026-01-02', shares: '400' }), 's'); part.run(call({ contracts: '2' }), 'c'); part.run(end('close', 'op_c', { date: '2026-01-12', price: '1' }), 'x'); part.run(call({ date: '2026-01-12' }), 'd'); assert.equal(part.at(0, 'op_d').missing, 'unsettled', '腾出 200 股，算备兑，只是还没记结果');
  part.run(call({ date: '2026-01-13' }), 'e'); assert.equal(part.at(0, 'op_e').missing, 'naked');
  part.run(end('expire', 'op_c'), 'y'); part.run(end('expire', 'op_d'), 'w'); part.run(sell({ date: '2026-02-02', shares: '100', price: '180' }), 'z');
  // c：1,200 − 200 + 100 × 30 − 300 × 10；d 那 200 股没有卖：600 − 2,000
  assert.deepEqual(['op_c', 'op_d'].map((id) => part.at(0, id).actual.gainCny), [1000, -1400]);
});
test('J6-01 同一天开的几张按登记先后轮到，和账本里存放的顺序无关', () => {
  const lot = (id, hour) => rawPut({ id, right: 'call', strike: 155, price: 3, createdAt: `${D}T0${hour}:00:00Z`, events: [{ id: `oe_${id}`, kind: 'expire', date: '2026-01-30', contracts: 1, price: 0, fee: 0, fxRate: 1 }] }); const both = [lot('op_z', 1), lot('op_a', 2)];
  [both, [...both].reverse()].forEach((options) => { const own = desk({ raw: purse({ options, trades: [rawTrade('b', '2026-01-02', 'buy', 400, 150), rawTrade('s', '2026-02-02', 'sell', 200, 180)] }) }); assert.deepEqual(['op_z', 'op_a'].map((id) => own.at(0, id).actual.gainCny), [6600, -1400]); });
});

/* ── 首轮整改：J6-02 到账以前只用公布的数 ── */
const PAID_ON = '2026-03-02';
const owing = ({ net = 300, entry = {}, feed = [payout('2026-01-20', 2)], more = {}, rates = {} } = {}) => desk({ rates: { HKD: { ...DAILY.HKD, [PAID_ON]: net / 400, '2026-04-03': 1, ...rates } }, dividends: feed, raw: purse({ trades: [rawTrade('b', D, 'buy', 200, 150)], dividendLedger: [paid('2026-01-20', net, { fxRate: net / 400, payDate: PAID_ON, receivedDate: PAID_ON, updatedAt: `${PAID_ON}T04:00:00Z`, ...entry })], ...more }) });
const dividendAt = (own, index, id = 'b', side = 'actual') => { const item = own.at(index, id); return item.missing || linesOf(item[side]).dividend; };
test('J6-02 到账以前按公布的估，到账以后用实收，不重复；改了后来的到账数，早先的期限不变', () => {
  [400, 350, 300].forEach((net) => { const own = owing({ net }); assert.deepEqual([dividendAt(own, 0), dividendAt(own, 1), dividendAt(own, 2)], [400, net, net]); });
  const own = owing(); assert.match(own.sheet('longSample', '0~trades~b'), /按公布的金额、税率和除权日的汇率估算/); assert.doesNotMatch(own.sheet('longSample', '1~trades~b'), /估算/);
  assert.equal(dividendAt(owing({ entry: { receivedDate: '2026-02-04' } }), 0), 300, '期限当天到账的算到了'); assert.equal(dividendAt(owing({ feed: [] }), 0), 400, '行情里没有了，用账上记的每股');
});
test('J6-02 假设的一栏同样只看那天以前', () => {
  const own = owing({ more: { options: [rawPut()] } }); const [early, later] = [0, 1].map((index) => own.at(index, 'op_p'));
  // 193 股：× 2 与 × 1.5
  assert.deepEqual([linesOf(early.other).dividend, linesOf(later.other).dividend], [386, 289.5]); assert.deepEqual([early.guessed, later.guessed], [true, false]);
});
test('J6-02 后来才知道实扣多少税的，不拿去估早先的', () => {
  const tax = (receivedDate) => paid('2026-01-08', 320, { amountPerShare: 2, payDate: receivedDate, receivedDate, receipt: { currency: 'HKD', gross: 400, tax: 80, net: 320, fxRate: 1, fxFrom: 'entered', taxFrom: 'entered', estimated: false } });
  const make = (day) => owing({ feed: [payout('2026-01-08', 2), payout('2026-01-20', 2)], more: { dividendLedger: [tax(day), paid('2026-01-20', 300, { fxRate: 0.75, payDate: PAID_ON, receivedDate: PAID_ON })] } });
  assert.equal(dividendAt(make('2026-01-16'), 0), 640, '320 实收，第二次照 20% 估 320'); assert.equal(dividendAt(make('2026-02-20'), 0), 800, '两次都没到账，那时不知道要扣税');
});
test('J6-02 估不出来的写明原因，不拿后来的实收倒推', () => {
  assert.equal(dividendAt(owing({ entry: { manualEntry: true, eventSource: 'manual', amountPerShare: 1.5, sourceId: `${HK}|2026-01-20|1.5|HKD` }, feed: [] }), 0), 'payout'); assert.match(owing({ entry: { manualEntry: true, eventSource: 'manual' }, feed: [] }).sheet('longSample', '0~trades~b'), /那时还没到账，也没有公布的金额可以估/);
  const dark = owing(); dark.now.rates = { HKD: { [PAID_ON]: 0.75, '2026-04-03': 1 } }; assert.equal(dark.at(0, 'b').missing, 'rate');
});
test('J6-02 补录的和公布的是同一次，前后都只算一次', () => {
  const key = `${HK}|2026-01-20|2|HKD`; const own = owing({ entry: { manualEntry: true, eventSource: 'manual', taxRate: 0.2, amountPerShare: 1.5, exDate: '2026-01-23', exDateFrom: 'estimated', sourceId: `${HK}|2026-01-23|1.5|HKD`, sameAs: [key] } }); assert.deepEqual([dividendAt(own, 0), dividendAt(own, 1)], [400, 300]);
});
test('J6-02 手填过待收金额的，填了以后才用；同一天派两种的各认各的', () => {
  const typed = (day) => owing({ entry: { receivedDate: '', receiptStatus: 'due', confidence: 'manual', confirmed: false, updatedAt: `${day}T04:00:00Z` } }); assert.deepEqual([dividendAt(typed('2026-02-04'), 0), dividendAt(typed('2026-02-05'), 0), dividendAt(typed('2026-02-05'), 1)], [300, 400, 300]);
  const both = owing({ feed: [payout('2026-01-20', 2), payout('2026-01-20', 1)], more: { dividendLedger: [paid('2026-01-20', 390, { receivedDate: '2026-01-28' }), paid('2026-01-20', 150, { id: 'dv_x', amountPerShare: 1, sourceId: `${HK}|2026-01-20|1|HKD`, payDate: PAID_ON, receivedDate: PAID_ON })] } });
  assert.deepEqual([dividendAt(both, 0), dividendAt(both, 1)], [590, 540], '390 + 估 200；390 + 150');
});
test('J6-01 只了结一部分的，剩下的仍占着；持股只够一张的，第二张不算备兑', () => {
  const own = desk(); own.run(buy({ date: '2026-01-02', shares: '600' }), 's'); own.run(call({ contracts: '2', expiry: '2026-03-30' }), 'c'); own.run(call(), 'e'); own.run(end('close', 'op_c', { date: '2026-01-12', price: '1' }), 'x'); own.run(end('expire', 'op_e', { date: '2026-01-30' }), 'y'); own.run({ kind: 'quote', option: 'op_c', values: { date: '2026-02-02', price: '1' } }, 'q'); own.run(sell({ date: '2026-02-02', shares: '400', price: '180' }), 'z');
  // 先是 c 平掉的 200 股，再是 e 的 200 股。c：1,200 − 200 − 200 + 6,000 − 2,000
  assert.deepEqual(['op_c', 'op_e'].map((id) => own.at(0, id).actual.gainCny), [4800, 6600]);
  const few = desk(); few.run(buy({ date: '2026-01-02' }), 's'); few.run(call(), 'c'); few.run(call({ strike: '160' }), 'd'); few.run(end('expire', 'op_c'), 'x'); few.run(end('expire', 'op_d'), 'y'); assert.deepEqual([few.at(0, 'op_c').state, few.at(0, 'op_d').missing], ['ok', 'naked']);
});
test('J6-01 备兑的股票先卖了一半，买回来再交股：交光以后不能再拿来备兑', () => {
  const own = desk({ prices: { [HK]: { ...PRICES[HK], '2026-02-02': 140 } } }); own.run(buy({ date: '2026-01-02' }), 's'); own.run(call(), 'c'); own.run(sell({ date: '2026-01-12', shares: '100', price: '180' }), 'z'); own.run(buy({ date: '2026-01-20', shares: '100' }), 'n'); own.run(end('assign', 'op_c'), 'x'); own.run(call({ date: '2026-02-02', expiry: '2026-02-27', multiplier: '100' }), 'e');
  // 600 + 100 × 30 + 100 × 5
  assert.equal(own.at(0, 'op_c').actual.gainCny, 4100); assert.equal(own.at(0, 'op_e').missing, 'naked');
});
test('J6-01 当天开、当天平掉的，股票当天就能给下一张用', () => {
  const own = desk(); own.run(buy({ date: '2026-01-02', shares: '400' }), 's'); own.run(call(), 'e'); own.run(call({ strike: '156' }), 'c'); own.run(end('close', 'op_c', { date: D, price: '2' }), 'x'); own.run(call({ strike: '160' }), 'd'); own.run(end('expire', 'op_e'), 'y'); own.run(end('expire', 'op_d'), 'w'); own.run(sell({ date: '2026-02-02', price: '180' }), 'z');
  assert.equal(own.at(0, 'op_e').actual.gainCny + own.at(0, 'op_d').actual.gainCny, 5200, '两张各占各的，合起来是 400 股');
});
test('J6-02 估的时候用除权日的汇率和除权时记下的税，不用现在的', () => {
  const waiting = { receivedDate: '', receiptStatus: 'due', confidence: 'estimated', confirmed: false, netCny: 400, updatedAt: '2026-01-20T04:00:00Z' }; assert.equal(dividendAt(owing({ entry: waiting, rates: { '2026-01-20': 0.9 } }), 0), 360, '200 × 2 × 0.9');
  assert.deepEqual([undefined, []].map((feed) => dividendAt(owing({ entry: { taxRate: 0.1 }, ...(feed ? { feed } : {}) }), 0)), [360, 360]);
});
test('J6-02 同一家隔几天派两次一样多的，各归各；公告改过数的、同一天对不上数的，都只算一次', () => {
  const twice = owing({ feed: [payout('2026-01-12', 2), payout('2026-01-20', 2)], more: { trades: [rawTrade('b', D, 'buy', 200, 150), rawTrade('n', '2026-01-14', 'buy', 200, 150)], dividendLedger: [paid('2026-01-12', 300, { fxRate: 0.75, payDate: PAID_ON, receivedDate: PAID_ON }), paid('2026-01-20', 760, { shares: 400, receivedDate: '2026-01-28' })] } });
  assert.deepEqual([dividendAt(twice, 0), dividendAt(twice, 0, 'n')], [780, 380], '估 400 加实收 380；后买的只有第二次');
  const revised = owing({ feed: [{ ...payout('2026-01-21', 2.01), payDate: PAID_ON }] }); assert.deepEqual([dividendAt(revised, 0), dividendAt(revised, 1)], [402, 300]);
  const odd = owing({ entry: { amountPerShare: 1.4, sourceId: `${HK}|2026-01-20|1.4|HKD` } }); assert.deepEqual([dividendAt(odd, 0), dividendAt(odd, 1)], [400, 300]);
});
test('J6-02 去年同一天另派的一种还没确认，照公布的估，不当成已经算过', () => {
  const own = owing({ feed: [payout('2026-01-20', 2), payout('2026-01-20', 1)], entry: { receivedDate: '2026-01-28' } }); own.now.day = '2027-01-06'; assert.equal(dividendAt(own, 0), 500, '实收 300，另一种 200');
});
test('J6-02 一次看完各个期限，互不影响；备兑和卖出也写明是估的', () => {
  const own = owing({ more: { trades: [rawTrade('b', '2026-01-02', 'buy', 400, 150), rawTrade('s', D, 'sell', 200, 150)], options: [rawPut({ right: 'call', strike: 155, price: 3 })] } }); const review = own.review(); const found = [0, 1].map((index) => Object.fromEntries(review.samples(index).map((item) => [item.id, item])));
  assert.deepEqual(found.map((all) => [linesOf(all.op_p.actual).dividend, linesOf(all.op_p.other).dividend, linesOf(all.s.other).dividend]), [[400, 400, 400], [300, 300, 300]]); assert.deepEqual(found.map((all) => [all.op_p.guessed, all.s.guessed]), [[true, true], [false, false]]);
});

/* ── 首轮整改：J6-03 后来才卖超的，不影响早就到期的 ── */
test('J6-03 卖超只影响那天以后的期限', () => {
  const over = (day) => desk({ raw: purse({ trades: [rawTrade('b', D, 'buy', 200, 150), rawTrade('s', day, 'sell', 300, 160)] }) }); const states = (day) => [0, 1, 2].map((index) => { const item = over(day).at(index, 'b'); return item.missing || item.actual.gainCny; });
  assert.deepEqual(states('2026-01-26'), ['oversold', 'oversold', 'oversold']); assert.deepEqual(states('2026-02-04'), ['oversold', 'oversold', 'oversold']); assert.deepEqual(states('2026-02-05'), [-2000, 'oversold', 'oversold']); assert.deepEqual(states('2026-07-01'), [-2000, 2000, 'oversold']); const again = desk({ raw: purse({ trades: [rawTrade('b', D, 'buy', 200, 150), rawTrade('s', '2026-01-26', 'sell', 300, 160), rawTrade('u', '2026-07-01', 'sell', 50, 160)] }) }); assert.equal(again.at(0, 'b').missing, 'oversold', '看最早的那次');
  const own = over('2026-07-01'); assert.match(own.page('long', { ui: { horizon: 0 } }), /买入 可比 1 \/ 1/); assert.match(own.page('longKind', { params: { kind: 'buy', horizon: '2' } }), /没有算进来 1 个 .*卖出超过了当时持股/); assert.equal(own.at(0, 's').missing, 'oversold', '卖超的那一笔自己一直不能比');
});

/* ── 二轮整改：J6-02 后来改的税率，不回头改早先的期限 ── */
/* 200 股，1 月 20 日除权每股 2，3 月 2 日到账 360；卖 Put 假设买 193 股。税率 10%：估 360 和 193 × 2 × 0.9 = 347.4 */
const taxed = ({ rate = '10', set = {}, entry = {}, holding = true, ...more } = {}) => owing({ net: 360, rates: { [PAID_ON]: 1 }, entry: { fxRate: 1, taxRate: 0.1, ...entry }, more: { holdings: holding ? [{ localId: 1, symbol: HK, quantity: 0, bucket: 'core', taxRateOverride: rate, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...set }] : [], options: [rawPut()], ...more } });
/* 没有收过这一笔，只在假设里持有 */
const never = (more = {}) => taxed({ dividendLedger: [], trades: [], ...more });
const setTax = (own, taxRate, on, op) => own.run({ kind: 'holding', id: HK, values: { taxRate } }, op, on);
const both = (own, index = 0) => [dividendAt(own, index), dividendAt(own, index, 'op_p', 'other')];
const aside = (own, index = 0) => dividendAt(own, index, 'op_p', 'other');
const shotOn = (date, taxRate) => ({ date, rates: { CNY: 1, USD: 7, HKD: 1 }, netCny: 1000, totalMarketValueCny: 1000, liabilityCny: 0, holdings: [{ symbol: HK, shares: 200, bucket: 'core', ...(taxRate === undefined ? {} : { taxRate }) }] });
test('J6-02 期限以后改税率、清空、撤销、连改几次，早先的期限都不变', () => {
  const own = taxed(); const steady = (words) => assert.deepEqual([both(own), both(own, 1)], [[360, 347.4], [360, 347.4]], words); steady('没改过');
  setTax(own, '20', '2026-06-01', 'a'); steady('改成 20%'); setTax(own, '', '2026-06-02', 'b'); steady('清空'); setTax(own, '15', '2026-06-03', 'c'); steady('再填 15%');
  own.run({ kind: 'undo', id: 'rv_c' }, 'd', '2026-06-04'); steady('撤销'); own.run({ kind: 'undo', id: 'rv_d' }, 'e', '2026-06-05'); steady('恢复');
  const alone = never(); setTax(alone, '20', '2026-06-01', 'a'); setTax(alone, '', '2026-06-02', 'b'); assert.deepEqual([0, 1, 2].map((index) => aside(alone, index)), [347.4, 347.4, 386], '180 天到 7 月 4 日，那时已经清空');
});
test('J6-02 期限当天改的算那天的，第二天改的不算；中间改过几次的，各期限用各自的', () => {
  const changed = (on) => { const own = never(); setTax(own, '20', on, 'a'); return aside(own); }; assert.deepEqual(['2026-02-04', '2026-02-05'].map(changed), [308.8, 347.4], '193 × 2 × 0.8');
  const own = never(); setTax(own, '20', '2026-03-10', 'a'); setTax(own, '30', '2026-05-10', 'b'); setTax(own, '40', '2026-07-10', 'c'); assert.deepEqual([2, 0, 1].map((index) => aside(own, index)), [270.2, 347.4, 308.8]);
  own.book.revisions.reverse(); assert.deepEqual([0, 1, 2].map((index) => aside(own, index)), [347.4, 308.8, 270.2], '按时间认，不看存放的先后');
});
test('J6-02 那时没填税率的，后来填上也不回头扣；页面写明用的是哪个', () => {
  const own = never({ rate: '' }); assert.equal(aside(own), 386); setTax(own, '20', '2026-06-01', 'a'); assert.deepEqual([0, 2].map((index) => aside(own, index)), [386, 308.8]);
  assert.match(own.sheet('longSample', '0~options~op_p'), /那天为止账上没有要扣的税，按不扣税算/); assert.match(own.sheet('longSample', '2~options~op_p'), /税率用到那天为止账上的 20%。/); assert.doesNotMatch(taxed().sheet('longSample', '1~trades~b'), /税率用/);
});
test('J6-02 改归仓不影响税率；记买卖时才建的持仓，建以前没有税率', () => {
  const own = never(); own.run({ kind: 'holding', id: HK, values: { bucket: 'income' } }, 'a', '2026-01-20'); setTax(own, '20', '2026-06-01', 'b'); assert.equal(aside(own), 347.4);
  const late = never({ holding: false }); late.run(buy({ date: '2026-04-10' }), 'a', '2026-04-10'); setTax(late, '20', '2026-04-11', 'b'); assert.deepEqual([0, 1, 2].map((index) => aside(late, index)), [386, 386, 308.8]);
  // 卖光撤掉的持仓，撤掉以前填的税率还算数
  const gone = never({ holding: false }); gone.run(buy({ date: '2026-01-02' }), 'a', '2026-01-02'); setTax(gone, '10', '2026-01-03', 'b'); gone.run({ kind: 'remove', family: 'trades', id: 'tr_a' }, 'c', '2026-01-04'); assert.equal(gone.book.holdings.length, 0); assert.deepEqual([0, 2].map((index) => aside(gone, index)), [347.4, 347.4]);
});
test('J6-02 旧版里改的没有留下修订：先看那时的快照和除权时记下的，都没有才用后来的并写明', () => {
  const set = { taxRateOverride: '20', updatedAt: '2026-06-01T04:00:00Z' }; const plain = never({ set }); assert.equal(aside(plain), 308.8); assert.match(plain.sheet('longSample', '0~options~op_p'), /那时的税率没有记下，用的是后来最早留下的 20%。/); setTax(plain, '30', '2026-06-10', 'a'); assert.equal(aside(plain), 308.8, '以后再改也不变');
  assert.doesNotMatch(plain.sheet('longSample', '2~options~op_p'), /没有记下/);
  assert.deepEqual([[shotOn('2026-01-10', 0.1)], [shotOn('2026-01-10', 0.3), shotOn('2026-02-04', 0.1), shotOn('2026-02-05', 0.2)], [shotOn('2026-01-10', 0)], [shotOn('2026-01-10')], [shotOn('2026-01-10', 0.2)]].map((dailySnapshots) => aside(never({ set, dailySnapshots }))), [347.4, 347.4, 386, 308.8, 308.8], '最近的一张；零是没扣；没写税率的不算');
  assert.doesNotMatch(never({ set, dailySnapshots: [shotOn('2026-01-10', 0.1)] }).sheet('longSample', '0~options~op_p'), /没有记下/);
  const noted = taxed({ set }); assert.deepEqual(both(noted), [360, 347.4], '除权时记下 10%'); assert.doesNotMatch(noted.sheet('longSample', '0~trades~b'), /没有记下/);
  assert.deepEqual(both(taxed({ set, entry: { createdAt: '2026-05-01T04:00:00Z' } })), [320, 308.8], '期限以后才补进来的不算那时记下的');
});
test('J6-02 修订和快照都有时，用离期限近的那个', () => {
  const make = (date, rate) => { const own = never({ dailySnapshots: [shotOn(date, rate)] }); setTax(own, '30', '2026-01-15', 'a'); own.book.holdings[0].taxRateOverride = '20'; own.book.holdings[0].updatedAt = '2026-06-01T04:00:00Z'; own.book.dailySnapshots = [shotOn(date, rate)]; return aside(own); };
  assert.deepEqual([make('2026-01-10', 0.1), make('2026-01-15', 0.1), make('2026-01-20', 0.1)], [270.2, 270.2, 347.4]);
});
test('J6-02 没填税率、参考以前实扣的，那天以后填的税率也不影响；待收的按账上原文，不按现在重算的', () => {
  const before = paid('2026-01-08', 320, { payDate: '2026-01-16', receivedDate: '2026-01-16', receipt: { currency: 'HKD', gross: 400, tax: 80, net: 320, fxRate: 1, fxFrom: 'entered', taxFrom: 'entered', estimated: false } });
  const own = never({ rate: '', dividendLedger: [before] }); assert.equal(aside(own), 617.6, '实收每股 1.6，第二次照 20% 估，各 308.8'); setTax(own, '10', '2026-06-01', 'a'); assert.equal(aside(own), 617.6);
  const waiting = { receivedDate: '', receiptStatus: 'due', confidence: 'estimated', confirmed: false, taxRate: 0.1 }; const open = taxed({ rate: '', entry: waiting }); assert.deepEqual(both(open), [360, 347.4]); setTax(open, '20', '2026-06-01', 'a'); assert.deepEqual([both(open), both(open, 2)], [[360, 347.4], [320, 308.8]]);
  // 账上还没存、打开时才补出来的一条，税率是现在的设置，不拿来当那时的
  const fresh = taxed({ rate: '', dividendLedger: [] }); setTax(fresh, '20', '2026-06-01', 'a'); fresh.book.dividendLedger = []; assert.deepEqual(both(fresh), [400, 386]);
});
test('J6-02 只改长期复盘：现在的持仓、待收和现金照旧用现在的税率', () => {
  const own = taxed({ entry: { receivedDate: '', receiptStatus: 'due', confidence: 'estimated', confirmed: false } }); const waiting = () => own.view().dividends.items.find((item) => item.symbol === HK).netCny; assert.equal(waiting(), 360); const cash = own.view().totals.cashCny;
  setTax(own, '20', DAY, 'a'); assert.equal(waiting(), 320); assert.equal(own.view().totals.cashCny, cash); assert.equal(dividendAt(own, 0), 360);
});
test('J6-02 别的证券、别的记录的改动不算；买卖时顺带改归仓的，不当成税率说不清', () => {
  const own = never(); own.book.holdings.push({ localId: 2, symbol: US, quantity: 0, bucket: 'core', taxRateOverride: '30', updatedAt: '2026-01-01T00:00:00Z' }); own.run({ kind: 'holding', id: US, values: { taxRate: '40' } }, 'u', '2026-05-01'); assert.equal(aside(own), 347.4);
  own.run(buy({ date: '2026-05-02' }), 'x', '2026-05-02'); own.run({ ...buy({ date: '2026-05-04', bucket: 'income' }), moveBucket: true }, 'y', '2026-05-04'); assert.equal(own.book.holdings.find((item) => item.symbol === HK).bucket, 'income'); assert.equal(aside(own), 347.4); assert.doesNotMatch(own.sheet('longSample', '0~options~op_p'), /没有记下/);
  own.book.revisions.unshift({ id: 'rv_other', at: '2026-04-01T04:00:00Z', family: 'decisions', recordId: HK, before: null, after: { taxRateOverride: '50' } }); assert.equal(aside(own), 347.4);
});
test('J6-02 旧格式和边上的日子：税率写在旧字段里、没有修改时间、正好在期限当天改或记下', () => {
  const words = (own) => own.sheet('longSample', '0~options~op_p'); const old = never({ set: { taxRateOverride: undefined, taxRate: 10, updatedAt: undefined } }); assert.equal(aside(old), 347.4); assert.doesNotMatch(words(old), /没有记下/);
  assert.doesNotMatch(words(never({ set: { updatedAt: '2026-02-04T04:00:00Z' } })), /没有记下/); assert.match(words(never({ set: { updatedAt: '2026-02-05T04:00:00Z' } })), /没有记下/);
  const set = { taxRateOverride: '20', updatedAt: '2026-06-01T04:00:00Z' }; assert.deepEqual(both(taxed({ set, entry: { createdAt: '2026-02-04T04:00:00Z' } })), [360, 347.4]);
  const own = never(); setTax(own, '30', '2026-02-04', 'a'); Object.assign(own.book.holdings[0], set); assert.equal(aside(own), 270.2, '当天的修订算数');
  assert.equal(aside(never({ set, dailySnapshots: [shotOn('2026-02-04', 0.1), shotOn('2026-01-10', 0.3)] })), 347.4, '快照不看存放的先后');
});
test('J6-02 快照上的零：持仓上填的就是零的不扣；那时没填的，参考以前实扣的', () => {
  const before = paid('2026-01-08', 320, { payDate: '2026-01-16', receivedDate: '2026-01-16', receipt: { currency: 'HKD', gross: 400, tax: 80, net: 320, fxRate: 1, fxFrom: 'entered', taxFrom: 'entered', estimated: false } });
  const make = (taxRateOverride) => aside(never({ dividendLedger: [before], dailySnapshots: [shotOn('2026-01-10', 0)], set: { taxRateOverride, updatedAt: '2026-06-01T04:00:00Z' } })); assert.deepEqual(['0', '10'].map(make), [694.8, 617.6], '308.8 加 386；308.8 加 308.8');
});
test('J6-02 几次派息税率不同的，页面都写上，不重复', () => {
  const days = [['2026-01-08', 0.1], ['2026-01-12', 0.1], ['2026-01-20', 0.2]]; const own = taxed({ rate: '', dividendLedger: days.map(([day, taxRate]) => paid(day, 400, { taxRate, payDate: PAID_ON, receivedDate: PAID_ON })) });
  own.now.dividends = days.map(([day]) => payout(day, 2)); assert.equal(dividendAt(own, 0), 1040, '360 + 360 + 320'); assert.match(own.sheet('longSample', '0~trades~b'), /税率用到那天为止账上的 10%、20%。/);
});

/* ── 三轮整改：J6-02 旧账里那时没有记下税率的，先看那时已知的实扣，再看后来最早的一份 ── */
/* 只在假设里持有 193 股，每股 2：不扣 386，10% 是 347.4，15% 是 328.1，20% 是 308.8，30% 是 270.2 */
const NEW_SET = { taxRateOverride: '20', updatedAt: '2026-06-01T04:00:00Z' };
const aboutTax = (own, id = '0~options~op_p') => own.sheet('longSample', id).match(/(税率(有的)?用到|那时的税率|那天为止账上没有要扣)[^⟂]*?(?= 当时)/)?.[0];
/* 更早的一次派息，1 月 16 日到账，税前 400 实扣 40 */
const withheld = (tax = 40, more = {}, receipt = {}) => paid('2026-01-02', 400 - tax, { grossCny: 400, payDate: '2026-01-16', receivedDate: '2026-01-16', receipt: { currency: 'HKD', gross: 400, tax, net: 400 - tax, fxRate: 1, fxFrom: 'entered', taxFrom: 'entered', estimated: false, ...receipt }, ...more });
test('J6-02 后来的快照和设置按日期比，用最早的那份，不看存放的先后', () => {
  const [first, second] = [shotOn('2026-02-05', 0.1), shotOn('2026-04-06', 0.15)]; const words = '那时的税率没有记下，用的是后来最早留下的 10%。出自 2 月 5 日的每日快照。';
  [[first, second], [second, first]].forEach((dailySnapshots) => { const own = never({ set: NEW_SET, dailySnapshots }); assert.equal(aside(own), 347.4); assert.equal(aboutTax(own), words); });
  assert.equal(aside(never({ set: { ...NEW_SET, taxRateOverride: '30', updatedAt: '2026-08-18T04:00:00Z' }, dailySnapshots: [first, second] })), 347.4, '后来的设置再晚再改也一样');
  // 90 天到 4 月 5 日，那时 2 月 5 日的快照已经是当时的记录
  const own = never({ set: NEW_SET, dailySnapshots: [first, second] }); assert.equal(aside(own, 1), 347.4); assert.equal(aboutTax(own, '1~options~op_p'), '税率用到那天为止账上的 10%。');
});
test('J6-02 设置比后来的快照早的用设置；同一天而数不同的，快照记的是改之前', () => {
  const make = (updatedAt, date) => { const own = never({ set: { taxRateOverride: '20', updatedAt }, dailySnapshots: [shotOn(date, 0.1)] }); return [aside(own), aboutTax(own).split('出自 ')[1]]; };
  assert.deepEqual(make('2026-02-10T04:00:00Z', '2026-02-11'), [308.8, '2 月 10 日的持仓设置。']); assert.deepEqual(make('2026-02-10T04:00:00Z', '2026-02-10'), [347.4, '2 月 10 日的每日快照。']); assert.deepEqual(make('2026-02-10T04:00:00Z', '2026-02-09'), [347.4, '2 月 9 日的每日快照。']);
});
test('J6-02 后来在 V3 里改过的，改的那天起快照记的是改之后，不越过修订留下的原文', () => {
  const make = (date) => { const own = never({ set: { taxRateOverride: '20', updatedAt: '2026-03-01T04:00:00Z' } }); setTax(own, '30', '2026-03-10', 'a'); own.book.dailySnapshots = [shotOn(date, 0.1)]; return aside(own); };
  assert.deepEqual(['2026-02-20', '2026-03-05', '2026-03-10', '2026-03-11'].map(make), [347.4, 308.8, 308.8, 308.8]);
  // 修订留下的原文没有日期：改的当天和以后的快照不算，早于它的才算
  const bare = (date) => { const own = never({ set: { taxRateOverride: '20', updatedAt: undefined } }); setTax(own, '30', '2026-03-10', 'a'); delete own.book.revisions[0].before.updatedAt; own.book.dailySnapshots = [shotOn(date, 0.1)]; return aside(own); };
  assert.deepEqual(['2026-03-09', '2026-03-10', '2026-03-11'].map(bare), [347.4, 308.8, 308.8]);
});
test('J6-02 后来的快照没写税率的跳过，写着零的是没扣', () => {
  const make = (...dailySnapshots) => never({ set: NEW_SET, dailySnapshots }); assert.equal(aside(make(shotOn('2026-02-05'), shotOn('2026-04-06', 0.15))), 328.1); assert.equal(aside(make(shotOn('2026-02-05'))), 308.8);
  const none = make(shotOn('2026-02-05', 0), shotOn('2026-04-06', 0.15)); assert.equal(aside(none), 386); assert.equal(aboutTax(none), '那时的税率没有记下，用的是后来最早留下的 0%。出自 2 月 5 日的每日快照。');
});
test('J6-02 持仓后来删掉了、只剩快照的，也用最早的快照', () => {
  const own = never({ holding: false, dailySnapshots: [shotOn('2026-04-06', 0.15), shotOn('2026-02-05', 0.1)] }); assert.equal(aside(own), 347.4); assert.match(aboutTax(own), /^那时的税率没有记下/); assert.equal(aboutTax(never({ holding: false })), '那天为止账上没有要扣的税，按不扣税算。');
});
test('J6-02 那时已经知道实扣多少的，后来的设置和快照都盖不过；实际和假设用同一个', () => {
  const own = taxed({ set: NEW_SET, dividendLedger: [withheld()], dailySnapshots: [shotOn('2026-02-05', 0.3)] }); assert.deepEqual(both(own), [360, 347.4]); assert.equal(aboutTax(own), '税率用到那天为止账上的 10%。'); assert.equal(aboutTax(own, '0~trades~b'), '税率用到那天为止账上的 10%。');
  // 那时有设置的，还是设置在先
  assert.equal(aside(never({ set: NEW_SET, dividendLedger: [withheld()], dailySnapshots: [shotOn('2026-02-04', 0.3)] })), 270.2);
  assert.equal(aside(never({ set: NEW_SET, dividendLedger: [withheld(0)] })), 386, '实扣零也是知道');
  const turned = never({ dividendLedger: [withheld()] }); setTax(turned, '30', '2026-01-20', 'a'); Object.assign(turned.book.holdings[0], NEW_SET); assert.equal(aside(turned), 270.2, '那时的修订也在实扣之前');
});
test('J6-02 实扣要在期限以前到账、手填过税、除权更早才算', () => {
  const make = (...entry) => aside(never({ set: NEW_SET, dividendLedger: [withheld(...entry)] })); assert.equal(make(40, { receivedDate: '2026-02-04' }), 347.4, '期限当天到账的算'); assert.equal(make(40, { receivedDate: '2026-02-05' }), 308.8); assert.equal(make(40, {}, { taxFrom: 'estimated' }), 308.8);
  assert.equal(aside(never({ set: NEW_SET, dividendLedger: [withheld(40, { symbol: US })] })), 308.8, '别的证券的不算');
});
test('J6-02 实扣和除权时记下的都有，先看实扣；旧派息没写税率的，不当成记下了零', () => {
  assert.deepEqual(both(taxed({ set: NEW_SET, dividendLedger: [withheld(), paid('2026-01-20', 360, { payDate: PAID_ON, receivedDate: PAID_ON, taxRate: 0.3 })] })), [360, 347.4]);
  const make = (taxRate) => both(taxed({ set: NEW_SET, entry: { taxRate } })); assert.deepEqual([undefined, null, ''].map(make), [[320, 308.8], [320, 308.8], [320, 308.8]]); assert.deepEqual(make(0), [400, 386]);
});
test('J6-02 设置没记日期的，说不准是那时的：先看实扣，再看有日期的快照，都没有才用它', () => {
  const set = { taxRateOverride: '20', updatedAt: undefined }; assert.equal(aside(never({ set, dividendLedger: [withheld()] })), 347.4); assert.equal(aside(never({ set, dailySnapshots: [shotOn('2026-02-05', 0.1)] })), 347.4); assert.equal(aside(never({ set })), 308.8);
});
test('J6-02 一个样本里有的知道、有的不知道，页面分开写', () => {
  // 1 月 8 日实扣 10% 已到账；1 月 2 日除权的在它以前，参考不到，用后来的 20%
  const own = never({ set: NEW_SET, options: [rawPut({ date: '2026-01-01' })], dividendLedger: [paid('2026-01-08', 360, { payDate: '2026-01-16', receivedDate: '2026-01-16', receipt: withheld().receipt })] });
  own.now.prices = { [HK]: { '2026-01-01': 150, '2026-01-05': 150, '2026-01-30': 140, '2026-02-04': 140 } }; own.now.rates = { HKD: { ...DAILY.HKD, '2026-01-01': 1, '2026-01-02': 1, '2026-01-08': 1, '2026-01-30': 1 } }; own.now.dividends = [payout('2026-01-02', 2), payout('2026-01-08', 2), payout('2026-01-20', 2)];
  assert.equal(aside(own), 1003.6, '193 × 2 ×（0.8 + 0.9 + 0.9）'); assert.equal(aboutTax(own), '税率有的用到那天为止账上的 10%，其余的那时没有记下，用的是后来最早留下的 20%。出自 6 月 1 日的持仓设置。');
});
test('J6-02 旧账的估算只读：账本、待收、现金和持仓都不变', () => {
  const entry = { receivedDate: '', receiptStatus: 'due', confidence: 'estimated', confirmed: false, createdAt: '2026-05-01T04:00:00Z' }; const own = taxed({ set: NEW_SET, entry, dailySnapshots: [shotOn('2026-02-05', 0.1)] }); const before = JSON.stringify(own.book);
  assert.equal(dividendAt(own, 0), 360); assert.equal(own.view().dividends.items.find((item) => item.symbol === HK).netCny, 320, '日常仍用现在的 20%'); assert.equal(JSON.stringify(own.book), before);
});
