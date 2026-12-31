/* I2：切换以后记的账，退回旧版一笔不少；旧版那时又记的，以后再切回来也一笔不少。
   旧版那一侧用的是没有改过的旧版函数，答案手算，全部是合成账本 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';
import { DAY, NORMAL, START, check as synced, device, market, near, newOperation, pair, readExchange, sample, sky, writeExchange } from './sync-kit.mjs';
const { comeBack, covers, gapsIn, readPack, rollBack, seal, unseal, verify } = await import('../../scripts/v3/lib/rollback.mjs');
const { settlePortfolio, settleText } = await import('../../scripts/settle_private_portfolio.mjs');
const { payoutKey } = await import('../../src/commands/basis.js');
const oldApp = await import('../../src/state.js');
const { getCashFlowCashImpactCny, getDividendCashImpactCny, getIpoSellCashImpactCny, getTradeCashImpactCny } = await import('../../src/compute.js');
const getDividendCashDate = (item) => item?.receivedDate || item?.payDate || item?.exDate || ''; // 表单里的同名函数没有导出

const [FROM, TO] = (process.env.SEEDS || '1,6').split(',').map(Number);
const DUE = '600900.SH|2026-07-30|0.128|CNY';
const copy = (value) => JSON.parse(JSON.stringify(value));
const at = (item) => ({ market: item.at.market, today: new Date(item.at.now) });
const file = (item) => writeExchange(item.book());
const back = (item, more = {}, env = at(item)) => rollBack({ ledger: file(item), original: item.at.raw, ...more }, env);
const passed = (result, name = '') => { assert.ok(result.ok, `${name} ${result.reason} ${JSON.stringify([result.problems, result.must, result.conflicts])}`); return JSON.parse(result.restored); };
const refused = (result, reason) => { assert.equal(result.ok, false); assert.equal(result.reason, reason, JSON.stringify(result.problems)); return result; };
const pick = (old, family, id) => old[family].find((item) => item.id === id);
const later = (day, count) => new Date(new Date(`${day}T10:00:00`).getTime() + count * 86400000);
/* 旧版页面打开、取到行情、结算以后 */
const opened = (old, item = { at: { market, now: later(DAY, 0) } }) => settlePortfolio(copy(old), item.at.market, new Date(item.at.now).toISOString().slice(0, 10)).portfolio;

test('新增、更正、删除、撤销都带回旧版，余额和手算一致，每一次改动都查得到', async () => {
  const one = await device(sky()); const first = JSON.parse(NORMAL);
  const buy = await one.trade({ shares: '100', price: '20', feeCny: '5' });               // −2,005
  const [flow] = first.cashFlows.filter((item) => item.date > first.currentCashAsOfDate || item.cashTrackedCny); // 切换以前的一笔
  const paidIn = await one.deposit(1000);                                                  // +1,000
  await one.revise('cash', paidIn.recordId, { date: DAY, type: 'deposit', amountCny: '1200', note: '更正' }); // 再 +200
  const wrong = await one.deposit(77); assert.ok((await one.ledger.remove('cashFlows', wrong.recordId)).ok);   // 0
  const undone = await one.deposit(88); assert.ok((await one.ledger.undo(undone.id)).ok);                      // 0
  await one.submit({ kind: 'receipt', id: DUE, values: { date: DAY, amount: '312' } });     // +312
  near(one.cash(), START - 2005 + 1200 + 312, 'V3 现金');
  const result = back(one); const old = passed(result);
  near(old.currentCashCny, START - 493, '旧版现金'); assert.equal(old.version, 5); assert.ok(!('ledgerInfo' in old) && !('revisions' in old));
  assert.equal(pick(old, 'trades', buy.recordId).shares, 100); assert.equal(pick(old, 'cashFlows', paidIn.recordId).amountCny, 1200);
  [wrong, undone].forEach((item) => { assert.equal(pick(old, 'cashFlows', item.recordId), undefined); assert.ok(old.recordTombstones.cashFlowIds.includes(item.recordId)); });
  const paid = old.dividendLedger.find((item) => payoutKey(item) === DUE); assert.ok(paid.confirmed && paid.netCny === 312 && paid.receivedDate === DAY && !paid.receipt); assert.ok(result.kept.some((item) => item.id === DUE && item.fields.includes('receipt')));
  assert.deepEqual([result.report.added, result.report.edited, result.report.removed, result.report.revisions], [2, 1, 2, 8]); // 确认到账的那条原来就在账上，算更正
  const steps = readPack(result.pack).trail.find((item) => item.id === paidIn.recordId).steps.map((item) => item.action); assert.deepEqual(steps, ['add', 'edit']);
  // 旧版打开、再结算一次，现金、流水和实收都不变
  const again = opened(old); near(again.currentCashCny, START - 493); assert.equal(again.trades.length, old.trades.length); assert.equal(again.dividendLedger.filter((item) => item.confirmed).length, old.dividendLedger.filter((item) => item.confirmed).length);
  assert.ok(flow === undefined || again.cashFlows.some((item) => item.id === flow.id));
});

test('改动和删除切换以前的旧记录，也一样带回去', async () => {
  const one = await device(sky()); const [flow] = one.book().cashFlows; const [trade] = one.book().trades;
  await one.revise('cash', flow.id, { date: flow.date, type: flow.type, amountCny: String(flow.amountCny + 500), note: '改旧账' });
  assert.ok((await one.ledger.remove('trades', trade.id)).ok);
  const paid = one.book().dividendLedger.find((item) => item.confirmed); assert.ok((await one.ledger.remove('dividendLedger', payoutKey(paid))).ok);
  const result = back(one); const old = passed(result);
  assert.equal(pick(old, 'cashFlows', flow.id).amountCny, flow.amountCny + 500); assert.equal(pick(old, 'trades', trade.id), undefined); assert.ok(old.recordTombstones.tradeIds.includes(trade.id));
  assert.ok(!old.dividendLedger.some((item) => payoutKey(item) === payoutKey(paid)) && old.dividendLedgerIgnored.length); near(old.currentCashCny, one.cash());
  assert.ok(!opened(old).dividendLedger.some((item) => payoutKey(item) === payoutKey(paid)), '删掉的实收重新结算也不回来');
  // 删掉买入以后，那次派息的股数跟着重算，也算一处更正
  assert.deepEqual([result.report.edited, result.report.removed], [2, 2]);
});

