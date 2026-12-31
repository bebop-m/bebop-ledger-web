/* 切换时不碰旧版同步（I3-01）：两台设备各有没上传的，云端另有后台结算的，在 V3 里开启同步就合成一份。全部用合成账本，云端是假的 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API, RemoteError, START, check, createOldLedger, createPrivateRemote, device, edited, equal, market, near, sky } from './sync-kit.mjs';
import { NIGHT, at, base, buy, deposit, dropFlow, inCash, oldOf, settled } from './switch-kit.mjs';
const { blankSnapshot } = await import('../../src/storage/snapshot.js');
const { DEFAULT_HOLDINGS } = await import('../../src/constants.js');

const CLOUD = settled(JSON.stringify(base), NIGHT);
/* 旧版那份云端，只数读了几次 */
const shelf = (text) => { const box = { text, version: 'a', reads: 0, down: '' }; box.read = async () => { box.reads += 1; if (box.down) throw new RemoteError(box.down); return box.text === null ? null : { text: box.text, version: box.version }; }; return box; };
const nights = (book) => book.dailySnapshots.map((item) => item.date);
const once = (book) => { for (const family of ['trades', 'cashFlows', 'dailySnapshots', 'holdings']) { const names = book[family].map((item) => item.id || item.date || item.symbol); assert.equal(new Set(names).size, names.length, `${family} 有重的`); } };

