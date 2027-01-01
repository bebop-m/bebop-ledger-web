/* 两份账各自改过，合成一份（H2）。base 是上次共同的那一份，mine 是这台设备的，theirs 是云端或旧版的。
   一条记录只有一边改过，就用改过的；两边改得一样，算一次；改的是不同的项，合在一起。
   同一条的金额、日期或股数两边都动过、一边删了一边改了，不看设备时间，交给用户选。
   没有共同的一份时，只把两边一模一样的当成共同的，再看修订历史和删除标记：说得清谁是接着谁改的就用后来的，说不清的交给用户选。
   余额不能挑一边的用：先认出校准时填的底数，再把合起来的每一笔算进去。 */
import { state } from '../state.js';
import { formatLocalDate, roundMoney, safeNumber, sanitizeDividendLedgerEntry } from '../utils.js';
import { alikeNotice, isGone } from '../selectors/arrivals.js';
import { measure, withLedger } from '../selectors/read-model.js';
import { RECORD_FAMILIES } from '../storage/ledger-inspect.js';
import { newProblems, problemsOf } from '../storage/ledger-check.js';
import { checksum, isRecord, withWriter } from '../storage/snapshot.js';
import { writeMarks } from './account.js';
import { CLEAN, EPSILON, IMPACT, allLegs, bornAt, byDate, cashBase, checkClosed, dayOf, groundId, groundedAt, legsOf, PARTS, payoutKey, rebases, rows, surelyOn, trackedNow, turnsOf } from './basis.js';
import { keepSight } from './decisions.js';
import { sharesBefore } from './entitlements.js';
import { keepToday, todayRows } from './plan.js';
import { joinDeals } from './same-deal.js';
import { symbolOf } from './security.js';

export const FAMILIES = ['holdings', 'trades', 'cashFlows', 'ipoRounds', 'options', 'dividendLedger', 'yearlyManual', 'investModels', 'decisions'];
const DAYS = { dailySnapshots: 'date', yearlyArchives: 'year', yearlyHoldings: 'year' };
const VIEW = ['activePage', 'dividendCalendarBucket', 'activeDividendMonth', 'activeAnnualYear', 'sortField', 'sortDirection', 'legendExpanded', 'showAmounts'];
const CACHE = ['quotes', 'rates', 'lastUpdatedAt', 'nextId', 'ledgerInfo', 'type', 'version', 'exportedAt'];
const LOOSE = new Set(['updatedAt', 'createdAt', 'cashTrackedCny', 'localId', 'noticedAt', 'createdOn', 'writtenOn']);
const ALONE = new Set(['note', 'bucket', 'name', 'use']);
const MARKS = { options: 'optionIds', trades: 'tradeIds', cashFlows: 'cashFlowIds', ipoRounds: 'ipoRoundIds', investModels: 'modelIds', decisions: 'decisionIds' };
/* 不动钱的两种（J4）。两台写得一样的只留一条，不用问；理由跟着的那笔换了编号就跟过去 */
const NOTED = ['investModels', 'decisions'];
const near = (left, right) => (left === null || right === null || left === undefined || right === undefined ? (left ?? null) === (right ?? null) : Math.abs(left - right) <= 0.004);

const steady = (value) => (Array.isArray(value) ? value.map(steady) : isRecord(value) ? Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, steady(value[key])])) : value);
const text = (value) => JSON.stringify(steady(value)) ?? '';
const keyIn = { holdings: (item) => symbolOf(item?.symbol), dividendLedger: payoutKey, yearlyManual: (item) => String(item?.year ?? '') };
/* 一条记录在哪份账里都一样的名字。没有编号的用内容当名字，一模一样的几条各算各的 */
export function indexed(snapshot, family) {
  const found = new Map();
  rows(snapshot?.[family]).forEach((item) => {
    const own = (keyIn[family] || ((one) => String(one?.id ?? '').trim()))(item) || `#${checksum(text(item))}`;
    let name = own; for (let count = 2; found.has(name); count += 1) name = `${own}~${count}`;
    found.set(name, item);
  });
  return found;
}

/* ── 逐项比较 ──
   旧版每次保存都会补上默认值，写法不同不算改动，所以认得的字段先读成同一种写法再比 */
const reader = (family) => { const known = new Map(); return (item) => { if (!isRecord(item)) return null; if (!known.has(item)) known.set(item, RECORD_FAMILIES[family][1](item, 0) || {}); return known.get(item); }; };
const READ = Object.fromEntries(FAMILIES.map((family) => [family, reader(family)]));
const blank = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
function valueOf(family, item, field) {
  if (!item) return '';
  if (family === 'ipoRounds' && field === 'sells') return text(rows(item.sells).map(({ cashTrackedCny, ...sell }) => sell).sort((left, right) => String(left.id).localeCompare(String(right.id))));
  if (family === 'options' && field === 'events') return text(rows(item.events).map(({ cashTrackedCny, ...event }) => event).sort((left, right) => String(left.id).localeCompare(String(right.id))));
  if (family === 'options' && field === 'quotes') return text(rows(item.quotes));
  // 旧版页面和 Python 结算会把期初股数照抄一份叫 shares，只有一边有不算改过（I3）
  if (family === 'holdings' && field === 'shares' && !blank(item.quantity)) return '';
  const clean = READ[family](item);
  const value = Object.hasOwn(clean, field) && !['openingCost', 'receipt'].includes(field) ? clean[field] : item[field];
  return blank(value) ? '' : text(value);
}
const fieldsOf = (...items) => [...new Set(items.filter(Boolean).flatMap(Object.keys))].filter((field) => !LOOSE.has(field) && field !== 'effectiveQuantity');
/* 两边不同的几项 */
export const differing = (family, left, right) => fieldsOf(left, right).filter((field) => valueOf(family, left, field) !== valueOf(family, right, field));
const same = (family, left, right) => (!left || !right ? !left && !right : !differing(family, left, right).length);

/* 用户自己定下的派息：确认过、手填过、改过期的。其余是程序估的，会重算 */
export const byHand = (item) => Boolean(item) && (item.confirmed === true || item.confidence === 'manual' || item.sharesSource === 'manual' || item.payDateSource === 'manual');
/* 程序估的一条，公告那几项用最近的行情说的，股数和金额不动（H3） */
function latestNotice(item, left, right) {
  const seen = (one) => Date.parse(one.noticedAt || '') || 0;
  const linked = Object.fromEntries(['sameAs', 'apart'].map((field) => [field, [...new Set([...rows(left[field]), ...rows(right[field])])]]).filter(([, list]) => list.length));
  const from = seen(left) === seen(right) ? item : seen(left) > seen(right) ? left : right;
  const notice = seen(from) ? Object.fromEntries(['payDate', 'eventSource', 'kind', 'receiptStatus', 'gone', 'noticedAt'].filter((field) => from[field] !== undefined).map((field) => [field, from[field]])) : {};
  const next = { ...item, ...linked, ...notice };
  return text(next) === text(item) ? item : next;
}
const later = (left, right) => (String(left?.updatedAt || '') > String(right?.updatedAt || '') ? left : right);

/* 一项归哪一组。同一组里的数要一起看，两边都动过就不能各取一半 */
const groupOf = (family, field) => (family === 'yearlyManual' ? field : family === 'holdings' ? (['quantity', 'shares', 'openingCost'].includes(field) ? 'opening' : field) : ALONE.has(field) && !(family === 'ipoRounds' && field === 'name') ? field : ['sells', 'events', 'quotes'].includes(field) ? field : 'money');
function mergeRecord(family, base, mine, theirs, apart, chosen) {
  const moved = (item) => new Set(differing(family, base, item).map((field) => groupOf(family, field)));
  const [own, other] = [moved(mine), moved(theirs)];
  const result = { ...theirs, ...(later(mine, theirs)?.updatedAt ? { updatedAt: later(mine, theirs).updatedAt } : {}) };
  for (const field of fieldsOf(base, mine, theirs)) {
    const group = groupOf(family, field);
    if (!own.has(group)) continue;
    if (group === 'sells' || (group === 'events' && other.has(group))) { const parts = mergeParts(base, mine, theirs, group, apart); if (!parts) return null; result[group] = parts; continue; }
    // 估值按日期各取各的，同一天两边都填过的用后改的那份
    if (group === 'quotes' && other.has(group)) { result.quotes = mergeQuotes(base, mine, theirs); continue; }
    if (other.has(group) && fieldsOf(mine, theirs).some((name) => groupOf(family, name) === group && valueOf(family, mine, name) !== valueOf(family, theirs, name))) return null;
    if (Object.hasOwn(mine, field)) result[field] = mine[field]; else delete result[field];
  }
  // 两边合起来了结的比开仓的多，说明有一边不对，由用户选
  if (family === 'options' && !chosen && strayed(result, mine, theirs)) return null;
  if (family === 'options' && rows(result.events).reduce((sum, event) => sum + (Number(event?.contracts) || 0), 0) > Number(result.contracts)) return null;
  return result;
}
/* 一边把合约改成了另一只证券或另一种币种，另一边照旧的又了结过（J3-08）：那几次是不是这张合约的、按什么汇率，都没有依据，由用户选 */
export const foreign = (left, right) => ['symbol', 'currency'].some((field) => valueOf('options', left, field) !== valueOf('options', right, field));
function strayed(result, mine, theirs) {
  if (!foreign(mine, theirs)) return false;
  const from = foreign(result, mine) ? theirs : mine; const known = new Set(rows(from.events).map((event) => String(event.id)));
  return rows(result.events).some((event) => !known.has(String(event.id)));
}
function mergeQuotes(base, mine, theirs) {
  const byDay = (item) => new Map(rows(item?.quotes).map((one) => [String(one?.date), one]));
  const [old, own, other] = [base, mine, theirs].map(byDay);
  const late = later(mine, theirs) === mine ? own : other;
  return [...new Set([...own.keys(), ...other.keys()])].map((day) => {
    const [was, left, right] = [old, own, other].map((list) => list.get(day));
    return text(left) === text(right) || text(was) === text(left) ? right : text(was) === text(right) ? left : late.get(day);
  }).filter(Boolean).sort((left, right) => String(left.date).localeCompare(String(right.date)));
}
/* 打新的分批卖出、期权的分次了结，每次各是一笔。没有共同的那份时，只有一边有的可能是另一边删掉的，说不清 */
function mergeParts(base, mine, theirs, list, apart = new Set()) {
  const [old, own, other] = [base, mine, theirs].map((record) => new Map(rows(record?.[list]).map((one) => [String(one.id), one])));
  if (list === 'events') {
    // 两台设备各记了一模一样的一次了结，多半是同一次，不悄悄算成两次
    const fresh = (side, facing) => [...side].filter(([id]) => !old.has(id) && !facing.has(id) && !apart.has(id)).map(([, { id, trade, made, cashTrackedCny, ...rest }]) => text(rest));
    const twice = fresh(other, own);
    if (fresh(own, other).some((one) => twice.includes(one))) return null;
    // 编号一样、别的有出入的，也是同一张成交单
    const refs = new Set([...own.values()].map((one) => one.ref).filter(Boolean));
    if ([...other].some(([id, one]) => one.ref && refs.has(one.ref) && own.get(id)?.ref !== one.ref)) return null;
  }
  const plain = (sell) => { if (!sell) return ''; const { cashTrackedCny, ...rest } = sell; return text(rest); };
  const result = [];
  for (const id of new Set([...other.keys(), ...own.keys()])) {
    const [was, left, right] = [old, own, other].map((list) => list.get(id));
    if (!base && plain(left) !== plain(right)) return null;
    const pick = plain(left) === plain(right) || plain(was) === plain(left) ? right : plain(was) === plain(right) ? left : undefined;
    if (pick === undefined && !(plain(was) === plain(left) || plain(was) === plain(right) || plain(left) === plain(right))) return null;
    if (pick) result.push(pick);
  }
  return result;
}

/* ── 两份账内容一样吗 ──
   行情缓存、界面停在哪里、保存次数不算 */
