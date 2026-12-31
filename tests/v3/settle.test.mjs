/* H3：页面、Node 结算、Python 结算三方一致，以及后台结算新账本。全部用合成账本，网络是假的 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { SETTLE_VERSION, hongKongDay, settleFile, settlePortfolio, settleText } = await import('../../scripts/settle_private_portfolio.mjs');
const { state, applySnapshot, buildPortfolioSnapshot, invalidateComputeCache, pruneIgnoredDividendLedgerRows } = await import('../../src/state.js');
const { settleRevenueData } = await import('../../src/revenue.js');
const { mergeQuotes, safeNumber } = await import('../../src/utils.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { waitingOf } = await import('../../src/selectors/dividends.js');
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { readExchange, writeExchange } = await import('../../src/storage/exchange.js');
const { RemoteError, createRepoFile } = await import('../../src/storage/remote.js');
const { createLedger } = await import('../../src/commands/ledger.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { mergeBooks } = await import('../../src/commands/merge.js');
const { payoutKey } = await import('../../src/commands/basis.js');

const copy = (value) => JSON.parse(JSON.stringify(value));
const noon = (day) => new Date(`${day}T12:00:00`);
const after = (day, count) => { const at = new Date(`${day}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + count); return at.toISOString().slice(0, 10); };
const own = (sample) => { const raw = JSON.parse(sampleRaw(sample)); return raw.state || raw; };
const USABLE = SAMPLES.filter((item) => !item.status && Array.isArray(own(item)?.holdings));
const normal = USABLE.find((item) => item.id === 'normal'); const DAY = normal.today;
const DUE = '600900.SH|2026-07-30|0.128|CNY';
const bookOf = (sample) => upgradeSnapshot(own(sample));

/* ── 旧账本：三方 ── */
const legacy = (snapshot) => { state.quotes = {}; applySnapshot(snapshot); return copy(buildPortfolioSnapshot()); };
/* 旧版页面打开、取到行情、结算，走的就是这几步 */
function inBrowser(portfolio, market, day) {
  state.quotes = {}; applySnapshot(portfolio); pruneIgnoredDividendLedgerRows(); invalidateComputeCache();
  if (market.rates) state.rates = { CNY: 1, USD: safeNumber(market.rates.USD, state.rates.USD), HKD: safeNumber(market.rates.HKD, state.rates.HKD) };
  if (market.quotes) state.quotes = mergeQuotes(state.quotes, market.quotes);
  settleRevenueData(noon(day)); return copy(buildPortfolioSnapshot());
}
const inNode = (portfolio, market, day) => copy(settlePortfolio(portfolio, market, day).portfolio);
const PYTHON = `import sys, json
sys.path.insert(0, 'scripts')
import settle_private_portfolio as s
out = []
for case in json.loads(sys.stdin.buffer.read().decode('utf-8')):
    book, steps = case['book'], []
    for day in case['days']:
        book, changed, stats = s.settle_portfolio(book, case['market'], day)
        steps.append(json.loads(json.dumps(book)))
    steps.append(s.settle_portfolio(book, case['market'], case['days'][-1])[1])
    out.append(steps)
sys.stdout.write(json.dumps(out))`;
const inPython = (cases) => JSON.parse(execFileSync('python', ['-c', PYTHON], { input: JSON.stringify(cases), maxBuffer: 1e9, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }).toString());
const walk = (settle, { book, market, days }) => { let now = book; return days.map((day) => { now = settle(copy(now), market, day); return now; }); };
/* 结算写下的四样。次序、写入时间和没有报价时的占位名称不算 */
const nameless = (market, row) => (market.quotes?.[row.symbol]?.name ? row : { ...row, name: '' });
const facts = (book, market) => {
  const tidy = (value) => (Array.isArray(value) ? value.map(tidy).sort((left, right) => keyOf(left).localeCompare(keyOf(right))) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, tidy(value[key])])) : typeof value === 'number' ? Number(value.toFixed(6)) : value);
  const keyOf = (item) => String(item?.sourceId ?? item?.symbol ?? item?.date ?? item?.year ?? '');
  return tidy({
    dividends: book.dividendLedger.map((item) => Object.fromEntries(['symbol', 'exDate', 'payDate', 'amountPerShare', 'currency', 'receiptStatus', 'confidence', 'confirmed', 'shares', 'sharesSource', 'fxRate', 'taxRate', 'grossCny', 'netCny', 'bucket', 'eventSource'].map((key) => [key, item[key] ?? '']).concat([['sourceId', payoutKey(item)]]))),
    archives: book.yearlyArchives.map(({ archivedAt, ...item }) => item), days: book.dailySnapshots, holdings: book.yearlyHoldings.map((item) => ({ ...item, holdings: item.holdings.map((row) => nameless(market, row)) }))
  });
};

