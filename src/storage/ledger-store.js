/* 账本的保存与恢复（E1）。
   保存分两步：先把整份新账写成候选，读回来核对无误，再在另一次事务里记为已写成。
   第二步之前无论断电、关页面还是空间不足，现在的账都没有动过；没有记为写成的候选，打开时一律不认。
   最近几份都留着。最新一份坏了，自动退回上一份好的；全都坏了，退回旧版保存的那份。
   旧版的存储键只读，任何情况下都不写。 */
import { inspectLedger } from './ledger-inspect.js';
import { LEDGER_VERSION, checksum, isRecord, unsafePath, upgradeSnapshot, versionState } from './snapshot.js';
import { lostFrom, newProblems, problemsOf } from './ledger-check.js';
import { covers, related } from './compare.js';
import { formatLocalDate } from '../utils.js';

export const RECORD_FORMAT = 1;
export const KEEP = 5; // 最近几份
export const KEEP_DAYS = 7; // 最近几个有记录的日子，各留当天最后一份
export const KEEP_PINNED = 3; // 整份替换之前的、损坏待查的，另外留几份

const SYNCED = new Set(['cloud', 'synced']); // 同步时用户选过以后，两边各留的一份

const failed = (reason, more = {}) => ({ ok: false, reason, ...more });
const isQuota = (error) => error?.name === 'QuotaExceededError' || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED';
const dayOf = ({ savedAt }) => { const at = new Date(savedAt); return Number.isNaN(at.getTime()) ? '' : formatLocalDate(at); };
const nonce = () => Math.random().toString(36).slice(2, 10);

/* 一条写成记录对应的全文还对不对 */
function verify(commit, record) {
  if (!isRecord(commit) || !Number.isInteger(commit.revision)) return { state: 'damaged' };
  if (commit.format > RECORD_FORMAT) return { state: 'future' };
  if (typeof record?.text !== 'string' || record.text.length !== commit.length || checksum(record.text) !== commit.checksum) return { state: 'damaged' };
  try { const snapshot = JSON.parse(record.text); return { state: versionState(snapshot), snapshot }; } catch { return { state: 'damaged' }; }
}
const newestFirst = (commits) => commits.filter(isRecord).sort((left, right) => right.revision - left.revision);

/* readLegacy：读旧版存储键的原文，只读。
   blank：没有账本时用的空白账（G3）。给了它，旧版自动写下的出厂模板也算没有账本，模板里的持仓不会进到个人账里 */
