/* 开始记账、期初建账和导入账本（G3，定稿第 15 组）。
   三条路：照手里的资产建一份，换成一份已有的，或先看看演示。建好、导入都是一步，原来的账本另外留着。
   怎么建、怎么存都在 src/commands/begin.js 和 ledger.js。 */
import { html } from '../ui/html.js';
import { guardPress } from '../ui/press.js';
import { datedLabel } from '../ui/format.js';
import { badge, block, empty, field, fields, hint, inset, kv, primary, row, symbolIcon } from '../ui/components.js';
import { logo } from '../ui/icons.js';
import { mark } from '../ui/marks.js';
import { amendable, openingValues, originOf, readBook, sameBook, symbolsOf, untouched } from '../commands/begin.js';
import { costCurrency } from '../commands/holding.js';
import { newOperation } from '../commands/ledger.js';
import { previewOf } from '../selectors/read-model.js';
import { failureText, problemText } from './forms.js';
import { CURRENCY, code, held, locked } from './shared.js';
import { gaps } from './versions.js';

const KEY = 'setup';
const CALC_MS = 160;
const KEPT = '现在的账本会另外留一份，随时能换回来。';
/* 现在这份账里有东西，换掉以前要说一声它还在 */
const keeps = (ledger) => !untouched(ledger.snapshot);
/* 还没建账：什么都没记过，也不是自己建的空账 */
export const unstarted = ({ ledger }) => Boolean(ledger) && !originOf(ledger.snapshot) && untouched(ledger.snapshot);

/* 起点那一行。刚建好、还没记过别的时，总览上也留一个入口，方便补漏掉的持仓 */
export function openingRow({ ledger, view }) {
  if (!ledger || !amendable(ledger.snapshot)) return '';
  const { holdings, positionOpeningDate: since } = ledger.snapshot;
  return row({ action: 'go:setup', lead: symbolIcon('stack'), title: '期初记录', note: since ? `从 ${datedLabel(since, view.today)}开始${holdings.length ? ` · ${holdings.length} 只持仓` : ''}，记账前都能改` : '从第一笔记起，手里有持仓也可以补上' });
}

export function start(context) {
  const { ledger, demo } = context;
  const go = (route) => (demo ? `own:${route}` : `go:${route}`);
  const own = !demo && ledger;
  return html`<div class="welcome">${logo}<h2>开始记账</h2><p>先记下手里的资产，<br>以后就能看清入金和收益各占多少。</p></div>
    ${block('选择起点', html`${own && amendable(ledger.snapshot) ? openingRow(context) : row({ action: go('setup'), lead: symbolIcon('stack'), title: '从当前资产开始', note: '录入持仓、现金和负债' })}
      ${row({ action: go('import'), lead: symbolIcon('incoming'), title: '导入已有账本', note: '先预览，再确认' })}
      ${demo ? '' : row({ action: 'demo', lead: symbolIcon('home'), title: '看看演示账本', note: '用模拟数据体验主要功能' })}
      ${own && ledger.previous ? row({ action: `book:${ledger.previous}`, lead: symbolIcon('hist'), title: '换回之前的账本', note: '现在这份也会留着' }) : ''}`)}
    <p class="hint plain center">${demo ? '你的账本单独存放，和演示互不影响。' : own && keeps(ledger) ? KEPT : '演示不需要登录，也不会读取你的文件。'}</p>`;
}

/* ── 期初建账 ── */
const valuesOf = ({ ledger, view }, touched) => ({ ...openingValues(ledger.snapshot, view.today), ...touched });
export const away = () => empty('这是演示账本', '你的账本单独存放。', 'home', ['记自己的账', 'own:setup']);