test('旧版装不下的：打新费用、期初成本、借还款、收盘校准、修订依据，金额照样对平，原样留在恢复包', async () => {
  const one = await device(sky());
  const round = await one.submit({ kind: 'ipo', values: { name: '回退新股', date: DAY, shares: '500', price: '10', feeCny: '5', note: '' } });
  const sold = await one.submit({ kind: 'ipoSell', round: round.recordId, values: { date: DAY, shares: '200', price: '13.8', feeCny: '5' } });
  // 含费在途：5,005 ÷ 500 × 300 = 3,003；卖出净收 2,755，收益 2,755 − 2,002 = 753
  await one.submit({ kind: 'liability', values: { date: DAY, amountCny: '15000', cash: 'move', note: '借' } }); // 负债 10,000 → 15,000，现金 +5,000
  await one.submit({ kind: 'yearly', id: '2024', values: { endNet: '200000', basis: '券商年结单' } });
  await one.submit({ kind: 'holding', id: '600036.SH', values: { cost: '30', costKind: 'opening' } });
  near(one.cash(), START - 5005 + 2755 + 5000);
  const result = back(one); const old = passed(result); const own = pick(old, 'ipoRounds', round.recordId);
  assert.deepEqual([own.costPerShare, own.sells[0].price, own.sells[0].id], [10.01, 13.775, sold.leg]); assert.match(own.note, /发行价 10/);
  near(old.currentCashCny, START + 2750); assert.equal(old.liabilityCny, 15000); assert.equal(old.yearlyManual.find((item) => item.year === 2024).yearEndNetCny, 200000);
  const pack = readPack(result.pack); assert.ok(pack.ok);
  const names = new Set(pack.kept.flatMap(({ family, fields }) => fields.map((field) => `${family}/${field}`))); ['ipoRounds/feeCny', 'loanFlows/amountCny', 'holdings/openingCost', 'yearlyManual/basis', 'account/revisions'].forEach((name) => assert.ok(names.has(name), name));
  assert.deepEqual(pack.ledger, one.book()); assert.equal(pack.original, NORMAL);

  // 每股除不尽的，挑得出就对到分；三万多股挑不出，差几分写明，现金一分不差
  const three = await device(sky()); const odd = async (shares) => { const own = await three.submit({ kind: 'ipo', values: { name: `新股${shares}`, date: DAY, shares, price: '3.33', feeCny: '1', note: '' } }); const answer = back(three); const got = pick(passed(answer), 'ipoRounds', own.recordId); near(JSON.parse(answer.restored).currentCashCny, three.cash()); return [answer, Math.abs(got.shares * got.costPerShare - (Number(shares) * 3.33 + 1))]; };
  const [fine, gap] = await odd('4821'); assert.ok(gap < 0.005 && !fine.rest.length); const [large, off] = await odd('37037'); assert.ok(off < 0.04 && large.rest.every((name) => name.endsWith('打新尾差')));

  const four = await device(sky()); const tight = await four.submit({ kind: 'ipo', values: { name: '尾差', date: DAY, shares: '1300', price: '3.33', feeCny: '7', note: '' } }); await four.submit({ kind: 'ipoSell', round: tight.recordId, values: { date: DAY, shares: '300', price: '4', feeCny: '0' } }); const even = back(four); passed(even); assert.deepEqual(even.rest, []);

  // 补填以前某天的收盘余额：旧版从第二天算起，那天的记录改了也不再动现金
  const two = await device(sky()); await two.submit({ kind: 'calibrate', values: { date: '2026-08-10', amountCny: '9000', note: '' } }); await two.deposit(50, { date: '2026-08-10' }); await two.deposit(70, { date: '2026-08-11' });
  const calm = passed(back(two)); assert.equal(calm.currentCashAsOfDate, '2026-08-11'); near(calm.currentCashCny, two.cash());
  assert.deepEqual(calm.cashFlows.filter((item) => [50, 70].includes(item.amountCny)).map((item) => item.cashTrackedCny).sort(), [0, 70]);
});

test('更正和撤回的公告，旧版打开以后不多出一笔，也不能再收一次', async () => {
  const change = (work) => { const next = copy(market); next.updatedAt = '2026-08-18T09:00:00Z'; const quote = next.quotes['600900.SH']; quote.dividendUpdatedAt = next.updatedAt; quote.dividends = work(quote.dividends); return next; };
  const word = change((list) => [...list.filter((item) => item.exDate !== '2026-07-30'), { symbol: '600900.SH', exDate: '2026-07-29', payDate: '2026-08-17', amountPerShare: 0.127, currency: 'CNY', source: 'eastmoney' }]);
  // 收了原来那次，公告后来改了说法
  const one = await device(sky()); await one.submit({ kind: 'receipt', id: DUE, values: { date: DAY } }); one.at.market = word;
  const waits = (old, item) => opened(old, item).dividendLedger.filter((entry) => entry.symbol === '600900.SH' && entry.exDate > '2026-07-15').map((entry) => [payoutKey(entry), entry.confirmed]);
  assert.deepEqual(waits(passed(back(one)), one), [[DUE, true]]);
  // 删掉原来那次以后改了说法
  const two = await device(sky()); assert.ok((await two.ledger.remove('dividendLedger', DUE)).ok); two.at.market = word; assert.deepEqual(waits(passed(back(two)), two), []);
  // 撤回了的，结算标了 gone
  const three = await device(sky()); three.at.market = change((list) => list.filter((item) => item.exDate !== '2026-07-30'));
  const settled = settlePortfolio(copy(three.book()), three.at.market, DAY).portfolio; assert.ok(settled.dividendLedger.some((item) => item.gone));
  const result = rollBack({ ledger: writeExchange(settled), original: NORMAL }, at(three)); assert.deepEqual(waits(passed(result), three), []); assert.ok(result.kept.some((item) => item.how.includes('撤回')));
  // 没有行情时，照账上记着的几种写法挡住；同一天真有的另一笔（特别息）照常待收
  const other = '600900.SH|2026-07-30|0.127|CNY'; const special = '600900.SH|2026-07-30|0.05|CNY'; const five = await device(sky()); await five.submit({ kind: 'receipt', id: DUE, values: { date: DAY } }); const book = copy(five.book());
  book.dividendLedger.find((item) => payoutKey(item) === DUE).sameAs = [other]; const extra = { ...copy(book.dividendLedger.find((item) => payoutKey(item) === DUE)), id: 'dv_special', sourceId: special, amountPerShare: 0.05, confirmed: false, confidence: 'estimated', receiptStatus: 'due', receivedDate: '', netCny: 125, grossCny: 125, sharesSource: 'snapshotReplay' }; ['receipt', 'sameAs', 'cashTrackedCny'].forEach((field) => delete extra[field]); book.dividendLedger.push(extra);
  const blind = passed(rollBack({ ledger: writeExchange(book) }, { market: null, today: at(five).today })); assert.ok(blind.dividendLedgerIgnored.includes(other)); assert.ok(settlePortfolio(copy(blind), {}, DAY).portfolio.dividendLedger.some((item) => payoutKey(item) === special && !item.confirmed), '特别息不能被一起挡掉');
  // 手动补录后又删掉的，不留标记给旧版
  const six = await device(sky()); const hand = await six.submit({ kind: 'payout', values: { symbol: '600036.SH', date: '2026-08-05', amount: '33', currency: 'CNY', separate: true } }); assert.ok((await six.ledger.remove('dividendLedger', hand.recordId)).ok);
  const clear = back(six); assert.ok(!passed(clear).dividendLedgerTombstones.some((item) => item.sourceId === six.book().dividendLedgerTombstones.find((mark) => mark.manual).sourceId)); assert.ok(clear.kept.some((item) => item.fields.includes('manual')));
  // 用户改过派付日、数据源没有列的，旧版不能清掉
  const four = await device(sky()); await four.submit({ kind: 'receipt', id: DUE, values: { date: '2026-09-01' } }); four.at.market = three.at.market;
  const kept = opened(passed(back(four)), four).dividendLedger.find((item) => payoutKey(item) === DUE); assert.ok(kept && !kept.confirmed && kept.payDate === '2026-09-01');
});

