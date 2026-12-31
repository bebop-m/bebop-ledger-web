/* C1：路由、转义、金额格式、可视区域与设计变量。浏览器里的行为由 scripts/v3/verify-shell.mjs 检查 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGE_KEYS, LEGACY_PAGE_MAP } from '../../src/constants.js';
import { ALIASES, ROUTES, TABS, routeFromHash } from '../../src/app/routes.js';
import { createRouter } from '../../src/app/router.js';
import { html, trusted } from '../../src/ui/html.js';
import { createFormat, dayLabel } from '../../src/ui/format.js';
import { findItem } from '../../src/ui/reading.js';
import { readViewport } from '../../src/ui/viewport.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const text = (markup) => String(markup);

/* 只有历史与地址的窗口。后退是异步的，与浏览器一致 */
function fakeWindow(hash = '', state = null) {
  const entries = [{ state, hash }];
  let index = 0; let listener = null;
  const place = (url) => (url.includes('#') ? url.slice(url.indexOf('#')) : '');
  const win = {
    location: { pathname: '/v3.html', search: '?sample=normal', get hash() { return entries[index].hash; } },
    history: {
      get state() { return entries[index].state; }, get length() { return entries.length; },
      pushState(next, _, url) { entries.splice(index + 1); entries.push({ state: structuredClone(next), hash: place(url) }); index += 1; },
      replaceState(next, _, url) { entries[index] = { state: structuredClone(next), hash: place(url) }; },
      back() { setTimeout(() => win.move(-1), 0); }
    },
    addEventListener(name, handler) { if (name === 'popstate') listener = handler; },
    setTimeout, clearTimeout,
    move(step) { if (!entries[index + step]) { win.left = true; return; } index += step; listener({ state: entries[index].state }); },
    edit(next) { entries.splice(index + 1); entries.push({ state: null, hash: next }); index += 1; listener({ state: null }); },
    get urls() { return entries.map((item) => item.hash); }, get index() { return index; }
  };
  return win;
}
function begin(hash, state) {
  const win = fakeWindow(hash, state);
  const seen = [];
  const router = createRouter({ window: win, onChange: (entry, previous, reason) => seen.push(`${reason} ${entry.route}${entry.sheet ? `+${entry.sheet.name}` : ''}`) });
  router.start();
  return { win, router, seen, tick: () => new Promise((resolve) => { setTimeout(resolve, 5); }), now: () => `${router.current.route}${router.current.sheet ? `+${router.current.sheet.name}` : ''}` };
}

test('七个旧页面键和更早的别名都保留', () => {
  for (const key of PAGE_KEYS) { assert.equal(routeFromHash(`#${key}`), key); assert.ok(ROUTES[key].primary); }
  assert.deepEqual(ALIASES, LEGACY_PAGE_MAP);
  assert.equal(routeFromHash('#assets'), 'home');
  for (const hash of ['', '#', '#nowhere', '#constructor', '#__proto__', '#toString']) assert.equal(routeFromHash(hash), 'home', hash);
  assert.equal(routeFromHash('#company'), 'holdings');
  assert.deepEqual(TABS.map((item) => ROUTES[item.route].title), ['总览', '持仓', '记一笔', '股息', '历程']);
  Object.entries(ROUTES).forEach(([name, route]) => { if (route.parent) assert.ok(ROUTES[route.parent] && !ROUTES[route.parent].needs, `${name} 的上一级要能单独打开`); });
});

test('系统返回先关弹层，再退页面', async () => {
  const { win, router, now } = begin();
  router.navigate('holdings'); router.openSheet('picker');
  assert.equal(now(), 'holdings+picker');
  win.move(-1); assert.equal(now(), 'holdings');
  win.move(1); assert.equal(now(), 'holdings+picker');
  win.move(-1); win.move(-1); assert.equal(now(), 'home');
  assert.ok(!win.left);
});

test('连点关闭只退一层', async () => {
  const { router, now, tick } = begin();
  router.navigate('holdings'); router.openSheet('picker');
  router.closeSheet(); router.closeSheet(); router.back();
  await tick();
  assert.equal(now(), 'holdings');
  router.back(); await tick();
  assert.equal(now(), 'home');
});

