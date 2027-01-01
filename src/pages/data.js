/* 数据详情（D3）。行情、汇率、成本、快照和公开资料的来源与时间都写在这一页，别处只留影响总额的一句。
   系统自己能补的写明会自动补，不列成待办。这一页不出现金额和股数。 */
import { html } from '../ui/html.js';
import { datedLabel, localTime } from '../ui/format.js';
import { badge, block, hint, inset, kv, primary, row, symbolIcon } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { RANGES, held, names, sortReasons } from './shared.js';

const FEW = 5;
const MARKET = { CNY: 'A 股', HKD: '港股', USD: '美股' };
const some = (items) => items.filter(Boolean);
const LATE = 5; // 晚不到几分钟不提
/* 哪一刻取到的价格：今天的只写几点几分 */
const momentLabel = (at, today) => { const { date, time } = localTime(at); return date === today ? time : `${datedLabel(date, today)} ${time}`; };
/* 几只的时间一样才写出来，不一样的统称 */
const keptText = (left, today) => { const times = [...new Set(left.map(({ at }) => (at ? momentLabel(at, today) : '')))]; return times.length === 1 && times[0] ? `${times[0]} 取到的报价` : '上次取到的报价'; };
const keep = (what) => `沿用${/^\d/.test(what) ? ' ' : ''}${what}`;
const waitingOf = ({ view, feeds }) => { const list = feeds?.().waiting || []; const own = new Set(held(view).map((item) => item.symbol)); return list.filter((item) => own.has(item.symbol)); };

/* 手动更新以后说的那一句（K2b-01、02）。只说持有的这几只，没取到的不说已更新 */
export function reloadText(answer, { nameOf, today }) {
  const { status, left = [], moved = false } = typeof answer === 'string' ? { status: answer } : answer || { status: 'failed' };
  const who = left.length === 1 ? names([left[0].symbol], nameOf) : `${left.length} 只`;
  if (status === 'partial') return moved ? `已更新，${who}${keep(keptText(left, today))}` : `${who}这次没有取到，${keep(keptText(left, today))}`;
  if (status === 'failed' && left.some(({ at }) => at)) return `这次没有取到，${keep(keptText(left, today))}`;
  return { updated: '已更新', same: '已经是最近一次的数据', others: '报价已是最近一次，公开资料没有取全' }[status] || '没有取到，联网后会自动再试';
}

const isOld = ({ state }) => state === 'ledger' || state === 'lagging';

/* 现在是什么情况、影响什么、接下来会怎样。只说最要紧的一件 */
export function dataState({ view, nameOf, feeds }) {
  const { market, sources, completeness, today, reports, business } = view;
  const own = held(view);
  const of = (test) => sources.prices.filter(test).map((item) => item.symbol);
  const who = (list) => (list.length === 1 ? names(list, nameOf) : `${list.length} 只持仓`);
  const [missing, old, previous] = [of(({ state }) => state === 'missing'), of(isOld), of(({ state }) => state === 'previous')];
  if (!own.length) return { ok: true, title: '还没有持仓', text: '买入后，报价、派息和财报日期都会自动获取。' };
  if (missing.length) return { title: `${who(missing)}暂无报价`, text: '净资产暂不合计，其余照常。取到报价后自动补上。' };
  if (old.length === own.length) return { title: '这次没有取到行情', text: '先用上次的报价估算，取到后自动换上。' };
  if (market.stale) return { title: market.date ? `行情停在 ${datedLabel(market.date, today)}` : '行情没有写明日期', text: '先用这份报价估算，有新行情会自动换上。' };
  if (market.ahead) return { title: '行情日期有误', text: '先用这份报价估算，下次更新后自动纠正。' };
  if (old.length) return { title: `${who(old)}用的是上次报价`, text: '当天涨跌先算其余的，净资产照常。取到后自动换上。' };
  if (completeness.defaultFx.length) return { title: '汇率暂时没有取到', text: '外币持仓先按默认汇率估算，取到后自动换上。' };
  // 直取没取到、仍用着旧价的。自动会再试，不另外要使用者做什么
  const waiting = waitingOf({ view, feeds });
  if (waiting.length) return { ok: true, title: `${waiting.length === own.length ? '' : who(waiting.map((item) => item.symbol))}这次没有取到新报价`, text: `${keep(keptText(waiting, today))}，稍后自动再试。` };
  if (previous.length) return { title: `${who(previous)}缺昨收价`, text: '只影响当天涨跌，净资产照常。' };
  if (completeness.savedFx.length) return { title: '汇率用的是上次的', text: '外币持仓按上次汇率估算，取到后自动换上。' };
  if (!reports.loaded || !business.loaded) return { title: '公开资料没有取全', text: '不影响账本，联网后自动再取。' };
  return { ok: true, title: '行情已更新', text: '持仓的报价和汇率都已取到。' };
}

