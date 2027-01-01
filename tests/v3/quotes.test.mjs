/* K2b：打开、回到前台、盘中定时和手动更新报价。报价全部是合成的，不联网。答案手算，写在注释里。 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION } = await import('../../src/storage/snapshot.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { posterOf } = await import('../../src/selectors/year-review.js');
const { checkedAt, emptyBook, laterQuote, outcomeOf, parseQuotes, readBook, sourceCode, takeQuotes, withLive } = await import('../../src/selectors/quotes.js');
const { inSession, lastClose, localTime } = await import('../../src/selectors/market-days.js');
const { AGAIN_MS, FILE_MS, POLL_MS, QUOTE_HOST, WAIT_MS, createLiveQuotes, quotesAllowed } = await import('../../src/app/live-quotes.js');
const { whenCalm } = await import('../../src/app/calm.js');
const { createReload } = await import('../../src/app/reload.js');
const { data, dataState, reloadText } = await import('../../src/pages/data.js');
const { createFormat } = await import('../../src/ui/format.js');

const [U, H, A] = ['MSFT', '00700.HK', '600900.SH']; const ALL = [U, H, A];
const T = (text) => Date.parse(text);
/* 一行报价。stamp 是交易所当地时间，volume 为 0 是今天还没成交 */
const line = (symbol, price, previousClose, stamp, { volume = 100, name = '示例', code = null } = {}) => { const fields = Array(40).fill(''); Object.assign(fields, { 0: '1', 1: name, 2: code ?? (symbol === U ? 'MSFT.OQ' : symbol.slice(0, symbol.indexOf('.'))), 3: price, 4: previousClose, 5: volume ? price : 0, 6: volume, 30: stamp }); return `v_${sourceCode(symbol)}="${fields.join('~')}";`; };
const one = (at, ...rows) => parseQuotes(rows.join('\n'), ALL, T(at));
const file = (updatedAt, quotes, more = {}) => ({ ok: true, updatedAt, rates: { CNY: 1, USD: 7.1, HKD: 0.9 }, quotes: Object.fromEntries(Object.entries(quotes).map(([symbol, item]) => [symbol, { symbol, name: symbol, previousClose: item.price, currency: symbol === H ? 'HKD' : symbol === U ? 'USD' : 'CNY', market: symbol === H ? 'HK' : symbol === U ? 'US' : 'CN', dividends: [], ...item }])), ...more });
const take = (book, answer, market) => takeQuotes(book, answer, market, T('2027-01-04T08:00:00Z'));

test('三种时间写法都换成世界时，夏令时和冬令时各按各的', () => {
  const winter = one('2027-01-04T22:00:00Z', line(U, 13, 12, '2027-01-04 16:00:01'), line(H, 410, 400, '2027/01/04 10:30:05'), line(A, 21, 20, '20270104103010'));
  assert.deepEqual([U, H, A].map((symbol) => [winter.get(symbol).pricedAt, winter.get(symbol).tradedOn]), [['2027-01-04T21:00:01.000Z', '2027-01-04'], ['2027-01-04T02:30:05.000Z', '2027-01-04'], ['2027-01-04T02:30:10.000Z', '2027-01-04']]);
  assert.equal(one('2026-07-01T22:00:00Z', line(U, 13, 12, '2026-07-01 16:00:01')).get(U).pricedAt, '2026-07-01T20:00:01.000Z');
});

test('错位的、没价格的、时间写坏的、比现在还晚的、开市以前的，一行都不收', () => {
  const at = '2027-01-04T03:00:00Z';
  for (const [say, row] of [['代码对不上', line(H, 410, 400, '2027/01/04 10:30:00', { code: '00005' })], ['没有价格', line(H, 0, 400, '2027/01/04 10:30:00')], ['价格写坏', line(H, 'x', 400, '2027/01/04 10:30:00')], ['没有时间', line(H, 410, 400, '')], ['日期不存在', line(H, 410, 400, '2027/02/31 10:30:00')], ['比现在晚', line(H, 410, 400, '2027/01/04 11:03:00')], ['还没开市', line(H, 400, 400, '2027/01/04 09:10:00')], ['不在名单里', 'v_hk00005="100~x~00005~1~1~1~1";'], ['网页', '<html>']]) assert.equal(one(at, row).size, 0, say);
  assert.equal(one(at, line(H, 410, 400, '2027/01/04 11:01:00')).size, 1, '两边的钟差一点不要紧');
});

test('收盘要时刻已过，答复里最晚的一笔也到了收盘，只凭设备的钟不算', () => {
  const closing = (at, ...rows) => one(at, ...rows).get(rows[0].includes('MSFT') ? U : rows[0].includes('hk') ? H : A)?.closing;
  assert.equal(closing('2027-01-04T08:29:00Z', line(H, 410, 400, '2027/01/04 16:08:00')), false);
  assert.equal(closing('2027-01-04T08:30:00Z', line(H, 410, 400, '2027/01/04 16:08:00')), true);
  assert.equal(closing('2026-12-31T09:00:00Z', line(H, 410, 400, '2026/12/31 11:59:59')), true, '半日市');
  assert.equal(closing('2027-01-04T22:00:00Z', line(U, 13, 12, '2027-01-04 11:20:00')), false, '设备的钟快了几个小时，或者是存着的旧答复');
  // 自己那只下午两点以后没再成交，同一市场别的已经到收盘
  assert.equal(parseQuotes([line(A, 21, 20, '20270104140000'), line('601006.SH', 7, 7, '20270104150003', { code: '601006' })].join('\n'), [A, '601006.SH'], T('2027-01-04T08:00:00Z')).get(A).closing, true);
});