test('Python 结算恢复后的旧账：记录、现金和删除标记都不变，再结算一次没有变化', async () => {
  const one = await device(sky()); await one.trade({ shares: '100' }); await one.submit({ kind: 'receipt', id: DUE, values: { date: DAY, amount: '312' } }); const gone = await one.deposit(66); await one.ledger.remove('cashFlows', gone.recordId);
  await one.submit({ kind: 'ipo', values: { name: '回退新股', date: DAY, shares: '300', price: '7', feeCny: '3', note: '' } });
  const old = passed(back(one)); const code = 'import sys, json\nsys.path.insert(0, "scripts")\nimport settle_private_portfolio as s\nc = json.loads(sys.stdin.buffer.read().decode("utf-8"))\na = s.settle_portfolio(c["book"], c["market"], c["day"])\na1 = json.loads(json.dumps(a[0]))\nb = s.settle_portfolio(a[0], c["market"], c["day"])\nsys.stdout.write(json.dumps([a1, b[1]]))';
  const [now, moved] = JSON.parse(execFileSync('python', ['-c', code], { input: JSON.stringify({ book: old, market, day: DAY }), maxBuffer: 1e9, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }).toString());
  assert.equal(moved, false); near(now.currentCashCny, one.cash()); near(now.dailySnapshots.find((item) => item.date === DAY).netCny, one.view().totals.netCny, '后台记下的净资产');
  ['trades', 'cashFlows', 'ipoRounds'].forEach((family) => assert.deepEqual(now[family].map((item) => item.id).sort(), old[family].map((item) => item.id).sort(), family)); assert.deepEqual(now.recordTombstones.cashFlowIds, old.recordTombstones.cashFlowIds);
});

test('停写：V3 设备和后台都不再写云端，内容一字不少；离线多记的一笔也并得回来', async () => {
  const { cloud, one, two } = await pair(); await one.deposit(100); await synced(one); await synced(two);
  const live = await cloud.text(); const closed = seal(live); await cloud.put(closed);
  await two.deposit(30); const writes = two.at.writes; assert.equal((await two.sync.check()).phase, 'future'); assert.equal(two.at.writes, writes); assert.equal(await cloud.text(), closed);
  assert.throws(() => settleText(closed, market, DAY)); assert.deepEqual(readExchange(unseal(closed)).snapshot, readExchange(live).snapshot);
  const broken = closed.replace('"liabilityCny":', '"liabilityCny" :').replace(/"currentCashCny":[\d.]+/, '"currentCashCny":1'); assert.throws(() => unseal(broken)); assert.throws(() => seal(NORMAL)); refused(rollBack({ ledger: broken }, at(one)), 'damaged');
  // 停写以后离线那台又记的 30
  const result = rollBack({ ledger: closed, original: NORMAL, also: [file(two)] }, at(two)); near(passed(result).currentCashCny, START + 130);
  // 恢复写入
  await cloud.put(unseal(closed)); await synced(two); await synced(one); near(one.cash(), START + 130);
  // 不是同一本账的不并
  const other = await device(sky()); await other.ledger.begin({ date: DAY, symbols: '', cash: '5', debt: '0' }, { op: newOperation() }); refused(rollBack({ ledger: live, also: [file(other)] }, at(one)), 'other-book');
});

test('旧版在切换以后又记过：各自的新增都在；改了同一笔就停下，不替用户挑', async () => {
  const one = await device(sky()); const mine = await one.deposit(100); const [flow] = one.book().cashFlows.filter((item) => item.id !== mine.recordId);
  const old = JSON.parse(NORMAL); old.cashFlows.push({ id: 'cf_old', date: DAY, type: 'deposit', amountCny: 40, cashTrackedCny: 40, note: '', createdAt: `${DAY}T03:00:00Z`, updatedAt: `${DAY}T03:00:00Z` }); old.currentCashCny += 40;
  const now = passed(back(one, { current: JSON.stringify(old) })); near(now.currentCashCny, START + 140); assert.ok(pick(now, 'cashFlows', 'cf_old') && pick(now, 'cashFlows', mine.recordId));
  // 旧版从云端拿来的写法多几项，不算改动。这边改过期初成本，也不当成两边都改了持仓
  await one.submit({ kind: 'holding', id: '600036.SH', values: { cost: '30', costKind: 'opening' } });
  const wide = back(one, { current: JSON.stringify({ ...old, holdings: old.holdings.map((item) => ({ ...item, shares: item.quantity, effectiveQuantity: 1 })) }) }); near(passed(wide).currentCashCny, START + 140);
  await one.revise('cash', flow.id, { date: flow.date, type: flow.type, amountCny: '11', note: '' }); const same = old.cashFlows.find((item) => item.id === flow.id); old.currentCashCny += 22 - same.amountCny; same.amountCny = 22; same.updatedAt = `${DAY}T05:00:00Z`;
  const asked = refused(back(one, { current: JSON.stringify(old) }), 'conflict'); assert.ok(asked.conflicts.some((item) => item.id === flow.id) && !asked.restored);
  refused(rollBack({ ledger: file(one), current: JSON.stringify(old) }, at(one)), 'need-original'); refused(back(one, { original: '{"version":5' }), 'old-damaged');
});

