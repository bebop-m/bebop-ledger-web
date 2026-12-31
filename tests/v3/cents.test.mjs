/* 成交单按整笔结算，和“股数 × 单价 × 汇率”差一分时，现金轨迹用实际结算额。全部是合成的，答案手算。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSnapshot, previewOf } from './sync-kit.mjs';

const symbol = '699991.SH'; const code = '00700.HK';
const shot = (date, cash, shares, extra = 0) => ({ date, holdings: shares ? [{ symbol, shares }] : [], totalMarketValueCny: shares * 10, cashCny: cash, liabilityCny: 0, cashModelActive: true, netCny: Math.round((cash + shares * 10 + extra) * 100) / 100, rates: { CNY: 1, HKD: 0.9 } });
const trade = (id, date, shares, tracked, more = {}) => ({ id, symbol, side: 'buy', shares, price: 10.005, currency: 'CNY', fxRate: 1, feeCny: 0, date, bucket: 'core', note: '', createdAt: `${date}T06:00:00.000Z`, updatedAt: `${date}T06:00:00.000Z`, cashTrackedCny: tracked, ...more });
/* 三笔各 101 股，算出来是 1,010.51（1,010.505 进一分），成交单写 1,010.50。期初 10,000，三笔以后是 6,968.50 */
const book = (tracked, last) => ({ ...blankSnapshot('lg_synthetic_cents'), currentCashCny: last, currentCashAsOfDate: '2026-06-01', positionOpeningDate: '2026-06-01', holdings: [{ symbol, quantity: 0, bucket: 'core', localId: 1 }], trades: [trade('t1', '2026-06-02', 101, tracked), trade('t2', '2026-06-03', 101, tracked), trade('t3', '2026-06-04', 101, tracked)],
  dailySnapshots: [shot('2026-06-01', 10000, 0), shot('2026-06-02', 10000 + (last - 10000) / 3, 101), shot('2026-06-03', 10000 + (last - 10000) / 3 * 2, 202), shot('2026-06-04', last, 303), shot('2026-06-05', last, 303)] });
const market = { generatedAt: '2026-06-08T08:30:00.000Z', fxRates: { CNY: 1, HKD: 0.9, USD: 7 }, quotes: { [symbol]: { symbol, name: '合成公司', price: 10, currency: 'CNY', previousClose: 10, asOf: '2026-06-08' } } };
const cashIn = (snapshot) => { const view = previewOf(snapshot, { market, today: new Date('2026-06-08T17:00:00') }); const range = view.history.ranges.find((item) => item.id === 'week'); return (range.reasons || []).filter((item) => item.code.startsWith('cash')); };

test('三笔都差一分：用成交单的数，对得上，不请人核对', () => { assert.deepEqual(cashIn(book(-1010.5, 6968.5)), []); });
test('对照：真的少了钱、差得不止一分、方向相反的，照样要核对', () => {
  assert.equal(cashIn(book(-1010.5, 6968)).length, 1, '余额少了五毛'); assert.equal(cashIn(book(-1010.4, 6968.8)).length, 1, '每笔差一毛'); assert.equal(cashIn(book(1010.5, 13031.5)).length, 1, '方向反了');
});

/* ── 同一天反向成交、打新卖出费用：从记下到存取、合并、结算，费用一分不少 ── */
const { payoutId } = await import('../../src/commands/receipt.js'); const { plan } = await import('../../src/commands/plan.js'); const { mergeBooks } = await import('../../src/commands/merge.js'); const { settleBook } = await import('../../src/commands/settle.js'); const { readExchange, writeExchange } = await import('../../src/storage/exchange.js'); const { upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const DAY = '2026-06-08'; const copy = (value) => JSON.parse(JSON.stringify(value)); const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);
const quotes = { ok: true, updatedAt: `${DAY}T08:30:00Z`, rates: { CNY: 1, USD: 7, HKD: 0.9146 }, quotes: { [code]: { symbol: code, name: '合成港股', price: 50.05, previousClose: 50.05, dividendPerShareTtm: 0, market: 'HK', currency: 'HKD', dividends: [], tradedOn: DAY } } };
const env = { market: quotes, today: new Date(`${DAY}T17:00:00`) };
/* 期初 300 股港股、50,000 现金 */
const start = () => upgradeSnapshot({ ...blankSnapshot('lg_synthetic_pair'), currentCashCny: 50000, currentCashAsOfDate: '2026-06-01', positionOpeningDate: '2026-06-01', holdings: [{ symbol: code, quantity: 300, bucket: 'core', localId: 1 }] });
const add = (book, intent, op) => { const made = plan(book, intent, { ...env, now: Date.parse(`${DAY}T09:00:00Z`), op }); assert.equal(made.ok, true, JSON.stringify(made.problem)); return copy(made.snapshot); };
const deal = (side, feeCny) => ({ kind: 'trade', values: { date: DAY, symbol: code, side, shares: '300', price: '50.05', fxRate: '0.9146', feeCny, bucket: 'core', note: '' } });

