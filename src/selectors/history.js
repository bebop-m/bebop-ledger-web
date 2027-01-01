/* 资产轨迹与区间变化。只做整理与相减，输入全部来自读模型，不读内存状态，不写存储。
   一条规则贯穿全文：说得清的才给结论。每个区间都带着实际起止日、逐笔出入金和不能下结论的原因。 */

import { sanitizeDailySnapshotEntry } from '../utils.js';
import { optionsOwed, unseenOwed } from './options.js';
import { closeYears } from './year-close.js';

/* 相邻两次记录隔得比这久，曲线就断开。平时的周末与春节、国庆长假都在这个范围内 */
export const MAX_GAP_DAYS = 10;
export const STALE_DAYS = 7;
export const RANGE_IDS = ['week', 'month', 'quarter', 'year'];
const DAY_MS = 86400000;
/* 各笔都已到分，逐笔相加后只剩浮点误差 */
const CENT = 0.005;
/* 快照里净资产、股票、现金各自四舍五入过，互相核对时最多差一两分 */
const ROUNDING = 0.02;
const SHARE = 0.000001;
/* 解释一处差额时最多试这么多笔，免得组合数失控。试不出来就当没有解释 */
const MAX_LATE = 12;
/* 同一处差额可能有好几种解释，最多带着这么多种往前核对，先留最近发生的 */
const MAX_READINGS = 32;
/* 不能完全确定的原因分两种。这三种只有使用者知道答案，才请他核对；其余的由程序估算并写明，不当成待办 */
export const ASKS = new Set(['cash-unexplained', 'shares-unexplained', 'oversold']);
/* 只作说明、不影响结论的几条 */
export const NOTES = new Set(['skipped-without-cash', 'transit-added', 'late-filled', 'year-closed']);

/* 这一笔当时实际动了多少现金。成交单按整笔结算，用单价、股数和汇率再乘一遍会差一分，逐笔累起来就对不上那天的余额。
   只认同一个方向、正好差一分的；校准时已经在余额里的（记着 0）和差得更多的，仍按这一笔自己的数算 */
export const settledCny = (item, amount) => { const own = item?.cashTrackedCny; return isNumber(own) && Number(own) * amount > 0 && Math.abs(Math.abs(Number(own) - amount) - 0.01) < CENT ? money(Number(own)) : amount; };
const money = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const label = (date) => date.toISOString().slice(0, 10);
const utc = (date) => new Date(`${date}T00:00:00Z`);
export const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / DAY_MS);
const sum = (items, pick) => money(items.reduce((total, item) => total + pick(item), 0));

/* 区间起点。近 7 天是 7 天前那次记录；本月从上月末起；近 3 个月是三个月前的同一天，没有那天就取月末；今年从去年末起 */
export function rangeStart(id, today) {
  const [year, month, day] = today.split('-').map(Number);
  if (id === 'week') return label(new Date(utc(today).getTime() - 7 * DAY_MS));
  if (id === 'month') return label(new Date(Date.UTC(year, month - 1, 0)));
  if (id === 'year') return `${year - 1}-12-31`;
  const last = new Date(Date.UTC(year, month - 3, 0)).getUTCDate();
  return label(new Date(Date.UTC(year, month - 4, Math.min(day, last))));
}

const isNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
/* 价格、昨收和汇率只认大于 0 的数。空值会被 Number 变成 0，不能直接拿来换算 */
export const positive = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;

/* 某一天的打新在途：买了、到那天还没卖的股数乘成本。按当天的记录全部记完来算 */
export function transitOn(date, rounds) {
  return sum(rounds.filter((round) => round.date <= date), (round) => {
    const sold = round.sells.reduce((total, sell) => (sell.date <= date ? total + sell.shares : total), 0);
    return money(Math.max(0, round.shares - sold) * round.costPerShare);
  });
}

const count = (point, symbol) => point.holdings.reduce((total, item) => (item.symbol === symbol ? total + item.shares : total), 0);
const cashLeg = { slack: CENT, read: (point) => point.cashCny, of: (item) => item.amount };
const shareLeg = (symbol) => ({ symbol, slack: SHARE, read: (point) => (point.sharesKnown ? count(point, symbol) : null), of: (item) => (item.symbol === symbol ? item.shares : 0) });
const transitLeg = { slack: ROUNDING, read: (point) => point.seenTransitCny, of: (item) => item.transit || 0 };

/* 写快照时，当天的缴款、卖出和流水可能还没记。拿前后最近一次的现金和持股对一对，就知道差的是哪几笔。
   items 是那时还没记的；sure 为假，是找不到唯一说得通的答案。 */
