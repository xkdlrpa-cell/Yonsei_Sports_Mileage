"""네트워크 없이 도는 단위 테스트: python3 -m unittest discover -s scripts/collect -p 'test_*.py'"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import tempfile
from unittest import mock

import probe_handbook  # noqa: E402
from handbook_client import CourseKey, HandbookClient, Rejected, StopCollecting, build_form, check_response  # noqa: E402
from probe_handbook import aggregate_rank, mileage_column_snippets, robots_blocks, term_sequence, to_csv_row  # noqa: E402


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


class AggregateRankTest(unittest.TestCase):
    def test_cutoff_and_status(self):
        rows = [
            {"mlgRank": "1", "mlgVal": "36", "mlgAppcsPrcesDivNm": "A"},
            {"mlgRank": "2", "mlgVal": "12", "mlgAppcsPrcesDivNm": "A"},
            {"mlgRank": "3", "mlgVal": "12", "mlgAppcsPrcesDivNm": "B"},
            {"mlgRank": "0", "mlgVal": "1", "mlgAppcsPrcesDivNm": "B"},
        ]
        a = aggregate_rank(rows, "2")
        self.assertEqual((a["rankCutoffMlg"], a["tiesAtCutoff"], a["rankZero"]), (12, 2, 1))
        self.assertEqual((a["admittedCount"], a["cutoffMlg"]), (0, None))  # 'Y' 없음
        self.assertEqual(a["status"]["A"], {"count": 2, "minMlg": None, "maxMlg": None})  # 3명 미만은 값 숨김
        self.assertEqual(a["personalFieldsSeen"], [])

    def test_admitted_cutoff(self):
        rows = [{"mlgRank": str(i), "mlgVal": v, "mlgAppcsPrcesDivNm": f} for i, (v, f) in enumerate([("30", "Y"), ("6", "Y"), ("6", ""), ("1", "")], 1)]
        self.assertEqual(aggregate_rank(rows, "2")["cutoffMlg"], 6)
        self.assertIsNone(aggregate_rank(rows[:2], "5")["cutoffMlg"])  # 미달
        self.assertIsNone(aggregate_rank(rows, "2", applicants="2")["cutoffMlg"])  # cnt 기준 미달이면 커트라인 없음

    def test_ties_and_major_split(self):
        # 정원 4, 신청 7. 확정자 최저 6, 6을 쓴 사람 3명 중 1명만 확정. 전공 확정 3명, 비전공 1명
        data = [("30", "Y", "Y(Y)"), ("20", "Y", "Y(N)"), ("10", "Y", "Y(Y)"), ("6", "Y", "N"), ("6", "", "Y(Y)"), ("6", "", "N"), ("1", "", "N")]
        rows = [{"mlgRank": str(i), "mlgVal": v, "mlgAppcsPrcesDivNm": f, "mjsbjYn": m} for i, (v, f, m) in enumerate(data, 1)]
        a = aggregate_rank(rows, "4", applicants="7")
        self.assertEqual((a["cutoffMlg"], a["tiedAtCutoff"], a["tiedAdmitted"]), (6, 3, 1))
        # 비전공 확정이 1명이라 둘 다 숨김(전공 최저만 남기면 전체 최저 6과 비교해 비전공 1명의 값이 드러남)
        self.assertEqual((a["majorAdmitted"], a["majorCutoffMlg"], a["otherAdmitted"], a["otherCutoffMlg"]), (3, None, 1, None))
        rows2 = rows + [{"mlgRank": "8", "mlgVal": "8", "mlgAppcsPrcesDivNm": "Y", "mjsbjYn": "N"}, {"mlgRank": "9", "mlgVal": "9", "mlgAppcsPrcesDivNm": "Y", "mjsbjYn": "N"}]
        b = aggregate_rank(rows2, "6", applicants="9")
        self.assertEqual((b["majorCutoffMlg"], b["otherCutoffMlg"]), (10, 6))

    def test_priority_excluded_from_cutoff(self):
        # 정원 2, 신청 4. 우선대상자(비고 '*')가 4로 확정, 경쟁 확정자는 30·20 → 확정자 최저는 20
        data = [("30", "Y", ""), ("20", "Y", ""), ("4", "Y", "*"), ("10", "", "")]
        rows = [{"mlgRank": str(i), "mlgVal": v, "mlgAppcsPrcesDivNm": f, "remrk": rm} for i, (v, f, rm) in enumerate(data, 1)]
        a = aggregate_rank(rows, "2", applicants="4")
        self.assertEqual((a["admittedCount"], a["priorityAdmitted"], a["cutoffMlg"]), (3, 1, 20))
        self.assertEqual((a["tiedAtCutoff"], a["tiedAdmitted"]), (1, 1))

    def test_admitted_count_includes_rows_without_value(self):
        rows = [{"mlgRank": "1", "mlgVal": "", "mlgAppcsPrcesDivNm": "Y"}, {"mlgRank": "2", "mlgVal": "3", "mlgAppcsPrcesDivNm": "Y"}]
        self.assertEqual(aggregate_rank(rows, "5", applicants="2")["admittedCount"], 2)

    def test_undersubscribed_has_no_tie_or_split_min(self):
        rows = [{"mlgRank": str(i), "mlgVal": "1", "mlgAppcsPrcesDivNm": "Y", "mjsbjYn": "Y(Y)"} for i in range(1, 5)]
        a = aggregate_rank(rows, "10", applicants="4")
        self.assertEqual((a["tiedAtCutoff"], a["tiedAdmitted"], a["majorAdmitted"], a["majorCutoffMlg"]), (None, None, 4, None))

    def test_small_status_hides_values(self):
        a = aggregate_rank([{"mlgRank": "1", "mlgVal": "29", "mlgAppcsPrcesDivNm": ""}], "5")
        self.assertEqual(a["status"]["(없음)"], {"count": 1, "minMlg": None, "maxMlg": None})

    def test_undersubscribed_has_no_cutoff(self):
        self.assertIsNone(aggregate_rank([{"mlgRank": "1", "mlgVal": "3"}], "10")["rankCutoffMlg"])

    def test_flags_personal_fields(self):
        self.assertEqual(aggregate_rank([{"stuno": "x", "mlgRank": "1", "mlgVal": "3"}], "1")["personalFieldsSeen"], ["stuno"])


class CsvRowTest(unittest.TestCase):
    def test_matches_site_columns(self):
        row = to_csv_row(CourseKey.parse("SPO1-01-00"), "2026", "20", {"atnlcPercpCnt": 40, "cnt": 55, "minMlg": None, "mjrprPercpCnt": "15(Y)"})
        self.assertEqual(
            list(row),
            ["course", "section", "syy", "smtDivCd", "capacity", "applicants", "majorQuota", "maxBid", "minMlg", "avgMlg", "maxMlg", "majorQuotaFlag", "cutoffMlg"],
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

    def test_with_rank_saves_only_aggregates(self):
        rank_rows = [
            {"mlgRank": str(i), "mlgVal": str(v), "hy": "3", "mlgAppcsPrcesDivNm": "Y" if i <= 2 else ""}
            for i, v in enumerate([30, 20, 20, 5], start=1)
        ]

        def post(url, data, timeout):
            if url.endswith("findSlesYySmtScheList.do"):
                return _Resp(payload={"dmSyySmt": {"syy": "2026", "smtDivCd": "20"}})
            if url.endswith("findMlgSyySmtDivCdList.do"):
                return _Resp(payload={"dsSyySmtDivCd": [{"syy": "2026", "smtDivCd": "20"}]})
            if url.endswith("findMlgAppcsResltList.do"):
                return _Resp(payload={"dsSles251": [{"atnlcPercpCnt": "2", "cnt": "4"}]})
            if url.endswith("findMlgRankResltList.do"):
                return _Resp(payload={"dsSles440": rank_rows})
            raise AssertionError(url)

        session = mock.Mock()
        session.get.return_value = _Resp(404, text="<html>")
        session.post.side_effect = post
        with tempfile.TemporaryDirectory() as d, mock.patch.object(HandbookClient, "_http", return_value=session), \
                mock.patch("time.sleep"):
            probe_handbook.main(["--codes", "SLS1-01-00", "--sysinst", "H1", "--with-rank", "--out", d, "--delay", "0"])
            run = next(Path(d).iterdir())
            raw_names = [p.name for p in (run / "raw").iterdir()]
            self.assertFalse(any("rank" in n for n in raw_names), raw_names)
            cut = (run / "cutoffs.csv").read_text(encoding="utf-8-sig")
            self.assertIn("SLS1,01,2026,20,2,4,2,20,20,2", cut)  # applicants = cnt(4)
            self.assertNotIn('"mlgRank"', cut)
            mileage = (run / "mileage_results.csv").read_text(encoding="utf-8-sig").splitlines()
            self.assertTrue(mileage[1].endswith(",20,"), mileage)  # cutoffMlg 20, majorQuotaFlag 빈 값

    def test_rejected_is_a_stop(self):
        self.assertTrue(issubclass(Rejected, StopCollecting))


class CatalogParseTest(unittest.TestCase):
    def test_parse_grid_row(self):
        from build_catalog import parse_row

        cells = "5\t2026-2학기\t신촌\t교육과학대학 스포츠응용산업전공\t2\t전선\t학기\tSLS2002-01-00\t\t\t\t\t1\tUT세미나(x)\t\t교수\t목4\t체207\t\t대면강의\tP/NP\tN".split("\t")
        r = parse_row(cells)
        self.assertEqual(
            (r["syy"], r["smtDivCd"], r["course"], r["section"], r["grade"], r["type"], r["credits"], r["name"], r["evaluation"], r["delivery"]),
            ("2026", "20", "SLS2002", "01", "2", "전선", "1", "UT세미나(x)", "P/NP", "대면강의"),
        )
        self.assertNotIn("교수", r.values())


class SnippetTest(unittest.TestCase):
    def test_finds_header(self):
        js = 'aaa{constraint:{rowIndex:1,colIndex:10,rowSpan:1},configurator:function(az){az.text="마일"}}bbb'
        snippets = mileage_column_snippets(js, width=40)
        self.assertTrue(any("마일" in s for s in snippets))


class DoneKeyTest(unittest.TestCase):
    def test_new_term_invalidates_done(self):
        import tempfile

        import collect_cutoffs

        with tempfile.TemporaryDirectory() as d:
            cat = Path(d) / "c.csv"
            cat.write_text("syy,smtDivCd,course,section,lab\n2026,20,A,01,00\n2026,10,A,01,00\n", encoding="utf-8")
            old = collect_cutoffs.done_key("A-01-00", collect_cutoffs.latest_term(cat))
            self.assertEqual(old, "A-01-00@2026-20")
            cat.write_text(cat.read_text(encoding="utf-8") + "2027,10,A,01,00\n", encoding="utf-8")
            self.assertNotEqual(collect_cutoffs.done_key("A-01-00", collect_cutoffs.latest_term(cat)), old)


class PublicRowTest(unittest.TestCase):
    def test_small_applicants_blanked(self):
        from probe_handbook import public_row

        base = {"minMlg": "1", "avgMlg": "3.67", "maxMlg": "6", "cutoffMlg": "2"}
        self.assertEqual([public_row({**base, "applicants": n})[k] for n in ("1", "2") for k in base], [""] * 8)
        three = public_row({**base, "applicants": "3"})
        self.assertEqual((three["minMlg"], three["avgMlg"], three["maxMlg"], three["cutoffMlg"]), ("1", "", "6", ""))
        self.assertEqual(public_row({**base, "applicants": "4"})["avgMlg"], "")  # 확정자 최저가 있으면 평균으로 남은 한 명 역산
        self.assertEqual(public_row({**base, "cutoffMlg": "", "applicants": "4"})["avgMlg"], "3.67")
        self.assertEqual(public_row({**base, "applicants": "5"}), {**base, "applicants": "5"})


class RankStatsScriptTest(unittest.TestCase):
    def test_row_keeps_only_aggregates(self):
        import collect_rank_stats

        rows = [{"mlgRank": "1", "mlgVal": "9", "mlgAppcsPrcesDivNm": "Y", "mjsbjYn": "N", "hy": "4", "remrk": "*"}]
        out = collect_rank_stats.stats_row(("A", "01", "2026", "20"), aggregate_rank(rows, "1", "1"), "2026-12-02")
        self.assertEqual(list(out), collect_rank_stats.FIELDS)
        self.assertNotIn("9", [str(v) for k, v in out.items() if k not in ("rankRows", "admittedCount")])


class RestrictionTest(unittest.TestCase):
    def test_from_remark_only(self):
        import build_catalog
        base = {"course": "SLS1", "section": "01", "syy": "2026", "smtDivCd": "20"}
        rows = [
            {**base, "remark": "운동부 학생 대상"},
            {**base, "section": "02", "remark": "체육교육학과, 스포츠응용산업학과 대상(타과 학부생 수강불가)"},
            {**base, "section": "03", "remark": "사회혁신"},
            {**base, "section": "04", "remark": ""},
        ]
        got = build_catalog.restriction_rows(rows)
        self.assertEqual([(r["section"], r["kind"]) for r in got], [("01", "athlete"), ("02", "major-only")])
        self.assertTrue(got[0]["source"].startswith("수강편람 기타유의사항 2026-2"))

    def test_compound_remark_keeps_both_and_is_unverified(self):
        import build_catalog
        base = {"course": "SLS3204", "section": "01", "syy": "2026", "smtDivCd": "10"}
        got = build_catalog.restriction_rows([{**base, "remark": "운동부 학생 대상, 체육교육학과, 스포츠응용산업학과 대상(타과 학부생 수강불가)"}])
        self.assertEqual(sorted(r["kind"] for r in got), ["major-only", "unverified"])
        # 운동부만 적히고 '타학과 학생 수강 불가'가 붙은 문구는 운동부 전용 하나
        got2 = build_catalog.restriction_rows([{**base, "remark": "운동부 학생 대상 (일반 및 타학과 학생 수강 불가)"}])
        self.assertEqual([r["kind"] for r in got2], ["athlete"])

    def test_manual_row_resolves_unverified(self):
        import csv as _csv
        import build_catalog
        base = {"course": "SLS3204", "section": "01", "syy": "2026", "smtDivCd": "10", "remark": "운동부 학생 대상, 체육교육학과, 스포츠응용산업학과 대상(타과 학부생 수강불가)"}
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            build_catalog.write_restrictions([base], out)
            kinds = sorted(r["kind"] for r in _csv.DictReader((out / "restrictions.csv").open(encoding="utf-8")))
            self.assertEqual(kinds, ["major-only", "unverified"])
            (out / "restrictions_manual.csv").write_text(
                "course,section,syy,smtDivCd,kind,label,source\nSLS3204,01,2026,10,athlete,운동부 전용,학과 사무실 확인 2026-12-10\n", encoding="utf-8")
            build_catalog.write_restrictions([base], out)
            kinds = sorted(r["kind"] for r in _csv.DictReader((out / "restrictions.csv").open(encoding="utf-8")))
            self.assertEqual(kinds, ["athlete", "major-only"])
            self.assertFalse((out / "restrictions.csv.partial").exists())

    def test_list_json_overrides_grid(self):
        import build_catalog, json as _json
        with tempfile.TemporaryDirectory() as d:
            raw = Path(d)
            (raw / "list-2026-2학기.json").write_text(_json.dumps({"ds": [
                {"subjtnbCorsePrcts": "SLS1-01-00", "atntnMattrDesc": "운동부 학생 대상", "rmvlcYn": "0", "rcognHrs": 2},
                {"subjtnbCorsePrcts": "SLS1-02-00", "atntnMattrDesc": None, "rmvlcYn": "1", "rcognHrs": None},
            ]}), encoding="utf-8")
            got = build_catalog.list_fields(raw, "2026", "2학기")
        self.assertEqual(got["SLS1-01-00"], {"remark": "운동부 학생 대상", "cancelled": "", "hours": "2"})
        self.assertEqual(got["SLS1-02-00"], {"remark": "", "cancelled": "Y", "hours": ""})


class OnlyTermTest(unittest.TestCase):
    def test_codes_and_done_only_with_results(self):
        import collect_cutoffs
        with tempfile.TemporaryDirectory() as d:
            cat = Path(d) / "cat.csv"
            cat.write_text("syy,smtDivCd,course,section,lab\n2026,10,SLS1,01,00\n2026,20,SLS2,01,00\n", encoding="utf-8")
            self.assertEqual(collect_cutoffs.section_codes(cat, "2026-20"), ["SLS2-01-00"])
            self.assertEqual(len(collect_cutoffs.section_codes(cat)), 2)
            run = Path(d) / "run"; run.mkdir()
            (run / "mileage_results.csv").write_text("course,section,syy,smtDivCd\nSLS2,01,2026,20\nSLS3,01,2025,20\n", encoding="utf-8")
            self.assertEqual(collect_cutoffs.sections_with_results([run], "2026-20"), {"SLS2-01"})


class UpdateTermTest(unittest.TestCase):
    def test_default_term_by_month(self):
        import update_term
        from datetime import date
        self.assertEqual(update_term.default_term(date(2027, 1, 26)), "2027-1")
        self.assertEqual(update_term.default_term(date(2027, 9, 20)), "2027-2")

    def test_steps(self):
        import update_term
        only = update_term.steps("2027-1", catalog_only=True)
        self.assertEqual(len(only), 2)
        self.assertEqual(only[0][-3:], ["2027", "1학기", "data/catalog/raw"])
        full = update_term.steps("2027-2", catalog_only=False)
        self.assertIn("--only-term", full[2]); self.assertEqual(full[2][-1], "2027-20")
        self.assertEqual(only[1][-1], "2027-1학기")
        self.assertEqual(full[3][-3:], ["since", "--since", "2027-20"])


class BuildCatalogMergeTest(unittest.TestCase):
    def test_cancelled_and_remark(self):
        import build_catalog
        base = ["1", "2026-1학기", "신촌", "교육과학대학 스포츠응용산업전공", "2", "전선", "학기", "SLS2124-01-00", "", "", "", "", "1", "레크리에이션실습"]
        tail = ["(화2,3)", "(스포츠(다목적실3))", "", "대면강의", "절대평가", "N"]
        r = build_catalog.parse_row(base + ["폐강", ""] + tail)
        self.assertEqual((r["cancelled"], r["remark"]), ("Y", ""))
        r2 = build_catalog.parse_row(base + ["", "교수"] + tail[:-1] + ["N", "타과 학부생 수강불가"])
        self.assertEqual((r2["cancelled"], r2["remark"]), ("", "타과 학부생 수강불가"))

    def test_keeps_other_terms(self):
        import csv as _csv
        import build_catalog
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "cat.csv"
            with out.open("w", newline="", encoding="utf-8") as f:
                w = _csv.DictWriter(f, fieldnames=build_catalog.FIELDS); w.writeheader()
                base = dict.fromkeys(build_catalog.FIELDS, "")
                w.writerow({**base, "syy": "2026", "smtDivCd": "10", "course": "SLS1101", "section": "01", "lab": "00"})
                w.writerow({**base, "syy": "2026", "smtDivCd": "20", "course": "SLS9999", "section": "01", "lab": "00"})
            raw = Path(d) / "raw"; raw.mkdir()
            row = ["", "2026-2학기", "", "", "2", "전선", "SLS1102-01-00", "1", "배구", "절대평가", "대면강의"]
            (raw / "rows-2026-2.txt").write_text("\t".join(row) + "\n", encoding="utf-8")
            (raw / "list-2026-2.json").write_text('{"ds": [{"subjtnbCorsePrcts": "SLS1102-01-00", "atntnMattrDesc": "", "rmvlcYn": "0"}]}', encoding="utf-8")
            build_catalog.main(str(raw), str(out))
            got = [(r["syy"], r["smtDivCd"], r["course"]) for r in _csv.DictReader(out.open(encoding="utf-8"))]
        # 2026-1 은 남고, 2026-2 는 새로 받은 것으로 바뀐다
        self.assertEqual(got, [("2026", "10", "SLS1101"), ("2026", "20", "SLS1102")])


class BuildCatalogGuardTest2(unittest.TestCase):
    def test_bad_manual_keeps_both_files(self):
        import csv as _csv
        import build_catalog
        with tempfile.TemporaryDirectory() as d:
            raw, out = BuildCatalogGuardTest()._setup(d)
            (raw / "list-2026-2학기.json").write_text('{"ds": [{"subjtnbCorsePrcts": "SLS1102-01-00", "atntnMattrDesc": "", "rmvlcYn": "0"}]}', encoding="utf-8")
            (raw / "rows-2026-2.txt").rename(raw / "rows-2026-2학기.txt")
            (raw / "rows-2025-1학기.txt").write_text("stale\n", encoding="utf-8")  # 예전 원본(목록 응답 없음)
            (out.parent / "restrictions_manual.csv").write_text("course,section,syy,smtDivCd,kind,label,source\nSLS1,,,,athlete,,\n", encoding="utf-8")
            before = out.read_text(encoding="utf-8")
            with self.assertRaises(build_catalog.BuildError):
                build_catalog.main(str(raw), str(out), "2026-2학기")
            self.assertEqual(out.read_text(encoding="utf-8"), before)
            # 수동 파일을 고치면 방금 받은 학기만 읽고 통과(예전 원본은 건드리지 않음)
            (out.parent / "restrictions_manual.csv").unlink()
            build_catalog.main(str(raw), str(out), "2026-2학기")
            self.assertTrue((out.parent / "restrictions.csv").exists())


class BuildCatalogGuardTest(unittest.TestCase):
    """목록 응답(list-*.json)이 없거나 맞지 않으면 기존 CSV를 바꾸지 않고 멈춘다"""

    def _setup(self, d):
        import csv as _csv
        import build_catalog
        out = Path(d) / "cat.csv"
        with out.open("w", newline="", encoding="utf-8") as f:
            w = _csv.DictWriter(f, fieldnames=build_catalog.FIELDS); w.writeheader()
            w.writerow({**dict.fromkeys(build_catalog.FIELDS, ""), "syy": "2026", "smtDivCd": "10", "course": "SLS1101", "section": "01", "lab": "00"})
        raw = Path(d) / "raw"; raw.mkdir()
        row = ["", "2026-2학기", "", "", "2", "전선", "SLS1102-01-00", "1", "배구", "절대평가", "대면강의"]
        (raw / "rows-2026-2.txt").write_text("\t".join(row) + "\n", encoding="utf-8")
        return raw, out

    def test_missing_list_json(self):
        import build_catalog
        with tempfile.TemporaryDirectory() as d:
            raw, out = self._setup(d)
            before = out.read_text(encoding="utf-8")
            with self.assertRaises(build_catalog.BuildError):
                build_catalog.main(str(raw), str(out))
            self.assertEqual(out.read_text(encoding="utf-8"), before)
            self.assertFalse((out.parent / "restrictions.csv").exists())

    def test_unmatched_section(self):
        import build_catalog
        with tempfile.TemporaryDirectory() as d:
            raw, out = self._setup(d)
            (raw / "list-2026-2.json").write_text('{"ds": [{"subjtnbCorsePrcts": "SLS9999-01-00", "atntnMattrDesc": "", "rmvlcYn": "0"}]}', encoding="utf-8")
            before = out.read_text(encoding="utf-8")
            with self.assertRaisesRegex(build_catalog.BuildError, "1/1"):
                build_catalog.main(str(raw), str(out))
            self.assertEqual(out.read_text(encoding="utf-8"), before)

    def test_bad_shape(self):
        import build_catalog
        with tempfile.TemporaryDirectory() as d:
            raw, out = self._setup(d)
            (raw / "list-2026-2.json").write_text('{"msg": "error"}', encoding="utf-8")
            with self.assertRaises(build_catalog.BuildError):
                build_catalog.main(str(raw), str(out))


class KindReviewTest(unittest.TestCase):
    def test_rooms_keep_inner_parens(self):
        import kind_review
        self.assertEqual(kind_review.rooms_of({"lecrmNm": "(수영장(신촌))/(체207)"}), ["수영장(신촌)", "체207"])
        self.assertEqual(kind_review.rooms_of({"lecrmNm": "(테니스장(클레이코트)_)"}), ["테니스장(클레이코트)"])
        self.assertEqual(kind_review.rooms_of({"lecrmNm": None}), [])

    def test_suggest_only_when_both_signals_agree(self):
        from collections import Counter
        import kind_review
        fac, cls = Counter({"수영장(신촌)": 3}), Counter({"체207": 2})
        self.assertEqual(kind_review.suggest(1, [2], fac, Counter())[0], "실기")
        self.assertEqual(kind_review.suggest(3, [3], Counter(), cls)[0], "이론")
        self.assertEqual(kind_review.suggest(1, [2], fac, cls)[0], "확인 필요")
        self.assertEqual(kind_review.suggest(1, [2], Counter(), cls)[0], "확인 필요")
        self.assertEqual(kind_review.suggest(3, [], Counter(), cls)[0], "확인 필요")


if __name__ == "__main__":
    unittest.main()

