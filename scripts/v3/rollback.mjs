#!/usr/bin/env node
/* 回退用的命令（I2）。只读给它的文件，只往 --out 写新文件，不联网，不覆盖任何已有的文件。
   先定隐私  放回云端再用旧版同步，会公开持仓代码。没有另外同意以前，只用 --view 在本机查账，见回退手册
   停写      npm run v3:rollback -- --seal=云端的ledger-v3.json --out=目录
   退回旧版  npm run v3:rollback -- --ledger=V3账本 --original=切换前的旧账 [--current=旧版现在的那份] [--also=别的设备的备份,…] [--start=刚切换完的V3账本] [--market=data/market.json] [--today=2026-08-18] --out=目录
   本机查账  npm run v3:rollback -- --view=旧版账本.json [--market=data/market.json]
   清设备前  npm run v3:rollback -- --covers=恢复包.json --also=这台刚存的备份,…
   再切回来  npm run v3:rollback -- --return --pack=恢复包.json --current=旧版现在的那份（没用旧版记过账写 --unchanged） [--remote=云端停写的那份] [--years=旧版里删掉的回填年份] --out=目录
   取消切换  npm run v3:rollback -- --unseal=停写的那份 --also=各设备的备份,… --out=目录（只在还没有退回旧版、别的设备也没有多记时用）
   退出码：0 核对通过，1 没有通过或要人选，2 用法不对。屏幕上只有数目，明细写在目录里 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './browser.mjs';

process.env.TZ ||= 'Asia/Hong_Kong';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const args = parseArgs();
const usage = (text) => { console.error(text); process.exit(2); };
const known = ['ledger', 'original', 'current', 'also', 'market', 'today', 'out', 'seal', 'unseal', 'return', 'pack', 'view', 'covers', 'unchanged', 'remote', 'years', 'start'];
const strange = Object.keys(args).filter((name) => !known.includes(name)); if (strange.length) usage(`不认识的参数：${strange.join('、')}`);
const reading = args.view || args.covers; // 这两样不写文件
if (!reading && typeof args.out !== 'string') usage('要用 --out 指定一个目录');
const out = resolve(reading ? tmpdir() : args.out);
// 里面是私人账本，不写进公开仓库的目录
const inside = relative(ROOT, out); if (!inside || (!inside.startsWith('..') && !isAbsolute(inside))) usage('输出目录不能在项目里，里面是私人账本');
if (args.today && !/^\d{4}-\d{2}-\d{2}$/.test(args.today)) usage('--today 要写成 2026-08-18');
const read = (path) => readFile(path, 'utf8').catch(() => usage(`读不到文件：${path}`));

/* 先写成临时文件、读回来核对，再改成正式的名字。中途断了不会留下半份 */
async function save(files) {
  const taken = Object.keys(files).filter((name) => existsSync(join(out, name))); if (taken.length) usage(`目录里已经有 ${taken.join('、')}，换一个目录`);
  await mkdir(out, { recursive: true });
  const temps = [];
  try {
    for (const [name, text] of Object.entries(files)) { const temp = join(out, `${name}.tmp`); temps.push([temp, join(out, name)]); await writeFile(temp, text); if (await readFile(temp, 'utf8') !== text) throw new Error(`${name} 写下的和要写的不一样`); }
    for (const [temp, name] of temps) await rename(temp, name);
  } catch (error) { await Promise.all(temps.map(([temp]) => rm(temp, { force: true }))); throw error; }
}
const WHY = { damaged: 'V3 账本或恢复包读不出来', future: '由更新的版本保存，这个版本不能处理', 'old-damaged': '旧账本读不出来', 'other-book': '备份不是同一本账', 'need-original': '给了 --current 就要一起给 --original', conflict: '两边改了同一处，要人来选', stuck: '两边合不到一起', unbalanced: '核对没有通过', 'no-evidence': '旧版那份和原来对不上，少了或改了的没有依据，可能拿错了文件', 'remote-moved': '云端那份已经不是停写时的样子，重新取、重新核对', 'two-ways': '--unchanged 和 --current 只能给一个', 'not-covered': '有备份不在里面，先用 --also 并进来', options: '账本里记过期权，旧版装不下，转过去会少一份负债，所以没有生成旧版账本。完整的账本在恢复包里，只能用 V3 打开，修好以后用 --return 切回来' };

