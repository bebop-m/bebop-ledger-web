/* F3 首轮验收 F3-01 至 F3-04 的回归。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { buildActivity, monthOf } = await import('../../src/selectors/activity.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { payoutId } = await import('../../src/commands/receipt.js');
const { sourceOf } = await import('../../src/pages/records.js');
const { accountNote } = await import('../../src/pages/fund.js');
const { settlePortfolio } = await import('../../scripts/settle_private_portfolio.mjs');

const DAY = '2026-08-18'; const START = 30420.6; const YANGTZE = '600900.SH'; const PAYOUT = `${YANGTZE}|2026-07-30|0.128|CNY`;
const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);

async function desk() {
  const item = SAMPLES.find((one) => one.id === 'normal'); const raw = sampleRaw(item); const backend = createMemoryBackend(); const at = { day: item.today, hour: 0 };
  const env = () => { const today = new Date(`${at.day}T04:00:00`); return { market: item.market, today, now: today.getTime() + (at.hour += 1) }; };
  const make = async () => { const ledger = createLedger({ store: createLedgerStore({ backend, readLegacy: () => raw }), env, pause: async () => {} }); assert.equal((await ledger.open()).status, 'ok'); return ledger; };
  const ledger = await make(); const view = (text = ledger.text) => openLedger(text, { market: item.market, today: new Date(`${at.day}T04:00:00`), supported: LEDGER_VERSION }).view;
  // 试算是多少，存下就是多少
  const ok = async (intent) => { const tried = ledger.preview(intent); assert.ok(tried.ok, `${JSON.stringify(intent)} → ${JSON.stringify(tried.problem)}`); const answer = await ledger.submit(intent, { op: newOperation(), shown: tried.effect }); assert.ok(answer.ok, JSON.stringify(answer)); near(ledger.snapshot.currentCashCny, tried.effect.cash.after); return answer.revision; };
  const undo = async (id) => { const answer = await ledger.undo(id); assert.ok(answer.ok, JSON.stringify(answer)); return answer.revision; };
  return { item, at, ledger, make, view, ok, undo, keys: (text) => buildActivity(view(text)).map((one) => one.key), money: (text) => { const { totals } = view(text); return [totals.cashCny, totals.liabilityCny, totals.netCny]; } };
}
const cash = (values = {}, id) => ({ kind: 'cash', ...(id ? { id } : {}), values: { date: DAY, type: 'deposit', amountCny: '1000', note: '', ...values } });
const owe = (amountCny, way = 'move', id = '', date = DAY) => ({ kind: 'liability', ...(id ? { id } : {}), values: { date, amountCny: String(amountCny), note: '', cash: way } });
const calibrate = (amountCny, date = DAY) => ({ kind: 'calibrate', values: { date, amountCny: String(amountCny), note: '' } });
const trade = () => ({ kind: 'trade', values: { date: DAY, symbol: YANGTZE, side: 'buy', shares: '100', price: '20', fxRate: '', feeCny: '5', bucket: 'core', note: '' } });
const sell = (price) => ({ kind: 'ipoSell', round: 'ipo_1', values: { date: DAY, shares: '100', price, feeCny: '' } });

test('F3-01 每一类：删掉、撤销、再删，反复三轮都只删一次。连点、另一个标签页一起删也只算一次，重开和结算后不回来', async () => {
  const cases = {
    归还: async ({ ok }) => ['account', (await ok(owe(8500))).id], 只改负债: async ({ ok }) => ['account', (await ok(owe(8800, 'keep'))).id],
    更正过的借入: async ({ ok }) => { const { id } = await ok(owe(11800)); await ok(owe(12000, 'move', id)); return ['account', id]; }, 改成归还的: async ({ ok }) => { const { id } = await ok(owe(8500, 'keep')); await ok(owe(8500, 'move', id)); return ['account', id]; },
    买卖: async ({ ok }) => ['trades', (await ok(trade())).recordId], 出入金: async ({ ok }) => ['cashFlows', (await ok(cash())).recordId], 旧的入金: async () => ['cashFlows', 'cf_aug_in'], 股息: async ({ ok }) => { await ok({ kind: 'receipt', id: payoutId(PAYOUT), values: {} }); return ['dividendLedger', payoutId(PAYOUT)]; },
    打新一笔卖出: async ({ ok }) => { await ok(sell('13')); const { leg } = await ok(sell('14')); return ['ipoRounds', 'ipo_1', leg]; }, 打新整轮: async ({ ok }) => { await ok(sell('13')); return ['ipoRounds', 'ipo_1']; }
  };
  await Promise.all(Object.entries(cases).map(async ([name, prepare]) => {
    const book = await desk(); const [family, id, leg = ''] = await prepare(book); const [had, money] = [book.keys(), book.money()]; let left; let after;
    for (let turn = 1; turn <= 3; turn += 1) {
      const other = await book.make(); const seen = book.ledger.seen(family, id); const count = book.ledger.revisions().length;
      const answers = [...await Promise.all([book.ledger.remove(family, id, seen, leg), book.ledger.remove(family, id, seen, leg)]), await other.remove(family, id, seen, leg)];
      assert.ok(answers.every((answer) => answer.ok), `${name} 第 ${turn} 轮 ${JSON.stringify(answers.map(({ reason, problem }) => reason || problem))}`); assert.equal(new Set(answers.map((answer) => answer.revision.id)).size, 1, `${name} 第 ${turn} 轮`);
      await book.ledger.reload(); assert.equal(book.ledger.revisions().length, count + 1, `${name} 第 ${turn} 轮只多一条修订`);
      left ??= book.keys(); after ??= book.money(); assert.ok(left.length < had.length, name); assert.deepEqual([book.keys(), book.money()], [left, after], `${name} 第 ${turn} 轮`);
      const fresh = await book.make(); assert.deepEqual(book.keys(fresh.text), left, `${name} 重开`);
      let settled = structuredClone(book.ledger.snapshot); for (const day of [DAY, '2026-08-19', '2026-08-20']) settled = settlePortfolio(structuredClone(settled), book.item.market, day).portfolio;
      const real = (list) => list.filter((key) => !/^debt\|/.test(key)).sort(); assert.deepEqual(real(book.keys(JSON.stringify(settled))), real(left), `${name} 结算`); assert.equal(settled.currentCashCny, book.ledger.snapshot.currentCashCny); assert.equal(settled.liabilityCny, book.ledger.snapshot.liabilityCny);
      if (turn < 3) { await book.undo(answers[0].revision.id); assert.deepEqual([book.keys().sort(), book.money()], [[...had].sort(), money], `${name} 第 ${turn} 轮撤销`); }
    }
  }));
});

test('F3-01 另一个标签页还停在删除之前那一版，别处删了又撤销：换成最新的再删，不误报已经删过', async () => {
  for (const [family, prepare] of [['account', async (book) => (await book.ok(owe(8500))).id], ['cashFlows', async (book) => (await book.ok(cash())).recordId]]) {
    const book = await desk(); const id = await prepare(book); const other = await book.make(); const old = other.seen(family, id); const gone = await book.ledger.remove(family, id); await book.undo(gone.revision.id); const money = book.money();
    const stale = await other.remove(family, id, old); assert.equal(stale.ok, false); assert.equal(stale.problem.code, 'changed-elsewhere'); assert.deepEqual(book.money(other.text), money, '没见过的内容不删');
    assert.equal(book.ledger.revisions().filter((item) => item.action === 'remove').length, 1, '旧的一版没有多删');
    const again = await other.remove(family, id); assert.ok(again.ok && !again.repeated); near(other.snapshot.currentCashCny, START); assert.equal(other.snapshot.liabilityCny, 10000);
  }
});

test('F3-02 删掉的那次卖出没有“查看这笔记录”，撤销后准确回到它；缴款和别的卖出不受影响', async () => {
  const book = await desk(); const one = await book.ok(sell('13')); const two = await book.ok(sell('14')); const at = (item) => sourceOf(item, book.view(), payoutId); const to = (leg) => `sheet:ipoLeg:ipo_1|${leg}`;
  const paid = await book.ok({ kind: 'ipo', id: 'ipo_1', values: { name: '示例新股', date: '2026-08-12', shares: '500', price: '10', feeCny: '', note: '改备注' } });
  assert.deepEqual([one, two, paid].map(at), [to(one.leg), to(two.leg), to('')]);
  for (let turn = 0; turn < 2; turn += 1) { const gone = (await book.ledger.remove('ipoRounds', 'ipo_1', undefined, two.leg)).revision; assert.deepEqual([one, two, gone, paid].map(at), [to(one.leg), '', '', to('')]); const back = await book.undo(gone.id); assert.deepEqual([one, two, gone, back, paid].map(at), [to(one.leg), to(two.leg), to(two.leg), to(two.leg), to('')]); }
  await book.ledger.remove('ipoRounds', 'ipo_1'); assert.deepEqual([one, two, paid].map(at), ['', '', '']);
});

test('F3-03 校准前只改负债，校准后改成借还款：余额不变，和先记归还再校准完全一样。来回切换、撤销都一样', async () => {
  for (const [amount, net] of [[8500, 359500], [12000, 356000]]) {
    const [book, right] = [await desk(), await desk()]; const { id } = await book.ok(owe(amount, 'keep')); const fix = await book.ok(calibrate(20000)); await right.ok(owe(amount)); const same = await right.ok(calibrate(20000)); const inflow = monthOf(book.view()).netInflowCny;
    const moved = await book.ok(owe(amount, 'move', id)); assert.deepEqual(book.money(), [20000, amount, net]); assert.deepEqual(book.money(), right.money()); assert.equal(book.view().adjustments.debts[0].cashCny, amount - 10000); assert.equal(monthOf(book.view()).netInflowCny, inflow);
    await book.ok(owe(amount, 'keep', id)); assert.deepEqual(book.money(), [20000, amount, net]); await book.ok(owe(amount, 'move', id)); assert.deepEqual(book.money(), [20000, amount, net]);
    for (let left = book.ledger.revisions().findLast((item) => book.ledger.canUndo(item.id) && item.origin && !item.undoes); left; left = book.ledger.revisions().findLast((item) => book.ledger.canUndo(item.id) && item.origin && !item.undoes)) { await book.undo(left.id); assert.deepEqual(book.money(), [20000, amount, net], '撤销更正'); }
    assert.equal(book.view().adjustments.debts[0].cashCny, null); await book.undo(book.ledger.revisions().findLast((item) => item.undoes === moved.id).id); assert.deepEqual(book.money(), [20000, amount, net], '恢复更正');
    // 撤销校准：等于没校准过，归还照常扣一次
    await book.undo(fix.id); await right.undo(same.id); near(book.ledger.snapshot.currentCashCny, START + amount - 10000); assert.deepEqual(book.money(), right.money());
  }
});

test('F3-03 对照：校准以后才记的照常动现金；补填以前收盘余额的只看日期', async () => {
  const book = await desk(); await book.ok(calibrate(20000)); const { id } = await book.ok(owe(8500, 'keep')); assert.equal(book.money()[0], 20000); await book.ok(owe(8500, 'move', id)); assert.equal(book.money()[0], 18500); await book.ok(owe(8500, 'keep', id)); assert.equal(book.money()[0], 20000); await book.ok(owe(8000, 'move', id)); assert.equal(book.money()[0], 18000);
  const past = await desk(); const early = await past.ok(owe(8500, 'keep', '', '2026-08-15')); await past.ok(calibrate(20000, '2026-08-16')); await past.ok(owe(8500, 'move', early.id, '2026-08-15')); assert.equal(past.money()[0], 20000, '那天为止的已经在内'); await past.ok(owe(8500, 'move', early.id, '2026-08-17')); assert.equal(past.money()[0], 18500, '那天以后的照算');
});

test('F3-03 告诉用户校准包含几笔时，不把没动现金的负债修订数进去', async () => {
  const [plain, book] = [await desk(), await desk()]; await book.ok(owe(8500, 'keep')); const read = (one, date) => { const { included, later } = one.ledger.preview(calibrate(20000, date)).effect.basis; return [included, later]; };
  for (const date of [DAY, '2026-08-05']) assert.deepEqual(read(book, date), read(plain, date));
});

test('F3-03 第二天才改成归还：收益区间不冒出“改过负债”，也不多出说不清的差额', async () => {
  const [book, right] = [await desk(), await desk()]; const { id } = await book.ok(owe(8500, 'keep')); await right.ok(owe(8500)); for (const one of [book, right]) one.at.day = '2026-08-19'; await book.ok(owe(8500, 'move', id));
  const codes = (one) => one.view().history.ranges.map((range) => range.reasons.map((item) => item.code)); assert.ok(!codes(book).flat().includes('liability-changed'), JSON.stringify(codes(book))); assert.deepEqual(book.money(), right.money());
  const [loan] = book.ledger.snapshot.loanFlows; assert.equal(loan.createdAt, book.ledger.revisions().find((item) => item.id === id).at, '记下的日子还是第一次那天'); const gone = (await book.ledger.remove('account', id)).revision; book.at.day = '2026-08-20'; await book.undo(gone.id); assert.equal(book.ledger.snapshot.loanFlows[0].updatedAt, book.ledger.revisions().at(-1).at, '恢复那天现金又动了一次'); assert.equal(book.ledger.snapshot.loanFlows[0].createdAt, loan.createdAt);
});

/* 独立的算法，不看程序记下的任何标记：现在的余额，等于最近一次校准填的数，加上那以后才算数的每一笔。
   今天校准的，看是不是校准以后才记下的；补填以前某天的，只看日期 */
