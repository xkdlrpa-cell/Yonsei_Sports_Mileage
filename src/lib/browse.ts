import { compareTerm, competitionRate, recordStatus, sameTopic, termLabel, topicDiffers, type RecordStatus } from "./mileage";
import type { Course, MileageRecord, Offering, SemesterCode, TermKey } from "./types";

/** 과목 하나의 학기 하나. 첫 화면은 이 행들 중 필터에 맞는 학기를 과목마다 하나씩 고른다 */
export interface TermRow {
  /** 목록 한 줄의 키. 보통 학정번호이고, 분반마다 주제가 다른 과목은 "학정번호-분반" */
  key: string;
  code: string;
  name: string;
  category: string;
  /** 그 학기 개설 목록의 권장 학년(여러 학년 대상이면 모두). 모르면 빈 배열 */
  grades: number[];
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
  /** 같은 분반의 직전 개설 학기 대비 평균 변화. 직전 개설 학기에 비교할 결과가 없으면 null */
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
  // 분반마다 주제가 다른 과목(UT세미나 등)은 분반 하나를 한 줄로 따로 보여 준다. 사실상 다른 수업이기 때문이다.
  // 한 학기라도 그런 적이 있으면 모든 학기를 분반별로 나눈다(학기마다 목록 키가 바뀌어 같은 과목이 두 줄로 섞이지 않게)
  const splitCourses = new Set<string>();
  for (const [k, list] of offs) {
    if (new Set(list.map((o) => o.name.replace(/\s+/g, ""))).size > 1) splitCourses.add(k.split("@")[0]);
  }
  /** 같은 과목·분반이 t 이전에 마지막으로 열린(폐강 아닌) 학기. 개설 목록이 없으면 결과가 있는 학기로 대신한다 */
  const prevOffered = (code: string, section: string, t: TermKey): TermKey | null => {
    const pool: TermKey[] = catalog
      ? catalog.filter((o) => o.course === code && o.section === section && !o.cancelled)
      : (byCourse.get(code) ?? []).filter((r) => r.section === section);
    return pool.filter((x) => compareTerm(x, t) < 0).sort(compareTerm).pop() ?? null;
  };

  const out: TermRow[] = [];
  for (const k of new Set([...recs.keys(), ...offs.keys()])) {
    const [code, tk] = k.split("@");
    const [y, smt] = tk.split("-");
    const t: TermKey = { syy: Number(y), smtDivCd: smt as SemesterCode };
    const allRecs = recs.get(k) ?? [];
    const allOffs = offs.get(k) ?? [];
    const c = courseOf.get(code);
    const courseName = c?.name ?? allOffs[0]?.name ?? code;
    const split = splitCourses.has(code);
    const groups: { section: string | null; list: MileageRecord[]; offered: Offering[] }[] = split
      ? [...new Set([...allOffs.map((o) => o.section), ...allRecs.map((r) => r.section)])].sort().map((sec) => ({
          section: sec,
          list: allRecs.filter((r) => r.section === sec),
          offered: allOffs.filter((o) => o.section === sec),
        }))
      : [{ section: null, list: allRecs, offered: allOffs }];
    for (const { section: splitSec, list, offered } of groups) {
      // 대표 분반은 일반 학생이 들을 수 있는 분반에서 먼저 고른다(운동부 전용 분반의 수치가 과목 대표로 보이지 않게)
      const athleteSec = new Set(offered.filter((o) => o.restrictions.some((x) => x.kind === "athlete")).map((o) => o.section));
      const open = list.filter((r) => !athleteSec.has(r.section));
      const pool = open.length ? open : list;
      const rep = pool.length
        ? pool.reduce((best, r) => ((competitionRate(r) ?? -1) > (competitionRate(best) ?? -1) ? r : best))
        : null;
      let avgChange: number | null = null;
      let topicChanged = false;
      if (rep) {
        // 직전 '개설' 학기를 먼저 찾고, 그 학기에 결과가 있을 때만 비교한다(결과 없는 학기를 건너뛰어 더 옛 학기와 비교하지 않음)
        const pt = prevOffered(code, rep.section, rep);
        const prev = pt ? (byCourse.get(code) ?? []).find((r) => r.section === rep.section && compareTerm(r, pt) === 0) : undefined;
        topicChanged = !!prev && topicDiffers(prev.topic, rep.topic);
        if (prev && sameTopic(prev.topic, rep.topic) && prev.avgMlg !== null && rep.avgMlg !== null) {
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
      const name = splitSec ? (offered[0]?.name ?? rep?.topic ?? courseName) : courseName;
      out.push({
        key: splitSec ? `${code}-${splitSec}` : code,
        code,
        name,
        category: c?.category ?? "기타",
        grades: [...new Set(offered.flatMap((o) => o.grades))].sort((a, b) => a - b),
        syy: t.syy,
        smtDivCd: t.smtDivCd,
        term: termLabel(t),
        section: splitSec ?? rep?.section ?? offered[0]?.section ?? null,
        sections: splitSec ? 1 : offered.length || list.length,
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
        topics: splitSec
          ? []
          : offered.filter((o) => !sameTopic(o.name, name)).map((o) => ({ section: o.section, name: o.name })),
      });
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key) || compareTerm(a, b));
}

export interface TermFilter {
  /** "전체" 또는 연도 */
  year: number | null;
  /** null 이면 1·2학기 모두 */
  smtDivCd: SemesterCode | null;
}

/**
 * 목록 한 줄(과목, 또는 주제가 다른 분반)마다 필터에 맞는 학기 중 가장 최근 것을 고른다.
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
    const cur = best.get(r.key);
    if (!cur) {
      best.set(r.key, r);
      continue;
    }
    if (preferResult && !!cur.status !== !!r.status) {
      if (r.status) best.set(r.key, r);
      continue;
    }
    if (compareTerm(r, cur) > 0) best.set(r.key, r);
  }
  return [...best.values()];
}
