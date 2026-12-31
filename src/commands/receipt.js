/* 股息实收（E3）：确认到账、更正、改期、改回待收、删除，以及它们的撤销。
   一次派息始终是台账里的同一条，确认只是把预计换成实收，不另建入金流水。
   到账日、金额、税款、汇率都能自动带出，用户没动过的几项在这里补上，确认时可以什么都不填。 */
import { state } from '../state.js';
import { getLedgerCalendarDate, normalizeEconomicDividendEntries } from '../compute.js';
import { addDaysToDateLabel, canonicalDividendSourceId as payoutId, dividendIgnoreKey, formatDateLabel, roundMoney, safeNumber } from '../utils.js';
import { arrivalDay, dueOn, expectedOn, rateOn, touched, usualCurrency } from '../selectors/arrivals.js';
import { guessed } from '../selectors/dividends.js';
import { measure } from '../selectors/read-model.js';
import { readPayout } from './payout.js';
import { CLEAN, amount, canUndo, byDate, cashBase, followsDate, moveCash, payoutKey, rows, sameRecord, seenOf, stampAfter, stop, trackedBack, trackedNow } from './basis.js';

export { payoutId };
const FAMILY = 'dividendLedger';
const FURTHEST_DAYS = 400; // 改期最远改到多久以后
const received = (item) => item?.confirmed === true;
const has = (values, key) => values[key] !== undefined;

const entryOf = (id) => state.dividendLedger.find((item) => payoutKey(item) === id) || null;
export const rawOf = (snapshot, id) => rows(snapshot?.dividendLedger).find((item) => payoutKey(item) === id) || null;
/* 这条派息的版本。账上还没有、由程序按公告算出来的，都算同一个版本 */
export const payoutSeen = (snapshot, id) => { const raw = rawOf(snapshot, id); return raw ? seenOf(raw) : 'auto'; };

/* 可选的入账币种。A 股只有人民币，不用选 */
export const currenciesOf = (entry) => [...new Set([entry.currency, ...(entry.symbol.endsWith('.HK') ? ['HKD'] : []), 'CNY'])];

/* 每一项现在该是多少：用户动过的用他填的，没动过的自动带出。返回的是数，填错时抛出问题。
   入账的人民币始终等于到手的数乘汇率。税款不清楚时是 null，不拿差额充当 */