test('先看成交日，再看报价时刻，迟到的答复顶不掉新的', () => {
  const quote = (tradedOn, pricedAt, price, seen = pricedAt) => ({ price, tradedOn, pricedAt, priceUpdatedAt: seen });
  const now = quote('2027-01-04', '2027-01-04T03:00:00Z', 410);
  for (const [say, late] of [['前一天的', quote('2026-12-31', '2026-12-31T04:00:00Z', 400, '2027-01-04T05:00:00Z')], ['同一天更早的', quote('2027-01-04', '2027-01-04T02:30:00Z', 405, '2027-01-04T05:00:00Z')]]) assert.equal(laterQuote(now, late), now, say);
  for (const [say, next] of [['后一天', quote('2027-01-05', '2027-01-05T02:00:00Z', 411)], ['同一天更晚', quote('2027-01-04', '2027-01-04T03:01:00Z', 412)], ['同一时刻的更正', quote('2027-01-04', '2027-01-04T03:00:00Z', 410.2, '2027-01-04T03:05:00Z')]]) assert.equal(laterQuote(now, next), next, say);
});

test('行情文件和直取的比，也看这一只自己的时间', () => {
  const live = take(emptyBook(), one('2027-01-04T03:00:30Z', line(H, 410, 400, '2027/01/04 11:00:00')), null);
  const price = (updatedAt, item) => withLive(file(updatedAt, { [H]: item }), live).quotes[H].price;
  assert.equal(price('2027-01-01T01:10:00Z', { price: 400 }), 410);
  assert.equal(price('2027-01-04T05:00:00Z', { price: 400, tradedOn: '2026-12-31', priceUpdatedAt: '2027-01-04T05:00:00Z' }), 410, '文件新，成交日旧');
  assert.equal(price('2027-01-04T05:00:00Z', { price: 405, tradedOn: '2027-01-04', priceUpdatedAt: '2027-01-04T02:00:00Z' }), 410, '文件新，这一只的时刻旧');
  assert.equal(price('2027-01-04T05:00:00Z', { price: 412, tradedOn: '2027-01-04', priceUpdatedAt: '2027-01-04T05:00:00Z' }), 412, '文件里的确实更晚');
  assert.equal(price('2027-01-04T05:00:00Z', { price: 405 }), 410, '没写时刻，证明不了更新');
  assert.equal(price('2027-01-05T09:10:00Z', { price: 415 }), 415, '直取断了一天以上，才换成文件的');
});

test('汇率、派息和没直取到的几只照旧用文件里的，时间也照旧', () => {
  const market = file('2027-01-03T09:10:00Z', { [H]: { price: 400, dividendPerShareTtm: 5 }, [A]: { price: 20 } }); const book = take(emptyBook(), one('2027-01-04T03:00:30Z', line(H, 410, 400, '2027/01/04 11:00:00')), market);
  const merged = withLive(market, book);
  assert.deepEqual([merged.ratesUpdatedAt, merged.updatedAt, merged.quotes[H].dividendPerShareTtm, merged.quotes[A].price, merged.quotes[A].fileAt, merged.quotes[A].priceUpdatedAt], ['2027-01-03T09:10:00Z', '2027-01-04T03:00:30.000Z', 5, 20, '2027-01-03T09:10:00Z', undefined]);
  assert.equal(withLive({ ...market, ratesUpdatedAt: '' }, book).ratesUpdatedAt, '', '从没取到过的汇率不当成取到了');
  assert.equal(withLive(market, emptyBook()), market, '没有直取的，原样不动'); assert.equal(withLive(null, book), null);
});

test('停牌或今天还没成交：沿用那天的成交日，今天的涨跌是 0', () => {
  const market = file('2027-01-01T01:10:00Z', { [H]: { price: 410 } }); let book = take(emptyBook(), one('2026-12-31T09:00:00Z', line(H, 410, 400, '2026/12/31 11:59:59')), market);
  book = take(book, one('2027-01-04T02:00:00Z', line(H, 410, 410, '2027/01/04 09:45:00', { volume: 0 })), market);
  assert.deepEqual([book.quotes[H].tradedOn, book.quotes[H].price, book.quotes[H].previousClose, book.quotes[H].priceUpdatedAt], ['2026-12-31', 410, 410, '2027-01-04T02:00:00.000Z']);
  const kept = take(book, one('2027-01-04T02:01:00Z', line(H, 300, 300, '2027/01/04 09:46:00', { volume: 0 })), market); assert.deepEqual(kept.quotes[H], book.quotes[H], '价格对不上的说不清，不动');
  assert.deepEqual(take(emptyBook(), one('2027-01-04T02:00:00Z', line(H, 410, 410, '2027/01/04 09:45:00', { volume: 0 })), market).quotes, {}, '手上没有的不猜成交日');
});
test('长期停牌的：又核对过一次，不算旧报价，也不编成交日和凭据', () => {
  const market = file('2027-01-03T09:10:00Z', { [H]: { price: 410, previousClose: 400 }, [A]: { price: 20 } }); const rows = [line(A, 21, 20, '20270104100000'), line(H, 410, 410, '2027/01/04 10:00:00', { volume: 0 })];
  const book = take(emptyBook(), one('2027-01-04T02:00:30Z', ...rows), market); const own = withLive(market, readBook(JSON.parse(JSON.stringify(book)))).quotes[H];
  assert.deepEqual([own.price, own.previousClose, own.fileAt, own.tradedOn, own.priceUpdatedAt, book.closes], [410, 410, '2027-01-04T02:00:30.000Z', undefined, undefined, {}]);
  const moved = withLive(file('2027-01-03T09:10:00Z', { [H]: { price: 411 } }), book).quotes[H]; assert.deepEqual([moved.price, moved.fileAt], [411, '2027-01-03T09:10:00Z'], '价格对不上，仍按文件的时间');
  const timed = withLive(file('2027-01-03T09:10:00Z', { [H]: { price: 410, priceUpdatedAt: '2027-01-03T09:10:00Z' } }), book).quotes[H]; assert.equal(timed.priceUpdatedAt, '2027-01-04T02:00:30.000Z', '文件写了时刻的，换成刚核对的这次');
});

