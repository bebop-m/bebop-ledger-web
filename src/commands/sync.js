/* 私有账本在几台设备之间保持一致（H2）。只管这一件事：不碰公开名单，不触发行情。
   账先存在本机，再上传。连不上时照常记，联网后自动接着传。
   每次先看云端有没有变：没变就直接传；变了就以上次共同的那份为准合并，合好存进本机再传，云端又变了就重来，从不覆盖没看过的内容。
   两边改了同一处、或两边是不同的账，停下来等用户选，这期间两边都不动。选过以后，另一边的那份留成副本。
   旧版在这台设备上又改过的，走同一套合并。
   云端还没有新账本时，先把旧版留在云端的那份读来并进去，再传第一份（I3）。只读，所以切换前不用在旧版里同步。
   等云端回话时照样能记账。换上云端那份以前，先看这台设备的账还是不是刚才判断的那一份，不是就重新判断（I3-03）。
   用户的选择只对点下时看着的那两份算数。等云端回话时又记过、改过的，不能跟着先前的选择换走（I3-03b）。 */
import { writeExchange, isExchange, readExchange } from '../storage/exchange.js';
import { covers, differences, related } from '../storage/compare.js';
import { checksum } from '../storage/snapshot.js';
import { readBook, untouched } from './begin.js';
import { sortOut } from './adopt.js';
import { includes, mergeBooks, sameContent } from './merge.js';
import { newOperation } from './ledger.js';

const ROUNDS = 5; // 云端一直在变时最多重来几次
const AFTER_MS = 1500; // 记完一笔，停一会儿再传，连着记几笔只传一次
const AGAIN_MS = [5000, 30000, 120000]; // 没传成，隔多久自己再试
const HOLD = { changed: 'pending', offline: 'offline', denied: 'denied', busy: 'pending', refused: 'refused' };

/* 这台设备上才有意义的几项，不带到云端 */
const outgoing = (snapshot) => { const { previous, swap, ...info } = snapshot.ledgerInfo; return { ...snapshot, ledgerInfo: info }; };
const NONE = { choices: {}, shown: [] }; // 用户没有选过什么
const swapOf = (snapshot) => snapshot?.ledgerInfo?.swap || '';
/* 从空白的账一笔一笔记起来的，不是从旧版收进来的 */
const fromBlank = (snapshot) => !snapshot?.ledgerInfo?.source?.checksum;
const parse = (text) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };

/* 同步要记住的几样：开没开、上次共同的那一份和它的版本。和账本分开放，丢了也只是重新比较一遍 */
export function createSyncNotes({ backend }) {
  return {
    get: (key) => backend.run('readonly', (tx) => tx.get('records', key)).catch(() => null),
    set: (key, value) => backend.run('readwrite', (tx) => tx.put('records', key, value)).then(() => true, () => false)
  };
}

