/* H2：几台设备之间同步。两边各记各的能合上，改了同一处由用户选，断网接着传，旧版盖不掉新账，公开名单单独授权。全部用合成账本和假的云端 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, differences, GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API, GITHUB_WATCHLIST_CONTENTS_API, NORMAL, PRIVATE_LEDGER_API, START, check, createLocalList, createMemoryBackend, createPrivateRemote, createPublicList, device, edited, equal, lastOf, market, mergeBooks, near, newOperation, pair, readExchange, sameContent, sky, writeExchange } from './sync-kit.mjs';

test('没有开启时什么都不发；开启后先存本机再上传，没有改动不重复上传', async () => {
  const cloud = sky(); const one = await device(cloud); await one.deposit(100); assert.equal((await one.sync.check()).phase, 'off'); assert.deepEqual([one.at.writes, await cloud.text()], [0, '']);
  assert.equal((await one.sync.enable()).phase, 'synced'); await check(one); await check(one); assert.equal(one.at.writes, 1);
  const sent = JSON.parse(await cloud.text()); assert.equal(sent.holdings, undefined); assert.equal(sent.ledger.ledgerInfo.previous, undefined); assert.ok(sameContent(readExchange(await cloud.text()).snapshot, one.book()));
  await one.sync.disable(); await one.deposit(1); assert.equal((await one.sync.check()).phase, 'off'); assert.equal(one.at.writes, 1);
});

test('两边各记各的：都合进来，现金逐笔算清，两台最后一样，再同步也不会多记', async () => {
  const { one, two } = await pair();
  await one.deposit(1000); await one.trade({ shares: '100', price: '20' }); await two.deposit(300, { note: '另一台' }); await two.trade({ symbol: '600036.SH', shares: '10', price: '40' });
  await check(one); await check(two); await check(one); equal(one, two); near(one.cash(), START + 1000 - 2000 + 300 - 400);
  const [head, count] = [one.ledger.head, one.book().trades.length]; for (let turn = 0; turn < 3; turn += 1) { await check(one); await check(two); } assert.deepEqual([one.ledger.head, one.book().trades.length], [head, count]);
  near(one.view().totals.netCny, two.view().totals.netCny); assert.equal(new Set(one.book().revisions.map((item) => item.id)).size, 4);
  // 合过来的那一笔也能撤销，再同步回去
  const undone = await one.ledger.undo(one.book().revisions.find((item) => item.after?.note === '另一台').id); assert.ok(undone.ok, JSON.stringify(undone)); await check(one); await check(two); equal(one, two); near(two.cash(), START + 1000 - 2000 - 400);
});

test('两边买了同一只新股票：只有一个持仓，编号不重', async () => {
  const { one, two } = await pair();
  await one.trade({ symbol: '601398.SH', shares: '100', price: '5' }); await two.trade({ symbol: '601398.SH', shares: '50', price: '6' }); await two.trade({ symbol: '601939.SH', shares: '10', price: '6' });
  await check(one); await check(two); await check(one); equal(one, two); const { holdings } = one.book();
  assert.equal(holdings.filter((item) => item.symbol === '601398.SH').length, 1); assert.equal(new Set(holdings.map((item) => item.localId)).size, holdings.length); assert.equal(one.view().holdings.find((item) => item.symbol === '601398.SH').shares, 150);
});

test('一边删掉、另一边没动过：跟着删，标记留着；删掉最后一笔买卖而另一边又买了，持仓还在', async () => {
  const { one, two } = await pair(); await one.deposit(50); await one.trade({ symbol: '601398.SH', shares: '100', price: '5' }); await check(one); await check(two); const [flow, trade] = [one.book().cashFlows.find((item) => item.amountCny === 50).id, one.book().trades.find((item) => item.symbol === '601398.SH').id];
  assert.ok((await one.ledger.remove('cashFlows', flow)).ok); assert.ok((await one.ledger.remove('trades', trade)).ok); await two.trade({ symbol: '601398.SH', shares: '30', price: '5' }); await check(one); await check(two); await check(one); equal(one, two); assert.equal(two.book().cashFlows.some((item) => item.id === flow), false); assert.ok(two.book().recordTombstones.cashFlowIds.includes(flow)); near(one.cash(), START - 150);
  assert.equal(one.view().holdings.find((item) => item.symbol === '601398.SH').shares, 30); assert.equal(one.book().recordTombstones.holdingSymbols.includes('601398.SH'), false);
});

test('同一笔两边改得不一样：停下来，两边都不动；选了哪边就是哪边，另一边留成副本', async () => {
  for (const side of ['mine', 'theirs']) {
    const { cloud, one, two } = await pair(); await one.trade({ shares: '500', price: '23.84' }); await check(one); await check(two); const { id } = lastOf(one, 'trades').symbol === '600900.SH' ? one.book().trades.find((item) => item.shares === 500) : {};
    const values = (feeCny) => ({ date: DAY, symbol: '600900.SH', side: 'buy', shares: '500', price: '23.84', currency: 'CNY', feeCny, bucket: 'core', note: '' });
    await one.revise('trade', id, values('5')); await two.revise('trade', id, values('8')); await check(one); const before = [await cloud.text(), two.ledger.head];
    const { conflicts } = await check(two, 'conflict'); assert.deepEqual([conflicts.length, conflicts[0].kind, conflicts[0].mine.feeCny, conflicts[0].theirs.feeCny], [1, 'record', 8, 5]); assert.deepEqual([await cloud.text(), two.ledger.head], before);
    const done = await two.sync.resolve({ [conflicts[0].key]: side }); assert.equal(done.phase, 'synced'); await check(one); equal(one, two); const fee = side === 'mine' ? 8 : 5; near(one.cash(), START - 11920 - fee); assert.equal(one.book().trades.find((item) => item.id === id).feeCny, fee);
    const kept = await two.store.history(); const copies = await Promise.all(kept.filter((item) => item.why === (side === 'mine' ? 'cloud' : 'synced')).map((item) => two.store.peek(item.revision))); assert.ok(copies.some((copy) => copy.trades.find((item) => item.id === id).feeCny === (side === 'mine' ? 5 : 8)), '没选的那边要留着'); assert.equal((await two.ledger.copies()).some((item) => item.why === 'cloud'), true);
    assert.equal(two.book().revisions.filter((item) => item.recordId === id).length, 2, '没选的那次改动不留在历史里');
  }
});

test('一边改备注、一边改费用，合在一起；一边删一边改，要选；两边都删，算一次', async () => {
  const { one, two } = await pair(); await one.deposit(500); await one.trade({ shares: '100' }); await one.deposit(60); await check(one); await check(two); const [cashId, tradeId, gone] = [one.book().cashFlows.find((item) => item.amountCny === 500).id, one.book().trades.find((item) => item.shares === 100 && item.price === 20).id, one.book().cashFlows.find((item) => item.amountCny === 60).id];
  const trade = { date: DAY, symbol: '600900.SH', side: 'buy', shares: '100', price: '20', currency: 'CNY', feeCny: '0', bucket: 'core', note: '' };
  await one.revise('trade', tradeId, { ...trade, note: '记一句' }); await two.revise('trade', tradeId, { ...trade, feeCny: '7' }); for (const item of [one, two]) assert.ok((await item.ledger.remove('cashFlows', gone)).ok);
  await check(one); await check(two); await check(one); equal(one, two); const merged = one.book().trades.find((item) => item.id === tradeId); assert.deepEqual([merged.note, merged.feeCny], ['记一句', 7]); near(one.cash(), START + 500 - 2007); assert.equal(one.book().cashFlows.some((item) => item.id === gone), false);
  await one.ledger.remove('cashFlows', cashId); await two.revise('cash', cashId, { date: DAY, type: 'deposit', amountCny: '600', note: '' }); await check(one); const { conflicts } = await check(two, 'conflict'); assert.deepEqual([conflicts[0].kind, conflicts[0].theirs], ['removed', null]);
  assert.equal((await two.sync.resolve({ [conflicts[0].key]: 'theirs' })).phase, 'synced'); await check(one); equal(one, two); assert.equal(two.book().cashFlows.some((item) => item.id === cashId), false); assert.ok(two.book().recordTombstones.cashFlowIds.includes(cashId)); near(two.cash(), START - 2007);
});

test('一边校准了现金，另一边记的照日期算：已经在余额里的不再扣，之后的接着算；撤销校准仍对得上', async () => {
  const { one, two } = await pair(); await two.deposit(10, { date: '2026-08-10' }); // 10:30，另一台还不知道
  await one.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); await check(one); await two.trade({ shares: '100', price: '20' }); await check(two); await check(one); equal(one, two); near(one.cash(), 48000);
  const turn = one.book().revisions.find((item) => item.action === 'calibrate'); const undone = await one.ledger.undo(turn.id); assert.ok(undone.ok, JSON.stringify(undone)); const alone = await device(sky()); await alone.deposit(10, { date: '2026-08-10' }); await alone.trade({ shares: '100', price: '20' }); near(one.cash(), alone.cash(), '撤销校准');
  await check(one); await check(two); equal(one, two);
  await one.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '100', note: '' } }); await two.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '200', note: '' } }); await check(one); const { conflicts } = await check(two, 'conflict'); assert.deepEqual([conflicts[0].kind, conflicts[0].mine.amountCny, conflicts[0].theirs.amountCny], ['cash', 200, 100]); await two.sync.resolve({ [conflicts[0].key]: 'mine' }); await check(one); equal(one, two); near(one.cash(), 200);
});

test('负债两边都改要选，借来的钱跟着选的那边走', async () => {
  for (const side of ['mine', 'theirs']) { const { one, two } = await pair(); const debt = JSON.parse(NORMAL).liabilityCny || 0; await one.submit({ kind: 'liability', values: { date: DAY, amountCny: String(debt + 1000), cash: 'move', note: '' } }); await two.submit({ kind: 'liability', values: { date: DAY, amountCny: String(debt + 500), cash: 'move', note: '' } }); await check(one); const { conflicts } = await check(two, 'conflict'); assert.equal(conflicts[0].kind, 'debt'); await two.sync.resolve({ 'account|liability': side }); await check(one); equal(one, two); const more = side === 'mine' ? 500 : 1000; near(one.book().liabilityCny, debt + more); near(one.cash(), START + more); }
});

test('同一笔股息两边都确认：一样的算一次，不一样的要选', async () => {
  const { one, two } = await pair(); const due = one.view().dividends.items.find((item) => item.status === 'due' || item.status === 'pending'); assert.ok(due); const confirm = (item, amount) => item.submit({ kind: 'receipt', id: due.sourceId, values: { date: DAY, ...(amount ? { amount } : {}) } });
  await confirm(one); await confirm(two); await check(one); await check(two); await check(one); equal(one, two); const own = (item) => item.book().dividendLedger.filter((entry) => entry.symbol === due.symbol && entry.exDate === due.exDate && entry.confirmed); assert.equal(own(one).length, 1); near(one.cash(), START + own(one)[0].netCny); assert.equal(one.book().revisions.length, 1);
  await one.revise('receipt', due.sourceId, { amount: '311' }); await two.revise('receipt', due.sourceId, { amount: '312' }); await check(one); const { conflicts } = await check(two, 'conflict'); await two.sync.resolve({ [conflicts[0].key]: 'mine' }); await check(one); equal(one, two); near(one.cash(), START + 312);
});

test('两台设备各记了一模一样的一笔：问是不是同一笔；选留一笔、选都留，都对得上', async () => {
  for (const [side, count] of [['mine', 1], ['theirs', 1], ['both', 2]]) { const { one, two } = await pair(); await one.deposit(777); await two.deposit(777); await check(one); const { conflicts } = await check(two, 'conflict'); assert.equal(conflicts[0].kind, 'twin'); await two.sync.resolve({ [conflicts[0].key]: side }); await check(one); await check(two); equal(one, two, side); assert.equal(one.book().cashFlows.filter((item) => item.amountCny === 777).length, count); near(one.cash(), START + 777 * count, side); }
});

test('分开都卖得出、合起来卖超了：只让选一边，不会存下卖超的账', async () => {
  const { one, two } = await pair(); const held = one.view().holdings.find((item) => item.symbol === '600900.SH').shares; const most = String(held - 100);
  await one.trade({ side: 'sell', shares: most, price: '20' }); await two.trade({ side: 'sell', shares: most, price: '21' }); await check(one); const { conflicts } = await check(two, 'conflict'); assert.equal(conflicts[0].kind, 'oversold'); await two.sync.resolve({ [conflicts[0].key]: 'mine' }); await check(one); equal(one, two); assert.equal(one.view().holdings.find((item) => item.symbol === '600900.SH').shares, 100); near(one.cash(), START + (held - 100) * 21);
});

test('断网照常记；上传时断了、答复没收到、云端刚好又变了，都只记一次', async () => {
  const { cloud, one, two } = await pair(); one.at.online = false; await one.deposit(100); assert.equal((await one.sync.check()).phase, 'offline'); near(one.cash(), START + 100); one.at.online = true;
  one.at.lose = true; assert.equal((await one.sync.check()).phase, 'offline'); await check(one); assert.equal(readExchange(await cloud.text()).snapshot.cashFlows.filter((item) => item.amountCny === 100).length, 1);
  await one.deposit(20); await two.deposit(3); one.at.before = async () => { one.at.before = null; await two.sync.check(); }; await check(one); await check(two); await check(one); equal(one, two); near(one.cash(), START + 123); assert.equal(one.book().cashFlows.length, two.book().cashFlows.length);
  // 上传途中又记了一笔，下一次接着传
  await one.deposit(4); one.at.before = async () => { one.at.before = null; await one.deposit(5); }; assert.equal((await one.sync.check()).phase, 'pending'); await check(one); await check(two); equal(one, two); near(two.cash(), START + 132);
});

test('退回早先一份以后不会悄悄删掉或盖回去，要用户说用哪边；两边都留得住', async () => {
  for (const side of ['mine', 'theirs']) {
    const { cloud, one, two } = await pair(); await one.deposit(100); await check(one); const early = one.ledger.head; await one.deposit(23); await check(one); await check(two); assert.ok((await one.ledger.swapBack(early)).ok); const before = await cloud.text(); const status = await check(one, 'books'); assert.equal(await cloud.text(), before); assert.deepEqual([status.gap.more, status.gap.less], [1, 0]);
    assert.equal((await one.sync.choose(side)).phase, 'synced'); await check(two); equal(one, two); near(two.cash(), START + (side === 'mine' ? 100 : 123)); const copies = await Promise.all((await one.ledger.copies()).map((item) => one.ledger.copy(item.revision))); assert.ok(copies.some((copy) => Math.abs(copy.currentCashCny - START - (side === 'mine' ? 123 : 100)) < 0.005));
  }
});

test('新设备上空账直接换成云端的；两本不同的账不合在一起；整份换了账，另一台没有新记的跟着换', async () => {
  const { cloud, one } = await pair(); const fresh = await device(cloud, { raw: null }); assert.equal((await fresh.sync.enable()).phase, 'synced'); equal(fresh, one);
  const other = await device(cloud, { raw: null }); await other.ledger.begin({ date: DAY, symbols: '', cash: '5', debt: '0' }, { op: newOperation() }); assert.equal((await other.sync.enable()).phase, 'books'); assert.equal(other.cash(), 5); assert.equal((await other.sync.choose('mine')).phase, 'synced'); assert.equal(readExchange(await cloud.text()).snapshot.currentCashCny, 5);
  await one.deposit(9); assert.equal((await one.sync.check()).phase, 'books', '自己又记过的要问'); await check(fresh); equal(fresh, other); assert.ok(fresh.ledger.previous, '换得回来');
});

test('云端由更新的版本保存，或读不出来：不覆盖；旧版的文件写到了这里，也不当成删除', async () => {
  const { cloud, one } = await pair(); const good = await cloud.text(); await one.deposit(1);
  for (const [text, phase] of [[JSON.stringify({ ...JSON.parse(good), format: 9 }), 'future'], [good.slice(0, 900), 'broken'], ['', 'broken']]) { await cloud.put(text); await check(one, phase); assert.equal(await cloud.text(), text); }
  assert.equal((await one.sync.choose('mine')).phase, 'synced'); await cloud.put(edited(JSON.parse(NORMAL), (item) => { item.liabilityCny = 777; }) && JSON.stringify({ ...JSON.parse(NORMAL), liabilityCny: 777 })); await check(one, 'books'); assert.equal((await one.sync.choose('mine')).phase, 'synced'); assert.equal(one.book().revisions.length, 1);
  await cloud.put(JSON.stringify({ ...JSON.parse(NORMAL), currentCashCny: one.cash(), cashFlows: one.book().cashFlows })); await check(one); assert.ok(readExchange(await cloud.text()).snapshot.revisions, '旧版写的内容这边都有，直接换回新账');
});

test('旧版在同一台设备上又改过：自动并进来，只并一次；改了同一处要选', async () => {
  const cloud = sky(); const one = await device(cloud); await one.sync.check(); await one.deposit(100); const old = JSON.parse(NORMAL);
  one.at.raw = JSON.stringify({ ...old, currentCashCny: START + 40, cashFlows: [{ id: 'cf_old1', date: DAY, type: 'deposit', amountCny: 40, note: '', cashTrackedCny: 40, createdAt: `${DAY}T03:00:00.000Z`, updatedAt: `${DAY}T03:00:00.000Z` }, ...old.cashFlows] });
  await one.sync.check(); near(one.cash(), START + 140); assert.equal((await one.store.read()).legacyChanged, false); assert.equal(one.book().revisions.length, 1); const { head } = one.ledger; await one.sync.check(); assert.equal(one.ledger.head, head);
  const [trade] = old.trades; await one.revise('trade', trade.id, { note: '新版改', price: String(trade.price + 1), date: trade.date, symbol: trade.symbol, side: trade.side, shares: String(trade.shares), currency: trade.currency || 'CNY', fxRate: String(trade.fxRate || 1), feeCny: String(trade.feeCny || 0), bucket: trade.bucket || 'core' });
  const now = JSON.parse(one.at.raw); now.trades[0] = { ...trade, price: trade.price + 2, updatedAt: `${DAY}T04:00:00.000Z` }; one.at.raw = JSON.stringify(now); const status = await one.sync.check(); assert.deepEqual([status.phase, status.source, status.conflicts.length], ['conflict', 'legacy', 1]);
  await one.sync.resolve({ [status.conflicts[0].key]: 'theirs' }); near(one.book().trades.find((item) => item.id === trade.id).price, trade.price + 2); assert.equal((await one.store.read()).legacyChanged, false);
});

/* ── 旧端和授权 ── */
function github(files, { repo = 200 } = {}) {
  const calls = []; let count = 0; const of = (value) => ({ sha: `sha${count += 1}`, value }); const held = Object.fromEntries(Object.entries(files).map(([url, value]) => [url, of(value)]));
  const answer = (status, body) => new Response(JSON.stringify(body), { status });
  const fetch = async (url, options = {}) => {
    const method = options.method || 'GET'; calls.push({ url: String(url), method, auth: options.headers?.Authorization || '', body: options.body ? JSON.parse(options.body) : null });
    if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return answer(repo, {}); if (url.includes('/git/blobs/')) { const found = Object.values(held).find((item) => url.endsWith(item.sha)); return answer(200, { content: Buffer.from(found.value).toString('base64') }); }
    const file = held[url]; if (method === 'GET') return file ? answer(200, file.value.length > 1e6 ? { sha: file.sha, content: '', encoding: 'none', size: file.value.length } : { sha: file.sha, encoding: 'base64', content: Buffer.from(file.value).toString('base64').replace(/(.{60})/g, '$1\n') }) : answer(404, {});
    const { sha, content } = JSON.parse(options.body); if (file && !sha) return answer(422, {}); if (file && sha !== file.sha) return answer(409, {}); held[url] = of(Buffer.from(content, 'base64').toString()); return answer(200, { content: { sha: held[url].sha } });
  };
  return { fetch, calls, held };
}

