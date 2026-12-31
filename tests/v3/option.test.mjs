/* J1a：卖出 Put、确认接货、关联已经记过的买入。答案都是手算的，写在注释里。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION, OPTION_WRITER, WRITER_VERSION, upgradeSnapshot, versionState } = await import('../../src/storage/snapshot.js');
const { lostFrom, newProblems, problemsOf } = await import('../../src/storage/ledger-check.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { readExchange, writeExchange } = await import('../../src/storage/exchange.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { plan } = await import('../../src/commands/plan.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { mergeBooks } = await import('../../src/commands/merge.js');
const { canUndo } = await import('../../src/commands/basis.js');
const { cleanOption, linkable } = await import('../../src/selectors/options.js');

const HK = '00700.HK'; const DAY = '2026-08-18'; const OPEN = '2026-08-03';
const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);
const copy = (value) => JSON.parse(JSON.stringify(value));
const at = (day) => `${day}T02:00:00Z`;
const feed = (day, price, HKD = 1) => ({ ok: true, updatedAt: `${day}T07:00:00Z`, rates: { CNY: 1, USD: 7, HKD }, quotes: { [HK]: { symbol: HK, name: '示例港股', price, previousClose: price, dividendPerShareTtm: 0, market: 'HK', currency: 'HKD', dividends: [], tradedOn: day } } });
/* 只有十万现金的账本。港元汇率先按 1，方便核对原币 */
const purse = (more = {}) => ({ type: 'portfolio-snapshot', version: 5, holdings: [], quotes: {}, rates: { CNY: 1, USD: 7, HKD: 1 }, nextId: 1, showAmounts: true, activePage: 'home', liabilityCny: 0, currentCashCny: 100000, currentCashAsOfDate: '2026-01-01', positionOpeningDate: '2026-01-01', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerTombstones: [], recordTombstones: { cashFlowIds: [], tradeIds: [], ipoRoundIds: [], holdingSymbols: [], holdingDeletes: [] }, lastUpdatedAt: '', ...more });
/* 只算不存的账本。每一步都过一遍存储层的两道检查 */
function desk({ raw = purse(), price = 140, rate = 1, day = DAY } = {}) {
  let snapshot = upgradeSnapshot(raw); let turn = 0; const now = { day, price, rate };
  const env = () => { const today = new Date(`${now.day}T12:00:00`); return { market: feed(now.day, now.price, now.rate), today, now: today.getTime() + turn * 1000 }; };
  const run = (intent, op = `t${turn += 1}`) => {
    const kept = JSON.stringify(snapshot); const answer = plan(snapshot, intent, { ...env(), op }); assert.equal(JSON.stringify(snapshot), kept, '试算动了原账');
    if (!answer.ok) return answer;
    assert.deepEqual([...newProblems(snapshot, answer.snapshot), ...lostFrom(snapshot, answer.snapshot, answer.intent)].map((one) => one.key), [], JSON.stringify(intent).slice(0, 200));
    snapshot = copy(answer.snapshot); return answer;
  };
  const ok = (intent, op) => { const answer = run(intent, op); assert.equal(answer.ok, true, `${JSON.stringify(intent).slice(0, 200)} → ${JSON.stringify(answer.problem)}`); return answer; };
  const fails = (intent) => { const answer = run(intent); assert.equal(answer.ok, false, JSON.stringify(intent)); return [answer.problem.code, answer.problem.field ?? '']; };
  const view = () => openLedger(JSON.stringify(snapshot), { ...env(), supported: LEDGER_VERSION }).view;
  return { now, run, ok, fails, view, env, undo: (revision) => ok({ kind: 'undo', id: revision.id || revision }), get book() { return snapshot; }, set book(value) { snapshot = value; }, get cash() { return snapshot.currentCashCny; }, option: (index = 0) => view().options[index], shares: () => view().holdings.find((item) => item.symbol === HK)?.shares || 0 };
}
const put = (values = {}, id) => ({ kind: 'option', ...(id ? { id } : {}), values: { right: 'put', symbol: HK, expiry: '2026-08-28', strike: '145', contracts: '1', multiplier: '200', date: OPEN, price: '5', net: '', fee: '', fxRate: '1', code: '', note: '', ...values } });
const assign = (option, values = {}, id) => ({ kind: 'assign', option, ...(id ? { id } : {}), values: { date: DAY, contracts: '1', fee: '', fxRate: '1', ...values } });
const buy = (values = {}) => ({ kind: 'trade', values: { date: DAY, symbol: HK, side: 'buy', shares: '200', price: '145', fxRate: '1', feeCny: '', bucket: 'core', note: '', ...values } });
/* 撤销之后要全部回到原样的事实 */
const facts = ({ revisions, dailySnapshots, yearlyHoldings, ledgerInfo, quotes, nextId, recordTombstones, ...rest }) => copy({ ...rest, options: (rest.options || []).map(({ updatedAt, ...item }) => item), trades: rest.trades.map(({ updatedAt, ...item }) => item), holdings: rest.holdings.map(({ updatedAt, createdAt, localId, ...item }) => item) });

/* ── 手算样本 ── */
test('卖出 Put：1 张 × 200 股、行权价 145、收 5：现金 +1,000，负债 1,000，净资产不变，接货要 29,000，没有股票', () => {
  const book = desk(); const { effect } = book.ok(put(), 'a');
  assert.deepEqual([effect.cash.delta, effect.option.owedCny, effect.option.netCny, effect.option.left, effect.option.due], [1000, [0, 1000], [100000, 100000], [0, 1], 29000]);
  const { totals } = book.view(); assert.deepEqual([totals.cashCny, totals.optionCny, totals.liabilityCny, totals.netCny, book.shares()], [101000, 1000, 0, 100000, 0]);
  const own = book.option(); assert.deepEqual([own.received, own.owed, own.gain, own.quote], [1000, 1000, 0, { date: OPEN, price: 5, from: 'open' }]);
  const { netCny, optionLiabilityCny, cashCny } = book.book.dailySnapshots.at(-1); assert.deepEqual([netCny, optionLiabilityCny, cashCny], [100000, 1000, 101000], '当天快照也只减一次');
});
test('盯市：报价 8，负债 1,600，浮亏 600；第二天没有报价，仍按 8 算并写明是哪天的，不变回赚 1,000', () => {
  const book = desk(); book.ok(put(), 'a'); const { effect } = book.ok({ kind: 'quote', option: 'op_a', values: { date: DAY, price: '8' } });
  assert.deepEqual([effect.cash.delta, effect.option.owedCny, effect.option.gain], [0, [1000, 1600], -600]); near(book.view().totals.netCny, 99400);
  book.now.day = '2026-08-19'; const own = book.option(); assert.deepEqual([own.owed, own.gain, own.quote.date, own.quote.price], [1600, -600, DAY, 8]); near(book.view().totals.netCny, 99400);
});
test('接货：正股 140 时按 145 买入 200 股，付 29,000，合计净付 28,000，经济成本 140；期权 +1,000，股票 −1,000，合起来 0', () => {
  const book = desk(); book.ok(put(), 'a'); const { effect, revision } = book.ok(assign('op_a'), 'b');
  assert.deepEqual([effect.cash.delta, effect.option.left, effect.option.owedCny, effect.symbols[0].shares], [-29000, [1, 0], [1000, 0], [0, 200]]);
  assert.equal(book.cash - 100000, -28000, '净付 28,000');
  const [trade] = book.book.trades; assert.deepEqual([book.book.trades.length, trade.side, trade.shares, trade.price, trade.feeCny, trade.date], [1, 'buy', 200, 145, 0, DAY]);
  const view = book.view(); const own = view.options[0]; const held = view.holdings.find((item) => item.symbol === HK);
  assert.deepEqual([own.status, own.closedOn, own.realized, own.events[0].economic, own.events[0].trade, own.events[0].made], ['closed', DAY, 1000, 140, trade.id, true]);
  assert.deepEqual([held.averageCostCny, held.unrealizedPnlCny, view.totals.optionCny], [145, -1000, 0], '股票成本仍是 145，权利金不再减一遍'); near(view.totals.netCny, 100000);
  const [lead, carried] = book.book.revisions.slice(-2); assert.deepEqual([lead.id, lead.family, lead.carries, carried.family, carried.lead], [revision.id, 'options', [carried.id], 'trades', lead.id]);
});
test('已经记过那笔买入：先问是不是它；选了只关联，一笔买入、一次付款；取消关联买入还在', () => {
  const book = desk(); book.ok(put(), 'a'); book.ok(buy(), 'x'); const cash = book.cash;
  const asked = book.run(assign('op_a')); assert.deepEqual([asked.problem.code, asked.problem.list], ['choose-trade', ['tr_x']], '不能不声不响又买一次');
  const { effect } = book.ok(assign('op_a', { trade: 'tr_x' }), 'b'); assert.deepEqual([effect.cash.delta, book.cash, book.book.trades.length, book.shares()], [0, cash, 1, 200]);
  const [event] = book.option().events; assert.deepEqual([event.trade, event.made, event.date], ['tr_x', false, DAY]); near(book.view().totals.netCny, 100000);
  const before = facts(book.book); book.undo(book.book.revisions.at(-1)); assert.deepEqual([book.book.trades.length, book.cash, book.shares(), book.option().left], [1, cash, 200, 1], '撤销只去掉关联');
  book.undo(book.book.revisions.at(-1)); assert.deepEqual(facts(book.book), before, '恢复');
  book.ok({ kind: 'remove', family: 'options', id: 'op_a', leg: 'oe_b' }); assert.deepEqual([book.book.trades.length, book.cash, book.option().left], [1, cash, 1], '删掉关联也留着买入');
});
test('候选有两笔时都列出来；不确定就新记，选了别的不行；价格差一分的、别的公司、卖出、早于开仓的不列', () => {
  const book = desk(); book.ok(put(), 'a'); book.ok(buy(), 'x'); book.ok(buy({ date: '2026-08-17' }), 'y'); book.ok(buy({ price: '145.01' }), 'z'); book.ok(buy({ date: '2026-08-02' }), 'w'); book.ok(buy({ symbol: '00941.HK' }), 'v'); book.ok(buy({ shares: '100' }), 'u'); book.ok(buy({ side: 'sell' }), 's');
  assert.deepEqual(book.run(assign('op_a')).problem.list, ['tr_x', 'tr_y']); assert.deepEqual(book.fails(assign('op_a', { trade: 'tr_s' })), ['not-linkable', 'trade']); assert.deepEqual(book.fails(assign('op_a', { trade: 'tr_z' })), ['not-linkable', 'trade']);
  const count = book.book.trades.length; book.ok(assign('op_a', { trade: 'new' }), 'b'); assert.equal(book.book.trades.length, count + 1);
});
test('权利金除不尽时分三次了结：各笔加起来一分不差', () => {
  const book = desk(); book.ok(put({ contracts: '3', price: '', net: '100', fxRate: '0.9133' }), 'a'); ['b', 'c', 'd'].forEach((op) => book.ok(assign('op_a', { trade: 'new' }), op));
  const { events, rest, restCny, received, receivedCny } = book.option(); assert.deepEqual([received, receivedCny, rest, restCny], [100, 91.33, 0, 0]); assert.deepEqual([events.map((item) => item.premium), Math.round(events.reduce((sum, item) => sum + item.premiumCny * 100, 0))], [[33.33, 33.34, 33.33], 9133]);
});
test('一笔 400 股的买入分给两次接货：各占 200 股，占满以后不再列出，也不能再关联', () => {
  const book = desk(); book.ok(put({ contracts: '3' }), 'a'); book.ok(buy({ shares: '400' }), 'x');
  book.ok(assign('op_a', { trade: 'tr_x' }), 'b'); book.ok(assign('op_a', { trade: 'tr_x' }), 'c'); assert.deepEqual([book.option().left, book.shares()], [1, 400]);
  assert.deepEqual(book.fails(assign('op_a', { trade: 'tr_x' })), ['not-linkable', 'trade']); assert.equal(book.fails({ ...buy({ shares: '300' }), id: 'tr_x' })[0], 'linked-option');
  book.ok(assign('op_a'), 'd'); assert.deepEqual([book.option().left, book.shares(), book.book.trades.length], [0, 600, 2]);
});

