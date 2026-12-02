"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RecordStatus } from "@/lib/mileage";
import type { PlanCourse } from "@/lib/plan/catalog";
import { evaluate, normalizeCode, requirementFor, STATUS_LABEL, VERDICT_LABEL, type EntryStatus, type PlanEntry, type Verdict } from "@/lib/plan/evaluate";
import { matchSet, type MajorType, type Profile, type Recommendation, type RuleBook, type StudentType } from "@/lib/plan/rules";
import { parsePlan, serializePlan, STORAGE_KEY } from "@/lib/plan/storage";
import { StatusText } from "../CourseBrowser";

export interface MileageHint {
  term: string;
  capacity: number;
  applicants: number;
  status: RecordStatus;
  topicChanged: boolean;
}

const YEARS = Array.from({ length: 2027 - 2015 + 1 }, (_, i) => 2027 - i);
const EMPTY: Profile = { entryYear: null, studentType: null, majorType: null };

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}
function writeStored(v: string | null) {
  try {
    if (v === null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, v);
  } catch {
    /* 저장이 막힌 브라우저(사생활 보호 모드 등)에서는 저장 없이 동작 */
  }
}

function Verdictbadge({ v }: { v: Verdict }) {
  return <span className={`verdict v-${v}`}>{VERDICT_LABEL[v]}</span>;
}

function Bar({ done, taking, min }: { done: number; taking: number; min: number }) {
  const d = Math.min(100, (done / min) * 100);
  const t = Math.min(100 - d, (taking / min) * 100);
  return (
    <div className="bar" aria-hidden="true">
      <span className="bar-done" style={{ width: `${d}%` }} />
      <span className="bar-taking" style={{ width: `${t}%` }} />
    </div>
  );
}

/** "2025-1학기" → "25-1", "2025-여름계절" → "25-여름" */
function shortTerm(t: string) {
  return t.slice(2).replace("학기", "").replace("계절", "");
}

function gradeText(c: PlanCourse) {
  return c.grades.length ? `수강편람 대상 ${c.grades.join("·")}학년` : null;
}

function CourseFacts({ c, hint, recs }: { c: PlanCourse; hint?: MileageHint; recs?: Recommendation[] }) {
  const g = gradeText(c);
  return (
    <>
      {recs?.map((r) => (
        <div className="meta" key={`${r.cohort}-${r.when}`}>
          <span className="tag">공식 권장: {String(r.cohort).slice(2)}학번 {r.when}</span>
        </div>
      ))}
      <div className="meta">
        <span>
          {c.code} · {c.credits}학점{g ? ` · ${g}` : ""}
        </span>
      </div>
      {c.terms.length > 0 && <div className="meta"><span>개설 {c.terms.map(shortTerm).join(", ")}</span></div>}
      <div className="meta">
        {hint ? (
          <>
            <span>
              {hint.term} 신청 <b>{hint.applicants}</b>/정원 <b>{hint.capacity}</b>
            </span>
            <span>
              {hint.status.kind === "cutoff" || hint.status.kind === "provisional" ? "확정자 최저 " : ""}
              <StatusText status={hint.status} />
            </span>
            {hint.topicChanged && <span className="badge warn">주제 바뀜</span>}
          </>
        ) : (
          <span>{c.terms.length ? `최근 개설 ${c.terms[c.terms.length - 1]} · ` : ""}이 사이트에 마일리지 기록 없음</span>
        )}
      </div>
    </>
  );
}

type GroupBy = "grade" | "sem" | "year";
type SemFilter = "all" | "1" | "2" | "season";
const GROUP_LABEL: Record<GroupBy, string> = { grade: "학년별", sem: "학기별", year: "연도별" };

/** "2025-1학기", "2025-여름계절" 형식 */
function semOf(term: string): "1" | "2" | "season" {
  if (term.endsWith("-1학기")) return "1";
  if (term.endsWith("-2학기")) return "2";
  return "season";
}
function termMatches(term: string, sem: SemFilter, year: string): boolean {
  return (sem === "all" || semOf(term) === sem) && (year === "all" || term.startsWith(`${year}-`));
}
const SEM_NAME = { "1": "1학기에 열린 과목", "2": "2학기에 열린 과목", season: "계절학기에 열린 과목" } as const;

