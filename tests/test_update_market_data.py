"""行情脚本派息事件合并的重复防护测试。

真实事故：同一笔派息被三个数据源写成三条事件——
yahoo 报合计（或港币折算值）、etnet 拆成末期息+特别息（或用申报币种 USD）。
下游结算逐条建账，同一笔钱被记 2–3 遍。这里固化「等值跨源折叠」与
「聚合=分量之和折叠」两条规则，同时保证合法的同源多笔派息不被误删。

运行：python -m unittest discover -s tests -p "test_*.py"
"""

import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "update_market_data.py"
_spec = importlib.util.spec_from_file_location("update_market_data", SCRIPT)
market = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(market)

RATES = {"CNY": 1, "USD": 6.7659, "HKD": 0.863}


def ev(ex_date, amount, currency="HKD", source="yahoo", pay_date="", announce_date=""):
    event = {
        "exDate": ex_date,
        "amountPerShare": amount,
        "currency": currency,
        "source": source,
        "payDate": pay_date,
    }
    if announce_date:
        event["announceDate"] = announce_date
    return event


class SameDividendEventTest(unittest.TestCase):
    def test_cross_currency_same_event_matches_with_rates(self):
        # 京东：etnet 报 0.5 USD，yahoo 报 3.92073 HKD，是同一笔派息
        self.assertTrue(market.same_dividend_event(
            ev("2026-04-08", 3.92073, "HKD"), ev("2026-04-08", 0.5, "USD"), RATES))

    def test_cross_currency_without_rates_stays_conservative(self):
        self.assertFalse(market.same_dividend_event(
            ev("2026-04-08", 3.92073, "HKD"), ev("2026-04-08", 0.5, "USD")))

    def test_cross_currency_different_amounts_do_not_match(self):
        self.assertFalse(market.same_dividend_event(
            ev("2026-04-08", 3.92073, "HKD"), ev("2026-04-08", 0.25, "USD"), RATES))

    def test_same_currency_tolerance_unchanged(self):
        self.assertTrue(market.same_dividend_event(
            ev("2026-05-15", 4.5), ev("2026-05-16", 4.5), RATES))
        self.assertFalse(market.same_dividend_event(
            ev("2026-05-15", 4.5), ev("2026-05-15", 4.0), RATES))


class CollapseDuplicateEventsTest(unittest.TestCase):
    def collapse(self, events, quote_currency="HKD"):
        return market.collapse_duplicate_dividend_events(events, quote_currency, RATES)

    def test_cross_currency_equal_pair_folds_to_quote_currency(self):
        out = self.collapse([
            ev("2026-04-08", 3.92073, "HKD", "yahoo"),
            ev("2026-04-08", 0.5, "USD", "etnet", pay_date="2026-05-08"),
        ])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["currency"], "HKD", "应保留报价币种表示，sourceId 才稳定")
        self.assertEqual(out[0]["payDate"], "2026-05-08", "被折叠一侧的 payDate 必须补进保留侧")

    def test_aggregate_plus_components_folds_to_aggregate(self):
        # 01836：yahoo 合计 0.93 = etnet 末期 0.56 + 特别 0.37
        out = self.collapse([
            ev("2026-05-19", 0.93, "HKD", "yahoo"),
            ev("2026-05-19", 0.56, "HKD", "etnet", pay_date="2026-06-12"),
            ev("2026-05-19", 0.37, "HKD", "etnet", pay_date="2026-06-12"),
        ])
        self.assertEqual(len(out), 1)
        self.assertAlmostEqual(out[0]["amountPerShare"], 0.93)
        self.assertEqual(out[0]["payDate"], "2026-06-12")

    def test_same_source_split_without_aggregate_is_preserved(self):
        # 合法场景：同源末期息+特别息，无合计项 → 两笔都保留
        out = self.collapse([
            ev("2026-05-19", 0.56, "HKD", "etnet"),
            ev("2026-05-19", 0.37, "HKD", "etnet"),
        ])
        self.assertEqual(len(out), 2)

    def test_same_source_aggregate_is_not_folded(self):
        # 聚合折叠只在跨数据源时触发，避免误伤同源真实多笔
        out = self.collapse([
            ev("2026-05-19", 0.93, "HKD", "etnet"),
            ev("2026-05-19", 0.56, "HKD", "etnet"),
            ev("2026-05-19", 0.37, "HKD", "etnet"),
        ])
        self.assertEqual(len(out), 3)

    def test_unrelated_amounts_are_kept(self):
        out = self.collapse([
            ev("2026-05-19", 1.0, "HKD", "yahoo"),
            ev("2026-05-19", 0.3, "HKD", "etnet"),
        ])
        self.assertEqual(len(out), 2)

    def test_cross_source_same_currency_reporting_gap_folds(self):
        # 领展 REIT：etnet 1.5959 vs yahoo 1.550903（差 2.9%），是同一笔分派的申报差异
        out = self.collapse([
            ev("2021-11-22", 1.5959, "HKD", "etnet", pay_date="2021-12-13"),
            ev("2021-11-22", 1.550903, "HKD", "yahoo"),
        ])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["payDate"], "2021-12-13")

    def test_same_source_reporting_gap_is_not_folded(self):
        # 同源两条金额相近 → 数据源刻意列出的两笔，保留
        out = self.collapse([
            ev("2021-11-22", 1.5959, "HKD", "etnet"),
            ev("2021-11-22", 1.55, "HKD", "etnet"),
        ])
        self.assertEqual(len(out), 2)

    def test_different_ex_dates_never_grouped(self):
        out = self.collapse([
            ev("2026-05-19", 0.93, "HKD", "yahoo"),
            ev("2026-08-20", 0.93, "HKD", "etnet"),
        ])
        self.assertEqual(len(out), 2)


