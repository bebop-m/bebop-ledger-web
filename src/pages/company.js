/* 公司档案与公司资料库（D1）。企业经营与排行在 business.js（D2） */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { badge, block, empty, hero, hint, inset, kv, primary, row, section, segments, stat, stats, symbolIcon, tabs } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { mark } from '../ui/marks.js';
import { companyIndex, companyProfile } from '../selectors/company.js';
import { dateOf } from '../selectors/dividends.js';
import { businessTab, perShareChart, rankable, ranking } from './business.js';
import { storyRow, whyRows } from './decisions.js';
import { BUCKET_NAMES } from './dividends.js';
import { companyOptions } from './options.js';
import { trailRow } from './records.js';
import { linkOf } from '../selectors/options.js';
import { legId } from '../selectors/activity.js';
import { CURRENCY, DIVIDEND_STATUS, code } from './shared.js';

const bucketName = (bucket) => BUCKET_NAMES[bucket === 'income' ? 2 : 1];
const monthLabel = (date) => (date ? `${date.slice(0, 4)} 年 ${Number(date.slice(5, 7))} 月` : '');
const fullDate = (date) => `${date.slice(0, 4)} 年 ${dayLabel(date)}`;
/* 一股成本都不知道。这时买卖盈亏无从谈起，页面只讲知道的：市值与股息 */
const blind = ({ holding }) => holding.averageCostCny === null && holding.knownAverageCostCny === null;
const RECENT = 4;

/* 时间线上的一行。成交写现金变化，股息写实收，到了派付日还没确认的照台账标出来 */
function eventRow(item, { f, view }, { year = false } = {}) {
  const on = year ? datedLabel(item.date, view.today) : dayLabel(item.date);
  if (item.kind === 'opening') return row({ lead: symbolIcon('incoming'), title: '期初持仓', note: item.date ? `${on} · 开始记账时已有` : '开始记账时已有', value: html`${f.shares(item.shares)} 股` });
  if (item.kind === 'trade') return row({ action: `sheet:trade:${item.id}`, lead: symbolIcon(item.side === 'sell' ? 'sell' : 'buy'), title: item.label, note: html`${on} · ${f.shares(item.shares)} 股 × ${f.plain(item.price, { min: 2, max: 3 })}`, value: f.cash(item.cashImpactCny, { plus: true }), valueNote: '现金变化' });
  const due = item.kind === 'payout';
  return row({ action: `sheet:payout:${item.sourceId}`, lead: symbolIcon('div'), title: item.late ? '清仓后到账' : due ? '股息' : '股息到账', note: html`${on}${item.shares ? html` · 登记 ${f.shares(item.shares)} 股` : ''}`, side: due ? badge(...DIVIDEND_STATUS.due) : '', value: f.cash(due ? item.netCny : item.amountCny, { plus: !due }) });
}
const timeline = (profile, context) => profile.years.map(({ year, items }, index) => block(`${year ? `${year} 年记录` : '更早的记录'}`, items.map((item) => eventRow(item, context)), !index && profile.held && context.ledger ? { side: '记交易', action: `form:open:trade:buy:${profile.symbol}` } : { side: `${items.length} 条` }));

/* 同一家公司的钱，在流水里按月看 */
const flowsRow = ({ symbol, trades, receivedCny }) => (trades.length || receivedCny ? inset(row({ action: `records:who=${symbol}`, lead: symbolIcon('receipt'), title: '在资金流水里看', note: '只看这家公司的买卖和股息' }), 'bottom') : '');

/* 三项各占多少。隐藏金额时只留空轨，长短也会说出多少 */
function parts({ unrealizedCny, realizedCny, receivedCny, held }, f) {
  const list = [...(held ? [['浮动盈亏', unrealizedCny]] : []), ['已实现盈亏', realizedCny], ['累计实收股息', receivedCny]].filter(([, value]) => value !== null);
  const most = Math.max(...list.map(([, value]) => Math.abs(value ?? 0)));
  return list.map(([label, value]) => html`<div class="contrib"><span>${label}</span><span class="meter" aria-hidden="true">${f.hidden || !value ? '' : html`<i class="${value < 0 ? 'fall' : 'part0'}" style="width:${(Math.abs(value) / most * 100).toFixed(2)}%"></i>`}</span><b class="${value < 0 ? f.tone(value) : ''}">${f.cash(value, { plus: true })}</b></div>`);
}

