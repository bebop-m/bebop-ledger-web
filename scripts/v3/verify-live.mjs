#!/usr/bin/env node
/* I3：正式入口的候选产物。npm run v3:live [-- --write] [--shots] [--jobs=2] [--only=切换,授权]
   放在和线上一样的子目录里，同一个网址先开旧版再换成 V3，走一遍切换、记账、授权、同步、公开名单和各种打不开。
   云端是假的 GitHub，只用合成账本和临时配置，不联网。 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { GITHUB_PRIVATE_REPO, GITHUB_PUBLIC_REPO, GITHUB_TOKEN_STORAGE_KEY, STORAGE_KEY } from '../../src/constants.js';
import { ROUTES } from '../../src/app/routes.js';
import { writeExchange } from '../../src/storage/exchange.js';
import { blankSnapshot } from '../../src/storage/snapshot.js';
import { SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { NIGHT, buy, deposit as oldDeposit, dropFlow, inCash, base as oldBase, oldOf, settled } from '../../tests/v3/switch-kit.mjs';
import { openBrowser, parseArgs, listen } from './browser.mjs';
import { TYPES, buildOld } from './lib/old-site.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)); const OUT = join(ROOT, 'docs/V3交付/I批'); const args = parseArgs();
const sample = SAMPLES.find((item) => item.id === 'normal'); const RAW = sampleRaw(sample); const START = JSON.parse(RAW).currentCashCny; const BASE = '/bebop-ledger-web/';
const problems = []; const evidence = {}; let count = 0;
const checker = (scope) => (name, passed, detail = '') => { count += 1; evidence[scope] = (evidence[scope] || 0) + 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 300)}）` : ''}`); };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const near = (left, right) => Math.abs(left - right) < 0.005;
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-live-')); const sites = { v3: join(temp, 'v3'), old: '' };

/* 每一组一个网址，互不影响，可以同时跑 */
async function siteFor(first) {
  const site = { live: first };
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent(request.url.split('?')[0]); const name = path.startsWith(BASE) ? normalize(path.slice(BASE.length)).replaceAll('\\', '/').replace(/^\.$/, '') || 'index.html' : '';
    if (name === 'blank') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end('<!doctype html>'); return; }
    try { if (!name || name.startsWith('..')) throw new Error('不在里面'); const body = name === 'data/market.json' ? JSON.stringify(sample.market) : await readFile(join(sites[site.live], name)); response.writeHead(200, { 'Content-Type': `${TYPES[extname(name)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-store' }); response.end(body); } catch { site.missing = [...(site.missing || []), path]; response.writeHead(404); response.end(); }
  });
  await listen(server);
  return Object.assign(site, { url: `http://127.0.0.1:${server.address().port}${BASE}`, close: () => { server.close(); server.closeAllConnections(); } });
}

const LEDGER = `${GITHUB_PRIVATE_REPO}/contents/data/ledger-v3.json`; const OLD_LEDGER = `${GITHUB_PRIVATE_REPO}/contents/data/portfolio.json`; const LIST = `${GITHUB_PUBLIC_REPO}/contents/data/watchlist.json`;
const GOOD = 'live-check-only';
function makeHub() {
  const hub = { files: new Map([[OLD_LEDGER, RAW], [LIST, JSON.stringify({ symbols: ['600900.SH'], note: 'x' })]]), log: [], accept: new Set([GOOD]) };
  const sha = (path) => createHash('sha1').update(hub.files.get(path)).digest('hex');
  hub.answer = (request) => {
    const path = new URL(request.url()).pathname.replace('/repos/', ''); const method = request.method(); const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    const reply = (status, body) => request.respond({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (method === 'OPTIONS') return request.respond({ status: 204, headers });
    hub.log.push(`${method} ${path}`); if (!hub.accept.has((request.headers().authorization || '').replace('Bearer ', ''))) return reply(401, { message: 'Bad credentials' });
    if (method === 'PUT') { const { content, sha: seen } = JSON.parse(request.postData()); if (hub.files.has(path) && sha(path) !== seen) return reply(409, {}); hub.files.set(path, Buffer.from(content, 'base64').toString('utf8')); return reply(200, { content: { sha: sha(path) } }); }
    if (method !== 'GET') return reply(405, {}); if (path === GITHUB_PRIVATE_REPO) return reply(200, {});
    return hub.files.has(path) ? reply(200, { sha: sha(path), content: Buffer.from(hub.files.get(path)).toString('base64'), encoding: 'base64' }) : reply(404, {});
  };
  hub.book = () => JSON.parse(hub.files.get(LEDGER)).ledger;
  return hub;
}

let browser;
/* 放行行情地址以后（K2b）会去取公开报价：这里一律掐断，不算往外发；带了授权码或内容的照样算 */
const plainQuote = (request) => request.url().startsWith('https://qt.gtimg.cn/q=') && request.method() === 'GET' && !request.headers().authorization && !request.postData();
const clock = (start) => { const shift = start - Date.now(); const Real = Date; window.Date = class extends Real { constructor(...rest) { super(...(rest.length ? rest : [Real.now() + shift])); } static now() { return Real.now() + shift; } }; };
async function device(site, hub, { store = {}, before = null, width = 390, dark = false, context: shared = null } = {}) {
  const context = shared || await browser.createBrowserContext(); const page = await context.newPage(); page.setDefaultTimeout(9000); page.errors = []; page.outside = [];
  page.on('pageerror', (error) => page.errors.push(error.message)); await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  await page.evaluateOnNewDocument(clock, new Date(`${sample.today}T10:00:00`).getTime()); if (before) await page.evaluateOnNewDocument(before);
  await page.setRequestInterception(true);
  page.on('request', (request) => { const url = request.url(); if (url.startsWith(new URL(site.url).origin) || /^(data|blob):/.test(url)) return void request.continue(); if (plainQuote(request)) return void request.abort(); page.outside.push(`${request.method()} ${new URL(url).hostname}${new URL(url).pathname}`); return void (url.startsWith('https://api.github.com/') ? hub.answer(request) : request.abort()); });
  await page.goto(`${site.url}blank`); await page.evaluate((all) => Object.entries(all).forEach(([key, value]) => localStorage.setItem(key, value)), store);
  return { context, page, site };
}
const settle = () => wait(260);
const words = (page, selector = 'main') => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const open = async ({ page, site }, hash = '', state = 'ready', query = '') => { await page.goto(`${site.url}${query}#${hash}`); await page.reload(); await page.waitForFunction((want) => document.documentElement.dataset.v3 === want, { polling: 50 }, state).catch(async () => { throw new Error(`没有进入 ${state}：${page.errors.join('；')} ${(await words(page, 'body')).slice(0, 160)}`); }); await settle(); };
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(); };
const until = (page, part, selector = 'main') => page.waitForFunction((name, text) => document.querySelector(name)?.innerText.includes(text), { polling: 50 }, selector, part).then(() => true, () => false);
const deposit = async (one, amount) => { await open(one, 'add'); await tap(one.page, 'form:open:cash:deposit'); await one.page.type('form [name=amountCny]', String(amount)); await settle(); await one.page.click('form .primary'); await until(one.page, '已记下', '.toast'); };
/* 只读地看正式库里现在用着的那一份 */
const saved = (page) => page.evaluate(() => new Promise((resolve, reject) => { const request = indexedDB.open('bebop-ledger-v3'); request.onerror = () => reject(request.error); request.onupgradeneeded = () => request.transaction.abort(); request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records', 'commits']); const all = tx.objectStore('commits').getAll(); all.onsuccess = () => { const last = all.result.filter((item) => !item.aside).sort((a, b) => b.revision - a.revision)[0]; if (!last) { db.close(); resolve(null); return; } tx.objectStore('records').get(last.key).onsuccess = (event) => { db.close(); resolve(JSON.parse(event.target.result.text)); }; }; }; })).catch(() => null);
const store = (page) => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
const typeToken = async (page, value) => { await page.evaluate(() => { document.querySelector('[name=token]').value = ''; }); await page.type('[name=token]', value); };
const shot = async (page, name) => { if (!args.shots) return; await mkdir(join(OUT, 'I3截图'), { recursive: true }); await page.screenshot({ path: join(OUT, 'I3截图', `${name}.png`) }); };

const GROUPS = {
  /* 同一个网址，旧版换成 V3 */
  async 切换(check) {
    const site = await siteFor('old'); const hub = makeHub(); const one = await device(site, hub, { store: { [STORAGE_KEY]: RAW, [GITHUB_TOKEN_STORAGE_KEY]: GOOD } }); const { page } = one;
    await page.goto(site.url); await page.waitForFunction(() => /\d/.test(document.querySelector('#homeHero')?.innerText || ''), { polling: 50 }); await wait(700); const before = await store(page); const net = (await words(page, '#homeHero')).match(/[\d,]+\.\d\d/)?.[0] || '368,420.60'; page.outside.length = 0; site.missing = [];
    site.live = 'v3'; await open(one); const home = (await words(page)).replace(/\s/g, ''); check('打开就是原来的账，净资产和手算一致', home.includes('368,420.60'), home.slice(0, 80)); check('和旧版首页一致', home.includes(net), net); await shot(page, '1-换上V3');
    for (const route of Object.keys(ROUTES).filter((name) => !ROUTES[name].needs && !['gallery', 'watchlist'].includes(name))) { await open(one, route); const said = await words(page, 'body'); check(`${route} 有内容，没有预览字样`, said.length > 20 && !/隔离|预览版|试记|样张/.test(said) && !/^预览$/.test(await words(page, '.readonly')), said.slice(0, 120)); }
    await open(one, 'gallery'); check('组件样张进不去', await page.$eval('main', (node) => node.dataset.route) === 'home');
    check('只是翻看，不写正式库', await saved(page) === null); check('有授权码也不自己联网', !page.outside.length, page.outside[0]);
    await open(one, 'watchlist'); await until(page, '还没有公开'); check('公开名单页只读名单，不写', !/隔离|试记/.test(await words(page)) && hub.log.length > 0 && hub.log.every((item) => item === `GET ${LIST}`), hub.log[0]); page.outside.length = 0; hub.log.length = 0;
    await deposit(one, 1000); await open(one); let book = await saved(page); check('记一笔，重开还在', near(book.currentCashCny, START + 1000), book?.currentCashCny); check('旧版的内容一个字没有动', await store(page) === before); check('没有开启同步就没有上传', !page.outside.length && !hub.files.has(LEDGER));
    await open(one, 'sync'); check('旧版填过授权码的不用再填', !await page.$('[name=token]')); await tap(page, 'form:enable'); check('开启同步', await until(page, '已同步', '.hero')); book = hub.book(); check('云端和这台一致', near(book.currentCashCny, START + 1000)); await shot(page, '2-已同步');
    check('旧版那份云端只读过一次，没有写', hub.files.get(OLD_LEDGER) === RAW && hub.log.filter((item) => item.includes(OLD_LEDGER)).join() === `GET ${OLD_LEDGER}`, hub.log.join()); check('同步不碰公开名单、不触发任务', !hub.log.some((item) => item.includes(GITHUB_PUBLIC_REPO) || item.startsWith('POST'))); check('授权码没有写进账本', !hub.files.get(LEDGER).includes(GOOD));
    const missing = site.missing.filter((path) => path !== '/favicon.ico'); check('站点上没有标普数据，页面也不去取', !missing.length && await page.evaluate(async () => (await fetch('data/benchmark.json')).status) === 404, missing); check('页面没有报错', !page.errors.length, page.errors[0]); site.close();
  },
  /* I3-01：两台设备在旧版里都有没上传的，云端多一次后台结算，授权码连公开仓也能写。全程不碰旧版的同步 */
  async 不用旧版同步(check) {
    const site = await siteFor('old'); const hub = makeHub(); const gone = oldBase.cashFlows[1]; const cloud = settled(JSON.stringify(oldBase), NIGHT); hub.files.set(OLD_LEDGER, cloud); hub.files.set(LIST, JSON.stringify({ symbols: [] }));
    const all = []; for (const raw of [oldOf(oldDeposit('cf_one', 100, '01'), dropFlow(gone.id)), oldOf(oldDeposit('cf_two', 30, '02'), buy('tr_two', '601939.SH', 100, 5, '02'))]) { const one = await device(site, hub, { store: { [STORAGE_KEY]: raw, [GITHUB_TOKEN_STORAGE_KEY]: GOOD } }); await one.page.goto(site.url); await one.page.waitForFunction(() => /\d/.test(document.querySelector('#homeHero')?.innerText || ''), { polling: 50 }); await wait(700); all.push(one); }
    check('旧版只是打开，不联系 GitHub', !hub.log.length, hub.log[0]); check('两台原来都没有昨晚的结算', !oldBase.dailySnapshots.some((item) => item.date === NIGHT) && JSON.parse(cloud).dailySnapshots.some((item) => item.date === NIGHT)); site.live = 'v3'; const [first, second] = all;
    const sync = async (one) => { await open(one, 'sync'); await tap(one.page, 'form:enable'); return until(one.page, '已同步', '.hero'); };
    check('第一台开启同步，不用选什么', await sync(first), await words(first.page)); let book = await saved(first.page); check('第一台马上有云端那次结算', book?.dailySnapshots.some((item) => item.date === NIGHT)); check('也有自己没上传的', book?.cashFlows.some((item) => item.id === 'cf_one'));
    check('第二台开启同步，不用选什么', await sync(second), await words(second.page)); await open(first, 'sync'); await tap(first.page, 'form:check'); await wait(900); const CASH = START + 100 + 30 - 500 - inCash(gone);
    for (const one of all) { book = await saved(one.page); const has = (family, id) => book[family].filter((item) => item.id === id).length; check('三方的都在，每样只有一份', has('cashFlows', 'cf_one') === 1 && has('cashFlows', 'cf_two') === 1 && has('trades', 'tr_two') === 1 && book.dailySnapshots.filter((item) => item.date === NIGHT).length === 1); check('旧版里删掉的没有回来', !has('cashFlows', gone.id)); check('现金和手算一致', near(book.currentCashCny, CASH), `${book.currentCashCny} ${CASH}`); check('笔数和手算一致', book.cashFlows.length === oldBase.cashFlows.length + 1 && book.trades.length === oldBase.trades.length + 1); check('页面没有报错', !one.page.errors.length, one.page.errors[0]); }
    check('公开名单没有写', hub.files.get(LIST) === JSON.stringify({ symbols: [] }) && !hub.log.some((item) => item.includes(GITHUB_PUBLIC_REPO)), hub.log.join()); check('没有触发任务', !hub.log.some((item) => item.startsWith('POST'))); check('旧版那份云端一个字没有动', hub.files.get(OLD_LEDGER) === cloud); check('只写了新账本', hub.log.filter((item) => !item.startsWith('GET')).every((item) => item === `PUT ${LEDGER}`)); site.close();
  },
  /* I3-03：全新的设备开启同步，旧版云端迟迟不回话，这时记了一笔。同一页、另一个标签页、断网以后重开 */
  async 等候时记账(check) {
    for (const where of ['同一页', '另一个标签页', '断网后重开']) {
      const site = await siteFor('v3'); const hub = makeHub(); const { answer } = hub; let held = null; hub.answer = (request) => (!held && request.method() === 'GET' && request.url().endsWith(OLD_LEDGER) ? void (held = request) : answer(request));
      const one = await device(site, hub); const { page } = one; const other = where === '另一个标签页' ? await device(site, hub, { context: one.context }) : null;
      await open(one, 'sync'); await typeToken(page, GOOD); await tap(page, 'form:enable'); for (let turn = 0; turn < 60 && !held; turn += 1) await wait(50); check(`${where}：正在等旧版云端`, Boolean(held));
      if (other) await deposit(other, 123); else { await page.evaluate(() => { location.hash = 'add'; }); await page.waitForSelector('[data-a="form:open:cash:deposit"]'); await settle(); await tap(page, 'form:open:cash:deposit'); await page.type('form [name=amountCny]', '123'); await settle(); await page.click('form .primary'); check(`${where}：说已记下`, await until(page, '已记下', '.toast')); }
      const count = (book) => (book?.cashFlows || []).filter((item) => item.amountCny === 123).length; check(`${where}：等的时候已经存好`, count(await saved(page)) === 1 && !hub.files.has(LEDGER));
      if (where === '断网后重开') { await held.abort(); await wait(300); } else { await answer(held); for (let turn = 0; turn < 60 && !hub.files.has(LEDGER); turn += 1) await wait(50); }
      await open(one, 'sync'); check(`${where}：已同步，不用选什么`, await until(page, '已同步', '.hero'), await words(page)); const book = await saved(page);
      for (const [name, item] of [['本机', book], ['云端', hub.files.has(LEDGER) ? hub.book() : null]]) { check(`${where}：${name}有这一笔，只有一笔`, count(item) === 1, count(item)); check(`${where}：${name}现金和手算一致`, near(item?.currentCashCny, START + 123), item?.currentCashCny); check(`${where}：${name}有旧版云端的全部流水`, item?.cashFlows.length === JSON.parse(RAW).cashFlows.length + 1 && item.trades.length === JSON.parse(RAW).trades.length); }
      check(`${where}：旧版云端没有动，没有公开写入`, hub.files.get(OLD_LEDGER) === RAW && hub.log.every((item) => item.startsWith('GET') || item === `PUT ${LEDGER}`) && !hub.log.some((item) => item.includes(GITHUB_PUBLIC_REPO)), hub.log.join()); for (const item of [one, other].filter(Boolean)) check(`${where}：页面没有报错`, !item.page.errors.length, item.page.errors[0]); site.close();
    }
  },
  /* I3-03b：两本不同的账，选了云端的，云端还没回话时又记了一笔 */
  async 选择时记账(check) {
    const stamp = `${sample.today.slice(0, 10)}T01:00:00.000Z`; const far = (id, amountCny) => ({ ...blankSnapshot(id), currentCashCny: amountCny, currentCashAsOfDate: stamp.slice(0, 10), cashFlows: [{ id: `cf_${id}`, date: stamp.slice(0, 10), type: 'deposit', amountCny, note: id, createdAt: stamp, updatedAt: stamp }] });
    const count = (book) => (book?.cashFlows || []).filter((item) => item.amountCny === 123).length; const own = JSON.stringify({ ...far('own', 5), version: 5, ledgerInfo: undefined });
    for (const [place, where] of [['旧版云端', '没有变'], ['旧版云端', '同一页'], ['新账本', '同一页'], ['新账本', '另一个标签页']]) {
      const name = `${place}，${where}`; const site = await siteFor('v3'); const hub = makeHub(); if (place === '新账本') hub.files.set(LEDGER, writeExchange(far('lg_cloud', 9))); const before = hub.files.get(LEDGER); const { answer } = hub; let choosing = false; let held = null;
      hub.answer = (request) => (choosing && !held && request.method() === 'GET' && request.url().endsWith(LEDGER) ? void (held = request) : answer(request));
      const one = await device(site, hub, { store: { [STORAGE_KEY]: own } }); const { page } = one; const other = where === '另一个标签页' ? await device(site, hub, { context: one.context }) : null;
      await open(one, 'sync'); await typeToken(page, GOOD); await tap(page, 'form:enable'); await page.waitForSelector('[data-a="form:book:theirs"]'); await tap(page, 'form:book:theirs'); choosing = true; await tap(page, 'form:choose'); for (let turn = 0; turn < 60 && !held; turn += 1) await wait(50); check(`${name}：正在等云端`, Boolean(held));
      if (other) await deposit(other, 123); else if (where === '同一页') { await page.evaluate(() => { location.hash = 'add'; }); await page.waitForSelector('[data-a="form:open:cash:deposit"]'); await settle(); await tap(page, 'form:open:cash:deposit'); await page.type('form [name=amountCny]', '123'); await settle(); await page.click('form .primary'); check(`${name}：说已记下`, await until(page, '已记下', '.toast')); }
      const more = where === '没有变' ? 0 : 1; check(`${name}：放行以前已经存好`, count(await saved(page)) === more); await answer(held);
      if (!more) { check(`${name}：一次就好`, await until(page, '已同步', '.toast')); check(`${name}：用上云端那本`, near((await saved(page)).currentCashCny, START) && near(hub.book().currentCashCny, START)); } else {
        await wait(900); await open(one, 'sync'); check(`${name}：再问一次，不说已同步`, await page.waitForSelector('[data-a="form:book:theirs"]').then(() => true, () => false) && !(await words(page, '.hero')).includes('已同步'), await words(page)); const book = await saved(page); check(`${name}：那一笔还在，只有一笔`, count(book) === 1 && near(book.currentCashCny, 128), book?.currentCashCny); check(`${name}：云端没有动`, hub.files.get(LEDGER) === before);
        check(`${name}：卡片上是加上那笔以后的现金`, (await words(page, '[data-a="form:book:mine"]')).replace(/\s/g, '').includes('128'), await words(page, '[data-a="form:book:mine"]')); await tap(page, 'form:choose'); check(`${name}：选这台设备的，一次就好`, await until(page, '已同步', '.hero')); check(`${name}：云端也有那一笔`, count(hub.book()) === 1 && near(hub.book().currentCashCny, 128)); }
      check(`${name}：旧版云端没有动，没有公开写入`, hub.files.get(OLD_LEDGER) === RAW && !hub.log.some((item) => item.includes(GITHUB_PUBLIC_REPO) || item.startsWith('POST')), hub.log.join()); for (const item of [one, other].filter(Boolean)) check(`${name}：页面没有报错`, !item.page.errors.length, item.page.errors[0]); site.close();
    }
  },
  /* 两台设备，授权码填错、失效、换新 */
  async 授权(check) {
    const site = await siteFor('v3'); const hub = makeHub(); const first = await device(site, hub, { store: { [STORAGE_KEY]: RAW, [GITHUB_TOKEN_STORAGE_KEY]: GOOD } }); await open(first, 'sync'); await tap(first.page, 'form:enable'); await until(first.page, '已同步', '.hero');
    const second = await device(site, hub); const { page } = second; await open(second, 'sync'); check('全新的设备要填授权码', Boolean(await page.$('[name=token]'))); await shot(page, '3-填授权码');
    await tap(page, 'form:enable'); check('没填就停下，不发请求', (await words(page, '.formNote')).includes('先填') && !page.outside.length); await typeToken(page, '授权'); await tap(page, 'form:enable'); check('带中文的不收', (await words(page, '.formNote')).includes('不认识') && !page.outside.length);
    await typeToken(page, 'wrong'); await tap(page, 'form:enable'); check('填错了说没有授权', await until(page, '没有授权', '.hero')); check('账可以照常记', Boolean(await page.$('[name=token]'))); await shot(page, '4-需要重新授权');
    await typeToken(page, 'half'); await page.evaluate(() => window.dispatchEvent(new Event('online'))); await wait(600); check('填到一半不会被清掉', await page.$eval('[name=token]', (node) => node.value) === 'half');
    await typeToken(page, GOOD); await tap(page, 'form:grant'); check('换上对的就拿到云端的账，回到总览', await until(page, '368,420'), await words(page)); await open(second, 'sync'); check('接着同步', await until(page, '已同步', '.hero'), await words(page, '.hero')); let book = await saved(page); check('拿到云端的账', near(book?.currentCashCny, START) && book.holdings.length === JSON.parse(RAW).holdings.length);
    await deposit(second, 200); await open(second, 'sync'); await until(page, '已同步', '.hero'); await open(first, 'sync'); await tap(first.page, 'form:check'); await wait(900); check('这台记的，另一台看得到', near((await saved(first.page)).currentCashCny, START + 200));
    hub.accept.clear(); await deposit(second, 30); await open(second, 'sync'); check('授权码失效以后说清楚', await until(page, '没有授权', '.hero')); check('失效期间记的留在本机', near((await saved(page)).currentCashCny, START + 230) && near(hub.book().currentCashCny, START + 200)); hub.accept.add('renewed'); await typeToken(page, 'renewed'); await tap(page, 'form:grant'); await until(page, '已同步', '.hero'); check('换新的以后自动补上', near(hub.book().currentCashCny, START + 230));
    await tap(page, 'form:disable'); await tap(page, 'form:revoke'); check('能把授权码从设备上删掉', await page.evaluate((key) => localStorage.getItem(key) === null, GITHUB_TOKEN_STORAGE_KEY) && Boolean(await page.$('[name=token]'))); check('删掉以后账还在', near((await saved(page)).currentCashCny, START + 230));
    [first, second].forEach((one) => check('页面没有报错', !one.page.errors.length, one.page.errors[0])); site.close();
  },
  async 公开名单(check) {
    const site = await siteFor('v3'); const hub = makeHub(); const one = await device(site, hub, { store: { [STORAGE_KEY]: RAW, [GITHUB_TOKEN_STORAGE_KEY]: GOOD } }); const { page } = one; await open(one, 'watchlist'); check('打开只读不写', await until(page, '还没有公开') && !hub.log.some((item) => item.startsWith('PUT')));
    const names = await page.$$eval('[data-a^="form:toggle:"]', (nodes) => nodes.map((node) => node.dataset.a.split(':')[2])); check('默认一只都不选', names.length > 1 && !await page.$('[role=switch][aria-checked=true]') && !await page.$('.primary')); await tap(page, `form:toggle:${names[0]}`); await tap(page, 'form:publish'); await until(page, '已公开', '.toast'); await wait(300);
    const list = JSON.parse(hub.files.get(LIST)); check('只多了点过的那一只，别的内容原样', JSON.stringify(list) === JSON.stringify({ symbols: ['600900.SH', names[0]], note: 'x' }), JSON.stringify(list)); check('不触发公开任务，不碰私账', !hub.log.some((item) => item.startsWith('POST') || item.includes(GITHUB_PRIVATE_REPO)));
    const none = await device(site, hub, { store: { [STORAGE_KEY]: RAW } }); await open(none, 'watchlist'); check('没有授权码就不发请求', await until(none.page, '名单没有取到') && !none.page.outside.length); check('页面没有报错', !page.errors.length, page.errors[0]); site.close();
  },
  async 打不开和演示(check) {
    const site = await siteFor('v3'); const hub = makeHub();
    const blocked = await device(site, hub, { store: { [STORAGE_KEY]: RAW }, before: () => { Object.defineProperty(window, 'indexedDB', { value: { open() { const request = {}; setTimeout(() => { request.error = new DOMException('不让存', 'InvalidStateError'); request.onerror?.(); }, 0); return request; } } }); } });
    await open(blocked, '', 'unavailable'); check('存不进这台设备时直接说明，不装作能记', (await words(blocked.page, 'main')).includes('现在打不开账本') && !await blocked.page.$('#v3App')); await shot(blocked.page, '5-存不了账');
    const broken = await device(site, hub, { store: { [STORAGE_KEY]: '{"version":5,"hold' } }); await open(broken, '', 'damaged'); check('旧账损坏时不拿空账顶替', (await words(broken.page, 'main')).includes('读不出来') && !await broken.page.$('#v3App')); check('损坏的原文没有动', (await store(broken.page)).includes('hold')); check('没有写进正式库', await saved(broken.page) === null);
    const newer = await device(site, hub, { store: { [STORAGE_KEY]: JSON.stringify({ ...JSON.parse(RAW), version: 99 }) } }); await open(newer, '', 'future'); check('更新的版本保存的不打开', (await words(newer.page, 'main')).includes('需要更新'));
    const empty = await device(site, hub); await open(empty, 'start'); check('全新的设备从开始记账进', (await words(empty.page)).includes('从当前资产开始')); await tap(empty.page, 'demo'); await empty.page.waitForFunction(() => location.search === '?demo' && document.documentElement.dataset.v3 === 'ready', { polling: 50 }); await settle(); check('演示有数字，标明是演示', (await words(empty.page)).replace(/\s/g, '').includes('368,420.60') && (await words(empty.page, '.readonly')) === '演示', (await words(empty.page)).slice(0, 90)); await shot(empty.page, '6-演示账本');
    await deposit({ ...empty, site: { ...site, url: `${site.url}?demo` } }, 500).catch(() => {}); check('演示里记的不进正式库', await saved(empty.page) === null); check('演示不联网', !empty.page.outside.length); await open(empty, '', 'ready', '?demo'); await tap(empty.page, 'own:start'); await empty.page.waitForFunction(() => location.search === '' && document.documentElement.dataset.v3 === 'ready', { polling: 50 }); await settle(); check('回到自己的账是空的', !(await words(empty.page)).includes('368,420'));
    check('不能往别处发请求', await empty.page.evaluate(() => fetch('https://example.com/').then(() => false, () => true)) && !empty.page.outside.length); [blocked, broken, newer, empty].forEach((one) => check('页面没有报错', !one.page.errors.length, one.page.errors[0])); site.close();
  },
  async 尺寸(check) {
    const site = await siteFor('v3'); const hub = makeHub();
    await Promise.all([[320, false], [390, true], [430, false]].map(async ([width, dark]) => { const one = await device(site, hub, { width, dark }); const { page } = one; for (const state of ['off', 'denied']) { await open(one, 'sync'); if (state === 'denied') { await typeToken(page, 'wrong'); await tap(page, 'form:enable'); await until(page, '没有授权', '.hero'); }
      const seen = await page.evaluate(() => { const wide = document.documentElement.scrollWidth > innerWidth; const input = document.querySelector('[name=token]'); const small = [...document.querySelectorAll('main button, main input')].filter((node) => { const box = node.getBoundingClientRect(); return box.height < 44 || box.width < 44; }).length; return { wide, small, kind: input.type, named: Boolean(input.closest('label')?.innerText.trim()), size: Number.parseFloat(getComputedStyle(input).fontSize) }; });
      check(`${width} ${state} 不伸出、点得准、有名称、不会自动放大`, !seen.wide && !seen.small && seen.kind === 'password' && seen.named && seen.size >= 16, JSON.stringify(seen)); if (dark) await shot(page, `7-授权码-深-${state}`); } })); site.close();
  }
};

const guard = setTimeout(() => { console.log('✗ 超过三分钟没有走完'); process.exit(1); }, 180000); let old = null;
try {
  [old] = await Promise.all([buildOld(), build({ configFile: join(ROOT, 'vite.release.config.js'), root: join(ROOT, 'release'), logLevel: 'silent', build: { outDir: sites.v3, emptyOutDir: true } })]); sites.old = old.site; browser = await openBrowser();
  // 同时最多两组，免得把电脑占满。--jobs=1 逐组来
  const only = args.only ? String(args.only).split(',') : null; const waiting = Object.entries(GROUPS).filter(([name]) => !only || only.includes(name)); if (!waiting.length) throw new Error('没有这一组'); await Promise.all(Array.from({ length: Number(args.jobs) || 2 }, async () => { while (waiting.length) { const [name, work] = waiting.shift(); const check = checker(name); await work(check).catch((error) => check('走完', false, `${error.message.slice(0, 220)} ${(error.stack.match(/verify-live\.mjs:\d+/g) || []).slice(0, 2).join(' ')}`)); } }));
} catch (error) { checker('准备')('走完', false, error.message); } finally { clearTimeout(guard); await browser?.close(); await Promise.all([old?.clean(), rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })]); }
console.log(Object.entries(evidence).map(([name, total]) => `${name} ${total}`).join('，'));
if (args.write && !args.only && !problems.length) await writeFile(join(OUT, 'I3-正式入口证据.json'), `${JSON.stringify({ 说明: '正式入口的候选产物，合成账本、无头浏览器、假的 GitHub。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`);
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
