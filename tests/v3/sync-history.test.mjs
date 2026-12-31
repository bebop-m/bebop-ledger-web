/* H2 整改：旧备份、丢了共同基准时，删掉的不会回来（H2-01）；上传途中换了账，不会盖掉云端（H2-02） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, NORMAL, START, check, device, edited, equal, market, mergeBooks, near, newOperation, pair, readExchange, sky, writeExchange } from './sync-kit.mjs';

const MARKS = { trades: 'tradeIds', cashFlows: 'cashFlowIds', ipoRounds: 'ipoRoundIds' };
const keyOf = (family, item) => (family === 'yearlyManual' ? String(item.year) : family === 'dividendLedger' ? item.sourceId : item.id);
const ipo = { name: '新股', date: DAY, shares: '100', price: '3', feeCny: '0', note: '' };
const FAMILIES = {
  cashFlows: { add: (item) => item.deposit(357), edit: (item, id) => item.revise('cash', id, { date: DAY, type: 'deposit', amountCny: '400', note: '' }) },
  trades: { add: (item) => item.trade({ symbol: '601398.SH', shares: '5', price: '10' }), edit: (item, id) => item.revise('trade', id, { date: DAY, symbol: '601398.SH', side: 'buy', shares: '6', price: '10', currency: 'CNY', feeCny: '0', bucket: 'core', note: '' }) },
  ipoRounds: { add: (item) => item.submit({ kind: 'ipo', values: ipo }), edit: (item, id) => item.revise('ipo', id, { ...ipo, shares: '200' }) },
  dividendLedger: { add: (item) => { const due = item.view().dividends.items.find((one) => one.status === 'due'); return item.submit({ kind: 'receipt', id: due.sourceId, values: { date: DAY } }); }, edit: (item, id) => item.revise('receipt', id, { amount: '311' }) },
  yearlyManual: { add: (item) => item.submit({ kind: 'yearly', id: '2019', values: { inflow: '5000' } }), edit: (item, id) => item.submit({ kind: 'yearly', id, values: { inflow: '6000' } }) }
};
const has = (book, family, id) => (book[family] || []).some((item) => keyOf(family, item) === id);
const marked = (book, family, id) => (family === 'dividendLedger' ? book.dividendLedgerTombstones.some((item) => item.sourceId === id) : MARKS[family] ? Boolean(book.recordTombstones?.[MARKS[family]]?.includes(id)) : false);
const cloudBook = async (cloud) => readExchange(await cloud.text()).snapshot;
const remove = async (item, family, id) => { const answer = await item.ledger.remove(family, id); assert.ok(answer.ok, JSON.stringify(answer)); return answer.revision; };
const adopt = async (cloud, text) => { const item = await device(cloud, { raw: null, minutes: 60 }); assert.ok((await item.ledger.adopt(readExchange(text).snapshot, { op: newOperation() })).ok); return item; };
const forget = (item) => item.notes.set('cloud', null);
const settle = async (...list) => { for (let turn = 0; turn < 2; turn += 1) for (const item of list) await check(item); };
/* 两台都有这一笔。saved 是删以前存的文件 */
async function shared(family) { const kit = await pair(); const { recordId: id } = await FAMILIES[family].add(kit.one); await check(kit.one); await check(kit.two); return { ...kit, id, saved: kit.two.ledger.backupText() }; }

