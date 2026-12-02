"""수강편람 탐색 스크립트(초안).

확인하려는 것
  Q1. 과목 목록의 "마일" 열에 실제로 무엇이 들어 있는가(값인가, 마일리지 결과를 여는 버튼인가).
  Q2. 과거 학기도 조회되는가(학과 목록, 과목 목록, 마일리지 결과 각각).

실행(맥, nba_env 등 requests가 있는 환경):
  python scripts/collect/probe_handbook.py
  python scripts/collect/probe_handbook.py --codes SPO1001-01-00 SPO2003-01-00   # 학정번호를 직접 줄 때

결과
  data/probe/<시각>/report.md        사람이 읽는 요약
  data/probe/<시각>/mileage_results.csv  학기별 마일리지 결과(과목·분반 단위 집계값만)
  data/probe/<시각>/raw/*.json       원본 응답(개인 순위 행은 저장하지 않음)
data/ 아래는 .gitignore에 들어 있어 커밋되지 않는다.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from handbook_client import (  # noqa: E402
    BASE_URL,
    SEMESTER_NAMES,
    CourseKey,
    HandbookClient,
    StopCollecting,
)

DEPT_KEYWORD = "스포츠응용"
RESULT_FIELDS = [
    "atnlcPercpCnt",
    "cnt",
    "mjrprPercpCnt",
    "sy1PercpCnt",
    "sy2PercpCnt",
    "sy3PercpCnt",
    "sy4PercpCnt",
    "excstPosblYn",
    "usePosblMaxMlgVal",
    "minMlg",
    "maxMlg",
    "avgMlg",
]


def term_sequence(start_syy: int, start_smt: str, count: int) -> list[tuple[str, str]]:
    """정규학기(10, 20)만 최근부터 거슬러 올라간 목록."""
    out: list[tuple[str, str]] = []
    syy, smt = start_syy, start_smt if start_smt in ("10", "20") else "10"
    for _ in range(count):
        out.append((str(syy), smt))
        if smt == "20":
            smt = "10"
        else:
            smt, syy = "20", syy - 1
    return out


def summarize_rank_rows(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """개인 단위 순위 행은 저장하지 않고 집계만 남긴다."""
    values = [int(r["mlgVal"]) for r in rows if str(r.get("mlgVal", "")).lstrip("-").isdigit()]
    return {
        "rows": len(rows),
        "fields": sorted({k for r in rows for k in r.keys()}),
        "mlgVal_min": min(values) if values else None,
        "mlgVal_max": max(values) if values else None,
    }


PAGE_SCRIPT = "/ui/contents/sch/sles/slessy/slessy0180.clx.js"


def mileage_column_snippets(js: str, width: int = 400) -> list[str]:
    """페이지 스크립트에서 '마일' 글자와 colIndex:10 칸(마일 열 위치) 주변 코드를 잘라 온다."""
    out: list[str] = []
    for needle in ('"마일"', "colIndex:10,", "Mlg", "mlg"):
        start = 0
        while (i := js.find(needle, start)) != -1 and len(out) < 20:
            out.append(f"[{needle}] " + js[max(0, i - width // 2) : i + width // 2])
            start = i + len(needle)
    return out


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="수강편람 '마일' 열과 과거 학기 조회 여부 탐색")
    ap.add_argument("--codes", nargs="*", default=[], help="학정번호-분반-실습 (예: SPO1001-01-00)")
    ap.add_argument("--sysinst", default=None, help="과정 구분 코드. 생략하면 학과 목록에서 읽은 값을 쓴다")
    ap.add_argument("--terms-back", type=int, default=12, help="학과 목록을 확인할 정규학기 수(기본 12 = 6년)")
    ap.add_argument("--max-mileage-terms", type=int, default=8, help="과목당 마일리지 결과를 받을 최대 학기 수")
    ap.add_argument("--delay", type=float, default=2.0, help="요청 간격(초)")
    ap.add_argument("--max-requests", type=int, default=100)
    ap.add_argument("--out", default="data/probe")
    args = ap.parse_args(argv)

    out_dir = Path(args.out) / datetime.now().strftime("%Y%m%d-%H%M%S")
    raw = out_dir / "raw"
    client = HandbookClient(delay_sec=args.delay, max_requests=args.max_requests)
    notes: list[str] = []
    findings: dict[str, Any] = {"base_url": BASE_URL}
    mileage_rows: list[dict[str, Any]] = []

    def note(msg: str) -> None:
        print(msg)
        notes.append(msg)

    try:
        # 0. robots.txt (사람이 판단할 수 있게 상태만 기록)
        r = client.get(f"{BASE_URL}/robots.txt")
        ctype = r.headers.get("Content-Type", "")
        is_robots = "text/plain" in ctype and "user-agent" in r.text.lower()
        findings["robots"] = {"status": r.status_code, "content_type": ctype, "looks_like_robots": is_robots}
        if is_robots:
            (out_dir / "robots.txt").parent.mkdir(parents=True, exist_ok=True)
            (out_dir / "robots.txt").write_text(r.text, encoding="utf-8")
            note("robots.txt 있음 → robots.txt 파일을 직접 읽고 판단할 것")
        else:
            note(f"robots.txt 없음(HTTP {r.status_code}, {ctype}) — 별도 금지 규칙 확인 안 됨")

        # 0-1. 페이지 스크립트에서 "마일" 열 정의 확인 (Q1)
        js = client.get(BASE_URL + PAGE_SCRIPT).text
        snippets = mileage_column_snippets(js)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "mileage_column_snippets.txt").write_text("\n\n".join(snippets), encoding="utf-8")
        note(f"페이지 스크립트 {len(js)}자에서 '마일'·colIndex:10·mlg 관련 조각 {len(snippets)}개 저장")

        # 1. 세션 + 현재 학기
        client.open_session()
        term = client.default_term()
        save_json(raw / "default_term.json", term)
        cur = term.get("dmSyySmt") or {}
        cur_syy, cur_smt = str(cur.get("syy", "")), str(cur.get("smtDivCd", ""))
        note(f"현재 기본 학기: {cur_syy}-{cur_smt}")
        if not cur_syy.isdigit():
            raise StopCollecting("기본 학기를 읽지 못함")

        # 2. 학기별 학과 목록에서 스포츠응용산업학과 찾기 (Q2: 과거 학기 구조 조회)
        dept_by_term: list[dict[str, Any]] = []
        dept_hit: dict[str, Any] | None = None
        for syy, smt in term_sequence(int(cur_syy), cur_smt, args.terms_back):
            colleges = client.org_list("dsUnivCd", "s1", "%", syy, smt)
            found = None
            for col in colleges:
                depts = client.org_list("dsFaclyCd", "s1", col["deptCd"], syy, smt)
                hit = next((d for d in depts if DEPT_KEYWORD in str(d.get("deptNm", ""))), None)
                if hit:
                    found = {"univCd": col["deptCd"], "univNm": col["deptNm"], **hit}
                    break
            dept_by_term.append({"term": f"{syy}-{smt}", "colleges": len(colleges), "dept": found})
            note(f"  {syy}-{smt}: 대학 {len(colleges)}개, 학과 {'찾음 ' + str(found.get('deptCd')) if found else '못 찾음'}")
            dept_hit = dept_hit or found
            # 대학 순회는 요청이 많으므로, 학과를 찾은 뒤에는 해당 대학만 확인한다
            if found:
                break
        findings["dept_by_term"] = dept_by_term
        if dept_hit:
            for syy, smt in term_sequence(int(cur_syy), cur_smt, args.terms_back)[1:]:
                depts = client.org_list("dsFaclyCd", "s1", dept_hit["univCd"], syy, smt)
                ok = any(DEPT_KEYWORD in str(d.get("deptNm", "")) for d in depts)
                dept_by_term.append({"term": f"{syy}-{smt}", "dept_listed": ok, "depts": len(depts)})
                note(f"  {syy}-{smt}: {dept_hit['univNm']} 학과 {len(depts)}개, 스포츠응용산업 {'있음' if ok else '없음'}")

        # 3. 과목 목록 평문 요청 (암호화 필요 여부 확인. 우회하지 않음)
        codes = [CourseKey.parse(c, args.sysinst or "H1") for c in args.codes]
        if dept_hit:
            try:
                rows = client.course_search_plain(cur_syy, cur_smt, dept_hit["univCd"], dept_hit["deptCd"])
                save_json(raw / "course_search_current.json", rows)
                keys = sorted({k for row in rows for k in row})
                findings["course_search"] = {"ok": True, "rows": len(rows), "fields": keys}
                note(f"과목 목록 평문 조회 성공: {len(rows)}행")
                mileage_like = [k for k in keys if "mlg" in k.lower()]
                note(f"  행에 있는 마일리지 관련 필드: {mileage_like or '없음'}")
                if not codes:
                    seen: set[str] = set()
                    for row in rows:
                        key = CourseKey(
                            row["subjtnb"], row["corseDvclsNo"], row["prctsCorseDvclsNo"], row.get("sysinstDivCd") or "H1"
                        )
                        if key.code not in seen:
                            seen.add(key.code)
                            codes.append(key)
                    codes = codes[:3]
            except StopCollecting as exc:
                findings["course_search"] = {"ok": False, "error": str(exc)}
                note(f"과목 목록 평문 조회 거절: {exc}")
                note("  → 화면이 브라우저에서 암호화·토큰을 붙여야 받는 요청. 스크립트로 우회하지 않음")

        if not codes:
            note("확인할 학정번호가 없어 마일리지 단계를 건너뜀. --codes 로 2~3개 넣고 다시 실행할 것")
        if args.sysinst is None and dept_hit and dept_hit.get("sysinstDivCd"):
            codes = [CourseKey(c.subjtnb, c.section, c.lab, dept_hit["sysinstDivCd"]) for c in codes]

        # 4. 과목별: 마일리지 데이터가 있는 학기 목록(Q2) → 학기별 결과(Q1)
        per_course: list[dict[str, Any]] = []
        for course in codes:
            terms = client.mileage_terms(course)
            save_json(raw / f"mileage_terms_{course.code}.json", terms)
            labels = [f"{t.get('syy')}-{t.get('smtDivCd')}" for t in terms]
            note(f"{course.code}: 마일리지 결과가 있는 학기 {len(terms)}개 {labels}")
            entry: dict[str, Any] = {"code": course.code, "sysinst": course.sysinst, "terms": labels, "results": []}
            for t in terms[: args.max_mileage_terms]:
                syy, smt = str(t.get("syy")), str(t.get("smtDivCd"))
                res = client.mileage_result(course, syy, smt)
                save_json(raw / f"mileage_result_{course.code}_{syy}-{smt}.json", res)
                for row in res:
                    flat = {"course": course.code, "syy": syy, "smtDivCd": smt, "term": f"{syy} {SEMESTER_NAMES.get(smt, smt)}"}
                    flat.update({k: row.get(k) for k in RESULT_FIELDS})
                    mileage_rows.append(flat)
                entry["results"].append({"term": f"{syy}-{smt}", "rows": len(res), "fields": sorted({k for r in res for k in r})})
            if terms:
                syy, smt = str(terms[0].get("syy")), str(terms[0].get("smtDivCd"))
                entry["rank_summary_latest"] = summarize_rank_rows(client.mileage_rank(course, syy, smt))
            per_course.append(entry)
        findings["courses"] = per_course

    except StopCollecting as exc:
        note(f"중단: {exc}")
    except Exception as exc:  # 네트워크 오류 등. 재시도하지 않는다.
        note(f"오류로 중단: {type(exc).__name__}: {exc}")

    findings["requests"] = client.request_count
    findings["request_log"] = client.log
    save_json(out_dir / "findings.json", findings)
    if mileage_rows:
        with (out_dir / "mileage_results.csv").open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=["course", "syy", "smtDivCd", "term", *RESULT_FIELDS])
            w.writeheader()
            w.writerows(mileage_rows)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "report.md").write_text(
        "## 수강편람 탐색 결과\n\n" + "\n".join(f"- {n}" for n in notes) + f"\n\n요청 수: {client.request_count}\n",
        encoding="utf-8",
    )
    print(f"\n저장: {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
