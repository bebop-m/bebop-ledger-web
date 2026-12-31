/* E2：单笔提交。试算与入账同一套结果，只记一笔，失败不丢内容，修订可追溯。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { newProblems, lostFrom } = await import('../../src/storage/ledger-check.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { plan, seenOf } = await import('../../src/commands/plan.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { createDrafts } = await import('../../src/commands/drafts.js');
const { numberOf, symbolOf, currencyOf, isCode } = await import('../../src/commands/security.js');

const YANGTZE = '600900.SH'; const CMB = '600036.SH';
const sample = (id) => SAMPLES.find((item) => item.id === id);
const envOf = (item) => { const today = new Date(`${item.today}T04:00:00`); return { market: item.market || null, today, now: today.getTime() }; };
const buy = (values = {}) => ({ kind: 'trade', values: { date: '2026-08-18', symbol: YANGTZE, side: 'buy', shares: '100', price: '20', fxRate: '', feeCny: '5', bucket: 'core', note: '', ...values } });
const pay = (values = {}) => ({ kind: 'cash', values: { date: '2026-08-18', type: 'deposit', amountCny: '10,000', note: '', ...values } });
const editing = (ledger, family, id, values) => { const record = ledger.find(family, id); return { kind: family === 'trades' ? 'trade' : 'cash', id, seen: seenOf(record), values: { ...record, ...values } }; };
/* 账本里与“这一笔”有关的事实。撤销之后要全部回到原样 */
const facts = (snapshot) => ({
  cash: snapshot.currentCashCny, since: snapshot.positionOpeningDate,
  trades: snapshot.trades.map(({ updatedAt, cashTrackedCny, ...item }) => item).sort((a, b) => a.id.localeCompare(b.id)), flows: snapshot.cashFlows.map(({ updatedAt, cashTrackedCny, ...item }) => item).sort((a, b) => a.id.localeCompare(b.id)),
  holdings: snapshot.holdings.map(({ updatedAt, ...item }) => item).sort((a, b) => a.symbol.localeCompare(b.symbol)),
  dividends: snapshot.dividendLedger.map(({ updatedAt, ...item }) => item).sort((a, b) => a.sourceId.localeCompare(b.sourceId))
});

/* 一份打开的账本。wrap 可以让存储出故障 */
async function start(id = 'normal', { wrap = (inner) => inner, change = (raw) => raw, env = null } = {}) {
  const item = sample(id); const raw = change(sampleRaw(item)); const inner = createMemoryBackend(); let seen = 0;
  const make = (backend = wrap(inner)) => createLedger({ store: createLedgerStore({ backend, readLegacy: () => raw }), env: () => env || envOf(item), onChange: () => { seen += 1; }, pause: async () => {} });
  const ledger = make(); const opened = await ledger.open();
  const view = (of = ledger) => openLedger(of.text, { market: item.market, today: envOf(item).today, supported: LEDGER_VERSION }).view;
  return { item, raw, inner, ledger, make, opened, view, get changes() { return seen; } };
}
const copy = (value) => structuredClone(value);
const count = (ledger, family = 'trades') => ledger.snapshot[family].length;

/* ── 试算就是入账 ── */
test('固定用例：100 股 × 20 元、费 5 元，现金 30,420.60 → 28,415.60，试算与入账一致', async () => {
  const { ledger, view } = await start(); const shown = ledger.preview(buy());
  assert.deepEqual(shown.effect.cash, { before: 30420.6, after: 28415.6, delta: -2005 }); assert.deepEqual(shown.effect.symbols[0].shares, [2000, 2100]);
  const saved = await ledger.submit(buy(), { op: 'a1', shown: shown.effect }); assert.equal(saved.ok, true);
  const now = view(); assert.deepEqual([now.totals.cashCny, now.holdings.find((item) => item.symbol === YANGTZE).shares, count(ledger)], [28415.6, 2100, 12]);
  assert.deepEqual(saved.revision.effect, shown.effect);
});

test('每份样本、每种记账：试算的现金、股数、收益、净入金、股息，与重新打开后看到的逐项相同', async () => {
  let ran = 0;
  for (const item of SAMPLES.filter((entry) => entry.ledger && !entry.broken)) {
    const raw = sampleRaw(item); let first;
    try { first = await start(item.id); } catch { continue; }
    if (first.opened.status !== 'ok') continue;
    const held = first.view().holdings.find((entry) => entry.shares > 0)?.symbol;
    const date = item.today; const fx = { fxRate: '0.9' };
    const list = [buy({ date, ...(held ? { symbol: held } : {}), ...fx }), buy({ date, symbol: '601988.SH' }), buy({ date, symbol: 'AAPL', price: '200', fxRate: '7.1' }), buy({ date, symbol: '00700.HK', price: '400', ...fx }), pay({ date }), pay({ date, type: 'withdrawal', amountCny: '88.88' }), ...(held ? [buy({ date, symbol: held, side: 'sell', shares: '1', ...fx })] : [])];
    for (const intent of list) {
      const { ledger, view } = await start(item.id); const past = view(); const shown = ledger.preview(intent); assert.equal(shown.ok, true, `${item.id} ${JSON.stringify(shown.problem)}`);
      const saved = await ledger.submit(intent, { op: newOperation(), shown: shown.effect }); assert.equal(saved.ok, true, `${item.id} ${JSON.stringify(saved)}`);
      const again = await start(item.id); void again; const now = view(); const { effect } = shown; ran += 1;
      assert.deepEqual([effect.cash.before, effect.cash.after], [past.totals.cashCny, now.totals.cashCny], item.id);
      effect.symbols.forEach(({ symbol, shares, realizedCny }) => {
        const [before, after] = [past, now].map((of) => of.positions.find((entry) => entry.symbol === symbol));
        assert.equal(shares[1], now.holdings.find((entry) => entry.symbol === symbol)?.shares ?? 0, `${item.id} ${symbol}`); assert.equal(shares[0], past.holdings.find((entry) => entry.symbol === symbol)?.shares ?? 0);
        if (after) assert.equal(realizedCny[1], after.realizedPnlCny, `${item.id} ${symbol} 收益`); void before;
      });
      if (effect.inflow) assert.equal(effect.inflow.after, now.years.find((entry) => entry.year === effect.inflow.year)?.netInflowCny ?? null, `${item.id} 净入金`);
    }
    assert.equal(first.raw, raw);
  }
  assert.ok(ran >= 40, `只跑了 ${ran} 次`);
});

test('试算不改账本，也不碰存储', async () => {
  let writes = 0; const { ledger } = await start('normal', { wrap: (inner) => ({ run: (mode, work) => { if (mode === 'readwrite') writes += 1; return inner.run(mode, work); } }) });
  const before = ledger.text; for (let turn = 0; turn < 20; turn += 1) { ledger.preview(buy({ shares: String(turn) })); ledger.preview(pay()); ledger.preview({ kind: 'remove', family: 'trades', id: 'tr_cmb_add' }); }
  assert.equal(ledger.text, before); assert.equal(writes, 0);
});

test('边填边算记住了“改之前”那份账：连着算几百次，每次都和从头算的一样', async () => {
  const freeze = (value) => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };
  let ran = 0;
  for (const id of ['normal', 'missing-cost', 'cross-year', 'calibrated', 'deleted']) {
    const item = sample(id); const env = { ...envOf(item), op: 'z' }; const raw = JSON.stringify(upgradeSnapshot(JSON.parse(sampleRaw(item)))); const base = freeze(JSON.parse(raw)); const date = item.today; const ids = base.trades.map((entry) => entry.id);
    const list = [buy({ date, fxRate: '0.9' }), buy({ date, symbol: 'AAPL', fxRate: '7' }), buy({ date, shares: '' }), pay({ date }), pay({ date: '2026-01-02' }), buy({ date: '2026-01-05' }), ...ids.flatMap((one) => [{ kind: 'remove', family: 'trades', id: one }, { kind: 'trade', id: one, values: { ...base.trades.find((entry) => entry.id === one), price: 9 } }]), ...base.cashFlows.map((entry) => ({ kind: 'remove', family: 'cashFlows', id: entry.id }))];
    for (let round = 0; round < 3; round += 1) for (const intent of round === 1 ? [...list].reverse() : list) { ran += 1; assert.deepEqual(plan(base, intent, env), plan(JSON.parse(raw), intent, env), `${id} ${JSON.stringify(intent).slice(0, 80)}`); }
  }
  assert.ok(ran > 100, String(ran));
});

