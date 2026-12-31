#!/usr/bin/env node
/* I1：候选版的体验普查。npm run v3:candidate [-- --write] [--shots] [--only=普查,键盘]
   别的脚本逐项核对账目，这里不写死页面名单：从每一页出发，把能点开的标签、弹层和表单都点开，
   对看到的每个画面量同样几件事：窄屏到大屏、放大文字、深浅色对比度、读屏名称、隐藏金额、减少动效、纯键盘。
   只用合成样本。放大文字改的是根字号，和 iPhone 的“更大字体”走同一条路；读屏看的是浏览器的无障碍树，不等于真人听过。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { ROUTES } from '../../src/app/routes.js';
import { openBrowser, parseArgs } from './browser.mjs';

const OUT = 'docs/V3交付/I批';
const args = parseArgs();
const HIT = 44;
const WIDTHS = [[320, 568], [375, 667], [390, 844], [430, 932], [890, 626]];
/* 放大文字：[倍数, 宽, 高] */
const LARGE = [[1.35, 320, 568], [1.35, 390, 844], [2, 320, 568], [2, 390, 844]];
const problems = []; let count = 0;
const check = (scope, name, passed, detail = '') => { count += 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${detail}）` : ''}`); };
const some = (list, limit = 6) => `${list.slice(0, limit).join('；')}${list.length > limit ? `；等 ${list.length} 处` : ''}`;
let origin = '';

let turn = 0;
/* 给了 reuse 就在同一个标签页里重新载入，偏好库先删掉，不带上一个画面留下的选择 */
async function openPage(browser, { width = 390, height = 844, query = 'sample=normal', hash = '', scheme = 'light', motion = 'reduce', touch = true, reuse = null } = {}) {
  let page = reuse;
  if (!page) {
    const context = await browser.createBrowserContext(); page = await context.newPage(); page.setDefaultTimeout(12000);
    page.on('pageerror', (error) => page.problems.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') page.problems.push(message.text()); });
    await page.evaluateOnNewDocument(() => { const name = `bebop-v3-preview:sample-${new URLSearchParams(location.search).get('sample')}:prefs`; if (new URLSearchParams(location.search).has('turn')) indexedDB.deleteDatabase(name); });
  }
  page.problems = []; turn += 1;
  await page.setViewport({ width, height, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }]);
  await page.goto(`${origin}/v3.html?${query}&turn=${turn}${hash ? `#${hash}` : ''}`);
  await page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready', { polling: 50 });
  await settle(page);
  return page;
}
const settle = (page) => page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 90); }));
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${CSS.escape(name)}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const goto = async (page, hash) => { await page.evaluate((name) => { location.hash = name; }, hash); await settle(page); };
const close = (page) => page.browserContext().close();
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/* 换了尺寸只等版面重排，不等数据。弹层的高度由 resize 事件更新，要等它跟上 */
const relaid = (page) => page.evaluate(async () => { for (let turn = 0; turn < 60; turn += 1) { await new Promise((resolve) => { setTimeout(resolve, 12); }); if (turn && parseInt(document.documentElement.style.getPropertyValue('--vv-height'), 10) === Math.round(visualViewport.height)) return; } });
/* 同时最多开几页，电脑不过载。--part=1/3 只走三分之一的页面，几份可以同时跑 */
const PAGES = Number(args.pages) || 10;
const part = args.part ? String(args.part).split('/').map(Number) : null;
const ORDER = Object.keys(ROUTES).filter((name) => !ROUTES[name].needs);
const mine = (route) => !part || ORDER.indexOf(route) % part[1] === part[0] - 1;

