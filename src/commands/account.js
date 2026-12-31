/* 校准现金与修订负债（F2）。借入、归还时负债和现金一起变，现金那一头记在 loanFlows 里，同样只算一次。
   两样都不是收支，不进出入金，单独留在修订历史里。
   校准：填上券商显示的余额，差额由程序算。当时已经在账上的记录都算进了这个余额，以后怎么改、怎么删都不再动现金。
   补填以前某天的余额，说的是那天收盘后的数，之后已经记下的照样接着算。
   撤销校准：余额和每一笔占的现金回到校准以前，期间新记的按日期补进来，不多扣也不漏扣。 */
import { state } from '../state.js';
import { dividendIgnoreKey, roundMoney } from '../utils.js';
import { debtRecord, liveEntries } from '../selectors/activity.js';
import { measure } from '../selectors/read-model.js';
import { CLEAN, PARTS, allLegs, amount, byDate, canUndo, cashBase, counts, dateOf, dayOf, debtFollows, followsDate, moveCash, payoutKey, rebases, rootId, rows, seenOf, stampAfter, stop, trackedAt, trackedNow } from './basis.js';

const FAMILY = 'account';
const noteOf = (values) => String(values.note ?? '').trim();
const near = (left, right) => (left === null || right === null || left === undefined ? (left ?? null) === (right ?? null) : Math.abs(left - right) <= 0.004);

/* 填的内容是不是和已经存下的那次一样 */
export function accountContent(values, record) {
  const read = (own) => JSON.stringify([own.date, amount(own, 'amountCny', { min: -Infinity }), noteOf(own)]);
  try { return read({ ...record, ...values }) === read(record); } catch (error) { if (error.detail) return false; throw error; }
}

/* 把每一笔占的现金写回原文。没变的那几条不动 */
export function writeMarks(snapshot, result, marks, removes) {
  const put = (item, name, path) => {
    const mark = marks.get(name);
    if (mark === undefined || mark === (item.cashTrackedCny ?? null)) return item;
    if (mark === null) removes.push(path);
    return { ...item, cashTrackedCny: mark };
  };
  if (Array.isArray(snapshot.loanFlows)) result.loanFlows = snapshot.loanFlows.map((item) => put(item, `loanFlows|${item?.id}`, `account||loanFlows/${item?.id}/cashTrackedCny`));
  ['trades', 'cashFlows', 'dividendLedger', 'ipoRounds', 'options'].forEach((family) => {
    if (!Array.isArray(snapshot[family])) return;
    result[family] = snapshot[family].map((raw, index) => {
      const clean = CLEAN[family](raw, index);
      if (!clean) return raw;
      const id = family === 'dividendLedger' ? payoutKey(raw) : clean.id;
      const parts = PARTS[family];
      if (!parts) return put(raw, `${family}|${id}`, `${family}|${family === 'dividendLedger' ? dividendIgnoreKey(clean.sourceId) : id}|cashTrackedCny`);
      const { first, list, prefix } = parts;
      const next = put(raw, `${family}|${id}|${first}`, `${family}|${id}|cashTrackedCny`);
      const items = rows(raw[list]).map((one, order) => { const key = String(one?.id ?? '').trim() || `${prefix}_${index + 1}_${order + 1}`; return put(one, `${family}|${id}|${key}`, `${family}|${id}|${list}/${key}/cashTrackedCny`); });
      return items.some((one, order) => one !== raw[list][order]) ? { ...next, [list]: items } : next;
    });
  });
}

