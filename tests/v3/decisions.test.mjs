/* J4：投资模型按版本留、交易理由和公司判断、补记认得出，以及资金去向。答案都是手算的。只用合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, NORMAL, check, equal, market, mergeBooks, newOperation, pair, previewOf, readExchange, sample, writeExchange } from './sync-kit.mjs';
const { LEDGER_VERSION, OPTION_WRITER, WRITER_VERSION, upgradeSnapshot, versionState } = await import('../../src/storage/snapshot.js');
const { lostFrom, newProblems, problemsOf } = await import('../../src/storage/ledger-check.js');
const { openLedger } = await import('../../src/selectors/read-model.js');
const { plan, sameContent } = await import('../../src/commands/plan.js');
const { settleBook } = await import('../../src/commands/settle.js');
const { birthsOf, companyStory, factsNow, filedReports, modelNow, modelOn, modelSpans, modelVersions, moneyUses, tagsFor, timing } = await import('../../src/selectors/decisions.js');
const { PAGES } = await import('../../src/pages/index.js'); const { SHEETS } = await import('../../src/pages/sheets.js'); const { createFormat } = await import('../../src/ui/format.js');
const { rollBack, comeBack } = await import('../../scripts/v3/lib/rollback.mjs');

const CMB = '600036.SH'; const HK = '00700.HK'; const copy = (value) => JSON.parse(JSON.stringify(value)); const clean = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const at = (day, time = '12:00:00') => new Date(`${day}T${time}`);
/* 一本账、一台能拨日子的钟 */
function desk({ raw = JSON.parse(NORMAL), day = DAY } = {}) {
  let snapshot = upgradeSnapshot(raw); let turn = 0; const now = { day };
  const env = () => { const today = at(now.day); return { market, today, now: today.getTime() + turn * 1000 }; };
  const run = (intent, op = `t${turn += 1}`) => {
    const kept = JSON.stringify(snapshot); const answer = plan(snapshot, intent, { ...env(), op }); assert.equal(JSON.stringify(snapshot), kept, '试算动了原账');
    if (!answer.ok) return answer;
    assert.deepEqual([...newProblems(snapshot, answer.snapshot), ...lostFrom(snapshot, answer.snapshot, answer.intent)].map((one) => one.key), []);
    snapshot = copy(answer.snapshot); return answer;
  };
  const ok = (intent, op) => { const answer = run(intent, op); assert.equal(answer.ok, true, JSON.stringify(answer.problem)); return answer; };
  const fails = (intent) => { const answer = run(intent); assert.equal(answer.ok, false, JSON.stringify(intent)); return [answer.problem.code, answer.problem.field ?? '']; };
  const { fundamentals, reports } = sample('normal');
  const view = () => openLedger(JSON.stringify(snapshot), { ...env(), fundamentals, reports, supported: LEDGER_VERSION }).view;
  const ledger = () => ({ snapshot, revisions: () => snapshot.revisions || [], find: (family, id) => (snapshot[family] || []).find((item) => item.id === id) || null, canUndo: () => true, isUndone: () => false, undoOf: (item) => ({ root: item, back: false }) });
  const context = (more = {}) => ({ view: view(), f: createFormat(more.hidden === true), ui: {}, params: {}, nameOf: (symbol) => symbol, ledger: ledger(), drafts: { get: () => null }, feeds: () => ({ reports }), ...more });
  return { now, run, ok, fails, view, context, page: (name, more) => clean(PAGES[name](context(more))), sheet: (name, more) => { const { title, body, foot } = SHEETS[name](context(more)); return clean(`${title} ${body} ${foot || ''}`); }, get book() { return snapshot; }, set book(value) { snapshot = value; } };
}
const rules = (values = {}) => ({ kind: 'model', values: { date: DAY, stockMax: '10', ...values } });
const buy = (values = {}) => ({ kind: 'trade', values: { date: DAY, symbol: CMB, side: 'buy', shares: '100', price: '40', feeCny: '', bucket: 'core', note: '', ...values } });
const put = (values = {}) => ({ kind: 'option', values: { right: 'put', symbol: HK, expiry: '2026-09-25', strike: '300', contracts: '1', multiplier: '100', date: DAY, price: '5', net: '', fee: '', fxRate: '0.9', code: '', note: '', ...values } });
const thought = (values = {}) => ({ kind: 'decision', values: { date: DAY, symbol: CMB, text: '息差见底', wrong: '', ...values } });
const why = (family, id, values = {}) => ({ kind: 'decision', values: { link: { family, id }, tag: 'price', text: '', ...values } });
/* 除了记录本身和修订，别的都不该变 */
const rest = ({ revisions, investModels, decisions, recordTombstones, ledgerInfo, ...others }) => others;

/* ── 没用过的账本 ── */
test('没用过模型和记录的账本：不多一个字段，写入要求不变，视图也没有多出来的项', () => {
  const book = desk(); book.ok(buy()); book.ok({ kind: 'cash', values: { date: DAY, type: 'withdrawal', amountCny: '10', note: '' } });
  assert.ok(!('investModels' in book.book) && !('decisions' in book.book) && !('use' in book.book.cashFlows[0])); assert.equal(book.book.ledgerInfo.minWriterVersion, LEDGER_VERSION); assert.deepEqual(Object.keys(book.book.recordTombstones || {}).filter((name) => /model|decision/.test(name)), []);
  const view = book.view(); assert.ok(!('models' in view) && !('decisions' in view) && view.cashFlows.every((item) => !('use' in item)));
  assert.deepEqual([OPTION_WRITER, WRITER_VERSION], [7, 8]); book.ok(put()); assert.equal(book.book.ledgerInfo.minWriterVersion, 7);
});
test('用过任何一样，旧程序就不能再写：模型、判断、生活支出各算一次，撤销以后也是', () => {
  for (const intent of [rules(), thought(), { kind: 'cash', values: { date: DAY, type: 'withdrawal', amountCny: '10', use: 'living', note: '' } }]) {
    const book = desk(); const { revision } = book.ok(intent); assert.equal(book.book.ledgerInfo.minWriterVersion, 8, intent.kind); assert.equal(versionState(book.book), 'ok'); book.ok({ kind: 'undo', id: revision.id }); assert.equal(book.book.ledgerInfo.minWriterVersion, 8);
    const weaker = copy(book.book); weaker.ledgerInfo.minWriterVersion = 7; assert.ok(problemsOf(weaker).some((item) => item.field === 'ledgerInfo/minWriterVersion'));
  }
});

