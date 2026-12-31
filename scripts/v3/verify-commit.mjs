#!/usr/bin/env node
/* E2：在真实浏览器里走一遍记账。npm run v3:commit [-- --write] [--shots] [--only=连点,草稿]
   看的是浏览器数据库里实际写成的内容，不采信页面自己的提示：另开一个没有脚本的同源页去读。
   “一起核对”和“标普对比”固定在年末、元旦两天各走一遍，结果不随运行当天变化。
   只用合成账本和临时配置目录，不碰日常使用的 Chrome。 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { DEFAULT_HOLDINGS, STORAGE_KEY } from '../../src/constants.js';
import { SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { openBrowser, parseArgs } from './browser.mjs';

const OUT = 'docs/V3交付/E批';
const args = parseArgs();
const NAME = 'bebop-v3-preview:';
const RAW = sampleRaw(SAMPLES.find((item) => item.id === 'normal'));
const SCREENS = [['外屏', 382, 580, 270], ['内屏竖放', 626, 890, 530], ['内屏横放', 890, 626, 290], ['常规手机', 390, 844, 500], ['小手机', 320, 568, 300], ['横屏手机', 844, 390, 200]];
const problems = []; let count = 0;
const check = (scope, name, passed, detail = '') => { count += 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${detail}）` : ''}`); };
/* 后台的标签页不跑动画帧，等待一律按时间查，不按帧查 */
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
let origin = '';

/* 每组一个独立的浏览器环境。fail 打开后，页面往数据库里写就会失败 */
const environment = (browser) => browser.createBrowserContext();
/* 年末和元旦，北京时间中午。页面里的时间从这一刻开始走，合成账本里的日期也从同一天倒推 */
const DAYS = { 年末: '2026-12-31', 元旦: '2027-01-01' };
const setClock = (day) => {
  const Real = Date; const shift = Real.parse(`${day}T12:00:00+08:00`) - Real.now();
  window.Date = class extends Real { constructor(...given) { super(...(given.length ? given : [Real.now() + shift])); } static now() { return Real.now() + shift; } };
};
const daysBefore = (day, back) => new Date(Date.parse(`${day}T00:00:00Z`) - back * 86400000).toISOString().slice(0, 10);
const eachDay = (walk) => async (browser) => { for (const [name, day] of Object.entries(DAYS)) await walk(browser, name, day).catch((error) => { check(walk.scope(name), '走完', false, error.message.split('\n')[0]); }); };
async function openPage(context, { hash = '', query = 'sample=normal', width = 390, height = 844, scheme = 'light', before, day } = {}) {
  const page = await context.newPage(); page.setDefaultTimeout(8000); page.problems = [];
  page.on('pageerror', (error) => page.problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') page.problems.push(message.text()); });
  await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.evaluateOnNewDocument(() => { const { put } = IDBObjectStore.prototype; IDBObjectStore.prototype.put = function (...rest) { if (window.fail && this.transaction.db.name.endsWith(window.fail.where)) throw new DOMException('测试', window.fail.name); return put.apply(this, rest); }; });
  if (day) await page.evaluateOnNewDocument(setClock, day);
  if (before) await page.evaluateOnNewDocument(before);
  await page.goto(`${origin}/v3.html?${query}${hash ? `#${hash}` : ''}`); await ready(page);
  return page;
}
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready');
const settle = (page) => page.evaluate(() => new Promise((resolve) => { setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 90); setTimeout(resolve, 260); }));
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const tapFirst = async (page, prefix) => { await page.evaluate((name) => { const node = document.querySelector(`main [data-a^="${name}"], .layer [data-a^="${name}"]`); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, prefix); await settle(page); };
const fill = async (page, values) => { await page.evaluate((all) => Object.entries(all).forEach(([name, value]) => { const input = document.querySelector(`form [name=${name}]`); input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }), values); await settle(page); };
const save = (page) => page.evaluate(() => document.querySelector('form .primary').click());
const hero = async (page) => (await text(page, '.hero')).replace(/\s/g, '');
const values = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('form [name]')].map((input) => [input.name, input.value])));
const text = (page, selector) => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const routeOf = (page) => page.evaluate(() => document.querySelector('main')?.dataset.route);
const toast = (page, word) => page.waitForFunction((part) => document.querySelector('.toast')?.innerText.includes(part), { timeout: 8000, polling: 50 }, word);
async function buying(page, { shares = '100', price = '20', feeCny = '5' } = {}) {
  if (await routeOf(page) !== 'add') await tap(page, 'go:add');
  await tap(page, 'form:open:trade:buy'); await tap(page, 'sheet:security:buy'); await tap(page, 'form:pick:600900.SH'); await fill(page, { shares, price, feeCny });
}

/* 另开一个没有脚本的同源页，直接读数据库 */
async function stored(context, name = 'sample-normal') {
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/config.json`);
    return await page.evaluate(async (base) => {
      const read = (database) => new Promise((resolve) => {
        const request = indexedDB.open(database);
        request.onupgradeneeded = () => { request.transaction.abort(); };
        request.onerror = () => resolve(null);
        request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records', 'commits']); const [records, commits, keys] = [tx.objectStore('records').getAll(), tx.objectStore('commits').getAll(), tx.objectStore('records').getAllKeys()]; tx.oncomplete = () => { db.close(); resolve({ records: Object.fromEntries(keys.result.map((key, index) => [key, records.result[index]])), commits: commits.result }); }; };
      });
      const [main, side] = [await read(base), await read(`${base}:drafts`)];
      const last = main?.commits.sort((left, right) => right.revision - left.revision)[0];
      const snapshot = last ? JSON.parse(main.records[last.key].text) : null;
      return { head: last?.revision || 0, cash: snapshot?.currentCashCny, liability: snapshot?.liabilityCny, trades: snapshot?.trades.length, flows: snapshot?.cashFlows.length, holdings: snapshot?.holdings || [], revisions: snapshot?.revisions || [], ledger: snapshot?.dividendLedger || [], whole: snapshot, drafts: side?.records || {}, databases: (await indexedDB.databases()).map((item) => item.name) };
    }, `${NAME}${name}`);
  } finally { await page.close(); }
}
const clean = (scope, page) => check(scope, '没有报错', !page.problems.length, page.problems[0]);

/* 一步完成：试算的数就是存下的数，也是各页看到的数 */
async function normal(browser) {
  const scope = '保存'; const context = await environment(browser); const page = await openPage(context); await buying(page);
  check(scope, '第一次填不提示接着上次的', !(await text(page, '.resumed')));
  const shown = await text(page, '.calculated'); check(scope, '试算', shown.includes('−¥2,005.00') && shown.includes('¥28,415.60') && shown.includes('2,000 → 2,100'), shown);
  check(scope, '试算时什么都没写进账本', (await stored(context)).head === 0);
  await save(page); await toast(page, '已记下'); check(scope, '按一次就存好，没有确认弹窗', await routeOf(page) === 'add' && !(await page.$('.layer[open]')));
  check(scope, '提示里没有数字', !/\d/.test(await text(page, '.toast')), await text(page, '.toast'));
  let now = await stored(context); check(scope, '写进数据库的与试算一致', now.cash === 28415.6 && now.trades === 12 && now.revisions.length === 1 && !Object.keys(now.drafts).length, JSON.stringify([now.cash, now.trades, now.drafts]));
  await tap(page, 'go:income'); await tap(page, 'go:records'); check(scope, '流水里的现金一致', (await hero(page)).includes('28,415.60'), await text(page, '.hero'));
  await page.reload(); await ready(page); check(scope, '刷新后还在', (await hero(page)).includes('28,415.60'));
  await tap(page, 'go:home'); await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '1,000' }); check(scope, '入金试算', (await text(page, '.calculated')).includes('¥29,415.60')); await save(page); await toast(page, '入金');
  await tap(page, `undo:${(await stored(context)).revisions.at(-1).id}`); await toast(page, '已撤销'); now = await stored(context); check(scope, '提示上直接撤销', now.cash === 28415.6 && now.flows === 5, now.cash);
  check(scope, '只用了隔离库', now.databases.every((name) => name.startsWith(NAME)), now.databases); clean(scope, page); await context.close();
}

async function hammer(browser) {
  const scope = '连点'; const context = await environment(browser); const page = await openPage(context); await buying(page);
  await page.evaluate(() => { const button = document.querySelector('form .primary'); const form = document.querySelector('form'); for (let turn = 0; turn < 12; turn += 1) { button.click(); form.requestSubmit(); } });
  await toast(page, '已记下'); await wait(300); let now = await stored(context); check(scope, '连点加回车共 24 次，只有一笔', now.trades === 12 && now.cash === 28415.6 && now.revisions.length === 1, JSON.stringify([now.trades, now.cash]));
  check(scope, '只退回一层', await routeOf(page) === 'add', await routeOf(page));
  // 填完最后一项立刻点保存，按着的时候试算正要出来
  await tap(page, 'form:open:cash:deposit'); const at = await page.evaluate(() => { const box = document.querySelector('form .primary').getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; });
  await page.type('[name=amountCny]', '7'); check(scope, '开始填下一笔，上一条提示收起', !(await text(page, '.toast'))); await page.mouse.move(...at); await page.mouse.down(); await wait(260); await page.mouse.up(); await toast(page, '已记下'); check(scope, '填完立刻点，这一下没有点空', (await stored(context)).cash === 28422.6); await tap(page, `undo:${(await stored(context)).revisions.at(-1).id}`); await toast(page, '已撤销');
  await tap(page, 'go:home'); await tap(page, 'go:add'); await buying(page); await save(page); await toast(page, '已记下');
  // 撤销按钮连点
  await page.evaluate(() => { const button = document.querySelector('.toast button'); for (let turn = 0; turn < 5; turn += 1) button.click(); }); await toast(page, '已撤销'); await wait(200);
  now = await stored(context); check(scope, '撤销连点，只撤一次', now.trades === 12 && now.cash === 28415.6 && now.revisions.length === 5, JSON.stringify([now.trades, now.revisions.length])); clean(scope, page);
  // 两个标签页开着同一份草稿，同时存
  await buying(page); await settle(page); const other = await openPage(context, { hash: 'add' }); await tap(other, 'form:open:trade:buy');
  check(scope, '另一个标签页接着同一份填', (await values(other)).shares === '100');
  await Promise.all([save(page), save(other)]); await wait(900); now = await stored(context); check(scope, '两个标签页同时存同一笔，只有一笔', now.trades === 13 && now.cash === 26410.6, JSON.stringify([now.trades, now.cash]));
  const routes = [await routeOf(page), await routeOf(other)]; check(scope, '晚到的那个认出已经记过，不让人再存一遍', routes.every((name) => name === 'add') && [await text(page, '.toast'), await text(other, '.toast')].filter((word) => word.includes('已经记过')).length === 1, routes);
  await context.close();
}

/* 填到一半：刷新、关掉重开都还在 */
async function drafts(browser) {
  const scope = '草稿'; const context = await environment(browser); let page = await openPage(context); await buying(page, { shares: '321' }); await fill(page, { note: '先记一半' });
  await page.reload(); await ready(page); let now = await values(page); check(scope, '刷新后停在原页，内容还在', now.shares === '321' && now.note === '先记一半' && now.price === '20', JSON.stringify(now)); check(scope, '说明是接着填', (await text(page, '.resumed')).includes('接着上次'));
  await page.close(); page = await openPage(context, { hash: 'add' }); check(scope, '关掉重开，入口上能看到', (await text(page, 'main')).includes('有一笔没记完'));
  await tap(page, 'form:open:trade:buy'); now = await values(page); check(scope, '点进去接着填', now.shares === '321' && (await text(page, '.secRow')).includes('长江电力'));
  await tap(page, 'form:side:sell'); check(scope, '换成卖出，内容跟过去', (await values(page)).shares === '321' && !(await text(page, '.resumed')));
  check(scope, '卖出写明收益', (await text(page, '.calculated')).includes('已实现收益')); await tap(page, 'form:side:buy'); check(scope, '换回来还在', (await values(page)).shares === '321');
  await page.reload(); await ready(page); await tap(page, 'form:restart'); check(scope, '重新填，清空', (await values(page)).shares === '' && !Object.keys((await stored(context)).drafts).length);
  check(scope, '只留草稿，没有记账', (await stored(context)).head === 0); clean(scope, page); await context.close();
}

/* 存账途中在各个时刻关掉页面，再打开继续。不管断在哪里，最后都正好一笔 */
async function kills(browser) {
  const scope = '意外关闭'; const seen = { 已写成: 0, 未写成: 0 };
  await Promise.all([0, 2, 5, 9, 14, 20, 28, 40, 60, 90].map(async (delay) => {
    const context = await environment(browser); let page = await openPage(context); await buying(page); await settle(page);
    await save(page); await wait(delay); await page.close({ runBeforeUnload: false });
    const middle = await stored(context); check(scope, `${delay} 毫秒后关掉，账没有写坏`, [0, 1, 2].includes(middle.head) && (middle.head < 2 || middle.cash === 28415.6), middle.head); const written = middle.head === 2; seen[written ? '已写成' : '未写成'] += 1;
    check(scope, `${delay} 毫秒后关掉，要么已存要么还在草稿里`, written || Object.values(middle.drafts).some((item) => item.values.shares === '100'));
    page = await openPage(context, { hash: 'add' }); await tap(page, 'form:open:trade:buy'); await settle(page);
    if (written) check(scope, `${delay} 毫秒：已写成的不留草稿`, (await values(page)).shares === '', JSON.stringify(await values(page)));
    else { check(scope, `${delay} 毫秒：内容还在`, (await values(page)).shares === '100'); await save(page); await toast(page, '已记下'); }
    const last = await stored(context); check(scope, `${delay} 毫秒：最后正好一笔`, last.trades === 12 && last.cash === 28415.6 && last.revisions.length === 1, JSON.stringify([last.trades, last.cash])); await context.close();
  }));
  // 已写成、草稿没清掉的那一瞬间难以碰到，直接造出来
  const context = await environment(browser); let page = await openPage(context); await buying(page); const [[key, draft]] = Object.entries((await stored(context)).drafts); await save(page); await toast(page, '已记下'); await page.close();
  const raw = await context.newPage(); await raw.goto(`${origin}/config.json`); await raw.evaluate(({ name, id, item }) => new Promise((resolve) => { const request = indexedDB.open(name); request.onsuccess = () => { const tx = request.result.transaction('records', 'readwrite'); tx.objectStore('records').put(item, id); tx.oncomplete = () => { request.result.close(); resolve(); }; }; }), { name: `${NAME}sample-normal:drafts`, id: key, item: draft }); await raw.close();
  page = await openPage(context, { hash: 'add' }); await page.evaluate(() => document.querySelector('[data-a="form:open:trade:buy"]').click()); await toast(page, '已经记好'); await settle(page); const now = await stored(context);
  check(scope, '草稿没清掉也认得出已经记过', now.trades === 12 && !Object.keys(now.drafts).length && (await values(page)).shares === ''); clean(scope, page); await context.close();
  return seen;
}

async function failing(browser) {
  const scope = '保存失败'; const context = await environment(browser); const page = await openPage(context); await buying(page);
  for (const [name, word] of [['QuotaExceededError', '空间不够'], ['UnknownError', '还没有保存成功']]) {
    await page.evaluate((error) => { window.fail = { name: error, where: 'sample-normal' }; }, name); await save(page);
    await page.waitForFunction((part) => document.querySelector('.formNote')?.innerText.includes(part), { polling: 50 }, word); const now = await stored(context);
    check(scope, `${name}：原账没动，内容都在，可以再点`, now.head === 0 && (await values(page)).shares === '100' && await page.evaluate(() => !document.querySelector('form .primary').disabled && !document.querySelector('[name=shares]').disabled), now.head);
  }
  await page.reload(); await ready(page); check(scope, '失败后刷新，内容还在', (await values(page)).shares === '100'); await save(page); await toast(page, '已记下'); check(scope, '恢复后再点一次就好', (await stored(context)).trades === 12); await context.close();
}

async function invalid(browser) {
  const scope = '填错'; const context = await environment(browser); const page = await openPage(context, { hash: 'trade' }); const note = () => text(page, '.formNote');
  await save(page); await settle(page); check(scope, '没选证券', (await note()).includes('先选择证券')); await tap(page, 'sheet:security:buy'); await tap(page, 'form:pick:600900.SH'); check(scope, '刚打开不催着填', !(await note()));
  await save(page); await settle(page); check(scope, '没填股数，光标到那一项', (await note()).includes('股数') && await page.evaluate(() => document.activeElement.name) === 'shares');
  await tap(page, 'form:side:sell'); await fill(page, { shares: '99999' }); check(scope, '卖多了，写明哪天差多少', /8 月 18 日.*97,999 股/.test(await note()), await note()); await save(page); await settle(page); check(scope, '没有存', (await stored(context)).head === 0);
  await fill(page, { shares: '10', date: '2026-08-10' }); check(scope, '改成以前的日期，不拿今天的价格充当', (await values(page)).price === '', (await values(page)).price); await fill(page, { price: '25', feeCny: '-3' }); check(scope, '费用为负', (await note()).includes('不能是负数'));
  await fill(page, { feeCny: '' }); await fill(page, { price: '12,50' }); check(scope, '逗号放得不对，就地说明，不猜', (await note()).includes('小数用点') && !(await text(page, '.calculated')) && (await values(page)).price === '12,50', await note()); await save(page); await settle(page); check(scope, '逗号不对不会存', (await stored(context)).head === 0); await fill(page, { price: '1,250' }); check(scope, '改对就能试算', (await text(page, '.calculated')).includes('剩余') || (await text(page, '.calculated')).includes('1,990')); clean(scope, page); await context.close();
}

/* 更正、删除、撤销、恢复，都能在修订历史里查到前后值 */
async function revise(browser) {
  const scope = '更正'; const context = await environment(browser); const page = await openPage(context, { hash: 'records' }); await tap(page, 'sheet:trade:tr_cmb_add'); await tap(page, 'edit:trade:tr_cmb_add'); const old = await values(page); check(scope, '带出原来的内容', old.shares === '100' && old.price === '36.84' && old.date === '2026-06-16', JSON.stringify(old));
  await fill(page, { price: '30' }); check(scope, '只算差额', (await text(page, '.calculated')).includes('+¥684.00'), await text(page, '.calculated')); await save(page); await toast(page, '已更正'); let now = await stored(context); check(scope, '现金按差额变', now.cash === 31104.6 && now.trades === 11, now.cash); check(scope, '回到流水', await routeOf(page) === 'records');
  await tap(page, 'go:revisions'); await tapFirst(page, 'sheet:revision:'); const detail = await text(page, '.layer[open]'); check(scope, '前后值', detail.includes('36.84 元 → 30.00 元') && detail.includes('6 月 16 日'), detail);
  await tapFirst(page, 'undo:'); await toast(page, '已撤销'); now = await stored(context); check(scope, '从历史里撤销', now.cash === 30420.6 && now.revisions.length === 2 && await page.evaluate(() => !document.querySelector('.layer[open]'))); check(scope, '列表标出已撤销', (await text(page, 'main')).includes('已撤销') && (await text(page, 'main')).includes('撤销更正'), await text(page, 'main'));
  await tapFirst(page, 'sheet:revision:'); await tapFirst(page, 'undo:'); await wait(300); check(scope, '还可以恢复', (await stored(context)).cash === 31104.6);
  await tap(page, 'back'); await tap(page, 'sheet:flow:cf_aug_in'); await tap(page, 'edit:cash:cf_aug_in'); await tap(page, 'form:remove'); await toast(page, '已删除'); now = await stored(context); check(scope, '删除出入金', now.flows === 4 && now.cash === 19104.6, now.cash); await tap(page, 'go:revisions'); await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); now = await stored(context); check(scope, '提示上撤回删除', now.flows === 5 && now.cash === 31104.6, now.cash);
  await page.reload(); await ready(page); check(scope, '刷新后历史还在', (await text(page, 'main')).split('更正').length >= 3); clean(scope, page); await context.close();
}

/* 同一笔改了三次，在历史里一步步撤到最初，再一步步恢复。每一步只点一下 */
async function rewind(browser) {
  const scope = '连续撤销'; const context = await environment(browser); const page = await openPage(context, { hash: 'records' }); const cash = async () => (await stored(context)).cash;
  for (const amountCny of ['1000', '2000', '3000']) { await tap(page, 'sheet:flow:cf_aug_in'); await tap(page, 'edit:cash:cf_aug_in'); await fill(page, { amountCny }); await save(page); await toast(page, '已更正'); } check(scope, '连改三次', await cash() === 21420.6, await cash());
  await tap(page, 'go:revisions'); const edits = (await stored(context)).revisions.map((item) => item.id); const open = async (id) => { await tap(page, `sheet:revision:${id}`); return [await text(page, '.layer[open]'), await page.evaluate((name) => document.querySelector(`.layer[open] [data-a="undo:${name}"]`)?.innerText.trim() || '', id)]; };
  let [detail, button] = await open(edits[0]); check(scope, '后来又改过的，说明从哪里撤起', !button && detail.includes('从最近的一次撤起'), detail); await tap(page, 'close');
  for (const [id, due] of [[edits[2], 20420.6], [edits[1], 19420.6], [edits[0], 30420.6]]) { [detail, button] = await open(id); check(scope, '轮到的那次能撤', button === '撤销', detail); await tap(page, `undo:${id}`); await toast(page, '已撤销'); check(scope, `撤一步，现金 ${due}`, await cash() === due, await cash()); }
  await page.reload(); await ready(page); const list = await text(page, 'main'); check(scope, '历史写明撤了什么', list.split('撤销更正').length === 4 && list.split('已撤销').length === 4, list);
  for (const due of [19420.6, 20420.6, 21420.6]) { const { revisions } = await stored(context); const gone = revisions.filter((item) => item.undoes && edits.includes(item.undoes) && !revisions.some((other) => other.undoes === item.id)).at(-1).id; [detail, button] = await open(gone); check(scope, '撤掉的能恢复', button === '恢复', detail); await tap(page, `undo:${gone}`); await toast(page, '已恢复'); check(scope, `恢复一步，现金 ${due}`, await cash() === due, await cash()); }
  const end = await text(page, 'main'); check(scope, '恢复后写明恢复', end.split('恢复更正').length === 4, end); const last = (await stored(context)).revisions.at(-1).id; [detail, button] = await open(last); check(scope, '恢复的还能再撤', button === '撤销' && detail.startsWith('恢复更正'), detail); clean(scope, page); await context.close();
}

/* 唯一一笔买入换成没持有过的证券，再撤销：原持仓上手填的税率、每股分红都回来。原账放在浏览器里，一字不变 */
async function swapping(browser) {
  const scope = '换证券'; const seed = JSON.parse(RAW); const symbol = '000895.SZ'; const hand = { taxRateOverride: '15', dividendPerShareTtmOverride: '2.88', dividendPerShareTtmOverrideTouched: true }; const old = Object.assign(seed.holdings.find((item) => item.symbol === symbol), hand); const raw = JSON.stringify(seed);
  const context = await environment(browser); const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, value) => localStorage.setItem(key, value), STORAGE_KEY, raw); const page = await openPage(context, { query: '', hash: 'records' });
  await tap(page, 'sheet:trade:tr_shuanghui_buy'); await tap(page, 'edit:trade:tr_shuanghui_buy'); await tap(page, 'sheet:security:buy'); await page.evaluate(() => { const input = document.querySelector('.layer[open] input.search'); input.value = '601398'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await tap(page, 'form:pick:601398.SH'); await fill(page, { price: '6' }); await save(page); await toast(page, '已更正');
  let now = await stored(context, 'local'); check(scope, '换过去了', now.holdings.some((item) => item.symbol === '601398.SH') && !now.holdings.some((item) => item.symbol === symbol)); let id = now.revisions.at(-1).id;
  for (const step of ['撤销', '恢复', '再撤销']) { if (step === '撤销') await tap(page, `undo:${id}`); else { if (await routeOf(page) !== 'revisions') await tap(page, 'go:revisions'); await tap(page, `sheet:revision:${id}`); await tap(page, `undo:${id}`); } await toast(page, step === '恢复' ? '已恢复' : '已撤销'); await page.reload(); await ready(page); now = await stored(context, 'local'); id = now.revisions.at(-1).id; const kept = now.holdings.find((item) => item.symbol === symbol);
    check(scope, `${step}：手填的税率、每股分红`, step === '恢复' ? !kept : Object.entries(hand).every(([key, value]) => kept?.[key] === value) && kept.localId === old.localId && kept.bucket === old.bucket && kept.accountType === old.accountType, JSON.stringify(kept)); if (step !== '恢复') check(scope, `${step}：现金`, now.cash === seed.currentCashCny, now.cash); }
  check(scope, '没有多出提醒', !(await text(page, '.formNote'))); check(scope, '原账一字不变', await plant.evaluate((key) => localStorage.getItem(key), STORAGE_KEY) === raw); clean(scope, page); await context.close();
}

/* 填到一半别处记了账：数字变了要让人看一眼，填的内容不丢 */
async function elsewhere(browser) {
  const scope = '别处改动'; const context = await environment(browser); const page = await openPage(context); await buying(page); const other = await openPage(context, { hash: 'cash' }); await fill(other, { amountCny: '1000' }); await save(other); await toast(other, '入金');
  await save(page); await page.waitForFunction(() => document.querySelector('.formNote')?.innerText.includes('重新算好'), { polling: 50 }); check(scope, '换成新数字，内容不丢', (await text(page, '.calculated')).includes('¥29,415.60') && (await values(page)).shares === '100'); await save(page); await toast(page, '已记下'); const now = await stored(context); check(scope, '再点一次就好，两笔都在', now.cash === 29415.6 && now.trades === 12 && now.flows === 6, now.cash); clean(scope, page); await context.close();
}

/* 两个窗口开着同一笔或各记一笔：不删没见过的内容，后填的不丢，草稿互不相干 */
async function windows(browser) {
  const scope = '两个页面'; const note = (page) => text(page, '.formNote'); const fixing = async (context) => { const page = await openPage(context, { hash: 'records' }); await tap(page, 'sheet:flow:cf_aug_in'); await tap(page, 'edit:cash:cf_aug_in'); return page; };
  const inside = async (run) => { const context = await environment(browser); try { await run(context); } finally { await context.close(); } };
  await Promise.all([inside(async (context) => {
    const [b, a] = [await fixing(context), await fixing(context)]; await fill(b, { amountCny: '4321' }); await save(b); await toast(b, '已更正'); await tap(a, 'form:remove'); await wait(300); let now = await stored(context);
    check(scope, '别处改过：先不删，换成最新的给看', now.flows === 5 && now.cash === 22741.6 && (await values(a)).amountCny === '4321' && (await note(a)).includes('再点一次'), JSON.stringify([now.flows, now.cash, await note(a)])); await tap(a, 'form:remove'); await toast(a, '已删除'); now = await stored(context); check(scope, '看过以后再点就删', now.flows === 4 && now.cash === 18420.6 && now.revisions.length === 2, now.cash); clean(scope, a); clean(scope, b);
  }), inside(async (context) => {
    const [b, a] = [await fixing(context), await openPage(context, { hash: 'cash' })]; await fill(a, { amountCny: '50' }); await save(a); await toast(a, '已记下'); await tap(b, 'form:remove'); await toast(b, '已删除'); check(scope, '别的流水有变，删除照样一次完成', (await stored(context)).flows === 5);
  }), inside(async (context) => {
    const a = await fixing(context); await fill(a, { amountCny: '4321' }); const b = await fixing(context); await fill(b, { amountCny: '4567' }); await save(a); await toast(a, '已更正'); await save(b); await wait(300); let now = await stored(context);
    check(scope, '同一份更正各填各的：后填的留在表单和草稿里，不说已经存好', now.cash === 22741.6 && (await values(b)).amountCny === '4567' && Object.values(now.drafts).some((item) => item.values.amountCny === '4567') && !(await text(b, '.toast')) && (await note(b)).includes('别处改过'), JSON.stringify([now.cash, await note(b)]));
    await save(b); await toast(b, '已更正'); now = await stored(context); check(scope, '再点一次就更正，只有一笔流水、两次修订', now.flows === 5 && now.cash === 22987.6 && now.revisions.map((item) => item.after.amountCny).join() === '4321,4567' && !Object.keys(now.drafts).length, JSON.stringify([now.cash, now.drafts])); clean(scope, b);
  }), inside(async (context) => {
    const a = await fixing(context); await fill(a, { amountCny: '4321' }); let b = await fixing(context); await fill(b, { amountCny: '4567' }); await save(a); await toast(a, '已更正'); await b.close(); b = await fixing(context); check(scope, '没来得及存就关掉，重开还是后填的数', (await values(b)).amountCny === '4567' && (await note(b)).includes('别处改过'), JSON.stringify([await values(b), await note(b)])); await save(b); await toast(b, '已更正'); check(scope, '重开后一次存好', (await stored(context)).cash === 22987.6);
  }), inside(async (context) => {
    const a = await openPage(context, { hash: 'cash' }); await fill(a, { amountCny: '500' }); const b = await openPage(context, { hash: 'cash' }); check(scope, '新记的一份也能接着填', (await values(b)).amountCny === '500'); await fill(b, { amountCny: '600' }); await save(a); await toast(a, '已记下'); await save(b); await toast(b, '现在改的是它'); let now = await stored(context); check(scope, '同一份新记各填各的：不多记一笔', now.flows === 6 && now.cash === 30920.6 && (await values(b)).amountCny === '600', now.cash);
    await save(b); await toast(b, '已更正'); now = await stored(context); check(scope, '改到已经记下的那一笔上', now.flows === 6 && now.cash === 31020.6 && !Object.keys(now.drafts).length, JSON.stringify([now.cash, now.drafts])); clean(scope, b);
  }), inside(async (context) => {
    const [b, a] = [await openPage(context, { hash: 'cash' }), await openPage(context, { hash: 'cash' })]; await fill(a, { amountCny: '101' }); await fill(b, { amountCny: '202' }); await b.close(); await save(a); await toast(a, '已记下'); const now = await stored(context); check(scope, '两笔各有草稿：只存这一笔', now.cash === 30521.6 && now.revisions.length === 1 && Object.values(now.drafts).map((item) => item.values.amountCny).join() === '202', JSON.stringify(now.drafts));
    const c = await openPage(context, { hash: 'cash' }); check(scope, '另一笔重开还在，没有自动入账', (await values(c)).amountCny === '202' && !(await text(c, '.toast'))); await save(c); await toast(c, '已记下'); const last = await stored(context); check(scope, '接着存好，草稿清空', last.cash === 30723.6 && last.flows === 7 && !Object.keys(last.drafts).length); const d = await openPage(context, { hash: 'cash' }); await settle(d); check(scope, '存过的不再提示', (await values(d)).amountCny === '' && !(await text(d, '.toast'))); clean(scope, c);
  })]);
}

/* 新记的一笔日期写错了，改到现金校准以前或以后，和一开始就写对一样 */
async function dates(browser) {
  const scope = '改日期'; const context = await environment(browser); const page = await openPage(context, { hash: 'cash' }); await fill(page, { amountCny: '10000' }); await save(page); await toast(page, '已记下'); const id = (await stored(context)).revisions[0].recordId;
  const move = async (date) => { await tap(page, 'go:income'); await tap(page, 'go:records'); await tap(page, `sheet:flow:${id}`); await tap(page, `edit:cash:${id}`); await fill(page, { date }); const shown = await text(page, '.calculated'); await save(page); await toast(page, '已更正'); return [shown, (await stored(context)).cash]; };
  let [shown, cash] = await move('2025-12-01'); check(scope, '改到校准以前，多算的退回', shown.includes('−¥10,000.00') && shown.includes('¥30,420.60') && shown.includes('已经包含在余额里') && cash === 30420.6, `${shown} ${cash}`); [shown, cash] = await move('2026-08-01'); check(scope, '改回校准以后，重新计入', shown.includes('+¥10,000.00') && !shown.includes('校准') && cash === 40420.6, `${shown} ${cash}`);
  await page.reload(); await ready(page); check(scope, '重开一样', (await hero(page)).includes('40,420.60')); clean(scope, page); await context.close();
}

/* 隐藏金额时，表单和修订里不露出任何数额，包括输入框的值和给读屏的文字 */
async function masking(browser) {
  const scope = '遮罩'; const context = await environment(browser); const page = await openPage(context); await buying(page, { shares: '777', price: '23.45' });
  const leaks = () => page.evaluate(() => { const all = [document.querySelector('#v3App').innerText]; document.querySelectorAll('#v3App *').forEach((node) => { ['value', 'placeholder', 'title'].forEach((name) => { if (typeof node[name] === 'string') all.push(node[name]); }); [...node.attributes].forEach((item) => { if (item.name !== 'd' && item.name !== 'viewBox') all.push(item.value); }); }); return all.join('\n'); });
  await tap(page, 'mask'); let seen = await leaks(); check(scope, '填到一半隐藏，看不到内容', !/777|23\.45|28,|30,420|2,000/.test(seen)); await tap(page, 'mask'); check(scope, '显示后接着填', (await values(page)).shares === '777'); await save(page); await toast(page, '已记下');
  await tap(page, 'mask').catch(() => {}); await tap(page, 'go:income'); await tap(page, 'mask'); await tap(page, 'go:records'); await tap(page, 'go:revisions'); seen = await leaks(); check(scope, '修订列表', !/18,2|777|¥\d/.test(seen)); await tapFirst(page, 'sheet:revision:'); seen = await leaks(); check(scope, '修订详情', !/777|23\.45|18,2|¥\s?\d|2,777/.test(seen), seen.match(/.{0,20}(777|23\.45|18,2|¥\s?\d|2,777).{0,20}/)?.[0]); clean(scope, page); await context.close();
}

async function sizes(browser) {
  const scope = '尺寸'; await Promise.all(SCREENS.map(async ([name, width, height, left]) => {
    const context = await environment(browser); const page = await openPage(context, { width, height }); await buying(page);
    const look = (where) => page.evaluate(() => ({ wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('main button, main input, main select')].filter((node) => { const box = node.getBoundingClientRect(); const after = getComputedStyle(node, '::after'); return box.height && box.height < 44 && !(after.content !== 'none' && box.height + 28 >= 44); }).map((node) => node.outerHTML.slice(0, 60)), font: [...document.querySelectorAll('main input, main select')].some((node) => parseFloat(getComputedStyle(node).fontSize) < 16) })).then((box) => { check(scope, `${name} ${where} 不横向滚动`, box.wide <= 0, box.wide); check(scope, `${name} ${where} 点按范围`, !box.small.length, box.small[0]); check(scope, `${name} ${where} 输入字号不触发放大`, !box.font); });
    await look('买入'); await page.setViewport({ width, height: left, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.focus('[name=note]'); await settle(page);
    check(scope, `${name} 弹出键盘后输入框看得见`, await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; }));
    await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(page); check(scope, `${name} 开合后内容还在`, (await values(page)).shares === '100'); await save(page); await toast(page, '已记下'); await tap(page, 'form:open:cash:withdrawal'); await fill(page, { amountCny: '100' }); await look('出金'); clean(scope, page); await context.close();
  }));
}

/* 本机账本：原来的存储键一字不变；原账在旧版里改过，没试记过就自动跟上，试记过就保留并能一键重来 */
async function original(browser) {
  const scope = '原账'; const context = await environment(browser); const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, raw) => localStorage.setItem(key, raw), STORAGE_KEY, RAW); const kept = () => plant.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);
  const page = await openPage(context, { query: '' }); await buying(page); const cash = await text(page, '.calculated'); await save(page); await toast(page, '已记下'); check(scope, '试记存进隔离副本', cash.includes('28,415.60') && (await stored(context, 'local')).trades === 12, cash); check(scope, '原来的账一字不变', await kept() === RAW && await page.evaluate(() => window.__v3Isolation.isUntouched()));
  check(scope, '页面上直接用数据库仍被拦下', await page.evaluate(() => { try { window.indexedDB.open('x'); return false; } catch { return true; } }));
  await tap(page, 'go:home'); await tap(page, 'status'); await page.evaluate(() => document.querySelector('#v3Preview').shadowRoot.querySelector('.reset').click()); await wait(600); await ready(page); const reset = await stored(context, 'local'); check(scope, '一键清掉试记，回到原账', reset.head === 0 && await kept() === RAW, reset.head);
  const changed = JSON.stringify({ ...JSON.parse(RAW), currentCashCny: 40000 }); await plant.evaluate((key, raw) => localStorage.setItem(key, raw), STORAGE_KEY, changed); await page.goto(`${origin}/v3.html?again#records`); await ready(page); check(scope, '原账改过，没试记过就跟着变', (await hero(page)).includes('40,000')); clean(scope, page); await context.close();
  // 浏览器不给用数据库：照样能试，只是关掉就没有
  const none = await environment(browser); const bare = await openPage(none, { before: () => { Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }); } }); await buying(bare); await save(bare); await toast(bare, '已记下'); await tap(bare, 'go:income'); await tap(bare, 'go:records'); check(scope, '没有数据库也能试记', (await hero(bare)).includes('28,415.60')); await none.close();
}

