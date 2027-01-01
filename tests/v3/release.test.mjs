/* I3：正式入口与候选产物。真实浏览器里的验证见 npm run v3:live，产物核对见 npm run v3:release。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const text = (path) => readFile(join(ROOT, path), 'utf8');
async function dependencies(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry); if (!/\.m?js$/.test(entry)) return seen;
  for (const [, target] of (await readFile(entry, 'utf8')).matchAll(/^\s*import\b[^;]*?'(\.[^']+)'/gm)) await dependencies(resolve(dirname(entry), target), seen);
  return seen;
}

test('正式入口不带旧版界面、隔离预览和样本', async () => {
  const used = [...await dependencies(join(ROOT, 'src/app/live-entry.js'))].map((path) => relative(ROOT, path).replaceAll('\\', '/'));
  assert.ok(used.includes('src/app/shell.js'));
  for (const name of ['src/main.js', 'src/render.js', 'src/modal.js', 'src/network.js', 'src/sync.js', 'src/storage/isolation.js', 'src/app/isolated-entry.js', 'tests/fixtures/v3/samples.mjs']) assert.ok(!used.includes(name), name);
});

test('正式入口对旧版存储只碰授权码，不写旧账本', async () => {
  const source = await text('src/app/live-entry.js');
  const keys = [...source.matchAll(/(?:setItem|removeItem)\(([^,)]+)/g)].map(([, key]) => key.trim());
  assert.deepEqual([...new Set(keys)], ['GITHUB_TOKEN_STORAGE_KEY']);
  assert.ok(!/\bSTORAGE_KEY\b/.test(source.replaceAll('GITHUB_TOKEN_STORAGE_KEY', '')));
});

test('正式页面只连自己和 GitHub 的接口，另外至多一个写明的行情地址', async () => {
  const [, policy] = (await text('release/index.html')).match(/Content-Security-Policy" content="([^"]+)"/);
  assert.match(policy, /default-src 'self'/); assert.match(policy, /script-src 'self'(;|$)/);
  const [own, github, ...more] = policy.match(/connect-src ([^;]+)/)[1].split(' ');
  // 行情地址要不要放行由发布方决定（K2b），放行也只能是这一个完整的地址，不能带通配
  assert.deepEqual([own, github], ["'self'", 'https://api.github.com']); assert.ok(!more.length || (more.length === 1 && more[0] === 'https://qt.gtimg.cn'), more.join());
});

test('标普数据默认不进产物，要另外写明才带', async () => {
  const load = async (value, mark) => { if (value === undefined) delete process.env.V3_BENCHMARK; else process.env.V3_BENCHMARK = value; return (await import(`../../vite.release.config.js?${mark}`)).default; };
  const kept = process.env.V3_BENCHMARK;
  const emitted = async (config) => { const names = []; await config.plugins[0].generateBundle.call({ emitFile: ({ fileName }) => names.push(fileName) }); return names; };
  try {
    const plain = await load(undefined, 'plain'); assert.equal(plain.define.__V3_BENCHMARK__, 'false'); assert.deepEqual(await emitted(plain), ['data/price-history.json']);
    const other = await load('true', 'other'); assert.equal(other.define.__V3_BENCHMARK__, 'false');
    const full = await load('1', 'full'); assert.equal(full.define.__V3_BENCHMARK__, 'true'); if (existsSync(join(ROOT, 'data/benchmark.json'))) assert.ok((await emitted(full)).includes('data/benchmark.json')); else await assert.rejects(emitted(full), /ENOENT/, '没有这份数据时停下，不发布缺一块的');
    assert.equal(plain.build.sourcemap, false); assert.equal(plain.build.outDir, '../dist-release');
  } finally { if (kept === undefined) delete process.env.V3_BENCHMARK; else process.env.V3_BENCHMARK = kept; }
});

test('发布流程要么还是旧版，要么先测过再发 V3', async () => {
  const { default: production } = await import('../../vite.config.js');
  assert.equal(production.root, undefined); assert.equal(production.build.outDir, 'dist');
  assert.match(await text('index.html'), /src="\.\/src\/main\.js"/);
  const deploy = await text('.github/workflows/deploy-pages.yml');
  // 开发分支上不许提前切换；准备发布的那份代码已经换成草案里的流程
  if (!deploy.includes('release.mjs')) { assert.match(deploy, /npm run build\b/); assert.match(deploy, /path: dist\s/); return; }
  const order = ['npm run test:js', 'npm run test:v3', 'release.mjs --final', 'npm run v3:live', 'upload-pages-artifact', 'path: dist-release'].map((word) => deploy.indexOf(word));
  assert.ok(order.every((at, index) => at > (order[index - 1] ?? -1)), order.join());
});
