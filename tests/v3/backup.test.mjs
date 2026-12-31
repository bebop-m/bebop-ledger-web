/* H1：备份与恢复。副本清单、恢复、重复导入、认出并入旧版以前的备份。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';
import { installFixedClock } from '../../src/app/fixed-clock.js';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION, blankSnapshot, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { createLedgerStore, KEEP_DAYS } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { readExchange, writeExchange } = await import('../../src/storage/exchange.js');
const { covers, differences, related } = await import('../../src/storage/compare.js');
const { openLedger, previewOf } = await import('../../src/selectors/read-model.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { readBook } = await import('../../src/commands/begin.js');
const { PAGES } = await import('../../src/pages/index.js');
const { createFormat } = await import('../../src/ui/format.js');

const sample = (id) => SAMPLES.find((item) => item.id === id);
const [NORMAL, DAY] = [sampleRaw(sample('normal')), sample('normal').today.slice(0, 10)];
const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const edited = (snapshot, change) => { const next = structuredClone(snapshot); change(next); return next; };
const old = (change) => JSON.stringify(edited(JSON.parse(NORMAL), change));

async function desk({ raw = NORMAL, backend = createMemoryBackend(), market = sample('normal').market } = {}) {
  const at = { now: new Date(`${DAY}T10:00:00`), raw };
  const env = () => { at.now = new Date(at.now.getTime() + 1000); return { market, today: at.now, now: at.now.getTime() }; };
  const store = createLedgerStore({ backend, readLegacy: () => at.raw, now: () => at.now, blank: blankSnapshot(`lg_blank${newOperation()}`) });
  const ledger = createLedger({ store, env, pause: async () => {} }); await ledger.open();
  const deposit = async (amountCny) => { const answer = await ledger.submit({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: String(amountCny), note: '' } }, { op: newOperation() }); assert.ok(answer.ok, JSON.stringify(answer)); };
  const view = (snapshot = ledger.snapshot) => previewOf(snapshot, { market, today: at.now });
  const page = (ui, hidden = false) => clean(PAGES.backup({ view: view(), f: createFormat(hidden), ui, params: {}, ledger, nameOf: (symbol) => symbol }));
  return { at, backend, store, ledger, deposit, view, page };
}

/* ── 认出版本差异 ── */
test('并入旧版改动以后，再导入并入之前的备份：新格式、去掉标记的、旧版导出的，都认得出少了旧版的改动', async () => {
  const forms = {
    新格式: (snapshot) => writeExchange(snapshot),
    没有标记: (snapshot) => writeExchange(edited(snapshot, (item) => { delete item.ledgerInfo.legacy; })),
    旧版导出: () => JSON.stringify({ exportedAt: '2026-08-18', state: edited(JSON.parse(NORMAL), (item) => { item.holdings.forEach((one) => { one.effectiveQuantity = one.quantity; }); }) })
  };
  for (const [name, make] of Object.entries(forms)) {
    const { at, store } = await desk(); let now = await store.open(); await store.commit(now.snapshot, { expected: 0 }); now = await store.open(); const file = make(now.snapshot);
    at.raw = old((item) => { item.liabilityCny = 421; }); now = await store.open(); assert.equal(now.legacyChanged, true);
    await store.commit(edited(now.snapshot, (item) => { item.liabilityCny = 421; }), { expected: now.head, mergedLegacy: now.mark }); now = await store.open(); assert.equal(now.legacyChanged, false);
    const merged = writeExchange(now.snapshot);
    assert.equal((await store.replace(readExchange(file).snapshot, { expected: now.head })).ok, true); now = await store.open(); assert.equal(now.legacyChanged, true, name);
    // 再导入并入之后的那份，差异消失
    assert.equal((await store.replace(readExchange(merged).snapshot, { expected: now.head })).ok, true); assert.equal((await store.open()).legacyChanged, false, name);
  }
});

