/* ── BOPUP LEDGER — Entry Point ── */
import { state, refs, mutable, saveState, createDefaultSnapshot, applySnapshot, restoreState, showConfirm, addRecordTombstone, pruneOrphanHoldings, pruneIgnoredDividendLedgerRows, migrateIpoTradesToRounds } from './state.js';
import { safeNumber } from './utils.js';
import {
  LABELS, HOLDING_SWIPE_DELETE_WIDTH, HOLDING_SWIPE_OPEN_THRESHOLD,
  SWIPE_SUPPRESS_CLICK_MS, PAGE_KEYS, DIVIDEND_FILTER_KEYS
} from './constants.js';
import { computeHoldings, getBucketSegments, isCashModelActive } from './compute.js';
import {
  renderApp, renderSavedStateQuietly, renderBucketsView,
  applyLegendExpandState, applyHoldingSortSelection, updateDividendTooltipSide,
  closeActiveDividendTooltip, toggleDividendTooltip, captureHoldingPositions,
  animateHoldingReflow, animateHoldingRemoval, closeHoldingSwipe, openHoldingSwipe,
  isHoldingSwipeEnabled, getHoldingSwipeOffset, setHoldingSwipeOffset, generateAnnualShareCard,
  renderIncomeRecords
} from './render.js';
import {
  openModal, closeModal, handleModalSave, handleModalDelete,
  setModalCashFlowTypeSelection,
  setModalTradeSideSelection, setModalBucketSelection, toggleDividendConfirm, updateTradeQuoteInfo, updateTradeAmountInfo, syncZenEditWidth,
  updateIpoAmountInfo, updateIpoSellAmountInfo,
  setReceiptCurrency, toggleReceiptConfirmed, updateReceiptConversion
} from './modal.js';
import { refreshMarketData, cleanupLegacyCaches } from './network.js';
import { syncPortfolioToCloud, handleImportFile } from './sync.js';
import { loadFundamentals, selectFundamentalsSymbol, getFundamentalsMethodPayload } from './fundamentals.js';
import { loadReportCalendar } from './report-calendar.js';

/* ── Page Navigation ──
   页面切换同步写入浏览器历史：系统返回键 / 浏览器后退回到上一页而不是退出应用，
   地址里的 #页面名 可以直接打开对应页面。pageHistory 仍是应用内的返回栈，
   historyDepth 记录当前处在第几层，用来分辨一次 popstate 是后退还是前进。 */
const pageHistory = [];
let historyDepth = 0;

function pageUrl(page) {
  return `${window.location.pathname}${window.location.search}${page === 'home' ? '' : `#${page}`}`;
}

function pageFromHash() {
  const page = window.location.hash.replace(/^#/, '');
  return PAGE_KEYS.has(page) ? page : '';
}

function showPage(page, options = {}) {
  closeActiveDividendTooltip(true);
  // 股息日历的回看年份只在年度回顾点进来那一跳生效，任何正常导航都回到当年实时模式
  if (page === 'dividends') mutable.dividendViewYear = options.dividendViewYear || null;
  state.activePage = page;
  saveState();
  renderApp({ incremental: true, animateHoldingReflow: false });
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function navigateTo(page, options = {}) {
  if (!PAGE_KEYS.has(page) || state.activePage === page) return;
  const entry = { page, dividendViewYear: options.dividendViewYear || null };
  if (options.recordHistory !== false) {
    if (state.activePage) pageHistory.push(state.activePage);
    historyDepth += 1;
    window.history.pushState({ ...entry, depth: historyDepth }, '', pageUrl(page));
  } else {
    window.history.replaceState({ ...entry, depth: historyDepth }, '', pageUrl(page));
  }
  showPage(page, options);
}

function navigateBack() {
  // 有应用内的上一页就走浏览器后退，让两套历史保持一致；popstate 负责真正切页
  if (pageHistory.length && historyDepth > 0) { window.history.back(); return; }
  const fallback = state.activePage === 'annual' ? 'income' : 'home';
  navigateTo(fallback, { recordHistory: false });
}

window.addEventListener('popstate', (event) => {
  // 抽屉开着时，后退只收起抽屉、页面留在原地：把刚被弹掉的这一层历史补回去
  if (state.modal) {
    closeModal();
    window.history.pushState({ page: state.activePage, dividendViewYear: mutable.dividendViewYear, depth: historyDepth }, '', pageUrl(state.activePage));
    return;
  }
  const entry = event.state && PAGE_KEYS.has(event.state.page) ? event.state : { page: pageFromHash() || 'home', depth: 0 };
  const depth = Math.max(0, Math.floor(safeNumber(entry.depth, 0)));
  if (depth < historyDepth) pageHistory.pop();
  else if (depth > historyDepth && state.activePage) pageHistory.push(state.activePage);
  historyDepth = depth;
  if (state.activePage !== entry.page) showPage(entry.page, { dividendViewYear: entry.dividendViewYear });
});

/* ── Event Bindings ── */
refs.privacyButton.addEventListener('click', () => { state.showAmounts = !state.showAmounts; saveState(); renderSavedStateQuietly({ animateHoldingReflow: false }); });
refs.exportButton.addEventListener('click', syncPortfolioToCloud);
refs.importButton.addEventListener('click', () => refs.importFileInput.click());
refs.importFileInput.addEventListener('change', handleImportFile);
refs.legendToggle.addEventListener('click', () => { const t = refs.legendToggle.getBoundingClientRect().top; state.legendExpanded = !state.legendExpanded; saveState(); applyLegendExpandState({ preserveScroll: true, toggleTop: t }); });
if (refs.diagnosticsButton) refs.diagnosticsButton.addEventListener('click', () => { openModal('diagnostics'); });

refs.homeNavList.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-page-nav]');
  if (btn) navigateTo(btn.dataset.pageNav);
});

