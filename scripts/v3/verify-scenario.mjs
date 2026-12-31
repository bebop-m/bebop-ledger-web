#!/usr/bin/env node
/* J3：在真实浏览器里走一遍展期和情景推演。npm run v3:scenario [-- --write] [--shots] [--only=展期,两台展期,情景,尺寸]
   展期看浏览器数据库里实际写成的内容；情景看走完以后数据库和本机存储有没有多出东西。只用合成账本和临时配置目录，只开一个浏览器，尺寸两种一起走。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { STORAGE_KEY } from '../../src/constants.js';
import { openBrowser, parseArgs } from './browser.mjs';

const args = parseArgs(); const OUT = 'docs/V3交付/J批'; const HK = '00700.HK';
const SCREENS = [['小手机', 320, 568], ['外屏', 382, 580], ['内屏竖放', 626, 890], ['实测外屏', 668, 950], ['内屏横放', 890, 626], ['实测横放', 950, 668]];
const problems = []; const tally = {}; let count = 0; let origin = '';
const check = (scope, name, passed, detail = '') => { count += 1; tally[scope] = (tally[scope] || 0) + 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 500)}）` : ''}`); };
const near = (left, right) => Math.abs(left - right) < 0.006;
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready');
async function openPage(context, { width = 390, height = 844, scheme = 'light', query = 'sample=normal' } = {}) {
  const page = await context.newPage(); page.setDefaultTimeout(8000); page.problems = [];
  page.on('pageerror', (error) => page.problems.push(error.message)); page.on('console', (message) => { if (message.type() === 'error') page.problems.push(message.text()); });
  await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.goto(`${origin}/v3.html?${query}#add`); await ready(page); return page;
}
const settle = (page) => page.evaluate(() => new Promise((resolve) => { setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 90); setTimeout(resolve, 260); }));
const go = async (page, hash) => { await page.evaluate((to) => { location.hash = to; }, hash); await settle(page); };
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const tapFirst = async (page, prefix) => { await page.evaluate((name) => { const node = document.querySelector(`.layer [data-a^="${name}"], main [data-a^="${name}"]`); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, prefix); await settle(page); };
const fill = async (page, values) => { await page.evaluate((all) => Object.entries(all).forEach(([name, value]) => { const input = document.querySelector('main form').elements.namedItem(name); input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); if (input.isConnected) input.dispatchEvent(new Event('change', { bubbles: true })); }), values); await settle(page); };
const text = (page, selector) => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const has = (shown, ...words) => words.every((word) => shown.replaceAll('-', '−').includes(word));
const toast = async (page, word) => { try { await page.waitForFunction((part) => document.querySelector('.toast')?.innerText.includes(part), { timeout: 5000, polling: 50 }, word); } catch { throw new Error(`没等到“${word}”：${await text(page, '.toast')} ${await text(page, 'form .formNote')} ${page.problems[0] || ''}`); } };
const save = (page, times = 1) => page.evaluate((all) => { const button = document.querySelector('main form .primary'); for (let turn = 0; turn < all; turn += 1) button.click(); }, times);
/* 另开一个没有脚本的同源页，直接读数据库。head 是写过几次，storage 是本机存储 */
async function stored(context) {
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/config.json`);
    return await page.evaluate(() => new Promise((resolve) => {
      const request = indexedDB.open('bebop-v3-preview:sample-normal'); request.onupgradeneeded = () => request.transaction.abort(); request.onerror = () => resolve(null);
      request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records', 'commits']); const [commits, records, keys] = [tx.objectStore('commits').getAll(), tx.objectStore('records').getAll(), tx.objectStore('records').getAllKeys()]; tx.oncomplete = () => { const names = [...db.objectStoreNames]; db.close(); const last = commits.result.sort((left, right) => right.revision - left.revision)[0]; resolve(last ? { book: JSON.parse(records.result[keys.result.indexOf(last.key)].text), all: JSON.stringify([names, commits.result, keys.result, records.result]), storage: JSON.stringify({ ...localStorage }) } : null); }; };
    }));
  } finally { await page.close(); }
}
const FORM = { expiry: '2026-08-28', strike: '145', contracts: '1', multiplier: '200', date: '2026-08-03', price: '5', fxRate: '1' };
async function opening(page, right = 'put', more = {}) {
  await go(page, 'add'); await tap(page, `form:open:option:${right}`); await tap(page, 'sheet:security:option');
  await page.evaluate(() => { const input = document.querySelector('.layer .search'); input.value = '00700'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(page); await tap(page, `form:pick:${HK}`);
  await fill(page, { ...FORM, ...more }); await save(page); await toast(page, '已记下');
}
const list = async (page) => { await go(page, 'holdings'); await tap(page, 'ui:tab:3'); };
const ROLL = { contracts: '1', price: '2', fee: '3', ref: 'B-1', expiry: '2026-09-25', strike: '140', newPrice: '4', newFee: '2', newRef: 'B-2', fxRate: '1' };
const fits = (page) => page.evaluate(() => { const root = document.querySelector('.layer:not([hidden]) .sheet') || document.querySelector('main'); const width = document.documentElement.clientWidth; const out = [...root.querySelectorAll('*')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height && !node.closest('.tabs') && (box.right > width + 1 || box.left < -1); }).map((node) => node.className || node.tagName); return { wide: document.documentElement.scrollWidth > width + 1, out: out.slice(0, 3) }; });

async function rolling(browser) {
  const scope = '展期'; const context = await browser.createBrowserContext(); const page = await openPage(context); await opening(page, 'put', { contracts: '2', fee: '10' }); const from = (await stored(context)).book;
  await list(page); await tapFirst(page, 'sheet:option:'); check(scope, '详情里有展期', (await text(page, '.layer')).includes('展期')); await tapFirst(page, 'form:open:option:roll:'); await fill(page, ROLL); const shown = await text(page, 'form .calculated');
  check(scope, '净收付和已实现分开写', has(shown, '买回付出 403.00', '新开收到 798.00', '净收付 +395.00', '买回的期权已实现 +592.00', '28,000.00'), shown);
  await fill(page, { newPrice: '' }); check(scope, '缺权利金时不给结果', !(await text(page, 'form .calculated')).includes('净收付')); await fill(page, { newPrice: '4' });
  await page.reload(); await ready(page); check(scope, '刷新后草稿还在', await page.evaluate(() => document.querySelector('form [name=newPrice]')?.value === '4'), await text(page, 'main'));
  await save(page, 3); await toast(page, '展期'); const { book } = await stored(context); const [next, old] = [book.options.find((item) => item.rolledFrom), book.options.find((item) => !item.rolledFrom)];
  check(scope, '连点三下只展一次：两张合约、一次买回、现金 +395、各有单号', book.options.length === 2 && old.events.length === 1 && near(book.currentCashCny - from.currentCashCny, 395) && old.events[0].ref === 'B-1' && next.ref === 'B-2' && next.rolledFrom.leg === old.events[0].id && book.trades.length === from.trades.length, book.currentCashCny - from.currentCashCny);
  await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); const back = (await stored(context)).book; check(scope, '一次撤销两笔都撤', back.options.length === 1 && !back.options[0].events.length && near(back.currentCashCny, from.currentCashCny));
  await go(page, 'revisions'); await tapFirst(page, 'sheet:revision:'); const past = await text(page, '.layer'); check(scope, '修订里是一条展期，能恢复', has(past, '展期', '净收付', '恢复'), past); await page.evaluate(() => document.querySelector('.layer .primary').click()); await toast(page, '已恢复'); check(scope, '恢复以后两笔都在', near((await stored(context)).book.currentCashCny - from.currentCashCny, 395));
  await go(page, 'home'); await list(page); await page.evaluate(() => { [...document.querySelectorAll('main [data-a^="sheet:option:"]')].at(-1).click(); }); await settle(page); const sheet = await text(page, '.layer'); check(scope, '新合约里看得到从哪来、一路净收付和累计结果', has(sheet, '最早的那张', '一路净收付 +1,390.00', '期权累计结果 +590.00'), sheet);
  check(scope, '没有报错', !page.problems.length, page.problems[0]); await context.close();
}
/* 两台设备各记了同一次展期，一台漏了新单号和费用（J3-01）。看云端里实际合成的内容 */
async function rolledOnTwo(browser) {
  const scope = '两台展期'; const context = await browser.createBrowserContext(); const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, raw) => localStorage.setItem(key, raw), STORAGE_KEY, sampleRaw(SAMPLES.find((item) => item.id === 'normal')));
  const phase = (page, word) => page.waitForFunction((part) => document.querySelector('.hero h2')?.innerText.includes(part), { timeout: 8000, polling: 50 }, word).then(() => true, () => false);
  const sync = async (page, device) => { await page.bringToFront(); await page.goto(`${origin}/v3.html${device ? '?device=2' : ''}#sync`); await page.reload(); await ready(page); await settle(page); };
  const cloud = () => plant.evaluate(() => new Promise((resolve) => { const request = indexedDB.open('bebop-v3-preview:local:cloud'); request.onsuccess = () => { const db = request.result; const read = db.transaction(['records']).objectStore('records').get('ledger'); read.onsuccess = () => { db.close(); resolve(JSON.parse(read.result.text).ledger); }; }; }));
  const one = await openPage(context, { query: '' }); await opening(one); await sync(one); await tap(one, 'form:enable'); await phase(one, '已同步'); const from = (await cloud()).currentCashCny;
  const two = await openPage(context, { query: 'device=2' }); await sync(two, '2'); await tap(two, 'form:enable'); check(scope, '两台都接上', await phase(two, '已同步'));
  const rollOn = async (page, more) => { await page.setOfflineMode(true); await page.bringToFront(); await list(page); await tapFirst(page, 'sheet:option:'); await tapFirst(page, 'form:open:option:roll:'); await fill(page, { ...ROLL, ...more }); await save(page); await toast(page, '展期'); await page.setOfflineMode(false); };
  await rollOn(one, { newRef: 'BROKER-0001' }); await rollOn(two, { newRef: '', newFee: '' }); await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '只停下来问一处', await phase(two, '1 处待选'), await text(two, 'main'));
  const cards = await two.evaluate(() => [...document.querySelectorAll('.version')].map((node) => node.innerText.replace(/\s+/g, ' '))); check(scope, '两张卡写出新合约差在哪里，不露整串单号', cards.length === 2 && cards.every((card) => has(card, '展期到', '新合约费用', '新合约单号', '新开收到')) && cards.join().includes('尾号 0001') && !cards.join().includes('BROKER'), cards.join(' ／ '));
  for (const [name, width, height] of [['小手机', 320, 568], ['外屏', 382, 580], ['内屏', 668, 950]]) { await two.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(two); const { wide, out } = await fits(two); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); if (args.shots) { await mkdir(`${OUT}/J3-01截图`, { recursive: true }); await two.screenshot({ path: `${OUT}/J3-01截图/两台展期-${name}.png`, fullPage: true }); } }
  await tap(two, 'form:pick:0:theirs'); await tap(two, 'form:resolve'); check(scope, '选一次就同步好', await phase(two, '已同步')); await sync(one); await phase(one, '已同步'); const book = await cloud();
  check(scope, '云端只有一次买回、一张新合约，现金 +395', book.options.length === 2 && book.options.flatMap((item) => item.events).length === 1 && near(book.currentCashCny - from, 395) && book.options.find((item) => item.rolledFrom)?.ref === 'BROKER-0001', `${book.options.length} 张 ${book.currentCashCny - from}`);
  check(scope, '没有报错', !one.problems.length && !two.problems.length, [...one.problems, ...two.problems][0]); await context.close();
}
/* 两台设备、一片模拟的云，各自离线记账 */
async function twoDesks(browser) {
  const context = await browser.createBrowserContext(); const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, raw) => localStorage.setItem(key, raw), STORAGE_KEY, sampleRaw(SAMPLES.find((item) => item.id === 'normal')));
  const phase = (page, word) => page.waitForFunction((part) => document.querySelector('.hero h2')?.innerText.includes(part), { timeout: 8000, polling: 50 }, word).then(() => true, () => false);
  const sync = async (page, device) => { await page.bringToFront(); await page.goto(`${origin}/v3.html${device ? '?device=2' : ''}#sync`); await page.reload(); await ready(page); await settle(page); };
  const cloud = () => plant.evaluate(() => new Promise((resolve) => { const request = indexedDB.open('bebop-v3-preview:local:cloud'); request.onsuccess = () => { const db = request.result; const read = db.transaction(['records']).objectStore('records').get('ledger'); read.onsuccess = () => { db.close(); resolve(JSON.parse(read.result.text).ledger); }; }; }));
  const newest = async (page) => { await page.bringToFront(); await list(page); await page.evaluate(() => { [...document.querySelectorAll('main [data-a^="sheet:option:"]')].at(-1).click(); }); await settle(page); };
  const finish = async (page, kind, values) => { await page.setOfflineMode(true); await newest(page); await tapFirst(page, `form:open:option:${kind}:`); await fill(page, { fxRate: '1', ...values }); await save(page); await toast(page, kind === 'close' ? '平仓' : '接货'); await page.setOfflineMode(false); };
  return { context, phase, sync, cloud, finish };
}
/* 同一次展期以后，一台平一张、另一台接一张（J3-04）。不用选，两笔都在；合起来超过张数的才停下来，卡上写清楚 */
async function partedOnTwo(browser) {
  const scope = '展期后各有成交'; const { context, phase, sync, cloud, finish } = await twoDesks(browser);
  const one = await openPage(context, { query: '' }); await opening(one, 'put', { contracts: '3' }); await sync(one); await tap(one, 'form:enable'); await phase(one, '已同步'); const from = (await cloud()).currentCashCny; const trades = (await cloud()).trades.length;
  const two = await openPage(context, { query: 'device=2' }); await sync(two, '2'); await tap(two, 'form:enable'); await phase(two, '已同步');
  for (const page of [one, two]) { await page.setOfflineMode(true); await page.bringToFront(); await list(page); await tapFirst(page, 'sheet:option:'); await tapFirst(page, 'form:open:option:roll:'); await fill(page, { ...ROLL, contracts: '3', ref: 'BROKER-C', newRef: 'BROKER-N' }); await save(page); await toast(page, '展期'); }
  const rolled = async () => { const book = await cloud(); return [book, book.options.find((item) => item.rolledFrom)]; };
  await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-FA' }); await finish(two, 'assign', { contracts: '1', ref: 'BROKER-FB' }); await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '不用选，自己接上', await phase(two, '已同步'), await text(two, 'main'));
  const [book, option] = await rolled(); check(scope, '云端一张新合约，平仓和接货都在，股票只有一份', book.options.length === 2 && option.events.map((item) => item.ref).sort().join() === 'BROKER-FA,BROKER-FB' && book.trades.length === trades + 1, `${book.options.length} ${option.events.length} ${book.trades.length}`);
  // 买回 3×200×2+3，新开 3×200×4−2，平一张 200，接一张 140×200
  check(scope, '现金和手算一样', near(book.currentCashCny - from, -1203 + 2398 - 200 - 28000), book.currentCashCny - from); await sync(one); await phase(one, '已同步');
  await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-X' }); await finish(two, 'assign', { contracts: '1', ref: 'BROKER-Y' }); await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '合起来超过张数，才停下来问', await phase(two, '1 处待选'), await text(two, 'main'));
  const cards = await text(two, '.conflict'); check(scope, '卡上写清怎么了结、几张、多少钱，不露单号', has(cards, '合起来比开仓的多', '买回平仓 ·', '1 张 · −¥200', '接货 ·', '1 张 · −¥28,000') && !cards.includes('BROKER'), cards);
  for (const [name, width, height] of [['小手机', 320, 568], ['外屏', 382, 580], ['内屏', 668, 950]]) { await two.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(two); const { wide, out } = await fits(two); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); if (args.shots) { await mkdir(`${OUT}/J3-04截图`, { recursive: true }); await two.screenshot({ path: `${OUT}/J3-04截图/张数冲突-${name}.png`, fullPage: true }); } }
  await tap(two, 'form:pick:0:theirs'); await tap(two, 'form:resolve'); check(scope, '选一次就同步好', await phase(two, '已同步')); const [, last] = await rolled(); check(scope, '留的是选的那边，前面两笔都在', last.events.map((item) => item.ref).sort().join() === 'BROKER-FA,BROKER-FB,BROKER-X', last.events.length);
  check(scope, '没有报错', !one.problems.length && !two.problems.length, [...one.problems, ...two.problems][0]); await context.close();
}
/* 早就同步过的合约，两台都记了同一张成交单，又各有一笔别的（J3-05）。一样的不问，填得不同的只问那一张 */
async function sharedOnTwo(browser) {
  const scope = '同步过的合约'; const { context, phase, sync, cloud, finish } = await twoDesks(browser); const refs = (book) => book.options[0].events.map((item) => item.ref).sort().join();
  const one = await openPage(context, { query: '' }); await opening(one, 'put', { contracts: '6' }); await sync(one); await tap(one, 'form:enable'); await phase(one, '已同步'); const from = (await cloud()).currentCashCny; const trades = (await cloud()).trades.length;
  const two = await openPage(context, { query: 'device=2' }); await sync(two, '2'); await tap(two, 'form:enable'); await phase(two, '已同步');
  await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-S' }); await finish(two, 'close', { contracts: '1', price: '1', ref: 'BROKER-S' }); await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-A' }); await finish(two, 'assign', { contracts: '1', ref: 'BROKER-B' });
  await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '重复的一字不差，不用选', await phase(two, '已同步'), await text(two, 'main'));
  const first = await cloud(); check(scope, '重复的只算一次，另外两笔都在，股票只有一份', refs(first) === 'BROKER-A,BROKER-B,BROKER-S' && first.trades.length === trades + 1, `${refs(first)} ${first.trades.length}`);
  // 平两张各 200，接一张 145×200
  check(scope, '现金和手算一样', near(first.currentCashCny - from, -400 - 29000), first.currentCashCny - from); await sync(one); await phase(one, '已同步');
  await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-T' }); await finish(two, 'close', { contracts: '1', price: '1.5', ref: 'BROKER-T' }); await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-C' }); await finish(two, 'close', { contracts: '1', price: '2', ref: 'BROKER-D' });
  await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '填得不同的只问那一张', await phase(two, '1 处待选'), await text(two, 'main'));
  const cards = await text(two, '.conflict'); check(scope, '卡上是那一张的两种记法，写明别的都留着，不露单号', has(cards, '只算一次', '别的成交都留着', '¥200', '¥300') && !cards.includes('两次开仓') && !cards.includes('BROKER'), cards);
  for (const [name, width, height] of [['小手机', 320, 568], ['外屏', 382, 580], ['内屏', 668, 950]]) { await two.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(two); const { wide, out } = await fits(two); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); if (args.shots) { await mkdir(`${OUT}/J3-05截图`, { recursive: true }); await two.screenshot({ path: `${OUT}/J3-05截图/只问重复的那张-${name}.png`, fullPage: true }); } }
  await tap(two, 'form:pick:0:mine'); await tap(two, 'form:resolve'); check(scope, '选一次就同步好', await phase(two, '已同步')); const last = await cloud();
  check(scope, '另外两笔都在，现金按选的那边', refs(last) === 'BROKER-A,BROKER-B,BROKER-C,BROKER-D,BROKER-S,BROKER-T' && near(last.currentCashCny - first.currentCashCny, -300 - 200 - 400), `${refs(last)} ${last.currentCashCny - first.currentCashCny}`);
  check(scope, '没有报错', !one.problems.length && !two.problems.length, [...one.problems, ...two.problems][0]); await context.close();
}
/* 同一张合约上只有一处说法不同（J3-06）：开仓费用、一次了结删了又改、没有单号的展期，各问各的，另记的两笔都在 */
async function onlyThere(browser) {
  const scope = '只问一处'; const { context, phase, sync, cloud, finish } = await twoDesks(browser); const refs = (book) => book.options.flatMap((item) => item.events).map((item) => item.ref).filter(Boolean).sort().join();
  const one = await openPage(context, { query: '' }); await opening(one, 'put', { contracts: '9' }); await sync(one); await tap(one, 'form:enable'); await phase(one, '已同步'); const from = (await cloud()).currentCashCny; const trades = (await cloud()).trades.length;
  const two = await openPage(context, { query: 'device=2' }); await sync(two, '2'); await tap(two, 'form:enable'); await phase(two, '已同步');
  const offline = async (page, steps) => { await page.setOfflineMode(true); await page.bringToFront(); await list(page); await page.evaluate(() => { [...document.querySelectorAll('main [data-a^="sheet:option:"]')].at(-1).click(); }); await settle(page); await steps(); await page.setOfflineMode(false); };
  const looks = async (name) => { for (const [label, width, height] of [['小手机', 320, 568], ['外屏', 382, 580], ['内屏', 668, 950]]) { await two.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(two); const { wide, out } = await fits(two); check(scope, `${name} ${label} 不溢出`, !wide && !out.length, out.join()); if (args.shots) { await mkdir(`${OUT}/J3-06截图`, { recursive: true }); await two.screenshot({ path: `${OUT}/J3-06截图/${name}-${label}.png`, fullPage: true }); } } };
  const meet = async () => { await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '只有一处待选', await phase(two, '1 处待选'), await text(two, 'main')); return text(two, '.conflict'); };
  const choose = async (side) => { await tap(two, `form:pick:0:${side}`); await tap(two, 'form:resolve'); check(scope, '选一次就同步好', await phase(two, '已同步'), await text(two, 'main')); const book = await cloud(); await sync(one); await phase(one, '已同步'); return book; };
  for (const [page, fee] of [[one, '3'], [two, '4']]) await offline(page, async () => { await tapFirst(page, 'form:open:option:edit:'); await fill(page, { fee }); await save(page); await toast(page, '已'); });
  await finish(one, 'close', { contracts: '1', price: '1', ref: 'BROKER-A' }); await finish(two, 'assign', { contracts: '1', ref: 'BROKER-B' }); let cards = await meet(); check(scope, '开仓卡只写开仓的费用，不列了结', has(cards, '开仓填得不一样', '各次了结都留着', '3.00', '4.00') && !cards.includes('29,000') && !cards.includes('BROKER'), cards); await looks('开仓不同');
  let book = await choose('theirs'); check(scope, '两笔都在，现金按选的费用', refs(book) === 'BROKER-A,BROKER-B' && book.trades.length === trades + 1 && near(book.currentCashCny - from, -3 - 200 - 29000), `${refs(book)} ${book.currentCashCny - from}`); let last = book.currentCashCny;
  await offline(one, async () => { await tapFirst(one, 'form:open:option:roll:'); await fill(one, { ...ROLL, ref: '', newRef: '' }); await save(one); await toast(one, '展期'); }); await offline(two, async () => { await tapFirst(two, 'form:open:option:roll:'); await fill(two, { ...ROLL, ref: '', newRef: '', strike: '139' }); await save(two); await toast(two, '展期'); });
  cards = await meet(); check(scope, '展期能答一次用哪边的，也能答两次', has(cards, '是同一次，用这台设备的', '是同一次，用云端的', '是两次，都留着', '139.00', '140.00'), cards); await looks('展期不同'); book = await choose('mine');
  check(scope, '只留一次展期，前面两笔不动', refs(book) === 'BROKER-A,BROKER-B' && book.options.filter((item) => item.rolledFrom).map((item) => item.strike).join() === '139' && near(book.currentCashCny - last, 395), `${book.options.length} ${book.currentCashCny - last}`);
  check(scope, '没有报错', !one.problems.length && !two.problems.length, [...one.problems, ...two.problems][0]); await context.close();
}
/* 只有一台更正了每张股数，另一台没联网、照旧的接了货又展期（J3-07）：不问，股数、现金和新合约都按更正后的 */
async function oneSided(browser) {
  const scope = '单方更正'; const { context, phase, sync, cloud, finish } = await twoDesks(browser);
  const one = await openPage(context, { query: '' }); await opening(one, 'put', { contracts: '4' }); await sync(one); await tap(one, 'form:enable'); await phase(one, '已同步'); const start = await cloud();
  const two = await openPage(context, { query: 'device=2' }); await sync(two, '2'); await tap(two, 'form:enable'); await phase(two, '已同步');
  const offline = async (page, steps) => { await page.setOfflineMode(true); await page.bringToFront(); await list(page); await page.evaluate(() => { [...document.querySelectorAll('main [data-a^="sheet:option:"]')].at(-1).click(); }); await settle(page); await steps(); await page.setOfflineMode(false); };
  await offline(one, async () => { await tapFirst(one, 'form:open:option:edit:'); await fill(one, { multiplier: '100' }); await save(one); await toast(one, '已'); });
  await finish(two, 'assign', { contracts: '1', ref: 'BROKER-B' }); await offline(two, async () => { await tapFirst(two, 'form:open:option:roll:'); await fill(two, ROLL); await save(two); await toast(two, '展期'); });
  await sync(one); await phase(one, '已同步'); await sync(two, '2'); check(scope, '不用选，直接同步好', await phase(two, '已同步'), await text(two, 'main')); await sync(one); await phase(one, '已同步'); const book = await cloud();
  const known = new Set(start.trades.map((item) => item.id)); const fresh = book.trades.filter((item) => !known.has(item.id)); check(scope, '接货是 100 股', fresh.length === 1 && fresh[0].shares === 100 && fresh[0].price === 145, JSON.stringify(fresh.map(({ shares, price }) => [shares, price])));
  check(scope, '两张合约都是每张 100 股', book.options.length === 2 && book.options.every((item) => item.multiplier === 100), book.options.map((item) => item.multiplier).join());
  const roll = book.options.find((item) => item.rolledFrom); const close = book.options.flatMap((item) => item.events).find((item) => item.kind === 'close'); const premium = roll.price * roll.contracts * 100 - roll.fee - close.price * close.contracts * 100 - close.fee;
  check(scope, '现金和手算一样', near(book.currentCashCny - start.currentCashCny, -5 * 4 * 100 - 14500 + premium), book.currentCashCny - start.currentCashCny);
  check(scope, '没有报错', !one.problems.length && !two.problems.length, [...one.problems, ...two.problems][0]); await context.close();
}
/* 一台把合约换成了另一只证券，另一台没联网、照旧的买回一张（J3-08）：停下来问，两种样子都看得清，没选以前谁的账都不动 */
async function swapped(browser) {
  const scope = '换了证券'; const { context, phase, sync, cloud, finish } = await twoDesks(browser);
  const one = await openPage(context, { query: '' }); await opening(one, 'put', { contracts: '4' }); await sync(one); await tap(one, 'form:enable'); await phase(one, '已同步'); const start = await cloud();
  const two = await openPage(context, { query: 'device=2' }); await sync(two, '2'); await tap(two, 'form:enable'); await phase(two, '已同步');
  await one.setOfflineMode(true); await one.bringToFront(); await list(one); await tapFirst(one, 'sheet:option:'); await tapFirst(one, 'form:open:option:edit:'); await tap(one, 'sheet:security:option');
  await one.evaluate(() => { const input = document.querySelector('.layer .search'); input.value = '09988'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(one); await one.evaluate(() => { document.querySelector('.layer [data-a^="form:pick:09988"]').click(); }); await settle(one); await fill(one, { multiplier: '200' }); await save(one); await toast(one, '更正'); await one.setOfflineMode(false);
  await finish(two, 'close', { contracts: '1', price: '1', ref: 'BROKER-B' }); await sync(one); await phase(one, '已同步'); const middle = await cloud(); await sync(two, '2'); check(scope, '停下来问，只有一处', await phase(two, '1 处待选'), await text(two, 'main')); check(scope, '没选以前，云端不动', JSON.stringify(await cloud()) === JSON.stringify(middle));
  const cards = await text(two, '.conflict'); check(scope, '卡上看得出是哪两只证券、那次买回和金额，不露单号', has(cards, '腾讯控股', '09988.HK', '买回平仓', '¥200') && !cards.includes('BROKER'), cards);
  for (const [name, width, height] of [['小手机', 320, 568], ['外屏', 382, 580], ['内屏', 668, 950]]) { await two.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(two); const { wide, out } = await fits(two); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); if (args.shots) { await mkdir(`${OUT}/J3-08截图`, { recursive: true }); await two.screenshot({ path: `${OUT}/J3-08截图/换了证券-${name}.png`, fullPage: true }); } }
  await tap(two, 'form:pick:0:mine'); await tap(two, 'form:resolve'); check(scope, '选一次就同步好', await phase(two, '已同步'), await text(two, 'main')); const book = await cloud();
  check(scope, '留的是选的那边，现金和手算一样', book.options.length === 1 && book.options[0].symbol === HK && book.options[0].events.length === 1 && near(book.currentCashCny - start.currentCashCny, -200), `${book.options[0].symbol} ${book.currentCashCny - start.currentCashCny}`);
  await sync(one); check(scope, '另一台跟上，不再问', await phase(one, '已同步')); check(scope, '没有报错', !one.problems.length && !two.problems.length, [...one.problems, ...two.problems][0]); await context.close();
}
async function imagining(browser) {
  const scope = '情景'; const context = await browser.createBrowserContext(); const page = await openPage(context); await opening(page); await opening(page, 'call', { strike: '150', price: '3', expiry: '2026-09-25' }); await list(page); const before = await stored(context);
  await tap(page, 'go:scenario'); check(scope, '先看现在的样子', has(await text(page, 'main'), '现在', '净资产', '最大单股') && !(await text(page, 'main')).includes('要准备的钱'), await text(page, 'main'));
  const real = await text(page, '.sceneOut'); await tap(page, 'ui:scene:1'); const put = await text(page, 'main'); check(scope, 'Put 全接货：0 → 200 股，要 29,000 港元，9 月 1 日交收', has(put, '前后对照', '0 → 200 股', '−29,000.00 港元', '9 月 1 日交收', '最多要先准备 29,000.00 港元'), put);
  await tap(page, 'ui:scene:2'); const call = await text(page, 'main'); check(scope, 'Call 没有股票：写明差 200 股要买来交，不出现负持股', has(call, '差 200 股要买来交', '买来补交 200 股') && !/[−-]\d+ 股/.test(call), call);
  await tap(page, 'ui:scene:3'); const picks = await page.evaluate(() => [...document.querySelectorAll('form [name^="pick:"]')].map((node) => node.name)); await fill(page, Object.fromEntries(picks.map((name) => [name, '1']))); const both = await text(page, 'main');
  check(scope, '自选两张：最后净收 1,000，仍要先准备 29,000', has(both, '全部收付以后 +1,000.00 港元', '最多要先准备 29,000.00 港元'), both);
  await page.evaluate(() => { document.querySelector('details.more').open = true; }); await fill(page, { [`price:${HK}`]: '100', 'cash:HKD': '10000' }); const typed = await text(page, 'main'); check(scope, '填了余额就写差多少，正在填的格子还在', has(typed, '最多差 19,000.00 港元') && await page.evaluate(() => document.activeElement.name === 'cash:HKD'), typed);
  await tap(page, 'ui:scene:0'); check(scope, '回到“当前”就是真实现价，和进来时一字不差', await text(page, '.sceneOut') === real, await text(page, '.sceneOut')); await tap(page, 'ui:scene:3'); check(scope, '切回来，假设还在', has(await text(page, 'main'), '最多差 19,000.00 港元'));
  await tap(page, 'ui:base:1'); check(scope, '换比例口径，填的还在', await page.evaluate(() => document.querySelector('[name="cash:HKD"]').value === '10000') && (await text(page, 'main')).includes('占股票市值'));
  await tap(page, 'mask'); const hidden = await page.evaluate(() => document.querySelector('main').innerHTML); check(scope, '遮住时不留数字和填写的内容', !/29,000|19,000|10000|145|name="/.test(hidden)); await tap(page, 'mask');
  const after = await stored(context); check(scope, '走完一圈，数据库和本机存储一个字没变', after.all === before.all && after.storage === before.storage); await page.reload(); await ready(page); check(scope, '填的不留下来', !(await text(page, 'main')).includes('19,000'));
  check(scope, '没有报错', !page.problems.length, page.problems[0]); await context.close();
}
async function sizes(browser) {
  const scope = '尺寸';
  // 同一个浏览器里两种尺寸一起走
  const queue = [...SCREENS.entries()];
  await Promise.all([0, 1].map(async () => { while (queue.length) { const [index, [label, width, height]] = queue.shift();
    const context = await browser.createBrowserContext(); const page = await openPage(context, { width, height, scheme: index % 2 ? 'dark' : 'light' }); await opening(page); await opening(page, 'call', { strike: '150', price: '3', expiry: '2026-09-25' });
    const look = async (name) => { for (const large of [false, true]) { await page.evaluate((on) => { document.documentElement.style.fontSize = on ? '130%' : ''; }, large); await settle(page); const { wide, out } = await fits(page); check(scope, `${label} ${name}${large ? ' 大字' : ''} 不溢出`, !wide && !out.length, out.join()); } await page.evaluate(() => { document.documentElement.style.fontSize = ''; }); };
    const shot = async (name) => { if (!args.shots || !['小手机', '外屏', '实测外屏', '实测横放'].includes(label)) return; await mkdir(`${OUT}/J3截图`, { recursive: true }); await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); window.scrollTo(0, 0); }); await settle(page); await page.screenshot({ path: `${OUT}/J3截图/${label}-${name}.png`, fullPage: name !== '展期详情' }); };
    await list(page); await look('列表'); await shot('列表'); await tap(page, 'go:scenario'); for (const [scene, name] of [[1, 'Put 全接货'], [3, '自选']]) { await tap(page, `ui:scene:${scene}`); if (scene === 3) { const names = await page.evaluate(() => [...document.querySelectorAll('form [name^="pick:"]')].map((node) => node.name)); await fill(page, Object.fromEntries(names.map((one) => [one, '1']))); await page.evaluate(() => { document.querySelector('details.more').open = true; }); } await look(name); await shot(name); }
    await list(page); await tapFirst(page, 'sheet:option:'); await tapFirst(page, 'form:open:option:roll:'); await fill(page, ROLL); await look('展期'); await shot('展期'); await save(page); await toast(page, '展期'); await go(page, 'home'); await list(page); await page.evaluate(() => { [...document.querySelectorAll('main [data-a^="sheet:option:"]')].at(-1).click(); }); await settle(page); await look('展期详情'); await shot('展期详情');
    check(scope, `${label} 没有报错`, !page.problems.length, page.problems[0]); await context.close();
  } }));
}
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-scenario-')); let server; let browser; const evidence = {};
const groups = { 展期: rolling, 两台展期: rolledOnTwo, 展期后各有成交: partedOnTwo, 同步过的合约: sharedOnTwo, 只问一处: onlyThere, 单方更正: oneSided, 换了证券: swapped, 情景: imagining, 尺寸: sizes }; const only = String(args.only || '').split(',').filter((name) => groups[name]);
try {
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } }); server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5341, strictPort: false } }); origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await openBrowser();
  for (const [name, run] of Object.entries(groups)) { if (only.length && !only.includes(name)) continue; await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0])); evidence[name] = { 项数: tally[name] || 0, 未通过: problems.filter((item) => item.startsWith(name)).length }; console.log(name, evidence[name]); }
  if (args.write && !only.length) await writeFile(`${OUT}/J3-浏览器证据.json`, `${JSON.stringify({ 说明: '无头浏览器与合成账本。展期取自浏览器数据库里实际写成的内容；情景比对走完前后的数据库和本机存储。', 合计: count, 分组: evidence, 问题: problems }, null, 2)}\n`);
} finally { await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
