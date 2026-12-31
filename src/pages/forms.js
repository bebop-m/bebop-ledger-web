/* 记账表单（E2、F1、F2、G2）：买入、卖出、入金、出金、校准现金、负债、打新、补录派息、持仓设置、年度回填，以及更正。
   边填边算，按一次保存就入账，不另设确认。页面只收集填写的内容和展示结果，怎么算、怎么存都在 src/commands。
   没动过的几项跟着行情和日期走，动过的才算用户填的，随填随存进草稿。 */
import { html } from '../ui/html.js';
import { guardPress } from '../ui/press.js';
import { datedLabel } from '../ui/format.js';
import { empty, field, fields, hint, inset, kv, primary, row, symbolIcon } from '../ui/components.js';
import { mark } from '../ui/marks.js';
import { newOperation } from '../commands/ledger.js';
import { sameContent, seenOf } from '../commands/plan.js';
import { currencyOf, isCode, isShort, marketOf, symbolOf } from '../commands/security.js';
import { costCurrency, costKinds, costRate, shownCost } from '../commands/holding.js';
import { payoutCurrency } from '../commands/payout.js';
import { yearToFill } from '../selectors/yearly.js';
import { quoteOf, rateFor, securities, sellableOn } from '../selectors/read-model.js';
import { decisionForm, decisionKey, decisionMissing, decisionValues, modelForm, modelValues, noteRows, usesRow, whyField, whyFits, whyValues } from './decisions.js';
import { BUCKET_NAMES } from './dividends.js';
import { accountForm, accountHero, accountNote, accountRows, accountValues, canSell, choices, historyRow, ipoForm, ipoLeft, ipoRows, ipoTabs, ipoValues, nearby, noRounds, rounds } from './fund.js';
import { OPTION, RIGHT, optionForm, optionKey, optionMissing, optionNote, optionRemoveText, optionRows, optionTitle, optionValues, settleName } from './options.js';
import { CURRENCY, code, held, locked } from './shared.js';
import { yearlyForm, yearlyRows, yearlyValues } from './yearly.js';

const CALC_MS = 160; // 停手再算，不挡着打字
const FAMILY = { trade: 'trades', cash: 'cashFlows', payout: 'dividendLedger', holding: 'holdings', ipo: 'ipoRounds', ipoSell: 'ipoRounds', calibrate: 'account', liability: 'account', yearly: 'yearlyManual', option: 'options', assign: 'options', close: 'options', expire: 'options', quote: 'options', roll: 'options', model: 'investModels', decision: 'decisions' };
const NOTE = ['model', 'decision']; // 不动钱的两张（J4）
const ACCOUNT = ['calibrate', 'liability'];
const IPO = ['ipo', 'ipoSell'];
/* 这一页现在填的是哪一种。资金管理和打新一页里有几张表单，打新的在途轮次不是表单，给空 */
export const kindOf = (route, params) => (route === 'rules' ? 'model' : route === 'thought' ? 'decision' : route === 'option' ? params.act || 'option' : route === 'cash' && ACCOUNT.includes(params.type) ? params.type : route !== 'ipo' ? route : params.leg || params.tab === 'sell' ? 'ipoSell' : params.id || params.tab === 'buy' ? 'ipo' : '');
/* 按钮上写的“打开哪张表单”换成那一页要的参数 */
export function paramsFor(route, [first, second, third] = [], view = null) {
  if (route === 'yearly') return { id: first || String(yearToFill(view)) };
  if (route === 'rules') return {};
  if (route === 'thought') return first === 'edit' ? { id: second } : first === 'why' ? { link: `${second}|${third}` } : { symbol: second };
  if (route === 'trade') return { side: first, ...(second ? { symbol: second } : {}) };
  if (route === 'payout') return first ? { symbol: first } : {};
  if (route === 'option') return first === 'edit' ? { id: second } : first === 'copy' ? { copy: second } : ['assign', 'close', 'expire', 'quote', 'roll'].includes(first) ? (third ? { id: second, leg: third, act: first } : { option: second, act: first }) : { right: first || 'put', ...(second ? { symbol: second } : {}) };
  if (route === 'ipo') return first === 'edit' ? { id: second, ...(third ? { leg: third } : {}) } : first ? { tab: first, ...(second ? { round: second } : {}) } : {};
  return { type: first, ...(second ? { id: second } : {}) };
}
let carried = ''; // 刚从买入换到卖出这类，内容是跟过来的，不算上次没记完
const numeric = (value) => (value === null || value === undefined ? '' : String(value));

/* ── 证券选择 ── */
const currencyFor = (symbol) => quoteOf(symbol).currency && !/^8\d{4}\.HK$/.test(symbol) ? quoteOf(symbol).currency : currencyOf(symbol);
const secRow = (symbol, { nameOf, action, end = '' }) => row({ action, lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: `${code(symbol)} · ${marketOf(symbol)} · ${{ CNY: '人民币', HKD: '港元', USD: '美元' }[currencyFor(symbol)]}`, value: end });

export function security({ view, nameOf, params }) {
  const selling = params.id === 'sell';
  // 补录派息和持仓设置只涉及账上有过的公司
  const inside = params.id === 'payout' || params.id === 'holding';
  // 期初建账是从头开始的一份，和现在账上有什么无关
  const opening = params.id === 'opening';
  const now = opening ? [] : held(view).map((item) => item.symbol);
  const own = params.id === 'payout' ? [...new Set([...now, ...view.closed.map((item) => item.symbol), ...view.trades.map((item) => item.symbol)])] : now;
  const results = (text) => {
    const query = text.trim().toUpperCase();
    const hit = (symbol) => symbol.includes(query) || nameOf(symbol).toUpperCase().includes(query);
    const mine = own.filter((symbol) => !query || hit(symbol));
    const others = query && !selling && !inside ? securities().map((item) => item.symbol).filter((symbol) => !own.includes(symbol) && hit(symbol)) : [];
    const typed = symbolOf(query);
    // 输到一半的 6 位代码不当成省写的港股代码
    const fresh = !selling && !inside && isCode(query) && ![...own, ...others].includes(typed) && !(isShort(query) && mine.length + others.length) ? [typed] : [];
    const list = (title, symbols) => (symbols.length ? html`${title ? html`<h2 class="sheetTitle">${title}</h2>` : ''}${symbols.map((symbol) => secRow(symbol, { nameOf, action: `form:pick:${symbol}`, end: fresh.includes(symbol) ? '使用此代码' : '' }))}` : '');
    if (!mine.length && !others.length && !fresh.length) return selling || inside ? empty('没有找到', selling ? '只能卖出持有中的证券。' : '换个名称或代码试试。', 'find') : empty(query ? '没有找到' : '输入公司或代码', 'A 股 6 位数字，港股 5 位数字，美股输入字母。', 'find');
    return html`${list('持有中', mine.filter((symbol) => now.includes(symbol)))}${list('已清仓', mine.filter((symbol) => !now.includes(symbol)))}${list(opening ? '' : params.id === 'option' ? '未持有' : '未持有，买入后新建持仓', [...others, ...fresh])}`;
  };
  return {
    title: '选择证券', tall: true,
    body: html`<input class="search" type="search" placeholder="${selling || inside ? '持有中的公司或代码' : '公司或代码，如 00700、AAPL'}" aria-label="公司或代码" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="search"><div class="results">${results('')}</div>`,
    connect(layer) { layer.querySelector('.search').addEventListener('input', (event) => { layer.querySelector('.results').innerHTML = results(event.target.value); }); }
  };
}

