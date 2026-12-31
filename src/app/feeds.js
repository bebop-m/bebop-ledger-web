/* 三份公开数据的读取。没取到的自己再试，不用使用者动手：
   过几秒重试几次；网络恢复时再取；放到后台很久、或者过了一天再回来，也重新取一遍。
   三份各取各的，一份卡住不拖累另外两份；同一份同一时间只有一个请求，卡太久就放弃重来。
   取回来是坏的或空的，保留手里已有的那份，并当作没取到继续重试。
   另有两份只供历年收益用：历史价格和标普 500。取不到不算失败，用上次留下的，不影响别的数字。 */
export const FILES = { market: 'data/market.json', reports: 'data/report_calendar.json', fundamentals: 'data/fundamentals.json' };
export const HISTORY_FILES = { prices: 'data/price-history.json', benchmark: 'data/benchmark.json' };
export const RETRY_MS = [5000, 30000, 120000];
export const FRESH_MS = 30 * 60000;
export const TIMEOUT_MS = 20000;

const listed = (data) => Array.isArray(data.dates) && data.dates.length > 0;
/* 日程可以是空的，近期没有财报很正常；行情和年报空着就是没取到 */
const filled = (key, data) => Boolean(data) && typeof data === 'object' && (Object.hasOwn(HISTORY_FILES, key) ? listed(data) : key === 'market' ? Object.keys(data.quotes || {}).length > 0 : key === 'reports' ? Array.isArray(data.events) : Object.keys(data.companies || {}).length > 0);

/* extra 是另外要取的几份；saved 是它们上次取到的，取到新的就换掉 */
export function createFeeds({ fetch, onChange, win = window, now = () => Date.now(), extra = {}, saved = null }) {
  const paths = { ...FILES, ...extra };
  const KEYS = Object.keys(paths);
  const earlier = (key) => { const data = Object.hasOwn(extra, key) ? saved?.get(key) : null; return filled(key, data) ? data : null; };
  const got = Object.fromEntries(KEYS.map((key) => [key, earlier(key)]));
  const state = Object.fromEntries(KEYS.map((key) => [key, { text: null, failed: false, checkedAt: 0, tries: 0, timer: 0, running: null }]));
  const dayOf = () => new Date(now()).toDateString();
  let day = '';

  async function read(key) {
    const control = new AbortController();
    let timer = 0;
    const limit = new Promise((_, reject) => { timer = win.setTimeout(() => { control.abort(); reject(new Error('timeout')); }, TIMEOUT_MS); });
    const answer = async () => {
      const response = await fetch(paths[key], { cache: 'no-cache', signal: control.signal });
      if (!response.ok) throw new Error(String(response.status));
      return response.text();
    };
    try { return await Promise.race([answer(), limit]); } finally { win.clearTimeout(timer); }
  }

  async function run(key) {
    const own = state[key];
    win.clearTimeout(own.timer);
    let changed = false;
    try {
      const text = await read(key);
      const data = JSON.parse(text);
      own.failed = !filled(key, data);
      // 空的也可能带着汇率，手里什么都没有时先用着
      if (data && typeof data === 'object' && (!own.failed || (Object.hasOwn(FILES, key) && !filled(key, got[key])))) {
        changed = own.text !== text; got[key] = data; own.text = text;
        if (changed && Object.hasOwn(extra, key)) void saved?.set(key, data);
      }
    } catch { own.failed = true; }
    own.checkedAt = now();
    if (!own.failed) own.tries = 0;
    else if (own.tries < RETRY_MS.length) { own.timer = win.setTimeout(() => { void start(key); }, RETRY_MS[own.tries]); own.tries += 1; }
    const turned = Boolean(day) && day !== dayOf();
    day = dayOf();
    if (changed || turned) onChange();
    return changed && !own.failed ? 'updated' : own.failed ? 'failed' : 'same';
  }
  /* 这一份正在取，就等它的结果 */
  function start(key) {
    const own = state[key];
    own.running ||= run(key).finally(() => { own.running = null; });
    return own.running;
  }
  const fresh = (keys) => keys.map((key) => { state[key].tries = 0; return start(key); });

  /* 三份都有了结果才算完。有新的算更新，否则有没取到的算失败 */
  async function load() {
    const runs = fresh(KEYS);
    const results = await Promise.all(runs.filter((_, index) => Object.hasOwn(FILES, KEYS[index])));
    return results.includes('updated') ? 'updated' : results.includes('failed') ? 'failed' : 'same';
  }

  win.addEventListener('online', () => { fresh(KEYS.filter((key) => state[key].failed)); });
  win.document.addEventListener('visibilitychange', () => {
    if (win.document.visibilityState !== 'visible' || !day) return;
    const turned = day !== dayOf();
    fresh(KEYS.filter((key) => { const { failed, checkedAt } = state[key]; return failed || turned || (checkedAt && now() - checkedAt > FRESH_MS); }));
  });
  return { got, load, loadOne: (key) => fresh([key])[0] };
}