refs.homeFocusCard.addEventListener('click', (event) => {
  if (event.target.closest('[data-home-action="quick-add"]')) { openModal('quickAdd'); return; }
  const btn = event.target.closest('[data-home-dividend-month]');
  if (btn) {
    const month = Math.floor(safeNumber(btn.dataset.homeDividendMonth, 0));
    if (month >= 1 && month <= 12) {
      navigateTo('dividends');
      openModal('monthDetail', { month });
    }
    return;
  }
  const pageButton = event.target.closest('[data-page-nav]');
  if (pageButton) navigateTo(pageButton.dataset.pageNav);
});

refs.pageBackButtons.forEach((button) => {
  button.addEventListener('click', navigateBack);
});

// 首页主行动始终先选择交易或出入金，避免现金模式下把「记一笔」误解为固定买入。
if (refs.quickAddButton) refs.quickAddButton.addEventListener('click', () => { openModal('quickAdd'); });

if (refs.fundamentalsContent) refs.fundamentalsContent.addEventListener('click', (event) => {
  // 速览横滑条点公司：切换后滚回页顶，让下面整页的重算结果从头读起
  const symbolButton = event.target.closest('[data-fund-symbol]');
  if (symbolButton) {
    selectFundamentalsSymbol(symbolButton.dataset.fundSymbol);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  // 页尾日历点公司：切到该公司并滚回页顶，让上方的切换结果可见。
  const reportRow = event.target.closest('[data-report-symbol]');
  if (reportRow) {
    selectFundamentalsSymbol(reportRow.dataset.reportSymbol);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (event.target.closest('[data-fund-method]')) { openModal('methodInfo', getFundamentalsMethodPayload()); return; }
  if (event.target.closest('[data-fund-picker-open]')) openModal('fundPicker');
});

refs.dividendFilterGroup.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-dividend-filter]');
  if (!btn || !DIVIDEND_FILTER_KEYS.has(btn.dataset.dividendFilter)) return;
  if (state.dividendCalendarBucket === btn.dataset.dividendFilter) return;
  state.dividendCalendarBucket = btn.dataset.dividendFilter;
  saveState();
  renderApp({ incremental: true, animateHoldingReflow: false });
});

refs.dividendMonthGrid.addEventListener('click', (event) => {
  // 列表里的真实条目行直接进 08-股息到账，与月明细同规则；月格子仍是月明细唯一入口。
  const row = event.target.closest('[data-modal-action="edit-dividend-ledger"]');
  if (row) {
    openModal('dividendLedger', { sourceId: row.dataset.sourceId });
    return;
  }
  if (event.target.closest('[data-divi-all-records]')) { navigateTo('records'); return; }
  const btn = event.target.closest('[data-dividend-month]');
  if (!btn) return;
  const month = Math.floor(safeNumber(btn.dataset.dividendMonth, 0));
  if (month < 1 || month > 12) return;
  openModal('monthDetail', { month });
});

