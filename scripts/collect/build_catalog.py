"""fetch_catalog.js 가 저장한 rows-*.txt 들을 과목·분반 목록 CSV로 합친다.

실행: python scripts/collect/build_catalog.py data/catalog/raw data/catalog/sls_sections.csv
교수명·강의실 등 수강신청 판단에 필요 없는 칸은 버린다.
"""

from __future__ import annotations

import csv
import json
import re
import sys
from pathlib import Path

CODE = re.compile(r"SLS\d{4}-\d{2}-\d{2}")
TERM = re.compile(r"(\d{4})-(1학기|2학기|여름학기|겨울학기)")
SEMESTER = {"1학기": "10", "여름학기": "11", "2학기": "20", "겨울학기": "21"}
FIELDS = ["syy", "smtDivCd", "course", "section", "lab", "grade", "type", "credits", "name", "evaluation", "delivery", "cancelled", "remark"]


def parse_row(cells: list[str]) -> dict[str, str]:
    code_i = next(i for i, x in enumerate(cells) if CODE.fullmatch(x))
    after = [x for x in cells[code_i + 1 :] if x]
    credits = next(x for x in after if x.isdigit())
    name = after[after.index(credits) + 1]
    m = TERM.match(cells[1])
    if not m:
        raise ValueError(f"학기 칸을 읽지 못함: {cells[1]!r}")
    subj, sec, lab = cells[code_i].split("-")
    return {
        "syy": m.group(1),
        "smtDivCd": SEMESTER[m.group(2)],
        "course": subj,
        "section": sec,
        "lab": lab,
        "grade": cells[4],
        "type": cells[5],
        "credits": credits,
        "name": name,
        "evaluation": next((x for x in cells if "평가" in x or x == "P/NP"), ""),
        "delivery": next((x for x in cells if x in ("대면강의", "원격강의", "혼합강의") or x.endswith("원격수업")), ""),
        # '폐강 여부' 열(2026-12-02 열 이름 확인). 폐강 분반은 마일리지 결과가 없다
        "cancelled": "Y" if "폐강" in cells[code_i + 1 :] else "",
        # 마지막 열 '기타유의사항'(예: 타과 학부생 수강불가). 앞 열 '국외 교환학생 수강가능'은 Y/N이다
        "remark": cells[-1] if len(cells) >= 22 and cells[-1] not in ("Y", "N") else "",
    }


def list_fields(raw_dir: Path, syy: str, smt_name: str) -> dict[str, dict[str, str]]:
    """fetch_catalog.js 가 저장한 목록 응답(list-*.json)에서 분반별 기타유의사항·폐강 여부를 읽는다.
    화면 표는 가로로 가려진 칸을 비워 그리기 때문에 이 두 값은 응답 원본이 정확하다(2026-12-02 확인)."""
    f = raw_dir / f"list-{syy}-{smt_name}.json"
    if not f.exists():
        return {}
    data = json.loads(f.read_text(encoding="utf-8"))
    rows = next((v for v in data.values() if isinstance(v, list)), []) if isinstance(data, dict) else data
    return {
        r["subjtnbCorsePrcts"]: {"remark": (r.get("atntnMattrDesc") or "").strip(), "cancelled": "Y" if str(r.get("rmvlcYn")) == "1" else ""}
        for r in rows
        if r.get("subjtnbCorsePrcts")
    }


RESTRICTION_FIELDS = ["course", "section", "syy", "smtDivCd", "kind", "label", "source"]


def restriction_rows(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    """기타유의사항 문구에서 수강 제한을 뽑는다. 문구에 있는 것만 쓰고 추정하지 않는다.
    - '운동부' → athlete(운동부 전용)
    - '타과 학부생 수강불가' → major-only(체육교육·스포츠응용산업 전공자만)"""
    out = []
    for r in rows:
        remark = r.get("remark", "")
        term = f"{r['syy']}-{'1' if r['smtDivCd'] == '10' else '2'}"
        base = {"course": r["course"], "section": r["section"], "syy": r["syy"], "smtDivCd": r["smtDivCd"]}
        if "운동부" in remark:
            out.append({**base, "kind": "athlete", "label": "운동부 전용", "source": f"수강편람 기타유의사항 {term}: {remark}"})
        elif "타과" in remark and "수강불가" in remark:
            out.append({**base, "kind": "major-only", "label": "체육교육·스포츠응용산업 전공자만", "source": f"수강편람 기타유의사항 {term}: {remark}"})
    return out


def write_restrictions(rows: list[dict[str, str]], out_dir: Path) -> int:
    """data/catalog/restrictions.csv 를 다시 쓴다. 수강편람에 없는 제한은 restrictions_manual.csv 에 근거와 함께 적으면 뒤에 붙는다"""
    auto = restriction_rows(rows)
    manual_f = out_dir / "restrictions_manual.csv"
    manual = list(csv.DictReader(manual_f.open(encoding="utf-8"))) if manual_f.exists() else []
    with (out_dir / "restrictions.csv").open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=RESTRICTION_FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(auto + manual)
    return len(auto) + len(manual)


def main(raw_dir: str, out: str) -> None:
    rows = []
    raw = Path(raw_dir)
    for f in sorted(raw.glob("rows-*.txt")):
        part = [parse_row(line.rstrip("\n").split("\t")) for line in f.read_text(encoding="utf-8").splitlines() if line.strip()]
        m = re.match(r"rows-(\d{4})-(.+)\.txt$", f.name)
        extra = list_fields(raw, m.group(1), m.group(2)) if m else {}
        for r in part:
            got = extra.get(f"{r['course']}-{r['section']}-{r['lab']}")
            if got:
                r.update(got)
        rows += part
    # 원본 rows 파일은 커밋하지 않으므로, 이번에 받은 학기만 바꾸고 기존 CSV의 다른 학기는 그대로 둔다
    fetched = {(r["syy"], r["smtDivCd"]) for r in rows}
    if Path(out).exists():
        with open(out, encoding="utf-8") as fh:
            rows += [{k: r.get(k) or "" for k in FIELDS} for r in csv.DictReader(fh) if (r["syy"], r["smtDivCd"]) not in fetched]
    rows.sort(key=lambda r: (r["syy"], r["smtDivCd"], r["course"], r["section"], r["lab"]))
    with open(out, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    n = write_restrictions(rows, Path(out).parent)
    print(f"{len(rows)}행 → {out}, 수강 제한 {n}줄")


if __name__ == "__main__":
    main(*sys.argv[1:3])
