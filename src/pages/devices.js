/* 账本设置、设备同步和公开观察名单（H2，定稿第 17、18 组）。
   同步平时不用管，页面只说现在到哪一步。两边改了同一处才停下来，把两个版本并排放着，默认留这台设备的，按一次就好。
   公开名单是另一件事，另外授权：默认一只都不公开，点了哪几只才发哪几只的代码。
   怎么合、怎么传在 src/commands/merge.js 和 sync.js。 */
import { html } from '../ui/html.js';
import { datedLabel, localTime } from '../ui/format.js';
import { badge, block, empty, field, hint, inset, kv, primary, row, stat, symbolIcon, tabs } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { THEMES } from '../ui/theme.js';
import { mark } from '../ui/marks.js';
import { untouched } from '../commands/begin.js';
import { askAgain, choose, chosen } from '../commands/adopt.js';
import { differing } from '../commands/merge.js';
import { RULE_NAMES, tagName } from '../selectors/decisions.js';
import { previewOf } from '../selectors/read-model.js';
import { recordName } from './forms.js';
import { adoption, planOf } from './adopt.js';
import { observeNote } from './observe.js';
import { away, balances } from './setup.js';
import { code, held } from './shared.js';

const whenOf = (at, today) => { if (!at) return ''; const { date, time } = localTime(at); return `${date === today ? '今天' : datedLabel(date, today)} ${time}`; };
/* 需要用户动手的几种 */
export const syncAsks = (status) => ['conflict', 'books', 'broken', 'denied'].includes(status?.phase);

/* 一句话说清到哪一步了：[标题, 说明, 行尾的小标签] */
function wordsOf(status, today) {
  const last = status.at ? `上次同步 ${whenOf(status.at, today)}` : '';
  const count = status.conflicts.length; const calm = status.conflicts.filter((item) => item.calm).length;
  const left = status.unsettled ? '和云端不同的地方还没选，联网后再看。' : '';
  if (status.busy && ['idle', 'pending', 'offline'].includes(status.phase)) return ['正在同步', '可以照常记账。', ['同步中', 'open']];
  return {
    off: ['还没有开启', '现在只存在这台设备上。', ['关闭', '']],
    idle: ['正在查看', last || '可以照常记账。', ['同步中', 'open']],
    synced: ['已同步', status.empty ? '记下第一笔以后自动上传。' : last, ['已同步', 'done']],
    pending: ['待上传', `已存在这台设备上，稍后自动上传。${last}`, ['待上传', 'open']],
    offline: ['离线', left || `照常记账，联网后自动同步。${last}`, ['离线', '']],
    conflict: calm ? [`云端有 ${calm} 处更正`, '看一遍改了什么，一次采用就好。', ['待选', 'warn']] : [`${count} 处待选`, `这台设备的账已存好${last ? ` · ${last}` : ''}`, ['待选', 'warn']],
    books: ['两边的账不一样', '选好以前，两边都不会变。', ['待选', 'warn']],
    denied: ['云端没有授权', '账都在这台设备上，重新授权后自动接着同步。', ['需要授权', 'warn']],
    refused: ['云端没有收下', '账都在这台设备上，稍后自动再试。', ['待上传', '']],
    future: ['需要更新', '云端的账本由更新的版本保存，更新后自动接着同步。', ['需要更新', '']],
    broken: ['云端的文件读不出来', '这台设备上的账是好的，可以重新传一份。', ['待选', 'warn']]
  }[status.phase];
}

/* ── 账本设置 ── */
export function settings(context) {
  const { view, f, ui, demo, sync, publicList, theme } = context;
  const own = held(view).length;
  const [, note, [text, cls]] = sync ? wordsOf(sync.status, view.today) : [];
  const page = (action, name, title, about, side) => row({ action, lead: symbolIcon(name), title, note: about, side });
  if ((ui.tab ?? 0) === 1) {
    return html`${tabs('tab', ['我的账本', '隐私与权限'], 1)}${inset(html`${page('mask', f.hidden ? 'off' : 'eye', '金额隐私', '一起遮住金额、持股和图表', badge(f.hidden ? '开启' : '关闭', 'open'))}
      ${sync ? page('go:sync', 'cloud', '私有账本同步', '只在你的设备之间', badge(text, cls)) : ''}${publicList ? page('go:watchlist', 'list', '公开观察名单', '新增证券默认不公开', '') : ''}
      ${page('go:annual', 'export', '分享前检查', '图里不含公司名称和备注', '')}${page('go:data', 'info', '诊断范围', '行情时间、股息缺口和快照', '')}
      ${hint('公开名单只涉及你单独点过的证券代码。已经公开的不会自动撤回。')}`, 'bottom')}`;
  }
  return html`${tabs('tab', ['我的账本', '隐私与权限'], 0)}${inset(html`${row({ action: 'go:allocation', lead: symbolIcon('wallet'), title: demo ? '演示账本' : '波普账本', note: own ? `人民币 · ${own} 只持仓` : '人民币', value: f.cash(view.totals.netCny) })}
      ${sync ? page('go:sync', 'cloud', '设备同步', note, badge(text, cls)) : ''}${demo ? '' : page('go:backup', 'stack', '导入与备份', '预览、备份与恢复', '')}${page('go:data', 'info', '数据检查', '行情、成本与股息', '')}`, 'bottom')}
    ${block('偏好设置', html`${page('sheet:theme', 'moon', '外观', '深色与浅色模式', badge(THEMES.find(([key]) => key === theme)[1]))}${page('ui:tab:1', 'eye', '隐私与权限', '显示金额与公开名单', '')}${context.ledger ? page('go:model', 'book', '投资模型', '自己的规则，改过的每一版都在', '') : ''}${context.watch ? page('go:observe', 'info', '观察与复盘', observeNote(context), '') : ''}${page('go:start', 'plus', demo ? '记自己的账' : '建立新账本', '开始记录或导入一份', '')}`)}`;
}