if (refs.dividendMonthDetailView) refs.dividendMonthDetailView.addEventListener('click', (event) => {
  if (event.target.closest('[data-dividend-detail-back]')) {
    state.activeDividendMonth = null;
    saveState();
    renderApp({ incremental: true, animateHoldingReflow: false });
    return;
  }
  const entry = event.target.closest('[data-modal-action="edit-dividend-ledger"]');
  if (entry) openModal('dividendLedger', { sourceId: entry.dataset.sourceId });
});

if (refs.holdingsSortLabel) refs.holdingsSortLabel.addEventListener('click', (event) => {
  event.stopPropagation();
  openModal('sortHoldings');
});

if (refs.marketTimestamp) refs.marketTimestamp.addEventListener('click', () => openModal('diagnostics'));

// 12-年度回填：年份行右侧「回填」是本抽屉的唯一入口
function openYearlyBackfill(year) {
  if (!year) return;
  const existing = state.yearlyManual.find((entry) => entry.year === year);
  const percent = (value) => (value === null || value === undefined ? '' : Math.round(value * 10000) / 100);
  openModal('yearlyManual', {
    year,
    dividendCny: existing ? existing.dividendCny : '',
    dividendYieldRatePercent: existing ? percent(existing.dividendYieldRate) : '',
    yearEndNetCny: existing ? existing.yearEndNetCny : '',
    netInflowCny: existing ? existing.netInflowCny : '',
    capitalReturnCny: existing && existing.capitalReturnCny !== null && existing.capitalReturnCny !== undefined ? existing.capitalReturnCny : '',
    capitalReturnRatePercent: existing ? percent(existing.capitalReturnRate) : '',
    existing: Boolean(existing)
  });
}

// 点年份行整行进 10-年度回顾；行内的「回填」自己拦下事件
function openAnnualReviewForYear(year) {
  if (!year) return;
  state.activeAnnualYear = year;
  navigateTo('annual');
}

refs.incomeYearList.addEventListener('click', (event) => {
  const backfill = event.target.closest('[data-income-manual-year]');
  if (backfill) { openYearlyBackfill(Math.floor(safeNumber(backfill.dataset.incomeManualYear, 0))); return; }
  const row = event.target.closest('[data-annual-year]');
  if (row) openAnnualReviewForYear(Math.floor(safeNumber(row.dataset.annualYear, 0)));
});

refs.incomeYearList.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const row = event.target.closest('[data-annual-year]');
  if (!row) return;
  event.preventDefault();
  openAnnualReviewForYear(Math.floor(safeNumber(row.dataset.annualYear, 0)));
});

// 收益明细 hero：空态「回填」动作 + 点节标看口径（信息收敛 2026-08）
if (refs.incomeOverviewGrid) refs.incomeOverviewGrid.addEventListener('click', (event) => {
  const backfill = event.target.closest('[data-income-manual-year]');
  if (backfill) { openYearlyBackfill(Math.floor(safeNumber(backfill.dataset.incomeManualYear, 0))); return; }
  if (event.target.closest('[data-income-action="method"]')) {
    openModal('methodInfo', {
      title: '资金收益 · 口径',
      lines: [
        '净值链口径：本年收益 = 当前净值 − 年初净值 − 净注入',
        '股息与汇率变动已包含在净值内（现金未入净值链时股息除外）',
        '2025 为年度手工基准，逐笔记账自 2026 起'
      ]
    });
  }
});

if (refs.annualShareButton) {
  refs.annualShareButton.addEventListener('click', () => openModal('annualShare', { year: state.activeAnnualYear }));
}

if (refs.annualReviewContent) refs.annualReviewContent.addEventListener('click', (event) => {
  if (event.target.closest('[data-annual-holdings-toggle]')) {
    mutable.annualHoldingsExpanded = !mutable.annualHoldingsExpanded;
    renderApp({ incremental: true, animateHoldingReflow: false });
    return;
  }
  const dividendsLink = event.target.closest('[data-annual-dividends]');
  if (dividendsLink) {
    navigateTo('dividends', { dividendViewYear: Math.floor(safeNumber(dividendsLink.dataset.annualDividends, 0)) || null });
    return;
  }
  const button = event.target.closest('[data-annual-select]');
  if (!button) return;
  const year = Math.floor(safeNumber(button.dataset.annualSelect, 0));
  if (!year || year === state.activeAnnualYear) return;
  state.activeAnnualYear = year;
  // 换一年就是换一份持仓，展开状态不该跟着串过去
  mutable.annualHoldingsExpanded = false;
  saveState();
  renderApp({ incremental: true, animateHoldingReflow: false });
});

