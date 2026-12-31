#!/usr/bin/env node
/* J5：在真实浏览器里走观察卡、复盘和 AI 解释的授权。npm run v3:observe [-- --write] [--shots] [--only=默认,越线,复盘,授权,离线,尺寸]
   看浏览器数据库里实际写成的内容，和页面实际发出去的请求。只用合成账本和临时配置目录，只开一个浏览器。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { openBrowser, parseArgs } from './browser.mjs';

const args = parseArgs(); const OUT = 'docs/V3交付/J批'; const CMB = '600036.SH'; const STOCK = `stock-${CMB}`;
const SCREENS = [['小手机', 320, 568], ['外屏', 382, 580], ['内屏竖放', 626, 890], ['实测外屏', 668, 950], ['内屏横放', 890, 626], ['实测横放', 950, 668]];
const problems = []; const tally = {}; let count = 0; let origin = '';
const check = (scope, name, passed, detail = '') => { count += 1; tally[scope] = (tally[scope] || 0) + 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 500)}）` : ''}`); };
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready');
const settle = (page) => page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))); }));
async function openPage(context, { width = 390, height = 844, scheme = 'light', second = false } = {}) {
  const page = await context.newPage(); page.setDefaultTimeout(8000); page.problems = [];
  page.on('pageerror', (error) => page.problems.push(error.message)); page.on('console', (message) => { if (message.type() === 'error') page.problems.push(message.text()); });
  await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.goto(`${origin}/v3.html?sample=normal${second ? '&device=2' : ''}#home`); await ready(page); return page;
}
const go = async (page, hash) => { await page.evaluate((to) => { location.hash = to; }, hash); await settle(page); };
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll('.layer:not([hidden]) [data-a], main [data-a], .icons [data-a], .toast [data-a]')].find((one) => one.dataset.a === name || (name.endsWith('*') && one.dataset.a.startsWith(name.slice(0, -1)))); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const fill = async (page, values) => { await page.evaluate((all) => Object.entries(all).forEach(([name, value]) => { const input = document.querySelector('main form').elements.namedItem(name); if (!input) throw new Error(`没有 ${name}`); input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); if (input.isConnected) input.dispatchEvent(new Event('change', { bubbles: true })); }), values); await settle(page); };
const text = (page, selector) => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const toast = async (page, word) => { try { await page.waitForFunction((part) => document.querySelector('.toast')?.innerText.includes(part), { timeout: 5000, polling: 50 }, word); } catch { throw new Error(`没等到“${word}”：${await text(page, '.toast')} ${await text(page, 'form .formNote')} ${page.problems[0] || ''}`); } };
const save = (page, times = 1) => page.evaluate((all) => { const button = document.querySelector('main form .primary'); for (let turn = 0; turn < all; turn += 1) button.click(); }, times);
const has = (shown, ...words) => words.every((word) => shown.includes(word));
async function stored(context) {
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/config.json`);
    return await page.evaluate(() => new Promise((resolve) => {
      const request = indexedDB.open('bebop-v3-preview:sample-normal'); request.onupgradeneeded = () => request.transaction.abort(); request.onerror = () => resolve(null);
      request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records', 'commits']); const [commits, records, keys] = [tx.objectStore('commits').getAll(), tx.objectStore('records').getAll(), tx.objectStore('records').getAllKeys()]; tx.oncomplete = () => { db.close(); const last = commits.result.sort((left, right) => right.revision - left.revision)[0]; resolve(last ? JSON.parse(records.result[keys.result.indexOf(last.key)].text) : null); }; };
    }));
  } finally { await page.close(); }
}
const clean = (scope, page) => check(scope, '没有报错', !page.problems.length, page.problems[0]);
async function openBuy(page) { await go(page, 'add'); await tap(page, 'form:open:trade:buy'); await tap(page, 'sheet:security:buy'); await page.evaluate(() => { const input = document.querySelector('.layer .search'); input.value = '600036'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(page); await tap(page, `form:pick:${CMB}`); await fill(page, { shares: '100', price: '40' }); return text(page, '.calculated'); }
/* 招商银行 62,400 ÷ 368,420.6 = 16.9%，是最大的一只；第二大的长江电力 57,300，占 15.6% */
const outside = (page) => { page.sent = []; page.on('request', (request) => { const url = request.url(); if (!url.startsWith(origin) && !/^(data|blob|about):/.test(url)) page.sent.push(url); if (request.method() !== 'GET') page.sent.push(`${request.method()} ${url}`); }); return page; };
const start = async (context, more) => outside(await openPage(context, more));
const writeRules = async (page, values) => { await go(page, 'model'); await tap(page, 'form:open:rules'); await fill(page, values); await save(page); await toast(page, '已记下 · 投资模型'); };
const turnOn = async (page, ...names) => { await go(page, 'observe'); for (const name of names) await tap(page, `watch:switch:${name}`); };
const card = (page) => text(page, 'main .observeCard'); const home = async (page) => { await go(page, 'home'); return card(page); };
const reopen = async (page) => { await page.reload(); await ready(page); };
const facts = ({ investModels, trades, currentCashCny, decisions, options }) => JSON.stringify([investModels, trades, currentCashCny, decisions, options]);
const readAll = (page) => page.evaluate(() => document.querySelector('main').outerHTML + (document.querySelector('.layer')?.outerHTML || ''));

