/* E1：快照协议、替换前的校验、保存与自动恢复。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, RAW_SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';
import { installFixedClock } from '../../src/app/fixed-clock.js';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION, WRITER_VERSION, checksum, unsafePath, upgradeSnapshot, versionState } = await import('../../src/storage/snapshot.js');
const { writeExchange, readExchange, isExchange } = await import('../../src/storage/exchange.js');
const { problemsOf, newProblems, lostFrom } = await import('../../src/storage/ledger-check.js');
const { createLedgerStore, KEEP } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { buildPortfolioSnapshot, applySnapshot } = await import('../../src/state.js');

const sample = (id) => SAMPLES.find((item) => item.id === id);
const NORMAL = sampleRaw(sample('normal'));
const copy = (value) => structuredClone(value);
const strip = ({ ledgerInfo, version, ...rest }) => rest;
/* 每一层都塞进现在的程序不认识的字段 */
function withUnknown(value, depth = 0) {
  if (Array.isArray(value)) return value.map((item) => withUnknown(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return { ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withUnknown(item, depth + 1)])), 将来的字段: { 层: depth, 空: null, 零: 0, 否: false, 文: '“引号”\n\u2028😀\ud800', 数: 0.1 + 0.2, 表: [] } };
}

/* ── 往返 ── */
test('每份样本：升级、存取、导出再读回，一个字段都不少，不认识的也在', async () => {
  for (const item of SAMPLES) {
    const source = withUnknown(JSON.parse(sampleRaw(item))); const raw = JSON.stringify(source);
    const store = createLedgerStore({ backend: createMemoryBackend(), readLegacy: () => raw });
    const opened = await store.open(); assert.equal(opened.from, 'legacy', item.id);
    assert.deepEqual(strip(opened.snapshot), strip(source), item.id);
    const saved = await store.commit(opened.snapshot, { expected: opened.head }); assert.equal(saved.ok, true, `${item.id} ${JSON.stringify(saved.problems)}`);
    const again = await store.open(); assert.deepEqual([again.from, strip(again.snapshot)], ['store', strip(source)], item.id);
    const file = readExchange(writeExchange(again.snapshot)); assert.deepEqual(file, { status: 'ok', snapshot: again.snapshot }, item.id);
    assert.equal(JSON.stringify(strip(file.snapshot)), JSON.stringify(strip(source)), `${item.id} 先后顺序也不变`);
    // 换一台设备：导入后再导出，除了编号和时间，内容一样
    const other = createLedgerStore({ backend: createMemoryBackend() }); await other.replace(file.snapshot, { expected: 0 });
    assert.deepEqual(strip((await other.open()).snapshot), strip(source), item.id);
  }
});

test('升级前后，读模型算出来的每个数都一样', () => {
  for (const item of SAMPLES) {
    const restore = installFixedClock(item.today, { frozen: true });
    try {
      const options = { market: item.market, reports: item.reports || null, fundamentals: item.fundamentals || null, today: new Date() };
      const upgraded = readExchange(writeExchange(upgradeSnapshot(JSON.parse(sampleRaw(item))))).snapshot;
      assert.deepEqual(copy(openLedger(JSON.stringify(upgraded), { ...options, supported: LEDGER_VERSION }).view), copy(openLedger(sampleRaw(item), options).view), item.id);
    } finally { restore(); }
  }
});

test('同一份来源升级几次都一样；已经升过的不再动', () => {
  const source = JSON.parse(NORMAL); const first = upgradeSnapshot(source, NORMAL);
  assert.deepEqual(upgradeSnapshot(source, NORMAL), first); assert.equal(upgradeSnapshot(first), first);
  assert.deepEqual([first.version, first.ledgerInfo.source.version, source.version, 'ledgerInfo' in source], [LEDGER_VERSION, 5, 5, false]);
});

test('旧版导出的文件、更早的写法都能读；现算的当前持股不混进期初股数', () => {
  applySnapshot(JSON.parse(NORMAL)); const old = JSON.parse(JSON.stringify(buildPortfolioSnapshot()));
  assert.ok(old.holdings.every((item) => 'effectiveQuantity' in item));
  const { status, snapshot } = readExchange(JSON.stringify(old)); assert.equal(status, 'ok');
  const expected = copy(old); expected.holdings.forEach((item) => { delete item.effectiveQuantity; });
  assert.deepEqual(strip(snapshot), strip(expected));
  assert.equal(readExchange(`\uFEFF${JSON.stringify(old)}`).status, 'ok');
  const { holdings, ...rest } = JSON.parse(NORMAL);
  assert.deepEqual(readExchange(JSON.stringify({ state: { ...rest, positions: holdings }, 备注: '外层' })).snapshot.holdings, holdings);
  assert.deepEqual(readExchange(JSON.stringify({ state: { ...rest, holdings }, 备注: '外层' })).snapshot.legacyWrapper, { 备注: '外层' });
});

test('旧版程序打不开新文件，不会丢着字段导入', async () => {
  document.addEventListener ||= () => {}; globalThis.window ||= globalThis; globalThis.addEventListener ||= () => {};
  const text = writeExchange(upgradeSnapshot(JSON.parse(NORMAL))); const payload = JSON.parse(text);
  const { importSnapshot } = await import('../../src/sync.js'); const before = localStorage.setItem; let wrote = 0; localStorage.setItem = () => { wrote += 1; };
  try { assert.throws(() => importSnapshot(payload), /invalid backup/); } finally { localStorage.setItem = before; }
  assert.equal(wrote, 0); assert.equal(isExchange(text), true); assert.equal(isExchange(NORMAL), false);
});

