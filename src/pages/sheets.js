/* 弹层内容。返回标题、正文、底部按钮，并可在打开后接上交互。 */
import { html } from '../ui/html.js';
import { yearInfo } from './income.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { empty, field, fields, hint, kv, primary, row, symbolIcon } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { THEMES } from '../ui/theme.js';
import { mark } from '../ui/marks.js';
import { companyProfile } from '../selectors/company.js';
import { dividendYear, sumOf } from '../selectors/dividends.js';
import { valuationInfo } from './business.js';
import { returnInfo, trade } from './company.js';
import { decision, modelSheet, uses } from './decisions.js';
import { longInfo, longSample } from './long.js';
import { observation } from './observe.js';
import { security } from './forms.js';
import { round } from './fund.js';
import { changeOf } from '../selectors/read-model.js';
import { changeCauses, changeSummary, connectCauses } from './change.js';
import { payoutId } from '../commands/receipt.js';
import { option, optionLeg, optionNew } from './options.js';
import { receipt, receipts } from './receipt.js';
import { calibration, debt, ipoLeg, recordFilter, trail, trailRow } from './records.js';
import { flow, revision } from './revisions.js';
import { proof } from './share.js';
import { BUCKET_NAMES } from './dividends.js';
import { CURRENCY, RANGES, code, held, isMarket, marketNote, names, ownNote, ownWord, sortReasons } from './shared.js';

/* 估值页里换公司，仍留在估值页，只列有经营数据的 */
function picker({ view, nameOf, route }) {
  const covered = Object.keys(view.business.companies);
  const target = route === 'valuation' ? 'valuation' : 'company';
  const owned = [...new Set([...held(view).map((item) => item.symbol), ...view.positions.map((item) => item.symbol), ...view.receipts.map((item) => item.symbol)])];
  const symbols = [...new Set([...owned, ...covered])].filter((symbol) => target === 'company' || covered.includes(symbol));
  const active = new Set(held(view).map((item) => item.symbol));
  const results = (text) => {
    const query = text.trim().toUpperCase();
    const hits = symbols.filter((symbol) => symbol.includes(query) || nameOf(symbol).toUpperCase().includes(query));
    return hits.length ? html`${hits.map((symbol) => row({ action: `${target}:${symbol}`, lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: `${code(symbol)}${active.has(symbol) ? '' : owned.includes(symbol) ? ' · 已清仓' : ' · 未持有'}` }))}` : empty('没有找到', '换个名称或代码试试。', 'find');
  };
  return {
    title: '查找公司', tall: true,
    body: html`<input class="search" type="search" placeholder="公司或代码" aria-label="公司或代码" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><div class="results">${results('')}</div>`,
    connect(layer) { layer.querySelector('.search').addEventListener('input', (event) => { layer.querySelector('.results').innerHTML = results(event.target.value); }); }
  };
}

/* 口径说明。缺成本、缺股息数据的公司在这里点名，页面上只留破折号 */
function holdingInfo({ view, nameOf }) {
  const list = held(view);
  const who = (key) => list.filter((item) => item[key] === null && item.price !== null).map((item) => item.symbol);
  const [cost, dividend] = [who('unrealizedPnlCny'), who('annualDividendCny')];
  return { title: '持仓口径', body: html`${hint('现价、每股成本和每股股息都折算为人民币。顶部的仓位按股票市值计算。', 'plain')}
    ${hint('股息率是过去 12 个月每股股息除以现价，未扣税。年化股息按当前股数推算，填过税率的已扣税，与全年预计到账不是同一个数。“已到账”只算今年。', 'plain')}
    ${cost.length ? hint(`${names(cost, nameOf).trim()}还缺成本，没有算进浮动盈亏。`, 'plain') : ''}${dividend.length ? hint(`${names(dividend, nameOf).trim()}没有股息数据，没有算进年化股息。`, 'plain') : ''}
    ${view.closed.length ? hint('已清仓的总回报是已实现盈亏加上全部实收股息，清仓后到账的也在内。', 'plain') : ''}` };
}

