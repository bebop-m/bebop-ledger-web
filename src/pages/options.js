/* 期权（J1）：持仓里的期权列表、一张合约的详情、开仓和确认接货的表单，以及试算结果怎么写。
   填写、保存的过程和别的表单一样，在 forms.js 里。
   到期、价内都只是提示，用户确认了才记；还没确认的只在那一行写明，不到处催。 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { mark } from '../ui/marks.js';
import { badge, block, empty, field, fields, hint, inset, kv, primary, row, stat, stats, symbolIcon } from '../ui/components.js';
import { legId } from '../selectors/activity.js';
import { companyProfile } from '../selectors/company.js';
import { linkable } from '../selectors/options.js';
import { symbolOf } from '../commands/security.js';
import { whyRows } from './decisions.js';
import { choices } from './fund.js';
import { trailRow } from './records.js';
import { CURRENCY, code } from './shared.js';

const PLUS = { plus: true, digits: 2 };
const FINE = { digits: 2 };
const numeric = (value) => (value === null || value === undefined ? '' : String(value));
export const OPTION = ['option', 'assign', 'close', 'expire', 'quote', 'roll'];
export const RIGHT = { put: 'Put', call: 'Call' };
export const optionTitle = (item) => `卖出 ${RIGHT[item.right] || '期权'}`;
/* 接货是买入，交股是卖出 */
export const settleName = (right) => (right === 'call' ? '交股' : '接货');
const native = (value, currency, f, more = {}) => html`${f.plain(value, { min: 2, max: 2, ...more })} ${CURRENCY[currency]}`;
const both = (value, cny, currency, f) => (currency === 'CNY' ? f.cash(cny, FINE) : html`${native(value, currency, f)} · ${f.cash(cny, { digits: 0 })}`);
const strikeOf = (item, f) => f.plain(item.strike, { min: 0, max: 4 });
const priceOf = (value, f) => f.plain(value, { min: 2, max: 4 });

/* ── 列表 ── */
const waiting = (item) => item.status === 'expired';
export function optionRow(item, { f, view, nameOf }, { own = false } = {}) {
  const closed = item.status === 'closed';
  const when = closed ? `${datedLabel(item.closedOn, view.today)}了结` : `${datedLabel(item.expiry, view.today)}到期`;
  return row({
    action: `sheet:option:${item.id}`, lead: own ? symbolIcon('receipt') : mark(item.symbol, nameOf(item.symbol)), title: html`${own ? '卖出' : nameOf(item.symbol)} ${RIGHT[item.right]} ${strikeOf(item, f)}`,
    note: html`${when} · ${f.shares(closed ? item.contracts : item.left)} 张${closed ? '' : html` · <span class="whole">${settleName(item.right)} ${f.shares(item.shares)} 股</span>`}`, side: waiting(item) ? badge('待确认', 'warn') : item.cover?.short ? badge(html`差 ${f.shares(item.cover.short)} 股`, 'warn') : '',
    value: f.cash(closed ? item.realizedCny : item.gain * item.rate, { plus: true }), valueNote: closed ? '已实现' : '浮动盈亏', cls: f.tone(closed ? item.realizedCny : item.gain)
  });
}
/* 持仓里的一页：先到期的在前。了结了的在公司档案和流水里 */
export function optionList(context) {
  const { view, f, ledger } = context;
  const open = view.options.filter((item) => item.status !== 'closed');
  const add = ledger ? { side: '记一笔', action: 'sheet:optionNew' } : {};
  if (!open.length) return block('未了结', empty('没有未了结的期权', '了结了的在公司档案和资金流水里。', 'receipt'), add);
  const [puts, calls] = ['put', 'call'].map((right) => open.filter((item) => item.right === right));
  const due = (list) => f.cash(list.reduce((sum, item) => sum + item.dueCny, 0));
  return html`${stats(stat('期权负债', f.cash(view.totals.optionCny)), puts.length || !calls.length ? stat('全部接货要', due(puts)) : stat('全部交股收', due(calls)), stat('浮动盈亏', f.cash(open.reduce((sum, item) => sum + item.gain * item.rate, 0), { plus: true }), f.tone(open.reduce((sum, item) => sum + item.gain * item.rate, 0))))}
    ${inset(row({ action: 'go:scenario', lead: symbolIcon('pie'), title: '如果都被行权', note: '会持有什么，要准备多少钱' }), 'thin')}
    ${block('未了结', open.map((item) => optionRow(item, context)), add)}`;
}
/* 公司档案里的那一段 */
export function companyOptions(symbol, context) {
  const list = context.view.options.filter((item) => item.symbol === symbol);
  if (list.length) return block('期权', list.map((item) => optionRow(item, context, { own: true })), context.ledger ? { side: '记一笔', action: `sheet:optionNew:${symbol}` } : {});
  return context.ledger ? block('期权', row({ action: `sheet:optionNew:${symbol}`, lead: symbolIcon('receipt'), title: '记期权', note: '卖出 Put 或 Call' })) : '';
}
/* 选方向。＋、持仓和公司档案用同一处 */
export const optionEntries = (symbol = '', note = (key, text) => text) => html`${row({ action: `form:open:option:put${symbol ? `:${symbol}` : ''}`, lead: symbolIcon('buy'), title: '卖出 Put', note: note('option:new:put', '收权利金，被行权时按约定价买入') })}${row({ action: `form:open:option:call${symbol ? `:${symbol}` : ''}`, lead: symbolIcon('sell'), title: '卖出 Call', note: note('option:new:call', '收权利金，被行权时按约定价卖出') })}`;
export const optionNew = ({ params, nameOf }) => ({ title: params.id ? `期权 · ${nameOf(params.id)}` : '记期权', body: optionEntries(params.id || '') });

