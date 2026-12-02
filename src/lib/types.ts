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
  /** 수강 확정자 중 최저 마일리지(학생별 순위 집계). 정원 미달이거나 집계 전이면 null */
  cutoffMlg: number | null;
}

export interface TermKey {
  syy: number;
  smtDivCd: SemesterCode;
}
