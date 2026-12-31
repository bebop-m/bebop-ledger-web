/* 替换原账之前的完整校验（E1）。旧版读到认不出的值会悄悄换成 0、1 或“买入”，这里逐条报出来。
   旧账里本来就有的瑕疵不拦：拦住等于不让人打开自己的账。规则是新的一份不能比现在的更差。
   返回的问题只含记录标识和字段名，不含金额。 */
import { formatDateLabel, normalizeSymbol, sanitizeTradeEntry, sanitizeHolding, dividendIgnoreKey } from '../utils.js';
import { validateTradeInventory } from '../compute.js';
import { EVENTS, cleanOption } from '../selectors/options.js';
import { RECORD_FAMILIES } from './ledger-inspect.js';
import { checksum, isRecord, writerFor } from './snapshot.js';

const one = (...values) => new Set(values);
const BUCKET = one('core', 'income');
const TRACKED = { cashTrackedCny: 'number' };
/* 字段 → 要求。positive 必须大于 0，size 不小于 0，number 可正可负，date 是日期。
   带 ! 的不能空着；带 ~ 的可以没有这个字段，但不能写成空值，旧版会把那个空值读成 0 */
const FIELDS = {
  holdings: { localId: 'size', bucket: BUCKET },
  trades: { date: 'date!', side: one('buy', 'sell', '!'), shares: 'positive', price: 'positive!', fxRate: 'positive~', feeCny: 'size', currency: 'currency', bucket: BUCKET, ...TRACKED },
  cashFlows: { date: 'date!', amountCny: 'number!', type: one('deposit', 'in', 'inflow', 'withdraw', 'withdrawal', 'out', 'outflow'), ...TRACKED },
  ipoRounds: { buyDate: 'date', shares: 'positive!', costPerShare: 'positive!', feeCny: 'size', ...TRACKED },
  options: { right: one('put', 'call', '!'), expiry: 'date!', strike: 'positive!', multiplier: 'positive!', contracts: 'positive!', date: 'date!', settledOn: 'date', price: 'size', net: 'positive', fee: 'size', fxRate: 'positive!', currency: 'currency', ...TRACKED },
  investModels: { from: 'date!', createdOn: 'date', stockMax: 'size', incomeMax: 'size', cashFloor: 'size', dividendGoal: 'size' },
  decisions: { date: 'date!', createdOn: 'date', writtenOn: 'date', link: 'record', facts: 'record' },
  dividendLedger: {
    exDate: 'date!', payDate: 'date', receivedDate: 'date', amountPerShare: 'positive!', shares: 'size~', fxRate: 'size', taxRate: 'size', grossCny: 'number', netCny: 'number~', currency: 'currency', bucket: BUCKET,
    receiptStatus: one('received', 'pending', 'due'), confidence: one('confirmed', 'snapshot', 'carryForward', 'estimated', 'manual'), ...TRACKED
  },
  dailySnapshots: { date: 'date!', netCny: 'number', totalMarketValueCny: 'number', liabilityCny: 'size', cashCny: 'number', rates: 'record', holdings: 'list' },
  yearlyManual: { year: 'positive!', dividendCny: 'size', dividendYieldRate: 'size', yearEndNetCny: 'number', netInflowCny: 'number', capitalReturnCny: 'number', capitalReturnRate: 'number' },
  yearlyHoldings: { year: 'positive!', date: 'date', totalMarketValueCny: 'size', holdings: 'list' }
};
FIELDS.yearlyArchives = FIELDS.yearlyManual;
/* 期初每股成本：原币价格和当时的汇率 */
const OPENING_COST = { price: 'positive!', fxRate: 'positive!', currency: 'currency' };
const RATES = { USD: 'positive~', HKD: 'positive~', CNY: 'positive~' };
const POSITION = { taxRate: 'size', price: 'size', marketValueCny: 'size', bucket: BUCKET };
const ACCOUNT = { liabilityCny: 'size~', currentCashCny: 'number', currentCashAsOfDate: 'date', positionOpeningDate: 'date', openingDate: 'date', openingCashCny: 'number', nextId: 'size', rates: 'record', quotes: 'record', recordTombstones: 'record', dividendLedgerIgnored: 'list', dividendLedgerTombstones: 'list' };
const SELL = { date: 'date!', shares: 'positive!', price: 'positive!', feeCny: 'size', ...TRACKED };
/* 期权的每次了结和每次估值 */
const EVENT = { kind: one(...EVENTS, '!'), date: 'date!', contracts: 'positive!', price: 'size', fee: 'size', fxRate: 'positive!', ...TRACKED };
const QUOTE = { date: 'date!', price: 'size!', card: 'record', settled: 'size' };

