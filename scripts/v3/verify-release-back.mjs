#!/usr/bin/env node
/* I3-02：撤回发布的演练。npm run v3:undo-drill
   在临时目录里另做一个仓库当作线上，发布、模拟每天的自动更新，再撤回，旧版要能测试、能构建。不联网，没有远端，不碰这个仓库。 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { cp, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)); const temp = await realpath(mkdtempSync(join(tmpdir(), 'bebop-v3-undo-'))); const HISTORY = 'data/price-history.json'; const FLOWS = '.github/workflows';
const problems = []; let count = 0; const check = (name, passed, detail = '') => { count += 1; if (!passed) problems.push(`${name}${detail ? `（${String(detail).slice(0, 400)}）` : ''}`); };
const env = { ...process.env, GIT_AUTHOR_NAME: 'drill', GIT_AUTHOR_EMAIL: 'drill@example.invalid', GIT_COMMITTER_NAME: 'drill', GIT_COMMITTER_EMAIL: 'drill@example.invalid', PYTHONDONTWRITEBYTECODE: '1' };
const git = (dir, ...rest) => execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false', ...rest], { env, maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const node = (cwd, ...rest) => new Promise((done) => { execFile(process.execPath, rest, { cwd, env, maxBuffer: 1e9 }, (error, stdout, stderr) => done({ code: error ? error.code || 1 : 0, text: `${stdout}${stderr}` })); });
const at = (name) => join(temp, name); const read = (dir, name) => readFileSync(join(dir, name), 'utf8'); const source = at('source');
const back = (live, out) => node(source, 'scripts/v3/release-back.mjs', `--out=${at(out)}`, `--live=${live}`);
/* 从 from 出发另走一条线，改几个文件再提交，返回提交号 */
const commit = (from, message, change) => { git(source, 'checkout', '-q', '--detach', from); change(source); git(source, 'add', '-A'); git(source, 'commit', '-q', '-m', message); return git(source, 'rev-parse', 'HEAD'); };
const links = [];
try {
  /* 线上：在有正式入口的代码里去掉 V3 新加的，得到“切换前”。发布分支上没有开发历史时就用发布提交的上一个 */
  git(ROOT, 'clone', '-q', '--no-tags', ROOT, source); git(source, 'remote', 'remove', 'origin'); git(source, 'checkout', '-q', '-B', 'work');
  const deps = await realpath(join(ROOT, 'node_modules')); const link = (dir) => { writeFileSync(join(dir, '.git/info/exclude'), 'node_modules\n'); symlinkSync(deps, join(dir, 'node_modules'), 'junction'); links.push(join(dir, 'node_modules')); }; link(source);
  for (const name of git(ROOT, 'ls-files', '-m', '-o', '--exclude-standard', '--', 'scripts', 'src', 'tests', 'docs/V3交付', 'package.json').split('\n').filter((item) => item && !item.startsWith('"'))) if (existsSync(join(ROOT, name))) { await mkdir(dirname(join(source, name)), { recursive: true }); await cp(join(ROOT, name), join(source, name)); }
  git(source, 'add', '-A'); if (git(source, 'status', '--porcelain')) git(source, 'commit', '-q', '-m', 'work'); const work = git(source, 'rev-parse', 'HEAD');
  const { OLD } = await import('./lib/old-site.mjs'); const base = git(source, 'rev-parse', OLD);
  let live;
  if (existsSync(join(source, 'docs/V3交付'))) { const made = await node(source, 'scripts/v3/release-tree.mjs', `--out=${at('release')}`, `--base=${base}`, `--source=${work}`); check('做得出发布提交', made.code === 0, made.text); git(source, 'fetch', '-q', at('release'), 'release-v3'); live = git(source, 'rev-parse', 'FETCH_HEAD'); } else live = work;
  const before = git(source, 'rev-parse', `${live}^`); git(source, 'checkout', '-q', '--detach', work);

  /* 1 ── 发布后马上撤：和切换前逐字相同 */
  const now = await back(live, 'now'); check('马上撤回', now.code === 0, now.text); check('整棵树和切换前相同', git(at('now'), 'rev-parse', 'HEAD^{tree}') === git(source, 'rev-parse', `${before}^{tree}`));

  /* 2 ── 过了两天：历史价真的用那个脚本更新两次，中间穿插行情、基本面和名单 */
  let tip = live; const added = [];
  for (const step of [1, 2]) {
    tip = commit(tip, 'chore: refresh market data', (dir) => { const market = JSON.parse(read(dir, 'data/market.json')); const last = JSON.parse(read(dir, HISTORY)).dates.at(-1); market.updatedAt = new Date(Date.parse(`${last}T04:00:00Z`) + 86400000).toISOString(); Object.values(market.quotes)[0].price = 100 + step; writeFileSync(join(dir, 'data/market.json'), JSON.stringify(market, null, 2)); });
    tip = commit(tip, 'chore: refresh history data', (dir) => { execFileSync('python', ['scripts/update_price_history.py'], { cwd: dir, env }); added.push(JSON.parse(read(dir, HISTORY)).dates.at(-1)); });
  }
  tip = commit(tip, 'chore: refresh fundamentals data', (dir) => { for (const name of ['data/fundamentals.json', 'data/watchlist.json']) writeFileSync(join(dir, name), JSON.stringify({ ...JSON.parse(read(dir, name)), drill: true })); });
  let raw = ''; try { git(source, 'checkout', '-q', '--detach', tip); git(source, 'revert', '--no-edit', live); } catch { raw = git(source, 'status', '--porcelain', '--', HISTORY); git(source, 'revert', '--abort'); } check('负对照：直接撤回确实会冲突', raw.startsWith('UD'), raw);
  git(source, 'checkout', '-q', '--detach', work); const late = await back(tip, 'late'); const dir = at('late'); check('两天后撤回', late.code === 0, late.text);
  if (late.code === 0) {
    check('没有没合完的文件', !git(dir, 'ls-files', '-u') && !git(dir, 'status', '--porcelain')); check('代码和切换前逐字相同', !git(dir, 'diff', '--name-only', before, 'HEAD', '--', '.', ':(exclude)data'));
    check('切换后的行情、基本面和名单都在', ['market', 'fundamentals', 'watchlist', 'report_calendar'].every((name) => git(dir, 'rev-parse', `HEAD:data/${name}.json`) === git(dir, 'rev-parse', `${tip}:data/${name}.json`)));
    const dates = JSON.parse(read(dir, HISTORY)).dates; check('攒下的历史价都在', new Set(added).size === 2 && added.every((day) => dates.includes(day)), added.join()); const flows = (ref) => git(dir, 'ls-tree', '-r', ref, '--', FLOWS); check('旧的工作流恢复，新加的没有留下', flows('HEAD') === flows(before) && !flows('HEAD').includes('update-history-data'), flows('HEAD')); check('没有远端，推不出去', !git(dir, 'remote'));
    link(dir);
    // 旧版有的测试跟着当天日期变，切换前就可能不过。所以和切换前的那份代码比，不许多出一项
    link(at('now')); const suite = async (where) => { const { text } = await node(where, '--test', '--test-reporter=tap', '--test-concurrency=2', ...git(where, 'ls-files', 'tests/*.test.mjs').split('\n').filter((name) => !name.startsWith('tests/v3/'))); const names = (word) => [...text.matchAll(new RegExp(`^\\s*${word} \\d+ - (.+)$`, 'gm'))].map(([, name]) => name).sort(); return { good: names('ok'), bad: names('not ok') }; };
    const [was, tests, built] = await Promise.all([suite(at('now')), suite(dir), node(dir, join(deps, 'vite/bin/vite.js'), 'build', '--logLevel', 'error')]);
    check('旧版的测试和切换前一样', tests.good.length > 50 && JSON.stringify(tests) === JSON.stringify(was), JSON.stringify([was.bad, tests.bad])); console.log(`旧版测试 ${tests.good.length} 项通过，${tests.bad.length} 项切换前就不过`); check('旧版能构建', built.code === 0 && existsSync(join(dir, 'dist/index.html')) && read(dir, 'dist/index.html').includes('homeHero') === read(dir, 'index.html').includes('homeHero'), built.text);
  }

  /* 3 ── 认不出的都停下 */
  const refused = async (name, ref, said) => { const answer = await back(ref, name); check(`${name}：停下来说明`, answer.code === 1 && answer.text.includes(said), `${answer.code} ${answer.text}`); };
  await refused('上线后改过代码', commit(tip, 'fix: later', (one) => writeFileSync(join(one, 'src/main.js'), `${read(one, 'src/main.js')}\n// later\n`)), 'src/main.js'); git(source, 'checkout', '-q', '--detach', work);
  if (late.code === 0) { git(source, 'fetch', '-q', dir, 'back'); await refused('已经撤过', git(source, 'rev-parse', 'FETCH_HEAD'), '已经撤回过'); }
  await refused('没有发布过', before, '没有找到');

  /* 4 ── 撤回以后再发一次：不能拿分支上旧的历史价盖掉攒下的 */
  if (late.code === 0 && existsSync(join(source, 'docs/V3交付'))) { const again = await node(source, 'scripts/v3/release-tree.mjs', `--out=${at('again')}`, `--base=${git(dir, 'rev-parse', 'HEAD')}`, `--source=${work}`); check('撤回以后能再发布', again.code === 0, again.text); if (again.code === 0) { check('再发布用的是攒下的历史价', added.every((day) => JSON.parse(read(at('again'), HISTORY)).dates.includes(day))); check('再发布的程序和第一次相同', !git(at('again'), 'diff', '--name-only', live, 'HEAD', '--', '.', ':(exclude)data')); git(source, 'fetch', '-q', at('again'), 'release-v3'); const twice = await back(git(source, 'rev-parse', 'FETCH_HEAD'), 'twice'); check('再发布以后还能再撤', twice.code === 0, twice.text); } }
} catch (error) { check('走完', false, `${error.message} ${error.stderr || ''}`); } finally { links.forEach((link) => unlinkSync(link)); rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
console.log(problems.length ? `问题 ${problems.length}：\n${problems.join('\n')}` : `全部通过，共 ${count} 项`); process.exit(problems.length ? 1 : 0);
