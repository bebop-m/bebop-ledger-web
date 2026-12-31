/* 第一次开启同步，等云端回话的时候照样记账（I3-03）。
   已经记下的不能被换走，也不能没传就说已同步；能并的自动并，只算一次；另一个标签页、断网重试、关掉重开都一样。只用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, START, RemoteError, blankSnapshot, check, createLedger, createLedgerStore, createLocalRemote, createSync, device, equal, market, near, newOperation, sky, writeExchange } from './sync-kit.mjs';
import { at, deposit, oldOf } from './switch-kit.mjs';

const CLOUD = oldOf(deposit('cf_cloud', 90, '01')); const NOTE = '等的时候记的';
const mine = (book) => book.cashFlows.filter((item) => item.note === NOTE).length;
const whole = (book, extra = 123) => { assert.equal(mine(book), 1, '等的时候记的那笔'); assert.equal(book.cashFlows.filter((item) => item.id === 'cf_cloud').length, 1); near(book.currentCashCny, START + 90 + extra); };
/* 一道闸：读到这里停住，等放行。只拦第一次 */
function gate(answer) { let open; let reached; const passed = new Promise((resolve) => { open = resolve; }); const here = new Promise((resolve) => { reached = resolve; }); let first = true; return { here, open, read: async () => { if (first) { first = false; reached(); await passed; } return answer(); } }; }
const old = (text = CLOUD) => ({ version: 'a', text });
/* 同一台设备的另一个页面：同一个库，各有各的账本对象 */
async function page(item) { const store = createLedgerStore({ backend: item.at.backend, readLegacy: () => item.at.raw, now: () => new Date(item.at.now += 1000), blank: blankSnapshot(`lg_${newOperation()}`) }); const env = () => ({ market, today: new Date(item.at.now), now: item.at.now }); const ledger = createLedger({ store, env, pause: async () => {} }); await ledger.open(); return { ledger, env, deposit: async (amount) => { const answer = await ledger.submit({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: String(amount), note: NOTE } }, { op: newOperation() }); assert.ok(answer.ok); } }; }
const reopen = async (item, cloud, earlier) => { const next = await page(item); return { book: () => next.ledger.snapshot, sync: createSync({ ledger: next.ledger, remote: createLocalRemote({ backend: cloud.backend, online: () => true }), earlier, notes: item.notes, env: next.env, online: () => true, later: () => 0, cancel: () => {} }) }; };
const onCloud = async (cloud) => { const text = await cloud.text(); return text ? JSON.parse(text).ledger : null; };

