import {
  state, refs, saveState, showToast, setCurrentCashBalance, invalidateComputeCache,
  ignoreDividendLedgerEntry, addRecordTombstone, removeRecordTombstone, adjustCashForRecordChange
} from './state.js';
import { loadTencentQuoteBatch } from './network.js';
import {
  safeNumber, escapeHtml, normalizeSymbol, sanitizePerShareOverrideInput,
  mergeQuotes, sanitizeCashFlowEntry, sanitizeTradeEntry, formatDateLabel,
  resolveQuoteCurrency, resolveFxRate, resolveEffectivePayDate, isShSubscriptionSymbol,
  sanitizeIpoRoundEntry
} from './utils.js';
import { LABELS, MASK_AMOUNT } from './constants.js';
import {
  renderSavedStateQuietly, buildDividendMonthDetail, formatDisplayMoney, getAnnualShareCardMarkup
} from './render.js';
import {
  inferQuote, computeHoldings, computeIncomeSummary,
  getDividendCashImpactCny, getCashFlowCashImpactCny, getTradeCashImpactCny, validateTradeInventory,
  convertReceiptToCny, computeIpoRounds, getIpoBuyCashImpactCny, getIpoSellCashImpactCny
} from './compute.js';
import { getFundamentalsPickerModel } from './fundamentals.js';
import { getDividendChangeReview } from './diagnostics.js';
import { archiveCompletedYears } from './revenue.js';

let _keydownHandler = null;
let _quoteFetchTimer = null;
const _quoteFetchAttempted = new Set();

export function openModal(type, payload = {}) {
  if (_keydownHandler) document.removeEventListener('keydown', _keydownHandler, true);
  state.modal = type; state.modalPayload = payload;
  document.body.classList.add('modal-open');
  renderModal();
  _keydownHandler = handleModalKeydown;
  document.addEventListener('keydown', _keydownHandler, true);
  requestAnimationFrame(() => {
    const input = refs.modalRoot.querySelector('.modal-input');
    if (input) { input.focus({ preventScroll: true }); if (input.type !== 'number') input.select(); }
  });
}

function handleModalKeydown(event) {
  if (!state.modal) return;
  if (event.key === 'Escape') { event.preventDefault(); closeModal(); return; }
  if (event.key === 'Enter') { event.preventDefault(); handleModalSave(); }
}

const MODAL_CLOSE_FALLBACK_MS = 420;

export function closeModal() {
  if (_keydownHandler) { document.removeEventListener('keydown', _keydownHandler, true); _keydownHandler = null; }
  if (_quoteFetchTimer) { window.clearTimeout(_quoteFetchTimer); _quoteFetchTimer = null; }
  _quoteFetchAttempted.clear();
  const mask = refs.modalRoot.querySelector('.modal-mask'), sheet = refs.modalRoot.querySelector('.modal-sheet');
  if (mask && sheet) {
    mask.classList.add('is-closing'); sheet.classList.add('is-closing');
    /* 收尾不能只等 animationend：页面在后台、系统关了动效或动画被打断时它不会触发，
       抽屉就永远关不掉。加一个兜底定时器，谁先到谁收尾，且只收一次；
       期间若已经开了新抽屉（sheet 不再挂在文档里），就不要动它。 */
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (!sheet.isConnected) return;
      state.modal = null; state.modalPayload = null; document.body.classList.remove('modal-open'); refs.modalRoot.innerHTML = '';
    };
    sheet.addEventListener('animationend', finish, { once: true });
    window.setTimeout(finish, MODAL_CLOSE_FALLBACK_MS);
  } else { state.modal = null; state.modalPayload = null; document.body.classList.remove('modal-open'); refs.modalRoot.innerHTML = ''; }
}

// f6059cb 清死代码时误删了这个处理器，归入开关死了两天——恢复原文，不是新逻辑
export function setModalBucketSelection(next) {
  const bucket = next === 'income' ? 'income' : 'core';
  const input = document.getElementById('modalBucketInput'); if (input) input.value = bucket;
  Array.from(document.querySelectorAll('[data-bucket-option]')).forEach((b) => {
    const a = b.dataset.bucketOption === bucket; b.classList.toggle('is-active', a); b.setAttribute('aria-pressed', a ? 'true' : 'false');
  });
}

export function setModalCashFlowTypeSelection(next) {
  const type = next === 'withdrawal' ? 'withdrawal' : 'deposit';
  state.modalPayload = { ...(state.modalPayload || {}), type };
  const input = document.getElementById('modalCashFlowTypeInput'); if (input) input.value = type;
  Array.from(document.querySelectorAll('[data-cash-flow-type]')).forEach((b) => {
    const a = b.dataset.cashFlowType === type; b.classList.toggle('is-active', a); b.setAttribute('aria-pressed', a ? 'true' : 'false');
  });
}

export function setModalTradeSideSelection(next) {
  const side = next === 'sell' ? 'sell' : 'buy';
  state.modalPayload = { ...(state.modalPayload || {}), side };
  const input = document.getElementById('modalTradeSideInput'); if (input) input.value = side;
  Array.from(document.querySelectorAll('[data-trade-side]')).forEach((b) => {
    const a = b.dataset.tradeSide === side; b.classList.toggle('is-active', a); b.setAttribute('aria-pressed', a ? 'true' : 'false');
  });
}

function getDefaultManualYear() {
  return new Date().getFullYear() - 1;
}

function getTodayLabel() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDividendCashDate(entry) {
  return formatDateLabel(entry && (entry.receivedDate || entry.payDate || entry.exDate));
}

function createRecordId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getManualModalValue(key) {
  const value = state.modalPayload && state.modalPayload[key];
  return value === null || value === undefined ? '' : String(value);
}

function getDividendLedgerEntryBySourceId(sourceId) {
  return state.dividendLedger.find((entry) => entry && entry.sourceId === sourceId) || null;
}

function getCashFlowPayload() {
  if (!state.modalPayload || !state.modalPayload.id) return null;
  return state.cashFlows.find((entry) => entry && entry.id === state.modalPayload.id) || state.modalPayload;
}

function getTradePayload() {
  if (!state.modalPayload || !state.modalPayload.id) return null;
  const stored = state.trades.find((entry) => entry && entry.id === state.modalPayload.id);
  return stored ? { ...stored, ...state.modalPayload } : state.modalPayload;
}

// 按代码自动判定币种：.HK→港元，.SH/.SZ 或纯 6 位数字→人民币，纯字母（美股）→美元。
function detectTradeCurrency(symbol) {
  const s = normalizeSymbol(symbol);
  if (/\.HK$/i.test(s)) return 'HKD';
  if (/\.(SS|SH|SZ)$/i.test(s) || /^\d{6}$/.test(s)) return 'CNY';
  const quote = inferQuote(s);
  const known = String(quote.currency || '').trim().toUpperCase();
  if (known === 'CNY' || known === 'USD' || known === 'HKD') return known;
  if (/^[A-Z][A-Z.]*$/.test(s)) return 'USD';
  return resolveQuoteCurrency(quote, s);
}

/* 交易抽屉的识别行（定稿图：「{公司名} · {币种} · 现价 x · 汇率 x」）。
   币种由代码自动判定，汇率取当天行情；人民币标的不赘述汇率。 */
function buildTradeQuoteInfoText(symbol) {
  const s = normalizeSymbol(symbol);
  if (!s) return '输入代码后自动识别币种与现价';
  // 申购代码不是上市证券，行情系统查无此码；点破并指路，别让人以为是识别坏了
  if (isShSubscriptionSymbol(s)) return '沪市申购代码，无行情。建议用上市代码录入（转债 11 开头 / 新股 6 开头），成交价手动填写';
  const currency = detectTradeCurrency(s);
  const quote = inferQuote(s);
  const price = safeNumber(quote.price, 0);
  const name = quote.name && quote.name !== s ? quote.name : s;
  if (price <= 0) return `${name} · ${currency} · 未识别到行情，成交价请手动填写`;
  if (currency === 'CNY') return `${name} · CNY · 现价 ${price}`;
  return `${name} · ${currency} · 现价 ${price} · 汇率 ${resolveFxRate(currency, state.rates).toFixed(4)}`;
}

// 代码还没填时不硬编一个币种，标签退回「成交价」
function getTradePriceLabel(symbol) {
  const s = normalizeSymbol(symbol);
  return s ? `成交价（${detectTradeCurrency(s)}）` : '成交价';
}

/* 成交额折算行：股数 × 成交价 按当天汇率折人民币。
   定稿图把费用写进括号里的「含费用」，但费用并不含在折算额内，
   这里分成两段如实说，免得读者以为 ¥ 数已经把手续费算进去了。 */
export function updateTradeAmountInfo() {
  const line = document.getElementById('modalTradeAmountInfo');
  if (!line) return;
  const symbolInput = document.getElementById('modalTradeSymbolInput');
  const currency = detectTradeCurrency(symbolInput ? symbolInput.value : '');
  const label = document.getElementById('modalTradePriceLabel');
  if (label) label.textContent = getTradePriceLabel(symbolInput ? symbolInput.value : '');
  const shares = Math.max(0, safeNumber(document.getElementById('modalTradeSharesInput').value, 0));
  const price = Math.max(0, safeNumber(document.getElementById('modalTradePriceInput').value, 0));
  const fee = Math.max(0, safeNumber(document.getElementById('modalTradeFeeInput')?.value, 0));
  if (shares <= 0 || price <= 0) {
    line.textContent = '填入股数与成交价后自动折算成交额';
    return;
  }
  const gross = shares * price;
  const cny = gross * resolveFxRate(currency, state.rates);
  const native = currency === 'CNY' ? '' : `${formatDisplayMoney(gross, currency)} ≈ `;
  line.innerHTML = `成交额 ${escapeHtml(native)}<b>${escapeHtml(formatDisplayMoney(cny, 'CNY'))}</b>${fee > 0 ? ` · 费用 ${escapeHtml(formatDisplayMoney(fee, 'CNY'))}` : ''}`;
}

