/* 金额、股数与比例的唯一出口。
   隐藏金额时，数字根本不进入标记，读屏、复制和元素检查都拿不到。
   不知道的值显示破折号，不当作 0。 */
import { html } from './html.js';

const LABEL_HIDDEN = '金额已隐藏';
const LABEL_UNKNOWN = '暂缺';

const group = (value, digits) => Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const known = (value) => typeof value === 'number' && Number.isFinite(value);
/* 舍入后为 0 就不带符号，避免出现「−0」 */
const settle = (value, digits) => { const rounded = Math.round(Math.abs(value) * 10 ** digits) / 10 ** digits; return value < 0 && rounded > 0 ? -rounded : rounded; };
const sign = (value, plus) => (value < 0 ? '−' : plus && value > 0 ? '+' : '');

export function createFormat(hidden) {
  const unknown = html`<span role="img" aria-label="${LABEL_UNKNOWN}">—</span>`;
  const masked = html`<span class="masked" role="img" aria-label="${LABEL_HIDDEN}">••••</span>`;
  const show = (value, text) => (hidden ? masked : known(value) ? text(value) : unknown);

  return {
    hidden,
    /* 涨跌颜色。隐藏金额时不给颜色，否则红绿仍会说出盈亏方向 */
    tone: (value) => (hidden || !known(value) || settle(value, 2) === 0 ? '' : value > 0 ? 'up' : 'down'),
    /* 整数元不带小数，有零头时到分 */
    cash: (value, { plus = false, digits = null } = {}) => show(value, (raw) => {
      const cents = settle(raw, 2);
      const places = digits ?? (Number.isInteger(cents) ? 0 : 2);
      const amount = settle(raw, places);
      return `${sign(amount, plus)}¥${group(amount, places)}`;
    }),
    percent: (value, { plus = false, digits = 2 } = {}) => show(value, (raw) => { const amount = settle(raw * 100, digits); return `${sign(amount, plus)}${group(amount, digits)}%`; }),
    /* 表格里的数，不带货币符号 */
    plain: (value, { plus = false, min = 0, max = min } = {}) => show(value, (raw) => { const amount = settle(raw, max); return `${sign(amount, plus)}${Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: min, maximumFractionDigits: max })}`; }),
    /* 每股价格，10 元以下保留到厘 */
    price: (value) => show(value, (raw) => { const places = Math.abs(raw) < 10 ? 3 : 2; const amount = settle(raw, places); return `${sign(amount)}¥${Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: places })}`; }),
    rate: (value) => show(value, (raw) => raw.toFixed(4)),
    /* 股数保留原精度 */
    shares: (value) => show(value, (raw) => `${sign(raw)}${Math.abs(raw).toLocaleString('en-US', { maximumFractionDigits: 6 })}`),
    /* 主数字：货币符号与小数缩小 */
    hero(value) {
      if (hidden) return html`<div class="money"><span class="masked" role="img" aria-label="${LABEL_HIDDEN}">••••••</span></div>`;
      if (!known(value)) return html`<div class="money">${unknown}</div>`;
      const amount = settle(value, 2);
      const [whole, cents] = group(amount, 2).split('.');
      return html`<div class="money">${sign(amount)}<small>¥</small>${whole}<em>.${cents}</em></div>`;
    },
    /* 主数字是比率 */
    heroRate(value) {
      if (hidden) return html`<div class="money"><span class="masked" role="img" aria-label="${LABEL_HIDDEN}">••••••</span></div>`;
      if (!known(value)) return html`<div class="money">${unknown}</div>`;
      const amount = settle(value * 100, 2);
      const [whole, part] = group(amount, 2).split('.');
      return html`<div class="money">${sign(amount, true)}${whole}<em>.${part}%</em></div>`;
    }
  };
}

/* 把一段标记念成一句话：替代文字留下，标签去掉。只用来拼 aria-label，拼进去时仍会转义 */
export const spoken = (markup) => String(markup).replace(/<span[^>]*aria-label="([^"]*)"[^>]*>[^<]*<\/span>/g, '$1').replace(/<[^>]+>/g, '').trim();

/* 2026-08-17 → 8 月 17 日。年份由所在位置交代 */
export function dayLabel(date) {
  const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(date || '')) || [];
  return month ? `${Number(month)} 月 ${Number(day)} 日` : '日期暂缺';
}
/* 不在今年的日子带上年份 */
export const datedLabel = (date, today) => (date && today && date.slice(0, 4) !== today.slice(0, 4) ? `${date.slice(0, 4)} 年 ${dayLabel(date)}` : dayLabel(date));
/* 一个时刻在本地是哪天、几点几分 */
export function localTime(value) {
  const at = new Date(value); const two = (number) => String(number).padStart(2, '0');
  return { date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, time: `${two(at.getHours())}:${two(at.getMinutes())}` };
}
