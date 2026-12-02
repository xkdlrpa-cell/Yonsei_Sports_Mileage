"""data/catalog/sls_sections.csv 의 모든 분반에 대해 probe_handbook.py --with-rank 를 묶음 단위로 돌리고
결과를 data/mileage/sls_mileage.csv 하나로 합친다.

실행: python scripts/collect/collect_cutoffs.py [--batch 6] [--pause 5]
- 한 묶음은 probe 한 번(요청 상한 = 10 + 분반 수 × 17, 간격 2초). 묶음 사이에 pause 초 쉰다.
- 어느 묶음이든 중단(403·429·5xx·상한·오류)되면 다음 묶음을 돌리지 않고 멈춘다. 재시도 없음.
- 실행 전체의 요청 상한(--max-total, 기본 1000)을 넘기 전에 멈춘다.
- 이미 끝난 분반은 data/mileage/done.txt 에 적어 두고 다시 실행하면 건너뛴다.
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


def section_codes(catalog: Path) -> list[str]:
    seen: dict[str, None] = {}
    with catalog.open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            seen[f"{r['course']}-{r['section']}-{r['lab']}"] = None
    return list(seen)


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
    args = ap.parse_args(argv)

    done_file = Path(args.out).parent / "done.txt"
    done = set(done_file.read_text(encoding="utf-8").split()) if done_file.exists() else set()
    todo = [c for c in section_codes(Path(args.catalog)) if c not in done]
    print(f"분반 {len(todo)}개 남음")
    used = 0
    for i in range(0, len(todo), args.batch):
        batch = todo[i : i + args.batch]
        budget = 10 + len(batch) * 17
        if used + budget > args.max_total:
            print(f"전체 요청 상한 {args.max_total}회에 닿아 멈춤(지금까지 최대 {used}회). 다시 실행하면 이어서 함")
            return 1
        before = set(Path(args.probe_out).glob("*")) if Path(args.probe_out).exists() else set()
        code = probe_handbook.main(
            ["--codes", *batch, "--sysinst", "H1", "--with-rank", "--max-requests", str(budget), "--out", args.probe_out]
        )
        new_dirs = sorted(set(Path(args.probe_out).glob("*")) - before)
        used += budget  # 실제 요청 수는 이보다 적거나 같다(묶음 상한을 보수적으로 더함)
        if code != 0:
            print(f"묶음 {batch} 에서 중단됨. 결과를 합치지 않고 멈춤")
            return 1
        n = merge(new_dirs, Path(args.out))
        done.update(batch)
        done_file.write_text("\n".join(sorted(done)) + "\n", encoding="utf-8")
        print(f"[{min(i + args.batch, len(todo))}/{len(todo)}] 누적 {n}행")
        time.sleep(args.pause)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
