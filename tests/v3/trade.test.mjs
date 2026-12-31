/* F1：买卖证券、更早的历史、持仓设置与期初成本。全部用合成账本，期望值都是手算的 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { newProblems } = await import('../../src/storage/ledger-check.js');
const { openLedger, sellableOn, rateFor } = await import('../../src/selectors/read-model.js');
const { companyProfile } = await import('../../src/selectors/company.js');
const { createLedger } = await import('../../src/commands/ledger.js');
const { seenOf } = await import('../../src/commands/plan.js');
const { shownCost } = await import('../../src/commands/holding.js');

const YANGTZE = '600900.SH'; const TENCENT = '00700.HK';
const base = SAMPLES.find((item) => item.id === 'missing-cost');
const trade = (values = {}) => ({ kind: 'trade', values: { date: '2026-08-18', symbol: YANGTZE, side: 'buy', shares: '100', price: '20', fxRate: '', feeCny: '', bucket: 'core', note: '', ...values } });
const setting = (id, values) => ({ kind: 'holding', id, values });
const facts = ({ ledgerInfo, revisions, dailySnapshots, yearlyHoldings, rates, quotes, recordTombstones, nextId, ...rest }) => ({ ...rest, holdings: rest.holdings.map(({ updatedAt, ...item }) => item), dividendLedger: rest.dividendLedger.map(({ updatedAt, ...item }) => item) });

async function start({ change = (own) => own, sample = base } = {}) {
  const own = change(JSON.parse(sampleRaw(sample)));
  const today = new Date(`${sample.today}T04:00:00`); const env = { market: sample.market || null, today, now: today.getTime() };
  const store = createLedgerStore({ backend: createMemoryBackend(), readLegacy: () => JSON.stringify(own) });
  const ledger = createLedger({ store, env: () => env, pause: async () => {} }); assert.equal((await ledger.open()).status, 'ok');
  let step = 0;
  const run = async (intent) => { const answer = await ledger.submit(intent, { op: `s${step += 1}` }); assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  return { ledger, run, view: () => openLedger(ledger.text, { ...env, supported: ledger.supported }).view };
}
/* missing-cost：长江电力期初 800 股没有成本，另有一笔买入 200 股 */
const opened = async () => { const it = await start(); const start0 = it.view(); return { ...it, first: start0.holdings.find((item) => item.symbol === YANGTZE), bought: start0.trades.find((item) => item.symbol === YANGTZE) }; };

test('补录期初成本：整仓成本、浮动盈亏都算出来，现金和股数不动；撤销后原样', async () => {
  const { ledger, run, view, first, bought } = await opened(); const past = facts(ledger.snapshot);
  assert.deepEqual([first.costCoverage, first.shares, bought.shares], ['partial', 1000, 200]);
  const saved = await run(setting(YANGTZE, { cost: '24.8', costKind: 'opening' }));
  const own = view().holdings.find((item) => item.symbol === YANGTZE); const cost = 800 * 24.8 - bought.cashImpactCny;
  assert.equal(own.costCoverage, 'complete'); assert.ok(Math.abs(own.averageCostCny - cost / 1000) < 0.0051); assert.ok(Math.abs(own.unrealizedPnlCny - (own.marketValueCny - cost)) < 0.011);
  assert.equal(own.shares, 1000); assert.equal(saved.effect.cash.delta, null); assert.deepEqual(saved.effect.symbols[0].shares, [1000, 1000]); assert.equal(saved.effect.symbols[0].unrealizedCny[0], null); assert.equal(saved.effect.symbols[0].unrealizedCny[1], own.unrealizedPnlCny);
  assert.equal(companyProfile(view(), YANGTZE).complete, true); assert.equal(ledger.revisions().at(-1).family, 'holdings');
  const back = await ledger.undo(saved.revision.id); assert.equal(back.ok, true, JSON.stringify(back)); assert.deepEqual(facts(ledger.snapshot), past);
  assert.equal((await ledger.undo(back.revision.id)).ok, true); assert.equal(view().holdings.find((item) => item.symbol === YANGTZE).costCoverage, 'complete');
});

