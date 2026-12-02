import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CsvError, parseCatalogCsv, parseCoursesCsv, parseMileageCsv, parseSectionNames } from "./csv";
import { compareTerm, competitionRate, courseTrend, cutoffText, isOversubscribed, summarizeCourses, termLabel } from "./mileage";
import type { MileageRecord } from "./types";

const rec = (o: Partial<MileageRecord>): MileageRecord => ({
  course: "EX1",
  section: "01",
  syy: 2025,
  smtDivCd: "10",
  capacity: 40,
  applicants: 50,
  majorQuota: null,
  maxBid: 36,
  minMlg: 10,
  avgMlg: 20,
  maxMlg: 36,
  cutoffMlg: null,
  ...o,
});

describe("학기 순서", () => {
  it("같은 해는 1학기 → 여름 → 2학기 → 겨울", () => {
    const terms = [
      { syy: 2025, smtDivCd: "21" as const },
      { syy: 2025, smtDivCd: "10" as const },
      { syy: 2024, smtDivCd: "20" as const },
      { syy: 2025, smtDivCd: "11" as const },
    ].sort(compareTerm);
    expect(terms.map(termLabel)).toEqual(["2024 2학기", "2025 1학기", "2025 여름계절", "2025 겨울계절"]);
  });
});

describe("경쟁률", () => {
  it("신청/정원을 소수 둘째 자리로", () => {
    expect(competitionRate({ applicants: 50, capacity: 40 })).toBe(1.25);
    expect(competitionRate({ applicants: 2, capacity: 3 })).toBe(0.67);
  });
  it("정원 0이면 계산하지 않음", () => {
    expect(competitionRate({ applicants: 5, capacity: 0 })).toBeNull();
  });
  it("정원과 신청이 같으면 초과 아님", () => {
    expect(isOversubscribed({ applicants: 40, capacity: 40 })).toBe(false);
    expect(isOversubscribed({ applicants: 41, capacity: 40 })).toBe(true);
  });
});

describe("커트라인 표시", () => {
  it("값이 있으면 숫자, 미달이면 미달, 초과인데 없으면 –", () => {
    expect(cutoffText({ applicants: 19, capacity: 10, cutoffMlg: 6 })).toBe("6");
    expect(cutoffText({ applicants: 5, capacity: 10, cutoffMlg: null })).toBe("미달");
    expect(cutoffText({ applicants: 19, capacity: 10, cutoffMlg: null })).toBe("–");
  });
});

describe("과목 요약", () => {
  const records = [
    rec({ syy: 2025, smtDivCd: "20", avgMlg: 24 }),
    rec({ syy: 2025, smtDivCd: "10", avgMlg: 20 }),
    rec({ syy: 2025, smtDivCd: "20", section: "02", applicants: 90, avgMlg: 30 }),
    rec({ course: "EX2", applicants: 10, capacity: 40 }),
  ];
  it("최근 학기에서 경쟁률이 가장 높은 분반을 대표로, 직전 학기 같은 분반과 비교", () => {
    const [first, second] = summarizeCourses(records);
    expect(first.course).toBe("EX1");
    expect(first.latest.section).toBe("02");
    expect(first.latestRate).toBe(2.25);
    expect(first.avgChange).toBeNull(); // 02분반은 직전 학기 기록이 없다
    expect(first.terms).toBe(2);
    expect(second.course).toBe("EX2");
  });
  it("추이는 학기 순", () => {
    expect(courseTrend(records, "EX1", "01").map((r) => r.smtDivCd)).toEqual(["10", "20"]);
  });
});

