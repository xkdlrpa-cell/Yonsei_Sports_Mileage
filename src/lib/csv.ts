import Papa from "papaparse";
import type { Course, CourseCategory, CourseKind, MileageRecord, SemesterCode } from "./types";

const SEMESTERS: SemesterCode[] = ["10", "11", "20", "21"];
const CATEGORIES: CourseCategory[] = ["전공필수", "전공선택", "전공기초", "기타"];
const KINDS: CourseKind[] = ["이론", "실기", "혼합", "미분류"];

export class CsvError extends Error {}

function rows(text: string): Record<string, string>[] {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ""), {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim(),
    transform: (v) => v.trim(),
  });
  if (parsed.errors.length) {
    const e = parsed.errors[0];
    throw new CsvError(`CSV ${e.row !== undefined ? e.row + 2 : "?"}행: ${e.message}`);
  }
  return parsed.data;
}

function intOrNull(v: string | undefined, field: string, line: number): number | null {
  if (v === undefined || v === "") return null;
  if (!/^-?\d+$/.test(v)) throw new CsvError(`${line}행 ${field}: 정수가 아님 (${v})`);
  const n = Number(v);
  if (n < 0) throw new CsvError(`${line}행 ${field}: 음수 (${v})`);
  return n;
}

function numOrNull(v: string | undefined, field: string, line: number): number | null {
  if (v === undefined || v === "") return null;
  if (!/^\d+(\.\d+)?$/.test(v)) throw new CsvError(`${line}행 ${field}: 0 이상의 숫자가 아님 (${v})`);
  return Number(v);
}

function intRequired(v: string | undefined, field: string, line: number): number {
  const n = intOrNull(v, field, line);
  if (n === null) throw new CsvError(`${line}행 ${field}: 값이 비어 있음`);
  return n;
}

/** 수집 스크립트(probe_handbook.py)가 만든 mileage_results.csv와 같은 열의 CSV를 읽는다. 잘못된 행이 있으면 어느 행인지 알려 주고 멈춘다 */
export function parseMileageCsv(text: string): MileageRecord[] {
  const seen = new Set<string>();
  return rows(text).map((r, i) => {
    const line = i + 2;
    const smt = r.smtDivCd as SemesterCode;
    if (!SEMESTERS.includes(smt)) throw new CsvError(`${line}행 smtDivCd: 알 수 없는 학기 코드 (${r.smtDivCd})`);
    if (!r.course) throw new CsvError(`${line}행 course: 값이 비어 있음`);
    if (!r.section) throw new CsvError(`${line}행 section: 값이 비어 있음`);
    const rec: MileageRecord = {
      course: r.course.toUpperCase(),
      section: r.section,
      syy: intRequired(r.syy, "syy", line),
      smtDivCd: smt,
      capacity: intRequired(r.capacity, "capacity", line),
      applicants: intRequired(r.applicants, "applicants", line),
      majorQuota: intOrNull(r.majorQuota, "majorQuota", line),
      maxBid: intOrNull(r.maxBid, "maxBid", line),
      minMlg: intOrNull(r.minMlg, "minMlg", line),
      avgMlg: numOrNull(r.avgMlg, "avgMlg", line), // 평균은 소수일 수 있다
      maxMlg: intOrNull(r.maxMlg, "maxMlg", line),
      cutoffMlg: intOrNull(r.cutoffMlg, "cutoffMlg", line),
    };
    if (rec.syy < 2000 || rec.syy > 2100) throw new CsvError(`${line}행 syy: 범위 밖 (${rec.syy})`);
    const key = `${rec.course}-${rec.section}-${rec.syy}-${rec.smtDivCd}`;
    if (seen.has(key)) throw new CsvError(`${line}행: 같은 과목·분반·학기가 중복됨 (${key})`);
    seen.add(key);
    if (rec.cutoffMlg !== null) {
      if (rec.applicants <= rec.capacity) throw new CsvError(`${line}행 cutoffMlg: 정원 미달 학기에 커트라인이 있음`);
      if ((rec.minMlg !== null && rec.cutoffMlg < rec.minMlg) || (rec.maxMlg !== null && rec.cutoffMlg > rec.maxMlg)) {
        throw new CsvError(`${line}행 cutoffMlg: 최저~최고 범위 밖 (${rec.cutoffMlg})`);
      }
    }
    if (rec.minMlg !== null && rec.maxMlg !== null && rec.minMlg > rec.maxMlg) {
      throw new CsvError(`${line}행: minMlg(${rec.minMlg})가 maxMlg(${rec.maxMlg})보다 큼`);
    }
    return rec;
  });
}

