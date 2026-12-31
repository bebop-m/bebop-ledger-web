import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = {
  getElementById: () => null,
  querySelectorAll: () => [],
  querySelector: () => null
};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

const stateModule = await import('../src/state.js');
const computeModule = await import('../src/compute.js');
const revenueModule = await import('../src/revenue.js');
const {
  state, applySnapshot, invalidateComputeCache, createDemoSnapshot,
  ignoreDividendLedgerEntry, buildPortfolioSnapshot
} = stateModule;
const {
  computeCashBalance, computeCashFlowRecords, computeTradeSummary, computeDividendCalendar,
  computeDividendRecords, computeIncomeSummary, computeHoldings, getBucketSummaryItems, getAnnualDividendOverview
} = computeModule;
const { settleRevenueData } = revenueModule;
const { getPendingDividendSymbols } = await import('../src/render.js');

// 与 state.js 的 formatDateLabel 一样按本地时区取日期，避免跨时区差一天。
function shiftToday(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function applyTestSnapshot(overrides = {}) {
  const snapshot = {
    version: 2,
    holdings: [{ localId: 1, symbol: 'TEST.HK', quantity: 10, bucket: 'core' }],
    quotes: { 'TEST.HK': { name: 'Test', price: 10, currency: 'HKD', dividends: [] } },
    rates: { CNY: 1, USD: 7, HKD: 1 },
    dailySnapshots: [],
    dividendLedger: [],
    cashFlows: [],
    trades: [],
    yearlyManual: [],
    yearlyArchives: [],
    yearlyHoldings: [],
    ...overrides
  };
  if (!Object.prototype.hasOwnProperty.call(overrides, 'positionOpeningDate')
    && !Object.prototype.hasOwnProperty.call(overrides, 'openingDate')) snapshot.positionOpeningDate = '2020-01-01';
  applySnapshot(snapshot);
  invalidateComputeCache();
}

test('demo records preserve buy and sell directions', () => {
  applySnapshot(createDemoSnapshot());
  const trades = computeTradeSummary();
  const cash = computeCashFlowRecords();
  assert.equal(trades.count, 6);
  assert.equal(trades.records.filter((entry) => entry.side === 'buy').length, 3);
  assert.equal(trades.records.filter((entry) => entry.side === 'sell').length, 3);
  assert.equal(trades.records.find((entry) => entry.id === 'demo_tr_6').side, 'sell');
  assert.equal(cash.count, 4);
});

test('legacy auto yearly data migrates separately from manual overrides', () => {
  applyTestSnapshot({
    yearlyManual: [
      { year: 2024, source: 'auto', dividendCny: 0, yearEndNetCny: 1000, netInflowCny: 0 },
      { year: 2025, dividendYieldRate: 0.05 }
    ]
  });
  assert.equal(state.yearlyArchives.length, 1);
  assert.equal(state.yearlyArchives[0].dividendCny, 0);
  assert.equal(state.yearlyArchives[0].yearEndNetCny, 1000);
  assert.equal(state.yearlyManual.length, 1);
  assert.equal(state.yearlyManual[0].dividendYieldRate, 0.05);
});

test('manual rates backfill amounts and related year-end value', () => {
  applyTestSnapshot({
    dailySnapshots: [
      { date: '2024-12-31', netCny: 1000, totalMarketValueCny: 1000, holdings: [], rates: { CNY: 1, USD: 7, HKD: 1 } },
      { date: '2025-12-31', netCny: 1500, totalMarketValueCny: 1500, holdings: [], rates: { CNY: 1, USD: 7, HKD: 1 } }
    ],
    yearlyManual: [{ year: 2025, dividendYieldRate: 0.05, capitalReturnRate: 0.1, netInflowCny: 0 }]
  });
  const row = computeIncomeSummary('2026-07-10').rows.find((item) => item.year === 2025);
  assert.equal(row.dividendCny, 50);
  assert.equal(row.capitalReturnCny, 100);
  assert.equal(row.yearEndNetCny, 1100);
  assert.equal(row.yearEndSource, 'derived');
});

test('late official pay date patches automatic ledger and due remains in projected total', () => {
  applyTestSnapshot({
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        dividends: [{ exDate: '2026-06-02', payDate: '', amountPerShare: 1, currency: 'HKD', source: 'yahoo' }]
      }
    },
    dailySnapshots: [{
      date: '2026-06-01', netCny: 100, totalMarketValueCny: 100,
      holdings: [{ symbol: 'TEST.HK', shares: 10, bucket: 'core' }],
      rates: { CNY: 1, USD: 7, HKD: 1 }
    }]
  });
  settleRevenueData(new Date(2026, 6, 10));
  assert.equal(state.dividendLedger[0].receiptStatus, 'due');
  let metrics = computeDividendCalendar('2026-07-10').metrics;
  // due（到账日已过但未确认）计入「即将到账」，这样 已到账 + 即将到账 恒等于 全年预计。
  assert.equal(metrics.dueCny, 10);
  assert.equal(metrics.upcomingCny, 10);
  assert.equal(metrics.projectedCny, 10);
  assert.equal(metrics.receivedCny + metrics.upcomingCny, metrics.projectedCny);

  state.quotes['TEST.HK'].dividends[0].payDate = '2026-07-08';
  settleRevenueData(new Date(2026, 6, 10));
  assert.equal(state.dividendLedger[0].payDate, '2026-07-08');

  state.dividendLedger[0].confidence = 'manual';
  state.dividendLedger[0].payDate = '2026-07-09';
  state.quotes['TEST.HK'].dividends[0].payDate = '2026-07-12';
  settleRevenueData(new Date(2026, 6, 10));
  assert.equal(state.dividendLedger[0].payDate, '2026-07-09');
});

