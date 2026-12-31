/* 弹层。用原生 dialog：焦点留在层内，背后的页面不可操作，读屏按对话框朗读。
   这里只管画和手势，开与关都由路由决定，关闭按钮、点空白、下拉、Esc 走同一条路。 */
import { html } from './html.js';
import { iconButton } from './components.js';

const CLOSE_DISTANCE_PX = 90;
const CLOSE_SPEED = 0.5; // 像素每毫秒

/* 长弹层换屏后停在原来那一条。展开时一屏放得下，浏览器会把滚动值压小，那不是用户滚的，不更新记录。
   有输入框的弹层不管，键盘弹出时要让浏览器自己把输入框滚进来 */
function keepPlace(body) {
  if (body.querySelector('input, textarea, select')) return () => {};
  const items = () => [...body.querySelectorAll('.row, .kv, .hint, .sheetTitle')];
  const size = () => `${body.clientWidth}x${body.clientHeight}`;
  let known = size();
  let mark = null;
  let held = null;
  const capture = () => {
    held = null;
    if (body.scrollTop < 1) { mark = null; return; }
    const { top } = body.getBoundingClientRect();
    const index = items().findIndex((node) => node.getBoundingClientRect().bottom > top + 1);
    const box = items()[index]?.getBoundingClientRect();
    mark = box ? { index, gap: Math.max(0, box.top - top), hidden: box.top < top ? (top - box.top) / box.height : 0 } : null;
  };
  body.addEventListener('scroll', () => {
    if (size() !== known || (held !== null && Math.abs(body.scrollTop - held) <= 2)) return;
    capture();
  }, { passive: true });
  const watcher = new ResizeObserver(() => {
    if (size() === known) return;
    known = size();
    if (!mark) return;
    const box = items()[mark.index].getBoundingClientRect();
    body.scrollTop += box.top - body.getBoundingClientRect().top - mark.gap + mark.hidden * box.height;
    held = body.scrollTop;
  });
  watcher.observe(body);
  return () => watcher.disconnect();
}

export function createSheet({ host, requestClose }) {
  const layer = document.createElement('dialog');
  layer.className = 'layer';
  layer.setAttribute('aria-labelledby', 'sheetTitle');
  host.append(layer);
  let pressedOutside = false;
  let release = () => {};

  layer.addEventListener('cancel', (event) => { event.preventDefault(); requestClose(); });
  // 按下和松开都在空白处才算点空白，避免在输入框里拖选文字时误关
  layer.addEventListener('pointerdown', (event) => { pressedOutside = event.target === layer; });
  layer.addEventListener('click', (event) => { if (event.target === layer && pressedOutside) requestClose(); });

  // iPhone 上滑动空白处或滚不动的内容时，背后的页面会跟着滚
  layer.addEventListener('touchmove', (event) => {
    if (event.target.matches?.('input, textarea')) return;
    const body = event.target.closest?.('.sheetbody');
    if (!body || body.scrollHeight <= body.clientHeight) event.preventDefault();
  }, { passive: false });

  function connectDrag(panel, grab) {
    let from = null;
    grab.addEventListener('pointerdown', (event) => {
      from = { y: event.clientY, time: event.timeStamp };
      grab.setPointerCapture(event.pointerId);
      panel.classList.remove('settle');
    });
    grab.addEventListener('pointermove', (event) => {
      if (from) panel.style.transform = `translateY(${Math.max(0, event.clientY - from.y)}px)`;
    });
    const settle = (event) => {
      if (!from) return;
      const distance = event.clientY - from.y;
      const speed = distance / Math.max(1, event.timeStamp - from.time);
      from = null;
      if (event.type === 'pointerup' && (distance > CLOSE_DISTANCE_PX || (distance > 24 && speed > CLOSE_SPEED))) { requestClose(); return; }
      panel.classList.add('settle');
      panel.style.transform = '';
    };
    grab.addEventListener('pointerup', settle);
    grab.addEventListener('pointercancel', settle);
  }

  return {
    layer,
    get isOpen() { return layer.open; },
    show({ title, body, foot = '', tall = false }) {
      layer.innerHTML = html`<section class="sheet ${tall ? 'tall' : ''}"><div class="grab"></div>
        <div class="sheethead"><h1 id="sheetTitle" tabindex="-1" autofocus>${title}</h1>${iconButton('close', 'x', '关闭')}</div>
        <div class="sheetbody">${body}</div>${foot ? html`<div class="sheetfoot">${foot}</div>` : ''}</section><p class="said" role="status"></p>`;
      connectDrag(layer.querySelector('.sheet'), layer.querySelector('.grab'));
      // 背后的页面不跟着滚
      document.documentElement.style.overflow = 'hidden';
      if (!layer.open) layer.showModal(); else layer.querySelector('h1').focus();
      release();
      release = keepPlace(layer.querySelector('.sheetbody'));
    },
    hide() {
      document.documentElement.style.overflow = '';
      if (layer.open) layer.close();
      release();
      layer.replaceChildren();
    }
  };
}
