#!/usr/bin/env node
/* B3：旧版与 V3 读模型逐字段对照。
   npm run v3:compare                         内置样本全套：对照两轮、手算答案、敏感性自检
   npm run v3:compare -- --sample=normal      只跑一份，加 --show-values 显示数值
   npm run v3:compare -- --mutate=trades      改动该样本新侧的一项数据，应当报出差异并以 1 退出
   npm run v3:compare -- --input=账本.json    对照自己的导出文件，只在本机读取，输出不含金额、代码与日期
   其它：--market=文件  --today=日期  --export=样本  --write 更新报告文件 */
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RAW_SAMPLES, SAMPLES, sampleRaw } from '../../tests/fixtures/v3/samples.mjs';
import { parseArgs } from './browser.mjs';
import { checkExpected, diffFields, probeDeletions, redactPath } from './lib/diff.mjs';
import { FIELD_GUIDE } from './lib/fields.mjs';
import { MUTATIONS, mutate } from './lib/mutate.mjs';
import { compareRounds, probeRounds } from './lib/rounds.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const READER = fileURLToPath(new URL('./lib/read-side.mjs', import.meta.url));
const BASELINE = '9990ef07db23ec7affabeef0b70dfb741c16c4d0';
const REPORT = join(ROOT, 'docs/V3交付/H批/H2-差异报告.json');
const args = parseArgs();

/* 旧侧源码取自基线提交，不受工作区改动影响 */
async function extractBaseline() {
  const dir = await mkdtemp(join(tmpdir(), 'bebop-v3-baseline-'));
  const git = (...params) => execFileSync('git', params, { cwd: ROOT, maxBuffer: 1 << 26 });
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const file of git('ls-tree', '-r', '--name-only', BASELINE, 'src').toString().split('\n').filter(Boolean)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), git('show', `${BASELINE}:${file}`));
  }
  return dir;
}

let running = 0;
const waiting = [];
const LIMIT = Math.max(2, Math.min(6, availableParallelism() - 1));
async function slot(task) {
  if (running >= LIMIT) await new Promise((resolve) => waiting.push(resolve));
  running += 1;
  try { return await task(); } finally { running -= 1; waiting.shift()?.(); }
}
const read = (side, srcDir, input) => slot(() => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [READER, side, srcDir], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = []; const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('error', reject);
  child.on('close', (code) => (code === 0
    ? resolve(JSON.parse(Buffer.concat(out).toString('utf8')))
    // 出错信息里可能带账本内容，只保留首行类型
    : reject(new Error(`${side === 'old' ? '旧版' : '新版'}读取失败${args.input ? '' : `：${Buffer.concat(err).toString('utf8').slice(0, 800)}`}`))));
  child.stdin.end(JSON.stringify(input));
}));

const summarize = (diff) => ({ 一致: diff.matched, 已说明: diff.explained.length, 未说明: diff.unexplained.length, 新版新增字段: diff.newOnly });
const countBy = (items, keyOf) => items.reduce((map, item) => ({ ...map, [keyOf(item)]: (map[keyOf(item)] || 0) + 1 }), {});

