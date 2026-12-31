/* 收益（G1）：逐年、逐月、记录以来的收益金额与收益率。只读，不存结果，每次打开重新算。

   收益 ＝ 股票市值变化 ＋ 打新在途变化 － 期权负债变化 ＋ 买卖、股息、打新、期权的收付。
   出入金、借还款、现金校准和负债修订都不在这个式子里，所以不会被当成赚的或亏的，也不用逐一去扣。
   只有净资产、没有分项的日子（手填的年末数、较早的快照），用净资产变化减去净入金和已知的校准、负债修订。

   收益率是时间加权：两次估值之间算一段，各段（1 ＋ 收益率）相乘。每段的本金是期初净资产，加上期间出入金按占用时间折算的部分。
   当天的出入金按日末计，多大一笔都不改变已经赚到的收益率；当天就拿新存的钱买了股票的，从买入那一刻起算进本金。
   没有逐日估值的那几个月，就是一整段。
   手填的年度数字优先，逐项替换，填了 0 也算填了；没填的才用上面的办法算，再没有的用归档。 */
import { roundMoney } from '../utils.js';
import { MAX_GAP_DAYS, daysBetween } from './history.js';

const CENT = 0.005;
const SHARE = 0.000001;
const INVEST = new Set(['trade', 'dividend', 'ipo', 'option']);
/* 赚付了多少。只有登记时余额里已经有的权利金和现金变化不同 */
const paidOf = (item) => item.paid ?? item.amount;
const owedIn = (point) => point.optionCny || 0;
const has = (value) => value !== null && value !== undefined;
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const yearOf = (date) => Number(date.slice(0, 4));
const endOf = (year) => `${year}-12-31`;
const daysIn = (year) => daysBetween(endOf(year - 1), endOf(year));
export const monthEnd = (month) => { const [year, number] = month.split('-').map(Number); return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10); };

/* 从一天的日终到另一天的日终是几年。整年算 1，不满的按当年覆盖的天数折算，闰年自然是 366 天 */
export function yearsBetween(from, to) {
  let total = 0;
  for (let year = yearOf(from); year <= yearOf(to); year += 1) {
    const start = from > endOf(year - 1) ? from : endOf(year - 1);
    const end = to < endOf(year) ? to : endOf(year);
    if (end > start) total += daysBetween(start, end) / daysIn(year);
  }
  return total;
}
/* 年化。不满一年的不年化，免得把几个月的涨跌说成一整年的 */
export const annualize = (growth, years) => (years < 1 - 1e-9 || growth < 0 ? null : growth ** (1 / years) - 1);
export const growthOf = (links) => (links.length && links.every((item) => item.rate !== null) ? links.reduce((total, item) => total * (1 + item.rate), 1) : null);

/* ── 两次估值之间 ── */
/* 分项都在、加起来对得上的，才能用分项算 */
const composed = (point) => point.live || ['whole', 'added'].includes(point.makeup) && has(point.stockCny);
const countOf = (point, symbol) => sum(point.holdings.filter((item) => item.symbol === symbol), (item) => item.shares);