if (refs.annualReviewContent) refs.annualReviewContent.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const link = event.target.closest('[data-annual-dividends]');
  if (!link) return;
  event.preventDefault();
  navigateTo('dividends', { dividendViewYear: Math.floor(safeNumber(link.dataset.annualDividends, 0)) || null });
});

if (refs.incomeRecordsList) refs.incomeRecordsList.addEventListener('click', (event) => {
  // 现金余额块：点开 openingCash 校准（现金入口已从收益明细迁到本页）
  if (event.target.closest('[data-records-action="calibrate-cash"]')) { openModal('openingCash'); return; }
  const expandButton = event.target.closest('[data-records-expand]');
  if (expandButton) {
    const key = expandButton.dataset.recordsExpand;
    mutable.recordsExpanded[key] = !mutable.recordsExpanded[key];
    renderIncomeRecords();
    return;
  }
  const cashButton = event.target.closest('[data-cash-flow-id]');
  if (cashButton) {
    const entry = state.cashFlows.find((item) => item && item.id === cashButton.dataset.cashFlowId);
    if (entry) openModal('cashFlow', { ...entry });
    return;
  }
  const tradeButton = event.target.closest('[data-trade-id]');
  if (tradeButton) {
    const entry = state.trades.find((item) => item && item.id === tradeButton.dataset.tradeId);
    if (entry) openModal('trade', { ...entry });
    return;
  }
  // 打新流水：缴款行进这一轮的编辑抽屉，卖出行进那一笔的编辑抽屉
  const ipoButton = event.target.closest('[data-ipo-record]');
  if (ipoButton) {
    const sellId = ipoButton.dataset.ipoSellId;
    if (sellId) openModal('ipoSell', { roundId: ipoButton.dataset.ipoRecord, sellId });
    else openModal('ipo', { id: ipoButton.dataset.ipoRecord });
    return;
  }
  const dividendButton = event.target.closest('[data-dividend-source-id]');
  if (dividendButton) openModal('dividendLedger', { sourceId: dividendButton.dataset.dividendSourceId });
});


document.addEventListener('click', (event) => {
  if (mutable.activeDividendTooltipButton && event.target.closest('.dividend-status-button--value') !== mutable.activeDividendTooltipButton) closeActiveDividendTooltip(true);
});

// 仓位百分比是纯展示，点它滚到列表里对应那一段（切换态已随分组列表退役）
refs.bucketTrack.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-bucket-scroll]'); if (!btn) return;
  const head = refs.stockList.querySelector(`[data-bucket-head="${btn.dataset.bucketScroll}"]`);
  if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

refs.stockList.addEventListener('mouseover', (e) => { const b = e.target.closest('.dividend-status-button'); if (b) updateDividendTooltipSide(b); });
refs.stockList.addEventListener('focusin', (e) => { const b = e.target.closest('.dividend-status-button'); if (b) updateDividendTooltipSide(b); });
refs.homeHero.addEventListener('click', (e) => { if (e.target.closest('[data-summary-action="liability"]')) openModal('liability', { value: state.liabilityCny > 0 ? String(state.liabilityCny) : '' }); });