for (const family of Object.keys(FAMILIES)) {
  test(`${family}：删掉以后导入旧备份，或丢了共同的那份，都跟着删，余额对得上`, async () => {
    for (const scenario of ['import', 'lost-cloud', 'lost-local']) {
      const { cloud, one, two, id, saved } = await shared(family); const deleted = scenario === 'lost-local' ? two : one;
      await remove(deleted, family, id); const [cash, isMarked] = [deleted.cash(), marked(deleted.book(), family, id)]; if (deleted === one) await check(one);
      const joining = scenario === 'import' ? await adopt(cloud, saved) : two; if (scenario !== 'import') await forget(two); else assert.ok(has(joining.book(), family, id));
      const status = scenario === 'import' ? await joining.sync.enable() : await joining.sync.check(); assert.equal(status.phase, 'synced', scenario);
      await settle(one, joining); equal(one, joining, scenario);
      for (const book of [await cloudBook(cloud), one.book(), joining.book()]) { assert.equal(has(book, family, id), false, scenario); assert.equal(marked(book, family, id), isMarked, scenario); near(book.currentCashCny, cash, scenario); assert.equal(new Set(book.revisions.map((item) => item.id)).size, 2, scenario); }
    }
  });
  test(`${family}：删了又撤销，没有共同的那份也认得出是要留下，标记去掉`, async () => {
    for (const late of [false, true]) {
      const { cloud, one, two, id } = await shared(family); const cash = one.cash(); const gone = await remove(one, family, id); await check(one); await check(two); assert.equal(has(two.book(), family, id), false);
      const undone = await one.ledger.undo(gone.id); assert.ok(undone.ok, JSON.stringify(undone)); if (late) await check(one);
      await forget(late ? two : one); await settle(...(late ? [two, one] : [one, two])); equal(one, two);
      for (const book of [await cloudBook(cloud), two.book()]) { assert.ok(has(book, family, id)); assert.equal(marked(book, family, id), false); near(book.currentCashCny, cash); }
      // 之后再删一次，仍然删得掉
      await remove(two, family, id); await check(two); await forget(one); await check(one); equal(one, two); assert.equal(has(one.book(), family, id), false);
    }
  });
  test(`${family}：一边删、一边改，没有共同的那份就停下来选，选哪边都不自相矛盾`, async () => {
    for (const side of ['mine', 'theirs']) {
      const { cloud, one, two, id } = await shared(family); await remove(one, family, id); await FAMILIES[family].edit(two, id); await check(one); await forget(two); const before = [await cloud.text(), two.ledger.head]; const expected = side === 'mine' ? two.cash() : one.cash();
      const { conflicts } = await check(two, 'conflict'); assert.deepEqual([conflicts.length, conflicts[0].kind, conflicts[0].theirs], [1, 'removed', null]); assert.deepEqual([await cloud.text(), two.ledger.head], before);
      assert.equal((await two.sync.resolve({ [conflicts[0].key]: side })).phase, 'synced'); await settle(one, two); equal(one, two); assert.equal(has(one.book(), family, id), side === 'mine'); if (side === 'mine') assert.equal(marked(one.book(), family, id), false); near(one.cash(), expected);
    }
  });
}

test('旧备份里的一笔后来改过：用改过的，不问；备份以后各自又记的都在', async () => {
  const { cloud, one, id, saved } = await shared('cashFlows'); await FAMILIES.cashFlows.edit(one, id); await one.deposit(8); await check(one);
  const joining = await adopt(cloud, saved); await joining.trade({ shares: '10', price: '20' }); assert.equal((await joining.sync.enable()).phase, 'synced'); await settle(one, joining); equal(one, joining); near(one.cash(), START + 400 + 8 - 200); assert.equal(one.book().cashFlows.find((item) => item.id === id).amountCny, 400);
});

test('打新删掉的一次卖出，不会从旧备份里回来；同一轮另一边又改过的，停下来选', async () => {
  const { cloud, one, two, id } = await shared('ipoRounds'); const sold = await one.submit({ kind: 'ipoSell', round: id, values: { date: DAY, shares: '40', price: '5', feeCny: '0', note: '' } }); await check(one); await check(two); const saved = one.ledger.backupText(); const leg = sold.after.sells[0].id;
  const answer = await one.ledger.remove('ipoRounds', id, undefined, leg); assert.ok(answer.ok, JSON.stringify(answer)); const cash = one.cash(); await check(one); const joining = await adopt(cloud, saved); assert.equal((await joining.sync.enable()).phase, 'synced'); equal(one, joining); near(joining.cash(), cash); assert.equal(joining.book().ipoRounds.find((item) => item.id === id).sells.length, 0);
  await two.revise('ipo', id, { ...ipo, note: '记一句' }); await forget(two); const before = await cloud.text(); await check(two, 'conflict'); assert.equal(await cloud.text(), before);
});

