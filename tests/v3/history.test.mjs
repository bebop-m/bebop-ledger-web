/* C2：走势分段、区间起点、收益能不能下结论、行情日期与财报日程。
   样本里的手算答案在 ledger.test.mjs 核对，这里补边界。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';
import { installFixedClock } from '../../src/app/fixed-clock.js';
import { STALE_DAYS, buildHistory, buildPoints, rangeStart } from '../../src/selectors/history.js';
import { layout, nearest, trend } from '../../src/ui/trend.js';
import { createFormat, datedLabel } from '../../src/ui/format.js';
import { strip } from '../../src/ui/components.js';
import { marketNote, netCaption, sortReasons } from '../../src/pages/shared.js';

globalThis.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error('不该写存储'); }, removeItem: () => { throw new Error('不该写存储'); } };
const { openLedger } = await import('../../src/selectors/read-model.js');
const { buildReports } = await import('../../src/selectors/reports.js');

const TODAY = '2026-08-18';
const HELD = { symbol: '600900.SH', shares: 100 };
/* 股票市值由净资产、现金和负债倒推，各项总能加得起来 */
const day = (date, netCny, extra = {}) => ({ date, netCny, totalMarketValueCny: netCny - (extra.cashCny || 0) + (extra.liabilityCny || 0), cashCny: 0, liabilityCny: 0, cashModelActive: true, holdings: [HELD], ...extra });
const live = { netCny: 1000, missing: '', stockCny: 1000, cashCny: 0, liabilityCny: 0, cashModel: true, rates: { HKD: null, USD: null }, holdings: [HELD] };
const history = (originals, extra = {}) => buildHistory({ originals, today: TODAY, live, flows: [], moves: [], receipts: [], quality: [], manual: null, ...extra });
const range = (result, id) => result.ranges.find((item) => item.id === id);
const codes = (item) => item.reasons.map((reason) => reason.code);

const open = (id, change = () => {}) => {
  const sample = structuredClone(SAMPLES.find((item) => item.id === id));
  change(sample);
  const restore = installFixedClock(sample.today, { frozen: true });
  try { return openLedger(sampleRaw(sample), { market: sample.market, reports: sample.reports || null, today: new Date() }).view; } finally { restore(); }
};

test('区间起点：跨年、闰年和大小月', () => {
  assert.equal(rangeStart('month', '2026-01-20'), '2025-12-31');
  assert.equal(rangeStart('month', '2028-03-01'), '2028-02-29');
  assert.equal(rangeStart('month', '2026-08-31'), '2026-07-31');
  assert.equal(rangeStart('year', '2026-01-01'), '2025-12-31');
  assert.equal(rangeStart('week', '2026-01-03'), '2025-12-27');
  assert.equal(rangeStart('quarter', '2026-08-18'), '2026-05-18');
  assert.equal(rangeStart('quarter', '2026-05-31'), '2026-02-28');
  assert.equal(rangeStart('quarter', '2028-05-31'), '2028-02-29');
  assert.equal(rangeStart('quarter', '2026-02-10'), '2025-11-10');
});

test('隔 10 天以内连线，11 天断开；含现金与不含现金之间也断开', () => {
  const segments = (dates, extra = () => ({})) => buildPoints({ originals: dates.map((date) => day(date, 900, extra(date))), today: TODAY, live }).map((point) => point.segment);
  assert.deepEqual(segments(['2026-07-29', '2026-08-08']), [0, 0, 0]);
  assert.deepEqual(segments(['2026-07-28', '2026-08-08']), [0, 1, 1]);
  assert.deepEqual(segments(['2026-08-15', '2026-08-16'], (date) => ({ cashModelActive: date > '2026-08-15' })), [0, 1, 1]);
});

test('没有记下的净资产不当作 0；当天没取到报价的也不当作 0；真的 0 保留', () => {
  const shares = { holdings: [HELD] };
  const none = { holdings: [] };
  const points = buildPoints({ today: TODAY, live, originals: [
    day('2026-08-10', null, none), day('2026-08-11', '', none), { ...day('2026-08-12', 1, none), netCny: undefined }, day('2026-08-13', 'x', none),
    day('2026-08-14', 500, { ...shares, totalMarketValueCny: 0 }), day('2026-08-15', 0, none)
  ] });
  assert.deepEqual(points.map((point) => [point.netCny, point.missing]), [[null, 'net'], [null, 'net'], [null, 'net'], [null, 'net'], [null, 'price'], [0, ''], [1000, '']]);
  assert.deepEqual(points.map((point) => point.segment), [null, null, null, null, null, 0, 0]);
  // 没存汇率时不拿默认汇率冒充
  assert.deepEqual(points[5].rates, { HKD: null, USD: null });
});

test('同一天取最后一条能用的；今天用当前合计；未来的记录不采用', () => {
  const points = buildPoints({ today: TODAY, live, originals: [day('2026-08-16', 1), day('2026-08-16', 2), day('2026-08-16', null), day(TODAY, 7), day('2026-08-19', 8), null, 'x', { netCny: 3 }] });
  assert.deepEqual(points.map((point) => [point.date, point.netCny, point.live]), [['2026-08-16', 2, false], [TODAY, 1000, true]]);
});

test('只算起点日之后、终点日及之前的出入金', () => {
  const flows = ['2026-07-31', '2026-08-01', TODAY, '2026-08-19'].map((date, index) => ({ id: `f${index}`, date, signedCny: 10 ** index }));
  const month = range(history([day('2026-07-31', 500)], { flows, moves: flows.map((item) => ({ date: item.date, amount: item.signedCny })) }), 'month');
  assert.equal(month.netInflowCny, 110);
  assert.deepEqual(month.flows.map((item) => item.id), ['f1', 'f2']);
  assert.equal(month.returnCny, 390);
  assert.equal(month.cashGapCny, -110);
});