/* ── 这张表单现在是什么 ── */
/* 从某家公司进来的，草稿也按公司分开，不和别的公司没记完的混在一起 */
const keyOf = (kind, params) => (kind === 'model' ? 'model:new' : kind === 'decision' ? decisionKey(params) : OPTION.includes(kind) ? optionKey(kind, params) : IPO.includes(kind) ? `ipo:${params.id ? `${params.id}${params.leg ? `:${params.leg}` : ''}` : `new:${kind === 'ipo' ? 'buy' : `sell${params.round ? `:${params.round}` : ''}`}`}` : ACCOUNT.includes(kind) ? `cash:${params.id || 'new'}:${kind}` : params.id ? `${kind}:${params.id}` : kind === 'trade' ? `trade:new:${params.side === 'sell' ? 'sell' : 'buy'}${params.symbol ? `:${params.symbol}` : ''}` : kind === 'payout' ? `payout:new${params.symbol ? `:${params.symbol}` : ''}` : `cash:new:${params.type === 'withdrawal' ? 'withdrawal' : 'deposit'}`);

/* 某一天的汇率：今天的取行情，过去的取账上当天留下的。都没有给空 */
function rateOf(currency, date, view) {
  if (currency === 'CNY') return { value: 1, from: 'base' };
  if (date === view.today) { const { value, source } = view.market.rates[currency]; return { value, from: source }; }
  const past = rateFor(currency, date);
  return past ? { value: past.value, from: 'day', on: past.on } : { value: null, from: '' };
}

/* 持仓设置。成本、税率没填过就空着 */
function holdingValues(record, params, touched, { ledger }) {
  const symbol = symbolOf(params.id);
  const currency = costCurrency(symbol);
  const kinds = costKinds(symbol);
  const costKind = touched.costKind || kinds[0];
  return {
    symbol, currency, kinds, costKind, bucket: record?.bucket === 'income' ? 'income' : 'core', cost: shownCost(ledger.snapshot, symbol, costKind, touched.opening), costRate: currency === 'CNY' ? '' : numeric(record?.openingCost?.fxRate ?? costRate(currency).value),
    taxRate: numeric(record?.taxRateOverride), perShare: numeric(record?.dividendPerShareTtmOverride), opening: numeric(record?.quantity ?? record?.shares), ...touched
  };
}
function payoutValues(params, touched, { view }) {
  const symbol = touched.symbol || params.symbol || '';
  const date = touched.date || view.today;
  const currency = touched.currency || (symbol ? payoutCurrency(symbol) : 'CNY');
  return { symbol, date, currency, amount: '', tax: '', exDate: '', note: '', fxRate: currency === 'CNY' ? '' : numeric(rateOf(currency, date, view).value), ...touched };
}

/* 每一项现在该显示什么：用户动过的用草稿，没动过的取默认 */
export function valuesOf(kind, params, touched, { view, ledger }) {
  const record = params.id ? ledger.find(FAMILY[kind], params.id) : null;
  const today = view.today;
  if (IPO.includes(kind)) return ipoValues(kind, params, touched, { view, ledger });
  if (OPTION.includes(kind)) return { ...(kind === 'option' ? whyValues(kind, params, { ledger }) : {}), ...optionValues(kind, params, touched, { view, ledger, currencyFor, rateText: (currency, date) => numeric(rateOf(currency, date, view).value) }) };
  if (kind === 'model') return modelValues(touched, { view, ledger });
  if (kind === 'decision') return decisionValues(params, touched, { view }, record);
  if (ACCOUNT.includes(kind)) return accountValues(kind, touched, { view }, record);
  if (kind === 'holding') return holdingValues(record, params, touched, { ledger });
  if (kind === 'payout') return payoutValues(params, touched, { view });
  if (kind === 'yearly') return yearlyValues(params, touched, { ledger });
  if (kind === 'cash') return { date: record?.date || today, type: params.type === 'withdrawal' || record?.type === 'withdrawal' ? 'withdrawal' : 'deposit', amountCny: numeric(record && Math.abs(record.amountCny)), use: record?.use || '', note: record?.note || '', ...touched };
  const side = record ? (record.side === 'sell' ? 'sell' : 'buy') : params.side === 'sell' ? 'sell' : 'buy';
  const symbol = touched.symbol || (record ? symbolOf(record.symbol) : params.symbol || '');
  const same = record && symbol === symbolOf(record.symbol);
  const date = touched.date || record?.date || today;
  const currency = same && record.currency ? record.currency : symbol ? currencyFor(symbol) : 'CNY';
  const quote = symbol ? quoteOf(symbol).price : null;
  const holding = ledger.snapshot.holdings.find((item) => symbolOf(item.symbol) === symbol);
  // 改旧交易时保留当时的价格；日期也没变的，汇率一起保留。补记以前的，价格不拿今天的行情充当，汇率取那一天的
  const live = !same && date === today;
  return {
    date, side, symbol, currency, shares: numeric(record?.shares), price: same ? numeric(record.price) : live ? numeric(quote) : '',
    fxRate: same && date === record.date ? numeric(record.fxRate) : currency === 'CNY' ? '' : numeric(rateOf(currency, date, view).value),
    feeCny: numeric(record?.feeCny || ''), bucket: (same ? record.bucket : holding?.bucket) === 'income' ? 'income' : 'core', note: record?.note || '', ...whyValues(kind, params, { ledger }), ...touched
  };
}