function createLinks({ moves, fixes, priceAt, today }) {
  const sorted = [...moves].sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
  /* 到 to 已经记进估值、到 from 还没有的那几笔 */
  const between = (from, to) => [
    ...(from.unposted || []).filter((item) => item.date <= from.date && !(to.unposted || []).includes(item)).map((item) => ({ item, weight: 1 })),
    ...sorted.filter((item) => item.date > from.date && item.date <= to.date && !(to.unposted || []).includes(item)).map((item) => ({ item, weight: Math.max(0, daysBetween(item.date, to.date)) / Math.max(1, daysBetween(from.date, to.date)) }))
  ];
  /* 那次估值里这只股票用的是什么价。现在的估值用现价；以前的快照用那天的价格。
     那天一只都没有价格的，把更早的价格（当天买的用成交价）按快照里的股票总市值一起折算，加起来正好是当时记下的数。
     只缺这一只的不猜，返回 null。更早的价格不能直接当成那天的 */
  function priceOf(symbol, point, buys = []) {
    const at = (one) => priceAt(one, point.live ? today : point.date);
    const found = at(symbol);
    if (found?.same) return found.value;
    if (point.live || !point.sharesKnown || !composed(point) || point.holdings.some((item) => at(item.symbol)?.same)) return null;
    const rough = (one) => { const own = buys.filter((item) => item.symbol === one); return own.length ? -sum(own, (item) => item.amount) / sum(own, (item) => item.shares) : at(one)?.value ?? NaN; };
    const scale = point.stockCny / sum(point.holdings, (item) => rough(item.symbol) * item.shares);
    return scale > 1 / 3 && scale < 3 ? rough(symbol) * scale : null;
  }
  const worthOf = (symbol, point) => priceOf(symbol, point) ?? priceAt(symbol, point.live ? today : point.date)?.value ?? null;
  /* 股数变了却没有成交对应。改过期初股数的，多出来的市值不是赚的；
     价格同时反着变、市值大致没动的，是送股、拆股或合股，本来就没有凭空多出什么 */
  function shareGaps(from, to, moved) {
    if (!from.sharesKnown || !to.sharesKnown || from.stated || to.stated) return [];
    const symbols = new Set([...from.holdings, ...to.holdings, ...moved.map(({ item }) => item)].map((item) => item.symbol).filter(Boolean));
    return [...symbols].map((symbol) => ({ symbol, shares: countOf(to, symbol) - countOf(from, symbol) - sum(moved.filter(({ item }) => item.symbol === symbol), ({ item }) => item.shares) })).filter((item) => Math.abs(item.shares) > SHARE);
  }
  function unearned(from, to, { symbol, shares }) {
    const price = worthOf(symbol, to);
    if (price === null) return 0;
    const [had, old] = [countOf(from, symbol), worthOf(symbol, from)];
    if (had > SHARE && old > 0) {
      const [grown, moved] = [Math.log((had + shares) / had), Math.log(price / old)];
      if (Math.abs(grown + moved) < Math.abs(moved)) return 0;
    }
    return shares * price;
  }
  /* 最后一天新存进来、当天就买了股票的钱有多少，和买入以前已经赚了多少。
     买入以前的那部分按原来的本金算，以后的连新钱一起算 */
  function usedOn(from, to, moved, cashless, gain) {
    const today = moved.filter(({ item, weight }) => item.date === to.date && !weight).map(({ item }) => item);
    const buys = today.filter((item) => item.kind === 'trade' && item.amount < 0);
    const spent = -sum(buys, (item) => item.amount);
    const came = cashless ? -sum(today.filter((item) => INVEST.has(item.kind)), paidOf) : sum(today.filter((item) => item.kind === 'flow'), (item) => item.amount);
    // 原有的现金先用
    const own = cashless ? 0 : (from.cashCny || 0) + sum(moved.filter(({ item }) => !(item.kind === 'flow' && today.includes(item))), ({ item }) => item.amount);
    const used = Math.max(0, Math.min(came, spent, cashless ? came : -own));
    if (used < CENT) return { used: 0, before: 0 };
    const after = buys.map((item) => {
      const close = priceOf(item.symbol, to, buys);
      return close === null ? null : item.shares * close + item.amount;
    });
    const older = [...new Set(buys.map((item) => item.symbol))].map((symbol) => {
      const own_ = buys.filter((item) => item.symbol === symbol);
      return countOf(from, symbol) * ((priceOf(symbol, to, buys) ?? 0) + sum(own_, (item) => item.amount) / sum(own_, (item) => item.shares));
    });
    const before = after.includes(null) ? 0 : gain - sum(after, (value) => value) - sum(older, (value) => value);
    return { used, before: Math.abs(before) < 0.02 ? 0 : before };
  }
  function rateOf(gain, base, came, { used, before }) {
    // 原来没有本金的，从存进来的钱算起
    if (base <= CENT) return base + came > CENT ? gain / (base + came) : null;
    const early = base + before > CENT ? before : 0;
    return (1 + early / base) * (1 + (gain - early) / (base + early + used)) - 1;
  }
  function make(from, to) {
    const moved = between(from, to);
    const flows = moved.filter(({ item }) => item.kind === 'flow');
    const invested = sum(moved.filter(({ item }) => INVEST.has(item.kind)), ({ item }) => paidOf(item));
    const inflow = sum(flows, ({ item }) => item.amount);
    const cashless = !to.cashModel && !to.stated;
    const parts = !from.stated && !to.stated && composed(from) && composed(to);
    // 从只有股票变成连现金一起记，两头不是同一回事，本金按股票算
    const wider = parts && !from.cashModel && to.cashModel;
    const [first, last] = [from, to].map((point) => (parts && !point.cashModel ? point.stockCny + point.transitCny - owedIn(point) : point.netCny));
    const gain = parts ? to.stockCny - from.stockCny + to.transitCny - from.transitCny - owedIn(to) + owedIn(from) + invested - sum(shareGaps(from, to, moved), (item) => unearned(from, to, item))
      // 没有记现金的账本，净资产就是股票。买入的钱从外面来，股息、卖出的钱到外面去
      : cashless ? last - first + invested : last - first - inflow - fixes(from.date, to.date);
    // 现金没有记的那一段，进出的钱是买卖和股息；其余时候是出入金
    const sources = cashless || wider ? moved.filter(({ item }) => INVEST.has(item.kind)).map(({ item, weight }) => ({ amount: -paidOf(item), weight })) : flows.map(({ item, weight }) => ({ amount: item.amount, weight }));
    const base = first + sum(sources, (item) => item.amount * item.weight);
    const rate = Math.abs(gain) < CENT ? 0 : rateOf(gain, base, sum(sources, (item) => item.amount), usedOn(from, to, moved, cashless || wider, gain));
    return { from: from.date, to: to.date, startNet: first, endNet: last, gain, inflow: cashless ? 0 : inflow, rate, days: daysBetween(from.date, to.date), whole: !cashless && !wider, byNet: !parts };
  }
  /* 从 start 到 end 逐次连起来。刚记账那天就看的，也算一段，收益是零。后面又对得上的那几天，是当天的成交还没记，跳过去 */
  function chain(start, middle, end) {
    const list = [];
    let from = start;
    const steps = [...middle, end].filter((point) => point && (point.date > start.date || point.live && point.date === start.date && !start.stated));
    steps.forEach((to, index) => {
      if (to !== end) {
        const settles = (point) => !shareGaps(from, point, between(from, point)).length;
        if (!settles(to) && steps.slice(index + 1).some((later) => daysBetween(to.date, later.date) <= MAX_GAP_DAYS && settles(later))) return;
      }
      list.push(make(from, to));
      from = to;
    });
    return list;
  }
  return { chain, make };
}

