/* 投资模型与决策记录怎么记（J4）。不动现金、持仓和派息，也不重算任何数，所以补写理由不会影响收益。
   模型只新增、不改写：保存一次就是新的一版，停用也是一版。填错了撤销那一版再填。
   理由和判断可以改，改的时候换掉 writtenOn，第一次写下的那天 createdOn 不变。 */
import { formatDateLabel } from '../utils.js';
import { RULED, RULES, cleanDecision, cleanModel, isBlankModel, isNumberRule, modelNow, modelVersions, sightOf } from '../selectors/decisions.js';
import { amount, canUndo, dateOf, isUndone, rows, sameRecord, seenOf, stampAfter, stop } from './basis.js';
import { symbolOf } from './security.js';

export const NOTES = { model: 'investModels', stop: 'investModels', decision: 'decisions' };
const CLEANERS = { investModels: cleanModel, decisions: cleanDecision };
const MARK = { investModels: 'modelIds', decisions: 'decisionIds' };
const LONGEST = 2000;
const filled = (value) => String(value ?? '').trim() !== '';
const wordsOf = (values, field) => { const text = String(values[field] ?? '').trim(); if (text.length > LONGEST) stop('too-long', { field }); return text; };

/* ── 模型 ── */
function rulesOf(values) {
  const rules = Object.fromEntries(RULES.map((key) => [key, !isNumberRule(key) ? wordsOf(values, key) : filled(values[key]) ? amount(values, key) : null]));
  ['stockMax', 'incomeMax'].forEach((field) => { if (rules[field] > 100) stop('share-too-large', { field }); });
  return rules;
}
const sameRules = (left, right) => RULES.every((key) => (left[key] ?? '') === (right[key] ?? ''));
/* 表单一开始带出现在用着的那一版。停用过的，带出停用以前的 */
export function modelFields(snapshot, today) {
  const models = modelVersions(snapshot); const now = modelNow(models, today);
  const base = now?.stopped ? models.slice(0, models.indexOf(now)).findLast((item) => !item.stopped) : now;
  return Object.fromEntries(RULES.map((key) => [key, base?.[key] === null || base?.[key] === undefined ? '' : String(base[key])]));
}
function newModel(snapshot, intent, today) {
  const models = modelVersions(snapshot);
  if (intent.kind === 'stop') {
    const now = modelNow(models, today);
    if (!now || now.stopped) stop('gone');
    return { from: today, stopped: true, ...rulesOf({}) };
  }
  const from = dateOf(intent.values, today); const rules = rulesOf(intent.values);
  if (isBlankModel(rules)) stop('no-rule', { field: 'stockMax' });
  const before = models.findLast((item) => item.from <= from);
  if (before && !before.stopped && sameRules(before, rules)) stop('unchanged');
  return { from, stopped: false, ...rules };
}

/* 新记的买卖、合约和判断，在修订里写明那一刻用着的是哪一版（J4-01）。只看时间说不准：同一天可以改好几次，两台设备的钟也不一样。
   没用过模型的账本不多这一项 */
export function withRule(revision, snapshot, today) {
  if (revision.action !== 'add' || revision.leg || !RULED.includes(revision.family)) return revision;
  const now = modelNow(modelVersions(snapshot), today);
  return now ? { ...revision, rule: { on: today, id: now.id } } : revision;
}
/* 两份账合起来以后，修订按时间排成一条，另一台先写、这台还没收到的模型会排到前面，看着像当时就有（J4-01b）。
   只有合的这一刻还分得清哪条是哪台的，所以在这里把没收到的几版记进那次修订（rule.unseen），以后再合也认得。
   两台各写了一版一样的、只留一条时，去掉的那版算作留下的那版 */
