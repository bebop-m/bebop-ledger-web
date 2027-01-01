/* V3 正式入口（I3）。和隔离预览用同一套外壳、账本和同步，差别只有三处：
   账本存进正式的库，旧版那份是起点，只读；云端是真实的私有仓，要用户自己开启，第一次开启时把旧版留在云端的那份也读来并进去；没有预览标记和样张。
   存不进这台设备时不改放内存，直接说明，免得以为记下了。
   地址带 demo 时打开演示账本，只在内存里，不读自己的账，也不联网同步。 */
import { GITHUB_TOKEN_STORAGE_KEY } from '../constants.js';
import { createDrafts } from '../commands/drafts.js';
import { createLedger, newOperation } from '../commands/ledger.js';
import { createSync, createSyncNotes } from '../commands/sync.js';
import { companyName, openLedger } from '../selectors/read-model.js';
import { DATABASE, createIndexedDbBackend, createMemoryBackend } from '../storage/backends.js';
import { createLedgerStore } from '../storage/ledger-store.js';
import { createPrefs } from '../storage/prefs.js';
import { readOriginalLedger } from '../storage/read-original.js';
import { RemoteError, createOldLedger, createPrivateRemote, createPublicList } from '../storage/remote.js';
import { LEDGER_VERSION, blankSnapshot } from '../storage/snapshot.js';
import { applyTheme } from '../ui/theme.js';
import { whenCalm } from './calm.js';
import { HISTORY_FILES, createFeeds } from './feeds.js';
import { createLiveQuotes, quotesAllowed } from './live-quotes.js';
import { createReload } from './reload.js';
import { mountShell } from './shell.js';
import '../ui/tokens.css';
import '../ui/base.css';

const DEMO = new URLSearchParams(location.search).has('demo');
const MARKET_WAIT_MS = 3000;
const OTHERS_WAIT_MS = 500;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* 授权码只在这台设备上，和旧版放在同一处：换过来不用重新填，退回去也还能用 */
const tokenNow = () => { try { return (localStorage.getItem(GITHUB_TOKEN_STORAGE_KEY) || '').trim(); } catch { return ''; } };
const access = {
  get ready() { return Boolean(tokenNow()); },
  save(value) { try { localStorage.setItem(GITHUB_TOKEN_STORAGE_KEY, value.trim()); return true; } catch { return false; } },
  clear() { try { [localStorage, sessionStorage].forEach((store) => store.removeItem(GITHUB_TOKEN_STORAGE_KEY)); return true; } catch { return false; } }
};
/* 没有授权码时不发请求 */
const guarded = (file) => Object.fromEntries(Object.entries(file).map(([name, work]) => [name, async (...rest) => { if (!access.ready) throw new RemoteError('denied'); return work(...rest); }]));

const REFUSED = {
  future: ['需要更新', '这台设备上的账本由更新的版本保存。关掉再打开，换上新版就能看。'],
  unavailable: ['现在打不开账本', '这个浏览器不让网页存数据，可能开着无痕浏览，或者空间满了。账本没有改动。'],
  damaged: ['账本读不出来', '原来的内容没有动。请先不要清除这个网站的数据，用备份文件恢复，或到电脑上处理。']
};
function refuse(status) {
  const [title, text] = REFUSED[status] || REFUSED.damaged;
  const page = document.createElement('main'); page.className = 'view welcome'; page.setAttribute('role', 'alert');
  page.append(Object.assign(document.createElement('h2'), { textContent: title }), Object.assign(document.createElement('p'), { textContent: text }));
  const again = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: '重新打开' });
  page.style.cssText = 'min-height:100vh;min-height:100dvh;background:var(--base)'; again.style.marginTop = '24px';
  again.addEventListener('click', () => location.reload());
  page.append(again); document.body.append(page);
  document.documentElement.dataset.v3 = status;
}

