/* 历程（G1）：历年收益、月度复盘、某一年的归因与持仓，以及“怎么算的”。年度的摘要和交易在 review.js（G2）。
   主画面只放结论，来源、起止日和算法都收在“怎么算的”里。 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { icon } from '../ui/icons.js';
import { badge, block, empty, hero, hint, inset, kv, legend, maskedChart, primary, row, section, stat, stats, strip, symbolIcon, tabs } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { compareLife, compareYear } from '../selectors/benchmark.js';
import { sourceIn, yearlyRow } from '../selectors/yearly.js';
import { originOf, summary, trading } from './review.js';
import { longRow } from './long.js';
import { CURRENCY, ownNote, ownWord } from './shared.js';

/* 从年中才算起的，写明起始日。跨了年的连年份一起写，不叫“今年” */
const sinceLabel = (item) => `${datedLabel(item.from, `${item.year}-01-01`)}起`;
const PLUS = { plus: true };
const TOP = 3;
const known = (value) => value !== null && value !== undefined;
/* 12 月 31 日收盘就是下一年年初，说“2024 年初”比说前一天好懂 */
const startLabel = (date, today) => (date.endsWith('-12-31') ? `${Number(date.slice(0, 4)) + 1} 年初` : datedLabel(date, today));
const endLabel = (date, today) => (date.endsWith('-12-31') && date < today ? `${date.slice(0, 4)} 年末` : datedLabel(date, today));
const spanName = ({ first, last }) => (first === last ? `${first} 月` : `${first}–${last} 月`);
const tinted = (money, tone) => html`<div class="${tone}">${money}</div>`;
/* 有涨有跌的横条：从零线往两边画，零就停在零线上 */
function rail(values, all) {
  const [low, high] = [Math.min(0, ...all), Math.max(0, ...all)];
  const width = high - low || 1;
  const zero = -low / width * 100;
  return html`<span class="rail" aria-hidden="true">${values.map(([value, cls]) => html`<span><i class="${cls}" style="left:${(value < 0 ? zero + value / width * 100 : zero).toFixed(2)}%;width:${(Math.abs(value) / width * 100).toFixed(2)}%"></i></span>`)}<em style="left:${zero.toFixed(2)}%"></em></span>`;
}
const barTone = (value) => (value > 0 ? 'rise' : value < 0 ? 'fall' : 'even');

/* 一年的主数字：有金额给金额，只有收益率给收益率，都没有就给实收股息 */
const headline = (item, f) => (known(item.gainCny) ? ['账面收益 · CNY', tinted(f.hero(item.gainCny), f.tone(item.gainCny))] : known(item.rate) ? ['收益率', tinted(f.heroRate(item.rate), f.tone(item.rate))] : ['实收股息 · CNY', f.hero(item.dividendCny)]);

/* ── 标普 500 ── */
const compareSwitch = (on) => html`<button type="button" class="compareLine" role="switch" aria-checked="${on ? 'true' : 'false'}" data-a="compare"><span>对比标普 500</span><i class="switch" aria-hidden="true"></i></button>`;
function versus(found, { view, f }, own, other) {
  if (!found) return inset(hint(view.benchmark ? '指数数据和这段记录没有重叠的日子。' : '指数数据还没取到，联网后会自动补上。', 'plain'));
  const { lead } = found;
  const name = f.hidden ? '相差' : lead > 0 ? '领先' : lead < 0 ? '落后' : '持平';
  const span = found.whole ? '' : `双方都从 ${startLabel(found.from, view.today)}算到 ${endLabel(found.to, view.today)}。`;
  return html`${stats(stat(own, f.percent(found.ownRate, PLUS), f.tone(found.ownRate)), stat(other, f.percent(found.rate, PLUS), f.tone(found.rate)), stat(name, html`${f.plain(Math.abs(lead), { min: 2 })}<small> 个百分点</small>`))}
    <p class="versusNote">${found.years < 1 - 1e-9 ? '不满一年，比的是同期累计。' : ''}${span}总回报指数，折成人民币，截至 ${datedLabel(found.closedOn, view.today)}</p>`;
}