test('净出金时净资产减少，收益仍可为正', () => {
  const month = range(history([day('2026-07-31', 5200, { cashCny: 5000 })], { flows: [{ id: 'a', date: '2026-08-02', signedCny: -5000 }], moves: [{ date: '2026-08-02', amount: -5000 }] }), 'month');
  assert.deepEqual([month.netChangeCny, month.netInflowCny, month.returnCny, month.confirmed], [-4200, -5000, 800, true]);
});

test('说不准的每一种情况都不给确定的收益', () => {
  const start = (extra) => [day('2026-07-31', 900, extra)];
  const month = (originals, extra) => range(history(originals, extra), 'month');
  assert.equal(month(start()).confirmed, true);
  for (const [code, item] of [
    ['cash-unproven', month(start({ cashCny: null }))],
    ['cash-unexplained', month(start({ cashCny: 0.01 }))],
    ['liability-unproven', month(start({ liabilityCny: undefined }))],
    ['liability-changed', month([...start(), day('2026-08-05', 900, { liabilityCny: 100 }), day('2026-08-06', 900)])],
    ['quotes-stale', month(start(), { quality: [{ code: 'quotes-stale', date: null }] })]
  ]) { assert.equal(item.confirmed, false, code); assert.ok(codes(item).includes(code), code); assert.equal(item.returnCny, 100, code); }
  // 改过又改回来，两次都要说
  assert.equal(codes(month([...start(), day('2026-08-05', 900, { liabilityCny: 100 }), day('2026-08-06', 900)])).filter((code) => code === 'liability-changed').length, 2);
  const noCash = month(start({ cashModelActive: false }), { live: { ...live, cashModel: false, cashCny: null } });
  assert.deepEqual([noCash.netChangeCny, noCash.returnCny, noCash.confirmed, codes(noCash)], [100, null, false, ['no-cash']]);
  const noPrice = month(start(), { live: { ...live, netCny: null, missing: 'price' } });
  assert.deepEqual([noPrice.start.netCny, noPrice.netChangeCny, noPrice.returnCny, codes(noPrice)], [900, null, null, ['price-missing']]);
});

test('起点缺失时往后找，不往前借', () => {
  const month = range(history([day('2026-07-30', 1), day('2026-08-03', 900)]), 'month');
  assert.deepEqual([month.start.date, month.exactStart, month.boundary], ['2026-08-03', false, '2026-07-31']);
  const none = range(history([day('2026-07-30', 1)]), 'month');
  assert.deepEqual([none.start, none.netChangeCny, none.netInflowCny, codes(none)], [null, null, null, ['no-start']]);
});

test('起点之前的流水补记进来，现金对不上，标为待核对', () => {
  // 7 月 20 日的入金在 8 月才补记：起点快照不含它，现在的现金含它
  const view = open('normal', (sample) => { sample.ledger.cashFlows.push({ id: 'late', date: '2026-07-20', type: 'deposit', amountCny: 1000 }); sample.ledger.currentCashCny += 1000; });
  const month = view.history.ranges[1];
  assert.deepEqual([month.netInflowCny, month.cashGapCny, month.confirmed, codes(month)], [10000, 1000, false, ['cash-unexplained']]);
});

test('改掉任何一笔期间流水，本月收益都不再算数', () => {
  for (const change of [
    (ledger) => { ledger.cashFlows.at(-1).amountCny += 100; }, (ledger) => { ledger.trades.at(-1).price += 1; },
    (ledger) => { ledger.ipoRounds[0].costPerShare += 1; }, (ledger) => { ledger.dividendLedger.find((item) => item.id === 'div_10').netCny += 1; }, (ledger) => { ledger.currentCashCny += 1; }
  ]) { const month = open('normal', (sample) => change(sample.ledger)).history.ranges[1]; assert.equal(month.confirmed, false); assert.ok(codes(month).includes('cash-unexplained')); }
});

test('行情不是今天的就写明哪一天，停太久则收益待核对', () => {
  const on = (updatedAt) => open('normal', (sample) => { sample.market.updatedAt = updatedAt; });
  const recent = on('2026-08-14T07:00:00Z');
  assert.deepEqual([recent.market.isToday, recent.market.date, recent.market.stale, recent.history.ranges[1].confirmed], [false, '2026-08-14', false, true]);
  assert.equal(on('2026-08-11T07:00:00Z').market.stale, false);
  const old = on('2026-08-10T07:00:00Z');
  assert.equal(old.market.stale, true);
  assert.deepEqual(codes(old.history.ranges[1]), ['quotes-stale']);
  for (const value of ['', undefined, '昨天']) assert.deepEqual([on(value).market.date, on(value).market.stale], [null, true]);
});

test('这次行情里没有的公司，沿用旧报价但不合计涨跌', () => {
  const view = open('normal', (sample) => { sample.ledger.quotes = { '600900.SH': { ...sample.market.quotes['600900.SH'] } }; delete sample.market.quotes['600900.SH']; });
  assert.deepEqual(view.market.fromLedger, ['600900.SH']);
  assert.equal(view.totals.netCny, 368420.6);
  assert.deepEqual([view.market.dailyPnlCny, view.market.dailyRate], [null, null]);
  assert.deepEqual(codes(view.history.ranges[1]), ['quotes-saved']);
});

test('行情整份没取到时，不拿 0 或默认汇率充数', () => {
  const view = open('normal', (sample) => { sample.market = null; });
  assert.equal(view.totals.netCny, null);
  assert.equal(view.market.loaded, false);
  assert.equal(view.history.points.at(-1).netCny, null);
  assert.equal(view.history.ranges[3].returnCny, null);
});

