#!/usr/bin/env node
/* J2：分享里的持仓环形图，在真实浏览器里核对。npm run v3:share [-- --write] [--shots] [--only=比例,旧图]
   看的是画布上写的字、导出图片的像素和真正交给系统的那个文件。分享和下载都换成假的，不会真的发出去。只用合成账本。 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { openBrowser, parseArgs } from './browser.mjs';

const args = parseArgs(); const OUT = 'docs/V3交付/J批';
const SCREENS = [['外屏', 382, 580], ['内屏竖放', 626, 890], ['内屏横放', 890, 626], ['实测外屏', 668, 950], ['实测横放', 950, 668], ['小手机', 320, 568]];
const problems = []; const tally = {}; let count = 0; let origin = '';
const check = (scope, name, passed, detail = '') => { count += 1; tally[scope] = (tally[scope] || 0) + 1; if (!passed) problems.push(`${scope}：${name}${detail !== '' ? `（${String(detail).slice(0, 400)}）` : ''}`); };
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.v3 === 'ready');
/* 记下画布上写的字、环形的路径、收回的图片地址、交出去的文件。mode：success 分享成功，cancel 在系统面板里取消，save 没有分享面板 */
const WATCH = (mode) => {
  window.seen = { words: [], paths: [], made: [], gone: [], shared: [], saved: [] };
  const [make, drop] = [URL.createObjectURL, URL.revokeObjectURL]; URL.createObjectURL = function own(blob) { const url = make.call(this, blob); window.seen.made.push(url); return url; }; URL.revokeObjectURL = function own(url) { window.seen.gone.push(url); return drop.call(this, url); };
  const write = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function own(...all) { window.seen.words.push(String(all[0])); return write.apply(this, all); };
  const Shape = window.Path2D; window.Path2D = class extends Shape { constructor(...all) { super(...all); if (typeof all[0] === 'string') window.seen.paths.push(all[0]); } };
  const finish = HTMLCanvasElement.prototype.toBlob; window.slow = 0; HTMLCanvasElement.prototype.toBlob = function own(done, ...all) { return finish.call(this, (blob) => (window.slow ? setTimeout(done, window.slow, blob) : done(blob)), ...all); };
  Object.defineProperty(navigator, 'canShare', { value: () => mode !== 'save' });
  Object.defineProperty(navigator, 'share', { value: async (data) => { window.seen.shared.push({ keys: Object.keys(data), name: data.files[0].name, bytes: [...new Uint8Array(await data.files[0].arrayBuffer())].reduce((sum, one) => (sum * 31 + one) >>> 0, 7) }); if (mode === 'cancel') throw new DOMException('取消', 'AbortError'); } });
  HTMLAnchorElement.prototype.click = function own() { window.seen.saved.push(this.href); };
};
async function open(browser, { mode = 'success', width = 390, height = 844, scheme = 'light', year = 2026 } = {}) {
  const context = await browser.createBrowserContext(); const page = await context.newPage(); page.setDefaultTimeout(9000); page.problems = []; page.asked = [];
  page.on('pageerror', (error) => page.problems.push(error.message)); page.probed = new Set(); page.on('console', (message) => { if (message.type() === 'error' && !page.probed.has(message.location()?.url)) page.problems.push(message.text()); }); page.on('request', (request) => { const url = request.url(); if (!url.startsWith(`${origin}/`) && !/^(data|blob):/.test(url)) page.asked.push(url); });
  await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]); await page.evaluateOnNewDocument(WATCH, mode);
  await page.goto(`${origin}/v3.html?sample=normal#income`); await ready(page); await tap(page, `annual:${year}`); await tap(page, `share:${year}`); return page;
}
const settle = (page) => page.evaluate(() => new Promise((resolve) => { setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 90); setTimeout(resolve, 260); }));
const tap = async (page, action) => { await page.evaluate((name) => { const node = [...document.querySelectorAll(`[data-a="${name}"]`)].at(-1); if (!node) throw new Error(`找不到 ${name}`); node.click(); }, action); await settle(page); };
const text = (page, selector) => page.evaluate((name) => document.querySelector(name)?.innerText.replace(/\s+/g, ' ').trim() || '', selector);
const drawn = (page) => page.waitForFunction(() => { const button = document.querySelector('.layer[open] .send'); return button && !button.disabled; }, { polling: 50 });
const inspect = async (page) => { await page.evaluate(() => { window.seen.words = []; window.seen.paths = []; }); await tap(page, 'sheet:proof'); await drawn(page); return page.evaluate(async () => { const image = document.querySelector('.proof img'); await image.decode(); return { url: image.src, width: image.naturalWidth, height: image.naturalHeight, words: window.seen.words, paths: window.seen.paths.filter((one) => one.startsWith('M88') || /^M\d+\.\d{3} /.test(one)) }; }); };
/* 预览页不许发请求，读图都交给图片元素去解码，和别的脚本拿到旧地址时能做的一样 */
// 收回了的地址读不到，浏览器会记一条报错，那正是要的结果
const readable = (page, url) => (page.probed.add(url), page.evaluate((from) => { const image = new Image(); image.src = from; return image.decode().then(() => true, () => false); }, url));
const pixelsOf = (page, url) => page.evaluate(async (from) => { const image = new Image(); image.src = from; await image.decode(); const canvas = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight }); const pen = canvas.getContext('2d'); pen.drawImage(image, 0, 0); return pen.getImageData(0, 0, canvas.width, canvas.height).data.reduce((sum, one) => (Math.imul(sum, 31) + one) >>> 0, 7); }, url);
const end = async (scope, page) => { check(scope, '没有报错', !page.problems.length, page.problems[0]); check(scope, '没有往外发请求', !page.asked.length, page.asked[0]); await page.browserContext().close(); };
const NAME = /长江电力|招商银行|腾讯|茅台|\d{5,6}\.(SH|SZ|HK)/;