/* ── 试算结果怎么写 ── */
const missingText = { text: '写一句就行。', reason: '选一个理由，或写一句。', exDate: '除权日不完整，不知道可以留空。', cost: '填一下每股成本。', opening: '填一下开始记账时的股数。', symbol: '先选择证券。', date: '填一下日期。', shares: '填一下股数。', price: '填一下每股价格。', fxRate: '填一下那一天的汇率。', amountCny: '填一下金额。', amount: '填一下到账金额。', gross: '填一下税前股息。', name: '填一下新股名称。', round: '选一下是哪一轮。', expiry: '填一下到期日。', strike: '填一下行权价。', contracts: '填一下张数。', multiplier: '填一下每张多少股，合约说明里有。', right: '选一下方向。', newPrice: '填一下新合约的每股权利金。', endNet: '至少填一项。' };
const FIELD_NAME = { stockMax: '单只上限', incomeMax: '打工仓合计上限', cashFloor: '现金底线', dividendGoal: '年股息目标', cash: '现金余额', debt: '负债余额', cost: '每股成本', costRate: '汇率', taxRate: '税率', perShare: '每股分红', opening: '股数', shares: '股数', price: '每股价格', fxRate: '汇率', feeCny: '交易费用', amountCny: '金额', amount: '到账金额', gross: '税前股息', tax: '税款', date: '日期', startNet: '期初净资产', endNet: '期末净资产', inflow: '净入金', dividend: '实际股息', gain: '年度收益', rate: '收益率', yieldRate: '股息率', strike: '行权价', contracts: '张数', multiplier: '每张股数', net: '整笔净额', fee: '费用', newPrice: '新合约的权利金', newFee: '新合约的费用', 'card:contracts': '持仓张数', 'card:average': '平均价', 'card:basis': '成本基础', 'card:value': '市值', 'card:mark': '标记价', 'card:close': '收盘价', 'card:bid': '买价', 'card:ask': '卖价', 'card:day': '当日盈亏' };
export function problemText(problem, { view, f, nameOf }) {
  const on = (date) => datedLabel(date, view.today);
  return {
    blank: () => missingText[problem.field],
    'not-number': () => `${FIELD_NAME[problem.field]}要填数字。`,
    separator: () => `${FIELD_NAME[problem.field]}里的逗号或空格放得不对，看不准是多少。小数用点，比如 12.50。`,
    'too-small': () => (problem.field === 'rate' ? '收益率不会低于 −100%。' : ['fee', 'newFee', 'feeCny', 'tax', 'taxRate', 'perShare', 'dividend', 'yieldRate'].includes(problem.field) ? `${FIELD_NAME[problem.field]}不能是负数。` : `${FIELD_NAME[problem.field]}要大于 0。`),
    negative: () => '负债填正数就行，没有负债就填 0。',
    'no-rule': () => '至少写一条，没写的就是没设。',
    'too-long': () => '写得太长了，留在 2000 字以内。',
    'share-too-large': () => `${FIELD_NAME[problem.field]}不会超过 100%。`,
    'fee-too-large': () => (['fee', 'newFee'].includes(problem.field) ? '费用比收到的权利金还多，看看是不是填错了。' : '费用比成交额还多，看看是不是填错了。'),
    'not-whole': () => '张数要填整数。',
    'expiry-early': () => (problem.own ? `${on(problem.date)}已经${problem.own === 'close' ? '买回' : '交收'}过，到期日不会比这更早。` : `到期日不会早于成交日 ${on(problem.date)}。`),
    'roll-same': () => '新合约和原来的一样，换个到期日或行权价。',
    'same-ref': () => `这个成交单号在${on(problem.date)}已经记过了，同一笔不用再记。`,
    'not-expired': () => `${on(problem.date)}才到期，到期以后再记。`,
    'settled-early': () => `交收不会早于成交日 ${on(problem.date)}。`,
    'option-over': () => (problem.own ? html`已经了结了 ${f.shares(problem.contracts)} 张，开仓不能比这少。` : problem.contracts > 0 ? html`这张合约只剩 ${f.shares(problem.contracts)} 张。` : '这张合约已经全部了结了。'),
    'before-open': () => (problem.own ? `${on(problem.date)}已经了结过，开仓不会晚于这一天。` : `${on(problem.date)}才开仓，日期不会早于这一天。`),
    'after-expiry': () => (problem.own ? `${on(problem.date)}已经到期，买回不会晚于这一天。` : `${on(problem.date)}到期，交收不会晚过一个星期。`),
    'choose-trade': () => '账上已经有一笔对得上的，选一下是不是同一笔，免得记两遍。',
    'not-linkable': () => '那笔的股数不够，或者已经关联了别的接货。',
    'option-settled': () => (problem.field ? '已经了结过的合约，正股、行权价、每张股数和币种不能再改。' : '先删掉了结记录，再删合约。'),
    'trade-changed': () => '接货带出的那笔买卖后来单独改过，日期、张数和汇率到那一笔里改。',
    'linked-option': () => `期权${problem.symbol ? `（${nameOf(problem.symbol)}）` : ''}关联着这笔${problem.field ? '，日期、价格、方向和股数要对得上。先取消关联，再改' : '。先取消关联，再删'}。`,
    'trade-gone': () => '关联的那笔买卖已经不在账本里了。',
    'before-buy': () => (problem.own === 'buy' ? `${on(problem.date)}已经卖出过，缴款不会晚于这一天。` : `${on(problem.date)}才缴款，卖出不会早于这一天。`),
    'ipo-oversold': () => (problem.own === 'buy' ? html`已经卖出 ${f.shares(problem.shares)} 股，中签股数不能比这少。` : problem.shares > 0 ? html`这一轮只剩 ${f.shares(problem.shares)} 股。` : '这一轮已经卖完了。'),
    'too-large': () => `${FIELD_NAME[problem.field]}太大了，看看是不是多打了几位。`,
    'too-old': () => '日期太早了，看看年份对不对。',
    future: () => '日期还没到，等到了再记。',
    'too-late': () => '日期太远了，看看年份对不对。',
    'before-ex': () => `除权日是 ${on(problem.date)}，到账不会早于这一天。`,
    'tax-too-large': () => '税款比税前股息还多，看看是不是填反了。',
    'not-held': () => `没有持有${nameOf(problem.symbol)}，不能卖出。`,
    oversold: () => (problem.own ? html`${on(problem.date)}的持股不够，还差 ${f.shares(problem.shares)} 股。` : html`这样改以后，${on(problem.date)}卖出${nameOf(problem.symbol)}时会差 ${f.shares(problem.shares)} 股。先处理那笔卖出。`),
    'rate-too-large': () => '税率不会超过 100%。',
    'cost-too-low': () => '后来买入的价格比这个高，平均成本不会这么低。看看是不是填成了开始记账时的成本。',
    'ex-after': () => '除权日不会晚于到账日。',
    'payout-recorded': () => html`${on(problem.date)}已经记过这一笔了，不用再记。<button type="button" class="textBtn" data-a="form:separate">这是另一笔</button>`,
    'never-held': () => `账上没有持有过${nameOf(problem.symbol)}。`,
    'before-opening': () => `账本从 ${on(problem.date)}开始记，更早的买卖已经包含在期初持股里，不用再记。`,
    gone: () => '这笔记录已经不在账本里了。',
    'changed-elsewhere': () => '这笔记录刚在别处改过。你没动过的几项已经换成最新的，看一眼再保存。',
    'later-change': () => '这笔记录后来又改过，从最近的一次撤起。',
    unchanged: () => '没有改动。'
  }[problem.code]();
}
const FAILED = {
  quota: '这台设备的空间不够，还没有保存。填的内容都留着，腾出空间后再点一次保存。',
  future: '账本由更新的版本保存过，请更新后再记。填的内容都留着。',
  moved: '账本刚在别处更新过，上面的数字已经重新算好。没问题就再点一次保存。',
  'other-book': '账本刚换成了另一份，这一笔没有记进去。',
  'book-moved': '账本刚在别处更新过，看一眼再换。',
  book: '还没有换成，现在的账本没有变，再点一次就行。',
  other: '还没有保存成功，账本没有变。填的内容都留着，再点一次保存就行。'
};
export const failureText = (reason) => FAILED[reason] || FAILED.other;

