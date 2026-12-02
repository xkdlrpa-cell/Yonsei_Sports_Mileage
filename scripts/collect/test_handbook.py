"""네트워크 없이 도는 단위 테스트: python3 -m unittest discover -s scripts/collect -p 'test_*.py'"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from handbook_client import CourseKey, StopCollecting, build_form, check_response  # noqa: E402
from probe_handbook import mileage_column_snippets, summarize_rank_rows, term_sequence  # noqa: E402


class BuildFormTest(unittest.TestCase):
    def test_data_map_shape(self):
        form = build_form({"syy": 2026, "smtDivCd": "20", "x": None})
        self.assertEqual(form["@d1#syy"], "2026")
        self.assertEqual(form["@d1#x"], "")
        self.assertEqual(form["@d#"], "@d1#")
        self.assertEqual(form["@d1#"], "dmCond")
        self.assertEqual(form["@d1#tp"], "dm")
        self.assertIn("_menuId", form)


class CheckResponseTest(unittest.TestCase):
    def test_failure_raises(self):
        with self.assertRaises(StopCollecting):
            check_response({"_METADATA_": {"success": False, "msg": "decodeUI"}})

    def test_non_dict_raises(self):
        with self.assertRaises(StopCollecting):
            check_response([1, 2])

    def test_success_passes(self):
        self.assertEqual(check_response({"dsX": []}), {"dsX": []})


class CourseKeyTest(unittest.TestCase):
    def test_parse(self):
        k = CourseKey.parse(" spo1001-01-00 ")
        self.assertEqual((k.subjtnb, k.section, k.lab, k.code), ("SPO1001", "01", "00", "SPO1001-01-00"))

    def test_bad(self):
        with self.assertRaises(ValueError):
            CourseKey.parse("SPO1001-01")


class TermSequenceTest(unittest.TestCase):
    def test_regular_terms_only(self):
        self.assertEqual(
            term_sequence(2027, "10", 4), [("2027", "10"), ("2026", "20"), ("2026", "10"), ("2025", "20")]
        )

    def test_season_start_falls_back_to_first(self):
        self.assertEqual(term_sequence(2026, "11", 1), [("2026", "10")])


class RankSummaryTest(unittest.TestCase):
    def test_only_aggregates(self):
        rows = [{"mlgRank": "1", "mlgVal": "36", "hy": "3"}, {"mlgRank": "2", "mlgVal": "20", "hy": "2"}]
        s = summarize_rank_rows(rows)
        self.assertEqual((s["rows"], s["mlgVal_min"], s["mlgVal_max"]), (2, 20, 36))
        self.assertNotIn("36", str(s["fields"]))


class SnippetTest(unittest.TestCase):
    def test_finds_header(self):
        js = 'aaa{constraint:{rowIndex:1,colIndex:10,rowSpan:1},configurator:function(az){az.text="마일"}}bbb'
        snippets = mileage_column_snippets(js, width=40)
        self.assertTrue(any("마일" in s for s in snippets))


if __name__ == "__main__":
    unittest.main()
