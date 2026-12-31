/* J3-10：两台设备上校准和记账先后穿插，每一种现金都按第一次记下的时间算在哪一次的余额里。
   手算的规则写在这里，不看程序记下的任何标记 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { check, device, equal, mergeBooks, pair, readExchange, sky } from './sync-kit.mjs';

const HK = '00700.HK'; const DAY = '2026-08-18'; const START = 100000;
const market = { ok: true, updatedAt: `${DAY}T01:00:00Z`, rates: { CNY: 1, HKD: 1, USD: 7 }, quotes: { [HK]: { symbol: HK, name: '示例港股', currency: 'HKD', market: 'HK', tradedOn: DAY, price: 140, previousClose: 140, dividends: [], dividendPerShareTtm: 0 } } };
const raw = (more = {}) => JSON.stringify({ type: 'portfolio-snapshot', version: 5, liabilityCny: 0, positionOpeningDate: '2026-01-01', currentCashCny: START, currentCashAsOfDate: '2026-01-01', rates: market.rates, holdings: [{ symbol: HK, name: '示例港股', quantity: 1000, currency: 'HKD', bucket: 'core' }], trades: [], cashFlows: [], dividendLedger: [], dailySnapshots: [], ...more });
const lot = (side, price, date = DAY) => ({ kind: 'trade', values: { symbol: HK, date, side, shares: '100', price: String(price), fxRate: '1', feeCny: '0', bucket: 'core', note: '' } });
const flow = (type, amountCny, date = DAY) => ({ kind: 'cash', values: { date, type, amountCny: String(amountCny), note: '' } });
const owe = (amountCny, cash = 'move', date = DAY) => ({ kind: 'liability', values: { date, amountCny: String(amountCny), cash, note: '' } });
const paid = (value, date = DAY) => ({ kind: 'payout', values: { date, symbol: HK, amount: String(value), currency: 'CNY', fxRate: '1' } });
const fresh = (price, date = DAY) => ({ kind: 'ipo', values: { name: '示例新股', date, shares: '100', price: String(price), feeCny: '0', note: '' } });
const adjust = (item, amountCny, date = DAY) => item.submit({ kind: 'calibrate', values: { amountCny: String(amountCny), date, note: '' } });
const back = async (item, id) => { const answer = await item.ledger.undo(id); assert.ok(answer.ok, JSON.stringify(answer.problem)); return item.book().revisions.at(-1).id; };
const at = (set, minutes) => { set.clock ??= Date.parse(`${DAY}T02:00:00Z`); for (const item of [set.one, set.two]) item.at.now = set.clock + minutes * 60000; };
async function desk(more) { const set = await pair({ raw: raw(more) }); for (const item of [set.one, set.two]) item.at.market = market; at(set, 0); return set; }
const quiet = async (set, flip = false) => { for (const item of flip ? [set.two, set.one, set.two, set.one] : [set.one, set.two, set.one, set.two]) await check(item); equal(set.one, set.two); };
const cashIs = async (set, want, say) => { const sky = readExchange(await set.cloud.text()).snapshot; assert.deepEqual([set.one.cash(), set.two.cash(), sky.currentCashCny], [want, want, want], say); };
const goes = async (set, want, say, flip = false) => { await quiet(set, flip); await cashIs(set, want, say); await quiet(set, !flip); await cashIs(set, want, `${say} 再同步`); };
const KINDS = { 入金: [() => flow('deposit', 1000), 1000], 出金: [() => flow('withdrawal', 1000), -1000], 股息: [() => paid(1000), 1000], 缴款: [() => fresh(10), -1000], 买入: [() => lot('buy', 10), -1000], 卖出: [() => lot('sell', 10), 1000], 借入: [() => owe(1000), 1000] };

test('J3-10 重新校准回到原来的数：最后一次校准以前记的不再收付，以后记的照算；撤回一次就按前一次算', async () => {
  for (const [name, [make, value]] of Object.entries(KINDS)) for (const minute of [5, 15, 25]) for (const flip of [false, true]) {
    const say = [name, minute, flip].join(); const set = await desk(); const { one, two } = set; at(set, 1); await adjust(one, 50000); await quiet(set); at(set, 10); const first = await adjust(one, 51000); at(set, 20); const last = await adjust(one, 50000); at(set, minute); await two.submit(make());
    at(set, 30); await goes(set, 50000 + (minute > 20 ? value : 0), say, flip); at(set, 35); await back(one, last.id); await goes(set, 51000 + (minute > 10 ? value : 0), `${say} 撤回一次`, flip); at(set, 40); await back(two, first.id); await goes(set, 50000 + value, `${say} 撤回两次`, flip);
  }
});
test('J3-10 只校准一次、数和原来一样：之前记的已经在内，之后记的照算', async () => {
  for (const minute of [5, 15]) { const set = await desk(); const { one, two } = set; at(set, 1); await adjust(one, 50000); await quiet(set); at(set, 10); const { id } = await adjust(one, 50000); at(set, minute); await two.submit(flow('deposit', 1000)); at(set, 20); await goes(set, minute > 10 ? 51000 : 50000, String(minute)); at(set, 25); await back(one, id); await goes(set, 51000, `${minute} 撤回`); }
});
test('J3-10 两台各自校准成同一个数：当成同一次，和原来一样不问、不多算', async () => {
  for (const flip of [false, true]) { const set = await desk(); const { one, two } = set; at(set, 5); await two.submit(flow('deposit', 700)); at(set, 10); await adjust(one, 50000); at(set, 12); await adjust(two, 50000); at(set, 20); await two.submit(flow('deposit', 1000)); await goes(set, 51000, String(flip), flip); assert.equal(one.book().revisions.filter((item) => item.recordId === 'cash').length, 1); }
});
test('J3-10 校准传上去、回执丢了：另一台又校准成同一个数，中间记的不再收付', async () => {
  for (const minute of [15, 25]) { const set = await desk(); const { one, two } = set; at(set, 1); await adjust(one, 40000); await quiet(set); at(set, 10); await adjust(one, 50000); one.at.lose = true; await check(one, 'offline'); await check(two); at(set, 20); await adjust(two, 50000); await check(two); at(set, minute); await one.submit(flow('deposit', 1000)); at(set, 30); await goes(set, minute > 20 ? 51000 : 50000, String(minute)); }
});
test('J3-10 出入金、股息、打新：校准以后记了又撤销，同步后恢复照收付；以前记的不动；反复几次、再撤回校准都对', async () => {
  for (const [name, [make, value]] of Object.entries(KINDS)) for (const minute of [5, 15]) for (const flip of [false, true]) {
    const say = [name, minute, flip].join(); const set = await desk(); const { one, two } = set; at(set, 10); const cal = await adjust(one, 50000); at(set, minute); const { id } = await two.submit(make()); two.at.now += 30000; let last = await back(two, id); at(set, 20); await goes(set, 50000, say, flip);
    for (const minutes of [25, 35]) { at(set, minutes); last = await back(two, last); await goes(set, 50000 + (minute > 10 ? value : 0), `${say} 恢复`, flip); at(set, minutes + 5); last = await back(two, last); await goes(set, 50000, `${say} 再撤`, flip); }
    at(set, 50); await back(two, last); await quiet(set, flip); at(set, 55); await back(one, cal.id); await goes(set, START + value, `${say} 撤回校准`, flip);
  }
});
test('J3-10 归还、打新卖出：校准两次、撤回一次，按记下的先后算在前一次的余额里', async () => {
  for (const kind of ['归还', '打新卖出']) for (const minute of [5, 15, 25]) for (const flip of [false, true]) {
    const say = [kind, minute, flip].join(); const set = await desk(); const { one, two } = set; const made = await one.submit(kind === '归还' ? owe(1000) : fresh(9)); await quiet(set); at(set, 10); await adjust(one, 50000); at(set, 20); const { id } = await adjust(one, 51000); at(set, minute);
    await two.submit(kind === '归还' ? owe(0) : { kind: 'ipoSell', round: made.recordId, values: { date: DAY, shares: '50', price: '20', feeCny: '0' } }); const value = kind === '归还' ? -1000 : 1000; at(set, 30); await goes(set, 51000 + (minute > 20 ? value : 0), say, flip); at(set, 35); await back(one, id); await goes(set, 50000 + (minute > 10 ? value : 0), `${say} 撤回`, flip);
  }
});
test('J3-10 借还款改过金额、来回切换动不动现金：只看第一次记下的时间；负债照改，不算净入金', async () => {
  for (const minute of [5, 15]) for (const first of ['move', 'keep']) for (const flip of [false, true]) {
    const say = [minute, first, flip].join(); const set = await desk(); const { one, two } = set; at(set, 10); const cal = await adjust(one, 50000); at(set, minute); const { id } = await two.submit(owe(1000, first)); at(set, 20); await two.submit({ ...owe(3000), id }); at(set, 30); await goes(set, 50000 + (minute > 10 ? 3000 : 0), say, flip);
    assert.equal(one.book().liabilityCny, 3000); assert.equal(one.book().cashFlows.length, 0); at(set, 35); await one.submit({ ...owe(3000, 'keep'), id }); await goes(set, 50000, `${say} 不动现金`, flip); at(set, 40); await two.submit({ ...owe(2000), id }); await goes(set, 50000 + (minute > 10 ? 2000 : 0), `${say} 又动`, flip); at(set, 45); await back(one, cal.id); await goes(set, START + 2000, `${say} 撤回校准`, flip);
  }
});
test('J3-10 补填以前某天收盘的余额，那天以后借的款由另一台改了金额：按新的金额算', async () => {
  for (const flip of [false, true]) { const set = await desk(); const { one, two } = set; const { id } = await one.submit(owe(1000, 'move', '2026-08-15')); await quiet(set); at(set, 10); await adjust(one, 50000, '2026-08-12'); assert.equal(one.cash(), 51000); at(set, 15); await two.submit({ ...owe(3000, 'move', '2026-08-15'), id }); at(set, 20); await goes(set, 53000, '改金额', flip); }
});
test('J3-10 股息改回待收、以后又确认：是新收的一笔，按后来那次确认算；撤销回到原来那次', async () => {
  const sourceId = `${HK}|2026-08-10|1|HKD`; const entry = { id: 'dv_1', sourceId, symbol: HK, exDate: '2026-08-10', payDate: '2026-08-17', amountPerShare: 1, currency: 'HKD', shares: 1000, fxRate: 1, taxRate: 0, grossCny: 1000, netCny: 1000, bucket: 'core', receiptStatus: 'due', confidence: 'estimated', confirmed: false, note: '' };
  const receive = (item) => item.submit({ kind: 'receipt', id: sourceId, values: { date: DAY, amount: '1000', currency: 'HKD', fxRate: '1' } });
  const set = await desk({ dividendLedger: [entry] }); const { one, two } = set; at(set, 5); await receive(two); assert.equal(two.cash(), START + 1000); at(set, 7); await two.submit({ kind: 'receipt', id: sourceId, values: { received: false } }); assert.equal(two.cash(), START);
  at(set, 10); await adjust(one, 50000); at(set, 15); const again = await receive(two); at(set, 20); await goes(set, 51000, '重新确认'); at(set, 25); const undone = await back(two, again.id); await goes(set, 50000, '撤销确认'); at(set, 30); await back(one, undone); await goes(set, 51000, '恢复确认');
  // 重新确认和改回待收都撤掉了：还是校准以前收的那一笔，已经在余额里
  const next = await desk({ dividendLedger: [entry] }); at(next, 5); await receive(next.two); at(next, 10); await adjust(next.one, 50000); at(next, 12); const open = await next.two.submit({ kind: 'receipt', id: sourceId, values: { received: false } }); at(next, 15); const late = await receive(next.two); await back(next.two, late.id); await back(next.two, open.id); at(next, 20); await goes(next, 50000, '回到原来那次');
  // 重新确认撤销了又恢复：算校准以后收的
  const third = await desk({ dividendLedger: [entry] }); at(third, 5); await receive(third.two); at(third, 10); await adjust(third.one, 50000); at(third, 12); await third.two.submit({ kind: 'receipt', id: sourceId, values: { received: false } }); at(third, 15); const again2 = await receive(third.two); await back(third.two, await back(third.two, again2.id)); at(third, 20); await goes(third, 51000, '恢复重新确认');
});
test('J3-10 校准传上去、回执丢了，又校准过一次再撤掉：撤掉的那次还在历史里，以后还能恢复', async () => {
  const set = await desk(); const { one, two } = set; at(set, 10); await adjust(one, 50000); one.at.lose = true; await check(one, 'offline'); await check(two); at(set, 15); const { id } = await adjust(one, 51000); at(set, 17); const undone = await back(one, id); at(set, 20); await two.submit(flow('deposit', 1000)); at(set, 30); await goes(set, 51000, '同步'); at(set, 35); await back(one, undone); await goes(set, 52000, '恢复那次校准');
});

test('J3-10 两台都还没同步过：甲重新校准回到原来的数，乙在这之前记的不再收付，不多问', async () => {
  for (const minute of [5, 25]) {
    const one = await device(sky(), { raw: raw() }); const set = { one, two: one }; one.at.market = market;
    at(set, 1); await adjust(one, 50000); const start = structuredClone(one.book()); at(set, 10); await adjust(one, 51000); at(set, 20); await adjust(one, 50000);
    const [mine, theirs] = [one.book(), structuredClone(start)]; theirs.cashFlows = [{ id: 'cf_x', date: DAY, type: 'deposit', amountCny: 1000, note: '', cashTrackedCny: 1000, createdAt: new Date(set.clock + minute * 60000).toISOString() }]; theirs.currentCashCny = 51000;
    theirs.revisions = [...start.revisions, { id: 'rv_x', at: new Date(set.clock + minute * 60000).toISOString(), action: 'add', family: 'cashFlows', recordId: 'cf_x', date: DAY, before: null, after: theirs.cashFlows[0], tracked: { before: 0, after: 1000 }, cashOn: DAY, cashBase: 50000, others: [] }];
    for (const [left, right] of [[mine, theirs], [theirs, mine]]) { const answer = mergeBooks(null, left, right, { market, today: new Date(set.clock + 1800000) }); assert.ok(answer.snapshot, JSON.stringify(answer.conflicts || answer.stuck)); assert.equal(answer.snapshot.currentCashCny, minute > 20 ? 51000 : 50000, String(minute)); }
  }
});

/* 随机穿插。手算：现在算数的那次校准填的数，加上不在它里面的每一笔。
   当天校准的，看是不是校准以后才第一次记下；补填以前某天的，只看日期 */
