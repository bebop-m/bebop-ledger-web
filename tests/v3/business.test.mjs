/* D2：企业经营、历史位置、排行与推算的财报日期，以及 D1-01 的回归。
   断言用手算答案，或者直接调旧版 fundamentals.js 比对，不用新版自己的结果对自己 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFixedClock } from '../../src/app/fixed-clock.js';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { openLedger } = await import('../../src/selectors/read-model.js');
const { RANK_YEARS, peersOf, rankCompanies } = await import('../../src/selectors/business.js');
const { buildReports } = await import('../../src/selectors/reports.js');
const { businessTab, rankable, ranking, valuation, valuationInfo } = await import('../../src/pages/business.js');
const { company, fundamentals } = await import('../../src/pages/company.js');
const { reports } = await import('../../src/pages/overview.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { createFormat } = await import('../../src/ui/format.js');
const legacy = await import('../../src/fundamentals.js');

const YANGTZE = '600900.SH', CMB = '600036.SH', CNOOC = '600938.SH', SHUANGHUI = '000895.SZ', ICBC = '601398.SH', MIDEA = '000333.SZ';
const FUND = '510500.SH', YOUNG = '02020.HK', LOSS = '00656.HK', USD = '00992.HK', SPECIAL = '00003.HK', BARE = '601006.SH';
function open(id, change = () => {}, then = (view) => view) {
  const sample = structuredClone(SAMPLES.find((item) => item.id === id)); change(sample);
  const restore = installFixedClock(sample.today, { frozen: true });
  try { return then(openLedger(sampleRaw(sample), { market: sample.market, reports: sample.reports || null, fundamentals: sample.fundamentals || null, today: new Date() }).view); } finally { restore(); }
}
const near = (left, right, name = '') => assert.ok(Math.abs(left - right) < 1e-6, `${name}：${left} ≠ ${right}`);
const text = (markup) => String(markup).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const NAMES = Object.fromEntries(SAMPLES.flatMap((item) => Object.values(item.market?.quotes || {})).map((item) => [item.symbol, item.name]));
const context = (view, more = {}) => ({ view, f: createFormat(false), ui: {}, year: 2026, params: {}, nameOf: (symbol) => NAMES[symbol] || symbol, ...more });
const at = (view, symbol, more) => context(view, { params: { symbol }, ...more });
const lacks = (body, ...parts) => parts.forEach((part) => assert.ok(!body.includes(part), `不该有「${part}」：${body.slice(0, 400)}`));
const has = (body, ...parts) => parts.forEach((part) => assert.ok(body.includes(part), `应有「${part}」：${body.slice(0, 600)}`));

test('长江电力：各项等于手算', () => {
  const item = open('normal').business.companies[YANGTZE];
  assert.equal(item.report.year, 2025);
  near(item.pe, 28.65 / 1.42, '市盈率');
  near(item.regularYield, 0.84 / 28.65, '股息率');
  assert.deepEqual(item.yields.map((entry) => entry.year), [2019, 2020, 2021, 2022, 2023, 2024, 2025]);
  near(item.yields.at(-1).value, 0.84 / 28.9);
  // 0.84/28.65 = 2.932%：只有 2024 年 2.910% 与 2025 年 2.907% 比它低
  assert.deepEqual([item.yieldStanding.years, item.yieldStanding.below, item.yieldStanding.low.year, item.yieldStanding.high.year], [7, 2, 2025, 2019]);
  assert.equal(item.yieldStanding.ranked, true);
  assert.deepEqual([item.peStanding.years, item.peStanding.ranked, item.peStanding.low.year, item.peStanding.high.year], [4, false, 2024, 2022]);
  near(item.growth.dividend.rate, (0.84 / 0.68) ** (1 / 5) - 1, '五年复合');
  assert.deepEqual([item.growth.dividend.from, item.growth.dividend.to], [2020, 2025]);
  near(item.growth.eps.rate, (1.42 / 0.94) ** (1 / 3) - 1);
  near(item.dividendChange, 0.84 / 0.78 - 1);
  near(item.reference, 0.84 / 28.65 + (1.42 / 0.94) ** (1 / 3) - 1);
});

test('与旧版一致：公开数据里每家公司的市盈率、可比年数与名次', async () => {
  const load = (name) => JSON.parse(readFileSync(`data/${name}.json`, 'utf8'));
  const [market, payload] = [load('market'), load('fundamentals')];
  const today = market.updatedAt.slice(0, 10); const year = Number(today.slice(0, 4));
  const ask = globalThis.fetch; const restore = installFixedClock(today, { frozen: true });
  try {
    const { view } = openLedger(sampleRaw(SAMPLES.find((item) => item.id === 'all-cash')), { market, fundamentals: payload, today: new Date() });
    globalThis.fetch = async () => ({ ok: true, json: async () => payload });
    await legacy.loadFundamentals({ force: true });
    let compared = 0;
    for (const item of Object.values(view.business.companies)) {
      const old = legacy.getPeValuation(item.symbol);
      // 旧版遇到亏损会退回更早的盈利年份，也不用今年已经出的年报，这两种不比
      if (old && item.pe && item.report.year < year) {
        near(item.pe, old.pe, `${item.symbol} 市盈率`); assert.equal(item.multiples.length, old.years, item.symbol); compared += 1;
        if (old.percentile !== null) near(item.peStanding.below / item.peStanding.years, old.percentile, item.symbol);
      }
      const place = legacy.getDividendYieldPercentile(item.symbol);
      const positive = item.yields.filter((entry) => entry.value > 0);
      // 现在的股息率口径不同：旧版取上一整年，新版取近 12 个月，和持仓页一致。所以拿旧版的现值来比历年序列
      if (place) { const values = positive.map((entry) => entry.value).sort((left, right) => left - right); const half = values.length / 2; assert.equal(values.length, place.years, item.symbol); near(values.filter((value) => value < place.currentYield).length / values.length, place.percentile, item.symbol); near(values.length % 2 ? values[Math.floor(half)] : (values[half - 1] + values[half]) / 2, place.medianYield, `${item.symbol} 中位数`); compared += 1; }
    }
    assert.ok(compared > 30, `只比了 ${compared} 项`);
  } finally { restore(); globalThis.fetch = ask; }
});

test('年数不够：不说高低，只列范围；少于三年连范围也不给', () => {
  const view = open('thin'); const { companies } = view.business;
  const young = companies[YOUNG];
  // 2022 年还没派过息，从 2023 年算起
  assert.deepEqual(young.yields.map((item) => item.year), [2023, 2024, 2025]);
  assert.equal(young.yieldStanding.ranked, false);
  const body = text(valuation(at(view, YOUNG)));
  has(body, '有记录的 3 年', '有记录的 4 年', '当前 3.00%。');
  lacks(body, '年平均低', '年平均高', '比现在低', '年都高', '分位');
  const fund = companies[FUND];
  assert.deepEqual([fund.report, fund.pe, fund.yieldStanding], [null, null, null]);
  lacks(text(valuation(at(view, FUND))), '历史位置', '市盈率', '增长', '—');
  assert.equal(RANK_YEARS, 5);
});

test('没有的项目不占位置：基金只剩分红，没有年报的公司只剩日程', () => {
  const view = open('thin');
  const fund = text(businessTab(FUND, context(view)));
  has(fund, '历年每股分红'); lacks(fund, '年报', '市盈率', '—', '估值与分红');
  const bare = text(businessTab(BARE, context(view)));
  has(bare, '财报日程'); lacks(bare, '市盈率', '—');
  has(text(businessTab('000001.SZ', context(view))), '还没有这家公司的经营数据');
  has(text(valuation(at(view, '000001.SZ'))), '还没有这家公司的经营数据');
});

test('亏损：没有市盈率，不进市盈率与收益率排行，也说明股息率未必能延续', () => {
  const view = open('thin'); const item = view.business.companies[LOSS];
  assert.deepEqual([item.pe, item.loss, item.peStanding, item.reference, item.growth.eps], [null, true, null, null, null]);
  has(text(businessTab(LOSS, context(view))), '静态市盈率 亏损', '2025 年报是亏损的，现在的股息率不一定能延续', '−0.12 港元');
  has(text(valuation(at(view, LOSS))), '不一定能延续');
  const order = (measure) => rankCompanies(rankable(view), measure).map(({ item: entry }) => entry.symbol);
  assert.ok(order(0).includes(LOSS)); assert.ok(!order(1).includes(LOSS)); assert.ok(!order(2).includes(LOSS));
  has(text(ranking(rankable(view), context(view))), '15.00% 年报亏损');
});

test('亏损但现金流盖得住分红：照实说，不猜', () => {
  const view = open('thin', (sample) => { sample.fundamentals.companies[LOSS].years.at(-1).fcfDividendCoverage = 1.4; });
  const body = text(valuation(at(view, LOSS)));
  has(body, '2025 年报是亏损的，不过自由现金流是分红的 1.4 倍'); lacks(body, '不一定能延续');
});

test('分红超过利润：说明一句；当年含特别股息时不算异常', () => {
  const normal = open('normal');
  has(text(businessTab(SHUANGHUI, context(normal))), '分红占利润 108.10%', '2025 年分红超过了当年利润，现在的股息率不一定能延续');
  lacks(text(businessTab(YANGTZE, context(normal))), '不一定能延续');
  const view = open('thin', (sample) => { sample.fundamentals.companies[SPECIAL].years.at(-1).payoutRatio = 1.6; });
  lacks(text(valuation(at(view, SPECIAL))), '不一定能延续');
});

test('特别股息不参与比较，但说出来', () => {
  const view = open('thin'); const item = view.business.companies[SPECIAL];
  near(item.yieldRate, 0.14); near(item.regularYield, 0.04); near(item.special, 1);
  near(item.yields.find((entry) => entry.year === 2022).value, 0.4 / 16);
  has(text(valuation(at(view, SPECIAL))), '当前 4.00%', '另有特别股息，计入后是 14.00%');
  // 整年只有特别股息的，常规部分分不清，不当作 0
  const odd = open('thin', (sample) => { Object.assign(sample.fundamentals.companies[SPECIAL].years[1], { specialDividendPerShare: 0.4 }); }).business.companies[SPECIAL];
  assert.ok(!odd.yields.some((entry) => entry.year === 2021));
});

test('美元报表、港元股价：市盈率折到同一种钱', () => {
  const view = open('thin'); const item = view.business.companies[USD];
  near(item.pe, 15 * 0.9146 / (0.166 * 7.128));
  near(item.multiples[0].value, 8 * 0.9146 / (0.149 * 7.128));
  has(text(businessTab(USD, context(view))), '0.166 美元', '每股收益按美元');
  has(text(valuationInfo({ view, from: { symbol: USD } }).body), '都按现在的汇率折算');
  lacks(text(valuationInfo({ view, from: { symbol: SPECIAL } }).body), '亏损的年份不算。都');
});

test('过去的速度不稳时不和股息率相加：骤降、过快、年报太少', () => {
  const { companies } = open('normal').business;
  assert.equal(companies[CNOOC].reference, null);
  assert.ok(companies[CMB].reference > 0);
  // 三年下来略有增长，但最近一年掉了两成
  assert.equal(open('normal', (sample) => { sample.fundamentals.companies[YANGTZE].years.filter((item) => item.eps).forEach((item, index) => { item.eps = [1, 1.2, 1.35, 1.08][index]; }); }).business.companies[YANGTZE].reference, null);
  assert.equal(open('thin').business.companies[YOUNG].reference, null);
  assert.equal(open('normal', (sample) => { sample.fundamentals.companies[YANGTZE].years.find((item) => item.year === 2022).eps = 0.5; }).business.companies[YANGTZE].reference, null);
  assert.equal(open('normal', (sample) => { delete sample.fundamentals.companies[YANGTZE].years.find((item) => item.year === 2022).eps; }).business.companies[YANGTZE].reference, null);
});

test('银行不列自由现金流；年报旧了写明哪一年', () => {
  const view = open('normal');
  assert.equal(view.business.companies[CMB].report.coverage, null);
  lacks(text(businessTab(CMB, context(view))), '自由现金流'); has(text(businessTab(YANGTZE, context(view))), '自由现金流 ÷ 分红 2.3 倍');
  has(text(valuation(at(view, YANGTZE))), '市盈率 · 2025 年报');
  const old = open('normal', (sample) => { sample.fundamentals.companies[YANGTZE].years = sample.fundamentals.companies[YANGTZE].years.filter((item) => item.year < 2025); });
  has(text(valuation(at(old, YANGTZE))), '市盈率 · 2024 年报');
});

test('没有派过息的公司不讲股息率；停派的说停了', () => {
  const never = open('thin', (sample) => { sample.market.quotes[YOUNG].dividendPerShareTtm = 0; sample.fundamentals.companies[YOUNG].years.forEach((item) => { item.dividendPerShare = 0; }); });
  lacks(text(valuation(at(never, YOUNG))), '历史股息率', '没有派息'); has(text(valuation(at(never, YOUNG))), '市盈率');
  const stopped = open('thin', (sample) => { sample.market.quotes[YOUNG].dividendPerShareTtm = 0; });
  has(text(valuation(at(stopped, YOUNG))), '近 12 个月没有派息');
});

test('同行与排行：没买过的也能比，清楚标出', () => {
  const view = open('normal');
  assert.deepEqual(peersOf(view, CMB).map((item) => item.symbol), [ICBC, '601166.SH', CMB]);
  const body = text(valuation(at(view, CMB)));
  has(body, '同行', '工商银行 601398 5.00% 市盈率 6.3', '601166 · 持有', '600036 · 当前');
  lacks(text(valuation(at(view, YANGTZE))), '同行');
  // 6.2/0.99=6.26，22.8/3.76=6.06
  assert.deepEqual(rankCompanies(rankable(view), 1).map(({ item }) => item.symbol).slice(0, 3), ['601166.SH', ICBC, CMB]);
  const list = text(ranking(rankable(view), context(view, { ui: { measure: 1 } })));
  // 大秦铁路和美的没有收录年报
  has(list, '持有的公司里有 2 家亏损或没有年报', '2025 年报', '601398 · 未持有');
  const library = text(fundamentals(context(view))); has(library, '未持有 1 家', '工商银行 601398 5.00%');
  has(text(company(at(view, ICBC))), '现价 · CNY', '2025 年报', '市盈率 6.3 倍'); lacks(text(company(at(view, ICBC))), '我的回报', '持有股数');
  const only = text(fundamentals(context(view, { ui: { tab: 1, scope: 2 } }))); lacks(only, '工商银行', '长江电力');
});

test('查找：公司档案里能找到没买过的，估值页只列有经营数据的', () => {
  const view = open('normal');
  has(text(SHEETS.picker(context(view, { route: 'fundamentals' })).body), '工商银行 601398 · 未持有', '美的集团');
  const markup = String(SHEETS.picker(context(view, { route: 'valuation' })).body);
  assert.ok(markup.includes(`valuation:${ICBC}`) && !markup.includes('company:')); assert.ok(!markup.includes(MIDEA));
});

test('隐藏金额：企业经营、估值与排行都不留数字和长短', () => {
  const view = open('normal'); const f = createFormat(true);
  for (const body of [businessTab(CMB, context(view, { f })), valuation(at(view, CMB, { f })), ranking(rankable(view), context(view, { f })), ranking(rankable(view), context(view, { f, ui: { measure: 1 } }))].map(String)) {
    assert.ok(!/\d+(\.\d+)?%|¥|\d 倍|个百分点|data-points|class="(up|down)"/.test(body.replace(/style="[^"]*"/g, '')), body.match(/.{30}(\d%|¥|\d 倍|个百分点|data-points).{10}/)?.[0]);
    assert.ok(!/(width|left|height):/.test(body), '不留长短');
  }
});

test('推算下次财报：一年里各次都收录过才推，同一天的合成一条', () => {
  const event = (reportDate, reportType, symbol = BARE) => ({ symbol, reportDate, reportType, dateStatus: 'confirmed' });
  const build = (events, today = '2026-12-27') => buildReports({ updatedAt: '2026-12-26T00:00:00Z', events }, { symbols: [BARE], today });
  const full = [event('2026-04-28', '年报'), event('2026-04-28', '一季报'), event('2026-08-28', '中报'), event('2026-10-29', '三季报')];
  const all = build(full);
  assert.deepEqual(all.expected.map(({ date, type, certainty }) => [date, type, certainty]), [['2027-04-28', '年报、一季报', 'inferred']]);
  assert.deepEqual(all.undated, []); assert.equal(all.company[BARE].next.date, '2027-04-28'); assert.equal(all.company[BARE].last.date, '2026-10-29');
  // 港股只收录了中期业绩：下一次是年报，推不出来
  const one = build([event('2026-08-20', '中期业绩')]);
  assert.deepEqual([one.expected, one.undated], [[], [BARE]]);
  // 已经有公布的日期就用公布的
  assert.deepEqual(build([...full, event('2027-03-30', '年报')]).expected, []);
  const view = open('thin'); const body = text(reports(context(view)));
  has(body, '约 2027 年 4 月 28 日', '按去年日期推算');
});

test('没有取到经营数据：档案照常打开，不报错', () => {
  for (const broken of [null, { ok: false }, { companies: { [YANGTZE]: null, [CMB]: { years: 'x' }, [CNOOC]: { years: [null, { year: 'x' }] } } }]) {
    const view = open('normal', (sample) => { sample.fundamentals = broken; });
    assert.deepEqual(Object.keys(view.business.companies), []);
    has(text(company(at(view, YANGTZE, { ui: { tab: 3 } }))), '历年每股分红'); lacks(text(company(at(view, YANGTZE, { ui: { tab: 3 } }))), 'NaN', 'undefined');
    assert.ok(text(fundamentals(context(view, { ui: { tab: 1 } }))).includes('2.93%'));
  }
});

test('D1-01：总回报算不出来时，收款明细只说计入实收', () => {
  const say = (id, sourceId) => { const view = open(id); return text(SHEETS.payout(context(view, { params: { id: sourceId } })).body); };
  const partial = say('rebought', '601166.SH|2026-04-28|0.4|CNY');
  has(partial, '¥200.00', '已计入 2026 年实收股息。'); lacks(partial, '总回报');
  has(say('late-dividend', '600377.SH|2026-07-20|0.28|CNY'), '计入 2026 年实收，也已算进总回报。');
});