test('再切回 V3：回退期间旧版记的都在，费用、成本、凭据、修订历史也都回来', async () => {
  const one = await device(sky());
  const round = await one.submit({ kind: 'ipo', values: { name: '回退新股', date: DAY, shares: '500', price: '10', feeCny: '5', note: '' } });
  await one.submit({ kind: 'receipt', id: DUE, values: { date: DAY, amount: '312' } }); await one.submit({ kind: 'holding', id: '600036.SH', values: { cost: '30', costKind: 'opening' } });
  await one.submit({ kind: 'liability', values: { date: DAY, amountCny: '15000', cash: 'move', note: '借' } });
  const result = back(one); const old = opened(passed(result), one);
  // 回退期间在旧版里：入金 60，删掉一笔旧的，新股卖 100 股 × 12
  old.cashFlows.push({ id: 'cf_during', date: DAY, type: 'deposit', amountCny: 60, cashTrackedCny: 60, note: '', createdAt: `${DAY}T06:00:00Z`, updatedAt: `${DAY}T06:00:00Z` }); const gone = old.trades.splice(old.trades.findIndex((item) => item.id === 'tr_cmb_add'), 1)[0]; old.recordTombstones.tradeIds.push(gone.id); const bought = gone.shares * gone.price + gone.feeCny;
  const own = pick(old, 'ipoRounds', round.recordId); own.sells.push({ id: 'ips_during', date: DAY, shares: 100, price: 12, cashTrackedCny: 1200 }); own.updatedAt = `${DAY}T06:00:00Z`; old.currentCashCny += 1260 + bought;
  const again = comeBack({ pack: result.pack, current: JSON.stringify(old) }, at(one)); assert.ok(again.ok, JSON.stringify(again)); const book = readExchange(again.text).snapshot;
  near(book.currentCashCny, one.cash() + 1260 + bought); assert.ok(pick(book, 'cashFlows', 'cf_during') && !pick(book, 'trades', gone.id) && book.recordTombstones.tradeIds.includes(gone.id));
  const kept = pick(book, 'ipoRounds', round.recordId); assert.deepEqual([kept.costPerShare, kept.feeCny, kept.sells.map((item) => item.id)], [10, 5, ['ips_during']]);
  assert.equal(book.dividendLedger.find((item) => payoutKey(item) === DUE).receipt.net, 312); assert.ok(book.holdings.find((item) => item.symbol === '600036.SH').openingCost); assert.equal(book.loanFlows.length, 1); assert.equal(book.revisions.length, one.book().revisions.length);
  // 旧版没有动过的，回来还是原来那份
  const calm = comeBack({ pack: result.pack, current: result.restored }, at(one)); assert.ok(calm.ok); near(calm.snapshot.currentCashCny, one.cash()); assert.deepEqual(calm.snapshot.ipoRounds, one.book().ipoRounds);
  // 恢复包坏了就不用
  assert.equal(readPack(result.pack.replace('回退新股', '回退新版')).reason, 'damaged'); assert.equal(readPack(result.pack.replace('"format":1', '"format":2')).reason, 'future'); assert.equal(readPack('{').ok, false);
});

test('在 V3 里新建的账也退得回去，不和切换前那份比', async () => {
  const one = await device(sky()); assert.ok((await one.ledger.begin({ date: DAY, symbols: '600900.SH', 'shares:600900.SH': '100', 'cost:600900.SH': '20', cash: '5000', debt: '0' }, { op: newOperation() })).ok); await one.deposit(9);
  const result = back(one); const old = passed(result); assert.equal(result.report.sameBook, false); near(old.currentCashCny, 5009); assert.deepEqual(old.holdings.map((item) => [item.symbol, item.quantity]), [['600900.SH', 100]]);
});

test('全部样本原样往返：没有改动时，旧版打开看到的数和 V3 一样', () => {
  const usable = SAMPLES.filter((item) => !item.status && readExchange(sampleRaw(item)).status === 'ok'); assert.ok(usable.length > 20);
  usable.forEach((item) => { const raw = sampleRaw(item); const result = rollBack({ ledger: writeExchange(readExchange(raw).snapshot), original: raw }, { market: item.market, today: later(item.today, 0) }); passed(result, item.id); assert.equal(result.report.revisions, 0); });
});

test('核对认得出动过手脚的旧账：少一笔、多一笔、改了数、丢了标记、余额和持股不对', async () => {
  const one = await device(sky()); const gone = await one.deposit(66); await one.ledger.remove('cashFlows', gone.recordId); await one.submit({ kind: 'receipt', id: DUE, values: { date: DAY, amount: '312' } });
  const good = passed(back(one)); const look = (change) => { const next = copy(good); change(next); return verify(one.book(), next, at(one)); };
  assert.deepEqual([look(() => {}).problems, look(() => {}).must], [[], []]);
  const codes = (change) => look(change).problems.map((item) => item.code); const musts = (change) => look(change).must;
  assert.ok(codes((old) => { old.cashFlows.pop(); }).includes('lost')); assert.ok(codes((old) => { old.cashFlows.push({ ...old.cashFlows[0], id: 'cf_more' }); }).includes('extra')); assert.ok(codes((old) => { old.cashFlows[0].amountCny += 1; }).includes('changed'));
  assert.ok(codes((old) => { old.recordTombstones.cashFlowIds = []; }).includes('mark-lost')); assert.ok(codes((old) => { old.dailySnapshots.splice(3, 1); }).includes('lost'));
  assert.ok(musts((old) => { old.currentCashCny += 1; }).includes('净资产')); assert.ok(musts((old) => { old.liabilityCny += 1; }).includes('负债'));
  // 股数互相抵消、市值不变时，单看净资产看不出来
  assert.ok(musts((old) => { old.trades.push({ ...old.trades[0], id: 'tr_more', date: DAY, shares: 7 }); }).some((name) => name.startsWith('持股'))); assert.ok(musts((old) => { old.dividendLedger.find((item) => payoutKey(item) === DUE).receivedDate = '2026-08-17'; }).includes('实收'));
});

test('缺一笔、改一个数、丢一个标记，核对都报得出来', async () => {
  const one = await device(sky()); const gone = await one.deposit(66); await one.ledger.remove('cashFlows', gone.recordId);
  const bad = (change) => { const next = copy(one.book()); change(next); return rollBack({ ledger: writeExchange(next), original: NORMAL }, at(one)); };
  // 修订里没有说法的改动：改了金额、少了一笔
  assert.ok(refused(bad((book) => { book.cashFlows[0].amountCny += 1; }), 'unbalanced').problems.some((item) => item.code === 'unexplained'));
  assert.ok(refused(bad((book) => { book.trades.pop(); }), 'unbalanced').problems.some((item) => item.code === 'unexplained' && item.family === 'trades'));
  // 旧版读不懂、会悄悄丢掉的一条
  assert.ok(refused(bad((book) => { book.trades.push({ id: 'tr_bad', date: DAY, symbol: '600900.SH', side: 'buy', shares: 0, price: 1 }); }), 'unbalanced').problems.some((item) => item.code === 'unreadable' && item.id === 'tr_bad'));
});