test('旧账本三方一致：每个样本连续结算三次，跨过年底，派息、置信度、首年归档、快照逐项相同', () => {
  const cases = USABLE.map((item) => ({ id: item.id, book: legacy(own(item)), market: copy(item.market || {}), days: [item.today, after(item.today, 1), `${Number(item.today.slice(0, 4)) + 1}-01-05`] }));
  // 第一年有入金和实收、价格有零头，另有一条旧脚本写的 replayed
  const first = legacy(own(normal)); first.dailySnapshots = [{ date: '2025-12-31', netCny: 50000, totalMarketValueCny: 50000, liabilityCny: 0, cashCny: null, cashModelActive: false, rates: { CNY: 1, USD: 7.1, HKD: 0.91 }, holdings: [] }]; first.yearlyArchives = []; first.cashFlows.push({ id: 'cf_early', date: '2025-06-01', type: 'deposit', amountCny: 12345, note: '' });
  first.dividendLedger = first.dividendLedger.map((item, index) => (payoutKey(item) === DUE ? { ...item, confidence: 'replayed' } : index ? item : { ...item, exDate: '2025-07-01', payDate: '2025-07-02', receivedDate: '2025-07-02', sourceId: `${item.symbol}|2025-07-01|${item.amountPerShare}|${item.currency}`, confirmed: true, confidence: 'confirmed', receiptStatus: 'received' }));
  const odd = copy(normal.market); Object.values(odd.quotes).forEach((quote, index) => { quote.price = Number((quote.price + 0.0037 * (index + 1)).toFixed(4)); }); first.holdings.forEach((item, index) => { item.quantity += index + 1; item.shares = item.quantity; });
  cases.push({ id: 'first-year', book: first, market: odd, days: ['2026-01-05', DAY, '2027-01-05'] });
  assert.ok(cases.length > 20); const python = inPython(cases);
  cases.forEach((item, index) => {
    const [page, node] = [walk(inBrowser, item), walk(inNode, item)];
    item.days.forEach((day, step) => { const want = facts(page[step], item.market); assert.deepEqual(facts(node[step], item.market), want, `Node ${item.id} ${day}`); assert.deepEqual(facts(python[index][step], item.market), want, `Python ${item.id} ${day}`); });
    assert.equal(settlePortfolio(copy(node.at(-1)), item.market, item.days.at(-1)).changed, false, item.id); assert.equal(python[index].at(-1), false, `Python 重复结算 ${item.id}`);
  });
  // 样本里确实有首年归档，也有新建的派息
  const plain = walk(inNode, cases.find(({ id }) => id === 'normal')).at(-1); assert.ok(plain.yearlyArchives.length >= 2); assert.ok(walk(inNode, cases.at(-1))[0].yearlyArchives[0].dividendYieldRate > 0); assert.ok(plain.dividendLedger.some((item) => item.confidence === 'estimated'));
});

/* 行情停在旧的一天，还没收录后来那次派息 */
const stale = (change = () => {}, at = '2026-07-15T07:00:00Z') => { const market = copy(normal.market); market.updatedAt = at; Object.values(market.quotes).forEach((quote) => { if (quote.dividendUpdatedAt) quote.dividendUpdatedAt = at; }); const quote = market.quotes['600900.SH']; quote.dividends = quote.dividends.filter((item) => item.exDate < '2026-07-15'); change(quote.dividends, market); return market; };
const reworded = { symbol: '600900.SH', exDate: '2026-07-29', payDate: '2026-08-17', amountPerShare: 0.127, currency: 'CNY', source: 'eastmoney' };
const waits = (book) => book.dividendLedger.filter((item) => item.symbol === '600900.SH' && item.exDate > '2026-07-15').map(payoutKey);