function calibration(snapshot, intent, { today, stamp, op }, list) {
  const legs = allLegs();
  const held = new Map(legs.map((leg) => [leg.name, trackedNow(leg.kind, leg.item)]));
  const base = cashBase();
  const said = list.findLast(rebases)?.after;
  const old = state.currentCashCny === null ? null : { amountCny: state.currentCashCny, date: state.currentCashAsOfDate, ...(said?.date === state.currentCashAsOfDate && said.note ? { note: said.note } : {}), ...(state.cashDayClosed ? { closed: true } : {}) };
  /* 换基准之前每一笔的样子，撤销时照着放回去 */
  const own = (leg) => (leg.item.cashTrackedCny ?? null);
  const follows = old ? legs.filter((leg) => own(leg) !== null && followsDate(list, leg.family, { ...(leg.key ? state[leg.family].find((item) => item.id === leg.id) : leg.item), id: leg.id }, leg.key)).map((leg) => leg.name) : [];
  const marksBefore = Object.fromEntries(legs.filter((leg) => own(leg) !== 0).map((leg) => [leg.name, own(leg)]));
  const marks = new Map(); let kept = []; let total; let after; let past; let date;

  if (intent.kind === 'undo') {
    past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    const at = list.indexOf(past);
    // 撤的必须是现在用着的这个基准。别处又校准过，就不能直接退
    if (!canUndo(list, past) || !near(past.baseAfter, base) || (past.after?.date ?? '') !== (old?.date ?? '')) stop('later-change', { family: FAMILY });
    after = past.before;
    date = past.date;
    [state.currentCashCny, state.currentCashAsOfDate, state.cashDayClosed] = [after ? 0 : null, after?.date ?? '', Boolean(after?.closed)];
    const back = legs.map((leg) => { const { mark, follows: free } = trackedAt(list, at, leg); return { leg, mark, free }; });
    back.forEach(({ leg, mark }) => marks.set(leg.name, mark));
    kept = back.filter(({ free }) => free).map(({ leg }) => leg.name);
    // 原来就没填现金的，回到没填的样子
    total = after ? roundMoney(past.cashBase + back.reduce((sum, { leg, mark }) => sum + (mark ?? byDate(leg.kind, leg.item)), 0)) : null;
    if (after) after = { ...after, amountCny: total };
  } else {
    const amountCny = roundMoney(amount(intent.values, 'amountCny', { min: -1e12, open: false }));
    date = dateOf(intent.values, today);
    after = { amountCny, date, note: noteOf(intent.values), ...(date < today ? { closed: true } : {}) };
    [state.currentCashCny, state.currentCashAsOfDate, state.cashDayClosed] = [amountCny, date, date < today];
    // 校准那天为止已经记下的都在余额里；之后的接着算
    legs.forEach((leg) => { const later = dayOf(leg.kind, leg.item) > date; marks.set(leg.name, later ? byDate(leg.kind, leg.item) : 0); if (later) kept.push(leg.name); });
    total = roundMoney(amountCny + [...marks.values()].reduce((sum, value) => sum + value, 0));
  }
  const result = { ...snapshot, currentCashCny: total, currentCashAsOfDate: total === null ? '' : after.date };
  const removes = total === null ? ['account||currentCashCny', 'account||currentCashAsOfDate'] : [];
  writeMarks(snapshot, result, marks, removes);
  return {
    result, removes, date,
    basis: { kind: 'cash', date: after?.date ?? '', included: total === null || past ? 0 : legs.length - kept.length, later: past ? 0 : kept.length, laterCny: past || total === null ? 0 : roundMoney(total - after.amountCny), first: !old },
    revision: {
      id: `rv_${op}`, at: stamp, action: past ? 'undo' : 'calibrate', ...(past ? { undoes: past.id } : {}), family: FAMILY, recordId: 'cash', date, before: old, after,
      tracked: { before: 0, after: 0 }, cashOn: old ? old.date : null, cashBase: base, baseAfter: past ? past.cashBase : after.amountCny, marks: marksBefore, follows, kept, others: []
    }
  };
}

