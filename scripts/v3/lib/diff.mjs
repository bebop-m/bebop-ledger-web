/* 逐字段比较。结论只有三种：一致、已说明、未说明。
   「已说明」必须命中一条具体规则，并且旧值正好是规则所称的那个值，不接受笼统放行。 */
import { isNewOnly, requiredNewOnly } from './fields.mjs';

const listed = (value, item) => String(value || '').split(',').includes(item);

/* 清仓类差异只认旧侧按成交给出的证据，不看新侧自己怎么说。
   证据说该是什么，新侧五个字段就必须正好是什么，差一个都算未说明。 */
const EVIDENCE = 'evidence/';
const evidenceOf = (before, symbol) => {
  const at = `${EVIDENCE}positions/${symbol}`;
  return `${at}/omitted` in before ? {
    omitted: before[`${at}/omitted`] && before[`${at}/closed`], amount: before[`${at}/realizedPnlCny`],
    complete: before[`${at}/complete`], someKnown: before[`${at}/someKnown`]
  } : null;
};
const evidenceSymbols = (before) => Object.keys(before).filter((key) => key.startsWith(`${EVIDENCE}positions/`) && key.endsWith('/omitted')).map((key) => key.split('/')[2]);
const realizedFrom = (proof) => (!proof.complete && !proof.someKnown ? null : proof.amount);
const closedKind = (proof) => (proof.complete ? 'even' : proof.someKnown ? 'partial' : 'unknown');
const closedFields = (proof) => ({ shares: 0, unknownCostShares: 0, costCny: 0, realizedPnlCny: realizedFrom(proof), realizedPnlComplete: proof.complete });
const closedRule = (id, kind, reason) => ({ id, reason,
  test: ({ path, old, next, before }) => {
    const [family, symbol, field] = path.split('/');
    const proof = family === 'positions' && field && old === undefined ? evidenceOf(before, symbol) : null;
    if (!proof?.omitted || closedKind(proof) !== kind) return false;
    const due = closedFields(proof);
    return field in due && (Object.is(next, due[field]) || (next === 0 && due[field] === 0));
  } });

