/* 旧副本重连（J1c-02、J1c-03）：已经撤销、删掉或合并时没选的期权了结，不能被没更新的设备带回来；
   第一次收到期权的设备照常跟上。全部是合成账本和假的云，答案手算：十万本金，每张开仓收 1,000，买回付 400，接货付 29,000。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSnapshot, check, equal, mergeBooks, pair, readExchange } from './sync-kit.mjs';
const { problemsOf } = await import('../../src/storage/ledger-check.js');

const HK = '00700.HK'; const DAY = '2026-08-18';
const market = { ok: true, updatedAt: `${DAY}T01:00:00Z`, rates: { CNY: 1, HKD: 1, USD: 7 }, quotes: { [HK]: { symbol: HK, name: '示例港股', currency: 'HKD', market: 'HK', tradedOn: DAY, price: 140, previousClose: 140, dividends: [], dividendPerShareTtm: 0 } } };
const raw = JSON.stringify({ type: 'portfolio-snapshot', version: 5, liabilityCny: 0, positionOpeningDate: '2026-01-01', currentCashCny: 100000, currentCashAsOfDate: '2026-01-01', rates: market.rates, holdings: [], trades: [], cashFlows: [], dividendLedger: [], dailySnapshots: [] });
const put = (more = {}) => ({ kind: 'option', values: { symbol: HK, right: 'put', expiry: '2026-08-25', strike: '145', contracts: '1', multiplier: '200', date: '2026-08-03', price: '5', net: '', fee: '', code: '', note: '', fxRate: '1', ref: '', ...more } });
const step = (kind, option, more = {}, id) => ({ kind, option, ...(id ? { id } : {}), values: { date: DAY, contracts: '1', fee: '0', fxRate: '1', price: '2', ref: 'F-1', ...more } });
const buy = { kind: 'trade', values: { date: DAY, symbol: HK, side: 'buy', shares: '200', price: '145', fxRate: '1', feeCny: '', bucket: 'core', note: '' } };
const eventsOf = (book) => (book.options || []).flatMap((item) => item.events);
const facts = (book) => [book.currentCashCny, eventsOf(book).length, book.trades.reduce((sum, item) => sum + item.shares, 0)];
const rows = (list) => (Array.isArray(list) ? list : []);
const cloudOf = async (cloud) => readExchange(await cloud.text()).snapshot;
const undoLast = async (item, leg) => { const { id } = item.book().revisions.findLast((one) => (leg ? one.leg === leg : one.leg)); assert.ok((await item.ledger.undo(id)).ok); };
/* 两台都有同样的几张开仓 */
async function desks(...lots) {
  const { one, two, cloud } = await pair({ raw }); for (const item of [one, two]) { item.at.market = market; item.at.now = Date.parse(`${DAY}T02:00:00Z`); }
  for (const lot of lots) await one.submit(put(lot)); await check(one); await check(two); equal(one, two); return { one, two, cloud, ids: (one.book().options || []).map((item) => item.id) };
}
const after = (item, other) => { item.at.now = other.at.now + 60000; };
/* 乙传上去了，回执丢了；甲收到以后撤销 */
async function lostThenUndone(kind, more = {}, prepare = async () => {}) {
  const desk = await desks({ contracts: '2' }); const { one, two, ids } = desk; await prepare(two); await two.submit(step(kind, ids[0], more)); two.at.lose = true; await check(two, 'offline');
  after(one, two); await check(one); assert.equal(eventsOf(one.book()).length, 1); await undoLast(one); await check(one); after(two, one); return desk;
}

test('没有任何重复的一次了结：传上去丢了回执，另一台撤销以后，旧设备重连不会把它带回来，反复同步也不变', async () => {
  for (const kind of ['close', 'assign']) {
    const { one, two, cloud } = await lostThenUndone(kind);
    for (const item of [two, one, two, one]) { await check(item); assert.deepEqual(facts(item.book()), [102000, 0, 0], kind); }
    assert.deepEqual(facts(await cloudOf(cloud)), [102000, 0, 0], kind); equal(one, two); assert.deepEqual(problemsOf(two.book()), []);
    // 撤销以后又恢复：两台都回来，只算一次
    await undoLast(one); await check(one); after(two, one); await check(two); equal(one, two); assert.deepEqual(facts(two.book()), kind === 'close' ? [101600, 1, 0] : [73000, 1, 200], `${kind} 恢复`);
  }
});
test('重复的成交单选过一边、再撤销：挂在两次开仓、同一次开仓，或者开仓本身重复，旧设备重连都不复活', async () => {
  for (const kind of ['close', 'assign']) for (const mode of ['two-lots', 'same-lot', 'opening']) for (const loss of [true, false]) {
    const say = [kind, mode, loss].join(); const { one, two, cloud, ids } = await desks(...(mode === 'opening' ? [] : mode === 'same-lot' ? [{ contracts: '2' }] : [{ ref: 'O-1' }, { ref: 'O-2' }]));
    if (mode === 'opening') { await two.submit(put({ ref: 'O-9' })); await two.submit(step(kind, two.book().options[0].id)); } else await two.submit(step(kind, ids.at(-1)));
    two.at.lose = loss; await check(two, loss ? 'offline' : 'synced'); after(one, two);
    await one.submit(mode === 'opening' ? put({ ref: 'O-9', price: '6' }) : step(kind, ids[0])); const status = await one.sync.check();
    // 同一张合约上单号相同、一字不差的，自动算一次（J3-05）
    if (mode === 'same-lot') assert.equal(status.phase, 'synced', say); else assert.equal((await one.sync.resolve(Object.fromEntries(status.conflicts.map((item) => [item.key, 'mine'])))).phase, 'synced', say);
    const gone = new Set([...rows(one.book().recordTombstones?.optionEventIds), ...rows(one.book().recordTombstones?.optionIds)]); assert.ok(gone.size, say);
    const { id } = one.book().revisions.findLast((item) => (mode === 'opening' ? item.family === 'options' : item.leg)); assert.ok((await one.ledger.undo(id)).ok); await check(one);
    const want = mode === 'opening' ? [100000, 0, 0] : [102000, 0, 0]; assert.deepEqual(facts(one.book()), want, say);
    after(two, one); await check(two); await check(one); for (const book of [one.book(), two.book(), await cloudOf(cloud)]) { assert.deepEqual(facts(book), want, say); assert.ok(!book.revisions.some((item) => gone.has(item.leg) || gone.has(item.recordId)), `${say} 没选的那次，历史也不回来`); }
  }
});
test('没有共同的一份、两边换过来，也都认得那次撤销', async () => {
  for (const kind of ['close', 'assign']) {
    const { one, two } = await lostThenUndone(kind); const env = { market, today: new Date(`${DAY}T12:00:00`) };
    for (const [left, right] of [[one, two], [two, one]]) { const { snapshot, conflicts } = mergeBooks(null, left.book(), right.book(), env); assert.ok(snapshot, JSON.stringify(conflicts?.map((item) => item.key))); assert.deepEqual(facts(snapshot), [102000, 0, 0]); }
  }
});
test('旧设备自己记的别的事照样合进来：一笔入金、另一张真的成交单、一笔手记的买入都不丢', async () => {
  const { one, two } = await lostThenUndone('close'); await two.deposit(300); await two.submit(step('close', two.book().options[0].id, { price: '1', ref: 'F-2' })); await two.submit(buy);
  await check(two); await check(one); equal(one, two); assert.deepEqual(facts(two.book()), [102000 + 300 - 200 - 29000, 1, 200]); assert.deepEqual(eventsOf(two.book()).map((item) => item.ref), ['F-2']);
  // 关联的是手记的买入：撤掉的只是关联，买入还在，钱也不退
  const hand = await desks({}); await hand.two.submit(buy); const { id } = hand.two.book().trades[0]; await hand.two.submit(step('assign', hand.ids[0], { trade: id })); hand.two.at.lose = true; await check(hand.two, 'offline');
  after(hand.one, hand.two); await check(hand.one); await undoLast(hand.one, eventsOf(hand.one.book())[0].id); await check(hand.one); after(hand.two, hand.one); await check(hand.two); equal(hand.one, hand.two); assert.deepEqual(facts(hand.two.book()), [72000, 0, 200]);
});
test('撤销以后，旧设备又改过那次了结：说不清听谁的，只问一次；留下或去掉，两台都一致，之后不再问', async () => {
  for (const kind of ['close', 'assign']) for (const side of ['mine', 'theirs']) {
    const { one, two } = await lostThenUndone(kind); const event = eventsOf(two.book())[0]; await two.submit(step(kind, two.book().options[0].id, { fee: '10' }, event.id));
    const { conflicts } = await check(two, 'conflict'); assert.deepEqual(conflicts.map((item) => [item.kind, item.key.split('|')[0], item.legs?.mine]), [['removed', 'leg', event.id]], `${kind} ${side} ${JSON.stringify(conflicts.map((item) => item.key))}`);
    const done = await two.sync.resolve({ [conflicts[0].key]: side }); assert.equal(done.phase, 'synced', JSON.stringify(done.conflicts?.map((item) => item.key)));
    await check(one); await check(two); await check(one); equal(one, two); assert.deepEqual(facts(one.book()), side === 'theirs' ? [102000, 0, 0] : kind === 'close' ? [101590, 1, 0] : [72990, 1, 200], `${kind} ${side}`); assert.deepEqual(problemsOf(one.book()), []);
  }
});
test('没选的那次关联的是手记买入：买入跟着一起去掉，旧设备重连不带回来', async () => {
  const { one, two, ids } = await desks({ ref: 'O-1' }, { ref: 'O-2' }); await two.submit(buy); await two.submit(step('assign', ids[1], { trade: two.book().trades[0].id })); two.at.lose = true; await check(two, 'offline'); after(one, two); await one.submit(step('assign', ids[0]));
  const { conflicts } = await check(one, 'conflict'); assert.equal((await one.sync.resolve(Object.fromEntries(conflicts.map((item) => [item.key, 'mine'])))).phase, 'synced'); assert.deepEqual(facts(one.book()), [73000, 1, 200]);
  after(two, one); await check(two); await check(one); equal(one, two); assert.deepEqual(facts(two.book()), [73000, 1, 200]);
});
test('撤销以后用户自己从副本恢复、选了用这份：恢复回来的留着，另一台正好记了别的也不会又把它丢掉', async () => {
  const { one, two, ids } = await desks({ contracts: '2' }); await two.submit(step('close', ids[0])); await check(two); after(one, two); await check(one); const kept = two.ledger.head; await undoLast(one); await check(one); after(two, one); await check(two); assert.deepEqual(facts(two.book()), [102000, 0, 0]);
  assert.ok((await two.ledger.swapBack(kept)).ok); const { version } = await check(two, 'books'); assert.ok(version); const chosen = await two.sync.choose('mine', two.book()); assert.equal(chosen.phase, 'synced', JSON.stringify(chosen.phase));
  await one.deposit(300); await check(one); await check(two); equal(one, two); assert.deepEqual(facts(one.book()), [101900, 1, 0]); assert.deepEqual(problemsOf(one.book()), []);
});
test('没选的那次后来又改过、留下的那次还在：照旧问留哪一次，不悄悄扔掉，也不收付两次', async () => {
  for (const side of ['mine', 'theirs']) {
    const { one, two, ids } = await desks({ ref: 'O-1' }, { ref: 'O-2' }); await two.submit(step('close', ids[1])); two.at.lose = true; await check(two, 'offline'); after(one, two); await one.submit(step('close', ids[0]));
    const { conflicts } = await check(one, 'conflict'); await one.sync.resolve({ [conflicts[0].key]: 'mine' }); after(two, one); await two.submit(step('close', ids[1], { price: '3' }, eventsOf(two.book())[0].id));
    const again = await check(two, 'conflict'); assert.deepEqual(again.conflicts.map((item) => [item.kind, item.single]), [['twin', true]]); assert.equal((await two.sync.resolve({ [again.conflicts[0].key]: side })).phase, 'synced');
    await check(one); await check(two); equal(one, two); assert.deepEqual(facts(one.book()), side === 'mine' ? [101400, 1, 0] : [101600, 1, 0], side);
    const alive = eventsOf(one.book())[0].id; assert.ok(!rows(one.book().recordTombstones?.optionEventIds).includes(alive), '留下的不能同时带着没选的标记');
  }
});

