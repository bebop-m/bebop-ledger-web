/* D3：数据状态、数据详情与自动重取；D2-01、02、03 的回归 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installFixedClock } from '../../src/app/fixed-clock.js';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { openLedger } = await import('../../src/selectors/read-model.js');
const { dataState, data } = await import('../../src/pages/data.js');
const { costs } = await import('../../src/pages/costs.js');
const { businessTab, ranking, rankable, valuation } = await import('../../src/pages/business.js');
const { businessTabOf } = await import('../../src/pages/company.js');
const { home, allocation, track } = await import('../../src/pages/overview.js');
const { holdings } = await import('../../src/pages/holdings.js');
const { dailyTitle } = await import('../../src/pages/shared.js');
const { createFormat } = await import('../../src/ui/format.js');
const { createFeeds, FRESH_MS, RETRY_MS, TIMEOUT_MS } = await import('../../src/app/feeds.js');

const CIB = '601166.SH', ICBC = '601398.SH', YANGTZE = '600900.SH', DAQIN = '601006.SH';
function open(id, change = () => {}) {
  const sample = structuredClone(SAMPLES.find((item) => item.id === id)); change(sample);
  const restore = installFixedClock(sample.today, { frozen: true });
  try { return openLedger(sampleRaw(sample), { market: sample.market, reports: sample.reports || null, fundamentals: sample.fundamentals || null, today: new Date() }).view; } finally { restore(); }
}
const text = (markup) => String(markup).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const NAMES = Object.fromEntries(SAMPLES.flatMap((item) => Object.values(item.market?.quotes || {})).map((item) => [item.symbol, item.name]));
const context = (view, more = {}) => ({ view, f: createFormat(false), ui: {}, range: 1, year: 2026, params: {}, nameOf: (symbol) => NAMES[symbol] || symbol, ...more });
const has = (body, ...parts) => parts.forEach((part) => assert.ok(body.includes(part), `应有「${part}」：${body.slice(0, 700)}`));
const lacks = (body, ...parts) => parts.forEach((part) => assert.ok(!body.includes(part), `不该有「${part}」：${body.slice(0, 700)}`));
const lose = (symbol) => (sample) => { const item = sample.market.quotes[symbol]; delete item.dividendPerShareTtm; delete item.dividendUpdatedAt; Object.assign(item, { dividends: [], dividendSource: 'cache', dividendFetchError: 'timeout' }); };

test('每种状况只说最要紧的一件，并说明会自动补上', () => {
  const say = (id, change) => dataState(context(open(id, change)));
  assert.deepEqual(['normal', 'gaps', 'offline', 'late', 'ahead', 'partial', 'fallback', 'saved-only', 'empty'].map((id) => say(id).title), [
    '行情已更新', '工商银行暂无报价', '这次没有取到行情', '行情停在 8 月 1 日', '行情日期有误', '兴业银行用的是上次报价', '长江电力缺昨收价', '这次没有取到行情', '还没有持仓'
  ]);
  assert.deepEqual(['normal', 'empty', 'late'].map((id) => Boolean(say(id).ok)), [true, true, false]);
  for (const id of ['gaps', 'offline', 'late', 'ahead', 'partial', 'saved-only']) assert.match(say(id).text, /自动/, id);
});

test('提醒只在总览出现一次，持仓、资产构成、资产轨迹不重复', () => {
  for (const id of ['gaps', 'offline', 'late', 'ahead', 'partial', 'saved-only']) {
    const own = context(open(id));
    assert.equal((String(home(own)).match(/class="notice"/g) || []).length, 1, id);
    for (const page of [holdings, allocation, track]) lacks(text(page(own)), '未更新', '暂无报价', '旧报价', '缺昨收价，', '日期有误');
  }
  assert.equal((String(home(context(open('normal')))).match(/class="notice"/g) || []).length, 0);
  // 数字都算得出来，只是汇率用上次的，总览就不打扰
  const only = open('fallback', (sample) => { Object.values(sample.market.quotes).forEach((item) => { item.previousClose ||= item.price; }); });
  assert.deepEqual([only.sources.prices.length, only.completeness.savedFx.length > 0], [0, true]);
  lacks(String(home(context(only))), 'class="notice"'); has(text(data(context(only))), '汇率用的是上次的');
});

test('缺价时知道的部分照样给，不拿它当净资产', () => {
  const own = context(open('gaps'));
  for (const page of [home, holdings, allocation, track]) has(text(page(own)), '已知部分 ¥12,360');
  assert.equal(own.view.totals.netCny, null);
});

test('记录对不上不在总览催，数据详情里点得到', () => {
  const own = context(open('revised'));
  lacks(text(home(own)), '对不上', '核对。'); has(text(home(own)), '扣除净入金后');
  has(text(data(own)), '处对不上，不影响净资产'); assert.match(String(data(own)), /data-a="sheet:change:\d"/);
  lacks(text(data(context(open('normal')))), '对不上');
});

test('没取全的那只写明停在哪天，净资产照算，当天涨跌不合计', () => {
  const view = open('partial'); const body = text(data(context(view)));
  has(body, '兴业银行 报价停在 8 月 14 日 旧报价', '8 只 · 最近成交 8 月 18 日', '大秦铁路沿用上次取到的');
  assert.deepEqual([view.totals.netCny, view.market.dailyPnlCny, view.sources.ratesOn], [368420.6, null, '2026-08-17']);
  assert.deepEqual(view.sources.prices, [{ symbol: CIB, state: 'lagging', date: '2026-08-14' }]);
  // 同一天里更早一次取到的，不算旧
  assert.equal(open('partial', (sample) => { sample.market.quotes[CIB].priceUpdatedAt = '2026-08-18T01:00:00Z'; }).sources.prices.length, 0);
});

test('一只算不出涨跌，其余的仍给出来并标明已知', () => {
  // −1,264 里兴业银行占 1,500 × (22.80 − 22.78) = 30
  const own = context(open('partial')); has(text(home(own)), '今日股票涨跌 已知 −¥1,294'); has(text(allocation(own)), '股票涨跌 已知 −¥1,294');
  has(text(home(context(open('offline')))), '股票涨跌 —'); lacks(text(home(context(open('normal')))), '已知');
});

test('周末照样更新，但成交是周五的，不叫今日', () => {
  const weekend = open('normal', (sample) => { Object.values(sample.market.quotes).forEach((item) => { item.tradedOn = '2026-08-14'; }); });
  assert.deepEqual([weekend.market.isToday, weekend.market.stale, weekend.market.dailyPnlCny], [false, false, -1264]);
  assert.equal(dailyTitle(weekend), '8 月 14 日股票涨跌');
  assert.equal(dailyTitle(open('normal')), '今日股票涨跌');
  const undated = open('normal', (sample) => { Object.values(sample.market.quotes).forEach((item) => { delete item.tradedOn; }); });
  assert.deepEqual([dailyTitle(undated), undated.market.isToday], ['最近交易日涨跌 · 日期不明', false], '旧文件没有成交日，不拿刷新文件的那天顶上');
});

test('D3-03 各市场不是同一天成交：合计照给，标题不叫今日，日期在数据详情', () => {
  const own = context(open('mixed-days')); const { view } = own;
  assert.deepEqual([view.market.dailyPnlCny, view.market.isToday, dailyTitle(view)], [307.3, false, '各市场最近交易日涨跌']);
  has(text(home(own)), '各市场最近交易日涨跌 +¥307.30'); has(text(allocation(own)), '最近行情', '各市场最近交易日涨跌 +¥307.30');
  lacks(text(home(own)) + text(allocation(own)), '今日股票涨跌', '今日行情', '8 月 17 日'); lacks(String(home(own)), 'class="notice"');
  has(text(data(own)), 'A 股 8 月 18 日 · 港股 8 月 17 日'); lacks(text(data(own)), '最近成交');
});

test('D3-03 没算进合计的、或没有涨跌的旧成交，不改变标题', () => {
  const said = (change) => dailyTitle(open('mixed-days', ({ market }) => change(market.quotes)));
  const HK = '00941.HK', NINGHU = '600377.SH';
  assert.equal(said((quotes) => { delete quotes[HK].previousClose; }), '今日股票涨跌', '缺昨收');
  assert.equal(said((quotes) => { delete quotes[HK].price; }), '今日股票涨跌', '缺价');
  assert.equal(said((quotes) => { quotes[HK].previousClose = quotes[HK].price; }), '今日股票涨跌', '没有涨跌');
  assert.equal(said((quotes) => { quotes[HK].tradedOn = '2026-08-18'; quotes[NINGHU].tradedOn = '2026-08-10'; }), '今日股票涨跌', '停牌');
  assert.equal(said((quotes) => { Object.values(quotes).forEach((item) => { item.tradedOn = '2026-08-17'; }); }), '8 月 17 日股票涨跌');
  // 缺昨收的那只成交得更晚，也不能拿它的日期当合计的日期
  assert.equal(said((quotes) => { delete quotes[HK].previousClose; quotes['600900.SH'].tradedOn = quotes[NINGHU].tradedOn = '2026-08-17'; quotes[HK].tradedOn = '2026-08-18'; }), '8 月 17 日股票涨跌');
  // 今天的 A 股都持平，港股昨天的涨跌也不能说成整个账本昨天的
  assert.equal(said((quotes) => { ['600900.SH', NINGHU].forEach((symbol) => { quotes[symbol].previousClose = quotes[symbol].price; }); }), '各市场最近交易日涨跌');
  // 有的没写成交日，说不清是哪天的，不叫今日（K2a）
  assert.equal(said((quotes) => { delete quotes[NINGHU].tradedOn; quotes[HK].tradedOn = '2026-08-18'; }), '最近交易日涨跌 · 日期不明');
});

test('汇率从来没取到过时，文件里的默认值不当成真的', () => {
  const view = open('thin', (sample) => { sample.market.ratesUpdatedAt = ''; });
  assert.notEqual(view.market.rates.HKD.source, 'market');
  assert.equal(open('thin', (sample) => { sample.market.ratesUpdatedAt = '2026-12-27T00:00:00Z'; }).market.rates.HKD.source, 'market');
});

test('数据详情不出现金额和股数；隐藏金额后比例也不露', () => {
  for (const id of SAMPLES.map((item) => item.id)) {
    const view = open(id); const body = text(data(context(view)));
    lacks(body, '¥', 'NaN', 'undefined', 'null'); assert.doesNotMatch(body, /\d 股/, 'A 股不是股数');
    lacks(text(data(context(view, { f: createFormat(true) }))), '%');
  }
  // 补录成本页：显示时按持仓列出来，隐藏后一个数都不露
  const page = (own) => text(costs({ ...own, ledger: {}, drafts: { get: () => null } })); const own = context(open('missing-cost')); has(page(own), '1,000 股', '长江电力'); lacks(page({ ...own, f: { ...own.f, hidden: true } }), '1,000');
});

test('股息变动沿用旧版诊断，减的在前', () => {
  const view = open('normal'); const { cuts, raises } = view.payoutChanges;
  assert.ok(cuts.every((item) => item.change < 0) && raises.every((item) => item.change > 0));
  if (cuts.length + raises.length) has(text(data(context(view))), '股息变动', '比去年同期');
});

test('空账本给出下一步，不留死胡同', () => {
  const own = context(open('empty'));
  for (const page of [home, holdings, data]) assert.match(String(page(own)), /data-a="go:add"/);
});

test('D2-01 点排行里的哪项，就到看得见那项的地方', () => {
  const view = open('normal'); const own = context(view);
  const target = (measure) => String(ranking(rankable(view), { ...own, ui: { measure } })).match(/class="row ranked" data-a="([a-z]+):([^"]+)"/).slice(1);
  const [kind, symbol] = target(2); assert.equal(kind, 'business'); has(text(businessTab(symbol, own)), '净资产收益率 23.60%', '2025 年报');
  assert.deepEqual([businessTabOf(view, YANGTZE), businessTabOf(view, ICBC), businessTabOf(open('rebought'), CIB)], [3, 0, 1]);
  assert.equal(target(1)[0], 'valuation'); assert.match(String(ranking(rankable(view), { ...own, ui: { measure: 0 } })), new RegExp(`data-a="valuation:${ICBC}"`));
  // 年数不够比较时，市盈率和年份仍在
  const young = open('normal', (sample) => { const item = sample.fundamentals.companies[ICBC]; item.years = item.years.filter(({ year }) => year >= 2024); });
  assert.equal(young.business.companies[ICBC].peStanding, null);
  has(text(valuation(context(young, { params: { symbol: ICBC } }))), '市盈率 · 2025 年报 6.3 倍');
});

test('D2-02 没取到派息是未知，不是停派；历年数据照常', () => {
  for (const symbol of [ICBC, YANGTZE]) {
    const view = open('normal', lose(symbol)); const item = view.business.companies[symbol]; const own = context(view, { params: { symbol } });
    assert.deepEqual([item.yieldRate, item.reference], [null, null]); assert.ok(item.pe > 0);
    lacks(text(valuation(own)) + text(businessTab(symbol, own)), '没有派息', '每股分红 ¥0'); has(text(valuation(own)), '历史股息率', '市盈率');
  }
  const none = open('normal', (sample) => { Object.assign(sample.market.quotes[ICBC], { dividendPerShareTtm: 0, dividends: [] }); });
  assert.equal(none.business.companies[ICBC].yieldRate, 0);
  has(text(data(context(open('normal', lose(DAQIN))))), '大秦铁路暂时没有取到，股息率先留空');
});

test('D2-03 年报不满四份，或算不出最近一年变化，就不给相加的参考', () => {
  const without = (...gone) => open('normal', (sample) => { sample.fundamentals.companies[ICBC].years.forEach((item) => { if (gone.includes(item.year)) delete item.eps; }); }).business.companies[ICBC];
  assert.ok(without().reference > 0);
  for (const gone of [[2023], [2024], [2023, 2024], [2022]]) { const item = without(...gone); assert.equal(item.reference, null, String(gone)); assert.ok(item.pe > 0); }
  // 份数够，但去年那份没有，最近一年的变化算不出来
  const gap = open('normal', (sample) => { const { years } = sample.fundamentals.companies[ICBC]; const base = years.find((item) => item.year === 2022); Object.assign(years.find((item) => item.year === 2021), { eps: base.eps * 0.98 }); delete years.find((item) => item.year === 2024).eps; }).business.companies[ICBC];
  assert.deepEqual([gap.reports.length, gap.growth.eps.recent, gap.reference], [4, null, null]);
  assert.ok(without(2023, 2024).growth.eps, '有起止年份的增速仍保留');
});

/* ── 自动重取 ── */
function stage(answers) {
  let time = Date.parse('2026-08-18T04:00:00Z'); const timers = []; const events = {}; const calls = { market: 0, report_calendar: 0, fundamentals: 0 }; let shown = 0;
  const win = { addEventListener: (name, run) => { events[name] = run; }, setTimeout: (run, ms) => { const timer = { run, ms, live: true }; timers.push(timer); return timer; }, clearTimeout(timer) { if (timer) timer.live = false; }, document: { visibilityState: 'visible', addEventListener: (name, run) => { events[name] = run; } } };
  const HANG = () => new Promise(() => {});
  const fetch = async (path) => { const key = path.split('/')[1].split('.')[0]; calls[key] += 1; const body = answers[key]; if (body === 'hang') return HANG(); if (body === undefined) throw new Error('offline'); return { ok: true, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }; };
  const feeds = createFeeds({ fetch, onChange: () => { shown += 1; }, win, now: () => time });
  const live = (ms) => timers.filter((timer) => timer.live && (ms === undefined ? timer.ms !== TIMEOUT_MS : timer.ms === ms));
  const fire = async (list) => { list.forEach((timer) => { timer.live = false; timer.run(); }); await idle(); };
  return { feeds, answers, events, live, fire, calls, later: (ms) => { time += ms; }, get total() { return Object.values(calls).reduce((sum, count) => sum + count, 0); }, get shown() { return shown; } };
}
const GOOD = () => ({ market: { quotes: { A: { price: 1 } } }, report_calendar: { events: [] }, fundamentals: { companies: { A: {} } } });
const idle = () => new Promise((resolve) => { setTimeout(resolve, 5); });

