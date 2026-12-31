/* H2 对照：随意记一串，分给两台设备、隔一阵才同步，最后要和一台设备从头记到尾一样。
   每组跑两遍，第二遍随时会丢掉上次共同的那份，只能照历史认。
   有新记、更正、删除、撤销、校准、改负债和确认收息。种子固定，出问题能照原样重来。SEEDS=起,止 可以多跑几组 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, check, device, equal, near, pair, sky } from './sync-kit.mjs';

const [FROM, TO] = (process.env.SEEDS || '1,6').split(',').map(Number);
const SYMBOLS = ['600900.SH', '600036.SH', '601398.SH', '601939.SH']; const DAYS = ['2025-12-20', '2026-03-02', '2026-06-15', '2026-08-01', DAY];
function dice(seed) { let value = seed; return (limit) => { value = (Math.imul(value, 1103515245) + 12345) & 0x7fffffff; return (value >>> 8) % limit; }; }
const settle = async (one, two) => { for (let turn = 0; turn < 2; turn += 1) for (const item of [one, two]) await check(item); await check(one); };

for (let seed = FROM; seed <= TO; seed += 1) for (const lossy of [false, true]) test(`第 ${seed} 组：两台设备分着记${lossy ? '、常丢掉共同的那份' : ''}，和一台记完一样`, async () => {
  const roll = dice(seed * 7919); const lose = dice(seed * 104729); const forget = async (item) => { if (lossy && !lose(2)) await item.notes.set('cloud', null); }; const { one, two } = await pair(); const alone = await device(sky());
  // 每一笔由谁记的、各自的编号。只改自己记的，改同一处另有测试
  const made = []; const log = [];
  for (let step = 0; step < 16; step += 1) {
    const side = roll(2); const item = [one, two][side]; const date = DAYS[roll(DAYS.length)]; const count = String(seed * 100 + step + 1); const symbol = SYMBOLS[roll(SYMBOLS.length)]; const kind = roll(12); const mine = made.filter((entry) => entry.side === side && !entry.gone); const last = mine[roll(Math.max(1, mine.length))];
    const at = Math.max(one.at.now, two.at.now, alone.at.now) + 60000; item.at.now = at; alone.at.now = at;
    const both = async (work) => [await work(item, 0), await work(alone, 1)]; const add = async (family, work) => { const [left, right] = await both(work); made.push({ side, family, ids: [left.recordId, right.recordId], revisions: [left.id, right.id] }); };
    const redo = async (work) => { const answers = await both(work); answers.forEach((answer) => assert.ok(answer.ok, JSON.stringify(answer))); };
    log.push([side, kind, date, symbol, count]);
    if (kind < 3) await add('trades', (where) => where.trade({ date, symbol, shares: count, price: '7.31', feeCny: '1.2' }));
    else if (kind < 5) await add('cashFlows', (where) => where.deposit(count, { date }));
    else if (kind === 5) await add('ipoRounds', (where) => where.submit({ kind: 'ipo', values: { name: `新股${count}`, date, shares: count, price: '3', feeCny: '0', note: '' } }));
    else if (kind === 6 && last) { last.gone = true; await redo((where, index) => where.ledger.remove(last.family, last.ids[index])); }
    else if (kind === 7 && last?.family === 'cashFlows') { delete last.revisions; await both((where, index) => where.revise('cash', last.ids[index], { date, type: 'deposit', amountCny: String(Number(count) + 0.5), note: '改' })); }
    else if (kind === 8 && last?.revisions) { last.gone = true; await redo((where, index) => where.ledger.undo(last.revisions[index])); }
    else if (kind === 9) { await settle(one, two); await both((where) => where.submit({ kind: 'calibrate', values: { date: roll.day = date, amountCny: count, note: '' } })); }
    else if (kind === 10) { await settle(one, two); await both((where) => where.submit({ kind: 'liability', values: { date: DAY, amountCny: count, cash: seed % 2 ? 'move' : 'keep', note: '' } })); }
    else if (kind === 11) { const due = alone.view().dividends.items.find((entry) => entry.status === 'due' && entry.symbol !== symbol); if (due && item.view().dividends.items.some((entry) => entry.sourceId === due.sourceId && entry.status === 'due' && entry.netCny === due.netCny)) await both((where) => where.submit({ kind: 'receipt', id: due.sourceId, values: { date: DAY } })); }
    // 校准和负债没有共同的那份就要用户选，另有测试。这里先同步好再丢
    if (lossy && [9, 10].includes(kind)) await settle(one, two);
    if (!roll(4)) { await forget(item); await check(item); }
  }
  await forget(one); await forget(two); await settle(one, two); equal(one, two); const story = JSON.stringify(log);
  near(one.cash(), alone.cash(), `现金 ${story}`); near(one.book().liabilityCny, alone.book().liabilityCny, '负债'); near(one.view().totals.netCny, alone.view().totals.netCny, `净资产 ${story}`);
  const shares = (where) => where.view().holdings.map((item) => [item.symbol, item.shares]).filter(([, held]) => held).sort(); assert.deepEqual(shares(one), shares(alone), `持股 ${story}`);
  const sorted = (list) => list.map((entry) => JSON.stringify(entry)).sort();
  const paid = (where) => sorted(where.view().dividends.items.map((item) => [item.symbol, item.exDate, item.shares, item.netCny, item.status])); assert.deepEqual(paid(one), paid(alone), `派息 ${story}`);
  const plain = (where) => sorted(['trades', 'cashFlows', 'ipoRounds'].flatMap((family) => where.book()[family].map((item) => [family, item.date || item.buyDate, item.symbol || item.name || '', item.shares || item.amountCny, item.note]))); assert.deepEqual(plain(one), plain(alone), `流水 ${story}`);
  assert.equal(one.book().revisions.length, alone.book().revisions.length);
});