test('传上去了却没收到答复，另一台接着删掉了：跟着删，不再记回去', async () => {
  const { cloud, one, two } = await pair(); const { recordId: id } = await one.deposit(357); one.at.lose = true; assert.equal((await one.sync.check()).phase, 'offline'); await check(two); assert.ok(has(two.book(), 'cashFlows', id)); await remove(two, 'cashFlows', id); await check(two); await check(one); equal(one, two); near(one.cash(), START); assert.equal(has(await cloudBook(cloud), 'cashFlows', id), false);
});

test('旧版删的只有标记、没有历史：没再动过的跟着删，另一边又改过的要选', async () => {
  for (const touched of [false, true]) {
    const old = JSON.parse(NORMAL); const [flow] = old.cashFlows; const { cloud, one, two } = await pair();
    await cloud.put(writeExchange(edited(one.book(), (book) => { book.cashFlows = book.cashFlows.filter((item) => item.id !== flow.id); book.recordTombstones = { ...book.recordTombstones, cashFlowIds: [...(book.recordTombstones?.cashFlowIds || []), flow.id] }; book.currentCashCny -= flow.amountCny; })));
    if (touched) await two.revise('cash', flow.id, { date: flow.date, type: flow.type, amountCny: String(flow.amountCny + 1), note: '' }); await forget(two); const before = await cloud.text();
    if (touched) { await check(two, 'conflict'); assert.equal(await cloud.text(), before); } else { await check(two); assert.equal(has(two.book(), 'cashFlows', flow.id), false); assert.ok(marked(two.book(), 'cashFlows', flow.id)); }
  }
});

test('删掉又照样记了一笔新的：旧备份接上时只留新的，不问是不是同一笔', async () => {
  const { cloud, one, id, saved } = await shared('trades'); await remove(one, 'trades', id); const fresh = await FAMILIES.trades.add(one); await check(one); const joining = await adopt(cloud, saved); assert.equal((await joining.sync.enable()).phase, 'synced'); await settle(one, joining); equal(one, joining); near(one.cash(), START - 50);
  const own = one.book().trades.filter((item) => item.symbol === '601398.SH'); assert.deepEqual(own.map((item) => item.id), [fresh.recordId]); assert.equal(one.book().holdings.filter((item) => item.symbol === '601398.SH').length, 1); assert.equal(one.book().recordTombstones.holdingSymbols.includes('601398.SH'), false);
});

test('最后一笔买卖删掉、持仓也撤了：旧备份接上时持仓不回来', async () => {
  const { cloud, one, id, saved } = await shared('trades'); await remove(one, 'trades', id); await check(one); const joining = await adopt(cloud, saved); await joining.sync.enable(); for (const book of [joining.book(), await cloudBook(cloud)]) { assert.equal(book.holdings.some((item) => item.symbol === '601398.SH'), false); assert.ok(book.recordTombstones.holdingSymbols.includes('601398.SH')); }
});

/* ── 直接合两份，没有共同的那份 ── */
const join = (mine, theirs) => mergeBooks(null, mine, theirs, { market, today: new Date(`${DAY}T12:00:00`) });

test('一边删掉，另一边改过又撤回原样：两边都动过，仍由用户选', async () => {
  const { one, two, id } = await shared('cashFlows'); await remove(one, 'cashFlows', id); const changed = await FAMILIES.cashFlows.edit(two, id); assert.ok((await two.ledger.undo(changed.id)).ok);
  for (const [mine, theirs] of [[one, two], [two, one]]) assert.equal(join(mine.book(), theirs.book()).conflicts?.[0].kind, 'removed');
});