test('文件没有标记时重新比内容：装全了不误报，和旧版无关的账不算，换设备也一样', async () => {
  const { store } = await desk(); let now = await store.open(); await store.commit(now.snapshot, { expected: 0 }); now = await store.open();
  await store.replace(readExchange(NORMAL).snapshot, { expected: now.head }); now = await store.open(); assert.equal(now.legacyChanged, false, '和旧版一样');
  await store.replace(upgradeSnapshot(JSON.parse(old((item) => { item.trades.pop(); }))), { expected: now.head }); now = await store.open(); assert.equal(now.legacyChanged, true, '少一笔买卖');
  // 另一台设备：旧版那里已经是并入之后的样子，拿来并入之前的文件
  const first = await desk(); await first.deposit(1); const file = writeExchange(first.ledger.snapshot);
  const second = await desk({ raw: old((item) => { item.liabilityCny = 421; }) }); await second.store.replace(readExchange(file).snapshot, { expected: 0 }); assert.equal((await second.store.open()).legacyChanged, true);
  const own = await desk(); await own.ledger.begin({ date: DAY, symbols: '', cash: '5', debt: '0' }, { op: newOperation() }); assert.equal((await own.store.open()).legacyChanged, false, '新建的账和旧版无关');
});

test('是否装全：逐项改一处都看得出，多出来的和行情不算，写法不同不算', () => {
  const base = JSON.parse(sampleRaw(sample('deleted')).length > NORMAL.length ? sampleRaw(sample('deleted')) : NORMAL);
  assert.equal(covers(base, base), true);
  assert.equal(covers(edited(base, (item) => { item.trades.push({ ...item.trades[0], id: 'tr_extra' }); item.quotes = {}; item.activePage = 'income'; item.trades = item.trades.map((one) => Object.fromEntries(Object.entries(one).reverse())); }), base), true);
  const changes = { 负债: (item) => { item.liabilityCny = 12345; }, 现金: (item) => { item.currentCashCny = 1.23; }, 成交价: (item) => { item.trades[0].price += 0.01; }, 少一笔: (item) => { item.trades.shift(); }, 股数: (item) => { item.holdings[0].quantity += 1; }, 少一条股息: (item) => { item.dividendLedger.shift(); }, 少一天快照: (item) => { item.dailySnapshots.shift(); } };
  for (const [name, change] of Object.entries(changes)) { const next = edited(base, change); assert.notDeepEqual(next, base, name); assert.equal(covers(next, base), false, name); }
  const marked = edited(base, (item) => { item.recordTombstones = { ...item.recordTombstones, tradeIds: ['tr_gone'] }; }); assert.deepEqual([covers(base, marked), covers(marked, base)], [false, true], '丢了删除标记');
  assert.equal(covers(edited(base, (item) => { item.trades.splice(1, 0, { ...item.trades[0] }); item.trades.shift(); }), base), true, '顺序不算'); assert.equal(covers(null, base), false);
});

test('并入以后又在新版改过，自己的备份仍算包含旧版那次改动；只有现金的账也认得出并入之前的备份', async () => {
  const only = JSON.stringify({ version: 5, holdings: [], currentCashCny: 100, currentCashAsOfDate: DAY, liabilityCny: 0 });
  for (const raw of [NORMAL, only]) {
    const { at, store } = await desk({ raw }); await store.commit((await store.open()).snapshot, { expected: 0 }); let now = await store.open(); const early = writeExchange(now.snapshot);
    at.raw = JSON.stringify({ ...JSON.parse(raw), liabilityCny: 421 }); now = await store.open(); await store.commit(edited(now.snapshot, (item) => { item.liabilityCny = 421; }), { expected: now.head, mergedLegacy: now.mark });
    now = await store.open(); await store.commit(edited(now.snapshot, (item) => { item.liabilityCny = 400; }), { expected: now.head }); now = await store.open(); const late = writeExchange(now.snapshot);
    await store.replace(readExchange(early).snapshot, { expected: now.head }); now = await store.open(); assert.equal(now.legacyChanged, true); await store.replace(readExchange(late).snapshot, { expected: now.head }); now = await store.open(); assert.deepEqual([now.legacyChanged, now.snapshot.liabilityCny], [false, 400]);
  }
});

test('两笔一模一样的只有一笔不算装全；旧版整理过写法的算装全；自动估的派息不算差别', () => {
  const base = JSON.parse(NORMAL); const flow = { date: DAY, amountCny: 5, type: 'deposit', id: 'cf_same' }; const twice = edited(base, (item) => { item.cashFlows = [flow, flow]; }); const once = edited(base, (item) => { item.cashFlows = [flow]; });
  assert.deepEqual([covers(once, twice), covers(twice, once)], [false, true]);
  const plain = edited(base, (item) => { item.cashFlows = [{ ...flow, amountCny: '5' }]; }); assert.deepEqual([covers(once, plain), related(once, plain)], [true, true]);
  const guess = { id: 'dv_guess', sourceId: '600519.SH|2026-09-01|1|CNY', symbol: '600519.SH', exDate: '2026-09-01', amountPerShare: 1, shares: 1, currency: 'CNY', confidence: 'estimated' };
  assert.deepEqual(['estimated', 'manual'].map((confidence) => differences(base, edited(base, (item) => { item.dividendLedger.push({ ...guess, confidence }); })).more), [0, 1]);
});

