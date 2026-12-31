/* G2：年度回填、更正、清空、删除、撤销，以及摘要、交易复盘和分享。答案手算，写在注释里。全部用合成账本。
   多跑几组随机：YEARLY_SEEDS=11-40 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
const { LEDGER_VERSION, upgradeSnapshot } = await import('../../src/storage/snapshot.js');
const { newProblems, lostFrom } = await import('../../src/storage/ledger-check.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { plan, seenOf } = await import('../../src/commands/plan.js');
const { shownYearly } = await import('../../src/commands/yearly.js');
const { sourceIn, yearToFill } = await import('../../src/selectors/yearly.js');
const { posterOf, yearTrades } = await import('../../src/selectors/year-review.js');
const { PAGES } = await import('../../src/pages/index.js');
const { SHEETS } = await import('../../src/pages/sheets.js');
const { wordsOf } = await import('../../src/pages/share.js');
const { barsOf } = await import('../../src/ui/poster.js');
const { createFormat } = await import('../../src/ui/format.js');

const FACTS = ['yearEndNetCny', 'netInflowCny', 'dividendCny', 'capitalReturnCny', 'capitalReturnRate', 'dividendYieldRate', 'basis'];
const near = (left, right, say = '', slack = 1e-9) => assert.ok(Math.abs(left - right) <= slack, `${say} ${left} ≠ ${right}`);
const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const has = (text, ...parts) => parts.forEach((part) => assert.ok(text.includes(part), `没有“${part}”：${text.slice(0, 600)}`));
const lacks = (text, ...parts) => parts.forEach((part) => assert.ok(!text.includes(part), `多了“${part}”：${text.slice(0, 600)}`));
/* 只算不存。每一步都过存储层的两道检查，并确认除了年度记录和修订，账本一个字都没变 */
function desk(change = (raw) => raw, id = 'normal') {
  const item = SAMPLES.find((one) => one.id === id); let snapshot = upgradeSnapshot(change(JSON.parse(sampleRaw(item)))); let turn = 0; let clock = Date.parse(`${item.today}T04:00:00`);
  const env = { market: item.market, prices: item.prices, today: new Date(`${item.today}T04:00:00`) };
  const rest = ({ yearlyManual, revisions, ...other }) => JSON.stringify(other); const first = rest(snapshot);
  const run = (intent, op = `t${turn += 1}`) => {
    const kept = JSON.stringify(snapshot); const answer = plan(snapshot, intent, { ...env, now: clock += 1000, op });
    assert.equal(JSON.stringify(snapshot), kept, '试算动了原账'); if (!answer.ok) return answer;
    assert.deepEqual([...newProblems(snapshot, answer.snapshot), ...lostFrom(snapshot, answer.snapshot, answer.intent)].map((one) => one.key), [], JSON.stringify(intent));
    assert.equal(rest(answer.snapshot), first, '快照、持仓、流水或归档变了');
    snapshot = JSON.parse(JSON.stringify(answer.snapshot)); return answer;
  };
  const ok = (intent, op) => { const answer = run(intent, op); assert.equal(answer.ok, true, `${JSON.stringify(intent)} → ${JSON.stringify(answer.problem)}`); return answer; };
  const view = () => openLedger(JSON.stringify(snapshot), { ...env, supported: LEDGER_VERSION }).view;
  const context = (more = {}) => { const now = view(); return { view: now, f: createFormat(false), ui: {}, params: {}, nameOf: (symbol) => symbol, compare: false, ledger: { snapshot, find: () => null, canUndo: () => true, undoOf: () => ({ back: true }) }, ...more }; };
  return {
    run, view, context, ok, fill: (year, values, more = {}) => ok({ kind: 'yearly', id: String(year), values, ...more }), remove: (year) => ok({ kind: 'remove', family: 'yearlyManual', id: String(year) }), undo: (id) => ok({ kind: 'undo', id: id || snapshot.revisions.at(-1).id }),
    year: (year) => view().returns.years.find((one) => one.year === year), row: (year) => snapshot.yearlyManual.find((one) => one.year === year), get now() { return snapshot; }, set now(next) { snapshot = next; },
    page: (name, more) => clean(PAGES[name](context(more))), raw: (name, more) => String(PAGES[name](context(more)))
  };
}
const facts = (snapshot) => snapshot.yearlyManual.map((item) => [item.year, ...FACTS.map((key) => item[key] ?? null)]).sort((left, right) => left[0] - right[0]);

