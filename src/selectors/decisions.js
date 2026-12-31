/* 投资模型与决策记录（J4）。只读，不算钱，也不改任何收益口径。
   模型按版本存：改一次多一版，旧的一版不动，所以以前的决定始终对得上当时的规则。
   决策记录有两种：一笔交易的理由（跟着那笔买卖或合约），和对一家公司的判断。
   日期说的是哪一天的事，createdOn 是第一次写下的那天，writtenOn 是写成现在这样的那天。晚于那一天写的就是补记，不当成事前的判断。
   这两个日子单独存，不从 createdAt 推：那个时间为了排先后可能往后挪，换个时区看也会差一天。 */
import { formatDateLabel, formatLocalDate, normalizeSymbol } from '../utils.js';

const rows = (value) => (Array.isArray(value) ? value : []);
const words = (value) => (typeof value === 'string' ? value : '');
const amount = (value) => { if (value === null || value === undefined || value === '') return null; const number = Number(value); return Number.isFinite(number) && number >= 0 ? number : null; };
const stampOf = (value) => (Number.isFinite(Date.parse(value || '')) ? value : '');
/* 一个时刻在本地是哪一天 */
const dayAt = (value) => (stampOf(value) ? formatLocalDate(new Date(value)) : '');
const firstDay = (item) => formatDateLabel(item.createdOn) || dayAt(item.createdAt);

/* ── 读记录 ── 认不出的给 null，其余字段原样留着 */
export const RULES = ['core', 'income', 'stockMax', 'incomeMax', 'cashFloor', 'dividendGoal', 'option', 'except', 'invalid'];
export const RULE_NAMES = { core: '核心仓怎么算', income: '打工仓怎么算', stockMax: '单只上限', incomeMax: '打工仓合计上限', cashFloor: '现金底线', dividendGoal: '年股息目标', option: '什么时候用期权', except: '例外', invalid: '什么情况说明模型不成立' };
const NUMBERS = new Set(['stockMax', 'incomeMax', 'cashFloor', 'dividendGoal']);
export const isNumberRule = (key) => NUMBERS.has(key);
export function cleanModel(item) {
  const from = formatDateLabel(item?.from); const id = String(item?.id ?? '').trim();
  if (!item || typeof item !== 'object' || !from || !id) return null;
  return { ...item, id, from, stopped: item.stopped === true, ...Object.fromEntries(RULES.map((key) => [key, NUMBERS.has(key) ? amount(item[key]) : words(item[key])])) };
}
export const LINKS = ['trades', 'options'];
export function cleanDecision(item) {
  const id = String(item?.id ?? '').trim(); const symbol = normalizeSymbol(item?.symbol); const date = formatDateLabel(item?.date);
  if (!item || typeof item !== 'object' || !id || !symbol || !date) return null;
  const link = LINKS.includes(item.link?.family) && item.link.id ? { family: item.link.family, id: String(item.link.id) } : null;
  return { ...item, id, symbol, date, link, tag: words(item.tag), text: words(item.text), wrong: words(item.wrong) };
}
/* 一版里一条规则都没有。停用也算没有规则 */
export const isBlankModel = (item) => RULES.every((key) => (NUMBERS.has(key) ? item[key] === null : !item[key].trim()));

/* ── 模型 ── */
/* 各版按生效日排，同一天的看哪一版后存。written 是存下它的那一天，late 是生效以后才补写的 */
export function modelVersions(snapshot) {
  const list = rows(snapshot?.investModels).map(cleanModel).filter(Boolean).sort((left, right) => left.from.localeCompare(right.from) || String(left.createdAt).localeCompare(String(right.createdAt)) || left.id.localeCompare(right.id));
  return list.map((item) => { const written = firstDay(item) || item.from; return { ...item, written, late: written > item.from }; });
}
/* 今天用着的是哪一版 */
export const modelNow = (models, today) => models.findLast((item) => item.from <= today) || null;
/* 某一天的决定，当时看得到的是哪一版：那天已经生效，也已经写下来了。
   后来才补写、说从那天起就算数的，另外放在 later 里，不冒充当时就有。停用的那段没有规则。
   birth 是这条记录第一次存下时的情形（birthsOf）。当天记的，以存下那一刻看得到的为准，同一天后来再改版、停用都不换（J4-01）。
   另一台写了、存的时候还没收到的那几版不算，missed 标出来（J4-01b）。
   补录的只知道日子：那天以前写下的才算数。那天又改过的，分不出在这笔之前还是之后，unsure 标出来。
   早先存的没写明用着哪一版，只能按修订的先后推，doubt 标出来 */
