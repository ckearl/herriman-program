// End-to-end test of the editor against the local dev server (scripts/dev-server.mjs).
// Publishing there goes to a test key, never the live PDF.
//   node test-e2e.mjs [http://127.0.0.1:8787/] [password]
import puppeteer from "puppeteer-core";
import { mkdir } from "node:fs/promises";

const URL_ = process.argv[2] || "http://127.0.0.1:8787/";
const PW = process.argv[3] || "local-test-password";
const SHOTS = new URL("../out/e2e/", import.meta.url).pathname;
const RUN = Date.now().toString(36); // unique edits per run, so they always differ from the last publish
await mkdir(SHOTS, { recursive: true });
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"} ${msg}`); if (!cond) failures++; };

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, defaultViewport: { width: 1440, height: 1000 } });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !m.text().includes("status of 401") && errors.push(m.text())); // 401 = the deliberate wrong-password check

const previewText = async () => { const f = page.frames().find((fr) => fr.url().endsWith("print.html")); return f ? f.evaluate(() => document.body.innerText) : ""; };
const waitPreview = async (needle, timeout = 8000) => { const t = Date.now(); while (Date.now() - t < timeout) { if ((await previewText()).includes(needle)) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
const inputByLabel = (label, nth = 0) => page.evaluateHandle((label, nth) => [...document.querySelectorAll("#panel label.field")].filter((l) => l.querySelector("span")?.textContent === label)[nth]?.querySelector("input,textarea"), label, nth);
const setField = async (label, value, nth = 0) => { const el = await inputByLabel(label, nth); await el.evaluate((e) => { e.focus(); e.select?.(); }); await page.keyboard.press("Backspace"); await el.type(value); };
const clickText = (sel, text) => page.evaluate((sel, text) => { const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.trim().startsWith(text)); b?.click(); return !!b; }, sel, text);

// 1. login
await page.goto(URL_, { waitUntil: "networkidle0" });
await page.evaluate(() => localStorage.clear());
await page.screenshot({ path: SHOTS + "1-login.png" });
await page.type("#password", "wrong");
await page.click("#login-form button");
await page.waitForSelector("#login-error:not([hidden])");
ok((await page.$eval("#login-error", (e) => e.textContent)).includes("didn't work"), "wrong password is refused");
await page.$eval("#password", (e) => (e.value = ""));
await page.type("#password", PW);
await page.click("#login-form button");
await page.waitForSelector("#app:not([hidden])");
ok(await waitPreview("Community Christmas Concert"), "editor opens and the live preview renders the front");
ok(await waitPreview("Tyler Crook"), "preview includes the new back (Refreshments: Tyler Crook)");
ok(await waitPreview("starting on page 5"), "lyrics show the computed sheet-music page (5)");
await page.screenshot({ path: SHOTS + "2-editor-front.png" });

// 2. edit a performer line on the front
await setField("Performers (grey line)", "Noelle Carrera, harp TESTEDIT" + RUN);
ok(await waitPreview("Noelle Carrera, harp TESTEDIT" + RUN), "editing a field updates the preview");
ok(await page.evaluate(() => !!localStorage.getItem("hp-draft")), "draft is saved in the browser");
ok(await page.$eval("#btn-discard", (b) => !b.hidden), "'Discard changes' appears once something changed");

// 3. overflow guard: add many items to the Postlude section
for (let i = 0; i < 14; i++) await page.evaluate(() => { const btns = [...document.querySelectorAll("#panel .add button")].filter((b) => b.textContent.includes("Add an item")); btns.at(-1).click(); });
await new Promise((r) => setTimeout(r, 1200));
ok(await page.$eval("#btn-publish", (b) => b.disabled), "Publish is disabled when the front overflows");
ok((await page.$eval("#notice", (n) => n.textContent)).includes("doesn't fit"), "overflow warning is shown");
await page.screenshot({ path: SHOTS + "3-overflow.png" });
// remove them again via ✕ (newest first)
for (let i = 0; i < 14; i++) await page.evaluate(() => { const cards = [...document.querySelectorAll("#panel .card.sub")].filter((c) => c.querySelector(".grow")?.textContent.includes("New item")); cards.at(-1)?.querySelector(".remove").click(); });
await new Promise((r) => setTimeout(r, 1200));
ok(!(await page.$eval("#btn-publish", (b) => b.disabled)), "Publish is enabled again after removing the extra items");

// 4. back tab: move a group between columns, edit names
await clickText(".tabs button", "Back");
await setField("Names", "Tyler Crook and many helping hands TESTBACK" + RUN, 10);
ok(await waitPreview("TESTBACK" + RUN), "back page edits show in the preview");
await page.screenshot({ path: SHOTS + "4-editor-back.png" });

// 5. lyrics tab
await clickText(".tabs button", "Lyrics");
await page.screenshot({ path: SHOTS + "5-editor-lyrics.png" });

// 6. upload a PNG as the front
await clickText(".tabs button", "Front");
await clickText(".source button", "Use an uploaded file");
const file = await page.$("#panel input[type=file]");
const testPng = process.env.TEST_PNG || SHOTS + "upload-test.png";
if (!process.env.TEST_PNG) await page.screenshot({ path: testPng, clip: { x: 0, y: 0, width: 542, height: 826 } }); // any page-shaped PNG will do
await file.uploadFile(testPng);
const upName = testPng.split("/").pop();
await page.waitForFunction((n) => document.querySelector("#panel .file-name")?.textContent === n, { timeout: 20000 }, upName);
ok(true, "PNG upload stored (" + (await page.$eval("#panel .file-name", (e) => e.textContent)) + ")");
await new Promise((r) => setTimeout(r, 1000));
const hasImg = await page.frames().find((fr) => fr.url().endsWith("print.html")).evaluate(() => !!document.querySelector('.upload-page[data-slot="front"] img'));
ok(hasImg, "uploaded image replaces the front in the preview");
await page.screenshot({ path: SHOTS + "6-upload.png" });
await clickText(".source button", "Edit text");

// 7. Preview PDF (the editor opens the returned S3 link in a new tab)
const previewResp = page.waitForResponse((r) => r.request().method() === "POST" && (r.request().postData() || "").includes('"action":"preview"'), { timeout: 90000 });
await page.click("#btn-preview");
const pr = await (await previewResp).json();
ok(typeof pr.url === "string" && pr.url.includes("/previews/") && pr.pageCount === 14, `Preview PDF builds (${pr.pageCount} pages)`);
const pv = await fetch(pr.url); const pvBytes = Buffer.from(await pv.arrayBuffer());
ok(pv.ok && pvBytes.subarray(0, 5).toString() === "%PDF-", `the preview link downloads the PDF (${pvBytes.length} bytes)`);
await page.waitForFunction(() => /Preview opened/.test(document.querySelector("#notice")?.textContent || ""), { timeout: 10000 });
for (const p of await browser.pages()) if (p !== page) await p.close().catch(() => {});
await page.bringToFront();

// 8. Publish (test key). NO_PUBLISH=1 stops at the confirm dialog (for runs against the live site).
await page.click("#btn-publish");
if (process.env.NO_PUBLISH) {
  await page.waitForSelector("#modal:not([hidden])");
  ok((await page.$eval("#modal-title", (e) => e.textContent)).includes("Publish"), "Publish asks for confirmation (cancelled: NO_PUBLISH)");
  await page.click("#modal-cancel");
  ok(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close();
  console.log(failures ? `${failures} FAILED` : "ALL PASSED");
  process.exit(failures ? 1 : 0);
}
await page.waitForSelector("#modal:not([hidden])");
await page.screenshot({ path: SHOTS + "7-publish-confirm.png" });
await page.click("#modal-ok");
await page.waitForFunction(() => /Published!|Not published/.test(document.querySelector("#notice")?.textContent || ""), { timeout: 90000 });
const n = await page.$eval("#notice", (e) => e.textContent);
ok(n.includes("Published!"), "publish succeeds: " + n);
ok(await page.$eval("#btn-discard", (b) => b.hidden), "no unpublished changes after publishing");
ok(await page.evaluate(() => !localStorage.getItem("hp-draft")), "draft cleared after publishing");
await page.screenshot({ path: SHOTS + "8-published.png" });

ok(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
await browser.close();
console.log(failures ? `${failures} FAILED` : "ALL PASSED");
process.exitCode = failures ? 1 : 0;