test('另一边没有这一笔，却说不出是删的：留着，不当成删除', async () => {
  const { one, two, id } = await shared('yearlyManual'); const missing = edited(two.book(), (book) => { book.yearlyManual = book.yearlyManual.filter((item) => String(item.year) !== id); });
  for (const { snapshot } of [join(one.book(), missing), join(missing, one.book())]) assert.ok(has(snapshot, 'yearlyManual', id));
});

test('已到账的股息和旧的忽略标记本来就并存的，照样留着', async () => {
  const { one, two, id } = await shared('dividendLedger'); const ignore = (book) => { book.dividendLedgerIgnored = [...book.dividendLedgerIgnored, id]; book.revisions = []; };
  const [kept, without] = [edited(one.book(), ignore), edited(two.book(), (book) => { ignore(book); const [item] = book.dividendLedger.filter((entry) => entry.sourceId === id); book.dividendLedger = book.dividendLedger.filter((entry) => entry !== item); book.currentCashCny -= item.cashTrackedCny; })];
  const { snapshot, conflicts } = join(kept, without); assert.equal(conflicts, undefined); assert.ok(has(snapshot, 'dividendLedger', id)); near(snapshot.currentCashCny, one.cash());
});

test('旧备份那台的时钟快了很多，撤掉的持仓也不会当成买回来的', async () => {
  const { one, id, saved } = await shared('trades'); await remove(one, 'trades', id); const old = edited(readExchange(saved).snapshot, (book) => { book.holdings.find((item) => item.symbol === '601398.SH').updatedAt = '2030-01-01T00:00:00.000Z'; });
  for (const { snapshot } of [join(old, one.book()), join(one.book(), old)]) { assert.equal(snapshot.holdings.some((item) => item.symbol === '601398.SH'), false); assert.ok(snapshot.recordTombstones.holdingSymbols.includes('601398.SH')); }
});

test('没收到上传的答复又改了一次：几次改动都留在历史里', async () => {
  const { one, two, id } = await shared('cashFlows'); await FAMILIES.cashFlows.edit(one, id); one.at.lose = true; assert.equal((await one.sync.check()).phase, 'offline'); await one.revise('cash', id, { date: DAY, type: 'deposit', amountCny: '500', note: '' }); await check(one); await check(two); equal(one, two); near(two.cash(), START + 500); assert.equal(two.book().revisions.filter((item) => item.recordId === id).length, 3);
});

test('更早的一笔撤销以后，记账起点跟着退回，旧的那份不会把它拉回去', async () => {
  const cloud = sky(); const one = await device(cloud, { raw: null }); await one.ledger.begin({ date: '2026-01-05', symbols: '', cash: '100000', debt: '0' }, { op: newOperation() }); await one.trade({ date: '2026-06-01', shares: '10' }); const early = await one.trade({ date: '2025-12-01', shares: '20' }); const old = structuredClone(one.book()); assert.ok((await one.ledger.undo(early.id)).ok);
  assert.notEqual(old.positionOpeningDate, one.book().positionOpeningDate); for (const { snapshot } of [join(old, one.book()), join(one.book(), old)]) assert.equal(snapshot.positionOpeningDate, one.book().positionOpeningDate);
});

test('两台各买了同样多，估算的派息碰巧一样：合起来按总股数算', async () => {
  const { one, two } = await pair(); await one.trade({ date: '2026-06-15', shares: '100', price: '20' }); await two.trade({ date: '2026-06-15', shares: '100', price: '21' }); const alone = await device(sky()); await alone.trade({ date: '2026-06-15', shares: '100', price: '20' }); await alone.trade({ date: '2026-06-15', shares: '100', price: '21' });
  const paid = (book) => book.dividendLedger.filter((item) => item.symbol === '600900.SH' && !item.confirmed).map((item) => [item.exDate, item.shares, item.netCny]); assert.ok(paid(one.book()).length); assert.deepEqual(paid(join(one.book(), two.book()).snapshot), paid(alone.book()));
});