/* 本地行情字典没命中的新代码（转债、新股都算），防抖单只去腾讯拉一次。
   拉到就并入 state.quotes 刷新识别行；拉不到静默保持「未识别到行情」，
   截图回归的 --block-external 模式下请求必失败，同样走静默分支。 */
function scheduleTradeQuoteFetch(symbol) {
  /* 先取消上一次排队的请求再判资格：逐字输入时中间态（如 5 位数字被当成港股）
     可能已排了定时器，若最终代码不该发请求（申购代码等），旧定时器不能漏网。 */
  if (_quoteFetchTimer) { window.clearTimeout(_quoteFetchTimer); _quoteFetchTimer = null; }
  if (!symbol || !/\.(SH|SZ|HK)$/.test(symbol)) return;
  if (isShSubscriptionSymbol(symbol)) return; // 申购代码查无此码，不发无谓请求
  if (safeNumber(inferQuote(symbol).price, 0) > 0) return; // 本地已有行情，无需再拉
  if (_quoteFetchAttempted.has(symbol)) return;
  _quoteFetchTimer = window.setTimeout(async () => {
    _quoteFetchTimer = null;
    _quoteFetchAttempted.add(symbol);
    try {
      const quotes = await loadTencentQuoteBatch([symbol]);
      if (!quotes[symbol]) return;
      invalidateComputeCache();
      state.quotes = mergeQuotes(state.quotes, quotes);
      const input = document.getElementById('modalTradeSymbolInput');
      if (input && normalizeSymbol(input.value) === symbol) updateTradeQuoteInfo();
    } catch (_) { /* 静默：识别行维持手动填写提示 */ }
  }, 500);
}

// 股票代码输入变化时，刷新行情提示，并在新增交易且价格为空时自动带出现价。
export function updateTradeQuoteInfo() {
  const input = document.getElementById('modalTradeSymbolInput');
  const info = document.getElementById('modalTradeQuoteInfo');
  if (!input || !info) return;
  const symbol = normalizeSymbol(input.value);
  info.textContent = buildTradeQuoteInfoText(symbol);
  const priceInput = document.getElementById('modalTradePriceInput');
  const isNew = !(state.modalPayload && state.modalPayload.id);
  if (priceInput && isNew && !priceInput.value) {
    const price = safeNumber(inferQuote(symbol).price, 0);
    if (price > 0) priceInput.value = String(price);
  }
  scheduleTradeQuoteFetch(symbol); // 自带资格判断；每次键入都会先取消上一次排队的请求
  updateTradeAmountInfo();
}

/* 05-单字段编辑抽屉：基准股数 / 税率 / 每股股息 / 负债共用一套形制。
   金线托底的大号输入 + 取消／保存两个文字键；税率纯手填，不给快捷选项。
   input 的 id 与旧版一致，handleModalSave 的取值链路不变。 */
const FIELD_EDIT_SHEETS = {
  quantity: { title: '基准股数', unit: '股', inputId: 'modalQuantityInput', placeholder: LABELS.quantityPlaceholder },
  tax: { title: '股息税率', unit: '%', inputId: 'modalTaxInput', placeholder: LABELS.taxPlaceholder },
  dividend: { title: '每股股息', unit: '', inputId: 'modalDividendInput', placeholder: LABELS.dividendPerSharePlaceholder },
  liability: { title: '负债', unit: '元', inputId: 'modalLiabilityInput', placeholder: LABELS.liabilityPlaceholder }
};

function getFieldEditNote(type) {
  const name = (state.modalPayload && state.modalPayload.name) || '';
  if (type === 'quantity') return [`${name} · 交易起点的持股`, '当前持股 = 基准 + 之后的交易回放'];
  if (type === 'tax') return [`${name} · 按实际预扣税率填写`, '留空表示未知，计算时暂按 0% 估算'];
  if (type === 'dividend') return [`${name} · 每股 TTM 股息`, '按股票原币输入，留空则回到自动行情'];
  return ['净资产 = 股票市值 + 现金 − 负债', '没有负债就填 0'];
}

/* input 没法按内容自动收宽（field-sizing 在 iOS Safari 还不能用），
   金线要像定稿图那样贴着数字就得自己算宽度。数字是 tabular-nums，
   1ch 正好是一个数位宽，按字符数给 ch 即可，各浏览器一致。 */
export function getZenEditWidthCh(value) {
  return Math.max(3, String(value === null || value === undefined ? '' : value).length);
}

export function syncZenEditWidth(input) {
  if (!input || !(input.classList.contains('zen-edit-field') || input.classList.contains('zen-rc-amount') || input.classList.contains('zen-form-amount'))) return;
  input.style.width = `${getZenEditWidthCh(input.value)}ch`;
}

function renderFieldEditModal() {
  const spec = FIELD_EDIT_SHEETS[state.modal];
  const payload = state.modalPayload || {};
  const unit = state.modal === 'dividend' && payload.currency ? String(payload.currency) : spec.unit;
  const value = payload.value === null || payload.value === undefined ? '' : String(payload.value);
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--edit" role="dialog" aria-modal="true" aria-labelledby="zenSheetTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenSheetTitle">${escapeHtml(spec.title)}</span>
        <p class="zen-sheet-note">${getFieldEditNote(state.modal).map((line) => escapeHtml(line)).join('<br>')}</p>
      </div>
      <div class="zen-edit-input">
        <span class="zen-edit-value"><input id="${spec.inputId}" class="modal-input zen-edit-field" type="number" inputmode="decimal" style="width:${getZenEditWidthCh(value)}ch" value="${escapeHtml(value)}" placeholder="${escapeHtml(spec.placeholder)}" aria-label="${escapeHtml(spec.title)}">${unit ? `<em class="zen-edit-unit">${escapeHtml(unit)}</em>` : ''}<i class="zen-edit-line" aria-hidden="true"></i></span>
      </div>
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
        <button class="zen-key zen-key--save" type="button" data-modal-action="save">保 存<i class="zen-key-dot" aria-hidden="true"></i></button>
      </div>
    </section>`;
}

/* 口径说明（信息收敛 2026-08）：界面不解释算法，解释收进点按。
   payload = { title, lines[] }，纯展示、单键关闭。 */
function renderMethodInfoModal() {
  const payload = state.modalPayload || {};
  const lines = Array.isArray(payload.lines) ? payload.lines : [];
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--method" role="dialog" aria-modal="true" aria-labelledby="zenSheetTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title"><span class="zen-sheet-title-text" id="zenSheetTitle">${escapeHtml(payload.title || '口径说明')}</span></div>
      <div class="zen-method-lines">${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</div>
      <div class="zen-sheet-actions"><button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button></div>
    </section>`;
}

function renderModal() {
  if (!state.modal) { refs.modalRoot.innerHTML = ''; return; }
  if (FIELD_EDIT_SHEETS[state.modal]) { renderFieldEditModal(); return; }
  if (state.modal === 'methodInfo') { renderMethodInfoModal(); return; }
  if (state.modal === 'monthDetail') { renderMonthDetailModal(); return; }
  if (state.modal === 'dividendLedger') { renderDividendLedgerModal(); return; }
  if (state.modal === 'holdingDetail') { renderHoldingDetailModal(); return; }
  if (state.modal === 'yearlyManual') { renderYearlyManualModal(); return; }
  if (state.modal === 'annualShare') { renderAnnualShareModal(); return; }
  if (state.modal === 'diagnostics') { renderDiagnosticsModal(); return; }
  if (state.modal === 'fundPicker') { renderFundPickerModal(); return; }
  if (state.modal === 'quickAdd') { renderQuickAddModal(); return; }
  if (state.modal === 'sortHoldings') { renderSortHoldingsModal(); return; }
  if (state.modal === 'trade') { renderTradeModal(); return; }
  if (state.modal === 'ipo') { renderIpoModal(); return; }
  if (state.modal === 'ipoSell') { renderIpoSellModal(); return; }
  if (state.modal === 'cashFlow') { renderCashFlowModal(); return; }
  if (state.modal === 'openingCash') { renderOpeningCashModal(); return; }
  // 全部抽屉均已走 zen 形制；未知 modal 名视为程序错误，清空兜底。
  refs.modalRoot.innerHTML = '';
}

/* ══════════════════════════════════════════════════════════════════
   E 簇抽屉 · 14-记一笔 / 15-交易 / 16-出入金（＋当前现金校准）
   按 designs/禅意UI/ 下 14–16 三个文件夹的 定稿图.html 重排。
   共用形制：22px 顶圆角、32×3 把手、无色块按钮、居中三键（金点在保存）。
   ══════════════════════════════════════════════════════════════════ */

/* 二选一：文字 + 4px 金点选中，与全局选中记号同一套。
   隐藏 input 的 id 与旧版一致，handleModalSave 的取值链路不变。 */
function renderZenSeg(hiddenId, value, options) {
  return `<span class="zen-seg">${options.map((option) => `<button class="zen-seg-key${option.value === value ? ' is-active' : ''}" type="button" ${option.dataAttr}="${escapeHtml(option.value)}" aria-pressed="${option.value === value ? 'true' : 'false'}">${escapeHtml(option.label)}<i class="zen-seg-dot" aria-hidden="true"></i></button>`).join('')}</span><input id="${hiddenId}" type="hidden" value="${escapeHtml(value)}">`;
}

function renderZenSheetActions({ deletable = false } = {}) {
  return `<div class="zen-sheet-actions">
        ${deletable ? '<button class="zen-key zen-key--delete" type="button" data-modal-action="delete-record">删 除</button>' : ''}
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
        <button class="zen-key zen-key--save" type="button" data-modal-action="save">保 存<i class="zen-key-dot" aria-hidden="true"></i></button>
      </div>`;
}

/* 14-记一笔 · 按 designs/禅意UI/14-记一笔/定稿图.html
   三个居中选项，文案保留现有口径区分（出入金＝真实流水，当前现金＝余额快照），
   防止把校准现金误记成入金。首项下缀金点。 */
