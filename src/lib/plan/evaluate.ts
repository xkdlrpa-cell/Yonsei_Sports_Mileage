import type { Requirement, RequirementSet } from "./rules";

/** 학생이 직접 고른 상태. 성적은 받지 않는다 */
export type EntryStatus = "done" | "taking" | "unsure";

export const STATUS_LABEL: Record<EntryStatus, string> = {
  done: "이수(인정)",
  taking: "수강 중",
  unsure: "확인 필요",
};

export interface PlanEntry {
  /** 학정번호(대문자) */
  code: string;
  credits: number;
  status: EntryStatus;
  /** 목록에 없어 학생이 학정번호·학점을 직접 입력한 과목 */
  custom?: boolean;
}

export type Verdict = "met" | "unmet" | "check" | "empty";

export const VERDICT_LABEL: Record<Verdict, string> = {
  met: "충족",
  unmet: "미충족",
  check: "확인 필요",
  empty: "입력 전",
};

export interface RequirementResult {
  id: string;
  label: string;
  minCredits: number;
  /** 이수(인정)로 고른 과목 학점 합 */
  doneCredits: number;
  /** 수강 중 과목 학점 합(충족 판정에는 넣지 않음) */
  takingCredits: number;
  /** 확인 필요로 고른 과목 학점 합(충족 판정에는 넣지 않음) */
  unsureCredits: number;
  /** 아직 이수하지 않은 필수 과목 */
  missingRequired: string[];
  remaining: number;
  verdict: Verdict;
  reasons: string[];
}

export interface Evaluation {
  setId: string;
  setVersion: number;
  results: RequirementResult[];
  total: { minCredits: number; doneCredits: number; remaining: number; verdict: Verdict };
  /** 어느 요건에도 들어가지 않는 과목(전공 학점으로 세지 않음) */
  unmatched: string[];
  /** 같은 학정번호가 두 번 이상 들어와 한 번만 센 과목 */
  duplicates: string[];
}

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, "");
}

/** 학정번호가 어느 요건에 들어가는지. 과목 목록에 이름이 있는 요건이 접두어보다 먼저다 */
export function requirementFor(code: string, reqs: Requirement[]): Requirement | null {
  const c = normalizeCode(code);
  const named = reqs.find((r) => r.courses.includes(c));
  if (named) return named;
  const claimed = new Set(reqs.flatMap((r) => r.courses));
  if (claimed.has(c)) return null;
  return reqs.find((r) => r.prefixes?.some((p) => c.startsWith(p))) ?? null;
}

const STATUS_RANK: Record<EntryStatus, number> = { done: 3, taking: 2, unsure: 1 };

/**
 * 같은 학정번호는 한 번만 센다(재수강·중복 입력). 상태는 이수 > 수강 중 > 확인 필요 순으로 가장 앞선 것을 쓴다.
 * 주제가 다른 UT세미나처럼 여러 번 인정될 수도 있는 과목은 학교 확인 전까지 한 번만 세고 duplicates로 알린다.
 */
function dedupe(entries: PlanEntry[]): { list: PlanEntry[]; duplicates: string[] } {
  const by = new Map<string, PlanEntry>();
  const dup = new Set<string>();
  for (const e of entries) {
    const code = normalizeCode(e.code);
    const prev = by.get(code);
    if (prev) {
      dup.add(code);
      if (STATUS_RANK[e.status] > STATUS_RANK[prev.status]) by.set(code, { ...e, code });
    } else by.set(code, { ...e, code });
  }
  return { list: [...by.values()], duplicates: [...dup].sort() };
}

const sum = (xs: PlanEntry[]) => xs.reduce((a, e) => a + (Number.isFinite(e.credits) && e.credits > 0 ? e.credits : 0), 0);

/**
 * 고른 과목으로 전공 이수요건을 점검한다.
 * - 이수(인정)만 충족 판정에 넣는다. 수강 중·확인 필요는 따로 보여 준다.
 * - 아무 과목도 넣지 않았으면 '입력 전'(미충족이 아님).
 * - 이수만으로 모자라지만 확인 필요 과목이 있으면 '확인 필요'(그 과목이 인정되면 결과가 바뀔 수 있음).
 */
export function evaluate(set: RequirementSet, entries: PlanEntry[]): Evaluation {
  const { list, duplicates } = dedupe(entries);
  const empty = list.length === 0;
  const unmatched: string[] = [];
  const bucket = new Map<string, PlanEntry[]>(set.requirements.map((r) => [r.id, []]));
  for (const e of list) {
    const r = requirementFor(e.code, set.requirements);
    if (r) bucket.get(r.id)!.push(e);
    else unmatched.push(e.code);
  }

  const results: RequirementResult[] = set.requirements.map((r) => {
    const mine = bucket.get(r.id)!;
    const done = mine.filter((e) => e.status === "done");
    const doneCredits = sum(done);
    const takingCredits = sum(mine.filter((e) => e.status === "taking"));
    const unsureCredits = sum(mine.filter((e) => e.status === "unsure"));
    const doneCodes = new Set(done.map((e) => e.code));
    const missingRequired = r.requiredCourses.filter((c) => !doneCodes.has(c));
    const remaining = Math.max(0, r.minCredits - doneCredits);
    const reasons: string[] = [];
    let verdict: Verdict;
    if (empty) verdict = "empty";
    else if (remaining === 0 && missingRequired.length === 0) verdict = "met";
    else if (
      // 확인 필요 과목이 모두 인정될 때 충족으로 바뀌는 경우만 '확인 필요'. 그래도 모자라면 미충족
      unsureCredits > 0 &&
      doneCredits + unsureCredits >= r.minCredits &&
      missingRequired.every((c) => mine.some((e) => e.code === c && e.status === "unsure"))
    ) {
      verdict = "check";
      reasons.push(`확인 필요로 둔 ${unsureCredits}학점이 인정되는지에 따라 달라집니다.`);
    } else verdict = "unmet";
    if (dupIn(duplicates, mine)) reasons.push("같은 학정번호를 두 번 이상 넣어 한 번만 셌습니다. 두 번 모두 인정되는 과목인지 학교 자가진단으로 확인해 주세요.");
    return { id: r.id, label: r.label, minCredits: r.minCredits, doneCredits, takingCredits, unsureCredits, missingRequired, remaining, verdict, reasons };
  });

  // 전공 총계: 요건별 학점을 그대로 더한다(요건 초과분도 전공 학점이다)
  const doneTotal = results.reduce((a, r) => a + r.doneCredits, 0);
  const remainingTotal = Math.max(0, set.majorTotal - doneTotal);
  let totalVerdict: Verdict;
  if (empty) totalVerdict = "empty";
  else if (results.every((r) => r.verdict === "met") && remainingTotal === 0) totalVerdict = "met";
  else if (
    results.every((r) => r.verdict === "met" || r.verdict === "check") &&
    doneTotal + results.reduce((a, r) => a + r.unsureCredits, 0) >= set.majorTotal
  )
    totalVerdict = "check";
  else totalVerdict = "unmet";

  return {
    setId: set.id,
    setVersion: set.version,
    results,
    total: { minCredits: set.majorTotal, doneCredits: doneTotal, remaining: remainingTotal, verdict: totalVerdict },
    unmatched: unmatched.sort(),
    duplicates,
  };
}

function dupIn(duplicates: string[], mine: PlanEntry[]): boolean {
  return mine.some((e) => duplicates.includes(e.code));
}
