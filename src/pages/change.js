/* 区间变化里“为什么变了”的那一段（K2a）：先一两句说清主因和抵消，再按原因、公司或币种展开。
   数字全部来自 selectors/change.js。隐藏金额时不写主因，次序也不按大小排，免得说出涨跌。 */
import { html } from '../ui/html.js';
import { datedLabel } from '../ui/format.js';
import { icon } from '../ui/icons.js';
import { hint, row, symbolIcon } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { RIGHT } from './options.js';
import { CURRENCY, code, names } from './shared.js';

const PLUS = { plus: true };
const MARKET = { CNY: 'A 股', HKD: '港股', USD: '美股' };
const KIND = {
  inflow: '净入金', price: '股价', fx: '汇率', dividend: '股息', option: '期权', ipo: '打新', fee: '交易费用',
  calibrate: '校准现金', cash: '现金对不上', debt: '更正负债', shares: '更正股数', other: '其他更正', before: '上期补录', rest: '没拆开的'
};
const VIEWS = ['按原因', '按公司', '按币种'];
const sumOf = (list) => list.reduce((total, item) => total + item.amountCny, 0);

const driverName = ({ key, symbol, names: who }, nameOf) => (key === 'price' ? `${names(who.slice(0, 1), nameOf).trim()}${who.length > 1 ? `等 ${who.length} 家` : ''}股价` : key === 'fx' ? `${who.map((item) => CURRENCY[item]).join('和')}汇率` : key === 'shares' ? `${names([symbol], nameOf).trim()}股数更正` : KIND[key]);
/* 第一眼要看到的：主要因为什么，什么抵掉了一些 */
export function changeSummary(found, { f, nameOf }) {
  if (!found || f.hidden || !found.drivers.main.length) return '';
  const say = (item) => html`${driverName(item, nameOf)} <b>${f.cash(item.amountCny, PLUS)}</b>`;
  const { main, against } = found.drivers;
  return html`<p class="because">${found.whole ? '主要是' : '已知的主要是'}${main.map((item, index) => html`${index ? '，其次是' : ''}${say(item)}`)}${against ? html`；抵消最多的是${say(against)}` : ''}。</p>`;
}

const fold = ({ lead = '', title, note = '', value, cls = '', body }) => html`<details class="cause"><summary>${lead}<span class="grow"><strong>${title}</strong>${note ? html`<small>${note}</small>` : ''}</span><b class="${cls}">${value}</b><i class="turn" aria-hidden="true">${icon('down', 14)}</i></summary><div class="causeBody">${body}</div></details>`;
const money = (value, f) => f.cash(value, PLUS);

