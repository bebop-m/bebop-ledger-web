#!/usr/bin/env node
/* E1：在真实浏览器的 IndexedDB 上验证保存与恢复。npm run v3:storage [-- --write]
   只用合成账本、临时配置目录和随机端口，不碰日常使用的 Chrome，也不碰任何真实账本。 */
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { openBrowser, parseArgs, listen } from './browser.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = join(ROOT, 'docs/V3交付/H批');
const KEY = 'bopup-ledger-web-state';
const KILLS = 12;
const args = parseArgs();
const results = [];
const check = (scope, name, ok, detail = '') => { results.push({ scope, name, ok: Boolean(ok), detail: String(detail) }); if (!ok) console.log(`✗ ${scope}｜${name}｜${detail}`); };

/* 一份和真实账本差不多大的合成账：约 50 万字 */
const RAW = (() => {
  const ledger = JSON.parse(sampleRaw(SAMPLES.find((item) => item.id === 'normal')));
  const day = ledger.dailySnapshots[0];
  ledger.dailySnapshots = Array.from({ length: 200 }, (_, index) => ({ ...day, date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10), 将来的字段: '合'.repeat(2200) }));
  return JSON.stringify(ledger);
})();

const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(request.url.split('?')[0])).replace(/^[\\/]+/, '');
  if (!path) { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end('<!doctype html><title>storage</title>'); return; }
  if (!/^src[\\/]/.test(path) || extname(path) !== '.js') { response.writeHead(404); response.end(); return; }
  try { const body = await readFile(join(ROOT, path)); response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); response.end(body); } catch { response.writeHead(404); response.end(); }
});
await listen(server);
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

/* 页面里的工具：T.store() 打开存储，T.save() 改一处并保存 */
async function open(browser, { seed = true } = {}) {
  const page = await browser.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async (key, raw) => {
    if (raw !== null && localStorage.getItem(key) === null) localStorage.setItem(key, raw);
    const [{ createLedgerStore }, { createIndexedDbBackend, DATABASE }, { writeExchange, readExchange }] = await Promise.all(['ledger-store', 'backends', 'exchange'].map((name) => import(`/src/storage/${name}.js`)));
    const backend = createIndexedDbBackend();
    const store = createLedgerStore({ backend, readLegacy: () => localStorage.getItem(key) });
    window.T = {
      backend, store, DATABASE, writeExchange, readExchange,
      async save(value, from) { const now = from || await store.open(); return store.commit({ ...now.snapshot, liabilityCny: value }, { expected: now.head }); },
      // 除了改动的那一处和存储自己的信息，其余内容的原文
      rest: ({ liabilityCny, ledgerInfo, version, ...others }) => JSON.stringify(others),
      async state() { const now = await store.open(); return { status: now.status, from: now.from, head: now.head, value: now.snapshot?.liabilityCny, recovered: now.recovered || null, same: now.snapshot ? T.rest(now.snapshot) === T.rest(JSON.parse(localStorage.getItem(key))) : null, records: (await backend.run('readonly', (tx) => tx.keys('records'))).length, history: await store.history() }; }
    };
  }, KEY, seed ? RAW : null);
  return page;
}
const untouched = (page) => page.evaluate((key, raw) => localStorage.getItem(key) === raw, KEY, RAW);
const withBrowser = async (work) => { const browser = await openBrowser(); try { await work(browser); } finally { await browser.close(); } };

async function roundTrip(browser) {
  const scope = '往返'; const page = await open(browser);
  const result = await page.evaluate(async () => {
    const first = await T.save(1); const now = await T.store.open();
    const file = T.readExchange(T.writeExchange(now.snapshot));
    return { ok: first.ok, state: await T.state(), file: JSON.stringify(file.snapshot) === JSON.stringify(now.snapshot) };
  });
  check(scope, '保存成功，其余内容逐字相同', result.ok && result.state.same && result.state.value === 1, JSON.stringify(result.state).slice(0, 200));
  check(scope, '导出再读回逐字相同', result.file);
  check(scope, '旧存储键逐字未变', await untouched(page));
  await page.reload(); await page.close();
  const again = await open(browser); const state = await again.evaluate(() => T.state());
  check(scope, '重新打开仍是保存后的内容', state.from === 'store' && state.value === 1 && state.same && !state.recovered);
}