test('私有仓：带着读到的版本写，对不上就拒绝；没有权限、断网、忙，各说各的；大文件也读得出', async () => {
  const hub = github({}); const remote = createPrivateRemote({ token: () => 'secret-a', fetch: hub.fetch }); assert.equal(await remote.read(), null); const first = await remote.write('甲', ''); assert.deepEqual(await remote.read(), { version: first, text: '甲' }); await assert.rejects(remote.write('乙', ''), { kind: 'changed' }); await assert.rejects(remote.write('乙', 'sha_old'), { kind: 'changed' }); const second = await remote.write('乙'.repeat(900000), first); const big = await remote.read(); assert.deepEqual([big.version, big.text.length], [second, 900000]);
  assert.ok(hub.calls.every(({ url }) => !url.includes('secret') && !url.includes('portfolio.json') && !url.includes('watchlist') && !url.includes('dispatches')));
  await assert.rejects(createPrivateRemote({ token: () => 'x', fetch: github({}, { repo: 404 }).fetch }).read(), { kind: 'denied' }); for (const [status, kind] of [[401, 'denied'], [403, 'denied'], [500, 'busy'], [429, 'busy'], [422, 'refused']]) await assert.rejects(createPrivateRemote({ token: () => 'x', fetch: async () => new Response('{}', { status }) }).read(), { kind });
  await assert.rejects(createPrivateRemote({ token: () => 'x', fetch: async () => { throw new TypeError('x'); } }).read(), { kind: 'offline' }); await assert.rejects(createPrivateRemote({ token: () => 'x', timeout: 20, fetch: (url, { signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('停'))); }) }).read(), { kind: 'offline' });
  assert.throws(() => createPrivateRemote({ token: () => 'x', url: GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API }));
});