export function keepSight(result, books) {
  const kept = modelVersions(result);
  if (!rows(result.revisions).some((item) => item.family === 'investModels') && !kept.length) return;
  const sides = books.map((book) => {
    const own = modelVersions(book);
    const twins = new Map(own.filter((item) => !kept.some(({ id }) => id === item.id)).flatMap((item) => { const twin = kept.find((one) => one.from === item.from && one.stopped === item.stopped && sameRules(one, item)); return twin ? [[item.id, twin.id]] : []; }));
    const follow = (id) => twins.get(id) || id;
    const had = new Set([...own.map(({ id }) => id), ...rows(book.revisions).filter((item) => item.family === 'investModels').map((item) => item.recordId)].map(follow));
    return { follow, had, saved: new Map(sightOf(book).map((one) => [one.item.id, { ...one, seen: new Set(one.seen.map(follow)) }])) };
  });
  const rules = new Map();
  sightOf(result).forEach(({ item, seen }) => {
    const known = sides.filter(({ saved }) => saved.has(item.id));
    // 记着这一笔的那台，账上有这版的，照它的先后；没有的，就是没收到
    const missed = seen.filter((id) => { const told = known.filter(({ had }) => had.has(id)); return !told.length || told.some(({ saved }) => !saved.get(item.id).seen.has(id)); });
    const unseen = [...rows(item.rule?.unseen), ...missed].sort();
    const old = item.rule?.id || ''; const id = known.map(({ follow }) => follow(old)).find((name) => name !== old) || old;
    if (id !== old || unseen.length !== rows(item.rule?.unseen).length) rules.set(item.id, { ...item.rule, id, ...(unseen.length ? { unseen } : {}) });
  });
  if (rules.size) result.revisions = result.revisions.map((item) => (rules.has(item.id) ? { ...item, rule: rules.get(item.id) } : item));
}

/* ── 理由和判断 ── */
const known = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
/* 写判断那一刻的经营指标，页面给的，只收认得的几项 */
const factsOf = (facts, date) => (facts && facts.on === date ? { on: date, year: known(facts.year), eps: known(facts.eps), currency: /^[A-Z]{3}$/.test(facts.currency || '') ? facts.currency : 'CNY', roe: known(facts.roe), payout: known(facts.payout), pe: known(facts.pe), yield: known(facts.yield) } : null);
const CONTENT = ['date', 'symbol', 'tag', 'text', 'wrong'];
const sameWords = (left, right) => CONTENT.every((key) => (left[key] ?? '') === (right[key] ?? ''));
/* 这笔买卖或合约现在的理由。两台设备各写过一条的，两条都留着，改的是先写的那条 */
export const reasonIn = (snapshot, family, id) => rows(snapshot?.decisions).filter((item) => item?.link?.family === family && item.link.id === id).sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)) || String(left.id).localeCompare(String(right.id)))[0] || null;
const tagOf = (value) => (filled(value) ? String(value).trim().slice(0, 40) : '');

