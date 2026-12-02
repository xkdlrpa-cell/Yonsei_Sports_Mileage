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
  data/probe/<시각>/raw/*.json       원본 응답(학생별 순위 원본은 저장하지 않음)
  data/probe/<시각>/cutoffs.csv      --with-rank 일 때만: 과목·학기별 후보 커트라인과 처리 구분별 집계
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
CSV_HEADER = ["course", "section", "syy", "smtDivCd", *CSV_FIELDS, "cutoffMlg", "majorQuotaFlag"]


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
    out["cutoffMlg"] = ""  # --with-rank 일 때 순위 집계로 채운다
    return out


SMALL_APPLICANTS = 3  # 신청이 이보다 적으면 최저·평균·최고·확정자 최저가 곧 개인 값이라 공개 파일에서 뺀다


def public_row(row: dict[str, Any]) -> dict[str, Any]:
    """웹사이트·저장소에 올리는 마일리지 결과 행에서 개인 값으로 되짚을 수 있는 칸을 비운다.

    - 신청 1~2명: 최저·평균·최고·확정자 최저를 비운다(값이 곧 그 학생의 마일리지).
    - 신청 3명: 평균·확정자 최저를 비운다(최저·최고와 함께 쓰면 가운데 학생 값이 나온다).
    - 신청 4명이고 확정자 최저가 있으면 평균을 비운다(남은 한 명이 평균으로 역산된다).
    학교 수강편람 화면은 이 값을 그대로 보여 주지만, 모아서 다시 공개하는 쪽에서 한 번 더 줄인다.
    """
    out = dict(row)
    try:
        n = int(str(out.get("applicants", "")).strip())
    except ValueError:
        return out
    if n < SMALL_APPLICANTS:
        for k in ("minMlg", "avgMlg", "maxMlg", "cutoffMlg"):
            out[k] = ""
    elif n == SMALL_APPLICANTS:
        # 최저·최고에 평균이나 확정자 최저가 더해지면 세 명 값이 모두 나온다
        out["avgMlg"] = out["cutoffMlg"] = ""
    elif n == SMALL_APPLICANTS + 1 and str(out.get("cutoffMlg") or "") != "":
        # 4명: 최저·최고·확정자 최저를 빼면 한 명만 남아 평균으로 역산된다
        out["avgMlg"] = ""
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


ADMITTED = "Y"  # 순위 응답의 mlgAppcsPrcesDivNm. 수강편람 팝업의 열 이름이 '수강여부'다(2026-12-02 화면 확인)
MIN_GROUP = 3  # 이보다 적은 인원의 최저·최고는 개인 값에 가까워 남기지 않는다
PERSONAL_KEYS = ("stuno", "stdno", "nm", "name", "korNm", "engNm")


def _int(v: Any) -> int | None:
    try:
        return int(float(str(v)))
    except (TypeError, ValueError):
        return None


def aggregate_rank(rows: list[dict[str, Any]], capacity: Any, applicants: Any = None) -> dict[str, Any]:
    """학생별 순위 행을 집계값으로만 줄인다. 원본 행은 어디에도 저장하지 않는다.

    - status: 처리 구분(mlgAppcsPrcesDivNm)별 인원과 마일리지 최저·최고. 어떤 구분이 '수강 확정'인지 실측으로 판단하기 위한 값.
    - rankCutoffMlg: 순위(mlgRank)가 정원 번째인 사람의 마일리지. 순위대로 정원만큼 들어갔다고 가정한 후보 커트라인.
    - tiesAtCutoff: 그 마일리지와 같은 값을 쓴 인원(동점자 처리 규칙 때문에 같은 점수도 갈릴 수 있음).
    - admittedCount: 수강여부 'Y' 인원(우선대상자 포함). priorityAdmitted: 그중 비고 '*' 우선대상자.
    - cutoffMlg: 우선대상자를 뺀 확정자 중 최저 마일리지.
      2026-12-02 실측에서 정원 초과 과목의 'Y' 인원이 정원과 같았다(SLS2002 2026-2: 신청 19, 정원 10, Y 10).
      정원 미달이면 cutoffMlg 는 None(마일리지와 상관없이 들어갈 수 있었음).
    """
    status: dict[str, dict[str, Any]] = {}
    for r in rows:
        name = str(r.get("mlgAppcsPrcesDivNm") or "(없음)")
        v = _int(r.get("mlgVal"))
        st = status.setdefault(name, {"count": 0, "minMlg": None, "maxMlg": None})
        st["count"] += 1
        if v is not None:
            st["minMlg"] = v if st["minMlg"] is None else min(st["minMlg"], v)
            st["maxMlg"] = v if st["maxMlg"] is None else max(st["maxMlg"], v)
    cap = _int(capacity)
    ranked = sorted((r for r in rows if (_int(r.get("mlgRank")) or 0) > 0), key=lambda r: _int(r.get("mlgRank")) or 0)
    cutoff = None
    if cap and len(ranked) >= cap:
        cutoff = _int(ranked[cap - 1].get("mlgVal"))
    admitted_rows = [r for r in rows if str(r.get("mlgAppcsPrcesDivNm")) == ADMITTED]
    # 비고(remrk)에 '*'가 있으면 학과·대학·학교 정책에 따른 우선대상자다(수강편람 팝업 안내문).
    # 마일리지 경쟁과 별개로 확정되므로, 확정자 최저·동점·집단별 최저는 우선대상자를 뺀 '경쟁 확정자'로 계산한다.
    # (2026-12-02 실측: 정원보다 많이 확정된 2개 학기는 우선대상자 수만큼 초과였고, 우선대상자를 넣으면 최저가 4처럼 낮아지는 학기가 있었다)
    is_priority = lambda r: "*" in str(r.get("remrk") or "")  # noqa: E731
    priority = [r for r in admitted_rows if is_priority(r)]
    competitive = [r for r in rows if not is_priority(r)]
    comp_admitted = [r for r in competitive if str(r.get("mlgAppcsPrcesDivNm")) == ADMITTED]
    admitted = [v for r in comp_admitted for v in [_int(r.get("mlgVal"))] if v is not None]
    # 정원 초과 여부는 사이트와 같은 기준(마일리지 결과의 신청 인원 cnt)으로 판단한다. 없으면 순위 행 수
    appl = _int(applicants)
    if appl is None:
        appl = len(rows)
    oversubscribed = bool(cap) and appl > (cap or 0)
    # 한두 명뿐인 처리 구분의 최저·최고는 사실상 개인 값이라 남기지 않는다
    for st in status.values():
        if st["count"] < MIN_GROUP:
            st["minMlg"] = st["maxMlg"] = None
    cutoff_mlg = min(admitted) if oversubscribed and admitted else None
    # 동점: 확정자 최저와 같은 값을 쓴 경쟁 신청자 수와 그중 확정된 인원
    at_cut = [r for r in competitive if cutoff_mlg is not None and _int(r.get("mlgVal")) == cutoff_mlg]

    # 전공 여부(mjsbjYn, 화면 열 이름 '전공자/복수전공자(전공자정원포함여부)', 값 예: 'Y(Y)')별 경쟁 확정자 최저
    def group_min(major: bool) -> tuple[int, int | None]:
        grp = [r for r in comp_admitted if str(r.get("mjsbjYn") or "").upper().startswith("Y") == major]
        vals = [v for r in grp for v in [_int(r.get("mlgVal"))] if v is not None]
        return len(grp), (min(vals) if oversubscribed and len(vals) >= MIN_GROUP else None)

    major_n, major_min = group_min(True)
    other_n, other_min = group_min(False)
    # 한 집단만 숨기면 전체 최저와 빼 보기로 숨긴 값이 드러날 수 있어, 둘 다 3명 이상일 때만 둘 다 남긴다
    if major_n < MIN_GROUP or other_n < MIN_GROUP:
        major_min = other_min = None
    return {
        "applicants": appl,
        "admittedCount": len(admitted_rows),  # 우선대상자 포함 전체 확정 인원. 값이 빈 확정 행도 센다
        "tiedAtCutoff": len(at_cut) if cutoff_mlg is not None else None,
        "tiedAdmitted": sum(1 for r in at_cut if str(r.get("mlgAppcsPrcesDivNm")) == ADMITTED) if cutoff_mlg is not None else None,
        "priorityAdmitted": len(priority),
        "majorAdmitted": major_n,
        "majorCutoffMlg": major_min,
        "otherAdmitted": other_n,
        "otherCutoffMlg": other_min,
        "cutoffMlg": cutoff_mlg,
        "rows": len(rows),
        "rankZero": sum(1 for r in rows if (_int(r.get("mlgRank")) or 0) == 0),
        "fields": sorted({k for r in rows for k in r}),
        "personalFieldsSeen": sorted({k for r in rows for k in r if k in PERSONAL_KEYS}),
        "status": status,
        "capacity": cap,
        "rankCutoffMlg": cutoff,
        "tiesAtCutoff": None if cutoff is None else sum(1 for r in rows if _int(r.get("mlgVal")) == cutoff),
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
    ap.add_argument("--terms-back", type=int, default=12, help="학과 목록을 거슬러 확인할 정규학기 수(기본 12 = 6년)")
    ap.add_argument("--max-mileage-terms", type=int, default=8, help="과목당 마일리지 결과를 받을 최대 학기 수")
    ap.add_argument("--only-term", default="", help="이 학기 결과만 받는다(예: 2027-10). 정기 수집에서 이미 받은 학기를 다시 조회하지 않게")
    ap.add_argument("--delay", type=float, default=2.0, help="요청 간격(초)")
    ap.add_argument("--max-requests", type=int, default=100)
    ap.add_argument("--with-rank", action="store_true", help="학생별 순위를 받아 커트라인 집계값만 남긴다(원본 행은 저장 안 함)")
    ap.add_argument("--out", default="data/probe")
    args = ap.parse_args(argv)

    out_dir = Path(args.out) / datetime.now().strftime("%Y%m%d-%H%M%S")
    raw = out_dir / "raw"
    client = HandbookClient(delay_sec=args.delay, max_requests=args.max_requests)
    notes: list[str] = []
    findings: dict[str, Any] = {"base_url": BASE_URL}
    mileage_rows: list[dict[str, Any]] = []
    rank_rows: list[dict[str, Any]] = []
    stopped = False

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
            if args.only_term:
                terms = [t for t in terms if f"{t.get('syy')}-{t.get('smtDivCd')}" == args.only_term]
            for t in terms[: args.max_mileage_terms]:
                syy, smt = str(t.get("syy")), str(t.get("smtDivCd"))
                res = client.mileage_result(course, syy, smt)
                save_json(raw / f"mileage_result_{course.code}_{syy}-{smt}.json", res)
                mileage_rows.extend(to_csv_row(course, syy, smt, row) for row in res)
                result_entry: dict[str, Any] = {
                    "term": f"{syy} {SEMESTER_NAMES.get(smt, smt)}", "rows": len(res), "fields": sorted({k for r in res for k in r})
                }
                # 커트라인은 정원 초과 학기에만 의미가 있으므로 그때만 순위를 받는다(요청·개인 단위 자료 최소화)
                over = bool(res) and (_int(res[0].get("cnt")) or 0) > (_int(res[0].get("atnlcPercpCnt")) or 0)
                if args.with_rank and over:
                    # 학생 단위 행은 메모리에서만 집계하고 버린다(파일·화면 출력 없음)
                    agg = aggregate_rank(client.mileage_rank(course, syy, smt), res[0].get("atnlcPercpCnt"), res[0].get("cnt"))
                    result_entry["rank"] = agg
                    rank_rows.append(
                        {"course": course.subjtnb, "section": course.section, "syy": syy, "smtDivCd": smt,
                         "capacity": agg["capacity"], "applicants": agg["applicants"], "admittedCount": agg["admittedCount"],
                         "cutoffMlg": agg["cutoffMlg"], "rankCutoffMlg": agg["rankCutoffMlg"], "tiesAtCutoff": agg["tiesAtCutoff"],
                         "status": json.dumps(agg["status"], ensure_ascii=False)}
                    )
                    for row in mileage_rows:
                        if (row["course"], row["section"], row["syy"], row["smtDivCd"]) == (course.subjtnb, course.section, syy, smt):
                            row["cutoffMlg"] = "" if agg["cutoffMlg"] is None else agg["cutoffMlg"]
                    note(f"  {syy}-{smt} 순위 집계: 신청 {agg['rows']}명, 정원 {agg['capacity']}, 확정 {agg['admittedCount']}명, 커트라인 {agg['cutoffMlg']}")
                    if agg["personalFieldsSeen"]:
                        note(f"  경고: 순위 응답에 개인 식별 필드가 있음 {agg['personalFieldsSeen']} (저장하지 않음)")
                entry["results"].append(result_entry)
            per_course.append(entry)
        findings["courses"] = per_course

    except StopCollecting as exc:
        stopped = True
        note(f"중단: {exc}")
    except Exception as exc:  # 네트워크 오류 등. 재시도하지 않는다.
        stopped = True
        note(f"오류로 중단: {type(exc).__name__}: {exc}")

    findings["requests"] = client.request_count
    findings["request_log"] = client.log
    save_json(out_dir / "findings.json", findings)
    if mileage_rows:
        with (out_dir / "mileage_results.csv").open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=CSV_HEADER)
            w.writeheader()
            w.writerows(mileage_rows)
    if rank_rows:
        with (out_dir / "cutoffs.csv").open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=list(rank_rows[0]))
            w.writeheader()
            w.writerows(rank_rows)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "report.md").write_text(
        "## 수강편람 탐색 결과\n\n" + "\n".join(f"- {n}" for n in notes) + f"\n\n요청 수: {client.request_count}\n",
        encoding="utf-8",
    )
    print(f"\n저장: {out_dir}")
    return 1 if stopped else 0


if __name__ == "__main__":
    raise SystemExit(main())
