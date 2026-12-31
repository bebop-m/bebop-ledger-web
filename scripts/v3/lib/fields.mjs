/* 字段清单：把读模型摊平成「路径 → 值」。新旧两侧、手算答案都用这套路径。 */
const KEYED = {
  holdings: 'symbol', positions: 'symbol', receipts: 'id', cashFlows: 'id', trades: 'id', ipoRounds: 'id', years: 'year', closed: 'symbol', openings: 'symbol'
};
const list = (values) => [...values].map(String).sort().join(',');

/* 一组带键的条目逐字段展开。按内容排序后再编号，只是换了先后顺序不算差异。 */
export function putKeyed(fields, prefix, items, id) {
  fields[`${prefix}/count`] = items.length;
  const sorted = items.map((item) => [JSON.stringify(item), item]).sort(([a], [b]) => (a < b ? -1 : Number(a > b)));
  sorted.forEach(([, item]) => {
    const isEntry = Boolean(item) && typeof item === 'object';
    const base = `${prefix}/${isEntry ? item[id] : item}`;
    let path = base;
    for (let index = 2; `${path}/${id}` in fields; index += 1) path = `${base}#${index}`;
    Object.entries(isEntry ? { [id]: item[id], ...item } : { [id]: item })
      .forEach(([key, value]) => { fields[`${path}/${key}`] = value && typeof value === 'object' ? JSON.stringify(value) : value; });
  });
}

/* 原文里的删除标记，一个字段都不丢。载入时会清洗，有些字段（例如股息标记上的时间）
   在内存里已经看不到，只比载入后的结果会漏掉。 */
export function originalDeletions(raw) {
  const fields = {};
  const source = JSON.parse(raw);
  const rows = (value) => (Array.isArray(value) ? value : []);
  const marks = source.recordTombstones && typeof source.recordTombstones === 'object' ? source.recordTombstones : {};
  Object.entries(marks).forEach(([key, items]) => putKeyed(fields, `deletionsRaw/${key}`, rows(items), key === 'holdingDeletes' ? 'symbol' : 'id'));
  putKeyed(fields, 'deletionsRaw/dividendLedgerIgnored', rows(source.dividendLedgerIgnored), 'id');
  putKeyed(fields, 'deletionsRaw/dividendLedgerTombstones', rows(source.dividendLedgerTombstones), 'sourceId');
  return fields;
}

export function flattenView(inspection, view) {
  const fields = { 'inspect/status': inspection.status };
  if (!view) return fields;
  fields['inspect/kind'] = inspection.kind;
  const put = (path, value) => {
    if (Array.isArray(value)) fields[path] = list(value);
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, child]) => put(`${path}/${key}`, child));
    else fields[path] = value;
  };
  ['totals', 'completeness'].forEach((key) => put(key, view[key]));
  const { holdingDeletes, dividendTombstones, ...deletedIds } = view.deletions;
  put('deletions', deletedIds);
  putKeyed(fields, 'deletions/holdingDeletes', holdingDeletes, 'symbol');
  putKeyed(fields, 'deletions/dividendTombstones', dividendTombstones, 'sourceId');
  Object.entries(KEYED).forEach(([family, id]) => {
    fields[`${family}/count`] = view[family].length;
    view[family].forEach(({ [id]: key, sells, ...rest }) => { put(`${family}/${key}`, rest); if (sells) putKeyed(fields, `${family}/${key}/sells`, sells, 'id'); });
  });
  const { items, past, ...metrics } = view.dividends;
  put('dividends', metrics);
  fields['payouts/count'] = items.length;
  items.forEach(({ sourceId, ...rest }) => put(`payouts/${sourceId}`, rest));
  fields['pastPayouts/count'] = past.items.length;
  past.items.forEach(({ sourceId, ...rest }) => put(`pastPayouts/${sourceId}`, rest));
  fields.openingDate = view.openingDate;
  fields['snapshots/count'] = view.snapshotDates.length;
  fields['snapshots/dates'] = list(view.snapshotDates);
  // 走势与区间变化：断开的各段写成起止日，读不出净资产的日子单独列出
  const { points, ranges } = view.history;
  const usable = points.filter((point) => point.netCny !== null);
  const parts = Object.values(Object.groupBy(usable, (point) => point.segment)).map((part) => (part.length > 1 ? `${part[0].date}..${part.at(-1).date}` : part[0].date));
  fields['history/points'] = usable.length;
  fields['history/unreadable'] = points.filter((point) => point.netCny === null).map((point) => point.date).join(',');
  fields['history/segments'] = parts.join('|');
  fields['history/transitAdded'] = points.filter((point) => point.makeup === 'added').map((point) => point.date).join(',');
  ranges.forEach(({ id, start, end, flows, manual, reasons, ...rest }) => put(`history/${id}`, {
    ...rest, startDate: start && start.date, startNetCny: start && start.netCny, startRecordedNetCny: start && start.recordedNetCny, endNetCny: end.netCny, flows: flows.length,
    manual: { returnCny: null, diffCny: null, inflowCny: null, startNetCny: null, ...manual }, reasons: reasons.map((item) => item.code).join(',')
  }));
  put('market', view.market);
  return fields;
}

