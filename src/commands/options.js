/* 卖出的期权（J1）：开仓、确认接货或交股、更新估值，以及更正、删除和撤销。
   一张合约是一条记录，开仓和每次了结都在里面，现金各记各的，动哪一笔就只冲哪一笔。
   接货按行权价另记一笔普通买入，和合约在同一次保存里写进去，要么都成，要么都没有。
   已经记过那笔买入的，只关联，不再买一次，也不再付一次钱；取消关联只去掉关联。
   价内、到期都不会自己变成交易，用户确认了才记。
   买回平仓只动现金；到期作废只把剩下的权利金算成已实现，现金不动。
   展期是买回一张、同时卖出一张新的（J3）：两边各是一笔，各有各的单号和费用，在同一次保存里写进去，撤销也一起撤。
   意图：{ kind: 'roll', option, values }、{ kind: 'option', id?, seen?, values }、{ kind: 'assign' | 'close' | 'expire', option, id?, seen?, values }、{ kind: 'quote', option, seen?, values } */
import { state } from '../state.js';
import { formatDateLabel, roundMoney } from '../utils.js';
import { rateOn } from '../selectors/arrivals.js';
import { CARD, EVENTS, cleanOption, leftOn, linkOf, linkable, linkedShares, priceFrom } from '../selectors/options.js';
import { measure } from '../selectors/read-model.js';
import { EPSILON, IMPACT, amount, byDate, canUndo, cashBase, dateOf, dayOf, followsDate, idOf, legsOf, moveCash, rows, sameRecord, seenOf, stampAfter, stop, text, trackedBack, trackedNow } from './basis.js';
import { currencyOf, numberOf, symbolOf } from './security.js';

const FAMILY = 'options';
const FAR = '9999-12-31';
const SETTLE_DAYS = 7; // 到期后几天内交收完
const blank = (value) => value === undefined || value === null || String(value).trim() === '';
const later = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const six = (value) => Number(value.toFixed(6));

/* 正数，存下来不会变成 0 */
function size(values, field) {
  const value = six(amount(values, field));
  if (value < EPSILON) stop('too-small', { field });
  return value;
}
/* 张数是整数 */
function whole(values, field) {
  const value = amount(values, field);
  if (!Number.isInteger(value)) stop('not-whole', { field });
  return value;
}
/* 券商成交单上的编号。同一个编号只能记一次，靠它分得清是重复记了，还是真有两笔一样的 */
const refOf = (values) => String(values.ref ?? '').trim().slice(0, 60);
const feeOf = (values) => (blank(values.fee) ? 0 : roundMoney(amount(values, 'fee', { open: false })));
const rateIn = (values, currency) => (currency === 'CNY' ? 1 : size(values, 'fxRate'));
/* 汇率是账上那天记着的，还是自己填的 */
const rateFrom = (currency, date, value) => { const own = rateOn(currency, date); return Math.abs(own.value - value) < EPSILON ? own.from : 'typed'; };

