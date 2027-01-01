/* 分享预览（G2）：先在页面上看样子，再生成图片。图只在本机画，不发任何请求。
   页面和图片用同一份内容（selectors/year-review.js 的 posterOf），遮住的数在那里就没有给，不靠画的时候盖住。 */
import { html } from '../ui/html.js';
import { createFormat, datedLabel, dayLabel } from '../ui/format.js';
import { logo } from '../ui/icons.js';
import { badge, empty, hint, inset, kv, primary, row, stat, symbolIcon } from '../ui/components.js';
import { unsettled } from './shared.js';
import { mixOf, posterOf } from '../selectors/year-review.js';
import { RING, barsOf, drawPoster, ringOf, toneOf } from '../ui/poster.js';

const PLUS = { plus: true };
const yearIn = (view, params) => view.returns.years.find((item) => String(item.year) === String(params.year)) || null;
const spanOf = ({ year, from, to }) => (!from && !to ? '全年' : from ? `${dayLabel(from)}至${to ? ` ${dayLabel(to)}` : '年末'}` : to.startsWith(String(year)) ? `截至 ${dayLabel(to)}` : `截至 ${datedLabel(to, `${year}-01-01`)}`);

const portion = (tenths) => (tenths > 0 ? `${(tenths / 10).toFixed(1)}%` : '<0.1%');
/* 图上的字。遮住的金额是四个点 */
export function wordsOf(poster) {
  const f = createFormat(false);
  const plain = (value) => String(value);
  const dots = '••••';
  const rough = poster.rough ? ' · 估算' : '';
  return {
    title: `${poster.year} 年投资回顾`, span: `${spanOf(poster)} · 人民币`,
    main: !poster.hasRate ? '' : poster.rate === null ? dots : plain(f.percent(poster.rate, PLUS)), mainNote: poster.hasRate ? `收益率${rough}` : '',
    bars: poster.bars.map(({ year, rate, rough: loose }) => ({ label: `${year}${loose ? ' 估' : ''}`, rate })),
    figures: [poster.hasGain ? [`账面收益${rough}`, poster.gainCny === null ? dots : plain(f.cash(poster.gainCny, PLUS))] : null, poster.hasDividend ? ['已收股息', poster.dividendCny === null ? dots : plain(f.cash(poster.dividendCny))] : null].filter(Boolean),
    ...(poster.shares ? { ring: { date: dayLabel(poster.shares.date), rows: poster.shares.rows.map(({ label, tenths, rest }) => ({ label, tenths, rest, share: portion(tenths) })) } } : {})
  };
}
const posterIn = ({ view, params, ui, f, nameOf, sync, demo }) => { const item = yearIn(view, params); return item && posterOf(view, unsettled({ sync, demo }) ? { ...item, unsettled: true } : item, { reveal: ui.reveal === true, hidden: f.hidden, ratio: ui.ratio === true, names: ui.names === true, nameOf }); };
const ringPart = ({ date, rows }) => html`<div class="ring"><div class="ringShape"><svg viewBox="0 0 ${RING.size} ${RING.size}" aria-hidden="true">${ringOf(rows).map((path, index) => (path ? html`<path class="${toneOf(rows[index], index)}" d="${path}"/>` : ''))}</svg><div><b>股票持仓</b><small>${date}</small></div></div>
      <ul class="ringRows">${rows.map((item, index) => html`<li><i class="${toneOf(item, index)}" aria-hidden="true"></i><span>${item.label}</span><b>${item.share}</b></li>`)}</ul></div>`;
/* 不能画的时候说一句为什么，别的照样能分享 */
const WHY = { emptied: (date) => `${date ? `${dayLabel(date)}` : '年末'}没有持有股票`, blank: () => '这一年没有留下持仓', price: (date) => `${dayLabel(date)}有股票缺价格，算不准比例` };
const choice = (key, on, icon, title, note) => html`<button type="button" class="row" role="switch" aria-checked="${on ? 'true' : 'false'}" data-a="toggle:${key}">${symbolIcon(icon)}<span class="grow"><strong>${title}</strong><small>${note}</small></span>${badge(on ? '开启' : '关闭', 'open')}</button>`;

