/* 把一次记账意图算成一份候选账本（E2）。新增、更正、删除、撤销都走这里，试算和入账用的是同一份结果。
   只读传进来的账本，不改它，也不写存储。候选以原文为底打补丁，不认识的字段原样留着。
   现金、库存、派息都用现有的计算函数，这里不另立公式。
   意图：{ kind: 'trade' | 'cash', id?, seen?, values }、{ kind: 'receipt', id, seen?, values }、{ kind: 'payout', values }、{ kind: 'holding', id, seen?, values }、
   { kind: 'costs', list: [{ id, values }] }、{ kind: 'ipo', id?, seen?, values }、{ kind: 'ipoSell', round, id?, seen?, values }、{ kind: 'calibrate' | 'liability', values }、
   { kind: 'yearly', id: 年份, seen?, values }、{ kind: 'model' | 'stop' | 'decision', id?, seen?, values }、{ kind: 'option' | 'assign' | 'roll' | 'quote', … }、{ kind: 'remove', family, id, leg?, seen? }、{ kind: 'undo', id }
   股息见 receipt.js 与 payout.js，持仓设置见 holding.js，打新见 ipo.js，期权见 options.js，校准与负债见 account.js，年度回填见 yearly.js，投资模型与决策记录见 decisions.js，公用的规则见 basis.js */
import { state, invalidateComputeCache } from '../state.js';
import { getTradeCashImpactCny, inferQuote, validateTradeInventory } from '../compute.js';
import { formatDateLabel, formatLocalDate, roundMoney, safeNumber, sanitizeTradeEntry } from '../utils.js';
import { settleRevenueData } from '../revenue.js';
import { earlyShortage, startings } from '../selectors/costs.js';
import { measure, returnsOf, withLedger } from '../selectors/read-model.js';
import { EVENTS, cleanOption, optionsOwed } from '../selectors/options.js';
import { withWriter } from '../storage/snapshot.js';
import { currencyOf, symbolOf } from './security.js';
import { CLEAN, EPSILON, IMPACT, Problem, amount, byDate, canUndo, cashBase, checkClosed, counts, dateOf, dayOf, followsDate, idOf, moveCash, rows, sameRecord, seenOf, stampAfter, stop, text, trackedBack, trackedNow } from './basis.js';
import { accountContent, buildAccount } from './account.js';
import { NOTES, buildNote, noteContent, sameWhy, undoPair, whyAt, withNote, withRule, withWhy } from './decisions.js';
import { applyDividends, reviseDividends } from './entitlements.js';
import { buildHolding, holdingContent } from './holding.js';
import { buildIpo, ipoEffect, roundContent } from './ipo.js';
import { buildOption, guardLinked, optionContent, optionEffect } from './options.js';
import { payoutContent } from './payout.js';
import { buildReceipt, receiptContent } from './receipt.js';
import { buildYearly, yearlyContent, yearlyEffect } from './yearly.js';

export { canUndo, isUndone, seenOf, undoOf } from './basis.js';

const FAMILY = { trade: 'trades', cash: 'cashFlows' };
const MARK = { trades: 'tradeIds', cashFlows: 'cashFlowIds' };

function tradeFields(values, today) {
  const symbol = symbolOf(values.symbol);
  if (!symbol) stop('blank', { field: 'symbol' });
  const currency = ['CNY', 'HKD', 'USD'].includes(values.currency) ? values.currency : currencyOf(symbol);
  const fields = {
    date: dateOf(values, today), symbol, side: values.side === 'sell' ? 'sell' : 'buy',
    shares: amount(values, 'shares'), price: amount(values, 'price'), currency, fxRate: currency === 'CNY' ? 1 : amount(values, 'fxRate'),
    feeCny: String(values.feeCny ?? '').trim() ? amount(values, 'feeCny', { open: false }) : 0,
    bucket: values.bucket === 'income' ? 'income' : 'core', note: String(values.note ?? '').trim()
  };
  // 太小的数存下来会变成 0
  const clean = sanitizeTradeEntry(fields);
  if (!clean) stop('too-small', { field: fields.shares < EPSILON ? 'shares' : 'price' });
  return { ...fields, shares: clean.shares, price: clean.price, fxRate: clean.fxRate, feeCny: clean.feeCny };
}
function cashFields(values, today) {
  const amountCny = roundMoney(amount(values, 'amountCny'));
  if (amountCny <= 0) stop('too-small', { field: 'amountCny' });
  const type = values.type === 'withdrawal' ? 'withdrawal' : 'deposit';
  // 生活支出只是出金的一种说法，净入金照旧算（J4）。没用过的记录不多这一项
  const living = type === 'withdrawal' && values.use === 'living';
  return { date: dateOf(values, today), amountCny, type, note: String(values.note ?? '').trim(), ...(living ? { use: 'living' } : {}) };
}

