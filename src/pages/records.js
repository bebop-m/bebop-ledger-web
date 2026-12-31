/* 资金流水（F3）：所有动过现金的记录，加上校准和负债修订。能按种类、月份、公司筛，每一行点开就是原来那笔，
   在那里更正、删除，或接着翻这家公司、这一轮打新。汇总和筛选在 selectors/activity.js，这里只画。 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel, localTime } from '../ui/format.js';
import { badge, empty, hero, hint, inset, kv, primary, row, stat, stats, symbolIcon, tabs } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { KINDS, OPTION, OTHER, buildActivity, choicesOf, filterActivity, legId, monthOf, totalOf } from '../selectors/activity.js';
import { CURRENCY } from './shared.js';
import { titleOf } from './revisions.js';
import { RIGHT, optionTitle, settleName } from './options.js';

const PLUS = { plus: true };
const FINE = { plus: true, digits: 2 };
const PAGE = 120; // 一次先画这么多，更早的点一下再画
const monthName = (value) => (value.length === 4 ? `${value} 年` : `${value.slice(0, 4)} 年 ${Number(value.slice(5))} 月`);
const isRound = (who) => who.startsWith('ipo:');

/* 现在按什么条件看。从别的页带进来的写在 params 里，在这一页自己选的写在 ui.pick 里 */
export function conditionsOf({ params = {}, ui }) {
  const { month = '', since = '', who = '' } = { month: params.month, since: params.since, who: params.who, ...ui.pick };
  return { kind: ui.kind ?? Number(params.kind || 0), month, since, who };
}
/* 同名的新股不止一轮时，写上缴款日才分得开 */
const roundName = (round, rounds, view) => (rounds.filter((item) => item.name === round.name).length > 1 ? `${round.name}（${datedLabel(round.buyDate, view.today)}缴款）` : round.name);
const whoName = (who, { view, nameOf }) => { if (!isRound(who)) return nameOf(who); const round = view.ipoRounds.find((item) => `ipo:${item.id}` === who); return round ? roundName(round, view.ipoRounds, view) : '这一轮打新'; };