/* ── 回填 ── */
test('补录 2023：收益 21 万 − 16 万 − 3.6 万 ＝ 1.4 万，收益率 8.75%，年化一起重算，不生成快照和流水', () => {
  const book = desk(); const before = book.view().returns.life;
  const { effect, revision } = book.fill(2023, { startNet: '160,000', inflow: '36000', dividend: '5800', basis: ' 券商年度结单 ' });
  const row = book.year(2023); assert.deepEqual([row.startNetCny, row.endNetCny, row.netInflowCny, row.gainCny, row.dividendCny, row.otherCny], [160000, 210000, 36000, 14000, 5800, 0]); near(row.rate, 0.0875);
  // 1.0875 × 原来的累计；年数是 2022-12-31 到 2026-08-18
  const { life } = book.view().returns; near(1 + life.rate, 1.0875 * (1 + before.rate)); near(life.annual, (1.0875 * (1 + before.rate)) ** (1 / life.years) - 1); assert.equal(life.gainCny, 86420.6); assert.equal(life.from, '2022-12-31');
  // 期初存成上一年的年末数
  assert.deepEqual([book.row(2022).yearEndNetCny, book.row(2022).netInflowCny, book.row(2022).basis], [160000, null, '券商年度结单']); assert.equal(book.row(2023).basis, '券商年度结单');
  // 试算的数就是存下以后的数
  assert.deepEqual([effect.yearly.gainCny, effect.yearly.rate[1], effect.yearly.life.annual], [[null, 14000], row.rate, [before.annual, life.annual]]); assert.equal(effect.cash.delta, null);
  assert.deepEqual([revision.family, revision.recordId, revision.action, revision.others.map((one) => one.id)], ['yearlyManual', '2023', 'edit', ['2022']]);
  // 别的年份不受影响
  assert.deepEqual([book.year(2025).gainCny, book.year(2026).gainCny], [24200, 32700]);
});
test('手填的 0 就是 0，清空才回到自动推算；没动过的几项原样留着', () => {
  const book = desk(); book.fill(2023, { startNet: '160000', inflow: '36000' });
  book.fill(2023, { inflow: '0', dividend: '0' }); assert.deepEqual([book.row(2023).netInflowCny, book.row(2023).dividendCny, book.year(2023).gainCny, book.year(2023).dividendCny], [0, 0, 50000, 0]); near(book.year(2023).rate, 0.3125);
  has(book.page('annual', { params: { year: '2023' } }), '年度实收股息', '¥0'); assert.equal(shownYearly(book.now, 2023).inflow, '0');
  // 2025 的收益清空后：295,720.6 − 241,520.6 − 30,000 ＝ 24,200，来源改成推算
  book.fill(2025, { gain: '' }); assert.deepEqual([book.row(2025).capitalReturnCny, book.year(2025).gainCny, book.year(2025).sources.gain], [null, 24200, 'values']);
  // 填 0 收益和清空收益不是一回事
  book.fill(2025, { gain: '0' }); assert.deepEqual([book.year(2025).gainCny, book.year(2025).sources.gain, book.year(2025).rate], [0, 'manual', 0]);
  assert.deepEqual([book.row(2025).dividendCny, book.row(2025).yearEndNetCny], [10000, 295720.6]);
});
test('更正一个数，这一年、下一年、累计和年化都跟着变，预览里说清楚', () => {
  const book = desk(); const before = book.view().returns;
  // 2025 年末少 5,720.6：2025 手填收益不变，2026 从 290,000 起算，368,420.6 − 290,000 − 40,000 ＝ 38,420.6
  const { effect } = book.fill(2025, { endNet: '290000' }); assert.equal(book.year(2026).startNetCny, 290000); assert.equal(book.year(2026).gainCny, 38420.6);
  assert.deepEqual(effect.yearly.others.map((one) => [one.year, ...one.gainCny]), [[2026, 32700, 38420.6]]); const after = book.view().returns; assert.notEqual(after.life.annual, before.life.annual); assert.deepEqual(effect.yearly.life.annual, [before.life.annual, after.life.annual]);
  book.undo(); assert.deepEqual([book.year(2026).gainCny, book.view().returns.life.annual], [32700, before.life.annual]);
});
test('只知道收益率：填 −12.5 存成 −0.125，显示还是 −12.5；股息率、净入金的负数同样', () => {
  const book = desk(); book.fill(2022, { rate: '-12.5' }); assert.equal(book.row(2022).capitalReturnRate, -0.125); near(book.year(2022).rate, -0.125); assert.equal(book.year(2022).gainCny, null); assert.equal(shownYearly(book.now, 2022).rate, '-12.5');
  for (const typed of ['8.31', '0.07', '33.333', '14.7']) { book.fill(2021, { rate: typed }); assert.equal(shownYearly(book.now, 2021).rate, typed); }
  book.fill(2020, { startNet: '1000', endNet: '700', inflow: '−500' }); assert.deepEqual([book.row(2020).netInflowCny, book.year(2020).gainCny], [-500, 200]);
});