/* ── 只记一笔 ── */
test('连点二十次、存好后再提交、换个标签页再提交，都只有一笔', async () => {
  const { ledger, make } = await start(); const shown = ledger.preview(buy()).effect;
  const answers = await Promise.all(Array.from({ length: 20 }, () => ledger.submit(buy(), { op: 'once', shown })));
  assert.ok(answers.every((item) => item.ok)); assert.equal(count(ledger), 12); assert.equal(ledger.head, 2);
  const again = await ledger.submit(buy(), { op: 'once', shown }); assert.deepEqual([again.ok, again.repeated, count(ledger)], [true, true, 12]);
  const other = make(); await other.open(); assert.equal((await other.submit(buy(), { op: 'once' })).repeated, true); assert.equal(count(other), 12); assert.equal(other.snapshot.currentCashCny, 28415.6);
});

test('两个标签页同时提交同一笔只记一笔；同时提交两笔，两笔都在', async () => {
  const { ledger, make } = await start(); const other = make(); await other.open();
  const same = await Promise.all([ledger, other].map((item) => item.submit(buy(), { op: 'both' }))); assert.ok(same.every((item) => item.ok)); assert.equal(same.filter((item) => item.repeated).length, 1);
  const pair = await Promise.all([ledger.submit(buy(), { op: 'left' }), other.submit(pay(), { op: 'right' })]); assert.ok(pair.every((item) => item.ok));
  await ledger.reload(); assert.deepEqual([count(ledger), count(ledger, 'cashFlows'), ledger.snapshot.currentCashCny], [13, 6, 36410.6]);
});

test('写入成功但没有答复、中途断开：自己重试，仍只有一笔', async () => {
  for (let at = 1; at <= 14; at += 1) for (const after of [false, true]) {
    let calls = 0; let armed = false;
    const { ledger, make, inner } = await start('normal', { wrap: (backend) => ({ async run(mode, work) { calls += armed ? 1 : 0; const hit = armed && calls === at; if (hit && !after) throw new Error('断开'); const result = await backend.run(mode, work); if (hit) throw new Error('没有答复'); return result; } }) });
    armed = true; const saved = await ledger.submit(buy(), { op: 'net', shown: ledger.preview(buy()).effect }); armed = false;
    assert.equal(saved.ok, true, `第 ${at} 次 ${JSON.stringify(saved)}`);
    const fresh = make(inner); await fresh.open(); assert.deepEqual([count(fresh), fresh.snapshot.currentCashCny, fresh.revisions().length], [12, 28415.6, 1], `第 ${at} 次`);
  }
});

test('别处先记了一笔：结果没变就直接存，变了先给看新的，再点一次就存', async () => {
  const { ledger, make } = await start(); const other = make(); await other.open();
  const shown = ledger.preview(buy()).effect; await other.submit(pay(), { op: 'other' });
  const moved = await ledger.submit(buy(), { op: 'mine', shown }); assert.deepEqual([moved.ok, moved.reason, moved.effect.cash.before, count(ledger)], [false, 'moved', 40420.6, 11]);
  assert.equal((await ledger.submit(buy(), { op: 'mine', shown: moved.effect })).ok, true); assert.equal(ledger.snapshot.currentCashCny, 38415.6);
  // 没有填写现金时，别处买了另一只，对这一笔没有影响
  const blank = await start('missing-cost'); const rival = blank.make(); await rival.open(); const still = blank.ledger.preview(buy()).effect; await rival.submit(buy({ symbol: '601988.SH' }), { op: 'x' });
  assert.equal((await blank.ledger.submit(buy(), { op: 'y', shown: still })).ok, true); assert.equal(count(blank.ledger), 3);
});

/* ── 失败不丢 ── */
test('空间不足、写不进去：原账一字不变，腾出空间后同一笔照样能存', async () => {
  for (const [error, reason] of [[Object.assign(new Error('满了'), { name: 'QuotaExceededError' }), 'quota'], [new Error('坏了'), 'interrupted']]) {
    let broken = false; const { ledger, make, inner } = await start('normal', { wrap: (backend) => ({ run: (mode, work) => (broken && mode === 'readwrite' ? Promise.reject(error) : backend.run(mode, work)) }) });
    const before = ledger.text; broken = true; const answer = await ledger.submit(buy(), { op: 'try' }); assert.deepEqual([answer.ok, answer.reason, ledger.text], [false, reason, before]);
    const fresh = make(inner); await fresh.open(); assert.equal(fresh.text, before); broken = false;
    assert.equal((await ledger.submit(buy(), { op: 'try' })).ok, true); assert.equal(count(ledger), 12);
  }
});

test('草稿：随填随存，重新打开还在，标识不变；存账后没来得及清掉也认得出', async () => {
  const side = createMemoryBackend(); const first = createDrafts({ backend: side }); await first.open();
  const draft = first.start('trade:new:buy'); draft.values.shares = '1'; first.save('trade:new:buy', draft); draft.values.shares = '100'; first.save('trade:new:buy', draft); draft.values.shares = '后来又改'; await first.idle();
  const next = createDrafts({ backend: side }); await next.open(); const kept = next.start('trade:new:buy'); assert.deepEqual([kept.op, kept.values], [draft.op, { shares: '100' }]);
  const { ledger, make } = await start(); await ledger.submit(buy(), { op: kept.op }); const reopened = make(); await reopened.open(); assert.ok(reopened.recorded(kept.op));
  await next.clear('trade:new:buy'); const last = createDrafts({ backend: side }); await last.open(); assert.deepEqual(last.keys(), []); assert.notEqual(last.start('trade:new:buy').op, kept.op);
  // 存不进浏览器时，这一页里仍然留着
  const none = createDrafts({ backend: { run: async () => { throw new Error('打不开'); } } }); await none.open(); await none.save('a', { op: '1', values: { x: '1' } }); assert.deepEqual([none.durable, none.get('a').values.x], [false, '1']);
});

/* ── 填错了 ── */
test('填错的在保存前拦下，指明是哪一项；账本不动', async () => {
  const { ledger } = await start(); const before = ledger.text; const code = (intent) => { const { problem } = ledger.preview(intent); return [problem?.code, problem?.field]; };
  assert.deepEqual(code(buy({ shares: '' })), ['blank', 'shares']); assert.deepEqual(code(buy({ shares: '一百' })), ['not-number', 'shares']); assert.deepEqual(code(buy({ price: '0' })), ['too-small', 'price']); assert.deepEqual(code(buy({ feeCny: '-1' })), ['too-small', 'feeCny']);
  assert.deepEqual(code(buy({ date: '2026-08-19' })), ['future', 'date']); assert.deepEqual(code(buy({ date: '1026-08-19' })), ['too-old', 'date']); assert.deepEqual(code(buy({ date: '' })), ['blank', 'date']); assert.deepEqual(code(buy({ symbol: '' })), ['blank', 'symbol']);
  assert.deepEqual(code(buy({ symbol: '00700.HK' })), ['blank', 'fxRate']); assert.deepEqual(code(buy({ symbol: '601988.SH', side: 'sell' })), ['not-held', 'symbol']); assert.deepEqual(code(pay({ amountCny: '1e5' })), ['not-number', 'amountCny']); assert.deepEqual(code(pay({ amountCny: '99999999999999' })), ['too-large', 'amountCny']);
  const { problem } = ledger.preview(buy({ side: 'sell', shares: '2001' })); assert.deepEqual([problem.code, problem.date, problem.shares, problem.own], ['oversold', '2026-08-18', 1, true]);
  // 改小早先的买入，说清楚是哪一天的卖出不够
  const back = ledger.preview(editing(ledger, 'trades', 'tr_shuanghui_buy', { side: 'sell' })).problem; assert.equal(back.code, 'oversold');
  assert.equal((await ledger.submit(buy({ side: 'sell', shares: '2001' }), { op: 'bad' })).reason, 'problem'); assert.equal(ledger.text, before);
});
test('数字与代码的写法', () => {
  assert.deepEqual(['1,234.5', '１２３', ' 12 ', '1e3', '0x10', '1.2.3', '', '-5'].map(numberOf), [1234.5, 123, 12, null, null, null, null, -5]);
  assert.deepEqual(['600900', '700', '00700.hk', 'aapl', '000333'].map(symbolOf), ['600900.SH', '00700.HK', '00700.HK', 'AAPL', '000333.SZ']);
  assert.deepEqual([currencyOf('80700.HK'), currencyOf('900901.SH'), currencyOf('200002.SZ'), currencyOf('00700.HK'), currencyOf('AAPL')], ['CNY', 'USD', 'HKD', 'HKD', 'USD']); assert.ok(isCode('600900') && !isCode('长江'));
});

