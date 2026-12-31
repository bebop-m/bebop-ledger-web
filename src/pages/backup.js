/* 导入与备份（H1，定稿第 18 组）。
   这台设备上自动留着几份，点一份看清楚再恢复；也能存成文件带走。恢复是一步，换下来的那份照样留着，随时换回。
   留哪几份、怎么恢复在 src/storage/ledger-store.js，两份差在哪里在 src/storage/compare.js。 */
import { html } from '../ui/html.js';
import { datedLabel, localTime } from '../ui/format.js';
import { block, empty, hint, inset, primary, row, symbolIcon, tabs } from '../ui/components.js';
import { untouched } from '../commands/begin.js';
import { previewOf } from '../selectors/read-model.js';
import { failureText, revisionName } from './forms.js';
import { away, balances, connectImport, importing } from './setup.js';
import { gaps } from './versions.js';

const TABS = ['导入', '备份', '恢复'];
const [IMPORT, KEEP, BACK] = [0, 1, 2];
const tabOf = (ui) => ui.tab ?? KEEP;
const WHY = { origin: '最初收进来的账本', replaced: '更换前自动保留', cloud: '同步时云端的那份', synced: '同步前自动保留' };

const whenOf = (savedAt, today) => {
  const { date, time } = localTime(savedAt);
  const yesterday = new Date(`${today}T12:00:00`); yesterday.setDate(yesterday.getDate() - 1);
  return `${date === today ? '今天' : date === localTime(yesterday).date ? '昨天' : datedLabel(date, today)} ${time}`;
};
/* 几份挨得很近时，靠记完哪一笔来分。不写金额 */
const noteOf = (item, { ledger, nameOf }) => `${WHY[item.why] || '自动保留'}${item.last && item.why !== 'origin' ? ` · ${revisionName(item.last, nameOf)}之后` : ''}${item.book && item.book !== ledger.id ? ' · 另一份账本' : ''}`;

function keeping(context) {
  const { view, ui, ledger } = context;
  const list = ui.copies;
  const save = untouched(ledger.snapshot) ? '' : html`<div class="formNote" role="alert"></div><div class="adopt">${primary('存一份备份文件', 'form:export')}</div>${hint('文件包含全部持仓、流水、股息凭据、现金和历史快照，不含同步凭据。', 'plain')}`;
  return html`${block('可恢复副本', html`${!list ? '' : list.length ? list.map((item) => row({ action: `form:copy:${item.revision}`, lead: symbolIcon('hist'), title: whenOf(item.savedAt, view.today), note: noteOf(item, context) })) : hint('还没有副本。记下第一笔以后，会自动留在这台设备上。', 'plain')}${save}`)}`;
}

function restoring(context) {
  const { view: { today }, f, ui, ledger } = context;
  if (!ui.copies || (ui.copies.length && !ui.chosen)) return '';
  if (!ui.copies.length) return empty('还没有副本', '记下第一笔以后，会自动留在这台设备上。', 'hist');
  if (!ui.chosen.snapshot) return empty('这份副本读不出来', '现在的账本没有变，换一份试试。', 'hist', ['查看其他副本', `ui:tab:${KEEP}`]);
  const { item, snapshot, view } = ui.chosen;
  return html`${block(whenOf(item.savedAt, today), html`${balances(snapshot, view, f, today)}${gaps(ledger.snapshot, snapshot)}
    ${hint('现在的账本会另外留一份，随时能换回来。', 'plain')}<div class="formNote" role="alert"></div><div class="adopt">${primary('恢复这一份', 'form:restore')}</div>
    ${row({ action: `ui:tab:${KEEP}`, lead: symbolIcon('hist'), title: '看看其他副本' })}`, { side: WHY[item.why] || '自动保留' })}`;
}

export function backup(context) {
  if (context.demo) return away();
  const tab = tabOf(context.ui);
  return html`${tabs('tab', TABS, tab)}${tab === IMPORT ? importing(context) : tab === KEEP ? keeping(context) : restoring(context)}`;
}

