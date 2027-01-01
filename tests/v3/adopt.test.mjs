/* K1：第一次接上云端，旧账在云端集中对过账。一次预览、一次采用；数字和云端一致，本机独有的留下，拿不准的单独问。
   跨年，元旦打开。手算的数写在 adopt-kit.mjs 里。只用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { check, createLedger, createLedgerStore, createSync, device, equal, blankSnapshot, near, newOperation, previewOf, sky } from './sync-kit.mjs';
import { FIXED, LATER, NEW, NEW_CASH, NEW_NET, OLD, OLD_CASH, OLD_NET, TODAY, change, market, newBook, oldBook } from './adopt-kit.mjs';

const { askAgain, choose, chosen, rehearse, scopeOf, sortOut } = await import('../../src/commands/adopt.js');
const { writeExchange, readExchange } = await import('../../src/storage/exchange.js');
const NOON = Date.parse(`${TODAY}T10:00:00`);
const ALL = FIXED + LATER + 1; // 费用、到账日，加一处余额
const env = { market, today: new Date(NOON) };
const see = (book) => previewOf(book, env);
const yearIn = (book, year) => { const { startNetCny, endNetCny, netInflowCny, gainCny, rate, dividendCny } = see(book).returns.years.find((item) => item.year === year); return { startNetCny, endNetCny, netInflowCny, gainCny, rate, dividendCny }; };
const on = async (cloud, raw, minutes = 0, more = {}) => { const item = await device(cloud, { raw, ...more }); item.at.now = NOON + minutes * 60000; item.at.market = market; return item; };
/* 云端已经是对过账的，旧设备第一次开同步 */
async function meet({ cloudRaw = NEW, raw = OLD, before = async () => {}, more } = {}) {
  const cloud = sky(); const one = await on(cloud, cloudRaw); assert.equal((await one.sync.enable()).phase, 'synced');
  const two = await on(cloud, raw, 5, more); await before(two, one); const status = await two.sync.enable();
  return { cloud, one, two, status };
}
const planFor = (item, picks = {}) => rehearse({ mine: item.book(), theirs: item.sync.status.theirs, conflicts: item.sync.status.conflicts, picks, env });
const adopt = (item, picks = {}) => { const plan = planFor(item, picks); assert.equal(plan.open.length, 0, '还有没选的'); return item.sync.resolve(plan.choices, plan.late); };
const onCloud = async (cloud) => readExchange(await cloud.text()).snapshot;
const dates = (book) => book.dailySnapshots.map((item) => item.date).filter((date) => date > '2026-12');
const mark = (id, more = {}) => ({ id, date: '2026-12-30', symbol: '600036.SH', side: 'buy', shares: 100, price: 40, currency: 'CNY', fxRate: 1, feeCny: 5, cashTrackedCny: -4005, bucket: 'core', note: '', createdAt: '2026-12-30T03:00:00Z', updatedAt: '2026-12-30T03:00:00Z', ...more });
const put = (book, item) => change(book, (next) => { next.trades = [item, ...next.trades]; next.currentCashCny += item.cashTrackedCny; });