/* ── 两个版本并排 ── */
const sideName = (side, source) => (side === 'mine' ? '这台设备' : source === 'legacy' ? '旧版' : '云端');
const LABELS = {
  trades: { shares: '股数', price: '成交价格', feeCny: '费用', date: '日期', side: '买卖', symbol: '证券', fxRate: '汇率', bucket: '归仓', note: '备注' },
  cashFlows: { amountCny: '金额', date: '日期', type: '方向', use: '用途', note: '备注' },
  investModels: { from: '生效日', ...RULE_NAMES },
  decisions: { date: '日期', tag: '理由', text: '内容', wrong: '什么情况算看错了' },
  ipoRounds: { shares: '缴款股数', costPerShare: '缴款价格', feeCny: '费用', buyDate: '缴款日', sells: '卖出', name: '名称', note: '备注' },
  dividendLedger: { netCny: '实收', receivedDate: '到账日', shares: '登记股数', payDate: '派付日', receipt: '税款与汇率', note: '备注' },
  options: { symbol: '证券', right: '方向', expiry: '到期日', strike: '行权价', contracts: '张数', multiplier: '每张股数', price: '每股权利金', net: '整笔净额', fee: '费用', fxRate: '汇率', date: '开仓日', events: '了结', quotes: '估值', included: '权利金', ref: '成交单号', note: '备注' },
  holdings: { quantity: '期初股数', openingCost: '期初成本', bucket: '归仓', taxRateOverride: '股息税率', dividendPerShareTtmOverride: '每股股息' },
  yearlyManual: { yearEndNetCny: '年末净资产', netInflowCny: '净入金', capitalReturnCny: '账面收益', capitalReturnRate: '收益率', dividendCny: '实收股息', dividendYieldRate: '股息率', note: '备注' }
};
const MAIN = { trades: ['shares', 'price', 'feeCny'], cashFlows: ['amountCny', 'date'], ipoRounds: ['shares', 'costPerShare', 'feeCny'], dividendLedger: ['netCny', 'receivedDate'], options: ['contracts', 'strike', 'events'], holdings: [], yearlyManual: [], investModels: ['from'], decisions: [] };
const blank = (value) => value === undefined || value === null || value === '';
function shown(family, item, field, { f, view, nameOf }) {
  const value = item[field];
  if (field === 'sells') return `${(value || []).length} 次`;
  if (field === 'events') return `${(value || []).length} 次`;
  if (field === 'quotes') return `${(value || []).length} 天`;
  if (field === 'right') return value === 'call' ? '卖出 Call' : '卖出 Put';
  if (field === 'included') return value ? '余额里已有' : '记入现金';
  if (field === 'expiry') return datedLabel(value, view.today);
  if (field === 'contracts') return html`${f.shares(value)} 张`;
  if (field === 'multiplier') return html`${f.shares(value)} 股`;
  if (['strike', 'net', 'fee'].includes(field)) return blank(value) ? '没有填' : f.plain(Number(value), { min: 2, max: 6 });
  if (field === 'openingCost') return blank(value) ? '没有填' : f.plain(value.price, { min: 2, max: 6 });
  if (field === 'receipt') return blank(value) ? '没有填' : html`${blank(value.tax) ? '税款不详' : html`税 ${f.plain(value.tax, { min: 2 })}`} · ${f.rate(value.fxRate)}`;
  if (field === 'feeCny') return f.cash(value ?? 0);
  if (field === 'use') return value === 'living' ? '生活支出' : '转出投资账户';
  if (['tag', 'text', 'wrong'].includes(field) && !blank(value)) return f.hidden ? f.plain(0) : field === 'tag' ? tagName(value) : value;
  if (field === 'from') return datedLabel(value, view.today);
  if (blank(value)) return '没有填';
  if (field === 'date' || field.endsWith('Date')) return datedLabel(value, view.today);
  if (field === 'symbol') return nameOf(value);
  if (field === 'side') return value === 'sell' ? '卖出' : '买入';
  if (field === 'type') return ['withdrawal', 'withdraw', 'out', 'outflow'].includes(value) ? '出金' : '入金';
  if (field === 'bucket') return value === 'income' ? '收息仓' : '核心仓';
  if (field === 'shares' || field === 'quantity') return html`${f.shares(value)} 股`;
  if (['price', 'costPerShare', 'dividendPerShareTtmOverride'].includes(field)) return f.plain(Number(value), { min: 2, max: 6 });
  if (field === 'fxRate') return f.rate(value);
  if (field === 'taxRateOverride') return html`${f.plain(Number(value), { max: 2 })}%`;
  if (field.endsWith('Rate')) return f.percent(value);
  return typeof value === 'number' ? f.cash(value) : String(value);
}
const cashOf = (family, item) => (family === 'ipoRounds' ? [item, ...(item.sells || [])] : family === 'options' ? [item, ...(item.events || [])] : [item]).reduce((sum, leg) => sum + (leg.cashTrackedCny || 0), 0);

