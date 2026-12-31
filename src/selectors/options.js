/* 卖出的期权（J1）：一张合约记录从开仓到了结的每一步，欠多少、赚多少都从这里算。只读，不写存储。
   一条记录是一次开仓，张数可以分几次了结，每次是 events 里的一笔。开仓和每次了结各有各的现金，只算一次。
   没了结的合约是负债：照不晚于那天的最近一次估值算，没有估值就按开仓价，都写明是哪天的、依据什么，不当成零。
   接货、交股按行权价另记一笔普通买卖，股票归股票，权利金归期权，两边不重复。
   原币是什么就存什么。收付的钱用当天的汇率，估值用估值那天的汇率。 */
import { formatDateLabel, normalizeSymbol, roundMoney, roundTo, safeNumber } from '../utils.js';

const SMALL = 0.000001;
const RIGHTS = new Set(['put', 'call']);
export const EVENTS = ['assign', 'close', 'expire'];
const CURRENCIES = ['CNY', 'HKD', 'USD'];
const rows = (value) => (Array.isArray(value) ? value : []);
const known = (value) => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));
const numberOr = (value, other = null) => (known(value) ? Number(value) : other);
const size = (value) => Math.max(0, roundTo(safeNumber(value, 0), 6));
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const mark = (value) => (value === undefined || value === null ? null : roundMoney(value));
const nameOf = (value, other) => (typeof value === 'string' && value.trim() ? value.trim() : other);
const word = (value) => (typeof value === 'string' ? value : '');

/* 券商持仓卡上的几项。张数、成本基础和市值带着正负号，照原样存；整笔的数没有舍入过，比均价乘股数准 */
export const CARD = ['contracts', 'average', 'basis', 'value', 'mark', 'close', 'bid', 'ask', 'day'];
function cleanQuote(raw) {
  const date = formatDateLabel(raw?.date);
  const price = numberOr(raw?.price);
  if (!date || price === null || price < 0) return null;
  const card = raw.card && typeof raw.card === 'object' ? Object.fromEntries(CARD.map((key) => [key, numberOr(raw.card[key])]).filter(([, value]) => value !== null)) : null;
  return { ...raw, date, price, from: word(raw.from) || 'mark', ...(card ? { card } : {}) };
}