/* ── 坏文件与新版本 ── */
test('文件缺一截、改一个字、格式更新，都不给账本', () => {
  const text = writeExchange(upgradeSnapshot(JSON.parse(NORMAL)));
  for (let cut = 1; cut < 40; cut += 1) assert.equal(readExchange(text.slice(0, Math.floor((text.length * cut) / 40))).status, 'damaged');
  assert.equal(readExchange(text.replace(/"price":(\d)/, (_, digit) => `"price":${(Number(digit) % 9) + 1}`)).status, 'damaged');
  const change = (edit) => { const payload = JSON.parse(text); edit(payload); return readExchange(JSON.stringify(payload)); };
  const resign = (payload) => { payload.checksum = checksum(JSON.stringify(payload.ledger)); };
  assert.equal(change((item) => { item.format = 2; }).status, 'future');
  assert.equal(change((item) => { item.ledger.version = LEDGER_VERSION + 1; resign(item); }).status, 'future');
  assert.equal(change((item) => { item.ledger.ledgerInfo.minWriterVersion = WRITER_VERSION + 1; resign(item); }).status, 'future');
  for (const edit of [(item) => { delete item.checksum; }, (item) => { delete item.ledger; }, (item) => { item.format = '1'; }, (item) => { item.ledger.trades = {}; resign(item); }, (item) => { delete item.ledger.ledgerInfo; resign(item); }]) assert.deepEqual(change(edit), { status: 'damaged', snapshot: null });
  for (const item of RAW_SAMPLES) assert.equal(readExchange(item.raw).status, item.status === 'future' ? 'future' : 'damaged', item.id);
  assert.throws(() => writeExchange({ ...upgradeSnapshot(JSON.parse(NORMAL)), liabilityCny: NaN }));
});

test('写成文字会变样的内容，先找出来', () => {
  assert.equal(unsafePath(JSON.parse(NORMAL)), null);
  for (const [value, path] of [[{ a: [1, NaN] }, '/a/1'], [{ a: undefined }, '/a'], [{ a: { b: new Date() } }, '/a/b'], [{ a: () => 1 }, '/a'], [{ a: Infinity }, '/a'], [{ a: new Map() }, '/a'], [{ a: [1, , 2] }, '/a/1'], [{ a: 1n }, '/a']]) assert.equal(unsafePath(value), path);
});

/* ── 校验 ── */
const start = async (raw = NORMAL, backend = createMemoryBackend()) => { const legacy = { raw }; const store = createLedgerStore({ backend, readLegacy: () => legacy.raw }); return { store, backend, legacy, opened: await store.open() }; };
const edited = (snapshot, change) => { const next = copy(snapshot); change(next); return next; };

test('样本本身没有问题', () => {
  for (const item of SAMPLES) assert.deepEqual(problemsOf(JSON.parse(sampleRaw(item))).map(({ key }) => key), [], item.id);
});

test('旧版会悄悄改掉的错值，保存前全部拦下，原账不动', async () => {
  const { store, opened } = await start(); const [trade] = opened.snapshot.trades; const other = opened.snapshot.trades.find((item) => item.id !== trade.id);
  const CASES = {
    股数写成文字: (item) => { item.trades[0].shares = 'abc'; }, 价格为零: (item) => { item.trades[0].price = 0; }, 方向认不出: (item) => { item.trades[0].side = 'short'; }, 方向空着: (item) => { delete item.trades[0].side; },
    汇率写成文字: (item) => { item.trades[0].fxRate = 'x'; }, 费用为负: (item) => { item.trades[0].feeCny = -1; }, 没有这一天: (item) => { item.trades[0].date = '2026-02-31'; }, 币种不对: (item) => { item.trades[0].currency = '人民币'; }, 标识重复: (item) => { item.trades[1].id = item.trades[0].id; }, 没有标识: (item) => { item.trades.push({ ...item.trades[0], id: '' }); },
    卖超: (item) => { item.trades.push({ ...other, id: 'tr_over', side: 'sell', shares: 1e9 }); }, 股息实收不是数: (item) => { item.dividendLedger[0].netCny = 'x'; }, 股息状态认不出: (item) => { item.dividendLedger[0].receiptStatus = 'maybe'; }, 到账日不对: (item) => { item.dividendLedger[0].receivedDate = '昨天'; },
    现金不是数: (item) => { item.currentCashCny = 'x'; }, 负债为负: (item) => { item.liabilityCny = -5; }, 汇率为零: (item) => { item.rates = { CNY: 1, HKD: 0, USD: 7 }; }, 快照日期重复: (item) => { item.dailySnapshots.push(copy(item.dailySnapshots[0])); }, 删除标记不是一组: (item) => { item.recordTombstones = []; }, 持仓为负: (item) => { item.holdings[0].quantity = -1; }
  };
  for (const [name, change] of Object.entries(CASES)) {
    const result = await store.commit(edited(opened.snapshot, change), { expected: opened.head });
    assert.deepEqual([result.ok, result.reason, result.problems?.length > 0], [false, 'invalid', true], name);
    assert.equal(/\d{4,}\.\d|¥/.test(JSON.stringify(result.problems)), false, `${name} 不带金额`);
    assert.equal((await store.replace(edited(opened.snapshot, change), { expected: opened.head })).ok, false, `${name} 整份替换也拦`);
  }
  assert.deepEqual([await store.history(), (await store.read()).from], [[], 'legacy']);
});

