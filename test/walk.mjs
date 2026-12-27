// The clean-install test's walk through Broom's first-run setup (clean-install.yml).
// node walk.mjs <shots dir>: connects to the installed Broom (started with
// --remote-debugging-port=9333), answers the steps a machine can answer, screenshots each one,
// then runs the last step's work (speech models + a test render) and waits for it.
// Claude's sign-in needs a person, so the walk stops there and starts the check itself.
// Exit 1 when the render fails or the models are not all there.
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const OUT = process.argv[2];
const KEY = process.env.BROOM_TEST_KEY ?? "";
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const problems = [];

let browser;
for (let i = 0; i < 90 && !browser; i++) {
  browser = await puppeteer
    .connect({ browserURL: "http://127.0.0.1:9333", defaultViewport: null })
    .catch(() => null);
  if (!browser) await wait(2000);
}
if (!browser) throw new Error("Broom never opened a window with the debugging port");
let page;
for (let i = 0; i < 60 && !page; i++) {
  const pages = (await browser.pages()).filter((p) => !p.url().startsWith("devtools"));
  page = pages.find((p) => p.url().includes("index.html")) ?? pages[0];
  if (!page) await wait(1000);
}
const titles = await Promise.all((await browser.pages()).map(async (p) => `${await p.title()} | ${p.url()}`));
log("windows:", titles);
if (titles.some((t) => /engine/i.test(t))) problems.push(`an engine window is open: ${titles.join(", ")}`);
await page.setViewport({ width: 1280, height: 800 });
page.on("pageerror", (e) => problems.push(`page error: ${e}`));

const text = () => page.evaluate(() => document.body.innerText);
const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  log("shot", name);
};
const waitText = async (t, ms = 60000) => {
  for (let i = 0; i < ms / 500; i++) {
    if ((await text()).includes(t)) return true;
    await wait(500);
  }
  problems.push(`never showed "${t}"`);
  return false;
};
const click = async (t) => {
  const ok = await page.evaluate((t) => {
    const el = [...document.querySelectorAll("button,a,[role=button]")].find(
      (e) => e.textContent.trim().includes(t) && !e.disabled,
    );
    el?.click();
    return Boolean(el);
  }, t);
  log("click", t, ok);
  if (!ok && t !== "המשך") problems.push(`no button "${t}"`);
  await wait(1200);
};

await waitText("ברוכים הבאים ל-Broom", 120000);
await wait(1500);
await shot("01-welcome");
await page.type("input", "בדיקה");
await click("מתחילים");

// The step's own heading (the rail beside it holds every step's name and ✓ marks).
const heading = () => page.evaluate(() => document.querySelector(".setup-step h1")?.textContent ?? "");
/** Presses המשך until the next step's heading shows (a step may still be checking something). */
const next = async (to, ms = 90000) => {
  for (let i = 0; i < ms / 3000; i++) {
    await click("המשך");
    if ((await heading()).includes(to)) return;
    await wait(1800);
  }
  problems.push(`never got to "${to}" (stuck on "${await heading()}")`);
};

await shot("02-license");
if ((await page.$(".setup-step input")) && !(await text()).includes("אין צורך במפתח")) {
  // Never in a picture, also when it isn't accepted: the pictures are public.
  await page.$eval(".setup-step input", (el) => (el.style.webkitTextSecurity = "disc"));
  await page.type(".setup-step input", KEY);
  for (let i = 0; i < 120 && !(await text()).includes("המפתח פעיל"); i++) await wait(500);
  if (!(await text()).includes("המפתח פעיל"))
    problems.push("the test key (the secret BROOM_TEST_KEY) didn't open Broom: ended, or on too many machines");
}
await shot("02b-license-checked");
await next("איך עובדים");

await shot("03-work"); // leaving it starts the speech models' download
await next("איפה לשמור");
await shot("04-folder"); // leaving it writes the work folder into the config
await next("Claude");
await shot("05-claude");
log((await text()).slice(0, 600));

// Claude's sign-in is a person in a browser: the machine goes to the check step's work directly.
await page.evaluate(() => window.broomApp.setupDo("selftest"));
const started = Date.now();
let view;
for (;;) {
  view = await page.evaluate(() => window.broomApp.setupView());
  const sp = view.speech;
  const t = view.selftest;
  log(
    "speech",
    JSON.stringify(sp?.languages),
    sp?.downloading ? `${sp.downloading.language} ${Math.round(sp.downloading.percent)}%` : "-",
    "| test",
    t.running ? `${t.percent}% ${t.stage}` : JSON.stringify(t.result),
    view.problem ?? "",
  );
  const speechDone = sp && sp.languages.includes("he") && sp.languages.includes("*");
  if (t.result && !t.running && speechDone) break;
  if (Date.now() - started > 55 * 60000) {
    problems.push("the check did not finish in 55 minutes");
    break;
  }
  await wait(15000);
}
fs.writeFileSync(path.join(OUT, "setup-view.json"), JSON.stringify(view, null, 2));

// The check step as the user sees it, with the proof video.
await page.evaluate(() => window.broomApp.setupStep(6, {}));
await page.reload();
await wait(5000);
await shot("07-check");
// The proof: the test render's own video plays on the check step.
const proof = await page.evaluate(async () => {
  const v = document.querySelector(".setup-step video");
  if (!v) return "no video on the check step";
  for (let i = 0; i < 40 && v.readyState < 2 && !v.error; i++) await new Promise((r) => setTimeout(r, 250));
  return v.error ? `video error ${v.error.code}` : v.readyState >= 2 ? "ok" : `video never loaded (${v.currentSrc})`;
});
log("proof video:", proof);
if (proof !== "ok") problems.push(`proof video: ${proof}`);

// The test render's colours: verify-project's background is #0f172a (15, 23, 42). A render that
// loses the page's background (0.2.10 on a PC with no GPU encoder: black) is caught here.
const ff = process.env.BROOM_FFMPEG;
if (ff && view.selftest.video) {
  try {
    const px = [...execFileSync(ff, ["-v", "error", "-i", view.selftest.video, "-frames:v", "1", "-vf", "format=rgb24,crop=1:1:5:5", "-f", "rawvideo", "-"])];
    log("background pixel:", px);
    if ([15, 23, 42].some((c, i) => Math.abs((px[i] ?? -99) - c) > 10))
      problems.push(`test render background is ${px.join(",")}, not 15,23,42 (#0f172a)`);
  } catch (e) {
    problems.push(`could not read the test render: ${e.message}`);
  }
} else problems.push(`no pixel check (ffmpeg ${ff ?? "not given"}, video ${view.selftest.video})`);
log((await text()).slice(0, 800));

if (view.selftest.result?.render !== "pass") problems.push(`render: ${JSON.stringify(view.selftest.result)}`);
if (!(view.speech?.languages.includes("he") && view.speech?.languages.includes("*")))
  problems.push(`speech models: ${JSON.stringify(view.speech)}`);
await click("לפרויקט הראשון");
await wait(3000);
await shot("08-home");

fs.writeFileSync(path.join(OUT, "problems.txt"), problems.join("\n") || "none");
log("problems:", problems.length ? problems : "none");
browser.disconnect();
process.exit(problems.length ? 1 : 0);