/* ── E3 股息实收 ── */
const DUE = '600900.SH|2026-07-30|0.128|CNY'; const HK = '00883.HK|2025-12-29|0.6|HKD';
const press = (page, name) => page.evaluate((key) => document.querySelector(`.layer [data-do="${key}"]`).click(), name);
const layerText = (page) => text(page, '.layer');
const paid = async (context, id, name) => { const { ledger, ...now } = await stored(context, name); return { ...now, row: ledger.find((item) => item.sourceId === id), rows: ledger.filter((item) => item.sourceId === id).length }; };

/* 首页点开，金额、日期都带好了，点一下就完成；改成 312 也只多填一个数 */
async function receipts(browser) {
  const scope = '到账'; const context = await environment(browser); const page = await openPage(context);
  await tap(page, `sheet:payout:${DUE}`); let form = await values(page); check(scope, '首页点开就能核对，金额和日期已带好', form.amount === '320' && form.date === '2026-08-18', JSON.stringify(form)); check(scope, 'A 股只有金额和日期两栏', Object.keys(form).length === 2, Object.keys(form)); check(scope, '打开时不催人，也没有提示', !(await text(page, '.formNote')));
  await fill(page, { amount: '312' }); const shown = await text(page, '.calculated'); check(scope, '试算', ['+¥312.00', '−¥8.00', '¥12,392.00'].every((part) => shown.includes(part)), shown); check(scope, '试算时没有写账本', (await stored(context)).head === 0);
  await save(page); await toast(page, '已到账'); await settle(page); check(scope, '存好就关上，没有确认弹窗', !(await page.$('.layer[open]')) && await routeOf(page) === 'home'); check(scope, '净资产跟着变', (await hero(page)).includes('368,732.60'), await hero(page)); check(scope, '首页不再提这一笔', !(await page.$(`[data-a="sheet:payout:${DUE}"]`)));
  let now = await paid(context, DUE); check(scope, '数据库里与试算一致', now.cash === 30732.6 && now.rows === 1 && now.row.netCny === 312 && now.row.confirmed && now.flows === 5 && !Object.keys(now.drafts).length, JSON.stringify([now.cash, now.row?.netCny, now.flows]));
  await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); await settle(page); now = await paid(context, DUE); check(scope, '提示上撤销，全部复原', now.cash === 30420.6 && now.row.confirmed === false && (await hero(page)).includes('368,420.60'), now.cash);
  // 连点加回车
  await tap(page, `sheet:payout:${DUE}`); await page.evaluate(() => { const button = document.querySelector('form .primary'); const own = button.form; for (let turn = 0; turn < 12; turn += 1) { button.click(); own.requestSubmit(); } }); await toast(page, '已到账'); await wait(300); now = await paid(context, DUE); check(scope, '连点 24 次只进一次账', now.cash === 30740.6 && now.revisions.length === 3, JSON.stringify([now.cash, now.revisions.length]));
  // 更正、改回待收、删除
  await tap(page, 'go:dividends'); await tap(page, 'go:payouts'); await tap(page, `sheet:payout:${DUE}`); await tap(page, `sheet:receipt:${DUE}`); await fill(page, { amount: '315' }); await save(page); await toast(page, '已更正'); await settle(page); check(scope, '更正', (await paid(context, DUE)).cash === 30735.6);
  await tap(page, `sheet:payout:${DUE}`); await tap(page, `sheet:receipt:${DUE}`); await press(page, 'revert'); await toast(page, '已改回待收'); await settle(page); now = await paid(context, DUE); check(scope, '改回待收', now.cash === 30420.6 && now.row.netCny === 320 && !now.row.confirmed);
  await tap(page, `sheet:payout:${DUE}`); await fill(page, { date: '2026-09-02' }); check(scope, '填将来的日期就是改期', (await text(page, 'form .primary')).includes('9 月 2 日'), await text(page, 'form .primary')); await save(page); await toast(page, '已改期'); await settle(page); check(scope, '改期不动现金', (await paid(context, DUE)).cash === 30420.6);
  await tap(page, `sheet:payout:${DUE}`); await tap(page, `sheet:receipt:${DUE}`); await press(page, 'remove'); await toast(page, '已删除'); await settle(page); check(scope, '删除后列表里没有了', !(await page.$(`main [data-a="sheet:payout:${DUE}"]`))); await page.reload(); await ready(page); check(scope, '刷新也不再长出来', !(await page.$(`main [data-a="sheet:payout:${DUE}"]`)));
  await tap(page, 'go:income'); await tap(page, 'go:records'); await tap(page, 'go:revisions'); const log = await text(page, 'main'); check(scope, '修订记录写明每一步', ['确认到账', '更正', '改回待收', '改期', '删除', '撤销', '长江电力'].every((word) => log.includes(word)), log.slice(0, 200)); await tapFirst(page, 'sheet:revision:'); await tapFirst(page, 'undo:'); await toast(page, '已撤销'); await settle(page); check(scope, '从修订记录里也能撤销删除', (await paid(context, DUE)).rows === 1); clean(scope, page); await context.close();
}

/* 外币：税款、汇率都带好，改一项其余跟着算；填到一半关掉还在；两个页面同时确认只进一次 */
async function foreign(browser) {
  const scope = '外币到账'; const context = await environment(browser); const query = 'sample=cross-year'; const page = await openPage(context, { query, hash: 'payouts' }); const name = 'sample-cross-year';
  await tap(page, `sheet:payout:${HK}`); check(scope, '没到派付日的先看说明', !(await page.$('.layer form'))); await tap(page, `sheet:receipt:${HK}`); check(scope, '按港元带出，收起税款和汇率', (await values(page)).amount === '1080' && !(await page.$('.layer details[open]')), JSON.stringify(await values(page))); check(scope, '一句话说清怎么算的', (await layerText(page)).includes('税前 1,200.00 · 扣税 120.00 · 汇率 0.9146'));
  await page.evaluate(() => { document.querySelector('.layer details').open = true; }); await fill(page, { gross: '1,000', tax: '100' }); check(scope, '到手金额跟着算', (await values(page)).amount === '900' && (await text(page, '.calculated')).includes('¥823.14'), await text(page, '.calculated'));
  await wait(200); await page.reload(); await ready(page); if (!(await page.$('.layer form'))) { await tap(page, `sheet:payout:${HK}`); await tap(page, `sheet:receipt:${HK}`); } check(scope, '刷新后接着填', (await values(page)).gross === '1,000', JSON.stringify(await values(page)));
  await page.select('.layer [name=currency]', 'CNY'); await settle(page); check(scope, '换成人民币入账，汇率一栏收起', (await layerText(page)).includes('实际到账金额（人民币）') && !(await page.$('.layer [name=fxRate]'))); await page.select('.layer [name=currency]', 'HKD'); await settle(page); check(scope, '换回港元', (await values(page)).amount === '1080', JSON.stringify(await values(page)));
  const other = await openPage(context, { query, hash: 'payouts' }); await tap(other, `sheet:payout:${HK}`); await tap(other, `sheet:receipt:${HK}`); await Promise.all([save(page), save(other)]); await wait(1200);
  const now = await paid(context, HK, name); check(scope, '两个页面同时确认，只进一次', now.cash === 120987.77 && now.rows === 1 && now.revisions.length === 1, JSON.stringify([now.cash, now.revisions.length])); check(scope, '凭据里有原币、税款、汇率', now.row.receipt?.net === 1080 && now.row.receipt.tax === 120 && now.row.receipt.fxRate === 0.9146, JSON.stringify(now.row.receipt)); clean(scope, page); clean(scope, other); await context.close();
}

/* 几笔一起到了：首页合成一行，一次确认完，一次撤回。存不进去时不丢，也不重复 */
async function together(browser, name, today) {
  const scope = `一起核对·${name}`; const context = await environment(browser); const day = (back) => daysBefore(today, back);
  const raw = JSON.parse(RAW); const own = raw.state || raw; const from = own.dividendLedger.find((item) => item.sourceId === DUE);
  const ids = [3, 4, 5, 6].map((back) => `600900.SH|${day(back)}|0.1${back}|CNY`); const old = `600900.SH|${day(126)}|0.4|CNY`; own.currentCashAsOfDate = day(200); own.dividendLedger = [...own.dividendLedger.filter((item) => item.confirmed), ...ids.map((sourceId, at) => ({ ...from, id: `div_t${at}`, sourceId, exDate: day(3 + at), payDate: day(3 + at), amountPerShare: 0.13 + at / 100, netCny: 100 + at, grossCny: 100 + at, confidence: 'manual' })), { ...from, id: 'div_old', sourceId: old, exDate: day(126), payDate: day(125), amountPerShare: 0.4, netCny: 400, grossCny: 400, confidence: 'manual' }];
  const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, value) => localStorage.setItem(key, value), STORAGE_KEY, JSON.stringify(raw));
  // 本机预览会读真实行情，这里不要它，免得多出别的派息
  const page = await openPage(context, { query: '', day: today, before: () => { const real = window.fetch; window.fetch = (url, ...rest) => (String(url?.url || url).includes('market') ? Promise.resolve(new Response('{}', { status: 404 })) : real(url, ...rest)); } }); check(scope, '首页合成一行', (await text(page, 'main')).includes('4 笔股息待核对'), (await text(page, 'main')).slice(0, 300)); await tap(page, 'sheet:receipts'); const shown = await layerText(page); check(scope, '逐笔写明金额和合计', shown.includes('¥406.00') && shown.includes('¥103.00'), shown); check(scope, '只列首页说的那几笔，不夹带更早的', !shown.includes('¥400.00') && shown.includes('共 4 笔'), shown);
  await page.evaluate(() => { const button = document.querySelector('.layer .primary'); button.click(); button.click(); }); await toast(page, '4 笔'); await settle(page); let now = await stored(context, 'local'); check(scope, '四笔都进账，各一次', now.cash === 30826.6 && now.revisions.length === 4 && now.ledger.filter((item) => ids.includes(item.sourceId) && item.confirmed).length === 4, JSON.stringify([now.cash, now.revisions.length])); check(scope, '首页不再提', !(await page.$('[data-a="sheet:receipts"]'))); check(scope, '更早的那笔没有被代为确认', now.ledger.find((item) => item.sourceId === old)?.confirmed === false);
  await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); await settle(page); now = await stored(context, 'local'); check(scope, '一次撤回四笔', now.cash === 30420.6 && now.ledger.filter((item) => item.confirmed && ids.includes(item.sourceId)).length === 0, now.cash);
  // 单独改一笔，剩下的一起确认
  await tap(page, 'sheet:receipts'); await tap(page, `sheet:payout:${ids[0]}`); await fill(page, { amount: '90' }); await save(page); await toast(page, '已到账'); await settle(page); await tap(page, 'sheet:receipts');
  await page.evaluate(() => { window.fail = { where: 'local', name: 'QuotaExceededError' }; }); await page.evaluate(() => document.querySelector('.layer .primary').click()); await wait(1500); const note = await text(page, '.layer .formNote'); check(scope, '存不进去时说清楚，还能再点', Boolean(note) && !(await page.$eval('.layer .primary', (node) => node.disabled)), note);
  await page.evaluate(() => { window.fail = null; document.querySelector('.layer .primary').click(); }); await toast(page, '3 笔'); await settle(page); now = await stored(context, 'local'); check(scope, '再点一次就补齐，没有重复', now.cash === 30420.6 + 90 + 101 + 102 + 103 && now.ledger.filter((item) => ids.includes(item.sourceId) && item.confirmed).length === 4, now.cash);
  // 更早的那笔仍在台账里，单独核对
  await tap(page, 'go:dividends'); const years = () => page.evaluate(() => [...document.querySelectorAll('.yearLine button')].map((node) => `${node.innerText.trim()}${node.getAttribute('aria-pressed') === 'true' ? '（选中）' : ''}`).join('、'));
  const listed = () => page.evaluate((action) => Boolean(document.querySelector(`[data-a="${action}"]`)), `sheet:payout:${old}`);
  // 那一笔是 2026 年 8 月的。年末就在当年；元旦台账先列 2027 年，要像用户那样切回 2026 年
  if (name === '元旦') {
    check(scope, '跨年后先列新的一年', (await years()).includes('2027 年（选中）'), await years()); await tap(page, 'go:payouts'); check(scope, '新的一年里没有去年那笔', await routeOf(page) === 'payouts' && !(await listed()));
    await page.evaluate(() => history.back()); await settle(page); await tapFirst(page, 'month:2026:');
  }
  check(scope, '选中的是 2026 年', (await years()).includes('2026 年（选中）'), await years());
  await tap(page, 'go:payouts'); await tap(page, `sheet:payout:${old}`); check(scope, '更早的在台账里核对', (await values(page)).amount === '400'); await tap(page, 'close').catch(() => {}); clean(scope, page); await context.close();
}
together.scope = (name) => `一起核对·${name}`;

