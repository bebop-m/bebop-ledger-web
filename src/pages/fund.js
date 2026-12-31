/* 打新与资金管理（F2）：在途轮次、缴款和分批卖出的表单，校准现金与负债的表单，以及它们的试算结果怎么写。
   填写、保存的过程和别的表单一样，在 forms.js 里。 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { block, empty, field, fields, hero, hint, inset, kv, primary, row, stat, stats, symbolIcon } from '../ui/components.js';
import { arrivedBy, waitingBy } from '../selectors/dividends.js';

const PLUS = { plus: true, digits: 2 };
const numeric = (value) => (value === null || value === undefined ? '' : String(value));
export const choices = (label, name, list, current) => html`<label class="field">${label}<select name="${name}">${list.map(([value, text]) => html`<option value="${value}" ${value === current ? 'selected' : ''}>${text}</option>`)}</select></label>`;
/* 切到同一页的另一张表单，不留在返回的路上 */
const swaps = (list, current) => html`<div class="tabs fluid" role="group" aria-label="记什么">${list.map(([action, text, key]) => html`<button type="button" data-a="${action}" aria-pressed="${key === current ? 'true' : 'false'}">${text}</button>`)}</div>`;

/* ── 打新 ── */
export const ipoTabs = (current) => swaps([['form:swap:ipo', '在途轮次', 'rounds'], ['form:swap:ipo:buy', '新增缴款', 'buy'], ['form:swap:ipo:sell', '分批卖出', 'sell']], current);
/* 先上市的多半先卖，按缴款日从早到晚排 */
const openRounds = (view) => view.ipoRounds.filter((item) => item.isOpen).sort((left, right) => (`${left.buyDate}|${left.id}` < `${right.buyDate}|${right.id}` ? -1 : 1));
const roundOf = (view, id) => view.ipoRounds.find((item) => item.id === id);

function lines(round, { f, view }) {
  const on = (date) => dayLabel(date, view.today);
  return html`${[...round.sells].reverse().map((item) => row({ action: `form:open:ipo:edit:${round.id}:${item.id}`, lead: symbolIcon('sell'), title: html`卖出 ${f.shares(item.shares)} 股`, note: html`${on(item.date)} · 收益 ${f.cash(item.realizedPnlCny, PLUS)}`, value: f.cash(item.netCny, PLUS) }))}
    ${row({ action: `form:open:ipo:edit:${round.id}`, lead: symbolIcon('cash'), title: '新股缴款', note: `${on(round.buyDate)} · 转入在途成本`, value: f.cash(-round.costCny, PLUS) })}`;
}
const factsOf = (item, { f, view }) => html`${kv('缴款日期', datedLabel(item.buyDate, view.today))}${kv('中签数量', html`${f.shares(item.shares)} 股`)}${kv('发行价', f.price(item.price))}${item.feeCny ? kv('缴款费用', f.cash(item.feeCny, { digits: 2 })) : ''}`;

