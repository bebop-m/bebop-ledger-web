/* 持仓：持仓、收息、仓位三个视图，末尾是已清仓（C3） */
import { html } from '../ui/html.js';
import { datedLabel, spoken } from '../ui/format.js';
import { icon } from '../ui/icons.js';
import { mark } from '../ui/marks.js';
import { arrow, empty, hint, inset, row, strip, symbolIcon, tabs } from '../ui/components.js';
import { sumOf } from '../selectors/dividends.js';
import { lacking } from './costs.js';
import { optionList } from './options.js';
import { code, held, knownPart, netCaption } from './shared.js';

const VIEWS = ['持仓', '收息', '仓位'];
/* 记过期权才多这一页 */
const OPTIONS = 3;
const GROUPS = [['core', '核心仓'], ['income', '打工仓']];
/* 每列两行：上面一行是排序依据 */
const COLUMNS = [
  [['公司', '代码', 'symbol'], ['股数', '市值', 'shares'], ['现价', '成本', 'priceCny'], ['浮动盈亏', '盈亏率', 'unrealizedPnlCny']],
  [['公司', '代码', 'symbol'], ['股数', '占净值', 'shares'], ['股息率', '每股股息', 'yieldRate'], ['年化股息', '已到账', 'annualDividendCny']]
];
const groupOf = (item) => (item.bucket === 'income' ? 'income' : 'core');
/* 已知部分的合计。一个都不知道时留空，不写 0 */
const known = (list, key) => { const values = list.map((item) => item[key]).filter((value) => value !== null); return values.length || !list.length ? values.reduce((total, value) => total + value, 0) : null; };

/* 排序只有一份，换标签后公司的先后不变。没有数据的排在最后 */
function ordered(list, sort) {
  if (!sort) return list;
  const key = COLUMNS[sort.tab][sort.col][2];
  return [...list].sort((left, right) => {
    const [a, b] = [left[key], right[key]];
    if (a === null || b === null) return Number(a === null) - Number(b === null);
    return (a < b ? -1 : a > b ? 1 : 0) * (sort.desc ? -1 : 1);
  });
}

function top(context) {
  const { view, f, ui } = context;
  const list = held(view);
  const income = ui.tab === 1;
  const { stockCny } = view.totals;
  const share = (bucket) => (stockCny > 0 ? list.filter((item) => groupOf(item) === bucket).reduce((total, item) => total + item.marketValueCny, 0) / stockCny : null);
  const parts = GROUPS.map(([bucket]) => share(bucket));
  const pnl = known(list, 'unrealizedPnlCny');
  const annual = known(list, 'annualDividendCny');
  // 有几家缺成本时，合计只是其余几家的
  const partial = pnl !== null && list.some((item) => item.unrealizedPnlCny === null);
  return html`<button type="button" class="positionTop" data-a="sheet:holdingInfo"><span class="grow"><span class="cap">${income ? '预估年化股息' : '股票市值'} · CNY</span>${f.hero(income ? annual : stockCny)}</span>
      <span class="end"><span class="cap">${income ? '组合股息率' : partial ? '已知浮动盈亏' : '浮动盈亏'}</span><b class="${income ? '' : f.tone(pnl)}">${income ? f.percent(annual !== null && stockCny > 0 ? annual / stockCny : null) : f.cash(pnl, { plus: true })}</b></span></button>
    ${parts[0] === null ? '' : inset(html`${f.hidden ? html`<div class="strip bare" aria-hidden="true"></div>` : strip(parts, f)}<div class="legend">${GROUPS.map(([, name], index) => html`<span><i class="dot part${index}"></i> ${name} <b>${f.percent(parts[index], { digits: 1 })}</b></span>`)}</div>`, 'assetStrip')}
    ${stockCny === null ? html`<p class="notice">${knownPart(view.totals.knownStockCny, f)}</p>` : ''}`;
}