test('a current-cash snapshot is not replayed when historical dividend records change', () => {
  applyTestSnapshot({
    currentCashCny: 1000,
    currentCashAsOfDate: '2026-07-10',
    dividendLedger: [{
      id: 'div_manual',
      sourceId: 'TEST.HK|2026-06-02|1',
      symbol: 'TEST.HK',
      exDate: '2026-06-02',
      payDate: '2026-07-08',
      receivedDate: '',
      amountPerShare: 1,
      currency: 'HKD',
      shares: 10,
      fxRate: 1,
      taxRate: 0,
      grossCny: 10,
      netCny: 10,
      bucket: 'core',
      receiptStatus: 'due',
      confidence: 'manual',
      confirmed: false
    }]
  });

  assert.equal(computeCashBalance(), 1000);
  let income = computeIncomeSummary('2026-07-10').rows.find((row) => row.year === 2026);
  assert.equal(income.dividendCny, 0);
  let item = computeDividendCalendar('2026-07-10').allDetails.find((entry) => entry.id === 'div_manual');
  assert.equal(item.status, 'due');

  state.dividendLedger[0].confirmed = true;
  state.dividendLedger[0].receivedDate = '2026-07-08';
  assert.equal(computeCashBalance(), 1000);
  income = computeIncomeSummary('2026-07-10').rows.find((row) => row.year === 2026);
  assert.equal(income.dividendCny, 10);
  item = computeDividendCalendar('2026-07-10').allDetails.find((entry) => entry.id === 'div_manual');
  assert.equal(item.status, 'received');
});

test('cash balance applies deposits, withdrawals, trade direction, fees and confirmed dividends', () => {
  applyTestSnapshot({
    openingDate: '2026-01-01',
    openingCashCny: 100,
    cashFlows: [
      { id: 'deposit', date: '2026-02-01', amountCny: 50, type: 'deposit' },
      { id: 'withdrawal', date: '2026-02-02', amountCny: 20, type: 'withdrawal' }
    ],
    trades: [
      { id: 'buy', date: '2026-03-01', symbol: 'TEST.HK', side: 'buy', shares: 10, price: 20, currency: 'CNY', fxRate: 1, feeCny: 5, bucket: 'core' },
      { id: 'sell', date: '2026-04-01', symbol: 'TEST.HK', side: 'sell', shares: 2, price: 25, currency: 'CNY', fxRate: 1, feeCny: 1, bucket: 'core' }
    ],
    dividendLedger: [{
      id: 'confirmed', sourceId: 'TEST.HK|2026-05-01|1', symbol: 'TEST.HK', exDate: '2026-05-01',
      receivedDate: '2026-05-10', amountPerShare: 1, shares: 10, currency: 'CNY', fxRate: 1,
      grossCny: 10, netCny: 10, confirmed: true, bucket: 'core'
    }]
  });
  assert.equal(computeCashBalance(), -16);
  assert.equal(state.currentCashCny, -16);
  assert.equal(state.positionOpeningDate, '2026-01-01');
  assert.equal(computeHoldings().holdings[0].quantity, 18);
});

test('future legacy cash date migrates without changing the actual holding quantity', () => {
  // 这条迁移只在“旧数据把开仓日填到了未来”时触发，日期必须相对今天算，
  // 否则写死的未来日期迟早会变成过去，测试会凭空失败。
  const futureOpeningDate = shiftToday(30);
  const tradeDate = shiftToday(-14);
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: '600519.SH', quantity: 1300, bucket: 'core' }],
    quotes: { '600519.SH': { name: '贵州茅台', price: 1400, currency: 'CNY', dividends: [] } },
    openingDate: futureOpeningDate,
    openingCashCny: -366813,
    trades: [{
      id: 'moutai-buy', date: tradeDate, symbol: '600519.SH', side: 'buy',
      shares: 100, price: 1187, currency: 'CNY', fxRate: 1, feeCny: 17.26, bucket: 'core'
    }]
  });

  const summary = computeHoldings();
  assert.equal(state.currentCashCny, -366813);
  assert.equal(state.positionOpeningDate, tradeDate);
  assert.equal(summary.holdings[0].quantity, 1400);
  assert.equal(summary.cashBalanceCny, -366813);
  assert.equal(summary.netMarketValueCny, 1593187);
});