async function rivals(browser) {
  const scope = '两个标签页'; const pages = [await open(browser), await open(browser)];
  let wins = 0; let conflicts = 0;
  for (let round = 0; round < 10; round += 1) {
    const before = await pages[0].evaluate(async () => { const now = await T.store.open(); window.now = now; return now.head; });
    await pages[1].evaluate(async () => { window.now = await T.store.open(); });
    const saved = await Promise.all(pages.map((page, index) => page.evaluate((value) => T.save(value, window.now), 100 + round * 2 + index)));
    wins += saved.filter((item) => item.ok).length; conflicts += saved.filter((item) => item.reason === 'conflict').length;
    const winner = saved.findIndex((item) => item.ok); const state = await pages[0].evaluate(() => T.state());
    if (state.value !== 100 + round * 2 + winner || !state.same || state.records !== state.history.length || state.head <= before) check(scope, `第 ${round + 1} 次`, false, JSON.stringify(state).slice(0, 200));
  }
  check(scope, '同时保存十次，每次只成一份', wins === 10 && conflicts === 10, `成功 ${wins}，冲突 ${conflicts}`);
}

async function quota(browser) {
  const scope = '空间不足'; const page = await open(browser);
  const cdp = await page.createCDPSession();
  await page.evaluate(async () => { for (let value = 1; value <= 3; value += 1) await T.save(value); });
  const { usage } = await page.evaluate(() => navigator.storage.estimate());
  const limit = (quotaSize) => cdp.send('Storage.overrideQuotaForOrigin', { origin: ORIGIN, ...(quotaSize === undefined ? {} : { quotaSize }) });
  await limit(Math.max(1, Math.round(usage * 0.5)));
  // Chrome 会把剩余空间缓存一阵，所以一直存到真的存不下为止
  const { full, last } = await page.evaluate(async () => {
    let last = 3; const until = Date.now() + 45000;
    for (let value = 11; Date.now() < until; value += 1) { const { ok, reason } = await T.save(value); if (!ok) return { full: { ok, reason }, last }; last = value; await new Promise((resolve) => { setTimeout(resolve, 500); }); }
    return { full: { ok: true }, last };
  });
  const state = await page.evaluate(() => T.state());
  check(scope, '存不下时如实告知', full.ok === false && full.reason === 'quota', JSON.stringify(full).slice(0, 160));
  check(scope, '现在的账没有动，也没有留下半截', state.value === last && state.same && !state.recovered && state.records === state.history.length, JSON.stringify(state).slice(0, 200));
  check(scope, '起点那份还在', state.history.some((item) => item.revision === 1 && item.intact));
  check(scope, '仍然可以导出', await page.evaluate(async () => T.readExchange(T.writeExchange((await T.store.open()).snapshot)).status === 'ok'));
  check(scope, '旧存储键逐字未变', await untouched(page));
  await limit(); const after = await page.evaluate(async () => { const until = Date.now() + 45000; let saved = false; while (!saved && Date.now() < until) { saved = (await T.save(10)).ok; if (!saved) await new Promise((resolve) => { setTimeout(resolve, 500); }); } return { saved, state: await T.state() }; });
  check(scope, '有空间后直接能存', after.saved && after.state.value === 10 && after.state.same);
}

async function harm(browser) {
  const scope = '损坏'; const page = await open(browser);
  const state = await page.evaluate(async () => {
    await T.save(1); const last = await T.save(2);
    await T.backend.run('readwrite', async (tx) => { const commit = await tx.get('commits', last.revision); const record = await tx.get('records', commit.key); await tx.put('records', commit.key, { text: record.text.slice(0, 5000) }); });
    return [await T.state(), await T.state()];
  });
  check(scope, '自动退回上一份', state[0].value === 1 && state[0].same && state[0].recovered?.from === 'store', JSON.stringify(state[0]).slice(0, 200));
  check(scope, '只恢复一次，坏的那份留着', !state[1].recovered && state[1].value === 1 && state[1].history.some((item) => !item.intact && item.pinned));
  const newer = await page.evaluate(async () => {
    const request = indexedDB.open(T.DATABASE, 2); await new Promise((resolve, reject) => { request.onsuccess = resolve; request.onerror = reject; }); request.result.close();
    const now = await T.store.open(); return [now.status, now.snapshot, (await T.store.commit({}, { expected: 0 })).ok];
  });
  check(scope, '更新版本建的库不打开、不覆盖', newer[0] === 'future' && newer[1] === null && newer[2] === false, newer);
}