const blank = (value) => value === undefined || value === null || value === '';
function fits(value, rule) {
  if (rule instanceof Set) return blank(value) ? !rule.has('!') : rule.has(value) || rule.has(String(value).trim().toLowerCase());
  const kind = rule.replace(/[!~]$/, '');
  if (blank(value)) return !rule.endsWith('!') && !(rule.endsWith('~') && value !== undefined);
  if (kind === 'date') return typeof value === 'string' && formatDateLabel(value) !== '';
  if (kind === 'list') return Array.isArray(value);
  if (kind === 'record') return isRecord(value);
  if (kind === 'currency') return /^[A-Za-z]{3}$/.test(String(value).trim());
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && (kind === 'number' || (kind === 'size' ? number >= 0 : number > 0));
}
const misfits = (item, rules) => Object.entries(rules).filter(([field, rule]) => !fits(item[field], rule)).map(([field]) => field);

/* 持仓实际会被读成多少股：先看第一个字段，为 null 或没有才看第二个。空字符串会被读成 0，不算有数 */
const sharesKnown = (item, first, second) => fits(item[first] ?? item[second], 'size!');

const rows = (snapshot, family) => (Array.isArray(snapshot[family]) ? snapshot[family] : []);
export function idOf(family, item) {
  if (!isRecord(item)) return '';
  if (family === 'holdings') return normalizeSymbol(item.symbol);
  return String(item[RECORD_FAMILIES[family][2]] ?? '').trim();
}

/* 一张合约：每次了结和估值的字段、了结不能多过开仓、关联的那笔买卖要在，方向和价格对得上 */
function optionProblems(item, name, report, trades) {
  ['events', 'quotes'].filter((list) => !blank(item[list]) && !Array.isArray(item[list])).forEach((list) => report('field', 'options', name, list));
  const events = Array.isArray(item.events) ? item.events : [];
  const ids = new Set();
  events.forEach((event, order) => {
    const own = event?.id || order;
    (isRecord(event) ? misfits(event, EVENT) : ['event']).forEach((field) => report('field', 'options', name, `events/${own}/${field}`));
    if (ids.has(own)) report('duplicate', 'options', name, `events/${own}`);
    ids.add(own);
    if (!event?.trade) return;
    const trade = trades.find((one) => one.id === event.trade);
    if (!trade) report('unlinked', 'options', name, `events/${own}/trade`);
    else if (trade.symbol !== normalizeSymbol(item.symbol) || trade.side !== (item.right === 'put' ? 'buy' : 'sell') || Math.abs(trade.price - Number(item.strike)) > 0.0001) report('mislinked', 'options', name, `events/${own}/trade`);
  });
  (Array.isArray(item.quotes) ? item.quotes : []).forEach((quote, order) => (isRecord(quote) ? misfits(quote, QUOTE) : ['quote']).forEach((field) => report('field', 'options', name, `quotes/${quote?.date || order}/${field}`)));
  if (events.reduce((sum, event) => sum + (Number(event?.contracts) || 0), 0) > Number(item.contracts) + 0.000001) report('oversold', 'options', name);
}

