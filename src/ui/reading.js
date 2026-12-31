/* 阅读位置。记的是「顶栏下面第一条是什么、露出多少」，不是像素值：
   折叠屏两块屏换行不同，同一个像素值对应的内容也不同。
   展开后一屏放得下时，浏览器会把滚动值压小，这不是用户的意思，所以要分清两种滚动：
   用户滚动更新记录；换屏引起的滚动不更新，折回来时按记录还原。 */
const ITEMS = '.hero, .stats, .tabs, .range, .seg, .section, .row, .kv, .hint, .pending, .maskedChart, .dateHead, .blank, [data-anchor]';
/* 换屏后这段时间内，没有伴随手势的滚动都算浏览器自己的调整 */
const SETTLE_MS = 400;
/* 工具栏收起、展开时高度也会变，幅度比这小，不算换屏 */
const HEIGHT_CHANGE_PX = 120;
const MOVED_PX = 2;
export const TOP = null;

export const nameOfItem = (node) => `${node.classList[0]}|${node.dataset.a || ''}|${(node.querySelector('strong, h2, .cap') || node.querySelector('span') || node).textContent.slice(0, 40)}`;

/* 在一组条目里找回同名的第几条；名字没了就退回原来的次序 */
export function findItem(names, anchor) {
  let seen = -1;
  const found = names.findIndex((name) => name === anchor.name && (seen += 1) === anchor.nth);
  return found >= 0 ? found : Math.min(anchor.index, names.length - 1);
}

export function trackReading({ head, main, isTyping = () => false, win = window }) {
  const root = win.document.documentElement;
  const size = () => ({ width: root.clientWidth, height: root.clientHeight });
  let anchor = TOP;
  let known = size();
  let held = null; // 还原后停住的位置。没有离开它，就不算滚动过
  let settleUntil = 0;
  let touched = false;
  let timer = 0;

  const items = () => [...main.querySelectorAll(ITEMS)];
  const edge = () => head.getBoundingClientRect().bottom;
  const place = () => Math.min(Math.max(0, win.scrollY), Math.max(0, root.scrollHeight - root.clientHeight));
  const resized = () => {
    const now = size();
    return now.width !== known.width || (Math.abs(now.height - known.height) > HEIGHT_CHANGE_PX && !isTyping());
  };

  function capture() {
    held = null;
    if (place() < 1) { anchor = TOP; return; }
    const line = edge();
    const list = items();
    const index = list.findIndex((node) => node.getBoundingClientRect().bottom > line + 1);
    if (index < 0) return;
    const names = list.map(nameOfItem);
    const box = list[index].getBoundingClientRect();
    const gap = box.top - line;
    // 被顶栏盖住一截时按比例记，换行后高度变了仍停在同一处
    anchor = { name: names[index], nth: names.slice(0, index).filter((name) => name === names[index]).length, index, gap: Math.max(0, gap), hidden: gap < 0 ? -gap / box.height : 0 };
  }

  function restore(next = anchor) {
    anchor = next;
    const list = anchor === TOP ? [] : items();
    if (!list.length) win.scrollTo(0, 0);
    else {
      const box = list[findItem(list.map(nameOfItem), anchor)].getBoundingClientRect();
      win.scrollTo(0, win.scrollY + box.top - edge() - anchor.gap + anchor.hidden * box.height);
    }
    held = place();
  }

  function onResize() {
    if (!resized()) { if (!isTyping()) known = size(); return; }
    known = size();
    touched = false;
    settleUntil = win.performance.now() + SETTLE_MS;
    restore();
    // 折叠动画途中尺寸会连着变，停稳后再对一次。期间用户已经动手就不抢
    win.clearTimeout(timer);
    timer = win.setTimeout(() => { if (!touched && held !== null) restore(); }, SETTLE_MS);
  }
  /* 滚动事件可能比尺寸事件先到，尺寸对不上时留给 onResize 处理 */
  function onScroll() {
    if (resized()) return;
    if (held !== null && Math.abs(place() - held) <= MOVED_PX) return;
    if (!touched && win.performance.now() < settleUntil) return;
    capture();
  }
  const onTouch = () => { touched = true; };

  win.addEventListener('resize', onResize);
  win.addEventListener('scroll', onScroll, { passive: true });
  for (const name of ['touchmove', 'wheel', 'keydown', 'mousedown']) win.addEventListener(name, onTouch, { passive: true, capture: true });

  return {
    restore, capture,
    /* 离开页面前取走。滚动事件每帧才来一次，先补上最后一次 */
    take() { onScroll(); return anchor; },
    /* 用户要求回到顶部 */
    toTop(behavior) { anchor = TOP; held = null; touched = true; win.scrollTo({ top: 0, behavior }); }
  };
}