/* 一张持仓卡说的是几张。卡上写了张数的以卡为准；没写的，就是记卡那时还剩的。settled 是同一天里记卡以前已经了结的张数 */
export function cardCount({ date, card, settled }, contracts, events) {
  if (Math.abs(card?.contracts ?? 0) > SMALL) return Math.abs(card.contracts);
  const on = (pick) => sum(events.filter(pick), (item) => item.contracts);
  const same = on((item) => item.date === date);
  return Math.max(0, roundTo(contracts - on((item) => item.date < date) - Math.min(same, settled ?? same), 6));
}
/* 从原文读一张合约。认不出方向、标的、到期日、行权价、乘数或张数的给空，不猜 */
export function cleanOption(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const right = word(raw.right).trim().toLowerCase();
  const symbol = normalizeSymbol(raw.symbol);
  const [date, expiry] = [formatDateLabel(raw.date), formatDateLabel(raw.expiry)];
  const [strike, multiplier, contracts] = [size(raw.strike), size(raw.multiplier), size(raw.contracts)];
  if (!RIGHTS.has(right) || !symbol || !date || !expiry || !strike || !multiplier || !contracts) return null;
  const currency = CURRENCIES.includes(word(raw.currency).trim().toUpperCase()) ? raw.currency.trim().toUpperCase() : 'CNY';
  const rate = (value) => (currency === 'CNY' ? 1 : size(value) || 1);
  const events = rows(raw.events).map((item, order) => {
    const on = formatDateLabel(item?.date);
    const count = size(item?.contracts);
    if (!on || !count || !EVENTS.includes(item.kind)) return null;
    return {
      ...item, id: nameOf(item.id, `oe_${index + 1}_${order + 1}`), date: on, contracts: count, shares: roundTo(count * multiplier, 6), price: size(item.price), fee: roundMoney(size(item.fee)), fxRate: rate(item.fxRate),
      trade: word(item.trade), made: item.made === true, ref: word(item.ref).trim(), order, cashTrackedCny: mark(item.cashTrackedCny)
    };
  }).filter(Boolean).sort((left, right_) => (left.date === right_.date ? left.order - right_.order : left.date < right_.date ? -1 : 1)).map(({ order, ...item }) => item);
  const quotes = new Map();
  rows(raw.quotes).map(cleanQuote).filter(Boolean).forEach((item) => {
    if (!item.card) { quotes.set(item.date, item); return; }
    // 卡上有整笔市值的，每次按它现算：每张股数或张数后来改对了，折出来的单价跟着变，整笔的数不变
    const covers = cardCount(item, contracts, events);
    const whole = known(item.card.value) ? priceFrom(item.card, covers * multiplier) : null;
    quotes.set(item.date, { ...item, covers, ...(whole?.from === 'value' ? whole : {}) });
  });
  return {
    ...raw, id: nameOf(raw.id, `op_${index + 1}`), symbol, right, side: 'short', expiry, strike, currency, multiplier, contracts, date,
    price: size(raw.price), net: known(raw.net) ? Number(raw.net) : null, fee: roundMoney(size(raw.fee)), fxRate: rate(raw.fxRate), included: raw.included === true, code: word(raw.code).trim(), ref: word(raw.ref).trim(), note: word(raw.note),
    events, quotes: [...quotes.values()].sort((left, right_) => (left.date < right_.date ? -1 : 1)), cashTrackedCny: mark(raw.cashTrackedCny), createdAt: word(raw.createdAt), updatedAt: word(raw.updatedAt)
  };
}
export const readOptions = (snapshot) => rows(snapshot?.options).map(cleanOption).filter(Boolean);

/* ── 钱 ── 原币。填了整笔净额的以它为准：那是成交单上真正收到的数，已经扣过费用 */
export const sharesOf = (option) => roundTo(option.contracts * option.multiplier, 6);
export const openedFor = (option) => roundMoney(option.net ?? (roundMoney(option.price * sharesOf(option)) - option.fee));
export const settledFor = (event) => roundMoney((event.kind === 'close' ? -roundMoney(event.price * event.shares) : 0) - event.fee);
/* 折成人民币，用收付当天的汇率，以后不再重折 */
export const openedCny = (option) => roundMoney(openedFor(option) * option.fxRate);
export const settledCny = (event) => roundMoney(settledFor(event) * event.fxRate);
/* 动了多少现金。登记时余额里已经有了的，不再加一次 */
export const getOptionOpenCashCny = (option) => (option.included ? 0 : openedCny(option));
export const getOptionEventCashCny = settledCny;

/* ── 欠多少 ── */
/* 到那天收盘还剩几张。without 是那时还没记进账的几步 */
export function leftOn(option, date, without = null) {
  if (option.date > date || without?.has(option.id)) return 0;
  return Math.max(0, roundTo(option.contracts - sum(option.events.filter((item) => item.date <= date && !without?.has(item.id)), (item) => item.contracts), 6));
}
/* 那天用什么价估：不晚于那天的最近一次估值；一次都没有就按开仓价，不用以后的价倒推 */
export function quoteOn(option, date) {
  const last = option.quotes.findLast((item) => item.date <= date && item.date >= option.date);
  if (last) return last;
  const shares = sharesOf(option);
  return { date: option.date, price: option.price || (option.net !== null && shares ? option.net / shares : 0), from: 'open' };
}
export const owedNative = (option, date, without) => leftOn(option, date, without) * option.multiplier * quoteOn(option, date).price;
/* 折成人民币，用估值那天的汇率 */
export const owedOn = (option, date, rate, without) => roundMoney(owedNative(option, date, without) * rate);
/* 快照写下以后才登记、权利金却早就在余额里的合约，那天的净资产多算了这一份负债 */
export const unseenOwed = (options, date, rateOf, bookedOn) => optionsOwed(options.filter((item) => item.included && bookedOn(item) > date), date, rateOf);
/* 全部合约那天一共欠多少。rateOf 给出一种货币那天的汇率，不知道的用开仓时的 */
export const optionsOwed = (options, date, rateOf, without) => roundMoney(sum(options, (item) => owedOn(item, date, rateOf(item.currency, date) || item.fxRate, without)));