/* E1 复验：写入的就是校验过的；标记和历史不丢；旧版另行写入的信号不丢。每次都用新连接重新打开再看 */
async function guarded(browser) {
  const scope = '内容把关'; const page = await open(browser);
  const result = await page.evaluate(async (key) => {
    const { createLedgerStore } = await import('/src/storage/ledger-store.js'); const { createIndexedDbBackend } = await import('/src/storage/backends.js');
    const raw = localStorage.getItem(key); const out = { swapped: [], refused: [] };
    const fresh = (name, legacy) => { const backend = createIndexedDbBackend({ name }); return { backend, store: createLedgerStore({ backend, readLegacy: () => legacy.raw }) }; };
    // 首次和替换要先收进旧账，读写次数比之后的普通保存多
    for (const [mode, turns] of [['first', 4], ['later', 3], ['replace', 4]]) for (let turn = 1; turn <= turns; turn += 1) {
      const name = `swap-${mode}-${turn}`; const legacy = { raw }; const { backend, store } = fresh(name, legacy); let now = await store.open();
      if (mode === 'later') { await store.commit(now.snapshot, { expected: 0 }); now = await store.open(); }
      const candidate = structuredClone(now.snapshot); candidate.liabilityCny = 25; const wanted = T.rest(candidate);
      const run = backend.run.bind(backend); let calls = 0;
      backend.run = (kind, work) => { const job = run(kind, work); if ((calls += 1) === turn) queueMicrotask(() => { candidate.dividendLedger = []; candidate.liabilityCny = -12; }); return job; };
      const saved = await store[mode === 'replace' ? 'replace' : 'commit'](candidate, { expected: now.head }); const again = await fresh(name, legacy).store.open();
      out.swapped.push(saved.ok && candidate.liabilityCny === -12 && again.snapshot.liabilityCny === 25 && T.rest(again.snapshot) === wanted);
    }
    const legacy = { raw: JSON.stringify({ ...JSON.parse(raw), dividendLedgerIgnored: ['999999.SH|2020-01-02|1|CNY'], recordTombstones: { tradeIds: ['tr_gone'], cashFlowIds: [], ipoRoundIds: [], holdingSymbols: ['999999.SH'], holdingDeletes: [{ symbol: '999999.SH', deletedAt: '2026-01-01T00:00:00.000Z' }] } }) };
    const { store } = fresh('guard', legacy); let now = await store.open(); await store.commit(now.snapshot, { expected: 0 }); now = await store.open(); const before = JSON.stringify(now.snapshot);
    for (const change of [(item) => { item.dividendLedgerIgnored = []; }, (item) => { item.recordTombstones.tradeIds = []; }, (item) => { delete item.recordTombstones.holdingDeletes[0].deletedAt; }, (item) => { item.dailySnapshots[150].holdings = []; }, (item) => { item.trades.push({ ...item.trades[0], id: 'tr_gone' }); }, (item) => { item.holdings[0].quantity = null; }]) {
      const next = structuredClone(now.snapshot); change(next); const saved = await store.commit(next, { expected: now.head }); const again = await fresh('guard', legacy).store.open();
      out.refused.push(!saved.ok && JSON.stringify(again.snapshot) === before);
    }
    legacy.raw = JSON.stringify({ ...JSON.parse(legacy.raw), liabilityCny: 421 }); now = await store.open(); const restored = await store.restore(1, { expected: now.head });
    out.restore = restored.ok && now.legacyChanged && (await fresh('guard', legacy).store.open()).legacyChanged;
    return out;
  }, KEY);
  check(scope, '保存途中改动传进来的内容，写入不受影响（首次、之后、整份替换，共 11 个时刻）', result.swapped.length === 11 && result.swapped.every(Boolean), result.swapped.join());
  check(scope, '删除标记、历史明细、已删记录、未知股数：都拦下，账本不变', result.refused.length === 6 && result.refused.every(Boolean), result.refused.join());
  check(scope, '退回以后仍认得出旧版另外改过', result.restore);
  check(scope, '旧存储键逐字未变', await untouched(page));
}