/* ── 汇率 ── */
test('跨汇率：1,000 港元按 0.90 收 900，29,000 按 0.92 付 26,680，以后汇率怎么变都不重折；负债按估值那天的汇率', () => {
  const book = desk({ rate: 0.95 }); const opened = book.ok(put({ fxRate: '0.9' }), 'a'); assert.deepEqual([opened.effect.cash.delta, opened.effect.option.owedCny[1]], [900, 950]);
  assert.equal(book.ok(assign('op_a', { fxRate: '0.92' }), 'b').effect.cash.delta, -26680); const cash = book.cash; assert.equal(cash, 100000 + 900 - 26680);
  book.now.rate = 0.5; const own = book.option(); assert.deepEqual([book.view().totals.cashCny, own.receivedCny, own.realizedCny], [cash, 900, 900]);
});

/* ── 只算一次 ── */
async function start(raw = purse()) {
  const inner = createMemoryBackend(); let tick = 0;
  const env = () => ({ market: feed(DAY, 140), today: new Date(`${DAY}T12:00:00`), now: Date.parse(`${DAY}T04:00:00Z`) + (tick += 1000) });
  const make = async () => { const one = createLedger({ store: createLedgerStore({ backend: inner, readLegacy: () => JSON.stringify(raw) }), env, pause: async () => {} }); await one.open(); return one; };
  return { inner, make, ledger: await make() };
}
test('连点、重试、另一页又提交一遍：都只接一次货，只扣一次钱', async () => {
  const { ledger, make } = await start(); assert.ok((await ledger.submit(put({ contracts: '2' }), { op: 'a' })).ok);
  const other = await make(); const intent = assign('op_a');
  const [first, second] = await Promise.all([ledger.submit(intent, { op: 'b' }), ledger.submit(intent, { op: 'b' })]); assert.ok(first.ok && second.ok);
  const again = await other.submit(intent, { op: 'b' }); assert.deepEqual([again.ok, again.repeated, again.differs], [true, true, undefined]);
  for (const one of [ledger, other]) { await one.reload(); assert.deepEqual([one.snapshot.trades.length, one.snapshot.options[0].events.length, one.snapshot.currentCashCny], [1, 1, 100000 + 2000 - 29000]); }
  const changed = await ledger.submit(assign('op_a', { contracts: '2' }), { op: 'b' }); assert.equal(changed.differs, true, '同一个标识、内容不同，如实说');
  const undone = await Promise.all([ledger.undo('rv_b'), ledger.undo('rv_b')]); assert.ok(undone.every((item) => item.ok)); assert.deepEqual([ledger.snapshot.trades.length, ledger.snapshot.currentCashCny, ledger.snapshot.options[0].events.length], [0, 102000, 0]);
});
test('照着预览保存：开仓、接货、关联、估值，预览和存下的逐字一样，一次就存成', async () => {
  const { ledger } = await start(); let turn = 0;
  const go = async (intent) => { const shown = ledger.preview(intent); assert.equal(shown.ok, true, JSON.stringify(shown.problem)); const saved = await ledger.submit(intent, { op: `p${turn += 1}`, shown: shown.effect }); assert.equal(saved.ok, true, `${intent.kind} ${saved.reason}`); assert.deepEqual(saved.revision.effect, shown.effect); return saved.revision.recordId; };
  const id = await go(put({ contracts: '2' })); await go({ kind: 'quote', option: id, values: { date: DAY, price: '8' } }); await go(assign(id)); await go(buy({ date: '2026-08-17' })); await go(assign(id, { trade: 'tr_p4' })); assert.deepEqual([ledger.snapshot.trades.length, ledger.snapshot.options[0].events.length], [2, 2]);
});
test('撤销、恢复、再撤销都精确还原；从买入那条修订上撤，也是一起撤', () => {
  const book = desk(); book.ok(put(), 'a'); const before = facts(book.book); book.ok(assign('op_a', { fee: '12.5' }), 'b'); const after = facts(book.book); assert.equal(book.cash, 100000 + 1000 - 29000 - 12.5);
  for (let turn = 0; turn < 3; turn += 1) { book.undo(book.book.revisions.at(-2)); assert.deepEqual(facts(book.book), before, `撤销 ${turn}`); book.undo(book.book.revisions.at(-2)); assert.deepEqual(facts(book.book), after, `恢复 ${turn}`); }
  book.undo('rv_b_t' === book.book.revisions.at(-1).id ? 'rv_b_t' : book.book.revisions.at(-1).id); assert.deepEqual(facts(book.book), before, '从买入那边撤');
  book.undo('rv_a'); assert.deepEqual([book.cash, book.book.options, book.book.recordTombstones.optionIds, book.view().totals.netCny], [100000, [], ['op_a'], 100000]);
});
test('接货后来单独改过买入：不能一起撤；删掉接货时买入留着；没改过的一起删，钱退回来', () => {
  const book = desk(); book.ok(put(), 'a'); book.ok(assign('op_a'), 'b'); const link = book.book.trades[0].id;
  book.ok({ ...buy({ feeCny: '30' }), id: link }); assert.equal(book.fails({ kind: 'undo', id: 'rv_b' })[0], 'later-change');
  const { revisions } = book.book; assert.deepEqual(['rv_b', 'rv_b_t'].map((id) => canUndo(revisions, revisions.find((item) => item.id === id))), [false, false], '两条都不给撤销按钮');
  const gone = book.ok({ kind: 'remove', family: 'options', id: 'op_a', leg: 'oe_b' }); assert.deepEqual([gone.effect.option.kept, book.book.trades.length, book.book.trades[0].feeCny, book.option().left], [link, 1, 30, 1]);
  const other = desk(); other.ok(put(), 'a'); other.ok(assign('op_a'), 'b'); other.ok({ kind: 'remove', family: 'options', id: 'op_a', leg: 'oe_b' }); assert.deepEqual([other.book.trades.length, other.cash, other.shares(), other.option().left], [0, 101000, 0, 1]);
});
test('被合约用着的买入不能删，也不能改到对不上；费用、汇率和备注照样能改；撤掉手记的那笔也一样拦', () => {
  const book = desk(); book.ok(put(), 'a'); book.ok(buy(), 'x'); book.ok(assign('op_a', { trade: 'tr_x' }), 'b'); const edit = (values) => ({ ...buy(values), id: 'tr_x' });
  assert.deepEqual(book.fails({ kind: 'remove', family: 'trades', id: 'tr_x' }), ['linked-option', '']); assert.equal(book.fails({ kind: 'undo', id: 'rv_x' })[0], 'linked-option');
  for (const [field, values] of [['price', { price: '146' }], ['date', { date: '2026-08-17' }], ['side', { side: 'sell' }], ['shares', { shares: '199' }], ['symbol', { symbol: '00941.HK' }]]) assert.deepEqual(book.fails(edit(values)), ['linked-option', field]);
  book.ok(edit({ feeCny: '8', fxRate: '0.99', note: '备注' })); book.ok(edit({ shares: '300', feeCny: '8', fxRate: '0.99', note: '备注' })); assert.deepEqual(problemsOf(book.book), []);
});

/* ── 更正 ── */
test('更正接货：日期、张数、汇率改了，带出的买入跟着改；费用只动期权自己那笔；撤销还原', () => {
  const book = desk({ rate: 0.9 }); book.ok(put({ contracts: '3', fxRate: '0.9' }), 'a'); book.ok(assign('op_a', { fxRate: '0.9' }), 'b'); const before = facts(book.book);
  const { effect } = book.ok(assign('op_a', { date: '2026-08-14', contracts: '2', fxRate: '0.92', fee: '10' }, 'oe_b'), 'c');
  const [trade] = book.book.trades; assert.deepEqual([trade.date, trade.shares, trade.fxRate, trade.price], ['2026-08-14', 400, 0.92, 145]); near(effect.cash.delta, 26100 - 53360 - 9.2); near(book.cash, 100000 + 2700 - 53360 - 9.2);
  book.undo('rv_c'); assert.deepEqual(facts(book.book), before);
  const fee = book.ok(assign('op_a', { fxRate: '0.9', fee: '5' }, 'oe_b'), 'd'); near(fee.effect.cash.delta, -4.5); assert.equal(fee.revision.carries, undefined, '只改费用，不碰买入');
  book.ok({ ...buy({ fxRate: '0.9', note: '改过' }), id: trade.id }); assert.deepEqual(book.fails(assign('op_a', { contracts: '2', fxRate: '0.9', fee: '5' }, 'oe_b')), ['trade-changed', 'date'], '买入单独改过就不从这边盖掉');
});
test('账上第一笔买入就是接货：改早日期，记账起点跟着挪，钱照样付，不会退回来', () => {
  const book = desk({ raw: purse({ positionOpeningDate: '' }) }); book.ok(put(), 'a'); book.ok(assign('op_a'), 'b'); const before = facts(book.book);
  assert.equal(book.ok(assign('op_a', { date: '2026-08-14' }, 'oe_b'), 'c').effect.cash.delta, 0); assert.deepEqual([book.cash, book.shares(), book.book.positionOpeningDate], [72000, 200, '2026-08-14']);
  book.undo('rv_c'); assert.deepEqual(facts(book.book), before);
});
test('更正和删除合约：改权利金只动差额；接过货的不能换行权价、不能直接删；删掉没接货的，钱退回来', () => {
  const book = desk(); book.ok(put(), 'a'); assert.equal(book.ok(put({ price: '6', fee: '15' }, 'op_a')).effect.cash.delta, 185); assert.deepEqual(book.fails(put({ price: '6', fee: '15' }, 'op_a')), ['unchanged', '']);
  book.ok(put({ price: '6', fee: '15', contracts: '2' }, 'op_a')); assert.equal(book.cash, 100000 + 2385); book.ok(assign('op_a'), 'b');
  assert.deepEqual(book.fails(put({ price: '6', fee: '15', contracts: '2', strike: '150' }, 'op_a')), ['option-settled', 'strike']); assert.deepEqual(book.fails(put({ price: '6', fee: '15', contracts: '2', date: '2026-08-19' }, 'op_a'))[0], 'future');
  assert.equal(book.fails({ kind: 'remove', family: 'options', id: 'op_a' })[0], 'option-settled');
  const other = desk(); other.ok(put(), 'a'); other.ok({ kind: 'remove', family: 'options', id: 'op_a' }); assert.deepEqual([other.cash, other.book.options.length, other.book.recordTombstones.optionIds], [100000, 0, ['op_a']]);
});
test('填不对的当场说明：缺到期日、到期早于开仓、张数不是整数、费用比权利金多、超出张数、早于开仓、到期一周以后', () => {
  const book = desk(); assert.deepEqual(book.fails(put({ expiry: '' })), ['blank', 'expiry']); assert.deepEqual(book.fails(put({ expiry: '2026-08-01' })), ['expiry-early', 'expiry']); assert.deepEqual(book.fails(put({ contracts: '1.5' })), ['not-whole', 'contracts']);
  assert.deepEqual(book.fails(put({ fee: '1000' })), ['fee-too-large', 'fee']); assert.deepEqual(book.fails(put({ multiplier: '' })), ['blank', 'multiplier'], '乘数不替用户写死'); assert.deepEqual(book.fails(put({ right: '' })), ['blank', 'right']);
  book.ok(put({ expiry: '2026-08-05' }), 'a'); assert.deepEqual(book.fails(assign('op_a', { contracts: '2' })), ['option-over', 'contracts']); assert.deepEqual(book.fails(assign('op_a', { date: '2026-08-01' })), ['before-open', 'date']); assert.deepEqual(book.fails(assign('op_a', { date: '2026-08-13' })), ['after-expiry', 'date']);
  book.ok(assign('op_a', { date: '2026-08-05' }));
});

