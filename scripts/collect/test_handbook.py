"""네트워크 없이 도는 단위 테스트: python3 -m unittest discover -s scripts/collect -p 'test_*.py'"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import tempfile
from unittest import mock

import probe_handbook  # noqa: E402
from handbook_client import CourseKey, HandbookClient, Rejected, StopCollecting, build_form, check_response  # noqa: E402
from probe_handbook import mileage_column_snippets, robots_blocks, term_sequence, to_csv_row  # noqa: E402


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


class RobotsTest(unittest.TestCase):
    def test_blocks_only_star_rules_that_match(self):
        txt = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /sch/\nDisallow:\n"
        self.assertEqual(robots_blocks(txt, ["/sch/a.do", "/ui/x.js"]), ["/sch/ → /sch/a.do"])

    def test_multiple_agents_share_group(self):
        txt = "User-agent: *\nUser-agent: foo\nDisallow: /sch/\n"
        self.assertEqual(robots_blocks(txt, ["/sch/a.do"]), ["/sch/ → /sch/a.do"])

    def test_empty_disallow_allows_all(self):
        self.assertEqual(robots_blocks("User-agent: *\nDisallow:\n", ["/sch/a.do"]), [])


class CsvRowTest(unittest.TestCase):
    def test_matches_site_columns(self):
        row = to_csv_row(CourseKey.parse("SPO1-01-00"), "2026", "20", {"atnlcPercpCnt": 40, "cnt": 55, "minMlg": None, "mjrprPercpCnt": "15(Y)"})
        self.assertEqual(
            list(row),
            ["course", "section", "syy", "smtDivCd", "capacity", "applicants", "majorQuota", "maxBid", "minMlg", "avgMlg", "maxMlg", "majorQuotaFlag"],
        )
        self.assertEqual((row["majorQuota"], row["majorQuotaFlag"]), ("15", "Y"))
        self.assertEqual((row["course"], row["section"], row["capacity"], row["minMlg"]), ("SPO1", "01", 40, ""))


class _Resp:
    def __init__(self, status=200, payload=None, text="", ctype="text/html"):
        self.status_code, self._payload, self.text, self.headers = status, payload, text, {"Content-Type": ctype}

    def json(self):
        if self._payload is None:
            raise ValueError("no json")
        return self._payload


class ControlFlowTest(unittest.TestCase):
    """HTTP 429 같은 상태 오류는 어떤 단계에서도 잡히지 않고 전체를 멈춰야 한다."""

    def _run(self, post_impl, argv):
        session = mock.Mock()
        session.get.return_value = _Resp(404, text="<html>")
        session.post.side_effect = post_impl
        with tempfile.TemporaryDirectory() as d, mock.patch.object(HandbookClient, "_http", return_value=session), \
                mock.patch("time.sleep"):
            probe_handbook.main([*argv, "--out", d, "--delay", "0"])
        return [c.args[0].rsplit("/", 1)[-1] for c in session.post.call_args_list]

    def test_429_on_course_search_stops_everything(self):
        def post(url, data, timeout):
            if url.endswith("findSlesYySmtScheList.do"):
                return _Resp(payload={"dmSyySmt": {"syy": "2026", "smtDivCd": "20"}})
            if url.endswith("findSchSlesHandbList.do"):
                name = data["@d1#dsNm"]
                if name == "dsUnivCd":
                    return _Resp(payload={name: [{"deptCd": "U1", "deptNm": "교육과학대학"}]})
                return _Resp(payload={name: [{"deptCd": "D1", "deptNm": "스포츠응용산업학과", "sysinstDivCd": "H1"}]})
            if url.endswith("findAtnlcHandbList.do"):
                return _Resp(429)
            raise AssertionError(f"멈췄어야 하는데 요청함: {url}")

        called = self._run(post, ["--terms-back", "1"])
        self.assertEqual(called[-1], "findAtnlcHandbList.do")

    def test_rejected_course_search_continues_with_codes_and_no_rank_call(self):
        def post(url, data, timeout):
            if url.endswith("findSlesYySmtScheList.do"):
                return _Resp(payload={"dmSyySmt": {"syy": "2026", "smtDivCd": "20"}})
            if url.endswith("findMlgSyySmtDivCdList.do"):
                return _Resp(payload={"dsSyySmtDivCd": [{"syy": "2026", "smtDivCd": "10"}]})
            if url.endswith("findMlgAppcsResltList.do"):
                return _Resp(payload={"dsSles251": [{"atnlcPercpCnt": 40, "cnt": 50}]})
            raise AssertionError(f"예상 밖 요청: {url}")

        called = self._run(post, ["--codes", "SPO1-01-00", "--sysinst", "H1"])
        self.assertEqual(called, ["findSlesYySmtScheList.do", "findMlgSyySmtDivCdList.do", "findMlgAppcsResltList.do"])

    def test_rejected_is_a_stop(self):
        self.assertTrue(issubclass(Rejected, StopCollecting))


class SnippetTest(unittest.TestCase):
    def test_finds_header(self):
        js = 'aaa{constraint:{rowIndex:1,colIndex:10,rowSpan:1},configurator:function(az){az.text="마일"}}bbb'
        snippets = mileage_column_snippets(js, width=40)
        self.assertTrue(any("마일" in s for s in snippets))


if __name__ == "__main__":
    unittest.main()
