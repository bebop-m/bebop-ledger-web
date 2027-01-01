/* V3 外壳：顶栏、内容区、底栏、弹层和提示。
   外壳负责导航与页内状态，页面负责内容。切页不改账、不写存储、不触发同步。 */
import { html } from '../ui/html.js';
import { icon, logo } from '../ui/icons.js';
import { createFormat } from '../ui/format.js';
import { iconButton } from '../ui/components.js';
import { createSheet } from '../ui/sheet.js';
import { TOP, trackReading } from '../ui/reading.js';
import { trackViewport, typing } from '../ui/viewport.js';
import { applyTheme, themeOf } from '../ui/theme.js';
import { connectTrend } from '../ui/trend.js';
import { connectPull } from '../ui/pull.js';
import { reloadText } from '../pages/data.js';
import { PAGES } from '../pages/index.js';
import { connectForm, failureText, kindOf, paramsFor, problemText, revisionName } from '../pages/forms.js';
import { connectCosts } from '../pages/costs.js';
import { connectModel } from '../pages/decisions.js';
import { businessTabOf, companyCaption } from '../pages/company.js';
import { yearOf } from '../pages/income.js';
import { connectBackup } from '../pages/backup.js';
import { connectScenario } from '../pages/scenario.js';
import { connectSync, connectWatchlist, syncAsks } from '../pages/devices.js';
import { connectImport, connectSetup } from '../pages/setup.js';
import { SHEETS } from '../pages/sheets.js';
import { mark } from '../ui/marks.js';
import { ROUTES, TABS } from './routes.js';
import { createRouter } from './router.js';
import { createWatch } from '../commands/watch.js';

const NOTICE_MS = 2200;
const UNDO_MS = 5000; // 带按钮的提示多留一会儿
const FORMS = ['trade', 'cash', 'ipo', 'option', 'payout', 'holding', 'yearly', 'rules', 'thought'];
const CONNECT = { costs: connectCosts, setup: connectSetup, import: connectImport, backup: connectBackup, sync: connectSync, watchlist: connectWatchlist, scenario: connectScenario, model: connectModel };
const APP_NAME = '波普账本';
/* 各页右上角的动作。遮罩每页都有，不必先回总览 */
const EXTRA = { home: [['go:settings', 'cloud', '账本设置']], holding: [['sheet:security:holding', 'find', '切换证券']], holdings: [['go:fundamentals', 'find', '公司资料库'], ['sheet:holdingInfo', 'info', '持仓口径']], dividends: [['sheet:dividendFilter', 'filter', '按仓位筛选']], payouts: [['form:open:payout', 'plus', '补录派息'], ['sheet:dividendInfo', 'info', '股息口径']], income: [['go:annual', 'book', '年度回顾'], ['go:records', 'receipt', '资金流水']], records: [['sheet:recordFilter', 'filter', '筛选流水'], ['go:add', 'plus', '记一笔']], fundamentals: [['sheet:picker', 'find', '查找公司']], valuation: [['sheet:picker', 'find', '切换公司']], allocation: [['go:track', 'hist', '资产轨迹']], track: [['sheet:change', 'info', '区间变化']], reports: [['go:fundamentals', 'find', '公司资料库']] };
/* 总览与资产轨迹看的是同一段时间，区间两页共用。默认今年 */
const DEFAULT_RANGE = 3;
/* 能下拉更新的两页，和旧版一样 */
const PULL = ['home', 'holdings'];