/* 同一张成交单，两边算在了不同的开仓上：只说清是哪一次开仓、怎么了结、收付多少 */
const legIn = (conflict, side) => (conflict.legs?.[side] ? conflict[side].events.find((event) => event.id === conflict.legs[side]) : null);
/* 两张开仓凭据的单号差在哪里，只露最少的几位，不把整串写出来 */
function tailsOf(refs) {
  const [left, right] = refs.map((ref) => String(ref || '').trim());
  if (!left || !right) return [left, right].map((ref) => (ref ? `尾号 ${ref.slice(-4)}` : '没有填'));
  let same = 0; while (same < Math.min(left.length, right.length) && left.at(-1 - same) === right.at(-1 - same)) same += 1;
  if (same < 8) return [left, right].map((ref) => `尾号 ${ref.slice(-Math.max(4, same + 1))}`);
  return [left, right].map((ref) => { const part = ref.slice(Math.max(0, ref.length - same - 4), ref.length - same); return part ? `…${part}…` : `共 ${ref.length} 位`; });
}
/* 日期、方向、行权价、到期日都一样的两次开仓，再补一样能分清的：先看开仓单号，没有就看权利金、张数，最后看什么时候记下的（J1c-04） */
function apart({ mine, theirs }, side, { f, view }) {
  if (!mine || !theirs || mine.id === theirs.id || ['date', 'right', 'strike', 'expiry'].some((field) => String(mine[field]) !== String(theirs[field]))) return '';
  const own = side === 'mine' ? mine : theirs; const unlike = (field) => String(mine[field] ?? '') !== String(theirs[field] ?? '');
  if (unlike('ref')) return kv('开仓单号', f.hidden ? f.plain(0) : tailsOf([mine.ref, theirs.ref])[side === 'mine' ? 0 : 1]);
  if (unlike('price')) return kv('每股权利金', f.plain(Number(own.price), { min: 2, max: 6 }));
  if (unlike('contracts')) return kv('开仓张数', html`${f.shares(own.contracts)} 张`);
  return unlike('createdAt') ? kv('开仓记于', whenOf(own.createdAt || '', view.today) || '不详') : '';
}
/* 这一边展期到哪张新合约。两边不一样的几项写出来，选了哪边就留哪边的（J3-01） */
function rolledTo({ next }, side, { f, view }) {
  if (!next) return '';
  const item = next[side]; const other = next[side === 'mine' ? 'theirs' : 'mine'];
  if (!item) return kv('展期', '没有');
  const unlike = (field) => other && String(item[field] ?? '') !== String(other[field] ?? '');
  return html`${kv('展期到', html`${datedLabel(item.expiry, view.today)} · ${f.plain(Number(item.strike), { min: 2, max: 6 })}`)}${unlike('contracts') ? kv('新合约张数', html`${f.shares(item.contracts)} 张`) : ''}${unlike('price') ? kv('新合约权利金', f.plain(Number(item.price), { min: 2, max: 6 })) : ''}${unlike('fee') ? kv('新合约费用', f.plain(Number(item.fee || 0), { min: 2, max: 6 })) : ''}${unlike('ref') ? kv('新合约单号', f.hidden ? f.plain(0) : tailsOf([next.mine.ref, next.theirs.ref])[side === 'mine' ? 0 : 1]) : ''}${item.cashTrackedCny ? kv('新开收到', f.cash(item.cashTrackedCny, { plus: true })) : ''}`;
}
/* 一次了结怎么了结、实际收付多少。接货和交股把股票那笔算在一起 */
const waysOf = (item, event) => ({ close: '买回平仓', expire: '到期作废' }[event.kind] || (item.right === 'call' ? '交股' : '接货'));
function paidFor(item, event) {
  const shares = event.contracts * item.multiplier; const stock = event.kind === 'assign' ? (item.right === 'call' ? 1 : -1) * item.strike * shares : 0;
  return (stock - (event.kind === 'close' ? event.price * shares : 0) - (event.fee || 0)) * (event.fxRate || 1);
}
/* 只有这一边有的几次了结，一次一行 */
const settledOnly = (item, other, { f, view }) => (item.events || []).filter((event) => !(other.events || []).some((one) => one.id === event.id && one.kind === event.kind && one.contracts === event.contracts && one.price === event.price && one.fee === event.fee))
  .map((event) => { const paid = paidFor(item, event); return kv(`${waysOf(item, event)} · ${datedLabel(event.date, view.today)}`, html`${f.shares(event.contracts)} 张${paid ? html` · ${f.cash(paid, { plus: true })}` : ''}`); });
