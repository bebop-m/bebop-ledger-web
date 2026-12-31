/* H3 整改：公告更正、撤回、延期以后，断网或拿到旧行情也不倒回去；晚到的旧报价不盖掉新的估值。全部用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { settlePortfolio } = await import('../../scripts/settle_private_portfolio.mjs');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { waitingOf } = await import('../../src/selectors/dividends.js');
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { createLedger } = await import('../../src/commands/ledger.js');
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { mergeBooks } = await import('../../src/commands/merge.js');
const { payoutKey } = await import('../../src/commands/basis.js');

const copy = (value) => JSON.parse(JSON.stringify(value));
const normal = SAMPLES.find((item) => item.id === 'normal'); const raw = JSON.parse(sampleRaw(normal));
const BOOK = upgradeSnapshot(raw.state || raw);
const SYMBOL = '600900.SH'; const TODAY = '2026-08-22'; const LATER = '2026-08-28';
const OLD = '600900.SH|2026-07-30|0.128|CNY';
const at = (day) => `${day}T07:00:00Z`; const noon = (day) => new Date(`${day}T12:00:00`);
/* 某一天的行情，这家公司 7 月 15 日以后列着哪几次派息 */
function feed(day, ...notices) {
  const market = copy(normal.market); market.updatedAt = at(day); const quote = market.quotes[SYMBOL]; quote.dividendUpdatedAt = at(day);
  quote.dividends = [...quote.dividends.filter((item) => item.exDate < '2026-07-15'), ...notices.map(([exDate, amountPerShare, payDate, more = {}]) => ({ symbol: SYMBOL, exDate, amountPerShare, payDate, currency: 'CNY', source: 'eastmoney', ...more }))]; return market;
}
const FIRST = ['2026-07-30', 0.128, '2026-08-17'];
const original = feed('2026-08-01', FIRST); const empty = feed('2026-07-15');
const settle = (book, market, day = TODAY) => { const { portfolio } = settlePortfolio(copy(book), market, day); const again = settlePortfolio(portfolio, market, day); assert.equal(again.changed, false, '重复结算没有变化'); return copy(portfolio); };
const see = (book, market = null, day = TODAY) => openLedger(JSON.stringify(book), { supported: LEDGER_VERSION, market, today: noon(day) }).view;
const due = (book, market = null, day = TODAY) => waitingOf(see(book, market, day)).filter((item) => item.symbol === SYMBOL && item.exDate > '2026-07-15').map((item) => item.sourceId).sort();
const rowOf = (book, key) => book.dividendLedger.find((item) => payoutKey(item) === key);
const everywhere = (book, want, note = '', day = TODAY) => [['断网', null], ['旧行情', original], ['更旧的行情', empty]].forEach(([name, market]) => assert.deepEqual(due(book, market, day), want, `${note} ${name}`));

