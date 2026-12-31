/* 股息：年度图表与月历两个视图，以及逐笔台账（C3） */
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { mark } from '../ui/marks.js';
import { badge, block, empty, hero, iconButton, inset, maskedChart, row, stat, stats, tabs } from '../ui/components.js';
import { byDate, dateOf, dividendYear, partOf, sumOf, waitingOf } from '../selectors/dividends.js';
import { code, held, payoutRow, waitingRow } from './shared.js';

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
export const BUCKET_NAMES = ['全部', '核心仓', '打工仓'];
const PART_NAMES = ['已到账', '已公告未收', '预估'];
const DOTS = { received: 'part0', due: 'late', forecast: 'part2' };
const monthOf = (item) => Number(dateOf(item).slice(5, 7));
const dayOf = (item) => Number(dateOf(item).slice(8));
const pickedMonth = (ui, view) => ui.month ?? Number(view.today.slice(5, 7));

/* 每月一根柱子，从下往上是已到账、已公告未收、预估 */
function bars(year, items, month, f) {
  const rows = MONTHS.map((number) => [0, 1, 2].map((part) => sumOf(items.filter((item) => monthOf(item) === number && partOf(item.status) === part))));
  const totals = rows.map((parts) => parts.reduce((sum, value) => sum + value, 0));
  const most = Math.max(...totals, 1);
  const short = (value) => (value >= 10000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value)));
  return html`<div class="monthPlot">${rows.map((parts, index) => html`<button type="button" class="barCol" data-a="month:${year}:${index + 1}" aria-pressed="${index + 1 === month ? 'true' : 'false'}" aria-label="${index + 1} 月，${f.cash(totals[index])}"><small>${totals[index] > 0 ? short(totals[index]) : ''}</small><span class="pile">${parts.map((value, part) => (value > 0 ? html`<i class="part${part}" style="height:${(114 * value / most).toFixed(1)}px"></i>` : ''))}</span><span class="axis">${index + 1}</span></button>`)}</div>`;
}
/* 有派息的日子才能点，圆点是当天各笔的状态 */
function calendar(year, month, items, picked) {
  const blank = new Date(year, month - 1, 1).getDay();
  const days = Array.from({ length: new Date(year, month, 0).getDate() }, (_, index) => index + 1);
  return html`<div class="calendar">${[...'日一二三四五六'].map((name) => html`<span class="week">${name}</span>`)}${Array.from({ length: blank }, () => html`<span></span>`)}${days.map((day) => {
    const list = items.filter((item) => dayOf(item) === day);
    const dots = [...new Set(list.map((item) => DOTS[item.status] || 'part1'))];
    return list.length ? html`<button type="button" data-a="ui:day:${day === picked ? 0 : day}" aria-pressed="${day === picked ? 'true' : 'false'}" aria-label="${month} 月 ${day} 日，${list.length} 笔派息">${day}<span class="marks">${dots.map((name) => html`<i class="dot ${name}"></i>`)}</span></button>` : html`<span>${day}</span>`;
  })}</div>`;
}