test('照券商的平均成本填，反推出期初成本；以后再买，成本接着算对', async () => {
  const { ledger, run, view, bought } = await opened();
  await run(setting(YANGTZE, { cost: '25', costKind: 'average' }));
  const price = (25 * 1000 + bought.cashImpactCny) / 800; const own = ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE);
  assert.ok(Math.abs(own.openingCost.price - price) < 1e-6); assert.ok(Math.abs(view().holdings.find((item) => item.symbol === YANGTZE).averageCostCny - 25) < 0.0051);
  await run(trade({ shares: '1000', price: '27' })); assert.ok(Math.abs(view().holdings.find((item) => item.symbol === YANGTZE).averageCostCny - 26) < 0.0051);
  // 平均成本填得比后来买入的还低到期初要倒贴，不可能
  assert.equal(ledger.preview(setting(YANGTZE, { cost: '0.5', costKind: 'average' })).problem.code, 'cost-too-low');
});

test('有了期初成本，卖出的盈亏按平均成本算；没有成本时先卖的仍是没成本的', async () => {
  const { run, view, bought } = await opened(); await run(setting(YANGTZE, { cost: '20', costKind: 'opening' }));
  const average = (800 * 20 - bought.cashImpactCny) / 1000; const sold = await run(trade({ side: 'sell', shares: '500', price: '30', feeCny: '10' }));
  assert.ok(Math.abs(sold.effect.symbols[0].realizedCny[1] - (500 * 30 - 10 - 500 * average)) < 0.02); assert.equal(sold.effect.symbols[0].realizedComplete, true);
  const profile = companyProfile(view(), YANGTZE); assert.ok(Math.abs(profile.trades.at(-1).profitCny - sold.effect.symbols[0].realizedCny[1]) < 0.02); assert.ok(Math.abs(view().years.at(0).tradePnlCny - sold.effect.symbols[0].realizedCny[1]) < 0.02);
});

test('补记起点以前的买卖：持股、现金、派息都不变，说明成本；补齐以前不拿来算', async () => {
  const { ledger, run, view } = await opened(); const before = view(); const past = facts(ledger.snapshot);
  const one = await run(trade({ date: '2025-06-01', shares: '1000', price: '20', feeCny: '10' }));
  assert.equal(one.effect.early, '2026-01-01'); assert.deepEqual(one.effect.symbols[0].shares, [1000, 1000]); assert.equal(one.effect.dividends.length, 0);
  assert.equal(view().holdings.find((item) => item.symbol === YANGTZE).costCoverage, 'partial'); assert.deepEqual(view().earlyGaps, [{ symbol: YANGTZE, opening: 800, recorded: 1000 }]);
  await run(trade({ date: '2025-09-01', side: 'sell', shares: '200', price: '25' }));
  const now = view(); const own = now.holdings.find((item) => item.symbol === YANGTZE); assert.equal(own.costCoverage, 'complete'); assert.equal(own.shares, 1000); assert.deepEqual(now.earlyGaps, []);
  // 期初 800 股的成本是 20010 × 0.8，那 200 股赚了 5000 − 4002
  assert.ok(Math.abs(now.openings[0].costCny - 16008) < 0.01); assert.ok(Math.abs(companyProfile(now, YANGTZE).realizedCny - 998) < 0.02); assert.equal(now.openingDate, '2026-01-01');
  assert.deepEqual([now.totals.netCny, now.dividends.projectedCny, now.dividends.dueCny], [before.totals.netCny, before.dividends.projectedCny, before.dividends.dueCny]);
  assert.deepEqual(companyProfile(now, YANGTZE).trades.map((item) => item.label), ['首次买入', '卖出', '买入']);
  for (const item of [...ledger.revisions()].reverse()) assert.equal((await ledger.undo(item.id)).ok, true); assert.deepEqual(facts(ledger.snapshot), past);
});

test('填了现金的账，补更早的买卖不动余额，删除、改期、撤销也不动', async () => {
  const { ledger, run } = await start({ change: (own) => ({ ...own, currentCashCny: 5000, currentCashAsOfDate: '2025-01-01' }) }); const cash = ledger.snapshot.currentCashCny;
  const one = await run(trade({ date: '2025-06-01' })); assert.deepEqual([one.effect.cash.delta, ledger.snapshot.currentCashCny], [0, cash]);
  const record = ledger.find('trades', one.revision.recordId); await run({ kind: 'trade', id: record.id, seen: seenOf(record), values: { ...record, date: '2025-07-01', price: '30' } }); assert.equal(ledger.snapshot.currentCashCny, cash);
  const own = ledger.find('trades', record.id); const moved = await run({ kind: 'trade', id: own.id, seen: seenOf(own), values: { ...own, date: '2026-02-01' } }); assert.equal(moved.effect.cash.delta, -3000);
  await ledger.undo(moved.revision.id); assert.equal(ledger.snapshot.currentCashCny, cash); await ledger.remove('trades', own.id); assert.equal(ledger.snapshot.currentCashCny, cash);
});

