/* 填完立刻去点保存时，试算不能在这一下中间冒出来把按钮顶走，否则就点空了。
   鼠标松开后紧接着就是点击；触屏不同，松手以后浏览器才补发失焦和点击，中间隔着别的任务。
   所以松手不算完，要等点击真的到了，或者等够时间确定不会来了。 */
const CLICK_WAIT_MS = 400;

export function guardPress(button, onEnd, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pressing = false;
  let timer = 0;
  const finish = (delay) => { clearTimer(timer); timer = setTimer(() => { pressing = false; onEnd(); }, delay); };
  button.addEventListener('pointerdown', () => { clearTimer(timer); pressing = true; });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => button.addEventListener(name, () => { if (pressing) finish(CLICK_WAIT_MS); }));
  button.addEventListener('click', () => { if (pressing) finish(0); });
  return () => pressing;
}