function optionFields(values, today) {
  const symbol = symbolOf(values.symbol);
  if (!symbol) stop('blank', { field: 'symbol' });
  if (!['put', 'call'].includes(values.right)) stop('blank', { field: 'right' });
  const currency = ['CNY', 'HKD', 'USD'].includes(values.currency) ? values.currency : currencyOf(symbol);
  const date = dateOf(values, today);
  const expiry = formatDateLabel(values.expiry);
  if (!expiry) stop('blank', { field: 'expiry' });
  if (expiry < date) stop('expiry-early', { field: 'expiry', date });
  const settledOn = formatDateLabel(values.settledOn);
  if (settledOn && settledOn < date) stop('settled-early', { field: 'settledOn', date });
  // 填了整笔净额就以它为准，每股价只留作参考
  const net = blank(values.net) ? null : roundMoney(size(values, 'net'));
  const price = net !== null && blank(values.price) ? 0 : size(values, 'price');
  const fields = {
    symbol, right: values.right, side: 'short', expiry, strike: size(values, 'strike'), contracts: whole(values, 'contracts'), multiplier: size(values, 'multiplier'), multiplierFrom: String(values.multiplierFrom || 'typed'),
    currency, date, settledOn, price, net, fee: net === null ? feeOf(values) : 0, fxRate: rateIn(values, currency), included: values.included === true || values.included === 'yes',
    code: String(values.code ?? '').trim().slice(0, 40), ref: refOf(values), note: String(values.note ?? '').trim()
  };
  if (net === null && roundMoney(price * fields.contracts * fields.multiplier) <= fields.fee) stop('fee-too-large', { field: 'fee' });
  return fields;
}
/* 券商持仓卡上的数。带着正负号，照原样收 */
function cardOf(values) {
  const card = {};
  CARD.forEach((key) => {
    const field = `card:${key}`;
    if (blank(values[field])) return;
    const value = numberOf(values[field]);
    if (value === null) stop('not-number', { field });
    card[key] = value;
  });
  return Object.keys(card).length ? card : null;
}
function quoteFields(values, today, option) {
  const date = dateOf(values, today);
  if (date < option.date) stop('before-open', { field: 'date', date: option.date });
  const card = cardOf(values);
  const shares = (card?.contracts ? Math.abs(card.contracts) : leftOn(option, date)) * option.multiplier;
  // 有整笔市值就按它算，单价填了也不盖过它：收盘价乘股数不等于券商给的市值
  const own = blank(values.price) || (card && !blank(card.value) && shares) ? card && priceFrom(card, shares) : { price: six(amount(values, 'price', { open: false })), from: 'typed' };
  if (!own) stop('blank', { field: 'price' });
  const settled = option.events.filter((item) => item.date === date).reduce((total, item) => total + item.contracts, 0);
  return { date, price: own.price, from: own.from, ...(card ? { card } : {}), ...(card && !card.contracts ? { settled } : {}) };
}

/* 展期一页里，新合约的几项另起了名字。换成开仓认得的，出了问题再换回来，好指到那一格 */
const ROLL = { price: 'newPrice', fee: 'newFee', ref: 'newRef' };
const SHARED = ['date', 'contracts', 'expiry', 'strike', 'fxRate'];
const newLeg = (values) => Object.fromEntries([...SHARED.map((key) => [key, values[key]]), ...Object.entries(ROLL).map(([key, name]) => [key, values[name]])].filter(([, value]) => value !== undefined));
const oldLeg = ({ expiry, strike, newPrice, newFee, newRef, ...values }) => values;

/* 填的内容是不是和已经存下的那次一样 */
const OPEN = ['symbol', 'right', 'expiry', 'strike', 'contracts', 'multiplier', 'currency', 'date', 'settledOn', 'price', 'net', 'fee', 'fxRate', 'included', 'code', 'ref', 'note'];
const openOf = (record) => Object.fromEntries([...OPEN, 'multiplierFrom'].map((key) => [key, record[key] === 0 && key === 'price' ? '' : record[key]]));
export function optionContent(kind, values, record, leg, day = '', opened = null) {
  if (kind === 'roll') return Boolean(opened) && optionContent('close', oldLeg(values), record, leg) && optionContent('option', newLeg(values), opened);
  const alike = (read, own) => { try { return text(read({ ...own, ...values })) === text(read(own)); } catch (error) { if (error.detail) return false; throw error; } };
  if (kind === 'option') return alike((one) => optionFields(one, FAR), openOf(record));
  const clean = cleanOption(record);
  if (kind === 'quote') { try { const next = quoteFields({ date: day, ...values }, FAR, clean); return rows(record.quotes).some((item) => text(item) === text(next)); } catch (error) { if (error.detail) return false; throw error; } }
  const event = clean.events.find((item) => item.id === leg);
  if (!event) return false;
  if (!blank(values.trade) && (values.trade === 'new' ? !event.made : values.trade !== event.trade)) return false;
  if (event.kind === 'expire') return alike((one) => whole(one, 'contracts'), event);
  return alike((one) => [event.made || event.kind === 'close' ? formatDateLabel(one.date) : event.date, whole(one, 'contracts'), feeOf(one), rateIn(one, clean.currency), refOf(one), ...(event.kind === 'close' ? [size(one, 'price')] : [])], event);
}

