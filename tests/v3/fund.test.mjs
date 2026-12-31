/* F2：打新、分批卖出、校准现金与负债。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { newProblems, lostFrom } = await import('../../src/storage/ledger-check.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { plan, seenOf } = await import('../../src/commands/plan.js');
const { createLedger } = await import('../../src/commands/ledger.js');
const { arrivedBy, waitingBy } = await import('../../src/selectors/dividends.js');

const YANGTZE = '600900.SH'; const DAY = '2026-08-18';
const sample = (id) => SAMPLES.find((item) => item.id === id);
const envOf = (item) => { const today = new Date(`${item.today}T04:00:00`); return { market: item.market || null, today, now: today.getTime() }; };
/* 只算不存的账本，跑得快。每一步都过一遍存储层的两道检查 */
function desk(id = 'normal', change = (raw) => raw) {
  const item = sample(id); const source = change(JSON.parse(sampleRaw(item))); let snapshot = upgradeSnapshot(source); let turn = 0;
  const env = envOf(item);
  const run = (intent, op = `t${turn += 1}`) => {
    const kept = JSON.stringify(snapshot); const answer = plan(snapshot, intent, { ...env, op });
    assert.equal(JSON.stringify(snapshot), kept, '试算动了原账');
    if (!answer.ok) return answer;
    assert.deepEqual([...newProblems(snapshot, answer.snapshot), ...lostFrom(snapshot, answer.snapshot, answer.intent)].map((one) => one.key), [], JSON.stringify(intent).slice(0, 200));
    snapshot = JSON.parse(JSON.stringify(answer.snapshot)); return answer;
  };
  const ok = (intent, op) => { const answer = run(intent, op); assert.equal(answer.ok, true, `${JSON.stringify(intent).slice(0, 200)} → ${JSON.stringify(answer.problem)}`); return answer; };
  const view = () => openLedger(JSON.stringify(snapshot), { market: item.market, today: env.today, supported: LEDGER_VERSION }).view;
  return { run, ok, view, outside: (change) => { snapshot = change(JSON.parse(JSON.stringify(snapshot))); }, undo: (revision) => ok({ kind: 'undo', id: revision.id || revision }), get now() { return snapshot; }, get cash() { return snapshot.currentCashCny; }, last: () => snapshot.revisions.at(-1), round: (name = 'ipo_1') => view().ipoRounds.find((one) => one.id === name) };
}
const cash = (values = {}) => ({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: '1000', note: '', ...values } });
/* 校准日之前漏记的一笔 */
const cash_ = (amount) => cash({ date: '2026-08-15', type: amount < 0 ? 'withdrawal' : 'deposit', amountCny: String(Math.abs(amount)) });
const trade = (values = {}) => ({ kind: 'trade', values: { date: DAY, symbol: YANGTZE, side: 'buy', shares: '100', price: '20', fxRate: '', feeCny: '5', bucket: 'core', note: '', ...values } });
const ipo = (values = {}, id) => ({ kind: 'ipo', ...(id ? { id } : {}), values: { name: '星澜科技', date: '2026-08-14', shares: '500', price: '10', feeCny: '', note: '', ...values } });
const sell = (values = {}, round = 'ipo_1', id) => ({ kind: 'ipoSell', round, ...(id ? { id } : {}), values: { date: DAY, shares: '200', price: '13.80', feeCny: '5', ...values } });
const calibrate = (amountCny, values = {}) => ({ kind: 'calibrate', values: { date: DAY, amountCny: String(amountCny), note: '', ...values } });
const owe = (amountCny, values = {}) => ({ kind: 'liability', values: { date: DAY, amountCny: String(amountCny), note: '', ...values } });
const near = (left, right, say) => assert.ok(Math.abs(left - right) < 0.005, `${say || ''} ${left} ≠ ${right}`);

