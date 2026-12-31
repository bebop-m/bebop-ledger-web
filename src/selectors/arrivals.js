/* 股息什么时候到、到多少（E3）。只读内存里的账本，按已有的公告、持股、税率和汇率推算，不写任何东西。
   待收金额、核对时自动带出的数，用的是同一套，列表上写多少，点进去就是多少。 */
import { state } from '../state.js';
import { computeDividendCalendar, getEffectiveHoldingQuantityAtDate, getLedgerCalendarDate, getLedgerNetCny, getNormalizedDividendLedgerEntries } from '../compute.js';
import {
  addDaysToDateLabel, buildDividendSourceId, canonicalDividendSourceId, normalizeQuoteDividendEvent, parsePercentOverride, resolveEffectivePayDate, resolveFxRate, roundMoney, safeNumber
} from '../utils.js';
import { guessed } from './dividends.js';

const LATE_DAYS = 10; // 到账通常比派付日晚几天，超过这么久才来确认，多半是早就到了
const TRANSIT_DAYS = { HK: 3 }; // 港股派付日之后，券商一般还要几天才入账
const RATE_DAYS = 10; // 那天没有记下汇率时，最多往前找几天
const SAME_EVENT_DAYS = 10; // 数据源改过除权日的，相差不会太多
const SAME_EVENT_GAP = 0.2;

const daysApart = (left, right) => Math.round((Date.parse(left) - Date.parse(right)) / 86400000);
/* 程序为了留住一笔而标成手动的（autoAmount），金额仍由程序算 */
export const byHand = (entry) => entry.confidence === 'manual' && entry.autoAmount !== true;
/* 用户自己改过的，行情不能替他去掉 */
export const touched = (entry) => entry.confidence === 'manual' || entry.sharesSource === 'manual' || entry.payDateSource === 'manual';
export const dueOn = (entry) => resolveEffectivePayDate(entry.exDate, entry.payDate, entry.symbol).date || entry.exDate;

/* 估计哪天到的账：刚到派付日的算今天；过去很久、已经跨年，或那以后校准过现金的，算派付日 */
export function arrivalDay(entry, today) {
  const due = dueOn(entry);
  if (due > today) return today;
  if (daysApart(today, due) > LATE_DAYS || due.slice(0, 4) !== today.slice(0, 4)) return due;
  const calibrated = state.currentCashCny === null ? '' : state.currentCashAsOfDate;
  return calibrated && calibrated <= today && calibrated > addDaysToDateLabel(due, TRANSIT_DAYS[entry.symbol.split('.').pop()] || 0) ? due : today;
}

/* 某一天的汇率。每天的快照都记着当天的，没有那天的用前几天最近的，再没有就用现在的 */
export function rateOn(currency, date) {
  if (currency === 'CNY') return { value: 1, from: 'base' };
  const day = state.dailySnapshots.filter((item) => item.date <= date && daysApart(date, item.date) <= RATE_DAYS && safeNumber(item.rates?.[currency], 0) > 0).reduce((last, item) => (!last || item.date > last.date ? item : last), null);
  return day ? { value: safeNumber(day.rates[currency], 0), from: 'day', on: day.date } : { value: resolveFxRate(currency, state.rates), from: 'latest' };
}

/* 税率以持仓上现在填的为准；没填过的，看这家公司上次实扣的税；都没有才用除权时记下的 */
export function taxOf(entry, { holdings, dividendLedger } = state) {
  const set = parsePercentOverride(holdings.find((item) => item.symbol === entry.symbol)?.taxRateOverride);
  if (set !== null) return Math.min(1, Math.max(0, set / 100));
  const last = dividendLedger.filter((item) => item.symbol === entry.symbol && item.confirmed === true && item.receipt?.taxFrom === 'entered' && item.receipt.gross > 0 && item.exDate < entry.exDate).sort((left, right) => (left.exDate < right.exDate ? 1 : -1))[0];
  return last ? last.receipt.tax / last.receipt.gross : entry.taxRate;
}
/* 按某一天到账算，应该收多少。先按派息的币种算出到手的数，再折成人民币，和入账是同一个算法。
   手填过金额的，以手填的为准，它本来就是人民币 */
