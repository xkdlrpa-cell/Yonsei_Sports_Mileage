import { compareTerm, competitionRate, recordStatus, sameTopic, termLabel, type RecordStatus } from "./mileage";
import type { Course, MileageRecord, Offering, SemesterCode, TermKey } from "./types";

/** 과목 하나의 학기 하나. 첫 화면은 이 행들 중 필터에 맞는 학기를 과목마다 하나씩 고른다 */
export interface TermRow {
  code: string;
  name: string;
  category: string;
  /** 그 학기 개설 목록의 권장 학년. 모르면 null */
  grade: number | null;
  syy: number;
  smtDivCd: SemesterCode;
  term: string;
  /** 대표 분반(경쟁률이 가장 높은 분반). 결과가 없으면 첫 개설 분반, 그것도 없으면 null */
  section: string | null;
  /** 그 학기 분반 수(개설 목록 기준, 없으면 결과 기준) */
  sections: number;
  capacity: number | null;
  applicants: number | null;
  rate: number | null;
  status: RecordStatus | null;
  avg: number | null;
  /** 같은 분반의 직전 개설 학기 대비 평균 변화 */
  avgChange: number | null;
  topicChanged: boolean;
  /** 결과가 없는 이유. 폐강 / 결과 발표 전 / 결과 없음 */
  note: "폐강" | "결과 발표 전" | "결과 없음" | null;
  /** 운동부 전용: 그 학기 모든 분반이면 all, 일부 분반이면 some */
  athlete: "all" | "some" | null;
  /** 학과 제한 등 운동부 외 제한(화면 문구) */
  limits: string[];
  /** 그 학기 분반별 주제(과목명과 다른 것만, 검색 대상) */
  topics: { section: string; name: string }[];
}

const key = (t: TermKey) => `${t.syy}-${t.smtDivCd}`;

/**
 * 과목·학기별 행을 만든다. 마일리지 결과가 있는 학기와 개설 목록에만 있는 학기(폐강·결과 없음)를 모두 넣는다.
 * 계절학기는 아직 다루지 않는다.
 */
export function buildTermRows(courses: Course[], records: MileageRecord[], catalog: Offering[] | null): TermRow[] {
  const courseOf = new Map(courses.map((c) => [c.code, c]));
  const recs = new Map<string, MileageRecord[]>();
  for (const r of records) {
    const k = `${r.course}@${key(r)}`;
    recs.set(k, [...(recs.get(k) ?? []), r]);
  }
  const offs = new Map<string, Offering[]>();
  for (const o of catalog ?? []) {
    const k = `${o.course}@${key(o)}`;
    offs.set(k, [...(offs.get(k) ?? []), o]);
  }
  const latestResult = records.reduce<TermKey | null>((m, r) => (!m || compareTerm(r, m) > 0 ? r : m), null);
  const byCourse = new Map<string, MileageRecord[]>();
  for (const r of records) byCourse.set(r.course, [...(byCourse.get(r.course) ?? []), r]);

  const out: TermRow[] = [];
  for (const k of new Set([...recs.keys(), ...offs.keys()])) {
    const [code, tk] = k.split("@");
    const [y, smt] = tk.split("-");
    const t: TermKey = { syy: Number(y), smtDivCd: smt as SemesterCode };
    const list = recs.get(k) ?? [];
    const offered = offs.get(k) ?? [];
    const c = courseOf.get(code);
    const rep = list.length
      ? list.reduce((best, r) => ((competitionRate(r) ?? -1) > (competitionRate(best) ?? -1) ? r : best))
      : null;
    let avgChange: number | null = null;
    let topicChanged = false;
    if (rep) {
      const prev = (byCourse.get(code) ?? [])
        .filter((r) => r.section === rep.section && compareTerm(r, rep) < 0)
        .sort(compareTerm)
        .pop();
      topicChanged = !!prev && !sameTopic(prev.topic, rep.topic);
      if (prev && !topicChanged && prev.avgMlg !== null && rep.avgMlg !== null) {
        avgChange = Math.round((rep.avgMlg - prev.avgMlg) * 10) / 10;
      }
    }
    const live = offered.filter((o) => !o.cancelled);
    let note: TermRow["note"] = null;
    if (!rep) {
      note = !live.length && offered.length ? "폐강" : latestResult && compareTerm(t, latestResult) > 0 ? "결과 발표 전" : "결과 없음";
    }
    const athleteN = live.filter((o) => o.restrictions.some((x) => x.kind === "athlete")).length;
    const limits = [
      ...new Set(live.flatMap((o) => o.restrictions.filter((x) => x.kind !== "athlete").map((x) => x.label))),
    ];
    const name = c?.name ?? offered[0]?.name ?? code;
    out.push({
      code,
      name,
      category: c?.category ?? "기타",
      grade: offered.find((o) => o.grade !== null)?.grade ?? null,
      syy: t.syy,
      smtDivCd: t.smtDivCd,
      term: termLabel(t),
      section: rep?.section ?? offered[0]?.section ?? null,
      sections: offered.length || list.length,
      capacity: rep?.capacity ?? null,
      applicants: rep?.applicants ?? null,
      rate: rep ? competitionRate(rep) : null,
      status: rep ? recordStatus(rep) : null,
      avg: rep?.avgMlg ?? null,
      avgChange,
      topicChanged,
      note,
      athlete: athleteN === 0 ? null : athleteN === live.length ? "all" : "some",
      limits,
      topics: offered
        .filter((o) => !sameTopic(o.name, name))
        .map((o) => ({ section: o.section, name: o.name })),
    });
  }
  return out.sort((a, b) => a.code.localeCompare(b.code) || compareTerm(a, b));
}

export interface TermFilter {
  /** "전체" 또는 연도 */
  year: number | null;
  /** null 이면 1·2학기 모두 */
  smtDivCd: SemesterCode | null;
}

/**
 * 과목마다 필터에 맞는 학기 중 가장 최근 것을 고른다.
 * 연도를 고르지 않았으면 결과가 있는 가장 최근 학기를 먼저 고르고, 결과가 한 번도 없으면 가장 최근 개설 학기를 쓴다.
 * (다음 학기 개설 목록만 들어온 때에도 지난 결과를 먼저 보여 주기 위해서다)
 */
export function pickRows(rows: TermRow[], f: TermFilter): TermRow[] {
  const preferResult = f.year === null;
  const best = new Map<string, TermRow>();
  for (const r of rows) {
    // 기록도 개설 목록도 없는 자리 채움 행(syy 0)은 학기를 고르면 뺀다
    if (r.syy === 0 && (f.year !== null || f.smtDivCd !== null)) continue;
    if (f.year !== null && r.syy !== f.year) continue;
    if (f.smtDivCd !== null && r.smtDivCd !== f.smtDivCd) continue;
    const cur = best.get(r.code);
    if (!cur) {
      best.set(r.code, r);
      continue;
    }
    if (preferResult && !!cur.status !== !!r.status) {
      if (r.status) best.set(r.code, r);
      continue;
    }
    if (compareTerm(r, cur) > 0) best.set(r.code, r);
  }
  return [...best.values()];
}
