/* 情景推演（J3）：没了结的期权如果被行权，会持有什么、要准备多少钱。
   填的几项只留在这一页，不存草稿，也不写进账本。怎么算在 src/selectors/scenario.js */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { mark } from '../ui/marks.js';
import { block, empty, field, hint, inset, kv, row, tabs } from '../ui/components.js';
import { isJumbled, numberOf } from '../commands/security.js';
import { MODES, buildScenario, usedIn } from '../selectors/scenario.js';
import { choices } from './fund.js';
import { RIGHT, settleName } from './options.js';
import { CURRENCY } from './shared.js';

const NAMES = ['当前', 'Put 全接货', 'Call 全交付', '自选组合'];
const CALC_MS = 160;
const FEW = 30; // 张数不多的直接选，多的填
const FINE = { digits: 0 };
/* 前后写出来一样的只写一个 */
const pair = ([from, to], show) => (String(show(from)) === String(show(to)) ? show(to) : html`${show(from)} → ${show(to)}`);

/* 填的内容。看不懂的先不用，另外说一声。这一页没有那一格的留着，切回去再用 */
function assumptions({ view, ui }) {
  const typed = ui.assume || {}; const wrong = []; const mode = modeOf(ui); const used = usedIn(mode, openOf(view));
  const here = new Set(used.flatMap((item) => [...(mode === 'own' ? [`pick:${item.id}`] : []), `price:${item.symbol}`, `cash:${item.currency}`]));
  const read = (prefix, open) => Object.fromEntries(Object.entries(typed).filter(([name, value]) => here.has(name) && name.startsWith(prefix) && String(value).trim()).map(([name, value]) => {
    const number = numberOf(value); const fits = number !== null && !isJumbled(value) && (open ? number > 0 : true);
    if (!fits) wrong.push(name);
    return [name.slice(prefix.length), fits ? number : null];
  }).filter(([, value]) => value !== null));
  return { picks: read('pick:', false), prices: read('price:', true), balances: read('cash:', false), wrong };
}
const modeOf = (ui) => MODES[ui.scene ?? 0];
const openOf = (view) => view.options.filter((item) => item.left > 0);

function inputs({ view, f, ui, nameOf }) {
  const typed = ui.assume || {}; const mode = modeOf(ui); const open = openOf(view);
  if (f.hidden || mode === 'now') return '';
  const used = usedIn(mode, open);
  if (!used.length) return '';
  const pick = (item) => {
    const label = html`${nameOf(item.symbol)} ${RIGHT[item.right]} ${f.plain(item.strike, { max: 4 })} · ${datedLabel(item.expiry, view.today)}`; const name = `pick:${item.id}`; const value = String(typed[name] ?? '0');
    return item.left <= FEW ? choices(label, name, Array.from({ length: Math.floor(item.left) + 1 }, (_, count) => [String(count), count ? `${settleName(item.right)} ${count} 张` : '不行权']), value) : field(html`${label} · 最多 ${f.shares(item.left)} 张`, name, { value: typed[name] ?? '', mode: 'numeric', extra: html`placeholder="0"` });
  };
  const symbols = [...new Set(used.map((item) => item.symbol))]; const currencies = [...new Set(used.map((item) => item.currency))].sort();
  const filled = [...symbols.map((symbol) => `price:${symbol}`), ...currencies.map((currency) => `cash:${currency}`)].some((name) => String(typed[name] ?? '').trim());
  const stock = (symbol) => { const item = view.holdings.find((one) => one.symbol === symbol && one.shares > 0); const about = used.find((one) => one.symbol === symbol).stock; return { currency: item?.currency || about.currency, price: item?.price ?? about.price }; };
  return html`${mode === 'own' ? used.map(pick) : ''}
    <details class="more" ${filled || symbols.some((symbol) => stock(symbol).price === null) ? 'open' : ''}><summary><span class="terms">假设的股价和各币种余额</span><span class="side">展开</span></summary>
      <div class="fields">${symbols.map((symbol) => { const own = stock(symbol); return field(`${nameOf(symbol)}股价 · ${own.currency}`, `price:${symbol}`, { value: typed[`price:${symbol}`] ?? '', mode: 'decimal', extra: html`placeholder="${own.price === null ? '暂无报价' : `现价 ${Number(own.price.toFixed(4))}`}"` }); })}
        ${currencies.map((currency) => field(`${CURRENCY[currency] === '元' ? '人民币' : CURRENCY[currency]}可用余额`, `cash:${currency}`, { value: typed[`cash:${currency}`] ?? '', mode: 'decimal', extra: html`placeholder="选填"` }))}</div></details>`;
}