/* 每一种怎么写：标题、说明、图标。说明里的日子由外面加 */
function lineOf({ type, item, round, turn, option }, { f, nameOf, view }) {
  const deal = (price) => html`${f.shares(item.shares)} 股 × ${price}`;
  const company = () => mark(item.symbol, nameOf(item.symbol));
  if (type === 'buy' || type === 'sell') return { lead: company(), title: `${type === 'sell' ? '卖出' : '买入'} · ${nameOf(item.symbol)}`, note: html`${deal(item.currency === 'CNY' ? f.price(item.price) : html`${f.plain(item.price, { min: 2, max: 4 })} ${CURRENCY[item.currency] || item.currency}`)}${item.early ? ' · 记账前，现金不变' : ''}` };
  if (type === 'in' || type === 'out') return { lead: symbolIcon(type === 'in' ? 'incoming' : 'sell'), title: type === 'in' ? '入金' : item.use === 'living' ? '生活支出' : '出金', note: item.note };
  if (type === 'dividend') return { lead: company(), title: `股息 · ${nameOf(item.symbol)}`, note: item.late ? '税后实收 · 清仓后到账' : '税后实收' };
  if (type === 'ipoBuy') return { lead: symbolIcon('wallet'), title: `打新缴款 · ${round.name}`, note: html`${deal(f.price(item.price))}${round.isOpen ? html` · 在途 ${f.shares(round.remainingShares)} 股` : ' · 已卖完'}` };
  if (type === 'ipoSell') return { lead: symbolIcon('sell'), title: `打新卖出 · ${round.name}`, note: html`${round.sells.length > 1 ? `第 ${turn} 笔 · ` : ''}${deal(f.price(item.price))}`, valueNote: html`收益 ${f.cash(item.realizedPnlCny, PLUS)}` };
  if (type === 'optionOpen') return { lead: company(), title: `${optionTitle(item)} · ${nameOf(item.symbol)}`, note: html`收权利金 · ${f.shares(item.contracts)} 张${item.included ? ' · 余额里已有，现金不变' : ''}` };
  if (type === 'optionEvent') return { lead: mark(option.symbol, nameOf(option.symbol)), title: `${RIGHT[option.right]} ${{ close: '平仓', expire: '到期' }[item.kind] || settleName(option.right)} · ${nameOf(option.symbol)}`, note: html`${f.shares(item.contracts)} 张${item.kind === 'assign' ? ' · 期权费用' : ''}` };
  if (type === 'calibrate') return { lead: symbolIcon('check'), title: item.first ? '开始记现金' : '现金校准', note: html`余额 ${f.cash(item.amountCny)}`, valueNote: item.first ? '' : '余额调整' };
  if (type === 'debt') return { lead: symbolIcon('cash'), title: '负债修订', note: item.note, valueNote: '负债变化' };
  return { lead: symbolIcon(type === 'borrow' ? 'incoming' : 'sell'), title: type === 'borrow' ? '借入' : '归还', note: item.note || (item.toCny === null ? '' : html`负债变为 ${f.cash(item.toCny)}`), valueNote: '不算净入金', today: view.today };
}
/* 右边写现金变了多少。负债修订不动现金，写负债变了多少；第一次填余额谈不上变化，就不写 */
function valueOf({ type, item, amountCny }, f) {
  if (type === 'debt') return f.cash(item.toCny - item.fromCny, PLUS);
  if (type === 'calibrate') return amountCny === null ? '' : f.cash(amountCny, PLUS);
  return item.early || item.included || item.kind === 'expire' ? '' : f.cash(amountCny, PLUS);
}
function activityRow(entry, context) {
  const { f } = context;
  const { lead, title, note, valueNote = '' } = lineOf(entry, context);
  return row({ action: entry.action, lead, title, note: html`${Number(entry.date.slice(8))} 日${note ? html` · ${note}` : ''}`, value: valueOf(entry, f), valueNote, cls: entry.plain ? '' : f.tone(entry.amountCny) });
}

const only = ({ kind, month, since, who }) => kind || month || since || who;
/* 筛过以后，一共几笔、现金合计变了多少 */
const summary = (list, { kind }, f) => (kind === OTHER ? `${list.length} 笔 · 不算净入金` : html`${list.length} 笔 · ${kind === 2 ? '净入金' : '现金合计'} ${f.cash(totalOf(list), PLUS)}`);

export function records(context) {
  const { view, f, ui, ledger } = context;
  const all = buildActivity(view);
  const now = conditionsOf(context);
  const list = filterActivity(all, now);
  const { netInflowCny, dividendCny } = monthOf(view);
  const labels = [now.month && monthName(now.month), now.since && `${datedLabel(now.since, view.today)}以来`, now.who && whoName(now.who, context)].filter(Boolean);
  // 校准与负债不常有，有了才多一个标签
  const kinds = all.some((item) => item.kind === OPTION) || now.kind === OPTION ? [...KINDS, '期权'] : all.some((item) => item.kind === OTHER) || now.kind === OTHER ? KINDS : KINDS.slice(0, OTHER);
  const shown = ui.all ? list : list.slice(0, PAGE);
  let group = '';
  const line = (item) => {
    const month = item.date.slice(0, 7);
    const head = month === group ? '' : html`<h2 class="dateHead">${monthName(month)}</h2>`;
    group = month;
    return html`${head}${inset(activityRow(item, context))}`;
  };
  return html`${hero('当前现金 · CNY', f.hero(view.totals.cashCny), view.totals.cashCny === null ? '还没有填写现金余额' : '')}
    ${stats(stat('本月净入金', f.cash(netInflowCny, PLUS)), stat('本月已收股息', f.cash(dividendCny)), stat('打新在途', f.cash(view.totals.inTransitCny)))}
    <div class="rule">${tabs('kind', kinds, now.kind, kinds.length > OTHER ? 'snug' : '')}${labels.length ? inset(html`<button type="button" class="accentLabel" data-a="filter:clear" aria-label="清除筛选：${labels.join('，')}">${labels.join('　')}　× 清除</button>`) : ''}</div>
    ${only(now) && list.length ? html`<p class="flowSum">${summary(list, now, f)}</p>` : ''}
    ${list.length ? shown.map(line) : all.length ? empty('没有符合条件的记录', '请调整类型、月份或公司筛选。', 'receipt') : empty('还没有流水', '买卖、出入金、股息和打新都会按日期排在这里。', 'receipt', ledger ? ['记一笔', 'go:add'] : [])}
    ${list.length > shown.length ? inset(html`<button type="button" class="quiet" data-a="toggle:all">再看更早的 ${list.length - shown.length} 笔</button>`) : ''}
    ${ledger ? inset(row({ action: 'go:revisions', lead: symbolIcon('hist'), title: '修订历史', note: '更正和删除过的，都能找回来' }), 'bottom') : ''}
    ${all.length ? inset(hint('金额表示现金变化。', 'plain')) : ''}`;
}