/* 一家公司的股价从多少到多少，最后成交在哪天。没写成交日的写明不清楚，不拿刷新行情的那天顶上 */
function priceLine(item, found, { f, view, nameOf }) {
  const on = (date) => datedLabel(date, view.today);
  const price = (value) => f.plain(value, { min: 2, max: 3 });
  const from = item.held && item.startPrice ? html`${price(item.startPrice)}${item.estimated ? '（估计）' : ''}` : '买入';
  const to = item.soldOut ? '卖出' : price(item.endPrice);
  const day = item.toOn ? `${on(item.toOn)}${item.soldOut ? '卖完' : '成交'}` : '最近交易日，日期不明';
  return row({
    action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol),
    note: html`${code(item.symbol)} · ${MARKET[item.currency]} · ${day}<br>${from} → ${to} ${CURRENCY[item.currency]}${item.deals ? ` · 期间买卖 ${item.deals} 笔` : ''}${item.split ? ' · 股数变了，按市值算' : ''}`,
    value: money(item.amountCny, f), cls: f.tone(item.amountCny)
  });
}
function fxLine(item, found, { f, view }) {
  const on = (date) => datedLabel(date, view.today);
  const native = (value) => html`${f.plain(value, { max: 0 })} ${CURRENCY[item.currency]}`;
  const until = item.source === 'market' && view.sources.ratesOn ? `${on(view.sources.ratesOn)}取到` : '沿用上次的';
  return row({
    lead: symbolIcon('cash'), title: CURRENCY[item.currency], note: html`${f.rate(item.startRate)} → ${f.rate(item.endRate)}<br>${on(found.start)}至 ${until}<br>持有 ${native(item.startNative)} → ${native(item.endNative)}`,
    value: money(item.amountCny, f), cls: f.tone(item.amountCny)
  });
}
const LINES = {
  price: priceLine, fx: fxLine,
  dividend: (item, found, { f, view, nameOf }) => row({ action: `sheet:payout:${item.sourceId}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${datedLabel(item.date, view.today)}到账`, value: money(item.amountCny, f) }),
  option: (item, found, { f, view, nameOf }) => {
    const own = view.options.find((one) => one.id === item.id);
    return row({ action: `sheet:option:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: html`${nameOf(item.symbol)} ${RIGHT[own?.right] || '期权'} ${own ? f.plain(own.strike, { max: 4 }) : ''}`, note: html`${item.lastOn ? html`收付 ${money(item.flowCny, f)} · ${datedLabel(item.lastOn, view.today)}` : '期间没有收付'}<br>负债变化带来 ${money(item.owedCny, f)}`, value: money(item.amountCny, f), cls: f.tone(item.amountCny) });
  },
  ipo: (item, found, { f, view }) => row({ action: `sheet:round:${item.id}`, lead: symbolIcon('clock'), title: item.name || '打新', note: `${datedLabel(item.lastOn, view.today)} · 卖出所得减去成本`, value: money(item.amountCny, f), cls: f.tone(item.amountCny) }),
  fee: (item, found, { f, view, nameOf }) => row({ action: `sheet:trade:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${datedLabel(item.date, view.today)}${item.side === 'sell' ? '卖出' : '买入'}`, value: money(item.amountCny, f) })
};
const NOTE = {
  price: (cause) => `${cause.items.length} 家公司`, fx: (cause) => cause.items.map((item) => CURRENCY[item.currency]).join('、'), dividend: (cause) => `实收 ${cause.items.length} 笔，已扣税`,
  option: (cause) => `${cause.items.length} 张合约，含费用`, ipo: (cause) => `${cause.items.length} 轮，含费用`, fee: (cause) => `买卖 ${cause.items.length} 笔`
};
const ICON = { price: 'line', fx: 'cash', dividend: 'div', option: 'receipt', ipo: 'clock', fee: 'wallet' };

/* 不是这段时间赚的：校准、更正、起点以前的涨跌，和说不清的 */
function others(found, { f, view, nameOf }) {
  const on = (date) => datedLabel(date, view.today);
  const plain = (title, note, amountCny) => row({ lead: symbolIcon('info'), title, note, value: money(amountCny, f) });
  const WHY = {
    calibrate: (item) => `${on(item.dates.at(-1))}把余额改成实际的，不算收益`, cash: () => '和流水算出来的不一样，还没找到对应的记录', debt: () => '负债改过，没有对应的借还款，不算收益',
    shares: (item) => html`${nameOf(item.symbol)}的股数多了 ${f.shares(item.shares)}，没有对应的买卖`, other: () => '核对记录带来的变化，不算收益'
  };
  const lacking = found.missing.length ? `${names(found.missing.map((item) => item.symbol), nameOf).trim()}缺${[...new Set(found.missing.map((item) => (item.why === 'end' ? '现价' : '期初价格')))].join('和')}，分不出各是多少` : '记录不够细，分不出来源';
  return html`${found.adjusted.map((item) => plain(KIND[item.key], WHY[item.key](item), item.amountCny))}
    ${found.early ? plain(KIND.before, `${names(found.early.symbols, nameOf).trim()} ${on(found.early.on)}的收盘，起点那天的快照还没收到，不是新涨的`, found.early.amountCny) : ''}
    ${found.restCny && !found.crumbs ? plain(KIND.rest, lacking, found.restCny) : found.crumbs && found.restCny ? plain('零头', '各项四舍五入到分', found.restCny) : ''}
    ${!found.whole && found.missing.length ? row({ lead: symbolIcon('info'), title: '还没算进来', note: lacking, value: '暂缺' }) : ''}`;
}

/* 隐藏金额时按固定次序，不按大小 */
const ranked = (list, f, key = 'symbol') => [...list].sort((left, right) => (f.hidden ? String(left[key]).localeCompare(String(right[key])) : Math.abs(right.amountCny) - Math.abs(left.amountCny)));
const byCause = (found, context) => { const { f } = context; return (f.hidden ? found.causes : ranked(found.causes, f)).map((cause) => fold({ lead: symbolIcon(ICON[cause.key]), title: KIND[cause.key], note: NOTE[cause.key](cause), value: money(cause.amountCny, f), cls: f.tone(cause.amountCny), body: ranked(cause.items, f, cause.key === 'fx' ? 'currency' : 'id').map((item) => LINES[cause.key](item, found, context)) })); };
/* 一家公司由哪几项加起来 */
const PARTS = [['priceCny', 'price'], ['fxCny', 'fx'], ['dividendCny', 'dividend'], ['optionCny', 'option'], ['feeCny', 'fee']];
const partsOf = (item, f) => PARTS.filter(([field]) => item[field]).map(([field, key]) => html`<div class="kv"><span>${KIND[key]}</span><b class="${f.tone(item[field])}">${money(item[field], f)}</b></div>`);
const ipoRow = (found, { f }) => { const cause = found.causes.find((item) => item.key === 'ipo'); return cause ? row({ action: 'go:ipo', lead: symbolIcon('clock'), title: '打新', value: money(cause.amountCny, f), cls: f.tone(cause.amountCny) }) : ''; };
const byCompany = (found, context) => { const { f, nameOf } = context; return html`${ranked(found.companies, f).map((item) => fold({ lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${code(item.symbol)} · ${MARKET[item.currency]}${item.why ? ' · 股价部分暂缺' : ''}`, value: item.why && !item.amountCny ? '暂缺' : money(item.amountCny, f), cls: f.tone(item.amountCny), body: html`${partsOf(item, f)}${row({ action: `company:${item.symbol}`, title: '公司档案' })}` }))}${ipoRow(found, context)}`; };
function byCurrency(found, context) {
  const { f, nameOf } = context;
  return html`${['CNY', 'HKD', 'USD'].map((currency) => [currency, found.companies.filter((item) => item.currency === currency)]).filter(([, list]) => list.length).map(([currency, list]) => fold({
    lead: symbolIcon('cash'), title: { CNY: '人民币资产', HKD: '港元资产', USD: '美元资产' }[currency], note: `${list.length} 家公司`, value: list.every((item) => item.why && !item.amountCny) ? '暂缺' : money(sumOf(list), f), cls: f.tone(sumOf(list)),
    body: ranked(list, f).map((item) => row({ action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), value: item.why && !item.amountCny ? '暂缺' : money(item.amountCny, f), cls: f.tone(item.amountCny) }))
  }))}${ipoRow(found, context)}`;
}

export function changeCauses(found, context) {
  if (!found) return '';
  const { view, nameOf, ui } = context;
  const rest = others(found, context);
  const at = ui.changeBy || 0;
  if (!found.causes.length && !found.adjusted.length && !found.early && !found.restCny && !found.missing.length) return '';
  const several = found.companies.length > 0;
  return html`<h2 class="sheetTitle">为什么变了</h2>${several ? html`<div class="seg causeTabs" role="group" aria-label="归纳方式">${VIEWS.map((name, index) => html`<button type="button" data-by="${index}" aria-pressed="${index === at ? 'true' : 'false'}"><span>${name}</span></button>`)}</div>` : ''}
    ${[byCause, byCompany, byCurrency].map((draw, index) => html`<div data-pane="${index}" ${index === (several ? at : 0) ? '' : html`hidden`}>${draw(found, context)}</div>`)}${rest}
    ${hint(`${found.whole ? '三种看法是同一批数，各自加上净入金，都等于净资产变化。' : '只列得出已知的部分，缺的没有当成零。'}${found.undated.length ? `${names(found.undated, nameOf).trim()}的行情没写成交日，按最近交易日算。` : ''}${view.holdings.some((item) => item.shares > 0) ? '账本没有记账户，不按账户拆。' : ''}`, 'plain')}`;
}
/* 换一种归纳方式，只换这一段，不重画弹层 */
export function connectCauses(layer, tools) {
  layer.querySelectorAll('[data-by]').forEach((button) => button.addEventListener('click', () => {
    const at = Number(button.dataset.by); tools.getContext().ui.changeBy = at;
    layer.querySelectorAll('[data-by]').forEach((one) => one.setAttribute('aria-pressed', String(one === button)));
    layer.querySelectorAll('[data-pane]').forEach((pane) => { pane.hidden = Number(pane.dataset.pane) !== at; });
  }));
}