/* 一种货币：哪天收、哪天付，最多要垫多少 */
const KIND = { put: '接货', call: '交股', cover: '买来补交' };
function moneyOf(item, { f, view, nameOf }) {
  const unit = CURRENCY[item.currency]; const amount = (value, more = {}) => html`${f.plain(value, { min: 2, max: 2, ...more })} ${unit}`;
  return html`<h2 class="sheetTitle">${item.currency === 'CNY' ? '人民币' : unit}</h2>
    ${item.days.flatMap((day) => day.entries.map((entry) => row({ title: html`${nameOf(entry.symbol)} ${KIND[entry.kind]} ${f.shares(entry.shares)} 股`, note: html`${datedLabel(day.on, view.today)}交收 · 每股 ${f.plain(entry.strike, { min: 2, max: 4 })}`, value: amount(entry.amount, { plus: true }), valueNote: entry.kind === 'cover' ? '按股价估' : '' })))}
    ${item.days.length > 1 ? kv('全部收付以后', amount(item.net, { plus: true })) : ''}
    ${item.need === 0 ? kv('要先准备', '不用') : kv('最多要先准备', amount(item.need))}
    ${item.balance === null ? '' : item.gap ? kv(`${dayLabel(item.gapOn)}起不够，最多差`, amount(item.gap), 'warn') : item.gap === 0 ? kv('可用余额', '够付') : ''}`;
}