test('同步私账全程只碰那一个文件；公开名单只在用户点了以后发，只带点过的代码，用自己的授权', async () => {
  const hub = github({ [GITHUB_WATCHLIST_CONTENTS_API]: JSON.stringify({ note: '原有', symbols: ['600900.SH'] }) }); const one = await device(null, { remote: createPrivateRemote({ token: () => 'private', fetch: hub.fetch }) }); await one.sync.enable(); await one.trade({ symbol: '601939.SH' }); await check(one);
  assert.deepEqual([...new Set(hub.calls.map(({ url }) => url))].sort(), [PRIVATE_LEDGER_API, PRIVATE_LEDGER_API.split('/contents/')[0]].sort()); assert.ok(hub.calls.every(({ auth }) => auth === 'Bearer private')); hub.calls.length = 0;
  const list = createPublicList({ token: () => 'public', fetch: hub.fetch }); assert.deepEqual(await list.read(), ['600900.SH']); assert.ok(hub.calls.every(({ method }) => method === 'GET')); await list.publish(['601939.sh', '600900.SH']); const sent = JSON.parse(hub.held[GITHUB_WATCHLIST_CONTENTS_API].value); assert.deepEqual(sent, { note: '原有', symbols: ['600900.SH', '601939.SH'] }); assert.ok(hub.calls.every(({ url, auth }) => url === GITHUB_WATCHLIST_CONTENTS_API && auth === 'Bearer public')); const count = hub.calls.length; await list.publish(['600900.SH']); assert.deepEqual(hub.calls.slice(count).map(({ method }) => method), ['GET'], '已经公开的不再写');
  const local = createLocalList({ backend: createMemoryBackend(), known: () => ['A'] }); await local.publish(['B']); assert.deepEqual(await local.read(), ['A', 'B']);
});

