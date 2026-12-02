"""data/catalog/sls_sections.csv 의 모든 분반에 대해 probe_handbook.py --with-rank 를 묶음 단위로 돌리고
결과를 data/mileage/sls_mileage.csv 하나로 합친다.

실행: python scripts/collect/collect_cutoffs.py [--batch 6] [--pause 5]
- 한 묶음은 probe 한 번(요청 상한 = 10 + 분반 수 × 17, 간격 2초). 묶음 사이에 pause 초 쉰다.
- 어느 묶음이든 중단(403·429·5xx·상한·오류)되면 다음 묶음을 돌리지 않고 멈춘다. 재시도 없음.
- 실행 전체의 요청 상한(--max-total, 기본 1000)을 넘기 전에 멈춘다.
- 이미 끝난 분반은 data/mileage/done.txt 에 '분반@최근학기'로 적어 두고 다시 실행하면 건너뛴다.
  개설 목록에 새 학기가 들어오면 키가 바뀌어 모든 분반을 다시 받는다(과거 학기 결과도 함께 갱신된다).
"""

from __future__ import annotations

import argparse
import csv
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import probe_handbook  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


def section_codes(catalog: Path, term: str = "") -> list[str]:
    """개설 목록의 분반 코드. term(예: 2027-10)을 주면 그 학기에 열린 분반만"""
    seen: dict[str, None] = {}
    with catalog.open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if term and f"{r['syy']}-{r['smtDivCd']}" != term:
                continue
            seen[f"{r['course']}-{r['section']}-{r['lab']}"] = None
    return list(seen)


def sections_with_results(run_dirs: list[Path], term: str) -> set[str]:
    """이번 실행에서 그 학기 결과 행이 실제로 온 분반("학정번호-분반")"""
    got: set[str] = set()
    for d in run_dirs:
        f = d / "mileage_results.csv"
        if f.exists():
            with f.open(encoding="utf-8-sig") as fh:
                got |= {f"{r['course']}-{r['section']}" for r in csv.DictReader(fh) if f"{r['syy']}-{r['smtDivCd']}" == term}
    return got


def latest_term(catalog: Path) -> str:
    """개설 목록의 가장 최근 학기(예: '2026-20'). 완료 기록의 키에 붙여, 새 학기 목록이 들어오면 모든 분반을 다시 받게 한다."""
    order = {"10": 1, "11": 2, "20": 3, "21": 4}
    with catalog.open(encoding="utf-8") as f:
        terms = {(int(r["syy"]), r["smtDivCd"]) for r in csv.DictReader(f) if r.get("syy", "").strip()}
    if not terms:
        raise SystemExit(f"개설 목록에 학기가 없음: {catalog}")
    y, smt = max(terms, key=lambda t: (t[0], order.get(t[1], 0)))
    return f"{y}-{smt}"


def done_key(code: str, term: str) -> str:
    """완료 기록 키: 분반 + 그때의 최근 학기. 분반만 쓰면 다음 학기에 이미 받은 분반을 건너뛰어 새 결과가 빠진다."""
    return f"{code}@{term}"


def merge(run_dirs: list[Path], out: Path) -> int:
    rows: dict[tuple, dict] = {}
    if out.exists():
        with out.open(encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                rows[(r["course"], r["section"], r["syy"], r["smtDivCd"])] = r
    for d in run_dirs:
        f = d / "mileage_results.csv"
        if f.exists():
            with f.open(encoding="utf-8-sig") as fh:
                for r in csv.DictReader(fh):
                    rows[(r["course"], r["section"], r["syy"], r["smtDivCd"])] = r
    out.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted(rows.values(), key=lambda r: (r["course"], r["section"], r["syy"], r["smtDivCd"]))
    with out.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=probe_handbook.CSV_HEADER)
        w.writeheader()
        # 공개 파일이므로 소수 신청 학기의 개인 값은 비운다(probe_handbook.public_row)
        w.writerows({k: r.get(k, "") for k in probe_handbook.CSV_HEADER} for r in map(probe_handbook.public_row, ordered))
    return len(ordered)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--catalog", default=str(ROOT / "data/catalog/sls_sections.csv"))
    ap.add_argument("--out", default=str(ROOT / "data/mileage/sls_mileage.csv"))
    ap.add_argument("--probe-out", default=str(ROOT / "data/probe/collect"))
    ap.add_argument("--batch", type=int, default=6)
    ap.add_argument("--pause", type=float, default=5.0)
    ap.add_argument("--max-total", type=int, default=1000, help="이번 실행 전체의 요청 상한(묶음마다의 상한과 별개)")
    ap.add_argument("--only-term", default="", help="이 학기 결과만 받는다(예: 2027-10). 완료 기록 키도 이 학기 기준이 된다")
    args = ap.parse_args(argv)

    done_file = Path(args.out).parent / "done.txt"
    done = set(done_file.read_text(encoding="utf-8").split()) if done_file.exists() else set()
    # 학기 하나만 받을 때는 완료 키를 '결과 학기'로 둔다. 개설 목록이 같아도 결과 수집 회차가 다르면 다시 받게
    term = f"{args.only_term}-results" if args.only_term else latest_term(Path(args.catalog))
    todo = [c for c in section_codes(Path(args.catalog), args.only_term) if done_key(c, term) not in done]
    print(f"분반 {len(todo)}개 남음")
    used = 0
    for i in range(0, len(todo), args.batch):
        batch = todo[i : i + args.batch]
        budget = 10 + len(batch) * (4 if args.only_term else 17)  # 학기 하나면 분반당 학기 목록·결과·순위 3회
        if used + budget > args.max_total:
            print(f"전체 요청 상한 {args.max_total}회에 닿아 멈춤(지금까지 최대 {used}회). 다시 실행하면 이어서 함")
            return 1
        before = set(Path(args.probe_out).glob("*")) if Path(args.probe_out).exists() else set()
        code = probe_handbook.main(
            ["--codes", *batch, "--sysinst", "H1", "--with-rank", "--max-requests", str(budget), "--out", args.probe_out]
            + (["--only-term", args.only_term] if args.only_term else [])
        )
        new_dirs = sorted(set(Path(args.probe_out).glob("*")) - before)
        used += budget  # 실제 요청 수는 이보다 적거나 같다(묶음 상한을 보수적으로 더함)
        if code != 0:
            print(f"묶음 {batch} 에서 중단됨. 결과를 합치지 않고 멈춤")
            return 1
        n = merge(new_dirs, Path(args.out))
        if args.only_term:
            # 결과가 아직 안 나온 분반은 완료로 적지 않는다(결과 공개 전에 돌았으면 다음 실행에서 다시 받게)
            got = sections_with_results(new_dirs, args.only_term)
            done.update(done_key(c, term) for c in batch if "-".join(c.split("-")[:2]) in got)
        else:
            done.update(done_key(c, term) for c in batch)
        done_file.write_text("\n".join(sorted(done)) + "\n", encoding="utf-8")
        print(f"[{min(i + args.batch, len(todo))}/{len(todo)}] 누적 {n}행")
        time.sleep(args.pause)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