test('过期的行情不清掉新记录；旧说法不另成一笔；行情真的更新了、公告撤回了才清掉。Node 和 Python 一样', () => {
  const fresh = '2026-08-18T07:00:00Z';
  const cases = [
    ['还没收录', stale(), [DUE]],
    ['只有这一只的派息是旧的', stale((list, market) => { market.updatedAt = fresh; }), [DUE]],
    ['没写时间', stale((list, market) => { delete market.updatedAt; Object.values(market.quotes).forEach((quote) => delete quote.dividendUpdatedAt); }), [DUE]],
    ['列的是旧说法', stale((list) => list.push(reworded)), [DUE]],
    ['更新了，已经撤回', stale(() => {}, fresh), []],
    ['更新了，改了口', stale((list) => list.push(reworded), fresh), ['600900.SH|2026-07-29|0.127|CNY']]
  ].map(([id, market, want]) => ({ id, market, want, book: legacy(own(normal)), days: [DAY, after(DAY, 1), after(DAY, 2)] }));
  const python = inPython(cases);
  cases.forEach((item, index) => { walk(inNode, item).forEach((book, step) => { assert.deepEqual(waits(book), item.want, `Node ${item.id} ${step}`); assert.deepEqual(waits(python[index][step]), item.want, `Python ${item.id} ${step}`); }); assert.equal(python[index].at(-1), false, item.id); });
});

test('删掉的派息，数据源改了除权日或金额也不回来；确认过的不多出一笔。Node 和 Python 一样', () => {
  const market = stale((list) => list.push(reworded), '2026-08-18T07:00:00Z');
  const gone = legacy(own(normal)); gone.dividendLedger = gone.dividendLedger.filter((item) => payoutKey(item) !== DUE); gone.dividendLedgerIgnored = [DUE]; gone.dividendLedgerTombstones = [{ sourceId: DUE, incomeDate: '2026-08-17' }];
  const paid = legacy(own(normal)); paid.dividendLedger = paid.dividendLedger.map((item) => (payoutKey(item) === DUE ? { ...item, confirmed: true, receiptStatus: 'received', confidence: 'confirmed', receivedDate: '2026-08-17' } : item));
  const cases = [['删掉', gone, []], ['确认', paid, [DUE]]].map(([id, book, want]) => ({ id, book, want, market, days: [DAY, after(DAY, 1)] })); const python = inPython(cases);
  cases.forEach((item, index) => walk(inNode, item).forEach((book, step) => { assert.deepEqual(waits(book), item.want, `Node ${item.id}`); assert.deepEqual(waits(python[index][step]), item.want, `Python ${item.id}`); }));
});

test('过期行情跨过年底：放回来的派息仍算有来源，归档不退回旧数；账上新旧两种说法都在时只留新的。Node 和 Python 一样', () => {
  const lone = legacy(own(normal)); lone.dividendLedger = lone.dividendLedger.filter((item) => payoutKey(item) === DUE); lone.yearlyArchives = [{ year: 2026, dividendCny: 999, dividendYieldRate: 0.5, yearEndNetCny: 1, netInflowCny: 0, capitalReturnCny: null, capitalReturnRate: null, archivedAt: '', source: 'auto' }];
  const quiet = stale((list, market) => { Object.entries(market.quotes).forEach(([symbol, quote]) => { quote.dividends = symbol === '600900.SH' ? [{ ...reworded, exDate: '2024-07-01', payDate: '2024-07-02' }] : []; }); });
  const both = legacy(own(normal)); const due = both.dividendLedger.find((item) => payoutKey(item) === DUE); both.dividendLedger.push({ ...due, id: 'old', exDate: reworded.exDate, amountPerShare: reworded.amountPerShare, sourceId: '600900.SH|2026-07-29|0.127|CNY' });
  const cases = [{ book: lone, market: quiet, days: ['2027-01-05', '2027-01-06'] }, { book: both, market: stale((list) => list.push(reworded)), days: [DAY, after(DAY, 1)] }]; const python = inPython(cases);
  cases.forEach((item, index) => walk(inNode, item).forEach((book, step) => { assert.deepEqual(waits(book), [DUE]); assert.deepEqual(waits(python[index][step]), [DUE]); const [node, other] = [book, python[index][step]].map((one) => facts(one, item.market).archives); assert.deepEqual(other, node); if (!index) assert.equal(node.find(({ year }) => year === 2026).dividendCny, 0); }));
});

