/* 核对到账（E3）。金额、到账日、税款和汇率都已带出，对得上就点一下。
   单笔一张弹层，几笔一起到了可以一次确认。怎么算、怎么存都在 src/commands。 */
import { html } from '../ui/html.js';
import { guardPress } from '../ui/press.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { empty, field, fields, hint, kv, primary, row } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { newOperation } from '../commands/ledger.js';
import { sameContent } from '../commands/plan.js';
import { payoutId, receiptForm } from '../commands/receipt.js';
import { arrivedBy, recentWaiting, waitingBy, waitingOf } from '../selectors/dividends.js';
import { effectRows, failureText, notesOf, problemText } from './forms.js';
import { CURRENCY, code } from './shared.js';

const CALC_MS = 160;
const NAMES = { CNY: '人民币', HKD: '港元', USD: '美元' };
const SAVE = { confirm: '确认到账', edit: '保存' };
const keyOf = (id) => `receipt:${id}`;
const numeric = (value) => String(value ?? '');
const FIELD = { amount: 'net', gross: 'gross', tax: 'tax', fxRate: 'fxRate', currency: 'currency', date: 'date', note: 'note' };

const locked = (title) => ({ title, body: hint('金额已隐藏，显示后就可以核对。', 'plain'), foot: primary('显示金额', 'mask') });
/* 只知道少收了多少、不知道是税还是手续费时，照实写差额 */
const summary = (now, f) => html`税前 ${f.plain(now.gross, { min: 2, max: 2 })} · ${now.tax === null ? '税费合计' : '扣税'} ${f.plain(now.tax ?? now.gross - now.net, { min: 2, max: 2 })}${now.currency === 'CNY' ? '' : html` · 汇率 ${f.rate(now.fxRate)}`}`;

export function receipt(context) {
  const { view, f, ledger, drafts, nameOf, params, from } = context;
  const id = payoutId(params.id);
  const draft = drafts.get(keyOf(id));
  const item = [...view.dividends.past.items, ...view.dividends.items].find((one) => payoutId(one.sourceId) === id);
  const given = arrivedBy(item, params.day, view.today);
  const now = receiptForm(id, { ...given, ...draft?.values }, view.today);
  if (!now) return { title: '核对股息', body: empty('没有找到这笔股息', '它可能已经删掉了。', 'div') };
  const { entry, settled, currencies, expectedCny } = now;
  const title = settled ? '更正实收' : '核对股息';
  if (f.hidden) return locked(title);
  const shown = (name) => draft?.values[name] ?? numeric(now[FIELD[name]]);
  const money = (label, name) => field(label, name, { value: shown(name), mode: 'decimal' });
  const more = currencies.length > 1 ? html`<details class="more" ${draft && ['gross', 'tax', 'fxRate', 'currency'].some((name) => draft.values[name] !== undefined) ? 'open' : ''}><summary><span class="terms">${summary(now, f)}</span><span class="side">修改</span></summary>
      ${fields(money(`税前股息 · ${now.currency}`, 'gross'), money(`实扣税款 · ${now.currency}`, 'tax'))}
      ${fields(html`<label class="field">入账币种<select name="currency">${currencies.map((name) => html`<option value="${name}" ${name === now.currency ? 'selected' : ''}>${NAMES[name] || name}</option>`)}</select></label>`, now.currency === 'CNY' ? '' : money(`汇率 · 1 ${CURRENCY[now.currency]}兑人民币`, 'fxRate'))}</details>` : '';
  return {
    title,
    body: html`${from?.symbol === entry.symbol ? '' : row({ action: `company:${entry.symbol}`, lead: mark(entry.symbol, nameOf(entry.symbol)), title: nameOf(entry.symbol), note: html`${code(entry.symbol)}${entry.shares > 0 ? html` · ${f.shares(entry.shares)} 股 × ${f.plain(entry.amountPerShare, { min: 2, max: 6 })}` : ''}`, side: html`<span class="cap">公司档案</span>` })}
      ${settled ? '' : kv(`预计到账 · ${datedLabel(item?.payDate || entry.payDate || entry.exDate, view.today)}`, f.cash(expectedCny))}
      <form class="calculator receipt" novalidate>${money(`实际到账金额（${NAMES[now.currency] || now.currency}）`, 'amount')}
        ${field('实际到账日', 'date', { type: 'date', value: shown('date'), extra: html`min="${entry.exDate}" ${settled ? html`max="${view.today}"` : ''} required` })}
        ${more}${settled ? field('备注', 'note', { value: shown('note'), extra: html`placeholder="选填"` }) : ''}
        <div class="calculated"></div><div class="formNote" role="alert"></div>${primary(settled ? SAVE.edit : SAVE.confirm)}</form>
      ${settled && !entry.manualEntry ? html`<button type="button" class="quiet" data-do="revert">还没到账，改回待收</button>` : ''}<button type="button" class="${settled ? 'danger' : 'quiet'}" data-do="remove">删除这笔股息</button>`,
    connect: (layer, tools) => connect(layer, tools, id, given)
  };
}

