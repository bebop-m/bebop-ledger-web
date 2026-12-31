/* F3：统一流水。每一行都找得到原记录，合计和现金对得上，删掉的不回来。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { newProblems } = await import('../../src/storage/ledger-check.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { KINDS, OTHER, buildActivity, choicesOf, filterActivity, monthOf, totalOf } = await import('../../src/selectors/activity.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { payoutId } = await import('../../src/commands/receipt.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { PAGES } = await import('../../src/pages/index.js');
const { nearby } = await import('../../src/pages/fund.js');
const { createFormat } = await import('../../src/ui/format.js');
const { settlePortfolio } = await import('../../scripts/settle_private_portfolio.mjs');

const DAY = '2026-08-18'; const YANGTZE = '600900.SH'; const PAYOUT = `${YANGTZE}|2026-07-30|0.128|CNY`;
const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);

async function desk(id = 'normal', change = (raw) => raw) {
  const item = SAMPLES.find((one) => one.id === id); const raw = JSON.stringify(change(JSON.parse(sampleRaw(item)))); const backend = createMemoryBackend(); const at = { day: item.today, hour: 0 };
  const env = () => { const today = new Date(`${at.day}T04:00:00`); return { market: item.market || null, today, now: today.getTime() + (at.hour += 1) }; };
  const make = () => createLedger({ store: createLedgerStore({ backend, readLegacy: () => raw }), env, pause: async () => {} });
  const ledger = make(); assert.equal((await ledger.open()).status, 'ok');
  const viewOf = (text = ledger.text) => openLedger(text, { market: item.market, today: new Date(`${at.day}T04:00:00`), supported: LEDGER_VERSION }).view;
  const list = (text) => buildActivity(viewOf(text));
  const ok = async (intent, op = newOperation()) => { const before = structuredClone(ledger.snapshot); const tried = ledger.preview(intent); assert.ok(tried.ok, `${JSON.stringify(intent)} → ${JSON.stringify(tried.problem)}`); const answer = await ledger.submit(intent, { op, shown: tried.effect }); assert.ok(answer.ok, JSON.stringify(answer)); assert.deepEqual(newProblems(before, ledger.snapshot), []); return answer.revision; };
  const context = (more = {}) => ({ view: viewOf(), f: createFormat(false), ui: {}, params: {}, ledger, nameOf: (symbol) => symbol, drafts: { get: () => null }, notice() {}, ...more });
  const open = (action, more) => { const [, name, ...rest] = action.split(':'); assert.ok(Object.hasOwn(SHEETS, name), action); return SHEETS[name](context({ params: { id: rest.join(':') }, ...more })); };
  const page = (more) => clean(PAGES.records(context(more)));
  return { item, at, ledger, make, view: viewOf, list, ok, open, page, context, undo: async (id) => { const answer = await ledger.undo(id); assert.ok(answer.ok, JSON.stringify(answer)); return answer.revision; }, get cash() { return ledger.snapshot.currentCashCny; }, get debt() { return ledger.snapshot.liabilityCny; } };
}
const cash = (values = {}, id) => ({ kind: 'cash', ...(id ? { id } : {}), values: { date: DAY, type: 'deposit', amountCny: '1000', note: '', ...values } });
const trade = (values = {}, id) => ({ kind: 'trade', ...(id ? { id } : {}), values: { date: DAY, symbol: YANGTZE, side: 'buy', shares: '100', price: '20', fxRate: '', feeCny: '5', bucket: 'core', note: '', ...values } });
const ipo = (values = {}) => ({ kind: 'ipo', values: { name: '星澜科技', date: '2026-08-14', shares: '500', price: '10', feeCny: '', note: '', ...values } });
const sell = (round, values = {}, id) => ({ kind: 'ipoSell', round, ...(id ? { id } : {}), values: { date: DAY, shares: '200', price: '13.80', feeCny: '5', ...values } });
const calibrate = (amountCny, values = {}) => ({ kind: 'calibrate', values: { date: DAY, amountCny: String(amountCny), note: '', ...values } });
const owe = (amountCny, values = {}, id) => ({ kind: 'liability', ...(id ? { id } : {}), values: { date: DAY, amountCny: String(amountCny), note: '', cash: 'move', ...values } });
/* 每一类都有的账本：买卖、出入金、股息、两轮打新共三笔卖出、归还、只改负债、校准 */
async function full() {
  const book = await desk(); const { ok } = book;
  const bought = await ok(trade()); const flow = await ok(cash({ type: 'withdrawal', amountCny: '300', note: '转回银行' })); const paid = await ok({ kind: 'receipt', id: payoutId(PAYOUT), values: {} });
  const round = await ok(ipo()); const one = await ok(sell(round.recordId)); const two = await ok(sell(round.recordId, { shares: '300', price: '14' })); const other = await ok(sell('ipo_1', { shares: '100', price: '12' }));
  const loan = await ok(owe(8500, { note: '还一部分' })); const debt = await ok(owe(8600, { cash: 'keep', note: '利息' })); const fix = await ok(calibrate(28000));
  return { ...book, get cash() { return book.cash; }, get debt() { return book.debt; }, made: { bought, flow, paid, round, one, two, other, loan, debt, fix } };
}

