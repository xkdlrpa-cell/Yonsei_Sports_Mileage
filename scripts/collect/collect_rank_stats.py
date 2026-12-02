"""data/mileage/sls_mileage.csv 의 모든 행(과목·분반·학기)에 대해 순위 조회를 한 번씩 하고
집계값만 data/mileage/sls_rank_stats.csv 에 남긴다. 학생 단위 행은 메모리에서 집계한 뒤 버린다.

남기는 값(행마다)
  rankRows        순위 응답 행 수(신청 인원과 같아야 정상)
  admittedCount   수강여부 'Y' 인원
  tiedAtCutoff    확정자 최저 마일리지와 같은 값을 쓴 전체 인원(정원 초과 학기만)
  tiedAdmitted    그중 확정된 인원
  cutoffMlg       우선대상자를 뺀 확정자 최저(웹사이트가 sls_mileage.csv 의 값과 같은지 대조)
  priorityAdmitted  확정자 중 비고에 '*'(학과·대학·학교 정책상 우선대상자)가 있는 인원
  majorAdmitted / majorCutoffMlg   전공자(복수전공 포함) 확정 인원과 최저
  otherAdmitted / otherCutoffMlg   비전공자 확정 인원과 최저
                  두 집단 중 하나라도 3명 미만이면 두 최저를 모두 비운다(빼 보기로 개인 값이 드러나지 않게)

실행: python scripts/collect/collect_rank_stats.py [--max-requests 450]
- 요청 간격 2초, 403·429·5xx·상한에서 멈춘다. 재시도 없음. 이미 받은 행은 건너뛰므로 다시 실행하면 이어서 한다.
"""

from __future__ import annotations

import argparse
import csv
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from handbook_client import CourseKey, HandbookClient, StopCollecting  # noqa: E402
from probe_handbook import aggregate_rank  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
KEY = ("course", "section", "syy", "smtDivCd")
FIELDS = [
    *KEY,
    "rankRows",
    "admittedCount",
    "cutoffMlg",
    "priorityAdmitted",
    "tiedAtCutoff",
    "tiedAdmitted",
    "majorAdmitted",
    "majorCutoffMlg",
    "otherAdmitted",
    "otherCutoffMlg",
    "checkedOn",
]


def stats_row(key: tuple[str, ...], agg: dict, checked_on: str) -> dict[str, object]:
    blank = lambda v: "" if v is None else v  # noqa: E731
    return {
        **dict(zip(KEY, key)),
        "rankRows": agg["rows"],
        "admittedCount": agg["admittedCount"],
        "cutoffMlg": blank(agg["cutoffMlg"]),
        "priorityAdmitted": agg["priorityAdmitted"],
        "tiedAtCutoff": blank(agg["tiedAtCutoff"]),
        "tiedAdmitted": blank(agg["tiedAdmitted"]),
        "majorAdmitted": agg["majorAdmitted"],
        "majorCutoffMlg": blank(agg["majorCutoffMlg"]),
        "otherAdmitted": agg["otherAdmitted"],
        "otherCutoffMlg": blank(agg["otherCutoffMlg"]),
        "checkedOn": checked_on,
    }


def write_rows(out: Path, rows: dict[tuple, dict]) -> None:
    tmp = out.with_suffix(".tmp")
    with tmp.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, extrasaction="ignore")  # 예전 열은 버린다
        w.writeheader()
        w.writerows(rows[k] for k in sorted(rows))
    tmp.replace(out)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mileage", default=str(ROOT / "data/mileage/sls_mileage.csv"))
    ap.add_argument("--catalog", default=str(ROOT / "data/catalog/sls_sections.csv"))
    ap.add_argument("--out", default=str(ROOT / "data/mileage/sls_rank_stats.csv"))
    ap.add_argument("--max-requests", type=int, default=450)
    ap.add_argument("--delay", type=float, default=2.0)
    ap.add_argument("--refetch", choices=["none", "oversubscribed", "since", "keys"], default="none",
                    help="이미 받은 행도 다시 받기: oversubscribed=정원 초과 학기 전부, since=--since 학기부터")
    ap.add_argument("--since", default="", help="--refetch since 와 함께. 예: 2026-20")
    ap.add_argument("--keys", nargs="*", default=[], help="--refetch keys 와 함께. 예: SLS2002-26-2026-10")
    args = ap.parse_args(argv)

    with open(args.catalog, encoding="utf-8") as f:
        lab = {(r["course"], r["section"]): r["lab"] for r in csv.DictReader(f)}
    with open(args.mileage, encoding="utf-8-sig") as f:
        mileage = list(csv.DictReader(f))
    out = Path(args.out)
    rows: dict[tuple, dict] = {}
    if out.exists():
        with out.open(encoding="utf-8") as f:
            rows = {tuple(r[k] for k in KEY): r for r in csv.DictReader(f)}
    def refetch(m: dict) -> bool:
        if args.refetch == "oversubscribed":
            return int(m["applicants"]) > int(m["capacity"]) > 0
        if args.refetch == "since" and args.since:
            y, smt = args.since.split("-")
            return (int(m["syy"]), m["smtDivCd"]) >= (int(y), smt)
        if args.refetch == "keys":
            return "-".join(m[k] for k in KEY) in args.keys
        return False

    todo = [m for m in mileage if tuple(m[k] for k in KEY) not in rows or refetch(m)]
    print(f"{len(todo)}행 남음(전체 {len(mileage)})")

    client = HandbookClient(delay_sec=args.delay, max_requests=args.max_requests)
    today = date.today().isoformat()
    try:
        client.open_session()
        for i, m in enumerate(todo, 1):
            key = tuple(m[k] for k in KEY)
            course = CourseKey(m["course"], m["section"], lab.get((m["course"], m["section"]), "00"), "H1")
            agg = aggregate_rank(client.mileage_rank(course, m["syy"], m["smtDivCd"]), m["capacity"], m["applicants"])
            row = stats_row(key, agg, today)
            if int(m["applicants"]) <= 3:
                # 공개 결과 CSV(public_row)에서 확정자 최저를 비우는 소수 신청 학기는 여기서도 값과 동점 인원을 비운다
                row.update(cutoffMlg="", tiedAtCutoff="", tiedAdmitted="", majorCutoffMlg="", otherCutoffMlg="")
            rows[key] = row
            if agg["personalFieldsSeen"]:
                print(f"경고: 개인 식별 필드 {agg['personalFieldsSeen']} (저장하지 않음)")
            if i % 20 == 0:
                write_rows(out, rows)
                print(f"[{i}/{len(todo)}]")
    except StopCollecting as exc:
        write_rows(out, rows)
        print(f"중단: {exc}. 받은 {len(rows)}행은 저장함")
        return 1
    write_rows(out, rows)
    print(f"완료: {len(rows)}행, 요청 {client.request_count}회")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