test('平时保存时弄丢了内容要拦；带删除标记的照常', async () => {
  const { store, opened } = await start(); const { snapshot, head } = opened;
  const lost = [(item) => { item.trades.shift(); }, (item) => { item.dividendLedger.shift(); }, (item) => { item.dailySnapshots.shift(); }, (item) => { item.holdings.shift(); }, (item) => { delete item.quotes; delete item.rates; }];
  for (const change of lost) { const result = await store.commit(edited(snapshot, change), { expected: head }); assert.deepEqual([result.reason, result.problems.some(({ code }) => code === 'lost')], ['invalid', true]); }
  const last = snapshot.trades.filter((item) => item.side === 'sell').at(-1) || snapshot.trades.at(-1);
  const result = await store.commit(edited(snapshot, (item) => { item.trades = item.trades.filter(({ id }) => id !== last.id); item.recordTombstones ||= {}; item.recordTombstones.tradeIds = [...(item.recordTombstones.tradeIds || []), last.id]; }), { expected: head });
  assert.equal(result.ok, true, JSON.stringify(result));
  const paid = snapshot.dividendLedger[0]; assert.deepEqual(lostFrom(snapshot, edited(snapshot, (item) => { item.dividendLedger.shift(); item.dividendLedgerIgnored = [paid.sourceId]; })), []);
});

test('记录里的字段、年度手填、打新卖出少了也要拦；写明是有意去掉的才放行', async () => {
  const raw = JSON.parse(NORMAL); raw.yearlyManual = [{ year: 2025, dividendCny: 0 }]; raw.holdings[0].将来的字段 = 1;
  raw.ipoRounds = [{ id: 'ipo_t', name: '测试', buyDate: '2026-01-05', shares: 10, costPerShare: 5, sells: [{ id: 'ips_a', date: '2026-01-09', shares: 4, price: 6, 备注: '甲' }, { id: 'ips_b', date: '2026-01-10', shares: 6, price: 7 }] }];
  const { opened: { snapshot }, store } = await start(JSON.stringify(raw)); const lost = (change, removes) => lostFrom(snapshot, edited(snapshot, change), { removes }).map(({ key }) => key);
  const symbol = snapshot.holdings[0].symbol;
  assert.deepEqual(lost((item) => { delete item.holdings[0].将来的字段; }), [`lost|holdings|${symbol}|将来的字段`]);
  assert.deepEqual(lost((item) => { delete item.ipoRounds[0].sells[0].备注; item.ipoRounds[0].sells.pop(); }), ['lost|ipoRounds|ipo_t|sells/ips_a/备注', 'lost|ipoRounds|ipo_t|sells/ips_b']);
  assert.deepEqual(lost((item) => { item.yearlyManual = []; }), ['lost|yearlyManual|2025|']); assert.deepEqual(lost((item) => { item.yearlyManual = []; }, ['yearlyManual|2025|']), []);
  assert.deepEqual(lost((item) => { delete item.rates.HKD; }), ['lost|rates||HKD']); assert.deepEqual(lost((item) => { item.trades.reverse(); item.holdings.reverse(); }), []);
  const without = edited(snapshot, (item) => { item.yearlyManual = []; });
  assert.equal((await store.commit(without, { expected: 0 })).reason, 'invalid'); assert.equal((await store.commit(without, { expected: 0, removes: ['yearlyManual|2025|'] })).ok, true);
});

test('旧账里原有的瑕疵不妨碍继续记账，但不能再添新的', async () => {
  const flawed = edited(JSON.parse(NORMAL), (item) => { item.trades.push({ ...item.trades[0], id: 'tr_bad', price: 0 }); item.dividendLedger[0].netCny = 'x'; });
  const { store, opened } = await start(JSON.stringify(flawed)); assert.equal(problemsOf(opened.snapshot).length, 2);
  assert.equal(newProblems(opened.snapshot, edited(opened.snapshot, (item) => { item.trades.reverse(); })).length, 0, '换了顺序不算新的');
  const more = edited(opened.snapshot, (item) => { item.trades.push({ ...item.trades[0], id: 'tr_bad2', price: 0 }); });
  assert.deepEqual((await store.commit(more, { expected: 0 })).problems.map(({ id }) => id), ['tr_bad2']);
  assert.equal((await store.commit(edited(opened.snapshot, (item) => { item.liabilityCny = 1; }), { expected: 0 })).ok, true);
});

test('有瑕疵的旧副本，改好之后仍退得回去', async () => {
  const flawed = edited(JSON.parse(NORMAL), (item) => { item.dividendLedger[0].netCny = 'x'; }); const { store, opened } = await start(JSON.stringify(flawed));
  const fixed = await store.commit(edited(opened.snapshot, (item) => { item.dividendLedger[0].netCny = 1; }), { expected: 0 });
  assert.equal((await store.replace(upgradeSnapshot(flawed), { expected: fixed.revision })).reason, 'invalid', '外来的文件照样要过校验');
  const back = await store.restore(1, { expected: fixed.revision }); assert.deepEqual([back.ok, strip(back.snapshot)], [true, strip(flawed)]);
});

/* ── 删除标记、历史明细、未知不当成 0（E1-01、E1-02） ── */
/* 走遍每一个位置。长列表取头、中、尾；ALL_PLACES=1 时一处不落，约两分钟 */
function* places(value, path = []) {
  if (value === null || typeof value !== 'object') return;
  const keys = Object.keys(value); const long = Array.isArray(value) && keys.length > 6 && !process.env.ALL_PLACES;
  for (const key of long ? [0, 1, keys.length >> 1, keys.length - 2, keys.length - 1].map(String) : keys) { yield [...path, key]; yield* places(value[key], [...path, key]); }
}
const FREE = new Set(['note', 'name', 'taxRateOverride', 'dividendPerShareTtmOverride', 'dividendYieldOverride']);
const CACHE = new Set(['quotes', 'activePage', 'dividendCalendarBucket', 'activeDividendMonth', 'activeAnnualYear', 'sortField', 'sortDirection', 'legendExpanded', 'showAmounts']);

