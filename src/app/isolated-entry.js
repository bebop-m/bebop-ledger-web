/* V3 隔离预览入口。原账只读，试记的内容写进单独的隔离库。顺序不能变：先装隔离，再读原文并判别，最后才加载界面代码。
   默认打开 V3 外壳。地址带 ui=legacy 时改跑旧版七页，供逐页对照，也是回退路径。
   两套界面各有自己的历史与弹层，一份页面只加载其中一套。 */
import { SANDBOX, installIsolation } from '../storage/isolation.js';
import { readOriginalLedger } from '../storage/read-original.js';
import { inspectLedger } from '../storage/ledger-inspect.js';
import { isExchange, readExchange } from '../storage/exchange.js';
import { LEDGER_VERSION, blankSnapshot } from '../storage/snapshot.js';
import { installFixedClock } from './fixed-clock.js';
import { PORTFOLIO_SNAPSHOT_VERSION, STORAGE_KEY } from '../constants.js';
import legacyPage from '../../index.html?raw';
import shellCss from './isolated.css?inline';

const params = new URLSearchParams(location.search);
const LEGACY = params.get('ui') === 'legacy';
/* 站内链接沿用当前这套界面 */
const pageLink = (query = '', { legacy = LEGACY } = {}) => `${location.pathname}${[legacy ? 'ui=legacy' : '', query].filter(Boolean).join('&').replace(/^(?=.)/, '?')}`;
const BOOK_LABEL = { new: '新建的账本', import: '导入的账本' };
const KIND_LABEL = { ledger: '账本', 'cash-only': '只有现金', empty: '空账本', template: '出厂模板，不是你的账本' };

/* 样本要进内存、要固定时钟，都得在旧代码加载前定下来 */
/* 演示账本用日常示例，但单独一库，和示例、自己的账本都不混 */
const DEMO = params.has('demo') && !LEGACY;
/* 预览里当作第二台设备：账本另外一库，云端是同一个（H2） */
const SECOND = params.get('device') === '2' && !LEGACY && !DEMO;
const sampleId = DEMO ? 'normal' : params.get('sample');
const fixtures = await import('../../tests/fixtures/v3/samples.mjs');
const sample = sampleId ? [...fixtures.SAMPLES, ...fixtures.OPTION_SAMPLES, ...fixtures.RAW_SAMPLES].find((item) => item.id === sampleId) : null;

const original = readOriginalLedger();
const isolation = installIsolation({
  stubs: sample ? {
    'config.json': { staleDays: 7 }, 'data/market.json': sample.market || { ok: true, rates: {}, quotes: {} }, 'data/override.json': {},
    'data/fundamentals.json': sample.fundamentals || { ok: true, updatedAt: '', companies: {} }, 'data/report_calendar.json': sample.reports || { ok: true, updatedAt: '', events: [] },
    'data/price-history.json': sample.prices || {}, 'data/benchmark.json': sample.benchmark || {}
  } : null,
  onChange: () => refreshStatus()
});

/* ── 外壳 ── */
const host = document.createElement('div');
host.id = 'v3Preview';
const root = host.attachShadow({ mode: 'open' });
const style = document.createElement('style');
style.textContent = shellCss;
root.append(style);
document.body.append(host);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}
const chevron = () => {
  const holder = document.createElement('span');
  holder.innerHTML = '<svg width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m1 1 6 6-6 6"/></svg>';
  return holder.firstChild;
};
const link = (href, title, note) => el('a', { className: 'row', href }, el('span', {}, title, note ? el('small', { textContent: note }) : null), chevron());

let session = null;
let app = null;
let trial = null; // V3 里试记用的那一份：账本、草稿、能不能留住
let pill = null;
let panel = null;
let noticeTimer = 0;

function notice(text) {
  root.querySelector('.notice')?.remove();
  const node = el('div', { className: 'notice', role: 'status', textContent: text });
  root.append(node);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => node.remove(), 2200);
}

function statusRows() {
  const { log } = isolation;
  const untouched = isolation.isUntouched();
  const text = (value, tone = '') => ({ value, tone });
  return [
    ['来源', text(session.source)],
    ['内容', text(session.fresh && trial && !trial.ledger.head ? '还没有账本' : BOOK_LABEL[trial?.ledger.snapshot.ledgerInfo.origin] || (session.fresh ? '个人账本' : session.inspection.version ? `${KIND_LABEL[session.inspection.kind]} · 版本 ${session.inspection.version}` : KIND_LABEL[session.inspection.kind]))],
    ['浏览器里的原数据', text(untouched ? '未改动' : '有变化', untouched ? 'good' : 'warn')],
    ...(trial ? [['试记', text(`${trial.ledger.revisions().length} 次改动，${trial.durable ? '存在隔离副本里' : '只在这一页，关掉就没有了'}`)]] : [['只写入内存', text(`${log.absorbedWrites} 次`)]]),
    ['已拦截的请求', text(`${log.blockedRequests.length} 次`)],
    ...(log.blockedStorage ? [['已拦截的存储写入', text(`${log.blockedStorage} 次`, 'warn')]] : [])
  ];
}

