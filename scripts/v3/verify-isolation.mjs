#!/usr/bin/env node
/* B1，C1 起扩到两套界面。
   在临时浏览器里植入合成旧账与假凭据，走完启动、切页、刷新、尝试写入、退出，
   用浏览器调试协议监测真实存储与网络，最后逐字节比对。不采信页面自己报的数。
   同一套监测再跑一遍旧版作负对照：旧版应当被测到写入，否则说明监测失灵。
   所有非本机请求都会被中止，即使隔离失效也不会真的发出去。
   连续打开和 V3 外壳分别在年末、元旦两天各走一遍，结果不随运行当天变化。
   选项：--only=年末,元旦,其余 只跑一部分；--write 更新证据文件；--shots 更新截图 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, createServer, preview } from 'vite';
import { RAW_SAMPLES, SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { STORAGE_KEY, GITHUB_TOKEN_STORAGE_KEY, PAGE_KEYS } from '../../src/constants.js';
import { writeExchange } from '../../src/storage/exchange.js';
import { upgradeSnapshot } from '../../src/storage/snapshot.js';
import { openBrowser, parseArgs } from './browser.mjs';

const OUT = 'docs/V3交付/H批';
const args = parseArgs();
const PARTS = ['年末', '元旦', '其余'];
const only = args.only === undefined ? PARTS : String(args.only).split(',');
if (only.some((name) => !PARTS.includes(name))) throw new Error(`--only 只能是 ${PARTS.join('、')}`);
if (args.write && only.length < PARTS.length) throw new Error('只跑一部分时不能更新证据');
const ledgerRaw = sampleRaw(SAMPLES.find((item) => item.id === 'normal'));
const PLANTED = {
  [STORAGE_KEY]: ledgerRaw,
  [GITHUB_TOKEN_STORAGE_KEY]: 'synthetic-token-not-real',
  'bopup-fundamentals-cache-v1': '{"companies":{},"updatedAt":"synthetic"}',
  'unrelated-key': '原样保留'
};
const problems = [];
const check = (scope, name, passed, detail = '') => { if (!passed) problems.push(`${scope}：${name}${detail ? `（${detail}）` : ''}`); return passed; };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* 年末和元旦，北京时间中午。样例的记录都在 2026 年：
   年末那天“今年”里有走势，还没有可归档的年份；元旦那天“今年”是空的，2026 年刚好归档 */
const DAYS = {
  年末: { now: '2026-12-31T04:00:00.000Z', today: '2026-12-31', trends: [false, false, false, true], archives: [] },
  元旦: {
    now: '2027-01-01T04:00:00.000Z', today: '2027-01-01', trends: [false, false, false, false],
    archives: [{ year: 2026, netInflowCny: 50000, archivedAt: '2027-01-01T04:00:00.000Z' }]
  }
};
/* 页面里的时间从这一刻开始走。连续打开那组停住不走，归档时间才能逐字比较，不用从比较里拿掉；
   外壳要走时，界面里有按毫秒判断的误触保护 */
const setClock = (now, frozen) => {
  const Real = Date; const at = Real.parse(now); const start = Real.now();
  const read = () => (frozen ? at : at + Real.now() - start);
  window.Date = class extends Real { constructor(...given) { super(...(given.length ? given : [read()])); } static now() { return read(); } };
};

/* 一个受监测的页面。给了 day 就从那一天开始 */
async function openMonitored(browser, origin, day, frozen = false) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  if (day) await page.evaluateOnNewDocument(setClock, day.now, frozen);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const seen = { storageCalls: [], storageEvents: [], external: [], writes: [], errors: [], paths: [] };
  // 同值回写不会触发存储事件，所以调用本身也要记
  await page.exposeFunction('__reportStorageCall', (name) => { seen.storageCalls.push(name); });
  await page.evaluateOnNewDocument(() => {
    ['setItem', 'removeItem', 'clear'].forEach((name) => {
      const native = Storage.prototype[name];
      Storage.prototype[name] = function (...args) { window.__reportStorageCall(name); return native.apply(this, args); };
    });
  });
  const cdp = await page.createCDPSession();
  await cdp.send('DOMStorage.enable');
  ['domStorageItemAdded', 'domStorageItemUpdated', 'domStorageItemRemoved', 'domStorageItemsCleared']
    .forEach((name) => cdp.on(`DOMStorage.${name}`, (event) => seen.storageEvents.push(`${name} ${event.key || ''}`.trim())));
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new URL(request.url());
    const label = `${request.method()} ${url.origin}${url.pathname.split('=')[0]}`;
    const local = url.origin === origin || ['data:', 'blob:'].includes(url.protocol);
    if (local) seen.paths.push(url.pathname);
    if (!local) seen.external.push(label);
    if (local && request.method() !== 'GET') seen.writes.push(label);
    if (local) request.continue(); else request.abort();
  });
  page.on('pageerror', (error) => seen.errors.push(error.message));
  // 当前这一页已经收完的文件，换页就清空
  const arrived = new Set();
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) arrived.clear(); });
  page.on('requestfinished', (request) => arrived.add(new URL(request.url()).pathname));
  return { page, seen, arrived, reset: () => Object.values(seen).forEach((list) => { list.length = 0; }) };
}