/* ── 首轮验收整改 H1-01、H1-02 ── */
test('唯一的一条记录被更正过，仍认得出是同一本账：入金、买卖、打新、手动补录的派息、持仓', () => {
  const book = (family, item) => upgradeSnapshot({ version: 5, holdings: [], currentCashCny: 1, liabilityCny: 0, [family]: [item] });
  const at = '2026-08-01T02:03:04.567Z';
  const cases = [
    ['cashFlows', { id: 'cf_mb1x9_k2j3h4', date: DAY, type: 'deposit', amountCny: 100 }, { amountCny: 180, date: '2026-08-02' }],
    ['trades', { id: 'tr_mb1x9_k2j3h4', date: DAY, symbol: '600900.SH', side: 'buy', shares: 100, price: 20 }, { price: 21 }],
    ['ipoRounds', { id: 'ipo_mb1x9_k2j3h4', name: '示例新股', buyDate: DAY, shares: 500, costPerShare: 10 }, { costPerShare: 11 }],
    ['dividendLedger', { id: 'dv_mb1x9k2j3h4', symbol: '600900.SH', exDate: DAY, amountPerShare: 1, shares: 100, netCny: 100, confirmed: true }, { netCny: 90 }],
    ['holdings', { symbol: '600900.SH', quantity: 100, createdAt: at }, { quantity: 200 }]
  ];
  for (const [family, item, change] of cases) {
    const [before, after] = [book(family, item), book(family, { ...item, ...change })]; assert.notEqual(before.ledgerInfo.id, after.ledgerInfo.id);
    assert.deepEqual([related(before, after), related(after, before), covers(after, before)], [true, true, false], family); assert.deepEqual(differences(before, after), { more: 0, less: 0, changed: 1, balances: false }, family);
  }
  // 别人的账里也会有的，不能当成身份
  const apart = [
    ['cashFlows', { id: 'cf_1', date: DAY, type: 'deposit', amountCny: 100 }, { amountCny: 180, date: '2026-08-02' }],
    ['trades', { id: 'tr_1', date: DAY, symbol: '600900.SH', side: 'buy', shares: 100, price: 20 }, { price: 21, symbol: '600036.SH' }],
    ['dividendLedger', { id: 'div_600900_SH_2026_08_18_1_CNY', symbol: '600900.SH', exDate: DAY, amountPerShare: 1, shares: 100, netCny: 100, confirmed: true }, { shares: 300, netCny: 300 }],
    ['holdings', { symbol: '600900.SH', quantity: 100, createdAt: '' }, { quantity: 200 }],
    ['holdings', { symbol: '600900.SH', quantity: 100, createdAt: '2026-08-01T02:00:00Z' }, { quantity: 200 }],
    ['yearlyManual', { year: 2025, dividendCny: 1 }, { dividendCny: 2 }]
  ];
  for (const [family, item, change] of apart) assert.equal(related(book(family, item), book(family, { ...item, ...change })), false, `${family} ${item.id || ''}`);
  const [one, two] = [100, 180].map((amountCny) => book('cashFlows', { id: 'cf_1', date: DAY, type: 'deposit', amountCny })); assert.equal(related(one, two), true, '按次序补的编号，日期和种类也相同就算');
});

