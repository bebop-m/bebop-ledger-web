/* 切换前的旧版，从那时的提交构建（I2）。演练用它，回退时在本机查账也用它。
   本机查账：只在这台电脑上打开，账本只放在页面的内存里，关掉就没有。页面被限制成只能访问本机，
   点了同步也到不了 GitHub，不会公开持仓代码，也不会触发任务。 */
import { listen } from '../browser.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { STORAGE_KEY } from '../../../src/constants.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const OLD = '908035c22d388fc1a20dd00b6bdf89324a051e38'; // V3 开工前的 main。线上现在的版本和它相比只多了行情数据
export const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const drop = (path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/* 取出旧版的源码并构建。用完要 clean */
export async function buildOld() {
  const cache = join(ROOT, 'node_modules/.cache'); await mkdir(cache, { recursive: true });
  const source = await realpath(await mkdtemp(join(cache, 'bebop-old-'))); // 放在这里，旧版的构建才找得到 vite。node_modules 可能是联接来的，要用真实路径
  const site = await mkdtemp(join(tmpdir(), 'bebop-old-site-')); const clean = () => Promise.all([source, site].map(drop));
  try {
    const names = execFileSync('git', ['-C', ROOT, 'ls-tree', '-r', '--name-only', OLD, '--', 'index.html', 'styles.css', 'vite.config.js', 'package.json', 'manifest.webmanifest', 'config.json', 'src', 'data', 'assets', 'scripts/settle_private_portfolio.py']).toString();
    await Promise.all(names.split('\n').filter(Boolean).map(async (name) => { const path = join(source, name); await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, execFileSync('git', ['-C', ROOT, 'show', `${OLD}:${name}`], { maxBuffer: 1e9 })); }));
    await build({ configFile: join(source, 'vite.config.js'), root: source, logLevel: 'silent', build: { outDir: site, emptyOutDir: true } });
    return { source, site, clean };
  } catch (error) { await clean(); throw error; }
}

const POLICY = "default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'";
/* 页面自己的程序运行以前，先把存储换成内存里的一份，里面只有这本账。也不让它问 GitHub 的授权 */
function inMemory(key, text) {
  const box = (start) => { const all = new Map(start); return { getItem: (name) => all.get(String(name)) ?? null, setItem: (name, value) => { all.set(String(name), String(value)); }, removeItem: (name) => { all.delete(String(name)); }, clear: () => all.clear(), key: (index) => [...all.keys()][index] ?? null, get length() { return all.size; } }; };
  Object.defineProperty(window, 'localStorage', { value: box([[key, text]]) }); Object.defineProperty(window, 'sessionStorage', { value: box([]) });
  window.prompt = () => null;
}
export async function serveOld({ site, ledger, market = '' }) {
  const page = (await readFile(join(site, 'index.html'), 'utf8')).replace(/<head>/, () => `<head><script>(${inMemory})(${[STORAGE_KEY, ledger].map((value) => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')).join(',')})</script>`);
  const secret = randomBytes(12).toString('hex'); let own = '';
  const server = createServer(async (request, response) => {
    const reply = (status, type, body = '') => { response.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Content-Security-Policy': POLICY, 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' }); response.end(body); };
    // 别的网页借域名指过来的、没带这次口令的，都不给
    const path = decodeURIComponent(String(request.url).split('?')[0]); if (request.headers.host !== own || request.method !== 'GET' || !path.startsWith(`/${secret}/`)) { reply(404, 'text/plain'); return; }
    const name = path.slice(secret.length + 2);
    if (!name) { reply(200, 'text/html', page); return; }
    try {
      if (name === 'data/market.json' && market) { reply(200, 'application/json', market); return; }
      const base = /^data\/[\w-]+\.json$/.test(name) || name === 'config.json' ? ROOT : site; const file = resolve(base, name);
      if (!file.startsWith(resolve(base) + sep) || extname(name) === '.html') throw new Error('不在里面');
      reply(200, TYPES[extname(name)] || 'application/octet-stream', await readFile(file));
    } catch { reply(404, 'text/plain'); }
  });
  own = `127.0.0.1:${await listen(server)}`;
  return { url: `http://${own}/${secret}/`, close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }) };
}