/* ── 模型 ── */
test('改模型就是新的一版：旧的一字不动，各管各的日子，只写了的才算设了', () => {
  const book = desk({ day: '2026-03-02' }); book.ok(rules({ date: '2026-03-02', core: '看得懂、愿意拿十年', cashFloor: '20000' }), 'a'); const first = copy(book.book.investModels[0]);
  assert.deepEqual([first.stockMax, first.cashFloor, first.incomeMax, first.dividendGoal, first.option, first.stopped], [10, 20000, null, null, '', false]);
  book.now.day = '2026-06-01'; book.ok(rules({ date: '2026-06-01', stockMax: '15' }), 'b'); assert.deepEqual(book.book.investModels.find((item) => item.id === 'im_a'), first); assert.equal(book.book.investModels.length, 2);
  const models = book.view().models; assert.deepEqual(['2026-03-01', '2026-03-03', '2026-05-31', '2026-06-02', '2026-08-18'].map((day) => modelOn(models, day).model?.stockMax ?? null), [null, 10, 10, 15, 15]);
  assert.deepEqual(modelSpans(models, DAY).map((item) => [item.from, item.until, item.current]), [['2026-03-02', '2026-06-01', false], ['2026-06-01', '', true]]);
  assert.match(book.page('model'), /6 月 1 日起.*单只上限 · 占净资产 15%.*没设：.*现金底线.*以往的版本.*3 月 2 日起，到 6 月 1 日/); assert.match(book.sheet('model', { params: { id: 'im_a' } }), /单只上限 · 占净资产 10%.*现金底线 ¥20,000.*看得懂、愿意拿十年/);
});
test('补写以前的模型：标明哪天补的，不冒充当时就有；当时真有的那版不被它顶掉', () => {
  const book = desk({ day: '2026-06-01' }); book.ok(rules({ date: '2026-06-01', stockMax: '15' }), 'b'); book.now.day = DAY; book.ok(rules({ date: '2026-01-05', stockMax: '8' }), 'c');
  const models = book.view().models; const late = models.find((item) => item.id === 'im_c'); assert.deepEqual([late.late, late.written], [true, DAY]);
  assert.deepEqual([modelOn(models, '2026-02-01').model, modelOn(models, '2026-02-01').later.id], [null, 'im_c']); assert.equal(modelOn(models, '2026-07-01').model.id, 'im_b'); assert.equal(modelNow(models, DAY).id, 'im_b');
  assert.match(book.sheet('model', { params: { id: 'im_c' } }), /写于 8 月 18 日 补记/); assert.match(book.page('model'), /1 月 5 日起，到 6 月 1 日 8 月 18 日补记/);
});
test('停用以后没有规则，以前的照样能看；重新启用带出停用以前那一版', () => {
  const book = desk({ day: '2026-03-02' }); book.ok(rules({ date: '2026-03-02' }), 'a'); book.now.day = '2026-05-01'; const { revision } = book.ok({ kind: 'stop', values: {} }, 'b');
  assert.deepEqual(book.fails({ kind: 'stop', values: {} }), ['gone', '']); const models = book.view().models; assert.deepEqual([modelOn(models, '2026-04-01').model.id, modelOn(models, '2026-05-02')], ['im_a', { model: null, later: null }]);
  assert.match(book.page('model'), /已停用.*重新启用.*3 月 2 日起，到 5 月 1 日/); assert.match(String(PAGES.rules(book.context())), /name="stockMax"[^>]*value="10"/);
  book.ok({ kind: 'undo', id: revision.id }); assert.equal(modelNow(book.view().models, DAY).id, 'im_a'); assert.deepEqual(book.book.recordTombstones.modelIds, ['im_b']);
});
test('模型填错的：一条没写、超过 100%、日子没到、和现在的一样，都说得清；同一天改两次用后一次', () => {
  const book = desk(); assert.deepEqual(book.fails(rules({ stockMax: '' })), ['no-rule', 'stockMax']); assert.deepEqual(book.fails(rules({ stockMax: '101' })), ['share-too-large', 'stockMax']); assert.deepEqual(book.fails(rules({ stockMax: '十' })), ['not-number', 'stockMax']); assert.deepEqual(book.fails(rules({ date: '2026-08-19' })), ['future', 'date']); assert.deepEqual(book.fails(rules({ core: 'x'.repeat(2001) })), ['too-long', 'core']);
  book.ok(rules()); assert.deepEqual(book.fails(rules()), ['unchanged', '']); book.ok(rules({ stockMax: '12' })); assert.equal(modelNow(book.view().models, DAY).stockMax, 12); assert.match(book.page('model'), /同一天又改过/);
});

