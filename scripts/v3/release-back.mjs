#!/usr/bin/env node
/* I3-02：把发布撤回，准备切换前的旧版。npm run v3:release-back -- --out=新目录 [--live=origin/main]
   从线上最新的提交出发，撤销那一个发布提交。上线以后每天的自动更新会改历史价，直接撤销会冲突：这里留下最新的历史价，别的照撤。
   只认得数据文件的改动。上线以后又改过代码、有别的冲突、已经撤过的，都停下来，不猜。
   只在本机的新目录里做，不推送，也不改这个仓库。重新放上旧版要用户另外同意，见发布手册第五节。 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './browser.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)); const args = parseArgs();
const stop = (text, code = 1) => { console.log(text); process.exit(code); };
if (typeof args.out !== 'string') stop('写明放到哪里：--out=新目录', 2);
const out = resolve(args.out); const inside = relative(ROOT, out); if (existsSync(out)) stop('这个目录已经有了，换一个新的', 2); if (!inside.startsWith('..') && !isAbsolute(inside)) stop('放在项目以外的目录', 2);
const run = (dir, ...rest) => execFileSync('git', ['-C', dir, '-c', 'core.quotePath=false', '-c', 'core.autocrlf=false', ...rest], { maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const lines = (text) => text.split('\n').filter(Boolean);
const SUBJECT = 'feat: publish the V3 ledger';
/* 发布时新加、上线以后自动更新会接着写的。旧版用不到，但攒下来的不丢 */
const GROWING = ['data/price-history.json', 'data/benchmark.json'];

const live = run(ROOT, 'rev-parse', `${args.live || 'origin/main'}^{commit}`);
const commits = lines(run(ROOT, 'log', '--first-parent', '--format=%H %s', live)).map((line) => [line.slice(0, 40), line.slice(41)]);
const at = commits.findIndex(([, subject]) => subject === SUBJECT); if (at < 0) stop('线上没有找到 V3 的发布提交');
const [release] = commits[at]; const before = run(ROOT, 'rev-parse', `${release}^`);
if (commits.slice(0, at).some(([hash]) => run(ROOT, 'show', '-s', '--format=%B', hash).includes(`This reverts commit ${release}`))) stop('这次发布已经撤回过了');
const since = lines(run(ROOT, 'diff', '--name-only', release, live)); const strange = since.filter((name) => !/^data\/[\w-]+\.json$/.test(name));
if (strange.length) stop(`上线以后还改过数据以外的文件，先看清是谁改的，再决定怎么撤：\n${strange.join('\n')}`);

run(ROOT, 'clone', '-q', '--no-checkout', '--no-tags', ROOT, out); run(out, 'remote', 'remove', 'origin'); run(out, 'fetch', '-q', ROOT, live); run(out, 'config', 'core.autocrlf', 'false'); run(out, 'checkout', '-q', '-B', 'back', live);
try { run(out, 'revert', '--no-commit', release); } catch { /* 冲突在下面逐个看 */ }
const clashes = lines(run(out, 'diff', '--name-only', '--diff-filter=U')); const unknown = clashes.filter((name) => !GROWING.includes(name));
if (unknown.length) stop(`有认不出的冲突，没有往下做：\n${unknown.join('\n')}`);
const kept = GROWING.filter((name) => since.includes(name) && run(out, 'ls-tree', '--name-only', live, '--', name));
for (const name of kept) run(out, 'checkout', live, '--', name);
if (lines(run(out, 'diff', '--name-only', '--diff-filter=U')).length) stop('还有没处理完的冲突，没有往下做');
run(out, 'commit', '-q', '-m', `Revert "${SUBJECT}"\n\nThis reverts commit ${release}.`);

/* 撤完再独立核对一遍：代码和流程逐字等于切换前，数据逐字等于线上最新 */
const problems = [];
const code = lines(run(out, 'diff', '--name-only', before, 'HEAD', '--', '.', ':(exclude)data')); if (code.length) problems.push(`和切换前的代码不同：${code.join('、')}`);
const gone = new Set(lines(run(out, 'diff', '--name-only', '--diff-filter=A', before, release, '--', 'data')).filter((name) => !kept.includes(name)));
const data = lines(run(out, 'diff', '--name-only', live, 'HEAD', '--', 'data')).filter((name) => !gone.has(name)); if (data.length) problems.push(`数据和线上最新的不同：${data.join('、')}`);
if (run(out, 'status', '--porcelain') || existsSync(resolve(out, '.git/REVERT_HEAD'))) problems.push('还有没提交的内容');
if (run(out, 'rev-parse', 'HEAD^') !== live || run(out, 'remote')) problems.push('提交或远端不对');
if (problems.length) stop(`不能用：\n${problems.join('\n')}`);
console.log(`已准备好：在 ${live.slice(0, 7)} 上撤回了 ${release.slice(0, 7)}。代码和流程与切换前逐字相同，数据是线上最新的${kept.length ? `，历史价留着（${kept.join('、')}）` : ''}。没有推送`);
