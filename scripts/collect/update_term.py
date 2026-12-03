"""학기 하나를 갱신하는 정기 수집 진입점. 정기 작업(학기마다)이 이 스크립트 하나만 실행한다.

  python scripts/collect/update_term.py --term 2027-1 --catalog-only   # 수강신청 전: 개설 목록만
  python scripts/collect/update_term.py --term 2027-1                  # 수강신청 결과가 나온 뒤: 목록 + 결과 + 순위 집계

--term 을 빼면 오늘 날짜로 정한다(1~6월 → 그해 1학기, 7~12월 → 그해 2학기).
모든 단계는 기존 규칙을 그대로 따른다: 요청 간격 2초, 학교 서버가 거절하면 재시도 없이 멈춤(세부 기준은 docs/DATA_POLICY.md 갱신 절), 학생 단위 행 저장 안 함.
한 단계라도 실패하면 뒤 단계를 하지 않고 1을 돌려준다. 결과 파일 커밋·PR은 실행한 쪽이 한다.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SMT = {"1": "10", "2": "20"}


def default_term(today: date) -> str:
    return f"{today.year}-{1 if today.month <= 6 else 2}"


def steps(term: str, catalog_only: bool) -> list[list[str]]:
    year, half = term.split("-")
    code = f"{year}-{SMT[half]}"
    py = sys.executable
    run = [
        ["node", "scripts/collect/fetch_catalog.js", year, f"{half}학기", "data/catalog/raw"],
        # 방금 받은 학기 원본만 읽는다(로컬에 남은 예전 원본 파일 때문에 멈추지 않게)
        [py, "scripts/collect/build_catalog.py", "data/catalog/raw", "data/catalog/sls_sections.csv", f"{year}-{half}학기"],
    ]
    if not catalog_only:
        run += [
            [py, "scripts/collect/collect_cutoffs.py", "--only-term", code],
            [py, "scripts/collect/collect_rank_stats.py", "--refetch", "since", "--since", code],
        ]
    return run


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--term", default="", help="예: 2027-1, 2027-2(정규학기만)")
    ap.add_argument("--catalog-only", action="store_true", help="개설 목록만 받는다(결과가 아직 없을 때)")
    args = ap.parse_args(argv)
    term = args.term or default_term(date.today())
    if term.split("-")[-1] not in SMT:
        print(f"정규학기만 지원: {term}")
        return 2
    for cmd in steps(term, args.catalog_only):
        print("$", " ".join(cmd), flush=True)
        if subprocess.run(cmd, cwd=ROOT).returncode != 0:
            print(f"실패해서 멈춤: {' '.join(cmd)}")
            return 1
    print(f"완료: {term}{' 개설 목록' if args.catalog_only else ''}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