/* ── 新账本 ── */
const see = (book, sample, day = sample.today, market = sample.market) => openLedger(JSON.stringify(book), { market, reports: sample.reports, fundamentals: sample.fundamentals, prices: sample.prices, benchmark: sample.benchmark, today: noon(day), supported: LEDGER_VERSION }).view;
const settle = (book, day, market = normal.market) => settlePortfolio(book, market, day);

test('新账本：结算前后，页面上的总数、派息、收益、归档一个都不变；重复结算不再改', () => {
  for (const sample of USABLE) {
    const book = bookOf(sample); const before = JSON.stringify(book); const { portfolio, changed } = settle(book, sample.today, sample.market);
    assert.equal(JSON.stringify(book), before, '不改传进来的账本');
    const [old, now] = [see(book, sample), see(portfolio, sample)];
    for (const part of ['totals', 'dividends', 'returns', 'positions', 'closed', 'years', 'yearly']) assert.deepEqual(copy({ part: now[part] ?? null }), copy({ part: old[part] ?? null }), `${sample.id} ${part}`);
    const again = settle(portfolio, sample.today, sample.market); assert.deepEqual([again.changed, again.portfolio === portfolio], [false, true], sample.id);
    if (!changed) assert.equal(portfolio, book);
  }
});

test('新账本：只补当天快照、当年持仓和新公告的派息，别的原文不动，不认识的字段也在', () => {
  const book = { ...bookOf(normal), future: { a: 1 }, revisions: [{ id: 'rv_x', at: '2026-08-01T00:00:00Z', family: 'cashFlows', recordId: 'none', before: null, after: null }] };
  let now = book; for (const day of [DAY, after(DAY, 1), after(DAY, 5)]) now = settle(now, day).portfolio;
  const [left, right] = [book, now].map(({ dailySnapshots, yearlyHoldings, dividendLedger, ...rest }) => rest); assert.deepEqual(right, left);
  assert.deepEqual([DAY, after(DAY, 1), after(DAY, 5)].map((day) => now.dailySnapshots.filter((item) => item.date === day).length), [1, 1, 1]);
  assert.deepEqual(now.dailySnapshots.filter((item) => item.date < DAY), book.dailySnapshots.filter((item) => item.date < DAY)); assert.equal(now.yearlyHoldings.find((item) => item.year === 2026).date, after(DAY, 5));
  const kept = new Map(now.dividendLedger.map((item) => [payoutKey(item), item])); book.dividendLedger.filter((item) => item.confirmed).forEach((item) => assert.equal(kept.get(payoutKey(item)), item));
});

test('新账本：缺报价的那天不写快照，也不当成 0；没有行情时什么都不改', () => {
  const market = copy(normal.market); market.quotes['600900.SH'].price = null; const book = bookOf(normal); const day = after(DAY, 1);
  const result = settle(book, day, market); assert.equal(result.portfolio.dailySnapshots.some((item) => item.date === day), false); assert.equal(result.stats.snapshotAdded, false);
  const bare = { ...book, quotes: {} }; assert.equal(settle(bare, day, null).portfolio.dailySnapshots.some((item) => item.date === day), false);
});

/* 08-20 除权的新公告 */
const NEW = '601006.SH|2026-08-20|0.15|CNY';
const announced = (payDate = '') => { const market = copy(normal.market); market.updatedAt = '2026-08-21T09:00:00Z'; const quote = market.quotes['601006.SH']; quote.dividendUpdatedAt = market.updatedAt; quote.dividends = [...(quote.dividends || []), { symbol: '601006.SH', exDate: '2026-08-20', payDate, amountPerShare: 0.15, currency: 'CNY', source: 'eastmoney' }]; return market; };
const rowOf = (book, key = NEW) => book.dividendLedger.find((item) => payoutKey(item) === key);