const appearance = ({ theme }) => ({ title: '外观', body: html`<div role="radiogroup" aria-label="外观">${THEMES.map(([key, name]) => html`<button type="button" class="row" role="radio" aria-checked="${key === theme ? 'true' : 'false'}" data-a="theme:${key}"><span class="grow"><strong>${name}</strong></span>${key === theme ? html`<span class="chosen">${icon('check')}</span>` : ''}</button>`)}</div>` });
function dividendFilter({ ui }) {
  return { title: '筛选仓位', body: BUCKET_NAMES.map((name, index) => row({ action: `pick:bucket:${index}`, title: name, side: (ui.bucket ?? 0) === index ? html`<span class="chosen">${icon('check')}</span>` : '', value: ' ' })) };
}
function dividendInfo({ view, f, ui, year, route }) {
  const data = dividendYear(view, year, route === 'dividends' ? ui.bucket : 0);
  const due = sumOf(data.items.filter((item) => item.status === 'due'));
  if (!data.live) return { title: `${year} 年实收`, body: html`${kv('全年实收', f.cash(data.totalCny))}${due ? kv('到期未核对', f.cash(due)) : ''}
    ${!data.onlyTotal && data.totalCny !== data.recordedCny ? hint(html`年度合计以手填为准，逐笔记录合计 ${f.cash(data.recordedCny)}。`, 'plain') : ''}${hint('已结束的年份只算确认到账的，不加预估。', 'plain')}` };
  return { title: '股息口径', body: html`${kv('今年已到账', f.cash(data.parts[0]))}${kv('已公告未收', f.cash(data.parts[1]))}${due ? kv('其中待核对', f.cash(due)) : ''}${kv('尚未公告的预估', f.cash(data.parts[2]))}${kv('全年预计', f.cash(data.totalCny))}
    ${hint('确认到账后才计入现金和实收。预估按往年派息推算，金额和日期都可能变。', 'plain')}` };
}
const PAYOUT = {
  received: ['股息已到账', '到账日', '实收金额', ''], due: ['待核对', '派付日', '预计金额', '派付日已到。收到后确认，才会计入现金和实收。'],
  pending: ['待派付', '预计派付日', '预计金额', '已经除权，还没到派付日，暂不计入现金。'], announced: ['已公告未收', '预计派付日', '预计金额', '派付日还没到，暂不计入现金。'],
  forecast: ['预估股息', '预计派付日', '预计金额', '按往年派息推算，金额和日期都是估计。']
};
/* 除权日之前持有才有这笔股息。成交记录说得出那天持有多少，就写出来 */
function basis(item, { view, f }) {
  if (!item.exDate || !item.shares) return '';
  const before = Boolean(view.openingDate) && item.exDate < view.openingDate;
  const sold = item.late ? view.trades.filter((entry) => entry.symbol === item.symbol && entry.side === 'sell' && entry.date < item.payDate).reduce((last, entry) => (entry.date > last ? entry.date : last), '') : '';
  const on = (date) => datedLabel(date, view.today);
  return html`${sold ? hint(html`${on(item.exDate)}除权时登记的是 ${f.shares(item.shares)} 股，${on(sold)}清仓不影响领取，所以清仓后才到账。`, 'plain') : before ? hint('除权在开始记账之前，股数以这笔记录为准。', 'plain') : ''}`;
}
/* 总回报算得出来，才说这笔已经算进去；算不出来的公司只说计入了哪一年的实收 */
function counted(item, view) {
  const year = (item.payDate || item.exDate).slice(0, 4);
  return item.late && companyProfile(view, item.symbol)?.complete ? `计入 ${year} 年实收，也已算进总回报。` : `已计入 ${year} 年实收股息。`;
}
function payout(context) {
  const { view, f, nameOf, params, from, ledger } = context;
  const item = [...view.dividends.items, ...view.dividends.past.items].find((entry) => entry.sourceId === params.id)
    // 更早年份的实收只在档案里有
    || view.receipts.filter((entry) => entry.sourceId === params.id).map((entry) => ({ ...entry, status: 'received', payDate: entry.date, netCny: entry.amountCny }))[0];
  if (!item) return { title: '派息', body: empty('没有找到这笔派息', '它可能属于另一份账本。', 'div') };
  // 到了派付日的，点开直接核对
  if (item.status === 'due' && ledger) return receipt(context);
  const [title, day, amount, text] = PAYOUT[item.status];
  const foot = !ledger ? '' : item.status === 'received' ? primary('更正', `sheet:receipt:${item.sourceId}`) : item.status === 'pending' ? primary('已经到账了', `sheet:receipt:${item.sourceId}`) : '';
  return { title, body: html`${from?.symbol === item.symbol ? '' : row({ action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), note: `${code(item.symbol)} · 公司档案` })}
    ${kv(day, datedLabel(item.payDate || item.exDate, view.today))}${kv(amount, f.cash(item.netCny, { digits: 2 }))}${item.exDate ? kv('除权日', datedLabel(item.exDate, view.today)) : ''}${item.shares ? kv('登记股数', html`${f.shares(item.shares)} 股`) : ''}${item.amountPerShare ? kv('每股派息', html`${f.plain(item.amountPerShare, { min: 2, max: 6 })} ${CURRENCY[item.currency] || item.currency}`) : ''}
    ${trailRow(context, 'dividendLedger', payoutId(item.sourceId))}${basis(item, { view, f })}${hint(text || counted(item, view), 'plain')}`, foot };
}