/* ── 历年收益 ── */
const stamp = (item) => (item.partial.from ? badge(sinceLabel(item), item.current ? 'open' : '') : item.current ? badge('今年至今', 'open') : item.partial.to ? badge(`截至 ${dayLabel(item.to)}`) : '');
/* 指数只盖住这一年的一段时，个人的数和横条仍是全期的，另起一行写双方同期各是多少 */
function sameSpan(item, found, { view, f }) {
  const span = `${found.from === item.from ? '截至' : `${startLabel(found.from, view.today)}至`} ${endLabel(found.to, view.today)}`;
  return html`<span class="yearSame"><span>${span}</span><span>组合 ${f.percent(found.ownRate, PLUS)}</span><span>标普 500 ${f.percent(found.rate, PLUS)}</span></span>`;
}
function yearRow(item, all, context) {
  const { view, f, compare } = context;
  const found = compare ? compareYear(item, view.benchmark) : null;
  const other = found?.whole ? found : null;
  return html`<button type="button" class="yearRow" data-a="annual:${item.year}">
      <span class="yearTop"><strong>${item.year} 年</strong>${stamp(item)}<span class="grow"></span>${known(item.gainCny) ? html`<b class="${f.tone(item.gainCny)}">${f.cash(item.gainCny, PLUS)}</b>` : ''}${known(item.rate) ? html`<b class="${f.tone(item.rate)}">${f.percent(item.rate, PLUS)}</b>` : ''}</span>
      ${f.hidden || !known(item.rate) ? '' : rail([[item.rate, barTone(item.rate)], ...(other ? [[other.rate, 'index']] : [])], all)}
      <span class="yearEnd"><span>${known(item.dividendCny) ? html`实收股息 ${f.cash(item.dividendCny)}` : ''}</span>${other ? html`<span>标普 500 ${f.percent(other.rate, PLUS)}</span>` : ''}</span>${found && !other ? sameSpan(item, found, context) : ''}</button>`;
}
function career(context) {
  const { view, f, compare } = context;
  const { years, life } = view.returns;
  const shown = compare ? years.map((item) => compareYear(item, view.benchmark)).filter((found) => found?.whole).map((found) => found.rate) : [];
  const all = [...years.map((item) => item.rate), ...shown].filter(known);
  const annual = life && known(life.annual);
  // 连不成一段时，给最近一个有金额的年份
  const now = years.find((item) => known(item.gainCny)) || years[0];
  const top = life ? html`<div class="hero"><div class="cap">${annual ? '记录以来年化' : '记录以来累计收益率'}</div>${tinted(f.heroRate(annual ? life.annual : life.rate), f.tone(annual ? life.annual : life.rate))}
      <div class="subline"><span>${startLabel(life.from, view.today)}至 ${endLabel(life.to, view.today)}</span></div></div>
    ${stats(annual ? stat('累计收益率', f.percent(life.rate, PLUS)) : '', known(life.gainCny) ? stat('累计收益', f.cash(life.gainCny, { ...PLUS, digits: 0 })) : '', known(life.dividendCny) ? stat('实收股息', f.cash(life.dividendCny, { digits: 0 })) : '')}
    ${compareSwitch(compare)}${compare ? html`<div class="versus">${versus(compareLife(life, view.benchmark), context, '组合', '标普 500')}</div>` : ''}`
    : html`<div class="alone">${hero(`${now.year} 年${headline(now, f)[0]}`, headline(now, f)[1])}</div>`;
  return html`${top}<section class="rule">${section('历年', { side: '怎么算的', action: 'sheet:yearInfo:life' })}${inset(html`${years.map((item) => yearRow(item, all, context))}${context.ledger ? row({ action: 'form:open:yearly', lead: symbolIcon('plus'), title: '补录年份', note: '按券商结单填年度合计' }) : ''}`, 'bottom')}</section>`;
}

