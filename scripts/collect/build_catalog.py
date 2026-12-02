"""fetch_catalog.js 가 저장한 rows-*.txt 들을 과목·분반 목록 CSV로 합친다.

실행: python scripts/collect/build_catalog.py data/catalog/raw data/catalog/sls_sections.csv
교수명·강의실 등 수강신청 판단에 필요 없는 칸은 버린다.
"""

from __future__ import annotations

import csv
import re
import sys
from pathlib import Path

CODE = re.compile(r"SLS\d{4}-\d{2}-\d{2}")
TERM = re.compile(r"(\d{4})-(1학기|2학기|여름학기|겨울학기)")
SEMESTER = {"1학기": "10", "여름학기": "11", "2학기": "20", "겨울학기": "21"}
FIELDS = ["syy", "smtDivCd", "course", "section", "lab", "grade", "type", "credits", "name", "evaluation", "delivery"]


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
    }


def main(raw_dir: str, out: str) -> None:
    rows = []
    for f in sorted(Path(raw_dir).glob("rows-*.txt")):
        rows += [parse_row(line.rstrip("\n").split("\t")) for line in f.read_text(encoding="utf-8").splitlines() if line.strip()]
    rows.sort(key=lambda r: (r["syy"], r["smtDivCd"], r["course"], r["section"], r["lab"]))
    with open(out, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    print(f"{len(rows)}행 → {out}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