const tools = await import('./lib/rollback.mjs');
const listOf = (value) => String(value || '').split(',').filter(Boolean);
const env = { market: args.market ? JSON.parse(await read(args.market)) : null, today: args.today ? new Date(`${args.today}T12:00:00`) : new Date() };
const others = await Promise.all(listOf(args.also).map(read));
if (args.view) {
  const ledger = await read(args.view); if (!tools.isOld(ledger)) usage('--view 要给旧版账本.json');
  const { buildOld, serveOld } = await import('./lib/old-site.mjs'); const old = await buildOld();
  const site = await serveOld({ site: old.site, ledger, market: args.market ? await read(args.market) : '' });
  let ending = false; const stop = async () => { if (ending) return; ending = true; await site.close(); await old.clean(); process.exit(0); };
  ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].forEach((name) => process.on(name, stop)); process.on('disconnect', stop);
  process.send?.({ url: site.url }); console.log(`在这台电脑上打开：${site.url}\n只用来看，记的东西关掉就没有。看完按 Ctrl+C`); await new Promise(() => {});
}
/* 说清楚有没有漏掉的备份 */
const wanting = (whole) => { const found = tools.covers(whole, others, env); return found.ok ? '' : `${WHY[found.reason] || found.reason}${found.missing ? `：第 ${found.missing.join('、')} 份` : ''}`; };
if (args.covers) {
  if (!others.length) usage('要用 --also 给出设备的备份');
  const lack = wanting(await read(args.covers)); console.log(lack || `${others.length} 份备份都已经在里面`); process.exit(lack ? 1 : 0);
}
if (args.seal || args.unseal) {
  if (args.unseal && others.length) { const lack = wanting(await read(args.unseal)); if (lack) { console.log(`没有生成。${lack}`); process.exit(1); } }
  let text; try { text = args.seal ? tools.seal(await read(args.seal)) : tools.unseal(await read(args.unseal)); } catch (error) { console.error(error.message); process.exit(1); }
  await save({ [args.seal ? '停写.json' : '恢复写入.json']: text }); console.log(args.seal ? '已生成停写的那一份' : `已生成恢复写入的那一份，内容只到停写那一刻${others.length ? '' : '，没有核对别的设备有没有多记'}`); process.exit(0);
}
const texts = { years: listOf(args.years), current: args.current ? await read(args.current) : '' };
let answer; const files = {};
if (args.return) {
  if (!args.pack || Boolean(args.current) === Boolean(args.unchanged)) usage('再切回来要给 --pack，再给 --current 或 --unchanged 中的一个');
  answer = tools.comeBack({ pack: await read(args.pack), unchanged: Boolean(args.unchanged), remote: args.remote ? await read(args.remote) : '', ...texts }, env);
  if (answer.ok) files['V3账本.json'] = answer.text;
} else {
  if (!args.ledger) usage('要用 --ledger 指定 V3 账本');
  answer = tools.rollBack({ ledger: await read(args.ledger), original: args.original ? await read(args.original) : '', start: args.start ? await read(args.start) : '', also: others, ...texts }, env);
  if (answer.pack) files['恢复包.json'] = answer.pack;
  // 没有对平的不给旧版的文件，免得拿去用
  if (answer.ok) files['旧版账本.json'] = answer.restored;
}
const detail = { 结果: answer.ok ? '通过' : WHY[answer.reason] || answer.reason, ...(answer.report ? { 统计: answer.report } : {}), ...(answer.conflicts ? { 要选的: answer.conflicts } : {}), ...(answer.gaps ? { 没有依据的: answer.gaps } : {}), ...(answer.changes ? { 旧版那时的改动: answer.changes } : {}), ...(answer.problems ? { 对不上的记录: answer.problems, 对不上的数: answer.must, 旧版算法不同的: answer.rest } : {}), ...(answer.kept ? { 只在恢复包里的: answer.kept } : {}) };
files['核对结果.json'] = JSON.stringify(detail, null, 2);
await save(files);
console.log(`${detail.结果}${answer.conflicts ? `，${answer.conflicts.length} 处` : ''}${answer.gaps ? `，${answer.gaps.length} 处` : ''}`);
if (answer.report) { console.log(JSON.stringify(answer.report)); if (answer.report.tooLarge) console.log('旧版存回去会超过 1 MB，从云端读不出来。不要放回云端，只在本机查账'); }
process.exit(answer.ok ? 0 : 1);