const find = (snapshot, id) => ({ raw: rows(snapshot[FAMILY]).find((item) => idOf(item) === id), clean: rows(state[FAMILY]).find((item) => item.id === id) });
export const sideOf = (right) => (right === 'put' ? 'buy' : 'sell');

/* 接货带出来的那笔买入，后来有没有单独改过。改过的归用户，不跟着合约一起删 */
function ownTrade(snapshot, event) {
  const raw = event.made && rows(snapshot.trades).find((item) => idOf(item) === event.trade);
  const last = raw && rows(snapshot.revisions).findLast((item) => item.family === 'trades' && item.recordId === event.trade);
  return Boolean(last?.lead && last.after && sameRecord(raw, last.after));
}

/* 这一次了结哪几张。更正时自己原来占的不算 */
function which({ values, id: known, kind }, clean, op) {
  const old = known ? clean.events.find((item) => item.id === known) : null;
  if (known && old?.kind !== kind) stop('gone');
  const contracts = whole(values, 'contracts');
  const id = old?.id || `oe_${op}`;
  const others = clean.events.filter((item) => item !== old);
  const left = six(clean.contracts - others.reduce((sum, item) => sum + item.contracts, 0));
  if (contracts > left) stop('option-over', { field: 'contracts', contracts: left });
  return { old, id, contracts };
}
const withEvent = (raw, old, event) => (old ? rows(raw.events).map((item) => (item.id === event.id ? event : item)) : [...rows(raw.events), event]);
const eventIn = (raw, old, id) => (old ? rows(raw.events).find((item) => item.id === id) : { id, cashTrackedCny: null });

/* 买回平仓，或到期没有被行权。作废算在到期那天，还没到期的不能先记 */
function finished(intent, { raw, clean }, { today, stamp, op }) {
  const { values, kind } = intent;
  const { old, id, contracts } = which(intent, clean, op);
  let fields;
  if (kind === 'expire') {
    if (today < clean.expiry) stop('not-expired', { field: 'contracts', date: clean.expiry });
    fields = { kind, date: clean.expiry, contracts, price: 0, fee: 0, fxRate: clean.currency === 'CNY' ? 1 : six(rateOn(clean.currency, clean.expiry).value) || clean.fxRate };
  } else {
    const date = dateOf(values, today);
    if (date < clean.date) stop('before-open', { field: 'date', date: clean.date });
    if (date > clean.expiry) stop('after-expiry', { field: 'date', date: clean.expiry, own: 'close' });
    fields = { kind, date, contracts, price: size(values, 'price'), fee: feeOf(values), fxRate: rateIn(values, clean.currency), ref: refOf(values) };
  }
  // 作废没有收付，汇率只是照存，不算改动
  if (old && Object.keys(fields).every((key) => fields[key] === old[key] || (kind === 'expire' && key === 'fxRate'))) stop('unchanged');
  const event = { ...eventIn(raw, old, id), ...fields, fxFrom: rateFrom(clean.currency, fields.date, fields.fxRate), trade: '', made: false };
  return { action: old ? 'edit' : 'add', leg: id, deal: null, next: { ...raw, events: withEvent(raw, old, event), updatedAt: stamp } };
}

/* 展期：买回这几张，同一天按新的到期日或行权价再卖出同样多张。正股、方向、每张股数和币种不变。
   新合约记下是从哪一次买回接过来的，两边以后各改各的 */
