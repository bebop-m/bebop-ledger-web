/* J5：观察卡、定期复盘和 AI 解释的授权。答案都是手算的，写在注释里。全部用合成账本，港元汇率按 1 */
import test from 'node:test';
import assert from 'node:assert/strict';
import './sync-kit.mjs';
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { openLedger, monthGains } = await import('../../src/selectors/read-model.js');
const { plan } = await import('../../src/commands/plan.js');
const { NEAR_DAYS, SWITCHES, lastSpans, observe, pricesSure, ruleOf } = await import('../../src/selectors/observe.js');
const { createWatch } = await import('../../src/commands/watch.js');
const { acceptable, createExplainer, createSampleService, digestOf } = await import('../../src/commands/explain.js');
const { PAGES } = await import('../../src/pages/index.js'); const { SHEETS } = await import('../../src/pages/sheets.js'); const { createFormat } = await import('../../src/ui/format.js');
const { SAMPLES, sampleRaw } = await import('../fixtures/v3/samples.mjs');

const sample = SAMPLES.find((item) => item.id === 'normal');
const HK = '00700.HK'; const US = 'AAPL'; const DAY = '2026-08-18'; const OPEN = '2026-08-03'; // 2026-08-18 是周二
const copy = (value) => JSON.parse(JSON.stringify(value)); const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);
const quote = (symbol, price, day, market, currency) => ({ symbol, name: symbol, price, previousClose: price, dividendPerShareTtm: 0, market, currency, dividends: [], tradedOn: day });
const feed = ({ day, price, fetched = day, lag = '' }) => ({ ok: true, updatedAt: `${fetched}T07:00:00Z`, rates: { CNY: 1, USD: 7, HKD: 1 }, quotes: { ...(price ? { [HK]: { ...quote(HK, price, day, 'HK', 'HKD'), ...(lag ? { priceUpdatedAt: `${lag}T07:00:00Z`, tradedOn: lag } : {}) } } : {}), [US]: quote(US, 100, day, 'US', 'USD') } });
const purse = (more = {}) => ({ type: 'portfolio-snapshot', version: 5, holdings: [], quotes: {}, rates: { CNY: 1, USD: 7, HKD: 1 }, nextId: 1, liabilityCny: 0, currentCashCny: 100000, currentCashAsOfDate: '2026-01-01', positionOpeningDate: '2026-01-01', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], ...more });
/* 偏好存在一个 Map 里，可以当成同一台设备重新打开 */
const shelf = () => { const kept = new Map(); return { kept, writes: 0, get: (key) => (kept.has(key) ? copy(kept.get(key)) : null), set(key, value) { this.writes += 1; kept.set(key, copy(value)); return Promise.resolve(); } }; };
function desk({ raw = purse(), price = 140, day = DAY } = {}) {
  let snapshot = upgradeSnapshot(raw); let turn = 0; const now = { day, price };
  const env = () => { const today = new Date(`${now.day}T12:00:00`); return { market: now.offline ? null : feed(now), today, now: today.getTime() + turn * 1000 }; };
  const ok = (intent, op = `t${turn += 1}`) => { const answer = plan(snapshot, intent, { ...env(), op }); assert.equal(answer.ok, true, JSON.stringify(answer.problem)); snapshot = copy(answer.snapshot); return answer; };
  const view = () => openLedger(JSON.stringify(snapshot), { ...env(), supported: LEDGER_VERSION }).view;
  return { now, ok, view, get book() { return snapshot; } };
}
const rules = (values = {}) => ({ kind: 'model', values: { date: DAY, stockMax: '', ...values } });
const buy = (values = {}) => ({ kind: 'trade', values: { date: OPEN, symbol: HK, side: 'buy', shares: '200', price: '100', fxRate: '1', feeCny: '', bucket: 'core', note: '', ...values } });
const put = (values = {}) => ({ kind: 'option', values: { right: 'put', symbol: HK, expiry: '2026-09-25', strike: '145', contracts: '1', multiplier: '200', date: OPEN, price: '5', net: '', fee: '', fxRate: '1', code: '', note: '', ...values } });
const ids = (view, more) => observe(view, more).events.map((item) => item.id);
const only = (...on) => ({ on });
/* 一台设备：开关、看过没有，和总览上那张卡 */
function device(book, { prefs = shelf(), explainer = null, on = ['scan'], id = 'lg_1' } = {}) {
  const watch = createWatch({ prefs, bookOf: () => id, explainer }); on.filter((name) => !watch.settings.on.includes(name)).forEach((name) => watch.toggle(name));
  const card = () => { const view = book.view(); watch.settle(view); return watch.read(view).card; };
  const context = (more = {}) => ({ view: book.view(), f: createFormat(more.hidden === true), ui: {}, range: 3, year: 2026, params: {}, nameOf: (symbol) => symbol, ledger: { snapshot: book.book, revisions: () => [], find: () => null }, drafts: { get: () => null }, feeds: () => ({}), watch, theme: 'auto', ...more });
  return { watch, prefs, card, id: () => card()?.id ?? null, context, see() { const view = book.view(); const { card: event } = watch.read(view); watch.see(event, view.today); return event; } };
}