function read(entry, values, today) {
  const settled = received(entry);
  const typed = (key) => has(values, key);
  const usual = settled ? formatDateLabel(entry.receivedDate) || dueOn(entry) : arrivalDay(entry, today);
  const date = typed('date') ? formatDateLabel(values.date) : usual;
  if (!date) stop('blank', { field: 'date' });
  // 将来的日期还没有汇率，先按今天的
  const day = date > today ? today : date;
  const expected = expectedOn(entry, day);
  // 旧记录和手填过的，知道的只有人民币的数
  const past = settled ? entry.receipt || { currency: 'CNY', gross: entry.netCny, tax: null, net: entry.netCny, fxRate: 1 } : null;
  const currency = typed('currency') ? values.currency : past ? past.currency : expected.byHand ? 'CNY' : usualCurrency(entry);
  const kept = past?.currency === currency ? past : null;
  const sameRate = kept && (day === usual || kept.fxFrom !== 'day');
  const rate = currency === 'CNY' ? { value: 1, from: 'base' } : typed('fxRate') ? { value: amount(values, 'fxRate'), from: 'entered' } : sameRate ? { value: kept.fxRate, from: kept.fxFrom } : rateOn(currency, day);

  const from = (cny) => roundMoney(cny / rate.value);
  const usualOf = () => {
    if (kept) return { gross: kept.gross, net: kept.net, tax: kept.tax };
    if (past) return { gross: from(past.gross * past.fxRate), net: from(entry.netCny), tax: past.tax === null ? null : from(past.tax * past.fxRate) };
    if (!expected.byHand && currency === entry.currency) return { gross: expected.gross, net: expected.net, tax: roundMoney(expected.gross - expected.net) };
    const [gross, net] = [from(Math.max(expected.grossCny, expected.netCny)), from(expected.netCny)];
    return { gross, net, tax: expected.byHand ? null : roundMoney(gross - net) };
  };
  const base = usualOf();
  let gross = typed('gross') ? roundMoney(amount(values, 'gross')) : base.gross;
  let { net, tax } = base;
  if (typed('tax')) { tax = String(values.tax).trim() ? roundMoney(amount(values, 'tax', { open: false })) : null; }
  if (typed('amount')) {
    net = roundMoney(amount(values, 'amount'));
    if (!typed('tax') && (net !== base.net || typed('gross'))) tax = null;
    // 旧记录不知道税前是多少，改了实收，税前也跟着
    gross = settled && !entry.receipt && !typed('gross') ? net : Math.max(gross, net);
  } else if (typed('tax') && tax !== null) {
    if (tax >= gross) stop('tax-too-large', { field: 'tax' });
    net = roundMoney(gross - tax);
  } else if (typed('gross')) {
    net = roundMoney(gross * (base.gross > 0 ? base.net / base.gross : 1));
    if (tax !== null) tax = roundMoney(gross - net);
  }
  if (net <= 0) stop('too-small', { field: 'amount' });
  const touched = ['amount', 'gross', 'tax', 'fxRate'].some(typed);
  // 只改日期、备注的，原来入账的数不变
  const netCny = kept && !touched && rate.value === kept.fxRate ? entry.netCny : roundMoney(net * rate.value);
  if (netCny <= 0) stop('too-small', { field: 'amount' });
  return {
    date, currency, gross, tax, net, fxRate: rate.value, fxFrom: rate.from, netCny, expectedCny: expected.netCny, note: typed('note') ? String(values.note).trim() : String(entry.note || ''),
    taxFrom: tax === null ? 'unknown' : typed('tax') ? 'entered' : kept?.taxFrom || 'rate', estimated: !touched && (settled ? Boolean(past.estimated) : !expected.byHand)
  };
}
/* 表单上每一格显示什么。填到一半读不出来时，那一格留着他填的，其余照常带出 */
export function receiptForm(id, values, today) {
  const entry = entryOf(id);
  if (!entry) return null;
  const good = { ...values };
  for (;;) { try { return { entry, settled: received(entry), currencies: currenciesOf(entry), ...read(entry, good, today) }; } catch (error) { const field = error.detail?.field; if (!has(good, field)) { if (!Object.keys(good).length) throw error; Object.keys(good).forEach((key) => delete good[key]); } else delete good[field]; } }
}
/* 填的内容是不是和账上那条一样 */
export function receiptContent(values, record) {
  const own = record.receipt || {};
  const same = { date: record.receivedDate, amount: own.net ?? record.netCny, gross: own.gross, tax: own.tax, fxRate: own.fxRate, currency: own.currency || 'CNY', note: String(record.note || '') };
  return Object.entries(values).every(([key, value]) => (['date', 'currency', 'note'].includes(key) ? String(value).trim() === same[key] : Number(String(value).replaceAll(',', '')) === same[key]));
}

