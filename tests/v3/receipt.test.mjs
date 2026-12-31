/* E3：股息实收。确认只是把预计换成实收，同一次派息始终是一条，现金只进一次，都能撤回。全部用合成账本 */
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
const { recentWaiting, waitingOf } = await import('../../src/selectors/dividends.js');
const { plan } = await import('../../src/commands/plan.js');
const { payoutId, payoutSeen } = await import('../../src/commands/receipt.js');
const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
const { settlePortfolio } = await import('../../scripts/settle_private_portfolio.mjs');

const YANGTZE = '600900.SH|2026-07-30|0.128|CNY'; const CNOOC = '00883.HK|2025-12-29|0.6|HKD';
const sample = (id) => SAMPLES.find((item) => item.id === id);
const envOf = (item, day = item.today) => { const today = new Date(`${day}T04:00:00`); return { market: item.market || null, today, now: today.getTime() }; };
const receipt = (id, values = {}, seen) => ({ kind: 'receipt', id: payoutId(id), values, ...(seen === undefined ? {} : { seen }) });
const copy = (value) => structuredClone(value);
const facts = (snapshot) => ({ cash: snapshot.currentCashCny, since: snapshot.positionOpeningDate, trades: snapshot.trades.length, archives: snapshot.yearlyArchives, marks: [snapshot.dividendLedgerIgnored || [], snapshot.dividendLedgerTombstones || []], dividends: snapshot.dividendLedger.map(({ updatedAt, ...item }) => item).sort((a, b) => a.sourceId.localeCompare(b.sourceId)) });

async function start(id = 'normal', { change = (raw) => raw, day, market } = {}) {
  const item = { ...sample(id), ...(market ? { market } : {}) };
  const made = change(sampleRaw(item)); const raw = typeof made === 'string' ? made : JSON.stringify(made); const backend = createMemoryBackend(); const at = { day: day || item.today };
  const make = () => createLedger({ store: createLedgerStore({ backend, readLegacy: () => raw }), env: () => envOf(item, at.day), onChange() {}, pause: async () => {} });
  const ledger = make(); assert.equal((await ledger.open()).status, 'ok');
  const view = (of = ledger, on = at.day) => openLedger(of.text, { market: item.market, today: envOf(item, on).today, supported: LEDGER_VERSION }).view;
  const all = (of) => { const { past, items } = view(of).dividends; return [...past.items, ...items]; };
  const find = (key, of) => all(of).filter((one) => payoutId(one.sourceId) === payoutId(key));
  const send = async (intent, op = newOperation()) => { const before = copy(ledger.snapshot); const tried = ledger.preview(intent); const answer = await ledger.submit(intent, { op, shown: tried.effect }); if (answer.ok) { assert.deepEqual(answer.revision.effect, tried.effect, '试算与入账不一致'); assert.deepEqual(newProblems(before, ledger.snapshot), []); } return answer; };
  const dismiss = (key) => ledger.remove('dividendLedger', payoutId(key));
  return { item, ledger, make, view, all, find, send, dismiss, at };
}
const change = (work) => (raw) => { const data = JSON.parse(raw); const own = data.state || data; work(own); return JSON.stringify(data); };
const figures = (view) => ({ received: view.dividends.receivedCny, projected: view.dividends.projectedCny, cash: view.totals.cashCny, net: view.totals.netCny });
/* 账本里只该有一条，也没有长出资金流水 */
const once = (ledger, key, flows) => { assert.equal(ledger.snapshot.dividendLedger.filter((item) => payoutId(item.sourceId) === payoutId(key)).length, 1); if (flows !== undefined) assert.equal(ledger.snapshot.cashFlows.length, flows); };

test('Q02：预计 320、实收 312，实收、全年、现金、净资产一起变，撤销全部复原', async () => {
  const { ledger, view, send } = await start(); const before = facts(ledger.snapshot); const start0 = figures(view()); const flows = ledger.snapshot.cashFlows.length;
  assert.deepEqual(start0, { received: 7440, projected: 12400, cash: 30420.6, net: 368420.6 });
  const tried = ledger.preview(receipt(YANGTZE, { amount: '312' })).effect;
  assert.deepEqual([tried.cash.delta, tried.receipt.projected.before, tried.receipt.projected.after], [312, 12400, 12392]);
  const saved = await send(receipt(YANGTZE, { amount: '312' })); assert.equal(saved.ok, true);
  assert.deepEqual(figures(view()), { received: 7752, projected: 12392, cash: 30732.6, net: 368732.6 }); once(ledger, YANGTZE, flows);
  assert.equal((await ledger.undo(saved.revision.id)).ok, true); assert.deepEqual(figures(view()), start0); assert.deepEqual(facts(ledger.snapshot), before);
});

test('什么都不填，点一下就按预计金额到账，日期是今天', async () => {
  const { ledger, view, find, send } = await start();
  const saved = await send(receipt(YANGTZE)); assert.equal(saved.ok, true);
  assert.deepEqual([find(YANGTZE)[0].status, find(YANGTZE)[0].netCny, ledger.snapshot.dividendLedger.find((item) => item.sourceId === YANGTZE).receivedDate], ['received', 320, '2026-08-18']);
  assert.deepEqual(figures(view()), { received: 7760, projected: 12400, cash: 30740.6, net: 368740.6 }); assert.equal(waitingOf(view()).length, 0);
});