const HANDLED = new Set([...FAMILIES, ...Object.keys(DAYS), ...VIEW, ...CACHE, 'revisions', 'loanFlows', 'recordTombstones', 'dividendLedgerIgnored', 'dividendLedgerTombstones', 'currentCashCny', 'currentCashAsOfDate', 'liabilityCny', 'positionOpeningDate']);
const listed = (value) => rows(value).map(text).sort();
const plainBook = (snapshot) => text([
  FAMILIES.map((family) => [...indexed(snapshot, family)].map(([key, item]) => [key, text(Object.fromEntries(Object.entries(item || {}).filter(([field, value]) => !['localId', 'effectiveQuantity'].includes(field) && !blank(value))))]).sort(([left], [right]) => left.localeCompare(right))),
  Object.keys(DAYS).map((family) => listed(snapshot[family])), listed(snapshot.revisions), listed(snapshot.loanFlows),
  Object.entries(snapshot.recordTombstones || {}).map(([name, list]) => [name, listed(list)]).filter(([, list]) => list.length).sort(), listed(snapshot.dividendLedgerIgnored), listed(snapshot.dividendLedgerTombstones),
  ['currentCashCny', 'currentCashAsOfDate', 'liabilityCny', 'positionOpeningDate'].map((field) => snapshot[field] ?? ''),
  Object.keys(snapshot).filter((field) => !HANDLED.has(field) && !blank(snapshot[field])).sort().map((field) => [field, text(snapshot[field])])
]);
const plainKept = new WeakMap();
const plainOf = (snapshot) => { if (!plainKept.has(snapshot)) plainKept.set(snapshot, plainBook(snapshot)); return plainKept.get(snapshot); };
export const sameContent = (left, right) => Boolean(left && right) && (left === right || plainOf(left) === plainOf(right));

/* 没有共同的一份：两边一模一样的当成共同的 */
function shared(mine, theirs) {
  const both = (family, sameRow) => { const other = indexed(theirs, family); return [...indexed(mine, family)].filter(([key, item]) => other.has(key) && sameRow(item, other.get(key))).map(([, item]) => item); };
  const equal = (left, right) => { const known = new Set(rows(right).map(text)); return rows(left).filter((item) => known.has(text(item))); };
  const marks = Object.fromEntries(Object.entries(mine.recordTombstones || {}).map(([name, list]) => [name, equal(list, theirs.recordTombstones?.[name])]));
  return {
    ...theirs, ...Object.fromEntries(FAMILIES.map((family) => [family, both(family, (left, right) => same(family, left, right))])), ...Object.fromEntries(Object.keys(DAYS).map((family) => [family, equal(mine[family], theirs[family])])),
    revisions: equal(mine.revisions, theirs.revisions), loanFlows: equal(mine.loanFlows, theirs.loanFlows), recordTombstones: marks, dividendLedgerIgnored: equal(mine.dividendLedgerIgnored, theirs.dividendLedgerIgnored), dividendLedgerTombstones: equal(mine.dividendLedgerTombstones, theirs.dividendLedgerTombstones)
  };
}

/* 一条记录在一份账里改过几次，各次之前和之后的样子。撤掉持仓、改上一年的年末这类连带的改动，记在别的修订里 */
const CARRIED = new Set(['holdings', 'yearlyManual']);
const pastOf = (book, family, key) => rows(book.revisions).flatMap((item) => [
  ...(item.family === family && String(item.recordId) === key ? [{ id: item.id, before: item.before ?? null, after: item.after ?? null }] : []),
  ...(CARRIED.has(family) ? rows(item.others).filter((one) => one.family === family && String(one.id) === key).map((one) => ({ id: item.id, before: one.before ?? null, after: one.after ?? null })) : [])
]);
/* 删除标记里有没有这一条 */
function markedIn(book, family, key) {
  if (family === 'dividendLedger') return [...rows(book.dividendLedgerIgnored), ...rows(book.dividendLedgerTombstones)].some((item) => payoutKeyOf(isRecord(item) ? item.sourceId : item) === key);
  return Boolean(MARKS[family]) && rows(book.recordTombstones?.[MARKS[family]]).some((item) => String(item).trim() === key);
}
/* 合并时跟着没选的那一笔去掉的修订。旧副本再带着它们回来，不算新的改动 */
const discarded = (book) => rows(book.recordTombstones?.optionRevisionIds);
/* 一次了结在另一台上见过、现在没有了：被撤销、删掉，或者合并时没选它。旧副本里的不能再带回来（J1c-02）。
   先从旧副本里拿掉，带出的买卖和修订一起；旧副本在那以后又改过的，说不清听谁的，由用户选。
   revived 是又改过、另一边还留着同一单号的，交给后面按同一张成交单去问。carried 是选了留下的那次带出的买卖，跟着它，不再单问。
   上次共同的那份里就有、一边删了一边改过的，也只问这一次，同一张合约上别的成交不跟着选（J3-06）。
   settled 是定了留下的，合并时当成后来新记的一次；away 是没选的那边的修订，记进标记，旧副本不会再带回来 */
function withoutGone(base, books, ask) {
  const revived = new Set(); const carried = new Map(); const settled = new Map(); const away = new Set();
  const clean = (side, facing) => {
    const [book, other] = [books[side], books[facing]];
    const [known, own] = [other, book].map((one) => new Set(rows(one.revisions).map(({ id }) => id)));
    const seen = new Set(discarded(other)); const marks = new Set(rows(other.recordTombstones?.optionEventIds));
    const there = indexed(other, 'options'); const before = base ? indexed(base, 'options') : new Map();
    const refs = new Set([...there].flatMap(([key, item]) => spotsOf(key, item)).map(({ ref }) => ref));
    const gone = new Map();
    for (const [key, item] of indexed(book, 'options')) for (const event of rows(item?.events)) {
      const id = String(event.id); const has = (one) => rows(one?.events).some((next) => String(next.id) === id);
      if (!there.has(key) || has(there.get(key))) continue;
      const inBase = has(before.get(key));
      // 展期带出、另一边已经没有的新合约，和那次买回是一件事：后来改过它，也算改过这次展期（J3）
      const after = [...indexed(book, 'options')].filter(([name, one]) => one?.rolledFrom?.leg === id && !there.has(name)).map(([name]) => name);
      const about = (one) => rows(one.revisions).filter((next) => (next.family === 'options' && (next.leg === id || after.includes(next.recordId))) || (event.made && next.family === 'trades' && next.recordId === event.trade));
      const removal = about(other).filter((next) => next.leg === id && !own.has(next.id));
      const keep = () => { settled.set(id, { key, trade: event.made ? event.trade : '' }); if (event.made && event.trade) carried.set(`trades|${event.trade}`, side); };
      if (inBase) {
        const late = about(book).some((next) => !known.has(next.id) && !seen.has(next.id));
        // 这边没有再改过，删掉就是删掉；改动别处已经选掉了的，也一样
        if (!late) { if (about(book).some((next) => seen.has(next.id))) gone.set(id, event); continue; }
        // 删的那次已经选掉了，不用再问
        const past = new Set(discarded(book)); const decided = removal.length > 0 && removal.every((next) => past.has(next.id));
        if (!decided && event.ref && refs.has(event.ref)) { revived.add(id); settled.set(id, { key, trade: event.made ? event.trade : '' }); continue; }
        const chosen = decided ? side : ask(`leg|${key}|${id}`, { kind: 'removed', family: 'options', id: key, [side]: item, [facing]: null, base: null, legs: { [side]: id, [facing]: '' }, at: [stampLeg(books.mine, id), stampLeg(books.theirs, id)] });
        after.forEach((name) => carried.set(`options|${name}`, chosen));
        if (chosen === side) { keep(); removal.forEach((next) => away.add(next.id)); } else { gone.set(id, event); about(book).filter((next) => !known.has(next.id)).forEach((next) => away.add(next.id)); }
        continue;
      }
      // 上次共同的那份里就已经撤销了，现在又有：是后来特意恢复的，照平常合
      if (base && (rows(base.recordTombstones?.optionEventIds).includes(id) || about(base).some((next) => next.leg === id))) continue;
      if (!marks.has(id) && !about(other).some((next) => next.leg === id && !own.has(next.id))) continue;
      if (about(book).some((next) => !known.has(next.id) && !seen.has(next.id) && !(marks.has(id) && next.action === 'add'))) {
        if (event.ref && refs.has(event.ref)) { revived.add(id); continue; }
        const detail = { kind: 'removed', family: 'options', id: key, [side]: item, [facing]: null, base: null, legs: { [side]: id, [facing]: '' }, at: [stampLeg(books.mine, id), stampLeg(books.theirs, id)] };
        const chosen = ask(`leg|${key}|${id}`, detail);
        after.forEach((name) => carried.set(`options|${name}`, chosen));
        if (chosen === side) { if (event.made && event.trade) carried.set(`trades|${event.trade}`, side); if (!base) { keep(); removal.forEach((next) => away.add(next.id)); } continue; }
      }
      gone.set(id, event);
    }
    if (!gone.size) return book;
    const options = rows(book.options).map((item) => (rows(item?.events).some((event) => gone.has(String(event.id))) ? { ...item, events: item.events.filter((event) => !gone.has(String(event.id))) } : item));
    const used = new Set(options.flatMap((item) => rows(item?.events).map((event) => event.trade)).filter(Boolean));
    const brought = new Set([...gone.values()].filter((event) => event.made).map((event) => event.trade));
    const kept = new Set([...rows(other.trades).map((item) => item.id), ...rows(base?.trades).map((item) => item.id).filter((id) => !brought.has(id))]);
    const trades = new Set([...gone.values()].filter((event) => event.made && event.trade && !used.has(event.trade) && !kept.has(event.trade)).map((event) => event.trade));
    return {
      ...book, options, trades: rows(book.trades).filter((item) => !trades.has(item.id)),
      revisions: rows(book.revisions).filter((item) => known.has(item.id) || !((item.family === 'options' && gone.has(item.leg)) || (item.family === 'trades' && trades.has(item.recordId))))
    };
  };
  const done = { mine: clean('mine', 'theirs'), theirs: clean('theirs', 'mine') };
  if (away.size) for (const side of ['mine', 'theirs']) if (rows(done[side].revisions).some((item) => away.has(item.id))) done[side] = { ...done[side], revisions: done[side].revisions.filter((item) => !away.has(item.id)) };
  return { ...done, revived, carried, settled, away };
}
const stampLeg = (book, id) => rows(book.revisions).findLast((item) => item.leg === id)?.at || '';
/* 上次共同的那份说不清时，照历史认：哪一边是接着另一边改来的。
   给 mine、theirs；两边各自改过、分不出先后的给 ask；没有删过也没有历史可看的给空 */