test('每个样本：流水一笔不多一笔不少，标识不重复，点开都是原来那一笔', async () => {
  let count = 0;
  for (const { id, raw } of SAMPLES.filter((item) => item.ledger !== undefined || item.raw === undefined)) {
    if (raw === null) continue;
    const book = await desk(id); const view = book.view(); const list = book.list();
    const want = view.trades.length + view.cashFlows.length + view.receipts.length + view.ipoRounds.reduce((sum, item) => sum + 1 + item.sells.length, 0) + view.adjustments.debts.length + view.adjustments.calibrations.length;
    assert.equal(list.length, want, id); assert.equal(new Set(list.map((item) => item.key)).size, want, id);
    assert.deepEqual(list.map((item) => item.date), list.map((item) => item.date).sort().reverse(), id);
    for (const item of list) { const { title, body, foot } = book.open(item.action); assert.doesNotMatch(clean(body), /没有找到/, `${id} ${item.key}`); assert.ok(title && String(foot).includes('更正'), `${id} ${item.key} 不能更正`); count += 1; }
  }
  assert.ok(count > 150, String(count));
});

test('每一类都能从流水回到原记录，标题、金额和更正入口都是它自己的', async () => {
  const book = await full(); const list = book.list(); const { made } = book; const of = (key) => list.find((item) => item.key === key);
  const round = made.round.recordId;
  const want = [
    [`trade|${made.bought.recordId}`, -2005, '买入', `edit:trade:${made.bought.recordId}`, /100 股/], [`flow|${made.flow.recordId}`, -300, '出金', `edit:cash:${made.flow.recordId}`, /转回银行/],
    [`receipt|${PAYOUT}`, 320, '股息已到账', `sheet:receipt:${PAYOUT}`, /320\.00/], [`ipo|${round}|`, -5000, '打新缴款', `form:open:ipo:edit:${round}"`, /500 股/],
    [`ipo|${round}|${made.one.leg}`, 2755, '打新卖出', `form:open:ipo:edit:${round}:${made.one.leg}`, /第 1 笔，共 2 笔.*200 股.*\+¥755\.00.*剩余 300 股/], [`ipo|${round}|${made.two.leg}`, 4195, '打新卖出', `form:open:ipo:edit:${round}:${made.two.leg}`, /第 2 笔，共 2 笔.*300 股.*\+¥1,195\.00.*卖完了/],
    [`ipo|ipo_1|${made.other.leg}`, 1195, '打新卖出', `form:open:ipo:edit:ipo_1:${made.other.leg}`, /剩余 400 股/],
    [`debt|${made.loan.id}`, -1500, '归还', '', /10,000\.00 → ¥8,500\.00.*净入金 不变.*还一部分.*后来又改过负债/], [`debt|${made.debt.id}`, 0, '负债修订', `form:open:cash:liability:${made.debt.id}`, /8,500\.00 → ¥8,600\.00 现金变化 不变/], [`cash|${made.fix.id}`, null, '现金校准', 'form:open:cash:calibrate', /28,000\.00.*撤销这次校准/]
  ];
  want.forEach(([key, amount, title, edit, body]) => { const row = of(key); assert.ok(row, key); if (amount !== null) near(row.amountCny, amount, key); const sheet = book.open(row.action); assert.equal(sheet.title, title, key); assert.ok(String(sheet.foot).includes(edit), `${key} ${sheet.foot}`); assert.match(clean(sheet.body), body, key); });
  const page = book.page({ ui: { kind: 4 } }); assert.match(page, /打新卖出 · 星澜科技 18 日 · 第 2 笔 · 300 股 × ¥14\.00 \+¥4,195 收益 \+¥1,195/); assert.match(page, /第 1 笔 · 200 股 × ¥13\.80 \+¥2,755 收益 \+¥755/); assert.match(page, /打新卖出 · 示例新股 18 日 · 100 股/); assert.match(page, /打新缴款 · 星澜科技 14 日 · 500 股 × ¥10\.00 · 已卖完 −¥5,000/);
});

