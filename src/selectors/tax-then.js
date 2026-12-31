/* 长期复盘估股息用的税率（J6-02）：只看期限那天为止账上是怎么设的，后来改的、清空的都不回头影响。
   依次看：那天以后没再动过的持仓原文，那天以前最近的一次修订，那天以前最近的每日快照。
   都没有的，把后来的设置和快照按日期比，给出最早留下的那个，并说明是后来的，由取用的一方先看那时实扣过的税。日常的收息、现金和持仓不经过这里。 */
import { formatLocalDate, normalizeSymbol, parsePercentOverride } from '../utils.js';

const rows = (value) => (Array.isArray(value) ? value : []);
const dayOf = (at) => (Number.isNaN(Date.parse(at || '')) ? '' : formatLocalDate(new Date(at)));
/* 持仓上填的税率，百分数。没填是空的 */
const setOn = (record) => String(record?.taxRateOverride ?? record?.taxRate ?? '').trim();
const share = (value) => (parsePercentOverride(value) ?? 0) / 100;

export function taxHistory({ holdings, revisions, dailySnapshots }) {
  const books = new Map();
  function bookOf(symbol) {
    if (books.has(symbol)) return books.get(symbol);
    const mine = (item) => normalizeSymbol(item?.symbol) === symbol;
    // 改持仓的，和记买卖时顺带新建、撤掉、改归仓的
    const turns = rows(revisions).flatMap((item) => [{ ...item, id: item?.recordId }, ...rows(item?.others)].map(({ family, id, before, after }) => ({ family, id, before, after, at: String(item.at || ''), day: dayOf(item.at) })))
      .filter((item) => item.family === 'holdings' && item.day && normalizeSymbol(item.id) === symbol).sort((left, right) => left.at.localeCompare(right.at));
    // 旧快照里没有税率这一项的，不能当成零
    const shots = rows(dailySnapshots).map((item) => ({ date: String(item?.date || ''), rate: rows(item?.holdings).find(mine)?.taxRate })).filter((item) => item.date && Number.isFinite(item.rate)).sort((left, right) => left.date.localeCompare(right.date));
    const book = { now: rows(holdings).find(mine), turns, shots }; books.set(symbol, book);
    return book;
  }
  /* 那天过完时设的税率。sure：有那时的记录。没有的，later 写明后来最早留下的是哪天的、从哪里来；设置没记日期的两样都没有 */
  return (symbol, until) => {
    const { now, turns, shots } = bookOf(symbol);
    const [past, next] = [turns.findLast((item) => item.day <= until), turns.find((item) => item.day > until)];
    const record = next ? next.before : now; const touched = dayOf(record?.updatedAt);
    if (touched && touched <= until) return { value: setOn(record), sure: true, later: null };
    const shot = shots.findLast((item) => item.date <= until);
    if (past && (!shot || past.day >= shot.date)) return { value: setOn(past.after || past.before), sure: true, later: null };
    // 快照只记了几成，零可能是没填。和持仓上的一致就照持仓上的
    const read = ({ rate }) => (Math.abs(rate - share(setOn(record))) < 1e-9 ? setOn(record) : rate > 0 ? String(Number((rate * 100).toFixed(6))) : '');
    if (shot) return { value: read(shot), sure: true, later: null };
    // 走到这里的快照都是后来的。设置和快照谁早用谁。同一天的看快照，数不一样说明它记的是改之前的；已经有修订的那天起，快照记的是改之后的
    const after = shots.find((item) => !next || item.date < next.day);
    if (after && !(touched && touched < after.date)) return { value: read(after), sure: false, later: { on: after.date, from: 'day' } };
    return { value: setOn(record), sure: false, later: touched ? { on: touched, from: 'set' } : null };
  };
}
