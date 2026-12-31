/* B1：预览端口只能送出只读入口这一个网页。直接发原始请求，不经过浏览器，路径不会被改写。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const PAGE = { accept: 'text/html,*/*', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' };

/* Vite 把端口 0 当成默认的 5173，同时跑两份就会撞上。先向系统要一个空闲端口。 */
const freePort = () => new Promise((resolve, reject) => {
  const socket = createSocket().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

let server;
let cacheDir;
test.before(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'bebop-v3-server-'));
  server = await createServer({ configFile: join(ROOT, 'vite.v3.config.js'), root: ROOT, cacheDir, logLevel: 'silent', server: { port: await freePort(), strictPort: false, ws: false, watch: null } });
  await server.listen();
});
test.after(async () => { await server.close(); await rm(cacheDir, { recursive: true, force: true }); });

const get = (path, headers = PAGE, method = 'GET') => new Promise((resolve, reject) => {
  const { port } = server.httpServer.address();
  request({ host: '127.0.0.1', port, path, headers, method }, (response) => {
    let body = '';
    response.setEncoding('utf8').on('data', (chunk) => { body += chunk; }).on('end', () => resolve({ status: response.statusCode, type: response.headers['content-type'] || '', location: response.headers.location, nosniff: response.headers['x-content-type-options'] === 'nosniff', body }));
  }).on('error', reject).end();
});

test('首页地址转到只读入口，查询串保留', async () => {
  for (const path of ['/', '/index.html']) {
    const { status, location } = await get(path);
    assert.deepEqual([status, location], [302, '/v3.html'], path);
  }
  assert.equal((await get('/?sample=normal')).location, '/v3.html?sample=normal');
});

test('其它写法一律拿不到网页', async () => {
  const paths = [
    '/home', '/holdings', '/unknown/deep/link', '/index', '/INDEX.HTML', '/Index.html', '/%69ndex.html', '//index.html', '/./index.html', '/src/../index.html',
    '/v3', '/V3.HTML', '/designs/bebop-v3-complete/', '/designs/bebop-v3-complete/index.html', `/@fs/${ROOT}/index.html`
  ];
  for (const path of paths) {
    for (const headers of [PAGE, { accept: '*/*' }, {}, { ...PAGE, 'sec-fetch-dest': 'iframe' }, { ...PAGE, 'sec-fetch-dest': 'script' }]) {
      const { type, nosniff } = await get(path, headers);
      const where = `${path} ${JSON.stringify(headers)}`;
      assert.ok(!/html/i.test(type), `${where} 类型 ${type}`);
      assert.ok(nosniff, `${where} 允许浏览器自行猜类型`);
    }
  }
  const refused = await get('/home');
  assert.equal(refused.status, 404);
  assert.match(refused.body, /只读预览/);
  assert.equal((await get('/home', PAGE, 'HEAD')).body, '');
});

test('旧缓存不会被确认为仍然有效', async () => {
  const { status } = await get('/designs/bebop-v3-complete/index.html', { ...PAGE, 'if-none-match': '*' });
  assert.equal(status, 404);
});

test('入口、模块与公共数据照常读取', async () => {
  const page = await get('/v3.html?pick');
  assert.equal(page.status, 200);
  assert.match(page.body, /isolated-entry\.js/);
  const script = { accept: '*/*', 'sec-fetch-dest': 'script' };
  // 与浏览器相同：先取入口脚本，Vite 只送出被引用过的文本模块
  assert.equal((await get('/src/app/isolated-entry.js', script)).status, 200);
  const markup = await get('/index.html?import&raw', script);
  assert.equal(markup.status, 200);
  assert.match(markup.type, /javascript/);
  assert.equal((await get('/src/main.js', script)).status, 200);
  const data = await get('/data/market.json', { accept: '*/*', 'sec-fetch-dest': 'empty' });
  assert.equal(data.status, 200);
  assert.doesNotThrow(() => JSON.parse(data.body));
});