test('同日同价、一买一卖、各有费用：两笔都留着，现金只少两份费用 35.79，不当成没发生', () => {
  // 300 × 50.05 × 0.9146 = 13,732.719；买入付 13,745.06，卖出收 13,709.27
  const [bought, sold] = [deal('buy', '12.34'), deal('sell', '23.45')]; const base = start(); const both = add(add(base, bought, 'a'), sold, 'b'); near(both.currentCashCny, 50000 - 35.79); assert.deepEqual(both.trades.map((item) => [item.side, item.feeCny, item.cashTrackedCny]).sort(), [['buy', 12.34, -13745.06], ['sell', 23.45, 13709.27]]);
  const view = previewOf(both, env); assert.equal(view.holdings.find((item) => item.symbol === code).shares, 300); near(view.trades.reduce((sum, item) => sum + item.feeCny, 0), 35.79);
  const apart = mergeBooks(base, add(base, bought, 'a'), add(base, sold, 'b'), env); assert.ok(apart.snapshot, '两台各记一笔，不用问'); assert.equal(apart.snapshot.trades.length, 2); near(apart.snapshot.currentCashCny, 50000 - 35.79);
  const back = readExchange(writeExchange(both)); assert.equal(back.status, 'ok'); assert.deepEqual(copy(back.snapshot.trades), copy(both.trades)); const row = settleBook(both, env).snapshot.dailySnapshots.find((item) => item.date === DAY); near(row.cashCny, 50000 - 35.79); assert.equal(row.holdings.find((item) => item.symbol === code).shares, 300);
});
test('打新卖出费用全程保留：保存、读回、合并、结算以后，现金、在途和盈亏都是扣过费用的', () => {
  // 500 股 × 10，缴款费 5；卖 200 股 × 13.8，费 5。结转成本 5,005 × 200 ÷ 500 = 2,002；净收 2,755，赚 753；在途 3,003
  const base = start(); const paid = add(base, { kind: 'ipo', values: { name: '合成新股', date: '2026-06-03', shares: '500', price: '10', feeCny: '5', note: '' } }, 'n'); const round = paid.ipoRounds[0].id; const sold = add(paid, { kind: 'ipoSell', round, values: { date: DAY, shares: '200', price: '13.80', feeCny: '5' } }, 's');
  const expect = (book, say) => { near(book.currentCashCny, 50000 - 5005 + 2755, say); const own = previewOf(book, env).ipoRounds.find((item) => item.id === round); near(own.sells[0].netCny, 2755, say); near(own.sells[0].realizedPnlCny, 753, say); near(own.remainingCostCny, 3003, say); assert.deepEqual([book.ipoRounds[0].sells[0].price, book.ipoRounds[0].sells[0].feeCny, book.ipoRounds[0].feeCny], [13.8, 5, 5], say); };
  expect(sold, '保存'); expect(copy(readExchange(writeExchange(sold)).snapshot), '读回'); const merged = mergeBooks(paid, sold, paid, env).snapshot; expect(copy(merged), '合并'); const settled = copy(settleBook(sold, env).snapshot); expect(settled, '结算');
  near(settled.dailySnapshots.find((item) => item.date === DAY).cashCny, 47750); assert.equal(plan(sold, { kind: 'ipoSell', round, values: { date: '2026-06-02', shares: '100', price: '12', feeCny: '' } }, { ...env, now: 1, op: 'e' }).problem.code, 'before-buy', '卖出早于缴款，不猜日期');
});