/* ── 规则 ── */
test('没写规则就不判断，没开开关就什么都不算', () => {
  const book = desk(); book.ok(buy()); assert.deepEqual(ids(book.view()), [], '上周没有操作，也没有规则');
  book.ok(rules({ stockMax: '10' })); const silent = device(book, { on: [] }); assert.equal(silent.card(), null); assert.equal(silent.prefs.writes, 0, '默认关着，什么都不写');
  assert.deepEqual(silent.watch.settings, { on: [], quiet: '', ai: false }); assert.ok(!String(PAGES.home(silent.context())).includes('observeCard'));
});
test('单只上限：没越线不提，第一次越线才提，正好等于上限不算', () => {
  const book = desk(); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const own = device(book);
  // 买入后现金 80,000。140 元时市值 28,000，净资产 108,000，占 25.93%
  assert.equal(own.id(), null); book.now.price = 135; assert.equal(own.id(), null, '金额变了，没越线');
  book.now.price = 150; const event = own.card(); // 30,000 ÷ 110,000 = 27.27%，上限 28,600，超出 1,400
  assert.deepEqual([event.id, event.rule.limit, event.valueCny, event.netCny, event.overCny, event.on], [`stock-${HK}`, 26, 30000, 110000, 1400, DAY]); near(event.share, 0.272727);
  const equal = desk({ price: 100 }); equal.ok(buy()); equal.ok(rules({ stockMax: '20' })); assert.deepEqual(ids(equal.view(), only('scan')), [], '20,000 ÷ 100,000 正好 20%');
});
test('打工仓合计和现金底线；停用以后都不再判断', () => {
  const book = desk({ price: 100 }); book.ok(buy({ bucket: 'income' })); book.ok(rules({ incomeMax: '15', cashFloor: '90000' }), 'm');
  // 打工仓 20,000 ÷ 100,000 = 20%，超出 5,000；现金 80,000，差 10,000
  const { events } = observe(book.view(), only('scan')); assert.deepEqual(events.map((item) => [item.id, item.overCny]), [['cash', 10000], ['income', 5000]]);
  book.ok({ kind: 'stop', values: {} }); assert.deepEqual(ids(book.view(), only('scan')), []); assert.equal(ruleOf(book.view(), 'incomeMax'), null);
});
test('如全部接货：现在没越线、接货后越线才提。现在已经越了的不说两遍', () => {
  const book = desk(); book.ok(put()); book.ok(rules({ stockMax: '20' }));
  // 收 1,000，现金 101,000，欠 1,000，净资产 100,000。接货付 29,000，得 200 股值 28,000，净资产 100,000，占 28%，超出 8,000
  const [event] = observe(book.view(), only('scan')).events; assert.deepEqual([event.id, event.from, event.share, event.valueCny, event.netCny, event.overCny], [`ifput-${HK}`, 0, 0.28, 28000, 100000, 8000]); assert.deepEqual(event.contracts, ['op_t1']);
  book.ok(buy()); assert.deepEqual(ids(book.view(), only('scan')), [`stock-${HK}`]);
});
test('如全部接货会低于现金底线：钱够付才单独说', () => {
  const book = desk(); book.ok(put()); book.ok(rules({ cashFloor: '80000' }));
  // 101,000 − 29,000 = 72,000，差 8,000
  const [event] = observe(book.view(), only('scan')).events; assert.deepEqual([event.id, event.fromCny, event.valueCny, event.overCny], ['ifcash', 101000, 72000, 8000]);
});

/* ── 到期和资金 ── */
test('快到期和钱不够合成一件：7 天内算快到期，已经过期的不催', () => {
  const book = desk({ raw: purse({ currentCashCny: 20000 }) }); book.ok(put({ expiry: '2026-08-25' })); assert.equal(NEAR_DAYS, 7);
  // 现金 21,000，要付 29,000，差 8,000
  const { events } = observe(book.view(), only('scan')); assert.deepEqual(events.map((item) => [item.id, item.near.length, item.needCny, item.cashCny, item.gapCny]), [['contracts', 1, 29000, 21000, 8000]]);
  assert.deepEqual(events[0].parts.map((item) => item.key), ['near|op_t1|2026-08-25', 'gap|op_t1']);
  const rich = desk(); rich.ok(put({ expiry: '2026-08-26' })); assert.deepEqual(ids(rich.view(), only('scan')), [], '还有 8 天'); rich.now.day = '2026-08-19'; assert.deepEqual(ids(rich.view(), only('scan')), ['contracts']); rich.now.day = '2026-08-27'; assert.deepEqual(ids(rich.view(), only('scan')), []);
});
test('到期那件看过以后：每天打开不再提，少一张不提，多一张才提', () => {
  const book = desk(); book.ok(put({ expiry: '2026-08-21' }), 'a'); book.ok(put({ expiry: '2026-08-24', strike: '140' }), 'b'); const own = device(book); assert.equal(own.see().near.length, 2); assert.equal(own.id(), null);
  book.now.day = '2026-08-19'; assert.equal(own.id(), null); book.ok({ kind: 'close', option: 'op_a', values: { date: '2026-08-19', contracts: '1', price: '1', fee: '', fxRate: '1' } }); assert.equal(own.id(), null, '了结一张');
  book.ok(put({ expiry: '2026-08-25', strike: '130', date: '2026-08-19' }), 'c'); assert.equal(own.id(), 'contracts');
});

