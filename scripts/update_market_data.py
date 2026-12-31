import json
import math
import re
import time
import html as html_lib
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
import yfinance as yf

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / 'data'
WATCHLIST_PATH = DATA_DIR / 'watchlist.json'
PORTFOLIO_SNAPSHOT_PATH = DATA_DIR / 'portfolio_snapshot.json'
OUTPUT_PATH = DATA_DIR / 'market.json'
CONFIG_PATH = ROOT / 'config.json'

LOCAL_TZ = timezone(timedelta(hours=8))
DEFAULT_RATES = {'CNY': 1, 'USD': 7.22, 'HKD': 0.92}
DEFAULT_CONFIG = {
    'coreSymbols': ['00700.HK', '600519.SH'],
    'dividendChangeThreshold': 0.3,
    'staleDays': 7,
    'forceVerifyMonths': [3, 4, 8, 9]
}
VALID_DIVIDEND_SOURCES = {'yfinance', 'manual', 'cache', 'yahoo', 'eodhd'}
VALID_DIVIDEND_STATUSES = {'manual', 'fresh', 'stale', 'missing'}
VALID_DIVIDEND_EVENT_STATUSES = {'paid', 'ex', 'announced'}

REQUEST_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                  '(KHTML, like Gecko) Chrome/134.0 Safari/537.36',
    'Accept': 'application/json,text/plain,*/*',
    'Accept-Language': 'en-US,en;q=0.9'
}
TENCENT_QUOTE_ENDPOINT = 'https://qt.gtimg.cn/q='
YAHOO_CHART_ENDPOINT = 'https://query1.finance.yahoo.com/v8/finance/chart/{symbol}'
EASTMONEY_SHAREBONUS_ENDPOINT = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
ETNET_DIVIDEND_ENDPOINT = 'https://content.etnet.com.hk/content/iq/compinfo/tc/quote_dividend.php'
DIVIDEND_HISTORY_PERIOD = '5y'
TENCENT_HEADERS = {
    **REQUEST_HEADERS,
    'Referer': 'https://gu.qq.com/'
}
EASTMONEY_HEADERS = {
    **REQUEST_HEADERS,
    'Referer': 'https://data.eastmoney.com/yjfp/'
}
ETNET_HEADERS = {
    **REQUEST_HEADERS,
    'Accept-Language': 'zh-HK,zh;q=0.9,en;q=0.8',
    'Referer': 'https://content.etnet.com.hk/content/iq/compinfo/tc/'
}


def utc_now():
    return datetime.now(timezone.utc)


def utc_now_iso():
    return utc_now().isoformat().replace('+00:00', 'Z')


def local_today_label():
    return datetime.now(LOCAL_TZ).date().isoformat()


def normalize_symbol(raw_symbol):
    value = str(raw_symbol or '').strip().upper()
    if not value:
        return ''
    # 沪市：股票 6xx、基金 5xx、B股 9xx、可转债/可交换债 11x、申购配股 7xx；其余 6 位默认深市（含 12x 深转债）。与 src/utils.js normalizeSymbol 保持一致。
    def normalize_cn_suffix(digits):
        return f'{digits}.SH' if re.match(r'^(11|5|6|7|9)', digits) else f'{digits}.SZ'
    if re.fullmatch(r'\d{6}\.SS', value):
        return value.replace('.SS', '.SH')
    if re.fullmatch(r'\d{5}\.HK', value):
        return value
    if re.fullmatch(r'\d{6}\.(SH|SZ)', value):
        return value
    if re.fullmatch(r'[A-Z][A-Z0-9.-]*', value):
        return value
    if re.fullmatch(r'\d{5}', value):
        return f'{value}.HK'
    if re.fullmatch(r'\d{6}', value):
        return normalize_cn_suffix(value)
    return value


def load_watchlist():
    payload = json.loads(WATCHLIST_PATH.read_text(encoding='utf-8-sig'))
    return [normalize_symbol(symbol) for symbol in payload.get('symbols', []) if normalize_symbol(symbol)]


def load_portfolio_snapshot_symbols():
    if not PORTFOLIO_SNAPSHOT_PATH.exists():
        return []

    try:
        payload = json.loads(PORTFOLIO_SNAPSHOT_PATH.read_text(encoding='utf-8-sig'))
    except Exception as error:
        print(f'portfolio snapshot load skipped: {error}')
        return []

    if not isinstance(payload, dict):
        return []

    raw_holdings = payload.get('holdings')
    if not isinstance(raw_holdings, list):
        raw_holdings = payload.get('positions')

    if not isinstance(raw_holdings, list):
        return []

    symbols = []
    for item in raw_holdings:
        if not isinstance(item, dict):
            continue

        symbol = normalize_symbol(item.get('symbol'))
        if not symbol:
            continue

        has_size = 'quantity' in item or 'shares' in item
        position_size = safe_float(item.get('quantity'), safe_float(item.get('shares'), 0.0))
        if has_size and position_size <= 0:
            continue

        if symbol not in symbols:
            symbols.append(symbol)

    return symbols


def load_symbol_universe():
    snapshot_symbols = load_portfolio_snapshot_symbols()
    if snapshot_symbols:
        print(f'loaded {len(snapshot_symbols)} symbols from {PORTFOLIO_SNAPSHOT_PATH.name}')
        return snapshot_symbols

    watchlist_symbols = load_watchlist()
    print(f'loaded {len(watchlist_symbols)} symbols from {WATCHLIST_PATH.name}')
    return watchlist_symbols


def load_previous_snapshot():
    if not OUTPUT_PATH.exists():
        return {}
    try:
        return json.loads(OUTPUT_PATH.read_text(encoding='utf-8-sig'))
    except Exception:
        return {}


def load_config():
    config = dict(DEFAULT_CONFIG)
    if CONFIG_PATH.exists():
        try:
            payload = json.loads(CONFIG_PATH.read_text(encoding='utf-8-sig'))
            if isinstance(payload, dict):
                config.update(payload)
        except Exception as error:
            print(f'config load skipped: {error}')

    core_symbols = []
    for symbol in config.get('coreSymbols', []):
        normalized = normalize_symbol(symbol)
        if normalized and normalized not in core_symbols:
            core_symbols.append(normalized)

    threshold = max(0.0, safe_float(
        config.get('dividendChangeThreshold'),
        DEFAULT_CONFIG['dividendChangeThreshold']
    ))
    stale_days = max(1, int(safe_float(config.get('staleDays'), DEFAULT_CONFIG['staleDays'])))

    force_verify_months = []
    for month in config.get('forceVerifyMonths', []):
        try:
            month = int(month)
        except Exception:
            continue
        if 1 <= month <= 12 and month not in force_verify_months:
            force_verify_months.append(month)

    return {
        'coreSymbols': core_symbols,
        'dividendChangeThreshold': threshold,
        'staleDays': stale_days,
        'forceVerifyMonths': force_verify_months or list(DEFAULT_CONFIG['forceVerifyMonths'])
    }


def safe_float(value, default=0.0):
    if value is None:
        return default
    if isinstance(value, str):
        cleaned = value.strip().replace(',', '').replace('%', '')
        if cleaned in {'', '--', 'nan', 'None', 'null'}:
            return default
        value = cleaned
    try:
        parsed = float(value)
    except Exception:
        return default
    return parsed if math.isfinite(parsed) else default


def normalize_dividend_source(value, fallback='cache'):
    source = str(value or '').strip().lower()
    return source if source in VALID_DIVIDEND_SOURCES else fallback


def normalize_dividend_status(value, fallback='missing'):
    status = str(value or '').strip().lower()
    return status if status in VALID_DIVIDEND_STATUSES else fallback


def parse_datetime(value):
    raw = str(value or '').strip()
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace('Z', '+00:00')).astimezone(timezone.utc)
    except Exception:
        return None


