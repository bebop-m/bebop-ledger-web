#!/usr/bin/env node
/* A1：核验定稿未被改动，且路由清单与原件逐画面对得上。
   1) 39 个文件的 SHA-256  2) 18 组 54 画面的名称与顺序
   3) 每个画面浅深两色均可打开  4) 任务编号、旧页面键全部有效且无遗漏 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { openBrowser, parseArgs } from './browser.mjs';
import { PAGE_KEYS } from '../../src/constants.js';

const DESIGN = 'designs/bebop-v3-complete/index.html';
const problems = [];

const manifest = (await readFile('docs/V3设计基线.sha256', 'utf8')).split(/\r?\n/).filter(Boolean);
for (const line of manifest) {
  const [, expected, path] = /^([0-9a-f]{64})\s+(.+)$/.exec(line.trim()) || [];
  if (!path) { problems.push(`清单行无法解析：${line}`); continue; }
  const actual = createHash('sha256').update(await readFile(path)).digest('hex');
  if (actual !== expected) problems.push(`指纹不符：${path}`);
}

const routes = JSON.parse(await readFile('docs/V3交付/A批/A1-路由清单.json', 'utf8'));
const csv = await readFile('docs/V3开发任务清单.csv', 'utf8');
const taskIds = new Set([...csv.matchAll(/^﻿?"([A-I]\d)"/gm)].map((match) => match[1]));
const usedLegacy = new Set();

const browser = await openBrowser();
let opened = 0;
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(pathToFileURL(DESIGN).href);
  // 原型的 groups 是脚本顶层常量，可直接求值；以它为准，不以清单为准
  const source = await page.evaluate('groups.map(([code, name, frames, pages]) => ({ code, name, frames: frames.split(" · "), count: pages.length }))');

  if (source.length !== routes.groups.length) problems.push(`组数不符：原件 ${source.length}，清单 ${routes.groups.length}`);
  for (const [index, group] of source.entries()) {
    const mapped = routes.groups[index];
    if (!mapped || mapped.code !== group.code || mapped.name !== group.name) { problems.push(`第 ${index + 1} 组不符：${group.name}`); continue; }
    const names = mapped.frames.map((frame) => frame.name);
    if (JSON.stringify(names) !== JSON.stringify(group.frames)) problems.push(`${group.name} 的画面名称或顺序不符`);
    for (const frame of mapped.frames) {
      if (!frame.target || !frame.gap) problems.push(`${group.name} / ${frame.name} 缺目标入口或差异说明`);
      frame.tasks.forEach((id) => { if (!taskIds.has(id)) problems.push(`${frame.name} 引用了不存在的任务 ${id}`); });
      frame.legacy.forEach((key) => {
        if (key.includes(':')) return;
        if (!PAGE_KEYS.has(key)) problems.push(`${frame.name} 引用了不存在的旧页面 ${key}`);
        usedLegacy.add(key);
      });
    }
    for (let frame = 0; frame < group.count; frame += 1) {
      for (const night of [false, true]) {
        const text = await page.evaluate(`(() => { S.night = ${night}; switchScene(${index}, ${frame}); return document.querySelector('.device .main').innerText.trim(); })()`);
        if (text.length < 20) problems.push(`${group.name} 第 ${frame + 1} 个画面内容为空`);
        else opened += 1;
      }
    }
  }
  errors.forEach((message) => problems.push(`原型脚本错误：${message}`));
} finally { await browser.close(); }

PAGE_KEYS.forEach((key) => {
  if (!usedLegacy.has(key)) problems.push(`旧页面 ${key} 没有映射到任何画面`);
  if (!routes['旧页面键映射'][key]) problems.push(`旧页面 ${key} 缺映射说明`);
});

if (parseArgs().write && !problems.length) {
  const LABEL = { home: '总览', holdings: '持仓', dividends: '股息', income: '收益', records: '记录', fundamentals: '基本面', annual: '年度回顾' };
  const old = (key) => (key.startsWith('modal:') ? `弹层 ${key.slice(6)}` : key.startsWith('hidden:') ? '无可见入口（隐藏的导入按钮）' : `${LABEL[key]} \`#${key}\``);
  const lines = ['# A1　设计与入口映射', '',
    '由 `npm run v3:design -- --write` 从 [A1-路由清单.json](A1-路由清单.json) 生成，改内容请改清单。定稿原件未改动。', '',
    '## 七个旧页面键', '', '| 旧键 | V3 位置 | 说明 |', '| --- | --- | --- |',
    ...Object.entries(routes['旧页面键映射']).map(([key, item]) => `| \`${key}\` | ${item.目标} | ${item.说明} |`), '',
    '## 18 组 54 画面', ''];
  routes.groups.forEach((group, index) => {
    lines.push(`### ${String(index + 1).padStart(2, '0')}　${group.name}　\`#${group.code}\``, '', '| 画面 | 现有入口 | 目标入口 | 缺失能力或差异 | 任务 |', '| --- | --- | --- | --- | --- |');
    group.frames.forEach((frame) => lines.push(`| ${frame.name} | ${frame.legacy.map(old).join('、') || '无'} | ${frame.target} | ${frame.gap} | ${frame.tasks.join('、')} |`));
    lines.push('');
  });
  await writeFile('docs/V3交付/A批/A1-设计与入口映射.md', `${lines.join('\n').trimEnd()}\n`);
}

const covered = new Set(routes.groups.flatMap((group) => group.frames.flatMap((frame) => frame.tasks)));
console.log(JSON.stringify({
  定稿文件: manifest.length, 组: routes.groups.length,
  画面: routes.groups.reduce((sum, group) => sum + group.frames.length, 0),
  浅深色打开成功: opened, 旧页面键: PAGE_KEYS.size,
  未出现在画面映射里的任务: [...taskIds].filter((id) => !covered.has(id)),
  问题: problems
}, null, 2));
process.exit(problems.length ? 1 : 0);