function readDecision(snapshot, intent, today) {
  const { values } = intent;
  const raw = intent.id ? rows(snapshot.decisions).find((item) => item?.id === intent.id) : null;
  if (intent.id && !raw) stop('gone');
  if (intent.id && intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
  const link = raw ? raw.link : values.link || null;
  if (link) {
    const target = rows(snapshot[link.family]).find((item) => item?.id === link.id);
    if (!target) stop('gone');
    const words = { tag: tagOf(values.tag), text: wordsOf(values, 'text') };
    if (!words.tag && !words.text) stop('blank', { field: 'reason' });
    return { raw, link: { family: link.family, id: link.id }, fields: { date: formatDateLabel(target.date), symbol: symbolOf(target.symbol), ...words, wrong: '' } };
  }
  const symbol = symbolOf(values.symbol);
  if (!symbol) stop('blank', { field: 'symbol' });
  const date = dateOf(values, today); const text = wordsOf(values, 'text');
  if (!text) stop('blank', { field: 'text' });
  return { raw, link: null, fields: { date, symbol, tag: '', text, wrong: wordsOf(values, 'wrong') }, facts: raw ? undefined : factsOf(values.facts, today === date ? date : '') };
}

/* 填的内容和已经存下的一样吗。values 可以只有动过的几项 */
export function noteContent(kind, values, record) {
  try {
    if (kind === 'stop') return record.stopped === true;
    if (kind === 'model') return !record.stopped && (values.date ?? record.from) === record.from && sameRules(rulesOf({ ...record, ...values }), rulesOf(record));
    const read = (item) => ({ date: item.date, symbol: symbolOf(item.symbol), tag: tagOf(item.tag), text: wordsOf(item, 'text'), wrong: wordsOf(item, 'wrong') });
    return sameWords(read({ ...record, ...values }), read(record));
  } catch (error) { if (error.detail) return false; throw error; }
}

/* ── 写进账本 ── */
const quiet = { cash: { before: null, after: null, delta: null }, symbols: [], dividends: [], keptDividends: 0 };
/* 把一条换成另一条，连同删除标记。给出新账本和存储层要知道的去留 */
function put(snapshot, family, id, record) {
  const list = rows(snapshot[family]).filter((item) => String(item?.id) !== id);
  const result = { ...snapshot, [family]: record ? [record, ...list] : list };
  const marks = rows(snapshot.recordTombstones?.[MARK[family]]).map(String); const restores = [];
  if (!record) result.recordTombstones = { ...snapshot.recordTombstones, [MARK[family]]: [...new Set([...marks, id])] };
  else if (marks.includes(id)) { result.recordTombstones = { ...snapshot.recordTombstones, [MARK[family]]: marks.filter((item) => item !== id) }; restores.push(`${family}|${id}`); }
  return { result, restores };
}
const revisionOf = ({ op, suffix = '', stamp, action, family, id, date, before, after, more = {} }) => ({
  id: `rv_${op}${suffix}`, at: stamp, action, ...more, family, recordId: id, date, before: before || null, after: after || null, tracked: { before: 0, after: 0 }, cashOn: null, cashBase: null, others: []
});
const noteOf = (family, record) => ({ ...quiet, note: { family, date: (record.from || record.date), ...(family === 'investModels' ? { stopped: record.stopped === true } : { reason: Boolean(record.link) }), createdOn: record.createdOn || '' } });
const draftOf = (snapshot, { result, restores }, revision) => ({ snapshot: result, removes: [], restores, family: revision.family, symbols: [], quiet: true, effect: noteOf(revision.family, revision.after || revision.before), revision });

export function buildNote(snapshot, intent, { today, now, op }) {
  const list = rows(snapshot.revisions); const stamp = stampAfter(now, list);
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    const { family, recordId: id } = past;
    const raw = rows(snapshot[family]).find((item) => String(item?.id) === id) || null;
    if (!canUndo(list, past) || Boolean(raw) !== Boolean(past.after) || (raw && !sameRecord(raw, past.after))) stop('later-change', { family });
    const record = past.before && { ...past.before, updatedAt: stamp };
    return draftOf(snapshot, put(snapshot, family, id, record), revisionOf({ op, stamp, action: 'undo', family, id, date: past.date, before: raw, after: record, more: { undoes: past.id } }));
  }
  if (intent.kind === 'remove') {
    const { family, id } = intent; const raw = rows(snapshot[family]).find((item) => String(item?.id) === id); const clean = raw && CLEANERS[family](raw);
    if (!clean) stop('gone');
    if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
    return draftOf(snapshot, put(snapshot, family, id, null), revisionOf({ op, stamp, action: 'remove', family, id, date: clean.from || clean.date, before: raw }));
  }
  if (NOTES[intent.kind] === 'investModels') {
    const record = { id: `im_${op}`, ...newModel(snapshot, intent, today), createdOn: today, createdAt: stamp, updatedAt: stamp };
    return draftOf(snapshot, put(snapshot, 'investModels', record.id, record), revisionOf({ op, stamp, action: 'add', family: 'investModels', id: record.id, date: record.from, after: record }));
  }
  const { raw, link, fields, facts } = readDecision(snapshot, intent, today);
  if (raw && sameWords(raw, fields)) stop('unchanged');
  const record = raw ? { ...raw, ...fields, writtenOn: today, updatedAt: stamp } : { id: `dn_${op}`, link, ...fields, ...(facts ? { facts } : {}), createdOn: today, writtenOn: today, createdAt: stamp, updatedAt: stamp };
  return draftOf(snapshot, put(snapshot, 'decisions', record.id, record), revisionOf({ op, stamp, action: raw ? 'edit' : 'add', family: 'decisions', id: record.id, date: record.date, before: raw, after: record }));
}

/* ── 记买卖和开仓时顺手写的理由 ──
   和那笔一起存，是同一次保存，但各是各的记录：以后改理由不会动到那笔的内容和现金，撤掉那笔再恢复，理由还接得上。
   理由没动过就什么都不加。values 里没有这两项的，等于没动 */