function timing(point, points, moves, fullTransit) {
  const lateAt = (at) => moves.filter((item) => item.date <= at.date && (item.date === at.date || (item.bookedOn ?? item.touchedOn) >= at.date));
  const late = lateAt(point).sort((left, right) => (left.date < right.date ? 1 : -1));
  if (!late.length) return { items: [], sure: true, open: false };
  const seen = point.seenTransitCny === null ? [] : [{ leg: transitLeg, off: point.seenTransitCny - fullTransit }];
  const proof = explain(seen, [], late).length ? seen : [];
  const legs = [cashLeg, ...new Set(late.map((item) => item.symbol).filter(Boolean))].map((leg) => (typeof leg === 'string' ? shareLeg(leg) : leg));
  // 前后各找最近一次自己没有晚记的，再加上今天
  const clean = points.filter((other) => other !== point && other.cashModel === point.cashModel && other.cashCny !== null && (other.live || !lateAt(other).length));
  const anchors = [clean.find((other) => other.date > point.date), clean.findLast((other) => other.date < point.date), clean.find((other) => other.live)];
  const readings = anchors.filter((other, index) => other && anchors.indexOf(other) === index && point.cashCny !== null).map((other) => {
    const [from, to, sign] = other.date < point.date ? [other.date, point.date, -1] : [point.date, other.date, 1];
    const moved = moves.filter((item) => item.date > from && item.date <= to);
    const gaps = legs.map((leg) => ({ leg, off: leg.read(point) === null || leg.read(other) === null ? null : leg.read(point) - leg.read(other) + sign * moved.reduce((total, item) => total + leg.of(item), 0) })).filter((gap) => gap.off !== null);
    return explain([...gaps, ...proof], [], late);
  });
  const found = [...readings, ...(proof.length ? [explain(proof, [], late)] : [])].find((list) => list.length) || [];
  const effect = (items) => [transitLeg.of, (item) => (item.flowId ? item.amount : 0)].map((of) => sum(items, of)).join();
  const sure = found.length > 0 && found.every((items) => effect(items) === effect(found[0]));
  return { items: sure ? found[0] : [], sure, open: late.some((item) => item.transit) };
}

/* 核对快照里的净资产由什么组成。网页写的快照含打新在途，结算脚本写的不含，账本里两种都有。
   净资产减去股票、现金，加回负债，剩下的正好等于在途就是已含；正好是 0 就是漏了，补上才能和今天比；
   两样都不是，或者缺了哪一项，就不动它，并说明没法确认。原来记的数另外留着。
   当天正好有缴款或卖出、又分不清快照写在前还是后的，宁可不用这一天，也不猜一个数画出假的涨跌。 */
function compose(points, rounds, moves, { options = [], bookedOn = () => '' } = {}) {
  const opened = points.map((point) => {
    const base = { ...point, recordedNetCny: point.netCny, restCny: null, seenTransitCny: null, unposted: [] };
    if (point.live) return base;
    const cash = point.cashCny ?? (point.cashModel ? null : 0);
    base.rest = point.netCny === null || [point.stockCny, cash, point.liabilityCny].includes(null) ? null : money(point.netCny + point.liabilityCny + (point.owedCny || 0) - point.stockCny - cash);
    // 剩下的是 0 时看不出是没有在途还是漏了，不能拿来作证
    if (base.rest !== null && Math.abs(base.rest) > ROUNDING) base.seenTransitCny = base.rest;
    return base;
  });
  /* 期权那天欠多少，按合约记录推出来：那时还没记进账的几步不算。接货和它带出的买卖同进同退 */
  const owedOf = (point, unposted) => {
    const deals = new Set(unposted.filter((item) => item.kind === 'trade').map((item) => item.id));
    const without = new Set([...unposted.filter((item) => item.kind === 'option').map((item) => item.key), ...options.flatMap((item) => item.events).filter((item) => item.trade && deals.has(item.trade)).map((item) => item.id)]);
    return optionsOwed(options, point.date, (currency) => (currency === 'CNY' ? 1 : point.rates[currency]), without);
  };
  return opened.map(({ rest, owedCny, ...given }) => {
    if (given.live) return { ...given, makeup: 'whole' };
    const unseen = options.length ? unseenOwed(options, given.date, (currency) => (currency === 'CNY' ? 1 : given.rates[currency]), bookedOn) : 0;
    const point = unseen && given.netCny !== null ? { ...given, netCny: money(given.netCny - unseen) } : given;
    const full = transitOn(point.date, rounds);
    const { items, sure, open } = timing(point, opened, moves, full);
    const transitCny = money(full - sum(items, transitLeg.of));
    const base = { ...point, transitCny, unposted: items, ...(options.length ? { optionCny: owedOf(point, items) } : {}), whole: { transitCny: full, ...(options.length ? { optionCny: owedOf(point, []) } : {}), netted: money((owedCny || 0) + unseen) } };
    if (point.netCny === null) return { ...base, makeup: 'none' };
    if (rest === null) return { ...base, makeup: 'unknown' };
    if (Math.abs(rest) <= ROUNDING && open && !sure) return { ...base, makeup: 'timing', netCny: null, missing: 'timing' };
    if (Math.abs(rest - transitCny) <= ROUNDING) return { ...base, makeup: 'whole' };
    if (Math.abs(rest) <= ROUNDING) return { ...base, makeup: 'added', netCny: money(point.netCny + transitCny) };
    return { ...base, makeup: 'mismatch', restCny: money(rest - transitCny) };
  });
}