/* ── 月度复盘 ── */
function monthChart(periods, picked, { f }) {
  if (f.hidden) return maskedChart('inBars');
  const [high, low] = [Math.max(0, ...periods.map((item) => item.gainCny)), Math.min(0, ...periods.map((item) => item.gainCny))];
  const range = high - low || 1;
  const text = (item) => f.plain(item.gainCny, { plus: true });
  // 一格里写不下，就只写选中的那个月
  const roomy = periods.every((item) => String(text(item)).length * 5.7 <= 330 / periods.length);
  const height = (value) => Math.max(2, Math.abs(value) / range * 112).toFixed(1);
  return html`<div class="gainPlot" role="group" aria-label="各月收益">${periods.map((item) => {
    const on = item === picked;
    const label = roomy || on ? html`<small class="${f.tone(item.gainCny)}">${text(item)}</small>` : '';
    return html`<button type="button" class="gainCol" data-a="ui:span:${item.last}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${spanName(item)}，${f.cash(item.gainCny, PLUS)}">
      <span class="over" style="height:${(high / range * 112).toFixed(1)}px">${item.gainCny >= 0 ? html`${label}<i class="${barTone(item.gainCny)}" style="height:${height(item.gainCny)}px"></i>` : ''}</span>
      <span class="under" style="height:${(-low / range * 112).toFixed(1)}px">${item.gainCny < 0 ? html`<i class="fall" style="height:${height(item.gainCny)}px"></i>${label}` : ''}</span><span class="axis">${spanName(item).replace(' ', periods.length > 9 ? '' : ' ')}</span></button>`;
  })}</div>`;
}
function monthly(context) {
  const { view, f, ui } = context;
  const usable = view.returns.years.filter((item) => item.periods.length);
  if (!usable.length) return empty('还没有逐月的收益', '有几天的资产记录以后，这里会自动按月列出。', 'line');
  const item = usable.find((one) => one.year === ui.monthYear) || usable[0];
  const { periods } = item;
  const picked = periods.find((one) => one.last === ui.span) || periods.at(-1);
  const single = ({ first, last }) => first === last;
  // 一行放四年，选中的那年要在里面
  const near = Math.max(0, usable.indexOf(item) - 3);
  return html`${usable.length > 1 ? html`<div class="yearLine"><div class="seg" role="group" aria-label="年份">${usable.slice(near, near + 4).reverse().map((one) => html`<button type="button" data-a="ui:monthYear:${one.year}" aria-pressed="${one === item ? 'true' : 'false'}"><span>${one.year} 年</span></button>`)}</div></div>` : ''}
    <div class="hero"><div class="cap">${item.partial.from ? sinceLabel(item) : item.current ? '今年' : `${item.year} 年`}账面收益 · CNY</div><div class="moneyLine">${tinted(f.hero(item.gainCny), f.tone(item.gainCny))}${known(item.rate) ? badge(f.percent(item.rate, PLUS), 'open') : ''}</div></div>
    ${stats(known(item.startNetCny) ? stat(item.partial.from ? '期初净资产' : '年初净资产', f.cash(item.startNetCny, { digits: 0 })) : '', stat('净入金', f.cash(item.netInflowCny, { ...PLUS, digits: 0 })), stat('实收股息', f.cash(item.dividendCny ?? 0, { digits: 0 })))}
    <section class="rule">${section('月度收益', { side: '怎么算的', action: `sheet:yearInfo:${item.year}` })}${monthChart(periods, picked, context)}
      <div class="inset monthPick"><div class="coverHead"><strong>${spanName(picked)}收益</strong><span><b class="${f.tone(picked.gainCny)}">${f.cash(picked.gainCny, PLUS)}</b>${known(picked.rate) ? html`<b class="${f.tone(picked.rate)}">${f.percent(picked.rate, PLUS)}</b>` : ''}</span></div></div>
      ${stats(stat('期初净资产', f.cash(picked.startNetCny, { digits: 0 })), stat('净入金', f.cash(picked.netInflowCny, { ...PLUS, digits: 0 })), stat(item.current && picked === periods.at(-1) ? '当前净资产' : '期末净资产', f.cash(picked.endNetCny, { digits: 0 })))}</section>
    ${block('逐月明细', [...periods].reverse().map((one) => row({ action: single(one) ? `records:month=${item.year}-${String(one.last).padStart(2, '0')}` : '', title: spanName(one), side: one.dividendCny ? html`<span class="cap">股息 ${f.cash(one.dividendCny)}</span>` : '', value: f.cash(one.gainCny, PLUS), valueNote: known(one.rate) ? f.percent(one.rate, PLUS) : '', cls: f.tone(one.gainCny) })), { side: '资金流水', action: 'go:records' })}`;
}

export function income(context) {
  const { view, ui } = context;
  if (!view.returns.years.length) { const more = longRow(context); return html`${empty('还没有收益记录', '记账几天后，这里会自动算出赚了多少。', 'line')}${more ? block('更多', more) : ''}`; }
  return html`${tabs('tab', ['历年收益', '月度复盘'], ui.tab ?? 0, 'fluid')}${ownNote(context)}${ui.tab === 1 ? monthly(context) : career(context)}
    ${block('更多', html`${longRow(context)}${row({ action: 'go:track', lead: symbolIcon('line'), title: '资产轨迹', note: '按日期查看净资产' })}`)}`;
}