function renderQuickAddModal() {
  const option = (action, title, note, primary) => `<button class="zen-qa-option${primary ? ' is-primary' : ''}" type="button" data-modal-action="${action}">
        <strong>${escapeHtml(title)}${primary ? '<i class="zen-qa-dot" aria-hidden="true"></i>' : ''}</strong>
        <span>${escapeHtml(note)}</span>
      </button>`;
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--quick" role="dialog" aria-modal="true" aria-labelledby="zenQuickTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenQuickTitle">记一笔</span>
      </div>
      <div class="zen-qa-options">
        ${option('open-trade', '交 易', '买入 / 卖出一笔股票', true)}
        ${option('open-ipo-trade', '打 新', '中签缴款 / 上市卖出，自动计入打新收益', false)}
        ${option('open-cash-flow', '出 入 金', '真实的资金转入 / 转出', false)}
        ${option('open-current-cash', '当 前 现 金', '直接校准券商的现金余额（不产生流水）', false)}
      </div>
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
      </div>
    </section>`;
}

/* 持仓排序抽屉：三个字段一目了然，点当前字段翻转升降，点其他字段按其降序重排。
   旧版是单按钮 6 态循环，找到目标状态最多要点五次。 */
function renderSortHoldingsModal() {
  const directionText = state.sortDirection === 'desc' ? '从高到低' : '从低到高';
  const option = (field, title) => {
    const isActive = state.sortField === field;
    return `<button class="zen-qa-option${isActive ? ' is-primary' : ''}" type="button" data-modal-action="sort-holdings" data-sort-field="${field}">
        <strong>${title}${isActive ? '<i class="zen-qa-dot" aria-hidden="true"></i>' : ''}</strong>
        ${isActive ? `<span>当前 · ${directionText} · 再点切换升降</span>` : ''}
      </button>`;
  };
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--quick" role="dialog" aria-modal="true" aria-labelledby="zenSortTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenSortTitle">逐股排序</span>
        <p class="zen-sheet-note">选择排序字段</p>
      </div>
      <div class="zen-qa-options">
        ${option('marketValueCny', '市 值')}
        ${option('effectiveYield', '股 息 率')}
        ${option('netAnnualDividendCny', 'TTM 股 息')}
      </div>
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
      </div>
    </section>`;
}

/* 15-交易 · 按 designs/禅意UI/15-交易/定稿图.html
   日期 / 代码 →（识别行）→ 方向 / 股数 / 成交价（金线托底）→（成交额折算行）
   → 费用 / 归入 / 备注。字段 id 与保存链路一律沿用旧版。 */
function renderTradeModal() {
  const entry = getTradePayload();
  const symbol = normalizeSymbol((entry && entry.symbol) || (state.modalPayload && state.modalPayload.symbol) || '');
  const side = entry && entry.side === 'sell' ? 'sell' : 'buy';
  const bucket = entry && entry.bucket === 'income' ? 'income' : 'core';
  const editing = Boolean(state.modalPayload && state.modalPayload.id);
  const price = entry ? String(safeNumber(entry.price, 0)) : '';
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--form" role="dialog" aria-modal="true" aria-labelledby="zenTradeTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenTradeTitle">${editing ? '编辑交易' : '新增交易'}</span>
      </div>
      <div class="zen-form">
        <label class="zen-form-row"><span>日期</span><input id="modalTradeDateInput" class="zen-form-input" type="date" value="${escapeHtml(formatDateLabel(entry && entry.date) || getTodayLabel())}"></label>
        <label class="zen-form-row"><span>股票代码</span><input id="modalTradeSymbolInput" class="zen-form-input" type="text" value="${escapeHtml(symbol)}" placeholder="${LABELS.symbolPlaceholder}"></label>
        <p class="zen-form-hint" id="modalTradeQuoteInfo">${escapeHtml(buildTradeQuoteInfoText(symbol))}</p>
        <div class="zen-form-row"><span>方向</span>${renderZenSeg('modalTradeSideInput', side, [
          { value: 'buy', label: '买入', dataAttr: 'data-trade-side' },
          { value: 'sell', label: '卖出', dataAttr: 'data-trade-side' }
        ])}</div>
        <label class="zen-form-row"><span>股数</span><input id="modalTradeSharesInput" class="zen-form-input" type="number" inputmode="decimal" value="${escapeHtml(entry ? String(safeNumber(entry.shares, 0)) : '')}" placeholder="0"></label>
        <label class="zen-form-row"><span id="modalTradePriceLabel">${escapeHtml(getTradePriceLabel(symbol))}</span><span class="zen-form-money"><input id="modalTradePriceInput" class="zen-form-amount" type="number" inputmode="decimal" style="width:${getZenEditWidthCh(price)}ch" value="${escapeHtml(price)}" placeholder="0.00" aria-label="成交价"><i class="zen-form-line" aria-hidden="true"></i></span></label>
        <p class="zen-form-hint" id="modalTradeAmountInfo"></p>
        <label class="zen-form-row"><span>费用（CNY，可选）</span><input id="modalTradeFeeInput" class="zen-form-input" type="number" inputmode="decimal" value="${escapeHtml(entry ? String(safeNumber(entry.feeCny, 0)) : '')}" placeholder="0.00"></label>
        <div class="zen-form-row"><span>归入</span>${renderZenSeg('modalBucketInput', bucket, [
          { value: 'core', label: LABELS.core, dataAttr: 'data-bucket-option' },
          { value: 'income', label: LABELS.income, dataAttr: 'data-bucket-option' }
        ])}</div>
        <label class="zen-form-row"><span>备注</span><input id="modalTradeNoteInput" class="zen-form-input zen-form-note" type="text" value="${escapeHtml((entry && entry.note) || '')}" placeholder="可选"></label>
      </div>
      ${renderZenSheetActions({ deletable: editing })}
    </section>`;
  updateTradeAmountInfo();
}

/* ══ 打新台账 ══
   打新是「一笔钱出去、几周后一笔钱回来」，代码/行情/持仓机制全是噪音——
   申购代码无行情、上市还要换码，走识别侧只会一路带毛刺。这里只认名称与金额。 */

function getIpoRoundModel(id) {
  return computeIpoRounds().rounds.find((round) => round.id === id) || null;
}

function formatIpoDayCount(round) {
  const start = Date.parse(`${round.buyDate}T00:00:00`);
  if (!Number.isFinite(start)) return '';
  const days = Math.max(0, Math.round((Date.now() - start) / 86400000));
  return `${days} 天`;
}

/* 主抽屉：在途轮列在最上（点进去卖出），下面永远是新建表单。
   带 id 时是编辑模式，只留表单与删除键。 */
function renderIpoModal() {
  const editingId = state.modalPayload && state.modalPayload.id;
  const editing = Boolean(editingId);
  const round = editing ? getIpoRoundModel(editingId) : null;
  const model = computeIpoRounds();
  const openList = !editing && model.openRounds.length
    ? `<div class="zen-ipo-open">
        <div class="sec-head"><span class="sec-label">在 途</span><span class="sec-aside">${model.openRounds.length} 轮 · ${escapeHtml(formatDisplayMoney(model.inTransitCostCny, 'CNY'))}</span></div>
        ${model.openRounds.map((item) => `<button class="zen-ipo-row" type="button" data-ipo-sell="${escapeHtml(item.id)}">
          <span class="zen-ipo-row-main"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(String(item.remainingShares))} 股 · 成本 ${escapeHtml(formatDisplayMoney(item.remainingCostCny, 'CNY'))} · ${escapeHtml(formatIpoDayCount(item))}</small></span>
          <span class="zen-ipo-row-go" aria-hidden="true">卖出 ›</span>
        </button>`).join('')}
      </div>`
    : '';
  const cost = round ? String(safeNumber(round.costPerShare, 0)) : '';
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--form" role="dialog" aria-modal="true" aria-labelledby="zenIpoTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenIpoTitle">${editing ? '编辑打新' : '打 新'}</span>
        ${editing ? '' : '<p class="zen-sheet-note">中签缴款记一笔，上市卖出点在途那行</p>'}
      </div>
      ${openList}
      <div class="zen-form">
        ${openList ? '<div class="sec-head"><span class="sec-label">新 一 轮</span><span class="sec-aside"></span></div>' : ''}
        <label class="zen-form-row"><span>名称</span><input id="modalIpoNameInput" class="zen-form-input" type="text" value="${escapeHtml((round && round.name) || '')}" placeholder="长鑫科技 / 某某转债"></label>
        <label class="zen-form-row"><span>缴款日</span><input id="modalIpoDateInput" class="zen-form-input" type="date" value="${escapeHtml((round && round.buyDate) || getTodayLabel())}"></label>
        <label class="zen-form-row"><span>股数</span><input id="modalIpoSharesInput" class="zen-form-input" type="number" inputmode="decimal" value="${escapeHtml(round ? String(safeNumber(round.shares, 0)) : '')}" placeholder="0"></label>
        <label class="zen-form-row"><span>每股成本（CNY）</span><span class="zen-form-money"><input id="modalIpoCostInput" class="zen-form-amount" type="number" inputmode="decimal" style="width:${getZenEditWidthCh(cost)}ch" value="${escapeHtml(cost)}" placeholder="0.00" aria-label="每股成本"><i class="zen-form-line" aria-hidden="true"></i></span></label>
        <p class="zen-form-hint" id="modalIpoAmountInfo"></p>
        <label class="zen-form-row"><span>备注</span><input id="modalIpoNoteInput" class="zen-form-input zen-form-note" type="text" value="${escapeHtml((round && round.note) || '')}" placeholder="可选"></label>
      </div>
      ${renderZenSheetActions({ deletable: editing })}
    </section>`;
  updateIpoAmountInfo();
}

export function updateIpoAmountInfo() {
  const line = document.getElementById('modalIpoAmountInfo');
  if (!line) return;
  const shares = Math.max(0, safeNumber(document.getElementById('modalIpoSharesInput')?.value, 0));
  const cost = Math.max(0, safeNumber(document.getElementById('modalIpoCostInput')?.value, 0));
  if (shares <= 0 || cost <= 0) { line.textContent = '填入股数与每股成本后自动折算缴款额'; return; }
  line.innerHTML = `缴款额 <b>${escapeHtml(formatDisplayMoney(shares * cost, 'CNY'))}</b>`;
}