/* 补正那天的股票市值（J1d-01）。按补正以后剩下的股数算，不拿差了几股去加减旧总数：清仓的一定是 0，费用不进市值。
   那天的总市值是当时按报价估的，本身就是证据：只有一只时，单价由它折出来；几只的价格加起来正好等于它，也算有据。
   只缺没动过的那几只的价格时，从总市值里减去别的就是它们的。减不出正数的说不清，返回 null，不猜一个数。
   list 每只是 { before, after, found, deal }：以前和以后的股数，那天查到的价格，成交价 */
function worthAfter(stockCny, list) {
  const old = list.filter((item) => item.before > SHARE); const left = list.filter((item) => item.after > SHARE);
  if (!left.length) return { value: 0, estimated: false };
  const total = (items, count, price = (item) => item.found.value) => items.reduce((sum, item) => sum + item[count] * price(item), 0);
  const rough = (item) => item.found?.value ?? item.deal;
  const fresh = left.filter((item) => item.before <= SHARE);
  const added = { value: total(fresh, 'after', rough), estimated: fresh.some((item) => !item.found?.same) };
  const moved = (item) => Math.abs(item.after - item.before) > SHARE;
  if (!old.some(moved)) return { value: stockCny + added.value, estimated: added.estimated };
  if (old.length === 1) return { value: old[0].after * stockCny / old[0].before + added.value, estimated: added.estimated };
  const agreed = old.every((item) => item.found) && Math.abs(total(old, 'before') - stockCny) <= ROUNDING;
  const [known, open] = [old.filter((item) => agreed || item.found?.same), old.filter((item) => !agreed && !item.found?.same)];
  const priced = total(known, 'after') + added.value;
  if (!open.some((item) => item.after > SHARE)) return { value: priced, estimated: added.estimated };
  const [changed, still] = [open.filter(moved), open.filter((item) => !moved(item))];
  const rest = stockCny - total(known, 'before');
  // 动过的只有一只说不清，它的单价也能减出来
  if (changed.length === 1 && !still.length) return rest > ROUNDING ? { value: priced + changed[0].after * rest / changed[0].before, estimated: true } : null;
  if (changed.some((item) => !(rough(item) > 0))) return null;
  const quiet = still.length ? rest - total(changed, 'before', rough) : 0;
  return still.length && quiet <= ROUNDING ? null : { value: priced + quiet + total(changed, 'after', rough), estimated: true };
}

/* 一台设备离线记的，过几天才同步过来，那几天的快照是云端按旧账本写的，少了这几笔，金额会在周末跳回旧值。
   从现在的余额和持股逐笔往回推，每天日终该是多少就知道了；更早还有一份快照两头都对得上，中间就没有别的调整。
   这时某天的差额正好是最近几笔记录，就把那天的股数、现金、市值和净资产补正。存着的快照不改，原来记的数另外留着。
   股票按 worthAfter 算，说不准的写明是估计。解释不了的、净资产本身就对不上的，都不动。
   synced 为真，是早就记下、只是同步晚了；为假，是过后才补记的 */