/* 与流水和成交推算相比，各差多少。没有差额的那一头也要说，才看得出只记了一半 */
const legs = ({ amountCny, transitCny, shares }, { f, nameOf }) => [
  amountCny ? html`现金相差 ${f.cash(amountCny, { plus: true })}` : amountCny === 0 ? '现金没有差额' : '',
  ...shares.map((item) => html`${names([item.symbol], nameOf)}的持股相差 ${f.shares(item.shares)} 股`),
  transitCny ? html`打新在途相差 ${f.cash(transitCny, { plus: true })}` : '',
  shares.length || transitCny ? '' : transitCny === 0 ? '打新在途没有差额' : '持股没有差额'
].filter(Boolean).map((item, index) => html`${index ? '，' : ''}${item}`);

/* 年末外币持股用的是哪个汇率 */
const rateNote = (items, f) => { const all = new Map(items.filter((item) => item.currency !== 'CNY').map((item) => [item.currency, item.rate])); return all.size ? html`用的是那天快照的汇率，${[...all].map(([currency, rate], index) => html`${index ? '，' : ''}${CURRENCY[currency]} ${f.rate(rate)}`)}。` : ''; };
/* 不能下结论的原因，逐条写给人看。金额仍走统一出口，隐藏时不露 */
function reasonText(reason, context, counts = false) {
  const { f, nameOf, view } = context;
  const on = (date) => datedLabel(date, view.today);
  const span = ({ since, date }) => `${on(since)}至 ${on(date)}`;
  return {
    'no-start': () => '这段时间只有今天一次记录，还没有可以比较的起点。',
    'no-comparable-start': () => (view.completeness.cashKnown ? '更早的记录不含现金，不能和现在比较。' : '更早的记录含现金，现在没有填写现金，不能比较。'),
    'skipped-without-cash': () => `${on(reason.date)}的记录是否含现金与现在不同，不作起点。`,
    'no-cash': () => '没有填写现金余额，入金不会反映在净资产里，所以不推算收益。',
    'cash-unproven': () => '起点那天没有记下现金，不能确认期间是否校准过。',
    'cash-unexplained': () => html`${span(reason)}，现金比流水算出来的${reason.amountCny > 0 ? '多' : '少'} ${f.cash(Math.abs(reason.amountCny))}。请看看这几天有没有漏记的入金、出金或买卖。都记了就不用处理。`,
    'cash-calibrated': () => html`${on(reason.date)}校准过现金，和流水相差 ${f.cash(reason.amountCny, { plus: true })}，${counts ? '这部分也算进了变化里' : '不算收益'}。`,
    'cash-moved': () => html`${on(reason.date)}的现金与流水推算相差 ${f.cash(reason.amountCny, { plus: true })}，没有对应的记录，后来又对上了。`,
    'liability-changed': () => html`${on(reason.date)}的负债从 ${f.cash(reason.fromCny)} 改为 ${f.cash(reason.toCny)}，${counts ? '这部分也算进了变化里' : '不算收益'}。`,
    'liability-unproven': () => '起点那天没有记下负债，不能确认期间是否改过。',
    'late-filled': () => html`${on(reason.since)}${reason.date === reason.since ? '' : html`到${on(reason.date)}`}的快照少了后来才同步过来的 ${reason.count} 笔，已经按记录补上。`,
    'year-closed': () => html`${on(reason.date)}的收盘后来才收到，已按成交日算进 ${reason.date.slice(0, 4)} 年，${reason.amountCny ? html`相差 ${f.cash(reason.amountCny, { plus: true })}，不是今年新涨的` : '各公司有涨有跌，合计没有变'}。${rateNote(reason.items, f)}快照原来记的是 ${f.cash(reason.recordedCny, { digits: 2 })}，两年合计不变。`,
    'year-open': () => `${names(reason.symbols, nameOf)}${on(reason.date)}的收盘后来才收到，但说不清那天的快照按什么价算的，暂时留在这段时间里，里面有一部分是上一年的。`,
    'year-undated': () => `${names(reason.symbols, nameOf)}的行情没有写成交日，分不清是不是上一年最后几天的涨跌，暂按收到那天估算。`,
    'transit-added': () => html`起点那天的快照没有计入打新在途 ${f.cash(reason.amountCny)}，期初已按打新记录补上。`,
    'net-mismatch': () => html`起点那天的净资产比各项合计相差 ${f.cash(reason.amountCny, { plus: true })}，找不到来源。`,
    'net-unproven': () => (reason.transitCny ? html`起点那天有打新在途 ${f.cash(reason.transitCny)}，但记录不全，不能确认净资产是否已经包含它。` : '起点那天没有记下股票市值，不能核对净资产由什么组成。'),
    'shares-unproven': () => '起点那天没有记下持股，不能确认期间是否改过股数。',
    'shares-unexplained': () => html`${span(reason)}，${names([reason.symbol], nameOf)}的持股比成交记录${reason.shares > 0 ? '多' : '少'} ${f.shares(Math.abs(reason.shares))} 股。请看看这几天有没有漏记的买卖或送转。都记了就不用处理。`,
    'shares-moved': () => html`${on(reason.date)}，${names([reason.symbol], nameOf)}的持股与成交推算相差 ${f.shares(reason.shares)} 股，没有对应的成交，后来又对上了。`,
    'posting-split': () => html`${on(reason.date)}的快照里，现金和${reason.shares.length || reason.transitCny === null ? '持股' : '打新在途'}对不到同一笔记录：${legs(reason, context)}，后来又对上了。`,
    'posting-dropped': () => html`${on(reason.date)}的快照里，少了更早的快照已经包含的记录：${legs(reason, context)}，后来又对上了。`,
    'fx-unproven': () => `起点那天没有记下${reason.currencies.map((item) => ({ HKD: '港元', USD: '美元' })[item]).join('和')}汇率，不能确认外币持股的折算。`,
    oversold: () => `${on(reason.date)}的卖出超过了当时持股，请核对这天前后的买卖记录。`
  }[reason.code]();
}

