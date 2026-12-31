/* 净资产走势。横轴按日期等比，不按第几条记录，空档才看得出长短。
   每段各画一条线，段与段之间留空；只有一条记录的段画成一个点，不替它连线。
   图形按百分比定位，宽屏拉宽时线条粗细和字号不变。隐藏金额时不画，高低也不透露。 */
import { html } from './html.js';
import { maskedChart } from './components.js';
import { datedLabel } from './format.js';

const HEIGHT = 138;
const DAY_MS = 86400000;
const TICKS = 4;
const at = (date) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const short = (time) => new Date(time * DAY_MS).toISOString().slice(5, 10).replace('-', '.');
const round = (value) => Number(value.toFixed(2));

/* points：[{ date, netCny, segment }]，只含有净资产的日子，按日期先后 */
export function layout(points, marks = null) {
  const from = at(points[0].date);
  const span = Math.max(1, at(points.at(-1).date) - from);
  const values = points.map((point) => point.netCny);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (date) => round(((at(date) - from) / span) * 100);
  const y = (value) => (high === low ? HEIGHT / 2 : round(HEIGHT - 8 - ((value - low) / (high - low)) * (HEIGHT - 20)));
  const placed = points.map((point) => ({ ...point, x: x(point.date), y: y(point.netCny) }));
  const parts = [];
  placed.forEach((point) => { if (parts.at(-1)?.[0].segment === point.segment) parts.at(-1).push(point); else parts.push([point]); });
  const steps = Math.min(TICKS, span);
  const ticks = marks ? marks.map((item) => ({ x: x(item.date), text: item.text })) : [...new Set(Array.from({ length: steps + 1 }, (_, index) => Math.round((index / steps) * span)))].map((day) => ({ x: round((day / span) * 100), text: short(from + day) }));
  return { placed, parts, ticks };
}

const line = (part) => part.map((point, index) => `${index ? 'L' : 'M'}${point.x} ${point.y}`).join('');

export function trend(points, f, { label = '净资产走势', name = 'trend', say = null, ticks: marks = null } = {}) {
  if (f.hidden) return maskedChart('inChart');
  if (!points.length) return html`<div class="solo" data-anchor><p>这段时间没有可用的记录</p></div>`;
  if (points.length === 1) return html`<div class="solo" data-anchor><i class="dot"></i><b>${datedLabel(points[0].date, points[0].date)}　${f.cash(points[0].netCny)}</b><p>只有这一天的记录，积累几天后显示走势。</p></div>`;
  const { placed, parts, ticks } = layout(points, marks);
  const last = placed.at(-1);
  const spoken = (point) => (say ? String(say(point)) : `${datedLabel(point.date, last.date)}　${f.cash(point.netCny, { digits: 2 })}`);
  return html`<div class="trend" data-trend data-anchor role="slider" tabindex="0" aria-label="${label}" aria-valuemin="0" aria-valuemax="${placed.length - 1}" aria-valuenow="${placed.length - 1}" aria-valuetext="${spoken(last)}" data-points="${JSON.stringify(placed.map((point) => [point.x, round((point.y / HEIGHT) * 100), spoken(point)]))}">
    <div class="plot"><svg viewBox="0 0 100 ${HEIGHT}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${name}Fill" x1="0" y1="0" x2="0" y2="${HEIGHT}" gradientUnits="userSpaceOnUse"><stop stop-color="var(--line)" stop-opacity=".19"/><stop offset="1" stop-color="var(--line)" stop-opacity=".008"/></linearGradient></defs>
      ${[12, HEIGHT / 2, HEIGHT - 8].map((height) => html`<path class="grid" d="M0 ${height}H100"/>`)}
      ${parts.map((part) => (part.length > 1
        ? html`<path d="${line(part)}V${HEIGHT}H${part[0].x}Z" fill="url(#${name}Fill)"/><path class="line" d="${line(part)}"/>`
        : html`<path class="lone" d="M${part[0].x} ${part[0].y}h.01"/>`))}</svg>
      <span class="cursor" style="left:${last.x}%;top:${round((last.y / HEIGHT) * 100)}%"></span><span class="slice" style="left:${last.x}%"></span></div>
    <div class="ticks" aria-hidden="true">${ticks.map((tick) => html`<span style="left:${tick.x}%;transform:translateX(-${tick.x}%)">${tick.text}</span>`)}</div>
    <span class="tip" aria-hidden="true"></span></div>`;
}

/* 横坐标最近的一条记录。落在空档里时停在离得近的那一端，不编中间的值 */
export function nearest(points, x) {
  let best = 0;
  points.forEach(([left], index) => { if (Math.abs(left - x) < Math.abs(points[best][0] - x)) best = index; });
  return best;
}

/* 点按、横向拖动、鼠标移动和方向键都能看到某一天。竖向滑动仍是滚动页面 */
export function connectTrend(node) {
  const points = JSON.parse(node.dataset.points);
  const [plot, cursor, slice, tip] = ['.plot', '.cursor', '.slice', '.tip'].map((name) => node.querySelector(name));
  const end = points.length - 1;
  let index = end;
  let held = false;
  function show(next) {
    index = Math.max(0, Math.min(next, end));
    const [x, y, text] = points[index];
    cursor.style.left = `${x}%`; cursor.style.top = `${y}%`; slice.style.left = `${x}%`;
    tip.textContent = text;
    node.classList.add('on');
    const middle = plot.offsetLeft + (x / 100) * plot.offsetWidth;
    tip.style.left = `${Math.max(0, Math.min(node.clientWidth - tip.offsetWidth, middle - tip.offsetWidth / 2))}px`;
    node.setAttribute('aria-valuenow', index);
    node.setAttribute('aria-valuetext', text);
  }
  function reset() { show(end); node.classList.remove('on'); }
  const follow = (event) => { const box = plot.getBoundingClientRect(); show(nearest(points, ((event.clientX - box.left) / box.width) * 100)); };
  node.addEventListener('pointerdown', (event) => { held = true; node.setPointerCapture(event.pointerId); follow(event); });
  node.addEventListener('pointermove', (event) => { if (held || event.pointerType === 'mouse') follow(event); });
  for (const name of ['pointerup', 'pointercancel']) node.addEventListener(name, () => { held = false; });
  node.addEventListener('pointerleave', (event) => { if (!held && event.pointerType === 'mouse') reset(); });
  node.addEventListener('blur', reset);
  const KEYS = { ArrowLeft: () => index - 1, ArrowRight: () => index + 1, ArrowDown: () => index - 1, ArrowUp: () => index + 1, PageDown: () => index - 10, PageUp: () => index + 10, Home: () => 0, End: () => end };
  node.addEventListener('keydown', (event) => { if (!KEYS[event.key]) return; event.preventDefault(); show(KEYS[event.key]()); });
}