/* ── C2 首轮验收整改 ── */
const month = (view) => view.history.ranges[1];
const summary = (item) => [item.start?.netCny, item.netChangeCny, item.returnCny, item.confirmed, codes(item).join(',')];

test('C2-01 昨收只认这次行情给的：缺字段、空值、0、负数、文字都不拿旧昨收顶替', () => {
  for (const saved of [null, 25, 30]) {
    for (const value of [undefined, null, '', 0, -1, 'x']) {
      const view = open('normal', (sample) => {
        const quote = sample.market.quotes['600900.SH'];
        if (saved) sample.ledger.quotes = { '600900.SH': { ...quote, price: 26, previousClose: saved } };
        if (value === undefined) delete quote.previousClose; else quote.previousClose = value;
      });
      const name = `旧昨收 ${saved}，这次 ${value}`;
      assert.deepEqual([view.market.dailyPnlCny, view.market.dailyRate, view.market.dailyBaseCny, view.totals.dailyPnlCny], [null, null, null, null], name);
      assert.deepEqual(view.completeness.missingPrevious, ['600900.SH'], name);
      const row = view.holdings.find((item) => item.symbol === '600900.SH');
      assert.deepEqual([row.price, row.marketValueCny, row.dailyPnlCny, view.totals.netCny, month(view).confirmed], [28.65, 57300, null, 368420.6, true], name);
    }
  }
  // 对照：昨收齐全时，账本里有没有旧报价都一样
  const whole = open('normal', (sample) => { sample.ledger.quotes = { '600900.SH': { ...sample.market.quotes['600900.SH'], price: 26, previousClose: 25 } }; });
  assert.deepEqual([whole.market.dailyPnlCny, whole.completeness.missingPrevious], [-1264, []]);
});

test('C2-01 这次没给现价时沿用旧现价并标明，不当作 0，也不和这次的昨收凑成涨跌', () => {
  for (const price of [null, 0, -3]) {
    const view = open('normal', (sample) => { const quote = sample.market.quotes['600900.SH']; sample.ledger.quotes = { '600900.SH': { ...quote } }; quote.price = price; });
    assert.deepEqual([view.totals.netCny, view.market.fromLedger, view.market.dailyPnlCny, codes(month(view)).join()], [368420.6, ['600900.SH'], null, 'quotes-saved'], String(price));
  }
});

test('C2-02 漏记打新在途的快照补上再比，已含的不重复加，说不清的不下结论', () => {
  const change = (edit) => month(open('ipo-span', ({ ledger }) => edit(ledger.dailySnapshots.find((item) => item.date === '2026-07-31'), ledger)));
  assert.deepEqual(summary(change(() => {})), [100700, 900, 900, true, 'transit-added']);
  assert.deepEqual(summary(change((start) => { start.netCny = 100700; })), [100700, 900, 900, true, '']);
  // 只含了一部分，或者多出一截，都不猜
  for (const netCny of [95900, 90901, 105700]) assert.deepEqual([change((start) => { start.netCny = netCny; })].map((item) => [item.start.netCny, item.confirmed, codes(item).join()])[0], [netCny, false, 'net-mismatch']);
  // 四舍五入差一两分不算对不上
  assert.equal(change((start) => { start.netCny = 90900.01; }).confirmed, true);
  // 起点记录不全，不能断定含没含
  assert.deepEqual(codes(change((start) => { start.cashCny = null; })), ['cash-unproven', 'net-unproven']);
  assert.deepEqual(codes(change((start) => { delete start.totalMarketValueCny; })), ['shares-unproven', 'net-unproven']);
});

test('C2-02 在途按起点那天剩下的股数算，不拿今天的在途补历史', () => {
  // 到 7 月 31 日：A 全在途，B 卖过 400 股，C 已清仓。今天只剩 A
  const view = open('ipo-span');
  assert.deepEqual(view.history.points.map((point) => [point.date, point.recordedNetCny, point.transitCny, point.netCny, point.makeup]), [
    ['2026-06-30', 100000, 0, 100000, 'whole'], ['2026-07-31', 90900, 9800, 100700, 'added'], ['2026-08-05', 101600, 5000, 101600, 'whole'],
    ['2026-08-11', 96600, 5000, 101600, 'added'], ['2026-08-18', 101600, 5000, 101600, 'whole']
  ]);
  // 后来全部卖出：起点的在途仍要补，收益只剩卖出差价
  const sold = month(open('ipo-span', ({ ledger }) => { ledger.ipoRounds[0].sells = [{ id: 's', date: '2026-08-14', shares: 500, price: 11 }]; ledger.currentCashCny += 5500; }));
  assert.deepEqual(summary(sold), [100700, 1400, 1400, true, 'transit-added']);
});

test('C2-02 过后才补记的打新，缴款当时还在现金里，不再加一遍', () => {
  const item = month(open('ipo-span', ({ ledger }) => {
    ledger.ipoRounds = [{ ...ledger.ipoRounds[0], cashTrackedCny: -5000, createdAt: '2026-08-06T02:00:00Z', updatedAt: '2026-08-06T02:00:00Z' }];
    ledger.currentCashCny = 95000;
    ledger.dailySnapshots = [{ ...ledger.dailySnapshots[0], date: '2026-07-31' }];
  }));
  // 8 月 6 日才扣的款，从现金就看得出来，不用使用者去查
  assert.deepEqual([item.start.netCny, item.netChangeCny, item.confirmed, codes(item).join()], [100000, 0, true, '']);
});

