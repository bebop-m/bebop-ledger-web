/* 直接取到的报价（K2b）：认出每一行，再和每天更新几次的行情文件合成一份。只算，不联网、不存。
   哪个新，看这一只自己的报价时间，不看哪个后到：先比成交日，再比报价时刻。迟到的答复、缓存里的旧价都顶不掉新的。
   每只带三样时间：tradedOn 哪天成交的，pricedAt 交易所给的报价时刻，priceUpdatedAt 我们取到的时刻。
   没写成交日的不猜。已经收盘的价格按成交日另留一份（closes），以后换了新价，年末收盘的凭据还在。 */
import { closedBy, currencyOfSymbol, localTime, openMinutes } from './market-days.js';

const AHEAD_MS = 2 * 60000; // 两边的钟差一点不要紧
const DAY_MS = 86400000;
const KEEP_MS = 40 * DAY_MS;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const positive = (value) => { const amount = Number(value); return Number.isFinite(amount) && amount > 0 ? amount : null; };
const time = (value) => Date.parse(value || '') || 0;
const iso = (stamp) => new Date(stamp).toISOString();

/* 行情源用的代码。认不出的不去取 */
export function sourceCode(symbol) {
  if (/^\d{5}\.HK$/.test(symbol)) return `hk${symbol.slice(0, 5)}`;
  if (/^\d{6}\.(SH|SZ)$/.test(symbol)) return `${symbol.slice(-2).toLowerCase()}${symbol.slice(0, 6)}`;
  return /^[A-Z]{1,6}([.-][A-Z])?$/.test(symbol) ? `us${symbol.replace('-', '.')}` : '';
}

/* 源里写的是当地时间：20270104103000、2027/01/04 10:30:00 或 2027-01-04 10:30:00 */
function stampOf(value, currency) {
  const parts = /^(\d{4})[/-]?(\d\d)[/-]?(\d\d) ?(\d\d):?(\d\d):?(\d\d)$/.exec(value || '');
  if (!parts) return null;
  const day = parts.slice(1, 4).join('-'); const wanted = Date.parse(`${day}T${parts.slice(4).join(':')}Z`);
  if (!Number.isFinite(wanted)) return null;
  // 先当作世界时，看当地差了多少，再补回来
  const asLocal = (stamp) => { const local = localTime(currency, stamp); return Date.parse(`${local.day}T00:00:00Z`) + local.minute * 60000; };
  const offset = asLocal(wanted) - Math.floor(wanted / 60000) * 60000;
  const at = wanted - offset; const local = localTime(currency, at);
  return local.day === day ? { at, day, minute: local.minute } : null;
}

/* 一次答复里的全部报价。at 是发出请求的时刻：答复路上又成交的不算看到过。
   traded 为假，是开市后今天还没有成交，只说明原来的价格仍然有效。开市以前的答复什么都说明不了，不要。
   closing 是这个市场收了盘：收盘时刻已过，而且这次答复里最晚的一笔也到了收盘，只凭设备的钟不算。
   early 收下开市以前答复的那几只写的现价和昨收，只用来判断手上的是不是已经是最近一次收盘，不进账本 */
export function parseQuotes(text, symbols, at, early = null) {
  const wanted = new Map(symbols.map((symbol) => [sourceCode(symbol), symbol]).filter(([code]) => code));
  const found = new Map();
  for (const [, code, row] of String(text).matchAll(/(?:^|[;\n])\s*v_([A-Za-z0-9.-]+)="([^"]*)"/g)) {
    const symbol = wanted.get(code); const fields = row.split('~');
    // 代码对不上，说明这一行错了位
    if (!symbol || !(fields[2] || '').startsWith(code.slice(2).split('.')[0])) continue;
    const currency = currencyOfSymbol(symbol); const [price, previousClose] = [positive(fields[3]), positive(fields[4])]; const stamp = stampOf(fields[30], currency);
    if (!price || !stamp || stamp.at > at + AHEAD_MS) continue;
    if (stamp.minute < openMinutes(currency)) { early?.set(symbol, [price, previousClose]); continue; }
    found.set(symbol, { symbol, currency, price, previousClose, tradedOn: stamp.day, pricedAt: stamp.at, minute: stamp.minute, traded: Boolean(positive(fields[5]) && positive(fields[6])) });
  }
  const latest = new Map();
  for (const item of found.values()) { const last = latest.get(item.currency); if (!last || item.pricedAt > last.pricedAt) latest.set(item.currency, item); }
  return new Map([...found].map(([symbol, { currency, minute, ...item }]) => {
    const last = latest.get(currency);
    const closing = at >= closedBy(currency, item.tradedOn) && (last.tradedOn > item.tradedOn || atClose(currency, last.minute));
    return [symbol, { price: item.price, previousClose: item.previousClose, traded: item.traded, tradedOn: item.tradedOn, pricedAt: iso(item.pricedAt), priceUpdatedAt: iso(at), closing }];
  }));
}
/* 最晚一笔像不像收盘：到了正常收盘，或者停在半日市收盘的那一刻钟 */
function atClose(currency, minute) {
  const [end, half] = { CNY: [15 * 60, null], HKD: [16 * 60, 12 * 60] }[currency] || [16 * 60, 13 * 60];
  return minute >= end || (half !== null && minute >= half - 1 && minute <= half + 15);
}

