/* 回退（I2）：把一份 V3 账本变回旧版能用的账本，同时把旧版装不下的内容另存成恢复包。
   只读传进来的内容，不联网，不写任何地方。顺序是：
     1) 切换以后旧版、别的设备上又记的，先并进来，说不清的停下来，不替用户挑；
     2) 转成旧版的格式。旧版不认识的字段，凡是会影响金额的，换成旧版算得出同一个数的写法；
     3) 真的用旧版的程序打开一遍，和 V3 逐项比，多出来的待收记下删除标记；
     4) 切换以后的每一次改动都要在恢复后的账里找到下落，找不到就不算通过。
   以后再切回 V3，用恢复包和旧版那时的账合起来，见 comeBack。
   两个方向都先看旧版那份说不说得清：少了的要有删除标记，改了的要比原来晚，余额要算得平，见 gapsIn。 */
globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { state, applySnapshot, buildPortfolioSnapshot, invalidateComputeCache, migrateIpoTradesToRounds, pruneIgnoredDividendLedgerRows, pruneOrphanHoldings } = await import('../../../src/state.js');
const { computeDividendRecords, computeHoldings, computeIncomeSummary, computeIpoRounds, getEffectiveHoldingQuantityAtDate } = await import('../../../src/compute.js');
const { settleRevenueData } = await import('../../../src/revenue.js');
const { addDaysToDateLabel, dividendIgnoreKey, formatLocalDate, mergeQuotes, roundMoney, safeNumber } = await import('../../../src/utils.js');
const { PORTFOLIO_SNAPSHOT_VERSION } = await import('../../../src/constants.js');
const { withLedger, previewOf } = await import('../../../src/selectors/read-model.js');
const { isGone, touched } = await import('../../../src/selectors/arrivals.js');
const { guessed } = await import('../../../src/selectors/dividends.js');
const { cleanRound } = await import('../../../src/selectors/ipo.js');
const { leftOn, readOptions } = await import('../../../src/selectors/options.js');
const { allLegs, cashBase, checkClosed, dayOf, payoutKey, rows, trackedNow, IMPACT } = await import('../../../src/commands/basis.js');
const { writeMarks } = await import('../../../src/commands/account.js');
const { FAMILIES, includes, mergeBooks } = await import('../../../src/commands/merge.js');
const { EXCHANGE_FORMAT, EXCHANGE_TYPE, isExchange, readExchange, writeExchange } = await import('../../../src/storage/exchange.js');
const { RECORD_FAMILIES } = await import('../../../src/storage/ledger-inspect.js');
const { idOf } = await import('../../../src/storage/ledger-check.js');
const { WRITER_VERSION, checksum, isRecord, upgradeSnapshot, usesOptions } = await import('../../../src/storage/snapshot.js');

/* 投资模型和决策记录旧版没有，也不影响任何数：转成旧版时只留在恢复包里（J4） */
const NOTED = ['investModels', 'decisions'];
const OLD_FAMILIES = FAMILIES.filter((family) => !NOTED.includes(family));
export const PACK_TYPE = 'bebop-ledger-recovery';
export const PACK_FORMAT = 1;
/* GitHub 的接口只随目录信息给出 1 MB 以内的内容，旧版页面和旧的结算脚本都靠它 */
export const OLD_LIMIT = 1024 * 1024;
const copy = (value) => JSON.parse(JSON.stringify(value));
const blank = (value) => value === undefined || value === null || value === '';
const six = (value) => Number(Number(value).toFixed(6));
const near = (left, right, room = 0.004) => (left === null || right === null || left === undefined || right === undefined ? (left ?? null) === (right ?? null) : Math.abs(left - right) <= room);
const keyOf = (family, item) => (family === 'dividendLedger' ? payoutKey(item) : family === 'yearlyManual' ? String(item?.year ?? '') : idOf(family, item));
const byKey = (snapshot, family) => new Map(rows(snapshot?.[family]).map((item) => [keyOf(family, item), item]));
const refuse = (reason, more = {}) => ({ ok: false, reason, ...more });

/* ── 停写 ──
   把云端的新账本标成“由更新的版本保存”。V3 各设备和后台结算读到它就停下，不覆盖也不采用；内容一个字不少 */
const wrap = (ledger, exportedAt) => JSON.stringify({ type: EXCHANGE_TYPE, format: EXCHANGE_FORMAT, exportedAt, checksum: checksum(JSON.stringify(ledger)), ledger });
export function seal(text, { now = () => new Date() } = {}) {
  const { status, snapshot } = readExchange(text);
  if (status !== 'ok' || !isExchange(text)) throw new Error('不是可以停写的新账本');
  return wrap({ ...snapshot, ledgerInfo: { ...snapshot.ledgerInfo, minWriterVersion: WRITER_VERSION + 1, sealed: { minWriterVersion: snapshot.ledgerInfo.minWriterVersion, at: now().toISOString() } } }, now().toISOString());
}
export function unseal(text) {
  const file = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  const mark = file?.ledger?.ledgerInfo?.sealed;
  if (file?.type !== EXCHANGE_TYPE || !mark || checksum(JSON.stringify(file.ledger)) !== file.checksum) throw new Error('不是停写时留下的那一份');
  const { sealed, ...info } = file.ledger.ledgerInfo;
  return writeExchange({ ...file.ledger, ledgerInfo: { ...info, minWriterVersion: mark.minWriterVersion } });
}
/* 读一份 V3 账本，停写过的也认 */
function readLedger(text) {
  if (!isExchange(text)) return { status: 'damaged', snapshot: null };
  const found = readExchange(text);
  if (found.status !== 'future') return found;
  try { return readExchange(unseal(text)); } catch { return found; }
}

/* ── 旧版怎样打开一份账 ──
   和旧版页面启动、取到行情的次序相同，用的是旧版自己的函数。算完把内存还回去 */
