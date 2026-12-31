import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

globalThis.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

const { applySnapshot, createDemoSnapshot, buildPortfolioSnapshot } = await import('../src/state.js');
const { settlePortfolio } = await import('../scripts/settle_private_portfolio.mjs');

const TODAY = '2026-11-11';

function demoPortfolio() {
  applySnapshot(createDemoSnapshot());
  const snapshot = buildPortfolioSnapshot();
  snapshot.dividendLedger = [];
  // 演示数据的年末日快照不带持仓明细，会把除息日持股冻结成 0；清掉后按「基准股数 + 交易回放」还原。
  snapshot.dailySnapshots = [];
  return JSON.parse(JSON.stringify(snapshot));
}

function market() {
  return {
    updatedAt: '2026-11-10T09:00:00Z',
    rates: { USD: 7.1, HKD: 0.91 },
    quotes: {
      '00700.HK': {
        symbol: '00700.HK', name: '腾讯控股', currency: 'HKD', price: 500, previousClose: 495,
        dividends: [{ exDate: '2026-05-15', payDate: '2026-06-01', amountPerShare: 4.5, currency: 'HKD' }]
      }
    }
  };
}

test('node settle builds the ledger from market events with frozen shares', () => {
  const { portfolio, changed, stats } = settlePortfolio(demoPortfolio(), market(), TODAY);
  assert.equal(changed, true);
  assert.equal(stats.snapshotAdded, true);
  const entry = portfolio.dividendLedger.find((item) => item.symbol === '00700.HK' && item.exDate === '2026-05-15');
  assert.ok(entry, '应为已除息事件建账');
  assert.equal(entry.confirmed, false, '自动建账不得自行确认到账');
  assert.ok(entry.shares > 0);
  assert.ok(portfolio.dailySnapshots.some((item) => item.date === TODAY));
});

test('node settle is idempotent on the same day', () => {
  const first = settlePortfolio(demoPortfolio(), market(), TODAY);
  const second = settlePortfolio(first.portfolio, market(), TODAY);
  assert.equal(second.changed, false, '同一天重复结算不应再产生变更');
  assert.equal(second.portfolio.dividendLedger.length, first.portfolio.dividendLedger.length);
});

test('node settle never recreates a dividend the user deleted', () => {
  const first = settlePortfolio(demoPortfolio(), market(), TODAY);
  const target = first.portfolio.dividendLedger.find((item) => item.symbol === '00700.HK' && item.exDate === '2026-05-15');
  const next = JSON.parse(JSON.stringify(first.portfolio));
  next.dividendLedger = next.dividendLedger.filter((item) => item.sourceId !== target.sourceId);
  next.dividendLedgerIgnored = [target.sourceId];
  const second = settlePortfolio(next, market(), TODAY);
  assert.ok(!second.portfolio.dividendLedger.some((item) => item.symbol === '00700.HK' && item.exDate === '2026-05-15'));
});

test('node settle accepts the real public market file', async () => {
  const real = JSON.parse(await readFile(new URL('../data/market.json', import.meta.url), 'utf8'));
  const { portfolio } = settlePortfolio(demoPortfolio(), real, TODAY);
  assert.ok(Array.isArray(portfolio.holdings) && portfolio.holdings.length > 0);
  assert.ok(portfolio.holdings.every((item) => typeof item.effectiveQuantity === 'number'));
});
