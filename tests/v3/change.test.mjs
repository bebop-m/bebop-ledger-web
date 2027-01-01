/* K2a：净资产为什么变了、交易日和跨年。答案手算，写在注释里。全部用合成账本。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { OPTION_SAMPLES, SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';
import { installFixedClock } from '../../src/app/fixed-clock.js';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { changeOf, openLedger } = await import('../../src/selectors/read-model.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { PAGES } = await import('../../src/pages/index.js');
const { createFormat } = await import('../../src/ui/format.js');
const { posterOf } = await import('../../src/selectors/year-review.js');

const [US, US2, HK, A, B] = ['MSFT', 'PDD', '00700.HK', '600900.SH', '601006.SH'];
const CUR = { [US]: 'USD', [US2]: 'USD', [HK]: 'HKD', [A]: 'CNY', [B]: 'CNY' };
const R0 = { CNY: 1, USD: 7, HKD: 0.9 }; const R1 = { CNY: 1, USD: 7.1, HKD: 0.9 };
const [WEEK, MONTH, , YEAR] = [0, 1, 2, 3];
const at = (day) => `${day}T07:00:00Z`; const cents = (value) => Math.round(value * 100) / 100;
const hold = (symbol, quantity, localId = 1) => ({ localId, symbol, quantity, bucket: 'core', accountType: 'default', taxRateOverride: '0', dividendPerShareTtmOverride: '', createdAt: at('2020-01-01'), updatedAt: at('2020-01-01') });
const deal = (date, symbol, side, shares, price, fxRate = R0[CUR[symbol]], feeCny = 0, id = `tr_${date}_${symbol}_${side}_${price}`) => ({ id, date, symbol, side, shares, price, currency: CUR[symbol], fxRate, feeCny, cashTrackedCny: null, bucket: 'core', note: '', createdAt: at(date), updatedAt: at(date) });
const flow = (date, amountCny) => ({ id: `cf_${date}`, date, type: amountCny < 0 ? 'withdrawal' : 'deposit', amountCny: Math.abs(amountCny), cashTrackedCny: null, note: '', createdAt: at(date), updatedAt: at(date) });
const paid = (date, symbol, netCny) => ({ id: `dv_${date}`, symbol, exDate: date, payDate: date, receivedDate: date, amountPerShare: netCny / 10, shares: 10, netCny, grossCny: netCny, sourceId: `${symbol}|${date}|${netCny / 10}|CNY`, currency: 'CNY', eventSource: 'eastmoney', sharesSource: 'snapshotReplay', fxRate: 1, taxRate: 0, bucket: 'core', cashTrackedCny: null, receiptStatus: 'confirmed', confirmed: true, createdAt: at(date), updatedAt: at(date) });
/* held：[代码, 股数, 价格] */
const shot = (date, held, cashCny = 0, rates = R0, more = {}) => { const stock = cents(held.reduce((total, [symbol, shares, price]) => total + shares * price * rates[CUR[symbol]], 0)); return { date, netCny: cents(stock + cashCny - (more.liabilityCny || 0)), totalMarketValueCny: stock, cashCny, liabilityCny: 0, cashModelActive: true, rates, holdings: held.map(([symbol, shares]) => ({ symbol, shares, bucket: 'core', taxRate: 0 })), ...more }; };
/* quotes：代码 → [成交日, 价格]，成交日空着就是没写 */
function open({ today, fetched = today, rates = R1, quotes, files = null, ...parts }) {
  const listed = Object.fromEntries(Object.entries(quotes).filter(([, [, price]]) => price).map(([symbol, [tradedOn, price]]) => [symbol, { symbol, name: `示例${symbol}`, price, previousClose: price, dividendPerShareTtm: 0, market: { USD: 'US', HKD: 'HK', CNY: 'CN' }[CUR[symbol]], currency: CUR[symbol], dividends: [], ...(tradedOn ? { tradedOn } : {}), priceUpdatedAt: at(fetched) }]));
  const ledger = { type: 'portfolio-snapshot', version: 5, holdings: [], rates: R0, nextId: 9, showAmounts: true, activePage: 'home', liabilityCny: 0, currentCashCny: 0, currentCashAsOfDate: '2020-01-01', positionOpeningDate: '2020-01-01', dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [], yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerPostponed: [], ...parts };
  return openLedger(JSON.stringify(ledger), { market: { ok: true, updatedAt: at(fetched), rates, quotes: listed }, today: new Date(`${today}T16:00:00`), prices: files, supported: LEDGER_VERSION }).view;
}
const contextOf = (view, { hidden = false, range = YEAR, ui = {}, ...more } = {}) => ({ view, f: createFormat(hidden), ui, range, params: {}, nameOf: (symbol) => ({ [US]: '微软', [US2]: '拼多多', [HK]: '腾讯', [A]: '长江电力', [B]: '大秦铁路' })[symbol] || symbol, route: 'home', ...more });
const strip = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const sheet = (view, more) => String(SHEETS.change(contextOf(view, more)).body);
const causes = (found) => Object.fromEntries(found.causes.map((item) => [item.key, item.amountCny]));
const add = (list) => cents(list.reduce((total, item) => total + item.amountCny, 0));
/* 三种看法、首尾和净入金都要对得上，差不超过一分 */
function balanced(view, index, say = '') {
  const range = view.history.ranges[index]; const found = changeOf(view, index);
  if (!found?.whole) return found;
  const outer = add(found.adjusted) + (found.early?.amountCny || 0) + found.restCny;
  const near = (left, right, what) => assert.ok(Math.abs(left - right) < 0.0051, `${say} ${what}：${left} ≠ ${right}`);
  near(range.netInflowCny + add(found.causes) + outer, range.netChangeCny, '按原因');
  found.causes.forEach((item) => near(add(item.items), item.amountCny, item.key));
  const ipo = found.causes.find((item) => item.key === 'ipo')?.amountCny || 0;
  near(range.netInflowCny + add(found.companies) + ipo + outer, range.netChangeCny, '按公司');
  return found;
}
const has = (text, ...words) => words.forEach((word) => assert.ok(text.includes(word), `没有“${word}”：${text.slice(0, 1500)}`));
const lacks = (text, ...words) => words.forEach((word) => assert.ok(!text.includes(word), `多了“${word}”`));

