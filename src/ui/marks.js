/* 公司标识。图形取自定稿，是示意图形，不是各公司的正式商标。
   没有收录的公司用名称首字，不猜图形。A 股和港股是同一家公司的，用同一个。 */
import { html, trusted } from './html.js';

const STAMPS = [
  ['#1573d4', '<path d="M0 18Q8 9 16 16T32 14M0 23Q8 14 16 21T32 19" stroke="white" fill="none" stroke-width="2.2"/><circle cx="19" cy="9" r="3"/>'],
  ['#d92939', '<path d="m4 13 12-7 12 7-4 2-8-5-8 5zM7 15l4-2v7l3 2V12h4v10l3-2v-7l4 2v7l-9 5-9-5z"/>'],
  ['#159c91', '<path d="m6 11 10-6 10 6-10 6-10-6Zm0 5 10 6 10-6m-20 5 10 6 10-6" fill="none" stroke="white" stroke-width="2.6"/>'],
  ['#009ee0', '<ellipse cx="16" cy="16" rx="12" ry="7.5" transform="rotate(-22 16 16)" stroke="white" fill="none" stroke-width="2"/><path d="M6 16h20v2H6Z"/>'],
  ['#1e51ac', '<path d="M4 18q6-6 12-1t12-2v4q-6 5-12 2T4 22zM13 13V5h3v8Zm6 1V7h3v7Z"/><circle cx="8" cy="12" r="3" fill="#ffb327"/>'],
  ['#344da0', '<path d="M16 4 4 16l12 12 12-12zM9 16l7-7 7 7-7 7z" fill-rule="evenodd"/><circle cx="16" cy="16" r="3"/>'],
  ['#227f61', '<path d="M5 7h22l-4 4H9zM10 13h12v4h-4v6h5v3H9v-3h5v-6h-4Z"/>'],
  ['#e45442', '<path d="M4 11h24v10H4z"/><path d="M8 13h3l3 6h-3zm8 0h3l3 6h-3z" fill="#e45442"/>']
];
const OWNERS = [['600900.SH'], ['600036.SH', '03968.HK'], ['600941.SH', '00941.HK'], ['000333.SZ', '00300.HK'], ['600938.SH', '00883.HK'], ['601166.SH'], ['601006.SH'], ['000895.SZ']];
const INDEX = new Map(OWNERS.flatMap((symbols, index) => symbols.map((symbol) => [symbol, index])));

export function mark(symbol, name) {
  if (!INDEX.has(symbol)) return html`<span class="sym letter" aria-hidden="true">${[...String(name)][0] || '·'}</span>`;
  const [color, path] = STAMPS[INDEX.get(symbol)];
  return html`<span class="sym"><svg viewBox="0 0 32 32" fill="white" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="${color}"/>${trusted(path)}</svg></span>`;
}