test('持仓设置：税率、每股分红、归仓各改各的；清空税率回到没填；没改就不存', async () => {
  const { ledger, run, view } = await start(); const saved = await run(setting(YANGTZE, { taxRate: '10', bucket: 'income' })); const raw = () => ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE);
  assert.deepEqual([raw().taxRateOverride, raw().bucket], ['10', 'income']); assert.equal(ledger.preview(setting(YANGTZE, { taxRate: '10' })).problem.code, 'unchanged'); assert.equal(ledger.preview(setting(YANGTZE, { taxRate: '120' })).problem.code, 'rate-too-large');
  const more = await run(setting(YANGTZE, { perShare: '1.2' })); assert.deepEqual([raw().dividendPerShareTtmOverride, raw().dividendPerShareTtmOverrideTouched], ['1.2', true]); assert.ok(Math.abs(view().holdings.find((item) => item.symbol === YANGTZE).annualDividendCny - 1000 * 1.2 * 0.9) < 0.011);
  assert.equal((await ledger.undo(saved.revision.id)).problem.code, 'later-change'); for (const item of [more, saved]) { const back = await ledger.undo(item.revision.id); assert.equal(back.ok, true, JSON.stringify(back)); } assert.deepEqual([raw().taxRateOverride, raw().bucket], ['0', 'core']);
  await run(setting(YANGTZE, { taxRate: '5' })); await run(setting(YANGTZE, { taxRate: '' })); assert.equal(raw().taxRateOverride, '');
});

test('设置之后又记了换仓的买入：撤销设置只退回自己改的那一项', async () => {
  const { ledger, run } = await start(); const saved = await run(setting(YANGTZE, { taxRate: '10' })); await run({ ...trade({ bucket: 'income' }), moveBucket: true });
  assert.equal((await ledger.undo(saved.revision.id)).ok, true); const own = ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE); assert.deepEqual([own.taxRateOverride, own.bucket], ['0', 'income']);
});

test('更正期初股数：持股跟着变，改到不够卖时拦下', async () => {
  const { ledger, run, view } = await start(); const past = facts(ledger.snapshot); const saved = await run(setting(YANGTZE, { opening: '900' })); assert.equal(view().holdings.find((item) => item.symbol === YANGTZE).shares, 1100); await ledger.undo(saved.revision.id); assert.deepEqual(facts(ledger.snapshot), past);
  await run(trade({ side: 'sell', shares: '900' })); const bad = ledger.preview(setting(YANGTZE, { opening: '600' })); assert.deepEqual([bad.problem.code, bad.problem.shares], ['oversold', 100]);
});

test('几只一起补成本：各留一条修订，可以单独撤；外币按起点那天的汇率', async () => {
  const change = (own) => ({ ...own, holdings: [...own.holdings, { localId: 9, symbol: TENCENT, quantity: 100, bucket: 'core', taxRateOverride: '20' }], dailySnapshots: [...(own.dailySnapshots || []), { date: '2026-01-01', netCny: 1000, totalMarketValueCny: 1000, liabilityCny: 0, rates: { CNY: 1, HKD: 0.9, USD: 7 }, holdings: [] }] });
  const { ledger, view } = await start({ change }); const answer = await ledger.submit({ kind: 'costs', list: [{ id: YANGTZE, values: { cost: '24', costKind: 'opening' } }, { id: TENCENT, values: { cost: '400' } }] }, { op: 'all' });
  assert.equal(answer.ok, true, JSON.stringify(answer)); assert.deepEqual(answer.revisions.map((item) => [item.recordId, item.effect.symbols.length]), [[YANGTZE, 1], [TENCENT, 1]]);
  const own = () => view().holdings.find((item) => item.symbol === TENCENT); assert.equal(own().averageCostCny, 360); assert.equal(ledger.snapshot.holdings.find((item) => item.symbol === TENCENT).taxRateOverride, '20');
  assert.equal((await ledger.submit({ kind: 'costs', list: [] }, { op: 'all' })).repeated, true); await ledger.undo(answer.revisions[1].id); assert.equal(own().averageCostCny, null); assert.equal(view().holdings.find((item) => item.symbol === YANGTZE).costCoverage, 'complete');
});