const FILLS = new Set(['trade', 'flow', 'dividend', 'ipo', 'option']);
export function fillLate(points, moves, priceAt) {
  const plain = points.map(({ whole, ...point }) => point);
  const live = plain.at(-1);
  if (!live?.live || !live.cashModel || live.cashCny === null) return plain;
  const symbols = [...new Set([...points.flatMap((point) => point.holdings), ...moves].map((item) => item.symbol).filter(Boolean))];
  const legs = [cashLeg, ...symbols.map(shareLeg)];
  const usable = (point) => !point.live && point.cashModel && point.cashCny !== null && point.sharesKnown;
  /* 那天记的，减去往回推出来的 */
  const gapsOf = (point) => { const since = moves.filter((item) => item.date > point.date); return legs.map((leg) => ({ leg, off: leg.read(point) - since.reduce((total, item) => total - leg.of(item), leg.read(live)) })); };
  const matches = (gaps) => gaps.every(({ leg, off }) => Math.abs(off) <= leg.slack);
  const fill = ({ whole, ...point }, gaps) => {
    if (point.netCny === null || point.stockCny === null || !['whole', 'added'].includes(point.makeup)) return null;
    const recent = moves.filter((item) => item.date <= point.date && daysBetween(item.date, point.date) <= MAX_GAP_DAYS).sort((left, right) => (left.date < right.date ? 1 : -1));
    const transit = point.seenTransitCny === null ? [] : [{ leg: transitLeg, off: point.seenTransitCny - whole.transitCny }];
    const ways = explain([...gaps, ...transit], [], recent).sort((left, right) => left.length - right.length);
    // 有几种说法时，每一种都要站得住。不知道什么时候记的，说不清是同步晚了还是改过旧账，照旧请人核对
    if (!ways.length || !ways.every((list) => list.length && list.every((item) => FILLS.has(item.kind) && (item.bookedOn ?? item.touchedOn)))) return null;
    const [items] = ways;
    const holdings = symbols.map((symbol, index) => ({ symbol, before: count(point, symbol), shares: Number((count(point, symbol) - gaps[index + 1].off).toFixed(6)) }));
    if (holdings.some((item) => item.shares < -SHARE)) return null;
    const changed = holdings.some((item) => Math.abs(item.shares - item.before) > SHARE);
    const worth = changed ? worthAfter(point.stockCny, holdings.map(({ symbol, before, shares }) => { const own = items.find((item) => item.symbol === symbol); return { before, after: shares, found: priceAt(symbol, point.date), deal: own?.price }; })) : { value: point.stockCny, estimated: false };
    if (!worth) return null;
    const [stock, { estimated }] = [money(worth.value) - point.stockCny, worth];
    const cash = -gaps[0].off;
    return { items, point: {
      ...point, transitCny: whole.transitCny, ...('optionCny' in whole ? { optionCny: whole.optionCny } : {}), unposted: [],
      late: { count: items.length, estimated, synced: items.every((item) => item.date < point.date && (item.bookedOn ?? item.touchedOn) < point.date) },
      cashCny: money(point.cashCny + cash), stockCny: money(point.stockCny + stock),
      netCny: money(point.netCny + cash + stock + whole.transitCny - point.transitCny - ((whole.optionCny || 0) - whole.netted)),
      holdings: holdings.filter((item) => item.shares > SHARE).map(({ symbol, shares }) => ({ symbol, shares }))
    } };
  };
  /* 差的只有当天那几笔、第二天的快照就有了，是那天先存快照、后记的账，不是晚到，照旧按当天先后处理 */
  const lasting = (run, at) => { const { items, point } = run[at].made; return items.some((item) => item.date < point.date || run[at + 1]?.made.items.includes(item)); };
  /* 一段一段地补：前面有一份对得上的，中间每天都解释得了，后面又对上了，或者正好接到今天。一直没有恢复的，不是同步晚了 */
  const done = [...plain];
  let [proven, run] = [false, []];
  points.forEach((point, index) => {
    if (!point.live && !usable(point)) return;
    const gaps = point.live ? [] : gapsOf(point);
    if (matches(gaps)) { if (proven) run.forEach(({ at, made }, order) => { if (lasting(run, order)) done[at] = made.point; }); [proven, run] = [true, []]; return; }
    const made = proven ? fill(point, gaps) : null;
    if (made) run.push({ at: index, made }); else [proven, run] = [false, []];
  });
  return done;
}

/* 每日快照，直接取自账本原文：载入内存时会把缺的净资产补成 0、缺的汇率补成默认值，这里把「没有」还原成 null。
   同一天有多条时取最后一条能用的。今天的一条由当前合计代替，缺价时留空。 */
