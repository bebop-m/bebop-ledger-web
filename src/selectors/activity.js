/* 统一流水（F3）：买卖、出入金、股息、打新缴款和每一次卖出、借还款、现金校准、负债修订，放在同一条时间线上。
   每一行都带着原记录的标识，点开就是那一笔。只读，不另存一份，所以重载、重新结算都不会多出来。
   净入金只算出入金。借还款动现金但不算；校准和负债修订改的是余额，不是收支，合计里也不加。 */
import { roundMoney } from '../utils.js';

const rows = (value) => (Array.isArray(value) ? value : []);
const sum = (list, of) => roundMoney(list.reduce((total, item) => total + of(item), 0));

/* 标签的先后就是种类的编号 */
export const KINDS = ['全部', '买卖', '出入金', '股息', '打新', '校准与负债'];
export const OTHER = 5;
export const OPTION = 6;

/* ── 校准与负债现在算数的每一次 ──
   它们没有单独的记录，内容写在修订里。更正换掉那一次的内容，删除把它拿走，撤销再退回去。
   recordId 是 cash 或 liability。每一次给出第一次记下的 first、现在用着的 now，和最后一次动它的时间 at（撤销也算） */
export function liveEntries(revisions, recordId) {
  const done = [];
  rows(revisions).filter((item) => item?.family === 'account' && item.recordId === recordId).forEach((item) => {
    if (item.undoes && item.undoes === done.at(-1)?.id) done.pop(); else done.push(item);
  });
  // 撤销的撤销就是恢复，当成原来那一次
  const all = rows(revisions);
  const rootOf = (item) => { let root = item; while (root?.undoes) { const { undoes } = root; root = all.find((one) => one.id === undoes); } return root || item; };
  const touched = new Map();
  all.filter((item) => item?.family === 'account' && item.recordId === recordId).forEach((item) => { const root = rootOf(item); touched.set(root.origin || root.id, item.at); });
  const list = [];
  done.forEach((item) => {
    const root = rootOf(item);
    const at = root.origin ? list.findIndex((one) => one.id === root.origin) : -1;
    if (root.action === 'remove') { if (at >= 0) list.splice(at, 1); return; }
    if (at >= 0) list[at] = { ...list[at], now: root };
    else list.push({ id: root.id, first: root, now: root });
  });
  return list.map((item) => ({ ...item, at: touched.get(item.id) }));
}
const loanOf = ({ now }) => rows(now.others).find((item) => item.family === 'loanFlows')?.after || null;
/* 一次负债修订填的内容，给更正时带出来。删掉又撤销回来，内容一样也是新的一版，才能再删一次 */
export function debtRecord(revisions, id) {
  const found = liveEntries(revisions, 'liability').find((item) => item.id === id);
  if (!found) return null;
  const { date, note = '', amountCny } = found.now.after;
  return { id, date, note, amountCny, cash: loanOf(found) ? 'move' : 'keep', updatedAt: found.at };
}

/* 读模型用：校准、负债修订和借还款 */
export function adjustmentsOf(revisions, { loanFlows = [], liabilityCny = 0 } = {}) {
  const calibrations = liveEntries(revisions, 'cash').filter((item) => item.now.after).map(({ id, now }, index, list) => ({
    id, date: now.after.date, amountCny: now.after.amountCny, deltaCny: now.effect?.cash?.delta ?? null, note: now.after.note || '', first: !now.before, latest: index === list.length - 1
  }));
  const used = new Set();
  const debts = liveEntries(revisions, 'liability').map((item, index, list) => {
    const { id, first, now } = item;
    const own = loanFlows.find((loan) => loan.id === loanOf(item)?.id);
    if (own) used.add(own.id);
    const latest = index === list.length - 1;
    // 旧版里又直接改过负债的，这一次就不再是最近的一次
    return { id, date: own?.date || now.after.date, fromCny: first.before.amountCny, toCny: now.after.amountCny, cashCny: own ? own.amountCny : null, note: now.after.note || '', latest, editable: latest && Math.abs(now.after.amountCny - liabilityCny) <= 0.004 };
  });
  const loose = loanFlows.filter((loan) => !used.has(loan.id)).map((loan) => ({ id: loan.id, date: loan.date, fromCny: null, toCny: null, cashCny: loan.amountCny, note: '', latest: false, editable: false }));
  return { calibrations, debts: [...debts, ...loose] };
}

/* ── 时间线 ──
   amountCny 是现金变化。plain 表示它不是一笔收支，不进合计 */