def parse_date_value(value):
    if value is None or value == '':
        return None

    if isinstance(value, datetime):
        # Dividend ex-dates are calendar dates, not instants. Preserve the
        # provider's displayed date instead of converting across time zones.
        return datetime(value.year, value.month, value.day, tzinfo=timezone.utc)

    if hasattr(value, 'to_pydatetime'):
        try:
            return parse_date_value(value.to_pydatetime())
        except Exception:
            return None

    if isinstance(value, (int, float)):
        timestamp = int(value)
        if timestamp > 10**12:
            timestamp //= 1000
        try:
            return datetime.fromtimestamp(timestamp, tz=timezone.utc)
        except Exception:
            return None

    raw = str(value).strip()
    if not raw:
        return None

    if re.fullmatch(r'\d{10,13}', raw):
        return parse_date_value(int(raw))

    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', raw):
        return datetime.strptime(raw, '%Y-%m-%d').replace(tzinfo=timezone.utc)

    if re.fullmatch(r'\d{4}/\d{1,2}/\d{1,2}', raw):
        return datetime.strptime(raw, '%Y/%m/%d').replace(tzinfo=timezone.utc)

    try:
        parsed = datetime.fromisoformat(raw.replace('Z', '+00:00'))
        return datetime(parsed.year, parsed.month, parsed.day, tzinfo=timezone.utc)
    except Exception:
        pass

    for fmt in ('%Y-%m-%d', '%Y/%m/%d', '%Y-%m-%d %H:%M:%S'):
        try:
            return datetime.strptime(raw, fmt).replace(tzinfo=timezone.utc)
        except Exception:
            continue
    return None


def normalize_date_string(value):
    dt = parse_date_value(value)
    return dt.date().isoformat() if dt else ''


def normalize_currency_code(value, fallback='CNY'):
    currency = str(value or '').strip().upper()
    return currency if re.fullmatch(r'[A-Z]{3}', currency) else fallback


def build_dividend_event_key(event):
    # kind 进键：同日「中期息 + 特别息」偶尔金额相同，不带类型会被当成同一笔并掉
    return '|'.join([
        str(event.get('exDate') or ''),
        str(round(safe_float(event.get('amountPerShare'), 0.0), 6)),
        str(event.get('currency') or ''),
        str(event.get('kind') or '')
    ])


DIVIDEND_KINDS = ('regular', 'special')


def normalize_dividend_components(value, fallback_currency):
    """聚合条目挂的分量元数据：[{amountPerShare, currency, kind}]，只保留正金额与合法类型。"""
    if not isinstance(value, list):
        return []
    cleaned = []
    for component in value:
        if not isinstance(component, dict):
            continue
        amount = round(max(0.0, safe_float(component.get('amountPerShare'), 0.0)), 6)
        if amount <= 0:
            continue
        kind = str(component.get('kind') or 'regular').strip().lower()
        cleaned.append({
            'amountPerShare': amount,
            'currency': normalize_currency_code(component.get('currency'), fallback_currency),
            'kind': kind if kind in DIVIDEND_KINDS else 'regular'
        })
    return sorted(cleaned, key=lambda item: -item['amountPerShare'])


def normalize_dividend_event(item, symbol='', currency=''):
    if not isinstance(item, dict):
        return None

    fallback_currency = normalize_currency_code(currency, infer_market_currency(symbol)[1])
    ex_date = normalize_date_string(item.get('exDate') or item.get('date'))
    amount_per_share = round(max(0.0, safe_float(item.get('amountPerShare'), 0.0)), 6)
    if not ex_date or amount_per_share <= 0:
        return None

    event = {
        'exDate': ex_date,
        'payDate': normalize_date_string(item.get('payDate')) if item.get('payDate') else '',
        'amountPerShare': amount_per_share,
        'currency': normalize_currency_code(item.get('currency'), fallback_currency),
        'source': str(item.get('source') or 'yfinance').strip() or 'yfinance'
    }

    status = str(item.get('status') or '').strip().lower()
    if status in VALID_DIVIDEND_EVENT_STATUSES:
        event['status'] = status

    announce_date = normalize_date_string(item.get('announceDate'))
    if announce_date:
        event['announceDate'] = announce_date

    if 'tentative' in item:
        event['tentative'] = bool(item.get('tentative'))

    # 派息类型（常规 / 特别）与聚合条目的分量元数据：前端据此只拿常规部分做同比与预估。
    kind = str(item.get('kind') or '').strip().lower()
    if kind in DIVIDEND_KINDS:
        event['kind'] = kind
    components = normalize_dividend_components(item.get('components'), event['currency'])
    if components:
        event['components'] = components

    return event


def normalize_dividend_events(value, symbol='', currency=''):
    if not isinstance(value, list):
        return []

    events = []
    index_by_key = {}
    for item in value:
        event = normalize_dividend_event(item, symbol, currency)
        if not event:
            continue
        key = build_dividend_event_key(event)
        if key in index_by_key:
            index = index_by_key[key]
            existing = events[index]
            combined = {**existing, **event}
            if not event.get('payDate') and existing.get('payDate'):
                combined['payDate'] = existing['payDate']
            if not event.get('announceDate') and existing.get('announceDate'):
                combined['announceDate'] = existing['announceDate']
            events[index] = combined
            continue
        index_by_key[key] = len(events)
        events.append(event)

    return sorted(events, key=lambda event: event['exDate'])


def is_announced_dividend_event(event):
    return str((event or {}).get('status') or '').strip().lower() == 'announced'


def is_future_dividend_event(event, today_label=None):
    ex_date = normalize_date_string((event or {}).get('exDate'))
    return bool(ex_date and ex_date > (today_label or local_today_label()))


def date_distance_days(first, second):
    first_dt = parse_date_value(first)
    second_dt = parse_date_value(second)
    if first_dt is None or second_dt is None:
        return 999999
    return abs((first_dt.date() - second_dt.date()).days)


# 金额比对容差：同币种按原币 0.5%；跨币种要经过汇率折算，放宽到 1.5% 吸收汇率漂移；
# 「不同数据源 + 同币种 + 同一除息日」再放宽到 3.5%——REIT 分派等场景两源的申报值
# 常差几个百分点（如领展 1.5959 vs 1.550903），而同日两笔金额只差 3% 的真实派息不存在。
SAME_CCY_AMOUNT_TOL = 0.005
CROSS_CCY_AMOUNT_TOL = 0.015
CROSS_SOURCE_AMOUNT_TOL = 0.035


def dividend_amount_cny(event, rates):
    amount = safe_float((event or {}).get('amountPerShare'), 0.0)
    currency = normalize_currency_code((event or {}).get('currency'), 'CNY')
    fx = safe_float((rates or DEFAULT_RATES).get(currency), 0.0)
    if currency == 'CNY':
        fx = 1.0
    return amount * fx if fx > 0 else 0.0


def same_dividend_event(left, right, rates=None):
    if not left or not right:
        return False
    if date_distance_days(left.get('exDate'), right.get('exDate')) > 1:
        return False

    left_amount = safe_float(left.get('amountPerShare'), 0.0)
    right_amount = safe_float(right.get('amountPerShare'), 0.0)
    if left_amount <= 0 or right_amount <= 0:
        return False

    left_currency = normalize_currency_code(left.get('currency'), '')
    right_currency = normalize_currency_code(right.get('currency'), '')
    if not left_currency or not right_currency or left_currency == right_currency:
        tolerance = max(0.005, min(left_amount, right_amount) * SAME_CCY_AMOUNT_TOL)
        return abs(left_amount - right_amount) <= tolerance

    # 跨币种：同一笔派息可能被两个数据源用不同币种申报（如京东 0.5 USD vs 3.92 HKD），
    # 折算成 CNY 后比对，不能像过去那样直接判为不同事件。
    if not rates:
        return False
    left_cny = dividend_amount_cny(left, rates)
    right_cny = dividend_amount_cny(right, rates)
    if left_cny <= 0 or right_cny <= 0:
        return False
    tolerance = max(0.01, min(left_cny, right_cny) * CROSS_CCY_AMOUNT_TOL)
    return abs(left_cny - right_cny) <= tolerance


