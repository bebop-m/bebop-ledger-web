/* F1：手动补录派息，以及数据源后来收录同一次时只留一笔。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { waitingOf } = await import('../../src/selectors/dividends.js');
const { createLedger } = await import('../../src/commands/ledger.js');
const { settlePortfolio } = await import('../../scripts/settle_private_portfolio.mjs');

const DAQIN = '601006.SH'; const YANGTZE = '600900.SH';
const base = SAMPLES.find((item) => item.id === 'normal');
const pay = (values = {}) => ({ kind: 'payout', values: { symbol: DAQIN, date: '2026-08-07', amount: '600', ...values } });
const notice = (symbol, exDate, amountPerShare, more = {}) => ({ symbol, exDate, amountPerShare, currency: 'CNY', source: 'eastmoney', status: 'paid', sourceId: `${symbol}|${exDate}|${amountPerShare}|${more.currency || 'CNY'}`, ...more });
/* 行情里多收录几次派息 */
const listed = (...events) => { const market = structuredClone(base.market); events.forEach((event) => { const quote = market.quotes[event.symbol]; quote.dividends = [...quote.dividends.filter((item) => item.exDate !== event.exDate), ...quote.dividends.filter((item) => item.exDate === event.exDate), event]; quote.dividendUpdatedAt = '2026-08-18T02:00:00Z'; }); return market; };

async function start({ change = (own) => own, day = base.today } = {}) {
  const at = { market: base.market, day }; const own = change(JSON.parse(sampleRaw(base))); const backend = createMemoryBackend();
  const env = () => { const today = new Date(`${at.day}T04:00:00`); return { market: at.market, today, now: today.getTime() }; };
  const make = () => createLedger({ store: createLedgerStore({ backend, readLegacy: () => JSON.stringify(own) }), env, pause: async () => {} });
  const ledger = make(); assert.equal((await ledger.open()).status, 'ok'); let step = 0;
  const run = async (intent) => { const tried = ledger.preview(intent); const answer = await ledger.submit(intent, { op: `p${step += 1}`, shown: tried.effect }); assert.equal(answer.ok, true, JSON.stringify(answer)); assert.deepEqual(answer.revision.effect, tried.effect); return answer; };
  const view = () => openLedger(ledger.text, { ...env(), supported: ledger.supported }).view;
  const of = (symbol, since = '2026-07-15') => view().dividends.items.filter((item) => item.symbol === symbol && item.exDate >= since && item.exDate <= '2026-08-18').map((item) => [item.status, item.netCny]);
  return { ledger, run, view, of, at, make };
}

test('补录只要公司、日期、金额：每股和持股自动算，现金和实收各加一次，撤销全部退回', async () => {
  const { ledger, run, view, of } = await start(); const before = view(); const saved = await run(pay()); const row = ledger.payout(saved.revision.recordId);
  assert.deepEqual([saved.revision.action, row.shares, row.amountPerShare, row.manualEntry, row.exDateFrom, saved.effect.cash.delta], ['add', 4000, 0.15, true, 'estimated', 600]);
  assert.deepEqual([view().dividends.receivedCny - before.dividends.receivedCny, view().totals.cashCny - before.totals.cashCny > 599.99, of(DAQIN)], [600, true, [['received', 600]]]);
  assert.equal((await ledger.undo(saved.revision.id)).ok, true); assert.deepEqual([view().dividends.receivedCny, view().totals.cashCny, ledger.snapshot.dividendLedger.length], [before.dividends.receivedCny, before.totals.cashCny, 11]);
});

