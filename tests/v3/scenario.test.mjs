/* J3：展期、情景推演和交收缺口。答案都是手算的，写在注释里。全部用合成账本，港元汇率先按 1，方便核对原币 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { check, equal, mergeBooks, pair } from './sync-kit.mjs';
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { lostFrom, newProblems, problemsOf } = await import('../../src/storage/ledger-check.js');
const { readExchange, writeExchange } = await import('../../src/storage/exchange.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { plan, sameContent } = await import('../../src/commands/plan.js');
const { state } = await import('../../src/state.js');
const { buildScenario, settlesOn } = await import('../../src/selectors/scenario.js');
const { PAGES } = await import('../../src/pages/index.js'); const { SHEETS } = await import('../../src/pages/sheets.js'); const { createFormat } = await import('../../src/ui/format.js');

const HK = '00700.HK'; const DAY = '2026-08-18'; const OPEN = '2026-08-03';
const near = (left, right, say = '') => assert.ok(left !== null && Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);
const copy = (value) => JSON.parse(JSON.stringify(value));
const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const feed = (day, price, HKD = 1) => ({ ok: true, updatedAt: `${day}T07:00:00Z`, rates: { CNY: 1, USD: 7, HKD }, quotes: { ...(price ? { [HK]: { symbol: HK, name: '示例港股', price, previousClose: price, dividendPerShareTtm: 0, market: 'HK', currency: 'HKD', dividends: [], tradedOn: day } } : {}), AAPL: { symbol: 'AAPL', name: '示例美股', price: 100, previousClose: 100, dividendPerShareTtm: 0, market: 'US', currency: 'USD', dividends: [], tradedOn: day } } });
const purse = (more = {}) => ({ type: 'portfolio-snapshot', version: 5, holdings: [], quotes: {}, rates: { CNY: 1, USD: 7, HKD: 1 }, nextId: 1, liabilityCny: 0, currentCashCny: 100000, currentCashAsOfDate: '2026-01-01', positionOpeningDate: '2026-01-01', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], ...more });
function desk({ raw = purse(), price = 140, rate = 1, day = DAY } = {}) {
  let snapshot = upgradeSnapshot(raw); let turn = 0; const now = { day, price, rate };
  const env = () => { const today = new Date(`${now.day}T12:00:00`); return { market: feed(now.day, now.price, now.rate), today, now: today.getTime() + turn * 1000 }; };
  const run = (intent, op = `t${turn += 1}`) => {
    const kept = JSON.stringify(snapshot); const answer = plan(snapshot, intent, { ...env(), op }); assert.equal(JSON.stringify(snapshot), kept, '试算动了原账');
    if (!answer.ok) return answer;
    assert.deepEqual([...newProblems(snapshot, answer.snapshot), ...lostFrom(snapshot, answer.snapshot, answer.intent)].map((one) => one.key), []);
    snapshot = copy(answer.snapshot); return answer;
  };
  const ok = (intent, op) => { const answer = run(intent, op); assert.equal(answer.ok, true, JSON.stringify(answer.problem)); return answer; };
  const fails = (intent) => { const answer = run(intent); assert.equal(answer.ok, false, JSON.stringify(intent)); return [answer.problem.code, answer.problem.field ?? '']; };
  const view = () => openLedger(JSON.stringify(snapshot), { ...env(), supported: LEDGER_VERSION }).view;
  return { now, run, ok, fails, view, get book() { return snapshot; }, get cash() { return snapshot.currentCashCny; }, option: (id) => view().options.find((item) => item.id === id) };
}
const put = (values = {}) => ({ kind: 'option', values: { right: 'put', symbol: HK, expiry: '2026-08-28', strike: '145', contracts: '1', multiplier: '200', date: OPEN, price: '5', net: '', fee: '', fxRate: '1', code: '', note: '', ...values } });
const call = (values = {}) => put({ right: 'call', strike: '160', price: '3', expiry: '2026-09-25', ...values });
const buy = (values = {}) => ({ kind: 'trade', values: { date: OPEN, symbol: HK, side: 'buy', shares: '200', price: '100', fxRate: '1', feeCny: '', bucket: 'core', note: '', ...values } });
const ROLL = { date: DAY, contracts: '1', price: '2', fee: '3', ref: '', expiry: '2026-09-25', strike: '140', newPrice: '4', newFee: '2', newRef: '', fxRate: '1' };
const roll = (option, values = {}) => ({ kind: 'roll', option, values: { ...ROLL, ...values } });
const facts = ({ revisions, dailySnapshots, yearlyHoldings, ledgerInfo, quotes, nextId, recordTombstones, ...rest }) => copy({ ...rest, options: (rest.options || []).map(({ updatedAt, ...item }) => item) });

/* ── 展期 ── */
test('展期：两张收 5 费 10，展期一张：2 元买回费 3，新卖 4 元费 2。净收 395，已实现 592，两笔各留凭据', () => {
  const book = desk(); book.ok(put({ contracts: '2', fee: '10', ref: 'A-1' }), 'a'); assert.equal(book.cash, 101990);
  const { effect, revision } = book.ok(roll('op_a', { ref: 'B-1', newRef: 'B-2' }), 'b');
  // 买回 2×200+3=403，新收 4×200−2=798；负债 2,000 → 1,000+800；净资产 99,990 → 102,385−1,800
  assert.deepEqual([effect.cash.delta, effect.option.roll.paid, effect.option.roll.received, effect.option.roll.net, effect.option.event.realized, effect.option.roll.due], [395, 403, 798, 395, 592, 28000]);
  assert.deepEqual([effect.option.owedCny, effect.option.netCny, book.cash], [[2000, 1800], [99990, 100585], 102385]);
  const [old, next] = [book.option('op_a'), book.option('op_b_t')];
  assert.deepEqual([old.left, old.events[0].ref, old.events[0].kind, old.events[0].rolledTo, next.ref, next.rolledFrom], [1, 'B-1', 'close', 'op_b_t', 'B-2', { option: 'op_a', leg: 'oe_b' }]);
  assert.equal(book.book.trades.length, 0, '展期不动股票');
  // 一路净收付 995−403+798，结果 592 加新合约浮动 798−800
  for (const item of [old, next]) assert.deepEqual([item.chain.contracts, item.chain.cash, item.chain.realized, item.chain.gain, item.chain.result], [1, 1390, 592, -2, 590]);
  assert.deepEqual([revision.rolled, book.book.revisions.at(-1).lead], ['op_b_t', revision.id]);
});
test('接着再展一次：净收付和累计结果分开累加，原来没展期的那张不算进来', () => {
  const book = desk(); book.ok(put({ contracts: '2', fee: '10' }), 'a'); book.ok(roll('op_a'), 'b'); book.now.day = '2026-09-10';
  book.ok(roll('op_b_t', { date: '2026-09-10', price: '3', fee: '', expiry: '2026-10-30', strike: '135', newPrice: '6', newFee: '' }), 'c');
  // 又净收 1,200−600；第二张实现 798−600=198
  const { chain } = book.option('op_c_t'); assert.deepEqual([chain.steps.map((item) => item.net), chain.cash, chain.realized, chain.gain, chain.result, chain.root], [[395, 600], 1990, 790, 0, 790, 'op_a']);
  book.ok({ kind: 'close', option: 'op_a', values: { date: '2026-08-20', contracts: '1', price: '9', fee: '', fxRate: '1' } }); assert.equal(book.option('op_c_t').chain.result, 790, '没展期的那张另算');
});
test('展期一次撤销两笔一起撤，恢复也一起；从新合约那边撤也一样；后来改过一笔就不能整个撤', () => {
  const book = desk(); book.ok(put(), 'a'); const before = facts(book.book); const { revision } = book.ok(roll('op_a'), 'b'); const after = facts(book.book);
  const undone = book.ok({ kind: 'undo', id: revision.id }, 'u'); assert.deepEqual(facts(book.book), before); assert.deepEqual(book.book.recordTombstones.optionIds, ['op_b_t']);
  book.ok({ kind: 'undo', id: undone.revision.id }, 'v'); assert.deepEqual(facts(book.book), after); assert.deepEqual(book.book.recordTombstones.optionIds, []); assert.ok(book.option('op_b_t').chain);
  book.ok({ kind: 'undo', id: book.book.revisions.at(-1).id }, 'w'); assert.deepEqual(facts(book.book), before, '从新合约那条修订撤');
  book.ok({ kind: 'undo', id: book.book.revisions.at(-1).id }, 'x'); book.ok({ kind: 'option', id: 'op_b_t', values: { ...book.book.options.find((item) => item.id === 'op_b_t'), note: '改' } });
  assert.deepEqual(book.fails({ kind: 'undo', id: book.book.revisions.at(-3).id }), ['later-change', '']);
  // 各改各的：删掉买回，新合约还在，只是不再连着
  book.ok({ kind: 'remove', family: 'options', id: 'op_a', leg: 'oe_b' }); assert.deepEqual([book.option('op_a').left, book.option('op_b_t').left, book.option('op_b_t').chain, book.option('op_b_t').rolledFrom], [1, 1, undefined, undefined]);
});
test('同一张先平一张、再展一张：连着的是展期那一次；历史里少了一头，剩下的照样能撤', () => {
  const book = desk(); book.ok(put({ contracts: '2' }), 'a'); book.ok({ kind: 'close', option: 'op_a', values: { date: '2026-08-10', contracts: '1', price: '1', fee: '', fxRate: '1' } }, 'k'); const { revision } = book.ok(roll('op_a'), 'b');
  assert.deepEqual(book.option('op_a').events.map((item) => item.rolledTo), [undefined, 'op_b_t']); assert.deepEqual(book.option('op_b_t').chain.steps.map((item) => item.paid), [403]);
  const lone = copy(book.book); lone.revisions = lone.revisions.filter((item) => item.lead !== revision.id); const answer = plan(lone, { kind: 'undo', id: revision.id }, { market: feed(DAY, 140), today: new Date(`${DAY}T12:00:00`), now: Date.parse(`${DAY}T06:00:00Z`), op: 'z' });
  assert.ok(answer.ok, JSON.stringify(answer.problem)); assert.deepEqual([answer.snapshot.options.length, answer.snapshot.options.find((item) => item.id === 'op_a').events.length], [2, 1]);
});
test('展期填错：指到哪一格，账一个字不动', () => {
  const book = desk(); book.ok(put({ ref: 'A-1' }), 'a'); const kept = JSON.stringify(book.book);
  assert.deepEqual([['newPrice', ''], ['price', ''], ['newFee', '900'], ['strike', ''], ['expiry', ''], ['newFee', '-1'], ['contracts', '2'], ['newRef', 'A-1'], ['ref', 'A-1'], ['date', '2026-08-02']].map(([field, value]) => book.fails(roll('op_a', { [field]: value }))),
    [['blank', 'newPrice'], ['blank', 'price'], ['fee-too-large', 'newFee'], ['blank', 'strike'], ['blank', 'expiry'], ['too-small', 'newFee'], ['option-over', 'contracts'], ['same-ref', 'newRef'], ['same-ref', 'ref'], ['before-open', 'date']]);
  assert.deepEqual([book.fails(roll('op_a', { expiry: '2026-08-28', strike: '145' })), book.fails(roll('op_a', { ref: 'X', newRef: 'X' })), book.fails(roll('op_a', { expiry: '2026-08-17' }))], [['roll-same', 'expiry'], ['same-ref', 'newRef'], ['expiry-early', 'expiry']]);
  assert.equal(JSON.stringify(book.book), kept);
});
test('同一次展期重交认得出，填的不一样也认得出；备份读回来还连着', () => {
  const book = desk(); book.ok(put(), 'a'); const { revision } = book.ok(roll('op_a'), 'b'); const list = book.book.revisions; const lead = list.find((item) => item.id === revision.id);
  const same = (values) => sameContent('roll', values, lead.after, lead.leg, lead, list);
  assert.deepEqual([same(ROLL), same({}), same({ newPrice: '4.0' }), same({ newPrice: '4.1' }), same({ price: '2.1' }), same({ expiry: '2026-10-30' }), same({ newRef: 'Z' })], [true, true, true, false, false, false, false]);
  assert.deepEqual(facts(readExchange(writeExchange(book.book)).snapshot), facts(book.book));
});
test('外币展期：各用当天的汇率折，原币凭据不变；校准以前的展期不再动现金', () => {
  const book = desk({ rate: 0.9 }); book.ok(put({ fxRate: '0.9' }), 'a'); assert.equal(book.cash, 100900); const { effect } = book.ok(roll('op_a', { fxRate: '0.92' }), 'b');
  near(effect.cash.delta, 363.40, '395×0.92'); assert.deepEqual([effect.option.roll.net, effect.option.roll.netCny], [395, 363.4]);
  const later = desk(); later.ok(put(), 'a'); later.ok({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); const early = later.ok(roll('op_a', { date: '2026-08-10' }), 'b'); assert.deepEqual([early.effect.cash.delta, early.effect.absorbed, later.cash], [0, true, 50000]);
});

/* ── 展期遇上几台设备 ── */
const market = feed(DAY, 140); const rawBook = JSON.stringify(purse());
async function desks(lot = {}) { const { one, two, cloud } = await pair({ raw: rawBook }); for (const item of [one, two]) { item.at.market = market; item.at.now = Date.parse(`${DAY}T02:00:00Z`); } await one.submit(put(lot)); await check(one); await check(two); return { one, two, cloud, id: one.book().options[0].id }; }
const tally = (book) => [book.currentCashCny, book.options.length, book.options.flatMap((item) => item.events).length];
const settle = async (item, side) => { const { conflicts } = await check(item, 'conflict'); const done = await item.sync.resolve(Object.fromEntries(conflicts.map(({ key }) => [key, side]))); assert.equal(done.phase, 'synced', JSON.stringify(done.conflicts?.map((one) => one.key))); return conflicts.length; };
test('展期传上去丢了回执，另一台撤销，重连不带回来；恢复后两台都回来，只算一次', async () => {
  const { one, two, id } = await desks(); await two.submit(roll(id)); two.at.lose = true; await check(two, 'offline'); one.at.now = two.at.now + 60000; await check(one); assert.deepEqual(tally(one.book()), [101395, 2, 1]);
  const lead = one.book().revisions.find((item) => item.rolled); assert.ok((await one.ledger.undo(lead.id)).ok); await check(one); two.at.now = one.at.now + 60000;
  for (const item of [two, one, two]) { await check(item); assert.deepEqual(tally(item.book()), [101000, 1, 0]); }
  assert.ok((await one.ledger.undo(one.book().revisions.findLast((item) => item.rolled).id)).ok); await check(one); await check(two); equal(one, two); assert.deepEqual(tally(two.book()), [101395, 2, 1]); assert.deepEqual(problemsOf(two.book()), []);
});
test('撤销以后旧设备又改过新合约：展期是一件事，只问一次', async () => {
  for (const side of ['mine', 'theirs']) {
    const { one, two, id } = await desks(); await two.submit(roll(id)); two.at.lose = true; await check(two, 'offline'); one.at.now = two.at.now + 60000; await check(one); await one.ledger.undo(one.book().revisions.find((item) => item.rolled).id); await check(one); two.at.now = one.at.now + 60000;
    const next = two.book().options.find((item) => item.rolledFrom); await two.submit({ kind: 'option', id: next.id, values: { ...next, note: '后来改的' } }); assert.equal(await settle(two, side), 1);
    await check(one); await check(two); equal(one, two); assert.deepEqual(tally(one.book()), side === 'mine' ? [101395, 2, 1] : [101000, 1, 0], side); assert.deepEqual(problemsOf(one.book()), []);
  }
});
test('两台各记了同一次展期：最多问一次，留一次买回、一张新合约，还连着，不重复收付', async () => {
  for (const refs of [{}, { ref: 'F-1' }, { ref: 'F-1', newRef: 'F-2' }]) for (const side of ['mine', 'theirs']) for (const contracts of ['1', '2']) {
    const say = JSON.stringify([refs, side, contracts]); const { one, two, id } = await desks({ contracts }); await one.submit(roll(id, refs)); await check(one); await two.submit(roll(id, refs)); assert.equal((await answerAll(two, side)).length, refs.ref ? 0 : 1, `${say} 单号对得上又一字不差的不问，没有单号的问一次`); await check(one); await check(two); equal(one, two, say);
    assert.deepEqual(tally(two.book()), [100000 + 1000 * Number(contracts) + 395, 2, 1], say); const { options } = two.view(); assert.equal(options.filter((item) => item.chain).length, 2, say); assert.deepEqual(problemsOf(two.book()), [], say);
  }
});
test('一台只记了买回，另一台记成展期，同一个单号：一字不差的不问，新合约不丢，仍连着', async () => {
  for (const side of ['mine', 'theirs']) {
    const { one, two, id } = await desks({ contracts: '2' }); await one.submit({ kind: 'close', option: id, values: { date: DAY, contracts: '1', price: '2', fee: '3', fxRate: '1', ref: 'F-1' } }); await check(one); await two.submit(roll(id, { ref: 'F-1' })); assert.equal((await answerAll(two, side)).length, 0); await check(one); await check(two); equal(one, two);
    assert.deepEqual(tally(two.book()), [102395, 2, 1], side); assert.ok(two.view().options.every((item) => item.chain), side);
    const next = two.book().revisions.find((item) => item.recordId === two.book().options.find((item_) => item_.rolledFrom).id); assert.ok((await two.ledger.undo(next.id)).ok, '留下的那一头还能撤');
  }
});
test('两台各自开仓又各自展期：问前面那张留哪份，后面的跟着走', async () => {
  const { one, two } = await pair({ raw: rawBook }); for (const item of [one, two]) { item.at.market = market; item.at.now = Date.parse(`${DAY}T02:00:00Z`); await item.submit(put()); await item.submit(roll(item.book().options[0].id)); }
  await check(one); assert.equal(await settle(two, 'theirs'), 1); await check(one); equal(one, two); assert.deepEqual(tally(two.book()), [101395, 2, 1]); assert.ok(two.view().options.every((item) => item.chain));
});

/* J3-01：一次展期只算一次。start 是展期以前的现金，两边各自的净收付另算，留哪边就该是哪边的数 */
const TICKETS = { 单号都有: [['C', 'N'], ['C', 'N']], 乙缺新单号: [['C', 'N'], ['C', '']], 甲缺新单号: [['C', ''], ['C', 'N']], 都缺新单号: [['C', ''], ['C', '']], 乙缺买回单号: [['C', 'N'], ['', 'N']], 乙都缺: [['C', 'N'], ['', '']], 都没有单号: [['', ''], ['', '']] };
const SLIPS = { 一样: {}, 新合约费用: { newFee: '0' }, 行权价: { strike: '139' }, 买回费用: { fee: '0' }, 买回价格: { price: '2.1' }, 两处都错: { price: '2.1', newFee: '0' } };
const answerAll = async (item, side) => { const asked = []; let done = await item.sync.check(); for (let turn = 0; turn < 4 && done.phase === 'conflict'; turn += 1) { asked.push(...done.conflicts); done = await item.sync.resolve(Object.fromEntries(done.conflicts.map(({ key }) => [key, side]))); } assert.equal(done.phase, 'synced', JSON.stringify(done.stuck || '')); return asked; };
const settled = async (one, two, say) => { await check(one); await check(two); equal(one, two, say); assert.deepEqual(problemsOf(two.book()), [], say); };
const undoRoll = async (item) => { const done = await item.ledger.undo(item.book().revisions.findLast((one) => one.rolled).id); assert.ok(done.ok, JSON.stringify(done.problem)); };
for (const contracts of ['1', '2']) test(`J3-01 两台各记了同一次展期，有一边漏填或填错，开仓 ${contracts} 张：留一次买回、一张新合约，现金是选的那边的`, async () => {
  for (const [refs, [own, other]] of Object.entries(TICKETS)) for (const [slip, wrong] of Object.entries(SLIPS)) for (const side of ['mine', 'theirs']) for (const lose of [false, true]) {
    // 开了 2 张、单号不全、内容也不同的，可能真是两次，另有一条
    if (contracts === '2' && ['乙都缺', '都没有单号'].includes(refs) && ['行权价', '买回价格', '两处都错'].includes(slip)) continue;
    const say = [refs, slip, side, lose].join(' '); const { one, two, id } = await desks({ contracts }); const start = one.cash();
    await one.submit(roll(id, { ref: own[0], newRef: own[1] })); await two.submit(roll(id, { ref: other[0], newRef: other[1], ...wrong })); const want = side === 'mine' ? two.cash() : one.cash();
    if (lose) { one.at.lose = true; await check(one, 'offline'); } else await check(one);
    const asked = await answerAll(two, side); await settled(one, two, say); assert.deepEqual([...tally(two.book()), asked.length <= 1], [want, 2, 1, true], say); assert.ok(two.view().options.every((item) => item.chain), `${say} 还连着`);
    if (refs === '乙缺新单号' && slip !== '行权价') assert.ok(two.book().options.some((item) => item.ref === 'N'), `${say} 漏填的单号补上`);
    if (lose) continue;
    for (const [here, there] of [[one, two], [two, one]]) { one.at.now = two.at.now = Math.max(one.at.now, two.at.now) + 60000; await undoRoll(here); await check(here); await check(there); equal(one, two, say); assert.deepEqual(tally(there.book()), [start, 1, 0], `${say} 撤销`); await undoRoll(there); await check(there); await check(here); equal(one, two, say); assert.deepEqual(tally(here.book()), [want, 2, 1], `${say} 恢复`); }
  }
});
test('J3-01 真的是两笔的不删：买回各有单号各展一张，两张都留；同一次买回、新合约各有单号，两张凭据都在', async () => {
  for (const side of ['mine', 'theirs']) {
    const apart = await desks({ contracts: '2' }); await apart.one.submit(roll(apart.id, { ref: 'C-1' })); await check(apart.one); await apart.two.submit(roll(apart.id, { ref: 'C-2' })); assert.ok((await answerAll(apart.two, side)).length <= 1); await check(apart.one);
    const lots = await desks({ contracts: '2' }); await lots.one.submit(roll(lots.id, { ref: 'C-1', newRef: 'N-1' })); await check(lots.one); await lots.two.submit(roll(lots.id, { ref: 'C-2', newRef: 'N-2' })); assert.equal((await answerAll(lots.two, side)).length, 0); await settled(lots.one, lots.two); assert.deepEqual(tally(lots.two.book()), [102790, 3, 2]);
    const twice = await desks(); await twice.one.submit(roll(twice.id, { ref: 'C-1', newRef: 'N-1' })); await check(twice.one); await twice.two.submit(roll(twice.id, { ref: 'C-1', newRef: 'N-2' })); await answerAll(twice.two, side); await settled(twice.one, twice.two); assert.deepEqual(tally(twice.two.book()), [101395 + 798, 3, 1]); assert.deepEqual(twice.two.book().options.map((item) => item.ref).filter(Boolean).sort(), ['N-1', 'N-2']);
    const loose = await desks({ contracts: '2' }); await loose.one.submit(roll(loose.id, { ref: 'C-1', newRef: 'N-1' })); await check(loose.one); await loose.two.submit(roll(loose.id, { strike: '139' })); await answerAll(loose.two, side); await settled(loose.one, loose.two); assert.deepEqual(tally(loose.two.book()), [102790, 3, 2], '开了两张、内容又不同，当成两次');
  }
});
test('J3-01 分不清是一次还是两次的，问一声，按答的来：说是同一笔，买回也只留一次；说是两笔，都留着', async () => {
  const answer = async (set, say) => { const { conflicts } = await check(set.two, 'conflict'); const done = await set.two.sync.resolve(Object.fromEntries(conflicts.map((item) => [item.key, item.kind === 'twin' && !item.single ? say : 'theirs']))); assert.equal(done.phase, 'synced', JSON.stringify(done.conflicts?.map((item) => item.key))); await settled(set.one, set.two, say); return conflicts.map((item) => item.kind); };
  for (const [say, want] of [['theirs', [102395, 2, 1]], ['both', [102395 + 375, 3, 2]]]) { const set = await desks({ contracts: '2' }); await set.one.submit(roll(set.id)); await check(set.one); await set.two.submit(roll(set.id, { price: '2.1' })); assert.deepEqual(await answer(set, say), ['twin']); assert.deepEqual(tally(set.two.book()), want, say); }
  // 只有 1 张，两次买回各有单号：买回只能留一次，新合约是不是同一张另问
  for (const [say, want] of [['theirs', [101395, 2, 1]], ['both', [101395 + 798, 3, 1]]]) { const set = await desks(); await set.one.submit(roll(set.id, { ref: 'C-1' })); await check(set.one); await set.two.submit(roll(set.id, { ref: 'C-2' })); assert.deepEqual(await answer(set, say), ['record', 'twin']); assert.deepEqual(tally(set.two.book()), want, say); }
});
test('J3-01 展期以后又了结过：不管留哪边，后来那次不丢，也不多收一份权利金', async () => {
  for (const side of ['mine', 'theirs']) for (const late of ['one', 'two']) for (const kind of ['close', 'assign']) {
    const say = [side, late, kind].join(' '); const set = await desks(); await set.one.submit(roll(set.id, { ref: 'C', newRef: 'N' })); await set.two.submit(roll(set.id, { ref: 'C' })); const item = set[late]; const option = item.book().options.find((one) => one.rolledFrom).id;
    await item.submit({ kind, option, values: { date: DAY, contracts: '1', ...(kind === 'close' ? { price: '1' } : {}), fee: '', fxRate: '1', ref: 'L' } }); await check(set.one); await answerAll(set.two, side); await settled(set.one, set.two, say);
    assert.deepEqual([...tally(set.two.book()), set.two.book().trades.length, set.two.book().options.some((one) => one.ref === 'N')], [101395 - (kind === 'close' ? 200 : 28000), 2, 2, kind === 'close' ? 0 : 1, true], say);
  }
});
test('J3-01 接着又展一次、买回挂在不同开仓、一台分两笔记：都只算一次', async () => {
  for (const side of ['mine', 'theirs']) for (const bare of [false, true]) {
    const say = `${side} ${bare}`; const line = await desks(); for (const item of [line.one, line.two]) { const blank = bare && item === line.two; await item.submit(roll(line.id, { ref: 'C', newRef: blank ? '' : 'N' })); await item.submit(roll(item.book().options.find((one) => one.rolledFrom).id, { ref: blank ? '' : 'C2', newRef: blank ? '' : 'N2', expiry: '2026-10-30', strike: '135', price: '3', fee: '', newPrice: '6', newFee: '' })); }
    await check(line.one); await answerAll(line.two, side); await settled(line.one, line.two, say); assert.deepEqual(tally(line.two.book()), [101995, 3, 2], say); assert.ok(line.two.view().options.every((item) => item.chain), say);
    const cross = await desks({ ref: 'O-1' }); await cross.one.submit(put({ ref: 'O-2', strike: '146' })); await check(cross.one); await check(cross.two); const [left, right] = cross.one.book().options.map((item) => item.id); await cross.one.submit(roll(left, { ref: 'C', newRef: 'N' })); await check(cross.one); await cross.two.submit(roll(right, { ref: 'C', newRef: bare ? '' : 'N' })); await answerAll(cross.two, side); await settled(cross.one, cross.two, say); assert.deepEqual(tally(cross.two.book()), [102395, 3, 1], say);
    const other = await desks({ ref: 'O-1' }); await other.one.submit(put({ ref: 'O-2', strike: '146' })); await check(other.one); await check(other.two); const [from, to] = other.one.book().options.map((item) => item.id); await other.one.submit(roll(from, { ref: bare ? 'C' : '', newRef: 'N' })); await check(other.one); await other.two.submit(roll(to, { newRef: 'N' })); const asked = await answerAll(other.two, side); assert.deepEqual(asked.map((item) => [item.mine.id, item.theirs.id]), [[to, from]], '问算在哪次开仓'); assert.equal(other.two.book().options.find((item) => item.events.length).id, side === 'mine' ? to : from); await settled(other.one, other.two, say); assert.deepEqual(tally(other.two.book()), [102395, 3, 1], `${say} 买回没有单号，新单号相同`);
    const split = await desks(); await split.one.submit(roll(split.id, { ref: 'C', newRef: 'N' })); await check(split.one); await split.two.submit({ kind: 'close', option: split.id, values: { date: DAY, contracts: '1', price: '2', fee: '3', fxRate: '1', ref: 'C' } }); await split.two.submit(put({ date: DAY, expiry: '2026-09-25', strike: '140', price: '4', fee: '2', ref: bare ? '' : 'N' })); await answerAll(split.two, side); await settled(split.one, split.two, say); assert.deepEqual(tally(split.two.book()), [101395, 2, 1], say); assert.ok(split.two.view().options.every((item) => item.chain), say);
  }
});
test('J3-01 展期以后校准过现金，再合进另一台的同一次：余额还是校准的数', async () => {
  for (const side of ['mine', 'theirs']) for (const newRef of ['N', '']) for (const after of [false, true]) { const { one, two, id } = await desks(); if (after) one.at.now += 7200000; await one.submit(roll(id, { ref: 'C', newRef: 'N' })); await two.submit(roll(id, { ref: 'C', newRef })); two.at.now += 3600000; await two.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); await check(one); await answerAll(two, side); await settled(one, two); assert.deepEqual(tally(two.book()), [50000, 2, 1], `${side} ${newRef} ${after}`); }
});
test('没有展期也一样：两台各记了同一次开仓，这台校准过现金，留云端那份，余额还是校准的数', async () => {
  for (const side of ['mine', 'theirs']) for (const wait of [0, 7200000]) { const { one, two } = await pair({ raw: rawBook }); for (const item of [one, two]) { item.at.market = market; item.at.now = Date.parse(`${DAY}T02:00:00Z`); } one.at.now += wait; await one.submit(put({ date: DAY })); await check(one); await two.submit(put({ date: DAY })); two.at.now += 3600000; await two.submit({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); await answerAll(two, side); await settled(one, two); assert.deepEqual(tally(two.book()), [50000, 1, 0], `${side} ${wait}`); }
});
test('J3-01 选择卡写出两边的新合约差在哪里，单号只露尾号，遮住时不露', async () => {
  const { one, two, id } = await desks(); await one.submit(roll(id, { ref: 'C', newRef: 'BROKER-0001' })); await check(one); await two.submit(roll(id, { ref: 'C', newFee: '0' })); const status = await check(two, 'conflict');
  const page = (hidden) => clean(PAGES.sync({ view: two.view(), f: createFormat(hidden), nameOf: () => '示例港股', ui: {}, params: {}, ledger: two.ledger, sync: { status } })); const shown = page(false);
  for (const word of ['展期到', '新合约费用', '2.00', '0.00', '新合约单号', '没有填', '尾号 0001', '+¥798', '+¥800']) assert.ok(shown.includes(word), `${word}：${shown}`); assert.ok(!shown.includes('BROKER')); assert.ok(!/0001|798|140\.00/.test(page(true)), page(true));
});

/* J3-04：同一次展期以后，两台各有各的成交。都是真的，都要留；同一张成交单仍只算一次 */
const step = async (item, [kind, ref, price = '1', fee = '', contracts = '1']) => { item.at.now += 60000; const option = item.book().options.findLast((one) => one.rolledFrom && one.contracts > one.events.reduce((sum, event) => sum + event.contracts, 0)).id; return item.submit({ kind, option, values: { date: DAY, contracts, ...(kind === 'close' ? { price } : {}), fee, fxRate: '1', ref } }); };
const refsIn = (book) => book.options.flatMap((item) => item.events.map((event) => event.ref)).filter(Boolean).sort();
async function parted({ contracts = '2', left = [], right = [], own = {}, other = {}, lose = false, apart = false } = {}) {
  const set = apart ? await pair({ raw: rawBook }) : await desks({ contracts, ref: 'O' });
  if (apart) for (const item of [set.one, set.two]) { item.at.market = market; item.at.now = Date.parse(`${DAY}T02:00:00Z`); await item.submit(put({ contracts, ref: 'O' })); }
  for (const [item, more, steps] of [[set.one, own, left], [set.two, other, right]]) { await item.submit(roll(item.book().options[0].id, { contracts, ref: 'C', newRef: 'N', ...more })); for (const one of steps) await step(item, one); }
  set.old = copy(set.two.book()); set.base = set.one.book();
  if (lose) { set.one.at.lose = true; await check(set.one, 'offline'); } else await check(set.one);
  return set;
}
// 开 2 张收 2,000；两张一起展期，买回付 803，新开收 1,598：102,795
const ROLLED = 102000 - 803 + 1598;
test('J3-04 同一次展期以后，一台平一张、另一台接一张或再平一张：两笔都留，不用选；丢回执、重连也一样', async () => {
  for (const [right, cost, stock] of [[['assign', 'FB'], 28000, 200], [['close', 'FB', '2'], 400, 0]]) for (const swap of [false, true]) for (const lose of [false, true]) for (const apart of [false, true]) for (const newRef of ['N', '']) {
    const say = [right[0], swap, lose, apart, newRef].join(' '); const steps = [[['close', 'FA']], [right]]; if (swap) steps.reverse();
    const { one, two } = await parted({ left: steps[0], right: steps[1], other: { newRef }, lose, apart }); assert.equal((await answerAll(two, 'theirs')).length, 0, say); if (lose) one.at.now = two.at.now + 1000; await settled(one, two, say);
    for (const item of [one, two]) { assert.deepEqual([...tally(item.book()), item.book().trades.reduce((sum, trade) => sum + trade.shares, 0), refsIn(item.book())], [ROLLED - 200 - cost, 2, 3, stock, ['C', 'FA', 'FB']], say); assert.ok(item.book().options.some((option) => option.ref === 'N')); assert.ok(item.view().options.every((option) => option.chain && !option.left)); }
  }
});
test('J3-04 撤销其中一笔，另一笔仍在；恢复后回来；撤掉的不会被旧副本带回来', async () => {
  for (const gone of ['FA', 'FB']) for (const who of ['one', 'two']) {
    const set = await parted({ left: [['close', 'FA']], right: [['assign', 'FB']] }); const { one, two } = set; await answerAll(two, 'theirs'); await settled(one, two); const [here, there] = who === 'one' ? [one, two] : [two, one]; here.at.now = Math.max(one.at.now, two.at.now) + 60000;
    const option = here.book().options.find((item) => item.rolledFrom); const event = option.events.find((item) => item.ref === gone); assert.ok((await here.ledger.remove('options', option.id, undefined, event.id)).ok); await check(here); there.at.now = here.at.now + 1000; await check(there); equal(one, two);
    const rest = [ROLLED - (gone === 'FA' ? 28000 : 200), 2, 2, gone === 'FA' ? 1 : 0]; assert.deepEqual([...tally(there.book()), there.book().trades.length], rest, `${gone} ${who}`);
    // 合并以前的旧副本再并一次：什么都不带回来，也不问
    for (const given of [null, set.id && set.base]) for (const flip of [false, true]) { const [mine, theirs] = flip ? [set.old, there.book()] : [there.book(), set.old]; const { snapshot, conflicts, stuck } = mergeBooks(given && { ...given, options: given.options.filter((item) => !item.rolledFrom).map((item) => ({ ...item, events: [] })), trades: [], revisions: given.revisions.slice(0, 1), currentCashCny: 102000 }, mine, theirs, { market, today: new Date(there.at.now) }); assert.ok(snapshot, JSON.stringify(conflicts || stuck)); assert.deepEqual([...tally(snapshot), snapshot.trades.length], rest, `旧副本 ${gone} ${who} ${flip}`); assert.deepEqual(problemsOf(snapshot), []); }
    const last = there.book().revisions.findLast((item) => item.family === 'options' && item.action === 'remove'); assert.ok((await there.ledger.undo(last.id)).ok); await check(there); await check(here); equal(one, two); assert.deepEqual([...tally(here.book()), here.book().trades.length], [ROLLED - 28200, 2, 3, 1]);
  }
});
test('J3-04 展期填得不一样只问一次用哪边的，后来的成交两边都留；行权价用了另一边的，接货按那个价', async () => {
  for (const side of ['mine', 'theirs']) for (const [slip, gain, strike] of [[{ newFee: '0' }, 2, 140], [{ price: '2.1' }, -40, 140], [{ strike: '139' }, 0, 139]]) for (const lose of [false, true]) {
    const { one, two } = await parted({ left: [['close', 'FA']], right: [['assign', 'FB']], other: slip, lose }); assert.equal((await answerAll(two, side)).length, 1); if (lose) one.at.now = two.at.now + 1000; await settled(one, two);
    const own = side === 'mine' ? strike : 140; assert.deepEqual([...tally(one.book()), one.book().trades.map((item) => item.price)], [ROLLED + (side === 'mine' ? gain : 0) - 200 - own * 200, 2, 3, [own]], JSON.stringify([side, slip, lose]));
  }
});
test('J3-04 后来的成交单号相同的只算一次：一字不差不问，费用不同问一次，别的不受影响', async () => {
  for (const side of ['mine', 'theirs']) for (const fee of ['', '5']) {
    const { one, two } = await parted({ contracts: '3', left: [['close', 'S'], ['close', 'FA', '3']], right: [['close', 'S', '1', fee], ['assign', 'FB']] }); assert.equal((await answerAll(two, side)).length, fee ? 1 : 0); await settled(one, two);
    // 开 3 张收 3,000；买回付 1,203，新开收 2,398
    assert.deepEqual([...tally(two.book()), refsIn(two.book())], [103000 - 1203 + 2398 - 200 - 600 - 28000 - (side === 'mine' ? Number(fee) : 0), 2, 4, ['C', 'FA', 'FB', 'S']], `${side} ${fee}`);
  }
  // 两台各接一张，单号不同，股数和价都一样：是两次交收
  const twice = await parted({ left: [['assign', 'FA']], right: [['assign', 'FB']] }); assert.equal((await answerAll(twice.two, 'theirs')).length, 0); await settled(twice.one, twice.two); assert.deepEqual([...tally(twice.two.book()), twice.two.book().trades.length], [ROLLED - 56000, 2, 3, 2]);
  // 没有单号、一模一样、张数还够两次的才问是一笔还是两笔
  for (const [say, count] of [['theirs', 1], ['both', 2]]) { const set = await parted({ left: [['close', '']], right: [['close', '']] }); const asked = await answerAll(set.two, say); assert.deepEqual(asked.map((item) => [item.kind, item.single]), [['twin', undefined]]); await settled(set.one, set.two); assert.deepEqual(tally(set.two.book()), [ROLLED - 200 * count, 2, 1 + count], say); }
});
test('J3-04 接着又展一次以后各有各的成交：每一层都只算一次，成交都留', async () => {
  const again = { ref: 'C2', newRef: 'N2', contracts: '2', expiry: '2026-10-30', strike: '135', price: '3', fee: '', newPrice: '6', newFee: '' };
  for (const bare of [false, true]) { const { one, two, id } = await desks({ contracts: '2' }); for (const [item, last] of [[one, ['close', 'FA']], [two, ['assign', 'FB']]]) { const blank = bare && item === two; await item.submit(roll(id, { contracts: '2', ref: 'C', newRef: blank ? '' : 'N' })); await item.submit(roll(item.book().options.find((option) => option.rolledFrom).id, { ...again, ...(blank ? { newRef: '' } : {}) })); item.at.now += 60000; const deep = item.book().options.find((option) => option.strike === 135).id; await item.submit({ kind: last[0], option: deep, values: { date: DAY, contracts: '1', ...(last[0] === 'close' ? { price: '1' } : {}), fee: '', fxRate: '1', ref: last[1] } }); }
    await check(one); assert.equal((await answerAll(two, 'mine')).length, 0); await settled(one, two); assert.deepEqual([...tally(two.book()), refsIn(two.book())], [ROLLED - 1200 + 2400 - 200 - 27000, 3, 4, ['C', 'C2', 'FA', 'FB']], `${bare}`); }
  // 一台把新合约又展了一张，另一台平了一张
  const { one, two, id } = await desks({ contracts: '2' }); for (const item of [one, two]) await item.submit(roll(id, { contracts: '2', ref: 'C', newRef: 'N' })); await one.submit(roll(one.book().options.find((item) => item.rolledFrom).id, { ...again, contracts: '1' })); await step(two, ['close', 'FB']);
  await check(one); assert.equal((await answerAll(two, 'theirs')).length, 0); await settled(one, two); assert.deepEqual([...tally(two.book()), refsIn(two.book())], [ROLLED - 600 + 1200 - 200, 3, 3, ['C', 'C2', 'FB']]);
});
test('J3-04 校准过现金的，再合进另一台的同一次展期和成交：余额还是校准的数', async () => {
  for (const side of ['mine', 'theirs']) for (const who of ['one', 'two']) for (const other of [{}, { newFee: '0' }]) { const set = await desks({ contracts: '2' }); for (const [item, last, more] of [[set.one, ['close', 'FA'], {}], [set.two, ['assign', 'FB'], other]]) { await item.submit(roll(set.id, { contracts: '2', ref: 'C', newRef: 'N', ...more })); await step(item, last); }
    set[who].at.now += 3600000; await set[who].submit({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); await check(set.one); await answerAll(set.two, side); await settled(set.one, set.two); assert.deepEqual(tally(set.two.book()), [50000, 2, 3], `${side} ${who}`); }
});
test('J3-04 合并以前的旧副本再回来：选过的不再问，撤掉的展期和接货都不带回来', async () => {
  const again = (set, item) => { const env = { market, today: new Date(item.at.now) }; return [mergeBooks(null, set.old, item.book(), env), mergeBooks(null, item.book(), set.old, env)]; };
  const intact = (set, item, say) => again(set, item).forEach(({ snapshot, conflicts, stuck }) => { assert.ok(snapshot, `${say} ${JSON.stringify(conflicts?.map((one) => one.key) || stuck)}`); assert.deepEqual([tally(snapshot), snapshot.trades.length], [tally(item.book()), item.book().trades.length], say); assert.deepEqual(problemsOf(snapshot), []); });
  for (const side of ['mine', 'theirs']) {
    const slip = await parted({ left: [['close', 'FA']], right: [['assign', 'FB']], other: { newFee: '0' } }); await answerAll(slip.two, side); await settled(slip.one, slip.two); intact(slip, slip.two, `选过 ${side}`);
    const bare = await parted({ other: { newFee: '0' } }); await answerAll(bare.two, side); await settled(bare.one, bare.two); bare.two.at.now += 60000; await undoRoll(bare.two); assert.deepEqual(tally(bare.two.book()), [102000, 1, 0]); intact(bare, bare.two, `展期撤销 ${side}`);
    const stock = await parted({ left: [['assign', 'S']], right: [['assign', 'S', '', '5']] }); await answerAll(stock.two, side); await settled(stock.one, stock.two); assert.deepEqual([...tally(stock.two.book()), stock.two.book().trades.length], [ROLLED - 28000 - (side === 'mine' ? 5 : 0), 2, 2, 1]);
    stock.two.at.now += 60000; const option = stock.two.book().options.find((item) => item.rolledFrom); assert.ok((await stock.two.ledger.remove('options', option.id, undefined, option.events[0].id)).ok); assert.equal(stock.two.book().trades.length, 0); intact(stock, stock.two, `接货撤销 ${side}`);
  }
});
test('J3-04 同一次接货两台记法不同：各带出一笔、或一台关联手记的买入，股票都只有一份；校准过的余额不再付一次', async () => {
  const bought = { kind: 'trade', values: { symbol: HK, side: 'buy', date: DAY, shares: '200', price: '140', currency: 'HKD', fxRate: '1', feeCny: '0', bucket: 'core', note: '' } };
  for (const side of ['mine', 'theirs']) for (const by of ['made', 'one', 'two']) for (const who of ['', 'one', 'two']) for (const late of [false, true]) { const set = await desks({ contracts: '2' });
    for (const name of ['one', 'two']) { const item = set[name]; if (late && who && who !== name) item.at.now += 7200000; await item.submit(roll(set.id, { contracts: '2', ref: 'C', newRef: 'N' })); item.at.now += 60000; if (by === name) await item.submit(bought); const option = item.book().options.find((one) => one.rolledFrom).id; await item.submit({ kind: 'assign', option, values: { date: DAY, contracts: '1', fee: name === 'two' ? '5' : '', fxRate: '1', ref: 'S', ...(by === name ? { trade: item.book().trades[0].id } : {}) } }); }
    if (who) { set[who].at.now += 3600000; if (late) set[who === 'one' ? 'two' : 'one'].at.now += 7200000; await set[who].submit({ kind: 'calibrate', values: { date: DAY, amountCny: '50000', note: '' } }); }
    await check(set.one); assert.equal((await answerAll(set.two, side)).filter((item) => item.kind !== 'cash').length, 1, '买入不另外问'); await settled(set.one, set.two); assert.deepEqual([...tally(set.two.book()), set.two.book().trades.map((item) => item.shares)], [who ? 50000 : ROLLED - 28000 - (side === 'mine' ? 5 : 0), 2, 2, [200]], [side, by, who].join(' ')); }
});
test('J3-04 单号不全、只有一张、旧合约上另有别的平仓、丢回执后又改过行权价：后来的成交都不丢', async () => {
  for (const side of ['mine', 'theirs']) {
    const blank = await parted({ left: [['close', 'FA']], right: [['assign', 'FB']], other: { ref: '' } }); await answerAll(blank.two, side); await settled(blank.one, blank.two); assert.deepEqual([...tally(blank.two.book()), refsIn(blank.two.book())], [ROLLED - 28200, 2, 3, ['C', 'FA', 'FB']], '买回漏的单号也补上');
    // 开的几张一次展完，买回价又填错：不可能是两次
    const single = await parted({ left: [['close', 'FA']], right: [['close', 'FB']], own: { ref: '', newRef: '' }, other: { ref: '', newRef: '', price: '2.1' } }); assert.equal((await answerAll(single.two, side)).length, 1); await settled(single.one, single.two); assert.deepEqual(tally(single.two.book()), [ROLLED - 400 - (side === 'mine' ? 40 : 0), 2, 3]);
    // 开 4 张：各展期 2 张，旧合约上又各平 1 张
    const wide = await desks({ contracts: '4' }); for (const [item, ref, fee] of [[wide.one, 'KA', '3'], [wide.two, 'KB', '0']]) { await item.submit({ kind: 'close', option: wide.id, values: { date: DAY, contracts: '1', price: '1', fee: '', fxRate: '1', ref } }); await item.submit(roll(wide.id, { contracts: '2', ref: 'C', newRef: 'N', fee })); await step(item, ['close', `F${ref}`]); }
    await check(wide.one); assert.equal((await answerAll(wide.two, side)).length, 1); await settled(wide.one, wide.two); assert.deepEqual([...tally(wide.two.book()), refsIn(wide.two.book())], [104000 - 400 - 800 - (side === 'mine' ? 0 : 3) + 1598 - 400, 2, 5, ['C', 'FKA', 'FKB', 'KA', 'KB']]);
    const late = await parted({ left: [['assign', 'FA']], right: [['close', 'FB']], other: { strike: '139' }, lose: true }); assert.equal((await answerAll(late.two, side)).length, 1); late.one.at.now = late.two.at.now + 1000; await settled(late.one, late.two); const price = side === 'mine' ? 139 : 140; assert.deepEqual([...tally(late.one.book()), late.one.book().trades.map((item) => item.price)], [ROLLED - 200 - price * 200, 2, 3, [price]]);
  }
});
test('J3-04 合起来超过张数的是真冲突：卡上写清各自怎么了结、哪天、几张、多少钱，遮住时不露；选完只剩一边', async () => {
  const right = ['assign', 'FB', '', '', '2']; const { one, two } = await parted({ left: [['close', 'FA']], right: [right] }); const status = await check(two, 'conflict'); assert.equal(status.conflicts.length, 1);
  const page = (hidden) => clean(PAGES.sync({ view: two.view(), f: createFormat(hidden), nameOf: () => '示例港股', ui: {}, params: {}, ledger: two.ledger, sync: { status } })); const shown = page(false);
  for (const word of ['两边了结的合起来比开仓的多', '买回平仓 · 8 月 18 日', '接货 · 8 月 18 日', '1 张 · −¥200', '2 张 · −¥56,000']) assert.ok(shown.includes(word), `${word}：${shown}`); assert.ok(!shown.includes('现金增加'), '逐笔列了就不写合计'); assert.ok(!/¥200|56,000/.test(page(true)));
  await answerAll(two, 'mine'); await settled(one, two); assert.deepEqual(tally(two.book()), [ROLLED - 56000, 2, 2]);
});

/* ── 情景 ── */
const freeze = (value) => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };
const line = (result, symbol = HK) => result.rows.find((item) => item.symbol === symbol);
test('Put 全接货：0 → 200 股，付 29,000，股价 140 时股票 28,000；负债归零，净资产 100,000 不变', () => {
  const book = desk(); book.ok(put(), 'a'); const result = buildScenario(book.view(), { mode: 'put' });
  assert.deepEqual([line(result).shares, result.stockCny, result.cashCny, result.owedCny, result.netCny], [[0, 200], [0, 28000], [101000, 72000], [1000, 0], [100000, 100000]]);
  assert.deepEqual([line(result).ofNet, line(result).ofStock, line(result).averageCostCny, result.largest], [[0, 0.28], [null, 1], [null, 145], [null, { symbol: HK, ofStock: 1, ofNet: 0.28 }]]);
  const [hkd] = result.currencies; assert.deepEqual([hkd.currency, hkd.need, hkd.net, hkd.gap, hkd.days.map((item) => item.on), result.account.gap], ['HKD', 29000, -29000, null, ['2026-09-01'], 0]);
  // 真的接货以后，账上的数和情景里的一样
  book.ok({ kind: 'assign', option: 'op_a', values: { date: DAY, contracts: '1', fee: '', fxRate: '1' } }); const { totals } = book.view(); assert.deepEqual([totals.stockCny, totals.cashCny, totals.netCny], [28000, 72000, 100000]);
});
test('后到的钱不付先到的款：9 月 1 日付 29,000，9 月 29 日才收 32,000，账上 21,600，差 7,400', () => {
  const book = desk({ raw: purse({ currentCashCny: 20000, holdings: [{ localId: 1, symbol: HK, quantity: 200, bucket: 'core' }] }) }); book.ok(put(), 'a'); book.ok(call(), 'b');
  const picks = { op_a: 1, op_b: 1 }; const both = (more) => buildScenario(book.view(), { mode: 'own', picks, ...more }); const result = both();
  assert.deepEqual([result.currencies[0].net, result.currencies[0].need, result.currencies[0].days.map((item) => [item.on, item.net, item.running]), result.account.gap, result.account.gapOn, result.cashCny], [3000, 29000, [['2026-09-01', -29000, -29000], ['2026-09-29', 32000, 3000]], 7400, '2026-09-01', [21600, 24600]]);
  assert.deepEqual([both({ balances: { HKD: 30000 } }).currencies[0].gap, both({ balances: { HKD: 10000 } }).currencies[0].gap], [0, 19000]);
  assert.deepEqual([line(result).shares, line(result).short, line(result).averageCostCny, result.delivered], [[200, 200], 0, [null, null], { gainCny: null, complete: false }], '期初成本不知道就不算');
  // 同一天到期的，收付相抵
  const same = desk({ raw: purse({ currentCashCny: 0, holdings: [{ localId: 1, symbol: HK, quantity: 200, bucket: 'core' }] }) }); same.ok(put(), 'a'); same.ok(call({ expiry: '2026-08-28' }), 'b'); assert.equal(buildScenario(same.view(), { mode: 'own', picks }).currencies[0].need, 0);
});
test('交股按日子用股票：先接的可以拿来交；先要交的等不到后面接的，买来补，不出现负股数', () => {
  const picks = { op_a: 1, op_b: 1 }; const early = desk(); early.ok(put(), 'a'); early.ok(call(), 'b'); const one = line(buildScenario(early.view(), { mode: 'own', picks })); assert.deepEqual([one.shares, one.short], [[0, 0], 0]);
  const late = desk(); late.ok(put({ expiry: '2026-09-25' }), 'a'); late.ok(call({ expiry: '2026-08-28' }), 'b'); const result = buildScenario(late.view(), { mode: 'own', picks });
  assert.deepEqual([line(result).shares, line(result).short, result.currencies[0].days.map((item) => item.net)], [[0, 200], 200, [4000, -29000]], '32,000 − 200×140');
});
test('备兑不够：有 100 股成本 100，要交 200 股：交 100，另 100 按 140 买来交；赚 2,000 又亏 2,000，合计 0', () => {
  const book = desk(); book.ok(buy({ shares: '100' })); book.ok(call({ strike: '120' }), 'b'); const result = buildScenario(book.view(), { mode: 'call' });
  // 现金 100,000−10,000+600；收 24,000 付 14,000；净资产 90,600+14,000−600 → 100,600
  assert.deepEqual([line(result).shares, line(result).short, result.cashCny, result.netCny, result.delivered, result.stockCny], [[100, 0], 100, [90600, 100600], [104000, 100600], { gainCny: 0, complete: true }, [14000, 0]]);
});
test('J3-02 买来补交的差额算进交股盈亏：没有股票、不够、刚好够，和现金对得上；缺价时不说完整', () => {
  // 行权价 120 交 200 股，成本 100：有几股赚 20×几，差几股按 120−股价
  for (const [shares, price, gain] of [[200, 160, 4000], [100, 140, 0], [100, 160, -2000], [0, 160, -8000], [0, 100, 4000]]) {
    const book = desk(); if (shares) book.ok(buy({ shares: String(shares) })); book.ok(call({ strike: '120' }), 'b'); const result = buildScenario(book.view(), { mode: 'call', prices: { [HK]: price } });
    assert.deepEqual([result.delivered, result.cashCny[1]], [{ gainCny: gain, complete: true }, 100600 + gain], `${shares} 股 ${price}`);
  }
  const page = (book, ui) => clean(PAGES.scenario({ view: book.view(), f: createFormat(false), ui, params: {}, nameOf: () => '示例港股' }));
  const part = desk({ price: 0 }); part.ok(buy({ shares: '100' })); part.ok(call({ strike: '120' }), 'b'); assert.deepEqual(buildScenario(part.view(), { mode: 'call' }).delivered, { gainCny: 2000, complete: false }); assert.match(page(part, { scene: 2 }), /交股盈亏 · 已知部分 \+¥2,000/);
  const naked = desk({ price: 0 }); naked.ok(call(), 'a'); assert.deepEqual(buildScenario(naked.view(), { mode: 'call' }).delivered, { gainCny: null, complete: false }); assert.match(page(naked, { scene: 2 }), /交股盈亏 缺少股价/);
  // 外币按同一个汇率折：(120−160)×200×0.9
  const abroad = desk({ rate: 0.9 }); abroad.ok(call({ strike: '120', fxRate: '0.9' }), 'a'); assert.equal(buildScenario(abroad.view(), { mode: 'call', prices: { [HK]: 160 } }).delivered.gainCny, -7200);
});
test('J3-03 假设只在用得到的情景里算：回到“当前”是真实现价，切到别的情景不带着看不见的假设，切回来还在', () => {
  const book = desk({ raw: purse({ holdings: [{ localId: 1, symbol: 'AAPL', quantity: 100, bucket: 'core' }] }) }); book.ok(buy()); book.ok(put(), 'a'); book.ok(call({ symbol: 'AAPL', strike: '110', multiplier: '100', fxRate: '7', price: '1' }), 'b'); const view = book.view();
  const page = (ui) => clean(PAGES.scenario({ view, f: createFormat(false), ui, params: {}, nameOf: String })); const assume = { [`price:${HK}`]: '25', 'cash:HKD': '22' };
  for (const scene of [0, 2]) { assert.equal(page({ scene, assume }), page({ scene })); assert.equal(page({ scene, assume: { [`price:${HK}`]: 'abc' } }), page({ scene }), '看不见的那格填错了也不提'); }
  for (const scene of [1, 3]) assert.notEqual(page({ scene, assume }), page({ scene }));
  assert.deepEqual([buildScenario(view, { prices: { [HK]: 25 } }).netCny, line(buildScenario(view, { mode: 'call', prices: { [HK]: 25 } })).price], [[view.totals.netCny, view.totals.netCny], 140]);
});
test('假设股价前后用同一个；自选只了结一部分时，负债留下没行权的；张数填多了按剩下的算', () => {
  const book = desk(); book.ok(buy()); book.ok(put({ contracts: '3' }), 'a'); const result = buildScenario(book.view(), { mode: 'own', picks: { op_a: 2 }, prices: { [HK]: 120 } });
  // 原 200 股成本 100，再接 400 股 145：平均 130
  assert.deepEqual([line(result).valueCny, result.owedCny, line(result).averageCostCny], [[24000, 72000], [3000, 1000], [100, 130]]); assert.equal(buildScenario(book.view(), { mode: 'own', picks: { op_a: 9 } }).deals[0].contracts, 3);
  const now = buildScenario(book.view()); assert.deepEqual([now.deals.length, now.netCny[0], now.netCny[1]], [0, book.view().totals.netCny, book.view().totals.netCny]);
});
test('不知道的不当成 0：没有报价、没有现金余额时只给说得出的，填了股价就能合计', () => {
  const book = desk({ price: 0, raw: purse({ currentCashCny: null, currentCashAsOfDate: '' }) }); book.ok(put(), 'a'); const result = buildScenario(book.view(), { mode: 'put' });
  assert.deepEqual([result.stockCny[1], result.cashCny, result.netCny, result.largest[1], result.account.gap, result.currencies[0].need, result.unpriced], [null, [null, null], [null, null], null, null, 29000, [HK]]);
  const naked = desk({ price: 0 }); naked.ok(call(), 'a'); const cover = buildScenario(naked.view(), { mode: 'call' }); assert.deepEqual([cover.currencies[0].days[0].entries.map((item) => item.amount), cover.currencies[0].need, cover.cashCny[1], cover.account.gap, cover.unpriced], [[32000, null], null, null, null, [HK]], '没有报价，买来补交要多少说不出');
  assert.equal(buildScenario(book.view(), { mode: 'put', prices: { [HK]: 140 } }).stockCny[1], 28000);
});
test('两种货币各看各的：港元先付，美元后收，合计按同一个汇率折', () => {
  const book = desk({ rate: 0.9, raw: purse({ currentCashCny: 1000, holdings: [{ localId: 1, symbol: 'AAPL', quantity: 100, bucket: 'core' }] }) }); book.ok(put({ fxRate: '0.9' }), 'a'); book.ok(call({ symbol: 'AAPL', strike: '110', multiplier: '100', expiry: '2026-09-18', fxRate: '7', price: '1' }), 'b');
  const result = buildScenario(book.view(), { mode: 'own', picks: { op_a: 1, op_b: 1 } });
  // 现金 1,000+900+700=2,600；9 月 1 日付 26,100；9 月 21 日收 77,000
  assert.deepEqual(result.currencies.map((item) => [item.currency, item.need, item.net, item.days[0].on]), [['HKD', 29000, -29000, '2026-09-01'], ['USD', 0, 11000, '2026-09-21']]); assert.deepEqual([result.account.gap, result.cashCny], [23500, [2600, 53500]]);
});
test('交收日：港股两个工作日，美股一个交易日避开休市，已经过了的按今天', () => {
  assert.deepEqual([settlesOn('2026-08-28', HK, 'HKD', DAY), settlesOn('2026-12-24', 'AAPL', 'USD', DAY), settlesOn('2026-08-26', '510050.SH', 'CNY', DAY), settlesOn('2026-08-03', HK, 'HKD', DAY)], ['2026-09-01', '2026-12-28', '2026-08-27', DAY]);
});
test('推演零写入：四种情景和页面都画过一遍，账本、内存和视图一个字没变；遮住时不露数', () => {
  const book = desk(); book.ok(buy()); book.ok(put({ strike: '146.5' }), 'a'); book.ok(call(), 'b'); const view = freeze(book.view()); const [text, memory] = [JSON.stringify(book.book), JSON.stringify(state)];
  const page = (ui, hidden = false) => PAGES.scenario({ view, f: createFormat(hidden), ui, params: {}, nameOf: () => '示例港股' });
  for (const scene of [0, 1, 2, 3]) for (const base of [0, 1]) page({ scene, base, assume: { 'pick:op_a': '1', 'pick:op_b': '1', [`price:${HK}`]: '130', 'cash:HKD': '5000' } });
  assert.deepEqual([JSON.stringify(book.book), JSON.stringify(state)], [text, memory]);
  const shown = clean(page({ scene: 1 })); for (const word of ['前后对照', '200 → 400 股', '最多要先准备 29,300.00 港元', '9 月 1 日交收', '占净资产']) assert.ok(shown.includes(word), `${word}：${shown}`);
  assert.ok(!/([\d.]+%) → \1/.test(shown), '写出来一样的占比只写一个');
  const masked = String(page({ scene: 3, assume: { 'pick:op_a': '1', [`price:${HK}`]: '133' } }, true)); assert.ok(!/146|29,3|133|160|name="/.test(masked), masked);
  assert.match(clean(page({ scene: 1, assume: { [`price:${HK}`]: 'abc' } })), /要填数字/);
  assert.match(clean(PAGES.scenario({ view: desk().view(), f: createFormat(false), ui: {}, params: {}, nameOf: String })), /没有未了结的期权/);
});
test('展期详情：几次展期、净收付和累计结果分开写，遮住时不露数', () => {
  const book = desk(); book.ok(put(), 'a'); book.ok(roll('op_a'), 'b'); const sheet = (hidden) => String(SHEETS.option({ view: book.view(), f: createFormat(hidden), nameOf: () => '示例港股', params: { id: 'op_b_t' }, ledger: null }).body);
  const shown = clean(sheet(false)); for (const word of ['展期', '最早的那张', '一路净收付', '期权累计结果', '+395.00']) assert.ok(shown.includes(word), `${word}：${shown}`); assert.ok(!/395|403|798/.test(sheet(true)));
});
