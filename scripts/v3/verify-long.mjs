#!/usr/bin/env node
/* J6：在真实浏览器里走长期复盘。npm run v3:long [-- --write] [--shots] [--only=入口,对照,只读,遮罩,尺寸]
   数字都是手算的，写在注释里。只用合成账本和临时配置目录，只开一个浏览器。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { openBrowser, parseArgs } from './browser.mjs';

const args = parseArgs(); const OUT = 'docs/V3交付/J批';
const SCREENS = [['小手机', 320, 568], ['外屏', 382, 580], ['内屏竖放', 626, 890], ['实测外屏', 668, 950], ['内屏横放', 890, 626], ['实测横放', 950, 668]];
const problems = []; const tally = {}; let count = 0; let origin = '';
const check = (scope, name, passed, detail = '') => { count += 1; tally[scope] = (tally[scope] || 0) + 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 500)}）` : ''}`); };
const has = (scope, name, shown, ...words) => { const lost = words.filter((word) => !shown.includes(word)); check(scope, name, !lost.length, `缺 ${lost.join('、')}：${shown}`); };
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready');
const settle = (page) => page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))); }));
async function openPage(context, { width = 390, height = 844, scheme = 'light', sample = 'long-run', hash = 'long' } = {}) {
  const page = await context.newPage(); page.setDefaultTimeout(8000); page.problems = []; page.sent = [];
  page.on('pageerror', (error) => page.problems.push(error.message)); page.on('console', (message) => { if (message.type() === 'error') page.problems.push(message.text()); });
  page.on('request', (request) => { const url = request.url(); if (!url.startsWith(origin) && !/^(data|blob|about):/.test(url)) page.sent.push(url); if (request.method() !== 'GET') page.sent.push(`${request.method()} ${url}`); });
  await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.goto(`${origin}/v3.html?sample=${sample}#${hash}`); await ready(page); await settle(page); return page;
}
const go = async (page, name) => { await page.evaluate((hash) => { location.hash = hash; }, name); await page.waitForFunction((route) => document.querySelector('main').dataset.route === route, {}, name); await settle(page); };
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll('.layer:not([hidden]) [data-a], main [data-a], .apphead [data-a]')].find((one) => one.dataset.a === name || (name.endsWith('*') && one.dataset.a.startsWith(name.slice(0, -1)))); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const text = (page, selector = 'main') => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const closed = async (page) => { await tap(page, 'close'); await page.waitForFunction(() => !document.querySelector('.layer').open); };
/* 浏览器数据库里实际有的全部内容，从同一个站点的另一页读 */
async function stored(context) {
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/config.json`);
    return await page.evaluate(async () => { const wait = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); const all = [Object.entries(localStorage).sort()];
      for (const { name } of (await indexedDB.databases()).sort((left, right) => left.name.localeCompare(right.name))) { const db = await wait(indexedDB.open(name)); for (const table of db.objectStoreNames) all.push([name, table, await wait(db.transaction(table).objectStore(table).getAll())]); db.close(); }
      return JSON.stringify(all); });
  } finally { await page.close(); }
}
const finish = async (scope, page, context) => { check(scope, '没有报错', !page.problems.length, page.problems[0]); check(scope, '没有外部请求', !page.sent.length, page.sent[0]); await context.close(); };

async function entry(browser) {
  const scope = '入口'; const context = await browser.createBrowserContext(); const page = await openPage(context, { hash: 'income' });
  await tap(page, 'go:long'); check(scope, '从历程进得来', await page.evaluate(() => document.querySelector('main').dataset.route === 'long')); has(scope, '标题', await text(page, '.apphead'), '长期复盘');
  // 180 天只有 2 月 2 日的两个满了，停在这一档
  check(scope, '停在有结果的最长那一档', await page.evaluate(() => document.querySelector('[data-a="ui:horizon:2"]').getAttribute('aria-pressed') === 'true'));
  await tap(page, 'ui:horizon:3'); has(scope, '没满一年的写明哪天到', await text(page), '还没满一年', '2027 年 2 月 2 日'); await tap(page, 'ui:horizon:0'); await tap(page, 'long:put:0'); await tap(page, 'back'); await page.waitForFunction(() => document.querySelector('main').dataset.route === 'long'); await settle(page);
  check(scope, '返回时期限还在', await page.evaluate(() => document.querySelector('[data-a="ui:horizon:0"]').getAttribute('aria-pressed') === 'true')); await finish(scope, page, context);
}
async function compare(browser) {
  const scope = '对照'; const context = await browser.createBrowserContext(); const page = await openPage(context); await tap(page, 'ui:horizon:0'); const all = await text(page);
  // 买入 41,500 − 40,008 = 1,492，3.7%；大秦铁路没有价格，双汇发展没满 30 天
  has(scope, '买入', all, '买入 可比 1 / 2', '+3.7%', '+¥1,492', '1 个缺数据，没有算进来', '最早的到 9 月 9 日');
  // Put：−500 与 −1,900，共 −2,400 ÷ 63,000；同日买入 −1,478.60 与 −4,381，共 −5,859.60
  has(scope, '卖 Put 两栏', all, '卖 Put 可比 2 / 2', '−3.8%', '假设 · 同日买入 −9.3%', '+5.5 个百分点', '2 个里 2 个比同日买入好');
  // 备兑：600 + 42,000 − 41,000 = 1,600；一直拿着 44,000 − 41,000 = 3,000
  has(scope, '备兑 Call 两栏', all, '备兑 Call 可比 1 / 1', '+3.9%', '假设 · 一直持股 +7.3%', '−3.4 个百分点');
  // 卖出：200 × 96 − 20,000 = −800
  has(scope, '卖出', all, '收回现金', '假设 · 没有卖 −4.0%', '−¥800'); has(scope, '写明不能相加', all, '不能相加');
  await tap(page, 'long:put:0'); has(scope, '亏钱的也列着', await text(page), '长江电力 28', '接货', '美的集团 70', '买回平仓', '−5.4%');
  await tap(page, 'ui:dim:2'); has(scope, '按理由分', await text(page), '没写理由 可比 2 / 2'); await tap(page, 'sheet:longSample:0~options~op_lr_put'); const sheet = await text(page, '.layer');
  has(scope, '一个样本的两栏', sheet, '2 月 2 日至 3 月 4 日', '本金 ¥28,000', '权利金 +¥500', '股票涨跌 −¥1,000', '合计 −¥500', '股票涨跌 −¥1,473', '估计的手续费 −¥5.60', '合计 −¥1,478.60', '买入 982 股'); await closed(page);
  await tap(page, 'sheet:longInfo:put'); has(scope, '怎么算的', await text(page, '.layer'), '没接成货的一样算', '缺数据的不猜', '税率只看那天为止账上的', '没有记下的用后来最早留下的', '到账以后才用实收'); await closed(page);
  await tap(page, 'back'); await page.waitForFunction(() => document.querySelector('main').dataset.route === 'long'); await settle(page); await tap(page, 'sheet:longInfo'); has(scope, '几张备兑怎么分股票', await text(page, '.layer'), '同时开着的几张各占各的股票，一笔卖出只算一次'); await closed(page); await tap(page, 'long:sell:0'); await tap(page, 'ui:dim:2'); has(scope, '后来补的理由另放', await text(page), '事后补记或改过'); check(scope, '不写成当时的理由', !(await text(page)).includes('价格偏高'));
  await tap(page, 'back'); await page.waitForFunction(() => document.querySelector('main').dataset.route === 'long'); await settle(page); await tap(page, 'long:buy:0'); has(scope, '缺数据的写明原因', await text(page), '没有算进来', '大秦铁路', '没有到期限那天的股价'); await finish(scope, page, context);
}
async function readOnly(browser) {
  const scope = '只读'; const context = await browser.createBrowserContext(); const page = await openPage(context, { hash: 'home' });
  const before = [await text(page), await stored(context)]; check(scope, '读得到存储', before[1].length > 2); await go(page, 'long'); for (const index of [0, 1, 2, 3]) await tap(page, `ui:horizon:${index}`); await tap(page, 'ui:horizon:0'); await tap(page, 'long:call:0'); await tap(page, 'sheet:longSample:*'); await closed(page); await go(page, 'home'); check(scope, '看完以后，总览和存储都没变', JSON.stringify([await text(page), await stored(context)]) === JSON.stringify(before)); await finish(scope, page, context);
}
async function hiding(browser) {
  const scope = '遮罩'; const context = await browser.createBrowserContext(); const page = await openPage(context); await tap(page, 'ui:horizon:0'); await tap(page, 'mask'); const read = () => page.evaluate(() => { const nodes = [document.querySelector('main'), document.querySelector('.layer:not([hidden]) .sheet')].filter(Boolean); return nodes.map((node) => `${node.innerText} ${[...node.querySelectorAll('[aria-label]')].map((one) => one.getAttribute('aria-label')).join(' ')}`).join(' '); });
  const safe = async (name) => { const shown = await read(); check(scope, name, !/\d%|¥\d|比同日买入好|比一直持股好|赚了|会亏/.test(shown), shown); check(scope, `${name}，也没有红绿`, await page.evaluate(() => !document.querySelector('main .up, main .down, .layer:not([hidden]) .up, .layer:not([hidden]) .down'))); };
  await safe('总的一页不露'); await tap(page, 'long:put:0'); await safe('一种决定不露'); await tap(page, 'sheet:longSample:0~options~op_lr_put'); await safe('一个样本不露'); await finish(scope, page, context);
}
async function sizes(browser) {
  const scope = '尺寸';
  const look = async (page, name) => { const { wide, out, small } = await page.evaluate(() => { const root = document.querySelector('.layer:not([hidden]) .sheet') || document.querySelector('main'); const width = document.documentElement.clientWidth; const seen = [...root.querySelectorAll('*')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height && !node.closest('.tabs'); }); return { wide: document.documentElement.scrollWidth > width + 1, out: seen.filter((node) => { const box = node.getBoundingClientRect(); return box.right > width + 1 || box.left < -1; }).map((node) => node.className || node.tagName).slice(0, 3), small: [...root.querySelectorAll('button')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height < 43.5 && !node.matches('.textBtn, .iconBtn, .section'); }).map((node) => node.className || node.tagName).slice(0, 3) }; }); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); check(scope, `${name} 点得到`, !small.length, small.join()); };
  const one = async ([index, [label, width, height]]) => {
    const context = await browser.createBrowserContext(); const page = await openPage(context, { width, height, scheme: index % 2 ? 'dark' : 'light' }); const shot = async (what) => { if (args.shots && [0, 1, 3, 5].includes(index)) { await settle(page); await page.screenshot({ path: `${OUT}/J6截图/${what}-${label}.png` }); } };
    for (const big of [false, true]) {
      const name = `${label}${big ? ' 大字' : ''}`; if (big) await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await go(page, 'long'); await tap(page, 'ui:horizon:0'); await look(page, `${name} 长期复盘`); if (!big) await shot('长期复盘');
      await tap(page, 'long:put:0'); await look(page, `${name} 卖 Put`); if (!big) await shot('卖Put'); await tap(page, 'sheet:longSample:0~options~op_lr_put'); await look(page, `${name} 一个样本`); if (!big) await shot('一个样本'); await closed(page); await tap(page, 'sheet:longInfo:put'); await look(page, `${name} 怎么算的`); await closed(page);
    }
    await finish(scope, page, context);
  };
  const queue = [...SCREENS.entries()]; await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const item = queue.shift(); await one(item).catch((error) => check(scope, `${item[1][0]} 走完`, false, error.message.split('\n')[0])); } }));
}
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-long-')); let server; let browser; const evidence = {};
const groups = { 入口: entry, 对照: compare, 只读: readOnly, 遮罩: hiding, 尺寸: sizes }; const only = String(args.only || '').split(/[,，]/).filter(Boolean);
try {
  if (args.shots) await mkdir(`${OUT}/J6截图`, { recursive: true });
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } }); server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5353, strictPort: false } }); origin = `http://127.0.0.1:${server.httpServer.address().port}`; browser = await openBrowser();
  const queue = Object.entries(groups).filter(([name]) => !only.length || only.includes(name));
  await Promise.all([0, 1].map(async () => { while (queue.length) { const [name, run] = queue.shift(); const started = Date.now(); await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0])); evidence[name] = { 检查: tally[name] || 0, 问题: problems.filter((item) => item.startsWith(`${name}：`)).length }; console.log(`${name}：${evidence[name].检查} 项，问题 ${evidence[name].问题}，${((Date.now() - started) / 1000).toFixed(1)} 秒`); } }));
  if (args.write && !only.length) await writeFile(`${OUT}/J6-浏览器证据.json`, `${JSON.stringify({ 说明: '无头浏览器与合成账本。外部请求取自浏览器实际发出的。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`);
} finally { await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