/* 两个页面接着同一份草稿，各填各的：后填的留着，接着更正同一笔；内容相同的安静去重 */
async function sharing(browser) {
  const scope = '到账草稿'; const context = await environment(browser); const open = async () => { const page = await openPage(context); await tap(page, `sheet:payout:${DUE}`); return page; };
  const first = await open(); await fill(first, { amount: '312' }); await wait(250); const second = await open(); check(scope, '另一页接着同一份填', (await values(second)).amount === '312'); const third = await open(); await fill(second, { amount: '309' }); await wait(250); await save(first); await toast(first, '已到账'); await wait(300); await save(second); await wait(500);
  let now = await paid(context, DUE); check(scope, '没有假装存好，也没有悄悄盖掉', now.row.netCny === 312 && now.cash === 30732.6, JSON.stringify([now.row.netCny, now.cash])); check(scope, '后填的 309 还在，变成更正同一笔', (await values(second)).amount === '309' && (await layerText(second)).includes('更正实收'), await layerText(second));
  await save(second); await toast(second, '已更正'); await settle(second); now = await paid(context, DUE); check(scope, '再点一次，只计 309，修订里两步都在', now.row.netCny === 309 && now.row.receipt.net === 309 && now.cash === 30729.6 && now.rows === 1 && now.revisions.map((item) => item.action).join() === 'confirm,edit', JSON.stringify([now.cash, now.revisions.map((item) => item.action)]));
  // 第三页还停在 312，这时账上已经是 309：不当成存好了
  await save(third); await wait(500); check(scope, '那笔后来又改过，也不会报假成功', (await values(third)).amount === '312', JSON.stringify(await values(third))); check(scope, '账没有被旧页面动到', (await paid(context, DUE)).cash === 30729.6); [first, second, third].forEach((page) => clean(scope, page)); await context.close();
  // 都没改，两页先后确认：第二页安静收起
  const other = await environment(browser); const [left, right] = [await openPage(other), await openPage(other)]; for (const page of [left, right]) await tap(page, `sheet:payout:${DUE}`); await save(left); await toast(left, '已到账'); await wait(200); await save(right); await toast(right, '已经确认过'); now = await paid(other, DUE); check(scope, '内容相同的只记一次', now.cash === 30740.6 && now.revisions.length === 1, now.cash); await other.close();
  // 撤销以后，旧页面再点一次是新的一次确认，不谎称存过
  const last = await environment(browser); const [one, two] = [await openPage(last), null]; await tap(one, `sheet:payout:${DUE}`); await fill(one, { amount: '312' }); await wait(250); const stale = await openPage(last); await tap(stale, `sheet:payout:${DUE}`); await save(one); await toast(one, '已到账'); await one.evaluate(() => document.querySelector('.toast button').click()); await toast(one, '已撤销'); await save(stale); await wait(500); check(scope, '已撤销的不当成存好', Boolean(await stale.$('.layer form')), two); await save(stale); await toast(stale, '已到账'); now = await paid(last, DUE); check(scope, '再点就按 312 确认', now.cash === 30732.6 && now.row.confirmed, now.cash); await last.close();
}

/* 各种屏幕：不横向溢出，点得准，键盘弹出时看得见；隐藏金额时不露数字 */
async function receiptSizes(browser) {
  const scope = '到账尺寸'; await Promise.all(SCREENS.map(async ([name, width, height, left]) => {
    const context = await environment(browser); const page = await openPage(context, { width, height, query: 'sample=cross-year', hash: 'payouts' }); await tap(page, `sheet:payout:${HK}`); await tap(page, `sheet:receipt:${HK}`); await page.evaluate(() => { document.querySelector('.layer details').open = true; }); await settle(page);
    const look = await page.evaluate(() => { const layer = document.querySelector('.layer'); return { wide: [layer, ...layer.querySelectorAll('*')].filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible' && node.tagName !== 'INPUT' && node.tagName !== 'SELECT').length, small: [...layer.querySelectorAll('button, input, select, summary')].filter((node) => { const box = node.getBoundingClientRect(); return box.height && box.height < 44; }).map((node) => node.className || node.name) }; });
    check(scope, `${name} 不溢出`, !look.wide, look.wide); check(scope, `${name} 都够大，点得准`, !look.small.length, look.small);
    await page.setViewport({ width, height: left, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.focus('.layer [name=tax]'); await settle(page); check(scope, `${name} 弹出键盘后输入框看得见`, await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; }));
    await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(page); await save(page); await toast(page, '已到账'); clean(scope, page); await context.close();
  }));
  const context = await environment(browser); const page = await openPage(context); await tap(page, 'mask'); await tap(page, `sheet:payout:${DUE}`); check(scope, '隐藏金额时弹层里没有数字金额', !/320|¥\d/.test(await layerText(page)) && !(await page.$('.layer form')), await layerText(page)); await page.evaluate(() => document.querySelector('.layer .primary').click()); await settle(page); check(scope, '显示后接着核对', (await values(page)).amount === '320'); clean(scope, page); await context.close();
}

async function shots(browser) {
  await mkdir(`${OUT}/E2截图`, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const page = await openPage(context, { scheme }); const shot = async (name) => { await settle(page); await page.screenshot({ path: `${OUT}/E2截图/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    await tap(page, 'go:add'); await shot('11-记一笔'); await tap(page, 'form:open:trade:buy'); await tap(page, 'sheet:security:buy'); await shot('选择证券'); await tap(page, 'form:pick:600900.SH'); await fill(page, { shares: '100', price: '20', feeCny: '5' }); await shot('12-证券交易'); await save(page); await toast(page, '已记下'); await shot('已记下');
    await tap(page, 'form:open:trade:sell'); await tap(page, 'sheet:security:sell'); await tap(page, 'form:pick:600900.SH'); await fill(page, { shares: '9000' }); await shot('卖多了'); await fill(page, { shares: '500' }); await shot('卖出'); await tap(page, 'back');
    await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '10,000' }); await shot('14-资金管理'); await save(page); await toast(page, '已记下'); await tap(page, 'go:income'); await tap(page, 'go:records'); await tap(page, 'edit:trade:tr_cmb_add').catch(async () => { await tap(page, 'sheet:trade:tr_cmb_add'); await tap(page, 'edit:trade:tr_cmb_add'); }); await fill(page, { price: '30' }); await shot('更正'); await save(page); await toast(page, '已更正'); await tap(page, 'go:revisions'); await wait(5200); await shot('修订历史'); await tapFirst(page, 'sheet:revision:'); await shot('修订详情'); await context.close();
  }));
}

async function receiptShots(browser) {
  await mkdir(`${OUT}/E3截图`, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const shot = async (page, name) => { await settle(page); await page.screenshot({ path: `${OUT}/E3截图/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    const page = await openPage(context, { scheme }); await tap(page, `sheet:payout:${DUE}`); await fill(page, { amount: '312' }); await shot(page, '核对股息'); await save(page); await toast(page, '已到账'); await shot(page, '已到账'); await tap(page, 'go:add'); await shot(page, '记一笔');
    await tap(page, 'go:dividends'); await tap(page, 'go:payouts'); await tap(page, `sheet:payout:${DUE}`); await tap(page, `sheet:receipt:${DUE}`); await shot(page, '更正实收');
    const far = await openPage(context, { scheme, query: 'sample=cross-year', hash: 'payouts' }); await tap(far, `sheet:payout:${HK}`); await tap(far, `sheet:receipt:${HK}`); await shot(far, '港股到账'); await far.evaluate(() => { document.querySelector('.layer details').open = true; }); await shot(far, '港股到账-展开'); await fill(far, { amount: '1070' }); await shot(far, '港股到账-只改到手金额'); await context.close();
  }));
}

/* ── F1 买卖、持仓维护与补录 ── */
const YANGTZE = '600900.SH'; const DAQIN = '601006.SH'; const TENCENT = '00700.HK';
const calc = (page) => text(page, '.calculated');
const fx = (page) => text(page, '.fxNote');
const pickHk = async (page) => { await tap(page, 'sheet:security:buy'); await page.type('.layer .search', '00700'); await settle(page); await tap(page, `form:pick:${TENCENT}`); };

/* 外币买卖：今天用行情汇率，过去用当天留下的；手填的只对那一天算数 */
async function rates(browser) {
  const scope = '买卖汇率'; const context = await environment(browser); const page = await openPage(context, { hash: 'trade' }); await pickHk(page); let now = await values(page);
  check(scope, '没有报价的港股：价格留给人填，汇率自动带出', now.price === '' && now.fxRate === '0.9146' && now.bucket === 'core' && (await text(page, 'form')).includes('每股价格 · HKD'), JSON.stringify(now)); check(scope, '写明汇率是什么时候的', /行情汇率更新于 8 月 18 日.*可修改/.test(await fx(page)), await fx(page));
  await fill(page, { shares: '100', price: '500' }); check(scope, '试算写明原币和实际用的汇率', (await calc(page)).includes('50,000.00 港元') && (await calc(page)).includes('汇率 0.9146') && (await calc(page)).includes('¥45,730.00') && (await calc(page)).includes('新建持仓'), await calc(page));
  await fill(page, { fxRate: '0.92' }); check(scope, '手填以后不再说明来源', !(await fx(page)) && (await calc(page)).includes('¥46,000.00'), await fx(page)); await page.reload(); await ready(page); check(scope, '同一天，重开不被行情覆盖', (await values(page)).fxRate === '0.92');
  await fill(page, { note: '只改备注' }); check(scope, '只改备注，手填的留着', (await values(page)).fxRate === '0.92'); await fill(page, { date: '2026-08-11' }); now = await values(page); check(scope, '改到另一天，重新取那天的汇率', now.fxRate === '0.9146' && now.price === '500' && (await fx(page)).includes('当天的汇率'), JSON.stringify([now, await fx(page)]));
  await fill(page, { fxRate: '0.9' }); await fill(page, { date: '2026-08-18' }); check(scope, '改回今天，重取行情', (await values(page)).fxRate === '0.9146' && (await fx(page)).includes('行情汇率'));
  await fill(page, { fxRate: '0.95' }); await tap(page, 'sheet:security:buy'); await tap(page, `form:pick:${YANGTZE}`); now = await values(page); check(scope, '换成 A 股，汇率一栏收起，价格取新的', now.fxRate === undefined && now.price === '28.65', JSON.stringify(now)); await pickHk(page); check(scope, '换回来不带上次手填的', (await values(page)).fxRate === '0.9146');
  await fill(page, { date: '2020-01-02', price: '400' }); check(scope, '那么早没有汇率，留空并说明', (await values(page)).fxRate === '' && (await fx(page)).includes('没有留下汇率')); await save(page); await settle(page); check(scope, '没填就不存，光标到汇率', (await stored(context)).head === 0 && await page.evaluate(() => document.activeElement.name) === 'fxRate');
  await fill(page, { date: '2026-08-18', price: '500', fxRate: '0.92' }); await save(page); await toast(page, '已记下'); let own = await stored(context); const id = own.revisions.at(-1).recordId; check(scope, '按手填的入账', Math.abs(own.cash - (30420.6 - 46000)) < 0.001, own.cash);
  await tap(page, 'go:income'); await tap(page, 'go:records'); await tap(page, `sheet:trade:${id}`); await tap(page, `edit:trade:${id}`); now = await values(page); check(scope, '更正时带出原来的价格和汇率', now.price === '500' && now.fxRate === '0.92' && !(await fx(page)), JSON.stringify(now));
  await fill(page, { date: '2026-08-11' }); check(scope, '改了日期，换那天的汇率，也说原来是多少', (await values(page)).fxRate === '0.9146' && (await fx(page)).includes('原来记的是 0.92'), await fx(page)); await fill(page, { date: '2026-08-18' }); check(scope, '改回原日期，原来的汇率回来', (await values(page)).fxRate === '0.92'); await fill(page, { note: '补一句' }); await save(page); await toast(page, '已更正'); own = await stored(context); check(scope, '只改备注，成本和现金不动', Math.abs(own.cash - (30420.6 - 46000)) < 0.001 && own.revisions.at(-1).after.fxRate === 0.92, own.cash);
  clean(scope, page); await context.close();
}

/* 从公司档案直接买卖，清仓再买回还是同一份档案 */
async function profile(browser) {
  const scope = '档案买卖'; const context = await environment(browser); const page = await openPage(context, { hash: 'holdings' }); await tap(page, `company:${YANGTZE}`); await tap(page, `form:open:trade:buy:${YANGTZE}`); let now = await values(page);
  check(scope, '证券、价格、归仓都带好，只差股数', now.price === '28.65' && now.bucket === 'core' && now.shares === '' && (await text(page, '.secRow')).includes('长江电力'), JSON.stringify(now)); await tap(page, 'form:side:sell'); check(scope, '换到卖出，仍是这家公司', (await text(page, '.secRow')).includes('长江电力') && (await text(page, '.all')) === '全部 2,000', await text(page, '.all'));
  await fill(page, { date: '2026-08-01' }); check(scope, '以前的某天，全部是当时起一直能卖的股数', (await text(page, '.all')) === '全部 2,000', await text(page, '.all')); await fill(page, { date: '2026-08-18' }); await tap(page, 'form:all'); check(scope, '点一下填满', (await values(page)).shares === '2000' && (await calc(page)).includes('2,000 → 0'), await calc(page)); await save(page); await toast(page, '已记下');
  check(scope, '回到公司档案，写着已清仓', await routeOf(page) === 'company' && (await text(page, 'main')).includes('已清仓') && (await text(page, 'main')).includes('同一份档案')); const before = await stored(context); await tap(page, `form:open:trade:buy:${YANGTZE}`); await fill(page, { shares: '300' }); check(scope, '重新持有', (await calc(page)).includes('300 股'), await calc(page)); await save(page); await toast(page, '已记下');
  const own = await stored(context); check(scope, '税率、归仓、股息凭据都没动', JSON.stringify(before.ledger.filter((item) => item.confirmed)) === JSON.stringify(own.ledger.filter((item) => item.confirmed)) && own.holdings.filter((item) => item.symbol === YANGTZE).length === 1); await tap(page, 'ui:tab:2'); check(scope, '一份档案里从头到尾都在', /再次买入.*全部卖出.*首次买入/.test(await text(page, 'main')), (await text(page, 'main')).slice(0, 200));
  await tap(page, `edit:holding:${YANGTZE}`); check(scope, '齿轮进持仓设置', await routeOf(page) === 'holding'); clean(scope, page); await context.close();
}

/* 期初成本与持仓设置 */
async function upkeep(browser) {
  const scope = '持仓设置'; const context = await environment(browser); const name = 'sample-missing-cost'; const page = await openPage(context, { query: 'sample=missing-cost', hash: 'holdings' }); check(scope, '持仓页给出入口', (await text(page, 'main')).includes('补录成本 1 只'), (await text(page, 'main')).slice(-120));
  await tap(page, 'go:costs'); await save(page); await settle(page); check(scope, '一只都没填，不存', (await text(page, '.formNote')).includes('先填一只')); const type = async (value) => { await page.evaluate((next) => { const input = document.querySelector('.costs input'); input.value = next; input.dispatchEvent(new Event('input', { bubbles: true })); }, value); await wait(260); };
  await type('0.5'); check(scope, '不可能的数就地说', (await text(page, '.costNote.wrong')).includes('平均成本不会这么低'), await text(page, '.costNote')); await save(page); await settle(page); check(scope, '填错的不存', (await stored(context, name)).head === 0); await type('25'); check(scope, '填完马上看到盈亏', /浮动盈亏 [+−]¥/.test(await text(page, '.costNote')), await text(page, '.costNote'));
  await page.reload(); await ready(page); check(scope, '刷新后还在', await page.evaluate(() => document.querySelector('.costs input').value) === '25'); await save(page); await toast(page, '已保存'); let own = await stored(context, name); check(scope, '一次存好，草稿清掉', own.holdings[0].openingCost?.average === 25 && own.revisions.length === 1 && !Object.keys(own.drafts).length, JSON.stringify(own.holdings[0])); check(scope, '回到持仓，不再提', !(await text(page, 'main')).includes('补录成本') && !(await text(page, 'main')).includes('缺成本'));
  // 两个标签页开着同一份草稿先后存：只存一次，晚到的不报错也不丢内容
  const pair = await environment(browser); const left = await openPage(pair, { query: 'sample=missing-cost', hash: 'costs' }); await left.evaluate(() => { const input = document.querySelector('.costs input'); input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await wait(300); const right = await openPage(pair, { query: 'sample=missing-cost', hash: 'costs' }); check(scope, '另一个标签页接着同一份填', await right.evaluate(() => document.querySelector('.costs input').value) === '25');
  await right.evaluate(() => { const input = document.querySelector('.costs input'); input.value = '26'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await wait(200); await save(left); await wait(700); if (await right.$('.costs .primary')) await save(right); await wait(900); const twice = await stored(pair, name); check(scope, '两边先后存，后填的算数，没有报错', twice.holdings[0].openingCost?.average === 26 && !left.problems.length && !right.problems.length, JSON.stringify([twice.holdings[0].openingCost, left.problems, right.problems])); await pair.close();
  await tap(page, `company:${YANGTZE}`); check(scope, '档案里算出总回报', (await text(page, 'main')).includes('累计总回报') && !(await text(page, 'main')).includes('成本记录')); await tap(page, `edit:holding:${YANGTZE}`); let now = await values(page); check(scope, '设置页带出填过的成本', now.cost === '25' && now.held === '1000', JSON.stringify(now));
  await fill(page, { taxRate: '10' }); const shown = await calc(page); check(scope, '改税率，试算市值、年股息和盈亏', ['持仓市值', '预估税后年股息', '→', '浮动盈亏'].every((word) => shown.includes(word)), shown); await page.select('[name=costKind]', 'opening'); await settle(page); now = await values(page); check(scope, '换成开始记账时的成本，数字跟着换', Number(now.cost) > 0 && now.cost !== '25' && now.taxRate === '10', JSON.stringify(now));
  await save(page); await toast(page, '已保存'); own = await stored(context, name); check(scope, '只改了税率，成本不动', own.holdings[0].taxRateOverride === '10' && own.holdings[0].openingCost?.average === 25, JSON.stringify(own.holdings[0]));
  await page.goto(`${origin}/v3.html?sample=missing-cost#revisions`); await ready(page); check(scope, '修订历史里有名有姓', /长江电力/.test(await text(page, 'main'))); await tapFirst(page, 'sheet:revision:'); check(scope, '写明改了什么', (await layerText(page)).includes('预扣税率') && (await layerText(page)).includes('0% → 10%'), await layerText(page)); await tapFirst(page, 'undo:'); await toast(page, '已撤销'); own = await stored(context, name); check(scope, '撤销只退税率', !Number(own.holdings[0].taxRateOverride) && own.holdings[0].openingCost?.average === 25); clean(scope, page); await context.close();
  // 股数和成本写在同一张表里：试算、保存、重开、撤销是同一个数，成本那一格跟着股数走
  const both = await environment(browser); const sheet = await openPage(both, { query: 'sample=missing-cost', hash: 'holdings' }); const enter = async () => { await tap(sheet, `edit:holding:${YANGTZE}`); await sheet.evaluate(() => { document.querySelector('form details.more').open = true; }); }; await tap(sheet, `company:${YANGTZE}`); await enter(); await fill(sheet, { opening: '1000', cost: '22' }); check(scope, '股数和成本一起改，试算浮盈 7,980', (await calc(sheet)).includes('7,980'), await calc(sheet)); await save(sheet); await toast(sheet, '已保存');
  await sheet.reload(); await ready(sheet); check(scope, '重开后平均成本 22、浮盈 7,980', /每股成本\s*¥22/.test(await text(sheet, 'main')) && (await text(sheet, 'main')).includes('7,980')); await enter(); await fill(sheet, { opening: '800' }); await sheet.evaluate(() => document.querySelector('[name=opening]').dispatchEvent(new Event('change', { bubbles: true }))); await settle(sheet); check(scope, '只改股数，照券商填的平均成本不变', (await values(sheet)).cost === '22' && (await calc(sheet)).includes('6,650'), `${(await values(sheet)).cost} ${await calc(sheet)}`); clean(scope, sheet); await both.close();
}

/* 起点以前的买卖：只说明成本，不动现在的持股 */
async function past(browser) {
  const scope = '更早的买卖'; const context = await environment(browser); const name = 'sample-missing-cost'; const page = await openPage(context, { query: 'sample=missing-cost', hash: 'holdings' }); await tap(page, `company:${YANGTZE}`); await tap(page, `form:open:trade:buy:${YANGTZE}`);
  await fill(page, { date: '2025-06-01', shares: '1000', price: '20' }); check(scope, '说清已包含在期初持股里，持股不变', (await calc(page)).includes('已经包含在期初持股里') && (await calc(page)).includes('1,000 股') && !(await calc(page)).includes('→'), await calc(page)); await save(page); await toast(page, '已记下'); check(scope, '对不上时说差在哪', (await text(page, 'main')).includes('合计 1,000 股') && (await text(page, 'main')).includes('800 股'), (await text(page, 'main')).slice(0, 400));
  await tap(page, `form:open:trade:buy:${YANGTZE}`); await tap(page, 'form:side:sell'); await fill(page, { date: '2025-09-01', shares: '200', price: '25' }); await save(page); await toast(page, '已记下'); const main = await text(page, 'main'); check(scope, '补齐后成本自动算出', main.includes('累计总回报') && !main.includes('对不上'), main.slice(0, 400)); check(scope, '持股没变', (await stored(context, name)).trades === 3 && main.includes('1,000'));
  // 对上以后再改错日期：就地说哪天差多少，填的留着，原账不动
  const { head, revisions } = await stored(context, name); const buy = revisions[0].recordId; await page.goto(`${origin}/v3.html?sample=missing-cost#records`); await ready(page); await tap(page, `sheet:trade:${buy}`); await tap(page, `edit:trade:${buy}`); await fill(page, { date: '2025-10-01' }); await settle(page); await save(page); await settle(page); const said = await text(page, '.formNote');
  check(scope, '改到卖出之后，就地说差 200 股', /9 月 1 日/.test(said) && said.includes('差 200 股'), said); check(scope, '不存，填的还在', (await stored(context, name)).head === head && (await values(page)).date === '2025-10-01'); await fill(page, { date: '2025-07-01' }); await save(page); await toast(page, '已更正'); check(scope, '改对了照常存', (await stored(context, name)).head === head + 1); clean(scope, page); await context.close();
  const fresh = await environment(browser); const sale = await openPage(fresh, { query: 'sample=missing-cost', hash: 'holdings' }); await tap(sale, `company:${YANGTZE}`); await tap(sale, `form:open:trade:buy:${YANGTZE}`); await tap(sale, 'form:side:sell'); await fill(sale, { date: '2025-05-01', price: '25' }); await settle(sale); check(scope, '那时还没买，不给“全部”', await sale.evaluate(() => document.querySelector('.all').hidden)); await fill(sale, { date: '2026-08-18' }); await settle(sale); check(scope, '改回今天，全部是现在的持股', (await text(sale, '.all')).includes('1,000')); clean(scope, sale); await fresh.close();
}

/* 手动补录派息 */
async function extra(browser) {
  const scope = '补录派息'; const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); await tap(page, 'form:open:payout'); await tap(page, 'sheet:security:payout'); await tap(page, `form:pick:${DAQIN}`); await fill(page, { date: '2026-08-07', amount: '600' });
  check(scope, '试算现金和全年', (await calc(page)).includes('+¥600.00'), await calc(page)); await save(page); await toast(page, '已记下'); let own = await stored(context); const id = own.revisions.at(-1).recordId; check(scope, '只记一笔，现金加一次', own.cash === 31020.6 && own.ledger.filter((item) => item.manualEntry).length === 1, own.cash);
  await tap(page, 'form:open:payout'); await tap(page, 'sheet:security:payout'); await tap(page, `form:pick:${DAQIN}`); await fill(page, { date: '2026-08-08', amount: '600' }); check(scope, '重复的认得出', (await text(page, '.formNote')).includes('已经记过这一笔')); await save(page); await settle(page); check(scope, '重复的不存', (await stored(context)).cash === 31020.6); await tap(page, 'form:separate'); check(scope, '确是另一笔也能记', (await calc(page)).includes('+¥600.00')); await tap(page, 'back');
  await tap(page, 'form:open:payout'); await tap(page, 'form:restart'); await tap(page, 'sheet:security:payout'); await tap(page, `form:pick:${YANGTZE}`); await fill(page, { date: '2026-08-17', amount: '312' }); await save(page); await toast(page, '已到账'); own = await stored(context); check(scope, '列表里本来就有的，直接确认那一笔', own.ledger.filter((item) => item.symbol === YANGTZE && item.exDate >= '2026-07-01').length === 1 && own.cash === 31332.6, own.cash);
  await tap(page, 'go:dividends'); await tap(page, 'go:payouts'); check(scope, '台账里看得到', (await text(page, 'main')).includes('大秦铁路')); await tap(page, `sheet:payout:${id}`); await tap(page, `sheet:receipt:${id}`); check(scope, '可以更正，不能改回待收', !(await page.$('.layer [data-do=revert]')) && (await values(page)).amount === '600'); await fill(page, { amount: '590' }); await save(page); await toast(page, '已更正'); check(scope, '更正后仍是一笔', (await stored(context)).cash === 31322.6);
  // 隐藏金额时，几张新表单都不露数字
  await tap(page, 'form:open:payout'); await tap(page, 'mask').catch(() => {}); check(scope, '隐藏后只剩显示的入口', !(await page.$('main form')) && (await text(page, 'main')).includes('金额已隐藏')); clean(scope, page); await context.close();
}

/* F2：打新缴款、分批卖出、更正、删除和撤销。金额取自数据库里存下的内容 */
const formNote = (page) => text(page, '.formNote');
const rows = (page) => text(page, 'main');
async function ipo(browser) {
  const scope = '打新'; const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); const START = 30420.6; let own;
  await tap(page, 'form:open:ipo'); check(scope, '先看到在途轮次', /在途成本 · 1 轮/.test(await rows(page)) && (await hero(page)).includes('¥5,000.00')); await tap(page, 'form:swap:ipo:buy'); await save(page); await settle(page); check(scope, '没填名称就地说', (await formNote(page)).includes('新股名称'));
  await fill(page, { name: '青禾科技', shares: '500', price: '10' }); let shown = await calc(page); check(scope, '缴款试算', shown.includes('−¥5,000.00') && shown.includes('¥25,420.60') && !shown.includes('收益'), shown); await page.reload(); await ready(page); check(scope, '刷新后还在', (await values(page)).name === '青禾科技'); await save(page); await toast(page, '已记下'); own = await stored(context); const round = own.revisions.at(-1).recordId; check(scope, '缴款一次存好，回到在途轮次', own.cash === START - 5000 && await routeOf(page) === 'ipo' && (await rows(page)).includes('在途成本 · 2 轮') && !Object.keys(own.drafts).length, own.cash);
  await tap(page, `form:swap:ipo:sell:${round}`); check(scope, '从哪一轮点进来就选哪一轮', (await values(page)).round === round); await fill(page, { shares: '600', price: '13.8', feeCny: '5' }); check(scope, '超过剩余股数就地说', (await formNote(page)).includes('只剩 500 股'), await formNote(page)); await save(page); await settle(page); check(scope, '超卖不存', (await stored(context)).cash === START - 5000); await fill(page, { shares: '200' }); shown = await calc(page);
  check(scope, 'Q06 卖 200 股', ['+¥2,755.00', '500 → 300 股', '¥5,000.00 → ¥3,000.00', '+¥755.00'].every((word) => shown.includes(word)), shown); await page.evaluate(() => { const button = document.querySelector('form .primary'); button.click(); button.click(); button.click(); }); await toast(page, '已记下'); await settle(page); own = await stored(context); check(scope, '连点只记一笔', own.cash === START - 2245 && own.revisions.length === 2, own.cash);
  const leg = own.revisions.at(-1).leg; await tap(page, `form:swap:ipo:sell:${round}`); await tap(page, 'form:all'); check(scope, '全部填进剩余 300 股', (await values(page)).shares === '300'); await fill(page, { price: '14', feeCny: '7' }); await save(page); await toast(page, '已记下'); check(scope, '卖完进已卖完，合计收益 1,948', /已卖完.*青禾科技.*\+¥1,948\.00/.test(await rows(page)), (await rows(page)).slice(-200)); own = await stored(context); check(scope, '现金 32,368.60', own.cash === 32368.6, own.cash);
  await tap(page, `sheet:round:${round}`); await tap(page, `form:open:ipo:edit:${round}:${leg}`); check(scope, '更正带出原来填的', (await values(page)).price === '13.8' && (await values(page)).feeCny === '5'); await fill(page, { price: '14.8' }); shown = await calc(page); check(scope, '更正只差 200', shown.includes('+¥200.00') && shown.includes('+¥955.00'), shown); await save(page); await toast(page, '已更正'); check(scope, '现金跟着改', (await stored(context)).cash === 32568.6);
  await tap(page, `sheet:round:${round}`); await tap(page, `form:open:ipo:edit:${round}`); check(scope, '删除写明连带几笔', (await text(page, '.danger')).includes('2 笔卖出')); await tap(page, 'form:remove'); await toast(page, '已删除'); own = await stored(context); check(scope, '整轮删掉，现金回到没记之前', own.cash === START, own.cash); await tapFirst(page, 'undo:').catch(async () => { await page.evaluate(() => document.querySelector('.toast [data-a^="undo:"]').click()); }); await toast(page, '已撤销'); check(scope, '撤销删除，一分不差', (await stored(context)).cash === 32568.6);
  // 从最近一步起一路撤到底
  for (let turn = 0; turn < 4; turn += 1) { const list = (await stored(context)).revisions; const undone = new Set(list.map((item) => item.undoes).filter(Boolean)); const next = list.filter((item) => !item.undoes && !undone.has(item.id) && item.action !== 'remove').at(-1); await page.goto(`${origin}/v3.html?sample=normal#revisions`); await page.reload(); await ready(page); await tap(page, `sheet:revision:${next.id}`); await tapFirst(page, `undo:${next.id}`); await toast(page, '已撤销'); }
  check(scope, '一路撤到底，回到原样', (await stored(context)).cash === START); clean(scope, page); await context.close();
}

/* 校准现金与负债。校准以前的记录怎么改、怎么删都不再动现金 */
async function funds(browser) {
  const scope = '校准与负债'; const context = await environment(browser); const page = await openPage(context, { hash: 'allocation' }); const again = async () => { await tap(page, 'go:add'); }; let own;
  await tap(page, 'form:open:ipo').catch(() => {}); await page.goto(`${origin}/v3.html?sample=normal#ipo`); await page.reload(); await ready(page); await tap(page, 'form:swap:ipo:sell'); await fill(page, { shares: '200', price: '13.8', feeCny: '5' }); await save(page); await toast(page, '已记下'); own = await stored(context); const leg = own.revisions.at(-1).leg;
  await again(); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '777' }); await tap(page, 'form:swap:cash:calibrate'); check(scope, '入金填的金额不带过来', (await values(page)).amountCny === ''); await fill(page, { amountCny: '33,000' }); let shown = await calc(page); check(scope, '写明差额，净入金不变', shown.includes('−¥175.60') && /净入金 不变/.test(shown) && !shown.includes('以后已记'), shown); await save(page); await toast(page, '已校准'); check(scope, '余额照填的存', (await stored(context)).cash === 33000);
  await page.goto(`${origin}/v3.html?sample=normal#ipo`); await page.reload(); await ready(page); await tap(page, `form:open:ipo:edit:ipo_1:${leg}`); await fill(page, { price: '15' }); shown = await calc(page); check(scope, '改校准以前的卖出，现金不变、收益照改', shown.includes('校准现金时已经包含') && shown.includes('+¥995.00'), shown); await save(page); await toast(page, '已更正'); check(scope, '没有重复加钱', (await stored(context)).cash === 33000); await tap(page, `form:open:ipo:edit:ipo_1:${leg}`); await tap(page, 'form:remove'); await toast(page, '已删除'); check(scope, '删掉也不退钱', (await stored(context)).cash === 33000);
  own = await stored(context); const fixed = own.revisions.find((item) => item.action === 'calibrate'); await page.goto(`${origin}/v3.html?sample=normal#revisions`); await page.reload(); await ready(page); await tap(page, `sheet:revision:${fixed.id}`); await tapFirst(page, `undo:${fixed.id}`); await toast(page, '已撤销'); check(scope, '撤销校准，等于没校准过', (await stored(context)).cash === 30420.6, (await stored(context)).cash);
  // 补填以前某天的余额，之后的记录接着算
  await again(); await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: '28000', date: '2026-08-10' }); shown = await calc(page); check(scope, '之后的几笔接着算', /8 月 10 日以后已记的 \d+ 笔/.test(shown) && shown.includes('现在的现金'), shown); await tap(page, 'form:restart').catch(() => {});
  // 差额正好是到期股息，引去确认到账
  await page.goto(`${origin}/v3.html?sample=normal#add`); await page.reload(); await ready(page); await tap(page, 'form:open:cash:calibrate'); await fill(page, { date: '2026-08-18', amountCny: String(30420.6 + 320) }); check(scope, '差额正好是到期股息，引去确认', (await rows(page)).includes('差额正好是到期的股息') && (await rows(page)).includes('长江电力'), (await rows(page)).slice(0, 300)); await tapFirst(page, 'sheet:payout:'); check(scope, '点开就是那一笔', (await layerText(page)).includes('长江电力')); await tap(page, 'close');
  await page.goto(`${origin}/v3.html?sample=normal#allocation`); await page.reload(); await ready(page); await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '-5' }); check(scope, '负数就地说', (await formNote(page)).includes('填正数')); await fill(page, { amountCny: '8500' }); shown = await calc(page); check(scope, '只改负债', shown.includes('负债变化 −¥1,500.00') && !shown.includes('现金变化') && shown.includes('¥369,920.60'), shown); await page.select('[name=cash]', 'move'); await settle(page); shown = await calc(page); check(scope, '归还时现金一起变，净资产不变', shown.includes('现金变化 −¥1,500.00') && shown.includes('¥368,420.60'), shown); await save(page); await toast(page, '已更新'); own = await stored(context); check(scope, '两头都存下', own.cash === 28920.6 && own.liability === 8500, `${own.cash} ${own.liability}`);
  const [latest] = own.revisions.slice(-1); await page.goto(`${origin}/v3.html?sample=normal#revisions`); await page.reload(); await ready(page); check(scope, '修订历史单列负债', /修订 · 负债.*−¥1,500\.00 负债变化/.test(await rows(page)), (await rows(page)).slice(0, 200)); await tap(page, `sheet:revision:${latest.id}`); await tapFirst(page, `undo:${latest.id}`); await toast(page, '已撤销'); own = await stored(context); check(scope, '撤销两头都退回', own.cash === 30420.6 && own.liability === 10000, `${own.cash} ${own.liability}`);
  for (const [open, name] of [['form:open:cash:calibrate', '校准'], ['form:open:cash:liability', '负债'], ['form:open:ipo:sell', '卖出']]) { await page.goto(`${origin}/v3.html?sample=normal#add`); await page.reload(); await ready(page); await page.evaluate(() => sessionStorage.clear()); if (open === 'form:open:ipo:sell') { await tap(page, 'form:open:ipo'); await tap(page, 'form:swap:ipo:sell'); } else await tap(page, open); await tap(page, 'mask'); check(scope, `${name}隐藏后不露数字`, !(await page.$('main form')) && !/\d{3}/.test((await rows(page)).replace(/\d+ 月|\d+ 日/g, '')), await rows(page)); await tap(page, 'mask'); }
  clean(scope, page); await context.close();
}