/* ── 删除与撤销 ── */
test('删掉补录的一年：由它填进上一年的年末数一起退回，原来就有的留着', () => {
  const book = desk(); const original = facts(book.now);
  book.fill(2022, { startNet: '100000', endNet: '160000', inflow: '50000' }); assert.deepEqual(book.now.yearlyManual.map((one) => one.year), [2025, 2024, 2023, 2022, 2021]);
  book.remove(2022); assert.deepEqual(facts(book.now), original); assert.equal(book.year(2022), undefined);
  book.undo(); assert.deepEqual([book.year(2022).gainCny, book.row(2021).yearEndNetCny], [10000, 100000]);
  // 2024 的期初本来就是 2023 的年末数，改成 20 万再删掉 2024，2023 回到 21 万
  book.fill(2024, { startNet: '200000' }); assert.equal(book.row(2023).yearEndNetCny, 200000); book.remove(2024); assert.equal(book.row(2023).yearEndNetCny, 210000);
  // 期初改过两次再删，退回第一次改之前
  book.undo(); book.fill(2024, { startNet: '190000' }); book.remove(2024); assert.equal(book.row(2023).yearEndNetCny, 210000);
});
test('上一年的年末数后来在别处改过：删除和撤销都不把它带回去', () => {
  const book = desk(); const first = book.fill(2023, { startNet: '160000', inflow: '36000' }).revision;
  book.fill(2022, { endNet: '165000' }); assert.equal(book.year(2023).startNetCny, 165000);
  book.undo(first.id); assert.deepEqual([book.row(2022).yearEndNetCny, book.row(2023).netInflowCny ?? null], [165000, null]);
  book.fill(2023, { inflow: '1' }); book.remove(2023); assert.equal(book.row(2022).yearEndNetCny, 165000);
});
test('一直撤销到底，回到最初；撤销的撤销就是恢复', () => {
  const book = desk(); const original = facts(book.now); const ids = [];
  for (const [year, values] of [[2023, { startNet: '160000', inflow: '36000', basis: '结单' }], [2023, { inflow: '0' }], [2025, { gain: '', dividend: '0' }], [2024, { startNet: '205000' }]]) ids.push(book.fill(year, values).revision.id);
  ids.push(book.remove(2025).revision.id); const end = facts(book.now); [...ids].reverse().forEach((id) => book.undo(id)); assert.deepEqual(facts(book.now), original);
  const undone = book.now.revisions.slice(-ids.length).map((item) => item.id).reverse(); undone.forEach((id) => book.undo(id)); assert.deepEqual(facts(book.now), end);
});
test('把几项全清空等于删除；不认识的字段一直留着', () => {
  const book = desk((raw) => { raw.yearlyManual[0].memo = '旧字段'; return raw; }); book.fill(2025, { inflow: '1' }); assert.equal(book.row(2025).memo, '旧字段');
  const { revision } = book.fill(2025, { endNet: '', inflow: '', dividend: '', gain: '' }); assert.deepEqual([revision.action, revision.after, book.row(2025)], ['remove', null, undefined]);
  book.undo(); assert.equal(book.row(2025).memo, '旧字段'); assert.equal(book.row(2025).dividendCny, 10000);
});
test('填不了的当场说明，账本不动', () => {
  const book = desk(); const code = (year, values, more) => { const { ok, problem } = book.run({ kind: 'yearly', id: String(year), values, ...more }); assert.equal(ok, false); return [problem.code, problem.field || '']; };
  assert.deepEqual(code(2027, { gain: '1' }), ['future', 'year']); assert.deepEqual(code(1980, { gain: '1' }), ['too-old', 'year']); assert.deepEqual(code(2020, {}), ['unchanged', '']); assert.deepEqual(code(2020, { basis: '结单' }), ['blank', 'endNet']);
  assert.deepEqual(code(2020, { gain: '12,50' }), ['separator', 'gain']); assert.deepEqual(code(2020, { gain: 'abc' }), ['not-number', 'gain']); assert.deepEqual(code(2020, { dividend: '-1' }), ['too-small', 'dividend']); assert.deepEqual(code(2020, { rate: '-101' }), ['too-small', 'rate']);
  assert.deepEqual(code(2025, { dividend: '10000' }), ['unchanged', '']); assert.deepEqual(code(2025, { dividend: '1' }, { seen: 'old' }), ['changed-elsewhere', '']); assert.deepEqual(code(2023, { inflow: '1' }, { seen: seenOf(null) }), ['changed-elsewhere', '']);
  assert.equal(book.now.revisions?.length || 0, 0);
});
test('随机补录、更正、清空、删除、撤销：试算和存下后一致，账本其余部分不变，全部撤回就是原样', () => {
  const [from, to] = (process.env.YEARLY_SEEDS || '1-6').split('-').map(Number);
  for (let seed = from; seed <= to; seed += 1) {
    let state = seed * 7919; const next = (max) => { state = (state * 1103515245 + 12345) % 2147483648; return state % max; };
    const book = desk(); const original = facts(book.now); const applied = [];
    for (let turn = 0; turn < 10; turn += 1) {
      const year = 2021 + next(6); const values = {}; const has_ = book.row(year);
      if (has_ && next(6) === 0) { applied.push(book.remove(year)); continue; }
      ['startNet', 'endNet', 'inflow', 'dividend', 'gain', 'rate'].forEach((key) => { if (next(3) === 0) values[key] = next(4) === 0 ? '' : next(5) === 0 ? '0' : key === 'rate' ? String(next(40)) : String((next(400000) + 1000) / 10); });
      const answer = book.run({ kind: 'yearly', id: String(year), values }); if (!answer.ok) { assert.ok(['unchanged', 'blank'].includes(answer.problem.code), JSON.stringify(answer.problem)); continue; }
      applied.push(answer); const row = book.year(year); assert.deepEqual([answer.effect.yearly.gainCny[1], answer.effect.yearly.rate[1]], [row?.gainCny ?? null, row?.rate ?? null], `种子 ${seed} 第 ${turn} 步`); assert.equal(answer.effect.yearly.life.annual[1], book.view().returns.life?.annual ?? null);
      // 填了的就用填的
      const typed = shownYearly(book.now, year); Object.entries(values).forEach(([key, value]) => assert.equal(typed[key], value === '' ? '' : String(Number(value)), `${key} ${year}`));
      if (!row) { assert.ok(!values.gain && !values.dividend, '只有年末数的才不列'); continue; }
      if (values.gain) assert.equal(row.gainCny, Number(values.gain)); if (values.dividend) assert.equal(row.dividendCny, Number(values.dividend)); if (values.startNet) assert.equal(row.startNetCny, Number(values.startNet)); if (values.endNet && year < 2026) assert.equal(row.endNetCny, Number(values.endNet));
    }
    applied.reverse().forEach(({ revision }) => book.undo(revision.id)); assert.deepEqual(facts(book.now), original, `种子 ${seed}`);
  }
});

