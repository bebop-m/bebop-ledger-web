/* 打新（F2）：缴款、分批卖出，以及更正、删除和撤销。
   一轮是一条记录，缴款和每次卖出都在里面，现金各记各的，动哪一笔就只冲哪一笔。
   费用单列在缴款和卖出上。旧记录没有单列的，不补扣也不猜，用户自己填了才算。 */
import { state } from '../state.js';
import { formatDateLabel, roundMoney } from '../utils.js';
import { cleanRound } from '../selectors/ipo.js';
import { measure } from '../selectors/read-model.js';
import { EPSILON, amount, byDate, canUndo, cashBase, dateOf, followsDate, idOf, legsOf, moveCash, rows, sameRecord, seenOf, stampAfter, stop, trackedBack, trackedNow } from './basis.js';

const FAMILY = 'ipoRounds';
const blank = (value) => value === undefined || value === null || String(value).trim() === '';
const LONGEST = 40;

/* 股数、价格、费用。旧记录没有单列费用、这次也没填的，就不添这一项 */
function lot(values, listed) {
  const [shares, price] = [Number(amount(values, 'shares').toFixed(6)), Number(amount(values, 'price').toFixed(6))];
  if (shares < EPSILON) stop('too-small', { field: 'shares' });
  if (price <= 0 || roundMoney(shares * price) <= 0) stop('too-small', { field: 'price' });
  const fee = blank(values.feeCny) ? (listed ? 0 : null) : roundMoney(amount(values, 'feeCny', { open: false }));
  return { shares, price, fee };
}
function buyFields(values, today, listed) {
  const name = String(values.name ?? '').trim().slice(0, LONGEST);
  if (!name) stop('blank', { field: 'name' });
  const date = dateOf(values, today);
  const { shares, price, fee } = lot(values, listed);
  return { name, buyDate: date, shares, costPerShare: price, ...(fee === null ? {} : { feeCny: fee }), note: String(values.note ?? '').trim() };
}
function sellFields(values, today, listed) {
  const date = dateOf(values, today);
  const { shares, price, fee } = lot(values, listed);
  if (fee !== null && fee >= roundMoney(shares * price)) stop('fee-too-large', { field: 'feeCny' });
  return { date, shares, price, ...(fee === null ? {} : { feeCny: fee }) };
}
const plain = (item) => (item.buyDate ? { name: item.name, date: item.buyDate, price: item.costPerShare, note: item.note } : { date: item.date, price: item.price });
const valuesOf = (item) => ({ shares: item.shares, feeCny: item.feeCny, ...plain(item) });
/* 填的内容是不是和已经存下的那笔一样。leg 是哪一次卖出，没有就是缴款 */
export function roundContent(values, record, leg) {
  const item = leg ? rows(record.sells).find((sell) => sell.id === leg) : record;
  if (!item) return false;
  const read = leg ? sellFields : buyFields;
  const { round, ...own } = values;
  if (round && round !== record.id) return false;
  try { return JSON.stringify(read({ ...valuesOf(item), ...own }, '9999-12-31', true)) === JSON.stringify(read(valuesOf(item), '9999-12-31', true)); } catch (error) { if (error.detail) return false; throw error; }
}

/* 账上的一轮，原文和算过的。还没有编号的卖出补上编号，旧标记转来的那几轮，原文用转好的 */
const NOT_STORED = ['paidPerShare', 'dealPrice'];
function findRound(snapshot, id) {
  const clean = state[FAMILY].find((item) => item.id === id);
  if (!clean) return {};
  const list = rows(snapshot[FAMILY]);
  const at = list.findIndex((item, index) => cleanRound(item, index)?.id === id);
  // 转来的时间每次读入都不同，不能拿来认版本
  if (at < 0) return { clean, moved: true, raw: { ...Object.fromEntries(Object.entries(clean).filter(([key]) => !NOT_STORED.includes(key))), updatedAt: clean.createdAt } };
  const raw = list[at];
  const named = rows(raw.sells).every((sell) => idOf(sell)) && idOf(raw);
  return { clean, source: raw, raw: named ? raw : { ...raw, id, ...(raw.sells ? { sells: raw.sells.map((sell, order) => (idOf(sell) ? sell : { ...sell, id: `ips_${at + 1}_${order + 1}` })) } : {}) } };
}
/* 版本。表单和提交都按它认是不是用户看着的那一版 */
export const roundOf = (snapshot, id) => rows(snapshot?.[FAMILY]).find((item, index) => cleanRound(item, index)?.id === id) || findRound(snapshot || {}, id).raw || null;

/* 库存：卖出不能多过中签，也不能早于缴款 */
function check(round, field, own) {
  const early = round.sells.find((sell) => sell.date < round.buyDate);
  if (early) stop('before-buy', { field: 'date', date: own === 'buy' ? early.date : round.buyDate, own });
  const sold = round.sells.reduce((sum, sell) => sum + sell.shares, 0);
  if (sold > round.shares + EPSILON) {
    const others = round.sells.filter((sell) => sell.id !== own).reduce((sum, sell) => sum + sell.shares, 0);
    stop('ipo-oversold', { field, own, shares: Number((own === 'buy' ? sold : Math.max(0, round.shares - others)).toFixed(6)) });
  }
}

