/* 两台设备各记了同一次展期（J3-04）。编号是各自起的，合并时会当成两张合约；只留一张，又会把另一台后来的平仓、接货一起丢掉。
   所以在逐条合并以前先认出来，让两边用同一个编号。之后就和先同步过展期、再各记各的一样：不同的成交都留下，同一张成交单只算一次。早就同步过的合约，后来两台各记的了结也在这里逐笔认（J3-05）。
   一字不差的不问；内容有出入的问一次用哪边的，后来的成交不受这个选择影响。分不清是一次还是两次的不在这里定，照原来的规则。
   开仓的内容、一次了结、一次展期各问各的，选了哪边都不影响同一张合约上别的成交（J3-06）。
   只有一边更正过行权价或每张股数的，不用问，另一边照旧条款记的了结、接货和展期改按更正后的算（J3-07）。
   没选的那一份当成共同的旧样子（agreed），合并时自然用选了的那份，现金也跟着它。 */
import { CLEAN, IMPACT, legsOf, rebases, rows } from './basis.js';

const other = (side) => (side === 'mine' ? 'theirs' : 'mine');
const apart = (left, right) => Boolean(left?.ref && right?.ref) && left.ref !== right.ref;
const sameRef = (left, right) => Boolean(left?.ref) && left.ref === right?.ref;
const alike = (fields) => (left, right) => fields.every((field) => (left[field] ?? '') === (right[field] ?? ''));
const likeClose = alike(['date', 'contracts', 'price']);
const likeEvent = alike(['kind', 'date', 'contracts', 'price', 'fee']);
const sameEvent = (left, right) => likeEvent(left, right) && alike(['fxRate'])(left, right);
const PAPER = new Set(['id', 'ref', 'note', 'events', 'quotes', 'rolledFrom', 'multiplierFrom']);
const OWN = new Set(['events', 'quotes', 'cashTrackedCny', 'updatedAt', 'createdAt']); // 不属于开仓内容的几项
const counted = (events) => events.reduce((sum, event) => sum + (Number(event.contracts) || 0), 0);
const marksIn = (book, name) => rows(book.recordTombstones?.[name]).map(String);
const only = (list) => (list.length === 1 ? list[0] : null);

/* given 是上次共同的那份，可以没有。ask 和合并用的是同一个。differing 说出两条合约哪几项不同，groupOf 说出哪几项要一起选。
   给出换好编号的两份账，和合并时要用的几样：
   agreed 当成共同的旧样子，closes 是各张旧合约上那次买回的旧样子，legs 是哪几笔现金要照没选的那边认，
   stands 是留下的买卖顶替了哪一笔，apart 是用户说了是两笔的，away 是要记进删除标记的编号，anew 是要照留下的行权价和每张股数重算的几笔现金，chosen 是问过开仓用哪边的、各次了结都留着的合约 */
