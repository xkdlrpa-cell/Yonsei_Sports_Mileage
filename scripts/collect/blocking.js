// 학교 서버 응답 중 수집을 멈춰야 하는 것을 가른다. fetch_catalog.js 가 쓰고, blocking.test.js 가 검사한다.
// - 학교 도메인의 403·429: 어떤 요청이든 차단으로 보고 멈춘다.
// - 학교 도메인의 5xx: 목록 조회 요청(findAtnlcHandbList, findSchSlesHandbList)일 때만 멈춘다.
//   페이지가 스스로 보내는 기기 확인 요청(findClientDevice.do)은 정상 운영 중에도 500을 주기 때문이다(2026-12-02 확인).
//   그 밖의 부가 요청 5xx도 목록 결과에 영향이 없으므로 멈추지 않는다. 목록 응답이 없으면 뒤 단계 검증에서 실패한다.
// - 학교 도메인이 아닌 요청: 판단하지 않는다.
const QUERY = /findAtnlcHandbList|findSchSlesHandbList/;

function isBlocking(status, url) {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  if (!(host === "yonsei.ac.kr" || host.endsWith(".yonsei.ac.kr"))) return false;
  if (status === 403 || status === 429) return true;
  return status >= 500 && QUERY.test(url);
}

module.exports = { isBlocking };