/* ── 逐日复盘：原币佣金、精确汇率、整笔人民币结算，到账算在实际收到那天 ── */
const { inspectLedger } = await import('../../src/storage/ledger-inspect.js');
const RATE = 0.91464;
const PAID = { symbol: code, exDate: '2026-06-05', payDate: '2026-06-08', amountPerShare: 0.25, currency: 'HKD', source: 'eastmoney', status: 'paid', sourceId: `${code}|2026-06-05|0.25|HKD` };
/* 每天各自的“今天”：先记，再结算 */
function diary() {
  let book = upgradeSnapshot({ ...blankSnapshot('lg_synthetic_days'), currentCashCny: 50000, currentCashAsOfDate: '2026-06-01', positionOpeningDate: '2026-06-01', holdings: [{ symbol: code, quantity: 300, bucket: 'core', localId: 1 }] });
  const on = (day) => ({ market: { ok: true, updatedAt: `${day}T08:30:00Z`, rates: { CNY: 1, USD: 7, HKD: RATE }, quotes: { [code]: { symbol: code, name: '合成港股', price: 50, previousClose: 50, dividendPerShareTtm: 0, market: 'HK', currency: 'HKD', dividends: [PAID], tradedOn: day } } }, today: new Date(`${day}T17:00:00`) });
  const day = (date, ...intents) => { intents.forEach((intent, index) => { const made = plan(book, intent, { ...on(date), now: Date.parse(`${date}T09:0${index}:00Z`), op: `d${date.slice(8)}${index}` }); assert.equal(made.ok, true, `${date} ${JSON.stringify(made.problem)}`); book = copy(made.snapshot); }); book = copy(settleBook(book, on(date)).snapshot); return book; };
  return { day, view: (date) => previewOf(book, on(date)), get book() { return book; } };
}
test('逐日复盘：每天的现金都等于手算，原币佣金按成交汇率折算，股息记在收到那天而不是除息日或公告的派息日', () => {
  // 卖 Put 200 × 5 − 17.77 = 982.23 港元，× 0.91464 = 898.39；买 100 × 50.05 = 5,005 港元，折 4,577.77，加佣金 6.66，付 4,584.43
  // 买回 200 × 2 + 15.5 = 415.5 港元，折 380.03；股息 9 日才到，实收 88 港元，折 80.49
  const book = diary(); const put = { kind: 'option', values: { right: 'put', symbol: code, expiry: '2026-06-29', strike: '45', contracts: '1', multiplier: '200', date: '2026-06-02', price: '5', net: '', fee: '17.77', fxRate: String(RATE), code: '', note: '' } };
  book.day('2026-06-01'); book.day('2026-06-02', put); const option = book.book.options[0].id;
  book.day('2026-06-03', { kind: 'trade', values: { date: '2026-06-03', symbol: code, side: 'buy', shares: '100', price: '50.05', fxRate: String(RATE), feeCny: '6.66', bucket: 'core', note: '' } });
  book.day('2026-06-04', { kind: 'close', option, values: { date: '2026-06-04', contracts: '1', price: '2', fee: '15.5', net: '', fxRate: String(RATE) } }); book.day('2026-06-05'); book.day('2026-06-08');
  book.day('2026-06-09', { kind: 'receipt', id: payoutId(PAID.sourceId), values: { amount: '88', date: '2026-06-09' } });
  const cash = Object.fromEntries(book.book.dailySnapshots.map((item) => [item.date.slice(5), item.cashCny]));
  assert.deepEqual(['06-01', '06-02', '06-03', '06-04', '06-05', '06-08', '06-09'].map((date) => cash[date]), [50000, 50898.39, 46313.96, 45933.93, 45933.93, 45933.93, 46014.42]);
  const paid = book.book.dividendLedger.find((item) => payoutId(item.sourceId) === payoutId(PAID.sourceId)); assert.deepEqual([paid.exDate, paid.payDate, paid.receivedDate, paid.netCny], ['2026-06-05', '2026-06-08', '2026-06-09', 80.49]);
  const view = book.view('2026-06-09'); near(view.options[0].realizedCny ?? view.options[0].gain, 518.36, '898.39 − 380.03');
  const doubts = view.history.ranges.flatMap((range) => range.reasons || []).filter((item) => /^(cash|shares|posting)-/.test(item.code)); assert.deepEqual(doubts, [], '逐日对得上，不请人核对');
});
test('打新缺缴款日：不猜日期、不动现金、原文留着并提醒；申购代码换了后缀仍是一轮', () => {
  const round = { id: 'ipo_a', name: '合成新股', symbol: '787001.SH', buyDate: '2026-06-03', shares: 500, costPerShare: 10, feeCny: 5, sells: [], cashTrackedCny: -5005, note: '', createdAt: '2026-06-03T02:00:00Z', updatedAt: '2026-06-03T02:00:00Z' };
  const book = (more) => upgradeSnapshot({ ...blankSnapshot('lg_synthetic_round'), currentCashCny: 44995, currentCashAsOfDate: '2026-06-01', positionOpeningDate: '2026-06-01', ipoRounds: [{ ...round, ...more }] });
  const blank = book({ buyDate: '' }); const seen = previewOf(blank, env); assert.deepEqual([seen.ipoRounds.length, seen.totals.cashCny, blank.ipoRounds[0].buyDate], [0, 44995, '']); assert.ok(inspectLedger(JSON.stringify(blank), { supported: 7 }).dropped.ipoRounds, '查得出有一轮读不了');
  const settled = settleBook(blank, env).snapshot; assert.deepEqual([settled.ipoRounds[0].buyDate, settled.currentCashCny], ['', 44995], '结算也不替人填日期');
  const base = book(); const moved = copy(base); Object.assign(moved.ipoRounds[0], { symbol: '688001.SH', updatedAt: '2026-06-05T02:00:00Z' }); const merged = mergeBooks(base, moved, base, env).snapshot;
  assert.deepEqual([merged.ipoRounds.length, merged.ipoRounds[0].symbol, merged.currentCashCny, previewOf(merged, env).ipoRounds.length], [1, '688001.SH', 44995, 1]);
});
