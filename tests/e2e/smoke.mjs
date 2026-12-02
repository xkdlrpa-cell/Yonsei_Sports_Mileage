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

  await check(`${label}: 키보드로 검색창 → 첫 과목 링크까지 이동`, async () => {
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await page.getByRole("searchbox").focus();
    await page.keyboard.type("수영");
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.closest(".course-list, table") !== null)) break;
    }
    assert.ok(await page.evaluate(() => document.activeElement?.tagName === "A"), "Tab 으로 과목 링크에 닿지 못함");
  });

  await check(`${label}: 화면 오류 없음`, async () => assert.deepEqual(errors, []));
}

await browser.close();
if (failed) {
  console.log(`\n${failed}개 실패`);
  process.exit(1);
}
console.log("\n모두 통과");