async function silent(browser) {
  const scope = '默认'; const context = await browser.createBrowserContext(); const page = await start(context);
  await writeRules(page, { stockMax: '16', cashFloor: '50000' }); check(scope, '写了规则也不自己冒出来', !(await home(page)));
  await go(page, 'settings'); check(scope, '设置里有入口，写明都关着', has(await text(page, 'main'), '观察与复盘', '默认都关着')); await tap(page, 'go:observe');
  check(scope, '五个开关和 AI 解释全都关着', await page.evaluate(() => { const list = [...document.querySelectorAll('main [role=switch]')]; return list.length === 6 && list.every((node) => node.getAttribute('aria-checked') === 'false'); }));
  await tap(page, 'watch:switch:scan'); check(scope, '开了一个，别的不跟着开', await page.evaluate(() => document.querySelectorAll('main [aria-checked=true]').length === 1)); check(scope, '开了马上看得到', has(await text(page, 'main'), '现金低于你设的底线', '招商银行'), await text(page, 'main'));
  await tap(page, 'watch:switch:scan'); check(scope, '关了就没有', !(await home(page))); check(scope, '一次外部请求都没有', !page.sent.length, page.sent[0]); clean(scope, page); await context.close();
}
async function crossing(browser) {
  const scope = '越线'; const context = await browser.createBrowserContext(); const page = await start(context); await writeRules(page, { stockMax: '20' }); await turnOn(page, 'scan'); check(scope, '没越线，总览没有卡', !(await home(page)));
  await writeRules(page, { stockMax: '16' }); const shown = await home(page); check(scope, '越线后只有一张卡，写明占多少、上限多少', has(shown, '招商银行占净资产 16.9%', '高于你设的 16%') && (await page.$$('main .observeCard')).length === 1, shown); const before = facts(await stored(context));
  await tap(page, `sheet:observation:${STOCK}`); const sheet = await text(page, '.layer'); check(scope, '详情有事实、规则、差额、依据和日期', has(sheet, '占净资产 16.9%', '你设的上限 16%', '超出上限的部分 ¥3,453', '持股市值 ¥62,400', '净资产 ¥368,421', '单只上限', '8 月 18 日的数据'), sheet);
  await tap(page, 'close'); await page.waitForFunction(() => !document.querySelector('.layer').open); await reopen(page); check(scope, '看过以后，重新打开不再出现', !(await home(page))); await go(page, 'observe'); check(scope, '那一页里还查得到', has(await text(page, 'main'), '招商银行占净资产'));
  await writeRules(page, { stockMax: '16', core: '看得懂' }); check(scope, '只改别的规则，不再提一遍', !(await home(page))); await writeRules(page, { stockMax: '20' }); check(scope, '提高上限，恢复正常', !(await home(page))); await go(page, 'observe'); check(scope, '恢复以后收起', has(await text(page, 'main'), '没有需要留意的变化')); await writeRules(page, { stockMax: '16' }); check(scope, '再越线又是新的一件', has(await home(page), '招商银行'));
  for (const [action, word] of [['useful', '记下了'], ['later', '7 天后再说']]) { await tap(page, 'sheet:observation:*'); await tap(page, `watch:${action}:${STOCK}`); await toast(page, word); await page.waitForFunction(() => !document.querySelector('.layer').open); check(scope, `点“${word}”，卡收起`, !(await card(page))); await go(page, 'observe'); if (action === 'useful') { await tap(page, `sheet:observation:${STOCK}`); check(scope, '有用留着记号', await page.evaluate((id) => document.querySelector(`[data-a="watch:useful:${id}"]`).getAttribute('aria-pressed') === 'true', STOCK)); await tap(page, 'close'); } await writeRules(page, { stockMax: action === 'useful' ? '15.8' : '15.9' }); await home(page); }
  check(scope, '规则改了数，重新算一件', has(await home(page), '高于你设的 15.9%'), await card(page)); await go(page, 'observe'); await tap(page, 'watch:quiet'); check(scope, '静音以后没有卡', !(await home(page))); await go(page, 'observe'); await tap(page, 'watch:quiet'); check(scope, '取消静音又有', Boolean(await home(page)));
  await tap(page, 'sheet:observation:*'); await tap(page, `watch:mute:${CMB}`); await toast(page, '不再提'); check(scope, '关掉一家以后不提它', !(await home(page)).includes('招商银行')); await go(page, 'observe'); await tap(page, `watch:unmute:${CMB}`); check(scope, '点一下恢复', has(await text(page, 'main'), '招商银行占净资产'));
  await writeRules(page, { stockMax: '15.7' }); await go(page, 'home'); await tap(page, 'mask'); const hidden = await page.evaluate(() => document.querySelector('.observeCard')?.outerHTML || ''); check(scope, '隐藏金额时卡上不说是哪家、越没越线', has(hidden, '有一条新的观察') && !/招商|高于|低于|16/.test(hidden.replace(/data-a="[^"]*"|<svg.*?<\/svg>/g, '')), hidden); await tap(page, 'sheet:observation:*'); check(scope, '详情也一样', !/占净资产|高于|62,400/.test(await page.evaluate(() => document.querySelector('.layer').innerHTML)));
  const after = await stored(context); check(scope, '有用、忽略、静音都不动账本', facts({ ...after, investModels: [] }) === facts({ ...JSON.parse(JSON.stringify(after)), investModels: [] }) && JSON.stringify(after.trades) === JSON.stringify(JSON.parse(before)[1]) && after.currentCashCny === JSON.parse(before)[2]); check(scope, '没有外部请求', !page.sent.length, page.sent[0]); clean(scope, page); await context.close();
}
async function options(browser) {
  const scope = '合约'; const context = await browser.createBrowserContext(); const page = await start(context); await go(page, 'add'); await tap(page, 'form:open:option:put'); await tap(page, 'sheet:security:*'); await page.evaluate(() => { const input = document.querySelector('.layer .search'); input.value = '600036'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(page); await tap(page, `form:pick:${CMB}`);
  await fill(page, { expiry: '2026-08-21', strike: '40', contracts: '1', multiplier: '1000', price: '1' }); await save(page); await toast(page, '已记下'); await turnOn(page, 'scan'); const shown = await home(page);
  // 现金 30,420.60 + 1,000 = 31,420.60，接货要 40,000，差 8,579.40
  check(scope, '到期和钱不够合成一张', has(shown, '1 张合约 8 月 21 日到期', '还差 ¥8,579') && (await page.$$('main .observeCard')).length === 1, shown); await tap(page, 'sheet:observation:contracts'); const sheet = await text(page, '.layer'); check(scope, '写明要多少、有多少、哪天不够', has(sheet, '要先准备 ¥40,000', '账上现金 ¥31,421', '最多差 ¥8,579', '到期不等于被行权'), sheet);
  await tap(page, 'scene:1'); check(scope, '查看模拟，直接到 Put 全接货', await page.evaluate(() => document.querySelector('main').dataset.route === 'scenario' && document.querySelector('[data-a="ui:scene:1"]').getAttribute('aria-pressed') === 'true')); check(scope, '看过以后收起', !(await home(page))); clean(scope, page); await context.close();
}
async function reviews(browser) {
  const scope = '复盘'; const context = await browser.createBrowserContext(); const page = await start(context); await turnOn(page, 'weekly', 'monthly', 'quarterly', 'annual'); const listed = await text(page, 'main'); check(scope, '列出有内容的复盘', has(listed, '7 月收益从哪来', '2026 年第 2 季度财报回看', '2025 年总结'), listed);
  check(scope, '上周没有操作，就没有上周那一件', !listed.includes('上周操作复盘 买')); await tap(page, 'sheet:observation:monthly-*'); const month = await text(page, '.layer'); check(scope, '月度写明从哪里来', has(month, '账面收益', '从哪里来', '实收股息 +¥1,980'), month); await tap(page, 'review:2026:7'); check(scope, '点进月度复盘停在那个月', has(await text(page, 'main'), '7 月收益'), await text(page, 'main'));
  await go(page, 'observe'); await tap(page, 'sheet:observation:quarterly-*'); check(scope, '季度列出已披露的', has(await text(page, '.layer'), '招商银行 2025 年报', '披露', '每股收益')); await tap(page, 'close'); await tap(page, 'sheet:observation:annual-*'); check(scope, '年度写去年的数', has(await text(page, '.layer'), '账面收益 +¥24,200', '实收股息 ¥10,000')); await tap(page, 'annual:2025'); check(scope, '点进那一年', has(await text(page, '.apphead'), '2025 年回顾'));
  check(scope, '全看过，总览没有卡', !(await home(page)), await card(page));
  await openBuy(page); await fill(page, { date: '2026-08-12', whyText: '过后才写的' }); await save(page); await toast(page, '已记下 · 买入'); await go(page, 'observe'); await tap(page, 'sheet:observation:weekly-*'); const week = await text(page, '.layer'); check(scope, '上周的买入，今天才写的理由写明是补的', has(week, '买入 招商银行', '8 月 12 日 · 8 月 18 日补记：过后才写的'), week);
  if (args.shots) { await settle(page); await page.screenshot({ path: `${OUT}/J5截图/整改-每周补记-手机.png` }); } clean(scope, page); await context.close();
}
async function consent(browser) {
  const scope = '授权'; const context = await browser.createBrowserContext(); const page = await start(context); await writeRules(page, { stockMax: '16' }); await turnOn(page, 'scan'); await home(page); await tap(page, `sheet:observation:${STOCK}`); await settle(page); check(scope, '没授权，没有解释', !(await text(page, '.aiSaid'))); await tap(page, 'close');
  await go(page, 'observe'); check(scope, '写明给什么、不给什么，标着模拟', has(await text(page, 'main'), '模拟', '不给公司名、金额、备注和理由', '不联网')); await tap(page, 'watch:ai'); await tap(page, `sheet:observation:${STOCK}`); await page.waitForFunction(() => document.querySelector('.aiSaid')?.innerText.includes('16.9%')); check(scope, '授权后有解释，标着模拟', has(await text(page, '.aiSaid'), 'AI 解释 模拟', '16%'), await text(page, '.aiSaid'));
  if (args.shots) { await page.evaluate(() => document.querySelector('.aiSaid').scrollIntoView({ block: 'center' })); await page.screenshot({ path: `${OUT}/J5截图/AI解释-手机.png` }); }
  await tap(page, 'close'); await reopen(page); await go(page, 'observe'); await tap(page, 'watch:ai'); await tap(page, `sheet:observation:${STOCK}`); await settle(page); check(scope, '收回以后，旧的解释也没有了', !(await text(page, '.aiSaid'))); check(scope, '授权前后都没有外部请求', !page.sent.length, page.sent[0]); clean(scope, page); await context.close();
}
async function offline(browser) {
  const scope = '离线'; const context = await browser.createBrowserContext(); const page = await start(context); await writeRules(page, { stockMax: '16' }); await turnOn(page, 'scan'); await tap(page, 'watch:ai'); await page.setOfflineMode(true); await home(page); await tap(page, `sheet:observation:${STOCK}`); await settle(page);
  check(scope, '断网时没有解释，事实照常', !(await text(page, '.aiSaid')) && has(await text(page, '.layer'), '占净资产 16.9%', '超出上限的部分')); await tap(page, 'close'); await openBuy(page); await save(page); await toast(page, '已记下 · 买入'); const book = await stored(context); check(scope, '照常记账', !book || book.trades.some((item) => item.date === '2026-08-18')); await page.setOfflineMode(false); check(scope, '连上以后账还在', (await stored(context)).trades.some((item) => item.symbol === CMB && item.date === '2026-08-18')); check(scope, '没有外部请求', !page.sent.length, page.sent[0]); await context.close();
}
async function sizes(browser) {
  const scope = '尺寸';
  const look = async (page, name) => { const { wide, out, small } = await page.evaluate(() => { const root = document.querySelector('.layer:not([hidden]) .sheet') || document.querySelector('main'); const width = document.documentElement.clientWidth; const seen = [...root.querySelectorAll('*')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height && !node.closest('.tabs'); }); return { wide: document.documentElement.scrollWidth > width + 1, out: seen.filter((node) => { const box = node.getBoundingClientRect(); return box.right > width + 1 || box.left < -1; }).map((node) => node.className || node.tagName).slice(0, 3), small: [...root.querySelectorAll('button, summary, input, select, textarea')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height < 43.5 && !node.matches('.textBtn, .iconBtn, .section'); }).map((node) => node.className || node.name || node.tagName).slice(0, 3) }; }); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); check(scope, `${name} 点得到`, !small.length, small.join()); };
  const one = async ([index, [label, width, height]]) => {
    const context = await browser.createBrowserContext(); const page = await openPage(context, { width, height, scheme: index % 2 ? 'dark' : 'light' }); const shot = async (what) => { if (!args.shots || ![0, 1, 3].includes(index)) return; await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); }); await settle(page); await page.screenshot({ path: `${OUT}/J5截图/${what}-${label}.png` }); };
    await writeRules(page, { stockMax: '16' }); await turnOn(page, 'scan', 'weekly', 'monthly', 'quarterly', 'annual'); await page.evaluate(() => window.scrollTo(0, 0)); await look(page, `${label} 观察与复盘`); await shot('观察与复盘'); await go(page, 'home'); await look(page, `${label} 总览`); await shot('总览'); await tap(page, 'sheet:observation:*'); await look(page, `${label} 观察详情`); await shot('观察详情'); await tap(page, 'close'); await page.waitForFunction(() => !document.querySelector('.layer').open);
    await go(page, 'observe'); for (const [name, what] of [['monthly', '月度归因'], ['quarterly', '季度回看'], ['annual', '年度总结']]) { await tap(page, `sheet:observation:${name}-*`); await look(page, `${label} ${what}`); await shot(what); await tap(page, 'close'); await page.waitForFunction(() => !document.querySelector('.layer').open); }
    await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await settle(page); await look(page, `${label} 大字观察与复盘`); await tap(page, `sheet:observation:${STOCK}`); await look(page, `${label} 大字详情`); await tap(page, 'close'); clean(scope, page); await context.close();
  };
  // 一个浏览器里同时走三种屏幕
  const queue = [...SCREENS.entries()]; await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const item = queue.shift(); await one(item).catch((error) => check(scope, `${item[1][0]} 走完`, false, error.message.split('\n')[0])); } }));
}
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-observe-')); let server; let browser; const evidence = {};
const groups = { 默认: silent, 越线: crossing, 合约: options, 复盘: reviews, 授权: consent, 离线: offline, 尺寸: sizes }; const only = String(args.only || '').split(/[,，]/).filter(Boolean);
try {
  if (args.shots) await mkdir(`${OUT}/J5截图`, { recursive: true });
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } }); server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5343, strictPort: false } }); origin = `http://127.0.0.1:${server.httpServer.address().port}`; browser = await openBrowser();
  const queue = Object.entries(groups).filter(([name]) => !only.length || only.includes(name));
  await Promise.all([0, 1].map(async () => { while (queue.length) { const [name, run] = queue.shift(); const started = Date.now(); await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0])); const own = tally[name] || 0; evidence[name] = { 检查: own, 问题: problems.filter((item) => item.startsWith(`${name}：`)).length }; console.log(`${name}：${own} 项，问题 ${evidence[name].问题}，${((Date.now() - started) / 1000).toFixed(1)} 秒`); } }));
  if (args.write && !only.length) await writeFile(`${OUT}/J5-浏览器证据.json`, `${JSON.stringify({ 说明: '无头浏览器与合成账本。账本取自浏览器数据库，外部请求取自浏览器实际发出的。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`);
} finally { await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