/* 跨年：10 股，2025 年末 9、2026 年末 10 都按 7 折算，年末记下的是 700。真正的收盘 12：10 × 12 × 7 ＝ 840，去年收益 840 − 630 ＝ 210；
   1 月 4 日 13、汇率 7.1：10 × 13 × 7.1 ＝ 923，今年 923 − 840 ＝ 83。没有凭据时年末仍是 700，写明暂估 */
function across(market, prices = null) {
  const stamp = '2024-01-01T05:00:00Z'; const rates = { USD: 7, HKD: 0.9, CNY: 1 };
  const shot = (date, price) => ({ date, netCny: price * 70, totalMarketValueCny: price * 70, cashCny: 0, liabilityCny: 0, cashModelActive: true, rates, holdings: [{ symbol: U, shares: 10, bucket: 'core', taxRate: 0 }] });
  const raw = { type: 'portfolio-snapshot', version: 5, nextId: 9, holdings: [{ symbol: U, quantity: 10, localId: 1, bucket: 'core', accountType: 'default', taxRateOverride: '0', createdAt: stamp, updatedAt: stamp }], showAmounts: true, rates, activePage: 'home', liabilityCny: 0, currentCashCny: 0, currentCashAsOfDate: '2024-01-01', positionOpeningDate: '2024-01-01', dailySnapshots: [shot('2025-12-31', 9), shot('2026-12-31', 10)], dividendLedger: [], trades: [], cashFlows: [], yearlyHoldings: [], yearlyArchives: [], yearlyManual: [], ipoRounds: [] };
  const { view } = openLedger(JSON.stringify(raw), { market, prices, today: new Date(market.updatedAt), supported: LEDGER_VERSION }); const [past, now] = [2026, 2027].map((year) => view.returns.years.find((item) => item.year === year));
  return [past.endNetCny, past.gainCny, now.gainCny, posterOf(view, past, { reveal: true }).gainCny, past.unsettled];
}
const DAILY = file('2026-12-31T20:30:00Z', { [U]: { price: 11.5 } });
test('元旦打开时看到的年末收盘留得住，新年换了价、关掉重开都还在', () => {
  let book = take(emptyBook(), one('2027-01-01T07:30:00Z', line(U, 12, 11, '2026-12-31 16:00:01')), DAILY); assert.deepEqual(across(withLive(DAILY, book)).slice(0, 2), [840, 210]);
  book = readBook(JSON.parse(JSON.stringify(book))); book = take(book, one('2027-01-04T15:20:00Z', line(U, 13, 12, '2027-01-04 10:20:00')), DAILY);
  assert.equal(withLive(DAILY, book).quotes[U].price, 13); assert.deepEqual(across(withLive(DAILY, book)), [840, 210, 83, 210, false]);
  // 之后又来了迟到的旧答复
  book = take(book, one('2027-01-04T15:21:00Z', line(U, 11.8, 11, '2026-12-31 15:59:00')), DAILY); assert.deepEqual(across(withLive(DAILY, book)), [840, 210, 83, 210, false]);
});
test('只有盘中价、或者钟不对，不冒充年末收盘，写明暂估', () => {
  // 正式环境有每天的价格文件，年末以后还在更新，才核对得出来
  const prices = { version: 1, updatedAt: '', dates: ['2026-12-31', '2027-01-04'], rates: { HKD: [0.9, 0.9], USD: [7, 7.1] }, prices: { [U]: [10, 13] } };
  for (const at of ['2026-12-31T20:31:00Z', '2026-12-31T23:30:00Z']) {
    const book = take(emptyBook(), one(at, line(U, 11.8, 11, '2026-12-31 15:31:00')), DAILY); assert.deepEqual(book.closes, {});
    // 还没换价时也一样：钟已经过了收盘，手上这个价仍是盘中的
    assert.deepEqual(across({ ...withLive(DAILY, book), updatedAt: '2027-01-01T05:00:00Z' }, { ...prices, dates: ['2026-12-31', '2027-01-01'] }).slice(0, 2), [700, 70]);
    const next = take(book, one('2027-01-04T15:20:00Z', line(U, 13, 12, '2027-01-04 10:20:00')), DAILY); assert.deepEqual(across(withLive(DAILY, next), prices), [700, 70, 223, 70, true]);
  }
});
test('行情文件里的收盘凭据，被直取的新价换下来以前先留一份', () => {
  const dated = file('2027-01-01T01:10:00Z', { [U]: { price: 12, tradedOn: '2026-12-31', priceUpdatedAt: '2027-01-01T01:10:00Z' } });
  const book = take(emptyBook(), one('2027-01-04T15:20:00Z', line(U, 13, 12, '2027-01-04 10:20:00')), dated); assert.deepEqual(across(withLive(dated, book)), [840, 210, 83, 210, false]);
  // 已经有更晚看到的收盘，文件里更早看到的顶不掉
  const seen = take(emptyBook(), one('2027-01-01T07:30:00Z', line(U, 12.1, 11, '2026-12-31 16:00:01')), null); assert.equal(take(seen, new Map(), dated).closes[U]['2026-12-31'][0], 12.1);
  // 没写自己时刻的文件价不算凭据
  const vague = file('2027-01-01T01:10:00Z', { [U]: { price: 12, tradedOn: '2026-12-31' } }); assert.deepEqual(take(emptyBook(), new Map(), vague).closes, {});
});
test('收盘只留近 40 天和每年最后一个；存坏了的当没有', () => {
  const closes = { [U]: Object.fromEntries(['2026-06-01', '2026-10-01', '2026-12-31', '2027-03-01', '2027-06-01'].map((day) => [day, [1, `${day}T22:00:00Z`]])) };
  assert.deepEqual(Object.keys(takeQuotes({ quotes: {}, closes }, new Map(), null, T('2027-06-20T00:00:00Z')).closes[U]), ['2026-12-31', '2027-06-01']);
  for (const bad of [null, 'x', [], {}, { quotes: [], closes: {} }]) assert.deepEqual(readBook(bad), emptyBook());
  assert.deepEqual(readBook({ quotes: { [U]: { price: 1 } }, closes: {} }).quotes, {});
});