refs.stockList.addEventListener('click', (event) => {
  if (Date.now() < mutable.suppressHoldingClickUntil) { event.preventDefault(); event.stopPropagation(); return; }
  const tb = event.target.closest('.dividend-status-button');
  if (tb) { if (tb.classList.contains('dividend-status-button--value')) { event.preventDefault(); event.stopPropagation(); toggleDividendTooltip(tb); return; } updateDividendTooltipSide(tb); }
  // 打新在途行：点进这一轮的卖出抽屉
  const ipoOpen = event.target.closest('[data-ipo-open]');
  if (ipoOpen) { openModal('ipoSell', { roundId: ipoOpen.dataset.ipoOpen }); return; }
  const button = event.target.closest('[data-action]'), targetItem = event.target.closest('.holding-card') || event.target.closest('.holding-swipe');
  /* 整行可点：落点不在任何按钮上时也开详情。名称按钮保留作无障碍路径，
     滑动误触由上面的 suppressHoldingClickUntil 挡住。 */
  if (!button && targetItem && !event.target.closest('button')) {
    const rowId = safeNumber(targetItem.dataset.id, 0);
    if (rowId) openModal('holdingDetail', { localId: rowId });
    return;
  }
  if (!button || !targetItem) return;
  const localId = safeNumber(targetItem.dataset.id, 0);
  const holding = state.holdings.find((i) => i.localId === localId); if (!holding) return;
  const computed = computeHoldings().holdings.find((i) => i.localId === localId);
  const action = button.dataset.action;
  if (action === 'view-holding') { openModal('holdingDetail', { localId }); return; }
  if (action === 'delete') {
    const name = computed ? computed.name : holding.symbol;
    showConfirm(LABELS.deleteConfirm, { sub: name, okLabel: '\u5220\u9664', danger: true, cancelLabel: LABELS.cancel }).then((confirmed) => {
      if (!confirmed) return;
      const w = refs.stockList.querySelector(`.holding-swipe[data-id="${localId}"]`);
      if (w) {
        const prev = captureHoldingPositions(localId);
        animateHoldingRemoval(w, () => {
          if (mutable.activeDividendTooltipButton && w.contains(mutable.activeDividendTooltipButton)) mutable.activeDividendTooltipButton = null;
          w.remove(); state.holdings = state.holdings.filter((i) => i.localId !== localId); addRecordTombstone('holding', holding.symbol); saveState();
          renderApp({ animateBucketDetail: false, animateHoldings: false, renderHoldingsList: false }); animateHoldingReflow(prev);
        });
      } else { state.holdings = state.holdings.filter((i) => i.localId !== localId); addRecordTombstone('holding', holding.symbol); saveState(); renderApp({ animateBucketDetail: false, animateHoldings: false, renderHoldingsList: false }); }
    });
    return;
  }
  if (action === 'edit-quantity') {
    // 现金模式下持仓只能通过交易调整，点数量直接开一笔预填该股票的交易。
    if (isCashModelActive()) { openModal('trade', { symbol: holding.symbol }); return; }
    openModal('quantity', { localId, name: computed ? computed.name : holding.symbol, value: holding.quantity }); return;
  }
  if (action === 'edit-tax') { openModal('tax', { localId, name: computed ? computed.name : holding.symbol, value: holding.taxRateOverride }); return; }
  if (action === 'edit-dividend') { openModal('dividend', { localId, name: computed ? computed.name : holding.symbol, currency: computed ? computed.currency : 'HKD', value: holding.dividendPerShareTtmOverride }); }
});

/* 持仓详情抽屉里的可点域：持股数 / 税率 / 每股股息。
   逐股行收敛成单行后，编辑入口从行上移到这里（03 裁决，原有交互不丢）。 */
refs.modalRoot.addEventListener('click', (event) => {
  const edit = event.target.closest('[data-detail-edit]');
  if (!edit || state.modal !== 'holdingDetail') return;
  const localId = safeNumber(state.modalPayload && state.modalPayload.localId, 0);
  const holding = state.holdings.find((i) => i.localId === localId); if (!holding) return;
  const computed = computeHoldings().holdings.find((i) => i.localId === localId);
  const kind = edit.dataset.detailEdit;
  if (kind === 'quantity') {
    // 现金模式下持仓只能通过交易调整，点数量直接开一笔预填该股票的交易
    if (isCashModelActive()) { openModal('trade', { symbol: holding.symbol }); return; }
    openModal('quantity', { localId, name: computed ? computed.name : holding.symbol, value: holding.quantity }); return;
  }
  if (kind === 'tax') { openModal('tax', { localId, name: computed ? computed.name : holding.symbol, value: holding.taxRateOverride }); return; }
  if (kind === 'dividend') openModal('dividend', { localId, name: computed ? computed.name : holding.symbol, currency: computed ? computed.currency : 'HKD', value: holding.dividendPerShareTtmOverride });
});

/* ── 二级页左缘右滑返回 ──
   只从屏幕左缘起手；横向意图明确后 1:1 跟手，并结合距离和释放速度决定返回。 */
const EDGE_BACK_START_PX = 28;
const EDGE_BACK_INTENT_PX = 10;
const EDGE_BACK_MIN_DISTANCE_PX = 72;
const EDGE_BACK_MIN_VELOCITY = 520;
let activeEdgeBack = null;

function getActivePageElement() {
  return refs.pageViews.find((view) => !view.hidden) || null;
}

function clearEdgeBackStyles(page) {
  if (!page) return;
  page.style.transform = '';
  page.style.opacity = '';
  page.style.willChange = '';
}

