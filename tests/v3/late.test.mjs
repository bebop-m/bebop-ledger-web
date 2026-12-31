/* 离线记的一笔晚到：云端先结算了周末，快照里少了它。证据只有一种说法时，那几天的股数、现金、市值和净资产补正；
   存着的快照不改，说法不止一种的不动，没有价格的写明是估计。全部是合成的，答案手算。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSnapshot, previewOf } from './sync-kit.mjs';
const { PAGES } = await import('../../src/pages/index.js'); const { SHEETS } = await import('../../src/pages/sheets.js'); const { createFormat } = await import('../../src/ui/format.js');
const { settleBook } = await import('../../src/commands/settle.js'); const { mergeBooks } = await import('../../src/commands/merge.js'); const { plan } = await import('../../src/commands/plan.js'); const { upgradeSnapshot } = await import('../../src/storage/snapshot.js');

const A = '699991.SH'; const B = '699992.SH'; const C = '699993.SH'; const copy = (value) => JSON.parse(JSON.stringify(value));
const near = (left, right, say = '') => assert.ok(Math.abs(left - right) < 0.005, `${say} ${left} ≠ ${right}`);
const DATES = ['2026-06-04', '2026-06-05', '2026-06-08']; const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/* 价格文件：甲每天 10、12、12；乙有没有价格由各项决定 */
const files = (more = {}) => ({ dates: DATES, prices: { [A]: [10, 12, 12], ...more }, rates: {} });
const quote = (symbol, price, on) => ({ symbol, name: symbol === A ? '合成甲' : '合成乙', price, currency: 'CNY', previousClose: price, asOf: on });
const env = (day, prices = files()) => ({ market: { ok: true, updatedAt: `${day}T08:30:00Z`, rates: { CNY: 1, HKD: 0.9, USD: 7 }, quotes: { [A]: { ...quote(A, 12, day), tradedOn: day, market: 'SH', dividends: [] }, [B]: { ...quote(B, 20, day), tradedOn: day, market: 'SH', dividends: [] }, [C]: { ...quote(C, 5, day), tradedOn: day, market: 'SH', dividends: [] } } }, prices, today: new Date(`${day}T17:00:00`) });
const start = () => upgradeSnapshot({ ...blankSnapshot('lg_synthetic_late'), currentCashCny: 10000, currentCashAsOfDate: '2026-06-01', positionOpeningDate: '2026-06-01', holdings: [{ symbol: A, quantity: 0, bucket: 'core', localId: 1 }, { symbol: B, quantity: 0, bucket: 'core', localId: 2 }] });
const settle = (book, ...days) => days.reduce((made, day) => copy(settleBook(made, env(day)).snapshot), book);
const add = (book, intent, day, op) => { const made = plan(book, intent, { ...env(day), now: Date.parse(`${day}T09:00:00Z`), op }); assert.equal(made.ok, true, JSON.stringify(made.problem)); return copy(made.snapshot); };
const deal = (date, side, shares, price, symbol = A, feeCny = '') => ({ kind: 'trade', values: { date, symbol, side, shares: String(shares), price: String(price), fxRate: '', feeCny, bucket: 'core', note: '' } });
const daysOf = (view) => Object.fromEntries(view.history.points.map((point) => [point.date.slice(5), [point.cashCny, point.stockCny, point.netCny, point.holdings.reduce((total, item) => total + item.shares, 0)]]));
/* 设备周五离线记下几笔，云端没有它们，照样结算了周五、周六、周日；周一合到一起 */
function weekend(...intents) {
  const base = settle(start(), '2026-06-03', '2026-06-04'); const cloud = settle(base, '2026-06-05', '2026-06-06', '2026-06-07');
  const device = intents.reduce((book, intent, index) => add(book, intent, '2026-06-05', `o${index}`), base); const merged = mergeBooks(base, device, cloud, env('2026-06-08')); assert.ok(merged.snapshot, JSON.stringify(merged)); return copy(merged.snapshot);
}

