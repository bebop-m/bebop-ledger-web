/* G3：新账本。空白起步、期初建账、导入与换回。全部用合成账本，数字按手算写 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { ALWAYS, LEDGER_VERSION, blankSnapshot } = await import('../../src/storage/snapshot.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');

const { readExchange, writeExchange } = await import('../../src/storage/exchange.js');
const { openLedger, previewOf } = await import('../../src/selectors/read-model.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { createDrafts } = await import('../../src/commands/drafts.js');
const { amendable, bookOf, openBook, openingValues, originOf, readBook, untouched } = await import('../../src/commands/begin.js');
const { DEFAULT_HOLDINGS } = await import('../../src/constants.js');
const { PAGES } = await import('../../src/pages/index.js');
const { createFormat } = await import('../../src/ui/format.js');

const DAY = '2026-08-18'; const STOCK = '600519.SH'; const TENCENT = '00700.HK';
const MARKET = { ok: true, updatedAt: `${DAY}T08:00:00Z`, rates: { CNY: 1, HKD: 0.9, USD: 7 }, quotes: { [STOCK]: { symbol: STOCK, name: '示例白酒', price: 20, previousClose: 19, currency: 'CNY', market: 'SH' }, [TENCENT]: { symbol: TENCENT, name: '示例通讯', price: 400, previousClose: 390, currency: 'HKD', market: 'HK' } } };
const NORMAL = sampleRaw(SAMPLES.find((item) => item.id === 'normal'));
const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);

async function desk({ raw = null, backend = createMemoryBackend(), market = MARKET, day = DAY } = {}) {
  const at = { day, hour: 0 };
  const env = () => { const today = new Date(`${at.day}T04:00:00`); return { market, today, now: today.getTime() + (at.hour += 1) }; };
  const make = async () => { const one = createLedger({ store: createLedgerStore({ backend, readLegacy: () => raw, blank: blankSnapshot(`lg_blank${newOperation()}`) }), env, pause: async () => {} }); one.first = await one.open(); return one; };
  const ledger = await make();
  const view = (one = ledger) => openLedger(one.text, { market, today: new Date(`${at.day}T04:00:00`), supported: LEDGER_VERSION }).view;
  const context = (more = {}) => ({ view: view(), f: createFormat(false), ui: {}, params: {}, range: 3, ledger, nameOf: (symbol) => MARKET.quotes[symbol]?.name || symbol, drafts: { get: () => null, start: () => ({ values: {} }) }, notice() {}, feeds: () => ({ market }), ...more });
  const page = (name, more) => clean(PAGES[name](context(more)));
  const ok = async (intent) => { const answer = await ledger.submit(intent, { op: newOperation() }); assert.ok(answer.ok, JSON.stringify(answer)); return answer; };
  const begin = async (values, op = newOperation()) => { const answer = await ledger.begin({ date: at.day, symbols: '', cash: '0', debt: '0', ...values }, { op }); assert.ok(answer.ok, JSON.stringify(answer)); return answer; };
  return { at, backend, ledger, make, view, page, ok, begin };
}
const cash = (values) => ({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: '1000', note: '', ...values } });
const opening = (values = {}) => ({ symbols: STOCK, [`shares:${STOCK}`]: '100', cash: '500', debt: '100', ...values });

test('没有账本：先给空白的，没保存就什么都不写；出厂示例也算没有账本', async () => {
  const template = JSON.stringify({ version: 5, holdings: DEFAULT_HOLDINGS, dailySnapshots: [{ date: DAY, netCny: 1, holdings: [] }] });
  for (const raw of [null, template]) {
    const book = await desk({ raw });
    assert.equal(book.ledger.first.status, 'ok'); assert.equal(book.ledger.head, 0); assert.deepEqual(book.ledger.snapshot.holdings, []);
    assert.match(book.page('home'), /开始记账.*从当前资产开始.*导入已有账本.*看看演示账本/);
    assert.equal((await book.make()).head, 0);
  }
  // 不给空白账时，和以前一样照实说没有
  const store = createLedgerStore({ backend: createMemoryBackend(), readLegacy: () => null }); assert.equal((await store.open()).status, 'absent');
  for (const raw of ['null', '{"version":5,"holdings":[', JSON.stringify({ version: 99, holdings: [] })]) assert.notEqual((await desk({ raw })).ledger.first.status, 'ok', raw);
});

test('空账开始：重开仍是空的；第一笔入金 1,000，现金和净资产都是 1,000，收益是 0', async () => {
  const book = await desk(); await book.begin({});
  const again = await book.make();
  for (const family of ['holdings', 'trades', 'cashFlows', 'ipoRounds', 'dividendLedger', 'revisions']) assert.deepEqual(again.snapshot[family] || [], [], family);
  assert.equal(originOf(again.snapshot), 'new'); assert.equal(again.snapshot.currentCashCny, 0);
  assert.match(book.page('home'), /净资产.*0.*还没有记录.*记一笔/); assert.doesNotMatch(book.page('home'), /看看演示账本/);
  await book.ok(cash()); let view = book.view();
  near(view.totals.cashCny, 1000); near(view.totals.netCny, 1000);
  book.at.day = '2026-08-19'; await book.ok(cash({ date: '2026-08-19', amountCny: '200' })); view = book.view();
  near(view.totals.netCny, 1200); const years = view.returns?.years || view.income?.years || [];
  years.forEach((item) => { const gain = item.gainCny ?? item.incomeCny; if (gain !== null && gain !== undefined) near(gain, 0, `${item.year} 收益`); });
  assert.doesNotMatch(book.page('income'), /[+−]¥(1,000|1,200|200)\b(?!.*入金)/);
  // 补记以前的入金，一样进现金
  await book.ok(cash({ date: '2025-03-01', amountCny: '300' })); near(book.view().totals.cashCny, 1500);
});

test('只有现金：12,345.67，不编入金和买卖，隔天再看收益仍是 0', async () => {
  const book = await desk(); await book.begin({ cash: '12,345.67' });
  const { totals, trades, cashFlows } = book.view(); near(totals.netCny, 12345.67); near(totals.cashCny, 12345.67); near(totals.stockCny, 0); assert.equal(trades.length + cashFlows.length, 0);
  assert.equal(book.ledger.snapshot.currentCashAsOfDate, DAY);
  book.at.day = '2026-08-20'; await book.ok(cash({ date: '2026-08-20', amountCny: '100' })); near(book.view().totals.netCny, 12445.67);
  const { snapshot } = book.ledger; assert.deepEqual(snapshot.dailySnapshots.map((item) => item.date), [DAY, '2026-08-20']);
});

test('期初没有成本：净资产 2,400、市值 2,000，成本不当成 0；补成本以后净资产不变', async () => {
  const book = await desk(); const tried = book.ledger.previewBook({ date: DAY, ...opening() });
  assert.ok(tried.ok); near(tried.effect.netCny, 2400); assert.equal(tried.effect.costed, 0);
  await book.begin(opening()); let view = book.view(); const own = () => book.view().holdings.find((item) => item.symbol === STOCK);
  near(view.totals.netCny, 2400); near(view.totals.stockCny, 2000); assert.equal(own().unrealizedPnlCny, null); assert.equal(own().costCoverage, 'missing');
  await book.ok({ kind: 'holding', id: STOCK, values: { cost: '15', costKind: 'opening' } }); view = book.view();
  near(view.totals.netCny, 2400); near(own().unrealizedPnlCny, 500);
});

test('外币持仓按当天汇率记成本，报价一并留下，断网也估得出', async () => {
  const book = await desk(); await book.begin({ symbols: `${STOCK},${TENCENT}`, [`shares:${STOCK}`]: '100', [`shares:${TENCENT}`]: '10', [`cost:${TENCENT}`]: '300', cash: '' });
  const { snapshot } = book.ledger; const item = snapshot.holdings.find((one) => one.symbol === TENCENT);
  assert.deepEqual([item.openingCost.price, item.openingCost.currency, item.openingCost.fxRate], [300, 'HKD', 0.9]); assert.equal(snapshot.currentCashCny, null);
  const view = openLedger(book.ledger.text, { market: null, today: new Date(`${DAY}T04:00:00`), supported: LEDGER_VERSION }).view;
  near(view.totals.stockCny, 2000 + 3600); assert.equal(new Set(snapshot.holdings.map((one) => one.localId)).size, 2);
});

test('起点在过去：起点以前的派息不找人核对，走势和快照不往前编', async () => {
  const today = '2026-08-18'; const item = SAMPLES.find((one) => one.id === 'normal');
  const book = await desk({ market: item.market }); const YANGTZE = '600900.SH';
  await book.begin({ date: '2026-08-10', symbols: YANGTZE, [`shares:${YANGTZE}`]: '1000', cash: '500' });
  const { snapshot } = book.ledger; assert.equal(snapshot.positionOpeningDate, '2026-08-10');
  assert.deepEqual(snapshot.dailySnapshots.map((one) => one.date), [today]);
  const view = book.view(); assert.ok(view.history.points.every((point) => point.date >= '2026-08-10'));
  view.dividends.items.filter((one) => one.status === 'due').forEach((one) => assert.ok(one.exDate >= '2026-08-10', one.sourceId));
  assert.deepEqual(snapshot.dividendLedger.filter((one) => one.exDate < '2026-08-10'), []);
  assert.equal(snapshot.yearlyArchives.length, 0);
});

test('模板和旧账里的东西一样都不带进新账', async () => {
  const MARK = '只在示例里的备注QX7'; const old = JSON.parse(NORMAL); old.cashFlows[0].note = MARK; old.trades[0].note = MARK;
  const template = JSON.stringify({ version: 5, holdings: DEFAULT_HOLDINGS.map((item) => ({ ...item, note: MARK })) });
  for (const raw of [template, JSON.stringify(old)]) {
    const book = await desk({ raw }); await book.begin({}); const again = await book.make();
    assert.doesNotMatch(again.text, new RegExp(MARK)); const read = readExchange(writeExchange(again.snapshot)); assert.equal(read.status, 'ok');
    const { holdings, trades, cashFlows, dividendLedger, dailySnapshots, yearlyHoldings, quotes } = read.snapshot;
    assert.deepEqual([holdings, trades, cashFlows, dividendLedger, yearlyHoldings].flat(), []); assert.deepEqual(dailySnapshots, []); assert.deepEqual(Object.keys(quotes), []);
    assert.deepEqual(read.snapshot.revisions || [], []);
  }
});

test('建新账以后原来那份还在，换回来一字不差，再点一次又换过去', async () => {
  const book = await desk({ raw: NORMAL }); const first = structuredClone(book.ledger.snapshot); const plain = ({ ledgerInfo, ...rest }) => rest;
  await book.ok(cash({ note: '换之前记的' })); const before = structuredClone(book.ledger.snapshot);
  const { previous } = await book.begin(opening()); assert.ok(previous > 0); assert.equal(book.ledger.previous, previous); const fresh = structuredClone(book.ledger.snapshot);
  await book.ok(cash()); await book.ok(cash()); await book.ok(cash()); await book.ok(cash());
  const swapped = await book.ledger.swapBack(previous); assert.ok(swapped.ok); assert.deepEqual(plain(book.ledger.snapshot), plain(before)); assert.equal(originOf(book.ledger.snapshot), '');
  assert.ok((await book.ledger.swapBack(swapped.returned)).ok); assert.equal(book.ledger.snapshot.ledgerInfo.id, fresh.ledgerInfo.id); assert.equal(book.ledger.snapshot.cashFlows.length, 4);
  assert.notDeepEqual(plain(first), plain(before));
});

test('来回换很多次，每边看到的都是自己最新的，中间记很多笔也换得回', async () => {
  const book = await desk({ raw: NORMAL }); const flows = () => book.ledger.snapshot.cashFlows.length; const mine = book.ledger.snapshot.cashFlows.length; await book.begin({}); let [old, fresh] = [mine, 0];
  for (let round = 0; round < 6; round += 1) {
    for (let index = 0; index < 7; index += 1) await book.ok(cash()); fresh += 7;
    assert.ok((await book.ledger.swapBack(book.ledger.previous)).ok, `第 ${round} 轮`); assert.equal(flows(), old);
    await book.ok(cash()); old += 1; assert.ok((await book.ledger.swapBack(book.ledger.previous)).ok); assert.equal(flows(), fresh);
  }
  const again = await book.make(); assert.ok((await again.swapBack(again.previous)).ok); assert.equal(again.snapshot.cashFlows.length, old);
});

test('还没记别的，期初随时能改；改的是同一份，不多留，也换得回更早那份', async () => {
  const book = await desk({ raw: NORMAL }); const { previous } = await book.begin(opening()); assert.ok(amendable(book.ledger.snapshot));
  assert.deepEqual(openingValues(book.ledger.snapshot, DAY), { date: DAY, symbols: STOCK, cash: '500', debt: '100', [`shares:${STOCK}`]: '100', [`cost:${STOCK}`]: '' });
  const next = await book.begin(opening({ cash: '800' })); assert.equal(next.previous, previous); near(book.view().totals.netCny, 2700);
  // 反复改很多次，也不会把原来那份挤掉
  const old = JSON.parse(NORMAL); for (let index = 1; index <= 9; index += 1) await book.begin(opening({ cash: String(800 + index) }));
  const back = await book.ledger.swapBack(previous); assert.ok(back.ok, JSON.stringify(back)); assert.equal(book.ledger.snapshot.trades.length, old.trades.length); assert.ok((await book.ledger.swapBack(back.returned)).ok); near(book.view().totals.netCny, 2709);
  await book.ok(cash()); assert.equal(amendable(book.ledger.snapshot), false); assert.doesNotMatch(book.page('home'), /期初记录/);
});

test('连点、重试只建一份；两个标签页同时换，后一个先看一眼', async () => {
  const book = await desk({ raw: NORMAL }); const op = newOperation(); const values = { date: DAY, ...opening() };
  const [one, two] = await Promise.all([book.ledger.begin(values, { op }), book.ledger.begin(values, { op })]); assert.ok(one.ok && two.ok); const head = book.ledger.head;
  assert.equal((await book.ledger.begin(values, { op })).repeated, true); assert.equal(book.ledger.head, head); assert.equal(book.ledger.snapshot.ledgerInfo.id, bookOf(op));
  const other = await book.make(); await book.ok(cash({ note: '另一页刚记的' }));
  const late = await other.begin(values, { op: newOperation() }); assert.deepEqual([late.ok, late.reason], [false, 'moved']); assert.match(other.text, /另一页刚记的/);
  // 停在旧账上的标签页再记一笔，不会记进新账
  const stale = await book.make(); await book.begin({}); const wrong = await stale.submit(cash({ note: '走错门' }), { op: newOperation() });
  assert.deepEqual([wrong.ok, wrong.reason], [false, 'other-book']); assert.doesNotMatch(book.ledger.text, /走错门/); assert.doesNotMatch((await book.make()).text, /走错门/);
});

test('写到一半失败会自己重试；一直失败时原来的账不变', async () => {
  for (const [fails, good] of [[1, true], [99, false]]) {
    const inner = createMemoryBackend(); let left = 0; const backend = { run: (mode, work) => { if (mode === 'readwrite' && left > 0) { left -= 1; return Promise.reject(new Error('写不进')); } return inner.run(mode, work); } };
    const book = await desk({ raw: NORMAL, backend }); await book.ok(cash()); const before = book.ledger.text; left = fails;
    const answer = await book.ledger.begin({ date: DAY, ...opening() }, { op: newOperation() }); assert.equal(answer.ok, good, String(fails)); left = 0;
    const again = await book.make(); if (good) assert.equal(originOf(again.snapshot), 'new'); else assert.equal(again.text, before);
  }
});

test('填错了说清是哪一只的哪一格', () => {
  const env = { market: MARKET, today: new Date(`${DAY}T04:00:00`) }; const why = (values) => openBook({ date: DAY, symbols: '', cash: '0', debt: '0', ...values }, env).problem;
  assert.deepEqual([why(opening({ [`shares:${STOCK}`]: '' })).code, why(opening({ [`shares:${STOCK}`]: '' })).symbol], ['blank', STOCK]);
  assert.equal(why(opening({ [`shares:${STOCK}`]: '0' })).code, 'too-small'); assert.equal(why(opening({ [`cost:${STOCK}`]: 'abc' })).code, 'not-number');
  assert.equal(why({ debt: '-5' }).code, 'negative'); assert.equal(why({ date: '2026-08-19' }).code, 'future'); assert.equal(why({ date: '' }).code, 'blank'); assert.equal(why({ cash: '1,2,3' }).field, 'cash');
  const scratch = openBook({ date: DAY, symbols: '', cash: '0', debt: '' }, env); assert.ok(scratch.effect.scratch); assert.equal(scratch.snapshot.currentCashAsOfDate, ALWAYS); assert.ok(untouched(scratch.snapshot));
});

test('导入：坏文件、更新的版本、出厂示例分别说明，不动现在的账', async () => {
  const template = JSON.stringify({ version: 5, holdings: DEFAULT_HOLDINGS });
  assert.equal(readBook('{"version":5').problem, 'damaged'); assert.equal(readBook(JSON.stringify({ version: 99, holdings: [] })).problem, 'future'); assert.equal(readBook(template).problem, 'template'); assert.ok(readBook(NORMAL).snapshot);
  const book = await desk(); await book.begin(opening()); const before = book.ledger.text;
  for (const [problem, say] of [['damaged', /读不出来/], ['future', /更新的版本/], ['template', /自带的示例/]]) assert.match(book.page('import', { ui: { problem } }), say);
  const { snapshot, dropped } = readBook(NORMAL); const view = previewOf(snapshot, { market: MARKET, today: new Date(`${DAY}T04:00:00`) });
  assert.match(book.page('import', { ui: { book: { name: 'a.json', snapshot, dropped, view } } }), /可读取.*现金余额.*使用这份账本/); assert.equal(book.ledger.text, before);
});

test('导入后和原文件一致，原来那份换得回；同一份再导入不会重复', async () => {
  const book = await desk(); await book.begin(opening()); const mine = structuredClone(book.ledger.snapshot); const { snapshot } = readBook(NORMAL); const op = newOperation();
  const [one, two] = await Promise.all([book.ledger.adopt(snapshot, { op }), book.ledger.adopt(snapshot, { op })]); assert.ok(one.ok && two.ok); assert.ok(one.previous > 0); assert.equal(originOf(book.ledger.snapshot), 'import');
  const plain = ({ ledgerInfo, ...rest }) => rest; assert.deepEqual(plain(book.ledger.snapshot), plain(snapshot)); const head = book.ledger.head;
  assert.equal((await book.ledger.adopt(snapshot, { op: newOperation() })).repeated, true); assert.equal(book.ledger.head, head);
  const view = book.view(); assert.match(book.page('import', { ui: { book: { name: 'a.json', snapshot, dropped: 0, view } } }), /内容一样，不用再导入/);
  assert.ok((await book.ledger.swapBack(one.previous)).ok); assert.deepEqual(plain(book.ledger.snapshot), plain(mine));
});

test('第一次打开就导入：每一份样本都换得上，数字和原来一样', async () => {
  for (const item of SAMPLES) {
    const { snapshot, problem } = readBook(sampleRaw(item)); assert.ok(snapshot, `${item.id} ${problem}`);
    const book = await desk({ market: item.market || null, day: item.today }); const answer = await book.ledger.adopt(snapshot, { op: newOperation() }); assert.ok(answer.ok, `${item.id} ${JSON.stringify(answer)}`); assert.equal(answer.previous, 0);
    const today = new Date(`${item.today}T04:00:00`); const before = openLedger(sampleRaw(item), { market: item.market || null, today, supported: LEDGER_VERSION }).view;
    assert.deepEqual(book.view().totals, before.totals, item.id);
  }
});

test('没记完的草稿跟着自己的账本，换过去看不见，换回来还在', async () => {
  const book = await desk({ raw: NORMAL }); const drafts = createDrafts({ backend: createMemoryBackend(), book: () => book.ledger.book }); await drafts.open();
  const old = drafts.start('cash:new:deposit'); old.values = { amountCny: '77' }; await drafts.save('cash:new:deposit', old);
  const { previous } = await book.begin({}); assert.equal(drafts.get('cash:new:deposit'), null); assert.deepEqual(drafts.keys(), []);
  const own = drafts.start('cash:new:deposit'); own.values = { amountCny: '88' }; await drafts.save('cash:new:deposit', own); assert.equal(drafts.get('cash:new:deposit').values.amountCny, '88');
  await drafts.fresh('cash:new:deposit', own); await book.ledger.swapBack(previous); assert.equal(drafts.get('cash:new:deposit').values.amountCny, '77');
});

test('页面：演示里不建账，隐藏金额时不填数，新建后首页留着期初入口', async () => {
  const book = await desk(); assert.match(book.page('setup', { demo: true }), /这是演示账本/); assert.match(book.page('import', { demo: true }), /记自己的账/); assert.doesNotMatch(book.page('start', { demo: true }), /看看演示账本/);
  assert.match(book.page('setup', { f: createFormat(true) }), /金额已隐藏/); await book.begin(opening()); assert.match(book.page('home'), /期初记录 从 8 月 18 日开始 · 1 只持仓/);
  assert.match(book.page('setup'), /示例白酒.*移除.*期初股数/);
});

/* ── 隔天改期初（G3-01、G3-02）── */
const quoted = (day, white, tencent = 400, hkd = 0.9) => ({ ok: true, updatedAt: `${day}T08:00:00Z`, rates: { CNY: 1, HKD: hkd, USD: 7 }, quotes: { [STOCK]: { ...MARKET.quotes[STOCK], price: white, tradedOn: day }, [TENCENT]: { ...MARKET.quotes[TENCENT], price: tencent, tradedOn: day } } });
const NEXT = '2026-08-19';
/* 18 日建账，19 日换一份行情重新打开。market 为 null 就是断网 */
async function overnight(first, { market = quoted(NEXT, 22, 500, 0.8), prices = null, from = DAY, to = NEXT, start = from } = {}) {
  const backend = createMemoryBackend(); let [day, feed, hour] = [from, quoted(from, 20), 0];
  const env = () => { const today = new Date(`${day}T04:00:00`); return { market: feed, prices, today, now: today.getTime() + (hour += 1) }; };
  const open = async () => { const one = createLedger({ store: createLedgerStore({ backend, readLegacy: () => null, blank: blankSnapshot('lg_blank') }), env, pause: async () => {} }); await one.open(); return one; };
  let ledger = await open(); assert.ok((await ledger.begin({ date: start, symbols: '', cash: '0', debt: '0', ...first }, { op: newOperation() })).ok);
  const before = structuredClone(ledger.snapshot); [day, feed] = [to, market]; ledger = await open();
  const view = () => openLedger(ledger.text, { market: feed, today: new Date(`${day}T04:00:00`), supported: LEDGER_VERSION }).view;
  const amend = async (values) => { const answer = await ledger.begin({ ...openingValues(ledger.snapshot, day), ...values }, { op: newOperation() }); assert.ok(answer.ok, JSON.stringify(answer)); ledger = await open(); return ledger.snapshot; };
  return { before, view, amend, at: (next, given) => { [day, feed] = [next, given]; }, get ledger() { return ledger; } };
}
const rowOn = (snapshot, date) => snapshot.dailySnapshots.find((item) => item.date === date);
const BOTH = { symbols: `${STOCK},${TENCENT}`, [`shares:${STOCK}`]: '100', [`shares:${TENCENT}`]: '10', [`cost:${TENCENT}`]: '300', cash: '500', debt: '100' };