/* 补记的更早买卖和期初持股对不上时，说清差在哪 */
const gapText = (gap, f) => (gap ? html`补记的更早买卖合计 ${f.shares(gap.recorded)} 股，和开始记账时的 ${f.shares(gap.opening)} 股对不上，补齐后会自动算出成本。` : '');
/* 成本只知道一部分时，说清知道多少、少的是哪些。全都知道就不占地方 */
function coverage(profile, { f, ledger }) {
  const { holding, opening, soldUnknown, start, gap, symbol } = profile;
  if (holding.averageCostCny !== null) return '';
  const add = ledger && start.unknown > 0 ? primary('补录期初成本', `edit:holding:${symbol}`) : '';
  if (blind(profile)) return add ? html`<section class="rule">${section('成本记录')}<div class="inset bottom">${hint(`填一个每股成本，就能看到这只的盈亏和成本股息率。${gapText(gap, f)}`, 'plain')}${add}</div></section>` : '';
  const { shares, knownCostShares } = holding;
  const missing = Math.max(0, shares - knownCostShares);
  return html`<section class="rule">${section('成本记录')}<div class="inset bottom"><div class="coverHead"><span>已知成本</span><b>${f.shares(knownCostShares)} / ${f.shares(shares)} 股</b></div>
    <span class="meter wide" aria-hidden="true">${f.hidden || !knownCostShares ? '' : html`<i class="part0" style="width:${(knownCostShares / shares * 100).toFixed(2)}%"></i>`}</span>
    ${hint(html`${opening > 0 ? '开始记账时已有的' : '其余'} ${f.shares(missing)} 股没有买入成本，不算进盈亏。${soldUnknown ? '卖掉的股份也有一部分是这样。' : ''}${gapText(gap, f)}`, 'plain')}${add}</div></section>`;
}

function returns(profile, context) {
  const { f } = context;
  const { holding, complete, returnCny, knownCny } = profile;
  const recent = profile.events.filter((item) => item.kind !== 'opening').slice(0, RECENT);
  const cost = holding.averageCostCny !== null && holding.dividendPerShareCny !== null ? holding.dividendPerShareCny / holding.averageCostCny : null;
  const amount = complete ? returnCny : knownCny;
  const unknown = blind(profile);
  return html`<div class="inset returns"><button type="button" class="returnHead" data-a="sheet:returnInfo"><h2>${complete ? '累计总回报' : unknown ? '累计实收股息' : '已知回报'} ${icon('info', 15)}</h2><b class="${f.tone(amount)}">${f.cash(amount, { plus: true })}</b></button>${unknown ? html`<p class="cap">没有买入成本，这里只算股息，不算买卖盈亏。</p>` : parts(profile, f)}</div>
    ${coverage(profile, context)}
    <section class="rule">${section('股息概况', { side: '股息记录', action: 'ui:tab:1' })}<div class="stats inset bottom">${stat('当前股息率', f.percent(holding.yieldRate))}${stat(...(cost === null ? ['近 12 个月每股', f.price(holding.dividendPerShareCny)] : ['成本股息率', f.percent(cost)]))}${stat('年化股息', f.cash(holding.annualDividendCny, { digits: 0 }))}</div></section>
    ${recent.length ? block('近期记录', recent.map((item) => eventRow(item, context, { year: true })), { side: '交易记录', action: 'ui:tab:2' }) : ''}${storyRow(profile.symbol, context)}`;
}

/* 钱到了、列表里却没有的，从这里补 */
const missed = ({ symbol }, { ledger }) => (ledger ? html`<section class="rule">${inset(row({ action: `form:open:payout:${symbol}`, lead: symbolIcon('incoming'), title: '补录派息', note: '钱到了，上面还没有的' }), 'bottom')}</section>` : '');
function dividendTab(profile, context) {
  const { f, view } = context;
  const { holding, waiting, receivedCny, receiptYears } = profile;
  const cost = holding.averageCostCny !== null && holding.dividendPerShareCny !== null ? holding.dividendPerShareCny / holding.averageCostCny : null;
  const wait = (item) => { const [text, cls, verb] = DIVIDEND_STATUS[item.status]; return row({ action: `sheet:payout:${item.sourceId}`, lead: symbolIcon('div'), title: datedLabel(dateOf(item), view.today), note: verb, side: badge(text, cls), value: f.cash(item.netCny) }); };
  return html`<div class="pairs">${stat('累计到账', f.cash(receivedCny))}${stat('股息率', f.percent(holding.yieldRate))}${stat('近 12 个月每股', f.price(holding.dividendPerShareCny))}${stat(...(cost === null ? ['年化股息', f.cash(holding.annualDividendCny, { digits: 0 })] : ['成本股息率', f.percent(cost)]))}</div>
    ${perShareChart(profile.perShare, f)}
    ${waiting.length ? block('还没到账', waiting.map(wait), { side: f.cash(profile.waitingCny) }) : ''}
    ${receiptYears.map(({ year, items, amountCny }) => block(`${year} 年实收`, items.map((item) => eventRow({ kind: 'receipt', ...item }, context)), { side: f.cash(amountCny) }))}
    ${waiting.length || receiptYears.length ? '' : html`<section class="rule">${empty('还没有收到过股息', '', 'div')}</section>`}
    ${missed(profile, context)}`;
}