/* ── 详情 ── */
const FROM = { open: '开仓价', typed: '自己填的', value: '按券商市值算出', mark: '券商标记价', middle: '买卖价中间', close: '收盘价' };
const eventName = (option, event) => ({ assign: `${RIGHT[option.right]} ${settleName(option.right)}`, close: event.rolledTo ? '买回 · 展期' : '买回平仓', expire: '到期作废' }[event.kind]);
/* 券商持仓卡。照原样放着，用来对账，和账上的数分开写 */
function brokerCard({ card, currency, byCard }, { f, view }) {
  const line = (label, value, options = {}) => (value === null || value === undefined ? '' : kv(label, f.plain(value, { min: 2, max: 4, ...options })));
  return html`<h2 class="sheetTitle">券商持仓卡 · ${CURRENCY[currency]}</h2>${card.date ? kv('记于', datedLabel(card.date, view.today)) : ''}${line('持仓', card.contracts, { min: 0 })}${line('平均价', card.average)}${line('成本基础', card.basis)}${line('市值', card.value)}${line('标记价', card.mark)}${line('收盘价', card.close)}
    ${known(card.bid) || known(card.ask) ? kv('买价 / 卖价', html`${known(card.bid) ? priceOf(card.bid, f) : '—'} / ${known(card.ask) ? priceOf(card.ask, f) : '—'}`) : ''}${line('当日盈亏', card.day, { plus: true })}${known(card.gain) && byCard ? kv('累计浮动盈亏', f.plain(card.gain, { plus: true, min: 2, max: 2 }), f.tone(card.gain)) : ''}${known(card.day) ? hint('当日盈亏已经包含在累计里。', 'plain') : ''}`;
}
const known = (value) => value !== null && value !== undefined;

