/* 投资模型与决策记录（J4）：模型页和各版、一家公司的决策时间线、写判断和理由的表单，以及钱的几种去向。
   填写、保存的过程和别的表单一样，在 forms.js 里。没设的规则就写没设，不给默认值；理由和判断都可以不写。 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { area, badge, block, empty, field, fields, hint, inset, kv, primary, row, section, symbolIcon } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { RULE_NAMES, companyStory, factsNow, isNumberRule, judgementsOf, modelFor, modelSpans, moneyUses, reasonsFor, tagName, tagsFor, timing } from '../selectors/decisions.js';
import { modelFields, reasonIn } from '../commands/decisions.js';
import { newOperation } from '../commands/ledger.js';
import { symbolOf } from '../commands/security.js';
import { legId } from '../selectors/activity.js';
import { choices } from './fund.js';
import { RIGHT, settleName } from './options.js';
import { trailRow } from './records.js';
import { CURRENCY, code } from './shared.js';

const optional = html`placeholder="选填"`;
const LONG = html`maxlength="2000"`;
/* 自己写的话里可能有金额，隐藏金额时一起遮住 */
const words = (text, f) => (f.hidden ? html`<span class="masked" role="img" aria-label="内容已隐藏">••••</span>` : text);
const paragraph = (text, f) => html`<p class="words">${words(text, f)}</p>`;

/* ── 投资模型 ── */
const isSet = (item, key) => (isNumberRule(key) ? item[key] !== null : item[key].trim() !== '');
export const ruleValue = (item, key, f) => (['stockMax', 'incomeMax'].includes(key) ? html`${f.plain(Number(item[key]), { max: 2 })}%` : f.cash(Number(item[key])));
const BASE = { stockMax: '占净资产', incomeMax: '占净资产' };
function rules(item, f) {
  const [set, unset] = [true, false].map((yes) => Object.keys(RULE_NAMES).filter((key) => isSet(item, key) === yes));
  return html`${set.filter(isNumberRule).map((key) => kv(html`${RULE_NAMES[key]}${BASE[key] ? ` · ${BASE[key]}` : ''}`, ruleValue(item, key, f)))}
    ${set.filter((key) => !isNumberRule(key)).map((key) => html`<h2 class="sheetTitle">${RULE_NAMES[key]}</h2>${paragraph(item[key], f)}`)}
    ${unset.length ? hint(`没设：${unset.map((key) => RULE_NAMES[key]).join('、')}。`, 'plain') : ''}`;
}
const spanText = (item, today) => (item.replaced ? `${datedLabel(item.from, today)}，同一天又改过` : `${datedLabel(item.from, today)}起${item.until ? `，到 ${datedLabel(item.until, today)}` : ''}`);
const lateBadge = (day, today) => (day ? badge(`${datedLabel(day, today)}补记`) : '');