/* 校准时差额正好是到期股息：推荐只看所填那天，确认后账面、草稿一起收尾；没对平的留着接着填 */
async function squared(browser) {
  const scope = '股息对平'; const hinted = async (page) => (await text(page, '.fxNote')).includes('差额正好是到期的股息'); const confirm = async (page, word = '已到账') => { await page.evaluate(() => document.querySelector('.layer .primary').click()); await toast(page, word); await wait(400); };
  const enter = async (page, date, amountCny) => { await fill(page, { date, amountCny: String(amountCny) }); await wait(260); }; const fresh = async (page, query = 'sample=normal') => { await page.goto(`${origin}/v3.html?${query}#add`); await page.reload(); await ready(page); await tap(page, 'form:open:cash:calibrate'); };
  const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); await tap(page, 'form:open:cash:calibrate');
  await enter(page, '2026-08-16', 30740.6); check(scope, '16 日的余额，不用 17 日才到的股息解释', !await hinted(page)); await enter(page, '2026-08-17', 30740.6); check(scope, '17 日当天到的可以', await hinted(page)); await enter(page, '2026-08-18', 30741.6); check(scope, '金额不对不推荐', !await hinted(page)); await enter(page, '2026-08-18', 30740.6); check(scope, '今天的可以', await hinted(page));
  await tapFirst(page, 'sheet:payout:'); await tap(page, 'close'); check(scope, '没确认就关掉，填的还在', (await values(page)).amountCny === '30740.6' && await hinted(page));
  await tapFirst(page, 'sheet:payout:'); await page.evaluate(() => { window.fail = { where: 'normal', name: 'QuotaExceededError' }; document.querySelector('.layer .primary').click(); }); await wait(1500); check(scope, '没存上，弹层留着，余额不变', Boolean(await text(page, '.layer .formNote')) && (await stored(context)).head === 0, await text(page, '.layer .formNote')); await page.evaluate(() => { window.fail = null; });
  await confirm(page); let own = await stored(context); let main = await rows(page); check(scope, '只有一次确认，没有另记校准', own.cash === 30740.6 && own.revisions.length === 1 && own.revisions[0].action === 'confirm', own.cash); check(scope, '账面余额更新，写明已经一致', /30,740 ?\.60 已经和券商余额一致/.test(main) && !main.includes('30,420'), main.slice(0, 200)); check(scope, '草稿收掉，输入框清空', !Object.keys(own.drafts).length && (await values(page)).amountCny === '');
  await page.evaluate(() => document.querySelector('.toast [data-a^="undo:"]').click()); await toast(page, '已撤销'); await wait(300); main = await rows(page); check(scope, '撤销后账面跟着回去，不再说一致', /30,420 ?\.60/.test(main) && !main.includes('已经和券商'), main.slice(0, 160));
  await fresh(page); check(scope, '重开是空白的', (await values(page)).amountCny === '' && !(await rows(page)).includes('接着上次'));
  // 补填以前某天的余额：钱那天已经在账上，按派付日记，差额才真的对平
  await enter(page, '2026-08-17', 30740.6); await tapFirst(page, 'sheet:payout:'); check(scope, '补填 17 日的余额，到账日按派付日带出', (await page.evaluate(() => document.querySelector('.layer [name=date]').value)) === '2026-08-17'); await confirm(page); own = await stored(context); check(scope, '差额对平，草稿收掉', own.cash === 30740.6 && own.ledger.find((item) => item.sourceId === DUE).receivedDate === '2026-08-17' && !Object.keys(own.drafts).length && (await rows(page)).includes('已经和券商余额一致'), own.cash); await page.evaluate(() => document.querySelector('.toast [data-a^="undo:"]').click()); await toast(page, '已撤销'); await fresh(page);
  // 实收和预计不同：余额更新，没对平的那点差额留着
  await enter(page, '2026-08-18', 30740.6); await tapFirst(page, 'sheet:payout:'); await fill(page, { amount: '310' }); await confirm(page); main = await rows(page); check(scope, '实收少 10 元，填的留着，写新的差额', (await values(page)).amountCny === '30740.6' && /30,730 ?\.60/.test(main) && (await calc(page)).includes('+¥10.00') && !await hinted(page), main.slice(0, 260));
  // 去别处把差额补上，回来也不再提
  await tap(page, 'form:swap:cash:deposit'); await fill(page, { amountCny: '10' }); await save(page); await toast(page, '已记下'); await fresh(page); check(scope, '在别处补齐以后，校准草稿也收掉', (await values(page)).amountCny === '' && (await rows(page)).includes('已经和券商余额一致') && !Object.keys((await stored(context)).drafts).length); await fill(page, { amountCny: '5' }); check(scope, '重新填，那句话就去掉', !(await rows(page)).includes('已经和券商')); clean(scope, page); await context.close();
  // 已经含在余额里的股息，确认了现金也不动，不拿来解释差额
  const again = await environment(browser); const late = await openPage(again, { hash: 'add' }); await tap(late, 'form:open:cash:calibrate'); await enter(late, '2026-08-18', 30000); await save(late); await toast(late, '已校准'); await tap(late, 'form:open:cash:calibrate'); await enter(late, '2026-08-18', 30320); check(scope, '已含在余额里的不推荐', !await hinted(late)); clean(scope, late); await again.close();
  // 几笔一起：列出来的、确认的，都只到所填那天为止
  const many = await environment(browser); const day = (back) => { const at = new Date(Date.now() - back * 86400000); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; }; const raw = JSON.parse(RAW); const book = raw.state || raw; const from = book.dividendLedger.find((item) => item.sourceId === DUE); book.currentCashAsOfDate = day(200); book.dividendLedger = [...book.dividendLedger.filter((item) => item.confirmed), ...[3, 4, 5, 6].map((back, at) => ({ ...from, id: `div_t${at}`, sourceId: `600900.SH|${day(back)}|0.1${back}|CNY`, exDate: day(back), payDate: day(back), amountPerShare: 0.1 + back / 100, netCny: 100 + at, grossCny: 100 + at, confidence: 'manual' }))];
  const plant = await many.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, value) => localStorage.setItem(key, value), STORAGE_KEY, JSON.stringify(raw)); const group = await openPage(many, { query: '', hash: 'add', before: () => { const real = window.fetch; window.fetch = (url, ...rest) => (String(url?.url || url).includes('market') ? Promise.resolve(new Response('{}', { status: 404 })) : real(url, ...rest)); } }); await tap(group, 'form:open:cash:calibrate'); const start = (await stored(many, 'local')).cash ?? 30420.6;
  await enter(group, day(5), (start + 406).toFixed(2)); check(scope, '几笔的合计也只算到那天', !await hinted(group)); await enter(group, day(5), (start + 205).toFixed(2)); check(scope, '那天为止的两笔对得上', (await text(group, '.fxNote')).includes('2 笔'), await text(group, '.fxNote')); await tapFirst(group, 'sheet:receipts:@'); check(scope, '只列这两笔', (await layerText(group)).includes('共 2 笔') && (await layerText(group)).includes('¥205.00'), await layerText(group)); await confirm(group, '2 笔'); own = await stored(many, 'local'); check(scope, '两笔都到账，账面一致，另外两笔没动', Math.abs(own.cash - start - 205) < 0.005 && own.revisions.length === 2 && !Object.keys(own.drafts).length && (await rows(group)).includes('已经和券商余额一致'), `${own.cash} ${own.revisions.length} ${JSON.stringify(own.drafts)} ${(await rows(group)).slice(0, 260)}`); clean(scope, group); await many.close();
}

/* 复验 F2-01、F2-04：在页面上照原步骤走 */
async function reopen(browser) {
  const scope = '恢复与同日卖出'; const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); const go = async (hash) => { await page.goto(`${origin}/v3.html?sample=normal#${hash}`); await page.reload(); await ready(page); }; const undo = async (word) => { const { id } = (await stored(context)).revisions.at(-1); await go('revisions'); await tap(page, `sheet:revision:${id}`); await tapFirst(page, `undo:${id}`); await toast(page, word); }; const undoId = async (id, word) => { await go('revisions'); await tap(page, `sheet:revision:${id}`); await tapFirst(page, `undo:${id}`); await toast(page, word); };
  await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '1000' }); await save(page); await toast(page, '已记下'); await undo('已撤销'); const gone = (await stored(context)).revisions.at(-1).id; await go('add'); await tap(page, 'form:open:cash:calibrate'); await fill(page, { date: '2026-08-16', amountCny: '10000' }); await save(page); await toast(page, '已校准'); check(scope, '补填 16 日收盘余额', (await stored(context)).cash === 10000);
  await undoId(gone, '已恢复'); check(scope, '恢复 18 日的入金，现金接回', (await stored(context)).cash === 11000, (await stored(context)).cash); await undo('已撤销'); check(scope, '再撤销，退回', (await stored(context)).cash === 10000); clean(scope, page); await context.close();
  const other = await environment(browser); const sale = await openPage(other, { hash: 'ipo' }); await tap(sale, 'form:swap:ipo:buy'); await fill(sale, { name: '星澜科技', shares: '300', price: '10', feeCny: '1' }); await save(sale); await toast(sale, '已记下'); const round = (await stored(other)).revisions.at(-1).recordId;
  for (const [index, price] of ['12', '13', '14'].entries()) { await tap(sale, `form:swap:ipo:sell:${round}`); await fill(sale, { shares: '100', price, feeCny: '2' }); const shown = await calc(sale); await save(sale); await wait(700); const own = await stored(other); check(scope, `同一天第 ${index + 1} 笔，一次存好`, own.cash === [28617.6, 29915.6, 31313.6][index] && own.revisions.length === index + 2 && shown.includes(['¥1,000.33', '¥1,000.34', '¥1,000.33'][index]) && own.revisions.at(-1).effect.ipo.sale.costCny === [1000.33, 1000.34, 1000.33][index], `${own.cash} ${shown}`); }
  await sale.reload(); await ready(sale); check(scope, '整轮盈利 893', (await rows(sale)).includes('+¥893.00')); clean(scope, sale); await other.close();
}

/* 打新和资金管理在六种屏幕上 */
async function fundSizes(browser) {
  const scope = '打新资金尺寸'; await Promise.all(SCREENS.map(async ([name, width, height, left]) => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'ipo', width, height });
    const look = async (where) => { const box = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('main button, main input, main select')].filter((node) => { const rect = node.getBoundingClientRect(); const after = getComputedStyle(node, '::after'); return rect.height && rect.height < 44 && !(after.content !== 'none' && rect.height + 28 >= 44); }).map((node) => node.outerHTML.slice(0, 70)), cut: [...document.querySelectorAll('main .field, main .tabs button, main .kv')].filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.outerHTML.slice(0, 80)) })); check(scope, `${name} ${where} 不横向溢出、点得到、不裁字`, box.wide <= 0 && !box.small.length && !box.cut.length, JSON.stringify(box)); };
    await look('在途轮次'); await tap(page, 'form:swap:ipo:buy'); await fill(page, { name: '一家名字特别特别长的新上市科技股份有限公司', shares: '500', price: '10' }); await look('新增缴款'); await tap(page, 'form:swap:ipo:sell'); await fill(page, { shares: '200', price: '13.8' }); await look('分批卖出');
    await page.setViewport({ width, height: left, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.focus('[name=feeCny]'); await settle(page); check(scope, `${name} 弹出键盘后输入框看得见`, await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; })); await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await tap(page, 'go:add'); await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: '28000', date: '2026-08-10' }); await look('校准现金'); await tap(page, 'form:swap:cash:liability'); await fill(page, { amountCny: '8500' }); await look('负债'); clean(scope, page); await context.close();
  }));
}
async function fundShots(browser) {
  const out = 'docs/V3交付/F批/F2截图'; await mkdir(out, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const page = await openPage(context, { scheme, hash: 'add' }); const shot = async (name, on = page) => { await on.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); }); await settle(on); const height = await on.evaluate(() => Math.max(844, document.documentElement.scrollHeight)); await on.setViewport({ width: 390, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(on); await on.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); await on.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); };
    await shot('记一笔'); await tap(page, 'form:open:ipo'); await shot('在途轮次'); await tap(page, 'form:swap:ipo:buy'); await fill(page, { name: '青禾科技', shares: '500', price: '10' }); await shot('新增缴款'); await save(page); await toast(page, '已记下'); await tap(page, 'form:swap:ipo:sell'); await fill(page, { shares: '200', price: '13.8', feeCny: '5' }); await shot('分批卖出'); await save(page); await toast(page, '已记下'); await shot('两轮在途');
    await tap(page, 'go:add'); await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: '28000', date: '2026-08-10' }); await shot('校准现金'); await save(page); await toast(page, '已校准'); await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '8500' }); await shot('负债'); await save(page); await toast(page, '已更新'); await page.goto(`${origin}/v3.html?sample=normal#revisions`); await page.reload(); await ready(page); await shot('修订历史'); await context.close();
    const other = await environment(browser); const due = await openPage(other, { scheme, hash: 'add' }); await tap(due, 'form:open:cash:calibrate'); await fill(due, { amountCny: '30740.6', date: '2026-08-18' }); await shot('差额是股息', due); await tapFirst(due, 'sheet:payout:'); await due.evaluate(() => document.querySelector('.layer .primary').click()); await toast(due, '已到账'); await shot('股息对平', due); await other.close();
  }));
}