test('Q04：港元 1,000、税 100、汇率 0.9146，入账 823.14；以后汇率变了，凭据不变', async () => {
  const { ledger, item, send } = await start('cross-year'); const saved = await send(receipt(CNOOC, { gross: '1,000', tax: '100', fxRate: '0.9146' })); assert.equal(saved.ok, true);
  const row = () => ledger.snapshot.dividendLedger.find((one) => one.sourceId === CNOOC);
  assert.deepEqual([row().netCny, row().receipt.gross, row().receipt.tax, row().receipt.net, row().receipt.fxRate, row().receipt.currency], [823.14, 1000, 100, 900, 0.9146, 'HKD']);
  const market = copy(item.market); market.rates.HKD = 0.5; const later = openLedger(ledger.text, { market, today: envOf(item, '2026-03-01').today, supported: LEDGER_VERSION }).view;
  assert.equal(later.dividends.items.find((one) => one.sourceId === CNOOC).netCny, 823.14);
});

test('清仓以后、跨年到账：只算一次，按到账日归到新的一年', async () => {
  const { ledger, view, find, send, at } = await start('cross-year', { day: '2026-01-29' });
  assert.equal(find(CNOOC)[0].status, 'due'); assert.equal(waitingOf(view()).length, 1);
  const saved = await send(receipt(CNOOC)); assert.equal(saved.ok, true); once(ledger, CNOOC);
  assert.deepEqual([find(CNOOC).length, find(CNOOC)[0].netCny, view().dividends.receivedCny, view().years.find((one) => one.year === 2026).dividendCny], [1, 987.77, 1810.91, 1810.91]);
  // 改成去年到账，两年的实收一起变，不会两边都算
  const moved = await send(receipt(CNOOC, { date: '2025-12-31' })); assert.equal(moved.ok, true);
  assert.deepEqual(moved.revision.effect.receipt.years, [{ year: 2025, before: 0, after: 987.77 }, { year: 2026, before: 1810.91, after: 823.14 }]);
  at.day = '2026-02-10'; assert.equal(view().dividends.receivedCny, 823.14); once(ledger, CNOOC);
});

test('除息后全部卖出，仍按除息前的股数收', async () => {
  const { find, send, ledger } = await start();
  assert.equal((await send({ kind: 'trade', values: { date: '2026-08-18', symbol: '600900.SH', side: 'sell', shares: '2000', price: '28', fxRate: '', feeCny: '0', bucket: 'core', note: '' } })).ok, true);
  assert.equal(find(YANGTZE)[0].netCny, 320); assert.equal((await send(receipt(YANGTZE))).ok, true); assert.equal(find(YANGTZE)[0].netCny, 320); once(ledger, YANGTZE);
});

test('去年底该到的，过了年还在待核对里，默认按派付日算', async () => {
  const { view, send, ledger, at } = await start(); at.day = '2027-01-05'; const [left] = waitingOf(view()).filter((item) => item.sourceId === YANGTZE);
  assert.ok(left); const saved = await send(receipt(YANGTZE)); assert.equal(saved.ok, true); assert.equal(ledger.snapshot.dividendLedger.find((item) => item.sourceId === YANGTZE).receivedDate, '2026-08-17');
  // 年底才派付、过几天就跨了年，也算在派付那一年
  const next = await start('normal', { change: change((own) => { Object.assign(own.dividendLedger.find((item) => item.sourceId === YANGTZE), { payDate: '2026-12-30', payDateSource: 'manual' }); }), day: '2027-01-04' }); assert.equal((await next.send(receipt(YANGTZE))).ok, true); assert.equal(next.ledger.snapshot.dividendLedger.find((item) => item.sourceId === YANGTZE).receivedDate, '2026-12-30');
});

test('改期：到那天再出现，现金不动；早到了照样能确认；撤销回到原来的日期', async () => {
  const { ledger, view, find, send, at } = await start(); const before = facts(ledger.snapshot); const cash = view().totals.cashCny;
  const moved = await send(receipt(YANGTZE, { date: '2026-09-02' })); assert.deepEqual([moved.revision.action, view().totals.cashCny, find(YANGTZE)[0].status, waitingOf(view()).length], ['postpone', cash, 'pending', 0]);
  at.day = '2026-09-02'; assert.equal(find(YANGTZE)[0].status, 'due'); at.day = '2026-08-25';
  const got = await send(receipt(YANGTZE)); assert.equal(got.ok, true); assert.equal(find(YANGTZE)[0].status, 'received'); once(ledger, YANGTZE);
  assert.equal((await ledger.undo(got.revision.id)).ok, true); assert.equal(find(YANGTZE)[0].payDate, '2026-09-02');
  assert.equal((await ledger.undo(moved.revision.id)).ok, true); assert.deepEqual(facts(ledger.snapshot), before);
});