test('这台什么都没改，云端第一次来了期权，或者来过又撤销：直接跟上，写入版本取高的，本机停在哪里不变', async () => {
  for (const mode of ['plain', 'option', 'undone', 'both']) {
    const { one, two, cloud } = await pair({ raw }); for (const item of [one, two]) item.at.market = market; const before = two.book().ledgerInfo;
    if (mode === 'plain') await one.deposit(1000); else { const { id } = await one.submit(put()); if (mode === 'undone') assert.ok((await one.ledger.undo(id)).ok); } if (mode === 'both') await two.deposit(250);
    await check(one); await check(two); const now = two.book(); assert.deepEqual([now.currentCashCny, (now.options || []).length, now.ledgerInfo.minWriterVersion], { plain: [101000, 0, before.minWriterVersion], option: [101000, 1, 7], undone: [100000, 0, 7], both: [101250, 1, 7] }[mode], mode);
    assert.equal((await cloudOf(cloud)).ledgerInfo.minWriterVersion, now.ledgerInfo.minWriterVersion);
  }
});
test('提前返回的那条路：只取高的写入版本，不降；另一边是旧记法时，本机用过期权的仍旧拦着旧程序', () => {
  const info = (minWriterVersion, more = {}) => { const book = blankSnapshot('lg_same'); return { ...book, ...more, ledgerInfo: { ...book.ledgerInfo, minWriterVersion } }; }; const env = { market, today: new Date(`${DAY}T12:00:00`) };
  for (const [own, other, want] of [[6, 7, 7], [7, 6, 7], [6, 6, 6]]) { const base = info(own); const { snapshot } = mergeBooks(base, info(own, { activePage: 'records' }), info(other), env); assert.equal(snapshot.ledgerInfo.minWriterVersion, want, `${own}/${other}`); assert.equal(snapshot.activePage, 'records'); }
});

/* ── J3-05：早就同步过的合约，两台各记了同一张成交单 S，又各有一笔别的。S 只算一次，A、B 都留 ──
   普通合约三张收 3,000；展期三张再净收 1,195，接货价 140。平仓付 200，接货付 29,000 或 28,000 */
const rolling = (option, contracts) => ({ kind: 'roll', option, values: { date: DAY, contracts, price: '2', fee: '3', ref: 'C-1', expiry: '2026-09-25', strike: '140', newPrice: '4', newFee: '2', newRef: 'N-1', fxRate: '1' } });
async function held(rolled, contracts = '3') { const set = await desks({ contracts, ref: 'O-1' }); let [id] = set.ids; if (rolled) { await set.one.submit(rolling(id, contracts)); await check(set.one); await check(set.two); id = set.one.book().options.find((item) => item.rolledFrom).id; } return { ...set, id, start: set.one.cash(), settled: rolled ? 1 : 0, assigned: rolled ? 28000 : 29000 }; }
const act = async (item, set, kind, ref, more = {}) => { item.at.now += 60000; await item.submit(step(kind, set.id, { ref, price: '1', ...more })); };
const answerAll = async (item, side) => { const asked = []; let done = await item.sync.check(); for (let turn = 0; turn < 4 && done.phase === 'conflict'; turn += 1) { asked.push(...done.conflicts); done = await item.sync.resolve(Object.fromEntries(done.conflicts.map(({ key }) => [key, side]))); } assert.equal(done.phase, 'synced', JSON.stringify(done.stuck || '')); return asked; };
async function same(set, want, say) {
  set.one.at.now = set.two.at.now = Math.max(set.one.at.now, set.two.at.now) + 60000; for (const item of [set.one, set.two, set.one]) await check(item); equal(set.one, set.two, say);
  for (const book of [set.one.book(), set.two.book(), await cloudOf(set.cloud)]) { assert.deepEqual(facts(book), want, say); assert.deepEqual(problemsOf(book), [], say); }
}
test('J3-05 同步过的合约，S 重复、A 和 B 各是一笔：S 只算一次，别的都留，不用选；张数够不够、谁先传、丢不丢回执都一样', async () => {
  for (const rolled of [false, true]) for (const contracts of ['3', '4']) for (const kind of ['close', 'assign']) for (const flip of [false, true]) for (const lose of [false, true]) {
    const say = JSON.stringify([rolled, contracts, kind, flip, lose]); const set = await held(rolled, contracts); const { one, two } = set;
    await act(one, set, 'close', 'S'); await act(two, set, 'close', 'S'); await act(one, set, 'close', 'A'); await act(two, set, kind, 'B');
    const [first, last] = flip ? [two, one] : [one, two]; first.at.lose = lose; await check(first, lose ? 'offline' : 'synced'); assert.equal((await answerAll(last, 'mine')).length, 0, say);
    await same(set, [set.start - 400 - (kind === 'close' ? 200 : set.assigned), 3 + set.settled, kind === 'close' ? 0 : 200], say); assert.deepEqual(one.book().options.find((item) => item.id === set.id).events.map((item) => item.ref).sort(), ['A', 'B', 'S'], say);
  }
});
test('J3-05 S 填得不一样：只问 S 留哪边，A 和 B 都在；一边记成平仓、一边记成接货也一样，股票跟着留下的那次', async () => {
  for (const rolled of [false, true]) for (const kind of ['close', 'assign']) for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    const say = JSON.stringify([rolled, kind, side, lose]); const set = await held(rolled); const { one, two } = set;
    await act(one, set, 'close', 'S'); await act(two, set, kind, 'S', { price: '1.5' }); await act(one, set, 'assign', 'A'); await act(two, set, 'close', 'B');
    one.at.lose = lose; await check(one, lose ? 'offline' : 'synced'); const asked = await answerAll(two, side); assert.deepEqual(asked.map((item) => [item.kind, item.single, item.id]), [['twin', true, set.id]], say);
    const paid = side === 'theirs' ? 200 : kind === 'close' ? 300 : set.assigned; await same(set, [set.start - paid - set.assigned - 200, 3 + set.settled, side === 'mine' && kind === 'assign' ? 400 : 200], say);
  }
});
test('J3-05 撤掉 S 或另一笔，别的不动；恢复后回来，没选的那份不会被带回来', async () => {
  for (const kind of ['close', 'assign']) for (const ref of ['S', 'B']) for (const by of ['one', 'two']) {
    const say = [kind, ref, by].join(); const set = await held(false); const { one, two } = set; await act(one, set, kind, 'S'); await act(two, set, kind, 'S'); await act(one, set, 'close', 'A'); await act(two, set, kind, 'B'); await check(one); await answerAll(two, 'mine');
    const paid = kind === 'close' ? 200 : 29000; const shares = kind === 'close' ? 0 : 200; const want = [set.start - 200 - 2 * paid, 3, 2 * shares]; await same(set, want, say);
    const item = set[by]; const leg = eventsOf(item.book()).find((event) => event.ref === ref).id; await item.submit({ kind: 'remove', family: 'options', id: set.id, leg }); await same(set, [want[0] + paid, 2, shares], `${say} 去掉`); await undoLast(item, leg); await same(set, want, `${say} 恢复`);
  }
});
test('J3-05 漏了单号：张数只够一次的不问；够两次的问一次，答两笔就都留；另一台丢了回执也不再问', async () => {
  for (const contracts of ['3', '4']) for (const refs of [['S', ''], ['', 'S'], ['', '']]) for (const side of contracts === '3' ? ['mine'] : ['mine', 'theirs', 'both']) for (const lose of [false, true]) {
    const say = JSON.stringify([contracts, refs, side, lose]); const set = await held(false, contracts); const { one, two } = set;
    await act(one, set, 'close', refs[0]); await act(two, set, 'close', refs[1]); await act(one, set, 'close', 'A'); await act(two, set, 'close', 'B'); one.at.lose = lose; await check(one, lose ? 'offline' : 'synced');
    assert.equal((await answerAll(two, side)).length, contracts === '3' ? 0 : 1, say); const count = side === 'both' ? 4 : 3; await same(set, [set.start - 200 * count, count, 0], say);
  }
});
test('J3-05 没有上次共同的那份，也照历史逐笔认；历史查不到的不猜，由用户选', async () => {
  const set = await held(false); const { one, two } = set; await act(one, set, 'close', 'S'); await act(two, set, 'close', 'S'); await act(one, set, 'close', 'A'); await act(two, set, 'assign', 'B'); const env = { market, today: new Date(two.at.now) };
  for (const [left, right] of [[one, two], [two, one]]) assert.deepEqual(facts(mergeBooks(null, left.book(), right.book(), env).snapshot), [set.start - 400 - 29000, 3, 200]);
  const bare = structuredClone(two.book()); bare.revisions = []; assert.ok(mergeBooks(null, one.book(), bare, env).conflicts?.length);
});
test('J3-05 校准过现金的，S 不再收付一次，B 照常算', async () => {
  const set = await held(false); const { one, two } = set; await act(one, set, 'close', 'S'); await act(two, set, 'close', 'S'); one.at.now += 60000; await one.submit({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }); two.at.now = one.at.now; await act(two, set, 'close', 'B');
  await check(one); assert.equal((await answerAll(two, 'mine')).length, 0); await same(set, [49800, 2, 0]);
});
test('J3-05 没选的那份后来又改过，不悄悄扔掉，问一次', async () => {
  for (const side of ['mine', 'theirs']) {
    const set = await held(false); const { one, two } = set; await act(two, set, 'close', 'S'); two.at.lose = true; await check(two, 'offline'); after(one, two); await act(one, set, 'close', 'S', { price: '1.5' }); await act(one, set, 'close', 'A'); await answerAll(one, 'mine');
    after(two, one); await two.submit(step('close', set.id, { ref: 'S', price: '3' }, eventsOf(two.book())[0].id)); const asked = await answerAll(two, side); assert.deepEqual(asked.map((item) => [item.kind, item.single]), [['twin', true]], side); await same(set, [set.start - 200 - (side === 'mine' ? 600 : 300), 2, 0], side);
  }
});
test('J3-05 两次展期都没有单号、买回一样、新合约不同：不凭买回合掉', async () => {
  for (const side of ['mine', 'theirs']) { const { one, two, ids } = await desks({ contracts: '2' }); const go = (strike) => { const intent = rolling(ids[0], '1'); return { ...intent, values: { ...intent.values, ref: '', newRef: '', strike } }; }; await one.submit(go('140')); await two.submit(go('139')); await check(one); await answerAll(two, side); await check(one); equal(one, two); for (const item of one.book().options.filter((next) => next.rolledFrom)) assert.ok(eventsOf(one.book()).some((event) => event.id === item.rolledFrom.leg)); assert.equal(one.book().options.length - 1, eventsOf(one.book()).length); }
});
test('J3-05 选择卡只列 S 的两种记法，写明别的成交都留着；遮住时不露金额', async () => {
  const { PAGES } = await import('../../src/pages/index.js'); const { createFormat } = await import('../../src/ui/format.js'); const set = await held(false); const { one, two } = set; await act(one, set, 'close', 'S'); await act(two, set, 'close', 'S', { price: '1.5' }); await act(one, set, 'close', 'A'); await act(two, set, 'close', 'B'); await check(one); const status = await check(two, 'conflict');
  const page = (hidden) => String(PAGES.sync({ view: two.view(), f: createFormat(hidden), nameOf: () => '示例港股', ui: {}, params: {}, ledger: two.ledger, sync: { status } })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(page(false), /只算一次。选一个留下，别的成交都留着。/); assert.match(page(false), /200/); assert.match(page(false), /300/); assert.doesNotMatch(page(false), /两次开仓都还在/); assert.doesNotMatch(page(true), /¥\s?[−-]?\d|1\.5/);
});
test('J3-05 S 早就同步过，两台后来各改各的，又各记一笔：只问 S 用哪边，A 和 B 都在，共同的历史不动', async () => {
  for (const rolled of [false, true]) for (const kind of ['close', 'assign']) for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    const say = JSON.stringify([rolled, kind, side, lose]); const set = await held(rolled); const { one, two } = set; await act(one, set, kind, 'S'); await check(one); await check(two); const leg = eventsOf(one.book()).find((event) => event.ref === 'S').id; const past = one.book().revisions.find((item) => item.leg === leg);
    const amend = async (item, more) => { item.at.now += 60000; await item.submit(step(kind, set.id, { ref: 'S', price: '1', ...more }, leg)); }; await amend(one, { fee: '7' }); await amend(two, { fee: '9' }); await act(one, set, 'close', 'A'); await act(two, set, 'close', 'B');
    one.at.lose = lose; await check(one, lose ? 'offline' : 'synced'); const asked = await answerAll(two, side); assert.deepEqual(asked.map((item) => [item.kind, item.single, item.legs]), [['twin', true, { mine: leg, theirs: leg }]], say);
    await same(set, [set.start - (kind === 'close' ? 200 : set.assigned) - (side === 'mine' ? 9 : 7) - 400, 3 + set.settled, kind === 'close' ? 0 : 200], say); assert.deepEqual(two.book().revisions.find((item) => item.id === past.id), past, say);
  }
});
test('J3-05 已经弃用的那份编号，旧副本里后来又改过：问一次，不悄悄扔掉；没改过的不问', async () => {
  const set = await held(false); const { one, two } = set; await act(one, set, 'close', 'S'); await act(two, set, 'close', 'S', { price: '1.5' }); await act(two, set, 'close', 'B'); await check(one); const stale = structuredClone(two.book()); await answerAll(two, 'theirs');
  const cloud = two.book(); const leg = stale.options[0].events.find((event) => event.ref === 'S').id; assert.ok(cloud.recordTombstones.optionEventIds.includes(leg)); const env = { market, today: new Date(two.at.now) };
  assert.deepEqual(facts(mergeBooks(null, stale, cloud, env).snapshot), [set.start - 400, 2, 0]);
  const { plan } = await import('../../src/commands/plan.js'); const late = plan(stale, step('close', set.id, { ref: 'S', price: '3' }, leg), { ...env, now: two.at.now + 60000, op: 'late' }); assert.ok(late.ok);
  const asked = mergeBooks(null, late.snapshot, cloud, env); assert.deepEqual(asked.conflicts?.map((item) => [item.kind, item.single, item.legs.mine]), [['twin', true, leg]]);
  for (const [side, paid] of [['mine', 600], ['theirs', 200]]) { const done = mergeBooks(null, late.snapshot, cloud, { ...env, choices: { [asked.conflicts[0].key]: side } }).snapshot; assert.deepEqual(facts(done), [set.start - paid - 200, 2, 0], side); assert.deepEqual(problemsOf(done), [], side); }
});
test('J3-05 同一次接货两台各改了日期：只问一次，带出的那笔买入跟着留下的那次', async () => {
  for (const side of ['mine', 'theirs']) {
    const set = await held(false); const { one, two } = set; await act(one, set, 'assign', 'S'); await check(one); await check(two); const leg = eventsOf(one.book())[0].id; const move = async (item, date) => { item.at.now += 60000; await item.submit(step('assign', set.id, { ref: 'S', date }, leg)); }; await move(one, '2026-08-17'); await move(two, '2026-08-14'); await act(one, set, 'close', 'A'); await act(two, set, 'close', 'B');
    await check(one); assert.equal((await answerAll(two, side)).length, 1, side); await same(set, [set.start - 29000 - 400, 3, 200], side); const date = side === 'mine' ? '2026-08-14' : '2026-08-17'; const book = one.book(); assert.deepEqual([book.trades[0].date, book.options[0].events.find((event) => event.id === leg).date], [date, date], side);
  }
});

