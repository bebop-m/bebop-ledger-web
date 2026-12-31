/* 记账公用的规则（E2 起）：读数、现金基准、记录版本、撤销的先后。买卖、出入金和股息都用这一套。
   现金怎么算仍用现有的函数，这里不另立公式。 */
import { state, adjustCashForRecordChange, adjustCurrentCashBalance } from '../state.js';
import { getCashFlowCashImpactCny, getDividendCashImpactCny, getIpoBuyCashImpactCny, getIpoSellCashImpactCny, getTradeCashImpactCny } from '../compute.js';
import { canonicalDividendSourceId, formatDateLabel, roundMoney, safeNumber, sanitizeCashFlowEntry, sanitizeDividendLedgerEntry, sanitizeTradeEntry } from '../utils.js';
import { cleanRound } from '../selectors/ipo.js';
import { cleanOption, getOptionEventCashCny, getOptionOpenCashCny } from '../selectors/options.js';
import { isJumbled, numberOf } from './security.js';

export const EPSILON = 0.000001;
export const IMPACT = { trades: getTradeCashImpactCny, cashFlows: getCashFlowCashImpactCny, dividendLedger: getDividendCashImpactCny, ipoBuy: getIpoBuyCashImpactCny, ipoSell: getIpoSellCashImpactCny, optionOpen: getOptionOpenCashCny, optionEvent: getOptionEventCashCny, loanFlows: (item) => item.amountCny };
export const CLEAN = { trades: sanitizeTradeEntry, cashFlows: sanitizeCashFlowEntry, dividendLedger: sanitizeDividendLedgerEntry, ipoRounds: cleanRound, options: cleanOption };
/* 一条记录里装着好几笔的两种：打新的缴款和每次卖出，期权的开仓和每次了结。第一笔就是记录本身，其余在 list 里 */
export const PARTS = { ipoRounds: { first: 'buy', list: 'sells', prefix: 'ips', kinds: ['ipoBuy', 'ipoSell'] }, options: { first: 'open', list: 'events', prefix: 'oe', kinds: ['optionOpen', 'optionEvent'] } };
const EARLIEST = '1990-01-01';
const LARGEST = 1e12;

export const rows = (value) => (Array.isArray(value) ? value : []);
export const idOf = (item) => String(item?.id ?? '').trim();
export const text = (value) => JSON.stringify(value);
/* 一次派息的身份：哪只证券、哪天除权、每股多少、什么币种。各处写法不同的先统一 */
export const payoutKey = (item) => canonicalDividendSourceId(sanitizeDividendLedgerEntry(item)?.sourceId);
/* 这一笔的钱算在哪一天。股息看实际到账日 */
export const dayOf = (family, item) => (family === 'dividendLedger' ? item.receivedDate || item.payDate || item.exDate : family === 'ipoBuy' ? item.buyDate : item.date);
/* 问题只说是什么、在哪一项，怎么措辞由界面决定 */
export class Problem extends Error { constructor(code, detail = {}) { super(code); this.detail = { code, ...detail }; } }
export const stop = (code, detail) => { throw new Problem(code, detail); };

/* ── 读用户填的内容 ── */
export function amount(values, field, { min = 0, open = true } = {}) {
  const value = numberOf(values[field]);
  if (value === null) stop(!String(values[field] ?? '').trim() ? 'blank' : isJumbled(values[field]) ? 'separator' : 'not-number', { field });
  if (open ? value <= min : value < min) stop('too-small', { field });
  if (value > LARGEST) stop('too-large', { field });
  return value;
}
export function dateOf(values, today) {
  const date = formatDateLabel(values.date);
  if (!date) stop('blank', { field: 'date' });
  if (date > today) stop('future', { field: 'date' });
  if (date < EARLIEST) stop('too-old', { field: 'date' });
  return date;
}

/* 同一天里按记下的先后排。时间取现在，但总比账上已有的晚，设备时间拨回去也不会排到前面。
   每次修订的时间因此各不相同，可以拿来认版本 */
export function stampAfter(now, revisions) {
  const last = [...state.trades, ...state.cashFlows, ...state.ipoRounds, ...rows(state.options)].reduce((most, item) => Math.max(most, Date.parse(item.createdAt) || 0), Date.parse(revisions.at(-1)?.at) || 0);
  return new Date(Math.max(now, Math.min(last + 1, now + 86400000))).toISOString();
}

