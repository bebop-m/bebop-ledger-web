/* 交换快照（E1）：导出成文件、从文件读回。
   新文件把整份账本放在 ledger 里，外面带格式号和校验和。旧版程序只认 holdings 在最外层的文件，
   打开它会直接拒绝，不会丢着字段导入。旧版导出的文件和更早的写法仍能读。 */
import { inspectLedger } from './ledger-inspect.js';
import { LEDGER_VERSION, checksum, isRecord, unsafePath, upgradeSnapshot, versionState } from './snapshot.js';

export const EXCHANGE_TYPE = 'bebop-ledger-exchange';
export const EXCHANGE_FORMAT = 1;

export function writeExchange(snapshot, { now = () => new Date() } = {}) {
  const unsafe = unsafePath(snapshot);
  if (unsafe) throw new Error(`账本里有不能保存的内容：${unsafe}`);
  if (versionState(snapshot) !== 'ok') throw new Error('不是可以导出的账本');
  return JSON.stringify({ type: EXCHANGE_TYPE, format: EXCHANGE_FORMAT, exportedAt: now().toISOString(), checksum: checksum(JSON.stringify(snapshot)), ledger: snapshot });
}

/* 是不是新格式的文件。旧格式照原来的路读 */
export function isExchange(text) {
  try { return JSON.parse(String(text).replace(/^\uFEFF/, ''))?.type === EXCHANGE_TYPE; } catch { return false; }
}

const refuse = (status) => ({ status, snapshot: null });

/* status：ok、damaged、future。只有 ok 带账本 */
export function readExchange(text) {
  let payload;
  try { payload = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { return refuse('damaged'); }
  if (!isRecord(payload)) return refuse('damaged');
  if (payload.type === EXCHANGE_TYPE) {
    if (!Number.isInteger(payload.format) || payload.format < 1) return refuse('damaged');
    if (payload.format > EXCHANGE_FORMAT) return refuse('future');
    if (!isRecord(payload.ledger) || checksum(JSON.stringify(payload.ledger)) !== payload.checksum) return refuse('damaged');
    const state = versionState(payload.ledger);
    return state === 'ok' && inspectLedger(JSON.stringify(payload.ledger), { supported: LEDGER_VERSION }).status === 'ok' ? { status: 'ok', snapshot: payload.ledger } : refuse(state === 'future' ? state : 'damaged');
  }

  // 旧写法：账本包在 state 里，或持仓叫 positions
  let source = payload;
  if (isRecord(payload.state)) { const { state, ...around } = payload; source = Object.keys(around).length ? { ...state, legacyWrapper: around } : state; }
  if (!Array.isArray(source.holdings) && Array.isArray(source.positions)) { const { positions, ...rest } = source; source = { ...rest, holdings: positions }; }
  const inspection = inspectLedger(JSON.stringify(source));
  if (inspection.status !== 'ok') return refuse(inspection.status === 'future' ? 'future' : 'damaged');
  // effectiveQuantity 是旧版导出时现算给外部看的当前持股，留着会过期，也不能当成期初股数
  const holdings = source.holdings.map((item) => { if (!isRecord(item) || !('effectiveQuantity' in item)) return item; const { effectiveQuantity, ...rest } = item; return rest; });
  return { status: 'ok', snapshot: upgradeSnapshot({ ...source, holdings }) };
}