test('看不出和旧版有关的账：不误报，也不说它包含旧版；存成文件、接着记、换回都一样，旧版再变时看得出来', async () => {
  const { at, store } = await desk(); let now = await store.open(); const { mark } = now;
  const other = upgradeSnapshot({ version: 5, holdings: [], currentCashCny: 5, currentCashAsOfDate: DAY, liabilityCny: 0 });
  const state = async (changed, name) => { now = await store.open(); assert.deepEqual([now.legacyChanged, now.seen === now.mark, now.snapshot.ledgerInfo.legacy === now.mark], [changed, false, false], name); };
  await store.replace(other, { expected: 0 }); await state(false, '换上'); const kept = now.head;
  await store.commit(edited(now.snapshot, (item) => { item.liabilityCny = 3; }), { expected: now.head }); await state(false, '接着记');
  await store.restore(kept, { expected: now.head }); await state(false, '退回'); assert.equal(now.chosen, false);
  assert.notEqual(readExchange(writeExchange(now.snapshot)).snapshot.ledgerInfo.legacy, mark);
  await store.restore(1, { expected: now.head }); now = await store.open(); assert.deepEqual([now.legacyChanged, now.seen], [false, mark], '换回旧版那份');
  // 换过无关的账以后，再导入这本账缺了一笔的旧文件，照样认得出
  await store.restore(kept, { expected: now.head }); now = await store.open(); await store.replace(upgradeSnapshot(JSON.parse(old((item) => { item.trades.pop(); }))), { expected: now.head }); await state(true, '无关的账之后导入缺一笔的');
  await store.restore(kept, { expected: now.head }); at.raw = old((item) => { item.liabilityCny = 421; }); await state(true, '旧版又变');
  await store.replace(other, { expected: now.head }); await state(true, '已有的信号不因换一份而消掉');
  await store.commit(now.snapshot, { expected: now.head, mergedLegacy: now.mark }); now = await store.open(); assert.deepEqual([now.legacyChanged, now.seen === now.mark], [false, true]);
});

test('这台设备没有旧版账本：文件自己记着的那次内容原样留着，以后拿回去仍对得上', async () => {
  const from = await desk(); await from.deposit(1); const file = readExchange(writeExchange(from.ledger.snapshot)).snapshot; const { legacy } = file.ledgerInfo; assert.ok(legacy);
  const { store } = await desk({ raw: null }); await store.replace(file, { expected: 0 }); const now = await store.open(); assert.deepEqual([now.legacyChanged, now.seen, now.snapshot.ledgerInfo.legacy], [false, legacy, legacy]);
});

test('同一天的普通息和特别息是两笔：少一笔、多一笔、改一笔、换一笔分得清，和次序无关', () => {
  const base = JSON.parse(NORMAL); const first = base.dividendLedger.find((item) => item.id === 'div_01'); const sourceOf = (amount) => `${first.symbol}|${first.exDate}|${amount}|CNY`;
  const extra = { ...first, id: 'div_special', sourceId: sourceOf(0.05), amountPerShare: 0.05, grossCny: 100, netCny: 100 }; const third = { ...extra, id: 'div_third', sourceId: sourceOf(0.03), amountPerShare: 0.03, grossCny: 60, netCny: 60 };
  const rest = base.dividendLedger.filter((item) => item !== first); const book = (...items) => ({ ...base, dividendLedger: items }); const count = (left, right) => { const { more, less, changed } = differences(left, right); return [more, less, changed]; };
  for (const flip of [(items) => items, (items) => [...items].reverse()]) {
    const both = book(...flip([extra, first, ...rest])); const less = book(first, ...rest);
    assert.deepEqual(count(both, less), [0, 1, 0]); assert.deepEqual(count(less, both), [1, 0, 0]); assert.deepEqual(count(both, book(first, ...rest, extra)), [0, 0, 0]);
    assert.deepEqual(count(both, book({ ...extra, netCny: 90 }, first, ...rest)), [0, 0, 1]); assert.deepEqual(count(both, book({ ...first, netCny: 400 }, ...rest)), [0, 1, 1], '少一笔又改一笔');
    assert.deepEqual(count(both, book(third, first, ...rest)), [1, 1, 0], '换成另一笔'); assert.deepEqual(count(both, book(extra, extra, first, ...rest)), [1, 0, 0], '一模一样的也逐笔数'); assert.deepEqual(count(book(extra, extra, first, ...rest), both), [0, 1, 0], '一模一样的少一笔');
    assert.deepEqual(count(both, book({ ...extra, id: 'div_renamed' }, first, ...rest)), [0, 0, 1], '整理后编号变了，仍是同一笔'); assert.deepEqual(count(both, book({ ...extra, exDate: '2026-01-16' }, first, ...rest)), [0, 0, 1], '改除息日');
  }
});