/* 全部问题。同一处问题在两份账本里的 key 相同，可以互相比较 */
export function problemsOf(snapshot) {
  const found = [];
  const report = (code, family, id, field = '') => found.push({ code, family, id, field, key: [code, family, id, field].join('|') });
  const trades = rows(snapshot, 'trades').map(sanitizeTradeEntry).filter(Boolean);
  // 记过期权却没写明要新一代程序来写，早先的 V3 会存掉它
  if (isRecord(snapshot.ledgerInfo) && snapshot.ledgerInfo.minWriterVersion < writerFor(snapshot)) report('field', 'account', '', 'ledgerInfo/minWriterVersion');
  misfits(snapshot, ACCOUNT).forEach((field) => report('field', 'account', '', field));
  if (isRecord(snapshot.rates)) misfits(snapshot.rates, RATES).forEach((field) => report('field', 'rates', '', field));

  Object.entries(RECORD_FAMILIES).forEach(([family, [, sanitize]]) => {
    if (snapshot[family] !== undefined && !Array.isArray(snapshot[family])) { report('family', family, ''); return; }
    const seen = new Set();
    rows(snapshot, family).forEach((item, index) => {
      const id = idOf(family, item);
      // 没有标识的记录用内容当标识，换了位置仍是同一条
      const name = id || `#${checksum(JSON.stringify(item) ?? '')}`;
      if (!isRecord(item) || !sanitize(item, index)) { report('unreadable', family, name); return; }
      if (!id) report('no-id', family, name);
      else if (seen.has(id)) report('duplicate', family, name);
      seen.add(id);
      misfits(item, FIELDS[family]).forEach((field) => report('field', family, name, field));
      if (family === 'holdings' && !sharesKnown(item, 'quantity', 'shares')) report('field', family, name, 'quantity');
      if (family === 'holdings' && !blank(item.openingCost)) (isRecord(item.openingCost) ? misfits(item.openingCost, OPENING_COST) : ['']).forEach((field) => report('field', family, name, field ? `openingCost/${field}` : 'openingCost'));
      if (isRecord(item.rates)) misfits(item.rates, RATES).forEach((field) => report('field', family, name, `rates/${field}`));
      if (Array.isArray(item.holdings)) {
        item.holdings.forEach((held, order) => {
          const symbol = isRecord(held) ? normalizeSymbol(held.symbol) : '';
          if (!symbol) { report('field', family, name, `holdings/${order}`); return; }
          if (!sharesKnown(held, 'shares', family === 'dailySnapshots' ? 'quantity' : 'shares')) report('field', family, name, `holdings/${symbol}/shares`);
          misfits(held, POSITION).forEach((field) => report('field', family, name, `holdings/${symbol}/${field}`));
        });
      }
      if (family === 'options') optionProblems(item, name, report, trades);
      if (family !== 'ipoRounds') return;
      const sells = Array.isArray(item.sells) ? item.sells : [];
      if (!blank(item.sells) && !Array.isArray(item.sells)) report('field', family, name, 'sells');
      sells.forEach((sell, order) => (isRecord(sell) ? misfits(sell, SELL) : ['sell']).forEach((field) => report('field', family, name, `sells/${sell?.id || order}/${field}`)));
      if (sells.reduce((sum, sell) => sum + (Number(sell?.shares) || 0), 0) > Number(item.shares) + 0.000001) report('oversold', family, name);
    });
  });

  // 几次了结关联同一笔买卖的，合起来不能超过它的股数
  const linked = new Map();
  rows(snapshot, 'options').map(cleanOption).filter(Boolean).flatMap((item) => item.events).filter((item) => item.trade).forEach((item) => linked.set(item.trade, (linked.get(item.trade) || 0) + item.shares));
  linked.forEach((shares, id) => { const trade = trades.find((item) => item.id === id); if (trade && shares > trade.shares + 0.000001) report('over-linked', 'trades', id); });

  // 每家公司单独核对库存，一家卖超不掩盖另一家
  const opening = new Map();
  rows(snapshot, 'holdings').map((item, index) => sanitizeHolding(item, index)).filter(Boolean).forEach((item) => opening.set(item.symbol, (opening.get(item.symbol) || 0) + item.quantity));
  const since = formatDateLabel(snapshot.positionOpeningDate || snapshot.openingDate);
  new Set(trades.map((item) => item.symbol)).forEach((symbol) => {
    const { valid } = validateTradeInventory(trades.filter((item) => item.symbol === symbol), [{ symbol, quantity: opening.get(symbol) || 0 }], since);
    if (!valid) report('oversold', 'trades', symbol);
  });
  return found;
}