export function mountShell({ host, view, ledger = null, drafts = null, prefs = null, nameOf, hidden = false, source = '', status, reload = async () => 'same', feeds = () => ({}), demo = false, live = false, visit = () => {}, sync = null, publicList = null, explainer = null }) {
  const app = document.createElement('div');
  app.id = 'v3App';
  app.innerHTML = html`<header class="apphead"></header><main class="view"></main><nav class="footnav" aria-label="主导航"></nav><p class="said" role="status"></p>`;
  host.append(app);
  const [head, main, foot] = app.children;
  const memory = new Map();
  // 股息页与台账看同一年
  const state = { view, hidden, range: DEFAULT_RANGE, year: null, compare: prefs?.get('compare') === true, theme: themeOf(prefs?.get('theme')) };
  let noticeTimer = 0;
  let saidTimer = 0;
  let reloading = false;
  let asked = ''; // 已经提过的同步状态
  let settled = JSON.stringify(''); // 页面上写着的“还没和云端核对”是哪一次的
  let form = null; // 正在填的表单
  let book = ledger?.id; // 正在看的是哪一份账

  /* 观察与复盘。只读账本，开关和看过没有记在这台设备的偏好里（J5） */
  const watch = ledger ? createWatch({ prefs, bookOf: () => ledger.id, explainer }) : null;
  const settleWatch = () => watch?.settle(state.view, feeds().reports);

  /* 从别的页带着条件进来的（比如只看某家公司），单独记，不改这一页原来的筛选；清除以后回到原来那一份 */
  const cleared = new Set();
  const brought = (entry) => Object.keys(entry.params || {}).length > 0 && !cleared.has(entry.key);
  const slotOf = (entry) => (ROUTES[entry.route].primary && !brought(entry) ? entry.route : entry.key);
  const extraOf = (entry) => (entry.route === 'annual' && yearOf(contextOf(entry)) ? [[`share:${yearOf(contextOf(entry)).year}`, 'export', '分享年度回顾']] : plainExtra(entry));
  const plainExtra = ({ route, params }) => (route !== 'company' ? (EXTRA[route] || []).filter(([action]) => ledger || !/^(form:|go:settings)/.test(action)) : ledger && state.view.holdings.some((item) => item.symbol === params.symbol && item.shares > 0) ? [[`edit:holding:${params.symbol}`, 'gear', '持仓设置']] : []);
  const recall = (entry) => { const slot = slotOf(entry); if (!memory.has(slot)) memory.set(slot, { reading: TOP, ui: {} }); return memory.get(slot); };

  function notice(text, [label, action] = []) {
    document.querySelector('.toast')?.remove();
    const node = document.createElement('div');
    node.className = 'toast';
    node.innerHTML = html`<span>${text}</span>${label ? html`<button type="button" data-a="${action}">${label}</button>` : ''}`;
    // 弹层在最上层，提示要放进弹层里才看得见
    const place = sheet.isOpen ? sheet.layer : app;
    place.append(node);
    // 读屏只念已经在页面上的状态区里新出现的字，所以另有一处一直在的，先清空再写，连着两句一样的也会念
    const said = place.querySelector(':scope > .said');
    said.textContent = '';
    clearTimeout(saidTimer);
    saidTimer = setTimeout(() => { said.textContent = label ? `${text}，可以${label}` : text; }, 60);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => node.remove(), label ? UNDO_MS : NOTICE_MS);
  }

  const contextOf = (entry) => ({ view: state.view, f: createFormat(state.hidden), ui: recall(entry).ui, range: state.range, year: state.year ?? Number(state.view.today.slice(0, 4)), route: entry.route, params: ROUTES[entry.route].primary && !brought(entry) ? {} : entry.params, nameOf, notice, ledger, drafts, feeds, demo, live, sync, publicList, watch, compare: state.compare, theme: state.theme });

  function drawHead(entry) {
    const route = ROUTES[entry.route];
    const top = route.primary && !route.parent;
    const title = entry.route === 'home' ? APP_NAME : entry.route === 'company' ? nameOf(entry.params.symbol) : (entry.route === 'annual' && yearOf(contextOf(entry)) && `${yearOf(contextOf(entry)).year} 年回顾`) || route.heading || route.title;
    head.className = `apphead${top ? '' : ' sub'}`;
    head.innerHTML = html`${top ? '' : html`<div class="lead">${iconButton('back', 'back', '返回', 22)}</div>`}
      ${entry.route === 'company' ? html`<div class="brand">${mark(entry.params.symbol, title)}<div><h1 tabindex="-1"><span>${title}</span></h1><small>${companyCaption(state.view, entry.params.symbol)}</small></div></div>` : html`<h1 tabindex="-1">${entry.route === 'home' ? logo : ''}<span>${title}</span></h1>`}
      <div class="icons">${top && live && demo ? html`<button type="button" class="readonly" data-a="own:start" aria-label="演示账本，去记自己的账"><span>演示</span></button>` : top && !live ? html`<button type="button" class="readonly" data-a="status" aria-label="${demo ? '演示账本' : '隔离预览'}，${source}，查看状态"><span>${demo ? '演示' : '预览'}</span></button>` : ''}
        ${extraOf(entry).map(([action, name, label]) => (action === 'go:settings' && syncAsks(sync?.status) ? html`<span class="asks">${iconButton(action, name, `${label}，同步有待处理的`)}</span>` : iconButton(action, name, label)))}
        ${entry.route === 'add' ? '' : iconButton('mask', state.hidden ? 'off' : 'eye', state.hidden ? '显示金额' : '隐藏金额')}</div>`;
    document.title = entry.route === 'home' ? APP_NAME : `${title} · ${APP_NAME}`;
  }
  function drawFoot(entry) {
    foot.innerHTML = html`${TABS.map((tab) => { const { title } = ROUTES[tab.route]; const current = ROUTES[entry.route].tab === tab.route; return html`<button type="button" data-a="go:${tab.route}" ${current ? html`aria-current="page"` : ''} aria-label="${title}">${tab.route === 'add' ? html`<span class="add">${icon(tab.icon, 25)}</span>` : html`${icon(tab.icon, 22)}${title}`}</button>`; })}`;
  }
  function drawPage(entry) {
    main.className = `view page-${entry.route}`;
    main.dataset.route = entry.route;
    main.innerHTML = PAGES[entry.route](contextOf(entry));
    main.querySelectorAll('[data-trend]').forEach(connectTrend);
    // 标签一行放不下时，选中的那个要看得全
    main.querySelectorAll('.tabs').forEach((bar) => { const on = bar.querySelector('[aria-pressed="true"]'); if (on && bar.scrollWidth > bar.clientWidth) bar.scrollLeft = on.offsetLeft - bar.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2; });
    form?.stop();
    form = FORMS.includes(entry.route) && kindOf(entry.route, entry.params) ? connectForm(entry.route, entry.params, main, toolsFor(entry)) : CONNECT[entry.route]?.(main, toolsFor(entry)) || null;
  }
  /* 表单要用到外壳的几件事。存好时用户可能已经翻到别的页，那就只提示，不再动页面 */
  function toolsFor(entry) {
    const here = () => router.current.key === entry.key;
    return {
      getContext: () => contextOf(entry), notice, announce, close: () => router.closeSheet(),
      redraw: () => { if (here()) drawPage(router.current); },
      replace: (route, params, text) => { if (here()) router.navigate(route, params, { replace: true }); if (text) notice(text); },
      /* 换上另一份账以后，外壳已经回到总览，这里只说一声。原来那份留着的，给一次反悔的机会 */
      arrive: (text, previous) => { if (here()) router.navigate('home', {}, { replace: true }); notice(text, previous ? ['换回', `book:${previous}`] : []); },
      leave: (revision, repeated, route = '') => { if (here()) { if (route) router.navigate(route, {}, { replace: true }); else router.back(); } if (Array.isArray(revision)) announceAll(revision); else if (revision) announce(revision, repeated); }
    };
  }
  /* 存好以后说一声，并给一次反悔的机会。不写金额和股数 */
  const DONE = { add: '已记下', edit: '已更正', remove: '已删除', undo: '已撤销', confirm: '已到账', postpone: '已改期', revert: '已改回待收', calibrate: '已校准', liability: '已更新' };
  function announce(revision, repeated = false) {
    const name = revisionName(revision, nameOf);
    const done = revision.undoes && !ledger.undoOf(revision).back ? '已恢复' : revision.family === 'holdings' && !revision.undoes ? '已保存' : DONE[revision.action];
    notice(repeated ? `${revision.after ? '这笔已经记过了' : '这笔已经删掉了'} · ${name}` : `${done} · ${name}`, revision.action === 'undo' || !ledger.canUndo(revision.id) ? [] : ['撤销', `undo:${revision.id}`]);
  }
  /* 几笔一起存的，一次提示，也能一次撤回 */
  function announceAll(list) {
    if (list.length === 1) { announce(list[0]); return; }
    notice(list[0].family === 'holdings' ? `已保存 · ${list.length} 只` : `${DONE[list[0].action]} · ${list.length} 笔`, ['撤销', `undo:${list.map((item) => item.id).join(',')}`]);
  }
  /* 提示画在弹层里时，关掉弹层要把它留下 */
  function hideSheet() { const toast = sheet.layer.querySelector('.toast'); endSheet(); sheet.hide(); if (toast) app.append(toast); }
  /* 弹层里临时留着的东西（比如分享用的图），关掉或重画时收走 */
  let leaveSheet = null;
  function endSheet() { leaveSheet?.(); leaveSheet = null; }
  function drawSheet(entry) {
    // 只读状态面板画在入口那一层，但和其它弹层一样占一层历史，系统返回先关它
    const onStatus = entry.sheet?.name === 'status';
    if (onStatus) { endSheet(); sheet.hide(); status.open(); return; }
    status.close();
    const make = entry.sheet && SHEETS[entry.sheet.name];
    if (!make) { hideSheet(); return; }
    const context = contextOf(entry);
    const content = make({ ...context, params: entry.sheet.params, from: context.params });
    endSheet(); sheet.show(content); leaveSheet = content.stop || null;
    content.connect?.(sheet.layer, {
      getContext: () => contextOf(router.current), notice, announce: announceAll,
      close: () => router.closeSheet(), redraw: () => { if (router.current.sheet) drawSheet(router.current); }, open: (name, params) => router.openSheet(name, params)
    });
  }
  /* 只重画内容，留在原处。遮罩和行情到达时内容还是那些，按条目对齐；
     换标签、换筛选后内容变了，停在原来的高度，并从这里重新记 */
  function refresh({ changed = false, masked = false } = {}) {
    const entry = router.current;
    const target = document.activeElement?.closest?.('#v3App [data-a]');
    const focused = target?.dataset.a;
    const named = target?.getAttribute('aria-label');
    const { scrollY } = window;
    drawHead(entry);
    // 正在填的表单不重画，光标和输入法都不受影响，只更新没动过的几项和试算
    if (form && !masked) { form.refresh(); return; }
    drawPage(entry);
    if (changed) { window.scrollTo(0, scrollY); reading.capture(); } else reading.restore();
    // 翻月之类的按钮点完后动作会变，按名称找回来
    if (focused) ((named && app.querySelector(`[aria-label="${CSS.escape(named)}"]`)) || app.querySelector(`[data-a="${CSS.escape(focused)}"]`))?.focus({ preventScroll: true });
  }

  /* 行情到了重画时，展开着的那几处仍然展开，不然看到一半会自己合上 */
  function keepOpen(work) {
    const folds = () => [...main.querySelectorAll('details')]; const nameOfFold = (node) => node.querySelector('summary span')?.textContent || '';
    const open = folds().map((node, index) => (node.open ? `${index}|${nameOfFold(node)}` : '')).filter(Boolean);
    work();
    if (open.length) folds().forEach((node, index) => { if (open.includes(`${index}|${nameOfFold(node)}`)) node.open = true; });
  }

  const sheet = createSheet({ host: app, requestClose: () => router.closeSheet() });
  const reading = trackReading({ head, main, isTyping: () => typing(document.activeElement) });
  const router = createRouter({
    window,
    onLeave: (entry) => { recall(entry).reading = reading.take(); },
    onChange(entry, previous, reason) {
      if (reason === 'reselect') { reading.toTop(matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'); return; }
      const moved = !previous || previous.route !== entry.route || previous.key !== entry.key;
      if (moved) {
        if (previous?.route === 'share') recall(previous).ui.names = false;
        hideSheet(); status.close(); pull.leave();
        document.documentElement.toggleAttribute('data-pulls', PULL.includes(entry.route));
        drawHead(entry); drawPage(entry); drawFoot(entry);
        reading.restore(recall(entry).reading);
        main.classList.add('enter');
        // 读屏从新页的标题念起
        if (previous) head.querySelector('h1').focus({ preventScroll: true });
      }
      drawSheet(entry);
    }
  });

  /* 点按和下拉共用。一次没完不开第二次 */
  async function fetchNow() {
    if (reloading) return;
    reloading = true;
    const answer = await Promise.resolve().then(reload).catch(() => 'failed');
    reloading = false;
    notice(reloadText(answer, { nameOf, today: state.view.today }));
  }
  const pull = connectPull({ host: app, main, run: fetchNow, ready: () => PULL.includes(router.current?.route) && !sheet.isOpen && !reloading && !typing(document.activeElement) });

  const ACTIONS = {
    go: (route) => router.navigate(route),
    company: (symbol) => router.navigate('company', { symbol }),
    /* 直接翻到这家公司的企业经营 */
    business: (symbol) => { router.navigate('company', { symbol }); recall(router.current).ui.tab = businessTabOf(state.view, symbol); refresh(); },
    story: (symbol) => router.navigate('story', { symbol }),
    valuation: (symbol) => router.navigate('valuation', { symbol }),
    /* 直接翻到持仓里的期权 */
    options: () => { recall({ route: 'holdings' }).ui.tab = 3; router.navigate('holdings'); },
    ranking: () => { recall({ route: 'fundamentals' }).ui.tab = 1; router.navigate('fundamentals'); },
    // 后面跟着 @日期 的，是补填那天余额时点进来的
    sheet: (target) => { const [name, own = ''] = target.split(':'); const [id, day] = own.split('@'); if (Object.hasOwn(SHEETS, name)) router.openSheet(name, { ...(id ? { id } : {}), ...(day ? { day } : {}) }); },
    close: () => router.closeSheet(),
    back: () => router.back(),
    mask: () => { state.hidden = !state.hidden; if (router.current.route === 'share') recall(router.current).ui.names = false; refresh({ masked: true }); if (router.current.sheet) drawSheet(router.current); },
    ui: (pair) => { const [key, value] = pair.split(':'); recall(router.current).ui[key] = Number(value); refresh({ changed: true }); },
    /* 带着条件去流水：month、since、who、kind */
    records: (query) => router.navigate('records', Object.fromEntries(new URLSearchParams(query))),
    /* 流水的月份和公司 */
    filter: (what) => {
      const entry = router.current;
      if (what === 'clear') { if (brought(entry)) cleared.add(entry.key); else delete recall(entry).ui.pick; }
      else { const { ui } = recall(entry); const [month, who] = ['month', 'who'].map((name) => sheet.layer.querySelector(`[name=${name}]`).value); ui.pick = { month, who, ...(month ? { since: '' } : {}) }; }
      delete recall(entry).ui.all;
      refresh({ changed: true });
      if (entry.sheet) router.closeSheet();
    },
    toggle: (key) => { const { ui } = recall(router.current); ui[key] = !ui[key]; if (key === 'ratio') ui.names = false; refresh({ changed: true }); }, // 比例开关一动，名称就从关着算起
    /* 在弹层里选一项：记下、重画，再关掉弹层 */
    pick: (pair) => { ACTIONS.ui(pair); router.closeSheet(); },
    /* 再点同一列就反过来。公司按代码从小到大起，数字从大到小起 */
    sort: (pair) => { const [tab, col] = pair.split(':').map(Number); const { ui } = recall(router.current); const same = ui.sort && ui.sort.tab === tab && ui.sort.col === col; ui.sort = { tab, col, desc: same ? !ui.sort.desc : col !== 0 }; refresh({ changed: true }); },
    month: (pair) => { const [year, month] = pair.split(':').map(Number); state.year = year; Object.assign(recall(router.current).ui, { month, day: 0 }); refresh({ changed: true }); },
    /* 直接翻到情景推演的某一种 */
    scene: (index) => { recall({ route: 'scenario' }).ui.scene = Number(index); router.navigate('scenario'); },
    /* 长期复盘的某一种决定，带着正在看的期限 */
    long: (pair) => { const [kind, horizon] = pair.split(':'); router.navigate('longKind', { kind, horizon }); },
    /* 观察与复盘：开关、有用没用、延后、某一家不再提 */
    watch: (target) => {
      const at = target.indexOf(':'); const [what, id] = at < 0 ? [target, ''] : [target.slice(0, at), target.slice(at + 1)]; const { today } = state.view;
      const event = ['useful', 'ignored', 'later'].includes(what) ? watch.find(state.view, feeds().reports, id) : null;
      if (what === 'switch') { watch.toggle(id); settleWatch(); } else if (what === 'ai') watch.toggleExplain(); else if (what === 'quiet') watch.quiet(today); else if (what === 'mute' || what === 'unmute') watch.mute(id, what === 'mute');
      else if (event && what === 'later') watch.later(event, today); else if (event) watch.vote(event, what);
      const onSheet = router.current.sheet?.name === 'observation';
      refresh({ changed: true }); if (onSheet) router.closeSheet();
      const said = { useful: '记下了', ignored: '不再提这件事', later: '7 天后再说', mute: `不再提 · ${nameOf(id)}`, unmute: `已恢复 · ${nameOf(id)}` }[what]; if (said) notice(said);
    },
    /* 换回留着的那一份账 */
    async book(revision) {
      app.querySelector('.toast button')?.setAttribute('disabled', '');
      const answer = await ledger.swapBack(Number(revision)).catch(() => ({ ok: false }));
      if (answer.ok) notice('已换回之前的账本', ['撤销', `book:${answer.returned}`]); else notice('没有换成，现在的账本没有变');
    },
    /* 演示和自己的账本各是一份页面，互相换过去 */
    demo: () => visit('demo'),
    own: (route) => visit('own', route),
    device: () => visit('device'),
    annual: (year) => router.navigate('annual', { year }),
    share: (year) => router.navigate('share', { year }),
    /* 从某一年的色块翻到月度复盘，停在那一个月 */
    review: (pair) => { const [monthYear, span] = pair.split(':').map(Number); Object.assign(recall({ route: 'income' }).ui, { tab: 1, monthYear, span }); router.navigate('income'); },
    /* 对比标普 500，选过就记住 */
    compare: () => { state.compare = !state.compare; void prefs?.set('compare', state.compare); refresh({ changed: true }); },
    /* 外观，选过就记住。立即换上，弹层收起 */
    theme: (value) => { state.theme = applyTheme(value); void prefs?.set('theme', state.theme); refresh({ changed: true }); router.closeSheet(); },
    range: (index) => { state.range = Number(index); refresh({ changed: true }); },
    /* 手动再取一次。结果只提示一句 */
    async reload() { if (!reloading) { notice('正在获取…'); await fetchNow(); } },
    status: () => router.openSheet('status'),
    /* 记账：打开一张表单，或交给正在填的那张 */
    form: (target) => {
      const [name, ...rest] = target.split(':');
      if (name === 'open' || name === 'swap') router.navigate(rest[0], paramsFor(rest[0], rest.slice(1), state.view), { replace: name === 'swap' });
      else void form?.act(name, rest.join(':'));
    },
    edit: (target) => { const at = target.indexOf(':'); router.navigate(target.slice(0, at), { id: target.slice(at + 1) }); },
    async undo(ids) {
      const onSheet = ['revision', 'calibration'].includes(router.current.sheet?.name);
      app.querySelector('.toast button')?.setAttribute('disabled', '');
      const list = ids.split(',').reverse();
      let answer = null; let done = 0;
      for (const id of list) { answer = await ledger.undo(id).catch(() => ({ ok: false, reason: 'interrupted' })); if (!answer.ok) break; done += 1; }
      if (answer.ok) { if (onSheet && router.current.sheet) router.closeSheet(); if (done > 1) notice(`已撤销 · ${done} 笔`); else announce(answer.revision); return; }
      notice(answer.reason === 'problem' ? problemText(answer.problem, contextOf(router.current)) : failureText(answer.reason));
    }
  };
  app.addEventListener('click', (event) => {
    const action = event.target.closest('[data-a]')?.dataset.a;
    if (!action) return;
    const [name, ...rest] = action.split(':');
    if (Object.hasOwn(ACTIONS, name)) ACTIONS[name](rest.join(':'));
  });

  // 开始填下一笔，上一笔的提示就收起，不压着保存按钮
  main.addEventListener('input', () => app.querySelector('.toast')?.remove());

  settleWatch();
  trackViewport(window);
  router.start();
  return {
    notice,
    open: (route) => router.navigate(route),
    closeSheet: () => router.closeSheet(),
    /* 同步走到了哪一步。只重画说这件事的页，第一次要用户选时提一句 */
    synced(status) {
      const { route, sheet: open } = router.current;
      if (syncAsks(status) && asked !== status.phase && !status.busy && route !== 'sync') notice('同步有待处理的', ['查看', 'go:sync']);
      if (!status.busy) asked = syncAsks(status) ? status.phase : '';
      const now = JSON.stringify(status.unsettled ? [status.unsettled.kind, status.unsettled.count] : '');
      // 数还没核对过的说法一变，正在看的那一页跟着改。填表的页不重画
      if (now !== settled) { settled = now; if (['home', 'allocation', 'track', 'income', 'annual', 'share'].includes(route) && !open) { refresh({ changed: true }); return; } }
      if (route === 'home') drawHead(router.current); else if (['settings', 'sync'].includes(route) && !open) refresh({ changed: true });
    },
    /* 行情晚到时换上新数据，不动当前位置和已打开的弹层 */
    update(nextView) {
      state.view = nextView; settleWatch();
      if (!ledger || ledger.id === book) { keepOpen(refresh); return; }
      // 换成了另一份账：原来停在哪、筛选了什么、正在填什么都不带过来，从总览开始看
      book = ledger.id; form?.stop(); form = null; memory.clear(); cleared.clear(); state.year = null;
      if (router.current.route === 'home' && !router.current.sheet) refresh({ changed: true });
      else router.navigate('home', {}, { replace: true });
      notice('账本已换成另一份');
    }
  };
}