/* 筛选弹层。只列有记录的月份、公司和新股 */
export function recordFilter(context) {
  const { view, nameOf } = context;
  const now = conditionsOf({ ...context, params: context.from });
  const { months, years, symbols, rounds } = choicesOf(buildActivity(view));
  const option = (value, text, current) => html`<option value="${value}" ${value === current ? 'selected' : ''}>${text}</option>`;
  const group = (label, items) => (items.length ? html`<optgroup label="${label}">${items}</optgroup>` : '');
  // 带进来的条件可能已经没有记录了，照样列出来
  const extra = (value, known, text) => (value && !known.includes(value) ? option(value, text(value), value) : '');
  return {
    title: '筛选流水',
    body: html`<label class="field">月份<select name="month">${option('', '全部月份', now.month)}${extra(now.month, [...months, ...years], monthName)}
        ${years.map((year) => group(`${year} 年`, [option(year, `${year} 年全年`, now.month), ...months.filter((item) => item.startsWith(year)).map((item) => option(item, monthName(item), now.month))]))}</select></label>
      <label class="field">公司<select name="who">${option('', '全部公司', now.who)}${extra(now.who, [...symbols, ...rounds.map((item) => `ipo:${item.id}`)], (value) => whoName(value, context))}
        ${group('公司', symbols.map((symbol) => option(symbol, nameOf(symbol), now.who)))}${group('打新', rounds.map((item) => option(`ipo:${item.id}`, roundName(item, rounds, view), now.who)))}</select></label>
      ${now.month || now.who || now.since ? html`<button type="button" class="quiet" data-a="filter:clear">清除筛选</button>` : ''}`,
    foot: primary('应用条件', 'filter:apply')
  };
}

/* ── 一笔记录的来龙去脉 ── */
/* 记下以后又改过的，能看每次改了什么 */
const trailOf = (ledger, family, id) => (ledger ? ledger.revisions().filter((item) => item.family === family && !(item.lead && !['trades', 'options'].includes(family)) && (family === 'account' ? item.id === id || item.origin === id : family === 'ipoRounds' ? `${item.recordId}|${item.leg || ''}` === id : item.recordId === id || (family === 'yearlyManual' && item.others.some((one) => one.family === family && one.id === id)))) : []);
export function trailRow({ ledger }, family, id) {
  const list = trailOf(ledger, family, id);
  const count = ['add', 'confirm', 'liability', 'calibrate'].includes(list[0]?.action) ? list.length - 1 : list.length;
  if (count < 1) return '';
  return row({ action: list.length === 1 ? `sheet:revision:${list[0].id}` : `sheet:trail:${family}|${id}`, lead: symbolIcon('hist'), title: '修订记录', note: `${count} 次改动` });
}
export function trail({ ledger, nameOf, params }) {
  const at = params.id.indexOf('|');
  const list = trailOf(ledger, params.id.slice(0, at), params.id.slice(at + 1));
  return { title: '修订记录', tall: list.length > 6, body: list.length ? [...list].reverse().map((item) => { const { date, time } = localTime(item.at); return row({ action: `sheet:revision:${item.id}`, title: titleOf(item, ledger, nameOf), note: `${dayLabel(date)} ${time}`, side: ledger.isUndone(item) ? badge('已撤销') : '' }); }) : empty('没有改动过', '', 'hist') };
}