test('新公告存进账本，行情退回旧的也还在；后来公布的派付日补上；用户改过期的不动', () => {
  const day = '2026-08-21'; const one = settle(bookOf(normal), day, announced()); assert.equal(one.stats.ledgerAdded, 1); assert.deepEqual([rowOf(one.portfolio).shares, rowOf(one.portfolio).confirmed], [4000, false]);
  const back = settle(one.portfolio, '2026-08-22', normal.market); assert.ok(rowOf(back.portfolio)); assert.equal(waitingOf(see(back.portfolio, normal, '2026-08-22')).filter((item) => item.symbol === '601006.SH').length, 1);
  const two = settle(back.portfolio, '2026-08-23', announced('2026-08-28')); assert.deepEqual([rowOf(two.portfolio).payDate, two.stats.ledgerAdded, two.stats.ledgerUpdated], ['2026-08-28', 0, 1]);
  const mine = { ...one.portfolio, dividendLedger: one.portfolio.dividendLedger.map((item) => (payoutKey(item) === NEW ? { ...item, payDate: '2026-09-09', payDateSource: 'manual' } : item)) }; const typed = announced('2026-08-28'); typed.quotes['601006.SH'].dividends.at(-1).kind = 'special';
  assert.equal(rowOf(settle(mine, '2026-08-23', typed).portfolio), rowOf(mine), '原样留着'); assert.equal(rowOf(settle(one.portfolio, '2026-08-23', typed).portfolio).kind, 'special');
  // 记账以前按当前持股倒推的旧记录，也不去补
  const past = { ...rowOf(one.portfolio), exDate: '2024-07-01', sourceId: '601006.SH|2024-07-01|0.2|CNY', amountPerShare: 0.2, payDate: '', sharesSource: 'current', confidence: 'estimated' }; typed.quotes['601006.SH'].dividends.push({ symbol: '601006.SH', exDate: '2024-07-01', payDate: '2024-07-05', amountPerShare: 0.2, currency: 'CNY', source: 'eastmoney' });
  const old = { ...one.portfolio, dividendLedger: [past, ...one.portfolio.dividendLedger] }; assert.ok(old.positionOpeningDate > past.exDate, '倒推的在记账以前'); assert.equal(rowOf(settle(old, '2026-08-23', typed).portfolio, past.sourceId), past);
});

test('由更新的版本保存的、损坏的、改过内容的文件都拒绝', () => {
  const book = bookOf(normal); assert.throws(() => settle({ ...book, version: LEDGER_VERSION + 1 }, DAY), /更新的版本/); assert.throws(() => settle({ ...book, holdings: null }, DAY), /读不出来/); assert.throws(() => settle({ ...own(normal), version: LEDGER_VERSION }, DAY), /newer/);
  const file = JSON.parse(writeExchange(book)); assert.throws(() => settleText(JSON.stringify({ ...file, ledger: { ...book, liabilityCny: 1 } }), normal.market, DAY), /不完整/); assert.throws(() => settleText(JSON.stringify({ ...file, format: 9 }), normal.market, DAY), /更新的版本/);
});

/* ── 和设备同时改 ── */
async function device(book, { day = '2026-08-21', market = announced() } = {}) {
  const backend = createMemoryBackend(); const env = () => ({ market, today: noon(day), now: noon(day).getTime() });
  const ledger = createLedger({ store: createLedgerStore({ backend, readLegacy: () => JSON.stringify(book) }), env, pause: async () => {} }); assert.equal((await ledger.open()).status, 'ok'); let step = 0;
  return { ledger, env, run: async (intent) => { const answer = await ledger.submit(intent, { op: `s${step += 1}` }); assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; } };
}
const receive = (values = {}) => ({ kind: 'receipt', id: NEW, seen: 'auto', values: { date: '2026-08-21', ...values } });

