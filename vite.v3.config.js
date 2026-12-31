import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';
import production from './vite.config.js';

export const PREVIEW_PAGE = '/v3.html';
const HISTORY_DATA = ['data/price-history.json', 'data/benchmark.json'];
const HOME = new Set(['/', '/index.html']);

/* V3 只读预览。独立端口与输出目录，不进生产产物。
   旧版首页一打开就会改写同源账本，仓库里的设计稿也是能运行的网页，所以这个地址下只有
   v3.html 可以作为网页送出。判断放在响应上：不管请求写成什么路径、被改写到哪个文件，
   只要将要送出的是网页而入口不是 v3.html，就改成 404。逐个列举危险路径总会漏。 */
export function onlyPreviewPage(request, response, next) {
  const [pathname] = request.url.split(/[?#]/);
  // 只读入口要把旧版标记当文本模块引入，那是脚本请求，送出的类型也是脚本
  const asModule = request.headers['sec-fetch-dest'] === 'script';
  if (pathname === PREVIEW_PAGE) { next(); return; }
  if (HOME.has(pathname) && !asModule) {
    response.writeHead(302, { Location: `${PREVIEW_PAGE}${request.url.slice(pathname.length)}`, 'Cache-Control': 'no-store' });
    response.end();
    return;
  }
  // 不接受「没变过」的答复，否则浏览器会拿以前缓存的旧版网页来用
  if (!asModule) { delete request.headers['if-none-match']; delete request.headers['if-modified-since']; }
  // 没有标明类型的文件按纯文本处理，不让浏览器自行猜成网页
  response.setHeader('X-Content-Type-Options', 'nosniff');

  const original = { writeHead: response.writeHead, write: response.write, end: response.end };
  let refused = false;
  response.writeHead = (status, ...rest) => {
    const headers = rest.find((item) => item && typeof item === 'object') || {};
    const named = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type');
    const type = String(named ? named[1] : response.getHeader('content-type') || '');
    // 找不到的地址也给同一句说明，不留空白页
    if (!/html/i.test(type) && !(status === 404 && !asModule)) return original.writeHead.call(response, status, ...rest);
    refused = true;
    response.getHeaderNames().forEach((name) => response.removeHeader(name));
    return original.writeHead.call(response, 404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  };
  const settle = () => { if (!response.headersSent) response.writeHead(response.statusCode); return refused; };
  response.write = (...args) => (settle() ? true : original.write.apply(response, args));
  response.end = (...args) => (settle()
    ? original.end.call(response, request.method === 'HEAD' ? undefined : `这里只有只读预览，请打开 ${PREVIEW_PAGE}\n`)
    : original.end.apply(response, args));
  next();
}

export default defineConfig({
  base: './',
  // 不认识的地址不回退到首页
  appType: 'mpa',
  // 复用生产配置的公共数据清单，避免两份名单走样
  plugins: [{
    name: 'v3-preview-page-only',
    configureServer: (server) => { server.middlewares.use(onlyPreviewPage); },
    configurePreviewServer: (server) => { server.middlewares.use(onlyPreviewPage); }
  }, {
    // 历年收益用的两份公开数据，只进 V3 的产物
    name: 'v3-history-data',
    async generateBundle() { for (const fileName of HISTORY_DATA) this.emitFile({ type: 'asset', fileName, source: await readFile(new URL(fileName, import.meta.url)) }); }
  }, ...production.plugins],
  server: { port: 5190, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5191, strictPort: true, host: '127.0.0.1' },
  build: { outDir: 'dist-v3', assetsDir: 'assets', target: 'es2022', rollupOptions: { input: 'v3.html' } }
});