test('几十处更正：先全部停下来，都认得是云端更正，预演的数和手算一致', async () => {
  const { cloud, two, status } = await meet(); const before = await cloud.text();
  assert.equal(status.phase, 'conflict'); assert.equal(status.first, true); assert.equal(status.conflicts.length, ALL); assert.ok(status.conflicts.every((item) => item.calm));
  near(two.cash(), OLD_CASH); near(see(two.book()).totals.netCny, OLD_NET);
  const plan = planFor(two); assert.equal(plan.open.length, 0); near(plan.after.currentCashCny, NEW_CASH); near(see(plan.after).totals.netCny, NEW_NET);
  const scope = scopeOf(two.book(), status.theirs, plan.after); assert.deepEqual([scope.changed.length, scope.added.length, scope.kept.length, scope.gone.length], [FIXED + LATER, 1, 0, 0]);
  assert.deepEqual(scope.changed.find((item) => item.family === 'trades').fields, ['feeCny']); assert.deepEqual(scope.changed.find((item) => item.family === 'dividendLedger').fields, ['receivedDate']);
  near(two.cash(), OLD_CASH, '预演不改账'); assert.equal(await cloud.text(), before, '预演不写云端');
});
test('采用一次：两边一致，年末基数、年度收益和云端相同，再同步不重复', async () => {
  const { cloud, one, two } = await meet(); const target = await onCloud(cloud); const mine = structuredClone(two.book());
  assert.equal((await adopt(two)).phase, 'synced'); near(two.cash(), NEW_CASH);
  for (const year of [2025, 2026, 2027]) assert.deepEqual(yearIn(two.book(), year), yearIn(target, year), `${year}`);
  // 年末 369,676.60；2026 年收益 = 369,676.60 − 295,720.60 − 39,000 − 余额对平的 300
  near(yearIn(two.book(), 2027).startNetCny, NEW_NET); near(yearIn(two.book(), 2026).gainCny, 34656); assert.notEqual(yearIn(mine, 2026).gainCny, yearIn(two.book(), 2026).gainCny);
  const { head } = two.ledger; await check(two); await check(two); assert.equal(two.ledger.head, head, '没有再写'); await check(one); equal(one, two);
  assert.equal(two.sync.status.unsettled, null);
});
test('按旧数算的快照不带到云端，受影响以前的照旧留着；原来那份和云端那份都有副本', async () => {
  const early = { ...oldBook.dailySnapshots[0], date: '2025-12-30' };
  const { cloud, two } = await meet({ raw: JSON.stringify(change(oldBook, (book) => { book.dailySnapshots = [early, ...book.dailySnapshots]; })) });
  await adopt(two); const book = await onCloud(cloud); assert.ok(!dates(book).includes('2026-12-30')); assert.ok(book.dailySnapshots.some((item) => item.date === '2025-12-30'));
  near(book.dailySnapshots.find((item) => item.date === '2026-12-31').netCny, NEW_NET);
  const copies = await two.ledger.copies(); const kept = await Promise.all(copies.map(({ revision }) => two.ledger.copy(revision))); assert.ok(kept.some((item) => dates(item).includes('2026-12-30') && Math.abs(item.currentCashCny - OLD_CASH) < 0.005), '原来那份'); assert.ok(copies.some(({ why }) => why === 'cloud'), '云端那份');
  // 换回原来那份，数也回到原来的
  const back = copies.find((item, index) => dates(kept[index]).includes('2026-12-30')); assert.ok((await two.ledger.swapBack(back.revision)).ok); near(two.cash(), OLD_CASH);
});
test('只有这台设备有的一笔：留下，算进余额，另一台也有，只有一笔', async () => {
  const { one, two, status } = await meet({ raw: JSON.stringify(put(oldBook, mark('tr_mine'))) }); assert.ok(status.conflicts.every((item) => item.calm));
  const plan = planFor(two); assert.deepEqual(scopeOf(two.book(), status.theirs, plan.after).kept.map(({ id }) => id), ['tr_mine']);
  assert.equal((await adopt(two)).phase, 'synced'); near(two.cash(), NEW_CASH - 4005); await check(one); equal(one, two); near(one.cash(), NEW_CASH - 4005); assert.equal(one.book().trades.filter((item) => item.id === 'tr_mine').length, 1);
});
test('新版里在这台设备上又改过的那笔：两边都改过，单独问，不跟着一起采用', async () => {
  const { two, status } = await meet({ before: async (item) => { await item.revise('trade', 'tr_k1_3', { date: '2026-09-04', symbol: '600900.SH', side: 'buy', shares: '10', price: '20', currency: 'CNY', feeCny: '9', bucket: 'core', note: '' }); } });
  const alone = status.conflicts.filter((item) => !item.calm); assert.deepEqual(alone.map((item) => item.key), ['trades|tr_k1_3']); assert.equal(planFor(two).open.length, 1, '没有替用户选');
  await adopt(two, { 'trades|tr_k1_3': 'mine' }); assert.equal(two.book().trades.find((item) => item.id === 'tr_k1_3').feeCny, 9); assert.equal(two.book().trades.find((item) => item.id === 'tr_k1_4').feeCny, 5); near(two.cash(), NEW_CASH - 4);
});
test('旧版里比云端晚改的：时间只用来挑出来单独问，不自动选哪边', async () => {
  const raw = JSON.stringify(change(oldBook, (book) => { Object.assign(book.trades.find((item) => item.id === 'tr_k1_0'), { feeCny: 7, cashTrackedCny: -207, updatedAt: '2026-12-31T12:00:00Z' }); book.currentCashCny -= 7; }));
  const { status } = await meet({ raw }); assert.deepEqual(status.conflicts.filter((item) => !item.calm).map((item) => item.key), ['trades|tr_k1_0']);
});
test('这台设备自己校准过现金：余额单独问，不当成云端更正', async () => {
  const { two, status } = await meet({ before: async (item) => { await item.submit({ kind: 'calibrate', values: { date: TODAY, amountCny: '20000' } }); } });
  assert.deepEqual(status.conflicts.filter((item) => !item.calm).map((item) => item.kind), ['cash']); await adopt(two, { 'account|cash': 'mine' }); near(two.cash(), 20000);
});
test('像是重复的：云端补录的费用不同，问是不是同一笔；是同一笔只留一笔，是两笔都留', async () => {
  const cloudRaw = JSON.stringify(put(newBook, mark('tr_cloud', { date: '2026-12-29', feeCny: 6, cashTrackedCny: -4006 }))); const raw = JSON.stringify(put(oldBook, mark('tr_mine')));
  for (const [side, count, cash] of [['theirs', 1, NEW_CASH - 4006], ['both', 2, NEW_CASH - 4006 - 4005]]) {
    const { one, two, status } = await meet({ cloudRaw, raw }); const [twin, ...rest] = status.conflicts.filter((item) => !item.calm); assert.equal(rest.length, 0); assert.equal(twin.kind, 'twin'); assert.equal(twin.alike, true);
    assert.equal((await adopt(two, { [twin.key]: side })).phase, 'synced'); assert.equal(two.book().trades.filter((item) => item.symbol === '600036.SH' && item.date > '2026-12').length, count); near(two.cash(), cash, side); await check(one); equal(one, two);
  }
});
test('隔得远、价格差得多的不算重复，不打扰', async () => {
  const cloudRaw = JSON.stringify(put(newBook, mark('tr_cloud', { date: '2026-12-20' }))); assert.ok((await meet({ cloudRaw, raw: JSON.stringify(put(oldBook, mark('tr_mine'))) })).status.conflicts.every((item) => item.calm));
  assert.ok((await meet({ cloudRaw, raw: JSON.stringify(put(oldBook, mark('tr_mine', { date: '2026-12-21', price: 42, cashTrackedCny: -4205 }))) })).status.conflicts.every((item) => item.calm));
});
test('一边删了一边改过：单独问', async () => {
  const { status } = await meet({ before: async (item) => { assert.ok((await item.ledger.remove('trades', 'tr_k1_5')).ok); } }); assert.deepEqual(status.conflicts.filter((item) => !item.calm).map((item) => [item.key, item.kind]), [['trades|tr_k1_5', 'removed']]);
});
test('合起来卖超的：预演时就一起露出来，按一次存好', async () => {
  // 招商银行 1,500 股，两边各卖 1,000
  const sell = (id, date, price) => mark(id, { side: 'sell', shares: 1000, date, price, cashTrackedCny: 1000 * price - 5 });
  const { two, status } = await meet({ cloudRaw: JSON.stringify(put(newBook, sell('tr_a', '2026-12-10', 40))), raw: JSON.stringify(put(oldBook, sell('tr_b', '2026-12-30', 44))) }); assert.ok(status.conflicts.every((item) => item.calm));
  const plan = planFor(two); assert.equal(plan.open.length, 1); const [over] = plan.open; assert.equal(over.kind, 'oversold');
  assert.equal((await adopt(two, { [over.key]: 'theirs' })).phase, 'synced'); assert.deepEqual(two.book().trades.filter((item) => item.side === 'sell' && item.date > '2026-12').map(({ id }) => id), ['tr_a']);
});
test('看着预览时云端又变了：先前的不算数，重新看一遍；没有写过', async () => {
  const { cloud, one, two } = await meet(); await one.deposit(50, { date: TODAY }); await check(one); const text = await cloud.text(); const { head } = two.ledger;
  assert.equal((await adopt(two)).phase, 'conflict'); assert.equal(two.ledger.head, head); assert.equal(await cloud.text(), text); assert.equal((await adopt(two)).phase, 'synced'); near(two.cash(), NEW_CASH + 50);
});
test('看着预览时这台设备又记了一笔：余额重新问过，那笔不丢', async () => {
  const { cloud, two } = await meet(); const plan = planFor(two); await two.deposit(70, { date: TODAY }); const text = await cloud.text();
  assert.equal((await two.sync.resolve(plan.choices, plan.late)).phase, 'conflict'); assert.equal(await cloud.text(), text); assert.equal((await adopt(two)).phase, 'synced'); near(two.cash(), NEW_CASH + 70);
});
test('采用后上传没收到答复、断网：账已在本机，重试不重复', async () => {
  const { cloud, one, two } = await meet({ raw: JSON.stringify(put(oldBook, mark('tr_mine'))) }); two.at.lose = true; const after = await adopt(two); assert.notEqual(after.phase, 'conflict'); assert.equal(after.unsettled, null); near(two.cash(), NEW_CASH - 4005);
  for (let turn = 0; turn < 3; turn += 1) await check(two); near(two.cash(), NEW_CASH - 4005); assert.equal((await onCloud(cloud)).trades.filter((item) => item.id === 'tr_mine').length, 1); await check(one); equal(one, two);
});
test('离线按下：没有采用，仍然写明没有核对', async () => {
  const { two } = await meet(); const { head } = two.ledger; two.at.online = false; const status = await adopt(two); assert.equal(status.phase, 'offline'); assert.equal(status.unsettled.count, ALL); assert.equal(two.ledger.head, head);
  two.at.online = true; await check(two, 'conflict'); assert.equal((await adopt(two)).phase, 'synced');
});
/* 关掉再打开：同一个库、同一份同步记录，重新建一套 */
async function reopen(item, cloud, { crash = false } = {}) {
  const store = createLedgerStore({ backend: item.at.backend, readLegacy: () => item.at.raw, now: () => new Date(item.at.now += 1000), blank: blankSnapshot(`lg_${newOperation()}`) }); const live = () => ({ market, today: new Date(item.at.now), now: item.at.now });
  const ledger = createLedger({ store, env: live, pause: async () => {} }); await ledger.open();
  const { createLocalRemote } = await import('./sync-kit.mjs'); const at = { online: true };
  const sync = createSync({ ledger, remote: createLocalRemote({ backend: cloud.backend, online: () => at.online }), notes: crash ? { ...item.notes, get: (key) => item.notes.get(key) } : item.notes, env: live, online: () => at.online, later: () => 0, cancel: () => {} });
  return { at, ledger, sync, book: () => ledger.snapshot, cash: () => ledger.snapshot.currentCashCny };
}
test('没选就关掉、离线重开：还知道没有核对过；连上以后接着看', async () => {
  const { cloud, two } = await meet(); const again = await reopen(two, cloud); again.at.online = false; const status = await again.sync.check(); assert.equal(status.phase, 'offline'); assert.equal(status.unsettled.count, ALL);
  again.at.online = true; await check(again, 'conflict'); assert.equal((await adopt(again)).phase, 'synced'); near(again.cash(), NEW_CASH); assert.equal(again.sync.status.unsettled, null);
});
test('存好以后、记下云端版本以前断电：重开自动接上，不再问、不重复', async () => {
  const { cloud, one, two } = await meet({ raw: JSON.stringify(put(oldBook, mark('tr_mine'))) }); const { set } = two.notes; const plan = planFor(two);
  two.notes.set = async (key, value) => { if (key === 'cloud') throw new Error('断电'); return set(key, value); }; await two.sync.resolve(plan.choices, plan.late); two.notes.set = set; near(two.cash(), NEW_CASH - 4005);
  const again = await reopen(two, cloud); await check(again); near(again.cash(), NEW_CASH - 4005); await check(one); near(one.cash(), NEW_CASH - 4005); assert.equal(one.book().trades.filter((item) => item.id === 'tr_mine').length, 1);
});
test('存到一半断了：现在的账没有动，再按一次就好', async () => {
  const { two } = await meet(); const { head } = two.ledger; const { run } = two.at.backend; let fail = true; two.at.backend.run = (mode, work) => (fail && mode === 'readwrite' ? Promise.reject(new Error('断电')) : run.call(two.at.backend, mode, work));
  await adopt(two); near(two.cash(), OLD_CASH); assert.equal(two.ledger.head, head); assert.ok(two.sync.status.unsettled); fail = false; await check(two, 'conflict'); assert.equal((await adopt(two)).phase, 'synced'); near(two.cash(), NEW_CASH);
});
test('云端还只有旧版那份：同样一次采用', async () => {
  const cloud = sky(); const two = await on(cloud, OLD, 5, { earlier: async () => ({ version: 'a', text: NEW }) }); const status = await two.sync.enable(); assert.equal(status.phase, 'conflict'); assert.equal(status.first, true); assert.ok(status.conflicts.every((item) => item.calm));
  assert.equal((await adopt(two)).phase, 'synced'); near(two.cash(), NEW_CASH); near((await onCloud(cloud)).currentCashCny, NEW_CASH); assert.equal(two.sync.status.unsettled, null);
});
test('有共同的一份时照旧：两边改了同一笔，还是一处一处选，不归进更正', async () => {
  const { one, two } = await meet(); await adopt(two); await check(one); const fix = (item, feeCny) => item.revise('trade', 'tr_k1_1', { date: '2026-09-02', symbol: '600900.SH', side: 'buy', shares: '10', price: '20', currency: 'CNY', feeCny, bucket: 'core', note: '' });
  await fix(one, '6'); await fix(two, '8'); await check(one); const status = await check(two, 'conflict'); assert.equal(status.first, false); assert.deepEqual(status.conflicts.map((item) => [item.key, item.calm]), [['trades|tr_k1_1', undefined]]); assert.equal(status.unsettled.count, 1);
});
test('备份导出、恢复以后再采用，数一样；关掉同步就不再说没有核对', async () => {
  const { two } = await meet(); const text = writeExchange(two.book()); const { snapshot } = readExchange(text); assert.ok((await two.ledger.adopt(snapshot, { op: newOperation() })).ok); const status = await two.sync.check(); assert.ok(['conflict', 'books'].includes(status.phase)); near(two.cash(), OLD_CASH);
  if (status.phase === 'conflict') await adopt(two); else await two.sync.choose('theirs'); near(two.cash(), NEW_CASH); assert.equal(two.sync.status.unsettled, null);
  const other = await meet(); await other.two.sync.disable(); assert.equal(other.two.sync.status.unsettled, null); near(other.two.cash(), OLD_CASH);
});
test('不写死年份：整本往后挪一年，一样成立', async () => {
  const shift = (raw) => raw.replace(/\b(20\d\d)-(\d\d)-(\d\d)/g, (all, year, month, day) => `${Number(year) + 1}-${month}-${day}`).replace(/"year":(\d+)/g, (all, year) => `"year":${Number(year) + 1}`);
  const cloud = sky(); const later = Date.parse('2028-01-01T10:00:00'); const one = await device(cloud, { raw: shift(NEW) }); one.at.now = later; await one.sync.enable(); const two = await device(cloud, { raw: shift(OLD) }); two.at.now = later + 60000; const status = await two.sync.enable(); assert.ok(status.conflicts.length === ALL && status.conflicts.every((item) => item.calm));
  await adopt(two); near(two.cash(), NEW_CASH); assert.ok(!two.book().dailySnapshots.some((item) => item.date === '2027-12-30'));
});
test('设备时间不准：看着比云端早，只要在这台设备上改过、校准过，仍单独问', () => {
  const [early, late] = ['2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z']; const cash = { key: 'account|cash', kind: 'cash', mine: { amountCny: 1, date: '2026-12-01' }, theirs: { amountCny: 2, date: '2026-12-31' } };
  const row = { key: 'trades|a', kind: 'record', family: 'trades', id: 'a', mine: { updatedAt: early }, theirs: { updatedAt: late } }; const book = (...names) => ({ revisions: names.map(([family, recordId], index) => ({ id: `r${index}`, family, recordId })) });
  const calm = (mine, theirs) => sortOut([row, cash], mine, theirs).map((item) => item.calm); const own = book(['trades', 'a'], ['account', 'cash']);
  assert.deepEqual(calm(book(), book()), [true, true]); assert.deepEqual(calm(own, book()), [false, false]); assert.deepEqual(calm(own, own), [true, true], '云端见过的修订不算');
});
/* K1-03：选择只对当时看到的那两份内容算数。这台设备费用 7，云端 5，后来云端改成 24 */
const disputed = JSON.stringify(change(oldBook, (book) => { Object.assign(book.trades.find((item) => item.id === 'tr_k1_0'), { feeCny: 7, cashTrackedCny: -207, updatedAt: '2026-12-31T12:00:00Z' }); book.currentCashCny -= 7; }));
const KEY = 'trades|tr_k1_0'; const fee = (item, feeCny, id = 'tr_k1_0', date = '2026-09-01') => item.revise('trade', id, { date, symbol: '600900.SH', side: 'buy', shares: '10', price: '20', currency: 'CNY', feeCny, bucket: 'core', note: '' });
const feeOf = (book) => book.trades.find((item) => item.id === 'tr_k1_0').feeCny;
test('选过以后有一边变了：先前的选择撤掉，变回去也要重新选；只是修改时间或字段先后不同不算变', () => {
  const item = (mine, theirs, more = {}) => ({ key: KEY, kind: 'record', family: 'trades', id: 'tr_k1_0', mine: { id: 'tr_k1_0', feeCny: mine, updatedAt: 'a' }, theirs: { id: 'tr_k1_0', feeCny: theirs, updatedAt: 'b' }, ...more });
  for (const side of ['mine', 'theirs']) for (const next of [item(7, 24), item(8, 5), item(7, 5, { kind: 'removed', theirs: null })]) {
    let picks = choose({}, item(7, 5), side); assert.equal(chosen(picks, item(7, 5)), side); assert.equal(askAgain(picks, item(7, 5)), false);
    assert.equal(chosen(picks, item(7, 5, { theirs: { updatedAt: 'c', feeCny: 5, id: 'tr_k1_0' } })), side, '内容没有变');
    assert.equal(chosen(picks, next), ''); assert.equal(askAgain(picks, next), true); assert.equal(chosen(picks, item(7, 5)), '', '变回去也要重新选');
    picks = choose(picks, next, side); assert.equal(chosen(picks, next), side); assert.equal(askAgain(picks, next), true, '还列在要选的里面');
  }
  const cash = (at, amountCny = 2) => ({ key: 'account|cash', kind: 'cash', mine: { amountCny: 1 }, theirs: { amountCny }, at: ['a', at] }); assert.equal(chosen(choose({}, cash('b'), 'mine'), cash('c')), '', '又校准过一次，数碰巧一样也不算'); assert.equal(chosen(choose({}, cash('b'), 'mine'), cash('b', 3)), '');
});
test('单独问过的那笔，云端后来又改了：仍单独问，不变成一次采用；重开以后也一样', async () => {
  const { cloud, one, two } = await meet({ raw: disputed }); one.at.now = NOON + 3600000; await fee(one, '24'); await check(one); const text = await cloud.text(); const { head } = two.ledger;
  assert.equal((await adopt(two, { [KEY]: 'mine' })).phase, 'conflict'); assert.equal(two.ledger.head, head); assert.equal(await cloud.text(), text);
  for (const item of [two, await reopen(two, cloud)]) { const status = await check(item, 'conflict'); assert.deepEqual(status.conflicts.filter((one) => !one.calm).map((one) => one.key), [KEY]); assert.equal(planFor(item).open.length, 1); }
  assert.equal((await adopt(two, { [KEY]: 'theirs' })).phase, 'synced'); assert.equal(feeOf(two.book()), 24); near(two.cash(), NEW_CASH - 19);
});
test('按下以后这台设备又改了那笔：选了哪边都不写，重新选一次就好', async () => {
  for (const [side, value, cash] of [['mine', 9, NEW_CASH - 4], ['theirs', 5, NEW_CASH]]) {
    const { cloud, two } = await meet({ raw: disputed }); const text = await cloud.text(); const plan = planFor(two, { [KEY]: side }); await fee(two, '9'); const { head } = two.ledger;
    const status = await two.sync.resolve(plan.choices, plan.late); assert.equal(status.phase, 'conflict'); assert.equal(two.ledger.head, head); assert.equal(await cloud.text(), text); assert.equal(status.conflicts.find((item) => item.key === KEY).mine.feeCny, 9);
    assert.equal((await adopt(two, { [KEY]: side })).phase, 'synced'); assert.equal(feeOf(two.book()), value); near(two.cash(), cash, side);
  }
});
test('按下以后这台设备只改了那笔的备注，余额没有变：也要重新选', async () => {
  for (const side of ['mine', 'theirs']) {
    const { cloud, two } = await meet({ raw: disputed }); const text = await cloud.text(); const plan = planFor(two, { [KEY]: side }); await two.revise('trade', 'tr_k1_0', { date: '2026-09-01', symbol: '600900.SH', side: 'buy', shares: '10', price: '20', currency: 'CNY', feeCny: '7', bucket: 'core', note: '后来补的' });
    const status = await two.sync.resolve(plan.choices, plan.late); assert.equal(status.phase, 'conflict', side); assert.equal(await cloud.text(), text); assert.equal(status.conflicts.find((item) => item.key === KEY).mine.note, '后来补的');
    assert.equal((await adopt(two, { [KEY]: 'mine' })).phase, 'synced'); assert.equal(two.book().trades.find((item) => item.id === 'tr_k1_0').note, '后来补的'); near(two.cash(), NEW_CASH - 2);
  }
});
test('预演里原来能一次采用的，改选以后又变了：算没选，不退回云端的', async () => {
  const { two } = await meet(); const { conflicts, theirs } = two.sync.status; const item = conflicts.find((one) => one.key === KEY); const picks = choose({}, item, 'mine'); const plan = (list) => rehearse({ mine: two.book(), theirs, conflicts: list.map((one) => (askAgain(picks, one) ? { ...one, calm: false } : one)), pickOf: (one) => chosen(picks, one), env });
  assert.equal(plan(conflicts).choices[KEY], 'mine'); assert.equal(plan(conflicts).open.length, 0); const next = conflicts.map((one) => (one === item ? { ...one, theirs: { ...one.theirs, feeCny: 24 } } : one)); assert.deepEqual(plan(next).open.map((one) => one.key), [KEY]);
});