test('更正、改回待收、删除、恢复，一路撤到底回到原样，再一路恢复', async () => {
  const { ledger, view, find, send, dismiss } = await start(); const states = [facts(ledger.snapshot)]; const cash = view().totals.cashCny; const list = [];
  const step = async (work) => { const answer = await work(); assert.equal(answer.ok, true, JSON.stringify(answer)); list.push(answer.revision); states.push(facts(ledger.snapshot)); };
  await step(() => send(receipt(YANGTZE, { amount: '312' })));
  await step(() => send(receipt(YANGTZE, { amount: '315', note: '到账短信' }))); assert.equal(view().totals.cashCny, cash + 315);
  await step(() => send(receipt(YANGTZE, { received: false }))); assert.deepEqual([find(YANGTZE)[0].status, find(YANGTZE)[0].netCny, view().totals.cashCny], ['due', 320, cash]);
  await step(() => send(receipt(YANGTZE)));
  await step(() => dismiss(YANGTZE)); assert.deepEqual([find(YANGTZE).length, view().totals.cashCny, view().dividends.projectedCny], [0, cash, 12080]);
  const undone = [];
  for (let at = list.length - 1; at >= 0; at -= 1) { const answer = await ledger.undo(list[at].id); assert.equal(answer.ok, true, `${at} ${JSON.stringify(answer)}`); undone.push(answer.revision); assert.deepEqual(facts(ledger.snapshot), states[at]); }
  assert.equal(view().totals.cashCny, cash);
  for (let at = undone.length - 1; at >= 0; at -= 1) { const answer = await ledger.undo(undone[at].id); assert.equal(answer.ok, true); assert.deepEqual(facts(ledger.snapshot), states[undone.length - at]); }
});

/* 界面上有、账上还没落下来的派息：由公告自动算出来的 */
const announced = change((own) => { own.dividendLedger = own.dividendLedger.filter((item) => item.sourceId !== YANGTZE); });
const withEvent = (id = YANGTZE) => { const market = copy(sample('normal').market); const [symbol, exDate, amount, currency] = id.split('|'); const quote = market.quotes[symbol]; quote.dividends = [...(quote.dividends || []).filter((item) => item.exDate !== exDate), { exDate, amountPerShare: Number(amount), currency, payDate: '2026-08-17' }]; return market; };

test('公告自动算出来、账上还没有的派息：确认、改期、删除都行，撤销后不留痕迹', async () => {
  const { ledger, find, view, send, dismiss } = await start('normal', { change: announced, market: withEvent() }); const before = facts(ledger.snapshot); const net = find(YANGTZE)[0].netCny; const cash = view().totals.cashCny;
  assert.equal(before.dividends.some((item) => item.sourceId === YANGTZE), false); assert.ok(net > 0);
  for (const values of [{}, { date: '2026-09-01' }]) {
    const saved = await send(receipt(YANGTZE, values, 'auto')); assert.equal(saved.ok, true); once(ledger, YANGTZE); assert.equal(find(YANGTZE).length, 1);
    assert.equal((await ledger.undo(saved.revision.id)).ok, true); assert.deepEqual(facts(ledger.snapshot), before); assert.equal(find(YANGTZE)[0].netCny, net);
  }
  const gone = await dismiss(YANGTZE); assert.equal(gone.ok, true); assert.equal(find(YANGTZE).length, 0);
  assert.equal((await ledger.undo(gone.revision.id)).ok, true); assert.deepEqual([find(YANGTZE).length, find(YANGTZE)[0].netCny, view().totals.cashCny], [1, net, cash]);
  // 恢复以后再删，是新的一次
  assert.equal((await dismiss(YANGTZE)).ok, true); assert.equal(find(YANGTZE).length, 0);
});

test('删除同一天两笔里的一笔，另一笔还在；撤销都回来', async () => {
  const special = '600900.SH|2026-07-30|0.05|CNY';
  const market = withEvent(); market.quotes['600900.SH'].dividends.push({ exDate: '2026-07-30', amountPerShare: 0.05, currency: 'CNY', payDate: '2026-08-17' });
  const { ledger, find, dismiss, view, at } = await start('normal', { market, change: change((own) => { const row = own.dividendLedger.find((item) => item.sourceId === YANGTZE); own.dividendLedger.push({ ...row, id: 'div_special', sourceId: special, amountPerShare: 0.05, netCny: 125, grossCny: 125 }); }) });
  const before = facts(ledger.snapshot); assert.equal(find(special).length + find(YANGTZE).length, 2);
  const gone = await dismiss(YANGTZE); assert.equal(gone.ok, true); assert.deepEqual([find(YANGTZE).length, find(special).length], [0, 1]);
  at.day = '2026-08-20'; assert.equal(find(special)[0].netCny, 125); assert.equal(waitingOf(view()).filter((item) => item.symbol === '600900.SH').length, 1);
  assert.equal((await ledger.undo(gone.revision.id)).ok, true); assert.deepEqual(facts(ledger.snapshot), before);
});