function inOldVersion(snapshot, { market, today }, work) {
  const kept = { ...state };
  // V3 另外放进内存的几项，旧版没有
  const extra = Object.fromEntries(['openingCosts', 'loanFlows', 'cashDayClosed'].map((key) => [key, state[key]]));
  try {
    Object.keys(extra).forEach((key) => { delete state[key]; });
    state.quotes = {};
    applySnapshot(copy(snapshot));
    migrateIpoTradesToRounds(); pruneOrphanHoldings(); pruneIgnoredDividendLedgerRows();
    if (market?.rates) state.rates = { CNY: 1, USD: safeNumber(market.rates.USD, state.rates.USD), HKD: safeNumber(market.rates.HKD, state.rates.HKD) };
    if (market?.quotes) state.quotes = mergeQuotes(state.quotes, market.quotes);
    invalidateComputeCache(); settleRevenueData(today); invalidateComputeCache();
    return work();
  } finally { Object.assign(state, kept, extra); invalidateComputeCache(); }
}

/* ── 转成旧版的格式 ── */
const OLD_FIELDS = new Set(['type', 'version', 'holdings', 'quotes', 'rates', 'nextId', 'showAmounts', 'activePage', 'dividendCalendarBucket', 'activeDividendMonth', 'activeAnnualYear', 'sortField', 'sortDirection', 'legendExpanded', 'liabilityCny', 'currentCashCny', 'currentCashAsOfDate', 'positionOpeningDate', 'openingDate', 'openingCashCny', ...Object.keys(RECORD_FAMILIES).filter((family) => !['options', ...NOTED].includes(family)), 'dividendLedgerIgnored', 'dividendLedgerTombstones', 'recordTombstones', 'lastUpdatedAt', 'updatedAt', 'ledgerInfo']);
function toOld(book, env) {
  const kept = []; // 旧版装不下、只留在恢复包里的
  const leave = (family, id, fields, how) => kept.push({ family, id, fields, how });
  const next = copy(book);

  // 现金：每一笔占了多少都写明，旧版不用再猜
  const cash = withLedger(book, env, () => {
    checkClosed(rows(book.revisions));
    return { closed: Boolean(state.cashDayClosed), on: state.currentCashAsOfDate, legs: allLegs().map((leg) => ({ name: leg.name, mark: leg.item.cashTrackedCny ?? null, date: dayOf(leg.kind, leg.item), now: trackedNow(leg.kind, leg.item), impact: IMPACT[leg.kind](leg.item) })) };
  });
  if (cash.closed) {
    // 说的是那天收盘后的余额。旧版把校准当天的也算进来，所以写成第二天开始，意思一样
    next.currentCashAsOfDate = addDaysToDateLabel(cash.on, 1);
    leave('account', 'currentCashAsOfDate', ['closed'], '旧版的现金日期写成后一天，含义相同');
  }
  if (book.currentCashCny !== null && book.currentCashCny !== undefined) {
    const marks = new Map(cash.legs.filter((leg) => leg.mark === null && !near(leg.now, leg.date >= next.currentCashAsOfDate ? leg.impact : 0)).map((leg) => [leg.name, leg.now]));
    writeMarks({ ...next }, next, marks, []);
  }
  if (rows(book.loanFlows).length) rows(book.loanFlows).forEach((item) => leave('loanFlows', String(item?.id), Object.keys(item || {}), '借还款的结果已在现金和负债里，旧版没有逐笔的流水'));

  // 打新费用：摊进每股成本、从每股售价里扣，旧版的在途和收益才含费
  next.ipoRounds = Array.isArray(next.ipoRounds) ? next.ipoRounds.map((raw, index) => {
    const round = cleanRound(raw, index);
    if (!round || !hasFee(raw)) return raw;
    const { feeCny, ...rest } = raw;
    const own = new Map(round.sells.map((sell) => [sell.id, sell]));
    const left = round.shares - round.sells.reduce((sum, sell) => sum + sell.shares, 0);
    leave('ipoRounds', round.id, ['costPerShare', 'feeCny', 'sells/price', 'sells/feeCny'], '费用摊进每股成本、从每股售价里扣，合计不变');
    return { ...rest, costPerShare: priceFor(round.costPerShare, [round.shares, left].map((shares) => [shares, shares * round.costPerShare])), note: [String(raw.note || '').trim(), `发行价 ${round.paidPerShare ?? raw.costPerShare}，费用已计入`].filter(Boolean).join('；'), sells: rows(raw.sells).map((sell, order) => { const { feeCny: fee, ...plain } = sell; const same = own.get(String(sell.id || '').trim() || `ips_${index + 1}_${order + 1}`); return { ...plain, price: same ? priceFor(same.price, [[same.shares, same.shares * same.price]]) : sell.price }; }) };
  }) : next.ipoRounds;

  // 派息：已撤回的旧版会当成待收，不带过去
  const [ignored, tombs] = [new Set(rows(book.dividendLedgerIgnored).map(String)), rows(book.dividendLedgerTombstones)];
  next.dividendLedger = Array.isArray(next.dividendLedger) ? next.dividendLedger.flatMap((item) => {
    if (isGone(item)) { leave('dividendLedger', payoutKey(item), Object.keys(item), '公告已更正或撤回，旧版会误当成待收'); return []; }
    if (!item.receipt) return [item];
    leave('dividendLedger', payoutKey(item), ['receipt'], '原币、税款和汇率的凭据，入账的人民币不变');
    const { receipt, ...rest } = item; return [rest];
  }) : next.dividendLedger;
  // 手动补录后删掉的，旧版的标记会连以后真有的那次一起挡掉
  tombs.filter((mark) => mark?.manual === true).forEach((mark) => leave('dividendLedgerTombstones', String(mark.sourceId), ['manual'], '旧版的标记会挡掉以后真有的派息'));
  next.dividendLedgerTombstones = tombs.filter((mark) => mark?.manual !== true).map(({ sourceId, incomeDate }) => ({ sourceId, incomeDate }));
  // 同一次派息的其他写法，旧版会当成另一笔再列出来
  const live = new Set(rows(next.dividendLedger).map(payoutKey));
  const aliases = [...rows(next.dividendLedger).filter((item) => item.confirmed === true), ...tombs.filter((mark) => mark?.manual !== true)].flatMap((item) => rows(item.sameAs));
  aliases.filter((key) => !live.has(key)).forEach((key) => ignored.add(key));
  next.dividendLedgerIgnored = [...ignored];

  rows(book.holdings).filter((item) => !blank(item?.openingCost)).forEach((item) => leave('holdings', keyOf('holdings', item), ['openingCost'], '旧版的持仓没有期初成本，会显示成本未知'));
  rows(book.yearlyManual).filter((item) => !blank(item?.basis)).forEach((item) => leave('yearlyManual', String(item.year), ['basis'], '填写依据的说明'));
  NOTED.forEach((family) => { rows(book[family]).forEach((item) => leave(family, String(item?.id), Object.keys(item || {}), '旧版没有投资模型和决策记录，不影响任何数')); delete next[family]; });
  if (rows(book.revisions).length) leave('account', 'revisions', ['revisions'], '修订历史');
  Object.keys(book).filter((field) => !OLD_FIELDS.has(field) && !['revisions', 'loanFlows'].includes(field) && !blank(book[field])).forEach((field) => leave('account', field, [field], '旧版不认识的内容'));
  return { snapshot: { ...next, version: PORTFOLIO_SNAPSHOT_VERSION }, kept };
}
/* 旧版的单价只留六位小数。在最近的几个里挑一个，使每个合计都对到分；挑不出就用最近的，差几分在核对里写明 */
function priceFor(exact, wants) {
  const good = (price) => wants.every(([shares, cny]) => roundMoney(shares * price) === roundMoney(cny));
  const base = six(exact);
  for (let step = 0; step <= 20; step += 1) for (const price of [six(base + step / 1e6), six(base - step / 1e6)]) if (price > 0 && good(price)) return price;
  return base;
}
const hasFee = (raw) => !blank(raw?.feeCny) || rows(raw?.sells).some((sell) => !blank(sell?.feeCny));