/* 打新里的一笔：缴款，或某一次卖出。写明是第几笔、卖完还剩多少 */
export function ipoLeg(context) {
  const { view, f, params, ledger } = context;
  const round = view.ipoRounds.find((item) => legId(item) === params.id || item.sells.some((sell) => legId(item, sell) === params.id));
  if (!round) return { title: '打新', body: empty('没有找到这笔记录', '它可能已经删掉了。', 'clock') };
  const index = round.sells.findIndex((sell) => legId(round, sell) === params.id);
  const sell = round.sells[index];
  const on = (date) => datedLabel(date, view.today);
  const whole = row({ action: `sheet:round:${round.id}`, lead: symbolIcon('clock'), title: round.name, note: `${on(round.buyDate)}缴款 · ${round.sells.length ? `卖出 ${round.sells.length} 笔` : '还没卖出'}` });
  const foot = ledger ? primary('更正', `form:open:ipo:edit:${round.id}${sell ? `:${sell.id}` : ''}`) : '';
  if (!sell) {
    return { title: '打新缴款', body: html`${whole}${kv('缴款日期', on(round.buyDate))}${kv('中签数量', html`${f.shares(round.shares)} 股`)}${kv('发行价', f.price(round.price))}${round.feeCny ? kv('缴款费用', f.cash(round.feeCny, { digits: 2 })) : ''}${kv('现金变化', f.cash(-round.costCny, FINE))}
      ${kv('剩余在途成本', f.cash(round.remainingCostCny, { digits: 2 }))}${round.note ? kv('备注', round.note) : ''}${trailRow(context, 'ipoRounds', params.id)}`, foot };
  }
  const left = Number((round.shares - round.sells.slice(0, index + 1).reduce((total, item) => total + item.shares, 0)).toFixed(6));
  return { title: '打新卖出', body: html`${whole}${round.sells.length > 1 ? kv('第几笔', `第 ${index + 1} 笔，共 ${round.sells.length} 笔`) : ''}${kv('卖出日期', on(sell.date))}${kv('股数', html`${f.shares(sell.shares)} 股`)}${kv('成交价', f.price(sell.price))}${sell.feeCny ? kv('费用', f.cash(sell.feeCny, { digits: 2 })) : ''}
    ${kv('现金变化', f.cash(sell.netCny, FINE))}${kv('这笔成本', f.cash(sell.costCny, { digits: 2 }))}${kv('这笔收益', f.cash(sell.realizedPnlCny, FINE), f.tone(sell.realizedPnlCny))}${kv('卖出后剩余', left ? html`${f.shares(left)} 股` : '卖完了')}${trailRow(context, 'ipoRounds', params.id)}`, foot };
}

/* 借入、归还，或只改负债 */
export function debt(context) {
  const { view, f, params, ledger } = context;
  const list = view.adjustments.debts;
  const item = list.find((one) => one.id === params.id);
  if (!item) return { title: '负债', body: empty('没有找到这次修订', '它可能已经撤销了。', 'cash') };
  const loan = item.cashCny !== null;
  const last = list.find((one) => one.latest);
  return {
    title: !loan ? '负债修订' : item.cashCny < 0 ? '归还' : '借入',
    body: html`${kv('日期', datedLabel(item.date, view.today))}${item.toCny === null ? '' : kv('负债', html`${f.cash(item.fromCny, { digits: 2 })} → ${f.cash(item.toCny, { digits: 2 })}`)}${kv('现金变化', loan ? f.cash(item.cashCny, FINE) : '不变')}${kv('净入金', '不变')}${item.note ? kv('备注', item.note) : ''}
      ${item.toCny === null ? '' : trailRow(context, 'account', item.id)}
      ${item.editable || !last || last.id === item.id ? '' : row({ action: `sheet:debt:${last.id}`, lead: symbolIcon('cash'), title: '后来又改过负债', note: '从最近的一次改起' })}`,
    foot: ledger && item.editable ? primary('更正', `form:open:cash:liability:${item.id}`) : ''
  };
}