test('同一次派息两个来源写法不同：界面只有一笔，确认或删除后都不会剩下另一笔', async () => {
  const other = '600900.SH|2026-07-30|0.12801|CNY'; const twin = change((own) => { const row = own.dividendLedger.find((item) => item.sourceId === YANGTZE); own.dividendLedger.push({ ...row, id: 'div_twin', sourceId: other, amountPerShare: 0.12801, eventSource: 'other' }); });
  for (const act of ['confirm', 'remove']) {
    const own = await start('normal', { change: twin }); const shown = own.all().filter((item) => item.symbol === '600900.SH' && item.exDate === '2026-07-30'); assert.equal(shown.length, 1); const cash = own.view().totals.cashCny;
    const saved = act === 'confirm' ? await own.send(receipt(shown[0].sourceId)) : await own.dismiss(shown[0].sourceId); assert.equal(saved.ok, true);
    const left = own.all().filter((item) => item.symbol === '600900.SH' && item.exDate === '2026-07-30'); assert.deepEqual([left.length, waitingOf(own.view()).length, Math.round(own.view().totals.cashCny - cash)], act === 'confirm' ? [1, 0, 320] : [0, 0, 0]);
    assert.equal((await own.ledger.undo(saved.revision.id)).ok, true); assert.equal(waitingOf(own.view()).length, 1); assert.equal(own.view().totals.cashCny, cash);
  }
});

test('连点、同一张表单重复提交、另一处已确认：都只进一次账', async () => {
  const { ledger, make, view, send } = await start(); const seen = payoutSeen(ledger.snapshot, payoutId(YANGTZE)); const cash = view().totals.cashCny; const op = newOperation();
  await Promise.all(Array.from({ length: 6 }, () => ledger.submit(receipt(YANGTZE, {}, seen), { op }))); assert.equal(view().totals.cashCny, cash + 320); once(ledger, YANGTZE);
  const other = make(); await other.open(); const late = await other.submit(receipt(YANGTZE, {}, seen), { op: newOperation() }); assert.deepEqual([late.ok, late.problem?.code], [false, 'changed-elsewhere']);
  assert.equal(view(other).totals.cashCny, cash + 320); assert.equal((await send(receipt(YANGTZE, {}))).problem.code, 'unchanged');
});

test('以前就确认过、带着现金标记的派息：改回待收、再确认、再撤回，现金每一步都对', async () => {
  const id = '00941.HK|2025-12-10|1|HKD'; const own = await start('cross-year', { change: change((data) => { data.dividendLedger[0].cashTrackedCny = 823.14; }) }); const before = facts(own.ledger.snapshot); const cash = own.view().totals.cashCny;
  const back = await own.send(receipt(id, { received: false })); assert.equal(back.ok, true); assert.equal(own.view().totals.cashCny, Math.round((cash - 823.14) * 100) / 100); assert.equal(own.find(id)[0].status, 'due');
  const again = await own.send(receipt(id, { date: '2026-01-15', amount: '820', currency: 'CNY' })); assert.equal(again.ok, true); assert.equal(own.view().totals.cashCny, Math.round((cash - 3.14) * 100) / 100); once(own.ledger, id);
  assert.equal((await own.ledger.undo(again.revision.id)).ok, true); assert.equal((await own.ledger.undo(back.revision.id)).ok, true); assert.equal(own.view().totals.cashCny, cash); assert.deepEqual(facts(own.ledger.snapshot), before);
});

test('重复结算：已确认、改期、删除的，跑多少遍都不再长出来，凭据也不丢', async () => {
  for (const [act, count, received] of [[(own) => own.send(receipt(YANGTZE, { amount: '312' })), 1, true], [(own) => own.send(receipt(YANGTZE, { date: '2026-09-02' })), 1, false], [(own) => own.dismiss(YANGTZE), 0, false]]) {
    const own = await start('normal', { market: withEvent() }); assert.equal((await act(own)).ok, true); let portfolio = copy(own.ledger.snapshot); const kept = portfolio.dividendLedger.find((item) => item.sourceId === YANGTZE);
    for (const day of ['2026-08-18', '2026-08-19', '2027-01-06']) portfolio = settlePortfolio(portfolio, own.item.market, day).portfolio;
    const rows = portfolio.dividendLedger.filter((item) => item.symbol === '600900.SH' && item.exDate === '2026-07-30'); assert.equal(rows.length, count);
    assert.equal(portfolio.currentCashCny, own.ledger.snapshot.currentCashCny); if (count) assert.deepEqual([rows[0].netCny, rows[0].payDate, rows[0].confirmed, rows[0].receipt], [kept.netCny, kept.payDate, received, kept.receipt]);
  }
});

test('确认以后数据源改了除权日或金额，不会再冒出第二笔；真的是另一次派息则照常列出', async () => {
  const own = await start('normal', { market: withEvent() }); assert.equal((await own.send(receipt(YANGTZE))).ok, true);
  const look = (id) => openLedger(own.ledger.text, { market: withEvent(id), today: envOf(own.item).today, supported: LEDGER_VERSION }).view;
  const near = withEvent('600900.SH|2026-08-03|0.13|CNY'); near.quotes['600900.SH'].dividends = near.quotes['600900.SH'].dividends.filter((item) => item.exDate !== '2026-07-30');
  const view = openLedger(own.ledger.text, { market: near, today: envOf(own.item).today, supported: LEDGER_VERSION }).view; assert.equal(waitingOf(view).length, 0); assert.equal(view.dividends.receivedCny, 7760);
  // 原来那次还在行情里，附近又有一次，是真的两次
  assert.equal(look('600900.SH|2026-08-03|0.13|CNY').dividends.items.filter((item) => item.symbol === '600900.SH' && ['2026-07-30', '2026-08-03'].includes(item.exDate)).length, 2);
});