/* 旧版里的操作，用旧版自己的函数做，和表单里的写法一样。做完把内存还回去 */
const { adjustCashForRecordChange: move, state: live } = oldApp;
function inOld(snapshot, work) {
  const saved = { ...live };
  try { oldApp.applySnapshot(copy(snapshot)); work(); return JSON.stringify(oldApp.getPersistedSnapshot()); } finally { Object.assign(live, saved); oldApp.invalidateComputeCache(); }
}
let clock = Date.parse(`${DAY}T20:00:00Z`); const stamp = () => new Date(clock += 1000).toISOString();
const act = {
  add: (id, amountCny) => { const item = { id, date: DAY, type: 'deposit', amountCny, note: '', createdAt: stamp(), updatedAt: stamp() }; move(null, 0, '', item, getCashFlowCashImpactCny(item), item.date); live.cashFlows.push(item); },
  edit: (id, amountCny) => { const at = live.cashFlows.findIndex((item) => item.id === id); const was = live.cashFlows[at]; const item = { ...was, amountCny, updatedAt: stamp() }; delete item.cashTrackedCny; move(was, getCashFlowCashImpactCny(was), was.date, item, getCashFlowCashImpactCny(item), item.date); live.cashFlows[at] = item; },
  dropCash: (id) => { const was = live.cashFlows.find((item) => item.id === id); move(was, getCashFlowCashImpactCny(was), was.date, null, 0, ''); live.cashFlows = live.cashFlows.filter((item) => item !== was); oldApp.addRecordTombstone('cashFlow', id); },
  dropTrade: (id) => { const was = live.trades.find((item) => item.id === id); move(was, getTradeCashImpactCny(was), was.date, null, 0, ''); live.trades = live.trades.filter((item) => item !== was); oldApp.addRecordTombstone('trade', id); },
  dropPayout: (item) => { move(item, getDividendCashImpactCny(item), getDividendCashDate(item), null, 0, ''); oldApp.ignoreDividendLedgerEntry(item.sourceId); },
  unconfirm: (item) => { const next = { ...item, confirmed: false, receiptStatus: 'due', confidence: 'snapshot', receivedDate: '', updatedAt: stamp() }; move(item, getDividendCashImpactCny(item), getDividendCashDate(item), next, getDividendCashImpactCny(next), getDividendCashDate(next)); live.dividendLedger[live.dividendLedger.indexOf(item)] = next; },
  dropSell: (id, sellId) => { const at = live.ipoRounds.findIndex((item) => item.id === id); const round = live.ipoRounds[at]; const sell = round.sells.find((item) => item.id === sellId); move(sell, getIpoSellCashImpactCny(sell), sell.date, null, 0, ''); live.ipoRounds[at] = { ...round, sells: round.sells.filter((item) => item !== sell), updatedAt: stamp() }; },
  dropHolding: (symbol) => { live.holdings = live.holdings.filter((item) => item.symbol !== symbol); oldApp.addRecordTombstone('holding', symbol); }
};
const paidOf = (list = live.dividendLedger) => list.find((item) => item.confirmed === true);

/* 一本在 V3 里什么都记过的账，已经退回旧版 */
async function returned() {
  const one = await device(sky()); const extra = await one.deposit(30); const wrong = await one.deposit(77); assert.ok((await one.ledger.remove('cashFlows', wrong.recordId)).ok);
  const round = await one.submit({ kind: 'ipo', values: { name: '回退新股', date: DAY, shares: '500', price: '10', feeCny: '0', note: '' } }); const sold = await one.submit({ kind: 'ipoSell', round: round.recordId, values: { date: DAY, shares: '200', price: '12', feeCny: '0' } });
  await one.submit({ kind: 'yearly', id: '2024', values: { endNet: '200000' } });
  const result = back(one); const old = passed(result);
  const run = (current, more = {}) => comeBack({ pack: result.pack, current, ...more }, at(one));
  return { one, result, old, extra: extra.recordId, wrong: wrong.recordId, round: round.recordId, sell: sold.leg, run, tamper: (change) => { const next = copy(old); change(next); return run(JSON.stringify(next)); } };
}

test('再切回来，旧版里用户自己做的都认：增、改、删、取消到账、撤卖出、撤持仓、重新校准', async () => {
  const { one, old, extra, round, sell, run } = await returned(); const cash = one.cash();
  const good = (work) => { const answer = run(inOld(old, work)); assert.ok(answer.ok, JSON.stringify([answer.reason, answer.gaps, answer.conflicts])); return answer; };
  near(good(() => act.add('cf_more', 50)).snapshot.currentCashCny, cash + 50); near(good(() => act.edit(extra, 45)).snapshot.currentCashCny, cash + 15);
  const gone = good(() => act.dropCash(extra)); near(gone.snapshot.currentCashCny, cash - 30); assert.ok(gone.snapshot.recordTombstones.cashFlowIds.includes(extra)); assert.deepEqual(gone.changes, [{ family: 'cashFlows', id: extra, result: 'removed' }]);
  const [trade] = old.trades; assert.ok(!pick(good(() => act.dropTrade(trade.id)).snapshot, 'trades', trade.id));
  const paid = paidOf(old.dividendLedger); const has = (book) => book.dividendLedger.find((item) => payoutKey(item) === payoutKey(paid)); assert.equal(has(good(() => act.dropPayout(paidOf())).snapshot), undefined); assert.equal(has(good(() => act.unconfirm(paidOf())).snapshot).confirmed, false);
  const cut = good(() => act.dropSell(round, sell)).snapshot; near(cut.currentCashCny, cash - 2400); assert.equal(pick(cut, 'ipoRounds', round).sells.length, 0);
  // 校准以后又记、又删：以校准的数为准。原来的 30 已经在校准的数里，删掉它不再动余额
  near(good(() => { oldApp.setCurrentCashBalance(8000, DAY); act.add('cf_after', 5); act.dropCash(extra); }).snapshot.currentCashCny, 8005);
  const plain = await device(sky()); await plain.deposit(10); const list = back(plain); const idle = passed(list).holdings.find((item) => !passed(list).trades.some((trade) => trade.symbol === item.symbol));
  if (idle) assert.ok(comeBack({ pack: list.pack, current: inOld(passed(list), () => act.dropHolding(idle.symbol)) }, at(plain)).ok);
});

