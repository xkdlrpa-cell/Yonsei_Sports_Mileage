import { SEMESTER_LABEL, type MileageRecord, type SemesterCode, type TermKey } from "./types";

const SEMESTER_ORDER: Record<SemesterCode, number> = { "10": 1, "11": 2, "20": 3, "21": 4 };

/** 학기를 시간 순서로 비교한다. 같은 해 안에서는 1학기 → 여름 → 2학기 → 겨울 */
export function compareTerm(a: TermKey, b: TermKey): number {
  if (a.syy !== b.syy) return a.syy - b.syy;
  return SEMESTER_ORDER[a.smtDivCd] - SEMESTER_ORDER[b.smtDivCd];
}

export function termLabel(t: TermKey): string {
  return `${t.syy} ${SEMESTER_LABEL[t.smtDivCd]}`;
}

/** 경쟁률 = 신청 인원 / 정원. 정원이 0 이하면 계산하지 않는다(null) */
export function competitionRate(r: Pick<MileageRecord, "applicants" | "capacity">): number | null {
  if (!(r.capacity > 0)) return null;
  return Math.round((r.applicants / r.capacity) * 100) / 100;
}

/** 정원 초과 여부. 미달이면 마일리지와 상관없이 신청자 전원이 들어갈 수 있었던 학기다 */
export function isOversubscribed(r: Pick<MileageRecord, "applicants" | "capacity">): boolean {
  return r.capacity > 0 && r.applicants > r.capacity;
}

/** 한 과목(모든 분반)의 기록을 학기 순으로 정렬해 돌려준다 */
export function courseTrend(records: MileageRecord[], course: string, section?: string): MileageRecord[] {
  return records
    .filter((r) => r.course === course && (section === undefined || r.section === section))
    .sort((a, b) => compareTerm(a, b) || a.section.localeCompare(b.section));
}

export interface CourseSummary {
  course: string;
  latest: MileageRecord;
  latestRate: number | null;
  terms: number;
  /** 최근 학기 평균 마일리지 - 같은 분반이 직전에 열린 학기의 평균 마일리지 (둘 다 있을 때만).
   *  직전 개설 학기는 바로 앞 학기가 아닐 수 있다(1학기만 열리는 과목은 1년 전). */
  avgChange: number | null;
}

/** 과목별 최근 학기 요약. 최근 학기에 분반이 여럿이면 경쟁률이 가장 높은 분반을 대표로 쓴다 */
export function summarizeCourses(records: MileageRecord[]): CourseSummary[] {
  const byCourse = new Map<string, MileageRecord[]>();
  for (const r of records) {
    const list = byCourse.get(r.course) ?? [];
    list.push(r);
    byCourse.set(r.course, list);
  }
  const out: CourseSummary[] = [];
  for (const [course, list] of byCourse) {
    const sorted = [...list].sort(compareTerm);
    const last = sorted[sorted.length - 1];
    const latestTerm = sorted.filter((r) => compareTerm(r, last) === 0);
    const latest = latestTerm.reduce((best, r) =>
      (competitionRate(r) ?? -1) > (competitionRate(best) ?? -1) ? r : best,
    );
    const prev = sorted.filter((r) => compareTerm(r, latest) < 0 && r.section === latest.section).pop();
    const avgChange =
      prev && prev.avgMlg !== null && latest.avgMlg !== null ? Math.round((latest.avgMlg - prev.avgMlg) * 10) / 10 : null;
    const terms = new Set(sorted.map((r) => `${r.syy}-${r.smtDivCd}`)).size;
    out.push({ course, latest, latestRate: competitionRate(latest), terms, avgChange });
  }
  return out.sort((a, b) => (b.latestRate ?? -1) - (a.latestRate ?? -1) || a.course.localeCompare(b.course));
}

/** 커트라인 표시값: 집계된 값이 있으면 그 숫자, 정원 미달이면 "미달", 정원 초과인데 집계가 없으면 "–" */
export function cutoffText(r: Pick<MileageRecord, "applicants" | "capacity" | "cutoffMlg">): string {
  if (r.cutoffMlg !== null) return String(r.cutoffMlg);
  return isOversubscribed(r) ? "–" : "미달";
}