export function option(context) {
  const { view, f, nameOf, params, ledger, from } = context;
  const item = view.options.find((one) => one.id === params.id);
  if (!item) return { title: '期权', body: empty('没有找到这张合约', '它可能已经删掉了。', 'receipt') };
  const on = (date) => datedLabel(date, view.today);
  const open = item.left > 0;
  const page = companyProfile(view, item.symbol) || view.business.companies[item.symbol];
  const settle = settleName(item.right);
  const cash = (value, cny) => both(value, cny, item.currency, f);
  return {
    title: optionTitle(item), tall: true,
    body: html`${from?.symbol === item.symbol ? '' : row({ ...(page ? { action: `company:${item.symbol}` } : {}), lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${code(item.symbol)}${page ? ' · 公司档案' : ''}` })}
      ${kv('行权价', native(item.strike, item.currency, f, { min: 0, max: 4 }))}${kv('到期日', html`${on(item.expiry)}${waiting(item) ? html` ${badge('待确认', 'warn')}` : ''}`)}${kv('张数', html`${open && item.left !== item.contracts ? html`剩 ${f.shares(item.left)} 张，共 ` : ''}${f.shares(item.contracts)} 张 × ${f.shares(item.multiplier)} 股`)}
      ${open ? html`${item.right === 'call' ? kv('要交的股票', html`${f.shares(item.shares)} 股`) : ''}${kv(item.right === 'put' ? '接货要付' : '交股可收', cash(item.due, item.dueCny))}${coverLine(item, f)}` : ''}
      ${kv('收到权利金', html`${native(item.received, item.currency, f)}`)}${item.included ? hint('登记时已经在现金余额里，没有再加一次。', 'plain') : ''}
      ${open ? html`${kv(`估值 · ${dayLabel(item.quote.date)}${FROM[item.quote.from] || ''}`, html`每股 ${priceOf(item.quote.price, f)}`)}${kv('期权负债', cash(item.owed, item.owedCny))}${kv('浮动盈亏', native(item.gain, item.currency, f, { plus: true }), f.tone(item.gain))}` : ''}
      ${item.events.length ? kv('已实现', native(item.realized, item.currency, f, { plus: true }), f.tone(item.realized)) : ''}
      ${item.code ? kv('合约代码', item.code) : ''}${item.ref ? kv('开仓成交单', item.ref) : ''}${item.note ? kv('备注', item.note) : ''}
      ${waiting(item) ? hint(`已经过了到期日。被行权了就确认${settle}，没有就记到期未行权。以券商的结果为准，账本不会自己记。`, 'plain') : ''}
      ${whyRows(context, 'options', item.id, item.date)}${chainRows(item, context)}${item.card ? brokerCard(item, context) : ''}
      <h2 class="sheetTitle">记录</h2>${[...item.events].reverse().map((event) => row({ action: `sheet:optionLeg:${legId(item, event)}`, lead: symbolIcon(event.kind === 'assign' ? (item.right === 'put' ? 'buy' : 'sell') : 'check'), title: eventName(item, event), note: html`${dayLabel(event.date, view.today)} · ${f.shares(event.contracts)} 张`, value: native(event.realized, item.currency, f, { plus: true }), valueNote: '期权已实现', cls: f.tone(event.realized) }))}
      ${row({ ...(ledger ? { action: `form:open:option:edit:${item.id}` } : {}), lead: symbolIcon('receipt'), title: '开仓', note: html`${dayLabel(item.date, view.today)} · 每股 ${item.price ? priceOf(item.price, f) : priceOf(item.received / item.contracts / item.multiplier, f)}`, value: f.cash(item.cashCny, { plus: true }), valueNote: item.included ? '余额里已有' : '现金变化' })}
      ${ledger ? html`<h2 class="sheetTitle">${open ? '可以做的' : '再来一张'}</h2>${open ? html`${waiting(item) ? row({ action: `form:open:option:assign:${item.id}`, lead: symbolIcon(item.right === 'put' ? 'buy' : 'sell'), title: `确认${settle}`, note: `被行权了，按行权价${item.right === 'put' ? '买入' : '卖出'}` }) : ''}${row({ action: `form:open:option:close:${item.id}`, lead: symbolIcon('receipt'), title: '买回平仓', note: '提前买回，不再有义务' })}${row({ action: `form:open:option:roll:${item.id}`, lead: symbolIcon('clock'), title: '展期', note: '买回这张，同时换成新的到期日或行权价' })}${row({ action: `form:open:option:quote:${item.id}`, lead: symbolIcon('line'), title: '更新估值', note: '填最新报价，或照券商持仓卡填' })}` : ''}${row({ action: `form:open:option:copy:${item.id}`, lead: symbolIcon('book'), title: '照这张再记一张', note: '带上正股、行权价和每张股数' })}` : ''}${trailRow(context, 'options', item.id)}`,
    foot: !open || !ledger ? '' : waiting(item) ? primary('到期未行权', `form:open:option:expire:${item.id}`) : primary(`确认${settle}`, `form:open:option:assign:${item.id}`)
  };
}

/* 展期前后是哪几张，收付和结果分开写。每一次点开都是那次的新合约，买回那一笔在前一张的记录里 */
function chainRows({ chain, currency, id }, { f, view }) {
  if (!chain) return '';
  return html`<h2 class="sheetTitle">展期</h2>${chain.steps.map((step) => { const next = view.options.find((one) => one.id === step.option); return row({ ...(step.option === id ? {} : { action: `sheet:option:${step.option}` }), lead: symbolIcon('clock'), title: html`${datedLabel(next.expiry, view.today)}到期 · ${strikeOf(next, f)}${step.option === id ? ' · 这张' : ''}`, note: html`${dayLabel(step.date, view.today)}展期 ${f.shares(step.contracts)} 张 · 付 ${priceOf(step.paid, f)}，收 ${priceOf(step.received, f)}`, value: f.plain(step.net, { plus: true, min: 2, max: 2 }), valueNote: '净收付' }); })}
    ${chain.root === id ? '' : row({ action: `sheet:option:${chain.root}`, lead: symbolIcon('receipt'), title: '最早的那张', note: html`展期走 ${f.shares(chain.contracts)} 张` })}
    ${kv('一路净收付', native(chain.cash, currency, f, { plus: true }), f.tone(chain.cash))}${kv('期权累计结果', native(chain.result, currency, f, { plus: true }), f.tone(chain.result))}${chain.open ? kv('其中已实现 / 浮动', html`${f.plain(chain.realized, { plus: true, min: 2, max: 2 })} / ${f.plain(chain.gain, { plus: true, min: 2, max: 2 })}`) : ''}`;
}

/* 备兑还差不差。同一只股票有几张 Call 时，先到期的先占 */
const coverLine = (item, f) => (item.cover ? html`${kv('留给这张的股票', html`${f.shares(item.cover.ready)} 股${item.cover.short ? html` · 差 ${f.shares(item.cover.short)} 股` : ''}`, item.cover.short ? 'warn' : '')}` : '');

/* 某一次了结 */
export function optionLeg(context) {
  const { view, f, nameOf, params, ledger } = context;
  const item = view.options.find((one) => one.events.some((event) => legId(one, event) === params.id));
  if (!item) return { title: '期权', body: empty('没有找到这笔记录', '它可能已经删掉了。', 'receipt') };
  const event = item.events.find((one) => legId(item, one) === params.id);
  const trade = event.trade && view.trades.find((one) => one.id === event.trade);
  return {
    title: eventName(item, event),
    body: html`${row({ action: `sheet:option:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: html`${nameOf(item.symbol)} ${RIGHT[item.right]} ${strikeOf(item, f)}`, note: `${datedLabel(item.expiry, view.today)}到期` })}
      ${kv('日期', datedLabel(event.date, view.today))}${kv('张数', html`${f.shares(event.contracts)} 张 · ${f.shares(event.shares)} 股`)}${event.kind === 'close' ? kv('每股买回价', native(event.price, item.currency, f, { max: 4 })) : ''}${event.fee ? kv('费用', native(event.fee, item.currency, f)) : ''}${event.ref ? kv('成交单号', event.ref) : ''}
      ${kv('期权已实现', native(event.realized, item.currency, f, { plus: true }), f.tone(event.realized))}${event.rolledTo ? row({ action: `sheet:option:${event.rolledTo}`, lead: symbolIcon('clock'), title: '展期到的新合约', note: '各记各的，更正时分开改' }) : ''}${known(event.economic) ? kv(item.right === 'put' ? '算上权利金，每股合' : '算上权利金，每股收', native(event.economic, item.currency, f, { max: 4 })) : ''}
      ${known(event.economic) ? hint('股票成本仍按行权价算，权利金只在期权里算一次。', 'plain') : ''}
      ${trade ? row({ action: `sheet:trade:${trade.id}`, lead: symbolIcon(trade.side === 'sell' ? 'sell' : 'buy'), title: html`${trade.side === 'sell' ? '卖出' : '买入'} ${f.shares(trade.shares)} 股`, note: event.made ? `确认${settleName(item.right)}时一起记下的` : '关联的是已经记过的这笔', value: f.cash(trade.cashImpactCny, { plus: true }) }) : ''}${trailRow(context, 'options', item.id)}`,
    foot: ledger ? primary('更正', `form:open:option:${event.kind}:${item.id}:${event.id}`) : ''
  };
}

/* ── 表单 ── */
export const optionKey = (kind, params) => (kind === 'option' ? (params.copy ? `option:copy:${params.copy}` : params.id ? `option:${params.id}` : `option:new:${params.right === 'call' ? 'call' : 'put'}${params.symbol ? `:${params.symbol}` : ''}`) : params.leg ? `${kind}:${params.id}:${params.leg}` : `${kind}:${params.option}`);
const contractOf = (view, params) => view.options.find((item) => item.id === (params.id || params.option || params.copy));
export const optionMissing = (params, { view }) => { const id = params.id || params.option || params.copy; if (!id) return false; const item = contractOf(view, params); return !item || Boolean(params.leg && !item.events.some((event) => event.id === params.leg)); };
/* 每张多少股只认有出处的：同一家公司记过的合约。没有就空着，不替用户猜 */
const sizeFrom = (view, symbol) => view.options.find((item) => item.symbol === symbol)?.multiplier ?? null;

export function optionValues(kind, params, touched, { view, ledger, rateText, currencyFor }) {
  const today = view.today;
  if (kind === 'option') {
    const raw = params.id ? ledger.find('options', params.id) : null;
    // 照着已有的一张记：带上合约本身，成交日、价格和费用重新填
    const model = params.copy ? contractOf(view, params) : null;
    const symbol = touched.symbol || (raw ? symbolOf(raw.symbol) : model?.symbol || params.symbol || '');
    const like = model && symbol === model.symbol ? model : null;
    const same = raw && symbol === symbolOf(raw.symbol);
    const currency = same ? raw.currency : like ? like.currency : symbol ? currencyFor(symbol) : 'HKD';
    const date = touched.date || raw?.date || today;
    const known = raw || !symbol ? null : like?.multiplier ?? sizeFrom(view, symbol);
    return {
      right: raw?.right || model?.right || (params.right === 'call' ? 'call' : 'put'), symbol, currency, date, settledOn: raw?.settledOn || '', expiry: raw?.expiry || (like && like.expiry >= date ? like.expiry : ''), strike: numeric(raw?.strike ?? like?.strike), contracts: numeric(raw?.contracts ?? like?.contracts), multiplier: numeric(same ? raw.multiplier : known), multiplierFrom: touched.multiplier !== undefined ? 'typed' : same ? raw.multiplierFrom : known ? 'contract' : 'typed',
      price: numeric(raw?.price || ''), net: numeric(raw?.net), fee: numeric(raw?.fee || ''), fxRate: same && date === raw.date ? numeric(raw.fxRate) : currency === 'CNY' ? '' : rateText(currency, date), included: raw?.included ? 'yes' : 'no', code: raw?.code || '', ref: raw?.ref || '', note: raw?.note || '', ...touched
    };
  }
  const item = contractOf(view, params);
  if (!item) return { ...touched };
  if (kind === 'quote') return { currency: 'CNY', native: item.currency, date: today, price: '', ...touched };
  if (kind === 'roll') {
    const date = touched.date || (item.expiry < today ? item.expiry : today);
    return { currency: item.currency, date, contracts: numeric(item.left), price: '', fee: '', ref: '', expiry: '', strike: numeric(item.strike), newPrice: '', newFee: '', newRef: '', fxRate: item.currency === 'CNY' ? '' : rateText(item.currency, date), ...touched };
  }
  const event = params.leg ? item.events.find((one) => one.id === params.leg) : null;
  const linked = !event && touched.trade && touched.trade !== 'new' ? view.trades.find((one) => one.id === touched.trade) : null;
  const date = kind === 'expire' ? item.expiry : linked?.date || touched.date || event?.date || (item.expiry < today ? item.expiry : today);
  return {
    currency: item.currency, contracts: numeric(event?.contracts ?? item.left), ...(kind === 'close' ? { price: numeric(event?.price) } : {}), fee: numeric(event?.fee || ''), ref: event?.ref || '', trade: event ? (event.made ? 'new' : event.trade) : '',
    fxRate: event && date === event.date ? numeric(event.fxRate) : item.currency === 'CNY' ? '' : linked?.currency === item.currency ? numeric(linked.fxRate) : rateText(item.currency, date), ...touched, date
  };
}

const CARD_FIELDS = [['contracts', '持仓张数'], ['average', '平均价'], ['basis', '成本基础'], ['value', '市值'], ['mark', '标记价'], ['close', '收盘价'], ['bid', '买价'], ['ask', '卖价'], ['day', '当日盈亏']];
const pairs = (list) => list.reduce((all, item, index) => (index % 2 ? [...all.slice(0, -1), [...all.at(-1), item]] : [...all, [item]]), []).map((pair) => (pair.length > 1 ? fields(...pair) : pair[0]));
const optional = html`placeholder="选填"`;
const voucher = (values) => field('成交单号', 'ref', { value: values.ref, extra: optional });
export function optionForm(kind, values, params, context) {
  const { view, f, nameOf } = context;
  if (kind === 'option') {
    const settled = params.id ? contractOf(view, params)?.events.length : 0;
    const pick = values.symbol ? row({ action: 'sheet:security:option', lead: mark(values.symbol, nameOf(values.symbol)), title: nameOf(values.symbol), note: code(values.symbol), value: settled ? '' : '更换' }) : row({ action: 'sheet:security:option', lead: symbolIcon('find'), title: '选择正股', note: '公司名称或代码' });
    const more = [values.net && '整笔净额', Number(values.fee) ? '费用' : '', values.included === 'yes' && '已在余额里', values.code && '合约代码', values.ref && '成交单号'].filter(Boolean).join('、');
    return html`<div class="secRow">${pick}</div>
      ${fields(field('到期日', 'expiry', { type: 'date', value: values.expiry, extra: html`required` }), field(`行权价 · ${values.currency}`, 'strike', { value: values.strike, mode: 'decimal', extra: settled ? html`readonly` : '' }))}
      ${fields(field('张数', 'contracts', { value: values.contracts, mode: 'numeric' }), field('每张多少股', 'multiplier', { value: values.multiplier, mode: 'decimal', extra: settled ? html`readonly` : html`placeholder="看合约说明"` }))}
      ${fields(field('成交日', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` }), field(`每股权利金 · ${values.currency}`, 'price', { value: values.price, mode: 'decimal' }))}
      <details class="more" ${more || params.id ? 'open' : ''}><summary><span class="terms">费用、汇率与整笔净额${more ? html` · 已填${more}` : ''}</span><span class="side">展开</span></summary>
        ${fields(field(`费用 · ${values.currency}`, 'fee', { value: values.fee, mode: 'decimal', extra: html`placeholder="0"` }), values.currency === 'CNY' ? field('合约代码', 'code', { value: values.code, extra: optional }) : field(`汇率 · 1 ${CURRENCY[values.currency]}兑人民币`, 'fxRate', { value: values.fxRate, mode: 'decimal' }))}
        ${fields(field(`整笔净额 · ${values.currency}`, 'net', { value: values.net, mode: 'decimal', extra: html`placeholder="扣完费用实收，选填"` }), choices('权利金', 'included', [['no', '记入现金'], ['yes', '余额里已经有了']], values.included))}
        ${values.currency === 'CNY' ? '' : field('合约代码', 'code', { value: values.code, extra: optional })}${fields(field('成交单号', 'ref', { value: values.ref, extra: optional }), field('备注', 'note', { value: values.note, extra: optional }))}</details>`;
  }
  const item = contractOf(view, params);
  const head = html`<div class="secRow">${row({ lead: mark(item.symbol, nameOf(item.symbol)), title: html`${nameOf(item.symbol)} ${RIGHT[item.right]} ${strikeOf(item, f)}`, note: html`${datedLabel(item.expiry, view.today)}到期 · 剩 ${f.shares(item.left)} 张` })}</div>`;
  if (kind === 'quote') {
    const filled = CARD_FIELDS.some(([key]) => values[`card:${key}`]);
    return html`${head}${fields(field('日期', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` }), field(`期权每股报价 · ${item.currency}`, 'price', { value: values.price, mode: 'decimal', extra: filled ? html`placeholder="按持仓卡算"` : '' }))}
      <details class="more" ${filled ? 'open' : ''}><summary><span class="terms">照券商持仓卡填，正负号照抄</span><span class="side">展开</span></summary>${pairs(CARD_FIELDS.map(([key, label]) => field(label, `card:${key}`, { value: values[`card:${key}`] ?? '', mode: 'text', extra: optional })))}</details>
      ${hint('只更新估值，不动现金。', 'plain')}`;
  }
  if (kind === 'expire') return html`${head}${fields(field('到期日', 'date', { type: 'date', value: values.date, extra: html`readonly` }), field('未行权张数', 'contracts', { value: values.contracts, mode: 'numeric' }))}`;
  if (kind === 'roll') {
    const more = [values.ref && '买回单号', values.newRef && '新开单号'].filter(Boolean).join('、');
    return html`${head}
    ${fields(field('展期日期', 'date', { type: 'date', value: values.date, extra: html`max="${item.expiry < view.today ? item.expiry : view.today}" required` }), field('张数', 'contracts', { value: values.contracts, mode: 'numeric' }))}
    <h2 class="sheetTitle">买回这张</h2>${fields(field(`每股买回价 · ${item.currency}`, 'price', { value: values.price, mode: 'decimal' }), field(`费用 · ${item.currency}`, 'fee', { value: values.fee, mode: 'decimal', extra: html`placeholder="0"` }))}
    <h2 class="sheetTitle">卖出新的</h2>${fields(field('新到期日', 'expiry', { type: 'date', value: values.expiry, extra: html`required` }), field(`行权价 · ${item.currency}`, 'strike', { value: values.strike, mode: 'decimal' }))}
    ${fields(field(`每股权利金 · ${item.currency}`, 'newPrice', { value: values.newPrice, mode: 'decimal' }), field(`费用 · ${item.currency}`, 'newFee', { value: values.newFee, mode: 'decimal', extra: html`placeholder="0"` }))}
    <details class="more" ${more || !values.fxRate && item.currency !== 'CNY' ? 'open' : ''}><summary><span class="terms">${item.currency === 'CNY' ? '' : '汇率与'}成交单号${more ? ` · 已填${more}` : ''}</span><span class="side">展开</span></summary>
      ${item.currency === 'CNY' ? '' : field(`汇率 · 1 ${CURRENCY[item.currency]}兑人民币`, 'fxRate', { value: values.fxRate, mode: 'decimal' })}${fields(field('买回成交单号', 'ref', { value: values.ref, extra: optional }), field('新开成交单号', 'newRef', { value: values.newRef, extra: optional }))}</details>`;
  }
  if (kind === 'close') return html`${head}
    ${fields(field('买回日期', 'date', { type: 'date', value: values.date, extra: html`max="${item.expiry < view.today ? item.expiry : view.today}" required` }), field('张数', 'contracts', { value: values.contracts, mode: 'numeric' }))}
    ${fields(field(`每股买回价 · ${item.currency}`, 'price', { value: values.price, mode: 'decimal' }), field(`费用 · ${item.currency}`, 'fee', { value: values.fee, mode: 'decimal', extra: html`placeholder="0"` }))}
    ${item.currency === 'CNY' ? voucher(values) : fields(field(`汇率 · 1 ${CURRENCY[item.currency]}兑人民币`, 'fxRate', { value: values.fxRate, mode: 'decimal' }), voucher(values))}`;
  const settle = settleName(item.right);
  const event = params.leg ? item.events.find((one) => one.id === params.leg) : null;
  // 一张也接得下的都列出来，张数改了不用重画
  const list = event ? [] : linkable(item, { trades: view.trades, options: view.options, contracts: 1 });
  const side = item.right === 'put' ? '买入' : '卖出';
  const fixed = event ? !event.made : Boolean(values.trade && values.trade !== 'new');
  return html`${head}
    ${list.length ? choices(`账上已有的${side}`, 'trade', [['', '选一下是不是同一笔'], ...list.map((one) => [one.id, html`${datedLabel(one.date, view.today)} · ${f.shares(one.shares)} 股 × ${priceOf(one.price, f)}`]), ['new', `都不是，另记一笔${side}`]], values.trade) : ''}
    ${fields(field(`${settle}日期`, 'date', { type: 'date', value: values.date, extra: fixed ? html`readonly` : html`max="${view.today}" required` }), field('张数', 'contracts', { value: values.contracts, mode: 'numeric' }))}
    ${item.currency === 'CNY' ? field('期权费用 · CNY', 'fee', { value: values.fee, mode: 'decimal', extra: html`placeholder="0"` }) : fields(field(`期权费用 · ${item.currency}`, 'fee', { value: values.fee, mode: 'decimal', extra: html`placeholder="0"` }), field(`汇率 · 1 ${CURRENCY[item.currency]}兑人民币`, 'fxRate', { value: values.fxRate, mode: 'decimal' }))}
    ${voucher(values)}${event && !event.made ? hint(`关联的是已经记过的${side}，日期以那一笔为准。`, 'plain') : ''}`;
}
export const optionRemoveText = (kind, params, { view }) => { const item = contractOf(view, params); if (kind === 'option') return item?.events.length ? '' : '删除这张合约'; const event = item?.events.find((one) => one.id === params.leg); return !event ? '' : event.kind !== 'assign' ? `删除这次${event.kind === 'close' ? '平仓' : '到期记录'}` : event.made ? `删除这次${settleName(item.right)}` : '取消关联，买卖留着'; };

/* 前后对照 */
export function optionRows({ cash, option: item, symbols }, { f, view }) {
  const pair = ([from, to], show) => (Math.abs(from - to) < 0.005 ? show(to) : html`${show(from)} → ${show(to)}`);
  const money = cash.before === null ? kv('现金', '没有填写余额，只记这一笔') : cash.delta ? html`${kv('现金变化', f.cash(cash.delta, PLUS))}${kv('变更后现金', f.cash(cash.after, FINE))}` : kv('现金', '不变');
  const owed = kv('期权负债', pair(item.owedCny, (value) => f.cash(value, FINE)));
  const net = item.netCny[1] === null ? '' : kv('净资产', Math.abs(item.netCny[1] - (item.netCny[0] ?? item.netCny[1])) < 0.005 ? '不变' : pair(item.netCny, (value) => f.cash(value, FINE)));
  if (item.quote) return html`${kv(item.quote.from === 'value' ? '估值 · 按整笔市值' : '估值', html`每股 ${priceOf(item.quote.price, f)}`)}${owed}${known(item.gain) ? kv('累计浮动盈亏', native(item.gain, item.currency, f, { plus: true }), f.tone(item.gain)) : ''}${net}`;
  const settle = settleName(item.right);
  const { event } = item;
  // 展期：净收付是这一天的现金，已实现是买回那几张的结果，两个数分开
  if (item.roll) {
    const { roll } = item; const amount = (value, cny) => both(value, cny, item.currency, f);
    return html`${kv('买回付出', native(roll.paid, item.currency, f))}${kv('新开收到', native(roll.received, item.currency, f))}${kv('净收付', native(roll.net, item.currency, f, { plus: true }), f.tone(roll.net))}${kv('买回的期权已实现', native(event.realized, item.currency, f, { plus: true }), f.tone(event.realized))}
      ${kv('新合约', html`${datedLabel(roll.expiry, view.today)} · ${priceOf(roll.strike, f)} · ${f.shares(roll.contracts)} 张`)}${item.right === 'put' ? kv('全部接货要付', amount(roll.due, roll.dueCny)) : html`${kv('全部交股', html`${f.shares(roll.shares)} 股`)}${coverLine(roll, f)}`}${money}${owed}${net}`;
  }
  const done = event && event.kind !== 'assign' ? html`${event.kind === 'close' ? kv('买回付出', native(event.price * event.shares + event.fee, item.currency, f)) : ''}${kv('期权已实现', native(event.realized, item.currency, f, { plus: true }), f.tone(event.realized))}` : '';
  return html`${done || (event ? html`${kv(`${settle}股数`, html`${f.shares(event.shares)} 股 × ${priceOf(item.strike, f)}`)}${symbols.map((one) => kv('持股', html`${one.shares[0] === one.shares[1] ? '' : html`${f.shares(one.shares[0])} → `}${f.shares(one.shares[1])} 股`))}`
    : html`${kv('收到权利金', both(item.received, item.receivedCny, item.currency, f))}${item.left[1] ? (item.right === 'put' ? kv('全部接货要付', both(item.due, item.dueCny, item.currency, f)) : html`${kv('全部交股', html`${f.shares(item.shares)} 股`)}${coverLine(item, f)}`) : ''}`)}
    ${money}${item.left[0] !== item.left[1] && item.left[0] ? kv('剩余', html`${f.shares(item.left[0])} → ${f.shares(item.left[1])} 张`) : ''}
    ${event && known(event.economic) ? kv(item.right === 'put' ? '算上权利金，每股合' : '算上权利金，每股收', native(event.economic, item.currency, f, { max: 4 })) : ''}${owed}${net}`;
}
/* 影响之外要说的一句。没有就给空，按别的表单的说法 */
export function optionNote({ option: item, included }, { f }) {
  if (item.twin) return hint('账上已经有一张一模一样的。真的又开了一张再存。', 'warn');
  if (item.kept) return hint('那笔买卖后来单独改过，留着不动，只去掉和期权的关联。', 'plain');
  if (included) return hint('权利金早就在余额里，现金不再加，只记下欠着的期权。', 'plain');
  if (item.event && !item.event.made && item.event.linked) return hint('只关联已经记过的那笔，不会再付一次钱。', 'plain');
  return item.event || item.quote || !item.left[1] || item.left[0] ? '' : hint(html`到期前股票市值里没有这 ${f.shares(item.shares)} 股，确认${settleName(item.right)}以后才记。`, 'plain');
}
