export const revalidate = 3600;

import Link from "next/link";
import { notFound } from "next/navigation";
import { loadDataset } from "@/lib/data";
import { compareTerm, competitionRate, courseTrend, priorityNote, recordStatus, sameTopic, shortStatus, topicDiffers, summarizeCourses, termLabel, termRange } from "@/lib/mileage";
import type { Course, MileageRecord, TermKey } from "@/lib/types";
import { StatusText } from "../../CourseBrowser";

const shortTerm = (t: TermKey) =>
  `${String(t.syy).slice(2)}-${t.smtDivCd === "10" ? 1 : t.smtDivCd === "20" ? 2 : t.smtDivCd === "11" ? "여름" : "겨울"}`;

/**
 * 학기별 평균(실선)과 확정자 최저(점선). 가로축은 과목 전체의 학기 범위를 빠짐없이 깔아,
 * 개설되지 않았거나 값이 없는 학기와 주제가 바뀐 학기에서는 선을 끊는다(결측을 이어 그리지 않음).
 */
/** 차트에는 검증이 끝난 확정자 최저만 그린다(검증 필요·잠정 값은 표에서만) */
const shownCutoff = (r: MileageRecord) => (recordStatus(r).kind === "cutoff" ? r.cutoffMlg : null);

/** 평가 방식 한 줄 설명. 수강편람 원문 값이 이 둘이 아니면 설명 없이 원문만 보여 준다 */
const EVALUATION_NOTE: Record<string, string> = {
  절대평가: "수강생끼리 등급 비율을 나누지 않고 평가",
  "P/NP": "등급 없이 통과(P)·미통과(NP)로만 평가",
};

