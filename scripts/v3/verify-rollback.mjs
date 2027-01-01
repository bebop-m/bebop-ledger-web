#!/usr/bin/env node
/* I2：回退演练。npm run v3:drill [-- --write] [--shots] [--live]
   --live 用正式入口的候选产物再走一遍（I3）：账本在正式的库里，V3 的云端也是这个假的 GitHub。
   同一个网址先放 V3，记几笔，发现问题：停写、导出、先在本机用真正的旧版（从切换前的提交构建）查账，什么都不公开；
   当作另外得到同意，再换回旧版、放回账本、接着记；最后切回 V3，没记过新账和记过新账的各走一遍。
   云端是假的 GitHub，规矩一样：版本号对不上就拒绝。只用合成账本和临时配置，不联网，不碰日常使用的 Chrome。 */
import { execFile, execFileSync, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { GITHUB_PRIVATE_REPO, GITHUB_PUBLIC_REPO, GITHUB_TOKEN_STORAGE_KEY, STORAGE_KEY } from '../../src/constants.js';
import { SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { openBrowser, parseArgs, listen } from './browser.mjs';
import { OLD, TYPES, buildOld } from './lib/old-site.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = join(ROOT, 'docs/V3交付/I批'); const args = parseArgs();
const sample = SAMPLES.find((item) => item.id === 'normal'); const RAW = sampleRaw(sample); const DAY = sample.today; const START = JSON.parse(RAW).currentCashCny;
const LIVE = args.live === true; const DUE = '600900.SH|2026-07-30|0.128|CNY'; const NAME = LIVE ? 'bebop-ledger-v3' : 'bebop-v3-preview:local'; const PAGE = LIVE ? '' : 'v3.html'; const SHOTS = LIVE ? 'I3截图/回退' : 'I2截图';
const problems = []; const evidence = {}; let scope = ''; let count = 0;
const check = (name, passed, detail = '') => { count += 1; evidence[scope] = (evidence[scope] || 0) + 1; if (!passed) { problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 300)}）` : ''}`); } };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const close = (left, right) => Math.abs(left - right) < 0.005;
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-drill-'));
let old = null;

