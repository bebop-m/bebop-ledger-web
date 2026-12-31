/* 年度回顾里的摘要和交易两个标签（G2）。归因和持仓在 income.js */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel, localTime } from '../ui/format.js';
import { arrow, block, empty, hero, hint, inset, row, stat, stats, symbolIcon } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { yearTrades } from '../selectors/year-review.js';
import { YEARLY_NAMES } from '../selectors/yearly.js';
import { CURRENCY } from './shared.js';

const PLUS = { plus: true };
const FEW = 12; // 先列这么多笔
const known = (value) => value !== null && value !== undefined;
const recorded = (view, year, list) => list(view).some((item) => item.date.startsWith(String(year)));

/* 开头一段话：净资产变了多少，其中多少是投入，实收和打新都已经在收益里，不再加一遍 */
function digest(item, { view, f }) {
  const { startNetCny, endNetCny, netInflowCny, gainCny, dividendCny, otherCny } = item;
  const ipoCny = yearTrades(view, item.year).ipo.realizedCny;
  const moved = known(startNetCny) && known(endNetCny) ? Math.round((endNetCny - startNetCny) * 100) / 100 : null;
  const word = f.hidden ? '变化' : moved < 0 ? '减少' : '增加';
  const flow = f.hidden ? '净入金' : netInflowCny < 0 ? '净出金' : '净入金';
  const first = moved === null ? '' : html`净资产${word} ${f.cash(Math.abs(moved))}${netInflowCny ? html`，${netInflowCny > 0 && moved >= netInflowCny && !f.hidden ? '其中' : '期间'}${flow} ${f.cash(Math.abs(netInflowCny))}` : netInflowCny === 0 && item.sources.inflow !== 'none' ? '，期间净入金为零' : ''}。`;
  // 校准现金、更正负债，或手填的几项之间本来就差一点
  const other = moved !== null && known(otherCny) && Math.abs(otherCny) >= 1 ? html`另有 ${f.cash(otherCny, PLUS)} 不算收益。` : '';
  const within = [dividendCny ? html`实收股息 ${f.cash(dividendCny)}` : '', ipoCny ? html`打新收益 ${f.cash(ipoCny, PLUS)}` : ''].filter(Boolean);
  const last = known(gainCny) && within.length ? html`${within[0]}${within[1] ? html`、${within[1]}` : ''} 已计入收益。` : '';
  return first || other || last ? inset(hint(html`${first}${other}${last}`)) : '';
}

/* 十二个月的收益。还没到的、没有记录的写破折号；几个月合成一段算的占一格 */
function heat(item, { f }) {
  if (!item.periods.length) return '';
  const tiles = [];
  for (let month = 1; month <= 12; month += 1) {
    const found = item.periods.find((one) => one.first <= month && one.last >= month);
    if (!found) { tiles.push(html`<span class="monthTile muted"><small>${month} 月</small><b aria-label="没有记录">—</b></span>`); continue; }
    const name = found.first === found.last ? `${month} 月` : `${found.first}–${found.last} 月`;
    tiles.push(html`<button type="button" class="monthTile ${f.tone(found.gainCny)}" data-a="review:${item.year}:${found.last}"><small>${name}</small><b>${f.cash(found.gainCny, { ...PLUS, digits: 0 })}</b></button>`);
    month = found.last;
  }
  return html`<section class="rule"><button type="button" class="section" data-a="review:${item.year}:${item.periods.at(-1).last}"><h2>月度收益</h2><span class="side">详细复盘${arrow()}</span></button>${inset(html`<div class="heat">${tiles}</div>`, 'bottom')}</section>`;
}

const DIVIDEND_FROM = { manual: '手填的全年合计', rate: '按手填的股息率推算', records: '按实际到账日', archive: '旧版归档' };
function entries(item, { view, f, ledger }) {
  const { year } = item;
  const own = view.yearly.find((one) => one.year === year);
  const told = own ? own.fields.map(({ field }) => YEARLY_NAMES[field]).join('、') : '';
  const { ipo } = yearTrades(view, year);
  const has = (list) => recorded(view, year, list);
  const flows = has((from) => [...from.options, ...from.options.flatMap((option) => option.events), ...from.trades, ...from.cashFlows, ...from.receipts, ...from.ipoRounds.flatMap((round) => [{ date: round.buyDate }, ...round.sells])]);
  return block('年度记录', html`${known(item.dividendCny) ? row({ action: has((from) => from.receipts) ? `records:month=${year}&kind=3` : '', lead: symbolIcon('div'), title: '年度实收股息', note: DIVIDEND_FROM[item.sources.dividend], value: f.cash(item.dividendCny) }) : ''}
    ${ipo.sold ? row({ action: `records:month=${year}&kind=4`, lead: symbolIcon('clock'), title: '打新收益', note: '已经在总收益里', value: f.cash(ipo.realizedCny, PLUS), cls: f.tone(ipo.realizedCny) }) : ''}
    ${flows ? row({ action: `records:month=${year}`, lead: symbolIcon('receipt'), title: `${year} 年的流水`, note: '买卖、出入金、股息与打新' }) : ''}
    ${ledger ? row({ action: `form:open:yearly:${year}`, lead: symbolIcon('book'), title: told ? '手填数据' : '年度回填', note: told ? `${told}${own.basis ? ` · ${own.basis}` : ''}` : item.current ? '自动推算，要改也可以手填' : '用结单上的合计补录或更正' }) : ''}
    ${row({ action: `share:${year}`, lead: symbolIcon('export'), title: '分享年度回顾', note: '默认遮盖金额' })}`);
}
/* 摘要。top 是和归因共用的主数字，figures 是期初、净入金、期末 */
export const summary = (item, context, { top, figures }) => html`${top}${figures}${digest(item, context)}${heat(item, context)}${entries(item, context)}`;