/* ── 首轮验收整改：E3-01、02、04 ── */
const EVENT = { exDate: '2026-07-30', payDate: '2026-08-17', amountPerShare: 0.128, currency: 'CNY', source: 'eastmoney' };
const feed = (events, { at = '2026-08-18T07:00:00Z', own = at } = {}) => { const market = copy(sample('normal').market); market.updatedAt = at; Object.assign(market.quotes['600900.SH'], { dividends: events, dividendUpdatedAt: own }); return market; };
const OLD = { ...EVENT, exDate: '2025-07-18', payDate: '2025-07-18', amountPerShare: 0.21 };
const see = (ledger, market, day = '2026-08-18') => openLedger(typeof ledger === 'string' ? ledger : JSON.stringify(ledger.snapshot), { market, today: envOf(sample('normal'), day).today, supported: LEDGER_VERSION }).view;
const dues = (view) => waitingOf(view).filter((item) => item.symbol === '600900.SH').map((item) => item.exDate);

test('E3-01 行情比记录旧，不能抹掉后来记下的待收；行情更新后仍只有一笔，也不会把倒推的历史带回来', async () => {
  const { ledger, item } = await start(); const stale = { at: '2026-07-15T07:00:00Z' };
  // 整份行情旧、只有这只证券的派息旧、这只证券的派息没有写时间
  for (const market of [feed([OLD], stale), feed([OLD], { own: '2026-07-15T07:00:00Z' }), feed([OLD], { own: '' }), feed([], stale)]) { const view = see(ledger, market); assert.deepEqual(dues(view), ['2026-07-30']); assert.equal(plan(ledger.snapshot, receipt(YANGTZE), { ...envOf(item), market, op: 'x' }).ok, true); }
  assert.deepEqual(dues(see(ledger, feed([OLD, EVENT]))), ['2026-07-30']);
  // 行情更新、覆盖到了，却不再列出：那次公告确实没有了
  assert.deepEqual(dues(see(ledger, feed([OLD, { ...OLD, exDate: '2026-08-14', payDate: '2026-08-31', amountPerShare: 0.5 }]))), []);
  // 用户改过日期的，不因为行情没有它就消失
  const moved = await start(); await moved.send(receipt(YANGTZE, { date: '2026-08-25' })); assert.equal(see(moved.ledger, feed([OLD])).dividends.items.filter((one) => one.exDate === '2026-07-30').length, 1);
});

test('E3-02 公告改了口：历史很短、派付日也改、金额精度变，都认得出是同一次；一条只抵一次，真有两次的不少', async () => {
  const moved = { ...EVENT, exDate: '2026-08-03' };
  const same = [[moved], [{ ...moved, payDate: '2026-08-18' }], [{ ...moved, payDate: '' }], [{ ...moved, amountPerShare: 0.1281 }], [{ ...EVENT, exDate: '2026-08-14' }], [OLD, moved]];
  const apart = [[EVENT, moved], [{ ...moved, amountPerShare: 0.3 }], [{ ...moved, currency: 'HKD', amountPerShare: 0.5 }], [{ ...moved, payDate: '2026-08-10', amountPerShare: 0.14 }]];
  for (const act of ['confirm', 'remove']) {
    const own = await start(); assert.equal((act === 'confirm' ? await own.send(receipt(YANGTZE, { amount: '312' })) : await own.dismiss(YANGTZE)).ok, true);
    same.forEach((events) => assert.deepEqual(dues(see(own.ledger, feed(events))), [], `${act} ${JSON.stringify(events)}`));
    apart.forEach((events) => assert.equal(dues(see(own.ledger, feed(events))).length, 1, `${act} ${JSON.stringify(events)}`));
    // 一次确认只抵一条
    assert.equal(dues(see(own.ledger, feed([moved, { ...moved, exDate: '2026-08-05' }]))).length, 1, act);
  }
  // 两次都收过、又一起改了口：各抵各的，不会剩一条
  const both = await start('normal', { market: feed([EVENT, moved]) }); for (const item of waitingOf(both.view()).filter((one) => one.symbol === '600900.SH')) assert.equal((await both.send(receipt(item.sourceId))).ok, true);
  assert.deepEqual(dues(see(both.ledger, feed([{ ...moved, exDate: '2026-08-05' }, { ...moved, exDate: '2026-08-08' }]))), []);
  // 普通息和特别息写明了类型，再像也是两次
  const typed = await start('normal', { market: feed([OLD, { ...EVENT, kind: 'regular' }]) }); await typed.send(receipt(YANGTZE)); assert.equal(dues(see(typed.ledger, feed([{ ...moved, kind: 'special' }]))).length, 1); assert.equal(dues(see(typed.ledger, feed([{ ...moved, kind: 'regular' }]))).length, 0);
});