test('周五离线买 100 股，周末由云端结算：三天都补正成 9,000 现金、1,200 市值、10,200 净资产，不跳回 10,000', () => {
  const book = weekend(deal('2026-06-05', 'buy', 100, 10)); const kept = JSON.stringify(book.dailySnapshots); const view = previewOf(book, env('2026-06-08')); const days = daysOf(view);
  for (const day of ['06-06', '06-07', '06-08']) assert.deepEqual(days[day], [9000, 1200, 10200, 100], day); assert.deepEqual(days['06-04'], [10000, 0, 10000, 0], '以前的不动');
  const sunday = view.history.points.find((point) => point.date === '2026-06-07'); assert.deepEqual([sunday.late, sunday.recordedNetCny, sunday.unposted], [{ count: 1, estimated: false, synced: true }, 10000, []]); assert.equal(JSON.stringify(book.dailySnapshots), kept, '存着的快照不改');
  const sheet = clean(SHEETS.point({ view, params: { id: '2026-06-07' }, f: createFormat(false), nameOf: String }).body); assert.match(sheet, /1 笔记录是后来才同步过来的.*快照原来记的是 ¥10,000\.00/); assert.doesNotMatch(sheet, /估计/); assert.match(clean(SHEETS.point({ view, params: { id: '2026-06-07' }, f: createFormat(true), nameOf: String }).body), /快照原来记的是 ••••/);
});
test('一买一卖加一笔入金一起晚到：逐项补齐，费用不丢', () => {
  // 买 200 股付 2,003，卖 50 股收 598，入金 500：现金 9,095，150 股值 1,800
  const book = weekend(deal('2026-06-05', 'buy', 200, 10, A, '3'), deal('2026-06-05', 'sell', 50, 12, A, '2'), { kind: 'cash', values: { type: 'deposit', date: '2026-06-05', amountCny: '500', note: '' } });
  const days = daysOf(previewOf(book, env('2026-06-08'))); for (const day of ['06-06', '06-07', '06-08']) assert.deepEqual(days[day], [9095, 1800, 10895, 150], day);
});
test('那天没有价格：用成交价估，并写明是估计；没有晚到的，一个数都不变', () => {
  const view = previewOf(weekend(deal('2026-06-05', 'buy', 100, 19, B)), env('2026-06-08')); const sunday = view.history.points.find((point) => point.date === '2026-06-07');
  assert.deepEqual([sunday.late.estimated, sunday.cashCny, sunday.stockCny, sunday.netCny], [true, 8100, 1900, 10000]); assert.match(clean(SHEETS.point({ view, params: { id: '2026-06-07' }, f: createFormat(false), nameOf: String }).body), /市值是估计的/);
  const calm = settle(add(start(), deal('2026-06-04', 'buy', 100, 10), '2026-06-04', 'c'), '2026-06-04', '2026-06-05', '2026-06-06', '2026-06-07'); const points = previewOf(calm, env('2026-06-08')).history.points; assert.ok(points.every((point) => !point.late && point.netCny === (point.recordedNetCny ?? point.netCny)));
});
test('说法不止一种、快照自己对不上、只少了现金的，都不补', () => {
  const book = weekend(deal('2026-06-05', 'buy', 100, 10)); const at = (change) => { const own = copy(book); own.dailySnapshots.filter((item) => ['2026-06-06', '2026-06-07'].includes(item.date)).forEach(change); return previewOf(own, env('2026-06-08')).history.points.filter((point) => point.late && point.date !== '2026-06-05').map((point) => point.date); };
  assert.ok(at(() => {}).includes('2026-06-07'), '对照'); assert.ok(!at((item) => { item.netCny += 700; }).length, '净资产自己就对不上'); assert.ok(!at((item) => { delete item.liabilityCny; }).length, '缺了负债，净资产说不清'); assert.ok(!at((item) => { item.cashCny -= 1000; item.netCny -= 1000; }).length, '现金已经扣了，股数却没有');
  const twin = weekend(deal('2026-06-05', 'buy', 100, 10), deal('2026-06-05', 'buy', 100, 10, A)); const half = copy(twin); half.dailySnapshots.filter((item) => ['2026-06-06', '2026-06-07'].includes(item.date)).forEach((item) => { item.cashCny -= 1000; item.totalMarketValueCny += 1200; item.netCny += 200; item.holdings = [{ symbol: A, shares: 100 }]; });
  const [sunday] = previewOf(half, env('2026-06-08')).history.points.filter((point) => point.date === '2026-06-07'); assert.deepEqual([sunday.cashCny, sunday.stockCny, sunday.netCny], [8000, 2400, 10400], '两笔一样，补哪一笔结果都相同，可以补');
});
test('一直没有恢复的、前面没有一份对得上的、不知道什么时候记的，都不补，照旧请人核对', () => {
  const [day, mon, tue] = ['2026-06-07', '2026-06-08', '2026-06-09']; const late = (book, today) => previewOf(book, env(today)).history.points.filter((point) => point.late).map((point) => point.date.slice(5));
  const book = weekend(deal('2026-06-05', 'buy', 100, 10)); const next = settle(book, mon); assert.deepEqual(late(next, tue), ['06-05', '06-06', '06-07'], '对照：周一的快照恢复了');
  const never = copy(next); Object.assign(never.dailySnapshots.find((item) => item.date === mon), { cashCny: 9999, netCny: 11199 }); assert.deepEqual(late(never, tue), [], '周一还差着别的数，整段都不补');
  const first = copy(next); first.dailySnapshots = first.dailySnapshots.filter((item) => item.date >= '2026-06-05'); assert.deepEqual(late(first, tue), [], '前面没有可以对照的'); const old = copy(next); old.trades.forEach((item) => { delete item.createdAt; delete item.updatedAt; }); assert.deepEqual(late(old, tue), [], `${day} 不知道什么时候记的`);
});
test('走势、每日记录和近 7 天说的是同一回事：不画假的回落，写明补了几笔，不请人核对', () => {
  const view = previewOf(weekend(deal('2026-06-05', 'buy', 100, 10)), env('2026-06-08')); const week = view.history.ranges.find((item) => item.id === 'week');
  assert.deepEqual([week.confirmed, week.returnCny, week.reasons.map((item) => [item.code, item.since, item.date, item.count])], [true, 200, [['late-filled', '2026-06-06', '2026-06-07', 1]]]);
  const nets = view.history.points.filter((point) => point.date >= '2026-06-05').map((point) => point.netCny); assert.deepEqual(nets, [10200, 10200, 10200, 10200]);
});
test('当天先存快照、后记的账，第二天的快照就有了：不算晚到，照旧按当天先后处理；过几天手工补记的，不说成同步', () => {
  const sheet = (view, id) => clean(SHEETS.point({ view, params: { id }, f: createFormat(false), nameOf: String }).body);
  const ipo = { kind: 'ipo', values: { name: '合成新股', date: '2026-06-05', shares: '500', price: '10', feeCny: '', note: '' } };
  for (const intent of [deal('2026-06-05', 'buy', 100, 10), ipo]) {
    const before = settle(start(), '2026-06-03', '2026-06-04', '2026-06-05'); const noted = add(before, intent, '2026-06-05', 'n'); noted.dailySnapshots = copy(before.dailySnapshots); const book = settle(noted, '2026-06-06', '2026-06-07'); const view = previewOf(book, env('2026-06-08')); const friday = view.history.points.find((point) => point.date === '2026-06-05');
    assert.deepEqual([friday.late, friday.cashCny, friday.netCny, friday.unposted.length], [undefined, 10000, 10000, 1], intent.kind); assert.ok(view.history.points.every((point) => !point.late), intent.kind); assert.doesNotMatch(sheet(view, '2026-06-05'), /补上/);
  }
  const base = settle(start(), '2026-06-03', '2026-06-04', '2026-06-05', '2026-06-06', '2026-06-07'); const typed = previewOf(add(base, deal('2026-06-05', 'buy', 100, 10), '2026-06-08', 'p'), env('2026-06-08'));
  const said = sheet(typed, '2026-06-07'); assert.match(said, /当天的快照里没有后来记下的 1 笔，这里已经按记录补上。快照原来记的是 ¥10,000\.00/); assert.doesNotMatch(said, /同步/);
  const list = (view) => clean(PAGES.track({ view, f: createFormat(false), nameOf: String, params: {}, range: 0, ui: { tab: 0, open: {} } })); assert.match(list(typed), /补上后来记下的 1 笔/); assert.doesNotMatch(list(typed), /晚到/); assert.match(list(previewOf(weekend(deal('2026-06-05', 'buy', 100, 10)), env('2026-06-08'))), /补上晚到的 1 笔/);
  const same = previewOf(weekend(deal('2026-06-05', 'buy', 100, 19, B)), env('2026-06-08')); assert.doesNotMatch(sheet(same, '2026-06-07'), /快照原来记的是/, '净资产没变，就不重复写');
});
test('期权和打新晚到：权利金进现金、负债同时记上，净资产不虚增；缴款转成在途，不当成亏了', () => {
  const put = { kind: 'option', values: { right: 'put', symbol: A, expiry: '2026-06-26', strike: '10', contracts: '1', multiplier: '100', date: '2026-06-05', price: '2', net: '', fee: '', fxRate: '1', code: '', note: '' } };
  const sold = previewOf(weekend(put), env('2026-06-08')).history.points.filter((point) => point.date >= '2026-06-06' && !point.live); assert.deepEqual(sold.map((point) => [point.late?.count, point.cashCny, point.optionCny, point.netCny]), [[1, 10200, 200, 10000], [1, 10200, 200, 10000]]);
  const paid = previewOf(weekend({ kind: 'ipo', values: { name: '合成新股', date: '2026-06-05', shares: '500', price: '10', feeCny: '', note: '' } }), env('2026-06-08')).history.points.filter((point) => point.date >= '2026-06-06' && !point.live); assert.deepEqual(paid.map((point) => [point.late?.count, point.cashCny, point.transitCny, point.netCny]), [[1, 5000, 5000, 10000], [1, 5000, 5000, 10000]]);
});
test('过后才补记的买卖：近 7 天正好从那几天起算时，期初用补正后的数，不多出一笔假的变化', () => {
  const base = settle(start(), '2026-06-03', '2026-06-04', '2026-06-05', '2026-06-06', '2026-06-07'); const book = settle(add(base, deal('2026-06-05', 'buy', 100, 10), '2026-06-08', 'p'), '2026-06-08'); const view = previewOf(book, env('2026-06-14')); const week = view.history.ranges.find((item) => item.id === 'week');
  assert.deepEqual([week.start.date, week.start.netCny, week.start.recordedNetCny, week.netChangeCny, week.returnCny, week.confirmed], ['2026-06-07', 10200, 10000, 0, 0, true]);
});

