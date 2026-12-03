import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTermRows, pickRows } from "./browse";
import { applyCourseKinds, parseCourseKindsCsv, parseGrades, parseOfferings, parseRestrictionsCsv } from "./catalog";
import { CsvError, parseCatalogCsv } from "./csv";
import type { Course, MileageRecord } from "./types";

const course = (code: string, name: string): Course => ({ code, name, category: "전공선택", kind: "미분류", evaluation: "", credits: 1 });
const rec = (o: Partial<MileageRecord>): MileageRecord => ({
  course: "SLS1000", section: "01", syy: 2025, smtDivCd: "10", capacity: 10, applicants: 5, majorQuota: null, maxBid: 36,
  minMlg: 1, avgMlg: 5, maxMlg: 9, cutoffMlg: null, topic: null, ...o,
});
const CAT_HEAD = "syy,smtDivCd,course,section,lab,grade,type,credits,name,evaluation,delivery,cancelled,remark\n";

describe("개설 정보와 제한", () => {
  it("근거 없는 제한은 받지 않는다", () => {
    expect(() => parseRestrictionsCsv("course,section,syy,smtDivCd,kind,label,source\nSLS1000,,,,athlete,운동부 전용,\n")).toThrow(CsvError);
    expect(() => parseRestrictionsCsv("course,section,syy,smtDivCd,kind,label,source\nSLS1000,,,,vip,x,y\n")).toThrow(CsvError);
  });

  it("빈 칸은 모든 분반·학기에 적용된다", () => {
    const rules = parseRestrictionsCsv("course,section,syy,smtDivCd,kind,label,source\nSLS1000,02,,,athlete,운동부 전용,학과 확인\n");
    const offs = parseOfferings(
      CAT_HEAD + "2025,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,\n2025,10,SLS1000,02,00,2,전선,1,야구,절대평가,대면강의,,\n2026,10,SLS1000,02,00,2,전선,1,야구,절대평가,대면강의,Y,\n",
      rules,
    );
    expect(offs.map((o) => o.restrictions.length)).toEqual([0, 1, 1]);
    expect(offs[2].cancelled).toBe(true);
    expect(offs[0].grades).toEqual([2]);
  });

  it("여러 학년 대상 칸을 학년 배열로 읽는다", () => {
    expect(parseGrades("2,3,4")).toEqual([2, 3, 4]);
    expect(parseGrades("3,4")).toEqual([3, 4]);
    expect(parseGrades("2")).toEqual([2]);
    expect(parseGrades("")).toEqual([]);
    expect(parseGrades("전체")).toEqual([]);
    expect(parseGrades("2,x")).toEqual([]);
  });

  it("운동부와 학과가 함께 적힌 문구는 운동부 전용으로 확정하지 않는다(실제 제한 파일)", () => {
    const dir = path.join(process.cwd(), "data", "catalog");
    const rules = parseRestrictionsCsv(readFileSync(path.join(dir, "restrictions.csv"), "utf-8"));
    const of = (course: string, syy: string) => rules.filter((r) => r.course === course && r.syy === syy && r.smtDivCd === "10").map((r) => r.kind).sort();
    // 2026-1 여가학: "운동부 학생 대상, 체육교육학과, 스포츠응용산업학과 대상(타과 학부생 수강불가)".
    // 자동으로는 확인 필요였고, 2026-12-03 재학생 확인으로 restrictions_manual.csv 에 운동부 전용을 적어 확인 필요 줄이 빠졌다
    expect(of("SLS3204", "2026")).toEqual(["athlete", "major-only"]);
    // SLS4002 2024-1도 같은 문구였고 같은 확인으로 운동부 전용
    expect(of("SLS4002", "2024")).toEqual(["athlete", "major-only"]);
    expect(of("SLS4002", "2025")).toEqual(["athlete"]);
  });

  it("실제 개설 목록과 제한 파일을 읽는다", () => {
    const dir = path.join(process.cwd(), "data", "catalog");
    const rules = parseRestrictionsCsv(readFileSync(path.join(dir, "restrictions.csv"), "utf-8"));
    const offs = parseOfferings(readFileSync(path.join(dir, "sls_sections.csv"), "utf-8"), rules);
    expect(offs.length).toBeGreaterThan(300);
    // 제한 규칙은 모두 실제 개설 분반에 하나 이상 걸려야 한다(오타로 아무 데도 안 걸리는 줄 방지)
    for (const r of rules) {
      expect(offs.some((o) => o.restrictions.some((x) => x.label === r.label) && o.course === r.course)).toBe(true);
    }
    expect(offs.filter((o) => o.cancelled).length).toBe(12);
  });
});

