import raw from "../../../data/requirements/rules.json";

export type StudentType = "general" | "athlete";
export type MajorType = "single" | "double" | "transfer";

export interface RuleSource {
  id: string;
  title: string;
  url: string;
  publisher: string;
  postedOn: string | null;
  updatedOn: string | null;
  checkedOn: string;
  howChecked: string;
}

export interface Requirement {
  id: string;
  label: string;
  minCredits: number;
  /** 반드시 이수해야 하는 학정번호 */
  requiredCourses: string[];
  /** 이 요건에 들어가는 학정번호 */
  courses: string[];
  /** 이 접두어로 시작하는 학정번호도 들어간다(다른 요건에 이름이 있는 과목은 제외) */
  prefixes?: string[];
  source: string;
  note?: string;
}

export interface NonCourseRequirement {
  id: string;
  label: string;
  detail: string;
  source: string;
}

export interface RequirementSet {
  id: string;
  version: number;
  label: string;
  /** 적용 학번 [처음, 끝] (입학년도) */
  entryYears: [number, number];
  studentType: StudentType;
  majorType: MajorType;
  /** false면 규칙을 보관만 하고 자동 판정은 하지 않는다 */
  autoEvaluate: boolean;
  disabledReason?: string;
  sources: string[];
  majorTotal: number;
  requirements: Requirement[];
  /** SLS 수강편람 목록에 없지만 요건에 들어가는 과목(학점은 출처에서 확인한 값) */
  extraCourses: { code: string; name: string; credits: number; source: string; grades: number[]; terms: string[] }[];
  nonCourse: NonCourseRequirement[];
}

/** 공식 자료에 적힌 권장 수강 시기. 학번(cohort)이 정해진 안내만 넣는다 */
export interface Recommendation {
  code: string;
  name: string;
  when: string;
  cohort: number;
  source: string;
  note?: string;
}

export interface RuleBook {
  schema: number;
  sources: RuleSource[];
  recommendations?: Recommendation[];
  requirementSets: RequirementSet[];
}

export const RULES = raw as unknown as RuleBook;

export function sourceById(id: string, book: RuleBook = RULES): RuleSource | undefined {
  return book.sources.find((s) => s.id === id);
}

export interface Profile {
  entryYear: number | null;
  studentType: StudentType | null;
  majorType: MajorType | null;
}

export type SetMatch =
  | { kind: "incomplete" }
  | { kind: "supported"; set: RequirementSet }
  | { kind: "unsupported"; reason: string; set?: RequirementSet };

/**
 * 프로필에 맞는 규칙 세트를 고른다. 자동 판정하는 세트가 아니면 이유와 함께 'unsupported'.
 * 같은 조건의 세트가 여럿이면 version이 가장 높은 것을 쓴다.
 */
export function matchSet(p: Profile, book: RuleBook = RULES): SetMatch {
  if (p.entryYear === null || p.studentType === null || p.majorType === null) return { kind: "incomplete" };
  if (p.majorType === "double") return { kind: "unsupported", reason: "복수전공은 학과의 별도 요건(복수전공·부전공 게시글)을 아직 검증하지 않았습니다." };
  if (p.majorType === "transfer") return { kind: "unsupported", reason: "편입생 졸업요건은 별도 게시글이 있고 아직 검증하지 않았습니다." };
  const candidates = book.requirementSets
    .filter(
      (s) =>
        s.studentType === p.studentType &&
        s.majorType === p.majorType &&
        p.entryYear! >= s.entryYears[0] &&
        p.entryYear! <= s.entryYears[1],
    )
    .sort((a, b) => b.version - a.version);
  const set = candidates[0];
  if (!set) return { kind: "unsupported", reason: `${p.entryYear}학번 규칙은 아직 넣지 않았습니다. 학번별 졸업요건 게시글을 직접 확인해 주세요.` };
  if (!set.autoEvaluate) return { kind: "unsupported", reason: set.disabledReason ?? "이 유형은 자동 판정하지 않습니다.", set };
  return { kind: "supported", set };
}
