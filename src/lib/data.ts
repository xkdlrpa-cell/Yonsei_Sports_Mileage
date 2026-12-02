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

async function loadSupabase(): Promise<Dataset> {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
  });
  const [c, m] = await Promise.all([
    db.from("courses").select("code,name,category,kind,evaluation,credits"),
    db
      .from("mileage_results")
      .select("course,section,syy,smt_div_cd,capacity,applicants,major_quota,max_bid,min_mlg,avg_mlg,max_mlg"),
  ]);
  if (c.error) throw new Error(`courses 조회 실패: ${c.error.message}`);
  if (m.error) throw new Error(`mileage_results 조회 실패: ${m.error.message}`);
  return {
    source: "supabase",
    courses: c.data as Course[],
    records: m.data.map((r) => ({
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
    })),
  };
}

export async function loadDataset(): Promise<Dataset> {
  return pickSource() === "supabase" ? loadSupabase() : loadCsv();
}