def merge_dividend_event_lists(base_events, next_events, symbol='', currency='', rates=None):
    merged = normalize_dividend_events(base_events, symbol, currency)
    for raw_event in next_events or []:
        event = normalize_dividend_event(raw_event, symbol, currency)
        if not event:
            continue

        duplicate_index = next((index for index, item in enumerate(merged) if same_dividend_event(item, event, rates)), -1)
        if duplicate_index < 0:
            merged.append(event)
            continue

        existing = merged[duplicate_index]
        # 同一笔派息始终保留信息更完整的一侧。Yahoo 历史事件通常只有除息日，
        # Eastmoney / ETNet 公告则可能带真实派付日；不能在除息后把 payDate 覆盖丢失。
        if normalize_currency_code(existing.get('currency'), '') == normalize_currency_code(event.get('currency'), ''):
            combined = {**existing, **event}
        else:
            # 跨币种匹配：金额与币种保留基线表示（sourceId 稳定），只补公告侧的元数据。
            combined = {**existing}
            for key in ('payDate', 'announceDate', 'status'):
                if not combined.get(key) and event.get(key):
                    combined[key] = event[key]
            if 'tentative' in event and 'tentative' not in combined:
                combined['tentative'] = event['tentative']
        if not event.get('payDate') and existing.get('payDate'):
            combined['payDate'] = existing['payDate']
        if not event.get('announceDate') and existing.get('announceDate'):
            combined['announceDate'] = existing['announceDate']
        merged[duplicate_index] = combined

    return sorted(merged, key=lambda item: item['exDate'])


def _near_equal_for_collapse(left, right, rates):
    """折叠专用等值判断：在 same_dividend_event 基础上，对「跨源同币种同除息日」放宽容差。

    只用于同一 exDate 组内折叠，不用于公告事件匹配——匹配阶段维持保守容差。"""
    if same_dividend_event(left, right, rates):
        return True
    left_source = str(left.get('source') or '').strip().lower()
    right_source = str(right.get('source') or '').strip().lower()
    if not left_source or not right_source or left_source == right_source:
        return False
    left_currency = normalize_currency_code(left.get('currency'), '')
    right_currency = normalize_currency_code(right.get('currency'), '')
    if not left_currency or left_currency != right_currency:
        return False
    left_amount = safe_float(left.get('amountPerShare'), 0.0)
    right_amount = safe_float(right.get('amountPerShare'), 0.0)
    if left_amount <= 0 or right_amount <= 0:
        return False
    tolerance = max(0.005, min(left_amount, right_amount) * CROSS_SOURCE_AMOUNT_TOL)
    return abs(left_amount - right_amount) <= tolerance


def _dividend_event_keep_score(event, quote_currency):
    score = 0
    if normalize_currency_code(event.get('currency'), '') == normalize_currency_code(quote_currency, ''):
        score += 4
    if event.get('payDate'):
        score += 2
    if event.get('announceDate'):
        score += 1
    return score


def _merge_dropped_event_metadata(kept, dropped_list, as_components=False):
    """被折叠一侧的元数据并入保留侧。

    等值折叠（雅虎 0.107 vs etnet 中期息 0.107）：类型随保留侧继承。
    聚合折叠（雅虎 0.153 vs etnet 中期息 0.087 + 特别股息 0.066）：分量连同类型挂成
    components——聚合条目仍是正本（sourceId、台账不动），但「多少是特别息」不再丢失。"""
    combined = {**kept}
    for dropped in dropped_list:
        if not combined.get('payDate') and dropped.get('payDate'):
            combined['payDate'] = dropped['payDate']
        if not combined.get('announceDate') and dropped.get('announceDate'):
            combined['announceDate'] = dropped['announceDate']
        if not as_components:
            if not combined.get('kind') and dropped.get('kind'):
                combined['kind'] = dropped['kind']
            if not combined.get('components') and dropped.get('components'):
                combined['components'] = dropped['components']
    if as_components and not combined.get('components') and any(item.get('kind') for item in dropped_list):
        combined['components'] = normalize_dividend_components(dropped_list, combined.get('currency') or '')
    return combined


def _find_component_subset(candidates, target_cny, rates):
    """在同除息日组里找「若干分量相加 ≈ 目标聚合值」的最小子集（组内事件极少，位掩码即可）。"""
    count = min(len(candidates), 10)
    best = None
    for mask in range(1, 1 << count):
        indexes = [i for i in range(count) if mask & (1 << i)]
        if len(indexes) < 2:
            continue
        total = sum(dividend_amount_cny(candidates[i], rates) for i in indexes)
        tolerance = max(0.01, min(total, target_cny) * CROSS_CCY_AMOUNT_TOL)
        if abs(total - target_cny) > tolerance:
            continue
        if best is None or len(indexes) < len(best):
            best = indexes
    return best


def collapse_duplicate_dividend_events(events, quote_currency, rates):
    """折叠同一除息日的重复表示：等值跨源事件、以及「聚合 = 分量之和」的跨源组合。

    同源多笔（如 etnet 的末期息 + 特别息，且无聚合项）是合法拆分，保持独立。
    历史快照里已经存在的重复也会在这里清理，而不只是防新增。"""
    groups = {}
    ordered_keys = []
    for event in events or []:
        key = normalize_date_string(event.get('exDate'))
        if key not in groups:
            groups[key] = []
            ordered_keys.append(key)
        groups[key].append(event)

    result = []
    for key in ordered_keys:
        group = groups[key]
        if len(group) < 2:
            result.extend(group)
            continue

        # 1) 等值折叠：金额（折 CNY）几乎相同的表示只留一条，优先报价币种、带 payDate 的一条。
        unique = []
        for event in group:
            match_index = next(
                (i for i, kept in enumerate(unique) if _near_equal_for_collapse(kept, event, rates)), -1)
            if match_index < 0:
                unique.append(event)
                continue
            kept = unique[match_index]
            if _dividend_event_keep_score(event, quote_currency) > _dividend_event_keep_score(kept, quote_currency):
                unique[match_index] = _merge_dropped_event_metadata(event, [kept])
            else:
                unique[match_index] = _merge_dropped_event_metadata(kept, [event])

        # 2) 聚合折叠：某条 ≈ 另一来源若干条之和 → 留聚合，丢分量（补齐 payDate 等元数据）。
        pending = sorted(unique, key=lambda item: dividend_amount_cny(item, rates), reverse=True)
        while pending:
            aggregate = pending.pop(0)
            aggregate_source = str(aggregate.get('source') or '').strip().lower()
            subset = _find_component_subset(pending, dividend_amount_cny(aggregate, rates), rates)
            cross_source = subset is not None and all(
                str(pending[i].get('source') or '').strip().lower()
                and str(pending[i].get('source') or '').strip().lower() != aggregate_source
                for i in subset
            )
            if not subset or not cross_source:
                result.append(aggregate)
                continue
            dropped = [pending[i] for i in subset]
            result.append(_merge_dropped_event_metadata(aggregate, dropped, as_components=True))
            for i in sorted(subset, reverse=True):
                pending.pop(i)

    return sorted(result, key=lambda item: item['exDate'])


def build_dividend_events_from_series(series, currency):
    events = []
    for index_value, raw_value in iter_series_items(series):
        amount = safe_float(raw_value, 0.0)
        ex_date = normalize_date_string(index_value)
        if amount <= 0 or not ex_date:
            continue
        events.append({
            'exDate': ex_date,
            'payDate': '',
            'amountPerShare': round(amount, 6),
            'currency': normalize_currency_code(currency),
            'source': 'yfinance'
        })
    return normalize_dividend_events(events, currency=currency)