/* ── 每一步赚多少 ──
   开仓收的钱按张数分到每次了结，各笔加起来正好是全部，除不尽的一两分落在最后一笔 */
export function legsOfOption(option) {
  const [native, cny] = [openedFor(option), openedCny(option)];
  let [left, restNative, restCny] = [option.contracts, native, cny];
  const events = option.events.map((item) => {
    left = Math.max(0, roundTo(left - item.contracts, 6));
    const [keepNative, keepCny] = [native, cny].map((total) => (left > SMALL ? roundMoney(total * left / option.contracts) : 0));
    const [premium, premiumCny] = [roundMoney(restNative - keepNative), roundMoney(restCny - keepCny)];
    [restNative, restCny] = [keepNative, keepCny];
    const own = { ...item, left, premium, premiumCny, realized: roundMoney(premium + settledFor(item)), realizedCny: roundMoney(premiumCny + settledCny(item)) };
    // 经济成本另外列：行权价减去这几张净收的权利金。只用来看，不去改股票成本，否则权利金就算了两遍
    return item.kind === 'assign' ? { ...own, economic: roundTo(option.strike + (option.right === 'put' ? -1 : 1) * own.realized / item.shares, 6) } : own;
  });
  return { events, left, restNative, restCny, realized: roundMoney(sum(events, (item) => item.realized)), realizedCny: roundMoney(sum(events, (item) => item.realizedCny)) };
}

/* 券商持仓卡。累计浮盈按整笔的成本基础和市值算，当日盈亏已经在里面，不再加 */
export function cardOf(option, date) {
  const quote = quoteOn(option, date);
  const { card } = quote;
  if (!card) return null;
  const gain = known(card.basis) && known(card.value) ? roundMoney(Math.abs(card.basis) - Math.abs(card.value)) : null;
  return { date: quote.date, ...card, covers: quote.covers, price: quote.price, gain };
}
/* 券商卡片折成每股估值。整笔市值最准，其次标记价、买卖价中间、最近收盘 */
export function priceFrom(card, shares) {
  if (known(card.value) && shares > SMALL) return { price: Math.abs(card.value) / shares, from: 'value' };
  if (known(card.mark)) return { price: Number(card.mark), from: 'mark' };
  if (known(card.bid) && known(card.ask)) return { price: (Number(card.bid) + Number(card.ask)) / 2, from: 'middle' };
  return known(card.close) ? { price: Number(card.close), from: 'close' } : null;
}