/* 区间变化：从哪天到哪天、进出了哪几笔、剩下多少，逐项能对上 */
function change(context) {
  const { view, f, params } = context;
  // 从数据详情进来时指明看哪一段
  const range = params?.id === undefined ? context.range : Number(params.id);
  const item = view.history.ranges[range];
  const on = (date) => datedLabel(date, view.today);
  const plus = { plus: true };
  const sure = item.confirmed;
  const { manual } = item;
  const { asks, rest, netRough, returnRough } = sortReasons(item);
  const none = item.returnCny === null;
  // 同一次行情故障只说一遍
  const market = rest.some((reason) => isMarket(reason.code)) ? marketNote(context) : '';
  const notes = [...(market ? [market] : []), ...rest.filter((reason) => !isMarket(reason.code)).map((reason) => reasonText(reason, context, asks.length > 0))];
  const mark = (name, yes) => (yes ? `${name}（估算）` : name);
  const title = `${ownWord(context)}${asks.length && !none ? '扣除净入金后的变化' : '账面收益'}`;
  const found = changeOf(view, range);
  return {
    title: '区间变化',
    tall: Boolean(found), connect: connectCauses,
    body: html`${ownNote(context)}<p class="cap spanName">${RANGES[range]}</p>${changeSummary(found, context)}${item.start ? kv(`期初 · ${on(item.start.date)}`, f.cash(item.start.netCny, { digits: 2 })) : ''}${kv(`期末 · ${on(item.end.date)}`, f.cash(item.end.netCny, { digits: 2 }))}
      ${item.start ? html`${kv(mark('净资产变化', netRough && item.netChangeCny !== null), f.cash(item.netChangeCny, plus))}${kv('净入金', f.cash(item.netInflowCny, plus))}${kv(mark(title, returnRough && !none), f.cash(item.returnCny, plus), sure ? f.tone(item.returnCny) : '')}` : ''}
      ${changeCauses(found, context)}
      ${item.start && !item.exactStart ? hint(`${on(item.boundary)}没有可比的记录，从之后最早的一次算起。`) : ''}
      ${asks.length ? html`<div class="hint warn"><strong>请核对</strong>${asks.map((reason) => html`<p>${reasonText(reason, context)}</p>`)}</div>${row({ action: `records:${item.start ? `since=${item.start.date}` : 'from=change'}`, lead: symbolIcon('receipt'), title: '查看这段时间的流水' })}` : ''}
      ${notes.length ? html`<div class="hint"><strong>说明</strong>${notes.map((note) => html`<p>${note}</p>`)}</div>` : ''}
      ${item.start ? html`<h2 class="sheetTitle">出入金<span class="cap">${item.flows.length ? `${item.flows.length} 笔` : ''}</span></h2>${item.flows.length ? item.flows.map((flow) => row({ action: flow.id ? `sheet:flow:${flow.id}` : '', lead: symbolIcon(flow.signedCny < 0 ? 'sell' : 'incoming'), title: flow.signedCny < 0 ? '出金' : '入金', note: on(flow.date), value: f.cash(flow.signedCny, plus) })) : hint('这段时间没有出入金。', 'plain')}` : ''}
      ${manual ? html`<h2 class="sheetTitle">手工回填</h2>${manual.returnCny === null ? '' : html`${kv('手填收益', f.cash(manual.returnCny, plus))}${kv('与快照推算相差', f.cash(manual.diffCny, plus))}`}${manual.inflowCny === null ? '' : kv('手填净入金', f.cash(manual.inflowCny, plus))}${manual.startNetCny === null ? '' : kv('手填年初净资产', f.cash(manual.startNetCny))}${hint('历程里的年度数字沿用手填，这里按快照与流水推算，两边都保留。', 'plain')}` : ''}
      ${hint(html`${title}等于净资产变化减去净入金${item.outsideCny ? '，再去掉校准现金和更正负债带来的变化' : ''}。${item.dividendCny && !f.hidden ? html`期间到账股息 ${f.cash(item.dividendCny)} 已在现金里，不再另加。` : '到账股息已在现金里，不再另加。'}`, 'plain')}`,
    foot: primary('查看收益复盘', 'go:income')
  };
}