function refreshStatus() {
  if (!panel?.open) return;
  panel.querySelector('dl').replaceChildren(...statusList());
}
const statusList = () => statusRows().map(([label, { value, tone }]) => el('div', {}, el('dt', { textContent: label }), el('dd', { className: `value ${tone}`, textContent: value })));

function openPanel() {
  panel.querySelector('dl').replaceChildren(...statusList());
  panel.querySelector('.reset')?.toggleAttribute('hidden', !trial?.ledger.revisions().length && !trial?.ledger.book);
  const intact = isolation.isUntouched();
  if (pill) pill.querySelector('i').className = intact ? '' : 'warn';
  if (!panel.open) panel.showModal();
}
/* V3 里关闭要经过外壳的历史，否则下一次返回会多退一层 */
const closePanel = () => (app ? app.closeSheet() : panel.close());

function mountShell() {
  // V3 外壳的顶栏里已有预览标记，不再叠一个浮标
  if (LEGACY) pill = el('button', { className: 'pill', type: 'button', onclick: openPanel }, el('i'), `只读预览 · ${session.source}`);
  const issues = session.inspection.issues.map((item) => el('p', { textContent: item.message }));
  const close = el('button', { className: 'button', type: 'button', textContent: '继续查看', onclick: closePanel });
  const end = el('button', { className: 'button', type: 'button', textContent: '结束预览', onclick: endPreview });
  panel = el('dialog', { onclick: (event) => { if (event.target === panel) closePanel(); }, oncancel: (event) => { event.preventDefault(); closePanel(); } },
    // 打开时焦点落在标题上，读屏先念标题，也不会让某个按钮显得像默认选项
    el('h1', { textContent: LEGACY ? '只读预览' : '隔离预览', tabIndex: -1, autofocus: true }),
    el('p', { textContent: LEGACY ? '可以随意翻看，任何改动都不会保存。' : '可以放心试着记账。改动只写在隔离副本里，原来的账本不会变。' }),
    el('dl'), ...issues, viewLinks(), el('div', { className: 'actions' }, end, close));
  panel.setAttribute('aria-label', LEGACY ? '只读预览状态' : '隔离预览状态');
  root.append(...[pill, panel].filter(Boolean));
}

/* 换界面要换一份新页面。从文件打开的账本只在这份页面的内存里，带不过去，所以不给切换入口 */
function viewLinks() {
  const query = sample ? `sample=${sample.id}` : '';
  const links = [
    DEMO ? link(`${pageLink()}#start`, '记自己的账', '演示里记的不会带过去') : LEGACY || session.fromFile ? null : el('button', { className: 'row', type: 'button', onclick: () => app.open('start') }, el('span', {}, '新建或导入账本', el('small', { textContent: '现在这份会另外留着' })), chevron()),
    LEGACY || DEMO ? null : el('button', { className: 'row', type: 'button', onclick: () => app.open('backup') }, el('span', {}, '导入与备份', el('small', { textContent: '查看、恢复或存成文件' })), chevron()),
    session.fromFile || session.fresh || DEMO ? null : link(pageLink(query, { legacy: !LEGACY }), LEGACY ? '换成 V3 界面' : '换成旧版界面', '同一份账本，方便对照'),
    LEGACY ? null : el('button', { className: 'row', type: 'button', onclick: () => app.open('gallery') }, el('span', {}, '组件样张', el('small', { textContent: '检查按钮、弹层与键盘' })), chevron()),
    LEGACY || session.fromFile ? null : el('button', { className: 'row reset', type: 'button', onclick: startOver }, el('span', {}, '清掉试记', el('small', { textContent: '回到原来的账本重新开始' })), chevron())
  ].filter(Boolean);
  return links.length ? el('div', { className: 'list links' }, ...links) : null;
}

const databasesOf = (name) => [`${SANDBOX}${name}`, `${SANDBOX}${name}:drafts`, `${SANDBOX}${name}:sync`];
const cloudOf = (name) => `${SANDBOX}${name.split('@')[0]}:cloud`; // 预览里的云端，两台“设备”共用
const dropDatabase = (name) => new Promise((resolve) => { const request = isolation.sandbox.deleteDatabase(name); request.onsuccess = resolve; request.onerror = resolve; request.onblocked = resolve; });
async function startOver() {
  await Promise.all([...databasesOf(trial.name), ...(SECOND ? [] : [cloudOf(trial.name)])].map(dropDatabase));
  location.reload();
}