/* ── 找出所有画面 ── */
const signature = (page) => page.evaluate(() => {
  const main = document.querySelector('main'); const layer = document.querySelector('.layer[open]');
  const on = [...(layer || main).querySelectorAll('[aria-pressed="true"], [aria-checked="true"]')].map((node) => node.dataset.a).filter((name) => /^(ui|form|toggle|range|compare)/.test(name || ''));
  return [main.dataset.route, document.querySelector('.apphead h1').innerText.trim(), layer?.querySelector('h1')?.innerText || '', on.join(','), (layer || main).querySelectorAll('input, select').length].join('|');
});
/* 值得点开的动作。同一类只取头两个，标签页逐个点 */
const OPENERS = /^(ui|sheet|toggle|company|valuation|business|annual|share|review|month|form:open|form:side|form:kind|edit|compare|ranking|range|records):?/;
const candidates = (page) => page.evaluate((pattern) => {
  const layer = document.querySelector('.layer[open]'); const seen = {}; const out = [];
  (layer ? [layer] : [document.querySelector('.apphead'), document.querySelector('main')]).forEach((root) => root.querySelectorAll('[data-a]').forEach((node) => {
    const name = node.dataset.a; if (!new RegExp(pattern).test(name) || node.disabled || node.getAttribute('aria-pressed') === 'true') return;
    const kind = /^(ui|form)/.test(name) ? name : name.split(':').slice(0, name.startsWith('sheet') || name.startsWith('edit') ? 2 : 1).join(':');
    seen[kind] = (seen[kind] || 0) + 1; if (seen[kind] <= (/^(ui|form)/.test(name) ? 1 : 2) && !out.includes(name)) out.push(name);
  }));
  return out;
}, OPENERS.source);
/* 边找边量：每打开一个没见过的画面就当场量完，不再重开。同一层的分给几页一起走 */
async function roam(browser, query, depth, visit) {
  const known = new Set();
  const queue = Object.keys(ROUTES).filter((name) => !ROUTES[name].needs && mine(name)).map((route) => ({ route, path: [] }));
  let busy = 0;
  await Promise.all(Array.from({ length: PAGES }, async () => {
    let page = null;
    while (queue.length || busy) {
      const state = queue.shift();
      if (!state) { await wait(40); continue; }
      busy += 1;
      const { route, path } = state; const at = `${route}${path.length ? ` [${path.join(' → ')}]` : ''}`;
      try {
        page = await openPage(browser, { query, hash: route, reuse: page });
        for (const action of path) await tap(page, action);
        const found = await signature(page); const fresh = !known.has(`${route}·${found}`) && !(path.length && known.has(found));
        if (fresh) { known.add(`${route}·${found}`); known.add(found); if (path.length < depth) queue.push(...(await candidates(page)).map((action) => ({ route, path: [...path, action] }))); await visit(page, `${query === 'sample=normal' ? '' : `${query.slice(7)} `}${found.split('|').slice(1, 3).filter(Boolean).join(' ')} ${at}`); }
        check(at, '没有脚本错误', !page.problems.length, page.problems[0]);
      } catch (error) { check(at, '走完', false, error.message.split('\n')[0]); }
      busy -= 1;
    }
    if (page) await close(page);
  }));
}