/* ── 现金 ──
   校准日之前的记录已经包含在余额里，不再冲一次。校准时已经在账上的记录也是，之后改它的日期同样不冲（沿用旧版规则）。
   tracked 给出时以它为准：撤销按当初动过的现金退回，这次校准以后才记的按新日期重新定 */
export function moveCash(family, before, after, tracked) {
  if (state.currentCashCny === null) return;
  const impact = IMPACT[family];
  const held = trackedNow(family, before);
  adjustCashForRecordChange(before, before ? impact(before) : 0, before && dayOf(family, before), after, after ? impact(after) : 0, after && dayOf(family, after));
  const settled = tracked === undefined && after && !held && !counts(dayOf(family, after)) ? 0 : tracked;
  if (!after || settled === undefined) return;
  adjustCurrentCashBalance(settled - after.cashTrackedCny);
  after.cashTrackedCny = settled;
}
/* 这一天发生的钱，校准时填的余额里还没有。补填以前某天的余额，说的是那天收盘后的数，当天的也已经在内 */
export const counts = (date, asOf = state.currentCashAsOfDate, closed = state.cashDayClosed) => date > asOf || (date === asOf && !closed);
/* 只看日期，这一笔该在余额里占多少。记账起点以前的买卖早就包含在内。on 给出时，看的是那一次的余额 */
export const byDate = (family, item, on) => ((on ? counts(dayOf(family, item), on.date, Boolean(on.closed)) : counts(dayOf(family, item))) && !(family === 'trades' && item.date < state.positionOpeningDate) ? IMPACT[family](item) : 0);
/* 这条记录现在在余额里占了多少 */
export function trackedNow(family, item) {
  if (!item || state.currentCashCny === null) return 0;
  if (item.cashTrackedCny !== null && item.cashTrackedCny !== undefined) return safeNumber(item.cashTrackedCny, 0);
  return dayOf(family, item) >= state.currentCashAsOfDate ? IMPACT[family](item) : 0;
}

/* 一条记录里动过现金的每一笔。打新一轮有好几笔：缴款一笔，每次卖出各一笔，各自有各自的日期。期权也一样 */
export const legsOf = (family, item) => {
  const parts = PARTS[family];
  if (!item || !parts) return item ? [{ key: '', kind: family, item }] : [];
  return [{ key: parts.first, kind: parts.kinds[0], item }, ...item[parts.list].map((one) => ({ key: one.id, kind: parts.kinds[1], item: one }))];
};
const nameOf = (family, id, key) => [family, id, key].filter(Boolean).join('|');
/* 账上全部动过现金的笔 */
export function allLegs() {
  const list = (family, items, id = (item) => item.id) => items.flatMap((item) => legsOf(family, item).map((leg) => ({ ...leg, family, id: id(item), name: nameOf(family, id(item), leg.key) })));
  return [...list('trades', state.trades), ...list('cashFlows', state.cashFlows), ...list('dividendLedger', state.dividendLedger.filter((item) => item.confirmed === true), payoutKey), ...list('ipoRounds', state.ipoRounds), ...list('options', rows(state.options)), ...list('loanFlows', state.loanFlows || [])];
}

/* 余额里除去各条记录占的，剩下的就是校准时填的那个底数。记账、更正、删除都不会动它，重新校准才会变。
   用它认出一次修订之后有没有再校准过，同一天里校准两次也认得出 */
export function cashBase() {
  if (state.currentCashCny === null) return null;
  return roundMoney(state.currentCashCny - allLegs().reduce((total, { kind, item }) => total + trackedNow(kind, item), 0));
}

/* ── 校准换了基准 ──
   校准和撤销校准都会换掉基准，修订里记着换之前每一笔占了多少（marks，占 0 的不写）、哪些只看日期（follows），
   换之后哪些只看日期（kept）。撤销校准时照着放回去，期间新记的按日期补进来。 */