/* 旧账里本来就对不上的不拦，不然连备注都改不了 */
function flawed(round) { try { if (round) check(round); return false; } catch (error) { if (error.detail) return true; throw error; } }

function readIntent(snapshot, intent, { today, stamp, op }) {
  const list = rows(snapshot.revisions);
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    if (!canUndo(list, past)) stop('later-change', { family: FAMILY });
    const found = findRound(snapshot, past.recordId);
    if (Boolean(found.raw) !== Boolean(past.after) || (found.raw && !sameRecord(found.raw, past.after))) stop('later-change', { family: FAMILY });
    return { ...found, action: 'undo', undoes: past.id, id: past.recordId, leg: past.leg, past, next: past.before ? { ...past.before, updatedAt: stamp } : null };
  }
  if (intent.kind === 'ipo' && !intent.id) {
    const id = `ipo_${op}`;
    return { action: 'add', id, next: { id, ...buyFields(intent.values, today, true), sells: [], cashTrackedCny: null, createdAt: stamp, updatedAt: stamp } };
  }
  const id = intent.kind === 'ipoSell' ? intent.round || intent.values.round : intent.id;
  if (!id) stop('blank', { field: 'round' });
  const found = findRound(snapshot, id);
  const { raw, clean } = found;
  if (!raw) stop('gone');
  const sells = rows(raw.sells);
  if (intent.kind === 'remove' && intent.leg && !sells.some((sell) => sell.id === intent.leg)) stop('gone');
  if (intent.seen !== undefined && intent.seen !== seenOf(found.source || raw)) stop('changed-elsewhere');
  if (intent.kind === 'ipo') {
    const fields = buyFields(intent.values, today, !blank(raw.feeCny));
    const old = { name: clean.name, buyDate: clean.buyDate, shares: clean.shares, costPerShare: clean.paidPerShare ?? clean.costPerShare, feeCny: clean.feeCny, note: clean.note.trim() };
    if (Object.keys(fields).every((key) => fields[key] === old[key])) stop('unchanged');
    return { ...found, action: 'edit', id, next: { ...raw, ...fields, updatedAt: stamp } };
  }
  const leg = intent.kind === 'ipoSell' ? intent.id || `ips_${op}` : intent.leg;
  const before = sells.find((sell) => sell.id === leg);
  if (intent.kind === 'remove') {
    if (!leg) return { ...found, action: 'remove', id, next: null };
    return { ...found, action: 'remove', id, leg, next: { ...raw, sells: sells.filter((sell) => sell !== before), updatedAt: stamp } };
  }
  if (intent.id && !before) stop('gone');
  const fields = sellFields(intent.values, today, !before || !blank(before.feeCny));
  const old = clean.sells.find((sell) => sell.id === leg);
  if (old && fields.date === old.date && fields.shares === old.shares && fields.price === (old.dealPrice ?? old.price) && fields.feeCny === old.feeCny) stop('unchanged');
  const next = before ? sells.map((sell) => (sell === before ? { ...sell, ...fields } : sell)) : [...sells, { id: leg, ...fields, cashTrackedCny: null }];
  return { ...found, action: before ? 'edit' : 'add', id, leg, next: { ...raw, sells: next, updatedAt: stamp } };
}

/* 有意去掉的几项要说明，存储层才不当成丢失 */
function dropped(from, to, id) {
  const lost = (before, after, path) => Object.keys(before).filter((key) => key !== 'sells' && !blank(before[key]) && blank(after[key])).map((key) => `${FAMILY}|${id}|${path}${key}`);
  if (!to) return [];
  return [...lost(from, to, ''), ...rows(from.sells).flatMap((sell) => { const kept = rows(to.sells).find((item) => item.id === sell.id); return kept ? lost(sell, kept, `sells/${sell.id}/`) : [`${FAMILY}|${id}|sells/${sell.id}`]; })];
}