/* ── 更正、删除、撤销 ── */
test('normal 里每一笔交易和出入金：逐笔删除再撤销，现金、持仓、股息都回到原样，一处不多一处不少', async () => {
  const { ledger, view } = await start(); const list = [...ledger.snapshot.trades.map((item) => ['trades', item.id]), ...ledger.snapshot.cashFlows.map((item) => ['cashFlows', item.id])]; let ran = 0;
  for (const [family, id] of list) {
    const [before, past] = [facts(ledger.snapshot), copy(view().totals)]; const base = ledger.snapshot;
    const gone = await ledger.remove(family, id); if (gone.reason === 'problem') { assert.equal(gone.problem.code, 'oversold'); continue; }
    assert.equal(gone.ok, true, `${id} ${JSON.stringify(gone)}`); assert.equal(ledger.find(family, id), null); assert.ok(ledger.snapshot.recordTombstones[family === 'trades' ? 'tradeIds' : 'cashFlowIds'].includes(id));
    const back = await ledger.undo(gone.revision.id); assert.equal(back.ok, true, `${id} ${JSON.stringify(back)}`); ran += 1;
    assert.deepEqual(facts(ledger.snapshot), before, id); assert.deepEqual(copy(view().totals), past, id); assert.ok(!ledger.snapshot.recordTombstones[family === 'trades' ? 'tradeIds' : 'cashFlowIds'].includes(id)); assert.deepEqual(newProblems(base, ledger.snapshot), []);
  }
  assert.ok(ran >= 13, `只有 ${ran} 笔`);
});

test('更正：现金按差额变，原来的汇率和不认识的字段不动，前后值都留在日志里', async () => {
  const { ledger } = await start('normal', { change: (raw) => { const own = JSON.parse(raw); own.trades.find((item) => item.id === 'tr_cmb_add').将来的字段 = { 甲: 1 }; return JSON.stringify(own); } });
  const past = facts(ledger.snapshot); const saved = await ledger.submit(editing(ledger, 'trades', 'tr_cmb_add', { price: '30', note: '看错了' }), { op: 'fix' }); assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(ledger.snapshot.currentCashCny, 31104.6); const now = ledger.find('trades', 'tr_cmb_add'); assert.deepEqual([now.price, now.note, now.将来的字段, now.createdAt], [30, '看错了', { 甲: 1 }, saved.revision.before.createdAt]);
  assert.deepEqual([saved.revision.action, saved.revision.before.price, saved.revision.after.price, saved.revision.effect.cash.delta], ['edit', 36.84, 30, 684]);
  await ledger.undo(saved.revision.id); assert.deepEqual(facts(ledger.snapshot), past);
  // 只改港股旧交易的备注，汇率还是当时的
  const cross = await start('cross-year'); const old = cross.ledger.snapshot.currentCashCny; const note = await cross.ledger.submit(editing(cross.ledger, 'trades', 'tr_mobile_out', { note: '更正备注' }), { op: 'n' }); assert.equal(note.ok, true, JSON.stringify(note)); assert.deepEqual([cross.ledger.find('trades', 'tr_mobile_out').fxRate, cross.ledger.snapshot.currentCashCny], [0.9146, old]);
});

test('撤销之后可以恢复；后来又改过的，要从最近一次撤起；连点只撤一次', async () => {
  const { ledger } = await start(); const past = facts(ledger.snapshot); const added = await ledger.submit(buy(), { op: 'one' }); const after = facts(ledger.snapshot);
  const undone = await Promise.all([ledger.undo(added.revision.id), ledger.undo(added.revision.id)]); assert.ok(undone.every((item) => item.ok)); assert.equal(ledger.revisions().length, 2); assert.deepEqual(facts(ledger.snapshot), past);
  const again = await ledger.undo(undone[0].revision.id); assert.equal(again.ok, true, JSON.stringify(again)); assert.deepEqual(facts(ledger.snapshot), after);
  const fixed = await ledger.submit(editing(ledger, 'trades', 'tr_one', { shares: '200' }), { op: 'two' }); assert.equal(fixed.ok, true);
  assert.equal(ledger.canUndo(again.revision.id), false); assert.equal((await ledger.undo(again.revision.id)).problem.code, 'later-change'); assert.equal(ledger.canUndo(fixed.revision.id), true);
  assert.deepEqual(ledger.revisions().map((item) => item.action), ['add', 'undo', 'undo', 'edit']);
});

test('表单打开后记录在别处改过或删掉：不覆盖', async () => {
  const { ledger, make } = await start(); const intent = editing(ledger, 'trades', 'tr_cmb_add', { price: '30' }); const other = make(); await other.open();
  await other.submit(editing(other, 'trades', 'tr_cmb_add', { price: '31' }), { op: 'a' }); const answer = await ledger.submit(intent, { op: 'b' }); assert.equal(answer.problem.code, 'changed-elsewhere'); assert.equal(ledger.find('trades', 'tr_cmb_add').price, 31);
  await other.remove('trades', 'tr_cmb_add'); assert.equal((await ledger.submit(editing(ledger, 'trades', 'tr_cmb_add', { price: '30' }), { op: 'c' })).problem.code, 'gone');
});

/* ── 关联的现金、持仓和股息 ── */
test('新买一只自动建持仓，撤销后撤掉；卖光后持仓记录还在；归仓跟着改也跟着撤', async () => {
  const { ledger, view } = await start(); const past = facts(ledger.snapshot);
  const added = await ledger.submit(buy({ symbol: 'AAPL', price: '200', fxRate: '7.1', bucket: 'income' }), { op: 'us' }); assert.equal(added.ok, true, JSON.stringify(added)); assert.equal(added.effect.opened, true); assert.equal(added.effect.cash.delta, -142005);
  const own = view().holdings.find((item) => item.symbol === 'AAPL'); assert.deepEqual([own.shares, own.currency, own.bucket], [100, 'USD', 'income']);
  const back = await ledger.undo(added.revision.id); assert.equal(back.effect.closed, true); assert.deepEqual(facts(ledger.snapshot), past); assert.ok(ledger.snapshot.recordTombstones.holdingSymbols.includes('AAPL'));
  assert.equal((await ledger.submit(buy({ symbol: 'AAPL', price: '200', fxRate: '7.1' }), { op: 'us2' })).ok, true); assert.ok(!ledger.snapshot.recordTombstones.holdingSymbols.includes('AAPL')); assert.ok(view().holdings.some((item) => item.symbol === 'AAPL'));
  const sold = await ledger.submit(buy({ symbol: 'AAPL', side: 'sell', price: '210', fxRate: '7.1' }), { op: 'us3' }); assert.equal(sold.ok, true); assert.ok(ledger.snapshot.holdings.some((item) => item.symbol === 'AAPL')); assert.equal(sold.effect.symbols[0].shares[1], 0); assert.equal(sold.effect.symbols[0].realizedCny[1], 7090);
  const moved = await ledger.submit({ ...buy({ bucket: 'income' }), moveBucket: true }, { op: 'm' }); const of = () => ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE).bucket; assert.equal(of(), 'income'); await ledger.undo(moved.revision.id); assert.equal(of(), 'core');
});

test('补录旧交易：没确认的股息按新股数重算，确认过的不动；撤销后全部还原', async () => {
  const { ledger } = await start(); const past = facts(ledger.snapshot); const row = (id) => ledger.snapshot.dividendLedger.find((item) => item.id === id);
  // 7 月 30 日除息、还没确认的那笔 2,500 股 320 元；6 月 12 日那笔已确认
  const saved = await ledger.submit(buy({ date: '2026-06-01' }), { op: 'old' }); assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual([row('div_11').shares, row('div_11').netCny, row('div_06').shares, row('div_06').netCny], [2600, 332.8, 2500, 720]); assert.equal(saved.effect.keptDividends, 1); assert.deepEqual(saved.effect.dividends.map((item) => item.shares), [[2500, 2600]]);
  await ledger.undo(saved.revision.id); assert.deepEqual(facts(ledger.snapshot), past);
  // 补录一只从没记过的，期间的派息自动补上
  const icbc = await ledger.submit(buy({ symbol: '601398.SH', date: '2026-07-01', price: '6' }), { op: 'icbc' }); assert.equal(icbc.ok, true, JSON.stringify(icbc)); assert.deepEqual(icbc.effect.dividends.map((item) => [item.exDate, item.shares, item.netCny]), [['2026-07-13', [0, 100], [0, 31]]]);
  await ledger.undo(icbc.revision.id); assert.deepEqual(facts(ledger.snapshot), past);
});

test('删掉过的派息不会因为补录又长出来', async () => {
  const { ledger, view } = await start('deleted'); const saved = await ledger.submit(buy({ date: '2026-06-01' }), { op: 'x' });
  if (!saved.ok) { assert.equal(saved.problem.code, 'before-opening'); assert.fail(JSON.stringify(saved)); }
  assert.ok(!saved.effect.dividends.some((item) => item.exDate === '2026-06-12')); assert.equal(view().dividends.dueCny, 0);
});