export function expectedOn(entry, date) {
  if (byHand(entry) || !(entry.amountPerShare > 0) || !(entry.shares > 0)) return { byHand: true, taxRate: entry.taxRate, fxRate: entry.fxRate, grossCny: entry.grossCny, netCny: getLedgerNetCny(entry) };
  const [taxRate, fxRate] = [taxOf(entry), rateOn(entry.currency, date).value];
  const gross = roundMoney(entry.amountPerShare * entry.shares);
  const net = roundMoney(gross * (1 - taxRate));
  return { byHand: false, taxRate, fxRate, gross, net, grossCny: roundMoney(gross * fxRate), netCny: roundMoney(net * fxRate) };
}
/* 收这家公司的股息习惯用什么币种：同一家的上一笔，再看同一市场的上一笔。没有先例就用派息的币种 */
export function usualCurrency(entry) {
  const market = entry.symbol.split('.').pop();
  const past = state.dividendLedger.filter((item) => item.confirmed === true && item.receipt?.currency && item.currency === entry.currency && item.symbol.split('.').pop() === market).sort((left, right) => (dueOn(left) < dueOn(right) ? 1 : -1));
  return (past.find((item) => item.symbol === entry.symbol) || past[0])?.receipt.currency || entry.currency;
}

/* ── 载入账本时整理一遍，只在内存里 ── */
const CNY_GAP = 0.02; // 派付日相同时，每股金额的精度修订不会超过这么多
const SAME_PAY_DAYS = 90;
const keyOf = (item) => canonicalDividendSourceId(item.sourceId || buildDividendSourceId(item));
const cnyOf = (item) => safeNumber(item.amountPerShare, 0) * resolveFxRate(item.currency, state.rates);

/* ── 哪一次行情说的（H3-01、H3-02）──
   后台结算时，待收的每一条都记下最近一次是由哪天的行情列出来的（noticedAt）。行情更正或撤回的，原文留着，标上 gone；
   行情把两条同时列出来过的，互相记下（apart），以后断网也不会当成同一次。
   比 noticedAt 旧的行情，不能让它们倒回去。用户确认过、手填过、改过期的不看这几项 */
const timeOf = (value) => Date.parse(value || '') || 0;
export const isGone = (item) => item.gone === true && item.confirmed !== true && !touched(item);
/* 结算以前先把标了 gone 的放到一边。更新的行情又列出来时，按现在的持股重新算一条 */
export function setAsideGone() {
  const known = state.dividendLedger;
  const gone = known.filter(isGone);
  if (gone.length) state.dividendLedger = known.filter((item) => !isGone(item));
  return { known: gone.length ? state.dividendLedger.slice() : known, gone };
}

/* 某只证券的行情列了哪些派息，是什么时候取的。没写明时间的，不能拿来否定账上的记录 */
function listing(symbol, updatedAt) {
  const quote = state.quotes[symbol];
  const events = (Array.isArray(quote?.dividends) ? quote.dividends : []).map((item) => normalizeQuoteDividendEvent(item, symbol)).filter((item) => item && item.amountPerShare > 0).map((item) => ({ ...item, key: keyOf(item) }));
  const times = [quote?.dividendUpdatedAt ?? updatedAt, updatedAt ?? quote?.dividendUpdatedAt].map((value) => Date.parse(value || ''));
  return { events, keys: new Set(events.map((item) => item.key)), since: events.map((item) => item.exDate).sort()[0] || '', at: times.some(Number.isNaN) ? 0 : Math.min(...times) };
}
/* 行情是在这条记录之后取的吗。比它早的行情里没有它，是还没收录，不是公告撤回了 */
const newerThan = ({ at }, item) => at > Math.max(Date.parse(item.exDate), timeOf(item.noticedAt) || timeOf(item.createdAt));

/* 行情里的这一条，是不是账上那一次派息改过以后的样子。
   每股和币种没变的，看派付日或除权日。金额也变了的，要派付日相同，或行情确实覆盖到那时却不再列出原来那次 */
function sameNotice(past, event, since) {
  if (past.kind && event.kind && past.kind !== event.kind) return false;
  const days = Math.abs(daysApart(past.exDate, event.exDate));
  const samePay = Boolean(event.payDate) && past.payDates.includes(event.payDate);
  if (past.currency === event.currency && Math.abs(past.amountPerShare - event.amountPerShare) < 1e-9) return days <= (samePay ? SAME_PAY_DAYS : SAME_EVENT_DAYS);
  const gap = Math.abs(cnyOf(past) - cnyOf(event)) / cnyOf(past);
  return days <= SAME_EVENT_DAYS && ((samePay && gap <= CNY_GAP) || (past.exDate >= since && gap <= SAME_EVENT_GAP));
}