def fetch_yahoo_chart_dividend_events(symbol, currency):
    now = utc_now()
    # Add a small buffer so five full calendar years are included even around
    # leap years and time-zone offsets.
    period1 = int((now - timedelta(days=365 * 5 + 10)).timestamp())
    period2 = int(now.timestamp())
    response = requests.get(
        YAHOO_CHART_ENDPOINT.format(symbol=to_yfinance_symbol(symbol)),
        params={
            'period1': period1,
            'period2': period2,
            'interval': '1d',
            'events': 'div',
            'includeAdjustedClose': 'true'
        },
        timeout=12,
        headers=REQUEST_HEADERS
    )
    response.raise_for_status()
    payload = response.json()
    results = payload.get('chart', {}).get('result') or []
    if not results:
        errors = payload.get('chart', {}).get('error') or {}
        message = errors.get('description') or errors.get('code') or 'empty chart result'
        raise RuntimeError(message)

    raw_events = ((results[0].get('events') or {}).get('dividends') or {})
    events = []
    for raw in raw_events.values():
        if not isinstance(raw, dict):
            continue
        events.append({
            'exDate': normalize_date_string(raw.get('date')),
            'payDate': '',
            'amountPerShare': safe_float(raw.get('amount'), 0.0),
            'currency': currency,
            'source': 'yahoo'
        })
    return normalize_dividend_events(events, symbol, currency)


def sum_ttm_dividend_events(events):
    threshold = utc_now() - timedelta(days=365)
    total = 0.0
    for event in events or []:
        amount = safe_float(event.get('amountPerShare'), 0.0)
        event_dt = parse_date_value(event.get('exDate'))
        if amount <= 0 or event_dt is None:
            continue
        if event_dt >= threshold:
            total += amount
    return round(total, 6)


def latest_ex_date_from_events(events):
    latest_dt = None
    for event in events or []:
        if safe_float(event.get('amountPerShare'), 0.0) <= 0:
            continue
        event_dt = parse_date_value(event.get('exDate'))
        if event_dt is None:
            continue
        latest_dt = event_dt if latest_dt is None else max(latest_dt, event_dt)
    return latest_dt.date().isoformat() if latest_dt else ''


def is_stale(updated_at, stale_days):
    dt = parse_datetime(updated_at)
    if dt is None:
        return True
    return utc_now() - dt > timedelta(days=stale_days)


def relative_change(next_value, previous_value):
    next_value = safe_float(next_value, 0.0)
    previous_value = safe_float(previous_value, 0.0)
    if next_value <= 0 or previous_value <= 0:
        return 0.0
    return abs(next_value - previous_value) / previous_value


def build_dividend_payload(
    dividend_per_share_ttm=0.0,
    dividend_source='cache',
    dividend_updated_at='',
    last_ex_date='',
    stale_days=7,
    dividend_fetch_error=''
):
    per_share = round(max(0.0, safe_float(dividend_per_share_ttm, 0.0)), 6)
    source = normalize_dividend_source(dividend_source, 'cache')
    updated_at = str(dividend_updated_at or '').strip()
    ex_date = normalize_date_string(last_ex_date)

    if source == 'manual':
        status = 'manual'
    elif per_share <= 0:
        status = 'missing'
    elif source == 'cache':
        status = 'stale'
    elif is_stale(updated_at, stale_days):
        status = 'stale'
    else:
        status = 'fresh'

    payload = {
        'dividendPerShareTtm': per_share,
        'dividendSource': source,
        'dividendUpdatedAt': updated_at,
        'lastExDate': ex_date,
        'dividendStatus': status
    }

    error_text = str(dividend_fetch_error or '').strip()
    if error_text:
        payload['dividendFetchError'] = error_text[:300]

    return payload


def build_dividend_payload_from_quote(quote, stale_days):
    quote = quote or {}
    dividend_per_share_ttm = quote.get('dividendPerShareTtm')
    if dividend_per_share_ttm is None:
        legacy_yield = safe_float(quote.get('dividendYield'), 0.0)
        price = safe_float(quote.get('price'), 0.0)
        dividend_per_share_ttm = legacy_yield * price if legacy_yield > 0 and price > 0 else 0.0

    return build_dividend_payload(
        dividend_per_share_ttm=dividend_per_share_ttm,
        dividend_source=quote.get('dividendSource'),
        dividend_updated_at=quote.get('dividendUpdatedAt'),
        last_ex_date=quote.get('lastExDate'),
        stale_days=stale_days,
        dividend_fetch_error=quote.get('dividendFetchError')
    )


def fetch_json(url, params=None, timeout=20):
    response = requests.get(url, params=params, timeout=timeout, headers=REQUEST_HEADERS)
    response.raise_for_status()
    return response.json()


def fetch_with_retry(label, fn, *args, retries=3, delay_seconds=2, **kwargs):
    last_error = None
    for attempt in range(1, retries + 1):
        try:
            return fn(*args, **kwargs)
        except Exception as error:
            last_error = error
            print(f'{label} failed on attempt {attempt}/{retries}: {error}')
            if attempt < retries:
                time.sleep(delay_seconds)
    raise last_error


def is_cn_equity_symbol(symbol):
    normalized = normalize_symbol(symbol)
    code = normalized[:6]
    if normalized.endswith('.SH'):
        return bool(re.match(r'^(600|601|603|605|688|689)\d{3}$', code))
    if normalized.endswith('.SZ'):
        return bool(re.match(r'^(000|001|002|003|300|301)\d{3}$', code))
    return False


def to_eastmoney_security_code(symbol):
    normalized = normalize_symbol(symbol)
    return normalized[:6] if is_cn_equity_symbol(normalized) else ''


def fetch_eastmoney_sharebonus_rows(symbol):
    security_code = to_eastmoney_security_code(symbol)
    if not security_code:
        return []

    response = requests.get(
        EASTMONEY_SHAREBONUS_ENDPOINT,
        params={
            'sortColumns': 'SECURITY_CODE,REPORT_DATE',
            'sortTypes': '1,-1',
            'pageSize': '20',
            'pageNumber': '1',
            'reportName': 'RPT_SHAREBONUS_DET',
            'columns': 'ALL',
            'source': 'WEB',
            'client': 'WEB',
            'filter': f'(SECURITY_CODE="{security_code}")'
        },
        timeout=15,
        headers=EASTMONEY_HEADERS
    )
    response.raise_for_status()
    payload = response.json()
    if payload.get('success') is False:
        raise RuntimeError(payload.get('message') or 'eastmoney sharebonus returned failure')
    data = payload.get('result', {}).get('data') or []
    return data if isinstance(data, list) else []


def build_eastmoney_announced_event(symbol, row, today_label):
    amount_per_10 = safe_float((row or {}).get('PRETAX_BONUS_RMB'), 0.0)
    ex_date = normalize_date_string((row or {}).get('EX_DIVIDEND_DATE'))
    if amount_per_10 <= 0 or not ex_date:
        return None

    progress = str((row or {}).get('ASSIGN_PROGRESS') or '').strip()
    pay_date = normalize_date_string(
        (row or {}).get('PAY_DATE')
        or (row or {}).get('PAYMENT_DATE')
        or (row or {}).get('CASH_DATE')
        or (row or {}).get('DIVIDEND_PAYMENT_DATE')
    ) or ex_date
    announce_date = normalize_date_string(
        (row or {}).get('NOTICE_DATE')
        or (row or {}).get('PLAN_NOTICE_DATE')
        or (row or {}).get('PUBLISH_DATE')
    )

    event = {
        'exDate': ex_date,
        'payDate': pay_date,
        'amountPerShare': round(amount_per_10 / 10, 6),
        'currency': 'CNY',
        'source': 'eastmoney',
        'tentative': '实施' not in progress
    }
    if ex_date > today_label:
        event['status'] = 'announced'
    if announce_date:
        event['announceDate'] = announce_date
    return event