/* 两边合起来了结的比开仓的多，只能留一边 */
const overSettled = ({ family, kind, legs, terms, mine, theirs }) => family === 'options' && kind === 'record' && !legs && !terms && Boolean(mine && theirs) && [...new Map([...(mine.events || []), ...(theirs.events || [])].map((event) => [event.id, event.contracts])).values()].reduce((sum, count) => sum + count, 0) > Math.min(mine.contracts, theirs.contracts);
function ticket(conflict, side, context) {
  const { f, view } = context;
  const item = conflict[side]; const event = legIn(conflict, side);
  const cash = (event || item).cashTrackedCny || 0;
  return html`${kv('算在哪次开仓', `${datedLabel(item.date, view.today)} · ${item.right === 'call' ? 'Call' : 'Put'}`)}${kv('行权价', f.plain(Number(item.strike), { min: 2, max: 6 }))}${kv('到期日', datedLabel(item.expiry, view.today))}${apart(conflict, side, context)}
    ${event ? html`${kv('了结', waysOf(item, event))}${kv('日期', datedLabel(event.date, view.today))}${event.kind === 'close' ? kv('买回价格', f.plain(Number(event.price), { min: 2, max: 6 })) : ''}` : kv('这一笔', '开仓')}${kv('张数', html`${f.shares((event || item).contracts)} 张`)}${event?.kind === 'assign' ? kv(item.right === 'call' ? '交股净收' : '接货净付', f.cash(Math.abs(paidFor(item, event)))) : cash ? kv(cash > 0 ? '现金增加' : '现金减少', f.cash(cash, { plus: true })) : ''}${rolledTo(conflict, side, context)}`;
}
function inside(conflict, side, context) {
  const { f, view } = context; const { family, kind } = conflict; const item = conflict[side];
  if (item && (conflict.legs?.mine || conflict.legs?.theirs)) return ticket(conflict, side, context);
  if (kind === 'cash' || kind === 'debt') return html`${kv(kind === 'cash' ? '现金余额' : '负债余额', blank(item.amountCny) ? '没有填' : f.cash(item.amountCny, { digits: 2 }))}${item.date ? kv('余额日期', datedLabel(item.date, view.today)) : ''}`;
  if (kind === 'oversold') return item.length ? html`${item.map((one) => kv(family === 'trades' ? `${datedLabel(one.date, view.today)} · ${one.side === 'sell' ? '卖出' : '买入'}` : one.name, html`${f.shares(one.shares)} 股`))}` : kv('这几笔', '没有');
  if (!item) return html`<p class="gone">这笔已删除</p>`;
  const labels = LABELS[family]; const other = conflict[side === 'mine' ? 'theirs' : 'mine'];
  const changed = other ? differing(family, item, other).filter((field) => labels[field] && !(conflict.terms && ['events', 'quotes'].includes(field))) : [];
  const first = MAIN[family].filter((field) => !(conflict.terms && field === 'events')).filter((field) => !blank(item[field]) || changed.includes(field));
  const rest = changed.filter((field) => !first.includes(field));
  const cash = ['trades', 'cashFlows', 'ipoRounds', 'options'].includes(family) ? cashOf(family, conflict.terms ? { ...item, events: [] } : item) : 0;
  // 逐次列了收付的，不再写合计：合计里没有股票那一笔，放在一起对不上
  const steps = family === 'options' && other && !conflict.terms ? settledOnly(item, other, context) : [];
  return html`${first.length ? html`<span class="stats">${first.map((field) => html`<span class="stat"><span>${labels[field]}</span><b>${shown(family, item, field, context)}</b></span>`)}</span>` : ''}${rest.map((field) => kv(labels[field], shown(family, item, field, context)))}${steps}${cash && !steps.length && family !== 'cashFlows' ? kv(cash > 0 ? '现金增加' : '现金减少', f.cash(cash, { plus: true })) : ''}${rolledTo(conflict, side, context)}`;
}
const LEAD = {
  record: '同一笔有两个版本，选一个留下。', removed: '一边删了，另一边改过。', twin: '两边各记了一笔一样的，是同一笔吗？', cash: '两边都校准过现金，选一个余额，之后记的会接着算。',
  debt: '两边都改过负债，选一个余额，跟着它的借还款一起留下。', oversold: '两边合起来卖出的比持有的多，选一边的留下。'
};
function titleOf({ family, kind, id, mine, theirs }, { nameOf, view }) {
  if (kind === 'cash') return ['现金余额', '校准'];
  if (kind === 'debt') return ['负债', ''];
  if (kind === 'oversold') return [family === 'trades' ? nameOf(id) : (mine[0] || theirs[0]).name, '卖出超过持有'];
  const item = mine || theirs; const name = recordName(family, item, nameOf, family === 'yearlyManual' ? id : id);
  const date = item.date || item.from || item.buyDate || item.receivedDate || item.payDate || item.exDate;
  const [what, who] = name.split(' · ');
  return [who || what, [date ? datedLabel(date, view.today) : '', who ? what : ''].filter(Boolean).join(' · ')];
}
/* 选项。两边各记了一笔的，问的是一笔还是两笔；成交单号相同的一定是一笔，只问留哪边的 */
const asksCount = ({ kind, single }) => kind === 'twin' && !single;
const optionsOf = (conflict) => (conflict.split ? ['mine', 'theirs', 'both'] : asksCount(conflict) ? ['theirs', 'both'] : ['mine', 'theirs']);
/* 第一次接上云端时不预先替用户选：云端更正过的默认用云端的，要单独定的空着（K1-1）。
   选过以后有一边又变了的也空着，不留先前的，也不换成默认的（K1-03） */