/* ── 现金校准 ── */
test('权利金已经在余额里：勾上就不再加；校准以前开的仓也不再加；校准前后接货都只付一次', () => {
  const told = desk(); const { effect } = told.ok(put({ included: 'yes' }), 'a'); assert.deepEqual([effect.cash.delta, effect.included, effect.option.owedCny[1]], [0, true, 1000]); assert.equal(told.view().totals.netCny, 99000);
  const past = desk(); past.ok({ kind: 'calibrate', values: { date: '2026-08-10', amountCny: '50000', note: '' } }); assert.deepEqual([past.ok(put(), 'a').effect.cash.delta, past.ok(put(), 'b').effect.absorbed], [0, true]);
  assert.equal(past.ok(assign('op_a'), 'c').effect.cash.delta, -29000);
  const later = desk(); later.ok(put(), 'a'); later.ok(assign('op_a'), 'b'); later.ok({ kind: 'calibrate', values: { date: DAY, amountCny: '72000', note: '' } }, 'k'); assert.equal(later.cash, 72000);
  later.undo('rv_k'); assert.equal(later.cash, 72000); later.undo('rv_b'); assert.equal(later.cash, 101000); later.undo(later.book.revisions.at(-2)); assert.equal(later.cash, 72000);
});

/* ── 券商对照 ── */
test('券商持仓卡：−1 × 200、均价 3.12、成本基础 −624.80、市值 −408.40、收盘 2.10、当日 +6.30：估值 2.042，累计浮盈 216.40', () => {
  const book = desk(); book.ok(put({ price: '3.12', net: '624.80', fxRate: '1' }), 'a'); assert.equal(book.cash, 100624.8, '成本基础以整笔为准，不是 624.00');
  const card = { 'card:contracts': '-1', 'card:average': '3.12', 'card:basis': '-624.80', 'card:value': '-408.40', 'card:close': '2.10', 'card:day': '6.30' };
  book.ok({ kind: 'quote', option: 'op_a', values: { date: DAY, ...card } }); const own = book.option();
  near(own.quote.price, 2.042); assert.deepEqual([own.owed, own.gain, own.card.gain, own.card.day, own.byCard], [408.4, 216.4, 216.4, 6.3, true], '市值不是 420.00，当日盈亏不再加一遍'); near(book.view().totals.netCny, 100216.4);
  assert.equal(book.cash, 100624.8, '看过持仓卡不等于又收到钱');
});

test('持仓卡有整笔市值就按它算：填了收盘价也不盖过；没写张数的只管记卡那时的几张；每张股数改对以后，整笔的数不变', () => {
  const card = (values = {}, date = DAY) => ({ kind: 'quote', option: 'op_a', values: { date, 'card:basis': '-624.80', 'card:value': '-408.40', 'card:close': '2.10', ...values } }); const seen = (book) => { const own = book.option(); return [own.owed, own.gain, own.byCard]; };
  const both = desk(); both.ok(put({ price: '3.12', net: '624.80' }), 'a'); both.ok(card({ price: '2.10' })); assert.deepEqual(seen(both), [408.4, 216.4, true]); near(both.view().totals.netCny, 100216.4, '不是 420'); const [kept] = both.book.options[0].quotes; near(kept.price, 2.042, '存下的也是'); assert.equal(kept.from, 'value');
  // 2 张收 2,000，市值 1,200：了结 1 张以后，负债 600，浮盈是剩下那张的 400，不是两张的 800
  const whole = { 'card:basis': '-2000', 'card:value': '-1200', 'card:close': '' }; for (const [day, step] of [['2026-08-12', assign('op_a')], ['2026-08-12', close('op_a', { price: '2', fee: '3', date: '2026-08-12' })], [DAY, assign('op_a')]]) { const book = desk(); book.ok(put({ contracts: '2' }), 'a'); book.ok(card(whole, day)); assert.deepEqual(seen(book), [1200, 800, true]); book.ok(step, 'b'); assert.deepEqual(seen(book), [600, 400, false], `${day} ${step.kind}`); }
  // 记卡以后才补记更早的一次买回：券商那天的卡上本来就只剩 1 张
  const early = desk(); early.ok(put({ contracts: '2' }), 'a'); early.ok(card({ 'card:basis': '-1000', 'card:value': '-600', 'card:close': '' }, '2026-08-12')); early.ok(close('op_a', { price: '2', date: '2026-08-10' }), 'b'); assert.deepEqual(seen(early), [600, 400, true]);
  // 同一天先了结、再照卡更新：卡上说的是剩下那张
  const after = desk(); after.ok(put({ contracts: '2' }), 'a'); after.ok(assign('op_a'), 'b'); after.ok(card({ 'card:basis': '-1000', 'card:value': '-600' })); assert.deepEqual(seen(after), [600, 400, true]);
  const fixed = desk(); fixed.ok(put({ multiplier: '100', price: '3.12', net: '624.80' }), 'a'); fixed.ok(card({ 'card:contracts': '-1' })); assert.deepEqual(seen(fixed), [408.4, 216.4, true]); fixed.ok(put({ price: '3.12', net: '624.80' }, 'op_a')); assert.deepEqual(seen(fixed), [408.4, 216.4, true], '改成 200 股'); near(fixed.option().quote.price, 2.042);
});
test('照卡估值以后同一天又了结：重试那次估值不会改算成剩下的几张，撤销了结以后照旧', async () => {
  const card = (basis, value) => ({ kind: 'quote', option: 'op_a', values: { date: DAY, 'card:basis': String(basis), 'card:value': String(value) } }); const seen = (book) => { const [own] = openLedger(JSON.stringify(book), { market: feed(DAY, 140), today: new Date(`${DAY}T12:00:00`), supported: LEDGER_VERSION }).view.options; return [own.left, own.owed, own.gain, own.byCard]; };
  const { ledger } = await start(); for (const [op, intent] of [['a', put({ contracts: '2' })], ['q', card(-2000, -1200)], ['s', assign('op_a')]]) assert.ok((await ledger.submit(intent, { op })).ok, op);
  const quotes = JSON.stringify(ledger.snapshot.options[0].quotes); const again = await ledger.submit(card(-2000, -1200), { op: 'q' }); assert.deepEqual([again.ok, again.repeated, again.differs], [true, true, undefined]); assert.equal(JSON.stringify(ledger.snapshot.options[0].quotes), quotes); assert.deepEqual(seen(ledger.snapshot), [1, 600, 400, false]); assert.ok(!quotes.includes('covers'), '现算的不存');
  assert.ok((await ledger.undo('rv_s')).ok); assert.deepEqual(seen(ledger.snapshot), [2, 1200, 800, true]);
});

/* ── 收益 ── */
test('开仓不算赚；接货那天合计 0；全年收益和现金、净资产的变化对得上，来源里权利金单独一行，不算股息和入金', () => {
  const book = desk({ day: OPEN }); book.ok(put(), 'a'); const row = () => book.view().returns.years[0]; near(row()?.gainCny ?? 0, 0, '开仓');
  book.now.day = '2026-08-10'; book.ok({ kind: 'quote', option: 'op_a', values: { date: '2026-08-10', price: '8' } }); near(row().gainCny, -600, '盯市');
  book.now.day = DAY; book.ok(assign('op_a'), 'b'); near(row().gainCny, 0, '接货'); const view = book.view(); near(view.totals.netCny, 100000);
  const items = Object.fromEntries(view.returns.years[0].sourcesOfGain.items.map(({ key, amountCny }) => [key, amountCny])); assert.deepEqual(items, { price: -1000, option: 1000 }); assert.deepEqual([view.returns.years[0].netInflowCny, view.receipts.length], [0, 0]);
});
test('余额里早有权利金、后来才登记合约：以前的净资产不会先多出一截再掉下去', () => {
  const shot = (date) => ({ date, netCny: 101000, totalMarketValueCny: 0, cashCny: 101000, liabilityCny: 0, cashModelActive: true, rates: { CNY: 1, USD: 7, HKD: 1 }, holdings: [] });
  const book = desk({ raw: purse({ currentCashCny: 101000, dailySnapshots: [shot('2026-08-05'), shot('2026-08-12')] }) }); book.ok(put({ included: 'yes' }), 'a'); const view = book.view();
  assert.deepEqual(view.history.points.map((item) => item.netCny), [100000, 100000, 100000]); near(view.returns.years[0].gainCny, 0);
});