/* 填的内容是不是和已经存下的那笔一样。values 可以只给动过的几项，leg 是打新的哪一次卖出，revision 是存它的那次修订 */
const OPTIONS = ['option', ...EVENTS, 'quote', 'roll'];
export function sameContent(kind, values, record, leg = '', revision = null, list = []) {
  if (kind === 'yearly') return yearlyContent(values, record, revision);
  if (!record) return false;
  if (NOTES[kind]) return noteContent(kind, values, record);
  // 买卖没动、只改了理由的那次，账上记的是理由；一起存的，理由在旁边那条修订里
  if (revision?.family === 'decisions') return Object.keys(values).every((key) => ['whyTag', 'whyText'].includes(key)) && sameWhy(values, record);
  if (['trade', 'option'].includes(kind) && revision && !sameWhy(values, whyAt(list, revision))) return false;
  if (kind === 'ipo' || kind === 'ipoSell') return roundContent(values, record, leg);
  if (OPTIONS.includes(kind)) return optionContent(kind, values, record, leg, revision?.quote, list.find((item) => item.id === revision?.carries?.[0])?.after);
  const own = { receipt: receiptContent, payout: payoutContent, holding: holdingContent, calibrate: accountContent, liability: accountContent }[kind];
  if (own) return own(values, record);
  const read = kind === 'trade' ? tradeFields : cashFields;
  try { return text(read({ ...record, ...values }, '9999-12-31')) === text(read(record, '9999-12-31')); } catch (error) { if (error instanceof Problem) return false; throw error; }
}

/* ── 记账起点 ──
   起点之前的买卖已经包含在期初持股里：照样能补，用来说明成本和来历，现在的持股、现金和派息都不变。
   期初一股都没有时，起点只是第一笔交易的日期，可以往前挪 */
function openingFor(date, restoring) {
  const since = state.positionOpeningDate;
  if (since && date >= since) return since;
  const baseline = state.holdings.some((item) => safeNumber(item.quantity, 0) > EPSILON);
  if (!baseline) return [date, ...state.trades.map((item) => item.date)].sort()[0];
  if (restoring) return since || date;
  if (since) return since;
  if (state.trades.some((item) => item.date >= date)) stop('before-opening', { field: 'date', date: state.trades.map((item) => item.date).sort().at(-1) });
  return date;
}

/* 一只证券第一处卖超的日期和差多少股，没有就给 null */
function shortOf(symbol) {
  const result = validateTradeInventory(state.trades.filter((item) => item.symbol === symbol));
  return result.valid ? null : { symbol, date: result.entry.date, id: result.entry.id, shares: -result.after };
}

/* 起点以前的历史原来对得上，这样一改反而卖超了，就给出是哪天、差多少。was 是改以前的样子。
   还没补齐的不拦，先记哪笔都行；新记一笔时，只有期初每一股都已经有来历才算补齐。
   撤销是放回原来的样子，除非那笔卖出是后来才记的 */
function brokenEarly(was, symbol, action, past, revisions) {
  if (!was?.early || !was.usable || (was.rest > EPSILON && (action === 'add' || was.unknown > EPSILON))) return null;
  const now = earlyShortage(symbol);
  if (!now || action !== 'undo') return now;
  const list = rows(revisions);
  return list.slice(list.findIndex((item) => item.id === past.id) + 1).some((item) => item.family === 'trades' && item.recordId === now.id) ? now : null;
}

/* ── 持仓档案 ──
   税率、每股分红、账户类型是用户填在持仓上的，记账只会改归仓。名下没有交易的持仓会自动撤掉，原档留在修订里，
   这只证券再出现时（撤销、改回来、又买入）接着用，不从空白建起 */
const holdingChanges = (revisions, symbol) => rows(revisions).flatMap((item) => rows(item.others)).filter((item) => item.family === 'holdings' && item.id === symbol);
const archived = (revisions, symbol) => holdingChanges(revisions, symbol).filter((item) => item.before && !item.after).at(-1)?.before;

