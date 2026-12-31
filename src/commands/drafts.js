/* 没记完的内容（E2）。边填边存，刷新、意外关闭后再打开还在。
   只存用户动过的几项。没动过的日期、价格、汇率到时候重新取，隔一天打开不会还是昨天的。
   每份草稿带着操作标识。存账成功但没来得及清掉草稿时，凭它认出这笔已经记过。
   一份草稿占一格，同一种表单可以同时有几份。保存、清理只动自己那一格；
   那一格已经被别的标签页改过时，另占一格，两边填的都留着。
   草稿跟着账本走（G3）：换了一份账，原来那份没记完的不会拿到新账里来，换回去还在。 */
import { newOperation } from './ledger.js';

const TABLE = 'records';
const facts = (draft) => JSON.stringify([draft.op, draft.seen ?? null, Object.entries(draft.values).sort()]);

/* book 给出现在是哪一份账。打开旧版账本得来的都给空 */
export function createDrafts({ backend, book = () => '' }) {
  // 按存下的先后排，最后一份最新。form 是哪种表单，cell 是存在哪一格（place）和自己上次写的记号（stamp）
  const kept = new Map();
  let queue = Promise.resolve();
  let durable = true;
  let turn = 0; // 存下的先后。取当时的时间，但总比见过的大，设备时间拨回去也不乱
  const write = (work) => { queue = queue.then(() => backend.run('readwrite', work)).catch(() => { durable = false; }); return queue; };
  const here = (entry) => (entry.draft.book || '') === book();
  const newest = (form) => [...kept.values()].filter((entry) => entry.form === form && here(entry)).at(-1) || null;

  return {
    async open() {
      try {
        const [keys, all] = await backend.run('readonly', async (tx) => [await tx.keys(TABLE), await tx.all(TABLE)]);
        keys.map((key, index) => ({ key, item: all[index] })).filter(({ item }) => item?.op && item.values).sort((left, right) => (left.item.turn || 0) - (right.item.turn || 0))
          .forEach(({ key, item: { form = key, stamp, turn: at = 0, ...draft } }) => { turn = Math.max(turn, at); kept.set(key, { form, cell: { place: key, stamp }, draft: { ...draft, slot: key } }); });
      } catch { durable = false; }
    },
    get durable() { return durable; },
    get: (form) => newest(form)?.draft || null,
    keys: () => [...new Set([...kept.values()].filter(here).map((entry) => entry.form))],
    /* 开始填写。有没记完的就接着填，标识不变 */
    start(form) { return newest(form)?.draft || { slot: newOperation(), op: newOperation(), values: {} }; },
    /* 存下这一份。换了表单（买入换成卖出）也还是这一份 */
    save(form, draft) {
      draft.slot ||= newOperation();
      if (draft.book === undefined && book()) draft.book = book();
      const own = structuredClone(draft);
      const past = kept.get(own.slot);
      // 没有新内容就不写，免得盖掉别的标签页刚在这一格里填的
      if (past && !past.failed && past.form === form && facts(past.draft) === facts(own)) return queue;
      const entry = { form, cell: past?.cell || { place: own.slot }, draft: own };
      kept.delete(own.slot); kept.set(own.slot, entry);
      turn = Math.max(Date.now(), turn + 1);
      const at = turn;
      queue = queue.then(() => backend.run('readwrite', async (tx) => {
        const there = await tx.get(TABLE, entry.cell.place);
        const place = there && there.stamp !== entry.cell.stamp ? newOperation() : entry.cell.place;
        const stamp = newOperation();
        const { slot, ...content } = own;
        await tx.put(TABLE, place, { ...content, form, stamp, turn: at });
        return { place, stamp };
      })).then((done) => { Object.assign(entry.cell, done); }).catch(() => { entry.failed = true; durable = false; });
      return queue;
    },
    /* 清掉这一份：账已经记好，或用户不要了。别的标签页留着同一份、内容也相同的一并清掉，内容不同的不动 */
    clear(form, draft = newest(form)?.draft) {
      const entry = draft && kept.get(draft.slot);
      if (!entry) return queue;
      kept.delete(draft.slot);
      return write(async (tx) => {
        const [keys, all] = [await tx.keys(TABLE), await tx.all(TABLE)];
        for (const [index, key] of keys.entries()) {
          const item = all[index];
          if ((key === entry.cell.place && item?.stamp === entry.cell.stamp) || (item?.values && facts(item) === facts(entry.draft))) await tx.remove(TABLE, key);
        }
      });
    },
    /* 从空白开始。别的没记完的先不拿出来，下次打开还在 */
    fresh(form, draft) { const cleared = this.clear(form, draft); [...kept].forEach(([slot, entry]) => { if (entry.form === form && here(entry)) kept.delete(slot); }); return cleared; },
    idle: () => queue
  };
}