const RULES = [
  { id: 'cash-unknown', reason: '现金未填写。旧版显示 0，新版留空', test: ({ path, next, old, now }) => path === 'totals/cashCny' && next === null && old === 0 && now['completeness/cashKnown'] === false },
  { id: 'price-missing-total', reason: '有持仓缺报价。旧版按 0 计入合计，新版不给完整合计，已知部分与旧版相等',
    test: ({ path, next, old, now }) => next === null && Boolean(now['completeness/missingPrice'])
      && ((path === 'totals/netCny' && old === now['totals/knownNetCny']) || (path === 'totals/stockCny' && old === now['totals/knownStockCny'])) },
  { id: 'daily-missing-total', reason: '有持仓缺昨收。旧版只加已知部分，新版不给完整涨跌，已知部分与旧版相等',
    test: ({ path, next, old, now }) => path === 'totals/dailyPnlCny' && next === null && Boolean(now['completeness/missingPrevious']) && old === now['totals/knownDailyPnlCny'] },
  { id: 'previous-saved-total', reason: '有持仓缺这次的昨收。旧版拿账本上次保存的昨收顶替，新版不给完整涨跌，两边差额正好是这几只',
    test: ({ path, next, old, before, now }) => path === 'totals/dailyPnlCny' && next === null && Boolean(now['completeness/missingPrevious'])
      && Math.abs(old - now['totals/knownDailyPnlCny'] - now['completeness/missingPrevious'].split(',').reduce((total, symbol) => total + (before[`holdings/${symbol}/dailyPnlCny`] || 0), 0)) < 0.02 },
  { id: 'price-missing', reason: '该持仓缺报价。旧版显示 0，新版留空',
    test: ({ path, next, old, now }) => { const [family, symbol, field] = path.split('/'); return family === 'holdings' && ['price', 'marketValueCny', 'netAssetWeight'].includes(field) && next === null && (old === 0 || old === null) && listed(now['completeness/missingPrice'], symbol); } },
  { id: 'price-missing-closed', reason: '已清仓且没有报价。旧版价格显示 0，新版留空，市值与占比仍为 0',
    test: ({ path, next, old, before }) => { const [family, symbol, field] = path.split('/'); return family === 'holdings' && field === 'price' && next === null && old === 0 && before[`holdings/${symbol}/shares`] === 0; } },
  { id: 'previous-missing', reason: '该持仓缺昨收。旧版涨跌显示 0，新版留空',
    test: ({ path, next, old, now }) => { const [family, symbol, field] = path.split('/'); return family === 'holdings' && field === 'dailyPnlCny' && next === null && old === 0 && listed(now['completeness/missingPrevious'], symbol); } },
  { id: 'previous-saved', reason: '该持仓缺这次的昨收。旧版拿账本上次保存的昨收顶替，新版留空',
    test: ({ path, next, old, now }) => { const [family, symbol, field] = path.split('/'); return family === 'holdings' && field === 'dailyPnlCny' && next === null && Boolean(old) && listed(now['completeness/missingPrevious'], symbol); } },
  { id: 'dividend-missing', reason: '该持仓没有股息数据。旧版股息率与年化股息显示 0，新版留空',
    test: ({ path, next, old, before }) => { const [family, symbol, field] = path.split('/'); return family === 'holdings' && ['dividendPerShareCny', 'yieldRate', 'annualDividendCny'].includes(field) && next === null && old === 0 && before[`${EVIDENCE}dividends/${symbol}/missing`] === true; } },
  { id: 'yield-no-price', reason: '该持仓缺报价，算不出股息率。旧版显示 0，新版留空',
    test: ({ path, next, old, before }) => { const [family, symbol, field] = path.split('/'); return family === 'holdings' && field === 'yieldRate' && next === null && old === 0 && before[`holdings/${symbol}/price`] === 0; } },
  { id: 'dividend-no-record', reason: '该年没有股息记录。旧版显示 0，新版留空',
    test: ({ path, next, old, now }) => { const [family, year, field] = path.split('/'); return family === 'years' && field === 'dividendCny' && next === null && old === 0 && ['missing', 'archive'].includes(now[`years/${year}/sources/dividendCny`]); } },
  closedRule('closed-even', 'even', '已清仓、成本完整、盈亏恰好为 0 的公司。旧版从汇总中丢掉，新版保留并给出 0'),
  closedRule('closed-partial', 'partial', '已清仓、部分卖出没有成本、已知部分盈亏为 0 的公司。旧版从汇总中丢掉，新版保留并标不完整'),
  closedRule('closed-unknown', 'unknown', '已清仓且成本未知的公司。旧版从汇总中丢掉，新版保留，盈亏留空'),
  { id: 'closed-count', reason: '公司数多出的部分，正好是旧版丢掉的已清仓公司',
    test: ({ path, old, next, before, now }) => path === 'positions/count' && next - old > 0
      && next - old === evidenceSymbols(before).filter((symbol) => evidenceOf(before, symbol).omitted && `positions/${symbol}/shares` in now).length },
  { id: 'realized-unknown', reason: '卖出的股份全部没有成本。旧版已实现盈亏显示 0，新版留空',
    test: ({ path, old, next, before }) => { const [family, symbol, field] = path.split('/'); if (family !== 'positions' || field !== 'realizedPnlCny' || next !== null || old !== 0) return false; const proof = evidenceOf(before, symbol); return Boolean(proof) && realizedFrom(proof) === null; } }
];

/* 旧侧没有、但新侧必须有的字段。旧汇总丢掉的公司直接从旧侧成交记录里找，
   不依赖清仓证据，证据本身缺失时也查得出来。 */
const requiredCache = new WeakMap(); // 自检会拿同一份旧侧比上千次
function requiredFields(before) {
  if (!requiredCache.has(before)) requiredCache.set(before, listRequired(before));
  return requiredCache.get(before);
}
function listRequired(before) {
  const traded = Object.keys(before).filter((path) => /^trades\/.+\/symbol$/.test(path)).map((path) => before[path]);
  const omitted = [...new Set([...traded, ...evidenceSymbols(before)])].filter((symbol) => before[`positions/${symbol}/shares`] === undefined);
  return [...requiredNewOnly(before), ...omitted.flatMap((symbol) => Object.keys(closedFields({})).map((field) => `positions/${symbol}/${field}`))];
}

/* 判别结果只有这几种能解释为拒绝打开，缺失或别的值都不算 */
const REFUSED = ['absent', 'damaged', 'future'];