/* ── 四种意图各自要把记录从什么改成什么 ── */
function readIntent(snapshot, intent, { today, now, op }) {
  const list = rows(snapshot.revisions);
  const stamp = stampAfter(now, list);
  const find = (family, id) => ({ raw: rows(snapshot[family]).find((item) => idOf(item) === id), clean: state[family].find((item) => item.id === id) });
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    if (!canUndo(list, past)) stop('later-change', { family: past.family });
    const [before, after] = [past.after, past.before];
    const { raw, clean } = find(past.family, past.recordId);
    // 撤销的前提是记录还是当时改成的样子。别处并进来的改动不能被一起抹掉
    if (Boolean(raw) !== Boolean(before) || (raw && !sameRecord(raw, before))) stop('later-change', { family: past.family });
    const target = after && { kind: past.family, item: CLEAN[past.family]({ ...after, id: past.recordId }) };
    const tracked = state.currentCashCny === null ? undefined : trackedBack(list, past, { family: past.family, now: clean && { item: clean }, next: target });
    return { action: 'undo', undoes: past.id, family: past.family, id: past.recordId, raw, clean, next: after ? { ...after, updatedAt: stamp } : null, past, tracked, stamp, date: past.date };
  }
  if (intent.kind === 'remove') {
    const { raw, clean } = find(intent.family, intent.id);
    if (!raw || !clean) stop('gone');
    // 只删用户看着的那一版
    if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
    return { action: 'remove', family: intent.family, id: intent.id, raw, clean, next: null, stamp, date: clean.date };
  }
  const family = FAMILY[intent.kind];
  const fields = intent.kind === 'trade' ? tradeFields(intent.values, today) : cashFields(intent.values, today);
  if (!intent.id) return { action: 'add', family, id: `${intent.kind === 'trade' ? 'tr' : 'cf'}_${op}`, next: { ...fields, createdAt: stamp, updatedAt: stamp, cashTrackedCny: null }, stamp, date: fields.date };
  const { raw, clean } = find(family, intent.id);
  if (!raw || !clean) stop('gone');
  // 表单打开之后，这条记录在别处改过：先换成最新的再说
  if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
  if (Object.keys(fields).every((key) => fields[key] === clean[key]) && (fields.use || '') === (raw.use || '')) stop('unchanged');
  const next = { ...raw, ...fields, ...(raw.use && !fields.use ? { use: '' } : {}), updatedAt: stamp };
  const tracked = followsDate(list, family, clean) ? byDate(family, CLEAN[family](next)) : undefined;
  return { action: 'edit', family, id: intent.id, raw, clean, next, tracked, stamp, date: fields.date };
}
/* ── 算出候选账本 ── */
export function plan(snapshot, asked, { market = null, prices = null, today: day = new Date(), now = Date.now(), op = 'draft' } = {}) {
  // 接货带出的那笔买入和接货是一次操作，从哪边撤都是一起撤
  // 合并时没选上的那一头已经不在了的，剩下的这一头自己撤
  const led = asked.kind === 'undo' && rows(snapshot.revisions).find((item) => item.id === asked.id)?.lead;
  const lead = led && rows(snapshot.revisions).some((item) => item.id === led) && led;
  // 更正那笔时一起改的理由，也是一次操作
  const pair = asked.kind === 'undo' ? undoPair(snapshot, lead || asked.id) : null;
  const intent = pair || lead ? { ...asked, id: pair ? pair.lead.id : lead } : asked;
  const today = formatLocalDate(day);
  const env = { market, today: day };
  try {
    const before = (feed) => (own) => returnsOf(own, feed, { prices, today: day });
    const draft = withLedger(snapshot, { ...env, reuse: true }, (feed) => { checkClosed(rows(snapshot.revisions)); const options = { today, now, op, figures: before(feed) }; const draft = withWhy(snapshot, intent, options, () => builderOf(snapshot, intent)(snapshot, intent, options)); return pair ? withNote(draft, pair.note, options) : draft; });
    // 模型和决策记录不牵动任何数，不重算，今天的快照也不动
    if (draft.quiet) {
      const revision = { ...withRule(draft.revision, snapshot, today), op, effect: draft.effect };
      return { ok: true, snapshot: withWriter({ ...draft.snapshot, revisions: [...rows(snapshot.revisions), revision] }), effect: draft.effect, revision, intent: { removes: draft.removes, restores: draft.restores, rebuilds: [] } };
    }
    // 年度回填只改那一年的合计，当天的快照和当年的持仓都不重做
    const after = draft.still ? withLedger(snapshot, { ...env, reuse: true, yearly: draft.snapshot.yearlyManual }, (feed) => ({ cashCny: null, history: {}, figures: returnsOf(draft.snapshot, feed, { prices, today: day }) }))
      : withLedger(draft.snapshot, env, (feed) => ({ ...measure(draft.scope), history: todayRows(draft.snapshot, today, feed) }));
    // 当天快照和当年持仓随这一笔重新生成，否则明天看到的今天还是记账之前的样子
    const fresh = keepToday(draft.snapshot, after.history);
    Object.assign(draft.snapshot, fresh);
    const rebuilds = Object.keys(fresh).map((family) => `${family}|${after.history[family][KEY[family]]}`);
    const effect = effectOf(draft, after);
    const added = (draft.revisions || [draft.revision]).map((item) => ({ ...withRule(item, snapshot, today), op, effect: item.effect ? item.effect : draft.revisions && draft.family === 'holdings' ? { ...effect, symbols: effect.symbols.filter(({ symbol }) => symbol === item.recordId), dividends: effect.dividends.filter(({ symbol }) => symbol === item.recordId) } : effect }));
    draft.snapshot.revisions = [...rows(snapshot.revisions), ...added];
    return { ok: true, snapshot: withWriter(draft.snapshot), effect, revision: added[0], intent: { removes: draft.removes, restores: draft.restores, rebuilds } };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.detail };
    throw error;
  }
}

