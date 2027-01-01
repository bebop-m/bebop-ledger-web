"""把 data/market.json 里每天的收盘价和汇率攒成 data/price-history.json。

收益归因要知道年初、起点那天的价格，行情文件只有最新价，所以每天留一份。只收行情文件里已经公开的证券。
同一天更新几次，以最后一次为准。
closes 另记每只各个成交日的收盘价和它自己的报价时刻，年初和起点那天按哪个价算，以它为凭据。
--backfill 从 git 历史补出以前每天的价格，只在建文件时用一次。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'data' / 'market.json'
TARGET = ROOT / 'data' / 'price-history.json'
CHINA = dt.timezone(dt.timedelta(hours=8))
CURRENCIES = ('HKD', 'USD')
# 世界时几点几分以后看到的才算那天的收盘，留了收盘竞价和行情延迟的余地，美股按冬令时。不知道币种的按最晚的。
# 和页面 src/selectors/market-days.js 的 closedBy 一致
SETTLED = {'CNY': dt.time(7, 30), 'HKD': dt.time(8, 30)}
LATEST = dt.time(21, 30)
# 只留近几个月的，和每年最后一个，文件不会一直变大
KEEP_DAYS = 120


def usable(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0


def day_of(market: dict) -> str | None:
    try:
        return dt.datetime.fromisoformat(str(market.get('updatedAt') or '').replace('Z', '+00:00')).astimezone(CHINA).date().isoformat()
    except ValueError:
        return None


def moment(value) -> dt.datetime | None:
    try:
        stamp = dt.datetime.fromisoformat(str(value or '').replace('Z', '+00:00'))
    except ValueError:
        return None
    return stamp.astimezone(dt.timezone.utc) if stamp.tzinfo else None


def close_of(quote: dict, market: dict) -> tuple[str, dt.datetime] | None:
    """这个价格是哪天的收盘、什么时候看到的。成交日和报价时刻都要写明，还在盘中的不算。"""
    on, seen, whole = str(quote.get('tradedOn') or ''), moment(quote.get('priceUpdatedAt')), moment(market.get('updatedAt'))
    if not seen or not whole or seen > whole or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', on):
        return None
    try:
        settled = dt.datetime.combine(dt.date.fromisoformat(on), SETTLED.get(quote.get('currency'), LATEST), dt.timezone.utc)
    except ValueError:
        return None
    return (on, seen) if seen >= settled else None


def keep_close(history: dict, symbol: str, price, on: str, seen: dt.datetime, day: str) -> None:
    """同一成交日，报价时刻更早的不顶掉更晚的。"""
    kept = history.setdefault('closes', {}).setdefault(symbol, {})
    seen = seen.replace(microsecond=0)
    if on in kept and moment(kept[on][1]) > seen:
        return
    kept[on] = [price, seen.strftime('%Y-%m-%dT%H:%M:%SZ')]
    since = (dt.date.fromisoformat(day) - dt.timedelta(days=KEEP_DAYS)).isoformat()
    last = {date[:4]: date for date in sorted(kept)}.values()
    history['closes'][symbol] = {date: kept[date] for date in sorted(kept) if date >= since or date in last}


def empty() -> dict:
    return {'version': 1, 'updatedAt': '', 'dates': [], 'rates': {code: [] for code in CURRENCIES}, 'prices': {}}


def add(history: dict, market: dict) -> bool:
    """记下这一天。没有日期、没有报价的不记，也不倒回去改以前的。"""
    day = day_of(market)
    quotes = {symbol: quote['price'] for symbol, quote in (market.get('quotes') or {}).items() if isinstance(quote, dict) and usable(quote.get('price'))}
    dates = history['dates']
    if not day or not quotes or (dates and day < dates[-1]):
        return False
    before = json.dumps(history, sort_keys=True)
    if not dates or day > dates[-1]:
        dates.append(day)
        for column in (*history['rates'].values(), *history['prices'].values()):
            column.append(None)
    for code in CURRENCIES:
        value = (market.get('rates') or {}).get(code)
        if usable(value) and market.get('ratesUpdatedAt') != '':
            history['rates'][code][-1] = value
    for symbol, price in quotes.items():
        history['prices'].setdefault(symbol, [None] * len(dates))[-1] = price
        close = close_of(market['quotes'][symbol], market)
        if close:
            keep_close(history, symbol, price, *close, day)
    if json.dumps(history, sort_keys=True) == before:
        return False
    history['updatedAt'] = market['updatedAt']
    return True


def dump(history: dict) -> str:
    columns = {key: dict(sorted(history[key].items())) for key in ('prices', 'closes') if key in history}
    return json.dumps({**history, **columns}, ensure_ascii=False, separators=(',', ':')) + '\n'


def from_git(ref: str) -> dict:
    """每天取最后一次提交的行情。现在已经不在公开名单里的，不再补进来。"""
    log = subprocess.run(['git', 'log', '--format=%H', ref, '--', 'data/market.json'], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    history = empty()
    with subprocess.Popen(['git', 'cat-file', '--batch'], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        markets = []
        for commit in reversed(log):
            reader.stdin.write(f'{commit}:data/market.json\n'.encode())
            reader.stdin.flush()
            head = reader.stdout.readline().split()
            if head[-1] == b'missing':
                continue
            size = int(head[2])
            body = reader.stdout.read(size)
            reader.stdout.read(1)
            try:
                markets.append(json.loads(body))
            except ValueError:
                continue
        reader.stdin.close()
    for market in markets:
        add(history, market)
    public = set(markets[-1]['quotes']) if markets else set()
    for key in {'prices', 'closes'} & history.keys():
        history[key] = {symbol: column for symbol, column in history[key].items() if symbol in public}
    return history


def update(source: Path = SOURCE, target: Path = TARGET) -> bool:
    try:
        market = json.loads(source.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return False
    try:
        history = json.loads(target.read_text(encoding='utf-8'))
    except OSError:
        history = empty()
    if not add(history, market):
        return False
    target.write_text(dump(history), encoding='utf-8', newline='\n')
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backfill', metavar='REF', help='从这个 git 引用的历史重建整份文件')
    parser.add_argument('--output', type=Path, default=TARGET)
    options = parser.parse_args()
    if options.backfill:
        options.output.write_text(dump(from_git(options.backfill)), encoding='utf-8', newline='\n')
    else:
        print('已记下今天的价格' if update(target=options.output) else '没有新的价格')