def fetch_eastmoney_announced_dividends(symbol):
    today_label = local_today_label()
    events = []
    for row in fetch_eastmoney_sharebonus_rows(symbol):
        event = build_eastmoney_announced_event(symbol, row, today_label)
        if event:
            events.append(event)
    return normalize_dividend_events(events, symbol, 'CNY')


def is_hk_symbol(symbol):
    return normalize_symbol(symbol).endswith('.HK')


def to_etnet_security_code(symbol):
    normalized = normalize_symbol(symbol)
    if not is_hk_symbol(normalized):
        return ''
    raw = normalized[:-3].lstrip('0')
    return raw or '0'


def parse_etnet_date(value):
    raw = str(value or '').strip()
    if not raw or raw == '--':
        return ''
    match = re.fullmatch(r'(\d{1,2})/(\d{1,2})/(\d{4})', raw)
    if not match:
        return normalize_date_string(raw)
    day, month, year = (int(match.group(1)), int(match.group(2)), int(match.group(3)))
    try:
        return datetime(year, month, day, tzinfo=timezone.utc).date().isoformat()
    except Exception:
        return ''


def clean_etnet_cell(value):
    text = re.sub(r'<[^>]+>', ' ', str(value or ''))
    return html_lib.unescape(re.sub(r'\s+', ' ', text).strip())


def extract_etnet_dividend_rows(html):
    rows = []
    for row_match in re.finditer(r'<tr[^>]*class=["\']Row(?:Grey|White)["\'][^>]*>(.*?)</tr>', html, re.S | re.I):
        cells = [
            clean_etnet_cell(cell_match.group(1))
            for cell_match in re.finditer(r'<td[^>]*>(.*?)</td>', row_match.group(1), re.S | re.I)
        ]
        if len(cells) >= 7:
            rows.append(cells[:7])
    return rows


def fetch_etnet_dividend_rows(symbol):
    code = to_etnet_security_code(symbol)
    if not code:
        return []

    response = requests.get(
        ETNET_DIVIDEND_ENDPOINT,
        params={'code': code},
        timeout=15,
        headers=ETNET_HEADERS
    )
    response.raise_for_status()
    html = response.content.decode('utf-8', 'replace')
    return extract_etnet_dividend_rows(html)


def parse_etnet_cash_dividend(action_text):
    text = str(action_text or '').strip()
    if not text or '不派' in text or '息' not in text:
        return None

    # When a HKD equivalent is published beside RMB, use HKD because HK quotes
    # and holdings are valued in HKD in the app.
    currency_patterns = (
        ('HKD', r'港元\s*([0-9]+(?:\.[0-9]+)?)'),
        ('USD', r'美元\s*([0-9]+(?:\.[0-9]+)?)'),
        ('CNY', r'人民[幣币]\s*([0-9]+(?:\.[0-9]+)?)')
    )
    for currency, pattern in currency_patterns:
        match = re.search(pattern, text)
        if not match:
            continue
        amount = round(max(0.0, safe_float(match.group(1), 0.0)), 6)
        if amount > 0:
            return amount, currency
    return None


def classify_etnet_dividend_kind(action_text):
    """etnet 的派息文字自带类型：「特別股息 / 特別息」是特别息，中期息 / 末期息 / 季度息都算常规。"""
    text = str(action_text or '')
    return 'special' if ('特別' in text or '特别' in text) else 'regular'


def build_etnet_announced_event(symbol, row, today_label):
    announce_raw, _fiscal_year, action, ex_raw, _book_from, _book_to, pay_raw = row[:7]
    cash_dividend = parse_etnet_cash_dividend(action)
    ex_date = parse_etnet_date(ex_raw)
    if not cash_dividend or not ex_date:
        return None

    amount_per_share, currency = cash_dividend
    event = {
        'exDate': ex_date,
        'payDate': parse_etnet_date(pay_raw),
        'amountPerShare': amount_per_share,
        'currency': currency,
        'source': 'etnet',
        'tentative': False,
        'kind': classify_etnet_dividend_kind(action)
    }
    if ex_date > today_label:
        event['status'] = 'announced'
    announce_date = parse_etnet_date(announce_raw)
    if announce_date:
        event['announceDate'] = announce_date
    return event


def fetch_etnet_announced_dividends(symbol):
    today_label = local_today_label()
    events = []
    for row in fetch_etnet_dividend_rows(symbol):
        event = build_etnet_announced_event(symbol, row, today_label)
        if event:
            events.append(event)
    return normalize_dividend_events(events, symbol, 'HKD')


def fetch_announced_dividends(watchlist):
    events_by_symbol = {}
    fetched_symbols = set()
    for symbol in watchlist or []:
        try:
            if is_cn_equity_symbol(symbol):
                events = fetch_with_retry(
                    f'eastmoney announced dividends {symbol}',
                    fetch_eastmoney_announced_dividends,
                    symbol,
                    retries=2,
                    delay_seconds=1
                )
            elif is_hk_symbol(symbol):
                events = fetch_with_retry(
                    f'etnet announced dividends {symbol}',
                    fetch_etnet_announced_dividends,
                    symbol,
                    retries=2,
                    delay_seconds=1
                )
            else:
                continue
            events_by_symbol[symbol] = events
            fetched_symbols.add(symbol)
        except Exception as error:
            print(f'announced dividends skipped for {symbol}: {error}')
    return events_by_symbol, fetched_symbols


def get_previous_future_announced_events(previous_quote, symbol, currency, today_label):
    dividends = normalize_dividend_events((previous_quote or {}).get('dividends'), symbol, currency)
    return [
        event for event in dividends
        if is_announced_dividend_event(event) and is_future_dividend_event(event, today_label)
    ]


def merge_announced_dividend_snapshots(quotes, previous_quotes, announced_events, fetched_symbols, stale_days, rates=None):
    today_label = local_today_label()
    history_cutoff = (datetime.now(LOCAL_TZ) - timedelta(days=365 * 5 + 10)).date().isoformat()
    merged = {}
    previous_quotes = previous_quotes or {}
    announced_events = announced_events or {}
    fetched_symbols = set(fetched_symbols or [])

    for symbol, quote in (quotes or {}).items():
        normalized_quote = normalize_quote_entry(symbol, quote or {}, stale_days)
        quote_currency = normalize_currency_code(normalized_quote.get('currency'), infer_market_currency(symbol)[1])
        base_events = [
            event for event in normalized_quote.get('dividends', [])
            if normalize_date_string(event.get('exDate')) >= history_cutoff
            and not (symbol in fetched_symbols and is_announced_dividend_event(event))
        ]

        if symbol in fetched_symbols:
            next_announced = announced_events.get(symbol) or []
        else:
            next_announced = get_previous_future_announced_events(
                previous_quotes.get(symbol) or {},
                symbol,
                quote_currency,
                today_label
            )

        merged_events = merge_dividend_event_lists(base_events, next_announced, symbol, quote_currency, rates)
        normalized_quote['dividends'] = [
            event for event in collapse_duplicate_dividend_events(merged_events, quote_currency, rates)
            if normalize_date_string(event.get('exDate')) >= history_cutoff
        ]
        merged[symbol] = normalize_quote_entry(symbol, normalized_quote, stale_days)

    return merged


def to_yfinance_symbol(symbol):
    normalized = str(symbol).strip().upper()
    if normalized.endswith('.HK'):
        raw = normalized[:-3]
        digits = raw.lstrip('0')
        digits = digits.zfill(4) if digits else '0000'
        return f'{digits}.HK'
    if normalized.endswith('.SH'):
        return f'{normalized[:-3]}.SS'
    return normalized


