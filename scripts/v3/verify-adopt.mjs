#!/usr/bin/env node
/* K1：第一次接上云端，旧账在云端对过账。npm run v3:adopt [-- --write] [--shots] [--only=采用,单独选,又变了,又变了共同,中断,恢复,遮罩,尺寸]
   走正式入口的候选产物，跨年，元旦打开。云端是假的 GitHub，看的是它实际收到的和浏览器数据库里实际写成的。
   手算的数在 tests/v3/adopt-kit.mjs。只用合成账本和临时配置，不联网，只开一个浏览器。 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { GITHUB_PRIVATE_REPO, GITHUB_TOKEN_STORAGE_KEY, STORAGE_KEY } from '../../src/constants.js';
import { writeExchange } from '../../src/storage/exchange.js';
import { upgradeSnapshot } from '../../src/storage/snapshot.js';
import { FIXED, LATER, NEW_CASH, OLD_CASH, TODAY, change, market, newBook, oldBook } from '../../tests/v3/adopt-kit.mjs';
import { openBrowser, parseArgs, listen } from './browser.mjs';
import { TYPES } from './lib/old-site.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)); const OUT = join(ROOT, 'docs/V3交付/K批'); const args = parseArgs(); const BASE = '/bebop-ledger-web/';
const LEDGER = `${GITHUB_PRIVATE_REPO}/contents/data/ledger-v3.json`; const GOOD = 'adopt-check-only'; const ALL = FIXED + LATER + 1;
const problems = []; const tally = {}; let count = 0; let browser; let origin = '';
const checker = (scope) => (name, passed, detail = '') => { count += 1; tally[scope] = (tally[scope] || 0) + 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 400)}）` : ''}`); };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const near = (left, right) => Math.abs(left - right) < 0.005;
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-adopt-'));
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(request.url.split('?')[0]); const name = path.startsWith(BASE) ? normalize(path.slice(BASE.length)).replaceAll('\\', '/').replace(/^\.$/, '') || 'index.html' : '';
  if (name === 'blank') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end('<!doctype html>'); return; }
  try { if (!name || name.startsWith('..')) throw new Error('不在里面'); const body = name === 'data/market.json' ? JSON.stringify(market) : await readFile(join(temp, name)); response.writeHead(200, { 'Content-Type': `${TYPES[extname(name)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-store' }); response.end(body); } catch { response.writeHead(404); response.end(); }
});
/* 云端：已经对过账的新账本 */
const cloudText = (book) => writeExchange({ ...upgradeSnapshot(structuredClone(book)), ledgerInfo: { ...upgradeSnapshot(structuredClone(book)).ledgerInfo, id: 'lg_cloud', savedAt: '2026-12-31T14:00:00.000Z' } });
function makeHub(book = newBook) {
  const hub = { text: cloudText(book), puts: 0, others: [], lose: 0, refuse: 0 }; const sha = () => createHash('sha1').update(hub.text).digest('hex');
  hub.book = () => JSON.parse(hub.text).ledger;
  hub.answer = (request) => {
    const path = new URL(request.url()).pathname.replace('/repos/', ''); const method = request.method(); const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    const reply = (status, body) => request.respond({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (method === 'OPTIONS') return request.respond({ status: 204, headers });
    if (path === GITHUB_PRIVATE_REPO) return reply(200, {});
    if (path !== LEDGER) { hub.others.push(`${method} ${path}`); return reply(404, {}); }
    if (method === 'GET') return reply(200, { sha: sha(), content: Buffer.from(hub.text).toString('base64'), encoding: 'base64' });
    if (hub.refuse > 0) { hub.refuse -= 1; return request.abort(); }
    const { content, sha: seen } = JSON.parse(request.postData()); if (sha() !== seen) return reply(409, {});
    hub.text = Buffer.from(content, 'base64').toString('utf8'); hub.puts += 1;
    if (hub.lose > 0) { hub.lose -= 1; return request.abort(); } // 写进去了，答复丢了
    return reply(200, { content: { sha: sha() } });
  };
  return hub;
}
/* 放行行情地址以后（K2b）会去取公开报价：这里一律掐断，不算往外发；带了授权码或内容的照样算 */
const plainQuote = (request) => request.url().startsWith('https://qt.gtimg.cn/q=') && request.method() === 'GET' && !request.headers().authorization && !request.postData();
const clock = (start) => { const shift = start - Date.now(); const Real = Date; window.Date = class extends Real { constructor(...rest) { super(...(rest.length ? rest : [Real.now() + shift])); } static now() { return Real.now() + shift; } }; };
async function device(hub, { raw = oldBook, width = 390, height = 844, dark = false } = {}) {
  const context = await browser.createBrowserContext(); const page = await context.newPage(); page.setDefaultTimeout(9000); page.errors = []; page.outside = []; page.cut = false;
  page.on('pageerror', (error) => page.errors.push(error.message)); await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]); await page.evaluateOnNewDocument(clock, Date.parse(`${TODAY}T10:00:00+08:00`));
  await page.setRequestInterception(true);
  page.on('request', (request) => { const url = request.url(); if (url.startsWith(origin) || /^(data|blob):/.test(url)) return void request.continue(); if (plainQuote(request)) return void request.abort(); if (!url.startsWith('https://api.github.com/')) { page.outside.push(url); return void request.abort(); } return void (page.cut ? request.abort() : hub.answer(request)); });
  await page.goto(`${origin}${BASE}blank`); await page.evaluate((all) => Object.entries(all).forEach(([key, value]) => localStorage.setItem(key, value)), { [STORAGE_KEY]: JSON.stringify(raw), [GITHUB_TOKEN_STORAGE_KEY]: GOOD });
  return { context, page, hub };
}
const settle = () => wait(170);
const words = (page, selector = 'main') => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const flat = async (page, selector) => (await words(page, selector)).replace(/\s/g, '');
const open = async ({ page }, hash = '') => { await page.goto(`${origin}${BASE}#${hash}`); await page.reload(); await page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready', { polling: 50 }); await settle(); };
const go = async (page, hash) => { await page.evaluate((next) => { location.hash = next; }, hash); await page.waitForFunction((route) => document.querySelector('main')?.dataset.route === route, { polling: 40 }, hash.split('?')[0].split('/')[0]); await settle(); };
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll('main [data-a], .layer:not([hidden]) [data-a], .apphead [data-a], .toast [data-a]')].filter((one) => one.dataset.a === name || (name.endsWith('*') && one.dataset.a.startsWith(name.slice(0, -1)))).at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(); };
const until = (page, part, selector = 'main') => page.waitForFunction((name, text) => document.querySelector(name)?.innerText.includes(text), { polling: 50 }, selector, part).then(() => true, () => false);
const saved = (page) => page.evaluate(() => new Promise((resolve, reject) => { const request = indexedDB.open('bebop-ledger-v3'); request.onerror = () => reject(request.error); request.onupgradeneeded = () => request.transaction.abort(); request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records', 'commits']); tx.objectStore('commits').getAll().onsuccess = ({ target }) => { const last = target.result.filter((item) => !item.aside).sort((a, b) => b.revision - a.revision)[0]; if (!last) { db.close(); resolve(null); return; } tx.objectStore('records').get(last.key).onsuccess = (event) => { db.close(); resolve(JSON.parse(event.target.result.text)); }; }; }; })).catch(() => null);
const start = async (one) => { await open(one, 'sync'); await tap(one.page, 'form:enable'); return until(one.page, '云端有', '.hero'); };
const lines = (book, id) => book.trades.filter((item) => item.id === id).length;
const mark = (id, more = {}) => ({ id, date: '2026-12-30', symbol: '600036.SH', side: 'buy', shares: 100, price: 40, currency: 'CNY', fxRate: 1, feeCny: 5, cashTrackedCny: -4005, bucket: 'core', note: '', createdAt: '2026-12-30T03:00:00Z', updatedAt: '2026-12-30T03:00:00Z', ...more });
const put = (book, item) => change(book, (next) => { next.trades = [item, ...next.trades]; next.currentCashCny += item.cashTrackedCny; });
const shoot = async (page, name) => { if (!args.shots) return; await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); window.scrollTo(0, 0); }); await settle(); await page.screenshot({ path: join(OUT, 'K1截图', `${name}.png`), fullPage: true }); };
const finish = async (check, { page, context, hub }) => { check('页面没有报错', !page.errors.length, page.errors[0]); check('没有往别处发请求', !page.outside.length, page.outside[0]); check('云端只动新账本', hub.others.every((item) => item.startsWith('GET')), hub.others.join()); await context.close(); };

