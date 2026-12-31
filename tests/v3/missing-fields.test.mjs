/* B3：字段缺失。两侧都没有的字段不会自己冒出来，这里逐个删除、逐个改值，确认对照都看得见。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffFields, probeDeletions } from '../../scripts/v3/lib/diff.mjs';
import { isNewOnly, requiredNewOnly } from '../../scripts/v3/lib/fields.mjs';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const run = (params, input, cwd = ROOT) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, params, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = []; const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('error', reject);
  child.on('close', (status) => resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  child.stdin.end(input);
});
/* 旧侧读法不同，计算模块与基线相同，这里直接用工作区源码，不需要 git 历史 */
const read = async (side, sample) => {
  const { status, stdout, stderr } = await run(['scripts/v3/lib/read-side.mjs', side, join(ROOT, 'src')], JSON.stringify({ raw: sampleRaw(sample), market: sample.market, today: sample.today }));
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
};

const pairs = new Map();
test.before(async () => {
  // 四路并行，不一次拉起全部进程
  const queue = [...SAMPLES];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let sample = queue.shift(); sample; sample = queue.shift()) pairs.set(sample.id, { before: await read('old', sample), now: await read('new', sample) });
  }));
});
const without = (fields, path) => { const { [path]: _removed, ...rest } = fields; return rest; };
const unexplained = (before, now) => diffFields(before, now).unexplained.map((item) => item.path);

const CLOSED = { '600900.SH': '保本', '601006.SH': '部分缺成本', '601166.SH': '完全缺成本' };
const FIELDS = ['shares', 'unknownCostShares', 'costCny', 'realizedPnlCny', 'realizedPnlComplete'];

for (const [symbol, label] of Object.entries(CLOSED)) {
  test(`清仓 ${label}：五个字段逐个删除、逐个改错都要报`, () => {
    const { before, now } = pairs.get('closed');
    assert.deepEqual(unexplained(before, now), []);
    FIELDS.forEach((field) => {
      const path = `positions/${symbol}/${field}`;
      assert.ok(path in now, path);
      assert.ok(unexplained(before, without(now, path)).includes(path), `删除 ${path}`);
      assert.ok(unexplained(before, { ...now, [path]: undefined }).includes(path), `未定义 ${path}`);
      assert.deepEqual(unexplained(before, { ...now, [path]: 99 }), [path], `改错 ${path}`);
    });
    // 0、false、null 是三种不同的答案，互相替换也要报
    const amount = `positions/${symbol}/realizedPnlCny`;
    [0, false, null].filter((value) => !Object.is(value, now[amount])).forEach((value) => assert.deepEqual(unexplained(before, { ...now, [amount]: value }), [amount], String(value)));
    const complete = `positions/${symbol}/realizedPnlComplete`;
    [0, null, !now[complete]].forEach((value) => assert.deepEqual(unexplained(before, { ...now, [complete]: value }), [complete], String(value)));
  });
}

test('整家清仓公司缺失要报，清仓证据本身缺失也查得出', () => {
  const { before, now } = pairs.get('closed');
  const drop = (fields, prefix) => Object.fromEntries(Object.entries(fields).filter(([path]) => !path.startsWith(prefix)));
  const paths = FIELDS.map((field) => `positions/600900.SH/${field}`);
  const lost = unexplained(before, drop(now, 'positions/600900.SH/'));
  paths.forEach((path) => assert.ok(lost.includes(path), path));
  const blind = unexplained(drop(before, 'evidence/'), drop(now, 'positions/600900.SH/'));
  paths.forEach((path) => assert.ok(blind.includes(path), path));
});

for (const { id } of SAMPLES) {
  test(`样本 ${id}：删除新侧任何一个字段都会被发现`, () => {
    const { before, now } = pairs.get(id);
    assert.deepEqual(unexplained(before, now), []);
    const { total, missed } = probeDeletions(before, now);
    assert.ok(total > 80, String(total));
    assert.deepEqual(missed, []);
  });
}

test('新版独有字段的清单与实际输出一致，没有多列也没有漏列', () => {
  for (const [id, { before, now }] of pairs) {
    assert.deepEqual(Object.keys(now).filter((path) => isNewOnly(path)).sort(), requiredNewOnly(before).sort(), id);
  }
});

test('判别结果缺失不能当作拒绝打开', () => {
  assert.equal(diffFields({ 'inspect/status': 'template-fallback' }, {}).unexplained.length, 1);
  assert.equal(diffFields({ 'inspect/status': 'ok' }, {}).unexplained.length, 1);
});

/* 完整命令：在内存里的脚本副本中让新侧两轮都漏同一个字段。
   对照命令的旧侧取自基线提交，浅克隆没有它，这时跳过，上面的检查仍会执行。 */
const BASELINE = '9990ef07db23ec7affabeef0b70dfb741c16c4d0';
const hasBaseline = spawnSync('git', ['cat-file', '-e', `${BASELINE}^{commit}`], { cwd: ROOT }).status === 0;
const SPOT = 'return { now, diff:';

test('命令行：持续漏字段或改错值时以非零退出，私账输出不带公司代码', { skip: hasBaseline ? false : '没有基线提交' }, async () => {
  const code = await readFile(join(ROOT, 'scripts/v3/compare.mjs'), 'utf8');
  assert.equal(code.split(SPOT).length, 2, '注入位置');
  const dir = await mkdtemp(join(tmpdir(), 'bebop-v3-missing-'));
  try {
    const sample = SAMPLES.find((item) => item.id === 'closed');
    await writeFile(join(dir, 'ledger.json'), sampleRaw(sample));
    await writeFile(join(dir, 'market.json'), JSON.stringify(sample.market));
    const inject = (edit, params = []) => run(['--input-type=module', '-', ...params], code.replace(SPOT, `if (now['totals/netCny'] === 23500) { ${edit}; console.error('已注入'); } ${SPOT}`), join(ROOT, 'scripts/v3'));
    const own = [`--input=${join(dir, 'ledger.json')}`, `--market=${join(dir, 'market.json')}`, `--today=${sample.today}`];
    const amount = "now['positions/600900.SH/realizedPnlCny']";
    const [control, dropped, changed, newOnly, builtIn] = await Promise.all([
      inject('', own), inject(`delete ${amount}`, own), inject(`${amount} = 0.01`, own),
      inject("delete now['holdings/000333.SZ/averageCostCny']", own), inject("delete now['positions/600900.SH/costCny']")
    ]);
    [control, dropped, changed, newOnly, builtIn].forEach((item) => assert.match(item.stderr, /已注入/));
    assert.equal(control.status, 0, control.stdout);
    const reported = (item) => JSON.parse(item.stdout).未说明字段;
    assert.deepEqual([dropped.status, reported(dropped)], [1, { 'positions/*/realizedPnlCny': 1 }]);
    assert.deepEqual([changed.status, reported(changed)], [1, { 'positions/*/realizedPnlCny': 1 }]);
    assert.deepEqual([newOnly.status, reported(newOnly)], [1, { 'holdings/*/averageCostCny': 1 }]);
    [control, dropped, changed, newOnly].forEach((item) => assert.doesNotMatch(item.stdout, /\d{5,6}\.(SH|SZ|HK)|0\.01|23500|tr_|2026-/));
    assert.equal(builtIn.status, 1);
    assert.match(builtIn.stdout, /closed 未说明 positions\/600900\.SH\/costCny/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