const touchedWhy = (values) => values?.whyTag !== undefined || values?.whyText !== undefined;
export function withWhy(snapshot, intent, options, make) {
  if (!['trade', 'option'].includes(intent.kind) || !touchedWhy(intent.values)) return make();
  const family = intent.kind === 'trade' ? 'trades' : 'options';
  const old = intent.id ? reasonIn(snapshot, family, intent.id) : null;
  const words = { tag: intent.values.whyTag === undefined ? old?.tag || '' : tagOf(intent.values.whyTag), text: intent.values.whyText === undefined ? old?.text || '' : wordsOf({ whyText: intent.values.whyText }, 'whyText') };
  const none = !words.tag && !words.text; const moved = old ? words.tag !== (old.tag || '') || words.text !== (old.text || '') : !none;
  let draft = null;
  try { draft = make(); } catch (error) { if (error.detail?.code !== 'unchanged' || !moved) throw error; }
  if (!moved) return draft;
  const revisions = draft ? draft.revisions || [draft.revision] : []; const book = draft ? draft.snapshot : snapshot;
  const target = revisions[0]?.after || rows(snapshot[family]).find((item) => String(item?.id) === intent.id);
  const stamp = revisions[0]?.at || stampAfter(options.now, rows(snapshot.revisions));
  const first = old ? { createdOn: old.createdOn, createdAt: old.createdAt } : { createdOn: options.today, createdAt: stamp };
  const record = none ? null : { ...(old || { id: `dn_${options.op}`, link: { family, id: String(target.id) } }), date: formatDateLabel(target.date), symbol: symbolOf(target.symbol), ...words, wrong: '', ...first, writtenOn: options.today, updatedAt: stamp };
  const id = (record || old).id;
  const written = put(book, 'decisions', id, record);
  const revision = revisionOf({ op: options.op, suffix: draft ? '_why' : '', stamp, action: old ? (none ? 'remove' : 'edit') : 'add', family: 'decisions', id, date: (record || old).date, before: old, after: record, more: draft ? { beside: revisions[0].id } : {} });
  if (!draft) return draftOf(snapshot, written, revision);
  return { ...draft, snapshot: written.result, restores: [...(draft.restores || []), ...written.restores], revisions: [...revisions, { ...revision, effect: noteOf('decisions', record || old) }] };
}
/* ── 一次更正动了那笔和它的理由，撤销、恢复都成对（J4-02）──
   从哪一条、哪个入口撤都一样。有一条后来又另外改过的，只撤没动过的那条，不拿旧话盖掉新写的。
   新记一笔时顺手写的理由不算：撤掉那笔，理由只是看不见；理由也能单独撤 */
export function pairIn(revisions, item) {
  const list = rows(revisions); const lead = item?.beside ? list.find((one) => one.id === item.beside) : item;
  const note = item?.beside ? item : list.find((one) => one.beside === item?.id);
  return lead && note && lead.action !== 'add' ? { lead, note } : null;
}
const standing = (snapshot, list, past) => { const raw = rows(snapshot[past.family]).find((item) => String(item?.id) === past.recordId); return canUndo(list, past) && Boolean(raw) === Boolean(past.after) && (!raw || sameRecord(raw, past.after)); };
export function undoPair(snapshot, id) {
  const list = rows(snapshot.revisions); const pair = pairIn(list, list.find((item) => item.id === id));
  return pair && [pair.lead, pair.note].every((past) => standing(snapshot, list, past)) ? pair : null;
}
/* 那笔已经撤好，接着把理由也撤了，合成一次保存 */
export function withNote(draft, note, options) {
  const revisions = draft.revisions || [draft.revision]; const own = buildNote(draft.snapshot, { kind: 'undo', id: note.id }, options);
  const revision = { ...own.revision, id: `${own.revision.id}_why`, at: revisions[0].at, beside: revisions[0].id, effect: own.effect };
  return { ...draft, snapshot: own.snapshot, restores: [...(draft.restores || []), ...own.restores], revisions: [...revisions, revision] };
}
/* 修订页上，成对的两条说成一件事，用那笔的那条。只剩理由还能撤的，照旧单独看 */
export function shownAs(revisions, item) {
  const pair = pairIn(revisions, item);
  if (!pair || item === pair.lead) return item;
  return canUndo(revisions, item) && !canUndo(revisions, pair.lead) ? item : pair.lead;
}
/* 成对的理由现在还跟不跟着那笔走。后来另外改过的不跟 */
export function noteBeside(revisions, item) {
  const pair = pairIn(revisions, item);
  if (!pair || item !== pair.lead) return null;
  return { note: pair.note, apart: canUndo(revisions, pair.lead) ? !canUndo(revisions, pair.note) : isUndone(revisions, pair.lead) !== isUndone(revisions, pair.note) };
}
/* 那一次存完时，这笔的理由是什么 */
export function whyAt(list, revision) {
  const beside = list.findIndex((item) => item.beside === revision.id); const at = beside >= 0 ? beside : list.findIndex((item) => item.id === revision.id);
  return list.slice(0, at + 1).findLast((item) => { const link = item.family === 'decisions' && (item.after || item.before)?.link; return link && link.family === revision.family && link.id === revision.recordId; })?.after || null;
}
/* 顺手写的理由和存着的是不是一样。没动过的不比 */
export const sameWhy = (values, record) => (values.whyTag === undefined || tagOf(values.whyTag) === (record?.tag || '')) && (values.whyText === undefined || String(values.whyText).trim() === (record?.text || ''));