export function calibration(context) {
  const { view, f, params, ledger } = context;
  const item = view.adjustments.calibrations.find((one) => one.id === params.id);
  if (!item) return { title: '现金校准', body: empty('没有找到这次校准', '它可能已经撤销了。', 'cash') };
  return {
    title: item.first ? '开始记现金' : '现金校准',
    body: html`${kv('日期', datedLabel(item.date, view.today))}${kv('填写的余额', f.cash(item.amountCny, { digits: 2 }))}${item.deltaCny === null ? '' : kv('余额调整', item.deltaCny ? f.cash(item.deltaCny, FINE) : '和账上一致')}${kv('净入金', '不变')}${item.note ? kv('备注', item.note) : ''}
      ${row({ action: `sheet:revision:${item.id}`, lead: symbolIcon('hist'), title: '修订记录', note: '变更前后的数值' })}
      ${ledger?.canUndo(item.id) ? html`<button type="button" class="danger" data-a="undo:${item.id}">撤销这次校准</button>` : ''}`,
    foot: ledger && item.latest ? primary('重新校准', 'form:open:cash:calibrate') : ''
  };
}

/* 修订历史里的一条，说的是现在账上的哪一笔。已经删掉的给空 */
export function sourceOf({ family, recordId, leg, id, origin }, view, payoutId) {
  if (family === 'trades') return view.trades.some((item) => item.id === recordId) ? `sheet:trade:${recordId}` : '';
  if (family === 'yearlyManual') return view.returns.years.some((item) => String(item.year) === recordId) ? `annual:${recordId}` : '';
  if (family === 'cashFlows') return view.cashFlows.some((item) => item.id === recordId) ? `sheet:flow:${recordId}` : '';
  if (family === 'holdings') return view.holdings.some((item) => item.symbol === recordId) ? `company:${recordId}` : '';
  if (family === 'dividendLedger') { const found = [...view.receipts, ...view.dividends.items].find((item) => item.sourceId && payoutId(item.sourceId) === recordId); return found ? `sheet:payout:${found.sourceId}` : ''; }
  if (family === 'ipoRounds') {
    const round = view.ipoRounds.find((item) => item.id === recordId);
    const sell = leg && round?.sells.find((item) => item.id === leg);
    // 说的是某一次卖出，那次已经删掉的，不拿缴款顶替
    return !round || (leg && !sell) ? '' : `sheet:ipoLeg:${legId(round, sell)}`;
  }
  if (family === 'options') { const found = view.options.find((item) => item.id === recordId); const event = leg && found?.events.find((item) => item.id === leg); return !found || (leg && !event) ? '' : event ? `sheet:optionLeg:${legId(found, event)}` : `sheet:option:${found.id}`; }
  if (family === 'decisions') return (view.decisions || []).some((item) => item.id === recordId) ? `sheet:decision:${recordId}` : '';
  if (family === 'investModels') return (view.models || []).some((item) => item.id === recordId) ? `sheet:model:${recordId}` : '';
  const { calibrations, debts } = view.adjustments;
  const own = [id, origin];
  return calibrations.some((item) => own.includes(item.id)) ? `sheet:calibration:${calibrations.find((item) => own.includes(item.id)).id}` : debts.some((item) => own.includes(item.id)) ? `sheet:debt:${debts.find((item) => own.includes(item.id)).id}` : '';
}