export function buildIpo(snapshot, intent, { today, now, op }) {
  const list = rows(snapshot.revisions);
  const stamp = stampAfter(now, list);
  const { action, undoes, id, leg, raw, clean, source, moved, next: wanted, past } = readIntent(snapshot, intent, { today, stamp, op });
  const next = wanted && cleanRound({ ...wanted, id });
  if (next && ['add', 'edit'].includes(action) && !flawed(clean)) check(next, 'shares', leg || 'buy');
  const scope = { round: id };
  const before = measure(scope);
  const [cashOn, base] = [state.currentCashCny === null ? null : state.currentCashAsOfDate, cashBase()];

  /* 现金逐笔算：没动过的那几笔原样留着 */
  const [old, fresh] = [clean, next].map((item) => new Map(legsOf(FAMILY, item).map((one) => [one.key, one])));
  const legs = { before: {}, after: {} };
  old.forEach(({ kind, item }, key) => { legs.before[key] = trackedNow(kind, item); });
  const marks = new Map();
  const facts = (one) => JSON.stringify([one.item.buyDate || one.item.date, one.item.shares, one.item.costPerShare ?? one.item.price]);
  // 先都算好再动余额，动了一笔，后面几笔就认不出原来的基准了
  [...new Set([...old.keys(), ...fresh.keys()])].map((key) => {
    const [from, to] = [old.get(key), fresh.get(key)];
    if (from && to && facts(from) === facts(to)) return { key, same: from };
    if (past) return { key, from, to, tracked: trackedBack(list, past, { family: FAMILY, key, now: from && { ...from, round: clean }, next: to }) };
    // 校准时已经在账上的不再动；其余的，改了日期就按新日期算
    return { key, from, to, tracked: from && to && state.currentCashCny !== null && (legs.before[key] || followsDate(list, FAMILY, clean, key)) ? byDate(to.kind, to.item) : undefined };
  }).forEach(({ key, same, from, to, tracked }) => {
    if (same) { marks.set(key, same.item.cashTrackedCny ?? null); legs.after[key] = legs.before[key]; return; }
    const { kind } = to || from;
    moveCash(kind, from?.item || null, to?.item || null, tracked);
    if (to) { marks.set(key, to.item.cashTrackedCny ?? null); legs.after[key] = trackedNow(kind, to.item); }
  });
  const marked = (item, key) => { const mark = marks.get(key) ?? null; return mark === null && item.cashTrackedCny === undefined ? item : { ...item, cashTrackedCny: mark }; };
  const record = wanted && { ...marked(wanted, 'buy'), id, sells: rows(wanted.sells).map((sell) => marked(sell, sell.id)) };

  const result = { ...snapshot };
  const removes = raw ? dropped(source || raw, record, id) : [];
  const restores = [];
  const tombs = { ...(snapshot.recordTombstones || {}) };
  let rounds = rows(snapshot[FAMILY]).filter((item) => item !== source);
  /* 更早的版本把打新记成带标记的买卖，读入时才转成一轮一轮的。第一次改动时正式转过来，旧的那几条留下删除标记 */
  if (moved) {
    const legacy = rows(snapshot.trades).filter((item) => item?.isIpo === true && !state.trades.some((trade) => trade.id === idOf(item)));
    result.trades = rows(snapshot.trades).filter((item) => !legacy.includes(item));
    tombs.tradeIds = [...new Set([...rows(tombs.tradeIds).map(String), ...legacy.map(idOf)])];
    const stored = new Set(rounds.map((item, index) => cleanRound(item, index)?.id));
    rounds = [...rounds, ...state[FAMILY].filter((item) => item.id !== id && !stored.has(item.id)).map((item) => findRound(snapshot, item.id).raw)];
  }
  result[FAMILY] = [...rounds, ...(record ? [record] : [])].sort((left, right) => `${formatDateLabel(right?.buyDate)}|${right?.id}`.localeCompare(`${formatDateLabel(left?.buyDate)}|${left?.id}`));
  const gone = rows(tombs.ipoRoundIds).map(String);
  if (!record) tombs.ipoRoundIds = [...new Set([...gone, id])];
  else if (gone.includes(id)) { tombs.ipoRoundIds = gone.filter((item) => item !== id); restores.push(`${FAMILY}|${id}`); }
  if (Object.keys(tombs).length || snapshot.recordTombstones) result.recordTombstones = tombs;
  if (state.currentCashCny !== null) { result.currentCashCny = state.currentCashCny; result.currentCashAsOfDate = state.currentCashAsOfDate; }

  const sum = (side) => roundMoney(Object.values(legs[side]).reduce((total, value) => total + value, 0));
  const one = leg ? (next || clean).sells.find((sell) => sell.id === leg) || clean?.sells.find((sell) => sell.id === leg) : null;
  return {
    snapshot: result, removes, restores, before, year: 0, symbols: [], family: FAMILY, dividends: { changes: [], kept: [] }, scope, ipo: { leg: leg || '', name: (next || clean).name },
    revision: {
      id: `rv_${op}`, at: stamp, action, ...(undoes ? { undoes } : {}), family: FAMILY, recordId: id, ...(leg ? { leg } : {}), date: one ? one.date : (next || clean).buyDate,
      before: raw || null, after: record, tracked: { before: sum('before'), after: sum('after') }, legs, cashOn, cashBase: base, others: []
    }
  };
}
/* 前后对照：剩多少股、在途成本、已实现，以及这一笔卖出本身的净收、结转成本和收益 */
export function ipoEffect({ leg, name }, before, after) {
  const pick = (key) => [before.round?.[key] ?? 0, after.round?.[key] ?? 0];
  const sale = (round) => { const item = round?.sells.find((sell) => sell.id === leg); return item ? { netCny: item.proceedsCny, costCny: item.costCny, realizedCny: item.realizedPnlCny } : null; };
  return { name, shares: pick('remainingShares'), costCny: pick('remainingCostCny'), realizedCny: pick('realizedPnlCny'), ...(leg ? { sale: sale(after.round) || sale(before.round) } : { paidCny: after.round?.costCny ?? 0 }) };
}
