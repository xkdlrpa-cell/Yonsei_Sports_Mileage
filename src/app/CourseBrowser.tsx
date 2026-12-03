"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { TermRow } from "@/lib/browse";
import { pickRows } from "@/lib/browse";
import type { RecordStatus } from "@/lib/mileage";
import type { SemesterCode } from "@/lib/types";

export type CourseRow = TermRow & {
  /** 개설 목록의 가장 최근 학기에 열렸는지 */
  offeredNow: boolean;
};

type Sort = "rate" | "cutoff" | "name";

function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="muted">–</span>;
  if (value === 0) return <span className="muted">±0</span>;
  return (
    <span className={value > 0 ? "up" : "down"}>
      <span aria-hidden="true">{value > 0 ? "▲" : "▼"}</span>
      <span className="sr-only">{value > 0 ? "증가 " : "감소 "}</span>
      {Math.abs(value)}
    </span>
  );
}

/**
 * tieDetail=false 면 동점 설명을, warnDetail=false 면 검증 필요 사유를 스크린리더용으로 넣지 않는다
 * (바로 옆에 같은 설명을 글로 보여 주는 모바일 카드에서 두 번 읽히지 않게)
 */
export function StatusText({
  status,
  note,
  tieDetail = true,
  warnDetail = true,
}: {
  status: RecordStatus | null;
  note?: string | null;
  tieDetail?: boolean;
  warnDetail?: boolean;
}) {
  if (!status) return <span className="muted">{note ?? "기록 없음"}</span>;
  return (
    <>
      {status.kind === "cutoff" ? <b>{status.text}</b> : <span className="muted">{status.text}</span>}
      {status.tie && (
        <span className="badge tie" title={tieDetail ? status.tie : undefined}>
          동점 갈림{tieDetail && <span className="sr-only">: {status.tie}</span>}
        </span>
      )}
      {status.warning && (
        <span className="badge warn" title={warnDetail ? status.warning : undefined}>
          검증 필요{warnDetail && <span className="sr-only">: {status.warning}</span>}
        </span>
      )}
    </>
  );
}

function Limits({ r }: { r: CourseRow }) {
  if (!r.athlete && !r.limits.length) return null;
  return (
    <div className="limits">
      {r.athlete === "all" && <span className="tag limit">운동부 전용</span>}
      {r.athlete === "some" && <span className="tag limit">운동부 전용 분반 있음</span>}
      {r.limits.map((l) => (
        <span key={l} className="tag limit">
          {l}
        </span>
      ))}
    </div>
  );
}

const cutoffValue = (r: CourseRow) => (r.status?.kind === "cutoff" ? Number(r.status.text) : -1);

