/* G1：历程页、年度详情、标普对比开关和两份公开数据的取用。数字的来历在 returns.test.mjs。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { PAGES } = await import('../../src/pages/index.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { createFormat } = await import('../../src/ui/format.js');
const { createFeeds, HISTORY_FILES, RETRY_MS } = await import('../../src/app/feeds.js');
const { createPrefs } = await import('../../src/storage/prefs.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { readBenchmark } = await import('../../src/selectors/benchmark.js');

const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const near = (left, right, say = '', slack = 0.005) => assert.ok(Math.abs(left - right) <= slack, `${say} ${left} ≠ ${right}`);
function open(id = 'normal', change = (item) => item) {
  const item = change(structuredClone(SAMPLES.find((one) => one.id === id)));
  const { view } = openLedger(sampleRaw(item), { market: item.market, prices: item.prices, benchmark: item.benchmark, fundamentals: item.fundamentals, today: new Date(`${item.today}T04:00:00`), supported: LEDGER_VERSION });
  const context = (more = {}) => ({ view, f: createFormat(false), ui: {}, params: {}, nameOf: (symbol) => symbol, compare: false, ...more });
  return { view, raw: (name, more) => String(PAGES[name](context(more))), page: (name, more) => clean(PAGES[name](context(more))), sheet: (id_, more) => clean(SHEETS.yearInfo(context({ params: { id: String(id_) }, ...more })).body) };
}
const has = (text, ...parts) => parts.forEach((part) => assert.ok(text.includes(part), `没有“${part}”：${text.slice(0, 500)}`));
const lacks = (text, ...parts) => parts.forEach((part) => assert.ok(!text.includes(part), `多了“${part}”`));

test('历程先给结论：年化、累计收益率、累计收益、实收股息和起止，逐年带金额、收益率、股息', () => {
  const text = open().page('income');
  has(text, '记录以来年化 +10 .61%', '2024 年初至 8 月 18 日', '+30.37%', '+¥72,421', '¥24,740', '2026 年 今年至今 +¥32,700 +10.34%', '2025 年 +¥24,200 +10.02%', '2024 年 +¥15,520.60 +7.39%', '实收股息 ¥7,300');
  lacks(text, '标普 500 +', '领先', '待核对', '—');
});
test('标普对比：默认关，打开后同屏给双方年化、差多少和各年同期，关掉不留空位', () => {
  const { page, raw, view } = open(); const off = page('income'); const on = page('income', { compare: true });
  // 指数 1,000 × 7.1 → 1,247.62 × 7.1，2023-12-29 到 2026-08-17 折成人民币 +24.762%；2.63 年年化 8.78%
  has(on, '组合 +10.61%', '标普 500 +8.78%', '领先 1.83 个百分点', '总回报指数，折成人民币，截至 8 月 17 日');
  // 2025 年 1,177 × 7 ÷ (1,100 × 7.2) ＝ 1.04028
  has(on, '标普 500 +4.03%', '标普 500 +11.55%', '标普 500 +7.51%'); near(8239 / 7920 - 1, 0.0403, '', 0.00005);
  lacks(off, '组合', '个百分点'); assert.ok(raw('income').includes('aria-checked="false"') && raw('income', { compare: true }).includes('aria-checked="true"'));
  // 开关不影响个人的数
  has(on, '+30.37%', '+¥72,421', '+¥32,700 +10.34%'); assert.ok(view.returns.life);
});
test('指数没取到、是价格指数：个人收益照常，打开对比只说一句，不当成零', () => {
  for (const change of [(item) => ({ ...item, benchmark: null }), (item) => ({ ...item, benchmark: { ...item.benchmark, kind: 'price' } })]) {
    const text = open('normal', change).page('income', { compare: true }); has(text, '+10 .61%', '指数数据还没取到，联网后会自动补上。', '+¥32,700 +10.34%'); lacks(text, '个百分点', '0.00%');
  }
  // 指数停在去年底：全期按共同区间比，今年那一行不列标普
  const text = open('normal', (item) => { ['dates', 'index', 'usdcny'].forEach((key) => { item.benchmark[key] = item.benchmark[key].slice(0, 3); }); return item; }).page('income', { compare: true });
  has(text, '记录以来年化 +10 .61%', '双方都从 2024 年初算到 2025 年末。', '截至 2025 年 12 月 31 日'); assert.equal(text.split('标普 500 +').length - 1, 3);
});
test('月度复盘：默认最近一个月，点别的月份换上，逐月加起来是全年', () => {
  const { page, raw } = open(); const text = page('income', { ui: { tab: 1 } });
  has(text, '今年账面收益 · CNY ¥ 32,700 .00 +10.34%', '年初净资产 ¥295,721', '净入金 +¥40,000', '8 月收益 +¥2,640 +0.75%', '期初净资产 ¥355,781', '当前净资产 ¥368,421', '股息 ¥1,980');
  has(page('income', { ui: { tab: 1, span: 2 } }), '2 月收益 −¥3,100', '期末净资产'); assert.equal((raw('income', { ui: { tab: 1 } }).match(/class="gainCol"/g) || []).length, 8);
  // 每一行都能翻到那个月的流水
  assert.equal((raw('income', { ui: { tab: 1 } }).match(/records:month=2026-0/g) || []).length, 8);
});
test('点进某一年：归因加得回总额，公司先列贡献大的，全部展开也对得上', () => {
  const { page, view } = open(); const why = { ui: { tab: 2 } }; const text = page('annual', { params: { year: '2026' }, ...why });
  has(text, '实收股息 +¥7,440', '股价变化 +¥25,260', '贡献最大', '600036.SH 股息 ¥1,400 · 涨跌 +¥4,956 +¥6,356', '查看全部 8 家'); lacks(text, '未拆分');
  const all = page('annual', { params: { year: '2026' }, ui: { tab: 2, all: true } }); const row = view.returns.years[0]; row.sourcesOfGain.companies.forEach((item) => has(all, item.symbol)); has(all, '收起');
  // 没有逐家记录的年份照样给出总额和股息，不列空表
  const past = page('annual', { params: { year: '2025' }, ...why }); has(past, '全年账面收益 · CNY ¥ 24,200 .00 收益率 +10.02%', '实收股息 +¥10,000', '未拆分 +¥14,200'); lacks(past, '贡献最大', '拖累');
  // 不指明年份就是最近一年；地址里写了没有的年份也一样
  assert.equal(page('annual', why), text); assert.equal(page('annual', { params: { year: '1999' }, ...why }), text);
});
test('缺什么少说什么：只有收益率的年份、只有股息的年份，主数字都不是破折号', () => {
  const { page } = open('normal', (item) => { item.ledger.yearlyManual = [{ year: 2022, source: 'manual', dividendCny: 500 }, { year: 2023, source: 'manual', capitalReturnRate: 0.06 }]; return item; });
  const rate = page('annual', { params: { year: '2023' }, ui: { tab: 2 } }); has(rate, '全年收益率 +6 .00%', '只有收益率，没有金额'); lacks(rate, '—'); const paid = page('annual', { params: { year: '2022' }, ui: { tab: 2 } }); has(paid, '全年实收股息 · CNY ¥ 500 .00', '这一年只有股息记录'); lacks(paid, '—', '标普');
});
test('当年持仓：今年是现在的，往年取年底留下的那份；没有就直说', () => {
  const { page } = open(); has(page('annual', { ui: { tab: 1 } }), '股票市值 · 8 月 18 日 ¥ 343,000 .00', '核心仓 63.4%', '1,500 股 · 41.60 元 ¥62,400 18.2%');
  has(page('annual', { params: { year: '2024' }, ui: { tab: 1 } }), '没有留下这一年的持仓');
  // 去年底没有专门留，但有那天的快照和收盘价：1,400 × 38.4
  has(page('annual', { params: { year: '2025' }, ui: { tab: 1 } }), '股票市值 · 2025 年 12 月 31 日 ¥ 303,376 .00', '1,400 股 · 38.40 元 ¥53,760 17.7%');
  const kept = open('normal', (item) => { item.ledger.yearlyHoldings = [{ year: 2025, date: '2025-12-31', totalMarketValueCny: 1000, source: 'auto', holdings: [{ symbol: '600900.SH', name: '长江电力', shares: 30, bucket: 'core', currency: 'CNY', price: 20, marketValueCny: 600 }, { symbol: '601006.SH', name: '大秦铁路', shares: 80, bucket: 'income', currency: 'CNY', price: 5, marketValueCny: 400 }] }]; return item; });
  has(kept.page('annual', { params: { year: '2025' }, ui: { tab: 1 } }), '股票市值 · 2025 年 12 月 31 日 ¥ 1,000 .00', '核心仓 60.0%', '600900.SH 30 股 · 20.00 元 ¥600 60.0%');
});
test('怎么算的：来源、起止和方法都在里面，主画面不写', () => {
  const { sheet } = open(); has(sheet('life'), '2.63 年', '连乘累计 +30.37%', '折成每年 +10.61%'); lacks(sheet('life'), '标普'); has(sheet('life', { compare: true }), '总回报，含股息再投资', '没有做汇率对冲', '数据到 8 月 17 日');
  has(sheet(2026), '2026 年初至 8 月 18 日', '手填的年末数', '逐笔流水', '按每次估值连乘', '逐笔到账'); has(sheet(2025), '手填');
  // 手填 4,000、净资产推算 4,500，以手填为准，另一个数查得到
  has(open('revised').sheet(2026), '收益 手填 +¥4,000');
});
test('隐藏金额：数字、涨跌方向和长短都不进标记', () => {
  for (const compare of [false, true]) for (const [name, more] of [['income', {}], ['income', { ui: { tab: 1 } }], ['annual', {}], ['annual', { ui: { all: true } }], ['annual', { ui: { tab: 1 } }]]) {
    const text = open().raw(name, { ...more, compare, f: createFormat(true) });
    lacks(text, 'class="up"', 'class="down"', 'class="rise"', 'class="fall"', '领先', '落后', 'width:', '¥'); assert.doesNotMatch(clean(text), /\d[\d,.]*%|\d{1,3},\d{3}/, name);
  }
});
test('每个样本的每一页、每个弹层都画得出来，没有异常字样', () => {
  for (const { id, ledger } of SAMPLES) {
    if (!ledger) continue; const book = open(id);
    for (const compare of [false, true]) for (const text of [...[0, 1].flatMap((tab) => [book.page('income', { ui: { tab }, compare }), ...book.view.returns.years.map((item) => book.page('annual', { params: { year: item.year }, ui: { tab }, compare }))]), ...(book.view.returns.years.length ? ['life', ...book.view.returns.years.map((item) => item.year)].map((key) => book.sheet(key, { compare })) : [])]) lacks(text, 'undefined', 'NaN', 'null', 'Infinity', '[object');
  }
});

/* ── 独立模拟 ── 每天按价格、股数、汇率逐项记真实盈亏，再看页面算的对不对。这里的算法和产品代码没有关系 */
function rng(seed) { let value = seed; return () => { value = (value * 48271) % 2147483647; return value / 2147483647; }; }
const addDay = (date, count) => new Date(Date.parse(`${date}T00:00:00Z`) + count * 86400000).toISOString().slice(0, 10);
function simulate(seed) {
  const next = rng(seed); const roll = (max) => Math.floor(next() * max); const cents = (value) => Math.round(value * 100) / 100;
  const symbols = [['600900.SH', 'CNY'], ['601006.SH', 'CNY'], ['00941.HK', 'HKD']]; const price = { '600900.SH': 25, '601006.SH': 6, '00941.HK': 80 }; const shares = { '600900.SH': 1000, '601006.SH': 5000, '00941.HK': 200 };
  let hkd = 0.9; let cash = 400000; let transit = 0; let date = '2025-11-20'; const first = date; const opening = { ...shares };
  const files = { dates: [], rates: { HKD: [], USD: [] }, prices: Object.fromEntries(symbols.map(([symbol]) => [symbol, []])) };
  const [trades, flows, dividends, shots, rounds] = [[], [], [], [], []]; const truth = {}; const daily = {};
  const rate = (symbol) => (symbol.endsWith('HK') ? hkd : 1); const stock = () => cents(symbols.reduce((total, [symbol]) => total + shares[symbol] * price[symbol] * rate(symbol), 0));
  const record = () => { files.dates.push(date); files.rates.HKD.push(hkd); files.rates.USD.push(7); symbols.forEach(([symbol]) => files.prices[symbol].push(price[symbol])); shots.push({ date, netCny: cents(stock() + cash + transit), totalMarketValueCny: stock(), cashCny: cents(cash), liabilityCny: 0, cashModelActive: true, rates: { CNY: 1, USD: 7, HKD: hkd }, holdings: symbols.filter(([symbol]) => shares[symbol]).map(([symbol]) => ({ symbol, shares: shares[symbol], bucket: 'core', taxRate: 0 })) }); };
  record(); let net = stock() + cash; const stamp = () => ({ createdAt: `${date}T02:00:00Z`, updatedAt: `${date}T02:00:00Z` });
  for (let day = 1; day <= 75; day += 1) {
    date = addDay(date, 1); const before = stock(); let gain = 0; let flow = 0;
    symbols.forEach(([symbol]) => { price[symbol] = Math.max(1, cents(price[symbol] * (0.96 + next() * 0.08))); }); hkd = Math.round(hkd * (0.997 + next() * 0.006) * 10000) / 10000; gain += stock() - before;
    if (roll(6) === 0) { const [symbol, currency] = symbols[roll(3)]; const side = roll(2) && shares[symbol] >= 200 ? 'sell' : 'buy'; const deal = cents(price[symbol] * (0.98 + next() * 0.04)); const fee = roll(20); const sign = side === 'buy' ? 1 : -1; const at = stock(); shares[symbol] += sign * 100; const paid = cents(100 * deal * rate(symbol)); const impact = cents(-sign * paid - fee); cash += impact; gain += stock() - at + impact; trades.push({ id: `tr_${day}`, date, symbol, side, shares: 100, price: deal, currency, fxRate: rate(symbol), feeCny: fee, cashTrackedCny: null, bucket: 'core', note: '', ...stamp() }); }
    if (roll(9) === 0) { const amount = roll(5) === 0 ? 2000000 : (roll(2) ? 1 : -1) * (1 + roll(20)) * 1000; cash += amount; flow += amount; flows.push({ id: `cf_${day}`, date, type: amount > 0 ? 'deposit' : 'withdrawal', amountCny: Math.abs(amount), cashTrackedCny: null, note: '', ...stamp() }); }
    if (roll(12) === 0) { const net_ = 100 + roll(900); cash += net_; gain += net_; dividends.push({ id: `dv_${day}`, symbol: '600900.SH', exDate: date, payDate: date, receivedDate: date, amountPerShare: net_ / 1000, shares: 1000, netCny: net_, grossCny: net_, sourceId: `600900.SH|${date}|${net_ / 1000}|CNY`, currency: 'CNY', eventSource: 'eastmoney', sharesSource: 'snapshotReplay', fxRate: 1, taxRate: 0, bucket: 'core', cashTrackedCny: null, receiptStatus: 'received', confidence: 'confirmed', confirmed: true, note: '', ...stamp() }); }
    if (day === 30) { cash -= 5000; transit += 5000; rounds.push({ id: 'ipo_s', name: '示例新股', buyDate: date, shares: 500, costPerShare: 10, cashTrackedCny: null, note: '', sells: [], ...stamp() }); }
    if (day === 55) { const sold = 10 + roll(8); cash += 500 * sold; transit -= 5000; gain += 500 * sold - 5000; rounds[0].sells.push({ id: 's1', date, shares: 500, price: sold, cashTrackedCny: null }); rounds[0].updatedAt = `${date}T02:00:00Z`; }
    // 有一天现金凭空多出 3,000，没有来源，不该算赚的
    if (day === 62) cash += 3000;
    const year = date.slice(0, 4); truth[year] = (truth[year] || 0) + gain; daily[year] = (daily[year] || 1) * (1 + gain / net); net = stock() + cash + transit; record();
  }
  const live = shots.pop(); const quotes = Object.fromEntries(symbols.map(([symbol, currency]) => [symbol, { symbol, name: symbol, price: price[symbol], previousClose: price[symbol], dividendPerShareTtm: 0, market: currency === 'HKD' ? 'HK' : 'CN', currency, dividends: [] }]));
  const ledger = { type: 'portfolio-snapshot', version: 5, holdings: symbols.filter(([symbol]) => shares[symbol]).map(([symbol], index) => ({ localId: index + 1, symbol, quantity: opening[symbol], bucket: 'core', accountType: 'default', taxRateOverride: '0', dividendPerShareTtmOverride: '', createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z' })), rates: { CNY: 1, USD: 7, HKD: hkd }, nextId: 9, showAmounts: true, activePage: 'home', liabilityCny: 0, currentCashCny: cash, currentCashAsOfDate: date, positionOpeningDate: addDay(first, 1), dividendLedger: dividends, dailySnapshots: shots, cashFlows: flows, trades, ipoRounds: rounds, yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerTombstones: [], recordTombstones: { cashFlowIds: [], tradeIds: [], ipoRoundIds: [], holdingSymbols: [], holdingDeletes: [] }, lastUpdatedAt: '' };
  return { truth, daily, live, files, date, ledger, market: { ok: true, updatedAt: `${date}T07:00:00Z`, rates: { CNY: 1, USD: 7, HKD: hkd }, quotes }, next };
}
test('随机模拟 60 份账本：年度金额与逐日真实盈亏分文不差，收益率与逐日连乘一致，归因还原总额', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const sim = simulate(seed * 7919); const read = (ledger) => openLedger(JSON.stringify(ledger), { market: sim.market, prices: sim.files, today: new Date(`${sim.date}T04:00:00`), supported: LEDGER_VERSION }).view;
    const view = read(sim.ledger); near(view.totals.stockCny, sim.live.totalMarketValueCny, `${seed} 现在的市值`, 0.02);
    for (const row of view.returns.years) {
      const key = String(row.year); near(row.gainCny, sim.truth[key], `${seed} ${key} 金额`, 0.6); near(row.rate, sim.daily[key] - 1, `${seed} ${key} 收益率`, 1e-5);
      near(row.periods.reduce((total, item) => total + item.gainCny, 0), row.gainCny, `${seed} ${key} 逐月`, 0.05); near(row.sourcesOfGain.items.reduce((total, item) => total + item.amountCny, 0), row.gainCny, `${seed} ${key} 归因`);
      const rest = row.sourcesOfGain.items.find((item) => item.key === 'rest')?.amountCny ?? 0; assert.ok(Math.abs(rest) < 1, `${seed} ${key} 剩下 ${rest} 说不清`);
    }
    // 随便丢掉六成快照，金额照样不差：起点、跨年那天留着
    const thin = read({ ...sim.ledger, dailySnapshots: sim.ledger.dailySnapshots.filter((item, index) => !index || item.date === '2025-12-31' || sim.next() > 0.6) });
    thin.returns.years.forEach((row) => near(row.gainCny, sim.truth[row.year], `${seed} ${row.year} 缺快照`, 0.6));
  }
});

/* ── 数据接入 ── */
function stage(answers, saved = null) {
  const timers = []; const events = {}; const calls = {}; let shown = 0; const win = { addEventListener: (name, run) => { events[name] = run; }, setTimeout: (run, ms) => { const timer = { run, ms, live: true }; timers.push(timer); return timer; }, clearTimeout: (timer) => { if (timer) timer.live = false; }, document: { visibilityState: 'visible', addEventListener: () => {} } };
  const fetch = async (path) => { calls[path] = (calls[path] || 0) + 1; const body = answers[path]; if (body === undefined) throw new Error('offline'); return { ok: true, text: async () => JSON.stringify(body) }; };
  return { answers, calls, events, get shown() { return shown; }, retries: () => timers.filter((timer) => timer.live && RETRY_MS.includes(timer.ms)), feeds: createFeeds({ fetch, onChange: () => { shown += 1; }, win, extra: HISTORY_FILES, saved }) };
}
const CORE = () => ({ 'data/market.json': { quotes: { A: { price: 1 } } }, 'data/report_calendar.json': { events: [] }, 'data/fundamentals.json': { companies: { A: {} } } });
const idle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const rows = (last) => ({ kind: 'total-return', currency: 'USD', dates: ['2025-12-31'], index: [last], usdcny: [7] });
test('两份历史数据取不到，不算这次更新失败；留着上次的，联网后自己补，补到就存下', async () => {
  const saved = createPrefs({ backend: createMemoryBackend() }); await saved.open(); await saved.set('benchmark', rows(100));
  const at = stage(CORE(), saved); assert.equal(at.feeds.got.benchmark.index[0], 100, '一打开就有上次的'); assert.equal(await at.feeds.load(), 'updated'); await idle();
  assert.deepEqual([at.feeds.got.benchmark.index[0], at.feeds.got.prices, at.retries().length], [100, null, 2]); assert.equal(await at.feeds.load(), 'same', '行情没变就说没变');
  at.answers['data/benchmark.json'] = { dates: [] }; at.events.online(); await idle(); assert.equal(at.feeds.got.benchmark.index[0], 100, '空的不换');
  at.answers['data/benchmark.json'] = rows(120); at.events.online(); await idle(); assert.deepEqual([at.feeds.got.benchmark.index[0], saved.get('benchmark').index[0]], [120, 120]); assert.equal(at.calls['data/market.json'], 2, '补历史数据时行情不重复取');
});
test('偏好存在单独的地方：重开还在，存不进去也照常用', async () => {
  const backend = createMemoryBackend(); const one = createPrefs({ backend }); await one.open(); assert.equal(one.get('compare'), null); await one.set('compare', true);
  const two = createPrefs({ backend }); await two.open(); assert.equal(two.get('compare'), true); await two.set('compare', false); const three = createPrefs({ backend }); await three.open(); assert.equal(three.get('compare'), false);
  const broken = createPrefs({ backend: { run: async () => { throw new Error('满了'); } } }); await broken.open(); await broken.set('compare', true); assert.equal(broken.get('compare'), true);
});
const load = async (name) => JSON.parse(await readFile(new URL(`../../data/${name}`, import.meta.url), 'utf8'));
/* 准备发布的那份代码默认不带标普数据（I3），没有就跳过，有就照样核对 */
test('随包带的指数是总回报、逐日有汇率、日期不重复', { skip: !existsSync(new URL('../../data/benchmark.json', import.meta.url)) && '这份代码没有带标普数据' }, async () => {
  const bench = await load('benchmark.json');
  assert.deepEqual([bench.kind, bench.currency, bench.symbol], ['total-return', 'USD', '^SP500TR']); assert.deepEqual([bench.index.length, bench.usdcny.length], [bench.dates.length, bench.dates.length]); assert.deepEqual([...new Set(bench.dates)].sort(), bench.dates); assert.ok(bench.index.every((value) => value > 0) && bench.usdcny.every((value) => value > 5 && value < 9)); assert.ok(readBenchmark(bench));
});
test('随包带的价格文件每列对齐', async () => {
  const prices = await load('price-history.json');
  assert.deepEqual([...new Set(prices.dates)].sort(), prices.dates); [...Object.values(prices.prices), ...Object.values(prices.rates)].forEach((column) => assert.equal(column.length, prices.dates.length));
});