function rolledOver(snapshot, intent, found, options) {
  const { values } = intent;
  const { clean } = found;
  const done = finished({ kind: 'close', values: oldLeg(values) }, found, options);
  const opened = { ...newLeg(values), symbol: clean.symbol, right: clean.right, multiplier: clean.multiplier, multiplierFrom: 'contract', currency: clean.currency };
  try {
    const next = optionFields(opened, options.today);
    if (next.expiry === clean.expiry && next.strike === clean.strike) stop('roll-same', { field: 'expiry' });
    if (next.ref && next.ref === refOf(values)) stop('same-ref', { field: 'ref', date: next.date });
  } catch (error) { if (error.detail) error.detail = { ...error.detail, field: ROLL[error.detail.field] || error.detail.field }; throw error; }
  return { ...done, deal: { kind: 'option', values: opened, from: { option: clean.id, leg: done.leg } } };
}

/* 确认接货或交股。新记一笔，或关联已经记过的那笔 */
function assigned(snapshot, intent, { raw, clean }, { today, stamp, op }) {
  const { values } = intent;
  const { old, id, contracts } = which(intent, clean, op);
  const [fee, fxRate] = [feeOf(values), rateIn(values, clean.currency)];
  const shares = six(contracts * clean.multiplier);
  const picks = linkable(clean, { trades: state.trades, options: state.options, contracts, event: id });
  let [link, made] = old ? [old.trade, old.made] : ['', true];
  if (!old && !blank(values.trade) && values.trade !== 'new') { if (!picks.some((item) => item.id === values.trade)) stop('not-linkable', { field: 'trade' }); [link, made] = [values.trade, false]; }
  // 账上已经有说得通的那笔，先问清是不是它，免得同一次接货买两遍
  else if (!old && picks.length && values.trade !== 'new') stop('choose-trade', { field: 'trade', list: picks.map((item) => item.id) });
  if (old && !made && link && !picks.some((item) => item.id === link)) stop('not-linkable', { field: 'contracts' });
  const date = made ? dateOf(values, today) : state.trades.find((item) => item.id === link).date;
  if (date < clean.date) stop('before-open', { field: 'date', date: clean.date });
  if (date > later(clean.expiry, SETTLE_DAYS)) stop('after-expiry', { field: 'date', date: clean.expiry });
  const fields = { kind: 'assign', date, contracts, fee, fxRate, ref: refOf(values) };
  if (old && Object.keys(fields).every((key) => fields[key] === old[key])) stop('unchanged');
  let deal = null;
  if (made && !old) {
    const bucket = state.holdings.find((item) => item.symbol === clean.symbol)?.bucket === 'income' ? 'income' : 'core';
    link = `tr_${op}_t`;
    deal = { kind: 'trade', values: { symbol: clean.symbol, side: sideOf(clean.right), date, shares, price: clean.strike, currency: clean.currency, fxRate, feeCny: 0, bucket, note: '' } };
  } else if (made && (date !== old.date || contracts !== old.contracts || fxRate !== old.fxRate)) {
    // 那笔买入单独改过，就不能再从合约这边盖掉
    if (!ownTrade(snapshot, old)) stop('trade-changed', { field: 'date' });
    const trade = state.trades.find((item) => item.id === link);
    deal = { kind: 'trade', id: link, values: { ...trade, date, shares, fxRate } };
  }
  const event = { ...eventIn(raw, old, id), ...fields, fxFrom: rateFrom(clean.currency, date, fxRate), trade: link, made };
  return { action: old ? 'edit' : 'add', leg: id, deal, next: { ...raw, events: withEvent(raw, old, event), updatedAt: stamp } };
}

