/* 企业经营、估值与分红、公司排行（D2）。
   只摆事实：哪一年的年报、和过去哪几年比。缺的项目不占位置，年数不够就只写范围。 */
import { html } from '../ui/html.js';
import { datedLabel } from '../ui/format.js';
import { block, empty, hint, inset, kv, maskedChart, row, section, segments, stat, symbolIcon } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { trend } from '../ui/trend.js';
import { MEASURES, RANK_YEARS, peersOf, rankCompanies } from '../selectors/business.js';
import { CERTAINTY, CURRENCY, code, held } from './shared.js';

const times = (value, f) => html`${f.plain(value, { min: 1, max: 1 })} 倍`;
const multiple = (item, f) => (item.loss ? '亏损' : times(item.pe, f));
const some = (items) => items.filter(Boolean);
const perShareText = (value) => (value ? value.toFixed(value < 0.1 ? 3 : 2) : '0');

/* 历年每股分红，最近一个完整年度用深色 */
export function perShareChart(data, f) {
  if (!data) return '';
  const most = Math.max(...data.years.map((item) => item.amount));
  return html`<section class="rule">${section('历年每股分红', { side: `${CURRENCY[data.currency] || data.currency} / 股` })}${f.hidden ? maskedChart('inYears') : html`<div class="yearPlot" role="img" aria-label="${data.years.map((item) => `${item.year} 年 ${perShareText(item.amount)}`).join('，')}">${data.years.map((item, index) => html`<span class="yearBar"><b>${perShareText(item.amount)}</b><i class="${index === data.years.length - 1 ? 'part0' : 'part2'}" style="height:${(66 * item.amount / most).toFixed(1)}px"></i><small>${item.year}</small></span>`)}</div>`}</section>`;
}

/* 分红比利润多，或者亏损时还在分红。手里的现金够不够分，由自由现金流说；含一次性的特别股息时，分得多不算异常 */
const strainOf = ({ report, yieldRate, special }) => (!report || !(yieldRate > 0) ? '' : report.eps <= 0 ? '年报亏损' : report.payoutRatio > 1 && !special ? '分红超过利润' : '');
function strain(item, f) {
  const kind = strainOf(item);
  if (!kind) return '';
  const { year, coverage } = item.report;
  const fact = kind === '年报亏损' ? `${year} 年报是亏损的` : `${year} 年分红超过了当年利润`;
  return coverage >= 1 ? html`${fact}，不过自由现金流是分红的 ${times(coverage, f)}。` : `${fact}，现在的股息率不一定能延续。`;
}

function reportBlock(item, f) {
  const { report } = item;
  const cny = item.priceCny && item.price ? item.priceCny / item.price : null;
  const own = item.statementCurrency !== 'CNY';
  const cells = some([
    ['每股收益', own ? html`${f.plain(report.eps, { min: 2, max: 3 })} ${CURRENCY[item.statementCurrency] || item.statementCurrency}` : f.price(report.eps)],
    item.dividendPerShare === null || !cny ? null : ['近 12 个月每股分红', f.price(item.dividendPerShareCny)],
    item.loss || item.pe !== null ? ['静态市盈率', multiple(item, f)] : null,
    report.roe === null ? null : ['净资产收益率', f.percent(report.roe)],
    report.debtRatio === null ? null : ['资产负债率', f.percent(report.debtRatio)],
    report.coverage === null ? null : ['自由现金流 ÷ 分红', times(report.coverage, f)]
  ]);
  const { payoutRatio } = report;
  return html`<section>${section(`${report.year} 年报`, { side: '更多分析', action: `valuation:${item.symbol}` })}<div class="pairs">${cells.map(([label, value]) => stat(label, value))}</div>
    ${payoutRatio === null ? '' : html`<div class="inset bottom"><div class="coverHead"><span>分红占利润</span><b>${f.percent(payoutRatio)}</b></div><span class="meter wide" aria-hidden="true">${f.hidden || !payoutRatio ? '' : html`<i class="part0" style="width:${(Math.min(payoutRatio, 1) * 100).toFixed(2)}%"></i>`}</span></div>`}
    ${strainOf(item) ? inset(hint(strain(item, f), 'plain')) : ''}</section>`;
}