/* 校准和负债修订让净资产凭空变了多少。只有一头是净资产总数时才用得上。
   校准以后才补记、日期在校准之前的那几笔，已经含在校准差额里，不能再扣一次 */
function createFixes({ calibrations, debts, moves }) {
  return (from, to) => {
    const within = (item) => item.on > from && item.on <= to;
    const own = calibrations.filter(within);
    const late = moves.filter((item) => item.kind !== 'loan' && item.date > from && item.date <= to && own.some((one) => item.madeAt > one.at && (!one.until || item.madeAt < one.until) && (one.closed ? item.date <= one.upTo : item.date < one.upTo)));
    return sum(own, (item) => item.delta) - sum(late, paidOf) + sum(debts.filter(within), (item) => item.jump);
  };
}

/* ── 逐年 ── */
export function buildReturns({ points: all, moves, receipts, flows, manual = [], archives = [], today, valuedOn = today, fetchedOn = valuedOn, stale = false, calibrations = [], debts = [], priceAt = () => null }) {
  const thisYear = yearOf(today);
  const byYear = (list) => new Map(list.map((item) => [item.year, item]));
  const [typed, kept] = [byYear(manual), byYear(archives)];
  const usable = all.filter((point) => point.netCny !== null);
  const { chain, make } = createLinks({ moves, priceAt, today, fixes: createFixes({ calibrations, debts, moves }) });

  /* 今天缺报价，或者最近的快照用的价格比手上的行情新，就用那份快照作期末 */
  const live = usable.find((point) => point.live) || null;
  const saved = usable.filter((point) => !point.live);
  const newer = (point) => {
    if (!point || point.date <= fetchedOn) return false;
    if (stale) return true;
    const worth = point.sharesKnown && composed(point) ? point.holdings.map((item) => (priceAt(item.symbol, today)?.value ?? NaN) * item.shares) : [];
    return Math.abs(sum(worth, (value) => value) - point.stockCny) > Math.max(1, point.stockCny * 1e-4) && worth.length > 0;
  };
  const current = live && !newer(saved.at(-1)) ? live : saved.at(-1) || null;
  /* 数字算到哪天就写哪天：报价那天以后又有收支、校准或改负债的，算到最后一笔。没有动静的周末仍是周五，重新取一次行情也不变 */
  const touched = !current?.live ? [] : [...moves.filter((item) => !(live.unposted || []).includes(item)).map((item) => item.date), ...[...calibrations, ...debts].map((item) => item.on)].filter((date) => date <= today);
  const asOf = !current ? today : current.live ? [[valuedOn || today, today].sort()[0], endOf(thisYear - 1), saved[0]?.date || '', ...touched].sort().at(-1) : current.date;
  // 元旦前后行情还是去年的，今年就从第一天起算
  const last = current?.live ? { ...current, date: [asOf, `${thisYear}-01-01`].sort()[1] } : current;
  // 记了现金以后，以前不含现金的净资产不能接着用
  const whole = saved.filter((point) => point.cashModel);

  // 快照里没写现金是多少，后面又有买卖，就说不清净资产少掉的是亏了还是变成了现金，不拿它当起点
  const opens = (point) => !(point.cashModel && point.cashCny === null && moves.some((item) => ['trade', 'ipo'].includes(item.kind) && item.date > point.date && item.date <= (saved.find((later) => later.date > point.date)?.date || today)));

  const years = [...new Set([thisYear, ...typed.keys(), ...kept.keys(), ...saved.map((item) => yearOf(item.date)), ...receipts.map((item) => yearOf(item.date)), ...flows.map((item) => yearOf(item.date))])].filter((year) => year > 1900 && year <= thisYear).sort((left, right) => left - right);
  const rows = new Map();
  const ends = new Map();
  const near = (year) => { const point = saved.findLast((item) => yearOf(item.date) === year); return point && daysBetween(point.date, endOf(year)) <= MAX_GAP_DAYS ? point : null; };
  // 手填的年末数旁边那份快照，中间没有别的收支，才能当成同一刻的两种记法
  const beside = (year) => { const point = near(year); return point && point.cashModel && composed(point) && !moves.some((item) => item.date > point.date && item.date <= endOf(year)) ? point : null; };
  const statedAt = (year, netCny, source, point = beside(year)) => ({ date: endOf(year), netCny, source, stated: true, cashModel: true, holdings: [], unposted: [], point });
  /* 手填的是全年，最后一份快照却停在年底前几天：那几天已经算在手填里，下一年不能再算一次。
     重复的部分不会比手填多出来的更多，也不会比跨过年底那一段实际涨跌的更多，取小的 */
  function closeOf(year, end, extra, told) {
    const rest = roundMoney(sum(flows.filter((item) => item.date > end.date && item.date <= endOf(year)), (item) => item.signedCny));
    // 离年底还远的，按年初、净入金和全年收益推得出年末数；和快照差得太远，多半有出入金没记，不采用
    if (daysBetween(end.date, endOf(year)) > MAX_GAP_DAYS && told !== null && told > (end.netCny + rest) / 2 && told < (end.netCny + rest) * 2) return statedAt(year, told, 'derived');
    const next = whole.find((point) => yearOf(point.date) > year) || (last?.live && last.cashModel ? last : null);
    const moved = next && end.cashModel ? make(end, next).gain : 0;
    const twice = extra * moved > 0 ? roundMoney(Math.sign(extra) * Math.min(Math.abs(extra), Math.abs(moved))) : 0;
    return { ...statedAt(year, roundMoney(end.netCny + rest + twice), rest || twice ? 'derived' : 'snapshot', composed(end) ? end : null), rest };
  }

  for (let year = years[0]; year <= thisYear; year += 1) {
    const own = typed.get(year) || {};
    const old = kept.get(year) || {};
    const isNow = year === thisYear;
    const start = ends.get(year - 1) || null;
    const inYear = (point) => yearOf(point.date) === year;
    const [typedGain, typedRate] = [own.capitalReturnCny ?? null, own.capitalReturnRate ?? null];

    /* 期末：手填 > 接近年底的快照 > 归档。今年是现在 */
    let end = has(own.yearEndNetCny) ? { ...statedAt(year, own.yearEndNetCny, 'manual'), ...(isNow ? { date: [asOf, `${year}-01-01`].sort()[1], point: last && inYear(last) && last.cashModel && composed(last) ? last : null } : {}) }
      : isNow ? last && inYear(last) ? { ...last, source: last.live ? 'current' : 'snapshot' } : null
        : near(year) ? { ...near(year), source: 'snapshot' } : null;

    /* 由估值推算的各段。手填了年度收益也照样算出来，供逐月查看和并列比较 */
    const loose = !end && !isNow ? saved.findLast(inYear) : null; // 年底前很久就停了，只算到那一天
    const until = end || loose;
    const opened = start || (() => { const point = whole.find((item) => inYear(item) && opens(item)) || saved.find((item) => inYear(item) && opens(item)); return point ? { ...point, source: 'snapshot' } : null; })();
    const auto = until && opened ? walk(opened, until, year) : [];
    // 上一年没有年末数，但开年十天内就有估值，当作从年初开始
    const fromStart = Boolean(start) || (opened && daysBetween(endOf(year - 1), opened.date) <= MAX_GAP_DAYS);
    // 上一年说到哪天，这一年就从哪天起，两年不重叠
    const begin = [opened?.date || endOf(year - 1), rows.get(year - 1)?.to || ''].sort()[1];

    /* 手填和归档说的是一整年，估值推算的只到有记录的那天，净入金也只数这段时间里的 */
    const spoken = typedGain !== null || typedRate !== null || !auto.length;
    const [since, till] = spoken ? [endOf(year - 1), isNow ? asOf : endOf(year)] : [fromStart && !start ? endOf(year - 1) : begin, isNow ? asOf : until.date];
    const within = flows.filter((item) => item.date > since && item.date <= till);
    const recorded = sum(within, (item) => item.signedCny);
    const netInflowCny = roundMoney(has(own.netInflowCny) ? own.netInflowCny : within.length || flows.some((item) => yearOf(item.date) === year) ? recorded : old.netInflowCny ?? 0);

    /* 金额与收益率逐项取：手填 > 用手填的另一项推算 > 估值推算 > 归档 */
    const gross = start && start.netCny > 0 ? start.netCny : null;
    const pairBase = typedRate && has(typedGain) ? Math.abs(typedGain / typedRate) : own.dividendYieldRate && has(own.dividendCny) ? Math.abs(own.dividendCny / own.dividendYieldRate) : null;
    // 归档的年末数取自当年最后一份快照，快照停在年中的，它也只是年中的数
    const archivedEnd = loose ? null : old.yearEndNetCny ?? null;
    const endNet = end?.netCny ?? (spoken ? archivedEnd : until?.netCny) ?? null;
    const guessed = endNet === null ? null : typedRate !== null && typedRate > -1 ? (endNet - netInflowCny) / (1 + typedRate) : typedGain !== null ? endNet - netInflowCny - typedGain : null;
    const base = [gross, pairBase, guessed].find((value) => value !== null && value > 0) ?? null;
    const autoRate = growthOf(auto) === null ? null : growthOf(auto) - 1;
    // 手填的净入金和逐笔记的不一样时，没有分项、只能拿净资产相减的那几段要按手填的扣
    const undated = has(own.netInflowCny) && auto.some((item) => item.byNet) ? roundMoney(own.netInflowCny - recorded) : 0;
    const autoGain = auto.length ? roundMoney(sum(auto, (item) => item.gain) - undated) : null;
    let [gainCny, gainSource, rate, rateSource] = [null, 'missing', null, 'missing'];
    if (typedGain !== null) [gainCny, gainSource] = [roundMoney(typedGain), 'manual'];
    else if (typedRate !== null && base !== null) [gainCny, gainSource] = [roundMoney(typedRate * base), 'rate'];
    // 手填的收益率是全年的，不能配只算到年中的金额
    else if (autoGain !== null && !(typedRate !== null && loose)) [gainCny, gainSource] = [autoGain, 'values'];
    else if (has(old.capitalReturnCny)) [gainCny, gainSource] = [roundMoney(old.capitalReturnCny), 'archive'];
    if (typedRate !== null) [rate, rateSource] = [typedRate, 'manual'];
    else if (typedGain !== null || undated) {
      // 手填的净入金没有日期，不折算占用时间；逐笔记着的照常折算
      const used = base === null ? null : base + sum(within, (item) => item.signedCny * daysBetween(item.date, till) / Math.max(1, daysBetween(since, till)));
      if (gainCny !== null && used > CENT) [rate, rateSource] = [gainCny / used, 'gain'];
      else if (typedGain === null && autoRate !== null) [rate, rateSource] = [autoRate, 'values'];
    } else if (autoRate !== null) [rate, rateSource] = [autoRate, 'values'];
    else if (has(old.capitalReturnRate)) [rate, rateSource] = [old.capitalReturnRate, 'archive'];
    if (rate !== null && !(rate >= -1)) rate = null;

    const from = spoken ? endOf(year - 1) : since;
    const to = isNow ? asOf : spoken ? endOf(year) : until.date;
    const links = rate === null ? [] : rateSource === 'values' ? auto.map((item, index) => (index ? item : { ...item, from })) : [{ from, to, rate, gain: gainCny, days: daysBetween(from, to), stated: rateSource }];

    const paid = receipts.filter((item) => yearOf(item.date) === year);
    const [dividendCny, dividendSource] = has(own.dividendCny) ? [roundMoney(own.dividendCny), 'manual']
      : has(own.dividendYieldRate) && base !== null ? [roundMoney(own.dividendYieldRate * base), 'rate']
        : paid.length ? [roundMoney(sum(paid, (item) => item.amountCny)), 'records'] : old.dividendCny ? [roundMoney(old.dividendCny), 'archive'] : [null, 'missing'];

    /* 说的是全年，就要有全年的年末数，下一年从那里接着算：快照正好在年底的用快照，其余的推算。
       年中的快照只代表那一天，不能当成年末 */
    const opening = start?.netCny ?? pairBase;
    const told = gainCny !== null && opening !== null && opening !== undefined ? roundMoney(opening + netInflowCny + gainCny) : null;
    if (!isNow && spoken && gainSource !== 'missing') {
      if (until && !until.stated && until.date < endOf(year) && until.cashModel) {
        const covered = autoGain ?? (opening === null || opening === undefined ? null : until.netCny - opening - sum(flows.filter((item) => inYear(item) && item.date <= until.date), (item) => item.signedCny));
        end = closeOf(year, until, covered === null ? 0 : roundMoney(gainCny - covered), told);
      } else if (!end && told !== null) end = statedAt(year, told, 'derived');
    }
    if (!end && archivedEnd !== null) end = statedAt(year, archivedEnd, 'archive');
    const closing = end || (spoken ? null : loose);
    if (closing) ends.set(year, { source: 'snapshot', ...closing });
    // 期初只有股票、期末连现金都有的，两个数不能摆在一起
    const alike = !opened || opened.stated || opened.cashModel || !closing?.cashModel;
    const startNetCny = opened && !alike ? null : start ? start.netCny : opened && rateSource === 'values' ? opened.netCny : base === null ? null : roundMoney(base);
    const endNetCny = closing?.netCny ?? null;
    rows.set(year, {
      year, current: isNow, live: Boolean(until?.live), from, to, gainCny, rate, dividendCny, netInflowCny, startNetCny, endNetCny,
      // 净资产变化里既不是出入金、也不是赚的那部分：校准、负债修订，或者手填的几个数本来就差一点
      otherCny: [startNetCny, endNetCny, gainCny].includes(null) || !(closing.stated || closing.cashModel) ? null : roundMoney(endNetCny - startNetCny - netInflowCny - gainCny),
      sources: { gain: gainSource, rate: rateSource, dividend: dividendSource, inflow: has(own.netInflowCny) ? 'manual' : within.length ? 'records' : has(old.netInflowCny) ? 'archive' : 'none', start: start?.source || (startNetCny === null ? 'missing' : opened && rateSource === 'values' ? opened.source : 'derived'), end: closing ? closing.source || 'snapshot' : 'missing' },
      partial: { from: Math.abs(daysBetween(endOf(year - 1), from)) > MAX_GAP_DAYS, to: !isNow && daysBetween(to, endOf(year)) > MAX_GAP_DAYS },
      estimate: auto.length ? { gainCny: autoGain, from: opened.date, to: isNow ? asOf : until.date } : null,
      rough: auto.filter((item) => item.days > MAX_GAP_DAYS).map((item) => [item.from, item.to]), links,
      // 没有日期的净入金分不到各月，只有全年
      periods: undated ? [] : periodsOf(year, auto, { receipts, asOf, current: isNow })
    });
  }

  function walk(start, end, year) {
    const between = (point) => point.date > start.date && point.date < end.date && yearOf(point.date) === year;
    const scoped = end.stated || end.cashModel;
    let first = start;
    let middle = saved.filter(between);
    if (start.stated) {
      // 手填的年末数旁边正好有一份分项齐全的快照：从快照接着算，两个净资产的差额放进第一段
      if (start.point && start.point.cashModel && composed(start.point)) first = start.point;
      else middle = middle.filter((point) => point.cashModel === Boolean(scoped));
    } else if (start.cashModel) middle = middle.filter((point) => point.cashModel);
    else if (scoped) { const at = middle.findIndex((point) => point.cashModel); if (at >= 0) middle = middle.filter((point, index) => index < at || point.cashModel); }
    let final = end;
    if (end.stated && end.point && composed(end.point) && end.point.cashModel) final = end.point;
    const list = chain(first, middle.filter((point) => point.date > first.date && point.date < final.date), final);
    if (!list.length) return list;
    const patch = (item, extra, edge) => {
      if (!extra) return;
      const gain = item.gain + extra;
      const base = item.rate ? item.gain / item.rate : item.startNet;
      Object.assign(item, { gain, ...edge }, { rate: Math.abs(gain) < CENT ? 0 : base + (has(edge.startNet) ? -extra : 0) > 0 ? gain / (base + (has(edge.startNet) ? -extra : 0)) : null });
    };
    if (first !== start) {
      // 快照之后、年底之前存取的，已经在年末数里，不再算进这一年
      const rest = start.rest || 0;
      list[0].inflow -= rest;
      patch(list[0], roundMoney(first.netCny + rest - start.netCny), { startNet: start.netCny });
    }
    if (final !== end) patch(list.at(-1), end.netCny - final.netCny, { endNet: end.netCny });
    return list;
  }

  const listed = [...rows.values()].filter((item) => item.gainCny !== null || item.rate !== null || item.dividendCny !== null).sort((left, right) => right.year - left.year);
  /* 从某一天到现在赚了多少，供总览的区间用，和这里是同一个算法 */
  const since = (date) => { const start = whole.find((point) => point.date === date); return start && live?.cashModel ? roundMoney(sum(chain(start, whole.filter((point) => point.date > date), live), (item) => item.gain)) : null; };
  return { today, asOf, years: listed, life: lifeOf(listed, rows), since };
}

