/* 年度回填（G2）：补录、更正、清空、删除一年的合计数。
   只动 yearlyManual 里的几项，不生成快照、持仓、流水，也不碰归档。清空一项就回到自动推算，填 0 就是 0。
   期初净资产写成上一年的年末数。删掉这一年时，由它填进去的那个数也退回原来的样子。
   撤销只退回当时改过的几项，别处后来填的不受影响。 */
import { roundMoney } from '../utils.js';
import { YEARLY_FIELDS, factOf, openingBefore, yearlyRow } from '../selectors/yearly.js';
import { amount, canUndo, rows, seenOf, stampAfter, stop, text } from './basis.js';

const FAMILY = 'yearlyManual';
const EARLIEST = 1990;
const END = 'yearEndNetCny';
/* 表单里的名字 → 记录里的字段。rate 填的是百分数 */
const INPUTS = { endNet: [END], inflow: ['netInflowCny'], dividend: ['dividendCny', { min: 0 }], gain: ['capitalReturnCny'], rate: ['capitalReturnRate', { percent: true, min: -100 }], yieldRate: ['dividendYieldRate', { percent: true, min: 0 }] };
const KEPT = [...YEARLY_FIELDS, 'basis'];
const empty = (value) => !String(value ?? '').trim();
const valueOf = (record, field) => (field === 'basis' ? String(record?.basis ?? '').trim() || null : factOf(record, field));
const blank = (record) => YEARLY_FIELDS.every((field) => valueOf(record, field) === null);
const differ = (from, to, fields = KEPT) => fields.filter((field) => valueOf(from, field) !== valueOf(to, field));

function read(values, key, { min = -1e12, percent = false } = {}) {
  if (empty(values[key])) return null;
  // 从别处粘贴来的负号常是数学符号
  const value = amount({ [key]: String(values[key]).replace('−', '-') }, key, { min, open: false });
  // 百分数存成小数，除不尽的尾巴不要
  return percent ? Number((value / 100).toFixed(10)) : roundMoney(value);
}
/* 填的几项放到记录上。没动过的照原样 */
function apply(record, values) {
  const next = { ...record };
  Object.entries(INPUTS).forEach(([key, [field, rule]]) => { if (values[key] !== undefined) next[field] = read(values, key, rule); });
  if (values.basis !== undefined) { if (empty(values.basis)) delete next.basis; else next.basis = String(values.basis).trim(); }
  return next;
}
/* 填的内容和已经存下的那次一样吗 */
export function yearlyContent(values, record, revision) {
  const opening = revision && rows(revision.others).find((item) => item.family === FAMILY);
  try {
    return !differ(record, apply(record, values)).length && (values.startNet === undefined || !opening || read(values, 'startNet') === valueOf(opening.after, END));
  } catch (error) { if (error.detail) return false; throw error; }
}
/* 表单上每一项现在该显示什么 */
export function shownYearly(snapshot, year) {
  const [own, before] = [yearlyRow(snapshot, year), yearlyRow(snapshot, year - 1)];
  const show = (value) => (value === null ? '' : String(value));
  return { startNet: show(valueOf(before, END)), basis: valueOf(own, 'basis') || '', ...Object.fromEntries(Object.entries(INPUTS).map(([key, [field, rule]]) => { const value = valueOf(own, field); return [key, value === null || !rule?.percent ? show(value) : String(Number((value * 100).toFixed(8)))]; })) };
}

/* 把某几项退回 before 的样子。现在的数已经不是当时改成的，给 null */
function takeBack(raw, { before, after }) {
  const fields = differ(before, after);
  if (differ(raw, after, fields).length) return null;
  const next = raw ? { ...raw } : { ...(before || after), ...Object.fromEntries(YEARLY_FIELDS.map((field) => [field, null])) };
  if (!raw) delete next.basis;
  fields.forEach((field) => { const value = valueOf(before, field); if (value === null && field === 'basis') delete next.basis; else next[field] = value; });
  return next;
}
/* 这次改动现在还能不能直接退回去。上一年的表单也可能改过这一年，光看修订的先后不够 */
export const yearlyUndoable = (snapshot, past) => takeBack(yearlyRow(snapshot, past.recordId), past) !== null;