/* 确认、更正、改期、改回待收：这条派息要变成什么样 */
function change(snapshot, { id, values }, { today, stamp }) {
  const [raw, clean] = [rawOf(snapshot, id), entryOf(id)];
  const list = rows(snapshot.revisions);
  // 和这一笔是同一次派息的其他写法一起记下，以后行情怎么改口都认得出
  const base = { ...(raw || clean), ...(clean.sameAs ? { sameAs: clean.sameAs } : {}), ...(clean.apart ? { apart: clean.apart } : {}), ...(clean.kind ? { kind: clean.kind } : {}), updatedAt: stamp };
  if (values.received === false) {
    // 手动补录的本来就没有“待收”，不要了就删掉
    if (!received(clean) || clean.manualEntry) stop('unchanged');
    // 有确认以前的样子就用它，没有就按持股和每股派息重新算
    const past = list.filter((item) => item.family === FAMILY && item.recordId === id && item.before && !received(item.before)).at(-1)?.before;
    if (past) return { action: 'revert', next: { ...past, updatedAt: stamp } };
    // 没到账就不占现金，原来记着“已计入多少”的那一项也要归零，否则再确认时会多扣一次
    const { receipt, ...rest } = { ...base, ...(blank(base.cashTrackedCny) ? {} : { cashTrackedCny: 0 }) };
    const open = { ...clean, confidence: 'estimated', confirmed: false };
    const { netCny, grossCny } = expectedOn(open, today);
    return { action: 'revert', next: { ...rest, confirmed: false, receivedDate: '', receiptStatus: dueOn(clean) <= today ? 'due' : 'pending', confidence: 'estimated', netCny, grossCny, ...(guessed(open, state.positionOpeningDate) ? { sharesSource: 'manual' } : {}) } };
  }
  const now = read(clean, values, today);
  if (now.date > today) {
    if (received(clean)) stop('future', { field: 'date' });
    if (now.date > addDaysToDateLabel(today, FURTHEST_DAYS)) stop('too-late', { field: 'date' });
    if (now.date === clean.payDate) stop('unchanged');
    return { action: 'postpone', next: { ...base, payDate: now.date, payDateSource: 'manual', receiptStatus: 'pending' } };
  }
  if (now.date < clean.exDate) stop('before-ex', { field: 'date', date: clean.exDate });
  const { currency, gross, tax, net, fxRate, fxFrom, taxFrom, estimated } = now;
  const same = received(clean) && now.date === formatDateLabel(clean.receivedDate || dueOn(clean)) && now.netCny === clean.netCny && now.note === String(clean.note || '') && (!Object.keys(values).some((key) => ['currency', 'gross', 'tax', 'fxRate'].includes(key)) || receiptContent(values, clean));
  if (same) stop('unchanged');
  // 旧记录只有折算后的人民币。只改日期或备注时，不替它编出原币
  const receipt = received(clean) && !clean.receipt && !['amount', 'gross', 'tax', 'fxRate', 'currency'].some((key) => has(values, key)) ? null : { currency, gross, tax, net, fxRate, fxFrom, taxFrom, estimated };
  return { action: received(clean) ? 'edit' : 'confirm', next: { ...base, receivedDate: now.date, netCny: now.netCny, receiptStatus: 'received', confidence: 'confirmed', confirmed: true, note: now.note, ...(receipt ? { receipt } : {}) } };
}

function readChange(snapshot, given, { today, now, op }) {
  const list = rows(snapshot.revisions);
  const stamp = stampAfter(now, list);
  let intent = given;
  if (intent.kind === 'payout') {
    const { next, existing, values } = readPayout(intent.values, { today, stamp, op });
    if (next) return { action: 'add', id: payoutKey(next), raw: null, clean: null, next, stamp };
    // 就是账上待收的那一次，直接确认它
    intent = { kind: 'receipt', id: existing, values };
  }
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    if (!canUndo(list, past)) stop('later-change', { family: FAMILY });
    const [raw, clean] = [rawOf(snapshot, past.recordId), entryOf(past.recordId)];
    // 账上那条还是当时改成的样子才能撤
    if (past.after ? !raw || !sameRecord(raw, past.after) : raw && received(raw)) stop('later-change', { family: FAMILY });
    const next = past.before ? { ...past.before, updatedAt: stamp } : null;
    // 没到账的不占现金，只有放回去的是已到账的才要算
    const back = state.currentCashCny !== null && received(next) ? trackedBack(list, past, { family: FAMILY, now: received(clean) ? { item: clean } : null, next: { kind: FAMILY, item: CLEAN[FAMILY](next) } }) : undefined;
    const tracked = received(next) || received(clean) ? back : 0;
    return { action: 'undo', undoes: past.id, id: past.recordId, raw, clean, next, past, tracked, stamp };
  }
  const { id } = intent;
  const [raw, clean] = [rawOf(snapshot, id), entryOf(id)];
  if (!clean) stop('gone');
  // 打开表单以后，后台结算把这条公告存进了账本，内容还是程序算的，不算别处改过（H3）
  const filed = intent.seen === 'auto' && raw && !received(raw) && !touched(raw);
  if (intent.seen !== undefined && !filed && intent.seen !== payoutSeen(snapshot, id)) stop('changed-elsewhere');
  if (intent.kind === 'remove') return { action: 'remove', id, raw, clean, next: null, stamp };
  const { action, next } = change(snapshot, intent, { today, stamp });
  const follows = action === 'edit' && followsDate(list, FAMILY, { ...clean, id });
  return { action, id, raw, clean, next, stamp, tracked: follows ? byDate(FAMILY, CLEAN[FAMILY](next)) : undefined };
}