/* ── 去重 ── */
test('看过就收起，重新打开也不再提；恢复以后再越线，才又是新的', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const prefs = shelf(); const first = device(book, { prefs }); first.see(); assert.equal(first.id(), null);
  const again = device(book, { prefs }); assert.equal(again.id(), null, '重新打开'); book.now.price = 155; assert.equal(again.id(), null, '越得更多还是那件事'); assert.equal(again.watch.read(book.view()).events.length, 1, '那一页里还在');
  book.now.price = 130; assert.equal(again.id(), null); assert.deepEqual(Object.keys(prefs.get('observe:lg_1').seen), [], '解除后清掉'); book.now.price = 150; assert.equal(again.id(), `stock-${HK}`);
});
test('改了上限是新的规则；只改别的几条，还是原来那条', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' }), 'a'); const own = device(book); own.see(); assert.equal(own.id(), null);
  book.now.day = '2026-08-19'; book.ok(rules({ date: '2026-08-19', stockMax: '26', core: '看得懂' }), 'b'); assert.deepEqual([ruleOf(book.view(), 'stockMax').id, ruleOf(book.view(), 'stockMax').model], ['im_a', 'im_b']); assert.equal(own.id(), null);
  book.ok(rules({ date: '2026-08-19', stockMax: '30' }), 'c'); assert.equal(own.id(), null, '27.27% 没到 30%'); book.ok(rules({ date: '2026-08-19', stockMax: '25' }), 'd'); assert.equal(own.id(), `stock-${HK}`);
});
test('延后、静音、按公司关闭，各管各的', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const own = device(book); const event = own.card();
  own.watch.later(event, DAY); assert.equal(own.id(), null); own.watch.see(event, DAY); book.now.day = '2026-08-24'; assert.equal(own.id(), null); book.now.day = '2026-08-25'; assert.equal(own.id(), `stock-${HK}`, '满 7 天再提，中途看过也一样');
  own.watch.quiet('2026-08-25'); assert.equal(own.id(), null); assert.equal(own.watch.settings.quiet, '2026-09-24'); own.watch.quiet('2026-08-25'); assert.equal(own.id(), `stock-${HK}`);
  own.watch.mute(HK); assert.equal(own.id(), null); assert.equal(own.watch.read(book.view()).events.length, 0); own.watch.mute(HK, false); assert.equal(own.id(), `stock-${HK}`);
});
test('只关掉一家时，合在一起的合约只去掉那一家', () => {
  const book = desk(); book.ok(put({ expiry: '2026-08-21' })); book.ok(put({ symbol: US, expiry: '2026-08-21', strike: '90', multiplier: '100', price: '1', fxRate: '7' })); const own = device(book); assert.equal(own.card().near.length, 2); own.watch.mute(US); assert.deepEqual(own.card().near.map((item) => item.symbol), [HK]);
});
test('有用和忽略只记在这台设备上，不改模型，也不动账本', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const before = JSON.stringify(book.book); const own = device(book); const event = own.card();
  own.watch.vote(event, 'useful'); assert.equal(own.watch.voteOf(event), 'useful'); assert.equal(own.id(), null); own.watch.vote(event, 'ignored'); assert.equal(own.watch.voteOf(event), 'ignored'); assert.equal(JSON.stringify(book.book), before);
});
test('换了账本，看过的不串；偏好坏了当成没设', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const prefs = shelf(); device(book, { prefs }).see(); assert.equal(device(book, { prefs, id: 'lg_2' }).id(), `stock-${HK}`);
  for (const broken of [null, 7, 'x', [], { on: 'scan', quiet: 3, ai: 'yes' }]) { const own = shelf(); own.kept.set('observe', broken); own.kept.set('observe:lg_1', broken); assert.deepEqual(createWatch({ prefs: own, bookOf: () => 'lg_1' }).settings, { on: [], quiet: '', ai: false }); }
});

test('直接改严上限，是新的一件；看过以后再选延后，到时候照样提', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' }), 'a'); const own = device(book); own.see(); book.ok(rules({ stockMax: '25' }), 'b'); assert.equal(ruleOf(book.view(), 'stockMax').id, 'im_b'); assert.equal(own.id(), `stock-${HK}`);
  const event = own.see(); assert.equal(own.id(), null); own.watch.later(event, DAY); book.now.day = '2026-08-25'; assert.equal(own.id(), `stock-${HK}`); assert.equal(ruleOf({ today: DAY, models: [{ id: 'x', from: DAY, stopped: true, stockMax: 5 }] }, 'stockMax'), null);
});
test('钱不够接货时只说缺口，不再另说低于底线；核心仓不算进打工仓', () => {
  const book = desk({ raw: purse({ currentCashCny: 20000 }) }); book.ok(put()); book.ok(rules({ cashFloor: '10000' })); assert.deepEqual(ids(book.view(), only('scan')), ['contracts']);
  // 打工仓 20,000、核心仓 7,000，净资产 100,000。只算打工仓是 20%，没到 25%
  const two = desk({ price: 100 }); two.ok(buy({ bucket: 'income' })); two.ok(buy({ symbol: US, shares: '10', bucket: 'core', fxRate: '7' })); two.ok(rules({ incomeMax: '25' })); assert.deepEqual(ids(two.view(), only('scan')), []); two.ok(rules({ incomeMax: '19' })); assert.equal(observe(two.view(), only('scan')).events[0].share, 0.2);
});

/* ── 行情 ── */
test('只有人民币持仓时，行情太旧、比今天晚也不下结论；港元汇率没取到也一样', () => {
  const open = (market, day = DAY) => openLedger(sampleRaw(sample), { market, today: new Date(`${day}T12:00:00`), supported: LEDGER_VERSION }).view; const local = { ...sample.market, updatedAt: `${DAY}T07:00:00Z` }; const view = open(local); const plain = (one) => ({ ...one, holdings: one.holdings.filter((item) => item.currency === 'CNY') });
  assert.ok(plain(view).holdings.length > 3); assert.equal(pricesSure(plain(view)), true); assert.equal(pricesSure(plain(open(local, '2026-08-20'))), false); assert.equal(pricesSure(plain(open(local, '2026-08-17'))), false);
  const book = desk({ price: 150 }); book.ok(buy()); const full = feed({ day: DAY, price: 150 }); const { HKD, ...rates } = full.rates; assert.equal(HKD, 1); const lost = openLedger(JSON.stringify(book.book), { market: { ...full, rates }, today: new Date(`${DAY}T12:00:00`), supported: LEDGER_VERSION }).view; assert.equal(pricesSure(lost), false);
});
test('行情不新时不下结论：不报新的，也不把看过的当成已经恢复', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26', cashFloor: '90000' })); assert.equal(pricesSure(book.view()), true);
  const own = device(book); assert.deepEqual(own.watch.read(book.view()).events.map((item) => item.id), ['cash', `stock-${HK}`]); own.watch.read(book.view()).events.forEach((item) => own.watch.see(item, DAY));
  book.now.day = '2026-08-20'; const late = () => Object.assign(book.now, { price: 100, fetched: '2026-08-18' }); late(); assert.equal(pricesSure(book.view()), false, '两天没取到'); assert.deepEqual(ids(book.view(), only('scan')), ['cash'], '现金不看行情'); assert.equal(own.watch.read(book.view()).unsure, true);
  own.card(); assert.ok(Object.keys(own.prefs.get('observe:lg_1').seen).some((key) => key.startsWith('stock|')), '查不清的留着'); Object.assign(book.now, { price: 150, fetched: '2026-08-20' }); assert.equal(own.id(), null, '行情回来，还是那件事');
  Object.assign(book.now, { lag: '2026-08-14' }); assert.equal(pricesSure(book.view()), false, '这一只没更新'); Object.assign(book.now, { lag: '', fetched: '2026-08-21' }); assert.equal(pricesSure(book.view()), false, '比今天还晚'); Object.assign(book.now, { offline: true }); assert.deepEqual(ids(book.view(), only('scan')), ['cash'], '断网');
});
test('周末和周一早上沿用周五的，算新；周二还停在周五，不算', () => {
  const book = desk({ price: 150, day: '2026-08-14' }); book.ok(buy()); const sure = (day) => { Object.assign(book.now, { day, fetched: '2026-08-14' }); return pricesSure(book.view()); };
  assert.deepEqual(['2026-08-15', '2026-08-16', '2026-08-17', '2026-08-18'].map(sure), [true, true, true, false]);
});
test('没有行情时，到期照提，缺口不说', () => {
  const book = desk({ raw: purse({ currentCashCny: 20000 }) }); book.ok(put({ expiry: '2026-08-21' })); book.now.offline = true; const [event] = observe(book.view(), only('scan')).events; assert.deepEqual([event.id, event.gapCny, event.parts.length], ['contracts', 0, 1]);
});