test('数据源后来收录同一次：除权日、每股差一点、扣了税，都仍是一笔；反复打开、再改口也一样', async () => {
  for (const [name, values, event] of [
    ['一样', {}, notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' })], ['当天派付', {}, notice(DAQIN, '2026-08-07', 0.15, { payDate: '2026-08-07' })], ['每股差一点', {}, notice(DAQIN, '2026-08-05', 0.1502, { payDate: '2026-08-06' })],
    ['扣了一成税', { amount: '540' }, notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' })], ['填了税', { amount: '540', tax: '60' }, notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' })], ['填了除权日', { exDate: '2026-08-05' }, notice(DAQIN, '2026-08-06', 0.15)]
  ]) {
    const { run, view, of, at, ledger } = await start(); await run(pay(values)); const received = view().dividends.receivedCny; const paid = Number(values.amount || 600);
    at.market = listed(event); assert.deepEqual(of(DAQIN), [['received', paid]], name); assert.equal(waitingOf(view()).length, 1, name); assert.equal(view().dividends.receivedCny, received, name);
    // 再记一笔别的，存回去以后还是一笔
    await run({ kind: 'cash', values: { date: '2026-08-18', type: 'deposit', amountCny: '100', note: '' } }); assert.deepEqual(of(DAQIN), [['received', paid]], name); assert.equal(ledger.snapshot.dividendLedger.filter((item) => item.symbol === DAQIN && item.exDate >= '2026-07-15').length, 1, name);
    at.market = listed(notice(DAQIN, '2026-08-06', 0.151, { payDate: '2026-08-07' })); assert.deepEqual(of(DAQIN), [['received', paid]], `${name}，后来改口`);
  }
});

test('不是同一次的照常列出来：金额差得远、隔得太久、另一次派息', async () => {
  const { run, of, at } = await start(); await run(pay());
  at.market = listed(notice(DAQIN, '2026-08-05', 0.3, { payDate: '2026-08-06' })); assert.equal(of(DAQIN).length, 2);
  at.market = listed(notice(DAQIN, '2026-07-16', 0.15, { payDate: '2026-07-16' }), notice(DAQIN, '2026-08-06', 0.15, { payDate: '2026-08-07' })); assert.deepEqual(of(DAQIN).sort(), [['due', 600], ['received', 600]]);
});

