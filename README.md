# 스응산 마일리지 도우미

연세대학교 스포츠응용산업학과 학생을 위한 마일리지 수강신청 도우미. 전공 과목의 과거 마일리지 결과와 학기별 추이를 보여 준다. 학교 공식 서비스가 아니다.

기획은 [docs/PLAN.md](docs/PLAN.md)에 있다.

## 화면

| 주소 | 내용 |
|---|---|
| `/` | 전공 과목 목록. 검색·종별 필터·정렬·정원 초과만 보기. 최근 학기 정원·신청·경쟁률·확정자 최저·평균, 같은 분반 직전 개설 대비 변화. 기록 없는 과목도 표시 |
| `/courses/[학정번호]` | 분반 선택(주제·최근 결과 표시), 학기별 추이 그래프(평균·확정자 최저, 미개설·주제 변경 학기에서 끊김), 학기별 기록(주제, 동점, 전공/비전공 확정자 최저) |
| `/about` | 데이터 출처와 주의 사항 |

졸업요건 체크, 학년별 로드맵은 2단계에서 추가한다.

## 핵심 규칙

경쟁률은 신청 인원 ÷ 정원이며 정원이 0이면 표시하지 않는다. "확정자 최저"는 수강편람 순위 표에서 수강여부가 Y인 학생 중 정책상 우선대상자를 뺀 최저 마일리지이며 정원 초과 학기에만 있다. 그 밖의 학기는 정원 미충족, 정원 미충족·미확정 N명, 정원 없음, 신청 없음, 확인 필요로 나누고, 확정 인원≠정원 같은 불일치는 "검증 필요"로 표시한다(`recordStatus`). 학기는 1학기 → 여름계절 → 2학기 → 겨울계절 순서다. 한 과목에 분반이 여럿이면 최근 학기에서 경쟁률이 가장 높은 분반을 대표로 보여 주고, "직전 개설 대비"는 같은 분반이 직전에 열린 학기의 평균 마일리지와 비교하며, 그 학기에 결과가 없으면 비교하지 않는다. 규칙은 `src/lib/mileage.ts`, 테스트는 `src/lib/mileage.test.ts`에 있다.

## 데이터

환경변수가 없으면 수집한 실제 데이터(`data/catalog/sls_sections.csv` + `data/mileage/sls_mileage.csv`)로 동작한다. 이 두 파일이 없으면 `data/sample/*.csv`의 예시 데이터를 쓰고 화면 위에 예시 데이터라는 안내가 뜬다(예시 과목은 `EX`로 시작).

실제 데이터는 연세포탈 수강편람(로그인 없이 공개)에서 가져온다. 수집 스크립트는 `scripts/collect/`에 있으며 정섭의 맥에서 실행한다.

| 파일 | 역할 |
|---|---|
| `scripts/collect/handbook_client.py` | 요청 간격·상한·실패 시 정지(403·429·5xx) 규칙을 지키는 최소 클라이언트 |
| `scripts/collect/probe_handbook.py` | "마일" 열의 정체와 과거 학기 조회 가능 여부를 확인하는 탐색 스크립트 |
| `scripts/collect/fetch_catalog.js` | 수강편람 화면을 실제 브라우저(Playwright)로 열어 스응산 개설 과목 목록을 읽음 |
| `scripts/collect/build_catalog.py` | 읽은 목록을 `data/catalog/sls_sections.csv`(학기·학정번호·분반·학년·종별·학점·과목명·평가방식)로 정리 |
| `scripts/collect/collect_cutoffs.py` | 목록의 모든 분반 결과·확정자 최저 수집 → `data/mileage/sls_mileage.csv` |
| `scripts/collect/collect_rank_stats.py` | 결과의 모든 행에 순위 조회 1회씩, 집계값만 `data/mileage/sls_rank_stats.csv`에 저장(확정 인원, 동점, 전공/비전공 확정자 최저, 3명 미만 집단은 최저 숨김) |
| `scripts/collect/test_handbook.py` | 네트워크 없이 도는 단위 테스트 |

CSV 열(`mileage.csv`): `course, section, syy, smtDivCd, capacity, applicants, majorQuota, maxBid, minMlg, avgMlg, maxMlg`. 학기 코드는 10(1학기), 11(여름), 20(2학기), 21(겨울)이다. 탐색 스크립트의 `mileage_results.csv`도 같은 열로 저장된다. 잘못된 값(빈 분반, 음수, 범위 밖 연도, 알 수 없는 학기, 같은 과목·분반·학기 중복, 최저>최고)은 읽을 때 행 번호와 함께 거절한다.

학생 개인정보(학번·이름)는 수집하지 않는다. 학생별 순위는 `--with-rank`를 줄 때만 받아 커트라인 집계값(`cutoffs.csv`)만 남기고 원본 행은 저장하지 않는다.

## 세팅

```bash
npm install
cp .env.example .env.local   # Supabase를 쓸 때만 값 입력. 비워 두면 CSV로 동작
```

Supabase를 쓸 때는 `supabase/migrations/0001_init.sql`을 적용한다. 공개 키로는 읽기만 되고(RLS), 모든 변경은 `audit_log`에 자동 기록된다. 다만 Supabase 모드는 아직 지원하지 않는 것으로 본다. 분반 주제, 개설 목록(결과 없음/미개설 구분), 결과와 순위 집계의 숫자 대조가 CSV 모드에만 있다. 운영은 CSV 모드로 한다.

## 실행 명령

```bash
npm run dev        # http://localhost:3000
npm test           # 규칙·CSV 검증 테스트(Vitest)
npm run test:py    # 수집 스크립트 단위 테스트
npm run test:e2e   # 화면 스모크 테스트(375px·PC, axe 접근성 검사 포함). 서버를 먼저 띄우고 BASE_URL 지정, 브라우저는 npx playwright install chromium
npm run build
npm run lint

# 맥에서 수강편람 탐색(pip install -r requirements.txt, 예: conda activate nba_env)
python scripts/collect/probe_handbook.py
python scripts/collect/probe_handbook.py --codes 학정번호-01-00 학정번호-01-00
python scripts/collect/probe_handbook.py --codes SLS2002-01-00 --sysinst H1 --with-rank   # 커트라인 집계
```

탐색 결과는 `data/probe/<시각>/`에 저장되고 커밋되지 않는다.

```bash
# 개설 과목 목록(학기마다 한 번). 원본 rows 파일은 교수명·강의실이 있어 커밋하지 않는다
node scripts/collect/fetch_catalog.js 2026 2학기 data/catalog/raw   # 총건수와 읽은 행 수가 다르면 실패하고 기존 파일을 건드리지 않음
python scripts/collect/build_catalog.py data/catalog/raw data/catalog/sls_sections.csv

# 목록의 모든 분반 결과·커트라인 수집(6분반씩, 2초 간격, 차단 시 중단, 끝난 분반은 건너뜀)
python scripts/collect/collect_cutoffs.py

# 순위 집계(행마다 1회, 2초 간격, 상한 450회, 이어서 실행 가능)
python scripts/collect/collect_rank_stats.py

# 정기 갱신(학기 하나). 위 단계를 차례로 돌리고, 결과 조회는 그 학기만 한다
python scripts/collect/update_term.py --term 2027-1 --catalog-only   # 수강신청 전: 개설 목록만
python scripts/collect/update_term.py --term 2027-1                  # 결과가 나온 뒤: 목록 + 결과 + 순위 집계
```

정기 작업이 1월·7월 말에 개설 목록을, 3월·9월 하순에 결과를 받아 PR로 올린다. 수강신청 집중 기간(2월·8월)에는 돌지 않는다.