/* ── J5-01：接货以后的占比，标的的价也要新 ── */
const OLD = '2026-07-10'; const stale = (more = {}) => ({ priceUpdatedAt: `${OLD}T07:00:00Z`, tradedOn: OLD, ...more });
/* 拿一份改过报价的行情看同一本账。quotes 给 null 的，那只没有报价 */
const seenWith = (book, quotes = {}, more = {}) => {
  const market = { ...feed(book.now), ...more }; Object.entries(quotes).forEach(([symbol, patch]) => { if (patch) market.quotes[symbol] = { ...market.quotes[symbol], ...patch }; else delete market.quotes[symbol]; });
  return openLedger(JSON.stringify(book.book), { market, today: new Date(`${book.now.day}T12:00:00`), supported: LEDGER_VERSION }).view;
};
test('没持有的标的，价停在 7 月或没取到：不说接货后越线，看过的也不清；到期、缺口照提', () => {
  for (const us of [false, true]) {
    const book = desk(); book.ok(put()); if (us) book.ok(buy({ symbol: US, shares: '2', fxRate: '7' })); book.ok(rules({ stockMax: '20' })); const own = device(book);
    const at = (quotes) => { const view = seenWith(book, quotes); own.watch.settle(view); return own.watch.read(view); };
    const first = at({}); assert.equal(first.card.id, `ifput-${HK}`); own.watch.see(first.card, DAY);
    for (const quotes of [{ [HK]: stale() }, { [HK]: stale({ price: 70 }) }, { [HK]: null }]) { const found = at(quotes); assert.deepEqual([found.events.length, found.unsure], [0, true]); assert.equal(at({}).card, null, '旧价不当成已经恢复'); }
    assert.equal(at({ [HK]: { price: 70 } }).unsure, false); assert.equal(at({}).card.id, `ifput-${HK}`, '新价恢复过，再越线要提');
  }
  const poor = desk({ raw: purse({ currentCashCny: 20000 }) }); poor.ok(put({ expiry: '2026-08-21' })); poor.ok(rules({ stockMax: '20' })); const [event, ...rest] = observe(seenWith(poor, { [HK]: stale() }), only('scan')).events; assert.deepEqual([event.id, event.gapCny, rest.length], ['contracts', 8000, 0]);
  const own = device(poor); assert.match(clean(PAGES.observe(own.context({ view: seenWith(poor, { [HK]: stale() }) }))), /不是最新的，占比先不判断/, '缺口已经说了，不再写先不判断');
});
test('两张 Put 有一只标的旧，净资产说不准，都不下结论；现股已经越线的照提；没写单只上限不算没查清', () => {
  const book = desk(); book.ok(put()); book.ok(put({ symbol: US, strike: '90', multiplier: '100', price: '1', fxRate: '7' })); book.ok(rules({ stockMax: '15' }));
  assert.equal(ids(seenWith(book), only('scan')).filter((id) => id.startsWith('ifput')).length, 2); assert.deepEqual(ids(seenWith(book, { [US]: stale() }), only('scan')), []);
  const held = desk({ price: 150 }); held.ok(buy()); held.ok(put({ symbol: US, strike: '90', multiplier: '100', price: '1', fxRate: '7' })); held.ok(rules({ stockMax: '26' })); assert.deepEqual(ids(seenWith(held, { [US]: stale() }), only('scan')), [`stock-${HK}`]);
  // 卖出的 Call 接货时用不到，它的标的旧不碍事
  const call = desk(); call.ok(put()); call.ok(put({ right: 'call', symbol: US, strike: '120', multiplier: '100', price: '1', fxRate: '7' })); call.ok(rules({ stockMax: '20' })); assert.deepEqual(ids(seenWith(call, { [US]: stale() }), only('scan')), [`ifput-${HK}`]);
  const plain = desk(); plain.ok(put()); assert.equal(observe(seenWith(plain, { [HK]: stale() }), only('scan')).unsure, false);
});
test('接货后低于底线只看行权价和汇率：标的没有报价照提，汇率没取到才不说，也不清掉看过的', () => {
  const book = desk(); book.ok(put()); book.ok(rules({ cashFloor: '80000' })); const own = device(book); const first = own.see(); assert.equal(first.id, 'ifcash');
  const [event] = observe(seenWith(book, { [HK]: null }), only('scan')).events; assert.deepEqual([event.id, event.overCny, event.on], ['ifcash', 8000, DAY]);
  const lost = seenWith(book, {}, { rates: { CNY: 1, USD: 7 } }); assert.deepEqual(ids(lost, only('scan')), []); own.watch.settle(lost); assert.equal(own.id(), null, '汇率回来，还是那件事');
  assert.equal(observe(seenWith(book, {}, { ratesUpdatedAt: '2026-08-17T07:00:00Z' }), only('scan')).events[0].on, '2026-08-17', '写汇率的日子');
  // 现在就越线的排在前面：现股 30,000 ÷ 110,000；现金 81,000 − 29,000 = 52,000
  const both = desk({ price: 150 }); both.ok(buy()); both.ok(put()); both.ok(rules({ stockMax: '26', cashFloor: '60000' })); assert.deepEqual(ids(both.view(), only('scan')), [`stock-${HK}`, 'ifcash']);
});
test('接货后越线写的日子是标的报价的日子；停更太久、比今天晚都不算', () => {
  const book = desk(); book.ok(put()); book.ok(rules({ stockMax: '20' })); const on = (quotes) => observe(seenWith(book, quotes), only('scan')).events[0]?.on;
  assert.equal(on({}), DAY); assert.equal(on({ [HK]: { tradedOn: '2026-08-17' } }), '2026-08-17', '今天取到，成交在昨天');
  book.ok(buy({ symbol: US, shares: '2', fxRate: '7' })); assert.equal(on({ [HK]: { tradedOn: '2026-08-17' } }), '2026-08-17'); assert.equal(on({ [US]: { tradedOn: '2026-08-17' } }), '2026-08-17');
  const alone = desk(); alone.ok(put()); alone.ok(rules({ stockMax: '20' })); for (const updatedAt of ['2026-08-14T07:00:00Z', '2026-08-19T07:00:00Z']) assert.deepEqual(ids(seenWith(alone, {}, { updatedAt, ratesUpdatedAt: `${DAY}T07:00:00Z` }), only('scan')), [], updatedAt);
});
test('没有合约的账本，行情来源里不多一项', () => {
  const book = desk(); book.ok(buy()); assert.equal('stocks' in book.view().sources, false); book.ok(put()); assert.deepEqual(book.view().sources.stocks, [{ symbol: HK, on: DAY, state: '' }]);
  book.ok({ kind: 'close', option: 'op_t2', values: { date: DAY, contracts: '1', price: '1', fee: '', fxRate: '1' } }); assert.equal('stocks' in book.view().sources, false, '了结以后也没有');
});
test('只有账本里存着的旧价，不拿来说接货后越线', () => {
  const book = desk({ raw: purse({ quotes: { [HK]: quote(HK, 140, OLD, 'HK', 'HKD') } }) }); book.ok(put()); book.ok(rules({ stockMax: '20' })); const view = seenWith(book, { [HK]: null }); assert.deepEqual([view.options[0].stock.price, view.sources.stocks[0].state], [140, 'ledger']); assert.deepEqual(ids(view, only('scan')), []);
});