export function setup(context) {
  const { view, f, ledger, drafts, nameOf, demo } = context;
  if (demo) return away();
  if (f.hidden) return locked();
  const values = valuesOf(context, drafts.get(KEY)?.values || {});
  const list = symbolsOf(values);
  const holding = (symbol) => html`<div class="opening" data-symbol="${symbol}"><div class="openingHead">${mark(symbol, nameOf(symbol))}<span class="grow"><strong>${nameOf(symbol)}</strong><small>${code(symbol)}</small></span><button type="button" class="textBtn" data-a="form:drop:${symbol}" aria-label="移除${nameOf(symbol)}">移除</button></div>
    ${fields(field('期初股数', `shares:${symbol}`, { value: values[`shares:${symbol}`] ?? '', mode: 'decimal' }), field(`每股成本 · ${costCurrency(symbol)}`, `cost:${symbol}`, { value: values[`cost:${symbol}`] ?? '', mode: 'decimal', extra: html`placeholder="可留空"` }))}</div>`;
  return inset(html`${hint('选一个真实可核对的起点。之前没有记录的日期会保持空白。')}
    <form class="calculator setup" novalidate>
      ${field('日期', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` })}
      ${list.map(holding)}
      <div class="secRow">${row({ action: 'sheet:security:opening', lead: symbolIcon(list.length ? 'plus' : 'find'), title: list.length ? '再加一只' : '添加持仓', note: list.length ? '' : '没有持仓可以不加' })}</div>
      ${fields(field('现金余额 · CNY', 'cash', { value: values.cash, mode: 'decimal', extra: html`placeholder="不填就不记现金"` }), field('负债余额 · CNY', 'debt', { value: values.debt, mode: 'decimal' }))}
      <div class="calculated"></div><div class="formNote" role="alert"></div>${primary('开始记账')}
    </form>
    ${hint(html`${list.length ? '成本不知道就留空，市值照算，以后随时能补。' : '手里什么都没有，直接点开始记账，从第一笔记起。'}${keeps(ledger) && !amendable(ledger.snapshot) ? KEPT : ''}`, 'plain')}`, 'bottom');
}

function effectRows(effect, { f, nameOf }) {
  const { netCny, blind, live, holdings, costed, costCny } = effect;
  const cost = !holdings ? '' : kv(costed && costed < holdings ? `持仓成本 · 已知 ${costed} 只` : '持仓成本', costed ? f.cash(costCny, { digits: 2 }) : '待补录');
  return html`${kv(live ? '期初净资产' : '净资产 · 按现价', netCny === null ? `${blind.length === 1 ? nameOf(blind[0]) : `${blind.length} 只`}暂无报价，取到后自动算出` : f.cash(netCny, { digits: 2 }))}${cost}`;
}

export function connectSetup(main, tools) {
  const form = main.querySelector('form.setup');
  if (!form) return { refresh: tools.redraw, act() {}, stop() {} };
  const { drafts, ledger } = tools.getContext();
  const draft = structuredClone(drafts.start(KEY));
  const [out, note, button] = [form.querySelector('.calculated'), form.querySelector('.formNote'), form.querySelector('.primary')];
  let timer = 0; let saving = false; let stopped = false; let pressing = () => false;
  const values = () => valuesOf(tools.getContext(), draft.values);
  const keep = () => (Object.keys(draft.values).length ? drafts.save(KEY, draft) : drafts.clear(KEY, draft));
  const say = (content) => { note.innerHTML = content ? hint(content) : html``; };
  /* 说清是哪一只的哪一项 */
  const explain = (problem) => { const context = tools.getContext(); return html`${problem.symbol ? `${context.nameOf(problem.symbol)}：` : ''}${problemText({ ...problem, field: problem.name || problem.field }, context)}`; };

  function calculate({ urge = false } = {}) {
    clearTimeout(timer);
    if (pressing() && !urge) return null;
    const result = ledger.previewBook(values());
    out.innerHTML = result.ok ? effectRows(result.effect, tools.getContext()) : '';
    out.toggleAttribute('hidden', !result.ok);
    const quiet = !result.ok && !urge && (result.problem.code === 'blank' || String(draft.values[result.problem.field] ?? '').trim() === '-');
    say(result.ok || quiet ? '' : explain(result.problem));
    return result;
  }
  form.addEventListener('input', ({ target }) => {
    if (!target.name || saving) return;
    draft.values[target.name] = target.value;
    void keep(); clearTimeout(timer);
    timer = setTimeout(() => { if (!stopped) calculate(); }, CALC_MS);
  });
  form.addEventListener('change', () => { if (!saving && !stopped) calculate(); });
  // 手指按着按钮时，试算不能冒出来把按钮顶走
  pressing = guardPress(button, () => { if (!saving && !stopped) calculate(); });

  const busy = (on) => { saving = on; button.disabled = on; button.textContent = on ? '正在保存' : '开始记账'; [...form.elements].forEach((input) => { if (input !== button) input.disabled = on; }); };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    const result = calculate({ urge: true });
    if (!result.ok) { (form.elements.namedItem(result.problem.field) || button).focus(); return; }
    const amended = amendable(ledger.snapshot);
    busy(true); await keep();
    const answer = await ledger.begin(values(), { op: draft.op }).catch(() => ({ ok: false, reason: 'interrupted' }));
    if (answer.ok) { void drafts.clear(KEY, draft); tools.arrive(amended ? '期初已更新' : '账本建好了', amended ? 0 : answer.previous); return; }
    if (stopped) { tools.notice(failureText(answer.reason)); return; }
    busy(false); calculate();
    say(answer.reason === 'problem' ? explain(answer.problem) : failureText(answer.reason));
    note.scrollIntoView({ block: 'nearest' });
  });

  if (Object.keys(draft.values).length || symbolsOf(values()).length) calculate();
  const list = () => symbolsOf(values());
  return {
    refresh() { if (saving) return; if (tools.getContext().f.hidden) tools.redraw(); else calculate(); },
    act(name, symbol) {
      if (saving) return;
      if (name === 'pick') { if (!list().includes(symbol)) draft.values.symbols = [...list(), symbol].join(','); tools.close(); }
      else if (name === 'drop') { draft.values.symbols = list().filter((item) => item !== symbol).join(','); [`shares:${symbol}`, `cost:${symbol}`].forEach((key) => delete draft.values[key]); }
      else return;
      void keep(); tools.redraw();
      if (name === 'pick') main.querySelector(`[name="shares:${CSS.escape(symbol)}"]`)?.focus();
    },
    stop() { stopped = true; clearTimeout(timer); }
  };
}

/* ── 导入 ──
   读文件、看一眼、换上。读不懂的一律不动现在的账 */
const REFUSED = {
  damaged: '这份文件读不出来，可能不完整，或者不是账本。', future: '这份文件由更新的版本导出，更新后再导入。',
  template: '这是旧版自带的示例，不是你的账本。', unread: '文件没有打开，再选一次。'
};
export const lastDay = (snapshot) => ['trades', 'cashFlows', 'dailySnapshots'].flatMap((family) => (snapshot[family] || []).map((item) => String(item?.date || ''))).sort().at(-1) || '';

/* 换上以前先看一眼的那几个数。有几只暂时没有报价时，知道的那部分照样给出来 */
export function balances(snapshot, { totals, dividends, trades, cashFlows, receipts, ipoRounds, ...view }, f, today) {
  const open = view.options.filter((item) => item.status !== 'closed').length;
  const count = trades.length + cashFlows.length + receipts.length + ipoRounds.length + view.options.reduce((total, item) => total + 1 + item.events.length, 0);
  const waiting = dividends.items.filter((item) => item.status === 'due').length;
  const part = (label, all, known) => kv(all === null ? `${label} · 已知部分` : label, f.cash(all ?? known, { digits: 2 }));
  return html`${part('净资产', totals.netCny, totals.knownNetCny)}${part('股票市值', totals.stockCny, totals.knownStockCny)}
      ${kv('现金余额', totals.cashCny === null ? '未填写' : f.cash(totals.cashCny, { digits: 2 }))}${kv('负债余额', f.cash(totals.liabilityCny, { digits: 2 }))}${totals.inTransitCny ? kv('打新在途', f.cash(totals.inTransitCny, { digits: 2 })) : ''}
      ${view.options.length ? kv('期权', open ? html`${open} 张未了结 · 负债 ${f.cash(totals.optionCny, { digits: 2 })}` : `${view.options.length} 张，都已了结`) : ''}${kv('持仓', `${held(view).length} 只`)}${kv('流水', lastDay(snapshot) ? `${count} 笔 · 记到 ${datedLabel(lastDay(snapshot), today)}` : `${count} 笔`)}${waiting ? kv('待核对股息', `${waiting} 笔`) : ''}`;
}

export function importing(context) {
  const { view: { today }, f, ledger, ui, demo } = context;
  if (demo) return away();
  const pick = (title, text) => html`<label class="row filePick">${symbolIcon('book')}<span class="grow"><strong>${title}</strong><small>${text}</small></span>${ui.book ? badge('可读取', 'done') : ''}<input type="file" accept="application/json,.json" aria-label="选择账本文件"></label>`;
  if (!ui.book) return inset(html`${pick('选择账本文件', '波普账本导出的文件，新旧版本都可以')}<div class="formNote" role="alert">${ui.problem ? hint(html`${REFUSED[ui.problem]}现在的账本没有变。`) : ''}</div>${hint('文件只在这台设备上读取，不会上传。', 'plain')}`, 'bottom');
  const { name, snapshot, view, dropped } = ui.book;
  const same = sameBook(snapshot, ledger.snapshot);
  return html`${inset(pick(name, `${lastDay(snapshot) ? `记到 ${datedLabel(lastDay(snapshot), today)}` : '还没有记录'} · 点击换一份`), 'bottom')}
    ${block('余额', html`${balances(snapshot, view, f, today)}${same ? '' : gaps(ledger.snapshot, snapshot)}
      ${dropped ? hint(`有 ${dropped} 条旧记录读不出来，原样留在文件里，不计入上面的数字。`, 'plain') : ''}
      ${same ? hint('和现在的账本内容一样，不用再导入。', 'plain') : html`${keeps(ledger) ? hint(KEPT, 'plain') : ''}<div class="formNote" role="alert"></div><div class="adopt">${primary('使用这份账本', 'form:adopt')}</div>`}`)}`;
}

export function connectImport(main, tools) {
  const input = main.querySelector('input[type=file]');
  if (!input) return { refresh: tools.redraw, act() {}, stop() {} };
  const { ui, ledger, feeds } = tools.getContext();
  let stopped = false; let saving = false;
  input.addEventListener('change', async () => {
    const [file] = input.files;
    if (!file) return;
    const text = await file.text().catch(() => null);
    if (stopped) return;
    const { snapshot, dropped, problem } = text === null ? { problem: 'unread' } : readBook(text);
    delete ui.book; delete ui.problem;
    if (problem) ui.problem = problem;
    else ui.book = { name: file.name, snapshot, dropped, op: newOperation(), view: previewOf(snapshot, feeds()) };
    tools.redraw();
  });
  return {
    // 行情晚到时，预览的市值跟着换
    refresh() { if (saving) return; if (ui.book) ui.book.view = previewOf(ui.book.snapshot, feeds()); tools.redraw(); },
    async act(name) {
      if (name !== 'adopt' || saving || !ui.book) return;
      const button = main.querySelector('.primary');
      saving = true; button.disabled = true; button.textContent = '正在保存';
      const answer = await ledger.adopt(ui.book.snapshot, { op: ui.book.op }).catch(() => ({ ok: false, reason: 'interrupted' }));
      saving = false;
      if (answer.ok) { delete ui.book; tools.arrive('已换成导入的账本', answer.previous); return; }
      const text = answer.reason === 'invalid' ? '这份文件里有对不上的记录，先没有换。现在的账本没有变。' : answer.reason === 'moved' ? failureText('book-moved') : failureText('book');
      if (stopped) { tools.notice(text); return; }
      button.disabled = false; button.textContent = '使用这份账本';
      button.closest('section').querySelector('.formNote').innerHTML = hint(text);
    },
    stop() { stopped = true; }
  };
}