/* 旧版收下以后自己会存成什么样，就写成什么样。这样以后能一眼看出旧版又改了什么。
   买卖按时间从早到晚排：旧的 Python 结算照存放的次序累加持股，先遇到卖出会当成 0 股，持股就多了 */
const inOrder = (list) => list.map((item) => [`${item.date}|${item.createdAt || ''}|${item.id}`, item]).sort(([left], [right]) => (left < right ? -1 : Number(left > right))).map(([, item]) => item);
function asSaved(snapshot) {
  const kept = { ...state };
  try {
    state.quotes = {}; applySnapshot(copy(snapshot));
    const { updatedAt, ...saved } = copy(buildPortfolioSnapshot());
    return { ...saved, trades: inOrder(saved.trades), holdings: saved.holdings.map(({ shares, effectiveQuantity, ...item }) => item), ...(snapshot.quotes ? { quotes: snapshot.quotes } : {}) };
  } finally { Object.assign(state, kept); invalidateComputeCache(); }
}

/* 旧版里待收的几条和 V3 比：多出来的记下删除标记，用户改过期、旧版却会清掉的留住 */
const waitingIn = () => new Map(state.dividendLedger.filter((item) => item.confirmed !== true && !isGone(item) && !guessed(item, state.positionOpeningDate) && safeNumber(item.shares, 0) > 0).map((item) => [payoutKey(item), copy(item)]));
function matchWaiting(old, book, env) {
  let next = old;
  const want = withLedger(book, env, waitingIn);
  const pin = (keys) => { next = { ...next, dividendLedger: next.dividendLedger.map((item) => (keys.has(payoutKey(item)) && item.confirmed !== true && item.confidence !== 'manual' ? { ...item, confidence: 'manual', autoAmount: true } : item)) }; };
  const protect = () => { const marks = new Set(rows(next.dividendLedgerIgnored).map(dividendIgnoreKey)); pin(new Set([...want.keys()].filter((key) => marks.has(dividendIgnoreKey(key))))); };
  protect();
  for (let round = 0; round < 3; round += 1) {
    const got = inOldVersion(next, env, waitingIn);
    const extra = [...got.keys()].filter((key) => !want.has(key));
    const lost = [...want].filter(([key, item]) => !got.has(key) && touched(item)).map(([key]) => key);
    if (!extra.length && !lost.length) break;
    pin(new Set(lost));
    next = { ...next, dividendLedger: next.dividendLedger.filter((item) => item.confirmed === true || !extra.includes(payoutKey(item))), dividendLedgerIgnored: [...new Set([...next.dividendLedgerIgnored, ...extra])] };
    protect();
  }
  return next;
}

/* ── 核对 ── */
/* 两边都用人看得见的内容比，不看写法。打新的金额已经含费，只比股数、日期和每一笔的钱 */
const FACTS = {
  trades: ['date', 'symbol', 'side', 'shares', 'price', 'currency', 'fxRate', 'feeCny', 'bucket', 'note'],
  cashFlows: ['date', 'type', 'amountCny', 'note'],
  dividendLedger: ['symbol', 'exDate', 'payDate', 'receivedDate', 'amountPerShare', 'currency', 'shares', 'netCny', 'confirmed', 'bucket', 'note'],
  holdings: ['symbol', 'quantity', 'bucket', 'taxRateOverride', 'dividendPerShareTtmOverride', 'accountType'],
  options: ['symbol', 'right', 'expiry', 'strike', 'multiplier', 'contracts', 'currency', 'date', 'price', 'net', 'fee', 'fxRate', 'included', 'note', 'events', 'quotes'],
  investModels: ['from', 'stopped', 'core', 'income', 'stockMax', 'incomeMax', 'cashFloor', 'dividendGoal', 'option', 'except', 'invalid'],
  decisions: ['symbol', 'date', 'link', 'tag', 'text', 'wrong', 'facts'],
  yearlyManual: ['year', 'dividendCny', 'dividendYieldRate', 'yearEndNetCny', 'netInflowCny', 'capitalReturnCny', 'capitalReturnRate']
};
const factsOf = (family, item) => { const clean = RECORD_FAMILIES[family][1](item, 0) || {}; return JSON.stringify(FACTS[family].map((field) => clean[field] ?? null)); };
/* 一轮打新：名称、日期、股数一样，每一笔的钱最多差含费单价的尾差 */
function sameRound(left, right) {
  const [one, two] = [left, right].map((item) => cleanRound(item, 0));
  if (!one || !two || one.name !== two.name || one.buyDate !== two.buyDate || one.shares !== two.shares || one.sells.length !== two.sells.length) return false;
  const close = (shares, from, to) => near(roundMoney(shares * from), roundMoney(shares * to), 0.0051 + shares * 1e-6);
  return close(one.shares, one.costPerShare, two.costPerShare) && one.sells.every((sell) => { const own = two.sells.find((item) => item.id === sell.id); return own && own.date === sell.date && own.shares === sell.shares && close(sell.shares, sell.price, own.price); });
}
const sameFacts = (family, left, right) => (family === 'ipoRounds' ? sameRound(left, right) : factsOf(family, left) === factsOf(family, right));
const readable = (family, item) => Boolean(isRecord(item) && RECORD_FAMILIES[family][1](item, 0));