export function scenarioResult(context) {
  const { view, f, ui, nameOf } = context;
  const mode = modeOf(ui); const { wrong, ...given } = assumptions(context);
  const result = buildScenario(view, { mode, ...given });
  const { deals, rows, netCny, cashCny, stockCny, owedCny, largest, currencies, account, unpriced, delivered } = result;
  const none = mode !== 'now' && !deals.length;
  // 说不出净资产，或者它不是正数时，占净资产没有意义
  const usable = netCny.every((value) => value !== null && value > 0);
  const byStock = ui.base === 1 || !usable; const part = byStock ? 'ofStock' : 'ofNet';
  const percent = (value) => f.percent(value, { digits: 1 });
  const most = largest.map((item) => item && html`${nameOf(item.symbol)} ${percent(item[part])}`);
  // 有没写成交日的，只说哪天取到，不说成那天的股价
  const { on: tradedOn, vague } = view.sources.days || {}; const priced = vague ? view.market.date : tradedOn || view.market.date;
  return html`${wrong.length ? inset(hint('有一项要填数字，先按没填算。', 'warn')) : ''}
    ${none ? inset(hint(mode === 'own' ? '选几张看看。' : `没有未了结的 ${RIGHT[mode]}。`, 'plain')) : ''}
    ${block(mode === 'now' || none ? '现在' : '前后对照', html`${kv('净资产', pair(netCny, (value) => f.cash(value, FINE)))}${kv('股票市值', pair(stockCny, (value) => f.cash(value, FINE)))}${kv('现金', cashCny[0] === null ? '没有填写余额' : pair(cashCny, (value) => f.cash(value, FINE)))}${kv('期权负债', pair(owedCny, (value) => f.cash(value, FINE)))}
      ${kv(`最大单股 · 占${byStock ? '股票市值' : '净资产'}`, largest[0] && largest[1] && largest[0].symbol === largest[1].symbol ? html`${nameOf(largest[1].symbol)} ${pair(largest.map((item) => item[part]), percent)}` : mode === 'now' || none ? most[1] || percent(null) : html`${most[0] || '无'} → ${most[1] || (stockCny[1] === 0 ? '无' : percent(null))}`)}
      ${delivered ? kv(delivered.complete || delivered.gainCny === null ? '交股盈亏' : '交股盈亏 · 已知部分', delivered.gainCny === null ? (rows.some((item) => item.short > 0 && item.price === null) ? '缺少股价' : '缺少买入成本') : f.cash(delivered.gainCny, { plus: true, digits: 0 }), f.tone(delivered.gainCny)) : ''}
      ${unpriced.length ? hint(`${unpriced.map(nameOf).join('、')}没有报价，填上假设的股价才能合计。`, 'plain') : ''}`)}
    ${deals.length ? block('要准备的钱', html`${currencies.map((item) => moneyOf(item, context))}
      ${account.gap === null ? '' : html`<h2 class="sheetTitle">折成人民币一起看</h2>${kv('账上现金', f.cash(account.startCny, FINE))}${account.gap ? kv(`${dayLabel(account.gapOn)}起不够，最多差`, f.cash(account.gap, FINE), 'warn') : kv('换汇以后', '够付')}`}`) : ''}
    ${rows.length ? block('持仓', html`${usable ? tabs('base', ['占净资产', '占股票市值'], byStock ? 1 : 0, 'fluid') : hint('占比按股票市值算。', 'plain')}
      ${rows.map((item) => row({ action: view.holdings.some((one) => one.symbol === item.symbol) ? `company:${item.symbol}` : '', lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol),
    note: html`${pair(item.shares, f.shares)} 股${item.short ? html` · 差 ${f.shares(item.short)} 股要买来交` : ''}${item.touched && item.averageCostCny[1] !== null ? html` · 成本 ${pair([item.averageCostCny[0] ?? item.averageCostCny[1], item.averageCostCny[1]], (value) => f.price(value))}` : ''}`,
    value: pair(item[part], percent), valueNote: f.cash(item.valueCny[1], FINE) }))}`) : ''}
    ${inset(hint(`按 ${priced ? `${datedLabel(priced, view.today)}${vague ? '取到' : ''}` : '现有'}的股价和汇率，只是推演，账本不变。${deals.length ? '交收日从到期日推算，不含费用。' : ''}`, 'plain'))}`;
}

export function scenario(context) {
  const { view, ui } = context;
  if (!openOf(view).length) return empty('没有未了结的期权', '卖出 Put 或 Call 以后，可以在这里看被行权会怎样。', 'pie', ['查看持仓', 'go:holdings']);
  return html`${tabs('scene', NAMES, ui.scene ?? 0, 'snug')}<form class="calculator scene" novalidate><div class="inset">${inputs(context)}</div></form><div class="sceneOut">${scenarioResult(context)}</div>`;
}

/* 边填边算，只换下面的结果，不动正在填的那一格 */
export function connectScenario(main, tools) {
  const form = main.querySelector('form.scene'); const out = main.querySelector('.sceneOut');
  let timer = 0;
  const calculate = () => { clearTimeout(timer); out.innerHTML = scenarioResult(tools.getContext()); };
  form?.addEventListener('submit', (event) => event.preventDefault());
  form?.addEventListener('input', ({ target }) => {
    if (!target.name) return;
    const { ui } = tools.getContext();
    ui.assume = { ...ui.assume, [target.name]: target.value };
    clearTimeout(timer); timer = setTimeout(calculate, CALC_MS);
  });
  form?.addEventListener('change', calculate);
  return {
    refresh() {
      if (form?.contains(document.activeElement)) { calculate(); return; }
      const focused = document.activeElement?.dataset?.a; const { scrollY } = window;
      tools.redraw();
      window.scrollTo(0, scrollY);
      if (focused) document.querySelector(`main [data-a="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    },
    act() {}, stop() { clearTimeout(timer); }
  };
}