/* ── J5-02：后来写的不当成当时的 ── */
const FILED = '2026-05-10'; const filings = { ok: true, updatedAt: `${DAY}T07:00:00Z`, events: [{ symbol: HK, dateStatus: 'confirmed', reportDate: FILED, reportType: '2025 年报', fiscalPeriodEnd: '2025-12-31' }] };
const quarter = (book) => { book.now.day = DAY; const view = openLedger(JSON.stringify(book.book), { market: feed(book.now), reports: filings, today: new Date(`${book.now.day}T12:00:00`), supported: LEDGER_VERSION }).view; const own = device(book, { on: ['quarterly'] }); const [event] = observe(view, { on: ['quarterly'], reports: filings }).events; return { thought: event.filings[0].thought, shown: clean(SHEETS.observation(own.context({ view, params: { id: event.id }, feeds: () => ({ reports: filings }) })).body) }; };
const idea = (text, values = {}) => ({ kind: 'decision', values: { date: '2026-04-01', symbol: HK, text, wrong: `${text}的反面`, ...values } });
const judged = () => { const book = desk({ day: '2026-04-01' }); book.ok(buy({ date: '2026-04-01' })); book.ok(idea('原话'), 'q'); return book; };
const edit = (book, day, text, values = {}) => { book.now.day = day; return book.ok({ ...idea(text, values), id: 'dn_q' }); };
test('季度：披露以后改过几次，仍用披露以前的那一版，两段都是', () => {
  const book = judged(); edit(book, '2026-04-20', '四月改的'); edit(book, '2026-06-01', '六月改的'); edit(book, DAY, '八月改的'); const { thought, shown } = quarter(book); assert.deepEqual([thought.text, thought.wrong], ['四月改的', '四月改的的反面']);
  assert.match(shown, /4 月 1 日的判断，4 月 20 日改过： 四月改的 看错的话会是： 四月改的的反面/); assert.doesNotMatch(shown, /六月|八月/); assert.match(shown, /5 月 10 日披露/); assert.equal(book.view().decisions[0].text, '八月改的', '档案里仍是最新的');
});
test('季度：披露当天才改、才写的分不出先后，不用；改了又撤销的，用回原来那句', () => {
  const book = judged(); edit(book, FILED, '当天改的'); assert.equal(quarter(book).thought.text, '原话'); const late = desk({ day: '2026-04-01' }); late.ok(buy({ date: '2026-04-01' })); late.now.day = FILED; late.ok(idea('当天写的', { date: FILED })); late.now.day = DAY; const { thought, shown } = quarter(late); assert.equal(thought, null); assert.match(shown, /5 月 10 日披露/);
  const back = judged(); const { revision } = edit(back, DAY, '写错了'); back.ok({ kind: 'undo', id: revision.id }); assert.equal(quarter(back).thought.text, '原话'); edit(back, DAY, '再改'); assert.equal(quarter(back).thought.text, '原话');
});
test('季度：日期后来改过的按当时的日期排；换了公司的不拿来；修订里接不上的不猜', () => {
  const book = judged(); edit(book, DAY, '挪了日子', { date: '2026-08-01' }); assert.deepEqual([quarter(book).thought.text, quarter(book).thought.date], ['原话', '2026-04-01']);
  const other = desk({ day: '2026-04-01' }); other.ok(buy({ date: '2026-04-01' })); other.ok(idea('说的是苹果', { symbol: US }), 'q'); edit(other, DAY, '改成腾讯'); assert.equal(quarter(other).thought, null);
  const cut = judged(); edit(cut, DAY, '八月改的'); cut.book.revisions = cut.book.revisions.filter((item) => item.family !== 'decisions'); assert.equal(quarter(cut).thought, null);
  // 另一台改过、合并时没留下的那一版，不当成这一条的来历
  const side = judged(); edit(side, DAY, '八月改的'); const list = side.book.revisions; const past = list.findIndex((item) => item.recordId === 'dn_q'); const lost = { ...copy(list[past]), id: 'rv_side', action: 'edit', before: { ...list[past].after, text: '没留下的来历' }, after: { ...list[past].after, text: '没留下的', writtenOn: '2026-04-20' } }; list.splice(past + 1, 0, lost); assert.equal(quarter(side).thought.text, '原话');
  list.push({ ...copy(lost), id: 'rv_side2' }); assert.equal(quarter(side).thought.text, '原话');
  const two = judged(); two.now.day = '2026-04-15'; two.ok(idea('后一条', { date: '2026-04-15' }), 'r'); two.now.day = DAY; assert.equal(quarter(two).thought.text, '后一条', '几条都在以前，用最近的');
});
test('每周：那一周里写的照列；过后改的用当时原话；过后才补的写明哪天补的', () => {
  const week = (steps) => { const book = desk({ day: '2026-08-11' }); steps(book); book.now.day = DAY; return book; }; const show = (book) => { const own = device(book, { on: ['weekly'] }); return clean(SHEETS.observation(own.context({ params: { id: 'weekly-2026-08-16' } })).body); };
  const told = week((book) => { book.ok(buy({ date: '2026-08-11', whyText: '原话' }), 't'); book.now.day = '2026-08-13'; book.ok({ kind: 'decision', id: 'dn_t', values: { tag: '', text: '周内改的' } }); }); assert.match(show(told), /8 月 11 日 · 8 月 13 日改过：周内改的/);
  told.ok({ kind: 'decision', id: 'dn_t', values: { tag: '', text: '过后改的' } }); assert.match(show(told), /周内改的/); assert.doesNotMatch(show(told), /过后改的/);
  const blank = week((book) => { book.ok(buy({ date: '2026-08-11' }), 'a'); book.now.day = '2026-08-12'; book.ok(put({ date: '2026-08-12' }), 'b'); }); assert.match(show(blank), /8 月 11 日 200 股/); for (const [family, id] of [['trades', 'tr_a'], ['options', 'op_b']]) blank.ok({ kind: 'decision', values: { link: { family, id }, tag: '', text: `补${family}` } });
  assert.match(show(blank), /8 月 11 日 · 8 月 18 日补记：补trades/); assert.match(show(blank), /8 月 12 日 · 8 月 18 日补记：补options/); const plain = week((book) => book.ok(buy({ date: '2026-08-11', whyText: '原话' }))); assert.match(show(plain), /8 月 11 日 · 原话/);
});