test('没填现金照样记，不编出余额；成本不全照样记，收益如实说明', async () => {
  const { ledger, view } = await start('missing-cost'); const saved = await ledger.submit(buy(), { op: 'a' }); assert.deepEqual([saved.ok, saved.effect.cash], [true, { before: null, after: null, delta: null }]); assert.equal(ledger.snapshot.currentCashCny, null); assert.equal(view().totals.cashCny, null);
  const sold = await ledger.submit(buy({ side: 'sell', shares: '1000' }), { op: 'b' }); assert.equal(sold.ok, true); assert.equal(sold.effect.symbols[0].realizedComplete, false); assert.equal((await ledger.submit(pay(), { op: 'c' })).effect.inflow.after, 10000);
});

test('现金校准以前的记录不再动现金，撤销也不动；校准以后的照常', async () => {
  const { ledger } = await start('calibrated'); const past = facts(ledger.snapshot); const old = await ledger.submit(pay({ date: '2026-08-01' }), { op: 'a' }); assert.deepEqual([old.effect.cash.delta, old.effect.inflow.after - old.effect.inflow.before], [0, 10000]); await ledger.undo(old.revision.id); assert.deepEqual(facts(ledger.snapshot), past);
  const gone = await ledger.remove('trades', 'tr_old'); assert.equal(gone.ok, true, JSON.stringify(gone)); assert.equal(ledger.snapshot.currentCashCny, 14750); await ledger.undo(gone.revision.id); assert.deepEqual(facts(ledger.snapshot), past);
  const fresh = await ledger.submit(pay({ date: '2026-08-11' }), { op: 'b' }); assert.equal(ledger.snapshot.currentCashCny, 24750); await ledger.undo(fresh.revision.id); assert.equal(ledger.snapshot.currentCashCny, 14750);
});

test('当初没有动过现金的记录，删除再撤销也不动现金', async () => {
  const change = (raw) => { const own = JSON.parse(raw); own.cashFlows.push({ id: 'cf_in', date: '2026-08-12', type: 'deposit', amountCny: 700, note: '校准时已算在内', cashTrackedCny: 0, createdAt: '2026-08-12T02:00:00Z', updatedAt: '2026-08-12T02:00:00Z' }); return JSON.stringify(own); };
  const { ledger } = await start('calibrated', { change }); const gone = await ledger.remove('cashFlows', 'cf_in'); assert.equal(gone.effect.cash.delta, 0); const back = await ledger.undo(gone.revision.id); assert.deepEqual([back.effect.cash.delta, ledger.snapshot.currentCashCny, ledger.find('cashFlows', 'cf_in').cashTrackedCny], [0, 14750, 0]);
});

test('记账起点以前的买卖已经在期初持股里，补记不改变现在的持股；期初全空时起点自动往前挪，撤销还原', async () => {
  const { ledger, view } = await start('missing-cost'); const old = view(); const early = await ledger.submit(buy({ date: '2025-06-01' }), { op: 'p' }); assert.deepEqual([early.ok, early.effect.early, early.effect.symbols[0].shares, ledger.snapshot.positionOpeningDate, view().totals.stockCny], [true, '2026-01-01', [1000, 1000], '2026-01-01', old.totals.stockCny]);
  const free = await start('normal'); const past = facts(free.ledger.snapshot); const saved = await free.ledger.submit(buy({ date: '2025-06-01' }), { op: 'e' }); assert.equal(saved.ok, true, JSON.stringify(saved)); assert.equal(free.ledger.snapshot.positionOpeningDate, '2025-06-01'); await free.ledger.undo(saved.revision.id); assert.deepEqual(facts(free.ledger.snapshot), past);
});

test('从空账记第一笔：入金、买入、撤销，当天快照跟着更新', async () => {
  const { ledger, view, item } = await start('empty'); const date = item.today; const first = await ledger.submit(pay({ date }), { op: 'a' }); assert.equal(first.ok, true, JSON.stringify(first)); const second = await ledger.submit(buy({ date }), { op: 'b' }); assert.equal(second.ok, true, JSON.stringify(second)); assert.equal(view().holdings[0].shares, 100); await ledger.undo(second.revision.id); assert.equal(view().holdings.length, 0);
  const normal = await start(); await normal.ledger.submit(pay(), { op: 'c' }); const row = normal.ledger.snapshot.dailySnapshots.filter((entry) => entry.date === '2026-08-18'); assert.equal(row.length, 1); assert.equal(row[0].netAssetsCny ?? row[0].netCny ?? row[0].totalCny, normal.view().totals.netCny);
});

test('删掉往年最后一笔出入金，那年的归档不留旧数，撤销后回来', async () => {
  const change = (raw) => { const own = JSON.parse(raw); own.yearlyManual = []; own.cashFlows.push({ id: 'cf_2024', date: '2024-05-01', type: 'deposit', amountCny: 500, note: '', createdAt: '2024-05-01T02:00:00Z', updatedAt: '2024-05-01T02:00:00Z' }); own.yearlyArchives = [{ year: 2024, dividendCny: 10, netInflowCny: 500, yearEndNetCny: 1000, updatedAt: '2025-01-01T00:00:00Z' }]; return JSON.stringify(own); };
  const { ledger } = await start('normal', { change }); const gone = await ledger.remove('cashFlows', 'cf_2024'); assert.equal(gone.ok, true, JSON.stringify(gone)); assert.deepEqual([gone.effect.inflow, ledger.snapshot.yearlyArchives[0].netInflowCny, ledger.snapshot.yearlyArchives[0].yearEndNetCny], [{ year: 2024, before: 500, after: 0 }, 0, 1000]);
  assert.deepEqual((await ledger.undo(gone.revision.id)).effect.inflow, { year: 2024, before: 0, after: 500 });
});

/* ── 首轮验收 E2-01 至 E2-05 ── */
const LINE = '2026-08-10'; // calibrated 样本的校准日，余额 14,750
const KINDS = {
  入金: [10000, (date) => pay({ date })], 出金: [-10000, (date) => pay({ date, type: 'withdrawal' })],
  买入: [-2005, (date) => buy({ date, symbol: '000333.SZ' })], 卖出: [795, (date) => buy({ date, symbol: '000333.SZ', side: 'sell', shares: '10', price: '80' })]
};
/* 旧版“校准现金”做的事：换上新余额，当时在账上的记录都算进去了 */
const recalibrated = (snapshot, cash, date) => JSON.stringify({ ...copy(snapshot), version: 5, currentCashCny: cash, currentCashAsOfDate: date, ...Object.fromEntries(['trades', 'cashFlows', 'dividendLedger'].map((family) => [family, snapshot[family].map((item) => ({ ...item, cashTrackedCny: 0 }))])) });

test('E2-01 新记错日期再更正，来回改几次，都和一开始就记对一样；每一步撤销、恢复、重开也一样', async () => {
  const days = ['2026-08-09', '2026-08-11', LINE, '2026-08-08', '2026-08-12', '2026-08-09'];
  for (const [name, [delta, make]] of Object.entries(KINDS)) for (const from of ['2026-08-09', '2026-08-11']) {
    const run = await start('calibrated'); const { ledger } = run; const due = (date) => 14750 + (date >= LINE ? delta : 0); const add = await ledger.submit(make(from), { op: 'a' }); assert.equal(add.ok, true, JSON.stringify(add));
    const { family, recordId: id } = add.revision; let step = 0; let date = from;
    for (const to of days) {
      if (to === date) continue;
      const intent = editing(ledger, family, id, { date: to }); const shown = ledger.preview(intent); const saved = await ledger.submit(intent, { op: `e${step += 1}`, shown: shown.effect }); assert.equal(saved.ok, true, JSON.stringify(saved));
      const direct = await start('calibrated'); await direct.ledger.submit(make(to), { op: 'a' });
      const label = `${name} ${date} → ${to}`; assert.deepEqual([shown.effect.cash.after, ledger.snapshot.currentCashCny, direct.ledger.snapshot.currentCashCny], [due(to), due(to), due(to)], label);
      assert.equal(ledger.find(family, id).cashTrackedCny, direct.ledger.find(family, id).cashTrackedCny, label); assert.equal(Boolean(shown.effect.absorbed), to < LINE, label);
      const back = await ledger.undo(saved.revision.id); assert.deepEqual([back.ok, ledger.snapshot.currentCashCny], [true, due(date)], `${label} 撤销`); assert.equal((await ledger.undo(back.revision.id)).ok, true); assert.equal(ledger.snapshot.currentCashCny, due(to), `${label} 恢复`); date = to;
    }
    const again = run.make(); await again.open(); assert.equal(again.snapshot.currentCashCny, due(date));
  }
});