test('C2-03 汇率的数值和来源一起定：只认正数，没有就用账本的并写明，都没有才用默认并停止确认', () => {
  const rates = (now, saved) => open('fallback', (sample) => { sample.market.rates = { ...sample.market.rates, HKD: now }; sample.ledger.rates = { ...sample.ledger.rates, HKD: saved }; });
  for (const bad of [null, '', 0, -1, 'x', undefined, false]) {
    const view = rates(bad, 0.9146);
    assert.deepEqual([view.market.rates.HKD, view.holdings.find((item) => item.symbol === '00941.HK').fxRate, view.totals.netCny], [{ value: 0.9146, source: 'ledger' }, 0.9146, 117305.6], String(bad));
    assert.deepEqual([month(view).confirmed, codes(month(view)).join()], [false, 'fx-saved'], String(bad));
    const none = rates(bad, bad);
    assert.deepEqual([none.market.rates.HKD, none.completeness.defaultFx, month(none).confirmed, codes(month(none)).join()], [{ value: null, source: 'default' }, ['00941.HK'], false, 'fx-default'], String(bad));
    assert.ok(none.totals.netCny > 38650, '不能把港股折成 0 或负数');
  }
  assert.deepEqual([rates(0.9, 0.9146).market.rates.HKD, month(rates(0.9, 0.9146)).confirmed], [{ value: 0.9, source: 'market' }, true]);
});

test('C2-03 起点那天也要有所需的汇率；用不到的币种不影响结论', () => {
  for (const bad of [undefined, null, 0, -1]) {
    const change = (id, currency) => month(open(id, (sample) => { sample.market.rates.HKD = 0.9146; sample.ledger.dailySnapshots.forEach((item) => { item.rates = { ...item.rates, [currency]: bad }; }); }));
    assert.deepEqual([change('fallback', 'HKD').confirmed, codes(change('fallback', 'HKD')).join()], [false, 'fx-unproven'], String(bad));
    assert.equal(change('fallback', 'USD').confirmed, true, String(bad));
    assert.equal(change('normal', 'HKD').confirmed, true, String(bad));
  }
  // 只有人民币持股时，这次行情没给港元也不受影响
  assert.equal(month(open('normal', (sample) => { sample.market.rates.HKD = null; })).confirmed, true);
});

test('C2-04 没有成交的持股变化要列出是哪只、差多少、从哪天起', () => {
  assert.deepEqual(month(open('amended')).reasons, [{ code: 'cash-moved', amountCny: 1000, date: '2026-08-09' }, { code: 'shares-unexplained', symbol: '600900.SH', shares: 100, since: '2026-08-11', date: '2026-08-18' }]);
  // 中途改过又改回来，两头相等也要说
  const between = month(open('amended', ({ ledger }) => { ledger.holdings[0].quantity = 1000; ledger.dailySnapshots[1].cashCny = 20000; ledger.dailySnapshots[1].holdings[0].shares = 1200; ledger.dailySnapshots[1].totalMarketValueCny = 28000; ledger.dailySnapshots[1].netCny = 48000; }));
  assert.deepEqual(between.reasons, [{ code: 'shares-moved', symbol: '600900.SH', shares: 200, date: '2026-08-09' }]);
  // 起点有市值却一只持股都没列，无从核对
  assert.ok(codes(month(open('amended', ({ ledger }) => { ledger.dailySnapshots[0].holdings = []; }))).includes('shares-unproven'));
});

test('C2-04 有记录可对的变化不误报：成交、入金、股息，当天晚记和过后补记', () => {
  const base = ({ ledger }) => { ledger.holdings[0].quantity = 1000; ledger.dailySnapshots.forEach((item) => { item.cashCny = 20000; item.netCny = 48000; }); };
  const stamp = (date) => ({ createdAt: `${date}T09:00:00Z`, updatedAt: `${date}T09:00:00Z` });
  const result = (edit) => { const item = month(open('amended', (sample) => { base(sample); edit(sample.ledger); })); return [item.returnCny, item.confirmed, codes(item).join()]; };
  assert.deepEqual(result(() => {}), [0, true, '']);
  // 8 月 9 日的买入和入金：9 日的快照先写好了，11 日的已经包含
  const entered = (ledger, date) => {
    ledger.trades = [{ id: 't', date: '2026-08-09', symbol: '600900.SH', side: 'buy', shares: 100, price: 28, currency: 'CNY', fxRate: 1, feeCny: 0, ...stamp(date) }];
    ledger.cashFlows = [{ id: 'f', date: '2026-08-09', type: 'deposit', amountCny: 5000, ...stamp(date) }];
    ledger.currentCashCny = 22200;
  };
  const caughtUp = (ledger) => Object.assign(ledger.dailySnapshots[2], { cashCny: 22200, netCny: 53000, totalMarketValueCny: 30800, holdings: [{ symbol: '600900.SH', shares: 1100 }] });
  assert.deepEqual(result((ledger) => { entered(ledger, '2026-08-09'); caughtUp(ledger); }), [0, true, '']);
  // 过后补记，9 日和 11 日两份快照都还没含它
  assert.deepEqual(result((ledger) => entered(ledger, '2026-08-13')), [0, true, '']);
  // 记录早就在了，11 日的快照却没有它：前后都对得上，差的正好是这两笔，是同步晚了，补上就行
  assert.deepEqual(result((ledger) => entered(ledger, '2026-08-09')), [0, true, 'late-filled']);
  // 差的不是哪几笔记录，就是那天改过，照旧存疑
  assert.deepEqual(result((ledger) => { entered(ledger, '2026-08-09'); ledger.dailySnapshots[2].cashCny -= 300; ledger.dailySnapshots[2].netCny -= 300; }), [0, false, 'cash-moved,shares-moved']);
  assert.deepEqual(result((ledger) => {
    ledger.dividendLedger = [{ id: 'd', symbol: '600900.SH', exDate: '2026-08-05', payDate: '2026-08-05', receivedDate: '2026-08-05', amountPerShare: 0.5, shares: 1000, netCny: 500, currency: 'CNY', confirmed: true, confidence: 'confirmed', ...stamp('2026-08-10') }];
    ledger.currentCashCny = 20500; Object.assign(ledger.dailySnapshots[2], { cashCny: 20500, netCny: 48500 });
  }), [500, true, '']);
});