async function ratio(browser) {
  const scope = '比例'; const page = await open(browser); const names = await page.evaluate(() => [...document.querySelectorAll('.poster')].length);
  check(scope, '默认没有环形图，也没有名称开关', names === 1 && !(await page.$('.ring')) && !(await page.$('[data-a="toggle:names"]')) && Boolean(await page.$('[data-a="toggle:ratio"][aria-checked="false"]')));
  const plain = await inspect(page); check(scope, '默认的图还是 1080 × 1350，不含持仓', plain.width === 1080 && plain.height === 1350 && !plain.words.join(' ').includes('持仓') && !plain.paths.length, plain.words.join(' ')); check(scope, '检查单写明不包含', (await text(page, '.layer')).includes('公司与持仓 不包含')); await tap(page, 'close');
  await tap(page, 'toggle:ratio'); const rows = await page.$$eval('.ringRows li', (list) => list.map((node) => [...node.children].slice(1).map((one) => one.textContent.trim()))); const paths = await page.$$eval('.ringShape path', (list) => list.map((node) => node.getAttribute('d')));
  check(scope, '打开后先是匿名的', rows.length > 1 && rows[0][0] === '持仓一' && !NAME.test(await text(page, '.poster')), JSON.stringify(rows)); check(scope, '百分比加起来 100.0', Math.round(rows.reduce((sum, [, value]) => sum + parseFloat(value), 0) * 10) === 1000, JSON.stringify(rows));
  const made = await inspect(page); check(scope, '图变长，宽不变', made.width === 1080 && made.height > 1350, made.height); check(scope, '图上的字和预览逐项一样', rows.flat().every((word) => made.words.includes(word)) && made.words.includes('股票持仓') && made.words.includes(await text(page, '.ringShape small')), made.words.join(' ')); check(scope, '图上的环形和预览是同一条路径', JSON.stringify(made.paths) === JSON.stringify(paths), `${made.paths.length}/${paths.length}`); check(scope, '匿名时图上没有名称和代码', !NAME.test(made.words.join(' '))); check(scope, '检查单同步', /持仓比例 (前五大与其余|全部持仓) 公司名称 不显示/.test(await text(page, '.layer')), await text(page, '.layer'));
  await page.evaluate(() => document.querySelector('.layer .send').click()); await settle(page); const [sent] = await page.evaluate(() => window.seen.shared); check(scope, '交给系统的只有一个文件，文件名只有年份', JSON.stringify(sent.keys) === '["files"]' && sent.name === '波普账本-2026年回顾.png', JSON.stringify(sent));
  await tap(page, 'toggle:names'); check(scope, '打开名称后写公司名，不写代码', !(await text(page, '.ringRows')).includes('持仓一') && !/\d{5,6}\.(SH|SZ|HK)/.test(await text(page, '.poster')), await text(page, '.ringRows')); const named = await inspect(page); check(scope, '名称也进了图和检查单', !named.words.includes('持仓一') && (await text(page, '.layer')).includes('公司名称 显示')); await tap(page, 'close');
  check(scope, '名称和金额互不相干', !/¥/.test(await text(page, '.poster'))); await tap(page, 'toggle:reveal'); check(scope, '开金额不动比例', JSON.stringify(await page.$$eval('.ringRows b', (list) => list.map((node) => node.textContent.trim()))) === JSON.stringify(rows.map(([, value]) => value)));
  await tap(page, 'toggle:ratio'); check(scope, '关掉比例，图和名称开关都没了', !(await page.$('.ring')) && !(await page.$('[data-a="toggle:names"]'))); await tap(page, 'toggle:ratio'); check(scope, '再打开又是匿名', (await text(page, '.ringRows')).includes('持仓一') && Boolean(await page.$('[data-a="toggle:names"][aria-checked="false"]')));
  await tap(page, 'toggle:names'); await tap(page, 'back'); await tap(page, 'share:2026'); check(scope, '返回重进，名称不沿用', !(await page.$('[data-a="toggle:names"][aria-checked="true"]')) && !NAME.test(await text(page, '.poster')));
  if (!(await page.$('.ring'))) await tap(page, 'toggle:ratio'); await tap(page, 'toggle:names'); await tap(page, 'back'); await page.evaluate(() => history.forward()); await settle(page); await settle(page); check(scope, '按前进键回来也不沿用', !NAME.test(await text(page, '.poster')) && !(await page.$('[data-a="toggle:names"][aria-checked="true"]'))); await end(scope, page);
}
async function masked(browser) {
  const scope = '遮罩'; const page = await open(browser); await tap(page, 'mask'); const bare = await inspect(page); const first = await pixelsOf(page, bare.url); await tap(page, 'close'); await tap(page, 'mask');
  for (const key of ['ratio', 'names', 'reveal']) await tap(page, `toggle:${key}`); const open_ = await inspect(page); check(scope, '全开时图上有名称和金额', open_.height > 1350 && open_.words.some((word) => word.includes('¥'))); 
  await page.evaluate(() => document.querySelector('[data-a="mask"]').click()); await settle(page); await drawn(page); check(scope, '开着检查单时隐藏金额，原来的图马上读不到', !(await readable(page, open_.url))); check(scope, '检查单跟着变成不包含', (await text(page, '.layer')).includes('公司与持仓 不包含')); await tap(page, 'close');
  check(scope, '页面里没有环形、名称、百分比和行数', await page.evaluate(() => !document.querySelector('.ring, .ringRows, [class^=rank]') && !/[%¥]|持仓/.test(document.querySelector('main').innerText)), await text(page, 'main'));
  const shut = await inspect(page); check(scope, '图和从没打开过时一样大', shut.height === bare.height && !shut.paths.length); check(scope, '每个像素都一样', await pixelsOf(page, shut.url) === first); await tap(page, 'close');
  await tap(page, 'mask'); check(scope, '取消隐藏后名称要重新选', !NAME.test(await text(page, '.poster')) && !(await page.$('[data-a="toggle:names"][aria-checked="true"]'))); await end(scope, page);
}
async function leftovers(browser) {
  const scope = '旧图';
  await Promise.all(['cancel', 'success', 'save'].map(async (mode) => {
    const page = await open(browser, { mode }); for (const key of ['ratio', 'names', 'reveal']) await tap(page, `toggle:${key}`); const { url } = await inspect(page); check(scope, `${mode}：打开检查时不会自己分享或下载`, await page.evaluate(() => !window.seen.shared.length && !window.seen.saved.length)); check(scope, `${mode}：检查时读得到`, await readable(page, url));
    await page.evaluate(() => document.querySelector('.layer .send').click()); await settle(page); const sent = await page.evaluate(() => [window.seen.shared.length, window.seen.saved.length]); check(scope, `${mode}：点一次交出去一次`, JSON.stringify(sent) === (mode === 'save' ? '[0,1]' : '[1,0]'), sent.join());
    if (await page.$('.layer[open] .proof')) await tap(page, 'close'); check(scope, `${mode}：关掉后旧图读不到，地址都收回`, !(await readable(page, url)) && await page.evaluate(() => window.seen.made.every((one) => window.seen.gone.includes(one)))); await end(scope, page);
  }));
  // 图还没画完就关掉、马上再开，晚到的那张不能顶替新的
  const page = await open(browser); await tap(page, 'toggle:ratio'); await tap(page, 'toggle:names'); await tap(page, 'toggle:reveal'); await page.evaluate(() => { window.slow = 900; }); await tap(page, 'sheet:proof'); await tap(page, 'close'); await page.evaluate(() => { window.slow = 0; }); await tap(page, 'toggle:ratio'); await tap(page, 'toggle:reveal'); const fresh = await inspect(page); await new Promise((resolve) => { setTimeout(resolve, 1000); });
  check(scope, '晚到的旧图被丢掉', await page.evaluate((url) => document.querySelector('.proof img').src === url && window.seen.made.length === 1, fresh.url) && fresh.height === 1350); await tap(page, 'close'); check(scope, '关掉后没有留下任何图', await page.evaluate(() => window.seen.made.every((one) => window.seen.gone.includes(one)))); await end(scope, page);
}
/* 直接调用画图的那个函数，喂七只和很长的名字，数像素 */
async function pixels(browser) {
  const scope = '像素'; const LONG = '合成名称特别特别长的一家控股集团股份有限公司专门用来看换行和省略的效果到底怎么样';
  for (const scheme of ['light', 'dark']) {
    const page = await open(browser, { scheme }); const parts = [400, 250, 150, 80, 60, 60]; const labels = [LONG, 'Very Long Synthetic Holdings International Limited', '持仓三', '持仓四', '持仓五', '其余'];
    const found = await page.evaluate(async (tenths, names) => {
      const { drawPoster, RING } = await import('/src/ui/poster.js'); const rows = tenths.map((value, index) => ({ label: names[index], tenths: value, rest: index === 5, share: `${(value / 10).toFixed(1)}%` })); const words = { title: '2025 年投资回顾', span: '全年 · 人民币', main: '+1.00%', mainNote: '收益率', bars: [{ label: '2025', rate: 0.01 }], figures: [['账面收益', '••••']] };
      window.seen.words = []; const blob = await drawPoster({ ...words, ring: { date: '12 月 31 日', rows } }); const written = [...window.seen.words]; const base = await drawPoster(words); const [image, plain] = await Promise.all([blob, base].map((one) => createImageBitmap(one)));
      const read = (one) => { const canvas = Object.assign(document.createElement('canvas'), { width: one.width, height: one.height }); const pen = canvas.getContext('2d'); pen.drawImage(one, 0, 0); return pen.getImageData(0, 0, one.width, one.height).data; }; const data = read(image); const other = read(plain);
      const style = getComputedStyle(document.documentElement); const rgb = (name) => { const hex = style.getPropertyValue(name).trim().replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3'); return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)); }; const tones = ['--rank1', '--rank2', '--rank3', '--rank4', '--rank5'].map(rgb);
      const [cx, cy] = [180 * 3, (462 + 88) * 3]; const counts = [0, 0, 0, 0, 0]; let all = 0; const hits = tenths.map(() => 0); let from = 0; const turns = tenths.map((value) => { const start = from; from += value / 1000; return [start, from]; });
      for (let y = cy - 270; y < cy + 270; y += 1) for (let x = cx - 270; x < cx + 270; x += 1) { const radius = Math.hypot(x - cx, y - cy) / 3; if (radius > RING.size / 2 - 1.5 || radius < RING.size / 2 - RING.width + 1.5) continue; all += 1; const at = (y * image.width + x) * 4; const tone = tones.findIndex((one) => one.every((value, index) => Math.abs(value - data[at + index]) < 3)); const turn = ((Math.atan2(x - cx, cy - y) / Math.PI / 2) + 1) % 1; if (tone >= 0) { counts[tone] += 1; if (turn >= turns[tone][0] && turn <= turns[tone][1]) hits[tone] += 1; } }
      let same = true; const rowsSame = Math.min(other.length, 436 * 3 * image.width * 4); for (let at = 0; at < rowsSame && same; at += 1) same = Math.abs(data[at] - other[at]) <= 40;
      const gray = [...tones, rgb('--rest')].map(([r, g, b]) => { const line = (value) => { const own = value / 255; return own <= 0.04045 ? own / 12.92 : ((own + 0.055) / 1.055) ** 2.4; }; return 0.2126 * line(r) + 0.7152 * line(g) + 0.0722 * line(b); });
      return { written, height: image.height, plain: plain.height, shares: counts.map((one) => one / all * 1000), inside: counts.every((one, index) => one > 0 && hits[index] / one > 0.995), same, contrast: gray.slice(0, 5).map((one, index) => { const [high, low] = [one, gray[index + 1]].sort((left, right) => right - left); return (high + 0.05) / (low + 0.05); }) };
    }, parts, labels);
    check(scope, `${scheme}：每段的面积和百分比一致`, found.shares.every((value, index) => Math.abs(value - parts[index]) < 12), found.shares.map((one) => one.toFixed(0)).join()); check(scope, `${scheme}：每个颜色都在自己那一段里`, found.inside); check(scope, `${scheme}：没有环形的部分不受影响`, found.plain === 1350 && found.same); check(scope, `${scheme}：相邻两段转成黑白也分得开`, found.contrast.every((value) => value >= 1.5), found.contrast.map((one) => one.toFixed(2)).join());
    const at = found.written.findIndex((word) => word.startsWith('合成名称')); check(scope, `${scheme}：长名字折成两行`, LONG.startsWith(found.written[at]) && found.written[at + 1].length > 1, found.written.slice(at, at + 2).join(' / ')); check(scope, `${scheme}：英文长名写全`, 'VeryLongSyntheticHoldingsInternationalLimited' === found.written.slice(at + 3, at + 5).join('').replaceAll(' ', ''), found.written.slice(at, at + 6).join(' / ')); await end(scope, page);
  }
}
async function sizes(browser) {
  const scope = '尺寸';
  const look = async (page, name) => { const { wide, out, small } = await page.evaluate(() => { const nodes = [...document.querySelectorAll('main *, .layer *')].filter((node) => { const rect = node.getBoundingClientRect(); return rect.width && rect.right > innerWidth + 1; }); return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, out: nodes[0]?.outerHTML.slice(0, 100) || '', small: [...document.querySelectorAll('main button, .layer button')].filter((node) => { const { height } = node.getBoundingClientRect(); return height && height < 42; }).map((node) => node.outerHTML.slice(0, 80))[0] || '' }; }); check(scope, `${name} 不横向滚动、不出界、够大`, wide <= 0 && !out && !small, `${wide} ${out} ${small}`); };
  for (const batch of [SCREENS.slice(0, 3), SCREENS.slice(3)]) await Promise.all(batch.map(async ([label, width, height], index) => {
    const page = await open(browser, { width, height, scheme: index % 2 ? 'dark' : 'light' }); await tap(page, 'toggle:ratio'); await tap(page, 'toggle:names'); await tap(page, 'toggle:reveal'); await look(page, label);
    const side = await page.evaluate(() => { const [shape, rows] = ['.ringShape', '.ringRows'].map((name) => document.querySelector(name).getBoundingClientRect()); return rows.top < shape.bottom - 10; }); if (width < 600) check(scope, `${label} 图例和上面的数字左右对齐`, await page.evaluate(() => { const [rows, stats] = ['.ringRows i', '.poster .stats'].map((name) => document.querySelector(name).getBoundingClientRect()); return Math.abs(rows.left - stats.left) < 2; })); check(scope, `${label} ${width >= 600 ? '左右排' : '上下排'}`, side === width >= 600);
    await tap(page, 'sheet:proof'); await drawn(page); await look(page, `${label} 检查`); check(scope, `${label} 按钮不滚动就看得到`, await page.evaluate(() => { const rect = document.querySelector('.send').getBoundingClientRect(); return rect.bottom <= innerHeight + 1 && rect.top >= 0; })); await tap(page, 'close');
    await page.setViewport({ width: height, height: width, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await settle(page); check(scope, `${label} 转过来还在，选的没变`, Boolean(await page.$('.ring')) && Boolean(await page.$('[data-a="toggle:names"][aria-checked="true"]'))); await look(page, `${label} 转过来`); await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; }); await settle(page); await look(page, `${label} 大字`); await end(scope, page);
  }));
}
async function shots(browser) {
  const out = `${OUT}/J2截图`; await mkdir(out, { recursive: true });
  for (const [name, width, height, scheme] of [['手机-浅', 390, 844, 'light'], ['外屏-深', 382, 580, 'dark'], ['内屏-浅', 668, 950, 'light']]) {
    const page = await open(browser, { width, height, scheme }); const shot = async (what, full = false) => { await page.evaluate(() => { document.activeElement?.blur(); document.querySelector('.toast')?.remove(); }); await settle(page); await page.screenshot({ path: `${out}/${what}-${name}.png`, fullPage: full }); };
    await tap(page, 'toggle:ratio'); await shot('匿名比例', true); await tap(page, 'toggle:names'); await tap(page, 'toggle:reveal'); await shot('名称与金额', true); await tap(page, 'sheet:proof'); await drawn(page); await shot('检查');
    const data = await page.evaluate(async () => { const image = document.querySelector('.proof img'); await image.decode(); const canvas = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight }); canvas.getContext('2d').drawImage(image, 0, 0); return canvas.toDataURL('image/png').split(',')[1]; }); await writeFile(`${out}/导出的图-${name}.png`, Buffer.from(data, 'base64')); await tap(page, 'close'); await tap(page, 'mask'); await shot('隐藏金额', true); await page.browserContext().close();
  }
}