def infer_market_currency(symbol):
    if symbol.endswith('.HK'):
        return 'HK', 'HKD'
    if symbol.endswith('.SH') or symbol.endswith('.SZ'):
        return 'CN', 'CNY'
    return 'US', 'USD'


def normalize_quote_entry(symbol, quote, stale_days):
    quote = quote or {}
    market, currency = infer_market_currency(symbol)
    entry = {
        'symbol': symbol,
        'name': str(quote.get('name') or symbol).strip(),
        'market': str(quote.get('market') or market).strip() or market,
        'currency': str(quote.get('currency') or currency).strip() or currency,
        'price': round(safe_float(quote.get('price'), 0.0), 6)
    }
    prev_close = safe_float(quote.get('previousClose'), 0.0)
    if prev_close > 0:
        entry['previousClose'] = round(prev_close, 6)
    # 价格真正取到的时间，与成交的那一天。沿用旧价时两者都不动
    for key in ('priceUpdatedAt', 'tradedOn'):
        if entry['price'] > 0 and quote.get(key):
            entry[key] = str(quote[key])
    entry.update(build_dividend_payload_from_quote(quote, stale_days))
    entry['dividends'] = normalize_dividend_events(quote.get('dividends'), symbol, entry['currency'])
    return entry


def merge_quote_snapshots(base_quotes, next_quotes, stale_days):
    merged = {**(base_quotes or {})}
    dividend_keys = (
        'dividendPerShareTtm', 'dividendSource', 'dividendUpdatedAt',
        'lastExDate', 'dividendStatus', 'dividendFetchError', 'dividends'
    )
    for symbol, next_quote in (next_quotes or {}).items():
        base = merged.get(symbol) or {}
        combined = {**base, **(next_quote or {})}
        # 换了新价格，昨收和成交日就要跟着换；新来源没给的宁可空着，不与旧的混用
        if (next_quote or {}).get('priceUpdatedAt'):
            for key in ('previousClose', 'tradedOn'):
                if not next_quote.get(key):
                    combined.pop(key, None)
        # Preserve existing dividend fields when the incoming quote has none.
        if not any(k in (next_quote or {}) for k in dividend_keys):
            for k in dividend_keys:
                if k in base:
                    combined[k] = base[k]
        merged[symbol] = combined
    return {
        symbol: normalize_quote_entry(symbol, quote, stale_days)
        for symbol, quote in merged.items()
    }


def chunked(items, size):
    for index in range(0, len(items), size):
        yield items[index:index + size]


def to_tencent_symbol(symbol):
    normalized = str(symbol).strip().upper()
    if normalized.endswith('.HK'):
        return f'hk{normalized[:-3].zfill(5)}'
    if normalized.endswith('.SH'):
        return f'sh{normalized[:-3]}'
    if normalized.endswith('.SZ'):
        return f'sz{normalized[:-3]}'
    return f'us{normalized}'


def from_tencent_symbol(symbol):
    normalized = str(symbol).strip()
    lower = normalized.lower()
    if lower.startswith('hk'):
        return f'{normalized[2:].upper().zfill(5)}.HK'
    if lower.startswith('sh'):
        return f'{normalized[2:].upper()}.SH'
    if lower.startswith('sz'):
        return f'{normalized[2:].upper()}.SZ'
    if lower.startswith('us'):
        return normalized[2:].upper()
    return normalized.upper()


def fetch_text(url, params=None, timeout=20, encoding=None, headers=None):
    response = requests.get(url, params=params, timeout=timeout, headers=headers or REQUEST_HEADERS)
    response.raise_for_status()
    if encoding:
        response.encoding = encoding
    return response.text


def parse_tencent_quote_payload(payload):
    text = str(payload or '')
    for match in re.finditer(r'v_([^=]+)="([^"]*)";?', text):
        yield match.group(1), match.group(2).split('~')


def parse_trade_date(value):
    """腾讯各市场写法不同：20261225161459、2026/12/24 16:08:10、2026-12-24 16:00:01。"""
    digits = re.sub(r'\D', '', str(value or ''))[:8]
    return normalize_date_string(f'{digits[:4]}-{digits[4:6]}-{digits[6:]}') if len(digits) == 8 else ''


def fetch_quotes(watchlist):
    quotes = {}
    tencent_code_map = {to_tencent_symbol(symbol): symbol for symbol in watchlist}

    for code_batch in chunked(list(tencent_code_map.keys()), 60):
        payload = fetch_text(
            TENCENT_QUOTE_ENDPOINT + ','.join(code_batch),
            timeout=20,
            encoding='gb18030',
            headers=TENCENT_HEADERS
        )

        for raw_symbol, fields in parse_tencent_quote_payload(payload):
            if len(fields) < 5:
                continue

            symbol = tencent_code_map.get(raw_symbol, from_tencent_symbol(raw_symbol))
            market, currency = infer_market_currency(symbol)
            fallback = quotes.get(symbol) or {}
            price = safe_float(fields[3], safe_float(fields[4], 0))
            name = str(fields[1] or fallback.get('name') or symbol).strip()

            if price <= 0:
                continue

            quotes[symbol] = {
                'symbol': symbol,
                'name': name or symbol,
                'market': market,
                'currency': currency,
                'price': round(price, 6),
                'previousClose': round(safe_float(fields[4], 0), 6),
                'priceUpdatedAt': utc_now_iso(),
                'tradedOn': parse_trade_date(fields[30]) if len(fields) > 30 else ''
            }

    return quotes


def iter_series_items(series):
    if series is None:
        return []
    try:
        return list(series.items())
    except Exception:
        pass
    try:
        payload = series.to_dict()
        if isinstance(payload, dict):
            return list(payload.items())
    except Exception:
        pass
    return []


def last_positive_series_value(series):
    items = iter_series_items(series)
    for _, raw_value in reversed(items):
        value = safe_float(raw_value, 0.0)
        if value > 0:
            return round(value, 6)
    return 0.0


def sum_ttm_dividends_from_series(series):
    threshold = utc_now() - timedelta(days=365)
    total = 0.0
    for index_value, raw_value in iter_series_items(series):
        amount = safe_float(raw_value, 0.0)
        event_dt = parse_date_value(index_value)
        if amount <= 0 or event_dt is None:
            continue
        if event_dt >= threshold:
            total += amount
    return round(total, 6)


def latest_ex_date_from_series(series):
    latest_dt = None
    for index_value, raw_value in iter_series_items(series):
        if safe_float(raw_value, 0.0) <= 0:
            continue
        event_dt = parse_date_value(index_value)
        if event_dt is None:
            continue
        latest_dt = event_dt if latest_dt is None else max(latest_dt, event_dt)
    return latest_dt.date().isoformat() if latest_dt else ''


def resolve_company_name(ticker, previous_quote, symbol):
    previous_name = str((previous_quote or {}).get('name') or '').strip()
    if previous_name and previous_name != symbol:
        return previous_name

    try:
        info = ticker.get_info()
        if isinstance(info, dict):
            for key in ('shortName', 'longName', 'displayName'):
                value = str(info.get(key) or '').strip()
                if value:
                    return value
    except Exception:
        pass

    return previous_name or symbol


def resolve_currency(ticker, symbol):
    market, fallback_currency = infer_market_currency(symbol)

    try:
        fast_info = ticker.fast_info or {}
        currency = str(fast_info.get('currency') or '').strip().upper()
        if currency:
            return currency
    except Exception:
        pass

    try:
        metadata = ticker.history_metadata or {}
        currency = str(metadata.get('currency') or '').strip().upper()
        if currency:
            return currency
    except Exception:
        pass

    return fallback_currency