describe("학기별 행과 필터", () => {
  const courses = [course("SLS1000", "야구"), course("SLS2000", "축구")];
  const records = [
    rec({ syy: 2024, smtDivCd: "10", avgMlg: 4, topic: "야구" }),
    rec({ syy: 2025, smtDivCd: "10", avgMlg: 6, topic: "야구" }),
    rec({ course: "SLS2000", syy: 2025, smtDivCd: "20", topic: "축구" }),
  ];
  const catalog = parseOfferings(
    CAT_HEAD +
      [
        "2024,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
        "2025,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
        "2025,20,SLS2000,01,00,\"2,3,4\",전선,1,축구,절대평가,대면강의,,",
        "2026,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,Y,",
        "2026,20,SLS2000,01,00,3,전선,1,축구,절대평가,대면강의,,",
        "2026,20,SLS2000,02,00,3,전선,1,축구,절대평가,대면강의,,",
      ].join("\n") + "\n",
    parseRestrictionsCsv("course,section,syy,smtDivCd,kind,label,source\nSLS2000,02,2026,20,athlete,운동부 전용,학과 확인\n"),
  );
  const rows = buildTermRows(courses, records, catalog);

  it("폐강·결과 발표 전을 구분하고 평균 변화를 계산한다", () => {
    const at = (code: string, syy: number, smt: string) => rows.find((r) => r.code === code && r.syy === syy && r.smtDivCd === smt)!;
    expect(at("SLS1000", 2026, "10").note).toBe("폐강");
    expect(at("SLS2000", 2026, "20").note).toBe("결과 발표 전");
    expect(at("SLS1000", 2025, "10").avgChange).toBe(2);
    expect(at("SLS2000", 2026, "20").athlete).toBe("some");
    // 운동부 전용 분반(02)은 대표 분반으로 고르지 않는다
    expect(at("SLS2000", 2026, "20").section).toBe("01");
    expect(at("SLS2000", 2026, "20").grades).toEqual([3]);
    expect(at("SLS2000", 2025, "20").grades).toEqual([2, 3, 4]);
  });

  it("연도를 고르지 않으면 결과가 있는 최근 학기를 먼저 고른다", () => {
    const picked = pickRows(rows, { year: null, smtDivCd: null });
    expect(picked.map((r) => `${r.code} ${r.syy}-${r.smtDivCd}`).sort()).toEqual(["SLS1000 2025-10", "SLS2000 2025-20"]);
  });

  it("연도·학기를 고르면 그 학기만 본다", () => {
    expect(pickRows(rows, { year: 2024, smtDivCd: null }).map((r) => r.code)).toEqual(["SLS1000"]);
    const y26 = pickRows(rows, { year: 2026, smtDivCd: "20" });
    expect(y26.map((r) => [r.code, r.note])).toEqual([["SLS2000", "결과 발표 전"]]);
    expect(pickRows(rows, { year: null, smtDivCd: "20" }).map((r) => `${r.code} ${r.syy}`)).toEqual(["SLS2000 2025"]);
  });

  it("분반마다 주제가 다른 과목은 분반별 한 줄로 나눈다", () => {
    const ut = buildTermRows(
      [course("SLS2002", "UT세미나")],
      [rec({ course: "SLS2002", section: "01", syy: 2026, smtDivCd: "20", topic: "UT세미나(야구분석)" })],
      parseOfferings(
        CAT_HEAD +
          "2026,20,SLS2002,01,00,2,전선,1,UT세미나(야구분석),P/NP,대면강의,,\n2026,20,SLS2002,02,00,2,전선,1,UT세미나(스포츠와ICT),P/NP,대면강의,,\n",
      ),
    );
    expect(ut.map((r) => [r.key, r.name, r.section])).toEqual([
      ["SLS2002-01", "UT세미나(야구분석)", "01"],
      ["SLS2002-02", "UT세미나(스포츠와ICT)", "02"],
    ]);
    expect(pickRows(ut, { year: null, smtDivCd: null }).length).toBe(2);
  });

  it("한 학기라도 분반별로 나눈 과목은 모든 학기에서 분반별 키를 쓴다", () => {
    const ut = buildTermRows(
      [course("SLS2002", "UT세미나")],
      [
        rec({ course: "SLS2002", section: "01", syy: 2025, smtDivCd: "20", topic: "UT세미나(가)" }),
        rec({ course: "SLS2002", section: "02", syy: 2025, smtDivCd: "20", topic: "UT세미나(나)" }),
        rec({ course: "SLS2002", section: "01", syy: 2026, smtDivCd: "10", topic: "UT세미나(가)" }),
      ],
      parseOfferings(
        CAT_HEAD +
          [
            "2025,20,SLS2002,01,00,2,전선,1,UT세미나(가),P/NP,대면강의,,",
            "2025,20,SLS2002,02,00,2,전선,1,UT세미나(나),P/NP,대면강의,,",
            "2026,10,SLS2002,01,00,2,전선,1,UT세미나(가),P/NP,대면강의,,",
          ].join("\n") + "\n",
      ),
    );
    expect([...new Set(ut.map((r) => r.key))].sort()).toEqual(["SLS2002-01", "SLS2002-02"]);
    const picked = pickRows(ut, { year: null, smtDivCd: null });
    expect(picked.map((r) => `${r.key} ${r.syy}-${r.smtDivCd}`).sort()).toEqual(["SLS2002-01 2026-10", "SLS2002-02 2025-20"]);
  });

  it("직전 개설 학기에 결과가 없으면 더 옛 학기와 비교하지 않는다", () => {
    const rows2 = buildTermRows(
      [course("SLS1000", "야구")],
      [rec({ syy: 2025, smtDivCd: "10", avgMlg: 4, topic: "야구" }), rec({ syy: 2026, smtDivCd: "10", avgMlg: 9, topic: "야구" })],
      parseOfferings(
        CAT_HEAD +
          [
            "2025,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
            "2025,20,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
            "2026,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
          ].join("\n") + "\n",
      ),
    );
    const r26 = rows2.find((r) => r.syy === 2026)!;
    expect(r26.avgChange).toBeNull();
    expect(r26.topicChanged).toBe(false);
    // 2025-2 가 폐강이었다면 실제로 열린 직전 학기는 2025-1 이므로 비교한다
    const rows3 = buildTermRows(
      [course("SLS1000", "야구")],
      [rec({ syy: 2025, smtDivCd: "10", avgMlg: 4, topic: "야구" }), rec({ syy: 2026, smtDivCd: "10", avgMlg: 9, topic: "야구" })],
      parseOfferings(
        CAT_HEAD +
          [
            "2025,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
            "2025,20,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,Y,",
            "2026,10,SLS1000,01,00,2,전선,1,야구,절대평가,대면강의,,",
          ].join("\n") + "\n",
      ),
    );
    expect(rows3.find((r) => r.syy === 2026)!.avgChange).toBe(5);
  });

  it("주제를 모르는 학기끼리는 비교하지도, 주제가 바뀌었다고 하지도 않는다", () => {
    const rows4 = buildTermRows(
      [course("SLS1000", "야구")],
      [rec({ syy: 2025, smtDivCd: "10", avgMlg: 4 }), rec({ syy: 2026, smtDivCd: "10", avgMlg: 9 })],
      null,
    );
    const r26 = rows4.find((r) => r.syy === 2026)!;
    expect(r26.avgChange).toBeNull();
    expect(r26.topicChanged).toBe(false);
  });
});