test('从弹层去别的页，返回直接回到弹层下面的页', async () => {
  const { win, router, now, tick } = begin();
  router.navigate('fundamentals'); router.openSheet('picker'); router.navigate('company', { symbol: '600900.SH' });
  assert.equal(win.history.length, 3);
  router.back(); await tick();
  assert.equal(now(), 'fundamentals');
});

test('参数不进地址，刷新后仍在', async () => {
  const { win, router } = begin();
  router.navigate('company', { symbol: '600900.SH' });
  assert.deepEqual(win.urls, ['', '#company']);
  const again = begin('#company', structuredClone(win.history.state));
  assert.equal(again.router.current.params.symbol, '600900.SH');
  assert.equal(again.router.current.depth, 1);
});

test('直接打开二级页，返回到所属的一级页而不是离开', async () => {
  const { win, router, now, tick } = begin('#records');
  router.back(); await tick();
  assert.equal(now(), 'income');
  assert.ok(!win.left);
  assert.equal(win.history.length, 1);
});

test('手工改地址后，返回层数仍对得上', async () => {
  const { win, router, now, tick } = begin();
  win.edit('#dividends'); assert.equal(now(), 'dividends'); assert.equal(router.current.depth, 1);
  win.edit('#assets'); assert.equal(now(), 'home'); assert.deepEqual(win.urls, ['', '#dividends', '']);
  router.back(); await tick(); assert.equal(now(), 'dividends');
  router.back(); await tick(); assert.equal(now(), 'home'); assert.equal(router.current.depth, 0);
});

test('重复点当前页不增加历史；来路不明的历史记录不采用', () => {
  const { win, router, seen } = begin('#holdings', { mark: 'other', route: 'company' });
  assert.equal(router.current.route, 'holdings');
  router.navigate('holdings');
  assert.equal(win.history.length, 1);
  assert.equal(seen.at(-1), 'reselect holdings');
  assert.equal(begin('', { mark: 'bebop-v3', route: 'company', params: {} }).router.current.route, 'home');
});

test('插入标记的值一律转义', () => {
  const name = '<img src=x onerror=alert(1)>"\'&';
  assert.equal(text(html`<b title="${name}">${name}</b>`), '<b title="&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;">&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;</b>');
  assert.equal(text(html`${[html`<i>1</i>`, '<', null, false, 0]}`), '<i>1</i>&lt;0');
  // 长得像标记对象的数据也不放行
  assert.equal(text(html`${{ text: '<b>' }}`), '[object Object]');
  assert.equal(text(html`${trusted('<path/>')}`), '<path/>');
});

test('金额：到分、不出现负零、未知不当作零', () => {
  const f = createFormat(false);
  const cash = (value, options) => text(f.cash(value, options));
  assert.equal(cash(343000), '¥343,000');
  assert.equal(cash(30420.6), '¥30,420.60');
  assert.equal(cash(-1264, { plus: true }), '−¥1,264');
  assert.equal(cash(2640, { plus: true }), '+¥2,640');
  assert.equal(cash(0, { plus: true }), '¥0');
  assert.equal(cash(-0.001), '¥0');
  assert.equal(cash(0.1 + 0.2), '¥0.30');
  assert.equal(cash(1.005 * 1000), '¥1,005');
  for (const value of [null, undefined, NaN, Infinity, '12']) assert.match(cash(value), /aria-label="暂缺">—/, String(value));
  assert.equal(text(f.shares(100.123456)), '100.123456');
  assert.equal(text(f.percent(0.1693716)), '16.94%');
  assert.match(text(f.hero(368420.6)), /<small>¥<\/small>368,420<em>\.60<\/em>/);
  assert.match(text(f.hero(null)), /暂缺/);
  assert.equal(f.tone(5), 'up'); assert.equal(f.tone(-5), 'down'); assert.equal(f.tone(0), ''); assert.equal(f.tone(null), '');
});

test('隐藏金额时不留数字、不留涨跌、也不透露是否缺数', () => {
  const f = createFormat(true);
  for (const make of [f.cash, f.percent, f.shares, f.hero]) {
    const outputs = [12345.67, -1, 0, null].map((value) => text(make(value, { plus: true })));
    assert.equal(new Set(outputs).size, 1);
    assert.doesNotMatch(outputs[0], /\d|¥|%|−|\+/);
  }
  for (const value of [5, -5, 0]) assert.equal(f.tone(value), '');
});

