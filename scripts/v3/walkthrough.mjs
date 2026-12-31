#!/usr/bin/env node
/* A2：在定稿原型上走四条任务，记录模拟触控下的步数、机器用时、热区、遮挡和返回。
   只打开定稿 HTML 与其内置演示数据。机器用时不代表真人用时，真机与真人项不在此判定。 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { openBrowser } from './browser.mjs';

const OUT = 'docs/V3交付/A批';
const URL_ = pathToFileURL('designs/bebop-v3-complete/index.html').href;
const SIZES = [[320, 700], [375, 812], [390, 844], [430, 932]];
const MIN = 44;

/* 一步 = [说明, 选择器, 点按后应出现的文字, 是否先改价格] */
const act = (name) => `.device [data-a="${name}"]`;
const nav = (name) => `.footnav [data-a="${name}"]`;
const SUBMIT = '.device form button[type=submit]';
const TASKS = [
  { id: 'T1', name: '解释本月变化', steps: [
    ['切到本月', act('range:1'), ['12,640', '10,000', '2,640']],
    ['打开变化说明', act('change'), ['净资产变化', '账面收益']],
    ['关闭', act('close'), ['368,420']] ] },
  { id: 'T2', name: '确认并撤销收息', steps: [
    ['点待核对派息', act('event:2026:8:0'), ['核对股息', '320', '12,392']],
    ['确认实收 312', SUBMIT, ['7,752', '368,732', '12,392']],
    ['撤销', act('undo'), ['7,440', '368,420', '12,400']] ] },
  { id: 'T3', name: '清仓后追查股息', steps: [
    ['进入持仓', nav('page:1'), ['持仓']],
    ['进入公司资料库', act('page:7'), ['已清仓']],
    ['切到已清仓', act('tab:2'), ['已清仓']],
    ['打开清仓公司', act('closed'), ['清仓后到账', '280', '2,480']],
    ['查看这笔到账', act('late'), ['280']],
    ['关闭', act('close'), ['清仓后到账']] ] },
  { id: 'T4', name: '补录交易并复核现金', steps: [
    ['点记一笔', nav('new'), ['校准现金', '核对到账']],
    ['选买入', act('page:12'), ['证券交易', '变更预览']],
    ['价格改为 20 后保存', SUBMIT, ['核对变更', '2,005.00'], '20'],
    ['关闭核对', act('doneCalc'), []],
    ['回到历程', nav('page:4'), []],
    ['打开资金流水', act('page:5'), ['30,420.60']] ] }
];

/* 目标可见面积、是否被别的元素盖住 */
const probe = (selector) => {
  const node = document.querySelector(selector);
  if (!node) return null;
  node.scrollIntoView({ block: 'nearest' });
  const box = node.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return {
    w: Math.round(box.width), h: Math.round(box.height),
    covered: !(hit && (node.contains(hit) || hit.contains(node))),
    inView: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
  };
};

await mkdir(`${OUT}/截图`, { recursive: true });
const report = { 说明: '模拟触控，Chrome 无头模式，已关闭动效。机器用时只用于发现卡顿，不代表真人用时。', 结果: [] };
let failed = 0;
/* 每个宽度用独立浏览器同时走。同一浏览器里的后台标签页会被节流，测出的用时不可信。 */
await Promise.all(SIZES.map(async ([width, height]) => {
  const browser = await openBrowser();
  try {
    for (const task of TASKS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await page.goto(URL_);
      const row = { 任务: `${task.id} ${task.name}`, 宽度: width, 点按次数: 0, 机器用时毫秒: 0, 达到预期: true, 热区不足: [], 遮挡: [], 横向溢出: [], 错误: errors };
      try {
        for (const [index, [label, selector, expected, price]] of task.steps.entries()) {
          await page.waitForSelector(selector, { timeout: 3000 });
          if (price) {
            await page.$eval('[name=price]', (node, value) => { node.value = value; node.dispatchEvent(new Event('input', { bubbles: true })); }, price);
            // 软键盘约占 300 像素：收窄可视高度后，输入框与保存按钮仍须能滚到可见处
            await page.setViewport({ width, height: height - 300, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
            for (const [what, target] of [['价格输入框', '[name=price]'], ['保存按钮', SUBMIT]]) {
              const seen = await page.evaluate(probe, target);
              if (!seen || seen.covered || !seen.inView) row.遮挡.push(`键盘弹出时：${what}`);
            }
            await page.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
          }
          const target = await page.evaluate(probe, selector);
          if (target.w < MIN || target.h < MIN) row.热区不足.push(`${label} ${target.w}×${target.h}`);
          if (target.covered) row.遮挡.push(label);
          const started = performance.now();
          await page.tap(selector);
          const text = await page.$eval('.device', (node) => node.innerText.replace(/\s/g, ''));
          row.机器用时毫秒 += performance.now() - started;
          row.点按次数 += 1;
          for (const value of expected) assert.ok(text.includes(value.replace(/\s/g, '')), `「${label}」后没有出现 ${value}`);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (overflow > 0) row.横向溢出.push(`${label} ${overflow}px`);
          if (width === 320 || width === 390) await page.screenshot({ path: `${OUT}/截图/${task.id}-${index + 1}-${width}.png` });
        }
        // 浏览器后退：定稿只在加载时改写一次地址，点按不进历史
        row.浏览器后退可用 = await page.evaluate(() => history.length > 2);
      } catch (error) { row.达到预期 = false; row.错误.push(error.message); }
      if (!row.达到预期 || row.错误.length) failed += 1;
      row.机器用时毫秒 = Math.round(row.机器用时毫秒);
      report.结果.push(row);
      await page.close();
    }
  } finally { await browser.close(); }
}));
report.结果.sort((left, right) => left.宽度 - right.宽度 || left.任务.localeCompare(right.任务));
await writeFile(`${OUT}/A2-走查数据.json`, `${JSON.stringify(report, null, 2)}\n`);
for (const row of report.结果) console.log(`${row.宽度} ${row.任务} ${row.达到预期 ? '达到预期' : '未达到'} · ${row.点按次数} 次点按 · ${row.机器用时毫秒}ms · 热区不足 ${row.热区不足.join('，') || '无'} · 遮挡 ${row.遮挡.join('，') || '无'} · 溢出 ${row.横向溢出.join('，') || '无'} · 后退 ${row.浏览器后退可用 ? '可用' : '不可用'}${row.错误.length ? ` · ${row.错误.join('；')}` : ''}`);
process.exit(failed ? 1 : 0);