/* ── 存储 ── */
test('没有期权的账本不提高写入要求；记过一张以后，早先的 V3 读到就停下，不会存回一份少了合约的账', async () => {
  const plainBook = desk(); plainBook.ok(buy()); assert.equal(plainBook.book.ledgerInfo.minWriterVersion, LEDGER_VERSION); assert.ok(!('options' in plainBook.book) && !('optionLiabilityCny' in plainBook.book.dailySnapshots.at(-1)));
  const book = desk(); book.ok(put(), 'a'); assert.deepEqual([book.book.version, book.book.ledgerInfo.minWriterVersion, OPTION_WRITER], [LEDGER_VERSION, 7, 7]); assert.equal(versionState(book.book), 'ok');
  assert.equal(versionState({ ...book.book, ledgerInfo: { ...book.book.ledgerInfo, minWriterVersion: WRITER_VERSION + 1 } }), 'future'); assert.equal(versionState({ ...book.book, ledgerInfo: { ...book.book.ledgerInfo, sealed: { at: '' } } }), 'future', '停写过的');
  book.undo('rv_a'); assert.equal(book.book.ledgerInfo.minWriterVersion, 7, '修订里还有合约');
  const weaker = copy(book.book); weaker.ledgerInfo.minWriterVersion = 6; assert.ok(problemsOf(weaker).some((item) => item.field === 'ledgerInfo/minWriterVersion'));
});
test('备份导出再导入，合约、关联和欠款逐项相同；少了合约、少了一次接货、关联断了都会被拦下', () => {
  const book = desk(); book.ok(put({ contracts: '2' }), 'a'); book.ok(assign('op_a'), 'b'); const file = readExchange(writeExchange(book.book)); assert.equal(file.status, 'ok'); assert.deepEqual(file.snapshot.options, book.book.options);
  const less = (change) => { const next = copy(book.book); change(next); return [...lostFrom(book.book, next), ...newProblems(book.book, next)].map((item) => `${item.code}|${item.family}`); };
  assert.ok(less((next) => { next.options = []; }).includes('lost|options')); assert.ok(less((next) => { next.options[0].events = []; }).includes('lost|options')); assert.ok(less((next) => { delete next.options; }).length); assert.ok(less((next) => { next.trades = []; }).includes('unlinked|options'));
  assert.ok(less((next) => { next.options[0].events[0].contracts = 3; }).includes('oversold|options')); assert.ok(less((next) => { next.trades[0].price = 146; }).includes('mislinked|options'));
});
test('读不懂的合约给空，不猜；候选只列说得通的', () => {
  for (const key of ['right', 'symbol', 'date', 'expiry', 'strike', 'multiplier', 'contracts']) { const raw = { id: 'op_1', right: 'put', symbol: HK, date: OPEN, expiry: '2026-08-28', strike: 145, multiplier: 200, contracts: 1, currency: 'HKD', price: 5, fxRate: 1 }; assert.ok(cleanOption(raw)); assert.equal(cleanOption({ ...raw, [key]: '' }), null, key); }
  const option = cleanOption({ id: 'op_1', right: 'put', symbol: HK, date: OPEN, expiry: '2026-08-28', strike: 145, multiplier: 200, contracts: 1, currency: 'HKD', price: 5, fxRate: 1 });
  const trade = { id: 't', symbol: HK, side: 'buy', currency: 'HKD', price: 145, date: '2026-09-04', shares: 200 }; const list = (item) => linkable(option, { trades: [item], options: [], contracts: 1 }).length;
  assert.deepEqual([list(trade), list({ ...trade, date: '2026-09-05' }), list({ ...trade, currency: 'CNY' })], [1, 0, 0]);
});

/* ── 两台设备 ── */
test('两台设备：一边接货、一边记别的，合起来各算一次；两边各接一次同一张，由用户选一边，买入跟着走', () => {
  const base = desk(); base.ok(put(), 'a'); const fork = () => { const one = desk(); one.book = copy(base.book); return one; }; const env = base.env();
  const [one, two] = [fork(), fork()]; one.ok(assign('op_a'), 'm1'); two.ok({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: '500', note: '' } }, 'n1');
  const { snapshot } = mergeBooks(base.book, one.book, two.book, env); assert.deepEqual([snapshot.currentCashCny, snapshot.trades.length, snapshot.options[0].events.length, snapshot.ledgerInfo.minWriterVersion], [72500, 1, 1, 7]); assert.deepEqual(problemsOf(snapshot), []);
  const three = fork(); three.ok(assign('op_a', { date: '2026-08-17' }), 'm2'); const asked = mergeBooks(base.book, one.book, three.book, env); assert.deepEqual(asked.conflicts.map((item) => item.key), ['options|op_a']);
  for (const [side, id, date] of [['mine', 'tr_m1_t', DAY], ['theirs', 'tr_m2_t', '2026-08-17']]) { const done = mergeBooks(base.book, one.book, three.book, { ...env, choices: { 'options|op_a': side } }).snapshot; assert.deepEqual([done.trades.map((item) => [item.id, item.date]), done.options[0].events.length, done.currentCashCny], [[[id, date]], 1, 72000], side); assert.deepEqual(problemsOf(done), []); }
});
test('两台设备各记了一张一样的合约、各接了一次货：问是不是同一张，说是就只留一张合约、一笔买入', () => {
  const base = desk(); const env = base.env(); const [one, two] = [desk(), desk()]; for (const [item, name] of [[one, 'm'], [two, 'n']]) { item.book = copy(base.book); item.ok(put(), `${name}1`); item.ok(assign(`op_${name}1`), `${name}2`); }
  const asked = mergeBooks(base.book, one.book, two.book, env); assert.deepEqual(asked.conflicts.map((item) => [item.kind, item.family]), [['twin', 'options']]);
  const [{ key }] = asked.conflicts; const same = mergeBooks(base.book, one.book, two.book, { ...env, choices: { [key]: 'theirs' } }).snapshot; assert.deepEqual([same.options.length, same.trades.length, same.currentCashCny], [1, 1, 72000]); assert.deepEqual(problemsOf(same), []);
  const apart = mergeBooks(base.book, one.book, two.book, { ...env, choices: { [key]: 'both' } }); const both = apart.snapshot || mergeBooks(base.book, one.book, two.book, { ...env, choices: { [key]: 'both', ...Object.fromEntries(apart.conflicts.map((item) => [item.key, 'both'])) } }).snapshot; assert.deepEqual([both.options.length, both.trades.length, both.currentCashCny], [2, 2, 44000]); assert.deepEqual(problemsOf(both), []);
});
test('每日结算：负债照减、合约一个字不动；转回旧版时停下说明，不给一份少了负债的旧账', async () => {

  const book = desk(); book.ok(put(), 'a'); book.ok({ kind: 'quote', option: 'op_a', values: { date: DAY, price: '8' } }); const done = settleBook(book.book, { market: feed('2026-08-19', 140), today: new Date('2026-08-19T18:00:00') });
  const next = done.snapshot; assert.deepEqual(next.options, book.book.options); const row = next.dailySnapshots.at(-1); assert.deepEqual([row.date, row.netCny, row.optionLiabilityCny], ['2026-08-19', 99400, 1600]); assert.deepEqual([done.changed, problemsOf(next)], [true, []]);
  const answer = rollBack({ ledger: writeExchange(book.book) }, { market: feed(DAY, 140), today: new Date(`${DAY}T12:00:00`) }); assert.deepEqual([answer.ok, answer.reason, answer.restored], [false, 'options', undefined]);
});
test('两台设备：一边关联了买入、另一边删掉了它，两件事一起选；没有合约的一边并进来，写入要求跟着提高', () => {
  const base = desk(); base.ok(put(), 'a'); base.ok(buy(), 'x'); const fork = () => { const one = desk(); one.book = copy(base.book); return one; }; const env = base.env();
  const [one, two] = [fork(), fork()]; one.ok(assign('op_a', { trade: 'tr_x' }), 'm1'); two.ok({ kind: 'remove', family: 'trades', id: 'tr_x' }, 'n1');
  assert.deepEqual(mergeBooks(base.book, one.book, two.book, env).conflicts.map((item) => item.key), ['trades|tr_x']);
  const keep = mergeBooks(base.book, one.book, two.book, { ...env, choices: { 'trades|tr_x': 'mine' } }).snapshot; assert.deepEqual([keep.trades.length, keep.options[0].events.length, keep.currentCashCny], [1, 1, 72000]);
  const drop = mergeBooks(base.book, one.book, two.book, { ...env, choices: { 'trades|tr_x': 'theirs' } }).snapshot; assert.deepEqual([drop.trades.length, drop.options[0].events.length, drop.currentCashCny], [0, 0, 101000]);
  const plainBook = desk(); const [left, right] = [desk(), desk()]; left.book = copy(plainBook.book); right.book = copy(plainBook.book); left.ok(buy(), 'p'); right.ok(put(), 'q'); assert.equal(mergeBooks(plainBook.book, left.book, right.book, env).snapshot.ledgerInfo.minWriterVersion, 7);
});

/* ── J1b：备兑 Call、买回平仓、到期未行权 ── */
const close = (option, values = {}, id) => ({ kind: 'close', option, ...(id ? { id } : {}), values: { date: '2026-08-10', contracts: '1', price: '2', fee: '', fxRate: '1', ...values } });
const expire = (option, contracts = '1', id) => ({ kind: 'expire', option, ...(id ? { id } : {}), values: { contracts } });
const call = (values = {}, id) => put({ right: 'call', strike: '120', price: '3', ...values }, id);
const shares = (count, values = {}) => buy({ date: '2026-08-01', shares: String(count), price: '100', ...values });