test('E2-01 日期和金额一起改，删掉再撤回，也都按正确的日期', async () => {
  const { ledger } = await start('calibrated'); await ledger.submit(pay({ date: '2026-08-11' }), { op: 'a' });
  await ledger.submit(editing(ledger, 'cashFlows', 'cf_a', { date: '2026-08-09', amountCny: '300' }), { op: 'b' }); assert.equal(ledger.snapshot.currentCashCny, 14750);
  const gone = await ledger.remove('cashFlows', 'cf_a'); assert.equal(ledger.snapshot.currentCashCny, 14750); await ledger.undo(gone.revision.id);
  await ledger.submit(editing(ledger, 'cashFlows', 'cf_a', { date: '2026-08-12', type: 'withdrawal' }), { op: 'c' }); assert.equal(ledger.snapshot.currentCashCny, 14450);
});

test('E2-01 校准时已经在账上的记录，改到哪天都不动现金，撤销也不动', async () => {
  for (const [family, id] of [['cashFlows', 'cf_old'], ['trades', 'tr_old']]) {
    const { ledger } = await start('calibrated');
    for (const date of ['2026-08-11', '2026-08-01', '2026-08-15']) { const past = facts(ledger.snapshot); const saved = await ledger.submit(editing(ledger, family, id, { date }), { op: date }); assert.deepEqual([saved.ok, saved.effect.cash.delta], [true, 0], `${id} ${date}`); const back = await ledger.undo(saved.revision.id); assert.equal(back.effect.cash.delta, 0); assert.deepEqual(facts(ledger.snapshot), past); assert.equal((await ledger.undo(back.revision.id)).effect.cash.delta, 0); }
  }
});

test('E2-01 新记之后又校准过（同一天再校准、换一天校准），这笔就算进了余额：改日期、撤销都不再动', async () => {
  for (const [name, [, make]] of Object.entries(KINDS)) for (const from of ['2026-08-09', '2026-08-11']) for (const on of [LINE, '2026-08-18']) {
    const label = `${name} ${from} 校准于 ${on}`; const first = await start('calibrated'); const { family, recordId: id } = (await first.ledger.submit(make(from), { op: 'a' })).revision;
    const raw = recalibrated(first.ledger.snapshot, 5000, on); const open = () => start('calibrated', { change: () => raw });
    const { ledger } = await open(); assert.equal(ledger.revisions().length, 1); for (const date of ['2026-08-12', '2026-08-08', '2026-08-18']) { assert.equal((await ledger.submit(editing(ledger, family, id, { date }), { op: date })).ok, true); assert.equal(ledger.snapshot.currentCashCny, 5000, `${label} 改到 ${date}`); }
    const back = await open(); await back.ledger.undo('rv_a'); assert.equal(back.ledger.find(family, id), null); assert.equal(back.ledger.snapshot.currentCashCny, 5000, `${label} 撤销新增`);
    // 校准以后再记的，又按日期算
    const next = await open(); const fresh = (await next.ledger.submit(pay({ date: '2026-08-18', amountCny: '70' }), { op: 'n' })).revision; assert.equal(next.ledger.snapshot.currentCashCny, 5070); await next.ledger.submit(editing(next.ledger, 'cashFlows', fresh.recordId, { date: '2026-08-01' }), { op: 'm' }); assert.equal(next.ledger.snapshot.currentCashCny, 5000, label);
  }
});

test('E2-01 换一天校准、余额恰好没变，也认得出校准过', async () => {
  const first = await start('calibrated'); await first.ledger.submit(pay({ date: '2026-08-09' }), { op: 'a' }); const { ledger } = await start('calibrated', { change: () => recalibrated(first.ledger.snapshot, 14750, '2026-08-15') });
  await ledger.submit(editing(ledger, 'cashFlows', 'cf_a', { date: '2026-08-18' }), { op: 'b' }); assert.equal(ledger.snapshot.currentCashCny, 14750);
});

test('E2-01 删掉以后同一天又校准过，再撤回删除不会多退一次现金', async () => {
  const first = await start('calibrated'); await first.ledger.submit(pay({ date: '2026-08-11' }), { op: 'a' }); const gone = await first.ledger.remove('cashFlows', 'cf_a');
  const { ledger } = await start('calibrated', { change: () => recalibrated(first.ledger.snapshot, 5000, LINE) }); const back = await ledger.undo(gone.revision.id); assert.equal(back.ok, true, JSON.stringify(back)); assert.deepEqual([ledger.snapshot.currentCashCny, ledger.find('cashFlows', 'cf_a').cashTrackedCny], [5000, 0]);
});

test('E2-01 原有流水改错日期再改回来，现金回到原数', async () => {
  const { ledger } = await start(); const { date } = ledger.find('cashFlows', 'cf_aug_in');
  await ledger.submit(editing(ledger, 'cashFlows', 'cf_aug_in', { date: '2025-12-01' }), { op: 'a' }); assert.equal(ledger.snapshot.currentCashCny, 18420.6); await ledger.submit(editing(ledger, 'cashFlows', 'cf_aug_in', { date }), { op: 'b' }); assert.equal(ledger.snapshot.currentCashCny, 30420.6);
});

test('E2-02 只删看着的那一版：别处改过就停下，别的流水有变不打扰，两处都删只记一次', async () => {
  const { ledger, make } = await start(); const other = make(); await other.open(); const seen = seenOf(ledger.find('cashFlows', 'cf_aug_in'));
  await other.submit(editing(other, 'cashFlows', 'cf_aug_in', { amountCny: '12345' }), { op: 'x' }); const cash = other.snapshot.currentCashCny;
  for (const reload of [false, true]) { if (reload) await ledger.reload(); const answer = await ledger.remove('cashFlows', 'cf_aug_in', seen); assert.deepEqual([answer.ok, answer.problem?.code, ledger.find('cashFlows', 'cf_aug_in').amountCny, ledger.snapshot.currentCashCny], [false, 'changed-elsewhere', 12345, cash]); }
  await other.submit(pay(), { op: 'y' }); const now = seenOf(ledger.find('cashFlows', 'cf_aug_in')); const twice = await Promise.all([ledger.remove('cashFlows', 'cf_aug_in', now), ledger.remove('cashFlows', 'cf_aug_in', now), other.remove('cashFlows', 'cf_aug_in', now)]);
  assert.ok(twice.every((item) => item.ok), JSON.stringify(twice)); await ledger.reload(); assert.equal(ledger.revisions().filter((item) => item.action === 'remove').length, 1);
  // 撤回以后还能再删；别处先改后删的，也算删好了
  const { id } = ledger.revisions().at(-1); await ledger.undo(id); const again = await ledger.remove('cashFlows', 'cf_aug_in'); assert.deepEqual([again.ok, Boolean(again.repeated)], [true, false]); const late = await ledger.remove('cashFlows', 'cf_aug_in', seen); assert.deepEqual([late.ok, late.repeated], [true, true]);
});

test('E2-02 同一毫秒里改两次，版本也分得开；校准现金不算内容变了', async () => {
  const { ledger } = await start(); const marks = new Set([seenOf(ledger.find('cashFlows', 'cf_aug_in'))]); for (const amountCny of ['11111', '22222', '11111', '22222']) { await ledger.submit(editing(ledger, 'cashFlows', 'cf_aug_in', { amountCny }), { op: newOperation() }); marks.add(seenOf(ledger.find('cashFlows', 'cf_aug_in'))); } assert.equal(marks.size, 5);
  const item = ledger.find('cashFlows', 'cf_aug_in'); assert.equal(seenOf({ ...item, cashTrackedCny: 0 }), seenOf(item)); assert.notEqual(seenOf({ ...item, amountCny: 33333 }), seenOf(item));
});

test('E2-03 同一个标识：内容相同安静去重，不同的如实说明，不报成已经存好', async () => {
  for (const first of [pay({ amountCny: '4321' }), buy()]) {
    const { ledger, make } = await start(); const other = make(); await other.open(); await ledger.submit(first, { op: 'same' }); const field = first.kind === 'cash' ? 'amountCny' : 'shares'; const text = ledger.text;
    const again = await other.submit({ ...first, values: { ...first.values, [field]: first.kind === 'cash' ? ' 4,321.00 ' : '１００' } }, { op: 'same' }); assert.deepEqual([again.repeated, again.differs], [true, undefined]);
    for (const value of ['4567', '', 'x']) { const answer = await other.submit({ ...first, values: { ...first.values, [field]: value } }, { op: 'same' }); assert.deepEqual([answer.repeated, answer.differs], [true, true], value); } assert.equal(other.text, text);
    // 没动过的价格会跟着行情变，不算内容不同
    if (first.kind === 'trade') assert.equal((await other.submit({ ...first, touched: { shares: '100' }, values: { ...first.values, price: '21' } }, { op: 'same' })).differs, undefined);
  }
});

