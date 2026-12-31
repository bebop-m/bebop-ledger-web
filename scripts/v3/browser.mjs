/* V3 验证脚本共用的浏览器启动。只用临时配置目录，不碰日常使用的 Chrome。 */
import { launch } from 'puppeteer-core';
import { existsSync } from 'node:fs';

const CANDIDATES = [
  process.env.V3_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome'
];

export async function openBrowser({ userDataDir } = {}) {
  const executablePath = CANDIDATES.find((path) => path && existsSync(path));
  if (!executablePath) throw new Error('未找到 Chrome 或 Edge，可用环境变量 V3_CHROME 指定路径');
  // 平时不传 userDataDir：puppeteer 会新建临时配置，关闭后自动清理
  return launch({ executablePath, headless: true, ...(userDataDir ? { userDataDir } : {}) });
}

/* 系统随机给的端口里，有几个被 Chrome 当作不安全，不肯打开。碰上就换一个 */
const UNSAFE = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
export async function listen(server) {
  for (;;) {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    const { port } = server.address();
    if (!UNSAFE.has(port)) return port;
    await new Promise((resolve) => { server.close(resolve); });
  }
}

export function parseArgs(argv = process.argv.slice(2)) {
  return Object.fromEntries(argv.map((item) => {
    const body = item.replace(/^--/, '');
    const at = body.indexOf('=');
    return at < 0 ? [body, true] : [body.slice(0, at), body.slice(at + 1)];
  }));
}
