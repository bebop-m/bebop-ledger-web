/* C3：股息按年度与仓位汇总、已清仓公司、股息率。断言多用旧版计算或手算答案，不用新版自己的结果对自己 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installFixedClock } from '../../src/app/fixed-clock.js';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => { throw new Error('不该写存储'); }, removeItem() {} };
const { openLedger } = await import('../../src/selectors/read-model.js');
const { computeDividendCalendar } = await import('../../src/compute.js');
const { dividendYear } = await import('../../src/selectors/dividends.js');

function open(id, change = () => {}, then = (view) => view) {
  const sample = structuredClone(SAMPLES.find((item) => item.id === id)); change(sample);
  const restore = installFixedClock(sample.today, { frozen: true });
  try { return then(openLedger(sampleRaw(sample), { market: sample.market, today: new Date() }).view); } finally { restore(); }
}
const near = (left, right, name) => assert.ok(Math.abs(left - right) < 0.02, `${name}：${left} ≠ ${right}`);

for (const { id } of SAMPLES) {
  test(`样本 ${id}：三段股息之和等于全年，两个仓位之和等于全部，与旧版筛选一致`, () => open(id, undefined, (view) => {
    const year = Number(view.today.slice(0, 4));
    const [all, core, income] = [0, 1, 2].map((bucket) => dividendYear(view, year, bucket));
    [[all, 'all'], [core, 'core'], [income, 'income']].forEach(([item, key]) => {
      near(item.parts.reduce((sum, value) => sum + value, 0), item.totalCny, `${key} 三段`);
      const { metrics } = computeDividendCalendar(view.today, key);
      near(item.totalCny, metrics.projectedCny, `${key} 全年`); near(item.parts[0], metrics.receivedCny, `${key} 已到账`); near(item.parts[2], metrics.forecastCny, `${key} 预估`);
      if (metrics.projectedYoy === null) assert.equal(item.growth, null, key); else near(item.growth, metrics.projectedYoy, `${key} 同比`);
    });
    near(core.totalCny + income.totalCny, all.totalCny, '两个仓位');
    const months = all.items.reduce((sum, item) => sum + item.netCny, 0); near(months, all.totalCny, '逐笔');
  }));
}

test('去年：手填的年度合计优先；没有任何记录是不知道，不是 0；到期没确认的单独列着', () => {
  const past = (view, bucket) => { const item = dividendYear(view, view.dividends.past.year, bucket); return [item.totalCny, item.onlyTotal, item.parts[1], item.recordedCny]; };
  const manual = ({ ledger }) => { ledger.yearlyManual = [{ year: 2025, dividendCny: 3000, source: 'manual' }]; };
  assert.deepEqual(past(open('normal')), [10000, true, 0, 0]); assert.deepEqual(past(open('normal'), 1), [null, true, 0, 0]);
  assert.deepEqual(past(open('late-dividend')), [1200, false, 200, 1200]); assert.deepEqual(past(open('late-dividend'), 2), [400, false, 200, 400]);
  assert.deepEqual(past(open('late-dividend', manual)), [3000, false, 200, 1200]);
  assert.deepEqual(past(open('cross-year')), [null, false, 0, 0]);
});

test('已清仓：清仓当天到账的不算清仓后；重新买回就不在这一组；旧股息仍在', () => {
  assert.deepEqual(open('late-dividend').closed, [{ symbol: '600377.SH', closedOn: '2026-07-30', receivedCny: 680, receivedAfterCny: 280, totalReturnCny: 2480 }]);
  const sameDay = open('late-dividend', ({ ledger }) => { Object.assign(ledger.dividendLedger.at(-1), { payDate: '2026-07-30', receivedDate: '2026-07-30' }); });
  assert.deepEqual([sameDay.closed[0].receivedAfterCny, sameDay.closed[0].totalReturnCny], [0, 2480]);
  const again = open('late-dividend', ({ ledger }) => { ledger.trades.push({ ...ledger.trades.find((item) => item.id === 'tr_n_in'), id: 'tr_again', date: '2026-08-14', createdAt: '2026-08-14T02:00:00Z', shares: 100 }); });
  assert.deepEqual(again.closed, []); assert.equal(again.receipts.filter((item) => item.symbol === '600377.SH').length, 2);
  // 再次清仓，从最后一次算起：8 月 12 日到账的在这之前
  const twice = open('late-dividend', ({ ledger }) => { const [buy, sell] = ['tr_n_in', 'tr_n_out'].map((id) => ledger.trades.find((item) => item.id === id)); ledger.trades.push({ ...buy, id: 'b2', date: '2026-08-05', shares: 100 }, { ...sell, id: 's2', date: '2026-08-14', shares: 100 }); });
  assert.deepEqual([twice.closed[0].closedOn, twice.closed[0].receivedAfterCny], ['2026-08-14', 0]);
  const closed = Object.fromEntries(open('closed').closed.map((item) => [item.symbol, item.totalReturnCny]));
  assert.deepEqual(closed, { '000895.SZ': null, '601006.SH': null, '601166.SH': null, '600036.SH': 198, '600900.SH': 0 });
});

test('股息率：没有数据留空，确实不派息是 0；港股按人民币给出', () => {
  const of = (view, symbol) => { const item = view.holdings.find((entry) => entry.symbol === symbol); return [item.dividendPerShareCny, item.yieldRate, item.annualDividendCny]; };
  assert.deepEqual(of(open('late-dividend'), '601166.SH'), [null, null, null]);
  assert.deepEqual(of(open('late-dividend', ({ market }) => { Object.assign(market.quotes['601166.SH'], { dividendSource: 'yahoo', dividendUpdatedAt: '2026-08-17T12:00:00Z' }); }), '601166.SH'), [0, 0, 0]);
  assert.deepEqual(of(open('late-dividend', ({ market }) => { Object.assign(market.quotes['601166.SH'], { dividendSource: 'yahoo', dividendUpdatedAt: '2026-08-17T12:00:00Z', dividendFetchError: '404' }); }), '601166.SH'), [null, null, null]);
  // 5 港元 × 0.9146；1,000 股，税率 10%
  const [perShare, rate, annual] = of(open('cross-year', ({ ledger }) => { ledger.trades = ledger.trades.filter((item) => item.id !== 'tr_mobile_out'); }), '00941.HK');
  near(perShare, 4.573, '每股股息'); near(rate, 5 / 86, '股息率'); near(annual, 4115.7, '年化股息');
});