test('E3-02 还没确认时公告改了口，只列一笔；确认新的以后，旧的那条不会回来', async () => {
  const moved = { ...EVENT, exDate: '2026-08-03' }; const own = await start('normal', { market: feed([moved]) });
  assert.deepEqual(dues(own.view()), ['2026-08-03']); const id = waitingOf(own.view()).find((item) => item.symbol === '600900.SH').sourceId; const cash = own.view().totals.cashCny; const before = facts(own.ledger.snapshot);
  const saved = await own.send(receipt(id)); assert.equal(saved.ok, true); assert.equal(own.view().totals.cashCny, cash + 320);
  // 行情之后退回旧的、变短、干脆没有了，都不再多出一笔
  for (const market of [feed([moved]), feed([OLD, moved]), feed([OLD]), feed([]), feed([EVENT]), feed([OLD, EVENT], { at: '2026-08-01T07:00:00Z' })]) assert.deepEqual(dues(see(own.ledger, market)), []);
  assert.equal((await own.ledger.undo(saved.revision.id)).ok, true); assert.deepEqual(facts(own.ledger.snapshot), before); assert.deepEqual(dues(own.view()), ['2026-08-03']);
  // 删掉也一样
  assert.equal((await own.dismiss(id)).ok, true); for (const market of [feed([moved]), feed([]), feed([EVENT])]) assert.deepEqual(dues(see(own.ledger, market)), []);
  // 比记录旧的行情仍写着改口以前的样子，以账上的为准
  const late = await start('normal', { change: change((data) => { Object.assign(data.dividendLedger.find((item) => item.sourceId === YANGTZE), { sourceId: id, exDate: '2026-08-03', createdAt: '2026-08-03T02:00:00Z' }); }) }); assert.deepEqual(dues(see(late.ledger, feed([OLD, EVENT], { at: '2026-08-01T07:00:00Z' }))), ['2026-08-03']);
});

test('E3-03 首页提的只有最近 90 天的，更早的仍在全部待收里', async () => {
  const old = { id: 'div_old', sourceId: '600036.SH|2026-04-14|1|CNY', symbol: '600036.SH', exDate: '2026-04-14', payDate: '2026-04-15', amountPerShare: 1, shares: 400, netCny: 400, grossCny: 400, confidence: 'manual' };
  const { view } = await start('normal', { change: change((own) => { own.dividendLedger.push({ ...own.dividendLedger.find((item) => item.sourceId === YANGTZE), ...old }); }) });
  assert.deepEqual([recentWaiting(view()).map((item) => item.sourceId), waitingOf(view()).map((item) => item.sourceId)], [[YANGTZE], [old.sourceId, YANGTZE]]);
});

test('E3-04 手填过的净额：列表、金额框、现金、实收、凭据是同一个数，再更正也一致，不把差额当成税', async () => {
  const own = await start('normal', { change: change((data) => { Object.assign(data.dividendLedger.find((item) => item.sourceId === YANGTZE), { netCny: 312, grossCny: 320, confidence: 'manual' }); }) });
  const cash = own.view().totals.cashCny; const row = () => own.ledger.snapshot.dividendLedger.find((item) => item.sourceId === YANGTZE); assert.equal(own.find(YANGTZE)[0].netCny, 312);
  const form = plan(own.ledger.snapshot, receipt(YANGTZE), { ...envOf(own.item), op: 'x' }); assert.equal(form.effect.cash.delta, 312);
  await own.send(receipt(YANGTZE)); assert.deepEqual([row().netCny, row().receipt.net, row().receipt.gross, row().receipt.tax, row().receipt.currency, own.view().totals.cashCny], [312, 312, 320, null, 'CNY', cash + 312]);
  await own.send(receipt(YANGTZE, { note: '补一句' })); assert.deepEqual([row().netCny, row().receipt.net, row().receipt.tax], [312, 312, null]);
  await own.send(receipt(YANGTZE, { amount: '309' })); assert.deepEqual([row().netCny, row().receipt.net, own.view().totals.cashCny], [309, 309, cash + 309]);
});

