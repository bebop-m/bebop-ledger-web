/* D1：公司档案、公司资料库，以及 C3-01 的回归。断言用手算答案或旧版汇总，不用新版自己的结果对自己 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installFixedClock } from '../../src/app/fixed-clock.js';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => { throw new Error('不该写存储'); }, removeItem() {} };
const { openLedger } = await import('../../src/selectors/read-model.js');
const { companyIndex, companyProfile } = await import('../../src/selectors/company.js');
const { computeTradeSummary } = await import('../../src/compute.js');
const { payouts } = await import('../../src/pages/dividends.js');
const { company } = await import('../../src/pages/company.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { createFormat } = await import('../../src/ui/format.js');

function open(id, change = () => {}, then = (view) => view) {
  const sample = structuredClone(SAMPLES.find((item) => item.id === id)); change(sample);
  const restore = installFixedClock(sample.today, { frozen: true });
  try { return then(openLedger(sampleRaw(sample), { market: sample.market, today: new Date() }).view); } finally { restore(); }
}
const near = (left, right, name) => assert.ok(Math.abs(left - right) < 0.02, `${name}：${left} ≠ ${right}`);
const text = (markup) => String(markup).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const context = (view, more = {}) => ({ view, f: createFormat(false), ui: {}, year: Number(view.today.slice(0, 4)), params: {}, nameOf: (symbol) => view.holdings.find((item) => item.symbol === symbol)?.name || symbol, ...more });
const NINGHU = '600377.SH', YANGTZE = '600900.SH', CIB = '601166.SH', MOBILE = '00941.HK';

for (const { id } of SAMPLES) {
  test(`样本 ${id}：每家公司的档案与汇总一致，记录不重不漏`, () => open(id, undefined, (view) => {
    if (!view) return;
    const legacy = computeTradeSummary();
    const { active, closed, others } = companyIndex(view);
    const symbols = [...active, ...closed].map((item) => item.symbol).concat(others);
    assert.equal(new Set(symbols).size, symbols.length, '一家公司只有一份档案');
    let events = 0;
    symbols.forEach((symbol) => {
      const profile = companyProfile(view, symbol);
      assert.ok(profile, symbol);
      const position = legacy.positions.find((item) => item.symbol === symbol);
      const sells = profile.trades.filter((item) => item.side === 'sell');
      // 逐笔盈亏加起来就是旧版的已实现盈亏
      if (position && position.realizedPnlComplete !== false && sells.every((item) => item.profitCny !== null)) near(sells.reduce((sum, item) => sum + item.profitCny, 0), position.realizedPnlCny, `${symbol} 已实现`);
      near(profile.receivedCny, view.receipts.filter((item) => item.symbol === symbol).reduce((sum, item) => sum + item.amountCny, 0), `${symbol} 实收`);
      const old = view.closed.find((item) => item.symbol === symbol);
      if (old) { assert.equal(profile.returnCny, old.totalReturnCny, `${symbol} 总回报与持仓页一致`); near(profile.lateCny, old.receivedAfterCny, `${symbol} 清仓后到账与持仓页一致`); }
      assert.equal(profile.years.reduce((sum, item) => sum + item.items.length, 0), profile.events.length);
      events += profile.events.filter((item) => item.kind === 'trade' || item.kind === 'receipt').length;
    });
    assert.equal(events, view.trades.length + view.receipts.length, '每笔成交和实收都只在一份档案里');
  }));
}

test('C3-01：去年的台账和待收筛选里都没有今年清仓后的到账，今年在那一笔上注明', () => open('late-dividend', undefined, (view) => {
  const at = (year, kind) => text(payouts(context(view, { year, ui: { kind } })));
  for (const kind of [0, 1, 2, 3]) assert.ok(!/280|清仓后/.test(at(2025, kind)), `去年 ${kind}`);
  assert.match(at(2026, 0), /8 月 12 日 实收 · 清仓后到账.*¥280/);
  assert.match(at(2026, 2), /清仓后到账/);
  for (const kind of [1, 3]) assert.ok(!/280|清仓后/.test(at(2026, kind)), `今年 ${kind}`);
  assert.equal((at(2026, 0).match(/¥280/g) || []).length, 1, '同一笔钱只出现一次');
  // 持仓页的累计口径不变
  const [closed] = view.closed; assert.equal(closed.receivedAfterCny, 280); assert.equal(closed.totalReturnCny, 2480);
}));

test('旧版倒推的去年股息不当作待核对；确实漏了确认的仍然列出', () => {
  open('rebought', undefined, (view) => assert.deepEqual(view.dividends.past.items, []));
  // 同一笔改成按成交回放得到的股数，就是真的要确认的收款
  open('rebought', (sample) => { sample.ledger.dividendLedger.find((item) => item.id === 'div_guess').sharesSource = 'snapshotReplay'; }, (view) => assert.deepEqual(view.dividends.past.items.map((item) => item.status), ['due']));
  // 使用者自己确认过的，不论股数怎么来，都是实收
  open('rebought', (sample) => { Object.assign(sample.ledger.dividendLedger.find((item) => item.id === 'div_guess'), { confirmed: true, receiptStatus: 'received', receivedDate: '2025-07-10' }); }, (view) => assert.deepEqual(view.dividends.past.items.map((item) => item.status), ['received']));
  open('late-dividend', undefined, (view) => assert.ok(view.dividends.past.items.some((item) => item.symbol === CIB && item.status === 'due')));
});

test('已清仓的档案：清仓日、到账与总回报都查得到，280 只算一次', () => open('late-dividend', undefined, (view) => {
  const profile = companyProfile(view, NINGHU);
  assert.deepEqual([profile.held, profile.realizedCny, profile.receivedCny, profile.lateCny, profile.returnCny], [false, 1800, 680, 280, 2480]);
  assert.deepEqual(profile.events.map((item) => [item.date, item.label || (item.late ? '清仓后到账' : '到账')]), [['2026-08-12', '清仓后到账'], ['2026-07-30', '全部卖出'], ['2025-07-18', '到账'], ['2024-04-03', '首次买入']]);
  const page = text(company(context(view, { params: { symbol: NINGHU } })));
  assert.match(page, /2024 年 4 月买入 · 2026 年 7 月 30 日清仓/); assert.match(page, /其中清仓后 ¥280/);
  const late = profile.receipts.find((item) => item.late);
  const sheet = text(SHEETS.payout(context(view, { params: { id: late.sourceId }, from: { symbol: NINGHU } })).body);
  assert.match(sheet, /7 月 20 日除权时登记的是 1,000 股，7 月 30 日清仓不影响领取/); assert.match(sheet, /计入 2026 年实收，也已算进总回报/);
  // 更早年份的实收也打得开
  const early = profile.receipts.find((item) => !item.late);
  assert.match(text(SHEETS.payout(context(view, { params: { id: early.sourceId } })).body), /¥400\.00.*计入 2025 年实收/);
}));

test('清仓后又买回：同一份档案，两轮记录都在，旧实收不重复', () => open('rebought', undefined, (view) => {
  const { active, closed } = companyIndex(view);
  assert.equal(active.filter((item) => item.symbol === NINGHU).length, 1); assert.ok(!closed.some((item) => item.symbol === NINGHU));
  const profile = companyProfile(view, NINGHU);
  assert.deepEqual(profile.trades.map((item) => item.label), ['首次买入', '全部卖出', '再次买入']);
  // 浮动 500 ×（15.40 − 15.20）= 100，加上第一轮 1,800 与到账 280
  assert.deepEqual([profile.held, profile.unrealizedCny, profile.realizedCny, profile.receivedCny, profile.returnCny], [true, 100, 1800, 280, 2180]);
  assert.equal(profile.receipts.length, 1); assert.equal(profile.receipts[0].late, true);
}));

test('缺成本：知道多少说多少，不把算不出的当作 0', () => open('rebought', undefined, (view) => {
  const yangtze = companyProfile(view, YANGTZE);
  assert.deepEqual([yangtze.complete, yangtze.returnCny, yangtze.unrealizedCny, yangtze.knownCny], [false, null, 770, 1610]);
  const page = text(company(context(view, { params: { symbol: YANGTZE } })));
  assert.match(page, /已知回报 \+¥1,610/); assert.match(page, /200 \/ 1,000 股/); assert.match(page, /800 股没有买入成本/);
  const cib = companyProfile(view, CIB);
  assert.deepEqual([cib.held, cib.returnCny, cib.receivedCny, cib.trades[0].label, cib.trades[0].profitCny], [false, null, 200, '全部卖出', null]);
  const gone = text(company(context(view, { params: { symbol: CIB } })));
  assert.match(gone, /卖出收回 ¥10,500/); assert.ok(!gone.includes('—'), gone);
}));

test('一股成本都没有的持仓：不摆破折号，只讲市值与股息', () => open('missing-cost', (sample) => { sample.ledger.trades = []; sample.ledger.holdings[0].quantity = 1000; }, (view) => {
  const page = text(company(context(view, { params: { symbol: YANGTZE } })));
  assert.ok(!page.includes('—'), page); assert.match(page, /累计实收股息 \+¥1,260/); assert.ok(!/浮动盈亏|成本记录/.test(page));
}));

test('同一天先买后卖：先后照旧版汇总，港股按成交当天的汇率', () => open('rebought', undefined, (view) => {
  const profile = companyProfile(view, MOBILE);
  assert.deepEqual(profile.trades.map((item) => item.label), ['首次买入', '买入', '卖出']);
  assert.equal(profile.trades[2].profitCny, 1321.9);
}));

test('清仓后到账的边界：清仓当天到账的不算，到账前已经买回的也不算', () => {
  const late = (change) => open('rebought', change, (view) => view.receipts.find((item) => item.id === 'div_n').late);
  const receive = (date) => (sample) => { Object.assign(sample.ledger.dividendLedger.find((item) => item.id === 'div_n'), { payDate: date, receivedDate: date }); };
  assert.equal(late(receive('2026-07-29')), false, '清仓前'); assert.equal(late(receive('2026-07-30')), false, '清仓当天');
  assert.equal(late(receive('2026-07-31')), true, '清仓第二天'); assert.equal(late(receive('2026-08-15')), false, '已经买回');
});

test('期初股份分几次卖：先卖没有成本的，卖完以后的每一笔都算得出盈亏', () => open('rebought', (sample) => {
  const [template] = sample.ledger.trades.filter((item) => item.symbol === CIB);
  // 期初 500 股没有成本；买 500 × 20；卖 300、卖 200 都是期初股份；再卖 200 × 22，赚 400
  sample.ledger.trades = [...sample.ledger.trades.filter((item) => item.symbol !== CIB), ...[['c1', '2026-02-01', 'buy', 500, 20], ['c2', '2026-03-01', 'sell', 300, 21], ['c3', '2026-04-01', 'sell', 200, 21], ['c4', '2026-05-01', 'sell', 200, 22]].map(([id, date, side, shares, price]) => ({ ...template, id, date, side, shares, price }))];
}, (view) => assert.deepEqual(companyProfile(view, CIB).trades.map((item) => item.profitCny), [null, null, null, 400])));

test('历年每股分红：只列完整年份，按除权年相加，开始派息后没派的年份是 0', () => {
  open('normal', undefined, (view) => assert.deepEqual(view.perShare[YANGTZE], { currency: 'CNY', years: [{ year: 2022, amount: 0.7 }, { year: 2023, amount: 0.73 }, { year: 2024, amount: 0.78 }, { year: 2025, amount: 0.84 }] }));
  open('normal', (sample) => {
    const { dividends } = sample.market.quotes[YANGTZE]; const base = dividends[0]; dividends.length = 0;
    dividends.push(...[['2021-07-01', 9], ['2023-01-05', 0.2], ['2023-07-05', 0.3], ['2025-07-05', 0.4], ['2026-07-05', 5]].map(([exDate, amountPerShare]) => ({ ...base, id: undefined, exDate, amountPerShare })));
  }, (view) => assert.deepEqual(view.perShare[YANGTZE].years, [{ year: 2023, amount: 0.5 }, { year: 2024, amount: 0 }, { year: 2025, amount: 0.4 }]));
});

test('隐藏金额后，档案和弹层里都没有数字', () => open('rebought', undefined, (view) => {
  const hidden = { f: createFormat(true) };
  for (const symbol of [NINGHU, YANGTZE, CIB, MOBILE]) for (const tab of [0, 1, 2]) {
    const markup = String(company(context(view, { ...hidden, params: { symbol }, ui: { tab } })));
    assert.ok(!/[¥%]|[\d,]{3,} 股|class="[^"]*(up|down)[ "]/.test(markup.replace(/width:100%/g, '')), `${symbol} ${tab}`); assert.ok(!/<i class="(part|fall)/.test(markup), `${symbol} ${tab} 图形`);
  }
  assert.ok(!/[¥]|\d 股/.test(String(SHEETS.trade(context(view, { ...hidden, params: { id: 'tr_m3' } })).body)));
}));