function builderOf(snapshot, intent) {
  const family = { receipt: 'dividendLedger', payout: 'dividendLedger', holding: 'holdings', costs: 'holdings', ipo: 'ipoRounds', ipoSell: 'ipoRounds', ...Object.fromEntries(OPTIONS.map((kind) => [kind, 'options'])), calibrate: 'account', liability: 'account', yearly: 'yearlyManual', ...NOTES }[intent.kind] || (intent.kind === 'undo' ? rows(snapshot.revisions).find((item) => item.id === intent.id)?.family : intent.family);
  return { dividendLedger: buildReceipt, holdings: buildHolding, ipoRounds: buildIpo, account: buildAccount, yearlyManual: buildYearly, investModels: buildNote, decisions: buildNote, options: (book, own, options) => buildOption(book, own, { ...options, build }) }[family] || build;
}

/* 今天的快照和今年的持仓换成新的，别的日子不动 */
const KEY = { dailySnapshots: 'date', yearlyHoldings: 'year' };
export const keepToday = (snapshot, history) => Object.fromEntries(Object.entries(history).filter(([, row]) => row).map(([family, row]) => [family,
  [...rows(snapshot[family]).filter((item) => item?.[KEY[family]] !== row[KEY[family]]), row].sort((left, right) => (family === 'dailySnapshots' ? String(left?.date).localeCompare(String(right?.date)) : right?.year - left?.year))]));

/* ── 当天快照用哪次的报价（H3-03）──
   最近一份持仓快照记着每只的报价和两种汇率各是什么时候的：quoted 是 [成交日, 取到的时间]，rated 是 [汇率, 取到的时间]。
   手上的行情比它旧，就用它留下的那个价，逐只比较。股数、现金和负债始终用现在账上的，所以记账照常反映进去 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const timeOf = (value) => Date.parse(value || '') || 0;
function newer([on, at], [otherOn, otherAt]) {
  return on && otherOn && on !== otherOn ? on > otherOn : timeOf(at) > timeOf(otherAt);
}
const quotedAt = (feed, symbol) => { const own = feed?.quotes.get(symbol); return own?.price ? [DAY.test(own.raw.tradedOn || '') ? own.raw.tradedOn : '', own.raw.priceUpdatedAt || own.raw.fileAt || feed.updatedAt || ''] : ['', '']; };
const ratedAt = (feed, currency) => (feed?.rates[currency]?.source === 'market' ? ['', feed.ratesUpdatedAt || ''] : ['', '']);
/* 账本里留下的最近一次报价和汇率 */
function keptPrices(books) {
  const [prices, rates] = [new Map(), new Map()];
  const put = (map, key, value, mark, about = {}) => { if (value > 0 && timeOf(mark?.[1]) && (!map.has(key) || newer(mark, map.get(key).mark))) map.set(key, { value, mark, about }); };
  books.flatMap((book) => rows(book?.yearlyHoldings)).forEach((entry) => {
    rows(entry?.holdings).forEach(({ symbol, price, name, currency }) => put(prices, symbol, safeNumber(price, 0), entry.quoted?.[symbol], { ...(name ? { name } : {}), ...(currency ? { currency } : {}) }));
    Object.entries(entry?.rated || {}).forEach(([currency, [value, at]]) => put(rates, currency, safeNumber(value, 0), ['', at]));
  });
  return { prices, rates };
}

/* 合并时把两边的账都给进来，各自留下的报价取最近的。
   手上的行情缺了几只、或者还没取到：当天已经估过值的，用留下的报价补齐，当天记的账照样算进去（H3-03b）。
   当天还没估过值，或者有一只哪边都没有报价，合计不可信，不写，也不换掉已有的快照 */