/* ── 每个画面量什么。下面几个函数在页面里运行 ── */
function measureBox(hit) {
  const width = document.documentElement.clientWidth;
  const root = document.querySelector('.layer[open]') || document.querySelector('#v3App');
  const label = (node) => (node.getAttribute('aria-label') || node.innerText || node.name || node.className || node.tagName).replace(/\s+/g, ' ').slice(0, 20);
  const small = []; const outside = []; const clipped = []; const overlap = [];
  const shown = (node) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0 && node.checkVisibility({ visibilityProperty: true }); };
  root.querySelectorAll('button, a[href], input, select, summary, [role=slider]').forEach((node) => {
    if (!shown(node)) return; const box = node.getBoundingClientRect();
    // 小字按钮的点按范围由一层透明的边撑开
    const grow = node.matches('.textBtn') ? [20, 28] : [0, 0];
    const narrow = node.matches('.barCol, .gainCol') && box.width >= 21;
    if ((box.width + grow[0] < hit - 0.1 && !narrow) || box.height + grow[1] < hit - 0.1) small.push(`${label(node)} ${box.width.toFixed(0)}×${box.height.toFixed(0)}`);
    if ((box.left < -0.5 || box.right > width + 0.5) && !node.closest('.tabs')) outside.push(label(node));
  });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const boxes = [];
  while (walker.nextNode()) {
    const text = walker.currentNode; if (!text.data.trim() || !shown(text.parentElement)) continue;
    const range = document.createRange(); range.selectNodeContents(text);
    const box = range.getBoundingClientRect(); if (!box.width) continue;
    const words = text.data.trim().slice(0, 18);
    if (!text.parentElement.closest('.tabs, .tip') && (box.left < -0.5 || box.right > width + 0.5)) clipped.push(`伸出 ${words}`);
    // 被哪一层裁掉
    for (let up = text.parentElement; up && up !== root; up = up.parentElement) {
      const style = getComputedStyle(up); if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      if (up.matches('.sheetbody, .tabs, .tabs *')) break;
      const edge = up.getBoundingClientRect();
      if (box.right > edge.right + 1 || box.left < edge.left - 1 || box.bottom > edge.bottom + 3 || box.top < edge.top - 3) { clipped.push(`裁掉 ${words}`); break; }
    }
    if (!text.parentElement.closest('.tip, .ticks, .footnav, .apphead, .toast, .sheethead, .sheetfoot, option') && !text.parentElement.closest('.costs .primary')) [...range.getClientRects()].forEach((rect) => { if (rect.width > 1) boxes.push([rect, words, text.parentElement]); });
  }
  // 两段文字压在一起
  for (let left = 0; left < boxes.length; left += 1) for (let right = left + 1; right < boxes.length; right += 1) {
    const [a, one, from] = boxes[left]; const [b, two, to] = boxes[right]; if (from === to) continue;
    const across = Math.min(a.right, b.right) - Math.max(a.left, b.left); const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (across > 2 && down > Math.min(a.height, b.height) * 0.4) overlap.push(`${one} × ${two}`);
  }
  const wide = document.documentElement.scrollWidth - width;
  const body = document.querySelector('.layer[open] .sheetbody'); const inner = body ? body.scrollWidth - body.clientWidth : 0;
  const primary = document.querySelector('.layer[open] .sheetfoot .primary')?.getBoundingClientRect();
  return { small, clipped: [...new Set([...outside.map((item) => `伸出 ${item}`), ...clipped])], overlap: [...new Set(overlap)], wide: Math.max(wide, inner), lost: Boolean(primary && primary.bottom > innerHeight + 1) };
}
function measureContrast() {
  const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1; const paint = canvas.getContext('2d', { willReadFrequently: true });
  const cache = new Map();
  const rgba = (color) => { if (!cache.has(color)) { paint.clearRect(0, 0, 1, 1); paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data; cache.set(color, [r, g, b, a / 255]); } return cache.get(color); };
  const over = ([r, g, b, a], [x, y, z]) => [r * a + x * (1 - a), g * a + y * (1 - a), b * a + z * (1 - a), 1];
  const light = ([r, g, b]) => [r, g, b].map((part) => { const value = part / 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const ground = (node) => { const layers = []; for (let up = node; up; up = up.parentElement) { const color = rgba(getComputedStyle(up).backgroundColor); if (color[3] > 0) { layers.push(color); if (color[3] >= 0.999) break; } } return layers.reverse().reduce((base, color) => over(color, base), [255, 255, 255, 1]); };
  const root = document.querySelector('.layer[open]') || document.querySelector('#v3App'); const low = new Map(); let lowest = 99; let texts = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode.parentElement; const words = walker.currentNode.data.trim(); const style = getComputedStyle(node);
    if (!words || node.closest(':disabled, .tip, option') || style.visibility === 'hidden' || !node.getClientRects().length) continue;
    let opacity = 1; for (let up = node; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
    if (opacity === 0) continue;
    const back = ground(node); const [r, g, b, a] = rgba(style.color); const front = over([r, g, b, a * opacity], back);
    const [high, dim] = [light(front), light(back)].sort((left, right) => right - left); const ratio = (high + 0.05) / (dim + 0.05); texts += 1; lowest = Math.min(lowest, ratio);
    const size = parseFloat(style.fontSize); const need = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio < need - 0.005) low.set(`${node.className || node.tagName}`, `${words.slice(0, 14)} ${ratio.toFixed(2)}`);
  }
  return { low: [...low.values()], lowest, texts };
}
function measureSemantics() {
  const root = document.querySelector('.layer[open]') || document.querySelector('#v3App'); const bad = [];
  const ids = [...document.querySelectorAll('[id]')].map((node) => node.id); ids.filter((id, index) => ids.indexOf(id) !== index).forEach((id) => bad.push(`重复的 id ${id}`));
  if (document.querySelectorAll('#v3App > main').length !== 1 || !document.documentElement.lang) bad.push('没有主区域或语言');
  let level = 1; root.querySelectorAll('h1, h2, h3, h4').forEach((node) => { const now = Number(node.tagName[1]); if (now > level + 1) bad.push(`标题跳级 ${node.innerText}`); if (!node.innerText.trim()) bad.push('空标题'); level = now; });
  if (root.querySelectorAll('h1').length !== 1) bad.push(`一级标题 ${root.querySelectorAll('h1').length} 个`);
  root.querySelectorAll('[role=group], [role=radiogroup], fieldset').forEach((node) => { if (!node.getAttribute('aria-label') && !node.getAttribute('aria-labelledby') && !node.querySelector('legend')) bad.push(`没有名称的一组 ${node.innerText.replace(/\s+/g, ' ').slice(0, 16)}`); });
  root.querySelectorAll('img:not([alt]), svg:not([aria-hidden=true]):not([aria-label])').forEach((node) => bad.push(`没有替代文字的图 ${node.outerHTML.slice(0, 40)}`));
  root.querySelectorAll('table').forEach((node) => { if (![...node.querySelectorAll('th')].every((cell) => cell.scope)) bad.push('表头没有标明行列'); });
  // 不是按钮的元素不该挂动作
  root.querySelectorAll('[data-a]').forEach((node) => { if (!node.matches('button, a, input, summary, select')) bad.push(`点得动但不是按钮 ${node.dataset.a}`); });
  return [...new Set(bad)];
}
function measureMotion() {
  const moving = [];
  const seconds = (text) => Math.max(...text.split(',').map((item) => parseFloat(item) || 0));
  document.querySelectorAll('#v3App *').forEach((node) => ['', '::before', '::after'].forEach((part) => { const style = getComputedStyle(node, part || null); if (style.animationName !== 'none' || seconds(style.transitionDuration) > 0) moving.push(`${node.className?.baseVal ?? node.className}${part}`); }));
  return [...new Set(moving)];
}
/* 隐藏金额后，标记里（含读屏文字、数据属性）不该有金额、比率和涨跌颜色 */
function measureMask() {
  const root = document.querySelector('.layer[open]') || document.querySelector('main'); const copy = root.cloneNode(true);
  copy.querySelectorAll('style, path').forEach((node) => node.remove());
  const left = [...(copy.outerHTML.replace(/style="[^"]*"/g, '').match(/.{0,14}(?:[¥%]|\d[\d,]*(?:\.\d+)? 股).{0,8}/g) || [])];
  return { left, colored: root.querySelectorAll('.up, .down, .rise, .fall').length, shapes: root.querySelectorAll('[data-points], .strip i, .meter i, .pile i, .yearBar i, .gainCol i, .rail i').length };
}
const NAMED = new Set(['button', 'link', 'textbox', 'combobox', 'slider', 'radio', 'checkbox', 'switch', 'searchbox', 'spinbutton', 'dialog', 'img', 'image', 'navigation', 'menuitem', 'DisclosureTriangle', 'Date', 'group', 'radiogroup']);
async function nameless(page) {
  const cdp = await page.createCDPSession(); const { nodes } = await cdp.send('Accessibility.getFullAXTree'); await cdp.detach();
  const seen = nodes.filter((node) => !node.ignored); const bad = [];
  seen.forEach((node) => { const role = node.role?.value; if (NAMED.has(role) && !['group', 'img', 'image'].includes(role) && !node.name?.value?.trim()) bad.push(`${role} 没有名称`); });
  return bad;
}
const scaleText = (page, times) => page.evaluate((value) => { document.documentElement.style.fontSize = value === 1 ? '' : `${16 * value}px`; }, times);

const tally = { 画面: 0, 文字: 0, 最低对比度: 99 };
async function survey(browser) {
  const plain = { isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
  const visit = async (page, name) => {
    tally.画面 += 1; if (args.list) console.log(name);
    const semantics = [...await page.evaluate(measureSemantics), ...await nameless(page)];
    check(name, '读屏', !semantics.length, some([...new Set(semantics)]));
    const moving = await page.evaluate(measureMotion); check(name, '减少动效时没有动画和位移', !moving.length, some(moving));
    for (const scheme of ['light', 'dark']) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
      const { low, lowest, texts } = await page.evaluate(measureContrast); tally.文字 += texts; tally.最低对比度 = Math.min(tally.最低对比度, Number(lowest.toFixed(2)));
      check(name, `${scheme === 'light' ? '浅色' : '深色'}文字对比度`, !low.length, some(low));
    }
    const lettering = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.layer[open] .sheetbody') || document.querySelector('main')).fontSize));
    const usual = await lettering();
    for (const [times, width, height] of [...WIDTHS.map((item) => [1, ...item]), ...LARGE]) {
      await scaleText(page, times); await page.setViewport({ width, height, ...plain }); await relaid(page);
      const { small, clipped, overlap, wide, lost } = await page.evaluate(measureBox, HIT); const where = `${width} 宽${times === 1 ? '' : ` 字 ${times} 倍`}`;
      if (times !== 1) check(name, `${where} 字真的变大`, Math.abs(await lettering() / usual - times) < 0.02);
      check(name, `${where} 点按范围`, !small.length, some(small));
      check(name, `${where} 没有伸出、裁掉或压住`, !clipped.length && !overlap.length && wide <= 0 && !lost, some([...clipped, ...overlap.map((item) => `压住 ${item}`), ...(wide > 0 ? [`宽出 ${wide}`] : []), ...(lost ? ['主按钮在屏幕外'] : [])]));
    }
    await scaleText(page, 1); await page.setViewport({ width: 390, height: 844, ...plain });
    // 表单要看得见才能填，隐藏后整张收起，另有检查
    await page.evaluate(() => document.querySelector('.apphead [data-a="mask"]')?.click()); await settle(page);
    if (await page.$('.apphead [data-a="mask"][aria-label="显示金额"]')) { const { left, colored, shapes } = await page.evaluate(measureMask); check(name, '隐藏金额不留痕迹', !left.length && !colored && !shapes, some([...left, ...(colored ? [`颜色 ${colored}`] : []), ...(shapes ? [`图形 ${shapes}`] : [])])); }
  };
  await roam(browser, 'sample=normal', 2, visit);
  for (const sample of ['empty', 'gaps', 'closed', 'ipo-span', 'late-dividend', 'missing-cost']) await roam(browser, `sample=${sample}`, 0, visit);
  check('普查', '走到的画面够多', tally.画面 > (part ? 20 : 150), tally.画面);
}

/* 先证明每一种毛病都量得出来 */
async function selfCheck(browser) {
  const page = await openPage(browser); const scope = '自检';
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', `<div id="bad"><button style="width:30px;height:30px"></button><p style="color:#aaa;background:#fff">看不清</p><div style="width:900px">太宽</div>
    <div style="position:relative;height:20px"><span style="position:absolute;left:0;top:0">压在一起甲</span><b style="position:absolute;left:4px;top:0">压在一起乙</b></div><div style="overflow:hidden;width:20px;white-space:nowrap"><span>被裁掉的一段字</span></div>
    <div role="group"><button>甲</button></div><h4>跳级</h4><i style="transition:color 1s"></i><span class="up">¥1,234</span></div>`));
  const box = await page.evaluate(measureBox, HIT); const semantics = [...await page.evaluate(measureSemantics), ...await nameless(page)];
  check(scope, '小按钮', box.small.some((item) => item.includes('30×30')), some(box.small)); check(scope, '太宽', box.wide > 0); check(scope, '压住', box.overlap.some((item) => item.includes('压在一起甲'))); check(scope, '裁掉', box.clipped.some((item) => item.includes('被裁掉')));
  check(scope, '看不清', (await page.evaluate(measureContrast)).low.some((item) => item.includes('看不清'))); check(scope, '动画', (await page.evaluate(measureMotion)).length === 1);
  for (const word of ['没有名称的一组', '标题跳级', 'button 没有名称']) check(scope, word, semantics.some((item) => item.includes(word)), some(semantics));
  await page.evaluate(() => document.querySelector('.apphead [data-a="mask"]').click()); await settle(page); await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', '<button aria-label="收益 ¥1,234" class="up">x</button>'));
  const mask = await page.evaluate(measureMask); check(scope, '隐藏后漏出的数字和颜色', mask.left.length === 1 && mask.colored === 1, some(mask.left)); await close(page);
}

/* 只用键盘：每个可点的都走得到，焦点看得见、不被上下栏挡住，弹层里走不出去，关掉回到原处 */
const FOCUSABLE = 'button:not(:disabled), a[href], input, select, summary, [tabindex="0"]';
async function walk(page) {
  const total = await page.evaluate((pick) => { const root = document.querySelector('.layer[open]') || document.querySelector('#v3App'); document.activeElement?.blur(); const all = [...root.querySelectorAll(pick)].filter((node) => node.checkVisibility({ visibilityProperty: true })); all.forEach((node, index) => { node.dataset.step = index; }); return all.length; }, FOCUSABLE);
  const seen = new Set(); const bad = [];
  for (let press = 0; press < total * 3 + 12 && seen.size < total; press += 1) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const node = document.activeElement; if (!node?.dataset?.step) return node?.closest?.('#v3App') && document.querySelector('.layer[open]') && !node.closest('.layer') ? { escaped: true } : null;
      const holder = node.closest('.filePick') || node; const style = getComputedStyle(holder); const box = holder.getBoundingClientRect();
      const x = Math.min(innerWidth - 2, Math.max(1, box.left + box.width / 2)); const y = box.top + Math.min(box.height / 2, 24); const top = document.elementFromPoint(x, y);
      return { step: node.dataset.step, name: (node.getAttribute('aria-label') || node.innerText || node.name || '').replace(/\s+/g, ' ').slice(0, 16), ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2, seen: Boolean(top && (holder.contains(top) || top.contains(holder))) };
    });
    if (at?.escaped) bad.push('焦点跑到弹层外面'); if (!at?.step || seen.has(at.step)) continue;
    seen.add(at.step); if (!at.ring) bad.push(`看不出焦点 ${at.name}`); if (!at.seen) bad.push(`被挡住 ${at.name}`);
  }
  return { total, reached: seen.size, bad: [...new Set(bad)] };
}
async function keys(browser) {
  const LIST = [...ORDER.map((route) => [route, []]), ['home', ['sheet:change']], ['holdings', ['sheet:holdingInfo']], ['dividends', ['toggle:cal']], ['dividends', ['sheet:dividendFilter']], ['holdings', ['company:600900.SH']], ['settings', ['sheet:theme']], ['records', ['sheet:recordFilter']], ['add', ['form:open:trade:buy']], ['add', ['form:open:cash:calibrate']], ['fundamentals', ['sheet:picker']], ['home', ['sheet:payout:600900.SH|2026-07-30|0.128|CNY']]];
  await Promise.all(Array.from({ length: 6 }, async () => { while (LIST.length) {
    const [route, path] = LIST.shift(); const name = `${route} ${path.join(' → ')}`;
    const page = await openPage(browser, { width: 390, height: 700, touch: false, hash: route }); for (const action of path) await tap(page, action);
    const { total, reached, bad } = await walk(page); check('键盘', `${name} 全都走得到`, total > 0 && reached === total, `${reached} / ${total}`); check('键盘', `${name} 焦点看得见`, !bad.length, some(bad)); await close(page);
  } }));
  // 不碰鼠标记一笔入金，再撤销
  const page = await openPage(browser, { touch: false, hash: 'add' }); const press = async (action, key = 'Enter') => { await page.focus(`[data-a="${action}"]`); await page.keyboard.press(key); await settle(page); };
  await press('form:open:cash:deposit', 'Space'); await page.focus('[name=amountCny]'); await page.keyboard.type('1000'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.toast')?.innerText.includes('已记下'), { polling: 50 }); await wait(120);
  check('键盘', '回车就存好，读屏念出结果和能撤销', /已记下.*可以撤销/.test(await page.$eval('#v3App > .said', (node) => node.textContent)));
  await page.focus('.toast button'); await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelector('.toast')?.innerText.includes('已撤销'), { polling: 50 }); check('键盘', '撤销也只用键盘', true);
  await press('go:holdings'); check('键盘', '翻页后从新标题念起', await page.evaluate(() => document.activeElement.tagName === 'H1' && document.activeElement.innerText.includes('我的持仓')));
  await press('sheet:holdingInfo'); check('键盘', '弹层打开后焦点在标题', await page.evaluate(() => document.activeElement.id === 'sheetTitle')); await page.keyboard.press('Escape'); await wait(250);
  check('键盘', '关掉弹层回到打开它的按钮', await page.evaluate(() => document.activeElement.dataset.a === 'sheet:holdingInfo'), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 80))); check('键盘', '没有脚本错误', !page.problems.length, page.problems[0]); await close(page);
}

/* 外观：默认跟随系统，选过按选的，刷新后还在 */
async function looks(browser) {
  const page = await openPage(browser, { hash: 'settings', scheme: 'dark' }); const scope = '外观';
  const now = () => page.evaluate(() => ({ back: getComputedStyle(document.querySelector('#v3App')).backgroundColor, bars: [...document.querySelectorAll('meta[name=theme-color]')].map((node) => node.content).join() }));
  const [light, dark] = ['rgb(255, 255, 255)', 'rgb(17, 21, 30)'];
  check(scope, '默认跟随系统', (await now()).back === dark, JSON.stringify(await now()));
  await tap(page, 'sheet:theme'); await tap(page, 'theme:light'); await settle(page); let seen = await now(); check(scope, '系统深色时选浅色', seen.back === light && seen.bars === '#ffffff,#ffffff' && !(await page.$('.layer[open]')), JSON.stringify(seen));
  const keep = async () => { await wait(150); await page.goto(`${origin}/v3.html?sample=normal#settings`); await page.reload(); await page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready', { polling: 50 }); };
  await keep(); check(scope, '刷新后还是浅色', (await now()).back === light);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await tap(page, 'sheet:theme'); await tap(page, 'theme:dark'); seen = await now(); check(scope, '系统浅色时选深色', seen.back === dark && seen.bars === '#11151e,#11151e', JSON.stringify(seen));
  const { low } = await page.evaluate(measureContrast); check(scope, '选出来的深色同样看得清', !low.length, some(low));
  await tap(page, 'sheet:theme'); await tap(page, 'theme:auto'); seen = await now(); check(scope, '改回跟随系统', seen.back === light && seen.bars === '#ffffff,#11151e', JSON.stringify(seen)); check(scope, '没有脚本错误', !page.problems.length, page.problems[0]); await close(page);
  const lively = await openPage(browser, { hash: 'income', motion: 'no-preference' }); check(scope, '没有要求减少动效时，动效还在', (await lively.evaluate(measureMotion)).length > 0); await close(lively);
}

/* T1 至 T4：在屏幕上真的点，点之前确认那个位置点到的就是它。记下点了几次。
   深色那一遍填完不等试算，立刻点保存，这一下不能点空。T3 用清仓后才到账的样本 */
async function tasks(browser) {
  const runs = []; for (const [width, height] of WIDTHS.slice(0, 4)) for (const mode of ['浅色', '深色', '放大文字']) runs.push([width, height, mode]);
  await Promise.all(Array.from({ length: 6 }, async () => { while (runs.length) {
    const [width, height, mode] = runs.shift(); const scope = `任务 ${width} ${mode}`; const page = await openPage(browser, { width, height, scheme: mode === '深色' ? 'dark' : 'light' });
    if (mode === '放大文字') { await scaleText(page, 1.5); await settle(page); }
    let taps = 0;
    const touch = async (action) => {
      const spot = await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${CSS.escape(name)}"], ${name.startsWith('.') ? name : 'x-none'}`)].filter((item) => item.checkVisibility()).at(-1); if (!node) return null; node.scrollIntoView({ block: 'center', inline: 'center' }); const box = node.getBoundingClientRect(); const [x, y] = [box.left + box.width / 2, box.top + box.height / 2]; return { x, y, own: node.contains(document.elementFromPoint(x, y)) }; }, action);
      if (!spot?.own) throw new Error(`点不到 ${action}`); await page.touchscreen.tap(spot.x, spot.y); taps += 1; await settle(page);
    };
    const text = () => page.evaluate(() => (document.querySelector('.layer[open]') || document.querySelector('#v3App')).innerText.replace(/\s+/g, ' '));
    const says = async (what, parts) => { const all = await text(); const lack = parts.filter((part) => !all.includes(part) && !all.replace(/\s/g, '').includes(part)); check(scope, what, !lack.length, lack.join('；')); };
    const enter = async (name, value) => { await page.focus(`form [name=${name}]`); await page.$eval(`form [name=${name}]`, (node) => node.select()); await page.keyboard.type(value); };
    const told = (word) => page.waitForFunction((part) => document.querySelector('.toast')?.innerText.includes(part), { polling: 50 }, word);
    const done = (name, most) => { check(scope, `${name} 点按不超过 ${most} 次`, taps <= most, taps); (tally.点按 ||= {})[name] = Math.max(tally.点按[name] || 0, taps); taps = 0; };
    try {
      await touch('range:1'); await says('T1 首屏说清本月变化', ['+¥12,640', '+¥10,000', '+¥2,640']); await touch('sheet:change'); await says('T1 点开看得到来源', ['净资产变化', '净入金', '账面收益']); await touch('close'); done('T1', 3);
      await touch('sheet:payout:600900.SH|2026-07-30|0.128|CNY'); await enter('amount', '312'); if (mode !== '深色') { await wait(350); await says('T2 试算', ['+¥312.00', '¥12,392.00']); } await touch('.layer .primary'); await told('已到账'); await says('T2 存好后', ['¥7,752', '¥12,392']);
      await touch('.toast button'); await told('已撤销'); await says('T2 撤销后复原', ['¥7,440', '¥12,400']); done('T2', 3);
      await page.goto(`${origin}/v3.html?sample=late-dividend`); await page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready', { polling: 50 }); if (mode === '放大文字') await scaleText(page, 1.5); await settle(page);
      await touch('go:holdings'); await says('T3 持仓页就看得到', ['宁沪高速', '清仓后到账 ¥280']); await touch('company:600377.SH'); await says('T3 查到那笔到账', ['宁沪高速', '280']); done('T3', 2);
      await page.goto(`${origin}/v3.html?sample=normal`); await page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready', { polling: 50 }); if (mode === '放大文字') await scaleText(page, 1.5); await settle(page);
      await touch('go:add'); await touch('form:open:trade:buy'); await touch('sheet:security:buy'); await touch('form:pick:600900.SH'); await enter('shares', '100'); await enter('price', '20'); await enter('feeCny', '5'); if (mode !== '深色') { await wait(350); await says('T4 试算', ['−¥2,005.00', '¥28,415.60', '2,000 → 2,100']); } await touch('.page-trade form .primary'); await told('已记下'); await touch('go:income'); await touch('go:records'); await says('T4 流水里的现金', ['28,415.60']); done('T4', 7);
      check(scope, '没有脚本错误', !page.problems.length, page.problems[0]);
    } catch (error) { check(scope, '走完', false, error.message.split('\n')[0]); }
    await close(page);
  } }));
}

/* 编号是定稿的组号，18 组每组至少一张，浅深各一 */
const SHOTS = [['01-总览', 'home'], ['01-持仓', 'holdings'], ['02-资产构成', 'allocation'], ['02-资产轨迹', 'track'], ['03-仓位', 'holdings', ['ui:tab:2']], ['03-公司资料库', 'fundamentals'], ['04-公司档案', 'holdings', ['company:600900.SH']], ['05-企业经营', 'holdings', ['company:600036.SH', 'ui:tab:3']], ['06-股息台账', 'payouts'], ['07-核对股息', 'home', ['sheet:payout:600900.SH|2026-07-30|0.128|CNY']], ['08-证券交易', 'add', ['form:open:trade:buy']], ['09-打新', 'ipo'], ['10-资金管理', 'cash'], ['11-收益复盘', 'income', ['ui:tab:1']], ['11-历年收益', 'income'], ['11-资金流水', 'records'], ['12-年度回顾', 'annual'], ['13-分享预览', 'annual', ['share:2026']], ['14-持仓设置', 'holdings', ['company:600900.SH', 'edit:holding:600900.SH']], ['15-开始记账', 'start'], ['16-数据详情', 'data'], ['17-账本设置', 'settings'], ['17-外观', 'settings', ['sheet:theme']], ['18-导入与备份', 'backup'], ['放大文字-总览', 'home', [], 1.5], ['放大文字-持仓', 'holdings', [], 1.5], ['放大文字-公司档案', 'holdings', ['company:600900.SH'], 1.5]];
async function shots(browser) {
  await mkdir(`${OUT}/I1截图`, { recursive: true }); const list = SHOTS.flatMap((item) => ['light', 'dark'].map((scheme) => [scheme, ...item]));
  await Promise.all(Array.from({ length: 6 }, async () => { while (list.length) { const [scheme, name, hash, path = [], times = 1] = list.shift(); const page = await openPage(browser, { scheme, hash }); for (const action of path) await tap(page, action); if (times !== 1) { await scaleText(page, times); await settle(page); } await page.screenshot({ path: `${OUT}/I1截图/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); await close(page); } }));
}

const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-candidate-'));
let server; let browser;
const groups = { 自检: selfCheck, 键盘: keys, 外观: looks, 任务: tasks, 普查: survey };
const evidence = {};
const only = String(args.only || '').split(/[,，]/).filter(Boolean);
const unknown = only.filter((name) => !groups[name]);
if (unknown.length) { console.error(`没有这一组：${unknown.join('、')}。可选：${Object.keys(groups).join('、')}`); process.exit(2); }
try {
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } });
  server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5395, strictPort: false } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await openBrowser();
  for (const [name, run] of Object.entries(groups)) {
    if (only.length && !only.includes(name)) continue;
    const from = count; const failed = problems.length; const started = Date.now();
    await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0]));
    evidence[name] = { 检查: count - from, 问题: problems.length - failed };
    console.log(`${name}：${count - from} 项，问题 ${problems.length - failed}，${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  }
  if (args.shots) { await shots(browser); console.log(`截图已写入 ${OUT}/I1截图`); }
  if (args.write && !only.length && !part) { await mkdir(OUT, { recursive: true }); await writeFile(`${OUT}/I1-体验证据.json`, `${JSON.stringify({ 说明: '无头 Chrome 与合成样本。放大文字改的是根字号，读屏看的是无障碍树，都不是真机结果。', 屏宽: WIDTHS, 放大文字: LARGE, 合计: tally, 分组: evidence, 问题: problems }, null, 2)}\n`); }
} finally {
  await browser?.close(); await server?.close();
  await rm(temp, { recursive: true, force: true });
}
console.log(JSON.stringify(tally));
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.slice(0, args.all ? 1e5 : 60).join('\n')}` : `\n全部通过，共 ${count} 项`);
process.exit(problems.length ? 1 : 0);