export const legId = (round, sell) => (sell ? `${round.id}|${sell.id}` : `${round.id}|`);
export function buildActivity(view) {
  const { calibrations, debts } = view.adjustments;
  const list = [
    ...view.trades.map((item) => ({ key: `trade|${item.id}`, kind: 1, type: item.side === 'sell' ? 'sell' : 'buy', date: item.date, symbol: item.symbol, amountCny: item.early ? 0 : item.cashImpactCny, action: `sheet:trade:${item.id}`, item })),
    ...view.cashFlows.map((item) => ({ key: `flow|${item.id}`, kind: 2, type: item.signedCny < 0 ? 'out' : 'in', date: item.date, amountCny: item.signedCny, action: `sheet:flow:${item.id}`, item })),
    ...view.receipts.map((item) => ({ key: `receipt|${item.sourceId || item.id}`, kind: 3, type: 'dividend', date: item.date, symbol: item.symbol, amountCny: item.amountCny, action: `sheet:payout:${item.sourceId}`, item })),
    ...view.ipoRounds.flatMap((round) => [
      { key: `ipo|${legId(round)}`, kind: 4, type: 'ipoBuy', date: round.buyDate, round, amountCny: -round.costCny, action: `sheet:ipoLeg:${legId(round)}`, item: round },
      ...round.sells.map((sell, index) => ({ key: `ipo|${legId(round, sell)}`, kind: 4, type: 'ipoSell', date: sell.date, round, turn: index + 1, amountCny: sell.netCny, action: `sheet:ipoLeg:${legId(round, sell)}`, item: sell }))
    ]),
    // 接货的股票钱记在那笔买入上，这里只写期权自己收付的
    ...(view.options || []).flatMap((option) => [
      { key: `option|${legId(option)}`, kind: OPTION, type: 'optionOpen', date: option.date, symbol: option.symbol, amountCny: option.cashCny, action: `sheet:option:${option.id}`, item: option },
      ...option.events.filter((event) => event.kind !== 'assign' || event.cashCny).map((event) => ({ key: `option|${legId(option, event)}`, kind: OPTION, type: 'optionEvent', date: event.date, symbol: option.symbol, option, amountCny: event.cashCny, action: `sheet:optionLeg:${legId(option, event)}`, item: event }))
    ]),
    ...debts.map((item) => ({ key: `debt|${item.id}`, kind: OTHER, type: item.cashCny === null ? 'debt' : item.cashCny < 0 ? 'repay' : 'borrow', date: item.date, amountCny: item.cashCny ?? 0, plain: item.cashCny === null, action: `sheet:debt:${item.id}`, item })),
    ...calibrations.map((item) => ({ key: `cash|${item.id}`, kind: OTHER, type: 'calibrate', date: item.date, amountCny: item.deltaCny, plain: true, action: `sheet:calibration:${item.id}`, item }))
  ].map((item, order) => ({ ...item, order }));
  // 最近的在上。同一天里按种类排，同一种后记的在上，每次打开都一样
  return list.sort((left, right) => (left.date !== right.date ? (left.date < right.date ? 1 : -1) : left.kind - right.kind || right.order - left.order));
}

/* 条件：month 是 2026-08 或 2026，since 是从哪天起，who 是证券代码或 ipo:轮次 */
export function filterActivity(list, { kind = 0, month = '', since = '', who = '' } = {}) {
  return list.filter((item) => (!kind || item.kind === kind) && (!month || item.date.startsWith(month)) && (!since || item.date >= since)
    && (!who || (who.startsWith('ipo:') ? item.round?.id === who.slice(4) : item.symbol === who)));
}
export const totalOf = (list) => sum(list.filter((item) => !item.plain), (item) => item.amountCny);

/* 页首三个数，都是本月的 */
export function monthOf(view) {
  const own = (item) => item.date.startsWith(view.today.slice(0, 7));
  return { netInflowCny: sum(view.cashFlows.filter(own), (item) => item.signedCny), dividendCny: sum(view.receipts.filter(own), (item) => item.amountCny) };
}
/* 可选的月份、公司和新股，只列有记录的，最近的在前 */
export function choicesOf(list) {
  const months = [...new Set(list.map((item) => item.date.slice(0, 7)))].filter(Boolean);
  const rounds = new Map(list.filter((item) => item.round).map((item) => [item.round.id, item.round]));
  return { months, years: [...new Set(months.map((item) => item.slice(0, 4)))], symbols: [...new Set(list.map((item) => item.symbol).filter(Boolean))], rounds: [...rounds.values()] };
}