export function parseCoursesCsv(text: string): Course[] {
  return rows(text).map((r, i) => {
    const line = i + 2;
    if (!r.code || !r.name) throw new CsvError(`${line}행: code 또는 name 이 비어 있음`);
    if (!CATEGORIES.includes(r.category as CourseCategory)) throw new CsvError(`${line}행 category: 알 수 없는 값 (${r.category})`);
    if (!KINDS.includes(r.kind as CourseKind)) throw new CsvError(`${line}행 kind: 알 수 없는 값 (${r.kind})`);
    const category = r.category as CourseCategory;
    const kind = r.kind as CourseKind;
    return {
      code: r.code.toUpperCase(),
      name: r.name,
      category,
      kind,
      evaluation: r.evaluation ?? "",
      credits: intRequired(r.credits, "credits", line),
    };
  });
}

const TYPE_TO_CATEGORY: Record<string, CourseCategory> = { 전필: "전공필수", 전선: "전공선택", 전기: "전공기초" };

/** 같은 학정번호인데 분반마다 이름이 다르면(예: UT세미나(주제)) 괄호 앞 공통 이름을 쓴다 */
function commonName(names: string[]): string {
  const uniq = [...new Set(names)];
  if (uniq.length === 1) return uniq[0];
  const bases = [...new Set(uniq.map((n) => n.replace(/\(.*$/, "").trim()))];
  return bases.length === 1 && bases[0] ? bases[0] : uniq[uniq.length - 1];
}

/**
 * 수강편람 화면에서 모은 개설 분반 목록(data/catalog/sls_sections.csv)을 과목 목록으로 바꾼다.
 * 실기/이론 구분은 원본에 없어서 "미분류"로 둔다. 종별·학점·평가 방식은 가장 최근 학기 값을 쓴다.
 */
export function parseCatalogCsv(text: string): Course[] {
  const byCode = new Map<string, Record<string, string>[]>();
  rows(text).forEach((r, i) => {
    if (!r.course || !r.name) throw new CsvError(`${i + 2}행: course 또는 name 이 비어 있음`);
    const list = byCode.get(r.course) ?? [];
    list.push(r);
    byCode.set(r.course, list);
  });
  return [...byCode.entries()].map(([code, list]) => {
    list.sort((a, b) => `${a.syy}${a.smtDivCd}`.localeCompare(`${b.syy}${b.smtDivCd}`));
    const latest = list[list.length - 1];
    return {
      code: code.toUpperCase(),
      name: commonName(list.map((r) => r.name)),
      category: TYPE_TO_CATEGORY[latest.type] ?? "기타",
      kind: "미분류" as CourseKind,
      evaluation: latest.evaluation ?? "",
      credits: Number(latest.credits) || 0,
    };
  });
}

/** 분반별 이름(최근 학기 기준). 키는 "학정번호-분반". 분반마다 주제가 다른 과목(UT세미나 등)에 쓴다 */
export function parseSectionNames(text: string): Record<string, string> {
  const out: Record<string, { term: string; name: string }> = {};
  for (const r of rows(text)) {
    const key = `${r.course.toUpperCase()}-${r.section}`;
    const term = `${r.syy}${r.smtDivCd}`;
    if (!out[key] || out[key].term <= term) out[key] = { term, name: r.name };
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.name]));
}
