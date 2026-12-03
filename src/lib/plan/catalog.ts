import Papa from "papaparse";
import { SEMESTER_LABEL, type SemesterCode } from "../types";

/** 이수계획 화면에서 고를 수 있는 과목 하나 */
export interface PlanCourse {
  code: string;
  name: string;
  credits: number;
  /** 수강편람 '이수구분'(전기·전선 등) 가장 최근 값 */
  handbookType: string;
  /** 수강편람 '학년' 칸(대상 학년). 공식 교과이수 로드맵이 아니다 */
  grades: number[];
  /** 개설된 학기, 오래된 순 (예: "2025-1학기") */
  terms: string[];
  /** 이 사이트에 마일리지 기록이 있으면 true (과목 상세로 연결) */
  hasMileage: boolean;
  /** SLS 수강편람 목록 밖에서 규칙 파일로 추가된 과목 */
  extra?: boolean;
  /** 운동부 전용: all = 모든 분반·학기, partial = 일부 분반·학기만. 자료가 없으면 undefined */
  athlete?: "all" | "partial";
}

interface Row {
  syy: string;
  smtDivCd: string;
  course: string;
  grade: string;
  type: string;
  credits: string;
  name: string;
  cancelled?: string;
}

/** 분반마다 주제가 붙는 과목(UT세미나(주제))은 괄호 앞 공통 이름을 쓴다 */
function baseName(names: string[]): string {
  const uniq = [...new Set(names)];
  if (uniq.length === 1) return uniq[0];
  const heads = [...new Set(uniq.map((n) => n.replace(/\(.*$/, "").trim()))];
  return heads.length === 1 ? heads[0] : uniq[uniq.length - 1];
}

export function planCoursesFromCatalog(csvText: string, mileageCodes: Set<string>): PlanCourse[] {
  const rows = Papa.parse<Row>(csvText.trim(), { header: true, skipEmptyLines: true }).data;
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.course || (r.cancelled ?? "").trim() === "Y") continue; // 폐강 분반은 개설로 치지 않는다
    const code = r.course.toUpperCase();
    by.set(code, [...(by.get(code) ?? []), r]);
  }
  return [...by.entries()]
    .map(([code, list]) => {
      list.sort((a, b) => `${a.syy}${a.smtDivCd}`.localeCompare(`${b.syy}${b.smtDivCd}`));
      const latest = list[list.length - 1];
      const grades = [...new Set(list.flatMap((r) => String(r.grade).split(",").map((g) => Number(g.trim()))))]
        .filter((g) => g >= 1 && g <= 4)
        .sort();
      const terms = [...new Set(list.map((r) => `${r.syy}-${SEMESTER_LABEL[r.smtDivCd as SemesterCode] ?? r.smtDivCd}`))];
      return {
        code,
        name: baseName(list.map((r) => r.name)),
        credits: Number(latest.credits) || 0,
        handbookType: latest.type,
        grades,
        terms,
        hasMileage: mileageCodes.has(code),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * data/catalog/restrictions.csv(열: course,section,syy,smtDivCd,kind,label,source)에서 운동부 전용(kind=athlete)을 읽는다.
 * 제한은 학기·분반마다 다르므로, 개설 목록(catalog)의 모든 개설 분반이 운동부 전용이면 'all', 일부만이면 'partial'.
 * 제한 행의 빈 칸은 '모든 분반/연도/학기'를 뜻한다. 제한 파일이 없으면 빈 맵.
 */
export function athleteRestrictions(restrictionsCsv: string | null, catalogCsv: string | null): Map<string, "all" | "partial"> {
  const out = new Map<string, "all" | "partial">();
  if (!restrictionsCsv) return out;
  const parsed = Papa.parse<Record<string, string>>(restrictionsCsv.trim(), { header: true, skipEmptyLines: true }).data;
  const pick = (kind: string) =>
    parsed
      .filter((r) => (r.kind ?? "").trim() === kind && r.course)
      .map((r) => ({ course: r.course.trim().toUpperCase(), section: r.section?.trim(), syy: r.syy?.trim(), smt: r.smtDivCd?.trim() }));
  const rules = pick("athlete");
  // 운동부 대상 문구가 학과와 함께 적혀 확인 전인 분반(unverified)은 운동부 전용인지 모르므로 판단에서 뺀다
  const unknown = pick("unverified");
  if (rules.length === 0) return out;
  const offerings = catalogCsv
    ? Papa.parse<Record<string, string>>(catalogCsv.trim(), { header: true, skipEmptyLines: true })
        .data.filter((r) => r.course && (r.cancelled ?? "").trim() !== "Y")
        .map((r) => ({ course: r.course.toUpperCase(), section: r.section, syy: r.syy, smt: r.smtDivCd }))
    : [];
  type Rule = (typeof rules)[number];
  const matches = (list: Rule[], o: { course: string; section: string; syy: string; smt: string }) =>
    list.some((r) => r.course === o.course && (!r.section || r.section === o.section) && (!r.syy || r.syy === o.syy) && (!r.smt || r.smt === o.smt));
  const hits = (o: { course: string; section: string; syy: string; smt: string }) => matches(rules, o);
  for (const code of new Set(rules.map((r) => r.course))) {
    const mine = offerings.filter((o) => o.course === code && (hits(o) || !matches(unknown, o)));
    if (mine.length === 0) {
      // 개설 목록이 없으면 과목 전체 제한(빈 칸만)일 때만 all
      const whole = rules.some((r) => r.course === code && !r.section && !r.syy && !r.smt);
      out.set(code, whole ? "all" : "partial");
      continue;
    }
    const n = mine.filter(hits).length;
    if (n === mine.length) out.set(code, "all");
    else if (n > 0) out.set(code, "partial");
  }
  return out;
}