function readIntent(snapshot, intent, options) {
  const { today, stamp, op } = options;
  const list = rows(snapshot.revisions);
  if (intent.kind === 'undo') {
    const past = list.find((item) => item.id === intent.id);
    if (!past) stop('gone');
    if (!canUndo(list, past)) stop('later-change', { family: FAMILY });
    const found = find(snapshot, past.recordId);
    if (Boolean(found.raw) !== Boolean(past.after) || (found.raw && !sameRecord(found.raw, past.after))) stop('later-change', { family: FAMILY });
    return { ...found, action: 'undo', undoes: past.id, id: past.recordId, leg: past.leg, past, next: past.before ? { ...past.before, updatedAt: stamp } : null, deal: rows(past.carries).length && (!past.rolled || list.some((item) => item.id === past.carries[0])) ? { kind: 'undo', id: past.carries[0], ...(past.rolled ? { rolled: past.rolled } : {}) } : null };
  }
  if (intent.kind === 'option' && !intent.id) {
    const id = `op_${op}`;
    const fields = optionFields(intent.values, today);
    return { action: 'add', id, next: { id, ...fields, fxFrom: rateFrom(fields.currency, fields.date, fields.fxRate), ...(intent.from ? { rolledFrom: intent.from } : {}), events: [], quotes: [], cashTrackedCny: null, createdAt: stamp, updatedAt: stamp } };
  }
  const id = [...EVENTS, 'quote', 'roll'].includes(intent.kind) ? intent.option || intent.values.option : intent.id;
  const found = find(snapshot, id);
  const { raw, clean } = found;
  if (!raw || !clean) stop('gone');
  if (intent.kind === 'remove' && intent.leg && !clean.events.some((item) => item.id === intent.leg)) stop('gone');
  if (intent.seen !== undefined && intent.seen !== seenOf(raw)) stop('changed-elsewhere');
  if (intent.kind === 'assign') return { ...found, id, ...assigned(snapshot, intent, found, options) };
  if (['close', 'expire'].includes(intent.kind)) return { ...found, id, ...finished(intent, found, options) };
  if (intent.kind === 'roll') return { ...found, id, ...rolledOver(snapshot, intent, found, options) };
  if (intent.kind === 'quote') {
    const quote = quoteFields(intent.values, today, clean);
    if (rows(raw.quotes).some((item) => text(item) === text(quote))) stop('unchanged');
    return { ...found, action: 'edit', id, quote: quote.date, next: { ...raw, quotes: [...rows(raw.quotes).filter((item) => formatDateLabel(item?.date) !== quote.date), quote].sort((left, right) => (left.date < right.date ? -1 : 1)), updatedAt: stamp } };
  }
  if (intent.kind === 'remove') {
    if (!intent.leg) {
      // 接货带着股票买卖，先逐次拿掉，不一次删一串
      if (clean.events.length) stop('option-settled', { field: '' });
      return { ...found, action: 'remove', id, next: null };
    }
    const event = clean.events.find((item) => item.id === intent.leg);
    const own = ownTrade(snapshot, event);
    return { ...found, action: 'remove', id, leg: intent.leg, kept: event.made && !own ? event.trade : '', deal: own ? { kind: 'remove', family: 'trades', id: event.trade } : null, next: { ...raw, events: rows(raw.events).filter((item) => item.id !== intent.leg), updatedAt: stamp } };
  }
  const fields = optionFields(intent.values, today);
  if (OPEN.every((key) => (fields[key] ?? '') === (clean[key] ?? ''))) stop('unchanged');
  // 已经了结过的，合约本身不能再变成另一张
  const fixed = clean.events.length && ['symbol', 'right', 'strike', 'multiplier', 'currency'].find((key) => fields[key] !== clean[key]);
  if (fixed) stop('option-settled', { field: fixed });
  const moved = fields.expiry !== clean.expiry && clean.events.some((item) => item.kind === 'expire');
  if (moved && today < fields.expiry) stop('not-expired', { field: 'expiry', date: fields.expiry });
  const events = moved ? { events: rows(raw.events).map((item) => (item?.kind === 'expire' ? { ...item, date: fields.expiry } : item)) } : {};
  return { ...found, action: 'edit', id, next: { ...raw, ...fields, ...events, fxFrom: rateFrom(fields.currency, fields.date, fields.fxRate), updatedAt: stamp } };
}