function lineage(books, family, key, left, right) {
  const items = { mine: left, theirs: right };
  const gone = !left ? 'mine' : !right ? 'theirs' : '';
  const here = gone === 'mine' ? 'theirs' : 'mine';
  if (family === 'holdings' && gone) return heldOn(books, key, items[here], here, gone);
  const past = { mine: pastOf(books.mine, family, key), theirs: pastOf(books.theirs, family, key) };
  // 同一次修订，另一边可能记在换过的编号下，所以只认修订自己的编号（J3-04）
  const more = (side, other) => { const known = new Set([...rows(books[other].revisions).map(({ id }) => id), ...discarded(books[other])]); return past[side].filter(({ id }) => !known.has(id)); };
  const extra = { mine: more('mine', 'theirs'), theirs: more('theirs', 'mine') };
  const removed = gone && past[gone].length > 0 && !past[gone].at(-1).after;
  // 股息的标记可以和确认到账的那条并存，那是这一边自己定下的
  const marked = gone && markedIn(books[gone], family, key) && !(family === 'dividendLedger' && markedIn(books[here], family, key));
  if (gone && !removed && !marked) return '';
  // 估算的派息隔天就会重算，数不同不算改过
  const was = (item, before) => same(family, item, before) || (family === 'dividendLedger' && !byHand(item) && !byHand(before));
  for (const [side, other] of [['mine', 'theirs'], ['theirs', 'mine']]) if (extra[side].length && !extra[other].length && was(items[other], extra[side][0].before)) return side;
  if (!gone) return '';
  if (removed) return extra.mine.length || extra.theirs.length ? 'ask' : gone;
  // 只有标记、没有留下那次删除的历史：这边记下以后没再动过，就是删除以前的旧样子
  return extra[here].some(({ before }) => before) || (family === 'dividendLedger' && byHand(items[here])) ? 'ask' : gone;
}
/* 记账起点随更早的买卖往前挪，记在那笔买卖的修订里。没有共同的那份时照历史认，说不清给 undefined */
function openingOf({ mine, theirs }) {
  const [left, right] = [mine, theirs].map((book) => book.positionOpeningDate ?? '');
  if (left === right) return theirs.positionOpeningDate;
  const past = (book) => rows(book.revisions).flatMap((item) => rows(item.others).filter((one) => one.family === 'account' && one.id === 'positionOpeningDate').map((one) => ({ id: item.id, before: one.before ?? '' })));
  const more = (book, facing) => { const known = new Set(rows(facing.revisions).map(({ id }) => id)); return past(book).filter(({ id }) => !known.has(id)); };
  const [own, other] = [more(mine, theirs), more(theirs, mine)];
  return own.length && !other.length && own[0].before === right ? left : other.length && !own.length && other[0].before === left ? right : undefined;
}
/* 持仓只有一边有，另一边撤掉过。删了又买回来的，记录比删除晚，沿用旧版的规则；整份都是旧账的，不算买回来 */
function heldOn(books, symbol, item, here, gone) {
  const marks = books[gone].recordTombstones || {};
  const deleted = rows(marks.holdingDeletes).find((one) => symbolOf(one?.symbol) === symbol);
  if (!deleted && !rows(marks.holdingSymbols).some((one) => symbolOf(one) === symbol)) return '';
  const known = new Set(rows(books[gone].revisions).map(({ id }) => id));
  const older = rows(books[here].revisions).length > 0 && books[here].revisions.every(({ id }) => known.has(id));
  return !older && String(item.updatedAt || item.createdAt || '') > String(deleted?.deletedAt || '') ? here : gone;
}

/* 三方取一：只有一边变了用那一边，两边都变了给 undefined */
const pickOf = (base, mine, theirs, code = text) => (code(mine) === code(theirs) || code(base) === code(mine) ? theirs : code(base) === code(theirs) ? mine : undefined);
/* 一组标记或日志：共同的那份里有的，两边都还留着才留；后来加的都留 */
function mergeList(base, mine, theirs, nameOf) {
  const [old, own, other] = [base, mine, theirs].map((list) => new Map(rows(list).map((item) => [nameOf(item), item])));
  return [...new Set([...other.keys(), ...own.keys()])].filter((name) => (old.has(name) ? own.has(name) && other.has(name) : true)).map((name) => other.get(name) ?? own.get(name));
}

/* 现金的底子：填的是哪天的余额、除去每一笔之后剩多少、每一笔占了多少 */
const groundOf = (snapshot, env) => withLedger(snapshot, env, () => {
  checkClosed(rows(snapshot.revisions));
  const turn = rows(snapshot.revisions).findLast(rebases);
  return { asOf: state.currentCashCny === null ? '' : state.currentCashAsOfDate, base: cashBase(), closed: Boolean(state.cashDayClosed), cashCny: state.currentCashCny, turn, id: surelyOn(rows(snapshot.revisions)), at: turn?.at || '', since: groundedAt(rows(snapshot.revisions)), legs: new Map(allLegs().map((leg) => [leg.name, trackedNow(leg.kind, leg.item)])), worth: new Map(allLegs().map((leg) => [leg.name, IMPACT[leg.kind](leg.item)])), days: new Map(allLegs().map((leg) => [leg.name, dayOf(leg.kind, leg.item)])) };
});
const sameGround = (left, right) => left.asOf === right.asOf && left.closed === right.closed && near(left.base, right.base);
/* 数一样，也可能是又校准过、正好回到原来的数（J3-10）。说得清是哪一次校准的，按哪一次认 */
const otherTurn = (left, right) => left.id !== undefined && right.id !== undefined && left.id !== right.id;

const recordKey = (item) => (item.family === 'account' ? `account|${item.recordId}` : `${item.family}|${item.recordId}`);
/* 成交单号（J1c-01）：一张成交单只收付一次，不管挂在哪一次开仓、算哪一种了结，和单机录入同一条规则。
   这里找出两边各自记了、合起来却出现两次的。只有一边就已经重复的是旧账本来的样子，不动它 */
const spotsOf = (key, item) => [{ key, leg: '', ref: item?.ref }, ...rows(item?.events).map((event) => ({ key, leg: String(event.id), ref: event.ref }))].filter(({ ref }) => ref);
function sharedRefs(options, index) {
  const nameOf = ({ key, leg, ref }) => text([ref, key, leg]);
  const [own, other] = ['mine', 'theirs'].map((side) => new Set([...index[side].options].flatMap(([key, item]) => spotsOf(key, item)).map(nameOf)));
  const byRef = new Map();
  [...options].flatMap(([key, item]) => spotsOf(key, item)).forEach((spot) => byRef.set(spot.ref, [...(byRef.get(spot.ref) || []), spot]));
  const only = (list, here, there) => list.filter((spot) => here.has(nameOf(spot)) && !there.has(nameOf(spot)));
  return [...byRef.values()].map((list) => ({ mine: only(list, own, other), theirs: only(list, other, own) })).filter(({ mine, theirs }) => mine.length && theirs.length);
}

/* 期权的开仓和每次了结各看各的时间，不能拿整张合约最后一次改动的 */
const stampOf = (revisions, name) => { const [, id, leg] = name.split('|'); return rows(revisions).findLast((item) => item.family === 'options' && item.recordId === id && !item.quote && (item.leg || 'open') === leg)?.at || ''; };
const stampIn = (revisions, key) => rows(revisions).findLast((item) => recordKey(item) === key)?.at || '';

/* 第一次接上云端时，两边各有一笔很像、编号却不同的：多半是云端补录时费用或日期填得更准，不悄悄算成两笔（K1-1） */
const ALIKE_DAYS = 5;
const closeDays = (left, right) => Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) <= ALIKE_DAYS * 86400000;
function alike(family, left, right) {
  const [one, two] = [left, right].map((item) => READ[family](item));
  if (family === 'trades') return symbolOf(one.symbol) === symbolOf(two.symbol) && one.side === two.side && one.currency === two.currency && near(one.shares, two.shares) && closeDays(one.date, two.date) && Math.abs(one.price - two.price) <= Math.abs(two.price) * 0.01;
  if (family === 'cashFlows') return one.type === two.type && near(one.amountCny, two.amountCny) && closeDays(one.date, two.date);
  return family === 'ipoRounds' && one.name === two.name && near(one.shares, two.shares) && closeDays(one.buyDate, two.buyDate);
}

/* 合并。choices 是用户对每一处的选择：mine、theirs，两边各记一笔的可以选 both，成交单号相同的（single）不行。
   给出 snapshot，或者还要用户选的 conflicts；两边怎么合都对不上时给 stuck */