test('隔天只补成本：昨天的记录一字不动，别的持仓、汇率和标识都不变，读回也在', async () => {
  for (const market of [undefined, null]) {
    const book = await overnight(BOTH, market === null ? { market } : {}); const net = book.view().totals.netCny; near(net, market === null ? 2000 + 3600 + 400 : 2200 + 4000 + 400);
    const after = await book.amend({ [`cost:${STOCK}`]: '16' });
    assert.deepEqual(rowOn(after, DAY), rowOn(book.before, DAY)); near(rowOn(after, DAY).netCny, 6000); near(book.view().totals.netCny, net);
    assert.deepEqual(after.holdings.find((item) => item.symbol === TENCENT), book.before.holdings.find((item) => item.symbol === TENCENT));
    const own = after.holdings.find((item) => item.symbol === STOCK); assert.deepEqual([own.openingCost.price, own.localId, own.createdAt], [16, book.before.holdings.find((item) => item.symbol === STOCK).localId, book.before.holdings.find((item) => item.symbol === STOCK).createdAt]);
    assert.equal(after.ledgerInfo.id, book.before.ledgerInfo.id); assert.equal(after.nextId, 3);
    if (market === null) assert.deepEqual([after.quotes, after.rates], [book.before.quotes, book.before.rates]);
    assert.deepEqual(rowOn(readBook(writeExchange(after)).snapshot, DAY), rowOn(book.before, DAY)); assert.ok(amendable(after));
  }
});