function table(context) {
  const { view, f, ui, nameOf } = context;
  const tab = ui.tab === 1 ? 1 : 0;
  const { sort } = ui;
  const received = (symbol) => sumOf(view.dividends.items.filter((item) => item.symbol === symbol && item.status === 'received'));
  const netCny = view.totals.netCny;
  const pair = (upper, lower, cls = '') => html`<span class="${cls}"><b>${upper}</b><small>${lower}</small></span>`;
  const cells = (item) => {
    if (tab) return [[f.shares(item.shares), f.percent(netCny > 0 && item.marketValueCny !== null ? item.marketValueCny / netCny : null)], [f.percent(item.yieldRate), f.plain(item.dividendPerShareCny, { min: 2, max: 4 })], [f.cash(item.annualDividendCny, { digits: 0 }), f.cash(received(item.symbol), { digits: 0 })]];
    const cost = item.averageCostCny === null ? null : item.averageCostCny * item.shares;
    const lack = item.price === null ? '缺报价' : '缺成本';
    return [[f.shares(item.shares), f.plain(item.marketValueCny)], [f.plain(item.priceCny, { min: 2, max: 3 }), f.plain(item.averageCostCny, { min: 2, max: 3 })], [f.plain(item.unrealizedPnlCny, { plus: true }), item.unrealizedPnlCny === null ? lack : f.percent(cost > 0 ? item.unrealizedPnlCny / cost : null, { plus: true }), f.tone(item.unrealizedPnlCny)]];
  };
  // 列名写在表头里，读屏逐行听时要跟着数字一起念
  const line = (item) => {
    const all = cells(item);
    const label = [nameOf(item.symbol), code(item.symbol), ...all.flatMap(([upper, lower], index) => [`${COLUMNS[tab][index + 1][0]} ${spoken(upper)}`, `${COLUMNS[tab][index + 1][1]} ${spoken(lower)}`])].join('，');
    return html`<button type="button" class="gridRow" data-a="company:${item.symbol}" aria-label="${label}"><span class="who">${mark(item.symbol, nameOf(item.symbol))}${pair(nameOf(item.symbol), code(item.symbol))}</span>${all.map((cell) => pair(...cell))}</button>`;
  };
  const heads = COLUMNS[tab].map(([first, second], col) => {
    const on = sort && sort.tab === tab && sort.col === col;
    return html`<button type="button" class="${on ? 'on' : ''}" data-a="sort:${tab}:${col}" aria-label="按${first}排序${on ? `，现在从${sort.desc ? '大到小' : '小到大'}` : ''}">${first}${on ? (sort.desc ? ' ↓' : ' ↑') : ''}<br>${second}</button>`;
  });
  return html`<div class="gridRow sort">${heads}</div>${GROUPS.map(([bucket, name], index) => {
    const list = ordered(held(view).filter((item) => groupOf(item) === bucket), sort);
    if (!list.length) return '';
    const folded = ui[`fold${index}`];
    return html`${groupHead(index, `part${index}`, name, `${list.length} 只`, folded, f.cash(tab || list.every((item) => item.marketValueCny !== null) ? known(list, tab ? 'annualDividendCny' : 'marketValueCny') : null, { digits: 0 }))}${folded ? '' : list.map(line)}`;
  })}`;
}
const groupHead = (index, dot, name, count, folded, amount = '') => html`<button type="button" class="groupName" data-a="toggle:fold${index}" aria-expanded="${folded ? 'false' : 'true'}"><i class="dot ${dot}"></i><b>${name}</b><span>${count}</span><span class="grow">${amount}</span>${icon(folded ? 'right' : 'down', 14)}</button>`;