def extract_latest_price(ticker, history):
    for column in ('Close', 'Adj Close'):
        try:
            price = last_positive_series_value(history[column])
        except Exception:
            price = 0.0
        if price > 0:
            return price

    try:
        fast_info = ticker.fast_info or {}
        for key in ('lastPrice', 'regularMarketPrice', 'previousClose'):
            price = safe_float(fast_info.get(key), 0.0)
            if price > 0:
                return round(price, 6)
    except Exception:
        pass

    return 0.0


def fetch_backup_price(symbol):
    """腾讯没有给出这只的价格时，从 yfinance 取最近两个收盘价。取不到返回空。"""
    ticker = yf.Ticker(to_yfinance_symbol(symbol))
    history = ticker.history(period='10d', interval='1d', auto_adjust=False, actions=False)
    try:
        closes = [(day, safe_float(value, 0.0)) for day, value in iter_series_items(history['Close'])]
    except Exception:
        closes = []
    closes = [(day, value) for day, value in closes if value > 0]
    if closes:
        day, price = closes[-1]
        return {
            'price': round(price, 6),
            'previousClose': round(closes[-2][1], 6) if len(closes) > 1 else 0,
            'priceUpdatedAt': utc_now_iso(),
            'tradedOn': day.date().isoformat() if hasattr(day, 'date') else normalize_date_string(day)
        }
    price = extract_latest_price(ticker, history)
    return {'price': price, 'priceUpdatedAt': utc_now_iso()} if price > 0 else {}


def build_cached_quote(symbol, previous_quote, stale_days, error_text=''):
    cached_quote = normalize_quote_entry(symbol, previous_quote or {}, stale_days)
    market, currency = infer_market_currency(symbol)
    cached_quote.update({
        'symbol': symbol,
        'name': str(cached_quote.get('name') or symbol).strip() or symbol,
        'market': str(cached_quote.get('market') or market).strip() or market,
        'currency': str(cached_quote.get('currency') or currency).strip() or currency,
        'price': round(safe_float(cached_quote.get('price'), 0.0), 6)
    })
    cached_quote.update(build_dividend_payload(
        dividend_per_share_ttm=cached_quote.get('dividendPerShareTtm'),
        dividend_source='cache',
        dividend_updated_at=cached_quote.get('dividendUpdatedAt'),
        last_ex_date=cached_quote.get('lastExDate'),
        stale_days=stale_days,
        dividend_fetch_error=error_text
    ))
    return cached_quote


def fetch_yfinance_snapshot(symbol, previous_quote, stale_days):
    previous_quote = normalize_quote_entry(symbol, previous_quote or {}, stale_days)
    ticker = yf.Ticker(to_yfinance_symbol(symbol))

    history = None
    try:
        history = ticker.history(period='10d', interval='1d', auto_adjust=False, actions=False)
    except Exception as error:
        print(f'yfinance price history skipped for {symbol}: {error}')
    price = extract_latest_price(ticker, history)

    # Price failure is no longer fatal — use cached price and still try to fetch dividends.
    if price <= 0:
        price = safe_float(previous_quote.get('price'), 0.0)
        if price <= 0:
            print(f'warning: no price available for {symbol}, using 0')

    # Fetch dividends via history(actions=True) on a fresh Ticker instance.
    # Avoids ticker.dividends which is broken in yfinance 1.x due to module-level
    # cache being polluted by the earlier history(actions=False) call above.
    dividend_fetch_error = ''
    dividends = None
    try:
        div_history = yf.Ticker(to_yfinance_symbol(symbol)).history(
            period=DIVIDEND_HISTORY_PERIOD, auto_adjust=False, actions=True
        )
        if div_history is not None and not div_history.empty and 'Dividends' in div_history.columns:
            dividends = div_history['Dividends']
        else:
            dividend_fetch_error = 'history returned no dividend column'
            print(f'yfinance dividends empty for {symbol}')
    except Exception as error:
        dividend_fetch_error = str(error).strip()
        print(f'yfinance dividends skipped for {symbol}: {error}')

    market, _ = infer_market_currency(symbol)
    quote_currency = resolve_currency(ticker, symbol)
    quote = {
        'symbol': symbol,
        'name': resolve_company_name(ticker, previous_quote, symbol),
        'market': market,
        'currency': quote_currency,
        'price': price
    }
    if dividend_fetch_error:
        quote['dividends'] = previous_quote.get('dividends') or []
        quote.update(build_dividend_payload(
            dividend_per_share_ttm=previous_quote.get('dividendPerShareTtm'),
            dividend_source='cache',
            dividend_updated_at=previous_quote.get('dividendUpdatedAt'),
            last_ex_date=previous_quote.get('lastExDate'),
            stale_days=stale_days,
            dividend_fetch_error=dividend_fetch_error
        ))
    else:
        ttm_dps = sum_ttm_dividends_from_series(dividends)
        last_ex = latest_ex_date_from_series(dividends)
        dividend_events = build_dividend_events_from_series(dividends, quote_currency)
        if ttm_dps <= 0 and not last_ex and safe_float(previous_quote.get('dividendPerShareTtm'), 0) > 0:
            # yfinance returned an empty dividend series despite a known previous value.
            # This indicates a transient API or data issue — preserve the cached dividend.
            quote['dividends'] = previous_quote.get('dividends') or []
            quote.update(build_dividend_payload(
                dividend_per_share_ttm=previous_quote.get('dividendPerShareTtm'),
                dividend_source='cache',
                dividend_updated_at=previous_quote.get('dividendUpdatedAt'),
                last_ex_date=previous_quote.get('lastExDate'),
                stale_days=stale_days,
                dividend_fetch_error='yfinance returned empty dividend series'
            ))
        else:
            quote['dividends'] = dividend_events
            quote.update(build_dividend_payload(
                dividend_per_share_ttm=ttm_dps,
                dividend_source='yfinance',
                dividend_updated_at=utc_now_iso(),
                last_ex_date=last_ex,
                stale_days=stale_days
            ))
    return normalize_quote_entry(symbol, quote, stale_days)


