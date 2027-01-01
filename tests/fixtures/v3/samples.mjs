/* V3 对照与预览用的脱敏样本。公司为公开代码，股数、金额、日期全部虚构。
   expected 由人按记录手算，是独立于程序的答案，改动计算代码时不得反过来改它迁就输出。
   键名与 scripts/v3/lib/fields.mjs 的字段清单一致。 */

const CNY = { CNY: 1, USD: 7.128, HKD: 0.9146 };

const quote = (symbol, name, price, previousClose, dividendPerShareTtm = 0, dividends = []) => ({
  symbol, name, price, previousClose, dividendPerShareTtm,
  market: symbol.endsWith('.HK') ? 'HK' : 'CN', currency: symbol.endsWith('.HK') ? 'HKD' : 'CNY',
  dividendSource: 'yahoo', dividendUpdatedAt: '2026-08-17T12:00:00Z', dividends
});
const payout = (exDate, amountPerShare, extra = {}) => ({ exDate, payDate: exDate, amountPerShare, currency: 'CNY', source: 'eastmoney', ...extra });
const holding = (localId, symbol, quantity, bucket = 'core', extra = {}) => ({
  localId, symbol, quantity, bucket, accountType: 'default', taxRateOverride: '0',
  dividendPerShareTtmOverride: '', createdAt: '2026-01-01T02:00:00Z', updatedAt: '2026-01-01T02:00:00Z', ...extra
});
const trade = (id, date, symbol, side, shares, price, extra = {}) => ({
  id, date, symbol, side, shares, price, currency: 'CNY', fxRate: 1, feeCny: 0, cashTrackedCny: null,
  bucket: 'core', note: '', createdAt: `${date}T02:00:00Z`, updatedAt: `${date}T02:00:00Z`, ...extra
});
const flow = (id, date, type, amountCny, extra = {}) => ({
  id, date, type, amountCny, cashTrackedCny: null, note: '', createdAt: `${date}T02:00:00Z`, updatedAt: `${date}T02:00:00Z`, ...extra
});
const dividend = (id, symbol, exDate, amountPerShare, shares, netCny, extra = {}) => ({
  id, symbol, exDate, payDate: exDate, receivedDate: exDate, amountPerShare, shares, netCny, grossCny: netCny,
  sourceId: `${symbol}|${exDate}|${amountPerShare}|CNY`, currency: 'CNY', eventSource: 'eastmoney',
  sharesSource: 'snapshotReplay', fxRate: 1, taxRate: 0, bucket: 'core', cashTrackedCny: null,
  receiptStatus: 'received', confidence: 'confirmed', confirmed: true, note: '',
  createdAt: `${exDate}T02:00:00Z`, updatedAt: `${exDate}T02:00:00Z`, ...extra
});
const snapshot = (date, netCny, holdings = [], extra = {}) => ({
  date, netCny, totalMarketValueCny: netCny, liabilityCny: 0, cashCny: null, cashModelActive: true,
  rates: CNY, holdings: holdings.map(([symbol, shares, bucket = 'core', taxRate = 0]) => ({ symbol, shares, bucket, taxRate })), ...extra
});
const ledger = (parts) => ({
  type: 'portfolio-snapshot', version: 5, holdings: [], rates: CNY, nextId: 1, showAmounts: true, activePage: 'home',
  dividendCalendarBucket: 'all', activeDividendMonth: null, activeAnnualYear: 2026, sortField: 'marketValueCny', sortDirection: 'desc',
  legendExpanded: false, liabilityCny: 0, currentCashCny: null, currentCashAsOfDate: '', positionOpeningDate: '',
  dividendLedger: [], dailySnapshots: [], cashFlows: [], trades: [], ipoRounds: [],
  yearlyManual: [], yearlyArchives: [], yearlyHoldings: [], dividendLedgerIgnored: [], dividendLedgerTombstones: [],
  recordTombstones: { cashFlowIds: [], tradeIds: [], ipoRoundIds: [], holdingSymbols: [], holdingDeletes: [] },
  lastUpdatedAt: '', ...parts
});
/* 报价写明是哪天成交的，和正式行情文件一样。没写成交日的情况在测试里单独去掉 */
const market = (quotes, rates = CNY, updatedAt = '2026-08-18T07:00:00Z') => ({
  ok: true, updatedAt, rates, quotes: Object.fromEntries(quotes.map((item) => [item.symbol, { tradedOn: updatedAt.slice(0, 10), ...item }]))
});

/* 区间变化的手算答案。没写的项目不核对 */
const change = (id, startDate, startNetCny, { exact, netChange, inflow, returned, confirmed, cashGap, dividend, reasons = '' }) => Object.fromEntries(Object.entries({
  startDate, startNetCny, exactStart: exact, netChangeCny: netChange, netInflowCny: inflow, returnCny: returned, confirmed, cashGapCny: cashGap, dividendCny: dividend, reasons
}).map(([key, value]) => [`history/${id}/${key}`, value]));

/* 财报日程的样本，与定稿演示一致 */
const report = (symbol, reportDate, reportType, dateStatus = 'scheduled') => ({ symbol, reportDate, reportType, dateStatus, source: 'eastmoney', fiscalPeriodEnd: reportType.includes('年中报') ? '2026-06-30' : '2025-12-31' });

/* 年报与历年股价，全部虚构。years 每行：[年, 每股股息, 平均股价, 每股收益, 净资产收益率, 资产负债率, 分红率, 现金覆盖分红, 特别股息] */
const books = (symbol, industry, years, { currency = symbol.endsWith('.HK') ? 'HKD' : 'CNY', statementCurrency = 'CNY' } = {}) => [symbol, {
  symbol, industry, currency, statementCurrency, years: years.map(([year, dividendPerShare, avgPrice, eps, roe, debtRatio, payoutRatio, fcfDividendCoverage, specialDividendPerShare]) => JSON.parse(JSON.stringify({ year, dividendPerShare, avgPrice, eps, roe, debtRatio, payoutRatio, fcfDividendCoverage, specialDividendPerShare })))
}];
const fundamentals = (...companies) => ({ ok: true, updatedAt: '2026-08-15T01:00:00Z', companies: Object.fromEntries(companies) });

