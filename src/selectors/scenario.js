/* 情景推演（J3）：没了结的期权如果被行权，会持有什么、要准备多少钱。只读算好的视图，不动内存里的账，也不写存储。
   前后用同一天的股价和同一个汇率，差别只来自行权。成交按行权价，股票市值按情景里的股价。
   钱和股票都按交收日一天一天往下算，先到的先用，后到的钱不拿去付先到的款；同一天、同一种货币的收付相抵。
   不知道的就给 null，不当成 0：没有报价的股票不进合计，没有现金余额的不判断够不够。 */
import { roundMoney, roundTo } from '../utils.js';
import { addDays, isTradingDay } from './market-days.js';

const SMALL = 0.000001;
export const MODES = ['now', 'put', 'call', 'own'];
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
/* 合计里有一项不知道，整个就不知道 */
const total = (list) => (list.some((value) => value === null) ? null : roundMoney(sum(list, (value) => value)));
const known = (value) => value !== null && value !== undefined;

/* 行权以后第几个交易日交收：港股 2，美股和 A 股 1 */
const SETTLES = { HKD: 2, USD: 1, CNY: 1 };
const isWeekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() % 6 !== 0;
/* 从到期日往后数。美股避开休市日，港股和 A 股只避开周末。已经过了的按今天算 */
export function settlesOn(expiry, symbol, currency, today) {
  const market = symbol.endsWith('.HK') ? 'HKD' : /\.(SH|SZ)$/.test(symbol) ? 'CNY' : currency;
  const open = market === 'USD' ? isTradingDay : isWeekday;
  let date = expiry;
  for (let left = SETTLES[market] ?? 2; left > 0;) { date = addDays(date, 1); if (open(date)) left -= 1; }
  return date < today ? today : date;
}

/* 这个情景里每张合约被行权几张。自选的不超过还剩的张数 */
export function pickedIn(mode, item, picks = {}) {
  if (mode === 'own') return Math.min(item.left, Math.max(0, Math.floor(Number(picks[item.id]) || 0)));
  return mode === item.right ? item.left : 0;
}

/* 一种货币的钱按日子排好。running 是从零开始累计，lowest 是最低的时候差多少；填了可用余额才说得出缺口 */
function calendarOf(entries, start = null) {
  const days = [...new Set(entries.map((item) => item.on))].sort();
  let running = 0; let lowest = 0; let gap = 0; let gapOn = ''; let sure = true;
  const list = days.map((on) => {
    const own = entries.filter((item) => item.on === on);
    const net = total(own.map((item) => item.amount));
    if (net === null) sure = false; else running = roundMoney(running + net);
    if (sure && running < lowest) lowest = running;
    // 只有要付钱的日子才谈得上缺：原来就是负的余额，进账以后仍是负的，不算这里的缺口
    const short = sure && known(start) && net < 0 ? roundMoney(Math.max(0, -(start + running))) : 0;
    if (short > gap) { gap = short; gapOn = gapOn || on; }
    return { on, entries: own, net, running: sure ? running : null };
  });
  return { days: list, net: sure ? running : null, need: sure ? roundMoney(-lowest) : null, gap: sure && known(start) ? gap : null, gapOn };
}

/* 这个情景牵涉哪些合约。没牵涉到的，填过的假设先放着不用（J3-03） */
export const usedIn = (mode, open) => (mode === 'now' ? [] : mode === 'own' ? open : open.filter((item) => item.right === mode));