/* 逐年对照。整列都没有数的不列 */
function yearTable(item, f) {
  if (item.reports.length < 2) return '';
  const columns = [['每股收益', 'eps', (value) => f.plain(value, { min: 2, max: 3 })], ['净资产收益率', 'roe', (value) => f.percent(value, { digits: 1 })], ['分红占利润', 'payoutRatio', (value) => f.percent(value, { digits: 1 })]]
    .filter(([, key]) => item.reports.some((entry) => entry[key] !== null));
  return html`<section class="rule">${section('逐年对照', { side: `每股收益按${CURRENCY[item.statementCurrency] || item.statementCurrency}` })}<div class="inset bottom"><table class="yearTable"><thead><tr><th scope="col">年报</th>${columns.map(([name]) => html`<th scope="col">${name}</th>`)}</tr></thead>
    <tbody>${[...item.reports].reverse().map((entry) => html`<tr><th scope="row">${entry.year}</th>${columns.map(([, key, text]) => html`<td>${key === 'payoutRatio' && entry.eps <= 0 ? '亏损' : text(entry[key])}</td>`)}</tr>`)}</tbody></table></div></section>`;
}

function schedule(symbol, { view }) {
  const { next, last } = view.reports.company[symbol] || {};
  const item = next || last;
  if (!item) return '';
  const own = held(view).some((entry) => entry.symbol === symbol);
  const line = row({ lead: symbolIcon('div'), title: item.type, note: `${datedLabel(item.date, view.today)} · ${next ? CERTAINTY[item.certainty] : item.certainty === 'confirmed' ? '已披露' : '未见披露确认'}` });
  return block('财报日程', line, own ? { side: '全部', action: 'go:reports' } : {});
}

export function businessTab(symbol, context) {
  const { view, f } = context;
  const item = view.business.companies[symbol];
  const dates = schedule(symbol, context);
  const data = view.perShare[symbol];
  if (!item && !dates && !data) return html`<section>${empty('还没有这家公司的经营数据', '', 'book')}</section>`;
  const special = item?.dividends.slice(-2).some((entry) => entry.special > 0);
  return html`${item?.report ? reportBlock(item, f) : item?.yields.length > 1 ? inset(row({ action: `valuation:${symbol}`, lead: symbolIcon('line'), title: '估值与分红', note: '股息率和过去各年相比' })) : ''}
    ${item ? yearTable(item, f) : ''}
    ${perShareChart(data, f)}
    ${item && item.dividendChange !== null ? inset(kv(`${item.dividends.at(-1).year} 年每股分红同比${special ? ' · 不含特别股息' : ''}`, f.percent(item.dividendChange, { plus: true }), f.tone(item.dividendChange))) : ''}
    ${dates}`;
}

/* 现在的数在过去各年里算高还是算低。不到五年只说范围 */
function place({ ranked, years, below }) {
  if (!ranked) return `有记录的 ${years} 年`;
  return below === years ? `比过去 ${years} 年都高` : below === 0 ? `比过去 ${years} 年都低` : `过去 ${years} 年里有 ${below} 年比现在低`;
}
function span(name, now, standing, text, f) {
  const { low, high } = standing;
  const [from, to] = [Math.min(low.value, now), Math.max(high.value, now)];
  const at = to > from ? (now - from) / (to - from) * 100 : 50;
  return html`<div class="span"><div class="coverHead"><span>${name}　<b>${text(now)}</b></span><span class="cap">${f.hidden ? '' : place(standing)}</span></div>
    <span class="spanTrack" aria-hidden="true">${f.hidden ? '' : html`<i style="left:${at.toFixed(2)}%"></i>`}</span>
    <div class="spanEnds"><span>${low.year} 年最低 ${text(low.value)}</span><span>${high.year} 年最高 ${text(high.value)}</span></div></div>`;
}

/* 每个点是一个完整年度，最后一点是现在。中间缺了年份就断开 */
function yieldChart(item, { view, f }) {
  const { yields, regularYield } = item;
  if (yields.length < 2) return '';
  let part = 0;
  const points = yields.map((entry, index) => { if (index && entry.year !== yields[index - 1].year + 1) part += 1; return { date: `${entry.year}-07-01`, netCny: entry.value, segment: part }; });
  // 没取到近 12 个月派息时，过去各年照样画
  const now = regularYield !== null;
  if (now) points.push({ date: view.today, netCny: regularYield, segment: yields.at(-1).year === Number(view.today.slice(0, 4)) - 1 ? part : part + 1 });
  const step = Math.ceil(yields.length / 5);
  const ticks = [...yields.filter((_, index) => (yields.length - 1 - index) % step === 0).map((entry) => ({ date: `${entry.year}-07-01`, text: String(entry.year) })), ...(now ? [{ date: view.today, text: '现在' }] : [])];
  const say = (point) => html`${point.date === view.today ? '现在' : `${point.date.slice(0, 4)} 年`}　${f.percent(point.netCny)}`;
  return trend(points, f, { label: '历年股息率', name: 'yield', say, ticks });
}

