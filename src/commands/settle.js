/* 后台结算一份新账本（H3）。没打开应用的日子，由定时任务来记当天的净资产。
   载入、行情和派息的规则与打开账本是同一套，所以结算前后页面上的数一样。
   只补过了那天就补不回来的：当天的快照、当年的持仓、新公告的派息和公告后来补上的派付日。
   公告更正或撤回了的，原文留着，只标上 gone，并记下是哪天的行情说的。以后断网或拿到更旧的行情，都不会倒回去（H3-01、H3-02）。
   记录、余额、修订历史、往年归档和用户定下的派息，一个字都不动。归档打开时由记录现算，存一份反而会过时。 */
import { state } from '../state.js';
import { formatLocalDate, sanitizeDividendLedgerEntry } from '../utils.js';
import { withLedger } from '../selectors/read-model.js';
import { isGone, touched } from '../selectors/arrivals.js';
import { guessed } from '../selectors/dividends.js';
import { lostFrom, newProblems } from '../storage/ledger-check.js';
import { versionState } from '../storage/snapshot.js';
import { payoutKey, rows } from './basis.js';
import { sameContent } from './merge.js';
import { keepToday, todayRows } from './plan.js';

const NOTICE = ['payDate', 'eventSource', 'kind'];
const LINKS = ['sameAs', 'apart'];
const text = (value) => JSON.stringify(value ?? '');
/* 程序估的，用户没有动过 */
const estimated = (item) => item.confirmed !== true && !touched(item);

export function settleBook(snapshot, { market = null, today = new Date() } = {}) {
  const status = versionState(snapshot);
  if (status !== 'ok') throw new Error(status === 'future' ? '账本由更新的版本保存，这个版本不能结算' : '账本读不出来，没有结算');
  const day = formatLocalDate(today);
  const { history, waiting, notices } = withLedger(snapshot, { market, today }, (feed) => ({
    notices: feed.notices, history: todayRows(snapshot, day, feed), waiting: state.dividendLedger.filter((item) => estimated(item) && !guessed(item, state.positionOpeningDate))
  }));

  const now = new Map(waiting.map((item) => [payoutKey(item), item]));
  let updated = 0;
  const kept = rows(snapshot.dividendLedger).map((raw) => {
    const key = payoutKey(raw);
    const [clean, next] = [sanitizeDividendLedgerEntry(raw), now.get(key)];
    now.delete(key);
    if (!clean || !estimated(clean) || guessed(clean, snapshot.positionOpeningDate)) return raw;
    const stamp = new Date().toISOString();
    const linked = Object.fromEntries(LINKS.map((field) => [field, [...new Set([...rows(clean[field]), ...rows(next?.[field]), ...(field === 'sameAs' ? notices.links.get(key) || [] : [])])]]).filter(([field, list]) => list.length > rows(clean[field]).length));
    if (!next) {
      const over = !isGone(clean) && notices.gone.get(key);
      if (over) updated += 1;
      return over ? { ...raw, ...linked, gone: true, noticedAt: over, updatedAt: stamp } : Object.keys(linked).length ? { ...raw, ...linked } : raw;
    }
    // 撤回以后又公告的，按现在的持股重新算
    if (isGone(clean)) { updated += 1; return { ...raw, ...next, ...linked, id: raw.id, createdAt: raw.createdAt, gone: false }; }
    const fields = NOTICE.filter((field) => next[field] && text(next[field]) !== text(clean[field]));
    if (fields.length) updated += 1;
    const seen = next.noticedAt && next.noticedAt !== raw.noticedAt ? { noticedAt: next.noticedAt } : {};
    if (!fields.length && !Object.keys(linked).length && !Object.keys(seen).length) return raw;
    // 只多了依据的，不算改过
    return { ...raw, ...linked, ...seen, ...Object.fromEntries(fields.map((field) => [field, next[field]])), ...(fields.length ? { updatedAt: stamp } : {}) };
  });
  const added = [...now.values()];
  const dividendLedger = !Array.isArray(snapshot.dividendLedger) && !added.length ? snapshot.dividendLedger : added.length ? [...kept, ...added].sort((left, right) => `${left?.exDate}|${left?.symbol}`.localeCompare(`${right?.exDate}|${right?.symbol}`)) : kept;
  const result = { ...snapshot, ...keepToday(snapshot, history), dividendLedger };

  // 存之前再核对一遍：没有少东西，也没有多出新问题
  const rebuilds = [`dailySnapshots|${day}`, `yearlyHoldings|${day.slice(0, 4)}`];
  const problems = [...lostFrom(snapshot, result, { rebuilds }), ...newProblems(snapshot, result)];
  if (problems.length) throw new Error(`结算结果没有通过核对，没有保存：${[...new Set(problems.map(({ code, family }) => `${family}/${code}`))].join('、')}`);
  const changed = !sameContent(snapshot, result);
  return { snapshot: changed ? result : snapshot, changed, stats: { snapshotAdded: changed && Boolean(history.dailySnapshots) && text(rows(snapshot.dailySnapshots).find((item) => item?.date === day)) !== text(history.dailySnapshots), ledgerAdded: added.length, ledgerUpdated: updated } };
}
