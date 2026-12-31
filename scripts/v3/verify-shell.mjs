#!/usr/bin/env node
/* C1 至 D2：V3 外壳与已完成各页的浏览器检查。旧页面键、返回与弹层、点按范围、内外屏、键盘、折叠、遮罩、安全区，
   以及走势、区间变化、每日快照、行情说明、财报日程、持仓、股息与台账。
   只打开脱敏样本。键盘在无头浏览器里不会真的弹出，用两种方式模拟：
   iPhone 是可视区域变矮而页面高度不变，另一种是整个页面变矮。真机结果另行记录。
   选项：--shots 更新截图；--write 更新证据；--only=导航,遮罩 只跑这几组 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { PAGE_KEYS as LEGACY_KEYS } from '../../src/constants.js';
import { openBrowser, parseArgs } from './browser.mjs';

const OUT = 'docs/V3交付/H批';
const args = parseArgs();
/* 名称、宽、高、键盘弹出后剩下的高度。内外屏按 iPhone Duo 的 Safari 可用区估算 */
const SCREENS = [
  ['外屏', 382, 580, 270], ['内屏竖放', 626, 890, 530], ['内屏横放', 890, 626, 290],
  ['常规手机', 390, 844, 500], ['小手机', 320, 568, 300], ['横屏手机', 844, 390, 200]
];
const PAGE_KEYS = [...LEGACY_KEYS];
const OVERVIEW = ['allocation', 'track', 'reports', 'payouts', 'data'];
const PAGES = [...PAGE_KEYS, ...OVERVIEW, 'add', 'gallery'];
const TITLES = { home: '波普账本', holdings: '我的持仓', dividends: '股息', income: '收益复盘', records: '资金流水', fundamentals: '公司资料库', annual: '2026 年回顾', allocation: '资产构成', track: '资产轨迹', reports: '财报日程', payouts: '股息台账', data: '数据详情' };
const HIT = 44;
const problems = [];
let count = 0;
const check = (scope, name, passed, detail = '') => { count += 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${detail}）` : ''}`); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let origin = '';
async function openPage(browser, { width = 390, height = 844, query = 'sample=normal', hash = '', scheme = 'light', before } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.problems = [];
  page.on('pageerror', (error) => page.problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') page.problems.push(message.text()); });
  await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  if (before) await page.evaluateOnNewDocument(before);
  await page.goto(`${origin}/v3.html?${query}${hash ? `#${hash}` : ''}`);
  await ready(page);
  return page;
}
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready');
/* 历史返回是异步的，等界面落定再看 */
const settle = (page) => page.evaluate(() => new Promise((resolve) => { setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 60); }));
const at = (page) => page.evaluate(() => ({
  route: document.querySelector('main')?.dataset.route, title: document.querySelector('.apphead h1')?.innerText.trim(), sheet: document.querySelector('.layer[open] h1')?.innerText || (document.querySelector('#v3Preview').shadowRoot.querySelector('dialog[open]') ? '状态' : ''),
  hash: location.hash, search: location.search, length: history.length, scroll: Math.round(scrollY), current: document.querySelector('.footnav [aria-current]')?.getAttribute('aria-label') || ''
}));
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); return at(page); };
const back = async (page) => { await page.evaluate(() => history.back()); await settle(page); return at(page); };
const forward = async (page) => { await page.evaluate(() => history.forward()); await settle(page); return at(page); };
const scrollTo = async (page, y) => { await page.evaluate((top) => window.scrollTo(0, top), y); await settle(page); return page.evaluate(() => Math.round(scrollY)); };

async function navigation(browser) {
  const scope = '导航';
  const same = (name, state, expected) => Object.entries(expected).forEach(([key, value]) => check(scope, `${name} ${key}`, state[key] === value, `${state[key]}，应为 ${value}`));
  await Promise.all([
    // 旧链接逐个打开，标题、所属页签和页内返回都对
    ...[...PAGE_KEYS, ...OVERVIEW].map(async (key) => {
      const page = await openPage(browser, { hash: key });
      same(`直接打开 ${key}`, await at(page), { route: key, title: TITLES[key], sheet: '' });
      const parent = { records: 'income', annual: 'income', fundamentals: 'holdings', allocation: 'home', track: 'home', reports: 'home', payouts: 'dividends', data: 'home' }[key];
      if (parent) same(`直接打开 ${key} 后点返回`, await tap(page, 'back'), { route: parent });
      await page.browserContext().close();
    }),
    (async () => {
      const page = await openPage(browser, { hash: 'assets' });
      same('更早的 assets 链接', await at(page), { route: 'home' });
      await page.evaluate(() => { location.hash = 'nowhere'; }); await settle(page);
      same('不认识的页面名', await at(page), { route: 'home' });
      await page.evaluate(() => { location.hash = 'company'; }); await settle(page);
      same('没有指明公司的公司页', await at(page), { route: 'holdings' });
      await page.evaluate(() => { location.hash = 'share'; }); await settle(page);
      same('没有指明年份的分享页', await at(page), { route: 'annual' });
      await page.evaluate(() => { location.hash = 'yearly'; }); await settle(page);
      same('没有指明年份的回填页', await at(page), { route: 'income' });
      await page.evaluate(() => { location.hash = 'constructor'; }); await settle(page);
      same('与内置属性同名的页面名', await at(page), { route: 'home' });
      await page.browserContext().close();
    })(),
    // 连续走一圈再逐层退回，前进也能走回去
    (async () => {
      const page = await openPage(browser);
      const first = (await at(page)).length;
      const trail = ['holdings', 'fundamentals', 'dividends', 'income', 'records', 'annual'];
      for (const key of trail) {
        await page.evaluate((name) => { location.hash = name; }, key); await settle(page);
        same(`改地址到 ${key}`, await at(page), { route: key });
      }
      for (const key of [...trail.slice(0, -1)].reverse()) same(`系统返回到 ${key}`, await back(page), { route: key });
      same('退到起点', await back(page), { route: 'home', hash: '' });
      for (const key of trail) same(`前进到 ${key}`, await forward(page), { route: key });
      check(scope, '历史层数等于走过的页数', (await at(page)).length === first + trail.length);
      await page.browserContext().close();
    })(),
    // 弹层占一层历史：系统返回先关弹层，页面和滚动位置不动
    (async () => {
      const page = await openPage(browser, { height: 580 });
      await tap(page, 'go:holdings');
      const top = await scrollTo(page, 240);
      same('打开弹层', await tap(page, 'sheet:holdingInfo'), { route: 'holdings', sheet: '持仓口径', scroll: top });
      same('系统返回只关弹层', await back(page), { route: 'holdings', sheet: '', scroll: top });
      same('前进重新打开弹层', await forward(page), { route: 'holdings', sheet: '持仓口径' });
      same('关闭按钮', await tap(page, 'close'), { route: 'holdings', sheet: '', scroll: top });
      await tap(page, 'sheet:holdingInfo'); await page.keyboard.press('Escape'); await settle(page);
      same('按 Esc', await at(page), { route: 'holdings', sheet: '' });
      await tap(page, 'sheet:holdingInfo'); await page.mouse.click(195, 30); await settle(page);
      same('点空白处', await at(page), { route: 'holdings', sheet: '' });
      await tap(page, 'sheet:holdingInfo');
      const grab = await page.$eval('.grab', (node) => { const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + 12 }; });
      const drag = async (distance) => { await page.mouse.move(grab.x, grab.y); await page.mouse.down(); for (let step = 1; step <= 6; step += 1) { await page.mouse.move(grab.x, grab.y + distance * step / 6); await wait(30); } await page.mouse.up(); await wait(40); await settle(page); };
      await drag(30); same('下拉一小段回弹', await at(page), { sheet: '持仓口径' });
      await drag(160); same('下拉到底关闭', await at(page), { route: 'holdings', sheet: '' });
      await tap(page, 'sheet:holdingInfo');
      await page.evaluate(() => { const close = document.querySelector('[data-a="close"]'); close.click(); close.click(); close.click(); }); await wait(100); await settle(page);
      same('连点三次关闭只退一层', await at(page), { route: 'holdings', sheet: '' });
      same('再返回才离开持仓', await back(page), { route: 'home', sheet: '' });
      await page.browserContext().close();
    })(),
    // 只读状态面板同样先关面板
    (async () => {
      const page = await openPage(browser);
      await tap(page, 'go:holdings');
      same('打开状态面板', await tap(page, 'status'), { route: 'holdings', sheet: '状态' });
      same('系统返回只关面板', await back(page), { route: 'holdings', sheet: '' });
      await tap(page, 'status');
      await page.evaluate(() => [...document.querySelector('#v3Preview').shadowRoot.querySelectorAll('button')].find((node) => node.textContent === '继续查看').click()); await settle(page);
      same('继续查看', await at(page), { route: 'holdings', sheet: '' });
      same('关面板后返回', await back(page), { route: 'home', sheet: '' });
      await tap(page, 'status');
      await page.evaluate(() => [...document.querySelector('#v3Preview').shadowRoot.querySelectorAll('button')].find((node) => node.textContent.includes('组件样张')).click()); await settle(page);
      same('从面板进样张', await at(page), { route: 'gallery', sheet: '' });
      same('样张返回', await tap(page, 'back'), { route: 'home', sheet: '' });
      await page.browserContext().close();
    })(),
    // 从弹层进公司页，返回直接回到弹层下面的页；公司代码不进地址；刷新后仍能返回
    (async () => {
      const page = await openPage(browser);
      await tap(page, 'go:holdings'); await tap(page, 'go:fundamentals'); await tap(page, 'sheet:picker');
      await page.type('.search', '长江'); await settle(page);
      check(scope, '搜索只留下匹配的公司', await page.$$eval('.results .row', (nodes) => nodes.length === 1 && nodes[0].innerText.includes('长江电力')));
      const company = await tap(page, 'company:600900.SH');
      same('从弹层进公司', company, { route: 'company', title: '长江电力', sheet: '', hash: '#company' });
      check(scope, '地址里没有公司代码', !`${company.search}${company.hash}`.includes('600900'));
      await page.reload(); await ready(page); await settle(page);
      same('刷新后仍是这家公司', await at(page), { route: 'company', title: '长江电力' });
      same('刷新后返回', await tap(page, 'back'), { route: 'fundamentals', sheet: '' });
      same('再返回', await tap(page, 'back'), { route: 'holdings' });
      await page.browserContext().close();
    })(),
    // 每个一级页记住自己的位置、标签和筛选
    (async () => {
      const page = await openPage(browser, { height: 580 });
      await tap(page, 'go:holdings'); await tap(page, 'ui:tab:2');
      const holdings = await scrollTo(page, 260);
      check(scope, '持仓页滚得动', holdings > 100, holdings);
      await tap(page, 'go:dividends'); await tap(page, 'sheet:dividendFilter'); same('选好仓位，弹层收起', await tap(page, 'pick:bucket:1'), { route: 'dividends', sheet: '' }); const dividends = await scrollTo(page, 180);
      await tap(page, 'company:600941.SH'); same('公司页从顶部开始', await at(page), { route: 'company', scroll: 0 });
      same('返回股息，位置不变', await tap(page, 'back'), { route: 'dividends', scroll: dividends });
      check(scope, '股息筛选保持', (await page.$eval('main', (node) => node.innerText)).includes('核心仓 · 全年预计股息'));
      same('回到持仓，位置不变', await tap(page, 'go:holdings'), { route: 'holdings', scroll: holdings });
      check(scope, '持仓标签保持', await page.$eval('[data-a="ui:tab:2"]', (node) => node.getAttribute('aria-pressed') === 'true'));
      same('再点当前页签回到顶部', await tap(page, 'go:holdings'), { route: 'holdings', scroll: 0 });
      await scrollTo(page, 200); const before = await at(page); await tap(page, 'mask');
      same('切换遮罩不动位置', await at(page), { scroll: before.scroll, length: before.length });
      check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；'));
      await page.browserContext().close();
    })()
  ]);
}

/* 看得见的可点元素与文字。状态面板在另一层，一并量 */
const measure = (page) => page.evaluate((hit, width) => {
  const roots = [document, document.querySelector('#v3Preview').shadowRoot];
  const dialog = roots.map((root) => root.querySelector('dialog[open]')).find(Boolean);
  const scopes = dialog ? [dialog] : [document.querySelector('#v3App')];
  const label = (node) => (node.getAttribute('aria-label') || node.innerText || node.name || node.tagName).replace(/\s+/g, ' ').slice(0, 18);
  const small = []; const outside = []; const clipped = [];
  scopes.forEach((scope) => {
    scope.querySelectorAll('button, a[href], input, [role=button]').forEach((node) => {
      const box = node.getBoundingClientRect();
      if (!box.width || getComputedStyle(node).visibility === 'hidden') return;
      // 一屏十二个月，每根柱子分不到 44 宽。至少 24 宽、整根可点，旁边另有够大的翻月按钮
      if (node.matches('.barCol') && box.width >= 23.9 && box.height >= hit && document.querySelectorAll('.pager .iconBtn').length === 2) return;
      if (box.width < hit - 0.01 || box.height < hit - 0.01) small.push(`${label(node)} ${box.width.toFixed(0)}×${box.height.toFixed(0)}`);
      if ((box.left < -0.5 || box.right > width + 0.5) && !node.closest('.tabs')) outside.push(label(node));
    });
    scope.querySelectorAll('b, strong, small, h1, h2, .money, .badge, span').forEach((node) => {
      const box = node.getBoundingClientRect();
      if (box.width && (box.right > width + 0.5 || box.left < -0.5) && !node.closest('.tabs')) clipped.push(node.innerText.slice(0, 18));
      if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflow === 'hidden') clipped.push(`截断 ${node.innerText.slice(0, 18)}`);
    });
  });
  // 内容过宽时手机浏览器会把整页撑大，innerWidth 跟着变，要和设定的宽度比
  return { small, outside, clipped, wide: document.documentElement.scrollWidth - width };
}, HIT, page.viewport().width);