/* 新表单在六种屏幕上 */
async function newSizes(browser) {
  const scope = '新表单尺寸'; await Promise.all(SCREENS.map(async ([name, width, height, left]) => {
    const context = await environment(browser); const page = await openPage(context, { query: 'sample=missing-cost', hash: 'costs', width, height });
    const look = async (where) => { const box = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('main button, main input, main select, main summary')].filter((node) => { const rect = node.getBoundingClientRect(); const after = getComputedStyle(node, '::after'); return rect.height && rect.height < 44 && !(after.content !== 'none' && rect.height + 28 >= 44); }).map((node) => node.outerHTML.slice(0, 70)), cut: [...document.querySelectorAll('main .field, main select')].filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.outerHTML.slice(0, 80)) })); check(scope, `${name} ${where} 不溢出`, box.wide <= 0, box.wide); check(scope, `${name} ${where} 点得准`, !box.small.length, box.small[0]); check(scope, `${name} ${where} 文字不截断`, !box.cut.length, box.cut[0]); };
    await look('补录成本'); await tap(page, 'go:holdings'); await tap(page, `company:${YANGTZE}`); await look('公司档案'); await tap(page, `edit:holding:${YANGTZE}`); await look('持仓设置'); await page.setViewport({ width, height: left, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.focus('[name=taxRate]'); await settle(page); check(scope, `${name} 弹出键盘后输入框看得见`, await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; }));
    await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await tap(page, `form:open:trade:buy:${YANGTZE}`); await tap(page, 'form:side:sell'); await look('卖出'); await tap(page, 'go:add'); await tap(page, 'form:open:payout'); await tap(page, 'sheet:security:payout'); await tap(page, `form:pick:${YANGTZE}`); await look('补录派息'); clean(scope, page); await context.close();
  }));
}

async function upkeepShots(browser) {
  const out = 'docs/V3交付/F批/F1截图'; await mkdir(out, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const shot = async (page, name, full = false) => { await settle(page); await page.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png`, fullPage: full }); };
    const page = await openPage(context, { scheme, hash: 'holdings' }); await tap(page, `company:${YANGTZE}`); await shot(page, '公司档案'); await tap(page, 'ui:tab:2'); await shot(page, '交易记录'); await tap(page, `edit:holding:${YANGTZE}`); await fill(page, { taxRate: '10' }); await shot(page, '持仓设置', true); await tap(page, 'go:add'); await shot(page, '记一笔');
    await tap(page, 'form:open:trade:buy'); await pickHk(page); await fill(page, { shares: '100', price: '500' }); await shot(page, '买入港股'); await tap(page, 'go:add'); await tap(page, 'form:open:payout'); await tap(page, 'sheet:security:payout'); await shot(page, '选择派息公司'); await tap(page, `form:pick:${DAQIN}`); await fill(page, { date: '2026-08-07', amount: '600' }); await shot(page, '补录派息');
    await tap(page, 'go:holdings'); await tap(page, `company:${YANGTZE}`); await tap(page, `form:open:trade:buy:${YANGTZE}`); await tap(page, 'form:side:sell'); await tap(page, 'form:all'); await shot(page, '全部卖出'); await save(page); await toast(page, '已记下'); await wait(5200); await shot(page, '已清仓');
    const less = await openPage(context, { scheme, query: 'sample=missing-cost', hash: 'holdings' }); await shot(less, '持仓缺成本'); await tap(less, 'go:costs'); await less.evaluate(() => { const input = document.querySelector('.costs input'); input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await wait(260); await shot(less, '补录成本'); await tap(less, 'go:holdings'); await tap(less, `company:${YANGTZE}`); await shot(less, '档案缺成本', true); await tap(less, `edit:holding:${YANGTZE}`); await shot(less, '持仓设置-期初', true); await context.close();
  }));
}

/* ── F3：统一流水 ── */
const flowKeys = (page) => page.evaluate(() => [...document.querySelectorAll('main .row[data-a^="sheet:"]')].map((node) => node.dataset.a));
const choose = async (page, values) => { await tap(page, 'sheet:recordFilter'); for (const [name, value] of Object.entries(values)) await page.select(`.layer [name=${name}]`, value); await tap(page, 'filter:apply'); await wait(200); };
/* 每一类都记一笔，再从流水点开：是原来那笔，能就地更正，回来还在原处 */
async function flows(browser) {
  const scope = '流水'; const context = await environment(browser); const page = await openPage(context, { hash: 'records' }); const kinds = () => page.evaluate(() => [...document.querySelectorAll('main .tabs button')].map((node) => node.innerText.trim()).join());
  check(scope, '没有校准和借还款时五个标签', await kinds() === '全部,买卖,出入金,股息,打新', await kinds()); check(scope, '页首四个数', (await hero(page)).includes('30,420.60') && /本月净入金 \+¥10,000 本月已收股息 ¥540 打新在途 ¥5,000/.test(await text(page, 'main .stats')), await text(page, 'main .stats'));
  await tap(page, 'go:add'); await tap(page, 'form:open:ipo'); for (const [shares, price] of [['200', '13.8'], ['100', '14.5']]) { await tap(page, 'form:swap:ipo:sell'); await fill(page, { shares, price }); await save(page); await toast(page, '已记下'); await wait(250); }
  await tap(page, 'go:add'); await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '8500' }); await page.select('[name=cash]', 'move'); await settle(page); await save(page); await toast(page, '已更新'); await tap(page, 'go:income'); await tap(page, 'go:records'); let now = await stored(context);
  check(scope, '借还款出现后多一个标签', (await kinds()).endsWith('校准与负债')); check(scope, '借还款不进净入金', (await text(page, 'main .stats')).includes('本月净入金 +¥10,000')); await tap(page, 'ui:kind:4'); const list = await rows(page); check(scope, '两次卖出分得清', /第 2 笔 · 100 股 × ¥14\.50/.test(list) && /第 1 笔 · 200 股 × ¥13\.80/.test(list) && (await text(page, '.flowSum')) === '3 笔 · 现金合计 −¥790', `${await text(page, '.flowSum')} ${list}`);
  const legs = now.revisions.filter((item) => item.leg); await tap(page, `sheet:ipoLeg:ipo_1|${legs[0].leg}`); check(scope, '第一笔的详情', /第 1 笔，共 2 笔.*200 股.*¥13\.80.*剩余 300 股/.test(await layerText(page)), await layerText(page)); await tap(page, `form:open:ipo:edit:ipo_1:${legs[0].leg}`); check(scope, '更正带出的是第一笔', (await values(page)).shares === '200', JSON.stringify(await values(page)));
  await fill(page, { price: '13.9' }); await save(page); await toast(page, '已更正'); await wait(200); check(scope, '更正完回到打新标签，只改了那一笔', await routeOf(page) === 'records' && /200 股 × ¥13\.90/.test(await rows(page)) && /100 股 × ¥14\.50/.test(await rows(page)), await rows(page));
  await tap(page, 'ui:kind:5'); const loan = now.revisions.at(-1).id; await tap(page, `sheet:debt:${loan}`); await tap(page, `form:open:cash:liability:${loan}`); check(scope, '归还带出原来的内容', JSON.stringify(await values(page)) === JSON.stringify({ date: '2026-08-18', amountCny: '8500', cash: 'move', note: '' }), JSON.stringify(await values(page)));
  const cash = (await stored(context)).cash; await fill(page, { amountCny: '8000' }); const shown = await calc(page); await save(page); await toast(page, '已更正'); await wait(200); now = await stored(context); check(scope, '归还就地改，负债和现金一起变', now.liability === 8000 && Math.abs(now.cash - cash + 500) < 0.005 && shown.includes('−¥500.00'), `${now.liability} ${now.cash - cash} ${shown}`);
  await tap(page, `sheet:debt:${loan}`); await tap(page, `form:open:cash:liability:${loan}`); await tap(page, 'form:remove'); await toast(page, '已删除'); await wait(200); now = await stored(context); check(scope, '删掉归还，两头都退回', now.liability === 10000 && Math.abs(now.cash - cash - 1500) < 0.005 && !(await flowKeys(page)).some((item) => item.startsWith('sheet:debt')), `${now.liability} ${now.cash - cash}`); await page.evaluate(() => document.querySelector('.toast button').click()); await toast(page, '已撤销'); check(scope, '撤销以后只回来一行', (await flowKeys(page)).filter((item) => item.startsWith('sheet:debt')).length === 1); clean(scope, page); await context.close();
}
/* 筛选、记住位置、带着条件进来、清除后恢复 */
async function finding(browser) {
  const scope = '查找一笔'; const context = await environment(browser); const page = await openPage(context, { hash: 'records' }); const label = () => text(page, '.accentLabel'); const all = (await flowKeys(page)).length;
  await choose(page, { month: '2026-08', who: YANGTZE }); check(scope, '按月份和公司', await label() === '2026 年 8 月 长江电力 × 清除' && (await flowKeys(page)).length === 1, `${await label()} ${await flowKeys(page)}`);
  check(scope, '写明笔数和合计', await text(page, '.flowSum') === '1 笔 · 现金合计 +¥11,920', await text(page, '.flowSum')); const [first] = await flowKeys(page); await tap(page, first); await tapFirst(page, 'edit:trade:'); await tap(page, 'back'); await wait(200); check(scope, '看完详情和更正页再回来，条件还在', (await label()).includes('长江电力'));
  await tap(page, 'go:holdings'); await tap(page, 'company:600036.SH'); await tap(page, 'ui:tab:2'); await tap(page, 'records:who=600036.SH'); check(scope, '从公司档案带着公司来', (await label()).startsWith('招商银行') && !(await label()).includes('8 月'), await label()); check(scope, '只有这家公司的', (await rows(page)).includes('招商银行') && !(await rows(page)).includes('长江电力'));
  await tap(page, 'filter:clear'); check(scope, '清除后恢复原来的筛选', await label() === '2026 年 8 月 长江电力 × 清除', await label()); await tap(page, 'back'); await wait(200); check(scope, '返回还在那家公司', await routeOf(page) === 'company'); await tap(page, 'go:income'); await tap(page, 'go:records'); check(scope, '再进来还是原来的筛选', (await label()).includes('长江电力')); await tap(page, 'filter:clear'); check(scope, '一点就全部显示', (await flowKeys(page)).length === all && !(await label()));
  await choose(page, { month: '2025' }); check(scope, '一整年', (await label()).startsWith('2025 年') && (await flowKeys(page)).length === 7, `${await label()} ${(await flowKeys(page)).length}`); await tap(page, 'ui:kind:3'); check(scope, '没有的说清楚', (await text(page, 'main .blank')).includes('没有符合条件的记录')); await tap(page, 'sheet:recordFilter'); await tap(page, 'filter:clear'); await wait(200); check(scope, '弹层里也能清除，标签不动', !(await label()) && !(await page.$('.layer[open]')) && (await rows(page)).includes('股息')); await tap(page, 'ui:kind:0');
  await page.evaluate(() => scrollTo(0, 500)); await wait(150); const y = await page.evaluate(() => scrollY); await tap(page, (await flowKeys(page))[9]); await tap(page, 'close'); await wait(250); check(scope, '关掉详情还在原处', Math.abs(await page.evaluate(() => scrollY) - y) <= 2); await tap(page, 'go:home'); await tap(page, 'go:income'); await tap(page, 'go:records'); await wait(200); check(scope, '翻到别的页再回来还在原处', Math.abs(await page.evaluate(() => scrollY) - y) <= 2, `${y} → ${await page.evaluate(() => scrollY)}`);
  await tap(page, 'mask'); check(scope, '隐藏金额后不露数字', !/¥|\d,\d{3}|\d+ 股/.test(await text(page, 'main')), (await text(page, 'main')).slice(0, 200)); await tap(page, 'mask'); clean(scope, page);
  const year = await openPage(context, { hash: 'annual' }); await tap(year, 'records:month=2026'); check(scope, '从年度回顾带着年份来', (await text(year, '.accentLabel')).startsWith('2026 年 ×'), await text(year, '.accentLabel')); clean(scope, year); await context.close();
}
/* 每一类在页面上删掉，刷新、换一个标签页都不回来 */
async function removing(browser) {
  const scope = '删除不复活'; const cases = { 买卖: [1, 'edit:trade:', 'form:remove'], 出入金: [2, 'edit:cash:', 'form:remove'], 股息: [3, 'sheet:receipt:', ''], 打新: [4, 'form:open:ipo:edit:', 'form:remove'] };
  await Promise.all(Object.entries(cases).map(async ([name, [kind, edit, button]]) => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'records' }); await tap(page, `ui:kind:${kind}`); const before = await flowKeys(page); const target = before[0]; await tap(page, target); await tapFirst(page, edit); if (button) await tap(page, button); else await page.evaluate(() => document.querySelector('.layer [data-do=remove]').click()); await toast(page, '已删除'); await wait(300);
    const left = before.slice(1); check(scope, `${name} 删掉这一行，别的不动，仍在流水`, await routeOf(page) === 'records' && JSON.stringify(await flowKeys(page)) === JSON.stringify(left), `${target} → ${await flowKeys(page)}`); const cash = (await stored(context)).cash;
    for (let turn = 0; turn < 2; turn += 1) { await page.reload(); await ready(page); await tap(page, `ui:kind:${kind}`); check(scope, `${name} 第 ${turn + 1} 次刷新后没有回来`, JSON.stringify(await flowKeys(page)) === JSON.stringify(left)); } const other = await openPage(context, { hash: 'records' }); await tap(other, `ui:kind:${kind}`); check(scope, `${name} 另一个标签页也没有`, JSON.stringify(await flowKeys(other)) === JSON.stringify(left)); check(scope, `${name} 现金没有再变`, (await stored(context)).cash === cash); clean(scope, page); clean(scope, other); await context.close();
  }));
}
/* 复验 F3-01 至 F3-04：在页面上照原步骤走 */
async function reviewed(browser) {
  const scope = '流水整改'; const money = async (context) => { const { cash, liability } = await stored(context); return [cash, liability]; }; const is = (left, right) => JSON.stringify(left) === JSON.stringify(right); const go = async (page, hash) => { await page.goto(`${origin}/v3.html?sample=normal#${hash}`); await page.reload(); await ready(page); await wait(150); }; const press = (page) => page.evaluate(() => document.querySelector('.toast button').click());
  const again = async (way) => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '8500' }); if (way === 'move') { await page.select('[name=cash]', 'move'); await settle(page); } await save(page); await toast(page, '已更新'); const { id } = (await stored(context)).revisions.at(-1); const had = await money(context);
    for (let turn = 1; turn <= 3; turn += 1) {
      await go(page, 'records'); await tap(page, `sheet:debt:${id}`); await tap(page, `form:open:cash:liability:${id}`); await page.evaluate(() => { const node = document.querySelector('[data-a="form:remove"]'); node.click(); node.click(); }); await toast(page, '已删除'); await wait(250);
      check(scope, `${way} 第 ${turn} 次删除，现金和负债复原`, is(await money(context), [30420.6, 10000]) && (await stored(context)).revisions.length === turn * 2, JSON.stringify(await money(context))); if (turn < 3) { await press(page); await toast(page, '已撤销'); await wait(200); check(scope, `${way} 第 ${turn} 次撤销，原样回来`, is(await money(context), had)); }
    }
    await go(page, 'records'); check(scope, `${way} 重开后没有回来`, !(await flowKeys(page)).some((key) => key.startsWith('sheet:debt'))); clean(scope, page); await context.close();
  };
  const source = async () => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); await tap(page, 'form:open:ipo'); for (const price of ['13', '14']) { await tap(page, 'form:swap:ipo:sell'); await fill(page, { shares: '100', price }); await save(page); await toast(page, '已记下'); await wait(250); }
    const [one, two] = (await stored(context)).revisions; const link = async (id) => { await go(page, 'revisions'); await tap(page, `sheet:revision:${id}`); return page.evaluate(() => [...document.querySelectorAll('.layer[open] [data-a]')].find((node) => node.innerText.includes('查看这笔记录'))?.dataset.a || ''); }; const to = ({ leg }) => `sheet:ipoLeg:ipo_1|${leg}`;
    await go(page, 'records'); await tap(page, to(two)); await tap(page, `form:open:ipo:edit:ipo_1:${two.leg}`); await tap(page, 'form:remove'); await toast(page, '已删除'); await wait(200); const gone = (await stored(context)).revisions.at(-1);
    check(scope, '删掉的卖出不再给原记录入口', await link(gone.id) === '' && await link(two.id) === ''); check(scope, '另一笔照常', await link(one.id) === to(one)); await link(gone.id); await tapFirst(page, `undo:${gone.id}`); await toast(page, '已撤销'); await wait(200); check(scope, '撤销后又指向第二笔', await link(gone.id) === to(two)); await tap(page, to(two)); check(scope, '打开的就是第二笔卖出', /打新卖出.*第 2 笔，共 2 笔.*¥14\.00/.test(await layerText(page)), await layerText(page)); clean(scope, page); await context.close();
  };
  const settled = async () => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); const same = '净资产不受影响'; await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '8500' }); await save(page); await toast(page, '已更新'); const { id } = (await stored(context)).revisions.at(-1); const edit = async () => { await go(page, 'records'); await tap(page, `sheet:debt:${id}`); await tap(page, `form:open:cash:liability:${id}`); }; const pick = async (way) => { await page.select('[name=cash]', way); await wait(260); return calc(page); };
    await edit(); let shown = await pick('move'); check(scope, '没校准过：现金照减，不说净资产不受影响', shown.includes('−¥1,500.00') && !shown.includes(same), shown); await pick('keep');
    await go(page, 'add'); await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: '20000' }); await save(page); await toast(page, '已校准'); await edit(); shown = await pick('move'); check(scope, '校准后改成归还，写明现金不变和原因', shown.includes('校准现金时已经包含在余额里') && shown.includes('¥20,000.00') && !shown.includes(same), shown);
    await save(page); await toast(page, '已更正'); await wait(200); check(scope, '券商余额保住，流水是归还', is(await money(context), [20000, 8500]) && (await rows(page)).includes('归还'), JSON.stringify(await money(context))); await press(page).catch(() => {}); await wait(500); check(scope, '撤销更正，余额不变', is(await money(context), [20000, 8500])); await edit(); await pick('move'); await save(page); await toast(page, '已更正'); await wait(200); check(scope, '再改一次，余额不变', is(await money(context), [20000, 8500])); clean(scope, page); await context.close();
  };
  await Promise.all([again('move'), again('keep'), source(), settled()]);
}
/* 对平以后的文案，和六种屏幕 */
async function flowSizes(browser) {
  const scope = '流水尺寸'; const even = async () => { const context = await environment(browser); const page = await openPage(context, { hash: 'add' }); await tap(page, 'form:open:cash:calibrate'); const line = () => page.evaluate(() => document.querySelector('.fxNote').innerText.replace(/\s+/g, ' ').trim()); check(scope, '没填时提醒先核对', (await line()).startsWith('先核对最近流水'), await line()); await fill(page, { amountCny: '30,420.60' }); check(scope, '填的和账上一致，改成查看，不提补录', await line() === '查看最近流水', await line()); await fill(page, { amountCny: '30000' }); check(scope, '又填成不一致，提醒回来', (await line()).includes('漏记交易时优先补录原记录'), await line()); clean(scope, page); await context.close(); };
  await Promise.all([even(), ...SCREENS.map(async ([name, width, height]) => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'add', width, height }); await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '8500' }); await page.select('[name=cash]', 'move'); await settle(page); await save(page); await toast(page, '已更新'); await tap(page, 'form:open:ipo'); await tap(page, 'form:swap:ipo:buy'); await fill(page, { name: '一家名字特别特别长的新上市科技股份有限公司', shares: '12345', price: '108.88' }); await save(page); await toast(page, '已记下'); await tap(page, 'go:income'); await tap(page, 'go:records');
    const look = async (where) => { const box = await page.evaluate(() => { const root = document.querySelector('.layer[open]') || document.querySelector('main'); return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...root.querySelectorAll('button, select')].filter((node) => { const { height: tall } = node.getBoundingClientRect(); return tall && tall < 42; }).map((node) => node.outerHTML.slice(0, 80)), out: [...root.querySelectorAll('.row, .kv, .field, .stat')].filter((node) => { const rect = node.getBoundingClientRect(); return rect.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1; }).map((node) => node.outerHTML.slice(0, 80)) }; }); check(scope, `${name} ${where} 不溢出、点得到`, box.wide <= 0 && !box.small.length && !box.out.length, JSON.stringify(box)); };
    await look('全部'); await tap(page, 'ui:kind:5'); check(scope, `${name} 选中的标签看得全`, await page.evaluate(() => { const rect = document.querySelector('main .tabs [aria-pressed="true"]').getBoundingClientRect(); return rect.left >= -1 && rect.right <= innerWidth + 1; })); await tapFirst(page, 'sheet:debt:'); await look('归还详情'); await tap(page, 'close'); await tap(page, 'ui:kind:4'); await tapFirst(page, 'sheet:ipoLeg:'); await look('缴款详情'); await tap(page, 'close'); await tap(page, 'sheet:recordFilter'); await look('筛选'); await tap(page, 'filter:apply'); clean(scope, page); await context.close();
  })]);
}
async function flowShots(browser) {
  const out = 'docs/V3交付/F批/F3截图'; await mkdir(out, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const page = await openPage(context, { scheme, hash: 'records' }); const shot = async (name) => { await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); }); await settle(page); await page.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    await shot('流水'); await tap(page, 'go:add'); await tap(page, 'form:open:ipo'); for (const [shares, price] of [['200', '13.8'], ['100', '14.5']]) { await tap(page, 'form:swap:ipo:sell'); await fill(page, { shares, price }); await save(page); await toast(page, '已记下'); await wait(250); } await tap(page, 'go:add'); await tap(page, 'form:open:cash:liability'); await fill(page, { amountCny: '8500' }); await page.select('[name=cash]', 'move'); await settle(page); await save(page); await toast(page, '已更新');
    await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: '33130.6' }); await shot('校准已对平'); await fill(page, { amountCny: '30000' }); await save(page); await toast(page, '已校准'); await tap(page, 'go:income'); await tap(page, 'go:records'); await shot('流水-各类'); await tap(page, 'ui:kind:4'); await shot('打新'); await tapFirst(page, 'sheet:ipoLeg:'); await shot('打新卖出详情'); await tap(page, 'close'); await tap(page, 'ui:kind:5'); await shot('校准与负债'); await tapFirst(page, 'sheet:debt:'); await shot('归还详情'); await tap(page, 'close'); await tapFirst(page, 'sheet:calibration:'); await shot('校准详情'); await tap(page, 'close'); await tap(page, 'ui:kind:0'); await tap(page, 'sheet:recordFilter'); await shot('筛选'); await page.select('.layer [name=who]', YANGTZE); await tap(page, 'filter:apply'); await wait(200); await shot('只看一家公司'); await context.close();
  }));
}