test('把每份样本的每个字段、每一条逐一去掉或清空，没有一处能悄悄丢失', () => {
  let tried = 0; const missed = []; const event = (id) => String(id).split('|').slice(0, 2).join('|');
  // 几份样本只有行情不同，账本一样的只走一次
  for (const [raw, item] of new Map(SAMPLES.map((entry) => [sampleRaw(entry), entry]))) {
    const base = upgradeSnapshot(JSON.parse(raw)); const next = copy(base);
    const marked = new Set([...(base.dividendLedgerIgnored || []), ...(base.dividendLedgerTombstones || []).map((mark) => mark.sourceId)].map(event));
    const expectLost = (what) => { tried += 1; if (!lostFrom(base, next).length) missed.push(`${item.id} ${what}`); };
    for (const path of places(base)) {
      if (CACHE.has(path[0]) && path.length > 1) continue;
      const key = path.at(-1); const holder = path.slice(0, -1).reduce((part, name) => part[name], next); const value = holder[key];
      // 原本就带着删除标记的待收股息，旧版整理时会清掉，不算丢
      const tidy = path[0] === 'dividendLedger' && path.length === 2 && !value.confirmed && value.confidence !== 'manual' && marked.has(event(value.sourceId));
      if (!tidy) {
        if (Array.isArray(holder)) { holder.splice(Number(key), 1); expectLost(`去掉 ${path.join('/')}`); holder.splice(Number(key), 0, value); } else {
          delete holder[key]; expectLost(`去掉 ${path.join('/')}`); holder[key] = value;
        }
      }
      if (typeof value !== 'number' || CACHE.has(path[0]) || FREE.has(key)) continue;
      for (const empty of [null, '']) { holder[key] = empty; expectLost(`清空 ${path.join('/')}`); }
      holder[key] = value;
    }
    assert.deepEqual(lostFrom(base, next), [], `${item.id} 还原后没有差异`);
  }
  assert.deepEqual(missed.slice(0, 20), []); assert.ok(tried > 2000, String(tried));
});

const DELETED = sampleRaw(sample('deleted'));
test('记一笔、明确删除、明确恢复、买回来、重新生成当天快照，都照常', async () => {
  const pass = async (raw, change, intent = {}) => { const { store, opened } = await start(raw); const result = await store.commit(edited(opened.snapshot, change), { expected: opened.head, ...intent }); assert.equal(result.ok, true, JSON.stringify(result.problems)); return result.snapshot; };
  const refuse = async (raw, change, intent = {}) => { const { store, opened } = await start(raw); const result = await store.commit(edited(opened.snapshot, change), { expected: opened.head, ...intent }); assert.equal(result.reason, 'invalid'); assert.equal((await store.read()).from, 'legacy'); return result.problems.map(({ code, family }) => `${code} ${family}`); };
  const gone = JSON.parse(DELETED).recordTombstones; const tradeId = gone.tradeIds[0]; const { symbol, deletedAt } = gone.holdingDeletes[0]; const template = JSON.parse(NORMAL).trades.find((item) => item.side === 'buy');
  await pass(DELETED, (item) => { item.trades.push({ ...template, id: 'tr_new' }); item.lastUpdatedAt = '2026-12-27T00:00:00.000Z'; });
  // 删过的交易：自己冒出来不行，写明恢复可以
  const back = (keep) => (item) => { item.trades.push({ ...template, id: tradeId }); if (!keep) item.recordTombstones.tradeIds = item.recordTombstones.tradeIds.filter((id) => id !== tradeId); };
  assert.deepEqual(await refuse(DELETED, back(true)), ['revived trades']); assert.deepEqual(await refuse(DELETED, back(false)), ['lost tradeIds', 'revived trades']);
  await pass(DELETED, back(false), { restores: [`trades|${tradeId}`] });
  // 删过的公司：旧记录回来不行，删除之后新买的可以
  const holding = (updatedAt) => (item) => { item.holdings.push({ localId: 99, symbol, quantity: 0, bucket: 'core', createdAt: updatedAt, updatedAt }); item.recordTombstones.holdingSymbols = item.recordTombstones.holdingSymbols.filter((name) => name !== symbol); item.recordTombstones.holdingDeletes = item.recordTombstones.holdingDeletes.filter((mark) => mark.symbol !== symbol); };
  assert.ok((await refuse(DELETED, holding('2000-01-01T00:00:00.000Z'))).includes('revived holdings')); assert.ok(deletedAt < '2099'); await pass(DELETED, holding('2099-01-01T00:00:00.000Z'));
  // 忽略过的派息：恢复要写明
  const [ignored] = JSON.parse(DELETED).dividendLedgerIgnored; const same = (id) => id.split('|').slice(0, 2).join() === ignored.split('|').slice(0, 2).join();
  const unignore = (item) => { item.dividendLedgerIgnored = item.dividendLedgerIgnored.filter((id) => !same(id)); item.dividendLedgerTombstones = item.dividendLedgerTombstones.filter((mark) => !same(mark.sourceId)); };
  await refuse(DELETED, unignore); await pass(DELETED, unignore, { restores: [`dividendLedger|${ignored}`] });
  // 忽略过的派息自己又出现不行，去掉来源标识也绕不过去；手动补录的可以
  const [event] = JSON.parse(NORMAL).dividendLedger; const hidden = JSON.stringify(edited(JSON.parse(NORMAL), (item) => { item.dividendLedger.shift(); item.dividendLedgerIgnored = [event.sourceId]; }));
  const again = { ...event, confirmed: false, confidence: 'estimated' }; const { sourceId, ...nameless } = again;
  assert.deepEqual(await refuse(hidden, (item) => { item.dividendLedger.push(again); }), ['revived dividendLedger']); assert.deepEqual(await refuse(hidden, (item) => { item.dividendLedger.push(nameless); }), ['revived dividendLedger']);
  await pass(hidden, (item) => { item.dividendLedger.push({ ...again, confidence: 'manual' }); });
  // 当天快照可以重新生成，别的日期照样受保护
  const { date } = JSON.parse(NORMAL).dailySnapshots.find((item) => item.holdings?.length); const redo = (item) => { item.dailySnapshots.find((entry) => entry.date === date).holdings.pop(); };
  await refuse(NORMAL, redo); await pass(NORMAL, redo, { rebuilds: [`dailySnapshots|${date}`] }); await refuse(NORMAL, redo, { rebuilds: ['dailySnapshots|1999-01-01'] });
  // 修改数值、清空备注和手动覆盖值是正常编辑
  await pass(NORMAL, (item) => { item.trades[0].note = ''; item.holdings[0].taxRateOverride = ''; item.liabilityCny = 0; item.trades[0].price += 1; });
  await refuse(NORMAL, (item) => { item.currentCashCny = null; }); await pass(NORMAL, (item) => { item.currentCashCny = null; }, { removes: ['account||currentCashCny'] });
});