/* ── 某一年 ── */
const PARTS = {
  dividend: ['实收股息', () => '实际到账'],
  earnings: ['盈利变化', ({ splitCoverage }, f) => html`按每股收益增长估算，覆盖 ${f.percent(splitCoverage, { digits: 0 })}`],
  valuation: ['估值变化', () => '股价涨跌里扣掉盈利增长的部分'],
  price: ['股价变化', ({ companies }) => `${companies.filter((item) => item.covered).length} 家公司的涨跌合计，含已卖出的`],
  fx: ['汇率变化', () => '港股、美股折成人民币的影响'],
  option: ['期权收益', () => '权利金减去费用、买回和估值变化'],
  ipo: ['打新收益', () => '卖出后已实现的部分'],
  fee: ['交易费用', () => '买卖时付出的费用']
};
function restOf(found, view) {
  return found.from && !found.whole ? [`${startLabel(found.from, view.today)}以前及其他`, '那段时间只有总数，没有逐家的记录'] : ['未拆分', found.from ? '个别公司没有历史价格' : '这一年只有总数，没有逐家的记录'];
}
function sourcesPart(item, context) {
  const { view, f } = context;
  const found = item.sourcesOfGain;
  if (!known(item.gainCny)) return hint(known(item.rate) ? '这一年只有收益率，没有金额，拆不出来源。' : '这一年只有股息记录。', 'plain');
  const most = Math.max(1, ...found.items.map((one) => Math.abs(one.amountCny)));
  return html`${found.items.map(({ key, amountCny }) => {
    const [name, note] = key === 'rest' ? restOf(found, view) : [PARTS[key][0], PARTS[key][1](found, f)];
    return html`<div class="source"><div class="coverHead"><strong>${name}</strong><b class="${f.tone(amountCny)}">${f.cash(amountCny, PLUS)}</b></div>${f.hidden ? '' : html`<span class="meter wide" aria-hidden="true"><i class="${amountCny < 0 ? 'fall' : key === 'rest' ? 'part2' : 'part0'}" style="width:${(Math.abs(amountCny) / most * 100).toFixed(2)}%"></i></span>`}<small>${note}</small></div>`;
  })}${found.items.length > 1 ? hint('各项加起来就是全年收益。', 'plain') : ''}`;
}
function companiesPart(item, context) {
  const { view, f, ui, nameOf } = context;
  const { companies, ipoCny, companyRestCny, from } = item.sourcesOfGain;
  if (!known(item.gainCny) || !companies.some((one) => one.gainCny)) return '';
  // 涨跌里含汇率和费用，和股息加起来就是右边的数
  const detail = (one) => {
    const moved = one.priceCny + one.fxCny + one.feeCny;
    return html`${one.dividendCny ? html`股息 ${f.cash(one.dividendCny, { digits: 0 })}` : ''}${one.dividendCny && moved ? ' · ' : ''}${moved ? html`涨跌 ${f.cash(moved, { ...PLUS, digits: 0 })}` : ''}${one.optionCny ? html`${one.dividendCny || moved ? ' · ' : ''}期权 ${f.cash(one.optionCny, { ...PLUS, digits: 0 })}` : ''}`;
  };
  const line = (one) => row({ action: `company:${one.symbol}`, lead: mark(one.symbol, nameOf(one.symbol)), title: nameOf(one.symbol), note: detail(one), value: f.cash(one.gainCny, PLUS), cls: f.tone(one.gainCny) });
  const side = from && !item.sourcesOfGain.whole ? { side: `${dayLabel(nextDay(from))}起` } : undefined;
  const few = companies.length <= TOP * 2;
  const fold = (text, name = '') => html`<div class="inset bottom"><button type="button" class="wideLink" data-a="toggle:all">${text}${name ? icon(name, 14) : ''}</button></div>`;
  if (ui.all || few) {
    const [restName] = restOf(item.sourcesOfGain, view);
    return html`${block('公司贡献', html`${companies.map(line)}${ipoCny ? row({ action: 'go:ipo', lead: symbolIcon('clock'), title: '打新', value: f.cash(ipoCny, PLUS), cls: f.tone(ipoCny) }) : ''}${companyRestCny ? row({ lead: symbolIcon('book'), title: restName, value: f.cash(companyRestCny, PLUS), cls: f.tone(companyRestCny) }) : ''}`, side)}${few ? '' : fold('收起')}`;
  }
  const best = companies.filter((one) => one.gainCny > 0).slice(0, TOP);
  const worst = companies.filter((one) => one.gainCny < 0).slice(-TOP).reverse();
  return html`${best.length ? block('贡献最大', best.map(line), side) : ''}${worst.length ? block('拖累最多', worst.map(line), best.length ? undefined : side) : ''}${fold(`查看全部 ${companies.length} 家`, 'down')}`;
}
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/* 摘要和归因共用的主数字，与期初、净入金、期末三项 */
function mainOf(item, context) {
  const { f } = context;
  return html`<div class="hero"><div class="cap">${item.partial.from ? sinceLabel(item) : item.current ? '今年至今' : item.partial.to ? `截至 ${dayLabel(item.to)}` : '全年'}${ownWord(context)}${headline(item, f)[0]}</div><div class="moneyLine">${headline(item, f)[1]}${known(item.gainCny) && known(item.rate) ? badge(html`收益率 ${f.percent(item.rate, PLUS)}`, 'open') : ''}</div></div>`;
}
function figuresOf(item, { view, f, compare }) {
  return html`${stats(...[[item.partial.from ? '期初净资产' : '年初净资产', item.startNetCny, {}], ['净入金', item.netInflowCny, PLUS], [item.current ? '当前净资产' : item.partial.to ? '期末净资产' : '年末净资产', item.endNetCny, {}]].filter(([, value]) => known(value)).map(([name, value, more]) => stat(name, f.cash(value, { ...more, digits: 0 }))))}
    ${compare && known(item.rate) ? html`<div class="versus thin">${versus(compareYear(item, view.benchmark), { view, f }, '组合', '标普 500')}</div>` : ''}`;
}
const why = (item, context) => html`<div class="alone">${mainOf(item, context)}</div>
    <section class="rule">${section('收益从哪来', { side: '怎么算的', action: `sheet:yearInfo:${item.year}` })}${inset(sourcesPart(item, context), 'bottom')}</section>${companiesPart(item, context)}`;
