/* 观察与复盘（J5）：账上有没有越过自己写的规则、快到期的合约和资金缺口，以及上一周、上月、上季和去年的复盘。
   只读算好的视图，不动账本，不联网，也不推测原因。规则只用投资模型里写了的，没写的不判断。
   每件事由几个 parts 组成，一个 part 是“哪件事、哪张合约、哪一版规则”。看过没有按 part 记：
   金额变了还是那件事；解除以后再越线、规则改了数、多了一张合约，才算新的。
   行情不新、汇率说不准时不下结论：既不报新的，也不说已经恢复。没查的几类记在 checked 外面。 */
import { roundMoney } from '../utils.js';
import { asWritten, filedReports, judgementsOf, modelNow } from './decisions.js';
import { addDays, weekdayOf } from './market-days.js';
import { buildScenario } from './scenario.js';

const SMALL = 0.000001;
export const NEAR_DAYS = 7;
export const SWITCHES = ['scan', 'weekly', 'monthly', 'quarterly', 'annual'];
const FAMILIES = { scan: ['near', 'gap', 'cash', 'stock', 'income', 'ifput', 'ifcash'], weekly: ['weekly'], monthly: ['monthly'], quarterly: ['quarterly'], annual: ['annual'] };
export const familyOf = (key) => key.slice(0, key.indexOf('|'));
const sum = (list, of) => roundMoney(list.reduce((total, item) => total + of(item), 0));
const known = (value) => value !== null && value !== undefined;
const isHeld = (item) => item.shares > SMALL;

/* 这条规则现在的数是从哪一版写起的。后来只改了别的几条，仍算同一条规则 */
export function ruleOf(view, key) {
  const models = view.models || []; const now = modelNow(models, view.today);
  if (!now || now.stopped || !known(now[key])) return null;
  let index = models.indexOf(now);
  while (index > 0 && !models[index - 1].stopped && models[index - 1][key] === now[key]) index -= 1;
  return { key, limit: now[key], id: models[index].id, model: now.id };
}

/* ── 行情能不能用来下结论 ── 上一个工作日以后取到过，而且结论用到的每一只都在里面 */
const freshFrom = (today) => weekdayOf(addDays(today, -1));
function ratesSure(view, currencies) {
  const foreign = currencies.filter((item) => item !== 'CNY');
  return foreign.every((item) => view.market.rates[item]?.source === 'market') && (!foreign.length || (view.sources.ratesOn >= freshFrom(view.today) && view.sources.ratesOn <= view.today));
}
const marketSure = (view) => view.market.loaded && !view.market.ahead && view.market.date >= freshFrom(view.today);
export function pricesSure(view) {
  const own = view.holdings.filter(isHeld);
  if (!view.completeness.inventoryValid || !ratesSure(view, [...own, ...view.options.filter((item) => item.left > SMALL)].map((item) => item.currency))) return false;
  return !own.length || (marketSure(view) && !view.sources.prices.some((item) => item.state !== 'previous'));
}
/* 接货以后的占比还要用标的现在的价。没持有的也要逐只看，不能只查现股（J5-01） */
const stocksIn = (view, puts) => (view.sources.stocks || []).filter((item) => puts.some((one) => one.symbol === item.symbol));
const stocksSure = (view, puts) => marketSure(view) && ratesSure(view, puts.map((item) => item.stock.currency)) && stocksIn(view, puts).every((item) => !item.state);
/* 数据到哪一天。几个市场不是同一天的，写最早的那天 */
export function dataDay(view) {
  const { days } = view.sources;
  return (days?.mixed ? days.markets.map((item) => item.dates[0]).sort()[0] : days?.on) || view.market.date || view.today;
}