export function rounds(context) {
  const { view, f } = context;
  if (!view.ipoRounds.length) return html`${ipoTabs('rounds')}${empty('还没有打新', '中签缴款后记一笔，卖出时会自动算出收益。', 'clock', ['新增缴款', 'form:swap:ipo:buy'])}`;
  const open = openRounds(view);
  const closed = view.ipoRounds.filter((item) => !item.isOpen);
  const year = view.today.slice(0, 4);
  const sum = (list) => list.reduce((total, item) => total + item.realizedPnlCny, 0);
  const [all, now] = [sum(view.ipoRounds), sum(view.ipoRounds.flatMap((item) => item.sells).filter((item) => item.date.startsWith(year)))];
  const [only] = open;
  return html`${ipoTabs('rounds')}
    ${hero(open.length ? `在途成本 · ${open.length} 轮` : '在途成本', f.hero(view.totals.inTransitCny))}
    ${open.length === 1 ? stats(stat('剩余股数', f.shares(only.remainingShares)), stat('单股成本', f.price(only.costCny / only.shares)), stat('已实现收益', f.cash(only.realizedPnlCny, PLUS), f.tone(only.realizedPnlCny)))
    : stats(stat('今年已实现', f.cash(now, PLUS), f.tone(now)), stat('累计已实现', f.cash(all, PLUS), f.tone(all)))}
    ${open.map((item) => html`${block(item.name, html`${factsOf(item, context)}${kv('已卖出', html`${f.shares(item.soldShares)} 股`)}${open.length > 1 ? html`${kv('剩余成本', f.cash(item.remainingCostCny, { digits: 2 }))}${item.soldShares ? kv('已实现收益', f.cash(item.realizedPnlCny, PLUS), f.tone(item.realizedPnlCny)) : ''}` : ''}
      <div class="roundAct">${primary('记录分批卖出', `form:swap:ipo:sell:${item.id}`)}</div>`)}${block(open.length > 1 ? `${item.name}的记录` : '轮次记录', lines(item, context))}`)}
    ${closed.length ? block('已卖完', closed.map((item) => row({ action: `sheet:round:${item.id}`, lead: symbolIcon('check'), title: item.name, note: html`${datedLabel(item.sells.at(-1)?.date || item.buyDate, view.today)}卖完 · ${f.shares(item.shares)} 股`, value: f.cash(item.realizedPnlCny, PLUS), cls: f.tone(item.realizedPnlCny) }))) : ''}`;
}
/* 已经卖完的一轮 */
export function round(context) {
  const { view, f, params } = context;
  const item = roundOf(view, params.id);
  if (!item) return { title: '打新', body: empty('没有找到这一轮', '它可能已经删掉了。', 'clock') };
  return { title: item.name, tall: item.sells.length > 2, body: html`${factsOf(item, context)}${kv('已实现收益', f.cash(item.realizedPnlCny, PLUS), f.tone(item.realizedPnlCny))}<h2 class="sheetTitle">记录</h2>${lines(item, context)}` };
}

