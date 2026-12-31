/* J2：年度分享里的持仓环形图。市值和答案都手写在这里，全部是合成的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSnapshot, previewOf } from './sync-kit.mjs';

const { mixOf, posterOf } = await import('../../src/selectors/year-review.js');
const { PAGES } = await import('../../src/pages/index.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { wordsOf } = await import('../../src/pages/share.js');
const { ringOf } = await import('../../src/ui/poster.js');
const { createFormat } = await import('../../src/ui/format.js');

const code = (index) => `69999${index}.SH`; const NAMES = Object.fromEntries('甲乙丙丁戊己庚'.split('').map((one, index) => [code(index), `合成${one}公司`]));
const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const shot = (date, values, more = {}) => ({ date, holdings: values.map((value, index) => ({ symbol: code(index), shares: 10, bucket: 'core', currency: 'CNY', price: value === null ? 0 : value / 10, marketValueCny: value ?? 0 })), totalMarketValueCny: values.reduce((sum, value) => sum + (value ?? 0), 0), cashCny: 55555, liabilityCny: 4444, cashModelActive: true, netCny: 51111 + values.reduce((sum, value) => sum + (value ?? 0), 0), rates: { CNY: 1 }, ...more });
function desk({ days = [], yearly = [], year = 2025, now = '2026-06-18' }) {
  const book = { ...blankSnapshot('lg_synthetic_ring'), currentCashCny: 55555, liabilityCny: 4444, dailySnapshots: [shot('2024-12-31', []), ...days], yearlyHoldings: yearly.map((item) => ({ source: 'auto', year: 2025, ...item })) };
  const view = previewOf(book, { today: new Date(`${now}T12:00:00`) }); const item = view.returns.years.find((one) => one.year === year); assert.ok(item, `没有 ${year} 年`);
  const see = (ui = {}, hidden = false) => { const context = { view, params: { year: String(year) }, ui, f: createFormat(hidden), nameOf: (symbol) => NAMES[symbol] || symbol }; const poster = posterOf(view, item, { reveal: ui.reveal === true, hidden, ratio: ui.ratio === true, names: ui.names === true, nameOf: context.nameOf }); return { poster, words: wordsOf(poster), page: String(PAGES.share(context)), proof: String(SHEETS.proof({ ...context, params: {}, from: { year: String(year) } }).body) }; };
  return { view, item, see };
}
const of = (...values) => desk({ days: [shot('2025-12-31', values)], yearly: [shot('2025-12-31', values)] });
const rows = ({ words }) => words.ring?.rows.map(({ label, share }) => `${label} ${share}`);

test('前五大加其余：40、25、15、8、6、4、2 打乱顺序记，其余是 6%；默认只写持仓一到五', () => {
  const seen = of(4, 8, 40, 2, 15, 6, 25).see({ ratio: true }); assert.deepEqual(rows(seen), ['持仓一 40.0%', '持仓二 25.0%', '持仓三 15.0%', '持仓四 8.0%', '持仓五 6.0%', '其余 6.0%']); assert.equal(seen.words.ring.date, '12 月 31 日');
  for (const text of [seen.page, seen.proof, JSON.stringify([seen.poster, seen.words])]) assert.doesNotMatch(text, /合成.公司|69999|SH/); assert.match(clean(seen.page), /股票持仓 12 月 31 日 持仓一 40\.0%/); assert.match(clean(seen.proof), /持仓比例 前五大与其余 公司名称 不显示/);
});
test('加起来正好 100.0%：三只一样多、七只一样多、单只、差得很远的', () => {
  assert.deepEqual(rows(of(1, 1, 1).see({ ratio: true })), ['持仓一 33.4%', '持仓二 33.3%', '持仓三 33.3%']); assert.deepEqual(rows(of(17).see({ ratio: true })), ['持仓一 100.0%']); assert.deepEqual(rows(of(3, 3, 3, 3, 3, 3, 3).see({ ratio: true })).at(-1), '其余 28.5%');
  assert.deepEqual(rows(of(1000000, 1).see({ ratio: true })), ['持仓一 100.0%', '持仓二 <0.1%'], '太小的写成小于 0.1%，不写 0');
  for (let turn = 1; turn < 200; turn += 1) { const values = Array.from({ length: 1 + turn % 9 }, (_, index) => 1 + (turn * 7919 * (index + 3)) % 9973).slice(0, 7); const { parts } = mixOf(of(...values).item); assert.equal(parts.reduce((sum, { tenths }) => sum + tenths, 0), 1000); const whole = values.reduce((sum, value) => sum + value, 0); [...values].sort((left, right) => right - left).slice(0, 5).forEach((value, index) => assert.ok(Math.abs(value / whole * 1000 - parts[index].tenths) < 1)); }
});
test('三个开关各管各的，都默认关：名称要先开比例；金额不影响比例；全部隐藏时整块都不给', () => {
  const book = of(40, 25, 15, 8, 6, 4, 2); const plain = book.see(); assert.equal(plain.words.ring, undefined); assert.match(clean(plain.proof), /公司与持仓 不包含/); assert.match(plain.page, /toggle:ratio/); assert.doesNotMatch(plain.page, /toggle:names/);
  assert.equal(book.see({ names: true }).words.ring, undefined, '只开名称什么都不给'); const named = book.see({ ratio: true, names: true }); assert.deepEqual(rows(named).slice(0, 2), ['合成甲公司 40.0%', '合成乙公司 25.0%']); assert.match(clean(named.proof), /公司名称 显示/); assert.doesNotMatch(JSON.stringify([named.page, named.words]), /69999|¥/);
  const money = book.see({ ratio: true, reveal: true }); assert.deepEqual(money.words.ring, book.see({ ratio: true }).words.ring); assert.ok(!JSON.stringify(money.words.ring).includes('¥'));
  const [masked, bare] = [book.see({ ratio: true, names: true, reveal: true }, true), book.see({}, true)]; assert.deepEqual([masked.poster, masked.words, masked.page, masked.proof], [bare.poster, bare.words, bare.page, bare.proof], '和一个都没开完全一样'); assert.doesNotMatch(masked.page, /持仓|ringShape|ringRows/);
  assert.deepEqual(of(1, 2).see({}, true).words, bare.words, '看不出换了持仓');
});
test('没有名字的公司不拿代码顶上；同一代码记成两行的合在一起', () => {
  const view = { returns: { years: [] } }; const item = { year: 2025, partial: {}, book: { date: '2025-12-31', items: [{ symbol: 'A.SH', valueCny: 30 }, { symbol: 'B.SH', valueCny: 45 }, { symbol: 'A.SH', valueCny: 25 }] } };
  const made = posterOf(view, item, { ratio: true, names: true, nameOf: (symbol) => (symbol === 'A.SH' ? 'A.SH' : '合成乙公司') }); assert.deepEqual(made.shares.rows.map(({ label, tenths }) => [label, tenths]), [['持仓一', 550], ['合成乙公司', 450]]);
});
test('不能画的说明原因，别的照样分享：清仓、没留下、缺价分开说', () => {
  const [gone, blank, missing] = [desk({ days: [shot('2025-12-30', [10]), shot('2025-12-31', [])] }), desk({ days: [shot('2025-03-01', [10])] }), of(40, 25, null)];
  for (const [book, why, words] of [[gone, 'emptied', '12 月 31 日没有持有股票'], [blank, 'blank', '这一年没有留下持仓'], [missing, 'price', '12 月 31 日有股票缺价格，算不准比例']]) { assert.equal(mixOf(book.item).why, why); const seen = book.see({ ratio: true, names: true }); assert.equal(seen.words.ring, undefined, why); assert.ok(clean(seen.page).includes(words), clean(seen.page)); assert.doesNotMatch(seen.page, /toggle:ratio|ringShape/); assert.match(seen.page, /sheet:proof/); assert.ok(!JSON.stringify(seen.words).includes('缺价')); }
});
test('只用那一年的持仓：年末清仓不往前找，次年的不算，后来调过仓用后来的，今年用现在的估值日', () => {
  const next = desk({ yearly: [{ ...shot('2026-01-02', [10]), year: 2025 }], days: [shot('2025-12-31', [])] }); assert.deepEqual([next.item.book, next.item.emptied], [null, '2025-12-31']);
  const stated = desk({ days: [shot('2025-12-30', [10])], yearly: [shot('2025-12-31', [])] }); assert.deepEqual([stated.item.book, stated.item.emptied], [null, '2025-12-31']);
  const unknown = desk({ days: [shot('2025-12-30', [10]), shot('2025-12-31', [], { holdings: undefined })], yearly: [shot('2025-12-30', [10])] }); assert.deepEqual([unknown.item.book.date, unknown.item.emptied], ['2025-12-30', ''], '没有持仓列表不等于清仓');
  const listless = desk({ days: [shot('2025-12-30', [10])], yearly: [shot('2025-12-31', [], { holdings: undefined })] }); assert.deepEqual([listless.item.book.date, listless.item.emptied], ['2025-12-30', '']);
  const moved = desk({ yearly: [shot('2025-12-29', [10, 20])], days: [shot('2025-12-31', [10])] }); assert.deepEqual([moved.item.book.date, moved.item.book.items.length], ['2025-12-31', 1]);
  const same = desk({ yearly: [shot('2025-12-29', [10, 20])], days: [shot('2025-12-31', [10, 20])] }); assert.equal(same.item.book.date, '2025-12-29', '股数没变，用有市值的那份');
  const now = desk({ yearly: [shot('2025-12-31', [10])], days: [shot('2026-06-17', [])], year: 2026 }); assert.equal(now.item.book, null); assert.equal(mixOf(now.item).why, 'emptied', '今年空仓，不拿去年的补');
});
test('环形：段的角度和比例一致，单只是整圈，缝不会把很小的一段吃掉', () => {
  assert.equal((ringOf([{ tenths: 1000 }])[0].match(/A/g) || []).length, 4); const paths = ringOf([{ tenths: 600 }, { tenths: 399 }, { tenths: 1 }]); assert.ok(paths.every((path) => path.startsWith('M') && !path.includes('NaN'))); assert.match(paths[0], / 0 1 1 /); assert.match(paths[1], / 0 0 1 /);
  const ends = (path) => { const [x, y] = path.slice(1).split('A')[0].split(' ').map(Number); return Math.atan2(x - 88, 88 - y); }; assert.ok(Math.abs(ends(paths[1]) - (0.6 * Math.PI * 2 - Math.PI * 2 + 1 / 88)) < 1e-3); assert.equal(ringOf([{ tenths: 1000 }, { tenths: 0 }])[1], '');
});
test('收益还没核准的，图上写明是估算：现金说不清、期初不全；对得上的、自己填的不写；全部隐藏时不透露', () => {
  const book = (cash, more = {}, extra = {}) => { const raw = { ...blankSnapshot('lg_synthetic_rough'), currentCashCny: cash, liabilityCny: 4444, dailySnapshots: [shot('2024-12-31', [], more), shot('2025-07-01', []), shot('2025-12-31', [], { cashCny: cash, netCny: cash - 4444 })], ...extra }; const view = previewOf(raw, { today: new Date('2026-06-18T12:00:00') }); const item = view.returns.years.find((one) => one.year === 2025); return { item, words: (hidden = false) => wordsOf(posterOf(view, item, { reveal: true, hidden })), page: () => String(PAGES.share({ view, params: { year: '2025' }, ui: {}, f: createFormat(false), nameOf: String })), proof: () => String(SHEETS.proof({ view, params: { year: '2025' }, from: { year: '2025' }, ui: {}, f: createFormat(false), nameOf: String }).body) }; };
  const loose = book(56555); assert.equal(loose.item.unsettled, true, '多出一千，没有哪一笔对应'); assert.deepEqual([loose.words().mainNote, loose.words().figures[0][0], loose.words().bars.at(-1).label], ['收益率 · 估算', '账面收益 · 估算', '2025 估']); assert.match(clean(loose.page()), /写明是估算/); assert.match(clean(loose.proof()), /显示收益率 (\d{4}–)?2025 年 · 含估算/); assert.ok(!JSON.stringify(loose.words(true)).includes('估'));
  const flow = { cashFlows: [{ id: 'cf_a', type: 'deposit', date: '2025-08-01', amountCny: 1000, note: '', cashTrackedCny: 1000, createdAt: '2025-08-01T02:00:00Z', updatedAt: '2025-08-01T02:00:00Z' }] }; const clear = book(56555, {}, flow); assert.equal(clear.item.unsettled, false, '有入金对应'); assert.equal(clear.words().mainNote, '收益率'); assert.doesNotMatch(clean(clear.page()), /估算/);
  assert.equal(book(55555, { holdings: undefined }).item.unsettled, true, '年初那份没有持仓列表'); const told = book(56555, {}, { yearlyManual: [{ year: 2025, capitalReturnCny: 800, capitalReturnRate: 0.02, updatedAt: '2026-01-02T02:00:00Z' }] }); assert.equal(told.item.unsettled, false, '自己填的以填的为准');
});
