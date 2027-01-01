/* 总览、资产构成、资产轨迹与财报日程（C2） */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { arrow, block, empty, hero, hint, inset, kv, legend, ranges, row, section, strip, symbolIcon, tabs } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { trend } from '../ui/trend.js';
import { recentWaiting } from '../selectors/dividends.js';
import { observeCard } from './observe.js';
import { openingRow, start, unstarted } from './setup.js';
import { untouched } from '../commands/begin.js';
import { CERTAINTY, RANGES, code, dailyTitle, dailyValue, hasAssets, held, knownPart, names, netCaption, notice, ownNote, ownWord, payoutRow, rough, sortReasons, waitingRow } from './shared.js';

const NEAR_DAYS = 31;
const MAX_DUE = 2;
const usable = (point) => point.netCny !== null;
const withinRange = (view, range) => view.history.points.filter((point) => point.date >= view.history.ranges[range].boundary);
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/* 三个数：变化、净入金、收益。估算的标“约”，也不上涨跌色。有记录对不上时，差额里不全是收益，换个叫法 */
function changeStats(item, f, first, own = '') {
  const { asks, netRough, returnRough } = sortReasons(item);
  const cell = (name, value, yes = false, cls = '') => html`<span class="stat"><span>${name}</span><b class="${cls}">${rough(value, yes)}</b></span>`;
  const none = item.returnCny === null;
  return html`<button type="button" class="stats totline" data-a="sheet:change">${cell(first, f.cash(item.netChangeCny, { plus: true }), netRough && item.netChangeCny !== null)}${cell('净入金', f.cash(item.netInflowCny, { plus: true }))}${cell(asks.length && !none ? `${own}扣除净入金后` : `${own}账面收益`, f.cash(item.returnCny, { plus: true }), returnRough && !none, item.confirmed && !none && !own ? f.tone(item.returnCny) : '')}</button>`;
}
/* 起点不是约定的那一天，写一句从哪天算起。有记录对不上的，名称已经换成“扣除净入金后”，点开看原因，数据详情里也有，这里不再催 */
function rangeNote({ history, today, completeness }, range) {
  const item = history.ranges[range];
  const text = [
    item.start && !item.exactStart ? `从 ${datedLabel(item.start.date, today)}起算。` : '',
    !item.start ? '还没有可以比较的起点。' : item.returnCny === null && !completeness.missingPrice.length ? '暂时算不出收益，点开看原因。' : ''
  ].join('');
  return text ? html`<p class="rangeNote">${text}</p>` : '';
}
function trail(context, name, first) {
  const { view, f, range } = context;
  const points = withinRange(view, range).filter(usable);
  const broken = !f.hidden && new Set(points.map((point) => point.segment)).size > 1;
  return html`${trend(points, f, { name })}${broken && name === 'track' ? html`<p class="rangeNote center">断开处没有连续的记录</p>` : ''}
    ${ranges('range', RANGES, range)}${changeStats(view.history.ranges[range], f, first, ownWord(context))}${rangeNote(view, range)}`;
}

function recent(context) {
  const { view, nameOf } = context;
  const byDate = (left, right) => ((left.payDate || left.exDate) < (right.payDate || right.exDate) ? -1 : 1);
  const due = recentWaiting(view);
  const next = view.dividends.items.filter((item) => ['pending', 'announced'].includes(item.status) && (item.payDate || item.exDate) >= view.today && (item.payDate || item.exDate) <= addDays(view.today, NEAR_DAYS)).sort(byDate)[0];
  const [report] = view.reports.upcoming;
  return html`${openingRow(context)}${due.length > MAX_DUE ? waitingRow(due, context) : due.map((item) => payoutRow(item, context))}
    ${next ? payoutRow(next, context) : ''}
    ${report ? row({ action: `company:${report.symbol}`, lead: mark(report.symbol, nameOf(report.symbol)), title: nameOf(report.symbol), note: `${datedLabel(report.date, view.today)}${report.certainty === 'estimated' ? ' · 日期为估计' : ''}`, value: report.type }) : ''}
    ${row({ action: 'go:track', lead: symbolIcon('line'), title: '资产快照', note: '按日期查看净资产' })}`;
}

