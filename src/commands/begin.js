/* 建一份新账（G3）：从某一天手里的持仓、现金和负债起步，或者什么都没有、从第一笔记起。
   起点以前的事不编：不补成交、不补出入金、不补每日快照，不知道的成本留空。
   新账从空白搭起，不从出厂模板或现在的账改过来，所以里面不会有别人的记录。
   还没记过别的时改期初，是接着改同一份，以前真实记下的都留着，见 amend.js。 */
import { state } from '../state.js';
import { formatLocalDate, roundMoney, safeNumber } from '../utils.js';
import { rateOn } from '../selectors/arrivals.js';
import { measure, quoteOf, withLedger } from '../selectors/read-model.js';
import { readExchange } from '../storage/exchange.js';
import { differences, related } from '../storage/compare.js';
import { inspectLedger } from '../storage/ledger-inspect.js';
import { ALWAYS, LEDGER_VERSION, blankSnapshot } from '../storage/snapshot.js';
import { pastRows } from './amend.js';
import { EPSILON, Problem, amount, dateOf, rows, stop, text } from './basis.js';
import { keepToday, todayRows } from './plan.js';
import { currencyOf, symbolOf } from './security.js';

const filled = (value) => String(value ?? '').trim() !== '';
/* 表单里一格一个名字，几只持仓各有自己的股数和成本 */
export const symbolsOf = (values) => String(values.symbols ?? '').split(',').filter(Boolean);
export const bookOf = (op) => `lg_${op}`;
/* 只有新建和导入的账才有 origin。打开旧版账本得来的没有 */
export const originOf = (snapshot) => snapshot?.ledgerInfo?.origin || '';

const numberAt = (values, name, field, symbol, options) => {
  try { return amount({ [field]: values[name] }, field, options); } catch (error) { if (error instanceof Problem) Object.assign(error.detail, { field: name, name: field, symbol }); throw error; }
};

/* 账上除了期初，还没有记过别的 */
const RECORDS = ['trades', 'cashFlows', 'ipoRounds', 'options', 'investModels', 'decisions', 'yearlyManual', 'yearlyArchives', 'dividendLedger', 'loanFlows', 'revisions', 'dividendLedgerIgnored', 'dividendLedgerTombstones'];
export const onlyOpening = (snapshot) => !RECORDS.some((family) => rows(snapshot?.[family]).length) && !Object.values(snapshot?.recordTombstones || {}).some((list) => rows(list).length);
/* 一样都没有：持仓、现金、负债和记录都是空的 */
export const untouched = (snapshot) => onlyOpening(snapshot) && !rows(snapshot.holdings).length && !safeNumber(snapshot.currentCashCny, 0) && !safeNumber(snapshot.liabilityCny, 0);
/* 自己建的账，还没记过别的，期初随时能改 */
export const amendable = (snapshot) => originOf(snapshot) === 'new' && onlyOpening(snapshot);

/* 期初表单一开始显示什么。改期初时是上次填的 */
export function openingValues(snapshot, today) {
  const own = amendable(snapshot) ? snapshot : null;
  const held = rows(own?.holdings);
  return {
    date: own?.positionOpeningDate || today, symbols: held.map((item) => item.symbol).join(','),
    cash: own?.currentCashCny === null ? '' : String(own?.currentCashCny ?? 0), debt: String(own?.liabilityCny ?? 0),
    ...Object.fromEntries(held.flatMap((item) => [[`shares:${item.symbol}`, String(item.quantity)], [`cost:${item.symbol}`, item.openingCost ? String(item.openingCost.price) : '']]))
  };
}

function readOpening(values, today) {
  const date = dateOf(values, today);
  const holdings = symbolsOf(values).map((name) => {
    const symbol = symbolOf(name);
    const shares = numberAt(values, `shares:${name}`, 'shares', symbol);
    if (shares < EPSILON) stop('too-small', { field: `shares:${name}`, name: 'shares', symbol });
    return { symbol, shares, cost: filled(values[`cost:${name}`]) ? numberAt(values, `cost:${name}`, 'cost', symbol) : null };
  });
  // 现金清空，是说先不记现金；填 0 就是 0
  const cash = filled(values.cash) ? roundMoney(numberAt(values, 'cash', 'cash', '', { min: -1e12, open: false })) : null;
  const debt = filled(values.debt) ? roundMoney(numberAt(values, 'debt', 'debt', '', { min: -Infinity })) : 0;
  if (debt < 0) stop('negative', { field: 'debt' });
  return { date, holdings, cash, debt, scratch: !holdings.length && !cash && !debt };
}