test('旧账本的入口不收新格式；更早的 Python 版会当成空账写回去，这边认得出，不采用、不删账', async () => {
  const { settlePortfolio } = await import('../../scripts/settle_private_portfolio.mjs'); const one = await device(sky()); const file = JSON.parse(writeExchange(one.book())); assert.throws(() => settlePortfolio(file, {}, DAY), /holdings missing/); assert.equal(Array.isArray(file.holdings) || Array.isArray(file.positions) || Boolean(file.state), false, '旧版只认最外层的持仓');
  // 现在的 Python 版会先拒绝（见 settle.test.mjs）。这里跳过那一步，照以前的做法处理一遍新格式的文件
  const { execFileSync } = await import('node:child_process'); const code = "import sys, json; sys.path.insert(0, 'scripts'); import settle_private_portfolio as s; sys.stdout.write(json.dumps(s.normalize_snapshot(json.loads(sys.stdin.buffer.read().decode('utf-8')))))";
  const { cloud, one: first, two } = await pair(); const written = execFileSync('python', ['-c', code], { input: await cloud.text(), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }).toString(); assert.deepEqual(JSON.parse(written).holdings, []); await cloud.put(written);
  const kept = JSON.stringify(first.book()); await check(first, 'books'); await two.deposit(5); await check(two, 'books'); assert.equal(JSON.stringify(first.book()), kept); const fresh = await device(cloud, { raw: null }); assert.equal((await fresh.sync.enable()).phase, 'books', '空的新设备也不采用');
  assert.equal((await two.sync.choose('mine')).phase, 'synced'); await check(first); equal(first, two); near(first.cash(), START + 5);
});