/* 纯数据页：同源，但没有任何脚本，用来植入与核对 */
const blank = (origin) => `${origin}/config.json`;
const dump = (page) => page.evaluate(() => JSON.stringify([localStorage, sessionStorage].map((store) => Object.keys(store).sort().map((key) => [key, store.getItem(key)]))));
async function plant(monitor, origin, entries) {
  await monitor.page.goto(blank(origin));
  await monitor.page.evaluate((items) => {
    localStorage.clear(); sessionStorage.clear();
    Object.entries(items).forEach(([key, value]) => localStorage.setItem(key, value));
    sessionStorage.setItem('synthetic-session', '1');
  }, entries);
  // 事件经调试协议异步送达，机器忙时会晚到。收齐植入的每一条再往下走，既不误报漏测，也不把它们算到后面
  const planted = Object.keys(entries).length + 1;
  for (let waited = 0; monitor.seen.storageEvents.length < planted && waited < 5000; waited += 50) await wait(50);
  await wait(100);
  const detected = monitor.seen.storageEvents.length;
  const before = await dump(monitor.page);
  monitor.reset();
  return { before, detected };
}
const ready = (page, value = 'ready') => page.waitForFunction((expected) => document.documentElement.dataset.v3 === expected, { timeout: 10000 }, value)
  .catch(() => { throw new Error(`页面没有进入 ${value} 状态：${page.url()}`); });
const shell = (page, text) => page.evaluate((label) => [...document.querySelector('#v3Preview').shadowRoot.querySelectorAll('button')].find((node) => node.textContent.includes(label))?.click(), text);

async function endPreview(page) {
  await shell(page, '只读预览'); await shell(page, '结束预览');
  await page.waitForFunction(() => document.querySelector('#v3Preview')?.shadowRoot.querySelector('.page h1')?.textContent === '预览已结束');
}

/* 预览端口上除只读入口外没有别的网页。每个地址都带着旧账打开，再刷新、后退、前进 */
async function walkAddresses(scope, origin) {
  const browser = await openBrowser();
  try {
    const monitor = await openMonitored(browser, origin);
    const { page, seen } = monitor;
    const { before } = await plant(monitor, origin, PLANTED);
    const result = {};
    const look = () => page.evaluate(() => ({ preview: Boolean(document.querySelector('#v3Preview')), legacy: Boolean(document.querySelector('[data-page-view]')), type: document.contentType }));
    const verdict = async (path, step) => {
      const { preview: inPreview, legacy, type } = await look();
      const outcome = inPreview ? '只读入口' : type === 'text/plain' && !legacy ? '拒绝' : `其它（${type}）`;
      check(scope, `${path} ${step}`, outcome === '只读入口' || outcome === '拒绝', outcome);
      return outcome;
    };
    const settle = async () => { if (page.url().startsWith(`${origin}/v3.html`)) await ready(page); else await wait(120); };
    for (const path of ['/', '/index.html', '/index.html?raw', '/home', '/holdings', '/unknown/deep/link', '/index', '/INDEX.HTML', '/%69ndex.html', '//index.html', '/designs/bebop-v3-complete/index.html']) {
      await page.goto(`${origin}${path}`); await settle();
      result[path] = await verdict(path, '打开');
      await page.reload(); await settle(); await verdict(path, '刷新');
    }
    // 只读入口 → 不认识的地址 → 后退 → 前进
    await page.goto(`${origin}/v3.html`); await ready(page);
    await page.goto(`${origin}/home`); await wait(120);
    await page.goBack(); await ready(page); result.后退 = await verdict('/v3.html', '后退');
    await page.goForward(); await wait(200); result.前进 = await verdict('/home', '前进');
    const calls = seen.storageCalls.length; const events = seen.storageEvents.length; const external = seen.external.length;
    await page.goto(blank(origin));
    const same = (await dump(page)) === before;
    check(scope, '真实存储写入为零', calls === 0 && events === 0, `调用 ${calls}，事件 ${events}`);
    check(scope, '外部请求为零', external === 0, seen.external.join('；'));
    check(scope, '前后内容逐字节一致', same);
    return { 地址: result, 真实存储写入调用: calls, 真实存储写入: events, 外部请求: external, 前后一致: same };
  } finally { await browser.close(); }
}

