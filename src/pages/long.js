/* 长期复盘（J6）：每种决定过了 30、90、180 天和一年以后，实际怎么样，换一种做法又会怎样。算法在 src/selectors/long.js。
   实际和假设始终分两栏。不能比的写明缺什么，不藏起来；不打分，也不说该怎么做。 */
import { html } from '../ui/html.js';
import { datedLabel } from '../ui/format.js';
import { block, empty, hint, inset, kv, row, segments, stat, stats, symbolIcon, tabs } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { longReview } from '../selectors/read-model.js';
import { DIMS, HORIZONS, KINDS, groupsOf, totalOf } from '../selectors/long.js';
import { tagName } from '../selectors/decisions.js';
import { whyRows } from './decisions.js';
import { RIGHT } from './options.js';
import { CURRENCY } from './shared.js';

const PLUS = { plus: true };
const RATE = { plus: true, digits: 1 };
const FEW = 12;
const known = (value) => value !== null && value !== undefined;
export const KIND_NAMES = { buy: '买入', put: '卖 Put', call: '备兑 Call', sell: '卖出' };
const OTHER = { put: '同日买入', call: '一直持股', sell: '没有卖' };
const LAST = HORIZONS.length - 1;
const spell = (index) => (index === LAST ? '一年' : HORIZONS[index]);
const MISSING = {
  early: '开始记账以前的买卖', oversold: '卖出超过了当时持股，记录要先核对', start: '没有决定那天的股价', price: '没有到期限那天的股价', rate: '没有那时的汇率', mark: '合约没了结，那天前后没有估值',
  unsettled: '合约过了到期日，到那天还没有结果', naked: '卖的时候持股不够，不算备兑', stock: '接货或交股没有对应的买卖', dividend: '没有取到这段时间的派息', payout: '有股息那时还没到账，也没有公布的金额可以估', split: '中途像是拆股或合股，股数对不上', small: '本金不够买一股'
};
const STATUS = { held: '一直持有', part: '卖了一部分', sold: '已经卖完', cash: '收回现金', open: '还没了结', assign: '', expire: '到期作废', close: '买回平仓', mixed: '分几次了结' };
const statusOf = (item) => (item.status === 'assign' ? (item.kind === 'put' ? '接货' : '交股') : STATUS[item.status]);
const MARKETS = { CN: 'A 股', HK: '港股', US: '美股' };
const rateOf = (part, item) => (part && item.capitalCny > 0 ? part.gainCny / item.capitalCny : null);

/* 没选过的，停在有结果的最长那一档 */
const longest = (review, kinds) => { for (let index = LAST; index > 0; index -= 1) if (review.samples(index).some((item) => kinds.includes(item.kind) && item.state === 'ok')) return index; return 0; };
const horizonOf = ({ ui, params }, review, kinds) => { const own = Number(ui.horizon ?? params.horizon ?? longest(review, kinds)); return HORIZONS[own] ? own : 0; };

/* 两栏：左边实际，右边假设 */
function pair(kind, total, f) {
  const lead = known(total.otherRate) ? (total.rate - total.otherRate) * 100 : null;
  const line = (...items) => html`<div class="longPair">${stats(...items)}</div>`;
  if (kind === 'buy') return line(stat('实际', f.percent(total.rate, RATE), f.tone(total.rate)), stat('收益', f.cash(total.gainCny, { ...PLUS, digits: 0 }), f.tone(total.gainCny)), stat('本金', f.cash(total.capitalCny, { digits: 0 })));
  if (kind === 'sell') return line(stat('实际', '收回现金'), stat(`假设 · ${OTHER.sell}`, f.percent(total.otherRate, RATE), f.tone(total.otherRate)), stat('多赚或少赚', f.cash(total.otherCny, { ...PLUS, digits: 0 })));
  return line(stat('实际', f.percent(total.rate, RATE), f.tone(total.rate)), stat(`假设 · ${OTHER[kind]}`, f.percent(total.otherRate, RATE), f.tone(total.otherRate)), stat('相差', html`${f.plain(lead, { plus: true, min: 1, max: 1 })}<small> 个百分点</small>`));
}
const tally = (kind, { ok, ahead }) => ({ buy: `${ok} 个里 ${ahead} 个赚了`, put: `${ok} 个里 ${ahead} 个比同日买入好`, call: `${ok} 个里 ${ahead} 个比一直持股好`, sell: `${ok} 个里 ${ahead} 个，没有卖的话会亏` })[kind];
const coverage = (total) => (total.due ? `可比 ${total.ok} / ${total.due}` : '');
function outcome(kind, list, index, { view, f }) {
  const total = totalOf(list); const next = list.filter((item) => item.state === 'pending').map((item) => item.until).sort()[0];
  const wait = total.pending ? `${total.pending} 个还没满${index === LAST ? '' : ' '}${spell(index)}，最早的到 ${datedLabel(next, view.today)}。` : '';
  if (!total.ok) return hint(`${total.missing ? `满了期限的 ${total.missing} 个都缺数据，先不比。` : ''}${wait}`, 'plain');
  return html`${pair(kind, total, f)}${hint(`${f.hidden || total.ok < 2 ? '' : `${tally(kind, total)}。`}${total.missing ? `${total.missing} 个缺数据，没有算进来。` : ''}${wait}`, 'plain')}`;
}