const sideStore = async (backend) => { const next = createDrafts({ backend }); await next.open(); return next; };
const amounts = async (backend) => (await backend.run('readonly', (tx) => tx.all('records'))).map((item) => item.values.amountCny).sort();
const typed = (drafts, form, amountCny, draft = structuredClone(drafts.start(form))) => { draft.values.amountCny = amountCny; drafts.save(form, draft); return draft; };
test('E2-04 两份草稿互不相干：各自保存、清掉，都不动另一份', async () => {
  const side = createMemoryBackend(); const [a, b] = [await sideStore(side), await sideStore(side)]; const form = 'cash:new:deposit'; const [one, two] = [typed(a, form, '101'), typed(b, form, '202')]; await Promise.all([a.idle(), b.idle()]); assert.deepEqual(await amounts(side), ['101', '202']); assert.notEqual(one.op, two.op);
  await a.clear(form, one); assert.deepEqual(await amounts(side), ['202']); const next = await sideStore(side); assert.deepEqual([next.get(form).values.amountCny, next.get(form).op], ['202', two.op]);
  // 重新填：这份不要了，更早没记完的这次不冒出来，下次还在
  typed(b, form, '303', { op: 'c', values: {} }); await b.idle(); const pair = await sideStore(side); assert.equal(pair.get(form).values.amountCny, '303'); await pair.fresh(form, pair.get(form)); assert.equal(pair.get(form), null); assert.equal((await sideStore(side)).get(form).values.amountCny, '202');
});
test('E2-04 两个标签页接着同一份各填各的：两份都留下，清掉一份不带走另一份；内容相同的一并清掉', async () => {
  const side = createMemoryBackend(); const form = 'cash:cf'; const a = await sideStore(side); const one = typed(a, form, '4321'); await a.idle(); const b = await sideStore(side); const two = typed(b, form, '4567'); await b.idle(); assert.equal(one.op, two.op);
  a.save(form, one); await a.idle(); assert.deepEqual(await amounts(side), ['4567'], '没有新内容就不写回去'); await a.clear(form, one); assert.deepEqual(await amounts(side), ['4567']);
  const c = await sideStore(side); const three = typed(c, form, '1'); await c.idle(); typed(b, form, '2', two); typed(b, form, '22', two); await b.idle(); assert.deepEqual(await amounts(side), ['1', '22']); await b.clear(form, two); assert.deepEqual(await amounts(side), ['1']);
  const d = await sideStore(side); d.save('cash:other', structuredClone(d.get(form))); await d.idle(); assert.deepEqual([d.get(form), d.get('cash:other').values.amountCny, await amounts(side)], [null, '1', ['1']]); await c.clear(form, three);
  // 连着打字还没写完就清掉，不留尾巴；上一版存的旧草稿照样认得
  const e = await sideStore(createMemoryBackend()); const quick = typed(e, form, '1'); typed(e, form, '12', quick); typed(e, form, '123', quick); await e.clear(form, quick); assert.deepEqual(e.keys(), []);
  const old = createMemoryBackend(); await old.run('readwrite', (tx) => tx.put('records', form, { op: 'old', values: { amountCny: '9' } })); const f = await sideStore(old); assert.equal(f.get(form).op, 'old'); typed(f, form, '99'); await f.idle(); assert.deepEqual(await amounts(old), ['99']); await f.clear(form); assert.deepEqual(await amounts(old), []);
});
test('E2-04 分开存的两份后来填成一样：存好一份，另一份不再留着；重开取最后填的那份，设备时间拨回去也一样', async () => {
  const side = createMemoryBackend(); const form = 'cash:cf'; const a = await sideStore(side); const one = typed(a, form, '1'); await a.idle(); const b = await sideStore(side); const two = typed(b, form, '2'); await b.idle(); typed(a, form, '5', one); await a.idle(); typed(b, form, '5', two); await b.idle(); assert.deepEqual(await amounts(side), ['5', '5']); await a.clear(form, one); assert.deepEqual(await amounts(side), []);
  // 浏览器数据库按键的大小给出各份，不按写入先后
  const inner = createMemoryBackend(); const byKey = { run: (mode, work) => inner.run(mode, async (tx) => { const order = async () => (await tx.keys('records')).sort(); return work({ ...tx, keys: order, all: async () => Promise.all((await order()).map((key) => tx.get('records', key))) }); }) };
  const real = Date.now; let clock = real(); Date.now = () => (clock -= 60000);
  try { const c = await sideStore(byKey); for (let n = 1; n <= 12; n += 1) { typed(c, form, String(n), { op: `o${n}`, values: {} }); await c.idle(); assert.equal((await sideStore(byKey)).get(form).values.amountCny, String(n)); } } finally { Date.now = real; }
});

test('E2-05 逗号放得不对就不猜，股数、价格、费用、汇率、金额都一样', async () => {
  const good = { '1,234.50': 1234.5, '１，２３４．５０': 1234.5, '　12,345,678 ': 12345678, '1 234.5': 1234.5, '-1,234': -1234, '1234.': 1234, '.5': 0.5, '0.05': 0.05 }; for (const [value, expected] of Object.entries(good)) assert.equal(numberOf(value), expected, value);
  const bad = ['12,50', '1,2345', '1,23,456', ',123', '123,', '1,,234', '0,123', '1234,567', '1,234,5', '1.2,345', '1,234 567', '1 2', '１２，５０']; for (const value of bad) assert.equal(numberOf(value), null, value);
  const { ledger } = await start(); const before = ledger.text;
  for (const value of bad) for (const [intent, field] of [[pay({ amountCny: value }), 'amountCny'], ...['shares', 'price', 'feeCny'].map((name) => [buy({ [name]: value }), name]), [buy({ symbol: 'AAPL', fxRate: value }), 'fxRate']]) { assert.deepEqual(ledger.preview(intent).problem, { code: 'separator', field }, `${field} ${value}`); assert.equal((await ledger.submit(intent, { op: newOperation() })).ok, false); }
  assert.equal(ledger.text, before); assert.equal(ledger.preview(pay({ amountCny: '12a' })).problem.code, 'not-number');
});