/* ── 网站：先放 V3，回退时换成旧版，地址不变 ── */
const sites = { v3: join(temp, 'v3'), old: '' }; let live = 'v3';
const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(request.url.split('?')[0])).replace(/^[\\/]+/, '') || (live === 'v3' && !LIVE ? 'v3.html' : 'index.html');
  const name = path.replaceAll('\\', '/');
  if (name === 'blank') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end('<!doctype html>'); return; } // 只用来看存储，不带任何脚本
  try { const body = name === 'data/market.json' ? JSON.stringify(sample.market) : await readFile(join(sites[live], name)); response.writeHead(200, { 'Content-Type': `${TYPES[extname(name)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-store' }); response.end(body); } catch { response.writeHead(404); response.end(); }
});
const origin = `http://127.0.0.1:${await listen(server)}`;

/* ── 假的 GitHub ── */
const PRIVATE = `${GITHUB_PRIVATE_REPO}/contents/data/portfolio.json`; const PUBLIC = `${GITHUB_PUBLIC_REPO}/contents/data/watchlist.json`; const LEDGER = `${GITHUB_PRIVATE_REPO}/contents/data/ledger-v3.json`;
const shaOf = (text) => createHash('sha1').update(text).digest('hex');
const hub = {
  files: new Map(), writes: [], refused: 0, dispatched: 0,
  get: (path) => hub.files.get(path), sha: (path) => shaOf(hub.files.get(path)),
  put(path, text, sha) { if (hub.files.has(path) && hub.sha(path) !== sha) { if (path !== LEDGER) hub.refused += 1; return false; } hub.files.set(path, text); if (path !== LEDGER) hub.writes.push(path); return true; },
  answer(request) {
    const path = new URL(request.url()).pathname.replace('/repos/', ''); const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    const reply = (status, body) => request.respond({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers });
    if (request.method() === 'POST') { hub.dispatched += 1; return request.respond({ status: 204, headers }); }
    if (request.method() === 'PUT') { const { content, sha } = JSON.parse(request.postData()); return hub.put(path, Buffer.from(content, 'base64').toString('utf8'), sha) ? reply(200, { content: { sha: hub.sha(path) } }) : reply(409, { message: 'conflict' }); }
    if (path === GITHUB_PRIVATE_REPO) return reply(200, {});
    return hub.files.has(path) ? reply(200, { sha: hub.sha(path), content: Buffer.from(hub.get(path)).toString('base64'), encoding: 'base64' }) : reply(404, { message: 'Not Found' });
  }
};

/* ── 浏览器 ── */
let browser; const outside = [];
/* 放行行情地址以后（K2b）会去取公开报价：这里一律掐断，不算往外发；带了授权码或内容的照样算 */
const plainQuote = (request) => request.url().startsWith('https://qt.gtimg.cn/q=') && request.method() === 'GET' && !request.headers().authorization && !request.postData();
/* 时钟固定从样本那天上午走起。清掉的只有这个临时环境 */
const clock = (start) => { const shift = start - Date.now(); const Real = Date; window.Date = class extends Real { constructor(...rest) { super(...(rest.length ? rest : [Real.now() + shift])); } static now() { return Real.now() + shift; } }; };
async function device({ raw = '', token = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage(); page.setDefaultTimeout(6000); page.problems = []; page.on('pageerror', (error) => page.problems.push(error.message));
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: live === 'v3' ? 'reduce' : 'no-preference' }]); // 旧版的确认框要等动画结束才往下走，减弱动态效果时会卡住
  await page.evaluateOnNewDocument(clock, new Date(`${DAY}T10:00:00`).getTime());
  await page.setRequestInterception(true);
  page.on('request', (request) => { const { hostname } = new URL(request.url().startsWith('http') ? request.url() : origin); if (hostname === '127.0.0.1') return void request.continue(); if (plainQuote(request)) return void request.abort(); outside.push([live, hostname, `${request.method()} ${new URL(request.url()).pathname}`]); return void (hostname === 'api.github.com' ? hub.answer(request) : request.abort()); });
  await page.goto(`${origin}/blank`); await page.evaluate((key, text, name, on) => { if (text) localStorage.setItem(key, text); if (on) localStorage.setItem(name, 'drill-only'); }, STORAGE_KEY, raw, GITHUB_TOKEN_STORAGE_KEY, token);
  return { context, page };
}
const settle = (page) => page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 260); }));
const text = (page, selector) => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
/* V3 页面 */
const openV3 = async (page, hash = '') => { await page.goto(`${origin}/${PAGE}#${hash}`); await page.reload(); await page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready', { polling: 50 }).catch(async () => { throw new Error(`V3 没有打开：${page.problems.join('；')} ${(await text(page, 'body')).slice(0, 160)}`); }); await settle(page); };
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const fill = async (page, values) => { await page.evaluate((all) => Object.entries(all).forEach(([name, value]) => { const input = document.querySelector(`form [name=${name}]`); input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }), values); await settle(page); };
const save = async (page, word) => { await page.evaluate(() => document.querySelector('form .primary').click()); await page.waitForFunction((part) => document.querySelector('.toast')?.innerText.includes(part), { polling: 50 }, word).catch(async () => { throw new Error(`没有等到“${word}”，页面上是：${(await text(page, 'body')).slice(-260)}`); }); await settle(page); };
const shot = async (page, name) => { if (args.shots) { await mkdir(join(OUT, SHOTS), { recursive: true }); await page.screenshot({ path: join(OUT, SHOTS, `${name}.png`) }); } };
const database = (page, name, change = '') => page.evaluate((base, fresh) => new Promise((resolve, reject) => {
  const request = indexedDB.open(base); request.onerror = () => reject(request.error); request.onupgradeneeded = () => request.transaction.abort();
  request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records', 'commits'], fresh ? 'readwrite' : 'readonly'); const records = tx.objectStore('records'); const [all, keys, commits] = [records.getAll(), records.getAllKeys(), tx.objectStore('commits').getAll()];
    if (fresh) keys.onsuccess = () => { records.get('ledger').onsuccess = (event) => records.put({ ...event.target.result, version: `${Number.parseInt(event.target.result.version, 10) + 1}-x`, text: fresh }, 'ledger'); };
    tx.oncomplete = () => { db.close(); const last = commits.result.filter((item) => !item.aside).sort((left, right) => right.revision - left.revision)[0]; const map = Object.fromEntries(keys.result.map((key, index) => [key, all.result[index]])); resolve({ map, book: last ? JSON.parse(map[last.key].text) : null }); }; };
}), name, change);
/* 旧版页面 */
const openOld = async (page) => { await page.goto(`${origin}/`); await page.waitForFunction(() => /\d/.test(document.querySelector('#homeHero')?.innerText || ''), { polling: 50 }).catch(async () => { throw new Error(`旧版没有打开：${page.problems.join('；')} ${(await text(page, 'body')).slice(0, 200)}`); }); await wait(700); };
const kept = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const syncOld = async (page) => { await page.evaluate(() => { document.querySelector('#toastContainer').innerHTML = ''; document.querySelector('#exportButton').click(); }); await wait(400); const asked = await page.evaluate(() => { const button = document.querySelector('#confirmRoot [data-confirm="ok"]'); button?.click(); return Boolean(button); }); page.asked = asked;
  await page.waitForFunction(() => document.querySelector('#toastContainer .toast'), { polling: 50 }); const said = await text(page, '#toastContainer .toast'); await wait(300); return said; };
