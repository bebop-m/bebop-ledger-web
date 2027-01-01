/* 自动更新时不打断手上的动作（K2b）：手指还按着，或者页面正在滑，就等停下来再重画。
   不等的话，按下和抬起之间按钮被换掉，这一下就白点了；滑到一半也会被停住。 */
const STILL_MS = 250;
const MOST_MS = 4000; // 有的系统不报抬手，最多等这么久

export function whenCalm(work, win = window) {
  let held = false; let heldAt = 0; let moved = 0; let timer = 0;
  const now = () => win.performance.now();
  const busy = () => (held && now() - heldAt < MOST_MS) || now() - moved < STILL_MS;
  const listen = (names, run) => names.forEach((name) => win.addEventListener(name, run, { passive: true, capture: true }));
  listen(['pointerdown', 'touchstart'], () => { held = true; heldAt = now(); });
  listen(['pointerup', 'pointercancel', 'touchend', 'touchcancel'], () => { held = false; moved = now(); });
  listen(['scroll', 'touchmove'], () => { moved = now(); });
  return function ask() {
    win.clearTimeout(timer); timer = 0;
    if (busy()) { timer = win.setTimeout(ask, STILL_MS / 2); return; }
    work();
  };
}