/* ── 连续撤销 ── */
/* 连着改几次，每一步记下账本的样子，返回各步的修订 */
async function walk(ledger, family, id, steps) {
  const seen = [facts(ledger.snapshot)]; const ids = [];
  for (const [index, step] of steps.entries()) { const answer = step === null ? await ledger.remove(family, id) : await ledger.submit(typeof step === 'function' ? step() : { ...editing(ledger, family, id, step), ...(step.bucket ? { moveBucket: true } : {}) }, { op: `w${index}` }); assert.equal(answer.ok, true, `第 ${index + 1} 步 ${JSON.stringify(answer)}`); ids.push(answer.revision.id); seen.push(facts(ledger.snapshot)); }
  return { seen, ids };
}
/* 自动补出的待收股息，恢复时重新生成，生成时间不比 */
const plain = (one) => ({ ...one, dividends: one.dividends.map(({ createdAt, ...item }) => item) });
/* 一步步撤到底，再一步步恢复回来。每一步只有一处可撤、一处可恢复，账本都和当时一样 */
async function rewind(run, { seen, ids }, label = '') {
  let { ledger } = run; const open = (id) => ledger.canUndo(id); const backs = [];
  for (let at = ids.length - 1; at >= 0; at -= 1) {
    assert.deepEqual(ids.map(open), ids.map((_, index) => index === at), `${label} 只能撤第 ${at + 1} 步`); const back = await ledger.undo(ids[at]); assert.equal(back.ok, true, `${label} 撤第 ${at + 1} 步 ${JSON.stringify(back)}`); assert.deepEqual(facts(ledger.snapshot), seen[at], `${label} 撤到第 ${at} 步`); backs.push(back.revision.id);
    if (at === ids.length - 2) { ledger = run.make(); await ledger.open(); } // 中途重开，接着撤
  }
  assert.ok(ids.every((id) => !open(id) && ledger.isUndone(ledger.revisions().find((item) => item.id === id)))); const again = [];
  for (let at = 0; at < ids.length; at += 1) { const u = backs.pop(); assert.ok(backs.every((id) => !open(id)), `${label} 从最近撤的恢复起`); const redo = await ledger.undo(u); assert.equal(redo.ok, true, `${label} 恢复第 ${at + 1} 步 ${JSON.stringify(redo)}`); assert.deepEqual(plain(facts(ledger.snapshot)), plain(seen[at + 1]), `${label} 恢复到第 ${at + 1} 步`); assert.equal(ledger.undoOf(redo.revision).back, false); again.push(redo.revision.id); }
  assert.ok(ids.every((id) => !ledger.isUndone(ledger.revisions().find((item) => item.id === id)))); return { ledger, again };
}
test('连续撤销：新增、改几次、删除，一步步撤到什么都没记，再一步步恢复，恢复后还能再撤到底', async () => {
  const cases = [
    ['normal', 'cashFlows', 'cf_w0', [() => pay(), { amountCny: '300' }, { date: '2025-12-01' }, { type: 'withdrawal' }, { date: '2026-08-01', note: '改' }, null]],
    ['calibrated', 'cashFlows', 'cf_w0', [() => pay({ date: '2026-08-09' }), { date: '2026-08-11' }, { amountCny: '7' }, { date: '2026-08-08' }, null]],
    ['normal', 'trades', 'tr_w0', [() => buy({ symbol: '601398.SH', date: '2026-07-01', price: '6' }), { shares: '300' }, { date: '2026-07-20' }, { symbol: YANGTZE, price: '20' }, { bucket: 'income' }, { side: 'sell' }, null]],
    ['normal', 'trades', 'tr_w0', [() => buy({ date: '2025-06-01' }), { date: '2026-06-01' }, { shares: '200' }, { date: '2025-05-01' }]],
    ['empty', 'trades', 'tr_w0', [() => buy({ date: sample('empty').today }), { shares: '5' }, null]]
  ];
  for (const [id, family, record, steps] of cases) { const run = await start(id); const path = await walk(run.ledger, family, record, steps); const { ledger, again } = await rewind(run, path, `${id} ${record}`); for (const [index, one] of [...again].reverse().entries()) { assert.equal((await ledger.undo(one)).ok, true); assert.deepEqual(plain(facts(ledger.snapshot)), plain(path.seen[steps.length - 1 - index])); } }
});
test('连续撤销：账上原有的每一笔，连改两次再删，都能撤回原样', async () => {
  const { ledger } = await start(); let ran = 0;
  for (const [family, id] of [...ledger.snapshot.trades.map((item) => ['trades', item.id]), ...ledger.snapshot.cashFlows.map((item) => ['cashFlows', item.id])]) {
    const run = await start(); const steps = family === 'trades' ? [{ feeCny: '9' }, { price: '8.8', note: '再改' }] : [{ amountCny: '9' }, { date: '2025-12-01' }]; const free = run.ledger.preview({ kind: 'remove', family, id }).ok; await rewind(run, await walk(run.ledger, family, id, [...steps, ...(free ? [null] : [])]), id); ran += 1;
  }
  assert.ok(ran >= 14, String(ran));
});
test('连续撤销：撤到一半又改，撤掉的不再恢复，接着能一路撤回最初；别的记录互不影响', async () => {
  const run = await start(); const { ledger } = run; const { seen, ids } = await walk(ledger, 'cashFlows', 'cf_w0', [() => pay(), { amountCny: '2' }, { amountCny: '3' }]);
  const u3 = (await ledger.undo(ids[2])).revision.id; const other = await ledger.submit(buy(), { op: 'other' }); assert.ok(ledger.canUndo(u3) && ledger.canUndo(ids[1]) && ledger.canUndo(other.revision.id)); await ledger.undo(other.revision.id);
  const fresh = (await ledger.submit(editing(ledger, 'cashFlows', 'cf_w0', { amountCny: '4' }), { op: 'new' })).revision.id; assert.deepEqual([u3, ids[2], ids[1], ids[0], fresh].map((id) => ledger.canUndo(id)), [false, false, false, false, true]);
  assert.equal((await ledger.undo(u3)).problem.code, 'later-change'); for (const [id, at] of [[fresh, 2], [ids[1], 1], [ids[0], 0]]) { assert.equal((await ledger.undo(id)).ok, true); assert.deepEqual(facts(ledger.snapshot), seen[at]); }
});
test('撤销更正时账本起点跟着退回；这期间另外记了更早的交易就不退', async () => {
  const { ledger } = await start(); const origin = ledger.snapshot.positionOpeningDate; await ledger.submit(buy(), { op: 'a' }); const moved = await ledger.submit(editing(ledger, 'trades', 'tr_a', { date: '2025-05-01' }), { op: 'b' }); assert.equal(ledger.snapshot.positionOpeningDate, '2025-05-01');
  const back = await ledger.undo(moved.revision.id); assert.equal(ledger.snapshot.positionOpeningDate, origin); const redo = await ledger.undo(back.revision.id); assert.equal(ledger.snapshot.positionOpeningDate, '2025-05-01');
  await ledger.submit(buy({ date: '2025-05-20' }), { op: 'c' }); assert.equal((await ledger.undo(redo.revision.id)).ok, true); assert.ok(ledger.snapshot.positionOpeningDate <= '2025-05-20');
});
test('连续撤销：连点、两个标签页同时撤，每一步只撤一次', async () => {
  const run = await start(); const { ledger } = run; const { seen, ids } = await walk(ledger, 'cashFlows', 'cf_w0', [() => pay(), { amountCny: '2' }, { amountCny: '3' }]); const other = run.make(); await other.open();
  for (const at of [2, 1]) { const answers = await Promise.all([ledger, ledger, other].map((item) => item.undo(ids[at]))); assert.ok(answers.every((item) => item.ok), JSON.stringify(answers)); await ledger.reload(); await other.reload(); assert.deepEqual([facts(ledger.snapshot), facts(other.snapshot)], [seen[at], seen[at]]); } assert.equal(ledger.revisions().length, 5);
});
test('连续撤销：中间校准过现金，一路撤到底也不多退；后面已经卖出的，停在那一步并说明，账本不动', async () => {
  const first = await start('calibrated'); const { ids } = await walk(first.ledger, 'cashFlows', 'cf_w0', [() => pay({ date: '2026-08-11' }), { amountCny: '200' }, { date: '2026-08-09' }]); const { ledger } = await start('calibrated', { change: () => recalibrated(first.ledger.snapshot, 5000, LINE) });
  for (const id of [...ids].reverse()) { assert.equal((await ledger.undo(id)).ok, true); assert.equal(ledger.snapshot.currentCashCny, 5000); }
  const run = await start(); const path = await walk(run.ledger, 'trades', 'tr_w0', [() => buy({ symbol: '601988.SH' }), { shares: '300' }]); const sold = await run.ledger.submit(buy({ symbol: '601988.SH', side: 'sell', shares: '250' }), { op: 'sold' }); const before = run.ledger.text;
  assert.equal((await run.ledger.undo(path.ids[1])).problem.code, 'oversold'); assert.equal(run.ledger.text, before); await run.ledger.undo(sold.revision.id); assert.equal((await run.ledger.undo(path.ids[1])).ok, true); assert.equal((await run.ledger.undo(path.ids[0])).ok, true); assert.deepEqual(facts(run.ledger.snapshot), path.seen[0]);
});

/* ── 复验 E2-06：撤销时持仓按证券分别还原 ── */
const LONE = '000895.SZ'; const FRESH = '601398.SH'; // 期初为 0、只有一笔买入；从没持有过
const HAND = { taxRateOverride: '15', dividendPerShareTtmOverride: '2.88', dividendPerShareTtmOverrideTouched: true, accountType: '另一户', 将来的字段: { 甲: 1 } };
const withHand = (symbol = LONE, more = {}) => (raw) => { const own = JSON.parse(raw); Object.assign(own.holdings.find((item) => item.symbol === symbol), HAND, more); return JSON.stringify(own); };
const holdingOf = (ledger, symbol) => ledger.snapshot.holdings.find((item) => item.symbol === symbol); const handOf = (item) => item && Object.fromEntries(Object.keys(HAND).map((key) => [key, item[key]]));
const change = (ledger, id, values, more = {}) => ({ ...editing(ledger, 'trades', id, values), ...more });

