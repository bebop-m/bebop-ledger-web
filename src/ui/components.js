/* 页面共用的基础组件。只负责画，不取数、不计算、不改账。
   可点的元素用 data-a 标明动作，由外壳统一处理。 */
import { html } from './html.js';
import { icon } from './icons.js';

export const arrow = () => icon('right', 15);
export const iconButton = (action, name, label, size = 21) => html`<button type="button" class="iconBtn" data-a="${action}" aria-label="${label}">${icon(name, size)}</button>`;
export const stat = (label, value, cls = '') => html`<div class="stat"><span>${label}</span><b class="${cls}">${value}</b></div>`;
export const stats = (...items) => html`<div class="stats totline">${items}</div>`;
export const kv = (label, value, cls = '') => html`<div class="kv"><span>${label}</span><b class="${cls}">${value}</b></div>`;
export const badge = (text, cls = '') => html`<span class="badge ${cls}">${text}</span>`;
export const hint = (text, cls = '') => html`<p class="hint ${cls}">${text}</p>`;
export const inset = (content, cls = '') => html`<div class="inset ${cls}">${content}</div>`;
export const symbolIcon = (name) => html`<span class="sym">${icon(name)}</span>`;
export const initial = (name) => html`<span class="sym letter" aria-hidden="true">${[...String(name)][0] || '·'}</span>`;

export const hero = (label, money, note = '') => html`<div class="hero"><div class="cap">${label}</div>${money}${note ? html`<div class="subline">${note}</div>` : ''}</div>`;

/* 有动作的行是按钮，没有动作的行只是文字，不给人能点的错觉 */
export function row({ action = '', lead = '', title, note = '', value = '', valueNote = '', cls = '', side = '' }) {
  const body = html`${lead}<span class="grow"><strong>${title}</strong>${note ? html`<small>${note}</small>` : ''}</span>${side}${value || valueNote ? html`<span class="end"><b class="${cls}">${value}</b>${valueNote ? html`<small>${valueNote}</small>` : ''}</span>` : ''}`;
  return action ? html`<button type="button" class="row" data-a="${action}">${body}${value || valueNote ? '' : arrow()}</button>` : html`<div class="row">${body}</div>`;
}

export const section = (title, { side = '', action = '' } = {}) => (action
  ? html`<button type="button" class="section" data-a="${action}"><h2>${title}</h2><span class="side">${side}${arrow()}</span></button>`
  : html`<div class="section"><h2>${title}</h2>${side ? html`<span class="cap">${side}</span>` : ''}</div>`);
export const block = (title, content, options) => html`<section class="rule">${section(title, options)}${inset(content, 'bottom')}</section>`;

/* 一组按钮在读屏里叫什么。同一个键在各页是同一类东西 */
const GROUP_NAME = { tab: '页面内容', kind: '类型', base: '比例口径', scene: '情景', scope: '仓位', measure: '排行依据', range: '时间范围', horizon: '期限', dim: '分组', 'ui:range': '时间范围' };
/* 同一页内切换视图。选中项写进该页自己的记忆，不影响其它页 */
export const tabs = (key, items, current, cls = '', end = '') => html`<div class="tabs ${cls}" role="group" aria-label="${GROUP_NAME[key]}">${items.map((name, index) => html`<button type="button" data-a="ui:${key}:${index}" aria-pressed="${index === current ? 'true' : 'false'}">${name}</button>`)}${end}</div>`;
export const segments = (key, items, current) => html`<div class="seg" role="group" aria-label="${GROUP_NAME[key]}">${items.map((name, index) => html`<button type="button" data-a="ui:${key}:${index}" aria-pressed="${index === current ? 'true' : 'false'}"><span>${name}</span></button>`)}</div>`;
export const ranges = (key, items, current) => html`<div class="range" role="group" aria-label="${GROUP_NAME[key]}">${items.map((name, index) => html`<button type="button" data-a="${key}:${index}" aria-pressed="${index === current ? 'true' : 'false'}"><span>${name}</span></button>`)}</div>`;
/* 占比条。隐藏金额时不画，长短也会说出多少 */
export const strip = (values, f) => (f.hidden || !values.some((value) => value > 0) ? '' : html`<div class="strip" aria-hidden="true">${values.map((value, index) => (value > 0 ? html`<i class="part${index}" style="flex:${value}"></i>` : ''))}</div>`);
export const legend = (items) => html`<div class="legend">${items.map(([name, value], index) => html`<span><i class="dot part${index}"></i> ${name} ${value}</span>`)}</div>`;

/* 能接着做点什么时，给一个按钮：[名称, 动作] */
export const empty = (title, note = '', name = 'book', [text, action] = []) => html`<div class="blank">${icon(name, 32)}<h2>${title}</h2>${note ? html`<p>${note}</p>` : ''}${text ? primary(text, action) : ''}</div>`;
/* 隐藏金额时代替曲线与柱图。整块居中，点一下恢复显示（W4） */
export const maskedChart = (cls = '') => html`<button type="button" class="maskedChart ${cls}" data-a="mask">金额已隐藏${icon('off', 18)}</button>`;
/* 尚未接入的内容如实说明，不放示意数字 */
export const pending = (what, task) => html`<div class="pending">${what}在 ${task} 接入</div>`;

export const field = (label, name, { value = '', type = 'text', mode = '', extra = '' } = {}) => html`<label class="field">${label}<input name="${name}" type="${type}" value="${value}" ${mode ? html`inputmode="${mode}"` : ''} autocomplete="off" ${extra}></label>`;
export const area = (label, name, { value = '', extra = '' } = {}) => html`<label class="field">${label}<textarea name="${name}" rows="3" autocomplete="off" ${extra}>${value}</textarea></label>`;
export const fields = (...items) => html`<div class="fields">${items}</div>`;
export const primary = (text, action = '') => html`<button class="primary" type="${action ? 'button' : 'submit'}" ${action ? html`data-a="${action}"` : ''}>${text}</button>`;