/* 新的一份里，现在这份没有的问题。没有读得懂的原账时，不为瑕疵拦住恢复备份 */
export function newProblems(base, candidate) {
  if (!base) return [];
  const left = new Map();
  problemsOf(base).forEach(({ key }) => left.set(key, (left.get(key) || 0) + 1));
  return problemsOf(candidate).filter(({ key }) => { const count = left.get(key) || 0; left.set(key, count - 1); return count <= 0; });
}

/* ── 平时保存一笔时，别的内容不该少 ──
   从账本一直比到历史持仓的每个字段。记录、字段不见了，或原来有数的变成空的，都算少了。
   改成别的数、改文字、清空备注和手动覆盖值是正常编辑，不拦。
   有意去掉的由保存的程序写明是哪一项，不去问用户：
     removes   去掉记录或字段，如 yearlyManual|2025|、account||currentCashCny
     restores  恢复删掉的记录，如 trades|tr_1，它的删除标记随之去掉
     rebuilds  重新生成的当天快照或当年持仓，如 dailySnapshots|2026-08-18，里面的明细以新的为准 */
const CLEARABLE = new Set(['note', 'name', 'text', 'wrong', 'tag', 'use', 'taxRateOverride', 'dividendPerShareTtmOverride', 'dividendYieldOverride']);
/* 界面停在哪里，不是账 */
const VIEW = new Set(['activePage', 'dividendCalendarBucket', 'activeDividendMonth', 'activeAnnualYear', 'sortField', 'sortDirection', 'legendExpanded', 'showAmounts']);
const HISTORY = new Set(['dailySnapshots', 'yearlyHoldings', 'yearlyArchives']);
/* 删除标记的列表 → 它管的记录 */
const MARKS = { tradeIds: 'trades', cashFlowIds: 'cashFlows', ipoRoundIds: 'ipoRounds', optionIds: 'options', modelIds: 'investModels', decisionIds: 'decisions', holdingSymbols: 'holdings', holdingDeletes: 'holdings' };
const DIVIDEND_MARKS = ['dividendLedgerIgnored', 'dividendLedgerTombstones'];

