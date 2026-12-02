import "server-only";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { parseCatalogCsv, parseCoursesCsv, parseMileageCsv, parseSectionNames } from "./csv";
import type { Course, MileageRecord } from "./types";

export type DataSource = "supabase" | "collected-csv" | "sample-csv";

export interface Dataset {
  source: DataSource;
  courses: Course[];
  records: MileageRecord[];
  /** "학정번호-분반" → 분반 이름. 수집 데이터일 때만 채워진다 */
  sectionNames: Record<string, string>;
}

const COLLECTED = {
  catalog: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "catalog", "sls_sections.csv"),
  mileage: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "mileage", "sls_mileage.csv"),
};

async function exists(p: string): Promise<boolean> {
  return access(p).then(
    () => true,
    () => false,
  );
}

/**
 * 환경변수가 둘 다 있으면 Supabase.
 * 없으면 수집한 실제 CSV(data/catalog + data/mileage)가 있을 때 그것을, 없으면 data/sample 의 예시 CSV를 쓴다.
 */
export async function pickSource(env: Record<string, string | undefined> = process.env): Promise<DataSource> {
  if (env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return "supabase";
  return (await exists(COLLECTED.catalog)) && (await exists(COLLECTED.mileage)) ? "collected-csv" : "sample-csv";
}

async function loadCollected(): Promise<Dataset> {
  const [catalog, mileage] = await Promise.all([readFile(COLLECTED.catalog, "utf-8"), readFile(COLLECTED.mileage, "utf-8")]);
  return {
    source: "collected-csv",
    courses: parseCatalogCsv(catalog),
    records: parseMileageCsv(mileage),
    sectionNames: parseSectionNames(catalog),
  };
}

async function loadCsv(): Promise<Dataset> {
  const dir = path.join(/* turbopackIgnore: true */ process.cwd(), "data", "sample");
  const [courses, mileage] = await Promise.all([
    readFile(path.join(dir, "courses.csv"), "utf-8"),
    readFile(path.join(dir, "mileage.csv"), "utf-8"),
  ]);
  return { source: "sample-csv", courses: parseCoursesCsv(courses), records: parseMileageCsv(mileage), sectionNames: {} };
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
    sectionNames: {},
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
  const source = await pickSource();
  if (source === "supabase") return loadSupabase();
  return source === "collected-csv" ? loadCollected() : loadCsv();
}
