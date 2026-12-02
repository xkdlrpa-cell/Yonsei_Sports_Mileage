import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { parseCoursesCsv, parseMileageCsv } from "./csv";
import type { Course, MileageRecord } from "./types";

export type DataSource = "supabase" | "sample-csv";

export interface Dataset {
  source: DataSource;
  courses: Course[];
  records: MileageRecord[];
}

/** 환경변수가 둘 다 있으면 Supabase, 아니면 data/sample 의 CSV를 쓴다 */
export function pickSource(env: Record<string, string | undefined> = process.env): DataSource {
  return env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? "supabase" : "sample-csv";
}

async function loadCsv(): Promise<Dataset> {
  const dir = path.join(process.cwd(), "data", "sample");
  const [courses, mileage] = await Promise.all([
    readFile(path.join(dir, "courses.csv"), "utf-8"),
    readFile(path.join(dir, "mileage.csv"), "utf-8"),
  ]);
  return { source: "sample-csv", courses: parseCoursesCsv(courses), records: parseMileageCsv(mileage) };
}

const PAGE = 1000;

interface MileageRow {
  course: string;
  section: string;
  syy: number;
  smt_div_cd: MileageRecord["smtDivCd"];
  capacity: number;
  applicants: number;
  major_quota: number | null;
  max_bid: number | null;
  min_mlg: number | null;
  avg_mlg: number | null;
  max_mlg: number | null;
  cutoff_mlg: number | null;
}

async function loadSupabase(): Promise<Dataset> {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
  });
  const c = await db.from("courses").select("code,name,category,kind,evaluation,credits").range(0, 999);
  if (c.error) throw new Error(`courses 조회 실패: ${c.error.message}`);
  // Supabase는 한 번에 최대 1000행만 주므로 끝까지 나눠 받는다
  const mRows: MileageRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const m = await db
      .from("mileage_results")
      .select("course,section,syy,smt_div_cd,capacity,applicants,major_quota,max_bid,min_mlg,avg_mlg,max_mlg,cutoff_mlg")
      .order("course")
      .order("section")
      .order("syy")
      .order("smt_div_cd")
      .range(from, from + PAGE - 1);
    if (m.error) throw new Error(`mileage_results 조회 실패: ${m.error.message}`);
    mRows.push(...(m.data as MileageRow[]));
    if (m.data.length < PAGE) break;
  }
  return {
    source: "supabase",
    courses: c.data as Course[],
    records: mRows.map((r) => ({
      course: r.course,
      section: r.section,
      syy: r.syy,
      smtDivCd: r.smt_div_cd,
      capacity: r.capacity,
      applicants: r.applicants,
      majorQuota: r.major_quota,
      maxBid: r.max_bid,
      minMlg: r.min_mlg,
      avgMlg: r.avg_mlg,
      maxMlg: r.max_mlg,
      cutoffMlg: r.cutoff_mlg,
    })),
  };
}

export async function loadDataset(): Promise<Dataset> {
  return pickSource() === "supabase" ? loadSupabase() : loadCsv();
}