export default function CourseBrowser({
  rows,
  offeredLabel,
  years,
}: {
  rows: CourseRow[];
  offeredLabel: string | null;
  years: number[];
}) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("전체");
  const [year, setYear] = useState<number | null>(null);
  const [smt, setSmt] = useState<SemesterCode | null>(null);
  const [grade, setGrade] = useState<number | null>(null);
  const [overOnly, setOverOnly] = useState(false);
  const [nowOnly, setNowOnly] = useState(false);
  const [withAthlete, setWithAthlete] = useState(false);
  const [sort, setSort] = useState<Sort>("rate");
  const categories = useMemo(() => ["전체", ...[...new Set(rows.map((r) => r.category))].sort()], [rows]);
  const grades = useMemo(() => [...new Set(rows.flatMap((r) => r.grades))].sort((a, b) => a - b), [rows]);
  const picked = useMemo(() => pickRows(rows, { year, smtDivCd: smt }) as CourseRow[], [rows, year, smt]);

  const [shown, hiddenAthlete] = useMemo(() => {
    const norm = (t: string) => t.toLowerCase().replace(/\s+/g, "");
    const needle = norm(q.trim());
    const list = picked
      .map((r) => {
        // 과목명·학정번호에 안 걸리고 분반 주제에만 걸리면, 그 분반으로 바로 가게 한다
        const direct = !needle || norm(r.name).includes(needle) || r.code.toLowerCase().includes(needle);
        const topic = !direct ? r.topics.find((t) => norm(t.name).includes(needle)) : undefined;
        return { r, ok: direct || !!topic, topic };
      })
      .filter(
        ({ r, ok }) =>
          ok &&
          (category === "전체" || r.category === category) &&
          (!overOnly || r.status?.kind === "cutoff" || r.status?.kind === "provisional" || r.status?.kind === "unknown") &&
          (!nowOnly || r.offeredNow) &&
          (grade === null || r.grades.includes(grade)),
      );
    // 다른 조건에 맞는 과목 중 운동부 전용이라 숨긴 수를 함께 센다
    const visible = withAthlete ? list : list.filter(({ r }) => r.athlete !== "all");
    const byName = (a: CourseRow, b: CourseRow) => a.name.localeCompare(b.name, "ko");
    const sorted = visible.sort(({ r: a }, { r: b }) => {
      // 기록 없는 과목은 항상 뒤로
      if (!!a.status !== !!b.status) return a.status ? -1 : 1;
      if (sort === "name") return byName(a, b);
      if (sort === "cutoff") return cutoffValue(b) - cutoffValue(a) || (b.rate ?? -1) - (a.rate ?? -1) || byName(a, b);
      return (b.rate ?? -1) - (a.rate ?? -1) || byName(a, b);
    });
    return [sorted, list.length - visible.length] as const;
  }, [picked, q, category, overOnly, nowOnly, grade, withAthlete, sort]);

  const href = (r: CourseRow, topic?: { section: string }) => {
    const sec = topic?.section ?? r.section;
    return `/courses/${r.code}${sec ? `?section=${sec}` : ""}`;
  };

  return (
    <>
      <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <label className="field grow">
          <span className="sr-only">과목명, 학정번호, 분반 주제 검색</span>
          <input
            type="search"
            placeholder="과목명·학정번호·주제 (예: 수영, SLS2002, 야구)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="sr-only">과목 종별</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c === "전체" ? "종별 전체" : c}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="sr-only">연도</span>
          <select value={year ?? ""} onChange={(e) => setYear(e.target.value ? Number(e.target.value) : null)}>
            <option value="">연도 전체</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}년
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="sr-only">학기</span>
          <select value={smt ?? ""} onChange={(e) => setSmt((e.target.value || null) as SemesterCode | null)}>
            <option value="">학기 전체</option>
            <option value="10">1학기</option>
            <option value="20">2학기</option>
          </select>
        </label>
        <label className="field">
          <span className="sr-only">학년</span>
          <select value={grade ?? ""} onChange={(e) => setGrade(e.target.value ? Number(e.target.value) : null)}>
            <option value="">학년 전체</option>
            {grades.map((g) => (
              <option key={g} value={g}>
                {g}학년
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="sr-only">정렬</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="rate">경쟁률 높은 순</option>
            <option value="cutoff">확정자 최저 높은 순</option>
            <option value="name">이름 순</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={overOnly} onChange={(e) => setOverOnly(e.target.checked)} />
          정원 초과만
        </label>
        <label className="check">
          <input type="checkbox" checked={withAthlete} onChange={(e) => setWithAthlete(e.target.checked)} />
          운동부 전용 과목 포함
        </label>
        {offeredLabel && (
          <label className="check">
            <input type="checkbox" checked={nowOnly} onChange={(e) => setNowOnly(e.target.checked)} />
            {offeredLabel} 개설만
          </label>
        )}
      </form>
      <p className="muted count" aria-live="polite">
        {year === null && smt === null ? "과목마다 가장 최근 학기" : `${year ? `${year}년 ` : ""}${smt ? (smt === "10" ? "1학기" : "2학기") : ""}`.trim() + " 기준"} ·{" "}
        {shown.length}개
        {hiddenAthlete > 0 && ` · 운동부 전용 ${hiddenAthlete}개 숨김`}
      </p>

      <div className="card table-wrap desktop-only">
        <table>
          <thead>
            <tr>
              <th scope="col">과목</th>
              <th scope="col">종별</th>
              <th scope="col">최근 학기</th>
              <th scope="col" className="num">정원</th>
              <th scope="col" className="num">신청</th>
              <th scope="col" className="num">경쟁률</th>
              <th scope="col" className="num">확정자 최저</th>
              <th scope="col" className="num">평균</th>
              <th scope="col" className="num">평균 변화<span className="th-sub">직전 개설 대비</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ r, topic }) => (
              <tr key={r.key}>
                <td className="name-cell">
                  <Link href={href(r, topic)}>{r.name}</Link>
                  {topic && <div className="small">{topic.section}분반 · {topic.name}</div>}
                  <div className="muted small">
                    {r.code}
                    {r.section && (topic && topic.section !== r.section ? ` · 수치는 ${r.section}분반 기준` : `-${r.section}`)}
                    {r.sections > 1 && ` · 분반 ${r.sections}개`}
                    {r.grades.length > 0 && ` · ${r.grades.join("·")}학년`}
                  </div>
                </td>
                <td className="tags-cell">
                  <span className="tag">{r.category}</span>
                  {r.offeredNow && offeredLabel && <span className="tag now">{offeredLabel} 개설</span>}
                  <Limits r={r} />
                </td>
                <td>{r.term ?? "–"}</td>
                <td className="num">{r.capacity ?? "–"}</td>
                <td className="num">{r.applicants ?? "–"}</td>
                <td className="num">{r.rate === null ? "–" : `${r.rate.toFixed(2)} : 1`}</td>
                <td className="num status-cell">
                  <StatusText status={r.status} note={r.note} />
                </td>
                <td className="num">{r.avg ?? "–"}</td>
                <td className="num">
                  {r.topicChanged ? <span className="muted small">주제 바뀜</span> : <Change value={r.avgChange} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="card course-list">
        {shown.map(({ r, topic }) => (
          <li key={r.key}>
            <Link href={href(r, topic)} className="course-item">
              <div className="name">{r.name}</div>
              {topic && <div className="small">{topic.section}분반 · {topic.name}</div>}
              <div className="muted small">
                {r.code}
                {r.section && (topic && topic.section !== r.section ? ` · 수치는 ${r.section}분반 기준` : `-${r.section}`)} · {r.category}
                {r.grades.length > 0 && ` · ${r.grades.join("·")}학년`}
                {r.sections > 1 && ` · 분반 ${r.sections}개`}
                {r.offeredNow && offeredLabel && ` · ${offeredLabel} 개설`}
              </div>
              <Limits r={r} />
              <div className="meta">
                {r.term && <span>{r.term}</span>}
                <span>
                  경쟁률 <b>{r.rate === null ? "–" : `${r.rate.toFixed(2)}:1`}</b>
                </span>
                <span>
                  확정자 최저 <StatusText status={r.status} note={r.note} tieDetail={false} />
                </span>
                {r.status?.tie && <span className="tie-text">{r.status.tie}</span>}
                {r.avg !== null && (
                  <span>
                    평균 <b>{r.avg}</b>
                  </span>
                )}
                {r.topicChanged && <span>평균 변화: 주제 바뀜</span>}
                {r.avgChange !== null && (
                  <span>
                    평균 변화(직전 개설 대비) <Change value={r.avgChange} />
                  </span>
                )}
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="muted">조건에 맞는 과목이 없습니다.</p>}
    </>
  );
}