/* ── 理由和判断 ── */
test('记买入时顺手写理由：一次保存两条，现金和持股与没写时一样；不写就什么都不多', () => {
  const [plain, book] = [desk(), desk()]; plain.ok(buy(), 'a'); book.ok(buy({ whyTag: 'price', whyText: '跌到 5% 股息率' }), 'a');
  assert.deepEqual(rest(book.book), rest(plain.book)); const [item] = book.book.decisions; assert.deepEqual([item.link, item.tag, item.text, item.date, item.symbol], [{ family: 'trades', id: 'tr_a' }, 'price', '跌到 5% 股息率', DAY, CMB]);
  assert.deepEqual(book.book.revisions.map((one) => [one.id, one.family, one.beside ?? '']), [['rv_a', 'trades', ''], ['rv_a_why', 'decisions', 'rv_a']]); assert.equal(book.book.revisions[1].effect.cash.delta, null);
  for (const values of [{ whyTag: '', whyText: '' }, { whyText: '  ' }, {}]) { const none = desk(); none.ok(buy(values), 'a'); assert.ok(!('decisions' in none.book)); }
  assert.match(book.sheet('trade', { params: { id: 'tr_a' } }), /价格合适 · 跌到 5% 股息率 理由/); assert.match(plain.sheet('trade', { params: { id: 'tr_a' } }), /写理由/);
});
test('更正买卖时改理由、只改理由、清空理由：各是各的改动，第一次写的时间不变', () => {
  const book = desk(); book.ok(buy({ whyTag: 'price' }), 'a'); const first = book.book.decisions[0]; const edit = (values) => ({ ...buy(values), id: 'tr_a' });
  book.now.day = '2026-08-20'; book.ok(edit({ whyText: '补一句' }), 'b'); assert.deepEqual(book.book.revisions.at(-1).family, 'decisions'); assert.equal(book.book.trades.find((item) => item.id === 'tr_a').updatedAt, first.createdAt, '买卖没动'); const [now] = book.book.decisions;
  assert.deepEqual([now.tag, now.text, now.createdAt], ['price', '补一句', first.createdAt]); assert.deepEqual(timing(now, DAY), { late: '', changed: '2026-08-20' });
  book.ok(edit({ shares: '200', whyTag: 'income', whyText: '补一句' }), 'c'); assert.deepEqual(book.book.revisions.slice(-2).map((item) => [item.family, item.action]), [['trades', 'edit'], ['decisions', 'edit']]);
  assert.deepEqual(book.fails(edit({ shares: '200', whyTag: 'income' })), ['unchanged', '']); book.ok(edit({ shares: '200', whyTag: '', whyText: '' }), 'd'); assert.deepEqual([book.book.decisions, book.book.recordTombstones.decisionIds], [[], ['dn_a']]);
});
test('撤掉那笔买入，理由跟着看不见；恢复以后接得上。删掉的也一样', () => {
  const book = desk(); const { revision } = book.ok(buy({ whyTag: 'price' }), 'a'); const undone = book.ok({ kind: 'undo', id: revision.id }).revision; assert.deepEqual(book.view().decisions, []); assert.ok(!book.page('story', { params: { symbol: CMB } }).includes('价格合适'));
  book.ok({ kind: 'undo', id: undone.id }); assert.equal(book.view().decisions[0].tag, 'price'); book.ok({ kind: 'remove', family: 'trades', id: 'tr_a' }); assert.deepEqual(book.view().decisions, []);
});
test('补写以前那笔的理由：标哪天补的，买卖、现金、快照和历史收益一个数都不变；改了成交日，理由跟着走', () => {
  const book = desk(); book.ok(buy({ date: '2026-08-10' }), 'a'); const before = rest(book.book); const numbers = JSON.stringify((({ decisions, ...view }) => view)(book.view()));
  book.ok(why('trades', 'tr_a', { text: '现在想想是跟风' }), 'b'); assert.deepEqual(rest(book.book), before); assert.equal(JSON.stringify((({ decisions, ...view }) => view)(book.view())), numbers);
  assert.deepEqual([book.view().decisions[0].date, book.view().decisions[0].late], ['2026-08-10', DAY]); assert.match(book.sheet('trade', { params: { id: 'tr_a' } }), /理由 · 8 月 18 日补记/);
  book.ok({ ...buy({ date: DAY }), id: 'tr_a' }); assert.deepEqual([book.view().decisions[0].date, book.view().decisions[0].late], [DAY, '']);
});
test('开仓也能顺手写理由，接货带出的买入另写；选项按方向给', () => {
  const book = desk(); book.ok(put({ whyTag: 'entry' }), 'a'); assert.deepEqual(book.book.decisions[0].link, { family: 'options', id: 'op_a' }); assert.match(book.sheet('option', { params: { id: 'op_a' } }), /愿意按行权价买 理由/);
  assert.ok(tagsFor('put').some(([key]) => key === 'entry') && !tagsFor('call').some(([key]) => key === 'entry') && !tagsFor('sell').some(([key]) => key === 'price') && tagsFor('sell', 'price').some(([key]) => key === 'price'));
});
test('公司判断：当天写的留下当时的指标，年报换了也不改；补以前的不知道当时的数，不写', () => {
  const book = desk(); const facts = factsNow(book.view(), CMB) || { on: DAY, year: 2025, eps: 5.7, currency: 'CNY', roe: 0.13, payout: 0.35, pe: 7.3, yield: 0.047 }; book.ok(thought({ facts, wrong: '不良连升两季' }), 'a'); assert.equal(book.book.decisions[0].facts.eps, facts.eps); assert.equal(book.book.decisions[0].facts.on, DAY);
  book.ok(thought({ date: '2026-02-01', facts: { ...facts, on: DAY }, text: '年初就想买' }), 'b'); assert.ok(!('facts' in book.book.decisions.find((item) => item.id === 'dn_b')));
  const text = book.page('story', { params: { symbol: CMB } }); assert.match(text, /最近的判断.*息差见底.*不良连升两季.*当时.*每股收益/); assert.match(text, /年初就想买/); assert.match(text, /8 月 18 日补记/);
  assert.deepEqual(book.fails(thought({ text: ' ' })), ['blank', 'text']); assert.deepEqual(book.fails(thought({ symbol: '' })), ['blank', 'symbol']); assert.deepEqual(book.fails(why('trades', 'tr_none')), ['gone', '']); assert.deepEqual(book.fails(why('trades', book.book.trades[0].id, { tag: '' })), ['blank', 'reason']);
});
test('补记只看写下的那一天：记录时间为了排先后往后挪了、换个时区看，都不会错标', () => {
  const book = desk({ day: '2026-03-02' }); book.ok(rules({ date: '2026-03-02' }), 'a'); book.ok(thought({ date: '2026-03-02' }), 'b'); assert.ok(book.book.decisions[0].createdAt > '2026-03-03', '账上有更晚的记录，时间排到了它后面');
  assert.deepEqual([book.view().models[0].late, book.view().decisions[0].late, book.book.decisions[0].createdOn], [false, '', '2026-03-02']);
});
test('改过的判断：原话留在修订里，标哪天改的；撤销回到原话，也回到原来的时间', () => {
  const book = desk({ day: '2026-08-10' }); book.ok(thought({ date: '2026-08-10' }), 'a'); book.now.day = DAY; const { revision } = book.ok({ ...thought({ date: '2026-08-10', text: '早就说过会涨' }), id: 'dn_a' }, 'b');
  assert.deepEqual([book.view().decisions[0].late, book.view().decisions[0].changed], ['', DAY]); assert.match(book.sheet('decision', { params: { id: 'dn_a' } }), /最后改于 8 月 18 日.*当时的原话在修订记录里/); assert.match(book.sheet('revision', { params: { id: 'rv_b' } }), /息差见底 → 早就说过会涨/);
  book.ok({ kind: 'undo', id: revision.id }); assert.deepEqual([book.view().decisions[0].text, book.view().decisions[0].changed], ['息差见底', '']);
});

