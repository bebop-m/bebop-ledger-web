/* 图标路径取自定稿，24×24，描边 1.8 */
import { html, trusted } from './html.js';

const PATHS = {
  eye: '<path d="M2 12Q12 -4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3.1"/>',
  off: '<path d="M3 3l18 18M9 5.1Q16 3 22 12l-2.6 3.4M5.5 7.5 2 12q7 11 16 5M10 10a3 3 0 0 0 4 4"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  home: '<path d="M3.5 10 12 3l8.5 7v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM9 16h6"/>',
  pie: '<path d="M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  div: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M8 15h2m4 0h2"/>',
  hist: '<path d="M3 6v5h5M3.2 10a9 9 0 1 1 1.5 7M12 7v5l3 2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  cash: '<path d="M3 8h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2l12-2v5M21 12h-5a2 2 0 0 0 0 4h5"/>',
  incoming: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  sell: '<path d="M5 19 19 5M6 5h13v13"/>',
  buy: '<path d="M19 5 5 19M5 6v13h13"/>',
  moon: '<path d="M20.5 14.5A9 9 0 0 1 9.5 3.4a9 9 0 1 0 11 11.1Z"/>',
  find: '<circle cx="10.5" cy="10.5" r="7.2"/><path d="m16 16 5 5"/>',
  receipt: '<path d="M5 3h14v18l-3.5-2L12 21l-3.5-2L5 21ZM9 8h6M9 12h5"/>',
  line: '<path d="M3 3v17h18M6 14l5-5 4 3 6-7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.2"/>',
  wallet: '<rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 10h18m-13 5h3"/>',
  filter: '<path d="M3 5h18M6 12h12M10 19h4"/>',
  report: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 16v-4m4 4V8m4 8v-6"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l1 3 2 1 3-.5 2 3.5-2 2v2l2 2-2 3.5-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5L2 15l2-2v-2L2 9l2-3.5L7 6l2-1Z"/>',
  stack: '<path d="M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5"/>',
  check: '<path d="m4 13 5 5L20 6"/>',
  export: '<path d="M5 11H3v10h18V11h-2M12 15V2m-5 5 5-5 5 5"/>',
  cloud: '<path d="M7 19a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 10.1 4.5 4.5 0 0 1 17.5 19Z"/><path d="m9.5 14 2 2 3.5-3.5"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  book: '<path d="M6 3h14v18H6c-4 0-4-5 0-5h14M3 18V6q0-3 3-3M8 8h7"/>'
};

export const icon = (name, size = 20) => html`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${trusted(PATHS[name])}</svg>`;

export const logo = trusted('<svg class="logo" width="24" height="24" viewBox="0 0 24 24" fill="var(--blue)" aria-hidden="true"><path d="M2 5a3 3 0 0 1 3-3h10a6 6 0 0 1 3.6 10.8 5 5 0 0 1-2 9.2H5a3 3 0 0 1-3-3Z"/><path d="M7 8h8M7 12h5M7 16h9" stroke="var(--base)" stroke-width="2.1" stroke-linecap="round"/></svg>');