test('现价、市值、净资产一起变，数据详情写到几点几分', () => {
  // 100 股港股 400 → 410，汇率 0.9：36,000 → 36,900；10 股美股 12，汇率 7.1：852；现金 1,000。净资产 37,852 → 38,752，涨跌 900
  const stamp = '2024-01-01T05:00:00Z'; const hold = (symbol, quantity, localId) => ({ symbol, quantity, localId, bucket: 'core', accountType: 'default', taxRateOverride: '0', createdAt: stamp, updatedAt: stamp });
  const raw = JSON.stringify({ type: 'portfolio-snapshot', version: 5, nextId: 9, holdings: [hold(H, 100, 1), hold(U, 10, 2)], showAmounts: true, rates: { USD: 7.1, HKD: 0.9, CNY: 1 }, activePage: 'home', liabilityCny: 0, currentCashCny: 1000, currentCashAsOfDate: '2024-01-01', positionOpeningDate: '2024-01-01', dailySnapshots: [], dividendLedger: [], trades: [], cashFlows: [], yearlyHoldings: [], yearlyArchives: [], yearlyManual: [], ipoRounds: [] });
  const market = file('2027-01-04T01:10:00Z', { [H]: { price: 400 }, [U]: { price: 12 } }); const view = (now) => openLedger(raw, { market: now, today: new Date('2027-01-04T02:31:00Z'), supported: LEDGER_VERSION }).view;
  assert.equal(view(market).totals.netCny, 37852);
  const shown = (at, row) => { const own = view(withLive(market, take(emptyBook(), one(at, row, line(U, 12, 12, '2026-12-31 16:00:01')), market))); const body = String(data({ view: own, f: createFormat(false), ui: {}, range: 1, params: {}, nameOf: (symbol) => symbol })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); return [own, body]; };
  const [own, body] = shown('2027-01-04T02:30:40Z', line(H, 410, 400, '2027/01/04 10:30:05'));
  assert.deepEqual([own.holdings.find((item) => item.symbol === H).price, own.totals.stockCny, own.totals.netCny, own.market.dailyPnlCny], [410, 37752, 38752, 900]);
  const local = (text) => { const date = new Date(text); return [date.getHours(), date.getMinutes()].map((number) => String(number).padStart(2, '0')).join(':'); };
  assert.ok(body.includes(`港股 ${local('2027-01-04T02:30:05Z')}`) && /美股 [^·]*12 月 31 日收盘/.test(body), body.slice(0, 500)); assert.ok(!/实时|晚 \d+ 分钟/.test(body));
  assert.match(shown('2027-01-04T02:30:40Z', line(H, 410, 400, '2027/01/04 10:15:05'))[1], /晚 16 分钟/);
});

test('交易时段按当地的钟点，午休、周末、美股假日不算，夏令时跟着变', () => {
  const on = (currency, text, extra) => inSession(currency, T(text), extra);
  assert.deepEqual([on('HKD', '2027-01-04T01:30:00Z'), on('HKD', '2027-01-04T01:29:00Z'), on('HKD', '2027-01-04T04:30:00Z'), on('HKD', '2027-01-03T02:00:00Z'), on('CNY', '2027-01-04T07:00:00Z'), on('CNY', '2027-01-04T07:00:00Z', 15)], [true, false, false, false, false, true]);
  assert.deepEqual([on('USD', '2027-01-04T14:30:00Z'), on('USD', '2027-01-04T14:00:00Z'), on('USD', '2026-07-01T13:30:00Z'), on('USD', '2027-01-01T15:00:00Z')], [true, false, true, false]);
  assert.deepEqual(localTime('USD', T('2027-01-05T02:00:00Z')), { day: '2027-01-04', minute: 1260 });
  assert.equal(new Date(lastClose('USD', T('2027-01-03T12:00:00Z'))).toISOString(), '2027-01-01T21:30:00.000Z'); assert.equal(new Date(lastClose('HKD', T('2027-01-04T08:29:00Z'))).toISOString(), '2027-01-01T08:30:00.000Z');
});

/* ── 什么时候去取 ── */
const idle = () => new Promise((resolve) => { setTimeout(resolve, 3); });
function stage({ start = '2027-01-04T02:00:00Z', allowed = true, saved = null, quotes = { [H]: { price: 400 }, [U]: { price: 12 }, [A]: { price: 20 }, '733642.SH': { price: 1 }, 'BAD CODE': { price: 1 } } } = {}) {
  let time = T(start); const events = {}; const asked = []; const limits = []; let tick = null; const seen = { shown: 0, files: 0 };
  const win = { addEventListener: (name, run) => { events[name] = run; }, setTimeout: (run, ms) => { const item = { run, ms, live: true }; limits.push(item); return item; }, clearTimeout: (item) => { if (item) item.live = false; }, setInterval: (run) => { tick = run; return 1; }, clearInterval: () => { tick = null; }, document: { visibilityState: 'visible', addEventListener: (name, run) => { events[name] = run; }, removeEventListener() {} } };
  const at = { events, asked, limits, seen, win, price: 410, mode: 'ok' };
  const feeds = { got: { market: quotes && file(start, quotes) }, loadOne: async () => { seen.files += 1; return 'same'; } };
  const minute = () => { const { minute: own, day } = localTime('HKD', time); return `${day.replaceAll('-', '/')} ${String(Math.floor(own / 60)).padStart(2, '0')}:${String(own % 60).padStart(2, '0')}:00`; };
  const fetch = (url, options) => { asked.push([url, options]); if (at.mode === 'down') return Promise.reject(new Error('offline')); if (at.mode === 'hang') return new Promise(() => {}); if (at.mode === 'html') return Promise.resolve({ ok: true, arrayBuffer: async () => new TextEncoder().encode('<html>').buffer }); return Promise.resolve({ ok: true, arrayBuffer: async () => new TextEncoder().encode(line(H, at.price, 400, minute())).buffer }); };
  const live = createLiveQuotes({ feeds, fetch, allowed, onChange: () => { seen.shown += 1; }, saved, win, now: () => time });
  // 每 15 秒看一次，走过这么多毫秒
  const pass = async (ms) => { for (let gone = 0; gone < ms; gone += 15000) { time += 15000; tick?.(); await idle(); } };
  return Object.assign(at, { live, feeds, pass, jump: (text) => { time = T(text); }, turn: async (state) => { win.document.visibilityState = state; events.visibilitychange(); await idle(); } });
}

