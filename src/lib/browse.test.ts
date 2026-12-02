import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTermRows, pickRows } from "./browse";
import { parseOfferings, parseRestrictionsCsv } from "./catalog";
import { CsvError } from "./csv";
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
    expect(offs[0].grade).toBe(2);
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
    rec({ syy: 2024, smtDivCd: "10", avgMlg: 4 }),
    rec({ syy: 2025, smtDivCd: "10", avgMlg: 6 }),
    rec({ course: "SLS2000", syy: 2025, smtDivCd: "20" }),
  ];
  const catalog = parseOfferings(
    CAT_HEAD +
      [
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
    expect(at("SLS2000", 2026, "20").grade).toBe(3);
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
});
