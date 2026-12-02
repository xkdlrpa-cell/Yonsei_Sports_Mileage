export const revalidate = 3600;

import Link from "next/link";
import { notFound } from "next/navigation";
import { loadDataset } from "@/lib/data";
import { competitionRate, courseTrend, cutoffText, summarizeCourses, termLabel } from "@/lib/mileage";
import type { MileageRecord } from "@/lib/types";

function TrendChart({ rows }: { rows: MileageRecord[] }) {
  const pts = rows.filter((r) => r.avgMlg !== null);
  if (pts.length < 2) return <p className="muted">추이를 그릴 학기가 2개 이상 필요합니다.</p>;
  const W = 640, H = 240, L = 40, R = 28, T = 12, B = 36;
  const max = Math.max(36, ...pts.map((r) => r.maxMlg ?? 0));
  const x = (i: number) => L + (i * (W - L - R)) / (pts.length - 1);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const line = (get: (r: MileageRecord) => number | null) =>
    pts.map((r, i) => (get(r) === null ? null : `${x(i)},${y(get(r)!)}`)).filter(Boolean).join(" ");
  const ticks = [0, Math.round(max / 2), max];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="학기별 평균 마일리지와 커트라인 추이">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--line)" />
          <text x={L - 6} y={y(t) + 4} fontSize="13" textAnchor="end" fill="var(--muted)">{t}</text>
        </g>
      ))}
      <polyline points={line((r) => r.cutoffMlg)} fill="none" stroke="var(--up)" strokeWidth="2" strokeDasharray="4 4" />
      <polyline points={line((r) => r.avgMlg)} fill="none" stroke="var(--brand)" strokeWidth="2.5" />
      {pts.map((r, i) => (
        <g key={`${r.syy}-${r.smtDivCd}-${r.section}`}>
          <circle cx={x(i)} cy={y(r.avgMlg!)} r="3.5" fill="var(--brand)" />
          <text x={x(i)} y={H - 12} fontSize="13" textAnchor="middle" fill="var(--muted)">
            {`${String(r.syy).slice(2)}-${r.smtDivCd === "10" ? 1 : r.smtDivCd === "20" ? 2 : r.smtDivCd}`}
          </text>
        </g>
      ))}
    </svg>
  );
}

export default async function CoursePage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ section?: string }>;
}) {
  const { code } = await params;
  const { section: wanted } = await searchParams;
  const { courses, records, sectionNames } = await loadDataset();
  const course = courses.find((c) => c.code === code.toUpperCase());
  const all = courseTrend(records, code.toUpperCase());
  if (!course && all.length === 0) notFound();
  const sections = [...new Set(all.map((r) => r.section))].sort();
  // 목록 화면과 같은 대표 분반(최근 학기에서 경쟁률이 가장 높은 분반)을 보여 준다
  // ?section= 이 있으면 그 분반, 없으면 목록 화면과 같은 대표 분반(최근 학기에서 경쟁률이 가장 높은 분반)
  const section =
    wanted && sections.includes(wanted) ? wanted : (summarizeCourses(all)[0]?.latest.section ?? sections[0]);
  const sectionName = sectionNames[`${code.toUpperCase()}-${section}`];
  const rows = courseTrend(records, code.toUpperCase(), section);
  const last = rows[rows.length - 1];

  return (
    <>
      <p className="muted" style={{ margin: "0 0 8px" }}><Link href="/">← 과목 목록</Link></p>
      <h1>{course?.name ?? code}</h1>
      {sectionName && sectionName !== course?.name && <p style={{ margin: "0 0 4px", fontWeight: 600 }}>{sectionName}</p>}
      <p className="lead">
        {code.toUpperCase()}-{section}
        {course && <> · {course.category}{course.kind !== "미분류" && ` · ${course.kind}`} · {course.evaluation} · {course.credits}학점</>}
      </p>

      {sections.length > 1 && (
        <nav className="sections" aria-label="분반 선택">
          {sections.map((sec) => (
            <Link
              key={sec}
              href={`/courses/${code.toUpperCase()}?section=${sec}`}
              className={sec === section ? "chip active" : "chip"}
              title={sectionNames[`${code.toUpperCase()}-${sec}`]}
            >
              {sec}분반
            </Link>
          ))}
        </nav>
      )}

      {last && (
        <div className="stats">
          <div className="card stat"><div className="label">최근 학기</div><div className="value" style={{ fontSize: 17 }}>{termLabel(last)}</div></div>
          <div className="card stat"><div className="label">경쟁률</div><div className="value">{competitionRate(last)?.toFixed(2) ?? "–"}</div></div>
          <div className="card stat"><div className="label">평균 마일리지</div><div className="value">{last.avgMlg ?? "–"}</div></div>
          <div className="card stat"><div className="label">커트라인</div><div className="value">{cutoffText(last)}</div></div>
        </div>
      )}

      <h2>학기별 추이</h2>
      <div className="card chart">
        <TrendChart rows={rows} />
        <div className="legend">
          <span><i style={{ background: "var(--brand)" }} />평균</span>
          <span><i style={{ background: "var(--up)" }} />커트라인(미달 학기 제외)</span>
        </div>
      </div>

      <h2>기록</h2>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>학기</th>
              <th className="num desktop-only">정원</th>
              <th className="num">신청</th>
              <th className="num">경쟁률</th>
              <th className="num">커트라인</th>
              <th className="num desktop-only">최저</th>
              <th className="num">평균</th>
              <th className="num desktop-only">최고</th>
            </tr>
          </thead>
          <tbody>
            {[...rows].reverse().map((r) => (
              <tr key={`${r.syy}-${r.smtDivCd}`}>
                <td>{termLabel(r)}</td>
                <td className="num desktop-only">{r.capacity}</td>
                <td className="num">{r.applicants}</td>
                <td className="num">{competitionRate(r)?.toFixed(2) ?? "–"}</td>
                <td className="num"><b>{cutoffText(r)}</b></td>
                <td className="num desktop-only">{r.minMlg ?? "–"}</td>
                <td className="num">{r.avgMlg ?? "–"}</td>
                <td className="num desktop-only">{r.maxMlg ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        커트라인은 수강이 확정된 학생 중 가장 낮은 마일리지입니다. 같은 마일리지라도 전공 여부, 졸업 신청, 이수 학점 같은 동점 처리 기준에 따라 갈릴 수 있습니다. 최저·평균·최고는 신청자 전체 기준이라 최저값은 커트라인이 아닙니다.
        {sections.length > 1 && ` 이 과목은 분반이 ${sections.length}개입니다. 위에서 분반을 고르세요.`}
      </p>
    </>
  );
}