export function todayRows(snapshot, today, feed, books = [snapshot]) {
  const pick = () => [state.dailySnapshots.find((item) => item.date === today), state.yearlyHoldings.find((item) => item.year === Number(today.slice(0, 4)))];
  let [row, holding] = pick();
  const kept = keptPrices(books);
  const missing = new Set(rows(row?.holdings).filter((item) => item.shares > EPSILON && !(safeNumber(state.quotes[item.symbol]?.price, 0) > 0)).map((item) => item.symbol));
  if (missing.size) {
    const valued = books.some((book) => rows(book?.dailySnapshots).some((item) => item?.date === today));
    // 补上了报价却不知道当时的汇率，折算出来的也不可信
    const usable = (symbol) => { const own = kept.prices.get(symbol); const currency = own && (own.about.currency || currencyOf(symbol)); return Boolean(own) && (currency === 'CNY' || feed?.rates[currency]?.source === 'market' || kept.rates.has(currency)); };
    if (!valued || ![...missing].every(usable)) return {};
  }
  const prices = [...kept.prices].filter(([symbol, { mark }]) => missing.has(symbol) || (state.quotes[symbol] && newer(mark, quotedAt(feed, symbol))));
  const rates = [...kept.rates].filter(([currency, { mark }]) => newer(mark, ratedAt(feed, currency)));
  if (prices.length || rates.length) {
    const before = { ...state };
    try {
      state.quotes = { ...state.quotes, ...Object.fromEntries(prices.map(([symbol, { value, about }]) => [symbol, { ...(state.quotes[symbol] || inferQuote(symbol)), ...(missing.has(symbol) ? about : {}), price: value }])) };
      state.rates = { ...state.rates, ...Object.fromEntries(rates.map(([currency, { value }]) => [currency, value])) };
      state.dividendLedger = state.dividendLedger.slice();
      invalidateComputeCache();
      settleRevenueData(new Date(`${today}T12:00:00`));
      [row, holding] = pick();
    } finally { Object.assign(state, before); invalidateComputeCache(); }
  }
  const [oldPrices, oldRates] = [new Map(prices), new Map(rates)];
  const quoted = Object.fromEntries(rows(holding?.holdings).map(({ symbol }) => [symbol, oldPrices.get(symbol)?.mark || quotedAt(feed, symbol)]).filter(([, mark]) => timeOf(mark[1])));
  const rated = Object.fromEntries(['USD', 'HKD'].map((currency) => [currency, oldRates.has(currency) ? [oldRates.get(currency).value, oldRates.get(currency).mark[1]] : [feed?.rates[currency]?.value, ratedAt(feed, currency)[1]]]).filter(([, [, at]]) => timeOf(at)));
  const marks = { ...(Object.keys(quoted).length ? { quoted } : {}), ...(Object.keys(rated).length ? { rated } : {}) };
  return { dailySnapshots: withOwed(row, today), yearlyHoldings: holding && { ...holding, ...marks } };
}

/* 没了结的期权是负债。旧版的结算不认识它，写快照时从净资产里减掉，另外写明减了多少。没记过期权的账本，快照和以前一样 */
function withOwed(row, today) {
  const options = rows(state.options);
  if (!row || !options.length) return row;
  const owed = optionsOwed(options, today, (currency) => safeNumber(row.rates?.[currency], 0));
  return { ...row, netCny: roundMoney(row.netCny - owed), optionLiabilityCny: owed };
}