export const rebases = (item) => item.family === 'account' && item.recordId === 'cash';
/* 补填收盘余额以后，又在旧版里直接改过余额的，那天就不再是收盘余额，按旧版的规则算 */
export function checkClosed(list) {
  if (state.cashDayClosed && !near(list.findLast(rebases)?.baseAfter, cashBase())) state.cashDayClosed = false;
}
/* 每次修订时用的是哪一次校准的基准。撤销校准就回到它之前的那一个 */
function groundsOf(list) {
  const before = []; const left = new Map();
  let now = '';
  list.forEach((item, index) => { before[index] = now; if (!rebases(item)) return; left.set(item.id, now); now = item.undoes ? left.get(item.undoes) ?? '' : item.id; });
  return { before, now };
}
const near = (left, right) => left !== undefined && left !== null && right !== null && Math.abs(left - right) <= 0.004;
/* 从这次修订到现在，现金基准没有变过，或者变了又变回来 */
export function sameBasis(list, item) {
  if (state.currentCashCny === null || item.cashOn !== state.currentCashAsOfDate) return false;
  if (item.cashBase !== undefined && !near(item.cashBase, cashBase())) return false;
  const { before, now } = groundsOf(list);
  return before[list.indexOf(item)] === now;
}
/* 修订里某一笔当时的样子。没有这一笔，或者股息还没到账，给 null */
function legIn(revision, side, key) {
  const record = revision[side];
  if (!record || (revision.family === 'dividendLedger' && record.confirmed !== true)) return null;
  if (!key) return { mark: record.cashTrackedCny ?? null, now: revision.tracked[side] };
  const { first, list } = PARTS[revision.family];
  const item = key === first ? record : rows(record[list]).find((one) => one.id === key);
  return item ? { mark: item.cashTrackedCny ?? null, now: revision.legs?.[side]?.[key] ?? 0 } : null;
}
const revisionsOf = (list, family, id) => list.filter((item) => item.family === family && item.recordId === id);
/* 这条记录占不占现金，是不是只由它的日期决定。
   这次校准以后才记的，或原先一直按日期算、这次校准以后才改过的，都是。校准时已经在账上的不是，它冻结不动。
   补填的是以前某天收盘的余额时，每一笔都只看日期：那天为止的在内，之后的不在，和记下、改动、撤销的先后无关 */
export function followsDate(list, family, clean, key = '') {
  if (family === 'loanFlows') return debtFollows(list, debtOf(list, clean.id));
  if (state.cashDayClosed) return true;
  const at = list.findLastIndex(rebases);
  const kept = at >= 0 && near(list[at].baseAfter, cashBase()) && list[at].kept.includes(nameOf(family, clean.id, key));
  const own = revisionsOf(list.slice(at + 1), family, clean.id).filter((item) => legIn(item, 'before', key) || legIn(item, 'after', key));
  const first = own.find((item) => sameBasis(list, item));
  if (!first) return kept;
  const leg = legsOf(family, clean).find((item) => item.key === key);
  if (!leg || legIn(own.at(-1), 'after', key)?.now !== trackedNow(leg.kind, leg.item)) return false;
  const was = legIn(first, 'before', key);
  return was ? was.mark === null || kept : ['add', 'confirm'].includes(first.action);
}
/* ── 借还款 ──
   跟着负债的修订走。一次负债修订从记下到更正、删除、撤销都是同一笔，动不动现金可以来回改，
   所以不看眼下有没有现金那一头，只看它第一次记下是在这次校准之前还是之后：之前的余额里已经有了，之后的只看日期 */