test('E3-04 外币：到手的原币乘汇率，始终等于入账的人民币', async () => {
  for (const [rate, tax, amount, shares] of [[0.9146, '10', 0.6, 2000], [0.91237, '20', 0.0337, 1777], [0.8873, '10', 1.2345, 333], [0.9051, '28', 0.105, 12345], [0.86661, '0', 0.777, 101], [0.9146, '10', 0.6, 1021], [0.91237, '10', 0.6, 1028]]) {
    const id = `00883.HK|2025-12-29|${amount}|HKD`; const base = sample('cross-year'); const market = copy(base.market); market.rates.HKD = rate; Object.assign(market.quotes['00883.HK'].dividends[0], { amountPerShare: amount });
    const own = await start('cross-year', { day: '2026-01-29', market, change: change((data) => { data.holdings.find((item) => item.symbol === '00883.HK').taxRateOverride = tax; data.trades.find((item) => item.symbol === '00883.HK').shares = shares; data.holdings.find((item) => item.symbol === '00883.HK').quantity = shares; data.dailySnapshots.forEach((day) => day.holdings.forEach((item) => { if (item.symbol === '00883.HK') item.shares = shares; })); }) });
    const listed = own.find(id)[0].netCny; const row = () => own.ledger.snapshot.dividendLedger.find((item) => item.sourceId === id); const exact = () => { const { net, fxRate } = row().receipt; assert.ok(Math.abs(net * fxRate - row().netCny) <= 0.005 + 1e-9, `${rate} ${net} ${row().netCny}`); };
    await own.send(receipt(id)); assert.equal(row().netCny, listed); exact(); await own.send(receipt(id, { amount: '33.33' })); exact(); await own.send(receipt(id, { fxRate: '0.9999' })); exact(); await own.send(receipt(id, { currency: 'CNY' })); exact(); await own.send(receipt(id, { currency: 'HKD' })); exact();
  }
});

test('校准过现金以后才来确认：已经包含在余额里，不再加一次；改到校准以后才加', async () => {
  const own = await start('normal', { change: change((data) => { data.currentCashAsOfDate = '2026-08-18'; }) }); const cash = own.view().totals.cashCny;
  const saved = await own.send(receipt(YANGTZE)); assert.equal(saved.ok, true); assert.equal(own.ledger.snapshot.dividendLedger.find((item) => item.sourceId === YANGTZE).receivedDate, '2026-08-17');
  assert.equal(own.view().totals.cashCny, cash); assert.equal(own.view().dividends.receivedCny, 7760);
  assert.equal((await own.send(receipt(YANGTZE, { date: '2026-08-18' }))).ok, true); assert.equal(own.view().totals.cashCny, cash + 320);
  assert.equal((await own.send(receipt(YANGTZE, { date: '2026-08-17' }))).ok, true); assert.equal(own.view().totals.cashCny, cash);
});

test('外币按到账那天的汇率算，税率看持仓上现在填的', async () => {
  const at = (rate, tax) => change((own) => { own.holdings.find((item) => item.symbol === '00883.HK').taxRateOverride = tax; own.dailySnapshots.push({ ...own.dailySnapshots.at(-1), date: '2026-01-28', rates: { CNY: 1, USD: 7, HKD: rate } }); });
  const own = await start('cross-year', { change: at(0.88, '20'), day: '2026-01-30' }); const saved = await own.send(receipt(CNOOC, { date: '2026-01-29' })); assert.equal(saved.ok, true);
  const row = own.ledger.snapshot.dividendLedger.find((item) => item.sourceId === CNOOC); assert.deepEqual([row.netCny, row.receipt.tax, row.receipt.fxRate, row.receipt.fxFrom], [844.8, 240, 0.88, 'day']);
});

test('外币更正：改金额、税款、汇率、币种，折算跟着变', async () => {
  const own = await start('cross-year', { day: '2026-01-29' }); const net = () => { const row = own.ledger.snapshot.dividendLedger.find((item) => item.sourceId === CNOOC); return [row.netCny, row.receipt.currency, row.receipt.net, row.receipt.tax]; };
  await own.send(receipt(CNOOC)); assert.deepEqual(net(), [987.77, 'HKD', 1080, 120]);
  await own.send(receipt(CNOOC, { amount: '1070' })); assert.deepEqual(net(), [978.62, 'HKD', 1070, null]);
  await own.send(receipt(CNOOC, { fxRate: '0.92' })); assert.deepEqual(net(), [984.4, 'HKD', 1070, null]);
  await own.send(receipt(CNOOC, { currency: 'CNY', amount: '980' })); assert.deepEqual(net().slice(0, 3), [980, 'CNY', 980]);
  assert.equal(own.view().totals.cashCny, 120980);
});

test('旧记录只有折算结果：改日期或备注不编出原币，改金额按人民币', async () => {
  const id = '00941.HK|2025-12-10|1|HKD'; const own = await start('cross-year'); const row = () => own.ledger.snapshot.dividendLedger.find((item) => item.sourceId === id);
  assert.equal((await own.send(receipt(id, { note: '补一句' }))).ok, true); assert.deepEqual([row().netCny, row().receipt, row().note], [823.14, undefined, '补一句']);
  assert.equal((await own.send(receipt(id, { amount: '820' }))).ok, true); assert.deepEqual([row().netCny, row().receipt.currency, row().receipt.tax], [820, 'CNY', null]); assert.equal(own.view().totals.cashCny, 119996.86);
});

