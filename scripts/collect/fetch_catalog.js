// 수강편람 화면을 실제 브라우저(Playwright)로 열어 스포츠응용산업전공 개설 과목 목록을 읽는다.
// 사람이 화면에서 고르고 '조회'를 누르는 것과 같은 동작만 한다. 요청 암호화는 학교 페이지가 직접 한다.
// 한 번 실행에 조회 버튼을 한 번만 누른다(학기 하나). 서버가 403·429(또는 조회 요청에 5xx)를 주면 즉시 멈춘다.
// 실행: node scripts/collect/fetch_catalog.js 2026 2학기 data/catalog/raw
//   (Playwright 필요. 프록시 환경이면 HTTPS_PROXY 를 읽는다)
// 결과: <출력폴더>/rows-<연도>-<학기>.txt (탭 구분, 그리드 한 행 = 한 줄)
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const { isBlocking } = require("./blocking");

const URL = "https://underwood1.yonsei.ac.kr/com/lgin/SsoCtr/initExtPageWork.do?link=handbList&locale=ko";

(async () => {
  const [syy, smt, outDir = "data/catalog/raw"] = process.argv.slice(2);
  if (!/^\d{4}$/.test(syy || "") || !/^(1|2)학기|여름학기|겨울학기$/.test(smt || "")) {
    console.error("사용법: node fetch_catalog.js <연도> <1학기|2학기|여름학기|겨울학기> [출력폴더]");
    process.exit(2);
  }
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const b = await chromium.launch(proxy ? { proxy: { server: proxy } } : {});
  const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: "ko-KR" })).newPage();
  // 학교 서버가 거절하면 즉시 멈춘다. 재시도하지 않는다
  let blocked = null;
  // 목록 조회 응답(JSON)을 함께 보관한다. 그리드는 가로로 가려진 칸(기타유의사항 등)을 비워 그리므로, 그 값은 응답에서 읽는다
  const listResponses = [];
  p.on("response", async (r) => {
    if (/findAtnlcHandbList/.test(r.url()) && r.status() === 200) {
      try {
        listResponses.push(await r.json());
      } catch {
        /* JSON이 아니면 무시 */
      }
    }
  });
  p.on("response", (r) => {
    // 멈추는 기준은 blocking.js 에 있다(403·429는 모든 학교 요청, 5xx는 목록 조회 요청만)
    if (isBlocking(r.status(), r.url())) blocked = `${r.status()} ${r.url()}`;
  });
  const checkBlocked = async () => {
    if (blocked) {
      await b.close();
      throw new Error(`서버가 거절해 멈춤: ${blocked}`);
    }
  };
  await p.goto(URL, { waitUntil: "networkidle", timeout: 60000 });
  await p.waitForTimeout(5000);
  const combos = p.getByRole("combobox");

  async function choose(i, label) {
    const bb = await combos.nth(i).boundingBox();
    let texts = [];
    for (const dx of [bb.width + 6, bb.width / 2, bb.width - 4, bb.width + 6, bb.width / 2]) {
      await p.mouse.click(bb.x + dx, bb.y + bb.height / 2);
      await p.waitForTimeout(1500);
      texts = await p.getByRole("option").allInnerTexts();
      if (texts.length) break;
      await p.keyboard.press("Escape");
    }
    if (!texts.length) throw new Error(`콤보 ${i} 목록이 열리지 않음(화면 로딩 중일 수 있음)`);
    const opts = p.getByRole("option");
    let k = texts.findIndex((t) => t.trim() === label);
    for (let w = 0; k < 0 && w < 15; w++) {
      const ob = await opts.first().boundingBox();
      await p.mouse.move(ob.x + 20, ob.y + 40);
      await p.mouse.wheel(0, 120);
      await p.waitForTimeout(400);
      texts = await opts.allInnerTexts();
      k = texts.findIndex((t) => t.trim() === label);
    }
    if (k < 0) throw new Error(`선택지 '${label}' 없음`);
    await opts.nth(k).click();
    await p.waitForTimeout(1500);
  }

  await choose(0, smt);
  // 연도는 스피너의 아래 화살표로 한 해씩 내린다(기본값은 최신 학년도)
  const yearInput = async () => {
    const all = p.locator("input");
    const n = await all.count();
    for (let i = 0; i < n; i++) {
      const v = await all.nth(i).inputValue().catch(() => "");
      if (/^\d{4}$/.test(v) && (await all.nth(i).isVisible())) return all.nth(i);
    }
    throw new Error("연도 칸을 찾지 못함. 화면 배치가 바뀌었을 수 있음");
  };
  for (let w = 0; w < 10; w++) {
    const input = await yearInput();
    const cur = await input.inputValue();
    if (cur === syy) break;
    if (Number(cur) < Number(syy)) throw new Error(`연도 ${syy} 로 맞추지 못함(현재 ${cur})`);
    const bb = await input.boundingBox();
    await p.mouse.click(bb.x + bb.width + 8, bb.y + bb.height * 0.75); // 스피너 아래 화살표
    await p.waitForTimeout(1500);
  }
  if ((await (await yearInput()).inputValue()) !== syy) throw new Error(`연도 ${syy} 로 맞추지 못함`);
  await checkBlocked();
  await choose(2, "교육과학대학");
  await choose(3, "스포츠응용산업전공");
  await p.getByText("조회", { exact: true }).first().click();
  for (let w = 0; w < 45; w++) {
    await p.waitForTimeout(2000);
    const t = await p.evaluate(() => document.body.innerText);
    if (!/총건수: \[0\]/.test(t)) break;
  }
  await checkBlocked();
  const total = await p.evaluate(() => (document.body.innerText.match(/총건수: \[(\d+)\]/) || [])[1]);

  // 그리드는 보이는 행만 그리므로 스크롤하며 모은다
  const seen = new Map();
  for (let w = 0; w < 40; w++) {
    const rs = await p.evaluate(() =>
      [...document.querySelectorAll('[role="row"]')].map((r) =>
        [...r.querySelectorAll('[role="gridcell"]')].map((c) => c.innerText.replace(/\s+/g, " ").trim()),
      ),
    );
    for (const r of rs) if (r.length > 5 && /^\d+$/.test(r[0])) seen.set(Number(r[0]), r);
    await p.mouse.move(800, 930);
    await p.mouse.wheel(0, 300);
    await p.waitForTimeout(500);
  }
  // 열 이름(개인 정보 없음). 가로로 가려진 열이 있는지 확인하려고 함께 저장한다
  const header = await p.evaluate(() =>
    [...document.querySelectorAll('[role="columnheader"]')].map((c) => c.innerText.replace(/\s+/g, " ").trim()),
  );
  await b.close();
  const rows = [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r.join("\t"));
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `rows-${syy}-${smt}.txt`);
  // 임시 파일에 먼저 쓰고, 화면 총건수와 읽은 행 수·번호가 맞을 때만 기존 파일을 바꾼다
  const nums = [...seen.keys()].sort((a, b) => a - b);
  const contiguous = nums.every((n, i) => n === i + 1);
  const tmp = `${file}.partial`;
  fs.writeFileSync(tmp, rows.join("\n") + "\n");
  if (!total || String(rows.length) !== String(total) || !contiguous) {
    console.error(`검증 실패: 총건수 ${total}, 읽은 행 ${rows.length}, 번호 연속 ${contiguous}. ${tmp} 를 확인하고 다시 실행`);
    process.exit(1);
  }
  // 목록 응답이 없으면 기타유의사항(수강 제한)을 읽을 수 없다. 예전 응답 파일과 짝이 어긋나지 않게 여기서 멈춘다
  if (!listResponses.length) {
    console.error(`검증 실패: 목록 조회 응답(findAtnlcHandbList)을 받지 못함. ${tmp} 를 확인하고 다시 실행`);
    process.exit(1);
  }
  fs.renameSync(tmp, file);
  fs.writeFileSync(path.join(outDir, `header-${syy}-${smt}.txt`), header.join("\t") + "\n");
  fs.writeFileSync(path.join(outDir, `list-${syy}-${smt}.json`), JSON.stringify(listResponses[listResponses.length - 1]));
  console.log(`총건수 ${total}, 읽은 행 ${rows.length} → ${file}`);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