/* 历程页里的入口 */
export const longRow = ({ view }) => (view.trades.length || view.options.length ? row({ action: 'go:long', lead: symbolIcon('hist'), title: '长期复盘', note: '当时的决定，过一阵再看' }) : '');

export function long(context) {
  const { view } = context; const review = longReview(view);
  if (!review?.count) return empty('还没有可以复盘的决定', '记下买卖或期权，满 30 天后这里会自动比较。', 'hist');
  const index = horizonOf(context, review, KINDS); const all = review.samples(index);
  return html`${inset(segments('horizon', HORIZONS, index), 'bottom')}
    ${KINDS.map((kind) => [kind, all.filter((item) => item.kind === kind)]).filter(([, list]) => list.length).map(([kind, list]) => block(KIND_NAMES[kind], outcome(kind, list, index, context), { side: coverage(totalOf(list)), action: `long:${kind}:${index}` }))}
    ${inset(html`${hint('几种决定分开算，不能相加：同一批股票可能既在买入里，也在备兑里。', 'plain')}${row({ action: 'sheet:longInfo', lead: symbolIcon('info'), title: '怎么算的' })}`, 'bottom')}`;
}

/* ── 一种决定 ── */
const DIM_NAMES = ['仓位', '市场', '理由', '模型'];
/* 写过的理由里可能说得出操作方向，隐藏金额时一起遮住 */
const masked = html`<span class="masked" role="img" aria-label="内容已隐藏">••••</span>`;
function groupName(dim, key, { view, f }) {
  if (dim === 'bucket') return key === 'income' ? '打工仓' : '核心仓';
  if (dim === 'market') return MARKETS[key];
  if (dim === 'reason') return { none: '没写理由', late: '事后补记或改过', words: '只写了一句话' }[key] || (f.hidden ? masked : tagName(key.slice(4)));
  if (key === 'none') return '当时没有模型'; if (key === 'unclear') return '说不清是哪一版';
  const found = (view.models || []).find((item) => item.id === key); return found ? `${datedLabel(found.from, view.today)}起的一版` : '投资模型';
}
const sides = (kind, rate, otherRate, f) => (kind === 'buy' ? { value: f.percent(rate, RATE), cls: f.tone(rate) } : kind === 'sell' ? { value: f.percent(otherRate, RATE), valueNote: '没有卖', cls: f.tone(otherRate) }
  : { value: f.percent(rate, RATE), valueNote: html`${OTHER[kind]} ${f.percent(otherRate, RATE)}`, cls: f.tone(rate) });
const titleOf = (item, { f, nameOf }) => (item.option ? html`${nameOf(item.symbol)} ${f.plain(item.option.strike, { max: 4 })}` : nameOf(item.symbol));
const sampleRow = (item, context) => { const { view, f, nameOf } = context;
  const line = { action: `sheet:longSample:${item.key}`, lead: mark(item.symbol, nameOf(item.symbol)), title: titleOf(item, context) }; const on = datedLabel(item.date, view.today);
  return item.state === 'ok' ? row({ ...line, note: `${on} · ${statusOf(item)}`, ...sides(item.kind, rateOf(item.actual, item), rateOf(item.other, item), f) }) : row({ ...line, note: html`${on} · ${MISSING[item.missing]}` }); };