describe("CSV 검증", () => {
  const header = "course,section,syy,smtDivCd,capacity,applicants,majorQuota,maxBid,minMlg,avgMlg,maxMlg\n";
  it("탐색 스크립트 출력 형식(추가 열 majorQuotaFlag, 소수 평균)을 읽음", () => {
    const text =
      "course,section,syy,smtDivCd,capacity,applicants,majorQuota,maxBid,minMlg,avgMlg,maxMlg,cutoffMlg,majorQuotaFlag\n" +
      "SLS2002,01,2026,20,10,19,0,36,1,11.11,32,,N\n";
    const [r] = parseMileageCsv(text);
    expect([r.capacity, r.applicants, r.majorQuota, r.avgMlg, r.maxMlg, r.cutoffMlg]).toEqual([10, 19, 0, 11.11, 32, null]);
  });
  it("커트라인 열(2026-12-02 실측 SLS2002 2026-2 = 6)", () => {
    const text = "course,section,syy,smtDivCd,capacity,applicants,cutoffMlg\nSLS2002,01,2026,20,10,19,6\n";
    expect(parseMileageCsv(text)[0].cutoffMlg).toBe(6);
  });
  it("미달 학기 커트라인·범위 밖 커트라인 거절", () => {
    const h = "course,section,syy,smtDivCd,capacity,applicants,minMlg,maxMlg,cutoffMlg\n";
    expect(() => parseMileageCsv(h + "A,01,2026,20,10,5,1,5,3\n")).toThrow(/미달/);
    expect(() => parseMileageCsv(h + "A,01,2026,20,10,19,1,32,40\n")).toThrow(/범위 밖/);
  });
  it("평균은 소수 허용", () => {
    expect(parseMileageCsv(header + "EX1,01,2025,10,40,30,,,,22.5,\n")[0].avgMlg).toBe(22.5);
  });
  it("빈 값은 null", () => {
    const [r] = parseMileageCsv(header + "ex1,01,2025,10,40,30,,,,,\n");
    expect(r.course).toBe("EX1");
    expect(r.avgMlg).toBeNull();
  });
  it("학기 코드가 틀리면 행 번호와 함께 거절", () => {
    expect(() => parseMileageCsv(header + "EX1,01,2025,30,40,30,,,,,\n")).toThrow(/2행 smtDivCd/);
  });
  it("음수·문자 거절", () => {
    expect(() => parseMileageCsv(header + "EX1,01,2025,10,-1,30,,,,,\n")).toThrow(CsvError);
    expect(() => parseMileageCsv(header + "EX1,01,2025,10,abc,30,,,,,\n")).toThrow(/정수가 아님/);
  });
  it("빈 분반·범위 밖 연도·중복 거절", () => {
    expect(() => parseMileageCsv(header + "EX1,,2025,10,40,30,,,,,\n")).toThrow(/section/);
    expect(() => parseMileageCsv(header + "EX1,01,1999,10,40,30,,,,,\n")).toThrow(/syy/);
    expect(() => parseMileageCsv(header + "EX1,01,2025,10,40,30,,,,,\nEX1,01,2025,10,40,31,,,,,\n")).toThrow(/3행: 같은/);
  });
  it("min > max 거절", () => {
    expect(() => parseMileageCsv(header + "EX1,01,2025,10,40,30,,,30,20,10\n")).toThrow(/minMlg/);
  });
  it("과목 구분 값 검증", () => {
    expect(() => parseCoursesCsv("code,name,category,kind,evaluation,credits\nA,가,교양,이론,,3\n")).toThrow(/category/);
  });
  it("저장소의 샘플 CSV는 검증을 통과", () => {
    const dir = path.join(__dirname, "../../data/sample");
    const records = parseMileageCsv(readFileSync(path.join(dir, "mileage.csv"), "utf-8"));
    const courses = parseCoursesCsv(readFileSync(path.join(dir, "courses.csv"), "utf-8"));
    expect(records.length).toBe(27);
    expect(courses.length).toBe(5);
    const codes = new Set(courses.map((c) => c.code));
    expect(records.every((r) => codes.has(r.course))).toBe(true);
  });
});

describe("개설 분반 목록 → 과목", () => {
  const head = "syy,smtDivCd,course,section,lab,grade,type,credits,name,evaluation,delivery\n";
  it("분반마다 주제가 다르면 괄호 앞 공통 이름, 종별은 최근 학기 기준", () => {
    const [c] = parseCatalogCsv(
      head +
        "2025,20,SLS2002,01,00,2,전선,1,UT세미나(가),P/NP,대면강의\n" +
        "2026,20,SLS2002,02,00,2,전선,1,UT세미나(나),P/NP,대면강의\n",
    );
    expect([c.code, c.name, c.category, c.kind, c.credits]).toEqual(["SLS2002", "UT세미나", "전공선택", "미분류", 1]);
  });
  it("분반 이름은 최근 학기 기준", () => {
    const names = parseSectionNames(
      head +
        "2025,20,SLS2002,01,00,2,전선,1,UT세미나(옛주제),P/NP,대면강의\n" +
        "2026,20,SLS2002,01,00,2,전선,1,UT세미나(새주제),P/NP,대면강의\n",
    );
    expect(names["SLS2002-01"]).toBe("UT세미나(새주제)");
  });
  it("전기는 전공기초", () => {
    const [c] = parseCatalogCsv(head + "2026,20,SLS1104,01,00,1,전기,1,수영(1),절대평가,대면강의\n");
    expect([c.name, c.category]).toEqual(["수영(1)", "전공기초"]);
  });
  it("수집한 실제 마일리지 CSV는 검증을 통과하고, 정원 초과 학기는 모두 커트라인이 있음", () => {
    const text = readFileSync(path.join(__dirname, "../../data/mileage/sls_mileage.csv"), "utf-8");
    const recs = parseMileageCsv(text);
    expect(recs.length).toBeGreaterThan(300);
    expect(recs.filter(isOversubscribed).every((r) => r.cutoffMlg !== null)).toBe(true);
  });
  it("저장소의 실제 목록 CSV는 78과목", () => {
    const text = readFileSync(path.join(__dirname, "../../data/catalog/sls_sections.csv"), "utf-8");
    expect(parseCatalogCsv(text).length).toBe(78);
  });
});