/* ── 给页面用的一张合约 ── */
export function optionView(option, { today, rate }) {
  const legs = legsOfOption(option);
  const shares = roundTo(legs.left * option.multiplier, 6);
  const quote = quoteOn(option, today);
  const owed = owedNative(option, today);
  const card = legs.left > SMALL ? cardOf(option, today) : null;
  // 卡片说的正好是现在这几张，才用它的成本基础
  const byCard = card && card.gain !== null && Math.abs(card.covers - legs.left) < SMALL;
  return {
    id: option.id, symbol: option.symbol, right: option.right, expiry: option.expiry, strike: option.strike, currency: option.currency, multiplier: option.multiplier, contracts: option.contracts, left: legs.left, shares, code: option.code, ref: option.ref, note: option.note.trim(),
    date: option.date, price: option.price, net: option.net, fee: option.fee, fxRate: option.fxRate, included: option.included, received: openedFor(option), receivedCny: openedCny(option), cashCny: getOptionOpenCashCny(option),
    status: legs.left <= SMALL ? 'closed' : option.expiry < today ? 'expired' : 'open', due: roundMoney(shares * option.strike), dueCny: roundMoney(shares * option.strike * rate),
    quote: { date: quote.date, price: quote.price, from: quote.from }, owed: roundMoney(owed), owedCny: roundMoney(owed * rate), rate, card,
    gain: legs.left <= SMALL ? null : byCard ? card.gain : roundMoney(legs.restNative - owed), byCard: Boolean(byCard),
    realized: legs.realized, realizedCny: legs.realizedCny, rest: legs.restNative, restCny: legs.restCny,
    closedOn: legs.left <= SMALL ? option.events.at(-1)?.date || '' : '', ...(option.rolledFrom?.option && option.rolledFrom.leg ? { rolledFrom: { option: option.rolledFrom.option, leg: option.rolledFrom.leg } } : {}),
    events: legs.events.map((item) => ({ id: item.id, kind: item.kind, date: item.date, contracts: item.contracts, shares: item.shares, price: item.price, fee: item.fee, fxRate: item.fxRate, trade: item.trade, made: item.made, ref: item.ref, left: item.left, premium: item.premium, premiumCny: item.premiumCny, realized: item.realized, realizedCny: item.realizedCny, cash: settledFor(item), cashCny: settledCny(item), ...(item.economic === undefined ? {} : { economic: item.economic }) }))
  };
}
/* 内存里全部合约的样子 */
export const optionViews = (options, { today, rateOf }) => sortOptions(options.map((item) => optionView(item, { today, rate: rateOf(item.currency) || item.fxRate })));
/* 备兑：手上的股票先给先到期的 Call 留着，剩下的才轮到后面的。不够就写明差几股，不把持股算成负数 */
export function covered(views, heldOf) {
  const free = new Map();
  const cover = new Map([...views].filter((item) => item.right === 'call' && item.left > SMALL).sort((left, right) => left.expiry.localeCompare(right.expiry) || left.date.localeCompare(right.date) || left.id.localeCompare(right.id)).map((item) => {
    const available = free.has(item.symbol) ? free.get(item.symbol) : Math.max(0, heldOf(item.symbol));
    const ready = Math.min(available, item.shares);
    free.set(item.symbol, roundTo(available - ready, 6));
    return [item.id, { held: Math.max(0, heldOf(item.symbol)), ready, short: roundTo(item.shares - ready, 6) }];
  }));
  return views.map((item) => (cover.has(item.id) ? { ...item, cover: cover.get(item.id) } : item));
}
/* 展期（J3）：哪张接着哪张，一路下来收付了多少、赚了多少。
   最早那张只算展期走的那几张，留着没动的不算进来；后面的都是展期来的，整张都算。
   净收付是现金进出，结果是已实现加上现在这张的浮动盈亏，两个数分开给，不混成一个。
   买回那一笔或者前一张已经删掉的，不再当成展期 */