/* 卖出抽屉：一轮可以分几次卖，剩余股数归零即这轮结束。 */
function renderIpoSellModal() {
  const payload = state.modalPayload || {};
  const round = getIpoRoundModel(payload.roundId);
  if (!round) {
    refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
      <section class="modal-sheet zen-sheet zen-sheet--form" role="dialog" aria-modal="true">
        <div class="zen-sheet-handle" aria-hidden="true"></div>
        <div class="zen-sheet-title"><span class="zen-sheet-title-text">卖出</span><p class="zen-sheet-note">未找到这一轮打新</p></div>
        <div class="zen-sheet-actions"><button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button></div>
      </section>`;
    return;
  }
  const sell = payload.sellId ? round.sells.find((item) => item.id === payload.sellId) || null : null;
  const editing = Boolean(sell);
  // 新增时默认卖光剩余；编辑时回填原值（该笔股数已计入 soldShares，要加回来才是可用上限）
  const defaultShares = editing ? sell.shares : round.remainingShares;
  const price = sell ? String(safeNumber(sell.price, 0)) : '';
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--form" role="dialog" aria-modal="true" aria-labelledby="zenIpoSellTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenIpoSellTitle">${escapeHtml(round.name)}</span>
        <p class="zen-sheet-note">剩余 ${escapeHtml(String(round.remainingShares))} 股 · 成本 ${escapeHtml(formatDisplayMoney(round.costPerShare, 'CNY'))}/股</p>
      </div>
      <div class="zen-form">
        <label class="zen-form-row"><span>卖出日</span><input id="modalIpoSellDateInput" class="zen-form-input" type="date" value="${escapeHtml((sell && sell.date) || getTodayLabel())}"></label>
        <label class="zen-form-row"><span>股数</span><input id="modalIpoSellSharesInput" class="zen-form-input" type="number" inputmode="decimal" value="${escapeHtml(String(defaultShares || ''))}" placeholder="0"></label>
        <label class="zen-form-row"><span>每股价格（CNY）</span><span class="zen-form-money"><input id="modalIpoSellPriceInput" class="zen-form-amount" type="number" inputmode="decimal" style="width:${getZenEditWidthCh(price)}ch" value="${escapeHtml(price)}" placeholder="0.00" aria-label="每股价格"><i class="zen-form-line" aria-hidden="true"></i></span></label>
        <p class="zen-form-hint" id="modalIpoSellAmountInfo"></p>
      </div>
      ${renderZenSheetActions({ deletable: editing })}
    </section>`;
  updateIpoSellAmountInfo();
}

export function updateIpoSellAmountInfo() {
  const line = document.getElementById('modalIpoSellAmountInfo');
  if (!line) return;
  const round = getIpoRoundModel(state.modalPayload && state.modalPayload.roundId);
  const shares = Math.max(0, safeNumber(document.getElementById('modalIpoSellSharesInput')?.value, 0));
  const price = Math.max(0, safeNumber(document.getElementById('modalIpoSellPriceInput')?.value, 0));
  if (!round || shares <= 0 || price <= 0) { line.textContent = '填入股数与价格后自动折算收益'; return; }
  const pnl = shares * (price - safeNumber(round.costPerShare, 0));
  const tone = pnl > 0 ? 'is-gain' : pnl < 0 ? 'is-loss' : '';
  line.innerHTML = `卖出 <b>${escapeHtml(formatDisplayMoney(shares * price, 'CNY'))}</b> · 收益 <b class="${tone}">${escapeHtml(`${pnl > 0 ? '+' : pnl < 0 ? '−' : ''}${formatDisplayMoney(Math.abs(pnl), 'CNY')}`)}</b>`;
}

function saveIpoEdit() {
  const editingId = state.modalPayload && state.modalPayload.id;
  const previous = editingId ? state.ipoRounds.find((item) => item.id === editingId) || null : null;
  const now = new Date().toISOString();
  const entry = sanitizeIpoRoundEntry({
    id: editingId || createRecordId('ipo'),
    name: document.getElementById('modalIpoNameInput').value,
    buyDate: document.getElementById('modalIpoDateInput').value,
    shares: safeNumber(document.getElementById('modalIpoSharesInput').value, 0),
    costPerShare: safeNumber(document.getElementById('modalIpoCostInput').value, 0),
    sells: previous ? previous.sells : [],
    cashTrackedCny: previous ? previous.cashTrackedCny : null,
    note: document.getElementById('modalIpoNoteInput').value.trim(),
    createdAt: (previous && previous.createdAt) || now,
    updatedAt: now
  }, state.ipoRounds.length + 1);
  if (!entry) { showToast('请填写名称、股数与每股成本', { type: 'error' }); return false; }
  const soldShares = entry.sells.reduce((sum, sell) => sum + safeNumber(sell.shares, 0), 0);
  if (soldShares > entry.shares + 0.000001) { showToast('股数不能少于已卖出的股数', { type: 'error' }); return false; }
  adjustCashForRecordChange(
    previous, getIpoBuyCashImpactCny(previous), previous && previous.buyDate,
    entry, getIpoBuyCashImpactCny(entry), entry.buyDate
  );
  state.ipoRounds = state.ipoRounds.filter((item) => item.id !== entry.id).concat(entry);
  removeRecordTombstone('ipoRound', entry.id);
  return true;
}

function saveIpoSellEdit() {
  const payload = state.modalPayload || {};
  const round = state.ipoRounds.find((item) => item.id === payload.roundId) || null;
  if (!round) { showToast('未找到这一轮打新', { type: 'error' }); return false; }
  const previous = payload.sellId ? round.sells.find((item) => item.id === payload.sellId) || null : null;
  const shares = Math.max(0, safeNumber(document.getElementById('modalIpoSellSharesInput').value, 0));
  const price = Math.max(0, safeNumber(document.getElementById('modalIpoSellPriceInput').value, 0));
  const date = formatDateLabel(document.getElementById('modalIpoSellDateInput').value);
  if (!date || shares <= 0 || price <= 0) { showToast('请填写日期、股数与价格', { type: 'error' }); return false; }
  const otherSold = round.sells
    .filter((item) => item.id !== (previous && previous.id))
    .reduce((sum, item) => sum + safeNumber(item.shares, 0), 0);
  if (otherSold + shares > safeNumber(round.shares, 0) + 0.000001) {
    showToast('卖出股数超过这一轮的中签股数', { type: 'error' }); return false;
  }
  const entry = { id: (previous && previous.id) || createRecordId('ips'), date, shares, price, cashTrackedCny: null };
  adjustCashForRecordChange(
    previous, getIpoSellCashImpactCny(previous), previous && previous.date,
    entry, getIpoSellCashImpactCny(entry), entry.date
  );
  const nextSells = round.sells.filter((item) => item.id !== entry.id).concat(entry);
  state.ipoRounds = state.ipoRounds.map((item) => (item.id === round.id
    ? { ...item, sells: nextSells, updatedAt: new Date().toISOString() } : item));
  return true;
}

/* 16-出入金 · 按 designs/禅意UI/16-出入金/定稿图.html
   最简四字段：日期 / 金额（金线托底）/ 入金出金二选 / 备注。
   删除按原路冲回现金口径（handleModalDelete 不变）。 */
function renderCashFlowModal() {
  const entry = getCashFlowPayload();
  const type = entry && entry.type === 'withdrawal' ? 'withdrawal' : 'deposit';
  const editing = Boolean(state.modalPayload && state.modalPayload.id);
  const amount = entry ? String(Math.abs(safeNumber(entry.amountCny, 0))) : '';
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--form" role="dialog" aria-modal="true" aria-labelledby="zenCashFlowTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenCashFlowTitle">出入金</span>
        <p class="zen-sheet-note">真实的资金转入 / 转出</p>
      </div>
      <div class="zen-form">
        <label class="zen-form-row"><span>日期</span><input id="modalCashFlowDateInput" class="zen-form-input" type="date" value="${escapeHtml(formatDateLabel(entry && entry.date) || getTodayLabel())}"></label>
        <label class="zen-form-row"><span>金额（CNY）</span><span class="zen-form-money"><input id="modalCashFlowAmountInput" class="zen-form-amount" type="number" inputmode="decimal" style="width:${getZenEditWidthCh(amount)}ch" value="${escapeHtml(amount)}" placeholder="0.00" aria-label="金额"><i class="zen-form-line" aria-hidden="true"></i></span></label>
        <div class="zen-form-row"><span>方向</span>${renderZenSeg('modalCashFlowTypeInput', type, [
          { value: 'deposit', label: '入金', dataAttr: 'data-cash-flow-type' },
          { value: 'withdrawal', label: '出金', dataAttr: 'data-cash-flow-type' }
        ])}</div>
        <label class="zen-form-row"><span>备注</span><input id="modalCashFlowNoteInput" class="zen-form-input zen-form-note" type="text" value="${escapeHtml((entry && entry.note) || '')}" placeholder="可选"></label>
      </div>
      ${renderZenSheetActions({ deletable: editing })}
    </section>`;
}

/* 当前现金校准（记一笔第三项 / 资金页现金块）。
   没有独立定稿图，形制照 16-出入金：一个金线大数 + 两个日期 + 沉底口径说明。 */
function renderOpeningCashModal() {
  const cash = state.currentCashCny === null ? '' : String(state.currentCashCny);
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--form" role="dialog" aria-modal="true" aria-labelledby="zenOpeningCashTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenOpeningCashTitle">当前现金</span>
        <p class="zen-sheet-note">券商此刻的实际余额 · 不产生流水</p>
      </div>
      <div class="zen-form">
        <label class="zen-form-row"><span>现金（CNY，可为负）</span><span class="zen-form-money"><input id="modalCurrentCashInput" class="zen-form-amount" type="number" inputmode="decimal" style="width:${getZenEditWidthCh(cash)}ch" value="${escapeHtml(cash)}" placeholder="0.00" aria-label="当前现金"><i class="zen-form-line" aria-hidden="true"></i></span></label>
        <label class="zen-form-row"><span>现金基准日</span><input id="modalCurrentCashDateInput" class="zen-form-input" type="date" value="${escapeHtml(state.currentCashAsOfDate || getTodayLabel())}"></label>
        <label class="zen-form-row"><span>交易持仓起点</span><input id="modalPositionOpeningDateInput" class="zen-form-input" type="date" value="${escapeHtml(state.positionOpeningDate || getTodayLabel())}"></label>
      </div>
      <p class="zen-form-foot">基准日之后的新记录才调整现金 · 起点之前的买卖不计入持股</p>
      ${renderZenSheetActions()}
    </section>`;
}

/* 07-月明细抽屉 · 按 designs/禅意UI/07-月明细/定稿图.html
   抬头（月份＋当月合计）→ 小结行 → 收款进度金线（端点 7px 金点）→ 逐笔行 → 关闭。
   逐笔行里非预估、非已公告的可点，进 08-股息到账。 */
function renderMonthDetailModal() {
  const month = Math.floor(safeNumber(state.modalPayload && state.modalPayload.month, 0));
  const detail = buildDividendMonthDetail(month);
  const fill = Math.max(0, Math.min(100, safeNumber(detail.receivedRatio, 0) * 100)).toFixed(1);
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--month" role="dialog" aria-modal="true" aria-labelledby="monthDetailTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <header class="zen-md-head">
        <h3 id="monthDetailTitle">${escapeHtml(detail.title)}${detail.phase === 'current' ? '<small>当月</small>' : ''}</h3>
        <strong>${escapeHtml(detail.total)}</strong>
      </header>
      ${detail.summary ? `<p class="zen-md-summary">${escapeHtml(detail.summary)}</p>` : ''}
      <div class="zen-md-thread" role="img" aria-label="收款进度 ${escapeHtml(detail.receivedPercentText)}">
        <i style="width:${fill}%"></i><b style="left:${fill}%"></b>
      </div>
      ${detail.receivedRatio > 0 ? `<p class="zen-md-caption"><strong>已到账 ${escapeHtml(detail.receivedPercentText)}</strong></p>` : ''}
      <div class="zen-md-rows">${detail.body}</div>
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button>
      </div>
    </section>`;
}

/* 08-股息到账抽屉 · 按 designs/禅意UI/08-股息到账/定稿图.html
   两个日期 → 入账币种三选（金点选中）→ 实收金额（金线托底）→ 折算行 → 备注
   → 金点确认行 → 删除/取消/保存。
   入账币种与外币金额只活在这个抽屉里：账本仍只存 netCny（硬约束），
   所以每次打开都从人民币起手，金额取台账里的 netCny。 */
const RECEIPT_CURRENCIES = [
  { code: 'CNY', label: '人民币', symbol: '¥' },
  { code: 'HKD', label: '港币', symbol: 'HK$' },
  { code: 'USD', label: '美元', symbol: 'US$' }
];

function getReceiptCurrency() {
  const code = String(state.modalPayload && state.modalPayload.receiptCurrency || 'CNY').toUpperCase();
  return RECEIPT_CURRENCIES.find((item) => item.code === code) || RECEIPT_CURRENCIES[0];
}

function getReceiptAmountInput() {
  return document.getElementById('modalDividendNetInput');
}

// 折算行：人民币时整行隐藏；外币时明示所用汇率与日期，避免读者误以为是历史汇率。
export function updateReceiptConversion() {
  const line = document.getElementById('modalDividendConvLine');
  const input = getReceiptAmountInput();
  if (!line || !input) return;
  const currency = getReceiptCurrency();
  const symbol = document.getElementById('modalDividendCurrencySymbol');
  if (symbol) symbol.textContent = currency.symbol;
  syncZenEditWidth(input);
  if (currency.code === 'CNY') { line.hidden = true; line.innerHTML = ''; return; }
  const { rate, cny } = convertReceiptToCny(input.value, currency.code);
  line.hidden = false;
  line.innerHTML = `按 ${escapeHtml(getShortToday())} 汇率 ${rate.toFixed(4)} · 入账 <strong>${escapeHtml(formatDisplayMoney(cny, 'CNY'))}</strong>`;
}

function getShortToday() {
  const today = getTodayLabel();
  return today.length >= 10 ? today.slice(5) : today;
}

export function setReceiptCurrency(code) {
  if (state.modal !== 'dividendLedger') return;
  const next = RECEIPT_CURRENCIES.find((item) => item.code === String(code || '').toUpperCase());
  if (!next) return;
  state.modalPayload = { ...(state.modalPayload || {}), receiptCurrency: next.code };
  refs.modalRoot.querySelectorAll('[data-dividend-currency]').forEach((button) => {
    const on = button.dataset.dividendCurrency === next.code;
    button.classList.toggle('is-active', on);
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  updateReceiptConversion();
}

export function toggleReceiptConfirmed() {
  const box = document.getElementById('modalDividendConfirmedInput');
  const button = refs.modalRoot.querySelector('.zen-rc-confirm');
  if (!box || !button) return;
  box.checked = !box.checked;
  button.classList.toggle('is-on', box.checked);
  button.setAttribute('aria-pressed', box.checked ? 'true' : 'false');
}

function renderDividendLedgerModal() {
  const entry = getDividendLedgerEntryBySourceId(state.modalPayload && state.modalPayload.sourceId);
  if (!entry) {
    refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
      <section class="modal-sheet zen-sheet zen-sheet--receipt" role="dialog" aria-modal="true">
        <div class="zen-sheet-handle" aria-hidden="true"></div>
        <div class="zen-sheet-title"><span class="zen-sheet-title-text">股息到账</span><p class="zen-sheet-note">未找到这笔股息</p></div>
        <div class="zen-sheet-actions"><button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button></div>
      </section>`;
    return;
  }
  const quote = inferQuote(entry.symbol);
  const currency = getReceiptCurrency();
  const amount = String(safeNumber(entry.netCny, 0));
  const confirmed = entry.confirmed === true;
  const currencyOptions = RECEIPT_CURRENCIES.map((item) => `<button class="zen-rc-cur${item.code === currency.code ? ' is-active' : ''}" type="button" data-dividend-currency="${item.code}" aria-pressed="${item.code === currency.code ? 'true' : 'false'}">${escapeHtml(item.label)}<i aria-hidden="true"></i></button>`).join('');
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--receipt" role="dialog" aria-modal="true" aria-labelledby="dividendReceiptTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="dividendReceiptTitle">股息到账</span>
        <p class="zen-sheet-note">${escapeHtml(quote.name || entry.symbol)} · ${escapeHtml(entry.symbol)}</p>
      </div>
      <div class="zen-rc-fields">
        <label class="zen-rc-field"><span>官方派付日</span><input id="modalDividendPayDateInput" class="zen-rc-input" type="date" value="${escapeHtml(formatDateLabel(entry.payDate))}"></label>
        <label class="zen-rc-field"><span>实际到账日</span><input id="modalDividendReceivedDateInput" class="zen-rc-input" type="date" value="${escapeHtml(formatDateLabel(entry.receivedDate))}"></label>
        <div class="zen-rc-field"><span>入账币种</span><span class="zen-rc-currency">${currencyOptions}</span></div>
        <label class="zen-rc-field"><span>实收金额</span><span class="zen-rc-money"><em id="modalDividendCurrencySymbol">${escapeHtml(currency.symbol)}</em><input id="modalDividendNetInput" class="zen-rc-amount" type="number" inputmode="decimal" value="${escapeHtml(amount)}" style="width:${getZenEditWidthCh(amount)}ch" aria-label="实收金额"><i class="zen-rc-line" aria-hidden="true"></i></span></label>
        <p class="zen-rc-conv" id="modalDividendConvLine" hidden></p>
        <label class="zen-rc-field"><span>备注</span><input id="modalDividendNoteInput" class="zen-rc-input zen-rc-note" type="text" value="${escapeHtml(entry.note || '')}" placeholder="可选"></label>
      </div>
      <input id="modalDividendConfirmedInput" type="checkbox" hidden${confirmed ? ' checked' : ''}>
      <button class="zen-rc-confirm${confirmed ? ' is-on' : ''}" type="button" data-modal-action="toggle-dividend-received" aria-pressed="${confirmed ? 'true' : 'false'}"><b aria-hidden="true"></b>标记已到账</button>
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--delete" type="button" data-modal-action="delete-dividend-ledger">删 除</button>
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
        <button class="zen-key zen-key--save" type="button" data-modal-action="save">保 存<i class="zen-key-dot" aria-hidden="true"></i></button>
      </div>
    </section>`;
  updateReceiptConversion();
}

/* 04-股息诊断抽屉 · 形制沿用 designs/禅意UI/04-持仓诊断/定稿图.html 的组结构
   （减派＝涨红点、增派＝金点，每项两行：结论 + 细则，左侧 4px 色点悬挂缩进）。
   2026-08-31 裁决：只诊断股息增减，点开给逐笔细则——从多少到多少、除息日、是否公告。 */
function renderDiagnosticsModal() {
  const model = getDividendChangeReview();
  const perShare = (value) => String(Number(safeNumber(value, 0).toFixed(4)));
  const pctText = (change) => {
    const pct = Math.abs(change * 100);
    return `${pct >= 9.95 ? pct.toFixed(0) : pct.toFixed(1)}%`;
  };
  const currentYear = String(new Date().getFullYear());
  const exText = (label) => (String(label).startsWith(currentYear) ? `除息 ${String(label).slice(5)}` : `除息 ${label}`);
  const group = (label, items, className) => {
    if (!items.length) return '';
    const rows = items.map((item) => `<div class="zen-diag-co">
        <strong>${escapeHtml(item.name)}</strong>
        <span class="zen-diag-issue"><span>${item.change < 0 ? '减派' : '增派'} ${escapeHtml(pctText(item.change))}</span><em>${escapeHtml(`每股 ${perShare(item.priorPerShare)} → ${perShare(item.amountPerShare)}${item.specialPerShare > 0 ? ` · 另派特别息 ${perShare(item.specialPerShare)}` : ''} · ${exText(item.exDate)}${item.announced ? ' · 已公告' : ''}`)}</em></span>
      </div>`).join('');
    return `<div class="zen-diag-group ${className}">
      <span class="zen-diag-group-label">${escapeHtml(label)}<b>· ${items.length}</b></span>
      <div class="zen-diag-items">${rows}</div>
    </div>`;
  };
  /* 沉底交代没进增减对比的持仓：否则「为什么这只没报」无从判断。口径披露，不是教学文案。 */
  const mutedParts = [];
  if (model.flatCount > 0) mutedParts.push(`${model.flatCount} 只与去年同期持平`);
  if (model.unratedCount > 0) mutedParts.push(`${model.unratedCount} 只无同期可比或近 13 个月无派息`);
  const mutedNote = mutedParts.length ? `<p class="zen-diag-muted">另有 ${mutedParts.join('、')}</p>` : '';
  const body = (model.cuts.length || model.raises.length)
    ? [group('减派', model.cuts, 'is-critical'), group('增派', model.raises, 'is-attention'), mutedNote].join('')
    : `<p class="zen-diag-empty">持仓的派息较去年同期没有增减</p>${mutedNote}`;
  /* 抬头大数与页头角标同源（减派数）。 */
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--diag" role="dialog" aria-modal="true" aria-labelledby="diagnosticsTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <header class="zen-diag-head">
        <h3 id="diagnosticsTitle">股息诊断</h3>
        <strong class="zen-diag-count">${model.cuts.length}</strong>
      </header>
      <div class="zen-diag-body">${body}</div>
      <div class="zen-sheet-actions"><button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button></div>
    </section>`;
}

