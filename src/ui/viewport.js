/* 可视区域。iPhone 弹出键盘时页面高度不变，只有可视区域变矮、并可能上移，
   所以弹层不能按页面高度摆放，要跟着可视区域走。折叠屏开合时同样由这里更新。 */
const KEYBOARD_MIN_PX = 120;

export function readViewport(win) {
  const visual = win.visualViewport;
  const full = win.innerHeight;
  // 双指放大时可视区域也会变小，那不是键盘
  if (!visual || visual.scale > 1.01) return { top: 0, height: full, keyboard: false };
  return { top: Math.max(0, Math.round(visual.offsetTop)), height: Math.round(visual.height), keyboard: full - visual.height > KEYBOARD_MIN_PX };
}

export const typing = (node) => Boolean(node?.matches?.('input:not([type=checkbox], [type=radio], [type=file]), textarea, select'));

export function trackViewport(win = window) {
  const root = win.document.documentElement;
  let tallest = win.innerHeight;
  let widest = win.innerWidth;
  const update = (event) => {
    const { top, height, keyboard } = readViewport(win);
    // 换屏或转向后，原来的高度不能再拿来比
    if (win.innerWidth !== widest) { widest = win.innerWidth; tallest = win.innerHeight; }
    tallest = Math.max(tallest, win.innerHeight);
    const active = win.document.activeElement;
    // 安卓上整页跟着键盘变矮，可视区域与页面一样高，要和变矮之前比
    const shrunk = typing(active) && tallest - win.innerHeight > KEYBOARD_MIN_PX;
    root.style.setProperty('--vv-top', `${top}px`);
    root.style.setProperty('--vv-height', `${height}px`);
    root.toggleAttribute('data-keyboard', keyboard || shrunk);
    // 只在键盘出现或换了输入框时带到可见处，用户自己滚动时不抢
    if ((keyboard || shrunk) && typing(active) && event?.type !== 'scroll') active.scrollIntoView({ block: 'nearest' });
  };
  win.visualViewport?.addEventListener('resize', update);
  win.visualViewport?.addEventListener('scroll', update);
  win.addEventListener('resize', update);
  win.document.addEventListener('focusin', update);
  update();
  return update;
}