/* ── 方案里的手算样本 ── */
/* 10 股：10×10×7 ＝ 700 → 10×12×7.1 ＝ 852，＋152。汇率 100×0.1 ＝ 10，股价 20×7.1 ＝ 142。
   入金 300，股息 20；另买大秦铁路 10 股 10 元、费用 2，收盘仍是 10。700 → 1,170，＋470，收益 170。100 股时股价和汇率都乘 10 */
const sample = (shares = 10) => open({ today: '2026-08-18', holdings: [hold(US, shares), hold(B, 0, 2)], currentCashCny: 218, currentCashAsOfDate: '2026-08-18', dailySnapshots: [shot('2026-08-11', [[US, shares, 10]], 0), shot('2026-08-17', [[US, shares, 10], [B, 10, 10]], 218)], trades: [deal('2026-08-13', B, 'buy', 10, 10, 1, 2)], cashFlows: [flow('2026-08-12', 300)], dividendLedger: [paid('2026-08-14', B, 20)], quotes: { [US]: ['2026-08-17', 12], [B]: ['2026-08-18', 10] } });
test('手算样本：股价 142、汇率 10、股息 20、费用 2、入金 300，合计 470，收益 170', () => {
  const view = sample(); const range = view.history.ranges[WEEK]; const found = balanced(view, WEEK);
  assert.deepEqual([range.netChangeCny, range.netInflowCny, range.returnCny], [470, 300, 170]);
  assert.deepEqual([causes(found), found.restCny, found.adjusted, found.early], [{ price: 142, fx: 10, dividend: 20, fee: -2 }, 0, [], null]);
  const [fx] = found.causes.find((item) => item.key === 'fx').items; assert.deepEqual([fx.startRate, fx.endRate, fx.startNative, fx.endNative], [7, 7.1, 100, 120]);
  assert.deepEqual(found.companies.map((item) => [item.symbol, item.amountCny]), [[US, 152], [B, 18]]);
  const text = strip(sheet(view, { range: WEEK }));
  has(text, '近 7 天', '主要是净入金 +¥300 ，其次是微软股价 +¥142 ；抵消最多的是交易费用 −¥2', '期初 · 8 月 11 日 ¥700.00', '期末 · 8 月 18 日 ¥1,170.00', 'MSFT · 美股 · 8 月 17 日成交', '10.00 → 12.00 美元', '7.0000 → 7.1000', '持有 100 美元 → 120 美元');
  const big = changeOf(sample(100), WEEK); assert.deepEqual([causes(big).price, causes(big).fx], [1420, 100]);
});

/* ── 跨年 ── */
/* 年末快照按 10 元、7.0 记 700。12 月 31 日收盘 12 元，元旦才收到，汇率到 7.1。
   2026 年补 10×2×7 ＝ 140；2027 年只剩汇率 10×12×0.1 ＝ 12。合计仍是 152 */
