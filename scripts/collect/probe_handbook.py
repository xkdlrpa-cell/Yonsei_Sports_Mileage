"""수강편람 탐색 스크립트(초안).

확인하려는 것
  Q1. 과목 목록의 "마일" 열에 실제로 무엇이 들어 있는가(값인가, 마일리지 결과를 여는 버튼인가).
  Q2. 과거 학기도 조회되는가(학과 목록, 과목 목록, 마일리지 결과 각각).

실행(맥, nba_env 등 requests가 있는 환경):
  python scripts/collect/probe_handbook.py
  python scripts/collect/probe_handbook.py --codes SPO1001-01-00 SPO2003-01-00   # 학정번호를 직접 줄 때

결과
  data/probe/<시각>/report.md        사람이 읽는 요약
  data/probe/<시각>/mileage_results.csv  학기별 마일리지 결과(과목·분반 단위 집계값만, 웹사이트 CSV와 같은 열)
  data/probe/<시각>/raw/*.json       원본 응답(개인별 순위는 요청 자체를 하지 않음)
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
    ENDPOINTS,
    SEMESTER_NAMES,
    CourseKey,
    HandbookClient,
    Rejected,
    StopCollecting,
)

DEPT_KEYWORD = "스포츠응용"
# 웹사이트(data/*.csv)와 같은 열 이름 ← 수강편람 응답 필드
CSV_FIELDS = {
    "capacity": "atnlcPercpCnt",
    "applicants": "cnt",
    "majorQuota": "mjrprPercpCnt",
    "maxBid": "usePosblMaxMlgVal",
    "minMlg": "minMlg",
    "avgMlg": "avgMlg",
    "maxMlg": "maxMlg",
}
CSV_HEADER = ["course", "section", "syy", "smtDivCd", *CSV_FIELDS, "majorQuotaFlag"]


def split_quota(value: Any) -> tuple[Any, str]:
    """전공자 정원은 '15(Y)'처럼 숫자와 Y/N 표시가 붙어 온다(2026-12-02 실제 응답). Y/N의 뜻은 아직 확인 전."""
    text = "" if value is None else str(value).strip()
    if "(" in text and text.endswith(")"):
        num, flag = text[:-1].split("(", 1)
        return num.strip(), flag.strip()
    return text, ""


def robots_blocks(text: str, paths: list[str]) -> list[str]:
    """User-agent: * 묶음의 Disallow 규칙 중 우리가 부르는 경로에 걸리는 것을 돌려준다."""
    blocked: list[str] = []
    group_agents: list[str] = []
    in_rules = False  # 규칙 줄이 나온 뒤 User-agent 가 오면 새 묶음
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if ":" not in line:
            continue
        key, value = (x.strip() for x in line.split(":", 1))
        key = key.lower()
        if key == "user-agent":
            if in_rules:
                group_agents, in_rules = [], False
            group_agents.append(value)
        elif key in ("disallow", "allow"):
            in_rules = True
            if key == "disallow" and value and "*" in group_agents:
                blocked += [f"{value} → {p}" for p in paths if p.startswith(value)]
    return blocked


def to_csv_row(course: CourseKey, syy: str, smt: str, row: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {"course": course.subjtnb, "section": course.section, "syy": syy, "smtDivCd": smt}
    for ours, theirs in CSV_FIELDS.items():
        v = row.get(theirs)
        out[ours] = "" if v is None else v
    out["majorQuota"], out["majorQuotaFlag"] = split_quota(row.get("mjrprPercpCnt"))
    return out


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
    ap.add_argument("--terms-back", type=int, default=12, help="학과 목록을 거슬러 확인할 정규학기 수(기본 12 = 6년)")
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
        # 0. robots.txt: 우리가 부를 경로가 금지돼 있으면 바로 멈춘다
        r = client.get(f"{BASE_URL}/robots.txt")
        ctype = r.headers.get("Content-Type", "")
        # 학교 서버는 없는 주소에도 200 + HTML 오류 페이지를 준다. HTML이 아니고 규칙 줄이 있으면 robots.txt로 본다
        is_robots = r.status_code == 200 and "html" not in ctype.lower() and "user-agent" in r.text.lower()
        findings["robots"] = {"status": r.status_code, "content_type": ctype, "looks_like_robots": is_robots}
        if is_robots:
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / "robots.txt").write_text(r.text, encoding="utf-8")
            paths = [PAGE_SCRIPT, *ENDPOINTS.values(), "/com/lgin/SsoCtr/initExtPageWork.do"]
            blocked = robots_blocks(r.text, paths)
            findings["robots"]["blocked"] = blocked
            if blocked:
                raise StopCollecting(f"robots.txt가 금지한 경로가 있어 멈춤: {blocked}")
            note("robots.txt 있음, 이 스크립트가 부르는 경로는 금지돼 있지 않음")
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

        # 2. 학과 코드 찾기(현재 학기, 대학 수만큼 요청) → 같은 대학의 과거 학기 학과 목록 확인(Q2)
        codes = [CourseKey.parse(c, args.sysinst or "H1") for c in args.codes]
        dept_by_term: list[dict[str, Any]] = []
        dept_hit: dict[str, Any] | None = None
        if codes:
            note("--codes 가 있어 학과 탐색은 건너뜀(요청 절약)")
        else:
            colleges = client.org_list("dsUnivCd", "s1", "%", cur_syy, cur_smt)
            for col in colleges:
                depts = client.org_list("dsFaclyCd", "s1", col["deptCd"], cur_syy, cur_smt)
                hit = next((d for d in depts if DEPT_KEYWORD in str(d.get("deptNm", ""))), None)
                if hit:
                    dept_hit = {"univCd": col["deptCd"], "univNm": col["deptNm"], **hit}
                    break
            note(f"  {cur_syy}-{cur_smt}: 대학 {len(colleges)}개 중 학과 {'찾음 ' + str(dept_hit) if dept_hit else '못 찾음'}")
            if dept_hit:
                for syy, smt in term_sequence(int(cur_syy), cur_smt, args.terms_back + 1)[1:]:
                    depts = client.org_list("dsFaclyCd", "s1", dept_hit["univCd"], syy, smt)
                    ok = any(DEPT_KEYWORD in str(d.get("deptNm", "")) for d in depts)
                    dept_by_term.append({"term": f"{syy}-{smt}", "dept_listed": ok, "depts": len(depts)})
                    note(f"  {syy}-{smt}: {dept_hit['univNm']} 학과 {len(depts)}개, 스포츠응용산업 {'있음' if ok else '없음'}")
        findings["dept"] = dept_hit
        findings["dept_by_term"] = dept_by_term

        # 3. 과목 목록 평문 요청 1회 (암호화 필요 여부 확인. 거절되면 우회하지 않음)
        if dept_hit:
            try:
                rows = client.course_search_plain(cur_syy, cur_smt, dept_hit["univCd"], dept_hit["deptCd"])
                save_json(raw / "course_search_current.json", rows)
                keys = sorted({k for row in rows for k in row})
                findings["course_search"] = {"ok": True, "rows": len(rows), "fields": keys}
                note(f"과목 목록 평문 조회 성공: {len(rows)}행")
                mileage_like = [k for k in keys if "mlg" in k.lower()]
                note(f"  행에 있는 마일리지 관련 필드: {mileage_like or '없음'}")
                seen: set[str] = set()
                for row in rows:
                    sysinst = row.get("sysinstDivCd") or dept_hit.get("sysinstDivCd")
                    if not sysinst:
                        continue
                    key = CourseKey(row["subjtnb"], row["corseDvclsNo"], row["prctsCorseDvclsNo"], sysinst)
                    if key.code not in seen:
                        seen.add(key.code)
                        codes.append(key)
                codes = codes[:3]
            except Rejected as exc:  # HTTP 403·429·5xx는 Rejected가 아니므로 여기서 잡히지 않고 전체 중단
                findings["course_search"] = {"ok": False, "error": str(exc)}
                note(f"과목 목록 평문 조회 거절: {exc}")
                note("  → 화면이 브라우저에서 암호화·토큰을 붙여야 받는 요청. 스크립트로 우회하지 않음")

        if not codes:
            note("확인할 학정번호가 없어 마일리지 단계를 건너뜀. --codes 로 2~3개 넣고 다시 실행할 것")
        elif args.codes and args.sysinst is None:
            note("경고: --sysinst 를 안 줘서 과정 구분 코드를 확인 안 된 기본값 H1 로 보냄. 결과가 비면 이 값부터 의심할 것")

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
                mileage_rows.extend(to_csv_row(course, syy, smt, row) for row in res)
                entry["results"].append({"term": f"{syy} {SEMESTER_NAMES.get(smt, smt)}", "rows": len(res), "fields": sorted({k for r in res for k in r})})
            per_course.append(entry)
        # 개인별 순위(findMlgRankResltList)는 학생 단위 기록이라 요청하지 않는다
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
            w = csv.DictWriter(f, fieldnames=CSV_HEADER)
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
