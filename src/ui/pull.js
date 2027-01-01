/* 下拉更新（K2b-03）。页面停在最上面时，一根手指往下拉，过了线松手就更新。
   先看清方向再接手：横着划的、往上滑的、两根手指的、没到顶的都不管，图表和标签照常用。
   只挪动画面，不改滚动位置，也不重载页面。指示圈在内容外面，更新时重画内容不影响它。 */
import { html } from './html.js';

const START_PX = 8; // 手指动了这么多才看方向
const LINE_PX = 56; // 画面拉下来这么多，松手就更新
const HOLD_PX = 44;
const MOST_PX = 88;
const EASE = 0.5; // 手指走两份，画面走一份
const SHOW_MS = 450; // 结果回来得再快，圈也转这么久，免得一闪

/* ready 说现在能不能拉；run 去更新，返回 Promise */
export function connectPull({ host, main, ready, run, win = window }) {
  const node = win.document.createElement('div');
  node.className = 'pull'; node.setAttribute('aria-hidden', 'true');
  node.innerHTML = html`<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" pathLength="100"/></svg>`;
  host.append(node);
  let from = null; let pulling = false; let distance = 0; let busy = false;

  function place(next, state = '') {
    distance = next;
    host.dataset.pull = state;
    main.style.transform = next ? `translateY(${next}px)` : '';
    node.style.setProperty('--pulled', `${next}px`);
    node.style.setProperty('--part', Math.min(1, next / LINE_PX).toFixed(3));
  }
  function drop() { from = null; if (pulling) { pulling = false; place(0); } }
  async function refresh() {
    busy = true; place(HOLD_PX, 'busy');
    try { await Promise.all([run(), new Promise((resolve) => { win.setTimeout(resolve, SHOW_MS); })]); } finally { busy = false; place(0); }
  }

  host.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1) { drop(); return; }
    if (busy || win.scrollY > 0 || (win.visualViewport?.scale || 1) > 1.01 || event.target.closest?.('.footnav, input, textarea, select') || !ready()) return;
    const [{ clientX: x, clientY: y }] = event.touches;
    from = { x, y }; node.style.top = `${main.getBoundingClientRect().top}px`;
  }, { passive: true });
  host.addEventListener('touchmove', (event) => {
    if (!from) return;
    if (event.touches.length !== 1) { drop(); return; }
    const [x, y] = [event.touches[0].clientX - from.x, event.touches[0].clientY - from.y];
    if (!pulling) {
      if (Math.max(Math.abs(x), Math.abs(y)) < START_PX) return;
      // 不是明显往下的，这一次都不再管
      if (y < Math.abs(x) * 1.2 || win.scrollY > 0 || !event.cancelable || !ready()) { from = null; return; }
      pulling = true;
    }
    if (event.cancelable) event.preventDefault();
    const next = Math.min(MOST_PX, Math.max(0, y - START_PX) * EASE);
    place(next, next >= LINE_PX ? 'armed' : 'drag');
  }, { passive: false });
  host.addEventListener('touchend', (event) => {
    const go = pulling && !event.touches.length && distance >= LINE_PX && ready();
    if (!go) { drop(); return; }
    from = null; pulling = false; void refresh();
  }, { passive: true });
  // 来电、系统手势打断的，不算松手
  host.addEventListener('touchcancel', drop, { passive: true });

  /* 换了页，画面回原处。已经发出去的更新照样走完 */
  return { leave() { from = null; pulling = false; place(0); } };
}