test('旧版里改了 V3 才有的那几样：没碰到的费用、成本、凭据、借还款照样回来，碰到的以旧版为准', async () => {
  const one = await device(sky()); const round = (await one.submit({ kind: 'ipo', values: { name: '回退新股', date: DAY, shares: '500', price: '10', feeCny: '5', note: '' } })).recordId;
  const [first, second] = [(await one.submit({ kind: 'ipoSell', round, values: { date: DAY, shares: '200', price: '13.8', feeCny: '5' } })).leg, (await one.submit({ kind: 'ipoSell', round, values: { date: DAY, shares: '100', price: '14', feeCny: '4' } })).leg];
  await one.submit({ kind: 'liability', values: { date: DAY, amountCny: '15000', cash: 'move', note: '借' } }); await one.submit({ kind: 'holding', id: '600036.SH', values: { cost: '30', costKind: 'opening' } }); await one.submit({ kind: 'receipt', id: DUE, values: { date: DAY, amount: '312' } });
  const result = back(one); const old = passed(result); const cash = one.cash(); const run = (work) => { const answer = comeBack({ pack: result.pack, current: inOld(old, work) }, at(one)); assert.ok(answer.ok, JSON.stringify([answer.reason, answer.gaps, answer.conflicts])); return answer.snapshot; };
  // 撤掉第二次卖出：14 × 100 − 4 = 1,396；第一次的 5 元费用还单列
  const cut = run(() => act.dropSell(round, second)); near(cut.currentCashCny, cash - 1396); const own = pick(cut, 'ipoRounds', round); assert.deepEqual([own.feeCny, own.costPerShare, own.sells.map((item) => [item.id, item.price, item.feeCny])], [5, 10, [[first, 13.8, 5]]]);
  // 负债直接改成 12,000：现金不动，那次借款的流水还在
  const debt = run(() => { live.liabilityCny = 12000; }); near(debt.currentCashCny, cash); assert.equal(debt.liabilityCny, 12000); assert.equal(debt.loanFlows.length, 1);
  // 重新校准：以填的数为准，其余都在
  const set = run(() => oldApp.setCurrentCashBalance(8000, DAY)); near(set.currentCashCny, 8000); assert.equal(set.loanFlows.length, 1); assert.equal(pick(set, 'ipoRounds', round).feeCny, 5); assert.equal(set.dividendLedger.find((item) => payoutKey(item) === DUE).receipt.net, 312);
  assert.equal(set.loanFlows[0].cashTrackedCny, 0, '新的余额里已经有借来的钱');
  // 缴款改成每股 12：旧版里的成本已经是全部，费用不再另算
  const paid = pick(run(() => { const at = live.ipoRounds.findIndex((item) => item.id === round); live.ipoRounds[at] = { ...live.ipoRounds[at], costPerShare: 12, cashTrackedCny: -6000, updatedAt: stamp() }; live.currentCashCny -= 995; }), 'ipoRounds', round); assert.deepEqual([paid.costPerShare, paid.feeCny, paid.sells.length], [12, undefined, 2]);
  // V3 里补填过某天收盘余额的，旧版里再校准，也以旧版那次为准
  const two = await device(sky()); await two.submit({ kind: 'calibrate', values: { date: '2026-08-10', amountCny: '9000', note: '' } }); const list = back(two); const later = comeBack({ pack: list.pack, current: inOld(passed(list), () => oldApp.setCurrentCashBalance(7000, DAY)) }, at(two)); assert.ok(later.ok, JSON.stringify([later.reason, later.conflicts])); near(later.snapshot.currentCashCny, 7000);
  // 改了期初股数，原来的成本说不通了；只改税率，成本还在
  const change = (more) => () => { live.holdings = live.holdings.map((item) => (item.symbol === '600036.SH' ? { ...item, ...more(item), updatedAt: stamp() } : item)); }; const costIn = (book) => book.holdings.find((item) => item.symbol === '600036.SH');
  const more = costIn(run(change((item) => ({ quantity: item.quantity + 100 })))); assert.ok(!more.openingCost); assert.ok(costIn(run(change(() => ({ taxRateOverride: '10' })))).openingCost);
  // 没有到账的，凭据也不留
  const undone = run(() => act.unconfirm(live.dividendLedger.find((item) => payoutKey(item) === DUE))).dividendLedger.find((item) => payoutKey(item) === DUE); assert.ok(!undone.confirmed && !undone.receipt); assert.equal(debt.revisions.length, one.book().revisions.length);
});

test('再切回来，说不清的都停下：少了没有标记、标记丢了、删掉的又回来、改了时间却没变、余额对不上', async () => {
  const { old, extra, wrong, round, sell, run, tamper } = await returned();
  const stops = (answer, code, family) => { refused(answer, 'no-evidence'); assert.ok(!answer.text && !answer.snapshot); assert.ok(answer.gaps.some((item) => item.code === code && item.family === family), JSON.stringify(answer.gaps)); };
  for (const family of ['trades', 'cashFlows', 'ipoRounds', 'holdings']) stops(tamper((next) => { next[family].pop(); }), 'missing', family);
  stops(tamper((next) => { next.dividendLedger = next.dividendLedger.filter((item) => item !== paidOf(next.dividendLedger)); }), 'missing', 'dividendLedger'); stops(tamper((next) => { next.dailySnapshots.shift(); }), 'missing', 'dailySnapshots');
  // 有标记，钱却没有跟着动
  stops(tamper((next) => { next.cashFlows = next.cashFlows.filter((item) => item.id !== extra); next.recordTombstones.cashFlowIds.push(extra); }), 'cash', 'account'); stops(tamper((next) => { next.currentCashCny += 1; }), 'cash', 'account'); stops(tamper((next) => { next.currentCashCny = null; next.currentCashAsOfDate = ''; }), 'cash', 'account');
  stops(tamper((next) => { next.recordTombstones.cashFlowIds = []; }), 'mark-lost', 'cashFlows');
  stops(tamper((next) => { next.cashFlows.push({ ...pick(next, 'cashFlows', extra), id: wrong, amountCny: 77, cashTrackedCny: 77 }); next.currentCashCny += 77; }), 'returned', 'cashFlows');
  stops(tamper((next) => { pick(next, 'cashFlows', extra).note = '变了'; }), 'older', 'cashFlows'); stops(tamper((next) => { const own = pick(next, 'ipoRounds', round); own.sells = own.sells.filter((item) => item.id !== sell); next.currentCashCny -= 2400; }), 'older', 'ipoRounds');
  // 旧版删年度回填不留标记，说明是哪一年才算
  const bare = inOld(old, () => { live.yearlyManual = live.yearlyManual.filter((item) => item.year !== 2024); }); stops(run(bare), 'missing', 'yearlyManual'); refused(run(bare, { years: ['2023'] }), 'no-evidence');
  const said = run(bare, { years: ['2024'] }); assert.ok(said.ok, JSON.stringify(said.gaps)); assert.ok(!said.snapshot.yearlyManual?.some((item) => item.year === 2024));
  // 其他算进来的一处都没有
  stops(run(NORMAL), 'missing', 'cashFlows'); refused(run('{"version":5,"holdings":[]}'), 'no-evidence'); refused(run(''), 'old-damaged');
});