/* 同一张成交单不记两次。只看这张合约里的编号有没有在别处用过，以前就重复的不拦别的改动 */
function checkRef(option) {
  const own = [option, ...option.events].filter((item) => item.ref);
  const used = rows(state[FAMILY]).filter((item) => item.id !== option.id).flatMap((item) => [item, ...item.events]);
  own.forEach((item, index) => { const same = [...used, ...own.slice(0, index)].find((one) => one.ref === item.ref); if (same) stop('same-ref', { field: 'ref', date: same.date }); });
}
/* 账上有没有一张一模一样的。可能是真的又开了一张，只提醒，不拦 */
const again = (option) => rows(state[FAMILY]).some((item) => item.id !== option.id && ['symbol', 'right', 'expiry', 'strike', 'date', 'price', 'net', 'contracts'].every((key) => item[key] === option[key]) && !(item.ref && option.ref));
/* 张数不能多过开仓，了结不能早于开仓 */
function check(option) {
  const settled = option.events.reduce((sum, item) => sum + item.contracts, 0);
  if (settled > option.contracts + EPSILON) stop('option-over', { field: 'contracts', contracts: settled, own: 'open' });
  const early = option.events.find((item) => item.date < option.date);
  if (early) stop('before-open', { field: 'date', date: early.date, own: 'open' });
  // 到期日改早了，买回和接货就落在到期以后。作废跟着新的到期日走
  checkRef(option);
  const late = option.events.find((item) => item.date > (item.kind === 'assign' ? later(option.expiry, SETTLE_DAYS) : option.expiry));
  if (late) stop('expiry-early', { field: 'expiry', date: late.date, own: late.kind });
}
/* 关联着的那笔买卖要在、要够 */
function checkLinks(option) {
  option.events.filter((item) => item.trade).forEach((item) => {
    const trade = state.trades.find((one) => one.id === item.trade);
    if (!trade) stop('trade-gone');
    if (linkedShares(state.options, trade.id) > trade.shares + EPSILON) stop('not-linkable', { field: 'contracts' });
  });
}
/* 被合约用着的买卖，不能单独删掉或改成对不上。费用、汇率、归仓和备注照样能改 */
export function guardLinked(clean, next) {
  const link = clean && linkOf(rows(state[FAMILY]), clean.id);
  if (!link) return;
  const { option } = link;
  if (!next) stop('linked-option', { option: option.id, symbol: option.symbol });
  const field = ['symbol', 'side', 'currency', 'price', 'date'].find((key) => next[key] !== clean[key]) || (next.shares < linkedShares(state[FAMILY], clean.id) - EPSILON ? 'shares' : '');
  if (field) stop('linked-option', { field, option: option.id, symbol: option.symbol });
}

/* 有意去掉的几项要说明，存储层才不当成丢失 */
function dropped(from, to, id) {
  if (!to) return [];
  const lost = (before, after, path) => Object.keys(before).filter((key) => !['events', 'quotes'].includes(key) && !blank(before[key]) && blank(after[key])).map((key) => `${FAMILY}|${id}|${path}${key}`);
  const events = rows(from.events).flatMap((event) => { const kept = rows(to.events).find((item) => item.id === event.id); return kept ? lost(event, kept, `events/${event.id}/`) : [`${FAMILY}|${id}|events/${event.id}`]; });
  const quotes = rows(from.quotes).flatMap((quote) => {
    const kept = rows(to.quotes).find((item) => item.date === quote.date);
    if (!kept) return [`${FAMILY}|${id}|quotes/${quote.date}`];
    return quote.card ? (kept.card ? Object.keys(quote.card).filter((key) => !Object.hasOwn(kept.card, key)).map((key) => `${FAMILY}|${id}|quotes/${quote.date}/card/${key}`) : [`${FAMILY}|${id}|quotes/${quote.date}/card`]) : [];
  });
  return [...lost(from, to, ''), ...events, ...quotes];
}