/* ── J3-06：同一张合约上只有一处说法不同，只问那一处；两台另记的 A、B 不管选哪边都留 ──
   四张收 4,000。平仓付 200，接货付 29,000 */
const loose = (option, more = {}) => { const intent = rolling(option, '1'); return { ...intent, values: { ...intent.values, ref: '', newRef: '', ...more } }; };
const apartly = async (set, kind) => { set.two.at.now = Math.max(set.one.at.now, set.two.at.now); await act(set.one, set, 'close', 'A'); set.two.at.now = set.one.at.now; await act(set.two, set, kind, 'B'); };
const reopen = async (item, set, more) => { item.at.now += 60000; const { id } = set; await item.submit({ ...put({ contracts: '4', ref: 'O-1', ...more }), id }); };
const PAID = { close: 200, assign: 29000 };
const refsOf = (set) => eventsOf(set.two.book()).map((item) => item.ref).filter(Boolean).sort().join();
test('J3-06 两台各改了开仓：只问开仓那几项，A 和 B 都在；行权价、每张股数用了另一边的，接货的股票和现金跟着改', async () => {
  const cases = [[{ fee: '3' }, { fee: '4' }], [{ strike: '150' }, { strike: '160' }], [{ multiplier: '100' }, { multiplier: '50' }], [{ contracts: '5' }, { contracts: '6' }], [{ note: '甲' }, { note: '乙' }], [{ strike: '150' }, { fee: '4' }]];
  for (const [left, right] of cases) for (const kind of ['close', 'assign']) for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    const say = JSON.stringify([left, right, kind, side, lose]); const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, left); await reopen(two, set, right); await apartly(set, kind);
    one.at.lose = lose; await check(one, lose ? 'offline' : 'synced'); const asked = await answerAll(two, side); assert.deepEqual(asked.map((item) => [item.key, item.terms]), [[`open|options|${set.id}`, true]], say);
    const { contracts = 4, multiplier = 200, strike = 145, fee = 0 } = side === 'mine' ? right : left; await same(set, [100000 + 5 * contracts * multiplier - fee - multiplier - (kind === 'close' ? 1 : strike) * multiplier, 2, kind === 'close' ? 0 : Number(multiplier)], say); assert.equal(refsOf(set), 'A,B', say);
  }
});
test('J3-06 开仓选定以后又改回原样，丢了回执的旧设备重连不带回没选的；那台后来又改过的才再问', async () => {
  const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, { fee: '3' }); await reopen(two, set, { fee: '4' }); await apartly(set, 'assign'); one.at.lose = true; await check(one, 'offline'); await answerAll(two, 'mine'); await reopen(two, set, {}); await check(two);
  assert.equal((await answerAll(one, 'mine')).length, 0); await same(set, [104000 - 200 - 29000, 2, 200]);
  for (const side of ['mine', 'theirs']) {
    const next = await held(false, '4'); await reopen(next.one, next, { fee: '3' }); await reopen(next.two, next, { fee: '4' }); await apartly(next, 'close'); next.one.at.lose = true; await check(next.one, 'offline'); await answerAll(next.two, 'mine'); after(next.one, next.two); await reopen(next.one, next, { fee: '5' });
    assert.equal((await answerAll(next.one, side)).length, 1, side); await same(next, [104000 - (side === 'mine' ? 5 : 4) - 400, 2, 0], side);
  }
});
test('J3-06 一台删掉 S，另一台更正 S：只问 S，选删只去掉 S，选留只留更正后的；旧设备重连不复活，也不再删掉', async () => {
  for (const kind of ['close', 'assign']) for (const own of ['close', 'assign']) for (const flip of [false, true]) for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    const say = JSON.stringify([kind, own, flip, side, lose]); const set = await held(false, '4'); const { one, two } = set; await act(one, set, own, 'S'); await check(one); await check(two); const leg = eventsOf(one.book())[0].id;
    await one.submit({ kind: 'remove', family: 'options', id: set.id, leg }); two.at.now += 60000; await two.submit(step(own, set.id, { ref: 'S', price: '1', fee: '100' }, leg)); await apartly(set, kind);
    const [first, last] = flip ? [two, one] : [one, two]; first.at.lose = lose; await check(first, lose ? 'offline' : 'synced'); const asked = await answerAll(last, side); assert.deepEqual(asked.map((item) => [item.kind, item.key]), [['removed', `leg|${set.id}|${leg}`]], say);
    const stays = (side === 'mine') === (last === two); const want = [103800 - PAID[kind] - (stays ? PAID[own] + 100 : 0), stays ? 3 : 2, (kind === 'assign' ? 200 : 0) + (stays && own === 'assign' ? 200 : 0)]; await same(set, want, say); assert.equal(refsOf(set), stays ? 'A,B,S' : 'A,B', say);
    // 去掉 B 再恢复，别的不动
    if (lose || flip) continue;
    const other = eventsOf(two.book()).find((item) => item.ref === 'B').id; await two.submit({ kind: 'remove', family: 'options', id: set.id, leg: other }); await same(set, [want[0] + PAID[kind], want[1] - 1, want[2] - (kind === 'assign' ? 200 : 0)], say); await undoLast(two, other); await same(set, want, say);
  }
});
test('J3-06 一台把 S 删掉重记，另一台更正原来的 S：还是同一张成交单，问一次，只算一次', async () => {
  for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    const set = await held(false, '4'); const { one, two } = set; await act(one, set, 'close', 'S'); await check(one); await check(two); const leg = eventsOf(one.book())[0].id; await one.submit({ kind: 'remove', family: 'options', id: set.id, leg }); await act(one, set, 'close', 'S', { price: '2' }); two.at.now += 60000; await two.submit(step('close', set.id, { ref: 'S', price: '3' }, leg)); await apartly(set, 'assign');
    one.at.lose = lose; await check(one, lose ? 'offline' : 'synced'); assert.deepEqual((await answerAll(two, side)).map((item) => [item.kind, item.single]), [['twin', true]]); await same(set, [104000 - (side === 'mine' ? 600 : 400) - 29200, 3, 200], side); assert.equal(refsOf(set), 'A,B,S');
  }
});
test('J3-06 一台撤销整次展期，另一台更正那次买回：一起留或一起去，不剩半次；A 和 B 都在', async () => {
  for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    const set = await held(false, '4'); const { one, two } = set; await one.submit(loose(set.id, { ref: 'C-9', newRef: 'N-9' })); await check(one); await check(two); const leg = eventsOf(one.book())[0].id; await undoLast(one, leg); two.at.now += 60000; await two.submit(step('close', set.id, { ref: 'C-9', price: '2', fee: '13' }, leg)); await apartly(set, 'assign');
    one.at.lose = lose; await check(one, lose ? 'offline' : 'synced'); assert.equal((await answerAll(two, side)).length, 1); const stays = side === 'mine'; await same(set, [104000 - 29200 + (stays ? 385 : 0), stays ? 3 : 2, 200], side); assert.equal(two.book().options.length, stays ? 2 : 1, side);
  }
});
test('J3-06 展期没有单号、新合约不同：能答一次用哪边的，也能答两次；张数只够一次的不给两次；A 和 B 都在', async () => {
  for (const contracts of ['3', '4']) for (const kind of ['close', 'assign']) for (const side of contracts === '3' ? ['mine', 'theirs'] : ['mine', 'theirs', 'both']) for (const lose of [false, true]) {
    const say = JSON.stringify([contracts, kind, side, lose]); const set = await held(false, contracts); const { one, two } = set; await one.submit(loose(set.id)); await two.submit(loose(set.id, { strike: '139', newPrice: '5' })); await apartly(set, kind);
    one.at.lose = lose; await check(one, lose ? 'offline' : 'synced'); const asked = await answerAll(two, side); assert.deepEqual(asked.map((item) => [item.kind, Boolean(item.split)]), [contracts === '3' ? ['record', false] : ['twin', true]], say);
    const net = { mine: 595, theirs: 395, both: 990 }[side]; const count = side === 'both' ? 2 : 1; await same(set, [100000 + 1000 * contracts + net - 200 - PAID[kind], 2 + count, kind === 'assign' ? 200 : 0], say);
    const next = two.book().options.filter((item) => item.rolledFrom); assert.deepEqual(next.map((item) => item.strike).sort(), { mine: [139], theirs: [140], both: [139, 140] }[side], say); assert.ok(next.every((item) => eventsOf(two.book()).some((event) => event.id === item.rolledFrom.leg)), say);
  }
});
test('J3-06 展期没有单号、内容一字不差、张数够两次：问是一次还是两次；新合约各有单号的是两次，不问', async () => {
  for (const [refs, side, count, turns] of [[['', ''], 'theirs', 1, 1], [['', ''], 'both', 2, 1], [['N-1', 'N-2'], 'mine', 2, 0]]) for (const lose of [false, true]) {
    const say = JSON.stringify([refs, side, lose]); const set = await held(false, '4'); const { one, two } = set; await one.submit(loose(set.id, { newRef: refs[0] })); await two.submit(loose(set.id, { newRef: refs[1] })); await apartly(set, 'close'); one.at.lose = lose; await check(one, lose ? 'offline' : 'synced');
    assert.equal((await answerAll(two, side)).length, turns, say); await same(set, [104000 + 395 * count - 400, 2 + count, 0], say); assert.equal(two.book().options.length, 1 + count, say);
  }
});
test('J3-06 没有上次共同的那份：开仓、删改、展期三种都照历史只问那一处；历史查不到的不猜', async () => {
  const env = () => ({ market, today: new Date(`${DAY}T12:00:00`) }); const settle = (left, right, side) => { const choices = {}; for (let turn = 0; turn < 5; turn += 1) { const done = mergeBooks(null, left, right, { ...env(), choices }); if (!done.conflicts) { assert.deepEqual(problemsOf(done.snapshot), []); return [done.snapshot, Object.keys(choices).length]; } done.conflicts.forEach(({ key }) => { choices[key] = side; }); } return assert.fail('一直在问'); };
  for (const side of ['mine', 'theirs']) {
    const set = await held(false, '4'); const { one, two } = set; await act(one, set, 'close', 'S'); await check(one); await check(two); const leg = eventsOf(one.book())[0].id; await reopen(one, set, { fee: '3' }); await reopen(two, set, { fee: '4' });
    await one.submit({ kind: 'remove', family: 'options', id: set.id, leg }); await two.submit(step('close', set.id, { ref: 'S', price: '3' }, leg)); await one.submit(loose(set.id)); await two.submit(loose(set.id, { strike: '139' })); await apartly(set, 'close');
    const [book, turns] = settle(two.book(), one.book(), side); const mine = side === 'mine'; assert.deepEqual(facts(book), [104000 - (mine ? 4 : 3) - (mine ? 600 : 0) + 395 - 400, mine ? 4 : 3, 0], side); assert.equal(turns, 3);
  }
  const bare = await held(false, '4'); await reopen(bare.one, bare, { fee: '3' }); await reopen(bare.two, bare, { fee: '4' }); const plain = structuredClone(bare.two.book()); plain.revisions = []; const own = structuredClone(bare.one.book()); own.revisions = []; assert.deepEqual(mergeBooks(null, own, plain, env()).conflicts.map(({ key }) => key), [`options|${bare.id}`]);
});
test('J3-06 校准过现金：校准以前记的不再收付，后来的 A 和 B 照常算；展期答两次也不多扣', async () => {
  for (const [name, side] of [['open', 'mine'], ['open', 'theirs'], ['roll', 'mine'], ['roll', 'theirs'], ['roll', 'both']]) {
    const set = await held(false, '4'); const { one, two } = set; if (name === 'open') { await reopen(two, set, { fee: '4' }); await reopen(one, set, { fee: '3' }); } else { await two.submit(loose(set.id, { strike: '139' })); await one.submit(loose(set.id)); }
    one.at.now = Math.max(one.at.now, two.at.now) + 60000; await one.submit({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }); await apartly(set, 'close'); await check(one); assert.equal((await answerAll(two, side)).length, 1); one.at.now = two.at.now += 60000; await check(one); equal(one, two); assert.equal(two.cash(), 49600, `${name} ${side}`);
  }
});
test('J3-06 接货关联着手记的买入、两边行权价又不同：买入对不上另一个行权价，仍整张问，不自动改手记的那笔', async () => {
  const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, { strike: '150' }); await reopen(two, set, { strike: '160' }); await two.submit({ ...buy, values: { ...buy.values, price: '160' } }); const { id } = two.book().trades[0]; await two.submit(step('assign', set.id, { ref: 'B', trade: id })); await check(one);
  const { conflicts } = await check(two, 'conflict'); assert.deepEqual(conflicts.map(({ key }) => key), [`options|${set.id}`]); await answerAll(two, 'mine'); assert.equal(two.book().trades.find((item) => item.id === id).price, 160); assert.deepEqual(problemsOf(two.book()), []);
});
test('J3-06 选择卡只写有分歧的那一处，说明别的成交都留着；展期给三个选项；遮住时不露金额', async () => {
  const { PAGES } = await import('../../src/pages/index.js'); const { createFormat } = await import('../../src/ui/format.js'); const page = (item, status, hidden, ui = {}) => String(PAGES.sync({ view: item.view(), f: createFormat(hidden), nameOf: () => '示例港股', ui, params: {}, ledger: item.ledger, sync: { status } }));
  const plain = (value) => value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); const cards = (value) => value.match(/class="version"/g).length;
  const open = await held(false, '4'); await reopen(open.one, open, { fee: '3' }); await reopen(open.two, open, { fee: '4' }); await apartly(open, 'assign'); await check(open.one); let status = await check(open.two, 'conflict'); let shown = plain(page(open.two, status, false));
  assert.match(shown, /开仓填得不一样，选一个留下，各次了结都留着。/); assert.match(shown, /费用 4\.00/); assert.match(shown, /费用 3\.00/); assert.doesNotMatch(shown, /了结 \d 次|29,000|接货/); assert.doesNotMatch(plain(page(open.two, status, true)), /¥\s?[−+-]?\d|4\.00|3\.00/);
  const roll = await held(false, '4'); await roll.one.submit(loose(roll.id)); await roll.two.submit(loose(roll.id, { strike: '139' })); await check(roll.one); status = await check(roll.two, 'conflict'); shown = plain(page(roll.two, status, false));
  assert.equal(cards(page(roll.two, status, false)), 3); assert.match(shown, /是同一次，用这台设备的/); assert.match(shown, /是同一次，用云端的/); assert.match(shown, /是两次，都留着/); assert.match(shown, /139\.00/); assert.match(shown, /140\.00/);
  const gone = await held(false, '4'); await act(gone.one, gone, 'close', 'S'); await check(gone.one); await check(gone.two); const leg = eventsOf(gone.one.book())[0].id; await gone.one.submit({ kind: 'remove', family: 'options', id: gone.id, leg }); await gone.two.submit(step('close', gone.id, { ref: 'S', price: '3' }, leg)); await check(gone.one); status = await check(gone.two, 'conflict'); assert.match(plain(page(gone.two, status, false)), /这一次一边删了，另一边改过。别的成交都留着。/);
});
test('J3-06 只有一台改过开仓、或两台改的不是同一项：不问，各取各的，A 和 B 都在', async () => {
  for (const [left, right, fee, note] of [[{ fee: '3' }, null, 3, ''], [{ fee: '3' }, { note: '乙' }, 3, '乙']]) { const set = await held(false, '4'); await reopen(set.one, set, left); if (right) await reopen(set.two, set, right); await apartly(set, 'assign'); await check(set.one); assert.equal((await answerAll(set.two, 'mine')).length, 0); await same(set, [104000 - fee - 29200, 2, 200]); assert.equal(set.two.book().options[0].note, note); }
});
test('J3-06 新合约刚传上去就丢了回执，另一台改了费用、两台又各记一笔：不问，用改过的，A 和 B 都在', async () => {
  const { one, two, cloud } = await desks(); await one.submit(put({ contracts: '4' })); one.at.lose = true; await check(one, 'offline'); await check(two); const set = { one, two, cloud, id: two.book().options[0].id }; after(two, one); await two.submit({ ...put({ contracts: '4', fee: '3' }), id: set.id }); await apartly(set, 'assign'); await check(two);
  assert.equal((await answerAll(one, 'mine')).length, 0); await same(set, [104000 - 3 - 29200, 2, 200]);
});
test('J3-06 行权价不同、两台都接过货，丢了回执的那台重连：股票和现金都照选定的行权价，不再问', async () => {
  for (const flip of [false, true]) for (const side of ['mine', 'theirs']) { const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, { strike: '150' }); await reopen(two, set, { strike: '160' }); await act(one, set, 'assign', 'A'); await act(two, set, 'assign', 'B'); const [first, last] = flip ? [two, one] : [one, two]; first.at.lose = true; await check(first, 'offline'); await answerAll(last, side); assert.equal((await answerAll(first, 'mine')).length, 0); const strike = (side === 'mine') === (last === two) ? 160 : 150; await same(set, [104000 - 2 * strike * 200, 2, 400], `${flip} ${side}`); assert.ok(two.book().trades.every((item) => item.price === strike)); }
});
test('J3-06 一台删掉接货，另一台改了那次接货的日期：只问一次，带出的买入跟着一起留或一起去；没有上次共同的那份也一样', async () => {
  for (const side of ['mine', 'theirs']) for (const bare of [false, true]) {
    const set = await held(false, '4'); const { one, two } = set; await act(one, set, 'assign', 'S'); await check(one); await check(two); const leg = eventsOf(one.book())[0].id; await one.submit({ kind: 'remove', family: 'options', id: set.id, leg }); two.at.now += 60000; await two.submit(step('assign', set.id, { ref: 'S', date: '2026-08-17' }, leg)); await apartly(set, 'close'); const want = [104000 - 400 - (side === 'mine' ? 29000 : 0), side === 'mine' ? 3 : 2, side === 'mine' ? 200 : 0];
    if (bare) { const env = { market, today: new Date(two.at.now) }; const asked = mergeBooks(null, two.book(), one.book(), env).conflicts; assert.equal(asked.length, 1, side); const { snapshot } = mergeBooks(null, two.book(), one.book(), { ...env, choices: { [asked[0].key]: side } }); assert.deepEqual(facts(snapshot), want, side); assert.deepEqual(problemsOf(snapshot), []); continue; }
    await check(one); assert.equal((await answerAll(two, side)).length, 1, side); await same(set, want, side);
  }
});

