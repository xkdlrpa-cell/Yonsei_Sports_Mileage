export const revalidate = 3600;

import Link from "next/link";
import { loadDataset } from "@/lib/data";
import { cutoffText, summarizeCourses, termLabel } from "@/lib/mileage";

function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="muted">–</span>;
  if (value === 0) return <span className="muted">±0</span>;
  return <span className={value > 0 ? "up" : "down"}>{value > 0 ? `▲${value}` : `▼${-value}`}</span>;
}

export default async function Home() {
  const { courses, records } = await loadDataset();
  const byCode = new Map(courses.map((c) => [c.code, c]));
  const summaries = summarizeCourses(records);

  return (
    <>
      <h1>전공 과목 마일리지</h1>
      <p className="lead">과목마다 가장 최근에 열린 학기의 경쟁률이 높은 순서입니다. 커트라인은 수강이 확정된 학생 중 가장 낮은 마일리지이고, 미달은 신청자 전원이 들어갈 수 있었던 학기입니다.</p>

      <div className="card table-wrap desktop-only">
        <table>
          <thead>
            <tr>
              <th>과목</th>
              <th>구분</th>
              <th>최근 학기</th>
              <th className="num">정원</th>
              <th className="num">신청</th>
              <th className="num">경쟁률</th>
              <th className="num">커트라인</th>
              <th className="num">평균 마일리지</th>
              <th className="num">직전 개설 대비</th>
            </tr>
          </thead>
          <tbody>
            {summaries.map((s) => {
              const c = byCode.get(s.course);
              return (
                <tr key={s.course}>
                  <td className="name-cell">
                    <Link href={`/courses/${s.course}?section=${s.latest.section}`}>{c?.name ?? s.course}</Link>
                    <div className="muted" style={{ fontSize: 13 }}>{s.course}-{s.latest.section}</div>
                  </td>
                  <td>
                    {c && <span className="tag">{c.category}</span>}
                    {c && c.kind !== "미분류" && <span className="tag">{c.kind}</span>}
                  </td>
                  <td>{termLabel(s.latest)}</td>
                  <td className="num">{s.latest.capacity}</td>
                  <td className="num">{s.latest.applicants}</td>
                  <td className="num">{s.latestRate === null ? "–" : `${s.latestRate.toFixed(2)} : 1`}</td>
                  <td className="num"><b>{cutoffText(s.latest)}</b></td>
                  <td className="num">{s.latest.avgMlg ?? "–"}</td>
                  <td className="num"><Change value={s.avgChange} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="card course-list">
        {summaries.map((s) => {
          const c = byCode.get(s.course);
          return (
            <li key={s.course}>
              <Link href={`/courses/${s.course}?section=${s.latest.section}`} className="course-item">
                <div className="name">{c?.name ?? s.course}</div>
                <div className="meta">
                  <span>{termLabel(s.latest)}</span>
                  <span>경쟁률 <b>{s.latestRate === null ? "–" : `${s.latestRate.toFixed(2)}:1`}</b></span>
                  <span>커트라인 <b>{cutoffText(s.latest)}</b></span>
                  <span>평균 <b>{s.latest.avgMlg ?? "–"}</b></span>
                  {s.avgChange !== null && <span>직전 개설 대비 <Change value={s.avgChange} /></span>}
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