function book(item, context) {
  const { view, f, nameOf } = context;
  const own = item.book;
  if (!own && item.emptied && !item.current) return empty('年末没有持有股票', `${datedLabel(item.emptied, view.today)}的记录里一只都没有。`, 'pie');
  if (!own) return empty(item.current ? '现在没有持有股票' : '没有留下这一年的持仓', item.current ? '' : '每年年底会自动留一份，从开始记账那年起。', 'pie');
  const whole = own.items.every((one) => known(one.valueCny)) ? own.items.reduce((total, one) => total + one.valueCny, 0) : null;
  const parts = ['core', 'income'].map((bucket) => own.items.filter((one) => one.bucket === bucket).reduce((total, one) => total + (one.valueCny ?? 0), 0));
  const share = (value) => f.percent(whole > 0 ? value / whole : null, { digits: 1 });
  const grouped = whole > 0 && own.items.every((one) => one.bucket);
  const unsure = new Set([...(item.edges?.closing?.undated || []), ...(item.edges?.closing?.open ? item.edges.closing.symbols : [])]);
  return html`${hero(`股票市值 · ${datedLabel(own.date, view.today)}`, f.hero(own.stockCny))}${grouped ? inset(html`${strip(parts, f)}${legend([['核心仓', share(parts[0])], ['打工仓', share(parts[1])]])}`, 'assetStrip') : ''}
    ${block('持仓快照', own.items.map((one) => row({ action: `company:${one.symbol}`, lead: mark(one.symbol, nameOf(one.symbol)), title: nameOf(one.symbol), note: html`${f.shares(one.shares)} 股${one.price ? html` · ${f.plain(one.price, { min: 2, max: 3 })} ${CURRENCY[one.currency] || one.currency}` : ''}${unsure.has(one.symbol) ? ' · 年末收盘待核实' : ''}`, value: known(one.valueCny) ? f.cash(one.valueCny, { digits: 0 }) : '', valueNote: whole > 0 ? share(one.valueCny) : '' })), item.current ? { side: '持仓表', action: 'go:holdings' } : { side: `${own.items.length} 只` })}`;
}
export const yearOf = ({ view, params }) => view.returns.years.find((item) => String(item.year) === String(params?.year)) || view.returns.years[0] || null;
export function annual(context) {
  const item = yearOf(context);
  if (!item) return empty('还没有年度记录', '', 'book');
  const tab = context.ui.tab ?? 0;
  return html`${tabs('tab', ['摘要', '持仓', '归因', '交易'], tab, 'fluid')}${ownNote(context)}${[() => summary(item, context, { top: mainOf(item, context), figures: figuresOf(item, context) }), () => book(item, context), () => why(item, context), () => trading(item, context)][tab]()}`;
}