def fetch_market_snapshot(symbol, previous_quote, stale_days, run_started=''):
    previous_quote = normalize_quote_entry(symbol, previous_quote or {}, stale_days)
    market, fallback_currency = infer_market_currency(symbol)
    quote_currency = normalize_currency_code(previous_quote.get('currency'), fallback_currency)

    # Tencent prices are merged before this step. Prefer them so dividend
    # refresh is not blocked by yfinance quote rate limits.
    # 有价格但不是这一轮取到的，也要试备用来源，不能拿旧价当新价。
    price = safe_float(previous_quote.get('price'), 0.0)
    backup = {}
    if price <= 0 or str(previous_quote.get('priceUpdatedAt') or '') < run_started:
        try:
            backup = fetch_backup_price(symbol)
        except Exception as error:
            print(f'yfinance price history skipped for {symbol}: {error}')
        price = backup.get('price') or price
        if price <= 0:
            print(f'warning: no price available for {symbol}, using 0')
        elif not backup:
            print(f'price kept from cache for {symbol}')

    dividend_fetch_error = ''
    dividend_events = []
    dividend_source = 'yahoo'
    chart_loaded = False

    try:
        dividend_events = fetch_yahoo_chart_dividend_events(symbol, quote_currency)
        chart_loaded = True
    except Exception as error:
        dividend_fetch_error = str(error).strip()
        print(f'yahoo chart dividends skipped for {symbol}: {error}')

    if not dividend_events and not chart_loaded:
        try:
            div_history = yf.Ticker(to_yfinance_symbol(symbol)).history(
                period=DIVIDEND_HISTORY_PERIOD, auto_adjust=False, actions=True
            )
            if div_history is not None and not div_history.empty and 'Dividends' in div_history.columns:
                dividend_events = build_dividend_events_from_series(div_history['Dividends'], quote_currency)
                dividend_source = 'yfinance'
                dividend_fetch_error = ''
            else:
                dividend_fetch_error = dividend_fetch_error or 'history returned no dividend column'
                print(f'yfinance dividends empty for {symbol}')
        except Exception as error:
            dividend_fetch_error = dividend_fetch_error or str(error).strip()
            print(f'yfinance dividends skipped for {symbol}: {error}')

    ttm_dps = sum_ttm_dividend_events(dividend_events)
    last_ex = latest_ex_date_from_events(dividend_events)
    quote = {
        'symbol': symbol,
        'name': str(previous_quote.get('name') or symbol).strip() or symbol,
        'market': market,
        'currency': quote_currency,
        'price': price,
        **backup
    }

    if dividend_fetch_error and not dividend_events:
        quote['dividends'] = previous_quote.get('dividends') or []
        quote.update(build_dividend_payload(
            dividend_per_share_ttm=previous_quote.get('dividendPerShareTtm'),
            dividend_source='cache',
            dividend_updated_at=previous_quote.get('dividendUpdatedAt'),
            last_ex_date=previous_quote.get('lastExDate'),
            stale_days=stale_days,
            dividend_fetch_error=dividend_fetch_error
        ))
    elif ttm_dps <= 0 and not last_ex and safe_float(previous_quote.get('dividendPerShareTtm'), 0) > 0:
        quote['dividends'] = previous_quote.get('dividends') or []
        quote.update(build_dividend_payload(
            dividend_per_share_ttm=previous_quote.get('dividendPerShareTtm'),
            dividend_source='cache',
            dividend_updated_at=previous_quote.get('dividendUpdatedAt'),
            last_ex_date=previous_quote.get('lastExDate'),
            stale_days=stale_days,
            dividend_fetch_error='dividend history returned empty series'
        ))
    else:
        quote['dividends'] = dividend_events
        quote.update(build_dividend_payload(
            dividend_per_share_ttm=ttm_dps,
            dividend_source=dividend_source,
            dividend_updated_at=utc_now_iso(),
            last_ex_date=last_ex,
            stale_days=stale_days
        ))

    return normalize_quote_entry(symbol, quote, stale_days)


def fetch_yfinance_snapshots(watchlist, previous_quotes, stale_days, run_started=''):
    snapshots = {}
    previous_quotes = previous_quotes or {}

    for symbol in watchlist:
        previous_quote = previous_quotes.get(symbol) or {}
        try:
            snapshots[symbol] = fetch_with_retry(
                f'market snapshot {symbol}',
                fetch_market_snapshot,
                symbol,
                previous_quote,
                stale_days,
                run_started,
                retries=2,
                delay_seconds=1
            )
        except Exception as error:
            print(f'yfinance snapshot refresh skipped for {symbol}: {error}')
            snapshots[symbol] = build_cached_quote(symbol, previous_quote, stale_days, str(error))

    return snapshots


def fetch_rates():
    payload = fetch_json('https://api.frankfurter.dev/v1/latest?base=CNY&symbols=USD,HKD')
    usd = float(payload['rates']['USD'])
    hkd = float(payload['rates']['HKD'])
    return {
        'CNY': 1,
        'USD': round(1 / usd, 4),
        'HKD': round(1 / hkd, 4)
    }


def seed_quotes_from_previous(previous_snapshot, watchlist, stale_days):
    previous_quotes = previous_snapshot.get('quotes') or {}
    seeded = {}
    for symbol in watchlist:
        if symbol in previous_quotes:
            # 旧文件没有逐只的时间，只能认定最晚不超过那份文件
            quote = {'priceUpdatedAt': previous_snapshot.get('updatedAt') or '', **previous_quotes[symbol]}
            seeded[symbol] = normalize_quote_entry(symbol, quote, stale_days)
    return seeded


def latest_price_time(quotes, fallback=''):
    """整份行情的时间：最近一次真正取到价格的时间。一只都没取到就保持原来的时间。"""
    times = [str(quote.get('priceUpdatedAt') or '') for quote in (quotes or {}).values()]
    return max([value for value in times if value], default=str(fallback or ''))


def main():
    run_started = utc_now_iso()
    config = load_config()
    watchlist = load_symbol_universe()
    previous_snapshot = load_previous_snapshot()
    previous_quotes = previous_snapshot.get('quotes') or {}

    quotes = seed_quotes_from_previous(previous_snapshot, watchlist, config['staleDays'])
    rates = {**DEFAULT_RATES, **(previous_snapshot.get('rates') or {})}
    # 写明为空的，是从来没取到过汇率，要一直空到真正取到。只有旧文件没有这一项，才按整份文件的时间算
    if 'ratesUpdatedAt' in previous_snapshot:
        rates_updated_at = previous_snapshot['ratesUpdatedAt'] or ''
    else:
        rates_updated_at = (previous_snapshot.get('updatedAt') if previous_snapshot.get('rates') else '') or ''

    # Step 1: Fetch Tencent prices first — they serve as price fallback for yfinance.
    try:
        fresh_prices = fetch_with_retry('tencent quotes', fetch_quotes, watchlist, retries=3, delay_seconds=2)
        quotes = merge_quote_snapshots(quotes, fresh_prices, config['staleDays'])
    except Exception as error:
        print(f'tencent quote refresh skipped: {error}')

    # Step 2: Fetch yfinance snapshots (dividends + price).
    # A symbol Tencent did not price in this run tries yfinance before keeping its cached price.
    try:
        fresh_quotes = fetch_yfinance_snapshots(watchlist, quotes, config['staleDays'], run_started)
        quotes = merge_quote_snapshots(quotes, fresh_quotes, config['staleDays'])
    except Exception as error:
        print(f'yfinance snapshot refresh skipped: {error}')

    # Step 3: Refresh Tencent prices again so final output has the freshest prices.
    # merge_quote_snapshots preserves dividend fields from step 2.
    try:
        final_prices = fetch_with_retry('tencent quotes final', fetch_quotes, watchlist, retries=2, delay_seconds=2)
        quotes = merge_quote_snapshots(quotes, final_prices, config['staleDays'])
    except Exception as error:
        print(f'tencent final price refresh skipped: {error}')

    try:
        rates = fetch_with_retry('fx rates', fetch_rates, retries=3, delay_seconds=2)
        rates_updated_at = utc_now_iso()
    except Exception as error:
        print(f'fx refresh skipped: {error}')

    # Step 4: Add announced-but-not-yet-ex-dividend CN/HK cash dividends.
    # Failure is non-fatal; previous future announcements are preserved.
    try:
        announced_events, fetched_announcement_symbols = fetch_announced_dividends(watchlist)
    except Exception as error:
        print(f'announced dividend refresh skipped: {error}')
        announced_events, fetched_announcement_symbols = {}, set()
    quotes = merge_announced_dividend_snapshots(
        quotes,
        previous_quotes,
        announced_events,
        fetched_announcement_symbols,
        config['staleDays'],
        rates
    )

    payload = {
        'ok': True,
        'provider': {
            'quote': 'tencent-finance',
            'fx': 'frankfurter',
            'dividend': 'yahoo-chart',
            'dividendFallback': 'yfinance',
            'dividendAnnouncement': 'eastmoney-sharebonus+etnet-dividend',
            'dividendAnnouncementScope': 'CN,HK',
            'dividendHistoryPeriod': DIVIDEND_HISTORY_PERIOD,
            'dividendVerify': 'disabled'
        },
        'updatedAt': latest_price_time(quotes, previous_snapshot.get('updatedAt')),
        'ratesUpdatedAt': rates_updated_at,
        'rates': rates,
        'quotes': quotes
    }
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'updated {len(quotes)} quotes into {OUTPUT_PATH}')


if __name__ == '__main__':
    main()