export function chained(views) {
  const byId = new Map(views.map((item) => [item.id, item]));
  const linkOfView = ({ rolledFrom: from }) => { const parent = from && byId.get(from.option); const leg = parent?.events.find((item) => item.id === from.leg && item.kind === 'close'); return leg ? { parent, leg } : null; };
  const links = new Map(views.map((item) => [item.id, linkOfView(item)]).filter(([, link]) => link));
  const bare = ({ rolledFrom, ...item }) => item;
  if (!links.size) return views.some((item) => item.rolledFrom) ? views.map(bare) : views;
  const next = new Map([...links].map(([id, { leg }]) => [leg.id, id]));
  const rootOf = (id) => { const seen = new Set(); let at = id; while (links.has(at) && !seen.has(at)) { seen.add(at); at = links.get(at).parent.id; } return at; };
  const groups = new Map();
  views.forEach((item) => { const root = rootOf(item.id); groups.set(root, [...(groups.get(root) || []), item]); });
  const chains = new Map([...groups].filter(([, list]) => list.length > 1).map(([root, list]) => {
    const first = byId.get(root).events.filter((item) => next.has(item.id));
    const later = list.filter((item) => item.id !== root);
    const steps = later.map((item) => { const { leg } = links.get(item.id); return { option: item.id, date: leg.date, contracts: leg.contracts, paid: roundMoney(-leg.cash), received: item.received, net: roundMoney(item.received + leg.cash) }; }).sort((left, right) => left.date.localeCompare(right.date) || left.option.localeCompare(right.option));
    const cash = roundMoney(sum(first, (item) => item.premium + item.cash) + sum(later, (item) => item.received + sum(item.events, (event) => event.cash)));
    const realized = roundMoney(sum(first, (item) => item.realized) + sum(later, (item) => item.realized));
    const gain = roundMoney(sum(later, (item) => item.gain ?? 0));
    return [root, { root, contracts: sum(first, (item) => item.contracts), steps, cash, realized, gain, result: roundMoney(realized + gain), open: later.some((item) => item.left > SMALL) }];
  }));
  return views.map((item) => {
    const chain = chains.get(rootOf(item.id));
    if (!chain) return bare(item);
    return { ...(links.has(item.id) ? item : bare(item)), chain, events: item.events.map((event) => (next.has(event.id) ? { ...event, rolledTo: next.get(event.id) } : event)) };
  });
}

/* 每一笔对现金和净资产的影响，供轨迹和收益核对。amount 是现金真的动了多少，paid 是赚付了多少：
   登记时余额里已经有的那笔权利金，现金不再动，却照样是收进来的 */
export const optionMoves = (options, touchedOn) => options.flatMap((option) => [
  { kind: 'option', option: option.id, key: option.id, madeAt: option.createdAt, date: option.date, amount: getOptionOpenCashCny(option), paid: openedCny(option), touchedOn: touchedOn(option) },
  ...option.events.map((item) => ({ kind: 'option', option: option.id, key: item.id, trade: item.trade, madeAt: option.updatedAt, date: item.date, amount: settledCny(item), paid: settledCny(item), touchedOn: touchedOn(option) }))
]);

/* 没了结的按到期日从近到远，了结了的按了结的日子从近到远 */
export const sortOptions = (list) => [...list].sort((left, right) => (left.status === 'closed') - (right.status === 'closed') || (left.status === 'closed' ? right.closedOn.localeCompare(left.closedOn) : left.expiry.localeCompare(right.expiry)) || left.id.localeCompare(right.id));

/* ── 关联已经记过的买卖 ──
   接货是按行权价买、交股是按行权价卖。证券、方向、币种、价格都对得上，在开仓以后、到期后一周以内，
   还有足够多的股数没被别的合约关联，才列出来。只列，不替用户选 */
const LATEST_DAYS = 7;
const later = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
export const linkedShares = (options, trade, except = '') => roundTo(sum(options.flatMap((item) => item.events), (item) => (item.trade === trade && item.id !== except ? item.shares : 0)), 6);
export function linkable(option, { trades, options, contracts, event = '' }) {
  const side = option.right === 'put' ? 'buy' : 'sell';
  const until = later(option.expiry, LATEST_DAYS);
  return trades.filter((item) => item.symbol === option.symbol && item.side === side && item.currency === option.currency && Math.abs(item.price - option.strike) < 0.00005 && item.date >= option.date && item.date <= until)
    .map((item) => ({ item, free: roundTo(item.shares - linkedShares(options, item.id, event), 6) }))
    .filter(({ free }) => free + SMALL >= contracts * option.multiplier)
    .sort((left, right) => (left.item.date === right.item.date ? left.item.id.localeCompare(right.item.id) : left.item.date < right.item.date ? 1 : -1)).map(({ item, free }) => ({ id: item.id, date: item.date, shares: item.shares, price: item.price, free }));
}
/* 用到这笔买卖的合约。没有给空 */
export function linkOf(options, trade) {
  for (const option of options) { const event = option.events.find((item) => item.trade === trade); if (event) return { option, event }; }
  return null;
}