/* ── J1d-01：晚到的是卖出 ── */
const DAYS_OFF = ['2026-06-06', '2026-06-07'];
/* 周四以前就持有，快照按甲 12、乙 20 估值；周五离线卖出，周末云端照旧按没卖的结算 */
function soldLate(held, prices, ...intents) {
  const first = start(); first.holdings.forEach((item) => { item.quantity = held[item.symbol] || 0; }); const base = settle(first, '2026-06-03', '2026-06-04'); const cloud = settle(base, '2026-06-05', '2026-06-06', '2026-06-07');
  const device = intents.reduce((book, intent, index) => add(book, intent, '2026-06-05', `o${index}`), base); const { snapshot } = mergeBooks(base, device, cloud, env('2026-06-08', prices)); assert.ok(snapshot);
  const kept = JSON.stringify(snapshot.dailySnapshots); const view = previewOf(copy(snapshot), env('2026-06-08', prices)); assert.equal(JSON.stringify(snapshot.dailySnapshots), kept, '存着的快照不改');
  return { view, days: DAYS_OFF.map((day) => view.history.points.find((point) => point.date === day)) };
}
const bare = (more = {}, dates = DATES) => ({ dates, prices: more, rates: {} });
const said = ({ days }) => { const [left, right] = days.map((point) => [point.cashCny, point.stockCny, point.netCny, point.late?.estimated]); assert.deepEqual(left, right, '两天一样'); return left; };
test('晚到的清仓：市值一定是 0，不留正的也不留负的，费用只进现金；近 7 天和全年的收益跟着对', () => {
  // 100 股卖 11 元收 1,100，卖 13 元收 1,300，费用 3
  for (const prices of [bare(), files(), bare({ [A]: [10, 11, 12] })]) { assert.deepEqual(said(soldLate({ [A]: 100 }, prices, deal('2026-06-05', 'sell', 100, 11))), [11100, 0, 11100, false]); assert.deepEqual(said(soldLate({ [A]: 100 }, prices, deal('2026-06-05', 'sell', 100, 13, A, '3'))), [11297, 0, 11297, false]); }
  const { view } = soldLate({ [A]: 100 }, bare(), deal('2026-06-05', 'sell', 100, 11, A, '3')); const week = view.history.ranges.find((item) => item.id === 'week');
  assert.deepEqual([view.totals.netCny, week.returnCny, view.history.points.filter((point) => point.date >= '2026-06-06').map((point) => point.netCny)], [11097, -103, [11097, 11097, 11097]]); near(view.returns.years.find((row) => row.year === 2026).gainCny ?? view.returns.years.find((row) => row.year === 2026).returnCny, -103);
});
test('卖光一只、还有另一只：留下的按自己的价格算，卖掉的有没有价格都不影响它', () => {
  const both = { [A]: 100, [B]: 50 }; const sell = deal('2026-06-05', 'sell', 100, 11);
  assert.deepEqual(said(soldLate(both, bare({ [B]: [20, 20, 20] }), sell)), [11100, 1000, 12100, false], '乙有价');
  assert.deepEqual(said(soldLate(both, bare({ [B]: [20, 20, 20], [A]: [11, 11, 11] }), sell)), [11100, 1000, 12100, false], '甲的价格和快照不同，不带进来');
  assert.deepEqual(said(soldLate(both, bare({ [A]: [12, 12, 12] }), sell)), [11100, 1000, 12100, true], '乙没有价，从总市值里减出来，写明估计');
  assert.deepEqual(said(soldLate(both, bare({ [A]: [12, 12], [B]: [20, 20] }, ['2026-06-04', '2026-06-08']), sell)), [11100, 1000, 12100, false], '只有前一天的价格，加起来正好是快照记的市值，就是它');
  assert.deepEqual(said(soldLate(both, bare({ [A]: [11, 11], [B]: [19, 19] }, ['2026-06-04', '2026-06-08']), sell)), [11100, 1100, 12200, true], '对不上的只当估计');
});
test('只卖一部分、又加了一些：单价由那天的总市值折出来，不混两种价格；减不出正数的不猜，照旧存疑', () => {
  assert.deepEqual(said(soldLate({ [A]: 100 }, bare(), deal('2026-06-05', 'sell', 40, 11))), [10440, 720, 11160, false]); assert.deepEqual(said(soldLate({ [A]: 100 }, bare({ [A]: [11, 11, 11] }), deal('2026-06-05', 'buy', 50, 13))), [9350, 1800, 11150, false]);
  // 两只都没有价：甲按成交价 11 估，乙是余下的 1,100，合计 1,760
  assert.deepEqual(said(soldLate({ [A]: 100, [B]: 50 }, bare(), deal('2026-06-05', 'sell', 40, 11))), [10440, 1760, 12200, true]);
  assert.deepEqual(said(soldLate({ [A]: 100, [B]: 50 }, bare({ [B]: [20, 20, 20] }), deal('2026-06-05', 'sell', 40, 11))), [10440, 1720, 12160, true], '乙有价，甲的单价减得出来');
  // 卖光甲、又新买乙 10 股付 210：乙有价按 20 算，没有价按成交价 21 估
  for (const [prices, worth, guess] of [[bare({ [B]: [20, 20, 20] }), 200, false], [bare(), 210, true]]) assert.deepEqual(said(soldLate({ [A]: 100 }, prices, deal('2026-06-05', 'sell', 100, 11), deal('2026-06-05', 'buy', 10, 21, B))), [10890, worth, 10890 + worth, guess]);
  assert.deepEqual(said(soldLate({ [A]: 100, [B]: 50 }, bare({ [B]: [20, 20, 20], [C]: [5, 5, 5] }), deal('2026-06-05', 'sell', 100, 11), deal('2026-06-05', 'buy', 10, 6, C))), [11040, 1050, 12090, false], '另外新买的一只也算进去');
  assert.deepEqual(said(soldLate({ [A]: 50, [B]: 50 }, bare({ [A]: [12, 12, 12], [B]: [20, 20, 20] }), deal('2026-06-05', 'sell', 50, 11), deal('2026-06-05', 'sell', 50, 21, B))), [11600, 0, 11600, false]);
  const { days } = soldLate({ [A]: 100, [B]: 50 }, bare(), deal('2026-06-05', 'sell', 100, 30)); assert.deepEqual(days.map((point) => [point.late, point.netCny]), [[undefined, 12200], [undefined, 12200]], '甲按 30 估就超过了总市值，说不清');
});