/* ── 起始页与说明页 ── */
function showPage(title, text, { withLocal = true } = {}) {
  const file = el('input', { type: 'file', accept: 'application/json,.json' });
  file.addEventListener('change', async () => {
    // 从异常示例的说明页打开自己的文件时，不沿用示例的行情
    isolation.dropStubs();
    if (file.files[0]) open(await file.files[0].text(), file.files[0].name.length > 12 ? '本地文件' : file.files[0].name, { fromFile: true });
  });
  root.querySelector('.page')?.remove();
  root.append(el('main', { className: 'page' }, el('div', { className: 'column' },
    el('h1', { textContent: title }), el('p', { textContent: text }),
    el('h2', { textContent: '打开' }),
    el('div', { className: 'list' },
      withLocal ? link(pageLink(), '这台设备上的账本', '只读取，不改动') : null,
      el('label', { className: 'row' }, el('span', {}, '账本文件', el('small', { textContent: '只在内存中打开，不上传' })), file, chevron())),
    el('h2', { textContent: '示例' }),
    el('div', { className: 'list' }, ...[...fixtures.SAMPLES, ...fixtures.OPTION_SAMPLES].map((item) => link(pageLink(`sample=${item.id}`), item.title, item.note))))));
}

/* 旧代码一份页面只能启动一次，监听、定时器、固定时钟和行情也都留在这份页面里。
   所以结束预览就换一份全新的页面，再从那里打开下一份账本。
   结果摘要放在 window.name 里带过去：不写存储，也不进地址，只有是否改动和两个计数。 */
const ENDED = 'bebop-v3-ended:';
const MARKET_WAIT_MS = 3000;
const OTHERS_WAIT_MS = 500;

function endPreview() {
  const { log } = isolation;
  window.name = ENDED + JSON.stringify({ untouched: isolation.isUntouched(), writes: log.absorbedWrites, requests: log.blockedRequests.length });
  location.replace(pageLink('pick'));
}

function takeEndedSummary() {
  if (!window.name.startsWith(ENDED)) return null;
  const text = window.name.slice(ENDED.length);
  window.name = '';
  try {
    const { untouched, writes, requests } = JSON.parse(text);
    return `浏览器里的原数据${untouched === true ? '未改动' : '有变化，请检查是否有其它页面在使用账本'}。期间 ${Number(writes)} 次写入只留在内存，拦截了 ${Number(requests)} 次请求。`;
  } catch { return null; }
}

// 从浏览器的页面缓存里退回来时，重新载入，不接着用已经结束的那一份
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });

/* ── 只读：保存、删除、确认、同步、导入都在最外层拦下 ──
   即使放行也只会改内存副本，拦住是为了不让人误以为已经保存。 */
const WRITE_ACTIONS = new Set(['save', 'confirm-dividend', 'delete-record', 'delete-yearly-manual', 'delete-dividend-ledger']);
function isWriteTarget(target) {
  const action = target.closest?.('[data-modal-action]');
  if (action && WRITE_ACTIONS.has(action.dataset.modalAction)) return true;
  return Boolean(target.closest?.('#exportButton, #importButton, .holding-swipe [data-action="delete"]'));
}
function guardWrites() {
  const refuse = (event) => { event.preventDefault(); event.stopImmediatePropagation(); notice('只读预览，不会保存'); };
  window.addEventListener('click', (event) => { if (isWriteTarget(event.target)) refuse(event); }, true);
  // 旧版在弹层里按回车等于点保存；按钮上的回车会另外触发点击，不在这里处理
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.closest?.('#modalRoot') && !event.target.closest('button, textarea')) refuse(event);
  }, true);
  window.addEventListener('submit', refuse, true);
}

/* ── 打开一份原文 ── */
const REFUSED = {
  absent: ['这里没有账本', '这个地址下没有保存过账本。可以打开账本文件，或先看看示例。'],
  damaged: ['账本读不出来', '原内容保持原样，没有修复，也没有用模板代替。'],
  future: ['账本版本较新', '它由更新的版本保存。为避免丢失内容，这里不打开。']
};

