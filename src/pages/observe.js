/* 观察与复盘（J5）：总览上的一张卡、点开的详情，和管开关的一页。
   只摆事实、本人写的规则、差多少、依据和日期，不说该买该卖。算法在 src/selectors/observe.js，看过没有在 src/commands/watch.js。
   隐藏金额时，哪一家、越没越线也不说。 */
import { html } from '../ui/html.js';
import { datedLabel, dayLabel } from '../ui/format.js';
import { arrow, badge, block, empty, hint, inset, kv, primary, row, symbolIcon } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { mark } from '../ui/marks.js';
import { monthGains } from '../selectors/read-model.js';
import { asWritten, reasonsFor } from '../selectors/decisions.js';
import { LATER_DAYS, QUIET_DAYS } from '../commands/watch.js';
import { legId } from '../selectors/activity.js';
import { reasonLine, whenNote } from './decisions.js';
import { RIGHT, settleName } from './options.js';
import { names } from './shared.js';

const PLUS = { plus: true };
const WHOLE = { digits: 0 };
const FEW = 8;
const known = (value) => value !== null && value !== undefined;
const share = (value, f) => f.percent(value, { digits: 1 });
const limitOf = (rule, f) => html`${f.plain(Number(rule.limit), { max: 2 })}%`;
const span = (event, today) => `${datedLabel(event.from, today)}至 ${dayLabel(event.to)}`;
const quarterOf = (date) => `${date.slice(0, 4)} 年第 ${Math.ceil(Number(date.slice(5, 7)) / 3)} 季度`;
const contractsIn = (list) => list.reduce((total, item) => total + item.left, 0);
/* 占比再大一点点，写出来却和上限一样的，多给一位 */
const shareOver = (value, rule, f) => f.percent(value, { digits: Math.round(value * 1000) / 10 > rule.limit ? 1 : 2 });

/* 一件事怎么说：[标题, 一行说明, 图标] */
function wordsOf(event, { view, f, nameOf }) {
  const { today } = view; const { rule } = event;
  switch (event.kind) {
    case 'stock': return [html`${names([event.symbol], nameOf)}占净资产 ${shareOver(event.share, rule, f)}`, html`高于你设的 ${limitOf(rule, f)}`, 'pie'];
    case 'income': return [html`打工仓占净资产 ${shareOver(event.share, rule, f)}`, html`高于你设的 ${limitOf(rule, f)}`, 'pie'];
    case 'cash': return ['现金低于你设的底线', html`现在 ${f.cash(event.valueCny, WHOLE)}，底线 ${f.cash(rule.limit, WHOLE)}`, 'wallet'];
    case 'ifput': return [html`如全部接货，${names([event.symbol], nameOf)}占 ${shareOver(event.share, rule, f)}`, html`现在 ${share(event.from, f)}，你设的上限是 ${limitOf(rule, f)}`, 'pie'];
    case 'ifcash': return ['如全部接货，现金会低于底线', html`剩 ${f.cash(event.valueCny, WHOLE)}，底线 ${f.cash(rule.limit, WHOLE)}`, 'wallet'];
    case 'contracts': {
      const when = event.near.length ? html`${f.shares(contractsIn(event.near))} 张合约${event.near[0].expiry === event.near.at(-1).expiry ? ` ${datedLabel(event.near[0].expiry, today)}到期` : ' 7 天内到期'}` : '';
      return event.gapCny ? [when || '全部接货，现金不够', html`${when ? 'Put 全部接货的话，' : ''}还差 ${f.cash(event.gapCny, WHOLE)}`, 'clock'] : [when, [...new Set(event.near.map((item) => nameOf(item.symbol)))].join('、'), 'clock'];
    }
    case 'weekly': return ['上周操作复盘', html`${[event.buys && `买入 ${event.buys} 笔`, event.sells && `卖出 ${event.sells} 笔`, event.opened.length + event.settled.length && `期权 ${event.opened.length + event.settled.length} 笔`].filter(Boolean).join('，')}`, 'hist'];
    case 'monthly': return [`${event.month} 月收益从哪来`, html`账面收益 ${f.cash(event.period.gainCny, { ...PLUS, ...WHOLE })}`, 'line'];
    case 'quarterly': return [`${quarterOf(event.to)}财报回看`, `${new Set(event.filings.map((item) => item.symbol)).size} 家持有的公司已披露`, 'report'];
    default: return [`${event.year} 年总结`, known(event.row.gainCny) ? html`账面收益 ${f.cash(event.row.gainCny, { ...PLUS, ...WHOLE })}` : html`收益率 ${f.percent(event.row.rate, PLUS)}`, 'book'];
  }
}
const SECRET = ['有一条新的观察', '显示金额后可以看', 'info'];
const line = (event, context) => { const [title, note, name] = context.f.hidden ? SECRET : wordsOf(event, context); return row({ action: `sheet:observation:${event.id}`, lead: symbolIcon(name), title: context.f.hidden ? '一条观察' : title, note }); };