async function sizes(browser) {
  // 先证明量得出问题
  const control = await openPage(browser);
  await control.evaluate(() => { document.querySelector('main').insertAdjacentHTML('beforeend', '<button style="width:41px;height:28px">x</button><div style="width:700px;height:2px"></div>'); });
  const seen = await measure(control);
  check('点按范围', '自检能发现过小的按钮和横向溢出', seen.small.length === 1 && seen.wide > 0, JSON.stringify(seen));
  await control.browserContext().close();

  const samples = ['normal', 'gaps', 'empty', 'non-positive-net', 'sparse', 'revised', 'late-dividend', 'cross-year', 'rebought', 'thin', 'partial', 'mixed-days'];
  await Promise.all(SCREENS.map(async ([name, width, height]) => {
    for (const sample of name === '外屏' || name === '小手机' ? samples : samples.slice(0, 1)) {
      const page = await openPage(browser, { width, height, query: `sample=${sample}` });
      const report = async (what) => {
        const { small, outside, clipped, wide } = await measure(page);
        const scope = `${name} ${width}×${height} ${sample} ${what}`;
        check(scope, `点按范围不小于 ${HIT}`, !small.length, small.join('；'));
        check(scope, '没有内容伸出屏幕', !outside.length && !clipped.length && wide <= 0, [...outside, ...clipped, wide > 0 ? `宽出 ${wide}` : ''].filter(Boolean).join('；'));
      };
      for (const key of PAGES) {
        await page.evaluate((route) => { location.hash = route; }, key); await settle(page);
        check(name, `${sample} ${key} 打开`, (await at(page)).route === key);
        await report(key);
        // 滚到底时最后一项不被底栏挡住
        const covered = await page.evaluate(() => { window.scrollTo(0, 1e6); const last = [...document.querySelectorAll('main :is(button, .row, .hint, .kv)')].at(-1); return last ? Math.round(last.getBoundingClientRect().bottom - document.querySelector('.footnav').getBoundingClientRect().top) : -1; });
        check(`${name} ${sample} ${key}`, '最后一项在底栏上方', covered <= 0, covered);
      }
      if (sample === 'thin') for (const symbol of ['510500.SH', '02020.HK', '00656.HK', '00992.HK', '00003.HK']) {
        await page.evaluate(() => { location.hash = 'holdings'; }); await settle(page); await tap(page, `company:${symbol}`); await tap(page, 'ui:tab:3'); await report(`经营 ${symbol}`);
        if (await page.$(`[data-a="valuation:${symbol}"]`)) { await tap(page, `valuation:${symbol}`); await report(`估值 ${symbol}`); }
      }
      if (sample === 'normal') {
        await page.evaluate(() => { location.hash = 'holdings'; }); await settle(page); await tap(page, 'company:600900.SH'); await report('公司档案'); for (const [tab, what] of [[1, '档案股息'], [2, '档案交易']]) { await tap(page, `ui:tab:${tab}`); await report(what); } await tap(page, 'sheet:trade:tr_yangtze_sell'); await report('单笔成交'); await back(page); await tap(page, 'ui:tab:0'); await tap(page, 'sheet:returnInfo'); await report('总回报'); await back(page); await back(page);
        await page.evaluate(() => { location.hash = 'fundamentals'; }); await settle(page); await tap(page, 'ui:tab:1'); for (const measure of [0, 1, 2]) { await tap(page, `ui:measure:${measure}`); await report(`排行${measure}`); } await tap(page, 'ui:tab:0'); await tap(page, 'company:600036.SH'); await tap(page, 'ui:tab:3'); await report('企业经营'); await tap(page, 'valuation:600036.SH'); await report('估值与分红'); await tap(page, 'sheet:valuationInfo'); await report('计算说明'); for (let index = 0; index < 4; index += 1) await back(page);
        await tap(page, 'status'); await report('状态面板'); await back(page);
        await tap(page, 'sheet:holdingInfo'); await report('持仓口径'); await back(page);
        for (const [tab, what] of [[1, '收息'], [2, '仓位']]) { await tap(page, `ui:tab:${tab}`); await report(what); }
        await page.evaluate(() => { location.hash = 'dividends'; }); await settle(page); await tap(page, 'toggle:cal'); await report('月历');
        for (const [action, what] of [['sheet:dividendFilter', '筛选仓位'], ['sheet:dividendInfo', '股息口径'], ['sheet:payout:600900.SH|2026-07-30|0.128|CNY', '单笔派息']]) { await tap(page, action); await report(what); await back(page); }
        await page.evaluate(() => { location.hash = 'gallery'; }); await settle(page); await tap(page, 'sheet:sample'); await report('表单弹层'); await back(page);
      }
      if (['normal', 'sparse', 'revised'].includes(sample)) {
        await page.evaluate(() => { location.hash = 'track'; }); await settle(page);
        await tap(page, 'sheet:change'); await report('区间变化'); await back(page);
        await tap(page, 'sheet:point:2026-08-18'); await report('单日快照'); await back(page);
      }
      check(name, `${sample} 没有脚本错误`, page.problems.length === 0, page.problems.join('；'));
      await page.browserContext().close();
    }
  }));
}

/* 替换可视区域，按 iPhone 的方式弹出键盘：页面高度不变，可视区域变矮 */
function fakeViewport() {
  const target = new EventTarget();
  const state = { height: null, offsetTop: 0, scale: 1 };
  Object.defineProperties(target, { height: { get: () => state.height ?? innerHeight }, width: { get: () => innerWidth }, offsetTop: { get: () => state.offsetTop }, offsetLeft: { get: () => 0 }, scale: { get: () => state.scale } });
  Object.defineProperty(window, 'visualViewport', { value: target });
  window.__keyboard = (height, offsetTop = 0, scale = 1) => { Object.assign(state, { height, offsetTop, scale }); target.dispatchEvent(new Event('resize')); };
}
const inView = (page, top, bottom) => page.evaluate((from, to) => {
  const seen = (node) => { const box = node.getBoundingClientRect(); return box.top >= from - 1 && box.bottom <= to + 1; };
  const active = document.activeElement;
  const body = document.querySelector('.layer[open] .sheetbody').getBoundingClientRect();
  const box = active.getBoundingClientRect();
  const primary = document.querySelector('.layer[open] .primary');
  // 输入框既要在键盘上方，也不能被弹层自己的标题和按钮盖住
  return { input: seen(active) && box.top >= body.top - 1 && box.bottom <= body.bottom + 1, name: active.name || active.type, primary: !primary || seen(primary), close: seen(document.querySelector('.layer[open] [data-a="close"]')), nav: getComputedStyle(document.querySelector('.footnav')).visibility };
}, top, bottom);

async function keyboard(browser) {
  await Promise.all(SCREENS.flatMap(([name, width, height, left]) => ['可视区域变矮', '页面变矮'].map(async (way) => {
    const ios = way === '可视区域变矮';
    const page = await openPage(browser, { width, height, hash: 'gallery', before: ios ? fakeViewport : null });
    const scope = `键盘 ${name} ${way}`;
    const raise = async () => { if (ios) await page.evaluate((value) => window.__keyboard(value, 0), left); else await page.setViewport({ width, height: left, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(page); };
    const lower = async () => { if (ios) await page.evaluate(() => window.__keyboard(null)); else await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(page); };
    const report = async (what, top = 0) => {
      const state = await inView(page, top, top + left);
      check(scope, `${what} 输入框看得见`, state.input, state.name);
      check(scope, `${what} 主按钮看得见`, state.primary);
      check(scope, `${what} 关闭按钮看得见`, state.close);
      return state;
    };
    await tap(page, 'sheet:sample');
    const names = await page.$$eval('.layer input', (nodes) => nodes.map((node) => node.name));
    await page.focus(`.layer [name=${names[0]}]`); await raise();
    for (const field of names) { await page.focus(`.layer [name=${field}]`); await settle(page); await report(field); }
    check(scope, '底栏让开', (await inView(page, 0, left)).nav === 'hidden');
    // 系统把可视区域整体推下去一截时，弹层跟着走
    if (ios) { await page.evaluate((value) => window.__keyboard(value, 60), left); await settle(page); await report('可视区域下移', 60); }
    await page.type('.layer [name=last]', '保留');
    await lower();
    check(scope, '收起后底栏回来，填的内容还在', await page.evaluate(() => getComputedStyle(document.querySelector('.footnav')).visibility === 'visible' && document.querySelector('.layer [name=last]').value === '保留'));
    await page.focus('.layer [name=last]'); await raise(); const closed = await back(page);
    check(scope, '键盘开着时系统返回只关弹层', closed.sheet === '' && closed.route === 'gallery', JSON.stringify(closed));
    await lower();
    await tap(page, 'sheet:picker'); await page.focus('.search'); await raise(); await page.type('.search', '没有这家'); await report('搜索');
    check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；'));
    if (ios) {
      await lower(); await page.evaluate(() => window.__keyboard(innerHeight / 2, 0, 2)); await settle(page);
      check(scope, '双指放大不当成键盘', !(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard'))));
    }
    await page.browserContext().close();
  })));
}

/* 用触控事件滑动，不调用 scrollTo，浏览器会当成真实手势。最后停住再松手，不带惯性 */
async function swipe(page, distance) {
  const cdp = page.cdp ||= await page.createCDPSession();
  const { width, height } = page.viewport();
  const x = Math.round(width / 2); const from = distance > 0 ? height * 0.78 : height * 0.3;
  const send = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x, y }] });
  await send('touchStart', from);
  for (let step = 1; step <= 12; step += 1) { await send('touchMove', from - distance * step / 12); await wait(16); }
  await wait(120); await send('touchEnd'); await wait(120);
}
/* 顶栏下面第一条是什么、露出多少 */
const reading = (page) => page.evaluate(() => {
  const line = document.querySelector('.apphead').getBoundingClientRect().bottom;
  const row = [...document.querySelectorAll('main .row')].find((node) => node.getBoundingClientRect().bottom > line + 1);
  return { route: document.querySelector('main').dataset.route, tab: document.querySelector('main [aria-pressed="true"]')?.innerText || '', y: Math.round(scrollY), first: row ? `${row.querySelector('strong').innerText} ${row.querySelector('small')?.innerText || ''}` : '', offset: row ? Math.round(row.getBoundingClientRect().top - line) : 0 };
});