/* ── G1 ── 历程、某一年、月度复盘；数字与合成样本的手算一致，记账以后跟着变，账本不因为看页面而改动 */
async function earning(browser) {
  const scope = '收益'; const context = await environment(browser); const page = await openPage(context, { hash: 'income' }); const body = () => text(page, 'main'); let shown = await body();
  check(scope, '先看到年化、累计和起止', ['+10.61%', '2024 年初至 8 月 18 日', '+30.37%', '+¥72,421', '¥24,740'].every((part) => shown.replace(/ (?=\.)/g, '').includes(part)), shown); check(scope, '三个年份都在', ['+¥32,700 +10.34%', '+¥24,200 +10.02%', '+¥15,520.60 +7.39%', '今年至今'].every((part) => shown.includes(part)), shown);
  await tap(page, 'annual:2025'); check(scope, '点年份看那一年', (await text(page, '.apphead')).includes('2025 年回顾') && (await hero(page)).includes('24,200'), await hero(page)); await page.evaluate(() => history.back()); await settle(page); check(scope, '返回还在历程', await routeOf(page) === 'income');
  await tap(page, 'annual:2026'); await tap(page, 'ui:tab:2'); shown = await body(); check(scope, '归因与公司贡献', ['实收股息 +¥7,440', '股价变化 +¥25,260', '+¥6,356'].every((part) => shown.includes(part)), shown); await tap(page, 'toggle:all');
  const parts = await page.evaluate(() => { const number = (node) => Number(node.innerText.replace(/[¥,+\s]/g, '').replace('−', '-')); const own = [...document.querySelectorAll('main .rule')]; return [number(document.querySelector('.hero .money')), [...document.querySelectorAll('.source .coverHead b')].reduce((sum, node) => sum + number(node), 0), [...own.find((node) => node.innerText.startsWith('公司贡献')).querySelectorAll('.row .end b')].reduce((sum, node) => sum + number(node), 0)]; }); check(scope, '屏幕上的各项相加、各家相加，都等于总额', parts.every((value) => Math.abs(value - 32700) < 0.01), parts);
  await tapFirst(page, 'company:600900.SH'); check(scope, '点公司进档案', await routeOf(page) === 'company'); await page.evaluate(() => history.back()); await settle(page); check(scope, '回来还展开着', (await body()).includes('收起')); await tap(page, 'ui:tab:0'); await tap(page, 'records:month=2026'); check(scope, '进到这一年的流水', await routeOf(page) === 'records'); await page.evaluate(() => history.back()); await settle(page);
  await tap(page, 'ui:tab:2'); await tap(page, 'sheet:yearInfo:2026'); check(scope, '怎么算的写明来源', (await layerText(page)).includes('手填的年末数') && (await layerText(page)).includes('按每次估值连乘')); await tap(page, 'close');
  await tap(page, 'go:income'); await tap(page, 'ui:tab:1'); await tap(page, 'ui:span:2'); check(scope, '选二月', (await body()).includes('2 月收益 −¥3,100')); await tap(page, 'records:month=2026-02'); check(scope, '进到那个月的流水', await routeOf(page) === 'records'); await page.evaluate(() => history.back()); await settle(page); check(scope, '回来还是二月', (await body()).includes('2 月收益'));
  check(scope, '看了一圈，账本没有动', (await stored(context)).head === 0);
  // 存进一笔钱：总资产变，收益不变
  await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '50000' }); await save(page); await toast(page, '已记下'); await tap(page, 'go:income'); shown = await body(); check(scope, '入金以后收益不变，净入金变了', shown.replace(/ (?=\.)/g, '').includes('32,700.00') && shown.includes('+¥90,000'), shown);
  await tap(page, 'go:add'); await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: '90000' }); await save(page); await toast(page, '已校准'); await tap(page, 'go:income'); shown = await body(); check(scope, '校准以后收益也不变', shown.replace(/ (?=\.)/g, '').includes('32,700.00'), shown);
  clean(scope, page); await context.close();
}
/* 指数停在 6 月 30 日没再更新。数是虚构的 */
const STOPPED = `(() => { const body = JSON.stringify({ kind: 'total-return', currency: 'CNY', dates: ['2023-12-29', '2024-12-31', '2025-12-31', '2026-06-30'], index: [100, 110, 121, 127.05] }); const real = window.fetch; window.fetch = (url, ...rest) => { const path = String(url?.url || url); return path.includes('benchmark') ? Promise.resolve(new Response(body)) : /market|price-history/.test(path) ? Promise.resolve(new Response('', { status: 503 })) : real(url, ...rest); }; })()`;
async function stoppedPage(browser, options = {}) {
  const context = await environment(browser); const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, value) => localStorage.setItem(key, value), STORAGE_KEY, RAW); await plant.close();
  const page = await openPage(context, { query: '', hash: 'income', before: STOPPED, ...options }); await tap(page, 'compare'); await page.waitForFunction(() => document.querySelector('main').innerText.includes('个百分点'), { timeout: 8000, polling: 100 }); return { context, page };
}
/* 对比开关：默认关，选过就记住；数据断了用上次的；关掉不留空；清掉试记不影响偏好 */
async function comparing(browser, name, day) {
  const scope = `标普对比·${name}`; const body = (page) => text(page, 'main'); const on = (page) => page.evaluate(() => document.querySelector('[data-a="compare"]')?.getAttribute('aria-checked') || '');
  const kept = async () => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'income', day }); const before = await body(page); check(scope, '默认关着，也不提标普的数', await on(page) === 'false' && !before.includes('个百分点')); const tall = await page.evaluate(() => document.querySelector('main').scrollHeight);
    await tap(page, 'compare'); let shown = await body(page); check(scope, '打开后给出双方年化和差多少', ['组合 +10.61%', '标普 500 +8.78%', '领先 1.83 个百分点', '标普 500 +4.03%'].every((part) => shown.includes(part)), shown); check(scope, '个人的数一个没变', ['+30.37%', '+¥72,421', '+¥24,200 +10.02%'].every((part) => shown.includes(part)));
    await settle(page); await page.reload(); await ready(page); await wait(200); check(scope, '重开还记得', await on(page) === 'true' && (await body(page)).includes('个百分点')); check(scope, '没有写进账本', (await stored(context)).head === 0);
    await tap(page, 'annual:2025'); check(scope, '年度详情跟着', (await body(page)).includes('领先 5.99 个百分点'), await body(page)); await page.evaluate(() => history.back()); await settle(page); await tap(page, 'compare'); shown = await body(page); check(scope, '关掉恢复原样，不留空位', shown === before && await page.evaluate(() => document.querySelector('main').scrollHeight) === tall); await page.reload(); await ready(page); check(scope, '关掉也记得', await on(page) === 'false'); clean(scope, page); await context.close();
  };
  /* 本机账本用随包的真实指数。第二次打开时两份历史数据都断了 */
  const offline = async () => {
    const context = await environment(browser); const plant = await context.newPage(); await plant.goto(`${origin}/config.json`); await plant.evaluate((key, value) => localStorage.setItem(key, value), STORAGE_KEY, RAW); await plant.close();
    const cut = (names) => `(() => { const real = window.fetch; window.fetch = (url, ...rest) => (${JSON.stringify(names)}.some((name) => String(url?.url || url).includes(name)) ? Promise.resolve(new Response('', { status: 503 })) : real(url, ...rest)); })()`;
    const never = await openPage(context, { query: '', hash: 'income', day, before: cut(['benchmark', 'price-history', 'market']) }); await tap(never, 'compare'); let shown = await body(never); check(scope, '从来没取到过：个人收益照常，只说一句', shown.includes('指数数据还没取到') && shown.includes('记录以来年化') && shown.includes('+¥24,200'), shown); await never.close();
    const first = await openPage(context, { query: '', hash: 'income', day, before: cut(['market']) }); await first.waitForFunction(() => document.querySelector('main').innerText.includes('个百分点'), { timeout: 8000, polling: 100 }); check(scope, '联网后自己补上，偏好还在', await on(first) === 'true'); const seen = await body(first); await wait(300); await first.close();
    const second = await openPage(context, { query: '', hash: 'income', day, before: cut(['benchmark', 'price-history', 'market']) }); shown = await body(second); check(scope, '再断网用上次留下的，数一样', shown === seen, shown); await second.close(); await context.close();
  };
  /* 指数停更：双方退到同一天比，全年那一行的数和横条不变。
     年末 2026 年还是今年，日期不写年份；元旦它成了去年，截止日要写明是哪一年 */
  const said = {
    年末: { closed: '6 月 30 日', other: '2026 年 6 月 30 日', row: '2026 年 今年至今 ', hero: '今年至今账面收益' },
    元旦: { closed: '2026 年 6 月 30 日', other: '今年至今', row: '2026 年 截至 8 月 17 日 ', hero: '截至 8 月 17 日账面收益' }
  }[name];
  const stopped = async () => {
    const { context, page } = await stoppedPage(browser, { day }); const row = await text(page, '.yearRow'); const versus = await text(page, '.versus'); const whole = await body(page);
    // 1.2705 开 (2 + 181 ÷ 365) 次方
    check(scope, '指数停更：双方都算到 6 月 30 日', versus.includes('标普 500 +10.07%') && versus.includes(`双方都从 2024 年初算到 ${said.closed}。`) && versus.endsWith(`截至 ${said.closed}`), versus); check(scope, '2026 年那一行仍是全年的数，另写同期', row.startsWith(`${said.row}+¥33,964 +10.72%`) && row.includes(` 截至 ${said.closed} 组合 +6.85% 标普 500 +5.00%`), row); check(scope, '没有混用另一天的写法', !whole.includes(said.other), whole); check(scope, '同期的指数不画进全年的横条', await page.evaluate(() => !document.querySelector('.yearRow').querySelector('.index')));
    check(scope, '往年照常', whole.includes('标普 500 +10.00%'), whole); await tap(page, 'annual:2026'); const detail = await text(page, '.versus'); check(scope, '详情按同期比，写明累计', /同期累计/.test(detail) && detail.includes('标普 500 +5.00%') && detail.includes(`双方都从 2026 年初算到 ${said.closed}。`), detail); check(scope, '详情写明算到哪天', (await text(page, '.hero')).startsWith(said.hero), await text(page, '.hero')); clean(scope, page); await context.close();
  };
  await Promise.all([kept(), offline(), stopped()]);
}
comparing.scope = (name) => `标普对比·${name}`;
async function earningSizes(browser) {
  const scope = '收益尺寸'; const look = async (page, name, where) => { const box = await page.evaluate(() => { const root = document.querySelector('.layer[open]') || document.querySelector('main'); const out = (node) => { const rect = node.getBoundingClientRect(); return rect.width && (rect.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1); }; return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...root.querySelectorAll('button')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 42; }).map((node) => node.outerHTML.slice(0, 80)), cut: [...root.querySelectorAll('.stat, .yearRow, .yearTop, .kv, .row, .source, .coverHead, .hero')].filter(out).map((node) => node.outerHTML.slice(0, 90)) }; }); check(scope, `${name} ${where} 不溢出、点得准`, box.wide <= 0 && !box.small.length && !box.cut.length, JSON.stringify(box)); };
  await Promise.all(SCREENS.map(async ([name, width, height]) => {
    const context = await environment(browser); const page = await openPage(context, { hash: 'income', width, height }); await look(page, name, '历年'); await tap(page, 'compare'); await look(page, name, '对比'); await tap(page, 'sheet:yearInfo:life'); await look(page, name, '怎么算的'); await tap(page, 'close'); await tap(page, 'ui:tab:1'); await look(page, name, '月度');
    await tap(page, 'go:annual'); await look(page, name, '摘要'); await tap(page, 'ui:tab:3'); await look(page, name, '交易'); await tap(page, 'ui:tab:2'); await look(page, name, '归因'); await tap(page, 'toggle:all'); await look(page, name, '全部公司'); await tap(page, 'sheet:yearInfo:2026'); await look(page, name, '这一年怎么算的'); await tap(page, 'close'); await tap(page, 'ui:tab:1'); await look(page, name, '持仓'); await page.close(); await context.close();
    const late = await stoppedPage(browser, { width, height }); await look(late.page, name, '指数停更'); await late.context.close();
  }));
  const context = await environment(browser); const page = await openPage(context, { hash: 'income' }); await tap(page, 'compare'); await tap(page, 'mask'); const leaks = async () => page.evaluate(() => { const root = document.querySelector('.layer[open]') || document.querySelector('main'); return /¥|\d%|\d,\d{3}|领先|落后/.test(root.innerText + [...root.querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label')).join()) || Boolean(root.querySelector('.up, .down, .rise, .fall, .rail, .gainPlot')); });
  check(scope, '隐藏时历年不露', !(await leaks())); await tap(page, 'sheet:yearInfo:life'); check(scope, '隐藏时怎么算的不露', !(await leaks())); await tap(page, 'close'); await tap(page, 'ui:tab:1'); check(scope, '隐藏时月度不露', !(await leaks())); await tap(page, 'go:annual'); check(scope, '隐藏时摘要不露', !(await leaks())); await tap(page, 'ui:tab:3'); check(scope, '隐藏时交易不露', !(await leaks())); await tap(page, 'ui:tab:2'); await tap(page, 'toggle:all'); check(scope, '隐藏时归因不露', !(await leaks())); await tap(page, 'ui:tab:1'); check(scope, '隐藏时持仓不露', !(await leaks())); clean(scope, page); await context.close();
}
async function earningShots(browser) {
  const out = 'docs/V3交付/G批/G1截图'; await mkdir(out, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const page = await openPage(context, { scheme, hash: 'income' }); const shot = async (name) => { await page.evaluate(() => { document.activeElement?.blur(); }); await settle(page); await page.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    await shot('历年收益'); await tap(page, 'compare'); await shot('对比标普500'); await tap(page, 'sheet:yearInfo:life'); await shot('怎么算的'); await tap(page, 'close'); await tap(page, 'ui:tab:1'); await shot('月度复盘'); await tap(page, 'go:annual'); await tap(page, 'ui:tab:2'); await shot('年度归因'); await page.evaluate(() => scrollTo(0, 520)); await shot('公司贡献'); await page.evaluate(() => scrollTo(0, 0)); await tap(page, 'ui:tab:1'); await shot('年度持仓'); await context.close();
    const late = await stoppedPage(browser, { scheme }); await settle(late.page); await late.page.screenshot({ path: `${out}/指数停更-${scheme === 'light' ? '浅' : '深'}.png` }); await late.context.close();
  }));
}

/* G2：补录、更正、清空、删除一年的合计数。看数据库里写成什么，别的内容一个字都不能变 */
async function yearly(browser) {
  const scope = '年度回填'; const context = await environment(browser); const page = await openPage(context, { hash: 'income' }); const body = () => text(page, 'main'); const row = (now, year) => now.whole.yearlyManual.find((item) => item.year === year);
  const rest = ({ whole }) => JSON.stringify({ ...whole, yearlyManual: 0, revisions: 0, ledgerInfo: 0 });
  await tap(page, 'form:open:yearly'); check(scope, '默认给最近一个算不出收益的年份', (await values(page)).year === '2023'); await fill(page, { startNet: '160,000', inflow: '36000', dividend: '5800', basis: '券商年度结单' });
  let shown = await text(page, '.calculated'); check(scope, '边填边算', ['年度净变化 +¥50,000', '扣除净入金后收益 +¥14,000', '收益率 +8.75%', '+10.61% → +10.09%'].every((part) => shown.includes(part)), shown); check(scope, '试算时没有写进账本', (await stored(context)).head === 0);
  await page.reload(); await ready(page); check(scope, '填到一半刷新，还在', (await values(page)).startNet === '160,000' && (await values(page)).basis === '券商年度结单');
  await save(page); await toast(page, '已更正 · 2023 年回填'); check(scope, '一步存好，没有确认弹窗，回到历程', await routeOf(page) === 'income' && !(await page.$('.layer[open]'))); shown = (await body()).replace(/ (?=\.)/g, ''); check(scope, '年化和逐年马上重算', shown.includes('+10.09%') && shown.includes('2023 年 +¥14,000 +8.75%'), shown);
  let now = await stored(context); const first = rest(now); check(scope, '期初写成上一年的年末数', row(now, 2022)?.yearEndNetCny === 160000 && row(now, 2023).netInflowCny === 36000 && row(now, 2023).basis === '券商年度结单'); check(scope, '没有多出快照', now.whole.dailySnapshots.every((item) => item.date.startsWith('2025') || item.date.startsWith('2026')));
  await tap(page, `undo:${now.revisions.at(-1).id}`); await toast(page, '已撤销'); now = await stored(context); check(scope, '撤销后两年都回到原样', !row(now, 2022) && row(now, 2023).netInflowCny === null && row(now, 2023).yearEndNetCny === 210000); check(scope, '别的内容一个字没变', rest(now) === first);
  await tap(page, `undo:${now.revisions.at(-1).id}`).catch(() => {}); now = await stored(context);
  // 换年份：填到一半的跟过去；正负号按钮；0 就是 0
  await tap(page, 'go:income'); await tap(page, 'form:open:yearly'); if ((await values(page)).year !== '2021') { await page.select('form [name=year]', '2021'); await settle(page); } await fill(page, { endNet: '700', startNet: '1000', inflow: '500' }); await page.select('form [name=year]', '2020'); await settle(page); check(scope, '换年份，填到一半的跟过去', (await values(page)).startNet === '1000' && (await values(page)).year === '2020', JSON.stringify(await values(page)));
  await tap(page, 'form:sign:inflow'); check(scope, '正负号按钮', (await values(page)).inflow === '-500'); check(scope, '换了符号就重算', (await text(page, '.calculated')).includes('+¥200')); await fill(page, { dividend: '0' }); await save(page); await toast(page, '已记下 · 2020 年回填'); now = await stored(context); check(scope, '0 存成 0，没填的是空', row(now, 2020).dividendCny === 0 && row(now, 2020).netInflowCny === -500 && row(now, 2020).capitalReturnCny === null, JSON.stringify(row(now, 2020)));
  // 更正与清空，删除与恢复
  await tap(page, 'annual:2025'); await tap(page, 'form:open:yearly:2025'); check(scope, '更正时带出原来的数', (await values(page)).gain === '24200' && (await values(page)).inflow === '30000'); await fill(page, { gain: '' }); await save(page); await toast(page, '已更正'); now = await stored(context); check(scope, '清空一项，其余留着', row(now, 2025).capitalReturnCny === null && row(now, 2025).dividendCny === 10000); check(scope, '回到年度页，改用推算', await routeOf(page) === 'annual' && (await hero(page)).includes('24,200'));
  await tap(page, 'sheet:yearInfo:2025').catch(async () => { await tap(page, 'ui:tab:2'); await tap(page, 'sheet:yearInfo:2025'); }); check(scope, '来源写明是推算', (await layerText(page)).includes('净资产与流水推算')); await tap(page, 'close');
  await tap(page, 'ui:tab:0'); await tap(page, 'form:open:yearly:2025'); await tap(page, 'form:remove'); await toast(page, '已删除'); now = await stored(context); check(scope, '删掉这一年', !row(now, 2025)); await tap(page, `undo:${now.revisions.at(-1).id}`); await toast(page, '已撤销'); now = await stored(context); check(scope, '撤销删除，回到删之前', row(now, 2025)?.dividendCny === 10000 && row(now, 2025).capitalReturnCny === null);
  await page.reload(); await ready(page); await tap(page, 'go:income'); await tap(page, 'go:records'); await tap(page, 'go:revisions'); check(scope, '修订历史里查得到', (await body()).includes('更正 · 2025 年回填') && (await body()).includes('2020 年回填'), await body());
  // 连点只记一次
  await tap(page, 'go:income'); await tap(page, 'form:open:yearly'); await page.select('form [name=year]', '2019'); await settle(page); await fill(page, { rate: '6' }); const count_ = (await stored(context)).revisions.length; await page.evaluate(() => { const button = document.querySelector('form .primary'); for (let turn = 0; turn < 8; turn += 1) button.click(); }); await toast(page, '2019 年回填'); await wait(300); now = await stored(context); check(scope, '连点只记一次', now.revisions.length === count_ + 1 && row(now, 2019).capitalReturnRate === 0.06); check(scope, '从头到尾别的内容没变', rest(now) === first); clean(scope, page); await context.close();
}

/* G2：分享图。拿真正交给系统的那个文件来看：字节、文件名、有没有发请求 */
const CATCH = `(() => { window.shared = []; window.stop = false; navigator.canShare = () => true; navigator.share = async ({ files, ...more }) => { if (window.stop) throw new DOMException('取消', 'AbortError'); const bytes = new Uint8Array(await files[0].arrayBuffer()); window.shared.push({ name: files[0].name, type: files[0].type, more: Object.keys(more), bytes: [...bytes].map((one) => String.fromCharCode(one)).join('') }); }; })()`;
const sized = (raw) => { const bytes = Buffer.from(raw, 'latin1'); const chunks = []; for (let at = 8; at < bytes.length;) { const length = bytes.readUInt32BE(at); chunks.push(bytes.toString('latin1', at + 4, at + 8)); at += 12 + length; } return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), chunks: [...new Set(chunks)] }; };
async function poster(browser) {
  const scope = '分享图'; const context = await environment(browser); const page = await openPage(context, { hash: 'income', before: CATCH }); const ready_ = () => page.waitForFunction(() => document.querySelector('.layer[open] .send') && !document.querySelector('.layer[open] .send').disabled, { polling: 50 });
  const grab = async () => { const have = await page.evaluate(() => window.shared.length); await tap(page, 'sheet:proof'); await ready_(); await page.click('.layer[open] .send'); await page.waitForFunction((size) => window.shared.length > size, { polling: 50 }, have); await settle(page); return page.evaluate(() => window.shared.at(-1)); };
  await tap(page, 'annual:2026'); const asked = []; page.on('request', (request) => { if (!request.url().startsWith('blob:') && !request.url().startsWith('data:')) asked.push(request.url()); });
  await tap(page, 'share:2026'); check(scope, '默认遮住金额', !/¥/.test(await text(page, 'main')) && (await text(page, '.poster')).includes('+10.34%'), await text(page, '.poster'));
  const masked = await grab(); const shape = sized(masked.bytes); check(scope, 'PNG，1080 × 1350', masked.type === 'image/png' && shape.width === 1080 && shape.height === 1350, JSON.stringify(shape)); check(scope, '文件里没有附带文字、时间和位置', shape.chunks.every((name) => ['IHDR', 'sRGB', 'gAMA', 'pHYs', 'IDAT', 'IEND', 'iCCP', 'cICP'].includes(name)), shape.chunks); check(scope, '文件名只有年份，也没附带文字', masked.name === '波普账本-2026年回顾.png' && masked.more.length === 0, masked.name);
  check(scope, '分享后弹层关上', !(await page.$('.layer[open]')));
  await tap(page, 'toggle:reveal'); check(scope, '打开后才有金额', (await text(page, '.poster')).includes('+¥32,700')); const open = await grab(); check(scope, '图也不一样', open.bytes !== masked.bytes); await tap(page, 'toggle:reveal'); check(scope, '关上又回到原来那张', (await grab()).bytes === masked.bytes);
  // 在系统面板里取消
  await page.evaluate(() => { window.stop = true; }); await tap(page, 'sheet:proof'); await ready_(); await page.click('.layer[open] .send'); await settle(page); check(scope, '取消：不提示、不发送、还能再点', !(await text(page, '.toast')) && !(await text(page, '.layer .formNote')) && await page.evaluate(() => !document.querySelector('.send').disabled)); await page.evaluate(() => { window.stop = false; }); await tap(page, 'close');
  // 全局隐藏：收益率和柱子也遮住
  await tap(page, 'toggle:reveal'); await tap(page, 'mask'); check(scope, '隐藏金额时收益率也遮住', !/[¥%]|\d,\d/.test(await text(page, 'main')) && await page.evaluate(() => new Set([...document.querySelectorAll('.posterBars i')].map((node) => node.style.height)).size) === 1); const hidden = await grab(); check(scope, '遮住的图与前两张都不同', hidden.bytes !== masked.bytes && hidden.bytes !== open.bytes); await tap(page, 'mask');
  check(scope, '全程没有发出请求', !asked.length, asked.join()); check(scope, '账本没有动', (await stored(context)).head === 0);
  // 存进 5 万：金额变了，收益率没变，遮住的图一个字节都不变
  await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: '50000' }); await save(page); await toast(page, '已记下'); await tap(page, 'go:income'); await tap(page, 'annual:2026'); await tap(page, 'share:2026'); check(scope, '净资产变了，遮住的图一个字节都不变', (await grab()).bytes === masked.bytes);
  // 收益改成负的，全局隐藏的图也不变
  await tap(page, 'go:income'); await tap(page, 'annual:2026'); await tap(page, 'form:open:yearly:2026'); await fill(page, { gain: '-9999' }); await save(page); await toast(page, '回填'); await tap(page, 'share:2026'); await tap(page, 'mask'); check(scope, '赚变成亏，全部隐藏的图也一个字节都不变', (await grab()).bytes === hidden.bytes); await tap(page, 'mask'); check(scope, '有亏的柱子画在零线下面', await page.evaluate(() => Boolean(document.querySelector('.posterBars .down')))); clean(scope, page); await context.close();
  // 没有分享面板的浏览器存成图片
  const other = await environment(browser); const plain = await openPage(other, { hash: 'income', before: `(() => { Object.defineProperty(navigator, 'share', { value: undefined }); window.saved = []; HTMLAnchorElement.prototype.click = function () { window.saved.push([this.download, this.href.slice(0, 5)]); }; })()` }); await tap(plain, 'annual:2025'); await tap(plain, 'share:2025'); await tap(plain, 'sheet:proof'); await plain.waitForFunction(() => !document.querySelector('.send').disabled, { polling: 50 });
  check(scope, '按钮写的是保存图片', await text(plain, '.send') === '保存图片'); await plain.click('.send'); await toast(plain, '图片已保存'); check(scope, '存成本机文件', JSON.stringify(await plain.evaluate(() => window.saved)) === JSON.stringify([['波普账本-2025年回顾.png', 'blob:']])); clean(scope, plain); await other.close();
}
async function yearlySizes(browser) {
  const scope = '年度尺寸'; const look = async (page, name, where) => { const box = await page.evaluate(() => { const root = document.querySelector('.layer[open]') || document.querySelector('main'); const out = (node) => { const rect = node.getBoundingClientRect(); return rect.width && (rect.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1); }; return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...root.querySelectorAll('button:not(.textBtn), summary, input, select')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 42; }).map((node) => node.outerHTML.slice(0, 80)), cut: [...root.querySelectorAll('.stat, .kv, .row, .monthTile, .poster, .posterNumber, .field, .hero, .calculated .pair')].filter(out).map((node) => node.outerHTML.slice(0, 90)) }; }); check(scope, `${name} ${where} 不溢出、点得准`, box.wide <= 0 && !box.small.length && !box.cut.length, JSON.stringify(box)); };
  await Promise.all(SCREENS.flatMap((screen) => ['light', 'dark'].map((scheme) => [...screen.slice(0, 3), scheme])).map(async ([label, width, height, scheme]) => {
    const name = `${label}${scheme === 'dark' ? '深色' : ''}`; const context = await environment(browser); const page = await openPage(context, { hash: 'income', width, height, scheme }); await tap(page, 'annual:2026'); await look(page, name, '摘要'); await tap(page, 'ui:tab:3'); await look(page, name, '交易'); await tap(page, 'share:2026'); await look(page, name, '分享'); await tap(page, 'toggle:reveal'); await look(page, name, '展示金额'); await tap(page, 'sheet:proof'); await wait(200); await look(page, name, '检查'); await tap(page, 'close');
    await tap(page, 'go:income'); await tap(page, 'form:open:yearly'); await page.evaluate(() => { document.querySelector('.more').open = true; }); await fill(page, { startNet: '16000000.55', endNet: '21000000.66', inflow: '-36000.12', dividend: '580000.99' }); await look(page, name, '回填'); clean(scope, page); await context.close();
  }));
}
async function yearlyShots(browser) {
  const out = 'docs/V3交付/G批/G2截图'; await mkdir(out, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const page = await openPage(context, { scheme, hash: 'income' }); const shot = async (name) => { await page.evaluate(() => { document.activeElement?.blur(); }); await settle(page); await page.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    await tap(page, 'annual:2026'); await shot('年度摘要'); await page.evaluate(() => scrollTo(0, 600)); await shot('年度记录'); await page.evaluate(() => scrollTo(0, 0)); await tap(page, 'ui:tab:3'); await shot('交易复盘'); await tap(page, 'share:2026'); await shot('分享预览'); await tap(page, 'sheet:proof'); await wait(300); await shot('分享前检查'); await tap(page, 'close'); await tap(page, 'mask'); await shot('隐藏金额时分享'); await tap(page, 'mask');
    await tap(page, 'go:income'); await tap(page, 'form:open:yearly'); await fill(page, { startNet: '160000', inflow: '36000', dividend: '5800', basis: '券商年度结单' }); await shot('年度回填'); await page.evaluate(() => scrollTo(0, 900)); await shot('年度回填试算'); await save(page); await toast(page, '已更正'); await shot('存好以后'); await tap(page, 'annual:2023'); await tap(page, 'ui:tab:2'); await tap(page, 'sheet:yearInfo:2023'); await shot('来源'); await tap(page, 'close'); await tap(page, 'go:income'); await tap(page, 'go:records'); await tap(page, 'go:revisions'); await tapFirst(page, 'sheet:revision'); await shot('修订详情'); await context.close();
  }));
}