const crossing = (quote, more = {}) => open({ today: '2027-01-01', holdings: [hold(US, 10)], dailySnapshots: [shot('2025-12-31', [[US, 10, 9]]), shot('2026-12-30', [[US, 10, 10]]), shot('2026-12-31', [[US, 10, 10]])], quotes: { [US]: quote }, ...more });
const yearOf = (view, year) => view.returns.years.find((item) => item.year === year);
test('年末成交、元旦才收到：按成交日归上一年，新年只剩汇率，两年合计不变', () => {
  const view = crossing(['2026-12-31', 12]); const [past, now] = [yearOf(view, 2026), yearOf(view, 2027)];
  assert.deepEqual([past.gainCny, past.endNetCny, now.startNetCny, now.gainCny, now.endNetCny], [210, 840, 840, 12, 852]);
  const before = crossing(['', 12]); assert.equal(cents(yearOf(before, 2026).gainCny + yearOf(before, 2027).gainCny), cents(past.gainCny + now.gainCny), '跨年总额不变');
  for (const index of [MONTH, YEAR]) { const found = balanced(view, index); assert.deepEqual([view.history.ranges[index].netChangeCny, causes(found)], [12, { fx: 12 }]); }
  // 近 7 天和近 3 个月的起点在年末以前，跨过去仍看得到完整的 152
  const point = view.history.points.find((item) => item.date === '2026-12-31'); assert.deepEqual([point.netCny, point.recordedNetCny, point.stockCny], [840, 700, 840]);
  // 2026 年的归因也用补上的收盘：10×(12−9)×7 ＝ 210，没有拆不开的
  assert.deepEqual(yearOf(crossing(['2026-12-31', 12], { files: { dates: ['2025-12-31'], rates: {}, prices: { [US]: [9] } } }), 2026).sourcesOfGain.items, [{ key: 'price', amountCny: 210 }]);
  assert.deepEqual([past.book.items[0].price, past.book.items[0].valueCny, past.book.stockCny], [12, 840, 840]); assert.equal(posterOf(view, past, { reveal: true }).gainCny, 210);
});
test('跨年写明归属、汇率和原来的快照', () => {
  const view = crossing(['2026-12-31', 12]);
  has(strip(sheet(view)), '已按成交日算进 2026 年，相差 +¥140', '美元 7.0000', '快照原来记的是 ¥700.00', '两年合计不变', '美元汇率 +¥12');
  has(strip(SHEETS.point(contextOf(view, {})).body ?? ''), ''); has(strip(SHEETS.point({ ...contextOf(view), params: { id: '2026-12-31' } }).body), '按成交日补上，相差 +¥140', '¥700.00');
  for (const id of ['2026', '2027']) has(strip(SHEETS.yearInfo({ ...contextOf(view), params: { id } }).body), '2026 年末的收盘过了年才收到，已按成交日算进 2026 年', '美元按年末的 7.0000');
  has(strip(PAGES.track(contextOf(view, { route: 'track' }))), '按成交日补上收盘');
});
test('没写成交日：不切分，也不说成今年新赚的，写明暂估', () => {
  const view = crossing(['', 12]); const now = yearOf(view, 2027); assert.deepEqual([now.startNetCny, now.gainCny, now.unsettled], [700, 152, true]);
  const text = strip(sheet(view)); has(text, '微软的行情没有写成交日，分不清是不是上一年最后几天的涨跌', '账面收益（估算）', '最近交易日，日期不明'); lacks(text, '1 月 1 日成交');
  // 价格没变就没有这回事
  assert.equal(yearOf(crossing(['', 10], { rates: R0 }), 2027).edges, undefined);
});
test('新年有了新成交：价格文件写明成交日的，仍归上一年；没写明的不猜', () => {
  const quotes = { [US]: ['2027-01-04', 13] }; const dates = ['2026-12-31', '2027-01-01', '2027-01-04'];
  const file = (traded) => ({ dates, rates: { USD: [7, 7.1, 7.1], HKD: [] }, prices: { [US]: [10, 12, 13] }, ...(traded ? { traded: { [US]: traded } } : {}) });
  // 2027：价格 10×1×7.1 ＝ 71，汇率 10×12×0.1 ＝ 12
  const sure = crossing(null, { today: '2027-01-04', quotes, files: file(['2026-12-30', '2026-12-31', '2027-01-04']) }); assert.deepEqual([yearOf(sure, 2026).gainCny, yearOf(sure, 2027).gainCny, causes(balanced(sure, YEAR))], [210, 83, { price: 71, fx: 12 }]);
  const plain = crossing(null, { today: '2027-01-04', quotes, files: file(null) }); assert.deepEqual([yearOf(plain, 2026).gainCny, yearOf(plain, 2027).gainCny, yearOf(plain, 2026).unsettled, yearOf(plain, 2027).unsettled], [70, 223, true, true]); assert.equal(posterOf(plain, yearOf(plain, 2026), { reveal: true }).rough, true);
});
test('年末两个市场：A 股当天已是收盘，美股晚到，只补美股那一份', () => {
  const view = open({ today: '2027-01-01', holdings: [hold(US, 10), hold(A, 100, 2)], dailySnapshots: [shot('2025-12-31', [[US, 10, 10], [A, 100, 20]]), shot('2026-12-31', [[US, 10, 10], [A, 100, 21]])], quotes: { [US]: ['2026-12-31', 12], [A]: ['2026-12-31', 21] } });
  assert.deepEqual([yearOf(view, 2026).gainCny, yearOf(view, 2027).gainCny], [240, 12]);
  // A 股没写成交日，又没有别的凭据，说不清两只当时各按多少算：不动，写明暂估
  const open_ = open({ today: '2027-01-01', holdings: [hold(US, 10), hold(A, 100, 2), hold(B, 100, 3)], dailySnapshots: [shot('2026-12-31', [[US, 10, 10], [A, 100, 21], [B, 100, 5]])], quotes: { [US]: ['2026-12-31', 12], [A]: ['', 21], [B]: ['', 5] } });
  assert.equal(open_.history.points[0].netCny, 3300); has(strip(sheet(open_)), '说不清那天的快照按什么价算的'); balanced(open_, YEAR);
});
test('价格文件的日期是取到的那天：没写成交日的一行，不拿来改年末快照', () => {
  // 文件 12 月 31 日那一行是 12 元，没写哪天成交的；快照按 10 元记，照旧
  const view = crossing(null, { today: '2027-01-04', quotes: { [US]: ['2027-01-04', 13] }, files: { dates: ['2026-12-31', '2027-01-04'], rates: {}, prices: { [US]: [12, 13] } } });
  assert.deepEqual([view.history.points.find((item) => item.date === '2026-12-31').netCny, yearOf(view, 2026).gainCny], [700, 70]);
});
test('年底留过持仓的：年度持仓、占比和年末净资产用同一个收盘', () => {
  const kept = [{ year: 2026, date: '2026-12-31', totalMarketValueCny: 2800, holdings: [{ symbol: US, shares: 10, bucket: 'core', price: 10, currency: 'USD', marketValueCny: 700 }, { symbol: A, shares: 100, bucket: 'core', price: 21, currency: 'CNY', marketValueCny: 2100 }] }];
  // A 股没写成交日，但年底那份持仓写着两只各按多少算，只补美股的 140
  const view = open({ today: '2027-01-01', holdings: [hold(US, 10), hold(A, 100, 2)], yearlyHoldings: kept, dailySnapshots: [shot('2025-12-31', [[US, 10, 10], [A, 100, 20]]), shot('2026-12-31', [[US, 10, 10], [A, 100, 21]])], quotes: { [US]: ['2026-12-31', 12], [A]: ['', 21] } });
  const { book, endNetCny } = yearOf(view, 2026); assert.deepEqual([endNetCny, book.stockCny, book.items.map((item) => [item.symbol, item.price, item.valueCny])], [2940, 2940, [[A, 21, 2100], [US, 12, 840]]]);
});
test('12 月 31 日没有留下快照：不改 30 日的数，写明最后一天的涨跌暂算在下一年', () => {
  const view = crossing(['2026-12-31', 12], { dailySnapshots: [shot('2025-12-31', [[US, 10, 9]]), shot('2026-12-30', [[US, 10, 10]])] });
  assert.deepEqual([view.history.points.at(-2).netCny, yearOf(view, 2026).gainCny, yearOf(view, 2027).gainCny, yearOf(view, 2027).unsettled], [700, 70, 152, true]);
  has(strip(SHEETS.yearInfo({ ...contextOf(view), params: { id: '2027' } }).body), '2026 年 12 月 31 日没有留下快照', '暂时算在 2027 年');
});
test('年末就是当天收盘、以后没有新成交：什么都不动', () => {
  const view = crossing(['2026-12-31', 10], { rates: R0 }); assert.deepEqual([yearOf(view, 2026).edges, yearOf(view, 2027).gainCny, view.history.points.at(-2).closing], [undefined, 0, undefined]);
});

