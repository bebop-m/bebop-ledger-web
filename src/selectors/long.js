/* 长期复盘（J6）：每个决定过了 30、90、180 天和一年以后怎么样，和当时另一种做法比。只读，不写账本，也不改任何收益口径。
   四种决定各算各的，不加在一起：同一批股票可能既在买入里，也在备兑里。
     买入      实际：这批股票的涨跌、股息和费用。先买的先算卖出，开始记账时就有的最先卖。
     卖 Put    实际：权利金、了结、没了结的负债，接货的从接货起算股票。假设：同一天把接货要用的钱拿去买股票。
     备兑 Call 实际：权利金加这批股票，交了股就停在交股价。假设：这批股票一直拿着。
     卖出      实际：收回现金。假设：没有卖。
   两边的本金、起止日、价格、汇率、每股到手股息都是同一份。本金按人民币算，闲着的钱不算利息。
   到了日子的都算进样本：能比的给结果，不能比的写明缺什么。清仓的、亏的、作废的一样在里面。
   只用到那一天为止的价格、估值和理由，后来补的理由另放一组，不当成事前的判断。 */
import { roundMoney } from '../utils.js';
import { asWritten, modelFor, reasonsFor } from './decisions.js';
import { MAX_GAP_DAYS, daysBetween } from './history.js';
import { addDays } from './market-days.js';
import { leftOn, owedNative, quoteOn } from './options.js';

const SMALL = 0.000001;
const DAYS = [30, 90, 180];
export const HORIZONS = ['30 天', '90 天', '180 天', '一年'];
export const KINDS = ['buy', 'put', 'call', 'sell'];
export const DIMS = ['bucket', 'market', 'reason', 'model'];
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
/* 一年是第二年的同一天，2 月 29 日算到 28 日 */
export function horizonEnd(date, index) {
  if (index < DAYS.length) return addDays(date, DAYS[index]);
  const next = `${Number(date.slice(0, 4)) + 1}${date.slice(4)}`;
  return next.endsWith('-02-29') ? `${next.slice(0, 4)}-02-28` : next;
}
export const marketOf = (symbol) => (/\.HK$/.test(symbol) ? 'HK' : /\.(SH|SZ)$/.test(symbol) ? 'CN' : 'US');

/* 缺了哪一样，这个样本就不能比 */
class Missing extends Error { constructor(code) { super(code); this.code = code; } }
const miss = (code) => { throw new Missing(code); };

/* 几天之内价格变成几倍或几分之一，正好接近整数比的，多半是拆股、合股，股数对不上 */
const JUMP = 1.8;
const isSplit = (left, right) => { const ratio = Math.max(left / right, right / left); return ratio >= JUMP && Math.abs(ratio / Math.round(ratio) - 1) < 0.12; };