test('两台各有没上传的，云端多一天结算：第一台就拿到云端的，第二台加进来，三方都在、都只有一份', async () => {
  assert.ok(!nights(base).includes(NIGHT) && nights(JSON.parse(CLOUD)).includes(NIGHT), '样本要能看出多了一天');
  const cloud = sky(); const old = shelf(CLOUD);
  const one = await device(cloud, { raw: oldOf(deposit('cf_one', 100, '01')), earlier: old.read }); const two = await device(cloud, { raw: oldOf(deposit('cf_two', 30, '02'), buy('tr_two', '601939.SH', 100, 5, '02')), minutes: 30, earlier: old.read });
  assert.equal((await one.sync.enable()).phase, 'synced'); assert.ok(nights(one.book()).includes(NIGHT)); near(one.cash(), START + 100);
  assert.equal((await two.sync.enable()).phase, 'synced'); await check(one); equal(one, two); near(one.cash(), START + 100 + 30 - 500);
  assert.deepEqual(one.book().dailySnapshots.find((item) => item.date === NIGHT), JSON.parse(CLOUD).dailySnapshots.find((item) => item.date === NIGHT));
  const book = one.book(); for (const id of ['cf_one', 'cf_two']) assert.ok(book.cashFlows.some((item) => item.id === id), id); assert.ok(book.trades.some((item) => item.id === 'tr_two') && book.holdings.some((item) => item.symbol === '601939.SH')); once(book);
  assert.equal(book.cashFlows.length, base.cashFlows.length + 2); assert.equal(book.trades.length, base.trades.length + 1);
  const { reads } = old; const { head } = one.ledger; await check(one); await check(two); assert.equal(old.reads, reads, '有了新账本就不再看旧的'); assert.equal(one.ledger.head, head);
});
test('两台先后换过来，结果一样；同时开启，晚的那台重来一次，不盖掉早的', async () => {
  const raws = [oldOf(deposit('cf_one', 100, '01')), oldOf(deposit('cf_two', 30, '02'))]; const cashes = [];
  for (const order of [[0, 1], [1, 0]]) { const cloud = sky(); const all = []; for (const index of order) { const item = await device(cloud, { raw: raws[index], earlier: shelf(CLOUD).read }); assert.equal((await item.sync.enable()).phase, 'synced'); all.push(item); } await check(all[0]); equal(...all); once(all[0].book()); cashes.push(all[0].cash()); }
  near(...cashes); near(cashes[0], START + 130);
  const cloud = sky(); const [one, two] = [await device(cloud, { raw: raws[0], earlier: shelf(CLOUD).read }), await device(cloud, { raw: raws[1], earlier: shelf(CLOUD).read })];
  one.at.before = async () => { one.at.before = null; assert.equal((await two.sync.enable()).phase, 'synced'); };
  assert.equal((await one.sync.enable()).phase, 'synced'); await check(two); equal(one, two); near(one.cash(), START + 130); once(one.book());
});
test('一台在旧版里删掉的，不会从云端或另一台回来；到账过的只算一次', async () => {
  const gone = base.cashFlows[0].id; const cloud = sky(); const one = await device(cloud, { raw: oldOf(dropFlow(gone)), earlier: shelf(CLOUD).read }); const two = await device(cloud, { raw: oldOf(deposit('cf_two', 30, '02')), earlier: shelf(CLOUD).read });
  for (const item of [one, two]) assert.equal((await item.sync.enable()).phase, 'synced'); await check(one); equal(one, two); assert.ok(!one.book().cashFlows.some((item) => item.id === gone)); near(one.cash(), START + 30 - inCash(base.cashFlows[0]));
  const paid = (book) => book.dividendLedger.filter((item) => item.confirmed).map((item) => item.sourceId).sort(); assert.deepEqual(paid(one.book()), paid(base));
});
test('全新的设备先开启：换上旧版云端那份再传；旧版云端没有或是出厂模板就当没有', async () => {
  const cloud = sky(); const one = await device(cloud, { raw: null, earlier: shelf(CLOUD).read }); assert.equal((await one.sync.enable()).phase, 'synced'); near(one.cash(), JSON.parse(CLOUD).currentCashCny); assert.ok(nights(one.book()).includes(NIGHT)); assert.ok(await cloud.text());
  const template = JSON.stringify({ ...blankSnapshot('x'), version: 5, ledgerInfo: undefined, currentCashCny: null, currentCashAsOfDate: '', holdings: DEFAULT_HOLDINGS.map((item, index) => ({ localId: index + 1, symbol: item.symbol, quantity: item.quantity })) });
  for (const text of [null, '', template]) { const empty = sky(); const item = await device(empty, { raw: null, earlier: shelf(text).read }); const status = await item.sync.enable(); assert.deepEqual([status.phase, status.empty], ['synced', true], String(text).slice(0, 20)); assert.equal(await empty.text(), ''); assert.equal(item.book().holdings.length, 0); }
});
test('旧版云端读不到就不先传，读到再接着来；传到一半断了，不并第二次', async () => {
  const cloud = sky(); const old = shelf(CLOUD); const one = await device(cloud, { raw: oldOf(deposit('cf_one', 100, '01')), earlier: old.read });
  for (const [kind, phase] of [['denied', 'denied'], ['offline', 'offline'], ['busy', 'pending']]) { old.down = kind; await one.sync.enable(); assert.equal(one.sync.status.phase, phase); assert.equal(await cloud.text(), ''); assert.ok(!nights(one.book()).includes(NIGHT)); }
  old.down = ''; one.at.before = async () => { one.at.before = null; throw new RemoteError('offline'); }; assert.equal((await one.sync.check()).phase, 'offline'); const { head } = one.ledger; near(one.cash(), START + 100);
  await one.deposit(7); await check(one); assert.equal(one.ledger.head, head + 1, '没有再并一次'); near(one.cash(), START + 107); once(one.book());
});
test('旧版云端读不出来、是另一本账、或改了同一处：停下来等用户选，选好以前不传', async () => {
  const other = JSON.stringify({ ...blankSnapshot('x'), version: 5, ledgerInfo: undefined, currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: [{ id: 'cf_far', date: DAY, type: 'deposit', amountCny: 5, note: '别人的', createdAt: at('01'), updatedAt: at('01') }] });
  for (const [text, phase] of [['{"holdings":', 'broken'], [other, 'books']]) {
    const cloud = sky(); const one = await device(cloud, { raw: oldOf(), earlier: shelf(text).read }); assert.equal((await one.sync.enable()).phase, phase); assert.equal(await cloud.text(), ''); near(one.cash(), START);
    assert.equal((await one.sync.choose('mine')).phase, 'synced'); near(one.cash(), START); assert.ok(await cloud.text());
  }
  const cloud = sky(); const one = await device(cloud, { earlier: shelf(other).read }); await one.sync.enable(); assert.equal((await one.sync.choose('theirs')).phase, 'synced'); near(one.cash(), 5); assert.ok((await one.store.history()).some((item) => item.why === 'origin' && item.intact), '原来那本留着');
  const change = (note, amount, hour) => (book) => { const [item] = book.cashFlows; book.currentCashCny += amount - inCash(item); book.cashFlows[0] = { ...item, amountCny: amount, cashTrackedCny: amount, note, updatedAt: at(hour) }; };
  const away = sky(); const two = await device(away, { raw: oldOf(change('本机', 11, '01')), earlier: shelf(settled(oldOf(change('云端', 22, '02')), NIGHT)).read }); const status = await two.sync.enable(); assert.equal(status.phase, 'conflict', JSON.stringify(status.phase)); assert.equal(await away.text(), '');
  await two.sync.resolve(Object.fromEntries(status.conflicts.map(({ key }) => [key, 'mine']))); assert.equal(two.sync.status.phase, 'synced'); assert.equal(two.book().cashFlows.find((item) => item.id === base.cashFlows[0].id).amountCny, 11); near(two.cash(), START + 11 - inCash(base.cashFlows[0])); assert.ok(nights(two.book()).includes(NIGHT));
});
test('旧版那份只读：全程没有写过它，也没有碰公开仓和任务', async () => {
  const calls = []; const files = new Map([[GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API, CLOUD]]);
  const fetch = async (url, options = {}) => { const method = options.method || 'GET'; calls.push(`${method} ${url}`); const answer = (status, body) => new Response(JSON.stringify(body), { status }); if (method === 'PUT') { files.set(url, Buffer.from(JSON.parse(options.body).content, 'base64').toString()); return answer(200, { content: { sha: 'n1' } }); } if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return answer(200, {}); return files.has(url) ? answer(200, { sha: 'o1', encoding: 'base64', content: Buffer.from(files.get(url)).toString('base64') }) : answer(404, {}); };
  const old = createOldLedger({ token: () => 'x', fetch }); assert.deepEqual(Object.keys(old), ['read']);
  const one = await device(null, { raw: oldOf(deposit('cf_one', 100, '01')), remote: createPrivateRemote({ token: () => 'x', fetch }), earlier: old.read }); assert.equal((await one.sync.enable()).phase, 'synced');
  assert.equal(files.get(GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API), CLOUD); const writes = calls.filter((item) => !item.startsWith('GET ')); assert.equal(writes.length, 1); assert.match(writes[0], /^PUT .*\/data\/ledger-v3\.json$/); assert.ok(calls.every((item) => !/watchlist|dispatches/.test(item)));
});
test('照新办法切换以后要回退：两台并进来的说得出来处，旧版那份照样对得平，再切回也不丢', async () => {
  const { comeBack, rollBack } = await import('../../scripts/v3/lib/rollback.mjs'); const { writeExchange } = await import('./sync-kit.mjs'); const gone = base.cashFlows[1].id; const cloud = sky();
  const one = await device(cloud, { raw: oldOf(deposit('cf_one', 100, '01'), dropFlow(gone)), earlier: shelf(CLOUD).read }); const two = await device(cloud, { raw: oldOf(deposit('cf_two', 30, '02'), buy('tr_two', '601939.SH', 100, 5, '02')), earlier: shelf(CLOUD).read });
  for (const item of [one, two]) assert.equal((await item.sync.enable()).phase, 'synced'); await check(one); await one.deposit(9); await check(one);
  const env = { market, today: new Date(one.at.now) }; const back = rollBack({ ledger: writeExchange(one.book()), original: CLOUD }, env); assert.ok(back.ok, JSON.stringify([back.reason, back.problems, back.must]));
  const old = JSON.parse(back.restored); near(old.currentCashCny, one.cash()); assert.ok(['cf_one', 'cf_two'].every((id) => old.cashFlows.some((item) => item.id === id)) && !old.cashFlows.some((item) => item.id === gone)); assert.equal(back.report.fromOld, 5, '两笔入金、一笔买入和它的持仓、删掉的一笔'); assert.equal(back.report.added, 1);
  const again = comeBack({ pack: back.pack, unchanged: true }, env); assert.ok(again.ok, again.reason); near(again.snapshot.currentCashCny, one.cash());
});
test('切换时选了较早的那份：回退时给出刚切换完的账本才认得，没有依据的照样拦下', async () => {
  const { rollBack } = await import('../../scripts/v3/lib/rollback.mjs'); const { writeExchange } = await import('./sync-kit.mjs'); const change = (amount, hour) => (book) => { const [item] = book.cashFlows; book.currentCashCny += amount - inCash(item); book.cashFlows[0] = { ...item, amountCny: amount, cashTrackedCny: amount, updatedAt: at(hour) }; };
  const newer = settled(oldOf(change(22, '02')), NIGHT); const one = await device(sky(), { raw: oldOf(change(11, '01')), earlier: shelf(newer).read }); const status = await one.sync.enable(); await one.sync.resolve(Object.fromEntries(status.conflicts.map(({ key }) => [key, 'mine']))); const start = writeExchange(one.book()); await one.deposit(9); const ledger = writeExchange(one.book());
  const env = { market, today: new Date(one.at.now) }; const plain = rollBack({ ledger, original: newer }, env); assert.deepEqual(plain.problems.map(({ code, id }) => [code, id]), [['unexplained', base.cashFlows[0].id]]);
  const back = rollBack({ ledger, original: newer, start }, env); assert.ok(back.ok, JSON.stringify(back.problems)); assert.equal(back.report.fromOld, 1);
  const lost = edited(one.book(), (book) => { book.trades.pop(); }); assert.ok(rollBack({ ledger: writeExchange(lost), original: newer, start }, env).problems.some((item) => item.code === 'unexplained' && item.family === 'trades'));
  assert.equal(rollBack({ ledger, original: newer, start: writeExchange((await device(sky(), { raw: null })).book()) }, env).reason, 'other-book'); assert.equal(rollBack({ ledger, original: newer, start: '{' }, env).reason, 'damaged');
});
test('选过以后传到一半断了，不再问；选的时候旧版云端又变了，先前的选择不套上去；没选的那本留副本', async () => {
  const change = (amount, hour) => (book) => { const [item] = book.cashFlows; book.currentCashCny += amount - inCash(item); book.cashFlows[0] = { ...item, amountCny: amount, cashTrackedCny: amount, updatedAt: at(hour) }; }; const amountOf = (item) => item.book().cashFlows.find(({ id }) => id === base.cashFlows[0].id).amountCny;
  const cloud = sky(); const old = shelf(oldOf(change(22, '02'))); const one = await device(cloud, { raw: oldOf(change(11, '01')), earlier: old.read }); const first = await one.sync.enable(); const mine = Object.fromEntries(first.conflicts.map(({ key }) => [key, 'mine']));
  Object.assign(old, { text: oldOf(change(33, '03')), version: 'b' }); const next = await one.sync.resolve(mine); assert.equal(next.phase, 'conflict'); assert.ok(next.conflicts.some((item) => item.theirs?.amountCny === 33)); assert.equal(await cloud.text(), '');
  one.at.before = async () => { one.at.before = null; throw new RemoteError('offline'); }; assert.equal((await one.sync.resolve(mine)).phase, 'offline'); assert.equal(amountOf(one), 11); await check(one); assert.equal(amountOf(one), 11); assert.ok(await cloud.text());
  assert.ok((await one.store.history()).some((item) => item.why === 'cloud'), '云端那份留着');
  const other = JSON.stringify({ ...blankSnapshot('x'), version: 5, ledgerInfo: undefined, currentCashCny: 5, currentCashAsOfDate: DAY, cashFlows: [{ id: 'cf_far', date: DAY, type: 'deposit', amountCny: 5, note: '别人的', createdAt: at('01'), updatedAt: at('01') }] });
  const two = await device(sky(), { raw: oldOf(), earlier: shelf(other).read }); await two.sync.enable(); await two.sync.choose('mine'); const copy = (await two.store.history()).find((item) => item.why === 'cloud'); assert.equal((await two.store.peek(copy.revision)).currentCashCny, 5);
});
