/* 年度回填的表单和试算结果（G2，定稿第 14 组）。填写、保存的过程和别的表单一样，在 forms.js 里。
   没填的几项写出自动推算的数，清空就回到它。 */
import { html } from '../ui/html.js';
import { field, fields, hint, kv } from '../ui/components.js';
import { yearlyRow } from '../selectors/yearly.js';
import { shownYearly } from '../commands/yearly.js';
import { choices } from './fund.js';

const PLUS = { plus: true };
const OLDEST = 30; // 往前列多少年
const known = (value) => value !== null && value !== undefined;

export const yearlyValues = (params, touched, { ledger }) => ({ year: params.id, ...shownYearly(ledger.snapshot, Number(params.id)), ...touched });

/* 现在页面上用的数。手填的已经在格子里，这里只给自动推算的 */
function autoOf(year, view) {
  const row = view.returns.years.find((item) => item.year === year);
  const before = view.returns.years.find((item) => item.year === year - 1);
  const pick = (value, source) => (known(value) && source !== 'manual' ? value : null);
  return {
    startNet: pick(row?.startNetCny ?? before?.endNetCny, row?.sources.start), endNet: pick(row?.endNetCny, row?.sources.end), inflow: row?.sources.inflow === 'none' ? null : pick(row?.netInflowCny, row?.sources.inflow),
    dividend: pick(row?.dividendCny, row?.sources.dividend), gain: pick(row?.gainCny, row?.sources.gain), rate: pick(row?.rate, row?.sources.rate)
  };
}

export function yearlyForm(values, { view, f, ledger }) {
  const year = Number(values.year);
  const now = Number(view.today.slice(0, 4));
  const filled = (one) => Boolean(yearlyRow(ledger.snapshot, one));
  const years = [...new Set([year, ...Array.from({ length: OLDEST }, (_, index) => now - index)])].sort((left, right) => right - left);
  const auto = autoOf(year, view);
  const place = (name) => (known(auto[name]) ? html`自动 ${name === 'rate' ? f.percent(auto.rate) : f.plain(auto[name], { max: 2 })}` : '选填');
  const box = (label, name) => field(label, name, { value: values[name], mode: 'decimal', extra: html`placeholder="${place(name)}"` });
  // 手机的数字键盘上没有负号，净出金和亏损要能换正负
  const signed = (label, name) => html`<div class="withAll">${box(label, name)}<button type="button" class="textBtn all" data-a="form:sign:${name}" aria-label="${label}换正负">＋/−</button></div>`;
  const direct = ['gain', 'rate', 'yieldRate'].some((name) => values[name]);
  return html`${choices('回填年度', 'year', years.map((one) => [String(one), `${one} 年${filled(one) ? ' · 已填' : one === now ? ' · 今年' : ''}`]), String(year))}
    ${fields(box('期初净资产', 'startNet'), box(year === now ? '当前净资产' : '期末净资产', 'endNet'))}
    ${fields(signed('净入金', 'inflow'), box('实际股息', 'dividend'))}
    <details class="more" ${direct ? 'open' : ''}><summary><span>已经知道收益或收益率</span><span class="side">直接填</span></summary>${fields(signed('年度收益', 'gain'), signed('收益率 %', 'rate'))}${values.yieldRate ? box('股息率 %', 'yieldRate') : ''}</details>
    ${field('回填依据', 'basis', { value: values.basis, extra: html`placeholder="如 券商年度结单"` })}
    ${hint(`只改这一年的合计，不会补出当年的快照、持仓和流水。清空一项就恢复自动推算。${year === now ? '今年填了的几项不再随行情变化。' : ''}`, 'plain')}`;
}

/* 这样填以后各是多少。会变的写出前后 */
export function yearlyRows(effect, { f }) {
  const { year, startNetCny, endNetCny, gainCny, rate, dividendCny, otherCny, others, life } = effect;
  const same = ([from, to]) => from === to || (known(from) && known(to) && Math.abs(from - to) < 5e-7);
  const pair = (values, show) => (same(values) || !known(values[0]) ? show(values[1]) : html`<span class="pair to"><span>${show(values[0])} →</span><span>${known(values[1]) ? show(values[1]) : '无'}</span></span>`);
  const cash = (value) => f.cash(value, PLUS);
  const percent = (value) => f.percent(value, PLUS);
  const line = (label, values, show, always = false) => ((always ? known(values[1]) : !same(values)) ? kv(label, pair(values, show), known(values[1]) ? f.tone(values[1]) : '') : '');
  const annual = known(life.annual[0]) || known(life.annual[1]);
  return html`${known(startNetCny[1]) && known(endNetCny[1]) ? kv('年度净变化', cash(endNetCny[1] - startNetCny[1])) : ''}
    ${known(gainCny[1]) || known(rate[1]) ? html`${line('扣除净入金后收益', gainCny, cash, true)}${line('收益率', rate, percent, true)}` : known(gainCny[0]) || known(rate[0]) ? kv('收益', '改回自动推算后没有数据') : kv('收益', '再填期初净资产或收益就能算出')}
    ${same(dividendCny) ? '' : kv('实收股息', pair(dividendCny, (value) => f.cash(value)))}
    ${known(otherCny[1]) && Math.abs(otherCny[1]) >= 1 ? kv('几项数字相差', cash(otherCny[1])) : ''}
    ${others.map((item) => (same(item.gainCny) ? line(`${item.year} 年收益率`, item.rate, percent) : line(`${item.year} 年收益`, item.gainCny, cash)))}
    ${line(annual ? '记录以来年化' : '记录以来累计', annual ? life.annual : life.rate, percent)}${year && annual ? line('记录以来累计收益', life.gainCny, cash) : ''}`;
}