export function longKind(context) {
  const { view, f, ui, params } = context; const { kind } = params; const review = longReview(view);
  if (!KINDS.includes(kind) || !review) return empty('没有这一种', '', 'hist');
  const index = horizonOf(context, review, [kind]); const list = review.samples(index).filter((item) => item.kind === kind); const [ok, missing] = ['ok', 'missing'].map((state) => list.filter((item) => item.state === state));
  const dims = DIMS.map((name, at) => [name, DIM_NAMES[at]]).filter(([name]) => name !== 'model' || view.models?.length); const at = Math.min(ui.dim ?? 0, dims.length - 1); const [dim] = dims[at]; const shown = ui.allSamples ? ok : ok.slice(0, FEW);
  return html`${inset(segments('horizon', HORIZONS, index), 'bottom')}
    ${block(KIND_NAMES[kind], outcome(kind, list, index, context), { side: coverage(totalOf(list)) })}
    ${ok.length ? html`<section class="rule">${tabs('dim', dims.map(([, name]) => name), at, 'fluid')}${inset(groupsOf(list, dim).map((group) => row({ title: groupName(dim, group.key, context), note: `可比 ${group.ok} / ${group.due}`, ...(group.ok ? sides(kind, group.rate, group.otherRate, f) : { value: '缺数据' }) })), 'bottom')}</section>
      ${block('逐个看', html`${shown.map((item) => sampleRow(item, context))}${ok.length > shown.length ? html`<button type="button" class="quiet" data-a="toggle:allSamples">再看 ${ok.length - shown.length} 个</button>` : ''}`)}` : ''}
    ${missing.length ? block('没有算进来', html`${(ui.allMissing ? missing : missing.slice(0, FEW)).map((item) => sampleRow(item, context))}${missing.length > FEW && !ui.allMissing ? html`<button type="button" class="quiet" data-a="toggle:allMissing">再看 ${missing.length - FEW} 个</button>` : ''}`, { side: `${missing.length} 个` }) : ''}
    ${inset(row({ action: `sheet:longInfo:${kind}`, lead: symbolIcon('info'), title: '怎么算的' }), 'bottom')}`;
}

