import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { athleteRestrictions, planCoursesFromCatalog } from "./catalog";
import { evaluate, requirementFor, type PlanEntry } from "./evaluate";
import { matchSet, RULES, type RequirementSet } from "./rules";
import { parsePlan, serializePlan } from "./storage";

const general = RULES.requirementSets.find((s) => s.id === "sis-major-2022-2026-general-single")!;
const done = (code: string, credits = 3): PlanEntry => ({ code, credits, status: "done" });

describe("규칙 파일", () => {
  it("모든 세트의 출처가 실제 sources에 있고 확인일이 있다", () => {
    const ids = new Set(RULES.sources.map((s) => s.id));
    for (const s of RULES.requirementSets) {
      for (const id of s.sources) expect(ids.has(id)).toBe(true);
      for (const r of s.requirements) expect(ids.has(r.source)).toBe(true);
      for (const n of s.nonCourse) expect(ids.has(n.source)).toBe(true);
    }
    for (const s of RULES.sources) expect(s.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const r of RULES.recommendations ?? []) expect(ids.has(r.source)).toBe(true);
  });
  it("22~26 일반학생 전공요건은 공식 PDF 숫자(3·2·52, 총 57)와 같다", () => {
    expect(general.requirements.map((r) => [r.id, r.minCredits])).toEqual([
      ["foundation", 3],
      ["practical", 2],
      ["elective", 52],
    ]);
    expect(general.majorTotal).toBe(57);
    expect(general.requirements.reduce((a, r) => a + r.minCredits, 0)).toBe(general.majorTotal);
  });
  it("같은 id·version 세트가 겹치지 않는다(규정 변경은 새 version으로)", () => {
    const keys = RULES.requirementSets.map((s) => `${s.id}@${s.version}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("matchSet", () => {
  it("22~26 일반학생 단일전공만 자동 판정", () => {
    for (const y of [2022, 2024, 2026]) {
      const m = matchSet({ entryYear: y, studentType: "general", majorType: "single" });
      expect(m.kind).toBe("supported");
    }
  });
  it("2027학번에 2026 규정을 끌어다 쓰지 않는다", () => {
    expect(matchSet({ entryYear: 2027, studentType: "general", majorType: "single" }).kind).toBe("unsupported");
    expect(matchSet({ entryYear: 2021, studentType: "general", majorType: "single" }).kind).toBe("unsupported");
  });
  it("체육특기자·복수전공·편입은 확인 필요", () => {
    expect(matchSet({ entryYear: 2024, studentType: "athlete", majorType: "single" }).kind).toBe("unsupported");
    expect(matchSet({ entryYear: 2024, studentType: "general", majorType: "double" }).kind).toBe("unsupported");
    expect(matchSet({ entryYear: 2024, studentType: "general", majorType: "transfer" }).kind).toBe("unsupported");
  });
  it("하나라도 안 고르면 incomplete", () => {
    expect(matchSet({ entryYear: 2024, studentType: null, majorType: "single" }).kind).toBe("incomplete");
  });
});

describe("requirementFor", () => {
  it("이름이 있는 요건이 접두어보다 먼저", () => {
    expect(requirementFor("SLS1201", general.requirements)?.id).toBe("foundation");
    expect(requirementFor("sls4102", general.requirements)?.id).toBe("practical");
    expect(requirementFor("SLS2002", general.requirements)?.id).toBe("elective");
    expect(requirementFor("PED2202", general.requirements)?.id).toBe("elective");
  });
  it("인정 목록에 없는 PED·다른 학과 과목은 전공에 넣지 않는다", () => {
    expect(requirementFor("PED2804", general.requirements)).toBeNull(); // 체육특기자 전용 인정 과목
    expect(requirementFor("ECO1001", general.requirements)).toBeNull();
  });
});

describe("evaluate", () => {
  it("아무것도 넣지 않으면 미충족이 아니라 입력 전", () => {
    const e = evaluate(general, []);
    expect(e.results.every((r) => r.verdict === "empty")).toBe(true);
    expect(e.total.verdict).toBe("empty");
  });
  it("필수 과목과 학점을 채우면 충족", () => {
    const electives = Array.from({ length: 17 }, (_, i) => done(`SLS3${String(100 + i)}`)); // 51학점
    const e = evaluate(general, [done("SLS1201"), done("SLS4102", 1), done("SLS4202", 1), ...electives, done("PED2202", 3)]);
    expect(e.results.map((r) => r.verdict)).toEqual(["met", "met", "met"]);
    expect(e.total).toMatchObject({ doneCredits: 59, remaining: 0, verdict: "met" });
  });
  it("전공실기는 학점이 아니라 두 과목 모두 필요", () => {
    const e = evaluate(general, [done("SLS4102", 2)]);
    const p = e.results.find((r) => r.id === "practical")!;
    expect(p.remaining).toBe(0);
    expect(p.missingRequired).toEqual(["SLS4202"]);
    expect(p.verdict).toBe("unmet");
  });
  it("수강 중은 충족에 넣지 않고 따로 센다", () => {
    const e = evaluate(general, [{ code: "SLS1201", credits: 3, status: "taking" }]);
    const f = e.results.find((r) => r.id === "foundation")!;
    expect(f).toMatchObject({ doneCredits: 0, takingCredits: 3, verdict: "unmet" });
  });
  it("확인 필요 과목이 결과를 바꿀 수 있으면 확인 필요", () => {
    const e = evaluate(general, [{ code: "SLS1201", credits: 3, status: "unsure" }]);
    expect(e.results.find((r) => r.id === "foundation")!.verdict).toBe("check");
    // 다른 요건이 모자라 총계는 확인 필요 과목과 상관없이 미충족
    expect(e.total.verdict).toBe("unmet");
  });
  it("확인 필요 과목이 모두 인정돼도 모자라면 미충족", () => {
    const e = evaluate(general, [{ code: "SLS2002", credits: 3, status: "unsure" }, { code: "SLS4202", credits: 1, status: "unsure" }]);
    expect(e.results.find((r) => r.id === "elective")!.verdict).toBe("unmet");
    expect(e.results.find((r) => r.id === "practical")!.verdict).toBe("unmet"); // SLS4102는 아예 없음
  });
  it("남은 것이 확인 필요 과목뿐이면 총계도 확인 필요", () => {
    const electives = Array.from({ length: 17 }, (_, i) => done(`SLS3${String(100 + i)}`));
    const e = evaluate(general, [done("SLS1201"), done("SLS4102", 1), { code: "SLS4202", credits: 1, status: "unsure" }, ...electives, done("PED2202")]);
    expect(e.results.map((r) => r.verdict)).toEqual(["met", "check", "met"]);
    expect(e.total.verdict).toBe("check");
  });
  it("같은 학정번호는 한 번만 센다(재수강·UT세미나 중복)", () => {
    const e = evaluate(general, [done("SLS2002"), done("SLS2002"), { code: "sls2002", credits: 3, status: "taking" }]);
    const el = e.results.find((r) => r.id === "elective")!;
    expect(el.doneCredits).toBe(3);
    expect(e.duplicates).toEqual(["SLS2002"]);
    expect(el.reasons.join()).toMatch(/한 번만/);
  });
  it("전공 밖 과목은 세지 않고 따로 알린다", () => {
    const e = evaluate(general, [done("ECO1001"), done("PED2804")]);
    expect(e.total.doneCredits).toBe(0);
    expect(e.unmatched).toEqual(["ECO1001", "PED2804"]);
  });
  it("세트 version을 결과에 남긴다", () => {
    const v2: RequirementSet = { ...general, version: 2 };
    expect(evaluate(v2, []).setVersion).toBe(2);
  });
});

describe("storage", () => {
  it("저장본을 그대로 되읽는다", () => {
    const profile = { entryYear: 2024, studentType: "general" as const, majorType: "single" as const };
    const entries: PlanEntry[] = [done("SLS1201"), { code: "SLS9999", credits: 2, status: "unsure", custom: true }];
    expect(parsePlan(serializePlan(profile, entries))).toEqual({ v: 1, profile, entries });
  });
  it("모르는 필드·잘못된 값은 버린다(학번·이름·성적이 와도 남기지 않음)", () => {
    const p = parsePlan(
      JSON.stringify({
        v: 1,
        studentId: "2022000000",
        profile: { entryYear: 2024, studentType: "x", majorType: "single", name: "홍길동" },
        entries: [{ code: "SLS1201", credits: 3, status: "done", grade: "A+" }, { code: "<script>", credits: 3, status: "done" }, { code: "SLS1101", credits: 0, status: "done" }],
      }),
    )!;
    expect(p.profile).toEqual({ entryYear: 2024, studentType: null, majorType: "single" });
    expect(p.entries).toEqual([{ code: "SLS1201", credits: 3, status: "done" }]);
    expect(JSON.stringify(p)).not.toMatch(/2022000000|홍길동|A\+/);
  });
  it("같은 학정번호가 여러 번 오면 처음 것만", () => {
    const p = parsePlan(JSON.stringify({ v: 1, profile: {}, entries: [done("SLS1201"), { code: "SLS1201", credits: 6, status: "taking" }] }))!;
    expect(p.entries).toEqual([done("SLS1201")]);
  });
  it("형식이 틀리면 null", () => {
    expect(parsePlan("not json")).toBeNull();
    expect(parsePlan(JSON.stringify({ v: 2, profile: {}, entries: [] }))).toBeNull();
  });
});

describe("planCoursesFromCatalog (실제 수집 CSV)", () => {
  const csv = readFileSync(path.join(__dirname, "../../../data/catalog/sls_sections.csv"), "utf-8");
  const list = planCoursesFromCatalog(csv, new Set(["SLS1201"]));
  it("과목 하나에 한 줄, 학점·대상 학년·개설 학기", () => {
    const intro = list.find((c) => c.code === "SLS1201")!;
    expect(intro).toMatchObject({ name: "스포츠응용산업학개론", credits: 3, grades: [1], hasMileage: true });
    expect(intro.terms).toContain("2026-2학기");
    expect(new Set(list.map((c) => c.code)).size).toBe(list.length);
  });
  it("주제가 붙는 UT세미나는 공통 이름으로", () => {
    expect(list.find((c) => c.code === "SLS2002")!.name).toBe("UT세미나");
  });
  it("필수 과목이 모두 목록에 있다", () => {
    for (const code of ["SLS1201", "SLS4102", "SLS4202"]) expect(list.some((c) => c.code === code)).toBe(true);
  });
});

describe("athleteRestrictions", () => {
  const head = "course,section,syy,smtDivCd,kind,label,source\n";
  const cat =
    "syy,smtDivCd,course,section,name,cancelled\n2025,10,SLS4002,01,a,\n2026,10,SLS4002,01,a,\n2025,20,SLS3118,01,b,\n2026,20,SLS3118,01,b,\n2026,20,SLS3118,02,b,\n2026,20,SLS9000,01,c,Y\n";
  it("개설된 모든 분반·학기가 운동부 전용이면 all, 일부면 partial", () => {
    const m = athleteRestrictions(
      head + "SLS4002,01,2025,10,athlete,운동부,x\nSLS4002,01,2026,10,athlete,운동부,x\nSLS3118,02,2026,20,athlete,운동부,x\nSLS1109,01,2026,10,major-only,전공자,x\n",
      cat,
    );
    expect(Object.fromEntries(m)).toEqual({ SLS4002: "all", SLS3118: "partial" });
  });
  it("한 학기만 운동부 전용이고 다른 학기는 아니면 partial", () => {
    expect(athleteRestrictions(head + "SLS4002,01,2025,10,athlete,운동부,x\n", cat).get("SLS4002")).toBe("partial");
  });
  it("빈 칸은 모든 분반·학기", () => {
    expect(athleteRestrictions(head + "SLS3118,,,,athlete,운동부,x\n", cat).get("SLS3118")).toBe("all");
  });
  it("실제 수집 파일: SLS4002는 전체, SLS3118·SLS1201은 일부, 확인 전 문구뿐인 SLS3204는 판단하지 않음", () => {
    const root = path.join(__dirname, "../../../data/catalog");
    const m = athleteRestrictions(readFileSync(path.join(root, "restrictions.csv"), "utf-8"), readFileSync(path.join(root, "sls_sections.csv"), "utf-8"));
    // SLS4002 2024-1은 운동부·학과 병기 문구라 확인 전이고, 2025·2026은 운동부 전용 → 아는 학기는 모두 운동부 전용
    expect(m.get("SLS4002")).toBe("all");
    expect(m.has("SLS3204")).toBe(false);
    expect(m.get("SLS3118")).toBe("partial");
    expect(m.get("SLS1201")).toBe("partial");
    expect(m.has("SLS4102")).toBe(false);
  });
  it("파일이 없으면 빈 맵", () => {
    expect(athleteRestrictions(null, cat).size).toBe(0);
  });
});