test('direct current cash stays exact even when historical records exist', () => {
  applyTestSnapshot({
    currentCashCny: 345678.9,
    currentCashAsOfDate: '2026-07-17',
    positionOpeningDate: '2026-01-01',
    cashFlows: [{ id: 'old-deposit', date: '2026-06-01', amountCny: 50000, type: 'deposit' }],
    trades: [{ id: 'old-buy', date: '2026-06-02', symbol: 'TEST.HK', side: 'buy', shares: 2, price: 20, currency: 'CNY', fxRate: 1, feeCny: 1, bucket: 'core' }]
  });
  assert.equal(computeCashBalance(), 345678.9);
});

test('confirmed dividends appear as records without becoming duplicate cash flows', () => {
  applyTestSnapshot({
    dividendLedger: [
      {
        id: 'received', sourceId: 'TEST.HK|2026-05-01|1', symbol: 'TEST.HK', exDate: '2026-05-01',
        payDate: '2026-05-08', receivedDate: '2026-05-10', amountPerShare: 1, shares: 10,
        currency: 'CNY', fxRate: 1, grossCny: 10, netCny: 9, confirmed: true, note: '券商实收'
      },
      {
        id: 'pending', sourceId: 'TEST.HK|2026-06-01|1', symbol: 'TEST.HK', exDate: '2026-06-01',
        payDate: '2026-06-08', amountPerShare: 1, shares: 10, currency: 'CNY', fxRate: 1,
        grossCny: 10, netCny: 9, confirmed: false
      }
    ]
  });
  const dividends = computeDividendRecords();
  assert.equal(dividends.count, 1);
  assert.equal(dividends.totalCny, 9);
  assert.equal(dividends.records[0].date, '2026-05-10');
  assert.equal(dividends.records[0].name, 'Test');
  assert.equal(computeCashFlowRecords().count, 0);
});

test('bucket summaries and all three holding sorts use the same computed values', () => {
  applyTestSnapshot({
    holdings: [
      { localId: 1, symbol: 'CORE.HK', quantity: 10, bucket: 'core' },
      { localId: 2, symbol: 'INCOME.HK', quantity: 20, bucket: 'income' }
    ],
    quotes: {
      'CORE.HK': { name: 'Core', price: 10, currency: 'CNY', dividendPerShareTtm: 0.2, dividends: [] },
      'INCOME.HK': { name: 'Income', price: 5, currency: 'CNY', dividendPerShareTtm: 1, dividends: [] }
    }
  });
  let summary = computeHoldings();
  const buckets = getBucketSummaryItems(summary.holdings);
  assert.deepEqual(buckets.map((item) => [item.key, item.marketValueCny, item.totalDividendCny, item.averageYield]), [
    ['core', 100, 2, 0.02],
    ['income', 100, 20, 0.2]
  ]);

  state.sortField = 'effectiveYield'; state.sortDirection = 'desc'; invalidateComputeCache();
  assert.equal(computeHoldings().holdings[0].symbol, 'INCOME.HK');
  state.sortField = 'netAnnualDividendCny'; state.sortDirection = 'asc'; invalidateComputeCache();
  assert.equal(computeHoldings().holdings[0].symbol, 'CORE.HK');
  state.sortField = 'marketValueCny'; state.sortDirection = 'desc'; invalidateComputeCache();
  summary = computeHoldings();
  assert.equal(summary.holdings.length, 2);
});

test('annual dividend overview reports expected cashflow and progress', () => {
  const overview = getAnnualDividendOverview({ metrics: { projectedCny: 120, receivedCny: 45 } });
  assert.deepEqual(overview, {
    projectedCny: 120,
    receivedCny: 45,
    receivedRatio: 0.375
  });
});

test('an all-cash year overwrites the current holdings snapshot with an empty list', () => {
  applyTestSnapshot();
  settleRevenueData(new Date(2026, 6, 10));
  assert.equal(state.yearlyHoldings[0].holdings.length, 1);
  state.holdings[0].quantity = 0;
  invalidateComputeCache();
  settleRevenueData(new Date(2026, 7, 1));
  const entry = state.yearlyHoldings.find((item) => item.year === 2026);
  assert.equal(entry.totalMarketValueCny, 0);
  assert.deepEqual(entry.holdings, []);
});

test('dividend yield derives from manual capital pair when prior year-end is missing', () => {
  // 没有 2024 年末净值：股息率的分母用手填「资金收益 + 收益率」反推的年初净值。
  applyTestSnapshot({
    yearlyManual: [{ year: 2025, dividendCny: 7000, capitalReturnCny: 12000, capitalReturnRate: 0.06, yearEndNetCny: 228500 }]
  });
  const row = computeIncomeSummary('2026-07-10').rows.find((item) => item.year === 2025);
  assert.equal(row.dividendYieldRate, 7000 / (12000 / 0.06));
  assert.equal(row.capitalReturnCny, 12000);
  assert.equal(row.capitalReturnRate, 0.06);
});