/* 已清仓：先看这家公司一共带来多少，再看经过。没有成本时算不出总回报，改以实收股息打头 */
function closedPage(profile, context) {
  const { f, view, ui, ledger } = context;
  const { complete, returnCny, realizedCny, receivedCny, lateCny, trades, opening, closed } = profile;
  const soldCny = trades.filter((item) => item.side === 'sell').reduce((sum, item) => sum + item.cashImpactCny, 0);
  const since = opening > 0 ? '记账前已持有' : `${monthLabel(trades[0]?.date)}买入`;
  return html`<div class="hero ${complete ? f.tone(returnCny) : ''}"><div class="cap">已清仓 · ${complete ? '持有期间总回报' : '累计实收股息'}</div>${f.hero(complete ? returnCny : receivedCny)}<div class="subline">${closed ? `${since} · ${fullDate(closed.closedOn)}清仓` : ''}</div></div>
    <button type="button" class="stats totline" data-a="sheet:returnInfo">${[complete ? ['已实现盈亏', f.cash(realizedCny, { plus: true }), f.tone(realizedCny)] : ['卖出收回', f.cash(soldCny), ''], ['累计实收股息', f.cash(receivedCny), ''], ...(lateCny ? [['其中清仓后', f.cash(lateCny), '']] : [])].map(([label, value, cls]) => html`<span class="stat"><span>${label}</span><b class="${cls}">${value}</b></span>`)}</button>
    ${complete ? '' : html`<p class="rangeNote">开始记账时已有的 ${f.shares(opening)} 股没有买入成本，算不出总回报。${ledger ? html`<button type="button" class="textBtn" data-a="edit:holding:${profile.symbol}">补录</button>` : ''}</p>`}
    ${ledger ? inset(html`${primary('再次买入', `form:open:trade:buy:${profile.symbol}`)}${hint('重新持有后，之前的记录会保留在同一份档案中。', 'plain')}`, 'bottom') : ''}
    ${view.business.companies[profile.symbol] ? html`<div class="rule">${tabs('tab', ['持有经过', '企业经营'], ui.tab ?? 0, 'fluid flat')}</div>` : ''}
    ${ui.tab === 1 ? businessTab(profile.symbol, context) : html`${companyOptions(profile.symbol, context)}${timeline(profile, context)}${missed(profile, context)}${storyRow(profile.symbol, context)}${flowsRow(profile)}`}`;
}

/* 收录了但没有买过的公司：先看价格和股息率，再看经营 */
function watched(item, context) {
  const { f } = context;
  const { currency, price } = item;
  return html`${hero('现价 · CNY', f.hero(item.priceCny), price === null ? '暂无报价' : currency === 'CNY' ? '' : html`${f.plain(price, { min: 2, max: 3 })} ${CURRENCY[currency]}`)}
    ${stats(...[['股息率', item.yieldRate === null ? null : f.percent(item.yieldRate)], ['市盈率', item.loss ? '亏损' : item.pe === null ? null : html`${f.plain(item.pe, { min: 1, max: 1 })} 倍`]].filter(([, value]) => value !== null).map(([label, value]) => stat(label, value)))}
    ${businessTab(item.symbol, context)}${storyRow(item.symbol, context)}`;
}