/* 某一天留下的记录。没有保存的逐股价格不补算 */
function point({ view, f, nameOf, params }) {
  const item = view.history.points.find((entry) => entry.date === params.id);
  if (!item) return { title: '每日快照', body: empty('没有这一天的记录') };
  const { stockCny, cashCny, liabilityCny, netCny, transitCny } = item;
  const makeup = {
    added: () => html`当天的快照没有计入打新在途，这里按打新记录补上。快照原来记的是 ${f.cash(item.recordedNetCny, { digits: 2 })}。`,
    mismatch: () => html`净资产与各项合计相差 ${f.cash(item.restCny, { plus: true })}，找不到来源。`,
    unknown: () => (transitCny ? '当天的记录不全，不能确认净资产是否已经包含打新在途。' : '')
  }[item.makeup]?.();
  const closed = item.closing?.items && !item.closing.quiet ? html`这天的收盘后来才收到，这里已按成交日补上，${item.closing.deltaCny ? html`相差 ${f.cash(item.closing.deltaCny, { plus: true })}` : '各公司有涨有跌，合计没有变'}。${rateNote(item.closing.items, f)}快照原来记的是 ${f.cash(item.recordedNetCny, { digits: 2 })}。` : '';
  const late = item.late ? html`${item.late.synced ? html`${item.late.count} 笔记录是后来才同步过来的，当天的快照里没有` : html`当天的快照里没有后来记下的 ${item.late.count} 笔`}，这里已经按记录补上。${Math.abs(item.recordedNetCny - item.netCny) < 0.005 ? '' : html`快照原来记的是 ${f.cash(item.recordedNetCny, { digits: 2 })}。`}${item.late.estimated ? '那天没有这只股票的价格，市值是估计的。' : ''}` : '';
  return {
    title: datedLabel(item.date, view.today), tall: item.holdings.length > 4,
    body: html`${item.missing ? hint({
    price: '当天有持仓没有报价，净资产暂缺，走势里也不画这一天。', net: '当天没有记下净资产，走势里不画这一天。',
    timing: html`当天有打新缴款或卖出，分不清这份快照写在前还是后，走势里不画这一天。快照记的是 ${f.cash(item.recordedNetCny, { digits: 2 })}。`
  }[item.missing], 'plain') : ''}
      ${kv(item.cashModel || netCny === null ? '净资产' : '净资产 · 未含现金', f.cash(netCny, { digits: 2 }))}${kv('股票市值', f.cash(stockCny, { digits: 2 }))}${kv('现金', cashCny === null ? '没有记录' : f.cash(cashCny, { digits: 2 }))}${transitCny ? kv('打新在途', f.cash(transitCny, { digits: 2 })) : ''}${kv('负债', liabilityCny === null ? '没有记录' : f.cash(liabilityCny ? -liabilityCny : 0, { digits: 2 }))}${item.optionCny ? kv('期权负债', f.cash(-item.optionCny, { digits: 2 })) : ''}
      ${closed ? hint(closed, 'plain') : ''}${late ? hint(late, 'plain') : makeup ? hint(makeup, item.makeup === 'added' ? 'plain' : 'warn') : ''}
      ${kv('港元兑人民币', item.rates.HKD === null ? '没有记录' : f.rate(item.rates.HKD))}${kv('美元兑人民币', item.rates.USD === null ? '没有记录' : f.rate(item.rates.USD))}
      <h2 class="sheetTitle">持股<span class="cap">${item.holdings.length ? `${item.holdings.length} 只` : ''}</span></h2>
      ${item.holdings.map((holding) => row({ lead: mark(holding.symbol, nameOf(holding.symbol)), title: nameOf(holding.symbol), note: code(holding.symbol), value: html`${f.shares(holding.shares)} 股` }))}
      ${hint(item.live ? '今天的数字随行情变化，当天最后一次会留作快照。' : `${dayLabel(item.date)}最后一次有效记录，不一定是收盘价。${item.holdings.length ? '没有保存逐股价格，所以不列逐股市值。' : ''}`, 'plain')}`
  };
}

/* 样张表单只为检查键盘、滚动与主按钮，不接任何写入 */
function sample({ notice }) {
  return {
    title: '表单样张',
    body: html`<form id="sampleForm" novalidate>${fields(field('日期', 'date', { type: 'date', value: '2026-08-18' }), field('股数', 'shares', { value: '100', mode: 'numeric' }))}
      ${fields(field('每股价格', 'price', { value: '28.65', mode: 'decimal' }), field('交易费用', 'fee', { value: '5', mode: 'decimal' }))}
      ${field('备注', 'note')}${field('最后一个输入框', 'last')}</form>`,
    foot: html`<button class="primary" type="submit" form="sampleForm">核对变更</button>`,
    connect(layer) { layer.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); notice('样张表单，不会保存'); }); }
  };
}

export const SHEETS = { picker, theme: appearance, valuationInfo, trade, returnInfo, holdingInfo, dividendFilter, dividendInfo, payout, receipt, receipts, change, point, security, revision, trail, flow, round, ipoLeg, option, optionLeg, optionNew, debt, calibration, recordFilter, yearInfo, proof, model: modelSheet, decision, observation, longSample, longInfo, moneyUses: uses, sample };