/* 每一条都要有下落：V3 里有的旧版里也有、内容一样；V3 里删掉的旧版里没有，并留着标记 */
function checkRecords(book, old) {
  const problems = [];
  OLD_FAMILIES.forEach((family) => {
    const [from, to] = [byKey(book, family), byKey(old, family)];
    from.forEach((item, key) => {
      if (family === 'dividendLedger' && (isGone(item) || (item.confirmed !== true && !touched(item)))) return; // 程序估的，在下面按待收比
      if (!readable(family, item)) { problems.push({ code: 'unreadable', family, id: key }); return; }
      if (!to.has(key)) problems.push({ code: 'lost', family, id: key });
      else if (!sameFacts(family, item, to.get(key))) problems.push({ code: 'changed', family, id: key });
    });
    to.forEach((item, key) => { if (!from.has(key)) problems.push({ code: 'extra', family, id: key }); });
  });
  ['dailySnapshots', 'yearlyArchives', 'yearlyHoldings'].forEach((family) => { const now = byKey(old, family); byKey(book, family).forEach((_, key) => { if (!now.has(key)) problems.push({ code: 'lost', family, id: key }); }); });
  const marks = (snapshot) => new Set([...['tradeIds', 'cashFlowIds', 'ipoRoundIds', 'holdingSymbols'].flatMap((list) => rows(snapshot.recordTombstones?.[list]).map((id) => `${list}|${String(id).trim()}`)), ...rows(snapshot.recordTombstones?.holdingDeletes).map((item) => `holdingDeletes|${item?.symbol}|${item?.deletedAt || ''}`), ...rows(snapshot.dividendLedgerIgnored).map((id) => `ignored|${id}`), ...rows(snapshot.dividendLedgerTombstones).filter((item) => item?.manual !== true).map((item) => `dividend|${item?.sourceId}`)]);
  const now = marks(old);
  marks(book).forEach((mark) => { if (!now.has(mark)) problems.push({ code: 'mark-lost', family: mark.split('|')[0], id: mark.slice(mark.indexOf('|') + 1) }); });
  return problems;
}

/* 切换时各设备从旧版带进来的，修订里没有（I3-01）。照旧版自己留下的依据认：新的有记下的时间，改过的比原来晚，删掉的有标记。
   切换时由用户选过、留的是较早那份的，这样认不出，给出刚切换完的那份 V3 账本（start）来对 */
function broughtIn(family, key, was, now, marks, start) {
  if (start) { const then = byKey(start, family).get(key); if (then && now ? sameFacts(family, then, now) : !then && !now) return true; }
  if (now) return stampOf(now) > (was ? stampOf(was) : 0);
  return family === 'dividendLedger' ? marks.ignored.has(key) || marks.payouts.has(key) : Boolean(marks[family]?.has(key));
}

/* 切换以后每条记录从什么变成什么，经过哪几次改动 */
function trailOf(book, original, old, start = null) {
  const records = new Map();
  const put = (family, id, item, one) => { const key = `${family}|${id}`; const found = records.get(key) || { family, id, before: one.before ?? null, steps: [] }; found.steps.push({ revision: item.id, at: item.at, action: item.action }); records.set(key, found); };
  rows(book.revisions).forEach((item) => {
    put(item.family, String(item.recordId), item, item);
    rows(item.others).filter((one) => FAMILIES.includes(one.family)).forEach((one) => put(one.family, String(one.id), item, one));
  });
  const problems = []; const brought = []; const marks = marksOf(book);
  const list = [...records.values()].map((entry) => {
    if (!FAMILIES.includes(entry.family)) return { ...entry, result: 'account' };
    const [now, then] = [byKey(book, entry.family).get(entry.id), byKey(old, entry.family).get(entry.id)];
    if (!NOTED.includes(entry.family) && Boolean(now) !== Boolean(then)) problems.push({ code: 'untraced', family: entry.family, id: entry.id });
    return { ...entry, after: now ?? null, result: !now ? 'removed' : !entry.before ? 'added' : 'edited' };
  });
  // 反过来：和切换前不同，却没有任何改动、也不是从旧版带来的。程序估的派息会自己更新，不算
  if (original) FAMILIES.forEach((family) => {
    const [from, to] = [byKey(original, family), byKey(book, family)];
    new Set([...from.keys(), ...to.keys()]).forEach((key) => {
      if (records.has(`${family}|${key}`)) return;
      const [was, now] = [from.get(key), to.get(key)];
      if (family === 'dividendLedger' && ![was, now].some((item) => item && (item.confirmed === true || touched(item)))) return;
      if (was && now && sameFacts(family, was, now)) return;
      if (broughtIn(family, key, was, now, marks, start)) brought.push({ family, id: key, result: !was ? 'added' : !now ? 'removed' : 'edited' });
      else problems.push({ code: 'unexplained', family, id: key });
    });
  });
  return { list, problems, brought };
}

