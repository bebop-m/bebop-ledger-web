/* 盘中自己更新报价（K2b）。打开、回到前台、交易时段每分钟、手动，四种时候去取；放到后台就停。
   只问公开行情文件里的那一整份名单，不管持有哪几只：请求里看不出持仓，也不带授权码、来源页和任何账本内容。
   取不到不算失败，用行情文件和上次取到的，隔得越来越久再试。答复只当文字读，不当脚本运行。
   能不能直接取，看页面的安全策略里有没有写明这个地址，没写就不取，只按时重取行情文件。 */
import { currencyOfSymbol, inSession, lastClose } from '../selectors/market-days.js';
import { checkedAt, parseQuotes, readBook, sourceCode, takeQuotes, withLive } from '../selectors/quotes.js';

export const QUOTE_HOST = 'https://qt.gtimg.cn';
export const POLL_MS = 60000;
export const FILE_MS = 30 * 60000;
export const WAIT_MS = 6000;
export const AGAIN_MS = [60000, 120000, 300000];
export const TAP_MS = 3000; // 连着点手动更新，几秒内只取一次
const LINGER = 15; // 收盘后多看一刻钟
const BATCH = 60;

/* 页面的安全策略里写明了这个地址，才去取 */
export function quotesAllowed(doc = document) {
  const policy = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
  return (/(?:^|;)\s*connect-src ([^;]+)/.exec(policy)?.[1] || '').split(/\s+/).includes(QUOTE_HOST);
}

/* feeds 是 createFeeds 的那几份；saved 是上次取到的报价，只有公开的价格。onChange 在换上新价以后调用 */
export function createLiveQuotes({ feeds, fetch, allowed, onChange, saved = null, win = window, now = () => Date.now() }) {
  let book = readBook(allowed ? saved?.get('quotes') : null);
  let running = null; let askedAt = 0; let goodAt = 0; let fails = 0; let fileAt = now(); let timer = 0;
  let left = new Map(); // 上一次去取，没有核对到的几只，各自当时是什么时候的价
  let merged = { from: null, book: null, market: null };

  const symbols = () => Object.keys(feeds.got.market?.quotes || {}).filter(sourceCode).sort();
  /* 账本用的行情。文件和报价都没变时是同一个对象 */
  function market() {
    const from = feeds.got.market;
    if (merged.from !== from || merged.book !== book) merged = { from, book, market: withLive(from, book) };
    return merged.market;
  }
  /* 还在用旧价的几只。记下以后又从行情文件里看到更晚的，就不算了 */
  const waiting = () => { const from = market(); return [...left].map(([symbol, was]) => ({ symbol, was, at: checkedAt(from, symbol) })).filter(({ was, at }) => at <= was).map(({ symbol, at }) => ({ symbol, at })); };
  async function ask(list) {
    const control = new AbortController(); let limit = 0;
    const late = new Promise((_, reject) => { limit = win.setTimeout(() => { control.abort(); reject(new Error('timeout')); }, WAIT_MS); });
    const answer = async () => {
      const response = await fetch(`${QUOTE_HOST}/q=${list.map(sourceCode).join(',')}&_=${now()}`, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: control.signal });
      if (!response.ok) throw new Error(String(response.status));
      // 名称是 GBK 编码，按别的编码读会错位
      return new TextDecoder('gbk').decode(await response.arrayBuffer());
    };
    try { return await Promise.race([answer(), late]); } finally { win.clearTimeout(limit); }
  }
  async function run() {
    const list = symbols(); const at = now(); askedAt = at;
    const was = new Map(list.map((symbol) => [symbol, checkedAt(market(), symbol)])); const shown = JSON.stringify(waiting()); const early = new Map();
    try {
      const parts = []; for (let from = 0; from < list.length; from += BATCH) parts.push(list.slice(from, from + BATCH));
      // 分几批问的，回来几批算几批
      const texts = (await Promise.allSettled(parts.map(ask))).filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
      const answer = new Map(texts.flatMap((text) => [...parseQuotes(text, list, at, early)]));
      if (!answer.size && !early.size) throw new Error('empty');
      const before = JSON.stringify(faceOf(book)); book = takeQuotes(book, answer, feeds.got.market, now());
      fails = 0; goodAt = at; void saved?.set('quotes', book);
      // 这一次看到了它，或者还没开市、手上的就是最近一次收盘，才算核对过
      left = new Map(list.filter((symbol) => checkedAt(market(), symbol) < at && !early.get(symbol)?.includes(market().quotes[symbol].price)).map((symbol) => [symbol, was.get(symbol)]));
      const changed = before !== JSON.stringify(faceOf(book)); onChange(); return changed ? 'updated' : 'same';
    } catch {
      fails += 1; left = was;
      // 价格没有动，只在“哪几只没取到”变了的时候重画一次，不每次失败都打扰
      if (shown !== JSON.stringify(waiting())) onChange();
      return 'failed';
    }
  }
  /* 同一时间只有一个请求，先发的一定先收完 */
  function refresh() {
    if (!allowed || !symbols().length) return Promise.resolve('off');
    running ||= run().finally(() => { running = null; });
    return running;
  }

  /* 现在该不该取。没收盘的每分钟一次，收盘价算准以后再取一次，别的时候放久了才取 */
  function due() {
    const at = now(); const markets = [...new Set(symbols().map(currencyOfSymbol))];
    if (fails) return at - askedAt >= AGAIN_MS[Math.min(fails, AGAIN_MS.length) - 1];
    if (!goodAt || goodAt > at) return true;
    return at - goodAt >= (markets.some((currency) => inSession(currency, at, LINGER)) ? POLL_MS : FILE_MS) || markets.some((currency) => lastClose(currency, at) > goodAt);
  }
  const visible = () => win.document.visibilityState === 'visible';
  function check() {
    if (!visible()) return;
    if (now() - fileAt >= FILE_MS) { fileAt = now(); void feeds.loadOne('market'); }
    if (due()) void refresh();
  }
  /* 手机切到后台时计时会停，回来先看一眼，再接着每分钟看 */
  function wake() { win.clearInterval(timer); timer = 0; if (!visible()) return; check(); timer = win.setInterval(check, POLL_MS / 4); }

  return {
    market, refresh, waiting,
    /* 手动更新 */
    async reload() { return allowed && Math.abs(now() - askedAt) < TAP_MS && !running ? (fails ? 'failed' : 'same') : refresh(); },
    /* 开始按时更新。返回第一次的结果 */
    start() {
      win.document.addEventListener('visibilitychange', wake);
      win.addEventListener('online', () => { fails = 0; goodAt = 0; if (visible()) void refresh(); });
      const first = refresh(); timer = win.setInterval(check, POLL_MS / 4); return first;
    },
    stop() { win.clearInterval(timer); timer = 0; win.document.removeEventListener('visibilitychange', wake); }
  };
}
/* 用户看得见的几样，取到的时刻不算 */
const faceOf = ({ quotes }) => Object.entries(quotes).map(([symbol, item]) => [symbol, item.price, item.previousClose, item.tradedOn, item.pricedAt]);