test('F3-03 随机穿插：来回切换、更正、改期、删除、撤销、恢复，中间校准和撤销校准，每一步都和手算的余额一致', async () => {
  const [low, high] = (process.env.REVIEW_SEEDS || '1-8').split('-').map(Number); const done = {};
  for (let seed = low; seed <= high; seed += 1) {
    let mark = seed * 7919; const random = () => { mark = (mark * 1103515245 + 12345) % 2147483648; return mark / 2147483648; }; const from = (items) => items[Math.floor(random() * items.length)];
    const book = await desk(); const { ledger } = book; const born = new Map(); const asOf = ledger.snapshot.currentCashAsOfDate; const flowsOf = (view) => [...view.cashFlows.map((item) => ['cashFlows', item.id, item.date, item.signedCny]), ...view.trades.map((item) => ['trades', item.id, item.date, item.cashImpactCny]), ...view.ipoRounds.flatMap((round) => round.sells.map((item) => ['ipoRounds', item.id, item.date, item.netCny]))]; const old = new Set(flowsOf(book.view()).map(([, id]) => id)); const story = [];
    for (let step = 1; step <= 24; step += 1) {
      const view = book.view(); const { debts } = view.adjustments; const last = debts.at(-1); const own = flowsOf(view).filter(([, id]) => !old.has(id)); const roll = random(); const date = from(['2026-08-14', '2026-08-16', DAY, DAY]); const size = 7000 + Math.floor(random() * 60) * 100; const way = random() < 0.55 ? 'move' : 'keep'; let intent; let label;
      if (roll < 0.14) [label, intent] = ['记负债', owe(size, way, '', date)]; else if (roll < 0.4) [label, intent] = last ? ['更正负债', owe(random() < 0.5 ? last.toCny : size, last.cashCny === null ? 'move' : way, last.id, random() < 0.6 ? last.date : date)] : []; else if (roll < 0.46) [label, intent] = last ? ['删负债', { kind: 'remove', family: 'account', id: last.id }] : [];
      else if (roll < 0.52) [label, intent] = from([['出入金', cash({ date, amountCny: String(size / 10), type: way === 'move' ? 'deposit' : 'withdrawal' })], ['买卖', { ...trade(), values: { ...trade().values, date } }], ['打新卖出', { ...sell('12'), values: { ...sell('12').values, date, shares: '50' } }]]);
      else if (roll < 0.57) { const item = own.length && from(own); [label, intent] = item ? ['删一笔', { kind: 'remove', family: item[0], id: item[0] === 'ipoRounds' ? 'ipo_1' : item[1], ...(item[0] === 'ipoRounds' ? { leg: item[1] } : {}) }] : []; } else if (roll < 0.72) [label, intent] = ['校准', calibrate(size * 3, date)];
      else { const back = ledger.revisions().filter((item) => ledger.canUndo(item.id)); const item = back.length && from(back); [label, intent] = item ? [`撤销${item.recordId === 'cash' ? '校准' : ''}`, { kind: 'undo', id: item.id }] : []; }
      if (!intent) continue;
      const answer = await ledger.submit(intent, { op: newOperation() }); if (!answer.ok) { assert.equal(answer.reason, 'problem', JSON.stringify(answer)); continue; }
      const { revision } = answer; if (!revision.undoes && !revision.origin && revision.action !== 'remove') born.set(revision.family === 'account' ? revision.id : revision.leg || revision.recordId, step); done[label] = (done[label] || 0) + 1; story.push(`${step} ${label} ${JSON.stringify(intent.values || intent.id)}`);
      const now = book.view(); const ground = now.adjustments.calibrations.at(-1); const since = ground ? born.get(ground.id) : 0; const day = ground ? ground.date : asOf;
      const counted = (id, on) => (ground && ground.date < DAY ? on > day : born.get(id) > since && on >= day);
      const want = [...now.adjustments.debts.filter((item) => item.cashCny !== null).map((item) => [item.id, item.date, item.cashCny]), ...flowsOf(now).filter(([, id]) => !old.has(id)).map((item) => item.slice(1))].reduce((sum, [id, on, amount]) => sum + (counted(id, on) ? amount : 0), ground ? ground.amountCny : START);
      near(ledger.snapshot.currentCashCny, want, `种子 ${seed}\n${story.join('\n')}\n`); near(ledger.snapshot.liabilityCny, now.adjustments.debts.at(-1)?.toCny ?? 10000, `种子 ${seed} 负债`);
    }
  }
  assert.ok(Object.keys(done).length >= 7, JSON.stringify(done)); if (process.env.REVIEW_SEEDS) console.log(JSON.stringify(done));
});