function groupCandidates(list: PlanCourse[], by: GroupBy, sem: SemFilter, year: string) {
  const groups = new Map<string, { key: string; label: string; items: PlanCourse[] }>();
  const put = (key: string, label: string, c: PlanCourse) => {
    if (!groups.has(key)) groups.set(key, { key, label, items: [] });
    const g = groups.get(key)!;
    if (!g.items.includes(c)) g.items.push(c);
  };
  for (const c of list) {
    if (by === "grade") {
      if (c.grades.length === 0) put("9", "대상 학년 정보 없음", c);
      // 여러 학년 대상이면 가장 낮은 학년에 둔다
      else put(String(c.grades[0]), `${c.grades[0]}학년 대상${c.grades.length > 1 ? "(이상 포함)" : ""}`, c);
    } else {
      for (const t of c.terms.filter((t) => termMatches(t, sem, year))) {
        if (by === "sem") put(semOf(t) === "season" ? "3" : semOf(t), SEM_NAME[semOf(t)], c);
        else put(String(9999 - Number(t.slice(0, 4))), `${t.slice(0, 4)}년에 열린 과목`, c);
      }
    }
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export default function PlanBuilder({ courses, hints, rules }: { courses: PlanCourse[]; hints: Record<string, MileageHint>; rules: RuleBook }) {
  const [profile, setProfile] = useState<Profile>(EMPTY);
  const [entries, setEntries] = useState<PlanEntry[]>([]);
  const [save, setSave] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("grade");
  const [semFilter, setSemFilter] = useState<SemFilter>("all");
  const [yearFilter, setYearFilter] = useState<string>("all");
  const [customCode, setCustomCode] = useState("");
  const [customCredits, setCustomCredits] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [keepBroken, setKeepBroken] = useState(false);
  const creditsOf = useMemo(() => new Map(courses.filter((c) => c.credits > 0).map((c) => [c.code, c.credits])), [courses]);

  // 저장본은 첫 렌더 뒤에 읽는다(서버 렌더와 어긋나지 않게)
  useEffect(() => {
    const stored = readStored();
    const plan = stored ? parsePlan(stored) : null;
    /* eslint-disable react-hooks/set-state-in-effect -- 브라우저 저장소는 마운트 뒤에만 읽을 수 있다(서버 렌더와 맞추려고) */
    if (plan) {
      // 목록에 있는 과목은 학점을 수강편람 값으로 맞춘다(가져온 파일의 임의 학점 방지)
      setProfile(plan.profile);
      setEntries(plan.entries.map((e) => (creditsOf.has(e.code) ? { ...e, credits: creditsOf.get(e.code)! } : e)));
      setSave(true);
    } else if (stored) {
      setMessage("이 기기에 저장된 기록을 읽지 못했습니다. 저장을 켜면 새 기록으로 덮어씁니다.");
      setKeepBroken(true);
    }
    setLoaded(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 마운트 때 한 번만 읽는다
  }, []);
  useEffect(() => {
    if (!loaded) return;
    if (save) writeStored(serializePlan(profile, entries));
    else if (!keepBroken) writeStored(null);
  }, [loaded, save, profile, entries, keepBroken]);

  const byCode = useMemo(() => new Map(courses.map((c) => [c.code, c])), [courses]);
  const match = matchSet(profile, rules);
  const set = match.kind === "supported" ? match.set : match.kind === "unsupported" ? match.set : undefined;
  // 로드맵용 요건: 지원 세트, 없으면 같은 학번대 일반학생 세트를 '참고'로만 쓴다
  const refSet = set ?? rules.requirementSets.find((s) => s.autoEvaluate);
  // 자동 판정 대상이 아니면 필수 과목 목록을 사실처럼 보여 주지 않는다
  const refOnly = match.kind !== "supported";
  const result = match.kind === "supported" ? evaluate(match.set, entries) : null;
  const chosen = new Set(entries.map((e) => e.code));
  const recsOf = (code: string) => (rules.recommendations ?? []).filter((r) => r.code === code);
  const years = useMemo(() => [...new Set(courses.flatMap((c) => c.terms.map((t) => t.slice(0, 4))))].sort().reverse(), [courses]);

  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  const found = q
    ? courses.filter((c) => c.code.toLowerCase().includes(q) || c.name.toLowerCase().replace(/\s+/g, "").includes(q)).slice(0, 12)
    : [];

  const add = (c: { code: string; credits: number }, custom = false) => {
    if (chosen.has(c.code)) return;
    setEntries((xs) => [...xs, { code: c.code, credits: c.credits, status: "done", ...(custom ? { custom: true } : {}) }]);
  };
  const setStatus = (code: string, status: EntryStatus) => setEntries((xs) => xs.map((e) => (e.code === code ? { ...e, status } : e)));
  const remove = (code: string) => setEntries((xs) => xs.filter((e) => e.code !== code));

  const addCustom = () => {
    const code = normalizeCode(customCode);
    const credits = Number(customCredits);
    if (!/^[A-Z]{3}\d{4}$/.test(code)) return setMessage("학정번호를 SLS1234 형식으로 넣어 주세요.");
    if (!(credits > 0 && credits <= 6)) return setMessage("학점을 1~6 사이로 넣어 주세요.");
    if (chosen.has(code)) return setMessage("이미 넣은 과목입니다.");
    if (byCode.has(code)) add(byCode.get(code)!);
    else add({ code, credits }, true);
    setCustomCode("");
    setCustomCredits("");
    setMessage(null);
  };

  const exportPlan = () => {
    const blob = new Blob([serializePlan(profile, entries)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "my-major-plan.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const importPlan = async (file: File) => {
    const plan = parsePlan(await file.text());
    if (!plan) return setMessage("가져올 수 없는 파일입니다. 이 화면에서 내보낸 파일인지 확인해 주세요.");
    setProfile(plan.profile);
    setEntries(plan.entries.map((e) => (creditsOf.has(e.code) ? { ...e, credits: creditsOf.get(e.code)! } : e)));
    setMessage(`${plan.entries.length}개 과목을 가져왔습니다.`);
  };
  const clearAll = () => {
    if (!window.confirm("이 화면의 입력과 이 기기에 저장한 기록을 모두 지울까요?")) return;
    setProfile(EMPTY);
    setEntries([]);
    setSave(false);
    writeStored(null);
  };

  // 앞으로 확인할 과목
  const missingRequired = refSet
    ? refSet.requirements.flatMap((r) =>
        r.requiredCourses
          .filter((code) => !entries.some((e) => e.code === code && e.status === "done"))
          .map((code) => ({ code, req: r.label })),
      )
    : [];
  const requiredCodes = new Set(refSet?.requirements.flatMap((r) => r.requiredCourses) ?? []);
  const electiveReq = refSet?.requirements.find((r) => r.id === "elective");
  const candidates = refSet
    ? courses.filter((c) => {
        if (chosen.has(c.code) || requiredCodes.has(c.code)) return false;
        const r = requirementFor(c.code, refSet.requirements);
        if (!r || r.id !== electiveReq?.id) return false;
        if (profile.studentType === "general" && c.athlete === "all") return false;
        // 개설 기록이 없는 과목(샘플·DB 모드 등)은 학기·연도로 거르지 않을 때만 보인다
        if (c.terms.length === 0) return semFilter === "all" && yearFilter === "all";
        return c.terms.some((t) => termMatches(t, semFilter, yearFilter));
      })
    : [];
  const hiddenAthlete =
    profile.studentType === "general" && refSet
      ? courses.filter(
          (c) =>
            c.athlete === "all" &&
            !chosen.has(c.code) &&
            requirementFor(c.code, refSet.requirements)?.id === electiveReq?.id &&
            (c.terms.length === 0 || c.terms.some((t) => termMatches(t, semFilter, yearFilter))),
        ).length
      : 0;
  const hasAthleteData = courses.some((c) => c.athlete);

  return (
    <div className="plan">
      <section aria-labelledby="step1">
        <h2 id="step1">1. 기본 정보</h2>
        <div className="card plan-card">
          <div className="field">
            <label htmlFor="entry-year">입학년도(학번)</label>
            <select
              id="entry-year"
              value={profile.entryYear ?? ""}
              onChange={(e) => setProfile({ ...profile, entryYear: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">선택</option>
              {YEARS.map((y) => (
                <option key={y} value={y}>
                  {String(y).slice(2)}학번 ({y})
                </option>
              ))}
            </select>
          </div>
          <fieldset className="choices">
            <legend>학생 유형</legend>
            {(
              [
                ["general", "일반학생"],
                ["athlete", "체육특기자"],
              ] as [StudentType, string][]
            ).map(([v, l]) => (
              <label key={v} className="choice">
                <input type="radio" name="student" checked={profile.studentType === v} onChange={() => setProfile({ ...profile, studentType: v })} />
                {l}
              </label>
            ))}
          </fieldset>
          <fieldset className="choices">
            <legend>전공 형태</legend>
            {(
              [
                ["single", "단일전공"],
                ["double", "복수전공"],
                ["transfer", "편입생"],
              ] as [MajorType, string][]
            ).map(([v, l]) => (
              <label key={v} className="choice">
                <input type="radio" name="major" checked={profile.majorType === v} onChange={() => setProfile({ ...profile, majorType: v })} />
                {l}
              </label>
            ))}
          </fieldset>
          {match.kind === "incomplete" && <p className="small muted">세 가지를 고르면 전공요건 점검이 켜집니다. 고르지 않아도 아래에서 과목과 마일리지 기록은 볼 수 있습니다.</p>}
          {match.kind === "supported" && (
            <p className="small">
              <b>{match.set.label}</b>으로 점검합니다. (규칙 v{match.set.version})
            </p>
          )}
          {match.kind === "unsupported" && (
            <p className="note warn-note" role="status">
              <b>확인 필요</b>: 이 유형은 자동 판정하지 않습니다. {match.reason}{" "}
              <a href="https://sportindustrystudies.yonsei.ac.kr/ysis/college/college04.do" target="_blank" rel="noreferrer">
                학과 졸업요건 게시판
              </a>
              과 연세포탈 졸업 자가진단으로 확인해 주세요.
            </p>
          )}
          {profile.studentType === "athlete" && (
            <p className="small muted">
              학과 기준상 3학년 2학기 이수 직전에 운동부를 그만두면 일반학생 졸업요건을 따릅니다. 해당되면 일반학생으로 골라 주세요.
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="step2">
        <h2 id="step2">2. 들은 전공 과목</h2>
        <div className="card plan-card">
          <div className="field">
            <label htmlFor="course-search">과목명 또는 학정번호 검색</label>
            <input id="course-search" type="search" value={query} placeholder="예: 개론, SLS2002, 운동생리학" onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </div>
          {q && (
            <ul className="pick-list" aria-label="검색 결과">
              {found.length === 0 && <li className="muted small">찾는 과목이 없습니다. 아래 &lsquo;목록에 없는 과목 직접 넣기&rsquo;로 넣을 수 있습니다.</li>}
              {found.map((c) => (
                <li key={c.code}>
                  <button type="button" className="pick" onClick={() => add(c)} disabled={chosen.has(c.code)} aria-label={`${c.name} ${c.code} 추가`}>
                    <span>
                      <b>{c.name}</b> <span className="muted small">{c.code} · {c.credits}학점</span>
                      {c.athlete && <span className="badge warn">{c.athlete === "all" ? "운동부 전용" : "일부 운동부 전용"}</span>}
                    </span>
                    <span className="pick-act">{chosen.has(c.code) ? "추가됨" : "+ 추가"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <details className="custom-add">
            <summary>목록에 없는 과목 직접 넣기</summary>
            <p className="small muted">
              이 사이트 목록은 2024-1학기 이후 개설된 SLS 과목과 학과가 인정하는 PED 과목만 담고 있습니다. 그 전에 들은 과목은 성적표의 학정번호와 학점을 그대로 넣어 주세요.
            </p>
            <div className="custom-row">
              <input aria-label="학정번호" placeholder="SLS1234" value={customCode} onChange={(e) => setCustomCode(e.target.value)} />
              <input aria-label="학점" placeholder="학점" inputMode="decimal" value={customCredits} onChange={(e) => setCustomCredits(e.target.value)} />
              <button type="button" className="btn" onClick={addCustom}>
                넣기
              </button>
            </div>
          </details>
          {message && (
            <p className="small" role="status">
              {message}
            </p>
          )}

          {entries.length === 0 ? (
            <p className="empty">아직 넣은 과목이 없습니다. 이때 결과는 &lsquo;미충족&rsquo;이 아니라 &lsquo;입력 전&rsquo;으로 보입니다.</p>
          ) : (
            <ul className="entry-list">
              {entries.map((e) => {
                const c = byCode.get(e.code);
                const r = refSet ? requirementFor(e.code, refSet.requirements) : null;
                return (
                  <li key={e.code}>
                    <div className="entry-head">
                      <span>
                        <b>{c?.name ?? e.code}</b>
                        <span className="muted small">
                          {" "}
                          {e.code} · {e.credits}학점{r ? ` · ${r.label}` : refSet ? " · 전공요건 밖" : ""}
                          {e.custom ? " · 직접 입력" : ""}
                        </span>
                      </span>
                      <button type="button" className="link-btn" onClick={() => remove(e.code)} aria-label={`${c?.name ?? e.code} 빼기`}>
                        빼기
                      </button>
                    </div>
                    <div className="seg" role="group" aria-label={`${c?.name ?? e.code} 이수 상태`}>
                      {(Object.keys(STATUS_LABEL) as EntryStatus[]).map((s) => (
                        <button key={s} type="button" aria-pressed={e.status === s} onClick={() => setStatus(e.code, s)}>
                          {STATUS_LABEL[s]}
                        </button>
                      ))}
                    </div>
                    {c && c.handbookType === "전기" && r && r.id === "elective" && (
                      <p className="small muted">수강편람 구분은 전공기초지만 22~26학번 규정은 SLS 과목을 모두 전공선택으로 셉니다. 학교 자가진단과 다르면 학교 기준을 따르세요.</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="small muted">F·NP·철회 과목은 넣지 않거나 &lsquo;확인 필요&rsquo;로 두세요. &lsquo;이수(인정)&rsquo;만 충족 계산에 들어갑니다.</p>
        </div>
      </section>

      <section aria-labelledby="step3">
        <h2 id="step3">3. 전공요건 점검</h2>
        {!result ? (
          <p className="card empty">
            {match.kind === "incomplete" ? "기본 정보를 고르면 보여 드립니다." : "이 유형은 자동 판정하지 않아 결과를 보여 주지 않습니다(확인 필요)."}
          </p>
        ) : (
          <div className="card plan-card">
            <p className="small muted">넣은 과목 기준입니다. 넣지 않은 과목은 들은 것으로 보지 않습니다.</p>
            <ul className="req-list">
              {result.results.map((r) => (
                <li key={r.id}>
                  <div className="req-head">
                    <b>{r.label}</b>
                    <Verdictbadge v={r.verdict} />
                  </div>
                  <Bar done={r.doneCredits} taking={r.takingCredits} min={r.minCredits} />
                  <div className="meta">
                    <span>
                      이수 <b>{r.doneCredits}</b> / {r.minCredits}학점
                    </span>
                    {r.verdict !== "empty" && r.remaining > 0 && <span>남은 {r.remaining}학점</span>}
                    {r.takingCredits > 0 && <span>수강 중 {r.takingCredits}학점</span>}
                    {r.unsureCredits > 0 && <span>확인 필요 {r.unsureCredits}학점</span>}
                  </div>
                  {r.verdict !== "empty" && r.missingRequired.length > 0 && (
                    <p className="small">필수 과목 미이수: {r.missingRequired.map((c) => byCode.get(c)?.name ?? c).join(", ")}</p>
                  )}
                  {r.reasons.map((t) => (
                    <p key={t} className="small warn-text">
                      {t}
                    </p>
                  ))}
                </li>
              ))}
              <li className="req-total">
                <div className="req-head">
                  <b>전공 총계</b>
                  <Verdictbadge v={result.total.verdict} />
                </div>
                <div className="meta">
                  <span>
                    이수 <b>{result.total.doneCredits}</b> / {result.total.minCredits}학점
                  </span>
                  {result.total.verdict !== "empty" && result.total.remaining > 0 && <span>남은 {result.total.remaining}학점</span>}
                </div>
              </li>
            </ul>
            {result.unmatched.length > 0 && <p className="small muted">전공요건에 들어가지 않아 세지 않은 과목: {result.unmatched.join(", ")}</p>}
            {match.kind === "supported" && match.set.nonCourse.length > 0 && (
              <>
                <h3 className="h3">과목 밖 요건 (이 화면에서 판정하지 않음)</h3>
                <ul className="noncourse">
                  {match.set.nonCourse.map((n) => (
                    <li key={n.id}>
                      <b>{n.label}</b>
                      <span className="small"> {n.detail}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="small muted">
              최종 확인: 연세포탈 › 학사정보시스템 › 학사행정 › 졸업 › 학점취득현황조회 › 자가진단. 이 결과와 다르면 학교 결과가 맞습니다.
            </p>
          </div>
        )}
      </section>

      <section aria-labelledby="step4">
        <h2 id="step4">4. 앞으로 확인할 과목</h2>
        <p className="small muted">
          과목마다 수강편람의 대상 학년, 최근 개설 학기, 이 사이트의 과거 마일리지 기록을 보여 줍니다. 학년별 공식 권장 학기는 확인한 자료(2026 신입생 자료집)에 1학년 1학기분만 있어, 그 과목에만 &lsquo;공식 권장&rsquo;을 붙였습니다. 과거 기록은 그 학기 결과일 뿐, 이번 학기에 몇 마일리지를 쓰라는 뜻이 아닙니다.
        </p>
        {refOnly && refSet && (
          <p className="note warn-note small">
            {match.kind === "incomplete" ? "기본 정보를 고르기 전이라" : "이 유형은 자동 판정 대상이 아니라"} 아래 과목 분류는{" "}
            <b>{refSet.label}</b> 기준 참고용입니다. 내게 맞는 필수 과목은 학과 졸업요건 게시판으로 확인해 주세요.
          </p>
        )}
        {missingRequired.length > 0 && !(refOnly && match.kind === "unsupported") && (
          <>
            <h3 className="h3">{refOnly ? "필수 과목(22~26학번 일반학생 기준, 참고)" : "아직 이수하지 않은 필수 과목"}</h3>
            <ul className="cand-list card">
              {missingRequired.map(({ code, req }) => {
                const c = byCode.get(code);
                return (
                  <li key={code}>
                    <div className="record-head">
                      <b>{c?.name ?? code}</b>
                      <span className="tag">{req}</span>
                    </div>
                    {c && <CourseFacts c={c} hint={hints[code]} recs={recsOf(code)} />}
                    {c?.hasMileage && <Link href={`/courses/${code}`}>과거 마일리지 기록 보기 →</Link>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <h3 className="h3">전공선택 후보</h3>
        <div className="filters" role="group" aria-label="후보 묶기">
          {(Object.keys(GROUP_LABEL) as GroupBy[]).map((g) => (
            <button key={g} type="button" className="chip" aria-pressed={groupBy === g} onClick={() => setGroupBy(g)}>
              {GROUP_LABEL[g]}
            </button>
          ))}
        </div>
        <div className="filters">
          <div className="field">
            <label htmlFor="sem-filter" className="sr-only">개설 학기</label>
            <select id="sem-filter" value={semFilter} onChange={(e) => setSemFilter(e.target.value as SemFilter)}>
              <option value="all">모든 학기</option>
              <option value="1">1학기 개설</option>
              <option value="2">2학기 개설</option>
              <option value="season">계절학기 개설</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="year-filter" className="sr-only">개설 연도</label>
            <select id="year-filter" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)}>
              <option value="all">모든 연도</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}년 개설
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="count muted">
          {candidates.length}과목 · 개설 기록은 이 사이트가 모은 {years.length ? `${years[years.length - 1]}~${years[0]}년` : ""} 수강편람 기준
          {hiddenAthlete > 0 && ` · 운동부 전용 ${hiddenAthlete}과목은 일반학생이라 뺐습니다`}
        </p>
        {!hasAthleteData && (
          <p className="note warn-note small">
            운동부(체육특기자) 전용 수업 목록은 아직 확인 중이라 표시하지 못했습니다. 일반학생은 들을 수 없는 과목이 후보에 섞여 있을 수 있으니 수강편람 비고를 함께 확인해 주세요.
          </p>
        )}
        {candidates.length === 0 ? (
          <p className="card empty">조건에 맞는 과목이 없습니다.</p>
        ) : (
          groupCandidates(candidates, groupBy, semFilter, yearFilter).map((g, i, all) => (
            <details key={g.key} className="cand-group" open={candidates.length <= 12 || i === 0}>
              <summary>
                <b>{g.label}</b> <span className="muted small">{g.items.length}과목</span>
              </summary>
              <ul className="cand-list card">
                {g.items.map((c) => (
                  <li key={c.code}>
                    <div className="record-head">
                      <b>
                        {c.name}
                        {c.athlete && <span className="badge warn">{c.athlete === "all" ? "운동부 전용" : "일부 운동부 전용"}</span>}
                      </b>
                      <button type="button" className="link-btn" onClick={() => add(c)} aria-label={`이수함: ${c.name}`}>
                        이수함
                      </button>
                    </div>
                    <CourseFacts c={c} hint={hints[c.code]} recs={recsOf(c.code)} />
                    {c.hasMileage && <Link href={`/courses/${c.code}`}>과거 마일리지 기록 보기 →</Link>}
                  </li>
                ))}
              </ul>
              {all.length > 1 && groupBy !== "grade" && i === 0 && <p className="small muted">여러 학기·연도에 열린 과목은 묶음마다 한 번씩 나옵니다.</p>}
            </details>
          ))
        )}
      </section>

      <section aria-labelledby="step5">
        <h2 id="step5">내 기록 보관</h2>
        <div className="card plan-card">
          <label className="check">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />이 기기(브라우저)에 저장
          </label>
          <p className="small muted">
            입력한 내용은 서버로 보내지 않습니다. 저장을 켜면 이 브라우저에만 남고, 끄면 바로 지워집니다. 공용 컴퓨터에서는 켜지 마세요. 성적·학번·이름은 받지 않습니다.
          </p>
          <div className="btn-row">
            <button type="button" className="btn" onClick={exportPlan} disabled={entries.length === 0 && !profile.entryYear}>
              파일로 내보내기
            </button>
            <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
              파일 가져오기
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importPlan(f);
                e.target.value = "";
              }}
            />
            <button type="button" className="btn danger" onClick={clearAll}>
              내 기록 삭제
            </button>
          </div>
        </div>
      </section>

      {refSet && <Sources rules={rules} ids={[...refSet.sources, ...new Set((rules.recommendations ?? []).map((r) => r.source))]} />}
    </div>
  );
}

function Sources({ rules, ids }: { rules: RuleBook; ids: string[] }) {
  return (
    <section aria-labelledby="sources">
      <h2 id="sources">규칙 출처</h2>
      <ul className="source-list small">
        {ids.map((id) => {
          const s = rules.sources.find((x) => x.id === id);
          if (!s) return null;
          return (
            <li key={id}>
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.title}
              </a>
              <span className="muted">
                {" "}
                · {s.publisher}
                {s.updatedOn ? ` · 갱신 ${s.updatedOn}` : ""} · 확인 {s.checkedOn}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