test('J3-10 随机穿插：各种现金、改金额、撤销恢复、校准和撤回校准、丢回执、反复同步，和手算一致', async () => {
  const [low, high] = (process.env.CASH_SEEDS || '1-60').split('-').map(Number); let compared = 0; let skipped = 0; const wrong = [];
  for (let seed = low; seed <= high; seed += 1) {
    let mark = seed * 7919; const random = () => { mark = (mark * 1103515245 + 12345) % 2147483648; return mark / 2147483648; }; const from = (list) => list[Math.floor(random() * list.length)];
    const set = await desk(); const { one, two } = set; const legs = new Map(); const cals = []; const story = []; let minute = 0; let serial = 0;
    const grounds = () => { let now = null; const left = new Map(); for (const item of cals) { left.set(item.id, now); now = item.undoes ? left.get(item.undoes) : item; } return now; };
    const want = () => { const ground = grounds(); let sum = ground ? ground.amount : START; legs.forEach((leg) => { if (!leg.value) return; if (!ground || (ground.date < DAY ? leg.date > ground.date : leg.date === DAY && leg.born > ground.minute)) sum += leg.value; }); return sum; };
    const run = async (item, intent) => { const answer = await item.ledger.submit(intent, { op: `t${seed}x${serial += 1}` }); return answer.ok ? answer.revision : null; };
    try {
      for (let round = 0; round < 4; round += 1) {
        // 同一段里校准、负债各只在一台上动，两台都动过的本来就要问
        const [calibrator, debtor] = [from([one, two]), from([one, two])]; const owner = new Map();
        for (let step = 0; step < 7; step += 1) {
          minute += 1; at(set, minute); const item = from([one, two]); const roll = random(); const date = from([DAY, DAY, DAY, '2026-08-14']); const size = 1000 + (serial + 1) * 10; const own = [...legs.values()].filter((leg) => leg.on.has(item) && (!owner.has(leg.id) || owner.get(leg.id) === item) && (leg.kind !== 'debt' || item === debtor));
          if (roll < 0.3) {
            const kind = from(['deposit', 'withdrawal', 'payout', 'ipo', 'buy', 'sell', 'debt']); if (kind === 'debt' && item !== debtor) continue; const cash = kind === 'debt' ? from(['move', 'move', 'keep']) : ''; const before = item.book().liabilityCny || 0;
            const intent = kind === 'payout' ? paid(size, date) : kind === 'ipo' ? { ...fresh(size / 100, date), values: { ...fresh(size / 100, date).values, name: `新股${serial}` } } : kind === 'debt' ? owe(before + size, cash, date) : ['buy', 'sell'].includes(kind) ? lot(kind, size / 100, date) : flow(kind, size, date);
            const made = await run(item, intent); if (!made) continue; const full = ['withdrawal', 'ipo', 'buy'].includes(kind) ? -size : size; const id = kind === 'debt' ? made.id : made.recordId; legs.set(id, { id, kind, date, born: minute, size, value: cash === 'keep' ? 0 : full, cash, before, on: new Set([item]), log: [[made.id, 0, cash === 'keep' ? 0 : full]] }); owner.set(id, item); story.push(`${minute} ${item === one ? '甲' : '乙'} ${kind} ${date} ${full} ${cash}`);
          } else if (roll < 0.4) {
            const leg = own.length && from(own); if (!leg || !['deposit', 'withdrawal', 'debt'].includes(leg.kind) || (leg.kind !== 'debt' && !leg.value)) continue; const cash = leg.kind === 'debt' ? from(['move', 'keep']) : '';
            const made = await run(item, { ...(leg.kind === 'debt' ? owe(leg.before + size, cash, leg.date) : flow(leg.kind, size, leg.date)), id: leg.id }); if (!made) continue; const value = cash === 'keep' ? 0 : leg.kind === 'withdrawal' ? -size : size; leg.log.push([made.id, leg.value, value]); leg.value = value; owner.set(leg.id, item); story.push(`${minute} ${item === one ? '甲' : '乙'} 改 ${leg.kind}(${leg.born}) ${value}`);
          } else if (roll < 0.45) {
            const leg = own.length && from(own); if (!leg || !leg.value || leg.kind === 'debt') continue; const family = { payout: 'dividendLedger', ipo: 'ipoRounds', buy: 'trades', sell: 'trades' }[leg.kind] || 'cashFlows';
            const made = await run(item, { kind: 'remove', family, id: leg.id }); if (!made) continue; leg.log.push([made.id, leg.value, 0]); leg.value = 0; owner.set(leg.id, item); story.push(`${minute} ${item === one ? '甲' : '乙'} 删 ${leg.kind}(${leg.born})`);
          } else if (roll < 0.65) {
            const leg = own.length && from(own); if (!leg) continue; const done = from(leg.log); if (!item.ledger.canUndo(done[0])) continue; const answer = await item.ledger.undo(done[0]); if (!answer.ok) continue; leg.log.push([item.book().revisions.at(-1).id, leg.value, done[1]]); leg.value = done[1]; owner.set(leg.id, item); story.push(`${minute} ${item === one ? '甲' : '乙'} 撤 ${leg.kind}(${leg.born}) → ${leg.value}`);
          } else if (roll < 0.85) {
            const when = from([DAY, DAY, DAY, '2026-08-12']); const amount = from([50000, 50000, 51000]); const made = await run(calibrator, { kind: 'calibrate', values: { amountCny: String(amount), date: when, note: '' } }); if (made) { cals.push({ id: made.id, amount, date: when, minute }); story.push(`${minute} ${calibrator === one ? '甲' : '乙'} 校准 ${amount} ${when}`); }
          } else { const past = cals.length && from(cals); if (!past || !calibrator.ledger.canUndo(past.id)) continue; const answer = await calibrator.ledger.undo(past.id); if (answer.ok) { cals.push({ id: calibrator.book().revisions.at(-1).id, undoes: past.id }); story.push(`${minute} ${calibrator === one ? '甲' : '乙'} 撤校准 ${past.minute ?? '恢复'}`); } }
        }
        minute += 1; at(set, minute); const order = random() < 0.5 ? [one, two] : [two, one]; if (random() < 0.25) { order[0].at.lose = true; await order[0].sync.check(); }
        let asked = false; for (const item of [...order, ...order]) if ((await item.sync.check()).phase !== 'synced') asked = true;
        if (asked) { skipped += 1; break; } legs.forEach((leg) => { leg.on.add(one); leg.on.add(two); });
        equal(one, two); await cashIs(set, want(), `种子 ${seed}\n${story.join('\n')}\n`); compared += 1; story.push('── 同步');
      }
    } catch (error) { wrong.push(error.message); }
  }
  if (process.env.CASH_SEEDS) console.log(JSON.stringify({ compared, skipped, wrong: wrong.length }));
  assert.equal(wrong.length, 0, wrong.sort((left, right) => left.length - right.length).slice(0, 3).join('\n\n')); assert.ok(compared > (high - low) * 2);
});