/* 前后变化。只写会变的和用得上的 */
/* 股息：现金多了多少、全年预计变成多少 */
function receiptRows({ cash, receipt }, { f, view }) {
  const plus = { plus: true, digits: 2 };
  const { action, projected, years, date, dueYear, currency, netCny } = receipt;
  if (action === 'postpone') return html`${kv('改到', datedLabel(date, view.today))}${kv('现金', '不变，到那天再核对')}`;
  const shift = Math.round((projected.after - projected.before) * 100) / 100;
  const own = Number(date.slice(0, 4));
  const many = years.length > 1 || (years[0].year !== projected.year && years[0].before !== years[0].after);
  return html`${currency ? kv('折合人民币', f.cash(netCny, { digits: 2 })) : ''}
    ${cash.before === null ? kv('现金', '没有填写余额，只记这一笔') : cash.delta ? kv(cash.delta > 0 ? '现金增加' : '现金减少', f.cash(cash.delta, plus)) : kv('现金', '不变')}
    ${own && own !== dueYear && !many ? kv('计入', `${own} 年实收`) : ''}${many ? years.map((item) => kv(`${item.year} 年实收`, html`${f.cash(item.before, { digits: 2 })} → ${f.cash(item.after, { digits: 2 })}`)) : ''}
    ${shift ? html`${kv('全年预计调整', f.cash(shift, plus))}${kv('调整后预计', f.cash(projected.after, { digits: 2 }))}` : kv('全年预计', f.cash(projected.after, { digits: 2 }))}`;
}
/* 持仓设置：市值、年股息、浮动盈亏。会变的写出前后 */
const same = ([from, to]) => from === to;
function holdingRows({ symbols: [item], dividends }, { f }) {
  const pair = (values, show) => (same(values) || values[0] === null ? show(values[1]) : html`${show(values[0])} → ${show(values[1])}`);
  const shift = dividends.reduce((sum, one) => sum + one.netCny[1] - one.netCny[0], 0);
  // 清仓的没有市值和浮动盈亏，补成本改的是已实现的那部分
  if (!item.shares[0] && !item.shares[1]) return item.realizedCny[1] === null ? kv('已实现盈亏', '仍缺少买入成本') : kv('已实现盈亏', pair(item.realizedCny, (value) => f.cash(value, { plus: true, digits: 2 })), f.tone(item.realizedCny[1]));
  return html`${same(item.shares) ? '' : kv('持股', html`${f.shares(item.shares[0])} → ${f.shares(item.shares[1])} 股`)}
    ${kv('持仓市值', pair(item.valueCny, (value) => f.cash(value, { digits: 0 })))}${kv('预估税后年股息', pair(item.annualCny, (value) => f.cash(value, { digits: 2 })))}
    ${item.averageCostCny[1] === null ? '' : html`${kv('每股成本 · 人民币', pair(item.averageCostCny, (value) => f.price(value)))}${item.unrealizedCny[1] === null ? '' : kv('浮动盈亏', f.cash(item.unrealizedCny[1], { plus: true, digits: 2 }), f.tone(item.unrealizedCny[1]))}`}
    ${dividends.length ? kv(`待收股息 · ${dividends.length} 笔按新股数重算`, f.cash(shift, { plus: true, digits: 2 })) : ''}`;
}
export function effectRows(effect, { f, nameOf, view }, { side = '' } = {}) {
  if (effect.note) return noteRows(effect.note, { view });
  if (effect.receipt) return receiptRows(effect, { f, view });
  if (effect.ipo) return ipoRows(effect, { f });
  if (effect.option) return optionRows(effect, { f, view });
  if (effect.basis) return accountRows(effect, { f, view });
  if (effect.yearly) return yearlyRows(effect.yearly, { f });
  if (effect.symbols[0]?.valueCny) return holdingRows(effect, { f });
  const plus = { plus: true, digits: 2 };
  const { cash, symbols, deal, inflow, dividends } = effect;
  const many = symbols.length > 1;
  const foreign = deal && deal.currency !== 'CNY';
  const waiting = dividends.reduce((sum, item) => sum + item.netCny[1] - item.netCny[0], 0);
  return html`${foreign ? html`${kv('成交额', html`${f.plain(deal.native, { min: 2, max: 2 })} ${CURRENCY[deal.currency]}`)}${kv(deal.fxRate ? html`折合人民币 · 汇率 ${f.rate(deal.fxRate)}` : '折合人民币', f.cash(deal.cny, { digits: 2 }))}` : ''}
    ${symbols.map((item) => {
    const [from, to] = item.realizedCny;
    const moved = to === null ? null : to - (from ?? 0);
    const realized = side === 'sell' || Math.abs(moved ?? 0) > 0.004;
    return html`${kv(many ? `${nameOf(item.symbol)}持股` : effect.opened ? '新建持仓' : '持股', html`${effect.opened || item.shares[0] === item.shares[1] ? '' : html`${f.shares(item.shares[0])} → `}${f.shares(item.shares[1])} 股`)}
      ${realized ? (to === null ? kv('已实现收益', '缺少买入成本') : kv(item.realizedComplete ? '已实现收益' : '已实现收益 · 已知成本部分', f.cash(moved, plus), f.tone(moved))) : ''}`;
  })}
    ${cash.before === null ? kv('现金', '没有填写余额，只记这一笔') : html`${kv('现金变化', f.cash(cash.delta, plus))}${kv('变更后现金', f.cash(cash.after, { digits: 2 }))}`}
    ${inflow ? kv(`${inflow.year} 年净入金`, f.cash(inflow.after, { digits: 2 })) : ''}
    ${dividends.length ? kv(`待收股息 · ${dividends.length} 笔按新股数重算`, f.cash(waiting, plus)) : ''}`;
}

export function notesOf(effect, context) {
  const { cash } = effect;
  if (effect.basis) return accountNote(effect, context);
  if (effect.yearly) return '';
  const own = effect.option && optionNote(effect, context);
  if (own) return own;
  if (effect.early) return hint('这笔在开始记账以前，已经包含在期初持股里。现在的持股和现金不变，只用来算成本和盈亏。', 'plain');
  if (cash.before === null) return '';
  if (effect.absorbed) return hint(`这天在现金校准之前，已经包含在余额里，${cash.delta === 0 ? '现金不变' : '不再另算'}。`, 'plain');
  if (effect.frozen) return hint('校准现金时已经包含在余额里，改了现金也不变。', 'plain');
  return cash.after < 0 && cash.delta < 0 ? hint('现金会变成负数，看看是不是漏记了入金。') : '';
}

/* ── 画 ── */
const sides = (name, list, current) => html`<div class="tabs" role="group" aria-label="买卖方向">${list.map(([value, text]) => html`<button type="button" data-a="form:${name}:${value}" aria-pressed="${value === current ? 'true' : 'false'}">${text}</button>`)}</div>`;

/* 汇率从哪来、什么时候的。用户填过的不再说 */
function fxNote(kind, values, touched, { view, f, ledger, params }) {
  if (kind === 'holding') return touched.costRate !== undefined || !values.cost || values.currency === 'CNY' ? '' : ledger.find('holdings', params.id)?.openingCost ? '' : `按${view.openingDate ? `${datedLabel(view.openingDate, view.today)}开始记账时` : '现在'}的汇率折算，知道买入时的可以改。`;
  // 到期作废不收不付，用不上汇率
  if (kind === 'expire' || values.currency === 'CNY' || touched.fxRate !== undefined) return '';
  if (OPTION.includes(kind) && params.id && !touched.date) return '';
  const record = kind === 'trade' && params.id ? ledger.find('trades', params.id) : null;
  const same = record && values.symbol === symbolOf(record.symbol);
  if (same && values.date === record.date) return '';
  const { value, from, on } = rateOf(values.currency, values.date, view);
  const old = same ? `原来记的是 ${f.rate(Number(record.fxRate))}。` : '';
  if (value === null) return values.date === view.today ? '暂时没有取到汇率，填一下成交时的汇率。' : `这一天没有留下汇率，填一下当天的。${old}`;
  if (from === 'ledger') return '用的是上次的汇率，可修改。';
  if (from === 'day') return on === values.date ? `已填入当天的汇率，可修改。${old}` : `那天没有汇率，用的是 ${datedLabel(on, view.today)}的，可修改。${old}`;
  return `行情汇率更新于 ${datedLabel(view.sources.ratesOn || view.market.date, view.today)}${view.market.time && (view.sources.ratesOn || view.market.date) === view.market.date ? ` ${view.market.time}` : ''}，可修改。`;
}

