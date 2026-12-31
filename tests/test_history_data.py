"""历年收益用的两份公开数据：标普 500 总回报指数、每日收盘价。全部用假数据，不联网。"""
import datetime as dt
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS))

import update_benchmark as benchmark  # noqa: E402
import update_price_history as prices  # noqa: E402

NOW = dt.datetime(2026, 8, 18, 1, 0, tzinfo=dt.timezone.utc)


def stamp(day):
    # 美东开盘 9:30
    return int(dt.datetime.fromisoformat(f"{day}T13:30:00+00:00").timestamp())


def chart(rows, symbol="^SP500TR", closing=None):
    meta = {"symbol": symbol, "currency": "USD", "gmtoffset": -14400}
    if closing:
        meta["currentTradingPeriod"] = {"regular": {"end": closing}}
    return {"chart": {"result": [{"meta": meta, "timestamp": [stamp(day) for day, _ in rows], "indicators": {"quote": [{"close": [close for _, close in rows]}]}}]}}


def fetcher(rows, rates, **more):
    def fetch(url):
        if "yahoo" in url:
            return chart(rows, **more)
        start, end = url.split("/v1/")[1].split("?")[0].split("..")
        return {"rates": {day: {"CNY": rate} for day, rate in rates.items() if start <= day <= end}}
    return fetch


class BenchmarkTest(unittest.TestCase):
    ROWS = [("2026-08-13", 100.0), ("2026-08-14", 101.0), ("2026-08-17", 102.0)]
    RATES = {"2026-08-13": 7.1, "2026-08-14": 7.2}

    def run_update(self, fetch, old=None, now=NOW):
        with tempfile.TemporaryDirectory() as folder, redirect_stderr(StringIO()), redirect_stdout(StringIO()):
            path = Path(folder) / "benchmark.json"
            if old is not None:
                path.write_text(json.dumps(old), encoding="utf-8")
            result = benchmark.update(path, fetch, now)
            return result, json.loads(path.read_text(encoding="utf-8")) if path.exists() else None

    def test_total_return_daily_with_latest_known_rate(self):
        result, data = self.run_update(fetcher(self.ROWS, self.RATES))
        self.assertEqual((result, data["kind"], data["currency"]), ("updated", "total-return", "USD"))
        self.assertEqual((data["dates"], data["index"], data["usdcny"]), (["2026-08-13", "2026-08-14", "2026-08-17"], [100.0, 101.0, 102.0], [7.1, 7.2, 7.2]))

    def test_failures_keep_the_old_file(self):
        old = {"dates": ["2026-08-13"], "index": [100.0], "usdcny": [7.1]}

        def offline(_url):
            raise OSError("offline")
        broken = {
            "断网": offline,
            "价格指数": fetcher(self.ROWS, self.RATES, symbol="^GSPC"),
            "没有汇率": fetcher(self.ROWS, {}),
            "跳得离谱": fetcher([*self.ROWS[:2], ("2026-08-17", 10.0)], self.RATES),
            "比原来少": fetcher([("2026-08-12", 99.0)], {"2026-08-12": 7.1}),
            "空的": fetcher([], self.RATES),
        }
        for name, fetch in broken.items():
            with self.subTest(name):
                self.assertEqual(self.run_update(fetch, old), ("kept", old))

    def test_unfinished_day_and_missing_close_are_skipped(self):
        closing = int(dt.datetime(2026, 8, 17, 20, 0, tzinfo=dt.timezone.utc).timestamp())
        fetch = fetcher([*self.ROWS[:1], ("2026-08-14", None), self.ROWS[2]], self.RATES, closing=closing)
        during = dt.datetime(2026, 8, 17, 15, 0, tzinfo=dt.timezone.utc)
        self.assertEqual(self.run_update(fetch, now=during)[1]["dates"], ["2026-08-13"])
        self.assertEqual(self.run_update(fetch)[1]["dates"], ["2026-08-13", "2026-08-17"])

    def test_same_numbers_do_not_rewrite(self):
        _, data = self.run_update(fetcher(self.ROWS, self.RATES))
        later = NOW + dt.timedelta(hours=5)
        self.assertEqual(self.run_update(fetcher(self.ROWS, self.RATES), data, later), ("same", data))


class PriceHistoryTest(unittest.TestCase):
    @staticmethod
    def market(updated, quotes, hkd=0.9):
        return {"updatedAt": updated, "rates": {"HKD": hkd, "USD": 7}, "quotes": {symbol: {"price": price} for symbol, price in quotes.items()}}

    def test_columns_stay_aligned_and_last_of_day_wins(self):
        history = prices.empty()
        self.assertTrue(prices.add(history, self.market("2026-08-13T07:00:00Z", {"A": 1})))
        self.assertTrue(prices.add(history, self.market("2026-08-14T03:00:00Z", {"A": 2, "B": 5})))
        self.assertTrue(prices.add(history, self.market("2026-08-14T08:00:00Z", {"A": 3}, 0.91)))
        self.assertEqual(history["dates"], ["2026-08-13", "2026-08-14"])
        self.assertEqual(history["prices"], {"A": [1, 3], "B": [None, 5]})
        self.assertEqual(history["rates"]["HKD"], [0.9, 0.91])

    def test_china_day_no_rewind_no_empty(self):
        history = prices.empty()
        # 世界时 17 日 17 点，已经是北京时间 18 日
        self.assertTrue(prices.add(history, self.market("2026-08-17T17:00:00Z", {"A": 1})))
        self.assertEqual(history["dates"], ["2026-08-18"])
        for market in (self.market("2026-08-17T03:00:00Z", {"A": 9}), self.market("2026-08-19T03:00:00Z", {}), self.market("", {"A": 9}), self.market("2026-08-17T17:00:00Z", {"A": 1})):
            self.assertFalse(prices.add(history, market))
        self.assertEqual(history["prices"], {"A": [1]})


if __name__ == "__main__":
    unittest.main()