export function joinDeals(given, left, right, { ask, differing, groupOf, foreign }) {
  const books = { mine: left, theirs: right };
  const found = { agreed: new Map(), trades: new Map(), closes: [], legs: new Map(), stands: new Map(), apart: new Set(), away: { optionIds: [], optionEventIds: [], optionRevisionIds: [], tradeIds: [] }, anew: new Set(), chosen: new Set() };
  if (!rows(left?.options).length || !rows(right?.options).length) return { ...books, ...found };
  const skipped = new Set();
  const joined = new Set(); // 两边已经用同一个编号的合约
  const find = (side, id) => rows(books[side].options).find((item) => item?.id === id);
  const eventOf = (side, id, leg) => rows(find(side, id)?.events).find((event) => event.id === leg);
  const lacks = (side, except) => rows(books[side].options).filter((item) => item?.id && !find(other(side), item.id) && !rows(given?.options).some((one) => one?.id === item.id) && !except?.has(item.id));
  const givenLeg = (id, leg) => rows(rows(given?.options).find((one) => one?.id === id)?.events).find((event) => event.id === leg);
  const extra = (side, id) => rows(find(side, id)?.events).filter((event) => !eventOf(other(side), id, event.id) && !rows(rows(given?.options).find((one) => one?.id === id)?.events).some((one) => one.id === event.id));
  const unlike = (one, two) => differing('options', one, two).filter((field) => !PAPER.has(field));
  const sameTerms = (one, two) => !unlike(one, two).length;
  const sameDeal = (one, two) => unlike(one, two).every((field) => field === 'fee');

  /* ── 改写其中一份 ── */
  const revise = (side, change) => { books[side] = { ...books[side], ...change(books[side]) }; };
  const eachOption = (side, id, change) => revise(side, (book) => ({ options: rows(book.options).map((item) => (item?.id === id ? change(item) : item)) }));
  const eachPast = (side, id, change, own = () => true) => revise(side, (book) => (book.revisions ? { revisions: book.revisions.map((item) => (item.family === 'options' && item.recordId === id && own(item) ? { ...item, before: item.before && change(item.before), after: item.after && change(item.after) } : item)) } : {}));
  const inEvents = (leg, change) => (item) => (rows(item.events).some((event) => event.id === leg) ? { ...item, events: item.events.map((event) => (event.id === leg ? change(event) : event)) } : item);
  /* 编号也写在修订、现金标记的名字里，整份一起换。只认完整的编号，不碰以它开头的另一个 */
  function rename(side, pairs) {
    const moves = pairs.filter(([from, to]) => from !== to);
    if (!moves.length) return;
    const names = new Map(moves);
    const one = moves.map(([from]) => from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const swap = (value) => value.replace(new RegExp(`(?<![\\w-])(?:${one})(?![\\w-])`, 'g'), (from) => names.get(from));
    books[side] = JSON.parse(swap(JSON.stringify(books[side])));
    found.anew = new Set([...found.anew].map(swap));
    moves.forEach(([from]) => skipped.add(from));
  }
  /* 换成了另一只证券或另一种币种的：已经撤掉的那几次是按原来那张记的，历史不改写，也就不能再恢复到新的上面（J3-08） */
  const settledOff = (side, id, one, two) => (item) => foreign(one, two) && Boolean(item.leg) && !eventOf(side, id, item.leg);
  const prune = (side, drop) => revise(side, (book) => {
    if (!book.revisions) return {};
    const gone = book.revisions.filter(drop); found.away.optionRevisionIds.push(...gone.map(({ id }) => id));
    return gone.length ? { revisions: book.revisions.filter((item) => !gone.includes(item)) } : {};
  });
  /* 有一边漏了单号，用另一边的补上，历史里也补 */
  function fillRef(id, leg) {
    for (const side of ['mine', 'theirs']) {
      const [own, facing] = [side, other(side)].map((one) => (leg ? eventOf(one, id, leg) : find(one, id)));
      if (own.ref || !facing.ref || rows(books[side].options).some((item) => [item, ...rows(item?.events)].some((one) => one?.ref === facing.ref))) continue;
      const fill = (one) => (one.ref ? one : { ...one, ref: facing.ref }); const change = leg ? inEvents(leg, fill) : fill;
      eachOption(side, id, change); eachPast(side, id, change);
    }
  }

  /* 行权价或每张股数用了另一边的（J3-07）：这一边照旧条款记的，改成照留下的算，和先收到更正、再记下来一样。
     账本带出的买卖改价改量，展期接出去的新合约跟着改每张股数，手记的买卖不动。历史一起改，撤销、恢复才对得上。
     这里只改内容，原来占的现金先不动，合并时占着的才按新的重算，已经校准进余额的不再收付 */
  function restate(side, id, old, kept, own = () => true) {
    const [was, now] = [old, kept].map((item) => ({ strike: Number(item.strike), multiplier: Number(item.multiplier) }));
    if (was.strike === now.strike && was.multiplier === now.multiplier) return;
    const mine = (event) => !givenLeg(id, event.id) || changedLater(side, event.id);
    const live = rows(find(side, id).events).filter(mine);
    const past = rows(books[side].revisions).filter((item) => item.family === 'options' && item.recordId === id && own(item));
    // 带出的每笔买卖，先后按几张记过。撤掉了、还能恢复的也算
    const made = new Map(); const standing = new Set(live.filter((event) => event.made).map((event) => event.trade)); const present = new Set(rows(books[side].trades).map((item) => item.id));
    [...live, ...past.flatMap(({ before, after }) => [...rows(before?.events), ...rows(after?.events)]).filter(mine)].filter((event) => event.made && event.trade && (standing.has(event.trade) || !present.has(event.trade)))
      .forEach((event) => made.set(event.trade, (made.get(event.trade) || new Set()).add(Number(event.contracts))));
    const retrade = (item) => {
      if (!item || !made.has(item.id)) return item;
      const contracts = [...made.get(item.id)].find((count) => Math.abs(count * was.multiplier - Number(item.shares)) < 1e-6);
      return { ...item, ...(Number(item.price) === was.strike ? { price: kept.strike } : {}), ...(contracts ? { shares: Number((contracts * now.multiplier).toFixed(6)) } : {}) };
    };
    live.forEach((event) => { found.anew.add(`options|${id}|${event.id}`); if (event.made && event.trade) found.anew.add(`trades|${event.trade}`); });
    const next = new Map(rows(books[side].options).filter((item) => live.some((event) => event.id === item?.rolledFrom?.leg) && Number(item.multiplier) === was.multiplier).map((item) => [item.id, item]));
    revise(side, (book) => ({ trades: rows(book.trades).map(retrade) }));
    if (books[side].revisions) revise(side, (book) => ({ revisions: book.revisions.map((item) => {
      if (!own(item)) return item;
      if (item.family === 'trades' && made.has(item.recordId)) return recount({ ...item, before: retrade(item.before), after: retrade(item.after) });
      return item.family === 'options' && item.recordId === id ? recount(item) : item;
    }) }));
    next.forEach((item, name) => {
      const change = (one) => (Number(one.multiplier) === was.multiplier ? { ...one, multiplier: kept.multiplier } : one);
      eachOption(side, name, change); eachPast(side, name, change);
      found.anew.add(`options|${name}|open`);
      restate(side, name, item, find(side, name));
    });
    // 这一边后来校准过现金的，修订里记着校准前每一笔占多少，撤销校准要用
    const worth = new Map([...rows(books[side].options).filter((item) => item?.id === id || next.has(item?.id)).flatMap((item) => legsOf('options', CLEAN.options(item.id === id ? { ...item, strike: kept.strike, multiplier: kept.multiplier } : item)).map((leg) => [`options|${item.id}|${leg.key}`, leg])), ...rows(books[side].trades).filter((item) => made.has(item.id)).map((item) => [`trades|${item.id}`, { kind: 'trades', item: CLEAN.trades(item) }])].filter(([name]) => found.anew.has(name)));
    if (books[side].revisions) revise(side, (book) => ({ revisions: book.revisions.map((item) => (rebases(item) && item.marks && own(item) ? { ...item, marks: Object.fromEntries(Object.entries(item.marks).map(([name, value]) => [name, value && worth.has(name) ? IMPACT[worth.get(name).kind](worth.get(name).item) : value])) } : item)) }));
  }
  /* 一次修订前后占的现金，照改过的内容重算。原来不占的仍不占 */
  function recount(item) {
    const [tracked, legs] = [{ ...item.tracked }, item.legs && { ...item.legs }];
    for (const side of ['before', 'after']) {
      const clean = item[side] && CLEAN[item.family](item[side]);
      if (!clean) continue;
      if (item.family === 'trades') { if (tracked[side]) tracked[side] = IMPACT.trades(clean); continue; }
      if (!legs?.[side]) continue;
      legs[side] = Object.fromEntries(Object.entries(legs[side]).map(([key, value]) => { const leg = value && legsOf('options', clean).find((one) => one.key === key); return [key, leg ? IMPACT[leg.kind](leg.item) : value]; }));
      tracked[side] = Number(Object.values(legs[side]).reduce((sum, value) => sum + value, 0).toFixed(2));
    }
    return { ...item, tracked, ...(legs ? { legs } : {}) };
  }

  /* 留哪边的编号。平时用云端的，别的设备认得它；云端那个在这台上已经是去掉的，就反过来。两个都去掉过的不在这里定 */
  function keptSide(marks) {
    const gone = (side) => marks.some(([name, ids]) => marksIn(books[other(side)], name).includes(ids[side]));
    return !gone('theirs') ? 'theirs' : !gone('mine') ? 'mine' : '';
  }
  /* 用哪边的内容。以前已经选过的照旧；一字不差的不问 */
  function pick(marks, exact, keep, question) {
    if (exact) return keep;
    const dropped = (side) => marks.some(([name, ids]) => marksIn(books[other(side)], name).includes(ids[side]));
    return dropped('mine') ? 'theirs' : dropped('theirs') ? 'mine' : question();
  }

  /* 两张合约从此是同一张。opening 的内容用 side 的 */
  function joinContract(ids, side, keep) {
    const lose = other(side); const id = ids[keep];
    if (ids.mine !== ids.theirs) found.away.optionIds.push(ids[other(keep)]);
    rename(other(keep), [[ids[other(keep)], id]]);
    fillRef(id);
    const [kept, old] = [find(side, id), find(lose, id)];
    prune(lose, (item) => item.family === 'options' && item.recordId === id && !item.leg && !item.quote);
    const terms = Object.fromEntries(Object.entries(kept).filter(([field]) => !OWN.has(field)));
    const bare = (item) => Object.fromEntries(Object.entries(item).filter(([field]) => OWN.has(field)));
    const off = settledOff(lose, id, kept, old);
    eachPast(lose, id, (item) => ({ ...bare(item), ...terms }), (item) => !off(item));
    found.agreed.set(id, { ...old, events: [], quotes: [] });
    found.legs.set(`options|${id}|open`, lose);
    // 行权价用了另一边的，这边按原来那个价带出的买卖也跟着改
    restate(lose, id, old, kept);
    joined.add(id);
  }
  /* 同一次了结 */
  function joinEvent(id, ids, side, keep) {
    const lose = other(side); const leg = ids[keep];
    [`done|${id}|${leg}`, `edit|${leg}`].forEach((name) => skipped.add(name)); // 定过一次就不再问
    // 早就同步过的那一次，两边都有的历史不动，只收起没选的那边后来的改动
    const known = new Set(givenLeg(id, leg) ? rows(books[side].revisions).map((item) => item.id) : []); const own = (item) => !known.has(item.id);
    if (ids.mine !== ids.theirs) found.away.optionEventIds.push(ids[other(keep)]);
    rename(other(keep), [[ids[other(keep)], leg]]);
    fillRef(id, leg);
    const [kept, old] = [eventOf(side, id, leg), eventOf(lose, id, leg)];
    prune(lose, (item) => item.family === 'options' && item.recordId === id && item.leg === leg && own(item));
    eachPast(lose, id, inEvents(leg, () => kept), own);
    found.legs.set(`options|${id}|${leg}`, lose);
    if (found.agreed.has(id)) { const was = found.agreed.get(id); found.agreed.set(id, { ...was, events: [...was.events, old] }); } else found.closes.push({ id, event: old });
    dropTrade(lose, side, old, kept, find(lose, id));
    // 带出的是同一笔买卖，跟着留下的那次
    const [was, now] = [lose, side].map((one) => old.made && kept.made && old.trade === kept.trade && rows(books[one].trades).find((item) => item.id === kept.trade));
    if (was && now) { found.trades.set(kept.trade, was); found.legs.set(`trades|${kept.trade}`, lose); prune(lose, (item) => item.family === 'trades' && item.recordId === kept.trade && !rows(books[side].revisions).some((one) => one.id === item.id)); }
  }
  /* 没留的那次接货带出的买卖，和留下的那笔是同一次交收 */
  function dropTrade(lose, side, old, kept, option) {
    const trade = old.trade && old.trade !== kept.trade && rows(books[lose].trades).find((item) => item.id === old.trade);
    const has = (book) => rows(book?.trades).some((item) => item.id === old.trade);
    const linked = rows(books[lose].options).some((item) => rows(item?.events).some((event) => event !== old && event.trade === old.trade));
    if (!trade || has(given) || has(books[side]) || linked) return;
    if (!old.made && !(kept.trade && Math.abs(Number(trade.shares) - old.contracts * option.multiplier) < 1e-6)) return;
    found.trades.set(old.trade, trade); found.away.tradeIds.push(old.trade);
    if (kept.trade) found.stands.set(`trades|${kept.trade}`, `trades|${old.trade}`);
    prune(lose, (item) => item.family === 'trades' && item.recordId === old.trade);
  }

  /* ── 认出是同一件事 ── */
  const nextOf = (side, id) => extra(side, id).filter((event) => event.kind === 'close').flatMap((event) => { const next = lacks(side).find((item) => item.rolledFrom?.option === id && item.rolledFrom.leg === event.id); return next ? [{ event, next }] : []; });
  /* 旧合约装不下两次一样的买回，就不可能真有两次 */
  const crowded = (id, one, two) => likeClose({ ...one, price: 0 }, { ...two, price: 0 }) && counted(rows(find('mine', id).events)) + counted(extra('theirs', id)) > Number(find('mine', id).contracts);
  /* 两边合起来的张数，装不装得下两次都是真的 */
  const roomy = (id) => counted(rows(find('mine', id).events)) + counted(extra('theirs', id)) <= Math.min(...['mine', 'theirs'].map((side) => Number(find(side, id).contracts)));
  const sameRoll = (id) => (one, two) => !apart(one.event, two.event) && !apart(one.next, two.next)
    && (sameRef(one.event, two.event) || sameRef(one.next, two.next) || (sameDeal(one.next, two.next) && (likeClose(one.event, two.event) || crowded(id, one.event, two.event))));
  /* 一对一对配。先配单号相同的；靠内容认的，只有一个说得通的才算 */
  function matched(mine, theirs, same, exact) {
    for (const one of mine) { const two = theirs.find((item) => exact(one, item) && same(one, item)); if (two) return [one, two]; }
    for (const one of mine) { const two = only(theirs.filter((item) => same(one, item))); if (two && only(mine.filter((item) => same(item, two)))) return [one, two]; }
    return null;
  }
  const keyOf = (...ids) => `twin|options|${ids.join('|')}`;
  const stamps = (one, two) => [one.updatedAt || '', two.updatedAt || ''];

  function joinRoll() {
    for (const { id } of rows(books.mine.options)) {
      if (!id || !find('theirs', id)) continue;
      const fresh = (side) => nextOf(side, id).filter(({ event }) => !skipped.has(`no|${event.id}`));
      const [left, right] = [fresh('mine'), fresh('theirs')];
      // 单号都空着、买回一字不差，新合约却不同：可能是一次填错，也可能真有两次（J3-06）
      const loose = (one, two) => !apart(one.event, two.event) && ((!one.event.ref && !two.event.ref && sameEvent(one.event, two.event)) || (!apart(one.next, two.next) && crowded(id, one.event, two.event)));
      const pair = matched(left, right, sameRoll(id), (one, two) => sameRef(one.event, two.event)) || left.flatMap((one) => right.filter((two) => loose(one, two)).map((two) => [one, two]))[0];
      if (!pair) continue;
      const both = () => pair.forEach(({ event }) => { skipped.add(`no|${event.id}`); found.apart.add(event.id); });
      // 两张新合约各有单号，是两张真的成交单
      if (apart(pair[0].next, pair[1].next)) { if (roomy(id)) both(); else skipped.add(`no|${pair[0].event.id}`); return true; }
      const [one, two] = pair; const legs = { mine: one.event.id, theirs: two.event.id }; const ids = { mine: one.next.id, theirs: two.next.id };
      const marks = [['optionEventIds', legs], ['optionIds', ids]]; const keep = keptSide(marks);
      if (!keep) { skipped.add(`no|${legs.mine}`); return true; }
      const single = sameRef(one.event, two.event);
      // 前面那张已经认定是同一张，接着的展期又一字不差，不用再问
      const alikeAll = sameEvent(one.event, two.event) && sameTerms(one.next, two.next);
      // 没有单号对得上，张数又够两次的，也可以答是两次
      const count = !single && !sameRef(one.next, two.next) && roomy(id);
      const side = pick(marks, (single || joined.has(id)) && alikeAll, keep, () => ask(keyOf(`${id}/${legs.mine}`, `${id}/${legs.theirs}`), {
        kind: single || count ? 'twin' : 'record', ...(single ? { single } : {}), ...(count && !alikeAll ? { split: true } : {}), family: 'options', id, mine: find('mine', id), theirs: find('theirs', id), base: null, legs, next: { mine: one.next, theirs: two.next }, at: stamps(one.next, two.next)
      }));
      if (side === 'both') { both(); return true; }
      joinEvent(id, legs, side, keep); joinContract(ids, side, keep);
      return true;
    }
    return false;
  }
  /* 展期以前的那张，两台也是各开各的 */
  function joinOpening() {
    const fresh = (side) => lacks(side, skipped).filter((item) => !item.rolledFrom);
    const busy = (one, two) => rows(one.events).length + rows(two.events).length > 0;
    const rolls = (side, id) => rows(find(side, id).events).flatMap((event) => { const next = rows(books[side].options).find((item) => item.rolledFrom?.leg === event.id); return next ? [{ event, next }] : []; });
    const both = (one, two) => rolls('mine', one.id).some((own) => rolls('theirs', two.id).some((facing) => sameRef(own.event, facing.event) || (!apart(own.event, facing.event) && !apart(own.next, facing.next) && likeClose(own.event, facing.event) && sameDeal(own.next, facing.next))));
    const pair = matched(fresh('mine'), fresh('theirs'), (one, two) => !apart(one, two) && sameTerms(one, two) && busy(one, two) && (sameRef(one, two) || both(one, two)), sameRef);
    if (!pair) return false;
    const [one, two] = pair; const ids = { mine: one.id, theirs: two.id }; const marks = [['optionIds', ids]]; const keep = keptSide(marks);
    const side = keep && pick(marks, sameRef(one, two), keep, () => ask(keyOf(one.id, two.id), { kind: 'twin', family: 'options', id: one.id, mine: one, theirs: two, base: null, at: [one.createdAt || '', two.createdAt || ''] }));
    if (!side || side === 'both') { skipped.add(one.id); return true; }
    joinContract(ids, side, keep);
    return true;
  }
  /* 没选的那次，那台后来又改过、别处还没见过的：说不清听谁的 */
  function changedLater(side, leg) {
    const known = new Set([...rows(books[other(side)].revisions).map(({ id }) => id), ...marksIn(books[other(side)], 'optionRevisionIds')]);
    return rows(books[side].revisions).some((item) => item.leg === leg && !known.has(item.id));
  }
  /* 同一次了结，两边留的内容不同。只问这一次，别的成交不跟着选 */
  const askLeg = (id, leg) => { const [one, two] = ['mine', 'theirs'].map((side) => eventOf(side, id, leg)); const options = ['mine', 'theirs'].map((side) => find(side, id)); return ask(keyOf(`${id}/${leg}`, `${id}/${leg}`), { kind: sameRef(one, two) ? 'twin' : 'record', single: true, family: 'options', id, mine: options[0], theirs: options[1], base: null, legs: { mine: leg, theirs: leg }, at: stamps(...options) }); };
  /* 开仓的内容两边各改各的（J3-06）：只问开仓这几项，各次了结都留着。
     没有共同的那份时，要查得到两边各改过、只有一边有的了结确实是那边后来记的，才这样认 */
  function joinTerms() {
    const pastOpen = (side, id) => rows(books[side].revisions).filter((item) => item.family === 'options' && item.recordId === id && !item.leg && !item.quote);
    for (const { id } of rows(books.mine.options)) {
      const [one, two] = ['mine', 'theirs'].map((side) => id && find(side, id));
      if (!one || !two || joined.has(id) || skipped.has(`terms|${id}`)) continue;
      const was = rows(given?.options).find((item) => item?.id === id);
      const groups = (left, right) => new Set(differing('options', left, right).filter((field) => !OWN.has(field)).map((field) => groupOf('options', field)));
      const unlikeNow = groups(one, two);
      if (!unlikeNow.size) continue;
      const known = Object.fromEntries(['mine', 'theirs'].map((side) => [side, new Set([...rows(books[other(side)].revisions).map((item) => item.id), ...marksIn(books[other(side)], 'optionRevisionIds')])]));
      const fresh = Object.fromEntries(['mine', 'theirs'].map((side) => [side, pastOpen(side, id).some((item) => !known[side].has(item.id))]));
      // 改动在另一边已经选掉了的，不再带回来
      const passed = (side) => !fresh[side] && pastOpen(side, id).some((item) => marksIn(books[other(side)], 'optionRevisionIds').includes(item.id));
      const moved = was && { mine: groups(was, one), theirs: groups(was, two) };
      // 金额那几项只有一边动过：用动过的。那边的改动这边都见过、后来又改回原样的，用这边的（J3-07）
      const mover = was && moved.mine.has('money') !== moved.theirs.has('money') ? (moved.mine.has('money') ? 'mine' : 'theirs') : '';
      const lone = mover && (!fresh[mover] && fresh[other(mover)] ? other(mover) : mover);
      const old = lone ? other(lone) : was && ['mine', 'theirs'].find((side) => passed(side) && [...moved[side]].some((name) => unlikeNow.has(name)));
      const clash = new Set([...unlikeNow].filter((name) => !was || (lone && name === 'money') || (old && !lone ? moved[old].has(name) : moved.mine.has(name) && moved.theirs.has(name))));
      if (!clash.size) continue;
      const alone = (side) => rows(find(side, id).events).filter((event) => !eventOf(other(side), id, event.id));
      const recorded = (side) => alone(side).every((event) => rows(books[other(side)].revisions).some((item) => item.leg === event.id) || rows(books[side].revisions).some((item) => item.recordId === id && item.leg === event.id && item.action === 'add')); // 另一边记过又没有了的，是那边删掉的，后面单独定
      if (!was && !((fresh.mine || fresh.theirs) && recorded('mine') && recorded('theirs'))) continue;
      // 连证券、方向或币种都不同，已经了结的那几次就对不上了；关联着手记买卖的，行权价和股数也不能换
      const unlikeOf = (...fields) => fields.some((field) => String(one[field]) !== String(two[field])); const later = [...alone('mine'), ...alone('theirs')];
      // 只换了证券、不用问就能定的，也一样：没有依据说另一边的了结是新证券的（J3-08）
      const asks = !old && fresh.mine === fresh.theirs;
      if ((unlikeOf('currency') && later.length) || (unlikeOf('symbol') && !asks && later.length) || (unlikeOf('symbol', 'right') && later.some((event) => event.trade)) || (!lone && unlikeOf('strike', 'multiplier') && later.some((event) => event.trade && !event.made))) continue;
      skipped.add(`terms|${id}`);
      const side = old ? other(old) : asks ? ask(`open|options|${id}`, { kind: 'record', terms: true, family: 'options', id, mine: one, theirs: two, base: was || null, at: stamps(one, two) }) : fresh.mine ? 'mine' : 'theirs';
      if (asks) found.chosen.add(id);
      const lose = other(side); const [kept, gone] = [find(side, id), find(lose, id)];
      const start = found.agreed.get(id) || was || { ...gone, events: rows(gone.events).filter((event) => eventOf(side, id, event.id)), quotes: [] };
      const put = (to, from) => { const next = { ...to }; new Set([...Object.keys(to), ...Object.keys(from)]).forEach((field) => { if (OWN.has(field) || !clash.has(groupOf('options', field))) return; if (Object.hasOwn(from, field)) next[field] = from[field]; else delete next[field]; }); return next; };
      found.agreed.set(id, put(start, gone)); found.legs.set(`options|${id}|open`, lose);
      const own = (item) => !known[lose].has(item.id) || marksIn(books[side], 'optionRevisionIds').includes(item.id);
      prune(lose, (item) => item.family === 'options' && item.recordId === id && !item.leg && !item.quote && own(item));
      const off = settledOff(lose, id, kept, gone);
      eachPast(lose, id, (item) => put(item, kept), (item) => own(item) && !off(item));
      // 没选的那边照自己的行权价和每张股数记的了结，改成照留下的算
      restate(lose, id, gone, kept, own);
      // 另一边已经照留下的改算过的那几次，跟着它
      if (unlikeOf('strike', 'multiplier')) rows(gone.events).filter((event) => eventOf(side, id, event.id) && !givenLeg(id, event.id)).forEach((event) => {
        found.legs.set(`options|${id}|${event.id}`, lose);
        const trade = event.made && [lose, side].map((one) => rows(books[one].trades).find((item) => item.id === event.trade));
        if (trade && trade[0] && trade[1]) { found.trades.set(event.trade, trade[0]); found.legs.set(`trades|${event.trade}`, lose); }
      });
      return true;
    }
    return false;
  }
  /* 早就同步过的一次，两边后来各改各的 */
  function joinEdited() {
    for (const { id } of rows(books.mine.options)) for (const { id: leg } of rows(id && find('mine', id).events)) {
      const [was, one, two] = [givenLeg(id, leg), eventOf('mine', id, leg), find('theirs', id) && eventOf('theirs', id, leg)];
      if (!was || !two || skipped.has(`edit|${leg}`)) continue;
      const like = (left, right) => sameEvent(left, right) && alike(['ref', 'trade', 'note'])(left, right);
      if (like(one, two) || like(was, one) || like(was, two)) continue;
      // 有一边的改动别处都见过、或者已经选掉了，就用另一边的，不再问
      const [own, facing] = ['mine', 'theirs'].map((side) => changedLater(side, leg));
      skipped.add(`edit|${leg}`); const side = own === facing ? askLeg(id, leg) : own ? 'mine' : 'theirs'; joinEvent(id, { mine: leg, theirs: leg }, side, side);
      return true;
    }
    return false;
  }
  /* 同一张合约后来的了结：同一张成交单只算一次，别的都留。合约是刚认出来的，还是早就同步过的，都一样（J3-05）。
     两边都带着新合约、又没有相同单号的，是不是同一次展期按展期的规则定，不凭买回像不像 */
  function joinLater() {
    const leads = (side, event) => rows(books[side].options).some((item) => item?.rolledFrom?.leg === event.id);
    for (const { id } of rows(books.mine.options)) {
      if (!id || !find('theirs', id)) continue;
      const fresh = (side) => extra(side, id).filter((event) => !skipped.has(`no|${event.id}`));
      // 两边是同一笔、只有一边补过单号的，先补齐
      const blank = rows(find('mine', id).events).find((event) => { const facing = eventOf('theirs', id, event.id); return facing && !skipped.has(`ref|${event.id}`) && Boolean(event.ref) !== Boolean(facing.ref) && sameEvent(event, facing); });
      if (blank) { skipped.add(`ref|${blank.id}`); fillRef(id, blank.id); return true; }
      // 一台删掉重记了同一张成交单，另一台改过原来那笔：也是同一次
      const again = (side) => rows(find(side, id).events).filter((event) => event.ref && !skipped.has(`no|${event.id}`) && givenLeg(id, event.id) && !eventOf(other(side), id, event.id) && changedLater(side, event.id) && extra(other(side), id).some((one) => one.ref === event.ref));
      const [left, right] = ['mine', 'theirs'].map((side) => [...fresh(side), ...again(side)]);
      const alikeOnes = (one, two) => !apart(one, two) && likeEvent(one, two) && (joined.has(id) || !(leads('mine', one) && leads('theirs', two)));
      // 先配单号相同的，再配都没有单号的，最后才是漏了一边的。内容一样，配哪一笔金额都一样
      const pair = [sameRef, (one, two) => !one.ref && !two.ref && alikeOnes(one, two), alikeOnes].reduce((found, same) => found || left.flatMap((one) => right.filter((two) => same(one, two)).map((two) => [one, two]))[0], null);
      if (!pair) continue;
      const [one, two] = pair; const legs = { mine: one.id, theirs: two.id }; const marks = [['optionEventIds', legs]]; const keep = keptSide(marks);
      if (!keep) { skipped.add(`no|${one.id}`); return true; }
      const options = ['mine', 'theirs'].map((side) => find(side, id));
      const single = sameRef(one, two);
      // 没有单号又一模一样，张数还够两次的，才分不清
      const room = counted(rows(options[0].events)) + counted(extra('theirs', id)) <= Math.min(...options.map((item) => Number(item.contracts)));
      const reopened = ['mine', 'theirs'].some((own) => marksIn(books[other(own)], 'optionEventIds').includes(legs[own]) && changedLater(own, legs[own]));
      const side = pick(reopened ? [] : marks, single ? sameEvent(one, two) : !room && sameEvent(one, two), keep, () => ask(keyOf(`${id}/${one.id}`, `${id}/${two.id}`), { kind: single || room ? 'twin' : 'record', ...(single ? { single } : {}), family: 'options', id, mine: options[0], theirs: options[1], base: null, legs, at: stamps(...options) }));
      if (side === 'both') { skipped.add(`no|${one.id}`); skipped.add(`no|${two.id}`); found.apart.add(one.id); found.apart.add(two.id); return true; }
      joinEvent(id, legs, side, keep);
      return true;
    }
    return false;
  }
  /* 编号已经一样，内容却是另一台选过以后的：上传后没收到答复的那台，拿着的还是没选的那份 */
  function joinChosen() {
    for (const lose of ['mine', 'theirs']) {
      const side = other(lose); const gone = new Set(marksIn(books[side], 'optionRevisionIds'));
      const past = rows(books[lose].revisions).filter((item) => item.family === 'options' && gone.has(item.id));
      for (const { recordId: id, leg, quote, action } of past) {
        const [own, facing] = [find(lose, id), find(side, id)]; const was = rows(given?.options).find((item) => item?.id === id);
        if (!own || !facing || skipped.has(`done|${id}|${leg || ''}`)) continue;
        skipped.add(`done|${id}|${leg || ''}`);
        if (!leg && !quote && action === 'add' && !was) { joinContract({ mine: id, theirs: id }, side, side); return true; }
        if (leg && eventOf(lose, id, leg) && eventOf(side, id, leg) && !rows(was?.events).some((event) => event.id === leg)) { const chosen = changedLater(lose, leg) ? askLeg(id, leg) : side; joinEvent(id, { mine: leg, theirs: leg }, chosen, chosen); return true; }
      }
    }
    return false;
  }
  while (joinChosen() || joinTerms() || joinEdited() || joinOpening() || joinRoll() || joinLater());
  return { ...books, ...found };
}