const REASON = {
  missing: () => ['行情里暂时没有它的价格', '缺报价'],
  ledger: () => ['用账本上次保存的报价', '旧报价'],
  lagging: ({ date }, today) => [`报价停在 ${datedLabel(date, today)}`, '旧报价'],
  previous: () => ['只影响当天涨跌', '缺昨收'],
  kept: ({ at }, today) => [at ? `${momentLabel(at, today)} 取到的报价` : '上次取到的报价', '沿用']
};

function quotes(context) {
  const { view, f, ui, nameOf } = context;
  const { market, sources, today } = view;
  const own = held(view);
  const line = (item) => { const [note, text] = REASON[item.state](item, today); return row({ action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note, side: badge(text) }); };
  // 全部都是上次的报价时，上面已经说了，不再逐只列
  let list = sources.prices.length === own.length && sources.prices.every(({ state }) => state === 'ledger') ? [] : sources.prices;
  // 其中几只这次没取到的逐只写；一只都没取到，时间又都一样，上面已经说了
  const waiting = waitingOf(context); const listed = new Set(list.map((item) => item.symbol));
  if (waiting.length < own.length || new Set(waiting.map(({ at }) => at)).size > 1) list = [...list, ...waiting.filter((item) => !listed.has(item.symbol)).map((item) => ({ ...item, state: 'kept' }))];
  const shown = ui.quotes ? list : list.slice(0, FEW);
  const rate = (label, { value, source }) => row({ lead: symbolIcon('cash'), title: label, note: source === 'default' ? '没有取到，按默认汇率估算' : source === 'ledger' ? '账本上次保存' : sources.ratesOn ? `${datedLabel(sources.ratesOn, today)}更新` : '', value: f.rate(value) });
  const currencies = new Set(own.map((item) => item.currency));
  // 各市场不是同一天，或者有没写成交日的，按市场分开写
  const split = sources.days.mixed || sources.days.markets.some((item) => item.vague);
  // 直接取到报价的市场写到几点几分，已经收盘的只写哪天收盘；其余市场照旧只写哪天成交
  const clock = (sources.clock || []).map(({ currency, at, on, closing, late }) => { const { date, time } = localTime(at); return `${MARKET[currency]} ${closing ? `${datedLabel(on, today)}收盘` : `${date === today ? '' : `${datedLabel(date, today)} `}${time}${late >= LATE ? `，晚 ${late} 分钟` : ''}`}`; });
  const timed = new Set((sources.clock || []).map((item) => item.currency));
  const dayOnly = clock.length || split ? sources.days.markets.filter((item) => !timed.has(item.currency)).map(({ currency, dates, vague }) => `${MARKET[currency]} ${[...dates.map((date) => datedLabel(date, today)), ...(vague ? [dates.length ? '部分日期不明' : '日期不明'] : [])].join('、')}`) : [];
  return block('行情与汇率', html`${row({ lead: symbolIcon('line'), title: '股票报价', note: sources.days.on && !split && !clock.length ? `${own.length} 只 · 最近成交 ${datedLabel(sources.days.on, today)}` : `${own.length} 只`, value: market.loaded && sources.heldOn ? datedLabel(sources.heldOn, today) : '没有取到', valueNote: market.loaded && sources.heldOn ? `${sources.heldTime} 更新` : '' })}
    ${clock.length || split ? row({ lead: symbolIcon('hist'), title: clock.length ? '市场最近报价' : '最近交易日', note: [...clock, ...dayOnly].join(' · ') }) : ''}
    ${shown.map(line)}${list.length > shown.length ? row({ action: 'toggle:quotes', lead: symbolIcon('down'), title: `其余 ${list.length - shown.length} 只` }) : ''}
    ${currencies.has('HKD') ? rate('港元兑人民币', market.rates.HKD) : ''}${currencies.has('USD') ? rate('美元兑人民币', market.rates.USD) : ''}`, { side: '更新', action: 'reload' });
}

