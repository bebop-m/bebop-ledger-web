/* 每类记录改动一项，用来证明对照看得见这类错误。改的是副本，样本本身不动。 */
export const MUTATIONS = [
  { id: 'holdings', sample: 'missing-cost', label: '期初股数加 1', change: (data) => { data.holdings[0].quantity += 1; } },
  { id: 'trades', sample: 'normal', label: '一笔成交股数加 100', change: (data) => { data.trades.at(-1).shares += 100; } },
  { id: 'price', sample: 'normal', label: '一笔成交价加 0.01', change: (data) => { data.trades.at(-1).price += 0.01; } },
  { id: 'cashFlows', sample: 'normal', label: '一笔入金少 1 分', change: (data) => { data.cashFlows[0].amountCny -= 0.01; } },
  { id: 'cash', sample: 'normal', label: '现金多 1 分', change: (data) => { data.currentCashCny += 0.01; } },
  { id: 'liability', sample: 'normal', label: '负债多 1 分', change: (data) => { data.liabilityCny += 0.01; } },
  { id: 'dividendLedger', sample: 'normal', label: '一笔实收少 1 分', change: (data) => { data.dividendLedger[0].netCny -= 0.01; } },
  { id: 'confirmed', sample: 'normal', label: '待核对改为已确认', change: (data) => { data.dividendLedger.at(-1).confirmed = true; } },
  { id: 'ipoRounds', sample: 'calibrated', label: '打新卖出股数加 1', change: (data) => { data.ipoRounds[0].sells[0].shares += 1; } },
  { id: 'yearlyManual', sample: 'normal', label: '年度回填股息多 1 元', change: (data) => { data.yearlyManual[0].dividendCny += 1; } },
  { id: 'dailySnapshots', sample: 'normal', label: '删掉一天快照', change: (data) => { data.dailySnapshots.splice(3, 1); } },
  { id: 'deletions', sample: 'deleted', label: '丢失一个删除标记', change: (data) => { data.recordTombstones.tradeIds = []; } },
  { id: 'ignored', sample: 'deleted', label: '丢失派息忽略名单', change: (data) => { data.dividendLedgerIgnored = []; data.dividendLedgerTombstones = []; } },
  { id: 'ignored-only', sample: 'deleted', label: '只丢失派息忽略名单，删除标记还在', change: (data) => { data.dividendLedgerIgnored.pop(); } },
  { id: 'cash-deletion', sample: 'deleted', label: '丢失出入金删除标记', change: (data) => { data.recordTombstones.cashFlowIds = []; } },
  { id: 'ipo-deletion', sample: 'deleted', label: '丢失打新删除标记', change: (data) => { data.recordTombstones.ipoRoundIds = []; } },
  { id: 'holding-deletion', sample: 'deleted', label: '丢失持仓删除名单', change: (data) => { data.recordTombstones.holdingSymbols = []; } },
  { id: 'holding-deletion-record', sample: 'deleted', label: '丢失持仓删除记录，名单还在', change: (data) => { data.recordTombstones.holdingDeletes = []; } },
  { id: 'holding-deleted-at', sample: 'deleted', label: '持仓删除时间改晚四天', change: (data) => { data.recordTombstones.holdingDeletes[0].deletedAt = '2026-07-05T02:00:00Z'; } },
  { id: 'holding-deleted-symbol', sample: 'deleted', label: '持仓删除记录换了公司', change: (data) => { data.recordTombstones.holdingDeletes[0].symbol = '601398.SH'; } },
  { id: 'dividend-tombstone', sample: 'deleted', label: '丢失派息删除标记，忽略名单还在', change: (data) => { data.dividendLedgerTombstones = []; } },
  { id: 'dividend-tombstone-source', sample: 'deleted', label: '派息删除标记换了来源', change: (data) => { data.dividendLedgerTombstones[0].sourceId = '600900.SH|2026-06-13|0.5|CNY'; } },
  { id: 'dividend-tombstone-date', sample: 'deleted', label: '派息删除标记的日期晚一天', change: (data) => { data.dividendLedgerTombstones[0].incomeDate = '2026-06-13'; } },
  { id: 'dividend-tombstone-time', sample: 'deleted', label: '派息删除标记的时间被改', change: (data) => { data.dividendLedgerTombstones[0].deletedAt = '2026-07-05T02:00:00Z'; } },
  { id: 'even-price', sample: 'closed', label: '保本清仓的卖价加 0.01', change: (data) => { data.trades.find((item) => item.id === 'tr_even_out').price += 0.01; } },
  { id: 'even-basis', sample: 'closed', label: '保本清仓丢了买入记录，改成期初持股', change: (data) => { data.trades = data.trades.filter((item) => item.id !== 'tr_even_in'); data.holdings.push({ ...data.holdings[0], localId: 99, symbol: '600900.SH', quantity: 100 }); } },
  { id: 'opening-date', sample: 'normal', label: '持仓起点晚一天', change: (data) => { data.positionOpeningDate = '2026-01-01'; } },
  { id: 'note', sample: 'normal', label: '一条备注被改写', change: (data) => { data.trades[0].note = '已改'; } }
];

export function mutate(ledger, id) {
  const mutation = MUTATIONS.find((item) => item.id === id);
  if (!mutation) return null;
  const copy = JSON.parse(JSON.stringify(ledger));
  const before = JSON.stringify(copy);
  try { mutation.change(copy); } catch { return null; }
  return JSON.stringify(copy) === before ? null : { ledger: copy, label: mutation.label };
}