/* 这一只的报价时刻。直取的用交易所给的，文件里的用它自己写明的取到时刻，都没有的给 0 */
const momentOf = (raw) => time(raw?.pricedAt || raw?.priceUpdatedAt);

/* 直取的两次里留哪个：成交日晚的，同一天报价时刻晚的。报价时刻也一样，取到得晚的，更正因此顶得上 */
export function laterQuote(kept, next) {
  if (!kept) return next;
  if (kept.tradedOn !== next.tradedOn) return next.tradedOn > kept.tradedOn ? next : kept;
  const [before, after] = [time(kept.pricedAt), time(next.pricedAt)];
  return after > before || (after === before && time(next.priceUpdatedAt) >= time(kept.priceUpdatedAt)) ? next : kept;
}

/* 文件里的和直取的，用哪个 */
function preferLive(filed, live, fileAt) {
  if (!positive(filed?.price)) return true;
  if (DATE.test(filed.tradedOn || '') && filed.tradedOn !== live.tradedOn) return live.tradedOn > filed.tradedOn;
  if (filed.price === live.price) return true;
  const own = momentOf(filed);
  // 没写自己的时刻，证明不了比直取的新。晚了一天以上，说明直取的已经断了，才换成文件里的
  return own ? time(live.pricedAt) >= own : time(fileAt) - time(live.priceUpdatedAt) < DAY_MS;
}

/* 已经收盘的价格：成交日、价格、什么时候看到的 */
function closeIn(raw, currency, fileAt) {
  const at = time(raw?.priceUpdatedAt);
  if (!positive(raw?.price) || !DATE.test(raw.tradedOn || '') || !at || (fileAt && at > time(fileAt)) || at < closedBy(currency, raw.tradedOn) || (raw.pricedAt && !raw.closing)) return null;
  return [raw.tradedOn, [raw.price, raw.priceUpdatedAt]];
}
function addClose(closes, symbol, found) {
  if (!found) return closes;
  const [day, item] = found; const kept = closes[symbol]?.[day];
  if (kept && time(kept[1]) >= time(item[1])) return closes;
  return { ...closes, [symbol]: { ...closes[symbol], [day]: item } };
}
/* 只留近 40 天的，和每年最后一个 */
function trimmed(closes, now) {
  return Object.fromEntries(Object.entries(closes).map(([symbol, list]) => {
    const days = Object.keys(list).sort(); const last = new Set(days.filter((day, index) => days[index + 1]?.slice(0, 4) !== day.slice(0, 4)));
    return [symbol, Object.fromEntries(days.filter((day) => last.has(day) || now - time(day) < KEEP_MS).map((day) => [day, list[day]]))];
  }));
}

export const emptyBook = () => ({ quotes: {}, closes: {}, same: {} });
/* 存下来的那份读回来，形状不对的当没有 */
export function readBook(saved) {
  const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (!plain(saved) || !plain(saved.quotes) || !plain(saved.closes)) return emptyBook();
  return { same: plain(saved.same) ? saved.same : {}, quotes: Object.fromEntries(Object.entries(saved.quotes).filter(([, item]) => positive(item?.price) && DATE.test(item.tradedOn || '') && time(item.pricedAt) && time(item.priceUpdatedAt))), closes: Object.fromEntries(Object.entries(saved.closes).filter(([, list]) => plain(list))) };
}

/* 收进一次答复。market 是手上的行情文件：今天还没成交的，要接着用原来那个价 */
export function takeQuotes(book, answer, market, now) {
  const quotes = { ...book.quotes }; const same = {}; let { closes } = book;
  for (const [symbol, { traded, ...next }] of answer) {
    const held = quotes[symbol]; const currency = currencyOfSymbol(symbol);
    if (traded) quotes[symbol] = laterQuote(held, next);
    // 停牌，或者今天还没成交：价格没变就沿用那天的成交日，只记下又看过一次，今天的涨跌是 0。和手上的价格对不上的说不清，不动
    else if (held && held.price === next.price && next.tradedOn > held.tradedOn) quotes[symbol] = { ...held, previousClose: next.price, priceUpdatedAt: next.priceUpdatedAt };
    // 长期停牌的，从没直取到过成交：只记下文件里那个价刚又核对过，成交日仍按文件写的
    else if (!held) same[symbol] = [next.price, next.priceUpdatedAt];
    closes = addClose(closes, symbol, closeIn(quotes[symbol], currency));
  }
  for (const [symbol, raw] of Object.entries(market?.quotes || {})) closes = addClose(closes, symbol, closeIn(raw, currencyOfSymbol(symbol), market.updatedAt));
  return { quotes, closes: trimmed(closes, now), same };
}