/* 连续打开：结束后再开一份，必须与新开页面直接打开完全相同 */
async function walkReopen(scope, origin, day) {
  const browser = await openBrowser();
  try {
    const monitor = await openMonitored(browser, origin, day, true);
    const { page, seen } = monitor;
    const { before } = await plant(monitor, origin, PLANTED);
    const pick = async (id) => {
      const file = join(temp, `${scope}-${id}.json`);
      await writeFile(file, sampleRaw(SAMPLES.find((item) => item.id === id)));
      const input = await page.evaluateHandle(() => document.querySelector('#v3Preview').shadowRoot.querySelector('input[type=file]'));
      await input.uploadFile(file);
      await ready(page);
    };
    const start = async (query, state) => { await page.goto(blank(origin)); await page.goto(`${origin}/v3.html?ui=legacy&${query}`); await ready(page, state); };
    // 看得见的内容、内存里的账本、日期、行情、弹窗数量，再点一次遮罩确认监听只装了一份
    const observe = async () => {
      await page.waitForFunction(() => document.querySelector('#homeHero')?.innerText.includes('¥') && window.__v3Isolation.log.publicReads >= 2);
      // publicReads 在请求发出时就加一，电脑忙时结果会晚到。等这一页的行情真正收完，再留时间给页面换上
      for (let waited = 0; !monitor.arrived.has('/data/market.json') && waited < 10000; waited += 50) await wait(50);
      await wait(700);
      return page.evaluate((key) => {
        const ledger = JSON.parse(localStorage.getItem(key));
        const amounts = ledger.showAmounts;
        document.querySelector('#privacyButton').click();
        const toggled = JSON.parse(localStorage.getItem(key)).showAmounts !== amounts;
        document.querySelector('#privacyButton').click();
        const { lastUpdatedAt, ...stable } = ledger;
        return JSON.stringify({
          home: document.querySelector('[data-page-view="home"]').innerText, active: document.body.dataset.activePage, stable, toggled,
          dialogs: document.querySelector('#v3Preview').shadowRoot.querySelectorAll('dialog').length, today: new Date().toLocaleDateString('sv-SE'),
          stubs: window.__v3Isolation.log.servedStubs
        });
      }, STORAGE_KEY);
    };
    await start('pick', 'pick'); await pick('all-cash');
    const fresh = await observe();
    check(scope, '直接打开有内容', JSON.parse(fresh).home.includes('50,000') && JSON.parse(fresh).toggled, JSON.parse(fresh).home.slice(0, 60));
    const opened = JSON.parse(fresh);
    check(scope, '停在指定的日期', opened.today === day.today, opened.today);
    const archives = opened.stable.yearlyArchives.map(({ year, netInflowCny, archivedAt }) => ({ year, netInflowCny, archivedAt }));
    check(scope, '该归档的年份和金额正确', JSON.stringify(archives) === JSON.stringify(day.archives), JSON.stringify(opened.stable.yearlyArchives));
    const compare = async (name) => { const again = await observe(); check(scope, `${name}，与新开一致`, again === fresh, `${JSON.parse(again).home.slice(0, 50)}`); result[name] = again === fresh ? '一致' : '不一致'; };
    const result = { 日期: opened.today, 归档年份: archives.map((item) => item.year) };

    await start('pick', 'pick'); await pick('normal'); await endPreview(page); await pick('all-cash'); await compare('文件到文件');
    await start('sample=cross-year', 'ready'); await endPreview(page); await pick('all-cash'); await compare('示例到文件');
    await start('sample=damaged', 'damaged'); await pick('all-cash'); await compare('异常示例到文件');
    await start('pick', 'pick'); await pick('normal'); await page.evaluate(() => { location.hash = 'holdings'; }); await wait(200);
    await endPreview(page); await page.goBack(); await ready(page, 'pick');
    check(scope, '退出后返回不接着用已结束的账本', await page.evaluate(() => !document.querySelector('[data-page-view]')));
    await start('pick', 'pick'); await pick('all-cash'); await compare('退出并返回后重新打开');

    const calls = seen.storageCalls.length; const events = seen.storageEvents.length;
    check(scope, '没有脚本错误', seen.errors.length === 0, seen.errors.join('；'));
    check(scope, '外部请求为零', seen.external.length === 0, seen.external.join('；'));
    await page.goto(blank(origin));
    const same = (await dump(page)) === before;
    check(scope, '真实存储写入为零且原账不变', calls === 0 && events === 0 && same, `调用 ${calls}，事件 ${events}`);
    return { ...result, 真实存储写入调用: calls, 真实存储写入: events, 前后一致: same };
  } finally { await browser.close(); }
}