const pastOf = (item) => ({ ...item, key: keyOf(item), payDates: [item.payDate, item.receivedDate].filter(Boolean), sameAs: item.sameAs || [] });
/* 两台设备各有一条，谁也没见过对方那条时，是不是同一次派息的两种写法。没有行情作证，只认派付日相同或每股没变的 */
export const alikeNotice = (left, right) => sameNotice(pastOf(left), right, '9999');

/* ── 手动补录的（F1）──
   用户只填了哪天到账、到账多少，不知道每股和除权日。数据源后来收录时，看到账日离派付日多远、
   到手的数和按持股算的税前差多少。税和手续费会让到手的少一些，汇率会差一点，都留出余量 */
const NET_RATIO = [0.68, 1.02];
const GROSS_GAP = 0.03;
const TOGETHER = 0.3; // 单独一笔和合着收都说得通时，差不多就算单独一笔
/* 到账日比派付日早几天、晚几天以内。没公布派付日的按各市场的习惯估，余量大一些，但不超过一个月派一次的间隔太多 */
const PAY_GAP = { known: [-5, 20], SH: [-2, 20], SZ: [-2, 20], HK: [-20, 40], US: [-10, 25] };
/* 一组公告（通常一条，同一天派两种的是两条）和这笔补录有多像。对不上给 null，越小越像 */
function likeness(entry, notices) {
  if (notices.some((item) => item.exDate > entry.receivedDate)) return null;
  const known = entry.exDateFrom === 'entered';
  if (known && Math.abs(daysApart(entry.exDate, notices[0].exDate)) > SAME_EVENT_DAYS) return null;
  // 同一天派两种的，派付日可能不同，每一种都要对得上
  const gaps = notices.map((item) => {
    const gap = daysApart(entry.receivedDate, resolveEffectivePayDate(item.exDate, item.payDate, item.symbol).date || item.exDate);
    const [soonest, latest] = PAY_GAP[item.payDate ? 'known' : item.symbol.split('.')[1]] || PAY_GAP.US;
    return known || (gap >= soonest && gap <= latest) ? Math.abs(gap) : null;
  });
  if (gaps.includes(null)) return null;
  const rate = (currency) => (currency === entry.receipt.currency ? entry.receipt.fxRate : rateOn(currency, entry.receivedDate).value);
  const gross = notices.reduce((sum, item) => sum + item.amountPerShare * (item.shares || getEffectiveHoldingQuantityAtDate(item.symbol, addDaysToDateLabel(item.exDate, -1)) || entry.shares) * rate(item.currency), 0);
  if (!(gross > 0)) return null;
  const set = parsePercentOverride(state.holdings.find((item) => item.symbol === entry.symbol)?.taxRateOverride);
  const taxed = entry.receipt.tax !== null && entry.receipt.tax !== undefined;
  const ratio = (taxed ? roundMoney(entry.receipt.gross * entry.receipt.fxRate) : entry.netCny) / gross;
  if (taxed ? Math.abs(ratio - 1) > GROSS_GAP : ratio < NET_RATIO[0] || ratio > NET_RATIO[1]) return null;
  // 金额换算后差不多的，收的币种对得上的更像
  const foreign = notices.some((item) => ![item.currency, usualCurrency(item)].includes(entry.receipt.currency));
  return Math.max(...gaps) / 10 + Math.abs(ratio - (taxed ? 1 : 1 - (set ?? 0) / 100)) * 10 + (notices.length - 1) * TOGETHER + (foreign ? 0.5 : 0);
}
/* 可能是哪几种收法：单独一笔，或同一天除权的几笔合着收 */
export function noticeGroups(notices) {
  const together = Object.values(Object.groupBy(notices, (item) => item.exDate)).filter((list) => list.length > 1).flatMap((list) => {
    const few = list.slice(0, 5);
    return Array.from({ length: 1 << few.length }, (_, mask) => few.filter((item, index) => mask & (1 << index))).filter((group) => group.length > 1);
  });
  return [...notices.map((item) => [item]), ...together];
}
/* 这笔补录最像哪一组，都不像给 null */
export function closestNotice(entry, groups) {
  return groups.map((group) => [likeness(entry, group), group]).filter(([score]) => score !== null).sort((left, right) => left[0] - right[0])[0]?.[1] || null;
}
/* 几笔补录和几次公告，从最像的一对配起，一次只配一笔 */
function pairManual(entries, noticesOf, taken) {
  const pairs = entries.flatMap((entry) => {
    const free = noticesOf(entry.symbol).filter((item) => !taken.has(item.key));
    return noticeGroups(free).map((group) => ({ entry, group, score: likeness(entry, group) })).filter((pair) => pair.score !== null);
  }).sort((left, right) => left.score - right.score);
  const matched = new Map();
  pairs.forEach(({ entry, group }) => {
    if (matched.has(entry) || group.some((item) => taken.has(item.key))) return;
    matched.set(entry, group.map((item) => item.key)); group.forEach((item) => taken.add(item.key));
  });
  return matched;
}