const text = (value) => JSON.stringify(value) ?? '';
const partName = (item) => {
  if (!isRecord(item)) return '';
  const named = ['id', 'sourceId', 'symbol', 'date', 'year'].find((field) => !blank(item[field]));
  return named === 'symbol' ? normalizeSymbol(item.symbol) : named ? String(item[named]).trim() : '';
};
/* 给原来的每一条找到现在的那一条：先找一模一样的，再按名字找，同名的优先取标识也相同的。各用一次 */
function pairUp(before, after, nameOf) {
  const exact = new Map(); const named = new Map(); const used = new Set();
  const put = (map, key, index) => { if (map.has(key)) map.get(key).push(index); else map.set(key, [index]); };
  after.forEach((item, index) => { put(exact, text(item), index); const name = nameOf(item); if (name) put(named, name, index); });
  const pairs = before.map((item) => { const index = exact.get(text(item))?.shift(); if (index !== undefined) used.add(index); return { item, name: nameOf(item) || `#${checksum(text(item))}`, same: index !== undefined }; });
  pairs.filter(({ same }) => !same).forEach((pair) => {
    const free = (named.get(pair.name) || []).filter((index) => !used.has(index));
    const index = free.find((at) => after[at]?.id === pair.item?.id) ?? free[0];
    if (index !== undefined) { used.add(index); pair.next = after[index]; }
  });
  return pairs.filter(({ same }) => !same);
}
/* 逐层比较，tell 收到少掉的位置。strict 用在历史和删除标记上，文字清空也算少了 */
function missing(before, after, tell, { strict = false, path = '' } = {}) {
  const inside = (name) => (path ? `${path}/${name}` : String(name));
  if (Array.isArray(before)) {
    if (!before.length) return;
    if (!Array.isArray(after)) { tell(path); return; }
    pairUp(before, after, partName).forEach(({ item, name, next }) => { if (next === undefined) tell(inside(name)); else missing(item, next, tell, { strict, path: inside(name) }); });
  } else if (isRecord(before)) {
    if (!Object.keys(before).length) return;
    if (!isRecord(after)) { tell(path); return; }
    Object.keys(before).forEach((field) => { if (!Object.hasOwn(after, field)) tell(inside(field)); else missing(before[field], after[field], tell, { strict, path: inside(field) }); });
  } else if (!blank(before) && blank(after) && !CLEARABLE.has(path.split('/').at(-1))) {
    if (strict || typeof before !== 'string' || (before.trim() && Number.isFinite(Number(before)))) tell(path);
  }
}

const markName = (family, mark) => {
  if (family === 'holdings') return normalizeSymbol(isRecord(mark) ? mark.symbol : mark);
  if (family === 'dividendLedger') return dividendIgnoreKey(isRecord(mark) ? mark.sourceId : mark);
  return isRecord(mark) ? '' : String(mark ?? '').trim();
};
const markLists = (snapshot) => {
  const marks = isRecord(snapshot.recordTombstones) ? snapshot.recordTombstones : {};
  return [...Object.entries(MARKS).map(([list, family]) => [list, family, rows(marks, list)]), ...DIVIDEND_MARKS.map((list) => [list, 'dividendLedger', rows(snapshot, list)])];
};
const settledDividend = (item) => item.confirmed === true || item.confidence === 'manual';
const stamp = (item) => String(item?.updatedAt || item?.createdAt || '');

