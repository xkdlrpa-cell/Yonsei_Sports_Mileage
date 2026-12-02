import Papa from "papaparse";
import type { Course, CourseCategory, CourseKind, MileageRecord, SemesterCode } from "./types";

const SEMESTERS: SemesterCode[] = ["10", "11", "20", "21"];
const CATEGORIES: CourseCategory[] = ["전공필수", "전공선택", "전공기초", "기타"];
const KINDS: CourseKind[] = ["이론", "실기", "혼합"];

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