export function buildPoints({ originals, today, live, rounds = [], moves = [], options = [], bookedOn }) {
  const byDate = new Map();
  originals.forEach((raw) => {
    const item = sanitizeDailySnapshotEntry(raw);
    if (!item || item.date >= today) return;
    const shares = item.holdings.some((holding) => holding.shares > 0);
    // 有持股而股票市值记成 0，是当天没取到报价，不是跌到了 0
    const noPrice = shares && isNumber(raw.totalMarketValueCny) && Number(raw.totalMarketValueCny) === 0;
    const point = {
      date: item.date, netCny: isNumber(raw.netCny) && !noPrice ? money(item.netCny) : null, missing: noPrice ? 'price' : isNumber(raw.netCny) ? '' : 'net',
      stockCny: isNumber(raw.totalMarketValueCny) && !noPrice ? money(item.totalMarketValueCny) : null,
      cashCny: item.cashCny, liabilityCny: isNumber(raw.liabilityCny) ? money(item.liabilityCny) : null, cashModel: item.cashModelActive,
      // 净资产里已经减掉的期权负债。没写就是没减过
      ...(isNumber(raw.optionLiabilityCny) ? { owedCny: money(Number(raw.optionLiabilityCny)) } : {}),
      rates: { HKD: positive(raw.rates?.HKD), USD: positive(raw.rates?.USD) },
      holdings: item.holdings.filter((holding) => holding.shares > 0).map(({ symbol, shares: count }) => ({ symbol, shares: count })),
      // 一只都没列，只有股票市值也记着 0 时才能当作真的没有持股
      sharesKnown: Array.isArray(raw.holdings) && (shares || (isNumber(raw.totalMarketValueCny) && Number(raw.totalMarketValueCny) === 0)), live: false
    };
    const kept = byDate.get(point.date);
    if (!kept || point.netCny !== null || kept.netCny === null) byDate.set(point.date, point);
  });
  const points = compose([
    ...[...byDate.values()].sort((left, right) => (left.date < right.date ? -1 : 1)), { transitCny: 0, ...live, sharesKnown: true, date: today, live: true }
  ], rounds, moves, { options, bookedOn });
  /* 分段：隔得太久，或从不含现金变成含现金，两边就不能连成一条线 */
  let segment = 0;
  let previous = null;
  points.forEach((point) => {
    point.segment = null;
    if (point.netCny === null) return;
    if (previous && (daysBetween(previous.date, point.date) > MAX_GAP_DAYS || previous.cashModel !== point.cashModel)) segment += 1;
    point.segment = segment;
    previous = point;
  });
  return points;
}

/* 起点那份快照之后才算数的：之后发生的，加上当天发生、写快照时还没记的 */
const after = (start, moves) => moves.filter((item) => item.date > start.date || start.unposted.includes(item));

/* 从起点逐次核对：那天记下的数，应当等于起点的数加上到那天为止的每一笔。
   返回期末差多少，以及最早从哪天开始对不上。期间改过又改回来，两头相等，只有这样才看得出来。
   当天发生的，或者过后才补记的，那天的快照可能还没含它。差额正好是其中几笔时不算问题。 */
function trace({ start, later, read, of, moves, scale }) {
  const whole = (value) => Math.round(value * scale);
  const from = read(start);
  const past = after(start, moves);
  let first = null;
  let gap = null;
  let matched = start.date;
  for (const point of later) {
    const actual = read(point);
    if (actual === null || (first && !point.live)) continue;
    const due = past.filter((item) => item.date <= point.date);
    const off = whole(actual) - whole(from) - due.reduce((total, item) => total + whole(of(item)), 0);
    if (point.live) gap = off / scale;
    if (off && !first && (point.live || !cameLate(-off, due.filter((item) => item.date === point.date || item.touchedOn >= point.date), (item) => whole(of(item))))) first = { since: matched, date: point.date, amount: off / scale };
    if (!first) matched = point.date;
  }
  return { gap, first };
}
function cameLate(target, items, of) {
  let sums = new Set([0]);
  items.sort((left, right) => (left.date < right.date ? 1 : -1)).slice(0, MAX_LATE).forEach((item) => { sums = new Set([...sums, ...[...sums].map((value) => value + of(item))]); });
  return sums.has(target);
}

/* 现金：对得上，说明期间没有别的调整；对不上的差额可能是校准，也可能是补记了起点之前的流水。没有起点现金就无从证明。
   修订历史里写着这段时间校准过的，差额就是校准来的，不用请人再找。后来把漏记的补上，差额自然变小，补齐了就不提 */
function checkCash(start, later, moves, calibrated) {
  if (start.cashCny === null) return { gapCny: null, doubts: [{ code: 'cash-unproven' }] };
  const { gap, first } = trace({ start, later, read: cashLeg.read, of: cashLeg.of, moves, scale: 100 });
  if (!first) return { gapCny: gap, doubts: [] };
  if (calibrated) return { gapCny: gap, doubts: gap ? [{ code: 'cash-calibrated', amountCny: gap, date: calibrated }] : [] };
  return { gapCny: gap, doubts: [gap ? { code: 'cash-unexplained', amountCny: gap, since: first.since, date: first.date } : { code: 'cash-moved', amountCny: first.amount, date: first.date }] };
}