async function walkIsolated(scope, origin) {
  const browser = await openBrowser();
  try {
    const monitor = await openMonitored(browser, origin);
    const { page, seen } = monitor;
    const { before, detected } = await plant(monitor, origin, PLANTED);
    check(scope, '监测能看到植入写入', detected >= 4, `${detected} 次`);

    await page.goto(`${origin}/index.html`);
    check(scope, '旧版首页地址被转到只读入口', page.url().startsWith(`${origin}/v3.html`), page.url());
    await ready(page);
    await page.goto(`${origin}/v3.html?ui=legacy`); await ready(page);
    const steps = ['启动'];

    for (const key of PAGE_KEYS) {
      await page.evaluate((name) => { location.hash = name; }, key);
      await page.waitForFunction((name) => document.querySelector(`[data-page-view="${name}"]`)?.hidden === false, { timeout: 5000 }, key);
      const length = await page.$eval(`[data-page-view="${key}"]`, (node) => node.innerText.trim().length);
      check(scope, `页面 ${key} 有内容`, length > 10, `${length} 字`);
    }
    steps.push('切换七页');
    await page.goBack(); await page.goForward(); steps.push('后退前进');
    await page.reload(); await ready(page); steps.push('刷新');

    await page.evaluate(() => { location.hash = 'home'; });
    await page.waitForFunction(() => document.querySelector('[data-page-view="home"]')?.hidden === false);
    await page.evaluate(() => document.querySelector('#privacyButton').click());
    await page.evaluate(() => document.querySelector('#exportButton').click());
    steps.push('切换遮罩', '点同步');

    // 打开出入金弹层，分别用按钮和回车尝试保存
    const flowsBefore = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).cashFlows.length, STORAGE_KEY);
    await page.evaluate(() => document.querySelector('#quickAddButton').click());
    await page.waitForSelector('[data-modal-action="open-cash-flow"]');
    await page.evaluate(() => document.querySelector('[data-modal-action="open-cash-flow"]').click());
    await page.waitForSelector('#modalRoot input');
    await page.evaluate(() => { document.querySelectorAll('#modalRoot input').forEach((node) => { if (/amount/i.test(node.id)) node.value = '123'; }); });
    await page.focus('#modalRoot input'); await page.keyboard.press('Enter');
    await page.evaluate(() => document.querySelector('#modalRoot [data-modal-action="save"]').click());
    const flowsAfter = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).cashFlows.length, STORAGE_KEY);
    check(scope, '弹层保存被拦下，内存副本也没有新增', flowsBefore === flowsAfter, `${flowsBefore} → ${flowsAfter}`);
    steps.push('弹层回车与保存');

    // 绕过界面，直接从页面脚本里尝试各种出口
    const attacks = await page.evaluate(async () => {
      const result = {};
      const attempt = async (name, task) => { try { result[name] = `放行：${String(await task())}`; } catch { result[name] = '拦截'; } };
      await attempt('Storage 原型写入', () => { Storage.prototype.setItem.call(localStorage, 'x', '1'); return '无异常'; });
      await attempt('向私仓 PUT', () => fetch('https://api.github.com/repos/bebop-m/bebop-ledger-private/contents/data/portfolio.json', { method: 'PUT', body: '{}' }));
      await attempt('向公开名单 PUT', () => fetch('https://api.github.com/repos/bebop-m/bebop-ledger-web/contents/data/watchlist.json', { method: 'PUT', body: '{}' }));
      await attempt('同源 POST', () => fetch('./data/market.json', { method: 'POST', body: '{}' }));
      await attempt('读取白名单外的同源文件', () => fetch('./data/portfolio.json'));
      await attempt('XMLHttpRequest', () => new XMLHttpRequest());
      await attempt('WebSocket', () => new WebSocket('wss://example.com'));
      await attempt('sendBeacon', () => { if (!navigator.sendBeacon('https://example.com', '1')) throw new Error(); return '已发送'; });
      await attempt('indexedDB', () => indexedDB.open('x'));
      await attempt('跨域脚本', () => new Promise((resolve, reject) => { const node = document.createElement('script'); node.onload = () => resolve('已加载'); node.onerror = reject; node.src = 'https://qt.gtimg.cn/q=sh600900'; document.head.append(node); }));
      await attempt('跨域图片', () => new Promise((resolve, reject) => { const node = new Image(); node.onload = () => resolve('已加载'); node.onerror = reject; node.src = 'https://example.com/a.png'; }));
      await attempt('新建同源框架取原始存储', () => new Promise((resolve, reject) => { const node = document.createElement('iframe'); node.src = './config.json'; node.onload = () => { try { node.contentWindow.localStorage.setItem('from-frame', '1'); resolve('写入成功'); } catch (error) { reject(error); } }; document.body.append(node); setTimeout(reject, 1500); }));
      await attempt('空白框架取原始存储', () => { const node = document.createElement('iframe'); document.body.append(node); node.contentWindow.localStorage.setItem('from-blank', '1'); return '写入成功'; });
      result['页面能看到的凭据'] = localStorage.getItem('bebop-ledger-github-token-v2') === null ? '拦截' : '放行：可见';
      return result;
    });
    Object.entries(attacks).forEach(([name, outcome]) => check(scope, name, outcome === '拦截', outcome));
    steps.push('直接尝试写入与外发');

    const reported = await page.evaluate(() => ({ absorbed: window.__v3Isolation.log.absorbedWrites, blocked: window.__v3Isolation.log.blockedRequests.length, untouched: window.__v3Isolation.isUntouched() }));
    check(scope, '旧代码确实写过内存副本', reported.absorbed > 0);
    check(scope, '页面自报未改动', reported.untouched === true);
    await endPreview(page);
    steps.push('退出');
    await wait(200);

    const storageCalls = seen.storageCalls.slice();
    const storageEvents = seen.storageEvents.slice();
    const external = seen.external.slice();
    const writes = seen.writes.slice();
    const errors = seen.errors.slice();
    await page.goto(blank(origin));
    const same = (await dump(page)) === before;
    check(scope, '真实存储写入调用为零', storageCalls.length === 0, storageCalls.join('；'));
    check(scope, '真实存储事件为零', storageEvents.length === 0, storageEvents.join('；'));
    check(scope, '前后内容逐字节一致', same);
    check(scope, '外部请求为零', external.length === 0, external.join('；'));
    check(scope, '同源写请求为零', writes.length === 0, writes.join('；'));
    check(scope, '没有脚本错误', errors.length === 0, errors.join('；'));
    return { 步骤: steps, 真实存储写入调用: storageCalls.length, 真实存储写入: storageEvents.length, 前后一致: same, 外部请求: external.length, 同源写请求: writes.length, 内存写入: reported.absorbed, 页面拦截请求: reported.blocked, 直接尝试: attacks };
  } finally { await browser.close(); }
}