/* 还没有账本时，总览就是建账入口 */
export function home(context) {
  if (unstarted(context)) return start(context);
  const { view, f } = context;
  const { totals, dividends } = view;
  const waiting = dividends.dueCny + dividends.pendingCny + dividends.announcedCny;
  const blank = (context.ledger ? untouched(context.ledger.snapshot) : !hasAssets(view)) && view.history.points.length < 2;
  return html`<div class="hero"><button type="button" class="heroLink" data-a="go:allocation"><span class="cap">${netCaption(view, '净资产 · CNY')} ${arrow()}</span>${f.hero(totals.netCny)}</button>
      <div class="subline">${totals.netCny === null ? knownPart(totals.knownNetCny, f) : held(view).length ? html`${dailyTitle(view)} ${dailyValue(view, f)}` : '没有持有股票'}</div></div>
    ${ownNote(context)}${notice(context)}${observeCard(context)}
    ${blank ? empty('还没有记录', '记下第一笔后，这里会显示净资产和走势。', 'line', ['记一笔', 'go:add']) : trail(context, 'home', '净资产变化')}
    <section class="rule">${section('今年股息', { side: '查看全部', action: 'go:dividends' })}
      <button type="button" class="yearDividend" data-a="go:dividends"><span class="dual"><span>累计到账<b>${f.cash(dividends.receivedCny)}</b></span><span>全年预计<b>${f.cash(dividends.projectedCny)}</b></span></span>
        ${strip([dividends.receivedCny, waiting, dividends.forecastCny], f)}
        <span class="ends cap"><span>已收进度　${f.percent(dividends.projectedCny > 0 ? dividends.receivedCny / dividends.projectedCny : null, { digits: 1 })}</span><span>待收及预估　${f.cash(dividends.projectedCny - dividends.receivedCny)}</span></span></button></section>
    <section class="thin">${section('近期动态', { side: '财报日程', action: 'go:reports' })}${inset(recent(context), 'bottom')}</section>`;
}

export function allocation(context) {
  const { view, f, nameOf } = context;
  const { totals, market } = view;
  const parts = [totals.stockCny, totals.cashCny ?? 0, totals.inTransitCny];
  const gross = totals.stockCny === null ? null : parts.reduce((total, value) => total + value, 0);
  // 现金为负时各部分加起来超过总数，占比没有意义
  const share = (value) => f.percent(gross > 0 && parts.every((part) => part >= 0) ? value / gross : null, { digits: 1 });
  const rounds = view.ipoRounds.filter((item) => item.isOpen).length;
  // 哪几只缺价、用了旧价，都在数据详情里
  const stamp = !market.loaded ? '这次没有取到报价。' : view.sources.heldOn ? `更新于 ${datedLabel(view.sources.heldOn, view.today)} ${view.sources.heldTime}。` : '';
  const rate = (label, { value, source }) => kv(`${label}${source === 'ledger' ? ' · 账本上次保存' : ''}`, f.rate(value));
  return html`${hero(netCaption(view, '净资产 · CNY'), f.hero(totals.netCny), gross === null ? knownPart(totals.knownNetCny, f) : html`<span>总资产 ${f.cash(gross)}</span><span>减去负债 ${f.cash(totals.liabilityCny + (totals.optionCny || 0))}</span>`)}
    ${ownNote(context)}${gross > 0 && parts.every((part) => part >= 0) ? inset(html`${strip(parts, f)}${legend([['股票', share(parts[0])], ['现金', totals.cashCny === null ? '未填写' : share(parts[1])], ['在途', share(parts[2])]])}`, 'assetStrip') : ''}
    ${block('资产明细', html`${row({ action: 'go:holdings', lead: symbolIcon('pie'), title: '股票市值', note: `${held(view).length} 只 · 人民币`, value: f.cash(totals.stockCny) })}
      ${row({ action: 'go:records', lead: symbolIcon('cash'), title: '现金余额', note: totals.cashCny === null ? '未填写' : '已追踪 · 查看流水', value: f.cash(totals.cashCny) })}
      ${row({ action: 'go:ipo', lead: symbolIcon('clock'), title: '打新在途', note: rounds ? `${rounds} 轮 · 按剩余成本` : '没有在途', value: f.cash(totals.inTransitCny) })}
      ${row({ action: 'form:open:cash:liability', lead: symbolIcon('wallet'), title: '负债', note: totals.liabilityCny ? '从总资产中减去' : '没有负债', value: f.cash(totals.liabilityCny ? -totals.liabilityCny : 0) })}
      ${view.options.some((item) => item.status !== 'closed') ? row({ action: 'options', lead: symbolIcon('receipt'), title: '期权负债', note: `${view.options.filter((item) => item.status !== 'closed').length} 张合约 · 按最近估值`, value: f.cash(-totals.optionCny) }) : ''}`, { side: '校准现金', action: 'form:open:cash:calibrate' })}
    ${block(market.isToday && market.loaded ? '今日行情' : '最近行情', html`<div class="kv"><span>${view.sources.days.mixed || view.sources.days.vague ? dailyTitle(view) : '股票涨跌'}</span><span class="pair">${dailyValue(view, f)}</span></div>
      ${rate('港元兑人民币', market.rates.HKD)}${rate('美元兑人民币', market.rates.USD)}
      ${stamp ? hint(stamp, 'plain') : ''}`, { side: '数据详情', action: 'go:data' })}`;
}