/* ── 来历 ── */
test('每一项都查得到来历：旧版填的只说手填，这次填的带依据和日期，从下一年填进来的也认得', () => {
  const book = desk(); book.fill(2023, { startNet: '160000', inflow: '36000', basis: '券商年度结单' }); const view = book.view();
  assert.deepEqual([sourceIn(view, 2023, 'yearEndNetCny').at, sourceIn(view, 2023, 'yearEndNetCny').basis], ['', '']); assert.deepEqual([sourceIn(view, 2023, 'netInflowCny').basis, sourceIn(view, 2022, 'yearEndNetCny').via], ['券商年度结单', 2023]);
  const told = clean(SHEETS.yearInfo(book.context({ params: { id: '2023' } })).body); has(told, '年初净资产 手填的年末数 · 券商年度结单 · 8 月 18 日填 ¥160,000', '净入金 手填 · 券商年度结单 · 8 月 18 日填 +¥36,000', '年末净资产 手填 ¥210,000', '收益 净资产与流水推算 +¥14,000', '收益率 收益除以本金 +8.75%');
  // 后来专门补写依据，旧的那几项也算有了依据
  book.fill(2024, { basis: '自己的记账表' }); assert.equal(sourceIn(book.view(), 2024, 'dividendCny').basis, '自己的记账表');
  // 又被改回和旧版一样的数，时间写后面那次
  book.fill(2024, { dividend: '1' }); book.fill(2024, { dividend: '7300' }); assert.ok(sourceIn(book.view(), 2024, 'dividendCny').at);
  // 回旧版改过的，不再说是那次填的
  const next = structuredClone(book.now); next.yearlyManual.find((one) => one.year === 2023).netInflowCny = 7; book.now = next; assert.equal(sourceIn(book.view(), 2023, 'netInflowCny').at, '');
});
test('默认给最该补的年份：最近一个算不出收益的', () => {
  const book = desk(); assert.equal(yearToFill(book.view()), 2023); book.fill(2023, { startNet: '160000', inflow: '0' }); assert.equal(yearToFill(book.view()), 2022);
});
test('表单：没填的写出自动推算的数，手填的写在格子里，隐藏金额时不给看', () => {
  const book = desk(); const context = (year, more = {}) => book.context({ params: { id: String(year) }, drafts: { get: () => null }, ledger: { snapshot: book.now, find: (family, id) => book.row(Number(id)) }, ...more });
  const now = String(PAGES.yearly(context(2026))); has(now, 'placeholder="自动 40,000"', 'placeholder="自动 32,700"', 'placeholder="自动 10.34%"', '当前净资产', '今年填了的几项不再随行情变化'); assert.match(now, /name="startNet"[^>]*value="295720.6"/); lacks(now, '删除这一年');
  has(String(PAGES.yearly(context(2025))), 'value="30000"', '删除这一年的回填'); lacks(String(PAGES.yearly(context(2025))), '自动 30,000', '自动 10,000'); const hidden = String(PAGES.yearly(context(2025, { f: createFormat(true) }))); lacks(hidden, '30000', '295720', 'placeholder');
});