export function company(context) {
  const { view, f, ui, params } = context;
  const profile = companyProfile(view, params.symbol);
  if (!profile) return view.business.companies[params.symbol] ? watched(view.business.companies[params.symbol], context) : empty('账本里没有这家公司', '它可能属于另一份账本。');
  if (!profile.held) return closedPage(profile, context);
  const { holding } = profile;
  const pnl = holding.unrealizedPnlCny ?? holding.knownUnrealizedPnlCny;
  const part = holding.averageCostCny === null;
  const base = (holding.averageCostCny ?? holding.knownAverageCostCny) * (part ? holding.knownCostShares : holding.shares);
  const weight = view.totals.netCny > 0 ? holding.netAssetWeight : null;
  const under = pnl === null ? (weight === null ? bucketName(holding.bucket) : html`占净资产 <b>${f.percent(weight)}</b>`)
    : html`${part ? html`${f.shares(holding.knownCostShares)} 股浮动盈亏` : '浮动盈亏'} <b class="${f.tone(pnl)}">${f.cash(pnl, { plus: true })}</b>${base > 0 ? html`<b class="${f.tone(pnl)}">${f.percent(pnl / base, { plus: true })}</b>` : ''}`;
  const add = context.ledger ? html`<button type="button" class="readonly" data-a="form:open:trade:buy:${profile.symbol}"><span>＋ 记交易</span></button>` : '';
  return html`${hero('持仓市值 · CNY', html`<div class="moneyLine">${f.hero(holding.marketValueCny)}${add}</div>`, holding.price === null ? '暂无报价' : under)}
    ${stats(stat('持有股数', f.shares(holding.shares)), stat('现价', f.price(holding.priceCny)), blind(profile) ? stat('股息率', f.percent(holding.yieldRate)) : stat(part ? '已知成本' : '每股成本', f.price(holding.averageCostCny ?? holding.knownAverageCostCny)))}
    ${holding.currency !== 'CNY' && holding.price !== null ? html`<p class="rangeNote">现价 ${f.plain(holding.price, { min: 2, max: 3 })} ${CURRENCY[holding.currency]}，按汇率 ${f.rate(holding.fxRate)} 折算</p>` : ''}
    <div class="rule">${tabs('tab', ['我的回报', '股息记录', '交易记录', '企业经营'], ui.tab ?? 0, 'fluid flat')}</div>
    ${[returns, dividendTab, (own, all) => html`${companyOptions(own.symbol, all)}${timeline(own, all)}${flowsRow(own)}`, (item, own) => businessTab(item.symbol, own)][ui.tab ?? 0](profile, context)}`;
}

/* 企业经营是第几个标签：持有的四个，清仓的两个，没买过的不分标签 */
export const businessTabOf = (view, symbol) => { const profile = companyProfile(view, symbol); return !profile ? 0 : profile.held ? 3 : 1; };

const LIBRARY = ['全部公司', '公司排行', '已清仓'];
export function fundamentals(context) {
  const { view, f, ui, nameOf } = context;
  const { active, closed, others } = companyIndex(view);
  const tab = ui.tab ?? 0;
  const scope = ['', 'core', 'income'][ui.scope ?? 0];
  const inScope = (item) => !scope || (item.bucket === 'income' ? 'income' : 'core') === scope;
  const lead = (symbol) => mark(symbol, nameOf(symbol));
  const gone = (item) => row({ action: `company:${item.symbol}`, lead: lead(item.symbol), title: nameOf(item.symbol), note: `${code(item.symbol)} · ${monthLabel(item.closedOn)}清仓`, value: item.totalReturnCny === null ? f.cash(item.receivedCny) : f.cash(item.totalReturnCny, { plus: true }), valueNote: item.totalReturnCny === null ? '实收股息' : '总回报', cls: item.totalReturnCny === null ? '' : f.tone(item.totalReturnCny) });
  // 收录了、没有买过的公司，买之前也能先看看
  const known = new Set([...active, ...closed].map((item) => item.symbol).concat(others));
  const rest = Object.values(view.business.companies).filter((item) => !known.has(item.symbol));
  if (!active.length && !closed.length && !others.length && !rest.length) return empty('还没有公司', '买入过的公司都会留在这里。');
  const head = tabs('tab', LIBRARY, tab, 'fluid flat');
  if (tab === 2) return html`${head}${closed.length ? inset(html`${closed.map(gone)}${hint('清仓后，买卖记录和晚到的股息都还在这里。', 'plain')}`) : empty('没有已清仓的公司', '卖完的公司会留在这里。', 'hist')}`;

  const tools = html`<div class="toolsLine">${segments('scope', BUCKET_NAMES, ui.scope ?? 0)}<button type="button" class="swap" data-a="go:reports">财报日程 ${icon('right', 15)}</button></div>`;
  if (tab === 1) {
    const items = rankable(view).filter((item) => !scope || item.bucket === scope);
    return html`${head}${tools}${ranking(items, context)}`;
  }
  const list = [...active.filter(inScope).map((item) => row({ action: `company:${item.symbol}`, lead: lead(item.symbol), title: nameOf(item.symbol), note: `${code(item.symbol)} · ${bucketName(item.bucket)}`, value: f.percent(item.yieldRate), valueNote: '股息率' })), ...closed.filter(inScope).map(gone), ...(scope ? [] : others.map((symbol) => row({ action: `company:${symbol}`, lead: lead(symbol), title: nameOf(symbol), note: code(symbol) })))];
  const unheld = scope ? [] : rest.map((item) => row({ action: `company:${item.symbol}`, lead: lead(item.symbol), title: nameOf(item.symbol), note: code(item.symbol), value: f.percent(item.yieldRate), valueNote: '股息率' }));
  return html`${head}${tools}${list.length ? inset(list) : unheld.length ? '' : empty('这个仓位还没有公司')}${unheld.length ? block('未持有', unheld, { side: `${unheld.length} 家` }) : ''}`;
}