/* ── K2a 首轮整改 ── */
test('没有凭据的年末：过了多少天、换了多少次价，都一直写着暂估', () => {
  const dates = ['2026-12-31', '2027-01-01', '2027-01-04']; const files = { dates, rates: { USD: [7, 7.1, 7.1] }, prices: { [US]: [10, 12, 13] } };
  const says = (view) => strip(SHEETS.yearInfo({ ...contextOf(view), params: { id: '2027' } }).body);
  for (const [today, quote, file] of [['2027-01-01', ['', 12], null], ['2027-01-14', ['', 13], files], ['2027-01-14', ['', 13], null], ['2027-08-18', ['2027-08-17', 20], files], ['2028-03-01', ['2028-02-29', 20], files],
    // 不在公开历史价格里的，只有现价可看
    ['2027-08-18', ['2027-08-17', 20], { ...files, prices: {} }]]) {
    const view = crossing(quote, { today, files: file }); const now = yearOf(view, 2027); const say = `${today} ${quote} ${Boolean(file)}`;
    assert.equal(view.history.points.find((item) => item.date === '2026-12-31').netCny, 700, say); assert.deepEqual([yearOf(view, 2026).unsettled, yearOf(view, 2026).edges.closing.undated], [true, [US]], say); if (now) { assert.equal(now.unsettled, true, say); has(says(view), '说不清是哪天成交的'); }
  }
  const late = crossing(['', 13], { today: '2027-01-14', files }); has(strip(PAGES.annual({ ...contextOf(late, { route: 'annual', ui: { tab: 1 } }), params: { year: '2026' } })), '年末收盘待核实');
  // 价格文件没有、或者年末以后没再更新，现价写明是后来成交的：没有可疑的，刚过年和过了很久都一样
  for (const [today, on] of [['2027-01-04', '2027-01-04'], ['2027-08-18', '2027-08-17']]) for (const file of [null, { dates: ['2026-12-31'], rates: {}, prices: { [US]: [10] } }]) assert.equal(yearOf(crossing([on, 13], { today, files: file }), 2026).edges, undefined, today);
  // 后来取到的一直是同一个价，没有可疑的
  assert.equal(yearOf(crossing(['2027-01-04', 10], { today: '2027-01-04', files: { dates, rates: {}, prices: { [US]: [10, 10, 10] } } }), 2026).edges, undefined);
  // 12 月 31 日没有快照、也没有凭据的，同样标着
  const gone = crossing(['', 13], { today: '2027-01-14', files, dailySnapshots: [shot('2025-12-31', [[US, 10, 9]]), shot('2026-12-30', [[US, 10, 10]])] }); assert.deepEqual([yearOf(gone, 2027).edges.opening.undated, yearOf(gone, 2027).unsettled], [[US], true]);
});
test('有凭据的年末：换价、重开、隔年再看都还在，没写成交日的报价抹不掉', () => {
  const file = { dates: ['2026-12-31', '2027-01-01', '2027-01-04', '2027-08-17'], rates: { USD: [7, 7.1, 7.1, 7.1] }, prices: { [US]: [10, 12, 13, 20] }, traded: { [US]: ['2026-12-30', '2026-12-31', null, '2027-08-16'] } };
  for (const [today, quote] of [['2027-01-04', ['', 13]], ['2027-01-04', ['2027-01-04', 13]], ['2027-08-18', ['', 20]], ['2028-03-01', ['2028-02-29', 20]]]) {
    const view = crossing(quote, { today, files: file }); const past = yearOf(view, 2026); assert.deepEqual([past.gainCny, past.endNetCny, past.unsettled, past.book.items[0].price, posterOf(view, past, { reveal: true }).gainCny], [210, 840, false, 12, 210], today);
    assert.equal(view.history.points.find((item) => item.date === '2026-12-31').recordedNetCny, 700);
  }
  const now = yearOf(crossing(['', 13], { today: '2027-01-04', files: file }), 2027); assert.deepEqual([now.startNetCny, now.gainCny, now.unsettled], [840, 83, false]);
});
test('美股当天晚上看到的还在盘中，不当成收盘；A 股当天就是收盘', () => {
  const file = (symbol) => ({ dates: ['2026-12-31', '2027-01-04'], rates: { USD: [7, 7] }, prices: { [symbol]: [11, 13] }, traded: { [symbol]: ['2026-12-31', '2027-01-04'] } });
  const view = (symbol) => open({ today: '2027-01-04', rates: R0, holdings: [hold(symbol, 10)], dailySnapshots: [shot('2025-12-31', [[symbol, 10, 9]]), shot('2026-12-31', [[symbol, 10, 10]])], files: file(symbol), quotes: { [symbol]: ['2027-01-04', 13] } });
  const [us, cn] = [view(US), view(A)]; assert.deepEqual([yearOf(us, 2026).endNetCny, yearOf(us, 2026).unsettled, yearOf(cn, 2026).endNetCny, yearOf(cn, 2026).unsettled], [700, true, 110, false]);
});
/* ── K2a 第二轮整改：收盘凭据按报价时刻认 ── */
/* 快照按 10 元。收盘 12 元在元旦 09:10 收到；手上或文件里另有一份，看谁说了算 */
const DAY_END = '2026-12-31'; const MORNING = '2027-01-01T01:10:00Z';
const proved = (closes, { price = 13, on = '2027-01-04', taken = '2027-01-05T01:10:00Z', prices = [10, 13, 13], quote = {} } = {}) => {
  const raw = { type: 'portfolio-snapshot', version: 5, nextId: 9, holdings: [hold(US, 10)], rates: R0, showAmounts: true, currentCashCny: 0, currentCashAsOfDate: '2020-01-01', positionOpeningDate: '2020-01-01', trades: [], cashFlows: [], dividendLedger: [], dailySnapshots: [shot('2025-12-31', [[US, 10, 9]]), shot(DAY_END, [[US, 10, 10]])] };
  const market = { ok: true, updatedAt: taken, rates: R1, quotes: { [US]: { symbol: US, price, previousClose: price, currency: 'USD', market: 'US', dividends: [], tradedOn: on, priceUpdatedAt: taken, ...quote } } };
  const view = openLedger(JSON.stringify(raw), { market, today: new Date(taken), prices: { dates: [DAY_END, '2027-01-04', '2027-01-05'], rates: { USD: [7, 7.1, 7.1] }, prices: { [US]: prices }, ...(closes ? { closes: { [US]: closes } } : {}) }, supported: LEDGER_VERSION }).view;
  const past = yearOf(view, 2026); return [past.endNetCny, past.gainCny, posterOf(view, past, { reveal: true }).gainCny, past.unsettled];
};
const KEPT = [840, 210, 210, false]; const GUESS = [700, 70, 70, true];
test('收盘凭据：同一天换了价也还在；旧报价、盘中价顶不掉，更晚的更正顶得掉', () => {
  const closes = { [DAY_END]: [12, MORNING] };
  // 价格列里那一天已经换成 13
  assert.deepEqual(proved(closes), KEPT); assert.deepEqual(proved(null), GUESS);
  assert.deepEqual(proved(closes, { price: 11.5, on: DAY_END, taken: '2027-01-01T00:10:00Z' }), KEPT, '手上的报价更早');
  assert.deepEqual(proved(closes, { price: 11.5, on: DAY_END, taken: '2026-12-31T17:10:00Z' }), KEPT, '手上还是盘中价');
  assert.deepEqual(proved(closes, { price: 11.5, on: DAY_END, taken: '2027-01-01T05:20:00Z', quote: { priceUpdatedAt: '2027-01-01T00:10:00Z' } }), KEPT, '文件较新，这一只的报价更早');
  assert.deepEqual(proved(closes, { price: 12.1, on: DAY_END, taken: '2027-01-01T03:10:00Z' }), [847, 217, 217, false], '更正');
});
test('收盘凭据：报价时刻没过那天的收盘，只是国内过了零点，不算', () => {
  for (const [item, want, say] of [[[12, '2026-12-31T21:29:00Z'], GUESS, '差一分钟'], [[12, '2026-12-31T21:30:00Z'], KEPT, '到点'], [[12, ''], GUESS, '没写时刻'], [[0, MORNING], GUESS, '价格是零'], [null, GUESS, '空的']]) assert.deepEqual(proved({ [DAY_END]: item }), want, say);
  // 没有历史文件，手上只有一个价
  const only = (taken, quote = {}) => { const market = { ok: true, updatedAt: taken, rates: R1, quotes: { [US]: { symbol: US, price: 11.5, previousClose: 10, currency: 'USD', market: 'US', dividends: [], tradedOn: DAY_END, priceUpdatedAt: taken, ...quote } } }; const view = openLedger(JSON.stringify({ type: 'portfolio-snapshot', version: 5, nextId: 9, holdings: [hold(US, 10)], rates: R0, currentCashCny: 0, currentCashAsOfDate: '2020-01-01', trades: [], cashFlows: [], dailySnapshots: [shot('2025-12-31', [[US, 10, 9]]), shot(DAY_END, [[US, 10, 10]])] }), { market, today: new Date('2027-01-01T09:30:00+08:00'), supported: LEDGER_VERSION }).view; const past = yearOf(view, 2026); return [past.endNetCny, past.unsettled]; };
  assert.deepEqual(only(MORNING), [805, false]); assert.deepEqual(only('2026-12-31T17:10:00Z'), [700, true], '盘中价写明暂估');
  assert.deepEqual(only(MORNING, { priceUpdatedAt: undefined }), [700, true], '不拿整份行情的时间顶上');
  assert.deepEqual(only(MORNING, { priceUpdatedAt: '2027-01-01T09:10:00Z' }), [700, true], '报价时刻比整份行情还晚');
});
/* 两只各 10 股，快照都是 10 美元，共 1,400。收盘各自不同 */
const pairOf = (first, second, more = {}) => open({ today: '2027-01-01', holdings: [hold(US, 10), hold(US2, 10, 2)], dailySnapshots: [shot('2025-12-31', [[US, 10, 9], [US2, 10, 10]]), shot('2026-12-31', [[US, 10, 10], [US2, 10, 10]])], files: { dates: ['2025-12-31', '2026-12-31'], rates: { USD: [7, 7] }, prices: { [US]: [9, 10], [US2]: [10, 10] } }, quotes: { [US]: ['2026-12-31', first], [US2]: ['2026-12-31', second] }, ...more });
test('一涨一跌正好抵消：合计不变，持仓、占比、归因和下一年期初都按各自的收盘', () => {
  const view = pairOf(12, 8); const [past, now] = [yearOf(view, 2026), yearOf(view, 2027)];
  assert.deepEqual([past.endNetCny, past.book.stockCny, past.book.items.map((item) => [item.symbol, item.price, item.valueCny])], [1400, 1400, [[US, 12, 840], [US2, 8, 560]]]);
  // 2026：10×(12−9)×7 ＝ 210，10×(8−10)×7 ＝ −140。2027 只有汇率：120×0.1 ＝ 12，80×0.1 ＝ 8
  const gains = (row) => Object.fromEntries(row.sourcesOfGain.companies.map((item) => [item.symbol, item.gainCny])); assert.deepEqual([gains(past), now.startNetCny, now.gainCny], [{ [US]: 210, [US2]: -140 }, 1400, 20]);
  assert.deepEqual(balanced(view, YEAR).companies.map((item) => [item.symbol, item.amountCny]), [[US, 12], [US2, 8]]);
  for (const text of [strip(sheet(view)), strip(SHEETS.point({ ...contextOf(view), params: { id: '2026-12-31' } }).body), strip(SHEETS.yearInfo({ ...contextOf(view), params: { id: '2026' } }).body)]) { has(text, '各公司有涨有跌，合计没有变'); lacks(text, '相差'); }
  // 没有价格文件，说不清原来各按多少算：持仓照样按收盘，不说成补过什么
  const bare = pairOf(12, 8, { files: null }); assert.deepEqual(yearOf(bare, 2026).book.items.map((item) => item.valueCny), [840, 560]); lacks(strip(sheet(bare)), '收盘后来才收到');
});
test('抵消后只差一分：这一分留着，算在上一年', () => {
  // 1 股美元股 ＋0.01 美元 ＝ 0.07 元，A 股 1 股 −0.06 元
  const view = open({ today: '2027-01-01', rates: R0, holdings: [hold(US, 1), hold(A, 1, 2)], dailySnapshots: [shot('2025-12-31', [[US, 1, 10], [A, 1, 20]]), shot('2026-12-31', [[US, 1, 10], [A, 1, 20]])], files: { dates: ['2026-12-31'], rates: {}, prices: { [US]: [10], [A]: [20] } }, quotes: { [US]: ['2026-12-31', 10.01], [A]: ['2026-12-31', 19.94] } });
  assert.deepEqual([yearOf(view, 2026).endNetCny, yearOf(view, 2026).gainCny, yearOf(view, 2027).gainCny, yearOf(view, 2026).book.items.map((item) => item.valueCny)], [90.01, 0.01, 0, [70.07, 19.94]]);
});
test('混合市场里一只有收盘、一只没写：有的逐只补，没写的单独标明', () => {
  const view = open({ today: '2027-01-01', rates: R0, holdings: [hold(US, 10), hold(HK, 10, 2)], dailySnapshots: [shot('2025-12-31', [[US, 10, 10], [HK, 10, 20]]), shot('2026-12-31', [[US, 10, 10], [HK, 10, 20]])], files: { dates: ['2026-12-31'], rates: {}, prices: { [US]: [10], [HK]: [20] } }, quotes: { [US]: ['2026-12-31', 12], [HK]: ['', 21] } });
  const past = yearOf(view, 2026); assert.deepEqual([past.endNetCny, past.book.items.map((item) => [item.symbol, item.valueCny]), past.edges.closing.undated, yearOf(view, 2027).unsettled], [1020, [[US, 840], [HK, 180]], [HK], true]);
  assert.equal(strip(PAGES.annual({ ...contextOf(view, { route: 'annual', ui: { tab: 1 } }), params: { year: '2026' } })).match(/年末收盘待核实/g).length, 1);
});
test('数据详情按市场写成交日：没写的写日期不明，不拿更新的那天顶上', () => {
  const quoted = (list) => { const held = Object.keys(list); const view = open({ today: '2027-01-01', holdings: held.map((symbol, index) => hold(symbol, 10, index + 1)), quotes: list }); return [strip(PAGES.data(contextOf(view, { route: 'data' }))), strip(PAGES.home(contextOf(view))), strip(PAGES.allocation(contextOf(view, { route: 'allocation' })))]; };
  let [data, home, spread] = quoted({ [US]: ['2026-12-31', 12], [HK]: ['', 21] }); has(data, '最近交易日 港股 日期不明 · 美股 2026 年 12 月 31 日'); lacks(data, '港股 1 月 1 日', '最近成交'); has(home, '最近交易日涨跌 · 日期不明'); has(spread, '最近交易日涨跌 · 日期不明');
  [data, home] = quoted({ [US]: ['2026-12-31', 12], [US2]: ['', 8] }); has(data, '最近交易日 美股 2026 年 12 月 31 日、部分日期不明'); has(home, '日期不明');
  [data, home] = quoted({ [US]: ['', 12], [HK]: ['', 21] }); has(data, '最近交易日 港股 日期不明 · 美股 日期不明'); has(home, '日期不明');
  [data, home] = quoted({ [US]: ['2026-12-31', 12] }); has(data, '最近成交 2026 年 12 月 31 日'); lacks(data, '日期不明'); lacks(home, '日期不明');
  // 没有昨收、零涨跌的也一样
  const market = { ok: true, updatedAt: at('2027-01-01'), rates: R0, quotes: { [US]: { symbol: US, price: 12, previousClose: 12, currency: 'USD', market: 'US', tradedOn: '2026-12-31', priceUpdatedAt: at('2027-01-01') }, [HK]: { symbol: HK, price: 21, currency: 'HKD', market: 'HK', priceUpdatedAt: at('2027-01-01') } } };
  const raw = { type: 'portfolio-snapshot', version: 5, holdings: [hold(US, 10), hold(HK, 10, 2)], nextId: 3, rates: R0, trades: [], cashFlows: [], dailySnapshots: [] };
  const view = openLedger(JSON.stringify(raw), { market, today: new Date('2027-01-01T16:00:00'), supported: LEDGER_VERSION }).view; has(strip(PAGES.data(contextOf(view, { route: 'data' }))), '港股 日期不明 · 美股 2026 年 12 月 31 日');
});