/* earlier 只读旧版在云端的那一份，没有的给空。预览里不给 */
export function createSync({ ledger, remote, earlier = async () => null, notes, env, online = () => globalThis.navigator?.onLine !== false, onChange = () => {}, now = () => new Date(), later = (work, ms) => setTimeout(work, ms), cancel = (timer) => clearTimeout(timer), lock = (work) => work() }) {
  /* phase：off 没开，idle 还没查过，synced 一致，pending 待上传，offline 离线，
     conflict 有几处要选，books 两边是不同的账，denied 没有权限，refused 云端不收，future 云端由更新的版本保存，broken 云端读不出来。busy 是正在同步 */
  let status = { phase: 'off', at: '', conflicts: [], source: '', theirs: null, unsettled: null };
  /* 和云端还有没选的（K1-2）。记在存储里，断网、重启以后也还知道页面上的是这台设备的数，没有核对过 */
  let unsettled = null;
  let running = null; let again = false; let timer = 0; let failures = 0; let stopped = false; let picks = NONE;
  const show = (next) => { status = { ...status, conflicts: [], theirs: null, source: '', first: false, busy: false, ...next, unsettled: next.phase === 'off' ? null : unsettled }; onChange(status); };
  const settle = async (value) => { if (!value && !unsettled) return; unsettled = value; await notes.set('unsettled', value); };
  /* 两边没有共同的一份：说清哪几处只是云端更正过，能一次采用，哪几处要单独选（K1-1） */
  const asking = (answer, mine, theirs, first) => {
    if (!first) return { conflicts: answer.conflicts, first };
    // 按下以后内容又变过，只认一部分会对不上预览：整份重新列，先前按的不带过来
    picks = NONE;
    // 单独问过的一直单独问。云端后来又改了一次，看着像是更正，也不能替用户定（K1-03）
    const asked = new Set(unsettled?.asked);
    return { conflicts: sortOut(mergeBooks(null, mine, theirs, env()).conflicts || answer.conflicts, mine, theirs).map((item) => (asked.has(item.key) ? { ...item, calm: false } : item)), first };
  };
  const own = () => ledger.snapshot;
  /* 逐处的选择里，要放弃这台设备那一边的，只在它还是用户看到的样子时算数，点下以后又改过的重新问。
     留下这台设备的，后来改的本来就在里面。别的记录变了不影响。
     第一次接上云端时没有共同的一份，这台设备那边变了的，选了哪边都重新问（K1-03） */
  const standing = (base, mine, theirs, { choices, shown }, from) => {
    const bound = (side) => side === 'theirs' || !base;
    if (!Object.values(choices).some(bound)) return choices;
    // 校准现金会顺带重写每笔的现金标记，那不是用户改的。余额没有编号，还要看是哪一次定的
    const words = (item) => JSON.stringify(item, (name, value) => (['cashTrackedCny', 'updatedAt'].includes(name) ? undefined : value)); const face = ({ kind, mine: own, at }) => words(['cash', 'debt'].includes(kind) ? [own, at?.[0]] : own); const seen = new Map(shown.map((item) => [item.key, item]));
    const fresh = new Map((mergeBooks(base, mine, theirs, { ...env(), from }).conflicts || []).map((item) => [item.key, item]));
    // 卖超的牵涉好几笔，又记一笔时它的 key 就变了，所以一笔一笔看
    const kept = ({ family, mine: items }) => items.every((item) => words(mine[family]?.find(({ id }) => id === item.id)) === words(item));
    const same = (key) => { const was = seen.get(key); return Boolean(was) && (was.kind === 'oversold' ? kept(was) : !fresh.has(key) || face(fresh.get(key)) === face(was)); };
    return Object.fromEntries(Object.entries(choices).filter(([key, side]) => !bound(side) || same(key)));
  };
  /* swap 是定下 base 时这份账的换账标识。排队等候时又整份换过的，不能再拿原来的 base 去合 */
  const mergeWith = (base, theirs, picked, from, swap) => (mine) => {
    if (swapOf(mine) !== swap) return { swapped: true };
    const choices = standing(base, mine, theirs, picked, from);
    const made = mergeBooks(base, mine, theirs, { ...env(), choices, from });
    const asked = Object.keys(choices).length > 0;
    if (!made.snapshot || (from === 'cloud' && !asked && made.snapshot.ledgerInfo.id === mine.ledgerInfo.id && sameContent(made.snapshot, mine))) return made.snapshot ? { same: true } : made;
    // 用户选过的，云端那份另外留一份副本
    return { snapshot: { ...made.snapshot, ledgerInfo: { ...made.snapshot.ledgerInfo, merged: { from, mark: checksum(JSON.stringify(theirs)), at: now().toISOString() } } }, alongside: theirs, ...(asked ? { keep: theirs } : {}) };
  };

  /* swap 说的是和云端对上的那份账，不是写下这条时正在用的。上传途中换过账的，下一次才认得出（H2-02） */
  const remember = async (version, snapshot, swap) => {
    const at = now().toISOString();
    await notes.set('cloud', { version, text: JSON.stringify(snapshot), at, swap });
    await settle(null);
    return at;
  };
  async function push(version, swap) {
    const sending = own();
    // 看过云端以后、上传以前又整份换过账：这一份没有和云端比过，重新来
    if (swapOf(sending) !== swap) return { phase: 'pending', more: true };
    const text = outgoing(sending);
    const next = await remote.write(writeExchange(text, { now }), version);
    // 没有给回版本号的，下一次读到再对
    const at = await remember(next, text, swap);
    return sending === own() ? { phase: 'synced', at } : { phase: 'pending', at, more: true };
  }

  /* 开了同步、云端还没回话时，这台设备是空的，先记下来。期间记的几笔就是接着空账记的，
     云端那份到了直接并进去，不用问是不是两本账。记在存储里，中途关掉、换一个标签页也认得 */
  async function markBlank() {
    if (!untouched(own()) || await ledger.reload() !== 'ok') return;
    const mine = own();
    if (untouched(mine) && fromBlank(mine)) await notes.set('blank', { swap: swapOf(mine), text: JSON.stringify(mine) });
  }
  const forgetBlank = () => notes.set('blank', null);
  const blankBase = async (mine, theirs, swap) => {
    if (!fromBlank(mine) || related(mine, theirs)) return null;
    const note = await notes.get('blank');
    return note && note.swap === swap ? parse(note.text) : null;
  };

  /* 传第一份以前，把旧版留在云端的并进来。后台结算记的快照只在那里，别的设备同步过的也在那里。
     并好的给 swap，可以接着传；要用户选的给 stop；期间账变了的给 again，重新判断。读不到就出错停下，不会漏掉它先传。
     并过的记下是哪一版，传到一半断了也不再并、不再问 */
  async function bringEarlier(mine, swap, { picked, choose, seen }) {
    const found = await earlier();
    if (!found?.text) return { swap };
    const version = `old:${found.version}`;
    const done = async (now) => { await notes.set('earlier', { version, swap: now }); await settle(null); await forgetBlank(); return { swap: now }; };
    const note = await notes.get('earlier');
    if (note?.version === version && note.swap === swap) return { swap };
    const [answers, whole] = seen === version ? [picked, choose] : [NONE, ''];
    const { snapshot: theirs, problem } = readBook(found.text);
    if (problem === 'template') return { swap };
    if (problem) return whole === 'mine' ? done(swap) : { stop: { phase: 'broken', version } };
    const take = async () => { const op = newOperation(); const answer = await ledger.takeOver(theirs, { op, judged: mine }); return answer.ok ? done(op) : answer.reason === 'moved' ? { again: true } : { stop: { phase: 'pending' } }; };
    if (untouched(mine) || whole === 'theirs') return take();
    if (covers(mine, theirs)) return done(swap);
    const books = () => ({ stop: { phase: 'books', version, theirs, gap: related(mine, theirs) ? differences(mine, theirs) : null } });
    if (whole !== 'mine') {
      const start = await blankBase(mine, theirs, swap);
      if (!start && !related(mine, theirs)) return books();
      const answer = await ledger.absorb(mergeWith(start, theirs, answers, 'cloud', swap));
      if (answer.swapped) return { stop: { phase: 'pending', more: true } };
      if (answer.conflicts) return { stop: { phase: 'conflict', version, ...asking(answer, own(), theirs, !start), source: 'cloud', theirs } };
      if (answer.stuck || (!answer.ok && answer.reason === 'invalid')) return books();
      return answer.ok ? done(swap) : { stop: { phase: 'pending' } };
    }
    const kept = await ledger.absorb((fresh) => (swapOf(fresh) !== swap ? { swapped: true } : { snapshot: fresh, alongside: fresh, keep: theirs }));
    return kept.saved ? done(swap) : { stop: { phase: 'pending' } };
  }

  /* 走一遍。choose 是用户对两份不同的账的选择：mine 或 theirs；picked 是对每一处冲突的选择，和当时看到的样子。
     over 是点下时看着的这台设备的账。放弃它的，之后哪怕多记了一笔也不再算数；留下它的，没有整份换过就算数 */
  async function pass({ picked = NONE, choose: asked = '', over = null, seen = '' }) {
    if (!online()) return { phase: 'offline' };
    await markBlank();
    for (let round = 0; round < ROUNDS; round += 1) {
      const [found, kept] = [await remote.read(), await notes.get('cloud')];
      const reloaded = await ledger.reload();
      if (reloaded !== 'ok') return { phase: 'pending' };
      const mine = own(); const swap = swapOf(mine);
      const choose = asked === 'theirs' ? (over === mine ? asked : '') : asked && swapOf(over) === swap ? asked : '';
      // 用户看着的那份云端已经又变了，刚才的选择不能用在新的内容上
      const settled = found && seen === found.version;
      const [answers, whole] = settled ? [picked, choose] : [NONE, ''];
      try {
        if (!found) {
          const { stop, again: moved, swap: now } = await bringEarlier(mine, swap, { picked, choose, seen });
          if (moved) continue;
          if (stop) return stop;
          if (untouched(own())) { await forgetBlank(); return { phase: 'synced', at: kept?.at || '', empty: true }; }
          return await push('', now);
        }
        const { status: read, snapshot: theirs } = readExchange(found.text);
        if (read === 'future') return { phase: 'future' };
        if (read !== 'ok') { if (whole === 'mine') return await push(found.version, swap); return { phase: 'broken', version: found.version }; }
        const old = !isExchange(found.text); // 旧版的文件写到了这里
        if (!old && sameContent(outgoing(mine), theirs)) {
          // 内容一样、各自收进来时标识不同的，从此用同一个，以后才不会被当成两本账
          if (theirs.ledgerInfo.id !== mine.ledgerInfo.id && !(await ledger.absorb((fresh) => (swapOf(fresh) !== swap ? { swapped: true } : { snapshot: { ...fresh, ledgerInfo: { ...fresh.ledgerInfo, id: theirs.ledgerInfo.id } }, alongside: theirs }))).saved) return { phase: 'pending' };
          const at = await remember(found.version, theirs, swap); return own() === mine || sameContent(outgoing(own()), theirs) ? { phase: 'synced', at } : { phase: 'pending', at, more: true }; }
        const changed = Boolean(kept) && swap !== kept.swap; // 上次同步以后，这台设备整份换过账
        const base = kept && !changed ? parse(kept.text) : null;
        if (base && kept.version && kept.version === found.version) return await push(found.version, swap);

        // 换上以前这台设备又记过的给 null，按最新的重新判断。整份换掉的选择只对当时看着的那份算数
        const take = async (keepMine) => { const op = newOperation(); const answer = await ledger.takeOver(theirs, { op, judged: mine }); if (answer.reason === 'moved') return null; if (!answer.ok) return { phase: 'pending' }; return { phase: 'synced', at: await remember(found.version, theirs, op), ...(keepMine ? { took: answer.previous } : {}) }; };
        let took;
        if (!old && !changed && untouched(mine)) { took = await take(false); if (took) return took; continue; }
        const keepBoth = (fresh) => (swapOf(fresh) !== swap ? { swapped: true } : { snapshot: fresh, alongside: fresh, keep: theirs });
        const sameBook = theirs.ledgerInfo.id === mine.ledgerInfo.id;
        // 另一台设备整份换了账，这台设备没有新记的，跟着换
        const replaced = base && base.ledgerInfo.id === mine.ledgerInfo.id && !sameBook;
        if (replaced && !old && sameContent(outgoing(mine), base)) { took = await take(true); if (took) return took; continue; }
        const start = kept || old || sameBook ? null : await blankBase(mine, theirs, swap);
        const apart = old || changed || replaced || (!sameBook && !start && !related(mine, theirs));
        if (apart) {
          const already = old ? covers(mine, theirs) : includes(mine, theirs, env());
          if (whole === 'theirs') { took = await take(true); if (took) return took; continue; }
          if (!already && whole !== 'mine') return { phase: 'books', version: found.version, theirs, gap: related(mine, theirs) ? differences(mine, theirs) : null };
          if (!already && !(await ledger.absorb(keepBoth)).saved) return { phase: 'pending' };
          // 云端这一份看过了，本机的可以换上去
          await remember(found.version, theirs, swap);
          return await push(found.version, swap);
        }
        const answer = await ledger.absorb(mergeWith(base || start, theirs, answers, 'cloud', swap));
        if (answer.swapped) return { phase: 'pending', more: true };
        if (answer.conflicts) return { phase: 'conflict', version: found.version, ...asking(answer, own(), theirs, !base && !start), source: 'cloud', theirs };
        if (answer.stuck || (!answer.ok && answer.reason === 'invalid')) { if (whole === 'theirs') { took = await take(true); if (took) return took; continue; } if (whole !== 'mine') return { phase: 'books', version: found.version, theirs, gap: differences(mine, theirs) }; const saved = await ledger.absorb(keepBoth); if (!saved.saved) return { phase: 'pending' }; }
        else if (!answer.ok) return { phase: 'pending' };
        // 云端的内容已经在本机这份里了，先记下，中途断了也不会再问一遍
        const at = await remember(found.version, theirs, swap);
        if (sameContent(outgoing(own()), theirs)) return { phase: 'synced', at };
        return await push(found.version, swap);
      } catch (error) { if (error?.kind !== 'changed') throw error; }
    }
    return { phase: 'pending' };
  }

  /* 旧版那份又变了，把它的改动并进来。没有自己记过的、和旧版无关的不归这里管 */
  async function takeLegacy({ picked = NONE, seen = '' } = {}) {
    const found = await ledger.legacy().catch(() => null);
    if (found?.status !== 'ok' || !found.mark || !found.legacySnapshot || ledger.book) return true;
    const note = await notes.get('legacy');
    if (!found.legacyChanged || found.chosen) { if (note?.mark !== found.mark) await notes.set('legacy', { mark: found.mark, text: JSON.stringify(found.legacySnapshot) }); return true; }
    const base = note && note.mark !== found.mark ? parse(note.text) : null;
    const answers = seen === found.mark ? picked : NONE;
    const answer = await ledger.absorb((mine) => { const made = mergeWith(base, found.legacySnapshot, answers, 'legacy', swapOf(found.snapshot))(mine); return made.snapshot ? { ...made, mergedLegacy: found.mark } : made; });
    if (answer.conflicts) { show({ phase: 'conflict', source: 'legacy', version: found.mark, conflicts: answer.conflicts, theirs: found.legacySnapshot }); return false; }
    if (!answer.saved) return true;
    await notes.set('legacy', { mark: found.mark, text: JSON.stringify(found.legacySnapshot) });
    return true;
  }

  const plan = (ms) => { cancel(timer); if (!stopped) timer = later(() => { void run(); }, ms); };
  /* 同一时间只走一遍。正在走时又来的，走完再走一遍 */
  function run(options = {}) {
    if (running) { if (Object.keys(options).length) return running.then(() => run(options)); again = true; return running; }
    cancel(timer);
    running = (async () => {
      const before = status;
      let result;
      try {
        if (!await takeLegacy(options)) return status;
        const enabled = await notes.get('enabled');
        if (!enabled) { show({ phase: 'off' }); return status; }
        unsettled ||= await notes.get('unsettled') || null;
        status = { ...before, phase: before.phase === 'off' ? 'idle' : before.phase, busy: true, unsettled }; onChange(status);
        result = await lock(() => pass(options));
      } catch (error) { result = { phase: HOLD[error?.kind] || 'pending', failed: true }; }
      const { more = false, failed = false, ...next } = result;
      if (['conflict', 'books'].includes(next.phase)) await settle({ kind: next.phase, count: next.conflicts?.length || 0, at: now().toISOString(), asked: [...new Set([...(unsettled?.asked || []), ...(next.conflicts || []).filter((item) => item.calm === false).map((item) => item.key)])] });
      else if (next.phase === 'synced') await settle(null);
      show({ took: 0, empty: false, gap: null, version: '', ...next, at: next.at || (await notes.get('cloud'))?.at || '' });
      failures = failed || next.phase === 'pending' ? failures + 1 : 0;
      if (more) plan(AFTER_MS); else if (['pending'].includes(next.phase) && failures <= AGAIN_MS.length) plan(AGAIN_MS[failures - 1]);
      return status;
    })().finally(() => { running = null; if (again) { again = false; plan(0); } });
    return running;
  }

  return {
    get status() { return status; },
    /* 打开应用、切回来、联网了，各查一次 */
    check: () => run(),
    /* 记完一笔。离线的不用试，联网时会查 */
    touched() { if (status.phase === 'off') return; if (['synced', 'idle'].includes(status.phase)) show({ phase: online() ? 'pending' : 'offline' }); failures = 0; if (online()) plan(AFTER_MS); },
    async enable() { if (!await notes.set('enabled', true)) return status; return run(); },
    /* 关掉以后云端那份还在，本机照常用 */
    async disable() { cancel(timer); await running; await notes.set('enabled', false); await forgetBlank(); await settle(null); show({ phase: 'off' }); return status; },
    /* 有的冲突要等前面的选完才看得出来（卖超就是）。前面选过的一起带上，不然会来回问 */
    /* also 是先前一处选完才露出来、预览时已经一起选了的 */
    resolve(choices, also = []) { const seen = status.version; const before = picks.seen === seen ? picks : NONE; picks = { seen, choices: { ...before.choices, ...choices }, shown: [...before.shown, ...status.conflicts, ...also] }; return run({ picked: picks, seen }); },
    choose: (side) => run({ choose: side, over: own(), seen: status.version }),
    stop() { stopped = true; cancel(timer); }
  };
}