test('C2-06 行情日期比今天晚，不算新鲜也不算过期，单独提示并停止确认', () => {
  const on = (updatedAt, change = () => {}) => open('ahead', (sample) => { sample.market.updatedAt = updatedAt; change(sample); });
  for (const [value, ahead] of [['2026-08-20T07:00:00Z', true], ['2026-08-19T07:00:00Z', true], ['2026-08-18T07:00:00Z', false], ['2026-08-17T07:00:00Z', false]]) {
    const view = on(value);
    assert.deepEqual([view.market.ahead, view.market.stale, month(view).confirmed, view.totals.netCny], [ahead, false, !ahead, 48000], value);
  }
  // 时间异常、缺项、口径不同各说各的，不互相掩盖
  const several = on('2026-08-20T07:00:00Z', (sample) => { sample.ledger.quotes = sample.market.quotes; sample.market.quotes = { '600036.SH': { price: 1, previousClose: 1 } }; delete sample.ledger.dailySnapshots[0].liabilityCny; });
  assert.deepEqual(codes(month(several)), ['liability-unproven', 'quotes-ahead', 'quotes-saved']);
  const old = on('2026-08-01T07:00:00Z', (sample) => { sample.ledger.quotes = sample.market.quotes; sample.market.quotes = { '600036.SH': { price: 1, previousClose: 1 } }; });
  assert.deepEqual(codes(month(old)), ['quotes-stale', 'quotes-saved']);
});

/* ── C2 第二轮验收整改 ── */
const reasonsOf = (view) => [month(view).confirmed, codes(month(view)).join()];

test('C2-07 旧价格和旧汇率：看持股实际用了哪里的，不看文件时间，也不看文件里有没有别的公司', () => {
  const old = (sample) => { sample.market.updatedAt = '2026-08-18T07:00:00Z'; return sample.market.quotes['600900.SH']; };
  const other = { '600036.SH': { price: 40, previousClose: 39, currency: 'CNY', market: 'CN' } };
  const empty = {
    空表: (sample) => { sample.market.quotes = {}; }, 没有这个字段: (sample) => { delete sample.market.quotes; }, 字段是空值: (sample) => { sample.market.quotes = null; },
    只有别的公司: (sample) => { sample.market.quotes = other; }, 有这只但没有价格: (sample) => { sample.market.quotes = { '600900.SH': { previousClose: 28 } }; }
  };
  for (const price of [36, 21]) {
    for (const [name, edit] of Object.entries(empty)) {
      const view = open('ahead', (sample) => { sample.ledger.quotes = { '600900.SH': { ...old(sample), price } }; edit(sample); });
      assert.deepEqual([reasonsOf(view), view.market.fromLedger, view.market.dailyPnlCny, month(view).returnCny], [[false, 'quotes-saved'], ['600900.SH'], null, (price - 28) * 1000], `${name} ${price}`);
    }
    // 整份都没有时，时间也不知道
    const none = open('ahead', (sample) => { sample.ledger.quotes = { '600900.SH': { ...old(sample), price } }; sample.market = null; });
    assert.deepEqual(reasonsOf(none), [false, 'quotes-stale,quotes-saved']);
  }
  // 对照：这次有报价时，账本里存着什么都不影响
  assert.deepEqual(reasonsOf(open('ahead', (sample) => { sample.ledger.quotes = { '600900.SH': { ...old(sample), price: 36 } }; })), [true, '']);
  // 现价有、只缺昨收，仍按 C2-01：涨跌不合计，收益照常
  const noPrevious = open('ahead', (sample) => { delete old(sample).previousClose; });
  assert.deepEqual([reasonsOf(noPrevious), noPrevious.market.dailyPnlCny], [[true, ''], null]);
  // 价格齐全，只有汇率是旧的
  assert.deepEqual(reasonsOf(open('fallback')), [false, 'fx-saved']);
  // 没有持股就用不到报价，行情空着或没有都不影响
  for (const value of [null, { updatedAt: '2026-08-18T07:00:00Z' }]) assert.deepEqual(reasonsOf(open('ipo-span', (sample) => { sample.market = value; })), [true, 'transit-added']);
});

/* 期初 1,000 股、现金 20,000。snaps 写 8 月 9 日和 11 日快照里的股数、现金；最后是今天的实际数 */
const stamped = (date) => ({ createdAt: `${date}T09:00:00Z`, updatedAt: `${date}T09:00:00Z` });
const deal = (id, side, shares, on = '2026-08-09', date = '2026-08-09') => ({ id, date, symbol: '600900.SH', side, shares, price: 28, currency: 'CNY', fxRate: 1, feeCny: 0, cashTrackedCny: (side === 'buy' ? -28 : 28) * shares, ...stamped(on) });
const posted = ({ trades = [], flows = [], snaps, cash }) => month(open('amended', ({ ledger }) => {
  Object.assign(ledger, { trades, cashFlows: flows, currentCashCny: cash }); ledger.holdings[0].quantity = 1000;
  snaps.forEach(([shares, cashCny], index) => { ledger.dailySnapshots[index + 1] = { ...ledger.dailySnapshots[index + 1], holdings: [{ symbol: '600900.SH', shares }], cashCny, totalMarketValueCny: shares * 28, netCny: shares * 28 + cashCny }; });
}));