function yieldBlock(item, context) {
  const { f } = context;
  const { yieldRate, regularYield, special, yieldStanding: standing } = item;
  if (yieldRate === null) return item.yields.length > 1 ? html`<section class="rule">${section('历史股息率', { side: '按每年平均股价' })}${yieldChart(item, context)}</section>` : '';
  // 从没派过息的公司不必有这一段
  if (!(yieldRate > 0) && !item.dividends.length) return '';
  const mean = standing?.ranked ? standing.mean : null;
  const lead = !(yieldRate > 0) ? '近 12 个月没有派息。'
    : html`当前 ${f.percent(regularYield)}${mean === null || f.hidden ? '' : html`，比过去 ${standing.years} 年平均${regularYield < mean ? '低' : '高'} ${f.plain(Math.abs(regularYield - mean) * 100, { min: 2, max: 2 })} 个百分点`}。`;
  return html`<section class="rule">${section('历史股息率', { side: item.yields.length > 1 ? '按每年平均股价' : '' })}<p class="chartLead">${lead}${special > 0 ? html`另有特别股息，计入后是 ${f.percent(yieldRate)}。` : ''}${strain(item, f)}</p>${yieldRate > 0 || item.yields.length ? yieldChart(item, context) : ''}</section>`;
}

function growthBlock(item, f) {
  const { growth, reference } = item;
  const line = (name, data) => data && kv(`${name} · ${data.from} 至 ${data.to} 年`, html`${f.percent(data.rate, { plus: true })}`, f.tone(data.rate));
  const lines = some([line('每股分红年均', growth.dividend), line('每股收益年均', growth.eps),
    growth.shares && Math.abs(growth.shares.rate) >= 0.005 ? kv(`总股本年均 · ${growth.shares.from} 至 ${growth.shares.to} 年`, f.percent(growth.shares.rate, { plus: true })) : null,
    reference === null ? null : kv('股息率 + 每股收益增速', f.percent(reference))]);
  return lines.length ? block('增长', html`${lines}${reference === null ? '' : hint('最后一项把过去的速度加在一起作参考，不是对以后的预测。', 'plain')}`, { side: '公司排行', action: 'ranking' }) : '';
}

function peersBlock(item, { view, f, nameOf }) {
  const peers = peersOf(view, item.symbol);
  if (peers.length < 2) return '';
  const own = new Set(held(view).map((entry) => entry.symbol));
  return block('同行', peers.map((peer) => row({
    action: peer.symbol === item.symbol ? '' : `valuation:${peer.symbol}`, lead: mark(peer.symbol, nameOf(peer.symbol)), title: nameOf(peer.symbol),
    note: `${code(peer.symbol)}${peer.symbol === item.symbol ? ' · 当前' : own.has(peer.symbol) ? ' · 持有' : ''}`, value: f.percent(peer.yieldRate), valueNote: peer.loss ? '亏损' : peer.pe === null ? '股息率' : html`市盈率 ${f.plain(peer.pe, { min: 1, max: 1 })}`
  })), { side: '股息率' });
}

export function valuation(context) {
  const { view, f, nameOf, params } = context;
  const item = view.business.companies[params.symbol];
  const { symbol } = params;
  const head = inset(row({ action: 'sheet:picker', lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: `${code(symbol)} · 切换公司`, value: item?.priceCny ? f.price(item.priceCny) : '' }));
  if (!item) return html`${head}${empty('还没有这家公司的经营数据', '', 'book')}`;
  const peName = item.report ? `市盈率 · ${item.report.year} 年报` : '';
  // 年数不够比较时，现在的市盈率照样写出来
  const ranges = some([item.peStanding ? span(peName, item.pe, item.peStanding, (value) => times(value, f), f) : item.pe !== null && kv(peName, times(item.pe, f)), item.yieldStanding && span('股息率', item.regularYield, item.yieldStanding, (value) => f.percent(value), f)]);
  return html`${head}${yieldBlock(item, context)}
    ${ranges.length ? block(item.peStanding || item.yieldStanding ? '历史位置' : '现在的估值', ranges, { side: '计算说明', action: 'sheet:valuationInfo' }) : ''}
    ${growthBlock(item, f)}${peersBlock(item, context)}`;
}

