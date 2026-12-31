/* 持股变了，派息跟着变（E2 起）。买卖、更正和改期初股数都用这一套 */
import { state } from '../state.js';
import { getEffectiveHoldingQuantityAtDate, normalizeEconomicDividendEntries } from '../compute.js';
import {
  addDaysToDateLabel, canonicalDividendSourceId, dividendIgnoreKey, normalizeQuoteDividendEvent, parsePercentOverride,
  resolveEffectivePayDate, resolveFxRate, roundMoney, sanitizeDividendLedgerEntry
} from '../utils.js';
import { EPSILON, payoutKey, rows } from './basis.js';

/* ── 派息 ──
   除权日前一天持有多少股，决定这次派息有多少。补录或改动旧交易后，还没确认的派息按差额改股数；
   原来因为没有持股而缺的那几次补上。确认到账的、手动填过的不动。 */
const settledDividend = (item) => item.confirmed === true || item.confidence === 'manual' || item.sharesSource === 'manual';
export const sharesBefore = (item) => getEffectiveHoldingQuantityAtDate(item.symbol, addDaysToDateLabel(item.exDate, -1));
const priced = (item, shares) => { const grossCny = roundMoney(item.amountPerShare * shares * item.fxRate); return { ...item, shares, grossCny, netCny: roundMoney(grossCny * (1 - item.taxRate)) }; };

export function reviseDividends({ symbols, from, apply, restore = [], today, stamp }) {
  const touched = state.dividendLedger.filter((item) => symbols.includes(item.symbol) && item.exDate > from);
  const before = new Map(touched.map((item) => [item, sharesBefore(item)]));
  apply();
  const changes = []; const kept = [];
  touched.forEach((item) => {
    const moved = sharesBefore(item) - before.get(item);
    if (Math.abs(moved) < EPSILON) return;
    if (settledDividend(item)) { kept.push(item.sourceId); return; }
    const back = restore.find((change) => change.id === item.sourceId && change.after && Math.abs(change.after.shares - item.shares) < EPSILON);
    if (back) { changes.push({ from: item, to: back.before ? { ...item, ...back.before, updatedAt: stamp } : null }); return; }
    changes.push({ from: item, to: { ...priced(item, Math.max(0, Number((item.shares + moved).toFixed(6)))), sharesSource: 'positionLedger', updatedAt: stamp } });
  });

  const ignored = new Set([...state.dividendLedgerIgnored, ...state.dividendLedgerTombstones.map((item) => item.sourceId)].map(dividendIgnoreKey));
  const known = new Set(state.dividendLedger.map((item) => dividendIgnoreKey(item.sourceId)));
  symbols.forEach((symbol) => {
    const holding = state.holdings.find((item) => item.symbol === symbol);
    if (!holding) return;
    const found = rows(state.quotes[symbol]?.dividends).map((item) => normalizeQuoteDividendEvent(item, symbol)).filter((event) => event && event.amountPerShare > 0
      && event.exDate > from && event.exDate <= today && event.exDate >= state.positionOpeningDate && ![...ignored, ...known].includes(dividendIgnoreKey(event.sourceId)));
    const fresh = found.map((event) => {
      const shares = sharesBefore({ symbol, exDate: event.exDate });
      if (shares <= EPSILON) return null;
      const day = state.dailySnapshots.filter((item) => item.date < event.exDate).sort((left, right) => (left.date < right.date ? 1 : -1))[0];
      const item = priced({ amountPerShare: event.amountPerShare, fxRate: resolveFxRate(event.currency, day?.rates || state.rates), taxRate: (parsePercentOverride(holding.taxRateOverride) ?? 0) / 100 }, shares);
      const paid = resolveEffectivePayDate(event.exDate, event.payDate, symbol).date || event.exDate;
      return sanitizeDividendLedgerEntry({
        id: `div_${event.sourceId.replace(/[^A-Z0-9]+/gi, '_').replace(/^_+|_+$/g, '')}`, sourceId: event.sourceId, symbol, exDate: event.exDate, payDate: event.payDate || '', eventSource: event.source,
        currency: event.currency, ...item, sharesSource: 'positionLedger', bucket: holding.bucket, receiptStatus: paid <= today ? 'due' : 'pending', confidence: 'estimated', confirmed: false, note: '', createdAt: stamp, updatedAt: stamp
      });
    }).filter(Boolean);
    normalizeEconomicDividendEntries(fresh).forEach((item) => changes.push({ from: null, to: item }));
  });
  return { changes, kept };
}

/* 把改动写进候选账本，并记下前后各是多少 */
export function applyDividends(snapshot, result, changes, { removes, others, stamp }) {
  if (!changes.length) return;
  let ledger = rows(snapshot.dividendLedger);
  const facts = (item) => item && { shares: item.shares, grossCny: item.grossCny, netCny: item.netCny, sharesSource: item.sharesSource };
  changes.forEach(({ from, to }) => {
    const name = canonicalDividendSourceId((from || to).sourceId);
    const at = ledger.findIndex((item) => payoutKey(item) === name);
    // 预计金额会随汇率和税率重算，撤销要回到账上原来写的那个数
    const was = facts(ledger[at] || from);
    if (!to) { ledger = ledger.filter((_, index) => index !== at); removes.push(`dividendLedger|${dividendIgnoreKey(from.sourceId)}|`); }
    else if (at < 0) ledger = [...ledger, to];
    else ledger = ledger.map((item, index) => (index === at ? { ...item, ...facts(to), updatedAt: stamp } : item));
    others.push({ family: 'dividendLedger', id: (from || to).sourceId, before: was, after: facts(to) });
  });
  result.dividendLedger = ledger.slice().sort((left, right) => `${left?.exDate}|${left?.symbol}`.localeCompare(`${right?.exDate}|${right?.symbol}`));
}