const chosenOf = (ui, conflict) => (optionsOf(conflict).includes(chosen(ui.choices, conflict)) ? chosen(ui.choices, conflict) : askAgain(ui.choices, conflict) ? '' : conflict.calm === undefined ? optionsOf(conflict)[0] : conflict.calm ? 'theirs' : '');

/* 只问合约里的一处时，说清别的成交不跟着选（J3-06） */
const leadOf = ({ family, kind, terms, split, legs, mine, theirs }) => (family !== 'options' ? '' : terms ? '开仓填得不一样，选一个留下，各次了结都留着。' : split ? '两边各记了一次展期，内容不同。是同一次就选一个，别的成交都留着。'
  : !legs || !(legs.mine || legs.theirs) ? '' : kind === 'removed' ? '这一次一边删了，另一边改过。别的成交都留着。' : kind === 'record' && mine?.id === theirs?.id ? '同一笔有两个版本，选一个留下，别的成交都留着。' : '');
function choice(conflict, index, context) {
  const { ui, view } = context; const { source } = context.sync.status;
  const [title, note] = titleOf(conflict, context); const now = chosenOf(ui, conflict);
  const count = asksCount(conflict); const lead = conflict.single ? `两边记了同一张成交单，只算一次。选一个留下${!conflict.legs.mine && !conflict.legs.theirs ? '' : conflict.mine.id === conflict.theirs.id ? '，别的成交都留着' : '，两次开仓都还在'}。` : conflict.alike ? '两边各记了一笔很像的，日期或费用有出入。是同一笔吗？' : leadOf(conflict) || (overSettled(conflict) ? '两边了结的合起来比开仓的多，选一边的留下。' : LEAD[conflict.kind]);
  const card = (side) => {
    const on = now === side; const at = count ? '' : whenOf(conflict.at[side === 'mine' ? 0 : 1], view.today);
    return html`<button type="button" class="version" role="radio" aria-checked="${on ? 'true' : 'false'}" data-a="form:pick:${index}:${side}"><span class="versionHead"><strong>${conflict.split && side !== 'both' ? `是同一次，用${sideName(side, source)}的` : count ? (side === 'both' ? (conflict.next ? '是两次，都留着' : '是两笔，都留着') : conflict.next ? '是同一次，留一次' : conflict.alike ? '是同一笔，用云端的' : '是同一笔，留一笔') : sideName(side, source)}</strong><small>${at}</small><i aria-hidden="true">${on ? icon('check', 17) : ''}</i></span>${count ? (side === 'both' ? (conflict.alike ? html`<small class="cap">这台设备记的</small>${inside(conflict, 'mine', context)}` : '') : inside(conflict, conflict.split ? side : 'theirs', context)) : inside(conflict, side, context)}</button>`;
  };
  return html`<section class="conflict" role="radiogroup" aria-label="${title}"><div class="section"><h2>${title}</h2><span class="cap">${note}</span></div><div class="inset"><p class="hint plain">${!now && askAgain(ui.choices, conflict) ? '刚才选过以后，这一处又变了，重新选一次。' : ''}${lead}</p>${optionsOf(conflict).map(card)}</div></section>`;
}
const saveText = ({ conflicts, source }, ui) => {
  const left = conflicts.filter((item) => !chosenOf(ui, item)).length; if (left) return `还有 ${left} 处要选`;
  const sides = new Set(conflicts.map((item) => chosenOf(ui, item)));
  return conflicts.some(asksCount) || sides.size > 1 ? '按选好的保存' : `保留${sideName([...sides][0], source)}的版本`;
};