const yearOf = (item) => Number((getLedgerCalendarDate(item).date || item.exDate).slice(0, 4));
const blank = (value) => value === undefined || value === null || value === '';
/* 原来有、现在特意空着的几项。凭据里的写成 receipt/tax 这样 */
const cleared = (from, to) => Object.keys(from).flatMap((key) => (blank(from[key]) ? [] : blank(to[key]) ? [key] : key === 'receipt' ? Object.keys(from.receipt).filter((part) => !blank(from.receipt[part]) && blank(to.receipt[part])).map((part) => `receipt/${part}`) : []));

export function buildReceipt(snapshot, intent, options) {
  const { today } = options;
  const { action, undoes, id, raw, clean, next: wanted, past, tracked, stamp } = readChange(snapshot, intent, options);
  const next = wanted && CLEAN[FAMILY](wanted);
  const lead = next || clean || CLEAN[FAMILY](past.after || past.before);
  const name = dividendIgnoreKey(lead.sourceId);
  const years = [...new Set([clean, next].filter(received).map(yearOf))].sort();
  const scope = { today, dividendYears: years.length ? years : [yearOf(lead)] };
  const before = measure(scope);
  const [cashOn, base, trackedBefore] = [state.currentCashCny === null ? null : state.currentCashAsOfDate, cashBase(), trackedNow(FAMILY, clean)];
  const removes = []; const restores = []; const others = [];
  const result = { ...snapshot };

  moveCash(FAMILY, clean, next, tracked);
  const record = wanted && { ...wanted, ...(received(next) && !blank(next.cashTrackedCny) ? { cashTrackedCny: next.cashTrackedCny } : {}) };
  let ledger = rows(snapshot.dividendLedger).filter((item) => item !== raw);
  if (record) ledger = [...ledger, record];

  /* 删除：留下标记，以后结算不再长出来。标记按公司和除权日认，同一天另有一笔（比如特别股息）的，把那一笔单独留住。
     撤销时照着当时记下的退回去 */
  const [ignored, tombs] = [rows(snapshot.dividendLedgerIgnored), rows(snapshot.dividendLedgerTombstones)];
  const own = (mark) => String(mark?.sourceId ?? mark) === lead.sourceId;
  const mark = (from, to) => {
    // 手动补录、数据源也还没收录的，删掉只留下记号，以后真有这次派息时照常列出来
    result.dividendLedgerIgnored = [...ignored.filter((item) => !own(item)), ...(to && !to.manual ? [lead.sourceId] : [])];
    result.dividendLedgerTombstones = [...tombs.filter((item) => !own(item)), ...(to ? [to] : [])];
    others.push({ family: 'dividendMarks', id, before: from, after: to });
    if (!to) restores.push(`${FAMILY}|${lead.sourceId}`);
  };
  const swapRow = (key, to) => {
    const from = ledger.find((item) => payoutKey(item) === key) || null;
    ledger = [...ledger.filter((item) => item !== from), ...(to ? [to] : [])];
    others.push({ family: 'dividendRow', id: key, before: from, after: to });
    if (!to) removes.push(`${FAMILY}|${dividendIgnoreKey(key)}|`);
    else if (from) cleared(from, to).forEach((field) => removes.push(`${FAMILY}|${dividendIgnoreKey(key)}|${field}`));
  };
  const marked = tombs.find(own) || (ignored.some(own) ? { sourceId: lead.sourceId, incomeDate: '' } : null);
  if (action === 'remove') {
    normalizeEconomicDividendEntries(state.dividendLedger).filter((item) => !received(item) && item.confidence !== 'manual' && payoutKey(item) !== id && dividendIgnoreKey(item.sourceId) === name)
      .forEach((item) => { const key = payoutKey(item); swapRow(key, { ...(rawOf(snapshot, key) || item), netCny: item.netCny, ...(item.confidence === 'manual' ? {} : { autoAmount: true }), confidence: 'manual', updatedAt: stamp }); });
    mark(marked, { sourceId: lead.sourceId, incomeDate: getLedgerCalendarDate(clean).date, ...(clean.sameAs ? { sameAs: clean.sameAs } : {}), ...(clean.kind ? { kind: clean.kind } : {}), ...(clean.manualEntry && !clean.sameAs?.length ? { manual: true } : {}) });
  } else if (past) {
    rows(past.others).forEach((item) => {
      if (item.family === 'dividendMarks') mark(marked, item.before);
      if (item.family === 'dividendRow') { const there = ledger.find((one) => payoutKey(one) === item.id); if (there && item.after && sameRecord(there, item.after)) swapRow(item.id, item.before); else if (!there && !item.after) swapRow(item.id, item.before); }
    });
  }
  result.dividendLedger = ledger.sort((left, right) => `${left?.exDate}|${left?.symbol}`.localeCompare(`${right?.exDate}|${right?.symbol}`));
  // 特意去掉的几项要说明，存储层才不当成丢失
  if (raw && !record) removes.push(`${FAMILY}|${name}|`);
  if (raw && record) cleared(raw, record).forEach((key) => removes.push(`${FAMILY}|${name}|${key}`));
  if (state.currentCashCny !== null) { result.currentCashCny = state.currentCashCny; result.currentCashAsOfDate = state.currentCashAsOfDate; }

  /* 往年归档里的实收来自台账。那一年最后一笔也移走后，归档不能还留着旧数 */
  const left = new Set(result.dividendLedger.map((item) => CLEAN[FAMILY](item)).filter(Boolean).map(yearOf));
  const emptied = [clean].filter(received).map(yearOf).filter((year) => !left.has(year));
  if (emptied.length && Array.isArray(snapshot.yearlyArchives)) result.yearlyArchives = snapshot.yearlyArchives.map((item) => (emptied.includes(Number(item?.year)) && !blank(item.dividendCny) ? { ...item, dividendCny: 0 } : item));

  const moved = received(next) ? next : received(clean) ? clean : null;
  return {
    snapshot: result, removes, restores, before, year: 0, symbols: [], family: FAMILY, dividends: { changes: [], kept: [] }, scope,
    receipt: { action, symbol: lead.symbol, dueYear: Number(dueOn(lead).slice(0, 4)), date: received(next) ? next.receivedDate : next ? dueOn(next) : '', netCny: next ? next.netCny : 0, ...(moved?.receipt && moved.receipt.currency !== 'CNY' ? { currency: moved.receipt.currency, native: moved.receipt.net } : {}) },
    revision: {
      id: `rv_${options.op}`, at: stamp, action, ...(undoes ? { undoes } : {}), family: FAMILY, recordId: id, date: received(next) ? next.receivedDate : dueOn(lead),
      // 账上还没有、按公告算出来的派息，删掉时留个底，撤销才放得回来
      before: raw || (action === 'remove' ? clean : null), after: record, tracked: { before: trackedBefore, after: received(next) ? safeNumber(next.cashTrackedCny, 0) : 0 }, cashOn, cashBase: base, others
    }
  };
}