test('填错的挡住并说明在哪一项，账本不动', async () => {
  const own = await start(); const head = own.ledger.text; const code = (id, values) => { const { problem } = own.ledger.preview(receipt(id, values)); return [problem?.code, problem?.field]; };
  assert.deepEqual(code(YANGTZE, { amount: '0' }), ['too-small', 'amount']); assert.deepEqual(code(YANGTZE, { date: '' }), ['blank', 'date']); assert.deepEqual(code(YANGTZE, { date: '2026-07-01' }), ['before-ex', 'date']);
  assert.deepEqual(code(YANGTZE, { date: '2036-07-01' }), ['too-late', 'date']); assert.deepEqual(code(YANGTZE, { gross: '100', tax: '100' }), ['tax-too-large', 'tax']); assert.equal(code('600900.SH|2020-01-01|1|CNY', {})[0], 'gone');
  assert.equal(code(YANGTZE, { amount: 'abc' })[1], 'amount'); await own.send(receipt(YANGTZE)); assert.deepEqual(code(YANGTZE, { date: '2026-09-01' }), ['future', 'date']); assert.notEqual(own.ledger.text, head);
});

test('开始记账以前倒推的历史派息，不当成待核对，也不算进今年预计', async () => {
  // 早于行情覆盖的日子，结算不会替我们清掉它
  const row = (own) => ({ ...own.dividendLedger.find((item) => item.sourceId === YANGTZE), id: 'div_guess', symbol: '601988.SH', sourceId: '601988.SH|2026-02-10|0.2|CNY', exDate: '2026-02-10', payDate: '2026-02-10', amountPerShare: 0.2, sharesSource: 'current', confidence: 'estimated', netCny: 500, grossCny: 500 });
  const plain = await start('normal', { change: change((own) => { own.positionOpeningDate = '2026-03-01'; }) }); const mixed = await start('normal', { change: change((own) => { own.positionOpeningDate = '2026-03-01'; own.dividendLedger.push(row(own)); }) }); assert.equal(mixed.ledger.snapshot.dividendLedger.some((item) => item.id === 'div_guess'), true);
  assert.deepEqual(figures(mixed.view()), figures(plain.view())); assert.deepEqual(mixed.view().dividends.dueCny, plain.view().dividends.dueCny); assert.equal(waitingOf(mixed.view()).length, waitingOf(plain.view()).length);
});

test('往年最后一笔股息移走，归档里的数一起归零，不留旧数', async () => {
  const id = '00941.HK|2025-12-10|1|HKD';
  const own = await start('cross-year', { change: change((data) => { const row = data.dividendLedger[0]; row.receivedDate = '2025-12-20'; row.payDate = '2025-12-20'; data.dividendLedger = [row]; data.yearlyArchives = [{ year: 2025, dividendCny: 823.14 }]; }) });
  const gone = await own.dismiss(id); assert.equal(gone.ok, true); assert.equal(own.ledger.snapshot.yearlyArchives[0].dividendCny, 0);
  assert.equal((await own.ledger.undo(gone.revision.id)).ok, true); assert.equal(own.view().years.find((item) => item.year === 2025)?.dividendCny, 823.14);
});

test('每份样本里每一笔能看到的派息：确认、改期、删除，试算与入账一致，撤销后现金、实收、预计都复原', async () => {
  let ran = 0;
  for (const item of SAMPLES.filter((entry) => entry.ledger && !entry.broken)) {
    const raw = upgradeSnapshot(JSON.parse(sampleRaw(item)).state || JSON.parse(sampleRaw(item))); const env = envOf(item);
    let opened; try { opened = openLedger(JSON.stringify(raw), { market: env.market, today: env.today, supported: LEDGER_VERSION }).view; } catch { continue; } if (!opened) continue;
    const rows = [...opened.dividends.past.items, ...opened.dividends.items].filter((one) => ['due', 'pending', 'received'].includes(one.status));
    const look = (snapshot) => figures(openLedger(JSON.stringify(snapshot), { market: env.market, today: env.today, supported: LEDGER_VERSION }).view);
    for (const { sourceId, status } of rows) {
      const tries = [[{ kind: 'remove', family: 'dividendLedger', id: payoutId(sourceId) }, 'r'], ...(status === 'received' ? [[receipt(sourceId, { amount: '1.23' }), 'e'], [receipt(sourceId, { received: false }), 'w']] : [[receipt(sourceId), 'c'], [receipt(sourceId, { date: `${Number(item.today.slice(0, 4)) + 1}${item.today.slice(4)}` }), 'p']])];
      for (const [intent, op] of tries) {
        const done = plan(raw, intent, { ...env, op }); assert.equal(done.ok, true, `${item.id} ${sourceId} ${op} ${JSON.stringify(done.problem)}`);
        assert.deepEqual(newProblems(raw, done.snapshot), [], `${item.id} ${sourceId} ${op}`); assert.deepEqual(lostFrom(raw, done.snapshot, done.intent), [], `${item.id} ${sourceId} ${op}`);
        const seen = look(done.snapshot); if (done.effect.cash.after !== null) assert.equal(seen.cash, done.effect.cash.after); assert.equal(seen.projected, done.effect.receipt.projected.after);
        const back = plan(done.snapshot, { kind: 'undo', id: done.revision.id }, { ...env, now: env.now + 5, op: `${op}2` }); assert.equal(back.ok, true, `${item.id} ${sourceId} ${op} 撤销 ${JSON.stringify(back.problem)}`); assert.deepEqual(look(back.snapshot), look(raw), `${item.id} ${sourceId} ${op}`); ran += 1;
      }
    }
  }
  assert.ok(ran > 60, String(ran));
});