/* 换屏后的阅读位置（C1-01）。折回原尺寸应回到原条目和原可见位置，容差 2 */
async function readingPlace(browser) {
  const scope = '阅读位置';
  const OUTER = [382, 580]; const INNER = [626, 890]; const WIDE = [890, 626];
  const size = async (page, [width, height], pause = 520) => { await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await wait(pause); await settle(page); };
  const same = (name, before, after) => check(scope, name, after.route === before.route && after.tab === before.tab && after.first === before.first && Math.abs(after.offset - before.offset) <= 2 && Math.abs(after.y - before.y) <= 2, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  const CASES = { 持仓仓位: ['holdings', 'ui:tab:2', 170], 流水买卖: ['records', 'ui:kind:1', 260], 流水全部: ['records', 'ui:kind:0', 300], 流水近底: ['records', 'ui:kind:1', 445] };
  const start = async (name) => {
    const [route, filter, distance] = CASES[name];
    const page = await openPage(browser, { width: OUTER[0], height: OUTER[1], hash: route });
    await tap(page, filter); await swipe(page, distance);
    const before = await reading(page);
    check(scope, `${name} 手势确实滚动了`, before.y > 100, before.y);
    return { page, before };
  };
  const run = async (name, steps) => { const { page, before } = await start(name); await steps(page, before); check(scope, `${name} 没有脚本错误`, page.problems.length === 0, page.problems.join('；')); await page.browserContext().close(); };

  await Promise.all([
    // 三种内容各折两轮，竖放横放都经过
    ...Object.keys(CASES).map((name) => run(name, async (page, before) => {
      await size(page, INNER);
      if (name === '流水全部') { const wide = await reading(page); check(scope, '内屏放得下位置时，展开后顶端仍是同一条', wide.first === before.first, `${before.first} → ${wide.first}`); }
      await size(page, OUTER); same(`${name} 展开再折回`, before, await reading(page));
      await size(page, WIDE); await size(page, INNER); await size(page, OUTER); same(`${name} 横放竖放后折回`, before, await reading(page));
    })),
    // 折叠动画会连续给出一串中间尺寸
    run('流水买卖', async (page, before) => {
      for (const step of [[430, 660], [510, 760], [590, 850], INNER]) await size(page, step, 30);
      await wait(300);
      for (const step of [[560, 800], [470, 690], OUTER]) await size(page, step, 30);
      await wait(520); same('连续变化的尺寸', before, await reading(page));
    }),
    // 内屏一屏放不下时，用户自己滚动过，以新位置为准
    run('流水全部', async (page, before) => {
      await size(page, INNER); await swipe(page, 260);
      const moved = await reading(page);
      check(scope, '内屏手势确实滚动了', moved.first !== before.first, moved.first);
      await size(page, OUTER); const after = await reading(page);
      check(scope, '内屏主动滚动后，折回停在新位置的那一条', after.first === moved.first, `${moved.first} → ${after.first}`);
    }),
    // 已经到底，手指划了但页面没动，不算用户改了位置
    run('流水近底', async (page, before) => {
      await size(page, INNER);
      // 展开后可能还差几像素才到底，那几像素会真的滚动。先由程序放到底，再划
      const room = await page.evaluate(() => { const end = document.documentElement.scrollHeight - innerHeight; const left = end - scrollY; scrollTo(0, end); return left; });
      check(scope, '内屏本来就在底部附近', room <= 24, room); await wait(120);
      const resting = await reading(page); await swipe(page, 200); const swiped = await reading(page);
      check(scope, '内屏在底部划，页面没动', Math.abs(swiped.y - resting.y) <= 2, `${resting.y} → ${swiped.y}`);
      await size(page, OUTER);
      same('内屏划到底没动', before, await reading(page));
    }),
    // 内屏上切遮罩，内容还是那些，位置不变
    run('持仓仓位', async (page, before) => {
      await size(page, INNER); await tap(page, 'mask'); await size(page, OUTER); await tap(page, 'mask');
      same('内屏切换遮罩后折回', before, await reading(page));
    }),
    // 内屏上去别的页再回来，折回后仍在原处
    run('持仓仓位', async (page, before) => {
      await size(page, INNER); await tap(page, 'go:dividends'); await tap(page, 'go:holdings'); await size(page, OUTER);
      same('内屏换页回来后折回', before, await reading(page));
    }),
    // 外屏离开，内屏上返回，再折回
    run('流水买卖', async (page, before) => {
      await tap(page, 'go:home'); await size(page, INNER); await back(page); await size(page, OUTER);
      same('外屏离开、内屏返回后折回', before, await reading(page));
    }),
    // 弹层开着折叠，关掉后页面仍在原处
    run('持仓仓位', async (page, before) => {
      await tap(page, 'sheet:holdingInfo'); await size(page, INNER); await size(page, OUTER);
      check(scope, '折叠后弹层还开着', (await at(page)).sheet === '持仓口径');
      const closed = await back(page); check(scope, '折叠后返回只关弹层', closed.route === 'holdings' && !closed.sheet);
      same('弹层开着折叠', before, await reading(page));
    }),
    // 用户在内屏明确要求回到顶部，或换了筛选，就不再回到旧位置
    run('持仓仓位', async (page) => {
      await size(page, INNER); await tap(page, 'go:holdings'); await size(page, OUTER);
      const { y } = await reading(page); check(scope, '内屏点页签回顶部后，折回仍在顶部', y === 0, y);
    }),
    run('流水买卖', async (page) => {
      await size(page, INNER); await tap(page, 'ui:kind:2'); const chosen = await reading(page); await size(page, OUTER);
      const after = await reading(page); check(scope, '内屏换筛选后，折回保留新筛选且不跳回旧条目', after.tab === '出入金' && after.first.includes('金') && Math.abs(after.y - chosen.y) <= 60, `${JSON.stringify(chosen)} → ${JSON.stringify(after)}`);
    }),
    // 浏览器工具栏收起展开只改一点高度，正在看的位置不动
    run('流水全部', async (page, before) => {
      await size(page, [382, 640]); same('工具栏收起', before, await reading(page)); await size(page, OUTER); same('工具栏展开', before, await reading(page));
    })
  ]);
}

/* 折叠与展开：页面、弹层和填了一半的内容都留着 */
async function folding(browser) {
  const scope = '折叠展开';
  const size = (page, width, height) => page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }).then(() => settle(page));
  const page = await openPage(browser, { width: 382, height: 580 });
  await tap(page, 'go:holdings'); await tap(page, 'ui:tab:2'); await scrollTo(page, 200);
  await page.evaluate(() => { window.__same = document.querySelector('#v3App'); });
  await size(page, 626, 890);
  check(scope, '展开后仍在原页原标签', await page.evaluate(() => window.__same.isConnected && document.querySelector('main').dataset.route === 'holdings' && document.querySelector('[data-a="ui:tab:2"]').getAttribute('aria-pressed') === 'true'));
  await size(page, 382, 580);
  const folded = await at(page);
  check(scope, '折回后回到原来的滚动位置', Math.abs(folded.scroll - 200) <= 2, folded.scroll);
  await page.evaluate(() => { location.hash = 'gallery'; }); await settle(page); await tap(page, 'sheet:sample');
  await page.focus('.layer [name=note]'); await page.type('.layer [name=note]', '写到一半');
  for (const [width, height] of [[626, 890], [890, 626], [382, 580]]) {
    await size(page, width, height);
    const state = await page.evaluate(() => { const box = document.querySelector('.layer[open] .sheet')?.getBoundingClientRect(); return { value: document.querySelector('.layer[open] [name=note]')?.value, focus: document.activeElement.name, bottom: box && Math.round(innerHeight - box.bottom), middle: box && Math.round(box.left + box.width / 2 - innerWidth / 2) }; });
    check(scope, `换到 ${width}×${height}，弹层、内容和光标都在`, state.value === '写到一半' && state.focus === 'note' && state.bottom === 0 && Math.abs(state.middle) <= 1, JSON.stringify(state));
  }
  check(scope, '折叠后返回只关弹层', (await back(page)).route === 'gallery');
  await page.browserContext().close();
}

/* 隐藏金额：画面、读屏文字和标记里都没有金额、占比、股数，也不留涨跌颜色 */
async function masking(browser) {
  const scope = '遮罩';
  const read = (page) => page.evaluate(() => ({ html: document.querySelector('main').outerHTML, text: document.querySelector('main').innerText, colored: document.querySelectorAll('main .up, main .down').length }));
  const amounts = (text) => [...new Set((text.match(/[−+]?¥[\d,.]+|[\d.]+%|[\d,]+(?= 股)/g) || []).map((item) => item.replace(/^[−+]?¥/, '')).filter((item) => item.replace(/\D/g, '').length > 2))];
  const shown = await openPage(browser); const hidden = await openPage(browser);
  await tap(hidden, 'mask');
  let compared = 0;
  const compare = async (what) => {
    const before = await read(shown); const after = await read(hidden);
    const list = amounts(before.text); compared += list.length;
    // 按完整数字比，600 股不与代码 600036 混淆
    const left = list.filter((item) => new RegExp(`(?<![\\d,.])${item.replace(/[.%]/g, '\\$&')}(?![\\d,]|\\.\\d)`).test(after.html));
    check(scope, `${what} 不留数字`, !left.length && !/[¥%]/.test(after.html), left.join('；'));
    check(scope, `${what} 不留涨跌颜色`, after.colored === 0, after.colored);
  };
  for (const key of [...PAGE_KEYS, ...OVERVIEW]) { for (const page of [shown, hidden]) { await page.evaluate((route) => { location.hash = route; }, key); await settle(page); } await compare(key); }
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'holdings'; }); await settle(page); await tap(page, 'ui:tab:1'); } await compare('收息');
  for (const page of [shown, hidden]) await tap(page, 'ui:tab:2'); await compare('仓位');
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'dividends'; }); await settle(page); await tap(page, 'toggle:cal'); } await compare('月历');
  for (const page of [shown, hidden]) await tap(page, 'toggle:cal');
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'holdings'; }); await settle(page); }
  for (const page of [shown, hidden]) await tap(page, 'company:600900.SH'); await compare('公司档案');
  for (const [tab, what] of [[1, '档案股息'], [2, '档案交易']]) { for (const page of [shown, hidden]) await tap(page, `ui:tab:${tab}`); await compare(what); }
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'fundamentals'; }); await settle(page); await tap(page, 'ui:tab:1'); } await compare('股息率排行'); for (const page of [shown, hidden]) await tap(page, 'ui:measure:1'); await compare('市盈率排行'); for (const page of [shown, hidden]) await tap(page, 'ui:measure:0');
  for (const page of [shown, hidden]) await tap(page, 'valuation:600900.SH'); await compare('估值与分红');
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'holdings'; }); await settle(page); await tap(page, 'company:600900.SH'); await tap(page, 'ui:tab:3'); } await compare('企业经营');
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'gallery'; }); await settle(page); } await compare('组件样张');
  // 走势、占比条和弹层里也不留：没有图形、没有数据点、没有长短
  for (const page of [shown, hidden]) { await page.evaluate(() => { location.hash = 'track'; }); await settle(page); }
  for (const [what, action] of [['区间变化', 'sheet:change'], ['单日快照', 'sheet:point:2026-08-17']]) {
    const sheet = (page) => page.$eval('.layer[open]', (node) => ({ html: node.outerHTML, text: node.innerText, colored: node.querySelectorAll('.up, .down').length }));
    for (const page of [shown, hidden]) await tap(page, action);
    const before = await sheet(shown); const after = await sheet(hidden); compared += amounts(before.text).length;
    check(scope, `${what}弹层不留数字和颜色`, amounts(before.text).length > 2 && !/[¥%]|0\.9146/.test(after.html) && after.colored === 0);
    for (const page of [shown, hidden]) await back(page);
  }
  for (const key of ['home', 'allocation', 'track', 'holdings', 'dividends', 'fundamentals']) {
    for (const page of [shown, hidden]) { await page.evaluate((route) => { location.hash = route; }, key); await settle(page); }
    const shapes = (page) => page.$eval('main', (node) => node.querySelectorAll('[data-trend], [data-points], .plot, .strip i, .meter i, .pile i, .yearBar i').length);
    check(scope, `${key} 图形整个不画`, await shapes(shown) > 0 && await shapes(hidden) === 0);
  }
  check(scope, '确实比对过数字', compared > 60, compared);
  await Promise.all(SCREENS.map(async ([name, width, height]) => {
    const page = await openPage(browser, { width, height }); await tap(page, 'mask');
    const off = await page.evaluate(() => { const node = document.querySelector('.maskedChart'); const outer = document.querySelector('main').getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(node); const box = range.getBoundingClientRect(); return Math.round(box.left + box.width / 2 - outer.left - outer.width / 2); });
    check(scope, `${name} 占位文字居中`, Math.abs(off) <= 1, `偏 ${off}`);
    await page.browserContext().close();
  }));
  await shown.browserContext().close(); await hidden.browserContext().close();
}