export function lostFrom(base, candidate, { removes = [], restores = [], rebuilds = [] } = {}) {
  const found = [];
  const [removed, rebuilt] = [new Set(removes), new Set(rebuilds)];
  const restored = new Set(restores.map((entry) => { const at = entry.indexOf('|'); const family = entry.slice(0, at); return `${family}|${markName(family, entry.slice(at + 1))}`; }));
  const report = (family, id, field = '', code = 'lost') => { const name = [family, id, field].join('|'); if (!removed.has(name)) found.push({ code, family, id, field, key: `${code}|${name}` }); };
  // 股息的标识会随整理变化，按同一次派息判断。没有来源标识时，旧版会用代码和除息日重建，这里一样，免得绕过删除标记
  const payout = (item) => dividendIgnoreKey(item?.sourceId) || [normalizeSymbol(item?.symbol), formatDateLabel(item?.exDate)].filter(Boolean).join('|') || idOf('dividendLedger', item);
  const nameIn = (family) => (family === 'dividendLedger' ? payout : (item) => idOf(family, item));

  // 账本本身的字段。行情是缓存，不比内容；记录和删除标记在下面按身份比
  const apart = new Set([...Object.keys(RECORD_FAMILIES), ...DIVIDEND_MARKS, 'recordTombstones', 'quotes', 'rates', ...VIEW]);
  Object.keys(base).forEach((field) => {
    if (!Object.hasOwn(candidate, field)) report('account', '', field);
    else if (!apart.has(field)) missing(base[field], candidate[field], (path) => report('account', '', path), { strict: field !== 'ledgerInfo', path: field });
  });
  if (isRecord(base.rates)) missing(base.rates, candidate.rates, (field) => report('rates', '', field));

  // 删除标记。丢了标记，删掉的记录会在同步或整理时回来
  const marksBefore = markLists(base);
  const marksNow = new Map(markLists(candidate).map(([list, , items]) => [list, items]));
  if (isRecord(base.recordTombstones) && Object.hasOwn(candidate, 'recordTombstones')) {
    const others = (snapshot) => Object.fromEntries(Object.entries(isRecord(snapshot.recordTombstones) ? snapshot.recordTombstones : {}).filter(([list]) => !Object.hasOwn(MARKS, list)));
    missing(others(base), others(candidate), (field) => report('recordTombstones', '', field), { strict: true });
    Object.keys(MARKS).filter((list) => Object.hasOwn(base.recordTombstones, list) && !Object.hasOwn(candidate.recordTombstones ?? {}, list)).forEach((list) => report('recordTombstones', '', list));
  }
  const [marked, fresh] = [new Set(), new Set()];
  const deletedAt = new Map();
  marksBefore.forEach(([list, family, items]) => {
    items.forEach((mark) => { const id = markName(family, mark); if (id) marked.add(`${family}|${id}`); if (list === 'holdingDeletes' && id) deletedAt.set(id, String(mark.deletedAt || '')); });
  });
  // 删了又买回来的公司：新记录的时间晚于删除时间，沿用旧版的规则，标记可以去掉
  const rebought = new Set(rows(candidate, 'holdings').filter((item) => deletedAt.get(idOf('holdings', item)) && stamp(item) > deletedAt.get(idOf('holdings', item))).map((item) => `holdings|${idOf('holdings', item)}`));
  const back = (name) => restored.has(name) || rebought.has(name);
  const distinct = (items) => [...new Map(items.map((mark) => [text(mark), mark])).values()];
  marksBefore.forEach(([list, family, items]) => {
    const once = distinct(items).filter((mark) => markName(family, mark));
    pairUp(once, marksNow.get(list), (mark) => markName(family, mark)).forEach(({ item, name, next }) => {
      if (back(`${family}|${name}`)) return;
      if (next === undefined) report(list, name);
      else missing(item, next, (field) => report(list, name, field), { strict: true });
    });
    // 这一次新加的标记，说明是这一次删的
    pairUp(distinct(marksNow.get(list)), once, (mark) => markName(family, mark)).forEach(({ item, next }) => { const id = markName(family, item); if (id && (next === undefined || list === 'holdingDeletes')) fresh.add(`${family}|${id}`); });
  });
  const markedNow = new Set([...marksNow].flatMap(([list, items]) => items.map((mark) => { const family = MARKS[list] || 'dividendLedger'; return `${family}|${markName(family, mark)}`; })));

  Object.keys(RECORD_FAMILIES).forEach((family) => {
    const nameOf = nameIn(family);
    pairUp(rows(base, family), rows(candidate, family), nameOf).forEach(({ item, name, next }) => {
      const key = `${family}|${name}`;
      if (next === undefined) {
        // 旧标记不能替这一次的丢失作证：买回来的公司、确认到账的和手动补录的股息，要有新的标记
        const mustBeFresh = family === 'holdings' || (family === 'dividendLedger' && settledDividend(item));
        if (!(mustBeFresh ? fresh : markedNow).has(key)) report(family, name);
      } else if (!rebuilt.has(key)) missing(item, next, (field) => report(family, name, field), { strict: HISTORY.has(family) });
    });
    // 反过来，删掉的记录不能自己又出现。确认到账和手动补录的股息本来就不受标记影响
    const before = new Set(rows(base, family).map(nameOf));
    rows(candidate, family).forEach((item) => {
      const id = nameOf(item); const key = `${family}|${id}`;
      if (id && marked.has(key) && !before.has(id) && !back(key) && !(family === 'dividendLedger' && settledDividend(item))) report(family, id, '', 'revived');
    });
  });
  return found;
}