test('旧标记不能替这一次的丢失作证：买回来的公司、确认到账的股息', () => {
  const base = upgradeSnapshot(JSON.parse(NORMAL)); const symbol = base.holdings[0].symbol; const paid = base.dividendLedger.find((item) => item.confirmed) || Object.assign(base.dividendLedger[0], { confirmed: true });
  base.recordTombstones = { ...base.recordTombstones, holdingSymbols: [symbol], holdingDeletes: [{ symbol, deletedAt: '2020-01-01T00:00:00.000Z' }] }; base.dividendLedgerIgnored = [paid.sourceId]; base.dividendLedgerTombstones = [];
  const lost = (change) => lostFrom(base, edited(base, change)).map(({ family }) => family); const drop = (item) => { item.holdings.shift(); };
  assert.deepEqual(lost(drop), ['holdings']); assert.deepEqual(lost((item) => { drop(item); item.recordTombstones.holdingDeletes[0].deletedAt = '2026-12-27T00:00:00.000Z'; }), []);
  const unpaid = (item) => { item.dividendLedger = item.dividendLedger.filter((row) => row.sourceId !== paid.sourceId); };
  assert.deepEqual(lost(unpaid), ['dividendLedger']); assert.deepEqual(lost((item) => { unpaid(item); item.dividendLedgerTombstones.push({ sourceId: paid.sourceId, incomeDate: '' }); }), []);
});

test('股数未知不当成 0：保存和整份替换都拦，旧写法 shares 和明确的 0 照常', async () => {
  const try_ = async (change, action) => { const { store, opened } = await start(DELETED); return (await store[action](edited(opened.snapshot, change), { expected: opened.head })).ok; };
  for (const action of ['commit', 'replace']) {
    for (const blank of [null, '', ' ', 'x', undefined]) assert.equal(await try_((item) => { if (blank === undefined) delete item.holdings[0].quantity; else item.holdings[0].quantity = blank; }, action), false, `${action} ${blank}`);
    assert.equal(await try_((item) => { item.holdings[0].quantity = 0; }, action), true);
    assert.equal(await try_((item) => { item.holdings.push({ ...item.holdings[0], symbol: '999999.SH', localId: 98, quantity: null, shares: 5 }); }, action), true, '只有 shares 的旧写法');
    assert.equal(await try_((item) => { item.holdings.push({ ...item.holdings[0], symbol: '999999.SH', localId: 98, quantity: '', shares: 5 }); }, action), false, '空字符串会被读成 0');
    for (const change of [(item) => { item.liabilityCny = null; }, (item) => { item.rates.HKD = null; }, (item) => { item.dividendLedger[0].netCny = null; }, (item) => { item.dividendLedger[0].shares = ''; }]) assert.equal(await try_(change, action), false, `${action} ${change}`);
  }
  const { store, opened } = await start(NORMAL); const day = opened.snapshot.dailySnapshots.findIndex((item) => item.holdings?.length);
  assert.equal((await store.replace(edited(opened.snapshot, (item) => { item.dailySnapshots[day].holdings[0].shares = null; }), { expected: 0 })).ok, false);
  const flawed = edited(JSON.parse(DELETED), (item) => { item.holdings[0].quantity = null; }); const old = await start(JSON.stringify(flawed)); assert.equal(old.opened.status, 'ok');
  assert.equal((await old.store.commit(edited(old.opened.snapshot, (item) => { item.liabilityCny = 9; }), { expected: 0 })).ok, true, '旧账原有的瑕疵不妨碍记账');
});

/* ── 旧版另行写入（E1-03） ── */
test('旧版后来的修改没并进来之前，保存、退回、导入、自动恢复都不会消掉这个信号', async () => {
  const { store, legacy, backend, opened } = await start(); const one = await store.commit(edited(opened.snapshot, (item) => { item.liabilityCny = 1; }), { expected: 0 }); let now = await store.open();
  assert.equal(now.legacyChanged, false); const same = await store.restore(1, { expected: now.head }); assert.equal((await store.open()).legacyChanged, false, '旧版没变时退回不误报');
  legacy.raw = JSON.stringify({ ...JSON.parse(NORMAL), liabilityCny: 421 });
  const signal = async (name) => { now = await store.open(); assert.equal(now.legacyChanged, true, name); };
  await signal('旧版改了'); await store.commit(edited(now.snapshot, (item) => { item.liabilityCny = 2; }), { expected: now.head }); await signal('保存');
  assert.equal((await store.restore(one.revision, { expected: now.head })).ok, true); await signal('退回'); assert.equal((await store.replace(same.snapshot, { expected: now.head })).ok, true); await signal('导入同一本');
  assert.equal((await store.replace(upgradeSnapshot(JSON.parse(DELETED)), { expected: now.head })).ok, true); await signal('导入另一本');
  await damage(backend, now.head, HARM.少一截); await signal('自动恢复');
  // 写明已经并进来才消掉；并的若不是最新那次，信号还在
  await store.commit(now.snapshot, { expected: now.head, mergedLegacy: checksum('更早的一次') }); await signal('并的不是最新');
  const merged = await store.commit(now.snapshot, { expected: now.head, mergedLegacy: now.mark }); now = await store.open(); assert.deepEqual([merged.ok, now.legacyChanged], [true, false]);
  assert.equal((await store.restore(now.head - 1, { expected: now.head })).ok, true); await signal('退回到并入之前');
});

