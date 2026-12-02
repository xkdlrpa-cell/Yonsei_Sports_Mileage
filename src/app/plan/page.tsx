export const revalidate = 3600;

import type { Metadata } from "next";
import { loadDataset, readCatalogCsv, readRestrictionsCsv } from "@/lib/data";
import { recordStatus, summarizeCourses, termLabel } from "@/lib/mileage";
import { athleteRestrictions, planCoursesFromCatalog, type PlanCourse } from "@/lib/plan/catalog";
import { RULES } from "@/lib/plan/rules";
import PlanBuilder, { type MileageHint } from "./PlanBuilder";

export const metadata: Metadata = {
  title: "내 전공 이수계획 · 스응산 마일리지 도우미",
  description: "들은 전공 과목으로 남은 전공 이수요건을 점검하고, 남은 과목의 과거 마일리지 기록으로 이어 줍니다.",
};

export default async function PlanPage() {
  const { courses, records } = await loadDataset();
  const summaries = summarizeCourses(records);
  const withRecords = new Set(summaries.map((s) => s.course));
  const csv = await readCatalogCsv();
  let list: PlanCourse[] = csv
    ? planCoursesFromCatalog(csv, withRecords)
    : courses.map((c) => ({ code: c.code, name: c.name, credits: c.credits, handbookType: c.category, grades: [], terms: [], hasMileage: withRecords.has(c.code) }));
  // 규칙 파일에만 있는 인정 과목(PED)을 더한다. 학점은 규칙 파일에 적은 출처 값
  const known = new Set(list.map((c) => c.code));
  const extras = RULES.requirementSets.flatMap((s) => s.extraCourses).filter((c) => !known.has(c.code));
  list = [
    ...list,
    ...[...new Map(extras.map((c) => [c.code, c])).values()].map((c) => ({
      code: c.code, name: c.name, credits: c.credits, handbookType: "", grades: c.grades, terms: c.terms, hasMileage: false, extra: true,
    })),
  ];

  const athlete = athleteRestrictions(await readRestrictionsCsv(), csv);
  list = list.map((c) => (athlete.has(c.code) ? { ...c, athlete: athlete.get(c.code) } : c));

  const hints: Record<string, MileageHint> = {};
  for (const s of summaries) {
    hints[s.course] = {
      term: termLabel(s.latest),
      capacity: s.latest.capacity,
      applicants: s.latest.applicants,
      status: recordStatus(s.latest),
      topicChanged: s.topicChanged,
    };
  }

  return (
    <>
      <h1>내 전공 이수계획</h1>
      <p className="lead">
        들은 전공 과목을 고르면 남은 <b>전공 이수요건</b>을 보여 주고, 앞으로 들을 과목의 과거 마일리지 기록으로 이어 줍니다.
        교양·총 126학점·비교과 요건은 판정하지 않으므로 <b>졸업 가능 여부를 알려 주는 화면이 아닙니다</b>. 최종 확인은 연세포탈
        졸업 자가진단으로 해 주세요.
      </p>
      <PlanBuilder courses={list} hints={hints} rules={RULES} />
    </>
  );
}
