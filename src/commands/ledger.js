/* 正在使用的这份账本：打开、试算、提交、撤销（E2）。
   每次记账带一个操作标识，写进账本自己的修订日志。同一个标识只会记成一笔：
   连点、重试、另一个标签页又提交一遍，都会认出来，把上次的结果还回去。
   别处先写了一笔时，按最新的账重算。结果和用户刚才看到的一样就直接存，不一样才停下来。 */
import { writeExchange } from '../storage/exchange.js';
import { LEDGER_VERSION } from '../storage/snapshot.js';
import { adoptBook, amendable, bookOf, openBook, originOf, sameBook, untouched } from './begin.js';
import { canUndo, isUndone, plan, sameContent, sameEffect, seenOf, undoOf } from './plan.js';
import { symbolOf } from './security.js';
import { debtRecord } from '../selectors/activity.js';
import { payoutSeen, rawOf } from './receipt.js';
import { roundOf } from './ipo.js';
import { yearlyUndoable } from './yearly.js';
import { yearlyRow } from '../selectors/yearly.js';

const ROUNDS = 6; // 别处一直在写时最多重算几次
const RETRY_MS = [120, 400, 1000]; // 写到一半断了，自己再试
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const failed = (reason, more = {}) => ({ ok: false, reason, ...more });

