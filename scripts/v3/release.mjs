#!/usr/bin/env node
/* I3：构建正式版的候选产物并核对。npm run v3:release [-- --write] [--check] [--final]
   各构建一次放进临时目录和 dist-release，两次要逐字相同；再查产物里有没有不该公开的东西。
   --final 用在真正要发布的那份代码上：行情必须是最新的，历史价格里只能有行情和公开名单里已有的证券。平时只提示，因为开发分支的行情停在分叉那天。
   --write 把清单写进交付目录，--check 和已提交的清单比对，证明从提交重新构建得出同一份。行情数据每天在变，单独列，不计入程序摘要。 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { parseArgs } from './browser.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)); const LIST = join(ROOT, 'docs/V3交付/I批/I3-产物清单.json'); const args = parseArgs();
const benchmark = process.env.V3_BENCHMARK === '1';
const hash = (content) => createHash('sha256').update(content).digest('hex');
/* 文本统一换行再算，换一台电脑取出代码时换行可能不同 */
const TEXT = /\.(html|js|css|json|webmanifest)$/;
async function collect(dir) {
  const found = {};
  for (const item of await readdir(dir, { recursive: true, withFileTypes: true })) { if (!item.isFile()) continue; const path = join(item.parentPath, item.name); const name = relative(dir, path).replaceAll('\\', '/'); const body = await readFile(path); found[name] = { body, hash: hash(TEXT.test(name) ? body.toString('utf8').replaceAll('\r', '') : body) }; }
  return Object.fromEntries(Object.entries(found).sort(([left], [right]) => (left < right ? -1 : 1)));
}
const make = async (outDir) => { await build({ configFile: join(ROOT, 'vite.release.config.js'), root: join(ROOT, 'release'), logLevel: 'error', build: { outDir, emptyOutDir: true } }); return collect(outDir); };

const problems = []; const check = (name, passed, detail = '') => { if (!passed) problems.push(`${name}${detail ? `（${detail}）` : ''}`); };
const temp = await mkdtemp(join(tmpdir(), 'bebop-v3-release-'));
try {
  const files = await make(join(ROOT, 'dist-release')); const again = await make(temp); const names = Object.keys(files);
  const digestOf = (all, pick) => hash(Object.entries(all).filter(([name]) => pick(name)).map(([name, item]) => `${name} ${item.hash}`).join('\n'));
  const isData = (name) => name.startsWith('data/'); const program = digestOf(files, (name) => !isData(name));
  check('两次构建逐字相同', digestOf(files, () => true) === digestOf(again, () => true));
  /* 名单以外的一律不许出现，免得以后多带了文件没人发现 */
  const ALLOWED = [/^index\.html$/, /^manifest\.webmanifest$/, /^config\.json$/, /^assets\/[\w.-]+\.(js|css|png)$/, /^data\/(market|fundamentals|report_calendar|override|report_override|watchlist|price-history)\.json$/, ...(benchmark ? [/^data\/benchmark\.json$/] : [])];
  names.filter((name) => !ALLOWED.some((rule) => rule.test(name))).forEach((name) => check('产物里有名单以外的文件', false, name));
  const BANNED = [['邮箱', /[\w.+-]+@(?!2x)[\w-]+\.(com|cn|net|org)\b/], ['本机路径', /[A-Za-z]:[\\/]{1,2}(Users|Projects)\b|\/(home|Users)\/\w+/], ['令牌', /\b(ghp_|github_pat_|gho_|sk-)[A-Za-z0-9_]{16,}/], ['局域网地址', /\b(192\.168|10\.\d{1,3}|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/], ['隔离预览的代码', /bebop-v3-preview|只读预览|结束预览/], ['源代码映射', /sourceMappingURL/]];
  for (const [name, { body }] of Object.entries(files)) if (TEXT.test(name)) for (const [what, rule] of BANNED) check(`产物里有${what}`, !rule.test(body.toString('utf8')), name);
  // 公开的历史价格只能是本来就公开的那些证券
  const data = (name) => JSON.parse(files[`data/${name}.json`].body); const open = new Set([...Object.keys(data('market').quotes), ...data('watchlist').symbols]); const extra = Object.keys(data('price-history').prices).filter((symbol) => !open.has(symbol)); if (args.final) check('历史价格没有带出别的证券', !extra.length, `${extra.length} 只`); else if (extra.length) console.log(`提示：历史价格里有 ${extra.length} 只不在这份行情和名单里，发布前用 --final 在最新行情上核对`);
  const report = { 说明: '正式版候选产物。程序部分从同一个提交重新构建，摘要应当相同；行情数据每天更新，只列文件名。', 含标普数据: benchmark, 程序摘要: program, 程序文件: Object.fromEntries(names.filter((name) => !isData(name)).map((name) => [name, files[name].hash])), 数据文件: names.filter(isData) };
  if (args.check) { const kept = JSON.parse(await readFile(LIST, 'utf8')); check('和提交里的清单相同', kept.程序摘要 === program && JSON.stringify(kept.数据文件) === JSON.stringify(report.数据文件), `${kept.程序摘要.slice(0, 16)} → ${program.slice(0, 16)}`); }
  if (args.write && !problems.length) await writeFile(LIST, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${names.length} 个文件，程序摘要 ${program.slice(0, 16)}，${benchmark ? '含' : '不含'}标普数据，放在 dist-release`);
} finally { await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
console.log(problems.length ? `\n问题 ${problems.length}：\n${problems.join('\n')}` : '全部通过'); process.exit(problems.length ? 1 : 0);