test('同类：一笔入金删掉、校准、再恢复，撤销那次校准后回到更早那次校准的余额，不重复算它', async () => {
  const book = await desk(); const { recordId } = await book.ok(cash()); await book.ok(calibrate(20000)); const gone = (await book.ledger.remove('cashFlows', recordId)).revision; const fix = await book.ok(calibrate(21000)); await book.undo(gone.id); assert.equal(book.money()[0], 21000); await book.undo(fix.id); assert.equal(book.money()[0], 20000);
  await book.ok(cash({ amountCny: '1200' }, recordId)); assert.equal(book.money()[0], 20000, '之后更正也不动现金');
});

test('同类：股息和打新卖出也一样；第一次校准以后才记的，恢复后照常算', async () => {
  for (const [family, make] of [['dividendLedger', async (book) => { await book.ok({ kind: 'receipt', id: payoutId(PAYOUT), values: { date: DAY } }); return [payoutId(PAYOUT)]; }], ['ipoRounds', async (book) => ['ipo_1', (await book.ok(sell('13'))).leg]]]) for (const early of [true, false]) {
    const book = await desk(); let made; if (early) made = await make(book); await book.ok(calibrate(20000)); if (!early) made = await make(book); const money = book.money()[0]; assert.equal(money > 20000, !early); const [id, leg = ''] = made;
    const gone = (await book.ledger.remove(family, id, undefined, leg)).revision; assert.equal(book.money()[0], 20000); const fix = await book.ok(calibrate(21000)); await book.undo(gone.id); assert.equal(book.money()[0], 21000); await book.undo(fix.id); assert.equal(book.money()[0], money, `${family} ${early}`);
  }
});