async function openBook({ env, onChange, onSync, sample }) {
  const backend = (suffix = '') => (sample ? createMemoryBackend() : createIndexedDbBackend({ name: `${DATABASE}${suffix}` }));
  const prefs = createPrefs({ backend: backend(':prefs') }); await prefs.open();
  const make = async () => {
    const store = createLedgerStore({ backend: backend(), readLegacy: () => (sample ? sample.raw : readOriginalLedger()), blank: blankSnapshot(`lg_${newOperation()}`) });
    let sync = null;
    const ledger = createLedger({ store, env, onChange: () => { onChange(); sync?.touched(); } });
    const opened = await ledger.open();
    // 自己还没记过，旧版那份又变了，换上旧版最新的。原来的几份都留着
    if (opened.status === 'ok' && opened.legacyChanged && !opened.chosen && !ledger.revisions().length && !ledger.book && (await store.renew({ expected: opened.head })).ok) return make();
    if (opened.status !== 'ok') return { opened };
    const drafts = createDrafts({ backend: backend(':drafts'), book: () => ledger.book }); await drafts.open();
    if (!sample) {
      const lock = (work) => (navigator.locks ? navigator.locks.request(`${DATABASE}:sync`, work) : work());
      sync = Object.assign(createSync({ ledger, remote: guarded(createPrivateRemote({ token: tokenNow })), earlier: guarded(createOldLedger({ token: tokenNow })).read, notes: createSyncNotes({ backend: backend(':sync') }), env, lock, onChange: onSync }), { access });
    }
    return { opened, ledger, drafts, sync, publicList: sample ? null : guarded(createPublicList({ token: tokenNow })) };
  };
  return { prefs, ...await make() };
}

async function start() {
  // 组件样张是评审用的，正式版没有
  if (location.hash === '#gallery') history.replaceState(null, '', location.pathname + location.search);
  let sample = null; let stubs = null;
  if (DEMO) {
    const [{ SAMPLES, sampleRaw }, { installFixedClock }] = await Promise.all([import('../../tests/fixtures/v3/samples.mjs'), import('./fixed-clock.js')]);
    const item = SAMPLES.find(({ id }) => id === 'normal'); installFixedClock(item.today);
    sample = { raw: sampleRaw(item) };
    stubs = { 'data/market.json': item.market, 'data/fundamentals.json': item.fundamentals, 'data/report_calendar.json': item.reports, 'data/price-history.json': item.prices };
  }
  let app = null; let book = null; let feeds = null; let quotes = null;
  // 行情文件和直接取到的报价合成的一份，记账、估值、比较都用它
  const got = () => ({ ...feeds?.got, market: quotes ? quotes.market() : feeds?.got.market });
  const env = () => ({ market: got().market, prices: feeds?.got.prices, today: new Date(), now: Date.now() });
  const read = () => openLedger(book.ledger.text, { ...got(), today: new Date(), supported: LEDGER_VERSION }).view;
  const redraw = () => { app?.update(read()); };
  const redrawCalmly = whenCalm(redraw);
  book = await openBook({ env, sample, onChange: redraw, onSync: (status) => app?.synced(status) });
  if (!book.ledger) { refuse(book.opened.status); return; }
  applyTheme(book.prefs.get('theme'));
  const extra = __V3_BENCHMARK__ ? HISTORY_FILES : { prices: HISTORY_FILES.prices };
  const fetchData = stubs ? async (path) => new Response(JSON.stringify(stubs[path] || {}), { status: 200 }) : (path, options) => fetch(path, { ...options, credentials: 'omit' });
  feeds = createFeeds({ fetch: fetchData, onChange: redrawCalmly, extra, saved: DEMO ? null : book.prefs });
  quotes = createLiveQuotes({ feeds, fetch: (url, options) => fetch(url, options), allowed: !DEMO && quotesAllowed(), onChange: redrawCalmly, saved: DEMO ? null : book.prefs });
  const all = Promise.all([feeds.load(), feeds.loadOne('market').then(() => (DEMO ? null : quotes.start()))]);
  await Promise.race([all, feeds.loadOne('market').then(() => wait(OTHERS_WAIT_MS)), wait(MARKET_WAIT_MS)]);
  const reload = createReload({ feeds, quotes, held: () => read().holdings.filter((item) => item.shares > 0).map((item) => item.symbol) });
  const { ledger, drafts, prefs, sync, publicList } = book;
  app = mountShell({ host: document.body, view: read(), ledger, drafts, prefs, nameOf: companyName, hidden: ledger.snapshot.showAmounts === false, demo: DEMO, live: true, feeds: () => ({ ...got(), today: new Date(), waiting: quotes.waiting() }), sync, publicList,
    visit: (where, route) => location.assign(where === 'demo' ? `${location.pathname}?demo` : `${location.pathname}#${route}`), status: { open() {}, close() {} }, reload });
  document.documentElement.dataset.v3 = 'ready';
  if (DEMO) return;
  // 请浏览器不要在空间紧张时清掉账本。不同意也照常用
  void navigator.storage?.persist?.().catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void ledger.reload().catch(() => {}).then(() => sync.check()); });
  window.addEventListener('online', () => { void sync.check(); });
  window.addEventListener('offline', () => sync.touched());
  void sync.check();
}

start().catch(() => { if (!document.documentElement.dataset.v3) refuse('unavailable'); });