/* ── 摘要与交易 ── */
test('摘要：开头一段话说清净资产变化、投入和实收，逐月列出，没有的月份写破折号', () => {
  const text = desk().page('annual'); has(text, '¥ 32,700 .00 收益率 +10.34%', '净资产增加 ¥72,700，其中净入金 ¥40,000。实收股息 ¥7,440 已计入收益。', '1 月 +¥4,600', '8 月 +¥2,640', '12 月 —', '年度实收股息 按实际到账日 ¥7,440', '分享年度回顾 默认遮盖金额');
  const past = desk().page('annual', { params: { year: '2025' } }); has(past, '净资产增加 ¥54,200，其中净入金 ¥30,000。实收股息 ¥10,000 已计入收益。', '手填的全年合计 ¥10,000', '手填数据 年末净资产、净入金、实收股息、年度收益'); lacks(past, '月度收益', '1 月');
});
test('净出金、净资产减少、手填之间有差额，各说各的', () => {
  const book = desk(); book.fill(2024, { endNet: '150000', inflow: '-60000', gain: '5000' });
  // 21 万 → 15 万：减少 6 万，出金 6 万，手填收益 5,000，差 −5,000
  has(book.page('annual', { params: { year: '2024' } }), '净资产减少 ¥60,000，期间净出金 ¥60,000。另有 −¥5,000 不算收益。');
});
test('交易复盘：金额、笔数、已实现与原来的年鉴一致，缺成本的不算进来并写明', () => {
  // 2026：买 500×24.8 ＋ 100×36.84 ＋ 500×20.4 ＝ 26,284；卖 500×23.84 ＝ 11,920，成本 24.8 × 500，亏 480
  const view = desk().view(); const found = yearTrades(view, 2026); assert.deepEqual([found.trades.length, found.buyCny, found.sellCny, found.realizedCny, found.unknown], [4, 26284, 11920, -480, 0]);
  has(desk().page('annual', { ui: { tab: 3 } }), '本年已实现交易盈亏 · CNY − ¥ 480 .00', '买入金额 ¥26,284', '卖出净额 ¥11,920', '4 笔', '收益 −¥480', '在途 1 轮 剩余成本 ¥5,000'); has(desk().page('annual', { ui: { tab: 3 }, params: { year: '2024' } }), '没有逐笔的买卖记录');
  for (const { id } of SAMPLES) { let own; try { own = desk((raw) => raw, id).view(); } catch { continue; } own.years.forEach((row) => { const mine = yearTrades(own, row.year); if (row.tradePnlComplete) near(mine.realizedCny ?? 0, row.tradePnlCny, `${id} ${row.year}`, 0.02); else assert.ok(mine.unknown > 0, `${id} ${row.year}`); near(mine.ipo.realizedCny, row.ipoPnlCny ?? 0, id, 0.02); }); }
});