/* ── 规则、到期和资金 ── */
function scan(view) {
  const events = []; const last = []; const checked = new Set(['near', 'cash', 'ifcash']); const { today, totals } = view;
  const [stockMax, incomeMax, cashFloor] = ['stockMax', 'incomeMax', 'cashFloor'].map((key) => ruleOf(view, key));
  const on = dataDay(view); const open = view.options.filter((item) => item.left > SMALL); const puts = open.filter((item) => item.right === 'put');
  const sure = pricesSure(view); const rated = ratesSure(view, puts.map((item) => item.currency));
  const after = puts.length && rated ? buildScenario(view, { mode: 'put' }) : null;

  /* 到期和资金缺口合成一件。缺口按各张合约的交收日往下算，先到的钱才能用 */
  const near = open.filter((item) => item.expiry >= today && item.expiry <= addDays(today, NEAR_DAYS)).sort((left, right) => left.expiry.localeCompare(right.expiry));
  const gap = after ? after.account.gap : puts.length ? null : 0;
  if (gap !== null || totals.cashCny === null) checked.add('gap');
  if (near.length || gap > 0) {
    events.push({
      id: 'contracts', kind: 'contracts', on: today, near: near.map((item) => ({ id: item.id, symbol: item.symbol, right: item.right, strike: item.strike, expiry: item.expiry, left: item.left })), gapCny: gap > 0 ? gap : 0, gapOn: gap > 0 ? after.account.gapOn : '', cashCny: totals.cashCny, needCny: gap > 0 ? after.account.need : null,
      parts: [...near.map((item) => ({ key: `near|${item.id}|${item.expiry}`, symbol: item.symbol })), ...(gap > 0 ? puts.map((item) => ({ key: `gap|${item.id}`, symbol: item.symbol })) : [])]
    });
  }

  if (cashFloor && known(totals.cashCny) && totals.cashCny < cashFloor.limit) events.push({ id: 'cash', kind: 'cash', on: today, rule: cashFloor, valueCny: totals.cashCny, overCny: roundMoney(cashFloor.limit - totals.cashCny), parts: [{ key: `cash|${cashFloor.id}` }] });

  /* 接货以后剩多少现金，只看行权价和汇率，不看股价。钱不够接货的，资金缺口里已经说了 */
  if (puts.length && cashFloor && totals.cashCny !== null) {
    if (!after || after.cashCny[1] === null) checked.delete('ifcash');
    else if (!(gap > 0) && after.cashCny[0] >= cashFloor.limit && after.cashCny[1] < cashFloor.limit) last.push({ id: 'ifcash', kind: 'ifcash', on: puts.some((item) => item.currency !== 'CNY') ? view.sources.ratesOn : today, rule: cashFloor, fromCny: after.cashCny[0], valueCny: after.cashCny[1], overCny: roundMoney(cashFloor.limit - after.cashCny[1]), contracts: puts.map((one) => one.id), parts: puts.map((one) => ({ key: `ifcash|${one.id}|${cashFloor.id}`, symbol: one.symbol })) });
  }

  /* 下面几条都要用股价。没有 Put，或者没写单只上限，就谈不上接货以后越线 */
  if (!puts.length || !stockMax) checked.add('ifput');
  const { netCny } = totals;
  if (!sure || netCny === null || !(netCny > 0)) return { events: [...events, ...last], checked };
  ['stock', 'income'].forEach((name) => checked.add(name));
  const over = (value, rule) => value * 100 > rule.limit + 1e-9;
  const limitCny = (rule, base) => rule.limit / 100 * base;
  if (stockMax) view.holdings.filter(isHeld).map((item) => ({ item, share: item.marketValueCny / netCny })).filter(({ share }) => over(share, stockMax)).sort((left, right) => right.share - left.share)
    .forEach(({ item, share }) => events.push({ id: `stock-${item.symbol}`, kind: 'stock', symbol: item.symbol, on, rule: stockMax, share, valueCny: item.marketValueCny, netCny, overCny: roundMoney(item.marketValueCny - limitCny(stockMax, netCny)), parts: [{ key: `stock|${item.symbol}|${stockMax.id}`, symbol: item.symbol }] }));
  if (incomeMax) {
    const valueCny = sum(view.holdings.filter((item) => isHeld(item) && item.bucket === 'income'), (item) => item.marketValueCny); const share = valueCny / netCny;
    if (over(share, incomeMax)) events.push({ id: 'income', kind: 'income', on, rule: incomeMax, share, valueCny, netCny, overCny: roundMoney(valueCny - limitCny(incomeMax, netCny)), parts: [{ key: `income|${incomeMax.id}` }] });
  }

  /* 现在没越线，Put 全部接货以后会越线的。现在已经越了的，上面说过了 */
  if (checked.has('ifput') || !after || !stocksSure(view, puts) || after.netCny[1] === null || !(after.netCny[1] > 0)) return { events: [...events, ...last], checked };
  checked.add('ifput'); const priced = [...(view.holdings.some(isHeld) ? [on] : []), ...stocksIn(view, puts).map((item) => item.on)].filter(Boolean).sort()[0] || on;
  after.rows.filter((item) => known(item.ofNet[1]) && over(item.ofNet[1], stockMax) && !over(item.ofNet[0] ?? 0, stockMax)).map((item) => ({ item, own: puts.filter((one) => one.symbol === item.symbol) })).filter(({ own }) => own.length)
    .forEach(({ item, own }) => events.push({ id: `ifput-${item.symbol}`, kind: 'ifput', symbol: item.symbol, on: priced, rule: stockMax, from: item.ofNet[0] ?? 0, share: item.ofNet[1], valueCny: item.valueCny[1], netCny: after.netCny[1], overCny: roundMoney(item.valueCny[1] - limitCny(stockMax, after.netCny[1])), contracts: own.map((one) => one.id), parts: own.map((one) => ({ key: `ifput|${one.id}|${stockMax.id}`, symbol: item.symbol })) }));
  return { events: [...events, ...last], checked };
}