test('空账等旧版云端时记了一笔：自动并进去，只算一次；重开、第二台设备都一样', async () => {
  for (const where of ['同一页', '另一个标签页']) {
    const cloud = sky(); const wait = gate(() => old()); const one = await device(cloud, { raw: null, earlier: wait.read });
    const going = one.sync.enable(); await wait.here;
    if (where === '同一页') await one.deposit(123, { note: NOTE }); else await (await page(one)).deposit(123);
    wait.open(); assert.equal((await going).phase, 'synced', where); whole(one.book()); whole(await onCloud(cloud));
    const { head } = one.ledger; await check(one); assert.equal(one.ledger.head, head, '没有再并一次');
    const again = await reopen(one, cloud, async () => old()); await check(again); whole(again.book());
    const two = await device(cloud, { raw: null, minutes: 5 }); assert.equal((await two.sync.enable()).phase, 'synced'); equal(one, two); await two.deposit(1); await check(two); await check(one); whole(one.book(), 124);
  }
});
test('空账等新账本下载时记了一笔：一样并进去，不问是不是两本账', async () => {
  const cloud = sky(); const first = await device(cloud, { raw: CLOUD }); assert.equal((await first.sync.enable()).phase, 'synced');
  const real = createLocalRemote({ backend: cloud.backend, online: () => true }); const wait = gate(() => real.read());
  const two = await device(cloud, { raw: null, minutes: 5, remote: { ...real, read: wait.read } });
  const going = two.sync.enable(); await wait.here; await two.deposit(123, { note: NOTE }); wait.open();
  assert.equal((await going).phase, 'synced'); whole(two.book()); await check(first); whole(first.book()); equal(first, two);
});
test('正要换上的那一刻还有一笔没存完：先存完，再按新的账判断', async () => {
  const cloud = sky(); const one = await device(cloud, { raw: null, earlier: async () => old() }); let saving;
  const { takeOver } = one.ledger; one.ledger.takeOver = (...rest) => { saving ||= one.deposit(123, { note: NOTE }); return takeOver(...rest); };
  assert.equal((await one.sync.enable()).phase, 'synced'); await saving; whole(one.book()); whole(await onCloud(cloud));
});
test('等的时候断网、关掉重开：那笔还在，连上以后自动并进去', async () => {
  const cloud = sky(); const wait = gate(() => { throw new RemoteError('offline'); }); const one = await device(cloud, { raw: null, earlier: wait.read });
  const going = one.sync.enable(); await wait.here; await one.deposit(123, { note: NOTE }); wait.open(); assert.equal((await going).phase, 'offline');
  assert.equal(mine(one.book()), 1); assert.equal(await cloud.text(), '');
  const again = await reopen(one, cloud, async () => old()); await check(again); whole(again.book()); whole(await onCloud(cloud));
});
test('等的时候导入了别的账：不合并、不换走、不上传，由用户选', async () => {
  const cloud = sky(); const wait = gate(() => old()); const one = await device(cloud, { raw: null, earlier: wait.read }); const going = one.sync.enable(); await wait.here;
  const other = { ...blankSnapshot('lg_far'), currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: [{ id: 'cf_far', date: DAY, type: 'deposit', amountCny: 5, note: NOTE, createdAt: at('01'), updatedAt: at('01') }] };
  assert.ok((await one.ledger.adopt(other, { op: newOperation() })).ok); wait.open(); assert.equal((await going).phase, 'books'); assert.equal(mine(one.book()), 1); near(one.cash(), 5); assert.equal(await cloud.text(), '');
});
test('选了用云端那份以后、换上以前又记了一笔：先前的选择不算数，再问一次', async () => {
  const far = (id, note) => JSON.stringify({ ...blankSnapshot('x'), version: 5, ledgerInfo: undefined, currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: [{ id, date: DAY, type: 'deposit', amountCny: 5, note, createdAt: at('01'), updatedAt: at('01') }] });
  for (const place of ['旧版云端', '新账本']) {
    const cloud = sky(); let wait = { read: async () => old(far('cf_far', '别人的')) };
    if (place === '新账本') await cloud.put(writeExchange({ ...blankSnapshot('lg_far'), currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: JSON.parse(far('cf_far', '别人的')).cashFlows }));
    const one = await device(cloud, { raw: CLOUD, earlier: () => wait.read() }); assert.equal((await one.sync.enable()).phase, 'books', place);
    const before = await cloud.text(); let saving; const { takeOver } = one.ledger; one.ledger.takeOver = (...rest) => { saving ||= one.deposit(123, { note: NOTE }); return takeOver(...rest); };
    assert.equal((await one.sync.choose('theirs')).phase, 'books', place); await saving; whole(one.book()); assert.equal(await cloud.text(), before);
    assert.equal((await one.sync.choose('theirs')).phase, 'synced', place); near(one.cash(), 5); assert.equal(mine(await one.store.peek(one.ledger.previous)), 1, '换下的那份留着');
  }
});
test('没有等着云端的时候自己记的一本账，后来云端有了另一本：照旧由用户选，不自动混在一起', async () => {
  const cloud = sky(); const one = await device(cloud, { raw: null }); assert.equal((await one.sync.enable()).empty, true); await one.deposit(123, { note: NOTE });
  const far = await device(cloud, { raw: CLOUD }); assert.equal((await far.sync.enable()).phase, 'synced'); await check(one, 'books'); assert.equal(mine(one.book()), 1);
  // 关过同步的，等候时留下的记号也不再算
  const wait = gate(() => { throw new RemoteError('offline'); }); const two = await device(sky(), { raw: null, earlier: wait.read }); const going = two.sync.enable(); await wait.here; wait.open(); await going; await two.sync.disable(); assert.equal(await two.notes.get('blank'), null);
});
test('开启以前在另一个标签页记的、旧版留在这台设备上的：不是等候时记的，照旧由用户选', async () => {
  const cloud = sky(); const one = await device(cloud, { raw: null, earlier: async () => old() }); await (await page(one)).deposit(123); assert.equal((await one.sync.enable()).phase, 'books'); assert.equal(mine(one.book()), 1); assert.equal(await cloud.text(), '');
  const wait = gate(() => { throw new RemoteError('offline'); }); const two = await device(sky(), { raw: null, earlier: wait.read }); const going = two.sync.enable(); await wait.here; wait.open(); await going;
  two.at.raw = JSON.stringify({ ...blankSnapshot('x'), version: 5, ledgerInfo: undefined, currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: [{ id: 'cf_far', date: DAY, type: 'deposit', amountCny: 5, note: NOTE, createdAt: at('01'), updatedAt: at('01') }] });
  const again = await reopen(two, sky(), async () => old()); await check(again, 'books'); assert.equal(mine(again.book()), 1);
});