/* 顶栏里公司名下面的一行 */
export function companyCaption(view, symbol) {
  const profile = companyProfile(view, symbol);
  return profile ? `${code(symbol)} · ${profile.held ? bucketName(profile.bucket) : '已清仓'}` : `${code(symbol)} · 未持有`;
}

/* ── 弹层 ── */
export function returnInfo({ view, f, from }) {
  const profile = companyProfile(view, from.symbol);
  if (!profile) return { title: '总回报', body: empty('没有这家公司') };
  const { held, holding, complete, returnCny, knownCny, unrealizedCny, realizedCny, receivedCny, lateCny } = profile;
  const plus = { plus: true, digits: 2 };
  return { title: complete ? '累计总回报' : '已知回报', body: html`${held ? kv(holding.unrealizedPnlCny === null && unrealizedCny !== null ? '浮动盈亏 · 已知成本部分' : '浮动盈亏', f.cash(unrealizedCny, plus)) : ''}${kv(realizedCny !== null && !complete && profile.soldUnknown ? '已实现盈亏 · 已知成本部分' : '已实现盈亏', f.cash(realizedCny, plus))}${kv('累计实收股息', f.cash(receivedCny, plus))}${kv(complete ? '合计' : '已知合计', f.cash(complete ? returnCny : knownCny, plus), f.tone(complete ? returnCny : knownCny))}
    ${lateCny ? hint(html`实收股息里有 ${f.cash(lateCny)} 是清仓后到账的，已经算在里面，不再另加。`, 'plain') : ''}${hint(`交易费用已计入成本和卖出金额。${complete ? '' : '没有买入成本的股份只算股息，不算买卖盈亏。'}`, 'plain')}` };
}

export function trade(context) {
  const { view, f, nameOf, params, from, ledger } = context;
  const found = view.trades.find((item) => item.id === params.id);
  if (!found) return { title: '交易', body: empty('没有找到这笔交易', '它可能属于另一份账本。', 'receipt') };
  const item = companyProfile(view, found.symbol).trades.find((entry) => entry.id === found.id);
  const foreign = item.currency !== 'CNY';
  const link = linkOf(view.options, item.id);
  return { title: item.label, body: html`${from?.symbol === item.symbol ? '' : row({ action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${code(item.symbol)} · 公司档案` })}
    ${kv('成交日期', datedLabel(item.date, view.today))}${kv('股数', html`${f.shares(item.shares)} 股`)}${kv('每股价格', foreign ? html`${f.plain(item.price, { min: 2, max: 4 })} ${CURRENCY[item.currency] || item.currency}` : f.price(item.price))}${foreign ? kv('当时汇率', f.rate(item.fxRate)) : ''}${kv('交易费用', f.cash(item.feeCny))}${kv('现金变化', f.cash(item.cashImpactCny, { plus: true, digits: 2 }))}${item.side === 'sell' ? kv('已实现盈亏', f.cash(item.profitCny, { plus: true, digits: 2 }), f.tone(item.profitCny)) : ''}
    ${item.side === 'sell' && item.profitCny === null ? hint('卖出的股份在开始记账时就有，没有买入成本，算不出这笔盈亏。', 'plain') : ''}${link ? row({ action: `sheet:optionLeg:${legId(link.option, link.event)}`, lead: symbolIcon('receipt'), title: `${link.option.right === 'put' ? 'Put 接货' : 'Call 交股'}`, note: `${datedLabel(link.option.expiry, view.today)}到期的那张期权` }) : ''}${whyRows(context, 'trades', item.id, item.date)}${trailRow(context, 'trades', item.id)}`, foot: ledger ? primary('更正', `edit:trade:${item.id}`) : '' };
}