/* C2：总览、走势、区间变化、每日快照、行情说明与财报日程。数字来自定稿与样本里的手算答案 */
async function overview(browser) {
  const main = (page) => page.$eval('main', (node) => node.innerText.replace(/\s+/g, ' '));
  const layer = (page) => page.$eval('.layer[open]', (node) => node.innerText.replace(/\s+/g, ' '));
  const has = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 有「${part}」`, text.includes(part)));
  const lacks = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 没有「${part}」`, !text.includes(part)));
  const run = async (scope, options, steps) => { const page = await openPage(browser, options); try { await steps(page, scope); } catch (error) { check(scope, '走完', false, error.message.split('\n')[0]); } check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；')); await page.browserContext().close(); };
  const shape = (page) => page.evaluate(() => ({ lines: document.querySelectorAll('.plot .line').length, dots: document.querySelectorAll('.plot .lone').length, points: JSON.parse(document.querySelector('[data-trend]')?.dataset.points || '[]').length }));
  const tip = (page) => page.evaluate(() => { const node = document.querySelector('[data-trend]'); const mark = node.querySelector('.cursor').getBoundingClientRect(); const box = node.querySelector('.tip').getBoundingClientRect(); return { on: node.classList.contains('on'), text: node.querySelector('.tip').textContent, said: node.getAttribute('aria-valuetext'), now: Number(node.getAttribute('aria-valuenow')), x: mark.x + mark.width / 2, left: box.left, right: box.right }; });

  await Promise.all([
    run('总览 日常账本', {}, async (page, scope) => {
      has(scope, '今年', await main(page), ['368,420 .60', '今日股票涨跌 −¥1,264', '−0.37%', '净资产变化 +¥72,700', '净入金 +¥40,000', '账面收益 +¥32,700', '累计到账 ¥7,440', '全年预计 ¥12,400', '已收进度 60.0%', '待收及预估 ¥4,960', '8 月 17 日 派付 待核对 ¥320', '8 月 26 日 预计派付 已公告 ¥680']);
      const year = await shape(page); check(scope, '今年每天一个点，连成一条', year.points === 231 && year.lines === 1 && year.dots === 0, JSON.stringify(year));
      await tap(page, 'range:1');
      has(scope, '本月', await main(page), ['净资产变化 +¥12,640', '净入金 +¥10,000', '账面收益 +¥2,640']);
      await tap(page, 'sheet:change'); const sheet = await layer(page);
      has(scope, '区间变化', sheet, ['期初 · 7 月 31 日 ¥355,780.60', '期末 · 8 月 18 日 ¥368,420.60', '净资产变化 +¥12,640', '净入金 +¥10,000', '账面收益 +¥2,640', '出入金 2 笔', '入金 8 月 9 日 +¥12,000', '出金 8 月 4 日 −¥2,000', '期间到账股息 ¥540']);
      lacks(scope, '区间变化', sheet, ['待核对', '打新']);
      check(scope, '从弹层去历程', (await tap(page, 'go:income')).route === 'income');
      check(scope, '返回到总览', (await back(page)).route === 'home');
      await tap(page, 'go:track'); has(scope, '区间跟到资产轨迹', await main(page), ['资产变化 +¥12,640', '8 月 17 日 组合快照 ¥369,684.60', '7 月 31 日 组合快照 ¥355,780.60 净入金 ¥0']);
      await tap(page, 'range:0'); await back(page); has(scope, '区间带回总览', await main(page), ['净资产变化 −¥719.40', '净入金 ¥0']);
      check(scope, '点净资产进资产构成', (await tap(page, 'go:allocation')).route === 'allocation');
      has(scope, '资产构成', await main(page), ['总资产 ¥378,420.60', '减去负债 ¥10,000', '股票 90.6%', '现金 8.0%', '在途 1.3%', '¥343,000', '¥30,420.60', '1 轮 · 按剩余成本 ¥5,000', '−¥10,000', '0.9146', '7.1280', '更新于 8 月 18 日 15:00']);
      check(scope, '右上角进资产轨迹', (await tap(page, 'go:track')).route === 'track' && (await back(page)).route === 'allocation');
      check(scope, '校准现金进资金管理', (await tap(page, 'form:open:cash:calibrate')).route === 'cash'); has(scope, '校准现金', await main(page), ['账面现金', '30,420', '券商实际余额']); check(scope, '返回资产构成', (await back(page)).route === 'allocation');
      check(scope, '负债进资金管理', (await tap(page, 'form:open:cash:liability')).route === 'cash'); has(scope, '负债', await main(page), ['当前负债', '10,000', '修订后负债']); await back(page); check(scope, '打新在途进打新', (await tap(page, 'go:ipo')).route === 'ipo'); has(scope, '在途轮次', await main(page), ['在途成本 · 1 轮', '¥5,000.00', '剩余股数 500']);
    }),
    run('走势 拖动', {}, async (page, scope) => {
      const box = await page.$eval('.plot', (node) => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; });
      const cdp = await page.createCDPSession(); const y = box.y + box.height / 2;
      const send = (type, x, top = y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: top }] });
      // 2025-12-31 到 8 月 18 日共 230 天，第 31 天是 1 月 31 日
      await send('touchStart', box.x + box.width * 31 / 230); await settle(page);
      const first = await tip(page);
      check(scope, '点按显示那一天', first.on && first.text === '1 月 31 日　¥300,320.60' && first.said === first.text, first.text);
      check(scope, '圆点落在手指处', Math.abs(first.x - (box.x + box.width * 31 / 230)) < 1.5, first.x);
      for (let step = 1; step <= 8; step += 1) { await send('touchMove', box.x + box.width * (31 + step * 22.625) / 230); await wait(16); }
      await settle(page); const last = await tip(page);
      check(scope, '横向拖动时日期和金额一起变', last.text === '7 月 31 日　¥355,780.60', last.text);
      check(scope, '拖动时页面不动', (await at(page)).scroll === 0);
      check(scope, '气泡不出屏幕', last.left >= 0 && last.right <= 390, `${last.left} ${last.right}`);
      await send('touchEnd');
      await page.focus('[data-trend]'); await page.keyboard.press('Home'); const start = await tip(page);
      check(scope, '键盘到最早一天，带上年份', start.now === 0 && start.said === '2025 年 12 月 31 日　¥295,720.60', start.said);
      await page.keyboard.press('ArrowRight'); check(scope, '键盘右移一天', (await tip(page)).now === 1);
      await page.keyboard.press('End'); check(scope, '键盘回到今天', (await tip(page)).said === '8 月 18 日　¥368,420.60');
      await swipe(page, 200); check(scope, '竖向滑动仍然滚动页面', (await at(page)).scroll > 60);
    }),
    run('快照 有缺口', { query: 'sample=sparse', hash: 'track' }, async (page, scope) => {
      const year = await shape(page); check(scope, '今年：三个孤立的点，一段两天的线', year.points === 5 && year.dots === 3 && year.lines === 1, JSON.stringify(year));
      const text = await main(page);
      has(scope, '今年', text, ['断开处没有连续的记录', '从 6 月 20 日起算', '账面收益 约+¥1,500', '8 月 8 日至 8 月 16 日没有记录', '当天没有报价 —', '当天没有记下净资产 —', '2 月 10 日 不含现金']);
      lacks(scope, '今年', text, ['待核对', '处记录对不上']);
      // 点在空档里，停在最近的真实记录上，不给中间的值
      const box = await page.$eval('.plot', (node) => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width }; });
      await page.mouse.click(box.x + box.width * 60 / 189, box.y + 40); await settle(page);
      check(scope, '空档里停在最近的记录', (await tip(page)).text === '2 月 10 日　¥20,000.00', (await tip(page)).text);
      await tap(page, 'sheet:point:2026-05-06'); has(scope, '没有报价的那天', await layer(page), ['净资产 —', '股票市值 —', '现金 ¥4,000.00', '当天有持仓没有报价']); await back(page);
      await tap(page, 'sheet:point:2026-06-20'); has(scope, '没记现金的那天', await layer(page), ['净资产 ¥31,000.00', '现金 没有记录']); await back(page);
      await tap(page, 'range:1'); has(scope, '本月', await main(page), ['从 8 月 6 日起算', '账面收益 +¥500', '资产变化 +¥1,500']);
      await tap(page, 'sheet:change'); has(scope, '本月弹层', await layer(page), ['期初 · 8 月 6 日 ¥32,000.00', '从之后最早的一次算起']);
    }),
    run('收益 期间有修订', { query: 'sample=revised' }, async (page, scope) => {
      await tap(page, 'range:1'); const text = await main(page);
      has(scope, '本月', text, ['净资产变化 +¥4,500', '净入金 +¥1,000', '扣除净入金后 约+¥3,500']); lacks(scope, '本月', text, ['账面收益']);
      check(scope, '待核对的数不上涨跌色', await page.$$eval('.stats.totline b', (nodes) => nodes.every((node) => !node.className)));
      await tap(page, 'sheet:change'); has(scope, '原因', await layer(page), ['请核对 8 月 9 日至 8 月 10 日，现金比流水算出来的少 ¥500', '查看这段时间的流水', '说明 8 月 12 日的负债从 ¥5,000 改为 ¥2,000', '扣除净入金后的变化（估算） +¥3,500']); await back(page);
      await tap(page, 'range:3'); await tap(page, 'sheet:change'); has(scope, '手填与推算并列', await layer(page), ['手填收益 +¥4,000', '与快照推算相差 −¥500', '扣除净入金后的变化（估算） +¥4,500']); await back(page);
      await tap(page, 'range:0'); has(scope, '修订之后的一段照常给收益', await main(page), ['从 8 月 12 日起算', '账面收益 +¥500']);
    }),
    run('行情 缺价', { query: 'sample=gaps' }, async (page, scope) => {
      const text = await main(page);
      has(scope, '总览', text, ['601398.SH 暂无报价，净资产暂不合计', '已知部分 ¥12,360', '净资产变化 —', '账面收益 —']); lacks(scope, '总览', text, ['¥0.00']);
      check(scope, '缺价时没有走势线', (await shape(page)).lines === 0);
      await tap(page, 'go:allocation'); has(scope, '资产构成', await main(page), ['已知部分 ¥12,360', '港元兑人民币 —', '数据详情']); lacks(scope, '资产构成', await main(page), ['缺报价', '缺昨收', '暂无报价']);
    }),
    run('单点', { query: 'sample=all-cash' }, async (page, scope) => {
      const text = await main(page); has(scope, '总览', text, ['8 月 18 日 ¥50,000', '只有这一天的记录', '还没有可以比较的起点']);
      check(scope, '不画线', (await shape(page)).points === 0);
    }),
    run('空账本', { query: 'sample=empty' }, async (page, scope) => { has(scope, '总览', await main(page), ['开始记账', '从当前资产开始', '导入已有账本', '看看演示账本']); await page.evaluate(() => { location.hash = 'reports'; }); await settle(page); has(scope, '财报日程', await main(page), ['还没有持仓']); }),
    run('净资产为负', { query: 'sample=non-positive-net', hash: 'allocation' }, async (page, scope) => { has(scope, '资产构成', await main(page), ['1,000 .00', '总资产 ¥11,000', '减去负债 ¥12,000', '股票 90.9%']); }),
    run('打新跨月', { query: 'sample=ipo-span' }, async (page, scope) => {
      await tap(page, 'range:1'); has(scope, '本月', await main(page), ['净资产变化 +¥900', '账面收益 +¥900']); lacks(scope, '本月', await main(page), ['待核对', '未含现金']);
      await tap(page, 'sheet:change'); has(scope, '弹层', await layer(page), ['期初 · 7 月 31 日 ¥100,700.00', '期末 · 8 月 18 日 ¥101,600.00', '说明 起点那天的快照没有计入打新在途 ¥9,800，期初已按打新记录补上']); await back(page);
      await tap(page, 'go:track'); has(scope, '每日快照', await main(page), ['7 月 31 日 组合快照 · 补入打新在途 ¥100,700.00', '8 月 5 日 组合快照 ¥101,600.00']);
      await tap(page, 'sheet:point:2026-07-31'); has(scope, '补过的那天', await layer(page), ['净资产 ¥100,700.00', '打新在途 ¥9,800.00', '快照原来记的是 ¥90,900.00']); await back(page);
      await tap(page, 'sheet:point:2026-08-05'); const web = await layer(page); has(scope, '本来就含的那天', web, ['净资产 ¥101,600.00', '打新在途 ¥5,000.00']); lacks(scope, '本来就含的那天', web, ['快照原来记的是']);
    }),
    run('行情缺项', { query: 'sample=fallback' }, async (page, scope) => {
      await tap(page, 'range:1'); const text = await main(page);
      has(scope, '总览', text, ['117,305 .60', '今日股票涨跌 已知+¥457.30', '账面收益 约+¥1,564.60']); lacks(scope, '总览', text, ['待核对', '%']);
      await tap(page, 'sheet:change'); has(scope, '原因', await layer(page), ['说明 港元汇率未更新，按上次汇率估算']); await back(page);
      await tap(page, 'go:allocation'); const detail = await main(page); has(scope, '资产构成', detail, ['股票涨跌 已知+¥457.30', '港元兑人民币 · 账本上次保存 0.9146', '美元兑人民币 7.1280']); lacks(scope, '资产构成', detail, ['缺昨收', '旧汇率']);
    }),
    run('存量修订', { query: 'sample=amended' }, async (page, scope) => {
      await tap(page, 'range:1'); has(scope, '总览', await main(page), ['扣除净入金后 约+¥2,800']);
      await tap(page, 'sheet:change'); has(scope, '原因', await layer(page), ['8 月 9 日的现金与流水推算相差 +¥1,000', '请核对 8 月 11 日至 8 月 18 日，长江电力的持股比成交记录多 100 股']); await back(page);
      await tap(page, 'mask'); await tap(page, 'sheet:change'); lacks(scope, '遮住金额后的原因', await layer(page), ['1,000', '100 股', '2,800']);
    }),
    run('行情日期异常', { query: 'sample=ahead' }, async (page, scope) => {
      await tap(page, 'range:1'); const text = await main(page); has(scope, '总览', text, ['行情日期有误，按现有报价估算', '账面收益 约¥0']); lacks(scope, '总览', text, ['今日股票涨跌', '8 月 20 日股票涨跌', '待核对']);
      await tap(page, 'sheet:change'); has(scope, '原因', await layer(page), ['说明 行情日期有误，按现有报价估算']);
    }),
    run('未含现金', { query: 'sample=missing-cost' }, async (page, scope) => {
      has(scope, '总览', await main(page), ['净资产 · CNY · 未含现金']);
      await tap(page, 'go:allocation'); has(scope, '资产构成', await main(page), ['净资产 · CNY · 未含现金', '未填写']);
      await tap(page, 'go:track'); has(scope, '资产轨迹', await main(page), ['期末净资产 · 未含现金']);
    }),
    run('行情为空', { query: 'sample=saved-only' }, async (page, scope) => {
      await tap(page, 'range:1'); const text = await main(page);
      has(scope, '总览', text, ['124,655 .60', '今日股票涨跌 —', '行情未更新，按上次报价估算', '净资产变化 约+¥8,914.60', '净入金 ¥0', '账面收益 约+¥8,914.60']); lacks(scope, '总览', text, ['待核对', '汇率', '长江电力']);
      await tap(page, 'sheet:change'); const sheet = await layer(page); has(scope, '原因', sheet, ['说明 行情未更新，按上次报价估算', '净资产变化（估算） +¥8,914.60', '账面收益（估算） +¥8,914.60']); lacks(scope, '原因', sheet, ['核对', '汇率']); await back(page);
      await tap(page, 'go:allocation'); const detail = await main(page); has(scope, '资产构成', detail, ['股票涨跌 —', '港元兑人民币 · 账本上次保存 0.9146', '这次没有取到报价']); lacks(scope, '资产构成', detail, ['缺昨收', '旧报价']);
    }),
    run('只记了一半', { query: 'sample=half-posted' }, async (page, scope) => {
      await tap(page, 'range:1'); has(scope, '本月', await main(page), ['账面收益 约¥0']); lacks(scope, '本月', await main(page), ['待核对', '对不上']);
      await tap(page, 'sheet:change'); has(scope, '原因', await layer(page), ['8 月 9 日的快照里，现金和持股对不到同一笔记录：现金相差 +¥2,800，持股没有差额，后来又对上了']); await back(page);
      await tap(page, 'range:0'); has(scope, '近 7 天', await main(page), ['账面收益 ¥0']); await tap(page, 'range:1');
      await tap(page, 'mask'); await tap(page, 'sheet:change'); lacks(scope, '遮住金额后的原因', await layer(page), ['2,800', '¥']);
    }),
    run('市值抵消负债', { query: 'sample=offset' }, async (page, scope) => {
      has(scope, '总览', await main(page), ['净资产 · CNY · 未含现金 ¥ 0']);
      await tap(page, 'go:allocation'); has(scope, '资产构成', await main(page), ['净资产 · CNY · 未含现金', '未填写']);
      await tap(page, 'go:track'); has(scope, '资产轨迹', await main(page), ['期末净资产 · 未含现金']);
    }),
    // 外屏上，三个关键数字在行情正常、停更、没取到时都要留在首屏，提示只有一行
    ...['normal', 'late', 'offline'].map((sample) => run(`首屏 ${sample}`, { width: 382, height: 580, query: `sample=${sample}` }, async (page, scope) => {
      await tap(page, 'range:1'); await page.evaluate(() => window.scrollTo(0, 0)); await settle(page);
      const box = await page.evaluate(() => ({ stats: document.querySelector('.totline').getBoundingClientRect().bottom, nav: document.querySelector('.footnav').getBoundingClientRect().top, notes: [...document.querySelectorAll('main .notice, main .hint, main .rangeNote')].map((node) => (node.querySelector('span') || node).getBoundingClientRect().height) }));
      check(scope, '三个数在底栏上方', box.stats <= box.nav, JSON.stringify(box)); check(scope, '提示不超过一行', box.notes.length === (sample === 'normal' ? 0 : 1) && box.notes.every((height) => height < 30), JSON.stringify(box.notes));
      const text = await main(page); const about = sample === 'normal' ? '' : '约';
      has(scope, '本月', text, [`净资产变化 ${about}+¥12,640`, '净入金 +¥10,000', `账面收益 ${about}+¥2,640`, ...{ normal: [], late: ['行情未更新，按 8 月 1 日报价估算'], offline: ['行情未更新，按上次报价估算'] }[sample]]);
      await tap(page, 'sheet:change'); lacks(scope, '弹层', await layer(page), ['核对']); await back(page);
      if (sample === 'offline') { await tap(page, 'go:allocation'); has(scope, '资产构成不再列名单', await main(page), ['最近行情', '数据详情']); lacks(scope, '资产构成不再列名单', await main(page), ['旧报价', '行情未更新']); }
    })),
    run('打新当天', { query: 'sample=ipo-day' }, async (page, scope) => {
      await tap(page, 'range:1'); const text = await main(page); has(scope, '本月', text, ['净资产变化 ¥0', '账面收益 ¥0']); lacks(scope, '本月', text, ['5,000', '约', '核对']);
      await tap(page, 'go:track'); lacks(scope, '走势', await page.$eval('[data-points]', (node) => node.dataset.points), ['45,000', '55,000']);
      await tap(page, 'sheet:point:2026-07-31'); has(scope, '缴款前', await layer(page), ['净资产 ¥50,000.00', '现金 ¥50,000.00']); await back(page);
      await tap(page, 'sheet:point:2026-08-11'); has(scope, '卖出前', await layer(page), ['净资产 ¥50,000.00', '打新在途 ¥5,000.00', '快照原来记的是 ¥45,000.00']);
    }),
    run('财报日程', { hash: 'reports' }, async (page, scope) => {
      has(scope, '即将披露', await main(page), ['下一场业绩披露 8 月 28 日', '长江电力等 2 家', '8 月 31 日 预计披露']);
      check(scope, '八家都在', await page.$$eval('main .row', (nodes) => nodes.length) === 8);
      await tap(page, 'ui:tab:1'); has(scope, '已披露', await main(page), ['长江电力 600900 · 2025 年报 4 月 12 日 已披露']);
      check(scope, '点公司进公司档案', (await tap(page, 'company:600900.SH')).route === 'company');
      check(scope, '返回后仍在已披露', (await back(page)).route === 'reports' && await page.$eval('[data-a="ui:tab:1"]', (node) => node.getAttribute('aria-pressed') === 'true'));
    }),
    // 长弹层换屏：展开一屏放得下，折回要停在原来那一条
    run('弹层 换屏位置', { width: 382, height: 580, hash: 'track' }, async (page, scope) => {
      await tap(page, 'sheet:point:2026-08-17');
      const view = () => page.$eval('.layer[open] .sheetbody', (node) => { const { top } = node.getBoundingClientRect(); const row = [...node.querySelectorAll('.row')].find((item) => item.getBoundingClientRect().bottom > top + 1); return { y: Math.round(node.scrollTop), name: row.querySelector('strong').innerText, offset: Math.round(row.getBoundingClientRect().top - top) }; });
      const size = async (width, height) => { await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await wait(200); await settle(page); };
      const cdp = await page.createCDPSession(); const send = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 190, y }] });
      await send('touchStart', 500); for (let step = 1; step <= 14; step += 1) { await send('touchMove', 500 - step * 28); await wait(16); } await wait(120); await send('touchEnd'); await wait(120);
      const before = await view(); check(scope, '手势确实滚动了', before.y > 200, before.y);
      for (const [name, steps] of [['竖放', [[626, 890]]], ['横放', [[890, 626]]], ['连续变化', [[470, 700], [560, 800], [626, 890], [500, 720]]]]) {
        for (const step of steps) await size(...step);
        await size(382, 580); const after = await view();
        check(scope, `${name}后折回`, after.name === before.name && Math.abs(after.offset - before.offset) <= 2, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
      }
    })
  ]);
}