test('C2-04b 一笔成交要么整笔已记，要么整笔没记，不能股数和现金各说各的', () => {
  const buy = (first) => posted({ trades: [deal('t', 'buy', 100)], snaps: [first, [1100, 17200]], cash: 17200 });
  for (const first of [[1000, 20000], [1100, 17200]]) assert.deepEqual([buy(first).confirmed, codes(buy(first)).join()], [true, ''], String(first));
  assert.deepEqual(buy([1000, 17200]).reasons, [{ code: 'posting-split', date: '2026-08-09', amountCny: 0, transitCny: null, shares: [{ symbol: '600900.SH', shares: -100 }] }]);
  assert.deepEqual(buy([1100, 20000]).reasons, [{ code: 'posting-split', date: '2026-08-09', amountCny: 2800, transitCny: null, shares: [] }]);
  assert.equal(buy([1100, 20000]).returnCny, 0);
  const sell = (first) => codes(posted({ trades: [deal('t', 'sell', 100)], snaps: [first, [900, 22800]], cash: 22800 })).join();
  assert.deepEqual([[1000, 20000], [900, 22800], [900, 20000], [1000, 22800]].map(sell), ['', '', 'posting-split', 'posting-split']);
});

test('C2-04b 同一天有几笔时，只要有一组整笔的组合说得通就不误报', () => {
  const trades = [deal('a', 'buy', 100), deal('b', 'buy', 300)];
  const flows = [{ id: 'f', date: '2026-08-09', type: 'deposit', amountCny: 2800, ...stamped('2026-08-09') }];
  const result = (first) => codes(posted({ trades, flows, snaps: [first, [1400, 11600]], cash: 11600 })).join();
  // 只记了 a；只记了 b；三笔都没记；只记了入金
  for (const first of [[1100, 17200], [1300, 11600], [1000, 20000], [1000, 22800]]) assert.equal(result(first), '', String(first));
  // 记了 a 的股数，却扣了 b 的钱
  assert.equal(result([1100, 11600]), 'posting-split');
  // a 的现金没扣，但入金记了，正好补上：a 整笔没记时股数应是 1,000
  assert.equal(result([1100, 20000]), '');
  assert.equal(result([1200, 20000]), 'shares-moved');
});

test('C2-04b 过后补记的同样整笔判断；记进去以后不能又少掉', () => {
  const late = (snaps) => posted({ trades: [deal('t', 'buy', 100, '2026-08-13')], snaps, cash: 17200 }).reasons;
  assert.deepEqual(late([[1000, 20000], [1000, 20000]]), []);
  assert.deepEqual(late([[1000, 20000], [1100, 17200]]), []);
  assert.deepEqual(late([[1000, 20000], [1100, 20000]]).map((item) => [item.code, item.date]), [['posting-split', '2026-08-11']]);
  assert.deepEqual(late([[1100, 17200], [1000, 20000]]), [{ code: 'posting-dropped', date: '2026-08-11', amountCny: 2800, transitCny: null, shares: [{ symbol: '600900.SH', shares: -100 }] }]);
  // 只有现金的流水也一样
  const flow = { id: 'f', date: '2026-08-08', type: 'deposit', amountCny: 5000, ...stamped('2026-08-13') };
  const flows = (snaps) => codes(posted({ flows: [flow], snaps, cash: 25000 })).join();
  assert.deepEqual([flows([[1000, 20000], [1000, 25000]]), flows([[1000, 25000], [1000, 20000]])], ['', 'posting-dropped']);
  // 两笔一样的入金分不出哪笔先记，先少一笔再齐全仍说得通
  const twin = [flow, { ...flow, id: 'g' }];
  assert.deepEqual(codes(posted({ flows: twin, snaps: [[1000, 20000], [1000, 25000]], cash: 30000 })), []);
  // 11 日差 5,000，可能是第一笔没记，也可能是后两笔没记。9 日的现金说明是后两笔，要都试过才知道
  const several = [['a', '2026-08-08', 5000], ['b', '2026-08-08', 3000], ['c', '2026-08-10', 2000]].map(([id, date, amountCny]) => ({ ...flow, id, date, amountCny }));
  assert.deepEqual(codes(posted({ flows: several, snaps: [[1000, 25000], [1000, 25000]], cash: 30000 })), []);
});

test('C2-04b 打新缴款和卖出，现金与在途也要一起说得通', () => {
  // 8 月 5 日卖出 600 股：现金多 5,700，在途少 4,800
  const result = (cashCny, transit) => codes(month(open('ipo-span', ({ ledger }) => { Object.assign(ledger.dailySnapshots[2], { cashCny, netCny: cashCny + transit }); }))).filter((code) => code !== 'transit-added').join();
  assert.deepEqual([result(96600, 5000), result(90900, 9800)], ['', '']);
  assert.deepEqual([result(96600, 9800), result(90900, 5000)], ['posting-split', 'posting-split']);
  // 不含在途的快照证明不了什么，只按现金核对
  assert.deepEqual([result(96600, 0), result(90900, 0)], ['', '']);
});

test('C2-04b 一次补记很多笔也算得完', () => {
  const flows = Array.from({ length: 40 }, (_, index) => ({ id: `f${index}`, date: '2026-08-08', type: 'deposit', amountCny: 100, ...stamped('2026-08-13') }));
  const started = performance.now();
  assert.equal(posted({ flows, snaps: [[1000, 23000], [1000, 23400]], cash: 24000 }).confirmed, true);
  assert.ok(performance.now() - started < 2000);
});

test('C2-05b 没填现金就写未含现金，净资产正好是 0 也写；填了 0 或账本是空的不写', () => {
  const caption = (id, change) => netCaption(open(id, change), '净资产');
  assert.equal(caption('offset'), '净资产 · 未含现金');
  assert.equal(caption('offset', ({ ledger }) => { ledger.currentCashCny = 0; ledger.currentCashAsOfDate = '2026-08-18'; }), '净资产');
  assert.equal(caption('missing-cost'), '净资产 · 未含现金');
  // 没有持股，只有负债
  assert.equal(caption('empty', ({ ledger }) => { ledger.liabilityCny = 100; }), '净资产 · 未含现金');
  assert.equal(caption('empty'), '净资产');
});