function connect(layer, tools, id, given = {}) {
  const form = layer.querySelector('form.receipt');
  const { drafts, ledger } = tools.getContext();
  const key = keyOf(id);
  let draft = structuredClone(drafts.start(key));
  draft.values = { ...given, ...draft.values };
  draft.seen ??= ledger.seen('dividendLedger', id);
  let [shown, timer, saving] = [null, 0, false];
  let pressing = () => false;
  const [out, note, button] = [form.querySelector('.calculated'), form.querySelector('.formNote'), form.querySelector('.primary')];
  const alive = () => form.isConnected;
  /* 账上已经记下的，和这张表单上看到的是不是一回事。那笔后来又改过或撤掉的不算 */
  function agrees(record, effect = shown) {
    const there = ledger.payout(id);
    if (!record || !there || there.updatedAt !== record.updatedAt || !effect) return false;
    const { action, date, netCny } = effect.receipt;
    return sameContent('receipt', draft.values, there) && (action === 'postpone' ? there.confirmed !== true && there.payDate === date : there.confirmed === true && there.receivedDate === date && there.netCny === netCny);
  }
  /* 这笔刚在别处记过，内容和这里填的不同。填的留着，接着更正那一笔，不另记，也不悄悄丢掉 */
  function follow() {
    draft = { ...draft, op: newOperation(), seen: ledger.seen('dividendLedger', id) };
    // 已经到账的，详情页上看不到表单，直接转到更正
    void keep(); tools.open('receipt', { id });
    tools.notice(Object.keys(draft.values).length ? '这笔刚在别处改过。你填的还在，看一眼再保存' : '这笔刚在别处改过，已换成最新的');
  }
  const intent = () => ({ kind: 'receipt', id, seen: draft.seen, values: draft.values });
  const keep = () => (Object.keys(draft.values).length ? drafts.save(key, draft) : drafts.clear(key, draft));
  const say = (content) => { note.innerHTML = content ? hint(content) : html``; };

  /* 没动过的几项跟着日期、币种和税款走 */
  function fill() {
    const { view, f } = tools.getContext();
    const now = receiptForm(id, draft.values, view.today);
    if (!now) return;
    [...form.elements].forEach((input) => { if (input.name && draft.values[input.name] === undefined && input !== document.activeElement) { const value = numeric(now[FIELD[input.name]]); if (input.value !== value) input.value = value; } });
    const terms = form.querySelector('.terms');
    if (terms) terms.innerHTML = summary(now, f);
  }
  function calculate(urge = false) {
    clearTimeout(timer);
    if (pressing() && !urge) return null;
    const context = tools.getContext();
    const result = ledger.preview(intent());
    if (!result.ok && result.problem.code === 'changed-elsewhere') {
      follow();
      return { ok: false, rebased: true };
    }
    shown = result.ok ? result.effect : null;
    const quiet = !result.ok && ((result.problem.code === 'blank' && !urge) || result.problem.code === 'unchanged');
    out.innerHTML = result.ok ? html`${effectRows(result.effect, context)}${notesOf(result.effect)}` : '';
    out.toggleAttribute('hidden', !result.ok);
    const action = result.ok ? result.effect.receipt.action : '';
    button.textContent = action === 'postpone' ? `改到 ${dayLabel(result.effect.receipt.date)}再核对` : SAVE[action] || button.textContent;
    say(result.ok || quiet ? '' : problemText(result.problem, context));
    return result;
  }
  const busy = (on) => { saving = on; form.toggleAttribute('aria-busy', on); [button, ...form.elements, ...layer.querySelectorAll('[data-do]')].forEach((node) => { node.disabled = on; }); };
  function finish(revision) { void drafts.clear(key, draft); if (alive()) tools.close(); if (revision) tools.announce([revision]); }
  function failed(answer) {
    if (!alive()) { tools.notice(failureText(answer.reason)); return; }
    busy(false);
    if (calculate(true)?.rebased) return;
    say(answer.reason === 'problem' ? problemText(answer.problem, tools.getContext()) : failureText(answer.reason));
    note.scrollIntoView({ block: 'nearest' });
  }
  const send = (work) => work.catch(() => ({ ok: false, reason: 'interrupted' }));

  form.addEventListener('input', ({ target }) => {
    if (!target.name || saving) return;
    draft.values[target.name] = target.value;
    // 到手的数和税款是一回事，改了一个，另一个跟着算
    if (target.name === 'amount') delete draft.values.tax;
    if (['gross', 'tax', 'currency'].includes(target.name)) delete draft.values.amount;
    if (target.name === 'currency') ['gross', 'tax', 'fxRate'].forEach((name) => delete draft.values[name]);
    void keep();
    if (target.name === 'currency') { tools.redraw(); return; }
    fill();
    clearTimeout(timer);
    timer = setTimeout(() => { if (alive()) calculate(); }, CALC_MS);
  });
  form.addEventListener('change', ({ target }) => {
    if (saving || !alive()) return;
    // 清空后离开，回到自动带出的那个数
    if (target.name && target.name !== 'note' && !target.value.trim()) { delete draft.values[target.name]; target.value = ''; void keep(); }
    fill(); if (draft.values[target.name] === undefined && target.name) target.value = numeric(receiptForm(id, draft.values, tools.getContext().view.today)?.[FIELD[target.name]]);
    calculate();
  });
  // 手指按着保存时，算出来的内容先不往外冒，免得把按钮顶走
  pressing = guardPress(button, () => { if (!saving && alive()) calculate(); });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    const past = ledger.recorded(draft.op);
    if (past) { if (agrees(past.after)) finish(past); else follow(); return; }
    const result = calculate(true);
    if (result.rebased) return;
    if (!result.ok && result.problem.code === 'unchanged') { finish(null); return; }
    if (!result.ok) { const input = form.elements.namedItem(result.problem.field || ''); input?.closest('details')?.setAttribute('open', ''); (input || button).focus(); return; }
    busy(true);
    await keep();
    const answer = await send(ledger.submit(intent(), { op: draft.op, shown }));
    if (answer.ok && answer.repeated && !agrees(answer.revision.after)) { if (alive()) { busy(false); follow(); } else tools.notice('这笔刚在别处改过，你填的还留着，再打开看一眼'); return; }
    if (answer.ok) { finish(answer.revision); return; }
    // 别的标签页抢先确认了同一笔，内容也一样，就是已经记好了
    if (answer.problem?.code === 'changed-elsewhere' && agrees(ledger.payout(id))) { finish(null); tools.notice('这笔刚才已经确认过了'); return; }
    failed(answer);
  });
  layer.querySelectorAll('[data-do]').forEach((node) => node.addEventListener('click', async () => {
    if (saving) return;
    busy(true);
    const answer = await send(node.dataset.do === 'remove' ? ledger.remove('dividendLedger', id, draft.seen) : ledger.submit({ kind: 'receipt', id, seen: draft.seen, values: { received: false } }, { op: newOperation() }));
    if (answer.ok) finish(answer.revision); else failed(answer);
  }));

  // 上次其实已经存好，只是没来得及清掉草稿。若后来又填了别的，接着改那一笔
  const done = ledger.recorded(draft.op);
  if (done && (!Object.keys(draft.values).length || sameContent('receipt', draft.values, done.after))) { void drafts.clear(key, draft); draft = { op: newOperation(), values: {}, seen: ledger.seen('dividendLedger', id) }; queueMicrotask(() => { if (alive()) { tools.redraw(); tools.notice('上次那笔已经记好了'); } }); } else if (done) queueMicrotask(() => { if (alive()) follow(); }); else calculate();
}