const groups = { 比例: ratio, 遮罩: masked, 旧图: leftovers, 像素: pixels, 尺寸: sizes }; const only = String(args.only || '').split(/[,，]/).filter(Boolean); const evidence = {}; let server; let browser;
try {
  server = await createServer({ configFile: 'vite.v3.config.js', logLevel: 'error', server: { host: '127.0.0.1', port: 5331, strictPort: false, hmr: false } }); await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`; browser = await openBrowser();
  const queue = Object.entries(groups).filter(([name]) => (!only.length || only.includes(name)) && args.shots !== 'only');
  await Promise.all([0, 1].map(async () => { while (queue.length) { const [name, run] = queue.shift(); const started = Date.now(); await run(browser).catch((error) => check(name, '走完', false, error.message.split('\n')[0])); evidence[name] = { 检查: tally[name] || 0, 问题: problems.filter((item) => item.startsWith(`${name}：`)).length }; console.log(`${name}：${evidence[name].检查} 项，问题 ${evidence[name].问题}，${((Date.now() - started) / 1000).toFixed(1)} 秒`); } }));
  if (args.shots) await shots(browser);
  if (args.write && !only.length) { await mkdir(OUT, { recursive: true }); await writeFile(`${OUT}/J2-浏览器证据.json`, `${JSON.stringify({ 说明: '无头浏览器与合成账本。核对画布文字、导出像素和交给系统的文件；分享与下载都是假的，没有发出去。', 检查: count, 问题: problems, 分组: evidence }, null, 2)}\n`); }
} finally { await browser?.close(); await server?.close(); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : `\n全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