/* build 是记买卖的那一套，接货带出的买入用它算：现金、库存、持仓、派息都和手记的一笔一样 */
export function buildOption(snapshot, intent, options) {
  const { now, op, build } = options;
  const list = rows(snapshot.revisions);
  const stamp = stampAfter(now, list);
  const { action, undoes, id, leg, raw, clean, next: wanted, past, deal = null, kept = '', quote = '' } = readIntent(snapshot, intent, { ...options, stamp });
  const next = wanted && cleanOption({ ...wanted, id });
  if (next && ['add', 'edit'].includes(action)) check(next);
  const { symbol } = next || clean;
  // 展期带出的是另一张合约，接货带出的是一笔买卖
  const rolled = deal?.from ? `op_${op}_t` : deal?.rolled || '';
  const scope = { symbols: deal && !rolled ? [symbol] : [], option: id, ...(rolled ? { rolled } : {}), account: true };
  const before = measure(scope);
  const [cashOn, base, closed] = [state.currentCashCny === null ? null : state.currentCashAsOfDate, cashBase(), state.cashDayClosed];

  /* 现金逐笔算：没动过的那几笔原样留着 */
  const [old, fresh] = [clean, next].map((item) => new Map(legsOf(FAMILY, item).map((one) => [one.key, one])));
  const legs = { before: {}, after: {} };
  old.forEach(({ kind, item }, key) => { legs.before[key] = trackedNow(kind, item); });
  const marks = new Map();
  const facts = ({ kind, item }) => text([dayOf(kind, item), IMPACT[kind](item)]);
  // 先都算好再动余额，动了一笔，后面几笔就认不出原来的基准了
  [...new Set([...old.keys(), ...fresh.keys()])].map((key) => {
    const [from, to] = [old.get(key), fresh.get(key)];
    if (from && to && facts(from) === facts(to)) return { key, same: from };
    if (past) return { key, from, to, tracked: trackedBack(list, past, { family: FAMILY, key, now: from && { ...from, round: clean }, next: to }) };
    // 校准时已经在账上的不再动；其余的，改了日期就按新日期算
    return { key, from, to, tracked: from && to && state.currentCashCny !== null && (legs.before[key] || followsDate(list, FAMILY, clean, key)) ? byDate(to.kind, to.item) : undefined };
  }).forEach(({ key, same, from, to, tracked }) => {
    if (same) { marks.set(key, same.item.cashTrackedCny ?? null); legs.after[key] = legs.before[key]; return; }
    moveCash((to || from).kind, from?.item || null, to?.item || null, tracked);
    if (to) { marks.set(key, to.item.cashTrackedCny ?? null); legs.after[key] = trackedNow(to.kind, to.item); }
  });
  const marked = (item, key) => { const mark = marks.get(key) ?? null; return mark === null && item.cashTrackedCny === undefined ? item : { ...item, cashTrackedCny: mark }; };
  const record = wanted && { ...marked(wanted, 'open'), id, events: rows(wanted.events).map((event) => marked(event, event.id)) };
  state[FAMILY] = [...rows(state[FAMILY]).filter((item) => item.id !== id), ...(record ? [cleanOption(record)] : [])];

  let result = { ...snapshot, [FAMILY]: [...rows(snapshot[FAMILY]).filter((item) => idOf(item) !== id), ...(record ? [record] : [])].sort((left, right) => `${right?.date}|${right?.id}`.localeCompare(`${left?.date}|${left?.id}`)) };
  const removes = raw ? dropped(raw, record, id) : [];
  const restores = [];
  const tombs = { ...(snapshot.recordTombstones || {}) };
  const gone = rows(tombs.optionIds).map(String);
  if (!record) tombs.optionIds = [...new Set([...gone, id])];
  else if (gone.includes(id)) { tombs.optionIds = gone.filter((item) => item !== id); restores.push(`${FAMILY}|${id}`); }
  if (Object.keys(tombs).length || snapshot.recordTombstones) result.recordTombstones = tombs;
  if (state.currentCashCny !== null) { result.currentCashCny = state.currentCashCny; result.currentCashAsOfDate = state.currentCashAsOfDate; }

  let own = null;
  try { own = deal && (rolled ? buildOption : build)(result, deal, { ...options, op: `${op}_t`, linked: true }); } catch (error) { if (deal?.from && error.detail) error.detail = { ...error.detail, field: ROLL[error.detail.field] || error.detail.field }; throw error; }
  if (own) result = own.snapshot;
  if (record) checkLinks(cleanOption(record));

  const sum = (side) => roundMoney(Object.values(legs[side]).reduce((total, value) => total + value, 0));
  const event = leg ? (next || clean).events.find((item) => item.id === leg) || clean?.events.find((item) => item.id === leg) : null;
  const revision = {
    id: `rv_${op}`, at: stamp, action, ...(undoes ? { undoes } : {}), family: FAMILY, recordId: id, ...(leg ? { leg } : {}), ...(quote ? { quote } : {}), ...(own ? { carries: [own.revision.id] } : {}), ...(own && rolled ? { rolled } : {}), date: event?.date || quote || (next || clean).date,
    before: raw || null, after: record, tracked: { before: sum('before'), after: sum('after') }, legs, cashOn, cashBase: base, others: []
  };
  return {
    snapshot: result, removes: [...removes, ...(own?.removes || [])], restores: [...restores, ...(own?.restores || [])], before, year: 0, symbols: scope.symbols, family: FAMILY, dividends: own?.dividends || { changes: [], kept: [] }, scope, closed,
    ...(own?.early ? { early: own.early, since: own.since } : {}), option: { id, leg: leg || '', quote, kept, twin: action === 'add' && !leg && again(next), trade: own && !rolled ? own.revision : null }, revision, ...(own ? { revisions: [revision, { ...own.revision, lead: revision.id }] } : {})
  };
}