/* 几笔一起核对。每一笔都写明算出来的到账日和金额，有出入的点开单独改。
   从首页进来只含最近的几笔，从补填某天的余额进来只含那天为止该到的，确认的就是列出来的这几笔，一笔不多。单独改过还没存的，按改过的算 */
export function receipts(context) {
  const { view, f, nameOf, ledger, drafts, params } = context;
  const title = '一起核对';
  const day = params?.day;
  const jobs = (day ? waitingBy(view, day) : (params?.id === 'all' ? waitingOf : recentWaiting)(view)).map((item) => {
    const id = payoutId(item.sourceId);
    const draft = drafts.get(keyOf(id));
    const own = draft?.values || {};
    const fits = Object.keys(own).length > 0 && draft.seen === ledger.seen('dividendLedger', id) && ledger.preview({ kind: 'receipt', id, values: own }).effect?.receipt.action === 'confirm';
    const values = { ...arrivedBy(item, day, view.today), ...(fits ? own : {}) };
    return { id, item, values, draft: fits ? draft : null, seen: ledger.seen('dividendLedger', id), op: newOperation(), now: receiptForm(id, values, view.today) };
  }).filter((job) => job.now);
  if (!jobs.length) return { title, body: empty('都核对完了', '', 'div') };
  if (f.hidden) return locked(title);
  return {
    title, tall: jobs.length > 5,
    body: html`${jobs.map(({ item, now }) => row({ action: `sheet:payout:${item.sourceId}${day ? `@${day}` : ''}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${datedLabel(now.date, view.today)}到账`, value: f.cash(now.netCny, { digits: 2 }), valueNote: now.currency !== 'CNY' ? html`${f.plain(now.net, { min: 2, max: 2 })} ${CURRENCY[now.currency]}` : '' }))}
      ${kv(`共 ${jobs.length} 笔`, f.cash(jobs.reduce((total, { now }) => total + Math.round(now.netCny * 100), 0) / 100, { digits: 2 }))}${hint('按持股、税率和当天汇率算好了。和实际不一样的，点开改。', 'plain')}<div class="formNote" role="alert"></div>`,
    foot: primary('全部确认到账'),
    connect: (layer, tools) => connectAll(layer, tools, jobs)
  };
}
function connectAll(layer, tools, jobs) {
  const button = layer.querySelector('.sheetfoot .primary');
  const saved = [];
  const waiting = () => jobs.filter(({ id }) => !saved.some((item) => item.recordId === id));
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    const { ledger, drafts, view } = tools.getContext();
    // 开着的时候行情更新了，金额有变，先换成新的给他看，不按没见过的数入账
    const stale = waiting().some(({ id, seen, values, now }) => { const next = ledger.seen('dividendLedger', id) === seen && receiptForm(id, values, view.today); return next && (next.netCny !== now.netCny || next.date !== now.date); });
    if (stale) { tools.redraw(); tools.notice('金额刚更新，看一眼再确认'); return; }
    button.disabled = true; button.textContent = '正在保存';
    let trouble = null;
    for (const { id, op, seen, values, draft } of waiting()) {
      const answer = await ledger.submit({ kind: 'receipt', id, seen, values }, { op }).catch(() => ({ ok: false, reason: 'interrupted' }));
      if (answer.ok) { saved.push(answer.revision); if (draft) void drafts.clear(keyOf(id), draft); }
      // 这一笔刚在别处确认或删掉了，跳过它；存不进去的，后面的也不必再试
      else if (answer.reason !== 'problem') { trouble = answer; break; }
    }
    if (!trouble) { if (button.isConnected) tools.close(); if (saved.length) tools.announce(saved); else tools.notice('都已经核对过了'); return; }
    const text = saved.length ? `已确认 ${saved.length} 笔，其余的还没有存上，再点一次就行。` : failureText(trouble.reason);
    if (!button.isConnected) { tools.notice(text); return; }
    button.disabled = false; button.textContent = '全部确认到账';
    layer.querySelector('.formNote').innerHTML = hint(text);
  });
}