/* ── 副本清单 ── */
test('一天记很多笔，前几天的副本还在；只留最近七个有记录的日子', async () => {
  const { at, store } = await desk(); let { snapshot } = await store.open(); let head = 0; const expected = [];
  for (let day = 1; day <= 9; day += 1) for (let turn = 1; turn <= 6; turn += 1) {
    at.now = new Date(2026, 8, day, 10, turn); const saved = await store.commit(edited(snapshot, (item) => { item.liabilityCny = day * 100 + turn; }), { expected: head }); assert.ok(saved.ok); ({ revision: head, snapshot } = saved); if (turn === 6) expected.unshift(head);
  }
  const list = await store.history(); const revisions = list.map((item) => item.revision);
  assert.equal(KEEP_DAYS, 7); assert.deepEqual(revisions, [...new Set([head, head - 1, head - 2, head - 3, head - 4, ...expected.slice(0, 7), 1])]);
  assert.deepEqual([list.at(-1).why, list[0].why], ['origin', '']); assert.equal((await store.peek(expected[3])).liabilityCny, 606);
});

test('空间不够时先清掉前几天的副本，这一笔照样记下', async () => {
  const inner = createMemoryBackend(); let limit = Infinity;
  const backend = { run: (mode, work) => inner.run(mode, (tx) => work({ ...tx, put: async (table, key, value) => { if (table === 'records' && (await tx.keys('records')).length >= limit) throw Object.assign(new Error('满了'), { name: 'QuotaExceededError' }); return tx.put(table, key, value); } })) };
  const { at, store } = await desk({ backend }); let { snapshot } = await store.open(); let head = 0;
  const save = async (day, value) => { at.now = new Date(2026, 8, day, 10); const saved = await store.commit(edited(snapshot, (item) => { item.liabilityCny = value; }), { expected: head }); assert.ok(saved.ok, saved.reason); ({ revision: head, snapshot } = saved); };
  for (let day = 1; day <= 6; day += 1) await save(day, day); limit = 3; await save(7, 777);
  assert.equal((await store.open()).snapshot.liabilityCny, 777); assert.deepEqual((await store.history()).map((item) => item.revision), [head, head - 1, 1]);
});

test('坏的副本不列出来，正在用的这份也不列；读不出来的给空', async () => {
  const { backend, ledger, deposit, store } = await desk(); for (const amount of [1, 2, 3]) await deposit(amount);
  const all = (await ledger.copies()).map((item) => item.revision); assert.deepEqual(all, [3, 2, 1]);
  await backend.run('readwrite', async (tx) => { const { key } = await tx.get('commits', 2); await tx.put('records', key, { text: '{' }); });
  assert.deepEqual((await ledger.copies()).map((item) => item.revision), [3, 1]); assert.deepEqual([await store.peek(2), await store.peek(99)], [null, null]);
});

/* ── 恢复 ── */
test('恢复到早先一份：流水和现金回到当时，换下来的那份留着，能换回来；“之前的账本”不变', async () => {
  const { ledger, deposit, view, store } = await desk({ raw: null }); await ledger.begin({ date: DAY, symbols: '', cash: '1000', debt: '0' }, { op: newOperation() }); await deposit(200); const other = ledger.head;
  await ledger.adopt(readBook(NORMAL).snapshot, { op: newOperation() }); assert.equal(ledger.previous, other); const start = view().totals.cashCny; await deposit(300); const target = ledger.head; await deposit(50); await deposit(7);
  assert.equal(view().totals.cashCny, start + 357);
  const back = await ledger.swapBack(target); assert.ok(back.ok); assert.equal(view().totals.cashCny, start + 300); assert.equal(ledger.previous, other, '仍指着另一本');
  assert.equal((await store.history()).find((item) => item.revision === back.returned).why, 'replaced');
  assert.ok((await ledger.swapBack(back.returned)).ok); assert.equal(view().totals.cashCny, start + 357);
  assert.ok((await ledger.swapBack(ledger.previous)).ok); assert.equal(view().totals.cashCny, 1200);
});