test('后台结算和设备同时改：自动合好不用问，用户确认、删掉、记的买卖都以用户的为准', async () => {
  for (const [name, act, check] of [
    ['确认到账', (it) => it.run(receive()), (book) => assert.equal(rowOf(book).confirmed, true)],
    ['删掉', (it) => it.ledger.remove('dividendLedger', NEW).then((answer) => assert.equal(answer.ok, true, JSON.stringify(answer))), (book) => assert.equal(rowOf(book), undefined)],
    ['入金', (it) => it.run({ kind: 'cash', values: { date: '2026-08-21', type: 'deposit', amountCny: '500', note: '' } }), (book, base) => assert.equal(book.currentCashCny, base.currentCashCny + 500)]
  ]) {
    const it = await device(own(normal)); const base = copy(it.ledger.snapshot); const cloud = settle(copy(base), '2026-08-21', announced()).portfolio; await act(it);
    for (const given of [base, null]) { const merged = mergeBooks(given, it.ledger.snapshot, cloud, it.env()); assert.ok(merged.snapshot, `${name}：${JSON.stringify(merged.conflicts || merged.stuck)}`); check(merged.snapshot, base); assert.equal(merged.snapshot.dailySnapshots.filter((item) => item.date === '2026-08-21').length, 1); if (name === '确认到账') assert.equal(merged.snapshot.currentCashCny, it.ledger.snapshot.currentCashCny); }
  }
});

test('打开到账表单以后，后台把这条公告存进了账本：照常保存，不说别处改过；真被改过的仍会说', async () => {
  const base = own(normal); const settled = settle(upgradeSnapshot(base), '2026-08-21', announced()).portfolio;
  const it = await device(base); assert.equal((await it.ledger.absorb(() => ({ snapshot: { ...it.ledger.snapshot, dividendLedger: settled.dividendLedger } }))).ok, true); assert.ok(rowOf(it.ledger.snapshot)); assert.equal(it.ledger.preview(receive()).ok, true);
  await it.run(receive()); assert.equal(it.ledger.preview(receive({ amount: '1' })).problem.code, 'changed-elsewhere');
});

/* ── 读写文件 ── */
const cloudOf = (text) => { const cloud = { text, version: 'v1', writes: 0, between: null, read: async () => ({ text: cloud.text, version: cloud.version }), write: async (next, version) => { cloud.between?.(); if (version !== cloud.version) throw new RemoteError('changed', 409); cloud.text = next; cloud.version += '+'; cloud.writes += 1; } }; return cloud; };
const options = { market: normal.market, today: after(DAY, 1) };

test('写回以前云端又变了：重新读重新算，两边的都在；一直在变就放弃，不覆盖', async () => {
  const cloud = cloudOf(writeExchange(bookOf(normal))); let once = true;
  cloud.between = () => { if (!once) return; once = false; const { snapshot } = readExchange(cloud.text); cloud.text = writeExchange({ ...snapshot, liabilityCny: 777 }); cloud.version = 'v2'; };
  assert.equal((await settleFile(cloud, { ...options, ledger: true })).changed, true); const { status, snapshot } = readExchange(cloud.text); assert.deepEqual([status, snapshot.liabilityCny, cloud.writes, snapshot.dailySnapshots.at(-1).liabilityCny], ['ok', 777, 1, 777]);
  assert.equal((await settleFile(cloud, { ...options, ledger: true })).changed, false); assert.equal(cloud.writes, 1, '没有变化不写');
  const busy = cloudOf(writeExchange(bookOf(normal))); busy.between = () => { busy.version += 'x'; }; await assert.rejects(settleFile(busy, { ...options, ledger: true }), (error) => error.kind === 'changed'); assert.equal(busy.writes, 0);
});

test('只算不写；新账本的文件里不是新账本时不接着写', async () => {
  const cloud = cloudOf(writeExchange(bookOf(normal))); assert.equal((await settleFile(cloud, { ...options, dryRun: true })).changed, true); assert.equal(cloud.writes, 0);
  const wrong = cloudOf(JSON.stringify(own(normal))); await assert.rejects(settleFile(wrong, { ...options, ledger: true }), /应当是新账本/); assert.equal(wrong.writes, 0); await assert.rejects(settleFile({ read: async () => null }, options), /没有这份/);
});