/* ── 只有一台更正了行权价或每张股数，另一台照旧条款记了交收（J3-07）── */
const FIX = { multiplier: [{ multiplier: '100' }, 145, 100], wider: [{ multiplier: '400' }, 145, 400], strike: [{ strike: '150' }, 150, 200], both: [{ strike: '150', multiplier: '100' }, 150, 100] };
const fixed = async (fix, prepare) => { const set = await held(false, '4'); await prepare?.(set); await reopen(set.one, set, FIX[fix][0]); set.two.at.now = Math.max(set.one.at.now, set.two.at.now) + 60000; return { ...set, strike: FIX[fix][1], unit: FIX[fix][2], open: 100000 + 20 * FIX[fix][2] }; };
const quiet = async (set, flip = false, lose = '') => { const list = flip ? [set.two, set.one] : [set.one, set.two]; for (const item of [...list, ...list]) { if (lose && item === set[lose]) { item.at.lose = true; const { phase } = await item.sync.check(); item.at.lose = false; assert.notEqual(phase, 'conflict'); lose = ''; } await check(item); } };
const lots = (book) => book.trades.map((item) => [item.shares, item.price]).sort((left, right) => left[0] - right[0]);
test('J3-07 一台更正行权价或每张股数，另一台照旧的接货、平仓：不问，按更正后的入账；谁先传、丢不丢回执、甲另记一笔都一样', async () => {
  for (const fix of Object.keys(FIX)) for (const kind of ['close', 'assign']) for (const flip of [false, true]) for (const lose of ['', 'one', 'two']) for (const extra of [false, true]) {
    const say = JSON.stringify([fix, kind, flip, lose, extra]); const set = await fixed(fix); const { one, two, strike, unit, open } = set; if (extra) await act(one, set, 'close', 'A'); await act(two, set, kind, 'B'); await quiet(set, flip, lose);
    await same(set, [open - (extra ? unit : 0) - (kind === 'close' ? unit : strike * unit), extra ? 2 : 1, kind === 'close' ? 0 : unit], say); assert.deepEqual(lots(two.book()), kind === 'close' ? [] : [[unit, strike]], say);
  }
});
test('J3-07 合并以后撤销、恢复、改张数、删掉那次交收，金额都按更正后的；更正本身撤回也跟着退回原来的', async () => {
  for (const fix of Object.keys(FIX)) for (const kind of ['close', 'assign']) {
    const say = `${fix} ${kind}`; const set = await fixed(fix); const { one, two, strike, unit, open } = set; await act(two, set, kind, 'B'); await quiet(set); const leg = eventsOf(two.book())[0].id; const each = kind === 'close' ? unit : strike * unit; const shares = kind === 'close' ? 0 : unit;
    one.at.now = two.at.now += 60000; await undoLast(two, leg); await same(set, [open, 0, 0], say); await undoLast(two, leg); await same(set, [open - each, 1, shares], say);
    two.at.now += 60000; await two.submit(step(kind, set.id, { ref: 'B', price: '1', contracts: '2' }, leg)); await same(set, [open - 2 * each, 1, 2 * shares], say);
    await two.submit({ kind: 'remove', family: 'options', id: set.id, leg }); await same(set, [open, 0, 0], say);
  }
});
test('J3-07 合并以前就撤销了的交收，合并后再恢复，也按更正后的；改过张数再退回也一样', async () => {
  for (const fix of Object.keys(FIX)) for (const kind of ['close', 'assign']) {
    const say = `${fix} ${kind}`; const set = await fixed(fix); const { one, two, strike, unit, open } = set; await act(two, set, kind, 'B'); const leg = eventsOf(two.book())[0].id; await undoLast(two, leg); await quiet(set); const each = kind === 'close' ? unit : strike * unit; await same(set, [open, 0, 0], say); one.at.now = two.at.now += 60000; await undoLast(two, leg); await same(set, [open - each, 1, kind === 'close' ? 0 : unit], say);
    const next = await fixed(fix); await act(next.two, next, kind, 'B'); const own = eventsOf(next.two.book())[0].id; next.two.at.now += 60000; await next.two.submit(step(kind, next.id, { ref: 'B', price: '1', contracts: '2' }, own)); await quiet(next); await same(next, [open - 2 * each, 1, kind === 'close' ? 0 : 2 * unit], say); next.one.at.now = next.two.at.now += 60000; await undoLast(next.two, own); await same(next, [open - each, 1, kind === 'close' ? 0 : unit], say);
  }
});
test('J3-07 另一台展期了：买回、新合约的每张股数和权利金、新合约上的接货都按更正后的；接连展两次也是', async () => {
  for (const flip of [false, true]) for (const lose of ['', 'one', 'two']) for (const twice of [false, true]) {
    const say = JSON.stringify([flip, lose, twice]); const set = await fixed('multiplier'); const { two } = set; const child = (id) => two.book().options.find((item) => item.rolledFrom?.option === id).id; await two.submit(rolling(set.id, '2')); let id = child(set.id);
    if (twice) { two.at.now += 60000; const intent = rolling(id, '2'); await two.submit({ ...intent, values: { ...intent.values, ref: 'C-2', newRef: 'N-2', expiry: '2026-10-30', strike: '135' } }); id = child(id); } two.at.now += 60000; await two.submit(step('assign', id, { ref: 'B' })); await quiet(set, flip, lose);
    const strike = twice ? 135 : 140; await same(set, [102000 + (twice ? 2 : 1) * 395 - strike * 100, twice ? 3 : 2, 100], say); assert.ok(two.book().options.every((item) => item.multiplier === 100), say); assert.deepEqual(lots(two.book()), [[100, strike]], say);
  }
});
test('J3-07 同一张成交单两台都记了，一台用的是更正后的条款：只算一次，按更正后的', async () => {
  for (const fix of Object.keys(FIX)) for (const kind of ['close', 'assign']) for (const flip of [false, true]) { const say = JSON.stringify([fix, kind, flip]); const set = await fixed(fix); const { one, two, strike, unit, open } = set; await act(one, set, kind, 'S'); await act(two, set, kind, 'S'); await act(two, set, 'close', 'B'); await quiet(set, flip); await same(set, [open - unit - (kind === 'close' ? unit : strike * unit), 2, kind === 'close' ? 0 : unit], say); }
});
test('J3-07 手记的买入不改价不改量；同一张合约上的平仓照样按更正后的；对不上新行权价的由用户选', async () => {
  const set = await fixed('multiplier'); const { two } = set; await two.submit(buy); const trade = two.book().trades[0]; await act(two, set, 'assign', 'B', { trade: trade.id }); await act(two, set, 'close', 'C'); await quiet(set); await same(set, [102000 - 29000 - 100, 2, 200]); assert.deepEqual([two.book().trades[0].shares, two.book().trades[0].price], [200, 145]);
  const other = await fixed('strike'); await other.two.submit(buy); await act(other.two, other, 'assign', 'B', { trade: other.two.book().trades[0].id }); await check(other.one); await check(other.two, 'books'); assert.deepEqual(lots(other.two.book()), [[200, 145]]);
});
test('J3-07 校准过现金：校准以前记的不再收付，以后记的按更正后的；撤销校准也退回更正后的数', async () => {
  const settle = async (item) => { item.at.now += 60000; await item.submit({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }); }; const back = async (set) => { set.one.at.now = set.two.at.now += 60000; const { id } = set.two.book().revisions.findLast((item) => item.recordId === 'cash'); assert.ok((await set.two.ledger.undo(id)).ok); };
  for (const fix of Object.keys(FIX)) for (const kind of ['close', 'assign']) for (const when of ['before', 'after', 'other']) for (const flip of [false, true]) {
    const say = JSON.stringify([fix, kind, when, flip]); const set = await fixed(fix); const { one, two, strike, unit, open } = set; const each = kind === 'close' ? unit : strike * unit; const shares = kind === 'close' ? 0 : unit; if (when === 'before') await settle(two); if (when === 'other') { await settle(one); two.at.now = one.at.now; } await act(two, set, kind, 'B'); if (when === 'after') await settle(two); await quiet(set, flip);
    await same(set, [when === 'after' ? 50000 : 50000 - each, 1, shares], say); await back(set); await same(set, [open - each, 1, shares], say);
  }
});
test('J3-07 没有上次共同的那份，也按更正后的算', () => Promise.all(Object.keys(FIX).flatMap((fix) => ['close', 'assign'].map(async (kind) => {
  const set = await fixed(fix); const { one, two, strike, unit, open } = set; await act(two, set, kind, 'B'); const env = { market, today: new Date(two.at.now) };
  for (const pair of [[one, two], [two, one]]) { const { snapshot } = mergeBooks(null, pair[0].book(), pair[1].book(), env); assert.deepEqual(facts(snapshot), [open - (kind === 'close' ? unit : strike * unit), 1, kind === 'close' ? 0 : unit], `${fix} ${kind}`); assert.deepEqual(problemsOf(snapshot), []); }
}))));
test('J3-07 更正传上去丢了回执，又撤回来：用撤回以后的，另一台照更正后记的也跟着退回', async () => {
  for (const kind of ['close', 'assign']) { const set = await fixed('multiplier'); const { one, two } = set; one.at.lose = true; await check(one, 'offline'); await check(two); await act(two, set, kind, 'B'); await check(two); one.at.now = two.at.now + 60000; const { id } = one.book().revisions.findLast((item) => item.recordId === set.id); assert.ok((await one.ledger.undo(id)).ok); two.at.now = one.at.now; await quiet(set); await same(set, [104000 - PAID[kind], 1, kind === 'close' ? 0 : 200], kind); }
});
test('J3-07 两台把每张股数改得不同，没选的那台又展期、接货：新合约和交收都跟着选定的', async () => {
  for (const side of ['mine', 'theirs']) { const set = await fixed('multiplier'); const { one, two } = set; await reopen(two, set, { multiplier: '50' }); await two.submit(rolling(set.id, '1')); await act(two, set, 'assign', 'B'); await check(one); assert.equal((await answerAll(two, side)).length, 1); const unit = side === 'mine' ? 50 : 100; await same(set, [100000 + 20 * unit + 2 * unit - 5 - 145 * unit, 2, unit], side); assert.ok(two.book().options.every((item) => item.multiplier === unit), side); }
});
test('J3-07 更正的那台自己也记了同一次展期：只算一次，新合约按更正后的每张股数', async () => {
  for (const flip of [false, true]) { const set = await fixed('multiplier'); const { one, two } = set; await one.submit(rolling(set.id, '1')); two.at.now = one.at.now + 60000; await two.submit(rolling(set.id, '1')); two.at.now += 60000; await two.submit(step('close', two.book().options.find((item) => item.rolledFrom).id, { ref: 'B', price: '1' })); await quiet(set, flip); await same(set, [102000 + 195 - 100, 2, 0], String(flip)); assert.deepEqual(two.book().options.map((item) => item.multiplier), [100, 100]); }
});
test('J3-07 只改另一台自己记的：以前同步过、已经删掉的那次接货，历史原样；留给用户的那笔买入也不动', async () => {
  const set = await held(false, '4'); const { one, two } = set; await act(one, set, 'assign', 'S'); await check(one); await check(two); const past = structuredClone(two.book().revisions); await one.submit({ kind: 'remove', family: 'options', id: set.id, leg: eventsOf(one.book())[0].id }); await reopen(one, set, { multiplier: '100' }); two.at.now = one.at.now + 60000; await act(two, set, 'close', 'B'); await quiet(set);
  await same(set, [102000 - 100, 1, 0]); past.forEach((item) => assert.deepEqual(two.book().revisions.find(({ id }) => id === item.id), item));
  const next = await fixed('both'); await act(next.two, next, 'assign', 'B'); const [trade] = next.two.book().trades; await next.two.submit({ kind: 'trade', id: trade.id, values: { ...trade, note: '自己留着' } }); await next.two.submit({ kind: 'remove', family: 'options', id: next.id, leg: eventsOf(next.two.book())[0].id }); assert.equal(next.two.book().trades.length, 1); await quiet(next); await same(next, [next.open - 29000, 0, 200]); assert.deepEqual(lots(next.two.book()), [[200, 145]]);
});
test('J3-07 新合约后来改过费用的，合并后撤销那次改动，每张股数仍是更正后的', async () => {
  const set = await fixed('multiplier'); const { one, two } = set; await two.submit(rolling(set.id, '1')); const next = two.book().options.find((item) => item.rolledFrom); two.at.now += 60000; await two.submit({ kind: 'option', id: next.id, values: { ...next, net: '', fee: '9' } }); await quiet(set); await same(set, [102000 + 200 - 3 - 9, 1, 0]);
  one.at.now = two.at.now += 60000; const { id } = two.book().revisions.findLast((item) => item.recordId === next.id); assert.ok((await two.ledger.undo(id)).ok); await same(set, [102000 + 195, 1, 0]); assert.equal(two.book().options.find((item) => item.id === next.id).multiplier, 100);
});
test('J3-07 校准以后才改的那次交收：合并后撤销那次改动，不多收付；比校准还早记下的，撤销校准也按更正后的', async () => {
  const settle = async (item) => { item.at.now += 60000; await item.submit({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }); };
  for (const fix of Object.keys(FIX)) for (const kind of ['close', 'assign']) {
    const say = `${fix} ${kind}`; const set = await fixed(fix); const { one, two, strike, unit, open } = set; const shares = kind === 'close' ? 0 : unit; await act(two, set, kind, 'B'); await settle(two); const leg = eventsOf(two.book())[0].id; two.at.now += 60000; await two.submit(step(kind, set.id, { ref: 'B', price: '1', contracts: '2' }, leg)); await quiet(set); const now = two.cash(); await same(set, [now, 1, 2 * shares], say); const frozen = two.book().revisions.filter((item) => item.leg === leg || item.family === 'trades').slice(kind === 'close' ? -1 : -2); assert.ok(frozen.every((item) => item.tracked.before === 0 && item.tracked.after === 0), say); one.at.now = two.at.now += 60000; await undoLast(two, leg); await same(set, [50000, 1, shares], say);
    const late = await fixed(fix); await act(late.two, late, kind, 'B'); late.one.at.now = late.two.at.now; await settle(late.one); await quiet(late); await same(late, [50000, 1, shares], say); late.one.at.now = late.two.at.now = late.one.at.now + 60000; assert.ok((await late.two.ledger.undo(late.two.book().revisions.findLast((item) => item.recordId === 'cash').id)).ok); await same(late, [open - (kind === 'close' ? unit : strike * unit), 1, shares], say);
  }
});
/* ── 校准后跨设备恢复交收，以及换了证券或币种（J3-08）── */
const calibrate = async (item, amountCny = '50000') => { item.at.now += 60000; await item.submit({ kind: 'calibrate', values: { amountCny, date: DAY, note: '' } }); };
const flat = (set, more = 60000) => { set.one.at.now = set.two.at.now = Math.max(set.one.at.now, set.two.at.now) + more; };
const lastCash = async (item) => { const { id } = item.book().revisions.findLast((one) => one.recordId === 'cash'); assert.ok((await item.ledger.undo(id)).ok); };
/* 一张：买回付 200，接货付 29,000；展期买回付 400 加费用 3，新开收 800 减费用 2 */
const COST = { close: 200, assign: 29000, roll: -395 };
const settleBy = async (item, set, kind) => { if (kind !== 'roll') return act(item, set, kind, 'B'); item.at.now += 60000; return item.submit(rolling(set.id, '1')); };
test('J3-08 甲校准过，乙没收到就记了交收又撤销：合并后不管谁恢复，校准以后记的照付，以前记的不付；再撤销、再恢复、反复同步都不多扣', async () => {
  for (const kind of ['close', 'assign', 'roll']) for (const when of ['before', 'between', 'after']) for (const flip of [false, true]) for (const by of ['one', 'two']) {
    const say = JSON.stringify([kind, when, flip, by]); const set = await held(false, '4'); const { one, two } = set; flat(set);
    if (when === 'after') { await calibrate(one); flat(set); await settleBy(two, set, kind); } else { await settleBy(two, set, kind); flat(set); }
    const leg = eventsOf(two.book())[0].id; if (when === 'between') { await calibrate(one); flat(set); }
    two.at.now += 30000; await undoLast(two, leg); if (when === 'before') { flat(set); await calibrate(one); }
    flat(set); await quiet(set, flip); await same(set, [50000, 0, 0], say);
    const back = [50000 - (when === 'after' ? COST[kind] : 0), 1, kind === 'assign' ? 200 : 0];
    for (let turn = 0; turn < 2; turn += 1) { flat(set); await undoLast(set[by], leg); await same(set, back, `${say} 恢复`); await same(set, back, `${say} 再同步`); flat(set); await undoLast(set[by], leg); await same(set, [50000, 0, 0], `${say} 再撤销`); }
  }
});
test('J3-08 没联网时就恢复了、或后来又改过费用的：看第一次记下的时间，不看恢复或更正的时间', async () => {
  for (const kind of ['close', 'assign']) for (const early of [false, true]) for (const how of ['restore', 'fee']) for (const flip of [false, true]) {
    const say = JSON.stringify([kind, early, how, flip]); const set = await held(false, '4'); const { one, two } = set; flat(set); if (!early) { await calibrate(one); flat(set); }
    await act(two, set, kind, 'B'); const leg = eventsOf(two.book())[0].id; if (early) { flat(set); await calibrate(one); flat(set); }
    if (how === 'restore') { two.at.now += 30000; await undoLast(two, leg); two.at.now += 30000; await undoLast(two, leg); } else { two.at.now += 30000; await two.submit(step(kind, set.id, { ref: 'B', price: '1', fee: '7' }, leg)); }
    flat(set); await quiet(set, flip); await same(set, [50000 - (early ? 0 : COST[kind] + (how === 'fee' ? 7 : 0)), 1, kind === 'assign' ? 200 : 0], say);
  }
});
test('J3-08 校准两次又撤回后一次：和仍算数的那次比先后；校准全撤回的，恢复后照付', async () => {
  for (const kind of ['close', 'assign']) for (const flip of [false, true]) for (const dead of [false, true]) {
    const say = JSON.stringify([kind, flip, dead]); const shares = kind === 'assign' ? 200 : 0; const set = await held(false, '4'); const { one, two } = set; flat(set); await calibrate(one); flat(set); await act(two, set, kind, 'B'); const leg = eventsOf(two.book())[0].id; if (dead) { two.at.now += 30000; await undoLast(two, leg); }
    flat(set); await calibrate(one, '60000'); flat(set); await lastCash(one); flat(set); await quiet(set, flip); if (dead) { await same(set, [50000, 0, 0], say); flat(set); await undoLast(two, leg); } await same(set, [50000 - COST[kind], 1, shares], say);
    const next = await held(false, '4'); flat(next); await calibrate(next.one); flat(next); await act(next.two, next, kind, 'B'); const own = eventsOf(next.two.book())[0].id; next.two.at.now += 30000; await undoLast(next.two, own); flat(next); await quiet(next, flip); flat(next); await lastCash(next.one); await same(next, [104000, 0, 0], say); flat(next); await undoLast(next.two, own); await same(next, [104000 - COST[kind], 1, shares], say);
  }
});
test('J3-08 单机不变：校准以前记的，撤销、再校准以后恢复，不再收付', async () => {
  for (const kind of ['close', 'assign']) { const set = await held(false, '4'); const { one } = set; await act(one, set, kind, 'A'); const leg = eventsOf(one.book())[0].id; one.at.now += 60000; await undoLast(one, leg); await calibrate(one); one.at.now += 60000; await undoLast(one, leg); assert.deepEqual(facts(one.book()), [50000, 1, kind === 'assign' ? 200 : 0], kind); await calibrate(one, '40000'); await act(one, set, 'close', 'C'); assert.equal(one.cash(), 39800); }
});
const SWAP = { stock: { symbol: '09988.HK' }, foreign: { symbol: 'AAPL', currency: 'USD', fxRate: '7' }, money: { currency: 'USD', fxRate: '7' } };
test('J3-08 一台把合约换成另一只证券或币种，另一台照旧的了结过：停下来问，不静默入账；选哪边都前后一致', async () => {
  for (const fix of Object.keys(SWAP)) for (const kind of ['close', 'assign', 'roll']) for (const flip of [false, true]) for (const pick of ['one', 'two']) {
    const say = JSON.stringify([fix, kind, flip, pick]); const set = await held(false, '4'); const { one, two, id } = set; await reopen(one, set, SWAP[fix]); const open = one.cash(); flat(set); await settleBy(two, set, kind);
    const [first, last] = flip ? [two, one] : [one, two]; await check(first); const before = structuredClone(last.book()); const status = await check(last, 'conflict'); assert.deepEqual(status.conflicts.map(({ key }) => key), [`options|${id}`], say); assert.deepEqual(last.book(), before, `${say} 没选以前，这台的账不动`);
    const asked = await answerAll(last, set[pick] === last ? 'mine' : 'theirs'); assert.equal(asked.length, 1, say); const item = two.book().options.find((one) => one.id === id); await check(first);
    const kept = one.book().options.find((option) => option.id === id); assert.equal(kept.symbol, pick === 'one' ? SWAP[fix].symbol || HK : HK, say); assert.equal(kept.currency, pick === 'one' ? SWAP[fix].currency || 'HKD' : 'HKD', say); assert.ok(item, say);
    // 选了换过的那边，展期带出的新合约是另一张真的成交，单独留着
    if (pick === 'one') await same(set, [open + (kind === 'roll' ? 798 : 0), 0, 0], say); else await same(set, [104000 - COST[kind], 1, kind === 'assign' ? 200 : 0], say);
    assert.ok(one.book().trades.every((trade) => trade.symbol === HK && trade.currency === 'HKD'), say);
  }
});
test('J3-08 没有共同的那份、或传上去丢了回执，换了证券或币种也一样要问', async () => {
  for (const fix of Object.keys(SWAP)) for (const kind of ['close', 'assign']) {
    const say = `${fix} ${kind}`; const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, SWAP[fix]); flat(set); await act(two, set, kind, 'B'); const env = { market, today: new Date(two.at.now) };
    for (const [left, right] of [[one, two], [two, one]]) { const { snapshot, conflicts } = mergeBooks(null, left.book(), right.book(), env); assert.ok(!snapshot && conflicts.length === 1, say); }
    two.at.lose = true; await check(two, 'offline'); await check(one, 'conflict'); await answerAll(one, 'mine'); assert.equal((await two.sync.check()).phase, 'synced', say); assert.deepEqual(facts(two.book()), [one.cash(), 0, 0], say);
  }
});
test('J3-08 换证券或币种以前就撤销了的：不用问，但旧的那次不能再恢复到新合约上', async () => {
  for (const fix of Object.keys(SWAP)) for (const kind of ['close', 'assign', 'roll']) for (const flip of [false, true]) {
    const say = JSON.stringify([fix, kind, flip]); const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, SWAP[fix]); const open = one.cash(); flat(set); await settleBy(two, set, kind); const leg = eventsOf(two.book())[0].id; two.at.now += 30000; await undoLast(two, leg); flat(set); await quiet(set, flip); await same(set, [open, 0, 0], say);
    for (const item of [one, two]) { const { id } = item.book().revisions.findLast((past) => past.leg === leg); const answer = await item.ledger.undo(id); assert.equal(answer.problem?.code, 'later-change', say); assert.deepEqual(facts(item.book()), [open, 0, 0], say); }
  }
});
test('J3-08 只改同币种的汇率、费用或到期日：不问，另一台那次了结用自己的汇率', async () => {
  for (const [more, premium] of [[{ fxRate: '0.9' }, 3600], [{ fee: '3' }, 3997], [{ expiry: '2026-08-28' }, 4000]]) for (const kind of ['close', 'assign']) for (const flip of [false, true]) { const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, more); flat(set); await act(two, set, kind, 'B', { fxRate: '1.1' }); await quiet(set, flip); await same(set, [100000 + premium - Math.round(COST[kind] * 110) / 100, 1, kind === 'assign' ? 200 : 0], JSON.stringify([more, kind, flip])); }
});
test('J3-08 换了证券的那台自己又了结过、另一台没有：不问，照常同步', async () => {
  const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, SWAP.stock); await act(one, set, 'close', 'A'); flat(set); await two.submit({ kind: 'quote', option: set.id, values: { date: DAY, price: '3' } }); await quiet(set); await same(set, [103800, 1, 0]); assert.equal(two.book().options[0].symbol, '09988.HK');
});
test('J3-08 同一次展期两台都记了，一台又把新合约换了证券：新合约上另记的成交不会悄悄挂到另一只证券上', async () => {
  for (const flip of [false, true]) for (const side of ['mine', 'theirs']) {
    const say = JSON.stringify([flip, side]); const set = await held(false, '4'); const { one, two } = set; for (const item of [one, two]) await item.submit(rolling(set.id, '2')); const child = (item) => item.book().options.find((option) => option.rolledFrom);
    one.at.now += 60000; await one.submit({ kind: 'option', id: child(one).id, values: { ...child(one), net: '', symbol: '09988.HK' } }); flat(set); await act(two, { id: child(two).id }, 'close', 'B');
    const [first, last] = flip ? [two, one] : [one, two]; await check(first); assert.ok((await answerAll(last, side)).length, say); await check(first); await check(last); equal(one, two, say); const next = child(one); assert.ok(!(next.symbol === '09988.HK' && next.events.length), say); assert.deepEqual(problemsOf(one.book()), [], say);
  }
});
test('J3-08 第一次记下的时间：更正、撤销、恢复都不改变；带出的买卖跟着那次接货；查不到的老记录给空，照原来的规则', async () => {
  const { bornAt } = await import('../../src/commands/basis.js'); const set = await held(false, '4'); const { one, id } = set; await act(one, set, 'assign', 'A'); const [{ id: leg, trade }] = eventsOf(one.book());
  one.at.now += 60000; await one.submit(step('assign', id, { ref: 'A', price: '1', contracts: '2' }, leg)); await undoLast(one, leg); await undoLast(one, leg); await one.submit(buy); const list = one.book().revisions; const first = list.find((item) => item.leg === leg);
  assert.equal(first.action, 'add'); assert.equal(bornAt(list, 'options', id, leg), first.at); assert.equal(bornAt(list, 'trades', trade), first.at); assert.equal(bornAt(list, 'options', id, 'open'), list[0].at);
  const cut = list.filter((item) => item.id !== first.id && !first.carries.includes(item.id)); assert.equal(bornAt(cut, 'options', id, leg), ''); assert.equal(bornAt(cut, 'trades', trade), '');
  // 手记的买卖从 J3-09 起也查，出入金等从 J3-10 起也查
  const own = one.book().trades.find((item) => item.id !== trade).id; assert.equal(bornAt(list, 'trades', own), list.find((item) => item.recordId === own).at); const paid = await one.deposit(1); assert.equal(bornAt(one.book().revisions, 'cashFlows', paid.recordId), paid.at);
});
test('J3-08 两台各换成不同的证券：只问一次开仓用哪边，答过以后两边的了结都留着；币种也不同的整张问一次', async () => {
  for (const side of ['mine', 'theirs']) for (const money of [false, true]) {
    const say = `${side} ${money}`; const set = await held(false, '4'); const { one, two } = set; await reopen(one, set, money ? SWAP.money : SWAP.stock); await act(one, set, 'close', 'A'); flat(set); await reopen(two, set, { symbol: '00941.HK' }); await act(two, set, 'close', 'B'); await check(one); const asked = await answerAll(two, side); assert.equal(asked.length, 1, say); assert.equal(Boolean(asked[0].terms), !money, say);
    await same(set, money ? [side === 'mine' ? 103800 : one.cash(), 1, 0] : [103600, 2, 0], say); assert.equal(two.book().options[0].symbol, side === 'mine' ? '00941.HK' : money ? HK : '09988.HK', say);
  }
});
test('J3-08 展期后的新合约换了证券，另一台在旧的上面平仓又撤销过：选了换过的那份，那次平仓不能恢复到新证券上', async () => {
  for (const flip of [false, true]) {
    const set = await held(false, '4'); const { one, two } = set; for (const item of [one, two]) await item.submit(rolling(set.id, '2')); const child = (item) => item.book().options.find((option) => option.rolledFrom);
    one.at.now += 60000; await one.submit({ kind: 'option', id: child(one).id, values: { ...child(one), net: '', symbol: '09988.HK' } }); flat(set); await act(two, { id: child(two).id }, 'close', 'B'); const { events: [{ id: leg }] } = child(two); two.at.now += 30000; await undoLast(two, leg);
    const [first, last] = flip ? [two, one] : [one, two]; await check(first); await answerAll(last, last === one ? 'mine' : 'theirs'); await check(first); equal(one, two); assert.equal(child(two).symbol, '09988.HK'); const cash = two.cash(); flat(set);
    const past = two.book().revisions.findLast((item) => item.leg === leg); if (past) assert.equal((await two.ledger.undo(past.id)).ok, false); assert.equal(two.cash(), cash); assert.equal(child(two).events.length, 0);
  }
});