export function modelOn(models, date, birth = null) {
  const all = models.filter((item) => item.from <= date); const live = (item) => (item && !item.stopped ? item : null);
  // 成交日后来改到存下那天以后的，按新的日子看
  const unseen = birth && date <= birth.on ? birth.unseen : [];
  const own = all.filter((item) => item.id === birth?.id || !unseen.includes(item.id));
  const later = () => { const last = live(all.at(-1)); return { model: null, later: last, ...(last && unseen.includes(last.id) ? { missed: true } : {}) }; };
  const found = (item) => ({ model: live(item), later: null, ...(live(item) && birth && !birth.id && birth.seen.includes(item.id) ? { doubt: true } : {}) });
  if (birth?.on === date) {
    const seen = own.find((item) => item.id === birth.id) || own.findLast((item) => birth.seen.includes(item.id));
    return seen ? found(seen) : later();
  }
  const [sure, last] = [own.findLast((item) => item.written < date), own.findLast((item) => item.written <= date)];
  if (!last) return later();
  if (last === sure) return found(sure);
  return { model: live(sure), later: live(sure) ? null : live(last), unsure: true };
}
/* 新记买卖、合约和判断的每一次修订，存的时候账上有哪几版模型。没收到的（rule.unseen）不算 */
export function sightOf(snapshot) {
  const seen = new Set(); const known = new Set(); const found = [];
  const list = rows(snapshot?.revisions); list.forEach((item) => { if (item.family === 'investModels') known.add(item.recordId); });
  const loose = rows(snapshot?.investModels).filter((item) => !known.has(item?.id));
  list.forEach((item) => {
    if (item.family === 'investModels') { if (item.after) seen.add(item.recordId); else seen.delete(item.recordId); return; }
    if (item.action !== 'add' || item.leg || !RULED.includes(item.family)) return;
    const unseen = rows(item.rule?.unseen);
    found.push({ item, unseen, seen: [...seen, ...loose.filter((model) => String(model.createdAt) <= String(item.at)).map((model) => model.id)].filter((id) => !unseen.includes(id)) });
  });
  return found;
}
/* 每笔买卖、合约和每条判断第一次存下的那次修订：哪天存的，存的时候用着哪一版（id），账上有哪几版（seen），哪几版还没收到（unseen）。
   早先存的没有写明用着哪一版，按修订的先后推。没有修订的旧记录说不清，不列 */
export function birthsOf(snapshot) {
  const births = {};
  sightOf(snapshot).forEach(({ item, seen, unseen }) => {
    births[`${item.family}|${item.recordId}`] ||= { on: item.rule?.on || (item.family === 'decisions' && firstDay(item.after)) || dayAt(item.at), id: item.rule?.id || '', seen, unseen };
  });
  return births;
}
export const RULED = ['trades', 'options', 'decisions'];
/* 一条记录当时对应哪一版。理由跟着它说的那笔 */
export const modelFor = (view, family, id, date) => modelOn(view.models || [], date, view.births?.[`${family}|${id}`]);
/* 每一版管到哪天。被同一天后存的一版盖过的，没有真正用过 */
export function modelSpans(models, today) {
  const now = modelNow(models, today);
  return models.map((item, index) => { const next = models[index + 1]; return { ...item, current: item === now, until: next ? next.from : '', replaced: Boolean(next) && next.from === item.from }; });
}

/* ── 理由和判断 ── */
/* 选一下就行的几种理由。存的是左边的名字，以后换说法不影响旧记录 */
export const TAGS = {
  price: ['价格合适', ['buy']], income: ['为了股息', ['buy']], growth: ['看好经营', ['buy']], average: ['分批买入', ['buy']],
  dear: ['价格偏高', ['sell']], broken: ['逻辑变了', ['sell']], cash: ['要用钱', ['sell']], better: ['换到更好的', ['sell']],
  premium: ['收权利金', ['put', 'call']], entry: ['愿意按行权价买', ['put']], exit: ['愿意按行权价卖', ['call']],
  weight: ['调整仓位', ['buy', 'sell']], plan: ['照模型执行', ['buy', 'sell', 'put', 'call']]
};
export const tagName = (key) => (Object.hasOwn(TAGS, key) ? TAGS[key][0] : key);
export const tagsFor = (side, current = '') => Object.entries(TAGS).filter(([key, [, sides]]) => sides.includes(side) || key === current).map(([key, [name]]) => [key, name]);

