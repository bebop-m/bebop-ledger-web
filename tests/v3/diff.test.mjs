/* B3：对照引擎。不读 git 历史，浅克隆的 CI 也能跑；完整对照见 npm run v3:compare。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkExpected, diffFields, redactPath } from '../../scripts/v3/lib/diff.mjs';
import { originalDeletions, putKeyed, requiredNewOnly } from '../../scripts/v3/lib/fields.mjs';
import { compareRounds, probeRounds } from '../../scripts/v3/lib/rounds.mjs';
import { MUTATIONS, mutate } from '../../scripts/v3/lib/mutate.mjs';
import { SAMPLES } from '../fixtures/v3/samples.mjs';

// 旧侧没有新版字段；新侧的账本级字段必须在场，值与这里要测的规则无关
const was = { 'inspect/status': 'ok' };
const ok = { 'inspect/status': 'ok', ...Object.fromEntries(requiredNewOnly({}).map((path) => [path, null])) };

test('差一分钱、少一个字段都算未说明', () => {
  assert.equal(diffFields({ ...was, 'totals/netCny': 1 }, { ...ok, 'totals/netCny': 1.01 }).unexplained.length, 1);
  assert.equal(diffFields({ ...was, 'trades/a/shares': 1 }, ok).unexplained.length, 1);
  assert.equal(diffFields(was, { ...ok, 'trades/a/shares': 1 }).unexplained.length, 1);
  assert.equal(diffFields({ ...was, 'totals/netCny': 1 }, { ...ok, 'totals/netCny': 1 }).unexplained.length, 0);
});

test('留空只有在理由成立时才算已说明', () => {
  const blank = { ...ok, 'totals/cashCny': null };
  assert.equal(diffFields({ ...was, 'totals/cashCny': 0 }, { ...blank, 'completeness/cashKnown': false }).explained.length, 1);
  assert.equal(diffFields({ ...was, 'totals/cashCny': 5 }, { ...blank, 'completeness/cashKnown': false }).unexplained.length, 1);
  assert.equal(diffFields({ ...was, 'totals/cashCny': 0 }, { ...blank, 'completeness/cashKnown': true }).unexplained.length, 1);
  const net = { ...ok, 'totals/netCny': null, 'completeness/missingPrice': 'X', 'totals/knownNetCny': 10 };
  assert.equal(diffFields({ ...was, 'totals/netCny': 10 }, net).unexplained.length, 0);
  assert.equal(diffFields({ ...was, 'totals/netCny': 11 }, net).unexplained.length, 1);
});

test('拒绝打开只在原文确实读不懂时成立', () => {
  assert.equal(diffFields({ 'inspect/status': 'template-fallback' }, { 'inspect/status': 'damaged' }).unexplained.length, 0);
  assert.equal(diffFields({ 'inspect/status': 'ok' }, { 'inspect/status': 'absent' }).unexplained.length, 1);
});

test('手算答案不符会被指出', () => {
  assert.deepEqual(checkExpected({ a: null }, { a: 0 }), [{ path: 'a', expected: null, actual: 0 }]);
});

test('脱敏路径不带代码、日期与编号', () => {
  assert.equal(redactPath('holdings/600900.SH/shares'), 'holdings/*/shares');
  assert.equal(redactPath('trades/a/b/shares'), 'trades/*/shares');
  assert.equal(redactPath('records/trades/tr_secret'), 'records/trades/*');
  assert.equal(redactPath('payouts/600900.SH|2026-06-12|0.5|CNY/netCny'), 'payouts/*/netCny');
  assert.equal(redactPath('totals/netCny'), 'totals/netCny');
});

test('每项人为改动都确实改到了副本，且不碰样本本身', () => {
  for (const { id, sample: sampleId } of MUTATIONS) {
    const sample = SAMPLES.find((item) => item.id === sampleId);
    const before = JSON.stringify(sample.ledger);
    assert.ok(mutate(sample.ledger, id), id);
    assert.equal(JSON.stringify(sample.ledger), before, id);
  }
});

/* 旧汇总没有这家公司时，差异能不能放行只看旧侧的成交证据 */
const at = (family, symbol, values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [`${family}/${symbol}/${key}`, value]));
const proof = (values) => ({ ...was, 'positions/count': 0, ...at('evidence/positions', 'X', { omitted: true, closed: true, realizedPnlCny: 0, complete: true, someKnown: true, ...values }) });
const row = (values) => ({ ...ok, 'positions/count': 1, ...at('positions', 'X', { shares: 0, unknownCostShares: 0, costCny: 0, realizedPnlCny: 0, realizedPnlComplete: true, ...values }) });
const verdict = (before, now) => { const { explained, unexplained } = diffFields(before, now); return [[...new Set(explained.map((item) => item.rule))].sort(), unexplained.map((item) => item.path)]; };

test('清仓差异按成交证据区分保本、部分缺成本与成本未知', () => {
  assert.deepEqual(verdict(proof({}), row({})), [['closed-count', 'closed-even'], []]);
  assert.deepEqual(verdict(proof({ complete: false }), row({ realizedPnlComplete: false })), [['closed-count', 'closed-partial'], []]);
  assert.deepEqual(verdict(proof({ complete: false, someKnown: false }), row({ realizedPnlCny: null, realizedPnlComplete: false })), [['closed-count', 'closed-unknown'], []]);
});