/* 持股：同样逐次对，每只分开。多出来或少掉的股数没有成交对应，市值变化就不是赚的 */
function checkShares(start, later, moves) {
  if (!start.sharesKnown) return { symbols: [], doubts: [{ code: 'shares-unproven' }] };
  const symbols = [...new Set([...[start, ...later].flatMap((point) => point.holdings), ...moves].map((item) => item.symbol).filter(Boolean))];
  const doubts = symbols.flatMap((symbol) => {
    const { read, of } = shareLeg(symbol);
    const { gap, first } = trace({ start, later, read, of, moves: moves.filter((item) => item.symbol === symbol), scale: 1e6 });
    return first ? [{ code: gap ? 'shares-unexplained' : 'shares-moved', symbol, shares: gap || first.amount, ...(gap ? { since: first.since } : {}), date: first.date }] : [];
  });
  return { symbols: symbols.filter((symbol) => !doubts.some((item) => item.symbol === symbol)), doubts };
}

/* 这段时间的现金和持股，能不能用记下的每一笔从头说到尾。说不清，或者起点本身就不全的，算出来的收益只能叫估算。
   只看两头之间，所以过去的年份也能查；校准过的差额有来历，不算说不清。
   股数对不上的不在内：多出来的市值本来就没算成赚的（returns.js 的 unearned），说不清的现金才会混进收益 */
const UNSETTLED = new Set(['cash-unexplained', 'cash-unproven', 'shares-unproven']);
export function unsettled({ points, moves, calibrations = [] }, from, to) {
  const [start, ...rest] = points.filter((point) => point.date >= from && point.date <= to && point.netCny !== null && point.cashModel);
  if (!rest.length) return false;
  const last = rest.at(-1);
  const later = [...rest.slice(0, -1), { ...last, live: true }];
  const known = moves.filter((item) => item.date <= last.date && !(last.unposted || []).includes(item));
  const calibrated = calibrations.findLast((item) => item.date >= start.date && item.date <= last.date)?.date || '';
  return [...checkCash(start, later, known, calibrated).doubts, ...checkShares(start, later, known).doubts].some(({ code }) => UNSETTLED.has(code));
}

/* 现金、持股和打新在途要一起说得通。上面两项各查各的，会把同一笔买入的股数当成已记、现金当成没记。
   一笔记录要么整笔已在那天的快照里，要么整笔还没有；记进去以后，后面的快照也不会又少了它。
   从最近一次往回找：后面都还没记的，前面更不会有。只查前面没有疑问的几项，免得同一处说两遍。 */
function checkTogether(start, later, moves, { cash, symbols }) {
  const past = after(start, moves);
  const legs = [...(cash ? [{ ...cashLeg, from: start.cashCny }] : []), ...symbols.map((symbol) => ({ ...shareLeg(symbol), from: count(start, symbol) })), { ...transitLeg, from: start.transitCny }];
  const transit = legs.at(-1);
  let readings = [[]];
  let nearest = null;
  let first = null;
  for (const point of later.filter((item) => !item.live).reverse()) {
    const due = past.filter((item) => item.date <= point.date);
    const late = due.filter((item) => item.date === point.date || item.touchedOn >= point.date).sort((left, right) => (left.date < right.date ? 1 : -1));
    const gaps = legs.map((leg) => { const actual = leg.read(point); return { leg, off: actual === null ? null : due.reduce((total, item) => total - leg.of(item), actual - leg.from) }; });
    // 在途单独都解释不了，是那天的净资产另有问题，不用它作证
    const known = gaps.filter((gap) => gap.off !== null && (gap.leg !== transit || explain([gap], [], late).length));
    const here = { date: point.date, gaps: known };
    if (known.some(({ leg, off }) => Math.abs(off) > leg.slack)) nearest = here;
    let next = readings.flatMap((missing) => explain(known, missing.filter((item) => item.date <= point.date), late));
    if (!next.length) {
      next = explain(known, [], late);
      // 单看这天说得通，是后面那天少了这天已经有的
      first = next.length ? { code: 'posting-dropped', ...nearest } : { code: 'posting-split', ...here };
      if (!next.length) next = [[]];
    }
    readings = smallest(next);
  }
  if (!first) return [];
  // 没有查的那一项留 null，和查过没有差额的 0 分开
  const amount = (pick) => { const gap = first.gaps.find(({ leg }) => pick(leg)); return gap ? money(gap.off) : null; };
  return [{
    code: first.code, date: first.date, amountCny: amount((leg) => leg.read === cashLeg.read), transitCny: amount((leg) => leg === transit),
    shares: first.gaps.filter(({ leg, off }) => leg.symbol && Math.abs(off) > leg.slack).map(({ leg, off }) => ({ symbol: leg.symbol, shares: Number(off.toFixed(6)) }))
  }];
}
/* 还差哪几笔没记，各项差额才同时归零。missing 是已经确定没记的，再从 late 里挑，只要最少的几种挑法 */
function explain(gaps, missing, late) {
  const left = gaps.map(({ leg, off }) => missing.reduce((total, item) => total + leg.of(item), off));
  const settled = (totals) => totals.every((value, index) => Math.abs(value) <= gaps[index].leg.slack);
  if (settled(left)) return [missing];
  const options = late.filter((item) => !missing.includes(item)).slice(0, MAX_LATE);
  if (gaps.some(({ leg }, index) => Math.abs(left[index]) > leg.slack && !options.some((item) => leg.of(item)))) return [];
  const totals = [left];
  const found = [];
  // 按位枚举，子集总排在前面，已有更小的挑法就跳过
  for (let mask = 1; mask < 1 << options.length; mask += 1) {
    const low = 31 - Math.clz32(mask & -mask);
    totals[mask] = totals[mask & (mask - 1)].map((value, index) => value + gaps[index].leg.of(options[low]));
    if (settled(totals[mask]) && !found.some((other) => (other & mask) === other)) found.push(mask);
  }
  return found.map((mask) => [...missing, ...options.filter((item, index) => mask & (1 << index))]);
}
function smallest(list) {
  const kept = [];
  [...list].sort((left, right) => left.length - right.length).forEach((items) => { if (kept.length < MAX_READINGS && !kept.some((other) => other.every((item) => items.includes(item)))) kept.push(items); });
  return kept;
}