/* 旧版页面上的数和 V3 页面上的数。must 是必须一分不差的，rest 是旧版本来就算得不一样、要告诉人的 */
function compareViews(book, old, env) {
  // 含费单价挑不出刚好的，差额不会超过股数乘最小的一格
  const slack = roundMoney(rows(book.ipoRounds).filter(hasFee).reduce((sum, raw) => sum + safeNumber(raw.shares, 0) * 1e-6, 0));
  const view = previewOf(book, { market: env.market, today: env.today });
  const want = withLedger(book, env, waitingIn);
  const got = inOldVersion(old, env, () => {
    const summary = computeHoldings();
    return {
      net: roundMoney(summary.netMarketValueCny), stock: roundMoney(summary.totalMarketValueCny), cash: state.currentCashCny === null ? null : summary.cashBalanceCny, transit: summary.ipoInTransitCny, liability: roundMoney(state.liabilityCny),
      shares: Object.fromEntries(state.holdings.map((item) => [item.symbol, six(getEffectiveHoldingQuantityAtDate(item.symbol))])),
      receipts: computeDividendRecords().records.map((item) => [item.symbol, item.date, item.amountCny]), ipo: Object.fromEntries(computeIpoRounds().rounds.map((item) => [item.id, item.realizedPnlCny])),
      years: Object.fromEntries(computeIncomeSummary(env.today, { filterKey: 'all' }).rows.map((row) => [row.year, row])), waiting: waitingIn()
    };
  });
  const must = []; const rest = [];
  const same = (name, left, right, room) => { if (!near(left, right, room)) must.push(name); };
  const cents = (name, left, right) => { if (near(left, right)) return; (near(left, right, slack + 0.0051) ? rest : must).push(`${name}${near(left, right, slack + 0.0051) ? '|打新尾差' : ''}`); };
  cents('净资产', view.totals.knownNetCny, got.net); same('股票', view.totals.knownStockCny, got.stock); same('现金', view.totals.cashCny, got.cash); cents('在途', view.totals.inTransitCny, got.transit); same('负债', view.totals.liabilityCny, got.liability);
  new Set([...view.holdings.map((item) => item.symbol), ...Object.keys(got.shares)]).forEach((symbol) => same(`持股|${symbol}`, view.holdings.find((item) => item.symbol === symbol)?.shares ?? 0, got.shares[symbol] ?? 0, 0.000001));
  const sorted = (list) => JSON.stringify(list.map((item) => JSON.stringify(item)).sort());
  if (sorted(view.receipts.map((item) => [item.symbol, item.date, item.amountCny])) !== sorted(got.receipts)) must.push('实收');
  view.years.forEach((row) => ['dividendCny', 'netInflowCny', 'yearEndNetCny'].forEach((field) => { const other = got.years[row.year]?.[field]; if (!(row[field] === null && !other)) (field === 'yearEndNetCny' ? cents : same)(`年度|${row.year}|${field}`, row[field], other); }));
  [...got.waiting.keys()].filter((key) => !want.has(key)).forEach((key) => must.push(`多出待收|${key}`));
  [...want].filter(([key]) => !got.waiting.has(key)).forEach(([key, item]) => (touched(item) ? must : rest).push(`旧版暂时不列|${key}`));
  [...want].filter(([key, item]) => got.waiting.has(key) && !near(item.netCny, got.waiting.get(key).netCny)).forEach(([key]) => rest.push(`待收金额按旧规则|${key}`));
  // 除不尽的尾差，旧版落在每一笔上，V3 落在最后一笔
  view.ipoRounds.forEach((item) => { if (!near(item.realizedPnlCny, got.ipo[item.id], slack + 0.0051 * (item.sells.length + 1))) must.push(`打新收益|${item.id}`); });
  return { must, rest };
}

/* 恢复后的旧账和 V3 逐项核对。单独拿出来，动过手脚的旧账也能喂给它 */
export function verify(book, old, env) { const views = compareViews(book, old, env); return { problems: checkRecords(book, old), ...views }; }

/* ── 旧版那份说不说得清 ──
   少了一条，可能是用户删的，也可能是拿错了文件。旧版每次删除都留标记，每次更正都盖上新的时间，校准会把当时已有的各笔都写成占 0，
   照这些认。只有年度回填，旧版删了什么都不留，要人说明是哪一年（years） */
