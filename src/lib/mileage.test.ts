import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { attachExtras, CsvError, parseCatalogCsv, parseCoursesCsv, parseMileageCsv, parseRankStatsCsv, parseSectionNames, parseTermTopics } from "./csv";
import { compareTerm, competitionRate, courseTrend, isOversubscribed, recordStatus, sameTopic, summarizeCourses, termLabel, termRange } from "./mileage";
import type { MileageRecord, RankStats } from "./types";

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

describe("학기 상태(확정자 최저)", () => {
  const rank = (o: Partial<RankStats> = {}): RankStats => ({
    rankRows: 19, admittedCount: 10, tiedAtCutoff: 3, tiedAdmitted: 1, majorAdmitted: 10, majorCutoffMlg: 6,
    otherAdmitted: 0, otherCutoffMlg: null, checkedOn: "2026-12-02", ...o,
  });
  it("정원 초과 + 값 있음 → 숫자, 동점 일부만 확정이면 동점 안내", () => {
    const st = recordStatus({ applicants: 19, capacity: 10, cutoffMlg: 6, rank: rank() });
    expect([st.kind, st.text, st.warning]).toEqual(["cutoff", "6", null]);
    expect(st.tie).toBe("6 마일리지를 쓴 3명 중 1명만 확정");
    expect(recordStatus({ applicants: 19, capacity: 10, cutoffMlg: 6, rank: rank({ tiedAdmitted: 3 }) }).tie).toBeNull();
  });
  it("정원 초과인데 값 없음 → 확인 필요", () => {
    expect(recordStatus({ applicants: 19, capacity: 10, cutoffMlg: null }).text).toBe("확인 필요");
  });
  it("주제 비교는 띄어쓰기 무시", () => {
    expect(sameTopic("UT세미나(스포츠팬경험의탐색과이해)", "UT세미나(스포츠 팬 경험의 탐색과 이해)")).toBe(true);
    expect(sameTopic("UT세미나(가)", "UT세미나(나)")).toBe(false);
  });
  it("순위 표 인원이 신청 인원과 다르면 미확정 숫자를 빼고 표시", () => {
    const st = recordStatus({ applicants: 6, capacity: 10, cutoffMlg: null, rank: rank({ rankRows: 5, admittedCount: 4, tiedAtCutoff: null, tiedAdmitted: null }) });
    expect([st.text, st.warning !== null]).toEqual(["정원 미충족·미확정자 있음", true]);
  });
  it("정원 이하 → 정원 미충족, 확정 안 된 신청자가 있으면 따로 표시", () => {
    expect(recordStatus({ applicants: 5, capacity: 10, cutoffMlg: null }).text).toBe("정원 미충족");
    expect(recordStatus({ applicants: 10, capacity: 10, cutoffMlg: null }).kind).toBe("open");
    const st = recordStatus({ applicants: 5, capacity: 10, cutoffMlg: null, rank: rank({ rankRows: 5, admittedCount: 4, tiedAtCutoff: null, tiedAdmitted: null }) });
    expect([st.kind, st.text]).toEqual(["open-unconfirmed", "정원 미충족·미확정 1명"]);
  });
  it("정원 0·신청 0은 따로", () => {
    expect(recordStatus({ applicants: 3, capacity: 0, cutoffMlg: null }).text).toBe("정원 없음");
    expect(recordStatus({ applicants: 0, capacity: 10, cutoffMlg: null }).text).toBe("신청 없음");
  });
  it("확정 인원이 정원과 다르거나 순위 표 행 수가 신청 인원과 다르면 검증 필요", () => {
    expect(recordStatus({ applicants: 19, capacity: 10, cutoffMlg: 6, rank: rank({ admittedCount: 9 }) }).warning).toMatch(/확정 9명/);
    expect(recordStatus({ applicants: 19, capacity: 10, cutoffMlg: 6, rank: rank({ rankRows: 18 }) }).warning).toMatch(/순위 표 18명/);
  });
});