function settleEdgeBack(commit) {
  if (!activeEdgeBack) return;
  const gesture = activeEdgeBack;
  activeEdgeBack = null;
  const page = gesture.page;
  if (!gesture.dragging) { clearEdgeBackStyles(page); return; }
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const startX = Math.max(0, gesture.lastX - gesture.startX);
  const endX = commit ? window.innerWidth : 0;
  const animation = page.animate([
    { transform: reducedMotion ? 'none' : `translate3d(${startX}px, 0, 0)`, opacity: String(Math.max(0.72, 1 - startX / window.innerWidth * 0.24)) },
    { transform: reducedMotion ? 'none' : `translate3d(${endX}px, 0, 0)`, opacity: commit ? '0.76' : '1' }
  ], { duration: reducedMotion ? 1 : (commit ? 190 : 220), easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards' });
  animation.finished.then(() => {
    animation.cancel();
    clearEdgeBackStyles(page);
    if (commit) navigateBack();
  }).catch(() => clearEdgeBackStyles(page));
}

document.addEventListener('touchstart', (event) => {
  if (state.activePage === 'home' || state.modal || event.touches.length !== 1) return;
  const touch = event.touches[0];
  if (touch.clientX > EDGE_BACK_START_PX) return;
  const page = getActivePageElement();
  if (!page) return;
  page.getAnimations().forEach((animation) => animation.cancel());
  activeEdgeBack = {
    page,
    startX: touch.clientX,
    startY: touch.clientY,
    lastX: touch.clientX,
    lastTime: performance.now(),
    velocityX: 0,
    dragging: false
  };
}, { passive: true, capture: true });

document.addEventListener('touchmove', (event) => {
  if (!activeEdgeBack || event.touches.length !== 1) return;
  const touch = event.touches[0];
  const dx = touch.clientX - activeEdgeBack.startX;
  const dy = touch.clientY - activeEdgeBack.startY;
  if (!activeEdgeBack.dragging) {
    if (Math.abs(dx) < EDGE_BACK_INTENT_PX && Math.abs(dy) < EDGE_BACK_INTENT_PX) return;
    if (dx <= 0 || Math.abs(dy) >= Math.abs(dx)) { activeEdgeBack = null; return; }
    activeEdgeBack.dragging = true;
    activePagePull = null;
    mutable.activeHoldingSwipe = null;
    activeEdgeBack.page.style.willChange = 'transform, opacity';
  }
  if (event.cancelable) event.preventDefault();
  const now = performance.now();
  const elapsed = Math.max(1, now - activeEdgeBack.lastTime);
  activeEdgeBack.velocityX = (touch.clientX - activeEdgeBack.lastX) / elapsed * 1000;
  activeEdgeBack.lastX = touch.clientX;
  activeEdgeBack.lastTime = now;
  const distance = Math.max(0, dx);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  activeEdgeBack.page.style.transform = reducedMotion ? 'none' : `translate3d(${distance}px, 0, 0)`;
  activeEdgeBack.page.style.opacity = String(Math.max(0.72, 1 - distance / window.innerWidth * 0.24));
}, { passive: false, capture: true });

document.addEventListener('touchend', () => {
  if (!activeEdgeBack) return;
  const distance = Math.max(0, activeEdgeBack.lastX - activeEdgeBack.startX);
  settleEdgeBack(distance >= Math.min(EDGE_BACK_MIN_DISTANCE_PX, window.innerWidth * 0.23)
    || (distance >= 36 && activeEdgeBack.velocityX >= EDGE_BACK_MIN_VELOCITY));
}, { passive: true, capture: true });

document.addEventListener('touchcancel', () => settleEdgeBack(false), { passive: true, capture: true });

/* ── 首页 / 持仓页下拉刷新 ──
   顶部下拉超过阈值松手即刷新；指示器随拉动渐显并旋转，刷新中持续转圈。
   仅支持页面在顶部、无弹窗、非刷新中时接管纵向手势。 */
const PULL_TRIGGER_PX = 56;
const PULL_MAX_PX = 88;
const PULL_HOLD_PX = 44;
const PULL_RESISTANCE = 0.45;
let activePagePull = null;

function getPullIndicator(page) {
  return page === 'holdings' ? refs.holdingsPullIndicator : refs.homePullIndicator;
}

function setPagePullDistance(page, distance, opts = {}) {
  const el = getPullIndicator(page);
  if (!el) return;
  el.classList.toggle('is-dragging', opts.dragging === true);
  el.classList.toggle('is-armed', distance >= PULL_TRIGGER_PX);
  el.style.height = `${Math.max(0, distance)}px`;
  el.style.setProperty('--pull-progress', Math.min(1, distance / PULL_TRIGGER_PX).toFixed(3));
}

document.addEventListener('touchstart', (event) => {
  if (!['home', 'holdings'].includes(state.activePage) || state.modal || state.syncing) return;
  if (window.scrollY > 0 || event.touches.length !== 1) return;
  activePagePull = { page: state.activePage, startY: event.touches[0].clientY, distance: 0, pulling: false };
}, { passive: true });

document.addEventListener('touchmove', (event) => {
  if (!activePagePull) return;
  const dy = event.touches[0].clientY - activePagePull.startY;
  if (!activePagePull.pulling) {
    if (dy < -8 || window.scrollY > 0) { activePagePull = null; return; }
    if (dy < 8) return;
    activePagePull.pulling = true;
  }
  if (event.cancelable) event.preventDefault();
  activePagePull.distance = Math.min(PULL_MAX_PX, Math.max(0, dy) * PULL_RESISTANCE);
  setPagePullDistance(activePagePull.page, activePagePull.distance, { dragging: true });
}, { passive: false });

async function settlePagePull() {
  if (!activePagePull) return;
  const pull = activePagePull;
  const triggered = pull.pulling && pull.distance >= PULL_TRIGGER_PX;
  const wasPulling = pull.pulling;
  activePagePull = null;
  if (!wasPulling) return;
  if (!triggered) { setPagePullDistance(pull.page, 0); return; }
  const el = getPullIndicator(pull.page);
  if (el) el.classList.add('is-refreshing');
  setPagePullDistance(pull.page, PULL_HOLD_PX);
  try { await refreshMarketData({ silent: false }); }
  finally {
    if (el) el.classList.remove('is-refreshing');
    setPagePullDistance(pull.page, 0);
  }
}

document.addEventListener('touchend', () => { void settlePagePull(); }, { passive: true });
document.addEventListener('touchcancel', () => { void settlePagePull(); }, { passive: true });

/* ── Touch / Swipe ── */
refs.stockList.addEventListener('touchstart', (event) => {
  if (!isHoldingSwipeEnabled() || event.touches.length !== 1) return;
  const w = event.target.closest('.holding-swipe'), c = event.target.closest('.holding-card');
  if (!w || !c) return;
  const opened = refs.stockList.querySelector('.holding-swipe.is-swipe-open');
  if (opened && opened !== w) closeHoldingSwipe(opened);
  const t = event.touches[0];
  mutable.activeHoldingSwipe = { wrapper: w, startX: t.clientX, startY: t.clientY, startOffset: getHoldingSwipeOffset(w), dragging: false, didSwipe: false };
}, { passive: true });

refs.stockList.addEventListener('touchmove', (event) => {
  if (!mutable.activeHoldingSwipe || !isHoldingSwipeEnabled()) return;
  const t = event.touches[0], dx = t.clientX - mutable.activeHoldingSwipe.startX, dy = t.clientY - mutable.activeHoldingSwipe.startY;
  if (!mutable.activeHoldingSwipe.dragging) { if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; if (Math.abs(dy) > Math.abs(dx)) { mutable.activeHoldingSwipe = null; return; } mutable.activeHoldingSwipe.dragging = true; mutable.activeHoldingSwipe.didSwipe = true; }
  event.preventDefault(); setHoldingSwipeOffset(mutable.activeHoldingSwipe.wrapper, mutable.activeHoldingSwipe.startOffset - dx);
}, { passive: false });

function settleHoldingSwipe() {
  if (!mutable.activeHoldingSwipe) return;
  const w = mutable.activeHoldingSwipe.wrapper;
  if (mutable.activeHoldingSwipe.didSwipe) mutable.suppressHoldingClickUntil = Date.now() + SWIPE_SUPPRESS_CLICK_MS;
  if (mutable.activeHoldingSwipe.dragging && getHoldingSwipeOffset(w) >= HOLDING_SWIPE_OPEN_THRESHOLD) openHoldingSwipe(w); else closeHoldingSwipe(w);
  mutable.activeHoldingSwipe = null;
}
refs.stockList.addEventListener('touchend', settleHoldingSwipe, { passive: true });
refs.stockList.addEventListener('touchcancel', settleHoldingSwipe, { passive: true });

/* ── Modal click delegation ── */
refs.modalRoot.addEventListener('click', (event) => {
  const cf = event.target.closest('[data-cash-flow-type]'); if (cf) { setModalCashFlowTypeSelection(cf.dataset.cashFlowType); return; }
  const bb = event.target.closest('[data-bucket-option]'); if (bb) { setModalBucketSelection(bb.dataset.bucketOption); return; }
  // 打新主抽屉里点在途那行 → 开卖出抽屉
  const ipoSell = event.target.closest('[data-ipo-sell]');
  if (ipoSell) { openModal('ipoSell', { roundId: ipoSell.dataset.ipoSell }); return; }
  const ts = event.target.closest('[data-trade-side]'); if (ts) { setModalTradeSideSelection(ts.dataset.tradeSide); return; }
  const dc = event.target.closest('[data-dividend-currency]'); if (dc) { setReceiptCurrency(dc.dataset.dividendCurrency); return; }
  const a = event.target.closest('[data-modal-action]'); if (!a) return;
  const t = a.dataset.modalAction;
  if (t === 'toggle-dividend-received') { toggleReceiptConfirmed(); return; }
  if (t === 'confirm-dividend') { toggleDividendConfirm(a.dataset.sourceId); return; }
  if (t === 'pick-fund-symbol') { selectFundamentalsSymbol(a.dataset.symbol); closeModal(); return; }
  if (t === 'edit-dividend-ledger') {
    const returnMonth = state.modal === 'monthDetail'
      ? Math.floor(safeNumber(state.modalPayload && state.modalPayload.month, 0)) : 0;
    openModal('dividendLedger', { sourceId: a.dataset.sourceId, returnMonth });
    return;
  }
  if (t === 'sort-holdings') { applyHoldingSortSelection(a.dataset.sortField); closeModal(); return; }
  if (t === 'open-trade') { openModal('trade'); return; }
  // 打新走独立台账：不碰代码识别与持仓，只认名称与金额
  if (t === 'open-ipo-trade') { openModal('ipo'); return; }
  // 持仓详情里的交易键：带着代码直接开交易抽屉（现金模式下点「当前持股」是同一含义）
  if (t === 'open-trade-for-holding') { openModal('trade', { symbol: a.dataset.symbol }); return; }
  if (t === 'open-cash-flow') { openModal('cashFlow'); return; }
  if (t === 'open-current-cash') { openModal('openingCash'); return; }
  if (t === 'save-share-card') { generateAnnualShareCard(); return; }
  if (t === 'close' || t === 'cancel') { closeModal(); return; }
  if (t === 'delete-yearly-manual') { handleModalDelete(); return; }
  if (t === 'delete-record') { handleModalDelete(); return; }
  if (t === 'delete-dividend-ledger') { handleModalDelete(); return; }
  if (t === 'save') handleModalSave();
});

refs.modalRoot.addEventListener('input', (event) => {
  if (event.target && event.target.id === 'modalTradeSymbolInput') updateTradeQuoteInfo();
  // 成交额随股数/成交价/费用边打边折算
  if (event.target && ['modalTradeSharesInput', 'modalTradePriceInput', 'modalTradeFeeInput'].includes(event.target.id)) updateTradeAmountInfo();
  // 实收金额边打边折算，让读者当场看见入账人民币是多少
  if (event.target && event.target.id === 'modalDividendNetInput') updateReceiptConversion();
  // 打新：缴款额与卖出收益同样边打边折算
  if (event.target && ['modalIpoSharesInput', 'modalIpoCostInput'].includes(event.target.id)) updateIpoAmountInfo();
  if (event.target && ['modalIpoSellSharesInput', 'modalIpoSellPriceInput'].includes(event.target.id)) updateIpoSellAmountInfo();
  syncZenEditWidth(event.target);
});

/* ── Boot ── */
async function boot() {
  try {
    applySnapshot(createDefaultSnapshot()); restoreState();
    const healed = migrateIpoTradesToRounds() + pruneOrphanHoldings() + pruneIgnoredDividendLedgerRows();
    if (healed > 0) saveState();
    // 地址里带 #页面名 时直接进那一页；并把当前页登记为历史的起点
    const linkedPage = pageFromHash();
    if (linkedPage) state.activePage = linkedPage;
    window.history.replaceState({ page: state.activePage, dividendViewYear: null, depth: 0 }, '', pageUrl(state.activePage));
    renderApp();
  }
  catch (error) { console.error('boot render failed, resetting to defaults:', error); applySnapshot(createDefaultSnapshot()); saveState(); renderApp(); }
  await cleanupLegacyCaches();
  void Promise.all([loadFundamentals(), loadReportCalendar()])
    .then(() => renderApp({ animateBucketDetail: false, animateHoldings: false }));
  await refreshMarketData({ silent: true });
}

boot();