/* ── 起点不在年末 ── */
test('平时起点那天的收盘晚到：总数不动，单列成上期补录，不算新涨的', () => {
  // 8 月 11 日快照按 10 元记，当天收盘 11 元次日才到，之后没有再成交。1×10×7 ＝ 70 是起点以前的
  const view = open({ today: '2026-08-18', rates: R0, holdings: [hold(US, 10)], dailySnapshots: [shot('2026-08-11', [[US, 10, 10]])], quotes: { [US]: ['2026-08-11', 11] } });
  const found = balanced(view, WEEK); assert.deepEqual([found.early.amountCny, causes(found), found.restCny, view.history.ranges[WEEK].netChangeCny], [70, {}, 0, 70]);
  has(strip(sheet(view, { range: WEEK })), '主要是上期补录 +¥70', '不是新涨的');
  // 价格文件那天的一行还是旧价，也一样
  const filed = open({ today: '2026-08-18', rates: R0, holdings: [hold(US, 10)], dailySnapshots: [shot('2026-08-11', [[US, 10, 10]])], files: { dates: ['2026-08-11'], rates: {}, prices: { [US]: [10] } }, quotes: { [US]: ['2026-08-11', 11] } });
  assert.deepEqual([balanced(filed, WEEK).early?.amountCny, causes(changeOf(filed, WEEK))], [70, {}]);
});