/* C3：持仓、收息、仓位、已清仓、股息两个视图与台账。数字来自定稿与样本里的手算答案 */
async function portfolio(browser) {
  const flat = (node) => node.innerText.replace(/\s+/g, ' ');
  const main = (page) => page.$eval('main', flat); const layer = (page) => page.$eval('.layer[open]', flat);
  const has = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 有「${part}」`, text.includes(part)));
  const lacks = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 没有「${part}」`, !text.includes(part)));
  const order = (page) => page.$$eval('.gridRow:not(.sort)', (nodes) => nodes.map((node) => node.dataset.a.slice(8, 14)).join());
  const run = async (scope, options, steps) => { const page = await openPage(browser, options); try { await steps(page, scope); } catch (error) { check(scope, '走完', false, error.message.split('\n')[0]); } check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；')); await page.browserContext().close(); };
  const focusOn = (page) => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.dataset.a);

  await Promise.all([
    run('持仓', { hash: 'holdings' }, async (page, scope) => {
      has(scope, '持仓', await main(page), ['343,000 .00', '浮动盈亏 +¥26,740', '核心仓 63.4%', '打工仓 36.6%', '核心仓 4 只 ¥217,600', '打工仓 4 只 ¥125,400', '长江电力 600900 2,000 57,300 28.65 24.80 +7,700 +15.52%', '中国移动 600941 500 53,200 106.40 111.20 −2,400 −4.32%', '打新在途 1 轮 · 按剩余成本 ¥5,000']);
      const first = await order(page);
      await tap(page, 'ui:tab:1');
      has(scope, '收息', await main(page), ['15,590 .00', '组合股息率 4.55%', '核心仓 4 只 ¥9,280', '打工仓 4 只 ¥6,310', '长江电力 600900 2,000 15.55% 2.93% 0.84 ¥1,680 ¥720', '大秦铁路 601006 4,000 7.06% 6.00% 0.39 ¥1,560 ¥760']);
      check(scope, '换标签，先后不变', await order(page) === first, await order(page));
      await tap(page, 'ui:tab:0'); await tap(page, 'sort:0:3'); const sorted = '600900,000333,600036,600941,601166,600938,000895,601006';
      check(scope, '按浮动盈亏从大到小', await order(page) === sorted, await order(page));
      await tap(page, 'ui:tab:1'); check(scope, '排序后换到收息，先后仍不变', await order(page) === sorted, await order(page));
      await tap(page, 'ui:tab:0'); await tap(page, 'sort:0:3'); check(scope, '再点一次反过来', await order(page) === '600941,600036,000333,600900,601006,000895,600938,601166', await order(page));
      await tap(page, 'go:home'); await tap(page, 'go:holdings'); check(scope, '离开再回来，排序还在', (await order(page)).startsWith('600941,600036'));
      await tap(page, 'toggle:fold0'); check(scope, '折叠核心仓', await order(page) === '601006,000895,600938,601166'); has(scope, '折叠后', await main(page), ['核心仓 4 只 ¥217,600']); await tap(page, 'toggle:fold0');
      await tap(page, 'ui:tab:2'); has(scope, '占净资产', await main(page), ['招商银行 ¥62,400 16.94%', '长江电力 ¥57,300 15.55%', '双汇发展 ¥10,600 2.88%', '持仓市值 ÷ 净资产']);
      await tap(page, 'ui:base:1'); has(scope, '占股票市值', await main(page), ['招商银行 ¥62,400 18.19%', '仅统计股票']);
      await tap(page, 'company:600036.SH'); await back(page); has(scope, '返回后仍是这个口径', await main(page), ['18.19%']);
    }),
    run('已清仓', { query: 'sample=late-dividend', hash: 'holdings' }, async (page, scope) => {
      const line = '宁沪高速 600377 · 清仓后到账 ¥280 +¥2,480 总回报';
      has(scope, '持仓', await main(page), ['40,050 .00', '已清仓 1 家', line]);
      await tap(page, 'ui:tab:1'); has(scope, '收息', await main(page), ['已清仓 1 家', line, '兴业银行 601166 500', '840 .00']);
      await tap(page, 'sheet:holdingInfo'); has(scope, '口径', await layer(page), ['兴业银行没有股息数据，没有算进年化股息', '清仓后到账的也在内']); await back(page);
      await tap(page, 'toggle:fold2'); lacks(scope, '折叠后', await main(page), ['宁沪高速']); has(scope, '折叠后', await main(page), ['已清仓 1 家']); check(scope, '说出已折叠', await page.$eval('[data-a="toggle:fold2"]', (node) => node.getAttribute('aria-expanded') === 'false'));
      await tap(page, 'toggle:fold2'); await tap(page, 'ui:tab:2'); lacks(scope, '仓位', await main(page), ['宁沪高速']); await tap(page, 'ui:tab:0');
      const at0 = await scrollTo(page, 60); const opened = await tap(page, 'company:600377.SH'); check(scope, '点开进公司档案', opened.route === 'company' && opened.title === '宁沪高速'); const returned = await back(page); check(scope, '返回原处', returned.route === 'holdings' && returned.scroll === at0);
      await tap(page, 'mask'); const masked = await main(page); lacks(scope, '遮罩', masked, ['280', '2,480', '¥']); has(scope, '遮罩', masked, ['宁沪高速 600377 · 清仓后到账']);
    }),
    run('缺成本与缺报价', { query: 'sample=gaps', hash: 'holdings' }, async (page, scope) => {
      const text = await main(page); has(scope, '持仓', text, ['601398 100 — — — — 缺报价', '缺成本', '核心仓 4 只 —']); has(scope, '持仓', text, ['已知部分 ¥12,360']); lacks(scope, '持仓', text, ['¥0']);
      await tap(page, 'sort:0:1'); await tap(page, 'sort:0:2'); check(scope, '没有报价的排最后', (await order(page)).endsWith('601398')); await tap(page, 'sort:0:2'); check(scope, '反过来仍排最后', (await order(page)).endsWith('601398'));
    }),
    run('清仓缺成本', { query: 'sample=closed', hash: 'holdings' }, async (page, scope) => { has(scope, '持仓', await main(page), ['已清仓 5 家', '2 月 6 日清仓 +¥198 总回报', '2 月 10 日清仓 — 缺成本', '1 月 6 日清仓 ¥0 总回报']); }),
    run('净资产为负', { query: 'sample=non-positive-net', hash: 'holdings' }, async (page, scope) => { await tap(page, 'ui:tab:2'); const text = await main(page); has(scope, '仓位', text, ['100.00%', '净资产不是正数']); lacks(scope, '仓位', text, ['占净资产 占股票市值']); }),
    run('股息', { hash: 'dividends' }, async (page, scope) => {
      const text = await main(page);
      has(scope, '图表', text, ['全年预计股息 · CNY ¥ 12,400 .00', '较去年 +24.0%', '已到账 ¥7,440', '已公告未收 ¥1,960', '预估 ¥3,000', '2120', '8 月 3 笔 ¥1,540', '双汇发展 8 月 11 日 实收 已到账 ¥540', '长江电力 8 月 17 日 派付 待核对 ¥320', '中国海油 600938 ¥1,400']);
      await page.focus('[aria-label="下个月"]'); await tap(page, 'month:2026:9'); has(scope, '翻到 9 月', await main(page), ['9 月 2 笔 ¥1,480', '大秦铁路 9 月 22 日 预计派付 预估 ¥520']); check(scope, '翻月后光标还在按钮上', await focusOn(page) === '下个月', await focusOn(page));
      await tap(page, 'month:2026:12'); check(scope, '到头不能再翻', await page.$eval('[aria-label="下个月"]', (node) => node.disabled));
      await tap(page, 'month:2026:8'); await tap(page, 'toggle:cal'); const days = await page.$$eval('.calendar button', (nodes) => nodes.map((node) => `${parseInt(node.innerText, 10)}${node.querySelector('.dot').className.slice(4)}`).join()); check(scope, '月历上标出三天', days === '11part0,17late,26part1', days);
      check(scope, '8 月 1 日在星期六', await page.$$eval('.calendar > *', (nodes) => nodes[13].innerText === '1'));
      await tap(page, 'ui:day:17'); const one = await main(page); has(scope, '点 17 日', one, ['8 月 17 日 1 笔 ¥320']); lacks(scope, '点 17 日', one.split('按公司查看')[0], ['双汇发展']); await tap(page, 'ui:day:0'); has(scope, '再点一次看全月', await main(page), ['8 月 3 笔 ¥1,540']);
      await tap(page, 'sheet:payout:600900.SH|2026-07-30|0.128|CNY'); has(scope, '单笔', await layer(page), ['核对股息', '预计到账 · 8 月 17 日 ¥320', '实际到账金额（人民币）', '600900 · 2,500 股 × 0.128', '确认到账']); await back(page);
      await tap(page, 'sheet:dividendInfo'); has(scope, '口径', await layer(page), ['今年已到账 ¥7,440', '其中待核对 ¥320', '全年预计 ¥12,400']); await back(page);
      await tap(page, 'sheet:dividendFilter'); await tap(page, 'pick:bucket:1'); has(scope, '核心仓', await main(page), ['核心仓 · 全年预计股息 · CNY ¥ 6,780 .00', '已到账 ¥3,560', '已公告未收 ¥1,960', '预估 ¥1,260']); lacks(scope, '核心仓分不出去年', await main(page), ['较去年']);
      await tap(page, 'sheet:dividendFilter'); await tap(page, 'pick:bucket:2'); has(scope, '打工仓', await main(page), ['打工仓 · 全年预计股息 · CNY ¥ 5,620 .00', '已到账 ¥3,880', '已公告未收 ¥0', '预估 ¥1,740']);
      await tap(page, 'go:payouts'); has(scope, '台账看全部仓位', await main(page), ['¥ 7,440 .00']); await back(page);
      await tap(page, 'go:home'); has(scope, '筛选不影响总览', await main(page), ['累计到账 ¥7,440', '全年预计 ¥12,400', '待收及预估 ¥4,960']);
      await tap(page, 'go:dividends'); await tap(page, 'month:2025:8'); has(scope, '去年只有合计，筛选后分不出', await main(page), ['打工仓 · 全年实收股息 · CNY —', '分不出仓位']);
      await tap(page, 'sheet:dividendFilter'); await tap(page, 'pick:bucket:0'); has(scope, '去年', await main(page), ['全年实收股息 · CNY ¥ 10,000 .00', '2025 年只有年度合计，没有逐笔记录']);
    }),
    run('台账', { hash: 'payouts' }, async (page, scope) => {
      const rows = () => page.$$eval('main .row', (nodes) => nodes.length); const text = await main(page);
      has(scope, '全部', text, ['今年已到账 · CNY ¥ 7,440 .00', '待核对 ¥320', '已公告未到期 ¥1,640', '尚未公告 ¥3,000']); check(scope, '待核对排最前', (await page.$eval('main .row', flat)).startsWith('长江电力 8 月 17 日 派付 待核对')); check(scope, '全部 17 笔', await rows() === 17, await rows());
      const counts = []; for (const kind of [1, 2, 3]) { await tap(page, `ui:kind:${kind}`); counts.push(await rows()); } check(scope, '待收、已到账、预估各几笔', counts.join() === '3,10,4', counts.join());
    }),
    run('去年与清仓后到账', { query: 'sample=late-dividend', hash: 'dividends' }, async (page, scope) => {
      has(scope, '今年', await main(page), ['¥ 1,120 .00', '较去年 −6.7%', '宁沪高速 600377 · 已清仓 ¥280']);
      await tap(page, 'month:2025:8'); await tap(page, 'month:2025:7'); has(scope, '去年', await main(page), ['全年实收股息 · CNY ¥ 1,200 .00', '已公告未收 ¥200', '7 月 1 笔 ¥400', '宁沪高速 7 月 18 日 实收 已到账 ¥400'.replace('7 月 18 日', '2025 年 7 月 18 日')]);
      await tap(page, 'go:payouts'); has(scope, '台账跟着去年', await main(page), ['2025 年已到账 · CNY ¥ 1,200 .00', '待核对 ¥200', '兴业银行 2025 年 12 月 19 日 派付 待核对 ¥200']);
      // C3-01：去年和待收里都没有今年清仓后到账的 280，今年写在那一笔上
      lacks(scope, '去年台账', await main(page), ['280', '清仓后到账']); await tap(page, 'ui:kind:1'); lacks(scope, '去年待收', await main(page), ['280', '清仓后到账', '宁沪高速']); await tap(page, 'ui:kind:0');
      await back(page); await tap(page, 'month:2026:7'); await tap(page, 'go:payouts'); has(scope, '今年台账', await main(page), ['宁沪高速 8 月 12 日 实收 · 清仓后到账 已到账 ¥280']); await tap(page, 'ui:kind:1'); lacks(scope, '今年待收', await main(page), ['280', '清仓后到账']);
    }),
    run('没有去年的记录', { query: 'sample=cross-year', hash: 'dividends' }, async (page, scope) => { await tap(page, 'month:2025:1'); const text = await main(page); has(scope, '去年', text, ['全年实收股息 · CNY —', '2025 年没有派息记录']); lacks(scope, '去年', text.split('按公司查看')[0], ['实收股息 · CNY ¥']); }),
    run('空账本', { query: 'sample=empty', hash: 'dividends' }, async (page, scope) => { has(scope, '股息', await main(page), ['2026 年还没有派息记录']); await tap(page, 'go:holdings'); has(scope, '持仓', await main(page), ['还没有持仓']); })
  ]);
}