function records({ view, ledger, demo }) {
  const { completeness, totals, today, snapshotDates } = view;
  const own = held(view);
  const lacking = own.filter((item) => item.costCoverage !== 'complete').length;
  const last = [...snapshotDates].sort().at(-1);
  // 各段里对不上的记录多有重复，只说最多的那一段。超卖上面单独列了
  const gaps = view.history.ranges.map((item, index) => ({ index, count: sortReasons(item).asks.filter((reason) => reason.code !== 'oversold').length })).sort((left, right) => right.count - left.count)[0];
  return block('账本记录', some([
    completeness.inventoryValid ? null : row({ action: 'go:records', lead: symbolIcon('receipt'), title: '买卖记录', note: `${datedLabel(completeness.oversoldOn, today)}的卖出超过了当时持股`, side: badge('需要核对', 'warn') }),
    own.length ? row({ action: lacking ? 'go:costs' : '', lead: symbolIcon('pie'), title: '买入成本', note: lacking ? `${lacking} 只还没有，补上就能看到盈亏` : `${own.length} 只都有完整成本` }) : null,
    row({ action: 'go:allocation', lead: symbolIcon('wallet'), title: '现金', note: totals.cashCny === null ? '没有填写，净资产不含现金' : '已计入净资产' }),
    row({ action: 'go:track', lead: symbolIcon('hist'), title: '资产快照', note: last ? `${snapshotDates.length} 天 · 最近 ${datedLabel(last, today)}` : '还没有，开始记账后自动积累' }),
    gaps.count ? row({ action: `sheet:change:${gaps.index}`, lead: symbolIcon('info'), title: '收益与记录的差额', note: `${RANGES[gaps.index]}有 ${gaps.count} 处对不上，不影响净资产` }) : null,
    ledger && !demo ? row({ action: 'go:backup', lead: symbolIcon('stack'), title: '导入与备份', note: '自动留在这台设备上，也能存成文件' }) : null
  ]));
}

function publicData({ view, nameOf }) {
  const { sources: { dividends }, business, reports, today } = view;
  const own = held(view);
  if (!own.length) return '';
  const covered = own.filter((item) => business.companies[item.symbol]?.report).length;
  const updated = (date) => (date ? `${datedLabel(date, today)}更新` : '没有写明更新时间');
  const count = (list) => (list.length === 1 ? names(list, nameOf) : `${list.length} 只`);
  return block('公开资料', html`${row({ action: 'go:dividends', lead: symbolIcon('div'), title: '近 12 个月派息', note: dividends.missing.length ? `${count(dividends.missing)}暂时没有取到，股息率先留空` : dividends.kept.length ? `${count(dividends.kept)}沿用上次取到的` : `${own.length} 只都已取到` })}
    ${row({ action: 'ranking', lead: symbolIcon('book'), title: '年报', note: business.loaded ? `收录 ${covered} / ${own.length} 只 · ${updated(business.updatedOn)}` : '没有取到，联网后自动再取' })}
    ${row({ action: 'go:reports', lead: symbolIcon('report'), title: '财报日程', note: reports.loaded ? updated(reports.updatedOn) : '没有取到，联网后自动再取' })}`);
}

/* 最近一次派息比去年同期多还是少，减的在前。沿用旧版诊断的算法 */
function payoutChanges(context) {
  const { view, f, ui, nameOf } = context;
  const { cuts, raises, flatCount } = view.payoutChanges;
  const all = [...cuts, ...raises];
  if (!all.length) return '';
  const shown = ui.changes ? all : all.slice(0, FEW);
  return block('股息变动', html`${shown.map((item) => row({ action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${datedLabel(item.exDate, view.today)}除权 · 比去年同期`, value: f.percent(item.change, { plus: true }), cls: f.tone(item.change) }))}
    ${all.length > shown.length ? row({ action: 'toggle:changes', lead: symbolIcon('down'), title: `其余 ${all.length - shown.length} 只` }) : ''}
    ${flatCount ? hint(`另有 ${flatCount} 只与去年同期持平。`, 'plain') : ''}`, { side: '公司资料库', action: 'go:fundamentals' });
}

export function data(context) {
  const state = dataState(context);
  return html`<div class="hero textHero"><h2>${state.title}</h2><p>${state.text}</p></div>
    ${held(context.view).length ? '' : inset(primary('记一笔', 'go:add'), 'bottom')}${state.ok ? '' : inset(primary('重新获取', 'reload'), 'bottom')}
    ${held(context.view).length ? quotes(context) : ''}${records(context)}${publicData(context)}${payoutChanges(context)}`;
}