/* 总览上最多一张。没有新的就什么都不放 */
export function observeCard(context) {
  const { watch, view, feeds, f } = context; const card = watch?.read(view, feeds?.().reports).card;
  if (!card) return '';
  const [title, note, name] = f.hidden ? SECRET : wordsOf(card, context);
  return html`<div class="inset"><button type="button" class="observeCard" data-a="sheet:observation:${card.id}">${icon(name)}<span class="grow"><strong>${title}</strong><small>${note}</small></span>${arrow()}</button></div>`;
}

/* ── 详情 ── */
const ruleRow = (rule, { view }, name) => { const from = (view.models || []).find((item) => item.id === rule.id)?.from; return row({ action: `sheet:model:${rule.model}`, lead: symbolIcon('list'), title: name, note: from ? `投资模型 · ${datedLabel(from, view.today)}起` : '投资模型' }); };
const optionRow = (item, { view, f, nameOf }) => row({ action: `sheet:option:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: html`${nameOf(item.symbol)} ${RIGHT[item.right]} ${f.plain(item.strike, { max: 4 })}`, note: `${datedLabel(item.expiry, view.today)}到期`, value: html`${f.shares(item.left)} 张` });
const optionsIn = (ids, view) => ids.map((id) => view.options.find((item) => item.id === id)).filter(Boolean);
const pair = (from, to) => html`${from} → ${to}`;

const PART = { dividend: '实收股息', price: '股价变化', fx: '汇率变化', option: '期权收益', ipo: '打新收益', fee: '交易费用', rest: '未拆分' };
const BODY = {
  stock: (event, context) => { const { f, nameOf } = context; return html`${kv('占净资产', shareOver(event.share, event.rule, f))}${kv('你设的上限', limitOf(event.rule, f))}${kv('超出上限的部分', f.cash(event.overCny, WHOLE))}
    <h2 class="sheetTitle">依据</h2>${kv('持股市值', f.cash(event.valueCny, WHOLE))}${kv('净资产', f.cash(event.netCny, WHOLE))}${row({ action: `company:${event.symbol}`, lead: mark(event.symbol, nameOf(event.symbol)), title: nameOf(event.symbol), note: '公司档案' })}${ruleRow(event.rule, context, '单只上限')}`; },
  income: (event, context) => { const { f } = context; return html`${kv('打工仓占净资产', shareOver(event.share, event.rule, f))}${kv('你设的上限', limitOf(event.rule, f))}${kv('超出上限的部分', f.cash(event.overCny, WHOLE))}
    <h2 class="sheetTitle">依据</h2>${kv('打工仓市值', f.cash(event.valueCny, WHOLE))}${kv('净资产', f.cash(event.netCny, WHOLE))}${row({ action: 'go:holdings', lead: symbolIcon('pie'), title: '我的持仓' })}${ruleRow(event.rule, context, '打工仓合计上限')}`; },
  cash: (event, context) => { const { f } = context; return html`${kv('现金', f.cash(event.valueCny))}${kv('你设的底线', f.cash(event.rule.limit))}${kv('低于底线', f.cash(event.overCny))}
    <h2 class="sheetTitle">依据</h2>${row({ action: 'go:records', lead: symbolIcon('cash'), title: '资金流水' })}${ruleRow(event.rule, context, '现金底线')}`; },
  ifput: (event, context) => { const { view, f } = context; return html`${kv('占净资产', pair(share(event.from, f), shareOver(event.share, event.rule, f)))}${kv('你设的上限', limitOf(event.rule, f))}${kv('超出上限的部分', f.cash(event.overCny, WHOLE))}
    <h2 class="sheetTitle">依据</h2>${optionsIn(event.contracts, view).map((item) => optionRow(item, context))}${ruleRow(event.rule, context, '单只上限')}`; },
  ifcash: (event, context) => { const { view, f } = context; return html`${kv('现金', pair(f.cash(event.fromCny, WHOLE), f.cash(event.valueCny, WHOLE)))}${kv('你设的底线', f.cash(event.rule.limit, WHOLE))}${kv('低于底线', f.cash(event.overCny, WHOLE))}
    <h2 class="sheetTitle">依据</h2>${optionsIn(event.contracts, view).map((item) => optionRow(item, context))}${ruleRow(event.rule, context, '现金底线')}`; },
  contracts: (event, context) => { const { f, view } = context; return html`${event.near.map((item) => optionRow(item, context))}
    ${event.gapCny ? html`<h2 class="sheetTitle">Put 全部接货的话</h2>${kv('要先准备', f.cash(event.needCny, WHOLE))}${kv('账上现金', f.cash(event.cashCny, WHOLE))}${kv(`${dayLabel(event.gapOn)}起不够，最多差`, f.cash(event.gapCny, WHOLE))}` : ''}
    ${event.near.length ? hint(`到期不等于${event.near.every((item) => item.right === 'call') ? settleName('call') : '被行权'}，有了结果再记。`, 'plain') : ''}${event.gapCny ? hint(`各张都算上，按 ${datedLabel(view.sources.ratesOn || event.on, view.today)}的汇率折成人民币。`, 'plain') : ''}`; },
  weekly: (event, context) => { const { view, f, nameOf } = context; const { trades, opened, settled } = event;
    const items = [
      ...trades.map((item) => ({ date: item.date, view: row({ action: `sheet:trade:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: `${item.side === 'sell' ? '卖出' : '买入'} ${nameOf(item.symbol)}`, note: noteOf(context, 'trades', item.id, item.date, event.to), value: html`${f.shares(item.shares)} 股` }) })),
      ...opened.map((item) => ({ date: item.date, view: row({ action: `sheet:option:${item.id}`, lead: mark(item.symbol, nameOf(item.symbol)), title: `卖出 ${nameOf(item.symbol)} ${RIGHT[item.right]}`, note: noteOf(context, 'options', item.id, item.date, event.to), value: html`${f.shares(item.contracts)} 张` }) })),
      ...settled.map(({ option, event: one }) => ({ date: one.date, view: row({ action: `sheet:optionLeg:${legId(option, one)}`, lead: mark(option.symbol, nameOf(option.symbol)), title: `${nameOf(option.symbol)} ${RIGHT[option.right]} ${{ close: '买回平仓', expire: '到期作废' }[one.kind] || settleName(option.right)}`, note: datedLabel(one.date, view.today), value: html`${f.shares(one.contracts)} 张` }) }))
    ].sort((left, right) => right.date.localeCompare(left.date));
    return html`${event.buys ? kv(`买入 · ${event.buys} 笔`, f.cash(event.buyCny)) : ''}${event.sells ? kv(`卖出 · ${event.sells} 笔`, f.cash(event.sellCny)) : ''}${event.inflowCny ? kv('净入金', f.cash(event.inflowCny, PLUS)) : ''}${event.dividendCny ? kv('实收股息', f.cash(event.dividendCny)) : ''}
      <h2 class="sheetTitle">每一笔</h2>${items.slice(0, FEW).map((item) => item.view)}${items.length > FEW ? row({ action: `records:month=${event.to.slice(0, 7)}`, lead: symbolIcon('receipt'), title: `还有 ${items.length - FEW} 笔`, note: '资金流水' }) : ''}`; },
  monthly: (event, context) => { const { view, f, nameOf } = context; const { period } = event; const gains = monthGains(view, event.year, period);
    const companies = (gains?.companies || []).filter((item) => item.covered && item.gainCny); const top = [...companies.slice(0, 3), ...companies.slice(3).slice(-3)];
    return html`${kv('账面收益', f.cash(period.gainCny, PLUS), f.tone(period.gainCny))}${known(period.rate) ? kv('收益率', f.percent(period.rate, PLUS), f.tone(period.rate)) : ''}${kv('净入金', f.cash(period.netInflowCny, PLUS))}
      ${gains?.items.length ? html`<h2 class="sheetTitle">从哪里来</h2>${gains.items.map((item) => kv(PART[item.key], f.cash(item.amountCny, PLUS), f.tone(item.amountCny)))}` : ''}
      ${top.length ? html`<h2 class="sheetTitle">公司</h2>${top.map((item) => row({ action: `company:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: nameOf(item.symbol), value: f.cash(item.gainCny, PLUS), cls: f.tone(item.gainCny) }))}` : ''}
      ${gains?.uncovered.length ? hint(`${gains.uncovered.map(nameOf).join('、')}缺那时的价格，算在“未拆分”里。`, 'plain') : ''}`; },
  quarterly: (event, context) => { const { view, f, nameOf } = context;
    return html`${event.filings.map((item) => { const { figures, thought } = item; const words = (text) => (f.hidden ? '' : text);
      return html`<div class="storyItem">${row({ action: thought ? `story:${item.symbol}` : `business:${item.symbol}`, lead: mark(item.symbol, nameOf(item.symbol)), title: `${nameOf(item.symbol)} ${item.type}`, note: `${datedLabel(item.date, view.today)}披露` })}
        ${figures ? html`<p class="words"><small>每股收益 ${f.plain(figures.eps, { min: 2, max: 3 })}${known(figures.epsGrowth) ? html`，同比 ${f.percent(figures.epsGrowth, { ...PLUS, digits: 1 })}` : ''}${known(figures.roe) ? html` · 净资产收益率 ${share(figures.roe, f)}` : ''}</small></p>` : ''}
        ${thought ? html`<p class="words"><small>${datedLabel(thought.date, view.today)}的判断${whenNote(thought, view.today) ? `，${whenNote(thought, view.today)}` : ''}：</small>${words(thought.text)}</p>${thought.wrong ? html`<p class="words"><small>看错的话会是：</small>${words(thought.wrong)}</p>` : ''}` : ''}</div>`; })}`; },
  annual: (event, { f }) => { const { row: own } = event; return html`${known(own.gainCny) ? kv('账面收益', f.cash(own.gainCny, PLUS), f.tone(own.gainCny)) : ''}${known(own.rate) ? kv('收益率', f.percent(own.rate, PLUS), f.tone(own.rate)) : ''}${known(own.netInflowCny) ? kv('净入金', f.cash(own.netInflowCny, PLUS)) : ''}${known(own.dividendCny) ? kv('实收股息', f.cash(own.dividendCny)) : ''}${known(own.endNetCny) ? kv('年末净资产', f.cash(own.endNetCny)) : ''}`; }
};
/* 写了理由的带上，没写的不提。用那一周过完时的那一版；那以后才写下的，写明是哪天补的、哪天改的（J5-02） */
function noteOf({ view, f }, family, id, date, to) {
  const [reason] = reasonsFor(view, family, id); if (!reason) return datedLabel(date, view.today);
  const told = asWritten(reason, to) || reason; const when = whenNote(told, view.today);
  return html`${datedLabel(date, view.today)} · ${when ? `${when}：` : ''}${reasonLine(told, f)}`;
}

const FOOT = {
  stock: () => ['查看资产构成', 'go:allocation'], income: () => ['查看资产构成', 'go:allocation'], cash: () => ['查看资产构成', 'go:allocation'],
  ifput: () => ['查看模拟', 'scene:1'], ifcash: () => ['查看模拟', 'scene:1'], contracts: (event) => (event.gapCny ? ['查看模拟', 'scene:1'] : ['查看期权', 'options']),
  weekly: (event) => ['查看流水', `records:month=${event.to.slice(0, 7)}`], monthly: (event) => ['月度复盘', `review:${event.year}:${event.month}`], quarterly: () => ['财报日程', 'go:reports'], annual: (event) => ['年度回顾', `annual:${event.year}`]
};
const isScan = (event) => Boolean(BODY[event.kind]) && !['weekly', 'monthly', 'quarterly', 'annual'].includes(event.kind);
const saidBlock = (text, watch) => html`<h2 class="sheetTitle">AI 解释${watch.sample ? html` ${badge('模拟')}` : ''}</h2><p class="words">${text}</p>`;

export function observation(context) {
  const { view, f, params, nameOf, watch, feeds } = context; const event = watch?.find(view, feeds?.().reports, params.id);
  if (!event) return { title: '观察', body: empty('这件事已经过去了', '现在没有需要留意的。', 'check') };
  if (f.hidden) return { title: '观察', body: html`<div class="blank">${icon('off', 32)}<h2>金额已隐藏</h2><p>显示金额后可以看。</p>${primary('显示金额', 'mask')}</div>` };
  const [title] = wordsOf(event, context); const vote = watch.voteOf(event); const [text, action] = FOOT[event.kind](event);
  const button = (value, name) => html`<button type="button" data-a="watch:${value}:${event.id}" aria-pressed="${vote === value ? 'true' : 'false'}"><span>${name}</span></button>`;
  const who = [...new Set(event.parts.map((item) => item.symbol).filter(Boolean))];
  return {
    title, tall: true, foot: primary(text, action),
    body: html`${BODY[event.kind](event, context)}
      <div class="aiSaid" aria-live="polite">${watch.said(event) ? saidBlock(watch.said(event), watch) : ''}</div>
      ${hint(isScan(event) ? `按 ${datedLabel(event.on, view.today)}的数据，在这台设备上算的。` : `${span(event, view.today)}。`, 'plain')}
      <div class="voteLine"><div class="seg" role="group" aria-label="这条有没有用">${button('useful', '有用')}${button('ignored', '忽略')}</div><button type="button" class="accentLabel" data-a="watch:later:${event.id}">${LATER_DAYS} 天后再说</button></div>
      ${isScan(event) ? who.map((symbol) => row({ action: `watch:mute:${symbol}`, lead: symbolIcon('off'), title: `不再提${/^\w/.test(nameOf(symbol)) ? ' ' : ''}${nameOf(symbol)}`, note: '可以在“观察与复盘”里恢复' })) : ''}`,
    /* 点开就算看过。解释晚到的，只填自己那一格 */
    connect(layer) {
      watch.see(event, view.today);
      if (!watch.said(event)) void watch.explain(event).then((said) => { const place = layer.querySelector('.aiSaid'); if (said && place?.isConnected && layer.querySelector(`[data-a="watch:useful:${CSS.escape(event.id)}"]`)) place.innerHTML = saidBlock(said, watch); });
    }
  };
}

/* ── 开关 ── */
const NAMES = { scan: ['盘后扫描', '越过自己写的规则、合约快到期、钱不够接货'], weekly: ['每周操作复盘', '上周每一笔和当时的理由'], monthly: ['月度收益归因', '上个月的收益从哪里来'], quarterly: ['季度财报回看', '披露的财报，对照之前的判断'], annual: ['年度总结', '去年的收益、股息和净资产'] };
const toggle = (action, [title, note], on, tag = '') => html`<button type="button" class="row" role="switch" aria-checked="${on ? 'true' : 'false'}" data-a="${action}"><span class="grow"><strong>${title}${tag}</strong><small>${note}</small></span><i class="switch" aria-hidden="true"></i></button>`;
export const observeNote = ({ watch }) => { const { on } = watch.settings; return on.length ? on.map((name) => NAMES[name][0]).join('、') : '默认都关着'; };
export function observing(context) {
  const { view, watch, feeds, nameOf } = context;
  if (!watch) return empty('这里用不了', '', 'info');
  const { on, ai, quiet } = watch.settings; const { events, unsure } = watch.read(view, feeds?.().reports); const { muted } = watch;
  const rules = on.includes('scan') && !['stockMax', 'incomeMax', 'cashFloor'].some((key) => known(view.models?.findLast((item) => item.from <= view.today && !item.stopped)?.[key]));
  return html`${on.length ? block('现在', html`${events.length ? events.map((event) => line(event, context)) : hint('没有需要留意的变化。', 'plain')}${unsure ? hint(`行情或汇率不是最新的，${events.some((event) => event.gapCny) ? '占比' : '占比和缺口'}先不判断。`, 'plain') : ''}`) : ''}
    ${block('打开哪些', html`${Object.keys(NAMES).map((name) => toggle(`watch:switch:${name}`, NAMES[name], on.includes(name)))}
      ${rules ? row({ action: 'go:model', lead: symbolIcon('book'), title: '投资模型里没写上限', note: '现在只看合约到期和资金' }) : ''}
      ${hint('有新变化时，总览上出现一张卡，看过就收起。都在这台设备上算，不发通知，也不外传。', 'plain')}`)}
    ${watch.explains ? block('AI 解释', html`${toggle('watch:ai', ['解释观察到的变化', '只给占比、上限、张数和天数'], ai, watch.sample ? html` ${badge('模拟')}` : '')}
      ${hint(`不给公司名、金额、备注和理由。${watch.sample ? '现在是本机模拟，不联网。' : ''}关掉以后，之前的解释一起删掉。`, 'plain')}`) : ''}
    ${on.length || muted.length ? block('少提一些', html`${on.length ? toggle('watch:quiet', [`静音 ${QUIET_DAYS} 天`, watch.isQuiet(view.today) ? `到 ${datedLabel(quiet, view.today)}，总览上不出现` : '总览上不出现，这一页照常看得到'], watch.isQuiet(view.today)) : ''}
      ${muted.map((symbol) => row({ action: `watch:unmute:${symbol}`, lead: mark(symbol, nameOf(symbol)), title: nameOf(symbol), note: '不再提，点一下恢复' }))}`) : ''}${inset('')}`;
}
