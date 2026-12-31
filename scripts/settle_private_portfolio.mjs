#!/usr/bin/env node
/* 私有账本结算 —— Node 版（H3）。直接用浏览器端的模块，不另写一份结算逻辑。
   认得两种账本：
     新账本 ledger-v3.json   和打开 V3 时是同一套规则，见 src/commands/settle.js
     旧账本 portfolio.json   和旧版页面同一段 src/revenue.js，另外不拿过期的行情清理新记录
   读不懂的、由更新的版本保存的，一律拒绝，不写回。
   存之前云端又变了，就重新读、重新算，不覆盖。
   命令行参数与 settle_private_portfolio.py 一致，另有 --dry-run：只算不写。需要 Node 22 或更新。 */
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

// src/state.js 在模块顶层取 DOM 引用；结算不渲染任何界面，给一个空壳即可。
if (typeof globalThis.document === 'undefined') {
  globalThis.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
}
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

const { state, applySnapshot, buildPortfolioSnapshot, invalidateComputeCache, pruneIgnoredDividendLedgerRows } = await import('../src/state.js');
const { archiveCompletedYears, settleRevenueData } = await import('../src/revenue.js');
const { formatLocalDate, mergeQuotes, safeNumber } = await import('../src/utils.js');
const { PORTFOLIO_SNAPSHOT_VERSION } = await import('../src/constants.js');
const { matchNotices } = await import('../src/selectors/arrivals.js');
const { settleBook } = await import('../src/commands/settle.js');
const { isExchange, readExchange, writeExchange } = await import('../src/storage/exchange.js');
const { PRIVATE_LEDGER_API, createRepoFile } = await import('../src/storage/remote.js');

/* 规则改了就加一，写进运行记录和提交说明，查得到线上跑的是哪一版 */
export const SETTLE_VERSION = 3;
const LEDGER_FILE = basename(new URL(PRIVATE_LEDGER_API).pathname);
const ROUNDS = 4; // 云端一直在变时最多重来几次

function parseDateLabel(label) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(label || '').trim());
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0);
}
/* 定时任务跑在 UTC 的机器上，常常晚几个小时才开始。日期按香港时间算，和 Python 版、页面一致 */
export const hongKongDay = (now = new Date()) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);

function unwrapSnapshot(payload) {
  const source = payload && payload.state ? payload.state : payload;
  if (source && source.version > PORTFOLIO_SNAPSHOT_VERSION) throw new Error('invalid portfolio snapshot: newer version');
  if (source && Array.isArray(source.holdings)) return source;
  if (source && Array.isArray(source.positions)) return { ...source, holdings: source.positions };
  throw new Error('invalid portfolio snapshot: holdings missing');
}

/* 与 network.js 的 applyMarketPayload 同口径（那个模块会连带加载渲染层，这里不引）。 */
function applyMarket(market) {
  invalidateComputeCache();
  if (market && market.rates) {
    state.rates = { CNY: 1, USD: safeNumber(market.rates.USD, state.rates.USD), HKD: safeNumber(market.rates.HKD, state.rates.HKD) };
  }
  if (market && market.quotes) state.quotes = mergeQuotes(state.quotes, market.quotes);
  if (market && typeof market.updatedAt === 'string') state.lastUpdatedAt = market.updatedAt;
}

const SETTLED = ['dividendLedger', 'dailySnapshots', 'yearlyArchives', 'yearlyHoldings'];
const settledText = () => SETTLED.map((family) => JSON.stringify(state[family]));

function settleLegacy(portfolio, market, today) {
  // 行情缓存不属于账本；每次结算都从空报价起步，避免上一次调用的残留影响这一次。
  state.quotes = {};
  const source = unwrapSnapshot(portfolio);
  applySnapshot(source);
  const before = settledText();
  const count = state.dividendLedger.length;
  pruneIgnoredDividendLedgerRows();
  applyMarket(market);
  const known = state.dividendLedger;
  const result = settleRevenueData(today);
  // 旧版只要行情里没有就清掉。行情比记录还旧时，是还没收录，放回来
  matchNotices({ known, snapshot: source, updatedAt: market.updatedAt });
  invalidateComputeCache();
  archiveCompletedYears(formatLocalDate(today));
  const after = settledText();
  return {
    portfolio: buildPortfolioSnapshot(),
    changed: after.some((text, index) => text !== before[index]),
    stats: { snapshotAdded: Boolean(result.snapshotAdded), ledgerAdded: Math.max(0, state.dividendLedger.length - count), archivesRebuilt: after[2] !== before[2] }
  };
}