/* ── G3 新账本 ── */
const OPENING = '600519.SH'; const QUOTES = JSON.parse(await readFile('data/market.json', 'utf8')).quotes; const TEMPLATE = JSON.stringify({ version: 5, holdings: DEFAULT_HOLDINGS.map((item) => ({ ...item, note: '示例独有QX7' })) });
const put = async (page, all) => { await page.evaluate((list) => Object.entries(list).forEach(([name, value]) => { const input = document.querySelector(`form [name="${name}"]`); input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }), all); await wait(220); await settle(page); };
const plant = async (context, raw) => { const page = await context.newPage(); await page.goto(`${origin}/config.json`); await page.evaluate((key, text) => localStorage.setItem(key, text), STORAGE_KEY, raw); const read = () => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY); return { read, page }; };
const adding = async (page, symbol) => { await tap(page, 'sheet:security:opening'); await page.evaluate((word) => { const input = document.querySelector('.layer .search'); input.value = word; input.dispatchEvent(new Event('input', { bubbles: true })); }, symbol.slice(0, 6)); await tap(page, `form:pick:${symbol}`); await settle(page); };
const givenFile = async (page, name, content) => { const path = join(temp, name); await writeFile(path, content); await (await page.$('main input[type=file]')).uploadFile(path); await wait(350); await settle(page); };
const own = (context) => stored(context, 'local'); const home = (page) => text(page, 'main');
async function founding(browser) {
  const scope = '新账本'; const fund = async (page, amount) => { if (await routeOf(page) !== 'add') await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: amount }); await save(page); await toast(page, '已记下'); };
  await Promise.all([
    (async () => { // 空账：没保存以前什么都不写；建好、退出、重开都是空的；第一笔入金
      const context = await environment(browser); let page = await openPage(context, { query: '' }); check(scope, '没有账本时直接是建账入口', /开始记账.*从当前资产开始.*导入已有账本.*看看演示账本/.test(await home(page))); check(scope, '还没建账时什么都没写', (await own(context)).head === 0);
      await tap(page, 'go:setup'); await save(page); await toast(page, '账本建好了'); await page.close(); page = await openPage(context, { query: '' }); let now = await own(context);
      check(scope, '重开后持仓和流水都是空的', now.head > 0 && !now.holdings.length && !now.trades && !now.flows && !now.revisions.length && now.cash === 0); check(scope, '建好的空账显示 0', (await hero(page)).includes('¥0.00') && (await home(page)).includes('记下第一笔后'));
      await fund(page, '1000'); await tap(page, 'go:home'); now = await own(context); check(scope, '第一笔入金后现金和净资产都是 1,000', now.cash === 1000 && (await hero(page)).includes('¥1,000.00'), await hero(page));
      await tap(page, 'go:income'); const income = await home(page); check(scope, '入金不算收益', !/[+]¥1,000/.test(income.replace(/入金[^|]{0,12}[+]¥1,000/g, '')), income.slice(0, 200)); clean(scope, page); await context.close();
    })(),
    (async () => { // 全现金
      const context = await environment(browser); const page = await openPage(context, { query: '', hash: 'setup' }); await put(page, { cash: '12345.67' }); check(scope, '全现金试算', (await text(page, '.calculated')).includes('¥12,345.67')); await save(page); await toast(page, '账本建好了'); const now = await own(context);
      check(scope, '全现金不编入金和买卖', now.cash === 12345.67 && !now.flows && !now.trades && now.liability === 0 && (await hero(page)).includes('¥12,345.67')); clean(scope, page); await context.close();
    })(),
    (async () => { // 没有成本，再补上；没填完刷新还在；填错说清哪一格
      const context = await environment(browser); const page = await openPage(context, { query: '', hash: 'setup' }); const net = (QUOTES[OPENING].price * 100 + 400).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      await adding(page, OPENING); await save(page); await settle(page); check(scope, '没填股数说清是哪一只', (await text(page, 'form .formNote')).includes(`${QUOTES[OPENING].name}：`) && await page.evaluate(() => document.activeElement.name === 'shares:600519.SH'));
      await put(page, { [`shares:${OPENING}`]: '100', cash: '500', debt: '100' }); const tried = await text(page, '.calculated'); check(scope, '没有成本时净资产照算，成本写待补录', tried.includes(`¥${net}`) && tried.includes('待补录'), tried);
      await page.reload(); await ready(page); await settle(page); check(scope, '没填完，刷新后还在', (await values(page))[`shares:${OPENING}`] === '100'); await page.evaluate(() => { const button = document.querySelector('form .primary'); button.click(); button.click(); }); await toast(page, '账本建好了'); let now = await own(context);
      check(scope, '连点只建一份', now.head === 1 && now.holdings.length === 1 && now.holdings[0].openingCost === undefined, now.head); check(scope, '首页就是试算的数', (await hero(page)).includes(net));
      await tap(page, 'go:setup'); check(scope, '记账前期初还能改', (await values(page)).cash === '500'); await put(page, { [`cost:${OPENING}`]: '20' }); await save(page); await toast(page, '期初已更新'); now = await own(context); check(scope, '补上成本，净资产不变', now.holdings[0].openingCost.price === 20 && (await hero(page)).includes(net)); clean(scope, page); await context.close();
    })(),
    (async () => { // 示例不混进来，原账不动
      const context = await environment(browser); const { read } = await plant(context, TEMPLATE); const page = await openPage(context, { query: '' }); check(scope, '旧版自带的示例不当成自己的账', (await home(page)).includes('从当前资产开始')); await tap(page, 'go:setup'); await save(page); await toast(page, '账本建好了'); const now = await own(context);
      check(scope, '新账里没有示例的任何东西', !JSON.stringify(now.whole).includes('示例独有QX7') && !now.holdings.length && !now.ledger.length && !now.whole.dailySnapshots.length && !Object.keys(now.whole.quotes).length); check(scope, '旧版那份一字不变', await read() === TEMPLATE); clean(scope, page); await context.close();
    })(),
    (async () => { // 起点在过去
      const context = await environment(browser); const page = await openPage(context, { query: '', hash: 'setup' }); const date = new Date(Date.now() - 20 * 86400000).toLocaleDateString('sv'); await adding(page, OPENING); await put(page, { date, [`shares:${OPENING}`]: '100' }); await page.evaluate(() => document.querySelector('form [name=date]').dispatchEvent(new Event('change', { bubbles: true })));
      check(scope, '过去的起点写明按现价', (await text(page, '.calculated')).includes('按现价')); await save(page); await toast(page, '账本建好了'); const { whole } = await own(context); check(scope, '起点以前不补快照、不补派息', whole.positionOpeningDate === date && whole.dailySnapshots.every((item) => item.date > date) && !whole.dividendLedger.some((item) => item.exDate < date) && !whole.yearlyArchives.length); clean(scope, page); await context.close();
    })(),
    // 隔天只补成本、再更正股数。页面时间拨后一天，联网和断网各走一遍（G3-01、G3-02）
    ...[false, true].map(async (offline) => {
      const context = await environment(browser); const name = offline ? '断网隔天' : '隔天'; let page = await openPage(context, { query: '', hash: 'setup' }); await adding(page, OPENING); await put(page, { [`shares:${OPENING}`]: '100', cash: '500', debt: '100' }); await save(page); await toast(page, '账本建好了'); const first = (await own(context)).whole; const net = async () => (await hero(page)).match(/¥[\d,]+\.\d\d/)?.[0]; const shown = await net(); await page.close();
      const later = () => { const Real = Date; window.Date = class extends Real { constructor(...given) { if (given.length) super(...given); else super(Real.now() + 86400000); } static now() { return Real.now() + 86400000; } }; };
      const cut = () => { const real = window.fetch; window.fetch = (url, ...rest) => (String(url?.url || url).includes('market') ? Promise.reject(new TypeError('断网')) : real(url, ...rest)); };
      const next = () => openPage(context, { query: '', before: offline ? `(${later})(); (${cut})();` : `(${later})();` });
      page = await next(); await tap(page, 'go:setup'); await put(page, { [`cost:${OPENING}`]: '16' }); await save(page); await toast(page, '期初已更新'); await page.close(); page = await next(); let { whole } = await own(context); const day = first.dailySnapshots[0].date;
      check(scope, `${name}补成本，昨天的记录一字不动`, whole.holdings[0].openingCost?.price === 16 && whole.dailySnapshots.length === 2 && JSON.stringify(whole.dailySnapshots[0]) === JSON.stringify(first.dailySnapshots[0]), JSON.stringify(whole.dailySnapshots)); check(scope, `${name}补成本，报价还在，净资产不变`, whole.quotes[OPENING]?.price === first.quotes[OPENING].price && Boolean(shown) && await net() === shown, JSON.stringify([shown, await net(), first.quotes, whole.quotes]));
      await tap(page, 'go:setup'); await put(page, { [`shares:${OPENING}`]: '200' }); await save(page); await toast(page, '期初已更新'); ({ whole } = await own(context)); const row = whole.dailySnapshots.find((item) => item.date === day); check(scope, `${name}更正股数，昨天的合计跟着更正，首页不要求核对`, Math.abs(row.totalMarketValueCny - first.dailySnapshots[0].totalMarketValueCny * 2) < 0.01 && whole.ledgerInfo.id === first.ledgerInfo.id && !/核对/.test(await home(page)), JSON.stringify(row));
      if (offline) page.problems = page.problems.filter((item) => !item.includes('断网')); clean(scope, page); await context.close();
    })
  ]);
}
async function importingBook(browser) {
  const scope = '导入与换回'; const context = await environment(browser); const { read, page: side } = await plant(context, RAW); const page = await openPage(context, { query: '', hash: 'start' });
  check(scope, '有账本时说明会留一份', (await home(page)).includes('随时能换回来')); await tap(page, 'go:import'); const other = JSON.parse(RAW); other.currentCashCny = 54321; const file = JSON.stringify(other);
  for (const [name, content, say] of [['bad.json', '{"version":5,"holdings":[', '读不出来'], ['note.json', '"你好"', '读不出来'], ['next.json', JSON.stringify({ ...other, version: 99 }), '更新的版本'], ['demo.json', TEMPLATE, '自带的示例']]) { await givenFile(page, name, content); const now = await home(page); check(scope, `${name} 说明原因，不动现在的账`, now.includes(say) && now.includes('现在的账本没有变') && !now.includes('使用这份账本') && (await own(context)).head === 0, now); }
  await givenFile(page, 'mine.json', file); check(scope, '先看余额', /可读取.*现金余额 ¥54,321.00/.test(await home(page)), await home(page)); await page.evaluate(() => history.back()); await settle(page); check(scope, '中途返回，账没有变', (await own(context)).head === 0 && await read() === RAW);
  await tap(page, 'go:import'); await givenFile(page, 'mine.json', file); await page.evaluate(() => { const button = document.querySelector('[data-a="form:adopt"]'); button.click(); button.click(); }); await toast(page, '已换成导入的账本'); let now = await own(context); const { head } = now; check(scope, '换上导入的那份', now.cash === 54321 && await routeOf(page) === 'home');
  await page.goto(`${origin}/v3.html#import`); await page.reload(); await ready(page); await settle(page); await givenFile(page, 'mine.json', file); check(scope, '同一份不再导入一次', (await home(page)).includes('不用再导入') && (await own(context)).head === head);
  await page.goto(`${origin}/v3.html#start`); await page.reload(); await ready(page); await settle(page); await tapFirst(page, 'book:'); await toast(page, '已换回之前的账本'); now = await own(context); check(scope, '换回之前的账本', now.cash === JSON.parse(RAW).currentCashCny && now.trades === JSON.parse(RAW).trades.length, now.cash);
  await page.evaluate(() => document.querySelector('.toast button').click()); await wait(400); await settle(page); check(scope, '换错了再换过去', (await own(context)).cash === 54321); check(scope, '旧版那份一字不变', await read() === RAW);
  // 另一个标签页还开着旧账，切回来就换成新的，草稿不串
  const twin = await openPage(context, { query: '', hash: 'records' }); await tap(twin, 'go:add'); await tap(twin, 'form:open:cash:deposit'); await fill(twin, { amountCny: '66' }); await wait(200); await page.bringToFront(); await tap(page, 'go:home'); await page.goto(`${origin}/v3.html#setup`); await page.reload(); await ready(page); await settle(page); await save(page); await toast(page, '账本建好了');
  await twin.bringToFront(); await twin.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await wait(500); await settle(twin); check(scope, '另一页跟着换成新账，回到总览', await routeOf(twin) === 'home' && (await hero(twin)).includes('¥0.00'), await hero(twin)); await tap(twin, 'go:add'); await tap(twin, 'form:open:cash:deposit'); check(scope, '旧账没填完的不带进新账', (await values(twin)).amountCny === ''); clean(scope, twin); await twin.close();
  clean(scope, page); await side.close(); await context.close();
}
async function demoing(browser) {
  const scope = '演示'; const context = await environment(browser); const page = await openPage(context, { query: '' }); await Promise.all([page.waitForNavigation(), page.evaluate(() => document.querySelector('[data-a="demo"]').click())]); await ready(page); await settle(page);
  check(scope, '有数可看，标明演示', (await hero(page)).includes('¥') && (await text(page, '.apphead')).includes('演示') && page.url().includes('demo')); await buying(page); await save(page); await toast(page, '已记下'); check(scope, '演示里记的不进自己的账', (await own(context)).head === 0 && (await stored(context, 'demo')).head > 0);
  await page.goto(`${origin}/v3.html?demo=1#start`); await page.reload(); await ready(page); await settle(page); await Promise.all([page.waitForNavigation(), page.evaluate(() => document.querySelector('[data-a="own:setup"]').click())]); await ready(page); await settle(page); check(scope, '从演示去建自己的账', !page.url().includes('demo') && await routeOf(page) === 'setup'); await save(page); await toast(page, '账本建好了'); const now = await own(context); check(scope, '新账里没有演示的东西', !now.holdings.length && !now.trades); clean(scope, page); await context.close();
}
async function setupSizes(browser) {
  const scope = '新账本尺寸'; const file = join(temp, 'size.json'); await writeFile(file, RAW);
  const look = async (page, name, where) => { const box = await page.evaluate(() => { const root = document.querySelector('.layer[open]') || document.querySelector('main'); const out = (node) => { const rect = node.getBoundingClientRect(); return rect.width && (rect.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1); }; return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...root.querySelectorAll('button:not(.textBtn), input:not([type=file])')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 42; }).map((node) => node.outerHTML.slice(0, 80)), cut: [...root.querySelectorAll('.row, .kv, .field, .hero, .openingHead .grow, .welcome')].filter(out).map((node) => node.outerHTML.slice(0, 90)) }; }); check(scope, `${name} ${where} 不溢出、点得准`, box.wide <= 0 && !box.small.length && !box.cut.length, JSON.stringify(box)); };
  for (const batch of [SCREENS.slice(0, 3), SCREENS.slice(3)]) await Promise.all(batch.flatMap((screen) => ['light', 'dark'].map((scheme) => [...screen.slice(0, 3), scheme])).map(async ([label, width, height, scheme]) => {
    const name = `${label}${scheme === 'dark' ? '深色' : ''}`; const context = await environment(browser); const page = await openPage(context, { query: '', width, height, scheme }); await look(page, name, '开始'); await tap(page, 'go:setup'); await adding(page, OPENING); await adding(page, '00700.HK'); await put(page, { [`shares:${OPENING}`]: '1234567', 'shares:00700.HK': '7654321', cash: '-12345678.90', debt: '98765432.10' }); await look(page, name, '期初'); await tap(page, 'form:drop:00700.HK'); check(scope, `${name} 移除一只`, !(await home(page)).includes('00700')); await save(page); await toast(page, '账本建好了'); await look(page, name, '总览'); await page.evaluate(() => { location.hash = 'import'; }); await settle(page); await look(page, name, '导入'); await (await page.$('main input[type=file]')).uploadFile(file); await wait(300); await look(page, name, '导入预览'); await tap(page, 'mask'); check(scope, `${name} 隐藏金额后预览不露数`, !(await home(page)).includes('28,') && !(await home(page)).includes('30,4')); clean(scope, page); await context.close();
  }));
}
async function setupShots(browser) {
  const out = 'docs/V3交付/G批/G3截图'; await mkdir(out, { recursive: true }); const file = join(temp, '我的账本.json'); await writeFile(file, RAW);
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const page = await openPage(context, { scheme, query: '' }); const shot = async (name) => { await page.evaluate(() => { document.activeElement?.blur(); }); await settle(page); await page.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    await shot('开始记账'); await tap(page, 'go:setup'); await shot('期初建账'); await adding(page, OPENING); await put(page, { [`shares:${OPENING}`]: '100', cash: '20000', debt: '5000' }); await shot('期初试算'); await save(page); await toast(page, '账本建好了'); await shot('建好以后'); await page.evaluate(() => { location.hash = 'import'; }); await settle(page); await shot('导入账本'); await (await page.$('main input[type=file]')).uploadFile(file); await wait(300); await shot('导入预览'); await context.close();
  }));
}