/* 写下来的时间和说的那一天比。late 是事后补记的日子；changed 是当时写过、后来又改过的日子，改过的话也不是当时的原话 */
export function timing(item, date = item.date) {
  const first = firstDay(item); const last = formatDateLabel(item.writtenOn) || first;
  return { late: first > date ? first : '', changed: last > date && last > first ? last : '' };
}
/* 理由跟着的那笔买卖或合约。日期以它现在的为准，更正过日期也跟着走。那笔删掉了的给空，恢复以后又接得上 */
function targetOf(link, view) {
  if (link.family === 'trades') { const trade = view.trades.find((item) => item.id === link.id); return trade && { date: trade.date, symbol: trade.symbol, trade }; }
  const option = view.options.find((item) => item.id === link.id); return option && { date: option.date, symbol: option.symbol, option };
}
/* 改过的，从修订里一步一步退回去，每退一步是改之前的那一版，新的在前。接不上的就到那里为止，不猜（J5-02） */
const KEPT = ['date', 'symbol', 'tag', 'text', 'wrong', 'writtenOn'];
const sameWords = (left, right) => KEPT.every((key) => (left[key] ?? '') === (right[key] ?? ''));
function pastOf(revisions, raw) {
  const list = []; let now = raw;
  for (let at = revisions.length - 1; at >= 0 && now; at -= 1) {
    const { after, before } = revisions[at];
    if (!after || !sameWords(after, now)) continue;
    now = before; const own = before && cleanDecision(before); if (own) list.push(own);
  }
  return list;
}
/* 到那一天为止写下的是哪一版。那时还没写，或者还原不出来的，给 null */
const writtenBy = (item) => item.changed || item.late || item.date;
export const asWritten = (item, day) => [item, ...(item.past || [])].find((one) => writtenBy(one) <= day) || null;
/* 账上现在说得着的全部记录，近的在前 */
export function decisionsOf(snapshot, view) {
  const edits = {}; rows(snapshot?.revisions).forEach((item) => { if (item.family === 'decisions') (edits[item.recordId] ||= []).push(item); });
  return rows(snapshot?.decisions).map(cleanDecision).filter(Boolean).flatMap((item) => {
    const target = item.link ? targetOf(item.link, view) : null;
    if (item.link && !target) return [];
    const told = (one) => { const own = target ? { ...one, date: target.date, symbol: target.symbol } : one; return { ...own, ...timing(own) }; };
    const own = told(item);
    return [own.changed ? { ...own, past: pastOf(edits[item.id] || [], item).map(told) } : own];
  }).sort((left, right) => right.date.localeCompare(left.date) || String(right.createdAt).localeCompare(String(left.createdAt)));
}
export const reasonsFor = (view, family, id) => (view.decisions || []).filter((item) => item.link?.family === family && item.link.id === id);
export const judgementsOf = (view, symbol) => (view.decisions || []).filter((item) => !item.link && item.symbol === symbol);

/* 写判断那一刻，公开资料里是什么数。以后年报更新了也不改。补记以前的日子不知道当时的数，不写 */
export function factsNow(view, symbol) {
  const item = view.business.companies[symbol];
  if (!item) return null;
  const facts = { on: view.today, year: item.report?.year ?? null, eps: item.report?.eps ?? null, currency: item.statementCurrency || item.currency, roe: item.report?.roe ?? null, payout: item.report?.payoutRatio ?? null, pe: item.pe, yield: item.yieldRate };
  return ['eps', 'roe', 'pe', 'yield'].some((key) => facts[key] !== null && facts[key] !== undefined) ? facts : null;
}

/* ── 一家公司的时间线 ──
   判断、买卖和期权（带上理由）、披露过的财报，按日子放在一起。同一天里先列财报，再列判断，再列操作。
   只有披露日期写明了的财报才排进去；年报的数按财年对上。不知道哪天披露的，单独列在 undated 里，不猜日子 */