/* ── 打新 ── */
test('Q06：缴款 5,000，卖 200 股、13.80、费 5：净收 2,755，余 300 股、成本 3,000，已实现 755', () => {
  const book = desk(); const before = book.cash; const past = book.view().totals.netCny;
  const paid = book.ok(ipo(), 'new'); assert.deepEqual([paid.effect.cash.delta, paid.effect.ipo.shares, paid.effect.ipo.costCny], [-5000, [0, 500], [0, 5000]]);
  assert.equal(book.view().totals.netCny, past, '缴款只是现金转成在途');
  const sold = book.ok(sell({}, 'ipo_new'), 's1');
  assert.deepEqual(sold.effect.ipo.sale, { netCny: 2755, costCny: 2000, realizedCny: 755 }); assert.equal(sold.effect.cash.delta, 2755);
  const round = book.round('ipo_new'); assert.deepEqual([round.remainingShares, round.remainingCostCny, round.realizedPnlCny, round.isOpen], [300, 3000, 755, true]);
  assert.equal(book.cash, before - 5000 + 2755); near(book.view().totals.netCny, past + 755); assert.equal(book.view().years[0].netInflowCny, desk().view().years[0].netInflowCny, '不算出入金');
  assert.equal(book.view().years[0].ipoPnlCny, 755);
});
test('旧单没有单列费用：卖出不填费用净收 2,760，改备注和名字不补扣；填了费用才按填的扣一次', () => {
  const book = desk('normal', (raw) => { raw.ipoRounds[0].sells = [{ id: 'old', date: '2026-08-15', shares: 200, price: 13.8, cashTrackedCny: null }]; return raw; });
  const before = book.cash; assert.equal(book.round().sells[0].netCny, 2760); assert.equal(book.round().feeCny, null);
  book.ok(ipo({ name: '改个名字', date: '2026-08-12', note: '备注' }, 'ipo_1')); assert.equal(book.cash, before); assert.ok(!('feeCny' in book.now.ipoRounds[0]));
  book.ok(sell({ date: '2026-08-15', feeCny: '' , price: '13.9' }, 'ipo_1', 'old')); assert.equal(book.cash, before + 20); assert.ok(!('feeCny' in book.now.ipoRounds[0].sells[0]));
  book.ok(sell({ date: '2026-08-15', price: '13.9', feeCny: '5' }, 'ipo_1', 'old')); assert.equal(book.cash, before + 15); assert.equal(book.round().sells[0].realizedPnlCny, 775);
  book.undo(book.last()); assert.equal(book.cash, before + 20); assert.ok(!('feeCny' in book.now.ipoRounds[0].sells[0]), '撤销后回到没有单列');
});
test('费用除不尽：各笔结转成本加起来正好是全部成本，收益合计等于总净收减总成本，净资产每步都对得上', () => {
  for (const [shares, price, fee, lots] of [[300, 7.77, 1, [100, 100, 100]], [700, 3.333, 0.01, [1, 299, 133, 267]], [1000, 18.88, 5.55, [333, 333, 334]], [7, 1.11, 3.33, [1, 1, 1, 1, 1, 1, 1]]]) {
    const book = desk(); const start = book.view().totals.netCny; book.ok(ipo({ shares: String(shares), price: String(price), feeCny: String(fee) }), 'n');
    near(book.view().totals.netCny, start, '缴款含费用转成在途'); let gained = 0;
    lots.forEach((count, index) => { const { effect } = book.ok(sell({ shares: String(count), price: String(price * 1.31), feeCny: '1.03' }, 'ipo_n'), `s${index}`); gained += effect.ipo.sale.realizedCny; near(book.view().totals.netCny, start + gained, `第 ${index + 1} 笔`); near(effect.ipo.realizedCny[1], gained); });
    const round = book.round('ipo_n'); const sum = (key) => round.sells.reduce((total, item) => total + item[key], 0);
    assert.deepEqual([round.isOpen, round.remainingCostCny], [false, 0]); near(sum('costCny'), round.costCny); near(round.costCny, Math.round(shares * price * 100) / 100 + fee); near(sum('realizedPnlCny'), sum('netCny') - round.costCny); near(book.view().years[0].ipoPnlCny, round.realizedPnlCny);
  }
});
test('卖不了的当场说明：超过剩余、早于缴款、费用比成交额还多、没填名称、没选轮次、改少中签股数', () => {
  const book = desk(); const code = (intent) => { const { ok, problem } = book.run(intent); assert.equal(ok, false); return [problem.code, problem.field, problem.shares ?? problem.date ?? '']; };
  assert.deepEqual(code(sell({ shares: '501' })), ['ipo-oversold', 'shares', 500]); assert.deepEqual(code(sell({ date: '2026-08-11' })), ['before-buy', 'date', '2026-08-12']);
  assert.deepEqual(code(sell({ shares: '1', price: '5' })), ['fee-too-large', 'feeCny', '']); assert.deepEqual(code(ipo({ name: ' ' })), ['blank', 'name', '']); assert.deepEqual(code(sell({}, '')), ['blank', 'round', '']);
  book.ok(sell(), 's1'); assert.deepEqual(code(sell({ shares: '301' })), ['ipo-oversold', 'shares', 300]); assert.deepEqual(code(ipo({ date: '2026-08-12', shares: '199' }, 'ipo_1')), ['ipo-oversold', 'shares', 200]);
  book.ok(sell({ date: '2026-08-15', shares: '1', feeCny: '' }), 's2'); assert.deepEqual(code(ipo({ date: DAY }, 'ipo_1')), ['before-buy', 'date', '2026-08-15']); book.undo(book.last()); assert.deepEqual(code(sell({ shares: '501' }, 'ipo_1', 'ips_s1')), ['ipo-oversold', 'shares', 500]);
  assert.deepEqual(code(ipo({ date: '2026-08-12', name: '示例新股' }, 'ipo_1')), ['unchanged', undefined, '']);
});
test('更正、删除一笔卖出、删除整轮，再逐步撤回，每一步现金和成本都回到当时', () => {
  const book = desk(); const states = []; const mark = () => { const { totals } = book.view(); states.push([book.cash, totals.inTransitCny, totals.netCny, JSON.stringify(book.view().ipoRounds)]); };
  mark(); [ipo({ feeCny: '3' }), sell({}, 'ipo_a0'), sell({ shares: '100', price: '9' }, 'ipo_a0'), sell({ shares: '150' }, 'ipo_a0', 'ips_a1'), ipo({ price: '10.5', date: '2026-08-13' }, 'ipo_a0'), { kind: 'remove', family: 'ipoRounds', id: 'ipo_a0', leg: 'ips_a2' }, { kind: 'remove', family: 'ipoRounds', id: 'ipo_a0' }]
    .forEach((intent, index) => { book.ok(intent, `a${index}`); mark(); });
  assert.deepEqual(states.at(-1), states[0], '整轮删掉就像没记过'); assert.deepEqual(book.now.recordTombstones.ipoRoundIds, ['ipo_a0']);
  const done = book.now.revisions.map((item) => item.id);
  assert.equal(book.run({ kind: 'undo', id: done[2] }).problem.code, 'later-change');
  [...done].reverse().forEach((id, index) => { book.undo(id); mark(); assert.deepEqual(states.at(-1), states[done.length - 1 - index], `撤回第 ${done.length - index} 步`); });
  const undone = book.now.revisions.slice(done.length).map((item) => item.id).reverse();
  undone.forEach((id, index) => { book.undo(id); mark(); assert.deepEqual(states.at(-1), states[index + 1], `恢复第 ${index + 1} 步`); });
});
test('更早的版本把打新记成带标记的买卖：第一次改动时转成一轮，不重复也不丢，撤销后仍是一轮', () => {
  const book = desk('normal', (raw) => { raw.trades.push({ id: 'old_b', date: '2026-08-03', symbol: '301999.SZ', side: 'buy', shares: 500, price: 8, currency: 'CNY', fxRate: 1, isIpo: true, note: '老新股', cashTrackedCny: null, createdAt: '2026-08-03T02:00:00Z' }, { id: 'old_s', date: '2026-08-10', symbol: '301999.SZ', side: 'sell', shares: 200, price: 9, currency: 'CNY', fxRate: 1, isIpo: true, note: '', cashTrackedCny: null, createdAt: '2026-08-10T02:00:00Z' }); return raw; });
  const [before, net] = [book.view(), book.view().totals.netCny]; const seen = before.ipoRounds.length;
  book.ok(sell({ shares: '300', price: '9', feeCny: '' }, 'ipo_old_b'), 'z'); const now = book.view();
  assert.deepEqual([now.ipoRounds.length, now.trades.length, book.now.trades.some((item) => item.isIpo)], [seen, before.trades.length, false]); near(now.totals.netCny, net + 300); assert.equal(now.totals.cashCny, before.totals.cashCny + 2700);
  assert.deepEqual(book.now.recordTombstones.tradeIds.filter((id) => id.startsWith('old_')), ['old_b', 'old_s']);
  book.undo(book.last()); assert.deepEqual([book.view().totals.cashCny, book.view().ipoRounds.length, book.round('ipo_old_b').remainingShares], [before.totals.cashCny, seen, 300]);
});

