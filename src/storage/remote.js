/* 云端放在哪里（H2）。三个通道各走各的：私有账本、公开观察名单、行情。这里只有前两个，互不调用，也都不触发行情工作流。
   私有账本：read() 给 { version, text } 或 null，write(text, version) 给新的版本号。version 是读到时的版本，对不上就拒绝，不覆盖。
   出错时 kind 说明是哪一类：offline 连不上，changed 云端已经变了，denied 没有权限，busy 云端忙，refused 云端不收。
   新账本用自己的文件，旧版那一份只读不写，旧版和旧的结算脚本也就写不到它。
   Node 版结算认得新格式，用的也是这里的读写（H3）。Python 版只管旧文件，读到新格式就拒绝；更早的 Python 版会当成空账写回去，sync.js 认得出那不是新格式，不自动采用。 */
import { GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API, GITHUB_PRIVATE_REPO, GITHUB_WATCHLIST_CONTENTS_API } from '../constants.js';
import { normalizeSymbol } from '../utils.js';

export const PRIVATE_LEDGER_API = `https://api.github.com/repos/${GITHUB_PRIVATE_REPO}/contents/data/ledger-v3.json`;
const TIMEOUT_MS = 20000;

export class RemoteError extends Error { constructor(kind, status = 0) { super(kind); this.kind = kind; this.status = status; } }

const encode = (text) => { let binary = ''; new TextEncoder().encode(text).forEach((byte) => { binary += String.fromCharCode(byte); }); return btoa(binary); };
const decode = (content) => new TextDecoder().decode(Uint8Array.from(atob(String(content).replace(/\s/g, '')), (char) => char.charCodeAt(0)));

/* 一份放在 GitHub 仓库里的文件。凭据只放进请求头，不进地址、不进出错信息 */
export function createRepoFile({ url, token, fetch, message, timeout = TIMEOUT_MS }) {
  const call = async (address, options = {}) => {
    const stop = new AbortController(); const timer = setTimeout(() => stop.abort(), timeout);
    try {
      const response = await fetch(address, { ...options, cache: 'no-store', credentials: 'omit', signal: stop.signal, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token()}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
      const body = await response.json().catch(() => null);
      return { status: response.status, ok: response.ok, body, spent: response.headers?.get?.('x-ratelimit-remaining') === '0' };
    } catch { throw new RemoteError('offline'); } finally { clearTimeout(timer); }
  };
  const refuse = ({ status, spent }) => { throw new RemoteError(status === 429 || status >= 500 || (status === 403 && spent) ? 'busy' : [401, 403, 404].includes(status) ? 'denied' : 'refused', status); };
  return {
    async read() {
      const answer = await call(url);
      if (answer.status === 404) {
        // 看不见私有仓时也是 404。仓库看得见，才是真的还没有这份文件
        const repo = await call(url.split('/contents/')[0]);
        if (!repo.ok) refuse(repo);
        return null;
      }
      if (!answer.ok) refuse(answer);
      const { sha, content, encoding } = answer.body || {};
      if (!sha) throw new RemoteError('refused', answer.status);
      if (encoding !== 'none' && content) return { version: sha, text: decode(content) };
      if (answer.body.size === 0) return { version: sha, text: '' };
      // 超过 1 MB 的文件不随目录信息给出
      const blob = await call(`${url.split('/contents/')[0]}/git/blobs/${sha}`);
      if (!blob.ok || typeof blob.body?.content !== 'string') refuse(blob);
      return { version: sha, text: decode(blob.body.content) };
    },
    async write(text, version) {
      const answer = await call(url, { method: 'PUT', body: JSON.stringify({ message, content: encode(text), ...(version ? { sha: version } : {}) }) });
      // 没带版本而文件其实已经在了，GitHub 答 422
      if (answer.status === 409 || (answer.status === 422 && !version)) throw new RemoteError('changed', answer.status);
      if (!answer.ok) refuse(answer);
      return answer.body?.content?.sha || '';
    }
  };
}

/* 私有账本。只写这一个文件 */
export function createPrivateRemote({ token, fetch = (...rest) => window.fetch(...rest), url = PRIVATE_LEDGER_API, timeout }) {
  if (url === GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API) throw new Error('旧版那份账本不能当作新账本的云端');
  return createRepoFile({ url, token, fetch, timeout, message: 'sync: update ledger' });
}

/* 旧版留在云端的那一份，切换时读来并进新账本（I3）。只给读，没有写的办法 */
export function createOldLedger({ token, fetch = (...rest) => window.fetch(...rest), timeout }) {
  const { read } = createRepoFile({ url: GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API, token, fetch, timeout });
  return { read };
}

/* 公开观察名单，用另外的授权。read 给现在公开的代码，publish 只加用户点过的那几只，别的都不带 */
export function createPublicList({ token, fetch = (...rest) => window.fetch(...rest), url = GITHUB_WATCHLIST_CONTENTS_API, timeout }) {
  const file = createRepoFile({ url, token, fetch, timeout, message: 'watchlist: add symbols' });
  const load = async () => {
    const found = await file.read();
    let payload = {}; try { payload = JSON.parse(found?.text || '{}'); } catch { throw new RemoteError('refused'); }
    const symbols = (Array.isArray(payload.symbols) ? payload.symbols : []).map(normalizeSymbol).filter(Boolean);
    return { version: found?.version || '', payload, symbols };
  };
  return {
    read: async () => (await load()).symbols,
    async publish(symbols) {
      for (let round = 0; ; round += 1) {
        const now = await load();
        const added = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))].filter((symbol) => !now.symbols.includes(symbol));
        if (!added.length) return now.symbols;
        const next = [...now.symbols, ...added];
        try { await file.write(JSON.stringify({ ...now.payload, symbols: next }, null, 2), now.version); return next; } catch (error) { if (error.kind !== 'changed' || round >= 2) throw error; }
      }
    }
  };
}

/* ── 预览里的云端 ──
   放在同一台设备的隔离库里，不联网，规矩和真的一样：版本不对就拒绝，断网就连不上，旧内容留几份 */
const KEEP = 10;
export function createLocalRemote({ backend, online = () => true, key = 'ledger' }) {
  const connected = () => { if (!online()) throw new RemoteError('offline'); };
  return {
    async read() { connected(); const found = await backend.run('readonly', (tx) => tx.get('records', key)); return found ? { version: found.version, text: found.text } : null; },
    async write(text, version) {
      connected();
      return backend.run('readwrite', async (tx) => {
        const found = await tx.get('records', key);
        if ((found?.version || '') !== (version || '')) throw new RemoteError('changed', 409);
        const next = `${Number.parseInt(found?.version || '0', 10) + 1}-${Math.random().toString(36).slice(2, 8)}`;
        await tx.put('records', key, { version: next, text, past: [...(found ? [{ version: found.version, text: found.text }] : []), ...(found?.past || [])].slice(0, KEEP) });
        return next;
      });
    }
  };
}
/* 预览里的公开名单。原本公开的是行情文件里有的那些 */
export function createLocalList({ backend, known = () => [], online = () => true }) {
  const file = createLocalRemote({ backend, online, key: 'public' });
  const load = async () => { const found = await file.read(); return { version: found?.version || '', own: found ? JSON.parse(found.text) : [] }; };
  return {
    read: async () => [...new Set([...known(), ...(await load()).own])],
    async publish(symbols) { const now = await load(); const own = [...new Set([...now.own, ...symbols])]; await file.write(JSON.stringify(own), now.version); return [...new Set([...known(), ...own])]; }
  };
}