const settled = (item) => item?.confirmed === true || item?.confidence === 'manual' || item?.sharesSource === 'manual';
const sourceKey = (item) => { const [symbol, exDate, amount, currency] = String(isRecord(item) ? item.sourceId : item).split('|'); return currency ? `${symbol}|${exDate}|${six(amount)}|${currency}` : String(isRecord(item) ? item.sourceId : item); };
const ID_MARKS = { trades: 'tradeIds', cashFlows: 'cashFlowIds', ipoRounds: 'ipoRoundIds', options: 'optionIds', investModels: 'modelIds', decisions: 'decisionIds' };
const marksOf = (snapshot) => ({
  ...Object.fromEntries(Object.entries(ID_MARKS).map(([family, list]) => [family, new Set(rows(snapshot.recordTombstones?.[list]).map((id) => String(id).trim()))])),
  holdings: new Set([...rows(snapshot.recordTombstones?.holdingSymbols), ...rows(snapshot.recordTombstones?.holdingDeletes).map((item) => item?.symbol)].map(String)),
  ignored: new Set(rows(snapshot.dividendLedgerIgnored).map(sourceKey)), payouts: new Set(rows(snapshot.dividendLedgerTombstones).map(sourceKey))
});
const groundIn = (snapshot, env) => withLedger(snapshot, env, () => (state.currentCashCny === null ? null : cashBase()));
const recordsOf = (snapshot, family) => new Map([...byKey(snapshot, family)].filter(([, item]) => family !== 'dividendLedger' || settled(item)));
const roundOf = (item) => { const round = cleanRound(item, 0); return JSON.stringify(round && [round.name, round.buyDate, round.shares, round.costPerShare, round.sells.map((sell) => [sell.id, sell.date, sell.shares, sell.price])]); };
/* 用户自己定下的内容，一项一个名字。拿来认一份账是接着哪一份来的 */
const outline = (snapshot, env) => new Map([
  ...FAMILIES.flatMap((family) => [...recordsOf(snapshot, family)].map(([key, item]) => [`${family}|${key}`, family === 'ipoRounds' ? roundOf(item) : factsOf(family, item)])),
  ...Object.entries(marksOf(snapshot)).flatMap(([name, list]) => [...list].map((key) => [`mark|${name}|${key}`, '1'])),
  ['cash', String(groundIn(snapshot, env))], ['liability', String(roundMoney(safeNumber(snapshot.liabilityCny, 0)))]
]);
const stampOf = (item) => Date.parse(item?.updatedAt || item?.createdAt || '') || 0;
export function gapsIn(base, now, env, { original = null, years = [] } = {}) {
  const gaps = []; const gap = (code, family, id = '') => gaps.push({ code, family, id });
  const [was, marks] = [marksOf(base), marksOf(now)];
  for (const family of FAMILIES) {
    const [from, to, all] = [recordsOf(base, family), recordsOf(now, family), byKey(now, family)];
    from.forEach((item, key) => {
      const other = all.get(key);
      if (other) { if (family !== 'yearlyManual' && !sameFacts(family, item, other) && stampOf(other) <= stampOf(item)) gap('older', family, key); return; }
      if (family === 'yearlyManual') { if (!years.map(String).includes(key)) gap('missing', family, key); return; }
      if (family !== 'dividendLedger') { if (!marks[family].has(key)) gap('missing', family, key); return; }
      // 标记可以和确认到账的那条并存，所以要看这之后有没有新加上
      if (['ignored', 'payouts'].some((name) => marks[name].has(key) && !was[name].has(key))) return;
      // 手填过、还没到账的，旧版会并进同一次派息已到账的那条
      if (item.confirmed !== true && [...to.values()].some((one) => one.confirmed === true && dividendIgnoreKey(one.sourceId) === dividendIgnoreKey(item.sourceId))) return;
      gap('missing', family, key);
    });
    // 删掉的又回来了。持仓删了可以再买，旧版会同时撤掉标记
    to.forEach((item, key) => { if (!from.has(key) && (family === 'dividendLedger' ? item.confirmed === true && (was.ignored.has(key) || was.payouts.has(key)) : ID_MARKS[family] && was[family].has(key))) gap('returned', family, key); });
  }
  // 旧版只会加标记，不会自己丢
  Object.entries(was).forEach(([name, list]) => list.forEach((key) => { if (!marks[name].has(key) && !(name === 'holdings' && byKey(now, 'holdings').has(key))) gap('mark-lost', name, key); }));
  const days = new Set(rows(now.dailySnapshots).map((item) => item?.date)); rows(base.dailySnapshots).forEach((item) => { if (!days.has(item?.date)) gap('missing', 'dailySnapshots', item?.date); });
  // 余额里除去每一笔，剩下的底数只有重新校准才会变
  const [ground, turned] = [base, now].map((snapshot) => groundIn(snapshot, env));
  if (!near(ground, turned)) {
    const same = ['trades', 'cashFlows', 'dividendLedger'].flatMap((family) => { const to = recordsOf(now, family); return [...recordsOf(base, family)].filter(([key, item]) => to.has(key) && sameFacts(family, item, to.get(key))).map(([key]) => to.get(key)); });
    if (turned === null || !same.every((item) => item.cashTrackedCny === 0)) gap('cash', 'account', 'cash');
  }
  // 切换以后改过的，这一份里一处都没有，全是切换前的样子：拿的是切换前的旧文件
  if (original) {
    const [first, last, given] = [original, base, now].map((snapshot) => outline(snapshot, env));
    const moved = [...new Set([...first.keys(), ...last.keys()])].filter((name) => first.get(name) !== last.get(name));
    if (moved.length && moved.every((name) => given.get(name) === first.get(name))) gap('stale', 'account', 'original');
  }
  return gaps;
}
/* 旧版那时又记了什么，写进核对结果 */
const changesIn = (base, now) => FAMILIES.flatMap((family) => { const [from, to] = [recordsOf(base, family), recordsOf(now, family)]; return [...new Set([...from.keys(), ...to.keys()])].flatMap((id) => { const [was, item] = [from.get(id), to.get(id)]; return was && item && sameFacts(family, was, item) ? [] : [{ family, id, result: !was ? 'added' : !item ? 'removed' : 'edited' }]; }); });

/* 并入另一份。说不清的给出是哪几处 */
function join(base, mine, theirs, env, from, choices = {}) {
  const made = mergeBooks(base, mine, theirs, { ...env, from, choices });
  return made.snapshot ? { ok: true, snapshot: made.snapshot } : refuse(made.conflicts ? 'conflict' : 'stuck', { conflicts: (made.conflicts || made.stuck).map(({ kind, code, family = 'account', id = '', key }) => ({ kind: kind || code, family, id: id || key })) });
}
/* 旧版存在浏览器里的、传到云端的、后台写回的，写法各不相同，合并以前先统一 */
const plainOld = (snapshot) => upgradeSnapshot(asSaved(snapshot));
const readOld = (text) => { const { status, snapshot } = readExchange(text); return status === 'ok' && !isExchange(text) ? snapshot : null; };

/* 退回以后 V3 这边没有再动过，两边不同的只有写法：费用、期初成本、凭据、借还款旧版装不下。
   把旧版那时的改动换回 V3 的写法再合，否则用户在旧版里改过余额或打新，会被当成两边都改了。
   没改过的用原来那条；改过的用旧版的，原来那条里旧版装不下、还说得通的补回去 */
