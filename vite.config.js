import { defineConfig } from 'vite';
import { readFile } from 'node:fs/promises';

/* 构建产物里必须保持原路径的文件：PWA 图标与清单，以及前端运行时
   按固定地址读取的公共数据（行情机器人每天改写，不能带内容指纹）。 */
const stablePwaAssets = [
  'manifest.webmanifest',
  'config.json',
  'data/market.json',
  'data/fundamentals.json',
  'data/report_calendar.json',
  'data/override.json',
  'data/report_override.json',
  'data/watchlist.json',
  'assets/pwa-icon-192-v4b.png',
  'assets/pwa-icon-512-v4b.png',
  'assets/pwa-icon-maskable-512-v4b.png'
];

function emitStablePwaAssets() {
  return {
    name: 'emit-stable-pwa-assets',
    apply: 'build',
    async buildStart() {
      for (const fileName of stablePwaAssets) {
        this.emitFile({
          type: 'asset',
          fileName,
          source: await readFile(new URL(fileName, import.meta.url))
        });
      }
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [emitStablePwaAssets()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: true
  }
});