/* ── 校准 ── */
test('校准只改余额：不进出入金，算出差额；改、删、撤销校准以前的任何一笔都不再动现金', () => {
  const book = desk(); const flows = book.now.cashFlows.length; const inflow = book.view().years[0].netInflowCny; book.ok(sell(), 's');
  const { effect } = book.ok(calibrate('20,000.50')); assert.deepEqual([effect.cash.after, book.cash, book.now.currentCashAsOfDate, effect.basis.first], [20000.5, 20000.5, DAY, false]);
  assert.deepEqual([book.now.cashFlows.length, book.view().years[0].netInflowCny], [flows, inflow]); assert.ok(effect.basis.included > 10);
  const still = (intent, say) => { const { effect: own } = book.ok(intent); assert.equal(book.cash, 20000.5, say); assert.equal(own.cash.delta, 0); };
  still(sell({ price: '14' }, 'ipo_1', 'ips_s'), '改卖出价'); still(sell({ price: '14', date: '2026-08-15' }, 'ipo_1', 'ips_s'), '改卖出日'); still(ipo({ date: '2026-08-12', price: '11' }, 'ipo_1'), '改缴款价'); still(ipo({ date: '2026-08-05', price: '11' }, 'ipo_1'), '改缴款日');
  book.now.trades.slice().forEach((item) => { const { ok } = book.run({ kind: 'trade', id: item.id, values: { ...item, price: Number(item.price) + 0.5 } }); if (ok) assert.equal(book.cash, 20000.5, item.id); });
  book.now.cashFlows.slice().forEach((item) => still({ kind: 'remove', family: 'cashFlows', id: item.id }, item.id));
  still({ kind: 'remove', family: 'ipoRounds', id: 'ipo_1', leg: 'ips_s' }, '删卖出'); still({ kind: 'remove', family: 'ipoRounds', id: 'ipo_1' }, '删整轮');
  book.now.revisions.slice().reverse().filter((item) => item.action !== 'calibrate' && item.action !== 'add').forEach((item) => { book.undo(item); assert.equal(book.cash, 20000.5, `撤销 ${item.action}`); });
  book.ok(cash()); assert.equal(book.cash, 21000.5, '校准以后记的照常算');
});
test('打新买卖两侧跨过校准日改期：校准时已在账上的冻结，校准后才记的按新日期算', () => {
  const book = desk(); book.ok(calibrate(30000, { date: DAY })); book.ok(ipo({ date: DAY }), 'n'); assert.equal(book.cash, 25000);
  book.ok(ipo({ date: '2026-08-10' }, 'ipo_n')); assert.equal(book.cash, 30000, '其实早就缴了，余额里已经有'); book.ok(sell({}, 'ipo_n'), 'q'); assert.equal(book.cash, 32755);
  book.ok(sell({ date: '2026-08-15' }, 'ipo_n', 'ips_q')); assert.equal(book.cash, 30000); book.ok(sell({}, 'ipo_n', 'ips_q')); assert.equal(book.cash, 32755); book.ok(ipo({ date: DAY }, 'ipo_n')); assert.equal(book.cash, 27755);
  book.ok(ipo({ name: '示例新股', date: DAY }, 'ipo_1')); assert.equal(book.cash, 27755, '原来那轮冻结');
});
test('旧版校准漏了打新：标记还留着的，改价、删除都不再多冲一次', () => {
  const book = desk('normal', (raw) => { raw.currentCashCny = 8000; raw.currentCashAsOfDate = '2026-08-16'; Object.assign(raw.ipoRounds[0], { cashTrackedCny: -5000, sells: [{ id: 'x', date: '2026-08-15', shares: 100, price: 12, cashTrackedCny: 1200 }] }); return raw; });
  book.ok(ipo({ date: '2026-08-12', price: '11' }, 'ipo_1')); assert.equal(book.cash, 8000); book.ok(sell({ date: '2026-08-15', shares: '100', price: '13', feeCny: '' }, 'ipo_1', 'x')); assert.equal(book.cash, 8000);
  book.ok({ kind: 'remove', family: 'ipoRounds', id: 'ipo_1' }); assert.equal(book.cash, 8000); book.undo(book.last()); assert.equal(book.cash, 8000);
});
test('补填以前某天的余额：那天为止的都在内，之后已经记下的接着算；那天的漏记补上也不再扣', () => {
  const book = desk('normal', (raw) => { raw.currentCashAsOfDate = '2026-01-01'; return raw; }); book.ok(cash({ date: '2026-08-15', amountCny: '700' })); book.ok(cash({ date: '2026-08-17', amountCny: '300' })); book.ok(trade({ date: DAY })); const later = book.view().dividends.items.filter((item) => item.status === 'received' && item.payDate > '2026-08-15');
  const { effect } = book.ok(calibrate(10000, { date: '2026-08-15' })); assert.equal(later.length, 0); assert.equal(book.cash, 10000 + 300 - 2005); assert.deepEqual([effect.basis.later, effect.basis.laterCny], [2, -1705]);
  const missed = book.ok(cash({ date: '2026-08-15', amountCny: '88' }), 'm'); assert.equal(missed.effect.cash.delta, 0); assert.equal(missed.effect.absorbed, true);
  book.ok({ kind: 'cash', id: 'cf_m', values: { ...book.now.cashFlows.find((item) => item.id === 'cf_m'), date: '2026-08-16' } }); assert.equal(book.cash, 8295 + 88);
  book.ok({ kind: 'cash', id: 'cf_m', values: { ...book.now.cashFlows.find((item) => item.id === 'cf_m'), date: '2026-08-15' } }); assert.equal(book.cash, 8295); assert.equal(book.view().totals.cashCny, 8295);
});
test('没填过现金：校准就是开始记余额，撤销回到没填的样子，中间记的不丢', () => {
  const book = desk('missing-cost'); assert.equal(book.cash, null); const { today } = sample('missing-cost'); const { effect } = book.ok(calibrate(5000, { date: today })); assert.deepEqual([effect.cash.before, effect.cash.after, effect.basis.first], [null, 5000, true]);
  const turn = book.last(); book.ok(cash({ date: today })); assert.equal(book.cash, 6000); book.undo(turn); assert.equal(book.cash, null); assert.equal(book.view().totals.cashCny, null); assert.equal(book.now.cashFlows.length, desk('missing-cost').now.cashFlows.length + 1);
  book.undo(book.last()); assert.equal(book.cash, 6000);
});
test('校准填的数：空着、填错会说明，负数和 0 都可以；余额没变也能存，等于确认一次', () => {
  const book = desk(); assert.equal(book.run(calibrate('')).problem.code, 'blank'); assert.equal(book.run(calibrate('12,50')).problem.code, 'separator'); assert.equal(book.run(calibrate(1, { date: '2026-08-19' })).problem.code, 'future');
  assert.equal(book.ok(calibrate('-1,200.5')).effect.cash.after, -1200.5); assert.equal(book.ok(calibrate(0)).effect.cash.after, 0); assert.equal(book.ok(calibrate(0)).effect.cash.delta, 0);
});