/* 删掉的那几次。删除标记只有代码和日期，派付日从标记和修订记录里找回 */
function removedOnes({ dividendLedgerTombstones, revisions }) {
  const kept = new Map((Array.isArray(dividendLedgerTombstones) ? dividendLedgerTombstones : []).map((item) => [String(item?.sourceId || ''), item]));
  const ids = new Set([...state.dividendLedgerIgnored, ...[...kept].filter(([, item]) => item?.manual !== true).map(([id]) => id)].filter(Boolean));
  return [...ids].map((sourceId) => {
    const [symbol, exDate, amountPerShare, currency] = String(sourceId).split('|');
    const key = canonicalDividendSourceId(sourceId);
    const before = (Array.isArray(revisions) ? revisions : []).filter((item) => item?.family === 'dividendLedger' && !item.after && item.before && keyOf(item.before) === key).at(-1)?.before;
    return { key, symbol, exDate, amountPerShare: Number(amountPerShare), currency, kind: kept.get(sourceId)?.kind || before?.kind, sameAs: kept.get(sourceId)?.sameAs || [], payDates: [kept.get(sourceId)?.incomeDate, before?.payDate].filter(Boolean) };
  }).filter((item) => item.symbol && item.exDate && item.amountPerShare > 0);
}

/* 结算按“行情里没有就算撤回”清理。这里把不该清的放回来，再把改过口的公告和账上原来那次对上，一次只抵一次。
   已确认、已删除的优先，它们对上的不再列出来。两条都没确认的，用户改过的或比行情新的留账上那条，否则用行情的新说法。
   行情里同时列着两条的，是两次派息，都留着。known 是结算以前账上的记录，gone 是其中已经被更正或撤回的。
   给出结算要写回账本的：gone 是这次行情里没有了的，links 是没列出来的各自和哪几条是同一次 */
