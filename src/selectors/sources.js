/* 数据从哪来、是什么时候的（D3）。这里只归纳，不改任何数字；页面照着写“数据详情”，别处不再重复提醒。
   价格分两个时间：取到的那一刻，和成交的那一天。周末照样取得到，成交的却是周五。 */
import { formatLocalDate } from '../utils.js';
import { addDays, currencyOfSymbol, inSession, weekdayOf } from './market-days.js';

const localDate = (value) => { const stamp = value ? new Date(value) : null; return stamp && !Number.isNaN(stamp.getTime()) ? formatLocalDate(stamp) : null; };
const localClock = (value) => { const stamp = value ? new Date(value) : null; return stamp && !Number.isNaN(stamp.getTime()) ? [stamp.getHours(), stamp.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':') : null; };

/* 取没取到近 12 个月每股派息。旧版把“近 12 个月没派息”也标成 missing，
   但行情成功取过、没有报错，就是确实不派息；没取到的不能当成 0。持仓页与经营页共用这一条 */
export function dividendKnown(quote, perShare = quote?.dividendPerShareTtm) {
  if (!quote) return false;
  return quote.dividendStatus !== 'missing' || perShare > 0
    || (quote.dividendSource !== 'cache' && Boolean(quote.dividendUpdatedAt) && !quote.dividendFetchError);
}