test('清仓、再买、撤销之后，税率、归仓和期初成本都还在，仍是同一份档案', async () => {
  const { ledger, run, view } = await start(); await run(setting(YANGTZE, { cost: '20', costKind: 'opening', taxRate: '10' })); const kept = () => { const { taxRateOverride, openingCost } = ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE); return { taxRateOverride, openingCost }; }; const own = structuredClone(kept());
  await run(trade({ side: 'sell', shares: '1000', price: '30' })); const closed = companyProfile(view(), YANGTZE); assert.equal(closed.held, false); assert.equal(closed.complete, true); assert.deepEqual(kept(), own);
  const again = await run(trade({ shares: '300', price: '28' })); assert.deepEqual(kept(), own); const profile = companyProfile(view(), YANGTZE); assert.deepEqual([profile.held, profile.trades.at(-1).label, profile.realizedCny], [true, '再次买入', closed.realizedCny]); assert.ok(Math.abs(profile.holding.averageCostCny - 28) < 0.0051);
  await ledger.undo(again.revision.id); assert.deepEqual(kept(), own); assert.equal(companyProfile(view(), YANGTZE).held, false);
});

test('存储校验：期初成本写坏了报出来，不会存进去', () => {
  const own = upgradeSnapshot(JSON.parse(sampleRaw(base))); const bad = structuredClone(own); bad.holdings[0].openingCost = { price: 0, fxRate: 1, currency: 'CNY' };
  assert.deepEqual(newProblems(own, bad).map((item) => item.field), ['openingCost/price']); bad.holdings[0].openingCost = 'x'; assert.deepEqual(newProblems(own, bad).map((item) => item.field), ['openingCost']);
});

test('全部卖出填的股数：后面已经卖过的要扣掉，后来才买的不能提前卖，更正旧单先当它不在', async () => {
  const { run, view } = await start(); const sold = await run(trade({ date: '2026-08-10', side: 'sell', shares: '300' })); await run(trade({ date: '2026-08-15', shares: '500' })); view();
  assert.deepEqual([sellableOn(YANGTZE, '2026-08-18'), sellableOn(YANGTZE, '2026-08-05'), sellableOn(YANGTZE, '2026-08-10'), sellableOn(YANGTZE, '2026-08-10', sold.revision.recordId), sellableOn('000001.SZ', '2026-08-18')], [1200, 700, 700, 1000, 0]);
});

test('某一天的汇率：有当天的用当天，没有就用之前最近的并说明是哪天，再早就没有', async () => {
  const change = (own) => ({ ...own, dailySnapshots: ['2026-08-03', '2026-08-07'].map((date, index) => ({ date, netCny: 1, totalMarketValueCny: 1, liabilityCny: 0, rates: { CNY: 1, HKD: 0.9 + index / 100, USD: 7 }, holdings: [] })) }); const { view } = await start({ change }); view();
  assert.deepEqual([rateFor('HKD', '2026-08-07'), rateFor('HKD', '2026-08-05'), rateFor('HKD', '2020-01-02')], [{ value: 0.91, on: '2026-08-07' }, { value: 0.9, on: '2026-08-03' }, null]);
});

test('设置改过的归仓，后来又被一笔买入换走：不能直接撤回去盖掉', async () => {
  const { ledger, run } = await start(); const saved = await run(setting(YANGTZE, { bucket: 'income' })); await run({ ...trade({ bucket: 'core' }), moveBucket: true }); const back = await ledger.undo(saved.revision.id);
  assert.deepEqual([back.ok, back.problem?.code, ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE).bucket], [false, 'later-change', 'core']);
});