/* ── H1 备份与恢复 ── */
const openBackup = async (page) => { await page.goto(`${origin}/v3.html#backup`); await page.reload(); await ready(page); await wait(250); await settle(page); };
const pressTab = async (page, index) => { await tap(page, `ui:tab:${index}`); await wait(250); await settle(page); };
async function backingUp(browser) {
  const scope = '备份与恢复'; const context = await environment(browser); const { read, page: side } = await plant(context, RAW); const start = JSON.parse(RAW).currentCashCny; const flows = JSON.parse(RAW).cashFlows?.length || 0;
  // 下载的文件不落盘，在页面里接住原文
  const page = await openPage(context, { query: '', hash: 'data' }); await tap(page, 'go:backup'); await wait(250); await settle(page);
  check(scope, '没记过时照实说还没有副本', (await home(page)).includes('还没有副本') && await routeOf(page) === 'backup', await home(page));
  const deposit = async (amount) => { await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: amount }); await save(page); await toast(page, '已记下'); };
  await tap(page, 'go:home'); await deposit('100'); await tap(page, 'go:home'); await deposit('23'); let now = await own(context); check(scope, '记下两笔', Math.abs(now.cash - start - 123) < 0.005, now.cash);
  await openBackup(page); const catching = () => page.evaluate(() => { window.saved = []; const make = URL.createObjectURL; URL.createObjectURL = (file) => { window.saved.push(file); return make.call(URL, file); }; HTMLAnchorElement.prototype.click = function click() { window.savedName = this.download; }; });
  await catching(); await tap(page, 'form:export'); await toast(page, '备份文件已生成'); const file = await page.evaluate(async () => ({ name: window.savedName, count: window.saved.length, text: await window.saved[0].text() }));
  const inside = JSON.parse(file.text).ledger; check(scope, '备份文件名带日期，内容是现在这份账', /^波普账本-\d{4}-\d{2}-\d{2}\.json$/.test(file.name) && file.count === 1 && Math.abs(inside.currentCashCny - start - 123) < 0.005 && inside.cashFlows.length === flows + 2, file.name); check(scope, '存文件不改账', (await own(context)).head === now.head);
  let shown = await home(page); check(scope, '副本写明时间和来由', /今天 \d\d:\d\d 自动保留/.test(shown.replace(/\s+/g, ' ')) && shown.includes('最初收进来的账本'), shown);
  // 恢复到第一笔之后：连点只换一次，能换回来
  const copies = await page.evaluate(() => [...document.querySelectorAll('[data-a^="form:copy:"]')].map((node) => node.dataset.a)); await tap(page, copies[0]); await wait(250); await settle(page); shown = await home(page);
  check(scope, '恢复前看得到少一笔', shown.replace(/\s+/g, ' ').includes('现在有，这份没有 1 笔'), shown); const { head } = now;
  await page.evaluate(() => { const button = document.querySelector('[data-a="form:restore"]'); button.click(); button.click(); }); await toast(page, '已恢复到'); now = await own(context); check(scope, '回到第一笔之后，连点只换一次', Math.abs(now.cash - start - 100) < 0.005 && now.head === head + 1 && await routeOf(page) === 'home', `${now.cash} ${now.head}`);
  await page.evaluate(() => document.querySelector('.toast button').click()); await wait(400); await settle(page); check(scope, '换回恢复之前', Math.abs((await own(context)).cash - start - 123) < 0.005);
  await page.reload(); await ready(page); await settle(page); check(scope, '刷新后还是这一份', Math.abs((await own(context)).cash - start - 123) < 0.005);
  // 文件拿到另一台设备（新的浏览器环境）恢复，重算对平；导两次不重复
  const away = await environment(browser); const other = await openPage(away, { query: '', hash: 'backup' }); await pressTab(other, 0); await givenFile(other, 'mine-backup.json', file.text); shown = await home(other); await tap(other, 'form:adopt'); await toast(other, '已换成导入的账本'); let there = await own(away); now = await own(context);
  check(scope, '另一台设备恢复后逐项相同', there.cash === now.cash && there.trades === now.trades && JSON.stringify(there.holdings) === JSON.stringify(now.holdings), `${there.cash} ${now.cash}`); await page.bringToFront(); await tap(page, 'go:home'); const mine = await hero(page); await other.bringToFront(); check(scope, '两边净资产一致', (await hero(other)) === mine, `${await hero(other)} ${mine}`);
  await openBackup(other); await pressTab(other, 0); await givenFile(other, 'mine-backup.json', file.text); check(scope, '同一份不再导入一次', (await home(other)).includes('不用再导入') && (await own(away)).head === there.head); clean(scope, other); await away.close();
  // 旧版又改了：退回最初那份再刷新，换上最新的，留着的副本还在
  await page.bringToFront(); await openBackup(page); const first = await page.evaluate(() => [...document.querySelectorAll('[data-a^="form:copy:"]')].find((node) => node.textContent.includes('最初收进来')).dataset.a); await tap(page, first); await wait(250); await settle(page); await tap(page, 'form:restore'); await toast(page, '已恢复到');
  const changed = JSON.stringify({ ...JSON.parse(RAW), currentCashCny: 777 }); await side.evaluate((key, text) => localStorage.setItem(key, text), STORAGE_KEY, changed); await openBackup(page); now = await own(context); check(scope, '旧版又变了就换上最新的', now.cash === 777, now.cash);
  check(scope, '留着的备份没有被清掉', await page.evaluate(() => document.querySelectorAll('[data-a^="form:copy:"]').length) >= 4 && await read() === changed);
  clean(scope, page); await side.close(); await context.close();
  // 同一天的普通息和特别息是两笔（H1-02）：两种次序各导一份，预览都说得清
  const base = JSON.parse(RAW); const paid = base.dividendLedger.find((item) => item.confirmed); const special = { ...paid, id: 'div_special', sourceId: `${paid.symbol}|${paid.exDate}|0.05|CNY`, amountPerShare: 0.05, grossCny: 100, netCny: 100 };
  const desk = await environment(browser); const { page: beside } = await plant(desk, JSON.stringify({ ...base, dividendLedger: [special, ...base.dividendLedger] })); const view = await openPage(desk, { query: '', hash: 'backup' });
  const preview = async (name, change) => { await openBackup(view); await pressTab(view, 0); await givenFile(view, `${name}.json`, JSON.stringify(change)); return (await home(view)).replace(/\s+/g, ' '); };
  let told = await preview('less', base); check(scope, '少一笔特别息，预览写少一笔', told.includes('现在有，这份没有 1 笔') && !told.includes('记录相同') && !told.includes('两边内容不同'), told);
  told = await preview('order', { ...base, currentCashCny: base.currentCashCny + 1, dividendLedger: [...base.dividendLedger, special] }); check(scope, '只是次序不同，不说改过', !told.includes('两边内容不同') && !told.includes('这份没有'), told);
  told = await preview('edit', { ...base, dividendLedger: [...base.dividendLedger, { ...special, netCny: 90 }] }); check(scope, '特别息改过，写内容不同一笔', told.includes('两边内容不同 1 笔') && !told.includes('这份没有'), told); clean(scope, view); await beside.close(); await desk.close();
  // 只有一笔入金、后来更正过，拿更正前的旧版文件到这台设备，照样看得出是同一本（H1-01）
  const single = (amountCny) => JSON.stringify({ version: 5, holdings: [], currentCashCny: amountCny, currentCashAsOfDate: '2026-08-10', liabilityCny: 0, trades: [], dividendLedger: [], cashFlows: [{ id: 'cf_mb1x9_k2j3h4', date: '2026-08-10', type: 'deposit', amountCny }] });
  const lone = await environment(browser); const { page: planted } = await plant(lone, single(180)); const last = await openPage(lone, { query: '', hash: 'backup' }); await pressTab(last, 0); await givenFile(last, 'single.json', single(100)); told = (await home(last)).replace(/\s+/g, ' ');
  check(scope, '唯一一笔更正过，预览写内容不同一笔', told.includes('两边内容不同 1 笔'), told); await tap(last, 'form:adopt'); await toast(last, '已换成导入的账本'); check(scope, '更正前的那份原样换上', (await own(lone)).cash === 100); clean(scope, last); await planted.close(); await lone.close();
}
async function backupSizes(browser) {
  const scope = '备份尺寸'; const file = join(temp, 'backup-size.json'); await writeFile(file, JSON.stringify({ ...JSON.parse(RAW), currentCashCny: 98765432.1 }));
  const look = async (page, name, where) => { const box = await page.evaluate(() => { const root = document.querySelector('main'); const out = (node) => { const rect = node.getBoundingClientRect(); return rect.width && (rect.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1); }; return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...root.querySelectorAll('button:not(.textBtn)')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 42; }).map((node) => node.outerHTML.slice(0, 80)), cut: [...root.querySelectorAll('.row, .kv, .tabs')].filter(out).map((node) => node.outerHTML.slice(0, 90)) }; }); check(scope, `${name} ${where} 不溢出、点得准`, box.wide <= 0 && !box.small.length && !box.cut.length, JSON.stringify(box)); };
  for (const batch of [SCREENS.slice(0, 3), SCREENS.slice(3)]) await Promise.all(batch.flatMap((screen) => ['light', 'dark'].map((scheme) => [...screen.slice(0, 3), scheme])).map(async ([label, width, height, scheme]) => {
    const name = `${label}${scheme === 'dark' ? '深色' : ''}`; const context = await environment(browser); const { page: side } = await plant(context, RAW); const page = await openPage(context, { query: '', hash: 'backup', width, height, scheme }); await wait(250); await settle(page); await look(page, name, '空清单');
    await pressTab(page, 0); await (await page.$('main input[type=file]')).uploadFile(file); await wait(350); await settle(page); await look(page, name, '导入'); await tap(page, 'form:adopt'); await toast(page, '已换成导入的账本'); await openBackup(page); await look(page, name, '清单'); await pressTab(page, 2); await look(page, name, '恢复');
    const cash = JSON.parse(RAW).currentCashCny.toLocaleString('en-US'); check(scope, `${name} 恢复页有数`, (await home(page)).includes(cash)); await tap(page, 'mask'); await wait(250); check(scope, `${name} 隐藏金额后不露数`, !(await home(page)).includes(cash) && (await home(page)).includes('••••')); clean(scope, page); await side.close(); await context.close();
  }));
}
async function backupShots(browser) {
  const out = 'docs/V3交付/H批/H1截图'; await mkdir(out, { recursive: true }); const file = join(temp, '波普账本-备份.json'); await writeFile(file, RAW);
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const { page: side } = await plant(context, RAW); const page = await openPage(context, { scheme, query: '', hash: 'add' }); const shot = async (name) => { await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); }); await settle(page); await page.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png` }); };
    for (const amount of ['100', '23']) { if (await routeOf(page) !== 'add') await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: amount }); await save(page); await toast(page, '已记下'); }
    await openBackup(page); await shot('备份'); await pressTab(page, 2); await shot('恢复'); await pressTab(page, 0); await (await page.$('main input[type=file]')).uploadFile(file); await wait(300); await shot('导入'); await side.close(); await context.close();
  }));
}

/* ── H2 设备同步 ──
   同一个浏览器环境里开两个页面，各是一台设备，共用隔离库里的那片云 */
const other = (context) => stored(context, 'local@2');
const cloudNow = async (context, key = 'ledger') => { const { records } = await rawStore(context, 'local:cloud'); return records[key] ? JSON.parse(records[key].text) : null; };
async function rawStore(context, name) { const page = await context.newPage(); try { await page.goto(`${origin}/config.json`); return await page.evaluate((database) => new Promise((resolve) => { const request = indexedDB.open(database); request.onupgradeneeded = () => { request.transaction.abort(); }; request.onerror = () => resolve({ records: {} }); request.onsuccess = () => { const db = request.result; const tx = db.transaction(['records']); const [all, keys] = [tx.objectStore('records').getAll(), tx.objectStore('records').getAllKeys()]; tx.oncomplete = () => { db.close(); resolve({ records: Object.fromEntries(keys.result.map((key, index) => [key, all.result[index]])) }); }; }; }), `${NAME}${name}`); } finally { await page.close(); } }
const openSync = async (page, device = '') => { await page.bringToFront(); await page.goto(`${origin}/v3.html${device ? '?device=2' : ''}#sync`); await page.reload(); await ready(page); await wait(400); await settle(page); };
const phase = (page, word) => page.waitForFunction((part) => document.querySelector('.hero h2')?.innerText.includes(part), { timeout: 8000, polling: 50 }, word).then(() => true, () => false);
const syncOn = async (page, device) => { await openSync(page, device); await tap(page, 'form:enable'); return phase(page, '已同步'); };
const putIn = async (page, amount) => { await page.bringToFront(); await tap(page, 'go:home'); await tap(page, 'go:add'); await tap(page, 'form:open:cash:deposit'); await fill(page, { amountCny: amount }); await save(page); await toast(page, '已记下'); };
async function syncing(browser) {
  const scope = '设备同步'; const context = await environment(browser); const { page: side, read } = await plant(context, RAW); const start = JSON.parse(RAW).currentCashCny; const close = (left, right) => Math.abs(left - right) < 0.005;
  const one = await openPage(context, { query: '' }); await tap(one, 'go:settings'); let shown = await home(one); check(scope, '总览右上角进账本设置，同步默认关着', shown.includes('设备同步') && shown.includes('关闭') && shown.includes('导入与备份'), shown); await tap(one, 'go:sync'); check(scope, '没开启时云端是空的', !(await cloudNow(context)));
  check(scope, '开启一步完成', await syncOn(one)); check(scope, '云端是新格式，旧版认不出持仓', !(await cloudNow(context)).holdings && (await cloudNow(context)).ledger.holdings.length > 0); const two = await openPage(context, { query: 'device=2' }); check(scope, '第二台设备接上', await syncOn(two, '2'));
  // 记一笔，自己传上去；另一台切回来就有
  await putIn(one, '100'); await tap(one, 'go:home'); await tap(one, 'go:settings'); await tap(one, 'go:sync'); check(scope, '记完自动上传', await phase(one, '已同步') && (await wait(1800), close((await cloudNow(context)).ledger.currentCashCny, start + 100))); await openSync(two, '2'); await phase(two, '已同步'); check(scope, '另一台打开就有', close((await other(context)).cash, start + 100), (await other(context)).cash);
  // 断网照常记，联网自动接着传
  await one.setOfflineMode(true); await putIn(one, '20'); check(scope, '断网时存在本机', close((await own(context)).cash, start + 120) && close((await cloudNow(context)).ledger.currentCashCny, start + 100)); await tap(one, 'go:home'); await tap(one, 'go:settings'); shown = await home(one); check(scope, '写明离线', shown.includes('离线'), shown); await putIn(two, '3'); await one.bringToFront(); await one.setOfflineMode(false); await wait(2600); await openSync(two, '2'); await phase(two, '已同步'); await openSync(one); await phase(one, '已同步');
  let [left, right] = [await own(context), await other(context)]; check(scope, '联网后两边都合上，各只有一笔', close(left.cash, start + 123) && close(right.cash, start + 123) && left.flows === right.flows, `${left.cash} ${right.cash}`);
  // 同一笔两边改得不一样
  const { recordId } = left.revisions.find((item) => item.after.amountCny === 100); const amend = async (page, amount) => { await page.bringToFront(); await page.evaluate((id) => { const button = document.createElement('button'); button.dataset.a = `edit:cash:${id}`; document.querySelector('#v3App').append(button); button.click(); button.remove(); }, recordId); await settle(page); await fill(page, { amountCny: amount }); await save(page); await toast(page, '已更正'); };
  await one.setOfflineMode(true); await two.setOfflineMode(true); await amend(one, '110'); await amend(two, '120'); await one.setOfflineMode(false); await openSync(one); await phase(one, '已同步'); await two.setOfflineMode(false); await openSync(two, '2'); check(scope, '停下来等选', await phase(two, '1 处待选')); shown = await home(two); check(scope, '两个版本并排，写明各是多少', shown.includes('这台设备') && shown.includes('云端') && shown.includes('¥110') && shown.includes('¥120') && shown.includes('保留这台设备的版本'), shown);
  check(scope, '选以前两边都没动', close((await cloudNow(context)).ledger.currentCashCny, start + 133) && close((await other(context)).cash, start + 143)); await tap(two, 'go:home'); check(scope, '总览上有记号，不弹窗', Boolean(await two.$('.asks')) && !(await two.$('.layer[open]'))); await tap(two, 'go:settings'); check(scope, '设置里写待选', (await home(two)).includes('待选')); await tap(two, 'go:sync'); await wait(300); await settle(two);
  await tap(two, 'form:pick:0:theirs'); check(scope, '选中的看得出，按钮跟着变', (await home(two)).includes('保留云端的版本') && await two.evaluate(() => document.querySelectorAll('.version[aria-checked=true]').length) === 1); await tap(two, 'form:pick:0:mine'); const { head } = await other(context);
  await two.evaluate(() => { const button = document.querySelector('[data-a="form:resolve"]'); button.click(); button.click(); }); check(scope, '按一次就好', await phase(two, '已同步')); await openSync(one); await phase(one, '已同步'); [left, right] = [await own(context), await other(context)]; check(scope, '两边一致，连点只存一次', close(left.cash, start + 143) && close(right.cash, start + 143) && right.head === head + 2, `${left.cash} ${right.cash} ${right.head - head}`);
  await two.bringToFront(); await tap(two, 'go:backup'); await wait(300); await settle(two); check(scope, '没选的那份在副本里', (await home(two)).includes('同步时云端的那份'), await home(two));
  // 退回早先一份，再同步要问
  const first = await two.evaluate(() => [...document.querySelectorAll('[data-a^="form:copy:"]')].find((node) => node.textContent.includes('最初收进来')).dataset.a); await tap(two, first); await wait(300); await settle(two); await tap(two, 'form:restore'); await toast(two, '已恢复到'); await openSync(two, '2'); check(scope, '换过账本就问用哪份', await phase(two, '两边的账不一样')); shown = await home(two); check(scope, '写明相差几笔', /云端多 \d+ 笔/.test(shown), shown); check(scope, '云端没被盖掉', close((await cloudNow(context)).ledger.currentCashCny, start + 143));
  await tap(two, 'form:book:theirs'); await tap(two, 'form:choose'); await wait(900); await settle(two); check(scope, '换上云端的', close((await other(context)).cash, start + 143), (await other(context)).cash);
  // 换了版本的云端
  await openSync(one); await tap(one, 'form:disable'); check(scope, '关闭后写明关着', await phase(one, '还没有开启')); await putIn(one, '7'); await wait(1900); check(scope, '关闭后不再上传', close((await cloudNow(context)).ledger.currentCashCny, start + 143));
  const blocked = await one.evaluate(() => window.__v3Isolation.log.blockedRequests.length); check(scope, '全程没有往外发请求', blocked === 0 && await read() === RAW, blocked); clean(scope, one); clean(scope, two); await side.close(); await context.close();
}
/* 公开名单：默认不公开，点了哪只才发哪只的代码 */
async function publishing(browser) {
  const scope = '公开名单'; const context = await environment(browser); const base = JSON.parse(RAW); const raw = JSON.stringify({ ...base, holdings: [...base.holdings, ...['688999.SH', '301999.SZ'].map((symbol, index) => ({ ...base.holdings[0], symbol, quantity: 100, localId: 90 + index }))] }); const { page: side } = await plant(context, raw);
  const page = await openPage(context, { query: '', hash: 'settings' }); await tap(page, 'ui:tab:1'); check(scope, '隐私与权限写明默认不公开', (await home(page)).includes('新增证券默认不公开')); await tap(page, 'go:watchlist'); await wait(400); await settle(page);
  let shown = await home(page); check(scope, '列出还没公开的，默认都不公开', shown.includes('688999') && shown.includes('301999') && shown.includes('不公开') && !(await page.$('[data-a="form:publish"]')), shown); check(scope, '看一眼不发东西', !(await cloudNow(context, 'public')));
  await tap(page, 'form:toggle:688999.SH'); check(scope, '点了一只，按钮写明一只', (await home(page)).includes('公开这 1 只的代码')); await page.evaluate(() => { const button = document.querySelector('[data-a="form:publish"]'); button.click(); button.click(); }); await toast(page, '已公开 1 只'); check(scope, '只发了点过的那只代码', JSON.stringify(await cloudNow(context, 'public')) === '["688999.SH"]', JSON.stringify(await cloudNow(context, 'public'))); check(scope, '没有顺带打开账本同步', !(await cloudNow(context))); check(scope, '账本没有改动', (await own(context)).head === 0);
  await syncOn(page); await putIn(page, '5'); await wait(1900); check(scope, '同步账本不动公开名单', JSON.stringify(await cloudNow(context, 'public')) === '["688999.SH"]' && Boolean(await cloudNow(context))); clean(scope, page); await side.close(); await context.close();
}
/* 造出一处冲突：买卖、入金、现金都有。先断网再切到前台：切回来会自动同步一次，抢先收到另一台的更正就不成冲突了 */
async function clash(context, options) {
  const { page: side } = await plant(context, RAW); const one = await openPage(context, { query: '', ...options }); await buying(one, { shares: '500', price: '23.84', feeCny: '5' }); await save(one); await toast(one, '已记下'); await syncOn(one); const two = await openPage(context, { query: 'device=2', ...options }); await syncOn(two, '2');
  const { recordId } = (await own(context)).revisions[0]; const amend = async (page, { balance, ...values }) => { await page.setOfflineMode(true); await page.bringToFront(); await page.evaluate((id) => { const button = document.createElement('button'); button.dataset.a = `edit:trade:${id}`; document.querySelector('#v3App').append(button); button.click(); button.remove(); }, recordId); await settle(page); await fill(page, values); await save(page); await toast(page, '已更正'); await tap(page, 'go:home'); await tap(page, 'go:add'); await tap(page, 'form:open:cash:calibrate'); await fill(page, { amountCny: balance }); await save(page); await toast(page, '已校准'); await page.setOfflineMode(false); };
  const change = (values) => (page) => amend(page, values); await change({ feeCny: '8', note: '券商改过一次费用，按月结单更正', balance: '98765432.10' })(one).catch((error) => { throw new Error(`第一台：${error.message}`); }); await openSync(one); await phase(one, '已同步'); await change({ feeCny: '12', balance: '87654321.09' })(two).catch((error) => { throw new Error(`第二台：${error.message}`); }); await openSync(two, '2'); await phase(two, '待选'); return { side, one, two };
}
async function syncSizes(browser) {
  const scope = '同步尺寸';
  const look = async (page, name, where) => { const box = await page.evaluate(() => { const root = document.querySelector('main'); const out = (node) => { const rect = node.getBoundingClientRect(); return rect.width && (rect.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1); }; return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...root.querySelectorAll('button:not(.textBtn)')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 42; }).map((node) => node.outerHTML.slice(0, 80)), cut: [...root.querySelectorAll('.row, .kv, .tabs, .version, .stat b')].filter(out).map((node) => node.outerHTML.slice(0, 90)) }; }); check(scope, `${name} ${where} 不溢出、点得准`, box.wide <= 0 && !box.small.length && !box.cut.length, JSON.stringify(box)); };
  for (const batch of [SCREENS.slice(0, 3), SCREENS.slice(3)]) await Promise.all(batch.map(async ([label, width, height], index) => {
    const scheme = index % 2 ? 'dark' : 'light'; const context = await environment(browser); const { side, one, two } = await clash(context, { width, height, scheme }); await two.bringToFront(); await look(two, label, '冲突'); check(scope, `${label} 两处都列出`, (await home(two)).includes('现金余额') && /600900|长江电力/.test(await home(two))); await tap(two, 'mask'); await wait(200); shownHidden(scope, label, await home(two)); await tap(two, 'mask');
    await tap(two, 'form:resolve'); await phase(two, '已同步'); await look(two, label, '已同步'); await tap(two, 'go:home'); await look(two, label, '总览'); await tap(two, 'go:settings'); await look(two, label, '设置'); await tap(two, 'ui:tab:1'); await look(two, label, '权限'); await tap(two, 'go:watchlist'); await wait(300); await settle(two); await look(two, label, '公开名单'); clean(scope, one); clean(scope, two); await side.close(); await context.close();
  }));
}
const shownHidden = (scope, label, shown) => check(scope, `${label} 隐藏金额后不露数`, !/¥[\d]|87,654|98,765|23\.84|\b500 股/.test(shown) && shown.includes('••••'), shown);
async function syncShots(browser) {
  const out = 'docs/V3交付/H批/H2截图'; await mkdir(out, { recursive: true });
  await Promise.all(['light', 'dark'].map(async (scheme) => {
    const context = await environment(browser); const { side, two } = await clash(context, { scheme }); await two.bringToFront(); const shot = async (name) => { await two.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); window.scrollTo(0, 0); }); await settle(two); await two.screenshot({ path: `${out}/${name}-${scheme === 'light' ? '浅' : '深'}.png`, fullPage: name === '同步冲突' }); };
    await shot('同步冲突'); await tap(two, 'form:resolve'); await phase(two, '已同步'); await shot('已同步'); await tap(two, 'go:home'); await shot('总览'); await tap(two, 'go:settings'); await shot('账本设置'); await tap(two, 'ui:tab:1'); await shot('隐私与权限'); await tap(two, 'go:watchlist'); await wait(300); await shot('公开名单');
    await two.goto(`${origin}/v3.html?device=2#backup`); await two.reload(); await ready(two); await wait(300); const copy = await two.evaluate(() => [...document.querySelectorAll('[data-a^="form:copy:"]')].at(-1).dataset.a); await tap(two, copy); await wait(300); await tap(two, 'form:restore'); await toast(two, '已恢复到'); await openSync(two, '2'); await phase(two, '两边'); await shot('两边不一样'); await side.close(); await context.close();
  }));
}

const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-commit-')); let server; let browser;
const groups = { 保存: normal, 连点: hammer, 草稿: drafts, 意外关闭: kills, 保存失败: failing, 填错: invalid, 更正: revise, 连续撤销: rewind, 换证券: swapping, 别处改动: elsewhere, 两个页面: windows, 改日期: dates, 遮罩: masking, 尺寸: sizes, 原账: original, 到账: receipts, 外币到账: foreign, 一起核对: eachDay(together), 到账草稿: sharing, 到账尺寸: receiptSizes, 买卖汇率: rates, 档案买卖: profile, 持仓设置: upkeep, 更早的买卖: past, 补录派息: extra, 新表单尺寸: newSizes, 打新: ipo, 校准与负债: funds, 打新资金尺寸: fundSizes, 股息对平: squared, 恢复与同日卖出: reopen, 流水: flows, 查找一笔: finding, 删除不复活: removing, 流水整改: reviewed, 流水尺寸: flowSizes, 收益: earning, 标普对比: eachDay(comparing), 收益尺寸: earningSizes, 年度回填: yearly, 分享图: poster, 年度尺寸: yearlySizes, 新账本: founding, 导入与换回: importingBook, 演示: demoing, 新账本尺寸: setupSizes, 备份与恢复: backingUp, 备份尺寸: backupSizes, 设备同步: syncing, 公开名单: publishing, 同步尺寸: syncSizes };
const only = String(args.only || '').split(/[,，]/).filter(Boolean); const evidence = {};
const unknown = only.filter((name) => !groups[name]); if (unknown.length) { console.error(`没有这一组：${unknown.join('、')}。可选：${Object.keys(groups).join('、')}`); process.exit(2); }
try {
  await build({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp, emptyOutDir: true } });
  server = await preview({ configFile: 'vite.v3.config.js', logLevel: 'silent', build: { outDir: temp }, preview: { port: 5297, strictPort: false } }); origin = `http://127.0.0.1:${server.httpServer.address().port}`; browser = await openBrowser();
  for (const [name, run] of Object.entries(groups)) {
    if (only.length && !only.includes(name)) continue;
    const [from, failed, started] = [count, problems.length, Date.now()]; const extra = await run(browser).catch((error) => { check(name, '走完', false, error.message.split('\n')[0]); });
    evidence[name] = { 检查: count - from, 问题: problems.length - failed, ...(extra ? { 细分: extra } : {}) }; console.log(`${name}：${count - from} 项，问题 ${problems.length - failed}，${((Date.now() - started) / 1000).toFixed(1)} 秒${extra ? ` ${JSON.stringify(extra)}` : ''}`);
  }
  if (args.shots) await ({ 到账: receiptShots, 持仓: upkeepShots, 打新: fundShots, 流水: flowShots, 收益: earningShots, 年度: yearlyShots, 新账本: setupShots, 备份: backupShots, 同步: syncShots }[args.shots] || shots)(browser);
  if (args.write && !only.length) { await mkdir('docs/V3交付/H批', { recursive: true }); await writeFile('docs/V3交付/H批/H2-记账证据.json', `${JSON.stringify({ 说明: '无头浏览器与合成账本。结果取自浏览器数据库里实际写成的内容，不采信页面提示。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`); }
} finally { await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.slice(0, 40).join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