/* ── 买卖 ── */
test('清仓后再买、分批成交、多币种：买卖本金不算收益', () => {
  /* 微软 10 股 10 → 11 卖光，12 买回 5 股，现价 13。腾讯 100 股 50 → 51，期间 52 加 100 股。现金 20,000 ＋ 770 − 420 − 4,680 ＝ 15,670。
     微软：10×1×7 ＋ 5×1×7.1 ＝ 105.5（买回用 7 的汇率，股价按期末 7.1 折）；汇率 5×12×0.1 ＝ 6
     腾讯：100×2×0.9 ＋ 200×(−1)×0.9 ＝ 0 */
  const view = open({ today: '2026-08-18', holdings: [hold(US, 10), hold(HK, 100, 2)], currentCashCny: 15670, currentCashAsOfDate: '2026-08-14', dailySnapshots: [shot('2026-08-11', [[US, 10, 10], [HK, 100, 50]], 20000)],
    trades: [deal('2026-08-12', US, 'sell', 10, 11), deal('2026-08-14', US, 'buy', 5, 12), deal('2026-08-13', HK, 'buy', 100, 52)], files: { dates: ['2026-08-11'], rates: {}, prices: { [US]: [10], [HK]: [50] } }, quotes: { [US]: ['2026-08-17', 13], [HK]: ['2026-08-18', 51] } });
  const found = balanced(view, WEEK); assert.deepEqual([causes(found), found.restCny, view.history.ranges[WEEK].returnCny], [{ price: 105.5, fx: 6 }, 0, 111.5]);
  has(strip(sheet(view, { range: WEEK })), '期间买卖 2 笔'); assert.equal(found.companies.find((item) => item.symbol === HK), undefined);
});
test('一涨一跌互相抵消：两头都说出来；总数是零也说得清', () => {
  const book = (up, down) => open({ today: '2026-08-18', rates: R0, holdings: [hold(A, 100), hold(B, 100, 2)], dailySnapshots: [shot('2026-08-11', [[A, 100, 20], [B, 100, 10]])], files: { dates: ['2026-08-11'], rates: {}, prices: { [A]: [20], [B]: [10] } }, quotes: { [A]: ['2026-08-18', up], [B]: ['2026-08-18', down] } });
  const view = book(25, 6); const found = balanced(view, WEEK); assert.deepEqual([found.drivers.main.map((item) => item.names), found.drivers.against.names, causes(found)], [[[A]], [B], { price: 100 }]);
  has(strip(sheet(view, { range: WEEK })), '主要是长江电力股价 +¥500 ；抵消最多的是大秦铁路股价 −¥400');
  const zero = book(22, 8); assert.equal(zero.history.ranges[WEEK].netChangeCny, 0); has(strip(sheet(zero, { range: WEEK })), '长江电力股价 +¥200 ；抵消最多的是大秦铁路股价 −¥200');
  // 亏钱的时候主因是跌的那只
  const loss = book(21, 5); assert.deepEqual([balanced(loss, WEEK).drivers.main[0].names, loss.history.ranges[WEEK].netChangeCny], [[B], -400]);
});