/* 操作标识。局域网预览没有 randomUUID */
export function newOperation() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6));
  return `${Date.now().toString(36)}${[...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

/* env 给出这一刻的行情和日期。onChange 在账本换成新的一份之后调用 */
export function createLedger({ store, env, onChange = () => {}, pause = wait }) {
  let now = { snapshot: null, head: 0 };
  const running = new Map();
  let queue = Promise.resolve();

  /* 界面和排着队的记账按它认是不是同一份账。云端给同一本账换了标识时不算换账（H2） */
  let shelf = '';
  const take = ({ snapshot, head, ...rest }, { same = false } = {}) => { const id = now.snapshot?.ledgerInfo?.id; now = { snapshot, head, ...rest }; if (!same && (!shelf || snapshot?.ledgerInfo?.id !== id)) shelf = snapshot?.ledgerInfo?.id || ''; };
  const revisions = () => (Array.isArray(now.snapshot?.revisions) ? now.snapshot.revisions : []);
  const recorded = (op) => revisions().find((item) => item.op === op);
  // 负债的每一次修订共用一个 recordId，更正和删除的是哪一次写在 origin 里
  const lastOf = (family, id) => revisions().filter((item) => item.family === family && (family === 'account' ? item.origin === id : item.recordId === id)).at(-1);
  const seenNow = (family, id) => (family === 'dividendLedger' ? payoutSeen(now.snapshot, id) : seenOf(find(family, id)));
  /* 派息的代码里有竖线和小数点，换掉再当标识。同一条删了又恢复，再删是新的一次 */
  const removal = (family, id, seen) => (family === 'dividendLedger' ? `del_${id.replace(/[^0-9a-z]/gi, '_')}_${revisions().filter((item) => item.family === family && item.recordId === id).length}` : `del_${id}_${seen.replace(/[^0-9a-z]/gi, '')}`);
  const find = (family, id) => (family === 'dividendLedger' ? rawOf(now.snapshot, id) : family === 'ipoRounds' ? roundOf(now.snapshot, id) : family === 'account' ? debtRecord(now.snapshot?.revisions, id) : family === 'yearlyManual' ? yearlyRow(now.snapshot, id) : (now.snapshot?.[family] || []).find((item) => (family === 'holdings' ? symbolOf(item?.symbol) : item?.id) === id) || null);

  async function reload() {
    const fresh = await store.read();
    if (fresh.status !== 'ok') return fresh.status;
    const moved = fresh.head !== now.head;
    if (moved) { take(fresh); onChange(); }
    return 'ok';
  }

  const idNow = () => now.snapshot?.ledgerInfo?.id;
  async function run(intent, { op, shown, book }) {
    let broken = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      // 填的时候是另一份账，不能记到刚换上的这一份里
      if (shelf !== book) return failed('other-book');
      const before = recorded(op);
      // 删掉以后又撤销回来的，不能拿上次删除的结果顶替。看着旧的一版来删，下面会认出版本不对，换成最新的
      const done = intent.kind === 'remove' && before && isUndone(revisions(), before) ? null : before;
      // 同一个标识、内容却不同：账上留的是先存的那份，如实告诉表单，由它接着改
      if (done) return { ok: true, repeated: true, revision: done, ...(intent.values && !sameContent(intent.kind, intent.touched || intent.values, done.after, done.leg, done, revisions()) ? { differs: true } : {}) };
      const result = plan(now.snapshot, intent, { ...env(), op });
      // 要删的已经在别处删掉，结果就是用户要的
      const removed = !result.ok && result.problem.code === 'gone' && intent.kind === 'remove' && lastOf(intent.family, intent.id);
      if (removed && (!removed.after || (intent.family === 'account' && removed.action === 'remove') || (intent.leg && removed.action === 'remove' && removed.leg === intent.leg))) return { ok: true, repeated: true, revision: removed };
      if (!result.ok) return failed('problem', { problem: result.problem });
      // 期间账变了，算出来的和用户看到的不同，让他看一眼新的
      if (shown && !sameEffect(shown, result.effect)) return failed('moved', { effect: result.effect });
      let saved;
      try { saved = await store.commit(result.snapshot, { expected: now.head, ...result.intent }); } catch { saved = failed('interrupted'); }
      if (saved.ok) { take({ snapshot: saved.snapshot, head: saved.revision }); onChange(); return { ok: true, revision: recorded(op), revisions: revisions().filter((item) => item.op === op), effect: result.effect }; }
      if (saved.reason === 'conflict') { const status = await reload(); if (status !== 'ok') return failed(status); continue; }
      if (!['interrupted', 'unavailable'].includes(saved.reason) || broken >= RETRY_MS.length) return failed(saved.reason, { problems: saved.problems });
      await pause(RETRY_MS[broken]);
      broken += 1;
      round -= 1;
      // 没收到答复时其实可能已经写成了，重新读一遍再决定
      await reload().catch(() => {});
    }
    return failed('conflict');
  }

  /* 同一个标识正在存，就等那一次的结果。不同的排队，一次写一笔 */
  function submit(intent, { op, shown = null }) {
    if (!running.has(op)) {
      const book = shelf;
      const turn = queue.then(() => run(structuredClone(intent), { op, shown, book }));
      queue = turn.catch(() => {});
      running.set(op, turn.finally(() => running.delete(op)));
    }
    return running.get(op);
  }

  /* 整份换过的记一个新标识。同步时认得出这份账不是接着上次共同的那份改来的，不会把换掉的内容当成删除（H2） */
  const swapped = (snapshot, op) => ({ ...snapshot, ledgerInfo: { ...snapshot.ledgerInfo, swap: op } });

  /* ── 整份换成另一份账（G3）──
     现在这份如果记过东西，存储层会另外留住，编号记在新账的 previous 里，随时换得回来。
     make 按那时的编号给出新账；done 认出上一次其实已经换好了。
     judged 是决定要换时看着的那份账：排到时已经不是它了，说明期间又记过，不换（I3-03） */
  function change(make, { op, done = () => false, amend = false, keep = null, judged = null }) {
    const turn = queue.then(async () => {
      if (judged && now.snapshot !== judged) return failed('moved');
      const [book, head] = [shelf, now.head];
      for (let broken = 0; ; broken += 1) {
        if (done()) return { ok: true, repeated: true };
        // 等候期间别处又记了东西，先让人看一眼现在的账
        if (shelf !== book || now.head !== head) return failed('moved');
        const from = now.from === 'legacy' ? now.head + 1 : now.head;
        // 空的不用留，改期初是接着改同一份：两种都沿用上一份的编号
        const kept = now.from === 'blank' || untouched(now.snapshot) || (amend && amendable(now.snapshot)) ? now.snapshot.ledgerInfo.previous || 0 : from;
        const made = make(kept);
        if (!made.ok) return failed('problem', { problem: made.problem });
        let saved;
        try { saved = await store.replace(swapped(made.snapshot, op), { expected: now.head, keep }); } catch { saved = failed('interrupted'); }
        if (saved.ok) { take({ snapshot: saved.snapshot, head: saved.revision }); onChange(); return { ok: true, previous: kept }; }
        if (saved.reason !== 'conflict' && (!['interrupted', 'unavailable'].includes(saved.reason) || broken >= RETRY_MS.length)) return failed(saved.reason, { problems: saved.problems });
        if (saved.reason !== 'conflict') await pause(RETRY_MS[broken]);
        await reload().catch(() => {});
      }
    });
    queue = turn.catch(() => {});
    if (!running.has(op)) running.set(op, turn.finally(() => running.delete(op)));
    return running.get(op);
  }

  return {
    /* 草稿认账本用。打开旧版账本得来的给空，换成新建、导入的就是另一份 */
    get book() { return originOf(now.snapshot) ? idNow() : ''; },
    get id() { return shelf; },
    /* 把另一边的改动并进来（H2）。make 拿到最新的账，给出合好的一份，或者为什么合不了。
       和记账排在同一条队里，期间别处又记了一笔就按最新的重新合 */
    absorb(make) {
      const turn = queue.then(async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const status = await reload();
          if (status !== 'ok') return failed(status);
          const made = await make(now.snapshot);
          if (!made.snapshot) return { ok: true, ...made };
          const { snapshot, ...options } = made;
          const saved = await store.merge(snapshot, { ...options, expected: now.head }).catch(() => failed('interrupted'));
          if (saved.ok) { take({ snapshot: saved.snapshot, head: saved.revision }, { same: true }); onChange(); return { ok: true, saved: true }; }
          if (saved.reason !== 'conflict') return saved;
        }
        return failed('conflict');
      });
      queue = turn.catch(() => {});
      return turn;
    },
    /* 换成云端的那份。这台设备上的留着，随时换得回来。judged 必须给：等云端回话时记下的，不能被换走 */
    takeOver: (snapshot, { op, judged }) => change((previous) => ({ ok: true, snapshot: adoptBook(snapshot, { previous, origin: false }) }), { op, judged }),
    legacy: () => store.read(),
    get previous() { return now.snapshot?.ledgerInfo?.previous || 0; },
    previewBook: (values) => openBook(values, { ...env(), from: now.snapshot }),
    /* 建一份新账，还没记过别的时是改这一份的期初。连点、重试都只算一次 */
    begin: (values, { op }) => (running.has(op) ? running.get(op) : change((previous) => openBook(values, { ...env(), op, previous, from: now.snapshot }), { op, amend: true, done: () => idNow() === bookOf(op) || now.snapshot?.ledgerInfo?.amended === op })),
    /* 换成导入的那一份 */
    adopt: (snapshot, { op }) => (running.has(op) ? running.get(op) : change((previous) => ({ ok: true, snapshot: adoptBook(snapshot, { previous }) }), { op, done: () => sameBook(now.snapshot, snapshot) })),
    /* 换回留着的那一份。正在用的这份也会留住，记成“之前的账本”，两边来回换，看到的都是各自最新的。returned 是它的编号 */
    async swapBack(revision) {
      const turn = queue.then(async () => {
        const returned = now.head;
        // 退回同一本账的早先一份，“之前的账本”指的仍是另外那一本
        const target = await store.peek(revision).catch(() => null);
        const previous = target?.ledgerInfo.id === idNow() ? now.snapshot.ledgerInfo.previous : now.head;
        const saved = await store.restore(revision, { expected: now.head, previous, swap: newOperation() }).catch(() => failed('interrupted'));
        if (!saved.ok) return saved;
        take({ snapshot: saved.snapshot, head: saved.revision }); onChange();
        return { ok: true, returned };
      });
      queue = turn.catch(() => {});
      return turn;
    },
    /* 这台设备上留着、能恢复的几份，新的在前。正在用的这一份不列（H1） */
    copies: async () => { const { active } = await store.read(); return (await store.history()).filter(({ intact, revision }) => intact && revision !== active); },
    copy: (revision) => store.peek(revision),
    /* 存成文件的全文 */
    backupText: () => writeExchange(now.snapshot),
    async open() { const opened = await store.open(); if (opened.status === 'ok') take(opened); return opened; },
    get snapshot() { return now.snapshot; },
    get head() { return now.head; },
    get text() { return JSON.stringify(now.snapshot); },
    reload, revisions, recorded, submit,
    find,
    preview: (intent) => plan(now.snapshot, intent, env()),
    /* 标识取自用户看着的那一版，连点两下删除或撤销，也只算一次 */
    remove: (family, id, seen = seenNow(family, id), leg = '') => submit({ kind: 'remove', family, id, ...(leg ? { leg } : {}), ...(seen ? { seen } : {}) }, { op: removal(family, leg ? `${id}_${leg}` : id, seen) }),
    seen: seenNow,
    payout: (id) => rawOf(now.snapshot, id),
    undo: (id) => submit({ kind: 'undo', id }, { op: `undo_${id}` }),
    canUndo: (id) => { const item = revisions().find((one) => one.id === id); return canUndo(revisions(), item) && (item.family !== 'yearlyManual' || yearlyUndoable(now.snapshot, item)); },
    undoOf: (item) => undoOf(revisions(), item),
    isUndone: (item) => isUndone(revisions(), item),
    supported: LEDGER_VERSION
  };
}