test('隔天给外币持仓补成本，按起点那天记下的汇率折算；改了成本的也是', async () => {
  const book = await overnight({ ...BOTH, [`cost:${TENCENT}`]: '' }); let after = await book.amend({ [`cost:${TENCENT}`]: '300' }); const cost = () => after.holdings.find((item) => item.symbol === TENCENT).openingCost;
  assert.deepEqual([cost().price, cost().fxRate, cost().fxFrom], [300, 0.9, 'day']); after = await book.amend({ [`cost:${TENCENT}`]: '310' }); assert.deepEqual([cost().price, cost().fxRate], [310, 0.9]);
  after = await book.amend({ [`cost:${TENCENT}`]: '' }); assert.equal(cost(), undefined);
});

test('隔天更正股数、现金和负债：昨天的合计用昨天的价格跟着更正，不冒出说不清的变化', async () => {
  for (const market of [undefined, null]) {
    const book = await overnight(BOTH, market === null ? { market } : {}); const after = await book.amend({ [`shares:${STOCK}`]: '200', cash: '800', debt: '300' }); const row = rowOn(after, DAY);
    // 200×20 + 10×400×0.9 = 7,600；7,600 + 800 − 300 = 8,100
    assert.deepEqual([row.totalMarketValueCny, row.cashCny, row.liabilityCny, row.netCny], [7600, 800, 300, 8100]); assert.equal(row.holdings.find((item) => item.symbol === STOCK).shares, 200); assert.equal(row.rates.HKD, 0.9);
    near(book.view().totals.netCny, market === null ? 8100 : 200 * 22 + 4000 + 500); assert.doesNotMatch(JSON.stringify(book.view().history), /unexplained/);
  }
  const book = await overnight(BOTH); const after = await book.amend({ symbols: STOCK, cash: '' }); const row = rowOn(after, DAY);
  assert.deepEqual([row.totalMarketValueCny, row.cashCny, row.cashModelActive, row.netCny, row.holdings.length], [2000, null, false, 1900, 1]);
});

