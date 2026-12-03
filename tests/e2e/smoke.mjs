// 화면 스모크 테스트(모바일 375px + PC). 개발 서버나 next start 를 먼저 띄운 뒤 실행한다.
//   npm run dev  (다른 터미널)
//   BASE_URL=http://localhost:3000 npm run test:e2e
// 수집한 실제 CSV(data/catalog, data/mileage) 기준으로 확인한다.
import assert from "node:assert/strict";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const browser = await chromium.launch();
let failed = 0;

// 앞 검사에서 걸러 둔 목록의 과목 링크 미리 불러오기(RSC prefetch)가 끝나지 않고 남으면 networkidle 이 오지 않는다(2026-12-03 확인).
// 그 뒤에 오는 검사는 load 뒤 화면이 살아날 시간을 두고 시작한다
async function openHome(pg) {
  await pg.goto(BASE + "/", { waitUntil: "load" });
  await pg.getByRole("searchbox").waitFor();
  await pg.waitForTimeout(800);
}

async function check(name, fn) {
  try {
    await fn();
    console.log(`통과  ${name}`);
  } catch (e) {
    failed++;
    console.log(`실패  ${name}\n      ${e.message.split("\n")[0]}`);
  }
}

for (const [label, viewport] of [["모바일", { width: 375, height: 800 }], ["PC", { width: 1280, height: 900 }]]) {
  const page = await (await browser.newContext({ viewport })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const list = label === "모바일" ? ".course-list li" : "table tbody tr";

  await check(`${label}: 첫 화면 검색으로 목록이 줄어듦`, async () => {
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    const before = await page.locator(list).count();
    await page.getByRole("searchbox").fill("수영");
    await page.waitForTimeout(200);
    const after = await page.locator(list).count();
    assert.ok(before > 50 && after >= 1 && after < 5, `검색 전 ${before}, 후 ${after}`);
    await page.getByRole("searchbox").fill("SLS4305");
    await page.waitForTimeout(200);
    assert.equal(await page.locator(list).count(), 1);
  });

  await check(`${label}: UT세미나는 분반 주제가 목록에 한 줄씩 보이고, 그 분반으로 바로 감`, async () => {
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await page.getByRole("searchbox").fill("프로야구분석");
    await page.waitForTimeout(200);
    const rows = page.locator(list);
    assert.ok((await rows.count()) >= 1);
    for (const row of await rows.all()) {
      assert.match(await row.innerText(), /UT세미나\(프로야구분석하기\)/);
      assert.match(await row.locator("a").first().getAttribute("href"), /section=\d{2}/);
    }
  });

  await check(`${label}: 가로 스크롤 없음`, async () => {
    for (const u of ["/", "/courses/SLS2002", "/about"]) {
      await page.goto(BASE + u, { waitUntil: "networkidle" });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 0, `${u} 가로 넘침 ${over}px`);
    }
  });

  await check(`${label}: 분반 선택에 주제가 보이고, 고르면 aria-current 가 바뀜`, async () => {
    await page.goto(BASE + "/courses/SLS2002", { waitUntil: "networkidle" });
    await page.locator(".section-details summary").click();
    const links = page.locator(".section-link");
    assert.ok((await links.count()) > 10);
    assert.match(await links.first().innerText(), /UT세미나\(/);
    await links.nth(1).click();
    await page.waitForURL(/section=/);
    await page.waitForLoadState("networkidle");
    const sec = new URL(page.url()).searchParams.get("section");
    assert.equal(await page.locator('.section-link[aria-current="page"] .sec-no').innerText(), `${sec}분반`);
  });

  await check(`${label}: 정원 미충족인데 미확정자가 있던 학기를 따로 표시(SLS4305 2026-2)`, async () => {
    await page.goto(BASE + "/courses/SLS4305", { waitUntil: "networkidle" });
    assert.match(await page.locator("main").innerText(), /정원 미충족·미확정 \d+명/);
  });

  await check(`${label}: 과목 성격 카드(평가 방식·수업, 실기/이론은 확인 전이면 추정하지 않음)`, async () => {
    await page.goto(BASE + "/courses/SLS1104", { waitUntil: "networkidle" });
    const facts = await page.getByRole("region", { name: "과목 성격" }).innerText();
    assert.match(facts, /절대평가/);
    assert.match(facts, /대면강의 · 주 2교시 · 1학점/);
    assert.match(facts, /수강편람 \d{4} \S+ 기준/);
    // course_kinds.csv 에 없는 과목은 실기/이론을 적지 않는다
    // 값이 있으면 근거도 함께 보여야 한다
    assert.match(facts, /실기\/이론\s*(확인 전|(이론|실기|혼합)\s*근거: \S)/);
  });

  await check(`${label}: 동점 갈림 안내(SLS2002-01 2026-2)`, async () => {
    await page.goto(BASE + "/courses/SLS2002?section=01", { waitUntil: "networkidle" });
    assert.match(await page.locator("main").innerText(), /6 마일리지를 쓴 \d+명 중 \d+명만 확정/);
  });

  await check(`${label}: 접근성 검사(axe) 심각·치명 위반 없음`, async () => {
    const found = [];
    for (const u of ["/", "/courses/SLS2002?section=21", "/about"]) {
      await page.goto(BASE + u, { waitUntil: "load", timeout: 60000 });
      const { violations } = await new AxeBuilder({ page }).analyze();
      for (const v of violations.filter((v) => v.impact === "serious" || v.impact === "critical")) {
        found.push(`${u} ${v.id}(${v.nodes.length}): ${v.nodes[0]?.target.join(" ")}`);
      }
    }
    assert.deepEqual(found, []);
  });

  await check(`${label}: 연도·학기를 고르면 그 학기 기록으로 바뀌고, 폐강을 표시함`, async () => {
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await page.getByRole("combobox", { name: "연도", exact: true }).selectOption("2026");
    await page.getByRole("combobox", { name: "학기", exact: true }).selectOption("10");
    await page.getByRole("searchbox").fill("레크리에이션");
    const main = await page.locator("main").innerText();
    assert.match(main, /2026년 1학기 기준/);
    assert.match(main, /폐강/);
  });

  await check(`${label}: 여러 학년 대상 과목도 학년 필터에 걸림(SLS2768 2026-1 2학년)`, async () => {
    // 다른 검사와 상태가 섞이지 않게 새 탭에서 본다
    const pg = await page.context().newPage();
    await openHome(pg);
    await pg.getByRole("combobox", { name: "연도", exact: true }).selectOption("2026");
    await pg.getByRole("combobox", { name: "학기", exact: true }).selectOption("10");
    await pg.getByRole("searchbox").fill("SLS2768");
    for (const g of ["2", "3", "4"]) {
      await pg.getByRole("combobox", { name: "학년", exact: true }).selectOption(g);
      await pg.waitForTimeout(150);
      assert.equal(await pg.locator(list).count(), 1, `${g}학년`);
    }
    await pg.getByRole("combobox", { name: "학년", exact: true }).selectOption("1");
    await pg.waitForTimeout(150);
    assert.equal(await pg.locator(list).count(), 0, "1학년");
    await pg.close();
  });

  await check(`${label}: 운동부 전용으로 확인한 여가학은 기본으로 숨기고, 포함하면 보임`, async () => {
    // 다른 검사와 상태가 섞이지 않게 새 탭에서 본다
    const pg = await page.context().newPage();
    await openHome(pg);
    await pg.getByRole("searchbox").fill("SLS3204");
    await pg.waitForTimeout(200);
    assert.equal(await pg.locator(list).count(), 0);
    assert.match(await pg.locator("main").innerText(), /운동부 전용 1개 숨김/);
    await pg.getByLabel("운동부 전용 과목 포함").check();
    await pg.waitForTimeout(200);
    assert.match(await pg.locator(list).first().innerText(), /운동부 전용/);
    await pg.close();
  });

  await check(`${label}: 키보드로 검색창 → 첫 과목 링크까지 이동`, async () => {
    await openHome(page);
    await page.getByRole("searchbox").focus();
    await page.keyboard.type("수영");
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.closest(".course-list, table") !== null)) break;
    }
    assert.ok(await page.evaluate(() => document.activeElement?.tagName === "A"), "Tab 으로 과목 링크에 닿지 못함");
  });

  // 내 전공 이수계획
  await check(`${label}: 이수계획 — 입력 전에는 미충족이 아니라 입력 전`, async () => {
    await page.goto(BASE + "/plan", { waitUntil: "networkidle" });
    await page.evaluate(() => localStorage.clear());
    await page.goto(BASE + "/plan", { waitUntil: "load" });
    await page.locator("#entry-year").waitFor();
    await page.selectOption("#entry-year", "2024");
    await page.getByLabel("일반학생").check();
    await page.getByLabel("단일전공").check();
    assert.equal(await page.locator(".verdict.v-empty").count(), 4);
    assert.equal(await page.locator(".verdict.v-unmet").count(), 0);
  });

  await check(`${label}: 이수계획 — 과목을 넣으면 요건별 판정, 수강 중은 충족에 안 들어감`, async () => {
    await page.fill("#course-search", "개론");
    await page.getByRole("button", { name: /스포츠응용산업학개론 SLS1201 추가/ }).click();
    await page.fill("#course-search", "SLS4102");
    await page.getByRole("button", { name: /졸업실기 SLS4102 추가/ }).click();
    await page.getByRole("group", { name: "졸업실기 이수 상태" }).getByRole("button", { name: "수강 중" }).click();
    const verdicts = await page.locator(".req-list .verdict").allInnerTexts();
    assert.deepEqual(verdicts, ["충족", "미충족", "미충족", "미충족"]);
    assert.ok((await page.locator(".req-list").innerText()).includes("수강 중 1학점"));
  });

  await check(`${label}: 이수계획 — 체육특기자·2027학번은 자동 판정 안 함(확인 필요)`, async () => {
    await page.getByLabel("체육특기자").check();
    assert.equal(await page.locator(".req-list").count(), 0);
    assert.ok((await page.getByRole("status").first().innerText()).includes("확인 필요"));
    await page.getByLabel("일반학생").check();
    await page.selectOption("#entry-year", "2027");
    assert.equal(await page.locator(".req-list").count(), 0);
    await page.selectOption("#entry-year", "2024");
  });

  await check(`${label}: 이수계획 — 저장을 켤 때만 이 브라우저에 남고, 서버로 보내지 않음`, async () => {
    const posts = [];
    page.on("request", (r) => r.method() !== "GET" && posts.push(r.url()));
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    await page.getByLabel("이 기기(브라우저)에 저장").check();
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator(".entry-list li").count(), 2);
    await page.getByLabel("이 기기(브라우저)에 저장").uncheck();
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    assert.deepEqual(posts, []);
    assert.ok(!page.url().includes("SLS"), "URL 에 이수 과목이 들어감");
  });

  await check(`${label}: 이수계획 — 학기별·연도별로 묶고 거르기`, async () => {
    await page.getByRole("button", { name: "학기별" }).click();
    const sums = await page.locator(".cand-group > summary b").allInnerTexts();
    assert.ok(sums.includes("1학기에 열린 과목") && sums.includes("2학기에 열린 과목"), sums.join());
    await page.selectOption("#sem-filter", "1");
    await page.selectOption("#year-filter", "2026");
    assert.deepEqual(await page.locator(".cand-group > summary b").allInnerTexts(), ["1학기에 열린 과목"]);
    await page.getByRole("button", { name: "연도별" }).click();
    assert.deepEqual(await page.locator(".cand-group > summary b").allInnerTexts(), ["2026년에 열린 과목"]);
    await page.selectOption("#sem-filter", "all");
    await page.selectOption("#year-filter", "all");
    await page.getByRole("button", { name: "학년별" }).click();
  });

  await check(`${label}: 이수계획 — 후보 과목에서 과거 마일리지 기록으로 이동`, async () => {
    await page.locator(".cand-list a").first().click();
    await page.waitForURL(/\/courses\/SLS/);
  });

  await check(`${label}: 이수계획 접근성(axe) 심각·치명 위반 없음, 가로 스크롤 없음`, async () => {
    await page.goto(BASE + "/plan", { waitUntil: "networkidle" });
    const { violations } = await new AxeBuilder({ page }).analyze();
    const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    assert.deepEqual(bad.map((v) => v.id), []);
    assert.ok(!(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
  });

  await check(`${label}: 화면 오류 없음`, async () => assert.deepEqual(errors, []));
}

await browser.close();
if (failed) {
  console.log(`\n${failed}개 실패`);
  process.exit(1);
}
console.log("\n모두 통과");
