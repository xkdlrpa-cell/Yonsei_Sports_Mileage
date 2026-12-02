import { normalizeCode, type EntryStatus, type PlanEntry } from "./evaluate";
import type { MajorType, Profile, StudentType } from "./rules";

/**
 * 이수계획은 서버로 보내지 않는다. 학생이 '이 기기에 저장'을 켰을 때만 이 브라우저의 localStorage에 둔다.
 * 성적·학번·이름은 받지도 저장하지도 않는다.
 */
export const STORAGE_KEY = "sis-major-plan-v1";

export interface SavedPlan {
  v: 1;
  profile: Profile;
  entries: PlanEntry[];
}

const STATUSES: EntryStatus[] = ["done", "taking", "unsure"];
const STUDENT: StudentType[] = ["general", "athlete"];
const MAJOR: MajorType[] = ["single", "double", "transfer"];

/** 저장본·가져온 파일을 검사해 쓸 수 있는 값만 남긴다. 형식이 틀리면 null */
export function parsePlan(text: string): SavedPlan | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.v !== 1 || !Array.isArray(d.entries) || !d.profile || typeof d.profile !== "object") return null;
  const p = d.profile as Record<string, unknown>;
  const year = typeof p.entryYear === "number" && Number.isInteger(p.entryYear) && p.entryYear >= 2000 && p.entryYear <= 2100 ? p.entryYear : null;
  const profile: Profile = {
    entryYear: year,
    studentType: STUDENT.includes(p.studentType as StudentType) ? (p.studentType as StudentType) : null,
    majorType: MAJOR.includes(p.majorType as MajorType) ? (p.majorType as MajorType) : null,
  };
  const entries: PlanEntry[] = [];
  for (const raw of d.entries.slice(0, 300)) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    if (typeof e.code !== "string") continue;
    const code = normalizeCode(e.code);
    if (!/^[A-Z]{3}\d{4}$/.test(code)) continue;
    const credits = typeof e.credits === "number" && e.credits > 0 && e.credits <= 6 ? e.credits : null;
    if (credits === null) continue;
    const status = STATUSES.includes(e.status as EntryStatus) ? (e.status as EntryStatus) : "unsure";
    if (entries.some((x) => x.code === code)) continue; // 같은 학정번호는 처음 것만
    entries.push({ code, credits, status, ...(e.custom === true ? { custom: true } : {}) });
  }
  return { v: 1, profile, entries };
}

export function serializePlan(profile: Profile, entries: PlanEntry[]): string {
  const plan: SavedPlan = { v: 1, profile, entries };
  return JSON.stringify(plan);
}
