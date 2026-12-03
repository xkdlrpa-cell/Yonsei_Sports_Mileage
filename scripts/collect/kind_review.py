"""실기/이론 확인용 표를 만든다. 결과는 사람이 확인할 자료이며 사이트에 바로 반영되지 않는다.

실행: python scripts/collect/kind_review.py data/catalog/raw data/catalog/course_kinds.csv kind_review.csv
  - data/catalog/raw: fetch_catalog.js 가 저장한 목록 응답(list-*.json). 강의실 이름을 여기서 읽는다(개설 목록 CSV에는 강의실을 저장하지 않음)
  - course_kinds.csv: 이미 확인한 값(있으면 '현재 값'에 표시)

수강편람에는 실기/이론 칸이 없다. 그래서 '제안'은 근거 두 가지(강의실이 운동시설인지, 학점 대비 주당 교시)가
같은 쪽을 가리킬 때만 붙이고, 어긋나면 '확인 필요'로 둔다. 제안은 추정이므로 course_kinds.csv 에는 사람이 확인한 값만 적는다.
교수명은 읽지 않는다.
"""

from __future__ import annotations

import csv
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

# 강의실 이름에 이 말이 있으면 운동시설로 본다(2024-1~2026-2 강의실 이름 전체를 보고 정함)
FACILITY = re.compile(r"구기장|다목적실|수영장|운동장|휘트니스|골프장|테니스장|유도장|태권도장|무용실|체조장")
FIELDS = ["course", "name", "credits", "hours", "facility_rooms", "classrooms", "evaluation", "current_kind", "suggestion", "reason"]


def load_rows(raw_dir: Path) -> list[dict]:
    out = []
    for f in sorted(raw_dir.glob("list-*.json")):
        data = json.loads(f.read_text(encoding="utf-8"))
        rows = next((v for v in data.values() if isinstance(v, list)), None) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            raise SystemExit(f"{f.name}: 분반 목록 형식이 아님")
        out += rows
    if not out:
        raise SystemExit(f"{raw_dir} 에 list-*.json 이 없음(fetch_catalog.js 를 먼저 실행)")
    return out


def rooms_of(r: dict) -> list[str]:
    """'(수영장(신촌))/(체207)' → ['수영장(신촌)', '체207']. 바깥 괄호 한 겹과 끝의 '_'만 벗긴다"""
    out = []
    for p in (r.get("lecrmNm") or "").split("/"):
        p = p.strip().rstrip("_")
        if p.startswith("(") and p.endswith(")"):
            p = p[1:-1].strip().rstrip("_")
        if p:
            out.append(p)
    return out


def suggest(credits: int, hours: list[int], fac: Counter, cls: Counter) -> tuple[str, str]:
    """(제안, 이유). 두 근거가 같은 쪽일 때만 실기/이론을 제안한다"""
    practical_hours = credits == 1 and hours == [2]
    lecture_hours = credits == 3 and hours == [3]
    if fac and not cls and practical_hours:
        return "실기", "강의실이 적힌 개설 분반(폐강 제외)이 모두 운동시설 · 1학점 주 2교시"
    if cls and not fac and lecture_hours:
        return "이론", "강의실이 적힌 개설 분반(폐강 제외)이 모두 일반 강의실 · 3학점 주 3교시"
    why = []
    if fac and cls:
        why.append("운동시설과 일반 강의실을 함께 씀")
    elif not fac and not cls:
        why.append("강의실 정보 없음")
    elif cls and practical_hours:
        why.append("1학점 주 2교시인데 일반 강의실만 기록됨(교외 실습일 수 있음)")
    elif fac and not practical_hours:
        why.append("운동시설에서 열리지만 학점·교시가 실기 과목 패턴과 다름")
    else:
        why.append(f"학점·교시({credits}학점 주 {','.join(map(str, hours)) or '?'}교시)가 일반 패턴과 다름")
    return "확인 필요", " · ".join(why)


def build(raw_dir: Path, kinds_csv: Path) -> list[dict[str, str]]:
    current = {}
    if kinds_csv.exists():
        # 엑셀에서 저장하면 BOM이 붙으므로 utf-8-sig 로 읽는다
        current = {r["course"].upper(): r["kind"] for r in csv.DictReader(kinds_csv.open(encoding="utf-8-sig"))}
    by = defaultdict(list)
    for r in load_rows(raw_dir):
        # 폐강 분반은 수업이 열리지 않았으므로 근거에서 뺀다
        if r.get("subjtnb") and str(r.get("rmvlcYn")) != "1":
            by[r["subjtnb"]].append(r)
    out = []
    for code, rows in sorted(by.items()):
        rows.sort(key=lambda r: (r.get("syy") or "", r.get("smtDivCd") or ""))
        latest = rows[-1]
        fac, cls = Counter(), Counter()
        for r in rows:
            for room in rooms_of(r):
                (fac if FACILITY.search(room) else cls)[room] += 1
        hours = sorted({r["rcognHrs"] for r in rows if isinstance(r.get("rcognHrs"), int) and r["rcognHrs"] > 0})
        credits = int(latest.get("cdt") or 0)
        s, why = suggest(credits, hours, fac, cls)
        name = latest.get("subjtNm") or ""
        if code == "SLS2002":
            name = "UT세미나(분반마다 주제 다름)"
        out.append({
            "course": code,
            "name": name,
            "credits": str(credits),
            "hours": ",".join(map(str, hours)),
            "facility_rooms": ", ".join(k for k, _ in fac.most_common()),
            "classrooms": ", ".join(k for k, _ in cls.most_common(4)) + (" 외" if len(cls) > 4 else ""),
            "evaluation": latest.get("gradeEvlMthdDivNm") or "",
            "current_kind": current.get(code, "미분류"),
            "suggestion": s,
            "reason": why,
        })
    return out


def main(raw_dir: str, kinds_csv: str, out: str) -> None:
    rows = build(Path(raw_dir), Path(kinds_csv))
    with open(out, "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    c = Counter(r["suggestion"] for r in rows)
    print(f"{len(rows)}과목 → {out} ({', '.join(f'{k} {v}' for k, v in c.items())})")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*sys.argv[1:4])
