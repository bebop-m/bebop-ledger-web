/* 各页内容。C1 用读模型已有的数填上七个旧页面，再按任务清单逐页替换成完整画面：
   总览、资产构成、资产轨迹与财报日程见 overview.js（C2），持仓见 holdings.js、股息与台账见 dividends.js（C3），公司档案与资料库见 company.js（D1），企业经营与估值见 business.js（D2），数据详情见 data.js（D3）；流水见 records.js（F3），历程与年度见 income.js（G1）与 review.js（G2），年度回填见 yearly.js，分享见 share.js（G2），建账和导入见 setup.js（G3），备份与恢复见 backup.js（H1），账本设置、同步和公开名单见 devices.js（H2）。
   页面只收数据、只还标记，不取数、不改账。 */
import { html } from '../ui/html.js';
import { badge, block, empty, hero, hint, initial, inset, kv, maskedChart, pending, ranges, row, segments, stat, stats, symbolIcon, tabs } from '../ui/components.js';
import { recentWaiting } from '../selectors/dividends.js';
import { backup } from './backup.js';
import { valuation } from './business.js';
import { company, fundamentals } from './company.js';
import { costs } from './costs.js';
import { data } from './data.js';
import { model, story } from './decisions.js';
import { dividends, payouts } from './dividends.js';
import { cash, holding, ipo, option, payout, rules, thought, trade, yearly } from './forms.js';
import { holdings } from './holdings.js';
import { long, longKind } from './long.js';
import { observing } from './observe.js';
import { annual, income } from './income.js';
import { allocation, home, reports, track } from './overview.js';
import { optionEntries } from './options.js';
import { records } from './records.js';
import { revisions } from './revisions.js';
import { scenario } from './scenario.js';
import { importing, setup, start } from './setup.js';
import { share } from './share.js';
import { settings, syncing, watchlist } from './devices.js';
import { RANGES } from './shared.js';

function add({ drafts, view, nameOf, ledger, live }) {
  const due = ledger ? recentWaiting(view) : [];
  const rounds = view.ipoRounds.filter((item) => item.isOpen);
  // 有没记完的，在入口上说一声，点进去接着填
  const note = (key, text) => (Object.keys(drafts?.get(key)?.values || {}).length ? '有一笔没记完，接着填' : text);
  return html`${block('证券', html`${row({ action: 'form:open:trade:buy', lead: symbolIcon('buy'), title: '买入', note: note('trade:new:buy', '股数、成本与费用') })}${row({ action: 'form:open:trade:sell', lead: symbolIcon('sell'), title: '卖出', note: note('trade:new:sell', '剩余股数与已实现收益') })}${row({ action: `form:open:ipo${rounds.length ? '' : ':buy'}`, lead: symbolIcon('clock'), title: '打新', note: note('ipo:new:sell', note('ipo:new:buy', rounds.length ? `在途 ${rounds.length} 轮，可以记分批卖出` : '缴款与分批卖出')) })}`)}
    ${block('期权', optionEntries('', note))}
    ${block('资金', html`${row({ action: 'form:open:cash:deposit', lead: symbolIcon('incoming'), title: '入金', note: note('cash:new:deposit', '转入证券账户') })}${row({ action: 'form:open:cash:withdrawal', lead: symbolIcon('sell'), title: '出金', note: note('cash:new:withdrawal', '转出证券账户') })}${row({ action: 'form:open:cash:calibrate', lead: symbolIcon('wallet'), title: '校准现金', note: note('cash:new:calibrate', '和券商余额对不上时') })}${row({ action: 'form:open:cash:liability', lead: symbolIcon('cash'), title: '负债', note: note('cash:new:liability', '借入、归还或更正') })}`)}
    ${block('派息', html`${row({ action: !due.length ? 'go:payouts' : due.length === 1 ? `sheet:payout:${due[0].sourceId}` : 'sheet:receipts', lead: symbolIcon('div'), title: '核对到账', note: !due.length ? '最近没有待核对的' : due.length === 1 ? `${nameOf(due[0].symbol)} · 1 笔待核对` : `${due.length} 笔待核对` })}${row({ action: 'form:open:payout', lead: symbolIcon('incoming'), title: '补录派息', note: note('payout:new', '钱到了，列表里还没有的') })}`)}
    ${live ? '' : inset(hint('现在是隔离预览，试记的内容不会写进原来的账本。', 'plain'))}`;
}

function gallery({ f, ui }) {
  return html`${hero('主数字', f.hero(-1234.5), html`说明文字 <b class="${f.tone(2640)}">${f.cash(2640, { plus: true })}</b><b class="${f.tone(-480)}">${f.cash(-480, { plus: true })}</b>`)}
    ${stats(stat('正数', f.cash(12640, { plus: true })), stat('未知', f.cash(null)), stat('零', f.cash(0)))}
    ${ranges('ui:range', RANGES, ui.range ?? 1)}${tabs('tab', ['第一项', '第二项', '第三项'], ui.tab ?? 0)}
    ${inset(segments('scope', ['左', '右'], ui.scope ?? 0))}
    ${block('列表', html`${row({ action: 'sheet:sample', lead: symbolIcon('wallet'), title: '打开表单弹层', note: '检查键盘是否挡住输入框和按钮' })}${row({ action: 'sheet:picker', lead: symbolIcon('find'), title: '打开搜索弹层', note: '检查搜索框和结果' })}${row({ lead: initial('长'), title: '不能点的行', note: '没有箭头', side: badge('已到账', 'done'), value: f.cash(320) })}`)}
    ${block('状态', html`${badge('待核对', 'warn')} ${badge('已公告', 'open')} ${badge('已到账', 'done')} ${badge('预估')}${hint('提示：说明影响范围。')}${hint('警示：需要处理。', 'warn')}`)}
    ${maskedChart()}${empty('空状态', '说明为什么是空的，以及能做什么。')}`;
}

export const PAGES = { home, allocation, track, reports, holdings, dividends, payouts, income, records, fundamentals, annual, company, valuation, data, revisions, add, trade, cash, ipo, option, payout, holding, yearly, share, start, setup, import: importing, backup, scenario, settings, sync: syncing, watchlist, model, observe: observing, long, longKind, rules, story, thought, costs, gallery };