const inMoney = (item) => JSON.stringify(['amountPerShare', 'currency', 'shares', 'netCny', 'confirmed', 'receivedDate'].map((field) => item[field] ?? null));
function backToV3(family, was, own, now) {
  const [clean, next] = [was, now].map((item) => (family === 'ipoRounds' ? cleanRound(item, 0) : null));
  if (family === 'ipoRounds') {
    const buy = (round) => JSON.stringify([round.shares, round.costPerShare]);
    // 缴款没改的，费用还单列；改过的，旧版里的成本已经含费
    const { feeCny, sells, ...rest } = own; const head = buy(clean) === buy(next) ? { ...rest, name: now.name, buyDate: now.buyDate, note: now.note === was.note ? own.note : now.note, ...(feeCny === undefined ? {} : { feeCny }) } : { ...rest, ...now };
    const sold = (list, id) => rows(list).find((sell) => sell.id === id); const plain = (sell) => JSON.stringify([sell.date, sell.shares, sell.price]);
    return { ...head, updatedAt: now.updatedAt, cashTrackedCny: now.cashTrackedCny, sells: rows(now.sells).map((sell) => { const [old, mine] = [sold(was.sells, sell.id), sold(own.sells, sell.id)]; return old && mine && plain(old) === plain(sell) ? { ...mine, cashTrackedCny: sell.cashTrackedCny } : sell; }) };
  }
  if (sameFacts(family, was, now)) return { ...own, cashTrackedCny: now.cashTrackedCny };
  const extra = Object.fromEntries(Object.entries(own).filter(([field]) => !Object.hasOwn(was, field)));
  if (family === 'holdings' && six(was.quantity) !== six(now.quantity)) delete extra.openingCost;
  if (family === 'dividendLedger' && inMoney(was) !== inMoney(now)) delete extra.receipt;
  return { ...extra, ...now };
}
function inV3Words(base, book, theirs, env) {
  const loans = withLedger(book, env, () => rows(state.loanFlows).map((item) => ({ ...item, cashTrackedCny: trackedNow('loanFlows', item) })));
  const recounted = !near(groundIn(base, env), groundIn(theirs, env)); // 旧版里重新校准过，借还款已经在新的余额里
  const both = (work) => FAMILIES.map((family) => { const [from, own] = [byKey(base, family), byKey(book, family)]; return [family, work(family, (item) => { const key = keyOf(family, item); const [was, mine] = [from.get(key), own.get(key)]; return was && mine && (family !== 'dividendLedger' || settled(was)) ? [was, mine] : null; })]; });
  const lift = (snapshot, change) => ({ ...snapshot, ...Object.fromEntries(both((family, pairOf) => rows(snapshot[family]).map((item) => { const pair = pairOf(item); return pair ? tidy(change(family, ...pair, item)) : item; }))) });
  return [{ ...lift(base, (family, was, own) => backToV3(family, was, own, was)), ...(loans.length ? { loanFlows: loans } : {}) }, { ...lift(theirs, backToV3), ...(loans.length ? { loanFlows: recounted ? loans.map((item) => ({ ...item, cashTrackedCny: 0 })) : loans } : {}) }];
}
const tidy = (item) => { if (item.cashTrackedCny === undefined) { const { cashTrackedCny, ...rest } = item; return rest; } return item; };

export const isOld = (text) => Boolean(readOld(text));

/* ledger 是 V3 账本的全文；original 是切换前旧版那一份；current 是旧版现在的那一份，切换以后没有再动过就不用给；
   also 是别的设备上还没同步的 V3 备份；start 是刚切换完、各设备都开启同步以后的那份 V3 账本，有就给 */
export function rollBack({ ledger, original = '', current = '', also = [], years = [], start = '' }, { market = null, today = new Date(), now = () => new Date() } = {}) {
  const env = { market, today };
  const read = readLedger(ledger);
  if (read.status !== 'ok') return refuse(read.status);
  let book = read.snapshot;
  const [before, latest] = [original, current].map((text) => (text ? readOld(text) : null));
  if ((original && !before) || (current && !latest)) return refuse('old-damaged');
  const first = start ? readLedger(start) : null;
  if (first && first.status !== 'ok') return refuse(first.status);
  if (first && first.snapshot.ledgerInfo.id !== book.ledgerInfo.id) return refuse('other-book');
  for (const text of also) {
    const other = readLedger(text);
    if (other.status !== 'ok') return refuse(other.status);
    if (other.snapshot.ledgerInfo.id !== book.ledgerInfo.id) return refuse('other-book');
    const made = join(null, book, other.snapshot, env, 'cloud');
    if (!made.ok) return made;
    book = made.snapshot;
  }
  const whole = Boolean(book.ledgerInfo.origin); // 在 V3 里新建或导入的，和切换前那份没有关系
  if (latest && !whole && current !== original) {
    if (!before) return refuse('need-original');
    const [first, last] = [plainOld(before), plainOld(latest)];
    const gaps = gapsIn(first, last, env, { years }); if (gaps.length) return refuse('no-evidence', { gaps });
    const made = join(first, book, last, env, 'legacy');
    if (!made.ok) return made;
    book = made.snapshot;
  }

  // 旧版没有期权，转过去会少一份负债、多一份净资产。宁可停下，也不给一份看着成功、其实不全的。
  // 完整的账本装进恢复包：只能在 V3 里打开、以后切回来用，restored 留空，就不会被当成旧版账本
  if (usesOptions(book)) {
    const list = readOptions(book);
    return refuse('options', {
      book, pack: packOf({ ledger: book, source: checksum(JSON.stringify(read.snapshot)), original, current, restored: '', only: 'options', kept: [], trail: [], brought: [], size: 0 }, now),
      report: { day: formatLocalDate(today), sameBook: !whole, revisions: rows(book.revisions).length, records: Object.fromEntries(FAMILIES.map((family) => [family, rows(book[family]).length])), openContracts: list.filter((item) => leftOn(item, formatLocalDate(today)) > 0).length }
    });
  }
  const { snapshot, kept } = toOld(book, env);
  const old = asSaved(matchWaiting(asSaved(snapshot), book, env));
  const text = JSON.stringify(old);
  const trail = trailOf(book, whole ? null : before, old, first?.snapshot);
  // 切换以后旧版那边又记的，修订里没有，从旧版那份里认
  const fromOld = latest ? new Set(FAMILIES.flatMap((family) => [...byKey(latest, family)].filter(([key, item]) => { const own = byKey(book, family).get(key); return own && sameFacts(family, own, item); }).map(([key]) => `${family}|${key}`))) : new Set();
  const goneInOld = latest && before ? new Set(FAMILIES.flatMap((family) => { const now = byKey(latest, family); return [...byKey(before, family).keys()].filter((key) => !now.has(key)).map((key) => `${family}|${key}`); })) : new Set();
  const checked = verify(book, old, env);
  const problems = [...checked.problems, ...trail.problems.filter(({ family, id }) => !fromOld.has(`${family}|${id}`) && !goneInOld.has(`${family}|${id}`))];
  // 旧版自己存回云端时带缩进，比这里大。两头都要放得下
  const [size, saved] = [text, JSON.stringify(old, null, 2)].map((one) => new TextEncoder().encode(one).length);
  const body = { ledger: book, source: checksum(JSON.stringify(read.snapshot)), original, current, restored: text, kept, trail: trail.list, brought: trail.brought, size };
  const pack = packOf(body, now);
  const count = (result) => trail.list.filter((item) => item.result === result).length;
  return {
    ok: !problems.length && !checked.must.length, reason: problems.length || checked.must.length ? 'unbalanced' : '', restored: text, pack, book, problems, must: checked.must, rest: checked.rest, kept,
    // 只有数目，没有金额和代码，可以写进记录
    report: {
      day: formatLocalDate(today), sameBook: !whole, revisions: rows(book.revisions).length, added: count('added'), edited: count('edited'), removed: count('removed'), fromOld: trail.brought.length, records: Object.fromEntries(FAMILIES.map((family) => [family, rows(old[family]).length])),
      onlyInPack: Object.entries(Object.groupBy(kept, (item) => `${item.family}：${item.how}`)).map(([name, list]) => [name, list.length]), problems: problems.length, unequal: checked.must.length, differs: checked.rest.length, bytes: size, savedBytes: saved, tooLarge: saved > OLD_LIMIT
    }
  };
}

