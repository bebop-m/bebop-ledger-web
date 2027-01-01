/* 第一次接上云端，旧账在云端对过账（K1）：看一遍改了什么，一次采用，不用几十处一处一处点。
   先说采用以后各是多少，再说改的是哪些；真要用户定的才单独问，没有预先替他选。按下以前两边都不变。
   怎么分、怎么预演在 src/commands/adopt.js。两边和采用以后都用同一份行情算，差别只来自账本。 */
import { html } from '../ui/html.js';
import { datedLabel, localTime } from '../ui/format.js';
import { block, hint, inset, kv, primary, row, symbolIcon } from '../ui/components.js';
import { askAgain, chosen, rehearse, scopeOf } from '../commands/adopt.js';
import { previewOf } from '../selectors/read-model.js';
import { lastDay } from './setup.js';

const known = (value) => value !== null && value !== undefined;
const FAMILY = { trades: '买卖', cashFlows: '出入金', ipoRounds: '打新', options: '期权', dividendLedger: '股息', yearlyManual: '年度回填', holdings: '持仓设置', investModels: '投资模型', decisions: '理由与判断' };

/* 一边的几个数。年末那个数就是下一年的起点 */
function figuresOf(view) {
  const year = Number(view.today.slice(0, 4));
  const at = (one) => view.returns.years.find((item) => item.year === one);
  return {
    year, net: view.totals.netCny, stock: view.totals.stockCny, cash: view.totals.cashCny, liability: view.totals.liabilityCny,
    startNet: at(year)?.startNetCny ?? at(year - 1)?.endNetCny ?? null, lastGain: at(year - 1)?.gainCny ?? null, gain: at(year)?.gainCny ?? null
  };
}
/* 算一次要合一遍账，没有变就用上次的 */
export function planOf(context) {
  const { sync: { status }, ledger, ui, feeds, view } = context;
  const got = feeds(); const picks = ui.choices || {};
  // 选过以后又变了的，原来能一次采用的也要单独选，不退回默认
  const conflicts = status.conflicts.map((item) => (askAgain(picks, item) ? { ...item, calm: false } : item));
  const keyNow = () => JSON.stringify([status.version, status.conflicts.map((item) => item.key), ledger.head, got.market?.updatedAt || '', view.today, picks]);
  if (ui.plan?.key === keyNow()) return ui.plan;
  const env = { market: got.market, today: got.today || new Date() };
  const made = rehearse({ mine: ledger.snapshot, theirs: status.theirs, conflicts, pickOf: (item) => chosen(picks, item), env });
  const look = (book) => figuresOf(previewOf(book, got));
  ui.plan = { key: keyNow(), conflicts, ...made, ...(made.after ? { scope: scopeOf(ledger.snapshot, status.theirs, made.after), mine: figuresOf(view), cloud: look(status.theirs), next: look(made.after) } : {}) };
  return ui.plan;
}

/* 改之前 → 改之后。一样的只写一个数 */
const moved = (from, to, show) => (known(from) && known(to) && Math.abs(from - to) < 0.005 ? show(to) : html`<span class="pair to"><span>${known(from) ? show(from) : '没有'} →</span><span>${known(to) ? show(to) : '没有'}</span></span>`);
const LINES = (year) => [['净资产', 'net'], ['股票市值', 'stock'], ['现金余额', 'cash'], ['负债余额', 'liability'], [`${year - 1} 年末净资产`, 'startNet'], [`${year - 1} 年收益`, 'lastGain'], [`${year} 年至今收益`, 'gain']];

function impact({ mine, next, cloud, open }, { f, view, sync: { status }, ledger }) {
  const cash = (value) => f.cash(value, { digits: 2 });
  const lines = LINES(next.year).filter(([, name]) => [mine, next, cloud].some((side) => known(side[name]) && (name !== 'liability' || side[name])));
  const saved = (book) => { const at = book.ledgerInfo?.savedAt; if (!at) return lastDay(book) ? ` · 记到 ${datedLabel(lastDay(book), view.today)}` : ''; const { date, time } = localTime(at); return ` · ${date === view.today ? '今天' : datedLabel(date, view.today)} ${time} 存`; };
  const side = (figures) => lines.map(([name, key]) => kv(name, known(figures[key]) ? cash(figures[key]) : '没有'));
  return block('采用以后', html`${lines.map(([name, key]) => kv(name, moved(mine[key], next[key], cash)))}
    ${hint(html`${open.length ? '没选的先照这台设备的算。' : ''}两边用同一份行情，变的只是账上的记录，不是新赚或新亏的钱。`, 'plain')}
    <details class="more"><summary><span>两边各是多少</span><span class="side">对比</span></summary>
      <h3 class="cap">这台设备${saved(ledger.snapshot)}</h3>${side(mine)}<h3 class="cap adoptSide">云端${saved(status.theirs)}</h3>${side(cloud)}</details>`);
}