test('两笔补录、两次公告，一对一认；同一天派两种的合着收，也认得出', async () => {
  const two = await start(); await two.run(pay({ date: '2026-07-20', amount: '400' })); await two.run(pay({ date: '2026-08-07' })); two.at.market = listed(notice(DAQIN, '2026-07-17', 0.1, { payDate: '2026-07-20' }), notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-07' })); assert.deepEqual(two.of(DAQIN).sort(), [['received', 400], ['received', 600]]);
  const both = await start(); await both.run(pay({ amount: '1000' })); both.at.market = listed(notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06', kind: 'regular' }), notice(DAQIN, '2026-08-05', 0.1, { payDate: '2026-08-06', kind: 'special' })); assert.deepEqual(both.of(DAQIN), [['received', 1000]]);
});

test('账上已有同一次待收：直接确认那一笔，不多一笔；填了除权日的认得更准', async () => {
  const { ledger, run, view, of } = await start(); const count = ledger.snapshot.dividendLedger.length;
  const saved = await run(pay({ symbol: YANGTZE, date: '2026-08-17', amount: '312' })); assert.deepEqual([saved.revision.action, saved.revision.recordId, ledger.snapshot.dividendLedger.length, of(YANGTZE), waitingOf(view()).length], ['confirm', '600900.SH|2026-07-30|0.128|CNY', count, [['received', 312]], 0]);
  await ledger.undo(saved.revision.id); const other = await run(pay({ symbol: YANGTZE, date: '2026-08-18', amount: '100', exDate: '2026-07-30' })); assert.equal(other.revision.action, 'confirm');
});

test('已经记过的同一笔不再记；确实是另一笔可以单独记，两笔都在', async () => {
  const { ledger, run, of } = await start(); await run(pay()); const again = ledger.preview(pay({ date: '2026-08-08' })); assert.deepEqual([again.problem.code, again.problem.date], ['payout-recorded', '2026-08-07']);
  await run(pay({ date: '2026-08-08', separate: true })); assert.deepEqual(of(DAQIN), [['received', 600], ['received', 600]]); assert.equal(ledger.preview(pay({ amount: '601' })).problem.code, 'payout-recorded');
});

test('外币：按到账那天的汇率折算，凭据留原币；数据源收录后仍一笔', async () => {
  const change = (own) => { own.holdings.push({ localId: 20, symbol: '00005.HK', quantity: 400, bucket: 'income', taxRateOverride: '' }); own.dailySnapshots.forEach((item) => { item.holdings = [...(item.holdings || []), { symbol: '00005.HK', shares: 400, bucket: 'income', taxRate: 0 }]; }); own.dailySnapshots = own.dailySnapshots.filter((item) => item.date !== '2026-08-07').concat({ date: '2026-08-07', netCny: 1, totalMarketValueCny: 1, liabilityCny: 0, rates: { CNY: 1, HKD: 0.91, USD: 7.1 }, holdings: [] }); return own; };
  const { ledger, run, of, at } = await start({ change }); const saved = await run(pay({ symbol: '00005.HK', amount: '320', currency: 'HKD', fxRate: '0.91' })); const row = ledger.payout(saved.revision.recordId);
  assert.deepEqual([row.netCny, row.receipt.currency, row.receipt.net, row.receipt.fxFrom, row.amountPerShare, row.bucket], [291.2, 'HKD', 320, 'day', 0.8, 'income']);
  const market = structuredClone(base.market); market.quotes['00005.HK'] = { ...market.quotes[YANGTZE], symbol: '00005.HK', currency: 'HKD', dividendUpdatedAt: '2026-08-18T02:00:00Z', dividends: [notice('00005.HK', '2026-07-16', 0.8, { currency: 'HKD', payDate: '2026-08-05' })] }; const plain = await start({ change }); plain.at.market = market; assert.deepEqual(plain.of('00005.HK', '2026-07-01').map(([status]) => status), ['due']); at.market = market; assert.deepEqual(of('00005.HK', '2026-07-01'), [['received', 291.2]]);
});

test('清仓后才到账的：按除权时的持股算，档案和旧凭据都不动', async () => {
  const { ledger, run, view } = await start(); await run({ kind: 'trade', values: { date: '2026-08-06', symbol: DAQIN, side: 'sell', shares: '4000', price: '6.5', bucket: 'income' } }); const old = structuredClone(ledger.snapshot.dividendLedger);
  const saved = await run(pay({ date: '2026-08-12' })); assert.equal(ledger.payout(saved.revision.recordId).shares, 4000); assert.equal(view().closed.find((item) => item.symbol === DAQIN).receivedAfterCny, 600); const byId = (list) => list.toSorted((a, b) => a.id.localeCompare(b.id)); assert.deepEqual(byId(ledger.snapshot.dividendLedger.filter((item) => item.id !== ledger.payout(saved.revision.recordId).id)), byId(old));
});

test('删掉补录的：数据源没收录过的，以后收录了照常待收；收录过的不再冒出来；都能撤回', async () => {
  const event = notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' });
  const lone = await start(); const a = await lone.run(pay()); const gone = await lone.ledger.remove('dividendLedger', a.revision.recordId); assert.equal(gone.ok, true, JSON.stringify(gone)); assert.deepEqual(lone.of(DAQIN), []); lone.at.market = listed(event); assert.deepEqual(lone.of(DAQIN), [['due', 600]]); assert.equal((await lone.ledger.undo(gone.revision.id)).ok, true); assert.deepEqual(lone.of(DAQIN), [['received', 600]]);
  const seen = await start(); const b = await seen.run(pay()); seen.at.market = listed(event); const dropped = await seen.ledger.remove('dividendLedger', b.revision.recordId); assert.equal(dropped.ok, true, JSON.stringify(dropped)); assert.deepEqual(seen.of(DAQIN), []); await seen.run({ kind: 'cash', values: { date: '2026-08-18', type: 'deposit', amountCny: '1' } }); assert.deepEqual(seen.of(DAQIN), []); assert.equal((await seen.ledger.undo(dropped.revision.id)).ok, true); assert.deepEqual(seen.of(DAQIN), [['received', 600]]);
});

test('更正补录的金额和日期，收录后仍是一笔；填错的各有各的说法', async () => {
  const { ledger, run, of, at } = await start(); const saved = await run(pay()); const id = saved.revision.recordId; await run({ kind: 'receipt', id, seen: ledger.seen('dividendLedger', id), values: { amount: '590', date: '2026-08-08' } }); at.market = listed(notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' })); assert.deepEqual(of(DAQIN), [['received', 590]]);
  assert.deepEqual([pay({ symbol: '' }), pay({ amount: '' }), pay({ date: '2026-08-20' }), pay({ exDate: '2026-08-10' }), pay({ symbol: '000001.SZ' })].map((intent) => ledger.preview(intent).problem.code), ['blank', 'blank', 'future', 'ex-after', 'never-held']);
});

test('云端结算也收录了同一次：账上多出的待收不显示，实收和现金不变，再结算一次也一样', async () => {
  const { ledger, run, view, of, at } = await start(); await run(pay()); const own = [view().dividends.receivedCny, view().totals.cashCny]; at.market = listed(notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' }));
  let settled = ledger.snapshot; for (const day of ['2026-08-18', '2026-08-19']) settled = settlePortfolio(structuredClone(settled), at.market, day).portfolio;
  const after = openLedger(JSON.stringify(settled), { market: at.market, today: new Date('2026-08-18T04:00:00'), supported: ledger.supported }).view; const rows = after.dividends.items.filter((item) => item.symbol === DAQIN && item.exDate >= '2026-07-15' && item.exDate <= '2026-08-18');
  assert.deepEqual(rows.map((item) => [item.status, item.netCny]), [['received', 600]]); assert.deepEqual([after.dividends.receivedCny, after.totals.cashCny], own); assert.deepEqual(of(DAQIN), [['received', 600]]);
});

test('几笔挨得很近：从最像的配起，一次公告只抵一笔；金额不同的认金额', async () => {
  const both = await start(); await both.run(pay({ date: '2026-08-08' })); await both.run(pay({ separate: true })); both.at.market = listed(notice(DAQIN, '2026-08-04', 0.15, { payDate: '2026-08-07' }), notice(DAQIN, '2026-08-03', 0.15, { payDate: '2026-08-13' })); assert.deepEqual(both.of(DAQIN), [['received', 600], ['received', 600]]);
  const one = await start(); await one.run(pay()); one.at.market = listed(notice(DAQIN, '2026-08-04', 0.16, { payDate: '2026-08-06' }), notice(DAQIN, '2026-08-05', 0.15, { payDate: '2026-08-06' })); assert.deepEqual(one.of(DAQIN).sort(), [['due', 640], ['received', 600]]);
});

test('分几笔清仓的，补录按清仓那天之前的持股算每股', async () => {
  const { ledger, run } = await start(); for (const [date, shares] of [['2026-08-03', '1000'], ['2026-08-06', '1200'], ['2026-08-06', '1800']]) await run({ kind: 'trade', values: { date, symbol: DAQIN, side: 'sell', shares, price: '6.5', bucket: 'income' } });
  const row = ledger.payout((await run(pay({ date: '2026-08-14', amount: '450' }))).revision.recordId); assert.deepEqual([row.shares, row.amountPerShare], [3000, 0.15]);
});

/* ── F1 首轮验收：同一天除权的两笔 ── */
const DAY = '2026-07-30';
const twice = (flip = false, { each = 0.04, ...more } = {}) => {
  const sample = structuredClone(base); const own = JSON.parse(sampleRaw(sample)); const book = own.state || own; const old = book.dividendLedger.find((item) => item.symbol === YANGTZE && item.exDate === DAY);
  const extra = { ...old, id: 'special', sourceId: `${YANGTZE}|${DAY}|${each}|CNY`, amountPerShare: each, netCny: each * 2500, grossCny: each * 2500, ...more }; book.dividendLedger = [...book.dividendLedger.filter((item) => item !== old), ...(flip ? [extra, old] : [old, extra])];
  const { dividends } = sample.market.quotes[YANGTZE]; const event = notice(YANGTZE, DAY, each, { payDate: more.payDate || '2026-08-17', kind: 'special' }); if (flip) dividends.unshift(event); else dividends.push(event); return { sample, own };
};
const same = async (flip, more) => {
  const { sample, own } = twice(flip, more); const it = await start({ change: () => own }); it.at.market = sample.market; const waits = () => waitingOf(it.view()).filter((item) => item.symbol === YANGTZE && item.exDate === DAY).map((item) => item.netCny).sort((a, b) => a - b);
  const facts = () => { const { totals, dividends } = it.view(); return [waits(), totals.cashCny, dividends.receivedCny, dividends.projectedCny]; }; return { ...it, waits, facts };
};
const got = (values) => pay({ symbol: YANGTZE, date: '2026-08-18', ...values });
test('同一天除权两笔：认金额、税款，不看排列先后；填不填除权日都一样，全年预计不变，撤销退回', async () => {
  for (const flip of [false, true]) for (const exDate of ['', DAY]) for (const [values, left] of [[{ amount: '100' }, [320]], [{ amount: '320' }, [100]], [{ amount: '420' }, []], [{ amount: '90', tax: '10' }, [320]], [{ amount: '288', tax: '32' }, [100]], [{ amount: '378', tax: '42' }, []], [{ amount: '290' }, [100]]]) {
    const name = JSON.stringify([flip, exDate, values]); const it = await same(flip); const before = it.facts(); assert.deepEqual(before[0], [100, 320], name); const saved = await it.run(got({ ...values, exDate })); const after = it.facts();
    assert.deepEqual([after[0], Math.round((after[1] - before[1]) * 100), Math.round((after[2] - before[2]) * 100)], [left, values.amount * 100, values.amount * 100], name); if (!values.tax && values.amount !== '290') assert.equal(after[3], before[3], name);
    assert.equal((await it.ledger.undo(saved.revision.id)).ok, true, name); assert.deepEqual(it.facts(), before, name);
  }
});

test('同一天除权两笔分两次收：第二笔不当成重复；收过的再记一次会认出来', async () => {
  for (const order of [['100', '320'], ['320', '100']]) for (const exDate of ['', DAY]) {
    const it = await same(); const before = it.facts(); const done = []; for (const amount of order) { const tried = it.ledger.preview(got({ amount, exDate })); assert.equal(tried.ok, true, JSON.stringify([order, exDate, tried.problem])); done.push(await it.run(got({ amount, exDate }))); } const after = it.facts(); assert.deepEqual([after[0], Math.round(after[1] - before[1]), after[3]], [[], 420, before[3]]);
    for (const amount of order) assert.equal(it.ledger.preview(got({ amount, exDate })).problem?.code, 'payout-recorded'); assert.equal(it.ledger.preview(got({ amount: '420', exDate: DAY })).problem?.code, 'payout-recorded'); for (const item of done.reverse()) assert.equal((await it.ledger.undo(item.revision.id)).ok, true); assert.deepEqual(it.facts(), before);
  }
  const joined = await same(); await joined.run(got({ amount: '420', exDate: DAY })); for (const amount of ['100', '320', '420']) assert.equal(joined.ledger.preview(got({ amount, exDate: DAY })).problem?.code, 'payout-recorded', amount);
  // 数据源只列了一笔、已经收了，同一天另一笔差得远的不算重复；金额差不多的仍算
  const lone = await start(); await lone.run(got({ amount: '320' })); assert.deepEqual([lone.ledger.preview(got({ amount: '100', exDate: DAY })).ok, lone.ledger.preview(got({ amount: '288', exDate: DAY })).problem?.code], [true, 'payout-recorded']);
});

test('合着收的：云端再结算两次、行情反复打开、别的记账存回去，都不多出一笔；删掉再撤回也一样', async () => {
  for (const exDate of ['', DAY]) {
    const it = await same(); const saved = await it.run(got({ amount: '420', exDate })); const after = it.facts(); assert.equal(it.ledger.payout(saved.revision.recordId).exDate, DAY);
    let settled = it.ledger.snapshot; for (const day of ['2026-08-18', '2026-08-19']) settled = settlePortfolio(structuredClone(settled), it.at.market, day).portfolio; const cloud = openLedger(JSON.stringify(settled), { market: it.at.market, today: new Date('2026-08-18T04:00:00'), supported: it.ledger.supported }).view;
    assert.deepEqual([waitingOf(cloud).filter((item) => item.symbol === YANGTZE && item.exDate === DAY).length, cloud.totals.cashCny, cloud.dividends.receivedCny, cloud.dividends.projectedCny], [0, after[1], after[2], after[3]]);
    await it.run({ kind: 'cash', values: { date: '2026-08-18', type: 'deposit', amountCny: '1', note: '' } }); assert.deepEqual(it.waits(), []);
    const gone = await it.ledger.remove('dividendLedger', saved.revision.recordId); assert.equal(gone.ok, true, JSON.stringify(gone)); assert.equal((await it.ledger.undo(gone.revision.id)).ok, true); assert.deepEqual([it.waits(), it.view().dividends.receivedCny], [[], after[2]]);
  }
});

test('同一天除权两笔：都不太像时取金额最接近的，不留下重复的待收；派付日不同也不看先后', async () => {
  for (const flip of [false, true]) {
    const low = await same(flip); await low.run(got({ amount: '55', exDate: DAY })); assert.deepEqual(low.waits(), [320]); const high = await same(flip); await high.run(got({ amount: '600', exDate: DAY })); assert.deepEqual(high.waits(), []);
    const apart = await same(flip, { payDate: '2026-08-18' }); await apart.run(got({ amount: '420' })); assert.deepEqual(apart.waits(), []);
  }
});

test('同一天除权两笔、折合人民币差不多：收的是哪种币就认哪一笔', async () => {
  const symbol = '00005.HK'; const change = (own) => { own.holdings.push({ localId: 20, symbol, quantity: 1000, bucket: 'income', taxRateOverride: '' }); own.dailySnapshots.forEach((item) => { item.holdings = [...(item.holdings || []), { symbol, shares: 1000, bucket: 'income', taxRate: 0 }]; }); return own; };
  // 0.5 港元约合 0.457 元，另一笔派 0.48 元。到手 460 元人民币，金额离港元那笔更近，币种是人民币那笔
  for (const flip of [false, true]) {
    const it = await start({ change }); const market = structuredClone(base.market); const events = [notice(symbol, DAY, 0.5, { currency: 'HKD', payDate: '2026-08-14' }), notice(symbol, DAY, 0.48, { currency: 'CNY', payDate: '2026-08-14' })];
    market.quotes[symbol] = { ...market.quotes[YANGTZE], symbol, currency: 'HKD', dividends: flip ? events.reverse() : events }; it.at.market = market; const left = () => waitingOf(it.view()).filter((item) => item.symbol === symbol).map((item) => item.currency).sort();
    assert.deepEqual(left(), ['CNY', 'HKD']); await it.run(pay({ symbol, date: '2026-08-14', exDate: DAY, currency: 'CNY', amount: '460' })); assert.deepEqual(left(), ['HKD']);
  }
});

test('同一天除权两笔：填了除权日只在那天里找；派付日隔得远的不算合着收；扣过税的合计也认得出', async () => {
  for (const flip of [false, true]) {
    // 08-03 另有一笔 125 元，比 07-30 的 100 元更接近到账的 120 元，但除权日写明了是 07-30
    const near = await same(flip); near.at.market.quotes[YANGTZE].dividends.push(notice(YANGTZE, '2026-08-03', 0.05, { payDate: '2026-08-17' })); await near.run(got({ amount: '120', exDate: DAY })); assert.deepEqual([near.waits(), waitingOf(near.view()).some((item) => item.exDate === '2026-08-03')], [[320], true]);
    const open = (it) => it.view().dividends.items.filter((item) => item.symbol === YANGTZE && item.exDate === DAY && item.status !== 'received').length; const far = await same(flip, { payDate: '2026-10-20' }); assert.equal(open(far), 2); await far.run(got({ amount: '420' })); assert.equal(open(far), 2);
    const taxed = await same(flip, { each: 0.01 }); await taxed.run({ kind: 'holding', id: YANGTZE, values: { taxRate: '10' } }); await taxed.run(got({ amount: '310.5' })); assert.deepEqual(taxed.waits(), []);
    // 320 和 250 分别收过，再按合计 570 记一次，是重复
    const total = await same(flip, { each: 0.1 }); for (const amount of ['320', '250']) await total.run(got({ amount, exDate: DAY })); assert.equal(total.ledger.preview(got({ amount: '570', exDate: DAY })).problem?.code, 'payout-recorded');
  }
});