const packOf = (body, now) => JSON.stringify({ type: PACK_TYPE, format: PACK_FORMAT, madeAt: now().toISOString(), checksum: checksum(JSON.stringify(body)), ...body });
/* 读恢复包。内容和存的时候不一样就不用 */
export function readPack(text) {
  let file; try { file = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { return refuse('damaged'); }
  if (file?.type !== PACK_TYPE || !Number.isInteger(file.format)) return refuse('damaged');
  if (file.format > PACK_FORMAT) return refuse('future');
  const { type, format, madeAt, checksum: mark, ...body } = file;
  return checksum(JSON.stringify(body)) === mark ? { ok: true, madeAt, ...body } : refuse('damaged');
}

/* 以后再切回 V3：恢复包里的完整账本，加上回退期间旧版里又记的。只给出新文件，两边原来的都不动。
   旧版那时没有记过账，写明 unchanged，不用给 current；以恢复包为准，不能拿停写的那份代替，里面没有后来并进来的。
   remote 是云端现在的那一份，要还停在停写时的样子，才能拿新文件去换 */
export function comeBack({ pack, current = '', unchanged = false, remote = '', years = [] }, { market = null, today = new Date() } = {}) {
  const env = { market, today };
  const found = readPack(pack);
  if (!found.ok) return found;
  if (remote) { const read = readLedger(remote); if (read.status !== 'ok' || !JSON.parse(remote).ledger.ledgerInfo.sealed || checksum(JSON.stringify(read.snapshot)) !== found.source) return refuse('remote-moved'); }
  if (unchanged && current) return refuse('two-ways');
  // 记过期权的那种包没有转成旧版过：旧版那时打开的只能是切换前的旧账，拿它作对照
  if (found.only === 'options') {
    if (unchanged) return { ok: true, snapshot: found.ledger, text: writeExchange(found.ledger), changes: [] };
    const [was, own] = [found.current || found.original, current].map((text) => (text ? readOld(text) : null));
    if (!own) return refuse('old-damaged');
    if (!was) return refuse('need-original');
    const [from, to] = [was, own].map(plainOld);
    const gaps = gapsIn(from, to, env, { years }); if (gaps.length) return refuse('no-evidence', { gaps });
    const made = join(from, found.ledger, to, env, 'legacy');
    return made.ok ? { ok: true, snapshot: made.snapshot, text: writeExchange(made.snapshot), changes: changesIn(from, to) } : made;
  }
  const [base, theirs] = [found.restored, unchanged ? found.restored : current].map((text) => readOld(text));
  if (!base || !theirs) return refuse('old-damaged');
  const [first, last] = [base, theirs].map(plainOld); const original = found.original ? readOld(found.original) : null;
  const gaps = gapsIn(first, last, env, { original: original && plainOld(original), years }); if (gaps.length) return refuse('no-evidence', { gaps });
  // 收盘校准旧版换了写法，两边的底数看着不同；旧版里又校准过的，以旧版那次为准
  const made = join(...inV3Words(first, found.ledger, last, env).toSpliced(1, 0, found.ledger), env, 'legacy', { 'account|cash': 'theirs' });
  return made.ok ? { ok: true, snapshot: made.snapshot, text: writeExchange(made.snapshot), changes: changesIn(first, last) } : made;
}

/* 清掉一台设备以前、直接解封以前：它的备份是不是已经全在里面。whole 给恢复包或停写的那份 */
export function covers(whole, parts, { market = null, today = new Date() } = {}) {
  const pack = readPack(whole); const read = pack.ok ? { status: 'ok', snapshot: pack.ledger } : readLedger(whole);
  if (read.status !== 'ok') return refuse(read.status);
  const others = parts.map(readLedger); const bad = others.find((one) => one.status !== 'ok'); if (bad) return refuse(bad.status);
  if (others.some((one) => one.snapshot.ledgerInfo.id !== read.snapshot.ledgerInfo.id)) return refuse('other-book');
  const missing = others.flatMap((one, index) => (includes(read.snapshot, one.snapshot, { market, today }) ? [] : [index + 1]));
  return missing.length ? refuse('not-covered', { missing }) : { ok: true };
}