/* ── 复盘 ── 只看已经过完的那一段，没有内容就没有这一件 */
const pad = (value) => String(value).padStart(2, '0');
export function lastSpans(today) {
  const [year, month] = today.split('-').map(Number); const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
  const sunday = addDays(today, -weekday); const monthEnd = addDays(`${year}-${pad(month)}-01`, -1);
  const quarter = Math.floor((month - 1) / 3); const quarterEnd = addDays(`${year}-${pad(quarter * 3 + 1)}-01`, -1); const quarterMonth = Number(quarterEnd.slice(5, 7)) - 2;
  return { weekly: [addDays(sunday, -6), sunday], monthly: [`${monthEnd.slice(0, 7)}-01`, monthEnd], quarterly: [`${quarterEnd.slice(0, 4)}-${pad(quarterMonth)}-01`, quarterEnd], annual: [`${year - 1}-01-01`, `${year - 1}-12-31`] };
}
const REVIEWS = {
  weekly(view, inside) {
    const trades = view.trades.filter((item) => !item.early && inside(item.date)); const opened = view.options.filter((item) => inside(item.date));
    const settled = view.options.flatMap((option) => option.events.filter((event) => inside(event.date)).map((event) => ({ option, event })));
    if (!trades.length && !opened.length && !settled.length) return null;
    const [buys, sells] = [false, true].map((sold) => trades.filter((item) => (item.side === 'sell') === sold));
    return { trades, opened, settled, buys: buys.length, sells: sells.length, buyCny: sum(buys, (item) => Math.abs(item.cashImpactCny)), sellCny: sum(sells, (item) => item.cashImpactCny), inflowCny: sum(view.cashFlows.filter((item) => inside(item.date)), (item) => item.signedCny), dividendCny: sum(view.receipts.filter((item) => inside(item.date)), (item) => item.amountCny) };
  },
  /* 月末没有记录、几个月合成一段算的，说不清是哪个月的，不列 */
  monthly(view, inside, [from]) {
    const [year, month] = from.split('-').map(Number);
    const period = view.returns.years.find((item) => item.year === year)?.periods.find((item) => item.first === month && item.last === month);
    return period && known(period.gainCny) ? { year, month, period } : null;
  },
  /* 只列写明已经披露的。判断要在披露的前一天就写好：后来补的不算，后来改过的用当时那一版，当天写的分不出先后也不算（J5-02） */
  quarterly(view, inside, span, reports) {
    const filings = view.holdings.filter(isHeld).flatMap((item) => filedReports(reports, item.symbol, view.today).filter((one) => inside(one.date)).map((one) => {
      const annual = /年报/.test(one.type) && !/半年|中期|中报/.test(one.type);
      return { ...one, symbol: item.symbol, figures: (annual && one.period && view.business.companies[item.symbol]?.reports?.find((row) => row.year === Number(one.period.slice(0, 4)))) || null, thought: judgementsOf(view, item.symbol).map((row) => asWritten(row, addDays(one.date, -1))).filter((row) => row?.symbol === item.symbol).sort((left, right) => right.date.localeCompare(left.date))[0] || null };
    }));
    return filings.length ? { filings: filings.sort((left, right) => right.date.localeCompare(left.date) || left.symbol.localeCompare(right.symbol)) } : null;
  },
  annual(view, inside, [from]) {
    const row = view.returns.years.find((item) => item.year === Number(from.slice(0, 4)));
    return row && [row.gainCny, row.rate].some(known) ? { year: row.year, row } : null;
  }
};

/* 开着的几类现在有哪些事，要紧的在前。checked 是这次查得清的几类 */
export function observe(view, { on = SWITCHES, reports = null } = {}) {
  const events = []; const checked = new Set();
  if (on.includes('scan')) { const found = scan(view); events.push(...found.events); found.checked.forEach((name) => checked.add(name)); }
  const spans = lastSpans(view.today);
  const reviews = SWITCHES.slice(1).filter((name) => on.includes(name)).flatMap((name) => {
    // 财报日程没取到，不等于没有披露
    if (name === 'quarterly' && !view.reports.loaded) return [];
    checked.add(name);
    const span = spans[name]; const found = REVIEWS[name](view, (date) => date >= span[0] && date <= span[1], span, reports);
    return found ? [{ id: `${name}-${span[1]}`, kind: name, from: span[0], to: span[1], ...found, parts: [{ key: `${name}|${span[1]}` }] }] : [];
  });
  return { events: [...events, ...reviews.reverse()], checked, unsure: on.includes('scan') && FAMILIES.scan.some((name) => !checked.has(name)), on: dataDay(view) };
}