/* ── 说不清的 ── */
test('少一只的现价：不给总数，已知的照列，缺的写暂缺，不当成零', () => {
  const view = open({ today: '2026-08-18', holdings: [hold(A, 100), hold(B, 100, 2)], dailySnapshots: [shot('2026-08-11', [[A, 100, 20], [B, 100, 10]])], files: { dates: ['2026-08-11'], rates: {}, prices: { [A]: [20], [B]: [10] } }, quotes: { [A]: ['2026-08-18', 21], [B]: ['', null] } });
  const found = changeOf(view, WEEK); assert.deepEqual([found.whole, causes(found), found.missing, found.restCny], [false, { price: 100 }, [{ symbol: B, why: 'end' }], null]);
  const text = strip(sheet(view, { range: WEEK })); has(text, '已知的主要是长江电力股价 +¥100', '大秦铁路缺现价', '暂缺', '缺的没有当成零'); lacks(text, '大秦铁路 ¥0');
});
test('期初几只都没有价格：合在没拆开的里，写明缺谁', () => {
  const view = open({ today: '2026-08-18', holdings: [hold(A, 100), hold(B, 100, 2)], dailySnapshots: [shot('2026-08-11', [[A, 100, 20], [B, 100, 10]])], quotes: { [A]: ['2026-08-18', 21], [B]: ['2026-08-18', 11] } });
  const found = balanced(view, WEEK); assert.deepEqual([causes(found), found.restCny], [{}, 200]); has(strip(sheet(view, { range: WEEK })), '长江电力、大秦铁路缺期初价格', '没拆开的 +¥200', '分不出各是多少');
});
test('校准现金、改负债不算收益，单独列出', () => {
  const change = { id: 'rv_1', family: 'account', recordId: 'cash', action: 'calibrate', at: at('2026-08-14'), before: { amountCny: 0 }, after: { amountCny: 50, date: '2026-08-14' }, effect: { cash: { delta: 50 } } };
  const view = open({ today: '2026-08-18', rates: R0, liabilityCny: 30, currentCashCny: 50, currentCashAsOfDate: '2026-08-14', revisions: [change], holdings: [hold(A, 100)], dailySnapshots: [shot('2026-08-11', [[A, 100, 20]])], quotes: { [A]: ['2026-08-18', 21] } });
  const found = balanced(view, WEEK); assert.deepEqual([causes(found), found.adjusted.map((item) => [item.key, item.amountCny]), view.history.ranges[WEEK].returnCny, found.restCny], [{ price: 100 }, [['calibrate', 50], ['debt', -30]], 100, 0]);
  has(strip(sheet(view, { range: WEEK })), '校准现金', '更正负债 负债改过');
});