/* 相邻两条记录之间的空档，中间写明从哪天到哪天没有记录 */
function daily({ view, f, range }) {
  const { today, history, cashFlows } = view;
  const { start } = history.ranges[range];
  const points = withinRange(view, range);
  const inflow = (date) => cashFlows.reduce((total, item) => (item.date > start.date && item.date <= date ? total + item.signedCny : total), 0);
  const REASON = { price: '当天没有报价', net: '当天没有记下净资产', timing: '分不清是打新缴款前还是缴款后' };
  return points.map((point, index) => ({ point, before: points[index - 1] })).reverse().map(({ point, before }) => {
    const hole = before && addDays(before.date, 1) < point.date ? [addDays(before.date, 1), addDays(point.date, -1)] : null;
    return html`${row({
      action: `sheet:point:${point.date}`, title: datedLabel(point.date, today), note: point.missing ? REASON[point.missing] : point.live ? '今天，随行情变化' : point.cashModel ? `组合快照${point.late ? ` · 补上${point.late.synced ? '晚到' : '后来记下'}的 ${point.late.count} 笔${point.late.estimated ? '，估计' : ''}` : point.makeup === 'added' ? ' · 补入打新在途' : ''}${point.closing?.items && !point.closing.quiet ? ' · 按成交日补上收盘' : ''}` : '不含现金',
      value: f.cash(point.netCny, { digits: 2 }), valueNote: start && point.date >= start.date ? html`净入金 ${f.cash(inflow(point.date), { plus: true })}` : ''
    })}${hole ? html`<p class="hole">${hole[0] === hole[1] ? dayLabel(hole[0]) : `${datedLabel(hole[0], today)}至 ${dayLabel(hole[1])}`}没有记录</p>` : ''}`;
  });
}
export function track(context) {
  const { view, f } = context;
  return html`${hero(netCaption(view, '期末净资产'), f.hero(view.totals.netCny), view.totals.netCny === null ? knownPart(view.totals.knownNetCny, f) : '')}${ownNote(context)}${trail(context, 'track', '资产变化')}
    ${block('每日快照', daily(context), { side: '流水', action: 'go:records' })}`;
}

const MAX_NAMES = 5;
export function reports({ view, ui, nameOf }) {
  const { loaded, stale, updatedOn, past, undated } = view.reports;
  // 已知的日期在前，推算的接在后面
  const upcoming = [...view.reports.upcoming, ...view.reports.expected];
  if (!held(view).length) return empty('还没有持仓', '买入后，会在这里看到公司的财报日期。', 'div');
  if (!loaded) return empty('财报日程没有取到', '不影响账本，联网后会自动再取。', 'div', ['重新获取', 'reload']);
  const done = ui.tab === 1;
  const [next] = upcoming;
  const same = next ? upcoming.filter((item) => item.date === next.date).length - 1 : 0;
  const line = (item) => row({
    action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${code(item.symbol)} · ${item.type}`,
    value: datedLabel(item.date, view.today), valueNote: done ? (item.certainty === 'confirmed' ? '已披露' : '未见披露确认') : CERTAINTY[item.certainty]
  });
  const list = done ? past : upcoming;
  return html`<div class="hero textHero"><div class="cap">下一场业绩披露</div><h2>${next ? (next.date === view.today ? '今天' : `${next.certainty === 'inferred' ? '约 ' : ''}${datedLabel(next.date, view.today)}`) : '暂无日期'}</h2><p>${next ? `${nameOf(next.symbol)}${same ? `等 ${same + 1} 家` : ''}　·　${next.type}` : '持有的公司还没有公布下一次披露日期。'}</p></div>
    ${stale && updatedOn ? html`<button type="button" class="notice" data-a="go:data"><span>日程更新于 ${datedLabel(updatedOn, view.today)}</span>${arrow()}</button>` : ''}
    ${tabs('tab', ['即将披露', '已披露'], done ? 1 : 0, 'fluid')}
    ${list.length ? inset(list.map(line)) : empty(done ? '还没有披露记录' : '没有已知的披露日期', '', 'div')}
    ${!done && undated.length && list.length ? inset(hint(undated.length > MAX_NAMES ? `另有 ${undated.length} 家暂无日期。` : `暂无日期：${names(undated, nameOf).trim()}。`, 'plain')) : ''}`;
}
