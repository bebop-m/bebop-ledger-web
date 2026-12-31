import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';
import production from './vite.config.js';

/* V3 正式版的候选产物（I3），放进 dist-release，本身不会上线。旧版的 vite.config.js 和 dist 不受影响。
   标普 500 的数据是否可以公开还没有定，默认不带，页面也不去取。用户同意以后设 V3_BENCHMARK=1 再构建。 */
const BENCHMARK = process.env.V3_BENCHMARK === '1';
const HISTORY_DATA = ['data/price-history.json', ...(BENCHMARK ? ['data/benchmark.json'] : [])];

export default defineConfig({
  root: 'release',
  base: './',
  publicDir: false,
  define: { __V3_BENCHMARK__: JSON.stringify(BENCHMARK) },
  plugins: [{
    name: 'v3-release-data',
    async generateBundle() { for (const fileName of HISTORY_DATA) this.emitFile({ type: 'asset', fileName, source: await readFile(new URL(fileName, import.meta.url)) }); }
  }, ...production.plugins],
  build: { outDir: '../dist-release', emptyOutDir: true, assetsDir: 'assets', target: 'es2022', sourcemap: false }
});
