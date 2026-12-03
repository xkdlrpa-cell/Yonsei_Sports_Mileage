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
  /** 직전 개설 학기와 주제(학기별 교과목명)가 달라 평균 변화를 계산하지 않았으면 true */
  topicChanged: boolean;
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
    // 주제가 바뀐 분반끼리는 다른 수업이므로 비교하지 않는다(상세 차트와 같은 기준)
    const topicChanged = !!prev && topicDiffers(prev.topic, latest.topic);
    const avgChange =
      prev && sameTopic(prev.topic, latest.topic) && prev.avgMlg !== null && latest.avgMlg !== null
        ? Math.round((latest.avgMlg - prev.avgMlg) * 10) / 10
        : null;
    const terms = new Set(sorted.map((r) => `${r.syy}-${r.smtDivCd}`)).size;
    out.push({ course, latest, latestRate: competitionRate(latest), terms, avgChange, topicChanged });
  }
  return out.sort((a, b) => (b.latestRate ?? -1) - (a.latestRate ?? -1) || a.course.localeCompare(b.course));
}

export type StatusKind = "cutoff" | "provisional" | "open" | "open-unconfirmed" | "no-capacity" | "no-applicants" | "unknown";

export interface RecordStatus {
  kind: StatusKind;
  /** 표에 넣을 짧은 글자: 숫자 또는 상태 이름 */
  text: string;
  /** 동점 안내. 확정자 최저와 같은 값을 쓴 사람 중 일부만 확정됐을 때 */
  tie: string | null;
  /** 자료끼리 맞지 않을 때의 경고(검증 필요) */
  warning: string | null;
}

/** 우선대상자 안내. 확정자 최저는 이들을 빼고 계산했다 */
export function priorityNote(r: Pick<MileageRecord, "rank">): string | null {
  const n = r.rank?.priorityAdmitted ?? 0;
  return n > 0 ? `정책상 우선대상자 ${n}명은 마일리지와 별개로 확정돼 확정자 최저 계산에서 뺐습니다` : null;
}

/**
 * 한 학기 기록의 상태.
 * - 정원 0 또는 없음: "정원 없음"(경쟁률·확정자 최저를 계산하지 않음)
 * - 신청 0: "신청 없음"
 * - 정원 초과 + 확정자 최저 있음: 그 숫자
 * - 정원 초과인데 확정자 최저 없음: "확인 필요"
 * - 정원 초과이고 숫자는 있지만 검증(확정 인원·순위 표 인원·두 파일 대조)을 못 했거나 실패: 잠정 숫자(검증 필요)
 * - 신청 < 정원: "정원 미충족", 신청 = 정원: "정원과 동일"(빈자리는 없지만 경쟁도 없었음).
 *   순위 자료에서 확정되지 않은 신청자가 있으면 "…·미확정 N명"
 *   (마일리지와 다른 사유, 예를 들어 학점 초과나 시간 중복으로 빠졌을 수 있다)
 */
