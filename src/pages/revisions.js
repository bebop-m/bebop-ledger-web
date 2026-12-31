/* 修订历史（E2）。每次新增、更正、删除、撤销都在这里，按月倒排，能看改了什么，也能撤销 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel, localTime } from '../ui/format.js';
import { badge, empty, hint, inset, kv, primary, row, symbolIcon } from '../ui/components.js';
import { BUCKET_NAMES } from './dividends.js';
import { effectRows, revisionName } from './forms.js';
import { payoutId } from '../commands/receipt.js';
import { noteBeside, pairIn, shownAs } from '../commands/decisions.js';
import { RULE_NAMES, tagName } from '../selectors/decisions.js';
import { factOf } from '../selectors/yearly.js';
import { reasonLine, ruleValue } from './decisions.js';
import { sourceOf, trailRow } from './records.js';
import { RIGHT } from './options.js';
import { CURRENCY } from './shared.js';


const ACTION = { add: '新增', edit: '更正', remove: '删除', undo: '撤销', confirm: '确认到账', postpone: '改期', revert: '改回待收', calibrate: '校准', liability: '修订' };
const MONEY = { plus: true, digits: 2 };
const NOTED = ['investModels', 'decisions'];

/* 撤销要写明撤的是哪一种改动。撤掉的又放回来，叫恢复 */
export function titleOf(item, ledger, nameOf) {
  const name = revisionName(item, nameOf);
  const { root, back } = ledger.undoOf(item);
  return `${item.undoes ? `${back ? '撤销' : '恢复'}${ACTION[root?.action] || ''}` : ACTION[item.action] || '修订'} · ${name}`;
}