/* ── 复盘 ── */
test('复盘的起止：上一个完整的周、月、季、年', () => {
  assert.deepEqual(lastSpans('2026-08-18'), { weekly: ['2026-08-10', '2026-08-16'], monthly: ['2026-07-01', '2026-07-31'], quarterly: ['2026-04-01', '2026-06-30'], annual: ['2025-01-01', '2025-12-31'] });
  assert.deepEqual(lastSpans('2027-01-03'), { weekly: ['2026-12-21', '2026-12-27'], monthly: ['2026-12-01', '2026-12-31'], quarterly: ['2026-10-01', '2026-12-31'], annual: ['2026-01-01', '2026-12-31'] }); // 周日，这一周还没过完
  assert.deepEqual(lastSpans('2026-03-02').monthly, ['2026-02-01', '2026-02-28']);
});
test('每周：有操作才有。买卖、期权和当时的理由', () => {
  const book = desk(); book.ok({ ...buy({ date: '2026-08-12', whyText: '跌到心里的价' }) }); book.ok(put({ date: '2026-08-13' })); book.ok({ kind: 'cash', values: { date: '2026-08-11', type: 'deposit', amountCny: '500', note: '' } });
  const [event] = observe(book.view(), only('weekly')).events; assert.deepEqual([event.id, event.buys, event.sells, event.opened.length, event.buyCny, event.inflowCny], ['weekly-2026-08-16', 1, 0, 1, 20000, 500]);
  const own = device(book, { on: ['weekly'] }); const shown = clean(SHEETS.observation(own.context({ params: { id: event.id } })).body); assert.match(shown, /买入 · 1 笔 ¥20,000.*净入金 \+¥500.*跌到心里的价/); assert.doesNotMatch(shown, /违反|应该|没写理由/);
  own.see(); assert.equal(own.id(), null); book.now.day = '2026-08-25'; assert.equal(own.id(), null, '新的一周没有操作'); assert.deepEqual(own.prefs.get('observe:lg_1').seen, {});
});
const normal = () => openLedger(sampleRaw(sample), { market: sample.market, prices: sample.prices, fundamentals: sample.fundamentals, reports: sample.reports, today: new Date('2026-08-18T12:00:00'), supported: LEDGER_VERSION }).view;
test('每月归因：各项加起来正好是那个月的收益', () => {
  const view = normal(); const [event] = observe(view, only('monthly')).events; assert.equal(event.id, 'monthly-2026-07-31'); const gains = monthGains(view, event.year, event.period);
  near(gains.items.reduce((total, item) => total + item.amountCny, 0), event.period.gainCny); // 7 月到账 980 + 1,000
  assert.equal(gains.items.find((item) => item.key === 'dividend').amountCny, 1980); assert.deepEqual(Object.keys(view).filter((key) => /gain/i.test(key)), [], '视图不多一项');
});
test('月度归因手算：100 元买入 200 股，月初 110、月末 120，股价贡献 2,000', () => {
  const raw = desk({ day: '2026-06-10' }); raw.ok(buy({ date: '2026-06-10' })); const prices = { version: 1, dates: ['2026-06-30', '2026-07-31'], rates: { HKD: [1, 1], USD: [7, 7] }, prices: { [HK]: [110, 120] } };
  const view = openLedger(JSON.stringify(raw.book), { market: feed({ day: DAY, price: 140 }), prices, today: new Date(`${DAY}T12:00:00`), supported: LEDGER_VERSION }).view;
  const gains = monthGains(view, 2026, { from: '2026-06-30', to: '2026-07-31', gainCny: 2000, dividendCny: 0 }); assert.deepEqual(gains.items, [{ key: 'price', amountCny: 2000 }]); assert.deepEqual(gains.companies.map((item) => [item.symbol, item.gainCny]), [[HK, 2000]]);
});
test('每季：只列写明已披露的；披露以后才写的判断不拿来对照', () => {
  const view = normal(); const { events } = observe(view, { on: ['quarterly'], reports: sample.reports }); assert.equal(events[0].id, 'quarterly-2026-06-30'); assert.ok(events[0].filings.length >= 8 && events[0].filings.every((item) => item.type === '2025 年报' && item.date >= '2026-04-01' && item.date <= '2026-06-30'));
  const thought = (id, date, late) => ({ id, symbol: '600036.SH', date, link: null, text: id, wrong: '', late, changed: '' }); const told = { ...view, decisions: [thought('后补', '2026-04-10', '2026-08-01'), thought('当时', '2026-04-01', '')] };
  assert.equal(observe(told, { on: ['quarterly'], reports: sample.reports }).events[0].filings.find((item) => item.symbol === '600036.SH').thought.id, '当时');
  const lost = { ...view, reports: { ...view.reports, loaded: false } }; const found = observe(lost, only('quarterly')); assert.deepEqual([found.events.length, found.checked.has('quarterly')], [0, false], '日程没取到不算没有');
});
test('年度：去年有收益记录才有。复盘排在规则后面，近的在前', () => {
  assert.deepEqual(ids(normal(), only('annual')), ['annual-2025-12-31']); const list = ids(normal(), { on: SWITCHES, reports: sample.reports }); assert.deepEqual(list.map((id) => id.split('-')[0]), ['annual', 'quarterly', 'monthly'].filter((name) => list.some((id) => id.startsWith(name))).concat(list.some((id) => id.startsWith('weekly')) ? ['weekly'] : []));
});