test('删除的股息不会被自动结算重建，且跨端 sourceId 格式都能挡住', () => {
  const seed = () => {
    applyTestSnapshot({
      holdings: [{ localId: 1, symbol: 'TEST.HK', quantity: 10, bucket: 'income' }],
      quotes: {
        'TEST.HK': {
          name: 'Test', price: 10, currency: 'HKD',
          dividends: [{ exDate: '2026-06-02', payDate: '2026-06-20', amountPerShare: 1, currency: 'HKD', source: 'yahoo' }]
        }
      }
    });
  };

  seed();
  settleRevenueData(new Date(2026, 6, 10));
  assert.equal(state.dividendLedger.length, 1);
  const sourceId = state.dividendLedger[0].sourceId;

  ignoreDividendLedgerEntry(sourceId);
  assert.equal(state.dividendLedger.length, 0);
  settleRevenueData(new Date(2026, 6, 11));
  assert.equal(state.dividendLedger.length, 0, '删除后不得被结算重建');

  // 忽略名单必须随快照同步，否则换设备/云端回灌后又会复活
  assert.ok(buildPortfolioSnapshot().dividendLedgerIgnored.includes(sourceId));

  /* 结算脚本(Python)拼整数金额得到 "1.0"，前端得到 "1"。
     名单里存的若是另一端的写法，也必须挡得住。 */
  seed();
  settleRevenueData(new Date(2026, 6, 10));
  state.dividendLedger = [];
  state.dividendLedgerIgnored = ['TEST.HK|2026-06-02|1.0|HKD'];
  invalidateComputeCache();
  settleRevenueData(new Date(2026, 6, 12));
  assert.equal(state.dividendLedger.length, 0, '跨端 sourceId 格式也必须匹配');
});

test('交易起点之前的股息不再按当前持仓倒推，以后年份仍可正常入账', () => {
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: '01023.HK', quantity: 300000, bucket: 'income' }],
    quotes: {
      '01023.HK': {
        name: '时代集团控股', price: 1, currency: 'HKD',
        dividends: [{ exDate: '2026-03-26', payDate: '2026-04-27', amountPerShare: 0.02, currency: 'HKD', source: 'yahoo' }]
      }
    },
    rates: { CNY: 1, USD: 7, HKD: 0.9 },
    positionOpeningDate: '2026-04-01'
  });
  settleRevenueData(new Date(2026, 6, 21));
  const fake = state.dividendLedger.find((entry) => entry.exDate === '2026-03-26');
  assert.equal(fake, undefined, '交易起点之前不得用当前持仓倒推历史股息');

  for (const [exDate, payDate, year] of [
    ['2027-03-25', '2027-04-26', 2027],
    ['2028-03-24', '2028-04-25', 2028]
  ]) {
    state.quotes['01023.HK'].dividends.push({ exDate, payDate, amountPerShare: 0.02, currency: 'HKD', source: 'yahoo' });
    invalidateComputeCache();
    settleRevenueData(new Date(year, 5, 1));
    assert.ok(
      state.dividendLedger.some((entry) => entry.exDate === exDate),
      `${year} 年同期派息应按已知持仓正常入账`
    );
  }
  assert.deepEqual(state.dividendLedgerIgnored, [], '无需为系统生成的假历史记录建立墓碑');
});

test('数据源小幅修订金额后，已删除的股息不会复活，但不影响以后年份', () => {
  /* 墓碑按「股票 + 除息日」匹配而非完整 sourceId：
     金额被数据源改一点（1 → 1.01）就会让完整 ID 变样，删掉的记录随即复活。 */
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: 'TEST.HK', quantity: 10, bucket: 'income' }],
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        dividends: [{ exDate: '2026-06-02', payDate: '2026-06-20', amountPerShare: 1, currency: 'HKD', source: 'yahoo' }]
      }
    }
  });
  settleRevenueData(new Date(2026, 6, 10));
  ignoreDividendLedgerEntry(state.dividendLedger[0].sourceId);

  for (const amount of [1.01, 0.98, 1.5]) {
    state.quotes['TEST.HK'].dividends[0].amountPerShare = amount;
    invalidateComputeCache();
    settleRevenueData(new Date(2026, 6, 11));
    assert.equal(state.dividendLedger.length, 0, `金额修订为 ${amount} 后不应复活`);
  }

  state.quotes['TEST.HK'].dividends.push({ exDate: '2027-06-02', payDate: '2027-06-20', amountPerShare: 1, currency: 'HKD', source: 'yahoo' });
  invalidateComputeCache();
  settleRevenueData(new Date(2027, 6, 1));
  assert.ok(state.dividendLedger.some((e) => e.exDate === '2027-06-02'), '以后年份的同期派息必须照常入账');
});