/* 两条路径必须走到同一个数：校准又撤销，等于没校准过；撤销又恢复，等于一直校准着。
   随机穿插新增、更正、改期、删除和撤销，逐条比较每一笔占了多少现金 */
const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const marksOf = (book) => { const { now } = book; const cut = now.currentCashAsOfDate; const list = []; const add = (name, item, date, impact) => list.push([name, item.cashTrackedCny ?? (date >= cut ? impact : 0)]);
  now.cashFlows.forEach((item) => add(item.id, item, item.date, item.type === 'withdrawal' ? -Math.abs(item.amountCny) : Math.abs(item.amountCny)));
  now.trades.forEach((item) => { if (item.cashTrackedCny != null) list.push([item.id, item.cashTrackedCny]); });
  now.dividendLedger.filter((item) => item.confirmed === true).forEach((item) => add(item.sourceId, item, item.receivedDate || item.payDate || item.exDate, item.netCny));
  (now.loanFlows || []).forEach((item) => add(item.id, item, item.date, item.amountCny));
  now.ipoRounds.forEach((item) => { add(item.id, item, item.buyDate, -(item.shares * item.costPerShare + (item.feeCny || 0))); item.sells.forEach((one) => add(one.id, one, one.date, one.shares * one.price - (one.feeCny || 0))); });
  return Object.fromEntries(list.map(([name, value]) => [name, Math.round(value * 100) / 100]).sort()); };
function script(random, count, tag) {
  const pick = (list) => list[Math.floor(random() * list.length)]; const date = () => pick(['2026-08-05', '2026-08-13', '2026-08-14', '2026-08-15', '2026-08-16', '2026-08-17', DAY]);
  return Array.from({ length: count }, (_, index) => { const [kind, first, day, size] = [random(), random(), date(), 1 + Math.floor(random() * 40)]; const op = `${tag}${index}`;
    return (book) => {
      const { now } = book; const from = (list) => list[Math.floor(first * list.length)]; let intent;
      const flows = now.cashFlows; const rounds = now.ipoRounds; const mine = now.trades.filter((item) => item.id.startsWith('tr_') && item.symbol === '601988.SH');
      if (kind < 0.12) intent = cash({ date: day, amountCny: String(size * 10), type: first < 0.5 ? 'deposit' : 'withdrawal' });
      else if (kind < 0.22) intent = trade({ date: day, symbol: '601988.SH', shares: String(size), price: '5' });
      else if (kind < 0.25) intent = owe(size * 100, { date: day, cash: 'move' });
      else if (kind < 0.3) intent = ipo({ date: day, shares: String(size * 10), feeCny: '1' });
      else if (kind < 0.45 && rounds.length) { const round = from(rounds); intent = sell({ date: day, shares: String(size), price: '12', feeCny: '1' }, round.id); }
      else if (kind < 0.55 && flows.length) { const item = from(flows); intent = { kind: 'cash', id: item.id, values: { ...item, amountCny: size * 11, date: day } }; }
      else if (kind < 0.62 && mine.length) { const item = from(mine); intent = { kind: 'trade', id: item.id, values: { ...item, price: size, date: day } }; }
      else if (kind < 0.7 && rounds.length) { const item = from(rounds); intent = { kind: 'ipo', id: item.id, values: { name: item.name, date: day, shares: item.shares, price: 9 + size / 10, feeCny: item.feeCny ?? '', note: '' } }; }
      else if (kind < 0.76 && rounds.some((item) => item.sells.length)) { const item = from(rounds.filter((one) => one.sells.length)); const one = from(item.sells); intent = sell({ date: day, shares: one.shares, price: String(10 + size / 10), feeCny: one.feeCny ?? '' }, item.id, one.id); }
      else if (kind < 0.8 && flows.length) intent = { kind: 'remove', family: 'cashFlows', id: from(flows).id };
      else if (kind < 0.82 && now.dividendLedger.some((item) => item.confirmed !== true)) { const item = from(now.dividendLedger.filter((one) => one.confirmed !== true)); intent = { kind: 'receipt', id: item.sourceId, values: { date: day } }; }
      else if (kind < 0.84 && rounds.length) { const item = from(rounds); intent = { kind: 'remove', family: 'ipoRounds', id: item.id, ...(item.sells.length && size > 15 ? { leg: from(item.sells).id } : {}) }; }
      else if (kind < 0.88 && mine.length) intent = { kind: 'remove', family: 'trades', id: from(mine).id };
      else { const past = (now.revisions || []).filter((item) => !['calibrate'].includes(item.action) && item.recordId !== 'cash' && !item.id.startsWith('rv_X')); if (!past.length) return null; intent = { kind: 'undo', id: from(past.slice(-8)).id }; }
      const { ok } = book.run(intent, op); return ok;
    }; });
}
test('校准又撤销等于没校准过，撤销又恢复等于一直校准着：随机穿插各种改动，逐笔相同', () => {
  // 平时跑 10 组，要多跑时用 FUND_SEEDS=11-40 指定
  let done = 0; const [low, high] = (process.env.FUND_SEEDS || '1-10').split('-').map(Number);
  for (let seed = low; seed <= high; seed += 1) {
    const random = seeded(seed * 7919); const [first, second, third] = [script(random, 5, 'a'), script(random, 6, 'b'), script(random, 5, 'c')]; const day = seed % 3 ? DAY : '2026-08-15';
    const [plainly, back, kept, again] = [desk(), desk(), desk(), desk()];
    const play = (steps, books) => steps.forEach((step, index) => { const answers = books.map((book) => step(book)); done += answers[0] ? 1 : 0; assert.equal(new Set(answers.map(Boolean)).size, 1, `种子 ${seed} 第 ${index} 步：有的能做有的不能`); });
    play(first, [plainly, back]); play(first, [kept, again]);
    [back, kept, again].forEach((book) => book.ok(calibrate(50000 + seed, { date: day }), 'X1'));
    play(second, [plainly, back]); play(second, [kept, again]);
    back.undo('rv_X1'); assert.deepEqual([back.cash, marksOf(back)], [plainly.cash, marksOf(plainly)], `种子 ${seed} 撤销校准`);
    again.undo('rv_X1'); again.undo(again.last()); assert.deepEqual([again.cash, marksOf(again)], [kept.cash, marksOf(kept)], `种子 ${seed} 恢复校准`);
    // 换回来以后接着记、接着撤，仍然一样
    play(third, [plainly, back]); assert.deepEqual([back.cash, marksOf(back)], [plainly.cash, marksOf(plainly)], `种子 ${seed} 撤销以后接着记`);
    play(third, [kept, again]); assert.deepEqual([again.cash, marksOf(again)], [kept.cash, marksOf(kept)], `种子 ${seed} 恢复以后接着记`);
  }
  assert.ok(done > (high - low + 1) * 8, String(done));
});

