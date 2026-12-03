export const revalidate = 3600;

import Link from "next/link";
import { buildTermRows } from "@/lib/browse";
import { loadDataset } from "@/lib/data";
import { compareTerm, termLabel } from "@/lib/mileage";
import CourseBrowser, { type CourseRow } from "./CourseBrowser";

export default async function Home() {
  const { courses, records, collectedOn, offered, catalog } = await loadDataset();
  const offeredNow = new Set(offered?.codes ?? []);
  const offeredLabel = offered ? termLabel(offered) : null;
  // 분반별로 나눈 줄(UT세미나 등)은 그 분반이 최근 학기에 열렸는지로 판단한다
  const offeredSections = new Set(
    (catalog ?? [])
      .filter((o) => offered && o.syy === offered.syy && o.smtDivCd === offered.smtDivCd && !o.cancelled)
      .map((o) => `${o.course}-${o.section}`),
  );
  const rows: CourseRow[] = buildTermRows(courses, records, catalog).map((r) => ({
    ...r,
    offeredNow: r.key === r.code ? offeredNow.has(r.code) : offeredSections.has(r.key),
  }));
  // 개설 목록도 기록도 없는 과목(예시 데이터의 과목 목록 등)은 빈 행으로 넣는다
  const seen = new Set(rows.map((r) => r.code));
  for (const c of courses) {
    if (seen.has(c.code)) continue;
    rows.push({
      key: c.code, code: c.code, name: c.name, category: c.category, grades: [], syy: 0, smtDivCd: "10", term: "–", section: null, sections: 0,
      capacity: null, applicants: null, rate: null, status: null, avg: null, avgChange: null, topicChanged: false,
      note: null, athlete: null, limits: [], topics: [], offeredNow: offeredNow.has(c.code),
    });
  }
  const years = [...new Set(rows.map((r) => r.syy).filter((y) => y > 0))].sort((a, b) => b - a);
  const terms = [...records].sort(compareTerm);
  const scope = terms.length ? `${termLabel(terms[0])} ~ ${termLabel(terms[terms.length - 1])}` : null;

  return (
    <>
      <h1>전공 과목 마일리지</h1>
      <p className="lead">
        과목마다 가장 최근에 열린 학기를 보여 주며, 연도·학기를 고르면 그 학기 기록으로 바뀝니다. <b>확정자 최저</b>는 그 학기에 수강이 확정된 학생 중 정책상 우선대상자를 뺀 학생의 가장 낮은
        마일리지입니다. 과거 관측값이라 그 값을 써도 들어간다는 보장은 없습니다(같은 값을 쓴 학생 중 일부만 확정된 학기는
        &lsquo;동점 갈림&rsquo;). <b>정원 미충족</b>은 신청자가 정원보다 적거나 같았던 학기입니다. 운동부 전용 과목은 일반 학생이 신청할 수 없어 기본으로 숨깁니다.
        {scope && (
          <>
            {" "}
            자료 범위는 {scope}
            {collectedOn && `, 수집일 ${collectedOn}`}입니다.
          </>
        )}
      </p>
      <p className="plan-entry small">
        무엇을 들어야 할지부터 정해야 한다면 <Link href="/plan">내 전공 이수계획</Link>에서 남은 전공요건과 후보 과목을 볼 수 있습니다.
      </p>
      <CourseBrowser rows={rows} offeredLabel={offeredLabel} years={years} />
    </>
  );
}