test('月份详情的已到账/待核对/即将到账互不重叠，相加等于当月合计', () => {
  // upcomingCny 已含 dueCny，展示时若不扣减，同一笔钱会在两栏各出现一次。
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: 'TEST.HK', quantity: 10, bucket: 'income' }],
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        dividends: [{ exDate: '2026-07-02', payDate: '2026-07-05', amountPerShare: 1, currency: 'HKD', source: 'yahoo' }]
      }
    }
  });
  settleRevenueData(new Date(2026, 6, 21));
  const item = computeDividendCalendar('2026-07-21', 'all').months[6];
  assert.ok(item.dueCny > 0, '应先构造出一笔待核对');
  const restUpcoming = Math.max(0, item.upcomingCny - item.dueCny);
  assert.equal(item.receivedCny + item.dueCny + restUpcoming, item.totalCny);
});

test('台账里混有结算脚本格式的 sourceId 时，前端不会重复追加同一笔派息', () => {
  /* 结算脚本把整数金额拼成 "1.0"，前端拼成 "1"。台账由两端共同写入，
     若按原字符串比对，前端会认不出脚本写的那条，再追加一条，导致重复计账。 */
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: 'TEST.HK', quantity: 10, bucket: 'income' }],
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        dividends: [{ exDate: '2026-06-02', payDate: '2026-06-20', amountPerShare: 1, currency: 'HKD', source: 'yahoo' }]
      }
    },
    dividendLedger: [{
      id: 'div_x', sourceId: 'TEST.HK|2026-06-02|1.0|HKD', symbol: 'TEST.HK',
      exDate: '2026-06-02', payDate: '2026-06-20', amountPerShare: 1, currency: 'HKD',
      shares: 10, sharesSource: 'manual', fxRate: 1, taxRate: 0, grossCny: 10, netCny: 10,
      bucket: 'income', receiptStatus: 'received', confidence: 'manual', confirmed: true
    }]
  });
  settleRevenueData(new Date(2026, 6, 10));
  assert.equal(state.dividendLedger.length, 1, '不得因 ID 写法不同而重复追加');
  assert.equal(state.dividendLedger[0].sourceId, 'TEST.HK|2026-06-02|1.0|HKD', '应保留已存储的 sourceId');
});

/* 逐股行名称后的 4px 金点：UI 上造不出正向用例（事件只能由账本记录或行情机器人产出，
   真实数据常年只有 forecast），所以在这里把规则钉死，防止改渲染时把它悄悄改没。 */
test('holding gold dot lights up only for live dividend events', () => {
  const TODAY = '2026-07-10';

  // 在途（payDate 未到、未确认）→ 点亮
  applyTestSnapshot({
    dividendLedger: [{
      id: 'div_pending', sourceId: 'TEST.HK|2026-07-20|1|HKD', symbol: 'TEST.HK',
      exDate: '2026-07-20', payDate: '2026-08-01', amountPerShare: 1, currency: 'HKD',
      shares: 10, fxRate: 1, taxRate: 0, grossCny: 10, netCny: 10,
      bucket: 'core', receiptStatus: 'pending', confidence: 'manual', confirmed: false
    }]
  });
  assert.equal(computeDividendCalendar(TODAY).allDetails.find((e) => e.id === 'div_pending').status, 'pending');
  assert.ok(getPendingDividendSymbols(TODAY).has('TEST.HK'), '在途股息应点亮金点');

  // 待核对（payDate 已过但没勾确认）→ 也点亮
  state.dividendLedger[0].payDate = '2026-07-08';
  invalidateComputeCache();
  assert.equal(computeDividendCalendar(TODAY).allDetails.find((e) => e.id === 'div_pending').status, 'due');
  assert.ok(getPendingDividendSymbols(TODAY).has('TEST.HK'), '待核对股息应点亮金点');

  // 已确认到账 → 熄灭
  state.dividendLedger[0].confirmed = true;
  state.dividendLedger[0].receivedDate = '2026-07-08';
  invalidateComputeCache();
  assert.equal(computeDividendCalendar(TODAY).allDetails.find((e) => e.id === 'div_pending').status, 'received');
  assert.ok(!getPendingDividendSymbols(TODAY).has('TEST.HK'), '已到账不该再点亮');

  // 已公告未除息（行情机器人写进 quotes 的主路径）→ 点亮
  applyTestSnapshot({
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        dividends: [{ exDate: '2026-08-15', payDate: '2026-09-01', amountPerShare: 1, currency: 'HKD', status: 'announced' }]
      }
    }
  });
  assert.ok(
    computeDividendCalendar(TODAY).allDetails.some((e) => e.symbol === 'TEST.HK' && e.status === 'announced'),
    '公告事件应进日历'
  );
  assert.ok(getPendingDividendSymbols(TODAY).has('TEST.HK'), '已公告未除息应点亮金点');

  // 只有节奏预估（forecast）→ 不点亮
  applyTestSnapshot({
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        dividends: [{ exDate: '2025-09-15', payDate: '2025-10-01', amountPerShare: 1, currency: 'HKD' }]
      }
    }
  });
  const forecastOnly = computeDividendCalendar(TODAY).allDetails.filter((e) => e.symbol === 'TEST.HK');
  assert.ok(forecastOnly.length > 0 && forecastOnly.every((e) => e.status === 'forecast'), '此例应只剩预估条目');
  assert.ok(!getPendingDividendSymbols(TODAY).has('TEST.HK'), '节奏预估不该点亮金点');
});