/* view 是算好的视图，options 是带估值记录的合约，prices 是历史价格，payouts 给出一家公司公布过的派息 */
export function buildLong({ view, options, prices, currencyOf, payoutsOf }) {
  const { today } = view;
  const links = new Map();
  options.forEach((option) => option.events.forEach((event) => { if (event.trade) links.set(event.trade, [...(links.get(event.trade) || []), { option, event }]); }));

  /* ── 股票：每一批什么时候买、什么时候卖 ── */
  // 视图里同一天的买入排在卖出前面，这里沿用
  // 接货按行权价成交，本来就会和当天收盘差很多，不拿它看拆股
  const books = new Map();
  function bookOf(symbol) {
    if (books.has(symbol)) return books.get(symbol);
    const opening = view.openings.find((item) => item.symbol === symbol);
    const lots = opening ? [{ owner: '', date: view.openingDate || '', shares: opening.shares, cost: 0, outs: [] }] : [];
    const sales = []; let shortOn = '';
    view.trades.filter((item) => item.symbol === symbol && !item.early).sort((left, right) => left.date.localeCompare(right.date)).forEach((trade) => {
      const per = Math.abs(trade.cashImpactCny) / trade.shares; let rest = trade.shares;
      const parts = (links.get(trade.id) || []).map(({ event }) => { const shares = Math.min(rest, event.shares); rest -= shares; return { owner: `leg:${event.id}`, shares }; });
      if (rest > SMALL) parts.push({ owner: `trade:${trade.id}`, shares: rest });
      parts.filter((part) => part.shares > SMALL).forEach((part) => {
        if (trade.side !== 'sell') { lots.push({ owner: part.owner, date: trade.date, shares: part.shares, cost: per * part.shares, price: part.owner.startsWith('trade:') && trade.currency === currencyOf(symbol) ? trade.price : null, outs: [] }); return; }
        sales.push({ owner: part.owner, date: trade.date, shares: part.shares, per });
        let need = part.shares;
        for (const lot of lots) {
          const take = Math.min(need, lot.shares - sum(lot.outs, (out) => out.shares));
          if (take > SMALL) { lot.outs.push({ date: trade.date, shares: take, per }); need -= take; }
        }
        if (need > SMALL) shortOn ||= trade.date;
      });
    });
    const book = { lots, sales, shortOn }; books.set(symbol, book);
    return book;
  }

  /* ── 备兑：每张 Call 占着哪一批股票 ──
     从头到尾走一遍，把持股分成互不重叠的几批，同时开着的几张各占各的。另外卖出的只落在一批上：先是从没备兑过的，
     再是已经了结的（早了结的在前），最后才是还占着的。一批股票先后备兑过几次，后来的买卖每一张都看得到。
     给出每张 Call 那批股票后来是怎么卖掉的；开仓时持股不够的不在里面 */
  const covers = new Map();
  function coversOf(symbol) {
    if (covers.has(symbol)) return covers.get(symbol);
    const { lots, sales } = bookOf(symbol);
    // 同一天开的按登记先后，不看账本里怎么存放，两台设备才一致
    const calls = options.filter((item) => item.symbol === symbol && item.right === 'call').sort((left, right) => left.date.localeCompare(right.date) || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
    const found = new Map(); let pool = [];
    // turn：没备兑过的 0，了结过的 1，还占着的 2。了结的依次放到最后，先后就是数组里的先后
    const take = (shares, list, use) => { let need = shares; list.forEach((batch) => { const part = Math.min(need, batch.shares); if (part <= SMALL) return; batch.shares -= part; need -= part; use({ ...batch, shares: part }); }); pool = pool.filter((batch) => batch.shares > SMALL); };
    const inTurn = () => [...pool].sort((left, right) => left.turn - right.turn);
    const sell = (sale, call) => { const list = inTurn(); take(sale.shares, call ? [...list.filter((batch) => batch.by === call), ...list.filter((batch) => batch.by !== call)] : list, (part) => part.seen.forEach((item) => found.get(item).push({ date: sale.date, shares: part.shares, per: sale.per }))); };
    const callOf = (sale) => calls.find((item) => item.events.some((event) => sale.owner === `leg:${event.id}`));
    const free = (call, date) => { const mine = pool.filter((batch) => batch.by === call); const extra = sum(mine, (batch) => batch.shares) - leftOn(call, date) * call.multiplier; if (extra > SMALL) take(extra, mine, (part) => pool.push({ ...part, by: null, turn: 1 })); };
    const days = [...new Set([...lots, ...sales, ...calls, ...calls.flatMap((item) => item.events)].map((item) => item.date))].sort();
    days.forEach((day) => {
      lots.filter((lot) => lot.date === day).forEach((lot) => pool.push({ shares: lot.shares, by: null, seen: [], turn: 0 }));
      const today = sales.filter((sale) => sale.date === day).map((sale) => ({ sale, call: callOf(sale) })); const [older, opened] = [calls.filter((item) => item.date < day), calls.filter((item) => item.date === day)];
      // 交股、了结、另外卖出，再到当天新开的；当天开仓当天就交股的，跟着它自己那张
      today.filter(({ call }) => call && !opened.includes(call)).forEach(({ sale, call }) => sell(sale, call)); older.forEach((call) => free(call, day));
      today.filter(({ call }) => !call).forEach(({ sale }) => sell(sale));
      opened.forEach((call, index) => {
        const need = call.contracts * call.multiplier; const taken = sum([...older, ...opened.slice(0, index)], (item) => leftOn(item, day) * item.multiplier);
        if (sum(pool, (batch) => batch.shares) - taken > need - SMALL) { found.set(call, []); take(need, inTurn(), (part) => pool.push({ ...part, by: call, seen: [...part.seen, call], turn: 2 })); }
        today.filter((item) => item.call === call).forEach(({ sale }) => sell(sale, call)); free(call, day);
      });
    });
    covers.set(symbol, found);
    return found;
  }

  /* ── 股息：每股到手多少人民币 ──
     只用期限那天已经知道的：那天以前到账的用实际到手的数；除了权还没到账的、没持有的那段，按公布的每股金额、那时的税率和除权日的汇率估。
     到账以后不再另算公布的那一次 */
  const claims = new Map();
  function claimsOf(symbol) {
    if (claims.has(symbol)) return claims.get(symbol);
    const { known, asOf, list, own, taxAt } = payoutsOf(symbol); const told = new Map(own.map((item) => [item, []])); let free = list;
    // 账上的一笔对上公布的哪一次：同一个编号，到账那边认出过是同一次，都不是的看同一天除权
    [(one, item) => one.key === item.key, (one, item) => item.sameAs.includes(one.key), (one, item) => one.on === item.on].forEach((fits, step) => {
      const open = own.filter((one) => step < 2 || !told.get(one).length);
      free = free.filter((item) => { const one = open.find((entry) => fits(entry, item)); if (one) told.get(one).push(item); return !one; });
    });
    const result = { known, asOf, own, told, free, taxAt }; claims.set(symbol, result);
    return result;
  }
  const events = new Map();
  function dividendsOf(symbol, until) {
    const key = `${symbol}|${until}`; if (events.has(key)) return events.get(key);
    const { known, asOf, own, told, free, taxAt } = claimsOf(symbol);
    const guess = (item, own) => { const rate = prices.rateOn(item.currency, item.on); const noted = Boolean(own?.saved && own.taxOn <= until); const tax = taxAt({ exDate: item.on, noted, taxRate: noted ? own.taxRate : 0 }, until); return { on: item.on, tax, per: rate === null ? null : item.amount * (1 - tax.rate) * rate, lack: 'rate' }; };
    const found = { known, asOf, list: [...own.flatMap((item) => {
      if (item.knownOn && item.knownOn <= until) return [{ on: item.on, per: item.amountCny / item.shares }];
      const notices = told.get(item);
      if (notices.length) return notices.map((one) => guess(one, item));
      // 手动补录的，每股是拿后来的实收倒推的，那时并不知道
      return item.typed ? [{ on: item.on, per: null, lack: 'payout' }] : [guess(item, item)];
    }), ...free.map((item) => guess(item, null))] };
    events.set(key, found);
    return found;
  }

  /* 一批股票从买进到那一天：剩下的按那天收盘价，卖掉的按卖出时收的钱，加上期间除权的股息。
     asked 是假设持有的，那段股息账上没有，要行情里查得到才算数 */
  const seriesJump = (symbol, from, to, price) => {
    const list = [...(price ? [{ date: from, value: price }] : []), ...prices.quotesIn(symbol, from, to)];
    return list.some((item, index) => index && daysBetween(list[index - 1].date, item.date) <= MAX_GAP_DAYS && isSplit(list[index - 1].value, item.value));
  };
  function grown(symbol, lot, until, { asked = false } = {}) {
    const outs = lot.outs.filter((out) => out.date <= until); const left = lot.shares - sum(outs, (out) => out.shares); const holds = left > SMALL;
    const end = holds ? prices.on(symbol, until) || miss('price') : null;
    if (seriesJump(symbol, lot.date, holds ? until : outs.at(-1).date, lot.price)) miss('split');
    const { known, asOf, list } = dividendsOf(symbol, until); const taxes = [];
    // 派息资料停在那以前很久的，后来有没有派过说不准
    if (asked && (!known || (asOf && asOf < until && daysBetween(asOf, until) > MAX_GAP_DAYS))) miss('dividend');
    const dividend = sum(list.filter((item) => item.on > lot.date && item.on <= until), (item) => {
      // 除权日当天卖的，股息还是自己的
      const held = lot.shares - sum(outs.filter((out) => out.date < item.on), (out) => out.shares);
      if (held <= SMALL) return 0;
      if (item.tax) taxes.push(item.tax);
      return item.per === null ? miss(item.lack) : item.per * held;
    });
    return { left: holds ? left : 0, valueCny: holds ? left * end.price * end.rate : 0, soldCny: sum(outs, (out) => out.shares * out.per), dividend: roundMoney(dividend), taxes, end, rough: Boolean(end) && !end.same };
  }
  const lines = (...items) => { const list = items.map(([key, value]) => ({ key, cny: roundMoney(value) })).filter((item) => item.cny); return { lines: list, gainCny: roundMoney(sum(list, (item) => item.cny)) }; };
  /* 有没有用到估的股息，用的是哪几种税率。有假设一栏的看假设，它从头拿到尾，实际用到的都在里面 */
  const ratesOf = (taxes) => [...new Set(taxes.map((item) => item.rate))].sort((left, right) => left - right);
  const estimated = ({ taxes }) => { const late = taxes.filter((item) => item.later); return { guessed: taxes.length > 0, taxRates: ratesOf(taxes.filter((item) => !item.later)), taxLater: late.length > 0, laterRates: ratesOf(late), laterFrom: late[0]?.later || null }; };
  const priceAt = (symbol, date) => prices.on(symbol, date) || miss('start');

  /* ── 四种决定 ── */
  const COUNT = {
    buy({ trade, until }) {
      const lot = bookOf(trade.symbol).lots.find((item) => item.owner === `trade:${trade.id}`); const now = grown(trade.symbol, lot, until);
      return { capitalCny: roundMoney(lot.cost), actual: lines(['stock', now.valueCny + now.soldCny - lot.cost], ['dividend', now.dividend]), other: null, status: !now.left ? 'sold' : now.left < lot.shares - SMALL ? 'part' : 'held', to: now.end, rough: now.rough, ...estimated(now) };
    },
    sell({ trade, shares, until }) {
      const capital = Math.abs(trade.cashImpactCny) / trade.shares * shares; const kept = grown(trade.symbol, { date: trade.date, shares, outs: [], price: trade.currency === currencyOf(trade.symbol) ? trade.price : null }, until, { asked: true });
      return { capitalCny: roundMoney(capital), actual: lines(), other: lines(['stock', kept.valueCny - capital], ['dividend', kept.dividend]), status: 'cash', to: kept.end, rough: kept.rough, ...estimated(kept) };
    },
    put({ option, until }) {
      const { symbol } = option; const start = priceAt(symbol, option.date); const capital = option.strike * option.shares * option.fxRate;
      const own = contractPart(option, until);
      const taken = own.events.filter((event) => event.kind === 'assign').map((event) => { const lot = bookOf(symbol).lots.find((item) => item.owner === `leg:${event.id}`); if (!lot || lot.shares < event.shares - SMALL) miss('stock'); return { lot, now: grown(symbol, lot, until) }; });
      // 同一天买入：用同一种货币那天的汇率，整股，手续费照自己那天以前最近一笔填了费用的同市场买卖
      const unit = start.price * (option.currency === currencyOf(symbol) ? option.fxRate : start.rate); const fee = feeRate(symbol, option.date);
      const shares = Math.floor(capital / (unit * (1 + (fee ?? 0))) + SMALL); if (shares < 1) miss('small');
      const kept = grown(symbol, { date: option.date, shares, outs: [] }, until, { asked: true });
      return {
        capitalCny: roundMoney(capital), status: own.status,
        actual: lines(['premium', option.receivedCny], ['settle', own.settled], ['owed', -own.owed], ['stock', sum(taken, ({ lot, now }) => now.valueCny + now.soldCny - lot.cost)], ['dividend', sum(taken, ({ now }) => now.dividend)]),
        other: lines(['stock', kept.valueCny - shares * unit], ['dividend', kept.dividend], ['fee', -shares * unit * (fee ?? 0)]), otherShares: shares, feeRate: fee, from: start, to: kept.end, rough: kept.rough || !start.same || taken.some(({ now }) => now.rough), ...estimated(kept)
      };
    },
    call({ option, until }) {
      const { symbol } = option; const { sales } = bookOf(symbol); const start = priceAt(symbol, option.date); const need = option.shares;
      if (option.events.some((event) => event.kind === 'assign' && event.date <= until && !sales.some((sale) => sale.owner === `leg:${event.id}` && sale.shares > event.shares - SMALL))) miss('stock');
      const outs = coversOf(symbol).get(options.find((item) => item.id === option.id)) || miss('naked');
      const own = contractPart(option, until);
      const capital = need * start.price * start.rate; const lot = { date: option.date, shares: need, outs };
      const now = grown(symbol, lot, until); const kept = grown(symbol, { ...lot, outs: [] }, until, { asked: true });
      return {
        capitalCny: roundMoney(capital), status: own.status,
        actual: lines(['premium', option.receivedCny], ['settle', own.settled], ['owed', -own.owed], ['stock', now.valueCny + now.soldCny - capital], ['dividend', now.dividend]),
        other: lines(['stock', kept.valueCny - capital], ['dividend', kept.dividend]), otherShares: need, from: start, to: kept.end, rough: kept.rough || !start.same, ...estimated(kept)
      };
    }
  };
  /* 合约自己到那一天的收付和负债。没了结的要有那天前后的估值，过了期没记结果的说不清 */
  function contractPart(option, until) {
    const settled = option.events.filter((event) => event.date <= until); const left = leftOn(option, until);
    let owed = 0;
    if (left > SMALL) {
      if (option.expiry < until) miss('unsettled');
      const quote = quoteOn(option, until); if (daysBetween(quote.date, until) > MAX_GAP_DAYS) miss('mark');
      owed = owedNative(option, until) * (prices.rateOn(option.currency, until) ?? miss('rate'));
    }
    const kinds = new Set(settled.map((event) => event.kind));
    return { events: settled, settled: sum(settled, (event) => event.cashCny), owed, status: left > SMALL ? 'open' : kinds.size === 1 ? [...kinds][0] : 'mixed' };
  }
  /* 那天以前最近一笔填了费用的同市场买卖，费用占成交额多少。没填的不当成零费用；一笔都没有给 null，按零算并写明 */
  function feeRate(symbol, date) {
    const last = view.trades.filter((item) => item.feeCny > 0 && item.date <= date && marketOf(item.symbol) === marketOf(symbol) && !links.has(item.id)).sort((left, right) => left.date.localeCompare(right.date)).at(-1);
    return last ? last.feeCny / (last.shares * last.price * last.fxRate) : null;
  }

  /* ── 分组用的几样，只看决定那天已经有的 ── */
  function reasonOf(family, id, date) {
    const [now] = reasonsFor(view, family, id); if (!now) return 'none';
    const then = asWritten(now, date);
    return !then ? 'late' : then.tag ? `tag:${then.tag}` : then.text ? 'words' : 'none';
  }
  function modelKey(family, id, date) {
    const { model, unsure, doubt } = modelFor(view, family, id, date);
    return !model ? 'none' : unsure || doubt ? 'unclear' : model.id;
  }
  const bucketOn = (symbol, date) => view.trades.filter((item) => item.symbol === symbol && item.date <= date).sort((left, right) => left.date.localeCompare(right.date)).at(-1)?.bucket || (view.holdings.find((item) => item.symbol === symbol)?.bucket === 'income' ? 'income' : 'core');
  const decisions = [
    ...view.trades.flatMap((trade) => {
      const shares = trade.shares - sum(links.get(trade.id) || [], ({ event }) => event.shares);
      return shares > SMALL ? [{ kind: trade.side === 'sell' ? 'sell' : 'buy', family: 'trades', id: trade.id, symbol: trade.symbol, date: trade.date, bucket: trade.bucket, shares, trade }] : [];
    }),
    ...options.map((raw) => {
      const seen = view.options.find((item) => item.id === raw.id);
      const option = { ...raw, shares: raw.contracts * raw.multiplier, receivedCny: seen.receivedCny, events: raw.events.map((event) => ({ ...event, cashCny: seen.events.find((item) => item.id === event.id).cashCny })) };
      return { kind: raw.right, family: 'options', id: raw.id, symbol: raw.symbol, date: raw.date, bucket: bucketOn(raw.symbol, raw.date), shares: option.shares, option };
    })
  ].map((item) => ({ ...item, market: marketOf(item.symbol), reason: reasonOf(item.family, item.id, item.date), model: modelKey(item.family, item.id, item.date) })).sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id));

  /* 一个决定在一个期限上的样子。那一天过完了才算到期 */
  function sampleOf(item, index) {
    const until = horizonEnd(item.date, index); const { trade } = item; const base = { ...item, key: `${index}~${item.family}~${item.id}`, horizon: index, until };
    if (until >= today) return { ...base, state: 'pending' };
    try {
      if (trade?.early) miss('early');
      // 只看期限以前有没有卖超。后来才记错的，不影响早就到期的
      const { shortOn } = bookOf(item.symbol); if (shortOn && shortOn <= until) miss('oversold');
      return { ...base, state: 'ok', ...COUNT[item.kind]({ ...item, until }) };
    } catch (error) { if (error instanceof Missing) return { ...base, state: 'missing', missing: error.code }; throw error; }
  }
  const made = new Map();
  const at = (index) => { if (!made.has(index)) made.set(index, decisions.map((item) => sampleOf(item, index))); return made.get(index); };
  return {
    count: decisions.length, samples: at, find: (key) => at(Number(String(key).split('~')[0]) || 0).find((item) => item.key === key) || null
  };
}

