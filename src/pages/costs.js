/* 成批补录期初成本（F1）。开始记账时就有的股份没有买入成本，照着券商的持仓页一次填完。
   知道几只填几只，填一只算一只，一次保存。怎么算、怎么存都在 src/commands。 */
import { html } from '../ui/html.js';
import { empty, hint, inset, primary } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { newOperation } from '../commands/ledger.js';
import { costCurrency, costKinds, holdingContent } from '../commands/holding.js';
import { failureText, problemText } from './forms.js';
import { CURRENCY, code, locked } from './shared.js';

const KEY = 'costs';
const CALC_MS = 160;
/* 还缺成本的：持有的在前按市值，清仓的在后 */
export const lacking = (view) => view.openings.filter((item) => item.unknown > 0).map((item) => ({ ...item, holding: view.holdings.find((one) => one.symbol === item.symbol && one.shares > 0) || null }))
  .sort((left, right) => (right.holding?.marketValueCny ?? -1) - (left.holding?.marketValueCny ?? -1));

/* 没填时写代码、股数，外币写明填哪种钱 */
const plainNote = (symbol, holding, f) => html`${code(symbol)}${costCurrency(symbol) === 'CNY' ? '' : ` · ${CURRENCY[costCurrency(symbol)]}`} · ${holding ? html`${f.shares(holding.shares)} 股` : '已清仓'}`;

export function costs({ view, f, ledger, drafts, nameOf }) {
  if (f.hidden) return locked('显示金额后就可以补录。');
  const list = lacking(view);
  if (!ledger || !list.length) return empty('成本都齐了', '每只持仓都有买入成本。', 'pie', ['查看持仓', 'go:holdings']);
  const typed = drafts.get(KEY)?.values || {};
  const item = ({ symbol, holding }) => {
    const unit = CURRENCY[costCurrency(symbol)];
    const label = costKinds(symbol)[0] === 'average' || holding ? '每股成本' : '期初成本';
    return html`<label class="costRow" data-symbol="${symbol}">${mark(symbol, nameOf(symbol))}<span class="grow"><strong>${nameOf(symbol)}</strong><small class="costNote">${plainNote(symbol, holding, f)}</small></span><input name="${symbol}" type="text" inputmode="decimal" autocomplete="off" value="${typed[symbol] ?? ''}" placeholder="${label}" aria-label="${nameOf(symbol)}的${label}，${unit}"></label>`;
  };
  return inset(html`${hint(`照券商持仓页的成本价填，知道几只填几只。补上以后，盈亏和成本股息率会自动算出来，现金不变。${list.some((one) => costCurrency(one.symbol) !== 'CNY') ? '外币填原币，按开始记账那天的汇率折算。' : ''}`, 'plain')}
    <form class="calculator costs" novalidate>${list.map(item)}<div class="formNote" role="alert"></div>${primary('保存')}</form>`, 'bottom');
}

export function connectCosts(main, tools) {
  const form = main.querySelector('form.costs');
  if (!form) return { refresh: tools.redraw, act() {}, stop() {} };
  const { drafts, ledger } = tools.getContext();
  const draft = structuredClone(drafts.start(KEY));
  const [note, button] = [form.querySelector('.formNote'), form.querySelector('.primary')];
  let saving = false; let stopped = false; const timers = new Map();
  const keep = () => (Object.keys(draft.values).length ? drafts.save(KEY, draft) : drafts.clear(KEY, draft));
  const say = (content) => { note.innerHTML = content ? hint(content) : html``; };
  const jobOf = (symbol) => ({ id: symbol, values: { cost: draft.values[symbol], costKind: costKinds(symbol)[0] } });
  const filled = () => Object.keys(draft.values).filter((symbol) => draft.values[symbol].trim() && ledger.find('holdings', symbol) && form.elements.namedItem(symbol));

  /* 填一只就算一只，写在这只的名字下面 */
  function calculate(symbol) {
    clearTimeout(timers.get(symbol));
    const slot = [...form.querySelectorAll('.costRow')].find((node) => node.dataset.symbol === symbol)?.querySelector('.costNote');
    if (!slot) return true;
    const context = tools.getContext(); const { f, view } = context;
    const holding = view.holdings.find((one) => one.symbol === symbol && one.shares > 0);
    const plain = plainNote(symbol, holding, f);
    if (!draft.values[symbol]?.trim()) { slot.innerHTML = plain; slot.classList.remove('wrong'); return true; }
    const result = ledger.preview({ kind: 'costs', list: [jobOf(symbol)] });
    slot.classList.toggle('wrong', !result.ok);
    if (!result.ok) { slot.innerHTML = html`${problemText(result.problem, context)}`; return false; }
    const { unrealizedCny: [, pnl], realizedCny: [, realized] } = result.effect.symbols[0];
    const [label, value] = holding ? ['浮动盈亏', pnl] : ['已实现盈亏', realized];
    slot.innerHTML = value === null ? plain : html`${label} <span class="${f.tone(value)}">${f.cash(value, { plus: true })}</span>`;
    return true;
  }
  form.addEventListener('input', ({ target }) => {
    if (!target.name || saving) return;
    if (target.value.trim()) draft.values[target.name] = target.value; else delete draft.values[target.name];
    void keep(); say('');
    clearTimeout(timers.get(target.name));
    timers.set(target.name, setTimeout(() => { if (!stopped) calculate(target.name); }, CALC_MS));
  });
  form.addEventListener('change', ({ target }) => { if (!saving && !stopped && target.name) calculate(target.name); });

  const busy = (on) => { saving = on; button.disabled = on; button.textContent = on ? '正在保存' : '保存'; [...form.elements].forEach((input) => { if (input !== button) input.disabled = on; }); };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    const list = filled();
    if (!list.length) { say('先填一只的成本。'); form.querySelector('input').focus(); return; }
    const wrong = list.filter((symbol) => !calculate(symbol));
    if (wrong.length) { form.elements.namedItem(wrong[0]).focus(); return; }
    busy(true); await keep();
    const answer = await ledger.submit({ kind: 'costs', list: list.map(jobOf) }, { op: draft.op }).catch(() => ({ ok: false, reason: 'interrupted' }));
    // 别的标签页用这份草稿先存过一次：这里多填的、改过的接着存，不丢也不重复
    if (answer.ok && answer.repeated && list.some((symbol) => !holdingContent(jobOf(symbol).values, ledger.find('holdings', symbol)))) { draft.op = newOperation(); busy(false); form.requestSubmit(); return; }
    if (!answer.ok && answer.problem?.code === 'blank') { void drafts.clear(KEY, draft); tools.leave(null); return; }
    if (answer.ok) { void drafts.clear(KEY, draft); tools.leave(answer.revisions?.length ? answer.revisions : [answer.revision]); return; }
    if (stopped) { tools.notice(failureText(answer.reason)); return; }
    busy(false);
    say(answer.reason === 'problem' ? problemText(answer.problem, tools.getContext()) : failureText(answer.reason));
    note.scrollIntoView({ block: 'nearest' });
  });

  // 上次其实已经存好，只是没来得及清掉草稿
  if (ledger.recorded(draft.op)) { const values = draft.values; void drafts.clear(KEY, draft); draft.op = newOperation(); draft.values = Object.fromEntries(Object.entries(values).filter(([symbol]) => form.elements.namedItem(symbol))); void keep(); }
  filled().forEach(calculate);
  return {
    refresh() { if (saving) return; if (tools.getContext().f.hidden) { tools.redraw(); return; } filled().forEach(calculate); },
    act() {},
    stop() { stopped = true; timers.forEach(clearTimeout); }
  };
}