/* ── 上传途中换账 ── */
const SWAPS = {
  恢复: { cash: START + 100, run: async (item, { early }) => (await item.ledger.swapBack(early)).ok },
  导入: { cash: START + 100, run: async (item, { backup }) => (await item.ledger.adopt(readExchange(backup).snapshot, { op: newOperation() })).ok },
  新建: { cash: 5, run: async (item) => (await item.ledger.begin({ date: DAY, symbols: '', cash: '5', debt: '0' }, { op: newOperation() })).ok }
};
/* 换账落在哪一刻：读云端时、合并排着队时、合并写进本机以后记基准时、上传时、上传以后记基准时 */
const MOMENTS = {
  读云端时: (item, act) => { const { get } = item.notes; item.notes.get = async (key) => { const value = await get(key); if (key === 'cloud') { item.notes.get = get; await act(); } return value; }; },
  排队合并时: (item, act) => { const { get } = item.notes; item.notes.get = async (key) => { const value = await get(key); if (key === 'cloud') { item.notes.get = get; void act(); } return value; }; },
  合并后记基准时: (item, act) => { const { set } = item.notes; item.notes.set = async (key, value) => { if (key === 'cloud') { item.notes.set = set; await act(); } return set(key, value); }; },
  上传时: (item, act) => { item.at.before = async () => { item.at.before = null; await act(); }; },
  上传后记基准时: (item, act) => { item.at.before = async () => { item.at.before = null; MOMENTS.合并后记基准时(item, act); }; }
};
for (const [how, { cash, run }] of Object.entries(SWAPS)) test(`同步途中${how}：哪一刻换的都不盖掉云端，停下来问；选过以后两台一样`, async () => {
  for (const [moment, arrange] of Object.entries(MOMENTS)) for (const side of ['mine', 'theirs']) {
    const name = `${moment} ${side}`; const { cloud, one, two } = await pair(); await one.deposit(100); await check(one); await check(two); const kit = { early: one.ledger.head, backup: one.ledger.backupText() };
    // 云端另有一笔，走合并；本机也有没传的
    await two.deposit(7); await check(two); await one.deposit(23); let done = false; arrange(one, async () => { assert.ok(await run(one, kit), name); done = true; });
    await one.sync.check(); assert.ok(done, name); for (const book of [await cloudBook(cloud)]) assert.ok([107, 130].some((more) => Math.abs(book.currentCashCny - START - more) < 0.005), `${name} ${book.currentCashCny}`);
    const before = await cloud.text(); const sent = (await cloudBook(cloud)).currentCashCny; await check(one, 'books'); assert.equal(await cloud.text(), before, name); await check(two); near(two.cash(), sent, name); near(one.cash(), cash, name);
    assert.equal((await one.sync.choose(side)).phase, 'synced', name); await check(two); equal(one, two, name); near(two.cash(), side === 'mine' ? cash : sent, name);
  }
});

test('同步途中只是又记了一笔：哪一刻记的都不问，自动接着传', async () => {
  for (const [moment, arrange] of Object.entries(MOMENTS)) { const { one, two } = await pair(); await two.deposit(7); await check(two); await one.deposit(23); arrange(one, () => one.deposit(9)); assert.ok(['synced', 'pending'].includes((await one.sync.check()).phase), moment); await check(one); await check(two); equal(one, two, moment); near(two.cash(), START + 39, moment); }
});

test('选用云端那份、记基准时又恢复了一次：仍认得出换过账', async () => {
  const { cloud, one, two } = await pair(); await one.deposit(100); await check(one); const early = one.ledger.head; await one.deposit(23); await check(one); await check(two); assert.ok((await one.ledger.swapBack(early)).ok); await check(one, 'books');
  MOMENTS.合并后记基准时(one, async () => { assert.ok((await one.ledger.swapBack(early)).ok); }); await one.sync.choose('theirs'); const before = await cloud.text(); await check(one, 'books'); assert.equal(await cloud.text(), before); await check(two); near(two.cash(), START + 123);
});