test('依据要是新加的：原来就有的标记不算，忽略名单和删除标记有一样就行', () => {
  const base = JSON.parse(NORMAL); const paid = paidOf(base.dividendLedger); const id = paid.sourceId; const env = { market, today: later(DAY, 0) };
  const look = (change, before = () => {}) => { const [from, to] = [copy(base), copy(base)]; before(from); before(to); change(to); return gapsIn(from, to, env).filter((item) => item.family !== 'account').map((item) => item.code); };
  const drop = (next) => { next.dividendLedger = next.dividendLedger.filter((item) => item.sourceId !== id); }; const ignore = (next) => { (next.dividendLedgerIgnored ||= []).push(id); }; const bury = (next) => { (next.dividendLedgerTombstones ||= []).push({ sourceId: id, incomeDate: DAY }); };
  assert.deepEqual(look(drop), ['missing']); assert.deepEqual(look(drop, ignore), ['missing']); assert.deepEqual(look((next) => { drop(next); ignore(next); }), []); assert.deepEqual(look((next) => { drop(next); bury(next); }), []); assert.deepEqual(look((next) => { drop(next); bury(next); }, ignore), []);
  // 删掉的实收又回来
  const add = (next) => { next.dividendLedger.push(copy(paid)); }; assert.deepEqual(look(add, (next) => { drop(next); ignore(next); }), ['returned']);
  // 手填过、还没到账的，同一次派息已经有到账的那条
  const hand = (next) => { next.dividendLedger.push({ ...copy(paid), id: 'dv_hand', sourceId: id.replace(/\|[\d.]+\|/, '|0.0777|'), amountPerShare: 0.0777, confirmed: false, confidence: 'manual' }); }; const undo = (next) => { next.dividendLedger = next.dividendLedger.filter((item) => item.id !== 'dv_hand'); };
  assert.deepEqual(look(undo, hand), []); assert.deepEqual(look((next) => { undo(next); const own = next.dividendLedger.find((item) => item.sourceId === id); own.confirmed = false; own.confidence = 'snapshot'; own.updatedAt = '2030-01-01T00:00:00Z'; }, hand), ['missing']);
  // 撤掉的持仓又买回来，标记跟着没了
  const gone = (next) => { next.recordTombstones = { ...next.recordTombstones, holdingSymbols: ['000001.SZ'] }; }; const clear = (next) => { next.recordTombstones.holdingSymbols = []; };
  assert.deepEqual(look(clear, gone), ['mark-lost']); assert.deepEqual(look((next) => { clear(next); next.holdings.push({ ...copy(next.holdings[0]), symbol: '000001.SZ', localId: 99 }); }, gone), []);
  // 旧版没有办法把余额变成没填过
  const zero = copy(base); ['trades', 'cashFlows', 'dividendLedger'].forEach((family) => zero[family].forEach((item) => { item.cashTrackedCny = 0; })); assert.ok(gapsIn(zero, { ...copy(zero), currentCashCny: null, currentCashAsOfDate: '' }, env).some((item) => item.code === 'cash')); assert.deepEqual(gapsIn(zero, { ...copy(zero), currentCashCny: 5 }, env), []);
});

test('切换以后只改过余额或负债的，拿切换前的旧文件来也认得出', async () => {
  for (const intent of [{ kind: 'liability', values: { date: DAY, amountCny: '12000', cash: 'keep', note: '' } }, { kind: 'calibrate', values: { date: DAY, amountCny: '9000', note: '' } }]) {
    const one = await device(sky()); await one.submit(intent); const result = back(one); const old = passed(result); const run = (current) => comeBack({ pack: result.pack, current }, at(one));
    assert.ok(refused(run(NORMAL), 'no-evidence').gaps.some((item) => item.code === 'stale'), intent.kind); assert.ok(run(result.restored).ok);
    const more = run(inOld(old, () => { live.liabilityCny = 11000; })); assert.ok(more.ok, JSON.stringify(more.gaps)); assert.equal(more.snapshot.liabilityCny, 11000);
  }
});

test('退回旧版时，旧版那份也一样要有依据；用户在旧版里真删的照样认', async () => {
  const one = await device(sky()); await one.deposit(100); const [flow] = JSON.parse(NORMAL).cashFlows; const give = (current, more = {}) => back(one, { current, ...more });
  for (const change of [(next) => next.trades.pop(), (next) => next.cashFlows.pop(), (next) => { next.trades = []; }, (next) => { next.dividendLedger = next.dividendLedger.filter((item) => !item.confirmed); }]) { const now = JSON.parse(NORMAL); change(now); const answer = refused(give(JSON.stringify(now)), 'no-evidence'); assert.ok(!answer.restored && !answer.pack && answer.gaps.length); }
  const dropped = passed(give(inOld(JSON.parse(NORMAL), () => { act.dropCash(flow.id); act.dropPayout(paidOf()); act.add('cf_old', 40); }))); assert.ok(!pick(dropped, 'cashFlows', flow.id) && pick(dropped, 'cashFlows', 'cf_old')); assert.ok(dropped.recordTombstones.cashFlowIds.includes(flow.id));
});

test('没用旧版记过账，也以恢复包为准切回来：停写以后才并进来的一笔不少，各设备再同步不重不漏', async () => {
  const { cloud, one, two } = await pair(); await one.deposit(100); await synced(one); await synced(two); const closed = seal(await cloud.text()); await cloud.put(closed);
  const phone = await two.deposit(30); const saved = file(two); const env = at(two);
  // 直接解封只到停写那一刻，命令要先看有没有漏掉的
  near(readExchange(unseal(closed)).snapshot.currentCashCny, START + 100); assert.deepEqual(refused(covers(closed, [saved], env), 'not-covered').missing, [1]); assert.ok(covers(closed, [file(one)], env).ok);
  const result = rollBack({ ledger: closed, original: NORMAL, also: [saved] }, env); passed(result); assert.ok(covers(result.pack, [saved, file(one)], env).ok);
  // 清设备以前又记了一笔，备份就不在里面了
  await two.deposit(5); assert.deepEqual(refused(covers(result.pack, [file(one), file(two)], env), 'not-covered').missing, [2]);
  const again = comeBack({ pack: result.pack, unchanged: true, remote: closed }, env); assert.ok(again.ok, again.reason); near(again.snapshot.currentCashCny, START + 130); assert.deepEqual(again.changes, []);
  assert.equal(again.snapshot.cashFlows.filter((item) => item.id === phone.recordId).length, 1); assert.deepEqual(again.snapshot.revisions, result.book.revisions);
  // 云端已经不是停写时那份，不能拿新文件去盖
  [unseal(closed), seal(file(two)), file(one), '{'].forEach((remote) => refused(comeBack({ pack: result.pack, unchanged: true, remote }, env), 'remote-moved')); refused(comeBack({ pack: result.pack, unchanged: true, current: result.restored }, env), 'two-ways'); refused(comeBack({ pack: result.pack }, env), 'old-damaged');
  // 放回云端以后，留着账本的两台都接得上，手机后来那 5 元也在
  await cloud.put(again.text); await synced(one); await synced(two); await synced(one); [one, two].forEach((item) => { near(item.cash(), START + 135); assert.equal(item.book().cashFlows.filter((flow) => flow.id === phone.recordId).length, 1); });
  const other = await device(sky()); await other.ledger.begin({ date: DAY, symbols: '', cash: '5', debt: '0' }, { op: newOperation() }); refused(covers(result.pack, [file(other)], env), 'other-book'); refused(covers(result.pack, ['{'], env), 'damaged');
});