test('校准过的区间由程序说明差了多少，不请人去找漏记；补上漏记的那笔，差额就没有了', () => {
  const book = desk(); const month = () => book.view().history.ranges[1]; const codes = () => month().reasons.map((item) => item.code).filter((code) => code.startsWith('cash')); assert.deepEqual(codes(), []);
  const { returnCny } = month(); const { cash } = book; book.ok(calibrate(cash - 500)); assert.deepEqual(month().reasons.filter((item) => item.code.startsWith('cash')).map(({ code, amountCny, date }) => [code, amountCny, date]), [['cash-calibrated', -500, DAY]]);
  assert.equal(month().confirmed, false); near(month().returnCny, returnCny); near(month().outsideCny, -500); /* G1 起校准的差额不算收益 */ const turn = book.last();
  book.ok(cash_(-500)); assert.deepEqual([book.cash, codes()], [cash - 500, []]); near(month().returnCny, returnCny); book.undo(book.last()); book.undo(turn); assert.deepEqual(codes(), []); near(month().returnCny, returnCny);
});

/* 答案都是手算的：校准以后，哪些钱已经在余额里，哪些还要接着算 */
test('校准以后撤销以前的改动：已经在余额里的不再退，哪怕校准的数恰好等于原来的底数', () => {
  const own = desk(); own.ok(calibrate(20000)); own.ok(cash({ amountCny: '1000' })); const added = own.last(); assert.equal(own.cash, 21000);
  own.ok(calibrate(20000)); own.undo(added); assert.equal(own.cash, 20000, '入金已含在新余额里'); own.ok(cash({ amountCny: '300' })); own.ok({ kind: 'remove', family: 'cashFlows', id: own.last().recordId }); const gone = own.last(); own.ok(calibrate(20000)); own.undo(gone); assert.equal(own.cash, 20000, '找回校准以前删掉的，余额照旧');
  const sold = desk(); sold.ok(sell(), 's'); sold.ok(calibrate(33000)); sold.ok({ kind: 'remove', family: 'ipoRounds', id: 'ipo_1', leg: 'ips_s' }); sold.undo(sold.last()); assert.equal(sold.cash, 33000, '删掉又撤回的卖出，钱早在余额里'); sold.ok({ kind: 'remove', family: 'ipoRounds', id: 'ipo_1' }); sold.undo(sold.last()); assert.equal(sold.cash, 33000, '整轮也一样');
});
test('校准期间删掉的，撤销校准后再找回来，钱照原来的放回去；其间又在旧版校准过，就不再放', () => {
  const start = () => { const book = desk(); book.ok(cash({ amountCny: '1000' })); const before = book.cash; const { recordId } = book.last(); book.ok(calibrate(9000)); const fixed = book.last(); book.ok({ kind: 'remove', family: 'cashFlows', id: recordId }); const gone = book.last(); assert.equal(book.cash, 9000); book.undo(fixed); assert.equal(book.cash, before - 1000); return { book, gone, before }; };
  const one = start(); one.book.undo(one.gone); assert.equal(one.book.cash, one.before);
  const two = start(); two.book.outside((raw) => ({ ...raw, currentCashCny: 7000, currentCashAsOfDate: DAY, ...Object.fromEntries(['trades', 'cashFlows', 'dividendLedger'].map((family) => [family, raw[family].map((item) => ({ ...item, cashTrackedCny: 0 }))])) })); two.book.undo(two.gone); assert.equal(two.book.cash, 7000);
});
test('补填以前某天的余额后，那天以后的记录先改金额再改日期，仍跟着日期走', () => {
  const book = desk(); book.ok(cash({ date: '2026-08-14', amountCny: '1000' })); const { recordId: id } = book.last(); const edit = (date, amountCny) => book.ok({ kind: 'cash', id, values: { date, type: 'deposit', amountCny, note: '' } });
  book.ok(calibrate(20000, { date: '2026-08-10' })); const base = book.cash; edit('2026-08-14', '1200'); assert.equal(book.cash, base + 200); edit('2026-08-05', '1200'); assert.equal(book.cash, base - 1000, '挪到那天以前，已含在余额里'); edit('2026-08-15', '1200'); assert.equal(book.cash, base + 200);
});
test('跨年的一轮，收益按卖出那年分别算', () => {
  const book = desk(); const year = (name) => book.view().years.find((row) => String(row.year) === name)?.ipoPnlCny ?? 0; const [was, now] = [year('2025'), year('2026')]; const all = () => book.view().ipoRounds.flatMap((item) => item.sells).filter((item) => item.date.startsWith('2026')).reduce((sum, item) => sum + item.realizedPnlCny, 0);
  book.ok(ipo({ date: '2025-12-20' }), 'old'); book.ok(sell({ date: '2025-12-30' }, 'ipo_old')); book.ok(sell({ date: '2026-08-01', price: '14', feeCny: '0' }, 'ipo_old')); near(year('2026') - now, 800); near(year('2025') - was, book.view().years.some((row) => String(row.year) === '2025') ? 755 : 0); near(all(), 800);
});