/* 这一只的价格比整份行情旧：那一次没取到，沿用了更早的 */
export function laggingOn(raw, updatedAt) {
  const [own, whole] = [localDate(raw?.priceUpdatedAt || raw?.fileAt), localDate(updatedAt)];
  return own && whole && own < whole ? own : null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/* 这一只的报价是哪天的：写明了成交日就用成交日，没写的用取到的那天。周末没有开市，取到的仍是周五的 */
export const quotedOn = (raw, updatedAt) => (DATE.test(raw?.tradedOn || '') ? raw.tradedOn : weekdayOf(localDate(raw?.priceUpdatedAt || raw?.fileAt || updatedAt)));

/* 只认写明的成交日，没写的给空 */
export const tradedDay = (raw) => (DATE.test(raw?.tradedOn || '') ? raw.tradedOn : '');
/* 这一只是哪天取到的 */
export const seenDay = (raw, updatedAt) => localDate(raw?.priceUpdatedAt || raw?.fileAt || updatedAt) || '';

/* 这一只自己的报价时刻，毫秒。没写的、比整份行情还晚的不认，也不拿整份行情的时间顶上。
   直接取到的（K2b）要那个市场确实收了盘，才算收盘以后看到的，否则只算到交易所给的那一刻 */
export const quotedAt = (raw, updatedAt) => { const own = Date.parse((raw?.pricedAt && !raw.closing ? raw.pricedAt : raw?.priceUpdatedAt) || ''); return own <= Date.parse(updatedAt) ? own : null; };

/* 现在的净资产是按哪天的价格和汇率算的，历年收益算到这一天。只看持有的那几只：
   又取了一次、价格和汇率都没变，日子不动；真有新报价才往后。
   外币持仓还看汇率：和报价那天以后留下的记录相比变过，算到变的那天；没变就从最早那次算起。
   没有记录可比的，周末沿用周五的。持有的都没有新报价时给 null */
export function valuedDay({ active, feed, points }) {
  const fetched = localDate(feed.ratesUpdatedAt);
  const quoted = new Map(active.map((item) => { const own = feed.quotes.get(item.symbol); return [item, own?.price ? quotedOn(own.raw, feed.updatedAt) : null]; }));
  const rated = [...quoted].map(([{ currency }, day]) => {
    const rate = feed.rates[currency];
    if (!day || rate?.source !== 'market' || !fetched || fetched <= day) return null;
    const kept = points.filter((point) => !point.live && point.date >= day && point.date <= fetched && point.rates?.[currency] > 0);
    const differs = kept.findLastIndex((point) => Math.abs(point.rates[currency] - rate.value) > 1e-6);
    if (differs < kept.length - 1) return kept[differs + 1].date;
    return differs < 0 || fetched === weekdayOf(fetched) ? weekdayOf(fetched) : [addDays(kept[differs].date, 1), fetched].sort()[0];
  });
  return [...quoted.values(), ...rated].filter(Boolean).sort().at(-1) || null;
}

/* 涨跌合计里各是哪天成交的。A 股开市、港股休市时，两边的“最近一天”不是同一天，加在一起不能叫今日。
   只看算进合计的；停牌等没有涨跌的旧成交不改变合计，也不算。一只都算不出时才看全部持仓。
   没写成交日的标上 vague，由页面写明日期不明：抓取的时间只说明哪天更新，不当成交日。markets 按市场列，写明的和不明的分开。 */
export function tradeDays({ active, feed }) {
  const all = active.map((item) => { const raw = feed.quotes.get(item.symbol)?.raw; return { ...item, dated: DATE.test(raw?.tradedOn || ''), priced: Boolean(feed.quotes.get(item.symbol)?.price), date: tradedDay(raw) }; });
  const counted = all.filter((item) => item.dailyPnlCny !== null);
  const used = counted.length ? counted : all.filter((item) => item.dated);
  // 这次取到了报价、却没写成交日的：文件是哪天刷新的说明不了哪天成交，不能叫今日，也不写成那一天
  const vague = (used.length ? used : all).some((item) => !item.dated && item.priced) ? { vague: true } : {};
  const on = used.map((item) => item.date).filter(Boolean).sort().at(-1) || null;
  const moved = used.filter((item) => item.date && (item.date === on || item.dailyPnlCny));
  const markets = ['CNY', 'HKD', 'USD'].map((currency) => ({ currency, dates: [...new Set(moved.filter((item) => item.currency === currency).map((item) => item.date))].sort().reverse(), ...(all.some((item) => item.currency === currency && item.priced && !item.dated) ? { vague: true } : {}) })).filter((item) => item.dates.length || item.vague);
  return { on, mixed: counted.length > 0 && moved.some((item) => item.date !== on), markets, ...vague };
}

/* 直接取到的报价，各市场最晚一笔是几点的（K2b）。看整个市场的，不只看持有的：自己那只半天没成交，不等于行情晚了。
   closing 是那天已经收盘；late 是交易时段里，取到的时候那一笔已经过去几分钟。没有直取的市场不列 */
function clockOf(active, feed) {
  const held = new Set(active.filter((item) => feed.quotes.get(item.symbol)?.raw?.pricedAt).map((item) => item.currency)); const last = new Map();
  for (const [symbol, { raw }] of feed.quotes) {
    const currency = currencyOfSymbol(symbol); if (!raw.pricedAt || !held.has(currency)) continue;
    if (!last.has(currency) || raw.pricedAt > last.get(currency).pricedAt) last.set(currency, raw);
  }
  return ['CNY', 'HKD', 'USD'].filter((currency) => last.has(currency)).map((currency) => {
    const { pricedAt, priceUpdatedAt, tradedOn, closing } = last.get(currency); const seen = Date.parse(priceUpdatedAt);
    return { currency, at: pricedAt, on: tradedOn, closing: closing === true, late: inSession(currency, seen) ? Math.max(0, Math.round((seen - Date.parse(pricedAt)) / 60000)) : 0 };
  });
}

/* 没了结合约的标的，不管持不持有，各是哪天的报价。推演接货以后的占比要用它。state 空着就是这次取到的 */
function stocksOf({ feed, options, quotes }) {
  return [...new Set(options.filter((item) => item.left > 0).map((item) => item.symbol))].map((symbol) => {
    const own = feed.quotes.get(symbol); const raw = own?.price ? own.raw : quotes[symbol];
    return { symbol, on: quotedOn(raw, feed.updatedAt), state: own?.price ? (laggingOn(raw, feed.updatedAt) ? 'lagging' : '') : raw?.price > 0 ? 'ledger' : 'missing' };
  });
}

/* 持有的这几只最近一次是什么时候核对过价格的。别的证券更新了，这里不动（K2b-02）。没有持仓时说整份行情的 */
function heldAt(active, feed) {
  const checks = active.map((item) => feed.quotes.get(item.symbol)).filter((own) => own?.price).map(({ raw }) => Date.parse(raw.priceUpdatedAt || raw.fileAt || feed.updatedAt || '')).filter(Number.isFinite);
  const at = active.length ? (checks.length ? new Date(Math.max(...checks)).toISOString() : '') : feed.updatedAt;
  return { heldOn: localDate(at), heldTime: localClock(at) };
}

export function buildSources({ feed, active, market, days, missingPrice, missingPrevious, quotes, options = [] }) {
  const raw = (symbol) => feed.quotes.get(symbol)?.raw;
  const ledger = new Set(market.fromLedger); const stocks = stocksOf({ feed, options, quotes }); const clock = clockOf(active, feed);
  const prices = active.map(({ symbol }) => {
    if (missingPrice.includes(symbol)) return { symbol, state: 'missing' };
    if (ledger.has(symbol)) return { symbol, state: 'ledger' };
    const date = laggingOn(raw(symbol), feed.updatedAt);
    if (date) return { symbol, state: 'lagging', date };
    return missingPrevious.includes(symbol) ? { symbol, state: 'previous' } : null;
  }).filter(Boolean);
  return {
    prices, days, ...(clock.length ? { clock } : {}), ...(stocks.length ? { stocks } : {}),
    ...heldAt(active, feed), ratesOn: localDate(feed.ratesUpdatedAt), ratesTime: localClock(feed.ratesUpdatedAt),
    dividends: {
      missing: active.filter((item) => item.dividendPerShareCny === null).map((item) => item.symbol),
      // 这次没取到，沿用上次的
      kept: active.filter((item) => item.dividendPerShareCny !== null && quotes[item.symbol]?.dividendFetchError).map((item) => item.symbol)
    }
  };
}