export function buildScenario(view, { mode = 'now', picks = {}, prices = {}, balances = {} } = {}) {
  const { today, totals } = view;
  const open = view.options.filter((item) => item.left > SMALL);
  const holdings = new Map(view.holdings.filter((item) => item.shares > SMALL).map((item) => [item.symbol, item]));
  const rateOf = (currency) => (currency === 'CNY' ? 1 : view.market.rates[currency]?.value ?? view.holdings.find((item) => item.currency === currency)?.fxRate ?? open.find((item) => item.currency === currency)?.rate ?? null);
  const inUse = new Set(usedIn(mode, open).map((item) => item.symbol));
  const stockOf = (symbol) => {
    const own = holdings.get(symbol); const about = open.find((item) => item.symbol === symbol)?.stock;
    const currency = own?.currency || about?.currency || 'CNY'; const quoted = own?.price ?? about?.price ?? null;
    const typed = inUse.has(symbol) && known(prices[symbol]);
    return { currency, quoted, price: typed ? prices[symbol] : quoted, typed, rate: rateOf(currency) };
  };

  const deals = open.map((item) => ({ item, contracts: pickedIn(mode, item, picks) })).filter(({ contracts }) => contracts > 0).map(({ item, contracts }) => {
    const shares = roundTo(contracts * item.multiplier, 6);
    return { id: item.id, symbol: item.symbol, right: item.right, strike: item.strike, currency: item.currency, expiry: item.expiry, contracts, shares, on: settlesOn(item.expiry, item.symbol, item.currency, today), amount: roundMoney((item.right === 'put' ? -1 : 1) * shares * item.strike) };
  }).sort((left, right) => left.on.localeCompare(right.on) || (left.right === right.right ? left.expiry.localeCompare(right.expiry) || left.id.localeCompare(right.id) : left.right === 'put' ? -1 : 1));

  /* 股票按交收日走一遍。同一天先接后交；要交的不够，差的按情景股价当天买来补，不把持股算成负数 */
  const entries = []; const after = new Map();
  const at = (symbol) => { if (!after.has(symbol)) { const own = holdings.get(symbol); after.set(symbol, { shares: own?.shares || 0, costCny: own ? own.averageCostCny : 0, short: 0, gains: [], delivered: 0 }); } return after.get(symbol); };
  deals.forEach((deal) => {
    const own = at(deal.symbol); const rate = rateOf(deal.currency);
    entries.push({ kind: deal.right, id: deal.id, symbol: deal.symbol, currency: deal.currency, on: deal.on, amount: deal.amount, shares: deal.shares, strike: deal.strike });
    if (deal.right === 'put') {
      own.costCny = own.costCny === null || rate === null ? null : (own.costCny * own.shares + deal.strike * rate * deal.shares) / (own.shares + deal.shares);
      own.shares = roundTo(own.shares + deal.shares, 6);
      return;
    }
    const ready = Math.min(own.shares, deal.shares); const short = roundTo(deal.shares - ready, 6);
    if (ready > SMALL) { own.gains.push(own.costCny === null || rate === null ? null : (deal.strike * rate - own.costCny) * ready); own.delivered = roundTo(own.delivered + ready, 6); }
    own.shares = roundTo(own.shares - ready, 6);
    if (own.shares <= SMALL) { own.shares = 0; own.costCny = 0; }
    if (short > SMALL) {
      const stock = stockOf(deal.symbol);
      own.short = roundTo(own.short + short, 6);
      // 买来补交的，成本就是补交的价（J3-02）
      own.gains.push(stock.price === null || stock.rate === null || rate === null ? null : (deal.strike * rate - stock.price * stock.rate) * short);
      entries.push({ kind: 'cover', id: deal.id, symbol: deal.symbol, currency: stock.currency, on: deal.on, amount: stock.price === null ? null : roundMoney(-short * stock.price), shares: short, strike: stock.price });
    }
  });

  /* 市值和占比。前后用同一个股价 */
  const symbols = [...new Set([...holdings.keys(), ...deals.map((item) => item.symbol)])];
  const lines = symbols.map((symbol) => {
    const stock = stockOf(symbol); const own = holdings.get(symbol); const later = after.get(symbol);
    const shares = [own?.shares || 0, later ? later.shares : own?.shares || 0];
    const worth = (count) => (count <= SMALL ? 0 : stock.price === null || stock.rate === null ? null : roundMoney(count * stock.price * stock.rate));
    const cost = [own ? own.averageCostCny : null, shares[1] <= SMALL ? null : later ? later.costCny : own.averageCostCny];
    return { symbol, currency: stock.currency, price: stock.price, quoted: stock.quoted, typed: stock.typed, shares, valueCny: shares.map(worth), averageCostCny: cost, short: later?.short || 0, delivered: later?.delivered || 0, gains: later?.gains || [], touched: Boolean(later) };
  });
  const stockCny = [0, 1].map((side) => total(lines.map((item) => item.valueCny[side])));

  /* 现金。人民币合计用同一个汇率折，各币种的原币另外按日子列 */
  const inCny = entries.map((item) => { const rate = rateOf(item.currency); return { ...item, amount: item.amount === null || rate === null ? null : roundMoney(item.amount * rate) }; });
  const { cashCny } = totals;
  const account = calendarOf(inCny, cashCny);
  const cash = [cashCny, cashCny === null || account.net === null ? null : roundMoney(cashCny + account.net)];
  const currencies = [...new Set(entries.map((item) => item.currency))].sort().map((currency) => ({ currency, rate: rateOf(currency), balance: known(balances[currency]) ? balances[currency] : null, ...calendarOf(entries.filter((item) => item.currency === currency), known(balances[currency]) ? balances[currency] : null) }));

  /* 被行权的那几张不再是负债 */
  const left = open.map((item) => { const gone = deals.find((deal) => deal.id === item.id)?.contracts || 0; const rate = rateOf(item.currency); return [item.owedCny, gone >= item.left ? 0 : gone ? (rate === null ? null : roundMoney(item.quote.price * item.multiplier * (item.left - gone) * rate)) : item.owedCny]; });
  const owedCny = [0, 1].map((side) => total(left.map((item) => item[side])));
  // 没填现金时，净资产只是其余部分，接货付出去的钱也没处减，两边都不给
  const netCny = [0, 1].map((side) => { const parts = [stockCny[side], cash[side], owedCny[side]]; return parts.includes(null) ? null : roundMoney(parts[0] + parts[1] + (totals.inTransitCny || 0) - (totals.liabilityCny || 0) - parts[2]); });

  const share = (value, base) => (value === null || !known(base) || base <= 0 ? null : value / base);
  const rowsOf = lines.map((item) => ({ ...item, ofStock: item.valueCny.map((value, side) => share(value, stockCny[side])), ofNet: item.valueCny.map((value, side) => share(value, netCny[side])) }))
    .sort((one, two) => two.touched - one.touched || (two.valueCny[1] ?? -1) - (one.valueCny[1] ?? -1) || one.symbol.localeCompare(two.symbol));
  // 有一只不知道市值，就说不准谁最大
  const largest = [0, 1].map((side) => (stockCny[side] === null || !(stockCny[side] > 0) ? null : rowsOf.reduce((most, item) => (!most || item.valueCny[side] > most.valueCny[side] ? item : most), null))).map((item, side) => item && { symbol: item.symbol, ofStock: item.ofStock[side], ofNet: item.ofNet[side] });
  /* 交股盈亏：原来持有的按成本，买来补交的按补交价。有一部分说不出的只加说得出的，并注明不完整 */
  const gains = rowsOf.flatMap((item) => item.gains); const sure = gains.filter((value) => value !== null);
  return {
    mode, deals, rows: rowsOf, stockCny, cashCny: cash, owedCny, netCny, largest, currencies, account: { ...account, startCny: cashCny },
    unpriced: rowsOf.filter((item) => item.price === null && (item.shares[0] > SMALL || item.shares[1] > SMALL || item.short > 0)).map((item) => item.symbol),
    delivered: gains.length ? { gainCny: sure.length ? roundMoney(sum(sure, (value) => value)) : null, complete: sure.length === gains.length } : null
  };
}