/* ── 分享 ── */
const shareOf = (book, ui = {}, hidden = false, year = '2026') => { const context = book.context({ params: { year }, ui, f: createFormat(hidden) }); return { markup: String(PAGES.share(context)), proof: String(SHEETS.proof({ ...context, params: {}, from: { year } }).body), words: wordsOf(posterOf(context.view, context.view.returns.years.find((one) => String(one.year) === year), { reveal: ui.reveal === true, hidden })) }; };
test('分享默认遮住金额：页面、检查和图上的字里都没有金额；打开后才有', () => {
  const book = desk(); const { markup, proof, words } = shareOf(book); assert.deepEqual([words.main, words.figures], ['+10.34%', [['账面收益', '••••'], ['已收股息', '••••']]]); assert.deepEqual(words.bars.map((one) => one.label), ['2024', '2025', '2026']);
  for (const text of [markup, proof, JSON.stringify(words)]) lacks(text, '32,700', '32700', '7,440', '7440', '368', '¥'); has(clean(proof), '显示收益率 2024–2026 年', '显示金额 否', '公司与持仓 不包含', '账号与备注 不包含'); has(markup, 'aria-checked="false"', '截至 8 月 18 日 · 人民币');
  const shown = shareOf(book, { reveal: true }); assert.deepEqual(shown.words.figures, [['账面收益', '+¥32,700'], ['已收股息', '¥7,440']]); has(clean(shown.proof), '显示金额 是');
});
test('全局隐藏金额时，收益率、涨跌和柱子高低也不给，先前打开过“展示实际金额”也一样', () => {
  const { markup, proof, words } = shareOf(desk(), { reveal: true }, true); assert.deepEqual([words.main, words.figures.map(([, value]) => value), words.bars.map((one) => one.rate)], ['••••', ['••••', '••••'], [null, null, null]]);
  for (const text of [markup, proof, JSON.stringify(words)]) lacks(text, '10.34', '32,700', '7,440', '%', '¥', '+', '展示实际金额'); assert.equal(new Set(barsOf(words.bars, 100).bars.map((one) => `${one.up}|${one.size}`)).size, 1); has(clean(proof), '显示收益率 否', '显示金额 否');
});
test('图上不带公司、账号、备注和回填依据', () => {
  const book = desk((raw) => { raw.trades[0].note = '私人备注'; raw.holdings[0].accountType = '某某证券账号'; return raw; }); book.fill(2025, { basis: '尾号 6688 的结单' });
  for (const year of ['2026', '2025']) for (const reveal of [true, false]) { const { markup, words } = shareOf(book, { reveal }, false, year); for (const text of [markup, JSON.stringify(words)]) lacks(text, '私人备注', '某某证券', '6688', '600900', '长江电力', ...book.now.holdings.map((one) => one.symbol)); }
  assert.equal(shareOf(book, {}, false, '2025').words.span, '全年 · 人民币');
});
test('柱子按收益率高低：有亏有赚时从零线往两边画，全是零也看得见', () => {
  const { bars, zero } = barsOf([{ label: 'a', rate: 0.1 }, { label: 'b', rate: -0.1 }, { label: 'c', rate: 0.05 }], 100); assert.deepEqual([zero, bars.map((one) => one.up), bars.map((one) => one.size)], [50, [50, -50, 25], [50, 50, 25]]);
  assert.deepEqual(barsOf([{ label: 'a', rate: 0 }], 100).bars[0].size, 3); assert.deepEqual(barsOf([], 100).bars, []);
});