function liability(snapshot, intent, { today, stamp, op }, list) {
  const current = roundMoney(state.liabilityCny);
  const [cashOn, base] = [state.currentCashCny === null ? null : state.currentCashAsOfDate, cashBase()];
  const last = list.findLast((item) => item.family === FAMILY && item.recordId === 'liability' && near(item.after?.amountCny, current))?.after;
  const before = { date: '', note: '', ...last, amountCny: current };
  let after; let past; let date; let loan = null; let gone = null; let origin = '';
  if (intent.id && intent.kind !== 'undo') {
    /* 更正或删除最近的一次。再早的不行：后来填的负债是照当时的欠款填的，改了前面，后面就说不清 */
    const own = liveEntries(list, 'liability');
    const found = own.find((item) => item.id === intent.id);
    if (!found) stop('gone');
    if (found !== own.at(-1) || !near(found.now.after.amountCny, current)) stop('later-change', { family: FAMILY });
    const record = debtRecord(list, intent.id);
    if (intent.seen !== undefined && intent.seen !== seenOf(record)) stop('changed-elsewhere');
    const start = found.first.before;
    origin = found.id;
    gone = state.loanFlows.find((item) => item.id === rows(found.now.others).find((one) => one.family === 'loanFlows')?.after?.id) || null;
    if (intent.kind === 'remove') [after, date] = [start, record.date];
    else {
      date = dateOf(intent.values, today);
      const amountCny = roundMoney(amount(intent.values, 'amountCny', { min: -Infinity }));
      if (amountCny < 0) stop('negative', { field: 'amountCny' });
      after = { amountCny, date, note: noteOf(intent.values) };
      const moves = intent.values.cash === 'move' && cashOn !== null;
      if (['amountCny', 'date', 'note'].every((key) => after[key] === record[key]) && moves === Boolean(gone)) stop('unchanged');
      const change = roundMoney(amountCny - start.amountCny);
      if (moves && change) loan = { ...(gone || { id: `ln_${op}`, cashTrackedCny: null, createdAt: found.first.at }), date, amountCny: change, updatedAt: stamp };
    }
  } else if (intent.kind === 'undo') {
    past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    if (!canUndo(list, past) || !near(past.after.amountCny, current)) stop('later-change', { family: FAMILY });
    [after, date] = [past.before, past.date];
    gone = state.loanFlows.find((item) => item.id === past.loan) || null;
    loan = rows(past.others).find((item) => item.family === 'loanFlows')?.before || null;
    if (loan) loan = { ...loan, updatedAt: stamp };
  } else {
    date = dateOf(intent.values, today);
    const amountCny = roundMoney(amount(intent.values, 'amountCny', { min: -Infinity }));
    if (amountCny < 0) stop('negative', { field: 'amountCny' });
    after = { amountCny, date, note: noteOf(intent.values) };
    if (amountCny === current) stop('unchanged');
    if (intent.values.cash === 'move' && cashOn !== null) loan = { id: `ln_${op}`, date, amountCny: roundMoney(amountCny - current), cashTrackedCny: null, createdAt: stamp };
  }
  const own = (loan || gone)?.id;
  const next = loan && { ...loan };
  const held = trackedNow('loanFlows', gone);
  // 校准时已经记下的，后来改成借还款、撤销或恢复都不再动现金：那时填的余额里已经有了
  const debt = origin || (past && rootId(list, past));
  const tracked = !loan || !debt ? undefined : debtFollows(list, debt) ? byDate('loanFlows', loan) : 0;
  if (own) moveCash('loanFlows', gone, next, tracked);
  const result = { ...snapshot, liabilityCny: after.amountCny, ...(own ? { loanFlows: [...rows(snapshot.loanFlows).filter((item) => item.id !== own), ...(next ? [next] : [])] } : {}), ...(cashOn === null ? {} : { currentCashCny: state.currentCashCny }) };
  return {
    result, removes: gone && !next ? [`account||loanFlows/${own}`, ...(result.loanFlows.length ? [] : ['account||loanFlows'])] : [], date, basis: { kind: 'liability', date: after.date, ...(own ? { withCash: true } : {}) },
    revision: { id: `rv_${op}`, at: stamp, action: past ? 'undo' : origin ? intent.kind === 'remove' ? 'remove' : 'edit' : 'liability', ...(past ? { undoes: past.id } : {}), ...(origin ? { origin } : {}), family: FAMILY, recordId: 'liability', date, before, after, ...(own ? { loan: own } : {}), tracked: { before: held, after: trackedNow('loanFlows', next) }, cashOn, cashBase: base, others: own ? [{ family: 'loanFlows', id: own, before: gone, after: next }] : [] }
  };
}

export function buildAccount(snapshot, intent, options) {
  const list = rows(snapshot.revisions);
  const past = intent.kind === 'undo' ? list.find((item) => item.id === intent.id) : null;
  const scope = { account: true };
  const before = measure(scope);
  const make = intent.kind !== 'calibrate' && !(past && rebases(past)) ? liability : calibration;
  const { result, removes, basis, revision } = make(snapshot, intent, { ...options, stamp: stampAfter(options.now, list) }, list);
  return { snapshot: result, removes, restores: [], before, year: 0, symbols: [], family: FAMILY, dividends: { changes: [], kept: [] }, scope, basis, revision };
}