export const rootId = (list, item) => { const { root } = undoOf(list, item); return root?.origin || root?.id || item.id; };
const debtOf = (list, loan) => { const own = list.find((item) => item.loan === loan); return own ? rootId(list, own) : ''; };
const bornAfter = (list, debt, ground) => { const at = list.findIndex((item) => item.id === debt); return at >= 0 && at > list.findIndex((item) => item.id === ground); };
export function debtFollows(list, debt) {
  if (state.cashDayClosed) return true;
  const first = list.find((item) => item.id === debt);
  if (!first) return false;
  // 旧版里直接改过余额的，只有改过以后才记的说得清
  return sameBasis(list, first) || (near(list.findLast(rebases)?.baseAfter, cashBase()) && bornAfter(list, debt, groundsOf(list).now));
}
/* 换基准之前，这一笔占了多少。那时还没有这一笔，给 undefined */
function markAt(list, at, family, id, key) {
  const name = nameOf(family, id, key);
  if (Object.hasOwn(list[at].marks, name)) return list[at].marks[name];
  const next = revisionsOf(list.slice(at + 1), family, id).find((item) => legIn(item, 'before', key) || legIn(item, 'after', key));
  return next && !legIn(next, 'before', key) ? undefined : 0;
}
/* 回到换之前的那个基准，这一笔该占多少。期间没动过的照原样放回去 */
export function trackedAt(list, at, { family, id, key, kind, item }) {
  if (family === 'loanFlows') {
    // 期间记过、改过的，按它记下的先后重新定；没动过的和别的记录一样照原样放回去
    const debt = debtOf(list, id);
    const follows = state.cashDayClosed || bornAfter(list, debt, groundsOf(list).before[at]);
    if (list.slice(at + 1).some((one) => rootId(list, one) === debt)) return { mark: follows ? byDate(kind, item) : 0, follows };
  }
  const mark = markAt(list, at, family, id, key);
  // 换基准时正好删着、后来才恢复的：如果更早那次校准时它已经在账上，那个余额里就有它，不再算一遍
  if (mark === undefined && !state.cashDayClosed) {
    const { before } = groundsOf(list);
    const born = list.indexOf(birthOf(list, family, id, key).first);
    if (before[at] && born < list.findIndex((one) => one.id === before[at])) return { mark: 0, follows: false };
  }
  const follows = mark === undefined || mark === null || list[at].follows.includes(nameOf(family, id, key));
  const touched = revisionsOf(list.slice(at + 1), family, id).length > 0;
  if (!touched) return { mark: mark ?? null, follows };
  // 打新和期权的日期一定说得清算不算；买卖和出入金原来占着的，沿用旧版规则一直占着
  return { mark: follows || (mark && PARTS[family]) ? byDate(kind, item) : mark ? IMPACT[kind](item) : 0, follows };
}
/* 这一笔是哪次修订记下的。known 为假：最早的一次修订之前就有它，说不清什么时候记的。
   股息改回待收以后又确认一次，是新收的一笔，从那次算起；撤销和恢复回到原来那一次（J3-10） */
function birthOf(list, family, id, key = '') {
  let now = { first: null, known: false }; const turns = new Map();
  revisionsOf(list, family, id).forEach((item) => {
    const [had, has] = ['before', 'after'].map((side) => Boolean(legIn(item, side, key)));
    if (!had && !has) return;
    const { root, back } = undoOf(list, item); const was = now;
    if (item.undoes && turns.has(root?.id)) now = turns.get(root.id)[back ? 0 : 1];
    else if (!now.first || (!had && has && !item.undoes)) now = { first: item, known: !had };
    if (!item.undoes) turns.set(item.id, [was.first ? was : now, now]);
  });
  return now;
}
/* 一笔现金最早是什么时候记下的，接货带出的买卖跟着那次接货，借还款跟着那次负债修订（J3-08 至 J3-10）。
   后来的更正、撤销和恢复都不改变它和校准的先后。查不到第一次记下的，给空 */
export function bornAt(revisions, family, id, key = '') {
  const list = rows(revisions);
  if (family === 'loanFlows') return list.find((item) => item.id === debtOf(list, id))?.at ?? '';
  const { first, known } = birthOf(list, family, id, key);
  if (!known) return '';
  const lead = first.lead && list.find((item) => item.id === first.lead);
  return (lead?.family === 'options' ? lead : first).at;
}
/* 现在算数的那次校准是什么时候填的。撤销过校准的，回到它之前那次的时间；没有校准过，给空 */
export const groundedAt = (list) => { const { now } = groundsOf(list); return list.find((item) => item.id === now)?.at ?? ''; };
/* 现在用着的是哪一次校准，和每次换基准之前用着的是哪一次。没有校准过的，编号为空，日期看换之前的余额 */
export const groundId = (list) => groundsOf(list).now;
/* 同上，但在旧版里直接改过余额的说不清是哪一次，给 undefined */
export function surelyOn(list) { const turn = list.findLast(rebases); return !turn || near(turn.baseAfter, cashBase()) ? groundId(list) : undefined; }
export function turnsOf(list) {
  const { before } = groundsOf(list);
  return list.flatMap((turn, index) => { if (!rebases(turn)) return []; return [{ turn, id: before[index], at: list.find((item) => item.id === before[index])?.at ?? '', on: turn.before }]; });
}
/* 撤销一次改动，这一笔该占多少现金。now 是账上现在的，next 是要放回去的，没有就给 null */
export function trackedBack(list, past, { family, id = past.recordId, key = '', now, next }) {
  if (!next) return undefined;
  const { kind } = next;
  if (state.cashDayClosed) return byDate(kind, next.item);
  if (sameBasis(list, past)) return now && trackedNow(kind, now.item) !== legIn(past, 'after', key)?.now ? undefined : legIn(past, 'before', key)?.now ?? 0;
  if (now) return followsDate(list, family, { ...(PARTS[family] ? now.round : now.item), id }, key) ? byDate(kind, next.item) : undefined;
  // 删掉以后换过基准。换回来的，按换走之前占的放回去；没换回来的，新的余额里已经没有它的事
  const { before, now: ground } = groundsOf(list);
  const turn = list.findLast(rebases);
  if (!turn || !near(turn.baseAfter, cashBase())) return 0;
  const at = list.slice(0, list.indexOf(past)).findLastIndex((item, index) => rebases(item) && before[index] === ground);
  const held = at < 0 ? 0 : trackedAt(list, at, { family, id, key, kind, item: next.item }).mark ?? byDate(kind, next.item);
  if (held) return held;
  // 另一台校准时还不知道这一笔：在那以后才记下的，那个余额里没有它，恢复时要收付（J3-08）
  const born = bornAt(list, family, id, key);
  return born > groundedAt(list) ? byDate(kind, next.item) : held;
}