/* ── 首轮验收 F2-01、F2-04 ── */
const LATER = [['入金', () => cash(), 1000], ['出金', () => cash({ type: 'withdrawal' }), -1000], ['买入', () => trade(), -2005], ['卖出', () => trade({ side: 'sell' }), 1995], ['缴款', () => ipo({ date: DAY, feeCny: '7' }), -5007], ['打新卖出', () => sell(), 2755], ['借入', () => owe(11000, { cash: 'move' }), 1000], ['归还', () => owe(8500, { cash: 'move' }), -1500], ['股息', () => ({ kind: 'receipt', id: '600900.SH|2026-07-30|0.128|CNY', values: { date: DAY, amount: '320' } }), 320]];
const backfill = (book, date = '2026-08-16') => { const probe = book.run(calibrate(0, { date })); const later = book.cash; book.undo(book.last()); return { later, probe }; };
test('F2-01 撤掉以后补填以前某天的余额，再恢复：那天以后的照实际金额接回，反复撤销恢复都一样', () => {
  for (const [name, make, delta] of LATER) {
    const book = desk(); const { later } = backfill(book); book.ok(make()); const added = book.last(); book.undo(added); const gone = book.last(); book.ok(calibrate(10000, { date: '2026-08-16' })); near(book.cash, 10000 + later, name); const { netCny } = book.view().totals;
    book.undo(gone); near(book.cash, 10000 + later + delta, `${name} 恢复`); const back = book.last(); const direct = desk(); direct.ok(make()); direct.ok(calibrate(10000, { date: '2026-08-16' })); assert.deepEqual([book.view().totals.cashCny, book.view().totals.netCny], [direct.view().totals.cashCny, direct.view().totals.netCny], name);
    book.undo(back); near(book.cash, 10000 + later, `${name} 再撤销`); near(book.view().totals.netCny, netCny, name); book.undo(book.last()); near(book.cash, 10000 + later + delta, `${name} 再恢复`);
  }
});
test('F2-01 删掉、改期也一样只看那天是不是已经收盘；整轮打新，缴款和每笔卖出各看各的日期', () => {
  for (const [date, extra] of [['2026-08-15', 0], ['2026-08-16', 0], ['2026-08-17', 1000], [DAY, 1000]]) {
    const book = desk(); book.ok(cash({ date }), 'in'); book.ok({ kind: 'remove', family: 'cashFlows', id: 'cf_in' }); const gone = book.last(); book.ok(calibrate(10000, { date: '2026-08-16' })); book.undo(gone); assert.equal(book.cash, 10000 + extra, date);
    // 已经在账上的，从那天以前挪到以后，也照日期算；撤销退回去
    const own = desk(); own.ok(cash({ date }), 'in'); own.ok(calibrate(10000, { date: '2026-08-16' })); assert.equal(own.cash, 10000 + extra, date);
    for (const [to, more] of [[DAY, 1000], ['2026-08-10', 0], ['2026-08-17', 1000]]) { if (to === date) continue; own.ok({ kind: 'cash', id: 'cf_in', values: { date: to, type: 'deposit', amountCny: '1000', note: '' } }); assert.equal(own.cash, 10000 + more, `${date} → ${to}`); }
    own.undo(own.last()); assert.equal(own.cash, date === '2026-08-17' ? 11000 : 10000);
  }
  const book = desk(); book.ok(ipo({ date: '2026-08-13' }), 'n'); book.ok(sell({ date: '2026-08-15', shares: '100' }, 'ipo_n'), 'a'); book.ok(sell({ date: '2026-08-17', shares: '200' }, 'ipo_n'), 'b'); book.ok({ kind: 'remove', family: 'ipoRounds', id: 'ipo_n' }); const gone = book.last(); book.ok(calibrate(10000, { date: '2026-08-16' })); assert.equal(book.cash, 10000); book.undo(gone); assert.equal(book.cash, 12755, '只接回 8 月 17 日那笔卖出');
});
test('F2-01 今天校准的规则不变：已经在账上的都算在内；补填以后又在旧版直接改过余额的，也按旧版的来', () => {
  const book = desk(); book.ok(cash()); book.undo(book.last()); const gone = book.last(); book.ok(calibrate(10000)); book.undo(gone); assert.equal(book.cash, 10000);
  const old = desk(); old.ok(cash(), 'in'); old.ok(calibrate(10000, { date: '2026-08-16' })); assert.equal(old.cash, 11000); old.outside((raw) => ({ ...raw, currentCashCny: 7000, ...Object.fromEntries(['trades', 'cashFlows', 'dividendLedger'].map((family) => [family, raw[family].map((item) => ({ ...item, cashTrackedCny: 0 }))])) })); old.ok({ kind: 'cash', id: 'cf_in', values: { date: '2026-08-17', type: 'deposit', amountCny: '1000', note: '' } }); assert.equal(old.cash, 7000);
});
/* 不经过现金规则的算法：余额就是填的数，加上那天以后每一笔的金额 */
const afterDay = (now, day) => { const fees = (item) => Number(item.feeCny) || 0; const list = [...now.cashFlows.map((item) => [item.date, item.type === 'withdrawal' ? -Math.abs(item.amountCny) : Math.abs(item.amountCny)]), ...now.trades.filter((item) => item.date >= now.positionOpeningDate).map((item) => [item.date, (item.side === 'sell' ? 1 : -1) * item.shares * item.price * (Number(item.fxRate) || 1) - fees(item)]), ...now.dividendLedger.filter((item) => item.confirmed === true).map((item) => [item.receivedDate || item.payDate || item.exDate, item.netCny]), ...(now.loanFlows || []).map((item) => [item.date, item.amountCny]), ...now.ipoRounds.flatMap((item) => [[item.buyDate, -(item.shares * item.costPerShare + fees(item))], ...item.sells.map((one) => [one.date, one.shares * one.price - fees(one)])])]; return list.reduce((sum, [date, value]) => sum + (date > day ? value : 0), 0); };
test('F2-01 补填余额前后随便怎么记、改、删、撤，现金始终等于填的数加上那天以后每一笔', () => {
  let done = 0; const [low, high] = (process.env.FUND_SEEDS || '1-10').split('-').map(Number);
  for (let seed = low; seed <= high; seed += 1) {
    const random = seeded(seed * 104729); const book = desk(); const day = ['2026-08-14', '2026-08-15', '2026-08-16'][seed % 3]; script(random, 8, 'a').forEach((step) => step(book)); book.ok(calibrate(50000, { date: day }), 'X1');
    script(random, 12, 'b').forEach((step, index) => { if (step(book)) done += 1; near(book.cash, 50000 + afterDay(book.now, day), `种子 ${seed} 第 ${index} 步`); });
  }
  assert.ok(done > (high - low + 1) * 5, String(done));
});
test('F2-01 补填余额以后今天又校准过，中间随便改，撤掉今天的校准，仍等于补填的数加上那天以后每一笔', () => {
  let done = 0; const [low, high] = (process.env.FUND_SEEDS || '1-10').split('-').map(Number);
  for (let seed = low; seed <= high; seed += 1) {
    const random = seeded(seed * 15485863); const book = desk(); const day = ['2026-08-14', '2026-08-15', '2026-08-16'][seed % 3]; script(random, 6, 'a').forEach((step) => step(book)); book.ok(calibrate(50000, { date: day }), 'X1'); script(random, 5, 'b').forEach((step) => step(book));
    book.ok(calibrate(43210), 'X2'); script(random, 6, 'c').forEach((step) => step(book)); if (!book.undo(book.now.revisions.find((item) => item.id === 'rv_X2'))) continue;
    done += 1; near(book.cash, 50000 + afterDay(book.now, day), `种子 ${seed}`); script(random, 5, 'd').forEach((step, index) => { step(book); near(book.cash, 50000 + afterDay(book.now, day), `种子 ${seed} 之后第 ${index} 步`); });
  }
  assert.ok(done >= (high - low + 1) / 2, String(done));
});
test('F2-04 后来补记更早日期的卖出，先按日期结转，同一天才看记下的先后', () => {
  const book = desk(); book.ok(ipo({ date: '2026-08-13', shares: '300', feeCny: '1' }), 'n'); for (const [op, date] of [['p', DAY], ['q', '2026-08-15'], ['r', DAY]]) book.ok(sell({ date, shares: '100', price: '12' }, 'ipo_n'), op);
  assert.deepEqual(book.view().ipoRounds.find((item) => item.id === 'ipo_n').sells.map((item) => [item.id, item.costCny]), [['ips_q', 1000.33], ['ips_p', 1000.34], ['ips_r', 1000.33]]);
});
test('F2-04 同一天分几批卖，按记下的先后结转：试算、存下、重开是同一个数，和编号无关', async () => {
  const item = sample('normal');
  for (const ids of [['a', 'b', 'c'], ['z', 'y', 'x'], ['m', 'z', 'a']]) {
    const backend = createMemoryBackend(); const make = async () => { const one = createLedger({ store: createLedgerStore({ backend, readLegacy: () => sampleRaw(item) }), env: () => envOf(item), pause: async () => {} }); await one.open(); return one; };
    let ledger = await make(); const start = ledger.snapshot.currentCashCny; await ledger.submit(ipo({ date: DAY, shares: '300', feeCny: '1' }), { op: 'r' }); const costs = [];
    for (const [index, price] of ['12', '13', '14'].entries()) { const intent = sell({ shares: '100', price, feeCny: '2' }, 'ipo_r'); const { effect } = ledger.preview(intent); const saved = await ledger.submit(intent, { op: ids[index], shown: effect }); assert.equal(saved.ok, true, `${ids} 第 ${index + 1} 笔 ${saved.reason}`); assert.deepEqual(saved.revision.effect.ipo, JSON.parse(JSON.stringify(effect.ipo))); costs.push(effect.ipo.sale.costCny); ledger = await make(); }
    assert.deepEqual(costs, [1000.33, 1000.34, 1000.33]); near(ledger.snapshot.currentCashCny, start + 893); const round = () => openLedger(ledger.text, { market: item.market, today: envOf(item).today, supported: LEDGER_VERSION }).view.ipoRounds.find((one) => one.id === 'ipo_r'); assert.deepEqual(round().sells.map((one) => [one.id, one.costCny]), ids.map((id, index) => [`ips_${id}`, costs[index]])); assert.equal(round().realizedPnlCny, 893);
    const gone = await ledger.remove('ipoRounds', 'ipo_r', undefined, `ips_${ids[1]}`); await ledger.undo(gone.revision.id); assert.deepEqual(round().sells.map((one) => one.costCny), costs, '删掉中间一笔再撤回，仍在原来的位置');
  }
});

