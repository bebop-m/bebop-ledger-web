/* 同步测试共用的：一片假的云、几台设备。每台有自己的库、时钟和网络 */
import assert from 'node:assert/strict';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
globalThis.localStorage ||= { getItem: () => null, setItem: () => {}, removeItem() {} };
export const { blankSnapshot } = await import('../../src/storage/snapshot.js');
export const { createLedgerStore } = await import('../../src/storage/ledger-store.js');
export const { createMemoryBackend } = await import('../../src/storage/backends.js');
export const { readExchange, writeExchange } = await import('../../src/storage/exchange.js');
export const { PRIVATE_LEDGER_API, RemoteError, createLocalList, createLocalRemote, createOldLedger, createPrivateRemote, createPublicList } = await import('../../src/storage/remote.js');
export const { createSync, createSyncNotes } = await import('../../src/commands/sync.js');
export const { mergeBooks, sameContent } = await import('../../src/commands/merge.js');
export const { differences } = await import('../../src/storage/compare.js');
export const { createLedger, newOperation } = await import('../../src/commands/ledger.js');
export const { previewOf } = await import('../../src/selectors/read-model.js');
export const { GITHUB_PRIVATE_PORTFOLIO_CONTENTS_API, GITHUB_WATCHLIST_CONTENTS_API } = await import('../../src/constants.js');

export const sample = (id) => SAMPLES.find((item) => item.id === id);
export const [NORMAL, DAY] = [sampleRaw(sample('normal')), sample('normal').today.slice(0, 10)];
export const { market } = sample('normal');
export const START = JSON.parse(NORMAL).currentCashCny;
export const edited = (snapshot, change) => { const next = structuredClone(snapshot); change(next); return next; };
export const near = (left, right, name) => assert.ok(Math.abs(left - right) < 0.005, `${name || ''} ${left} ≠ ${right}`);

/* 一片云，几台设备。每台有自己的库、自己的时钟和网络 */
export function sky() { const backend = createMemoryBackend(); return { backend, text: () => backend.run('readonly', async (tx) => (await tx.get('records', 'ledger'))?.text || ''), put: (text) => backend.run('readwrite', async (tx) => { const old = await tx.get('records', 'ledger'); await tx.put('records', 'ledger', { version: `${Number.parseInt(old?.version || '0', 10) + 1}-x`, text }); }) }; }
export async function device(cloud, { raw = NORMAL, minutes = 0, remote = null, earlier } = {}) {
  const at = { market, now: new Date(`${DAY}T10:00:00`).getTime() + minutes * 60000, raw, online: true, writes: 0 };
  const tick = () => new Date(at.now += 1000);
  const store = createLedgerStore({ backend: at.backend = createMemoryBackend(), readLegacy: () => at.raw, now: tick, blank: blankSnapshot(`lg_${newOperation()}`) });
  const env = () => { const now = tick(); return { market: at.market, today: now, now: now.getTime() }; };
  const ledger = createLedger({ store, env, pause: async () => {} }); await ledger.open();
  const real = remote || createLocalRemote({ backend: cloud.backend, online: () => at.online });
  const wire = { read: () => real.read(), write: async (...rest) => { at.writes += 1; await at.before?.(); const version = await real.write(...rest); if (at.lose) { at.lose = false; throw new RemoteError('offline'); } return version; } };
  const notes = createSyncNotes({ backend: createMemoryBackend() });
  const sync = createSync({ ledger, remote: wire, earlier, notes, env, online: () => at.online, now: tick, later: () => 0, cancel: () => {} });
  const submit = async (intent) => { const answer = await ledger.submit(intent, { op: newOperation() }); assert.ok(answer.ok, JSON.stringify(answer)); return answer.revision; };
  return {
    at, store, ledger, sync, notes, submit, book: () => ledger.snapshot,
    cash: () => ledger.snapshot.currentCashCny, view: () => previewOf(ledger.snapshot, { market, today: new Date(at.now) }),
    deposit: (amountCny, more = {}) => submit({ kind: 'cash', values: { date: DAY, type: 'deposit', amountCny: String(amountCny), note: '', ...more } }),
    trade: (values) => submit({ kind: 'trade', values: { date: DAY, symbol: '600900.SH', side: 'buy', shares: '100', price: '20', currency: 'CNY', feeCny: '0', bucket: 'core', note: '', ...values } }),
    revise: (kind, id, values) => submit({ kind, id, values })
  };
}
export async function pair(options) { const cloud = sky(); const [one, two] = [await device(cloud, options), await device(cloud, { ...options, minutes: 30 })]; assert.equal((await one.sync.enable()).phase, 'synced'); assert.equal((await two.sync.enable()).phase, 'synced'); return { cloud, one, two }; }
export const check = async (item, phase = 'synced') => { const status = await item.sync.check(); assert.equal(status.phase, phase, JSON.stringify({ ...status, theirs: undefined })); return status; };
export const equal = (one, two, name) => assert.ok(sameContent(one.book(), two.book()), name || '两台设备的账不一样');
export const lastOf = (item, family) => item.book()[family][0];