describe("학기 범위", () => {
  it("정규학기는 빠짐없이, 계절학기는 기록이 있을 때만", () => {
    const t = termRange([
      { syy: 2024, smtDivCd: "20" },
      { syy: 2026, smtDivCd: "10" },
      { syy: 2025, smtDivCd: "11" },
    ]);
    expect(t.map(termLabel)).toEqual(["2024 2학기", "2025 1학기", "2025 여름계절", "2025 2학기", "2026 1학기"]);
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
  it("저장소의 실제 목록 CSV는 6개 학기(2024-1~2026-2), 83과목", () => {
    const text = readFileSync(path.join(__dirname, "../../data/catalog/sls_sections.csv"), "utf-8");
    expect(parseCatalogCsv(text).length).toBe(83);
    expect(new Set(text.trim().split("\n").slice(1).map((l) => l.split(",").slice(0, 2).join("-"))).size).toBe(6);
  });
  it("학기별 주제는 학기마다 따로 저장", () => {
    const head = "syy,smtDivCd,course,section,lab,grade,type,credits,name,evaluation,delivery\n";
    const t = parseTermTopics(head + "2025,20,SLS2002,01,00,2,전선,1,UT세미나(옛주제),P/NP,대면강의\n2026,20,SLS2002,01,00,2,전선,1,UT세미나(새주제),P/NP,대면강의\n");
    expect([t["SLS2002-01-2025-20"], t["SLS2002-01-2026-20"]]).toEqual(["UT세미나(옛주제)", "UT세미나(새주제)"]);
  });
});

describe("순위 집계 CSV", () => {
  const head = "course,section,syy,smtDivCd,rankRows,admittedCount,tiedAtCutoff,tiedAdmitted,majorAdmitted,majorCutoffMlg,otherAdmitted,otherCutoffMlg,checkedOn\n";
  it("읽고 마일리지 결과에 붙임", () => {
    const stats = parseRankStatsCsv(head + "EX1,01,2025,10,50,40,3,1,37,5,3,7,2026-12-02\n");
    const [r] = attachExtras([rec({ cutoffMlg: 5 })], stats, { "EX1-01-2025-10": "주제" });
    expect([r.rank?.tiedAtCutoff, r.rank?.majorCutoffMlg, r.rank?.otherCutoffMlg, r.topic]).toEqual([3, 5, 7, "주제"]);
  });
  it("3명 미만 집단의 최저값, 합이 안 맞는 인원, 결과에 없는 학기, 동점 불일치는 거절", () => {
    expect(() => parseRankStatsCsv(head + "EX1,01,2025,10,50,40,3,1,38,5,2,9,x\n")).toThrow(/3명 미만/);
    // 한 집단만 공개해도 거절(빼 보기 방지)
    expect(() => parseRankStatsCsv(head + "EX1,01,2025,10,50,40,3,1,38,5,2,,x\n".replace(",5,2,", ",5,2,"))).toThrow(/3명 미만/);
    expect(() => parseRankStatsCsv(head + "EX1,01,2025,10,50,40,3,1,30,,2,,x\n")).toThrow(/전공\+비전공/);
    expect(() => parseRankStatsCsv(head + "EX1,01,2025,10,50,40,3,4,38,,2,,x\n")).toThrow(/범위 밖/);
    const stats = parseRankStatsCsv(head + "EX9,01,2025,10,50,40,3,1,38,,2,,x\n");
    expect(() => attachExtras([rec({})], stats, {})).toThrow(/없는 과목/);
    const s2 = parseRankStatsCsv(head + "EX1,01,2025,10,50,40,3,1,38,,2,,x\n");
    const [bad] = attachExtras([rec({ cutoffMlg: null })], s2, {});
    expect([bad.rank, bad.rankMismatch]).toEqual([null, true]);
    expect(recordStatus(bad).warning).toMatch(/맞지 않음/);
  });
  it("저장소의 실제 순위 집계는 결과와 맞고, 정원 초과 학기마다 확정 인원이 정원과 같음", () => {
    const dir = path.join(__dirname, "../../data");
    const recs = attachExtras(
      parseMileageCsv(readFileSync(path.join(dir, "mileage/sls_mileage.csv"), "utf-8")),
      parseRankStatsCsv(readFileSync(path.join(dir, "mileage/sls_rank_stats.csv"), "utf-8")),
      {},
    );
    expect(recs.every((r) => r.rank)).toBe(true);
    expect(recs.filter((r) => r.rankMismatch)).toEqual([]);
    // 정원 초과 141개 학기 중 139개는 확정 인원 = 정원. 아래 2개는 정원보다 많이 확정돼 화면에 검증 필요로 뜬다(2026-12-02 수집)
    const over = recs.filter(isOversubscribed);
    expect(over.length).toBeGreaterThan(140);
    expect(over.filter((r) => r.rank!.admittedCount !== r.capacity).map((r) => `${r.course}-${r.section} ${r.syy}-${r.smtDivCd}`)).toEqual([
      "SLS1116-01 2026-10",
      "SLS4211-01 2026-10",
    ]);
  });
});