test('还没收进来时旧版又写过，按冲突处理，不用旧内容覆盖', async () => {
  const { store, legacy, opened } = await start(); legacy.raw = JSON.stringify({ ...JSON.parse(NORMAL), liabilityCny: 421 });
  assert.equal((await store.commit(edited(opened.snapshot, (item) => { item.liabilityCny = 1; }), { expected: 0 })).reason, 'conflict'); assert.equal((await store.open()).snapshot.liabilityCny, 421);
});

/* ── 写入的就是校验过的（E1-04） ── */
test('保存途中改动传进来的内容，不影响写入：首次、之后、整份替换，每次读写之间都改一次', async () => {
  for (const mode of ['首次', '之后', '替换']) {
    for (let turn = 1; turn <= 5; turn += 1) {
      const inner = createMemoryBackend(); let calls = 0; let candidate; let removes; let active = false; let spoiled = 0;
      const spoil = () => { spoiled += 1; candidate.dividendLedger = []; candidate.liabilityCny = -12; candidate.trades[0].shares = null; candidate.ledgerInfo.id = 'lg_x'; removes.length = 0; removes.push('trades||'); };
      const backend = { run(mode_, work) { const job = inner.run(mode_, work); if (active && (calls += 1) === turn) queueMicrotask(spoil); return job; } };
      const store = createLedgerStore({ backend, readLegacy: () => NORMAL }); let now = await store.open();
      if (mode === '之后') { await store.commit(now.snapshot, { expected: 0 }); now = await store.open(); }
      candidate = edited(now.snapshot, (item) => { item.liabilityCny = 25; item.yearlyManual = [{ year: 2020, dividendCny: 1 }, ...(item.yearlyManual || [])]; }); removes = ['account||nothing']; const wanted = JSON.stringify(strip(candidate));
      active = true; const result = await store[mode === '替换' ? 'replace' : 'commit'](candidate, { expected: now.head, removes }); active = false;
      assert.equal(result.ok, true); const saved = (await store.open()).snapshot;
      assert.deepEqual([JSON.stringify(strip(saved)), JSON.stringify(strip(result.snapshot)), saved.ledgerInfo.id], [wanted, wanted, now.snapshot.ledgerInfo.id], `${mode} ${turn}`);
      if (turn <= 3) assert.equal(spoiled, 1);
      result.snapshot.trades = []; now.snapshot.trades = []; assert.equal(JSON.stringify(strip((await store.open()).snapshot)), wanted, '拿到的结果是另一份');
    }
  }
});

test('保存开始后才补上的授权不算数，抽走的授权不影响', async () => {
  for (const [given, later, ok] of [[[], ['account||currentCashCny'], false], [['account||currentCashCny'], [], true]]) {
    const inner = createMemoryBackend(); const removes = [...given]; let armed = false;
    const store = createLedgerStore({ backend: { run(mode, work) { const job = inner.run(mode, work); if (armed) { armed = false; queueMicrotask(() => removes.splice(0, removes.length, ...later)); } return job; } }, readLegacy: () => NORMAL });
    const now = await store.open(); armed = true; const result = await store.commit(edited(now.snapshot, (item) => { item.currentCashCny = null; }), { expected: 0, removes });
    assert.deepEqual([armed, removes, result.ok], [false, later, ok]);
  }
});

/* ── 保存 ── */
test('第一次保存先把旧账原样收进来；旧存储键一次都不写', async () => {
  const { store, opened, legacy } = await start(); const result = await store.commit(edited(opened.snapshot, (item) => { item.liabilityCny = 777; }), { expected: opened.head });
  assert.deepEqual([result.ok, result.revision, legacy.raw === NORMAL], [true, 2, true]);
  assert.deepEqual((await store.history()).map(({ revision, pinned, intact }) => [revision, pinned, intact]), [[2, false, true], [1, true, true]]);
  const back = await store.restore(1, { expected: 2 }); assert.deepEqual([back.ok, strip(back.snapshot)], [true, strip(JSON.parse(NORMAL))]);
  assert.equal((await store.open()).legacyChanged, false);
  legacy.raw = JSON.stringify({ ...JSON.parse(NORMAL), liabilityCny: 5 }); const after = await store.open(); assert.deepEqual([after.legacyChanged, after.snapshot.liabilityCny], [true, back.snapshot.liabilityCny], '旧版后来又写过，看得出来，但不自动合并');
});

test('两个窗口同时保存，只成一份，另一份得到通知', async () => {
  const { store, backend, opened } = await start(); const rival = createLedgerStore({ backend, readLegacy: () => NORMAL });
  const save = (from, value) => from.commit(edited(opened.snapshot, (item) => { item.liabilityCny = value; }), { expected: opened.head });
  const results = await Promise.all([save(store, 11), save(rival, 22)]);
  assert.deepEqual(results.map(({ ok }) => ok).sort(), [false, true]); assert.equal(results.find(({ ok }) => !ok).reason, 'conflict');
  const now = await store.open(); assert.equal(now.snapshot.liabilityCny, results[0].ok ? 11 : 22);
  assert.equal((await save(store, 33)).reason, 'conflict', '拿着旧编号不能保存'); assert.equal((await store.open()).head, now.head);
});