export function mergeBooks(given, first, second, { market = null, today: day = new Date(), choices = {}, from = 'cloud' } = {}) {
  const env = { market, today: day };
  const today = formatLocalDate(day);
  const conflicts = [];
  const ask = (key, detail) => { const chosen = choices[key]; if (chosen && !(detail.single && chosen === 'both')) return chosen; if (!conflicts.some((item) => item.key === key)) conflicts.push({ key, ...detail }); return 'mine'; };
  // 同一次展期、同一张成交单，两边先用同一个编号（J3-04）
  const deals = joinDeals(given, first, second, { ask, differing, groupOf, foreign });
  const [left, right] = [deals.mine, deals.theirs];
  const { mine, theirs, revived, carried, settled, away } = withoutGone(given, { mine: left, theirs: right }, ask);
  const base = given || shared(mine, theirs);
  const books = { base, mine, theirs };
  const view = Object.fromEntries(VIEW.filter((field) => Object.hasOwn(mine, field)).map((field) => [field, mine[field]]));
  // 写入版本取两边高的那个：哪一边用过新的记法，合起来就不能再让旧程序写（J1c-03）
  const need = Math.max(mine.ledgerInfo?.minWriterVersion || 0, theirs.ledgerInfo?.minWriterVersion || 0);
  const info = { ...mine.ledgerInfo, ...(from === 'cloud' ? { id: theirs.ledgerInfo.id } : {}), ...(need ? { minWriterVersion: need } : {}) };
  // 这台设备没有新的改动，原样跟上云端，不重算，免得两台设备来回改今天的快照
  if (given && from === 'cloud' && sameContent(base, mine)) return { snapshot: withWriter({ ...theirs, ...view, ledgerInfo: info }) };
  const sides = new Map(); // 选定了整条用哪一边的
  const lone = []; // 只留一笔时，去掉的是这台设备上的
  const tied = new Set(); // 其中跟着合约去掉的买卖
  const lostLegs = new Map(); // 同一张成交单只留一次时，去掉的那次了结原来在哪一边
  const stands = new Map(); // 留下的那一笔顶替了哪一笔，算余额时要看被顶替的那笔算过没有
  // 合起来卖超了的，牵涉的每一笔都跟着选的那一边
  const forced = new Map(Object.entries(choices).filter(([key]) => key.startsWith('oversold|')).flatMap(([key, side]) => JSON.parse(key.slice(key.indexOf('|', 9) + 1)).map((name) => [name, side])));
  carried.forEach((side, name) => { if (!forced.has(name)) forced.set(name, side); });

  /* 一条一条合 */
  const index = Object.fromEntries(Object.entries(books).map(([side, book]) => [side, Object.fromEntries(FAMILIES.map((family) => [family, indexed(book, family)]))]));
  const merged = {}; const doubled = new Set(); const estimates = new Set();
  /* 没选的那份当成共同的旧样子，合出来自然是选了的那份 */
  deals.agreed.forEach((item, key) => index.base.options.set(key, item));
  deals.trades.forEach((item, key) => index.base.trades.set(key, item));
  deals.stands.forEach((dropped, kept) => stands.set(kept, dropped));
  // 一边删了、一边改过，定了留下的那次：两边都不再拿原来的样子比（J3-06）
  settled.forEach(({ key, trade }, id) => {
    const was = index.base.options.get(key);
    if (was) index.base.options.set(key, { ...was, events: rows(was.events).filter((event) => String(event.id) !== id) });
    if (trade) index.base.trades.delete(trade);
  });
  // 上传后没收到答复的，共同的那份里还没有这张合约。开仓一样、只是了结不同，就是各记了几次；撤销掉的前面已经拿走了
  if (given) index.mine.options.forEach((item, key) => {
    const facing = index.theirs.options.get(key);
    if (facing && !index.base.options.has(key) && differing('options', item, facing).every((field) => ['events', 'quotes'].includes(field))) index.base.options.set(key, { ...item, events: [], quotes: [] });
  });
  /* 没有共同的那份，也能照历史认：只有一边有的每一次，都查得到是那一边后来记的，就逐笔合，不整张二选一（J3-05） */
  else index.mine.options.forEach((item, key) => {
    const facing = index.theirs.options.get(key);
    if (!facing || index.base.options.has(key) || !differing('options', item, facing).every((field) => ['events', 'quotes'].includes(field))) return;
    const own = (book, other, event) => settled.has(String(event.id)) || !rows(other.revisions).some((one) => one.leg === event.id) && rows(book.revisions).some((one) => one.family === 'options' && one.recordId === key && one.leg === event.id && one.action === 'add');
    const alone = (one, two) => rows(one.events).filter((event) => !rows(two.events).some(({ id }) => id === event.id));
    if (!alone(item, facing).every((event) => own(mine, theirs, event)) || !alone(facing, item).every((event) => own(theirs, mine, event))) return;
    const both = rows(item.events).filter((event) => rows(facing.events).some((one) => one.id === event.id && text({ ...one, cashTrackedCny: 0 }) === text({ ...event, cashTrackedCny: 0 })));
    index.base.options.set(key, { ...item, events: both, quotes: [] });
  });
  deals.closes.forEach(({ id, event }) => {
    const swap = (item) => ({ ...item, events: [...rows(item.events).filter((one) => one.id !== event.id), event] });
    const [was, one, two] = ['base', 'mine', 'theirs'].map((side) => index[side].options.get(id));
    // 没有共同的那份时，除了这次买回都一样才认得出
    if (was) index.base.options.set(id, swap(was)); else if (same('options', swap(one), swap(two))) index.base.options.set(id, swap(two));
  });
  const eventAt = (side, { key, leg }) => rows(index[side].options.get(key)?.events).find((event) => String(event.id) === leg);
  /* 展期（J3）：新合约接着的是哪一次买回。单号都有就看单号；缺了一边的，日期、张数、价格都一样才算同一次 */
  const closeOf = (item) => item?.rolledFrom && ['mine', 'theirs'].map((side) => eventAt(side, { key: item.rolledFrom.option, leg: item.rolledFrom.leg })).find(Boolean);
  const likeClose = (left, right) => ['date', 'contracts', 'price'].every((field) => left[field] === right[field]);
  const sameClose = (left, right) => Boolean(left && right) && (left.ref && right.ref ? left.ref === right.ref : likeClose(left, right));
  // 两张新合约各有各的单号，是两张真的成交单
  const apartRefs = (left, right) => Boolean(left?.ref && right?.ref) && left.ref !== right.ref;
  const PAPER = new Set(['id', 'ref', 'note', 'events', 'quotes', 'rolledFrom', 'multiplierFrom']);
  const sameTerms = (left, right) => differing('options', left, right).every((field) => PAPER.has(field));
  const sameDeal = (left, right) => sameTerms({ ...left, fee: 0 }, { ...right, fee: 0 }); // 只差手续费也算
  /* 一张合约在这一边展期出去的新合约，另一边没有那次买回 */
  const nextOf = (side, key, other) => { const known = new Set(rows(other?.events).map((event) => String(event.id))); return [...index[side].options.values()].filter((item) => item.rolledFrom?.option === key && !known.has(item.rolledFrom.leg)); };
  /* 两边各展期了一次，只是有一边漏了单号或费用：不悄悄算成两次，问一次 */
  const rolledTwice = (key, left, right) => nextOf('mine', key, right).some((own) => nextOf('theirs', key, left).some((other) => { const [one, two] = [closeOf(own), closeOf(other)]; return Boolean(one && two) && !(deals.apart.has(one.id) && deals.apart.has(two.id)) && !apartRefs(one, two) && !apartRefs(own, other) && (Boolean(own.ref && other.ref) || (sameClose(one, two) && sameDeal(own, other))); }));
  const nextIn = (key, left, right) => { const [own, other] = [nextOf('mine', key, right)[0], nextOf('theirs', key, left)[0]]; return own || other ? { next: { mine: own || null, theirs: other || null } } : {}; };
  for (const family of FAMILIES) {
    const [old, own, other] = ['base', 'mine', 'theirs'].map((side) => index[side][family]);
    merged[family] = new Map();
    for (const key of new Set([...other.keys(), ...own.keys()])) {
      const [was, left, right] = [old, own, other].map((list) => list.get(key) ?? null); // null 是没有，undefined 是还没定
      const name = `${family}|${key}`;
      let item;
      // 共同的那份里没有这一条、另一边却删过它，或者两边都和共同的那份不同：先看历史
      const side = !forced.has(name) && !same(family, left, right) && ((!was && (!left || !right)) || (!same(family, was, left) && !same(family, was, right))) ? lineage(books, family, key, left, right) : '';
      if (side && side !== 'ask') {
        item = side === 'mine' ? left : right; sides.set(name, side);
        const older = side === 'mine' ? right : left; if (older) old.set(key, older); else old.delete(key);
      }
      else if (side) item = undefined;
      else if (forced.has(name)) { item = forced.get(name) === 'mine' ? left : right; sides.set(name, forced.get(name)); }
      else if (same(family, left, right)) { item = right; if (!same(family, was, left)) doubled.add(name); }
      else if (same(family, was, left)) item = right;
      else if (same(family, was, right)) item = left;
      else if (family === 'holdings' && (!left || !right)) { item = left || right; sides.set(name, left ? 'mine' : 'theirs'); }
      else if (family === 'dividendLedger' && !byHand(was) && !(byHand(left) && byHand(right))) {
        // 一边是用户定下的，另一边只是程序重估了一次。两边都是估的，后面按合起来的持股重算
        if (!byHand(left) && !byHand(right)) { item = left && right ? right : null; if (item) estimates.add(key); }
        else if ((byHand(left) && right) || (byHand(right) && left)) { item = byHand(left) ? left : right; sides.set(name, byHand(left) ? 'mine' : 'theirs'); }
      }
      // 展期来的新合约，别处合并时补上了单号，这边还空着
      if (item === undefined && !side && !was && family === 'options' && left && right && (left.rolledFrom || right.rolledFrom) && !apartRefs(left, right) && differing(family, left, right).every((field) => field === 'ref' || field === 'rolledFrom')) item = { ...right, ref: right.ref || left.ref || '', rolledFrom: right.rolledFrom || left.rolledFrom };
      if (item === undefined && !side && left && right && !(family === 'options' && rolledTwice(key, left, right))) item = mergeRecord(family, was, left, right, deals.apart, deals.chosen.has(key)) || undefined;
      if (item === undefined) { const chosen = ask(name, { kind: left && right ? 'record' : 'removed', family, id: key, mine: left, theirs: right, base: was, ...(family === 'options' ? nextIn(key, left, right) : {}), at: [left?.updatedAt || stampIn(mine.revisions, name), right?.updatedAt || stampIn(theirs.revisions, name)] }); sides.set(name, chosen); item = chosen === 'mine' ? left : right; }
      if (item && family === 'dividendLedger' && left && right && !byHand(item) && !byHand(left) && !byHand(right)) item = latestNotice(item, left, right);
      if (item) merged[family].set(key, item);
    }
  }
  /* 同一次派息，两边各存了改口以前和以后的一条，没见过对方那条的。都确认过的由用户选一条；其余互相记下是同一次，只收一次（H3-01） */
  const payouts = [...merged.dividendLedger].filter(([, item]) => !isGone(item) && READ.dividendLedger(item)?.amountPerShare).map(([key, item]) => [key, item, symbolOf(item.symbol)]);
  const onOneSide = (left, right) => ['mine', 'theirs'].some((side) => index[side].dividendLedger.has(left) && index[side].dividendLedger.has(right));
  const paidOnOneSide = (left, right) => ['mine', 'theirs'].some((side) => [left, right].every((key) => index[side].dividendLedger.get(key)?.confirmed === true));
  const link = (key, name) => { const item = merged.dividendLedger.get(key); if (!rows(item.sameAs).includes(name)) merged.dividendLedger.set(key, { ...item, sameAs: [...rows(item.sameAs), name] }); };
  payouts.forEach(([key, item, symbol], at) => payouts.slice(at + 1).forEach(([name, other, owner]) => {
    if (symbol !== owner || rows(item.apart).includes(name) || rows(other.apart).includes(key)) return;
    if (!merged.dividendLedger.has(key) || !merged.dividendLedger.has(name)) return;
    const linked = rows(item.sameAs).includes(name) || rows(other.sameAs).includes(key);
    if (!linked && (onOneSide(key, name) || !alikeNotice(READ.dividendLedger(item), READ.dividendLedger(other)))) return;
    if (item.confirmed === true && other.confirmed === true) {
      if (paidOnOneSide(key, name)) return;
      const own = index.mine.dividendLedger.get(key)?.confirmed === true ? key : name; const their = own === key ? name : key;
      const side = ask(`payout|${[key, name].sort().join('|')}`, { kind: 'record', family: 'dividendLedger', id: their, mine: merged.dividendLedger.get(own), theirs: merged.dividendLedger.get(their), base: null, at: [own, their].map((one) => merged.dividendLedger.get(one).updatedAt || '') });
      const [stay, leave] = side === 'mine' ? [own, their] : [their, own];
      link(stay, leave); merged.dividendLedger.delete(leave); lone.push(`dividendLedger|${leave}`);
    } else if (!linked) {
      const seen = (one) => Date.parse(one.noticedAt || '') || 0;
      const first = item.confirmed === true || byHand(item) && !byHand(other) ? key : other.confirmed === true || byHand(other) && !byHand(item) ? name : seen(item) < seen(other) ? key : name;
      // 记在待收的那条上；都待收时记在行情更新的那条上
      link(first === key ? name : key, first);
    }
  }));
  /* 一边删掉的是改口以前的那条，另一边存着改口以后的：是同一次，不再列出来 */
  for (const [side, facing] of [['mine', 'theirs'], ['theirs', 'mine']]) rows(books[side].dividendLedgerTombstones).filter((mark) => mark?.manual !== true).forEach((mark) => {
    const name = payoutKeyOf(mark?.sourceId); const [symbol, exDate, amountPerShare, currency] = name.split('|');
    if (!(Number(amountPerShare) > 0)) return;
    const gone = { sourceId: name, symbol, exDate, amountPerShare: Number(amountPerShare), currency, payDate: mark.incomeDate || '', kind: mark.kind, sameAs: mark.sameAs };
    merged.dividendLedger.forEach((item, key) => {
      if (key === name || byHand(item) || isGone(item) || symbolOf(item.symbol) !== symbol || index[side].dividendLedger.has(key) || !index[facing].dividendLedger.has(key) || rows(item.sameAs).includes(name) || rows(item.apart).includes(name)) return;
      if (alikeNotice(gone, READ.dividendLedger(item))) link(key, name);
    });
  });
  /* 接货带出的买入跟着合约走：没用上的那一边，它带出的那笔也不留，免得股票多出一份 */
  function followContracts() {
    const kept = new Set([...merged.options.values()].flatMap((item) => rows(item?.events).map((event) => event.trade)).filter(Boolean));
    for (const [side, facing] of [['mine', 'theirs'], ['theirs', 'mine']]) for (const item of index[side].options.values()) rows(item.events).filter((event) => event.made && event.trade && !kept.has(event.trade)).forEach(({ trade }) => {
      if (!merged.trades.has(trade) || index[facing].trades.has(trade) || index.base.trades.has(trade)) return;
      merged.trades.delete(trade); lone.push(`trades|${trade}`); tied.add(trade);
    });
    // 合约还关联着、另一边却删掉了的买卖：两件事要一起选
    for (const [key, item] of [...merged.options]) for (const { trade } of rows(item.events)) {
      if (!trade || merged.trades.has(trade)) continue;
      const [left, right] = ['mine', 'theirs'].map((side) => index[side].trades.get(trade) || null);
      if (!left && !right) continue;
      const side = ask(`trades|${trade}`, { kind: 'removed', family: 'trades', id: trade, mine: left, theirs: right, base: index.base.trades.get(trade) || null, at: [left?.updatedAt || stampIn(mine.revisions, `trades|${trade}`), right?.updatedAt || stampIn(theirs.revisions, `trades|${trade}`)] });
      [['trades', trade], ['options', key]].forEach(([family, id]) => { const chosen = index[side][family].get(id); sides.set(`${family}|${id}`, side); if (chosen) merged[family].set(id, chosen); else merged[family].delete(id); });
    }
  }
  /* 同一张成交单两边各记了一次：只留一次，权利金或了结、带出的买卖、修订和现金跟着选的那一边。开仓本身都留着 */
  const legName = ({ key, leg }) => `options|${key}|${leg || 'open'}`;
  const replaced = new Map(); // 只留了一张的合约：去掉的是哪张，留下的是哪张
  /* 去掉的那张和它接着的那次买回，由留下的顶替。算余额时不再收付一次 */
  function standIn(drop, stay, from, to) {
    replaced.set(drop, stay);
    // 去掉的那张记着是展期来的，留下的那张是单独记的，把来处带过去
    if (from && !to) merged.options.set(stay, { ...merged.options.get(stay), rolledFrom: from });
    stands.set(legName({ key: stay }), legName({ key: drop }));
    if (from && to && from.leg !== to.leg && !stands.has(legName({ key: to.option, leg: to.leg }))) stands.set(legName({ key: to.option, leg: to.leg }), legName({ key: from.option, leg: from.leg }));
  }
  function dropSpot(spot, side, facing, stay) {
    const item = merged.options.get(spot.key);
    if (!item) return;
    const known = index[facing].options.get(spot.key);
    // 另一边也有这一笔、只是单号不同：是两笔真的成交，只把填重的单号退回去，不动钱
    if (spot.leg ? eventAt(facing, spot) : known) {
      const ref = (spot.leg ? eventAt(facing, spot) : known).ref ?? '';
      merged.options.set(spot.key, spot.leg ? { ...item, events: item.events.map((event) => (String(event.id) === spot.leg ? { ...event, ref } : event)) } : { ...item, ref });
      return;
    }
    if (stay) stands.set(legName(stay), legName(spot));
    if (!spot.leg) { if (stay && !stay.leg) standIn(spot.key, stay.key, item.rolledFrom, merged.options.get(stay.key)?.rolledFrom); merged.options.delete(spot.key); lone.push(`options|${spot.key}`); return; }
    const [event, kept] = [eventAt(side, spot), stay?.leg && eventAt(facing, stay)];
    merged.options.set(spot.key, { ...item, events: item.events.filter((one) => String(one.id) !== spot.leg) });
    lostLegs.set(spot.leg, side);
    if (!event?.trade || !kept?.trade || kept.trade === event.trade) return;
    stands.set(`trades|${kept.trade}`, `trades|${event.trade}`);
    // 手记以后再关联的那笔买卖，和留下的那笔说的是同一次交收，也只留一笔。股数不同的说不准，照旧留着
    const trade = merged.trades.get(event.trade);
    const linked = [...merged.options.values()].some((one) => rows(one.events).some((other) => other.trade === event.trade));
    if (event.made || !trade || linked || index[facing].trades.has(event.trade) || index.base.trades.has(event.trade) || Math.abs(Number(trade.shares) - event.contracts * item.multiplier) > EPSILON) return;
    merged.trades.delete(event.trade); lone.push(`trades|${event.trade}`); tied.add(event.trade);
  }
  const droppedIn = (book, spots) => spots.every(({ key, leg }) => !revived.has(leg) && rows(book.recordTombstones?.[leg ? 'optionEventIds' : MARKS.options]).includes(leg || key));
  /* 同一次展期两台都记了，买回那一笔已经定了留哪边，新合约就跟着，不再问一遍 */
  const legLives = (item) => rows(merged.options.get(item?.rolledFrom?.option)?.events).some((event) => String(event.id) === item.rolledFrom.leg);
  const rollSide = (left, right) => { if (!left?.rolledFrom || !right?.rolledFrom || apartRefs(closeOf(left), closeOf(right))) return ''; const [own, other] = [left, right].map(legLives); return own === other ? '' : own ? 'mine' : 'theirs'; };
  const depthOf = (item) => { const seen = new Set(); let at = item; while (at?.rolledFrom && !seen.has(at.id)) { seen.add(at.id); const { option } = at.rolledFrom; at = index.mine.options.get(option) || index.theirs.options.get(option); } return seen.size; };
  const nameless = (value) => value.replace(/"(id|trade)":"[^"]*",?/g, '');
  const sameEvents = (left, right) => nameless(valueOf('options', left, 'events')) === nameless(valueOf('options', right, 'events'));
  /* 跟着留哪边，会不会把另一边后来的了结丢掉 */
  const safeSide = (side, left, right) => { const lose = side === 'mine' ? right : left; return !rows(lose.events).length || sameEvents(left, right); };
  /* 新合约认定是同一张了，接着的两次买回也是同一次，跟着只留一次。两次各有单号的不动 */
  const dropClose = (gone, kept, side) => {
    const [was, now] = [gone, kept].map(closeOf);
    if (!was || !now || String(was.id) === String(now.id) || apartRefs(was, now) || !legLives(gone) || !legLives(kept)) return;
    const [spot, stay] = [gone, kept].map(({ rolledFrom: { option, leg } }) => ({ key: option, leg }));
    if (eventAt(side === 'mine' ? 'theirs' : 'mine', spot)) return;
    dropSpot(spot, side, side === 'mine' ? 'theirs' : 'mine', stay);
  };
  /* 只剩一次买回的张数，两次不可能都是真的：日期、张数一样，新合约也一样，就是同一次，只是有一边价格填错 */
  const crowded = (name, event, was) => { const item = merged.options.get(name); return rows(item.events).reduce((sum, one) => sum + one.contracts, 0) + was.contracts > Number(item.contracts) + EPSILON && event.date === was.date && event.contracts === was.contracts; };
  const filled = new Map(); // 留下的那张没有单号，补上去掉的那张的
  /* 接着的那次买回只留了另一边的（J3-01）。那次买回没有带新合约，就改为接着它；已经带了一张，是同一次展期记了两遍，只留一张。
     两张新合约各有单号的是两张成交单，都留着；找不到对应的买回，也当成单独开的一张 */
  function foldRolls() {
    const seen = new Set(); const folded = new Set(); let dropped = false;
    // 前面那张定了，后面的才可能落单，所以每次重新找最靠前的
    const orphan = () => [...merged.options].filter(([key, item]) => item.rolledFrom && !seen.has(key) && !legLives(item)).sort(([, left], [, right]) => depthOf(left) - depthOf(right))[0];
    const settle = ([key, item]) => {
      const was = closeOf(item);
      if (!was) return;
      const { option } = item.rolledFrom; const target = merged.options.has(option) ? option : replaced.get(option);
      const closes = [...merged.options].flatMap(([name, one]) => rows(one.events).filter((event) => event.kind === 'close').map((event) => ({ name, event, leg: String(event.id) })));
      const exact = was.ref ? closes.filter(({ event }) => event.ref === was.ref) : [];
      const nextTo = ({ leg }) => [...merged.options].find(([name, one]) => name !== key && one.rolledFrom?.leg === leg);
      const fits = exact.length ? exact : closes.filter((spot) => spot.name === target && !apartRefs(spot.event, was) && (sameClose(spot.event, was) || (crowded(spot.name, spot.event, was) && nextTo(spot) && sameDeal(item, nextTo(spot)[1]))));
      const link = (id, spot) => merged.options.set(id, { ...merged.options.get(id), rolledFrom: { option: spot.name, leg: spot.leg } });
      const open = fits.find((spot) => !nextTo(spot));
      if (open) { stands.set(legName({ key: open.name, leg: open.leg }), legName({ key: option, leg: item.rolledFrom.leg })); link(key, open); return; }
      const here = index.mine.options.has(key) ? 'mine' : 'theirs'; const facing = here === 'mine' ? 'theirs' : 'mine';
      if (index[facing].options.has(key)) return;
      const spot = fits.find((one) => { const [name, rival] = nextTo(one); return !folded.has(name) && !index[here].options.has(name) && !apartRefs(item, rival); });
      if (!spot) return;
      const [name, rival] = nextTo(spot);
      const [left, right] = here === 'mine' ? [item, rival] : [rival, item]; const ids = here === 'mine' ? [key, name] : [name, key];
      // 只有去掉的那张后来又了结过、开仓又说得一样，就留它，免得丢了后来的；两边说法不同的问一次
      const side = safeSide(facing, left, right) ? facing : !rows(rival.events).length && sameTerms(item, rival) ? here
        : droppedIn(theirs, [{ key: ids[0], leg: '' }]) ? 'theirs' : droppedIn(mine, [{ key: ids[1], leg: '' }]) ? 'mine'
          : ask(`twin|options|${ids.join('|')}`, { kind: 'twin', single: true, family: 'options', id: ids[0], mine: left, theirs: right, base: null, legs: { mine: '', theirs: '' }, at: [left.updatedAt || '', right.updatedAt || ''] });
      const [stay, drop] = side === here ? [key, name] : [name, key]; const [kept, gone] = side === here ? [item, rival] : [rival, item];
      standIn(drop, stay, gone.rolledFrom, kept.rolledFrom);
      if (side === here) { stands.set(legName({ key: spot.name, leg: spot.leg }), legName({ key: option, leg: item.rolledFrom.leg })); link(key, spot); }
      if (!kept.ref && gone.ref && sameDeal(kept, gone)) { merged.options.set(stay, { ...merged.options.get(stay), ref: gone.ref }); filled.set(stay, gone.ref); }
      merged.options.delete(drop); lone.push(`options|${drop}`); folded.add(stay); dropped = true;
    };
    for (let next = orphan(); next; next = orphan()) { seen.add(next[0]); settle(next); }
    if (dropped) followContracts();
  }
  const rolling = ['mine', 'theirs'].some((side) => [...index[side].options.values()].some((item) => item.rolledFrom));
  function settleRefs() {
    const found = sharedRefs(merged.options, index);
    // 有展期时先定买回，再定它带出的新合约
    const turn = ({ mine: [{ key, leg }] }) => depthOf(index.mine.options.get(key)) + (leg ? 0.5 : 0);
    if (rolling) found.sort((left, right) => turn(left) - turn(right));
    found.forEach((spots) => {
      const [[own], [other]] = [spots.mine, spots.theirs];
      if (rolling && !(merged.options.has(own.key) && merged.options.has(other.key))) return;
      const [left, right] = [index.mine.options.get(own.key), index.theirs.options.get(other.key)];
      const nameOf = ({ key, leg }) => (leg ? `${key}/${leg}` : key);
      const detail = { kind: 'twin', single: true, family: 'options', id: own.key, mine: left, theirs: right, base: null, legs: { mine: own.leg, theirs: other.leg }, at: [left.updatedAt || '', right.updatedAt || ''] };
      const after = ['mine', 'theirs'].map((side) => { const { leg } = side === 'mine' ? own : other; return (leg && [...index[side].options.values()].find((item) => item.rolledFrom?.leg === leg)) || null; });
      if (after.some(Boolean)) detail.next = { mine: after[0], theirs: after[1] };
      const follow = !own.leg && !other.leg ? rollSide(left, right) : '';
      // 新合约是同一张，买回却记在两次开仓上：问的是算在哪次开仓
      const [from, to] = [left, right].map((item) => !own.leg && !other.leg && legLives(item) && item.rolledFrom);
      const split = from && to && from.leg !== to.leg && !apartRefs(closeOf(left), closeOf(right));
      const askSplit = () => ask(`twin|options|${nameOf({ key: from.option, leg: from.leg })}|${nameOf({ key: to.option, leg: to.leg })}`, { ...detail, id: from.option, mine: index.mine.options.get(from.option), theirs: index.theirs.options.get(to.option), legs: { mine: from.leg, theirs: to.leg }, next: { mine: left, theirs: right } });
      // 别处已经选过的、除了编号一字不差的，不用再问
      const side = droppedIn(theirs, spots.mine) ? 'theirs' : droppedIn(mine, spots.theirs) ? 'mine'
        : split ? askSplit() : !own.leg && !other.leg && differing('options', left, right).every((field) => field === 'id' || field === 'rolledFrom') ? rollSide(left, right) || 'theirs' : follow && safeSide(follow, left, right) ? follow : ask(`twin|options|${nameOf(own)}|${nameOf(other)}`, detail);
      const facing = side === 'mine' ? 'theirs' : 'mine';
      spots[facing].forEach((spot) => dropSpot(spot, facing, side, spots[side][0]));
      if (!own.leg && !other.leg && !merged.options.has((side === 'mine' ? other : own).key)) dropClose(...(side === 'mine' ? [right, left] : [left, right]), facing);
    });
  }
  /* 两笔一样的买入只留一笔时，合约改为关联留下的那笔 */
  const swapped = new Map(); // 两笔认定是同一笔时，去掉的 → 留下的
  let followLink = (link) => link; // 理由跟着的那笔去掉了，改跟留下的
  const relink = (drop, stay) => merged.options.forEach((item, key) => { if (rows(item.events).some((event) => event.trade === drop)) merged.options.set(key, { ...item, events: item.events.map((event) => (event.trade === drop ? { ...event, trade: stay, made: false } : event)) }); });
  /* 两次接货各带出一笔的，前面已经认定是两次了结，买卖不再问是不是同一笔 */
  const broughtBy = (trade) => [...merged.options.values()].some((item) => rows(item.events).some((event) => event.made && event.trade === trade));
  /* 模型和决策记录：去掉的那笔的理由，改跟留下的那笔；各写了一条一样的，留先写的 */
  function foldNotes() {
    if (!NOTED.some((family) => merged[family].size)) return;
    const next = new Map(swapped);
    stands.forEach((dropped, kept) => { const [family, from, leg] = dropped.split('|'); const [other, to] = kept.split('|'); if (family === other && from !== to && (family === 'trades' || (family === 'options' && leg === 'open'))) next.set(`${family}|${from}`, to); });
    replaced.forEach((stay, drop) => next.set(`options|${drop}`, stay));
    const follow = ({ family, id }) => { let now = id; for (let turn = 0; turn < 20 && !merged[family]?.has(now) && next.has(`${family}|${now}`); turn += 1) now = next.get(`${family}|${now}`); return merged[family]?.has(now) ? now : id; };
    followLink = (link) => (link && merged[link.family] ? { ...link, id: follow(link) } : link);
    merged.decisions.forEach((item, key) => { if (!item.link || !merged[item.link.family]) return; const id = follow(item.link); if (id !== item.link.id) merged.decisions.set(key, { ...item, link: { ...item.link, id } }); });
    for (const family of NOTED) {
      const fresh = (side, facing) => [...merged[family].keys()].filter((key) => index[side][family].has(key) && !index[facing][family].has(key) && !index.base[family].has(key));
      const free = fresh('theirs', 'mine');
      fresh('mine', 'theirs').forEach((key) => {
        const item = merged[family].get(key); const at = free.findIndex((twin) => differing(family, item, merged[family].get(twin)).every((field) => ['id', 'facts'].includes(field)));
        if (at < 0) return;
        const [twin] = free.splice(at, 1); const drop = String(item.createdAt || '') <= String(merged[family].get(twin).createdAt || '') ? twin : key;
        merged[family].delete(drop); lone.push(`${family}|${drop}`);
      });
    }
  }
  /* 两台设备各记了一笔一模一样的，可能是同一笔 */
  for (const family of Object.keys(MARKS).filter((name) => !NOTED.includes(name))) {
    if (family === 'options') settleRefs();
    const fresh = (side, not) => [...index[side][family]].filter(([key]) => merged[family].has(key) && !index.base[family].has(key) && !index[not][family].has(key) && !forced.has(`${family}|${key}`));
    const free = fresh('theirs', 'mine');
    // 先定前面那张，再定从它展期来的
    const line = fresh('mine', 'theirs');
    if (family === 'options') line.sort(([, left], [, right]) => depthOf(left) - depthOf(right));
    const met = new Set();
    for (const loose of !given && from === 'cloud' ? [false, true] : [false]) line.forEach(([key, item]) => {
      if (!merged[family].has(key) || met.has(key)) return;
      // 一台记成展期，另一台分两笔记、漏了单号的，也问一声
      const half = (other) => family === 'options' && Boolean(item.rolledFrom) !== Boolean(other.rolledFrom) && !apartRefs(item, other);
      const at = loose ? free.findIndex(([, other]) => alike(family, item, other)) : free.findIndex(([twin, other]) => !(family === 'trades' && broughtBy(key) && broughtBy(twin)) && !(family === 'options' && [item, other].every((one) => deals.apart.has(one.rolledFrom?.leg))) && differing(family, item, other).every((field) => (['ref', 'multiplierFrom'].includes(field) && half(other)) || ['id', 'note', 'use', 'sells', 'events', 'quotes', 'rolledFrom'].includes(field)) && ['sells', 'events'].every((field) => nameless(valueOf(family, item, field)) === nameless(valueOf(family, other, field))));
      if (at < 0) return;
      met.add(key);
      const [[twin, other]] = free.splice(at, 1);
      const side = (family === 'options' && rollSide(item, other)) || ask(`twin|${family}|${key}|${twin}`, { kind: 'twin', ...(loose ? { alike: true } : {}), family, id: key, mine: item, theirs: other, base: null, at: [item.createdAt || '', other.createdAt || ''] });
      if (side !== 'both') { const drop = side === 'theirs' ? key : twin; swapped.set(`${family}|${drop}`, drop === key ? twin : key); merged[family].delete(drop); lone.push(`${family}|${drop}`); if (family === 'options') { const [gone, stay] = drop === key ? [item, other] : [other, item]; standIn(drop, drop === key ? twin : key, gone.rolledFrom, stay.rolledFrom); dropClose(gone, stay, drop === key ? 'mine' : 'theirs'); if (!stay.ref && gone.ref) { const id = drop === key ? twin : key; merged.options.set(id, { ...merged.options.get(id), ref: gone.ref }); filled.set(id, gone.ref); } } if (family === 'trades') relink(drop, drop === key ? twin : key); }
    });
    // 跟着买卖选回来的合约，可能又带着去掉的那次了结
    if (family === 'options') { followContracts(); settleRefs(); followContracts(); if (rolling) foldRolls(); }
  }
  /* 整张合约选了一边的，另一边那几次了结也是没选的，一样记下来 */
  for (const [side, facing] of [['mine', 'theirs'], ['theirs', 'mine']]) for (const [key, item] of index[side].options) {
    if (!merged.options.has(key)) continue;
    const [now, old, other] = [merged.options.get(key), index.base.options.get(key), index[facing].options.get(key)].map((one) => new Set(rows(one?.events).map((event) => String(event.id))));
    rows(item.events).map((event) => String(event.id)).filter((id) => !now.has(id) && !old.has(id) && !other.has(id)).forEach((id) => lostLegs.set(id, side));
  }
  foldNotes();
  /* 还有买卖的公司，持仓不能跟着另一边撤掉 */
  [...merged.trades.values()].map((item) => symbolOf(item.symbol)).forEach((symbol) => {
    if (!symbol || merged.holdings.has(symbol)) return;
    const side = index.mine.holdings.has(symbol) ? 'mine' : 'theirs';
    const item = index[side].holdings.get(symbol);
    if (item) { merged.holdings.set(symbol, item); sides.set(`holdings|${symbol}`, side); }
  });

  /* 负债和跟着它的借还款是一件事 */
  const debtOf = (book) => text([roundMoney(safeNumber(book.liabilityCny, 0)), listed(rows(book.loanFlows).map(({ date, amountCny }) => ({ date, amountCny })))]);
  const debts = Object.fromEntries(Object.entries(books).map(([side, book]) => [side, debtOf(book)]));
  let debtSide = debts.mine === debts.theirs || debts.base === debts.mine ? 'theirs' : debts.base === debts.theirs ? 'mine' : '';
  if (debts.mine === debts.theirs && debts.base !== debts.mine) doubled.add('account|liability');
  if (!debtSide || (!given && debts.mine !== debts.theirs)) {
    const last = (book) => rows(book.revisions).findLast((item) => recordKey(item) === 'account|liability');
    debtSide = ask('account|liability', { kind: 'debt', mine: { amountCny: safeNumber(mine.liabilityCny, 0) }, theirs: { amountCny: safeNumber(theirs.liabilityCny, 0) }, at: [last(mine)?.at || '', last(theirs)?.at || ''] });
    sides.set('account|liability', debtSide);
  }

  /* 校准现金 */
  const grounds = Object.fromEntries(Object.entries({ base, mine: left, theirs: right }).map(([side, book]) => [side, groundOf(book, env)]));
  deals.legs.forEach((side, name) => grounds.base.legs.set(name, grounds[side].legs.get(name)));
  const moved = { mine: !sameGround(grounds.base, grounds.mine) || otherTurn(grounds.base, grounds.mine), theirs: !sameGround(grounds.base, grounds.theirs) || otherTurn(grounds.base, grounds.theirs) };
  const level = sameGround(grounds.mine, grounds.theirs); const apart = otherTurn(grounds.mine, grounds.theirs);
  if (level && apart && (!given || (moved.mine && moved.theirs))) {
    // 一台的最后一次校准另一台见过、又在后面校准过的，用后面那次。谁也没见过谁的，是两台各自校准成同一个数，只算一次
    const saw = (side, { turn }) => (turn ? rows(books[side].revisions).some((item) => item.id === turn.id) : !given && from !== 'legacy');
    const [own, other] = [saw('theirs', grounds.mine), saw('mine', grounds.theirs)];
    moved.mine = own !== other ? other : moved.mine; moved.theirs = own !== other ? own : moved.theirs;
    if (!given && own === other) { moved.mine = false; moved.theirs = false; }
  }
  let groundSide = moved.theirs && !moved.mine ? 'theirs' : 'mine';
  if (level && !(apart && moved.mine !== moved.theirs)) { groundSide = 'theirs'; if (moved.mine && given && (apart || grounds.mine.id === undefined || grounds.theirs.id === undefined)) doubled.add('account|cash'); moved.mine = false; moved.theirs = false; }
  else if (!level && ((moved.mine && moved.theirs) || !given)) {
    groundSide = ask('account|cash', { kind: 'cash', mine: { amountCny: grounds.mine.cashCny, date: grounds.mine.asOf }, theirs: { amountCny: grounds.theirs.cashCny, date: grounds.theirs.asOf }, at: [grounds.mine.at, grounds.theirs.at] });
    sides.set('account|cash', groundSide); moved.mine = groundSide === 'mine'; moved.theirs = !moved.mine;
  }
  if (conflicts.length) return { conflicts };

  /* 拼起来 */
  const result = { ...theirs, version: mine.version, type: mine.type };
  Object.assign(result, view);
  for (const field of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    if (HANDLED.has(field)) continue;
    const value = pickOf(base[field], mine[field], theirs[field]) ?? theirs[field] ?? mine[field];
    if (value === undefined) delete result[field]; else result[field] = value;
  }
  FAMILIES.forEach((family) => { if (merged[family].size || Array.isArray(mine[family]) || Array.isArray(theirs[family])) result[family] = [...merged[family].values()]; });
  const byDay = { trades: 'date', cashFlows: 'date', ipoRounds: 'buyDate', options: 'date', investModels: 'createdAt', decisions: 'createdAt' };
  Object.entries(byDay).forEach(([family, date]) => result[family]?.sort((left, right) => `${right?.[date]}|${right?.id}`.localeCompare(`${left?.[date]}|${left?.id}`)));
  result.dividendLedger?.sort((left, right) => `${left?.exDate}|${left?.symbol}`.localeCompare(`${right?.exDate}|${right?.symbol}`));
  /* 第一次接上云端、又采用了云端更正的：这台设备自己留下的快照是按更正以前的账算的，从受影响的那天起不带过去，免得污染云端的历史（K1-2）。
     那天以前的照旧留着；整份原来的账另有副本 */
  const outdated = new Set(); const fixedFrom = !given && from === 'cloud' ? correctedFrom() : null;
  function correctedFrom() {
    const days = [];
    sides.forEach((side, name) => {
      if (side !== 'theirs' || !(name in choices)) return;
      if (name === 'account|cash') { days.push([grounds.mine.asOf, grounds.theirs.asOf].sort()[0] || ''); return; }
      if (name === 'account|liability') { days.push(''); return; }
      const [family, key] = [name.slice(0, name.indexOf('|')), name.slice(name.indexOf('|') + 1)];
      const pair = [index.mine[family]?.get(key), index.theirs[family]?.get(key)].filter(Boolean);
      // 手填的年度数、归仓和税率不改每天的净资产；期初股数从记账起点起就影响
      if (family === 'yearlyManual' || (family === 'holdings' && !differing(family, ...pair).some((field) => ['quantity', 'shares'].includes(field)))) return;
      pair.forEach((item) => days.push(family === 'dividendLedger' ? [item.receivedDate, item.payDate, item.exDate].filter(Boolean).sort()[0] || '' : item.buyDate || item.date || ''));
    });
    // 认定是同一笔、用了云端那笔的
    Object.entries(choices).filter(([key, side]) => side === 'theirs' && key.startsWith('twin|')).forEach(([key]) => { const [, family, own] = key.split('|'); const item = index.mine[family]?.get(own); if (item) days.push(item.buyDate || item.date || ''); });
    return days.length ? days.sort()[0] : null;
  }
  /* 每天的快照和归档。两边都有、又不同的用云端那份（和旧版比时用这边的），今天的在下面重新算 */
  Object.entries(DAYS).forEach(([family, field]) => {
    const names = (book) => new Map(rows(book[family]).map((item) => [String(item?.[field]), item]));
    const [old, own, other] = [base, mine, theirs].map(names);
    if (fixedFrom !== null) own.forEach((item, name) => { if (!other.has(name) && name >= fixedFrom.slice(0, name.length)) { outdated.add(`${family}|${name}`); own.delete(name); } });
    const list = [...new Set([...other.keys(), ...own.keys()])].map((name) => { const chosen = pickOf(old.get(name), own.get(name), other.get(name)); return chosen === undefined && !(text(old.get(name)) === text(own.get(name)) || text(old.get(name)) === text(other.get(name))) ? (from === 'legacy' ? own.get(name) || other.get(name) : other.get(name) || own.get(name)) : chosen; }).filter(Boolean);
    if (list.length || Array.isArray(theirs[family])) result[family] = list.sort((left, right) => (family === 'dailySnapshots' ? String(left.date).localeCompare(String(right.date)) : right.year - left.year));
  });
  /* 编号不能重 */
  const used = new Set(); let next = Math.max(safeNumber(mine.nextId, 1), safeNumber(theirs.nextId, 1), ...rows(result.holdings).map((item) => safeNumber(item.localId, 0) + 1));
  result.holdings = rows(result.holdings).map((item) => { const localId = item.localId === undefined || used.has(item.localId) ? next++ : item.localId; used.add(localId); return localId === item.localId ? item : { ...item, localId }; });
  result.nextId = next;
  result.quotes = { ...theirs.quotes, ...mine.quotes };
  result.liabilityCny = books[debtSide].liabilityCny;
  if (rows(books[debtSide].loanFlows).length) result.loanFlows = books[debtSide].loanFlows; else delete result.loanFlows;
  const opening = given ? pickOf(base.positionOpeningDate, mine.positionOpeningDate, theirs.positionOpeningDate) : openingOf(books);
  const baseline = result.holdings.some((item) => safeNumber(item.quantity ?? item.shares, 0) > EPSILON);
  result.positionOpeningDate = opening ?? (baseline ? theirs.positionOpeningDate : [mine.positionOpeningDate, theirs.positionOpeningDate].filter(Boolean).sort()[0] ?? '');

  /* 删除标记。选了哪一边的，标记也用那一边的 */
  const marks = {};
  for (const name of new Set([base, mine, theirs].flatMap((book) => Object.keys(book.recordTombstones || {})))) {
    const nameOf = (item) => (isRecord(item) ? symbolOf(item.symbol) || text(item) : String(item));
    const family = Object.keys(MARKS).find((one) => MARKS[one] === name) || (name.startsWith('holding') ? 'holdings' : '');
    const list = (book) => rows(book.recordTombstones?.[name]);
    const clean = (item) => (family === 'holdings' ? symbolOf(isRecord(item) ? item.symbol : item) : nameOf(item));
    marks[name] = [...mergeList(list(base), list(mine), list(theirs), clean).filter((item) => !sides.has(`${family}|${clean(item)}`)),
      ...[...sides].filter(([key]) => family && key.startsWith(`${family}|`)).flatMap(([key, side]) => list(books[side]).filter((item) => clean(item) === key.slice(family.length + 1)))];
    if (MARKS[family]) marks[name] = [...new Set([...marks[name], ...lone.filter((key) => key.startsWith(`${family}|`)).map((key) => key.slice(family.length + 1))])];
  }
  // 期权的两种标记新账本里没有，用到时才加
  const addMarks = (name, list) => { if (list.length) marks[name] = [...new Set([...rows(marks[name]), ...list])]; };
  addMarks(MARKS.options, lone.filter((key) => key.startsWith('options|')).map((key) => key.slice(8)));
  addMarks(MARKS.trades, [...tied]);
  NOTED.forEach((family) => addMarks(MARKS[family], lone.filter((key) => key.startsWith(`${family}|`)).map((key) => key.slice(family.length + 1))));
  addMarks('optionEventIds', [...lostLegs.keys()]);
  addMarks('optionRevisionIds', [mine, theirs].flatMap((book) => rows(book.revisions)).filter((item) => (item.family === 'options' ? lostLegs.has(item.leg) || lone.includes(recordKey(item)) : item.family === 'trades' && tied.has(item.recordId))).map((item) => item.id));
  addMarks(MARKS.options, deals.away.optionIds); addMarks(MARKS.trades, deals.away.tradeIds);
  ['optionEventIds', 'optionRevisionIds'].forEach((name) => addMarks(name, deals.away[name]));
  addMarks('optionRevisionIds', [...away]);
  // 后来又选回来的，标记跟着去掉
  if (marks.optionEventIds) { const now = new Set(rows(result.options).flatMap((item) => rows(item.events).map((event) => String(event.id)))); marks.optionEventIds = marks.optionEventIds.filter((id) => !now.has(id)); }
  if (Object.keys(marks).length) result.recordTombstones = marks;
  ['dividendLedgerIgnored', 'dividendLedgerTombstones'].forEach((name) => {
    const sourceOf = (item) => String(isRecord(item) ? item.sourceId : item);
    const own = (key) => (item) => `dividendLedger|${payoutKeyOf(sourceOf(item))}` === key;
    const picked = [...sides].filter(([key]) => key.startsWith('dividendLedger|'));
    const list = [...mergeList(base[name], mine[name], theirs[name], sourceOf).filter((item) => !picked.some(([key]) => own(key)(item))), ...picked.flatMap(([key, side]) => rows(books[side][name]).filter(own(key)))];
    if (list.length || Array.isArray(mine[name]) || Array.isArray(theirs[name])) result[name] = list;
  });

  /* 修订历史合成一条线。没被选上的那一边、和两边做了同一件事的，只留一边的 */
  // 两边都有的那几次，是共同的历史，不随选了哪边去掉
  const ours = new Set(rows(mine.revisions).map((item) => item.id));
  const before = new Set([...rows(base.revisions).map((item) => item.id), ...rows(theirs.revisions).map((item) => item.id).filter((id) => ours.has(id))]);
  const dropped = (item, side) => {
    if (before.has(item.id)) return false;
    const key = recordKey(item);
    return (sides.has(key) && sides.get(key) !== side) || (doubled.has(key) && side === 'mine') || lone.includes(key) || (item.family === 'options' && lostLegs.get(item.leg) === side);
  };
  const known = new Set(rows(theirs.revisions).map((item) => item.id));
  const log = [...mergeList(base.revisions, mine.revisions, theirs.revisions, (item) => item.id).filter((item) => !dropped(item, known.has(item.id) ? 'theirs' : 'mine'))].sort((left, right) => String(left.at).localeCompare(String(right.at)));
  // 补上的单号，历史里开仓那次也一起补，撤销时才认得
  const withRef = (item) => { const ref = item.family === 'options' && filled.get(item.recordId); const fill = (one) => (one && !one.ref ? { ...one, ref } : one); return ref ? { ...item, before: fill(item.before), after: fill(item.after) } : item; };
  /* 理由改跟了留下的那笔，它的历史也一起改，不然撤销时会当成后来又改过（J4-04）。
     还在的照它现在跟着的；撤掉了的，看两边哪一份跟着的那笔还在 */
  const copies = new Map();
  [mine, theirs].forEach((book) => rows(book.revisions).forEach((item) => { if (item.family === 'decisions') copies.set(item.id, [...(copies.get(item.id) || []), (item.after || item.before)?.link]); }));
  const linkOf = (item) => {
    const old = (item.after || item.before)?.link;
    if (!old) return null;
    return merged.decisions.get(item.recordId)?.link || [old, ...copies.get(item.id)].map(followLink).find((link) => link && merged[link.family]?.has(link.id)) || old;
  };
  const withLink = (item) => { const link = item.family === 'decisions' && linkOf(item); const move = (one) => (one?.link && one.link.id !== link.id ? { ...one, link } : one); return link ? { ...item, before: move(item.before), after: move(item.after) } : item; };
  if (log.length || Array.isArray(theirs.revisions)) result.revisions = (filled.size ? log.map(withRef) : log).map(withLink); else delete result.revisions;
  keepSight(result, [first, second]);

  /* 余额 */
  const ground = grounds[groundSide]; const other = grounds[groundSide === 'mine' ? 'theirs' : 'mine'];
  result.currentCashCny = ground.cashCny; result.currentCashAsOfDate = ground.asOf;
  if (ground.cashCny !== null) {
    const rebased = moved.mine || moved.theirs;
    const [marksNow, late, was] = [new Map(), [], {}];
    /* 一台记下的校准，另一台可能还没见过，也可能不止一次。撤销其中一次，回到的是它前面那一次，不一定是另一台手上的那个余额（J3-09）：
       每一笔按第一次记下的时间，和前面那次校准比。前面就是另一台那个余额的，照另一台占的 */
    const past = rows(result.revisions);
    const turns = (rebased ? [groundSide] : ['mine', 'theirs']).flatMap((side) => {
      const facing = side === 'mine' ? 'theirs' : 'mine'; const [own, seen] = [side, facing].map((name) => new Set(rows(books[name].revisions).map((item) => item.id)));
      const last = groundId(rows(books[facing].revisions));
      return turnsOf(past).filter(({ turn, on }) => on && own.has(turn.id) && !seen.has(turn.id)).map((item) => ({ ...item, side, facing, direct: item.id === last, marks: {}, follows: [] }));
    });
    const bornIn = (side, name) => { const [family, ...rest] = name.split('|'); const [id, key] = PARTS[family] ? rest : [rest.join('|')]; return bornAt(books[side].revisions, family, id, key); };
    const backTo = ({ turn, id, at, on, side, facing, direct, marks, follows }, leg, gone = false) => {
      const { name, family } = leg; const by = byDate(leg.kind, leg.item, on); const mark = turn.marks?.[name]; const { legs, worth, days } = grounds[side];
      if (legs.has(name)) {
        // 记校准的那台知道这一笔：它原来占不占不变，内容被另一台改过的才按新的算
        if (gone || (near(worth.get(name), IMPACT[leg.kind](leg.item)) && days.get(name) === dayOf(leg.kind, leg.item))) return;
        if (!direct) { const next = on.closed || (mark !== undefined && mark !== 0) ? by : 0; if (next || mark) marks[name] = next; return; }
      }
      const there = grounds[facing].legs.get(name);
      if (direct && !gone) { if (there) marks[name] = family === 'options' || deals.anew.has(name) ? IMPACT[leg.kind](leg.item) : there; return; }
      // 顶替的那一笔，换基准时已经在账上的，跟着它
      const stood = stands.get(name); const known = stood && legs.has(stood) && !(bornIn(side, stood) > turn.at);
      const stamp = bornAt(past, family, leg.id, leg.key) || (family === 'options' ? stampOf(past, name) : stampIn(past, `${family}|${leg.id}`));
      const free = known ? on.closed || ![undefined, 0].includes(turn.marks?.[stood]) : dayOf(leg.kind, leg.item) !== on.date || on.closed || !stamp || stamp > at;
      if (free && by) { marks[name] = by; follows.push(name); }
    };
    // 合并时正撤着、删着的，以后还能恢复，也一起记下
    const goneLegs = (side, now) => {
      const [here, found] = [new Set(rows(books[side].revisions).map((item) => item.id)), new Map()];
      past.filter((item) => CLEAN[item.family] && !here.has(item.id)).forEach((item) => [item.before, item.after].forEach((record) => { const clean = record && CLEAN[item.family](record, 0); if (!clean || (item.family === 'dividendLedger' && clean.confirmed !== true)) return; const id = item.recordId; legsOf(item.family, clean).forEach((leg) => { const name = [item.family, id, leg.key].filter(Boolean).join('|'); if (!now.has(name) && !bornIn(side, name)) found.set(name, { ...leg, family: item.family, id, name }); }); }));
      return [...found.values()];
    };
    const total = withLedger(result, env, () => {
      state.cashDayClosed = ground.closed;
      const now = new Set(allLegs().map((leg) => leg.name));
      turns.forEach((turn) => goneLegs(turn.side, now).forEach((leg) => backTo(turn, leg, true)));
      return allLegs().reduce((sum, leg) => {
        const [old, own, their] = ['base', 'mine', 'theirs'].map((side) => grounds[side].legs.get(leg.name));
        const side = sides.get(`${leg.family}|${leg.id}`) || (leg.family === 'loanFlows' ? debtSide : '');
        let held;
        if (!rebased) held = side && grounds[side].legs.has(leg.name) ? grounds[side].legs.get(leg.name) : own === undefined ? their : their === undefined ? own : near(own, their) || near(old, own) ? their : own;
        else {
          const here = ground.legs.get(leg.name); const there = other.legs.get(leg.name);
          const date = dayOf(leg.kind, leg.item); const by = byDate(leg.kind, leg.item);
          const family = leg.family; const kept = family === 'loanFlows' ? near(ground.worth.get(leg.name), IMPACT[leg.kind](leg.item)) && ground.days.get(leg.name) === date : same(family, merged[family].get(leg.id), index[groundSide][family].get(leg.id));
          if (here !== undefined && kept) held = here;
          else if (here !== undefined) held = ground.closed || here ? by : 0;
          else {
            // 校准的那台设备还不知道这一笔。同一天的，校准以前记下的算已经在余额里
            const born = bornAt(result.revisions, family, leg.id, leg.key);
            const stamp = born || (family === 'options' ? stampOf(result.revisions, leg.name) : stampIn(result.revisions, `${family}|${leg.id}`));
            // 它顶替的那一笔在校准的余额里已经算过，就不再收付一次
            const [seen, worth] = [ground.legs, ground.worth].map((list) => list.get(stands.get(leg.name)));
            held = worth ? (ground.closed || seen ? by : 0) : date !== ground.asOf || ground.closed || !ground.at || !stamp || stamp > (born ? ground.since : ground.at) ? by : 0;
          }
          if (here === undefined || !kept) { if (held) late.push(leg.name); if (there) was[leg.name] = family === 'options' || deals.anew.has(leg.name) ? IMPACT[leg.kind](leg.item) : there; }
        }
        // 行权价或每张股数用了另一边的，占着现金的那几笔按新的算
        if (held && deals.anew.has(leg.name)) held = byDate(leg.kind, leg.item);
        if (held === undefined) held = byDate(leg.kind, leg.item);
        turns.forEach((turn) => backTo(turn, leg));
        if (!near(held, trackedNow(leg.kind, leg.item))) marksNow.set(leg.name, held);
        return sum + held;
      }, ground.base);
    });
    result.currentCashCny = roundMoney(total);
    writeMarks({ ...result }, result, marksNow, []);
    // 以后改这几笔的日期、撤销那次校准，都认得它们
    const add = new Map(turns.map(({ turn, marks, follows }) => [turn.id, { marks, follows }]));
    if (rebased && ground.turn) { const own = add.get(ground.turn.id); add.set(ground.turn.id, { follows: [], ...own, marks: own ? own.marks : was, kept: late }); }
    if (add.size) result.revisions = result.revisions.map((item) => {
      const { marks = {}, follows = [], kept = [] } = add.get(item.id) || {};
      if (!Object.keys(marks).length && !follows.length && !kept.length) return item;
      return { ...item, kept: [...new Set([...rows(item.kept), ...kept])], marks: { ...item.marks, ...marks }, ...(follows.length ? { follows: [...new Set([...rows(item.follows), ...follows])] } : {}) };
    });
  }

  /* 两边都动过同一家公司的买卖：没到账的派息按合起来的持股重算。没有共同的那份时，说不清哪边的数是旧的，有一边不同就重算 */
  const changed = (side) => new Set(['trades', 'holdings'].flatMap((family) => [...new Set([...index[side][family].keys(), ...index.base[family].keys()])].filter((key) => !same(family, index[side][family].get(key), index.base[family].get(key))).map((key) => symbolOf((index[side][family].get(key) || index.base[family].get(key)).symbol))));
  const [own, others] = [changed('mine'), changed('theirs')];
  const both = new Set([...own].filter((symbol) => others.has(symbol)));
  const crossed = given ? both : new Set([...own, ...others]);
  const tradedIn = new Set([...own, ...others]);
  if (crossed.size || estimates.size) {
    result.dividendLedger = withLedger(result, env, () => rows(result.dividendLedger).map((raw) => {
      const item = sanitizeDividendLedgerEntry(raw); const key = payoutKey(raw);
      if (!item || byHand(raw) || !(crossed.has(item.symbol) || (estimates.has(key) && tradedIn.has(item.symbol)))) return raw;
      const [old, left, right] = ['base', 'mine', 'theirs'].map((side) => index[side].dividendLedger.get(key));
      const shares = Math.max(0, Number((given && old && left && right ? left.shares + right.shares - old.shares : estimates.has(key) || !old || (!given && both.has(item.symbol)) ? sharesBefore(item) : item.shares).toFixed(6)));
      if (Math.abs(shares - item.shares) < EPSILON) return raw;
      const grossCny = roundMoney(item.amountPerShare * shares * item.fxRate);
      return { ...raw, shares, grossCny, netCny: roundMoney(grossCny * (1 - item.taxRate)), sharesSource: 'positionLedger' };
    }).filter((item) => !crossed.has(symbolOf(item.symbol)) || byHand(item) || item.shares > EPSILON));
  }

  /* 今天的快照照合起来的样子重新算 */
  Object.assign(result, keepToday(result, withLedger(result, env, (feed) => { measure({}); return todayRows(result, today, feed, [mine, theirs]); })));
  result.ledgerInfo = info;

  /* 分开看都对、合起来卖超了：牵涉的几笔由用户选一边 */
  const seen = new Set(problemsOf(theirs).map(({ key }) => key));
  const problems = newProblems(mine, result).filter(({ key }) => !seen.has(key));
  const short = problems.filter((item) => item.code === 'oversold' && ['trades', 'ipoRounds'].includes(item.family));
  if (short.length) {
    const asked = short.map(({ family, id }) => {
      const touched = (side) => [...new Set([...index[side][family].keys(), ...index.base[family].keys()])].filter((key) => { const item = index[side][family].get(key) || index.base[family].get(key); return (family === 'trades' ? symbolOf(item.symbol) === id : key === id) && !same(family, index[side][family].get(key), index.base[family].get(key)); });
      const lists = { mine: touched('mine'), theirs: touched('theirs') };
      const names = [...new Set([...lists.mine, ...lists.theirs])].map((key) => `${family}|${key}`).sort();
      const items = (side) => lists[side].map((key) => index[side][family].get(key) || null).filter(Boolean);
      return { key: `oversold|${id}|${JSON.stringify(names)}`, kind: 'oversold', family, id, mine: items('mine'), theirs: items('theirs'), at: ['mine', 'theirs'].map((side) => items(side).map((item) => String(item.updatedAt || '')).sort().at(-1) || '') };
    });
    return asked.some(({ key }) => choices[key]) ? { stuck: problems } : { conflicts: asked };
  }
  if (problems.length) return { stuck: problems };
  // 不管选了什么，同一张成交单都不能收付两次
  if (sharedRefs(indexed(result, 'options'), index).length) return { stuck: [{ code: 'same-ref', family: 'options', id: '' }] };
  const lost = unaccounted(books, result, { sides, lone, estimates, crossed, index, outdated });
  return lost.length ? { stuck: lost } : { snapshot: withWriter(result), outdated: [...outdated] };
}
const payoutKeyOf = (sourceId) => { const parts = String(sourceId).split('|'); const amount = Number(parts[2]); return parts.length === 4 && Number.isFinite(amount) ? [parts[0], parts[1], amount.toFixed(6).replace(/\.?0+$/, '') || '0', parts[3]].join('|') : String(sourceId); };

