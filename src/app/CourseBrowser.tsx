"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { RecordStatus } from "@/lib/mileage";

export interface CourseRow {
  code: string;
  name: string;
  category: string;
  /** 최근 학기 대표 분반. 기록이 없으면 null */
  section: string | null;
  term: string | null;
  capacity: number | null;
  applicants: number | null;
  rate: number | null;
  status: RecordStatus | null;
  avg: number | null;
  avgChange: number | null;
  /** 직전 개설 학기와 주제가 달라 평균 변화를 비교하지 않음 */
  topicChanged: boolean;
  /** 분반별 주제(검색 대상) */
  topics: { section: string; name: string }[];
  sections: number;
  /** 개설 목록의 가장 최근 학기에 열렸는지 */
  offeredNow: boolean;
}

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

export function StatusText({ status }: { status: RecordStatus | null }) {
  if (!status) return <span className="muted">기록 없음</span>;
  return (
    <>
      {status.kind === "cutoff" ? <b>{status.text}</b> : <span className="muted">{status.text}</span>}
      {status.tie && (
        <span className="badge tie" title={status.tie}>
          동점 갈림<span className="sr-only">: {status.tie}</span>
        </span>
      )}
      {status.warning && (
        <span className="badge warn" title={status.warning}>
          검증 필요<span className="sr-only">: {status.warning}</span>
        </span>
      )}
    </>
  );
}

const cutoffValue = (r: CourseRow) => (r.status?.kind === "cutoff" ? Number(r.status.text) : -1);

export default function CourseBrowser({ rows, offeredLabel }: { rows: CourseRow[]; offeredLabel: string | null }) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("전체");
  const [overOnly, setOverOnly] = useState(false);
  const [nowOnly, setNowOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("rate");
  const categories = useMemo(() => ["전체", ...[...new Set(rows.map((r) => r.category))].sort()], [rows]);

  const shown = useMemo(() => {
    const norm = (t: string) => t.toLowerCase().replace(/\s+/g, "");
    const needle = norm(q.trim());
    const list = rows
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
          (!nowOnly || r.offeredNow),
      );
    const byName = (a: CourseRow, b: CourseRow) => a.name.localeCompare(b.name, "ko");
    return list.sort(({ r: a }, { r: b }) => {
      // 기록 없는 과목은 항상 뒤로
      if (!!a.status !== !!b.status) return a.status ? -1 : 1;
      if (sort === "name") return byName(a, b);
      if (sort === "cutoff") return cutoffValue(b) - cutoffValue(a) || (b.rate ?? -1) - (a.rate ?? -1) || byName(a, b);
      return (b.rate ?? -1) - (a.rate ?? -1) || byName(a, b);
    });
  }, [rows, q, category, overOnly, nowOnly, sort]);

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
        {offeredLabel && (
          <label className="check">
            <input type="checkbox" checked={nowOnly} onChange={(e) => setNowOnly(e.target.checked)} />
            {offeredLabel} 개설만
          </label>
        )}
      </form>
      <p className="muted count" aria-live="polite">
        {shown.length}과목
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
              <tr key={r.code}>
                <td className="name-cell">
                  <Link href={href(r, topic)}>{r.name}</Link>
                  {topic && <div className="small">{topic.section}분반 · {topic.name}</div>}
                  <div className="muted small">
                    {r.code}
                    {r.section && (topic && topic.section !== r.section ? ` · 수치는 ${r.section}분반 기준` : `-${r.section}`)}
                    {r.sections > 1 && ` · 분반 ${r.sections}개`}
                  </div>
                </td>
                <td>
                  <span className="tag">{r.category}</span>
                  {r.offeredNow && offeredLabel && <span className="tag now">{offeredLabel} 개설</span>}
                </td>
                <td>{r.term ?? "–"}</td>
                <td className="num">{r.capacity ?? "–"}</td>
                <td className="num">{r.applicants ?? "–"}</td>
                <td className="num">{r.rate === null ? "–" : `${r.rate.toFixed(2)} : 1`}</td>
                <td className="num status-cell">
                  <StatusText status={r.status} />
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
          <li key={r.code}>
            <Link href={href(r, topic)} className="course-item">
              <div className="name">{r.name}</div>
              {topic && <div className="small">{topic.section}분반 · {topic.name}</div>}
              <div className="muted small">
                {r.code}
                {r.section && (topic && topic.section !== r.section ? ` · 수치는 ${r.section}분반 기준` : `-${r.section}`)} · {r.category}
                {r.sections > 1 && ` · 분반 ${r.sections}개`}
                {r.offeredNow && offeredLabel && ` · ${offeredLabel} 개설`}
              </div>
              <div className="meta">
                {r.term && <span>{r.term}</span>}
                <span>
                  경쟁률 <b>{r.rate === null ? "–" : `${r.rate.toFixed(2)}:1`}</b>
                </span>
                <span>
                  확정자 최저 <StatusText status={r.status} />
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
