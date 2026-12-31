/* 路由与浏览器历史。
   每一层历史都记下「哪一页、什么参数、有没有开着弹层、第几层」。
   弹层也占一层，所以系统返回、手势返回和关闭按钮是同一件事：先关弹层，再退页面。
   地址里只有页面名。公司代码等参数放在历史记录自身的状态里，不进地址。 */
import { ROUTES, routeFromHash } from './routes.js';

const MARK = 'bebop-v3';
/* 浏览器迟迟没有完成后退时，不能一直不响应返回 */
const BACK_TIMEOUT_MS = 800;

export function createRouter({ window: win, onChange, onLeave = () => {} }) {
  let current = null;
  let serial = 0;
  let leaving = 0;

  const newKey = () => `${Date.now().toString(36)}-${(serial += 1)}`;
  const urlOf = (route) => `${win.location.pathname}${win.location.search}${route === 'home' ? '' : `#${route}`}`;
  const make = (route, params = {}, depth = 0) => ({ mark: MARK, route, params, sheet: null, depth, key: newKey() });
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  function valid(entry) {
    if (!entry || entry.mark !== MARK || !Object.hasOwn(ROUTES, entry.route)) return false;
    const { needs } = ROUTES[entry.route];
    return !needs || Boolean(entry.params?.[needs]);
  }
  function settle(entry, reason) {
    const previous = current;
    current = entry;
    onChange(entry, previous, reason);
  }
  function write(method, entry) { win.history[method](entry, '', urlOf(entry.route)); }

  function navigate(route, params = {}, { replace = false } = {}) {
    if (!Object.hasOwn(ROUTES, route) || leaving) return;
    if (!current.sheet && current.route === route && same(current.params, params)) { settle(current, 'reselect'); return; }
    onLeave(current);
    // 从弹层里去别的页：用新页顶替弹层那一层，返回时直接回到弹层下面的页
    const takeOver = replace || Boolean(current.sheet);
    const entry = make(route, params, takeOver ? current.depth : current.depth + 1);
    write(takeOver ? 'replaceState' : 'pushState', entry);
    settle(entry, 'navigate');
  }

  function openSheet(name, params = {}) {
    if (leaving) return;
    onLeave(current);
    const entry = { ...current, sheet: { name, params }, depth: current.sheet ? current.depth : current.depth + 1 };
    write(current.sheet ? 'replaceState' : 'pushState', entry);
    settle(entry, 'sheet');
  }

  function goBack() {
    if (leaving) return; // 连点两次只退一层
    leaving = win.setTimeout(() => { leaving = 0; }, BACK_TIMEOUT_MS);
    win.history.back();
  }
  function closeSheet() { if (current.sheet) goBack(); }
  function back() {
    if (current.sheet || current.depth > 0) { goBack(); return; }
    // 直接由地址打开的二级页没有上一层，回到它所属的一级页，不离开应用
    navigate(ROUTES[current.route].parent || 'home', {}, { replace: true });
  }

  function arrive(event) {
    win.clearTimeout(leaving);
    leaving = 0;
    onLeave(current);
    if (valid(event.state)) { settle(event.state, 'history'); return; }
    // 手工改了地址里的页面名：浏览器已新增一层，补上记录
    const entry = make(routeFromHash(win.location.hash), {}, current.depth + 1);
    write('replaceState', entry);
    settle(entry, 'address');
  }

  function start() {
    win.history.scrollRestoration = 'manual';
    win.addEventListener('popstate', arrive);
    // 刷新后浏览器仍留着这一层的记录，沿用它，返回的层数才对得上
    const kept = valid(win.history.state) ? win.history.state : null;
    const entry = kept || make(routeFromHash(win.location.hash));
    write('replaceState', entry);
    settle(entry, 'start');
  }

  return { start, navigate, openSheet, closeSheet, back, get current() { return current; } };
}
