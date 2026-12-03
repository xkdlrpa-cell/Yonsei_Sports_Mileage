/** 학기 구분 코드: 10 1학기, 11 여름계절, 20 2학기, 21 겨울계절 (수강편람 코드 그대로) */
export type SemesterCode = "10" | "11" | "20" | "21";

export const SEMESTER_LABEL: Record<SemesterCode, string> = {
  "10": "1학기",
  "11": "여름계절",
  "20": "2학기",
  "21": "겨울계절",
};

export type CourseCategory = "전공필수" | "전공선택" | "전공기초" | "기타";
export type CourseKind = "이론" | "실기" | "혼합" | "미분류";

export interface Course {
  /** 학정번호 (분반 제외) */
  code: string;
  name: string;
  category: CourseCategory;
  kind: CourseKind;
  /** 평가 방식(상대평가/절대평가 등). 원문 그대로 둔다 */
  evaluation: string;
  credits: number;
  /** 실기/이론 구분의 근거(data/catalog/course_kinds.csv 의 source). 미분류면 없음 */
  kindSource?: string;
  /** 강의 유형(대면강의·원격강의 등, 최근 개설 학기 수강편람 원문). 모르면 빈 문자열 */
  delivery?: string;
  /** 주당 수업 교시 수(최근 개설 학기). 모르면 null */
  hours?: number | null;
}

/**
 * 과목·분반·학기 하나의 마일리지 결과.
 * 수강편람 findMlgAppcsResltList 응답 필드와 대응한다.
 * min/avg/maxMlg 는 신청자 전체 기준이다(정원 초과 과목도 최저 1). 커트라인은 cutoffMlg.
 */
export interface MileageRecord {
  course: string;
  section: string;
  syy: number;
  smtDivCd: SemesterCode;
  /** 수강 정원 (atnlcPercpCnt) */
  capacity: number;
  /** 신청 인원 (cnt) */
  applicants: number;
  /** 전공자 정원 (mjrprPercpCnt) */
  majorQuota: number | null;
  /** 1인 최대 투자 가능 마일리지 (usePosblMaxMlgVal) */
  maxBid: number | null;
  minMlg: number | null;
  avgMlg: number | null;
  maxMlg: number | null;
  /** 수강 확정자 중 최저 마일리지(학생별 순위 집계, 우선대상자 제외). 정원 미달이거나 집계 전이면 null */
  cutoffMlg: number | null;
  /** 순위 자료 집계값(data/mileage/sls_rank_stats.csv). 받지 않았으면 null */
  rank?: RankStats | null;
  /** 순위 집계가 이 결과와 맞지 않아 버렸으면 true(화면에 검증 필요 표시) */
  rankMismatch?: boolean;
  /** 순위 집계를 받는 자료인데 이 학기 행이 없으면 true(정원 초과 학기의 숫자를 검증 필요로 둔다) */
  rankMissing?: boolean;
  /** 그 학기 그 분반의 교과목명(분반마다 주제가 다른 과목은 주제 포함). 모르면 null */
  topic?: string | null;
}

/**
 * 수강편람 '마일리지 순위 결과'를 과목·분반·학기 단위로 줄인 값. 학생 단위 행은 저장하지 않는다.
 * 확정 = 순위 표의 '수강여부' 열이 Y.
 */
export interface RankStats {
  /** 순위 표 행 수. 신청 인원과 같아야 정상 */
  rankRows: number;
  /** 수강여부 Y 인원 */
  admittedCount: number;
  /** 순위 집계 때 따로 계산한 확정자 최저(우선대상자 제외). 정원 초과 학기면 필수이며 결과 CSV 값과 같아야 한다 */
  cutoffMlg: number | null;
  /** 확정자 중 비고 '*'(학과·대학·학교 정책상 우선대상자) 인원. 마일리지 경쟁과 별개로 확정된다 */
  priorityAdmitted: number;
  /** 확정자 최저 마일리지와 같은 값을 쓴 인원(정원 초과 학기만) */
  tiedAtCutoff: number | null;
  /** 그중 확정된 인원 */
  tiedAdmitted: number | null;
  /** 전공자(복수전공 포함) 경쟁 확정 인원(우선대상자 제외) */
  majorAdmitted: number;
  /** 전공자(복수전공 포함) 확정자 최저. 전공·비전공 중 한 집단이라도 3명 미만이면 둘 다 null */
  majorCutoffMlg: number | null;
  otherAdmitted: number;
  /** 비전공자 확정자 최저. 규칙은 위와 같음 */
  otherCutoffMlg: number | null;
  /** 순위 자료를 받은 날(YYYY-MM-DD) */
  checkedOn: string;
}

export interface TermKey {
  syy: number;
  smtDivCd: SemesterCode;
}

/** 수강 제한 종류. athlete: 운동부(체육특기자)만 수강, major-only: 특정 학과 학생만 수강 */
/** athlete: 운동부 전용, major-only: 타과 수강불가, unverified: 운동부 문구가 다른 대상과 함께 적혀 있어 사람이 확인해야 함 */
export type RestrictionKind = "athlete" | "major-only" | "unverified";

export interface Restriction {
  kind: RestrictionKind;
  /** 화면에 그대로 쓰는 짧은 설명 */
  label: string;
  /** 판단 근거(예: "수강편람 기타유의사항 2026-2") */
  source: string;
}

/** 개설 목록(data/catalog/sls_sections.csv)의 분반 하나와 그 학기의 제한 정보 */
export interface Offering {
  course: string;
  section: string;
  syy: number;
  smtDivCd: SemesterCode;
  name: string;
  /** 권장 학년. 모르면 null */
  /** 권장 학년(수강편람 "2,3,4" 같은 여러 학년 포함). 모르면 빈 배열 */
  grades: number[];
  /** 수강편람 '폐강 여부'가 폐강 */
  cancelled: boolean;
  /** 수강편람 '기타유의사항' 원문 */
  remark: string;
  restrictions: Restriction[];
}