test('净入金只算出入金：借还款、校准、改负债都不进来，也不在“出入金”里', async () => {
  const book = await desk(); const before = monthOf(book.view()); assert.deepEqual(before, { netInflowCny: 10000, dividendCny: 540 });
  await book.ok(owe(30000)); await book.ok(owe(25000)); await book.ok(owe(26000, { cash: 'keep' })); await book.ok(calibrate(99999)); await book.ok(ipo()); await book.ok(trade());
  assert.deepEqual(monthOf(book.view()), before); const own = filterActivity(book.list(), { kind: 2, month: '2026-08' }); assert.deepEqual(own.map((item) => item.type), ['in', 'out']); assert.equal(totalOf(own), 10000); assert.equal(book.view().years[0].netInflowCny, 40000);
  const rest = filterActivity(book.list(), { kind: OTHER }); assert.deepEqual(rest.map((item) => item.type).sort(), ['borrow', 'calibrate', 'debt', 'repay']); assert.equal(totalOf(rest), 15000, '借入 20,000、归还 5,000，校准和只改负债不算收支');
  const page = book.page({ ui: { kind: 0 } }); assert.match(page, /本月净入金 \+¥10,000/); assert.match(page, /借入 .*?不算净入金/); await book.ok(cash({ amountCny: '7' })); assert.equal(monthOf(book.view()).netInflowCny, 10007);
});