/* 合成一份给账本用。格式和行情文件一样，汇率、派息都还是文件里的。
   文件里没写时刻的，记下那份文件的时间（fileAt），免得被当成刚取到的；它不算这一只自己的报价时刻 */
export function withLive(market, book) {
  if (!market?.quotes || ['quotes', 'closes', 'same'].every((name) => !Object.keys(book[name] || {}).length)) return market;
  let newest = time(market.updatedAt);
  const quotes = Object.fromEntries(Object.entries(market.quotes).map(([symbol, filed]) => {
    const live = book.quotes[symbol]; const closes = book.closes[symbol]; const use = Boolean(live) && Boolean(filed) && preferLive(filed, live, market.updatedAt);
    if (use) newest = Math.max(newest, time(live.priceUpdatedAt));
    const [still, at] = (!use && book.same?.[symbol]) || []; const checked = Boolean(filed) && still === filed.price && time(at) > time(filed.priceUpdatedAt || market.updatedAt);
    if (checked) newest = Math.max(newest, time(at));
    const { price, previousClose, tradedOn, pricedAt, closing } = live || {};
    // 文件后来又看到同一个价，核对的时间跟着往后
    const again = use && filed.price === price && (!filed.tradedOn || filed.tradedOn === tradedOn) && time(filed.priceUpdatedAt) > time(live.priceUpdatedAt);
    const priceUpdatedAt = again ? filed.priceUpdatedAt : live?.priceUpdatedAt;
    return [symbol, { ...filed, ...(use ? { price, previousClose: previousClose || (price === filed.price ? filed.previousClose : 0), tradedOn, pricedAt, priceUpdatedAt, closing: closing === true } : checked ? { previousClose: still, [filed.priceUpdatedAt ? 'priceUpdatedAt' : 'fileAt']: at } : filed?.priceUpdatedAt ? {} : { fileAt: market.updatedAt }), ...(closes ? { closes } : {}) }];
  }));
  return { ...market, updatedAt: newest ? iso(newest) : market.updatedAt, ratesUpdatedAt: market.ratesUpdatedAt ?? market.updatedAt, quotes };
}

/* 这一只的价格最近一次是什么时候核对过的，毫秒。没有价格的是 0。别的证券什么时候更新，和它没有关系 */
export const checkedAt = (market, symbol) => { const raw = market?.quotes?.[symbol]; return positive(raw?.price) ? time(raw.priceUpdatedAt || raw.fileAt || market.updatedAt) : 0; };

/* 手动更新以后，持有的这几只怎么样了。waiting 是直取没取到、仍在用旧价的；没有直取时给 null，只看行情文件。
   updated 价格或汇率变了；same 都核对过，没有变；partial 有几只没取到；failed 一只都没取到 */
export function outcomeOf({ held, before, after, waiting, file }) {
  if (!held.length) return { status: file === 'late' ? 'failed' : file, left: [] };
  const face = (market, symbol) => { const raw = market?.quotes?.[symbol] || {}; return JSON.stringify([raw.price, raw.previousClose, raw.tradedOn, raw.pricedAt]); };
  const rate = (market, symbol) => market?.rates?.[currencyOfSymbol(symbol)];
  const behind = new Set((waiting || []).map((item) => item.symbol));
  const lost = (symbol) => {
    const at = checkedAt(after, symbol); if (!at) return true;
    // 比动手以前核对得晚，不管是直取的还是文件里的，都算取到
    if (at > checkedAt(before, symbol)) return false;
    return waiting && sourceCode(symbol) ? behind.has(symbol) : file !== 'same';
  };
  const left = held.filter(lost).map((symbol) => ({ symbol, at: checkedAt(after, symbol) })); const fine = held.filter((symbol) => !left.some((item) => item.symbol === symbol));
  const moved = fine.some((symbol) => face(before, symbol) !== face(after, symbol)) || held.some((symbol) => rate(before, symbol) !== rate(after, symbol));
  return { status: !fine.length ? 'failed' : left.length ? 'partial' : moved ? 'updated' : 'same', left, moved };
}