test('旧版自己存回去会带缩进，按那个大小判断云端放不放得下', async () => {
  const one = await device(sky()); const small = back(one).report; assert.ok(!small.tooLarge && small.savedBytes > small.bytes);
  const book = copy(one.book()); const day = book.dailySnapshots[0]; const first = Date.parse('2015-01-01'); const many = Array.from({ length: Math.floor(880000 / JSON.stringify(day).length) }, (_, index) => ({ ...copy(day), date: new Date(first + index * 86400000).toISOString().slice(0, 10) })); const raw = JSON.parse(NORMAL); raw.dailySnapshots = [...many, ...raw.dailySnapshots]; book.dailySnapshots = [...many, ...book.dailySnapshots];
  const { report } = rollBack({ ledger: writeExchange(book), original: JSON.stringify(raw) }, at(one)); assert.ok(report.tooLarge && report.bytes < 1024 * 1024 && report.savedBytes > 1024 * 1024, JSON.stringify([report.bytes, report.savedBytes]));
});

/* 随意记一串再退回去。种子固定 */
function dice(seed) { let value = seed; return (limit) => { value = (Math.imul(value, 1103515245) + 12345) & 0x7fffffff; return (value >>> 8) % limit; }; }
const SYMBOLS = ['600900.SH', '600036.SH', '601398.SH', '601939.SH']; const DAYS = ['2025-12-20', '2026-03-02', '2026-06-15', '2026-08-01', DAY];
for (let seed = FROM; seed <= TO; seed += 1) test(`第 ${seed} 组：随意记 24 次再退回旧版，对得平；旧版记一笔再切回来也对得平`, async () => {
  const roll = dice(seed * 6007); const one = await device(sky()); const made = []; const log = [];
  for (let step = 0; step < 24; step += 1) {
    one.at.now += 60000; const date = DAYS[roll(DAYS.length)]; const count = String(seed * 100 + step + 1); const kind = roll(12); const last = made[roll(Math.max(1, made.length))]; log.push([kind, date, count]);
    const attempt = async (intent) => { const answer = await one.ledger.submit(intent, { op: newOperation() }); if (answer.ok) return answer.revision; assert.equal(answer.reason, 'problem', JSON.stringify(answer)); return null; };
    const add = async (intent) => { const revision = await attempt(intent); if (revision) made.push(revision); };
    if (kind < 3) await add({ kind: 'trade', values: { date, symbol: SYMBOLS[roll(4)], side: roll(4) ? 'buy' : 'sell', shares: count, price: '7.31', currency: 'CNY', feeCny: '1.2', bucket: 'core', note: '' } });
    else if (kind === 3) await add({ kind: 'cash', values: { date, type: roll(2) ? 'deposit' : 'withdrawal', amountCny: count, note: '' } });
    else if (kind === 4) await add({ kind: 'ipo', values: { name: `新股${count}`, date, shares: count, price: '3.33', feeCny: String(roll(9)), note: '' } });
    else if (kind === 5) { const own = made.filter((item) => item.family === 'ipoRounds').at(-1); if (own) await attempt({ kind: 'ipoSell', round: own.recordId, values: { date: DAY, shares: '37', price: '4.21', feeCny: String(roll(5)) } }); }
    else if (kind === 6 && last) await one.ledger.remove(last.family, last.recordId);
    else if (kind === 7 && last) await one.ledger.undo(last.id);
    else if (kind === 8) await attempt({ kind: 'calibrate', values: { date, amountCny: count, note: '' } });
    else if (kind === 9) await attempt({ kind: 'liability', values: { date: DAY, amountCny: count, cash: roll(2) ? 'move' : 'keep', note: '' } });
    else if (kind === 10) { const due = one.view().dividends.items.filter((item) => item.status === 'due'); if (due.length) await attempt({ kind: 'receipt', id: due[roll(due.length)].sourceId, values: { date: DAY } }); }
    else if (kind === 11) await attempt({ kind: 'yearly', id: String(2020 + roll(6)), values: { endNet: count, inflow: '5' } });
  }
  const story = JSON.stringify(log); const result = back(one); const old = opened(passed(result, story), one); near(old.currentCashCny ?? 0, one.cash() ?? 0, story);
  old.cashFlows.push({ id: 'cf_during', date: DAY, type: 'deposit', amountCny: 60, cashTrackedCny: 60, note: '', createdAt: `${DAY}T16:00:00Z`, updatedAt: `${DAY}T16:00:00Z` }); if (old.currentCashCny !== null) old.currentCashCny += 60;
  const again = comeBack({ pack: result.pack, current: JSON.stringify(old) }, at(one)); assert.ok(again.ok, `${story} ${JSON.stringify(again)}`); near(again.snapshot.currentCashCny ?? 0, (one.cash() ?? -60) + 60, story);
  ['trades', 'ipoRounds', 'revisions'].forEach((family) => assert.equal((again.snapshot[family] || []).length, (one.book()[family] || []).length, `${family} ${story}`));
  // 旧版那边也随意做几步，都是用户自己做的，要认；余额等于旧版那时的
  const steps = []; const busy = inOld(old, () => { for (let step = 0; step < 6; step += 1) {
    const kind = roll(6); const one = live.cashFlows[roll(Math.max(1, live.cashFlows.length))]; steps.push(kind);
    if (kind === 0) act.add(`cf_${seed}_${step}`, 100 + step); else if (kind === 1 && one) act.edit(one.id, 200 + step); else if (kind === 2 && one) act.dropCash(one.id);
    else if (kind === 3 && paidOf()) act.dropPayout(paidOf()); else if (kind === 4 && paidOf()) act.unconfirm(paidOf()); else if (kind === 5) oldApp.setCurrentCashBalance(5000 + step, DAY);
  } });
  const mixed = comeBack({ pack: result.pack, current: busy }, at(one)); assert.ok(mixed.ok, `${steps} ${story} ${JSON.stringify([mixed.reason, mixed.gaps, mixed.conflicts])}`); near(mixed.snapshot.currentCashCny ?? 0, JSON.parse(busy).currentCashCny ?? 0, `${steps} ${story}`);
});