/* 有系统分享面板、又收这种文件的（iPhone），交给它选存到哪里；别的直接下载。返回 false 是用户自己取消 */
async function handOver(text, name) {
  const file = new File([text], name, { type: 'application/json' });
  if (matchMedia('(pointer: coarse)').matches && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch (error) { if (error?.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

export function connectBackup(main, tools) {
  const { ui, ledger, demo } = tools.getContext();
  if (demo) return { refresh: tools.redraw, act() {}, stop() {} };
  let stopped = false; let busy = false;
  /* 重画以后，键盘和读屏还停在刚才按的那个按钮上 */
  const redraw = () => {
    const name = main.contains(document.activeElement) ? document.activeElement.closest('[data-a]')?.dataset.a : '';
    tools.redraw();
    if (name) main.querySelector(`[data-a="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
  };
  const inner = tabOf(ui) === IMPORT ? connectImport(main, tools) : null;
  const say = (text) => { const note = main.querySelector('.formNote'); if (note && !stopped) note.innerHTML = hint(text); else tools.notice(text); };

  /* 列出副本，取出要看的那一份。账本又存过一次，就重新列 */
  async function load() {
    const { head } = ledger;
    if (ui.at !== head) {
      const copies = await ledger.copies().catch(() => null);
      if (stopped) return;
      if (!copies) { tools.notice('副本暂时没有读出来，稍后再打开一次'); return; }
      Object.assign(ui, { at: head, copies });
      if (!copies.some((item) => item.revision === ui.chosen?.item.revision)) delete ui.chosen;
    } else if (tabOf(ui) !== BACK || ui.chosen || !ui.copies.length) return;
    if (tabOf(ui) === BACK && !ui.chosen && ui.copies.length) {
      const item = ui.copies.find(({ revision }) => revision === ui.copy) || ui.copies[0];
      const snapshot = await ledger.copy(item.revision).catch(() => null);
      if (stopped) return;
      ui.chosen = { item, snapshot, view: snapshot && previewOf(snapshot, tools.getContext().feeds()) };
    }
    redraw();
  }
  if (!inner) void load();

  return {
    // 换标签、行情晚到、账本又存过，都从这里重画
    refresh() {
      if (busy) return;
      if (inner && tabOf(ui) === IMPORT) { inner.refresh(); return; }
      if (ui.chosen?.snapshot) ui.chosen.view = previewOf(ui.chosen.snapshot, tools.getContext().feeds());
      redraw();
    },
    async act(name, value) {
      if (inner) { await inner.act(name, value); return; }
      if (busy) return;
      if (name === 'copy') { ui.copy = Number(value); ui.tab = BACK; delete ui.chosen; tools.redraw(); window.scrollTo(0, 0); return; }
      const button = main.querySelector('.primary');
      if (name === 'export') {
        busy = true; button.disabled = true;
        try {
          const saved = await handOver(ledger.backupText(), `波普账本-${localTime(new Date()).date}.json`);
          if (saved) tools.notice('备份文件已生成');
        } catch { say('备份文件没有生成，再点一次就行。现在的账本没有变。'); }
        busy = false; button.disabled = false;
      } else if (name === 'restore' && ui.chosen?.snapshot) {
        busy = true; button.disabled = true; button.textContent = '正在恢复';
        const { item } = ui.chosen;
        const answer = await ledger.swapBack(item.revision).catch(() => ({ ok: false, reason: 'interrupted' }));
        busy = false;
        if (answer.ok) { tools.arrive(`已恢复到${whenOf(item.savedAt, tools.getContext().view.today)}`, answer.returned); return; }
        button.disabled = false; button.textContent = '恢复这一份';
        say(answer.reason === 'conflict' ? failureText('book-moved') : failureText('book'));
      }
    },
    stop() { stopped = true; inner?.stop(); }
  };
}
