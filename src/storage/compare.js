/* 两份账本差在哪里（H1）。只比人记下的内容：持仓、流水、股息、年度手填和余额。
   行情、界面停在哪里、保存时间不算差别。回答三件事：
   一份里有没有装着另一份的全部内容，两份是不是同一本账的先后版本，各多出几笔。 */
import { RECORD_FAMILIES } from './ledger-inspect.js';
import { idOf } from './ledger-check.js';
import { isRecord } from './snapshot.js';

const KEPT = ['trades', 'cashFlows', 'ipoRounds', 'options', 'investModels', 'decisions', 'dividendLedger', 'yearlyManual', 'holdings'];
/* 单独一个数的几项。没写和空着是一回事 */
const BALANCES = ['liabilityCny', 'currentCashCny', 'currentCashAsOfDate', 'positionOpeningDate'];
const rows = (snapshot, family) => (Array.isArray(snapshot?.[family]) ? snapshot[family] : []);

/* 字段先后不影响比较 */
const steady = (value) => (Array.isArray(value) ? value.map(steady) : isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, steady(value[key])])) : value);
const text = (value) => JSON.stringify(steady(value)) ?? '';
/* 旧版导出时会整理一遍记录，补上默认值。两边都整理过再比，免得把写法不同当成改动。读不懂的比原文 */
const contentOf = (family, item) => { const read = isRecord(item) ? RECORD_FAMILIES[family][1](item, 0) : null; return text(read || item); };
const listed = (snapshot, family) => rows(snapshot, family).map((item) => ({ content: contentOf(family, item), item }));
/* 程序自己估出来的派息，隔天就会重算，不算人记的 */
const byHand = (family, item) => family !== 'dividendLedger' || item?.confirmed === true || item?.confidence === 'manual' || item?.receiptStatus === 'received';

const marksOf = (snapshot) => [
  ...Object.entries(isRecord(snapshot.recordTombstones) ? snapshot.recordTombstones : {}).flatMap(([list, items]) => (Array.isArray(items) ? items.map((item) => `${list}|${text(item)}`) : [])),
  ...['dividendLedgerIgnored', 'dividendLedgerTombstones'].flatMap((list) => rows(snapshot, list).map((item) => `${list}|${text(item)}`))
];

/* whole 里是不是装着 part 的全部内容。多出来的不管；少一笔、改过一个数、丢一个删除标记都算没有装全 */
export function covers(whole, part) {
  if (!whole || !part) return false;
  if (BALANCES.some((field) => (whole[field] ?? '') !== (part[field] ?? ''))) return false;
  for (const family of KEPT) {
    const left = new Map();
    listed(whole, family).forEach(({ content }) => left.set(content, (left.get(content) || 0) + 1));
    for (const { content } of listed(part, family)) { const count = left.get(content) || 0; if (!count) return false; left.set(content, count - 1); }
  }
  // 每日快照会自己更新，有那一天就行
  for (const family of ['dailySnapshots', 'yearlyArchives', 'yearlyHoldings']) {
    const days = new Set(rows(whole, family).map((item) => idOf(family, item)));
    if (rows(part, family).some((item) => !days.has(idOf(family, item)))) return false;
  }
  const marks = new Set(marksOf(whole));
  return marksOf(part).every((mark) => marks.has(mark));
}

/* 一条记录自己的身份，改了数也不变。没有把握的给空：
   随机编号只会出自同一本账；cf_1 这样按次序补的编号，别人的账里也有，要日期和种类也相同才算；
   持仓看代码和建立时间，要精确到毫秒；自动派息的编号取自公开的派息，谁持有都一样，不算 */
const ORDINAL = /^[a-z]+_?\d+$/i;
const PUBLIC = /^(div|announced|forecast)_/i;
function identity(family, item) {
  const read = isRecord(item) ? RECORD_FAMILIES[family][1](item, 0) : null;
  const id = read && idOf(family, item);
  if (!id || family === 'yearlyManual') return '';
  if (family === 'holdings') return /\.\d{3}Z$/.test(read.createdAt) ? text([id, read.createdAt]) : '';
  if (family === 'dividendLedger' && PUBLIC.test(id)) return '';
  return ORDINAL.test(id) ? text([id, read.date || read.buyDate || read.exDate, read.type || read.side || '', read.symbol || read.name || '']) : id;
}

/* 两份是不是同一本账的先后版本：账本标识相同，有一笔一模一样的记录，或有同一条记录的先后两种写法。
   旧版导出的文件没有账本标识，只能看记录 */
export function related(left, right) {
  if (!left || !right) return false;
  if (left.ledgerInfo?.id && left.ledgerInfo.id === right.ledgerInfo?.id) return true;
  return KEPT.some((family) => {
    const signs = (snapshot) => listed(snapshot, family).flatMap(({ content, item }) => [`=${content}`, identity(family, item)]).filter(Boolean);
    const known = new Set(signs(left));
    return signs(right).some((sign) => known.has(sign));
  });
}

/* 同一次派息整理后编号可能会变，靠代码、除息日、每股金额和币种认。同一天的普通息和特别息金额不同，是两笔 */
const payout = (item) => { const read = RECORD_FAMILIES.dividendLedger[1](item, 0); return read ? text([read.symbol, read.exDate, read.amountPerShare, read.currency]) : ''; };
/* 逐笔配对，每条只用一次，和先后次序无关。给出两边各自配不上的 */
function pairOff(before, after, nameOf) {
  const free = new Map();
  after.forEach((row) => { const name = nameOf(row); if (name) free.set(name, [...(free.get(name) || []), row]); });
  const used = new Set();
  const old = before.filter((row) => { const match = free.get(nameOf(row))?.shift(); if (match) used.add(match); return !match; });
  return [old, after.filter((row) => !used.has(row))];
}

/* 校准现金会改每一笔上的现金标记，那不算改了这一笔（H2） */
const unmarked = (item) => { if (!isRecord(item)) return item; const { cashTrackedCny, ...rest } = item; ['sells', 'events'].filter((list) => Array.isArray(rest[list])).forEach((list) => { rest[list] = rest[list].map(unmarked); }); return rest; };

/* 从 before 看 after：多了几笔，少了几笔，几笔内容不同 */
export function differences(before, after) {
  const found = { more: 0, less: 0, changed: 0, balances: BALANCES.slice(0, 2).some((field) => (before?.[field] ?? '') !== (after?.[field] ?? '')) };
  for (const family of KEPT) {
    const all = [before, after].map((snapshot) => rows(snapshot, family).map((item) => ({ content: contentOf(family, unmarked(item)), item })).filter(({ item }) => byHand(family, item)));
    // 先去掉一模一样的，剩下的按编号找，股息再按是不是同一次派息找
    const differ = pairOff(...all, ({ content }) => content);
    let left = pairOff(...differ, ({ item }) => idOf(family, item));
    if (family === 'dividendLedger') left = pairOff(...left, ({ item }) => payout(item));
    found.less += left[0].length;
    found.more += left[1].length;
    found.changed += differ[0].length - left[0].length;
  }
  return found;
}