function build(snapshot, intent, options) {
  const change = readIntent(snapshot, intent, options);
  const { family, id, clean, stamp, action, past } = change;
  const isTrade = family === 'trades';
  const next = change.next && CLEAN[family]({ ...change.next, id });
  if (isTrade && !options.linked) guardLinked(clean, next);
  // 退回到没有标过去向的样子，那一项是有意去掉的
  const unmarked = family === 'cashFlows' && change.raw && change.next && Object.hasOwn(change.raw, 'use') && !Object.hasOwn(change.next, 'use');
  const symbols = isTrade ? [...new Set([clean?.symbol, next?.symbol].filter(Boolean))] : [];
  const year = Number((next || clean).date.slice(0, 4));
  const before = measure({ symbols, year });
  const [cashOn, closed] = [state.currentCashCny === null ? null : state.currentCashAsOfDate, state.cashDayClosed];
  const base = cashBase();
  const trackedBefore = trackedNow(family, clean);
  const result = { ...snapshot };
  const removes = unmarked ? [`cashFlows|${id}|use`] : []; const restores = []; const others = [];

  const short = new Map(symbols.map((symbol) => [symbol, shortOf(symbol)]));
  if (isTrade && next && action !== 'undo' && next.side === 'sell' && !state.holdings.some((item) => item.symbol === next.symbol)) stop('not-held', { field: 'symbol', symbol: next.symbol });
  const sinceBefore = state.positionOpeningDate;
  const told = isTrade ? startings() : new Map();
  // 起点之前的旧交易原来就在，改它的价格和备注不受影响
  const settledEarlier = clean && next && clean.date < sinceBefore && next.date === clean.date;
  // 撤销只是放回原来就有的记录，当时在起点之前，放回去也一样
  let since = isTrade && next && !settledEarlier ? openingFor(next.date, action === 'undo') : sinceBefore;

  // 记账起点以前的买卖，现金也早就算在余额里
  const early = Boolean(isTrade && next && since && next.date < since);
  // 改早了日期，起点跟着往前挪的，按挪过以后的起点算这笔钱：它没有变成期初就有的，钱照样付过。
  // 撤销以后再恢复也一样，只是补填过收盘余额的账本才只看日期，别的照当初占的放回去
  const tracked = (action === 'edit' || (action === 'undo' && state.cashDayClosed)) && change.tracked !== undefined && since < sinceBefore && counts(next.date) ? IMPACT[family](next) : change.tracked;
  moveCash(family, clean, next, early && (action === 'add' || (action === 'edit' && tracked !== undefined)) ? 0 : tracked);
  // 以原文为准，只补上编号和占了多少现金，不顺手给旧记录添字段
  const record = next && { ...change.next, id, ...(next.cashTrackedCny === null || next.cashTrackedCny === undefined ? {} : { cashTrackedCny: next.cashTrackedCny }) };
  const list = [...rows(snapshot[family]).filter((item) => idOf(item) !== id), ...(record ? [record] : [])];
  result[family] = list.sort((left, right) => `${right?.date}|${right?.id}`.localeCompare(`${left?.date}|${left?.id}`));

  // 删除标记：删掉的留下标记，恢复的去掉标记
  const marks = { ...(snapshot.recordTombstones || {}) };
  const listOf = (name) => rows(marks[name]);
  if (!record) marks[MARK[family]] = [...new Set([...listOf(MARK[family]).map(String), id])];
  else if (listOf(MARK[family]).map(String).includes(id)) { marks[MARK[family]] = listOf(MARK[family]).filter((item) => String(item) !== id); restores.push(`${family}|${id}`); }

  const dividends = { changes: [], kept: [] };
  if (isTrade) {
    const trades = [...state.trades.filter((item) => item.id !== id), ...(next ? [next] : [])];
    const pastSince = past?.others.find((item) => item.family === 'account');
    // 当时把起点往前挪过，撤销时退回去。这期间记了更早的交易就不退
    if (pastSince && pastSince.after === sinceBefore && !trades.some((item) => !pastSince.before || item.date < pastSince.before)) since = pastSince.before;

    /* 持仓：第一次买入自动建，名下再没有交易且期初为 0 时自动撤掉 */
    let holdings = rows(snapshot.holdings);
    const own = (symbol) => holdings.find((item) => symbolOf(item?.symbol) === symbol);
    const swap = (symbol, from, to) => {
      holdings = from ? holdings.flatMap((item) => (item === from ? (to ? [to] : []) : [item])) : [...holdings, to];
      others.push({ family: 'holdings', id: symbol, before: from || null, after: to || null });
    };
    const pastOf = (symbol) => rows(past?.others).find((item) => item.family === 'holdings' && item.id === symbol);
    const created = next && !own(next.symbol) ? next.symbol : '';
    if (created) {
      const fresh = Math.max(safeNumber(snapshot.nextId, 1), ...state.holdings.map((item) => item.localId + 1));
      const kept = archived(snapshot.revisions, created);
      const localId = kept && !state.holdings.some((item) => item.localId === kept.localId) ? kept.localId : fresh;
      // 撤销回到当时的归仓，新记的按表单上选的
      const bucket = action === 'undo' ? (pastOf(created)?.before || kept)?.bucket || next.bucket : next.bucket;
      swap(created, null, { ...(kept || { symbol: next.symbol, quantity: 0, taxRateOverride: '', dividendPerShareTtmOverride: '', dividendPerShareTtmOverrideTouched: false, createdAt: stamp }), localId, bucket, updatedAt: stamp });
      result.nextId = Math.max(localId + 1, safeNumber(snapshot.nextId, 1));
      if ([...listOf('holdingSymbols'), ...listOf('holdingDeletes').map((item) => item?.symbol)].some((item) => symbolOf(item) === next.symbol)) {
        marks.holdingSymbols = listOf('holdingSymbols').filter((item) => symbolOf(item) !== next.symbol);
        marks.holdingDeletes = listOf('holdingDeletes').filter((item) => symbolOf(item?.symbol) !== next.symbol);
        restores.push(`holdings|${next.symbol}`);
      }
    }
    // 没有行情的代码，账上记下它用什么钱交易，免得按人民币折算
    if (next && next.currency !== 'CNY' && !state.quotes[next.symbol]?.currency) result.quotes = { ...(snapshot.quotes || {}), [next.symbol]: { ...(snapshot.quotes?.[next.symbol] || {}), symbol: next.symbol, currency: next.currency } };
    // 归仓说的是这家公司，改了就跟着改。撤销时各只证券只退回当时改过的
    const moved = intent.moveBucket && next && own(next.symbol);
    if (moved && (moved.bucket === 'income' ? 'income' : 'core') !== next.bucket) swap(next.symbol, moved, { ...moved, bucket: next.bucket, updatedAt: stamp });
    symbols.forEach((symbol) => {
      const [then, now] = [pastOf(symbol), own(symbol)];
      if (then?.before && then.after && now && then.before.bucket !== then.after.bucket && now.bucket === then.after.bucket) swap(symbol, now, { ...now, bucket: then.before.bucket, updatedAt: stamp });
    });
    symbols.filter((symbol) => !trades.some((item) => item.symbol === symbol)).forEach((symbol) => {
      // 撤销只撤掉记账时自动建的。原来就在账上的空持仓留着
      if (action === 'undo' && !holdingChanges(snapshot.revisions, symbol).some((item) => !item.before)) return;
      const empty = own(symbol);
      if (!empty || safeNumber(empty.quantity ?? empty.shares, 0) > 0) return;
      swap(symbol, empty, null);
      marks.holdingSymbols = [...new Set([...listOf('holdingSymbols').map(String), symbol])];
      marks.holdingDeletes = [...listOf('holdingDeletes').filter((item) => symbolOf(item?.symbol) !== symbol), { symbol, deletedAt: stamp }];
    });
    result.holdings = holdings;

    // 起点以前的派息按期初持股算，补更早的买卖不影响
    const from = [[clean?.date, next?.date].filter(Boolean).sort()[0], [since, sinceBefore].sort()[0]].sort().at(-1);
    Object.assign(dividends, reviseDividends({
      symbols, from, today: options.today, stamp, restore: past?.others.filter((item) => item.family === 'dividendLedger') || [],
      apply() {
        const live = new Map(state.holdings.map((item) => [item.symbol, item]));
        others.filter((item) => item.family === 'holdings').forEach(({ id: symbol, after: to }) => { if (to) live.set(symbol, { ...(live.get(symbol) || {}), ...to, symbol }); else live.delete(symbol); });
        state.trades = trades; state.holdings = [...live.values()]; state.positionOpeningDate = since;
        invalidateComputeCache();
      }
    }));
    symbols.forEach((symbol) => { const now = shortOf(symbol); if (now && now.shares > (short.get(symbol)?.shares || 0) + EPSILON) stop('oversold', { ...now, own: now.id === id, field: 'shares' }); });
    symbols.forEach((symbol) => { const now = brokenEarly(told.get(symbol), symbol, action, past, snapshot.revisions); if (now) stop('oversold', { ...now, own: now.id === id, field: 'shares' }); });
    if (since !== sinceBefore) { result.positionOpeningDate = since; if (!since) removes.push('account||positionOpeningDate'); others.push({ family: 'account', id: 'positionOpeningDate', before: sinceBefore, after: since }); }
  }

  applyDividends(snapshot, result, dividends.changes, { removes, others, stamp });
  if (Object.keys(marks).length || snapshot.recordTombstones) result.recordTombstones = marks;
  if (state.currentCashCny !== null) { result.currentCashCny = state.currentCashCny; result.currentCashAsOfDate = state.currentCashAsOfDate; }
  /* 往年归档里的净入金来自流水。那一年最后一笔也删掉后，归档不能还留着旧数 */
  if (!isTrade) {
    const left = new Set(rows(result.cashFlows).map((item) => Number(formatDateLabel(item?.date).slice(0, 4))));
    const gone = [clean, next].filter(Boolean).map((item) => Number(item.date.slice(0, 4))).filter((item) => !left.has(item));
    if (gone.length && Array.isArray(snapshot.yearlyArchives)) result.yearlyArchives = snapshot.yearlyArchives.map((item) => (gone.includes(Number(item?.year)) && item.netInflowCny !== null && item.netInflowCny !== undefined ? { ...item, netInflowCny: 0 } : item));
  }

  return {
    snapshot: result, removes, restores, before, year, symbols, family, dividends, scope: { symbols, year }, since, early, closed,
    revision: {
      id: `rv_${options.op}`, at: stamp, action, ...(change.undoes ? { undoes: change.undoes } : {}), family, recordId: id, date: change.date,
      before: change.raw || null, after: record, tracked: { before: trackedBefore, after: next ? safeNumber(next.cashTrackedCny, 0) : 0 }, cashOn, cashBase: base, others
    }
  };
}