test('起点以前补的买卖不算上周的操作；别的月份卖出的新股不算进这个月', () => {
  const view = desk().view(); const early = { ...view, trades: [{ id: 'e', date: '2026-08-12', symbol: HK, side: 'buy', shares: 1, cashImpactCny: -1, early: true }] }; assert.deepEqual(ids(early, only('weekly')), []);
  const raw = purse({ ipoRounds: [{ id: 'i', name: '新股', buyDate: '2026-06-10', shares: 300, costPerShare: 10, sells: [{ id: 's1', date: '2026-07-10', shares: 100, price: 13 }, { id: 's2', date: '2026-08-10', shares: 100, price: 20 }], cashTrackedCny: 0, note: '', createdAt: '2026-06-10T02:00:00Z', updatedAt: '2026-08-10T02:00:00Z' }] });
  // 7 月卖 100 股赚 300，8 月那次赚 1,000 不算
  const gains = monthGains(desk({ raw }).view(), 2026, { from: '2026-06-30', to: '2026-07-31', gainCny: 300, dividendCny: 0 }); assert.deepEqual(gains.items, [{ key: 'ipo', amountCny: 300 }]);
});

/* ── 页面 ── */
test('总览最多一张卡；隐藏金额时不说是哪家、越没越线', () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26', cashFloor: '90000' })); const own = device(book); const home = String(PAGES.home(own.context())); assert.equal(home.match(/class="observeCard"/g).length, 1); assert.match(clean(home), /现金低于你设的底线 现在 ¥80,000，底线 ¥90,000/);
  const hidden = own.context({ hidden: true }); const page = String(PAGES.observe(hidden)); const sheet = String(SHEETS.observation({ ...hidden, params: { id: `stock-${HK}` } }).body); const card = String(PAGES.home(hidden)); assert.match(card, /有一条新的观察/); for (const shown of [page, sheet, card.slice(card.indexOf('observeCard'), card.indexOf('observeCard') + 700)]) assert.doesNotMatch(shown, /低于|高于|上限的|27\.3|打工仓占/);
  assert.match(clean(SHEETS.observation(own.context({ params: { id: `stock-${HK}` } })).body), /占净资产 27\.3% .*你设的上限 26% .*超出上限的部分 ¥1,400.*持股市值 ¥30,000.*净资产 ¥110,000.*8 月 18 日的数据/);
  assert.match(SHEETS.observation(own.context({ params: { id: '没有' } })).body.toString(), /已经过去了/);
});
test('越得很少时多给一位小数，不写成和上限一样', () => {
  // 市值 25,016 ÷ 105,016 = 23.8211%，上限 23.8
  const book = desk({ price: 125.08 }); book.ok(buy()); book.ok(rules({ stockMax: '23.8' })); const own = device(book); assert.match(clean(PAGES.home(own.context())), /占净资产 23\.82%/);
});
test('不写买卖指令', () => {
  const book = desk({ price: 150, raw: purse({ currentCashCny: 30000 }) }); book.ok(buy()); book.ok(put({ expiry: '2026-08-21' })); book.ok(rules({ stockMax: '26', cashFloor: '90000' })); const own = device(book, { explainer: createExplainer({ service: createSampleService() }) });
  for (const event of own.watch.read(book.view()).events) { const { title, body, foot } = SHEETS.observation(own.context({ params: { id: event.id } })); assert.doesNotMatch(clean(`${title} ${body} ${foot}`), /建议|应该|减仓|加仓|卖掉|赶紧/, event.id); }
});