export function dividends(context) {
  const { view, f, ui, year, nameOf } = context;
  const last = view.dividends.past.year;
  const data = dividendYear(view, year, ui.bucket);
  const month = pickedMonth(ui, view);
  const inMonth = data.items.filter((item) => monthOf(item) === month);
  const day = inMonth.some((item) => dayOf(item) === ui.day) ? ui.day : 0;
  const shown = day ? inMonth.filter((item) => dayOf(item) === day) : inMonth;
  const step = (offset, name, label) => {
    const at = year * 12 + month - 1 + offset;
    const [toYear, toMonth] = [Math.floor(at / 12), at % 12 + 1];
    return toYear < last || toYear > last + 1 ? html`<button type="button" class="iconBtn" disabled aria-label="${label}">${icon(name, 16)}</button>` : iconButton(`month:${toYear}:${toMonth}`, name, label, 16);
  };
  const head = html`<div class="monthHead"><h2>${month} 月${day ? ` ${day} 日` : ''}</h2><span class="cap">${shown.length} 笔　${f.cash(sumOf(shown))}</span><span class="pager">${step(-1, 'back', '上个月')}${step(1, 'right', '下个月')}</span></div>`;
  const list = inset(shown.length ? shown.map((item) => payoutRow(item, context)) : html`<p class="none">${month} 月没有派息</p>`, 'thin');
  const received = Object.entries(Object.groupBy(data.items.filter((item) => item.status === 'received'), (item) => item.symbol)).map(([symbol, items]) => [symbol, sumOf(items)]).sort((left, right) => right[1] - left[1]);
  const active = new Set(held(view).map((item) => item.symbol));
  const body = data.onlyTotal ? html`<p class="none">${year} 年只有年度合计，没有逐笔记录${ui.bucket ? '，分不出仓位' : ''}。</p>`
    : !data.items.length ? empty(`${year} 年${data.live ? '还' : ''}没有派息记录`, '', 'div')
      : ui.cal ? html`${head}${calendar(year, month, inMonth, day)}${list}` : html`${f.hidden ? maskedChart('inBars') : bars(year, data.items, month, f)}<section class="rule">${head}${list}</section>`;
  return html`<div class="yearLine"><div class="seg" role="group" aria-label="年份">${[last, last + 1].map((item) => html`<button type="button" data-a="month:${item}:${month}" aria-pressed="${item === year ? 'true' : 'false'}"><span>${item} 年</span></button>`)}</div>
      ${data.items.length ? html`<button type="button" class="swap" data-a="toggle:cal">${icon(ui.cal ? 'report' : 'div', 17)}${ui.cal ? '年度图表' : '月历视图'}</button>` : ''}</div>
    <div class="hero"><div class="cap">${ui.bucket ? `${BUCKET_NAMES[ui.bucket]} · ` : ''}${data.live ? '全年预计股息' : '全年实收股息'} · CNY</div><div class="moneyLine">${f.hero(data.totalCny)}${data.growth === null ? '' : badge(html`较去年 ${f.percent(data.growth, { plus: true, digits: 1 })}`, 'open')}</div></div>
    <button type="button" class="stats totline dotted" data-a="sheet:dividendInfo">${data.parts.map((value, index) => html`<span class="stat"><span><i class="dot part${index}"></i> ${PART_NAMES[index]}</span><b>${f.cash(value)}</b></span>`)}</button>
    ${body}
    ${block('按公司查看', received.length ? received.map(([symbol, amount]) => row({ action: `company:${symbol}`, lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: active.has(symbol) ? code(symbol) : `${code(symbol)} · 已清仓`, value: f.cash(amount) })) : html`<p class="none">${data.onlyTotal ? '没有逐笔记录。' : '还没有到账的股息。'}</p>`, { side: '完整台账', action: 'go:payouts' })}`;
}

const KINDS = ['全部', '待收', '已到账', '预估'];
/* 逐笔台账。看全部仓位，年度跟着股息页。清仓后到账的写在那一笔上，不另列一遍 */
export function payouts(context) {
  const { view, f, ui, year } = context;
  const data = dividendYear(view, year);
  const kind = ui.kind ?? 0;
  const of = (...status) => sumOf(data.items.filter((item) => status.includes(item.status)));
  const newest = (left, right) => byDate(right, left);
  // 要核对的排最前，其余按日期。已到账的从近到远
  const list = data.items.filter((item) => !kind || partOf(item.status) === [1, 0, 2][kind - 1])
    .sort((left, right) => (kind === 2 ? newest(left, right) : Number(right.status === 'due') - Number(left.status === 'due') || byDate(left, right)));
  return html`${hero(`${data.live ? '今年' : `${year} 年`}已到账 · CNY`, f.hero(data.parts[0]))}
    ${stats(stat('待核对', f.cash(of('due'))), stat('已公告未到期', f.cash(of('pending', 'announced'))), stat('尚未公告', f.cash(of('forecast'))))}
    ${waitingOf(view).length > 1 ? inset(waitingRow(waitingOf(view), context, 'all'), 'thin') : ''}
    ${tabs('kind', KINDS, kind, 'fluid')}
    ${list.length ? inset(list.map((item) => payoutRow(item, context))) : empty(data.onlyTotal ? '只有年度合计' : '没有符合条件的派息', data.onlyTotal ? '这一年没有逐笔记录。' : '', 'div')}`;
}