/* ── C2 第三轮验收整改 ── */
/* 资产始终 50,000。day 那天缴款 5,000 或按成本卖出，snap 是那天快照里的 [现金, 净资产] */
const ipoOn = (day, sale, snap, change = () => {}) => open('ipo-day', ({ ledger }) => {
  const next = (step) => new Date(Date.parse(`${day}T00:00:00Z`) + step * 86400000).toISOString().slice(0, 10);
  const [round] = ledger.ipoRounds; const point = (date, [cashCny, netCny]) => ({ ...ledger.dailySnapshots[0], date, cashCny, netCny });
  ledger.ipoRounds = [{ ...round, buyDate: sale ? '2026-07-20' : day, createdAt: `${sale ? '2026-07-20' : day}T08:00:00Z`, updatedAt: `${day}T08:00:00Z`, sells: sale ? [{ ...round.sells[0], date: day }] : [] }];
  ledger.currentCashCny = sale ? 50000 : 45000;
  const [before, later] = sale ? [[45000, 50000], [50000, 50000]] : [[50000, 50000], [45000, 50000]];
  ledger.dailySnapshots = [point(next(-1), before), point(day, snap), point(next(1), later)];
  change(ledger);
});
test('C2-02b 打新当天的快照，用前后的现金认出写在记账前还是后，不造出涨跌', () => {
  for (const day of ['2026-07-31', '2026-08-11']) {
    for (const [sale, snap] of [[false, [50000, 50000]], [false, [45000, 45000]], [false, [45000, 50000]], [true, [45000, 45000]], [true, [45000, 50000]], [true, [50000, 50000]]]) {
      const view = ipoOn(day, sale, snap); const range = view.history.ranges[day.endsWith('31') ? 1 : 0]; const name = `${day} ${sale ? '卖出' : '缴款'} ${snap}`;
      assert.deepEqual(view.history.points.map((point) => point.netCny), [50000, 50000, 50000, 50000], name);
      assert.deepEqual([range.start.date, range.netChangeCny, range.returnCny, range.confirmed], [day, 0, 0, true], name);
      assert.equal(view.history.points[1].recordedNetCny, snap[1], name);
    }
  }
});
test('C2-02b 实在分不清的那天不画也不作起点，不猜数字；快照原文留着', () => {
  // 当天现金 47,000，缴款前后都对不上
  const view = ipoOn('2026-07-31', false, [47000, 47000]); const item = month(view); const point = view.history.points[1];
  assert.deepEqual([point.netCny, point.missing, point.recordedNetCny], [null, 'timing', 47000]);
  assert.deepEqual([item.start.date, item.exactStart, item.netChangeCny, item.returnCny, item.confirmed], ['2026-08-01', false, 0, 0, true]);
  // 当天还出金 5,000：没记的可能是缴款，也可能是出金，两种答案的净资产不同
  const either = ipoOn('2026-07-31', false, [45000, 45000], (ledger) => {
    ledger.cashFlows = [{ id: 'f', date: '2026-07-31', type: 'withdrawal', amountCny: 5000, ...stamped('2026-07-31') }]; ledger.currentCashCny = 40000; Object.assign(ledger.dailySnapshots[2], { cashCny: 40000, netCny: 45000 });
  });
  assert.deepEqual([either.history.points[1].netCny, either.history.points[1].missing], [null, 'timing']);
  // 之后校准过现金，后面的记录对不上，就用前一天的来认
  const recalibrated = ipoOn('2026-07-31', false, [50000, 50000], (ledger) => { ledger.currentCashCny = 44000; Object.assign(ledger.dailySnapshots[2], { cashCny: 44000, netCny: 49000 }); });
  assert.deepEqual([recalibrated.history.points[1].netCny, month(recalibrated).cashGapCny, codes(month(recalibrated)).join()], [50000, -1000, 'cash-unexplained']);
  // 当天同额入金：现金没动，说明两笔都记了，或者都没记。按都记了算，入金不会被当成赚的
  const both = month(ipoOn('2026-07-31', false, [50000, 50000], (ledger) => {
    ledger.cashFlows = [{ id: 'f', date: '2026-07-31', type: 'deposit', amountCny: 5000, ...stamped('2026-07-31') }]; ledger.currentCashCny = 50000; Object.assign(ledger.dailySnapshots[2], { cashCny: 50000, netCny: 55000 });
  }));
  assert.deepEqual([both.start.netCny, both.netInflowCny, both.returnCny, both.confirmed], [55000, 0, 0, true]);
});
test('C2-02b 起点当天、写完快照才记的入金算进净入金，不当成赚的，也不用核对', () => {
  const item = month(open('amended', ({ ledger }) => {
    ledger.holdings[0].quantity = 1000; ledger.currentCashCny = 25000; ledger.cashFlows = [{ id: 'f', date: '2026-07-31', type: 'deposit', amountCny: 5000, ...stamped('2026-07-31') }];
    ledger.dailySnapshots.slice(1).forEach((point) => Object.assign(point, { cashCny: 25000, netCny: 53000 }));
  }));
  assert.deepEqual([item.start.netCny, item.netInflowCny, item.returnCny, item.confirmed, item.flows.map((flow) => flow.id)], [48000, 5000, 0, true, ['f']]);
});
test('行情的状况只说一句，不列名单', () => {
  // 系统自己的问题不算使用者的待办；流水和成交对不上才是
  assert.deepEqual(['late', 'offline', 'ahead', 'saved-only', 'fallback', 'half-posted', 'revised', 'amended'].map((id) => sortReasons(month(open(id))).asks.length), [0, 0, 0, 0, 0, 0, 1, 1]);
  const nameOf = (symbol) => symbol; const say = (id, change) => marketNote({ view: open(id, change), nameOf });
  assert.deepEqual(['normal', 'late', 'offline', 'ahead', 'saved-only', 'fallback', 'all-cash'].map((id) => say(id)), [
    '', '行情未更新，按 8 月 1 日报价估算。', '行情未更新，按上次报价估算。', '行情日期有误，按现有报价估算。', '行情未更新，按上次报价估算。', '港元汇率未更新，按上次汇率估算。', '']);
  const drop = (count) => (sample) => { sample.ledger.quotes = { ...sample.market.quotes }; Object.keys(sample.market.quotes).filter((key) => ['600900.SH', '600036.SH', '601006.SH'].includes(key)).slice(0, count).forEach((key) => { delete sample.market.quotes[key]; }); };
  assert.match(say('normal', drop(1)), /^\S+ ?报价未更新，按上次报价估算。$/); assert.equal(say('normal', drop(3)), '3 只持仓报价未更新，按上次报价估算。');
});