/* D1：公司资料库、公司档案、清仓与重买、返回原处。数字来自定稿与样本里的手算答案 */
async function companies(browser) {
  const flat = (node) => node.innerText.replace(/\s+/g, ' ');
  const main = (page) => page.$eval('main', flat); const layer = (page) => page.$eval('.layer[open]', flat); const top = (page) => page.$eval('.apphead', flat);
  const has = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 有「${part}」`, text.includes(part), text.slice(0, 160)));
  const lacks = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 没有「${part}」`, !text.includes(part)));
  const run = async (scope, options, steps) => { const page = await openPage(browser, options); try { await steps(page, scope); } catch (error) { check(scope, '走完', false, error.message.split('\n')[0]); } check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；')); await page.browserContext().close(); };
  const order = (page) => page.$$eval('main [data-a^="company:"]', (nodes) => nodes.map((node) => node.dataset.a.slice(8, 14)).join());
  const ranks = (page) => page.$$eval('main .ranked', (nodes) => nodes.map((node) => node.dataset.a.split(':')[1].slice(0, 6)).join());
  await Promise.all([
    run('公司档案', { hash: 'holdings' }, async (page, scope) => {
      await tap(page, 'company:600900.SH'); has(scope, '顶栏', await top(page), ['长江电力 600900 · 核心仓']);
      has(scope, '回报', await main(page), ['¥ 57,300 .00', '浮动盈亏 +¥7,700 +15.52%', '持有股数 2,000', '现价 ¥28.65', '每股成本 ¥24.80', '累计总回报 +¥7,940', '已实现盈亏 −¥480', '累计实收股息 +¥720', '当前股息率 2.93%', '成本股息率 3.39%', '年化股息 ¥1,680']); lacks(scope, '成本齐全时', await main(page), ['成本记录']);
      await tap(page, 'sheet:returnInfo'); has(scope, '总回报说明', await layer(page), ['浮动盈亏 +¥7,700.00', '合计 +¥7,940.00', '交易费用已计入']); await back(page);
      await tap(page, 'ui:tab:1'); has(scope, '股息', await main(page), ['累计到账 ¥720', '历年每股分红 元 / 股', '0.70 2022', '0.84 2025', '8 月 17 日 派付 待核对 ¥320', '2026 年实收 ¥720']);
      await tap(page, 'ui:tab:2'); has(scope, '交易', await main(page), ['2026 年记录 记交易', '卖出 8 月 6 日 · 500 股 × 23.84 +¥11,920', '2025 年记录 1 条', '首次买入 12 月 31 日 · 2,000 股 × 24.80 −¥49,600']);
      await tap(page, 'sheet:trade:tr_yangtze_sell'); has(scope, '单笔成交', await layer(page), ['卖出', '成交日期 8 月 6 日', '每股价格 ¥23.84', '已实现盈亏 −¥480.00']); lacks(scope, '本公司的弹层不再指向自己', await layer(page), ['公司档案']); await back(page);
      check(scope, '关弹层后还在交易记录', (await main(page)).includes('2025 年记录')); check(scope, '地址里没有代码', !/600900/.test(await page.evaluate(() => location.href)));
    }),
    run('清仓档案', { query: 'sample=late-dividend', hash: 'holdings' }, async (page, scope) => {
      await tap(page, 'company:600377.SH'); has(scope, '档案', await main(page), ['已清仓 · 持有期间总回报 ¥ 2,480 .00', '2024 年 4 月买入 · 2026 年 7 月 30 日清仓', '已实现盈亏 +¥1,800', '累计实收股息 ¥680', '其中清仓后 ¥280', '清仓后到账 8 月 12 日 · 登记 1,000 股 +¥280', '全部卖出 7 月 30 日 · 1,000 股 × 15.50 +¥15,500', '首次买入 4 月 3 日']);
      check(scope, '280 在记录里只出现一次', (await main(page)).split('+¥280').length === 2);
      await tap(page, 'sheet:payout:600377.SH|2026-07-20|0.28|CNY'); has(scope, '到账', await layer(page), ['到账日 8 月 12 日', '实收金额 ¥280.00', '除权日 7 月 20 日', '登记股数 1,000 股', '每股派息 0.28 元', '7 月 30 日清仓不影响领取', '计入 2026 年实收，也已算进总回报']); await back(page);
      await tap(page, 'sheet:returnInfo'); has(scope, '总回报', await layer(page), ['合计 +¥2,480.00', '¥280 是清仓后到账的，已经算在里面']);
    }),
    run('清仓后买回', { query: 'sample=rebought', hash: 'fundamentals' }, async (page, scope) => {
      check(scope, '一家一行', (await order(page)).split(',').filter((code) => code === '600377').length === 1, await order(page));
      await tap(page, 'company:600377.SH'); has(scope, '回报', await main(page), ['¥ 7,700 .00', '累计总回报 +¥2,180', '已实现盈亏 +¥1,800', '累计实收股息 +¥280']); await tap(page, 'ui:tab:2'); has(scope, '交易', await main(page), ['再次买入', '清仓后到账', '全部卖出', '首次买入']); await back(page);
      await tap(page, 'company:600900.SH'); has(scope, '部分成本', await main(page), ['200 股浮动盈亏 +¥770', '已知成本 ¥24.80', '已知回报 +¥1,610', '已知成本 200 / 1,000 股', '开始记账时已有的 800 股没有买入成本']); await back(page);
      await tap(page, 'company:00941.HK'); has(scope, '港股', await main(page), ['现价 ¥78.66', '现价 86.00 港元，按汇率 0.9146 折算', '每股成本 ¥77.84']); await tap(page, 'sheet:trade:tr_m1'); has(scope, '港股成交', await layer(page), ['每股价格 80.00 港元', '当时汇率 0.9146', '交易费用 ¥100', '现金变化 −¥36,684.00']); await back(page); await back(page);
      await tap(page, 'ui:tab:2'); has(scope, '已清仓', await main(page), ['兴业银行 601166 · 2026 年 5 月清仓 ¥200 实收股息']); await tap(page, 'company:601166.SH'); const text = await main(page); has(scope, '清仓缺成本', text, ['累计实收股息 ¥ 200 .00', '记账前已持有 · 2026 年 5 月 6 日清仓', '卖出收回 ¥10,500', '算不出总回报', '期初持仓']); lacks(scope, '清仓缺成本', text, ['—']);
      const returned = await back(page); check(scope, '返回仍在已清仓', returned.route === 'fundamentals' && (await main(page)).includes('兴业银行') && !(await main(page)).includes('长江电力'));
    }),
    run('资料库返回原处', { height: 420, hash: 'fundamentals' }, async (page, scope) => {
      const all = await order(page); check(scope, '全部公司按市值，没买过的在最后', all === '600036,600900,600938,600941,000333,601166,601006,000895,601398', all);
      await tap(page, 'ui:tab:1'); check(scope, '排行从高到低，没买过的也在', await ranks(page) === '601006,000895,601398,601166,600941,600036,000333,600938,600900', await ranks(page));
      await tap(page, 'ui:scope:2'); const kept = await ranks(page); check(scope, '只看打工仓', kept === '601006,000895,601166,600938', kept);
      const y = await scrollTo(page, 90); await tap(page, 'valuation:600938.SH'); await scrollTo(page, 80); const returned = await back(page);
      check(scope, '标签、仓位与位置都在', await ranks(page) === kept && returned.scroll === y && y > 0, `${y} → ${returned.scroll}`);
      await tap(page, 'ui:tab:0'); await tap(page, 'company:601166.SH'); check(scope, '另一家从自己的开头看起', (await at(page)).scroll === 0 && (await main(page)).includes('近期记录')); await back(page);
      await tap(page, 'company:600938.SH'); await page.reload(); await ready(page); check(scope, '刷新后仍是这家公司', (await at(page)).title === '中国海油'); await back(page);
      if (await page.$('[data-a="ui:scope:0"]')) await tap(page, 'ui:scope:0'); await tap(page, 'sheet:picker'); has(scope, '查找', await layer(page), ['长江电力 600900']);
    }),
    run('台账进出档案', { query: 'sample=late-dividend', hash: 'payouts' }, async (page, scope) => {
      await tap(page, 'ui:kind:2'); await tap(page, 'sheet:payout:600377.SH|2026-07-20|0.28|CNY'); await tap(page, 'company:600377.SH'); check(scope, '从到账进清仓档案', (await at(page)).title === '宁沪高速');
      await back(page); if ((await at(page)).sheet) await back(page); const text = await main(page); check(scope, '返回台账，筛选还在', (await at(page)).route === 'payouts' && await page.$eval('[data-a="ui:kind:2"]', (node) => node.getAttribute('aria-pressed') === 'true') && text.includes('清仓后到账'));
    })
  ]);
}