/* 起点那天的净资产本身靠不靠得住：组成对不对得上，外币持股有没有当天的汇率 */
function checkStart(start, currencyOf) {
  const missing = [...new Set(start.holdings.map((item) => currencyOf(item.symbol)))].filter((currency) => currency !== 'CNY' && !start.rates[currency]);
  return [
    ...(start.makeup === 'mismatch' ? [{ code: 'net-mismatch', amountCny: start.restCny }] : []),
    ...(start.makeup === 'unknown' && (start.transitCny || start.stockCny === null) ? [{ code: 'net-unproven', transitCny: start.transitCny }] : []),
    ...(missing.length ? [{ code: 'fx-unproven', currencies: missing }] : [])
  ];
}

export function buildRange(id, { points, opened = new Map(), today, flows, moves, currencyOf, receipts, quality, manual, calibrations = [], loans = [] }) {
  const boundary = rangeStart(id, today);
  const within = points.filter((point) => point.date >= boundary);
  const end = points.at(-1);
  const reasons = [];
  const usable = within.filter((point) => !point.live && point.netCny !== null);
  const start = usable.find((point) => point.cashModel === end.cashModel) || null;
  // 起点那天少的买卖已经补上，期初就用补正后的数。补记的入金不同，它算在这段的净入金里
  const startNet = start && opened.has(start.date) && !start.unposted.some((item) => item.flowId) ? opened.get(start.date) : start?.netCny;
  const base = {
    id, boundary, start: start && { date: start.date, netCny: startNet, recordedNetCny: start.recordedNetCny }, end: { date: end.date, netCny: end.netCny },
    exactStart: start?.date === boundary, netChangeCny: null, netInflowCny: null, returnCny: null, confirmed: false,
    cashGapCny: null, flows: [], dividendCny: null, manual: null, reasons
  };
  if (!start) {
    reasons.push({ code: usable.length ? 'no-comparable-start' : 'no-start' });
    if (end.netCny === null) reasons.push({ code: 'price-missing' });
    return base;
  }
  if (usable[0] !== start) reasons.push({ code: 'skipped-without-cash', date: usable[0].date });
  if (start.makeup === 'added') reasons.push({ code: 'transit-added', amountCny: start.transitCny });
  const filled = within.filter((point) => point.late?.synced && point.date >= start.date);
  if (filled.length) reasons.push({ code: 'late-filled', since: filled[0].date, date: filled.at(-1).date, count: Math.max(...filled.map((point) => point.late.count)) });
  if (start.closing?.items && !start.closing.quiet) reasons.push({ code: 'year-closed', date: start.date, amountCny: start.closing.deltaCny, recordedCny: start.closing.beforeCny, items: start.closing.items });
  const during = (item) => item.date > start.date && item.date <= end.date;
  const catchUp = new Set(start.unposted.map((item) => item.flowId).filter(Boolean));
  base.flows = flows.filter((item) => during(item) || catchUp.has(item.id));
  base.netInflowCny = sum(base.flows, (item) => item.signedCny);
  if (end.netCny === null) { reasons.push({ code: 'price-missing' }); return base; }
  base.netChangeCny = money(end.netCny - startNet);
  // 没有启用现金追踪时，入金不会反映在净资产里，相减没有意义
  if (!end.cashModel) { reasons.push({ code: 'no-cash' }); return base; }
  base.returnCny = money(base.netChangeCny - base.netInflowCny);
  base.dividendCny = sum(receipts.filter(during), (item) => item.amountCny);
  const later = points.filter((point) => point.date > start.date);
  const calibrated = calibrations.findLast((item) => item.date >= start.date)?.date || '';
  const cash = checkCash(start, later, moves, calibrated);
  base.cashGapCny = cash.gapCny;
  const shares = checkShares(start, later, moves);
  const doubts = [...cash.doubts, ...checkTogether(start, later, moves, { cash: !cash.doubts.length && !calibrated, symbols: shares.symbols })];
  // 期间改过又改回来也算改过，所以逐次比，不只比两头
  const debts = points.filter((point) => point.date >= start.date && point.liabilityCny !== null);
  const open = loans.slice();
  const shifts = [];
  debts.slice(1).forEach((point, index) => {
    // 借入、归还时现金也一起变了，净资产不受影响，不用提
    const own = open.filter((item) => item.bookedOn >= debts[index].date && item.bookedOn <= point.date);
    if (own.length && Math.abs(point.liabilityCny - debts[index].liabilityCny - sum(own, (item) => item.amount)) <= CENT) { own.forEach((item) => open.splice(open.indexOf(item), 1)); return; }
    if (Math.abs(point.liabilityCny - debts[index].liabilityCny) > CENT) shifts.push({ code: 'liability-changed', date: point.date, fromCny: debts[index].liabilityCny, toCny: point.liabilityCny });
  });
  // 借还款后来更正过的，逐次对不上，合起来正好就是这几笔
  const shifted = sum(shifts, (item) => item.toCny - item.fromCny);
  if (!open.length || Math.abs(shifted - sum(open.filter((item) => item.firstOn >= start.date), (item) => item.amount)) > CENT) doubts.push(...shifts);
  if (start.liabilityCny === null) doubts.push({ code: 'liability-unproven' });
  doubts.push(...shares.doubts, ...checkStart(start, currencyOf));
  if (start.closing?.open) doubts.push({ code: 'year-open', date: start.date, symbols: start.closing.symbols });
  if (start.closing?.undated) doubts.push({ code: 'year-undated', date: start.date, symbols: start.closing.undated });
  quality.forEach((item) => doubts.push(item));
  reasons.push(...doubts);
  base.confirmed = doubts.length === 0;
  if (id === 'year' && manual) {
    base.manual = { returnCny: manual.returnCny, diffCny: manual.returnCny === null ? null : money(manual.returnCny - base.returnCny), inflowCny: manual.inflowCny, startNetCny: manual.startNetCny !== null && Math.abs(manual.startNetCny - startNet) > CENT ? manual.startNetCny : null };
    if (Object.entries(base.manual).every(([key, value]) => key === 'diffCny' || value === null)) base.manual = null;
  }
  return base;
}