function CourseFacts({ course, basis }: { course: Course; basis: string | null }) {
  const lesson = [course.delivery, course.hours ? `주 ${course.hours}교시` : "", course.credits ? `${course.credits}학점` : ""].filter(Boolean);
  return (
    <section className="card facts" aria-labelledby="facts-title">
      <h2 id="facts-title">과목 성격</h2>
      <dl>
        <div>
          <dt>실기/이론</dt>
          <dd>
            {course.kind === "미분류" || !course.kindSource ? (
              <>
                <span className="muted">확인 전</span>
                <span className="fact-note">수강편람에 실기/이론 칸이 없어, 학과 학생이 확인한 과목만 표시합니다</span>
              </>
            ) : (
              <>
                <b>{course.kind}</b>
                <span className="fact-note">근거: {course.kindSource}</span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>평가 방식</dt>
          <dd>
            {course.evaluation ? <b>{course.evaluation}</b> : <span className="muted">정보 없음</span>}
            {EVALUATION_NOTE[course.evaluation] && <span className="fact-note">{EVALUATION_NOTE[course.evaluation]}</span>}
          </dd>
        </div>
        <div>
          <dt>수업</dt>
          <dd>{lesson.length ? lesson.join(" · ") : <span className="muted">정보 없음</span>}</dd>
        </div>
      </dl>
      {basis && <p className="fact-note">평가 방식·수업은 수강편람 {basis} 기준</p>}
    </section>
  );
}

function TrendChart({ terms, rows, missing }: { terms: TermKey[]; rows: MileageRecord[]; missing: (t: TermKey) => string }) {
  if (rows.length === 0) return <p className="muted">이 분반은 기록이 없습니다.</p>;
  if (terms.length < 2) return <p className="muted">추이를 그리려면 학기가 2개 이상 필요합니다.</p>;
  const at = terms.map((t) => rows.find((r) => compareTerm(r, t) === 0) ?? null);
  const W = 460, H = 250, L = 34, R = 16, T = 28, B = 42;
  const max = Math.max(36, ...rows.map((r) => r.maxBid ?? r.maxMlg ?? 0));
  const x = (i: number) => L + (i * (W - L - R)) / (terms.length - 1);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const segments = (get: (r: MileageRecord) => number | null) => {
    const out: string[][] = [];
    let cur: string[] = [];
    at.forEach((r, i) => {
      const v = r ? get(r) : null;
      const prev = i > 0 ? at[i - 1] : null;
      // 주제가 같다고 확인된 학기끼리만 선으로 잇는다
      const notSame = !!r && !!prev && !sameTopic(r.topic, prev.topic);
      if (v === null || notSame) {
        if (cur.length) out.push(cur);
        cur = [];
      }
      if (v !== null) cur.push(`${x(i)},${y(v)}`);
    });
    if (cur.length) out.push(cur);
    return out;
  };
  const ticks = [0, Math.round(max / 2), max];
  const topicBreaks = at
    .map((r, i) => (i > 0 && r && at[i - 1] && topicDiffers(r.topic, at[i - 1]!.topic) ? i : -1))
    .filter((i) => i > 0);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="학기별 평균 마일리지와 확정자 최저 마일리지 추이. 아래 기록 표에 같은 숫자가 있습니다.">
      <text x={4} y={12} fontSize="12" fill="var(--muted)">마일리지</text>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--line)" />
          <text x={L - 6} y={y(t) + 4} fontSize="14" textAnchor="end" fill="var(--muted)">{t}</text>
        </g>
      ))}
      {topicBreaks.map((i) => (
        <line key={`b${i}`} x1={(x(i) + x(i - 1)) / 2} x2={(x(i) + x(i - 1)) / 2} y1={T} y2={H - B} stroke="var(--muted)" strokeDasharray="2 4" />
      ))}
      {segments((r) => r.avgMlg).map((seg, k) => (
        <polyline key={`a${k}`} points={seg.join(" ")} fill="none" stroke="var(--brand)" strokeWidth="2.5" />
      ))}
      {segments(shownCutoff).map((seg, k) => (
        <polyline key={`c${k}`} points={seg.join(" ")} fill="none" stroke="var(--up)" strokeWidth="2" strokeDasharray="5 4" />
      ))}
      {at.map((r, i) => (
        <g key={i}>
          {r?.avgMlg != null && <circle cx={x(i)} cy={y(r.avgMlg)} r="4" fill="var(--brand)" />}
          {r && shownCutoff(r) !== null && (
            <rect x={x(i) - 4} y={y(shownCutoff(r)!) - 4} width="8" height="8" fill="var(--surface)" stroke="var(--up)" strokeWidth="2" />
          )}
          <text x={x(i)} y={H - 20} fontSize="14" textAnchor="middle" fill={r ? "var(--text)" : "var(--muted)"}>
            {shortTerm(terms[i])}
          </text>
          {!r && (
            <text x={x(i)} y={H - 4} fontSize="12" textAnchor="middle" fill="var(--muted)">
              {/* 개설 목록에 있는데 결과가 없으면 미개설이 아니다(폐강·마일리지 미적용·미확인) */}
              {missing(terms[i])}
            </text>
          )}
          {r && shownCutoff(r) === null && (
            <text x={x(i)} y={H - 4} fontSize="12" textAnchor="middle" fill="var(--muted)">
              {shortStatus(recordStatus(r))}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

function SectionPicker({ code, sections, current, label }: { code: string; sections: SectionInfo[]; current: string; label: (s: SectionInfo) => string }) {
  const links = (
    <ul className="section-list">
      {sections.map((sec) => (
        <li key={sec.section}>
          <Link
            href={`/courses/${code}?section=${sec.section}`}
            className={sec.section === current ? "section-link active" : "section-link"}
            aria-current={sec.section === current ? "page" : undefined}
          >
            <span className="sec-no">{sec.section}분반</span>
            <span className="sec-name">{label(sec)}</span>
            <span className="sec-meta">{sec.latestText}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
  if (sections.length <= 4) return <nav aria-label="분반 선택">{links}</nav>;
  const cur = sections.find((s) => s.section === current);
  return (
    <nav aria-label="분반 선택">
      <details className="section-details">
        <summary>
          분반 {sections.length}개 중 <b>{current}분반</b>
          {cur && label(cur) && ` · ${label(cur)}`} <span className="muted">(눌러서 바꾸기)</span>
        </summary>
        {links}
      </details>
    </nav>
  );
}

interface SectionInfo {
  section: string;
  name: string | null;
  latestText: string;
}

export default async function CoursePage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ section?: string }>;
}) {
  const { code: raw } = await params;
  const code = raw.toUpperCase();
  const { section: wanted } = await searchParams;
  const { courses, records, sectionNames, catalog } = await loadDataset();
  const course = courses.find((c) => c.code === code);
  const all = courseTrend(records, code);
  if (!course && all.length === 0) notFound();
  const sectionIds = [...new Set(all.map((r) => r.section))].sort();
  // ?section= 이 있으면 그 분반, 없으면 목록 화면과 같은 대표 분반(최근 학기에서 경쟁률이 가장 높은 분반)
  const section =
    wanted && sectionIds.includes(wanted) ? wanted : (summarizeCourses(all)[0]?.latest.section ?? sectionIds[0]);
  const rows = section ? courseTrend(records, code, section) : [];
  const last = rows[rows.length - 1];
  const lastStatus = last ? recordStatus(last) : null;
  const terms = termRange(all);
  const sections: SectionInfo[] = sectionIds.map((sec) => {
    const list = courseTrend(records, code, sec);
    const l = list[list.length - 1];
    const st = recordStatus(l);
    return {
      section: sec,
      name: sectionNames[`${code}-${sec}`] ?? l.topic ?? null,
      latestText: `${termLabel(l)} · ${st.kind === "cutoff" ? `확정자 최저 ${st.text}` : st.text}`,
    };
  });
  const label = (s: SectionInfo) => (s.name && s.name !== course?.name ? s.name : "");
  const sectionName = sections.find((s) => s.section === section)?.name;
  const topics = new Set(rows.map((r) => (r.topic ?? "").replace(/\s+/g, "").toLowerCase()));
  const offeringOf = (t: TermKey) =>
    catalog?.find((o) => o.course === code && o.section === section && o.syy === t.syy && o.smtDivCd === t.smtDivCd);
  const missing = (t: TermKey) => {
    const o = offeringOf(t);
    return o ? (o.cancelled ? "폐강" : "결과 없음") : "미개설";
  };
  // 이 분반의 가장 최근 개설 정보(제한·유의사항)
  // 기록이 없는 과목이면 분반을 가리지 않고 가장 최근 개설 정보를 쓴다
  const latestOffering = catalog
    ?.filter((o) => o.course === code && (!section || o.section === section))
    .sort((a, b) => compareTerm(a, b))
    .pop();
  // 과목 성격(평가 방식·강의 유형·주당 교시)을 읽은 학기: 분반과 상관없이 이 과목이 실제로 열린 가장 최근 학기
  // 폐강 학기는 기준으로 쓰지 않는다(csv.ts parseCatalogCsv 와 같은 규칙). 모두 폐강이면 가장 최근 학기
  const ofCourse = catalog?.filter((o) => o.course === code).sort((a, b) => compareTerm(a, b)) ?? [];
  const latestAny = ofCourse.filter((o) => !o.cancelled).pop() ?? ofCourse[ofCourse.length - 1];
  const otherAthlete = catalog?.some(
    (o) => o.course === code && o.section !== latestOffering?.section && o.restrictions.some((x) => x.kind === "athlete"),
  );
  const hasSplit = rows.some((r) => r.rank && (r.rank.majorCutoffMlg !== null || r.rank.otherCutoffMlg !== null));

  return (
    <>
      <p className="muted back"><Link href="/">← 과목 목록</Link></p>
      <h1>{course?.name ?? code}</h1>
      {sectionName && sectionName !== course?.name && <p className="subtitle">{sectionName}</p>}
      <p className="lead">
        {code}{section && `-${section}`}
        {course && <> · {course.category} · {course.credits}학점</>}
      </p>

      {latestOffering && (latestOffering.restrictions.length > 0 || latestOffering.remark) && (
        <div className="note warn-note">
          {latestOffering.restrictions.map((x) => (
            <p key={x.label}>
              <b>{x.kind === "athlete" ? "운동부 전용" : x.label}</b>
              {x.kind === "athlete" && " · 일반 학생은 신청할 수 없습니다"}
              {x.kind === "unverified" && " · 운동부 학생만 듣는다는 뜻인지, 운동부와 두 학과 학생이 함께 듣는다는 뜻인지 학교 확인 전입니다"} ({termLabel(latestOffering)}, 근거: {x.source})
            </p>
          ))}
          {latestOffering.remark && !latestOffering.restrictions.length && (
            <p>
              수강편람 유의사항({termLabel(latestOffering)}): {latestOffering.remark}
            </p>
          )}
        </div>
      )}

      {otherAthlete && <p className="note warn-note">이 과목에는 운동부 전용 분반이 따로 있습니다. 분반을 바꿔 보면 표시됩니다.</p>}

      {sections.length > 1 && section && <SectionPicker code={code} sections={sections} current={section} label={label} />}

      {!last && <p className="card empty">이 과목은 2024-1학기 이후 마일리지 결과가 없습니다. 신청자가 없었거나 마일리지로 뽑지 않은 과목일 수 있습니다.</p>}

      {last && lastStatus && (
        <div className="stats">
          <div className="card stat"><div className="label">최근 학기</div><div className="value small-value">{termLabel(last)}</div></div>
          <div className="card stat"><div className="label">경쟁률</div><div className="value">{competitionRate(last)?.toFixed(2) ?? "–"}</div></div>
          <div className="card stat"><div className="label">평균 마일리지</div><div className="value">{last.avgMlg ?? "–"}</div></div>
          <div className="card stat">
            <div className="label">확정자 최저</div>
            <div className={lastStatus.kind === "cutoff" ? "value" : "value small-value"}>{lastStatus.text}</div>
            {lastStatus.tie && <div className="stat-note">{lastStatus.tie}</div>}
            {last.rank && (last.rank.majorCutoffMlg !== null || last.rank.otherCutoffMlg !== null) && (
              <div className="stat-note">전공 {last.rank.majorCutoffMlg ?? "–"} · 비전공 {last.rank.otherCutoffMlg ?? "–"}</div>
            )}
            {lastStatus.kind === "cutoff" && <div className="stat-note">과거 관측값, 합격 보장 아님</div>}
            {lastStatus.kind === "provisional" && <div className="stat-note">검증 필요, 잠정 값</div>}
            {priorityNote(last) && <div className="stat-note">우선대상자 {last.rank!.priorityAdmitted}명 제외</div>}
          </div>
        </div>
      )}
      {lastStatus?.warning && <p className="note warn-note">검증 필요: {lastStatus.warning}. 수강편람 화면에서 직접 확인해 주세요.</p>}

      {course && <CourseFacts course={course} basis={latestAny ? termLabel(latestAny) : null} />}

      {last && (
        <>
          <h2>학기별 추이</h2>
          <div className="card chart">
            <TrendChart
              terms={terms}
              rows={rows}
              missing={missing}
            />
            <div className="legend">
              <span><i style={{ background: "var(--brand)" }} />평균(신청자 전체)</span>
              <span><i className="dash" />확정자 최저(정원 초과 학기만)</span>
              {topics.size > 1 && <span>세로 점선: 주제가 바뀐 학기</span>}
            </div>
          </div>

          <h2>기록</h2>
          <div className="card table-wrap desktop-only">
            <table>
              <thead>
                <tr>
                  <th scope="col">학기</th>
                  <th scope="col" className="num">정원</th>
                  <th scope="col" className="num">신청</th>
                  <th scope="col" className="num">경쟁률</th>
                  <th scope="col" className="num">확정자 최저</th>
                  {hasSplit && <th scope="col" className="num desktop-only">전공 / 비전공</th>}
                  <th scope="col" className="num desktop-only">최저</th>
                  <th scope="col" className="num">평균</th>
                  <th scope="col" className="num desktop-only">최고</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().map((r) => {
                  const st = recordStatus(r);
                  return (
                    <tr key={`${r.syy}-${r.smtDivCd}`}>
                      <td className="term-cell">
                        {termLabel(r)}
                        {topics.size > 1 && r.topic && <div className="muted small">{r.topic}</div>}
                      </td>
                      <td className="num">{r.capacity}</td>
                      <td className="num">{r.applicants}</td>
                      <td className="num">{competitionRate(r)?.toFixed(2) ?? "–"}</td>
                      <td className="num status-cell">
                        <StatusText status={st} />
                        {st.tie && <div className="muted small">{st.tie}</div>}
                        {priorityNote(r) && <div className="muted small">우선대상자 {r.rank!.priorityAdmitted}명 제외</div>}
                      </td>
                      {hasSplit && (
                        <td className="num desktop-only">
                          {r.rank?.majorCutoffMlg ?? "–"} / {r.rank?.otherCutoffMlg ?? "–"}
                        </td>
                      )}
                      <td className="num desktop-only">{r.minMlg ?? "–"}</td>
                      <td className="num">{r.avgMlg ?? "–"}</td>
                      <td className="num desktop-only">{r.maxMlg ?? "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul className="card record-list mobile-only">
            {[...rows].reverse().map((r) => {
              const st = recordStatus(r);
              return (
                <li key={`${r.syy}-${r.smtDivCd}`}>
                  <div className="record-head">
                    <b>{termLabel(r)}</b>
                    <span className="status-cell"><StatusText status={st} tieDetail={false} warnDetail={false} /></span>
                  </div>
                  {topics.size > 1 && r.topic && <div className="muted small">{r.topic}</div>}
                  <div className="meta">
                    <span>정원 <b>{r.capacity}</b></span>
                    <span>신청 <b>{r.applicants}</b></span>
                    <span>경쟁률 <b>{competitionRate(r)?.toFixed(2) ?? "–"}</b></span>
                    <span>평균 <b>{r.avgMlg ?? "–"}</b></span>
                    {r.rank && (r.rank.majorCutoffMlg !== null || r.rank.otherCutoffMlg !== null) && (
                      <span>전공/비전공 <b>{r.rank.majorCutoffMlg ?? "–"} / {r.rank.otherCutoffMlg ?? "–"}</b></span>
                    )}
                  </div>
                  {st.tie && <div className="muted small">{st.tie}</div>}
                  {priorityNote(r) && <div className="muted small">{priorityNote(r)}</div>}
                  {st.warning && <div className="small warn-text">검증 필요: {st.warning}</div>}
                </li>
              );
            })}
          </ul>
          <p className="muted small explain">
            확정자 최저는 수강편람 마일리지 순위 표에서 수강여부가 Y인 학생 중 가장 낮은 마일리지입니다. 같은 마일리지를 쓴 학생은
            전공 여부, 졸업 신청, 초수강 여부, 이수 학점 비율 같은 기준으로 갈리므로, 이 값을 그대로 써도 들어간다는 보장은 없습니다.
            {hasSplit && " 전공/비전공 칸은 각 집단의 확정자 최저이며, 어느 한 집단이라도 확정자가 3명 미만이면 개인 값이 드러나지 않도록 두 칸 모두 비워 둡니다."}
            {" "}비고에 표시된 정책상 우선대상자는 마일리지와 별개로 확정되므로 확정자 최저 계산에서 뺐습니다. 최저·평균·최고는 신청자 전체 기준이라
            최저값은 합격선이 아니며, 신청 1~2명인 학기는 최저·평균·최고를, 3명인 학기는 평균을 개인 값 보호를 위해 비워 둡니다.
          </p>
        </>
      )}
    </>
  );
}
