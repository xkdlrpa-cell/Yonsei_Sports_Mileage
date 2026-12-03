import Papa from "papaparse";
import type { Course, CourseKind, Offering, Restriction, RestrictionKind, SemesterCode } from "./types";
import { CsvError } from "./csv";

const KINDS: RestrictionKind[] = ["athlete", "major-only", "unverified"];

function rows(text: string): Record<string, string>[] {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ""), {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim(),
    transform: (v) => v.trim(),
  });
  if (parsed.errors.length) throw new CsvError(`CSV ${(parsed.errors[0].row ?? 0) + 2}행: ${parsed.errors[0].message}`);
  return parsed.data;
}

/** 제한 규칙 한 줄. section·syy·smtDivCd 가 비어 있으면 모든 분반·학기에 적용한다 */
export interface RestrictionRule extends Restriction {
  course: string;
  section: string;
  syy: string;
  smtDivCd: string;
}

/**
 * data/catalog/restrictions.csv 를 읽는다. 열: course,section,syy,smtDivCd,kind,label,source.
 * 근거(source)가 없는 줄은 받지 않는다. 추정으로 제한을 붙이지 않기 위해서다.
 */
export function parseRestrictionsCsv(text: string): RestrictionRule[] {
  return rows(text).map((r, i) => {
    const line = i + 2;
    if (!/^[A-Z]{3}\d{4}$/.test(r.course ?? "")) throw new CsvError(`${line}행 course: 학정번호 형식이 아님 (${r.course})`);
    if (!KINDS.includes(r.kind as RestrictionKind)) throw new CsvError(`${line}행 kind: ${KINDS.join("|")} 중 하나여야 함 (${r.kind})`);
    if (!r.label) throw new CsvError(`${line}행 label: 비어 있음`);
    if (!r.source) throw new CsvError(`${line}행 source: 근거가 비어 있음`);
    if (r.smtDivCd && !r.syy) throw new CsvError(`${line}행: 학기만 있고 연도가 없음`);
    return {
      course: r.course,
      section: r.section ?? "",
      syy: r.syy ?? "",
      smtDivCd: r.smtDivCd ?? "",
      kind: r.kind as RestrictionKind,
      label: r.label,
      source: r.source,
    };
  });
}

function applies(rule: RestrictionRule, o: Pick<Offering, "course" | "section" | "syy" | "smtDivCd">): boolean {
  return (
    rule.course === o.course &&
    (!rule.section || rule.section === o.section) &&
    (!rule.syy || Number(rule.syy) === o.syy) &&
    (!rule.smtDivCd || rule.smtDivCd === o.smtDivCd)
  );
}

/** 수강편람 학년 칸("2", "2,3,4", "3,4")을 학년 배열로. 1~6 밖의 값이나 읽을 수 없는 칸은 빈 배열 */
export function parseGrades(v: string | undefined): number[] {
  const parts = (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!parts.length || !parts.every((x) => /^[1-6]$/.test(x))) return [];
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

/** 개설 목록 CSV + 제한 규칙 → 분반·학기별 개설 정보 */
export function parseOfferings(catalogText: string, rules: RestrictionRule[] = []): Offering[] {
  return rows(catalogText).map((r) => {
    const base = {
      course: r.course.toUpperCase(),
      section: r.section,
      syy: Number(r.syy),
      smtDivCd: r.smtDivCd as SemesterCode,
    };
    return {
      ...base,
      name: r.name,
      grades: parseGrades(r.grade),
      cancelled: r.cancelled === "Y",
      remark: r.remark ?? "",
      restrictions: rules.filter((x) => applies(x, base)).map(({ kind, label, source }) => ({ kind, label, source })),
    };
  });
}

/** 실기/이론 확인 값 한 줄(data/catalog/course_kinds.csv) */
export interface CourseKindRule {
  course: string;
  kind: Exclude<CourseKind, "미분류">;
  /** 판단 근거(예: "정섭 확인 2026-12-03, 수영장 수업·주 2교시") */
  source: string;
}

const CONFIRMED_KINDS = ["이론", "실기", "혼합"] as const;

/**
 * data/catalog/course_kinds.csv 를 읽는다. 열: course,kind,source.
 * 실기/이론은 수강편람에 칸이 없어 사람이 확인한 값만 이 파일에 적는다. 근거 없는 줄, 같은 과목이 두 번 나오는 줄은 받지 않는다.
 */
export function parseCourseKindsCsv(text: string): CourseKindRule[] {
  const seen = new Set<string>();
  return rows(text).map((r, i) => {
    const line = i + 2;
    const course = (r.course ?? "").toUpperCase();
    if (!/^[A-Z]{3}\d{4}$/.test(course)) throw new CsvError(`${line}행 course: 학정번호 형식이 아님 (${r.course})`);
    if (!(CONFIRMED_KINDS as readonly string[]).includes(r.kind ?? "")) throw new CsvError(`${line}행 kind: ${CONFIRMED_KINDS.join("|")} 중 하나여야 함 (${r.kind})`);
    if (!r.source) throw new CsvError(`${line}행 source: 근거가 비어 있음`);
    if (seen.has(course)) throw new CsvError(`${line}행 course: ${course} 가 두 번 나옴`);
    seen.add(course);
    return { course, kind: r.kind as CourseKindRule["kind"], source: r.source };
  });
}

/** 확인된 실기/이론 값을 과목에 붙인다. 개설 목록에 없는 학정번호가 있으면 오타일 수 있어 멈춘다 */
export function applyCourseKinds(courses: Course[], rules: CourseKindRule[]): Course[] {
  const codes = new Set(courses.map((c) => c.code));
  const unknown = rules.filter((r) => !codes.has(r.course)).map((r) => r.course);
  if (unknown.length) throw new CsvError(`course_kinds.csv: 개설 목록에 없는 학정번호 ${unknown.join(", ")}`);
  const by = new Map(rules.map((r) => [r.course, r]));
  return courses.map((c) => {
    const r = by.get(c.code);
    return r ? { ...c, kind: r.kind, kindSource: r.source } : c;
  });
}
