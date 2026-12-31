#!/usr/bin/env node
/* J4：在真实浏览器里写模型、理由和判断。npm run v3:decisions [-- --write] [--shots] [--only=模型,理由,判断,整改,两台,支出,尺寸]
   看浏览器数据库里实际写成的内容。只用合成账本和临时配置目录，只开一个浏览器。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { openBrowser, parseArgs } from './browser.mjs';

const args = parseArgs(); const OUT = 'docs/V3交付/J批'; const CMB = '600036.SH';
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

async function modeling(browser) {
  const scope = '模型'; const context = await browser.createBrowserContext(); const page = await openPage(context);
  await go(page, 'settings'); await tap(page, 'go:model'); check(scope, '没有模型时说清是什么', has(await text(page, 'main'), '还没有投资模型', '没写的就是没设')); await tap(page, 'form:open:rules');
  await save(page); check(scope, '一条没写不让存', has(await text(page, 'form .formNote'), '至少写一条')); await fill(page, { stockMax: '10', cashFloor: '20000', core: '看得懂\n愿意拿十年' }); await page.reload(); await ready(page); check(scope, '刷新后草稿还在', await page.evaluate(() => document.querySelector('form [name=core]')?.value === '看得懂\n愿意拿十年'));
  await save(page, 3); await toast(page, '已记下 · 投资模型'); const { investModels: [first], currentCashCny } = await stored(context); check(scope, '连点三下只存一版', (await stored(context)).investModels.length === 1 && first.stockMax === 10 && first.incomeMax === null);
  check(scope, '回到模型页，看得到设了什么、没设什么', has(await text(page, 'main'), '现在用的', '单只上限', '10%', '¥20,000', '没设：打工仓怎么算'), await text(page, 'main'));
  await tap(page, 'form:open:rules'); check(scope, '改的时候带出现在这版', await page.evaluate(() => document.querySelector('form [name=stockMax]').value === '10')); await fill(page, { stockMax: '12', date: '2026-02-02' }); check(scope, '补写以前的会标明', has(await text(page, 'form .calculated'), '补记'), await text(page, 'form .calculated')); await save(page); await toast(page, '已记下');
  const two = await stored(context); check(scope, '旧的一版一字不动', two.investModels.length === 2 && JSON.stringify(two.investModels.find((item) => item.id === first.id)) === JSON.stringify(first) && two.currentCashCny === currentCashCny);
  await tap(page, `sheet:model:*`); check(scope, '以往的版本点得开，写明补记', has(await text(page, '.layer'), '写于', '补记', '12%'), await text(page, '.layer')); await tap(page, 'close');
  await tap(page, 'form:stop'); await toast(page, '已记下 · 停用投资模型'); check(scope, '停用后以前的还在', has(await text(page, 'main'), '已停用', '重新启用', '以往的版本')); await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); check(scope, '撤销停用，回到原来那版', has(await text(page, 'main'), '现在用的', '10%'), await text(page, 'main'));
  clean(scope, page); await context.close();
}
async function reasoning(browser) {
  const scope = '理由'; const context = await browser.createBrowserContext(); const page = await openPage(context); const from = await openBuy(page);
  check(scope, '默认收着，不写也能存', await page.evaluate(() => !document.querySelector('details.why').open)); await save(page); await toast(page, '已记下'); check(scope, '没写的不多记录', !('decisions' in await stored(context)), from);
  await openBuy(page); await fill(page, { whyTag: 'price', whyText: '跌到心里的价' }); await save(page, 3); await toast(page, '已记下 · 买入'); const book = await stored(context); check(scope, '一次保存，买入和理由各一条', book.decisions?.length === 1 && book.trades.filter((item) => item.symbol === CMB && item.date === '2026-08-18').length === 2 && book.decisions[0].link.id === book.trades[0].id);
  await go(page, 'records'); await tap(page, `sheet:trade:${book.decisions[0].link.id}`); check(scope, '买入详情里看得到', has(await text(page, '.layer'), '价格合适 · 跌到心里的价', '理由')); await tap(page, `edit:trade:${book.decisions[0].link.id}`); check(scope, '更正时带出来', await page.evaluate(() => document.querySelector('details.why').open && document.querySelector('form [name=whyTag]').value === 'price'));
  await fill(page, { shares: '300', whyText: '改了说法' }); await save(page); await toast(page, '已更正'); await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); const back = await stored(context); check(scope, '撤销更正，股数和理由一起回去', back.decisions[0].text === '跌到心里的价' && back.trades.find((item) => item.id === book.decisions[0].link.id).shares === 100, JSON.stringify(back.decisions));
  const old = back.trades.filter((item) => item.date < '2026-08-01' && item.symbol === CMB)[0] || back.trades.find((item) => item.date < '2026-08-01'); await go(page, 'records'); await tap(page, `sheet:trade:${old.id}`); await tap(page, 'form:open:thought:why:*'); await fill(page, { tag: 'plan' }); check(scope, '补以前的，存之前就写明会标补记', has(await text(page, 'form .calculated'), '8 月 18 日补记')); await save(page); await toast(page, '已记下 · 理由');
  await tap(page, `sheet:trade:${old.id}`); check(scope, '详情里标着补记', has(await text(page, '.layer'), '照模型执行', '8 月 18 日补记')); const after = await stored(context); check(scope, '补理由不动那笔和现金', JSON.stringify(after.trades.find((item) => item.id === old.id)) === JSON.stringify(old) && after.currentCashCny === back.currentCashCny);
  clean(scope, page); await context.close();
}
async function openBuy(page) { await go(page, 'add'); await tap(page, 'form:open:trade:buy'); await tap(page, 'sheet:security:buy'); await page.evaluate(() => { const input = document.querySelector('.layer .search'); input.value = '600036'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(page); await tap(page, `form:pick:${CMB}`); await fill(page, { shares: '100', price: '40' }); return text(page, '.calculated'); }
async function judging(browser) {
  const scope = '判断'; const context = await browser.createBrowserContext(); const page = await openPage(context); await go(page, 'holdings'); await tap(page, `company:${CMB}`); await tap(page, `story:${CMB}`); await tap(page, `form:open:thought:new:${CMB}`);
  await save(page); check(scope, '没写内容不让存', has(await text(page, 'form .formNote'), '写一句就行')); await fill(page, { text: '息差见底，<b>分红</b>稳', wrong: '不良连升两季' }); await save(page); await toast(page, '已记下 · 判断'); const { decisions: [own] } = await stored(context); check(scope, '写的话原样存，不当成标记', own.text === '息差见底，<b>分红</b>稳' && own.createdOn === '2026-08-18' && await page.evaluate(() => !document.querySelector('.words b')));
  const shown = await text(page, 'main'); check(scope, '回到时间线，判断、买卖在一起', has(shown, '最近的判断', '息差见底', '不良连升两季', '买入'), shown); await tap(page, `sheet:decision:${own.id}`); await tap(page, `form:open:thought:edit:${own.id}`); await tap(page, 'form:remove'); await toast(page, '已删除 · 判断'); check(scope, '删掉留标记', (await stored(context)).recordTombstones.decisionIds.includes(own.id)); await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); check(scope, '撤销删除，又回来了', (await stored(context)).decisions.length === 1);
  await go(page, 'home'); await tap(page, 'mask'); await go(page, 'holdings'); await tap(page, `company:${CMB}`); await tap(page, `story:${CMB}`); check(scope, '隐藏金额时写的话也遮住，读屏也拿不到', !/息差|不良/.test(await page.evaluate(() => document.querySelector('main').outerHTML))); clean(scope, page); await context.close();
}
/* 首轮整改：同一天改版不换旧决定，更正和理由从哪里撤都成对，判断改日期后指标写明哪天的 */
async function fixes(browser) {
  const scope = '整改'; const modelIn = (page) => page.evaluate(() => { const node = document.querySelector('.layer [data-a^="sheet:model:"]'); return node ? [node.dataset.a.split(':')[2], node.querySelector('strong').textContent] : []; });
  for (const [from, to] of [['甲', '乙'], ['', '乙'], ['甲', '']]) {
    const name = `理由“${from}”改“${to}”`; const context = await browser.createBrowserContext(); const page = await openPage(context); await go(page, 'model'); await tap(page, 'form:open:rules'); await fill(page, { stockMax: '10' }); await save(page); await toast(page, '已记下 · 投资模型');
    await openBuy(page); if (from) await fill(page, { whyText: from }); await save(page); await toast(page, '已记下 · 买入'); const book = await stored(context); const { id } = book.trades[0]; const read = (one) => JSON.stringify([one.trades.find((item) => item.id === id).shares, one.decisions?.find((item) => item.link?.id === id)?.text || '', one.currentCashCny]); const first = read(book);
    await go(page, 'model'); await tap(page, 'form:open:rules'); await fill(page, { stockMax: '15' }); await save(page); await toast(page, '已记下 · 投资模型'); await go(page, 'records'); await tap(page, `sheet:trade:${id}`); check(scope, `${name} 当天改版后，早先的买入仍对应原来那版`, (await modelIn(page)).join() === `${book.investModels[0].id},当时的投资模型`, (await modelIn(page)).join());
    await tap(page, `edit:trade:${id}`); await fill(page, { shares: '300', whyText: to }); await save(page); await toast(page, '已更正'); const later = await stored(context); const second = read(later); const edit = later.revisions.findLast((item) => item.family === 'trades').id;
    await page.reload(); await ready(page); await go(page, 'revisions'); check(scope, `${name} 一次更正只列一行`, await page.evaluate((own) => document.querySelectorAll(`main [data-a^="sheet:revision:${own}"]`).length === 1, edit)); await tap(page, `sheet:revision:${edit}`); check(scope, `${name} 修订里写明理由怎么改的`, has(await text(page, '.layer'), `理由 ${from || '无'} → ${to || '无'}`), await text(page, '.layer'));
    await tap(page, 'undo:*'); await toast(page, '已撤销'); check(scope, `${name} 从修订历史撤，一起退`, read(await stored(context)) === first, read(await stored(context)));
    const back = (await stored(context)).revisions.findLast((item) => item.family === 'trades').id; await page.reload(); await ready(page); await go(page, 'revisions'); await tap(page, `sheet:revision:${back}`); await tap(page, 'undo:*'); await toast(page, '已恢复'); check(scope, `${name} 恢复，一起回来`, read(await stored(context)) === second, read(await stored(context))); clean(scope, page); await context.close();
  }
  for (const [label, width, height] of [SCREENS[0], SCREENS[3]]) {
    const context = await browser.createBrowserContext(); const page = await openPage(context, { width, height }); await go(page, `holdings`); await tap(page, `company:${CMB}`); await tap(page, `story:${CMB}`); await tap(page, `form:open:thought:new:${CMB}`); await fill(page, { text: '息差见底，分红稳定' }); await save(page); await toast(page, '已记下 · 判断'); check(scope, `${label} 当天写的，指标算当时`, (await text(page, 'main')).includes('当时 2025 年报'));
    await tap(page, 'sheet:decision:*'); await tap(page, 'form:open:thought:edit:*'); await fill(page, { date: '2026-06-05' }); await save(page); await toast(page, '已更正'); await go(page, 'home'); await go(page, 'holdings'); await tap(page, `company:${CMB}`); await tap(page, `story:${CMB}`); const shown = await text(page, 'main'); check(scope, `${label} 改到以前，摘要标补记，指标写明哪天`, has(shown, '6 月 5 日 · 8 月 18 日补记', '8 月 18 日的指标') && !shown.includes('当时 2025'), shown);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && [...document.querySelectorAll('main .section, main .storyItem *')].every((node) => node.getBoundingClientRect().right <= document.documentElement.clientWidth + 1)); check(scope, `${label} 不溢出`, await fits()); if (args.shots) { await page.evaluate(() => document.querySelector('.toast')?.remove()); await page.screenshot({ path: `${OUT}/J4截图/整改-判断改到以前-${label}.png` }); }
    await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await settle(page); check(scope, `${label} 大字不溢出`, await fits()); clean(scope, page); await context.close();
  }
}
/* 二轮整改：第一台写了模型，第二台没收到就记账。两台都在同一个浏览器里，云端也在隔离库里 */
async function apart(browser) {
  const scope = '两台';
  const meet = async (page) => { await page.bringToFront(); await go(page, 'home'); await go(page, 'settings'); await tap(page, 'go:sync'); if (await page.$('[data-a="form:enable"]')) await tap(page, 'form:enable'); await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 2600); })); await page.waitForFunction(() => document.querySelector('main').innerText.includes('已同步'), { polling: 100 }); await settle(page); };
  for (const [label, width, height] of [SCREENS[0], SCREENS[3]]) {
    const context = await browser.createBrowserContext(); const one = await openPage(context, { width, height }); const two = await openPage(context, { width, height, second: true }); await meet(one); await meet(two); await two.setOfflineMode(true);
    await one.bringToFront(); await go(one, 'model'); await tap(one, 'form:open:rules'); await fill(one, { stockMax: '15' }); await save(one); await toast(one, '已记下 · 投资模型'); await meet(one);
    await two.bringToFront(); await openBuy(two); await fill(two, { whyText: '合成理由' }); await save(two); await toast(two, '已记下 · 买入'); await go(two, 'records'); await tap(two, 'sheet:trade:*'); check(scope, `${label} 没收到时，详情里没有模型`, !(await two.$('.layer [data-a^="sheet:model:"]'))); await tap(two, 'close'); await two.setOfflineMode(false); await meet(two); await meet(one); await meet(two);
    for (const [name, page] of [['第一台', one], ['第二台', two]]) {
      await page.bringToFront(); await go(page, 'records'); await tap(page, 'sheet:trade:*'); const shown = await text(page, '.layer'); check(scope, `${label} ${name} 收到以后，不说成当时的模型`, has(shown, '合成理由', '还没同步到的投资模型', '那台设备还没收到') && !shown.includes('当时的投资模型'), shown);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && [...document.querySelectorAll('.layer:not([hidden]) .sheet *')].every((node) => node.getBoundingClientRect().right <= document.documentElement.clientWidth + 1)); check(scope, `${label} ${name} 不溢出`, await fits());
      if (args.shots && page === two) { await page.evaluate(() => { document.querySelector('.toast')?.remove(); document.querySelector('.layer [data-a^="sheet:model:"]').scrollIntoView({ block: 'center' }); }); await settle(page); await page.screenshot({ path: `${OUT}/J4截图/二轮整改-没同步到的模型-${label}.png` }); }
      await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await settle(page); check(scope, `${label} ${name} 大字不溢出`, await fits()); await page.evaluate(() => { document.documentElement.style.fontSize = ''; }); await tap(page, 'sheet:model:*'); check(scope, `${label} ${name} 点得开那一版`, has(await text(page, '.layer'), '15%'), await text(page, '.layer')); await tap(page, 'close');
    }
    const listed = () => two.evaluate(() => [...document.querySelectorAll('main [data-a^="sheet:trade:"]')].map((node) => node.dataset.a)); const old = await listed(); await openBuy(two); await save(two); await toast(two, '已记下 · 买入'); await go(two, 'records'); await tap(two, (await listed()).find((item) => !old.includes(item))); check(scope, `${label} 收到以后新记的，照常对应当时的模型`, has(await text(two, '.layer'), '当时的投资模型'), await text(two, '.layer')); clean(scope, one); clean(scope, two); await context.close();
  }
}
async function living(browser) {
  const scope = '支出'; const context = await browser.createBrowserContext(); const page = await openPage(context); await go(page, 'add'); await tap(page, 'form:open:cash:deposit'); check(scope, '入金没有用途', await page.evaluate(() => !document.querySelector('[name=use]'))); await tap(page, 'form:type:withdrawal'); await fill(page, { amountCny: '300', use: 'living' }); await save(page); await toast(page, '已记下 · 生活支出');
  const { cashFlows } = await stored(context); check(scope, '存成出金，另标用途', cashFlows.some((item) => item.use === 'living' && item.type === 'withdrawal' && item.amountCny === 300)); await go(page, 'records'); check(scope, '流水里叫生活支出', has(await text(page, 'main'), '生活支出')); check(scope, '流水列表不多别的行', await page.evaluate(() => !document.querySelector('main [data-a^="sheet:moneyUses"]'))); await go(page, 'add'); await tap(page, 'form:open:cash:withdrawal'); await tap(page, 'sheet:moneyUses'); check(scope, '去向里分开列，只比记过的月份', has(await text(page, '.layer'), '转出投资账户', '生活支出 ¥300', '股息够花多少', '8 月'), await text(page, '.layer')); clean(scope, page); await context.close();
}
async function sizes(browser) {
  const scope = '尺寸';
  const look = async (page, name) => { const { wide, out, small } = await page.evaluate(() => { const root = document.querySelector('.layer:not([hidden]) .sheet') || document.querySelector('main'); const width = document.documentElement.clientWidth; const seen = [...root.querySelectorAll('*')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height && !node.closest('.tabs'); }); return { wide: document.documentElement.scrollWidth > width + 1, out: seen.filter((node) => { const box = node.getBoundingClientRect(); return box.right > width + 1 || box.left < -1; }).map((node) => node.className || node.tagName).slice(0, 3), small: [...root.querySelectorAll('button, summary, input, select, textarea')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && box.height < 43.5 && !node.matches('.textBtn, .iconBtn, .section'); }).map((node) => node.className || node.name || node.tagName).slice(0, 3) }; }); check(scope, `${name} 不溢出`, !wide && !out.length, out.join()); check(scope, `${name} 点得到`, !small.length, small.join()); };
  const one = async ([label, width, height], index) => {
    const context = await browser.createBrowserContext(); const page = await openPage(context, { width, height, scheme: index % 2 ? 'dark' : 'light' }); const shot = async (what) => { if (!args.shots || ![0, 1, 3].includes(index)) return; await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); }); await settle(page); await page.screenshot({ path: `${OUT}/J4截图/${what}-${label}.png`, fullPage: !(await page.evaluate(() => Boolean(document.querySelector('.layer:not([hidden]) .sheet')))) }); };
    await go(page, 'model'); await look(page, `${label} 空模型`); await tap(page, 'form:open:rules'); await fill(page, { stockMax: '10', incomeMax: '40', cashFloor: '20000', core: '看得懂、愿意拿十年的公司。估值合理时分批买，贵了不追。', option: '只在愿意按行权价买入时卖 Put。' }); await look(page, `${label} 写模型`); await shot('写模型');
    await page.setViewport({ width, height: Math.round(height * 0.56), isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.evaluate(() => { const input = document.querySelector('form [name=invalid]'); input.focus(); input.scrollIntoView({ block: 'center' }); }); await settle(page); check(scope, `${label} 键盘弹出时看得见正在填的`, await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return document.activeElement.name === 'invalid' && box.top >= 0 && box.top < innerHeight; })); await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(page);
    await save(page); await toast(page, '已记下'); await look(page, `${label} 模型`); await shot('模型'); await openBuy(page); await page.evaluate(() => { document.querySelector('details.why').open = true; }); await fill(page, { whyTag: 'income', whyText: '股息率到了 5%' }); await look(page, `${label} 买入写理由`); await shot('买入写理由'); await save(page); await toast(page, '已记下');
    await go(page, 'holdings'); await tap(page, `company:${CMB}`); await tap(page, `story:${CMB}`); await tap(page, `form:open:thought:new:${CMB}`); await fill(page, { text: '息差见底，分红稳定。现在的价格对应 5% 左右的股息率，愿意长期拿着。', wrong: '不良率连续两个季度上升，或者分红率降到三成以下。' }); await look(page, `${label} 写判断`); await shot('写判断'); await save(page); await toast(page, '已记下'); await look(page, `${label} 时间线`); await shot('时间线');
    await tap(page, 'sheet:decision:*'); await look(page, `${label} 判断详情`); await tap(page, 'close'); await tap(page, 'sheet:trade:*'); await look(page, `${label} 买入详情`); await shot('买入详情'); await tap(page, 'close'); await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await settle(page); await look(page, `${label} 大字时间线`); await go(page, 'model'); await look(page, `${label} 大字模型`); clean(scope, page); await context.close();
  };
  const queue = SCREENS.map((item, index) => [item, index]); await Promise.all([0, 1].map(async () => { while (queue.length) { const [item, index] = queue.shift(); await one(item, index).catch((error) => check(scope, `${item[0]} 走完`, false, error.message.split('\n')[0])); } }));
}
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-decisions-')); let server; let browser; const evidence = {};
const groups = { 模型: modeling, 理由: reasoning, 判断: judging, 整改: fixes, 两台: apart, 支出: living, 尺寸: sizes }; const only = String(args.only || '').split(/[,，]/).filter(Boolean);
try {
  if (args.shots) await mkdir(`${OUT}/J4截图`, { recursive: true });
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } }); server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5341, strictPort: false } }); origin = `http://127.0.0.1:${server.httpServer.address().port}`; browser = await openBrowser();
  const queue = Object.entries(groups).filter(([name]) => !only.length || only.includes(name));
  await Promise.all([0, 1].map(async () => { while (queue.length) { const [name, run] = queue.shift(); const started = Date.now(); await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0])); const own = tally[name] || 0; evidence[name] = { 检查: own, 问题: problems.filter((item) => item.startsWith(`${name}：`)).length }; console.log(`${name}：${own} 项，问题 ${evidence[name].问题}，${((Date.now() - started) / 1000).toFixed(1)} 秒`); } }));
  if (args.write && !only.length) await writeFile(`${OUT}/J4-浏览器证据.json`, `${JSON.stringify({ 说明: '无头浏览器与合成账本。结果取自浏览器数据库里实际写成的内容，不采信页面提示。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`);
} finally { await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