/* ── 逐月 ── 月末十天内有估值的，算到那一天；没有的并进下一个有的月份，加起来仍是全年 */
function periodsOf(year, links, { receipts, asOf, current }) {
  if (!links.length) return [];
  const list = [];
  let open = [];
  links.forEach((link, index) => {
    open.push(link);
    const month = link.to.slice(0, 7);
    const next = links[index + 1];
    const done = !next || (next.to.slice(0, 7) !== month && daysBetween(link.to, monthEnd(month)) <= MAX_GAP_DAYS);
    if (!done) return;
    const [head, tail] = [open[0], open.at(-1)];
    const growth = growthOf(open);
    // 起点是上个月末，或者这个月中间第一次有记录
    const first = head.from >= monthEnd(head.from.slice(0, 7)) || (list.length && daysBetween(head.from, monthEnd(head.from.slice(0, 7))) <= MAX_GAP_DAYS) ? nextMonth(head.from) : head.from.slice(0, 7);
    const begin = first < `${year}-01` ? `${year}-01` : first > month ? month : first;
    list.push({
      from: head.from, to: !next && current ? asOf : tail.to, first: Number(begin.slice(5)), last: Number(month.slice(5)), startNetCny: roundMoney(head.startNet), endNetCny: roundMoney(tail.endNet), gainCny: roundMoney(sum(open, (item) => item.gain)),
      netInflowCny: roundMoney(sum(open, (item) => item.inflow)), whole: open.every((item) => item.whole), rate: growth === null ? null : growth - 1,
      dividendCny: roundMoney(sum(receipts.filter((item) => item.date > head.from && item.date <= tail.to), (item) => item.amountCny))
    });
    open = [];
  });
  // 过去的一年只有年初年末两个数，不叫逐月
  return list.length === 1 && !current && list[0].first !== list[0].last ? [] : list;
}
const nextMonth = (date) => { const [year, month] = date.split('-').map(Number); return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`; };

/* ── 记录以来 ── 从最近一年往回接，接不上就停，不跳过也不按零填 */
function lifeOf(listed, rows) {
  const chainYears = [];
  let year = listed.find((item) => item.links.length)?.year;
  while (rows.get(year)?.links.length) {
    const row = rows.get(year);
    chainYears.unshift(row);
    const before = rows.get(year - 1);
    // 上一年收在哪天，这一年就要从哪天起。年底前后几天没开市的不算断
    if (!before?.links.length || before.to > row.from || daysBetween(before.to, row.from) > MAX_GAP_DAYS) break;
    year -= 1;
  }
  if (!chainYears.length) return null;
  const links = chainYears.flatMap((item) => item.links);
  const growth = growthOf(links);
  const [from, to] = [chainYears[0].from, chainYears.at(-1).to];
  const span = yearsBetween(from, to);
  // 早期只填了收益率的年份没有金额，就从有金额的那年累计
  const priced = chainYears.slice(chainYears.findLastIndex((item) => item.gainCny === null) + 1);
  return {
    from, to, years: span, growth, rate: growth - 1, annual: annualize(growth, span), links, count: chainYears.length,
    gainCny: priced.length ? roundMoney(sum(priced, (item) => item.gainCny)) : null, gainFrom: priced[0]?.year ?? null,
    dividendCny: chainYears.some((item) => item.dividendCny !== null) ? roundMoney(sum(chainYears, (item) => item.dividendCny || 0)) : null,
    firstYear: chainYears[0].year, lastYear: chainYears.at(-1).year, earlier: listed.some((item) => item.year < chainYears[0].year && item.links.length)
  };
}