/* 结算一份账本。旧格式给回旧格式，新账本给回新账本 */
export function settlePortfolio(portfolio, market, todayLabel) {
  const today = parseDateLabel(todayLabel) || parseDateLabel(hongKongDay());
  if (portfolio?.ledgerInfo) {
    const { snapshot, changed, stats } = settleBook(portfolio, { market: market || null, today });
    return { portfolio: snapshot, changed, stats };
  }
  return settleLegacy(portfolio, market || {}, today);
}

/* 结算一份文件的全文，给出要写回的全文 */
export function settleText(text, market, todayLabel) {
  if (!isExchange(text)) {
    const { portfolio, ...rest } = settlePortfolio(JSON.parse(String(text).replace(/^\uFEFF/, '')), market, todayLabel);
    return { ...rest, text: JSON.stringify(portfolio, null, 2) };
  }
  const { status, snapshot } = readExchange(text);
  if (status !== 'ok') throw new Error(status === 'future' ? '账本由更新的版本保存，这个版本不能结算' : '账本文件不完整，没有结算');
  const { portfolio, ...rest } = settlePortfolio(snapshot, market, todayLabel);
  return { ...rest, text: writeExchange(portfolio) };
}

/* 读、算、写。写的时候带着读到的版本，对不上就重来 */
export async function settleFile(file, { market, today, ledger = false, dryRun = false }) {
  for (let round = 1; ; round += 1) {
    const found = await file.read();
    if (!found?.text) throw new Error('云端没有这份账本');
    // 新账本的文件里只能是新账本。被别的程序写成别的样子时不接着写
    if (ledger && !isExchange(found.text)) throw new Error('这里应当是新账本，内容却不是，没有结算');
    const { text, ...result } = settleText(found.text, market, today);
    if (!result.changed || dryRun) return result;
    try { await file.write(text, found.version); return result; } catch (error) { if (error.kind !== 'changed' || round >= ROUNDS) throw error; }
  }
}

/* ── CLI ── */
function parseArgs(argv) {
  const args = { portfolio: '', output: '', market: 'data/market.json', marketUrl: '', githubRepo: '', githubPath: 'data/portfolio.json', tokenEnv: 'GITHUB_TOKEN', today: '', dryRun: false };
  const keys = { '--portfolio': 'portfolio', '--output': 'output', '--market': 'market', '--market-url': 'marketUrl', '--github-repo': 'githubRepo', '--github-path': 'githubPath', '--token-env': 'tokenEnv', '--today': 'today' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') { args.dryRun = true; continue; }
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    const key = keys[flag];
    if (!key) throw new Error(`unknown argument: ${argv[i]}`);
    const value = inline !== undefined ? inline : argv[i += 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    args[key] = value;
  }
  if (args.today && !parseDateLabel(args.today)) throw new Error('--today must be YYYY-MM-DD');
  return args;
}

async function readMarket({ market, marketUrl }, token) {
  if (!marketUrl) return JSON.parse(await readFile(market, 'utf8'));
  const own = marketUrl.startsWith('https://api.github.com/');
  const response = await fetch(marketUrl, { headers: { 'User-Agent': 'ledger-settle', ...(own ? { Accept: 'application/vnd.github.raw+json', Authorization: `Bearer ${token}` } : {}) } });
  if (!response.ok) throw new Error(`行情没有取到（${response.status}）`);
  return response.json();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const token = (process.env[args.tokenEnv] || '').trim();
  if (args.githubRepo && !token) throw new Error(`${args.tokenEnv} is required for --github-repo`);
  if (!args.githubRepo && !args.portfolio) throw new Error('--portfolio is required without --github-repo');
  const file = args.githubRepo
    ? createRepoFile({ url: `https://api.github.com/repos/${args.githubRepo}/contents/${args.githubPath}`, token: () => token, fetch, message: `chore: settle ledger (rules ${SETTLE_VERSION})` })
    : { read: async () => ({ text: await readFile(args.portfolio, 'utf8'), version: '' }), write: (text) => writeFile(args.output || args.portfolio, `${text}\n`, 'utf8') };
  const ledger = basename(args.githubRepo ? args.githubPath : args.portfolio) === LEDGER_FILE;
  const { changed, stats } = await settleFile(file, { market: await readMarket(args, token), today: args.today, ledger, dryRun: args.dryRun });
  // 只写次数和真假，不写金额
  console.log(JSON.stringify({ rules: SETTLE_VERSION, format: ledger ? 'ledger' : 'portfolio', changed, written: changed && !args.dryRun, ...stats }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.env.TZ ||= 'Asia/Hong_Kong';
  main().catch((error) => { console.error(error.kind ? `结算没有完成：${error.kind} ${error.status || ''}`.trim() : error.message || error); process.exit(1); });
}