/* ── 版本与撤销 ── */
/* 后台结算替派息记下的依据，不是用户改的内容（H3） */
export const EVIDENCE = ['noticedAt', 'sameAs', 'apart'];
// 展期从哪次买回接过来，合并时可能改接到留下的那次，也不是用户改的
const LOOSE = new Set(['updatedAt', 'cashTrackedCny', 'rolledFrom', ...EVIDENCE]);
/* 打新每笔卖出、期权每次了结上的现金标记也一样，不算内容 */
const inside = (key, value) => (['sells', 'events'].includes(key) && Array.isArray(value) ? value.map((sell) => Object.entries(sell || {}).filter(([name]) => name !== 'cashTrackedCny').sort()) : value);
const contentOf = (record, loose) => text(Object.entries(record).filter(([key]) => !loose(key)).map(([key, value]) => [key, inside(key, value)]).sort());
export const sameRecord = (left, right) => contentOf(left, (key) => LOOSE.has(key)) === contentOf(right, (key) => LOOSE.has(key));
/* 记录的版本。校准现金会改每条记录的现金标记，那不算内容变了 */
export function seenOf(record) {
  if (!record) return '';
  let mark = 0;
  for (const char of contentOf(record, (key) => key === 'cashTrackedCny' || EVIDENCE.includes(key))) mark = (Math.imul(mark, 31) + char.codePointAt(0)) >>> 0;
  return `${record.updatedAt || ''}|${mark.toString(36)}`;
}

/* 同一条记录从最近的一次撤起，撤完一次再撤前一次；撤掉的也从最近撤的一次恢复起。
   done 是现在算数的几次改动，gone 是撤掉、还能恢复的，都是最后一个先来。撤掉以后又改过，撤掉的就不能再恢复 */
export function canUndo(revisions, item) {
  if (!item?.recordId) return false;
  // 一次操作动了两条记录的（接货同时记一笔买入），要撤一起撤，有一条后来又改过就都不能撤
  return together(revisions, item).every((one) => onTop(revisions, one));
}
/* 同一次操作里的几次修订。主要的那次写着 carries，跟着它的写着 lead */
export function together(revisions, item) {
  const lead = item.lead ? rows(revisions).find((one) => one.id === item.lead) || item : item;
  return [lead, ...rows(lead.carries).map((id) => rows(revisions).find((one) => one.id === id)).filter(Boolean)];
}
function onTop(revisions, item) {
  const [done, gone] = [[], []];
  rows(revisions).filter((other) => other.family === item.family && other.recordId === item.recordId).forEach((one) => {
    if (one.undoes && one.undoes === done.at(-1)) { done.pop(); gone.push(one.id); return; }
    if (one.undoes && one.undoes === gone.at(-1)) gone.pop(); else gone.length = 0;
    done.push(one.id);
  });
  return done.at(-1) === item.id || gone.at(-1) === item.id;
}
/* 一次撤销说到底撤的是哪次改动。撤销的撤销就是恢复 */
export function undoOf(revisions, item) {
  let [root, back] = [item, false];
  while (root?.undoes) { root = rows(revisions).find((other) => other.id === root.undoes); back = !back; }
  return { root, back };
}
/* 这次改动现在还算不算数 */
export const isUndone = (revisions, item) => rows(revisions).some((other) => other.undoes === item.id && !isUndone(revisions, other));
