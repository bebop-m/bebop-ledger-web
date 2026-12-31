"""更新标普 500 总回报指数和美元兑人民币汇率，写进 data/benchmark.json。

指数用含股息再投资的 ^SP500TR，不用价格指数。汇率用欧洲央行公布的参考汇率。
逐日都留，任意一天起算都取得到当时最近的收盘。
取不到、取错或者数值跳得离谱时保留原文件，退出码仍为 0，下次再试，不影响别的数据更新。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / 'data' / 'benchmark.json'
SYMBOL = '^SP500TR'
FIRST = dt.date(2005, 12, 1)
CHART = 'https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?period1={start}&period2={end}&interval=1d'
FX = 'https://api.frankfurter.dev/v1/{start}..{end}?base=USD&symbols=CNY'
MAX_JUMP = 0.25  # 单日涨跌超过这么多，是数据坏了
FX_GAP_DAYS = 10


def fetch_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read().decode('utf-8'))


def usable(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def read_index(payload: dict, now: dt.datetime) -> dict[str, float]:
    """逐日收盘。还没收盘的那一天不要；返回的不是总回报指数就拒绝。"""
    result = payload['chart']['result'][0]
    meta = result['meta']
    if meta.get('symbol') != SYMBOL:
        raise ValueError(f"返回的是 {meta.get('symbol')}，不是 {SYMBOL}")
    if meta.get('currency') not in (None, 'USD'):
        raise ValueError(f"币种是 {meta.get('currency')}")
    offset = dt.timedelta(seconds=int(meta.get('gmtoffset') or -18000))
    closing = (meta.get('currentTradingPeriod') or {}).get('regular', {}).get('end')
    closes = result['indicators']['quote'][0]['close']
    rows: dict[str, float] = {}
    for stamp, close in zip(result['timestamp'], closes):
        if not usable(close):
            continue
        day = (dt.datetime.fromtimestamp(stamp, dt.timezone.utc) + offset).date()
        if closing and now.timestamp() < closing and day >= (dt.datetime.fromtimestamp(closing, dt.timezone.utc) + offset).date():
            continue
        rows[day.isoformat()] = round(float(close), 2)
    return rows


def read_rates(payload: dict) -> dict[str, float]:
    return {day: float(item['CNY']) for day, item in payload.get('rates', {}).items() if usable(item.get('CNY'))}


def merge(index: dict[str, float], rates: dict[str, float]) -> list[tuple[str, float, float]]:
    """给每个交易日配上当天或之前最近的汇率。"""
    fx_days = sorted(rates)
    rows, at = [], -1
    for day in sorted(index):
        while at + 1 < len(fx_days) and fx_days[at + 1] <= day:
            at += 1
        if at < 0 or (dt.date.fromisoformat(day) - dt.date.fromisoformat(fx_days[at])).days > FX_GAP_DAYS:
            continue
        rows.append((day, index[day], rates[fx_days[at]]))
    for (_, before, _), (day, after, _) in zip(rows, rows[1:]):
        if abs(after / before - 1) > MAX_JUMP:
            raise ValueError(f'{day} 的指数跳得太多')
    return rows


def build(rows: list[tuple[str, float, float]], updated_at: str) -> dict:
    return {
        'version': 1, 'id': 'sp500tr', 'name': '标普 500 总回报指数', 'symbol': SYMBOL,
        'kind': 'total-return', 'currency': 'USD', 'updatedAt': updated_at,
        'sources': {'index': 'yahoo', 'fx': 'frankfurter/ecb'},
        'dates': [row[0] for row in rows], 'index': [row[1] for row in rows], 'usdcny': [row[2] for row in rows],
    }


def read_old(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def dump(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n'


def update(path: Path = TARGET, fetch=fetch_json, now: dt.datetime | None = None) -> str:
    now = now or dt.datetime.now(dt.timezone.utc)
    old = read_old(path)
    try:
        start = int(dt.datetime(FIRST.year, FIRST.month, FIRST.day, tzinfo=dt.timezone.utc).timestamp())
        index = read_index(fetch(CHART.format(symbol=urllib.parse.quote(SYMBOL), start=start, end=int(now.timestamp()))), now)
        rates: dict[str, float] = {}
        for year in range(FIRST.year, now.year + 1, 5):
            end = min(dt.date(year + 4, 12, 31), now.date())
            rates.update(read_rates(fetch(FX.format(start=max(FIRST, dt.date(year, 1, 1)).isoformat(), end=end.isoformat()))))
        rows = merge(index, rates)
        if not rows:
            raise ValueError('没有取到数据')
        if old and old.get('dates') and (rows[-1][0] < old['dates'][-1] or rows[0][0] > old['dates'][0]):
            raise ValueError('取到的比手里的还少')
    except Exception as error:  # noqa: BLE001 任何一步出错都保留原来的文件
        print(f'标普 500 总回报指数没有更新，保留原有数据：{error}', file=sys.stderr)
        return 'kept'
    data = build(rows, now.replace(microsecond=0).isoformat().replace('+00:00', 'Z'))
    if old and all(old.get(key) == data[key] for key in ('dates', 'index', 'usdcny')):
        return 'same'
    path.write_text(dump(data), encoding='utf-8', newline='\n')
    print(f'标普 500 总回报指数：{len(rows)} 个交易日，{rows[0][0]} 至 {rows[-1][0]}')
    return 'updated'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=TARGET)
    update(parser.parse_args().output)