test('合并不改传进来的两份；和先后无关，两台各自合出来的内容一样', async () => {
  const { one, two } = await pair(); const base = structuredClone(one.book()); await one.deposit(10); await one.trade({}); await two.deposit(20); await two.trade({ symbol: '600036.SH', shares: '5', price: '40' }); const [left, right] = [one.book(), two.book()]; const texts = [left, right].map((item) => JSON.stringify(item)); const options = { market, today: new Date(`${DAY}T12:00:00`) };
  const [a, b] = [mergeBooks(base, left, right, options), mergeBooks(base, right, left, options)]; assert.ok(a.snapshot && b.snapshot, JSON.stringify([a.stuck, b.stuck])); assert.ok(sameContent(a.snapshot, b.snapshot)); assert.deepEqual([left, right].map((item) => JSON.stringify(item)), texts);
});

test('校准过现金，不说成每一笔都改过', async () => {
  const one = await device(sky()); await one.deposit(5); const before = one.book(); await one.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '9', note: '' } }); assert.deepEqual(differences(before, one.book()), { more: 0, less: 0, changed: 0, balances: true });
});

test('两边校准成一样的只留一次；校准时已经在余额里的，另一边改金额不再动现金', async () => {
  const { one, two } = await pair(); await one.deposit(40, { date: '2026-08-10' }); await check(one); await check(two); const { id } = one.book().cashFlows.find((item) => item.amountCny === 40);
  const balance = (item) => item.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '500', note: '' } }); await balance(one); await balance(two); await check(one); await check(two); await check(one); equal(one, two); assert.equal(one.book().revisions.filter((item) => item.action === 'calibrate').length, 1); near(one.cash(), 500);
  await one.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '600', note: '' } }); await two.revise('cash', id, { date: DAY, type: 'deposit', amountCny: '70', note: '' }); await check(one); await check(two); await check(one); equal(one, two); near(one.cash(), 600);
});