test('平仓与作废：2 张收 5、开仓费 10；一张 2 元买回付费 3，另一张到期：592 + 995 = 1,587，没有股票', () => {
  const book = desk(); book.ok(put({ contracts: '2', fee: '10', expiry: '2026-08-14' }), 'a'); near(book.cash, 101990);
  const first = book.ok(close('op_a', { fee: '3' }), 'b').effect; assert.deepEqual([first.cash.delta, first.option.left, first.option.event.realized, first.option.owedCny], [-403, [2, 1], 592, [2000, 1000]]);
  const second = book.ok(expire('op_a'), 'c').effect; assert.deepEqual([second.cash.delta, second.option.left, second.option.event.realized, second.option.owedCny, second.option.event.date], [0, [1, 0], 995, [1000, 0], '2026-08-14']);
  const own = book.option(); assert.deepEqual([own.status, own.realized, own.realizedCny, own.closedOn, book.shares(), book.book.trades.length], ['closed', 1587, 1587, '2026-08-14', 0, 0]);
  const { totals } = book.view(); assert.deepEqual([totals.cashCny, totals.optionCny, totals.netCny], [101587, 0, 101587]);
});
test('备兑 Call：200 股成本 100，收 3，按 120 交股：0 股，股票 +4,000，权利金 600，合计收现 24,600', () => {
  const book = desk({ price: 110 }); book.ok(shares(200), 'x'); const from = book.cash;
  const opened = book.ok(call(), 'a').effect; assert.deepEqual([opened.cash.delta, opened.option.shares, opened.option.cover, opened.option.netCny], [600, 200, { held: 200, ready: 200, short: 0 }, [102000, 102000]]);
  const { effect } = book.ok(assign('op_a'), 'b'); assert.deepEqual([effect.cash.delta, effect.option.event.economic, effect.symbols[0].shares], [24000, 123, [200, 0]]);
  const trade = book.book.trades.find((item) => item.side === 'sell'); assert.deepEqual([trade.shares, trade.price, trade.id], [200, 120, 'tr_b_t']);
  assert.deepEqual([book.cash - from, book.shares(), book.option().realized], [24600, 0, 600]); near(effect.symbols[0].realizedCny[1] - effect.symbols[0].realizedCny[0], 4000); near(book.view().totals.netCny, 104600);
});
test('备兑数量：先到期的先占，差多少写多少，不出现负持股；卖掉正股以后跟着变', () => {
  const book = desk({ price: 110 }); const cover = () => Object.fromEntries(book.view().options.map((item) => [item.id, item.cover])); book.ok(shares(300), 'x');
  book.ok(call({ expiry: '2026-09-25' }), 'late'); book.ok(call({ expiry: '2026-08-28' }), 'soon');
  assert.deepEqual(cover(), { op_soon: { held: 300, ready: 200, short: 0 }, op_late: { held: 300, ready: 100, short: 100 } });
  book.ok(put({ expiry: '2026-08-21' }), 'p'); assert.equal(cover().op_p, undefined, 'Put 不占股票');
  book.ok(buy({ side: 'sell', shares: '200', price: '110' }), 's'); assert.deepEqual(cover(), { op_soon: { held: 100, ready: 100, short: 100 }, op_late: { held: 100, ready: 0, short: 200 }, op_p: undefined });
  assert.deepEqual(book.fails(assign('op_soon')), ['oversold', 'shares']); assert.equal(book.shares(), 100, '不够交就不记');
  const none = desk(); none.ok(call(), 'a'); assert.deepEqual(none.option().cover, { held: 0, ready: 0, short: 200 });
});
test('没平仓的估值不虚增净资产：正股涨过行权价，Call 的负债照报价变大；没有报价按开仓价，不当成已经赚到', () => {
  const book = desk({ price: 130 }); book.ok(shares(200), 'x'); book.ok(call(), 'a'); near(book.view().totals.netCny, 106000, '权利金没有先算成赚的');
  book.ok({ kind: 'quote', option: 'op_a', values: { date: DAY, price: '11' } }); const { totals } = book.view(); near(totals.netCny, 104400); near(totals.optionCny, 2200);
});
test('一张合约分三种方式了结：部分接货、部分买回、余下到期，权利金一分不差，每种各记各的现金', () => {
  const book = desk(); book.ok(put({ contracts: '3', price: '', net: '1000.01', expiry: '2026-08-14' }), 'a'); book.ok(close('op_a', { price: '1.5' }), 'b'); book.ok(assign('op_a', { date: '2026-08-14' }), 'c'); book.ok(expire('op_a'), 'd');
  const { events, left, rest } = book.option(); near(events.reduce((sum, item) => sum + item.premium, 0), 1000.01); assert.deepEqual([left, rest, events.map((item) => item.kind)], [0, 0, ['close', 'assign', 'expire']]); near(book.cash, 100000 + 1000.01 - 300 - 29000); assert.equal(book.shares(), 200);
});
test('平仓和到期填不对的当场说明', () => {
  const book = desk(); book.ok(put(), 'a'); const old = desk(); old.ok(put({ expiry: '2026-08-14' }), 'a');
  assert.deepEqual(book.fails(expire('op_a')), ['not-expired', 'contracts']); assert.deepEqual(old.fails(close('op_a', { date: '2026-08-15' })), ['after-expiry', 'date']); assert.deepEqual(book.fails(close('op_a', { date: '2026-08-02' })), ['before-open', 'date']);
  assert.deepEqual(book.fails(close('op_a', { contracts: '2' })), ['option-over', 'contracts']); assert.deepEqual(old.fails(expire('op_a', '2')), ['option-over', 'contracts']); assert.deepEqual(book.fails(close('op_a', { price: '' })), ['blank', 'price']); assert.deepEqual(book.fails(close('op_a', { date: '2026-08-19' })), ['future', 'date']);
  book.ok(close('op_a'), 'b'); assert.deepEqual(book.fails(close('op_a')), ['option-over', 'contracts']); assert.equal(book.fails({ ...assign('op_a'), id: 'oe_b' })[0], 'gone', '平仓那条不能当成接货来改'); assert.deepEqual(book.fails(put({ expiry: '2026-08-09' }, 'op_a')), ['expiry-early', 'expiry']);
});
test('更正和删除：平仓改价改费只补差额；到期记录跟着到期日走；删掉就回到了结以前', () => {
  const book = desk(); book.ok(put({ contracts: '2', expiry: '2026-08-14' }), 'a'); const open = facts(book.book); book.ok(close('op_a'), 'b'); near(book.cash, 101600);
  assert.equal(book.ok(close('op_a', { price: '2.5', fee: '1' }, 'oe_b')).effect.cash.delta, -101); near(book.cash, 101499); assert.deepEqual(book.fails(close('op_a', { price: '2.5', fee: '1' }, 'oe_b')), ['unchanged', '']);
  book.ok(expire('op_a'), 'c'); assert.deepEqual(book.fails(expire('op_a', '1', 'oe_c')), ['unchanged', '']); book.ok(put({ contracts: '2', expiry: '2026-08-17' }, 'op_a')); assert.equal(book.option().events.find((item) => item.kind === 'expire').date, '2026-08-17'); assert.deepEqual(book.fails(put({ contracts: '2', expiry: '2026-08-28' }, 'op_a')), ['not-expired', 'expiry']);
  book.ok(put({ contracts: '2', expiry: '2026-08-14' }, 'op_a')); for (const leg of ['oe_c', 'oe_b']) book.ok({ kind: 'remove', family: 'options', id: 'op_a', leg }); assert.deepEqual(facts(book.book), open);
});
test('平仓、到期的撤销、恢复、再撤销都精确还原；连点、换页再提交只记一次', async () => {
  const book = desk(); book.ok(put({ contracts: '2', expiry: '2026-08-14' }), 'a'); const steps = [facts(book.book)]; book.ok(close('op_a', { fee: '3' }), 'b'); steps.push(facts(book.book)); book.ok(expire('op_a'), 'c'); steps.push(facts(book.book));
  for (let turn = 0; turn < 2; turn += 1) { book.undo(book.book.revisions.at(-1)); assert.deepEqual(facts(book.book), steps[1]); book.undo(book.book.revisions.at(-1)); assert.deepEqual(facts(book.book), steps[2]); }
  const { ledger, make } = await start(); assert.ok((await ledger.submit(put({ contracts: '2', expiry: '2026-08-14' }), { op: 'a' })).ok); const other = await make();
  for (const [intent, op] of [[close('op_a'), 'b'], [expire('op_a'), 'c']]) { const shown = ledger.preview(intent); assert.equal(shown.ok, true, JSON.stringify(shown.problem)); const saved = await Promise.all([ledger.submit(intent, { op, shown: shown.effect }), ledger.submit(intent, { op, shown: shown.effect })]); assert.ok(saved.every((item) => item.ok), JSON.stringify(saved.map((item) => item.reason))); const again = await other.submit(intent, { op }); assert.deepEqual([again.ok, again.repeated], [true, true]); }
  assert.deepEqual([ledger.snapshot.options[0].events.length, ledger.snapshot.currentCashCny], [2, 101600]);
});
test('校准前后平仓：余额里已经付过的不再扣；校准以后买回的照扣', () => {
  const book = desk(); book.ok(put({ contracts: '2' }), 'a'); book.ok({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }, 'k'); const before = book.cash;
  const past = book.ok(close('op_a', { date: '2026-08-10' }), 'b').effect; assert.deepEqual([past.cash.delta, past.absorbed], [0, true]); assert.equal(book.cash, before);
  book.now.day = '2026-08-20'; assert.equal(book.ok(close('op_a', { date: '2026-08-20' }), 'c').effect.cash.delta, -400); assert.equal(book.cash, before - 400);
});
test('接来的股票后来又卖了：删掉接货会缺股，说明哪天差多少，账不动', () => {
  const book = desk({ day: '2026-08-20' }); book.ok(put(), 'a'); book.ok(assign('op_a'), 'b'); book.ok(buy({ side: 'sell', date: '2026-08-19', shares: '150', price: '150' }), 's'); const kept = JSON.stringify(book.book);
  const { problem } = book.run({ kind: 'undo', id: 'rv_b' }); assert.deepEqual([problem.code, problem.date, problem.shares], ['oversold', '2026-08-19', 150]); assert.equal(book.fails({ kind: 'remove', family: 'options', id: 'op_a', leg: 'oe_b' })[0], 'oversold'); assert.equal(JSON.stringify(book.book), kept);
});
test('两台设备把仅有的一张各自了结：不会都算，停下来选；各了结一张的合在一起', () => {
  const base = desk(); base.ok(put({ contracts: '2', expiry: '2026-08-14' }), 'a'); const env = base.env(); const fork = (from = base) => { const one = desk(); one.book = copy(from.book); return one; };
  const [one, two] = [fork(), fork()]; one.ok(close('op_a'), 'm'); two.ok(expire('op_a'), 'n'); const both = mergeBooks(base.book, one.book, two.book, env); const whole = both.snapshot || {}; assert.deepEqual([both.conflicts?.length || 0, whole.options?.[0].events.length, whole.currentCashCny], [0, 2, 101600]);
  const [three, four] = [fork(), fork()]; three.ok(close('op_a', { contracts: '2' }), 'm'); four.ok(expire('op_a', '2'), 'n'); const clash = mergeBooks(base.book, three.book, four.book, env); assert.deepEqual(clash.conflicts.map((item) => item.key), ['options|op_a']);
  for (const [side, cash, kind] of [['mine', 101200, 'close'], ['theirs', 102000, 'expire']]) { const done = mergeBooks(base.book, three.book, four.book, { ...env, choices: { 'options|op_a': side } }).snapshot; assert.deepEqual([done.currentCashCny, done.options[0].events.map((item) => item.kind)], [cash, [kind]], side); assert.deepEqual(problemsOf(done), []); }
});
test('两台设备各确认了同一次接货（2 张里的 1 张）：停下来选，选完只有一次接货、一笔买入；日期不同的算两次', () => {
  const base = desk(); base.ok(put({ contracts: '2' }), 'a'); const env = base.env(); const fork = () => { const one = desk(); one.book = copy(base.book); return one; };
  const [one, two] = [fork(), fork()]; one.ok(assign('op_a'), 'm'); two.ok(assign('op_a'), 'n'); const asked = mergeBooks(base.book, one.book, two.book, env); assert.deepEqual(asked.conflicts.map((item) => [item.kind, item.id, item.legs]), [['twin', 'op_a', { mine: 'oe_m', theirs: 'oe_n' }]]);
  for (const side of ['mine', 'theirs']) { const done = mergeBooks(base.book, one.book, two.book, { ...env, choices: { [asked.conflicts[0].key]: side } }).snapshot; assert.deepEqual([done.options[0].events.length, done.trades.length, done.currentCashCny], [1, 1, 73000], side); assert.deepEqual(problemsOf(done), []); }
  const both = mergeBooks(base.book, one.book, two.book, { ...env, choices: { [asked.conflicts[0].key]: 'both' } }).snapshot; assert.deepEqual([both.options[0].events.length, both.trades.length, both.currentCashCny], [2, 2, 44000], '真是两次的，都留');
  const [three, four] = [fork(), fork()]; three.ok(assign('op_a'), 'm'); four.ok(assign('op_a', { date: '2026-08-17' }), 'n'); const whole = mergeBooks(base.book, three.book, four.book, env).snapshot; assert.deepEqual([whole.options[0].events.length, whole.trades.length, whole.currentCashCny], [2, 2, 44000]); assert.deepEqual(problemsOf(whole), []);
});