test('问的是公开名单的全部，不带授权码和来源页，和持有哪几只无关', async () => {
  const at = stage(); await at.live.start(); const [url, options] = at.asked[0];
  assert.equal(url.split('&')[0], `${QUOTE_HOST}/q=hk00700,sh600900,sh733642,usMSFT`);
  assert.deepEqual([options.credentials, options.referrerPolicy, options.cache, options.redirect, options.headers, options.body, options.method], ['omit', 'no-referrer', 'no-store', 'error', undefined, undefined, undefined]);
  assert.equal(at.live.market().quotes[H].price, 410);
});
test('名称是 GBK 编码，字里带着分隔符也不错位', async () => {
  // 0x81 0x7E 是一个 GBK 汉字，后一个字节和 ~ 一样
  const at = stage(); const plain = line(H, 410, 400, '2027/01/04 10:00:00', { name: '@@' }); const bytes = new TextEncoder().encode(plain); const spot = plain.indexOf('@@'); bytes.set([0x81, 0x7e], spot);
  const live = createLiveQuotes({ feeds: at.feeds, fetch: async () => ({ ok: true, arrayBuffer: async () => bytes.buffer }), allowed: true, onChange() {}, win: at.win, now: () => T('2027-01-04T02:00:30Z') });
  assert.equal(await live.refresh(), 'updated'); assert.equal(live.market().quotes[H].price, 410);
});
test('开市时每分钟一次，放到后台就停，回来马上补一次', async () => {
  const at = stage(); await at.live.start(); await at.pass(3 * POLL_MS); assert.equal(at.asked.length, 4);
  await at.turn('hidden'); await at.pass(10 * POLL_MS); assert.equal(at.asked.length, 4);
  at.price = 415; await at.turn('visible'); assert.deepEqual([at.asked.length, at.live.market().quotes[H].price], [5, 415]);
  await at.turn('hidden'); await at.turn('visible'); await at.turn('hidden'); await at.turn('visible'); assert.equal(at.asked.length, 5, '来回切不重复取');
});
test('在后台打开的，只取第一次', async () => {
  const at = stage(); at.win.document.visibilityState = 'hidden'; await at.live.start(); await at.pass(5 * POLL_MS); assert.equal(at.asked.length, 1);
});
test('休市不每分钟取；刚开市、收盘价算准以后各会再取', async () => {
  const at = stage({ start: '2027-01-02T02:00:00Z' }); await at.live.start(); await at.pass(20 * POLL_MS); assert.equal(at.asked.length, 1);
  const late = stage({ start: '2027-01-04T08:26:00Z', quotes: { [H]: { price: 400 } } }); await late.live.start(); await late.pass(10 * POLL_MS); assert.equal(late.asked.length, 2, '8:30 以后补一次');
  const dawn = stage({ start: '2027-01-04T01:28:00Z' }); await dawn.live.start(); await dawn.pass(4 * POLL_MS); assert.ok(dawn.asked.length >= 3, String(dawn.asked.length));
});
test('取不到就隔久一点再试，原来的价格留着，恢复联网马上取', async () => {
  const at = stage(); await at.live.start(); at.mode = 'down'; const before = at.live.market(); await at.pass(10 * POLL_MS);
  const tries = at.asked.length - 1; assert.ok(tries >= 3 && tries <= 4, String(tries)); assert.equal(at.live.market().quotes[H].price, 410); assert.equal(at.live.market(), before); assert.equal(AGAIN_MS.length, 3);
  at.mode = 'ok'; at.price = 420; at.events.online(); await idle(); assert.equal(at.live.market().quotes[H].price, 420);
  for (const mode of ['html', 'down']) { at.mode = mode; assert.equal(await at.live.refresh(), 'failed', mode); assert.equal(at.live.market().quotes[H].price, 420); }
});
test('卡住的放弃，同一时间只有一个请求，连着点只取一次', async () => {
  const at = stage(); at.mode = 'hang'; const first = at.live.refresh(); assert.equal(at.live.refresh(), first); assert.equal(at.asked.length, 1);
  at.limits.filter((item) => item.live && item.ms === WAIT_MS).forEach((item) => item.run()); assert.equal(await first, 'failed'); assert.equal(at.asked[0][1].signal.aborted, true);
  at.mode = 'ok'; assert.equal(await at.live.refresh(), 'updated'); const count = at.asked.length; assert.equal(await at.live.reload(), 'same'); assert.equal(at.asked.length, count);
  at.jump('2027-01-04T02:00:10Z'); at.price = 411; assert.equal(await at.live.reload(), 'updated'); assert.equal(at.asked.length, count + 1);
});
test('没有放行这个地址：一个请求都不发，行情原样，只按时重取行情文件', async () => {
  const at = stage({ allowed: false }); assert.equal(await at.live.start(), 'off'); assert.equal(await at.live.reload(), 'off'); await at.pass(2 * FILE_MS); at.events.online(); await idle();
  assert.deepEqual([at.asked.length, at.seen.files, at.live.market() === at.feeds.got.market], [0, 2, true]);
  const empty = stage({ quotes: null }); assert.equal(await empty.live.start(), 'off'); assert.equal(empty.live.market(), null);
});
test('放行要写明完整的地址', () => {
  const allow = (sources) => quotesAllowed({ querySelector: () => (sources === null ? null : { content: `default-src 'self'; connect-src ${sources}; form-action 'none'` }) });
  assert.deepEqual([allow("'self' https://api.github.com https://qt.gtimg.cn"), allow("'self' https://api.github.com"), allow('*'), allow('https://*.gtimg.cn'), allow("'self' https://qt.gtimg.cn.example.com"), allow(null)], [true, false, false, false, false, false]);
});
test('上次取到的留在这台设备上，只有公开的价格；重开先用它，取到新的再换', async () => {
  const kept = new Map(); const saved = { get: (key) => kept.get(key) ?? null, set: (key, value) => { kept.set(key, JSON.parse(JSON.stringify(value))); } };
  const at = stage({ saved }); await at.live.start(); assert.deepEqual([...kept.keys()], ['quotes']); assert.deepEqual(Object.keys(kept.get('quotes').quotes), [H]);
  const again = stage({ saved, start: '2027-01-04T02:05:00Z' }); again.mode = 'down'; await again.live.start(); assert.equal(again.live.market().quotes[H].price, 410);
});
test('手指按着或正在滑，等停下来再重画', () => {
  const events = {}; const timers = []; let time = 1000; let count = 0; const win = { performance: { now: () => time }, addEventListener: (name, run) => { events[name] = run; }, setTimeout: (run) => { timers.push(run); return timers.length; }, clearTimeout() {} };
  const ask = whenCalm(() => { count += 1; }, win); ask(); assert.equal(count, 1);
  events.pointerdown(); ask(); assert.equal(count, 1); time += 200; events.pointerup(); timers.pop()(); assert.equal(count, 1); time += 300; timers.pop()(); assert.equal(count, 2);
  events.scroll(); ask(); assert.equal(count, 2); time += 300; timers.pop()(); assert.equal(count, 3);
});