export function matchNotices({ known, gone = [], snapshot, updatedAt }) {
  const listed = new Map();
  const [before, buried] = [known, gone].map((list) => new Map(list.map((item) => [keyOf(item), item])));
  /* 账上已经标了 gone，又比这次行情新的，不算列着 */
  const of = (symbol) => {
    if (!listed.has(symbol)) {
      const feed = listing(symbol, updatedAt);
      const events = feed.events.filter(({ key }) => !(buried.has(key) && timeOf(buried.get(key).noticedAt) >= feed.at));
      listed.set(symbol, { ...feed, events, keys: new Set(events.map(({ key }) => key)) });
    }
    return listed.get(symbol);
  };
  const rows = new Map(state.dividendLedger.map((item) => [keyOf(item), item]));
  const hidden = known.filter((item) => !rows.has(keyOf(item)));
  const settled = [...rows.values()].filter((item) => item.confirmed === true);
  const taken = new Set(settled.map(keyOf));
  const [drop, notes, links] = [new Set(), new Map(), new Map()];
  buried.forEach((item, key) => { if (!of(item.symbol).keys.has(key) && rows.get(key)?.confirmed !== true) drop.add(key); });
  const note = (map, key, ...others) => map.set(key, [...new Set([...(map.get(key) || []), ...others])].filter((other) => other !== key));
  const bothListed = (symbol, left, right) => of(symbol).keys.has(left) && of(symbol).keys.has(right);
  const separate = (left, right) => bothListed(left.symbol, keyOf(left), keyOf(right)) || Boolean(left.apart?.includes(keyOf(right)) || right.apart?.includes(keyOf(left)));
  /* 账上这次已经不在行情里时，找它改过以后的那一条 */
  const find = (past) => {
    const { events, keys, since } = of(past.symbol);
    if (keys.has(past.key)) return null;
    return events.filter((event) => !taken.has(event.key) && !(rows.get(event.key) || before.get(event.key))?.apart?.includes(past.key) && !(rows.has(event.key) && touched(rows.get(event.key))) && sameNotice(past, event, since))
      .sort((left, right) => Math.abs(daysApart(left.exDate, past.exDate)) - Math.abs(daysApart(right.exDate, past.exDate)))[0] || null;
  };
  const removed = removedOnes(snapshot);
  [...settled.map(pastOf), ...removed].forEach((past) => {
    // 以前就对上过的几种写法，除非行情又把两条同时列出来
    past.sameAs.filter((key) => !bothListed(past.symbol, key, past.key) && !(rows.get(key) || before.get(key))?.apart?.includes(past.key) && !past.apart?.includes(key)).forEach((key) => { if (rows.get(key)?.confirmed !== true) { drop.add(key); taken.add(key); note(links, key, past.key); } });
    // 手动补录的不知道确切的除权日和每股，下面单独配
    const event = past.manualEntry ? null : find(past);
    if (event) { drop.add(event.key); taken.add(event.key); note(links, event.key, past.key); }
  });
  // 手动补录的，数据源收录了同一次，就不再列出来；同一次的几种写法记在这一笔上
  const byManual = pairManual(settled.filter((item) => item.manualEntry === true && ![keyOf(item), ...(item.sameAs || [])].some((key) => of(item.symbol).keys.has(key))), (symbol) => of(symbol).events.filter((event) => rows.get(event.key)?.confirmed !== true), taken);
  byManual.forEach((keys, item) => keys.forEach((key) => { drop.add(key); note(links, key, keyOf(item)); }));
  /* 待收的几条之间，以前认出过是同一次的，只留一条：用户改过的优先，其次是最近的行情还列着的。
     同一次已经确认或删掉的，也不再列出来 */
  const live = new Map([...rows.values(), ...hidden.filter((item) => touched(item) || !newerThan(of(item.symbol), item))].filter((item) => item.confirmed !== true).map((item) => [keyOf(item), item]));
  /* right 该留、left 该让吗。这次行情只列着其中一条时，没列的那条要是比行情新，仍留它 */
  const yields = (left, right) => {
    if (touched(left) !== touched(right)) return touched(right);
    const feed = of(left.symbol); const [own, other] = [left, right].map((item) => feed.keys.has(keyOf(item)));
    if (own !== other) return own ? !newerThan(feed, right) : newerThan(feed, left);
    return timeOf(right.noticedAt) > timeOf(left.noticedAt);
  };
  const done = new Map(settled.map((item) => [keyOf(item), item]));
  const deleted = new Set(removed.map(({ key }) => key));
  live.forEach((item, key) => (item.sameAs || []).forEach((name) => {
    if (drop.has(key) || name === key) return;
    if (done.has(name)) { if (!separate(item, done.get(name))) { drop.add(key); note(links, key, name); } return; }
    if (deleted.has(name)) { if (!touched(item) && !item.apart?.includes(name) && !bothListed(item.symbol, key, name)) { drop.add(key); note(links, key, name); } return; }
    const other = live.get(name);
    if (!other || drop.has(name) || separate(item, other)) return;
    const [stay, leave] = yields(item, other) ? [name, key] : [key, name];
    drop.add(leave); note(notes, stay, leave); note(links, leave, stay);
  }));
  [...rows.values(), ...hidden].filter((item) => item.confirmed !== true && !drop.has(keyOf(item))).forEach((item) => {
    const past = pastOf(item);
    const feed = of(item.symbol);
    const keep = touched(item) || !newerThan(feed, item);
    // 使用者并没有真的持有过的倒推记录，不拿来配对
    const event = guessed(item, state.positionOpeningDate) ? null : find(past);
    if (event) {
      taken.add(event.key);
      const [stay, leave] = keep ? [past.key, event.key] : [event.key, past.key];
      drop.add(leave); note(notes, stay, ...past.sameAs, leave); note(links, leave, stay);
    }
    if (!rows.has(past.key) && !drop.has(past.key) && keep) rows.set(past.key, item);
  });
  const kindOf = new Map([...listed.values()].flatMap(({ events }) => events.filter((item) => item.kind).map((item) => [item.key, item.kind])));
  /* 和它挨得很近、这次行情里同时列着的另外几条 */
  const apartOf = (key, item) => (of(item.symbol).keys.has(key) ? of(item.symbol).events.filter((event) => event.key !== key && !drop.has(event.key) && (item.sameAs?.includes(event.key) || rows.get(event.key)?.sameAs?.includes(key) || sameNotice(pastOf(item), event, ''))).map((event) => event.key) : []);
  /* 新账本才记这几项，旧格式原样 */
  const dated = (key, item) => {
    if (!snapshot?.ledgerInfo || touched(item) || guessed(item, state.positionOpeningDate)) return item;
    const [feed, own] = [of(item.symbol), before.get(key)];
    const apart = [...new Set([...(item.apart || []), ...apartOf(key, item)])];
    const result = apart.length ? { ...item, apart } : item;
    if (feed.keys.has(key) && feed.at > timeOf(item.noticedAt)) return { ...result, noticedAt: new Date(feed.at).toISOString() };
    // 行情比账上旧，派付日这些照账上的
    return own?.payDate && timeOf(own.noticedAt) > feed.at ? { ...result, payDate: own.payDate, receiptStatus: own.receiptStatus, ...(own.eventSource ? { eventSource: own.eventSource } : {}), ...(own.kind ? { kind: own.kind } : {}) } : result;
  };
  state.dividendLedger = [...rows].filter(([key, item]) => item.confirmed === true || !drop.has(key)).map(([key, item]) => {
    if (item.confirmed === true) return byManual.has(item) ? { ...item, sameAs: [...new Set([...(item.sameAs || []), ...byManual.get(item)])] } : item;
    const kind = item.kind || kindOf.get(key);
    return dated(key, notes.has(key) || (kind && !item.kind) ? { ...item, ...(kind ? { kind } : {}), ...(notes.has(key) ? { sameAs: [...new Set([...(item.sameAs || []), ...notes.get(key)])] } : {}) } : item);
  }).sort((left, right) => `${left.exDate}|${left.symbol}`.localeCompare(`${right.exDate}|${right.symbol}`));
  const shown = new Set(state.dividendLedger.map(keyOf));
  const over = known.filter((item) => item.confirmed !== true && !touched(item) && !shown.has(keyOf(item)) && !of(item.symbol).keys.has(keyOf(item)) && newerThan(of(item.symbol), item));
  return { links, gone: new Map(over.map((item) => [keyOf(item), new Date(of(item.symbol).at).toISOString()])) };
}
/* 还没收到的，按预计到账那天的汇率和现在的税率重算。除权时记下的股数不动 */
export function refreshWaiting(today, source) {
  const notices = matchNotices(source);
  state.dividendLedger = state.dividendLedger.map((item) => {
    if (item.confirmed === true || byHand(item) || guessed(item, state.positionOpeningDate)) return item;
    const { taxRate, fxRate, grossCny, netCny } = expectedOn(item, arrivalDay(item, today));
    return netCny === item.netCny && grossCny === item.grossCny ? item : { ...item, taxRate, fxRate, grossCny, netCny };
  });
  return notices;
}