async function main(oldDir) {
  const newDir = join(ROOT, 'src');
  const both = async (input, nextInput = input) => {
    const [before, now] = await Promise.all([read('old', oldDir, input), read('new', newDir, nextInput)]);
    return { now, diff: diffFields(before, now), before };
  };

  if (args.input) {
    const input = {
      raw: await readFile(args.input, 'utf8'),
      market: JSON.parse(await readFile(args.market || join(ROOT, 'data/market.json'), 'utf8')),
      today: args.today || new Date().toLocaleDateString('sv-SE')
    };
    const [first, second] = await Promise.all([both(input), both(input)]);
    const changes = compareRounds([{ id: '', ...first }], [{ id: '', ...second }]);
    const deletions = probeDeletions(first.before, first.now);
    const report = {
      结论: summarize(first.diff), 两轮一致: changes.length === 0,
      ...(changes.length ? { 两轮不同的字段: countBy(changes, (item) => `${item.side} ${redactPath(item.path)}`) } : {}),
      逐字段删除自检: `${deletions.total - deletions.missed.length}/${deletions.total}`,
      已说明: countBy(first.diff.explained, (item) => item.reason),
      未说明字段: countBy(first.diff.unexplained, (item) => redactPath(item.path))
    };
    console.log(JSON.stringify(report, null, 2));
    return first.diff.unexplained.length === 0 && report.两轮一致 && !deletions.missed.length;
  }

  if (args.sample) {
    const sample = SAMPLES.find((item) => item.id === args.sample);
    if (!sample) throw new Error(`没有这个样本：${args.sample}。可选 ${SAMPLES.map((item) => item.id).join('、')}`);
    const input = { raw: sampleRaw(sample), market: sample.market, today: sample.today };
    let changed = null;
    let nextInput = input;
    if (args.mutate) {
      const target = mutate(sample.ledger, args.mutate);
      if (!target) throw new Error(`样本 ${sample.id} 里没有可改的 ${args.mutate}。可选 ${MUTATIONS.map((item) => item.id).join('、')}`);
      changed = target.label;
      nextInput = { ...input, raw: JSON.stringify(target.ledger) };
    }
    const { now, diff } = await both(input, nextInput);
    console.log(JSON.stringify({ 样本: sample.id, ...(changed ? { 人为改动: changed } : {}), ...summarize(diff), 手算不符: checkExpected(sample.expected, now), 已说明明细: diff.explained, 未说明明细: diff.unexplained, ...(args['show-values'] ? { 新版字段: now } : {}) }, null, 2));
    return diff.unexplained.length === 0 && checkExpected(sample.expected, now).length === 0;
  }

  const cases = [
    ...SAMPLES.map((item) => ({ id: item.id, title: item.title, input: { raw: sampleRaw(item), market: item.market, today: item.today }, expected: item.expected })),
    ...RAW_SAMPLES.map((item) => ({ id: item.id, title: item.title, input: { raw: item.raw, market: null, today: '2026-08-18' }, expected: { 'inspect/status': item.status } }))
  ];
  // 每轮的完整字段只留在内存里比较，不写进报告
  const collected = [];
  const round = () => { const fields = []; collected.push(fields); return Promise.all(cases.map(async (item) => {
    const { before, now, diff } = await both(item.input);
    fields.push({ id: item.id, before, now });
    return { 样本: item.id, 名称: item.title, 日期: item.input.today, ...summarize(diff), 手算答案: Object.keys(item.expected).length, 手算不符: checkExpected(item.expected, now), 已说明明细: diff.explained, 未说明明细: diff.unexplained };
  })); };
  const [first, second] = await Promise.all([round(), round()]);

  const changes = compareRounds(...collected);
  const probes = probeRounds(collected[0], [
    { id: 'normal', side: 'now', path: 'holdings/600036.SH/averageCostCny' }, { id: 'normal', side: 'before', path: 'totals/netCny' }
  ]);

  // 逐个删除每份样本新侧的每个字段，都必须被发现
  const deletions = collected[0].map((item) => ({ id: item.id, ...probeDeletions(item.before, item.now) }));
  const undetected = deletions.flatMap((item) => item.missed.map((path) => `${item.id} ${path}`)).sort();
  const deletionTotal = deletions.reduce((sum, item) => sum + item.total, 0);

  // 敏感性：逐类改动一项，对照必须报出差异。报不出来说明工具看不见这类错误
  const sensitivity = await Promise.all(MUTATIONS.map(async ({ id, sample: sampleId }) => {
    const sample = SAMPLES.find((item) => item.id === sampleId);
    const target = mutate(sample.ledger, id);
    const input = { raw: sampleRaw(sample), market: sample.market, today: sample.today };
    const { diff } = await both(input, { ...input, raw: JSON.stringify(target.ledger) });
    return { 改动: target.label, 样本: sampleId, 发现差异: diff.unexplained.length, 举例: diff.unexplained.map((item) => item.path).find((path) => !path.startsWith('records/')) || diff.unexplained[0]?.path || null };
  }));

  const report = {
    说明: '内置脱敏样本。不含真实账本。', 旧版基线: BASELINE, 字段清单: FIELD_GUIDE,
    两轮一致: changes.length === 0, 两轮不同: changes,
    两轮比较自检: probes.map((item) => ({ 只改第二轮: `${item.side === 'now' ? '新侧' : '旧侧'} ${item.path}`, 已发现: item.found })),
    逐字段删除自检: { 试过: deletionTotal, 未发现: undetected }, 样本: first, 敏感性自检: sensitivity
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (args.write) await writeFile(REPORT, text);
  first.forEach((item) => console.log(`${item.未说明 || item.手算不符.length ? '✗' : '✓'} ${item.样本.padEnd(17)} 一致 ${String(item.一致).padStart(4)}  已说明 ${String(item.已说明).padStart(2)}  未说明 ${item.未说明}  手算 ${item.手算答案 - item.手算不符.length}/${item.手算答案}`));
  first.forEach((item) => {
    item.未说明明细.slice(0, 12).forEach((entry) => console.log(`  ${item.样本} 未说明 ${entry.path}：旧 ${entry.old}，新 ${entry.next}`));
    item.手算不符.forEach((entry) => console.log(`  ${item.样本} 手算不符 ${entry.path}：应为 ${entry.expected}，实得 ${entry.actual}`));
  });
  const blind = sensitivity.filter((item) => !item.发现差异);
  console.log(`敏感性自检 ${sensitivity.length - blind.length}/${sensitivity.length}${blind.length ? `，未发现：${blind.map((item) => item.改动).join('、')}` : ''}`);
  changes.slice(0, 12).forEach((item) => console.log(`  两轮不同 ${item.id} ${item.side} ${item.path}`));
  const missed = probes.filter((item) => !item.found);
  undetected.slice(0, 12).forEach((path) => console.log(`  删除后未发现 ${path}`));
  console.log(`逐字段删除自检 ${deletionTotal - undetected.length}/${deletionTotal}`);
  console.log(`两轮比较自检 ${probes.length - missed.length}/${probes.length}`);
  console.log(`两轮结果${report.两轮一致 ? '一致' : '不一致'}，报告摘要 ${createHash('sha256').update(text).digest('hex').slice(0, 16)}`);
  return report.两轮一致 && !undetected.length && !missed.length && !blind.length && first.every((item) => !item.未说明 && !item.手算不符.length);
}

if (args.export) {
  const sample = SAMPLES.find((item) => item.id === args.export);
  if (!sample) throw new Error(`没有这个样本：${args.export}`);
  process.stdout.write(sampleRaw(sample));
} else {
  const oldDir = await extractBaseline();
  let ok = false;
  try { ok = await main(join(oldDir, 'src')); } finally { await rm(oldDir, { recursive: true, force: true }); }
  process.exitCode = ok ? 0 : 1;
}