test('流水合计的变化正好等于现金的变化：随机记账、更正、删除、撤销，步步对得上', async () => {
  const [low, high] = (process.env.RECORD_SEEDS || '1-4').split('-').map(Number); let done = 0;
  for (let seed = low; seed <= high; seed += 1) {
    let mark = seed * 7919; const random = () => { mark = (mark * 1103515245 + 12345) % 2147483648; return mark / 2147483648; }; const from = (items) => items[Math.floor(random() * items.length)];
    const book = await desk(); const base = [book.cash, totalOf(book.list())];
    for (let step = 0; step < 18; step += 1) {
      const list = book.list(); const size = 1 + Math.floor(random() * 30); const roll = random(); const day = from(['2026-08-15', '2026-08-16', DAY]); const own = (kind) => list.filter((item) => item.kind === kind && item.date > '2026-08-12'); let intent;
      if (roll < 0.15) intent = cash({ date: day, amountCny: String(size * 10), type: random() < 0.5 ? 'deposit' : 'withdrawal' }); else if (roll < 0.25) intent = trade({ date: day, shares: String(size) }); else if (roll < 0.35) intent = ipo({ date: day, shares: String(size * 10), feeCny: '1' });
      else if (roll < 0.5) { const open = book.view().ipoRounds.filter((item) => item.isOpen); intent = open.length && sell(from(open).id, { shares: String(size) }); } else if (roll < 0.62) intent = owe(size * 100, { date: day, cash: random() < 0.7 ? 'move' : 'keep' });
      else if (roll < 0.74) { const last = book.view().adjustments.debts.find((item) => item.editable); intent = last && (random() < 0.6 ? owe(size * 77, { date: day, cash: random() < 0.7 ? 'move' : 'keep' }, last.id) : { kind: 'remove', family: 'account', id: last.id }); }
      else if (roll < 0.82) { const row = own(2)[0]; intent = row && cash({ amountCny: String(size * 9), date: day }, row.item.id); } else if (roll < 0.9) { const row = from([...own(1), ...own(2)]); intent = row && { kind: 'remove', family: row.kind === 1 ? 'trades' : 'cashFlows', id: row.item.id }; }
      else { const last = book.ledger.revisions().findLast((item) => book.ledger.canUndo(item.id)); intent = last && { kind: 'undo', id: last.id }; }
      if (!intent) continue; const answer = await book.ledger.submit(intent, { op: newOperation() }); if (!answer.ok) { assert.equal(answer.reason, 'problem'); continue; } done += 1;
      near(book.cash - base[0], totalOf(book.list()) - base[1], `种子 ${seed} 第 ${step} 步 ${JSON.stringify(intent)}`); assert.equal(new Set(book.list().map((item) => item.key)).size, book.list().length);
      const debts = book.view().adjustments.debts; near(book.debt, debts.at(-1)?.toCny ?? 10000, `种子 ${seed} 第 ${step} 步 负债`);
    }
  }
  assert.ok(done > (high - low + 1) * 9, String(done));
});

test('每一类删掉以后，重新打开、连着几天自动结算都不回来，也不多出别的；撤销只回来一笔', async () => {
  const kinds = { 买卖: ({ made }) => ['trades', made.bought.recordId, `trade|${made.bought.recordId}`], 出入金: ({ made }) => ['cashFlows', made.flow.recordId, `flow|${made.flow.recordId}`], 旧的入金: () => ['cashFlows', 'cf_aug_in', 'flow|cf_aug_in'], 股息: () => ['dividendLedger', payoutId(PAYOUT), `receipt|${PAYOUT}`],
    打新一笔卖出: ({ made }) => ['ipoRounds', made.round.recordId, `ipo|${made.round.recordId}|${made.one.leg}`, made.one.leg], 打新整轮: ({ made }) => ['ipoRounds', made.round.recordId, `ipo|${made.round.recordId}|`], 负债: ({ made }) => ['account', made.debt.id, `debt|${made.debt.id}`] };
  await Promise.all(Object.entries(kinds).map(async ([name, pick]) => {
    const book = await full(); const before = book.list().map((item) => item.key); const [family, id, key, leg] = pick(book); assert.ok(before.includes(key), `${name} ${key}`);
    const seen = book.ledger.seen(family, id); const [gone, again] = await Promise.all([book.ledger.remove(family, id, seen, leg), book.ledger.remove(family, id, seen, leg)]); assert.ok(gone.ok && again.ok, name); assert.equal(gone.revision.id, again.revision.id, `${name} 连点两下`);
    const left = before.filter((item) => item !== key && !(name === '打新整轮' && item.startsWith(key))); const now = () => book.list().map((item) => item.key); assert.deepEqual(now().sort(), [...left].sort(), name);
    const other = book.make(); await other.open(); assert.deepEqual(book.list(other.text).map((item) => item.key), now(), `${name} 重新打开`); const [money, inflow] = [book.cash, monthOf(book.view())];
    let settled = structuredClone(book.ledger.snapshot); for (const day of [DAY, '2026-08-19', '2026-08-20', '2026-09-30']) { settled = settlePortfolio(structuredClone(settled), book.item.market, day).portfolio; const cloud = book.list(JSON.stringify(settled)); assert.deepEqual(cloud.filter((item) => item.kind !== OTHER).map((item) => item.key).sort(), left.filter((item) => !/^(debt|cash)\|/.test(item)).sort(), `${name} 结算到 ${day}`); }
    assert.equal(settled.currentCashCny, money, name); if (family === 'dividendLedger') assert.ok(!settled.dividendLedger.some((item) => payoutId(item.sourceId) === id), '也不会变回待收');
    await book.undo(gone.revision.id); assert.deepEqual(now().sort(), [...before].sort(), `${name} 撤销`); if (name !== '旧的入金') assert.deepEqual(monthOf(book.view()).dividendCny, name === '股息' ? 860 : inflow.dividendCny);
  }));
});