test('每份样本：备份、恢复到隔离的空库，重算出来的每个数都一样', async () => {
  for (const item of SAMPLES) {
    const restore = installFixedClock(item.today, { frozen: true });
    try {
      const options = { market: item.market, reports: item.reports || null, fundamentals: item.fundamentals || null, today: new Date() };
      const from = createLedgerStore({ backend: createMemoryBackend(), readLegacy: () => sampleRaw(item) }); const opened = await from.open(); const saved = await from.commit(opened.snapshot, { expected: 0 }); assert.ok(saved.ok, item.id);
      const { snapshot, problem } = readBook(writeExchange(saved.snapshot)); if (problem === 'template') continue; assert.equal(problem, undefined, item.id);
      const to = createLedgerStore({ backend: createMemoryBackend() }); assert.ok((await to.replace(snapshot, { expected: 0 })).ok, item.id);
      const viewOf = (value, more = {}) => structuredClone(openLedger(typeof value === 'string' ? value : JSON.stringify(value), { ...options, ...more }).view);
      assert.deepEqual(viewOf((await to.open()).snapshot, { supported: LEDGER_VERSION }), viewOf(sampleRaw(item)), item.id);
    } finally { restore(); }
  }
});

test('同一份备份导入两次、换着导入：没有重复，也没有丢', async () => {
  const { ledger, deposit, view } = await desk(); await deposit(100); const early = readBook(writeExchange(ledger.snapshot)).snapshot; await deposit(20); const late = readBook(writeExchange(ledger.snapshot)).snapshot;
  const facts = () => { const { totals, cashFlows, trades } = view(); return [totals.cashCny, totals.netCny, cashFlows.length, trades.length]; }; const now = facts(); const { head } = ledger;
  const again = await ledger.adopt(late, { op: newOperation() }); assert.deepEqual([again.repeated, ledger.head, facts()], [true, head, now]);
  await ledger.adopt(early, { op: newOperation() }); assert.deepEqual([facts()[0], facts()[2]], [now[0] - 20, now[2] - 1]); assert.equal((await ledger.adopt(early, { op: newOperation() })).repeated, true);
  await ledger.adopt(late, { op: newOperation() }); assert.deepEqual(facts(), now);
});

test('退回最初那份以后旧版又变：换上最新的，留着的备份都还在；特意退到更早一份的不动', async () => {
  const { at, ledger, deposit, store } = await desk(); await deposit(100); const kept = ledger.head; assert.ok((await ledger.swapBack(1)).ok);
  at.raw = old((item) => { item.liabilityCny = 421; }); let now = await store.open(); assert.deepEqual([now.legacyChanged, now.chosen], [true, false]);
  assert.ok((await store.renew({ expected: now.head })).ok); now = await store.open(); assert.deepEqual([now.legacyChanged, now.snapshot.liabilityCny], [false, 421]); assert.ok(await store.peek(kept), '记过的那份没有被清掉');
  assert.ok((await store.restore(1, { expected: now.head })).ok); now = await store.open(); assert.deepEqual([now.legacyChanged, now.chosen], [true, true]);
});

/* ── 页面 ── */
test('两份相差几笔：多的、少的、改过的分开数，别人的账不比', () => {
  const now = JSON.parse(NORMAL); const next = edited(now, (item) => { item.trades.shift(); item.trades[0].price += 1; item.cashFlows.push({ id: 'cf_x', date: DAY, amountCny: 5, type: 'deposit' }); });
  assert.deepEqual(differences(now, next), { more: 1, less: 1, changed: 1, balances: false }); assert.equal(related(now, next), true); assert.equal(related(now, blankSnapshot('lg_z')), false);
});

test('页面：副本写明时间和来由，恢复前看得到差几笔；隐藏金额时不露数；演示和空账各有说明', async () => {
  const { ledger, deposit, view, page } = await desk(); assert.match(page({ copies: [] }), /还没有副本/); await deposit(100); await deposit(200);
  const copies = await ledger.copies(); const list = page({ copies }); assert.match(list, /可恢复副本 今天 10:00 自动保留 · 入金之后 今天 10:00 最初收进来的账本.*存一份备份文件.*不含同步凭据/);
  const [item] = copies; const snapshot = await ledger.copy(item.revision); const ui = { tab: 2, copies, chosen: { item, snapshot, view: view(snapshot) } };
  const cash = view(snapshot).totals.cashCny.toLocaleString('en-US', { minimumFractionDigits: 2 }); const shown = page(ui);
  assert.ok(shown.includes(cash)); assert.match(shown, /现在有，这份没有 1 笔.*恢复这一份/); assert.ok(!page(ui, true).includes(cash));
  assert.match(page({ tab: 2, copies, chosen: { item, snapshot: null } }), /读不出来.*现在的账本没有变/); assert.match(page({ tab: 0 }), /选择账本文件/);
  assert.match(clean(PAGES.backup({ demo: true, ui: {} })), /这是演示账本/);
});