test('校准以前另一台记的：撤销校准后仍算进去；校准以后记的：改到以前的日期就不再算', async () => {
  const { one, two } = await pair(); await one.deposit(10, { date: '2026-08-10' }); await two.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); await check(one); await check(two); near(two.cash(), 50000); const turn = two.book().revisions.find((item) => item.action === 'calibrate'); assert.ok((await two.ledger.undo(turn.id)).ok); near(two.cash(), START + 10);
  const again = await pair(); const alone = await device(sky()); const run = async (first, second) => { await first.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '100', note: '' } }); const { recordId } = await second.deposit(30); if (first !== second) { await check(first); await check(second); } await second.revise('cash', recordId, { date: '2026-08-10', type: 'deposit', amountCny: '30', note: '' }); return second.cash(); };
  near(await run(again.one, again.two), await run(alone, alone));
});

test('两边各买了不同的新股票，内部编号不撞；同一轮打新两边各卖一次，都留下', async () => {
  const { one, two } = await pair(); await one.trade({ symbol: '601398.SH', price: '5' }); await two.trade({ symbol: '601939.SH', price: '6' }); await check(one); await check(two); await check(one); const ids = one.book().holdings.map((item) => item.localId); assert.equal(new Set(ids).size, ids.length); assert.ok(one.book().nextId > Math.max(...ids));
  const { recordId } = await one.submit({ kind: 'ipo', values: { name: '示例新股', date: DAY, shares: '1000', price: '3', feeCny: '0', note: '' } }); await check(one); await check(two); const before = one.cash(); const sell = (item, shares) => item.submit({ kind: 'ipoSell', round: recordId, values: { date: DAY, shares, price: '5', feeCny: '0' } });
  await sell(one, '300'); await sell(two, '200'); await check(one); await check(two); await check(one); equal(one, two); assert.deepEqual(one.book().ipoRounds.find((item) => item.id === recordId).sells.map((item) => item.shares).sort(), [200, 300]); near(one.cash(), before + 2500);
  await sell(one, '400'); await sell(two, '450'); await check(one); assert.equal((await check(two, 'conflict')).conflicts[0].kind, 'oversold');
});