const books = (context) => {
  const { sync: { status }, view, f, feeds, ui, ledger } = context;
  if (ui.seenBook?.at !== status.version) ui.seenBook = { at: status.version, view: previewOf(status.theirs, feeds()) };
  const now = ui.book === 'theirs' ? 'theirs' : 'mine'; const { gap } = status;
  const card = (side, snapshot, own) => html`<button type="button" class="version" role="radio" aria-checked="${now === side ? 'true' : 'false'}" data-a="form:book:${side}"><span class="versionHead"><strong>${sideName(side)}</strong><small>${whenOf(snapshot.ledgerInfo.savedAt, view.today)}</small><i aria-hidden="true">${now === side ? icon('check', 17) : ''}</i></span>${balances(snapshot, own, f, view.today)}</button>`;
  return html`${inset(html`${hint(gap ? '这台设备换过账本，和云端接不上了。选一份接着用，另一份会留在副本里。' : '这是两本不同的账，不会合在一起。选一本接着用，另一本会留在副本里。')}
    ${gap && (gap.more || gap.less || gap.changed) ? kv('两边相差', [gap.less ? `这台设备多 ${gap.less} 笔` : '', gap.more ? `云端多 ${gap.more} 笔` : '', gap.changed ? `${gap.changed} 笔内容不同` : ''].filter(Boolean).join('，')) : ''}
    <div role="radiogroup" aria-label="用哪一份账本">${card('mine', ledger.snapshot, view)}${card('theirs', status.theirs, ui.seenBook.view)}</div>
    <div class="formNote" role="alert"></div><div class="adopt">${primary(`使用${sideName(now)}的账本`, 'form:choose')}</div>`, 'bottom')}`;
};

export function syncing(context) {
  const { sync, demo, view, ui, ledger } = context;
  if (demo || !sync) return away();
  const { status } = sync; const [title, text] = wordsOf(status, view.today);
  const hero = html`<div class="hero textHero"><div class="cap" role="status">波普账本 · 同步状态</div><h2>${title}</h2><p>${text}</p></div>`;
  const preview = sync.preview ? html`${row({ action: 'device', lead: symbolIcon('home'), title: sync.preview.second ? '回到第一台设备' : '换到第二台设备', note: '预览用，方便试两台设备同步' })}${hint('预览里的云端也在这台设备的隔离副本里，不联网，也不会动真实的云端。', 'plain')}` : '';
  // 正式版要有授权码才连得上云端。预览的云端在本机，没有这一项
  const { access } = sync; const asking = access && (status.phase === 'denied' || !access.ready);
  const token = asking ? html`${field('GitHub 授权码', 'token', { type: 'password', extra: html`autocapitalize="off" autocorrect="off" spellcheck="false"` })}${hint('只存在这台设备上，只发给 GitHub。给它私有账本那一个仓库的读写权限就够了。', 'plain')}` : '';
  if (status.phase === 'denied' && access) return html`${hero}${inset(html`${token}<div class="formNote" role="alert"></div>${primary('重新授权', 'form:grant')}${row({ action: 'form:disable', lead: symbolIcon('x'), title: '关闭同步', note: '两边的账都留着' })}`, 'bottom')}`;
  if (status.phase === 'off') return html`${hero}${inset(html`${token}<div class="formNote" role="alert"></div>${primary('开启同步', 'form:enable')}${hint('先存在这台设备上，再传到你的私有云端。断网照常记，联网后自动接着传。', 'plain')}${access?.ready ? row({ action: 'form:revoke', lead: symbolIcon('x'), title: '移除授权码', note: '从这台设备上删掉，账都留着' }) : ''}${preview}`, 'bottom')}`;
  if (status.phase === 'conflict' && status.first) return html`${hero}${adoption(context, { choice, titleOf, labels: LABELS, shown, preview })}`;
  delete ui.listed;
  if (status.phase === 'conflict') return html`${hero}${status.conflicts.map((item, index) => choice(item, index, context))}${inset(html`<div class="formNote" role="alert"></div>${primary(saveText(status, ui), 'form:resolve')}${row({ action: 'go:backup', lead: symbolIcon('hist'), title: '查看本地副本', note: '没选的那份也会留在这里' })}${preview}`, 'bottom')}`;
  if (status.phase === 'books') return html`${hero}${books(context)}${preview ? inset(preview, 'bottom') : ''}`;
  if (status.phase === 'broken') return html`${hero}${inset(html`<div class="formNote" role="alert"></div>${primary('用这台设备的重新上传', 'form:again')}${preview}`, 'bottom')}`;
  return html`${hero}${inset(html`<div class="formNote" role="alert"></div>${row({ action: 'form:check', lead: symbolIcon('cloud'), title: '现在同步一次', note: '平时会自动同步，不用点' })}${untouched(ledger.snapshot) ? '' : row({ action: 'go:backup', lead: symbolIcon('hist'), title: '查看本地副本', note: '自动留在这台设备上' })}
    ${row({ action: 'form:disable', lead: symbolIcon('x'), title: '关闭同步', note: '两边的账都留着' })}${preview}`, 'bottom')}`;
}