export function createLedgerStore({ backend, readLegacy = () => null, now = () => new Date(), blank = null }) {
  function legacy() {
    let raw;
    try { raw = readLegacy(); } catch { return { status: 'unavailable', mark: '', snapshot: null }; }
    const inspection = inspectLedger(raw);
    if (blank && inspection.kind === 'template') return { status: 'absent', mark: checksum(raw), snapshot: null };
    return { status: inspection.status, mark: typeof raw === 'string' ? checksum(raw) : '', snapshot: inspection.status === 'ok' ? upgradeSnapshot(inspection.snapshot, raw) : null };
  }

  /* 从新到旧找第一份好的。遇到更新版本保存的就停，不能拿旧的顶上 */
  const scan = () => backend.run('readonly', async (tx) => {
    const commits = newestFirst(await tx.all('commits'));
    const damaged = [];
    for (const commit of commits) {
      // 同步时替云端留的副本，不是现在用着的账（H2）
      if (commit.aside) continue;
      const { state, snapshot } = verify(commit, await tx.get('records', commit.key));
      if (state === 'future') return { status: 'future', commits, damaged };
      if (state === 'ok') return { status: 'ok', snapshot, commit, commits, damaged };
      damaged.push(commit.revision);
    }
    return { status: commits.length ? 'damaged' : 'absent', commits, damaged };
  });

  /* 只看，不写。head 是最后一次写成的编号，保存时要原样带回来 */
  async function read() {
    let found;
    try { found = await scan(); } catch (error) { return { status: error?.name === 'VersionError' ? 'future' : 'unavailable', snapshot: null, head: 0 }; }
    const head = found.commits[0]?.revision || 0;
    if (found.status === 'future') return { status: 'future', snapshot: null, head };
    const old = legacy();
    if (found.status === 'ok') {
      // seen 是收进来那一刻旧版原文的校验和。之后旧版又写过，就会不同
      // beside 是另一种情况：这份账和旧版无关，或说不清，只记下换上时旧版是哪一次，不当成已经包含
      const seen = found.commit.legacy || ''; const beside = found.commit.beside || '';
      return { status: 'ok', from: 'store', snapshot: found.snapshot, head, active: found.commit.revision, damaged: found.damaged, seen, beside, mark: old.mark, legacyChanged: Boolean(old.mark) && old.mark !== seen && old.mark !== beside, chosen: found.commit.chosen === true || (Boolean(found.commit.chosen) && found.commit.chosen === old.mark), legacySnapshot: old.snapshot };
    }
    if (old.status === 'ok') return { status: 'ok', from: 'legacy', snapshot: old.snapshot, head, active: 0, damaged: found.damaged, seen: old.mark, mark: old.mark, legacyChanged: false, legacySnapshot: old.snapshot };
    // 哪里都没有账本，从空白的开始。第一次保存才真正写下去
    if (blank && found.status === 'absent' && old.status === 'absent') return { status: 'ok', from: 'blank', snapshot: blank, head, active: 0, damaged: found.damaged, seen: old.mark, mark: old.mark, legacyChanged: false };
    // 从没存过，旧版那份就是起点；存过而全坏了，仍记着当时包含的是旧版的哪一次内容
    return { status: found.status === 'damaged' ? 'damaged' : old.status, snapshot: null, head, active: 0, damaged: found.damaged, seen: found.commits.length ? found.commits[0].legacy || '' : old.mark, mark: old.mark };
  }

  /* 清掉没有写成的候选和太旧的几份。keep 小于平时的份数时用于腾空间。
     正在用的账记着“之前的账本”是哪一份（G3），那一份隔多久都不清，不然就换不回来了 */
  async function prune(tx, active, keep = KEEP, keepDays = KEEP_DAYS) {
    const commits = newestFirst(await tx.all('commits'));
    const recent = new Set(commits.filter((item) => !item.pinned && !item.aside).slice(0, keep).map((item) => item.revision));
    // 同步时留的单独算，不把更换前的、最初收进来的挤掉
    const pinned = new Set([true, false].flatMap((synced) => commits.filter((item) => item.pinned && SYNCED.has(item.why) === synced).slice(0, KEEP_PINNED)).map((item) => item.revision));
    // 一天里记了很多笔，也不会把前几天的都挤掉
    const days = new Map();
    commits.filter((item) => !item.aside).forEach((item) => { const day = dayOf(item); if (day && !days.has(day)) days.set(day, item.revision); });
    [...days.values()].slice(0, keepDays).forEach((revision) => recent.add(revision));
    const previous = commits.find((item) => item.revision === active)?.previous;
    const kept = commits.filter(({ revision }) => revision === active || revision === previous || recent.has(revision) || pinned.has(revision));
    for (const { revision } of commits) if (!kept.some((item) => item.revision === revision)) await tx.remove('commits', revision);
    const used = new Set(kept.map((item) => item.key));
    let removed = 0;
    for (const key of await tx.keys('records')) if (!used.has(key)) { await tx.remove('records', key); removed += 1; }
    return removed;
  }

  /* 两步写入。active 是现在用着的编号，pin 是写成时要另外留住的旧编号和原因，seen 是旧版原文的校验和。
     seen 也写进账本自己（H1）：导出成文件、换一台设备再导回来，仍说得出里面包含的是旧版的哪一次内容 */
  async function put(snapshot, { head, active, pin, seen, beside = '', chosen = false, aside = '' }) {
    const revision = head + 1;
    const savedAt = now().toISOString();
    const text = JSON.stringify({ ...snapshot, ledgerInfo: { ...snapshot.ledgerInfo, revision, savedAt, legacy: seen } });
    const commit = { format: RECORD_FORMAT, revision, key: `${revision}-${nonce()}`, length: text.length, checksum: checksum(text), savedAt, pinned: Boolean(aside), ...(aside ? { aside: true, why: aside } : {}), legacy: seen, ...(beside ? { beside } : {}), ...(chosen ? { chosen } : {}), ...(snapshot.ledgerInfo.previous ? { previous: snapshot.ledgerInfo.previous } : {}) };
    const stage = () => backend.run('readwrite', (tx) => tx.put('records', commit.key, { text }));
    const latest = async (tx) => newestFirst(await tx.all('commits'))[0]?.revision || 0;
    const discard = () => backend.run('readwrite', (tx) => tx.remove('records', commit.key)).catch(() => {});

    try {
      try { await stage(); } catch (error) {
        if (!isQuota(error)) throw error;
        // 空间不够先自己腾：只留现在这份和特意留住的，再试一次
        const removed = await backend.run('readwrite', async (tx) => ((await latest(tx)) === head ? prune(tx, active, 1, 0) : 0));
        if (!removed) throw error;
        await stage();
      }
      const outcome = await backend.run('readwrite', async (tx) => {
        if (await latest(tx) !== head) return 'conflict';
        if (verify(commit, await tx.get('records', commit.key)).state !== 'ok') return 'interrupted';
        for (const [old, why] of pin) { const item = await tx.get('commits', old); if (item) await tx.put('commits', old, { ...item, pinned: true, why }); }
        await tx.put('commits', revision, commit);
        await prune(tx, aside ? active : revision);
        return 'ok';
      });
      if (outcome !== 'ok') { await discard(); return failed(outcome); }
      return { ok: true, revision, snapshot: JSON.parse(text) };
    } catch (error) {
      // 出错的那一刻可能其实已经写成了，看一眼再下结论，免得让人重记一遍
      const written = await backend.run('readonly', (tx) => tx.get('commits', revision)).catch(() => null);
      if (written?.key === commit.key) return { ok: true, revision, snapshot: JSON.parse(text) };
      await discard();
      return failed(isQuota(error) ? 'quota' : 'interrupted');
    }
  }

  /* 换上的这一份，包含的是旧版的哪一次内容。不能沿用换之前的，那会把没有的当成有（H1）。
     文件自己记着就用它的；没记、或记的是更早一次，再拿内容和旧版比一遍，装全了才算包含。
     看不出和旧版有关的（自己新建的、别人的），不说它包含，只记下旧版此刻是哪一次，免得误报 */
  function seenBy(candidate, current) {
    const { legacy: said = '', id } = candidate.ledgerInfo;
    if (!current.mark) return { seen: said };
    if (said === current.mark || covers(candidate, current.legacySnapshot)) return { seen: current.mark };
    const base = current.snapshot?.ledgerInfo;
    return (base?.id === id && base.origin !== 'new') || related(candidate, current.legacySnapshot) || current.legacyChanged ? { seen: said } : { seen: said, beside: current.mark };
  }

  /* 传进来的对象，调用的人手里还拿着，等候期间可能又被改了。所以在第一次等候之前就把它固定成一份独立的，
     校验、写入、读回和返回结果都用这一份。写明有意去掉哪些内容的清单也一样 */
  async function save(given, { expected, replacing, merging = false, keep = null, alongside = null, trusted = false, seen, beside, chosen = false, removes = [], restores = [], rebuilds = [] }) {
    let unsafe; let candidate;
    try { unsafe = unsafePath(given); if (!unsafe) candidate = JSON.parse(JSON.stringify(given)); } catch { unsafe = '/'; }
    if (unsafe) return failed('unsafe', { path: unsafe });
    const intent = { removes: [...removes], restores: [...restores], rebuilds: [...rebuilds] };
    const state = versionState(candidate);
    if (state === 'future') return failed('future');
    if (state !== 'ok' || inspectLedger(JSON.stringify(candidate), { supported: LEDGER_VERSION }).status !== 'ok') return failed('invalid', { problems: [] });

    const current = await read();
    if (['future', 'unavailable'].includes(current.status)) return failed(current.status);
    if (current.head !== expected) return failed('conflict');
    const base = current.snapshot;
    if (!replacing && !merging) {
      if (!base) return failed(current.status);
      // 还没收进来之前，账本标识取自旧版原文。对不上说明旧版刚又写过，重新打开再存
      if (candidate.ledgerInfo.id !== base.ledgerInfo.id) return failed(current.from === 'legacy' ? 'conflict' : 'other-ledger');
    }
    // trusted：退回自己留着的那一份，它当时已经校验过，不能因为规则变了就退不回去
    const accepted = new Set(alongside ? problemsOf(alongside).map(({ key }) => key) : []); // 另一边本来就有的瑕疵不拦
    const problems = trusted ? [] : [...newProblems(base, candidate), ...(base && !replacing && !merging ? lostFrom(base, candidate, intent) : [])].filter(({ key }) => !accepted.has(key));
    if (problems.length) return failed('invalid', { problems });

    const broken = current.damaged.map((revision) => [revision, 'damaged']);
    const contains = seen !== undefined ? { seen, beside } : replacing ? seenBy(candidate, current) : { seen: current.seen, beside: current.beside };
    // 特意退回到旧版改动之前的，接着记也还是那个选择，直到旧版再变
    if (!replacing && seen === undefined && current.chosen) chosen = current.mark;
    // 第一次保存前，先把旧版那份原样收进来，之后的每一步都有起点可退
    let { head, active } = current;
    let pin = replacing && active ? [...broken, [active, 'replaced']] : broken;
    if (current.from === 'legacy') {
      const first = await put(base, { ...current, pin: broken });
      if (!first.ok) return first;
      head = first.revision; active = head; pin = [[head, 'origin']];
    }
    // 用户选过以后，云端那份先留成副本，再写合好的。中途断了，现在的账仍是原来那份
    if (keep) {
      const copy = await put(keep, { ...current, head, active, pin: [], seen: keep.ledgerInfo.legacy || '', aside: 'cloud' });
      if (!copy.ok) return copy;
      head = copy.revision;
      if (active && !pin.some(([revision]) => revision === active)) pin = [...pin, [active, 'synced']];
    }
    return put(candidate, { ...current, head, active, pin, beside: '', ...contains, chosen });
  }

  return {
    read,
    /* 打开账本。最新一份坏了就自动退回上一份好的，并重新存好；坏的那份另外留着，不删 */
    async open() {
      const current = await read();
      if (current.status !== 'ok' || !current.damaged.length) return current;
      const again = await put(current.snapshot, { ...current, pin: current.damaged.map((revision) => [revision, 'damaged']) });
      const recovered = { from: current.from, lost: current.damaged.length };
      return again.ok ? { ...current, snapshot: again.snapshot, head: again.revision, damaged: [], recovered } : { ...current, recovered };
    },
    /* 保存一笔。expected 是打开时拿到的 head；期间别处写过就返回 conflict，不覆盖。
       removes、restores、rebuilds 写明这一笔有意去掉、恢复或重新生成的内容，见 ledger-check.js。
       mergedLegacy 是已经并进来的那份旧版原文的校验和（read 返回的 mark），只有它能消掉 legacyChanged */
    commit: (candidate, { expected, removes, restores, rebuilds, mergedLegacy }) => save(candidate, { expected, removes, restores, rebuilds, seen: mergedLegacy, replacing: false }),
    /* 把另一边的改动并进来（H2）。对不对得上由 commands/merge.js 逐条核过。
       alongside 是并进来的那一份；keep 是用户选过以后要另外留住的云端那份 */
    merge: (candidate, { expected, alongside, keep = null, mergedLegacy }) => save(candidate, { expected, merging: true, alongside, keep, seen: mergedLegacy }),
    /* 整份替换（导入备份）。替换前的那份会另外留住 */
    replace: (candidate, { expected, keep = null }) => save(candidate, { expected, replacing: true, keep }),
    /* 还没自己记过，旧版又变了：换上旧版最新的那份。原来的几份都留着 */
    async renew({ expected }) {
      const old = legacy();
      return old.status === 'ok' ? save(old.snapshot, { expected, replacing: true, trusted: true }) : failed(old.status);
    },
    /* 留着的几份，新的在前。why：origin 最初收进来的，replaced 整份更换之前的，cloud 同步时云端的那份，synced 同步前这台设备的，damaged 损坏待查的，空是平时自动留的 */
    history: () => backend.run('readonly', async (tx) => {
      const list = [];
      for (const commit of newestFirst(await tx.all('commits'))) {
        const { state, snapshot } = verify(commit, await tx.get('records', commit.key));
        list.push({ revision: commit.revision, savedAt: commit.savedAt, pinned: commit.pinned === true, intact: state === 'ok', why: commit.why || '', book: snapshot?.ledgerInfo?.id || '', last: snapshot?.revisions?.at?.(-1) || null });
      }
      return list;
    }),
    /* 只看留着的某一份，不换上。读不出来给 null */
    peek: (revision) => backend.run('readonly', async (tx) => { const commit = await tx.get('commits', revision); const { state, snapshot } = commit ? verify(commit, await tx.get('records', commit.key)) : {}; return state === 'ok' ? snapshot : null; }),
    /* 退回留着的某一份。作为新的一次写入，退回前的那份也留着。previous 给出时，记成它的“之前的账本” */
    async restore(revision, { expected, previous, swap }) {
      const { state, snapshot, seen, beside } = await backend.run('readonly', async (tx) => { const commit = await tx.get('commits', revision); return commit ? { ...verify(commit, await tx.get('records', commit.key)), seen: commit.legacy || '', beside: commit.beside || '' } : { state: 'absent' }; });
      // 退回哪一份，就只包含那一份当时有的旧版内容
      if (state === 'ok' && previous) snapshot.ledgerInfo.previous = previous;
      if (state === 'ok' && swap) snapshot.ledgerInfo.swap = swap;
      // 旧版已经比这一份新，还是选了它：记下是特意选的，下次打开不要自动换成旧版最新的
      return state === 'ok' ? save(snapshot, { expected, replacing: true, trusted: true, seen, beside, chosen: ![seen, beside].includes(legacy().mark) && (legacy().mark || true) }) : failed(state);
    }
  };
}