/* D2：企业经营、估值与分红、公司排行。数字来自样本，按手算核对 */
async function business(browser) {
  const flat = (node) => node.innerText.replace(/\s+/g, ' ');
  const main = (page) => page.$eval('main', flat); const layer = (page) => page.$eval('.layer[open]', flat);
  const has = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 有「${part}」`, text.includes(part), text.slice(0, 200)));
  const lacks = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 没有「${part}」`, !text.includes(part)));
  const run = async (scope, options, steps) => { const page = await openPage(browser, options); try { await steps(page, scope); } catch (error) { check(scope, '走完', false, error.message.split('\n')[0]); } check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；')); await page.browserContext().close(); };
  await Promise.all([
    run('企业经营', { hash: 'holdings' }, async (page, scope) => {
      await tap(page, 'company:600900.SH'); await tap(page, 'ui:tab:3');
      has(scope, '长江电力', await main(page), ['2025 年报 更多分析', '每股收益 ¥1.42', '静态市盈率 20.2 倍', '净资产收益率 16.10%', '资产负债率 52.60%', '自由现金流 ÷ 分红 2.3 倍', '分红占利润 59.20%', '2022 0.94 11.2% 74.5%', '0.84 2025', '2025 年每股分红同比 +7.69%', '2026 年中报 8 月 28 日 · 预计披露']);
      const open = await tap(page, 'valuation:600900.SH'); check(scope, '进估值页', open.route === 'valuation' && open.title === '估值与分红' && open.current === '持仓', JSON.stringify(open)); check(scope, '地址里没有代码', !/600900/.test(open.hash + open.search));
      has(scope, '估值', await main(page), ['¥28.65', '当前 2.93%，比过去 7 年平均低 0.41 个百分点', '2019 2021 2023 2025 现在', '市盈率 · 2025 年报 20.2 倍 有记录的 4 年', '2024 年最低 20.2 倍 2022 年最高 24.0 倍', '过去 7 年里有 2 年比现在低', '每股分红年均 · 2020 至 2025 年 +4.32%', '每股收益年均 · 2022 至 2025 年 +14.74%']);
      const spoken = await page.$eval('[data-trend]', async (node) => { const now = node.getAttribute('aria-valuetext'); node.focus(); node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); return [now, node.getAttribute('aria-valuetext'), node.querySelector('.tip').textContent]; });
      check(scope, '曲线逐年能看', spoken.join('|') === '现在　2.93%|2019 年　4.05%|2019 年　4.05%', spoken.join('|'));
      await tap(page, 'sheet:valuationInfo'); has(scope, '说明', await layer(page), ['现价除以 2025 年报的每股收益', '满 5 年才比较高低', '更新于 8 月 15 日']); await back(page);
      await tap(page, 'sheet:picker'); lacks(scope, '切换公司', await layer(page), ['美的集团']); const moved = await tap(page, 'valuation:600036.SH'); check(scope, '换公司仍在估值页', moved.route === 'valuation' && !moved.sheet && moved.scroll === 0, JSON.stringify(moved));
      has(scope, '同行', await main(page), ['招商银行 600036 · 切换公司', '工商银行 601398 5.00% 市盈率 6.3', '兴业银行 601166 · 持有 4.91% 市盈率 6.1', '招商银行 600036 · 当前']);
      await page.reload(); await ready(page); has(scope, '刷新后', await main(page), ['招商银行 600036 · 切换公司']);
      await tap(page, 'ranking'); check(scope, '去排行', (await at(page)).route === 'fundamentals' && await page.$eval('[data-a="ui:tab:1"]', (node) => node.getAttribute('aria-pressed') === 'true')); has(scope, '股息率', await main(page), ['双汇发展 5.19% 分红超过利润', '工商银行 5.00% 未持有']);
      await tap(page, 'ui:measure:1'); has(scope, '市盈率', await main(page), ['1 兴业银行 601166 6.1 倍 2025 年报', '持有的公司里有 2 家亏损或没有年报']); await tap(page, 'ui:measure:2'); has(scope, '收益率', await main(page), ['1 双汇发展 23.60% 2025 年报']);
      const returned = await back(page); check(scope, '返回估值页', returned.route === 'valuation' && (await main(page)).includes('招商银行'));
    }),
    run('没买过的公司', { hash: 'fundamentals' }, async (page, scope) => {
      has(scope, '资料库', await main(page), ['未持有 1 家', '工商银行 601398 5.00% 股息率']); await tap(page, 'company:601398.SH'); has(scope, '档案', await main(page), ['现价 · CNY ¥ 6 .20', '股息率 5.00%', '市盈率 6.3 倍', '2025 年报']); has(scope, '顶栏', await page.$eval('.apphead', flat), ['601398 · 未持有']); lacks(scope, '档案', await main(page), ['我的回报', '持有股数', '自由现金流']);
    }),
    run('资料不全', { query: 'sample=thin', hash: 'holdings' }, async (page, scope) => {
      const visit = async (symbol) => { await page.evaluate(() => { location.hash = 'holdings'; }); await settle(page); await tap(page, `company:${symbol}`); await tap(page, 'ui:tab:3'); return main(page); };
      const fund = await visit('510500.SH'); has(scope, '基金', fund, ['0.13 2025']); lacks(scope, '基金', fund.split('企业经营')[1], ['年报', '市盈率', '—']);
      has(scope, '亏损', await visit('00656.HK'), ['静态市盈率 亏损', '现在的股息率不一定能延续']); has(scope, '美元报表', await visit('00992.HK'), ['0.166 美元', '静态市盈率 11.6 倍', '中期业绩 8 月 20 日 · 已披露']);
      await visit('02020.HK'); await tap(page, 'valuation:02020.HK'); const young = await main(page); has(scope, '年头短', young, ['有记录的 3 年', '有记录的 4 年']); lacks(scope, '年头短', young, ['比现在低', '年都高', '年都低', '—']);
      await visit('00003.HK'); await tap(page, 'valuation:00003.HK'); has(scope, '特别股息', await main(page), ['当前 4.00%', '另有特别股息，计入后是 14.00%']);
      await page.evaluate(() => { location.hash = 'reports'; }); await settle(page); has(scope, '财报日程', await main(page), ['约 2027 年 4 月 28 日', '按去年日期推算']);
    }),
    run('清仓后仍可看经营', { query: 'sample=rebought', hash: 'fundamentals' }, async (page, scope) => {
      // D1-01：总回报算不出来，收款明细就不说已经算进去
      await tap(page, 'ui:tab:2'); await tap(page, 'company:601166.SH'); await page.evaluate(() => document.querySelector('main [data-a^="sheet:payout:"]').click()); await settle(page); const paid = await layer(page); has(scope, '收款', paid, ['¥200.00', '已计入 2026 年实收股息']); lacks(scope, '收款', paid, ['总回报']);
    })
  ]);
}

