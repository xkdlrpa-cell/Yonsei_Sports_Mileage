import Papa from "papaparse";
import type { Offering, Restriction, RestrictionKind, SemesterCode } from "./types";
import { CsvError } from "./csv";

const KINDS: RestrictionKind[] = ["athlete", "major-only"];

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
      grade: /^\d$/.test(r.grade ?? "") ? Number(r.grade) : null,
      cancelled: r.cancelled === "Y",
      remark: r.remark ?? "",
      restrictions: rules.filter((x) => applies(x, base)).map(({ kind, label, source }) => ({ kind, label, source })),
    };
  });
}