const oldHas = (book, family, id) => book[family].some((item) => item.id === id);
const cli = (...rest) => new Promise((resolve) => { execFile(process.execPath, [join(ROOT, 'scripts/v3/rollback.mjs'), ...rest], { cwd: ROOT }, (error, stdout, stderr) => resolve({ code: error?.code || 0, stdout: `${stdout}${stderr}` })); });
const put = async (name, content) => { const path = join(temp, name); await writeFile(path, content); return path; };
const operator = (content) => hub.put(PRIVATE, content, hub.sha(PRIVATE)); // 恢复负责人按读到的版本号放回去

async function drill() {
  /* 1 ── 切换以后：新增、更正、删除、到账、打新，都从页面上点 */
  scope = '切换后记账'; const phone = await device({ raw: RAW, token: LIVE }); const { page } = phone; await openV3(page);
  await tap(page, 'go:add'); await tap(page, 'form:open:trade:buy'); await tap(page, 'sheet:security:buy'); await tap(page, 'form:pick:600900.SH'); await fill(page, { shares: '100', price: '20', feeCny: '5' }); await save(page, '已记下');
  await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '1000' }); await save(page, '已记下');
  const side = await phone.context.newPage(); await side.goto(`${origin}/blank`); const own = async () => (await database(side, NAME)).book; let book = await own(); const flow = book.revisions.at(-1).recordId; const trade = book.revisions[0].recordId;
  await openV3(page, 'records'); await tap(page, `sheet:flow:${flow}`); await tap(page, `edit:cash:${flow}`); await fill(page, { amountCny: '1200' }); await save(page, '已更正');
  await tap(page, 'sheet:flow:cf_aug_in'); await tap(page, 'edit:cash:cf_aug_in'); await tap(page, 'form:remove'); await wait(300);
  await openV3(page); await tap(page, `sheet:payout:${DUE}`); await fill(page, { amount: '312' }); await save(page, '已到账');
  await openV3(page, 'add'); await tap(page, 'form:open:ipo'); await tap(page, 'form:swap:ipo:buy'); await fill(page, { name: '青禾科技', shares: '500', price: '10', feeCny: '5' }); await save(page, '已记下'); const round = (await own()).revisions.at(-1).recordId;
  await tap(page, `form:swap:ipo:sell:${round}`); await fill(page, { shares: '200', price: '13.8', feeCny: '5' }); await save(page, '已记下'); book = await own();
  // 30,420.60 − 2,005 + 1,200 − 12,000 + 312 − 5,005 + 2,755
  const CASH = START - 14743; check('现金和手算一致', close(book.currentCashCny, CASH), book.currentCashCny); check('七次改动都在修订里', book.revisions.length === 7, book.revisions.length);
  // 当天 368,420.60 + 买入 860（市值 2,865 − 付出 2,005） + 入金 1,200 − 12,000 + 实收 312 + 打新收益 753
  const NET = 359545.6; await openV3(page); check('净资产和手算一致', (await text(page, 'main')).replace(/\s/g, '').includes('359,545.60'), (await text(page, 'main')).slice(0, 90)); check('旧版那份原文没有动过', await side.evaluate((key) => localStorage.getItem(key), STORAGE_KEY) === RAW); await shot(page, '1-切换后的V3');
  await openV3(page, 'sync'); await tap(page, 'form:enable'); await wait(900); const cloud = async (fresh) => { if (!LIVE) return (await database(side, `${NAME}:cloud`, fresh)).map.ledger.text; const now = hub.get(LEDGER); if (fresh) check('V3 的云端按版本号放得进去', hub.put(LEDGER, fresh, hub.sha(LEDGER))); return now; };
  const last = await cloud(); check('V3 的云端已是最新', close(JSON.parse(last).ledger.currentCashCny, CASH));

  /* 2 ── 停写。之后这台手机又记了一笔，云端不能变，这一笔也不能丢 */
  scope = '停写'; const began = Date.now(); const dir = (name) => join(temp, name);
  check('生成停写的那一份', (await cli(`--seal=${await put('cloud.json', last)}`, `--out=${dir('sealed')}`)).code === 0); const sealed = await readFile(join(dir('sealed'), '停写.json'), 'utf8'); await cloud(sealed);
  await openV3(page, 'add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '30' }); await save(page, '已记下'); await openV3(page, 'sync'); await wait(900);
  check('页面说明云端由更新的版本保存', /更新的版本|较新/.test(await text(page, 'main')), (await text(page, 'main')).slice(0, 120)); check('云端一个字没有变', await cloud() === sealed); check('这一笔还在手机里', close((await own()).currentCashCny, CASH + 30)); await shot(page, '2-停写以后');
  await openV3(page, 'backup'); await page.evaluate(() => { window.saved = []; const make = URL.createObjectURL; URL.createObjectURL = (file) => { window.saved.push(file); return make.call(URL, file); }; HTMLAnchorElement.prototype.click = () => {}; Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true }); }); await tap(page, 'form:export'); await wait(400); const backup = await page.evaluate(() => window.saved[0].text());

  /* 3 ── 退回旧版 */
  scope = '退回旧版'; const market = await put('market.json', JSON.stringify(sample.market)); const files = [`--original=${await put('original.json', RAW)}`, `--market=${market}`, `--today=${DAY}`];
  const made = await cli(`--ledger=${await put('sealed.json', sealed)}`, `--also=${await put('phone.json', backup)}`, ...files, `--out=${dir('back')}`); check('核对通过', made.code === 0, made.stdout); check('屏幕上没有代码和金额', !/600900|青禾|\d+\.\d{2}/.test(made.stdout), made.stdout);
  const restored = await readFile(join(dir('back'), '旧版账本.json'), 'utf8'); const pack = join(dir('back'), '恢复包.json');
  check('同一个目录不覆盖', (await cli(`--ledger=${join(temp, 'sealed.json')}`, ...files, `--out=${dir('back')}`)).code === 2); check('不肯写进项目目录', (await cli(`--ledger=${join(temp, 'sealed.json')}`, `--out=${join(ROOT, 'docs')}`)).code === 2);
  hub.files.set(PRIVATE, RAW); hub.files.set(PUBLIC, JSON.stringify({ symbols: Object.keys(sample.market.quotes).filter((symbol) => symbol !== '000895.SZ') })); const shelf = JSON.stringify([...hub.files]);
  check('清设备以前：这台的备份都已经在恢复包里', (await cli(`--covers=${pack}`, `--also=${join(temp, 'phone.json')}`)).code === 0); check('停写的那份里没有后来那一笔，不让直接解封', (await cli(`--unseal=${join(temp, 'sealed.json')}`, `--also=${join(temp, 'phone.json')}`, `--out=${dir('refused')}`)).code === 1 && !existsSync(dir('refused')));

  /* 4 ── 默认的查账办法：只在这台电脑上看，云端和公开名单都不碰 */
  scope = '本机查账'; const viewer = fork(join(ROOT, 'scripts/v3/rollback.mjs'), [`--view=${join(dir('back'), '旧版账本.json')}`, `--market=${market}`], { cwd: ROOT, silent: true }); const closed = new Promise((resolve) => { viewer.once('exit', resolve); });
  const url = await Promise.race([new Promise((resolve) => { viewer.once('message', (message) => resolve(message.url)); }), closed.then((code) => { throw new Error(`本机查账没有打开，退出码 ${code}`); })]); live = 'view'; const sent = outside.length;
  const desk = await device(); const openView = async () => { await desk.page.goto(url); await desk.page.waitForFunction(() => /\d/.test(document.querySelector('#homeHero')?.innerText || ''), { polling: 50 }); await wait(700); }; await openView(); const readable = (Date.now() - began) / 1000;
  const inView = () => kept(desk.page); let seen = await inView(); check('看到的是恢复的账，不是示例', close(seen.currentCashCny, CASH + 30) && seen.holdings.length === JSON.parse(restored).holdings.length && oldHas(seen, 'trades', trade) && oldHas(seen, 'ipoRounds', round), seen.currentCashCny);
  check('首页的净资产和手算一致', (await text(desk.page, '#homeHero')).replace(/\s/g, '').includes('359,57') && close(seen.dailySnapshots.find((item) => item.date === DAY).netCny, NET + 30), await text(desk.page, '#homeHero')); await shot(desk.page, '3-本机查账');
  const said = await syncOld(desk.page); check('点了同步也不问授权、不写云端', /Token/.test(said) && !hub.writes.length, said);
  await desk.page.evaluate((key) => localStorage.setItem(key, 'drill-only'), GITHUB_TOKEN_STORAGE_KEY); await syncOld(desk.page); check('就算有授权，同步也到不了 GitHub', await desk.page.evaluate(() => fetch('https://api.github.com/repos/x/y').then(() => false, () => true)) && !hub.writes.length && !hub.dispatched && JSON.stringify([...hub.files]) === shelf);
  check('页面没有向外发任何请求', outside.length === sent, JSON.stringify(outside.slice(sent, sent + 3)));
  await desk.page.evaluate((key) => { const book = JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify({ ...book, currentCashCny: 1 })); }, STORAGE_KEY); await openView(); seen = await inView(); check('不留在浏览器里，重开还是恢复的那一份', close(seen.currentCashCny, CASH + 30));
  check('不带口令的打不开', (await fetch(new URL('/', url))).status === 404); check('查账的页面没有报错', !desk.page.problems.length, desk.page.problems[0]);
  viewer.disconnect(); check('关掉以后什么都不剩', await closed === 0 && await fetch(url).then(() => false, () => true));

  /* 5 ── 当作另外得到了同意：放回云端，换回旧版 */
  scope = '同意后放回云端'; live = 'old'; check('版本号不对放不进去', !hub.put(PRIVATE, restored, 'x') && hub.get(PRIVATE) === RAW); check('放回云端', operator(restored));
  const fresh = await device({ token: true }); await openOld(fresh.page); const told = await syncOld(fresh.page); fresh.first = fresh.page.asked; await openOld(fresh.page); const ready = (Date.now() - began) / 1000;
  let now = await kept(fresh.page); check('全新的设备先问一次，以云端为准', fresh.first); check('全新的旧版从云端恢复', close(now.currentCashCny, CASH + 30), `${told} ${now.currentCashCny}`); check('旧版首页的净资产', (await text(fresh.page, '#homeHero')).replace(/\s/g, '').includes('359,57'), await text(fresh.page, '#homeHero')); await shot(fresh.page, '4-恢复后的旧版');
  check('新增的都在', oldHas(now, 'trades', trade) && now.cashFlows.find((item) => item.id === flow)?.amountCny === 1200 && oldHas(now, 'ipoRounds', round)); check('删除的没有回来，标记在', !oldHas(now, 'cashFlows', 'cf_aug_in') && now.recordTombstones.cashFlowIds.includes('cf_aug_in'));
  const paid = now.dividendLedger.filter((item) => item.sourceId === DUE); check('实收只有一笔', paid.length === 1 && paid[0].confirmed && paid[0].netCny === 312); const snap = now.dailySnapshots.find((item) => item.date === DAY); check('旧版算出的净资产和手算一致', close(snap.netCny, NET + 30), snap.netCny);
  const shown = await fresh.page.evaluate(() => { document.querySelector('[data-page-nav="records"]').click(); return new Promise((resolve) => { setTimeout(() => resolve(document.querySelector('#recordsPage').innerText.replace(/\s+/g, ' ')), 700); }); }); check('流水页看得到切换后记的', shown.includes('青禾科技') && shown.includes('1,200'), shown.slice(0, 200)); await shot(fresh.page, '5-旧版流水');
  // 线上现在跑的那份 Python 结算
  const settled = join(temp, 'settled.json'); execFileSync('python', [join(old.source, 'scripts/settle_private_portfolio.py'), '--portfolio', join(dir('back'), '旧版账本.json'), '--output', settled, '--market', market, '--today', DAY], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  const after = JSON.parse(await readFile(settled, 'utf8')); check('线上那版后台结算：现金、流水、实收不变', close(after.currentCashCny, CASH + 30) && after.trades.length === now.trades.length && after.cashFlows.length === now.cashFlows.length && after.dividendLedger.filter((item) => item.sourceId === DUE).length === 1); const held = after.dailySnapshots.find((item) => item.date === DAY).holdings.find((item) => item.symbol === '600900.SH'); check('线上那版后台结算：持股没有算错', held?.shares === 2100, held?.shares);

  /* 6 ── 旧版接着用 */
  scope = '旧版接着记'; await openOld(fresh.page); await fresh.page.evaluate(() => document.querySelector('#quickAddButton, [data-home-action="quick-add"]').click()); await wait(200); await fresh.page.evaluate(() => document.querySelector('[data-modal-action="open-cash-flow"]').click()); await wait(200);
  await fresh.page.evaluate(() => { const input = document.querySelector('#modalCashFlowAmountInput'); input.value = '60'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-modal-action="save"]').click(); }); await wait(400); now = await kept(fresh.page); check('旧版能接着记', close(now.currentCashCny, CASH + 90), now.currentCashCny);
  await syncOld(fresh.page); const remote = () => JSON.parse(hub.get(PRIVATE)); check('同步后云端一致，删掉的没有回来', close(remote().currentCashCny, CASH + 90) && !oldHas(remote(), 'cashFlows', 'cf_aug_in') && remote().trades.length === now.trades.length); check('没有版本冲突', hub.refused === 1, hub.refused);
  // 已知的旧版行为，手册里要写：同步会把持仓代码加进公开名单
  check('已知：旧版一同步就公开新代码', JSON.parse(hub.get(PUBLIC)).symbols.includes('000895.SZ'));

  /* 7 ── 还留着切换前旧账的设备：不能直接同步 */
  scope = '留着旧账的设备'; const good = hub.get(PRIVATE); const stale = await device({ raw: RAW, token: true }); await openOld(stale.page); await syncOld(stale.page);
  check('已知：直接同步会用本机的旧现金盖掉云端', close(remote().currentCashCny, START), remote().currentCashCny); check('盖掉以后按版本号放得回来', operator(good) && close(remote().currentCashCny, CASH + 90));
  await stale.page.evaluate((key) => localStorage.removeItem(key), STORAGE_KEY); await openOld(stale.page); await syncOld(stale.page); now = await kept(stale.page); check('先清掉旧账再同步，和云端一致', close(now.currentCashCny, CASH + 90) && !oldHas(now, 'cashFlows', 'cf_aug_in') && hub.get(PRIVATE) === good, now.currentCashCny);
  const twice = await device({ token: true }); await openOld(twice.page); await openOld(twice.page); await syncOld(twice.page); check('已知：新设备打开过再重开才同步，会把出厂模板并进云端', !twice.page.asked && remote().holdings.length > JSON.parse(good).holdings.length, remote().holdings.length); check('并进去以后也放得回来', operator(good) && hub.get(PRIVATE) === good);
  [fresh, stale].forEach(({ page: one }) => check('旧版页面没有报错', !one.problems.length, one.problems[0]));

  /* 8 ── 修好以后再切回 V3。先试没有用旧版记过账的 */
  scope = '没记新账也切回'; live = 'v3'; const days = [`--market=${market}`, `--today=${DAY}`]; const goBack = (name, ...rest) => cli('--return', `--pack=${pack}`, ...rest, ...days, `--out=${dir(name)}`); const nothing = (name) => !existsSync(join(dir(name), 'V3账本.json'));
  const lame = JSON.parse(restored); lame.cashFlows = lame.cashFlows.filter((item) => item.id !== flow); let index = 0;
  for (const [name, content] of [['切换前的旧文件', RAW], ['空壳', '{"version":5,"holdings":[]}'], ['少了一笔又没有删除标记', JSON.stringify(lame)]]) { index += 1; const tried = await goBack(`bad${index}`, `--current=${await put(`bad${index}.json`, content)}`); check(`${name}：停下，不生成账本，留下说明`, tried.code === 1 && nothing(`bad${index}`) && existsSync(join(dir(`bad${index}`), '核对结果.json')), tried.stdout); }
  check('不说明旧版有没有记过账，不往下走', (await goBack('none')).code === 2); check('云端已经不是停写的那份，停下', (await goBack('moved', '--unchanged', `--remote=${join(temp, 'cloud.json')}`)).code === 1 && nothing('moved'));
  check('云端还停在停写时', await cloud() === sealed); const plain = await goBack('plain', '--unchanged', `--remote=${join(temp, 'sealed.json')}`); check('以恢复包为准合得起来', plain.code === 0, plain.stdout); await cloud(await readFile(join(dir('plain'), 'V3账本.json'), 'utf8'));
  await openV3(page, 'sync'); await wait(900); const kin = await own(); const top = JSON.parse(await cloud()).ledger; [['云端', top], ['一直留着账本的手机', kin]].forEach(([name, book]) => check(`${name}：停写后多记的 30 元在，只有一笔`, close(book.currentCashCny, CASH + 30) && book.cashFlows.filter((item) => item.amountCny === 30).length === 1 && book.revisions.length === 8, book.currentCashCny));

  /* 9 ── 用旧版记过账的 */
  scope = '再切回 V3'; const again = await cli('--return', `--pack=${pack}`, `--current=${await put('now.json', hub.get(PRIVATE))}`, `--market=${market}`, `--today=${DAY}`, `--out=${dir('again')}`); check('合得起来', again.code === 0, again.stdout);
  const next = await device(); await openV3(next.page, 'import'); await (await next.page.$('main input[type=file]')).uploadFile(join(dir('again'), 'V3账本.json')); await wait(500); await tap(next.page, 'form:adopt'); await wait(600); const { book: whole } = await database(next.page, NAME).catch(async () => { const plain = await next.context.newPage(); await plain.goto(`${origin}/blank`); return database(plain, NAME); });
  check('回退期间旧版记的也在', close(whole.currentCashCny, CASH + 90) && whole.cashFlows.some((item) => item.amountCny === 60), whole.currentCashCny); const ipo = whole.ipoRounds.find((item) => item.id === round); check('单列的费用回来了', ipo.feeCny === 5 && ipo.costPerShare === 10 && ipo.sells[0].feeCny === 5); check('修订历史一次不少', whole.revisions.length === 8, whole.revisions.length); check('实收凭据回来了', whole.dividendLedger.find((item) => item.sourceId === DUE).receipt?.net === 312);
  check('恢复写入，内容和停写前相同', (await cli(`--unseal=${join(temp, 'sealed.json')}`, `--out=${dir('open')}`)).code === 0 && JSON.stringify(JSON.parse(await readFile(join(dir('open'), '恢复写入.json'), 'utf8')).ledger) === JSON.stringify(JSON.parse(last).ledger));
  scope = '隔离'; const sentBy = outside.filter(([site]) => site === 'v3'); if (LIVE) check('V3 只写私有仓里自己的那个文件，旧版那份只读', sentBy.length > 0 && sentBy.every(([, host, what]) => { const [method, path] = what.split(' '); return host === 'api.github.com' && ([`/repos/${LEDGER}`, `/repos/${GITHUB_PRIVATE_REPO}`].includes(path) || (path === `/repos/${PRIVATE}` && ['GET', 'OPTIONS'].includes(method))); }), JSON.stringify([...new Set(sentBy.map(([, , what]) => what))])); else check('V3 页面没有往外发请求', !sentBy.length, JSON.stringify(outside.slice(0, 3))); check('本机查账没有往外发请求', !outside.some(([site]) => site === 'view')); check('旧版只到过假的 GitHub 和被拦下的行情', outside.every(([, host]) => ['api.github.com', 'qt.gtimg.cn'].includes(host))); [page, next.page].forEach((one) => check('V3 页面没有报错', !one.problems.length, one.problems[0]));
  return { readable, ready };
}

const guard = setTimeout(() => { console.log('✗ 超过五分钟没有走完'); process.exit(1); }, 300000); let seconds = null;
try {
  [old] = await Promise.all([buildOld(), build({ configFile: join(ROOT, LIVE ? 'vite.release.config.js' : 'vite.v3.config.js'), root: join(ROOT, LIVE ? 'release' : '.'), logLevel: 'silent', build: { outDir: sites.v3, emptyOutDir: true } })]); sites.old = old.site;
  browser = await openBrowser(); seconds = await drill();
} catch (error) { check('走完', false, `${error.message.slice(0, 220)} ${(error.stack.match(/verify-rollback\.mjs:\d+/g) || []).slice(0, 2).join(' ')}`); } finally { clearTimeout(guard); await browser?.close(); server.close(); await Promise.all([old?.clean(), rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })]); }
console.log(Object.entries(evidence).map(([name, total]) => `${name} ${total}`).join('，'));
if (seconds !== null) console.log(`机器用时，不含人工操作：停写到本机查得到账 ${seconds.readable.toFixed(1)} 秒，再到放回云端查得到账 ${seconds.ready.toFixed(1)} 秒`);
if (args.write && !problems.length) { await mkdir(OUT, { recursive: true }); await writeFile(join(OUT, LIVE ? 'I3-正式入口回退证据.json' : 'I2-演练证据.json'), `${JSON.stringify({ 说明: '合成账本、无头浏览器、假的 GitHub。旧版从切换前的提交构建。', 旧版提交: OLD, 检查: count, 问题: problems, 分组: evidence, 停写到本机可查账_机器秒数: Number(seconds.readable.toFixed(1)), 停写到云端恢复可查账_机器秒数: Number(seconds.ready.toFixed(1)) }, null, 2)}\n`); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