export function connectSync(main, tools) {
  const { ui, sync } = tools.getContext();
  if (!sync) return { refresh: tools.redraw, act() {}, stop() {} };
  let busy = false; let stopped = false;
  const redraw = () => {
    if (stopped) return;
    const name = main.contains(document.activeElement) ? document.activeElement.closest('[data-a]')?.dataset.a : '';
    tools.redraw();
    if (name) main.querySelector(`[data-a="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
  };
  const said = { synced: '已同步', offline: '现在离线，联网后自动同步', pending: '稍后自动同步' };
  async function wait(text, work, done = () => {}) {
    if (busy) return;
    busy = true; const button = main.querySelector('.primary'); if (button) { button.disabled = true; button.textContent = text; }
    const status = await work().catch(() => sync.status);
    busy = false; done(status); redraw();
    if (said[status.phase]) tools.notice(said[status.phase]);
  }
  /* 停到还没选的那一处 */
  const show = (at) => { const card = main.querySelector(`[data-a^="form:pick:${at}:"]`); card?.scrollIntoView({ block: 'center' }); card?.focus({ preventScroll: true }); };
  /* 存好了才忘掉选过什么。没连上的留着，联网后不会悄悄变回默认的 */
  const done = (next) => { if (next.phase !== 'conflict' && !next.unsettled) { delete ui.choices; delete ui.each; } };
  /* 填了一半的授权码不能被重画清掉 */
  const typed = () => main.querySelector('[name=token]')?.value.trim() || '';
  /* 收下授权码。没填就停在原处说一声 */
  function granted() {
    if (!main.querySelector('[name=token]')) return true;
    const note = (text) => { main.querySelector('.formNote').innerHTML = hint(text); };
    if (!typed()) { note('先填授权码。'); main.querySelector('[name=token]').focus(); return false; }
    if (/[^\x21-\x7e]/.test(typed())) { note('授权码里有不认识的字符，重新复制一次。'); return false; }
    if (!sync.access.save(typed())) { note('这台设备存不下授权码，清出一点空间再试。'); return false; }
    return true;
  }
  // 打开这一页时查一次，重画时不再查
  if (!ui.checked) { ui.checked = true; void sync.check(); }
  return {
    refresh() { if (!busy && !typed()) redraw(); },
    async act(name, value) {
      if (busy) return;
      const { status } = sync;
      if (name === 'pick') { const [index, side] = value.split(':'); const item = (ui.listed || status.conflicts)[Number(index)]; if (item) { ui.choices = choose(ui.choices, item, side); redraw(); } }
      else if (name === 'book') { ui.book = value; redraw(); }
      else if (name === 'enable') { if (granted()) await wait('正在开启', () => sync.enable()); }
      else if (name === 'grant') { if (granted()) await wait('正在连接', () => sync.check()); }
      else if (name === 'revoke') { sync.access.clear(); redraw(); tools.notice('已移除授权码'); }
      else if (name === 'check') await wait('', () => sync.check());
      else if (name === 'disable') { await sync.disable(); redraw(); tools.notice('已关闭同步'); }
      else if (name === 'again') await wait('正在上传', () => sync.choose('mine'));
      else if (name === 'resolve') {
        const open = status.conflicts.findIndex((item) => !chosenOf(ui, item)); if (open >= 0) { show(open); return; }
        // 按下就是选定了看着的这几处，默认的也算
        const choices = Object.fromEntries(status.conflicts.map((item) => [item.key, chosenOf(ui, item)])); status.conflicts.forEach((item) => { ui.choices = choose(ui.choices, item, choices[item.key]); });
        await wait('正在保存', () => sync.resolve(choices), done);
        if (sync.status.phase === 'conflict' && sync.status.conflicts.some((item) => askAgain(ui.choices, item))) tools.notice('内容又有变化，再看一遍');
      }
      else if (name === 'adopt') {
        const plan = planOf(tools.getContext());
        if (plan.open.length) { show(ui.listed.indexOf(plan.open[0])); return; }
        const many = status.conflicts.some((item) => item.calm);
        await wait('正在保存', () => sync.resolve(plan.choices, plan.late), (next) => { delete ui.plan; done(next); });
        // 没有连上，或者期间有一边又变了，都没有采用。采用了、只是还没传上去的，账已经在这台设备上了
        const { status: now } = sync;
        if (now.phase === 'offline' && now.unsettled) tools.notice('现在离线，还没有采用。联网后再按一次');
        else if (now.phase === 'conflict') tools.notice('内容又有变化，再看一遍');
        else if (many && !now.unsettled) tools.notice(now.phase === 'synced' ? '已采用云端更正' : '已采用云端更正，稍后自动上传');
      }
      else if (name === 'choose') await wait('正在保存', () => sync.choose(ui.book === 'theirs' ? 'theirs' : 'mine'), () => { delete ui.book; delete ui.seenBook; });
    },
    stop() { stopped = true; }
  };
}

/* ── 公开观察名单 ── */
export function watchlist(context) {
  const { demo, publicList, view, ui, nameOf } = context;
  if (demo || !publicList) return away();
  const own = held(view).map((item) => item.symbol);
  if (!own.length) return empty('还没有持仓', '有了持仓，才用得上这份名单。', 'list');
  if (ui.failed) return empty('名单没有取到', '不影响账本，联网后再打开。', 'list', ['再取一次', 'form:load']);
  if (!ui.known) return inset(hint('正在查看…', 'plain'));
  const known = new Set(ui.known); const fresh = own.filter((symbol) => !known.has(symbol)); const picked = fresh.filter((symbol) => ui.picked?.includes(symbol));
  const line = (symbol, side, action = '') => (action ? html`<button type="button" class="row" role="switch" aria-checked="${picked.includes(symbol) ? 'true' : 'false'}" data-a="${action}">${mark(symbol, nameOf(symbol))}<span class="grow"><strong>${nameOf(symbol)}</strong><small>${code(symbol)}</small></span>${side}</button>` : row({ lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: code(symbol), side }));
  return html`${block('还没有公开', html`${fresh.length ? fresh.map((symbol) => line(symbol, badge(picked.includes(symbol) ? '公开' : '不公开', picked.includes(symbol) ? 'open' : ''), `form:toggle:${symbol}`)) : hint('持仓里的证券都已经在名单上，不用再加。', 'plain')}
      ${fresh.length ? html`${hint('名单上的证券会自动更新行情。只会发送你点过的证券代码，不含股数、金额和账本。公开以后不会自动撤回。')}<div class="formNote" role="alert"></div>${picked.length ? primary(`公开这 ${picked.length} 只的代码`, 'form:publish') : ''}` : ''}`, { side: `${fresh.length} 只` })}
    ${own.length > fresh.length ? block('已经公开', html`${own.filter((symbol) => known.has(symbol)).map((symbol) => line(symbol, ''))}`, { side: `${own.length - fresh.length} 只` }) : ''}`;
}
export function connectWatchlist(main, tools) {
  const { ui, publicList, demo } = tools.getContext();
  if (demo || !publicList) return { refresh: tools.redraw, act() {}, stop() {} };
  let busy = false; let stopped = false;
  const load = async () => { const known = await publicList.read().catch(() => null); if (stopped) return; ui.known = known; ui.failed = !known; tools.redraw(); };
  if (!ui.known && !ui.failed) void load();
  return {
    refresh() { if (!busy) tools.redraw(); },
    async act(name, value) {
      if (busy) return;
      if (name === 'load') { delete ui.failed; tools.redraw(); }
      else if (name === 'toggle') { const picked = ui.picked || []; ui.picked = picked.includes(value) ? picked.filter((symbol) => symbol !== value) : [...picked, value]; tools.redraw(); main.querySelector(`[data-a="form:toggle:${CSS.escape(value)}"]`)?.focus({ preventScroll: true }); }
      else if (name === 'publish' && ui.picked?.length) {
        const button = main.querySelector('.primary'); busy = true; button.disabled = true; button.textContent = '正在公开'; const list = [...ui.picked];
        const known = await publicList.publish(list).catch(() => null);
        busy = false;
        if (known) { ui.known = known; ui.picked = []; tools.notice(`已公开 ${list.length} 只的代码`); if (!stopped) tools.redraw(); return; }
        if (stopped) { tools.notice('没有公开成，名单没有变'); return; }
        tools.redraw(); main.querySelector('.formNote').innerHTML = hint('没有公开成，名单没有变。再点一次就行。');
      }
    },
    stop() { stopped = true; }
  };
}