/* 今年的派息日历。开始记账以前按当前持股倒推、又没确认过的，不是使用者的收款，不算在内 */
export function dividendCalendar(today) {
  const calendar = computeDividendCalendar(today, 'all');
  const vague = new Set(state.dividendLedger.filter((item) => guessed(item, state.positionOpeningDate)).map((item) => item.sourceId));
  const extra = calendar.allDetails.filter((item) => vague.has(item.sourceId));
  if (!extra.length) return calendar;
  const minus = (key, list) => roundMoney(calendar.metrics[key] - list.reduce((total, item) => total + item.netCny, 0));
  const [due, pending] = ['due', 'pending'].map((status) => extra.filter((item) => item.status === status));
  const projectedCny = minus('projectedCny', extra);
  const { lastYearTotalCny, marketValueCny } = calendar.metrics;
  return {
    ...calendar, allDetails: calendar.allDetails.filter((item) => !vague.has(item.sourceId)),
    metrics: {
      ...calendar.metrics, dueCny: minus('dueCny', due), pendingCny: minus('pendingCny', pending), committedCny: minus('committedCny', extra), upcomingCny: minus('upcomingCny', extra), projectedCny,
      projectedYoy: lastYearTotalCny > 0 ? (projectedCny - lastYearTotalCny) / lastYearTotalCny : null, projectedYieldRate: marketValueCny > 0 ? projectedCny / marketValueCny : null
    }
  };
}
/* 今年预计多少，以及指定几年各实收多少。试算前后各取一次 */
export function dividendTotals(today, years) {
  const { year, metrics } = dividendCalendar(today);
  const received = getNormalizedDividendLedgerEntries().filter((item) => item.confirmed === true).map((item) => [Number((getLedgerCalendarDate(item).date || item.exDate).slice(0, 4)), getLedgerNetCny(item)]);
  return { year, projectedCny: metrics.projectedCny, years: years.map((one) => ({ year: one, receivedCny: roundMoney(received.reduce((total, [on, amount]) => (on === one ? total + amount : total), 0)) })) };
}