/* ── 一个样本 ── */
const LINE = { premium: '权利金', settle: '了结的收付和费用', owed: '没了结的负债', stock: '股票涨跌', dividend: '股息', fee: '估计的手续费' };
const column = (part, item, f) => html`${part.lines.map(({ key, cny }) => kv(LINE[key], f.cash(cny, PLUS), f.tone(cny)))}${kv('合计', html`${f.cash(part.gainCny, PLUS)} · ${f.percent(rateOf(part, item), RATE)}`, f.tone(part.gainCny))}`;
/* 估股息用的税率是从哪里来的 */
const taxWords = ({ taxRates, taxLater, laterRates, laterFrom }, f, on) => {
  const said = (rates) => rates.map((rate) => `${f.plain(rate * 100, { max: 2 })}%`).join('、');
  if (!taxLater) return taxRates.some((rate) => rate > 0) ? `税率用到那天为止账上的 ${said(taxRates)}。` : '那天为止账上没有要扣的税，按不扣税算。';
  return `${taxRates.length ? `税率有的用到那天为止账上的 ${said(taxRates)}，其余的那时没有记下` : '那时的税率没有记下'}，用的是后来最早留下的 ${said(laterRates)}。出自 ${on(laterFrom.on)}的${laterFrom.from === 'day' ? '每日快照' : '持仓设置'}。`;
};
export function longSample(context) {
  const { view, f, nameOf, params } = context; const item = longReview(view)?.find(params.id);
  if (!item || item.state === 'pending') return { title: '长期复盘', body: empty('没有找到这一个', '它可能已经改过或删掉了。', 'hist') };
  const on = (date) => datedLabel(date, view.today); const { option, trade } = item; const money = (point) => html`${f.plain(point.price, { min: 2, max: 3 })} ${CURRENCY[option?.currency || trade.currency]}`;
  const link = row({ action: option ? `sheet:option:${item.id}` : `sheet:trade:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: option ? html`卖出 ${RIGHT[option.right]} ${f.plain(option.strike, { max: 4 })} · ${on(option.expiry)}到期` : `${trade.side === 'sell' ? '卖出' : '买入'}` });
  const span = kv('起止', html`${on(item.date)}至 ${on(item.until)}`);
  if (item.state === 'missing') return { title: KIND_NAMES[item.kind], body: html`${link}${span}${kv('没有算进来', MISSING[item.missing])}${hint('补上这一项以后会自动算。', 'plain')}` };
  return {
    title: `${KIND_NAMES[item.kind]} · ${spell(item.horizon)}`, tall: true,
    body: html`${link}${span}${kv('本金', f.cash(item.capitalCny))}
      <h2 class="sheetTitle">实际 · ${statusOf(item)}</h2>${item.kind === 'sell' ? hint('钱已经收回来，不再随这只股票涨跌。', 'plain') : column(item.actual, item, f)}
      ${item.other ? html`<h2 class="sheetTitle">假设 · ${OTHER[item.kind]}</h2>${column(item.other, item, f)}` : ''}
      ${item.kind === 'put' ? hint(html`假设 ${on(item.date)}按 ${money(item.from)}买入 ${f.shares(item.otherShares)} 股，剩下的零头不动。${item.feeRate === null ? '那天以前没有填过费用的同市场买卖，手续费按零算。' : '手续费照那天以前最近一笔填了费用的同市场买卖。'}`, 'plain') : item.kind === 'call' ? hint(html`假设 ${f.shares(item.otherShares)} 股从 ${on(item.date)}的 ${money(item.from)}拿到 ${on(item.until)}，一股没卖。`, 'plain') : ''}
      ${item.rough ? hint('有一天休市或没有报价，用了之前几天最近的一次。', 'plain') : ''}
      ${item.guessed ? hint(html`有股息到那天还没到账，或那段时间没有持有，按公布的金额、税率和除权日的汇率估算。${taxWords(item, f, on)}`, 'plain') : ''}
      <h2 class="sheetTitle">当时</h2>${whyRows(context, item.family, item.id, item.date)}`
  };
}
const HOW = {
  buy: '从买入那天算起，本金是付出的钱，含费用。后来卖掉的，按卖出时收的钱算。先买的先卖，开始记账时就有的最先卖。',
  put: '本金是接货要用的钱：行权价乘股数。实际是权利金、了结的收付和接货以后的股票；假设是同一天拿这笔钱买入同一只股票。没接成货的一样算。',
  call: '本金是开仓那天这批股票的市值。实际是权利金加股票，交了股的停在交股价；假设是这批股票一直拿着。中途另外卖了股票的，先算没有备兑的那部分。同时开着的几张各占各的股票，一笔卖出只算一次。',
  sell: '本金是卖出收到的钱。假设是没有卖，看那批股票后来的涨跌和股息。'
};
export function longInfo({ params }) {
  const kinds = KINDS.includes(params.id) ? [params.id] : KINDS;
  return { title: '怎么算的', tall: true, body: html`${kinds.map((kind) => html`<h2 class="sheetTitle">${KIND_NAMES[kind]}</h2>${hint(HOW[kind], 'plain')}`)}
    <h2 class="sheetTitle">两边都一样的</h2>
    ${hint('同一笔本金，同一个起止日。股价用当天收盘价，休市的用之前十天内最近的一次。', 'plain')}${hint('股息按除权日算，扣掉税。到期限那天还没到账的先估，税率只看那天为止账上的，没有记下的用后来最早留下的，到账以后才用实收。外币用各自当天的汇率，折成人民币。闲着的钱不算利息和汇率变化。', 'plain')}
    ${hint('展期出去的，新的一张另算一个。权利金只算在卖期权那一个里，不进股票。', 'plain')}${hint('像是拆股、合股的不比。小比例送股和配股认不出来，会当成股价变化。打新不在这里。', 'plain')}
    <h2 class="sheetTitle">不拿后来的当成当时的</h2>${hint('只看到期限那天为止。理由要在决定当天写下，后来补的、改过又找不回原话的，另放一组。模型用当时已经写下的那一版。', 'plain')}
    ${hint('收益率是收益之和除以本金之和。清仓的、亏钱的、作废的都在里面；缺数据的不猜，逐个列出来。', 'plain')}` };
}