export function recordStatus(
  r: Pick<MileageRecord, "applicants" | "capacity" | "cutoffMlg" | "rank" | "rankMismatch" | "rankMissing">,
): RecordStatus {
  const rank = r.rank ?? null;
  const warnings: string[] = [];
  if (r.rankMismatch) warnings.push("순위 집계와 마일리지 결과의 확정자 최저가 맞지 않음");
  if (rank && rank.rankRows !== r.applicants) warnings.push(`순위 표 ${rank.rankRows}명과 신청 인원 ${r.applicants}명이 다름`);
  if (!(r.capacity > 0)) {
    return { kind: "no-capacity", text: "정원 없음", tie: null, warning: warnings[0] ?? null };
  }
  if (r.applicants === 0) return { kind: "no-applicants", text: "신청 없음", tie: null, warning: warnings[0] ?? null };
  if (isOversubscribed(r)) {
    // 우선대상자(비고 '*')는 정원 안에 들어가기도 하고 정원 밖으로 더해지기도 한다(2026-12-02 실측). 둘 중 하나면 정상
    if (rank && rank.admittedCount !== r.capacity && rank.admittedCount - rank.priorityAdmitted !== r.capacity) {
      warnings.push(`확정 ${rank.admittedCount}명(우선대상자 ${rank.priorityAdmitted}명 포함)이 정원 ${r.capacity}명과 맞지 않음`);
    }
    // 순위 집계를 받는 자료(수집 CSV)인데 이 학기 행이 없으면, 확정 인원·순위 표 인원을 대조하지 못한 숫자다
    if (!rank && r.rankMissing) warnings.push("순위 집계가 없어 확정 인원과 순위 표 인원을 대조하지 못함");
    if (r.cutoffMlg === null) return { kind: "unknown", text: "확인 필요", tie: null, warning: warnings[0] ?? null };
    // 검증이 끝나지 않은 숫자는 정상 값과 구분한다(정렬·차트에서 빠짐)
    if (warnings.length) return { kind: "provisional", text: `${r.cutoffMlg}`, tie: null, warning: warnings[0] };
    let tie: string | null = null;
    if (rank && rank.tiedAtCutoff !== null && rank.tiedAdmitted !== null && rank.tiedAtCutoff > rank.tiedAdmitted) {
      tie = `${r.cutoffMlg} 마일리지를 쓴 ${rank.tiedAtCutoff}명 중 ${rank.tiedAdmitted}명만 확정`;
    }
    return { kind: "cutoff", text: String(r.cutoffMlg), tie, warning: warnings[0] ?? null };
  }
  if (rank && rank.admittedCount < Math.min(rank.rankRows, r.applicants)) {
    // 순위 표 인원과 신청 인원이 다르면 미확정 인원 수를 믿을 수 없어 숫자를 빼고 표시한다
    const base = r.applicants === r.capacity ? "정원과 동일" : "정원 미충족";
    const text = rank.rankRows === r.applicants ? `${base}·미확정 ${r.applicants - rank.admittedCount}명` : `${base}·미확정자 있음`;
    return { kind: "open-unconfirmed", text, tie: null, warning: warnings[0] ?? null };
  }
  if (r.applicants === r.capacity) return { kind: "open", text: "정원과 동일", tie: null, warning: warnings[0] ?? null };
  return { kind: "open", text: "정원 미충족", tie: null, warning: warnings[0] ?? null };
}

/** 정규학기(1·2학기)를 first 부터 last 까지 빠짐없이 늘어놓는다. 계절학기 기록이 있으면 그 학기도 넣는다 */
export function termRange(records: TermKey[]): TermKey[] {
  if (!records.length) return [];
  const sorted = [...records].sort(compareTerm);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const out: TermKey[] = [];
  for (let y = first.syy; y <= last.syy; y++) {
    for (const smt of ["10", "11", "20", "21"] as SemesterCode[]) {
      const t = { syy: y, smtDivCd: smt };
      if (compareTerm(t, first) < 0 || compareTerm(t, last) > 0) continue;
      const seasonal = smt === "11" || smt === "21";
      if (seasonal && !records.some((r) => compareTerm(r, t) === 0)) continue;
      out.push(t);
    }
  }
  return out;
}

const normTopic = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, "").toLowerCase();

/**
 * 주제 비교용: 띄어쓰기·대소문자 차이는 같은 주제로 본다.
 * 한쪽이라도 주제를 모르면 false 다(같다는 근거가 없음). "바뀌었다"고 말하려면 topicDiffers 를 쓴다.
 */
export function sameTopic(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!normTopic(a) && !!normTopic(b) && normTopic(a) === normTopic(b);
}

/** 두 주제를 모두 알고, 서로 다를 때만 true. 모르는 쪽이 있으면 바뀌었다고도 같다고도 하지 않는다 */
export function topicDiffers(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!normTopic(a) && !!normTopic(b) && normTopic(a) !== normTopic(b);
}

/** 차트 아래에 쓰는 짧은 상태 이름 */
export function shortStatus(st: RecordStatus): string {
  switch (st.kind) {
    case "cutoff":
      return st.text;
    case "provisional":
      return "검증 필요";
    case "open":
    case "open-unconfirmed":
      return st.text.startsWith("정원과 동일") ? "정원 동일" : "미충족";
    case "no-capacity":
      return "정원 없음";
    case "no-applicants":
      return "신청 없음";
    default:
      return "확인 필요";
  }
}