test('normalizeSymbol：转债归市与显式后缀', async () => {
  const { normalizeSymbol } = await import('../src/utils.js');
  // 沪市可转债/可交换债 11x → .SH（此前被 ^[569] 规则错归深市）
  assert.equal(normalizeSymbol('110043'), '110043.SH');
  assert.equal(normalizeSymbol('113050'), '113050.SH');
  assert.equal(normalizeSymbol('118000'), '118000.SH');
  // 深市转债 12x → .SZ
  assert.equal(normalizeSymbol('123123'), '123123.SZ');
  assert.equal(normalizeSymbol('127045'), '127045.SZ');
  // 显式后缀是兜底自救通道，不得被覆写
  assert.equal(normalizeSymbol('110043.SH'), '110043.SH');
  assert.equal(normalizeSymbol('123123.sz'), '123123.SZ');
  // 既有归市回归不变
  assert.equal(normalizeSymbol('600519'), '600519.SH');
  assert.equal(normalizeSymbol('000651'), '000651.SZ');
  assert.equal(normalizeSymbol('510300'), '510300.SH');
  assert.equal(normalizeSymbol('900948'), '900948.SH');
  assert.equal(normalizeSymbol('300750'), '300750.SZ');
  assert.equal(normalizeSymbol('00700'), '00700.HK');
});

test('股息日历回看模式：已结年份不掺节奏预估，月份全为过去时', () => {
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: 'TEST.HK', quantity: 10, bucket: 'core' }],
    quotes: {
      'TEST.HK': {
        name: 'Test', price: 10, currency: 'HKD',
        // 往年节奏：实时模式下会据此生成 forecast 条目
        dividends: [{ exDate: '2024-06-02', payDate: '2024-06-20', amountPerShare: 1, currency: 'HKD' }],
        dividendPerShareTtm: 1
      }
    },
    dividendLedger: [{
      id: 'div_2025', sourceId: 'TEST.HK|2025-06-02|1|HKD', symbol: 'TEST.HK',
      exDate: '2025-06-02', payDate: '2025-06-20', amountPerShare: 1, currency: 'HKD',
      shares: 10, fxRate: 1, taxRate: 0, grossCny: 10, netCny: 10,
      bucket: 'core', receiptStatus: 'received', confidence: 'manual', confirmed: true
    }]
  });
  const model = computeDividendCalendar('2025-12-31', 'all', { closedYear: true });
  assert.equal(model.year, 2025);
  assert.ok(model.allDetails.length > 0, '该年确认过的台账条目应在列');
  assert.ok(model.allDetails.every((entry) => !entry.isForecast), '已结年份不该出现节奏预估');
  assert.equal(model.metrics.forecastCny, 0);
  assert.ok(model.months.every((item) => item.phase === 'past'), '已结年份 12 个月都是过去时');
  assert.equal(model.months[5].receivedCny, 10, '6 月应落着那笔已确认股息');
});

test('沪市申购代码：识别为独立类别，不当成未识别A股', async () => {
  const { isShSubscriptionSymbol, inferQuoteFromMap, normalizeSymbol } = await import('../src/utils.js');
  // 7 开头六位是发行阶段的临时代码（新股 780/787、转债 733/754/783 等），归沪市
  assert.equal(normalizeSymbol('783044'), '783044.SH');
  assert.ok(isShSubscriptionSymbol('783044'));
  assert.ok(isShSubscriptionSymbol('754063.SH'));
  assert.ok(!isShSubscriptionSymbol('113044'), '上市代码不是申购代码');
  assert.ok(!isShSubscriptionSymbol('600519'));
  // 兜底名称点明身份
  assert.equal(inferQuoteFromMap('783044.SH', {}).name, '申购代码');
});