/* 数据详情、各页不重复提醒、自动重取，以及 D2-01 的回归 */
async function dataPage(browser) {
  const flat = (node) => node.innerText.replace(/\s+/g, ' ');
  const main = (page) => page.$eval('main', flat); const layer = (page) => page.$eval('.layer[open]', flat);
  const has = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 有「${part}」`, text.includes(part), text.slice(0, 260)));
  const lacks = (scope, what, text, parts) => parts.forEach((part) => check(scope, `${what} 没有「${part}」`, !text.includes(part)));
  const run = async (scope, options, steps) => { const page = await openPage(browser, options); try { await steps(page, scope); } catch (error) { check(scope, '走完', false, error.message.split('\n')[0]); } check(scope, '没有脚本错误', page.problems.length === 0, page.problems.join('；')); await page.browserContext().close(); };
  const LEAD = { normal: '行情已更新', gaps: '601398.SH 暂无报价', offline: '这次没有取到行情', late: '行情停在 8 月 1 日', ahead: '行情日期有误', partial: '兴业银行用的是上次报价', 'mixed-days': '行情已更新', empty: '还没有持仓' };
  const { SAMPLES } = await import('../../tests/fixtures/v3/samples.mjs');
  await Promise.all([
    ...Object.entries(LEAD).map(([sample, lead]) => run(`数据 ${sample}`, { query: `sample=${sample}` }, async (page, scope) => {
      const shown = await page.$$eval('main .notice', (nodes) => nodes.length); const quiet = ['normal', 'mixed-days', 'empty'].includes(sample); const { market, fundamentals } = SAMPLES.find((item) => item.id === sample); const answer = Object.keys(market?.quotes || {}).length && fundamentals ? '已经是最近一次的数据' : '没有取到，联网后会自动再试';
      check(scope, '总览最多一句', shown === (quiet ? 0 : 1), shown);
      if (!quiet) { const open = await tap(page, 'go:data'); check(scope, '点这一句进数据详情', open.route === 'data' && open.title === '数据详情' && open.current === '总览', JSON.stringify(open)); } else { await page.evaluate(() => { location.hash = 'data'; }); await settle(page); }
      const text = await main(page); has(scope, '开头', text, [lead]); lacks(scope, '不含金额', text, ['¥', 'NaN', 'undefined']);
      const buttons = await page.$$eval('main .primary', (nodes) => nodes.map((node) => node.dataset.a)); check(scope, '能做的事', buttons.join() === (sample === 'empty' ? 'go:add' : quiet ? '' : 'reload'), buttons.join());
      if (!quiet) { await page.evaluate(() => document.querySelector('[data-a=reload]').click()); await wait(150); await settle(page); check(scope, '重新获取有回应', (await page.$eval('.toast', (node) => node.innerText)) === answer, answer); check(scope, '仍在这一页', (await at(page)).route === 'data'); }
      for (const route of ['holdings', 'allocation', 'track']) { await page.evaluate((name) => { location.hash = name; }, route); await settle(page); lacks(scope, route, await main(page), ['未更新', '旧报价', '日期有误', '暂无报价，']); }
    })),
    run('数据 明细', { query: 'sample=partial', hash: 'data' }, async (page, scope) => {
      has(scope, '明细', await main(page), ['股票报价 8 只 · 最近成交 8 月 18 日 8 月 18 日 15:00 更新', '兴业银行 报价停在 8 月 14 日 旧报价', '买入成本 8 只都有完整成本', '大秦铁路沿用上次取到的', '收录 6 / 8 只', '股息变动 公司资料库']);
      check(scope, '进公司', (await tap(page, 'company:601166.SH')).route === 'company'); check(scope, '返回', (await back(page)).route === 'data');
      await tap(page, 'mask'); lacks(scope, '隐藏后', await main(page), ['%']);
    }),
    run('数据 对不上的记录', { query: 'sample=revised', hash: 'data' }, async (page, scope) => {
      has(scope, '一行', await main(page), ['收益与记录的差额', '处对不上，不影响净资产']); const action = await page.$eval('[data-a^="sheet:change:"]', (node) => node.dataset.a); await tap(page, action);
      has(scope, '原因', await layer(page), ['请核对', '现金比流水算出来的少 ¥500']); const closed = await back(page); check(scope, '关掉仍在', closed.route === 'data' && !closed.sheet);
    }),
    run('数据 缺成本', { query: 'sample=missing-cost', hash: 'data' }, async (page, scope) => { lacks(scope, '数据', await main(page), ['¥', '1,000']); await tap(page, 'go:costs'); has(scope, '补录成本', await main(page), ['知道几只填几只', '长江电力', '1,000 股']); await tap(page, 'mask'); lacks(scope, '隐藏后', await main(page), ['¥', '1,000']); }),
    run('D3-03 交易日不同', { query: 'sample=mixed-days' }, async (page, scope) => {
      const text = await main(page); has(scope, '总览', text, ['各市场最近交易日涨跌 +¥307.30']); lacks(scope, '总览', text, ['今日股票涨跌', '8 月 17 日']);
      await tap(page, 'go:allocation'); has(scope, '资产构成', await main(page), ['最近行情', '各市场最近交易日涨跌 +¥307.30']);
      await tap(page, 'go:data'); has(scope, '数据详情', await main(page), ['行情已更新', '最近交易日 A 股 8 月 18 日 · 港股 8 月 17 日']);
    }),
    // 第一次取回空行情；行情没取到、日程又一直卡着。都不用动手
    ...['空行情', '日程卡住'].map(async (kind) => {
      const scope = `D3-01 ${kind}`; const context = await browser.createBrowserContext(); const page = await context.newPage(); page.setDefaultTimeout(6000);
      let broken = true; const hits = {}; const normal = SAMPLES.find((item) => item.id === 'normal'); const stamp = new Date().toISOString(); const { sampleRaw } = await import('../../tests/fixtures/v3/samples.mjs');
      const files = { '/data/market.json': { ...normal.market, updatedAt: stamp }, '/data/report_calendar.json': { ...normal.reports, updatedAt: stamp }, '/data/fundamentals.json': normal.fundamentals };
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const { pathname } = new URL(request.url()); const body = files[pathname]; if (!body) return void request.continue();
        hits[pathname] = (hits[pathname] || 0) + 1; const send = (data) => void request.respond({ contentType: 'application/json', body: JSON.stringify(data) });
        if (kind === '日程卡住' && pathname === '/data/report_calendar.json') return;
        if (broken && pathname === '/data/market.json') return kind === '空行情' ? send({ ok: true, updatedAt: stamp, quotes: {} }) : void request.respond({ status: 503, body: '' });
        send(body);
      });
      await page.evaluateOnNewDocument((raw) => { try { localStorage.setItem('bopup-ledger-web-state', raw); } catch { /* 隔离后不能写 */ } }, sampleRaw(normal));
      await page.goto(`${origin}/v3.html#data`, { waitUntil: 'domcontentloaded' }); await ready(page); check(scope, '先照样打开', /暂无报价/.test(await main(page)), (await main(page)).slice(0, 80));
      broken = false; await page.waitForFunction(() => !/暂无报价/.test(document.querySelector('main').innerText), { timeout: 9000 }).catch(() => {});
      lacks(scope, '到点自己补上', await main(page), ['暂无报价']); check(scope, '行情只多取一次', hits['/data/market.json'] === 2, JSON.stringify(hits));
      check(scope, '卡住的不重复请求', hits['/data/report_calendar.json'] === 1, JSON.stringify(hits)); check(scope, '原账没动', await page.evaluate(() => window.__v3Isolation.isUntouched())); await context.close();
    }).map((job, index) => job.catch((error) => check(`D3-01 ${index}`, '走完', false, error.message.split('\n')[0]))),
    // 断网打开，联网后不用动手就换上
    (async () => {
      const scope = '数据 自动重取'; const context = await browser.createBrowserContext(); const page = await context.newPage(); page.setDefaultTimeout(6000);
      let down = true; const files = await import('../../tests/fixtures/v3/samples.mjs'); const normal = files.SAMPLES.find((item) => item.id === 'normal'); const stamp = new Date().toISOString();
      await page.setRequestInterception(true);
      page.on('request', (request) => { const { pathname } = new URL(request.url()); const body = { '/data/market.json': { ...normal.market, updatedAt: stamp }, '/data/report_calendar.json': { ...normal.reports, updatedAt: stamp }, '/data/fundamentals.json': normal.fundamentals }[pathname]; if (!body) request.continue(); else if (down) request.abort(); else request.respond({ contentType: 'application/json', body: JSON.stringify(body) }); });
      await page.evaluateOnNewDocument((raw) => { try { localStorage.setItem('bopup-ledger-web-state', raw); } catch { /* 隔离后不能写 */ } }, files.sampleRaw(normal));
      await page.goto(`${origin}/v3.html#data`); await ready(page); check(scope, '断网时照样打开', /暂无报价/.test(await main(page)), (await main(page)).slice(0, 80));
      await page.evaluate(() => document.querySelector('[data-a=reload]').click()); await wait(150); check(scope, '仍断网时说清楚', /联网后会自动再试/.test(await page.$eval('.toast', (node) => node.innerText)));
      down = false; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await wait(300); await settle(page);
      has(scope, '恢复后', await main(page), ['行情已更新']); check(scope, '仍在这一页', (await at(page)).route === 'data'); check(scope, '原账没动', await page.evaluate(() => window.__v3Isolation.isUntouched())); await context.close();
    })().catch((error) => check('数据 自动重取', '走完', false, error.message.split('\n')[0])),
    run('D2-01 排行直达', { hash: 'fundamentals' }, async (page, scope) => {
      await tap(page, 'ui:tab:1'); await tap(page, 'ui:measure:2'); await tap(page, 'ui:scope:2'); await scrollTo(page, 40); const before = [await main(page), await page.evaluate(() => Math.round(scrollY))];
      const open = await tap(page, 'business:000895.SZ'); check(scope, '一次到企业经营', open.route === 'company' && open.scroll === 0, JSON.stringify(open)); has(scope, '同一个数', await main(page), ['净资产收益率 23.60%', '2025 年报']);
      const returned = await back(page); check(scope, '返回原排行、筛选与位置', await main(page) === before[0] && returned.scroll === before[1], `${returned.scroll}/${before[1]}`);
      await tap(page, 'ui:scope:0'); await tap(page, 'business:601398.SH'); has(scope, '没买过的公司', await main(page), ['净资产收益率', '2025 年报']);
    }),
    run('D2-01 清仓公司', { query: 'sample=rebought', hash: 'fundamentals' }, async (page, scope) => {
      await tap(page, 'ui:tab:1'); await tap(page, 'ui:measure:2'); const target = await page.$$eval('[data-a^="business:"]', (nodes) => nodes.map((node) => node.dataset.a).find((name) => name === 'business:601166.SH'));
      if (!target) return; await tap(page, target); has(scope, '企业经营', await main(page), ['净资产收益率']);
    })
  ]);
}

/* 刘海、底部横条和侧边系统栏 */
async function safeArea(browser) {
  const scope = '安全区';
  const page = await openPage(browser, { width: 626, height: 890 });
  const cdp = await page.createCDPSession();
  const insets = { top: 47, bottom: 34, left: 20, right: 60 };
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets }); await settle(page);
  const box = await page.evaluate(() => { const at = (selector) => document.querySelector(selector).getBoundingClientRect(); const all = (selector) => [...document.querySelectorAll(selector)].map((node) => node.getBoundingClientRect()); return { title: at('.apphead h1').top, left: Math.min(...all('main .row, main .money, .apphead h1').map((item) => item.left)), right: Math.max(...all('main .row, .apphead button, .footnav button').map((item) => item.right)), nav: Math.max(...all('.footnav button').map((item) => item.bottom)) }; });
  check(scope, '四边都让开', box.title >= insets.top && box.left >= insets.left && box.right <= 626 - insets.right && box.nav <= 890 - insets.bottom, JSON.stringify(box));
  await page.evaluate(() => { location.hash = 'gallery'; }); await settle(page); await tap(page, 'sheet:sample');
  const sheet = await page.evaluate(() => ({ bottom: document.querySelector('.layer .primary').getBoundingClientRect().bottom, right: document.querySelector('.layer [data-a=close]').getBoundingClientRect().right }));
  check(scope, '弹层按钮让开', sheet.bottom <= 890 - insets.bottom && sheet.right <= 626 - insets.right + 11, JSON.stringify(sheet));
  await page.browserContext().close();
}

async function shots(browser) {
  await mkdir(`${OUT}/E2外壳截图`, { recursive: true });
  const LIST = [
    ['17-数据详情', 'normal', 'data', [], 390, 1500], ['缺报价', 'gaps', 'data', [], 390, 1200], ['报价没取全', 'partial', 'data', [], 390, 1500], ['没取到行情', 'offline', 'data'], ['行情停更', 'late', 'data'], ['空账本', 'empty', 'data'],
    ['总览-缺报价', 'gaps', ''], ['总览-行情停更', 'late', ''], ['总览-空账本', 'empty', ''], ['资产构成', 'normal', 'allocation'], ['补录成本', 'missing-cost', 'data', ['go:costs']], ['隐藏金额', 'partial', 'data', ['mask'], 390, 1500],
    ['D3-03-总览', 'mixed-days', ''], ['D3-03-数据详情', 'mixed-days', 'data'], ['D2-01-排行直达', 'normal', 'fundamentals', ['ui:tab:1', 'ui:measure:2', 'business:000895.SZ']], ['外屏-数据详情', 'partial', 'data', [], 382, 580], ['内屏-数据详情', 'partial', 'data', [], 626, 890], ['小屏-数据详情', 'partial', 'data', [], 320, 640]
  ];
  await Promise.all(['light', 'dark'].map(async (scheme) => { for (const [name, sample, hash, steps = [], width, height] of LIST) {
    const page = await openPage(browser, { scheme, query: `sample=${sample}`, hash, ...(width ? { width, height } : {}) });
    for (const step of steps) await tap(page, step);
    await page.screenshot({ path: `${OUT}/E2外壳截图/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); await page.browserContext().close();
  } }));
}

const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-shell-'));
let server; let browser;
const groups = { 导航: navigation, 尺寸: sizes, 键盘: keyboard, 折叠: folding, 阅读位置: readingPlace, 遮罩: masking, 总览: overview, 持仓股息: portfolio, 公司: companies, 经营: business, 数据: dataPage, 安全区: safeArea };
const evidence = {};
const only = String(args.only || '').split(/[,，]/).filter(Boolean);
const unknown = only.filter((name) => !groups[name]);
if (unknown.length) { console.error(`没有这一组：${unknown.join('、')}。可选：${Object.keys(groups).join('、')}`); process.exit(2); }
try {
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } });
  server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5295, strictPort: false } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await openBrowser();
  for (const [name, run] of Object.entries(groups)) {
    if (only.length && !only.includes(name)) continue;
    const from = count; const failed = problems.length; const started = Date.now();
    await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0]));
    evidence[name] = { 检查: count - from, 问题: problems.length - failed };
    console.log(`${name}：${count - from} 项，问题 ${problems.length - failed}，${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  }
  if (args.shots) { await shots(browser); console.log(`截图已写入 ${OUT}/E2外壳截图`); }
  if (args.write && !only.length) { await mkdir(OUT, { recursive: true }); await writeFile(`${OUT}/H2-外壳证据.json`, `${JSON.stringify({ 说明: '无头浏览器与脱敏样本，键盘为模拟。', 屏幕: SCREENS.map(([name, width, height, left]) => ({ name, width, height, 键盘弹出后可视高度: left })), 分组: evidence, 问题: problems }, null, 2)}\n`); }
} finally {
  await browser?.close(); await server?.close();
  await rm(temp, { recursive: true, force: true });
}
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.slice(0, 60).join('\n')}` : `\n全部通过，共 ${count} 项`);
process.exit(problems.length ? 1 : 0);