export function ipoValues(kind, params, touched, { view, ledger }) {
  const raw = params.id ? ledger.find('ipoRounds', params.id) : null;
  if (kind === 'ipo') {
    return { name: raw?.name ?? '', date: raw?.buyDate || view.today, shares: numeric(raw?.shares), price: numeric(raw?.costPerShare), feeCny: numeric(raw?.feeCny), note: raw?.note || '', ...touched };
  }
  const item = params.leg && roundOf(view, params.id)?.sells.find((sell) => sell.id === params.leg);
  if (item) return { round: params.id, date: item.date, shares: numeric(item.shares), price: numeric(item.price), feeCny: numeric(item.feeCny), ...touched };
  const list = openRounds(view);
  const chosen = [touched.round, params.round].find((id) => list.some((one) => one.id === id)) || list[0]?.id || '';
  return { date: view.today, shares: '', price: '', feeCny: '', ...touched, round: chosen };
}
/* 这一轮还能卖多少股。改一笔旧的，它自己的那些也算 */
export function ipoLeft(values, params, view) {
  const item = roundOf(view, params.id || values.round);
  return item ? Number((item.remainingShares + (item.sells.find((sell) => sell.id === params.leg)?.shares || 0)).toFixed(6)) : 0;
}
const fee = (values, old) => field('费用 · CNY', 'feeCny', { value: values.feeCny, mode: 'decimal', extra: html`placeholder="${old ? '原来没有单列' : '0'}"` });
export function ipoForm(kind, values, params, { view, f, ledger }) {
  const raw = params.id ? ledger.find('ipoRounds', params.id) : null;
  const day = (extra = '') => field(kind === 'ipo' ? '缴款日期' : '日期', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" ${extra} required` });
  const about = params.id ? '' : hint('在途资产按剩余成本计算，卖出时只把差价扣掉费用后计为收益。', 'plain');
  if (kind === 'ipo') {
    return html`${field('新股名称', 'name', { value: values.name, extra: html`maxlength="40"` })}${day()}
      ${fields(field('中签股数', 'shares', { value: values.shares, mode: 'decimal' }), field('发行价 · CNY', 'price', { value: values.price, mode: 'decimal' }))}
      ${fields(fee(values, raw && raw.feeCny === undefined), field('备注', 'note', { value: values.note, extra: html`placeholder="选填"` }))}${about}`;
  }
  const old = raw?.sells?.find((sell) => sell.id === params.leg);
  const pick = params.id ? html`<div class="secRow">${row({ lead: symbolIcon('clock'), title: roundOf(view, params.id)?.name || '', note: html`${dayLabel(roundOf(view, params.id)?.buyDate || view.today)}缴款` })}</div>`
    : choices('在途轮次', 'round', openRounds(view).map((item) => [item.id, html`${item.name} · 剩余 ${f.shares(item.remainingShares)} 股`]), values.round);
  return html`${pick}${day()}
    ${fields(html`<div class="withAll">${field('卖出股数', 'shares', { value: values.shares, mode: 'decimal' })}<button type="button" class="textBtn all" data-a="form:all" hidden>全部</button></div>`, field('成交价 · CNY', 'price', { value: values.price, mode: 'decimal' }))}
    ${fee(values, old && old.feeCny === undefined)}${about}`;
}
export const canSell = (view) => openRounds(view).length > 0;
export const noRounds = () => empty('没有在途的新股', '先记下中签缴款，上市后再来记卖出。', 'clock', ['新增缴款', 'form:swap:ipo:buy']);

/* 打新的前后对照 */
export function ipoRows({ cash, ipo }, { f }) {
  const [from, to] = ipo.shares;
  const [was, now] = ipo.realizedCny;
  const pair = (left, right, show) => (left === right || !left ? show(right) : html`${show(left)} → ${show(right)}`);
  const whole = Math.abs(now - was) > 0.004 && Math.abs(now - (ipo.sale?.realizedCny ?? 0)) > 0.004;
  return html`${cash.before === null ? kv('现金', '没有填写余额，只记这一笔') : html`${kv('现金变化', f.cash(cash.delta, PLUS))}${kv('变更后现金', f.cash(cash.after, { digits: 2 }))}`}
    ${kv('剩余股数', html`${pair(from, to, (value) => f.shares(value))} 股`)}${kv('在途成本', pair(...ipo.costCny, (value) => f.cash(value, { digits: 2 })))}
    ${ipo.sale ? html`${kv('这笔成本', f.cash(ipo.sale.costCny, { digits: 2 }))}${kv('这笔收益', f.cash(ipo.sale.realizedCny, PLUS), f.tone(ipo.sale.realizedCny))}` : ''}${whole ? kv('本轮已实现', pair(was, now, (value) => f.cash(value, PLUS)), f.tone(now)) : ''}`;
}

/* ── 校准现金与负债 ── */
export function accountValues(kind, touched, { view }, record = null) {
  return { date: record?.date || view.today, amountCny: numeric(record?.amountCny), note: record?.note || '', ...(kind === 'liability' ? { cash: record?.cash || 'keep' } : {}), ...touched };
}
export function accountHero(kind, { view, f, ui }) {
  if (kind === 'liability') return hero('当前负债 · CNY', f.hero(view.totals.liabilityCny));
  return hero('账面现金 · CNY', view.totals.cashCny === null ? '' : f.hero(view.totals.cashCny), view.totals.cashCny === null ? '还没有填写现金余额，填好后就从这天起跟着流水走。' : ui.settled === view.totals.cashCny ? '已经和券商余额一致，不用校准了。' : '');
}
export function accountForm(kind, values, { view }) {
  const debt = kind === 'liability';
  // 现金本来就是负数的，要能打出负号
  const mode = view.totals.cashCny < 0 && !debt ? 'text' : 'decimal';
  return html`${field('日期', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` })}${field(debt ? '修订后负债 · CNY' : '券商实际余额 · CNY', 'amountCny', { value: values.amountCny, mode })}
    ${debt && view.totals.cashCny !== null ? choices('现金', 'cash', [['keep', '不变，只改负债'], ['move', '跟着变，借入或归还']], values.cash) : ''}${field('备注', 'note', { value: values.note, extra: html`placeholder="选填"` })}`;
}
export const historyRow = () => inset(row({ action: 'go:revisions', lead: symbolIcon('hist'), title: '修订历史', note: '对照变更前后的数值' }), 'bottom');

/* 差额正好等于到期还没确认的股息，就不用校准，确认到账即可。
   填的是哪天的余额，就只看那天为止该到的。确认了也不会动现金的不算：它早就包含在余额里，解释不了差额 */
function explained({ view, ledger }, { cash: { delta }, basis }) {
  if (!(delta > 0)) return null;
  const adds = (item) => { const { effect } = ledger.preview({ kind: 'receipt', id: item.sourceId, values: arrivedBy(item, basis.date, view.today) }); return effect?.cash.delta > 0; };
  const list = waitingBy(view, basis.date).filter((item) => item.netCny > 0);
  // 外币股息入账时的汇率会有出入，留 1% 的余地
  const fits = (items) => Math.abs(items.reduce((sum, item) => sum + item.netCny, 0) - delta) <= (items.some((item) => item.currency !== 'CNY') ? delta * 0.01 : 0.01);
  const one = list.find((item) => fits([item]) && adds(item));
  return one ? [one] : list.length > 1 && fits(list) && list.every(adds) ? list : null;
}
export function nearby(effect, context) {
  const { nameOf, view, ui } = context;
  // 已经对平了，就没有要找的漏记
  const even = ui.settled === view.totals.cashCny || (Boolean(effect) && effect.cash.before !== null && !effect.cash.delta);
  const day = effect && effect.basis.date < view.today ? `@${effect.basis.date}` : '';
  const found = effect ? explained(context, effect) : null;
  if (found) return row({ action: found.length === 1 ? `sheet:payout:${found[0].sourceId}${day}` : `sheet:receipts:${day || 'all'}`, lead: symbolIcon('div'), title: '差额正好是到期的股息', note: `${found.length === 1 ? nameOf(found[0].symbol) : `${found.length} 笔`} · 确认到账就好，不用校准` });
  return row({ action: 'records:from=calibrate', lead: symbolIcon('receipt'), ...(even ? { title: '查看最近流水' } : { title: '先核对最近流水', note: '漏记交易时优先补录原记录' }) });
}
export function accountRows({ cash, basis }, { f, view }) {
  const net = basis.netCny[1] === null ? '' : kv('变更后净资产', f.cash(basis.netCny[1], { digits: 2 }));
  if (basis.kind === 'liability') {
    const [from, to] = basis.liabilityCny;
    return html`${kv('负债变化', f.cash(to - from, PLUS))}${basis.withCash ? html`${kv('现金变化', f.cash(cash.delta, PLUS))}${kv('变更后现金', f.cash(cash.after, { digits: 2 }))}` : ''}${kv('净入金', '不变')}${net}`;
  }
  return html`${cash.before === null || cash.after === null ? kv('现金余额', cash.after === null ? '不再记录' : f.cash(cash.after, { digits: 2 })) : kv('现金变化', cash.delta ? f.cash(cash.delta, PLUS) : '和账上一致')}
    ${basis.later ? html`${kv(`${dayLabel(basis.date)}以后已记的 ${basis.later} 笔`, f.cash(basis.laterCny, PLUS))}${kv('现在的现金', f.cash(cash.after, { digits: 2 }))}` : ''}${kv('净入金', '不变')}${net}`;
}
export function accountNote({ basis, absorbed, frozen, cash }, { view }) {
  if (basis.kind === 'liability') {
    // 说净资产不变，要这次真的没变。来回切换动不动现金时净资产会变，数字已经写着，不另说
    const even = cash.delta && Math.abs(basis.netCny[1] - basis.netCny[0]) < 0.005;
    const text = frozen ? '校准现金时已经包含在余额里，改了现金也不变。' : absorbed ? '这天在现金校准之前，借还的钱已经包含在余额里，现金不变。' : !basis.withCash ? '不计入出入金，单独留在修订历史里。' : even ? '负债和现金一起变，净资产不受影响。' : '';
    return text ? hint(text, 'plain') : '';
  }
  return hint(`不计入出入金。${basis.date ? `${basis.date === view.today ? '现在' : dayLabel(basis.date)}为止的记录都已包含在内，以后更正它们，现金不会再变。` : ''}`, 'plain');
}