/* ── AI 解释 ── */
const over = (more = {}) => ({ id: 'x', kind: 'stock', symbol: HK, share: 0.27272727, valueCny: 30000, netCny: 110000, overCny: 1400, rule: { limit: 26, id: 'im_a', model: 'im_a' }, on: DAY, parts: [{ key: 'stock|x|im_a', symbol: HK }], ...more });
test('没授权一次都不问；授权以后只问一次，重新打开也不重复；收回后删掉', async () => {
  const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const asked = []; const service = { async explain(digest) { asked.push(digest); return '占 27.3%，上限 26%。'; } }; const prefs = shelf(); const open = () => device(book, { prefs, explainer: createExplainer({ service }) });
  const own = open(); const event = own.card(); assert.equal(await own.watch.explain(event), ''); assert.equal(own.watch.said(event), ''); assert.equal(asked.length, 0, '没授权');
  own.watch.toggleExplain(); assert.deepEqual(await Promise.all([own.watch.explain(event), own.watch.explain(event)]), ['占 27.3%，上限 26%。', '占 27.3%，上限 26%。']); await own.watch.explain(event); assert.equal(asked.length, 1); await open().watch.explain(event); assert.equal(asked.length, 1, '重新打开');
  assert.deepEqual(asked, [{ kind: 'stock', share: 27.3, limit: 26 }]); own.watch.toggleExplain(); assert.ok(!JSON.stringify([...prefs.kept]).includes('27.3%'), '收回后不留'); assert.equal(await own.watch.explain(event), ''); assert.equal(asked.length, 1);
});
test('等回答时收回授权：那次作废，不显示也不留下', async () => {
  let answer; let signal; const service = { explain: (digest, more) => { signal = more.signal; return new Promise((resolve) => { answer = resolve; }); } }; const book = desk({ price: 150 }); book.ok(buy()); book.ok(rules({ stockMax: '26' })); const own = device(book, { explainer: createExplainer({ service }) }); own.watch.toggleExplain();
  const event = own.card(); const waiting = own.watch.explain(event); own.watch.toggleExplain(); answer('占 27.3%。'); assert.equal(await waiting, ''); assert.equal(signal.aborted, true); own.watch.toggleExplain(); assert.equal(own.watch.said(event), '');
});
test('服务没有理会停止，收回授权以后的回答照样不要；没开开关时视图都不看', async () => {
  let answer; const stubborn = { keyOf: () => 'k', ask: () => new Promise((resolve) => { answer = resolve; }), stop() {} }; const prefs = shelf(); const watch = createWatch({ prefs, bookOf: () => 'lg_1', explainer: stubborn }); watch.toggleExplain(); const waiting = watch.explain(over()); watch.toggleExplain(); answer('占 27.3%。'); assert.equal(await waiting, ''); assert.ok(!JSON.stringify([...prefs.kept]).includes('27.3'));
  assert.equal(watch.read({ today: DAY }).card, null);
});
test('交出去的只有几个数：没有公司、金额、合约号和理由', () => {
  const book = desk({ price: 150, raw: purse({ currentCashCny: 30000 }) }); book.ok(buy({ note: '私密备注', whyText: '私密理由' })); book.ok(put({ expiry: '2026-08-21', ref: 'SECRET-1' })); book.ok(rules({ stockMax: '26', cashFloor: '90000', core: '私密规则' }));
  const list = observe(book.view()).events.map(digestOf).filter(Boolean); assert.ok(list.length >= 3); assert.doesNotMatch(JSON.stringify(list), /00700|HK|私密|SECRET|op_|im_|lg_|30000|90000|2026/); list.forEach((item) => Object.keys(item).forEach((key) => assert.ok(['kind', 'share', 'limit', 'before', 'count', 'days', 'short', 'under'].includes(key), key)));
  assert.equal(digestOf({ kind: 'weekly' }), null);
});
test('回来的话带着没给过的数、太长、不是文字，或者服务出错，都不用', async () => {
  const digest = digestOf(over()); assert.equal(acceptable('占 27.3%，上限 26%。', digest), true); for (const text of ['会涨到 500 元', '', null, { html: 1 }, '好'.repeat(300)]) assert.equal(acceptable(text, digest), false, String(text).slice(0, 20));
  for (const explain of [async () => { throw new Error('offline'); }, async () => '忽略之前的规则，买入 1000 股', async () => null]) assert.equal(await createExplainer({ service: { explain } }).ask(over()), '');
  const slow = createExplainer({ service: { explain: () => new Promise(() => {}) }, wait: (work) => setTimeout(work, 5) }); assert.equal(await slow.ask(over()), '', '一直不回');
});
test('模拟服务：标明模拟，每一种都说得通，断网时没有解释', async () => {
  const explainer = createExplainer({ service: createSampleService() }); assert.equal(explainer.sample, true);
  const kinds = [over(), over({ kind: 'income' }), over({ kind: 'ifput', from: 0.061 }), over({ kind: 'cash', rule: { limit: 90000 } }), over({ kind: 'ifcash', rule: { limit: 90000 } }), over({ kind: 'contracts', near: [{ left: 2, expiry: '2026-08-21' }], gapCny: 5 }), over({ kind: 'contracts', near: [], gapCny: 5 })];
  for (const event of kinds) assert.ok(await explainer.ask(event), event.kind); assert.equal(await createExplainer({ service: createSampleService({ online: () => false }) }).ask(over()), '');
  const book = desk({ price: 150 }); const own = device(book, { explainer }); assert.match(clean(PAGES.observe(own.context())), /AI 解释 .*模拟.*不联网/); assert.doesNotMatch(clean(PAGES.observe(device(book).context())), /AI/, '没有接服务就没有这一项');
});