/* ── 首轮整改 ── */
const shownModel = (book, name, id) => { const body = String(SHEETS[name](book.context({ params: { id } })).body); const at = body.match(/sheet:model:([^"]+)"[\s\S]*?<strong>([^<]*)<\/strong>(?:<small>([^<]*))?/); return at ? [at[1], at[2], at[3]] : null; };
test('J4-01 同一天先记后改版、停用、再启用：早先记的买卖、理由、合约和判断都不换版，后来记的用新版', () => {
  const book = desk(); book.ok(rules(), 'a'); book.ok(buy({ whyTag: 'price' }), 't'); book.ok(put({ whyTag: 'entry' }), 'o'); book.ok(thought(), 'q'); book.ok(buy({ shares: '7' }), 'n');
  const all = [['trade', 'tr_t'], ['decision', 'dn_t'], ['option', 'op_o'], ['decision', 'dn_o'], ['decision', 'dn_q'], ['trade', 'tr_n']]; const every = (id, step) => all.forEach(([name, own]) => assert.deepEqual(shownModel(book, name, own)?.slice(0, 2), [id, '当时的投资模型'], `${step} ${own}`));
  every('im_a', '刚记完'); book.ok(rules({ stockMax: '15' }), 'b'); every('im_a', '改版'); book.ok(buy({ shares: '200' }), 'u'); assert.equal(shownModel(book, 'trade', 'tr_u')[0], 'im_b');
  book.ok({ kind: 'stop', values: {} }, 's'); every('im_a', '停用'); book.ok(buy({ shares: '9' }), 'v'); assert.equal(shownModel(book, 'trade', 'tr_v'), null, '停用以后记的没有模型'); book.ok(rules({ stockMax: '20' }), 'c'); every('im_a', '重新启用'); assert.equal(shownModel(book, 'trade', 'tr_v'), null);
  book.ok(why('trades', 'tr_n'), 'w'); book.ok({ ...buy({ shares: '300', whyText: '改过' }), id: 'tr_t' }, 'x'); book.ok({ ...thought({ text: '改过' }), id: 'dn_q' }, 'y'); every('im_a', '补理由、更正'); assert.equal(shownModel(book, 'decision', 'dn_w')[0], 'im_a', '后来补的理由，跟着那笔的那一版');
  const { revision } = book.ok({ kind: 'remove', family: 'trades', id: 'tr_n' }); book.ok({ kind: 'undo', id: revision.id }); every('im_a', '删掉又恢复');
});
test('J4-01 先买后写第一版：不说成当时就有；撤销填错的那版，回到存的时候看得到的前一版', () => {
  const book = desk(); book.ok(buy(), 't'); assert.ok(book.book.revisions.every((item) => !('rule' in item)), '没有模型时不多记'); book.ok(rules(), 'a'); assert.deepEqual(shownModel(book, 'trade', 'tr_t').slice(0, 1), ['im_a']); assert.ok(!book.sheet('trade', { params: { id: 'tr_t' } }).includes('当时的投资模型'));
  const { revision } = book.ok(rules({ stockMax: '15' }), 'b'); book.ok(buy({ shares: '5' }), 'u'); assert.equal(shownModel(book, 'trade', 'tr_u')[0], 'im_b'); const undone = book.ok({ kind: 'undo', id: revision.id }).revision; assert.deepEqual(shownModel(book, 'trade', 'tr_u').slice(0, 2), ['im_a', '当时的投资模型']); book.ok({ kind: 'undo', id: undone.id }); assert.equal(shownModel(book, 'trade', 'tr_u')[0], 'im_b');
});
test('J4-01 补录以前的：那天以前写下的才算，那天改过的写明分不清；改了成交日按新的日子看', () => {
  const book = desk({ day: '2026-06-01' }); book.ok(rules({ date: '2026-06-01' }), 'a'); book.now.day = '2026-07-01'; book.ok(rules({ date: '2026-07-01', stockMax: '15' }), 'b'); book.now.day = DAY;
  for (const [date, op, want] of [['2026-05-20', 'p', null], ['2026-06-01', 'q', ['im_a', '同一天写的投资模型']], ['2026-06-15', 'r', ['im_a', '当时的投资模型']], ['2026-07-01', 's', ['im_a', '那天开始时的投资模型']], ['2026-07-02', 't', ['im_b', '当时的投资模型']]]) { book.ok(buy({ date }), op); assert.deepEqual(shownModel(book, 'trade', `tr_${op}`)?.slice(0, 2) ?? null, want, date); }
  book.ok({ ...buy({ date: '2026-06-15' }), id: 'tr_t' }, 'x'); assert.equal(shownModel(book, 'trade', 'tr_t')[0], 'im_a'); book.ok({ ...buy({ date: DAY }), id: 'tr_t' }, 'y'); assert.equal(shownModel(book, 'trade', 'tr_t')[0], 'im_b');
});
test('J4-01 早先存的修订没写明用着哪一版：按修订的先后推，结果一样', () => {
  const book = desk(); book.ok(rules(), 'a'); book.ok(thought(), 'q'); book.ok(rules({ stockMax: '15' }), 'b'); book.ok(thought({ text: '后写的' }), 'r'); const old = copy(book.book); old.revisions.forEach((item) => { delete item.rule; });
  const [births, models] = [birthsOf(old), modelVersions(old)]; assert.deepEqual(['dn_q', 'dn_r'].map((id) => modelOn(models, DAY, births[`decisions|${id}`]).model.id), ['im_a', 'im_b']);
  const back = desk(); back.ok(rules(), 'a'); const { revision } = back.ok(rules({ stockMax: '15' }), 'b'); const undone = back.ok({ kind: 'undo', id: revision.id }).revision; back.ok(thought(), 'q'); back.ok({ kind: 'undo', id: undone.id }); const plainer = copy(back.book); plainer.revisions.forEach((item) => { delete item.rule; });
  assert.equal(modelOn(modelVersions(plainer), DAY, birthsOf(plainer)['decisions|dn_q']).model.id, 'im_a', '写的时候那版正撤着，后来才恢复');
});
test('J4-01 记录时间为了排先后往后挪了一天以上，当天记的仍按当天算', () => {
  const book = desk({ day: '2026-03-02' }); book.ok(rules({ date: '2026-03-02' }), 'a'); book.ok(buy({ date: '2026-03-02' }), 't'); assert.ok(book.book.revisions.at(-1).at > '2026-03-03'); book.ok(rules({ date: '2026-03-02', stockMax: '15' }), 'b'); assert.deepEqual(shownModel(book, 'trade', 'tr_t').slice(0, 2), ['im_a', '当时的投资模型']);
});
test('J4-01 两台设备：各自存的时候看得到哪一版就是哪一版，同步以后不换', async () => {
  const { one, two } = await pair(); await one.submit(rules()); await check(one); await check(two); await one.submit(rules({ stockMax: '15' })); const trade = await two.submit(buy()); const note = await two.submit(thought()); await check(one); await check(two); await check(one); equal(one, two);
  for (const device of [one, two]) { const book = device.book(); const first = book.investModels.find((item) => item.stockMax === 10).id; assert.equal(modelOn(modelVersions(book), DAY, birthsOf(book)[`trades|${trade.recordId}`]).model.id, first); assert.equal(modelOn(modelVersions(book), DAY, birthsOf(book)[`decisions|${note.recordId}`]).model.id, first); }
});

/* J4-01b：另一台写了、存的时候还没收到的，合起来以后不算当时的 */
const shownOn = (device, name, id) => { const body = String(SHEETS[name]({ view: device.view(), params: { id }, f: createFormat(false), nameOf: (own) => own, ledger: device.ledger, ui: {}, drafts: { get: () => null } }).body); return body.match(/sheet:model:[^"]+"[\s\S]*?<strong>([^<]*)<\/strong>/)?.[1] || ''; };
const usedIn = (book, family, id, date = DAY) => { const { model, missed = false, doubt = false } = modelOn(modelVersions(book), date, birthsOf(book)[`${family}|${id}`]); return [model?.stockMax ?? null, missed, doubt]; };
const meet = async (...list) => { for (const device of [...list, ...list]) await check(device); equal(...list.slice(0, 2)); };
test('J4-01b 甲写了第一版，乙还没收到就记了几笔：合起来不算当时的，收到以后新记的照常；补录和再改版也一样', async () => {
  for (const flip of [false, true]) {
    const { one, two } = await pair(); const order = flip ? [two, one] : [one, two]; await one.submit(rules({ stockMax: '15' })); one.at.now += 3600000; two.at.now += 3600000;
    const trade = await two.submit(buy({ whyText: '甲' })); const option = await two.submit(put()); const note = await two.submit(thought()); const why = two.book().decisions.find((item) => item.link).id; assert.ok(two.book().revisions.every((item) => !('rule' in item)), '保存时不多记');
    await meet(...order); await one.submit(rules({ stockMax: '20' })); await meet(...order); const next = await two.submit(buy({ shares: '7' })); await meet(...order);
    for (const device of [one, two]) {
      for (const [family, id] of [['trades', trade.recordId], ['options', option.recordId], ['decisions', note.recordId]]) assert.deepEqual(usedIn(device.book(), family, id).slice(0, 1), [null], family);
      for (const [name, id] of [['trade', trade.recordId], ['option', option.recordId], ['decision', note.recordId], ['decision', why]]) assert.doesNotMatch(shownOn(device, name, id), /当时|可能/);
      assert.deepEqual(usedIn(device.book(), 'trades', next.recordId), [20, false, false]); assert.equal(shownOn(device, 'trade', next.recordId), '当时的投资模型');
    }
  }
});
test('J4-01b 没收到的那版写明没同步到；几天前写的、补录的也不冒充；成交日改到收到以后，按新的日子看', async () => {
  const { one, two } = await pair(); const shift = (days) => { for (const device of [one, two]) device.at.now += days * 86400000; }; await one.submit(rules({ stockMax: '15' })); shift(3);
  const trade = await two.submit(buy({ date: '2026-08-21' })); const back = await two.submit(buy({ date: '2026-08-19', shares: '9' })); await meet(one, two);
  for (const device of [one, two]) { assert.deepEqual(usedIn(device.book(), 'trades', trade.recordId, '2026-08-21'), [null, true, false]); assert.deepEqual(usedIn(device.book(), 'trades', back.recordId, '2026-08-19'), [null, true, false]); assert.equal(shownOn(device, 'trade', trade.recordId), '还没同步到的投资模型'); }
  shift(4); await two.submit({ ...buy({ date: '2026-08-25' }), id: trade.recordId }); assert.deepEqual(usedIn(two.book(), 'trades', trade.recordId, '2026-08-25'), [15, false, false]);
});
test('J4-01b 当时用着的那版后来撤销了，不改算成没收到的那版', async () => {
  const { one, two } = await pair(); const first = await one.submit(rules()); await meet(one, two); await one.submit(rules({ stockMax: '15' })); one.at.now += 3600000; two.at.now += 3600000; const trade = await two.submit(buy()); await meet(one, two); assert.deepEqual(usedIn(two.book(), 'trades', trade.recordId), [10, false, false]);
  assert.ok((await one.ledger.undo(first.id)).ok); await meet(one, two); for (const device of [one, two]) assert.deepEqual(usedIn(device.book(), 'trades', trade.recordId), [null, true, false]);
});
test('J4-01b 一台的钟快：先记的买入时间反而晚，后来写的模型也不算当时的', async () => {
  const { one, two } = await pair(); two.at.now += 3600000; const trade = await two.submit(buy()); await check(two); await check(one); const { at: later } = await one.submit(rules()); assert.ok(later); await meet(one, two);
  for (const device of [one, two]) assert.equal(usedIn(device.book(), 'trades', trade.recordId)[0], null);
});
test('J4-01b 两台写了一样的模型只留一版：各自记的都算用着留下的那版，没同步前又记的也一样', async () => {
  const { one, two } = await pair(); await one.submit(rules()); await two.submit(rules()); const early = await two.submit(buy()); await check(two); await check(one); const late = await two.submit(buy({ shares: '7' })); await meet(one, two);
  for (const device of [one, two]) { assert.equal(device.book().investModels.length, 1); for (const { recordId } of [early, late]) assert.deepEqual(usedIn(device.book(), 'trades', recordId), [10, false, false]); }
});
test('J4-01b 一样的模型只留一版时，用着哪版、先后怎么排都照记的那台', async () => {
  const { one, two } = await pair(); await one.submit(rules()); one.at.now += 3600000; two.at.now += 3600000; const before = await two.submit(buy()); await two.submit(rules({ stockMax: '15' })); await two.submit(rules()); const after = await two.submit(buy({ shares: '7' })); await meet(one, two);
  for (const device of [one, two]) { assert.equal(device.book().investModels.length, 2); assert.equal(usedIn(device.book(), 'trades', before.recordId)[0], null, '先记的那笔，那时还没写'); assert.deepEqual(usedIn(device.book(), 'trades', after.recordId), [10, false, false]); }
});
test('J4-01b 看得到两版时记的，用着的那版撤销以后，回到前一版，不管哪台先传', async () => {
  for (const flip of [false, true]) {
    const { one, two } = await pair(); const [first, second] = flip ? [two, one] : [one, two]; await two.submit(rules()); const last = await two.submit(rules({ stockMax: '15' })); const trade = await two.submit(buy()); await one.submit(buy({ shares: '9' })); await meet(first, second); assert.ok((await two.ledger.undo(last.id)).ok); await meet(first, second);
    for (const device of [one, two]) assert.deepEqual(usedIn(device.book(), 'trades', trade.recordId), [10, false, false]);
  }
});
test('J4-01b 早先存的、说不清当时有没有收到的：写可能，不写当时；没用过模型的账本合起来不多记', async () => {
  const book = desk(); book.ok(rules(), 'a'); book.ok(buy(), 't'); const old = copy(book.book); old.revisions.forEach((item) => { delete item.rule; }); book.book = old; assert.deepEqual(shownModel(book, 'trade', 'tr_t').slice(0, 2), ['im_a', '可能用着的投资模型']); assert.deepEqual(usedIn(old, 'trades', 'tr_t'), [10, false, true]);
  const { one, two } = await pair(); await one.submit(buy()); await two.submit(put()); await meet(one, two); for (const device of [one, two]) assert.ok(device.book().revisions.every((item) => !('rule' in item)));
});
test('J4-01b 随机走：两台各写模型、停用、记账、不定时同步，每笔对应的都是存的那一刻那台看得到的', async () => {
  const [from, to] = (process.env.SIGHT_SEEDS || '1-16').split('-').map(Number); let count = 0;
  for (let seed = from; seed <= to; seed += 1) {
    let state = seed * 7919; const pick = (size) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % size; };
    const { one, two } = await pair(); const want = []; let limit = 10;
    for (let step = 0; step < 12; step += 1) {
      const device = [one, two][pick(2)]; device.at.now += pick(20) * 60000; const now = modelNow(modelVersions(device.book()), DAY); const kind = pick(8);
      if (kind < 2) await device.submit(rules({ stockMax: String(limit += 1) }));
      else if (kind === 2) { if (now && !now.stopped) await device.submit({ kind: 'stop', values: {} }); }
      else if (kind < 5) await check(device);
      else { const family = ['trades', 'decisions'][pick(2)]; const saved = await device.submit(family === 'trades' ? buy({ shares: String(100 + step) }) : thought({ text: `第 ${step} 步` })); want.push([family, saved.recordId, now && !now.stopped ? now.stockMax : null]); }
    }
    await meet(one, two);
    for (const device of [one, two]) for (const [family, id, stockMax] of want) { count += 1; const got = usedIn(device.book(), family, id); assert.deepEqual([got[0], got[2]], [stockMax, false], `种子 ${seed} ${family} ${id}`); }
  }
  assert.ok(count > (to - from));
});

const state = (book, family, id) => [book[family].find((item) => item.id === id)?.[family === 'trades' ? 'shares' : 'contracts'], book.decisions?.find((item) => item.link?.id === id)?.text ?? null, book.currentCashCny];
test('J4-02 一次更正动了那笔和理由：从哪一条撤都一起退，恢复也一起回，来回几次都一样', () => {
  for (const [family, id, make, size] of [['trades', 'tr_a', buy, { shares: '300' }], ['options', 'op_a', put, { contracts: '3' }]]) for (const [from, to] of [['甲', '乙'], ['', '乙'], ['甲', '']]) for (const suffix of ['', '_why']) {
    const book = desk(); book.ok(make({ whyText: from }), 'a'); const first = state(book.book, family, id); book.ok({ ...make({ ...size, whyText: to }), id }, 'b'); const second = state(book.book, family, id); assert.notDeepEqual(second, first);
    let last = `rv_b${suffix}`; for (const [turn, want] of [['c', first], ['d', second], ['e', first], ['f', second]]) { const count = book.book.revisions.length; const { revision } = book.ok({ kind: 'undo', id: last }, turn); assert.deepEqual(state(book.book, family, id), want, [family, from, to, suffix, turn].join()); assert.equal(revision.family, family); assert.equal(book.book.revisions.length, count + 2); last = `rv_${turn}${suffix}`; }
  }
});
test('J4-02 理由后来另外改过：撤更正只退那笔，不拿旧话盖掉；那笔后来又改过，理由照样能单独撤', () => {
  const book = desk(); const edit = (values) => ({ ...buy(values), id: 'tr_a' }); book.ok(buy({ whyText: '甲' }), 'a'); book.ok(edit({ shares: '300', whyText: '乙' }), 'b'); book.ok({ kind: 'decision', id: 'dn_a', values: { tag: '', text: '丙' } }, 'c');
  assert.match(book.sheet('revision', { params: { id: 'rv_b' } }), /理由 甲 → 乙/); book.ok({ kind: 'undo', id: 'rv_b' }, 'd'); assert.deepEqual(state(book.book, 'trades', 'tr_a').slice(0, 2), [100, '丙']); book.ok({ kind: 'undo', id: 'rv_d' }, 'e'); assert.deepEqual(state(book.book, 'trades', 'tr_a').slice(0, 2), [300, '丙']);
  const other = desk(); other.ok(buy({ whyText: '甲' }), 'a'); other.ok(edit({ shares: '300', whyText: '乙' }), 'b'); other.ok(edit({ shares: '400' }), 'c'); other.ok({ kind: 'undo', id: 'rv_b_why' }, 'd'); assert.deepEqual(state(other.book, 'trades', 'tr_a').slice(0, 2), [400, '甲']);
  const undone = desk(); undone.ok(buy({ whyText: '甲' }), 'a'); undone.ok(edit({ shares: '300', whyText: '乙' }), 'b'); undone.ok({ kind: 'undo', id: 'rv_b' }, 'c'); undone.ok({ kind: 'decision', id: 'dn_a', values: { tag: '', text: '丁' } }, 'd'); undone.ok({ kind: 'undo', id: 'rv_c' }, 'e'); assert.deepEqual(state(undone.book, 'trades', 'tr_a').slice(0, 2), [300, '丁'], '恢复更正时，后来写的理由留着');
});
test('J4-02 新记时顺手写的理由照旧能单独撤；修订列表里一次更正只列一行', () => {
  const book = desk(); book.ok(buy({ whyText: '甲' }), 'a'); book.ok({ kind: 'undo', id: 'rv_a_why' }, 'b'); assert.deepEqual(state(book.book, 'trades', 'tr_a').slice(0, 2), [100, null]); book.ok({ kind: 'undo', id: 'rv_b' }, 'c'); assert.equal(state(book.book, 'trades', 'tr_a')[1], '甲');
  book.ok({ ...buy({ shares: '300', whyText: '乙' }), id: 'tr_a' }, 'd'); const list = String(PAGES.revisions(book.context())); assert.ok(list.includes('sheet:revision:rv_d"') && !list.includes('rv_d_why'));
});
test('J4-02 存到一半失败：两条都没动；再撤一次，两条一起退', async () => {
  const { one } = await pair(); const trade = await one.submit(buy({ whyText: '甲' })); const edit = await one.submit({ ...buy({ shares: '300', whyText: '乙' }), id: trade.recordId }); const kept = JSON.stringify(one.book());
  const broken = one.store.commit; one.store.commit = async () => ({ ok: false, reason: 'quota' }); const failed = await one.ledger.undo(edit.id); one.store.commit = broken; assert.equal(failed.ok, false); assert.equal(JSON.stringify(one.book()), kept);
  assert.ok((await one.ledger.undo(edit.id)).ok); assert.deepEqual(state(one.book(), 'trades', trade.recordId).slice(0, 2), [100, '甲']);
});
test('J4-03 判断改到以前：指标写明是哪天的，摘要标出补记；改回当天又是当时的', () => {
  const book = desk(); const facts = factsNow(book.view(), CMB); assert.ok(facts); book.ok(thought({ facts }), 'a'); const story = () => book.page('story', { params: { symbol: CMB } }); assert.match(story(), /当时 2025 年报每股收益/);
  book.ok({ ...thought({ date: '2026-06-05' }), id: 'dn_a' }, 'b'); assert.ok(!story().includes('当时 2025')); assert.match(story(), /最近的判断 6 月 5 日 · 8 月 18 日补记/); assert.match(story(), /8 月 18 日的指标 2025 年报每股收益/); assert.match(book.sheet('decision', { params: { id: 'dn_a' } }), /8 月 18 日的指标：2025/); assert.match(book.page('company', { params: { symbol: CMB } }), /决策记录 息差见底 8 月 18 日补记/);
  assert.match(book.sheet('revision', { params: { id: 'rv_b' } }), /8 月 18 日 → 6 月 5 日/); book.ok(thought({ date: DAY }) && { ...thought(), id: 'dn_a' }, 'c'); assert.match(story(), /当时 2025 年报每股收益/);
});
test('J4-04 两台的理由并到同一笔以后，各自都能撤、能恢复；后来又改过的仍从最近的撤起', async () => {
  for (const [make, side] of [[buy, 'mine'], [buy, 'theirs'], [put, 'mine'], [put, 'theirs']]) {
    const { one, two } = await pair(); await one.submit(make({ whyText: '甲' })); const own = await two.submit(make({ whyText: '乙' })); const gone = two.book().decisions[0]; const dead = await two.ledger.undo(two.book().revisions.at(-1).id); assert.ok(dead.ok, '先撤掉，让它不在账上'); await check(one); const status = await check(two, 'conflict'); await two.sync.resolve({ [status.conflicts[0].key]: side }); await check(one); equal(one, two);
    const cash = one.book().currentCashCny; const back = await one.ledger.undo(dead.revision.id); assert.ok(back.ok, JSON.stringify(back.problem)); await check(one); await check(two); equal(one, two); const links = new Set(two.book().decisions.map((item) => item.link.id)); assert.equal(links.size, 1, '撤掉时换过那笔，恢复以后也跟得上'); assert.ok(own); assert.equal(two.book().currentCashCny, cash); assert.equal(two.view().decisions.length, 2);
    await one.submit({ kind: 'decision', id: gone.id, values: { tag: '', text: '又改了' } }); assert.equal(one.ledger.canUndo(back.revision.id), false); assert.equal((await one.ledger.undo(back.revision.id)).problem.code, 'later-change');
  }
});
test('J4-04 整改以前已经合过、历史里还跟着旧编号的账本：再同步一次就对上，能撤能恢复', async () => {
  const { one, two } = await pair(); await one.submit(buy({ whyText: '甲' })); await two.submit(buy({ whyText: '乙' })); await check(one); const status = await check(two, 'conflict'); await two.sync.resolve({ [status.conflicts[0].key]: 'mine' }); await check(one); equal(one, two);
  const old = copy(one.book()); const id = old.decisions[0].id; old.revisions.filter((item) => item.recordId === id).forEach((item) => { item.after.link.id = 'tr_gone'; }); const more = (text, op) => plan(old, thought({ text }), { market, today: at(DAY), op }).snapshot;
  const { snapshot } = mergeBooks(old, more('这台另写的', 'x'), more('那台另写的', 'z'), { market, today: at(DAY) }); const past = snapshot.revisions.find((item) => item.recordId === id); assert.equal(past.after.link.id, snapshot.decisions.find((item) => item.id === id).link.id); assert.ok(plan(snapshot, { kind: 'undo', id: past.id }, { market, today: at(DAY), op: 'y' }).ok);
});

/* ── 时间线 ── */
test('时间线：判断、买卖、期权和披露过的财报按日子排；没确认的财报和还没到的不排，不知道披露日的另列', () => {
  const book = desk({ day: '2026-03-01' }); book.ok(thought({ date: '2026-03-01', text: '先看着' }), 'a'); book.now.day = DAY; book.ok(buy({ date: '2026-04-10', whyTag: 'income' }), 'b');
  const event = (reportDate, reportType, fiscalPeriodEnd, dateStatus = 'confirmed') => ({ symbol: CMB, reportDate, reportType, fiscalPeriodEnd, dateStatus }); const reports = { events: [event('2025-03-26', '年报', '2024-12-31'), event('2024-03-26', '年报', '2023-12-31'), event('2026-03-27', '年报', '2025-12-31'), event('2026-04-29', '一季报', '2026-03-31'), event('2026-08-10', '中报', '2026-06-30', 'scheduled'), event('2026-10-30', '三季报', '2026-09-30')] };
  const view = book.view(); const year = (value) => ({ year: value, eps: 5, roe: 0.13, epsGrowth: null }); const own = { ...view, options: view.options, trades: view.trades.filter((item) => item.id === 'tr_b'), business: { companies: { [CMB]: { reports: [year(2023), year(2024), year(2025)] } } } };
  assert.deepEqual(companyStory(own, CMB, { reports }).list.map((item) => [item.kind, item.date]), [['report', '2026-04-29'], ['trade', '2026-04-10'], ['report', '2026-03-27'], ['thought', '2026-03-01'], ['report', '2025-03-26']]);
  const story = companyStory(own, CMB, { reports }); assert.equal(story.list[2].figures.year, 2025); assert.equal(story.list[0].figures, null); assert.deepEqual(story.undated, []); assert.deepEqual(companyStory(own, CMB, {}).undated.map((item) => item.year), [2025]); assert.equal(filedReports(reports, HK, DAY).length, 0);
});
test('隐藏金额时，自己写的话、规则里的数和理由都不进标记', () => {
  const book = desk(); book.ok(rules({ cashFloor: '34567', core: '秘密规则' }), 'm'); book.ok(buy({ whyTag: 'price', whyText: '秘密理由' }), 'a'); book.ok(thought({ text: '秘密判断', wrong: '秘密条件' }), 'b'); const hide = { hidden: true };
  const all = [PAGES.model(book.context(hide)), PAGES.story(book.context({ ...hide, params: { symbol: CMB } })), PAGES.company(book.context({ ...hide, params: { symbol: CMB } })), ...[['model', 'im_m'], ['trade', 'tr_a'], ['decision', 'dn_a'], ['decision', 'dn_b'], ['revision', 'rv_m'], ['revision', 'rv_b']].map(([name, id]) => SHEETS[name](book.context({ ...hide, params: { id } })).body)].join('');
  assert.ok(!/秘密|34,?567|价格合适/.test(all), all.match(/.{40}(秘密|34,?567|价格合适).{20}/)?.[0]);
});

/* ── 资金去向 ── */
test('生活支出单独列，净入金和现金照旧；没记过不推算，记过的只比那几个月', () => {
  const flow = (values) => ({ kind: 'cash', values: { date: DAY, type: 'withdrawal', amountCny: '300', note: '', ...values } }); const [plain, book] = [desk(), desk()];
  plain.ok(flow(), 'a'); book.ok(flow({ use: 'living' }), 'a'); const [left, right] = [plain.view(), book.view()]; const same = (view) => JSON.stringify([view.totals, view.returns, view.history]).replaceAll(',"use":"living"', ''); assert.equal(same(right), same(left)); assert.equal(book.book.currentCashCny, plain.book.currentCashCny);
  const none = moneyUses(left, 2026); assert.deepEqual([none.livingCny, none.coverage], [null, null]); assert.match(plain.sheet('moneyUses', {}), /生活支出 没有记.*不推算/);
  assert.ok(!book.page('records').includes('资金去向') && book.page('cash', { params: { type: 'withdrawal' } }).includes('资金去向'));
  const own = { cashFlows: [{ date: '2026-07-02', signedCny: -400, use: 'living' }, { date: '2026-08-02', signedCny: -100, use: 'living' }, { date: '2026-08-03', signedCny: -50 }, { date: '2026-06-03', signedCny: 900 }], receipts: [{ date: '2026-07-09', amountCny: 200 }, { date: '2026-06-09', amountCny: 5000 }], adjustments: { calibrations: [{ date: '2026-01-02', first: true, deltaCny: null }, { date: '2026-05-02', deltaCny: -30 }] } };
  assert.deepEqual(moneyUses(own, 2026), { year: 2026, inCny: 900, outCny: 50, livingCny: 500, months: ['2026-07', '2026-08'], dividendCny: 200, coverage: 0.4, calibratedCny: -30, calibrated: 1 });
  book.ok({ ...flow({ use: '' }), id: 'cf_a' }, 'b'); assert.equal(book.book.cashFlows.find((item) => item.id === 'cf_a').use, ''); const back = desk(); back.ok(flow(), 'a'); const { revision } = back.ok({ ...flow({ use: 'living' }), id: 'cf_a' }, 'b'); back.ok({ kind: 'undo', id: revision.id }); assert.ok(!back.book.cashFlows.find((item) => item.id === 'cf_a').use);
});

/* ── 重试、备份、结算、回退 ── */
test('同一个标识再存：内容一样不多记，改过理由的认得出不同', () => {
  const book = desk(); const { revision } = book.ok(buy({ whyTag: 'price' }), 'a'); const list = book.book.revisions; const same = (values) => sameContent('trade', values, revision.after, '', revision, list);
  assert.deepEqual([same({ shares: '100', whyTag: 'price' }), same({ shares: '100', whyTag: 'income' }), same({ shares: '100', whyText: '又想了想' }), same({ shares: '100' })], [true, false, false, true]);
  const only = book.ok({ ...buy({ whyText: '只改理由' }), id: 'tr_a' }, 'b').revision; assert.ok(sameContent('trade', { whyText: '只改理由' }, only.after, '', only, book.book.revisions) && !sameContent('trade', { whyText: '别的' }, only.after, '', only, book.book.revisions));
});
test('备份再导入一字不少；后台结算不动它们；退回旧版只留在恢复包里，切回来都在', () => {
  const book = desk(); book.ok(rules(), 'm'); book.ok(buy({ whyTag: 'price' }), 'a'); book.ok(thought(), 'b'); const { status, snapshot } = readExchange(writeExchange(book.book)); assert.equal(status, 'ok'); assert.deepEqual(copy(snapshot), copy(book.book));
  const settled = settleBook(book.book, { market, today: at('2026-08-19') }).snapshot; assert.deepEqual([settled.investModels, settled.decisions], [book.book.investModels, book.book.decisions]);
  const env = { market, today: at(DAY) }; const out = rollBack({ ledger: writeExchange(book.book), original: NORMAL }, env); assert.ok(out.ok, JSON.stringify([out.reason, out.problems, out.must])); assert.ok(!('decisions' in JSON.parse(out.restored)) && !('investModels' in JSON.parse(out.restored))); assert.equal(out.kept.filter((item) => ['investModels', 'decisions'].includes(item.family)).length, 3);
  const back = comeBack({ pack: out.pack, unchanged: true }, env); assert.ok(back.ok, back.reason); assert.deepEqual([back.snapshot.investModels.length, back.snapshot.decisions.length, back.snapshot.trades.length], [1, 2, book.book.trades.length]);
});

/* ── 两台设备 ── */
test('两台各写各的：模型和判断都留着，不用选；写得一样的只留先写的一条', async () => {
  const { one, two } = await pair(); await one.submit(rules({ stockMax: '10' })); await two.submit(rules({ stockMax: '12' })); await one.submit(thought()); await two.submit(thought({ text: '另一个看法' })); await check(one); await check(two); await check(one); equal(one, two); assert.deepEqual([one.book().investModels.length, one.book().decisions.length], [2, 2]);
  await one.submit(thought({ text: '同一句' })); await two.submit(thought({ text: '同一句' })); const first = one.book().decisions.find((item) => item.text === '同一句').id; await check(one); await check(two); await check(one); equal(one, two); assert.deepEqual(one.book().decisions.filter((item) => item.text === '同一句').map((item) => item.id), [first]);
});
test('一台改理由、一台改那笔的价格：都留着。两台改同一条判断才问，选哪边就是哪边的话', async () => {
  const { one, two } = await pair(); const trade = await one.submit(buy({ whyTag: 'price' })); const note = await one.submit(thought()); await check(one); await check(two); const id = two.book().decisions.find((item) => item.link).id;
  await one.submit({ ...buy({ price: '41' }), id: trade.recordId }); await two.submit({ kind: 'decision', id, values: { tag: 'income', text: '' } }); await check(one); await check(two); await check(one); equal(one, two); assert.deepEqual([one.book().trades.find((item) => item.id === trade.recordId).price, one.book().decisions.find((item) => item.id === id).tag], [41, 'income']);
  await one.submit({ ...thought({ text: '甲改的' }), id: note.recordId }); await two.submit({ ...thought({ text: '乙改的' }), id: note.recordId }); await check(one); const status = await check(two, 'conflict'); assert.equal(status.conflicts.length, 1); await two.sync.resolve({ [status.conflicts[0].key]: 'theirs' }); await check(one); equal(one, two); assert.equal(two.book().decisions.find((item) => item.id === note.recordId).text, '甲改的');
});
test('两台各记了同一笔买入、各写了理由：认定是一笔以后，两边的理由都跟着留下的那笔', async () => {
  const { one, two } = await pair(); await one.submit(buy({ whyTag: 'price' })); await two.submit(buy({ whyText: '另一台写的' })); await check(one); const status = await check(two, 'conflict'); assert.equal(status.conflicts.length, 1);
  await two.sync.resolve({ [status.conflicts[0].key]: 'theirs' }); await check(one); equal(one, two); const kept = one.book().trades[0].id; assert.deepEqual([...new Set(one.book().decisions.map((item) => item.link.id))], [one.book().trades.find((item) => item.symbol === CMB && item.date === DAY).id]); assert.equal(one.view().decisions.length, 2); assert.ok(kept);
});
test('一台删了判断：另一台没动就跟着删，旧副本带不回来；从没见过它的账本也合得上', async () => {
  const { one, two } = await pair(); const note = await one.submit(thought()); await check(one); await check(two); const old = copy(two.book()); assert.ok((await one.ledger.remove('decisions', note.recordId)).ok); await check(one); await check(two); equal(one, two); assert.deepEqual(two.book().decisions, []);
  const merged = mergeBooks(null, old, one.book(), { market, today: at(DAY) }); assert.deepEqual(merged.snapshot?.decisions, [], JSON.stringify(merged.conflicts || merged.stuck)); assert.ok(previewOf(merged.snapshot, { market, today: at(DAY) }).totals); assert.ok(newOperation());
});