/* ── 正常：与定稿演示数字一致 ── */
const YANGTZE = '600900.SH', CMB = '600036.SH', MOBILE = '600941.SH', MIDEA = '000333.SZ';
const ICBC = '601398.SH', CNOOC = '600938.SH', CIB = '601166.SH', DAQIN = '601006.SH', SHUANGHUI = '000895.SZ';
const OPENING = [[YANGTZE, 2000], [CMB, 1500], [MOBILE, 500], [MIDEA, 600], [CNOOC, 2000, 'income'], [CIB, 1500, 'income'], [DAQIN, 4000, 'income'], [SHUANGHUI, 500, 'income']];
const OPENING_COST = { [YANGTZE]: 24.8, [CMB]: 36.84, [MOBILE]: 111.2, [MIDEA]: 62.2, [CNOOC]: 25.52, [CIB]: 19.6, [DAQIN]: 6.96, [SHUANGHUI]: 20.4 };
const AUGUST = [356480, 357220, 356800, 355610, 354240, 355980, 358010, 357380, 369010, 368200, 369140, 369880, 370300, 369440, 369980, 368450, 369684.6];
/* 每日净资产与定稿曲线相同：月内按当月收益线性推进并带固定起伏，月末正好落在手算的月末数上 */
const MONTH_GAINS = [4600, -3100, 7020, 5150, -2260, 9980, 8670];
const MID_MONTH_FLOWS = [0, 12000, 0, 6000, 0, 12000, 0];
/* 每次现金收支，抄自下面的流水。年初 2,344.60，逐笔加到 8 月 18 日正好 30,420.60 */
const CASH_MOVES = [
  ['2026-01-15', 420], ['2026-02-10', 180], ['2026-02-14', 12000], ['2026-03-09', -12400], ['2026-03-25', 540], ['2026-04-09', 760], ['2026-04-14', 6000],
  ['2026-05-15', 900], ['2026-06-12', 720], ['2026-06-14', 12000], ['2026-06-16', -3684], ['2026-06-22', -10200], ['2026-06-23', 1400], ['2026-07-10', 980], ['2026-07-21', 1000],
  ['2026-08-04', -2000], ['2026-08-06', 11920], ['2026-08-09', 12000], ['2026-08-11', 540], ['2026-08-12', -5000]
];
const SHARE_MOVES = [['2026-03-09', YANGTZE, 500], ['2026-06-16', CMB, 100], ['2026-06-22', SHUANGHUI, 500], ['2026-08-06', YANGTZE, -500]];
const cents = (value) => Math.round(value * 100) / 100;
function dailyRecords() {
  const record = (date, netCny) => {
    const cashCny = cents(CASH_MOVES.reduce((total, [day, amount]) => total + (day <= date ? amount : 0), 2344.6));
    const later = (symbol) => SHARE_MOVES.reduce((total, [day, name, shares]) => total + (name === symbol && day > date ? shares : 0), 0);
    const holdings = OPENING.map(([symbol, shares, bucket]) => [symbol, shares - later(symbol), bucket]).filter(([, shares]) => shares > 0);
    // 净资产 = 股票 + 现金 + 在途 − 负债，股票市值由此倒推
    return snapshot(date, netCny, holdings, { cashCny, liabilityCny: 10000, totalMarketValueCny: cents(netCny + 10000 - cashCny - (date >= '2026-08-12' ? 5000 : 0)) });
  };
  const list = [record('2025-12-31', 295720.6)];
  let base = 295720.6;
  MONTH_GAINS.forEach((gain, index) => {
    const month = index + 1; const days = [31, 28, 31, 30, 31, 30, 31][index];
    for (let day = 1; day <= days; day += 1) {
      const part = day / days;
      const wave = Math.sin(Math.PI * part) * (Math.sin(day * 0.54 + month) * 2430 + Math.cos(day * 2.8 - month * 2) * 1060 + Math.cos(day * 0.18 + month) * 3900);
      list.push(record(`2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, cents(base + part * gain + wave + (day >= 14 ? MID_MONTH_FLOWS[index] : 0))));
    }
    base = cents(base + gain + MID_MONTH_FLOWS[index]);
  });
  return list.concat(AUGUST.map((value, index) => record(`2026-08-${String(index + 1).padStart(2, '0')}`, value)));
}

const normal = {
  id: 'normal', title: '日常账本', note: '与定稿演示数字一致', today: '2026-08-18',
  market: market([
    quote(YANGTZE, '长江电力', 28.65, 28.8, 0.84, [payout('2022-07-12', 0.7), payout('2023-07-12', 0.73), payout('2024-07-12', 0.78), payout('2025-07-10', 0.84), payout('2026-06-12', 0.288), payout('2026-07-30', 0.128, { payDate: '2026-08-17' })]),
    quote(CMB, '招商银行', 41.6, 41.9, 1.96, [payout('2025-11-15', 0.84), payout('2026-06-23', 0.933333)]),
    quote(MOBILE, '中国移动', 106.4, 106, 5.12, [payout('2026-03-25', 1.08), payout('2026-08-26', 1.36, { status: 'announced' }), payout('2026-09-10', 1.92, { status: 'announced' })]),
    quote(MIDEA, '美的集团', 74.5, 74.84, 3.5, [payout('2026-05-15', 1.5)]),
    quote(CNOOC, '中国海油', 27.3, 27.52, 1.26, [payout('2025-10-08', 0.34), payout('2026-01-15', 0.21), payout('2026-07-10', 0.49)]),
    quote(CIB, '兴业银行', 22.8, 22.78, 1.12, [payout('2026-02-10', 0.12), payout('2026-07-21', 0.666667)]),
    quote(DAQIN, '大秦铁路', 6.5, 6.51, 0.39, [payout('2025-09-22', 0.13), payout('2026-04-09', 0.19)]),
    quote(SHUANGHUI, '双汇发展', 21.2, 21.32, 1.1, [payout('2025-12-10', 1.08), payout('2026-08-11', 1.08)]),
    // 没有买过，只是收录
    quote(ICBC, '工商银行', 6.2, 6.18, 0.31, [payout('2025-07-14', 0.31), payout('2026-07-13', 0.31)])
  ]),
  fundamentals: fundamentals(
    books(YANGTZE, 'Utilities', [[2019, 0.68, 16.8], [2020, 0.68, 18.4], [2021, 0.7, 20.1], [2022, 0.7, 22.6, 0.94, 0.112, 0.55, 0.745, 2.1], [2023, 0.73, 22.4, 1.11, 0.135, 0.545, 0.658, 2.4], [2024, 0.78, 26.8, 1.33, 0.156, 0.534, 0.586, 2.2], [2025, 0.84, 28.9, 1.42, 0.161, 0.526, 0.592, 2.3], [2026, 0.416, 28.4]]),
    books(CMB, 'Banks', [[2020, 1.2, 37.5], [2021, 1.253, 51.2], [2022, 1.522, 37.4, 5.26, 0.17, 0.911, 0.289, -3.2], [2023, 1.738, 33.1, 5.63, 0.162, 0.912, 0.309, 4.1], [2024, 1.972, 34.2, 5.66, 0.145, 0.914, 0.348, 6.2], [2025, 1.96, 41.8, 5.12, 0.138, 0.912, 0.383, 1.1]]),
    books(MOBILE, 'Telecom Services', [[2022, 3.2, 66, 5.88, 0.101, 0.33, 0.544, 1.6], [2023, 4.31, 92, 6.16, 0.103, 0.325, 0.7, 1.5], [2024, 4.7, 104, 6.45, 0.104, 0.32, 0.729, 1.6], [2025, 5.12, 108, 6.54, 0.103, 0.312, 0.783, 1.5]]),
    books(CIB, 'Banks', [[2020, 0.76, 17.1], [2021, 0.8, 20.2], [2022, 1.035, 19.1, 4.2, 0.138, 0.92, 0.246], [2023, 1.188, 16.2, 3.51, 0.106, 0.921, 0.339], [2024, 1.04, 17.6, 3.51, 0.099, 0.918, 0.296], [2025, 1.12, 20.9, 3.76, 0.097, 0.913, 0.298]]),
    // 去年利润降了一半以上，过去的增速不能拿来参考
    books(CNOOC, 'Oil & Gas', [[2022, 0.82, 15.2, 5.96, 0.26, 0.36, 0.33, 2.1], [2023, 1.14, 18.6, 5.2, 0.2, 0.34, 0.35, 2], [2024, 1.34, 27.2, 5.8, 0.19, 0.3, 0.44, 1.7], [2025, 1.26, 26.4, 2.83, 0.12, 0.274, 0.445, 1.2]]),
    // 分红超过当年利润
    books(SHUANGHUI, 'Packaged Foods', [[2020, 1.93, 48.2], [2021, 1.29, 33.4], [2022, 1.18, 27.1, 1.62, 0.25, 0.39, 0.728, 1.4], [2023, 1.25, 25.4, 1.46, 0.243, 0.42, 0.856, 0.8], [2024, 1.2, 24.2, 1.44, 0.237, 0.43, 0.833, 1.8], [2025, 1.6, 25.1, 1.48, 0.236, 0.428, 1.081, 0.9]]),
    books(ICBC, 'Banks', [[2020, 0.263, 5.1], [2021, 0.266, 5], [2022, 0.293, 4.5, 0.97, 0.105, 0.912, 0.302], [2023, 0.304, 4.7, 0.98, 0.099, 0.914, 0.31], [2024, 0.306, 5.8, 0.98, 0.092, 0.916, 0.312], [2025, 0.31, 7, 0.99, 0.09, 0.917, 0.313]])
  ),
  reports: {
    ok: true, updatedAt: '2026-08-18T01:00:00Z', events: [
      [YANGTZE, '28', '12'], [MIDEA, '28', '14'], [MOBILE, '29', '16'], [CIB, '29', '18'], [CMB, '30', '20'], [CNOOC, '30', '22'], [DAQIN, '31', '24'], [SHUANGHUI, '31', '26']
    ].flatMap(([symbol, next, last]) => [report(symbol, `2026-08-${next}`, '2026 年中报'), report(symbol, `2026-04-${last}`, '2025 年报', 'confirmed')])
  },
  /* 去年末的收盘价，乘以当时股数正好是那天的股票市值 303,376 */
  prices: { version: 1, updatedAt: '2025-12-31T07:00:00Z', dates: ['2025-12-31'], rates: { HKD: [0.9146], USD: [7.128] }, prices: Object.fromEntries([[YANGTZE, 26.2], [CMB, 38.4], [MOBILE, 98], [MIDEA, 67], [CNOOC, 26], [CIB, 20.8], [DAQIN, 6.204]].map(([symbol, price]) => [symbol, [price]])) },
  /* 虚构的总回报指数，不是真实行情。2023 年末到 2026 年 8 月 17 日 */
  benchmark: { version: 1, id: 'sp500tr', name: '标普 500 总回报指数', symbol: '^SP500TR', kind: 'total-return', currency: 'USD', updatedAt: '2026-08-17T22:40:00Z', sources: { index: 'sample', fx: 'sample' }, dates: ['2023-12-29', '2024-12-31', '2025-12-31', '2026-08-17'], index: [1000, 1100, 1177, 1247.62], usdcny: [7.1, 7.2, 7, 7.1] },
  ledger: ledger({
    holdings: OPENING.map(([symbol, , bucket], index) => holding(index + 1, symbol, 0, bucket)), nextId: 9,
    positionOpeningDate: '2025-12-31', currentCashCny: 30420.6, currentCashAsOfDate: '2025-12-31', liabilityCny: 10000,
    trades: [
      ...OPENING.filter(([symbol]) => symbol !== SHUANGHUI).map(([symbol, shares, bucket], index) => trade(`tr_open_${index + 1}`, '2025-12-31', symbol, 'buy', symbol === CMB ? 1400 : shares, OPENING_COST[symbol], { bucket: bucket || 'core', note: '建仓补录' })),
      trade('tr_cmb_add', '2026-06-16', CMB, 'buy', 100, 36.84), trade('tr_shuanghui_buy', '2026-06-22', SHUANGHUI, 'buy', 500, 20.4, { bucket: 'income' }),
      trade('tr_yangtze_buy', '2026-03-09', YANGTZE, 'buy', 500, 24.8),
      trade('tr_yangtze_sell', '2026-08-06', YANGTZE, 'sell', 500, 23.84)
    ],
    cashFlows: [
      flow('cf_feb', '2026-02-14', 'deposit', 12000), flow('cf_apr', '2026-04-14', 'deposit', 6000), flow('cf_jun', '2026-06-14', 'deposit', 12000),
      flow('cf_aug_out', '2026-08-04', 'withdrawal', 2000), flow('cf_aug_in', '2026-08-09', 'deposit', 12000)
    ],
    ipoRounds: [{ id: 'ipo_1', name: '示例新股', buyDate: '2026-08-12', shares: 500, costPerShare: 10, sells: [], cashTrackedCny: null, note: '', createdAt: '2026-08-12T02:00:00Z', updatedAt: '2026-08-12T02:00:00Z' }],
    dividendLedger: [
      dividend('div_01', CNOOC, '2026-01-15', 0.21, 2000, 420, { bucket: 'income' }),
      dividend('div_02', CIB, '2026-02-10', 0.12, 1500, 180, { bucket: 'income' }),
      dividend('div_03', MOBILE, '2026-03-25', 1.08, 500, 540),
      dividend('div_04', DAQIN, '2026-04-09', 0.19, 4000, 760, { bucket: 'income' }),
      dividend('div_05', MIDEA, '2026-05-15', 1.5, 600, 900),
      dividend('div_06', YANGTZE, '2026-06-12', 0.288, 2500, 720),
      dividend('div_07', CMB, '2026-06-23', 0.933333, 1500, 1400),
      dividend('div_08', CNOOC, '2026-07-10', 0.49, 2000, 980, { bucket: 'income' }),
      dividend('div_09', CIB, '2026-07-21', 0.666667, 1500, 1000, { bucket: 'income' }),
      dividend('div_10', SHUANGHUI, '2026-08-11', 1.08, 500, 540, { bucket: 'income' }),
      dividend('div_11', YANGTZE, '2026-07-30', 0.128, 2500, 320, { payDate: '2026-08-17', receivedDate: '', receiptStatus: 'due', confidence: 'snapshot', confirmed: false })
    ],
    dailySnapshots: dailyRecords(),
    yearlyManual: [
      { year: 2025, dividendCny: 10000, netInflowCny: 30000, capitalReturnCny: 24200, yearEndNetCny: 295720.6, source: 'manual' },
      { year: 2024, dividendCny: 7300, netInflowCny: 16000, capitalReturnCny: 15520.6, yearEndNetCny: 241520.6, source: 'manual' },
      { year: 2023, yearEndNetCny: 210000, source: 'manual' }
    ]
  }),
  expected: {
    'inspect/kind': 'ledger',
    'totals/netCny': 368420.6, 'totals/stockCny': 343000, 'totals/cashCny': 30420.6, 'totals/inTransitCny': 5000,
    'totals/liabilityCny': 10000, 'totals/dailyPnlCny': -1264,
    'holdings/600900.SH/shares': 2000, 'holdings/600900.SH/marketValueCny': 57300, 'holdings/600900.SH/averageCostCny': 24.8,
    // 2,000 × (28.65 − 24.80)
    'holdings/600900.SH/unrealizedPnlCny': 7700, 'holdings/600900.SH/costCoverage': 'complete',
    'holdings/600036.SH/marketValueCny': 62400, 'holdings/601006.SH/shares': 4000, 'holdings/000895.SZ/marketValueCny': 10600,
    'positions/600900.SH/realizedPnlCny': -480,
    'dividends/receivedCny': 7440, 'dividends/dueCny': 320, 'dividends/announcedCny': 1640, 'dividends/forecastCny': 3000, 'dividends/projectedCny': 12400,
    'receipts/div_06/amountCny': 720, 'ipoRounds/ipo_1/remainingCostCny': 5000,
    'years/2026/netInflowCny': 40000,
    // 368,420.60 − 295,720.60 − 40,000
    'years/2026/capitalReturnCny': 32700, 'years/2026/yearStartNetCny': 295720.6, 'years/2026/dividendCny': 7440,
    'years/2025/dividendCny': 10000, 'years/2025/capitalReturnCny': 24200, 'years/2025/yearStartNetCny': 241520.6, 'years/2025/hasManualBackfill': true,
    // 本月：7 月 31 日 355,780.60 → 368,420.60，入金 12,000、出金 2,000，实收 540
    ...change('month', '2026-07-31', 355780.6, { exact: true, netChange: 12640, inflow: 10000, returned: 2640, confirmed: true, cashGap: 0, dividend: 540 }),
    // 今年：实收 7,440 已在现金里，不再加一次
    ...change('year', '2025-12-31', 295720.6, { exact: true, netChange: 72700, inflow: 40000, returned: 32700, confirmed: true, cashGap: 0, dividend: 7440 }),
    // 近 7 天：8 月 11 日 369,140 → 368,420.60，其间只有打新缴款 5,000，不算出金
    ...change('week', '2026-08-11', 369140, { exact: true, netChange: -719.4, inflow: 0, returned: -719.4, confirmed: true, cashGap: 0, dividend: 0 }),
    'market/date': '2026-08-18', 'market/isToday': true, 'market/stale': false, 'market/dailyBaseCny': 344264, 'market/rates/HKD/value': 0.9146
  }
};

/* ── 空账：什么都没有，金额是真的 0，现金是未填写 ── */
const empty = {
  id: 'empty', title: '空账本', note: '没有任何记录，现金未填写', today: '2026-08-18',
  market: market([]), ledger: ledger({}),
  expected: {
    'inspect/kind': 'empty', 'totals/netCny': 0, 'totals/stockCny': 0, 'totals/cashCny': null, 'totals/inTransitCny': 0,
    'dividends/projectedCny': 0, 'years/2026/dividendCny': null, 'completeness/cashKnown': false
  }
};

/* ── 全现金：现金是已知数，股票是真的 0 ── */
const allCash = {
  id: 'all-cash', title: '全现金', note: '只有现金和一笔入金', today: '2026-08-18',
  market: market([]),
  ledger: ledger({ currentCashCny: 50000, currentCashAsOfDate: '2026-08-01', cashFlows: [flow('cf_1', '2026-08-01', 'deposit', 50000, { cashTrackedCny: 50000 })] }),
  expected: {
    'inspect/kind': 'cash-only', 'history/points': 1, 'history/year/netChangeCny': null, 'history/year/reasons': 'no-start', 'totals/netCny': 50000, 'totals/stockCny': 0, 'totals/cashCny': 50000, 'totals/dailyPnlCny': 0,
    'years/2026/netInflowCny': 50000, 'completeness/cashKnown': true
  }
};

/* ── 缺成本：800 股期初没有成本，后来买入 200 股有成本 ── */
const missingCost = {
  id: 'missing-cost', title: '成本待补', note: '1,000 股里只有 200 股有成本，现金未填写', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28.65, 28.65, 0.84)]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 800)], nextId: 2, positionOpeningDate: '2026-01-01',
    trades: [trade('tr_known', '2026-03-09', YANGTZE, 'buy', 200, 24.8)],
    dividendLedger: [dividend('div_1', YANGTZE, '2026-06-12', 1.26, 1000, 1260)]
  }),
  expected: {
    'inspect/kind': 'ledger', 'holdings/600900.SH/shares': 1000, 'holdings/600900.SH/marketValueCny': 28650,
    'holdings/600900.SH/averageCostCny': null, 'holdings/600900.SH/unrealizedPnlCny': null, 'holdings/600900.SH/costCoverage': 'partial',
    'positions/600900.SH/unknownCostShares': 800, 'positions/600900.SH/costCny': 4960,
    'dividends/receivedCny': 1260, 'totals/netCny': 28650, 'totals/cashCny': null
  }
};

/* ── 跨年：两笔都在除息后清仓，一笔跨年到账，一笔仍在途 ── */
const HK_MOBILE = '00941.HK', HK_CNOOC = '00883.HK';
const hkd = { currency: 'HKD', fxRate: 0.9146 };
const crossYear = {
  id: 'cross-year', title: '跨年到账', note: '去年清仓，今年收到股息；另有一笔在途', today: '2026-01-20',
  market: market([
    quote(HK_MOBILE, '中国移动', 86, 85.5, 5, [payout('2025-12-10', 1, { payDate: '2026-01-15', currency: 'HKD', source: 'etnet' })]),
    quote(HK_CNOOC, '中国海洋石油', 21, 20.8, 1.3, [payout('2025-12-29', 0.6, { payDate: '2026-01-28', currency: 'HKD', source: 'etnet' })]),
    quote(YANGTZE, '长江电力', 28, 28, 0.84)
  ], CNY, '2026-01-20T07:00:00Z'),
  ledger: ledger({
    holdings: [holding(1, HK_MOBILE, 1000, 'income', { taxRateOverride: '10' }), holding(2, HK_CNOOC, 2000, 'income', { taxRateOverride: '10' }), holding(3, YANGTZE, 100)],
    nextId: 4, positionOpeningDate: '2025-10-01', currentCashCny: 120000, currentCashAsOfDate: '2026-01-15',
    trades: [
      trade('tr_mobile_out', '2025-12-15', HK_MOBILE, 'sell', 1000, 85, { ...hkd, bucket: 'income' }),
      trade('tr_cnooc_out', '2025-12-30', HK_CNOOC, 'sell', 2000, 20, { ...hkd, bucket: 'income' })
    ],
    dividendLedger: [dividend('div_mobile', HK_MOBILE, '2025-12-10', 1, 1000, 823.14, {
      sourceId: `${HK_MOBILE}|2025-12-10|1|HKD`, payDate: '2026-01-15', receivedDate: '2026-01-15', currency: 'HKD', fxRate: 0.9146,
      taxRate: 0.1, grossCny: 914.6, bucket: 'income', eventSource: 'etnet'
    })],
    dailySnapshots: [
      snapshot('2025-12-28', 160000, [[HK_CNOOC, 2000, 'income', 0.1], [YANGTZE, 100]]),
      snapshot('2025-12-31', 121000, [[YANGTZE, 100]])
    ]
  }),
  expected: {
    'inspect/kind': 'ledger', 'holdings/00941.HK/shares': 0, 'holdings/00883.HK/shares': 0, 'holdings/600900.SH/shares': 100,
    // 1,000 港元 × 0.9146 × 90%，按到账日计入 2026 年
    'receipts/div_mobile/amountCny': 823.14, 'receipts/div_mobile/date': '2026-01-15', 'years/2026/dividendCny': 823.14, 'years/2025/dividendCny': null,
    // 2,000 × 0.6 × 0.9146 = 1,097.52，再 × 90%
    'dividends/pendingCny': 987.77, 'dividends/receivedCny': 823.14,
    'totals/netCny': 122800, 'years/2026/yearStartNetCny': 121000, 'years/2026/capitalReturnCny': 1800,
    // 旧快照没有记现金，无从证明期间没有校准，1,800 只能叫扣除净入金后的变化
    ...change('year', '2025-12-31', 121000, { exact: true, netChange: 1800, inflow: 0, returned: 1800, confirmed: false, cashGap: null, dividend: 823.14, reasons: 'cash-unproven' }),
    'positions/00941.HK/realizedPnlComplete': false
  }
};

/* ── 校准：8 月 10 日把现金核对为 8,000，之前的流水不再影响现金 ── */
const calibrated = {
  id: 'calibrated', title: '现金校准后', note: '校准 8,000 后卖出新股 500 股', today: '2026-08-18',
  market: market([quote(MIDEA, '美的集团', 74.5, 74.5, 3.5)]),
  ledger: ledger({
    holdings: [holding(1, MIDEA, 0)], nextId: 2, positionOpeningDate: '2026-01-01',
    // 8,000 + 500 × 13.5
    currentCashCny: 14750, currentCashAsOfDate: '2026-08-10',
    trades: [trade('tr_old', '2026-05-06', MIDEA, 'buy', 100, 70, { feeCny: 5, cashTrackedCny: 0 })],
    cashFlows: [flow('cf_old', '2026-05-01', 'deposit', 99999, { cashTrackedCny: 0 })],
    ipoRounds: [{
      id: 'ipo_1', name: '示例新股', buyDate: '2026-07-20', shares: 1000, costPerShare: 10, cashTrackedCny: 0, note: '',
      sells: [{ id: 'ips_1', date: '2026-08-12', shares: 500, price: 13.5, cashTrackedCny: 6750 }],
      createdAt: '2026-07-20T02:00:00Z', updatedAt: '2026-08-12T02:00:00Z'
    }]
  }),
  expected: {
    'inspect/kind': 'ledger', 'totals/cashCny': 14750, 'totals/cashAsOfDate': '2026-08-10', 'totals/inTransitCny': 5000,
    'totals/stockCny': 7450, 'totals/netCny': 27200, 'ipoRounds/ipo_1/realizedPnlCny': 1750, 'ipoRounds/ipo_1/remainingShares': 500,
    // (100 × 70 + 5) ÷ 100
    'holdings/000333.SZ/averageCostCny': 70.05, 'holdings/000333.SZ/unrealizedPnlCny': 445
  }
};

/* ── 删除与恢复：删掉的派息行情里还在，不能重新长出来；恢复的那笔要保留 ── */
const deleted = {
  id: 'deleted', title: '删除与恢复', note: '删除的记录不复活，恢复的记录仍在', today: '2026-08-18',
  market: market([
    quote(YANGTZE, '长江电力', 28, 28, 0.84, [payout('2026-06-12', 0.5), payout('2026-07-10', 0.3)]),
    quote(CIB, '兴业银行', 22, 22, 1.12, [payout('2026-06-20', 1)])
  ]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1000), holding(2, CIB, 200, 'income', { createdAt: '2026-07-02T02:00:00Z', updatedAt: '2026-07-02T02:00:00Z' })],
    nextId: 3, positionOpeningDate: '2026-01-01', currentCashCny: 1000, currentCashAsOfDate: '2026-08-01',
    dividendLedger: [
      // 从云端旧快照混回来的已删除行，打开时应清掉
      dividend('div_gone', YANGTZE, '2026-06-12', 0.5, 1000, 500, { receivedDate: '', confirmed: false, receiptStatus: 'due', confidence: 'snapshot' }),
      dividend('div_back', YANGTZE, '2026-07-10', 0.3, 1000, 300)
    ],
    dividendLedgerIgnored: [`${YANGTZE}|2026-06-12|0.5|CNY`, `${CIB}|2026-06-20|1|CNY`],
    dividendLedgerTombstones: [{ sourceId: `${YANGTZE}|2026-06-12|0.5|CNY`, incomeDate: '2026-06-12', deletedAt: '2026-07-01T02:00:00Z' }],
    recordTombstones: {
      tradeIds: ['tr_removed'], cashFlowIds: ['cf_removed'], ipoRoundIds: ['ipo_removed'], holdingSymbols: [DAQIN],
      holdingDeletes: [{ symbol: DAQIN, deletedAt: '2026-07-01T02:00:00Z' }]
    }
  }),
  expected: {
    'inspect/kind': 'ledger', 'holdings/600900.SH/shares': 1000, 'holdings/601166.SH/shares': 200,
    'receipts/div_back/amountCny': 300, 'dividends/receivedCny': 300, 'dividends/dueCny': 0, 'dividends/projectedCny': 300,
    'deletions/tradeIds': 'tr_removed', 'deletions/cashFlowIds': 'cf_removed', 'deletions/holdingSymbols': DAQIN,
    // 28,000 + 4,400 + 1,000
    'totals/netCny': 33400
  }
};

/* ── 缺行情：没有报价不等于价格为 0 ── */
const gaps = {
  id: 'gaps', title: '行情缺失', note: '一只缺报价，一只缺昨收，港元汇率没有来源', today: '2026-08-18',
  market: market([
    quote(YANGTZE, '长江电力', 28, 27.5, 0.84),
    quote(CIB, '兴业银行', 22, 0, 1.12),
    quote(HK_MOBILE, '中国移动', 80, 79, 5)
  ], { CNY: 1 }),
  ledger: ledger({
    rates: undefined,
    holdings: [holding(1, YANGTZE, 100), holding(2, CIB, 100), holding(3, HK_MOBILE, 100), holding(4, '601398.SH', 100)], nextId: 5
  }),
  expected: {
    'inspect/kind': 'ledger', 'holdings/601398.SH/price': null, 'holdings/601398.SH/marketValueCny': null,
    'holdings/601166.SH/marketValueCny': 2200, 'holdings/601166.SH/dailyPnlCny': null, 'holdings/600900.SH/dailyPnlCny': 50,
    'holdings/00941.HK/fxSource': 'default', 'totals/netCny': null, 'totals/stockCny': null, 'totals/dailyPnlCny': null,
    // 2,800 + 2,200 + 80 × 100 × 默认汇率 0.92
    'totals/knownStockCny': 12360,
    'history/month/reasons': 'no-start,price-missing', 'history/month/startDate': null, 'market/dailyRate': null,
    'completeness/missingPrice': '601398.SH', 'completeness/missingPrevious': '601166.SH,601398.SH', 'completeness/defaultFx': '00941.HK'
  }
};

/* ── 净资产不为正：占净资产比例没有意义，应留空 ── */
const underwater = {
  id: 'non-positive-net', title: '负债高于资产', note: '净资产为负，不计算占比', today: '2026-08-18',
  market: market([quote(DAQIN, '大秦铁路', 10, 10, 0.39)]),
  ledger: ledger({ holdings: [holding(1, DAQIN, 1000)], nextId: 2, liabilityCny: 12000, currentCashCny: 1000, currentCashAsOfDate: '2026-08-18' }),
  expected: {
    'inspect/kind': 'ledger', 'totals/netCny': -1000, 'holdings/601006.SH/marketValueCny': 10000, 'holdings/601006.SH/netAssetWeight': null
  }
};

/* ── 清仓核对：保本、有盈亏、缺成本、部分缺成本，四种情况不能混为一谈 ── */
const closed = {
  id: 'closed', title: '清仓核对', note: '保本、获利与成本未知分别列出', today: '2026-08-18',
  market: market([quote(MIDEA, '美的集团', 70, 70, 3.5)]),
  ledger: ledger({
    holdings: [holding(1, CIB, 200), holding(2, DAQIN, 100), holding(3, SHUANGHUI, 100), holding(4, MIDEA, 100)], nextId: 5,
    positionOpeningDate: '2026-01-01', currentCashCny: 20000, currentCashAsOfDate: '2026-08-01',
    trades: [
      // 100 × 10 买入，100 × 10 卖出，无费用：盈亏确知为 0
      trade('tr_even_in', '2026-01-05', YANGTZE, 'buy', 100, 10), trade('tr_even_out', '2026-01-06', YANGTZE, 'sell', 100, 10),
      // (100 × 12 − 1) − (100 × 10 + 1) = 198
      trade('tr_gain_in', '2026-01-05', CMB, 'buy', 100, 10, { feeCny: 1 }), trade('tr_gain_out', '2026-02-06', CMB, 'sell', 100, 12, { feeCny: 1 }),
      // 期初 200 股没有成本，全部卖出：盈亏未知
      trade('tr_unknown_out', '2026-02-10', CIB, 'sell', 200, 20),
      // 期初 100 股没有成本，买 100 股 × 6，再以 6 全部卖出：有成本的一半为 0，整体不完整
      trade('tr_partial_in', '2026-03-02', DAQIN, 'buy', 100, 6), trade('tr_partial_out', '2026-03-09', DAQIN, 'sell', 200, 6),
      // 与上一家缺成本相同，只是有费用：有没有费用不该影响结论
      trade('tr_fee_out', '2026-03-10', SHUANGHUI, 'sell', 100, 20, { feeCny: 5 }),
      // 期初 100 股没有成本，只卖一半，仍持有 50 股
      trade('tr_half_out', '2026-03-11', MIDEA, 'sell', 50, 72)
    ]
  }),
  expected: {
    'inspect/kind': 'ledger', 'positions/count': 6,
    'positions/600900.SH/shares': 0, 'positions/600900.SH/realizedPnlCny': 0, 'positions/600900.SH/realizedPnlComplete': true,
    'trades/tr_even_in/cashImpactCny': -1000, 'trades/tr_even_out/cashImpactCny': 1000,
    'positions/600036.SH/realizedPnlCny': 198, 'positions/600036.SH/realizedPnlComplete': true,
    'positions/601166.SH/realizedPnlCny': null, 'positions/601166.SH/realizedPnlComplete': false,
    'positions/601006.SH/realizedPnlCny': 0, 'positions/601006.SH/realizedPnlComplete': false,
    'positions/000895.SZ/realizedPnlCny': null, 'positions/000895.SZ/realizedPnlComplete': false,
    'positions/000333.SZ/shares': 50, 'positions/000333.SZ/unknownCostShares': 50, 'positions/000333.SZ/realizedPnlCny': null, 'positions/000333.SZ/realizedPnlComplete': false,
    'holdings/000333.SZ/shares': 50, 'years/2026/tradePnlComplete': false,
    // 50 × 70 + 20,000
    'totals/netCny': 23500
  }
};

/* ── 快照有缺口：没有去年末和上月末，还有不含现金、没有报价、没有记净资产的几天 ── */
const day = (date, stockCny, cashCny, liabilityCny, extra = {}) => snapshot(date, stockCny + (cashCny || 0) - liabilityCny, [[YANGTZE, 1000]], { totalMarketValueCny: stockCny, cashCny, liabilityCny, ...extra });
const sparse = {
  id: 'sparse', title: '快照有缺口', note: '缺上月末与去年末，记录断断续续', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28.5, 28.4, 0.84)]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1000)], nextId: 2, positionOpeningDate: '2026-01-01', currentCashCny: 5000, currentCashAsOfDate: '2026-06-01',
    cashFlows: [flow('cf_1', '2026-08-10', 'deposit', 1000)],
    dailySnapshots: [
      day('2026-02-10', 20000, null, 0, { cashModelActive: false }), day('2026-05-06', 0, 4000, 0), day('2026-06-20', 27000, 4000, 0, { cashCny: null }),
      day('2026-08-06', 28000, 4000, 0), day('2026-08-07', 28100, 4000, 0, { netCny: null }), day('2026-08-17', 28400, 5000, 0)
    ]
  }),
  expected: {
    'totals/netCny': 33500, 'history/points': 5, 'history/unreadable': '2026-05-06,2026-08-07',
    // 2 月不含现金、6 月与 8 月各隔四十多天，6 日到 17 日隔 11 天，都断开
    'history/segments': '2026-02-10|2026-06-20|2026-08-06|2026-08-17..2026-08-18',
    // 没有 7 月 31 日，从 8 月 6 日的 32,000 起；4,000 + 入金 1,000 = 5,000，现金对得上
    ...change('month', '2026-08-06', 32000, { exact: false, netChange: 1500, inflow: 1000, returned: 500, confirmed: true, cashGap: 0, dividend: 0 }),
    ...change('week', '2026-08-17', 33400, { exact: false, netChange: 100, inflow: 0, returned: 100, confirmed: true, cashGap: 0, dividend: 0 }),
    // 今年最早的 2 月 10 日不含现金，5 月 6 日没有报价，只能从 6 月 20 日起，那天没记现金
    ...change('year', '2026-06-20', 31000, { exact: false, netChange: 2500, inflow: 1000, returned: 1500, confirmed: false, cashGap: null, dividend: 0, reasons: 'skipped-without-cash,cash-unproven' })
  }
};

/* ── 期间有修订：8 月 10 日把现金核对少了 500，12 日还掉 3,000 负债却没有记资金去向 ── */
const revised = {
  id: 'revised', title: '期间有修订', note: '校准过现金、改过负债，收益待核对', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28, 28, 0.84)]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1000)], nextId: 2, positionOpeningDate: '2025-12-31', currentCashCny: 9500, currentCashAsOfDate: '2026-08-10', liabilityCny: 2000,
    cashFlows: [flow('cf_1', '2026-08-03', 'deposit', 1000, { cashTrackedCny: 0 })],
    dailySnapshots: [
      day('2025-12-31', 26000, 9000, 5000), day('2026-07-31', 27000, 9000, 5000), day('2026-08-09', 27500, 10000, 5000),
      day('2026-08-10', 27500, 9500, 5000), day('2026-08-12', 27500, 9500, 2000)
    ],
    yearlyManual: [{ year: 2026, capitalReturnCny: 4000, source: 'manual' }]
  }),
  expected: {
    // 28,000 + 9,500 − 2,000
    'totals/netCny': 35500, 'history/segments': '2025-12-31|2026-07-31..2026-08-18',
    // 9,500 − 9,000 − 1,000 = −500 没有来源
    ...change('month', '2026-07-31', 31000, { exact: true, netChange: 4500, inflow: 1000, returned: 3500, confirmed: false, cashGap: -500, dividend: 0, reasons: 'cash-unexplained,liability-changed' }),
    // 8 月 11 日没有记录，从 12 日起，之后没有再改过
    ...change('week', '2026-08-12', 35000, { exact: false, netChange: 500, inflow: 0, returned: 500, confirmed: true, cashGap: 0, dividend: 0 }),
    ...change('year', '2025-12-31', 30000, { exact: true, netChange: 5500, inflow: 1000, returned: 4500, confirmed: false, cashGap: -500, dividend: 0, reasons: 'cash-unexplained,liability-changed' }),
    // 手填 4,000，推算 4,500，两边都留着
    'history/year/manual/returnCny': 4000, 'history/year/manual/diffCny': -500, 'years/2026/capitalReturnCny': 4000
  }
};

/* ── 打新跨月：有的快照含在途，有的不含。三轮分别是一直持有、月内卖完、上月已清仓 ── */
const cashOnly = (date, netCny, cashCny) => snapshot(date, netCny, [], { totalMarketValueCny: 0, cashCny });
const round = (id, buyDate, shares, costPerShare, sells) => ({ id, name: `示例新股 ${id.slice(-1).toUpperCase()}`, buyDate, shares, costPerShare, cashTrackedCny: null, note: '', sells: sells.map(([date, count, price], index) => ({ id: `${id}_${index + 1}`, date, shares: count, price, cashTrackedCny: null })), createdAt: `${buyDate}T02:00:00Z`, updatedAt: `${sells.at(-1)?.[0] || buyDate}T02:00:00Z` });
const ipoSpan = {
  id: 'ipo-span', title: '打新跨月', note: '快照有的含打新在途，有的不含', today: '2026-08-18',
  market: market([]),
  ledger: ledger({
    // 100,000 − 5,000 − 8,000 + 3,600 + 5,700 − 1,800 + 2,100
    currentCashCny: 96600, currentCashAsOfDate: '2026-06-30',
    ipoRounds: [
      round('ipo_a', '2026-07-15', 500, 10, []), round('ipo_b', '2026-07-20', 1000, 8, [['2026-07-28', 400, 9], ['2026-08-05', 600, 9.5]]),
      round('ipo_c', '2026-07-02', 300, 6, [['2026-07-10', 300, 7]])
    ],
    // 7 月 31 日和 8 月 11 日是结算脚本写的，不含在途；8 月 5 日是网页写的，含在途
    dailySnapshots: [cashOnly('2026-06-30', 100000, 100000), cashOnly('2026-07-31', 90900, 90900), cashOnly('2026-08-05', 101600, 96600), cashOnly('2026-08-11', 96600, 96600)]
  }),
  expected: {
    'totals/netCny': 101600, 'totals/inTransitCny': 5000,
    'history/transitAdded': '2026-07-31,2026-08-11', 'history/segments': '2026-06-30|2026-07-31..2026-08-18',
    // 7 月 31 日在途：A 500 × 10，B 还剩 600 × 8，共 9,800。90,900 + 9,800 = 100,700，本月只赚了 600 × 1.5
    ...change('month', '2026-07-31', 100700, { exact: true, netChange: 900, inflow: 0, returned: 900, confirmed: true, cashGap: 0, dividend: 0, reasons: 'transit-added' }),
    'history/month/startRecordedNetCny': 90900,
    ...change('week', '2026-08-11', 101600, { exact: true, netChange: 0, inflow: 0, returned: 0, confirmed: true, cashGap: 0, dividend: 0, reasons: 'transit-added' }),
    // 300 × 1 + 400 × 1 + 600 × 1.5
    ...change('year', '2026-06-30', 100000, { exact: false, netChange: 1600, inflow: 0, returned: 1600, confirmed: true, cashGap: 0, dividend: 0 })
  }
};

/* ── 行情缺项：一只没给昨收，港元汇率没给，账本里存着旧报价和旧汇率 ── */
const fallback = {
  id: 'fallback', title: '行情缺项', note: '缺昨收和港元汇率，账本里有旧值', today: '2026-08-18',
  market: (() => { const next = market([quote(YANGTZE, '长江电力', 28.65, 0, 0.84), quote(HK_MOBILE, '中国移动', 86, 85.5, 5)], { CNY: 1, USD: 7.128 }); delete next.quotes[YANGTZE].previousClose; return next; })(),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1000), holding(2, HK_MOBILE, 1000, 'income')], nextId: 3, positionOpeningDate: '2026-07-01', currentCashCny: 10000, currentCashAsOfDate: '2026-07-01',
    quotes: { [YANGTZE]: quote(YANGTZE, '长江电力', 26, 25, 0.84) },
    // 28 × 1,000 + 85 × 1,000 × 0.9146
    dailySnapshots: [snapshot('2026-07-31', 115741, [[YANGTZE, 1000], [HK_MOBILE, 1000, 'income']], { totalMarketValueCny: 105741, cashCny: 10000 })]
  }),
  expected: {
    // 28,650 + 86,000 × 0.9146 + 10,000
    'totals/netCny': 117305.6, 'holdings/600900.SH/price': 28.65, 'holdings/600900.SH/marketValueCny': 28650, 'holdings/600900.SH/dailyPnlCny': null,
    // 0.5 × 1,000 × 0.9146
    'holdings/00941.HK/dailyPnlCny': 457.3, 'holdings/00941.HK/fxSource': 'ledger',
    'completeness/missingPrevious': '600900.SH', 'completeness/savedFx': '00941.HK', 'totals/dailyPnlCny': null,
    'market/dailyPnlCny': null, 'market/dailyRate': null, 'market/rates/HKD/value': 0.9146, 'market/rates/HKD/source': 'ledger', 'market/rates/USD/source': 'market',
    ...change('month', '2026-07-31', 115741, { exact: true, netChange: 1564.6, inflow: 0, returned: 1564.6, confirmed: false, cashGap: 0, dividend: 0, reasons: 'fx-saved' })
  }
};

/* ── 存量修订：没有成交，持股多了 100 股；8 月 9 日现金多过 1,000，后来又改回来 ── */
const held = (date, cashCny) => snapshot(date, 28000 + cashCny, [[YANGTZE, 1000]], { totalMarketValueCny: 28000, cashCny });
const amended = {
  id: 'amended', title: '存量修订', note: '改过期初持股，现金中途改过又改回', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28, 28, 0.84)]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1100)], nextId: 2, positionOpeningDate: '2025-12-31', currentCashCny: 20000, currentCashAsOfDate: '2026-07-01',
    dailySnapshots: [held('2026-07-31', 20000), held('2026-08-09', 21000), held('2026-08-11', 20000)]
  }),
  expected: {
    // 1,100 × 28 + 20,000
    'totals/netCny': 50800,
    ...change('month', '2026-07-31', 48000, { exact: true, netChange: 2800, inflow: 0, returned: 2800, confirmed: false, cashGap: 0, dividend: 0, reasons: 'cash-moved,shares-unexplained' }),
    ...change('week', '2026-08-11', 48000, { exact: true, netChange: 2800, inflow: 0, returned: 2800, confirmed: false, cashGap: 0, dividend: 0, reasons: 'shares-unexplained' })
  }
};

/* ── 行情日期比今天还晚 ── */
const ahead = {
  id: 'ahead', title: '行情日期异常', note: '行情文件写着两天后', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28, 28, 0.84)], CNY, '2026-08-20T07:00:00Z'),
  ledger: ledger({ holdings: [holding(1, YANGTZE, 1000)], nextId: 2, positionOpeningDate: '2025-12-31', currentCashCny: 20000, currentCashAsOfDate: '2026-07-01', dailySnapshots: [held('2026-07-31', 20000)] }),
  expected: {
    'totals/netCny': 48000, 'market/date': '2026-08-20', 'market/ahead': true, 'market/isToday': false, 'market/stale': false,
    ...change('month', '2026-07-31', 48000, { exact: true, netChange: 0, inflow: 0, returned: 0, confirmed: false, cashGap: 0, dividend: 0, reasons: 'quotes-ahead' })
  }
};

/* ── 行情文件是当天的，里面却没有报价和港元汇率，两样都只能用账本上次保存的 ── */
const savedOnly = {
  id: 'saved-only', title: '行情是空的', note: '文件时间是今天，价格和汇率都来自账本', today: '2026-08-18',
  market: market([], { CNY: 1, USD: 7.128 }),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1000), holding(2, HK_MOBILE, 1000, 'income')], nextId: 3, positionOpeningDate: '2026-07-01', currentCashCny: 10000, currentCashAsOfDate: '2026-07-01',
    quotes: { [YANGTZE]: quote(YANGTZE, '长江电力', 36, 28, 0.84), [HK_MOBILE]: quote(HK_MOBILE, '中国移动', 86, 85.5, 5) },
    dailySnapshots: [snapshot('2026-07-31', 115741, [[YANGTZE, 1000], [HK_MOBILE, 1000, 'income']], { totalMarketValueCny: 105741, cashCny: 10000 })]
  }),
  expected: {
    // 36,000 + 86,000 × 0.9146 + 10,000。公司按市值从大到小列
    'totals/netCny': 124655.6, 'totals/dailyPnlCny': null, 'market/loaded': false, 'market/isToday': true, 'market/fromLedger': '00941.HK,600900.SH', 'market/dailyPnlCny': null,
    'market/rates/HKD/source': 'ledger', 'completeness/savedFx': '00941.HK',
    ...change('month', '2026-07-31', 115741, { exact: true, netChange: 8914.6, inflow: 0, returned: 8914.6, confirmed: false, cashGap: 0, dividend: 0, reasons: 'quotes-saved,fx-saved' })
  }
};

/* ── 只记了一半：8 月 9 日买入 100 股，当天的快照股数加了，现金没扣 ── */
const bought = (date, cashCny) => snapshot(date, 30800 + cashCny, [[YANGTZE, 1100]], { totalMarketValueCny: 30800, cashCny });
const halfPosted = {
  id: 'half-posted', title: '只记了一半', note: '买入当天的快照加了股数，没扣现金', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28, 28, 0.84)]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 1000)], nextId: 2, positionOpeningDate: '2025-12-31', currentCashCny: 17200, currentCashAsOfDate: '2026-07-01',
    trades: [trade('tr_half', '2026-08-09', YANGTZE, 'buy', 100, 28, { cashTrackedCny: -2800, createdAt: '2026-08-09T09:00:00Z', updatedAt: '2026-08-09T09:00:00Z' })],
    dailySnapshots: [held('2026-07-31', 20000), bought('2026-08-09', 20000), bought('2026-08-11', 17200)]
  }),
  expected: {
    // 1,100 × 28 + 17,200，与买入前一样
    'totals/netCny': 48000, 'holdings/600900.SH/shares': 1100,
    ...change('month', '2026-07-31', 48000, { exact: true, netChange: 0, inflow: 0, returned: 0, confirmed: false, cashGap: 0, dividend: 0, reasons: 'posting-split' }),
    ...change('week', '2026-08-11', 48000, { exact: true, netChange: 0, inflow: 0, returned: 0, confirmed: true, cashGap: 0, dividend: 0 })
  }
};

/* ── 股票市值和负债正好抵消，现金没有填 ── */
const offset = {
  id: 'offset', title: '市值抵消负债', note: '净资产正好是 0，现金未填写', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28.65, 28.65, 0.84)]),
  ledger: ledger({ holdings: [holding(1, YANGTZE, 1000)], nextId: 2, positionOpeningDate: '2026-01-01', liabilityCny: 28650 }),
  expected: { 'totals/netCny': 0, 'totals/stockCny': 28650, 'totals/liabilityCny': 28650, 'totals/cashCny': null }
};

/* ── 日常账本遇上行情停更、行情没取到。数字与 normal 相同，只是变成估算 ── */
const AUGUST_CHANGE = { exact: true, netChange: 12640, inflow: 10000, returned: 2640, confirmed: false, cashGap: 0, dividend: 540 };
const late = {
  ...normal, id: 'late', title: '行情停更', note: '行情停在 8 月 1 日，数字按那天估算', market: { ...normal.market, updatedAt: '2026-08-01T07:00:00Z', quotes: Object.fromEntries(Object.entries(normal.market.quotes).map(([symbol, item]) => [symbol, { ...item, tradedOn: '2026-07-31' }])) },
  expected: { 'totals/netCny': 368420.6, 'market/stale': true, ...change('month', '2026-07-31', 355780.6, { ...AUGUST_CHANGE, reasons: 'quotes-stale' }) }
};
const offline = {
  ...normal, id: 'offline', title: '行情没取到', note: '价格都来自账本上次保存', market: null, ledger: { ...normal.ledger, quotes: normal.market.quotes },
  expected: { 'totals/netCny': 368420.6, 'market/dailyPnlCny': null, ...change('month', '2026-07-31', 355780.6, { ...AUGUST_CHANGE, reasons: 'quotes-stale,quotes-saved' }) }
};

/* ── 大部分报价取到了，兴业银行还停在 8 月 14 日；大秦铁路的派息沿用上次的。净资产照算，当天涨跌不合计 ── */
const partial = {
  ...normal, id: 'partial', title: '报价没取全', note: '一只沿用四天前的报价，一只沿用上次的派息',
  market: { ...normal.market, ratesUpdatedAt: '2026-08-17T07:00:00Z', quotes: Object.fromEntries(Object.entries(normal.market.quotes).map(([symbol, item]) => [symbol, {
    ...item, ...(symbol === CIB ? { priceUpdatedAt: '2026-08-14T07:00:00Z', tradedOn: '2026-08-14' } : { priceUpdatedAt: normal.market.updatedAt, tradedOn: '2026-08-18' }),
    ...(symbol === DAQIN ? { dividendSource: 'cache', dividendFetchError: 'timeout' } : {})
  }])) },
  expected: { 'totals/netCny': 368420.6, 'market/isToday': true, 'market/dailyPnlCny': null, 'completeness/missingPrevious': CIB, ...change('month', '2026-07-31', 355780.6, { ...AUGUST_CHANGE, reasons: 'quotes-saved' }) }
};

/* ── 打新当天的快照写在记账之前：7 月 31 日还没扣缴款，8 月 11 日还没收回卖出款。资产一直是 50,000 ── */
const ipoDay = {
  id: 'ipo-day', title: '打新当天', note: '当天快照写在缴款和卖出之前，资产一直没变', today: '2026-08-18',
  market: market([]),
  ledger: ledger({
    currentCashCny: 50000, currentCashAsOfDate: '2026-07-01', ipoRounds: [round('ipo_d', '2026-07-31', 500, 10, [['2026-08-11', 500, 10]])],
    dailySnapshots: [cashOnly('2026-07-30', 50000, 50000), cashOnly('2026-07-31', 50000, 50000), cashOnly('2026-08-01', 50000, 45000), cashOnly('2026-08-11', 45000, 45000), cashOnly('2026-08-12', 50000, 50000)]
  }),
  expected: {
    'totals/netCny': 50000, 'history/segments': '2026-07-30..2026-08-18', 'history/transitAdded': '2026-08-11',
    ...change('month', '2026-07-31', 50000, { exact: true, netChange: 0, inflow: 0, returned: 0, confirmed: true, cashGap: 0, dividend: 0 }),
    ...change('week', '2026-08-11', 50000, { exact: true, netChange: 0, inflow: 0, returned: 0, confirmed: true, cashGap: 0, dividend: 0, reasons: 'transit-added' })
  }
};

/* ── 清仓后到账：定稿补充稿里的宁沪高速。去年有逐笔股息，其中一笔到期后一直没有确认 ── */
const NINGHU = '600377.SH';
const lateDividend = {
  id: 'late-dividend', title: '清仓后到账', note: '宁沪高速清仓后又收到股息，去年有逐笔记录', today: '2026-08-18',
  market: market([
    quote(YANGTZE, '长江电力', 28.65, 28.8, 0.84, [payout('2026-06-12', 0.84)]),
    // 股息没有取到，不是不派息
    { ...quote(CIB, '兴业银行', 22.8, 22.78), dividendSource: 'cache', dividendUpdatedAt: '' },
    quote(NINGHU, '宁沪高速', 15.4, 15.4, 0.49)
  ]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 0), holding(2, CIB, 0, 'income'), holding(3, NINGHU, 0, 'income')], nextId: 4,
    positionOpeningDate: '2024-01-01', currentCashCny: 20000, currentCashAsOfDate: '2026-08-15',
    trades: [
      trade('tr_y', '2024-04-03', YANGTZE, 'buy', 1000, 24.8), trade('tr_c', '2024-04-03', CIB, 'buy', 500, 19.6, { bucket: 'income' }),
      trade('tr_n_in', '2024-04-03', NINGHU, 'buy', 1000, 13.7, { bucket: 'income' }), trade('tr_n_out', '2026-07-30', NINGHU, 'sell', 1000, 15.5, { bucket: 'income' })
    ],
    dividendLedger: [
      dividend('div_n25', NINGHU, '2025-07-18', 0.4, 1000, 400, { bucket: 'income' }), dividend('div_y25', YANGTZE, '2025-06-13', 0.8, 1000, 800),
      dividend('div_c25', CIB, '2025-12-19', 0.4, 500, 200, { bucket: 'income', receivedDate: '', receiptStatus: 'due', confidence: 'snapshot', confirmed: false }),
      dividend('div_y26', YANGTZE, '2026-06-12', 0.84, 1000, 840),
      dividend('div_n26', NINGHU, '2026-07-20', 0.28, 1000, 280, { bucket: 'income', payDate: '2026-08-12', receivedDate: '2026-08-12' })
    ]
  }),
  expected: {
    // 1,000 × 28.65 + 500 × 22.80，宁沪高速不计入
    'totals/stockCny': 40050, 'closed/count': 1, 'closed/600377.SH/closedOn': '2026-07-30', 'closed/600377.SH/receivedAfterCny': 280, 'closed/600377.SH/receivedCny': 680,
    // 1,000 ×（15.50 − 13.70）= 1,800，再加 400 和 280
    'positions/600377.SH/realizedPnlCny': 1800, 'closed/600377.SH/totalReturnCny': 2480,
    'dividends/receivedCny': 1120, 'dividends/projectedCny': 1120, 'dividends/lastYearTotalCny': 1200, 'pastPayouts/count': 3, 'years/2025/dividendCny': 1200,
    // 兴业银行没有股息数据，不当作 0
    'holdings/600900.SH/annualDividendCny': 840, 'holdings/601166.SH/annualDividendCny': null
  }
};

/* ── 公司档案：清仓后又买回、期初股份没有成本就卖完、港股持仓，以及旧版倒推出来的去年股息 ── */
const rebought = {
  id: 'rebought', title: '清仓后买回', note: '宁沪高速清仓后又买回，兴业银行的期初股份已卖完', today: '2026-08-18',
  market: market([
    quote(YANGTZE, '长江电力', 28.65, 28.8, 0.84, [payout('2025-07-10', 0.84), payout('2026-07-10', 0.84)]), quote(CIB, '兴业银行', 22.8, 22.78, 1.12),
    quote(NINGHU, '宁沪高速', 15.4, 15.4, 0.49), quote(HK_MOBILE, '中国移动', 86, 86, 5)
  ]),
  ledger: ledger({
    holdings: [holding(1, YANGTZE, 800), holding(2, CIB, 500, 'income'), holding(3, NINGHU, 0, 'income'), holding(4, HK_MOBILE, 0)], nextId: 5,
    positionOpeningDate: '2026-01-01', currentCashCny: 20000, currentCashAsOfDate: '2026-08-15',
    trades: [
      trade('tr_n1', '2026-02-03', NINGHU, 'buy', 1000, 13.7, { bucket: 'income' }), trade('tr_n2', '2026-07-30', NINGHU, 'sell', 1000, 15.5, { bucket: 'income' }), trade('tr_n3', '2026-08-14', NINGHU, 'buy', 500, 15.2, { bucket: 'income' }),
      trade('tr_c1', '2026-05-06', CIB, 'sell', 500, 21, { bucket: 'income' }), trade('tr_y1', '2026-03-09', YANGTZE, 'buy', 200, 24.8),
      trade('tr_m1', '2026-04-08', HK_MOBILE, 'buy', 500, 80, { ...hkd, feeCny: 100 }),
      // 同一天先买后卖，编号顺序与录入顺序相反
      trade('tr_m3', '2026-06-10', HK_MOBILE, 'buy', 500, 90, { ...hkd, createdAt: '2026-06-10T02:00:00Z' }), trade('tr_m2', '2026-06-10', HK_MOBILE, 'sell', 500, 88, { ...hkd, createdAt: '2026-06-10T03:00:00Z' })
    ],
    dividendLedger: [
      dividend('div_n', NINGHU, '2026-07-20', 0.28, 1000, 280, { bucket: 'income', payDate: '2026-08-12', receivedDate: '2026-08-12' }),
      dividend('div_c', CIB, '2026-04-28', 0.4, 500, 200, { bucket: 'income', payDate: '2026-06-18', receivedDate: '2026-06-18' }),
      dividend('div_y', YANGTZE, '2026-07-10', 0.84, 1000, 840),
      // 旧版按当前持股倒推的，那时还没开始记账
      dividend('div_guess', YANGTZE, '2025-07-10', 0.84, 1000, 840, { receivedDate: '', receiptStatus: 'due', confidence: 'estimated', confirmed: false, sharesSource: 'current' })
    ]
  }),
  expected: {
    // 去年没有一笔是使用者的收款
    'pastPayouts/count': 0,
    // 宁沪高速：第一轮赚 1,800，买回 500 股，成本 15.20，现价 15.40
    'holdings/600377.SH/shares': 500, 'holdings/600377.SH/averageCostCny': 15.2, 'holdings/600377.SH/unrealizedPnlCny': 100, 'positions/600377.SH/realizedPnlCny': 1800, 'receipts/div_n/late': true,
    // 兴业银行：500 股都没有成本，卖完了，6 月到账 200
    'closed/count': 1, 'closed/601166.SH/closedOn': '2026-05-06', 'closed/601166.SH/totalReturnCny': null, 'closed/601166.SH/receivedAfterCny': 200, 'receipts/div_c/late': true,
    // 长江电力：200 股有成本，200 ×（28.65 − 24.80）= 770
    'holdings/600900.SH/unrealizedPnlCny': null, 'holdings/600900.SH/knownCostShares': 200, 'holdings/600900.SH/knownAverageCostCny': 24.8, 'holdings/600900.SH/knownUnrealizedPnlCny': 770, 'receipts/div_y/late': false,
    'openings/600900.SH/shares': 800, 'openings/601166.SH/shares': 500, openingDate: '2026-01-01',
    // 中国移动：36,584 + 100 费用 + 41,157 = 77,841，卖掉一半收 40,242.40，赚 1,321.90
    'positions/00941.HK/realizedPnlCny': 1321.9, 'holdings/00941.HK/averageCostCny': 77.84, 'holdings/00941.HK/shares': 500
  }
};

/* ── 港股休市：A 股是今天成交的，港股停在前一个交易日。合计照给，但不能叫今日 ── */
const mixedDays = {
  ...rebought, reports: normal.reports, fundamentals: normal.fundamentals, id: 'mixed-days', title: '各市场交易日不同', note: 'A 股今天开市，港股最近一次成交是昨天',
  market: { ...rebought.market, quotes: Object.fromEntries(Object.entries(rebought.market.quotes).map(([symbol, item]) => [symbol, { ...item, priceUpdatedAt: rebought.market.updatedAt, ...(symbol === HK_MOBILE ? { previousClose: 85, tradedOn: '2026-08-17' } : { tradedOn: '2026-08-18' }) }])) },
  // 长江电力 1,000 ×（28.65 − 28.80）= −150；宁沪高速 0；中国移动 500 × 1 × 0.9146 = 457.30
  expected: { ...rebought.expected, 'market/isToday': false, 'market/dailyPnlCny': 307.3, 'holdings/600900.SH/dailyPnlCny': -150, 'holdings/00941.HK/dailyPnlCny': 457.3 }
};

/* ── 经营数据不全：基金没有年报，新公司年头短，亏损却派息，美元报表，特别股息 ── */
const THIN_FUND = '510500.SH', THIN_NEW = '02020.HK', THIN_LOSS = '00656.HK', THIN_USD = '00992.HK', THIN_SPECIAL = '00003.HK', THIN_NONE = '601006.SH';
const thin = {
  id: 'thin', title: '经营数据不全', note: '没有年报、年数不够、亏损、美元报表与特别股息', today: '2026-12-27',
  market: market([
    quote(THIN_FUND, '中证500ETF', 3.2, 3.2, 0.14, [payout('2025-01-10', 0.13), payout('2026-01-12', 0.14)]), quote(THIN_NEW, '安踏体育', 120, 120, 3.6), quote(THIN_LOSS, '复星国际', 0.4, 0.4, 0.06),
    quote(THIN_USD, '联想集团', 15, 15, 1.5), quote(THIN_SPECIAL, '香港中华煤气', 10, 10, 1.4, [payout('2026-05-20', 0.4, { currency: 'HKD', kind: 'regular' }), payout('2026-06-08', 1, { currency: 'HKD', kind: 'special' })]), quote(THIN_NONE, '大秦铁路', 6.5, 6.5, 0.39)
  ], CNY, '2026-12-25T08:00:00Z'),
  fundamentals: fundamentals(
    books(THIN_FUND, undefined, [[2025, 0.13, 3.1], [2026, 0.14, 3.2]]),
    books(THIN_NEW, 'Apparel', [[2022, 0, 220, 3.3, 0.05, 0.53], [2023, 2.4, 160, 7.7, 0.1, 0.54, 0.28, 3], [2024, 2.9, 118, 13.8, 0.18, 0.55, 0.2, 2.2], [2025, 3.9, 135, 6.9, 0.087, 0.577, 0.53, 0.5]]),
    books(THIN_LOSS, 'Conglomerates', [[2019, 0.08, 0.6], [2020, 0.05, 0.4], [2021, 0.06, 0.6], [2022, 0.06, 0.7, 0.12, 0.09, 0.2, 0.42, 1.2], [2023, 0.1, 0.8, 0.21, 0.14, 0.18, 0.47, 1.4], [2024, 0.09, 0.6, 0.1, 0.07, 0.16, 0.85, 1.1], [2025, 0.06, 0.5, -0.12, -0.085, 0.14, undefined, -1.7]], { statementCurrency: 'HKD' }),
    books(THIN_USD, 'Conglomerates', [[2022, 0.9, 8, 0.149, 0.12, 0.23, 0.84, 1.1], [2023, 0.85, 9, 0.178, 0.14, 0.22, 0.62, 1.4], [2024, 1.2, 14, 0.211, 0.16, 0.22, 0.77, 0.9], [2025, 1.58, 16, 0.166, 0.126, 0.229, 1.22, 0.6]], { statementCurrency: 'USD' }),
    books(THIN_SPECIAL, 'Gas Utilities', [[2020, 0.35, 22], [2021, 0.4, 20], [2022, 1.83, 16, 1.54, 0.12, 0.4, 0.5, 1.1, 1.43], [2023, 0.8, 15, 1.03, 0.09, 0.42, 0.6, 1.2], [2024, 0.8, 11, 0.59, 0.05, 0.44, 0.9, 1], [2025, 0.8, 11, 0.6, 0.05, 0.45, 0.9, 1.1]])
  ),
  reports: { ok: true, updatedAt: '2026-12-26T01:00:00Z', events: [
    ...[['2026-04-28', '2025 年报'], ['2026-04-29', '2026 年一季报'], ['2026-08-28', '2026 年中报'], ['2026-10-29', '2026 年三季报']].map(([date, type]) => report(THIN_NONE, date, type, 'confirmed')),
    report(THIN_USD, '2026-08-20', '中期业绩', 'confirmed')
  ] },
  ledger: ledger({ holdings: [THIN_FUND, THIN_NEW, THIN_LOSS, THIN_USD, THIN_SPECIAL, THIN_NONE].map((symbol, index) => holding(index + 1, symbol, 1000)), nextId: 7 }),
  // 3,200 + 6,500 + (120 + 0.4 + 15 + 10) × 1,000 × 0.9146
  expected: { 'totals/stockCny': 142682.84 }
};

/* ── 长期复盘（J6）：买入、接货、亏钱平仓、备兑交股、卖出各有一个，另有缺价格的和没满期限的 ── */
const contract = (id, symbol, right, date, expiry, strike, multiplier, price, events) => ({ id, symbol, right, side: 'short', date, expiry, strike, currency: 'CNY', multiplier, contracts: 1, price, net: null, fee: 0, fxRate: 1, included: false, code: '', ref: '', note: '', quotes: [], cashTrackedCny: null, createdAt: `${date}T02:00:00Z`, updatedAt: `${date}T02:00:00Z`, events: events.map(([kind, on, more = {}], index) => ({ id: `${id}_${index + 1}`, kind, date: on, contracts: 1, price: 0, fee: 0, fxRate: 1, ...more })) });
const why = (id, link, symbol, date, tag, writtenOn = date) => ({ id, link: { family: 'trades', id: link }, symbol, date, tag, text: '', wrong: '', createdOn: writtenOn, writtenOn, createdAt: `${writtenOn}T02:00:00Z`, updatedAt: `${writtenOn}T02:00:00Z` });
const LONG_DATES = ['2026-02-02', '2026-03-02', '2026-03-04', '2026-04-01', '2026-05-01', '2026-05-29', '2026-06-30', '2026-07-31'];
const longRun = {
  id: 'long-run', title: '长期复盘', note: '买卖、接货、平仓亏损和备兑，都过了 30 天', today: '2026-08-18',
  market: market([quote(YANGTZE, '长江电力', 28.65, 28.8), quote(CMB, '招商银行', 41.6, 41.9), quote(MOBILE, '中国移动', 106.4, 106), quote(MIDEA, '美的集团', 74.5, 74.84), quote(DAQIN, '大秦铁路', 6.5, 6.51), quote(SHUANGHUI, '双汇发展', 21.2, 21.32)]),
  prices: { version: 1, updatedAt: '', dates: LONG_DATES, rates: { HKD: LONG_DATES.map(() => 0.9146), USD: LONG_DATES.map(() => 7.128) }, prices: {
    [CMB]: [40, 41, 41.5, 44, 45, 43, 42, 41], [YANGTZE]: [28.5, null, 27, null, 29, null, null, 28], [MIDEA]: [null, 72, null, 63, null, 66, null, null], [MOBILE]: [null, null, null, 100, 96, null, 108, null]
  } },
  ledger: ledger({
    holdings: [holding(1, MOBILE, 500), holding(2, CMB, 0), holding(3, YANGTZE, 0), holding(4, DAQIN, 0, 'income'), holding(5, SHUANGHUI, 0, 'income')], nextId: 6, positionOpeningDate: '2026-01-01', currentCashCny: 200000, currentCashAsOfDate: '2026-01-01',
    trades: [
      trade('tr_lr_buy', '2026-02-02', CMB, 'buy', 1000, 40, { feeCny: 8 }), trade('tr_lr_put', '2026-02-27', YANGTZE, 'buy', 1000, 28), trade('tr_lr_daqin', '2026-03-02', DAQIN, 'buy', 1000, 6.5, { bucket: 'income' }),
      trade('tr_lr_call', '2026-03-27', CMB, 'sell', 1000, 42), trade('tr_lr_sell', '2026-04-01', MOBILE, 'sell', 200, 100), trade('tr_lr_new', '2026-08-10', SHUANGHUI, 'buy', 100, 21, { bucket: 'income' })
    ],
    options: [
      contract('op_lr_put', YANGTZE, 'put', '2026-02-02', '2026-02-27', 28, 1000, 0.5, [['assign', '2026-02-27', { trade: 'tr_lr_put', made: true }]]), contract('op_lr_loss', MIDEA, 'put', '2026-03-02', '2026-03-27', 70, 500, 1.2, [['close', '2026-03-20', { price: 5 }]]),
      contract('op_lr_call', CMB, 'call', '2026-03-02', '2026-03-27', 42, 1000, 0.6, [['assign', '2026-03-27', { trade: 'tr_lr_call', made: true }]])
    ],
    decisions: [why('dc_lr_1', 'tr_lr_buy', CMB, '2026-02-02', 'price'), why('dc_lr_2', 'tr_lr_sell', MOBILE, '2026-04-01', 'dear', '2026-08-01')]
  })
};

/* ── 跨年与变化归因（K2a） ──
   12 月 25 日：700 + 2,000 + 现金 1,000 ＝ 3,700。之后入金 300、收权利金 500、买大秦铁路 100 加费用 2、到账股息 20，现金 1,718。
   12 月 31 日快照里美股还是前一天的 10 美元：2,900 + 1,718 − 期权负债 300 ＝ 4,318。当天收盘 12 美元元旦才到，补 10×2×7 ＝ 140，年末 4,458。
   元旦美元 7 → 7.1：852 + 2,200 + 1,718 − 300 ＝ 4,470。今年只有汇率 12。
   近 7 天 +770 ＝ 入金 300 ＋ 股价 242（美股 142、长江电力 100）＋ 汇率 10 ＋ 股息 20 ＋ 期权 200 − 费用 2 */
const MICROSOFT = 'MSFT'; const YEAR_END = { CNY: 1, USD: 7, HKD: 0.9 }; const TAKEN = { priceUpdatedAt: '2027-01-01T01:00:00Z' };
const newYear = {
  id: 'new-year', title: '跨年', note: '美股年末收盘元旦才收到，一周里有入金、股息、期权和买卖', today: '2027-01-01',
  market: market([{ ...quote(MICROSOFT, '微软', 12, 10), market: 'US', currency: 'USD', tradedOn: '2026-12-31', ...TAKEN }, { ...quote(YANGTZE, '长江电力', 21, 21), tradedOn: '2026-12-31', ...TAKEN }, { ...quote(DAQIN, '大秦铁路', 10, 10), tradedOn: '2026-12-31', ...TAKEN }], { ...YEAR_END, USD: 7.1 }, '2027-01-01T01:00:00Z'),
  prices: { version: 1, updatedAt: '', dates: ['2026-12-25'], rates: { HKD: [0.9], USD: [7] }, prices: { [MICROSOFT]: [10], [YANGTZE]: [20] } },
  ledger: ledger({
    holdings: [holding(1, MICROSOFT, 10), holding(2, YANGTZE, 100), holding(3, DAQIN, 0)], nextId: 4, positionOpeningDate: '2026-01-01', currentCashCny: 1718, currentCashAsOfDate: '2026-12-30', rates: YEAR_END,
    cashFlows: [flow('cf_ny', '2026-12-26', 'deposit', 300)], trades: [trade('tr_ny', '2026-12-29', DAQIN, 'buy', 10, 10, { feeCny: 2 })], dividendLedger: [dividend('div_ny', YANGTZE, '2026-12-30', 0.2, 100, 20)],
    options: [{ ...contract('op_ny', YANGTZE, 'put', '2026-12-28', '2027-01-29', 19, 1000, 0.5, []), quotes: [{ date: '2026-12-31', price: 0.3 }] }],
    dailySnapshots: [
      snapshot('2026-12-25', 3700, [[MICROSOFT, 10], [YANGTZE, 100]], { totalMarketValueCny: 2700, cashCny: 1000, rates: YEAR_END }),
      snapshot('2026-12-31', 4318, [[MICROSOFT, 10], [YANGTZE, 100], [DAQIN, 10]], { totalMarketValueCny: 2900, cashCny: 1718, optionLiabilityCny: 300, rates: YEAR_END })
    ]
  })
};

/* 年末两只美股一涨一跌正好抵消：10×(12−10)×7 ＝ 140，10×(8−10)×7 ＝ −140，合计仍是 1,400 + 1,800 ＝ 3,200。
   港股没写成交日，20 → 21 的 100×1×0.9 ＝ 90 分不清是哪天的，暂算在今年，写明待核实 */
const PINDUODUO = 'PDD'; const TENCENT_HK = '00700.HK';
const levelClose = {
  id: 'level-close', title: '年末抵消', note: '年末两只一涨一跌正好抵消，另一只没写成交日', today: '2027-01-01',
  market: { ...market([{ ...quote(MICROSOFT, '微软', 12, 10), market: 'US', currency: 'USD', tradedOn: '2026-12-31', ...TAKEN }, { ...quote(PINDUODUO, '拼多多', 8, 10), market: 'US', currency: 'USD', tradedOn: '2026-12-31', ...TAKEN }, { ...quote(TENCENT_HK, '腾讯控股', 21, 20), market: 'HK', currency: 'HKD', tradedOn: '' }], YEAR_END, '2027-01-01T01:00:00Z') },
  prices: { version: 1, updatedAt: '', dates: ['2026-12-31'], rates: { HKD: [0.9], USD: [7] }, prices: { [MICROSOFT]: [10], [PINDUODUO]: [10], [TENCENT_HK]: [20] } },
  ledger: ledger({
    holdings: [holding(1, MICROSOFT, 10), holding(2, PINDUODUO, 10), holding(3, TENCENT_HK, 100)], nextId: 4, positionOpeningDate: '2025-01-01', currentCashCny: 0, currentCashAsOfDate: '2025-12-31', rates: YEAR_END,
    dailySnapshots: ['2025-12-31', '2026-12-31'].map((date) => snapshot(date, 3200, [[MICROSOFT, 10], [PINDUODUO, 10], [TENCENT_HK, 100]], { totalMarketValueCny: 3200, cashCny: 0, rates: YEAR_END }))
  })
};

export const SAMPLES = [normal, empty, allCash, missingCost, crossYear, calibrated, deleted, gaps, underwater, closed, sparse, revised, ipoSpan, fallback, amended, ahead, savedOnly, halfPosted, offset, late, offline, partial, ipoDay, lateDividend, rebought, mixedDays, thin];
/* 有期权的样例旧版读不全，不参加和旧版的逐项对照 */
export const OPTION_SAMPLES = [longRun, newYear, levelClose];

/* 读不懂或不能直接当账本的原文。status 与 kind 是期望的判别结果。 */
export const RAW_SAMPLES = [
  { id: 'absent', title: '没有账本', raw: null, status: 'absent' },
  { id: 'null-literal', title: '内容为空值', raw: 'null', status: 'damaged' },
  { id: 'damaged', title: '内容损坏', raw: '{"version":5,"holdings":[{"symbol":"600900.SH"', status: 'damaged' },
  { id: 'malformed', title: '记录格式不对', raw: JSON.stringify({ ...ledger({}), trades: { a: 1 } }), status: 'damaged' },
  { id: 'future', title: '版本过新', raw: JSON.stringify({ ...ledger({}), version: 6 }), status: 'future' }
];

export const sampleRaw = (sample) => JSON.stringify(sample.ledger);