export function diffFields(before, now) {
  const result = { matched: 0, explained: [], unexplained: [], newOnly: 0 };
  /* 读不懂的原文：旧版退回出厂模板，新版停住。只在这种情况下允许整份不可比。 */
  if (now['inspect/status'] !== 'ok') {
    const entry = { path: 'inspect/status', old: before['inspect/status'], next: now['inspect/status'] };
    if (before['inspect/status'] === 'template-fallback' && REFUSED.includes(now['inspect/status'])) result.explained.push({ ...entry, rule: 'refused', reason: '内容读不懂。旧版退回出厂模板，新版停在原文，不生成数据' });
    else if (now['inspect/status'] === 'future' && before['inspect/status'] === 'ok') result.explained.push({ ...entry, rule: 'refused-future', reason: '版本比当前新。旧版照常打开并按旧格式改写，新版拒绝打开' });
    else if (now['inspect/status'] === 'damaged' && before['inspect/status'] === 'ok') result.explained.push({ ...entry, rule: 'refused-malformed', reason: '记录格式不对。旧版当作没有记录并改写，新版停在原文' });
    else result.unexplained.push(entry);
    return result;
  }
  /* 两侧都没有的路径不会出现在下面的逐项比较里，所以应有而缺少的字段要先单独查。
     null、0、false 都是明确的答案，只有字段不在才算缺失。 */
  requiredFields(before).filter((path) => before[path] === undefined && now[path] === undefined)
    .forEach((path) => result.unexplained.push({ path, old: '（旧版没有，新版应有）', next: '（无此字段）' }));
  for (const path of [...new Set([...Object.keys(before), ...Object.keys(now)])].sort()) {
    if (path.startsWith(EVIDENCE) && !(path in now)) continue;
    const old = before[path];
    const next = now[path];
    if (old === undefined && next === undefined) continue;
    if (Object.is(old, next) || (old === 0 && next === 0)) { result.matched += 1; continue; }
    if (old === undefined && isNewOnly(path)) { result.newOnly += 1; continue; }
    const rule = RULES.find((item) => item.test({ path, old, next, now, before }));
    if (rule) result.explained.push({ path, old, next, rule: rule.id, reason: rule.reason });
    else result.unexplained.push({ path, old: old === undefined ? '（无此字段）' : old, next: next === undefined ? '（无此字段）' : next });
  }
  return result;
}

/* 自检：逐个删除新侧的每一个字段，未说明差异都必须因此增加。返回没被发现的字段。 */
export function probeDeletions(before, now) {
  const base = diffFields(before, now).unexplained.length;
  const paths = Object.keys(now);
  const missed = paths.filter((path) => {
    const { [path]: _removed, ...rest } = now;
    return diffFields(before, rest).unexplained.length <= base;
  });
  return { total: paths.length, missed };
}

export function checkExpected(expected, now) {
  return Object.entries(expected).filter(([path, value]) => !Object.is(now[path], value))
    .map(([path, value]) => ({ path, expected: value, actual: now[path] === undefined ? '（无此字段）' : now[path] }));
}

const DELETION_FAMILIES = ['tradeIds', 'cashFlowIds', 'ipoRoundIds', 'holdingSymbols', 'holdingDeletes', 'dividendTombstones', 'dividendLedgerIgnored', 'dividendLedgerTombstones'];
const DELETION_FIELDS = ['id', 'symbol', 'sourceId', 'deletedAt', 'incomeDate'];

/* 去掉能识别公司、日期和记录的部分，只留字段类别与是否一致。 */
export function redactPath(path) {
  const parts = path.split('/');
  // 删除标记的键是公司代码、来源或记录编号，字段名也可能来自原文，只认识的才写出来
  if (parts.length > 3 && parts[0].startsWith('deletions')) return `${parts[0]}/${DELETION_FAMILIES.includes(parts[1]) ? parts[1] : '其它'}/*/${DELETION_FIELDS.includes(parts.at(-1)) ? parts.at(-1) : '其它'}`;
  if (parts[0] === 'deletionsRaw') return `${parts[0]}/${DELETION_FAMILIES.includes(parts[1]) ? parts[1] : '其它'}/${parts.at(-1) === 'count' ? 'count' : '*'}`;
  const keyed = ['holdings', 'positions', 'receipts', 'cashFlows', 'trades', 'ipoRounds', 'years', 'payouts', 'pastPayouts', 'closed', 'records'];
  if (parts.length > 2 && keyed.includes(parts[0])) return parts[0] === 'records' ? `${parts[0]}/${parts[1]}/*` : `${parts[0]}/*/${parts.at(-1)}`;
  return path;
}