test('只留最近几份，另加收进来的起点；不是同一本账不能当成一笔保存', async () => {
  const { store, opened } = await start(); let { head, snapshot } = opened;
  for (let value = 1; value <= 9; value += 1) { const result = await store.commit(edited(snapshot, (item) => { item.liabilityCny = value; }), { expected: head }); ({ revision: head, snapshot } = result); }
  assert.deepEqual((await store.history()).map(({ revision }) => revision), [10, 9, 8, 7, 6, 1]); assert.equal(KEEP, 5);
  assert.equal((await store.commit(edited(snapshot, (item) => { item.ledgerInfo.id = 'lg_other'; }), { expected: head })).reason, 'other-ledger');
  const incoming = upgradeSnapshot(JSON.parse(sampleRaw(sample('rebought')))); const replaced = await store.replace(incoming, { expected: head });
  assert.deepEqual([replaced.ok, (await store.history()).find(({ revision }) => revision === head).pinned, (await store.open()).legacyChanged], [true, true, false], '替换前的那份另外留住');
  const next = await store.commit(edited(replaced.snapshot, (item) => { item.liabilityCny = 3; }), { expected: replaced.revision }); assert.equal(next.ok, true);
});

/* ── 中断、空间不足、损坏 ── */
/* 在第 n 次操作时出错。kill 表示那一刻程序没了，之后什么都做不了 */
function faulty(backend, { at, error = new Error('断电'), kill = false, after = false }) {
  let count = 0; let dead = false;
  const step = async (work) => { if (dead) throw error; count += 1; if (count === at) { if (kill) dead = true; if (after) { await work(); throw error; } throw error; } return work(); };
  return { get count() { return count; }, run: (mode, work) => (dead ? Promise.reject(error) : backend.run(mode, (tx) => work(Object.fromEntries(Object.entries(tx).map(([name, run]) => [name, (...args) => step(() => run(...args))])))) ) };
}
test('写入过程的每一步都断一次：打开后不是旧账就是新账，从不残缺', async () => {
  let interrupted = 0;
  for (let at = 1; at < 80; at += 1) {
    const backend = createMemoryBackend(); const { store, opened } = await start(NORMAL, backend);
    const base = await store.commit(edited(opened.snapshot, (item) => { item.liabilityCny = 1; }), { expected: 0 });
    const fault = faulty(backend, { at, kill: true });
    const result = await createLedgerStore({ backend: fault, readLegacy: () => NORMAL }).commit(edited(base.snapshot, (item) => { item.liabilityCny = 2; }), { expected: base.revision });
    const now = await store.open();
    assert.equal(now.status, 'ok'); assert.equal(now.snapshot.liabilityCny, result.ok ? 2 : 1, `第 ${at} 步`); assert.equal(now.recovered, undefined);
    assert.deepEqual(strip({ ...now.snapshot, liabilityCny: 0 }), strip({ ...opened.snapshot, liabilityCny: 0 }));
    // 断过以后照样能接着记，留下的半截也会清掉
    const next = await store.commit(edited(now.snapshot, (item) => { item.liabilityCny = 3; }), { expected: now.head }); assert.equal(next.ok, true);
    assert.equal((await backend.run('readonly', (tx) => tx.keys('records'))).length, (await store.history()).length);
    if (fault.count < at) { assert.ok(interrupted >= 8, `只断了 ${interrupted} 处`); return; }
    interrupted += 1;
  }
  assert.fail('没有走完');
});

test('第一次收进旧账时断了，仍以旧账为准', async () => {
  for (let at = 1; at < 30; at += 1) {
    const backend = createMemoryBackend(); const { store, opened } = await start(NORMAL, backend);
    const result = await createLedgerStore({ backend: faulty(backend, { at, kill: true }), readLegacy: () => NORMAL }).commit(edited(opened.snapshot, (item) => { item.liabilityCny = 2; }), { expected: 0 });
    const now = await store.open(); assert.equal(now.snapshot.liabilityCny, result.ok ? 2 : opened.snapshot.liabilityCny, `第 ${at} 步`);
  }
});

test('其实已经写成、只是没收到答复，不让人重记', async () => {
  const inner = createMemoryBackend(); const { store, opened } = await start(NORMAL, inner); const base = await store.commit(opened.snapshot, { expected: 0 });
  let writes = 0; const backend = { run: async (mode, work) => { const result = await inner.run(mode, work); if (mode === 'readwrite' && (writes += 1) === 2) throw new Error('没有答复'); return result; } };
  const result = await createLedgerStore({ backend, readLegacy: () => NORMAL }).commit(edited(base.snapshot, (item) => { item.liabilityCny = 9; }), { expected: base.revision });
  assert.deepEqual([result.ok, (await store.open()).snapshot.liabilityCny], [true, 9]);
});

function limited(inner, limit) {
  const size = async (tx) => (await tx.all('records')).reduce((sum, item) => sum + item.text.length, 0);
  return { limit, run(mode, work) { return inner.run(mode, async (tx) => { const result = await work(tx); if (mode === 'readwrite' && await size(tx) > this.limit) throw Object.assign(new Error('满了'), { name: 'QuotaExceededError' }); return result; }); } };
}
test('空间不够先自己腾旧副本；还不够才说没保存，现在的账和起点都在', async () => {
  const backend = limited(createMemoryBackend(), Infinity); const { store, opened } = await start(NORMAL, backend); let { head, snapshot } = opened;
  for (let value = 1; value <= 6; value += 1) ({ revision: head, snapshot } = await store.commit(edited(snapshot, (item) => { item.liabilityCny = value; }), { expected: head }));
  const unit = JSON.stringify(snapshot).length;
  backend.limit = unit * 3.5; const made = await store.commit(edited(snapshot, (item) => { item.liabilityCny = 50; }), { expected: head });
  assert.equal(made.ok, true); assert.deepEqual((await store.history()).map(({ revision }) => revision), [8, 7, 1]);
  backend.limit = unit * 2.5; const full = await store.commit(edited(made.snapshot, (item) => { item.liabilityCny = 60; }), { expected: made.revision });
  assert.deepEqual(full, { ok: false, reason: 'quota' }); const now = await store.open(); assert.deepEqual([now.snapshot.liabilityCny, now.head, now.recovered], [50, 8, undefined]);
  assert.ok((await store.history()).some(({ revision, intact }) => revision === 1 && intact)); assert.equal(readExchange(writeExchange(now.snapshot)).status, 'ok', '仍能导出');
  const none = createLedgerStore({ backend: limited(createMemoryBackend(), 10), readLegacy: () => NORMAL }); assert.equal((await none.commit(opened.snapshot, { expected: 0 })).reason, 'quota'); assert.equal((await none.open()).from, 'legacy');
});

