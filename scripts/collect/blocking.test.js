const test = require("node:test");
const assert = require("node:assert");
const { isBlocking } = require("./blocking");

const base = "https://underwood1.yonsei.ac.kr";

test("403·429는 학교 도메인 어떤 요청이든 멈춘다", () => {
  assert.equal(isBlocking(403, `${base}/sch/sles/SlescsCtr/findClientDevice.do`), true);
  assert.equal(isBlocking(429, `${base}/anything.js`), true);
});

test("5xx는 목록 조회 요청일 때만 멈춘다", () => {
  assert.equal(isBlocking(500, `${base}/sch/sles/SlessyCtr/findAtnlcHandbList.do`), true);
  assert.equal(isBlocking(503, `${base}/x/findSchSlesHandbList.do`), true);
  assert.equal(isBlocking(500, `${base}/com/findClientDevice.do`), false);
  assert.equal(isBlocking(502, `${base}/static/app.css`), false);
});

test("학교 도메인이 아니면 판단하지 않는다", () => {
  assert.equal(isBlocking(403, "https://cdn.example.com/a.js"), false);
  assert.equal(isBlocking(500, "https://evil-yonsei.ac.kr.example.com/findAtnlcHandbList"), false);
  assert.equal(isBlocking(200, `${base}/findAtnlcHandbList.do`), false);
});