/* 只有新版才有的判断，旧版没有对应物，数值不参与新旧比较，由手算答案约束。
   但字段本身必须在：账本级固定几个，另外每只持仓、每个年度各有几个。 */
const RANGE_FIELDS = [
  'boundary', 'exactStart', 'netChangeCny', 'netInflowCny', 'returnCny', 'confirmed', 'cashGapCny', 'dividendCny',
  'startDate', 'startNetCny', 'startRecordedNetCny', 'endNetCny', 'flows', 'manual/returnCny', 'manual/diffCny', 'manual/inflowCny', 'manual/startNetCny', 'reasons'
];
const NEW_ONLY = {
  ledger: [
    ...['points', 'unreadable', 'segments', 'transitAdded'].map((key) => `history/${key}`),
    ...['week', 'month', 'quarter', 'year'].flatMap((id) => RANGE_FIELDS.map((key) => `history/${id}/${key}`)),
    ...['loaded', 'date', 'time', 'isToday', 'stale', 'ahead', 'fromLedger', 'dailyPnlCny', 'dailyBaseCny', 'dailyRate', 'rates/HKD/value', 'rates/HKD/source', 'rates/USD/value', 'rates/USD/source'].map((key) => `market/${key}`),
    'inspect/kind', 'totals/knownNetCny', 'totals/knownStockCny', 'totals/knownDailyPnlCny',
    ...['cashKnown', 'missingPrice', 'missingPrevious', 'defaultFx', 'savedFx', 'inventoryValid', 'oversoldOn'].map((key) => `completeness/${key}`)
  ],
  holdings: ['priceCny', 'fxSource', 'averageCostCny', 'unrealizedPnlCny', 'costCoverage', 'knownCostShares', 'knownAverageCostCny', 'knownUnrealizedPnlCny'],
  years: ['tradePnlComplete'],
  // 期初持股里有多少没有成本、有成本的值多少（F1）
  openings: ['unknown', 'costCny', 'rest']
};
export function isNewOnly(path) {
  const parts = path.split('/');
  return NEW_ONLY.ledger.includes(path) || (parts.length === 3 && ['holdings', 'years', 'openings'].includes(parts[0]) && NEW_ONLY[parts[0]].includes(parts[2]));
}

/* 按旧侧实际有的持仓与年度，列出新侧必须多给的字段。 */
export function requiredNewOnly(before) {
  const keysOf = (family, marker) => Object.keys(before).map((path) => path.split('/'))
    .filter((parts) => parts.length === 3 && parts[0] === family && parts[2] === marker).map((parts) => parts[1]);
  return [
    ...NEW_ONLY.ledger,
    ...keysOf('holdings', 'shares').flatMap((symbol) => NEW_ONLY.holdings.map((field) => `holdings/${symbol}/${field}`)),
    ...keysOf('years', 'dividendCny').flatMap((year) => NEW_ONLY.years.map((field) => `years/${year}/${field}`)),
    ...keysOf('openings', 'shares').flatMap((symbol) => NEW_ONLY.openings.map((field) => `openings/${symbol}/${field}`))
  ];
}

/* 供报告使用的中文字段说明 */
export const FIELD_GUIDE = {
  inspect: '账本判别：状态与类型', totals: '净资产、股票、现金、在途、负债、当日涨跌',
  completeness: '完整度：缺价、缺昨收、默认汇率、现金是否填写、库存是否超卖', holdings: '逐股股数、价格、市值、涨跌、占比、汇率、成本、股息率与年化股息',
  positions: '按成交回放的股数、成本、已实现盈亏', dividends: '全年实收、待核对、已公告、预估与合计',
  payouts: '逐笔派息的状态、仓位、日期、股数、净额', pastPayouts: '去年的逐笔派息，含一直没有确认的', closed: '已清仓公司的清仓日、清仓后到账、累计实收与总回报', receipts: '逐笔实收，含登记股数、每股派息与是否清仓后到账', cashFlows: '逐笔出入金', trades: '逐笔成交、费用、汇率、现金影响', openings: '开始记账时已有的持股', openingDate: '开始记账的日期',
  ipoRounds: '逐轮打新的剩余、在途与收益', years: '逐年股息、净入金、收益、年初年末与字段来源', deletions: '载入后的删除标记、删除时间与忽略名单', deletionsRaw: '原文里的删除标记，逐字段',
  snapshots: '每日快照的数量与日期', records: '载入后的原始记录逐条摘要', snapshotFields: '存档里其余全部字段的摘要',
  history: '走势断点与四个区间的起止、变化、净入金、收益和待核对原因', market: '行情日期、是否过期、涨跌基数与汇率来源',
  evidence: '旧侧按成交给出的清仓证据，只用来核对差异说明，不参与比较'
};