class MergeEventListsCrossCurrencyTest(unittest.TestCase):
    def test_announced_cross_currency_fills_metadata_without_representation_churn(self):
        merged = market.merge_dividend_event_lists(
            [ev("2026-04-08", 3.92073, "HKD", "yahoo")],
            [ev("2026-04-08", 0.5, "USD", "etnet", pay_date="2026-05-08", announce_date="2026-03-06")],
            "09618.HK", "HKD", RATES)
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["currency"], "HKD")
        self.assertAlmostEqual(merged[0]["amountPerShare"], 3.92073)
        self.assertEqual(merged[0]["payDate"], "2026-05-08")
        self.assertEqual(merged[0]["announceDate"], "2026-03-06")



class PriceTimeTest(unittest.TestCase):
    """没取到新价格时，不能把旧价格的时间刷新成现在。全程不联网。"""

    OLD = "2026-08-10T01:00:00Z"

    def run_main(self, tencent=None, backup=None, rates=None, previous=None):
        import json
        import tempfile
        from unittest import mock

        def fail(*_args, **_kwargs):
            raise RuntimeError("offline")

        quote = lambda price: {"price": price, "previousClose": price - 1, "dividendPerShareTtm": 1,
                               "dividendSource": "yahoo", "dividendUpdatedAt": self.OLD, "dividends": []}
        before = previous if previous is not None else {
            "updatedAt": self.OLD, "rates": {"CNY": 1, "USD": 7, "HKD": 0.9},
            "quotes": {"600000.SH": quote(10), "600001.SH": quote(20)}}
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "market.json"
            output.write_text(json.dumps(before), encoding="utf-8")
            with mock.patch.multiple(
                market, OUTPUT_PATH=output, load_config=lambda: {"staleDays": 7},
                load_symbol_universe=lambda: ["600000.SH", "600001.SH"],
                fetch_quotes=tencent or fail, fetch_backup_price=backup or (lambda _symbol: {}),
                fetch_yahoo_chart_dividend_events=fail, fetch_rates=rates or fail,
                fetch_announced_dividends=lambda _list: ({}, set())
            ), mock.patch.object(market.time, "sleep"), mock.patch.object(market.yf, "Ticker", side_effect=fail), mock.patch("builtins.print"):
                market.main()
            return json.loads(output.read_text(encoding="utf-8"))

    @staticmethod
    def fresh(symbol, price):
        return {"symbol": symbol, "name": symbol, "market": "CN", "currency": "CNY", "price": price, "previousClose": price - 0.5,
                "priceUpdatedAt": market.utc_now_iso(), "tradedOn": "2026-08-18"}

    def test_all_failed_keeps_old_time(self):
        out = self.run_main()
        self.assertEqual(out["updatedAt"], self.OLD)
        self.assertEqual(out["ratesUpdatedAt"], self.OLD)
        self.assertEqual({q["priceUpdatedAt"] for q in out["quotes"].values()}, {self.OLD})
        self.assertEqual(out["quotes"]["600000.SH"]["price"], 10)

    def test_partial_failure_marks_only_the_old_one(self):
        out = self.run_main(tencent=lambda _list: {"600000.SH": self.fresh("600000.SH", 11)}, rates=lambda: {"CNY": 1, "USD": 7.1, "HKD": 0.91})
        self.assertGreater(out["updatedAt"], self.OLD)
        self.assertGreater(out["ratesUpdatedAt"], self.OLD)
        self.assertEqual(out["updatedAt"], out["quotes"]["600000.SH"]["priceUpdatedAt"])
        self.assertEqual(out["quotes"]["600001.SH"]["priceUpdatedAt"], self.OLD)
        self.assertEqual(out["quotes"]["600001.SH"]["price"], 20)
        self.assertEqual(out["quotes"]["600000.SH"]["tradedOn"], "2026-08-18")

    def test_backup_source_is_tried_before_reusing_old_price(self):
        asked = []

        def backup(symbol):
            asked.append(symbol)
            return {"price": 21, "priceUpdatedAt": market.utc_now_iso(), "tradedOn": "2026-08-18"}

        out = self.run_main(tencent=lambda _list: {"600000.SH": self.fresh("600000.SH", 11)}, backup=backup)
        self.assertEqual(asked, ["600001.SH"], "已经取到的不必再问备用来源")
        self.assertEqual(out["quotes"]["600001.SH"]["price"], 21)
        self.assertGreater(out["quotes"]["600001.SH"]["priceUpdatedAt"], self.OLD)
        self.assertNotIn("previousClose", out["quotes"]["600001.SH"], "新价格不能配旧昨收")

    def test_rates_never_fetched_are_marked(self):
        self.assertEqual(self.run_main(previous={})["ratesUpdatedAt"], "")

    def test_rates_stay_unfetched_until_they_really_arrive(self):
        price = lambda _list: {"600000.SH": self.fresh("600000.SH", 11)}
        first = self.run_main(previous={}, tencent=price)
        second = self.run_main(previous=first, tencent=price)
        self.assertTrue(second["updatedAt"])
        self.assertEqual([first["ratesUpdatedAt"], second["ratesUpdatedAt"]], ["", ""], "股票取到了，不等于汇率也取到了")
        third = self.run_main(previous=second, tencent=price, rates=lambda: {"CNY": 1, "USD": 7.12, "HKD": 0.91})
        self.assertTrue(third["ratesUpdatedAt"])
        self.assertEqual(self.run_main(previous=third, tencent=price)["ratesUpdatedAt"], third["ratesUpdatedAt"])

    def test_trade_date_formats(self):
        for value, want in (("20261225161459", "2026-12-25"), ("2026/12/24 11:59:59", "2026-12-24"), ("2026-12-24 13:00:01", "2026-12-24"), ("", ""), ("abc", "")):
            self.assertEqual(market.parse_trade_date(value), want)

    def test_backup_price_uses_last_two_closes(self):
        from datetime import datetime
        from unittest import mock
        closes = {datetime(2026, 8, 14): 9.5, datetime(2026, 8, 17): 9.8, datetime(2026, 8, 18): float("nan")}
        with mock.patch.object(market.yf, "Ticker") as ticker:
            ticker.return_value.history.return_value = {"Close": closes}
            got = market.fetch_backup_price("600000.SH")
        self.assertEqual((got["price"], got["previousClose"], got["tradedOn"]), (9.8, 9.5, "2026-08-17"))


if __name__ == "__main__":
    unittest.main()


class NormalizeSymbolTest(unittest.TestCase):
    """与 src/utils.js normalizeSymbol 保持同一归市规则（转债修复后）。"""

    def test_sh_convertible_bonds(self):
        for code in ("110043", "113050", "118000"):
            self.assertEqual(market.normalize_symbol(code), f"{code}.SH")

    def test_sz_convertible_bonds(self):
        for code in ("123123", "127045", "128100"):
            self.assertEqual(market.normalize_symbol(code), f"{code}.SZ")

    def test_explicit_suffix_not_overwritten(self):
        self.assertEqual(market.normalize_symbol("110043.SH"), "110043.SH")
        self.assertEqual(market.normalize_symbol("123123.sz"), "123123.SZ")

    def test_existing_mappings_unchanged(self):
        self.assertEqual(market.normalize_symbol("600519"), "600519.SH")
        self.assertEqual(market.normalize_symbol("000651"), "000651.SZ")
        self.assertEqual(market.normalize_symbol("510300"), "510300.SH")
        self.assertEqual(market.normalize_symbol("300750"), "300750.SZ")
        self.assertEqual(market.normalize_symbol("00700"), "00700.HK")
