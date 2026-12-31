#!/usr/bin/env node
/* I3：准备真正要发布的那份代码。npm run v3:release-tree -- --out=新目录 [--base=origin/main] [--source=HEAD]
   在新目录里从线上最新的提交出发，只放进 V3 要用的代码，做成一个提交。开发分支的历史、交付说明、设计稿和标普数据都不带，
   行情沿用线上最新的。只在本机准备，不推送，也不改这个仓库。新目录没有远端地址，要推送得另外写明。 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './browser.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)); const args = parseArgs();
const stop = (text) => { console.log(text); process.exit(2); };
if (typeof args.out !== 'string') stop('写明放到哪里：--out=新目录');
const out = resolve(args.out); const inside = relative(ROOT, out); if (existsSync(out)) stop('这个目录已经有了，换一个新的'); if (!inside.startsWith('..') && !isAbsolute(inside)) stop('放在项目以外的目录');
const git = (dir, ...rest) => execFileSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...rest], { maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const [base, source] = [args.base || 'origin/main', args.source || 'HEAD'].map((name) => git(ROOT, 'rev-parse', `${name}^{commit}`));
/* 逐项写明带什么。没写的都留在开发分支 */
const TAKE = ['src', 'scripts', 'tests', 'release', 'index.html', 'v3.html', 'package.json', 'package-lock.json', 'vite.config.js', 'vite.v3.config.js', 'vite.release.config.js', '.gitignore', 'README.md', 'data/price-history.json'];
const DRAFTS = 'docs/V3交付/I批/I3-拟改工作流'; const PRIVATE_FLOW = 'settle-private-portfolio.yml'; // 这一份属于私有仓

git(ROOT, 'clone', '-q', '--no-checkout', '--no-tags', ROOT, out); git(out, 'remote', 'remove', 'origin');
git(out, 'fetch', '-q', ROOT, base); git(out, 'fetch', '-q', ROOT, source); git(out, 'checkout', '-q', '-B', 'release-v3', base);
git(out, 'restore', `--source=${source}`, '--staged', '--worktree', '--', ...TAKE);
// 线上已经攒着历史价的，沿用线上的，不拿分支上旧的盖掉
if (git(out, 'ls-tree', '--name-only', base, '--', 'data/price-history.json')) git(out, 'checkout', base, '--', 'data/price-history.json');
git(out, 'restore', `--source=${source}`, '--worktree', '--', DRAFTS);
for (const name of await readdir(join(out, DRAFTS))) if (name !== PRIVATE_FLOW) { await copyFile(join(out, DRAFTS, name), join(out, '.github/workflows', name)); git(out, 'add', '--', `.github/workflows/${name}`); }
git(out, 'clean', '-fdq', '--', 'docs'); git(out, 'commit', '-q', '-m', 'feat: publish the V3 ledger');
const changed = git(out, 'diff', '--name-only', base, 'HEAD').split('\n'); const count = Number(git(out, 'rev-list', '--count', `${base}..HEAD`));
const stray = changed.filter((name) => /^(docs|designs|output|\.claude)\/|^data\/(?!price-history\.json$)/.test(name));
console.log(`已准备好：在 ${base.slice(0, 7)} 上加了 ${count} 个提交，改动 ${changed.length} 个文件。没有推送`);
if (count !== 1 || stray.length || git(out, 'remote')) { console.log(`不能用：${stray.join('、') || '提交数或远端不对'}`); process.exit(1); }