describe("과목 성격(실기/이론·평가 방식·수업)", () => {
  const head = "syy,smtDivCd,course,section,lab,grade,type,credits,name,evaluation,delivery,hours,cancelled\n";
  it("강의 유형·주당 교시는 값이 있는 가장 최근 분반에서 읽고, 실기/이론은 미분류로 둔다", () => {
    const [c] = parseCatalogCsv(head + "2025,10,SLS2124,01,00,2,전선,1,레크리에이션실습,절대평가,대면강의,2,\n2026,10,SLS2124,01,00,2,전선,1,레크리에이션실습,절대평가,,,Y\n");
    expect([c.kind, c.evaluation, c.delivery, c.hours]).toEqual(["미분류", "절대평가", "대면강의", 2]);
  });
  it("평가 방식도 폐강 학기가 아니라 실제로 열린 가장 최근 학기에서 읽는다", () => {
    const [c] = parseCatalogCsv(head + "2025,10,SLS9000,01,00,2,전선,1,가,절대평가,대면강의,2,\n2026,10,SLS9000,01,00,2,전선,1,가,P/NP,대면강의,2,Y\n");
    expect(c.evaluation).toBe("절대평가");
  });
  it("hours 열이 없는 예전 CSV는 null", () => {
    const [c] = parseCatalogCsv("syy,smtDivCd,course,section,lab,grade,type,credits,name,evaluation,delivery\n2026,20,SLS1104,01,00,1,전기,1,수영(1),절대평가,대면강의\n");
    expect(c.hours).toBeNull();
  });
  it("확인 파일의 값과 근거만 붙고, 나머지 과목은 미분류 그대로", () => {
    const courses = [course("SLS1104", "수영(1)"), course("SLS1201", "개론")];
    const out = applyCourseKinds(courses, parseCourseKindsCsv("course,kind,source\nsls1104,실기,정섭 확인 2026-12-03\n"));
    expect(out.map((c) => [c.code, c.kind, c.kindSource ?? null])).toEqual([
      ["SLS1104", "실기", "정섭 확인 2026-12-03"],
      ["SLS1201", "미분류", null],
    ]);
  });
  it("근거 없음·모르는 값·중복·개설 목록에 없는 학정번호는 멈춘다", () => {
    expect(() => parseCourseKindsCsv("course,kind,source\nSLS1104,실기,\n")).toThrow(CsvError);
    expect(() => parseCourseKindsCsv("course,kind,source\nSLS1104,미분류,x\n")).toThrow(CsvError);
    expect(() => parseCourseKindsCsv("course,kind,source\nSLS1104,실기,x\nSLS1104,이론,y\n")).toThrow(CsvError);
    expect(() => applyCourseKinds([course("SLS1104", "수영(1)")], parseCourseKindsCsv("course,kind,source\nSLS9999,실기,x\n"))).toThrow(CsvError);
  });
  it("저장소의 실제 확인 파일은 형식 검사와 학정번호 검사를 통과", () => {
    const courses = parseCatalogCsv(readFileSync(path.join(__dirname, "../../data/catalog/sls_sections.csv"), "utf-8"));
    const rules = parseCourseKindsCsv(readFileSync(path.join(__dirname, "../../data/catalog/course_kinds.csv"), "utf-8"));
    expect(() => applyCourseKinds(courses, rules)).not.toThrow();
    // 수강편람에 시수가 비어 있는 과목은 건강증진이론과실제(SLS4303, 유일한 개설 학기 값이 빔) 하나뿐
    expect(courses.filter((c) => c.hours === null).map((c) => c.code)).toEqual(["SLS4303"]);
  });
});