let step = 0;
async function device(book, market = null, day = TODAY) {
  const env = () => ({ market, today: noon(day), now: noon(day).getTime() });
  const store = createLedgerStore({ backend: createMemoryBackend(), readLegacy: () => null }); assert.equal((await store.replace(copy(book), { expected: (await store.read()).head })).ok, true);
  const ledger = createLedger({ store, env, pause: async () => {} }); assert.equal((await ledger.open()).status, 'ok');
  const done = async (work) => { const answer = await work; assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  return { ledger, env, run: (intent) => done(ledger.submit(intent, { op: `n${step += 1}` })), remove: (key) => done(ledger.remove('dividendLedger', key)), get book() { return copy(ledger.snapshot); } };
}
const receive = (id, values = {}) => ({ kind: 'receipt', id, values });
const paid = async (book, id, market = null) => { const it = await device(book, market); await it.run(receive(id)); return it.book; };
const gained = (book, from = BOOK) => Number((book.currentCashCny - from.currentCashCny).toFixed(2));

const CORRECTIONS = [['连除权日一起改', '2026-07-29'], ['只改金额', '2026-07-30']].map(([name, exDate]) => ({ name, key: `${SYMBOL}|${exDate}|0.127|CNY`, market: feed('2026-08-21', [exDate, 0.127, '2026-08-17']) }));

test('H3-01 公告更正：断网、旧行情、旧行情再结算都只有新的一笔，原文留着；收一次就没有了', async () => {
  for (const { name, key, market } of CORRECTIONS) {
    const book = settle(BOOK, market); assert.ok(rowOf(book, OLD).gone && rowOf(book, key), name);
    for (const now of [book, settle(book, original), settle(settle(book, empty), original), settle(book, null)]) {
      assert.deepEqual(due(now, market), [key]); everywhere(now, [key], name);
      const done = await paid(now, key); assert.equal(gained(done), 317.5); everywhere(done, [], `${name} 收过以后`); assert.deepEqual(due(done, market), []); everywhere(settle(done, original), [], name);
    }
  }
});

test('H3-01 更正以后再删除、撤销、改回待收，断网时都只算一次', async () => {
  for (const { name, key } of CORRECTIONS) {
    const book = settle(BOOK, CORRECTIONS.find((item) => item.key === key).market); const it = await device(book);
    await it.run(receive(key)); await it.run({ kind: 'undo', id: it.ledger.snapshot.revisions.at(-1).id }); everywhere(it.book, [key], `${name} 撤销`); assert.equal(gained(it.book), 0);
    await it.run(receive(key)); await it.run(receive(key, { received: false })); everywhere(it.book, [key], `${name} 改回待收`); assert.equal(gained(it.book), 0);
    await it.remove(key); everywhere(it.book, [], `${name} 删除`); everywhere(settle(it.book, original), [], `${name} 删除后结算`);
    await it.run({ kind: 'undo', id: it.ledger.snapshot.revisions.at(-1).id }); everywhere(it.book, [key], `${name} 撤销删除`);
  }
});

test('H3-01 旧设备重新联网：先收了、删了旧说法的，合并以后不再列出新说法', async () => {
  for (const { name, key, market } of CORRECTIONS) {
    const cloud = settle(BOOK, market);
    // 云端那份从来没有过旧说法的，也要认得出
    const bare = { ...copy(cloud), dividendLedger: cloud.dividendLedger.filter((item) => payoutKey(item) !== OLD).map(({ sameAs, ...item }) => item) };
    const start = { ...copy(BOOK), dividendLedger: BOOK.dividendLedger.filter((item) => payoutKey(item) !== OLD) };
    for (const [base, mine, theirs] of [[BOOK, BOOK, cloud], [null, BOOK, cloud], [start, BOOK, bare]]) {
      const own = await device(mine, original); await own.run(receive(OLD));
      for (const market_ of [null, original, market]) {
        const { snapshot, ...rest } = mergeBooks(base, own.book, copy(theirs), { ...own.env(), market: market_ }); assert.ok(snapshot, `${name} ${JSON.stringify(rest)}`);
        assert.equal(gained(snapshot), 320); everywhere(snapshot, [], `${name} 收了旧的`); assert.deepEqual(due(snapshot, market), []); everywhere(settle(snapshot, market), [], name);
      }
      const other = await device(mine, original); await other.remove(OLD);
      const { snapshot, ...rest } = mergeBooks(base, other.book, copy(theirs), other.env()); assert.ok(snapshot, JSON.stringify(rest)); everywhere(snapshot, [], `${name} 删了旧的`); assert.equal(gained(snapshot), 0);
    }
    // 两边都还没收
    const { snapshot } = mergeBooks(start, copy(BOOK), copy(bare), { today: noon(TODAY) }); assert.deepEqual(due(snapshot), [key], name);
  }
});

test('H3-01 两台设备各收了一种写法：选一条留下，现金只加一次', async () => {
  for (const { name, key, market } of CORRECTIONS) {
    const cloud = settle(BOOK, market); const mine = await paid(BOOK, OLD, original); const theirs = await paid(cloud, key, market); const env = { today: noon(TODAY) };
    for (const base of [BOOK, null]) {
      const { conflicts } = mergeBooks(base, mine, theirs, env); assert.deepEqual(conflicts.map(({ kind, family }) => [kind, family]), [['record', 'dividendLedger']], name);
      for (const [side, cash] of [['mine', 320], ['theirs', 317.5]]) {
        const { snapshot, ...rest } = mergeBooks(base, mine, theirs, { ...env, choices: { [conflicts[0].key]: side } }); assert.ok(snapshot, JSON.stringify(rest));
        assert.equal(gained(snapshot), cash, `${name} ${side}`); assert.equal(snapshot.dividendLedger.filter((item) => item.confirmed && item.symbol === SYMBOL && item.exDate > '2026-07-15').length, 1); everywhere(snapshot, [], name); assert.deepEqual(due(snapshot, market), []); assert.ok(snapshot.dividendLedger.find((item) => payoutKey(item) === (side === 'mine' ? OLD : key)).sameAs.includes(side === 'mine' ? key : OLD));
      }
    }
  }
});

test('真的有两次派息：各收各的，断网也不会并成一笔；先当成更正、后来又同时列出来的也一样', async () => {
  const second = ['2026-07-29', 0.127, '2026-08-17']; const other = `${SYMBOL}|2026-07-29|0.127|CNY`; const both = feed('2026-08-21', FIRST, second); const all = [other, OLD].sort();
  for (const book of [settle(BOOK, both), settle(settle(BOOK, feed('2026-08-19', second)), both)]) {
    everywhere(book, all, '都没收'); assert.deepEqual(due(book, both), all);
    for (const [one, rest] of [[OLD, other], [other, OLD]]) { const done = await paid(book, one); everywhere(done, [rest], `收了 ${one}`); assert.deepEqual(due(done, both), [rest]); const last = await paid(done, rest); assert.equal(gained(last), 637.5); everywhere(last, []); }
    const [left, right] = [await paid(book, OLD), await paid(book, other)]; const { snapshot } = mergeBooks(book, left, right, { today: noon(TODAY) }); assert.equal(gained(snapshot, book), 637.5, '两台设备各收一次');
  }
});

test('H3-02 撤回：断网和旧行情都不再列出；后来又公告的按现在的持股重新列出；手动改过的、确认过的不动', async () => {
  const gone = settle(BOOK, feed('2026-08-21')); everywhere(gone, []); everywhere(settle(gone, original), []); assert.ok(rowOf(gone, OLD), '原文还在');
  assert.deepEqual(due(gone, feed('2026-08-22', FIRST)), [OLD]);
  const back = settle(gone, feed('2026-08-22', FIRST)); everywhere(back, [OLD]); assert.deepEqual([rowOf(back, OLD).gone, rowOf(back, OLD).id], [false, rowOf(BOOK, OLD).id]);
  const thin = copy(gone); rowOf(thin, OLD).shares = 9; assert.deepEqual([rowOf(settle(thin, feed('2026-08-22', FIRST)), OLD).shares, due(gone, original).length], [2500, 0], '重新公告的重新算股数');
  const own = await device(BOOK, original); await own.run(receive(OLD, { date: '2026-08-25' })); const kept = settle(own.book, feed('2026-08-21')); assert.deepEqual(rowOf(kept, OLD), rowOf(own.book, OLD)); assert.deepEqual(due(kept, null, LATER), [OLD]);
  const done = await paid(BOOK, OLD, original); assert.deepEqual(rowOf(settle(done, feed('2026-08-21')), OLD), rowOf(done, OLD));
  // 没有写时间的行情，不能拿来撤回
  const plain = feed('2026-08-21'); delete plain.updatedAt; Object.values(plain.quotes).forEach((quote) => delete quote.dividendUpdatedAt); everywhere(settle(BOOK, plain), [OLD]);
});

test('H3-02 延期：旧行情不能把派付日改回去；更新的公告再改、用户自己改期仍生效', async () => {
  const moved = settle(BOOK, feed('2026-08-21', ['2026-07-30', 0.128, '2026-08-26'])); everywhere(moved, []); assert.deepEqual(due(moved, null, LATER), [OLD]);
  const again = settle(settle(moved, original), empty); everywhere(again, []); assert.equal(rowOf(again, OLD).payDate, '2026-08-26'); assert.equal(rowOf(again, OLD).noticedAt, new Date(at('2026-08-21')).toISOString());
  // 日子没变也记下是哪天看到的，中间那次行情晚到也不改回去
  const steady = settle(settle(settle(BOOK, feed('2026-08-10', ['2026-07-30', 0.128, '2026-08-26'])), feed('2026-08-21', ['2026-07-30', 0.128, '2026-08-26'])), feed('2026-08-15', FIRST)); assert.equal(rowOf(steady, OLD).payDate, '2026-08-26');
  const newer = settle(moved, feed('2026-08-22', ['2026-07-30', 0.128, '2026-08-20'])); everywhere(newer, [OLD]); assert.equal(rowOf(newer, OLD).payDate, '2026-08-20');
  const it = await device(moved); await it.run(receive(OLD, { date: '2026-08-27' })); for (const book of [it.book, settle(it.book, original), settle(it.book, feed('2026-08-22', FIRST))]) assert.equal(rowOf(book, OLD).payDate, '2026-08-27');
});

test('更正又改回来、连着改两次：始终只有最近说的那一笔', async () => {
  const [{ key, market }] = CORRECTIONS; const flipped = settle(settle(BOOK, market), feed('2026-08-22', FIRST)); everywhere(flipped, [OLD]); assert.deepEqual(due(flipped, market), [OLD]); everywhere(settle(flipped, market), [OLD]);
  const third = `${SYMBOL}|2026-07-28|0.126|CNY`; const twice = settle(settle(BOOK, market), feed('2026-08-22', ['2026-07-28', 0.126, '2026-08-17'])); everywhere(twice, [third]); assert.deepEqual(due(twice, market), [third]); assert.deepEqual([OLD, key].map((one) => rowOf(twice, one).gone), [true, true]);
  const withdrawn = settle(twice, feed('2026-08-23'), '2026-08-23'); everywhere(withdrawn, [], '最后撤回', '2026-08-23');
});

test('结算只添了依据，打开着的到账表单和撤销照常可用', async () => {
  const { payoutSeen } = await import('../../src/commands/receipt.js'); const one = settle(BOOK, original); const seen = payoutSeen(one, OLD); const two = settle(one, feed('2026-08-21', FIRST)); assert.notEqual(rowOf(two, OLD).noticedAt, rowOf(one, OLD).noticedAt); assert.equal(payoutSeen(two, OLD), seen);
  const it = await device(one, original); await it.run(receive(OLD)); await it.run(receive(OLD, { received: false })); const later = settle(it.book, feed('2026-08-21', FIRST)); const back = await device(later); await back.run({ kind: 'undo', id: later.revisions.at(-1).id }); assert.equal(rowOf(back.book, OLD).confirmed, true);
});

test('这台设备补记了买入，云端同时更新了派付日：股数和派付日都在', async () => {
  const start = settle(BOOK, original); const it = await device(start); await it.run({ kind: 'trade', values: { symbol: SYMBOL, side: 'buy', date: '2026-07-20', shares: '100', price: '28', feeCny: '0', currency: 'CNY' } });
  const cloud = settle(start, feed('2026-08-21', ['2026-07-30', 0.128, '2026-08-26']));
  for (const [mine, theirs] of [[it.book, cloud], [cloud, it.book]]) { const { snapshot, ...rest } = mergeBooks(start, mine, theirs, { today: noon(TODAY) }); assert.ok(snapshot, JSON.stringify(rest)); assert.deepEqual([rowOf(snapshot, OLD).shares, rowOf(snapshot, OLD).payDate], [2600, '2026-08-26']); }
});

test('认得出是同一次的依据会留下来；说不清的不乱并', async () => {
  const [{ key, market }] = CORRECTIONS; const env = { today: noon(TODAY) }; const cloud = settle(BOOK, market); const paidOld = rowOf(await paid(BOOK, OLD, original), OLD);
  // 收过旧说法，账上又有一条没有关联的新说法：在线结算时认出来，断网以后也记得
  const loose = { ...copy(cloud), dividendLedger: [...cloud.dividendLedger.filter((item) => payoutKey(item) !== OLD).map(({ sameAs, ...item }) => item), paidOld] }; everywhere(settle(loose, market), [], '结算以后');
  // 用户改过期的旧说法优先
  const own = await device(BOOK, original); await own.run(receive(OLD, { date: '2026-08-25' })); assert.deepEqual(due(mergeBooks(BOOK, own.book, cloud, env).snapshot, null, LATER), [OLD]);
  // 先收了一次，后来行情同时列着两次：另一次仍可收
  const second = ['2026-07-29', 0.127, '2026-08-17']; const first = await paid(cloud, key, market); const twice = settle(first, feed('2026-08-22', FIRST, second)); assert.deepEqual(due(twice, original), [OLD]); everywhere(twice, [OLD], '另一次');
  // 整改以前就存着的两条、都收过的两条，合并时不去动，也不问
  const plain = (book) => ({ ...copy(book), dividendLedger: book.dividendLedger.map(({ apart, sameAs, gone, noticedAt, ...item }) => item) }); const old = plain(settle(BOOK, feed('2026-08-21', FIRST, second)));
  for (const base of [old, null]) assert.deepEqual(due(mergeBooks(base, copy(old), { ...copy(old), liabilityCny: old.liabilityCny }, env).snapshot), [key, OLD].sort());
  const done = plain(await paid(await paid(settle(BOOK, feed('2026-08-21', FIRST, second)), OLD), key)); rowOf(done, key).sameAs = [OLD]; const { snapshot, conflicts } = mergeBooks(null, done, { ...copy(done), future: 1 }, env); assert.equal(conflicts, undefined); assert.equal(gained(snapshot), 637.5);
});

/* ── H3-03 报价 ── */
const HK = '00941.HK'; const MIXED = SAMPLES.find((item) => item.id === 'saved-only'); const HELD = (() => { const own = JSON.parse(sampleRaw(MIXED)); return upgradeSnapshot(own.state || own); })();
function priced(day, prices = {}, { on = {}, rates = null, stamp = at(day), hk = false } = {}) { const market = feed(day, FIRST); market.updatedAt = stamp; if (hk) market.quotes[HK] = { ...copy(market.quotes[SYMBOL]), symbol: HK, name: '港股', market: 'HK', currency: 'HKD', dividends: [] }; Object.entries(prices).forEach(([symbol, price]) => Object.assign(market.quotes[symbol], { price, tradedOn: on[symbol] || day })); if (rates) { market.rates = { ...market.rates, ...rates }; market.ratesUpdatedAt = stamp; } return market; }
const pricedHk = (day, prices, more) => priced(day, prices, { ...more, hk: true });
const dayOf = (book, day = TODAY) => { const { rates, netCny, totalMarketValueCny } = book.dailySnapshots.find((item) => item.date === day); return { rates, netCny, totalMarketValueCny }; };
const yearOf = (book, year = 2026) => book.yearlyHoldings.find((item) => item.year === year);
const priceIn = (book, symbol, year = 2026) => yearOf(book, year).holdings.find((item) => item.symbol === symbol).price;

test('H3-03 旧报价不盖掉新的，新报价照常更新；同一天里再取一次、周末都不锁死', () => {
  const [early, late] = [priced('2026-08-20', { [SYMBOL]: 41 }), priced('2026-08-21', { [SYMBOL]: 51 })]; const good = settle(BOOK, late); const back = settlePortfolio(copy(good), early, TODAY); assert.equal(back.changed, false, '旧的什么都不改');
  assert.deepEqual(dayOf(settle(settle(BOOK, early), late)), dayOf(good)); assert.equal(dayOf(good).netCny - dayOf(settle(BOOK, early)).netCny, 20000);
  const noonPrice = priced('2026-08-21', { [SYMBOL]: 52 }, { stamp: '2026-08-21T09:00:00Z' }); assert.equal(priceIn(settle(good, noonPrice), SYMBOL), 52, '同一个成交日，后取的算'); assert.equal(priceIn(settle(settle(good, noonPrice), late), SYMBOL), 52);
  const sunday = priced('2026-08-23', { [SYMBOL]: 51.5 }, { on: { [SYMBOL]: '2026-08-21' } }); assert.equal(priceIn(settle(good, sunday, '2026-08-23'), SYMBOL), 51.5); assert.equal(priceIn(settle(settle(good, sunday, '2026-08-23'), early, '2026-08-23'), SYMBOL), 51.5);
});

test('H3-03 两个市场各比各的，汇率也各看各的时间；第二天、跨年都不倒退', () => {
  const one = pricedHk('2026-08-21', { [SYMBOL]: 51, [HK]: 100 }, { on: { [HK]: '2026-08-19' }, rates: { HKD: 0.95, USD: 7.2 } });
  // 后取到的一份，A 股的成交日更旧，港股更新
  const two = pricedHk('2026-08-22', { [SYMBOL]: 41, [HK]: 110 }, { on: { [SYMBOL]: '2026-08-20', [HK]: '2026-08-21' }, rates: { HKD: 0.96, USD: 7.3 } });
  const book = settle(settle(HELD, one), two); assert.deepEqual([priceIn(book, SYMBOL), priceIn(book, HK)], [51, 110]); assert.deepEqual(dayOf(book).rates, { CNY: 1, USD: 7.3, HKD: 0.96 }); assert.deepEqual(dayOf(settle(settle(HELD, two), one)), dayOf(book), '先后顺序不影响结果');
  for (const day of ['2026-08-23', '2027-01-02']) { const next = settle(book, one, day); assert.deepEqual(dayOf(next, day), dayOf(book)); assert.deepEqual([priceIn(next, SYMBOL, Number(day.slice(0, 4))), priceIn(next, HK, Number(day.slice(0, 4)))], [51, 110]); }
});

test('H3-03 拿着旧行情的设备当天记账照常反映，价格仍用新的；没有时间的旧账照常更新；缺报价仍不写', async () => {
  const [early, late] = [priced('2026-08-20', { [SYMBOL]: 41 }), priced('2026-08-21', { [SYMBOL]: 51 })]; const good = settle(BOOK, late);
  for (const market of [early, null, late]) {
    const it = await device(market ? good : { ...good, quotes: early.quotes }, market); await it.run({ kind: 'cash', values: { date: TODAY, type: 'deposit', amountCny: '500', note: '' } }); assert.equal(dayOf(it.book).netCny, Number((dayOf(good).netCny + 500).toFixed(2)), market?.updatedAt || '断网');
    const { snapshot } = mergeBooks(good, it.book, settle(BOOK, early), { ...it.env() }); assert.equal(priceIn(snapshot, SYMBOL), 51); assert.equal(dayOf(snapshot).netCny, dayOf(it.book).netCny);
  }
  const strip = copy(good); yearOf(strip).quoted = undefined; yearOf(strip).rated = undefined; assert.equal(priceIn(settle(copy(strip), early), SYMBOL), 41);
  const blind = priced('2026-08-22', {}); blind.quotes[SYMBOL].price = null; const bare = { ...good, quotes: {} }; assert.equal(settle(bare, blind, '2026-08-23').dailySnapshots.some((item) => item.date === '2026-08-23'), false);
  // 记账不会顺手改掉页面上的行情
  assert.equal(see(good, early).holdings.find((item) => item.symbol === SYMBOL).price, 41);
});

/* ── H3-03b 缺行情时用两边留下的报价 ── */
const OTHER = '601006.SH';
const lacking = (market, ...symbols) => { const next = copy(market); symbols.forEach((symbol) => delete next.quotes[symbol]); return next; };
const cashIn = (amountCny) => ({ kind: 'cash', values: { date: TODAY, type: 'deposit', amountCny: String(amountCny), note: '' } });
const buy = (more = {}) => ({ kind: 'trade', values: { symbol: SYMBOL, side: 'buy', date: TODAY, shares: '100', price: '50', feeCny: '0', currency: 'CNY', ...more } });
const whole = (book) => ({ day: book.dailySnapshots.find((item) => item.date === TODAY), year: yearOf(book) });

test('H3-03b 合并时缺一只、缺几只、还没取到行情，都和行情齐全时一样；入金和买卖都算进当天', async () => {
  const [early, late] = [priced('2026-08-20', { [SYMBOL]: 41 }), priced('2026-08-21', { [SYMBOL]: 51 })];
  for (const [mineFeed, cloudFeed] of [[late, early], [early, late]]) for (const intents of [[cashIn(200)], [buy()], [buy({ side: 'sell' }), cashIn(200)]]) {
    const it = await device(BOOK, mineFeed); for (const intent of intents) await it.run(intent); const cloud = settle(BOOK, cloudFeed);
    const merge = (market) => { const { snapshot, ...rest } = mergeBooks(BOOK, it.book, cloud, { market, today: noon(TODAY) }); assert.ok(snapshot, JSON.stringify(rest)); return copy(snapshot); };
    const full = merge(late); assert.equal(priceIn(full, SYMBOL), 51); assert.equal(dayOf(full).netCny, whole(full).day.netCny);
    const shares = intents[0].kind === 'cash' ? 0 : intents[0].values.side === 'sell' ? -100 : 100; const before = settle(BOOK, late); const held = (book) => yearOf(book).holdings.find((item) => item.symbol === SYMBOL).shares;
    assert.equal(held(full) - held(before), shares); const added = intents.some((item) => item.kind === 'cash') ? 200 : 0; assert.equal(Number((dayOf(full).netCny - dayOf(before).netCny).toFixed(2)), added + shares * (51 - 50), '合计对得上手算');
    for (const market of [early, lacking(late, OTHER), lacking(late, SYMBOL), lacking(early, SYMBOL, OTHER), null]) {
      const next = merge(market); assert.deepEqual(whole(next).day, whole(full).day); assert.deepEqual(yearOf(next).holdings, yearOf(full).holdings, '名称、币种和市值也一样');
      assert.equal(yearOf(next).quoted[SYMBOL][0], '2026-08-21', '依据留着，以后旧行情不会盖掉'); assert.deepEqual(whole(settle(next, early)).day, whole(full).day);
      assert.equal(dayOf(settle(next, late, '2026-08-23')).netCny, dayOf(full).netCny, '第二天再看还是这个数');
    }
  }
});

test('H3-03b 港股断网合并：报价和汇率各用两边最近的', async () => {
  const NAKED = { ...HELD, quotes: {} }; // 账本里没有存过报价，断网时只能靠估值留下的
  const one = pricedHk('2026-08-21', { [SYMBOL]: 51, [HK]: 100 }, { on: { [HK]: '2026-08-19' }, rates: { HKD: 0.95, USD: 7.2 } });
  const two = pricedHk('2026-08-22', { [SYMBOL]: 41, [HK]: 110 }, { on: { [SYMBOL]: '2026-08-20', [HK]: '2026-08-21' }, rates: { HKD: 0.96, USD: 7.3 } });
  for (const [mineFeed, cloudFeed] of [[one, two], [two, one]]) {
    const it = await device(NAKED, mineFeed); await it.run(cashIn(200)); const cloud = settle(NAKED, cloudFeed);
    const [full, bare] = [two, null].map((market) => copy(mergeBooks(NAKED, it.book, cloud, { market, today: noon(TODAY) }).snapshot));
    assert.deepEqual([priceIn(bare, SYMBOL), priceIn(bare, HK)], [51, 110]); assert.deepEqual(dayOf(bare).rates, { CNY: 1, USD: 7.3, HKD: 0.96 }); assert.deepEqual(whole(bare).day, whole(full).day); assert.deepEqual(yearOf(bare).holdings, yearOf(full).holdings);
    // 只留下报价、不知道汇率的，不拿默认汇率折算
    const strip = (book) => { const next = copy(book); delete yearOf(next)?.rated; delete next.rates; return next; }; const [mine, theirs] = [strip(it.book), strip(cloud)];
    assert.deepEqual(whole(mergeBooks(strip(NAKED), mine, theirs, { market: null, today: noon(TODAY) }).snapshot).day, whole(theirs).day);
  }
});

test('H3-03b 只有一台设备：当天估过值以后断网、缺一只，记账和再结算照常反映；没有报价的不编', async () => {
  const late = priced('2026-08-21', { [SYMBOL]: 51 }); const good = settle(BOOK, late); const net = dayOf(good).netCny;
  for (const market of [null, lacking(late, OTHER)]) {
    const it = await device(good, market); await it.run(cashIn(200)); assert.equal(dayOf(it.book).netCny, Number((net + 200).toFixed(2))); assert.equal(settlePortfolio(it.book, lacking(late, OTHER), TODAY).changed, false);
    // 又买了一只从没有过报价的：当天快照停在买之前，不按零算
    await it.run(buy({ symbol: '600000.SH', price: '10' })); assert.equal(dayOf(it.book).netCny, Number((net + 200).toFixed(2)));
    // 第二天还没有行情，不拿昨天的价格充数
    const next = await device(good, market, '2026-08-23'); await next.run({ ...cashIn(200), values: { ...cashIn(200).values, date: '2026-08-23' } }); assert.equal(next.book.dailySnapshots.some((item) => item.date === '2026-08-23'), false); assert.equal(dayOf(next.book).netCny, net);
  }
});

test('H3-03b 当天只有一边估过值，另一边断网记了账：合并以后照样算进当天', async () => {
  const start = settle(BOOK, priced('2026-08-20', { [SYMBOL]: 41 }), '2026-08-20'); const late = priced('2026-08-21', { [SYMBOL]: 51 }); const cloud = settle(start, late); const it = await device(start, null); await it.run(cashIn(200));
  assert.equal(it.book.dailySnapshots.some((item) => item.date === TODAY), false);
  for (const [mine, theirs] of [[it.book, cloud], [cloud, it.book]]) { const next = copy(mergeBooks(start, mine, theirs, { market: null, today: noon(TODAY) }).snapshot); assert.equal(dayOf(next).netCny, Number((dayOf(cloud).netCny + 200).toFixed(2))); assert.equal(priceIn(next, SYMBOL), 51); }
});
