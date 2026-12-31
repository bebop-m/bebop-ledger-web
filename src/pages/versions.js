/* 要换上的那一份，和现在的账差多少（H1）。导入和恢复共用。只在确实是同一本账的先后版本时说 */
import { html } from '../ui/html.js';
import { kv } from '../ui/components.js';
import { gapBetween } from '../commands/begin.js';

export function gaps(current, next) {
  const gap = gapBetween(current, next);
  if (!gap) return '';
  const { more, less, changed, balances } = gap;
  if (!more && !less && !changed) return balances ? kv('和现在相比', '只有余额不同') : kv('和现在相比', '记录相同');
  return html`${less ? kv('现在有，这份没有', `${less} 笔`) : ''}${more ? kv('这份有，现在没有', `${more} 笔`) : ''}${changed ? kv('两边内容不同', `${changed} 笔`) : ''}`;
}