test('没到账的派息按合起来的持股重算', async () => {
  const { one, two } = await pair(); const waiting = one.book().dividendLedger.find((item) => !item.confirmed && item.confidence !== 'manual' && item.sharesSource !== 'manual'); assert.ok(waiting); const alone = await device(sky()); const early = '2026-01-05';
  await one.trade({ symbol: waiting.symbol, date: early, shares: '100' }); await two.trade({ symbol: waiting.symbol, date: early, shares: '70' }); await check(one); await check(two); await check(one); equal(one, two); await alone.trade({ symbol: waiting.symbol, date: early, shares: '100' }); await alone.trade({ symbol: waiting.symbol, date: early, shares: '70' });
  const own = (item) => { const found = item.book().dividendLedger.find((entry) => entry.id === waiting.id); return [found.shares, found.netCny]; }; assert.deepEqual(own(one), own(alone)); assert.equal(own(one)[0], waiting.shares + 170);
});

test('没有新改动的设备只跟上，不因自己的行情不同又传一遍', async () => {
  const { one, two } = await pair(); two.at.market = { ...market, quotes: Object.fromEntries(Object.entries(market.quotes).map(([symbol, quote]) => [symbol, { ...quote, price: quote.price * 1.1 }])) }; await one.deposit(5); await check(one); const { writes } = two.at; await check(two); await check(one); assert.equal(two.at.writes, writes); equal(one, two);
});

