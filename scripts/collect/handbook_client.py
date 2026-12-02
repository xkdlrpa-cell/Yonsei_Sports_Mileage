"""연세포탈 수강편람(underwood1.yonsei.ac.kr) 조회용 최소 클라이언트.

원칙
- 로그인 없이 열리는 공개 화면이 부르는 요청만 같은 형식으로 보낸다.
- 요청 사이에 간격(기본 2초)을 두고, 한 번 실행에 보내는 요청 수에 상한을 둔다.
- 실패하면 재시도하지 않고 멈춘다(StopCollecting). 무리하게 우회하지 않는다.
- 화면이 브라우저에서 암호화·토큰을 붙여야만 받는 요청(과목 검색)은 이 클라이언트가 흉내 내지 않는다.
  평문 요청이 거절되면 "거절됨"으로 기록하고 끝낸다.

요청 형식은 페이지 스크립트(/ui/contents/sch/sles/slessy/slessy0180.clx.js)가 쓰는 eXBuilder6 형식이다.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

BASE_URL = "https://underwood1.yonsei.ac.kr"
SOURCE_PAGE = f"{BASE_URL}/com/lgin/SsoCtr/initExtPageWork.do?link=handbList&locale=ko"

# 페이지가 모든 요청에 붙이는 메뉴·프로그램 식별자(페이지 스크립트에 상수로 들어 있는 값)
MENU_ID = "MTA5MzM2MTI3MjkzMTI2NzYwMDA="
PGM_ID = "NDE0MDA4NTU1NjY="

ENDPOINTS = {
    "server_time": "/com/cnst/PropCtr/findCurrTimeMillis.do",
    "default_term": "/sch/sles/SlessyCtr/findSlesYySmtScheList.do",
    "org_tree": "/sch/sles/SlescsCtr/findSchSlesHandbList.do",
    "course_search": "/sch/sles/SlessyCtr/findAtnlcHandbList.do",
    "mileage_terms": "/sch/sles/SlessyCtr/findMlgSyySmtDivCdList.do",
    "mileage_result": "/sch/sles/SlessyCtr/findMlgAppcsResltList.do",
    "mileage_rank": "/sch/sles/SlessyCtr/findMlgRankResltList.do",
}

SEMESTER_NAMES = {"10": "1학기", "11": "여름계절", "20": "2학기", "21": "겨울계절"}


class StopCollecting(Exception):
    """더 진행하지 말아야 할 때 던진다. 재시도하지 않는다. 이 예외를 잡고 계속 진행하면 안 된다."""


class Rejected(StopCollecting):
    """서버가 HTTP 200으로 '요청 형식 거절'(success:false, JSON 아님)을 돌려준 경우.
    이것만은 호출한 쪽이 '이 조회는 안 됨'으로 기록하고 다음 단계로 넘어갈 수 있다.
    HTTP 403·429·5xx나 요청 상한 초과는 Rejected가 아니며 전체 실행을 멈춘다."""


def build_form(fields: dict[str, Any], name: str = "dmCond", kind: str = "dm") -> dict[str, str]:
    """eXBuilder6 data map/data set 한 개를 form 필드로 만든다."""
    form: dict[str, str] = {"_menuId": MENU_ID, "_menuNm": "", "_pgmId": PGM_ID}
    for key, value in fields.items():
        form[f"@d1#{key}"] = "" if value is None else str(value)
    form["@d#"] = "@d1#"
    form["@d1#"] = name
    form["@d1#tp"] = kind
    return form


def check_response(payload: Any) -> dict[str, Any]:
    """응답이 성공인지 확인한다. 실패면 메시지를 담아 StopCollecting을 던진다."""
    if not isinstance(payload, dict):
        raise Rejected(f"JSON 객체가 아닌 응답: {type(payload).__name__}")
    meta = payload.get("_METADATA_") or {}
    if meta.get("success") is False:
        raise Rejected(f"서버가 거절함: {meta.get('msg') or meta}")
    return payload


@dataclass
class HandbookClient:
    delay_sec: float = 2.0
    max_requests: int = 80
    timeout_sec: float = 30.0
    request_count: int = 0
    log: list[dict[str, Any]] = field(default_factory=list)
    _session: Any = None
    _last: float = 0.0

    def _http(self):
        if self._session is None:
            import requests  # 테스트에서 네트워크 없이 import 되도록 지연 로드

            s = requests.Session()
            s.headers.update(
                {
                    # 브라우저로 위장하지 않고 학생 개인 프로젝트 스크립트임을 밝힌다
                    "User-Agent": "yonsei-sports-mileage-probe/0.1 (student project; python-requests)",
                    "Referer": SOURCE_PAGE,
                    "Accept-Language": "ko-KR,ko;q=0.9",
                }
            )
            self._session = s
        return self._session

    def _wait(self) -> None:
        if self.request_count >= self.max_requests:
            raise StopCollecting(f"요청 상한({self.max_requests}회)에 도달해 멈춤")
        gap = time.monotonic() - self._last
        if self._last and gap < self.delay_sec:
            time.sleep(self.delay_sec - gap)
        self._last = time.monotonic()
        self.request_count += 1

    def get(self, url: str):
        self._wait()
        res = self._http().get(url, timeout=self.timeout_sec)
        self.log.append({"method": "GET", "url": url, "status": res.status_code})
        if res.status_code in (403, 429) or res.status_code >= 500:
            raise StopCollecting(f"GET {url} → HTTP {res.status_code}. 재시도하지 않고 멈춤")
        return res

    def open_session(self) -> None:
        """원본 화면을 한 번 열어 세션 쿠키(JSESSIONID 등)를 받는다."""
        self.get(SOURCE_PAGE)

    def post(self, endpoint_key: str, fields: dict[str, Any], name: str = "dmCond", kind: str = "dm") -> dict[str, Any]:
        url = BASE_URL + ENDPOINTS[endpoint_key]
        self._wait()
        res = self._http().post(url, data=build_form(fields, name, kind), timeout=self.timeout_sec)
        entry: dict[str, Any] = {"method": "POST", "endpoint": endpoint_key, "status": res.status_code}
        self.log.append(entry)
        if res.status_code in (403, 429) or res.status_code >= 500:
            raise StopCollecting(f"POST {endpoint_key} → HTTP {res.status_code}. 재시도하지 않고 멈춤")
        try:
            payload = res.json()
        except ValueError as exc:
            raise Rejected(f"POST {endpoint_key}: JSON이 아닌 응답(앞부분: {res.text[:120]!r})") from exc
        try:
            return check_response(payload)
        except Rejected as exc:
            entry["error"] = str(exc)
            raise

    # ---- 화면이 부르는 조회들 -------------------------------------------------

    def default_term(self) -> dict[str, Any]:
        return self.post("default_term", {"syy": "", "smtDivCd": ""})

    def org_list(self, ds_name: str, lv1: str, lv2: str, syy: str, smt: str) -> list[dict[str, Any]]:
        """구분(dsCampsBusnsCd) → 대학(dsUnivCd) → 학과(dsFaclyCd) 목록."""
        data = self.post(
            "org_tree",
            {
                "dsNm": ds_name,
                "level": "B",
                "lv1": lv1,
                "lv2": lv2,
                "lv3": "%",
                "sysinstDivCd": "%",
                "univGbn": "A",
                "findAuthGbn": "8",
                "syy": syy,
                "smtDivCd": smt,
            },
        )
        return list(data.get(ds_name) or [])

    def course_search_plain(self, syy: str, smt: str, univ_cd: str, facly_cd: str) -> list[dict[str, Any]]:
        """학과 과목 목록을 평문으로 요청해 본다. 서버가 암호화를 요구하면 StopCollecting."""
        data = self.post(
            "course_search",
            {
                "syy": syy,
                "smtDivCd": smt,
                "campsBusnsCd": "s1",
                "univCd": univ_cd,
                "faclyCd": facly_cd,
                "hy": "",
                "cdt": "%",
                "kwdDivCd": "1",
                "searchGbn": "1",
                "kwd": "",
                "allKwd": "",
                "engChg": "",
                "prnGbn": "false",
                "lang": "",
                "campsDivCd": "",
                "stuno": "",
            },
        )
        return list(data.get("dsSles251") or [])

    def mileage_terms(self, course: "CourseKey") -> list[dict[str, Any]]:
        data = self.post(
            "mileage_terms",
            {
                "syy": "",
                "smtDivCd": "",
                "sysinstDivCd": course.sysinst,
                "subjtnb": course.subjtnb,
                "corseDvclsNo": course.section,
                "prctsCorseDvclsNo": course.lab,
                "syySmtDivCd": "",
            },
        )
        return list(data.get("dsSyySmtDivCd") or [])

    def mileage_result(self, course: "CourseKey", syy: str, smt: str) -> list[dict[str, Any]]:
        data = self.post(
            "mileage_result",
            {
                "syy": syy,
                "smtDivCd": smt,
                "sysinstDivCd": course.sysinst,
                "subjtnb": course.subjtnb,
                "corseDvclsNo": course.section,
                "prctsCorseDvclsNo": course.lab,
                "syySmtDivCd": "",
            },
        )
        return list(data.get("dsSles251") or [])


    def mileage_rank(self, course: "CourseKey", syy: str, smt: str) -> list[dict[str, Any]]:
        """학생 단위 순위 행(학번·이름 없음). 호출한 쪽은 이 행을 파일로 저장하지 말고 집계만 남긴다."""
        data = self.post(
            "mileage_rank",
            {
                "sysinstDivCd": course.sysinst,
                "syy": syy,
                "smtDivCd": smt,
                "stuno": "",
                "subjtnb": course.subjtnb,
                "appcsSchdlCd": "",
                "corseDvclsNo": course.section,
                "prctsCorseDvclsNo": course.lab,
            },
        )
        return list(data.get("dsSles440") or [])


@dataclass(frozen=True)
class CourseKey:
    """학정번호-분반-실습 한 개. 예: 'SPO2101-01-00'.
    sysinst(과정 구분 코드)는 학과 목록·과목 행에서 읽은 값을 쓴다. 'H1'은 확인 안 된 기본값이다."""

    subjtnb: str
    section: str
    lab: str
    sysinst: str = "H1"

    @classmethod
    def parse(cls, text: str, sysinst: str = "H1") -> "CourseKey":
        parts = text.strip().split("-")
        if len(parts) != 3 or not all(parts):
            raise ValueError(f"'학정번호-분반-실습' 형식이 아님: {text!r}")
        return cls(parts[0].upper(), parts[1], parts[2], sysinst)

    @property
    def code(self) -> str:
        return f"{self.subjtnb}-{self.section}-{self.lab}"