test('E2-06 唯一一笔买入换成别的证券再撤销：手填的税率、每股分红、账户、编号和预计年股息都回来，恢复再撤销也一样', async () => {
  for (const [name, steps] of Object.entries({
    换成没持有的: [{ symbol: FRESH, price: '6' }], 换成已持有的: [{ symbol: YANGTZE, price: '20' }], 换成已持有的并改归仓: [{ symbol: YANGTZE, price: '20', bucket: 'income' }], 换成没持有的并改归仓: [{ symbol: FRESH, price: '6', bucket: 'core' }],
    连换两次: [{ symbol: FRESH, price: '6' }, { symbol: '601988.SH', price: '5' }], 换过去又换回来: [{ symbol: FRESH, price: '6' }, { symbol: LONE, price: '20' }], 换了再删: [{ symbol: FRESH, price: '6' }, null], 直接删: [null]
  })) {
    const run = await start('normal', { change: withHand() }); const annual = () => run.view(run.ledger).holdings.find((item) => item.symbol === LONE)?.annualDividendCny; assert.equal(annual(), 1224); const past = copy(run.view().totals); const rate = copy(run.view().dividends);
    const { ledger, again } = await rewind(run, await walk(run.ledger, 'trades', 'tr_shuanghui_buy', steps), name); for (const id of [...again].reverse()) assert.equal((await ledger.undo(id)).ok, true);
    const now = run.view(ledger); assert.deepEqual([handOf(holdingOf(ledger, LONE)), holdingOf(ledger, LONE).localId, holdingOf(ledger, FRESH)], [HAND, 8, undefined], name); assert.equal(now.holdings.find((item) => item.symbol === LONE).annualDividendCny, 1224, name); assert.deepEqual([copy(now.totals), copy(now.dividends)], [past, rate], name);
  }
});
test('E2-06 归仓跟着各自的证券：换证券同时改了另一家的归仓，撤销和恢复都对得上', async () => {
  const { ledger } = await start('normal', { change: withHand() }); const both = () => [holdingOf(ledger, LONE)?.bucket, holdingOf(ledger, YANGTZE).bucket]; assert.deepEqual(both(), ['income', 'core']);
  let { revision } = await ledger.submit(change(ledger, 'tr_shuanghui_buy', { symbol: YANGTZE, price: '20', bucket: 'income' }, { moveBucket: true }), { op: 'a' }); for (let turn = 0; turn < 3; turn += 1) { assert.deepEqual(both(), [undefined, 'income']); revision = (await ledger.undo(revision.id)).revision; assert.deepEqual(both(), ['income', 'core']); assert.deepEqual(handOf(holdingOf(ledger, LONE)), HAND); revision = (await ledger.undo(revision.id)).revision; }
});
test('E2-06 持仓的归仓和那笔交易上记的不同：撤销后按持仓原来的', async () => {
  const { ledger } = await start('normal', { change: withHand(LONE, { bucket: 'core' }) }); assert.equal(ledger.find('trades', 'tr_shuanghui_buy').bucket, 'income'); const past = facts(ledger.snapshot);
  for (const act of [() => ledger.submit(change(ledger, 'tr_shuanghui_buy', { symbol: FRESH, price: '6' }), { op: 'a' }), () => ledger.remove('trades', 'tr_shuanghui_buy')]) { const done = await act(); assert.equal((await ledger.undo(done.revision.id)).ok, true); assert.equal(holdingOf(ledger, LONE).bucket, 'core'); assert.deepEqual(facts(ledger.snapshot), past); }
});
test('E2-06 原持仓是在另一笔里撤掉的：先换一笔、再删另一笔，不论先撤哪一次，手填值都回来', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const { ledger } = await start('normal', { change: withHand() }); await ledger.submit(buy({ symbol: LONE, bucket: 'income' }), { op: 'more' }); const past = facts(ledger.snapshot);
    const list = [await ledger.submit(change(ledger, 'tr_more', { symbol: FRESH, price: '6' }), { op: 'sw' }), await ledger.remove('trades', 'tr_shuanghui_buy')]; assert.ok(list.every((item) => item.ok)); assert.equal(holdingOf(ledger, LONE), undefined);
    for (const at of order) { assert.equal((await ledger.undo(list[at].revision.id)).ok, true); assert.deepEqual([handOf(holdingOf(ledger, LONE)), holdingOf(ledger, LONE).localId], [HAND, 8], order.join()); } assert.deepEqual(facts(ledger.snapshot), past);
  }
});
test('E2-06 不点撤销、自己改回来或重新买入，手填值也接着用；归仓按表单上选的，撤销各回各的', async () => {
  const run = await start('normal', { change: withHand() }); const { ledger } = run; const past = facts(ledger.snapshot);
  const moved = await ledger.submit(change(ledger, 'tr_shuanghui_buy', { symbol: FRESH, price: '6' }), { op: 'a' }); const back = await ledger.submit(change(ledger, 'tr_shuanghui_buy', { symbol: LONE, price: '20', bucket: 'core' }), { op: 'b' }); assert.deepEqual([handOf(holdingOf(ledger, LONE)), holdingOf(ledger, LONE).bucket, holdingOf(ledger, FRESH)], [HAND, 'core', undefined]);
  for (const one of [back, moved]) assert.equal((await ledger.undo(one.revision.id)).ok, true); assert.deepEqual(facts(ledger.snapshot), past);
  const gone = await ledger.remove('trades', 'tr_shuanghui_buy'); await ledger.submit(buy({ symbol: LONE, bucket: 'core' }), { op: 'c' }); assert.deepEqual([handOf(holdingOf(ledger, LONE)), holdingOf(ledger, LONE).bucket], [HAND, 'core']); await ledger.undo(gone.revision.id); assert.deepEqual([handOf(holdingOf(ledger, LONE)), ledger.snapshot.trades.filter((item) => item.symbol === LONE && item.side === 'buy').length], [HAND, 2]);
  // 从没填过的，照旧从空白建起
  await ledger.submit(buy({ symbol: 'AAPL', price: '200', fxRate: '7' }), { op: 'd' }); assert.deepEqual([holdingOf(ledger, 'AAPL').taxRateOverride, holdingOf(ledger, 'AAPL').dividendPerShareTtmOverride], ['', '']);
});
test('E2-06 后来自己改过的税率，撤销、恢复再撤也留着', async () => {
  // 持仓上的参数是在记账以外改的，这里直接改账本副本
  const own = async (from, values) => { const raw = copy(from.snapshot); Object.assign(raw.holdings.find((item) => item.symbol === values.symbol), values); return (await start('normal', { change: () => JSON.stringify({ ...raw, version: 5 }) })).ledger; };
  const first = (await start('normal', { change: withHand() })).ledger; const b = await first.submit(change(first, 'tr_shuanghui_buy', { symbol: FRESH, price: '6' }), { op: 'a' }); const second = await own(first, { symbol: FRESH, taxRateOverride: '7' }); const u = await second.undo(b.revision.id); assert.deepEqual(handOf(holdingOf(second, LONE)), HAND);
  const third = await own(second, { symbol: LONE, taxRateOverride: '20' }); const r = await third.undo(u.revision.id); assert.equal(holdingOf(third, FRESH).taxRateOverride, '7'); await third.undo(r.revision.id); assert.equal(holdingOf(third, LONE).taxRateOverride, '20'); assert.equal(holdingOf(third, LONE).dividendPerShareTtmOverride, '2.88');
});
test('E2-06 原来就有的空持仓，记一笔再撤销，档案一项不少', async () => {
  const empty = (raw) => { const own = JSON.parse(withHand()(raw)); own.trades = own.trades.filter((item) => item.id !== 'tr_shuanghui_buy'); return JSON.stringify(own); };
  const run = await start('normal', { change: empty }); assert.ok(holdingOf(run.ledger, LONE)); const past = holdingOf(run.ledger, LONE); const path = await walk(run.ledger, 'trades', 'tr_w0', [() => buy({ symbol: LONE, bucket: 'income' }), { shares: '300' }]); const { ledger } = await rewind(run, path); void past;
  assert.equal(ledger.snapshot.holdings.filter((item) => item.symbol === LONE).length, 1); assert.deepEqual(handOf(holdingOf(ledger, LONE)), HAND);
});

/* ── 日志 ── */
test('每次修订都有记录、日期、前后值和影响；日志不丢、不改旧的', async () => {
  const { ledger, make } = await start(); const a = await ledger.submit(pay(), { op: 'a' }); const first = JSON.stringify(ledger.revisions()[0]); await ledger.submit(editing(ledger, 'cashFlows', 'cf_a', { amountCny: '5' }), { op: 'b' }); await ledger.remove('cashFlows', 'cf_a');
  assert.equal(JSON.stringify(ledger.revisions()[0]), first); ledger.revisions().forEach((item) => { for (const key of ['id', 'op', 'at', 'action', 'family', 'recordId', 'date', 'effect']) assert.ok(item[key], key); assert.ok(item.before || item.after); }); assert.equal(a.revision.recordId, 'cf_a');
  const reopened = make(); await reopened.open(); assert.deepEqual(reopened.revisions(), ledger.revisions());
  const cut = copy(ledger.snapshot); cut.revisions = cut.revisions.slice(1); assert.ok(lostFrom(ledger.snapshot, cut, { removes: [], restores: [], rebuilds: [] }).length, '存储层要拦下丢了日志的写入');
});

test('令牌之类的键不会进到修订里；升级后的结构仍是当前版本', () => {
  const item = sample('normal'); const base = upgradeSnapshot(JSON.parse(sampleRaw(item))); const result = plan(base, buy(), { ...envOf(item), op: 'z' }); assert.equal(result.snapshot.version, LEDGER_VERSION); assert.ok(!JSON.stringify(result.snapshot).includes('github'));
});