function tradeRow(item, { f, nameOf }) {
  const price = item.currency === 'CNY' ? f.price(item.price) : html`${f.plain(item.price, { min: 2, max: 4 })} ${CURRENCY[item.currency] || item.currency}`;
  const sold = item.side === 'sell';
  return row({
    action: `sheet:trade:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: `${sold ? '卖出' : '买入'} · ${nameOf(item.symbol)}`, note: html`${dayLabel(item.date)} · ${f.shares(item.shares)} 股 × ${price}`,
    value: f.cash(item.cashImpactCny, PLUS), valueNote: sold ? (known(item.realizedCny) ? html`收益 ${f.cash(item.realizedCny, PLUS)}` : '缺少买入成本') : item.early ? '记账以前' : '现金影响'
  });
}
export function trading(item, context) {
  const { view, f, ui } = context;
  const { trades, buyCny, sellCny, realizedCny, unknown, sells, ipo, options } = yearTrades(view, item.year);
  const optionRows = options.opened || options.settled || options.open ? block('期权', html`${options.settled ? row({ action: `records:month=${item.year}&kind=6`, lead: symbolIcon('receipt'), title: '期权已实现', note: `了结 ${options.settled} 次`, value: f.cash(options.realizedCny, PLUS), cls: f.tone(options.realizedCny) }) : ''}
    ${options.open ? row({ action: 'options', lead: symbolIcon('clock'), title: `未了结 ${options.open} 张合约`, note: '期权负债', value: f.cash(-view.totals.optionCny) }) : !options.settled ? row({ action: `records:month=${item.year}&kind=6`, lead: symbolIcon('receipt'), title: `开仓 ${options.opened} 张合约`, note: '当年没有了结' }) : ''}`) : '';
  const ipoRows = ipo.open || ipo.rounds || ipo.sold ? block('打新', html`${ipo.open ? row({ action: 'go:ipo', lead: symbolIcon('clock'), title: `在途 ${ipo.open} 轮`, note: '剩余成本', value: f.cash(ipo.remainingCny) }) : ''}
    ${ipo.sold ? row({ action: `records:month=${item.year}&kind=4`, lead: symbolIcon('sell'), title: '打新收益', note: `卖出 ${ipo.sold} 笔`, value: f.cash(ipo.realizedCny, PLUS), cls: f.tone(ipo.realizedCny) }) : !ipo.open ? row({ action: `records:month=${item.year}&kind=4`, lead: symbolIcon('clock'), title: `缴款 ${ipo.rounds} 轮` }) : ''}`) : '';
  if (!trades.length) return html`${empty(item.current ? '今年还没有买卖' : '没有逐笔的买卖记录', item.current ? '' : '这一年只有合计，不会拿合计倒推成交。', 'receipt')}${optionRows}${ipoRows}`;
  const list = [...trades].sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : 0));
  const shown = ui.allTrades ? list : list.slice(0, FEW);
  const top = !sells ? '' : realizedCny === null ? hero('已实现交易盈亏 · CNY', html`<div class="money quietMoney">缺少买入成本</div>`) : hero(`${item.current ? '本年' : '全年'}已实现交易盈亏 · CNY`, html`<div class="${f.tone(realizedCny)}">${f.hero(realizedCny)}</div>`, unknown ? `另有 ${unknown} 笔卖出缺少买入成本，没有算进来` : '');
  return html`${top}${stats(stat('买入金额', f.cash(buyCny, { digits: 0 })), stat('卖出净额', f.cash(sellCny, { digits: 0 })), stat('交易笔数', `${trades.length} 笔`))}
    ${block('交易复盘', html`${shown.map((one) => tradeRow(one, context))}${list.length > shown.length ? html`<button type="button" class="quiet" data-a="toggle:allTrades">再看 ${list.length - shown.length} 笔</button>` : ''}`, { side: '全部流水', action: `records:month=${item.year}&kind=1` })}${optionRows}${ipoRows}`;
}

/* 手填的那一项是什么时候、按什么填的 */
export function originOf(found, view) {
  if (!found) return '手填';
  return ['手填', found.basis, found.at ? `${datedLabel(localTime(found.at).date, view.today)}填` : ''].filter(Boolean).join(' · ');
}
