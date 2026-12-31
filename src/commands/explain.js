/* AI 解释（J5）。它只读，没有记账和交易的入口，也不参与判断：有没有越线在本机已经算好了。
   交出去的只有下面这几项数，不含公司名和代码、金额、股数、备注、理由和判断的原话，也不含账本身份。
   回来的话只当文字：太长的、带着我们没给过的数字的都不用，免得编出数来。取不到就没有解释，别的照常。
   现在只有本机的模拟服务。换成真实服务要另外授权，那时仍走这一个出口。 */
const TIMEOUT_MS = 12000;
const MAX_LENGTH = 240;
const tenth = (value) => Math.round(value * 1000) / 10;
const daysTo = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

/* 给出去的全部内容。没列在这里的种类不问 */
export function digestOf(event) {
  if (event.kind === 'stock' || event.kind === 'income') return { kind: event.kind, share: tenth(event.share), limit: event.rule.limit };
  if (event.kind === 'ifput') return { kind: event.kind, before: tenth(event.from), share: tenth(event.share), limit: event.rule.limit };
  if (event.kind === 'contracts') return { kind: event.kind, count: event.near.reduce((total, item) => total + item.left, 0), ...(event.near.length ? { days: daysTo(event.on, event.near[0].expiry) } : {}), short: event.gapCny > 0 };
  if (event.kind === 'cash' || event.kind === 'ifcash') return { kind: event.kind, under: tenth(event.overCny / event.rule.limit) };
  return null;
}
const numbersIn = (text) => (String(text).match(/\d+(?:\.\d+)?/g) || []).map(Number);
export function acceptable(text, digest) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_LENGTH) return false;
  const given = new Set(Object.values(digest).filter((value) => typeof value === 'number'));
  return numbersIn(text).every((value) => given.has(value));
}

export function createExplainer({ service, wait = (work, ms) => setTimeout(work, ms) }) {
  let running = new Map();
  const keyOf = (event) => { const digest = digestOf(event); return digest ? JSON.stringify(digest) : ''; };
  async function run(digest, control) {
    let timer = 0;
    const stopped = new Promise((resolve) => { control.signal.addEventListener('abort', () => resolve(''), { once: true }); timer = wait(() => control.abort(), TIMEOUT_MS); });
    try {
      const text = await Promise.race([service.explain({ ...digest }, { signal: control.signal }), stopped]);
      return !control.signal.aborted && acceptable(text, digest) ? text.trim() : '';
    } catch { return ''; } finally { clearTimeout(timer); }
  }
  return {
    sample: service.sample === true, keyOf,
    /* 同一件事正在问，就等那一次 */
    ask(event) {
      const digest = digestOf(event); if (!digest) return Promise.resolve('');
      const key = JSON.stringify(digest); const held = running.get(key); if (held) return held.answer;
      const own = running; const control = new AbortController(); const answer = run(digest, control).finally(() => own.delete(key));
      own.set(key, { control, answer }); return answer;
    },
    stop() { const list = [...running.values()]; running = new Map(); list.forEach(({ control }) => control.abort()); }
  };
}

/* 本机模拟的服务：不联网，按给它的几项数套几句话，用来走通授权、取不到和收回授权 */
export function createSampleService({ online = () => true } = {}) {
  const SAY = {
    stock: ({ share, limit }) => `这只股票占净资产 ${share}%，你给单只设的上限是 ${limit}%。占比会随股价和总资产一起变，不一定是因为又买了。`,
    income: ({ share, limit }) => `打工仓合起来占净资产 ${share}%，上限是 ${limit}%。这里是几只加在一起算的。`,
    ifput: ({ before, share, limit }) => `现在占 ${before}%。Put 都接货的话会到 ${share}%，超过你设的 ${limit}%。没有被行权就不会变。`,
    contracts: ({ count, days, short }) => `${count ? `有 ${count} 张快到期，最近的还有 ${days} 天。` : ''}${short ? '全部接货的话，账上现金不够付。实际要付多少，看有几张被行权。' : '到期不等于被行权，以券商的结果为准。'}`,
    cash: ({ under }) => `现金比你设的底线少 ${under}%。`,
    ifcash: ({ under }) => `现在的现金在底线以上。Put 都接货的话，会比底线少 ${under}%。`
  };
  return { sample: true, async explain(digest) { if (!online()) throw new Error('offline'); return SAY[digest.kind](digest); } };
}