const ANNUAL = /年报/; const HALF = /半年|中期|中报/;
const isAnnual = (item) => ANNUAL.test(item.type) && !HALF.test(item.type);
export function filedReports(payload, symbol, today) {
  const seen = new Set();
  return rows(payload?.events).filter((item) => normalizeSymbol(item?.symbol) === symbol && item.dateStatus === 'confirmed').map((item) => ({ date: formatDateLabel(item.reportDate), type: String(item.reportType || '').trim() || '财报', period: formatDateLabel(item.fiscalPeriodEnd) || '' }))
    .filter((item) => { const key = `${item.date}|${item.type}|${item.period}`; if (!item.date || item.date > today || seen.has(key)) return false; seen.add(key); return true; });
}
export function companyStory(view, symbol, { reports = null } = {}) {
  const company = view.business.companies[symbol];
  const thoughts = judgementsOf(view, symbol);
  const actions = [
    ...view.trades.filter((item) => item.symbol === symbol).map((item, index) => ({ kind: 'trade', date: item.date, order: -index, item, reasons: reasonsFor(view, 'trades', item.id) })),
    ...view.options.filter((item) => item.symbol === symbol).flatMap((item) => [{ kind: 'open', date: item.date, order: 0, item, reasons: reasonsFor(view, 'options', item.id) }, ...item.events.filter((event) => event.kind !== 'assign' || !event.trade).map((event) => ({ kind: 'event', date: event.date, order: 1, item, event, reasons: [] }))])
  ];
  const first = [...thoughts, ...actions].map((item) => item.date).sort()[0] || '';
  // 只看有了第一条记录以后的，之前那份年报也留着，知道当时手上有什么
  const annual = new Map((company?.reports || []).map((item) => [item.year, item]));
  const filed = filedReports(reports, symbol, view.today).map((item) => ({ kind: 'report', order: 0, ...item, figures: (isAnnual(item) && item.period && annual.get(Number(item.period.slice(0, 4)))) || null }));
  const before = filed.filter((item) => first && item.date <= first && isAnnual(item)).sort((left, right) => right.date.localeCompare(left.date))[0];
  const shown = first ? filed.filter((item) => item.date > first || item === before) : [];
  const dated = new Set(filed.filter((item) => item.figures).map((item) => item.figures.year));
  const undated = first ? (company?.reports || []).filter((item) => !dated.has(item.year) && item.year >= Number(first.slice(0, 4)) - 1).sort((left, right) => right.year - left.year) : [];
  const rank = { trade: 0, open: 0, event: 0, thought: 1, report: 2 };
  const list = [...thoughts.map((item) => ({ kind: 'thought', date: item.date, order: 0, item })), ...actions, ...shown]
    .sort((left, right) => right.date.localeCompare(left.date) || rank[left.kind] - rank[right.kind] || right.order - left.order);
  return { latest: thoughts[0] || null, thoughts: thoughts.length, reasons: actions.reduce((sum, item) => sum + item.reasons.length, 0), actions: actions.length, list, undated };
}

/* ── 钱的几种去向 ──
   生活支出是出金里另外标出来的一种，净入金照旧把它算作出金，收益的算法不变。校准不是收支，单独列。
   覆盖率只看记过生活支出的那几个月：没记的月份不知道花了多少，不能当成没花 */
const cents = (value) => Math.round(value * 100) / 100;
export function moneyUses(view, year) {
  const own = (item) => item.date.startsWith(String(year));
  const total = (list, of) => cents(list.reduce((sum, item) => sum + of(item), 0));
  const flows = view.cashFlows.filter(own);
  const living = flows.filter((item) => item.use === 'living' && item.signedCny < 0);
  const months = [...new Set(living.map((item) => item.date.slice(0, 7)))].sort();
  const livingCny = total(living, (item) => -item.signedCny);
  const dividendCny = total(view.receipts.filter((item) => months.includes(item.date.slice(0, 7))), (item) => item.amountCny);
  const calibrations = view.adjustments.calibrations.filter((item) => own(item) && !item.first && item.deltaCny);
  return {
    year, inCny: total(flows.filter((item) => item.signedCny > 0), (item) => item.signedCny), outCny: total(flows.filter((item) => item.signedCny < 0 && item.use !== 'living'), (item) => -item.signedCny),
    livingCny: living.length ? livingCny : null, months, dividendCny: living.length ? dividendCny : null, coverage: livingCny > 0 ? dividendCny / livingCny : null,
    calibratedCny: total(calibrations, (item) => item.deltaCny), calibrated: calibrations.length
  };
}
