/* 第一次接上云端，两边没有共同的一份（K1-1）。
   旧账在云端集中对过一次账，这台设备还是对账以前的样子时，费用、到账日和现金会有几十处不同。一处一处选没有意义：
   只是云端更正过的，预览一遍、一次采用；这台设备后来也改过的、一边删了的、像是重复的、合起来卖超的，仍然一处一处由用户定。
   时间只用来把可疑的挑出来单独问，不用来决定听谁的。这里只算，不写。 */
import { FAMILIES, byHand, differing, indexed, mergeBooks } from './merge.js';
import { rows } from './basis.js';

const PLAIN = ['trades', 'cashFlows', 'ipoRounds', 'dividendLedger', 'holdings', 'yearlyManual'];
const ROUNDS = 6; // 有的要前面选完才看得出来
const timeOf = (item) => Date.parse(item?.updatedAt || item?.createdAt || '') || 0;

/* 这台设备上改过、云端没见过的有哪些 */
function touchedHere(mine, theirs) {
  const known = new Set(rows(theirs.revisions).map(({ id }) => id));
  return new Set(rows(mine.revisions).filter(({ id }) => !known.has(id)).flatMap((item) => [`${item.family}|${item.recordId}`, ...rows(item.others).map((one) => `${one.family}|${one.id}`)]));
}
/* 哪几处只是云端更正过：calm。其余的要单独选 */
export function sortOut(conflicts, mine, theirs) {
  const touched = touchedHere(mine, theirs);
  const calm = (item) => {
    if (item.kind === 'cash') return !touched.has('account|cash') && item.theirs.amountCny !== null && String(item.mine.date || '') <= String(item.theirs.date || '');
    if (item.kind === 'debt') return !touched.has('account|liability');
    return item.kind === 'record' && PLAIN.includes(item.family) && item.key === `${item.family}|${item.id}` && !touched.has(item.key) && timeOf(item.mine) <= timeOf(item.theirs);
  };
  return conflicts.map((item) => ({ ...item, calm: calm(item) }));
}

/* 用户选的时候看到的是什么（K1-03）。选择和两边的内容绑在一起，有一边变了就不算数，不能套到新的内容上。
   修改时间不看，余额和负债没有编号，还要看是哪一次定的。字段先后不影响 */
const ordered = (value) => (Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).filter((name) => name !== 'updatedAt').sort().map((name) => [name, ordered(value[name])])) : value);
const faceOf = ({ kind, single, split, mine, theirs, next, legs, at }) => JSON.stringify(ordered({ kind, single, split, mine, theirs, next, legs, at: ['cash', 'debt'].includes(kind) ? at : null }));
/* 记下一处的选择。again 是这一处变过、撤掉过先前的选择，以后都要用户自己选 */
export const choose = (picks, item, side) => ({ ...picks, [item.key]: { side, face: faceOf(item), again: picks?.[item.key]?.again === true } });
/* 这一处现在算数的选择。看过以后变了的当场撤掉，又变回去也要重新选 */
export function chosen(picks, item) {
  const had = picks?.[item.key];
  if (had?.side && had.face !== faceOf(item)) Object.assign(had, { side: '', again: true });
  return had?.side || '';
}
export const askAgain = (picks, item) => { chosen(picks, item); return picks?.[item.key]?.again === true; };

/* 先照这台设备的算：两笔很像的都留着，别的留这台设备的 */
const waiting = (item) => (item.kind === 'twin' && !item.single ? 'both' : 'mine');
/* 预演一次采用。picks 是用户已经选了的，pickOf 按每一处的内容给出选了哪边。
   asks 是要单独选的（含前面选完才露出来的），open 是其中还没选的，after 是采用以后的账，还没选的先照这台设备的算 */
export function rehearse({ mine, theirs, conflicts, picks = {}, pickOf = (item) => picks[item.key], env }) {
  const asks = conflicts.filter((item) => !item.calm);
  const settled = {}; const choices = Object.fromEntries(conflicts.filter((item) => item.calm).map((item) => [item.key, pickOf(item) || 'theirs']));
  const answer = (list) => list.forEach((item) => { const side = pickOf(item); if (side) settled[item.key] = side; choices[item.key] = side || waiting(item); });
  answer(asks);
  const late = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const made = mergeBooks(null, mine, theirs, { ...env, choices, from: 'cloud' });
    if (made.snapshot) return { after: made.snapshot, outdated: made.outdated, asks, late, open: asks.filter((item) => !settled[item.key]), choices };
    const fresh = rows(made.conflicts).filter((item) => !(item.key in choices));
    if (!fresh.length) break;
    fresh.forEach((item) => { item.calm = false; });
    asks.push(...fresh); late.push(...fresh); answer(fresh);
  }
  return { after: null, outdated: [], asks, late, open: asks.filter((item) => !settled[item.key]), choices };
}

/* 采用以后和这台设备现在的比，到底动了哪些。直接拿结果来比，不靠前面怎么分的类。
   changed 改了内容，added 云端补进来，kept 只有这台设备有、会留下，gone 会去掉。程序估的派息隔天就重算，不列 */
export function scopeOf(mine, theirs, after) {
  const found = { changed: [], added: [], kept: [], gone: [] };
  for (const family of FAMILIES) {
    const [own, cloud, next] = [mine, theirs, after].map((book) => indexed(book, family));
    const counts = (...items) => family !== 'dividendLedger' || items.some(byHand);
    for (const [id, item] of next) {
      const before = own.get(id);
      if (!before) { if (counts(item)) found.added.push({ family, id, item }); continue; }
      const fields = differing(family, before, item);
      if (fields.length && counts(before, item)) found.changed.push({ family, id, before, item, fields });
      if (!cloud.has(id) && counts(item)) found.kept.push({ family, id, item });
    }
    for (const [id, item] of own) if (!next.has(id) && counts(item)) found.gone.push({ family, id, item });
  }
  return found;
}