/* 已清仓：清仓后才到账的股息和总回报分开写。两者都不计入当前市值 */
function closed({ view, f, ui, nameOf }) {
  if (!view.closed.length) return '';
  const line = (item) => row({
    action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol),
    note: html`${code(item.symbol)} · ${item.receivedAfterCny > 0 ? html`清仓后到账 ${f.cash(item.receivedAfterCny)}` : `${datedLabel(item.closedOn, view.today)}清仓`}`,
    value: f.cash(item.totalReturnCny, { plus: true }), valueNote: item.totalReturnCny === null ? '缺成本' : '总回报', cls: f.tone(item.totalReturnCny)
  });
  return html`${groupHead(2, 'part2', '已清仓', `${view.closed.length} 家`, ui.fold2)}${ui.fold2 ? '' : inset(view.closed.map(line))}`;
}

function weights({ view, f, ui, nameOf }) {
  const { netCny, stockCny } = view.totals;
  // 净资产不是正数时，占净资产没有意义，只给占股票市值
  const usable = netCny === null || netCny > 0;
  const byStock = ui.base === 1 || !usable;
  const base = byStock ? stockCny : netCny;
  const list = [...held(view)].sort((left, right) => (right.marketValueCny ?? -1) - (left.marketValueCny ?? -1));
  const most = Math.max(...list.map((item) => item.marketValueCny ?? 0));
  return html`${usable ? tabs('base', ['占净资产', '占股票市值'], byStock ? 1 : 0, 'fluid') : ''}
    ${inset(list.map((item) => html`<button type="button" class="row alloc" data-a="company:${item.symbol}">${mark(item.symbol, nameOf(item.symbol))}<span class="whoseShare"><strong>${nameOf(item.symbol)}</strong><small>${f.cash(item.marketValueCny)}</small></span><span class="meter" aria-hidden="true">${f.hidden || !(item.marketValueCny > 0) ? '' : html`<i class="${groupOf(item) === 'income' ? 'part1' : 'part0'}" style="width:${(item.marketValueCny / most * 100).toFixed(2)}%"></i>`}</span><b>${f.percent(base > 0 && item.marketValueCny !== null ? item.marketValueCny / base : null)}</b></button>`))}
    ${inset(hint(byStock ? `${usable ? '' : '净资产不是正数，算不出占净资产的比例。'}仅统计股票，按市值排列。` : `持仓市值 ÷ 净资产${netCaption(view, '') ? '（未含现金）' : ''}。使用融资时，合计可能大于净资产。`, 'plain'))}`;
}

export function holdings(context) {
  const { view, f, ui, nameOf, ledger } = context;
  const some = view.options.length > 0;
  if (!held(view).length && view.options.some((item) => item.status !== 'closed')) return html`${optionList(context)}${closed(context)}`;
  if (!held(view).length) return html`${empty(view.closed.length ? '现在没有持股' : '还没有持仓', view.closed.length ? '卖出过的公司留在下面。' : '记下第一笔买入后，会在这里看到每只股票。', 'pie', view.closed.length ? [] : ['记一笔', 'go:add'])}${closed(context)}`;
  const blank = ledger && !ui.tab ? lacking(view).length : 0;
  const rounds = view.ipoRounds.filter((item) => item.isOpen).length;
  return html`${top(context)}
    ${tabs('tab', some ? [...VIEWS, '期权'] : VIEWS, some || ui.tab !== OPTIONS ? ui.tab ?? 0 : 0, 'views', html`<button type="button" class="tail" data-a="go:records">交易流水 ${arrow()}</button>`)}
    ${ui.tab === OPTIONS && some ? optionList(context) : ui.tab === 2 ? weights(context) : html`${table(context)}${closed(context)}
      ${rounds ? inset(row({ action: 'go:ipo', lead: symbolIcon('wallet'), title: '打新在途', note: `${rounds} 轮 · 按剩余成本`, value: f.cash(view.totals.inTransitCny) }), 'thin') : ''}
      ${blank ? inset(row({ action: 'go:costs', lead: symbolIcon('pie'), title: '补录成本', note: `${blank} 只还没有，补上就能看到盈亏` }), 'thin') : ''}`}`;
}
