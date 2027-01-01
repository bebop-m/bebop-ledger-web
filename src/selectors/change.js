/* 一段时间的净资产为什么变了（K2a）。只读，点开才算。
   期末 − 期初 ＝ 净入金 ＋ 各项损益 ＋ 不算收益的调整 ＋ 没拆开的。首尾、净入金和收益都直接用区间已经算好的数，这里只拆，不另算一个总数。
   股价和汇率的拆法、期权的收付，和年度归因是同一段代码（contribution.js）：股价按期末汇率折，汇率按原来的股价折，两项加起来正好是市值的变化。
   同一份明细可以按原因看，也可以按公司或币种看，合计都是同一个数，不会加两遍。
   说不清的留在“没拆开的”里并写明缺什么，不当成 0，也不硬塞给某一类。账本没有记是哪个账户的，所以不按账户拆。 */
import { roundMoney } from '../utils.js';
import { inOrder, walk } from './contribution.js';

import { owedOn } from './options.js';

const SHARE = 0.000001;
const CENT = 0.005;
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const group = (list, keyOf) => { const all = new Map(); list.forEach((item) => all.set(keyOf(item), [...(all.get(keyOf(item)) || []), item])); return all; };

/* 期初每只按什么价。写明那天成交的收盘最准，其次是那天记下的；只差一只的，由那天的股票总市值减出来。
   几只都没有的，拿更早的价格按总市值一起折算，写明是估计。凑不出来的留空 */
function openingPrices(start, { prices, currencyOf }) {
  const shares = new Map();
  start.holdings.forEach((item) => shares.set(item.symbol, (shares.get(item.symbol) || 0) + item.shares));
  const list = [...shares].map(([symbol, count]) => {
    const currency = currencyOf(symbol); const rate = currency === 'CNY' ? 1 : start.rates[currency] ?? prices.rateOn(currency, start.date);
    const [close, found] = [prices.closeOn(symbol, start.date), prices.on(symbol, start.date)];
    return { symbol, shares: count, currency, rate, price: close?.price ?? (found?.same ? found.price : null), rough: found?.price ?? null, closedOn: close?.on || '', late: Boolean(close && close.seen > start.date), estimated: false };
  });
  const worth = (item, price = item.price) => item.shares * price * item.rate;
  const lacking = list.filter((item) => item.price === null || !item.rate);
  let gapCny = 0;
  if (start.stockCny !== null) {
    const rest = start.stockCny - sum(list.filter((item) => !lacking.includes(item)), (item) => worth(item));
    if (!lacking.length) gapCny = roundMoney(-rest);
    else if (lacking.every((item) => item.rate) && rest > CENT) {
      if (lacking.length === 1) Object.assign(lacking[0], { price: rest / worth(lacking[0], 1), estimated: list.length > 1 });
      else if (lacking.every((item) => item.rough)) { const scale = rest / sum(lacking, (item) => worth(item, item.rough)); if (scale > 1 / 3 && scale < 3) lacking.forEach((item) => Object.assign(item, { price: item.rough * scale, estimated: true })); }
    }
  }
  return { list: new Map(list.map((item) => [item.symbol, item])), gapCny };
}