test('F2-02 补填哪天的余额，只看那天为止该到的股息；按派付日记，差额正好对平', () => {
  const book = desk(); const { totals } = book.view(); assert.deepEqual(['2026-08-16', '2026-08-17', DAY].map((day) => waitingBy(book.view(), day).length), [0, 1, 1]); const [item] = waitingBy(book.view(), DAY);
  assert.deepEqual([arrivedBy(item, '2026-08-17', DAY), arrivedBy(item, '2026-08-16', DAY), arrivedBy(item, DAY, DAY), arrivedBy(item, '', DAY)], [{ date: '2026-08-17' }, {}, {}, {}]);
  const want = totals.cashCny + 320; const gap = () => plan(book.now, calibrate(want, { date: '2026-08-17' }), { ...envOf(sample('normal')) }).effect.cash.delta; assert.equal(gap(), 320); book.ok({ kind: 'receipt', id: item.sourceId, values: arrivedBy(item, '2026-08-17', DAY) }); assert.deepEqual([book.cash, gap()], [want, 0]);
});

/* ── 负债 ── */
test('负债修订单列：不动现金和净入金，净资产跟着变，留修订，可以撤销和恢复', () => {
  const book = desk(); const { totals, years: [year] } = book.view(); const { effect } = book.ok(owe('12,500.40', { note: '利息' })); const now = book.view();
  assert.deepEqual(effect.basis.liabilityCny, [totals.liabilityCny, 12500.4]); assert.deepEqual([now.totals.cashCny, now.years[0].netInflowCny], [totals.cashCny, year.netInflowCny]); near(now.totals.netCny, totals.netCny + totals.liabilityCny - 12500.4);
  const turn = book.last(); assert.deepEqual([turn.family, turn.recordId, turn.action, turn.after.note, turn.before.amountCny], ['account', 'liability', 'liability', '利息', totals.liabilityCny]);
  assert.equal(book.run(owe(12500.4)).problem.code, 'unchanged'); assert.equal(book.run(owe(-1)).problem.code, 'negative'); book.ok(owe(0)); assert.equal(book.run({ kind: 'undo', id: turn.id }).problem.code, 'later-change');
  book.undo(book.last()); book.undo(turn); assert.equal(book.now.liabilityCny, totals.liabilityCny); book.undo(book.last()); assert.equal(book.now.liabilityCny, 12500.4);
});