export function valuationInfo({ view, from }) {
  const item = view.business.companies[from.symbol];
  if (!item) return { title: '计算说明', body: empty('还没有这家公司的经营数据') };
  const { updatedOn } = view.business;
  const foreign = item.currency !== item.statementCurrency;
  return { title: '计算说明', body: html`${hint('股息率：现在的是过去 12 个月每股股息除以现价；过去每年是当年每股股息除以当年平均股价。都不含特别股息，未扣税。', 'plain')}
    ${item.reports.length ? hint(`市盈率：现价除以 ${item.report.year} 年报的每股收益；过去每年用当年平均股价。亏损的年份不算。${foreign ? '股价和年报的币种不同，都按现在的汇率折算。' : ''}`, 'plain') : ''}
    ${hint(`满 ${RANK_YEARS} 年才比较高低，不满时只列出范围。今年还没过完，不算在过去里。`, 'plain')}
    ${updatedOn ? hint(`年报与历年股价来自公开数据，更新于 ${datedLabel(updatedOn, view.today)}。`, 'plain') : ''}` };
}

/* ── 公司排行 ──
   市盈率越低越靠前，个别公司又会高得离谱，画成长短没有意义，只列数字 */
/* 持有的公司即使没有收录年报，也有股息率可排 */
export function rankable(view) {
  const own = held(view);
  const items = own.map((item) => ({ ...(view.business.companies[item.symbol] || { pe: null, report: null }), symbol: item.symbol, yieldRate: item.yieldRate, bucket: item.bucket === 'income' ? 'income' : 'core', held: true }));
  const seen = new Set(own.map((item) => item.symbol));
  return [...items, ...Object.values(view.business.companies).filter((item) => !seen.has(item.symbol)).map((item) => ({ ...item, bucket: '', held: false }))];
}
export function ranking(items, { view, f, ui, nameOf }) {
  const measure = ui.measure ?? 0;
  const ranked = rankCompanies(items, measure);
  const without = items.filter((item) => item.held).length - ranked.filter(({ item }) => item.held).length;
  const scores = ranked.map(({ score }) => score);
  const most = Math.max(...scores);
  const show = (score) => (measure === 1 ? times(score, f) : f.percent(score));
  const small = (item) => (measure === 0 ? strainOf(item) || (item.held ? '持有' : '未持有') : `${item.report.year} 年报`);
  const text = ['按过去 12 个月每股股息除以现价计算，未扣税。', '按现价除以最近年报的每股收益计算，从低到高。不同行业不宜直接比较。', '取自最近一份年报。'][measure];
  const absent = ['没有派息或没有数据', '亏损或没有年报', '亏损或没有数据'][measure];
  return html`<div class="toolsLine">${segments('measure', MEASURES.map((item) => item.name), measure)}</div>
    ${ranked.length ? inset(html`${ranked.map(({ item, score }, index) => html`<button type="button" class="row ranked" data-a="${!view.business.companies[item.symbol] ? 'company' : measure === 2 ? 'business' : 'valuation'}:${item.symbol}"><span class="index">${index + 1}</span>${mark(item.symbol, nameOf(item.symbol))}<span class="grow"><strong>${nameOf(item.symbol)}</strong>${measure === 1 ? html`<small>${code(item.symbol)}${item.held ? '' : ' · 未持有'}</small>` : html`<span class="meter wide" aria-hidden="true">${f.hidden ? '' : html`<i class="${item.held ? 'part0' : 'part2'}" style="width:${(score / most * 100).toFixed(2)}%"></i>`}</span>`}</span><span class="end"><b>${show(score)}</b><small>${small(item)}</small></span></button>`)}${hint(`${text}${measure !== 1 && ranked.some(({ item }) => !item.held) ? '浅色是未持有的公司。' : ''}${without ? `持有的公司里有 ${without} 家${absent}，没有列入。` : ''}`, 'plain')}`) : empty('没有可以排行的公司', '', 'div')}`;
}