test('日期写法', () => {
  assert.equal(dayLabel('2026-08-07'), '8 月 7 日');
  for (const value of ['', null, 'x', '2026-8-7']) assert.equal(dayLabel(value), '日期暂缺');
});

test('键盘弹出按可视区域判断，双指放大不算', () => {
  const view = (visualViewport) => readViewport({ innerHeight: 844, visualViewport });
  assert.deepEqual(view({ height: 508, offsetTop: 40.4, scale: 1 }), { top: 40, height: 508, keyboard: true });
  assert.deepEqual(view({ height: 790, offsetTop: 0, scale: 1 }), { top: 0, height: 790, keyboard: false });
  assert.deepEqual(view({ height: 422, offsetTop: 200, scale: 2 }), { top: 0, height: 844, keyboard: false });
  assert.deepEqual(view(undefined), { top: 0, height: 844, keyboard: false });
});

test('换屏后按条目名称找回阅读位置，找不到时退回原来的次序', () => {
  const names = ['甲', '乙', '乙', '丙'];
  assert.equal(findItem(names, { name: '乙', nth: 1, index: 0 }), 2);
  assert.equal(findItem(['新增', ...names], { name: '丙', nth: 0, index: 3 }), 4);
  assert.equal(findItem(names, { name: '丁', nth: 0, index: 1 }), 1);
  assert.equal(findItem(['甲'], { name: '乙', nth: 1, index: 9 }), 0);
});

test('深浅两套文字颜色对比度都不低于 4.5', async () => {
  const css = await readFile(join(ROOT, 'src/ui/tokens.css'), 'utf8');
  const [light, dark] = css.split('@media (prefers-color-scheme: dark)').map((part) => Object.fromEntries([...part.matchAll(/--([a-z]+): (#[0-9a-f]{3,6})\b/g)].map(([, name, value]) => [name, value])));
  const luminance = (hex) => { const full = hex.length === 4 ? [...hex.slice(1)].map((char) => char + char).join('') : hex.slice(1); const [r, g, b] = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (left, right) => { const [high, low] = [luminance(left), luminance(right)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };
  const enough = (pair, ratio) => assert.ok(ratio >= 4.5, `${pair} ${ratio.toFixed(2)}`);
  // “已到账”标签的底色是 11% 青色叠在页面底色上，要按叠出来的颜色算
  const full = (hex) => (hex.length === 4 ? `#${[...hex.slice(1)].map((char) => char + char).join('')}` : hex);
  const over = (top, base, share) => `#${[1, 3, 5].map((at) => Math.round(parseInt(full(top).slice(at, at + 2), 16) * share + parseInt(full(base).slice(at, at + 2), 16) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
  assert.match(await readFile(join(ROOT, 'src/ui/base.css'), 'utf8'), /\.badge\.done \{ background: color-mix\(in srgb, var\(--teal\) 11%, transparent\); color: var\(--done\); \}/);
  for (const [name, set] of [['浅', light], ['深', { ...light, ...dark }]]) {
    for (const [ink, base] of [['ink', 'base'], ['sub', 'base'], ['sub', 'soft'], ['blue', 'base'], ['blue', 'tint'], ['up', 'base'], ['down', 'base'], ['orange', 'cream'], ['ink', 'tint']]) {
      enough(`${name} ${ink}/${base}`, contrast(set[ink], set[base]));
    }
    enough(`${name} 主按钮`, contrast('#ffffff', set.bar));
    enough(`${name} 已到账标签`, contrast(set.done, over(set.teal, set.base, 0.11)));
  }
});

test('新界面不写存储、不取数、不引用旧界面', async () => {
  const files = ['src/app/router.js', 'src/app/routes.js', 'src/app/shell.js', ...(await Promise.all(['src/ui', 'src/pages'].map(async (folder) => (await readdir(join(ROOT, folder))).map((name) => `${folder}/${name}`)))).flat()].filter((name) => name.endsWith('.js'));
  assert.ok(files.length >= 10);
  for (const name of files) {
    const source = await readFile(join(ROOT, name), 'utf8');
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|sendBeacon/, name);
    assert.doesNotMatch(source, /from '\.\.?\/(\.\.\/)?(main|render|modal|network|sync|state|state-actions|compute|storage|utils)[./]/, name);
    assert.doesNotMatch(source, /\son[a-z]+=/, `${name} 内联事件`);
  }
});
