import "server-only";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { attachExtras, latestOffered, rankStatsProblem, parseCatalogCsv, parseCoursesCsv, parseMileageCsv, parseRankStatsCsv, parseSectionNames, parseTermTopics } from "./csv";
import { applyCourseKinds, parseCourseKindsCsv, parseOfferings, parseRestrictionsCsv } from "./catalog";
import type { Course, MileageRecord, Offering, SemesterCode } from "./types";

export type DataSource = "supabase" | "collected-csv" | "sample-csv";

export interface Dataset {
  source: DataSource;
  courses: Course[];
  records: MileageRecord[];
  /** "학정번호-분반" → 분반 이름. 수집 데이터일 때만 채워진다 */
  sectionNames: Record<string, string>;
  /** 순위 집계를 받은 가장 최근 날짜(YYYY-MM-DD). 없으면 null */
  collectedOn: string | null;
  /** 개설 목록의 가장 최근 학기와 그 학기 개설 학정번호. 개설 목록이 없으면 null */
  offered: { syy: number; smtDivCd: SemesterCode; codes: string[] } | null;
  /** 개설 목록에 있는 "학정번호-분반-연도-학기". 결과가 없을 때 미개설과 결과 없음을 가르는 데 쓴다. 모르면 null */
  offerings: string[] | null;
  /** 개설 분반별 정보(학년, 폐강, 유의사항, 운동부 전용 등 제한). 개설 목록이 없으면 null */
  catalog: Offering[] | null;
}

const COLLECTED = {
  catalog: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "catalog", "sls_sections.csv"),
  mileage: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "mileage", "sls_mileage.csv"),
  rank: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "mileage", "sls_rank_stats.csv"),
  restrictions: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "catalog", "restrictions.csv"),
  kinds: path.join(/* turbopackIgnore: true */ process.cwd(), "data", "catalog", "course_kinds.csv"),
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
  const [catalog, mileage, rank, restrictions, kinds] = await Promise.all([
    readFile(COLLECTED.catalog, "utf-8"),
    readFile(COLLECTED.mileage, "utf-8"),
    (await exists(COLLECTED.rank)) ? readFile(COLLECTED.rank, "utf-8") : Promise.resolve(""),
    (await exists(COLLECTED.restrictions)) ? readFile(COLLECTED.restrictions, "utf-8") : Promise.resolve(""),
    (await exists(COLLECTED.kinds)) ? readFile(COLLECTED.kinds, "utf-8") : Promise.resolve(""),
  ]);
  const stats = rank ? parseRankStatsCsv(rank) : new Map();
  const topics = parseTermTopics(catalog);
  const dates = [...stats.values()].map((s) => s.checkedOn).filter(Boolean).sort();
  return {
    source: "collected-csv",
    courses: applyCourseKinds(parseCatalogCsv(catalog), kinds ? parseCourseKindsCsv(kinds) : []),
    records: attachExtras(parseMileageCsv(mileage), stats, topics, !!rank),
    offerings: Object.keys(topics),
    sectionNames: parseSectionNames(catalog),
    collectedOn: dates[dates.length - 1] ?? null,
    offered: latestOffered(catalog),
    catalog: parseOfferings(catalog, restrictions ? parseRestrictionsCsv(restrictions) : []),
  };
}

async function loadCsv(): Promise<Dataset> {
  const dir = path.join(/* turbopackIgnore: true */ process.cwd(), "data", "sample");
  const [courses, mileage] = await Promise.all([
    readFile(path.join(dir, "courses.csv"), "utf-8"),
    readFile(path.join(dir, "mileage.csv"), "utf-8"),
  ]);
  const list = parseCoursesCsv(courses);
  const nameOf = new Map(list.map((c) => [c.code, c.name]));
  return {
    source: "sample-csv",
    courses: list,
    // 예시 데이터는 학기별 주제가 없어 과목명을 주제로 쓴다(주제를 모르면 학기 간 비교를 하지 않으므로)
    records: parseMileageCsv(mileage).map((r) => ({ ...r, topic: nameOf.get(r.course) ?? null })),
    sectionNames: {},
    collectedOn: null,
    offered: null,
    offerings: null,
    catalog: null,
  };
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
  topic: string | null;
  rank_rows: number | null;
  admitted_count: number | null;
  priority_admitted: number | null;
  tied_at_cutoff: number | null;
  tied_admitted: number | null;
  major_admitted: number | null;
  major_cutoff_mlg: number | null;
  other_admitted: number | null;
  other_cutoff_mlg: number | null;
  rank_checked_on: string | null;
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
      .select(
        "course,section,syy,smt_div_cd,capacity,applicants,major_quota,max_bid,min_mlg,avg_mlg,max_mlg,cutoff_mlg,topic," +
          "rank_rows,admitted_count,priority_admitted,tied_at_cutoff,tied_admitted,major_admitted,major_cutoff_mlg,other_admitted,other_cutoff_mlg,rank_checked_on",
      )
      .order("course")
      .order("section")
      .order("syy")
      .order("smt_div_cd")
      .range(from, from + PAGE - 1);
    if (m.error) throw new Error(`mileage_results 조회 실패: ${m.error.message}`);
    mRows.push(...(m.data as unknown as MileageRow[]));
    if (m.data.length < PAGE) break;
  }
  return {
    source: "supabase",
    sectionNames: {},
    collectedOn: null,
    offered: null,
    offerings: null,
    catalog: null,
    courses: c.data as Course[],
    records: mRows.map((r) => {
      const rank =
        r.rank_rows === null || r.admitted_count === null
          ? null
          : {
              rankRows: r.rank_rows,
              admittedCount: r.admitted_count,
              // DB에는 확정자 최저가 한 칸뿐이라 두 값이 늘 같다. 결과·순위 집계의 숫자 대조는 CSV를 DB에 올리기 전에 CSV 경로(테스트)에서 한다
              cutoffMlg: r.cutoff_mlg,
              priorityAdmitted: r.priority_admitted ?? 0,
              tiedAtCutoff: r.tied_at_cutoff,
              tiedAdmitted: r.tied_admitted,
              majorAdmitted: r.major_admitted ?? 0,
              majorCutoffMlg: r.major_cutoff_mlg,
              otherAdmitted: r.other_admitted ?? 0,
              otherCutoffMlg: r.other_cutoff_mlg,
              checkedOn: r.rank_checked_on ?? "",
            };
      // CSV 경로와 같은 규칙으로 검사하고, 어긋나면 그 행의 집계만 버리고 검증 필요로 표시한다
      const bad = !!rank && (rankStatsProblem(rank) !== null || (r.cutoff_mlg === null) !== (rank.tiedAtCutoff === null));
      return {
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
        topic: r.topic,
        rank: bad ? null : rank,
        rankMismatch: bad,
      };
    }),
  };
}

export async function loadDataset(): Promise<Dataset> {
  const source = await pickSource();
  if (source === "supabase") return loadSupabase();
  return source === "collected-csv" ? loadCollected() : loadCsv();
}

/** 수집한 개설 목록 CSV 원문(이수계획 화면용). 수집 데이터 모드가 아니면 null */
export async function readCatalogCsv(): Promise<string | null> {
  if ((await pickSource()) !== "collected-csv") return null;
  return readFile(COLLECTED.catalog, "utf-8");
}

/** 수강 제한 목록(운동부 전용 등) CSV 원문. 파일이 없으면 null */
export async function readRestrictionsCsv(): Promise<string | null> {
  const p = path.join(/* turbopackIgnore: true */ process.cwd(), "data", "catalog", "restrictions.csv");
  return (await exists(p)) ? readFile(p, "utf-8") : null;
}