/* 一组样本合起来。收益率是收益之和除以本金之和，本金大的分量重 */
export function totalOf(list) {
  const [ok, missing, pending] = ['ok', 'missing', 'pending'].map((state) => list.filter((item) => item.state === state));
  const capitalCny = roundMoney(sum(ok, (item) => item.capitalCny)); const rate = (value) => (capitalCny > 0 ? value / capitalCny : null);
  const gainCny = roundMoney(sum(ok, (item) => item.actual.gainCny)); const compared = ok.length > 0 && ok.every((item) => item.other);
  const otherCny = compared ? roundMoney(sum(ok, (item) => item.other.gainCny)) : null;
  return {
    due: ok.length + missing.length, ok: ok.length, missing: missing.length, pending: pending.length, coverage: ok.length + missing.length ? ok.length / (ok.length + missing.length) : null,
    capitalCny, gainCny, otherCny, rate: ok.length ? rate(gainCny) : null, otherRate: compared ? rate(otherCny) : null,
    // 有得比的，数实际比假设好的；没得比的，数赚钱的
    ahead: ok.filter((item) => item.actual.gainCny > (item.other ? item.other.gainCny : 0)).length
  };
}
export function groupsOf(list, dim) {
  const groups = new Map(); list.filter((item) => item.state !== 'pending').forEach((item) => groups.set(item[dim], [...(groups.get(item[dim]) || []), item]));
  return [...groups].map(([key, own]) => ({ key, ...totalOf(own) })).sort((left, right) => right.due - left.due || String(left.key).localeCompare(String(right.key)));
}