/* 成交额：原币与折合人民币，都不含费用 */
const dealOf = (item) => ({ currency: item.currency, fxRate: item.fxRate, native: roundMoney(item.shares * item.price), cny: getTradeCashImpactCny({ ...item, side: 'sell', feeCny: 0 }) });
/* 前后各是多少。界面和修订历史都用它 */
function effectOf({ before, year, symbols, family, dividends, revision = { others: [], tracked: {} }, receipt, early, since, closed, ipo, option, basis }, after) {
  if (family === 'yearlyManual') return { cash: { before: null, after: null, delta: null }, symbols: [], dividends: [], keptDividends: 0, yearly: yearlyEffect(year, before.figures, after.figures) };
  const cashDelta = before.cashCny === null ? null : roundMoney(after.cashCny - before.cashCny);
  return {
    ...(receipt ? { receipt: { ...receipt, years: after.dividends.years.map((item, index) => ({ year: item.year, before: before.dividends.years[index].receivedCny, after: item.receivedCny })), projected: { year: after.dividends.year, before: before.dividends.projectedCny, after: after.dividends.projectedCny } } } : {}),
    cash: { before: before.cashCny, after: after.cashCny, delta: cashDelta },
    symbols: symbols.map((symbol) => ({ symbol, shares: [before.symbols[symbol].shares, after.symbols[symbol].shares], realizedCny: [before.symbols[symbol].realizedCny, after.symbols[symbol].realizedCny], realizedComplete: after.symbols[symbol].realizedComplete,
      ...(family === 'holdings' ? Object.fromEntries(['averageCostCny', 'valueCny', 'annualCny', 'unrealizedCny'].map((key) => [key, [before.symbols[symbol][key], after.symbols[symbol][key]]])) : {}), ...(early ? { early: after.symbols[symbol].early } : {}) })),
    ...(early ? { early: since } : {}),
    ...(family === 'cashFlows' ? { inflow: { year, before: before.netInflowCny, after: after.netInflowCny } } : {}),
    dividends: dividends.changes.map(({ from, to }) => ({ sourceId: (from || to).sourceId, symbol: (from || to).symbol, exDate: (from || to).exDate, shares: [from?.shares ?? 0, to?.shares ?? 0], netCny: [from?.netCny ?? 0, to?.netCny ?? 0] })),
    keptDividends: dividends.kept.length, ...(family === 'trades' && revision.after ? { deal: dealOf(revision.after) } : {}),
    // 日期在现金校准以前，这一笔已经包含在余额里。frozen 是校准时就在账上的，日期不早也不再动现金
    ...(option ? inOption({ revision, option, closed }) : inBalance({ family, revision, receipt, closed })),
    ...(ipo ? { ipo: ipoEffect(ipo, before, after) } : {}),
    ...(option ? { option: optionEffect(option, before, after) } : {}),
    ...(basis ? { basis: { ...basis, netCny: [before.netCny, after.netCny], liabilityCny: [before.liabilityCny, after.liabilityCny] } } : {}),
    opened: revision.others.some((item) => item.family === 'holdings' && !item.before), closed: revision.others.some((item) => item.family === 'holdings' && !item.after)
  };
}
function inBalance({ family, revision, receipt, closed }) {
  const { after, cashOn, leg, tracked } = revision;
  if (!after || !cashOn || (receipt && after.confirmed !== true) || family === 'holdings') return {};
  if (family === 'account') { const loan = revision.others.find((item) => item.family === 'loanFlows')?.after; return !loan || tracked.after ? {} : loan.date < cashOn || (closed && loan.date === cashOn) ? { absorbed: true } : { frozen: true }; }
  const own = family === 'ipoRounds' ? (leg ? after.sells.find((sell) => sell.id === leg) : after) : after;
  if (!own || (family === 'ipoRounds' ? revision.legs.after[leg || 'buy'] : tracked.after)) return {};
  const date = family === 'ipoRounds' ? own.buyDate || own.date : receipt ? dayOf(family, after) : after.date;
  return date < cashOn || (closed && date === cashOn) ? { absorbed: true } : revision.action === 'edit' ? { frozen: true } : {};
}
/* 期权：开仓看权利金那一笔，接货看带出来的那笔买卖。登记时说明余额里已经有了的，另外写明 */
function inOption({ revision, option, closed }) {
  const { after, leg, cashOn } = revision;
  if (!after || !cashOn || option.quote) return {};
  if (option.trade) return inBalance({ family: 'trades', revision: option.trade, closed });
  if (leg) {
    const event = cleanOption(after).events.find((item) => item.id === leg);
    return !event || !IMPACT.optionEvent(event) || revision.legs.after[leg] ? {} : event.date < cashOn || (closed && event.date === cashOn) ? { absorbed: true } : {};
  }
  if (after.included) return { included: true };
  if (revision.legs.after.open) return {};
  return after.date < cashOn || (closed && after.date === cashOn) ? { absorbed: true } : revision.action === 'edit' ? { frozen: true } : {};
}
/* 两次试算在用户看来是不是一回事 */
export const sameEffect = (left, right) => text(left) === text(right);