const damage = (backend, revision, change) => backend.run('readwrite', async (tx) => { const commit = await tx.get('commits', revision); const record = await tx.get('records', commit.key); await change({ tx, commit, record }); });
const HARM = {
  少一截: ({ tx, commit, record }) => tx.put('records', commit.key, { text: record.text.slice(0, -9) }), 改一个字: ({ tx, commit, record }) => tx.put('records', commit.key, { text: record.text.replace('7', '8') }),
  全文没了: ({ tx, commit }) => tx.remove('records', commit.key), 记录变成别的: ({ tx, commit }) => tx.put('records', commit.key, 5), 校验和没了: ({ tx, commit }) => tx.put('commits', commit.revision, { ...commit, checksum: '' })
};
test('最新一份坏了，自动退回上一份并重新存好，坏的另外留着', async () => {
  for (const [name, change] of Object.entries(HARM)) {
    const { store, backend, opened } = await start(); let { head, snapshot } = opened;
    for (const value of [1, 2]) ({ revision: head, snapshot } = await store.commit(edited(snapshot, (item) => { item.liabilityCny = value; }), { expected: head }));
    await damage(backend, head, change);
    const healed = await store.open(); assert.deepEqual([healed.status, healed.snapshot.liabilityCny, healed.recovered], ['ok', 1, { from: 'store', lost: 1 }], name);
    const again = await store.open(); assert.deepEqual([again.recovered, again.head, again.snapshot.liabilityCny], [undefined, healed.head, 1], `${name} 只说一次`);
    assert.equal((await store.history()).find(({ revision }) => revision === head).pinned, true);
    assert.equal((await store.commit(edited(again.snapshot, (item) => { item.liabilityCny = 4; }), { expected: again.head })).ok, true);
  }
});

test('留着的几份全坏，退回旧版保存的那份；旧版也没有，就停下等备份', async () => {
  const { store, backend, opened, legacy } = await start(); await store.commit(opened.snapshot, { expected: 0 });
  for (const { revision } of await store.history()) await damage(backend, revision, HARM.少一截);
  legacy.raw = null; const stuck = await store.open(); assert.deepEqual([stuck.status, stuck.snapshot], ['damaged', null]);
  assert.equal((await store.commit(opened.snapshot, { expected: stuck.head })).reason, 'damaged', '读不出原账时不能当空账写');
  legacy.raw = NORMAL; const healed = await store.open(); assert.deepEqual([healed.recovered.from, strip(healed.snapshot)], ['legacy', strip(JSON.parse(NORMAL))]);
  legacy.raw = null; for (const { revision } of await store.history()) await damage(backend, revision, async ({ tx, commit }) => { await tx.remove('records', commit.key); });
  const { head } = await store.open(); const restored = await store.replace(readExchange(NORMAL).snapshot, { expected: head }); assert.equal(restored.ok, true); assert.equal((await store.open()).status, 'ok');
});

test('更新版本保存的账，不打开、不覆盖，也不拿旧的顶上', async () => {
  const { store, backend, opened } = await start(); const base = await store.commit(opened.snapshot, { expected: 0 });
  const put = (snapshot, format = 1) => backend.run('readwrite', async (tx) => { const text = JSON.stringify(snapshot); await tx.put('records', 'new', { text }); await tx.put('commits', 9, { format, revision: 9, key: 'new', length: text.length, checksum: checksum(text) }); });
  const dump = () => backend.run('readonly', async (tx) => [await tx.all('records'), await tx.all('commits')]);
  for (const make of [() => put({ ...base.snapshot, version: LEDGER_VERSION + 1 }), () => put(base.snapshot, 2), () => put({ ...base.snapshot, ledgerInfo: { ...base.snapshot.ledgerInfo, minWriterVersion: 99 } })]) {
    await make(); const before = await dump(); const now = await store.open(); assert.deepEqual([now.status, now.snapshot], ['future', null]);
    for (const save of [store.commit, store.replace]) assert.equal((await save(base.snapshot, { expected: now.head })).reason, 'future');
    assert.deepEqual(await dump(), before);
  }
  assert.equal(versionState({ ...base.snapshot, version: 7 }), 'future'); assert.equal((await store.commit({ ...base.snapshot, version: 7 }, { expected: 9 })).reason, 'future');
});

test('旧版那份读不懂或版本更新，不当成空账；存储打不开，也不拿旧账冒充', async () => {
  for (const item of RAW_SAMPLES) { const { store, opened } = await start(item.raw); assert.deepEqual([opened.status, opened.snapshot], [item.status, null], item.id); assert.equal((await store.commit(upgradeSnapshot(JSON.parse(NORMAL)), { expected: 0 })).reason, item.status); }
  const broken = createLedgerStore({ backend: { run: async () => { throw new Error('打不开'); } }, readLegacy: () => NORMAL }); const now = await broken.open();
  assert.deepEqual([now.status, now.snapshot, (await broken.commit(upgradeSnapshot(JSON.parse(NORMAL)), { expected: 0 })).reason], ['unavailable', null, 'unavailable']);
});
