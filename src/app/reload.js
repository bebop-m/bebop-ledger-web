/* 手动更新（K2b）。数据详情里点“更新”、总览和持仓页下拉，都走这里，和自动更新共用同一个请求。
   结果只看持有的那几只：别的证券有了新价，不算我的持仓更新了；没取到的写明沿用哪一刻的。 */
import { outcomeOf } from '../selectors/quotes.js';
import { TAP_MS } from './live-quotes.js';

const QUICK_MS = 500; // 报价已经有了结果，别的只再等一小会儿
const LONG_MS = 6000;

/* held 给出现在持有的证券，market 是账本正在用的那份行情 */
export function createReload({ feeds, quotes, held, now = () => Date.now(), win = window }) {
  let last = null;
  const within = (work, ms) => new Promise((resolve) => { const timer = win.setTimeout(() => resolve('late'), ms); work.then((answer) => { win.clearTimeout(timer); resolve(answer); }); });
  return async function reload() {
    // 刚更新完又来一次，不再取，照上次的结果说
    if (last && Math.abs(now() - last.at) < TAP_MS) return last.answer.status === 'updated' ? { status: 'same', left: [] } : { ...last.answer, moved: false };
    const before = quotes.market(); const files = Object.fromEntries(Object.keys(feeds.got).map((key) => [key, feeds.loadOne(key)]));
    const direct = await quotes.reload();
    const file = await within(files.market, ['updated', 'same'].includes(direct) ? QUICK_MS : LONG_MS);
    let answer = outcomeOf({ held: held(), before, after: quotes.market(), waiting: direct === 'off' ? null : quotes.waiting(), file });
    if (answer.status === 'same') {
      const others = await within(Promise.all([files.reports, files.fundamentals]), QUICK_MS);
      if (others !== 'late') answer = others.includes('updated') ? { ...answer, status: 'updated' } : others.includes('failed') ? { ...answer, status: 'others' } : answer;
    }
    last = { at: now(), answer };
    return answer;
  };
}
