/* 几个页面共用的取名、口径提示和行 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel, localTime } from '../ui/format.js';
import { arrow, badge, hint, inset, primary, row, symbolIcon } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { mark } from '../ui/marks.js';
import { sumOf } from '../selectors/dividends.js';
import { ASKS, NOTES } from '../selectors/history.js';

const EPSILON = 0.000001;
export const RANGES = ['近 7 天', '本月', '近 3 个月', '今年'];
/* 待核对：派付日已到，还没确认收到。待派付：已除权，派付日没到 */
export const DIVIDEND_STATUS = {
  received: ['已到账', 'done', '实收'], due: ['待核对', 'warn', '派付'], pending: ['待派付', 'open', '预计派付'],
  announced: ['已公告', 'open', '预计派付'], forecast: ['预估', '', '预计派付']
};
export const CERTAINTY = { confirmed: '日期已公告', scheduled: '预计披露', estimated: '日期为估计', inferred: '按去年日期推算' };
export const CURRENCY = { CNY: '元', HKD: '港元', USD: '美元' };
/* 隐藏金额时不能填数，给一个显示的入口 */
export const locked = (text = '显示金额后就可以记账。') => html`<div class="blank">${icon('off', 32)}<h2>金额已隐藏</h2><p>${text}</p>${primary('显示金额', 'mask')}</div>`;
export const code = (symbol) => symbol.replace(/\.(SH|SZ|HK)$/, '');
export const held = (view) => view.holdings.filter((item) => item.shares > EPSILON);
/* 没有中文名时显示代码，代码和后面的中文之间留空 */
export const names = (list, nameOf) => list.map(nameOf).join('、').replace(/(\w)$/, '$1 ');

/* 有没有记下任何资产或负债。只看净资产不行，股票和负债正好抵消时也是 0 */
export const hasAssets = (view) => held(view).length > 0 || view.totals.cashCny !== null || Boolean(view.totals.inTransitCny || view.totals.liabilityCny || view.totals.optionCny);
/* 没填现金时，净资产只是其余部分，要写在数字旁边。现金填了 0 也算填了；账本还是空的就不必说 */
export const netCaption = (view, text) => `${text}${view.totals.cashCny === null && hasAssets(view) ? ' · 未含现金' : ''}`;
/* 行情出了什么状况，只说最要紧的一句。这是系统的事，不请使用者处理；是哪几家、价格从哪来，在数据详情里看 */
export function marketNote({ view, nameOf }) {
  const { missingPrice, missingPrevious, defaultFx, savedFx } = view.completeness;
  const { market, today } = view;
  if (!held(view).length) return '';
  const old = view.sources.prices.filter(({ state }) => state === 'ledger' || state === 'lagging').map((item) => item.symbol);
  const who = (list) => (list.length === 1 ? names(list, nameOf) : `${list.length} 只持仓`);
  const currency = (list) => [...new Set(held(view).filter((item) => list.includes(item.symbol)).map((item) => ({ HKD: '港元', USD: '美元' })[item.currency]))].join('和');
  if (missingPrice.length) return `${who(missingPrice)}暂无报价，净资产暂不合计。`;
  if (old.length && old.length + missingPrice.length === held(view).length) return '行情未更新，按上次报价估算。';
  if (market.stale) return market.date ? `行情未更新，按 ${datedLabel(market.date, today)}报价估算。` : '行情没有写明日期，按现有报价估算。';
  if (market.ahead) return '行情日期有误，按现有报价估算。';
  if (old.length) return `${who(old)}报价未更新，按上次报价估算。`;
  if (defaultFx.length) return `${currency(defaultFx)}汇率暂缺，按默认汇率估算。`;
  if (savedFx.length) return `${currency(savedFx)}汇率未更新，按上次汇率估算。`;
  return missingPrevious.length ? `${who(missingPrevious)}缺昨收价，涨跌暂不合计。` : '';
}
/* 和云端还有没选的（K1-2）：这时页面上的是这台设备的数，没有和云端核对过。写清来源，点进去看两边各是多少。
   只认云端那边的；没有开同步、演示账本都没有这回事 */
export const unsettled = ({ sync, demo }) => (demo ? null : sync?.status?.unsettled || null);
const checkedAt = ({ at }, today) => { if (!at) return ''; const { date, time } = localTime(at); return ` · ${date === today ? '今天' : datedLabel(date, today)} ${time}`; };
export const ownNote = (context) => { const found = unsettled(context); return found ? html`<button type="button" class="notice ownNote" data-a="go:sync"><span>这台设备的数，${found.kind === 'books' ? '和云端的账不一样' : `和云端还有 ${found.count} 处不同`}${checkedAt(found, context.view.today)}</span>${arrow()}</button>` : ''; };
/* 收益前面加的两个字 */
export const ownWord = (context) => (unsettled(context) ? '本机' : '');