test('没取到的自己重试，恢复联网马上再取，只取缺的', async () => {
  const at = stage({ ...GOOD(), market: undefined });
  assert.equal(await at.feeds.load(), 'updated'); assert.equal(at.feeds.got.market, null);
  assert.deepEqual(at.live().map((timer) => timer.ms), [RETRY_MS[0]]);
  await at.fire(at.live()); assert.deepEqual([at.calls.market, at.total], [2, 4]); assert.deepEqual(at.live().map((timer) => timer.ms), [RETRY_MS[1]]);
  at.answers.market = GOOD().market; const before = at.shown; at.events.online(); await idle();
  assert.deepEqual([at.calls.market, at.total, at.feeds.got.market.quotes.A.price, at.shown - before, at.live().length], [3, 5, 1, 1, 0]);
  at.events.online(); await idle(); assert.equal(at.total, 5, '都有了就不再取');
});
test('D3-01 第一次就取回空行情，也当作没取到继续重试', async () => {
  const at = stage({ ...GOOD(), market: { quotes: {}, rates: { HKD: 0.9 } } }); await at.feeds.load();
  assert.deepEqual([at.live().map((timer) => timer.ms), at.feeds.got.market.rates.HKD], [[RETRY_MS[0]], 0.9]);
  at.answers.market = GOOD().market; await at.fire(at.live());
  assert.deepEqual([at.feeds.got.market.quotes.A.price, at.calls.market, at.live().length], [1, 2, 0]);
});
test('D3-01 日程卡住，行情照样自己重试、自己换上，卡住的不重复请求', async () => {
  const at = stage({ ...GOOD(), market: undefined, report_calendar: 'hang' }); void at.feeds.load(); await idle();
  assert.deepEqual(at.live().map((timer) => timer.ms), [RETRY_MS[0]]);
  at.answers.market = GOOD().market; at.events.online(); await idle();
  assert.deepEqual([at.feeds.got.market.quotes.A.price, at.calls], [1, { market: 2, report_calendar: 1, fundamentals: 1 }]);
  assert.equal(await at.feeds.loadOne('market'), 'same'); void at.feeds.load(); at.events.online(); await idle(); assert.equal(at.calls.report_calendar, 1, '同一份只有一个请求');
  // 卡太久就放弃，按没取到重试
  assert.equal(at.live(TIMEOUT_MS).length, 1); await at.fire(at.live(TIMEOUT_MS)); assert.deepEqual(at.live().map((timer) => timer.ms), [RETRY_MS[0]]);
  at.answers.report_calendar = GOOD().report_calendar; await at.fire(at.live());
  assert.deepEqual([at.feeds.got.reports, at.calls.report_calendar, at.live().length], [{ events: [] }, 2, 0]);
});
test('一直取不到，重试几次就停；空日程是正常的，不重试', async () => {
  for (const market of [undefined, { quotes: {} }]) {
    const at = stage({ ...GOOD(), market }); await at.feeds.load(); let rounds = 0;
    while (at.live().length && rounds < 9) { rounds += 1; await at.fire(at.live()); }
    assert.deepEqual([rounds, at.calls], [RETRY_MS.length, { market: RETRY_MS.length + 1, report_calendar: 1, fundamentals: 1 }]);
  }
});
test('取回来是坏的或空的，保留原来那份', async () => {
  const at = stage(GOOD()); await at.feeds.load(); const before = at.shown;
  for (const bad of ['<html>', { quotes: {} }, 'null']) { at.answers.market = bad; assert.equal(await at.feeds.load(), 'failed'); assert.equal(at.feeds.got.market.quotes.A.price, 1); }
  at.answers.market = GOOD().market; assert.equal(await at.feeds.load(), 'same'); assert.equal(at.shown, before);
});
test('回到前台：刚看过不重取，放久了重取，过了一天即使数据没变也重画', async () => {
  const at = stage(GOOD()); await at.feeds.load(); const first = at.shown; const back = async () => { at.events.visibilitychange(); await idle(); return [at.total, at.shown - first]; };
  assert.deepEqual(await back(), [3, 0]);
  at.later(FRESH_MS + 1); assert.deepEqual(await back(), [6, 0]);
  at.later(24 * 3600000); assert.deepEqual(await back(), [9, 1]);
});
