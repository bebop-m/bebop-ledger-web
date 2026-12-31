/* 预览隔离：旧代码照常运行，但它看到的存储是内存副本，看到的网络只剩公共只读数据。
   V3 界面可以试着记账，只写进专用的隔离库，浏览器里原来的账本始终不动。
   必须在任何旧模块加载之前安装。三道防线互相独立：
   1) window.localStorage 换成内存副本；2) 真实存储的写入方法改为抛错；
   3) fetch 等出口只放行白名单，页面的内容安全策略再兜一层。 */

export class MemoryStorage {
  #items = new Map();
  #onWrite;
  constructor(seed = {}, onWrite = () => {}) {
    Object.entries(seed).forEach(([key, value]) => this.#items.set(key, String(value)));
    this.#onWrite = onWrite;
  }
  get length() { return this.#items.size; }
  key(index) { return [...this.#items.keys()][index] ?? null; }
  getItem(key) { return this.#items.get(String(key)) ?? null; }
  setItem(key, value) { this.#items.set(String(key), String(value)); this.#onWrite('set', String(key)); }
  removeItem(key) { this.#items.delete(String(key)); this.#onWrite('remove', String(key)); }
  clear() { this.#items.clear(); this.#onWrite('clear', ''); }
}

export const SANDBOX = 'bebop-v3-preview:';

/* 只放行这几份公共数据的同源读取。路径以页面所在目录为准，子目录部署也成立。 */
export const PUBLIC_DATA = [
  'config.json', 'data/market.json', 'data/override.json',
  'data/fundamentals.json', 'data/report_calendar.json',
  'data/price-history.json', 'data/benchmark.json'
];

export function matchPublicData(input, method, baseUrl) {
  if (String(method || 'GET').toUpperCase() !== 'GET') return null;
  let url;
  try { url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, baseUrl); }
  catch { return null; }
  return PUBLIC_DATA.find((path) => {
    const allowed = new URL(path, baseUrl);
    return allowed.origin === url.origin && allowed.pathname === url.pathname;
  }) || null;
}

/* 把真实存储整份抄进内存，供结束时逐键比对。只比对，不展示，也不外传。 */
export function captureStorage(storage) {
  return Object.fromEntries(Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .map((key) => [key, storage.getItem(key)]));
}

export function sameStorage(before, after) {
  const keys = Object.keys(before);
  return keys.length === Object.keys(after).length && keys.every((key) => before[key] === after[key]);
}

export function installIsolation({ seed = {}, stubs = null, onChange = () => {} } = {}) {
  const real = { local: window.localStorage, session: window.sessionStorage };
  const before = { local: captureStorage(real.local), session: captureStorage(real.session) };
  const log = { absorbedWrites: 0, blockedStorage: 0, blockedRequests: [], servedStubs: 0, publicReads: 0 };
  const notify = () => onChange(log);
  const absorb = () => { log.absorbedWrites += 1; notify(); };
  const refuse = (kind, target = '') => {
    // 地址只留域名与路径，查询串里可能带持仓代码
    let label = String(target);
    try { const url = new URL(target, document.baseURI); label = url.origin + url.pathname.split('=')[0]; } catch { /* 保留原样 */ }
    log.blockedRequests.push({ kind, target: label });
    notify();
    return new TypeError(`只读预览已拦截：${kind}`);
  };

  const overlays = { localStorage: new MemoryStorage(seed, absorb), sessionStorage: new MemoryStorage({}, absorb) };
  Object.entries(overlays).forEach(([name, overlay]) => {
    Object.defineProperty(window, name, { configurable: false, enumerable: true, get: () => overlay });
  });
  ['setItem', 'removeItem', 'clear'].forEach((method) => {
    Object.defineProperty(Storage.prototype, method, {
      configurable: false, writable: false,
      value() { log.blockedStorage += 1; notify(); throw new Error('只读预览不允许写入浏览器存储'); }
    });
  });

  const nativeFetch = window.fetch.bind(window);
  let served = stubs;
  window.fetch = async (input, init = {}) => {
    const method = init.method || (input instanceof Request ? input.method : 'GET');
    const path = matchPublicData(input, method, document.baseURI);
    if (!path) throw refuse(`fetch ${String(method).toUpperCase()}`, input instanceof Request ? input.url : input);
    if (served) {
      log.servedStubs += 1;
      return new Response(JSON.stringify(served[path] ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    log.publicReads += 1;
    return nativeFetch(input, { ...init, credentials: 'omit' });
  };

  window.XMLHttpRequest = class { constructor() { throw refuse('XMLHttpRequest'); } };
  window.WebSocket = class { constructor(url) { throw refuse('WebSocket', url); } };
  window.EventSource = class { constructor(url) { throw refuse('EventSource', url); } };
  window.open = (url) => { refuse('window.open', url); return null; };
  navigator.sendBeacon = (url) => { refuse('sendBeacon', url); return false; };

  /* 腾讯行情用 <script src> 跨域取数。直接让它走失败分支，不等超时。 */
  const scriptSrc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
  Object.defineProperty(HTMLScriptElement.prototype, 'src', {
    ...scriptSrc,
    set(value) {
      if (new URL(value, document.baseURI).origin === location.origin) { scriptSrc.set.call(this, value); return; }
      refuse('外部脚本', value);
      setTimeout(() => this.dispatchEvent(new Event('error')), 0);
    }
  });

  /* 旧版启动会注销 Service Worker、删旧缓存。那是对真实浏览器数据的改动，预览里不做。 */
  const none = async () => [];
  if ('serviceWorker' in navigator) {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: none, register: async () => { throw refuse('serviceWorker'); } } });
  }
  if ('caches' in window) {
    Object.defineProperty(window, 'caches', { configurable: true, value: { keys: none, delete: async () => false, open: async () => { throw refuse('caches'); } } });
  }
  /* 试记写进专用的隔离库，只认这一个前缀。页面上的 indexedDB 照旧一律拦下 */
  const realDatabase = window.indexedDB;
  const own = (method) => (name, ...rest) => { if (!String(name).startsWith(SANDBOX)) throw refuse('indexedDB'); return realDatabase[method](name, ...rest); };
  const sandbox = realDatabase ? { open: own('open'), deleteDatabase: own('deleteDatabase') } : null;
  Object.defineProperty(window, 'indexedDB', { configurable: true, value: { open() { throw refuse('indexedDB'); }, deleteDatabase() { throw refuse('indexedDB'); } } });
  /* 空白框架自带一份未经替换的存储对象。应用不用框架，取它的窗口一律报错，插进来的随即移除。 */
  ['contentWindow', 'contentDocument'].forEach((name) => {
    Object.defineProperty(HTMLIFrameElement.prototype, name, { configurable: false, get() { throw refuse('框架'); } });
  });
  new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach((node) => {
    if (node.nodeType !== 1) return;
    [node, ...node.querySelectorAll('iframe')].filter((item) => item.localName === 'iframe').forEach((item) => { refuse('框架'); item.remove(); });
  }))).observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener('securitypolicyviolation', (event) => refuse(`内容安全策略 ${event.effectiveDirective}`, event.blockedURI));

  return {
    log, sandbox,
    dropStubs: () => { served = null; },
    isUntouched: () => sameStorage(before.local, captureStorage(real.local)) && sameStorage(before.session, captureStorage(real.session))
  };
}