const NAMES = { CNY: '人民币', HKD: '港元', USD: '美元' };
/* 持仓设置：定稿第 14 组。股数只读，期初股数只有开始记账时就有的才列 */
function holdingForm(values, { view, f, nameOf }) {
  const item = view.holdings.find((one) => one.symbol === values.symbol);
  const start = view.openings.find((one) => one.symbol === values.symbol);
  const paid = `每股分红 · ${values.currency}`;
  const own = view.dividends && item?.dividendPerShareCny !== null && item ? item.dividendPerShareCny / item.fxRate : null;
  const cost = start ? field(values.costKind === 'average' ? `每股成本 · ${values.currency}` : `${values.kinds.length > 1 ? '期初' : ''}每股成本 · ${values.currency}`, 'cost', { value: values.cost, mode: 'decimal', extra: html`placeholder="选填"` })
    : field('每股成本 · CNY', 'costShown', { value: item?.averageCostCny === null || !item ? '' : item.averageCostCny.toFixed(2), extra: html`readonly` });
  return html`<div class="secRow">${row({ action: 'sheet:security:holding', lead: mark(values.symbol, nameOf(values.symbol)), title: nameOf(values.symbol), note: `${code(values.symbol)} · 点击切换` })}</div>
    ${choices('归仓', 'bucket', [['core', BUCKET_NAMES[1]], ['income', BUCKET_NAMES[2]]], values.bucket)}
    ${!item?.shares ? cost : fields(field('股数', 'held', { value: item ? String(item.shares) : '0', extra: html`readonly` }), cost)}
    ${start && values.kinds.length > 1 ? choices('成本按哪天的', 'costKind', [['average', '现在的平均成本，和券商显示的一样'], ['opening', '开始记账时的成本，不含后来的买入']], values.costKind) : ''}
    ${start && values.currency !== 'CNY' ? field(`成本汇率 · 1 ${CURRENCY[values.currency]}兑人民币`, 'costRate', { value: values.costRate, mode: 'decimal' }) : ''}
    ${fields(field(paid, 'perShare', { value: values.perShare, mode: 'decimal', extra: html`placeholder="${own === null ? '自动获取' : `自动 ${Number(own.toFixed(4))}`}"` }), field('预扣税率 %', 'taxRate', { value: values.taxRate, mode: 'decimal', extra: html`placeholder="没填按上次实扣"` }))}
    ${!item?.shares ? '' : field('现价 · 人民币', 'quote', { value: item.priceCny === null ? '暂无报价' : item.priceCny.toFixed(2), extra: html`readonly` })}
    ${start ? html`<details class="more" ${values.opened ? 'open' : ''}><summary><span class="terms">开始记账时已有 ${f.shares(start.shares)} 股</span><span class="side">更正</span></summary>${field('开始记账时的股数', 'opening', { value: values.opening, mode: 'decimal' })}</details>` : ''}
    ${hint(start ? '股数随买卖记录变化。修订成本不产生现金流。' : '股数和成本随买卖记录变化。', 'plain')}`;
}
function payoutForm(values, { view, nameOf }) {
  const pick = values.symbol ? secRow(values.symbol, { nameOf, action: 'sheet:security:payout', end: '更换' }) : row({ action: 'sheet:security:payout', lead: symbolIcon('find'), title: '选择证券', note: '持有中或已清仓的公司' });
  const paidIn = values.symbol ? [...new Set([values.currency, currencyFor(values.symbol), 'CNY'])] : ['CNY'];
  return html`<div class="secRow">${pick}</div>
    ${fields(field('到账日', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` }), field(`到账金额 · ${values.currency}`, 'amount', { value: values.amount, mode: 'decimal' }))}
    ${paidIn.length > 1 ? fields(choices('入账币种', 'currency', paidIn.map((name) => [name, NAMES[name]]), values.currency), values.currency === 'CNY' ? '' : field(`汇率 · 1 ${CURRENCY[values.currency]}兑人民币`, 'fxRate', { value: values.fxRate, mode: 'decimal' })) : ''}
    ${fields(field(`实扣税款 · ${values.currency}`, 'tax', { value: values.tax, mode: 'decimal', extra: html`placeholder="选填"` }), field('除权日', 'exDate', { type: 'date', value: values.exDate, extra: html`max="${values.date}"` }))}
    ${field('备注', 'note', { value: values.note, extra: html`placeholder="选填"` })}${hint('除权日不知道就空着。以后数据源收录了这次派息，会自动认出来，不会多一笔。', 'plain')}`;
}

/* 资金管理的四个标签。入金和出金之间，填到一半的内容跟过去 */
function moneyTabs(kind, values) {
  const now = ACCOUNT.includes(kind) ? kind : values.type;
  const list = [['deposit', '入金'], ['withdrawal', '出金'], ['calibrate', '校准现金'], ['liability', '负债']];
  return html`<div class="tabs fluid" role="group" aria-label="记什么">${list.map(([value, text]) => html`<button type="button" data-a="form:${kind === 'cash' && !ACCOUNT.includes(value) ? 'type' : 'swap:cash'}:${value}" aria-pressed="${value === now ? 'true' : 'false'}">${text}</button>`)}</div>`;
}
/* 打新：在途轮次是列表，另两个是表单 */
export function ipo(context) {
  const kind = kindOf('ipo', context.params);
  return kind ? draw(kind, context.params, context) : rounds(context);
}
const removeText = (kind, params, { view }) => { if (kind === 'decision') return '删除这一条'; if (OPTION.includes(kind)) return optionRemoveText(kind, params, { view }); if (kind === 'yearly') return '删除这一年的回填'; const sold = kind === 'ipo' ? view.ipoRounds.find((item) => item.id === params.id)?.sells.length : 0; return kind === 'ipo' ? `删除这一轮${sold ? `和它的 ${sold} 笔卖出` : ''}` : '删除这笔记录'; };
const missing = (kind, params, { ledger, view }) => (kind === 'model' ? false : kind === 'decision' ? decisionMissing(params, { ledger, view }) : OPTION.includes(kind) ? optionMissing(params, { view }) : kind !== 'yearly' && params.id && (!ledger.find(FAMILY[kind], params.id) || (params.leg && !view.ipoRounds.some((item) => item.id === params.id && item.sells.some((sell) => sell.id === params.leg)))));

function draw(kind, params, context) {
  const { view, f, ledger, drafts, nameOf, ui } = context;
  if (f.hidden) return locked();
  if (kind === 'holding' && !ledger.find('holdings', params.id)) return empty('没有持有这只证券', '它可能已经不在账本里了。', 'pie', ['查看持仓', 'go:holdings']);
  if (missing(kind, params, context)) return empty('没有找到这笔记录', '它可能已经删掉了。', 'receipt', IPO.includes(kind) ? ['查看打新', 'form:swap:ipo'] : ['查看流水', 'go:records']);
  if (kind === 'ipoSell' && !params.id && !canSell(view)) return html`${ipoTabs('sell')}${noRounds()}`;
  const draft = drafts.get(keyOf(kind, params));
  const touched = draft?.values || {};
  const values = valuesOf(kind, params, touched, context);
  const date = field('日期', 'date', { type: 'date', value: values.date, extra: html`max="${view.today}" required` });
  const note = field('备注', 'note', { value: values.note, extra: html`placeholder="选填"` });
  const tail = html`<div class="fxNote">${values.currency && fxNote(kind, values, touched, context) ? hint(fxNote(kind, values, touched, context), 'plain') : ''}</div><div class="calculated"></div><div class="formNote" role="alert"></div>${primary('保存')}`;
  const back = draft && Object.keys(touched).length && !ui.filling && carried !== draft.op ? html`<p class="hint plain resumed">接着上次没记完的填。<button type="button" class="textBtn" data-a="form:restart">重新填</button></p>` : '';
  const remove = params.id && kind !== 'holding' && removeText(kind, params, context) && (kind !== 'yearly' || ledger.find(FAMILY.yearly, params.id)) ? html`<button type="button" class="danger" data-a="form:remove">${removeText(kind, params, context)}</button>` : '';
  const form = (body) => inset(html`${back}<form class="calculator" novalidate>${body}${tail}</form>${remove}`, 'bottom');
  if (kind === 'cash') {
    return html`${params.id ? '' : moneyTabs(kind, values)}<div class="hero"><div class="cap">账面现金 · CNY</div>${view.totals.cashCny === null ? html`<div class="subline">没有填写现金余额，出入金照样记进流水。</div>` : f.hero(view.totals.cashCny)}</div>
      ${form(html`${params.id ? choices('类型', 'type', [['deposit', '入金'], ['withdrawal', '出金']], values.type) : ''}${date}${field('金额 · CNY', 'amountCny', { value: values.amountCny, mode: 'decimal' })}${values.type === 'withdrawal' ? choices('用途', 'use', [['', '转出投资账户'], ['living', '生活支出']], values.use) : ''}${note}`)}${params.id || !usesRow(context) ? '' : inset(usesRow(context), 'bottom')}`;
  }
  if (ACCOUNT.includes(kind)) return html`${params.id ? '' : moneyTabs(kind, values)}${accountHero(kind, context)}${form(accountForm(kind, values, context))}${params.id ? '' : historyRow()}`;
  if (IPO.includes(kind)) return html`${params.id ? '' : ipoTabs(kind === 'ipo' ? 'buy' : 'sell')}${form(ipoForm(kind, values, params, context))}`;
  if (OPTION.includes(kind)) return form(html`${optionForm(kind, values, params, context)}${kind === 'option' ? whyField(values, values.right) : ''}`);
  if (kind === 'holding') return html`${form(holdingForm(values, context))}${inset(row({ action: `form:open:trade:buy:${values.symbol}`, lead: symbolIcon('buy'), title: '记录交易', note: '买入或卖出这只证券' }), 'bottom')}`;
  if (kind === 'payout') return form(payoutForm(values, context));
  if (kind === 'yearly') return form(yearlyForm(values, context));
  if (kind === 'model') return form(modelForm(values, context));
  if (kind === 'decision') return form(decisionForm(values, context));
  const foreign = values.currency !== 'CNY';
  const pick = values.symbol ? secRow(values.symbol, { nameOf, action: `sheet:security:${values.side}`, end: '更换' }) : row({ action: `sheet:security:${values.side}`, lead: symbolIcon('find'), title: '选择证券', note: values.side === 'sell' ? '持有中的公司' : '公司名称或代码' });
  const fee = field('交易费用 · CNY', 'feeCny', { value: values.feeCny, mode: 'decimal', extra: html`placeholder="0"` });
  return html`${params.id ? '' : sides('side', [['buy', '买入'], ['sell', '卖出']], values.side)}
    ${form(html`<div class="secRow">${pick}</div>${params.id ? choices('方向', 'side', [['buy', '买入'], ['sell', '卖出']], values.side) : ''}
      ${fields(date, choices('归仓', 'bucket', [['core', BUCKET_NAMES[1]], ['income', BUCKET_NAMES[2]]], values.bucket))}
      ${fields(html`<div class="withAll">${field('股数', 'shares', { value: values.shares, mode: 'decimal' })}<button type="button" class="textBtn all" data-a="form:all" hidden>全部</button></div>`, field(`每股价格 · ${values.currency}`, 'price', { value: values.price, mode: 'decimal' }))}
      ${foreign ? fields(fee, field(`汇率 · 1 ${CURRENCY[values.currency]}兑人民币`, 'fxRate', { value: values.fxRate, mode: 'decimal' })) : fee}${note}${whyField(values, values.side)}`)}`;
}
export const trade = (context) => draw('trade', context.params, context);
export const cash = (context) => draw(kindOf('cash', context.params), context.params, context);
export const holding = (context) => draw('holding', context.params, context);
export const payout = (context) => draw('payout', context.params, context);
export const option = (context) => draw(kindOf('option', context.params), context.params, context);
export const yearly = (context) => draw('yearly', context.params, context);
export const rules = (context) => draw('model', context.params, context);
export const thought = (context) => draw('decision', context.params, context);

/* 新记录存好以后怎么称呼它 */
export const revisionName = (item, nameOf) => (item.rolled ? `${RIGHT[(item.after || item.before).right]} 展期 · ${nameOf(symbolOf((item.after || item.before).symbol))}` : recordName(item.family, item.after || item.before, nameOf, item.leg || item.recordId));
export function recordName(family, item, nameOf, part = '') {
  if (family === 'account') return part === 'cash' ? '现金余额' : '负债';
  if (family === 'yearlyManual') return `${part} 年回填`;
  if (family === 'investModels') return item?.stopped ? '停用投资模型' : '投资模型';
  if (family === 'decisions') return `${item?.link ? '理由' : '判断'} · ${nameOf(symbolOf(item?.symbol))}`;
  if (!item) return '记录';
  if (family === 'ipoRounds') return `${part.startsWith('ips_') ? '打新卖出' : '打新缴款'} · ${item.name}`;
  if (family === 'holdings') return nameOf(symbolOf(item.symbol));
  if (family === 'options') { const event = (item.events || []).find((one) => one.id === part); return `${part.startsWith('oe_') ? `${RIGHT[item.right]} ${{ close: '平仓', expire: '到期' }[event?.kind] || settleName(item.right)}` : optionTitle(item)} · ${nameOf(symbolOf(item.symbol))}`; }
  if (family === 'dividendLedger') return `股息 · ${nameOf(symbolOf(item.symbol))}`;
  return family === 'trades' ? `${item.side === 'sell' ? '卖出' : '买入'} · ${nameOf(symbolOf(item.symbol))}` : item.type === 'withdrawal' ? (item.use === 'living' ? '生活支出' : '出金') : '入金';
}

/* ── 接上交互 ──
   tools：getContext 取最新的上下文，redraw 整页重画，leave 存好后离开，replace 换成另一张表单，notice 提示 */
export function connectForm(route, params, main, tools) {
  const kind = kindOf(route, params);
  const { drafts, ledger, ui } = tools.getContext();
  const key = keyOf(kind, params);
  const form = main.querySelector('form.calculator');
  if (!form && missing(kind, params, tools.getContext())) void drafts.clear(key);
  if (!form) return { refresh: tools.redraw, act() {}, stop() {} };
  ui.filling = true; carried = '';
  const record = params.id ? ledger.find(FAMILY[kind], params.id) : null;
  let draft = structuredClone(drafts.start(key));
  if ((record || kind === 'yearly') && draft.seen === undefined) draft.seen = seenOf(record);
  let shown = null; let timer = 0; let saving = false; let stopped = false; let pressing = () => false;
  const [out, note, button] = [form.querySelector('.calculated'), form.querySelector('.formNote'), form.querySelector('.primary')];
  const context = () => ({ ...tools.getContext(), params });
  const values = () => valuesOf(kind, params, draft.values, tools.getContext());
  /* 持仓设置和年度回填只交动过的几项，没动过的不会被顺手改写 */
  // 没动过的理由不带上，免得把别处刚改的盖回去
  const bare = (current) => { if (!['trade', 'option'].includes(kind)) return current; const { whyTag, whyText, ...rest } = current; return { ...rest, ...Object.fromEntries(['whyTag', 'whyText'].filter((name) => draft.values[name] !== undefined).map((name) => [name, draft.values[name]])) }; };
  const intent = (current = values()) => (OPTION.includes(kind) && kind !== 'option' ? { kind, option: params.id || params.option, values: current, touched: draft.values, ...(params.leg ? { id: params.leg, seen: draft.seen } : {}) } : kind === 'ipoSell' ? { kind, round: params.id || current.round, values: current, touched: draft.values, ...(params.id ? { id: params.leg, seen: draft.seen } : {}) } : { kind, values: ['holding', 'yearly'].includes(kind) ? draft.values : bare(current), touched: draft.values, ...(params.id ? { id: params.id, seen: draft.seen } : {}), ...(kind === 'trade' && draft.values.bucket !== undefined ? { moveBucket: true } : {}) });
  const keep = () => (Object.keys(draft.values).length ? drafts.save(key, draft) : drafts.clear(key, draft));
  const say = (content) => { note.innerHTML = content ? hint(content) : html``; };

  /* 这一份的标识在账上已经有了（另一个标签页存的，或存完没来得及清掉草稿）。same 是内容也一样 */
  function recorded() {
    const revision = ledger.recorded(draft.op);
    return revision && { revision, same: sameContent(kind, draft.values, revision.after, revision.leg, revision, ledger.revisions()) };
  }
  /* 标识已经用掉、内容却不同：后填的留着，接着改已经记下的那一笔，不另记一笔，也不悄悄盖掉 */
  async function follow({ recordId, family }) {
    const now = ledger.find(FAMILY[kind], recordId);
    // 模型不改旧的一版；买卖没动、只改了理由的，账上记的也不是这一笔。都换个标识再存一次
    if (ACCOUNT.includes(kind) || kind === 'quote' || kind === 'model' || (family === 'decisions' && kind !== 'decision')) { draft.op = newOperation(); if (now) draft.seen = seenOf(now); void keep(); calculate({ urge: true }); say('刚才已经存过一次了。现在填的和那次不同，再点一次保存，就按现在填的改。'); return; }
    if ((kind === 'payout' || ([...IPO, 'assign', 'close', 'expire', 'roll'].includes(kind) && !params.id)) && now) { void drafts.clear(key, draft); tools.leave(null); tools.notice(`这笔刚才已经记下了，要改的话在${{ payout: '台账', assign: '期权', close: '期权', expire: '期权', roll: '期权' }[kind] || '打新'}里点开它`); return; }
    if (now && !params.id) {
      const next = keyOf(kind, { id: recordId });
      draft = { ...structuredClone(draft), op: newOperation(), seen: seenOf(now) };
      carried = draft.op;
      await drafts.save(next, draft);
      if (!stopped) tools.replace(kind, { id: recordId }, '这笔刚才已经记下了，现在改的是它。');
      return;
    }
    draft.op = newOperation();
    if (now) draft.seen = seenOf(now);
    void keep(); fill();
    const again = calculate({ urge: true });
    if (again.ok) say(now ? problemText({ code: 'changed-elsewhere' }, tools.getContext()) : '刚才那笔记下后又删掉了。再点一次保存，会重新记一笔。');
  }

  /* 试算。空着的先不催，填错的马上说 */
  function calculate({ urge = false } = {}) {
    clearTimeout(timer);
    if (pressing() && !urge) return null;
    const context = tools.getContext();
    const current = values();
    const result = ledger.preview(intent(current));
    // 记录在别处改过：没动过的换成最新的，动过的留着，让人看一眼再存
    if (!result.ok && result.problem.code === 'changed-elsewhere') {
      draft.seen = seenOf(ledger.find(FAMILY[kind], params.id));
      if (recorded()?.same === false) draft.op = newOperation();
      void keep(); fill();
      const again = calculate({ urge });
      if (again.ok) say(problemText(result.problem, context));
      return { ...again, rebased: true };
    }
    shown = result.ok ? result.effect : null;
    const quiet = !result.ok && ((result.problem.code === 'blank' && result.problem.field !== 'exDate' && !urge) || result.problem.code === 'unchanged' || (!urge && String(draft.values[result.problem.field] ?? '').trim() === '-'));
    const told = result.ok ? html`${effectRows(result.effect, context, { side: current.side })}${notesOf(result.effect, context)}` : '';
    out.innerHTML = told;
    if (kind === 'calibrate') form.querySelector('.fxNote').innerHTML = nearby(result.ok ? result.effect : null, context);
    out.toggleAttribute('hidden', !result.ok || !String(told).trim());
    say(result.ok || quiet ? '' : problemText(result.problem, context));
    return result;
  }
  /* 没动过的几项跟着行情、日期走 */
  function fill() {
    const current = values();
    [...form.elements].forEach((input) => { if (input.name && !input.readOnly && draft.values[input.name] === undefined && input !== document.activeElement && input.value !== String(current[input.name] ?? '')) input.value = current[input.name] ?? ''; });
    const slot = form.querySelector('.fxNote');
    if (kind === 'calibrate') { slot.innerHTML ||= nearby(null, context()); return; }
    const text = ['cash', 'liability', 'yearly', 'quote', ...NOTE, ...IPO].includes(kind) ? '' : fxNote(kind, current, draft.values, context());
    slot.innerHTML = text ? hint(text, 'plain') : '';
    fillAll(current);
  }
  /* 表单以外的数字跟着账本走：页首的余额，打新各轮的剩余股数 */
  function follows() {
    const next = document.createElement('div'); next.innerHTML = draw(kind, params, context());
    const [now, fresh] = [main.querySelector('.hero'), next.querySelector('.hero')];
    if (now && fresh && now.innerHTML !== fresh.innerHTML) now.innerHTML = fresh.innerHTML;
    const [pick, list] = [form.elements.namedItem('round'), next.querySelector('[name=round]')];
    if (pick && list && pick.innerHTML !== list.innerHTML) { const chosen = pick.value; pick.innerHTML = list.innerHTML; pick.value = [...pick.options].some((item) => item.value === chosen) ? chosen : list.value; }
  }
  /* 填的余额和账上对平了：多半是刚确认了股息，或去补上了漏记的那笔。校准已经不需要，这份草稿到此为止 */
  function settle() {
    if (kind !== 'calibrate' || !String(draft.values.amountCny ?? '').trim()) return false;
    const result = ledger.preview(intent());
    if (!result.ok || result.effect.cash.before === null || result.effect.cash.delta) return false;
    void drafts.clear(key, draft);
    ui.settled = result.effect.cash.after; ui.filling = false;
    return true;
  }
  /* 卖出时，一下填进那天能卖的全部股数 */
  const all = form.querySelector('[data-a="form:all"]');
  function fillAll(current) {
    if (!all) return;
    const most = kind === 'ipoSell' ? ipoLeft(current, params, tools.getContext().view) : current.side === 'sell' && current.symbol ? sellableOn(current.symbol, current.date, params.id) : 0;
    all.hidden = !(most > 0); all.dataset.shares = most;
    all.innerHTML = html`全部 ${tools.getContext().f.shares(most)}`;
  }
  /* 换到另一年。两边都还没记过的，填到一半的内容跟过去；那一年已经有了的，看那一年的 */
  function toYear(year) {
    const next = keyOf(kind, { id: year });
    if (!record && Object.keys(draft.values).length && !ledger.find(FAMILY.yearly, year) && !drafts.get(next)) { void drafts.save(next, structuredClone(draft)); carried = draft.op; }
    tools.replace(kind, { id: year });
  }
  /* 手填的汇率只对那一天算数。改到另一天就重新取，填了一半的日期不算 */
  function rateFollowsDate(date) {
    if (draft.values.fxRate === undefined || !(date >= '1990-01-01' && date <= tools.getContext().view.today) || date === draft.rateOn) return;
    delete draft.values.fxRate; delete draft.rateOn;
  }
  form.addEventListener('input', ({ target }) => {
    if (!target.name || target.readOnly || saving) return;
    if (kind === 'yearly' && target.name === 'year') { toYear(target.value); return; }
    draft.values[target.name] = target.value;
    // 又开始填新的余额，“已经一致”那句就不作数了
    if (ui.settled !== undefined) { delete ui.settled; follows(); }
    if (target.name === 'fxRate') draft.rateOn = values().date;
    if (target.name === 'date') { rateFollowsDate(target.value); fill(); }
    if (kind === 'payout') delete draft.values.separate;
    // 换了说法或币种，原来填的数不再是那个意思
    if (target.name === 'costKind') delete draft.values.cost;
    if (target.name === 'currency') ['amount', 'tax', 'fxRate'].forEach((name) => delete draft.values[name]);
    // 选了已经记过的那笔，日期和汇率跟着它
    if (kind === 'assign' && target.name === 'trade') ['date', 'fxRate', 'rateOn'].forEach((name) => delete draft.values[name]);
    if (['costKind', 'currency'].includes(target.name) || (kind === 'assign' && target.name === 'trade') || (kind === 'cash' && target.name === 'type')) { void keep(); tools.redraw(); return; }
    void keep();
    clearTimeout(timer);
    timer = setTimeout(calculate, CALC_MS);
  });
  form.addEventListener('change', ({ target }) => {
    if (saving || stopped || target.readOnly) return;
    // 价格、汇率清空后离开，回到自动填的那个数，看到的和算的始终一致
    if (['price', 'fxRate', 'costRate'].includes(target.name) && !target.value.trim()) { delete draft.values[target.name]; target.value = values()[target.name] ?? ''; void keep(); }
    fill(); calculate();
  });

  /* 填完立刻去点保存：手指按着时试算不能冒出来把按钮顶走，否则这一下就点空了 */
  pressing = guardPress(button, () => { if (!saving && !stopped) calculate(); });

  const busy = (on) => { saving = on; button.disabled = on; button.textContent = on ? '正在保存' : '保存'; form.toggleAttribute('aria-busy', on); [...form.elements].forEach((input) => { if (input !== button) input.disabled = on; }); };
  function finish(revision, repeated) {
    void drafts.clear(key, draft);
    // 新记的缴款和卖出，存好后回到在途轮次，能马上看到结果
    tools.leave(revision, repeated, IPO.includes(kind) && !params.id ? 'ipo' : '');
  }
  fillAll(values());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    const past = recorded();
    if (past?.same) { finish(past.revision, true); return; }
    if (past) { await follow(past.revision); return; }
    const current = values();
    const result = calculate({ urge: true });
    if (result.rebased) return;
    if (!result.ok && result.problem.code === 'unchanged') { finish(null); return; }
    if (!result.ok) { focusOn(result.problem.field); return; }
    busy(true);
    await keep();
    const answer = await ledger.submit(intent(current), { op: draft.op, shown }).catch(() => ({ ok: false, reason: 'interrupted' }));
    if (answer.ok && answer.differs) { busy(false); await follow(answer.revision); return; }
    if (answer.ok) { finish(answer.revision, answer.repeated); return; }
    if (stopped) { tools.notice(failureText(answer.reason)); return; }
    busy(false);
    if (calculate({ urge: true }).rebased) return;
    say(answer.reason === 'problem' ? problemText(answer.problem, tools.getContext()) : failureText(answer.reason));
    note.scrollIntoView({ block: 'nearest' });
  });
  function focusOn(name) {
    if (name === 'symbol') { main.querySelector('.secRow button')?.focus(); note.scrollIntoView({ block: 'nearest' }); return; }
    (form.elements.namedItem(name || '') || button).focus();
  }

  // 上次其实已经存好，只是没来得及清掉草稿。直接告诉他记好了，不留着让人再记一遍
  // 若后来又填了别的，接着改那一笔
  const done = recorded();
  if (done?.same) {
    void drafts.clear(key, draft);
    draft = { op: newOperation(), values: {} };
    queueMicrotask(() => { if (!stopped) { tools.redraw(); tools.notice('上次那笔已经记好了'); } });
  } else if (done) queueMicrotask(() => { if (!stopped) void follow(done.revision); });
  else if (settle()) queueMicrotask(() => { if (!stopped) tools.redraw(); });
  else calculate();

  return {
    refresh() { if (saving) return; if (tools.getContext().f.hidden || missing(kind, params, tools.getContext())) { tools.redraw(); return; } if (settle()) { tools.redraw(); return; } follows(); fill(); calculate(); },
    async act(name, value) {
      if (saving) return;
      if (name === 'pick' && kind === 'holding') { tools.close(); tools.replace('holding', { id: value }); return; }
      if (name === 'all') {
        const input = form.elements.namedItem('shares');
        input.value = all.dataset.shares; draft.values.shares = input.value; void keep(); calculate();
      } else if (name === 'sign') {
        // 手机的数字键盘上没有负号
        const input = form.elements.namedItem(value);
        input.value = /^[-−]/.test(input.value.trim()) ? input.value.trim().slice(1) : `-${input.value.trim()}`;
        draft.values[value] = input.value; input.focus(); void keep(); calculate();
      } else if (name === 'separate') {
        draft.values.separate = true; void keep(); calculate();
      } else if (name === 'pick') {
        // 换了证券，价格、汇率、归仓都按新的取
        (kind === 'option' ? ['fxRate', 'multiplier'] : kind === 'payout' ? ['fxRate', 'currency', 'separate'] : ['price', 'fxRate', 'bucket']).forEach((item) => delete draft.values[item]);
        draft.values.symbol = value;
        void keep(); tools.close(); tools.redraw();
      } else if (name === 'side' || name === 'type') {
        // 没有持有的卖不了，换到卖出就从头选
        const own = params.symbol && (value === 'buy' || held(tools.getContext().view).some((item) => item.symbol === params.symbol));
        const target = { [name]: value, ...(own ? { symbol: params.symbol } : {}) };
        const next = keyOf(kind, target);
        if (name === 'side' && draft.values.whyTag && !whyFits(draft.values.whyTag, value)) delete draft.values.whyTag;
        // 填到一半换方向，内容跟过去。那一边原来没记完的，只在这边还空着时接着用
        if (next !== key && Object.keys(draft.values).length) { const moved = structuredClone(draft); if (value === 'sell' && moved.values.symbol && !held(tools.getContext().view).some((item) => item.symbol === moved.values.symbol)) ['symbol', 'price', 'fxRate', 'bucket'].forEach((item) => delete moved.values[item]); void drafts.save(next, moved); carried = moved.op; }
        tools.replace(kind, target);
      } else if (name === 'restart') { void drafts.fresh(key, draft); tools.redraw(); }
      else if (name === 'remove') {
        busy(true); button.textContent = '保存';
        // 带上眼前看到的这一版。别处刚改过就先换成最新的，不删没见过的内容
        const answer = await ledger.remove(FAMILY[kind], params.id, draft.seen, params.leg).catch(() => ({ ok: false, reason: 'interrupted' }));
        if (answer.ok) { finish(answer.revision, answer.repeated); return; }
        if (stopped) return;
        busy(false);
        if (answer.problem?.code === 'changed-elsewhere') { calculate(); say('这笔记录刚在别处改过，已经换成最新的。还要删的话，再点一次。'); } else say(answer.reason === 'problem' ? problemText(answer.problem, tools.getContext()) : '还没有删掉，账本没有变。再点一次就行。');
        note.scrollIntoView({ block: 'nearest' });
      }
    },
    stop() { stopped = true; clearTimeout(timer); }
  };
}
