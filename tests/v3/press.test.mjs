import assert from 'node:assert/strict';
import test from 'node:test';
import { guardPress } from '../../src/ui/press.js';

function rig() {
  const button = new EventTarget(); const timers = new Map(); let id = 0; let ends = 0;
  const pressing = guardPress(button, () => { ends += 1; }, { setTimer: (work, delay) => { id += 1; timers.set(id, { work, delay }); return id; }, clearTimer: (key) => timers.delete(key) });
  const run = (within) => { for (const [key, { work, delay }] of [...timers]) if (delay <= within) { timers.delete(key); work(); } };
  return { pressing, run, send: (...names) => names.forEach((name) => button.dispatchEvent(new Event(name))), ends: () => ends };
}
test('触屏：松手到点击之间还算按着，点击到了才结束', () => {
  const { pressing, run, send, ends } = rig();
  send('pointerdown', 'pointerup', 'pointerleave'); run(50); assert.equal(pressing(), true); assert.equal(ends(), 0);
  send('click'); run(0); assert.equal(pressing(), false); assert.equal(ends(), 1);
});
test('滑开没有点成，过一会儿照常放行，只补算一次', () => {
  const { pressing, run, send, ends } = rig();
  send('pointerdown', 'pointercancel', 'pointerleave'); run(1000); assert.equal(pressing(), false); assert.equal(ends(), 1);
});
test('连着按第二下，前一下的计时不会提前放行', () => {
  const { pressing, run, send } = rig();
  send('pointerdown', 'pointerup', 'pointerdown'); run(1000); assert.equal(pressing(), true);
});
