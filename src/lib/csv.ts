import Papa from "papaparse";
import type { Course, CourseCategory, CourseKind, MileageRecord, RankStats, SemesterCode } from "./types";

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
    // 소수 신청 학기의 개인 값 공개 금지(수집 스크립트 public_row 와 같은 규칙)
    if (rec.applicants < 3 && [rec.minMlg, rec.avgMlg, rec.maxMlg, rec.cutoffMlg].some((v) => v !== null)) {
      throw new CsvError(`${line}행: 신청 ${rec.applicants}명 학기에 최저·평균·최고·확정자 최저가 있음(개인 값 노출)`);
    }
    if (rec.applicants === 3 && (rec.avgMlg !== null || rec.cutoffMlg !== null)) {
      throw new CsvError(`${line}행: 신청 3명 학기에 평균이나 확정자 최저가 있음(최저·최고와 함께 가운데 값이 나옴)`);
    }
    if (rec.applicants === 4 && rec.cutoffMlg !== null && rec.avgMlg !== null) {
      throw new CsvError(`${line}행: 신청 4명 학기에 확정자 최저와 평균이 함께 있음(남은 한 명이 역산됨)`);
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
    // 평가 방식·강의 유형·주당 교시는 실제로 열린(폐강 아닌) 가장 최근 학기 분반에서 읽는다. 화면의 '기준 학기'도 같은 규칙이다.
    // 모두 폐강이면 전체에서 고르고, 그 안에서도 값이 빈 칸은 건너뛴다
    const open = list.filter((r) => r.cancelled !== "Y");
    const pool = open.length ? open : list;
    const lastWith = (k: string) => [...pool].reverse().find((r) => (r[k] ?? "") !== "")?.[k] ?? "";
    const hours = lastWith("hours");
    return {
      code: code.toUpperCase(),
      name: commonName(list.map((r) => r.name)),
      category: TYPE_TO_CATEGORY[latest.type] ?? "기타",
      // 실기/이론은 개설 목록에 없다. 정섭이 확인한 값만 course_kinds.csv 로 붙인다(applyCourseKinds)
      kind: "미분류" as CourseKind,
      evaluation: lastWith("evaluation"),
      credits: Number(latest.credits) || 0,
      delivery: lastWith("delivery"),
      hours: /^[1-9]\d?$/.test(hours) ? Number(hours) : null,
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

/** 학기별 분반 이름. 키는 "학정번호-분반-연도-학기". 같은 분반이라도 학기마다 주제가 바뀌는 과목(UT세미나 등)에 쓴다 */
export function parseTermTopics(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows(text)) out[`${r.course.toUpperCase()}-${r.section}-${r.syy}-${r.smtDivCd}`] = r.name;
  return out;
}

/** 순위 집계 한 줄의 내부 규칙 검사. CSV와 Supabase 경로가 함께 쓴다. 문제가 있으면 설명을, 없으면 null */
export function rankStatsProblem(s: RankStats): string | null {
  if (s.admittedCount > s.rankRows) return "확정 인원이 순위 표 행 수보다 많음";
  if (s.priorityAdmitted > s.admittedCount) return "우선대상자가 확정 인원보다 많음";
  if ((s.cutoffMlg === null) !== (s.tiedAtCutoff === null)) return "확정자 최저와 동점 집계 중 하나만 있음";
  // 집단별 인원은 우선대상자를 뺀 경쟁 확정자 기준이다
  if (s.majorAdmitted + s.otherAdmitted !== s.admittedCount - s.priorityAdmitted) return "전공+비전공 확정 인원이 (전체-우선대상자)와 다름";
  if ((s.tiedAtCutoff === null) !== (s.tiedAdmitted === null)) return "동점 인원 두 칸 중 하나만 있음";
  if (s.tiedAtCutoff !== null && s.tiedAdmitted !== null && (s.tiedAdmitted > s.tiedAtCutoff || s.tiedAdmitted < 1)) {
    return `동점 확정 인원이 범위 밖 (${s.tiedAdmitted}/${s.tiedAtCutoff})`;
  }
  // 한 집단만 공개하면 전체 최저와 빼 보기로 다른 집단 개인 값이 드러날 수 있다. 둘 다 3명 이상일 때만 공개
  if ((s.majorCutoffMlg !== null || s.otherCutoffMlg !== null) && (s.majorAdmitted < 3 || s.otherAdmitted < 3)) {
    return "3명 미만 집단이 있는데 집단별 최저값이 들어 있음(개인 값 노출 방지)";
  }
  if ((s.majorCutoffMlg === null) !== (s.otherCutoffMlg === null)) return "집단별 최저는 둘 다 있거나 둘 다 없어야 함";
  return null;
}

/** 순위 집계 CSV(collect_rank_stats.py 출력)를 읽는다. 키는 "학정번호-분반-연도-학기" */
export function parseRankStatsCsv(text: string): Map<string, RankStats> {
  const out = new Map<string, RankStats>();
  rows(text).forEach((r, i) => {
    const line = i + 2;
    if (!r.course || !r.section || !r.syy || !r.smtDivCd) throw new CsvError(`${line}행: 과목·분반·학기 값이 비어 있음`);
    const key = `${r.course.toUpperCase()}-${r.section}-${r.syy}-${r.smtDivCd}`;
    if (out.has(key)) throw new CsvError(`${line}행: 같은 과목·분반·학기가 중복됨 (${key})`);
    const s: RankStats = {
      rankRows: intRequired(r.rankRows, "rankRows", line),
      admittedCount: intRequired(r.admittedCount, "admittedCount", line),
      cutoffMlg: intOrNull(r.cutoffMlg, "cutoffMlg", line),
      priorityAdmitted: intOrNull(r.priorityAdmitted, "priorityAdmitted", line) ?? 0,
      tiedAtCutoff: intOrNull(r.tiedAtCutoff, "tiedAtCutoff", line),
      tiedAdmitted: intOrNull(r.tiedAdmitted, "tiedAdmitted", line),
      majorAdmitted: intRequired(r.majorAdmitted, "majorAdmitted", line),
      majorCutoffMlg: intOrNull(r.majorCutoffMlg, "majorCutoffMlg", line),
      otherAdmitted: intRequired(r.otherAdmitted, "otherAdmitted", line),
      otherCutoffMlg: intOrNull(r.otherCutoffMlg, "otherCutoffMlg", line),
      checkedOn: r.checkedOn ?? "",
    };
    const problem = rankStatsProblem(s);
    if (problem) throw new CsvError(`${line}행: ${problem}`);
    out.set(key, s);
  });
  return out;
}

/**
 * 마일리지 결과에 순위 집계와 학기별 분반 이름을 붙인다.
 * 순위 집계가 결과에 없는 과목·학기를 가리키면 멈춘다(파일 짝이 틀린 것).
 * 순위 집계가 없는 행은 rankMissing 으로 표시한다(정원 초과 학기면 숫자를 검증 필요로 둔다).
 * 한 행의 확정자 최저가 순위 집계와 맞지 않으면 사이트 전체를 멈추지 않고 그 행의 집계를 버린 뒤 rankMismatch 로 표시한다.
 */
export function attachExtras(
  records: MileageRecord[],
  rank: Map<string, RankStats>,
  topics: Record<string, string>,
  /** 순위 집계 파일을 받은 자료인지. 아니면(파일 없음) 행이 없어도 rankMissing 을 붙이지 않는다 */
  rankExpected = true,
): MileageRecord[] {
  const keys = new Set(records.map((r) => `${r.course}-${r.section}-${r.syy}-${r.smtDivCd}`));
  for (const k of rank.keys()) if (!keys.has(k)) throw new CsvError(`순위 집계 ${k}: 마일리지 결과에 없는 과목·학기`);
  return records.map((r) => {
    const key = `${r.course}-${r.section}-${r.syy}-${r.smtDivCd}`;
    const s = rank.get(key) ?? null;
    // 결과 CSV의 확정자 최저와 순위 집계에서 따로 계산한 값이 정확히 같아야 한다(둘 다 없음도 일치로 본다)
    const mismatch = !!s && s.cutoffMlg !== r.cutoffMlg;
    return { ...r, rank: mismatch ? null : s, rankMismatch: mismatch, rankMissing: rankExpected && !s, topic: topics[key] ?? null };
  });
}

/** 개설 목록의 가장 최근 학기와 그 학기에 열린(폐강 아닌 분반이 있는) 학정번호 */
export function latestOffered(text: string): { syy: number; smtDivCd: SemesterCode; codes: string[] } | null {
  const list = rows(text);
  if (!list.length) return null;
  const order: Record<string, number> = { "10": 1, "11": 2, "20": 3, "21": 4 };
  const rank = (r: Record<string, string>) => Number(r.syy) * 10 + (order[r.smtDivCd] ?? 0);
  const best = Math.max(...list.map(rank));
  const top = list.filter((r) => rank(r) === best);
  // 폐강 아닌 분반이 하나라도 있는 과목만 '개설'로 본다(분반별 줄과 같은 기준)
  const live = top.filter((r) => r.cancelled !== "Y");
  return {
    syy: Number(top[0].syy),
    smtDivCd: top[0].smtDivCd as SemesterCode,
    codes: [...new Set(live.map((r) => r.course.toUpperCase()))],
  };
}