/* ── J1c：跨年、存取、旧程序、恢复 ── */
const { rollBack, comeBack, covers } = await import('../../scripts/v3/lib/rollback.mjs');
const { yearTrades } = await import('../../src/selectors/year-review.js');
const { settleBook } = await import('../../src/commands/settle.js');
const nightly = (book, day, { price = 140, HKD = 1 } = {}) => { book.now.day = day; book.now.price = price; book.now.rate = HKD; const done = settleBook(book.book, { market: feed(day, price, HKD), today: new Date(`${day}T18:00:00`) }); book.book = copy(done.snapshot); return book.book.dailySnapshots.find((item) => item.date === day); };
const yearOf = (book, year) => book.view().returns.years.find((item) => item.year === year);

test('跨年：年末没了结的负债带到第二年，汇率各用各天的；两年的收益加起来等于净资产变化，来源也对得上', () => {
  const book = desk({ raw: purse({ currentCashAsOfDate: '2026-11-01', positionOpeningDate: '2026-11-01' }), day: '2026-12-01', rate: 0.9 }); nightly(book, '2026-12-01', { HKD: 0.9 });
  book.now.day = '2026-12-10'; book.ok(put({ date: '2026-12-10', expiry: '2027-01-28', fxRate: '0.9' }), 'a'); near(book.cash, 100900); near(nightly(book, '2026-12-10', { HKD: 0.9 }).netCny, 100000);
  book.ok({ kind: 'quote', option: 'op_a', values: { date: '2026-12-10', price: '5' } }); const ended = nightly(book, '2026-12-31', { HKD: 0.91 }); assert.deepEqual([ended.netCny, ended.optionLiabilityCny], [99990, 910], '年末按年末汇率');
  book.now.day = '2027-01-04'; const next = nightly(book, '2027-01-04', { HKD: 0.91 }); assert.deepEqual([next.netCny, next.optionLiabilityCny], [99990, 910], '新年第一天不清零，也不变回收入');
  assert.deepEqual([2026, 2027].map((year) => yearTrades(book.view(), year).options.open), [0, 1], '没了结的只写在今年');
  book.now.day = '2027-01-20'; book.now.rate = 0.92; book.ok(assign('op_a', { date: '2027-01-20', fxRate: '0.92' }), 'b'); near(book.cash, 100900 - 26680); nightly(book, '2027-01-20', { price: 140, HKD: 0.92 });
  const [first, second] = [yearOf(book, 2026), yearOf(book, 2027)]; near(first.gainCny, -10); near(second.gainCny, 74220 + 25760 - 99990); near(first.gainCny + second.gainCny, 74220 + 25760 - 100000, '两年合计');
  for (const [item, optionCny] of [[first, -10], [second, 910]]) { const found = item.sourcesOfGain; near(found.items.find((one) => one.key === 'option')?.amountCny ?? 0, optionCny, `${item.year} 期权`); near(found.items.reduce((sum, one) => sum + one.amountCny, 0), item.gainCny, `${item.year} 各项合计`); near(found.companies.find((one) => one.symbol === HK).optionCny, optionCny); }
  const view = book.view(); assert.deepEqual([yearTrades(view, 2026).options, yearTrades(view, 2027).options], [{ opened: 1, settled: 0, realizedCny: 0, open: 0 }, { opened: 0, settled: 1, realizedCny: 900, open: 0 }]);
});
test('外币历史不重折：以后汇率怎么变，开仓、买回和到期的人民币都不动，只有没了结的估值跟着变', () => {
  const book = desk({ rate: 0.9 }); book.ok(put({ contracts: '2', fxRate: '0.9' }), 'a'); book.ok(close('op_a', { fxRate: '0.91' }), 'b'); near(book.cash, 100000 + 1800 - 364);
  const before = book.option(); book.now.rate = 0.8; const after = book.option(); assert.deepEqual([after.receivedCny, after.events[0].cashCny, after.realizedCny], [before.receivedCny, -364, before.realizedCny]); near(before.owedCny, 900); near(after.owedCny, 800);
});
test('后台结算和页面同时动：结算不改合约，连着跑两次结果一样；结算以后照样能平仓', () => {
  const book = desk(); book.ok(put({ contracts: '2', expiry: '2026-08-14' }), 'a'); nightly(book, '2026-08-18'); const once = JSON.stringify(book.book); nightly(book, '2026-08-18'); assert.equal(JSON.stringify(book.book), once); book.ok(close('op_a'), 'b'); book.ok(expire('op_a'), 'c'); const row = nightly(book, '2026-08-19'); assert.deepEqual([row.netCny, row.optionLiabilityCny], [101600, 0]); assert.equal(book.option().realized, 1600);
});
const full = () => { const book = desk({ price: 130 }); book.ok(shares(200), 'x'); book.ok(put({ contracts: '3', price: '', net: '3000.01', expiry: '2026-08-14', code: 'TEST-1' }), 'a'); book.ok(close('op_a', { fee: '3' }), 'b'); book.ok(assign('op_a', { date: '2026-08-14' }), 'c'); book.ok(expire('op_a'), 'd'); book.ok(call({ expiry: '2026-09-25' }), 'e'); book.ok({ kind: 'quote', option: 'op_e', values: { date: DAY, price: '4', 'card:average': '3', 'card:day': '6.3' } }); book.ok(put({ strike: '100' }), 'z'); book.ok({ kind: 'remove', family: 'options', id: 'op_z' }); return book; };
test('备份再导入：合约、每次了结、估值、持仓卡、删除标记和修订历史一个字不少，各页的数也一样', async () => {
  const book = full(); const text = writeExchange(book.book); const { status, snapshot } = readExchange(text); assert.equal(status, 'ok'); assert.deepEqual(copy(snapshot), copy(book.book)); assert.deepEqual([snapshot.ledgerInfo.minWriterVersion, snapshot.recordTombstones.optionIds], [OPTION_WRITER, ['op_z']]);
  const again = desk({ price: 130 }); again.book = copy(snapshot); assert.deepEqual([again.view().options, again.view().totals], [book.view().options, book.view().totals]);
  const broken = JSON.parse(text); broken.ledger.options.pop(); assert.equal(readExchange(JSON.stringify(broken)).status, 'damaged', '少了一张就读不出来，不当成好的');
});
test('转回旧版：不给旧账本，给一份完整的恢复包；里面写明只能用 V3 打开，切回来和原来一样', () => {
  const book = full(); const ledger = writeExchange(book.book); const env = { market: feed(DAY, 130), today: new Date(`${DAY}T12:00:00`) }; const answer = rollBack({ ledger }, env);
  assert.deepEqual([answer.ok, answer.reason, answer.restored, answer.report.records.options, answer.report.openContracts], [false, 'options', undefined, 2, 1]); const pack = JSON.parse(answer.pack); assert.deepEqual([pack.only, pack.restored], ['options', '']); assert.deepEqual(pack.ledger, copy(book.book));
  assert.deepEqual(covers(answer.pack, [ledger], env), { ok: true }); const back = comeBack({ pack: answer.pack, unchanged: true }, env); assert.equal(back.ok, true); assert.deepEqual(copy(back.snapshot), copy(book.book)); assert.equal(readExchange(back.text).status, 'ok');
  const cut = JSON.parse(answer.pack); cut.ledger.options.pop(); assert.equal(comeBack({ pack: JSON.stringify(cut), unchanged: true }, env).reason, 'damaged');
});
test('转回旧版期间旧账里又记了一笔：切回来时并进完整的账，合约都在；没有切换前那份就停下', () => {
  const old = JSON.stringify(purse()); const book = desk(); book.ok(put(), 'a'); const { market, today } = book.env(); const env = { market, today }; const { pack } = rollBack({ ledger: writeExchange(book.book), original: old }, env);
  const current = JSON.stringify({ ...purse(), currentCashCny: 105000, cashFlows: [{ id: 'cf_old', type: 'deposit', date: '2026-08-10', amountCny: 5000, note: '', cashTrackedCny: 5000, createdAt: '2026-08-10T02:00:00Z' }] });
  const done = comeBack({ pack, current }, env); assert.equal(done.ok, true, JSON.stringify(done).slice(0, 300)); assert.deepEqual([done.snapshot.currentCashCny, done.snapshot.options.length, done.snapshot.cashFlows.length, done.snapshot.ledgerInfo.minWriterVersion], [106000, 1, 1, OPTION_WRITER]);
  const lone = rollBack({ ledger: writeExchange(book.book) }, env).pack; assert.equal(comeBack({ pack: lone, current }, env).reason, 'need-original');
});
test('成交单号：同一张单只记一次，换操作、换合约、换了结方式都拦；单号不同、别的一样的两笔照常记', () => {
  const book = desk(); book.ok(put({ contracts: '2', ref: 'OPT-1' }), 'a'); assert.deepEqual(book.fails(put({ contracts: '2', ref: 'OPT-1' })), ['same-ref', 'ref']); assert.deepEqual(book.fails(close('op_a', { ref: 'OPT-1' })), ['same-ref', 'ref']);
  const twin = book.ok(put({ contracts: '2', ref: 'OPT-2' }), 'b'); assert.equal(twin.effect.option.twin, undefined); assert.equal(book.cash, 104000); book.ok(close('op_a', { ref: 'OPT-3' }), 'c'); assert.deepEqual(book.fails(assign('op_b', { ref: 'OPT-3' })), ['same-ref', 'ref']); assert.equal(book.option().events[0]?.ref || book.option(1).events[0].ref, 'OPT-3');
  assert.deepEqual(book.fails(close('op_a', { ref: 'OPT-3' }, 'oe_c')), ['unchanged', '']); assert.equal(book.ok(close('op_a', { ref: 'OPT-4' }, 'oe_c')).effect.cash.delta, 0, '只改单号不动钱');
  const bare = desk(); bare.ok(put(), 'a'); assert.equal(bare.ok(put(), 'b').effect.option.twin, true, '没有单号的只提醒');
});
test('两台设备：同一张成交单各记一遍，问过以后只留一张；单号不同的两张都留；各记了一次的平仓也一样', () => {
  const base = desk(); const env = base.env(); const fork = (from = base) => { const one = desk(); one.book = copy(from.book); return one; }; const merge = (from, one, two, choices = {}) => mergeBooks(from.book, one.book, two.book, { ...env, choices });
  const [one, two] = [fork(), fork()]; one.ok(put({ ref: 'OPT-1' }), 'm'); two.ok(put({ ref: 'OPT-1', price: '5.01' }), 'n'); const asked = merge(base, one, two); assert.deepEqual(asked.conflicts.map((item) => [item.kind, item.family]), [['twin', 'options']]); const left = merge(base, one, two, { [asked.conflicts[0].key]: 'mine' }).snapshot; assert.deepEqual([left.options.length, left.currentCashCny], [1, 101000]);
  const [three, four] = [fork(), fork()]; three.ok(put({ ref: 'OPT-1' }), 'm'); four.ok(put({ ref: 'OPT-2' }), 'n'); const both = merge(base, three, four).snapshot; assert.deepEqual([both.options.length, both.currentCashCny], [2, 102000]);
  const held = desk(); held.ok(put({ contracts: '2' }), 'a'); const [five, six] = [fork(held), fork(held)]; five.ok(close('op_a', { ref: 'C-1' }), 'm'); six.ok(close('op_a', { ref: 'C-1', fee: '1' }), 'n'); assert.deepEqual(merge(held, five, six).conflicts.map((item) => [item.kind, item.single, item.legs]), [['twin', true, { mine: 'oe_m', theirs: 'oe_n' }]]);
  const [seven, eight] = [fork(held), fork(held)]; seven.ok(close('op_a', { ref: 'C-1' }), 'm'); eight.ok(close('op_a', { ref: 'C-2' }), 'n'); const done = merge(held, seven, eight).snapshot; assert.deepEqual([done.options[0].events.length, done.currentCashCny], [2, 102000 - 800]);
});
test('同步时的现金：一台校准过、另一台记期权，按日期判断算不算在余额里；余额里已有的不加；有没有共同的那份、传几次都一样', () => {
  const base = desk(); const env = base.env(); const fork = () => { const one = desk(); one.book = copy(base.book); return one; };
  const [one, two] = [fork(), fork()]; one.ok({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }, 'k'); two.ok(put(), 'old'); two.ok(put({ strike: '130', included: 'yes' }), 'in'); assert.equal(two.cash, 101000);
  const joined = mergeBooks(base.book, one.book, two.book, env); const { snapshot } = joined; assert.ok(snapshot, JSON.stringify(joined.conflicts?.map((item) => item.key))); assert.deepEqual([snapshot.currentCashCny, snapshot.options.length], [50000, 2], '开仓在校准以前，余额里已经有了');
  const back = mergeBooks(base.book, two.book, one.book, env).snapshot; assert.equal(back.currentCashCny, 50000); assert.deepEqual([mergeBooks(two.book, snapshot, two.book, env).snapshot.currentCashCny, mergeBooks(null, snapshot, copy(snapshot), env).snapshot.currentCashCny], [50000, 50000]); assert.deepEqual(problemsOf(snapshot), []);
});
test('停写过的账本照样能装进恢复包再切回来：切回来的那份能写，云端对得上才给', async () => {
  const { seal } = await import('../../scripts/v3/lib/rollback.mjs'); const book = full(); const env = { market: feed(DAY, 130), today: new Date(`${DAY}T12:00:00`) }; const sealed = seal(writeExchange(book.book)); const { pack, reason } = rollBack({ ledger: sealed }, env); assert.equal(reason, 'options');
  const back = comeBack({ pack, unchanged: true, remote: sealed }, env); assert.equal(back.ok, true, back.reason); assert.equal(back.snapshot.ledgerInfo.sealed, undefined); assert.deepEqual(copy(back.snapshot), copy(book.book)); assert.equal(readExchange(back.text).status, 'ok');
  const later = desk({ price: 130 }); later.book = copy(book.book); later.ok(put({ strike: '90' }), 'w'); assert.equal(comeBack({ pack, unchanged: true, remote: seal(writeExchange(later.book)) }, env).reason, 'remote-moved');
});

