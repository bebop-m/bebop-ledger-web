/* 页面清单。七个旧页面键原样保留，旧链接照常打开；其余是 V3 新增的二级页。
   primary 的页各有一份自己的记忆（滚动位置、标签、筛选），离开再回来保持原样。 */
export const ROUTES = {
  home: { title: '总览', tab: 'home', primary: true },
  holdings: { title: '持仓', heading: '我的持仓', tab: 'holdings', primary: true },
  dividends: { title: '股息', tab: 'dividends', primary: true },
  payouts: { title: '股息台账', tab: 'dividends', parent: 'dividends', primary: true },
  income: { title: '历程', heading: '收益复盘', tab: 'income', primary: true },
  records: { title: '资金流水', tab: 'income', parent: 'income', primary: true },
  fundamentals: { title: '公司资料库', tab: 'holdings', parent: 'holdings', primary: true },
  annual: { title: '年度回顾', tab: 'income', parent: 'income', primary: true },
  allocation: { title: '资产构成', tab: 'home', parent: 'home', primary: true },
  track: { title: '资产轨迹', tab: 'income', parent: 'home', primary: true },
  reports: { title: '财报日程', tab: 'home', parent: 'home', primary: true },
  data: { title: '数据详情', tab: 'home', parent: 'home', primary: true },
  company: { title: '公司档案', tab: 'holdings', parent: 'holdings', needs: 'symbol' },
  valuation: { title: '估值与分红', tab: 'holdings', parent: 'fundamentals', needs: 'symbol' },
  revisions: { title: '修订历史', tab: 'income', parent: 'records', primary: true },
  start: { title: '开始记账', tab: 'home', parent: 'home' },
  setup: { title: '期初建账', tab: 'home', parent: 'start' },
  import: { title: '导入账本', tab: 'home', parent: 'start' },
  settings: { title: '账本设置', tab: 'home', parent: 'home', primary: true },
  sync: { title: '设备同步', tab: 'home', parent: 'settings' },
  watchlist: { title: '公开观察名单', tab: 'home', parent: 'settings' },
  backup: { title: '导入与备份', tab: 'home', parent: 'data' },
  add: { title: '记一笔', tab: '', parent: 'home' },
  trade: { title: '证券交易', tab: '', parent: 'add' },
  cash: { title: '资金管理', tab: '', parent: 'add' },
  ipo: { title: '打新', tab: '', parent: 'add' },
  option: { title: '期权', tab: 'holdings', parent: 'add' },
  payout: { title: '补录派息', tab: '', parent: 'add' },
  scenario: { title: '情景推演', tab: 'holdings', parent: 'holdings', primary: true },
  holding: { title: '持仓设置', tab: 'holdings', parent: 'holdings', needs: 'id' },
  yearly: { title: '年度回填', tab: 'income', parent: 'income', needs: 'id' },
  share: { title: '分享预览', tab: 'income', parent: 'annual', needs: 'year' },
  model: { title: '投资模型', tab: 'home', parent: 'settings', primary: true },
  observe: { title: '观察与复盘', tab: 'home', parent: 'settings', primary: true },
  long: { title: '长期复盘', tab: 'income', parent: 'income', primary: true },
  longKind: { title: '长期复盘', tab: 'income', parent: 'long', needs: 'kind' },
  rules: { title: '投资模型', heading: '写投资模型', tab: 'home', parent: 'model' },
  story: { title: '决策记录', tab: 'holdings', parent: 'holdings', needs: 'symbol' },
  thought: { title: '决策记录', heading: '写决策记录', tab: 'holdings', parent: 'holdings' },
  costs: { title: '补录成本', tab: 'holdings', parent: 'holdings' },
  gallery: { title: '组件样张', tab: '', parent: 'home' }
};
/* 更早的版本用过的名字 */
export const ALIASES = { assets: 'home' };

export const TABS = [
  { route: 'home', icon: 'home' }, { route: 'holdings', icon: 'pie' }, { route: 'add', icon: 'plus' },
  { route: 'dividends', icon: 'div' }, { route: 'income', icon: 'line' }
];

export function routeFromHash(hash) {
  const name = String(hash || '').replace(/^#/, '');
  const route = Object.hasOwn(ALIASES, name) ? ALIASES[name] : name;
  // 需要指明公司的页，地址里不带公司代码，单凭地址打不开，回到上一级
  if (!Object.hasOwn(ROUTES, route)) return 'home';
  return ROUTES[route].needs ? ROUTES[route].parent : route;
}