/* 18-选择公司 · 按 designs/禅意UI/18-选择公司/定稿图.html
   持仓在前按市值（附市值与「当前」标），观察/已清仓市值列写「—」。 */
function renderFundPickerModal() {
  const model = getFundamentalsPickerModel();
  const rowHtml = (item, withValue) => `<button class="zen-fp-row${item.selected ? ' is-active' : ''}" type="button" data-modal-action="pick-fund-symbol" data-symbol="${escapeHtml(item.symbol)}" aria-pressed="${item.selected ? 'true' : 'false'}">
      <span class="zen-fp-name"><strong>${escapeHtml(item.name)}${item.selected ? '<i class="zen-fp-dot" aria-hidden="true"></i>' : ''}</strong><small>${escapeHtml(item.symbol)}</small></span>
      <span class="zen-fp-side${withValue && item.marketValueCny > 0 ? '' : ' is-empty'}"><strong>${withValue && item.marketValueCny > 0 ? escapeHtml(formatDisplayMoney(item.marketValueCny, 'CNY')) : '—'}</strong>${item.selected ? '<small>当前</small>' : ''}</span>
    </button>`;
  const group = (label, items, withValue) => (items.length
    ? `<p class="zen-fp-group">${escapeHtml(label)}</p><div class="zen-fp-rows">${items.map((item) => rowHtml(item, withValue)).join('')}</div>`
    : '');
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--picker" role="dialog" aria-modal="true" aria-labelledby="zenPickerTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <div class="zen-sheet-title">
        <span class="zen-sheet-title-text" id="zenPickerTitle">选择公司</span>
        <p class="zen-sheet-note">${model.holdings.length + model.others.length} 家</p>
      </div>
      <div class="zen-fp-body">
        ${group('持仓 · 按市值', model.holdings, true)}
        ${group('观察 / 已清仓', model.others, false)}
      </div>
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button>
      </div>
    </section>`;
}

// 切换某笔股息的「已到账确认」。确认=锁定为已到账(绿点，且对账不再清理)；取消=回到自动判定(黄点)。
export function toggleDividendConfirm(sourceId) {
  if (!sourceId) return;
  const index = state.dividendLedger.findIndex((entry) => entry && entry.sourceId === sourceId);
  if (index < 0) return;
  const entry = state.dividendLedger[index];
  const confirming = entry.confirmed !== true;
  const nextEntry = {
    ...entry,
    confirmed: confirming,
    receiptStatus: confirming ? 'received' : (entry.receiptStatus || 'pending'),
    confidence: confirming ? 'confirmed' : (entry.confidence === 'confirmed' ? 'snapshot' : entry.confidence),
    receivedDate: confirming ? (formatDateLabel(entry.receivedDate) || getTodayLabel()) : '',
    updatedAt: new Date().toISOString()
  };
  adjustCashForRecordChange(
    entry, getDividendCashImpactCny(entry), getDividendCashDate(entry),
    nextEntry, getDividendCashImpactCny(nextEntry), getDividendCashDate(nextEntry)
  );
  state.dividendLedger[index] = nextEntry;
  archiveCompletedYears(getTodayLabel());
  saveState();
  renderSavedStateQuietly({ animateHoldingReflow: false });
  if (state.modal === 'monthDetail') renderMonthDetailModal();
}

function saveDividendLedgerEdit() {
  const sourceId = state.modalPayload && state.modalPayload.sourceId;
  const index = state.dividendLedger.findIndex((entry) => entry && entry.sourceId === sourceId);
  if (index < 0) { showToast('未找到这笔股息', { type: 'error' }); return false; }
  const entry = state.dividendLedger[index];
  const payDate = formatDateLabel(document.getElementById('modalDividendPayDateInput').value);
  const receivedDateRaw = formatDateLabel(document.getElementById('modalDividendReceivedDateInput').value);
  /* 实收按所选币种输入，账本只存折算后的 netCny（口径不变）。*/
  const netCny = convertReceiptToCny(document.getElementById('modalDividendNetInput').value, getReceiptCurrency().code).cny;
  if (netCny <= 0) { showToast('请输入有效实收金额', { type: 'error' }); return false; }
  const confirmed = document.getElementById('modalDividendConfirmedInput').checked === true;
  const receivedDate = confirmed ? (receivedDateRaw || getTodayLabel()) : receivedDateRaw;
  const effectivePay = resolveEffectivePayDate(entry.exDate, payDate, entry.symbol);
  const receiptStatus = confirmed
    ? 'received'
    : ((effectivePay.date || entry.exDate) <= getTodayLabel() ? 'due' : 'pending');
  const nextEntry = {
    ...entry,
    payDate,
    payDateSource: payDate !== formatDateLabel(entry.payDate) ? 'manual' : entry.payDateSource,
    receivedDate,
    netCny,
    receiptStatus,
    confidence: confirmed ? 'confirmed' : 'manual',
    confirmed,
    note: document.getElementById('modalDividendNoteInput').value.trim(),
    updatedAt: new Date().toISOString()
  };
  adjustCashForRecordChange(
    entry, getDividendCashImpactCny(entry), getDividendCashDate(entry),
    nextEntry, getDividendCashImpactCny(nextEntry), getDividendCashDate(nextEntry)
  );
  state.dividendLedger[index] = nextEntry;
  return true;
}

function saveCashFlowEdit() {
  const previousId = state.modalPayload && state.modalPayload.id;
  const previousEntry = state.cashFlows.find((item) => item.id === previousId) || null;
  const now = new Date().toISOString();
  const entry = sanitizeCashFlowEntry({
    id: previousId || createRecordId('cf'),
    date: document.getElementById('modalCashFlowDateInput').value,
    amountCny: safeNumber(document.getElementById('modalCashFlowAmountInput').value, 0),
    type: document.getElementById('modalCashFlowTypeInput').value,
    note: document.getElementById('modalCashFlowNoteInput').value.trim(),
    createdAt: previousEntry && previousEntry.createdAt || now,
    updatedAt: now
  });
  if (!entry || entry.amountCny <= 0) { showToast('请输入有效出入金', { type: 'error' }); return false; }
  adjustCashForRecordChange(
    previousEntry, getCashFlowCashImpactCny(previousEntry), previousEntry && previousEntry.date,
    entry, getCashFlowCashImpactCny(entry), entry.date
  );
  state.cashFlows = state.cashFlows
    .filter((item) => item.id !== previousId && item.id !== entry.id)
    .concat(entry)
    .sort((a, b) => `${b.date}|${b.id}`.localeCompare(`${a.date}|${a.id}`));
  return true;
}

function saveTradeEdit() {
  const previousId = state.modalPayload && state.modalPayload.id;
  const previousEntry = state.trades.find((item) => item.id === previousId) || null;
  const symbolValue = document.getElementById('modalTradeSymbolInput').value;
  const selectedSide = document.querySelector('[data-trade-side][aria-pressed="true"]')?.dataset.tradeSide;
  // 币种按代码自动识别；汇率按当天行情自动换算。
  const currency = detectTradeCurrency(symbolValue);
  const now = new Date().toISOString();
  const entry = sanitizeTradeEntry({
    id: previousId || createRecordId('tr'),
    date: document.getElementById('modalTradeDateInput').value,
    symbol: symbolValue,
    side: selectedSide === 'sell' ? 'sell' : document.getElementById('modalTradeSideInput').value,
    shares: safeNumber(document.getElementById('modalTradeSharesInput').value, 0),
    price: safeNumber(document.getElementById('modalTradePriceInput').value, 0),
    currency,
    fxRate: resolveFxRate(currency, state.rates),
    feeCny: safeNumber(document.getElementById('modalTradeFeeInput')?.value, 0),
    bucket: document.getElementById('modalBucketInput')?.value || 'core',
    note: document.getElementById('modalTradeNoteInput').value.trim(),
    createdAt: previousEntry && previousEntry.createdAt || now,
    updatedAt: now
  });
  if (!entry) { showToast('请输入有效交易', { type: 'error' }); return false; }
  const proposedTrades = state.trades.filter((item) => item.id !== previousId && item.id !== entry.id).concat(entry);
  if (!validateTradeInventory(proposedTrades).valid) { showToast('卖出股数超过该时点可用持仓，请检查交易日期与顺序', { type: 'error' }); return false; }
  adjustCashForRecordChange(
    previousEntry, getTradeCashImpactCny(previousEntry), previousEntry && previousEntry.date,
    entry, getTradeCashImpactCny(entry), entry.date
  );
  if (!state.positionOpeningDate) state.positionOpeningDate = entry.date;
  state.trades = proposedTrades
    .sort((a, b) => `${b.date}|${b.id}`.localeCompare(`${a.date}|${a.id}`));
  state.quotes = mergeQuotes(state.quotes, { [entry.symbol]: inferQuote(entry.symbol) });
  // 买入一只尚未持有的股票时，自动建一条基准股数为 0 的持仓；现金是否设置不再影响持股推算。
  if (!state.holdings.some((h) => h.symbol === entry.symbol)) {
    state.holdings = state.holdings.concat({
      localId: state.nextId, symbol: entry.symbol, quantity: 0, bucket: entry.bucket === 'income' ? 'income' : 'core',
      taxRateOverride: '', dividendPerShareTtmOverride: '', dividendPerShareTtmOverrideTouched: false,
      createdAt: now, updatedAt: now
    });
    removeRecordTombstone('holding', entry.symbol);
    state.nextId += 1;
  }
  // 编辑时改了代码：旧代码下若已无交易，把当初自动建的 0 股持仓一并撤掉
  if (previousEntry && previousEntry.symbol !== entry.symbol) pruneOrphanTradeHolding(previousEntry.symbol);
  return true;
}

/* 删交易 / 改代码后的收尾：录交易时自动建的持仓（基准股 0）在代码下已无任何交易时
   一并撤掉，别在持仓页留一行 0 股的空壳（733642 申购代码删单后残留的教训）。
   基准股 > 0 的是用户真实持仓，永远不动。 */
function pruneOrphanTradeHolding(symbol) {
  if (!symbol) return;
  if (state.trades.some((item) => item && item.symbol === symbol)) return;
  const holding = state.holdings.find((item) => item && item.symbol === symbol);
  if (!holding || safeNumber(holding.quantity, 0) > 0) return;
  state.holdings = state.holdings.filter((item) => item !== holding);
  addRecordTombstone('holding', symbol);
}

export function handleModalSave() {
  if (state.modal === 'monthDetail' || state.modal === 'holdingDetail' || state.modal === 'annualShare' || state.modal === 'diagnostics' || state.modal === 'fundPicker' || state.modal === 'holdingsMenu') { closeModal(); return; }
  if (state.modal === 'quickAdd') return;
  let returnMonth = 0;
  if (state.modal === 'quantity') {
    const v = Math.max(0, safeNumber(document.getElementById('modalQuantityInput').value, 0));
    state.holdings = state.holdings.map((i) => i.localId === state.modalPayload.localId ? { ...i, quantity: v, updatedAt: new Date().toISOString() } : i);
  } else if (state.modal === 'tax') {
    const raw = document.getElementById('modalTaxInput').value.trim();
    const v = raw === '' ? '' : String(Math.min(100, Math.max(0, safeNumber(raw, 0))));
    state.holdings = state.holdings.map((i) => i.localId === state.modalPayload.localId ? { ...i, taxRateOverride: v, updatedAt: new Date().toISOString() } : i);
  } else if (state.modal === 'dividend') {
    const v = sanitizePerShareOverrideInput(document.getElementById('modalDividendInput').value.trim());
    state.holdings = state.holdings.map((i) => i.localId === state.modalPayload.localId ? { ...i, dividendPerShareTtmOverride: v, dividendPerShareTtmOverrideTouched: v !== '', updatedAt: new Date().toISOString() } : i);
  } else if (state.modal === 'liability') {
    state.liabilityCny = Math.max(0, safeNumber(document.getElementById('modalLiabilityInput').value, 0));
  } else if (state.modal === 'openingCash') {
    const cashDate = formatDateLabel(document.getElementById('modalCurrentCashDateInput').value) || getTodayLabel();
    const positionDate = formatDateLabel(document.getElementById('modalPositionOpeningDateInput').value);
    const earliestTrade = state.trades.map((entry) => formatDateLabel(entry.date)).filter(Boolean).sort()[0] || '';
    if (earliestTrade && positionDate && positionDate > earliestTrade) {
      showToast('交易持仓起点不能晚于已有最早交易', { type: 'error' }); return;
    }
    state.positionOpeningDate = positionDate;
    setCurrentCashBalance(safeNumber(document.getElementById('modalCurrentCashInput').value, 0), cashDate);
  } else if (state.modal === 'dividendLedger') {
    returnMonth = Math.floor(safeNumber(state.modalPayload && state.modalPayload.returnMonth, 0));
    if (!saveDividendLedgerEdit()) return;
  } else if (state.modal === 'cashFlow') {
    if (!saveCashFlowEdit()) return;
  } else if (state.modal === 'trade') {
    if (!saveTradeEdit()) return;
  } else if (state.modal === 'ipo') {
    if (!saveIpoEdit()) return;
  } else if (state.modal === 'ipoSell') {
    if (!saveIpoSellEdit()) return;
  } else if (state.modal === 'yearlyManual') {
    const year = getBackfillYear();
    if (year < 1900 || year > 2200) { showToast('请输入有效年份', { type: 'error' }); return; }
    const nullable = (id, opts = {}) => {
      const raw = document.getElementById(id).value.trim();
      if (raw === '') return null;
      const value = safeNumber(raw, 0);
      return opts.nonNegative ? Math.max(0, value) : value;
    };
    const capitalRaw = document.getElementById('modalManualCapitalInput').value.trim();
    const capitalRateRaw = document.getElementById('modalManualCapitalRateInput').value.trim();
    const entry = {
      year,
      dividendCny: nullable('modalManualDividendInput', { nonNegative: true }),
      dividendYieldRate: nullable('modalManualDividendRateInput', { nonNegative: true }) === null ? null : nullable('modalManualDividendRateInput', { nonNegative: true }) / 100,
      yearEndNetCny: nullable('modalManualYearEndInput'),
      netInflowCny: nullable('modalManualNetInflowInput'),
      capitalReturnCny: capitalRaw === '' ? null : safeNumber(capitalRaw, 0),
      capitalReturnRate: capitalRateRaw === '' ? null : safeNumber(capitalRateRaw, 0) / 100,
      source: 'manual'
    };
    const hasOverride = ['dividendCny', 'dividendYieldRate', 'yearEndNetCny', 'netInflowCny', 'capitalReturnCny', 'capitalReturnRate']
      .some((key) => entry[key] !== null && entry[key] !== undefined);
    state.yearlyManual = state.yearlyManual
      .filter((item) => item.year !== year)
      .concat(hasOverride ? entry : [])
      .sort((a, b) => b.year - a.year);
  }
  archiveCompletedYears(getTodayLabel());
  saveState();
  if (returnMonth >= 1 && returnMonth <= 12) {
    renderSavedStateQuietly({ animateHoldingReflow: false });
    state.modal = 'monthDetail';
    state.modalPayload = { month: returnMonth };
    renderModal();
    return;
  }
  closeModal();
  renderSavedStateQuietly({ animateHoldingReflow: true });
}

function formatHoldingQuantity(value) {
  if (!state.showAmounts) return MASK_AMOUNT;
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(Math.max(0, safeNumber(value, 0)));
}

/* 03-持仓详情抽屉 · 按 designs/禅意UI/03-持仓详情/定稿图.html
   抬头（代码·所属仓 / 公司名 / 权重）→ 当前持股主数 → 台账七行 → 沉底口径说明 → 关闭。 */
function renderHoldingDetailModal() {
  const localId = safeNumber(state.modalPayload && state.modalPayload.localId, 0);
  const item = computeHoldings().holdings.find((holding) => holding.localId === localId);
  if (!item) {
    refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
      <section class="modal-sheet zen-sheet zen-sheet--detail" role="dialog" aria-modal="true">
        <div class="zen-sheet-handle" aria-hidden="true"></div>
        <div class="zen-sheet-title"><span class="zen-sheet-title-text">持仓详情</span><p class="zen-sheet-note">未找到这项持仓</p></div>
        <div class="zen-sheet-actions"><button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button></div>
      </section>`;
    return;
  }
  const taxPercent = Math.min(100, Math.max(0, safeNumber(item.taxRateOverride, 0)));
  const bucketLabel = item.bucket === 'income' ? LABELS.income : LABELS.core;
  const quantity = formatHoldingQuantity(item.quantity);
  const baselineHolding = state.holdings.find((holding) => holding.localId === localId);
  const baselineQuantity = formatHoldingQuantity(baselineHolding && baselineHolding.quantity);
  // 抽屉里金额到元即可，分位进无价值（03 裁决）
  const zenMoney = (value) => (state.showAmounts
    ? `${safeNumber(value, 0) < 0 ? '−' : ''}¥${Math.round(Math.abs(safeNumber(value, 0))).toLocaleString('en-US')}`
    : MASK_AMOUNT);
  const row = (label, value) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
  const editRow = (label, value, kind) => `<div><dt>${escapeHtml(label)}</dt><dd><button type="button" class="zen-detail-edit" data-detail-edit="${kind}">${escapeHtml(value)}</button></dd></div>`;
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--detail" role="dialog" aria-modal="true" aria-labelledby="holdingDetailTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <header class="zen-detail-head">
        <div><small>${escapeHtml(item.symbol)} · ${escapeHtml(bucketLabel)}</small><h3 id="holdingDetailTitle">${escapeHtml(item.name)}</h3></div>
        <span class="zen-detail-weight">${escapeHtml((safeNumber(item.netAssetWeight !== null ? item.netAssetWeight : item.holdingWeight, 0) * 100).toFixed(1))}%</span>
      </header>
      <button class="zen-detail-qty" type="button" data-detail-edit="quantity">
        <small>当前持股</small><strong>${escapeHtml(quantity)}<em>股</em></strong>
      </button>
      <dl class="zen-detail-rows">
        ${row('现价', state.showAmounts ? formatDisplayMoney(item.price, item.currency, 2) : MASK_AMOUNT)}
        ${row('持仓市值', zenMoney(item.marketValueCny))}
        ${baselineQuantity !== quantity ? row('交易起点基准股数', baselineQuantity) : ''}
        ${editRow('股息税率', item.taxRateKnown ? `${taxPercent}%` : '未设置（按 0% 估算）', 'tax')}
        ${editRow('每股 TTM 股息', state.showAmounts ? formatDisplayMoney(item.effectiveDividendPerShareTtm, item.currency, 2) : MASK_AMOUNT, 'dividend')}
        ${row('TTM 股息（税后）', zenMoney(item.netAnnualDividendCny))}
      </dl>
      ${item.dividendPerShareTtmOverrideTouched === true ? '<p class="zen-detail-note">每股股息为手动覆写</p>' : ''}
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">关 闭</button>
        <button class="zen-key zen-key--save" type="button" data-modal-action="open-trade-for-holding" data-symbol="${escapeHtml(item.symbol)}">交 易<i class="zen-key-dot" aria-hidden="true"></i></button>
      </div>
    </section>`;
}

export function handleModalDelete() {
  if (state.modal === 'cashFlow') {
    const id = state.modalPayload && state.modalPayload.id;
    if (!id) return;
    const entry = state.cashFlows.find((item) => item.id === id) || null;
    adjustCashForRecordChange(
      entry, getCashFlowCashImpactCny(entry), entry && entry.date,
      null, 0, ''
    );
    state.cashFlows = state.cashFlows.filter((item) => item.id !== id);
    addRecordTombstone('cashFlow', id);
    archiveCompletedYears(getTodayLabel());
    saveState(); closeModal(); renderSavedStateQuietly({ animateHoldingReflow: false });
    return;
  }
  if (state.modal === 'trade') {
    const id = state.modalPayload && state.modalPayload.id;
    if (!id) return;
    const entry = state.trades.find((item) => item.id === id) || null;
    adjustCashForRecordChange(
      entry, getTradeCashImpactCny(entry), entry && entry.date,
      null, 0, ''
    );
    state.trades = state.trades.filter((item) => item.id !== id);
    addRecordTombstone('trade', id);
    if (entry) pruneOrphanTradeHolding(entry.symbol);
    archiveCompletedYears(getTodayLabel());
    saveState(); closeModal(); renderSavedStateQuietly({ animateHoldingReflow: false });
    return;
  }
  if (state.modal === 'ipo') {
    const id = state.modalPayload && state.modalPayload.id;
    const round = id ? state.ipoRounds.find((item) => item.id === id) || null : null;
    if (!round) return;
    // 整轮删除：买入腿与每一笔卖出腿都要原路冲回现金
    adjustCashForRecordChange(round, getIpoBuyCashImpactCny(round), round.buyDate, null, 0, '');
    round.sells.forEach((sell) => {
      adjustCashForRecordChange(sell, getIpoSellCashImpactCny(sell), sell.date, null, 0, '');
    });
    state.ipoRounds = state.ipoRounds.filter((item) => item.id !== id);
    addRecordTombstone('ipoRound', id);
    archiveCompletedYears(getTodayLabel());
    saveState(); closeModal(); renderSavedStateQuietly({ animateHoldingReflow: false });
    return;
  }
  if (state.modal === 'ipoSell') {
    const payload = state.modalPayload || {};
    const round = state.ipoRounds.find((item) => item.id === payload.roundId) || null;
    const sell = round ? round.sells.find((item) => item.id === payload.sellId) || null : null;
    if (!round || !sell) return;
    adjustCashForRecordChange(sell, getIpoSellCashImpactCny(sell), sell.date, null, 0, '');
    state.ipoRounds = state.ipoRounds.map((item) => (item.id === round.id
      ? { ...item, sells: item.sells.filter((row) => row.id !== sell.id), updatedAt: new Date().toISOString() }
      : item));
    archiveCompletedYears(getTodayLabel());
    saveState(); closeModal(); renderSavedStateQuietly({ animateHoldingReflow: false });
    return;
  }
  if (state.modal === 'dividendLedger') {
    const sourceId = state.modalPayload && state.modalPayload.sourceId;
    if (!sourceId) return;
    const entry = getDividendLedgerEntryBySourceId(sourceId);
    if (!entry) return;
    // 已确认的股息进过现金余额，删除时要原路冲回。
    adjustCashForRecordChange(
      entry, getDividendCashImpactCny(entry), getDividendCashDate(entry),
      null, 0, ''
    );
    ignoreDividendLedgerEntry(sourceId);
    archiveCompletedYears(getTodayLabel());
    saveState(); closeModal(); renderSavedStateQuietly({ animateHoldingReflow: false });
    showToast('已删除这笔股息，不会再自动生成', { type: 'success' });
    return;
  }
  if (state.modal !== 'yearlyManual') return;
  const year = Math.floor(safeNumber(state.modalPayload && state.modalPayload.year, 0));
  if (!year) return;
  state.yearlyManual = state.yearlyManual.filter((item) => item.year !== year);
  saveState(); closeModal(); renderSavedStateQuietly({ animateHoldingReflow: false });
}

/* 12-年度回填抽屉 · 按 designs/禅意UI/12-年度回填/定稿图.html
   抬头（{年} 年度数据 / 右「手工基准」）→ 说明行 → 六字段（值右对齐、托线，聚焦转金）
   → 删除 / 取消 / 保存。留空＝沿用自动推算，语义与旧版一致。 */
const BACKFILL_FIELDS = [
  { id: 'modalManualDividendInput', label: '全年股息（CNY）', payload: 'dividendCny', source: 'dividendCny' },
  { id: 'modalManualDividendRateInput', label: '股息率（%）', payload: 'dividendYieldRatePercent', source: 'dividendYieldRate', percent: true },
  { id: 'modalManualYearEndInput', label: '年末净值（CNY）', payload: 'yearEndNetCny', source: 'yearEndNetCny' },
  { id: 'modalManualNetInflowInput', label: '净注入（CNY）', payload: 'netInflowCny', source: 'netInflowCny' },
  { id: 'modalManualCapitalInput', label: '资金收益（CNY）', payload: 'capitalReturnCny', source: 'capitalReturnCny' },
  { id: 'modalManualCapitalRateInput', label: '收益率（%）', payload: 'capitalReturnRatePercent', source: 'capitalReturnRate', percent: true }
];

function getBackfillYear() {
  return Math.floor(safeNumber(state.modalPayload && state.modalPayload.year, new Date().getFullYear() - 1));
}

function renderYearlyManualModal() {
  const year = getBackfillYear();
  const row = computeIncomeSummary().rows.find((item) => item.year === year) || null;
  const autoRow = computeIncomeSummary(new Date(), { ignoreManual: true }).rows.find((item) => item.year === year) || null;
  const autoText = (field) => {
    if (!autoRow || !autoRow.fieldSources || autoRow.fieldSources[field.source] === 'missing') return '';
    const value = autoRow[field.source];
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
    // 提示只占半行，用紧凑数字（无 ¥、无小数），否则六行标签都会折行
    const shown = field.percent
      ? `${(Number(value) * 100).toFixed(1)}%`
      : (state.showAmounts ? Math.round(Number(value)).toLocaleString('en-US') : MASK_AMOUNT);
    return `<small class="zen-bf-auto">自动 ${escapeHtml(shown)}</small>`;
  };
  const fields = BACKFILL_FIELDS.map((field) => {
    const raw = state.modalPayload && state.modalPayload[field.payload];
    const value = raw === null || raw === undefined ? '' : String(raw);
    return `<label class="zen-bf-field">
      <span class="zen-bf-label">${escapeHtml(field.label)}${autoText(field)}</span>
      <span class="zen-bf-value"><input id="${field.id}" class="zen-bf-input" type="number" inputmode="decimal" value="${escapeHtml(value)}" placeholder="留空自动" aria-label="${escapeHtml(field.label)}"><i class="zen-bf-line" aria-hidden="true"></i></span>
    </label>`;
  }).join('');
  const conflicts = row && row.manualConflicts && row.manualConflicts.length
    ? `<p class="zen-bf-warn">${escapeHtml(row.manualConflicts.join('；'))}</p>` : '';
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--backfill" role="dialog" aria-modal="true" aria-labelledby="zenBackfillTitle">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      <header class="zen-bf-head">
        <h3 id="zenBackfillTitle">${year} 年度数据</h3>
        <span class="zen-bf-tag">手工基准</span>
      </header>
      <p class="zen-bf-sub">六项可只填部分；已填项参与年度列表与趋势</p>
      <div class="zen-bf-fields">${fields}</div>
      ${conflicts}
      <div class="zen-sheet-actions">
        ${state.modalPayload && state.modalPayload.existing ? '<button class="zen-key zen-key--delete" type="button" data-modal-action="delete-yearly-manual">删 除</button>' : ''}
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
        <button class="zen-key zen-key--save" type="button" data-modal-action="save">保 存<i class="zen-key-dot" aria-hidden="true"></i></button>
      </div>
    </section>`;
}

/* 11-分享卡抽屉 · 按 designs/禅意UI/11-分享卡/定稿图.html
   固定素禅日间配色导出；卡内只有比例与收益率，无 ¥ 与绝对金额。 */
function renderAnnualShareModal() {
  const year = Math.floor(safeNumber(state.modalPayload && state.modalPayload.year, state.activeAnnualYear));
  refs.modalRoot.innerHTML = `<div class="modal-mask" data-modal-action="close"></div>
    <section class="modal-sheet zen-sheet zen-sheet--share" role="dialog" aria-modal="true" aria-label="${year} 年度分享卡">
      <div class="zen-sheet-handle" aria-hidden="true"></div>
      ${getAnnualShareCardMarkup(year)}
      <div class="zen-sheet-actions">
        <button class="zen-key zen-key--cancel" type="button" data-modal-action="cancel">取 消</button>
        <button class="zen-key zen-key--save" type="button" data-modal-action="save-share-card">保存图片<i class="zen-key-dot" aria-hidden="true"></i></button>
      </div>
    </section>`;
}