test('重复打开、行情刷新、重复提交同一笔，流水都不会多出一行', async () => {
  const book = await full(); const before = book.list().map(({ key, date, amountCny }) => [key, date, amountCny]);
  for (let turn = 0; turn < 3; turn += 1) { const other = book.make(); await other.open(); assert.deepEqual(book.list(other.text).map(({ key, date, amountCny }) => [key, date, amountCny]), before); }
  for (const { family, recordId, op, ...item } of Object.values(book.made)) { const again = await book.ledger.submit({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: '5' } }, { op }); assert.ok(again.repeated, `${family} ${recordId} ${item.id}`); } assert.equal(book.list().length, before.length);
});

test('归还填错了：就地改金额、日期、备注，负债和现金一起跟着变；删掉就都退回去', async () => {
  const book = await desk(); const [start, net] = [book.cash, book.view().totals.netCny]; const made = await book.ok(owe(8500)); assert.deepEqual([book.debt, book.cash - start], [8500, -1500]);
  const fixed = await book.ok(owe(8000, { date: '2026-08-16', note: '少记了 500' }, made.id)); near(book.cash - start, -2000); assert.equal(book.debt, 8000); near(book.view().totals.netCny, net); assert.equal(fixed.action, 'edit');
  const [row] = filterActivity(book.list(), { kind: OTHER }); assert.deepEqual([row.key, row.date, row.amountCny, row.item.fromCny, row.item.toCny, row.item.note], [`debt|${made.id}`, '2026-08-16', -2000, 10000, 8000, '少记了 500']); assert.equal(book.ledger.snapshot.loanFlows.length, 1); assert.match(clean(book.open(row.action).body), /修订记录 1 次改动/);
  await book.ok(owe(12000, {}, made.id)); near(book.cash - start, 2000); assert.equal(filterActivity(book.list(), { kind: OTHER })[0].type, 'borrow', '改过以后变成借入');
  await book.ok(owe(12000, { cash: 'keep' }, made.id)); near(book.cash, start); assert.deepEqual(filterActivity(book.list(), { kind: OTHER }).map((item) => [item.type, item.plain]), [['debt', true]]);
  assert.equal(book.ledger.preview(owe(12000, { cash: 'keep' }, made.id)).problem.code, 'unchanged'); await book.ok({ kind: 'remove', family: 'account', id: made.id }); assert.deepEqual([book.debt, book.cash, filterActivity(book.list(), { kind: OTHER })], [10000, start, []]);
  // 一步步撤回来，每一步都是当时的样子
  const steps = [[12000, 0], [12000, 2000], [8000, -2000], [8500, -1500], [10000, 0]]; for (const [debt, moved] of steps) { const last = book.ledger.revisions().findLast((item) => !item.undoes && !book.ledger.isUndone(item)); await book.undo(last.id); assert.equal(book.debt, debt); near(book.cash - start, moved, String(debt)); }
  assert.deepEqual(filterActivity(book.list(), { kind: OTHER }), []);
});