/* 一只股票从期初到现在。股数不是成交带来的那部分单独放，送转拆合股只是换了股数，不算凭空多出来 */
function stockOf(symbol, { opening, now, deals, prices, currencyOf, quoted }) {
  const currency = currencyOf(symbol); const first = opening.get(symbol); const within = inOrder(deals.filter((item) => item.symbol === symbol));
  const [held, kept] = [first?.shares || 0, now?.shares || 0];
  if (held < SHARE && kept < SHARE && !within.length) return null;
  const feeCny = roundMoney(-sum(within, (item) => item.feeCny));
  const quote = quoted.get(symbol);
  const base = { symbol, currency, held, kept, deals: within.length, feeCny, toOn: kept > SHARE ? quote?.tradedOn || '' : within.at(-1)?.date || '', soldOut: kept < SHARE, estimated: Boolean(first?.estimated), startPrice: first?.price ?? null, endPrice: kept > SHARE ? now.price : null, startRate: first?.rate ?? null, endRate: kept > SHARE ? now.fxRate : null };
  const why = held > SHARE && !(first.price && first.rate) ? 'start' : kept > SHARE && now.price === null ? 'end' : '';
  if (why) return { ...base, why, priceCny: 0, fxCny: 0, shareCny: 0 };
  const [start, end] = [held > SHARE ? { price: first.price, rate: first.rate } : null, kept > SHARE ? { price: now.price, rate: now.fxRate } : null];
  const gap = kept - held - sum(within, (item) => (item.side === 'sell' ? -item.shares : item.shares));
  if (Math.abs(gap) < SHARE) { const { priceCny, fxCny } = walk({ shares: held, start, end, within, currency, prices }); return { ...base, priceCny: roundMoney(priceCny), fxCny: roundMoney(fxCny), shareCny: 0 }; }
  const price = end || { price: within.at(-1)?.price ?? start.price, rate: start?.rate ?? 1 };
  const split = held > SHARE && held + gap > SHARE && Math.abs(Math.log((held + gap) / held) + Math.log(price.price / start.price)) < Math.abs(Math.log(price.price / start.price));
  const total = (end ? kept * end.price * end.rate : 0) - (start ? held * start.price * start.rate : 0) - sum(within, (item) => (item.side === 'sell' ? -1 : 1) * item.shares * item.price * item.fxRate);
  const shareCny = split ? 0 : roundMoney(gap * price.price * price.rate); const fxCny = start && end ? roundMoney(held * start.price * (end.rate - start.rate)) : 0;
  return { ...base, gap, split, priceCny: roundMoney(total - shareCny - fxCny), fxCny, shareCny };
}

/* 现金、负债和期初快照里那些不算收益的变动 */
function adjustments({ range, start, view, moves, calibrations, stocks }) {
  const list = [];
  if (range.cashGapCny) { const own = calibrations.filter((item) => item.date >= start.date); list.push({ key: own.length ? 'calibrate' : 'cash', amountCny: range.cashGapCny, dates: own.map((item) => item.date) }); }
  if (start.liabilityCny !== null) { const moved = roundMoney(view.totals.liabilityCny - start.liabilityCny - sum(moves.filter((item) => item.kind === 'loan'), (item) => item.amount)); if (moved) list.push({ key: 'debt', amountCny: -moved, dates: [] }); }
  stocks.filter((item) => item.shareCny).forEach((item) => list.push({ key: 'shares', symbol: item.symbol, shares: item.gap, amountCny: item.shareCny, dates: [] }));
  return list;
}