/* 等云端回话的那段时间里做一件事。read 停在选择以后的第一次读取 */
async function during(one, wire, choose, act) { const wait = gate(() => wire.read()); wire.hold = wait.read; const going = choose(); await wait.here; await act(); wire.hold = null; wait.open(); return going; }
const held = (cloud) => { const real = createLocalRemote({ backend: cloud.backend, online: () => true }); const wire = { hold: null, read: () => real.read() }; return { wire, remote: { ...real, read: () => (wire.hold ? wire.hold() : real.read()) } }; };
const FAR = { ...blankSnapshot('lg_far'), currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: [{ id: 'cf_far', date: DAY, type: 'deposit', amountCny: 5, note: '别人的', createdAt: at('01'), updatedAt: at('01') }] };
async function asked(place) { const cloud = sky(); if (place === '新账本') await cloud.put(writeExchange(FAR)); const { wire, remote } = held(cloud); const one = await device(cloud, { raw: CLOUD, remote, earlier: async () => old(JSON.stringify({ ...FAR, version: 5, ledgerInfo: undefined })) }); assert.equal((await one.sync.enable()).phase, 'books', place); return { cloud, wire, one }; }

test('选了用云端的、等云端回话时又记了一笔：两边都不动，再问一次；没有变的一次就好（I3-03b）', async () => {
  for (const place of ['旧版云端', '新账本']) for (const where of ['没有变', '同一页', '另一个标签页']) {
    const { cloud, wire, one } = await asked(place); const name = `${place} ${where}`; const before = await cloud.text(); const cash = one.cash();
    const status = await during(one, wire, () => one.sync.choose('theirs'), async () => { if (where === '同一页') await one.deposit(123, { note: NOTE }); if (where === '另一个标签页') await (await page(one)).deposit(123); });
    if (where === '没有变') { assert.equal(status.phase, 'synced', name); near(one.cash(), 5); continue; }
    assert.equal(status.phase, 'books', name); assert.equal(mine(one.book()), 1, name); near(one.cash(), cash + 123); assert.equal(await cloud.text(), before, name);
    assert.equal((await one.sync.choose('theirs')).phase, 'synced', name); near(one.cash(), 5); assert.equal(mine(await one.store.peek(one.ledger.previous)), 1, '换下的那份留着');
  }
});
test('看到两本账以后、点下以前另一个标签页记过：这一页没有看到，也再问一次', async () => {
  for (const place of ['旧版云端', '新账本']) { const { one } = await asked(place); await (await page(one)).deposit(123); assert.equal((await one.sync.choose('theirs')).phase, 'books', place); assert.equal(mine(one.book()), 1, place); }
});
test('选了用这台设备的、等的时候又记了一笔：一起传上去，不再问；等的时候整份换过账的再问', async () => {
  for (const place of ['旧版云端', '新账本']) {
    const { cloud, wire, one } = await asked(place); const cash = one.cash(); assert.equal((await during(one, wire, () => one.sync.choose('mine'), () => one.deposit(123, { note: NOTE }))).phase, 'synced', place); near(one.cash(), cash + 123); assert.equal(mine(await onCloud(cloud)), 1, place);
    const again = await asked(place); const before = await again.cloud.text(); const other = { ...FAR, ledgerInfo: { ...FAR.ledgerInfo, id: 'lg_third' }, cashFlows: [{ ...FAR.cashFlows[0], id: 'cf_third', amountCny: 7, note: NOTE }], currentCashCny: 7 };
    assert.equal((await during(again.one, again.wire, () => again.one.sync.choose('mine'), async () => assert.ok((await again.one.ledger.adopt(other, { op: newOperation() })).ok))).phase, 'books', place); assert.equal(await again.cloud.text(), before, place);
  }
});
/* 两台设备改了同一笔，第二台停在要选的地方 */
async function clash(prepare) { const cloud = sky(); const { wire, remote } = held(cloud); const [one, two] = [await device(cloud), await device(cloud, { minutes: 30, remote })]; for (const item of [one, two]) assert.equal((await item.sync.enable()).phase, 'synced'); await prepare(one, two); await check(one); const { conflicts } = await check(two, 'conflict'); return { cloud, wire, one, two, key: conflicts[0].key, kind: conflicts[0].kind }; }
test('同一笔选了云端的、等的时候又改了这一笔：改的不丢，再问一次；只记了别的照常一次完成', async () => {
  const prepare = (id) => async (one, two) => { const made = await one.deposit(100); id.value = made.recordId; await check(one); await check(two); await one.revise('cash', id.value, { date: DAY, type: 'deposit', amountCny: '110', note: '' }); await two.revise('cash', id.value, { date: DAY, type: 'deposit', amountCny: '120', note: '' }); };
  for (const [side, act, phase, amount] of [['theirs', 'edit', 'conflict', 130], ['theirs', 'other', 'synced', 110], ['theirs', 'none', 'synced', 110], ['mine', 'edit', 'synced', 130]]) {
    const id = {}; const { cloud, wire, two, key } = await clash(prepare(id)); const before = await cloud.text(); const name = `${side} ${act}`;
    const status = await during(two, wire, () => two.sync.resolve({ [key]: side }), async () => { if (act === 'edit') await two.revise('cash', id.value, { date: DAY, type: 'deposit', amountCny: '130', note: '' }); if (act === 'other') await two.deposit(7, { note: NOTE }); });
    assert.equal(status.phase, phase, name); assert.equal(two.book().cashFlows.find((item) => item.id === id.value).amountCny, amount, name); assert.equal(mine(two.book()), act === 'other' ? 1 : 0, name); near(two.cash(), START + amount + (act === 'other' ? 7 : 0), name);
    if (phase === 'conflict') { assert.equal(status.conflicts[0].mine.amountCny, 130); assert.equal(await cloud.text(), before); assert.equal((await two.sync.resolve({ [key]: side })).phase, 'synced'); near(two.cash(), START + 110); }
  }
});
test('卖超了选云端的、等的时候改了自己那笔卖出，或者又卖了一笔：改过的不丢', async () => {
  const sell = (item, shares, price) => item.trade({ side: 'sell', shares: String(shares), price });
  for (const act of ['none', 'edit', 'edit+new']) {
    let own; let most; const { cloud, wire, two, key, kind } = await clash(async (one, two) => { most = one.view().holdings.find((item) => item.symbol === '600900.SH').shares - 100; await sell(one, most, '20'); own = (await sell(two, most, '21')).recordId; }); assert.equal(kind, 'oversold'); const before = await cloud.text();
    const status = await during(two, wire, () => two.sync.resolve({ [key]: 'theirs' }), async () => { if (act !== 'none') await two.revise('trade', own, { date: DAY, symbol: '600900.SH', side: 'sell', shares: String(most), price: '22', currency: 'CNY', feeCny: '0', bucket: 'core', note: '' }); if (act === 'edit+new') await sell(two, 100, '23'); });
    const kept = two.book().trades.find((item) => item.id === own); if (act === 'none') { assert.equal(status.phase, 'synced'); assert.equal(kept, undefined); continue; }
    assert.equal(status.phase, 'conflict', act); assert.equal(kept.price, 22, act); assert.equal(await cloud.text(), before, act);
  }
});
test('几处一起选：留自己的那处后来改过照样算数，放弃的那处没有变也算数；不认识的选择不套用', async () => {
  const ids = []; const change = (item, id, amountCny) => item.revise('cash', id, { date: DAY, type: 'deposit', amountCny, note: '' });
  const { wire, two } = await clash(async (one, two) => { for (const amount of [100, 200]) ids.push((await one.deposit(amount)).recordId); await check(one); await check(two); for (const id of ids) { await change(one, id, '110'); await change(two, id, '120'); } });
  const [keep, drop] = ids; const choices = { [`cashFlows|${keep}`]: 'mine', [`cashFlows|${drop}`]: 'theirs' }; assert.equal((await two.sync.resolve({ 'cashFlows|别的': 'theirs' })).phase, 'conflict');
  assert.equal((await during(two, wire, () => two.sync.resolve(choices), () => change(two, keep, '130'))).phase, 'synced'); near(two.cash(), START + 130 + 110);
});
test('说是同一笔、等的时候又把自己那笔改成别的：已经不是同一笔，两笔都在', async () => {
  let own; const { wire, two, key, kind } = await clash(async (one, two) => { await one.deposit(777); own = (await two.deposit(777)).recordId; }); assert.equal(kind, 'twin');
  assert.equal((await during(two, wire, () => two.sync.resolve({ [key]: 'theirs' }), () => two.revise('cash', own, { date: DAY, type: 'deposit', amountCny: '888', note: '' }))).phase, 'synced'); near(two.cash(), START + 777 + 888);
});
test('现金选了云端的、等的时候又校准成一样的数：是后来定的，再问一次', async () => {
  const set = (item, amountCny) => item.submit({ kind: 'calibrate', values: { date: DAY, amountCny, note: '' } }); const { wire, two, key, kind } = await clash(async (one, two) => { await set(one, '100'); await set(two, '200'); }); assert.equal(kind, 'cash');
  assert.equal((await during(two, wire, () => two.sync.resolve({ [key]: 'theirs' }), async () => { await two.deposit(50); await set(two, '200'); })).phase, 'conflict'); near(two.cash(), 200);
});
test('卖超牵涉自己的两笔，只改了其中一笔：也再问一次', async () => {
  let own; let half; const sell = (item, price) => item.trade({ side: 'sell', shares: String(half), price }); const { wire, two, key, kind } = await clash(async (one, two) => { half = Math.floor((one.view().holdings.find((item) => item.symbol === '600900.SH').shares - 100) / 200) * 100; await sell(one, '20'); await sell(one, '20.5'); await sell(two, '21'); own = (await sell(two, '22')).recordId; }); assert.equal(kind, 'oversold');
  assert.equal((await during(two, wire, () => two.sync.resolve({ [key]: 'theirs' }), () => two.revise('trade', own, { date: DAY, symbol: '600900.SH', side: 'sell', shares: String(half), price: '23', currency: 'CNY', feeCny: '0', bucket: 'core', note: '' }))).phase, 'conflict'); assert.equal(two.book().trades.find((item) => item.id === own).price, 23);
});
test('现金和卖超都要选，卖超要等现金选完才看得出：各问一次就好；中间改过的那处才重新问', async () => {
  const set = (item, amountCny) => item.submit({ kind: 'calibrate', values: { date: DAY, amountCny, note: '' } }); const all = (status, side) => Object.fromEntries(status.conflicts.map((item) => [item.key, side]));
  const start = () => clash(async (one, two) => { const most = one.view().holdings.find((item) => item.symbol === '600900.SH').shares - 100; await set(one, '100'); await set(two, '200'); for (const [item, price] of [[one, '20'], [two, '21']]) await item.trade({ side: 'sell', shares: String(most), price }); });
  for (const side of ['mine', 'theirs']) { const { one, two, kind } = await start(); assert.equal(kind, 'cash'); const next = await two.sync.resolve(all(two.sync.status, side)); assert.deepEqual([next.phase, next.conflicts.map((item) => item.kind)], ['conflict', ['oversold']]); assert.equal((await two.sync.resolve(all(next, side))).phase, 'synced', side); await check(one); equal(one, two, side); assert.equal(two.view().holdings.find((item) => item.symbol === '600900.SH').shares, 100); }
  // 选到一半云端又变了：先前选过的一处也不沿用，两处都按新的再问
  const far = await start(); const half = await far.two.sync.resolve(all(far.two.sync.status, 'theirs')); const sold = far.one.book().trades.find((item) => item.price === 20 && item.side === 'sell' && item.symbol === '600900.SH'); await far.one.revise('trade', sold.id, { date: DAY, symbol: '600900.SH', side: 'sell', shares: String(sold.shares), price: '19', currency: 'CNY', feeCny: '0', bucket: 'core', note: '' }); await check(far.one);
  const anew = await far.two.sync.resolve(all(half, 'theirs')); assert.deepEqual(anew.conflicts.map((item) => item.kind), ['cash']); const last = await far.two.sync.resolve(all(anew, 'theirs')); assert.deepEqual([last.phase, last.conflicts.map((item) => item.kind)], ['conflict', ['oversold']]); assert.equal(last.conflicts[0].theirs[0].price, 19);
  const { wire, two } = await start(); const next = await two.sync.resolve(all(two.sync.status, 'theirs')); const status = await during(two, wire, () => two.sync.resolve(all(next, 'theirs')), () => set(two, '300')); assert.deepEqual([status.phase, status.conflicts.map((item) => item.kind)], ['conflict', ['cash']]); near(two.cash(), 300); assert.equal((await two.sync.resolve(all(status, 'mine'))).phase, 'synced'); near(two.cash(), 300);
});