export function model(context) {
  const { view, f, ledger } = context;
  const list = modelSpans(view.models || [], view.today); const now = list.findLast((item) => item.current);
  if (!now) return empty('还没有投资模型', '写下自己的规则，回看每笔买卖时，就知道当时是按什么定的。没写的就是没设。', 'book', ledger ? ['写第一版', 'form:open:rules'] : []);
  const past = list.filter((item) => item !== now).reverse();
  const head = now.stopped ? html`<div class="hero textHero"><div class="cap">投资模型</div><h2>已停用</h2><p>${datedLabel(now.from, view.today)}起没有模型，以前的都还能看。</p></div>`
    : html`<div class="hero textHero"><div class="cap">现在用的</div><h2>${datedLabel(now.from, view.today)}起</h2><p>${now.late ? `${datedLabel(now.written, view.today)}补记，之前的买卖不算按它定的。` : '改了就是新的一版，以前的买卖仍对应当时那一版。'}</p></div>`;
  const remind = context.watch && !now.stopped ? row({ action: 'go:observe', lead: symbolIcon('info'), title: '观察与复盘', note: context.watch.settings.on.includes('scan') ? '越线时，总览上出现一张卡' : '越线时提一声，现在关着' }) : '';
  return html`${head}${inset(html`${now.stopped ? '' : rules(now, f)}${remind}${ledger ? html`<div class="formNote" role="alert"></div>${primary(now.stopped ? '重新启用' : '改一版', 'form:open:rules')}${now.stopped ? '' : html`<button type="button" class="quiet" data-a="form:stop">停用</button>`}` : ''}`, 'bottom')}
    ${past.length ? block('以往的版本', past.map((item) => row({ action: `sheet:model:${item.id}`, lead: symbolIcon(item.stopped ? 'x' : 'book'), title: item.stopped ? '停用' : '投资模型', note: spanText(item, view.today), side: item.late ? lateBadge(item.written, view.today) : '' }))) : ''}`;
}
export function modelSheet(context) {
  const { view, f, params, ledger } = context;
  const item = modelSpans(view.models || [], view.today).find((one) => one.id === params.id);
  if (!item) return { title: '投资模型', body: empty('没有找到这一版', '它可能已经撤销了。', 'book') };
  const made = ledger?.revisions().find((one) => one.family === 'investModels' && one.recordId === item.id && one.action === 'add');
  return { title: item.stopped ? '停用投资模型' : '投资模型', tall: true, body: html`${kv(item.stopped ? '停用' : '生效', spanText(item, view.today))}${kv('写于', html`${datedLabel(item.written, view.today)}${item.late ? html` ${badge('补记')}` : ''}`)}${item.stopped ? '' : rules(item, f)}
    ${made ? row({ action: `sheet:revision:${made.id}`, lead: symbolIcon('hist'), title: '修订记录', note: '填错了可以在这里撤销' }) : ''}` };
}
export const modelValues = (touched, { view, ledger }) => ({ date: view.today, ...modelFields(ledger.snapshot, view.today), ...touched });
export function modelForm(values, { view }) {
  const box = (key) => field(`${RULE_NAMES[key]} · ${['stockMax', 'incomeMax'].includes(key) ? '%' : '元'}`, key, { value: values[key], mode: 'decimal', extra: html`placeholder="没设"` });
  const text = (key) => area(RULE_NAMES[key], key, { value: values[key], extra: html`${LONG} placeholder="没设"` });
  return html`${field('从哪天起', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` })}
    ${fields(box('stockMax'), box('incomeMax'))}${fields(box('cashFloor'), box('dividendGoal'))}
    ${text('core')}${text('income')}${text('option')}${text('except')}${text('invalid')}`;
}
export function connectModel(main, tools) {
  let busy = false; const op = newOperation();
  return {
    refresh: tools.redraw,
    async act(name) {
      if (name !== 'stop' || busy) return;
      busy = true; const button = main.querySelector('[data-a="form:stop"]'); if (button) button.disabled = true;
      const answer = await tools.getContext().ledger.submit({ kind: 'stop', values: {} }, { op }).catch(() => ({ ok: false }));
      busy = false;
      if (answer.ok) { tools.redraw(); tools.announce(answer.revision, answer.repeated); return; }
      if (button) button.disabled = false;
      const note = main.querySelector('.formNote'); if (note) note.innerHTML = hint('还没有停用，账本没有变。再点一次就行。');
    },
    stop() {}
  };
}

/* ── 理由：买卖和开仓的表单里收着，不填也照常保存 ── */
export function whyValues(kind, params, { ledger }) {
  const own = params.id ? reasonIn(ledger.snapshot, kind === 'trade' ? 'trades' : 'options', params.id) : null;
  return { whyTag: own?.tag || '', whyText: own?.text || '' };
}
export const whyFits = (tag, side) => tagsFor(side).some(([key]) => key === tag);
export function whyField(values, side) {
  const some = values.whyTag || values.whyText;
  return html`<details class="more why" ${some ? 'open' : ''}><summary><span class="terms">理由</span><span class="side">选填</span></summary>${fields(choices('选一个', 'whyTag', [['', '不选'], ...tagsFor(side, values.whyTag)], values.whyTag), field('或写一句', 'whyText', { value: values.whyText, extra: html`maxlength="200" ${optional}` }))}</details>`;
}
/* 理由连成一句 */
const reasonText = (item) => [item.tag && tagName(item.tag), item.text].filter(Boolean).join(' · ');
export const reasonLine = (item, f) => (item && reasonText(item) ? words(reasonText(item), f) : '无');
export const whenNote = ({ late, changed }, today) => (late ? `${datedLabel(late, today)}补记` : changed ? `${datedLabel(changed, today)}改过` : '');
/* 当时用着的是哪一版模型。补录的那天又改过规则的，分不出先后，不说成当时就是它 */
function modelRow({ model: own, later, unsure, missed, doubt }, date, today) {
  const shown = own || later;
  if (!shown) return '';
  if (missed) return row({ action: `sheet:model:${shown.id}`, lead: symbolIcon('list'), title: '还没同步到的投资模型', note: '记这笔时，那台设备还没收到' });
  if (doubt) return row({ action: `sheet:model:${shown.id}`, lead: symbolIcon('list'), title: '可能用着的投资模型', note: `${datedLabel(shown.from, today)}起，较早的记录没写明用着哪一版` });
  const title = own ? (unsure ? '那天开始时的投资模型' : '当时的投资模型') : unsure ? '同一天写的投资模型' : '后来写下的投资模型';
  const note = own ? `${datedLabel(own.from, today)}起${unsure ? '，那天又改过' : ''}` : unsure ? '分不清和这笔谁先谁后' : later.written === date ? '同一天，在这之后才写下' : `${datedLabel(later.written, today)}才写下`;
  return row({ action: `sheet:model:${shown.id}`, lead: symbolIcon('list'), title, note });
}
/* 买卖和合约详情里：理由，和当时用着的是哪一版模型 */
export function whyRows(context, family, id, date) {
  const { view, f, ledger } = context; const list = reasonsFor(view, family, id);
  return html`${list.map((item) => row({ action: `sheet:decision:${item.id}`, lead: symbolIcon('book'), title: words(reasonText(item), f), note: ['理由', whenNote(item, view.today)].filter(Boolean).join(' · ') }))}
    ${!list.length && ledger ? row({ action: `form:open:thought:why:${family}:${id}`, lead: symbolIcon('book'), title: '写理由', note: '选填。以后补的会写明是哪天补的' }) : ''}
    ${modelRow(modelFor(view, family, id, date), date, view.today)}`;
}

/* ── 一家公司的决策记录 ── */
const factLine = (facts, f) => {
  if (!facts) return '';
  const known = (value) => value !== null && value !== undefined;
  const parts = [known(facts.eps) && html`${facts.year} 年报每股收益 ${f.plain(facts.eps, { min: 2, max: 3 })} ${CURRENCY[facts.currency] || facts.currency}`, known(facts.roe) && html`净资产收益率 ${f.percent(facts.roe, { digits: 1 })}`, known(facts.payout) && html`分红率 ${f.percent(facts.payout, { digits: 0 })}`, known(facts.pe) && html`市盈率 ${f.plain(facts.pe, { min: 1, max: 1 })} 倍`, known(facts.yield) && html`股息率 ${f.percent(facts.yield)}`].filter(Boolean);
  return parts.map((part, index) => html`${index ? ' · ' : ''}${part}`);
};
/* 指标是哪天的。判断的日期改过以后，不把后来的数说成当时的（J4-03） */
const factsWhen = (item, today) => (item.facts.on === item.date ? '当时' : `${datedLabel(item.facts.on, today)}的指标`);
/* 公司档案里的入口 */
export function storyRow(symbol, { view, ledger, f }) {
  const [latest] = judgementsOf(view, symbol); const count = (view.decisions || []).filter((item) => item.symbol === symbol).length;
  if (!ledger && !count) return '';
  return html`<section class="rule">${inset(row({ action: `story:${symbol}`, lead: symbolIcon('book'), title: '决策记录', note: latest ? words(latest.text.split('\n')[0], f) : count ? `${count} 条理由` : '当时怎么想的，后来怎么样', side: latest && whenNote(latest, view.today) ? badge(whenNote(latest, view.today)) : '' }), 'bottom')}</section>`;
}
function storyItem(entry, { view, f }) {
  const on = datedLabel(entry.date, view.today); const { item, reasons = [] } = entry;
  const said = reasons.map((one) => html`<p class="words">${words(reasonText(one), f)}${whenNote(one, view.today) ? html` <small>${whenNote(one, view.today)}</small>` : ''}</p>`);
  const wrap = (line, more) => html`<div class="storyItem">${line}${more}</div>`;
  if (entry.kind === 'thought') return wrap(row({ action: `sheet:decision:${item.id}`, lead: symbolIcon('book'), title: '判断', note: on, side: whenNote(item, view.today) ? badge(whenNote(item, view.today)) : '' }), html`${paragraph(item.text, f)}${item.wrong ? html`<p class="words"><small>看错的话会是：</small>${words(item.wrong, f)}</p>` : ''}${item.facts ? html`<p class="words"><small>${factsWhen(item, view.today)} ${factLine(item.facts, f)}</small></p>` : ''}`);
  if (entry.kind === 'trade') return wrap(row({ action: `sheet:trade:${item.id}`, lead: symbolIcon(item.side === 'sell' ? 'sell' : 'buy'), title: item.side === 'sell' ? '卖出' : '买入', note: on, value: html`${f.shares(item.shares)} 股`, valueNote: html`× ${f.plain(item.price, { min: 2, max: 3 })}` }), said);
  if (entry.kind === 'open') return wrap(row({ action: `sheet:option:${item.id}`, lead: symbolIcon('receipt'), title: html`卖出 ${RIGHT[item.right]} ${f.plain(item.strike, { max: 4 })}`, note: on, value: html`${f.shares(item.contracts)} 张`, valueNote: `${dayLabel(item.expiry)}到期` }), said);
  if (entry.kind === 'event') return wrap(row({ action: `sheet:optionLeg:${legId(item, entry.event)}`, lead: symbolIcon('check'), title: `${RIGHT[item.right]} ${{ close: '买回平仓', expire: '到期作废' }[entry.event.kind] || settleName(item.right)}`, note: on, value: html`${f.shares(entry.event.contracts)} 张` }), '');
  return wrap(row({ action: entry.figures ? `business:${entry.symbol}` : '', lead: symbolIcon('report'), title: entry.figures ? `${entry.figures.year} 年报` : entry.type, note: `${on}披露` }), entry.figures ? reportLine(entry.figures, f) : '');
}
const reportLine = (item, f) => html`<p class="words"><small>每股收益 ${f.plain(item.eps, { min: 2, max: 3 })}${item.epsGrowth === null ? '' : html`，同比 ${f.percent(item.epsGrowth, { plus: true, digits: 1 })}`}${item.roe === null ? '' : html` · 净资产收益率 ${f.percent(item.roe, { digits: 1 })}`}</small></p>`;

export function story(context) {
  const { view, f, params, nameOf, ledger, feeds } = context; const { symbol } = params;
  const { latest, list, undated } = companyStory(view, symbol, { reports: feeds?.().reports });
  const write = ledger ? primary('写下判断', `form:open:thought:new:${symbol}`) : '';
  const head = html`<div class="inset">${row({ action: `company:${symbol}`, lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: `${code(symbol)} · 公司档案` })}</div>`;
  if (!list.length) return html`${head}${empty('还没有记录', '为什么看好它、什么情况算看错了，写一句就行。以后的买卖和财报会排在一起。', 'book', ledger ? ['写下判断', `form:open:thought:new:${symbol}`] : [])}`;
  let year = ''; const byYear = list.map((entry) => { const own = entry.date.slice(0, 4); const title = own === year ? '' : html`<h2 class="dateHead">${own} 年</h2>`; year = own; return html`${title}${inset(storyItem({ ...entry, symbol }, context))}`; });
  return html`${head}${latest ? html`<section class="rule">${section('最近的判断', { side: [datedLabel(latest.date, view.today), whenNote(latest, view.today)].filter(Boolean).join(' · ') })}${inset(html`${paragraph(latest.text, f)}${write}`, 'bottom')}</section>` : write ? inset(write, 'bottom') : ''}
    <div class="rule"></div>${byYear}
    ${undated.length ? block('没有披露日期的年报', undated.map((item) => html`<div class="storyItem">${row({ action: `business:${symbol}`, lead: symbolIcon('report'), title: `${item.year} 年报` })}${reportLine(item, f)}</div>`)) : ''}`;
}

/* 一条判断或理由 */
export function decision(context) {
  const { view, f, params, nameOf, ledger } = context;
  const item = (view.decisions || []).find((one) => one.id === params.id);
  if (!item) return { title: '决策记录', body: empty('没有找到这一条', '它可能已经删掉了。', 'book') };
  const { late, changed } = item; const on = (date) => datedLabel(date, view.today);
  return {
    title: item.link ? '理由' : '判断', tall: item.text.length > 160,
    body: html`${row({ action: item.link ? `sheet:${item.link.family === 'trades' ? 'trade' : 'option'}:${item.link.id}` : `story:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: item.link ? `${on(item.date)}的那笔` : '决策记录' })}
      ${item.tag ? kv('理由', words(tagName(item.tag), f)) : ''}${item.text ? paragraph(item.text, f) : ''}${item.wrong ? html`<h2 class="sheetTitle">什么情况算看错了</h2>${paragraph(item.wrong, f)}` : ''}
      ${kv(item.link ? '成交日' : '日期', on(item.date))}${late ? kv('写于', html`${on(late)} ${badge('补记')}`) : ''}${changed ? kv('最后改于', on(changed)) : ''}
      ${late ? hint('事后写的，不当成当时的判断。', 'plain') : changed ? hint('后来改过措辞，当时的原话在修订记录里。', 'plain') : ''}
      ${item.facts ? hint(html`${item.facts.on === item.date ? '写的时候' : factsWhen(item, view.today)}：${factLine(item.facts, f)}。`, 'plain') : ''}
      ${modelRow(item.link ? modelFor(view, item.link.family, item.link.id, item.date) : modelFor(view, 'decisions', item.id, item.date), item.date, view.today)}${trailRow(context, 'decisions', item.id)}`,
    foot: ledger ? primary('更正', `form:open:thought:edit:${item.id}`) : ''
  };
}

/* ── 写判断、补理由的表单 ── */
const linkIn = (params, raw) => { if (raw) return raw.link || null; if (!params.link) return null; const at = params.link.indexOf('|'); return { family: params.link.slice(0, at), id: params.link.slice(at + 1) }; };
const targetIn = (link, view) => (link?.family === 'trades' ? view.trades : view.options).find((item) => item.id === link.id) || null;
export const decisionKey = (params) => (params.id ? `decision:${params.id}` : params.link ? `decision:why:${params.link}` : `decision:new${params.symbol ? `:${params.symbol}` : ''}`);
export const decisionMissing = (params, { view, ledger }) => { const raw = params.id ? ledger.find('decisions', params.id) : null; const link = linkIn(params, raw); return Boolean((params.id && !raw) || (link && !targetIn(link, view))); };
export function decisionValues(params, touched, { view }, raw) {
  const link = linkIn(params, raw);
  if (link) { const target = targetIn(link, view); return { link, date: target?.date || '', symbol: target?.symbol || '', side: target?.side || target?.right || 'buy', tag: raw?.tag || '', text: raw?.text || '', ...touched }; }
  const symbol = touched.symbol || symbolOf(raw?.symbol) || params.symbol || ''; const date = touched.date || raw?.date || view.today;
  return { date, text: raw?.text || '', wrong: raw?.wrong || '', ...touched, symbol, facts: raw || date !== view.today || !symbol ? null : factsNow(view, symbol) };
}
export function decisionForm(values, { view, f, nameOf }) {
  const who = html`<div class="secRow">${row({ lead: mark(values.symbol, nameOf(values.symbol)), title: nameOf(values.symbol), note: values.link ? `${datedLabel(values.date, view.today)} ${{ buy: '买入', sell: '卖出', put: '卖出 Put', call: '卖出 Call' }[values.side]}` : code(values.symbol) })}</div>`;
  if (values.link) return html`${who}${choices('选一个', 'tag', [['', '不选'], ...tagsFor(values.side, values.tag)], values.tag)}${field('或写一句', 'text', { value: values.text, extra: html`maxlength="200" ${optional}` })}`;
  return html`${who}${field('哪天的判断', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` })}
    ${area('为什么看好，或为什么不看好', 'text', { value: values.text, extra: LONG })}${area('什么情况算看错了', 'wrong', { value: values.wrong, extra: html`${LONG} ${optional}` })}
    ${values.facts ? hint(html`会一起记下现在的指标：${factLine(values.facts, f)}。`, 'plain') : ''}`;
}
/* 会怎么标注 */
export function noteRows({ family, date, createdOn, stopped }, { view }) {
  const { late } = timing({ createdOn }, date);
  if (family === 'investModels') return html`${kv(stopped ? '停用' : '生效', `${datedLabel(date, view.today)}起`)}${late ? kv('标注', `${datedLabel(late, view.today)}补记`) : ''}`;
  return late ? kv('标注', `${datedLabel(late, view.today)}补记`) : '';
}

/* ── 钱的去向 ── */
export const usesRow = ({ view }) => (view.cashFlows.length || view.adjustments.calibrations.some((item) => !item.first) ? row({ action: 'sheet:moneyUses', lead: symbolIcon('wallet'), title: '资金去向', note: '出入金、生活支出和校准分开看' }) : '');
export function uses({ view, f, params }) {
  const now = Number(view.today.slice(0, 4)); const year = Number(params.id) || now;
  const { inCny, outCny, livingCny, months, dividendCny, coverage, calibratedCny, calibrated } = moneyUses(view, year);
  const years = [...new Set([now, ...view.cashFlows.map((item) => Number(item.date.slice(0, 4)))])].filter((item) => item !== year).sort((left, right) => right - left);
  return { title: `${year} 年资金去向`, body: html`${kv('入金', f.cash(inCny))}${kv('转出投资账户', f.cash(outCny))}${kv('生活支出', livingCny === null ? '没有记' : f.cash(livingCny))}${kv('现金校准', calibrated ? f.cash(calibratedCny, { plus: true }) : '没有')}
    ${coverage === null ? hint('记出金时可以标成生活支出。没有记过，就不推算股息够不够花。', 'plain') : html`<h2 class="sheetTitle">股息够花多少</h2>${kv(`实收股息 · ${months.length} 个月`, f.cash(dividendCny))}${kv('相当于生活支出的', f.percent(coverage, { digits: 0 }))}${hint(`只比记过生活支出的 ${months.map((item) => `${Number(item.slice(5))} 月`).join('、')}，没记的月份不推算。`, 'plain')}`}
    ${hint('净入金把生活支出也算作出金。校准改的是余额，不算收支。', 'plain')}${years.map((item) => row({ action: `sheet:moneyUses:${item}`, lead: symbolIcon('hist'), title: `${item} 年` }))}` };
}