/* 前后对照：剩几张、欠多少、净资产，以及这一次了结收付了多少。
   不带这次新起的编号：保存时会拿它和预览逐字比，编号不同会被当成账本变了 */
export function optionEffect({ leg, quote, kept, twin }, before, after) {
  const [was, now] = [before.option, after.option];
  const one = now || was;
  const found = leg ? (now?.events.find((item) => item.id === leg) || was?.events.find((item) => item.id === leg)) : null;
  const event = found && (({ id: own, trade, rolledTo, ...facts }) => ({ ...facts, linked: Boolean(trade) }))(found);
  // 展期：新合约收多少、买回付多少、合起来净收付多少。和这次已实现的分开写
  const fresh = after.rolled || before.rolled;
  const both = [before, after].map((side) => roundMoney((side.option?.owedCny ?? 0) + (side.rolled?.owedCny ?? 0)));
  const roll = fresh && event && { expiry: fresh.expiry, strike: fresh.strike, contracts: fresh.contracts, shares: fresh.shares, received: fresh.received, receivedCny: fresh.receivedCny, paid: roundMoney(-event.cash), net: roundMoney(fresh.received + event.cash), netCny: roundMoney(fresh.receivedCny + event.cashCny), due: fresh.due, dueCny: fresh.dueCny, ...(fresh.cover ? { cover: fresh.cover } : {}) };
  return {
    symbol: one.symbol, right: one.right, strike: one.strike, expiry: one.expiry, currency: one.currency, multiplier: one.multiplier, contracts: one.contracts,
    left: [was?.left ?? 0, now?.left ?? 0], owedCny: both, netCny: [before.netCny, after.netCny], received: one.received, receivedCny: one.receivedCny, included: one.included, dueCny: one.dueCny, due: one.due, shares: one.shares,
    ...(now?.cover ? { cover: now.cover } : {}), ...(event ? { event } : {}), ...(roll ? { roll } : {}), ...(quote ? { quote: one.quote, gain: one.gain } : {}), ...(kept ? { kept } : {}), ...(twin ? { twin } : {})
  };
}