/* ── J1c-01：同一张成交单分在两次开仓上 ── */
const { PAGES } = await import('../../src/pages/index.js'); const { createFormat } = await import('../../src/ui/format.js');
const forkOf = (from) => { const one = desk(); one.book = copy(from.book); return one; };
const joinOf = (from, one, two, choices = {}) => mergeBooks(from?.book ?? null, one.book, two.book, { ...desk().env(), choices });
const pickAll = (from, one, two, side) => joinOf(from, one, two, Object.fromEntries(joinOf(from, one, two).conflicts.map((item) => [item.key, side])));
const eventsOf = (book) => book.options.flatMap((item) => item.events);
const twoLots = () => { const base = desk(); base.ok(put({ ref: 'O-1' }), 'a'); base.ok(put({ ref: 'O-2' }), 'b'); return base; };
const flow = (amountCny) => ({ kind: 'cash', values: { type: 'deposit', date: DAY, amountCny: String(amountCny), note: '' } });

test('同一张成交单，两台设备挂在不同的开仓上：只问一次，只收付一次，两次开仓都在；各自的入金不受影响，再传几次也不变', () => {
  // 十万加两次权利金 2,000，加入金 300 和 40；买回付 400，或接货付 29,000
  for (const [kind, cash] of [['close', 102340 - 400], ['assign', 102340 - 29000]]) for (const swap of [false, true]) for (const side of ['mine', 'theirs']) {
    const base = twoLots(); const [left, right] = [forkOf(base), forkOf(base)]; const event = kind === 'close' ? close : assign;
    left.ok(event('op_a', { ref: 'F-1' }), 'm'); left.ok(flow(300), 'mf'); right.ok(event('op_b', { ref: 'F-1' }), 'n'); right.ok(flow(40), 'nf');
    const [one, two] = swap ? [right, left] : [left, right]; const asked = joinOf(base, one, two); assert.deepEqual(asked.conflicts.map((item) => [item.kind, item.single]), [['twin', true]]);
    const { snapshot, conflicts } = pickAll(base, one, two, side); assert.ok(snapshot, JSON.stringify(conflicts)); const say = [kind, swap, side].join();
    assert.deepEqual([snapshot.options.length, eventsOf(snapshot).length, snapshot.trades.length, snapshot.cashFlows.length, snapshot.currentCashCny], [2, 1, kind === 'close' ? 0 : 1, 2, cash], say); assert.deepEqual(problemsOf(snapshot), [], say);
    const winner = side === 'mine' ? one : two; assert.equal(eventsOf(snapshot)[0].id, eventsOf(winner.book)[0].id, say); const gone = eventsOf((winner === one ? two : one).book)[0]; assert.ok(!snapshot.revisions.some((item) => item.leg === gone.id || item.recordId === gone.trade), '没选的那次修订也不留');
    const done = { book: copy(snapshot) };
    // 没有共同的那份、另一台又传来旧的，都认得选过了，不再问，也不再扣
    for (const again of [joinOf(two, done, two), joinOf(two, two, done), joinOf(base, done, one), joinOf(base, one, done), joinOf(null, done, two), joinOf(null, two, done), joinOf(null, done, one)]) { assert.ok(again.snapshot, `${say} ${JSON.stringify(again.conflicts || again.stuck || '').slice(0, 200)}`); assert.deepEqual([eventsOf(again.snapshot).length, again.snapshot.trades.length, again.snapshot.currentCashCny], [1, snapshot.trades.length, cash], say); }
    const next = desk(); next.book = done.book; next.undo(next.book.revisions.find((item) => item.leg === eventsOf(done.book)[0].id)); assert.deepEqual([eventsOf(next.book).length, next.book.trades.length, next.cash], [0, 0, 102340], '留下的那次照样能撤');
  }
});
test('同单号选“都留”不算数，照旧停下；单号不同、没有单号的两笔都留', () => {
  const base = twoLots(); const [one, two] = [forkOf(base), forkOf(base)]; one.ok(close('op_a', { ref: 'F-1' }), 'm'); two.ok(close('op_b', { ref: 'F-1' }), 'n'); assert.equal(pickAll(base, one, two, 'both').conflicts.length, 1);
  for (const [left, right] of [['F-1', 'F-2'], ['', ''], ['F-1', '']]) { const [three, four] = [forkOf(base), forkOf(base)]; three.ok(close('op_a', { ref: left }), 'm'); four.ok(close('op_b', { ref: right }), 'n'); const { snapshot } = joinOf(base, three, four); assert.deepEqual([eventsOf(snapshot).length, snapshot.currentCashCny], [2, 101200], `${left}|${right}`); }
  // 开仓：一字不差的同一张单不用问；没有单号的仍然要问是一笔还是两笔
  const empty = desk(); const [five, six] = [forkOf(empty), forkOf(empty)]; five.ok(put({ ref: 'O-9' }), 'm'); six.ok(put({ ref: 'O-9' }), 'n'); const same = joinOf(empty, five, six).snapshot; assert.deepEqual([same.options.length, same.currentCashCny], [1, 101000]);
  // 价格不一样的由用户选一张；选过以后，没选的那份旧账再并进来也不再问
  const [low, high] = [forkOf(empty), forkOf(empty)]; low.ok(put({ ref: 'O-9' }), 'm'); high.ok(put({ ref: 'O-9', price: '6' }), 'n'); const one9 = pickAll(empty, low, high, 'theirs').snapshot; assert.equal(one9.currentCashCny, 101200); assert.equal(joinOf(null, { book: copy(one9) }, low).snapshot?.currentCashCny, 101200);
  const [seven, eight] = [forkOf(empty), forkOf(empty)]; seven.ok(put(), 'm'); eight.ok(put(), 'n'); assert.equal(pickAll(empty, seven, eight, 'both').snapshot.currentCashCny, 102000);
  // 一边当开仓记、一边当买回记，也是同一张单
  const [nine, ten] = [forkOf(base), forkOf(base)]; nine.ok(put({ ref: 'F-1', strike: '130' }), 'm'); ten.ok(close('op_b', { ref: 'F-1' }), 'n'); assert.deepEqual(['mine', 'theirs'].map((side) => pickAll(base, nine, ten, side).snapshot.currentCashCny), [103000, 101600]);
});
test('同一次接货，一边关联手记的买入、一边新记一笔：只留一笔买入；原来就在账上的买入不删', () => {
  const base = twoLots(); const [one, two] = [forkOf(base), forkOf(base)]; one.ok(buy(), 'hand'); one.ok(assign('op_a', { ref: 'F-1', trade: 'tr_hand' }), 'm'); two.ok(assign('op_b', { ref: 'F-1' }), 'n');
  for (const side of ['mine', 'theirs']) for (const flip of [false, true]) { const { snapshot, conflicts, stuck } = flip ? pickAll(base, two, one, side) : pickAll(base, one, two, side); assert.ok(snapshot, JSON.stringify(conflicts || stuck || '').slice(0, 200)); assert.deepEqual([eventsOf(snapshot).length, snapshot.trades.length, snapshot.currentCashCny], [1, 1, 73000], `${side} ${flip}`); assert.deepEqual(problemsOf(snapshot), []); }
  const held = twoLots(); held.ok(buy(), 'hand'); const [three, four] = [forkOf(held), forkOf(held)]; three.ok(assign('op_a', { ref: 'F-1', trade: 'tr_hand' }), 'm'); four.ok(assign('op_b', { ref: 'F-1', trade: 'tr_hand' }), 'n');
  for (const side of ['mine', 'theirs']) { const { snapshot } = pickAll(held, three, four, side); assert.deepEqual([eventsOf(snapshot).length, snapshot.trades.length, snapshot.currentCashCny], [1, 1, 73000], side); }
  // 另一边明说不是账上那笔、另记了一笔：选了它，账上原来那笔也还在
  const five = forkOf(held); five.ok(assign('op_b', { ref: 'F-1', trade: 'new' }), 'n'); assert.deepEqual(['mine', 'theirs'].map((side) => { const { snapshot } = pickAll(held, three, five, side); return [eventsOf(snapshot).length, snapshot.trades.length, snapshot.currentCashCny]; }), [[1, 1, 73000], [1, 2, 44000]]);
});
test('把单号改成了别处用过的：两笔都是真的成交，只退回填重的单号，钱不动；校准过的余额里已经付过的，换成另一边那次也不再扣', () => {
  const base = twoLots(); base.ok(close('op_a', { ref: 'F-1' }), 'c'); const [one, two] = [forkOf(base), forkOf(base)]; one.ok(close('op_a', { ref: 'F-7' }, 'oe_c'), 'm'); two.ok(close('op_b', { ref: 'F-7' }), 'n');
  const kept = pickAll(base, one, two, 'theirs').snapshot; assert.deepEqual([eventsOf(kept).map((item) => item.ref).sort(), kept.currentCashCny], [['F-1', 'F-7'], 101200]);
  const lots = twoLots(); const [three, four] = [forkOf(lots), forkOf(lots)]; three.ok(close('op_a', { ref: 'F-1', date: DAY }), 'm'); three.ok({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }, 'k'); for (let turn = 0; turn < 6; turn += 1) four.fails(put({ contracts: '0' })); four.ok(close('op_b', { ref: 'F-1', date: DAY }), 'n');
  for (const side of ['mine', 'theirs']) assert.equal(pickAll(lots, three, four, side).snapshot.currentCashCny, 50000, side);
});
test('选择页：同一张成交单只有两张卡，写明算在哪次开仓、付多少，没有“都留着”；遮住金额时不露数', () => {
  const base = desk(); base.ok(put({ ref: 'O-1' }), 'a'); base.ok(put({ ref: 'O-2', date: '2026-08-05', strike: '130' }), 'b'); const [one, two] = [forkOf(base), forkOf(base)]; one.ok(close('op_a', { ref: 'F-1' }), 'm'); two.ok(close('op_b', { ref: 'F-1' }), 'n');
  const page = (hidden) => String(PAGES.sync({ view: one.view(), f: createFormat(hidden), nameOf: () => '示例港股', params: {}, ui: {}, ledger: { snapshot: one.book }, sync: { status: { phase: 'conflict', source: 'cloud', at: '', conflicts: joinOf(base, one, two).conflicts } } })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const shown = page(false); for (const word of ['两边记了同一张成交单，只算一次', '两次开仓都还在', '这台设备', '云端', '算在哪次开仓', '买回平仓', '130.00', '400']) assert.ok(shown.includes(word), `${word}：${shown}`); assert.doesNotMatch(shown, /都留着|是同一笔吗/); assert.doesNotMatch(page(true), /130\.00|145\.00|400/);
});

/* ── 账上第一笔买入改早日期 ── */
test('第一笔买入改早日期：起点跟着挪，钱照样付过，不退回来；撤销、恢复、再撤销都还原', () => {
  const book = desk({ raw: purse({ positionOpeningDate: '' }) }); book.ok(buy({ feeCny: '20' }), 'b'); const before = facts(book.book); assert.equal(book.cash, 70980);
  assert.equal(book.ok({ ...buy({ feeCny: '20', date: '2026-08-14' }), id: 'tr_b' }, 'c').effect.cash.delta, 0); const after = facts(book.book); assert.deepEqual([book.cash, book.shares(), book.book.positionOpeningDate, book.view().totals.netCny], [70980, 200, '2026-08-14', 98980]);
  const back = book.undo('rv_c'); assert.deepEqual(facts(book.book), before); const again = book.undo(back.revision); assert.deepEqual(facts(book.book), after); book.undo(again.revision); assert.deepEqual(facts(book.book), before);
  assert.equal(book.ok({ ...buy({ date: '2026-08-13', price: '140' }), id: 'tr_b' }).effect.cash.delta, 1020, '连价格一起改，只补差额'); assert.equal(book.cash, 72000);
});
test('改早日期时，本来就算在余额里的照旧不动：期初有持股、早于余额那天、校准时已经在账上、补填过收盘余额', () => {
  const early = (raw, date) => { const book = desk({ raw: purse(raw) }); book.ok(buy(), 'b'); book.ok({ ...buy({ date }), id: 'tr_b' }, 'c'); return book; };
  const held = early({ positionOpeningDate: '2026-08-10', holdings: [{ symbol: HK, quantity: 200, bucket: 'core', localId: 1 }] }, '2026-08-05'); assert.deepEqual([held.cash, held.book.positionOpeningDate, held.shares()], [100000, '2026-08-10', 200], '期初的 200 股里已经有它');
  const dated = early({ positionOpeningDate: '', currentCashAsOfDate: '2026-08-16' }, '2026-08-14'); assert.deepEqual([dated.cash, dated.book.positionOpeningDate], [100000, '2026-08-14'], '16 日的余额里已经付过');
  const set = desk({ raw: purse({ positionOpeningDate: '' }) }); set.ok(buy(), 'b'); set.ok({ kind: 'calibrate', values: { amountCny: '50000', date: DAY, note: '' } }); set.ok({ ...buy({ date: '2026-08-14' }), id: 'tr_b' }); assert.equal(set.cash, 50000);
  const closed = desk({ raw: purse({ positionOpeningDate: '' }) }); closed.ok(buy(), 'b'); closed.ok({ kind: 'calibrate', values: { amountCny: '100000', date: '2026-08-10', note: '' } }); assert.equal(closed.cash, 71000); closed.ok({ ...buy({ date: '2026-08-14' }), id: 'tr_b' }, 'c'); assert.equal(closed.cash, 71000); const back = closed.undo('rv_c'); assert.equal(closed.cash, 71000); closed.undo(back.revision); assert.deepEqual([closed.cash, closed.book.positionOpeningDate], [71000, '2026-08-14']);
  const linked = desk({ raw: purse({ positionOpeningDate: '' }) }); linked.ok(put(), 'a'); linked.ok(buy(), 'b'); linked.ok(assign('op_a', { trade: 'tr_b' }), 'd'); assert.deepEqual(linked.fails({ ...buy({ date: '2026-08-14' }), id: 'tr_b' }), ['linked-option', 'date']); assert.equal(linked.cash, 72000);
});

/* ── J1c-04：两次开仓差在哪里，选择页要写得出来 ── */
const cardsOf = (lots, { hidden = false, settle = close } = {}) => {
  const base = desk(); lots.forEach((lot, index) => base.ok(put(lot), 'ab'[index])); const [one, two] = [forkOf(base), forkOf(base)]; one.ok(settle('op_a', { ref: 'SHARED-REF-7788' }), 'm'); two.ok(settle('op_b', { ref: 'SHARED-REF-7788' }), 'n');
  const page = String(PAGES.sync({ view: one.view(), f: createFormat(hidden), nameOf: () => '示例港股', params: {}, ui: {}, ledger: { snapshot: one.book }, sync: { status: { phase: 'conflict', source: 'cloud', at: '', conflicts: joinOf(base, one, two).conflicts } } }));
  return page.split('class="version"').slice(1).map((card) => card.slice(card.indexOf('</i>'), card.indexOf('</button>')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
};
test('选择页：同日、同方向、同行权价的两次开仓，到期日、开仓单号、权利金或张数不同，两张卡都分得清；整串单号不露，共用的那张成交单号不拿来区分', () => {
  const long = 'BROKER-2026-0803-'; for (const [lots, words] of [
    [[{ ref: 'O-1' }, { ref: 'O-2', expiry: '2026-09-25' }], ['到期日', '到期日']],
    [[{ ref: `${long}000001` }, { ref: `${long}000002` }], ['尾号 0001', '尾号 0002']],
    [[{ ref: `A1${long}` }, { ref: `B2${long}` }], ['…A1…', '…B2…']],
    [[{ ref: 'O-1' }, { ref: '' }], ['尾号 O-1', '没有填']],
    [[{ ref: '' }, { ref: '', price: '6' }], ['每股权利金 5.00', '每股权利金 6.00']],
    [[{ ref: '' }, { ref: '', contracts: '2' }], ['开仓张数 1 张', '开仓张数 2 张']]
  ]) for (const settle of [close, assign]) {
    const cards = cardsOf(lots, { settle }); assert.equal(cards.length, 2); assert.notEqual(cards[0], cards[1], cards.join('\n')); words.forEach((word, index) => assert.ok(cards[index].includes(word), `${word}：${cards[index]}`));
    const all = cards.join(' '); assert.ok(!all.includes(long) && !all.includes('7788'), all);
  }
  // 行权价已经不同的不用多写一行；遮住金额时单号也遮住，到期日照旧看得见
  assert.doesNotMatch(cardsOf([{ ref: 'O-1' }, { ref: 'O-2', strike: '130' }]).join(), /开仓单号/); const covered = cardsOf([{ ref: `${long}000001` }, { ref: `${long}000002` }], { hidden: true }).join(' '); assert.doesNotMatch(covered, /000[12]|145\.00|400/); assert.match(covered, /到期日/);
});
test('选择页：一边撤销、一边又改过那次了结，写清是哪次开仓的哪次了结，另一张写明已经没有', () => {
  const base = desk(); base.ok(put({ ref: 'O-1' }), 'a'); const [one, two] = [forkOf(base), forkOf(base)]; one.ok(close('op_a', { ref: 'F-1' }), 'm'); two.book = copy(one.book); two.undo(two.book.revisions.findLast((item) => item.leg)); one.ok(close('op_a', { ref: 'F-1', fee: '10' }, 'oe_m'), 'e');
  const { conflicts } = joinOf(base, one, two); assert.deepEqual(conflicts.map((item) => item.kind), ['removed']);
  const page = String(PAGES.sync({ view: one.view(), f: createFormat(false), nameOf: () => '示例港股', params: {}, ui: {}, ledger: { snapshot: one.book }, sync: { status: { phase: 'conflict', source: 'cloud', at: '', conflicts } } })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const word of ['一边删了，另一边改过', '买回平仓', '到期日', '410']) assert.ok(page.includes(word), `${word}：${page}`); assert.doesNotMatch(page, /undefined|NaN|同一张成交单/);
});