test('借入、归还：负债和现金一起变，净资产和收益不变，不算出入金；撤销和恢复两头都跟着', () => {
  const book = desk(); const { totals, history } = book.view(); const month = history.ranges[1]; const back = (amount, date = DAY) => book.ok(owe(amount, { cash: 'move', date }));
  const { effect } = back(8500); assert.deepEqual([effect.cash.delta, book.cash], [-1500, totals.cashCny - 1500]); near(book.view().totals.netCny, totals.netCny); const now = book.view().history.ranges[1];
  assert.deepEqual([now.returnCny, now.reasons.map((item) => item.code), now.netInflowCny], [month.returnCny, month.reasons.map((item) => item.code), month.netInflowCny]); const turn = book.last();
  book.undo(turn); assert.deepEqual([book.cash, book.now.liabilityCny, book.now.loanFlows], [totals.cashCny, 10000, []]); book.undo(book.last()); assert.deepEqual([book.cash, book.now.liabilityCny], [totals.cashCny - 1500, 8500]);
  book.ok(calibrate(9000)); const fixed = book.last(); const top = book.now.revisions.findLast((item) => item.recordId === 'liability'); book.undo(top); assert.deepEqual([book.cash, book.now.liabilityCny], [9000, 10000], '校准以后撤销还款，现金不再退'); book.undo(book.last()); assert.equal(book.cash, 9000);
  book.undo(fixed); assert.equal(book.cash, totals.cashCny - 1500); book.ok(calibrate(9000)); assert.equal(back(20000, '2026-08-10').effect.absorbed, true); assert.equal(book.cash, 9000);
});

test('负债在旧版里又改过，V3 里更早的修订就不能再撤，免得盖掉新的', () => {
  const book = desk(); book.ok(owe(8500)); const turn = book.last(); book.outside((raw) => ({ ...raw, liabilityCny: 6000 })); const answer = book.run({ kind: 'undo', id: turn.id }); assert.equal(answer.ok, false); assert.equal(answer.problem.code, 'later-change'); assert.equal(book.now.liabilityCny, 6000);
});

/* ── 存进去 ── */
test('连点、换个标签页再提交、重复删除同一笔卖出，都只算一次', async () => {
  const item = sample('normal'); const inner = createMemoryBackend(); const make = () => createLedger({ store: createLedgerStore({ backend: inner, readLegacy: () => sampleRaw(item) }), env: () => envOf(item), pause: async () => {} });
  const [ledger, other] = [make(), make()]; await ledger.open(); await other.open(); const cashOf = () => ledger.snapshot.currentCashCny; const start = cashOf();
  const answers = await Promise.all([...Array.from({ length: 5 }, () => ledger.submit(sell(), { op: 'one' })), other.submit(sell(), { op: 'one' })]); assert.ok(answers.every((one) => one.ok)); await ledger.reload(); assert.equal(cashOf(), start + 2755); assert.equal(ledger.snapshot.ipoRounds[0].sells.length, 1);
  assert.equal((await ledger.submit(sell({ shares: '100' }), { op: 'one' })).differs, true); assert.equal((await ledger.submit(sell(), { op: 'one' })).differs, undefined);
  const stale = seenOf(ledger.find('ipoRounds', 'ipo_1')); await Promise.all([ledger.remove('ipoRounds', 'ipo_1', stale, 'ips_one'), ledger.remove('ipoRounds', 'ipo_1', stale, 'ips_one')]); assert.equal(cashOf(), start);
  assert.equal((await ledger.remove('ipoRounds', 'ipo_1', 'x', 'ips_one')).ok, true, '已经删掉的再删，还是删掉了'); await ledger.submit(calibrate(1), { op: 'k' }); await ledger.submit(calibrate(1), { op: 'k' }); assert.equal(ledger.revisions().filter((one) => one.action === 'calibrate').length, 1);
  assert.equal((await ledger.submit(sell(), { op: 'zz' })).ok, true); assert.deepEqual((await ledger.submit({ ...sell({ price: '14' }, 'ipo_1', 'ips_zz'), seen: stale }, { op: 'y' })).problem.code, 'changed-elsewhere');
});

test('先看试算再保存：看到的就是存下的，不会误说账本在别处改过', async () => {
  const item = sample('normal'); const ledger = createLedger({ store: createLedgerStore({ backend: createMemoryBackend(), readLegacy: () => sampleRaw(item) }), env: () => envOf(item), pause: async () => {} }); await ledger.open();
  const go = async (intent, op) => { const seen = ledger.preview(intent); assert.equal(seen.ok, true, op); const answer = await ledger.submit(intent, { op, shown: seen.effect }); assert.equal(answer.ok, true, `${op} ${answer.reason}`); assert.deepEqual(answer.revision.effect, JSON.parse(JSON.stringify(seen.effect)), op); };
  await go(ipo(), 'buy'); await go(sell(), 'sell'); await go({ ...sell({ price: '14' }, 'ipo_1', 'ips_sell'), seen: seenOf(ledger.find('ipoRounds', 'ipo_1')) }, 'fix');
  await go(calibrate(28000, { date: '2026-08-13' }), 'even'); await go(owe(8500, { cash: 'move' }), 'pay'); await go(owe(9000), 'debt'); assert.equal(ledger.revisions().length, 6);
});