/* 卡片上已经是 24 元的那一版 */
const fee24 = (page) => page.waitForFunction(() => [...document.querySelectorAll('.version')].some((node) => node.innerText.includes('¥224')), { polling: 40 }).then(() => settle()).then(() => true, () => false);
const GROUPS = {
  /* 从头到尾走一遍 */
  async 采用(check) {
    const hub = makeHub(); const before = hub.text; const one = await device(hub); const { page } = one;
    check('停下来，说清是云端更正', await start(one), await words(page)); check('写明几处', (await words(page, '.hero')).includes(`云端有 ${ALL} 处更正`), await words(page, '.hero')); check('不列几十张卡片', !await page.$('.version')); let shown = await flat(page);
    // 净资产 370,496.60 → 369,676.60；现金 25,620.60 → 24,800.60；2026 年收益 34,776 → 34,656
    for (const [name, text] of [['净资产', '¥370,496.60→¥369,676.60'], ['现金余额', '¥25,620.60→¥24,800.60'], ['股票市值不变', '股票市值¥349,876.00'], ['去年收益', '2026年收益¥34,776.00→¥34,656.00'], ['年末净资产', '2026年末净资产¥370,496.60→¥369,676.60']]) check(`采用以后：${name}`, shown.includes(text), shown.slice(0, 420));
    for (const text of ['买卖·费用', `${FIXED}笔`, '股息·到账日', `${LATER}笔`, '现金余额·云端另外核对过', '云端补录的', '1笔', '1天的资产快照', '同一份行情']) check(`写明改了什么：${text}`, shown.includes(text), shown);
    await page.evaluate(() => document.querySelectorAll('details').forEach((node) => { node.open = true; })); shown = await flat(page); check('逐笔看得到前后', shown.includes('费用¥0→¥5') || shown.includes('费用¥0.00→¥5.00'), shown.slice(400, 900)); check('两边各是多少', shown.includes('这台设备·记到2026年12月31日') && shown.includes('云端·2026年12月31日22:00存'), shown.slice(300, 800)); await shoot(page, '1-一次采用');
    await go(page, 'home'); shown = await words(page); check('总览写明是这台设备的数', shown.includes(`这台设备的数，和云端还有 ${ALL} 处不同`) && /处不同 · 今天 \d\d:\d\d/.test(shown), shown.slice(0, 200)); await page.evaluate(() => document.querySelector('[data-a="range:3"]').click()); await settle(); check('收益写明是本机的', (await words(page)).includes('本机账面收益')); check('没有核对过的不上红绿', await page.evaluate(() => !document.querySelector('.stats.totline .up, .stats.totline .down'))); await shoot(page, '2-总览');
    for (const route of ['income', 'annual', 'allocation', 'track']) { await go(page, route); check(`${route} 也写明`, (await words(page)).includes('这台设备的数')); } await go(page, 'annual'); check('年度回顾的主数字写明本机', (await words(page, 'main .hero')).includes('本机'), await words(page, 'main .hero')); await shoot(page, '3-年度回顾');
    await tap(page, 'share:*'); check('分享图写明估算', (await words(page)).includes('估算'), await words(page)); await go(page, 'home'); await tap(page, 'go:sync'); check('只是看看，两边都没有动', hub.text === before && hub.puts === 0 && near((await saved(page))?.currentCashCny ?? OLD_CASH, OLD_CASH));
    await until(page, '采用云端更正'); await page.evaluate(() => { const button = document.querySelector('[data-a="form:adopt"]'); button.click(); button.click(); }); check('按一次就好', await until(page, '已同步', '.hero'), await words(page)); check('说一声', await until(page, '已采用云端更正', '.toast'), await words(page, '.toast')); const book = await saved(page); check('这台设备用上更正', near(book.currentCashCny, NEW_CASH), book.currentCashCny); check('云端的数没有变', near(hub.book().currentCashCny, NEW_CASH)); check('按旧数算的那天没有带上去', !hub.book().dailySnapshots.some((item) => item.date === '2026-12-30') && !book.dailySnapshots.some((item) => item.date === '2026-12-30'));
    await go(page, 'home'); shown = await flat(page); check('总览是更正后的数，不再提示', shown.includes('369,676.60') && !shown.includes('这台设备的数') && !shown.includes('本机'), shown.slice(0, 200)); await open(one, 'annual'); shown = await words(page); check('重开以后年度回顾也不再提示', !shown.includes('这台设备的数') && !shown.includes('本机'), shown.slice(0, 160)); const { puts } = hub; await open(one, 'sync'); await tap(page, 'form:check'); await wait(400); check('再同步不重复写', hub.puts === puts && await until(page, '已同步', '.hero')); await finish(check, one);
  },
  /* 拿不准的单独选；逐处选也行 */
  async 单独选(check) {
    const hub = makeHub(put(newBook, mark('tr_cloud', { date: '2026-12-29', feeCny: 6, cashTrackedCny: -4006 }))); const before = hub.text;
    const raw = change(put(oldBook, mark('tr_mine')), (book) => { Object.assign(book.trades.find((item) => item.id === 'tr_k1_0'), { feeCny: 7, cashTrackedCny: -207, updatedAt: '2026-12-31T12:00:00Z' }); book.currentCashCny -= 7; }); const one = await device(hub, { raw }); const { page } = one; await start(one);
    let shown = await words(page); check('两处要定的单独列出', shown.includes('要你定的') && shown.includes('2 处没选'), shown); check('没有替用户选', await page.evaluate(() => document.querySelectorAll('.version').length === 4 && !document.querySelector('.version[aria-checked="true"]'))); check('像重复的问是不是同一笔', shown.includes('是同一笔，用云端的') && shown.includes('是两笔，都留着') && shown.includes('这台设备记的')); check('没选的写明先怎么算', shown.includes('没选的先照这台设备的算')); await shoot(page, '4-单独选');
    check('按钮说还差几处', (await words(page, '.primary')).includes('还有 2 处要选')); await tap(page, 'form:adopt'); check('没选完按了不保存，停到那一处', hub.text === before && await page.evaluate(() => Boolean(document.activeElement?.closest('.version'))));
    const pick = async (word) => { await page.evaluate((text) => [...document.querySelectorAll('.version')].find((node) => node.innerText.includes(text)).click(), word); await settle(); }; await pick('是同一笔'); await page.evaluate(() => [...document.querySelectorAll('.version')].find((node) => node.dataset.a.endsWith(':mine')).click()); await settle(); check('选好了能保存', (await words(page)).includes('都选好了') && (await words(page, '.primary')).includes('按选好的保存'), await words(page, '.primary'));
    await tap(page, 'toggle:each'); check('能逐处选', await page.evaluate((total) => document.querySelectorAll('.conflict').length === total, ALL + 1), await page.evaluate(() => document.querySelectorAll('.conflict').length)); await tap(page, 'toggle:each'); await tap(page, 'form:adopt'); check('存好', await until(page, '已同步', '.hero'), await words(page)); const book = hub.book();
    // 24,800.60 − 4,006，另有一笔留着这台设备的 7 元，比 5 元多 2 元
    check('重复的只留一笔，自己改过的留着', lines(book, 'tr_cloud') === 1 && lines(book, 'tr_mine') === 0 && book.trades.find((item) => item.id === 'tr_k1_0').feeCny === 7); check('现金和手算一致', near(book.currentCashCny, NEW_CASH - 4006 - 2), book.currentCashCny); await finish(check, one);
  },
  /* K1-03：选过以后有一边又变了，先前的选择不能套到新的内容上。这台设备费用 7，云端 5，别的设备又改成 24 */
  async 又变了(check) {
    const raw = change(oldBook, (book) => { Object.assign(book.trades.find((item) => item.id === 'tr_k1_0'), { feeCny: 7, cashTrackedCny: -207, updatedAt: '2026-12-31T12:00:00Z' }); book.currentCashCny -= 7; });
    const cloud24 = (id = 'tr_k1_0', at = '11:40') => cloudText(change(newBook, (book) => { Object.assign(book.trades.find((item) => item.id === id), { feeCny: 24, cashTrackedCny: -224, updatedAt: `2026-12-31T${at}:00Z` }); book.currentCashCny -= 19; }));
    const begin = async (given = raw) => { const hub = makeHub(); const one = await device(hub, { raw: given, width: 360, height: 760 }); await start(one); return { hub, one, page: one.page }; };
    const blank = (page) => page.evaluate(() => document.querySelectorAll('.conflict').length === 1 && !document.querySelector('.version[aria-checked="true"]'));
    const feeOf = (book) => book.trades.find((item) => item.id === 'tr_k1_0').feeCny;
    /* 再按没有用，重选以后只写一次，余额和手算一致。选这台设备的 24,800.60 − 2，选云端的 24,800.60 − 19 */
    const again = async (name, { hub, one, page }, side, [value, cash]) => {
      const before = hub.text; const { puts } = hub; check(`${name}：变了以后没有选中哪一边`, await blank(page)); check(`${name}：说这一处又变了`, (await words(page)).includes('这一处又变了，重新选一次') && (await words(page, '.primary')).includes('还有 1 处要选'), await words(page, '.primary')); if (name.startsWith('后台')) await shoot(page, '6-又变了');
      await tap(page, 'form:adopt'); await wait(350); await tap(page, 'form:adopt'); await wait(350); check(`${name}：没重选，再按两次也不写`, hub.text === before && hub.puts === puts && feeOf((await saved(page)) || raw) === feeOf(raw));
      await tap(page, `form:pick:0:${side}`); check(`${name}：重选以后卡片还在`, await page.evaluate((to) => document.querySelector(`[data-a="form:pick:0:${to}"]`)?.ariaChecked === 'true', side)); await tap(page, 'form:adopt'); check(`${name}：重选以后存好`, await until(page, '已同步', '.hero'), await words(page));
      const book = await saved(page); check(`${name}：只写一次`, hub.puts === puts + 1, hub.puts - puts); check(`${name}：两边都是重选的那个`, feeOf(hub.book()) === value && feeOf(book) === value, feeOf(hub.book())); check(`${name}：余额和手算一致`, near(book.currentCashCny, cash) && near(hub.book().currentCashCny, cash), book.currentCashCny); await finish(check, one);
    };
    const MINE = [7, NEW_CASH - 2]; const CLOUD = [24, NEW_CASH - 19];
    for (const [first, then, result, at] of [['mine', 'mine', MINE, '11:40'], ['theirs', 'theirs', CLOUD, '11:40'], ['mine', 'theirs', CLOUD, '13:00']]) {
      const item = await begin(); await tap(item.page, `form:pick:0:${first}`); item.hub.text = cloud24('tr_k1_0', at); const before = item.hub.text; await tap(item.page, 'form:adopt'); await fee24(item.page); check('保存时变了没有写', item.hub.puts === 0 && item.hub.text === before); await again(`保存时，先选${first}，${at}`, item, then, result);
    }
    { const item = await begin(); await tap(item.page, 'form:pick:0:mine'); item.hub.text = cloud24(); await item.page.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); }); check('后台刷新列出新的', await fee24(item.page)); await again('后台刷新', item, 'mine', MINE); }
    { const item = await begin(); const { page, hub } = item; await tap(page, 'form:pick:0:mine'); hub.text = cloud24('tr_k1_9'); await tap(page, 'form:adopt'); await wait(400); check('变的是别的一笔：没有写，选过的还在', hub.puts === 0 && await page.evaluate(() => document.querySelector('[data-a="form:pick:0:mine"]')?.ariaChecked === 'true')); await tap(page, 'form:adopt'); check('看过再按一次就好', await until(page, '已同步', '.hero')); check('两处都对', feeOf(hub.book()) === 7 && near(hub.book().currentCashCny, NEW_CASH - 2 - 19), hub.book().currentCashCny); await finish(check, item.one); }
    { const item = await begin(); const { page, hub } = item; await tap(page, 'form:pick:0:mine'); page.cut = true; await tap(page, 'form:adopt'); await wait(400); page.cut = false; hub.text = cloud24(); await open(item.one, 'sync'); await fee24(page); check('断网重开以后没有预先选', await blank(page) && hub.puts === 0); await finish(check, item.one); }
    { const item = await begin(oldBook); const { page, hub } = item; await tap(page, 'toggle:each'); const at = await page.evaluate(() => [...document.querySelectorAll('.conflict')].findIndex((node) => node.innerText.includes('9 月 1 日'))); await tap(page, `form:pick:${at}:mine`); await tap(page, 'toggle:each'); hub.text = cloud24(); const before = hub.text; await tap(page, 'form:adopt'); await until(page, '要你定的'); check('逐处改选过的又变了：单独列出来，不退回云端的', await blank(page) && hub.text === before, await words(page, '.primary')); await tap(page, 'form:adopt'); await wait(300); check('没重选不写', hub.text === before); await tap(page, 'form:pick:0:mine'); await tap(page, 'form:adopt'); check('重选以后存好', await until(page, '已同步', '.hero') && feeOf(hub.book()) === 0 && hub.puts === 1, feeOf(hub.book())); await finish(check, item.one); }
  },
  /* 已经有共同的一份，两边又改了同一笔。默认留这台设备的，按下也算选定 */
  async 又变了共同(check) {
    const feeOf = (book) => book.trades.find((item) => item.id === 'tr_k1_0').feeCny; const picked = (page) => page.evaluate(() => document.querySelector('.version[aria-checked="true"]')?.dataset.a || '');
    const online = (page) => page.evaluate(() => { window.dispatchEvent(new Event('online')); });
    const walk = async (first, way) => {
      const name = `${way}，${first ? '选了云端' : '默认这台设备'}`; const hub = makeHub(); const one = await device(hub, { width: 360, height: 760 }); const { page } = one; await start(one); await tap(page, 'form:adopt'); await until(page, '已同步', '.hero'); const base = hub.book();
      const cloud = (feeCny) => writeExchange(change(base, (book) => { Object.assign(book.trades.find((item) => item.id === 'tr_k1_0'), { feeCny, cashTrackedCny: -200 - feeCny, updatedAt: '2027-01-01T01:00:00Z' }); book.currentCashCny -= feeCny - 5; }));
      // 断网时这台设备改成 7，云端改成 6
      page.cut = true; await go(page, 'home'); await page.evaluate(() => { const button = document.createElement('button'); button.dataset.a = 'edit:trade:tr_k1_0'; document.querySelector('#v3App').append(button); button.click(); button.remove(); }); await settle();
      await page.evaluate(() => { const input = document.querySelector('form [name=feeCny]'); input.value = '7'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await page.click('form .primary'); check(`${name}：本机改好`, await until(page, '已更正', '.toast')); hub.text = cloud(6); page.cut = false; await open(one, 'sync'); await until(page, '1 处待选', '.hero');
      check(`${name}：照旧默认这台设备的`, (await picked(page)).endsWith(':mine')); if (first) await tap(page, `form:pick:0:${first}`); const { puts } = hub;
      if (way === '断网重试') { page.cut = true; await tap(page, 'form:resolve'); await wait(300); page.cut = false; await online(page); await until(page, '1 处待选', '.hero'); await settle(); check(`${name}：内容没变，选过的还在`, (await picked(page)).endsWith(`:${first || 'mine'}`), await picked(page)); hub.text = cloud(24); await online(page); } else { hub.text = cloud(24); await tap(page, 'form:resolve'); }
      await fee24(page); const before = hub.text; check(`${name}：变了以后没有选中哪一边`, !(await picked(page)) && (await words(page, '.primary')).includes('还有 1 处要选'), await words(page, '.primary')); await tap(page, 'form:resolve'); await wait(300); await tap(page, 'form:resolve'); await wait(300); check(`${name}：没重选不写`, hub.text === before && hub.puts === puts && feeOf(await saved(page)) === 7);
      const side = first || 'mine'; await tap(page, `form:pick:0:${side}`); await tap(page, 'form:resolve'); check(`${name}：重选以后存好`, await until(page, '已同步', '.hero'), await words(page)); const [value, cash] = side === 'mine' ? [7, NEW_CASH - 2] : [24, NEW_CASH - 19]; const book = await saved(page);
      check(`${name}：最多写一次，两边一致`, hub.puts - puts <= 1 && feeOf(book) === value && feeOf(hub.book()) === value && near(book.currentCashCny, cash) && near(hub.book().currentCashCny, cash), `${hub.puts - puts} ${feeOf(hub.book())} ${book.currentCashCny}`); await finish(check, one);
    };
    for (const way of ['保存时', '断网重试']) for (const first of ['', 'theirs']) await walk(first, way);
  },
  /* 断网、答复丢了、重启 */
  async 中断(check) {
    const hub = makeHub(); const before = hub.text; const one = await device(hub, { raw: put(oldBook, mark('tr_mine')) }); const { page } = one; await start(one); check('只有这台设备有的写明会留下', (await words(page)).includes('只有这台设备有的，会留下'));
    page.cut = true; await tap(page, 'form:adopt'); await wait(500); check('连不上就没有采用', hub.text === before && near((await saved(page))?.currentCashCny ?? OLD_CASH - 4005, OLD_CASH - 4005)); await open(one, 'home'); await wait(300); check('断网重开，总览仍写明没有核对', (await words(page)).includes('这台设备的数'), (await words(page)).slice(0, 160)); await go(page, 'sync'); check('同步页说还没选', (await words(page, '.hero')).length > 0 && !(await words(page, '.hero')).includes('已同步'));
    page.cut = false; await open(one, 'sync'); await until(page, '云端有', '.hero'); hub.lose = 1; await tap(page, 'form:adopt'); await wait(600); check('答复丢了，账已在这台设备上', near((await saved(page)).currentCashCny, NEW_CASH - 4005), (await saved(page)).currentCashCny); await open(one, 'sync'); check('重开自己接上', await until(page, '已同步', '.hero'), await words(page)); for (const book of [await saved(page), hub.book()]) { check('那一笔只有一笔', lines(book, 'tr_mine') === 1); check('现金没有漂', near(book.currentCashCny, NEW_CASH - 4005), book.currentCashCny); }
    const two = await device(hub); await start(two); hub.refuse = 1; await tap(two.page, 'form:adopt'); await wait(500); await open(two, 'sync'); check('第二台旧设备也一次接上', await until(two.page, '已同步', '.hero'), await words(two.page)); check('两台一致', near((await saved(two.page)).currentCashCny, hub.book().currentCashCny) && lines(await saved(two.page), 'tr_mine') === 1); await finish(check, two); await finish(check, one);
  },
  /* 采用以后还能换回原来那份 */
  async 恢复(check) {
    const hub = makeHub(); const one = await device(hub); const { page } = one; await start(one); await tap(page, 'form:adopt'); await until(page, '已同步', '.hero'); await go(page, 'backup'); await wait(250); const shown = await words(page); check('副本里有云端那份', shown.includes('同步时云端的那份'), shown);
    const target = await page.evaluate(() => [...document.querySelectorAll('[data-a^="form:copy:"]')].find((node) => node.textContent.includes('最初收进来'))?.dataset.a || ''); check('也有原来那份', Boolean(target), shown); await tap(page, target); await wait(250); await tap(page, 'form:restore'); await until(page, '已恢复到', '.toast'); check('换回来就是原来的数', near((await saved(page)).currentCashCny, OLD_CASH), (await saved(page)).currentCashCny); await wait(1900); check('换回来不会盖掉云端', near(hub.book().currentCashCny, NEW_CASH));
    await open(one, 'home'); await wait(300); check('又写明没有核对', (await words(page)).includes('这台设备的数'), (await words(page)).slice(0, 160)); await finish(check, one);
  },
  async 遮罩(check) {
    const one = await device(makeHub(put(newBook, mark('tr_cloud', { date: '2026-12-29' }))), { raw: put(oldBook, mark('tr_mine', { feeCny: 6, cashTrackedCny: -4006 })) }); const { page } = one; await start(one); await tap(page, 'mask'); await page.evaluate(() => document.querySelectorAll('details').forEach((node) => { node.open = true; })); const shown = await words(page); check('隐藏金额以后不露数', !/¥\s?\d|\d 股|40\.00/.test(shown) && shown.includes('••••'), shown.match(/.{20}(¥\s?\d|\d 股|40\.00).{10}/)?.[0]); await finish(check, one);
  },
  async 尺寸(check) {
    const raw = put(oldBook, mark('tr_mine')); const cloud = put(newBook, mark('tr_cloud', { date: '2026-12-29', feeCny: 6, cashTrackedCny: -4006 }));
    const look = async (page, name) => { const box = await page.evaluate(() => { const width = document.documentElement.clientWidth; const all = [...document.querySelectorAll('main *')].filter((node) => { const rect = node.getBoundingClientRect(); return rect.width && rect.height && !node.closest('.tabs'); }); return { wide: document.documentElement.scrollWidth - width, out: all.filter((node) => { const rect = node.getBoundingClientRect(); return rect.right > width + 1 || rect.left < -1; }).map((node) => node.outerHTML.slice(0, 80)).slice(0, 2), small: [...document.querySelectorAll('main button:not(.textBtn), main summary')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 43.5; }).map((node) => node.outerHTML.slice(0, 80)).slice(0, 2) }; }); const clear = await page.evaluate(() => { const note = document.querySelector('main .ownNote'); if (!note) return true; const words = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); }; const own = words(note.querySelector('span')); return [note.previousElementSibling, note.nextElementSibling].filter(Boolean).every((node) => { const box = words(node); return !box.height || box.bottom <= own.top + 1 || box.top >= own.bottom - 1; }); }); check(`${name} 提示不压到上下的字`, clear); check(`${name} 不伸出、点得准`, box.wide <= 0 && !box.out.length && !box.small.length, JSON.stringify(box)); };
    const each = async ([label, width, height, dark]) => { const one = await device(makeHub(cloud), { raw, width, height, dark }); const { page } = one; await start(one); for (const big of [false, true]) { const name = `${label}${big ? ' 大字' : ''}`; if (big) await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await go(page, 'sync'); await until(page, '要你定的'); await page.evaluate(() => document.querySelectorAll('details').forEach((node) => { node.open = true; })); await look(page, `${name} 采用`); if (!big) await shoot(page, `5-采用-${label}`); for (const route of ['home', 'annual', 'income']) { await go(page, route); await look(page, `${name} ${route}`); } } await finish(check, one); };
    const queue = [['小手机', 320, 568, false], ['手机深色', 390, 844, true], ['外屏', 382, 580, false], ['内屏竖放', 668, 950, true], ['内屏横放', 890, 626, false]]; await Promise.all([0, 1].map(async () => { while (queue.length) { const item = queue.shift(); await each(item).catch((error) => check(`${item[0]} 走完`, false, error.message.split('\n')[0])); } }));
  }
};
const only = String(args.only || '').split(/[,，]/).filter(Boolean); const evidence = {};
try {
  if (args.shots) await mkdir(join(OUT, 'K1截图'), { recursive: true });
  await build({ configFile: join(ROOT, 'vite.release.config.js'), root: join(ROOT, 'release'), logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } }); origin = `http://127.0.0.1:${await listen(server)}`; browser = await openBrowser();
  const queue = Object.entries(GROUPS).filter(([name]) => !only.length || only.includes(name)); if (!queue.length) throw new Error('没有这一组');
  await Promise.all([0, 1].map(async () => { while (queue.length) { const [name, work] = queue.shift(); const started = Date.now(); const check = checker(name); await work(check).catch((error) => check('走完', false, `${error.message.split('\n')[0]} ${error.stack.match(/verify-adopt\.mjs:\d+/)?.[0] || ''}`)); evidence[name] = { 检查: tally[name] || 0, 问题: problems.filter((item) => item.startsWith(`${name}：`)).length }; console.log(`${name}：${evidence[name].检查} 项，问题 ${evidence[name].问题}，${((Date.now() - started) / 1000).toFixed(1)} 秒`); } }));
  if (args.write && !only.length) await writeFile(join(OUT, 'K1-浏览器证据.json'), `${JSON.stringify({ 说明: '正式入口的候选产物，合成账本、无头浏览器、假的 GitHub。结果取自浏览器数据库和假云端实际收到的内容。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`);
} finally { await browser?.close(); server.close(); server.closeAllConnections(); await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