test('F3-04 切换动不动现金时净资产会变，不说“不受影响”；正常借还照旧说明；校准时已在账上的说明原因', async () => {
  const note = (book, intent) => { const { effect } = book.ledger.preview(intent); return [Math.round(effect.basis.netCny[1] - effect.basis.netCny[0]), String(accountNote(effect, { view: book.view() })).replace(/<[^>]+>/g, '')]; }; const same = '负债和现金一起变，净资产不受影响。';
  const book = await desk(); assert.deepEqual(note(book, owe(8500)), [0, same]); assert.deepEqual(note(book, owe(8500, 'keep')), [1500, '不计入出入金，单独留在修订历史里。']);
  const { id } = await book.ok(owe(8500)); assert.deepEqual(note(book, owe(8500, 'keep', id)), [1500, '']); assert.deepEqual(note(book, owe(8000, 'move', id)), [0, same]); assert.deepEqual(note(book, owe(8000, 'keep', id)), [2000, '']); await book.ok(owe(8500, 'keep', id)); assert.deepEqual(note(book, owe(8500, 'move', id)), [-1500, '']);
  await book.ok(calibrate(20000)); assert.deepEqual(note(book, owe(8500, 'move', id)), [0, '校准现金时已经包含在余额里，改了现金也不变。']); await book.ok(owe(8500, 'move', id)); assert.deepEqual(note(book, owe(8500, 'keep', id)), [0, '']);
});