/* 不停地保存，随机时刻强行结束浏览器进程，再用同一份配置打开 */
async function killed() {
  const scope = '强行结束'; const profile = await mkdtemp(join(tmpdir(), 'bebop-v3-storage-'));
  let lost = 0; let odd = 0; let during = 0; let browser = null;
  const start = async () => { browser = await openBrowser({ userDataDir: profile }); return browser; };
  try {
    // 浏览器会晚几秒才把旧存储键写到磁盘。旧账本来就在磁盘上，所以先正常关一次，再开始强行结束
    const seeded = await open(await start()); const first = await seeded.evaluate(() => T.state());
    check(scope, '起点是旧账', first.from === 'legacy' && first.same); await browser.close();
    for (let round = 0; round < KILLS; round += 1) {
      const page = await open(await start(), { seed: false });
      let confirmed = null; let begun = 0;
      await page.exposeFunction('begin', (value) => { begun = value; }); await page.exposeFunction('confirm_', (value) => { confirmed = value; });
      page.evaluate(async (from) => { for (let value = from + 1; ; value += 1) { window.begin(value); const result = await T.save(value); if (!result.ok) throw new Error(result.reason); await window.confirm_(value); } }, round * 1000).catch(() => {});
      await new Promise((resolve) => { setTimeout(resolve, 250 + round * 37); });
      const gone = new Promise((resolve) => { browser.process().once('exit', resolve); }); browser.process().kill('SIGKILL'); await gone;
      if (begun !== confirmed) during += 1;
      const reopened = await open(await start(), { seed: false }); const now = await reopened.evaluate(() => T.state());
      // 确认过的必须在；最多多出一笔已经写成、还没来得及确认的
      if (confirmed !== null && now.value < confirmed) lost += 1;
      // 机器忙时第一轮可能一笔都没来得及存，那就应当还是原来的旧账
      const original = round === 0 && confirmed === null && now.value === first.value;
      if (now.status !== 'ok' || !now.same || now.recovered || (!original && now.value > (confirmed ?? 0) + 1 && begun < now.value) || !(await untouched(reopened))) { odd += 1; console.log(JSON.stringify({ round, confirmed, begun, ...now }).slice(0, 300)); }
      const more = await reopened.evaluate(async () => { const result = await T.save(5); return { ok: result.ok, clean: (await T.state()).records === (await T.store.history()).length }; });
      if (!more.ok || !more.clean) odd += 1;
      await browser.close();
    }
    check(scope, `${KILLS} 次强行结束，确认保存过的一笔不少`, lost === 0, `少了 ${lost} 次`);
    check(scope, '重新打开都是完整的账，旧存储键未变，能接着保存', odd === 0, `异常 ${odd} 次`);
    check(scope, '确有保存到一半被打断的', during > 0, `${during} 次`);
  } finally { await browser?.close().catch(() => {}); await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
}

// 卡住时自己退出，不留下没人管的进程
setTimeout(() => { console.log('✗ 超过两分钟没有走完'); process.exit(1); }, 120000).unref();
try {
  await Promise.all([withBrowser(roundTrip), withBrowser(rivals), withBrowser(quota), withBrowser(harm), withBrowser(guarded), killed()]);
} catch (error) { check('脚本', '走完', false, error.stack); } finally { server.close(); }

const failed = results.filter((item) => !item.ok);
console.log(`真实浏览器存储：${results.length - failed.length}/${results.length} 通过，账本 ${RAW.length} 字`);
if (args.write) { await mkdir(OUT, { recursive: true }); await writeFile(join(OUT, 'H2-存储证据.json'), `${JSON.stringify({ 账本字数: RAW.length, 强行结束次数: KILLS, 通过: results.length - failed.length, 总数: results.length, 明细: results.map(({ scope, name, ok }) => ({ 分组: scope, 检查: name, 通过: ok })) }, null, 2)}\n`); }
process.exitCode = failed.length ? 1 : 0;
