// The clean-install test's walk through Broom's first-run setup (clean-install.yml).
// node walk.mjs <shots dir>: connects to the installed Broom (started with
// --remote-debugging-port=9333), answers the steps a machine can answer, screenshots each one,
// then runs the last step's work (speech models + a test render) and waits for it.
// Claude's sign-in needs a person, so the walk stops there and starts the check itself.
// Exit 1 when the render fails or the models are not all there.
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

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
  if (!ok) problems.push(`no button "${t}"`);
  await wait(1200);
};

await waitText("ברוכים הבאים ל-Broom", 120000);
await wait(1500);
await shot("01-welcome");
await page.type("input", "בדיקה");
await click("מתחילים");

await shot("02-license");
if ((await text()).includes("BROOM-")) {
  await page.type("input", KEY);
  for (let i = 0; i < 60 && !(await text()).includes("✓"); i++) await wait(500);
}
await shot("02b-license-checked");
await click("המשך");

await shot("03-work"); // leaving it starts the speech models' download
await click("המשך");
await shot("04-folder"); // leaving it writes the work folder into the config
await click("המשך");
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
