/* 打新（F2）：每轮的成本、每笔卖出的收益。现金、在途成本仍用旧版的函数，这里只补两件旧版没有的事：
   单列的费用，以及除不尽时的尾差。只读内存，不写存储。 */
import { computeIpoRounds } from '../compute.js';
import { roundMoney, safeNumber, sanitizeIpoRoundEntry } from '../utils.js';

const blank = (value) => value === undefined || value === null || value === '';
const feeOf = (raw) => (blank(raw?.feeCny) ? null : Math.max(0, roundMoney(safeNumber(raw.feeCny, 0))));

/* 从原文读一轮。旧版清洗会丢掉费用，这里按原文补回来：缴款费用摊进每股成本，卖出费用从每股售价里扣，
   于是旧版的现金、在途、年度合计都已经含费。旧记录没有单列费用的，什么都不动，也不去猜。
   paidPerShare、dealPrice 是填写时的发行价和成交价 */
export function cleanRound(raw, index = 0) {
  const round = sanitizeIpoRoundEntry(raw, index);
  if (!round) return null;
  const sold = new Map((Array.isArray(raw.sells) ? raw.sells : []).map((sell, order) => [typeof sell?.id === 'string' && sell.id.trim() ? sell.id.trim() : `ips_${index + 1}_${order + 1}`, sell]));
  const fee = feeOf(raw);
  // 旧版把同一天的几笔卖出按编号排，编号是随机的，成本尾差会落到不同的笔上。改为按记下的先后
  const turn = [...sold.keys()];
  const sells = round.sells.sort((left, right) => (left.date === right.date ? turn.indexOf(left.id) - turn.indexOf(right.id) : left.date < right.date ? -1 : 1));
  const listed = (own, amount, name) => (own === null ? {} : { feeCny: own, [name]: amount });
  return {
    ...round, ...listed(fee, round.costPerShare, 'paidPerShare'), costPerShare: fee ? (roundMoney(round.shares * round.costPerShare) + fee) / round.shares : round.costPerShare,
    sells: sells.map((sell) => { const own = feeOf(sold.get(sell.id)); return { ...sell, ...listed(own, sell.price, 'dealPrice'), price: own ? (roundMoney(sell.shares * sell.price) - own) / sell.shares : sell.price }; })
  };
}
/* 载入以后，把费用接到内存里的各轮上 */
export function readRounds(rounds, snapshot) {
  const known = new Map((Array.isArray(snapshot.ipoRounds) ? snapshot.ipoRounds : []).map(cleanRound).filter(Boolean).map((item) => [item.id, item]));
  return rounds.map((item) => known.get(item.id) || item);
}
/* 旧版校准现金时漏了打新：缴款和卖出早于校准日，余额里已经有了，标记却还留着，再改就会多冲一次。载入时归零 */
export const settleOldMarks = (rounds, on) => {
  const own = (item, date) => (item.cashTrackedCny && date < on ? { ...item, cashTrackedCny: 0 } : item);
  return rounds.map((round) => ({ ...own(round, round.buyDate), sells: round.sells.map((sell) => own(sell, sell.date)) }));
};

/* 每笔卖出结转多少成本，等于卖出前后剩余成本之差。这样各笔加起来正好是全部成本，除不尽的一两分落在最后一笔 */
export function ipoRounds() {
  return computeIpoRounds().rounds.map((round) => {
    if (round.soldShares > round.shares + 0.000001) return { ...round, sells: round.sells.map((sell) => ({ ...sell, costCny: roundMoney(sell.proceedsCny - sell.realizedPnlCny) })) };
    let [left, rest] = [round.shares, round.costCny];
    const sells = round.sells.map((sell) => {
      left -= sell.shares;
      const after = left > 0.000001 ? roundMoney(left * round.costPerShare) : 0;
      const costCny = roundMoney(rest - after);
      rest = after;
      return { ...sell, costCny, realizedPnlCny: roundMoney(sell.proceedsCny - costCny) };
    });
    return { ...round, sells, realizedPnlCny: roundMoney(sells.reduce((sum, sell) => sum + sell.realizedPnlCny, 0)) };
  });
}
/* 按卖出日归年，和旧版一致 */
export const ipoYear = (rounds, year) => roundMoney(rounds.flatMap((round) => round.sells).filter((sell) => sell.date.startsWith(String(year))).reduce((sum, sell) => sum + sell.realizedPnlCny, 0));