test('启动清扫孤儿持仓：只清 0 股且名下无交易无股息的空壳', async () => {
  const { pruneOrphanHoldings } = stateModule;
  applyTestSnapshot({
    holdings: [
      { localId: 1, symbol: '733642.SZ', quantity: 0, bucket: 'income' },   // 纯孤儿：该清
      { localId: 2, symbol: '733642.SH', quantity: 0, bucket: 'income' },   // 有交易：留
      { localId: 3, symbol: '600519.SH', quantity: 0, bucket: 'core' },     // 有股息记录：留
      { localId: 4, symbol: '00700.HK', quantity: 100, bucket: 'core' }     // 有基准股：留
    ],
    trades: [
      { id: 't1', date: '2026-08-11', symbol: '733642.SH', side: 'buy', shares: 10, price: 100, currency: 'CNY', fxRate: 1, feeCny: 0, bucket: 'income' }
    ],
    dividendLedger: [
      { sourceId: '600519.SH|2026-06-26|cash', symbol: '600519.SH', exDate: '2026-06-26', payDate: '2026-06-26', amountPerShare: 30, currency: 'CNY', shares: 100, confirmed: true }
    ]
  });
  const pruned = pruneOrphanHoldings();
  assert.equal(pruned, 1);
  const symbols = state.holdings.map((h) => h.symbol);
  assert.ok(!symbols.includes('733642.SZ'), '纯孤儿应被清掉');
  assert.ok(symbols.includes('733642.SH') && symbols.includes('600519.SH') && symbols.includes('00700.HK'), '其余三类都不该动');
  assert.ok(state.recordTombstones.holdingSymbols.includes('733642.SZ'), '清掉的要写墓碑跨端同步');
  assert.equal(pruneOrphanHoldings(), 0, '再跑一遍应无事可做');
});

test('启动自愈：忽略名单里的派息行被清出台账，已确认/手动的不动', () => {
  const { pruneIgnoredDividendLedgerRows } = stateModule;
  const phantom = { sourceId: '00777.HK|2026-06-04|0.5|HKD', symbol: '00777.HK', exDate: '2026-06-04', payDate: '2026-07-31', amountPerShare: 0.5, currency: 'HKD', shares: 25000, fxRate: 0.87, taxRate: 0, grossCny: 10875, netCny: 10875, confirmed: false, confidence: 'estimated' };
  const confirmedRow = { sourceId: 'TEST.HK|2026-05-01|1|HKD', symbol: 'TEST.HK', exDate: '2026-05-01', payDate: '2026-05-20', amountPerShare: 1, currency: 'HKD', shares: 10, fxRate: 1, taxRate: 0, grossCny: 10, netCny: 10, confirmed: true, confidence: 'manual', receivedDate: '2026-05-20' };
  const unrelated = { sourceId: 'TEST.HK|2026-06-15|2|HKD', symbol: 'TEST.HK', exDate: '2026-06-15', payDate: '2026-07-01', amountPerShare: 2, currency: 'HKD', shares: 10, fxRate: 1, taxRate: 0, grossCny: 20, netCny: 20, confirmed: false, confidence: 'estimated' };
  applyTestSnapshot({
    dividendLedger: [phantom, confirmedRow, unrelated],
    // 金额被修订过（0.5 vs 0.55）也要能挡住：忽略键只取 标的+除息日
    dividendLedgerIgnored: ['00777.HK|2026-06-04|0.55|HKD', 'TEST.HK|2026-05-01|1|HKD']
  });
  const pruned = pruneIgnoredDividendLedgerRows();
  assert.equal(pruned, 1, '只清未确认的幻影行');
  const ids = state.dividendLedger.map((e) => e.sourceId);
  assert.ok(!ids.includes('00777.HK|2026-06-04|0.5|HKD'), '幻影行应被清掉');
  assert.ok(ids.includes('TEST.HK|2026-05-01|1|HKD'), '已确认的真金到账不能动');
  assert.ok(ids.includes('TEST.HK|2026-06-15|2|HKD'), '无关行不能动');
});

test('云同步合并应用股息墓碑：本地删掉的行不被云端旧快照复活', async () => {
  const { mergePortfolioSnapshots } = await import('../src/sync.js');
  const phantom = { sourceId: '00777.HK|2026-06-04|0.5|HKD', symbol: '00777.HK', exDate: '2026-06-04', payDate: '2026-07-31', amountPerShare: 0.5, currency: 'HKD', shares: 25000, fxRate: 0.87, taxRate: 0, grossCny: 10875, netCny: 10875, confirmed: false, confidence: 'estimated', updatedAt: '2026-07-31T05:04:38Z' };
  const remote = { type: 'portfolio-snapshot', version: 5, holdings: [], dividendLedger: [phantom], trades: [], cashFlows: [], dividendLedgerIgnored: [], dividendLedgerTombstones: [] };
  const local = { type: 'portfolio-snapshot', version: 5, holdings: [], dividendLedger: [], trades: [], cashFlows: [],
    dividendLedgerIgnored: ['00777.HK|2026-06-04|0.5|HKD'],
    dividendLedgerTombstones: [{ sourceId: '00777.HK|2026-06-04|0.5|HKD', incomeDate: '2026-07-31' }] };
  const merged = mergePortfolioSnapshots(remote, local);
  assert.equal(merged.dividendLedger.length, 0, '云端旧快照里的已删行不得进合并结果');
  assert.ok(merged.dividendLedgerIgnored.includes('00777.HK|2026-06-04|0.5|HKD'), '忽略名单要保留');
});

