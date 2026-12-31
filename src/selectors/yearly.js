/* 年度回填（G2）：某一年手填了哪几项、各是什么时候按什么填的。只读，不另存一份。
   期初净资产就是上一年的年末数，存在上一年里，两处永远是同一个数。
   每一项的来历从修订里找：最后一次把它改成现在这个数的是哪次。旧版里填的没有修订，只说是手填。 */
const rows = (value) => (Array.isArray(value) ? value : []);
/* 记录里的字段。年末净资产、净入金、实收股息、收益、收益率、股息率 */
export const YEARLY_FIELDS = ['yearEndNetCny', 'netInflowCny', 'dividendCny', 'capitalReturnCny', 'capitalReturnRate', 'dividendYieldRate'];
export const YEARLY_NAMES = { yearEndNetCny: '年末净资产', netInflowCny: '净入金', dividendCny: '实收股息', capitalReturnCny: '年度收益', capitalReturnRate: '收益率', dividendYieldRate: '股息率' };
export const factOf = (record, field) => { const value = record?.[field]; if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value); return value === undefined || value === null || value === '' ? null : value; };
/* 同一年有两条的，和计算时一样用后面那条 */
export const yearlyRow = (snapshot, year) => rows(snapshot?.yearlyManual).findLast((item) => String(item?.year ?? '').trim() === String(year)) || null;

/* 某一年的某一项被改过的每一次，先后排好。via 是在哪一年的表单里改的 */
export function changesOf(revisions, year, field) {
  return rows(revisions).filter((item) => item?.family === 'yearlyManual').flatMap((item) => {
    const sides = item.recordId === String(year) ? item : rows(item.others).find((one) => one.family === 'yearlyManual' && one.id === String(year));
    const [before, after] = [factOf(sides?.before, field), factOf(sides?.after, field)];
    return !sides || before === after ? [] : [{ before, after, via: item.recordId, at: item.at }];
  });
}
/* 这一年的表单把上一年的年末数改成现在这样，在那以前是多少。不是它改的给 undefined */
export function openingBefore(revisions, year, now) {
  const list = changesOf(revisions, year - 1, 'yearEndNetCny');
  if (!list.length || list.at(-1).after !== now || list.at(-1).via !== String(year)) return undefined;
  let at = list.length - 1;
  while (at > 0 && list[at - 1].via === String(year)) at -= 1;
  return list[at].before;
}

/* 每一年手填了什么 */
export function yearlyEntries(snapshot) {
  const basisOf = (record) => String(record?.basis ?? '').trim();
  return rows(snapshot?.yearlyManual).filter((item) => Number(item?.year) > 0).map((item) => {
    const year = Number(item.year);
    const basis = basisOf(item);
    // 旧版填的数没有依据。后来专门补写了依据、没有同时改数的，才算是说它的
    const noted = rows(snapshot.revisions).some((one) => one?.family === 'yearlyManual' && one.recordId === String(year) && basisOf(one.after) === basis && basisOf(one.before) !== basis && YEARLY_FIELDS.every((field) => factOf(one.before, field) === factOf(one.after, field)));
    const fields = YEARLY_FIELDS.filter((field) => factOf(item, field) !== null).map((field) => {
      const last = changesOf(snapshot.revisions, year, field).at(-1);
      const own = last && last.after === factOf(item, field) ? last : null;
      return { field, at: own?.at || '', via: own ? Number(own.via) : year, basis: own ? basisOf(yearlyRow(snapshot, own.via)) || basis : noted ? basis : '' };
    });
    return { year, basis, fields };
  });
}
export const sourceIn = (view, year, field) => view.yearly.find((item) => item.year === year)?.fields.find((item) => item.field === field) || null;

/* 没指明要填哪一年时，先给最该补的：最近一个算不出收益的年份，都算得出就再往前一年 */
export function yearToFill({ returns, today }) {
  const last = Number(today.slice(0, 4)) - 1;
  const done = new Set(returns.years.filter((item) => item.gainCny !== null || item.rate !== null).map((item) => item.year));
  let year = last;
  while (done.has(year)) year -= 1;
  return year;
}