async function open(raw, source, { fromFile = false } = {}) {
  if (session) return; // 一份页面只打开一份账本
  const file = fromFile && isExchange(raw) ? readExchange(raw) : null;
  if (file?.snapshot) raw = JSON.stringify(file.snapshot);
  const inspection = file && !file.snapshot
    ? { status: file.status, issues: [{ message: file.status === 'future' ? '文件由更新的版本导出' : '文件内容和导出时不一致' }] }
    : inspectLedger(raw, { supported: file ? LEDGER_VERSION : undefined });
  // 没有账本，或只有旧版自动写下的示例持仓：直接进建账入口，示例不当成自己的账
  const fresh = !LEGACY && !fromFile && !sample && (inspection.status === 'absent' || inspection.kind === 'template');
  if (inspection.status !== 'ok' && !fresh) {
    const [title, text] = REFUSED[inspection.status];
    const detail = inspection.status === 'absent' ? '' : `${inspection.issues[0].message}。`;
    document.documentElement.dataset.v3 = inspection.status;
    showPage(title, detail + text, { withLocal: Boolean(sample) || source !== '本机账本' });
    return;
  }
  session = { inspection, source, fromFile, fresh };
  root.querySelector('.page')?.remove();
  mountShell();
  await (LEGACY ? startLegacy(raw) : startV3(raw));
  document.documentElement.dataset.v3 = 'ready';
}

/* 打开试记用的副本。第一次以原账为起点；存不进浏览器时改放内存，照样能试。
   从文件打开的账本没有固定的身份，刷新后对不上，只放内存 */
async function openTrial(raw, { env, onChange, onSync, known }) {
  const [{ createLedgerStore }, { createIndexedDbBackend, createMemoryBackend }, { createLedger, newOperation }, { createDrafts }, { createPrefs }, { createSync, createSyncNotes }, { createLocalList, createLocalRemote }] = await Promise.all([
    import('../storage/ledger-store.js'), import('../storage/backends.js'), import('../commands/ledger.js'), import('../commands/drafts.js'), import('../storage/prefs.js'), import('../commands/sync.js'), import('../storage/remote.js')
  ]);
  // 没有账本时先给一份空白的，第一次保存才写下去
  const blank = blankSnapshot(`lg_${newOperation()}`);
  const name = `${DEMO ? 'demo' : sample ? `sample-${sample.id}` : 'local'}${SECOND ? '@2' : ''}`;
  // 新格式的文件已经核对过，只在内存里试记，按同一条路收进来
  const origin = session.inspection.version === LEDGER_VERSION ? JSON.stringify({ ...session.inspection.snapshot, version: PORTFOLIO_SNAPSHOT_VERSION }) : raw;
  // 偏好单独一库，清掉试记、换上新的原账都不动它
  const prefs = createPrefs({ backend: isolation.sandbox && !session.fromFile ? createIndexedDbBackend({ indexedDB: isolation.sandbox, name: `${SANDBOX}${name}:prefs` }) : createMemoryBackend() });
  await prefs.open();
  const make = async (durable) => {
    const backend = (database) => (durable ? createIndexedDbBackend({ indexedDB: isolation.sandbox, name: database }) : createMemoryBackend());
    const [main, side, notes] = databasesOf(name).map(backend);
    const store = createLedgerStore({ backend: main, readLegacy: () => origin, blank });
    let sync = null;
    const ledger = createLedger({ store, env, onChange: () => { onChange(); sync?.touched(); } });
    const opened = await ledger.open();
    const drafts = createDrafts({ backend: side, book: () => ledger.book });
    await drafts.open();
    // 预览的云端也在隔离库里，不联网。真实的私有仓接口在 storage/remote.js，正式入口才接
    const cloud = backend(cloudOf(name));
    const online = () => navigator.onLine !== false;
    const lock = (work) => (navigator.locks ? navigator.locks.request(`${databasesOf(name)[2]}`, work) : work());
    if (opened.status === 'ok' && !DEMO) sync = Object.assign(createSync({ ledger, remote: createLocalRemote({ backend: cloud, online }), notes: createSyncNotes({ backend: notes }), env, online, lock, onChange: onSync }), { preview: { second: SECOND } });
    return { name, store, ledger, drafts, prefs, opened, sync, publicList: DEMO ? null : createLocalList({ backend: cloud, known, online }), durable: durable && drafts.durable };
  };
  if (isolation.sandbox && !session.fromFile) {
    const kept = await make(true);
    // 还没试记过，原账又变了：直接换成最新的原账
    // 自己新建、导入的账和旧版那份无关，旧版再变也不动它
    // 特意退回到更早一份的也不动。换的时候只加一份，留着的备份都还在
    if (kept.opened.legacyChanged && !kept.opened.chosen && !kept.ledger.revisions().length && !kept.ledger.book && (await kept.store.renew({ expected: kept.opened.head })).ok) return make(true);
    if (kept.opened.status === 'ok') return kept;
  }
  return make(false);
}