test('新侧把保本说成未知、把未知说成 0，都不放行', () => {
  const claims = [
    [proof({}), row({ realizedPnlCny: null, realizedPnlComplete: false }), ['positions/X/realizedPnlCny', 'positions/X/realizedPnlComplete']],
    [proof({ complete: false, someKnown: false }), row({}), ['positions/X/realizedPnlCny', 'positions/X/realizedPnlComplete']],
    [proof({}), row({ costCny: 1 }), ['positions/X/costCny']],
    [proof({}), { ...ok, 'positions/count': 0 }, ['shares', 'unknownCostShares', 'costCny', 'realizedPnlCny', 'realizedPnlComplete'].map((field) => `positions/X/${field}`)]
  ];
  claims.forEach(([before, now, paths]) => assert.deepEqual(verdict(before, now)[1], paths));
  // 没有证据的多余公司一律未说明
  assert.equal(diffFields({ ...was, 'positions/count': 0 }, row({})).unexplained.length, 6);
});

const deleted = SAMPLES.find((item) => item.id === 'deleted').ledger;
const marks = (change = () => {}) => { const copy = structuredClone(deleted); change(copy); return { ...ok, ...originalDeletions(JSON.stringify(copy)) }; };

test('原文里的删除标记：每个字段单独改动或删除都报差异', () => {
  const lists = (ledger) => ({ ...ledger.recordTombstones, dividendLedgerIgnored: ledger.dividendLedgerIgnored, dividendLedgerTombstones: ledger.dividendLedgerTombstones });
  let tried = 0;
  Object.entries(lists(deleted)).forEach(([name, items]) => items.forEach((item, index) => {
    const edits = [(ledger) => lists(ledger)[name].splice(index, 1)];
    if (typeof item === 'string') edits.push((ledger) => { lists(ledger)[name][index] = 'changed'; });
    else Object.keys(item).forEach((key) => edits.push((ledger) => { lists(ledger)[name][index][key] = 'changed'; }, (ledger) => { delete lists(ledger)[name][index][key]; }));
    edits.forEach((edit) => { tried += 1; assert.ok(diffFields(marks(), marks(edit)).unexplained.length, `${name} ${index}`); });
  }));
  assert.ok(tried >= 20, String(tried));
});

test('删除标记只换先后顺序不算差异，重复的条目少一条要报', () => {
  const twice = (ledger) => { ledger.recordTombstones.holdingDeletes.push({ symbol: '601006.SH', deletedAt: '2026-07-03' }, { symbol: '601398.SH', deletedAt: '' }); };
  const reversed = (ledger) => { twice(ledger); ledger.recordTombstones.holdingDeletes.reverse(); ledger.dividendLedgerIgnored.reverse(); };
  assert.equal(diffFields(marks(twice), marks(reversed)).unexplained.length, 0);
  assert.ok(diffFields(marks(twice), marks((ledger) => { twice(ledger); ledger.recordTombstones.holdingDeletes.splice(1, 1); })).unexplained.length);
  const fields = {};
  putKeyed(fields, 'x', [{ id: 'a', v: 1 }, { id: 'a', v: 2 }], 'id');
  assert.deepEqual(fields, { 'x/count': 2, 'x/a/id': 'a', 'x/a/v': 1, 'x/a#2/id': 'a', 'x/a#2/v': 2 });
});

test('删除标记的脱敏路径不带代码、来源、编号与原文字段名', () => {
  assert.equal(redactPath('deletions/holdingDeletes/601006.SH/deletedAt'), 'deletions/holdingDeletes/*/deletedAt');
  assert.equal(redactPath('deletionsRaw/dividendLedgerTombstones/600900.SH|2026-06-12|0.5|CNY/incomeDate'), 'deletionsRaw/dividendLedgerTombstones/*/incomeDate');
  assert.equal(redactPath('deletionsRaw/tradeIds/tr/secret/id'), 'deletionsRaw/tradeIds/*/id');
  assert.equal(redactPath('deletionsRaw/holdingDeletes/601006.SH/私人备注'), 'deletionsRaw/holdingDeletes/*/其它');
  assert.equal(redactPath('deletionsRaw/私人/count'), 'deletionsRaw/其它/count');
});

test('两轮比较看全部字段：任一侧任一字段变化、多出或缺少都算不一致', () => {
  const round = () => [{ id: 'normal', before: { a: 1 }, now: { b: 36.84, c: null } }];
  assert.deepEqual(compareRounds(round(), round()), []);
  const change = (edit) => { const next = round(); edit(next[0]); return compareRounds(round(), next); };
  assert.deepEqual(change((item) => { item.now.b = 36.85; }), [{ id: 'normal', side: '新侧', path: 'b' }]);
  assert.deepEqual(change((item) => { item.before.a = 2; }), [{ id: 'normal', side: '旧侧', path: 'a' }]);
  assert.equal(change((item) => { delete item.now.c; }).length, 1);
  assert.equal(change((item) => { item.now.d = undefined; }).length, 1);
  assert.equal(compareRounds(round(), []).length, 1);
  // 键的先后不同不算差异
  assert.deepEqual(change((item) => { item.now = { c: null, b: 36.84 }; }), []);
  assert.deepEqual(probeRounds(round(), [{ id: 'normal', side: 'now', path: 'b' }, { id: 'normal', side: 'now', path: 'missing' }]).map((item) => item.found), [true, false]);
});
