/* 账本副本放在哪里。两种实现，同一套接口：run(mode, work) 是一次事务，work 里的改动要么全部生效，要么都没发生。
   两张表：records 放账本全文，commits 记哪几份已经写成。
   用 IndexedDB 而不用 localStorage：后者在 iPhone 上总共 5 MB，真实账本放几份就满；它也没有事务。 */
export const DATABASE = 'bebop-ledger-v3';
const STORES = ['records', 'commits'];

const settled = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

export function createIndexedDbBackend({ indexedDB = window.indexedDB, name = DATABASE } = {}) {
  let opening = null;
  const forget = () => { opening = null; };
  const connect = () => {
    opening ||= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => STORES.forEach((store) => request.result.createObjectStore(store));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = forget;
        db.onversionchange = () => { db.close(); forget(); };
        resolve(db);
      };
    });
    opening.catch(forget);
    return opening;
  };
  // 手机把页面放到后台久了，连接会失效。事务还没开始，重连一次是安全的
  async function begin(mode) {
    const start = async () => (await connect()).transaction(STORES, mode, { durability: 'strict' });
    try { return await start(); } catch (error) { if (error?.name === 'VersionError') throw error; forget(); return start(); }
  }

  return {
    async run(mode, work) {
      const transaction = await begin(mode);
      const done = new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onabort = () => reject(transaction.error || new Error('写入没有完成')); });
      done.catch(() => {});
      const table = (store) => transaction.objectStore(store);
      try {
        const result = await work({
          get: (store, key) => settled(table(store).get(key)), keys: (store) => settled(table(store).getAllKeys()), all: (store) => settled(table(store).getAll()),
          put: (store, key, value) => settled(table(store).put(value, key)), remove: (store, key) => settled(table(store).delete(key))
        });
        await done;
        return result;
      } catch (error) {
        try { transaction.abort(); } catch { /* 已经结束 */ }
        await done.catch(() => {});
        throw transaction.error?.name === 'QuotaExceededError' ? transaction.error : error;
      }
    }
  };
}

/* 内存实现：隔离预览和测试用。事务排队执行，抛错就整个作废 */
export function createMemoryBackend() {
  let data = { records: new Map(), commits: new Map() };
  let queue = Promise.resolve();
  return {
    run(mode, work) {
      const turn = queue.then(async () => {
        const draft = { records: new Map(data.records), commits: new Map(data.commits) };
        const result = await work({
          get: async (store, key) => structuredClone(draft[store].get(key)), keys: async (store) => [...draft[store].keys()], all: async (store) => structuredClone([...draft[store].values()]),
          put: async (store, key, value) => { if (mode !== 'readwrite') throw new Error('只读事务'); draft[store].set(key, structuredClone(value)); },
          remove: async (store, key) => { if (mode !== 'readwrite') throw new Error('只读事务'); draft[store].delete(key); }
        });
        if (mode === 'readwrite') data = draft;
        return result;
      });
      queue = turn.catch(() => {});
      return turn;
    }
  };
}