test('超过 1 MB 的文件也读得到；凭据只在请求头里', async () => {
  const text = writeExchange(bookOf(normal)); const url = 'https://api.github.com/repos/a/b/contents/data/ledger-v3.json'; const calls = []; let sent = '';
  const answer = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
  const fetch = async (address, init = {}) => { calls.push([init.method || 'GET', address]); assert.equal(init.headers.Authorization, 'Bearer secret'); if (init.method === 'PUT') { sent = JSON.parse(init.body); return answer({ content: { sha: 'n' } }); } return answer(address === url ? { sha: 's1', size: 2e6, encoding: 'none', content: '' } : { content: Buffer.from(text).toString('base64') }); };
  const file = createRepoFile({ url, token: () => 'secret', fetch, message: 'm' }); assert.equal((await settleFile(file, { ...options, ledger: true })).changed, true);
  assert.deepEqual(calls.map(([method, address]) => `${method} ${address.split('/repos/a/b/')[1]}`), ['GET contents/data/ledger-v3.json', 'GET git/blobs/s1', 'PUT contents/data/ledger-v3.json']); assert.equal(sent.sha, 's1'); assert.equal(readExchange(Buffer.from(sent.content, 'base64').toString('utf8')).status, 'ok');
});

test('日期按香港时间：机器在 UTC、任务晚了几小时也不记错天', () => {
  assert.deepEqual(['2026-12-28T15:59:00Z', '2026-12-28T16:00:00Z', '2026-12-28T20:16:25Z', '2026-12-31T16:30:00Z'].map((at) => hongKongDay(new Date(at))), ['2026-12-28', '2026-12-29', '2026-12-29', '2027-01-01']);
});

test('命令行：两种账本都能结算；只算不写时文件不变；Python 版读到新格式退出并且不写', () => {
  const folder = mkdtempSync(join(tmpdir(), 'bebop-settle-'));
  try {
    const at = (name) => join(folder, name); writeFileSync(at('market.json'), JSON.stringify(normal.market)); const book = writeExchange(bookOf(normal)); writeFileSync(at('ledger-v3.json'), book); writeFileSync(at('portfolio.json'), JSON.stringify(legacy(own(normal))));
    // 换到 UTC 的机器上算，结果和本机一样
    const run = (name, ...more) => { const answer = spawnSync(process.execPath, ['scripts/settle_private_portfolio.mjs', '--portfolio', at(name), '--market', at('market.json'), '--today', after(DAY, 1), ...more], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }); assert.equal(answer.status, 0, answer.stderr); return JSON.parse(answer.stdout); };
    assert.deepEqual([run('ledger-v3.json', '--dry-run').written, readFileSync(at('ledger-v3.json'), 'utf8') === book], [false, true]);
    const done = run('ledger-v3.json'); assert.deepEqual([done.rules, done.format, done.written], [SETTLE_VERSION, 'ledger', true]); const { status, snapshot } = readExchange(readFileSync(at('ledger-v3.json'), 'utf8')); assert.equal(status, 'ok'); assert.deepEqual(copy(snapshot.dailySnapshots.at(-1)), copy(settle(bookOf(normal), after(DAY, 1)).portfolio.dailySnapshots.at(-1)));
    assert.equal(run('ledger-v3.json').changed, false); assert.equal(run('portfolio.json').format, 'portfolio'); assert.equal(run('portfolio.json').changed, false);
    for (const text of [readFileSync(at('ledger-v3.json'), 'utf8'), JSON.stringify(snapshot), JSON.stringify({ state: own(normal) }), '{}', '[]']) {
      writeFileSync(at('wrong.json'), text); const answer = spawnSync('python', ['scripts/settle_private_portfolio.py', '--portfolio', at('wrong.json'), '--market', at('market.json'), '--today', DAY], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
      assert.notEqual(answer.status, 0); assert.match(answer.stderr, /invalid portfolio snapshot/); assert.equal(readFileSync(at('wrong.json'), 'utf8'), text);
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