/* ── K2b 首轮整改：只看持有的这几只 ── */
const TEN = '2027-01-04T02:01:00Z'; const LATER = '2027-01-04T02:37:00Z';
/* 收到一份答复，rows 是行情源写的几行。只放行 H、A 两只 */
function desk({ quotes = { [H]: { price: 400 }, [A]: { price: 20 } }, updatedAt = '2027-01-04T01:55:00Z', held = [H], allowed = true } = {}) {
  let time = T(TEN); const at = { rows: '', file: 'same', next: null, asked: 0, files: 0, shown: 0 };
  const win = { addEventListener() {}, setTimeout: (run, ms) => setTimeout(run, Math.min(ms, 40)), clearTimeout, setInterval: () => 1, clearInterval() {}, document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} } };
  const feeds = { got: { market: file(updatedAt, quotes), reports: {}, fundamentals: {} }, loadOne: async (key) => { if (key !== 'market') return at.others || 'same'; at.files += 1; if (!at.early) await null; if (at.next) { feeds.got.market = at.next; at.next = null; return 'updated'; } return at.file; } };
  const live = createLiveQuotes({ feeds, allowed, win, now: () => time, onChange: () => { at.shown += 1; }, fetch: async () => { at.asked += 1; if (at.rows === null) throw new Error('down'); return { ok: true, arrayBuffer: async () => new TextEncoder().encode(at.rows).buffer }; } });
  const reload = createReload({ feeds, quotes: live, held: () => held, now: () => time, win });
  return Object.assign(at, { live, feeds, reload, jump: (text) => { time = T(text); }, text: (answer) => reloadText(answer, { nameOf: (symbol) => ({ [H]: '腾讯', [A]: '长电' })[symbol], today: '2027-01-04' }) });
}
const hour = (text) => { const date = new Date(text); return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':'); };
const hkAt = (price, clock, more) => line(H, price, 400, `2027/01/04 ${clock}`, more); const cnAt = (price, clock, more) => line(A, price, 20, `20270104${clock.replaceAll(':', '')}`, more);