test('过期天数与配置文件一致', async () => {
  const { readFile } = await import('node:fs/promises');
  assert.equal(STALE_DAYS, JSON.parse(await readFile(new URL('../../config.json', import.meta.url), 'utf8')).staleDays);
});

test('财报日程：只留持有的公司，各取最近一次，过了日期不等于已披露', () => {
  const event = (symbol, reportDate, dateStatus, reportType = '中报') => ({ symbol, reportDate, dateStatus, reportType });
  const payload = { updatedAt: '2026-08-17T00:00:00Z', events: [
    event('600900.SH', '2026-10-30', 'scheduled', '三季报'), event('600900.SH', '2026-08-28', 'scheduled'), event('600900.SH', '2026-04-30', 'confirmed', '年报'), event('600900.SH', '2026-08-10', 'estimated'),
    event('600036.SH', TODAY, 'confirmed'), event('00700.HK', '2026-08-20', 'confirmed'), event('600036.SH', 'x', 'confirmed'), null, event('600036.SH', '2026-04-29', '别的')
  ] };
  const result = buildReports(payload, { symbols: ['600900.SH', '600036.SH', '601398.SH'], today: TODAY });
  assert.deepEqual(result.upcoming.map((item) => [item.symbol, item.date]), [['600036.SH', TODAY], ['600900.SH', '2026-08-28']]);
  assert.deepEqual(result.past.map((item) => [item.symbol, item.date, item.certainty]), [['600900.SH', '2026-08-10', 'estimated'], ['600036.SH', '2026-04-29', 'estimated']]);
  assert.deepEqual(result.undated, ['601398.SH']);
  // 同一天披露的按持仓顺序，不按代码
  const tie = { ...payload, events: ['000333.SZ', '600900.SH'].flatMap((symbol) => [event(symbol, '2026-08-28', 'scheduled'), event(symbol, '2026-04-20', 'confirmed')]) };
  const tied = buildReports(tie, { symbols: ['600900.SH', '000333.SZ'], today: TODAY });
  for (const list of [tied.upcoming, tied.past]) assert.deepEqual(list.map((item) => item.symbol), ['600900.SH', '000333.SZ']);
  assert.equal(result.stale, false);
  assert.equal(buildReports({ ...payload, updatedAt: '2026-08-01T00:00:00Z' }, { symbols: [], today: TODAY }).stale, true);
  for (const bad of [null, {}, { events: 'x' }]) { const empty = buildReports(bad, { symbols: ['600900.SH'], today: TODAY }); assert.deepEqual([empty.loaded, empty.upcoming, empty.undated], [false, [], ['600900.SH']]); }
});

test('走势按日期等比，空档不连线，空档里停在最近的记录', () => {
  const { placed, parts, ticks } = layout([{ date: '2026-08-01', netCny: 1, segment: 0 }, { date: '2026-08-02', netCny: 3, segment: 0 }, { date: '2026-08-21', netCny: 2, segment: 1 }]);
  assert.deepEqual(placed.map((point) => point.x), [0, 5, 100]);
  assert.ok(placed[1].y < placed[2].y && placed[2].y < placed[0].y);
  assert.deepEqual(parts.map((part) => part.length), [2, 1]);
  assert.deepEqual(ticks.map((tick) => tick.text), ['08.01', '08.06', '08.11', '08.16', '08.21']);
  assert.deepEqual([nearest([[0], [5], [100]], 50), nearest([[0], [5], [100]], 60)], [1, 2]);
  // 只隔一天时不重复标日期；数值全一样时画在中间，不贴底
  const flat = layout([{ date: '2026-08-01', netCny: 5, segment: 0 }, { date: '2026-08-02', netCny: 5, segment: 0 }]);
  assert.deepEqual([flat.ticks.length, flat.placed[0].y], [2, 69]);
});

test('隐藏金额时不画走势和占比条', () => {
  const points = [{ date: '2026-08-01', netCny: 1, segment: 0 }, { date: '2026-08-02', netCny: 3, segment: 0 }];
  const hidden = String(trend(points, createFormat(true)));
  assert.doesNotMatch(hidden, /data-points|data-trend|class="(plot|line|lone|tip)|¥/);
  assert.equal(hidden, String(trend([...points].reverse().slice(1), createFormat(true))));
  assert.equal(String(strip([1, 2], createFormat(true))), '');
  assert.match(String(trend(points, createFormat(false))), /aria-valuetext="8 月 2 日　¥3\.00"/);
  assert.equal(datedLabel('2025-12-31', TODAY), '2025 年 12 月 31 日');
});