export function buildChange({ range, start, view, moves: all, prices, currencyOf, options, rates, rateInfo, quoted, calibrations }) {
  if (!start) return null;
  const { today } = view; const moves = all.filter((item) => (item.date > start.date && item.date <= today) || start.unposted.includes(item));
  const ids = (kind) => new Set(moves.filter((item) => item.kind === kind).map((item) => item.id));
  const [dealt, paid] = [ids('trade'), ids('dividend')];
  const deals = view.trades.filter((item) => !item.early && dealt.has(item.id)); const receipts = view.receipts.filter((item) => paid.has(item.id));
  const { list: opening, gapCny } = openingPrices(start, { prices, currencyOf });
  const nowOf = new Map(view.holdings.filter((item) => item.shares > SHARE).map((item) => [item.symbol, item]));
  const stocks = [...new Set([...opening.keys(), ...nowOf.keys(), ...deals.map((item) => item.symbol)])].map((symbol) => stockOf(symbol, { opening, now: nowOf.get(symbol), deals, prices, currencyOf, quoted })).filter(Boolean);
  const covered = stocks.filter((item) => !item.why);

  /* 期权：收付的钱，减去欠的比期初多了多少 */
  const contracts = options.map((option) => {
    const own = moves.filter((item) => item.kind === 'option' && item.option === option.id);
    const without = new Set(start.unposted.filter((item) => item.kind === 'option').map((item) => item.key));
    const rateAt = (rate) => (option.currency === 'CNY' ? 1 : rate) || option.fxRate;
    const [before, after] = [owedOn(option, start.date, rateAt(start.rates[option.currency]), without), owedOn(option, today, rateAt(rates[option.currency]))];
    return { id: option.id, symbol: option.symbol, currency: option.currency, flowCny: roundMoney(sum(own, (item) => item.paid)), owedCny: roundMoney(before - after), steps: own.length, lastOn: own.map((item) => item.date).sort().at(-1) || '', amountCny: roundMoney(sum(own, (item) => item.paid) + before - after) };
  }).filter((item) => item.amountCny || item.steps);
  const rounds = [...group(moves.filter((item) => item.kind === 'ipo'), (item) => item.round)].map(([id, list]) => ({ id, name: view.ipoRounds.find((item) => item.id === id)?.name || '', lastOn: list.map((item) => item.date).sort().at(-1), amountCny: roundMoney(sum(list, (item) => item.amount + (item.transit || 0))) })).filter((item) => item.amountCny);

  const fx = [...group(covered.filter((item) => item.currency !== 'CNY' && (item.fxCny || item.startRate !== item.endRate)), (item) => item.currency)].map(([currency, list]) => ({
    currency, amountCny: roundMoney(sum(list, (item) => item.fxCny)), startRate: start.rates[currency] ?? list.find((item) => item.startRate)?.startRate ?? null, endRate: rateInfo[currency]?.value ?? null, source: rateInfo[currency]?.source,
    // 持有敞口，原币
    startNative: sum(list, (item) => item.held * (item.startPrice || 0)), endNative: sum(list, (item) => item.kept * (item.endPrice || 0)), symbols: list.map((item) => item.symbol)
  })).filter((item) => item.amountCny);

  const fees = deals.filter((item) => item.feeCny);
  const causes = [
    { key: 'price', amountCny: roundMoney(sum(covered, (item) => item.priceCny)), items: covered.filter((item) => item.priceCny).map((item) => ({ ...item, amountCny: item.priceCny })) },
    { key: 'fx', amountCny: roundMoney(sum(fx, (item) => item.amountCny)), items: fx },
    { key: 'dividend', amountCny: roundMoney(sum(receipts, (item) => item.amountCny)), items: receipts },
    { key: 'option', amountCny: roundMoney(sum(contracts, (item) => item.amountCny)), items: contracts },
    { key: 'ipo', amountCny: roundMoney(sum(rounds, (item) => item.amountCny)), items: rounds },
    { key: 'fee', amountCny: roundMoney(-sum(fees, (item) => item.feeCny)), items: fees.map((item) => ({ id: item.id, symbol: item.symbol, date: item.date, side: item.side, amountCny: -item.feeCny })) }
  ].filter((item) => item.items.length);
  const gained = roundMoney(sum(causes, (item) => item.amountCny));
  const missing = stocks.filter((item) => item.why).map(({ symbol, why }) => ({ symbol, why }));

  /* 期初的快照少了那天的收盘、后来才收到的：这是起点以前的涨跌，单独列，不说成这段时间刚赚的 */
  const late = [...opening.values()].filter((item) => item.late);
  const early = Math.abs(gapCny) > Math.max(0.02, opening.size * 0.01) && late.length ? { key: 'before', amountCny: gapCny, symbols: late.map((item) => item.symbol), on: late.map((item) => item.closedOn).sort().at(-1) } : null;

  const whole = range.returnCny !== null && range.netChangeCny !== null;
  let adjusted = adjustments({ range, start, view, moves, calibrations, stocks });
  let restCny = null;
  if (whole) {
    const asks = range.outsideCny === undefined && Math.abs(roundMoney(range.netChangeCny - range.netInflowCny) - range.returnCny) < CENT;
    const other = asks ? 0 : roundMoney(range.netChangeCny - range.netInflowCny - range.returnCny - sum(adjusted, (item) => item.amountCny));
    if (Math.abs(other) >= CENT) adjusted = [...adjusted, { key: 'other', amountCny: other, dates: [] }];
    restCny = roundMoney(range.netChangeCny - range.netInflowCny - gained - sum(adjusted, (item) => item.amountCny) - (early?.amountCny || 0));
  }
  // 各项都到分，几十笔加起来会差几分，和真的没拆开分开写
  const crumbs = restCny !== null && !missing.length && Math.abs(restCny) <= 0.01 * (stocks.length + deals.length + 2);
  const view_ = { start: start.date, end: today, whole, causes, adjusted, early, missing, restCny, crumbs, undated: covered.filter((item) => item.kept > SHARE && !item.toOn).map((item) => item.symbol) };
  return { ...view_, companies: companiesOf({ stocks, receipts, contracts }), drivers: driversOf(view_, range) };
}

