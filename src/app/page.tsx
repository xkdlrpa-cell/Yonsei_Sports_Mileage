export const revalidate = 3600;

import Link from "next/link";
import { loadDataset } from "@/lib/data";
import { compareTerm, recordStatus, summarizeCourses, termLabel } from "@/lib/mileage";
import CourseBrowser, { type CourseRow } from "./CourseBrowser";

export default async function Home() {
  const { courses, records, collectedOn, offered, sectionNames } = await loadDataset();
  const offeredNow = new Set(offered?.codes ?? []);
  const offeredLabel = offered ? termLabel(offered) : null;
  const byCode = new Map(courses.map((c) => [c.code, c]));
  const summaries = summarizeCourses(records);
  // 검색용: 분반별 최근 주제(UT세미나처럼 분반마다 주제가 다른 과목). 과목명과 같은 이름은 뺀다
  const topicsOf = (code: string) =>
    Object.entries(sectionNames)
      .filter(([k, name]) => k.startsWith(`${code}-`) && name !== byCode.get(code)?.name)
      .map(([k, name]) => ({ section: k.slice(code.length + 1), name }));
  const sectionCount = (code: string) => new Set(records.filter((r) => r.course === code).map((r) => r.section)).size;

  const rows: CourseRow[] = summaries.map((s) => {
    const c = byCode.get(s.course);
    return {
      code: s.course,
      name: c?.name ?? s.course,
      category: c?.category ?? "기타",
      section: s.latest.section,
      term: termLabel(s.latest),
      capacity: s.latest.capacity,
      applicants: s.latest.applicants,
      rate: s.latestRate,
      status: recordStatus(s.latest),
      avg: s.latest.avgMlg,
      avgChange: s.avgChange,
      topicChanged: s.topicChanged,
      topics: topicsOf(s.course),
      sections: sectionCount(s.course),
      offeredNow: offeredNow.has(s.course),
    };
  });
  // 개설 목록에는 있는데 마일리지 기록이 없는 과목도 보여 준다(신청이 없었거나 조회되지 않은 과목)
  const withRecords = new Set(rows.map((r) => r.code));
  for (const c of courses) {
    if (withRecords.has(c.code)) continue;
    rows.push({
      code: c.code, name: c.name, category: c.category, section: null, term: null, capacity: null,
      applicants: null, rate: null, status: null, avg: null, avgChange: null, topicChanged: false, topics: [], sections: 0, offeredNow: offeredNow.has(c.code),
    });
  }
  const terms = [...records].sort(compareTerm);
  const scope = terms.length ? `${termLabel(terms[0])} ~ ${termLabel(terms[terms.length - 1])}` : null;

  return (
    <>
      <h1>전공 과목 마일리지</h1>
      <p className="lead">
        과목마다 가장 최근에 열린 학기를 보여 줍니다. <b>확정자 최저</b>는 그 학기에 수강이 확정된 학생 중 가장 낮은
        마일리지입니다. 과거 관측값이라 그 값을 써도 들어간다는 보장은 없습니다(같은 값을 쓴 학생 중 일부만 확정된 학기는
        &lsquo;동점 갈림&rsquo;). <b>정원 미충족</b>은 신청자가 정원보다 적거나 같았던 학기입니다.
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
      <CourseBrowser rows={rows} offeredLabel={offeredLabel} />
    </>
  );
}