function changed(snapshot, intent, today) {
  const list = rows(snapshot.revisions);
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    const year = Number(past.recordId);
    const raw = yearlyRow(snapshot, year);
    const next = canUndo(list, past) ? takeBack(raw, past) : null;
    if (!next) stop('later-change', { family: FAMILY });
    const opening = rows(past.others).find((item) => item.family === FAMILY);
    const now = yearlyRow(snapshot, year - 1);
    // 上一年的年末数后来在别处改过的，留着新的
    return { action: 'undo', past, year, raw, next, prior: now, opened: opening ? takeBack(now, opening) || now : now };
  }
  const year = Number(intent.id);
  const raw = yearlyRow(snapshot, year);
  const prior = yearlyRow(snapshot, year - 1);
  if (intent.kind === 'remove') {
    if (!raw) stop('gone');
    if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
    const was = openingBefore(list, year, valueOf(prior, END));
    return { action: 'remove', year, raw, next: null, prior, opened: prior && was !== undefined ? { ...prior, [END]: was } : prior };
  }
  if (!Number.isInteger(year) || year < EARLIEST) stop('too-old', { field: 'year' });
  if (year > Number(today.slice(0, 4))) stop('future', { field: 'year' });
  if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
  const { values } = intent;
  const fresh = { year, ...Object.fromEntries(YEARLY_FIELDS.map((field) => [field, null])), source: 'manual' };
  const next = apply(raw || fresh, values);
  const start = values.startNet === undefined ? valueOf(prior, END) : read(values, 'startNet');
  const basis = valueOf(next, 'basis');
  const opened = start === valueOf(prior, END) ? prior : { ...(prior || { ...fresh, year: year - 1, ...(basis ? { basis } : {}) }), [END]: start };
  if (!differ(raw, next).length && opened === prior) stop('unchanged');
  // 只写了依据、一个数都没填
  if (!raw && blank(next) && opened === prior) stop('blank', { field: 'endNet' });
  return { action: raw ? 'edit' : 'add', year, raw, next, prior, opened };
}

export function buildYearly(snapshot, intent, { today, now, op, figures }) {
  const list = rows(snapshot.revisions);
  const stamp = stampAfter(now, list);
  const { action, past, year, raw, next, prior, opened } = changed(snapshot, intent, today);
  const removes = [];
  let kept = rows(snapshot[FAMILY]);
  /* 换上新的一份。一项都不剩的整条去掉；有意清空的写明，存储层才不当成丢失 */
  const put = (id, from, to) => {
    if (!differ(from, to).length && Boolean(from) === Boolean(to)) return from;
    const record = blank(to) ? null : { ...to, ...(from || to.createdAt ? {} : { createdAt: stamp }), updatedAt: stamp };
    if (from && !record) removes.push(`${FAMILY}|${id}|`);
    else if (from) KEPT.filter((field) => valueOf(from, field) !== null && valueOf(record, field) === null).forEach((field) => removes.push(`${FAMILY}|${id}|${field}`));
    kept = from ? kept.flatMap((item) => (item === from ? (record ? [record] : []) : [item])) : record ? [...kept, record] : kept;
    return record;
  };
  const after = put(year, raw, next);
  const start = put(year - 1, prior, opened);
  kept = [...kept].sort((left, right) => Number(right?.year) - Number(left?.year));
  const moved = start !== prior;
  // 清空到一项不剩，就是删掉了
  const done = action === 'edit' && !after ? 'remove' : action;
  return {
    snapshot: { ...snapshot, [FAMILY]: kept }, removes, restores: [], before: { cashCny: null, figures: figures(snapshot) }, year, symbols: [], family: FAMILY, dividends: { changes: [], kept: [] }, scope: {}, still: true,
    revision: {
      id: `rv_${op}`, at: stamp, action: done, ...(past ? { undoes: past.id } : {}), family: FAMILY, recordId: String(year), date: `${year}-12-31`, before: raw, after,
      tracked: { before: 0, after: 0 }, cashOn: null, cashBase: null, others: moved ? [{ family: FAMILY, id: String(year - 1), before: prior, after: start }] : []
    }
  };
}

/* 前后各是多少：这一年的全部，别的年份只写会变的，再加上记录以来的合计 */
const SHOWN = ['startNetCny', 'endNetCny', 'netInflowCny', 'gainCny', 'rate', 'dividendCny', 'otherCny'];
export function yearlyEffect(year, before, after) {
  const of = (returns, one) => returns.years.find((item) => item.year === one) || {};
  const pair = (left, right, keys) => Object.fromEntries(keys.map((key) => [key, [left?.[key] ?? null, right?.[key] ?? null]]));
  const own = pair(of(before, year), of(after, year), SHOWN);
  const others = [...new Set([...before.years, ...after.years].map((item) => item.year))].filter((one) => one !== year).sort((left, right) => right - left)
    .map((one) => ({ year: one, ...pair(of(before, one), of(after, one), ['gainCny', 'rate']) })).filter((item) => ['gainCny', 'rate'].some((key) => text(item[key][0]) !== text(item[key][1])));
  return { year, ...own, others, life: pair(before.life, after.life, ['annual', 'rate', 'gainCny', 'from']) };
}