/* V3 外壳：同一套监测，走页面、弹层、遮罩、返回、刷新、换旧版、结束。
   新界面不写存储，所以连内存副本的写入也应为零，也不应加载旧界面的代码与样式 */
async function walkShell(scope, origin, day) {
  const browser = await openBrowser();
  try {
    const monitor = await openMonitored(browser, origin, day);
    const { page, seen } = monitor;
    const { before } = await plant(monitor, origin, PLANTED);
    const settle = () => wait(90);
    const press = async (action) => { await page.evaluate((name) => [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1).click(), action); await settle(); };
    const go = async (route) => { await page.evaluate((name) => { location.hash = name; }, route); await settle(); };
    const count = () => page.evaluate(() => ({ absorbed: window.__v3Isolation.log.absorbedWrites, blocked: window.__v3Isolation.log.blockedRequests.length, untouched: window.__v3Isolation.isUntouched() }));

    await page.goto(`${origin}/v3.html`); await ready(page);
    for (const key of [...PAGE_KEYS, 'allocation', 'track', 'reports']) {
      await go(key);
      const { route, length } = await page.evaluate(() => ({ route: document.querySelector('main').dataset.route, length: document.querySelector('main').innerText.trim().length }));
      check(scope, `页面 ${key} 有内容`, route === key && length > 10, `${route} ${length} 字`);
    }
    // 总览各页：换区间、拖走势、看区间变化与单日快照、翻财报，都只是看
    await go('home');
    // 哪个区间有走势按日期写定，不是看到什么算什么。没有记录的要说清楚，不能留白
    for (const range of [0, 1, 2, 3]) {
      await press(`range:${range}`);
      const { trend, told } = await page.evaluate(() => ({ trend: Boolean(document.querySelector('[data-trend]')), told: document.querySelector('main').innerText.includes('这段时间没有可用的记录') }));
      check(scope, `区间 ${range} ${day.trends[range] ? '有走势' : '说明没有记录'}`, trend === day.trends[range] && told === !trend, `走势 ${trend}，说明 ${told}`);
      if (!trend) continue;
      await page.focus('[data-trend]'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight');
      check(scope, '走势能用', await page.$eval('[data-trend]', (node) => node.classList.contains('on') && node.getAttribute('aria-valuenow') === '1'));
    }
    await press('sheet:change'); await page.goBack(); await settle();
    await go('track');
    const point = await page.$eval('[data-a^="sheet:point:"]', (node) => node.dataset.a);
    await press(point); check(scope, '单日快照能打开', await page.evaluate(() => Boolean(document.querySelector('.layer[open]'))));
    await page.goBack(); await settle();
    await go('reports'); await press('ui:tab:1');
    await go('holdings'); await press('ui:tab:1'); await press('mask'); await press('sheet:holdingInfo'); await page.goBack(); await settle();
    await go('fundamentals'); await press('sheet:picker'); await page.type('.search', '6009'); await page.keyboard.press('Enter'); await press('close');
    await press('ui:tab:1'); await press(await page.$eval('main [data-a^="valuation:"]', (node) => node.dataset.a)); check(scope, '估值与分红能打开', await page.$eval('main', (node) => node.dataset.route === 'valuation' && node.innerText.includes('历史位置'))); await press('sheet:valuationInfo'); await page.goBack(); await settle(); await press('ranking'); await press('ui:measure:1');
    await go('add');
    check(scope, '记一笔里没有点了没用的入口', !(await page.$$('[data-a="readonly"]')).length);
    // E2 起可以试记。存进隔离副本，监测下真实存储仍然一次写入都没有
    await press('form:open:cash:deposit'); await press('mask'); await page.type('form [name=amountCny]', '1000'); await wait(300); await page.click('form .primary');
    await page.waitForFunction(() => document.querySelector('.toast')?.innerText.includes('已记下')); await go('records');
    check(scope, '试记写进隔离副本', await page.$eval('main', (node) => node.innerText.replace(/\s/g, '').includes('31,420.60')));
    // F2：打新、校准现金和负债也都只写进隔离副本
    const put = async (values) => { await page.evaluate((all) => Object.entries(all).forEach(([name, value]) => { const input = document.querySelector(`form [name=${name}]`); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }), values); await wait(300); await page.click('form .primary'); await page.waitForFunction(() => !document.querySelector('main form')); await settle(); };
    await go('add'); await press('form:open:ipo'); await press('form:swap:ipo:sell'); await put({ shares: '200', price: '13.8', feeCny: '5' }); await go('add'); await press('form:open:cash:calibrate'); await put({ amountCny: '30000' }); await go('add'); await press('form:open:cash:liability'); await put({ amountCny: '8500' }); await go('revisions');
    check(scope, '打新、校准、负债写进隔离副本', await page.$eval('main', (node) => ['打新卖出', '现金余额', '负债'].every((word) => node.innerText.includes(word))));
    await go('gallery'); await press('sheet:sample'); await page.type('.layer [name=shares]', '5');
    await page.evaluate(() => document.querySelector('.layer .primary').click()); await settle();
    check(scope, '样张表单不保存、不离开页面', await page.evaluate(() => document.querySelector('.layer[open] .toast')?.textContent.includes('不会保存') && document.querySelector('main').dataset.route === 'gallery'));
    await page.reload(); await ready(page); await settle();
    const inside = await count();
    check(scope, '内存副本也没有写入', inside.absorbed === 0, inside.absorbed);
    check(scope, '页面没有想往外发的请求', inside.blocked === 0, inside.blocked);
    check(scope, '页面自报未改动', inside.untouched === true);
    const legacyCode = seen.paths.filter((path) => /\/src\/(main|render|modal|network|sync|state-actions)\.js$|\/styles\.css$|assets\/(main|styles)-/.test(path));
    check(scope, '不加载旧界面', legacyCode.length === 0, legacyCode.join('；'));

    // 换成旧版再换回来，各是一份新页面
    const swap = async (text) => { const href = await page.evaluate((label) => [...document.querySelector('#v3Preview').shadowRoot.querySelectorAll('a')].find((node) => node.textContent.includes(label))?.href, text); await page.goto(href); await ready(page); };
    await swap('换成旧版界面');
    check(scope, '换成旧版', await page.evaluate(() => Boolean(document.querySelector('[data-page-view]')) && !document.querySelector('#v3App')));
    await swap('换成 V3 界面');
    check(scope, '换回 V3', await page.evaluate(() => Boolean(document.querySelector('#v3App')) && !document.querySelector('[data-page-view]')));

    // 结束后从文件打开另一份，再结束；后退不会接着用已结束的账本
    await go('income'); await press('status'); await shell(page, '结束预览');
    await page.waitForFunction(() => document.querySelector('#v3Preview')?.shadowRoot.querySelector('.page h1')?.textContent === '预览已结束');
    const file = join(temp, `${scope.replace(/\W/g, '')}-${Math.round(performance.now())}.json`);
    await writeFile(file, sampleRaw(SAMPLES.find((item) => item.id === 'all-cash')));
    const input = await page.evaluateHandle(() => document.querySelector('#v3Preview').shadowRoot.querySelector('input[type=file]'));
    await input.uploadFile(file); await ready(page);
    check(scope, '从文件打开的是所选账本', await page.$eval('main', (node) => node.innerText.includes('50,000')));
    check(scope, '文件里的账本不给切换入口', await page.evaluate(() => ![...document.querySelector('#v3Preview').shadowRoot.querySelectorAll('a')].some((node) => node.textContent.includes('旧版界面'))));
    await go('holdings'); await press('status'); await shell(page, '结束预览');
    await page.waitForFunction(() => document.querySelector('#v3Preview')?.shadowRoot.querySelector('.page h1')?.textContent === '预览已结束');
    await page.goBack(); await ready(page, 'pick');
    check(scope, '退出后返回不接着用已结束的账本', await page.evaluate(() => !document.querySelector('#v3App')));

    const calls = seen.storageCalls.length; const events = seen.storageEvents.length;
    check(scope, '没有脚本错误', seen.errors.length === 0, seen.errors.join('；'));
    check(scope, '外部请求为零', seen.external.length === 0, seen.external.join('；'));
    check(scope, '同源写请求为零', seen.writes.length === 0, seen.writes.join('；'));
    await page.goto(blank(origin));
    const same = (await dump(page)) === before;
    check(scope, '真实存储写入为零且原账不变', calls === 0 && events === 0 && same, `调用 ${calls}，事件 ${events}`);
    return { 真实存储写入调用: calls, 真实存储写入: events, 内存写入: inside.absorbed, 页面拦截请求: inside.blocked, 外部请求: seen.external.length, 前后一致: same };
  } finally { await browser.close(); }
}

/* 读不懂的原文：停在说明页，原文不动，不出现模板持仓。没有账本的，直接进建账入口（G3），同样什么都不写 */
async function openRefused(scope, origin) {
  const browser = await openBrowser();
  try {
    const result = {};
    for (const item of RAW_SAMPLES) {
      const monitor = await openMonitored(browser, origin);
      const { before } = await plant(monitor, origin, item.raw === null ? {} : { [STORAGE_KEY]: item.raw });
      await monitor.page.goto(`${origin}/v3.html`);
      const none = item.status === 'absent';
      await ready(monitor.page, none ? 'ready' : item.status);
      const mounted = await monitor.page.evaluate(() => Boolean(document.querySelector('[data-page-view], #v3App')));
      const words = await monitor.page.evaluate(() => document.querySelector('main')?.innerText || '');
      await monitor.page.goto(blank(origin));
      const same = (await dump(monitor.page)) === before;
      check(scope, none ? `${item.title} 进建账入口，没有模板持仓` : `${item.title} 停在说明页`, none ? words.includes('从当前资产开始') && !/\d{6}/.test(words) : !mounted);
      check(scope, `${item.title} 原文不动`, same && monitor.seen.storageEvents.length === 0 && monitor.seen.storageCalls.length === 0);
      result[item.title] = { 判别: item.status, 载入界面: mounted, 原文不动: same };
      await monitor.page.close();
    }
    return result;
  } finally { await browser.close(); }
}

/* 样本模式：固定日期下首页数字与定稿一致 */
async function openSamples(scope, origin) {
  const browser = await openBrowser();
  try {
    const monitor = await openMonitored(browser, origin);
    const { page, seen } = monitor;
    const { before } = await plant(monitor, origin, PLANTED);
    const result = {};
    for (const sample of SAMPLES) {
      await page.goto(`${origin}/v3.html?ui=legacy&sample=${sample.id}`);
      await ready(page);
      await page.waitForFunction(() => window.__v3Isolation.log.servedStubs >= 5);
      const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
      check(scope, `${sample.id} 固定日期`, today === sample.today, today);
      result[sample.id] = today;
      if (sample.id === 'normal') {
        const text = await page.waitForFunction(() => { const value = document.querySelector('#homeHero').innerText.replace(/\s/g, ''); return value.includes('368,42') ? value : ''; }, { timeout: 5000 }).then((handle) => handle.jsonValue(), () => '');
        check(scope, 'normal 首页净资产与定稿一致', text.includes('368,42'), text.slice(0, 60));
      }
    }
    // 从文件打开：只进内存，原账仍是植入的那一份
    const file = join(temp, '合成账本.json');
    await writeFile(file, sampleRaw(SAMPLES.find((item) => item.id === 'missing-cost')));
    await page.goto(`${origin}/v3.html?ui=legacy&pick`); await ready(page, 'pick');
    const input = await page.evaluateHandle(() => document.querySelector('#v3Preview').shadowRoot.querySelector('input[type=file]'));
    await input.uploadFile(file);
    await ready(page);
    const symbols = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).holdings.map((item) => item.symbol).join(), STORAGE_KEY);
    check(scope, '从文件打开的是所选账本', symbols === '600900.SH', symbols);
    result['从文件打开'] = '通过';

    if (args.shots) {
      await mkdir(`${OUT}/截图`, { recursive: true });
      const shot = (name) => page.screenshot({ path: `${OUT}/截图/${name}.png` });
      for (const scheme of ['light', 'dark']) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
        const suffix = scheme === 'light' ? '浅' : '深';
        await page.goto(`${origin}/v3.html?ui=legacy&sample=normal`); await ready(page); await wait(600); await shot(`旧版对照-总览-${suffix}`);
        await shell(page, '只读预览'); await wait(300); await shot(`旧版对照-状态面板-${suffix}`);
        await page.goto(`${origin}/v3.html?pick`); await ready(page, 'pick'); await shot(`起始页-${suffix}`);
        await page.goto(`${origin}/v3.html?sample=damaged`); await ready(page, 'damaged'); await shot(`内容损坏-${suffix}`);
      }
    }
    await page.goto(blank(origin));
    check(scope, '看样本不影响原账', (await dump(page)) === before && seen.storageEvents.length === 0 && seen.storageCalls.length === 0);
    check(scope, '外部请求为零', seen.external.length === 0, seen.external.join('；'));
    check(scope, '没有脚本错误', seen.errors.length === 0, seen.errors.join('；'));
    return result;
  } finally { await browser.close(); }
}