test('隔天补一只漏掉的：查得到昨天的收盘价就更正，查不到就空着，不拿今天的价格补', async () => {
  const first = { symbols: STOCK, [`shares:${STOCK}`]: '100', cash: '500', debt: '100' }; const more = { symbols: BOTH.symbols, [`shares:${TENCENT}`]: '10' };
  const known = await overnight(first, { prices: { dates: [DAY], prices: { [TENCENT]: [390] }, rates: {} } }); const row = rowOn(await known.amend(more), DAY);
  near(row.totalMarketValueCny, 2000 + 10 * 390 * 0.9); near(row.netCny, 5910); assert.equal(row.holdings.length, 2); assert.doesNotMatch(JSON.stringify(known.view().history), /unexplained/);
  for (const prices of [null, { dates: ['2026-08-14'], prices: { [TENCENT]: [390] }, rates: {} }]) { const book = await overnight(first, { prices }); assert.deepEqual((await book.amend(more)).dailySnapshots.map((item) => item.date), [NEXT]); }
});

test('第三天再改，前两天的都还在；起点挪后，以前的不留；清空重来，什么都不留', async () => {
  const book = await overnight({ symbols: STOCK, [`shares:${STOCK}`]: '100', cash: '500', debt: '100' }); await book.amend({ [`cost:${STOCK}`]: '16' }); book.at('2026-08-20', quoted('2026-08-20', 25));
  let after = await book.amend({ [`shares:${STOCK}`]: '200' }); assert.deepEqual(after.dailySnapshots.map((item) => [item.date, item.netCny]), [[DAY, 4400], [NEXT, 4800], ['2026-08-20', 5400]]);
  after = await book.amend({ date: NEXT }); assert.deepEqual(after.dailySnapshots.map((item) => item.date), [NEXT, '2026-08-20']); after = await book.amend({ date: '2026-08-10' }); assert.equal(after.dailySnapshots.length, 2);
  after = await book.amend({ symbols: '', cash: '0', debt: '0' }); assert.deepEqual([after.dailySnapshots, after.yearlyHoldings, after.holdings, after.positionOpeningDate, after.currentCashAsOfDate], [[], [], [], '', ALWAYS]);
});