/* ── J3-09：撤回其中一次校准，回到的是它前面那一次；普通买卖恢复时照记下的先后收付 ── */
const at = (set, minutes) => { set.clock ??= set.two.at.now; set.one.at.now = set.two.at.now = set.clock + minutes * 60000; };
const adjust = (item, amountCny, date = DAY) => item.submit({ kind: 'calibrate', values: { amountCny: String(amountCny), date, note: '' } });
const back = async (item, id) => { const answer = await item.ledger.undo(id); assert.ok(answer.ok, JSON.stringify(answer.problem)); return item.book().revisions.at(-1).id; };
const lot = (side, price = '10', date = DAY) => ({ kind: 'trade', values: { ...buy.values, date, side, shares: '100', price, feeCny: '0' } });
const goes = async (set, want, say, flip = false) => { await quiet(set, flip); await same(set, want, say); await quiet(set, !flip); await same(set, want, `${say} 再同步`); };
test('J3-09 甲校准两次，乙没收到：撤回后一次再撤回前一次，权利金只算一次，了结按记下的先后收付', async () => {
  for (const kind of ['close', 'assign']) for (const minute of [5, 15, 25]) for (const flip of [false, true]) {
    const say = [kind, minute, flip].join(); const set = await held(false, '4'); const { one, two } = set; const cost = COST[kind]; const shares = kind === 'assign' ? 200 : 0; at(set, 10); const first = await adjust(one, 50000); at(set, 20); const second = await adjust(one, 51000); at(set, minute); await act(two, set, kind, 'B');
    at(set, 30); await goes(set, [51000 - (minute > 20 ? cost : 0), 1, shares], say, flip); at(set, 35); await back(one, second.id); await goes(set, [50000 - (minute > 10 ? cost : 0), 1, shares], `${say} 撤回一次`, flip); at(set, 40); await back(one, first.id); await goes(set, [104000 - cost, 1, shares], `${say} 撤回两次`, flip);
  }
});
test('J3-09 同步以前就撤回了校准的：以后恢复那次校准，中间记的照样收付', async () => {
  for (const kind of ['close', 'assign']) for (const minute of [5, 15]) {
    const say = [kind, minute].join(); const set = await held(false, '4'); const { one, two } = set; const cost = COST[kind]; const shares = kind === 'assign' ? 200 : 0; at(set, 10); const { id } = await adjust(one, 50000); at(set, minute); await act(two, set, kind, 'B'); at(set, 20); const undone = await back(one, id);
    at(set, 30); await goes(set, [104000 - cost, 1, shares], say); at(set, 35); await back(one, undone); await goes(set, [50000 - (minute > 10 ? cost : 0), 1, shares], `${say} 恢复校准`);
  }
});
test('J3-09 普通买入、卖出记了又撤销，合并后恢复：校准以后记的照付照收，以前记的不动，反复撤销恢复不多算', async () => {
  for (const side of ['buy', 'sell']) for (const minute of [5, 15]) for (const flip of [false, true]) {
    const say = [side, minute, flip].join(); const { one, two, cloud } = await desks(); const set = { one, two, cloud }; const start = side === 'sell' ? 99000 : 100000; if (side === 'sell') { await one.submit(lot('buy')); await quiet(set); }
    assert.equal(two.cash(), start); const move = side === 'buy' ? -1200 : 1200; const [none, some] = side === 'buy' ? [0, 100] : [100, 200]; const paid = minute > 10 ? move : 0;
    at(set, 10); const cal = await adjust(one, 50000); at(set, minute); const { id } = await two.submit(lot(side, '12')); two.at.now += 30000; let last = await back(two, id); at(set, 20); await goes(set, [50000, 0, none], say, flip);
    for (const minutes of [25, 35]) { at(set, minutes); last = await back(two, last); await goes(set, [50000 + paid, 0, some], `${say} 恢复`, flip); at(set, minutes + 5); last = await back(two, last); await goes(set, [50000, 0, none], `${say} 再撤`, flip); }
    // 恢复以后再撤回校准：回到原来的余额，这笔照算
    at(set, 50); await back(two, last); await quiet(set, flip); at(set, 55); await back(one, cal.id); await goes(set, [start + move, 0, some], `${say} 撤回校准`, flip);
  }
});
test('J3-09 普通买卖也跟着前面那次校准：校准两次撤回一次；校准以前记下、以后才改价的不再扣', async () => {
  for (const minute of [5, 15, 25]) { const say = String(minute); const { one, two, cloud } = await desks(); const set = { one, two, cloud }; at(set, 10); await adjust(one, 50000); at(set, 20); const { id } = await adjust(one, 51000); at(set, minute); await two.submit(lot('buy')); at(set, 30); await goes(set, [51000 - (minute > 20 ? 1000 : 0), 0, 100], say); at(set, 35); await back(one, id); await goes(set, [50000 - (minute > 10 ? 1000 : 0), 0, 100], say); }
  const { one, two, cloud } = await desks(); const set = { one, two, cloud }; at(set, 5); await two.submit(lot('buy')); const [trade] = two.book().trades; at(set, 10); await adjust(one, 50000); at(set, 15); await two.submit({ kind: 'trade', id: trade.id, values: { ...trade, price: '20' } }); await goes(set, [50000, 0, 100], '改价');
});
test('J3-09 补填的是以前某天的收盘余额：撤回后一次校准，只看日期', async () => {
  for (const [date, paid] of [['2026-08-10', 0], ['2026-08-14', 1000]]) { const { one, two, cloud } = await desks(); const set = { one, two, cloud }; at(set, 10); await adjust(one, 50000, '2026-08-12'); at(set, 20); const { id } = await adjust(one, 51000); at(set, 5); await two.submit(lot('buy', '10', date)); at(set, 30); await goes(set, [51000, 0, 100], date); at(set, 35); await back(one, id); await goes(set, [50000 - paid, 0, 100], `${date} 撤回`); }
});
test('J3-09 合并时正撤着的那笔，后来恢复、再把校准撤回：照样收付', async () => {
  for (const kind of ['trade', 'close', 'assign']) for (const minute of [5, 15]) for (const late of [false, true]) {
    const say = [kind, minute, late].join(); const set = await held(false, '4'); const { one, two } = set; at(set, 10); const { id } = await adjust(one, 50000); at(set, minute); if (kind === 'trade') await two.submit(lot('buy')); else await act(two, set, kind, 'B'); const past = two.book().revisions.findLast((item) => !item.lead); at(set, late ? 17 : minute + 0.5); let last = await back(two, past.id);
    const cost = kind === 'trade' ? 1000 : COST[kind]; const [count, shares] = kind === 'trade' ? [0, 100] : [1, kind === 'assign' ? 200 : 0]; at(set, 20); await goes(set, [50000, 0, 0], say); at(set, 25); const main = two.book().revisions.findLast((item) => item.undoes === past.id); last = await back(two, main.id);
    await goes(set, [50000 - (minute > 10 ? cost : 0), count, shares], `${say} 恢复`); at(set, 35); await back(one, id); await goes(set, [104000 - cost, count, shares], `${say} 撤回校准`);
  }
});
test('J3-09 乙改过早就在余额里的开仓：撤回后一次校准，前一次的余额仍不动它；两次都撤回，按改过的算', async () => {
  for (const flip of [false, true]) { const set = await held(false, '4'); const { one, two } = set; at(set, 10); const first = await adjust(one, 50000); at(set, 20); const second = await adjust(one, 51000); at(set, 15); await reopen(two, set, { fee: '100' }); at(set, 30); await goes(set, [51000, 0, 0], '改费用', flip); at(set, 35); await back(one, second.id); await goes(set, [50000, 0, 0], '撤回一次', flip); at(set, 40); await back(one, first.id); await goes(set, [103900, 0, 0], '撤回两次', flip); }
});
test('J3-09 同一张成交单两台在不同时候都记了：撤回后一次校准，仍只收付一次', async () => {
  for (const [own, facing, paid] of [[5, 15, 0], [15, 5, 200], [15, 17, 200]]) for (const flip of [false, true]) { const say = [own, facing, flip].join(); const set = await held(false, '4'); const { one, two } = set; at(set, own); if (own < 10) await act(one, set, 'close', 'X'); at(set, 10); await adjust(one, 50000); if (own > 10) { at(set, own); await act(one, set, 'close', 'X'); } at(set, 20); const { id } = await adjust(one, 51000); at(set, facing); await act(two, set, 'close', 'X'); at(set, 30); await goes(set, [51000, 1, 0], say, flip); at(set, 35); await back(one, id); await goes(set, [50000 - paid, 1, 0], `${say} 撤回`, flip); }
});
test('J3-09 撤回后一次校准以后，再把那笔买入改到校准以前的日子：和同一台设备上做的一样', async () => {
  const cash = []; for (const local of [true, false]) { const { one, two, cloud } = await desks(); const set = { one, two, cloud }; at(set, 10); await adjust(one, 50000); if (local) { at(set, 15); await one.submit(lot('buy')); } at(set, 20); const { id } = await adjust(one, 51000); if (!local) { at(set, 15); await two.submit(lot('buy')); } at(set, 30); await quiet(set); at(set, 35); await back(one, id); await quiet(set); assert.equal(one.cash(), 49000); const [trade] = one.book().trades; at(set, 40); await one.submit({ kind: 'trade', id: trade.id, values: { ...trade, date: '2026-08-17' } }); await quiet(set); cash.push(one.cash()); }
  assert.equal(cash[1], cash[0]);
});
test('J3-09 同一个单号挂在两次不同的开仓上：选了哪次都只收付一次，撤回后一次校准也认得前一次的余额里已经有了', async () => {
  for (const side of ['mine', 'theirs']) { const set = await desks({ ref: 'O-1' }, { ref: 'O-2' }); const { one, two, ids } = set; at(set, 5); await act(one, { id: ids[0] }, 'close', 'X'); at(set, 10); await adjust(one, 50000); at(set, 20); const { id } = await adjust(one, 51000); at(set, 15); await act(two, { id: ids[1] }, 'close', 'X'); at(set, 30); await check(one); assert.equal((await answerAll(two, side)).length, 1, side); await goes(set, [51000, 1, 0], side); at(set, 35); await back(one, id); await goes(set, [50000, 1, 0], `${side} 撤回`); }
});
test('J3-09 前一次填的是某天收盘的余额，之后那笔买入照算：乙改过价，撤回后一次校准按新价', async () => {
  for (const flip of [false, true]) { const { one, two, cloud } = await desks(); const set = { one, two, cloud }; await one.submit(lot('buy', '10', '2026-08-14')); await quiet(set); at(set, 10); await adjust(one, 50000, '2026-08-12'); assert.equal(one.cash(), 49000); at(set, 20); const { id } = await adjust(one, 51000); at(set, 15); const [trade] = two.book().trades; await two.submit({ kind: 'trade', id: trade.id, values: { ...trade, price: '20' } }); at(set, 30); await goes(set, [51000, 0, 100], '改价', flip); at(set, 35); await back(one, id); await goes(set, [48000, 0, 100], '撤回', flip); }
});
test('J3-09 早就在前一次余额里的当天买入，乙后来改了价：撤回后一次校准，余额不动', async () => {
  const { one, two, cloud } = await desks(); const set = { one, two, cloud }; await one.submit(lot('buy')); await quiet(set); at(set, 10); await adjust(one, 50000); at(set, 20); const { id } = await adjust(one, 51000); at(set, 15); const [trade] = two.book().trades; await two.submit({ kind: 'trade', id: trade.id, values: { ...trade, price: '20' } }); at(set, 30); await goes(set, [51000, 0, 100], '改价'); at(set, 35); await back(one, id); await goes(set, [50000, 0, 100], '撤回');
});