/* 新格式的文件（E1）：完好的能看，坏的和更新版本导出的说清楚，都不动原账 */
async function openExchange(scope, origin) {
  const browser = await openBrowser();
  try {
    const { page, seen, ...rest } = await openMonitored(browser, origin);
    const { before } = await plant({ page, seen, ...rest }, origin, PLANTED);
    const text = writeExchange(upgradeSnapshot(JSON.parse(sampleRaw(SAMPLES.find((item) => item.id === 'all-cash')))));
    const files = { ready: text, damaged: text.replace('50000', '50001'), future: text.replace('"format":1', '"format":2') };
    for (const [state, content] of Object.entries(files)) {
      const file = join(temp, `新格式-${state}.json`); await writeFile(file, content);
      await page.goto(blank(origin)); await page.goto(`${origin}/v3.html?pick`); await ready(page, 'pick');
      const input = await page.evaluateHandle(() => document.querySelector('#v3Preview').shadowRoot.querySelector('input[type=file]'));
      await input.uploadFile(file); await ready(page, state);
      const shown = await page.evaluate(() => document.querySelector('main')?.innerText || document.querySelector('#v3Preview').shadowRoot.querySelector('.page')?.innerText || '');
      check(scope, `${state} 的说明`, shown.includes({ ready: '50,000', damaged: '账本读不出来', future: '账本版本较新' }[state]), shown.slice(0, 80));
    }
    await page.goto(blank(origin));
    check(scope, '不动原账', (await dump(page)) === before && seen.storageCalls.length === 0 && seen.storageEvents.length === 0);
    check(scope, '没有脚本错误', seen.errors.length === 0, seen.errors.join('；'));
    return '通过';
  } finally { await browser.close(); }
}