/* ── 存进去 ── */
const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
const { createMemoryBackend } = await import('../../src/storage/backends.js');
const { createLedger } = await import('../../src/commands/ledger.js');
test('存储：重开还在；重试不多记一条；两个标签页先后改同一年，后到的不盖掉先到的', async () => {
  const item = SAMPLES.find((one) => one.id === 'normal'); const backend = createMemoryBackend(); const today = new Date(`${item.today}T04:00:00`);
  const make = async () => { const one = createLedger({ store: createLedgerStore({ backend, readLegacy: () => sampleRaw(item) }), env: () => ({ market: item.market, prices: item.prices, today, now: today.getTime() }), pause: async () => {} }); await one.open(); return one; };
  const [first, second] = [await make(), await make()]; const seen = seenOf(null); const intent = (values, more = {}) => ({ kind: 'yearly', id: '2022', values, seen, ...more });
  const typed = intent({ startNet: '100000', endNet: '160000', inflow: '1000' }); const shown = first.preview(typed); const saved = await first.submit(typed, { op: 'op1', shown: shown.effect }); assert.equal(saved.ok, true, JSON.stringify(saved)); assert.deepEqual(saved.revision.effect, JSON.parse(JSON.stringify(shown.effect)));
  const again = await first.submit(typed, { op: 'op1' }); assert.deepEqual([again.ok, again.differs], [true, undefined]); assert.equal((await first.submit(intent({ startNet: '100001', endNet: '160000', inflow: '1000' }), { op: 'op1' })).differs, true); assert.equal(first.snapshot.revisions.length, 1);
  // 另一个标签页还以为 2022 是空的
  const late = await second.submit(intent({ endNet: '99' }), { op: 'op2' }); assert.equal(late.ok, false); assert.equal(late.problem?.code, 'changed-elsewhere', JSON.stringify(late));
  const third = await make(); assert.equal(third.find('yearlyManual', '2022').yearEndNetCny, 160000); assert.equal(third.canUndo(saved.revision.id), true);
  const gone = await third.remove('yearlyManual', '2022', seenOf(third.find('yearlyManual', '2022'))); assert.equal(gone.ok, true, JSON.stringify(gone)); assert.equal(third.find('yearlyManual', '2022'), null);
  const back = await third.undo(gone.revision.id); assert.equal(back.ok, true); assert.equal((await make()).find('yearlyManual', '2022').yearEndNetCny, 160000); assert.equal(third.snapshot.dailySnapshots.length, item.ledger.dailySnapshots.length);
});
test('今年也能手填，清空就恢复随行情变化', () => {
  const book = desk(); book.fill(2026, { gain: '30000', endNet: '360000' }); const row = book.year(2026); assert.deepEqual([row.gainCny, row.sources.gain, row.endNetCny], [30000, 'manual', 360000]);
  book.fill(2026, { gain: '', endNet: '' }); assert.deepEqual([book.year(2026).gainCny, book.year(2026).endNetCny, book.row(2026)], [32700, 368420.6, undefined]);
});
