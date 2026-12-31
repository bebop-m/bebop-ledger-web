/* 切换测试共用的：两台旧设备各自没上传的改动，和云端多出来的一次后台结算。只用合成账本 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES, sampleRaw } from '../fixtures/v3/samples.mjs';

const sample = SAMPLES.find((item) => item.id === 'normal'); const NORMAL = sampleRaw(sample); const DAY = sample.today.slice(0, 10); const { market } = sample;
const SETTLE = fileURLToPath(new URL('../../scripts/settle_private_portfolio.py', import.meta.url));
const edited = (snapshot, change) => { const next = structuredClone(snapshot); change(next); return next; };
export const at = (hour) => `${DAY}T${hour}:00:00.000Z`;
const before = (count) => new Date(Date.parse(`${DAY}T12:00:00Z`) - count * 86400000).toISOString().slice(0, 10);
const TRADE = JSON.parse(NORMAL).trades[0]; export const NIGHT = before(1);
/* 两台设备都还没有昨晚那次结算 */
export const base = edited(JSON.parse(NORMAL), (book) => { book.dailySnapshots = book.dailySnapshots.filter((item) => item.date < NIGHT); });
/* 旧版里记一笔：时间、现金标记和余额都照旧版的写法 */
export const deposit = (id, amountCny, hour) => (book) => { book.cashFlows = [{ id, date: DAY, type: 'deposit', amountCny, note: id, cashTrackedCny: amountCny, createdAt: at(hour), updatedAt: at(hour) }, ...book.cashFlows]; book.currentCashCny += amountCny; };
export const buy = (id, symbol, shares, price, hour) => (book) => { book.trades = [{ ...TRADE, id, date: DAY, symbol, side: 'buy', shares, price, currency: 'CNY', fxRate: 1, feeCny: 0, note: id, cashTrackedCny: -shares * price, createdAt: at(hour), updatedAt: at(hour) }, ...book.trades]; book.currentCashCny -= shares * price; if (!book.holdings.some((item) => item.symbol === symbol)) { book.holdings = [...book.holdings, { ...book.holdings[0], localId: book.nextId, symbol, quantity: 0, createdAt: at(hour), updatedAt: at(hour) }]; book.nextId += 1; } };
/* 没写现金标记的，照余额那天算：都在那天以后，全额算进去了 */
export const inCash = (item) => item.cashTrackedCny ?? item.amountCny;
export const dropFlow = (id) => (book) => { const found = book.cashFlows.find((item) => item.id === id); book.cashFlows = book.cashFlows.filter((item) => item !== found); book.currentCashCny -= inCash(found); book.recordTombstones = { ...book.recordTombstones, cashFlowIds: [...(book.recordTombstones?.cashFlowIds || []), id] }; };
export const oldOf = (...changes) => JSON.stringify(edited(base, (book) => changes.forEach((change) => change(book))));
/* 旧的 Python 结算真的跑一遍 */
export function settled(text, day) { const dir = mkdtempSync(join(tmpdir(), 'bebop-switch-')); try { const [from, to, feed] = ['a', 'b', 'm'].map((name) => join(dir, `${name}.json`)); writeFileSync(from, text); writeFileSync(feed, JSON.stringify(market)); execFileSync('python', [SETTLE, '--portfolio', from, '--output', to, '--market', feed, '--today', day], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }); return readFileSync(to, 'utf8'); } finally { rmSync(dir, { recursive: true, force: true }); } }