export function revisions({ ledger, f, nameOf }) {
  // 接货带出的那笔买卖、展期带出的新合约、一起改的理由，跟着主要的那一条，不另列一行。那一条不在了才自己列
  const all = ledger.revisions(); const known = new Set(all.map((item) => item.id));
  const list = all.filter((item) => (!item.lead || !known.has(item.lead)) && !(item.beside && known.has(item.beside) && (item.action === 'add' || pairIn(all, item))));
  if (!list.length) return empty('还没有修订', '记账、更正和删除都会留在这里，随时可以撤销。', 'hist', ['记一笔', 'go:add']);
  let group = '';
  return html`${[...list].reverse().map((item) => {
    const { date: day, time } = localTime(item.at);
    const month = day.slice(0, 7);
    const head = month === group ? '' : html`<h2 class="dateHead">${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月</h2>`;
    group = month;
    return html`${head}${inset(row({ action: `sheet:revision:${item.id}`, lead: symbolIcon(item.family === 'yearlyManual' && ['add', 'edit'].includes(item.action) ? 'book' : NOTED.includes(item.family) && item.action === 'add' ? 'book' : { add: 'plus', edit: 'receipt', remove: 'x', undo: 'back', confirm: 'div', postpone: 'clock', revert: 'back', calibrate: 'wallet', liability: 'cash' }[item.action] || 'hist'), title: titleOf(item, ledger, nameOf), note: `${dayLabel(day)} ${time}`, side: ledger.isUndone(item) ? badge('已撤销') : '', ...figureOf(item, f) }))}`;
  })}`;
}

/* 列表右边写哪个数。负债写负债变了多少，其余写现金 */
function figureOf({ effect: { cash, basis, yearly } }, f) {
  if (yearly) return yearly.gainCny[1] === null ? {} : { value: f.cash(yearly.gainCny[1], { plus: true }), valueNote: '年度收益' };
  if (basis?.kind === 'liability') return { value: f.cash(basis.liabilityCny[1] - basis.liabilityCny[0], MONEY), valueNote: '负债变化' };
  return cash.delta === null ? {} : { value: f.cash(cash.delta, MONEY), valueNote: '现金变化' };
}
/* 打新的一次修订只说动过的那一笔：缴款，或某一次卖出。年度回填连同写在上一年里的期初净资产一起说 */
function sidesOf({ family, leg, quote, before, after, others }) {
  if (family === 'options') {
    const own = (item) => { if (!item) return null; if (quote) { const found = (item.quotes || []).find((one) => one.date === quote); return { currency: item.currency, date: quote, quote: found?.price ?? '' }; } if (!leg) return item; const event = (item.events || []).find((one) => one.id === leg); return event ? { ...event, currency: item.currency, link: event.made ? '新记一笔' : '关联已有的' } : null; };
    return [own(before), own(after)];
  }
  if (family === 'yearlyManual') {
    const opening = others.find((item) => item.family === 'yearlyManual');
    const side = (record, prior) => { const startNet = prior?.yearEndNetCny ?? null; return record || startNet !== null ? { ...record, ...(opening ? { startNet } : {}) } : null; };
    return [side(before, opening?.before), side(after, opening?.after)];
  }
  if (family !== 'ipoRounds') return [before, after];
  const pick = (item) => { if (!item) return null; const one = leg ? (item.sells || []).find((sell) => sell.id === leg) : item; return one ? { ...one, date: one.buyDate || one.date, price: one.costPerShare ?? one.price, sold: leg ? '' : (item.sells || []).length } : null; };
  return [pick(before), pick(after)];
}

const FIELDS = {
  options: [['symbol', '证券'], ['right', '方向'], ['expiry', '到期日'], ['strike', '行权价'], ['contracts', '张数'], ['multiplier', '每张股数'], ['date', '日期'], ['price', '每股权利金'], ['net', '整笔净额'], ['quote', '每股估值'], ['fee', '费用'], ['fxRate', '汇率'], ['included', '权利金'], ['link', '股票买卖'], ['code', '合约代码'], ['ref', '成交单号'], ['note', '备注']],
  yearlyManual: [['startNet', '期初净资产'], ['yearEndNetCny', '期末净资产'], ['netInflowCny', '净入金'], ['dividendCny', '实际股息'], ['capitalReturnCny', '年度收益'], ['capitalReturnRate', '收益率'], ['dividendYieldRate', '股息率'], ['basis', '依据']],
  ipoRounds: [['name', '新股名称'], ['date', '日期'], ['shares', '股数'], ['price', '每股价格'], ['feeCny', '费用'], ['sold', '卖出记录'], ['note', '备注']],
  investModels: [['from', '生效日'], ...Object.entries(RULE_NAMES)],
  decisions: [['date', '日期'], ['tag', '理由'], ['text', '内容'], ['wrong', '什么情况算看错了']],
  account: [['amountCny', '金额'], ['date', '日期'], ['note', '备注']],
  trades: [['date', '日期'], ['symbol', '证券'], ['side', '方向'], ['shares', '股数'], ['price', '每股价格'], ['fxRate', '汇率'], ['feeCny', '交易费用'], ['bucket', '归仓'], ['note', '备注']],
  cashFlows: [['date', '日期'], ['type', '类型'], ['use', '用途'], ['amountCny', '金额'], ['note', '备注']],
  holdings: [['bucket', '归仓'], ['quantity', '开始记账时的股数'], ['cost', '期初每股成本'], ['costRate', '成本汇率'], ['dividendPerShareTtmOverride', '每股分红'], ['taxRateOverride', '预扣税率']],
  dividendLedger: [['confirmed', '状态'], ['receivedDate', '到账日'], ['payDate', '派付日'], ['netCny', '金额'], ['native', '原币实收'], ['tax', '税款'], ['fx', '入账汇率'], ['note', '备注']]
};
/* 外币收款的几项存在 receipt 里 */
const foreign = (record) => (record?.receipt && record.receipt.currency !== 'CNY' ? record.receipt : null);
const nativeOf = (record, key) => { const own = foreign(record); return own ? { native: own.net, tax: own.tax ?? '', fx: own.fxRate }[key] : ''; };
const EXTRA = ['native', 'tax', 'fx'];
const costOf = (record, key) => { const own = record?.openingCost; return !own ? '' : key === 'cost' ? own.price : own.currency === 'CNY' ? '' : own.fxRate; };
function valueOf(record, key, { view, f, nameOf }) {
  if (['tag', 'text', 'wrong', 'core', 'income', 'option', 'except', 'invalid'].includes(key)) { const own = key === 'tag' ? tagName(record?.tag || '') : String(record?.[key] || '').trim(); return own ? (f.hidden ? f.plain(0) : own) : '无'; }
  if (['stockMax', 'incomeMax', 'cashFloor', 'dividendGoal'].includes(key)) return ruleValue(record, key, f);
  if (key === 'from') return datedLabel(record.from, view.today);
  if (key === 'use') return record?.use === 'living' ? '生活支出' : '转出投资账户';
  if (key === 'basis') return String(record?.basis || '').trim() || '无';
  if (FIELDS.yearlyManual.some(([name]) => name === key)) { const value = factOf(record, key); return value === null ? '自动推算' : key.endsWith('Rate') ? f.percent(value, { plus: key === 'capitalReturnRate' }) : f.cash(value, { digits: 2 }); }
  if (key === 'cost') { const value = costOf(record, key); return value === '' ? '无' : html`${f.plain(value, { min: 2, max: 4 })} ${CURRENCY[record.openingCost.currency] || '元'}`; }
  if (key === 'costRate') return costOf(record, key) === '' ? '无' : f.rate(costOf(record, key));
  if (key === 'quantity') return html`${f.shares(Number(record?.quantity ?? record?.shares ?? 0))} 股`;
  if (key === 'taxRateOverride') return String(record?.[key] ?? '').trim() ? `${record[key]}%` : '自动';
  if (key === 'dividendPerShareTtmOverride') return String(record?.[key] ?? '').trim() ? f.plain(Number(record[key]), { min: 2, max: 4 }) : '自动';
  const value = EXTRA.includes(key) ? nativeOf(record, key) : record?.[key];
  if (key === 'confirmed') return value === true ? '已到账' : '待收';
  if (['receivedDate', 'payDate'].includes(key)) return value ? datedLabel(value, view.today) : '无';
  if (key === 'netCny') return f.cash(Number(value) || 0, { digits: 2 });
  if (EXTRA.includes(key)) return value === '' ? '无' : key === 'fx' ? f.rate(value) : html`${f.plain(value, { min: 2, max: 2 })} ${CURRENCY[foreign(record).currency]}`;
  if (key === 'sold') return `${value} 笔`;
  if (key === 'right') return `卖出 ${RIGHT[value]}`;
  if (key === 'expiry') return datedLabel(value, view.today);
  if (key === 'contracts') return html`${f.shares(Number(value))} 张`;
  if (key === 'multiplier') return html`${f.shares(Number(value))} 股`;
  if (key === 'included') return value ? '余额里已有' : '记入现金';
  if (['strike', 'net', 'fee', 'quote'].includes(key)) return value === '' || value === null || value === undefined ? '无' : html`${f.plain(Number(value), { min: 2, max: 4 })} ${CURRENCY[record.currency]}`;
  if (key === 'date') return value ? datedLabel(value, view.today) : '无';
  if (key === 'symbol') return nameOf(value);
  if (key === 'side') return value === 'sell' ? '卖出' : '买入';
  if (key === 'type') return value === 'withdrawal' ? '出金' : '入金';
  if (key === 'bucket') return BUCKET_NAMES[value === 'income' ? 2 : 1];
  if (key === 'shares') return html`${f.shares(Number(value))} 股`;
  if (key === 'price') return html`${f.plain(Number(value), { min: 2, max: 6 })} ${CURRENCY[record.currency] || '元'}`;
  if (key === 'fxRate') return f.rate(Number(value));
  if (key === 'feeCny' || key === 'amountCny') return f.cash(record?.type || key === 'feeCny' ? Math.abs(Number(value) || 0) : Number(value) || 0, { digits: 2 });
  return String(value || '').trim() || '无';
}
const plainOf = (record, key) => (['cost', 'costRate'].includes(key) ? String(costOf(record, key)) : EXTRA.includes(key) ? String(nativeOf(record, key)) : key === 'confirmed' ? String(record?.confirmed === true) : key === 'feeCny' || key === 'fxRate' ? Number(record?.[key] || 0) : key === 'side' ? (record?.side === 'sell' ? 'sell' : 'buy') : String(record?.[key] ?? '').trim());

export function revision(context) {
  const { ledger, f, nameOf, params, view } = context;
  const list = ledger.revisions();
  const found = list.find((entry) => entry.id === params.id); const item = found && shownAs(list, found); const beside = item && noteBeside(list, item);
  if (!item) return { title: '修订', body: empty('没有找到这次修订', '它可能属于另一份账本。', 'hist') };
  const [before, after] = sidesOf(item);
  const shown = FIELDS[item.family].filter(([key]) => {
    if (before && after) return plainOf(before, key) !== plainOf(after, key);
    const one = after || before;
    if (item.family === 'yearlyManual' || NOTED.includes(item.family)) return plainOf(one, key) !== '';
    if (item.family === 'options') return !['', '0', 'false'].includes(plainOf(one, key)) && !(key === 'fxRate' && one.currency === 'CNY');
    if (item.family === 'dividendLedger') return key === 'confirmed' || plainOf(one, key) !== '';
    return !(key === 'fxRate' && (one.currency || 'CNY') === 'CNY') && !(key === 'feeCny' && !Number(one.feeCny)) && !(key === 'sold' && !one.sold) && !(key === 'use' && !one.use) && !(key === 'name' && item.leg) && !(key === 'note' && !String(one.note || '').trim());
  });
  const { date, time } = localTime(item.at);
  const can = ledger.canUndo(item.id);
  const { back } = ledger.undoOf(item);
  const source = sourceOf(item, view, payoutId);
  return {
    title: titleOf(item, ledger, nameOf),
    body: html`${kv('修订时间', `${datedLabel(date, view.today)} ${time}`)}${before && after && !['holdings', 'account', 'yearlyManual'].includes(item.family) ? kv('记录日期', datedLabel(after.date || item.date, view.today)) : ''}
      <h2 class="sheetTitle">${before && after ? '改了什么' : '内容'}</h2>${shown.map(([key, label]) => kv(label, before && after ? html`${valueOf(before, key, context)} → ${valueOf(after, key, context)}` : valueOf(after || before, key, context)))}${beside ? kv('理由', html`${reasonLine(beside.note.before, f)} → ${reasonLine(beside.note.after, f)}`) : ''}
      <h2 class="sheetTitle">影响</h2>${effectRows(item.effect, context, { side: (after || before)?.side })}
      ${item.effect.keptDividends ? hint('已经确认到账的股息保持不变。', 'plain') : ''}
      ${ledger.isUndone(item) ? hint('这次修订已经撤销。', 'plain') : can ? '' : hint(back ? '这笔记录后来又有改动，从最近的一次恢复起。' : '这笔记录后来又改过，从最近的一次撤起。', 'plain')}
      ${beside?.apart && can ? hint('理由后来另外改过，会留着现在的。', 'plain') : ''}
      ${source ? row({ action: source, lead: symbolIcon({ holdings: 'pie', yearlyManual: 'book' }[item.family] || 'receipt'), title: item.family === 'holdings' ? '公司档案' : item.family === 'yearlyManual' ? `${item.recordId} 年回顾` : '查看这笔记录', note: '现在账上的样子' }) : ''}`,
    foot: can ? primary(back ? '恢复' : '撤销', `undo:${item.id}`) : ''
  };
}

/* 出入金的详情 */
export function flow(context) {
  const { view, f, ledger, params } = context;
  const found = view.cashFlows.find((item) => item.id === params.id);
  if (!found) return { title: '出入金', body: empty('没有找到这笔记录', '它可能已经删掉了。', 'receipt') };
  const { note } = found;
  return { title: found.signedCny < 0 ? '出金' : '入金', body: html`${kv('日期', datedLabel(found.date, view.today))}${kv('金额', f.cash(Math.abs(found.signedCny), { digits: 2 }))}${note ? kv('备注', note) : ''}${trailRow(context, 'cashFlows', found.id)}`, foot: ledger ? primary('更正', `edit:cash:${found.id}`) : '' };
}