export function share(context) {
  const { f, ui } = context;
  const poster = posterIn(context);
  if (!poster) return empty('没有这一年的记录', '', 'book', ['查看历程', 'go:income']);
  const words = wordsOf(poster);
  const { bars, zero } = barsOf(words.bars, 100);
  const mix = mixOf(yearIn(context.view, context.params));
  return html`${inset(html`<div class="poster"><div class="posterName">${logo} 波普账本</div><h2>${words.title}</h2><p>${words.span}</p>
      ${words.main ? html`<div class="posterNumber">${words.main}</div><span>${words.mainNote}</span>` : ''}
      ${bars.length ? html`<div class="posterBars" aria-hidden="true">${bars.map((bar, index) => html`<span><i class="${index === bars.length - 1 ? 'last' : ''}${bar.up < 0 ? ' down' : ''}" style="top:${(zero - Math.max(0, bar.up)).toFixed(1)}px;height:${bar.size.toFixed(1)}px"></i><em>${bar.label}</em></span>`)}</div>` : ''}
      ${words.figures.length ? html`<div class="stats">${words.figures.map(([name, value]) => stat(name, value))}</div>` : ''}${words.ring ? ringPart(words.ring) : ''}</div>
    ${f.hidden ? row({ lead: symbolIcon('off'), title: '金额已隐藏', note: '图上的收益率也一起遮住了' }) : html`${choice('reveal', ui.reveal, 'eye', '展示实际金额', '收益与股息，不含账号')}
      ${mix.why ? row({ lead: symbolIcon('pie'), title: '图上不放持仓比例', note: WHY[mix.why](mix.date) }) : choice('ratio', ui.ratio, 'pie', '显示持仓比例', '前五大与其余，默认不写公司名称')}
      ${!mix.why && ui.ratio ? choice('names', ui.names, 'list', '显示公司名称', '只用这一次，离开本页就关掉') : ''}`}
    ${unsettled(context) ? hint('这台设备的账和云端还没有核对，图上的收益写明是估算。', 'plain') : poster.rough ? hint('这一年的现金或持股还有说不清的差额，图上的收益写明是估算。', 'plain') : ''}${primary('检查分享内容', 'sheet:proof')}${hint('这是本地预览，不会上传或发送。', 'plain')}`, 'bottom')}`;
}

/* ── 分享前检查 ──
   打开时就把图画好，点下去能直接交给系统的分享面板（浏览器要求紧跟着点击）。没有分享面板的就存成图片 */
export function proof(context) {
  const poster = posterIn({ ...context, params: context.from });
  if (!poster) return { title: '分享前检查', body: empty('没有这一年的记录') };
  const words = wordsOf(poster);
  const shown = poster.bars.filter(({ rate }) => rate !== null);
  const rates = shown.map(({ year }) => year);
  const loose = shown.some(({ rough }) => rough) ? ' · 含估算' : '';
  return {
    title: '分享前检查', tall: true,
    body: html`<div class="proof"><img alt="${words.title}" width="180" hidden></div>
      ${kv('显示收益率', !rates.length ? '否' : `${rates.length > 1 ? `${rates[0]}–${rates.at(-1)}` : rates[0]} 年${loose}`)}${kv('显示金额', poster.money ? '是' : '否')}${words.ring ? html`${kv('持仓比例', words.ring.rows.at(-1).rest ? '前五大与其余' : '全部持仓')}${kv('公司名称', poster.shares.named ? '显示' : '不显示')}` : kv('公司与持仓', '不包含')}${kv('账号与备注', '不包含')}<div class="formNote" role="alert"></div>`,
    foot: html`<button type="button" class="primary send" disabled>分享图片</button>`,
    connect(layer, tools) { connectProof(layer, words, `波普账本-${poster.year}年回顾.png`, tools); }, stop: discard
  };
}
/* 图只在检查的时候留着。关掉、换新图、隐藏金额时马上收回，晚到的旧图也不要 */
let last = '';
let turn = 0;
function discard() { turn += 1; if (last) URL.revokeObjectURL(last); last = ''; }
function connectProof(layer, words, name, { notice, close }) {
  const [image, button, note] = [layer.querySelector('.proof img'), layer.querySelector('.send'), layer.querySelector('.formNote')];
  discard(); const own = turn;
  const failed = () => { if (own === turn) note.innerHTML = hint('图片没有生成出来，关掉再打开一次就行。'); };
  drawPoster(words).then((blob) => {
    if (own !== turn || !image.isConnected) return;
    const file = new File([blob], name, { type: 'image/png' });
    const direct = typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] });
    last = URL.createObjectURL(blob);
    image.src = last; image.hidden = false;
    button.textContent = direct ? '分享图片' : '保存图片'; button.disabled = false;
    button.addEventListener('click', async () => {
      if (!direct) { const link = Object.assign(document.createElement('a'), { href: last, download: name }); link.click(); notice('图片已保存'); return; }
      button.disabled = true;
      // 在系统面板里取消，就当没分享过
      try { await navigator.share({ files: [file] }); if (own === turn) close(); } catch (error) { if (error?.name !== 'AbortError') failed(); } finally { button.disabled = false; }
    });
  }).catch(failed);
}