test('删掉又恢复的，删除标记不会从另一边回来', async () => {
  const { one, two } = await pair(); const { recordId } = await one.deposit(5); const gone = await one.ledger.remove('cashFlows', recordId); await check(one); await check(two); assert.ok((await one.ledger.undo(gone.revision.id)).ok); await two.deposit(6); await check(one); await check(two); await check(one); equal(one, two); assert.equal(one.book().recordTombstones.cashFlowIds.includes(recordId), false); near(one.cash(), START + 11);
});

test('选的时候云端又变了：先前的选择不套在没看过的内容上', async () => {
  const { one, two } = await pair(); const { recordId } = await one.deposit(100); await check(one); await check(two); const revise = (item, amountCny) => item.revise('cash', recordId, { date: DAY, type: 'deposit', amountCny, note: '' }); await revise(one, '110'); await revise(two, '120'); await check(one); const { conflicts } = await check(two, 'conflict'); await revise(one, '115'); await check(one);
  const status = await two.sync.resolve({ [conflicts[0].key]: 'mine' }); assert.deepEqual([status.phase, status.conflicts[0].theirs.amountCny], ['conflict', 115]); assert.equal((await two.sync.resolve({ [conflicts[0].key]: 'mine' })).phase, 'synced'); await check(one); near(one.cash(), START + 120);
});

test('留云端副本以后写到一半断了：用着的还是原来那份；重来一次就好', async () => {
  const { one, two } = await pair(); const { recordId } = await one.deposit(100); await check(one); await check(two); const revise = (item, amountCny) => item.revise('cash', recordId, { date: DAY, type: 'deposit', amountCny, note: '' }); await revise(one, '110'); await revise(two, '120'); await check(one); const { conflicts } = await check(two, 'conflict'); const { active } = await two.store.read();
  const { run } = two.at.backend; let commits = 0; two.at.backend.run = (mode, work) => run(mode, (tx) => work({ ...tx, put: (table, key, value) => { if (table === 'commits' && Number.isInteger(value?.revision) && value.revision > active && (commits += 1) > 1) throw new Error('断了'); return tx.put(table, key, value); } }));
  await two.sync.resolve({ [conflicts[0].key]: 'theirs' }); two.at.backend.run = run; const now = await two.store.read(); assert.deepEqual([now.active, now.head > active, now.status], [active, true, 'ok']); near(now.snapshot.currentCashCny, START + 120); assert.equal((await two.ledger.copies()).some((item) => item.revision === active), false);
  await check(two, 'conflict'); assert.equal((await two.sync.resolve({ [conflicts[0].key]: 'theirs' })).phase, 'synced'); near(two.cash(), START + 110);
});

test('云端那份本来就有的瑕疵不挡同步；导入一份早先的文件后要问用哪边', async () => {
  const { cloud, one, two } = await pair(); await cloud.put(writeExchange(edited(readExchange(await cloud.text()).snapshot, (item) => { item.trades[0].bucket = 'odd'; item.trades[0].note = '改过'; }))); await check(two); assert.equal(two.book().trades.some((item) => item.bucket === 'odd'), true); await check(one);
  const early = structuredClone(one.book()); await one.deposit(5); await check(one); assert.ok((await one.ledger.adopt(early, { op: newOperation() })).ok); const before = await cloud.text(); await check(one, 'books'); assert.equal(await cloud.text(), before);
});