/* moves 是每一笔记录的各项影响：amount 现金，symbol 与 shares 持股，transit 打新在途。同一笔放在一起，不拆开。
   touchedOn 是最后一次改动这条记录的日子；bookedOn 是第一次记下的日子，知道时才有；flowId 对应出入金记录。
   calibrations 是在 V3 里校准现金的日子和差额 */
export function buildHistory({ originals, today, live, rounds = [], options = [], bookedOn, currencyOf = () => 'CNY', pricesFor = null, bookFor = null, ...rest }) {
  const all = [...rest.moves, ...(rest.calibrations || [])];
  const found = buildPoints({ originals, today, live, rounds, options, bookedOn, moves: all });
  const told = found.map(({ whole, ...point }) => point);
  const filled = pricesFor ? fillLate(found, all, pricesFor(told)) : told;
  // 年末按成交日补上最后的收盘，补正过的和没补正的两份用同一套价格
  const close = (list) => { const book = bookFor?.(list); return book ? closeYears(list, { ...book, currencyOf }) : list; };
  const points = close(filled);
  const asked = filled === told ? points : close(told);
  // 过后才补记的，核对时仍看当时存下的快照；只是同步晚了的，用补正以后的
  const checked = points.map((point, index) => (point.late && !point.late.synced ? asked[index] : point));
  const opened = new Map(points.filter((point) => point.late).map((point) => [point.date, point.netCny]));
  const ranges = RANGE_IDS.map((id) => buildRange(id, { points: checked, opened, today, currencyOf, ...rest }));
  /* 各段期初实际用的是哪一份，归因从它起算，才和区间的数对得上 */
  const starts = ranges.map(({ start }) => { if (!start) return null; const [own, used] = [checked, points].map((list) => list.find((point) => point.date === start.date)); return own.netCny === start.netCny ? own : used; });
  return { points, ranges, starts };
}
