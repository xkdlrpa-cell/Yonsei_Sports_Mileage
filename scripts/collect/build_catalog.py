"""fetch_catalog.js 가 저장한 rows-*.txt 들을 과목·분반 목록 CSV로 합친다.

실행: python scripts/collect/build_catalog.py data/catalog/raw data/catalog/sls_sections.csv
교수명·강의실 등 수강신청 판단에 필요 없는 칸은 버린다.
"""

from __future__ import annotations

import csv
import json
import os
import re
import sys
from pathlib import Path


class BuildError(Exception):
    """원본이 빠졌거나 맞지 않아 CSV를 바꾸면 안 되는 경우. 기존 파일은 그대로 둔다"""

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
        # 이 응답이 없으면 수강 제한(기타유의사항)을 복원할 수 없다. 조용히 비우지 않고 멈춘다
        raise BuildError(f"{f.name} 가 없음: 기타유의사항·폐강 여부를 읽을 수 없어 멈춤(fetch_catalog.js 를 다시 실행)")
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise BuildError(f"{f.name} 를 JSON으로 읽지 못함: {e}") from e
    rows = next((v for v in data.values() if isinstance(v, list)), None) if isinstance(data, dict) else data
    if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
        raise BuildError(f"{f.name}: 분반 목록(리스트) 형식이 아님")
    return {
        r["subjtnbCorsePrcts"]: {"remark": (r.get("atntnMattrDesc") or "").strip(), "cancelled": "Y" if str(r.get("rmvlcYn")) == "1" else ""}
        for r in rows
        if r.get("subjtnbCorsePrcts")
    }


RESTRICTION_FIELDS = ["course", "section", "syy", "smtDivCd", "kind", "label", "source"]


# 운동부 외에 다른 수강 대상(학과)이 함께 적혔는지 보는 표지
OTHER_TARGET = re.compile(r"(체육교육학과|스포츠응용산업학과)")


def restriction_rows(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    """기타유의사항 문구에서 수강 제한을 뽑는다. 문구에 있는 것만 쓰고 추정하지 않는다. 한 분반에 여러 줄이 나올 수 있다.
    - '운동부'만 대상으로 적힘 → athlete(운동부 전용)
    - '운동부'와 학과 대상이 함께 적힘(예: '운동부 학생 대상, 체육교육학과, 스포츠응용산업학과 대상') → unverified.
      운동부만 듣는다는 뜻인지 함께 듣는다는 뜻인지 문구로 정할 수 없어 운동부 전용으로 확정하지 않는다(사람이 확인)
    - '타과 … 수강불가' → major-only(체육교육·스포츠응용산업 전공자만). 위와 따로 판단해 함께 남긴다"""
    out = []
    for r in rows:
        remark = r.get("remark", "")
        term = f"{r['syy']}-{'1' if r['smtDivCd'] == '10' else '2'}"
        base = {"course": r["course"], "section": r["section"], "syy": r["syy"], "smtDivCd": r["smtDivCd"]}
        source = f"수강편람 기타유의사항 {term}: {remark}"
        if "운동부" in remark:
            if OTHER_TARGET.search(remark):
                out.append({**base, "kind": "unverified", "label": "운동부 대상 병기·확인 필요", "source": source})
            else:
                out.append({**base, "kind": "athlete", "label": "운동부 전용", "source": source})
        if "타과" in remark and "수강불가" in remark:
            out.append({**base, "kind": "major-only", "label": "체육교육·스포츠응용산업 전공자만", "source": source})
    return out


def _replace_atomically(path: Path, write) -> None:
    """임시 파일에 다 쓴 뒤에만 기존 파일을 바꾼다(중간에 실패해도 기존 파일이 반쯤 덮이지 않게)"""
    tmp = path.with_name(path.name + ".partial")
    with tmp.open("w", newline="", encoding="utf-8") as fh:
        write(fh)
    os.replace(tmp, path)


def write_restrictions(rows: list[dict[str, str]], out_dir: Path) -> int:
    """data/catalog/restrictions.csv 를 다시 쓴다. 수강편람에 없는 제한은 restrictions_manual.csv 에 근거와 함께 적으면 뒤에 붙는다.
    확인 필요(unverified) 분반을 학교에 확인했으면 restrictions_manual.csv 에 같은 과목·분반·연도·학기로 결과를 적는다.
    그러면 그 분반의 unverified 줄은 빠진다(운동부 전용이면 kind=athlete, 함께 듣는 과목이면 major-only 등)."""
    auto = restriction_rows(rows)
    manual_f = out_dir / "restrictions_manual.csv"
    manual = list(csv.DictReader(manual_f.open(encoding="utf-8"))) if manual_f.exists() else []
    key = lambda r: (r["course"], r.get("section", ""), r.get("syy", ""), r.get("smtDivCd", ""))
    resolved = {key(m) for m in manual}
    auto = [a for a in auto if not (a["kind"] == "unverified" and key(a) in resolved)]
    pending = [a for a in auto if a["kind"] == "unverified"]
    for a in pending:
        print(f"확인 필요: {a['course']}-{a['section']} {a['syy']}-{a['smtDivCd']} ({a['source']})", file=sys.stderr)

    def write(fh):
        w = csv.DictWriter(fh, fieldnames=RESTRICTION_FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(auto + manual)

    _replace_atomically(out_dir / "restrictions.csv", write)
    return len(auto) + len(manual)


def main(raw_dir: str, out: str) -> None:
    rows = []
    raw = Path(raw_dir)
    for f in sorted(raw.glob("rows-*.txt")):
        part = [parse_row(line.rstrip("\n").split("\t")) for line in f.read_text(encoding="utf-8").splitlines() if line.strip()]
        m = re.match(r"rows-(\d{4})-(.+)\.txt$", f.name)
        if not m:
            raise BuildError(f"{f.name}: 파일 이름에서 학기를 읽지 못함")
        extra = list_fields(raw, m.group(1), m.group(2))
        # 화면 행과 목록 응답이 분반 단위로 모두 맞아야 한다. 하나라도 빠지면 제한 정보가 사라질 수 있어 CSV를 바꾸지 않는다
        missing = [f"{r['course']}-{r['section']}-{r['lab']}" for r in part if f"{r['course']}-{r['section']}-{r['lab']}" not in extra]
        if missing:
            raise BuildError(f"{f.name}: 목록 응답에 없는 분반 {len(missing)}/{len(part)}개 (예: {', '.join(missing[:3])})")
        for r in part:
            r.update(extra[f"{r['course']}-{r['section']}-{r['lab']}"])
        rows += part
    # 원본 rows 파일은 커밋하지 않으므로, 이번에 받은 학기만 바꾸고 기존 CSV의 다른 학기는 그대로 둔다
    fetched = {(r["syy"], r["smtDivCd"]) for r in rows}
    if Path(out).exists():
        with open(out, encoding="utf-8") as fh:
            rows += [{k: r.get(k) or "" for k in FIELDS} for r in csv.DictReader(fh) if (r["syy"], r["smtDivCd"]) not in fetched]
    rows.sort(key=lambda r: (r["syy"], r["smtDivCd"], r["course"], r["section"], r["lab"]))

    def write(fh):
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)

    _replace_atomically(Path(out), write)
    n = write_restrictions(rows, Path(out).parent)
    print(f"{len(rows)}행 → {out}, 수강 제한 {n}줄")


if __name__ == "__main__":
    try:
        main(*sys.argv[1:3])
    except BuildError as e:
        print(f"멈춤(기존 CSV는 그대로): {e}", file=sys.stderr)
        raise SystemExit(1)
