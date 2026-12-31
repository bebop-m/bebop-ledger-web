/* 这台设备上的偏好和上次取到的公开数据（G1）。和账本分开放：不进快照、不进备份，清掉试记也还在。
   存不进去时照常使用，只是下次打开要重新选、重新取。 */
const TABLE = 'records';

export function createPrefs({ backend }) {
  const kept = new Map();
  let queue = Promise.resolve();
  return {
    async open() {
      try {
        const [keys, all] = await backend.run('readonly', async (tx) => [await tx.keys(TABLE), await tx.all(TABLE)]);
        keys.forEach((key, index) => kept.set(key, all[index]));
      } catch { /* 读不出来就用默认值 */ }
    },
    get: (key) => kept.get(key) ?? null,
    set(key, value) {
      kept.set(key, value);
      queue = queue.then(() => backend.run('readwrite', (tx) => tx.put(TABLE, key, value))).catch(() => {});
      return queue;
    },
    idle: () => queue
  };
}