/* ── 怎么算的 ── */
const FROM = {
  gain: { manual: '手填', rate: '手填收益率推算', values: '净资产与流水推算', archive: '旧版归档' },
  rate: { manual: '手填', gain: '手填收益推算', values: '按每次估值连乘', archive: '旧版归档' },
  dividend: { manual: '手填', rate: '手填股息率推算', records: '逐笔到账', archive: '旧版归档' },
  inflow: { manual: '手填', records: '逐笔流水', archive: '旧版归档', none: '没有出入金记录' },
  start: { manual: '手填的年末数', snapshot: '当天的资产快照', derived: '由收益推算', archive: '旧版归档', current: '' },
  end: { manual: '手填', snapshot: '当天的资产快照', current: '按最新行情', derived: '由快照与全年收益推算', archive: '旧版归档' }
};
/* 年底最后一个收盘是过了年才收到的，归在哪一年、用什么汇率 */
function edgeNote({ edges, year }, { f, nameOf }) {
  if (!edges) return '';
  const say = (edge, of) => {
    const rates = [...new Map((edge.items || []).filter((one) => one.currency !== 'CNY').map((one) => [one.currency, one.rate]))];
    return html`${edge.items && !edge.quiet ? hint(html`${of} 年末的收盘过了年才收到，已按成交日算进 ${of} 年，${edge.deltaCny ? html`相差 ${f.cash(edge.deltaCny, PLUS)}` : '各公司有涨有跌，合计没有变'}${rates.map(([currency, rate]) => html`，${CURRENCY[currency]}按年末的 ${f.rate(rate)}`)}。快照原来记的是 ${f.cash(edge.beforeCny)}，两年合计不变。`, 'plain') : ''}${edge.open || edge.undated ? hint(`${[...new Set([...(edge.symbols || []), ...(edge.undated || [])])].map(nameOf).join('、')}年底前后的报价说不清是哪天成交的，${of} 年和 ${of + 1} 年之间暂按收到那天估算。`, 'plain') : ''}${edge.missed ? hint(`${of} 年 12 月 31 日没有留下快照，${edge.missed.map(nameOf).join('、')}年底最后的涨跌暂时算在 ${of + 1} 年。`, 'plain') : ''}`;
  };
  return html`${edges.opening ? say(edges.opening, year - 1) : ''}${edges.closing ? say(edges.closing, year) : ''}`;
}
const INDEX_NOTE = (view) => (view.benchmark ? html`<h2 class="sheetTitle">标普 500</h2>${kv('指数', '总回报，含股息再投资')}${kv('折算', '每天的美元兑人民币')}${kv('数据到', datedLabel(view.benchmark.to, view.today))}${hint('双方从同一天比到同一天，休市取前一个收盘。指数没有扣除个人买基金的费用和税，也没有做汇率对冲。', 'plain')}` : '');
export function yearInfo(context) {
  const { view, f, params, compare } = context;
  const { years, life } = view.returns;
  if (params.id === 'life') {
    const linked = life ? years.filter((item) => item.year >= life.firstYear && item.year <= life.lastYear && known(item.rate)) : [];
    return { title: '怎么算的', body: html`${life ? html`${kv('起止', html`${startLabel(life.from, view.today)}至 ${endLabel(life.to, view.today)}`)}${kv('共', `${life.years.toFixed(2)} 年`)}
        ${linked.map((item) => kv(`${item.year} 年${item.current ? '至今' : ''}`, f.percent(item.rate, PLUS)))}${kv('连乘累计', f.percent(life.rate, PLUS))}${known(life.annual) ? kv('折成每年', f.percent(life.annual, PLUS)) : ''}
        ${hint(html`各年收益率首尾相乘得到累计，再按实际年数折成每年。${known(life.annual) ? '' : '不满一年，先不折算年化。'}${life.earlier ? `${life.firstYear} 年以前中间缺了记录，连不上，只在当年那一行列出。` : ''}${known(life.gainCny) && life.gainFrom > life.firstYear ? `更早的年份只有收益率，累计金额从 ${life.gainFrom} 年算起。` : ''}`, 'plain')}` : hint('本金不是正数，或者还没有可以连起来的收益率。', 'plain')}
      ${hint('手填的数字优先，没填的自动推算。存进取出的钱、借款还款、校准现金和更正负债都不算收益；股息、费用、汇率和打新各算一次。', 'plain')}${compare ? INDEX_NOTE(view) : ''}` };
  }
  const item = yearOf({ view, params: { year: params.id } });
  // 手填的写明是什么时候、按什么填的。年初净资产存在上一年里
  const HELD = { gain: 'capitalReturnCny', rate: 'capitalReturnRate', dividend: 'dividendCny', inflow: 'netInflowCny', end: 'yearEndNetCny' };
  const from = (kind) => (item.sources[kind] !== 'manual' ? FROM[kind][item.sources[kind]] || '' : kind === 'start' ? originOf(sourceIn(view, item.year - 1, 'yearEndNetCny'), view).replace('手填', '手填的年末数') : originOf(sourceIn(view, item.year, HELD[kind]), view));
  const line = (name, value, text) => (known(value) ? html`<div class="kv two"><span>${name}<small>${text}</small></span><b>${typeof value === 'number' ? f.cash(value, name === '收益' || name === '净入金' || name === '不算收益的变动' ? PLUS : {}) : value}</b></div>` : '');
  const gap = known(item.otherCny) && Math.abs(item.otherCny) >= 1 ? item.otherCny : null;
  // 只算到年中的，不能和全年的手填数并列
  const beside = item.estimate && (item.current || item.estimate.to.slice(5) > '12-20') && ['manual', 'rate'].includes(item.sources.gain) && Math.abs(item.estimate.gainCny - item.gainCny) >= 1 ? item.estimate.gainCny : null;
  return { title: `${item.year} 年怎么算的`, tall: true, body: html`${kv('起止', html`${startLabel(item.from, view.today)}至 ${endLabel(item.to, view.today)}`)}
      ${line(item.partial.from ? '期初净资产' : '年初净资产', item.startNetCny, from('start'))}${line('净入金', item.netInflowCny, from('inflow'))}${line('收益', item.gainCny, from('gain'))}${line('不算收益的变动', gap, item.sources.gain === 'values' ? '校准现金、更正负债或期初股数' : '几项手填数字之间的差额')}${line(item.current ? '当前净资产' : '年末净资产', item.endNetCny, from('end'))}
      ${line('收益率', known(item.rate) ? f.percent(item.rate, PLUS) : null, item.sources.rate === 'gain' && item.sources.gain !== 'manual' ? '收益除以本金' : from('rate'))}${line('实收股息', item.dividendCny, from('dividend'))}${line('净资产推算的收益', beside, '仅供对照，以手填为准')}
      ${hint(html`${item.sources.rate === 'values' ? '每次有净资产记录就算一段，再把各段乘起来，所以存进取出多少都不影响收益率。只有当天收盘的数，就当作在收盘时存取。' : item.sources.rate === 'gain' ? '收益除以年初净资产；逐笔记了日期的入金，按占用的天数折算进本金。' : ''}${item.rough.map(([since, until]) => `${startLabel(since, view.today)}到 ${dayLabel(until)}没有每天的记录，合成一段算。`)}股息、费用、汇率和打新都已含在收益里。`, 'plain')}
      ${edgeNote(item, context)}${known(item.gainCny) && item.sourcesOfGain.items.some((one) => one.key === 'price') ? hint('公司贡献等于这段时间的股价涨跌、汇率影响加股息，减去买卖费用。', 'plain') : ''}${compare ? INDEX_NOTE(view) : ''}`, foot: item.current ? primary('查看每日净资产', 'go:track') : context.ledger ? primary(yearlyRow(context.ledger.snapshot, item.year) ? '更正手填数据' : '补录手填数据', `form:open:yearly:${item.year}`) : '' };
}