test('只有最近一次负债能改。更早的不能，说明从哪一次改起；在旧版里又改过负债的也不能', async () => {
  const book = await desk(); const first = await book.ok(owe(8500)); const last = await book.ok(owe(8000)); const code = (intent) => book.ledger.preview(intent).problem?.code;
  assert.equal(code(owe(9000, {}, first.id)), 'later-change'); assert.equal(code({ kind: 'remove', family: 'account', id: first.id }), 'later-change'); assert.equal(code(owe(-1, {}, last.id)), 'negative'); assert.equal(code(owe(1, { date: '2026-08-19' }, last.id)), 'future'); assert.equal(code(owe(9000, {}, 'rv_nothing')), 'gone');
  const seen = book.ledger.seen('account', last.id); await book.ok(owe(7000, {}, last.id)); assert.equal(code({ ...owe(7500, {}, last.id), seen }), 'changed-elsewhere'); assert.match(clean(book.open(`sheet:debt:${first.id}`).body), /后来又改过负债/); assert.equal(String(book.open(`sheet:debt:${first.id}`).foot), '');
  await book.ok({ kind: 'remove', family: 'account', id: last.id }); assert.ok(String(book.open(`sheet:debt:${first.id}`).foot).includes('更正'), '后面那次删掉，前面的又能改'); const raw = JSON.parse(book.ledger.text); assert.ok(!book.view(JSON.stringify({ ...raw, liabilityCny: 123 })).adjustments.debts.some((item) => item.editable));
});

test('另一个标签页还停在旧的内容上，也来删同一次归还：只删一次，不报错', async () => {
  const book = await desk(); const made = await book.ok(owe(8500)); const other = book.make(); await other.open(); const old = other.seen('account', made.id); await book.ok(owe(8000, {}, made.id)); assert.ok((await book.ledger.remove('account', made.id)).ok); const { cash: left } = book;
  const again = await other.remove('account', made.id, old); assert.deepEqual([again.ok, again.repeated], [true, true]); await book.ledger.reload(); assert.deepEqual([book.cash, book.debt], [left, 10000]);
});

test('校准过现金以后更正归还：校准时已经在账上的不再动现金，校准以后才记的照常按日期算', async () => {
  const book = await desk(); const old = await book.ok(owe(8500)); await book.ok(calibrate(20000)); const tried = book.ledger.preview(owe(8000, {}, old.id)); assert.deepEqual([tried.effect.cash.delta, tried.effect.frozen], [0, true]); await book.ok(owe(8000, {}, old.id)); assert.deepEqual([book.cash, book.debt], [20000, 8000]);
  const fresh = await book.ok(owe(7000)); assert.equal(book.cash, 19000); await book.ok(owe(6500, {}, fresh.id)); assert.equal(book.cash, 18500); await book.ok(owe(6500, { date: '2026-08-10' }, fresh.id)); assert.equal(book.cash, 20000, '改到校准以前，余额里已经有了'); await book.ok(owe(6500, {}, fresh.id)); assert.equal(book.cash, 18500);
  await book.ok({ kind: 'remove', family: 'account', id: fresh.id }); assert.deepEqual([book.cash, book.debt], [20000, 8000]);
});

test('先记错再更正，和一开始就记对，结果完全一样：中间校准、撤销校准、补填旧余额都算上', async () => {
  for (const between of [[], [calibrate(20000)], [calibrate(20000), 'undo'], [calibrate(20000, { date: '2026-08-15' })], [cash(), calibrate(20000, { date: '2026-08-13' }), 'undo', trade()]]) for (const early of [true, false]) {
    const run = async (steps) => { const book = await desk(); let made; for (const step of steps) { if (step === 'undo') { await book.undo(book.ledger.revisions().at(-1).id); continue; } const revision = await book.ok(step === 'fix' ? owe(7000, { date: '2026-08-14' }, made.id) : step); if (!made && revision.action === 'liability') made = revision; } return book; };
    const wrong = owe(8500); const right = owe(7000, { date: '2026-08-14' }); const [fixed, plain] = await Promise.all([run(early ? [wrong, 'fix', ...between] : [...between, wrong, 'fix']), run(early ? [right, ...between] : [...between, right])]); assert.deepEqual([fixed.cash, fixed.debt], [plain.cash, plain.debt], JSON.stringify([between, early]));
    // 再把更正撤掉，就和从来没更正过一样
    await fixed.undo(fixed.ledger.revisions().find((item) => item.action === 'edit').id); const never = await run(early ? [wrong, ...between] : [...between, wrong]); assert.deepEqual([fixed.cash, fixed.debt], [never.cash, never.debt], `撤掉更正 ${JSON.stringify([between, early])}`);
  }
});