/* 总览金额下面的一行小字，点开是数据详情。只在总览出现一次，其它页不再重复。
   汇率沿用上次的、数字都还在，就不在这里说。只有记录本身有错、要使用者改的，才用醒目的提示框 */
export function notice(context) {
  const { inventoryValid, oversoldOn, savedFx } = context.view.completeness;
  const { prices } = context.view.sources;
  const note = savedFx.length && !prices.length && !context.view.market.stale && !context.view.market.ahead ? '' : marketNote(context);
  return html`${note ? html`<button type="button" class="notice" data-a="go:data"><span>${note}</span>${arrow()}</button>` : ''}${inventoryValid ? '' : inset(hint(`${dayLabel(oversoldOn)}的卖出超过了当时持股，请核对这天前后的买卖记录。`, 'warn'))}`;
}

/* 合计算不全时，知道的那部分仍然给出来 */
export const knownPart = (amount, f) => html`<span>已知部分 ${f.cash(amount)}</span>`;

/* 区间里的原因分成三类：请使用者核对的、程序估算的、只作说明的 */
const NET_CODES = new Set(['quotes-stale', 'quotes-ahead', 'quotes-saved', 'fx-saved', 'fx-default', 'fx-unproven', 'net-mismatch', 'net-unproven']);
export function sortReasons({ reasons }) {
  const asks = reasons.filter((item) => ASKS.has(item.code));
  const rest = reasons.filter((item) => !ASKS.has(item.code));
  const doubts = rest.filter((item) => !NOTES.has(item.code));
  // 前几种会让净资产变化也不准，其余只影响收益
  return { asks, rest, netRough: doubts.some((item) => NET_CODES.has(item.code)), returnRough: doubts.length > 0 };
}
export const isMarket = (code) => /^(quotes-|fx-(saved|default)|price-missing)/.test(code);
/* 估算的数字前面加个“约” */
export const rough = (value, yes) => (yes ? html`<small class="rough">约</small>${value}` : value);

/* 涨跌属于哪一天，以成交日为准；没写成交日的，只说最近交易日，写明日期不明，不拿刷新文件的那天顶上。不是今天的就写那一天，不叫今日。
   各市场不是同一天的，合计照给，标题写明是各自最近的交易日，日期在数据详情里 */
export function dailyTitle({ market, sources: { days }, today }) {
  if (days.vague && market.date && !market.ahead) return '最近交易日涨跌 · 日期不明';
  if (days.mixed) return days.markets.length > 1 ? '各市场最近交易日涨跌' : '最近交易日涨跌';
  const date = days.on || market.date;
  return market.isToday ? '今日股票涨跌' : date && !market.ahead ? `${datedLabel(date, today)}股票涨跌` : '股票涨跌';
}
/* 有几只算不出当天涨跌时，合计不给，算得出的那些仍写出来，标明是已知的 */
export const dailyValue = (view, f) => {
  const { market, totals } = view;
  if (market.dailyPnlCny === null && held(view).some((item) => item.dailyPnlCny !== null)) return html`<b class="${f.tone(totals.knownDailyPnlCny)}"><small class="rough">已知</small>${f.cash(totals.knownDailyPnlCny, { plus: true })}</b>`;
  return html`<b class="${f.tone(market.dailyPnlCny)}">${f.cash(market.dailyPnlCny, { plus: true })}</b>${market.dailyRate === null ? '' : html`<b class="${f.tone(market.dailyPnlCny)}">${f.percent(market.dailyRate, { plus: true })}</b>`}`;
};

/* 几笔一起到了派付日，合成一行，点开一次核对完。默认只含最近的，标题写几笔，点进去就是那几笔；台账用 all，含更早的 */
export const waitingRow = (items, { f }, scope = '') => row({ action: scope ? `sheet:receipts:${scope}` : 'sheet:receipts', lead: symbolIcon('div'), title: `${items.length} 笔股息待核对`, note: '一起核对', value: f.cash(sumOf(items)) });
export function payoutRow(item, { f, nameOf, view }) {
  const [text, cls, verb] = DIVIDEND_STATUS[item.status] || ['状态未知', '', ''];
  return row({ action: `sheet:payout:${item.sourceId}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${datedLabel(item.payDate || item.exDate, view.today)} ${verb}${item.late ? ' · 清仓后到账' : ''}`, side: badge(text, cls), value: f.cash(item.netCny) });
}