/* V3 外壳。原文只读，记账写进隔离副本 */
async function startV3(raw) {
  const [{ openLedger, companyName }, { mountShell: mountApp }, { createFeeds, HISTORY_FILES }, { applyTheme }, { createExplainer, createSampleService }] = await Promise.all([
    import('../selectors/read-model.js'), import('./shell.js'), import('./feeds.js'), import('../ui/theme.js'), import('../commands/explain.js'), import('../ui/tokens.css'), import('../ui/base.css')
  ]);
  const env = () => ({ market: feeds.got.market, prices: feeds.got.prices, today: new Date(), now: Date.now() });
  trial = await openTrial(raw, { env: () => env(), onChange: () => { app?.update(read()); refreshStatus(); }, onSync: (status) => app?.synced(status), known: () => Object.keys(feeds.got.market?.quotes || {}) });
  applyTheme(trial.prefs.get('theme'));
  const read = () => openLedger(trial.ledger.text, { ...feeds.got, today: new Date(), supported: LEDGER_VERSION }).view;
  // 界面还没出来时不用通知，画的时候自然用上；之后每次取到新的就换上
  const feeds = createFeeds({ fetch: (...args) => window.fetch(...args), onChange: () => app?.update(read()), extra: HISTORY_FILES, saved: trial.prefs });
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const all = feeds.load();
  // 行情来得及就等它，免得数字先缺后补；来不及先用账本里存的，到了再换。另外两份不影响净资产，只多等一小会儿
  await Promise.race([all, feeds.loadOne('market').then(() => wait(OTHERS_WAIT_MS)), wait(MARKET_WAIT_MS)]);
  // 三份一起取，但先看行情的结果，别的卡着也不耽误回应
  const reload = async () => {
    const rest = feeds.load();
    const market = await feeds.loadOne('market');
    return market === 'same' ? Promise.race([rest, wait(OTHERS_WAIT_MS).then(() => market)]) : market;
  };
  const view = read();
  app = mountApp({ host: document.body, view, ledger: trial.ledger, drafts: trial.drafts, prefs: trial.prefs, nameOf: companyName, hidden: session.inspection.snapshot?.showAmounts === false, demo: DEMO, feeds: () => ({ ...feeds.got, today: new Date() }),
    sync: trial.sync, publicList: trial.publicList, explainer: createExplainer({ service: createSampleService({ online: () => navigator.onLine !== false }) }),
    visit: (where, route) => location.assign(where === 'demo' ? pageLink('demo') : where === 'device' ? `${pageLink([sample ? `sample=${sample.id}` : '', SECOND ? '' : 'device=2'].filter(Boolean).join('&'))}#sync` : `${pageLink()}#${route}`), source: session.source, status: { open: openPanel, close: () => panel.close() }, reload });
  // 别的标签页记了账，切回来时换成最新的
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void trial.ledger.reload().catch(() => {}).then(() => trial.sync?.check()); });
  window.addEventListener('online', () => { void trial.sync?.check(); });
  window.addEventListener('offline', () => trial.sync?.touched());
  void trial.sync?.check();
}

async function startLegacy(raw) {
  await import('../../styles.css');
  // 种进内存副本。此时 window.localStorage 已经是副本，不会落到浏览器存储
  window.localStorage.setItem(STORAGE_KEY, raw);
  isolation.log.absorbedWrites = 0;
  const legacy = new DOMParser().parseFromString(legacyPage, 'text/html');
  legacy.querySelectorAll('script').forEach((node) => node.remove());
  [...legacy.body.attributes].forEach(({ name, value }) => document.body.setAttribute(name, value));
  document.body.prepend(...legacy.body.childNodes);
  guardWrites();
  await import('../main.js');
}

/* 供验证脚本读取，只有计数与是否改动，没有账本内容 */
Object.defineProperty(window, '__v3Isolation', { value: Object.freeze({ log: isolation.log, isUntouched: isolation.isUntouched }) });

if (sample?.today) installFixedClock(sample.today);
const ended = takeEndedSummary();
if (params.has('pick')) { showPage(ended ? '预览已结束' : '隔离预览', ended || '翻看账本，也可以试着记账。原来的账本不会变。'); document.documentElement.dataset.v3 = 'pick'; }
else if (sampleId && !sample) { showPage('没有这个示例', '请从下面选择。'); document.documentElement.dataset.v3 = 'pick'; }
else if (sample) await open(sample.ledger ? fixtures.sampleRaw(sample) : sample.raw, DEMO ? '演示账本' : sample.title);
else await open(original, '本机账本');