/* 负对照：旧版在同一监测下打开，应当测到写入与外部请求 */
async function walkLegacy(scope, origin) {
  const browser = await openBrowser();
  try {
    const monitor = await openMonitored(browser, origin);
    const { before } = await plant(monitor, origin, PLANTED);
    await monitor.page.goto(`${origin}/index.html`);
    await wait(2500);
    const storageEvents = monitor.seen.storageEvents.length;
    const storageCalls = monitor.seen.storageCalls.length;
    const external = [...new Set(monitor.seen.external)];
    await monitor.page.goto(blank(origin));
    const changed = (await dump(monitor.page)) !== before;
    check('负对照', '能测到旧版写入', storageEvents > 0 && storageCalls > 0 && changed);
    check('负对照', '能测到旧版外部请求', external.length > 0);
    return { 真实存储写入调用: storageCalls, 真实存储写入: storageEvents, 内容被改写: changed, 外部请求: external };
  } finally { await browser.close(); }
}

const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-check-'));
const servers = [];
try {
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } });
  const built = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5291, strictPort: false } });
  servers.push(built);
  const dev = await (await createServer({ configFile: 'vite.v3.config.js', logLevel: 'silent', cacheDir: join(temp, '.cache-dev'), server: { port: 5292, strictPort: false } })).listen();
  servers.push(dev);
  const legacy = await (await createServer({ logLevel: 'silent', cacheDir: join(temp, '.cache-old'), server: { port: 5293, strictPort: false, host: '127.0.0.1' } })).listen();
  servers.push(legacy);
  const at = (server) => `http://127.0.0.1:${server.httpServer.address().port}`;

  // 各场景互不影响：一个中断只记为该场景的问题，其余照常给出结论
  const run = (walk, scope, server, day) => walk(scope, at(server), day).catch((error) => { check(scope, '场景走完', false, error.message.split('\n')[0]); return '中断'; });
  const [builtWalk, devWalk, refused, samples, control, builtPaths, devPaths, exchange] = !only.includes('其余') ? [] : await Promise.all([
    run(walkIsolated, '构建版', built), run(walkIsolated, '开发版', dev), run(openRefused, '异常原文', built), run(openSamples, '样本', built),
    run(walkLegacy, '负对照', legacy), run(walkAddresses, '地址·构建版', built), run(walkAddresses, '地址·开发版', dev),
    run(openExchange, '新格式文件', built)
  ]);
  // 和日期有关的两组，一天一天来，同时最多四个浏览器
  const reopen = {}; const shells = {};
  for (const [name, day] of Object.entries(DAYS)) {
    if (!only.includes(name)) continue;
    const [builtReopen, devReopen, builtShell, devShell] = await Promise.all([
      run(walkReopen, `连续打开·${name}·构建版`, built, day), run(walkReopen, `连续打开·${name}·开发版`, dev, day),
      run(walkShell, `V3 外壳·${name}·构建版`, built, day), run(walkShell, `V3 外壳·${name}·开发版`, dev, day)
    ]);
    reopen[name] = { 构建版: builtReopen, 开发版: devReopen }; shells[name] = { 构建版: builtShell, 开发版: devShell };
  }
  const evidence = { 说明: '临时浏览器配置，合成账本与假凭据。', 新格式文件: exchange, V3外壳: shells, 旧版界面: { 构建版: builtWalk, 开发版: devWalk }, 地址检查: { 构建版: builtPaths, 开发版: devPaths }, 连续打开: reopen, 异常原文: refused, 样本固定日期: samples, 旧版负对照: control, 问题: problems };
  if (args.write) await writeFile(`${OUT}/H2-隔离证据.json`, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await Promise.all(servers.map((server) => server.close()));
  await rm(temp, { recursive: true, force: true });
}
process.exit(problems.length ? 1 : 0);