test('归还隔天才更正：区间里不会冒出“改过负债”，收益不受影响', async () => {
  const book = await desk(); const month = () => book.view().history.ranges[1]; const codes = () => month().reasons.map((item) => item.code); const before = codes(); const made = await book.ok(owe(8500)); assert.deepEqual(codes(), before);
  book.at.day = '2026-08-19'; await book.ok(owe(8000, {}, made.id)); assert.ok(!codes().includes('liability-changed'), codes().join()); await book.ok(owe(8600, { cash: 'keep' })); assert.ok(codes().includes('liability-changed'), '真的只改负债时照样说明');
});

test('按月份、年份、起始日、公司、新股筛；下拉里只有有记录的', async () => {
  const book = await full(); const list = book.list(); const by = (now) => filterActivity(list, now); const count = (test_) => list.filter(test_).length;
  assert.equal(by({ month: '2026-08' }).length, count((item) => item.date.startsWith('2026-08'))); assert.equal(by({ month: '2025' }).length, 7); assert.equal(by({ since: DAY }).length, count((item) => item.date >= DAY)); assert.deepEqual([...new Set(by({ who: YANGTZE }).map((item) => item.kind))].sort(), [1, 3]);
  const round = by({ who: `ipo:${book.made.round.recordId}` }); assert.deepEqual(round.map((item) => item.amountCny), [4195, 2755, -5000]); assert.equal(totalOf(round), 1950); assert.deepEqual(by({ who: YANGTZE, kind: 2 }), []);
  const { months, years, symbols, rounds } = choicesOf(list); assert.equal(months[0], '2026-08'); assert.deepEqual(years, ['2026', '2025']); assert.ok(months.every((month) => by({ month }).length) && symbols.every((who) => by({ who }).length)); assert.equal(rounds.length, 2);
  const page = book.page({ ui: { pick: { month: '2026-08', who: YANGTZE } } }); assert.match(page, /2026 年 8 月 600900\.SH × 清除 \d+ 笔 · 现金合计/); assert.match(book.page({ ui: { pick: { month: '2026-01', who: '000333.SZ' } } }), /没有符合条件的记录/);
  const brought = { params: { who: YANGTZE } }; assert.match(book.page(brought), /600900\.SH × 清除/); assert.match(String(SHEETS.recordFilter(book.context({ params: {}, from: brought.params })).body), /value="600900\.SH" selected/); assert.match(book.page({ params: { who: YANGTZE }, ui: { pick: { month: '', who: '' } } }), /2025 年 12 月/); assert.doesNotMatch(book.page({ params: { from: 'calibrate' } }), /清除/);
});

test('没有校准和借还款时标签和定稿一样五个，有了才多一个；空账本给入口', async () => {
  const labels = (markup) => [...String(markup).matchAll(/data-a="ui:kind:\d"[^>]*>([^<]+)</g)].map((item) => item[1]); const book = await desk(); assert.deepEqual(labels(PAGES.records(book.context())), KINDS.slice(0, 5)); await book.ok(owe(8500)); assert.deepEqual(labels(PAGES.records(book.context())), KINDS);
  assert.match((await desk('empty')).page(), /还没有流水.*记一笔/);
});

