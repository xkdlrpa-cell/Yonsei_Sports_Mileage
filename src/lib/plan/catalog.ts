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
    if (!r.course) continue;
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
 * 분반·연도·학기가 빈 칸이면 그 과목 전체에 해당한다. 파일이 없으면 빈 맵.
 */
export function athleteRestrictions(csvText: string | null): Map<string, "all" | "partial"> {
  const out = new Map<string, "all" | "partial">();
  if (!csvText) return out;
  const rows = Papa.parse<Record<string, string>>(csvText.trim(), { header: true, skipEmptyLines: true }).data;
  for (const r of rows) {
    if ((r.kind ?? "").trim() !== "athlete" || !r.course) continue;
    const code = r.course.trim().toUpperCase();
    const whole = !r.section?.trim() && !r.syy?.trim() && !r.smtDivCd?.trim();
    if (whole) out.set(code, "all");
    else if (!out.has(code)) out.set(code, "partial");
  }
  return out;
}
