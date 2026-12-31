/* B1：隔离的纯逻辑与边界。真实浏览器里的验证见 npm run v3:isolation。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStorage, matchPublicData, sameStorage } from '../../src/storage/isolation.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

test('内存副本的行为与浏览器存储一致', () => {
  const writes = [];
  const store = new MemoryStorage({ a: '1' }, (kind, key) => writes.push(`${kind}:${key}`));
  store.setItem('b', 2); store.removeItem('a');
  assert.equal(store.getItem('b'), '2');
  assert.equal(store.getItem('a'), null);
  assert.equal(store.length, 1);
  assert.equal(store.key(0), 'b');
  store.clear();
  assert.equal(store.length, 0);
  assert.deepEqual(writes, ['set:b', 'remove:a', 'clear:']);
});

test('只放行公共数据的同源读取', () => {
  const base = 'https://example.test/ledger/v3.html';
  assert.equal(matchPublicData('./data/market.json?t=1', 'GET', base), 'data/market.json');
  assert.equal(matchPublicData('./data/market.json', 'PUT', base), null);
  assert.equal(matchPublicData('./data/portfolio.json', 'GET', base), null);
  assert.equal(matchPublicData('/data/market.json', 'GET', base), null);
  assert.equal(matchPublicData('https://api.github.com/ledger/data/market.json', 'GET', base), null);
  assert.equal(matchPublicData('https://example.test.evil.test/ledger/config.json', 'GET', base), null);
});

test('前后比对能发现增、删、改', () => {
  assert.equal(sameStorage({ a: '1' }, { a: '1' }), true);
  assert.equal(sameStorage({ a: '1' }, { a: '2' }), false);
  assert.equal(sameStorage({ a: '1' }, {}), false);
  assert.equal(sameStorage({ a: '1' }, { a: '1', b: '1' }), false);
});

/* 沿 import 语句收集一个模块的全部依赖 */
async function dependencies(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const source = await readFile(entry, 'utf8');
  for (const [, target] of source.matchAll(/(?:from|import)\s*\(?\s*'(\.[^'?]+\.m?js)'/g)) await dependencies(resolve(dirname(entry), target), seen);
  return seen;
}

test('读模型不依赖任何会写存储、发请求或操作界面的模块', async () => {
  const used = [...await dependencies(join(ROOT, 'src/selectors/read-model.js'))].map((path) => relative(ROOT, path).replaceAll('\\', '/'));
  assert.ok(used.includes('src/compute.js'));
  for (const name of ['main', 'render', 'modal', 'network', 'sync']) assert.ok(!used.includes(`src/${name}.js`), name);
});

test('只读入口必须先装隔离再加载旧代码', async () => {
  const source = await readFile(join(ROOT, 'src/app/isolated-entry.js'), 'utf8');
  assert.ok(!/^import .*'\.\.\/(main|state|network|sync|modal|render)\.js'/m.test(source));
  assert.ok(source.indexOf('installIsolation({') < source.indexOf("import('../main.js')"));
  assert.ok(source.indexOf('installIsolation({') < source.indexOf("import('./shell.js')"));
  // 旧样式会影响全局，只在旧版界面里加载
  assert.ok(!/^import .*styles\.css'/m.test(source));
});

test('结束预览换一份新页面，一份页面只打开一份账本', async () => {
  const source = await readFile(join(ROOT, 'src/app/isolated-entry.js'), 'utf8');
  const end = source.slice(source.indexOf('function endPreview'), source.indexOf('function takeEndedSummary'));
  assert.match(end, /location\.replace\(/);
  assert.doesNotMatch(end, /showPage/);
  assert.match(source, /async function open\(raw, source, [^)]*\) \{\s*if \(session\) return;/);
});

test('旧代码不使用框架或新窗口，隔离的已知边界不会被碰到', async () => {
  for (const name of (await readdir(join(ROOT, 'src'))).filter((item) => item.endsWith('.js'))) {
    const source = await readFile(join(ROOT, 'src', name), 'utf8');
    assert.ok(!/iframe|contentWindow|window\.frames|window\.open\(|indexedDB/i.test(source), name);
  }
});

test('生产构建不包含只读入口', async () => {
  const { default: production } = await import('../../vite.config.js');
  assert.equal(production.build.outDir, 'dist');
  assert.equal(production.build.rollupOptions, undefined);
  const { default: preview } = await import('../../vite.v3.config.js');
  assert.notEqual(preview.build.outDir, production.build.outDir);
  assert.ok(!(await readFile(join(ROOT, 'index.html'), 'utf8')).includes('v3.html'));
});