test('打新迁移：旧 isIpo 交易转成独立台账，现金与股数不受影响', () => {
  const { migrateIpoTradesToRounds } = stateModule;
  const { computeIpoRounds } = computeModule;
  applyTestSnapshot({
    holdings: [{ localId: 1, symbol: '733642.SH', quantity: 0, bucket: 'income' }],
    currentCashCny: 50000,
    currentCashAsOfDate: '2026-01-01',
    trades: [
      // 用户当时录的打新买入：备注是中文名，迁移后应成为台账里的名称
      { id: 'tr_a', date: '2026-08-11', symbol: '733642.SH', side: 'buy', shares: 10, price: 100, currency: 'CNY', fxRate: 1, feeCny: 0, bucket: 'income', isIpo: true, note: '长鑫科技', cashTrackedCny: -1000 },
      // 普通交易不该被卷进来
      { id: 'tr_b', date: '2026-07-02', symbol: '600519.SH', side: 'buy', shares: 10, price: 1500, currency: 'CNY', fxRate: 1, feeCny: 0, bucket: 'core', cashTrackedCny: -15000 }
    ]
  });
  const cashBefore = state.currentCashCny;
  assert.equal(migrateIpoTradesToRounds(), 1);
  assert.equal(state.currentCashCny, cashBefore, '迁移不得改动现金余额（cashTrackedCny 原样平移）');
  assert.equal(state.trades.length, 1, '打新那笔应从 trades 里移走');
  assert.equal(state.trades[0].id, 'tr_b', '普通交易原样保留');
  assert.ok(state.recordTombstones.tradeIds.includes('tr_a'), '原交易要写墓碑，否则云端旧快照会把它并回来');
  const rounds = computeIpoRounds().rounds;
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].name, '长鑫科技');
  assert.equal(rounds[0].shares, 10);
  assert.equal(rounds[0].costPerShare, 100);
  assert.equal(rounds[0].remainingCostCny, 1000, '未卖出前整轮都在途');
  assert.equal(rounds[0].cashTrackedCny, -1000);
  assert.equal(migrateIpoTradesToRounds(), 0, '迁移必须幂等');
});

test('打新迁移：买入与卖出成对时合成一轮，收益按卖出算', () => {
  const { migrateIpoTradesToRounds } = stateModule;
  const { computeIpoRounds, computeIpoYearSummary } = computeModule;
  applyTestSnapshot({
    holdings: [],
    trades: [
      { id: 'tr_buy', date: '2026-08-03', symbol: '113050.SH', side: 'buy', shares: 10, price: 100, currency: 'CNY', fxRate: 1, feeCny: 0, bucket: 'income', isIpo: true, note: '南银转债' },
      { id: 'tr_sell', date: '2026-08-06', symbol: '113050.SH', side: 'sell', shares: 10, price: 130, currency: 'CNY', fxRate: 1, feeCny: 0, bucket: 'income', isIpo: true }
    ]
  });
  assert.equal(migrateIpoTradesToRounds(), 1);
  const round = computeIpoRounds().rounds[0];
  assert.equal(round.sells.length, 1);
  assert.equal(round.remainingShares, 0, '卖光即一轮结束');
  assert.equal(round.isOpen, false);
  assert.equal(round.realizedPnlCny, 300);
  assert.equal(computeIpoYearSummary(2026).realizedPnlCny, 300);
  assert.equal(computeIpoRounds().inTransitCostCny, 0, '结束的轮不再计在途');
});

test('云同步合并打新台账：墓碑生效，不被云端旧快照复活', async () => {
  const { mergePortfolioSnapshots } = await import('../src/sync.js');
  const round = { id: 'ipo_1', name: '长鑫科技', buyDate: '2026-08-11', shares: 10, costPerShare: 100, sells: [], updatedAt: '2026-08-11T00:00:00Z' };
  const kept = { id: 'ipo_2', name: '某某转债', buyDate: '2026-08-01', shares: 10, costPerShare: 100, sells: [], updatedAt: '2026-08-01T00:00:00Z' };
  const remote = { type: 'portfolio-snapshot', version: 5, holdings: [], trades: [], cashFlows: [], dividendLedger: [], ipoRounds: [round, kept], recordTombstones: {} };
  const local = { type: 'portfolio-snapshot', version: 5, holdings: [], trades: [], cashFlows: [], dividendLedger: [], ipoRounds: [kept],
    recordTombstones: { ipoRoundIds: ['ipo_1'] } };
  const merged = mergePortfolioSnapshots(remote, local);
  assert.deepEqual(merged.ipoRounds.map((item) => item.id), ['ipo_2'], '删掉的那轮不得被并回来');
  assert.ok(merged.recordTombstones.ipoRoundIds.includes('ipo_1'), '墓碑要带进合并结果');
});