/* 改了哪些。每一类收成一行，点开逐笔看前后 */
function scope({ scope: found, outdated }, context, { titleOf, labels, shown }) {
  const { f, sync: { status }, ledger } = context;
  const nameOf = ({ family, id, item }) => titleOf({ family, kind: 'record', id, mine: item, theirs: item }, context).filter(Boolean).join(' · ');
  const fold = (title, side, lines) => html`<details class="more adoptGroup"><summary><span>${title}</span><span class="side">${side}</span></summary>${lines}</details>`;
  const changed = Object.keys(FAMILY).map((family) => [family, found.changed.filter((item) => item.family === family)]).filter(([, list]) => list.length).map(([family, list]) => {
    const said = [...new Set(list.flatMap(({ fields }) => fields.map((field) => labels[family][field]).filter(Boolean)))];
    return fold(`${FAMILY[family]}${said.length ? ` · ${said.slice(0, 3).join('、')}${said.length > 3 ? '等' : ''}` : ''}`, `${list.length} 笔`, list.map((one) => {
      const fields = one.fields.filter((field) => labels[family][field]);
      return html`<div class="adoptItem"><strong>${nameOf(one)}</strong>${fields.map((field) => kv(labels[family][field], html`<span class="pair to"><span>${shown(family, one.before, field, context)} →</span><span>${shown(family, one.item, field, context)}</span></span>`))}</div>`;
    }));
  });
  const list = (title, items) => (items.length ? fold(title, `${items.length} 笔`, items.map((one) => html`<div class="adoptItem"><strong>${FAMILY[one.family]} · ${nameOf(one)}</strong>${known(one.item.amountCny) ? kv('金额', f.cash(one.item.amountCny)) : known(one.item.shares) ? kv('股数', html`${f.shares(one.item.shares)} 股`) : ''}</div>`)) : '');
  const calm = (kind) => status.conflicts.find((item) => item.kind === kind);
  const balance = calm('cash'); const debt = calm('debt');
  // 逐笔更正带来的现金变化，和余额另外对平的那部分分开说
  const about = (item) => html`${kv('这台设备', item.mine.amountCny === null ? '没有填' : f.cash(item.mine.amountCny, { digits: 2 }))}${kv('云端', item.theirs.amountCny === null ? '没有填' : f.cash(item.theirs.amountCny, { digits: 2 }))}`;
  const days = outdated.filter((name) => name.startsWith('dailySnapshots|')).length;
  return block('改了哪些', html`${changed}${balance ? fold('现金余额 · 云端另外核对过', '1 处', html`${about(balance)}${hint('除了逐笔更正，余额本身也对过一次。这台设备独有的几笔会接着算进去。', 'plain')}`) : ''}${debt ? fold('负债余额', '1 处', about(debt)) : ''}
    ${list('云端补录的', found.added)}${list('云端已去掉的', found.gone)}${list('只有这台设备有的，会留下', found.kept)}
    ${days ? hint(`这台设备有 ${days} 天的资产快照是按更正以前的账算的，不带到云端。`, 'plain') : ''}`, { side: ledger ? '点开逐笔看' : '' });
}

/* 能一次采用的整页。choice 是逐处选的那张卡片 */
export function adoption(context, parts) {
  const { ui, sync: { status } } = context;
  const plan = planOf(context);
  ui.listed = [...plan.asks, ...plan.conflicts.filter((item) => item.calm)];
  const each = ui.each === true; const list = each ? ui.listed : plan.asks;
  const left = plan.open.length;
  const cards = list.map((item, index) => parts.choice(item, index, context));
  return html`${plan.after ? impact(plan, context) : ''}
    ${cards.length ? html`${each ? '' : html`<section class="rule"><div class="section"><h2>要你定的</h2><span class="cap">${left ? `${left} 处没选` : '都选好了'}</span></div></section>`}${cards}` : ''}
    ${plan.after && !each ? scope(plan, context, parts) : ''}
    ${inset(html`<div class="formNote" role="alert"></div>${primary(left ? `还有 ${left} 处要选` : each || Object.values(plan.choices).includes('mine') ? '按选好的保存' : '采用云端更正', 'form:adopt')}
      ${hint('按下以前，两边都不会变。原来的账和云端那份都会留成副本。', 'plain')}
      ${status.conflicts.some((item) => item.calm) ? row({ action: 'toggle:each', lead: symbolIcon('list'), title: each ? '回到一次采用' : '逐处选择', note: each ? '云端更正的几处默认用云端的' : '每一处都能改选这台设备的' }) : ''}${row({ action: 'go:backup', lead: symbolIcon('hist'), title: '查看本地副本', note: '随时能恢复' })}${parts.preview}`, 'bottom')}`;
}