test('同名的新股分两次中签，靠缴款日分得开', async () => {
  const book = await desk(); await book.ok(ipo()); await book.ok(ipo({ date: '2026-08-16', shares: '100' })); const body = clean(SHEETS.recordFilter(book.context({ from: {} })).body); assert.match(body, /星澜科技（8 月 16 日缴款）/); assert.match(body, /星澜科技（8 月 14 日缴款）/); assert.doesNotMatch(body, /示例新股（/);
});

test('隐藏金额时，流水和每一种详情都不露数字', async () => {
  const book = await full(); const f = createFormat(true); const shown = [PAGES.records(book.context({ f })), ...book.list().map((item) => { const { body } = book.open(item.action, { f }); return body; })];
  shown.forEach((markup) => assert.doesNotMatch(clean(markup), /¥|\d,\d{3}|\d+ 股|13\.8|× \d/, clean(markup).slice(0, 300)));
});

test('记账起点以前补记的买卖：列出来，写明现金不变，不进合计', async () => {
  const book = await desk('missing-cost'); const before = totalOf(book.list()); const symbol = book.view().openings[0].symbol; const { openingDate } = book.view(); assert.ok(openingDate); const day = `${Number(openingDate.slice(0, 4)) - 1}-06-01`;
  const made = await book.ok(trade({ symbol, date: day, shares: '10', price: '5' })); const row = book.list().find((item) => item.key === `trade|${made.recordId}`); assert.equal(row.item.early, true); assert.equal(totalOf(book.list()), before); assert.match(book.page({ ui: { pick: { month: day.slice(0, 7) } } }), /记账前，现金不变/);
});

test('修订历史和流水互相能找到：改过几次写明，删掉的不给死链接', async () => {
  const book = await full(); const { flow, one, paid, loan, fix } = book.made; await book.ok(cash({ amountCny: '350', type: 'withdrawal' }, flow.recordId)); assert.match(clean(book.open(`sheet:flow:${flow.recordId}`).body), /修订记录 1 次改动/); assert.match(clean(book.open(`sheet:trail:cashFlows|${flow.recordId}`).body), /更正 · 出金.*新增 · 出金/);
  const source = (id) => /data-a="(sheet:(?!revision)[^"]+|company:[^"]+)"/.exec(String(book.open(`sheet:revision:${id}`).body))?.[1] || ''; assert.equal(source(flow.id), `sheet:flow:${flow.recordId}`); assert.equal(source(one.id), `sheet:ipoLeg:${one.recordId}|${one.leg}`); assert.equal(source(paid.id), `sheet:payout:${PAYOUT}`); assert.equal(source(loan.id), `sheet:debt:${loan.id}`); assert.equal(source(fix.id), `sheet:calibration:${fix.id}`);
  await book.ok(sell(one.recordId, { price: '13.9' }, one.leg)); assert.match(clean(book.open(`sheet:ipoLeg:${one.recordId}|${one.leg}`).body), /修订记录 1 次改动/); assert.doesNotMatch(clean(book.open(`sheet:ipoLeg:${one.recordId}|${book.made.two.leg}`).body), /修订记录/, '别的卖出没有改过'); assert.doesNotMatch(clean(book.open(`sheet:ipoLeg:${one.recordId}|`).body), /修订记录/);
  await book.ledger.remove('cashFlows', flow.recordId); assert.equal(source(flow.id), '');
});

test('现金对平以后写“查看最近流水”，不提补录；又填了别的数就恢复', async () => {
  const book = await desk(); const line = (amount, ui = {}) => clean(nearby(amount === null ? null : book.ledger.preview(calibrate(amount)).effect, book.context({ ui })));
  assert.match(line(null), /先核对最近流水 漏记交易时优先补录原记录/); assert.match(line(30000), /先核对最近流水/); assert.match(line('30,420.60'), /^ ?查看最近流水 ?$/); assert.match(line(null, { settled: 30420.6 }), /^ ?查看最近流水 ?$/); assert.match(line(null, { settled: 1 }), /先核对/); assert.match(line(30740.6), /差额正好是到期的股息/);
});