/* 每家公司各占多少。和按原因看的是同一批数，换个分法 */
function companiesOf({ stocks, receipts, contracts }) {
  const symbols = [...new Set([...stocks, ...receipts, ...contracts].map((item) => item.symbol))];
  return symbols.map((symbol) => {
    const stock = stocks.find((item) => item.symbol === symbol); const of = (list) => roundMoney(sum(list.filter((item) => item.symbol === symbol), (item) => item.amountCny));
    const parts = { priceCny: stock?.priceCny || 0, fxCny: stock?.fxCny || 0, dividendCny: of(receipts), optionCny: of(contracts), feeCny: stock?.feeCny || 0 };
    const currency = stock?.currency || contracts.find((item) => item.symbol === symbol)?.currency || receipts.find((item) => item.symbol === symbol)?.currency || 'CNY';
    return { symbol, currency, why: stock?.why || '', ...parts, amountCny: roundMoney(sum(Object.values(parts), (value) => value)) };
  }).filter((item) => item.amountCny || item.why).sort((left, right) => Math.abs(right.amountCny) - Math.abs(left.amountCny));
}

/* 主因一到两个，和方向相反的最大一项。按类比大小，和下面的列表一致；股价和汇率里涨的、跌的分开算，
   免得互相抵消以后看不出来。symbols 从大到小，用来点名 */
const bySign = ({ key, items }) => [1, -1].map((sign) => items.filter((item) => item.amountCny * sign > 0)).filter((list) => list.length).map((list) => ({ key, amountCny: roundMoney(sum(list, (item) => item.amountCny)), names: [...list].sort((left, right) => Math.abs(right.amountCny) - Math.abs(left.amountCny)).map((item) => item.symbol || item.currency) }));
function driversOf({ causes, adjusted, early, restCny, crumbs }, range) {
  const all = [
    ...(range.netInflowCny && range.returnCny !== null ? [{ key: 'inflow', amountCny: range.netInflowCny }] : []),
    ...causes.flatMap((cause) => (['price', 'fx'].includes(cause.key) ? bySign(cause) : [{ key: cause.key, amountCny: cause.amountCny }])),
    ...adjusted.map(({ key, symbol, amountCny }) => ({ key, symbol, amountCny })), ...(early ? [{ key: 'before', amountCny: early.amountCny }] : []), ...(restCny && !crumbs ? [{ key: 'rest', amountCny: restCny }] : [])
  ].filter((item) => Math.abs(item.amountCny) >= CENT).sort((left, right) => Math.abs(right.amountCny) - Math.abs(left.amountCny));
  const net = range.netChangeCny ?? sum(all, (item) => item.amountCny);
  const up = net >= CENT || (Math.abs(net) < CENT && (all[0]?.amountCny ?? 0) > 0);
  const same = all.filter((item) => item.amountCny > 0 === up);
  const main = same.slice(0, 2).filter((item) => Math.abs(item.amountCny) * 5 >= Math.abs(same[0].amountCny));
  const against = all.find((item) => item.amountCny > 0 !== up);
  return { main, against: (main.length && against) || null };
}