/* 合完再独立数一遍：两边的每一条都得有下落。留着、被另一边删掉、或者用户没选它，三样必居其一 */
function unaccounted({ base, mine, theirs }, result, { sides, lone, estimates, crossed, index, outdated }) {
  const found = [];
  const books = { mine, theirs };
  for (const [side, facing] of [['mine', 'theirs'], ['theirs', 'mine']]) {
    for (const family of FAMILIES) {
      const now = indexed(result, family);
      for (const [key, item] of index[side][family]) {
        const name = `${family}|${key}`;
        if (now.has(key) || lone.includes(name) || (sides.has(name) && sides.get(name) !== side)) continue;
        if (index.base[family].has(key) && !index[facing][family].has(key)) continue;
        if (family === 'dividendLedger' && !byHand(item) && (estimates.has(key) || crossed.has(symbolOf(item.symbol)) || !index[facing][family].has(key))) continue;
        found.push({ code: 'lost', family, id: key });
      }
      // 留着的一条不能同时带着删除标记。两边原来就这样的不算
      if (MARKS[family]) for (const key of now.keys()) if (markedIn(result, family, key) && !(index[side][family].has(key) && markedIn(books[side], family, key))) found.push({ code: 'revived', family, id: key });
      for (const key of now.keys()) if (!index.mine[family].has(key) && !index.theirs[family].has(key)) found.push({ code: 'made-up', family, id: key });
    }
    Object.entries(DAYS).forEach(([family, field]) => {
      const names = (book) => new Set(rows(book[family]).map((item) => String(item?.[field])));
      const [now, old, other] = [result, base, books[facing]].map(names);
      names(books[side]).forEach((name) => { if (!now.has(name) && !outdated.has(`${family}|${name}`) && !(old.has(name) && !other.has(name))) found.push({ code: 'lost', family, id: name }); });
    });
  }
  return found;
}
/* 这份账里是不是已经有另一份的全部内容：合起来还是它自己 */
export function includes(whole, part, options) { const { snapshot } = mergeBooks(null, whole, part, options); return Boolean(snapshot) && sameRecords(whole, snapshot); }
const sameRecords = (left, right) => FAMILIES.every((family) => { const [own, other] = [indexed(left, family), indexed(right, family)]; return own.size === other.size && [...own].every(([key, item]) => other.has(key) && same(family, item, other.get(key))); })
  && ['currentCashCny', 'liabilityCny'].every((field) => near(left[field] ?? null, right[field] ?? null)) && ['currentCashAsOfDate', 'positionOpeningDate'].every((field) => (left[field] ?? '') === (right[field] ?? '')) && rows(left.revisions).length === rows(right.revisions).length
  && rows(left.dailySnapshots).length === rows(right.dailySnapshots).length;
