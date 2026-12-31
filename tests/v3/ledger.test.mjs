/* B1、B2：账本判别与读模型。样本答案为手算，见 tests/fixtures/v3/samples.mjs。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RAW_SAMPLES, SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';
import { installFixedClock, createFixedDate } from '../../src/app/fixed-clock.js';
import { inspectLedger } from '../../src/storage/ledger-inspect.js';
import { DEFAULT_HOLDINGS } from '../../src/constants.js';
import { flattenView } from '../../scripts/v3/lib/fields.mjs';

globalThis.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
let storageWrites = 0;
globalThis.localStorage = { getItem: () => null, setItem: () => { storageWrites += 1; }, removeItem: () => { storageWrites += 1; } };
const { openLedger } = await import('../../src/selectors/read-model.js');

const readSample = (sample) => {
  const restore = installFixedClock(sample.today, { frozen: true });
  try {
    const { inspection, view } = openLedger(sampleRaw(sample), { market: sample.market, today: new Date() });
    return flattenView(inspection, view);
  } finally { restore(); }
};

for (const sample of SAMPLES) {
  test(`样本 ${sample.id} 与手算答案一致`, () => {
    const fields = readSample(sample);
    Object.entries(sample.expected).forEach(([path, value]) => assert.deepEqual(fields[path], value, path));
  });
}

test('读模型从不写存储，且先后打开不同账本互不影响', () => {
  const first = readSample(SAMPLES[0]);
  SAMPLES.forEach(readSample);
  assert.deepEqual(readSample(SAMPLES[0]), first);
  assert.equal(storageWrites, 0);
});

test('删除时间与来源进入读模型，换顺序不变', () => {
  const sample = SAMPLES.find((item) => item.id === 'deleted');
  const fields = readSample(sample);
  assert.equal(fields['deletions/holdingDeletes/601006.SH/deletedAt'], '2026-07-01T02:00:00Z');
  assert.equal(fields['deletions/dividendTombstones/600900.SH|2026-06-12|0.5|CNY/incomeDate'], '2026-06-12');
  const shuffled = structuredClone(sample);
  shuffled.ledger.dividendLedgerIgnored.reverse();
  assert.deepEqual(readSample(shuffled), fields);
});

test('读不懂的原文不产生数据，也不退回模板', () => {
  for (const { id, raw, status } of RAW_SAMPLES) {
    const { inspection, view } = openLedger(raw);
    assert.equal(inspection.status, status, id);
    assert.equal(inspection.snapshot, null, id);
    assert.equal(view, null, id);
  }
  for (const raw of ['', '[]', '5', '"x"', '{}', '{"version":"5","holdings":[]}', '{"version":5}']) {
    assert.equal(inspectLedger(raw).status, 'damaged', raw);
  }
});

test('出厂模板自动结算过一天后仍能认出来，动过一笔就不再是模板', () => {
  const template = { version: 5, holdings: DEFAULT_HOLDINGS, dailySnapshots: [{ date: '2026-08-18', netCny: 1, holdings: [] }] };
  assert.equal(inspectLedger(JSON.stringify(template)).kind, 'template');
  assert.equal(inspectLedger(JSON.stringify({ ...template, currentCashCny: 0 })).kind, 'ledger');
  const edited = DEFAULT_HOLDINGS.map((item, index) => (index ? item : { ...item, updatedAt: '2026-08-18T00:00:00Z' }));
  assert.equal(inspectLedger(JSON.stringify({ ...template, holdings: edited })).kind, 'ledger');
});

test('现金为 0 与现金未填写不同', () => {
  const base = { version: 5, holdings: [] };
  assert.equal(inspectLedger(JSON.stringify({ ...base, currentCashCny: null })).kind, 'empty');
  assert.equal(inspectLedger(JSON.stringify({ ...base, currentCashCny: 0 })).kind, 'cash-only');
});

test('会被旧版悄悄丢掉的记录要报出来', () => {
  const result = inspectLedger(JSON.stringify({
    version: 4, holdings: [], trades: [{ id: 'a', date: '2026-01-01', symbol: '600900.SH', shares: 0, price: 1 }],
    cashFlows: [{ id: 'x', date: '2026-01-01', amountCny: 1 }, { id: 'x', date: '2026-01-02', amountCny: 2 }]
  }));
  assert.deepEqual(result.dropped, { trades: 1 });
  assert.deepEqual(result.issues.map((item) => item.code), ['version-old', 'rates-missing', 'records-unreadable', 'records-duplicate']);
});

test('固定时钟：日期固定、时间照走、可还原、拒绝无效日期', () => {
  const RealDate = Date;
  let ticking = new RealDate(2026, 0, 1).getTime();
  class FakeDate extends RealDate { static now() { return ticking; } }
  const Fixed = createFixedDate('2026-08-18', { RealDate: FakeDate });
  const start = Fixed.now();
  ticking += 300;
  assert.equal(Fixed.now() - start, 300);
  assert.equal(new Fixed().getDate(), 18);
  assert.equal(new Fixed('2025-02-03T00:00:00Z').toISOString(), '2025-02-03T00:00:00.000Z');
  assert.throws(() => createFixedDate('2026-02-30'));
  const restore = installFixedClock('2026-01-20');
  assert.equal(new Date().getMonth(), 0);
  restore();
  assert.equal(Date, RealDate);
});