/* ── F1 首轮验收 ── */
const rowOf = (view, symbol = YANGTZE) => view().holdings.find((item) => item.symbol === symbol);
const sums = (view, symbol) => { const { shares, averageCostCny, unrealizedPnlCny } = rowOf(view, symbol); return [shares, averageCostCny, unrealizedPnlCny]; };
test('期初股数和平均成本一起改、先改哪个都一样：平均 22、浮盈 7,980；试算、保存一致，撤销退回', async () => {
  const together = await start(); const past = facts(together.ledger.snapshot); const both = setting(YANGTZE, { opening: '1000', cost: '22', costKind: 'average' }); const shown = together.ledger.preview(both).effect.symbols[0];
  assert.deepEqual([shown.shares[1], shown.averageCostCny[1], shown.unrealizedCny[1]], [1200, 22, 7980]); const saved = await together.run(both); assert.deepEqual(sums(together.view), [1200, 22, 7980]); assert.equal(together.ledger.preview(both).problem.code, 'unchanged');
  assert.ok(Math.abs(together.ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE).openingCost.price - 21.44) < 1e-9); assert.equal((await together.ledger.undo(saved.revision.id)).ok, true); assert.deepEqual(facts(together.ledger.snapshot), past);
  for (const steps of [[{ opening: '1000' }, { cost: '22', costKind: 'average' }], [{ cost: '22', costKind: 'average' }, { opening: '1000' }]]) { const { run, view, ledger } = await start(); const cash = view().totals.cashCny; const done = []; for (const step of steps) done.push(await run(setting(YANGTZE, step))); assert.deepEqual([...sums(view), view().totals.cashCny], [1200, 22, 7980, cash]); for (const item of done.reverse()) await ledger.undo(item.revision.id); assert.deepEqual(facts(ledger.snapshot), past); }
});

test('只更正期初股数：照期初成本填的，每股不变；填平均成本以后又买过的，也只留期初每股', async () => {
  const own = await start(); await own.run(setting(YANGTZE, { cost: '20', costKind: 'opening' })); await own.run(setting(YANGTZE, { opening: '1000' })); assert.equal(rowOf(own.view).averageCostCny, 20.8);
  const later = await start(); await later.run(setting(YANGTZE, { cost: '22', costKind: 'average' })); await later.run(trade({ shares: '100', price: '30' })); await later.run(setting(YANGTZE, { opening: '1000' })); const { openingCost } = later.ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE); assert.ok(Math.abs(openingCost.price - 21.3) < 1e-9);
  const asked = await start(); await asked.run(setting(YANGTZE, { cost: '22', costKind: 'average' })); await asked.run(setting(YANGTZE, { opening: '1000', costKind: 'opening' })); assert.ok(Math.abs(asked.ledger.snapshot.holdings.find((item) => item.symbol === YANGTZE).openingCost.price - 21.3) < 1e-9);
  // 表单上那一格跟着正在改的股数走，和试算是同一个数
  await own.run(setting(YANGTZE, { opening: '800' })); own.view(); assert.deepEqual([shownCost(own.ledger.snapshot, YANGTZE, 'average', '1000'), shownCost(own.ledger.snapshot, YANGTZE, 'average', '1,0x'), shownCost(own.ledger.snapshot, YANGTZE, 'opening', '1000')], ['20.8', '20.96', '20']);
});

test('外币持仓一起改股数、平均成本和汇率，结果和分开改相同', async () => {
  const change = (own) => ({ ...own, holdings: [...own.holdings, { localId: 9, symbol: TENCENT, quantity: 100, bucket: 'core', taxRateOverride: '20' }], trades: [...own.trades, { id: 'hk1', date: '2026-03-02', symbol: TENCENT, side: 'buy', shares: 100, price: 500, currency: 'HKD', fxRate: 0.92, feeCny: 0, bucket: 'core', createdAt: '2026-03-02T00:00:00Z' }] });
  const one = await start({ change }); await one.run(setting(TENCENT, { opening: '300', cost: '425', costKind: 'average', costRate: '0.9' })); const { openingCost } = one.ledger.snapshot.holdings.find((item) => item.symbol === TENCENT); assert.ok(Math.abs(openingCost.price - 400) < 1e-6);
  const two = await start({ change }); await two.run(setting(TENCENT, { opening: '300' })); await two.run(setting(TENCENT, { cost: '425', costKind: 'average', costRate: '0.9' })); assert.deepEqual(sums(one.view, TENCENT), sums(two.view, TENCENT)); assert.equal(rowOf(one.view, TENCENT).averageCostCny, (300 * 400 * 0.9 + 100 * 500 * 0.92) / 400);
});