test('K2b-01 直取失败：价格不动，说没有取到和沿用哪一刻的，不说已经是最近一次', async () => {
  const at = desk(); at.rows = hkAt(410, '10:00:50'); await at.live.refresh(); at.jump(LATER); at.rows = null; const shown = at.shown;
  const answer = await at.reload(); assert.deepEqual(answer, { status: 'failed', left: [{ symbol: H, at: T(TEN) }], moved: false }); assert.equal(at.text(answer), `这次没有取到，沿用 ${hour(TEN)} 取到的报价`); assert.equal(at.live.market().quotes[H].price, 410);
  assert.equal(at.shown, shown + 1, '换一次说法'); await at.live.refresh(); await at.live.refresh(); assert.equal(at.shown, shown + 1, '后面接着失败，不再打扰');
  at.jump('2027-01-04T03:12:00Z'); at.rows = hkAt(420, '11:11:00'); assert.deepEqual(await at.reload(), { status: 'updated', left: [], moved: true }); assert.ok(!at.live.waiting().some((item) => item.symbol === H), '恢复以后旧的说法收走');
});
test('K2b-02 只有没持有的那只来了新价：不算我的持仓更新', async () => {
  const at = desk(); at.rows = `${hkAt(410, '10:00:50')}\n${cnAt(20, '10:00:50')}`; await at.live.refresh(); at.jump(LATER); at.rows = cnAt(21, '10:36:50');
  const answer = await at.reload(); assert.deepEqual([answer.status, answer.left], ['failed', [{ symbol: H, at: T(TEN) }]]); assert.deepEqual([checkedAt(at.live.market(), H), checkedAt(at.live.market(), A)], [T(TEN), T(LATER)]);
});
test('两只里到了一只：写明哪一只沿用，时间不一样的不写成同一刻', async () => {
  const at = desk({ held: [H, A] }); at.rows = `${hkAt(410, '10:00:50')}\n${cnAt(20, '10:00:50')}`; await at.live.refresh(); at.jump(LATER); at.rows = cnAt(21, '10:36:50');
  const answer = await at.reload(); assert.deepEqual([answer.status, answer.moved, at.text(answer)], ['partial', true, `已更新，腾讯沿用 ${hour(TEN)} 取到的报价`]);
  at.jump('2027-01-04T02:38:00Z'); const again = await at.reload(); assert.equal(at.text(again), `腾讯这次没有取到，沿用 ${hour(TEN)} 取到的报价`, '另一只核对过，没有变');
  at.jump('2027-01-04T02:39:00Z'); at.rows = null; assert.equal(at.text(await at.reload()), '这次没有取到，沿用上次取到的报价');
});
test('同价、停牌、还没开市都算核对过；迟到的旧答复和对不上的停牌价不算', async () => {
  const cases = [['同一笔', hkAt(410, '10:00:50'), 'same'], ['又按原价成交', hkAt(410, '10:30:00'), 'same'], ['迟到的', hkAt(405, '09:57:00'), 'failed']];
  for (const [say, rows, status] of cases) { const at = desk(); at.rows = hkAt(410, '10:00:50'); await at.live.refresh(); at.jump(LATER); at.rows = rows; const answer = await at.reload(); assert.equal(answer.status, say === '又按原价成交' ? 'updated' : status, say); assert.equal(at.live.market().quotes[H].price, 410, say); }
  // 手上是上一个交易日的 410。停牌的写着同一个价，今天没有成交量；开市以前的写着昨收
  for (const [say, now, rows, status] of [['停牌', LATER, hkAt(410, '10:30:00', { volume: 0 }), 'updated'], ['停牌价对不上', LATER, hkAt(300, '10:30:00', { volume: 0 }), 'failed'], ['还没开市', '2027-01-04T01:20:00Z', hkAt(410, '09:10:00', { volume: 0 }), 'same'], ['还没开市，手上缺了一天', '2027-01-04T01:20:00Z', line(H, 415, 415, '2027/01/04 09:10:00', { volume: 0 }), 'failed']]) {
    const at = desk({ updatedAt: '2026-12-31T05:00:00Z' }); at.jump('2026-12-31T09:00:00Z'); at.rows = line(H, 410, 400, '2026/12/31 11:59:59'); await at.live.refresh(); at.jump(now); at.rows = rows; const answer = await at.reload(); assert.equal(answer.status, status, say);
  }
  // 停牌的昨收改成现价以后，再看一次就没有变化了
  const rest = desk({ updatedAt: '2026-12-31T05:00:00Z' }); rest.jump('2026-12-31T09:00:00Z'); rest.rows = line(H, 410, 410, '2026/12/31 11:59:59'); await rest.live.refresh(); rest.jump(LATER); rest.rows = hkAt(410, '10:30:00', { volume: 0 }); assert.equal((await rest.reload()).status, 'same');
});
test('直取失败，行情文件里有更晚的：算更新，先到后到都一样，旧说法收走', async () => {
  const next = file('2027-01-04T02:30:00Z', { [H]: { price: 415, tradedOn: '2027-01-04', priceUpdatedAt: '2027-01-04T02:30:00Z' }, [A]: { price: 20 } });
  const at = desk(); at.rows = hkAt(410, '10:00:50'); await at.live.refresh(); at.jump(LATER); at.rows = null; at.next = next; const answer = await at.reload(); assert.deepEqual([answer.status, at.live.market().quotes[H].price, at.live.waiting().some((item) => item.symbol === H)], ['updated', 415, false]);
  const early = desk(); early.early = true; early.rows = hkAt(410, '10:00:50'); await early.live.refresh(); early.jump(LATER); early.rows = null; early.next = next; assert.equal((await early.reload()).status, 'updated', '文件先到');
  const late = desk(); late.rows = hkAt(410, '10:00:50'); await late.live.refresh(); late.jump(LATER); late.rows = null; await late.live.refresh(); assert.equal(late.live.waiting().length, 2); late.feeds.got.market = next; assert.ok(!late.live.waiting().some((item) => item.symbol === H));
  // 同一个价，文件后来又看到：核对的时间往后，价格和成交日不变
  const same = desk(); same.rows = hkAt(410, '10:00:50'); await same.live.refresh(); same.feeds.got.market = file('2027-01-04T02:30:00Z', { [H]: { price: 410, tradedOn: '2027-01-04', priceUpdatedAt: '2027-01-04T02:30:00Z' } }); const own = same.live.market().quotes[H]; assert.deepEqual([own.price, own.tradedOn, own.priceUpdatedAt, own.pricedAt], [410, '2027-01-04', '2027-01-04T02:30:00Z', '2027-01-04T02:00:50.000Z']);
});
test('没有放行直取：看行情文件，文件新了但持有的没跟上，也不说已更新', () => {
  const was = file('2027-01-04T01:00:00Z', { [H]: { price: 400, priceUpdatedAt: '2027-01-04T01:00:00Z' }, [A]: { price: 20, priceUpdatedAt: '2027-01-04T01:00:00Z' } }); const now = file('2027-01-04T02:00:00Z', { [H]: { price: 400, priceUpdatedAt: '2027-01-04T01:00:00Z' }, [A]: { price: 21, priceUpdatedAt: '2027-01-04T02:00:00Z' } });
  const say = (held, before, after, answer) => outcomeOf({ held, before, after, waiting: null, file: answer }).status;
  assert.deepEqual([say([H], was, now, 'updated'), say([A], was, now, 'updated'), say([H, A], was, now, 'updated'), say([H], was, was, 'same'), say([H], was, was, 'failed'), say([H], was, was, 'late'), say(['X'], was, was, 'same'), say([], was, now, 'updated'), say([], null, null, 'failed')], ['failed', 'updated', 'partial', 'same', 'failed', 'failed', 'failed', 'updated', 'failed']);
  assert.equal(say([H], now, { ...now, rates: { ...now.rates, HKD: 0.91 }, updatedAt: '2027-01-04T03:00:00Z' }, 'same'), 'updated', '汇率变了，净资产也变');
});
test('连着更新只取一次；报价到了，公开资料没到的分开说；第一次就取不到的照旧说', async () => {
  const at = desk(); at.rows = hkAt(410, '10:00:50'); assert.equal((await at.reload()).status, 'updated'); assert.equal((await at.reload()).status, 'same'); assert.deepEqual([at.asked, at.files], [1, 1]);
  const first = desk(); first.rows = hkAt(410, '10:00:50'); const auto = first.live.refresh(); const tapped = first.reload(); await Promise.all([auto, tapped]); assert.equal(first.asked, 1, '和自动更新碰在一起');
  at.jump(LATER); at.rows = hkAt(410, '10:00:50'); at.others = 'failed'; assert.equal(at.text(await at.reload()), '报价已是最近一次，公开资料没有取全');
  for (const answer of ['failed', undefined, { status: 'failed', left: [{ symbol: H, at: 0 }] }]) assert.equal(at.text(answer), '没有取到，联网后会自动再试');
});
test('分几批问的，有一批没回来，到了的照收，没到的写明沿用', async () => {
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`${String(index + 1).padStart(5, '0')}.HK`, { price: 1 }])); const at = desk({ quotes: many, held: ['00001.HK', '00070.HK'] });
  const row = (symbol) => line(symbol, 2, 1, '2027/01/04 10:00:30', { code: symbol.slice(0, 5) }); let turn = 0;
  const live = createLiveQuotes({ feeds: at.feeds, allowed: true, onChange() {}, now: () => T(TEN), win: { setTimeout, clearTimeout, document: {}, addEventListener() {} }, fetch: async () => { turn += 1; if (turn === 2) throw new Error('down'); return { ok: true, arrayBuffer: async () => new TextEncoder().encode(Object.keys(many).slice(0, 60).map(row).join('\n')).buffer }; } });
  assert.equal(await live.refresh(), 'updated'); assert.deepEqual([live.market().quotes['00001.HK'].price, live.waiting().length, live.waiting()[0].symbol], [2, 10, '00061.HK']);
});
test('数据详情的更新时间只跟持有的走，没取到的逐只写，市场的钟另外写', () => {
  const stamp = '2024-01-01T05:00:00Z'; const hold = (symbol, localId) => ({ symbol, quantity: 100, localId, bucket: 'core', accountType: 'default', taxRateOverride: '0', createdAt: stamp, updatedAt: stamp });
  const open = (market, ...symbols) => openLedger(JSON.stringify({ type: 'portfolio-snapshot', version: 5, nextId: 9, holdings: symbols.map(hold), showAmounts: true, rates: { USD: 7.1, HKD: 0.9, CNY: 1 }, activePage: 'home', liabilityCny: 0, currentCashCny: 0, currentCashAsOfDate: '2024-01-01', positionOpeningDate: '2024-01-01', dailySnapshots: [], dividendLedger: [], trades: [], cashFlows: [], yearlyHoldings: [], yearlyArchives: [], yearlyManual: [], ipoRounds: [] }), { market, today: new Date(LATER), supported: LEDGER_VERSION }).view;
  const filed = file('2027-01-04T01:55:00Z', { [A]: { price: 20 }, '601006.SH': { price: 7 } }); const ask = (at, ...rows) => parseQuotes(rows.join('\n'), [A, '601006.SH'], T(at));
  let book = take(emptyBook(), ask(TEN, cnAt(20, '10:00:50'), line('601006.SH', 7, 7, '20270104100050', { code: '601006' })), filed); book = take(book, ask(LATER, line('601006.SH', 8, 7, '20270104103650', { code: '601006' })), filed); const market = withLive(filed, book);
  const waiting = [{ symbol: A, at: T(TEN) }]; const show = (view) => { const context = { view, f: createFormat(false), ui: {}, range: 1, params: {}, nameOf: (symbol) => (symbol === A ? '长电' : symbol), feeds: () => ({ waiting }) }; return [dataState(context), String(data(context)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')]; };
  const [alone, body] = show(open(market, A)); assert.deepEqual([alone.title, alone.text, alone.ok], ['这次没有取到新报价', `沿用 ${hour(TEN)} 取到的报价，稍后自动再试。`, true]); assert.ok(body.includes(`${hour(TEN)} 更新`) && body.includes(`市场最近报价 A 股 ${hour(LATER).replace(/\d$/, '6')}`) && !body.includes(`${hour(LATER)} 更新`), body.slice(0, 400));
  const [both, more] = show(open(market, A, '601006.SH')); assert.equal(both.title, '长电这次没有取到新报价'); assert.ok(more.includes(`${hour(LATER)} 更新`) && more.includes(`长电 ${hour(TEN)} 取到的报价 沿用`), more.slice(0, 500));
  // 没持有的那只没取到，不关我的事
  assert.equal(dataState({ view: open(market, '601006.SH'), nameOf: String, feeds: () => ({ waiting }) }).title, '公开资料没有取全');
});