test('一周里入金、股价、汇率、股息、期权、费用都有，又跨了年：每项都是手算的数', () => {
  const item = OPTION_SAMPLES.find(({ id }) => id === 'new-year'); const restore = installFixedClock(item.today, { frozen: true });
  try {
    const view = openLedger(sampleRaw(item), { market: item.market, prices: item.prices, today: new Date() }).view; const found = balanced(view, WEEK);
    assert.deepEqual([view.history.ranges[WEEK].netChangeCny, causes(found), found.restCny], [770, { price: 242, fx: 10, dividend: 20, option: 200, fee: -2 }, 0]);
    assert.deepEqual([view.history.ranges[YEAR].start.netCny, causes(balanced(view, YEAR))], [4458, { fx: 12 }]);
    assert.deepEqual(found.companies.map((one) => [one.symbol, one.amountCny]), [['600900.SH', 320], ['MSFT', 152], ['601006.SH', -2]]);
  } finally { restore(); }
});

/* ── 隐藏金额、来源说明 ── */
test('隐藏金额：主因、展开和读屏都不露金额、方向和先后', () => {
  for (const ui of [{}, { changeBy: 1 }, { changeBy: 2 }]) { const markup = sheet(sample(), { hidden: true, range: WEEK, ui }); lacks(markup, '¥', 'because', 'class="up"', 'class="down"', '主要是', '抵消'); lacks(strip(markup), '10.00', '12.00', '7.1', '120 美元'); }
  const flip = (prices) => strip(sheet(open({ today: '2026-08-18', holdings: [hold(A, 100), hold(B, 100, 2)], dailySnapshots: [shot('2026-08-11', [[A, 100, 20], [B, 100, 10]])], files: { dates: ['2026-08-11'], rates: {}, prices: { [A]: [20], [B]: [10] } }, quotes: { [A]: ['2026-08-18', prices[0]], [B]: ['2026-08-18', prices[1]] } }), { hidden: true, range: WEEK }));
  assert.equal(flip([30, 11]), flip([21, 2]), '涨跌换过来，隐藏后看不出');
});
test('和云端还有没选完的：弹层里也写明是这台设备的数', () => {
  const sync = { status: { unsettled: { kind: 'items', count: 3, at: '2026-08-18T02:00:00Z' } } }; has(strip(sheet(sample(), { range: WEEK, sync })), '这台设备的数，和云端还有 3 处不同', '本机账面收益');
});
test('全部合成样本、四段区间：三种看法都和首页的数对得上', () => {
  let count = 0;
  for (const item of [...SAMPLES, ...OPTION_SAMPLES]) {
    const restore = installFixedClock(item.today, { frozen: true });
    try { const view = openLedger(sampleRaw(item), { market: item.market, prices: item.prices || null, today: new Date() }).view; if (!view) continue;
      for (const index of [0, 1, 2, 3]) { const found = balanced(view, index, `${item.id} ${index}`); if (found?.whole) count += 1; for (const hidden of [false, true]) assert.ok(!/NaN|undefined|Infinity/.test(sheet(view, { range: index, hidden })), `${item.id} ${index}`); } } finally { restore(); }
  }
  assert.ok(count > 40, String(count));
});