const story = async () => { const it = await start(); const buy = await it.run(trade({ date: '2025-06-01', shares: '1000', price: '20' })); const sell = await it.run(trade({ date: '2025-09-01', side: 'sell', shares: '200', price: '25' })); return { ...it, buy, sell }; };
const retry = (ledger, id, values) => { const own = ledger.find('trades', id); return { kind: 'trade', id, seen: seenOf(own), values: { ...own, ...values } }; };
test('更早的历史已经对上以后：改期、改少、换证券、删除、补记，凡是会卖超的都拦下，原账和成本不动', async () => {
  const { ledger, view, buy, sell } = await story(); const text = ledger.text; const id = buy.revision.recordId; assert.equal(rowOf(view).averageCostCny, 20.96);
  for (const [name, intent, short] of [['改期', retry(ledger, id, { date: '2025-10-01' }), 200], ['改少', retry(ledger, id, { shares: '150' }), 50], ['换证券', retry(ledger, id, { symbol: TENCENT, currency: 'HKD', fxRate: '0.9' }), 200], ['改到起点以后', retry(ledger, id, { date: '2026-02-01' }), 200], ['删除', { kind: 'remove', family: 'trades', id }, 200], ['卖出提前', retry(ledger, sell.revision.recordId, { date: '2025-05-01' }), 200]]) {
    const { ok, problem } = ledger.preview(intent); assert.deepEqual([ok, problem?.code, problem?.date, problem?.shares], [false, 'oversold', name === '卖出提前' ? '2025-05-01' : '2025-09-01', short], name); assert.equal((await ledger.submit(intent, { op: `bad-${name}` })).ok, false, name); assert.equal(ledger.text, text, name);
  }
  assert.deepEqual([ledger.preview(trade({ date: '2025-05-01', side: 'sell', shares: '100' })).problem.shares, (await ledger.undo(buy.revision.id)).problem.code, ledger.text === text, rowOf(view).averageCostCny], [100, 'oversold', true, 20.96]);
  // 不会卖超的更正照常
  assert.equal(ledger.preview(retry(ledger, id, { date: '2025-07-01', price: '21' })).ok, true); assert.equal(ledger.preview({ kind: 'remove', family: 'trades', id: sell.revision.recordId }).ok, true);
});

test('更早的历史还没补齐：先记卖出、只补一部分、改残缺的，都不拦；补齐以后照样算出成本，能一步步撤回去', async () => {
  const { ledger, run, view } = await start(); const past = facts(ledger.snapshot); const sell = await run(trade({ date: '2025-09-01', side: 'sell', shares: '200', price: '25' })); await run(retry(ledger, sell.revision.recordId, { date: '2025-09-02' }));
  await run(trade({ date: '2025-06-01', shares: '1000', price: '20' })); assert.equal(rowOf(view).averageCostCny, 20.96); for (const item of [...ledger.revisions()].reverse()) assert.equal((await ledger.undo(item.id)).ok, true); assert.deepEqual(facts(ledger.snapshot), past);
  const part = await start(); const some = await part.run(trade({ date: '2025-06-01', shares: '300' })); await part.run(trade({ date: '2025-08-01', side: 'sell', shares: '400' })); assert.equal(part.ledger.preview(retry(part.ledger, some.revision.recordId, { date: '2025-08-20' })).ok, true);
  // 期初成本填过、已经没有缺口的，更正照样拦，补记照样不拦
  const filled = await start(); await filled.run(setting(YANGTZE, { cost: '20', costKind: 'opening' })); const first = await filled.run(trade({ date: '2025-06-01', shares: '500' })); await filled.run(trade({ date: '2025-09-01', side: 'sell', shares: '200' })); assert.equal(filled.ledger.preview(retry(filled.ledger, first.revision.recordId, { date: '2025-10-01' })).problem.code, 'oversold'); assert.equal(filled.ledger.preview(trade({ date: '2025-05-01', side: 'sell', shares: '100' })).ok, true);
});

test('开始记账以前的“全部”：只看那时候的买卖，期初股数不能提前卖', async () => {
  const { run, view } = await start(); view(); assert.equal(sellableOn(YANGTZE, '2025-09-01'), 0); await run(trade({ date: '2025-06-01', shares: '1000' })); view();
  assert.deepEqual(['2025-05-01', '2025-06-01', '2025-09-01', '2026-01-01'].map((date) => sellableOn(YANGTZE, date)), [0, 1000, 1000, 800]); const sold = await run(trade({ date: '2025-10-01', side: 'sell', shares: '200' })); view();
  assert.deepEqual([sellableOn(YANGTZE, '2025-09-01'), sellableOn(YANGTZE, '2025-12-31'), sellableOn(YANGTZE, '2025-10-01', sold.revision.recordId), sellableOn(YANGTZE, '2026-08-18')], [800, 800, 1000, 1000]);
});