/* 算出新账和它的样子，不写存储。from 是正在改期初的那一份，不是改期初就不看现在的账 */
export function openBook(values, { market = null, prices = null, today: day = new Date(), now = Date.now(), op = 'draft', previous = 0, from = null } = {}) {
  const today = formatLocalDate(day);
  const env = { market, today: day };
  try {
    const { date, holdings, cash, debt, scratch } = readOpening(values, today);
    const stamp = new Date(now).toISOString();
    const old = from && amendable(from) ? from : null;
    const base = old || blankSnapshot(bookOf(op));
    const snapshot = withLedger(base, env, (feed) => {
      const quotes = { ...base.quotes };
      const first = Math.max(safeNumber(base.nextId, 1), ...rows(base.holdings).map((item) => safeNumber(item.localId, 0) + 1));
      let added = 0;
      const list = holdings.map(({ symbol, shares, cost }) => {
        const was = rows(base.holdings).find((item) => symbolOf(item?.symbol) === symbol);
        const own = state.quotes[symbol];
        const currency = quoteOf(symbol).currency || currencyOf(symbol);
        // 留一份报价，断网时也估得出市值。没有行情的外币证券，至少记下它用什么钱交易
        if (own?.price > 0) quotes[symbol] = { ...quotes[symbol], symbol, name: own.name || symbol, price: own.price, currency, ...(own.market ? { market: own.market } : {}) };
        else if (currency !== 'CNY') quotes[symbol] = { ...quotes[symbol], symbol, currency };
        const rate = rateOn(currency, date);
        // 成本和起点都没动的，当时折算的汇率也不动
        const settled = was?.openingCost && was.openingCost.price === cost && base.positionOpeningDate === date;
        const openingCost = settled ? was.openingCost : { price: cost, currency, fxRate: rate.value, fxFrom: rate.from };
        if (was && was.quantity === shares && (settled || (cost === null && !was.openingCost))) return was;
        const { openingCost: before, ...rest } = was || { localId: first + added++, symbol, quantity: shares, bucket: 'core', taxRateOverride: '', dividendPerShareTtmOverride: '', dividendPerShareTtmOverrideTouched: false, createdAt: stamp };
        return { ...rest, quantity: shares, ...(cost === null ? {} : { openingCost }), updatedAt: stamp };
      });
      const rates = Object.fromEntries(Object.entries(feed.rates).filter(([, { source }]) => source !== 'default').map(([name, { value }]) => [name, value]));
      return {
        ...base, holdings: list, quotes, rates, nextId: first + added, liabilityCny: debt,
        // 从零开始的，最早的一笔也算进现金，起点跟着第一笔买入走
        ...(scratch ? { positionOpeningDate: '', currentCashCny: 0, currentCashAsOfDate: ALWAYS } : { positionOpeningDate: date, currentCashCny: cash, currentCashAsOfDate: cash === null ? '' : date }),
        ledgerInfo: { ...base.ledgerInfo, origin: 'new', ...(previous ? { previous } : {}), ...(old ? { amended: op } : {}) }
      };
    });
    const after = withLedger(snapshot, env, (feed) => {
      const blind = holdings.filter(({ symbol }) => !quoteOf(symbol).price).map(({ symbol }) => symbol);
      const known = snapshot.holdings.filter((item) => item.openingCost);
      const { netCny } = measure({ account: true });
      return {
        history: scratch ? {} : todayRows(snapshot, today, feed),
        past: old && pastRows(old, snapshot, { prices, today, daily: state.dailySnapshots.find((item) => item.date === today), yearly: state.yearlyHoldings.find((item) => item.year === Number(today.slice(0, 4))) }),
        effect: { date, live: date === today, scratch, netCny, blind, holdings: holdings.length, cashCny: scratch ? 0 : cash, liabilityCny: debt, costed: known.length, costCny: roundMoney(known.reduce((sum, item) => sum + item.quantity * item.openingCost.price * item.openingCost.fxRate, 0)) }
      };
    });
    // 今天的快照是今天真实的样子。起点以前、起点到今天之间都不补
    Object.assign(snapshot, after.past, keepToday(after.past || snapshot, after.history));
    return { ok: true, snapshot, effect: after.effect };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.detail };
    throw error;
  }
}

/* 两份账的内容是不是一样。保存次数和时间不算 */
const plain = ({ ledgerInfo, ...rest }) => text(rest);
export const sameBook = (left, right) => Boolean(left && right) && plain(left) === plain(right);
/* 换上 next 会多几笔、少几笔。不是同一本账的先后版本就给空（H1） */
export const gapBetween = (current, next) => (related(current, next) ? differences(current, next) : null);
/* 导入的账原样收下，只记下它是导入的 */
export function adoptBook(snapshot, { previous = 0, origin = true } = {}) {
  const { previous: old, ...info } = snapshot.ledgerInfo;
  return { ...snapshot, ledgerInfo: { ...info, ...(origin || info.origin ? { origin: info.origin || 'import' } : {}), ...(previous ? { previous } : {}) } };
}

/* 读一份要导入的文件。只看，不改。给出账本，或为什么不能用 */
export function readBook(raw) {
  const { status, snapshot } = readExchange(raw);
  if (status !== 'ok') return { problem: status };
  const { kind, dropped } = inspectLedger(JSON.stringify(snapshot), { supported: LEDGER_VERSION });
  return kind === 'template' ? { problem: 'template' } : { snapshot, dropped: Object.values(dropped).reduce((sum, count) => sum + count, 0) };
}