test('跨年改期初，去年底的持仓还在；改了股数的按去年底的价格更正', async () => {
  const [from, to] = ['2025-12-31', '2026-01-02']; const book = await overnight(BOTH, { from, to, market: quoted(to, 22) }); let after = await book.amend({ [`cost:${STOCK}`]: '16' });
  assert.deepEqual(after.yearlyHoldings.map((item) => item.year), [2026, 2025]); assert.deepEqual(after.yearlyHoldings[1], book.before.yearlyHoldings[0]);
  after = await book.amend({ [`shares:${STOCK}`]: '50' }); near(after.yearlyHoldings[1].totalMarketValueCny, 1000 + 3600); near(rowOn(after, from).totalMarketValueCny, 4600);
});

test('改期初还是同一份账：没记完的草稿还在，同一次点两下只改一次，两页同时改先看一眼', async () => {
  const book = await desk(); await book.begin(opening()); const drafts = createDrafts({ backend: createMemoryBackend(), book: () => book.ledger.book }); await drafts.open(); const draft = drafts.start('cash:new:deposit'); draft.values = { amountCny: '77' }; await drafts.save('cash:new:deposit', draft);
  const other = await book.make(); const op = newOperation(); await book.begin(opening({ cash: '800' }), op); assert.equal(drafts.get('cash:new:deposit').values.amountCny, '77'); const { head } = book.ledger;
  assert.equal((await book.ledger.begin({ date: DAY, ...opening({ cash: '800' }) }, { op })).repeated, true); assert.equal(book.ledger.head, head);
  assert.equal((await other.begin({ date: DAY, ...opening({ cash: '900' }) }, { op: newOperation() })).reason, 'moved');
});

test('隔天只更正现金和负债，昨天的股票市值不动；断网时移除又加回，报价还在；编号不重复，换了起点汇率重取', async () => {
  let book = await overnight(BOTH); let after = await book.amend({ cash: '900', debt: '0' }); const row = rowOn(after, DAY);
  assert.deepEqual([row.totalMarketValueCny, row.cashCny, row.liabilityCny, row.netCny], [5600, 900, 0, 6500]); assert.deepEqual(row.holdings, rowOn(book.before, DAY).holdings);
  after = await book.amend({ date: NEXT }); assert.equal(after.holdings.find((item) => item.symbol === TENCENT).openingCost.fxRate, 0.8);
  book = await overnight(BOTH, { market: null }); after = await book.amend({ symbols: TENCENT }); near(book.view().totals.netCny, 4000); after = await book.amend({ symbols: `${TENCENT},${STOCK}`, [`shares:${STOCK}`]: '100' });
  near(book.view().totals.netCny, 6000); assert.deepEqual(after.holdings.map((item) => item.localId), [2, 3]); assert.equal(after.nextId, 4);
});
