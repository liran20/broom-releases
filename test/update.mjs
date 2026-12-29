// The update test (update-test.yml): the installed Broom of this release is told it is an older version
// and that its feed is this machine, so it finds the very same installer as "the new version" and has to
// update itself with somebody at the computer:
//   node update.mjs <folder with the release's Windows files> <shots dir>
// Checked: found within a minute of being published; not installed under the user's hands; installed once
// another program is in front, though the PC is in use; back on the same screen, minimised, over nothing.
import puppeteer from "puppeteer-core";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";

const [FILES, OUT] = process.argv.slice(2);
const EXE = process.env.BROOM_EXE;
const KEY = (process.env.BROOM_TEST_KEY ?? "").trim();
const APP = join(dirname(EXE), "resources", "app");
const PORT = 47123;
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s`, ...a);
const problems = [];
const check = (what, ok, saw = "") => {
  log(ok ? "PASS" : "FAIL", what, ok ? "" : `| saw: ${saw}`);
  if (!ok) problems.push(what);
};
const until = async (seconds, f) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(1000)) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
  }
  return null;
};
const ps = (script) =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim();
const json = (f) => JSON.parse(readFileSync(f, "utf8"));

// 1. The installed copy: an older number, and a feed of its own.
const pkg = json(join(APP, "package.json"));
const real = pkg.version;
const [x, y, z] = real.split(".").map(Number);
const old = z > 0 ? `${x}.${y}.${z - 1}` : `${x}.${y - 1}.99`;
writeFileSync(join(APP, "package.json"), JSON.stringify({ ...pkg, version: old }, null, 2));
const FEED = "https://github.com/liran20/broom-releases/releases/latest/download";
let patched = 0;
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(js|mjs)$/.test(e.name)) {
      const s = readFileSync(p, "utf8");
      // The feed's address alone; the download links people press stay.
      const to = s.replaceAll(`"${FEED}"`, `"http://127.0.0.1:${PORT}"`);
      if (to !== s) (writeFileSync(p, to), patched++);
    }
  }
};
for (const d of ["out", "out-app"]) if (existsSync(join(APP, d))) walk(join(APP, d));
check("the feed's address is in the app", patched > 0, patched);
writeFileSync(
  join(dirname(EXE), "resources", "app-update.yml"),
  `provider: generic\nurl: http://127.0.0.1:${PORT}/\nupdaterCacheDirName: broom-updater\n`,
);

// 2. The feed. Until `published` it says the version that runs.
let published = false;
const asked = [];
createServer((q, r) => {
  const name = basename(new URL(q.url, "http://x").pathname);
  if (name === "latest.yml") {
    asked.push(Date.now());
    r.setHeader("Content-Type", "text/yaml");
    const yml = readFileSync(join(FILES, "latest.yml"), "utf8");
    return r.end(published ? yml : yml.replaceAll(real, old));
  }
  const f = join(FILES, name);
  if (!existsSync(f)) return ((r.statusCode = 404), r.end());
  r.setHeader("Content-Length", statSync(f).size);
  createReadStream(f).pipe(r);
}).listen(PORT, "127.0.0.1");

// 3. Its data: past the setup, with the test's key (its answer from the server is asked at the start).
const app = join(process.env.LOCALAPPDATA, "Broom app");
const engine = join(process.env.LOCALAPPDATA, "Broom");
for (const d of [app, engine]) mkdirSync(d, { recursive: true });
writeFileSync(join(engine, "license.json"), JSON.stringify({ key: KEY }));
writeFileSync(
  join(app, "settings.json"),
  JSON.stringify({ setup: { done: true, step: 0, answers: {}, later: [] }, elevenLabsSkipped: true }),
);

// 4. Somebody at the computer: the mouse moves every few seconds, all through the test.
const HANDS = `
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);'
while ($true) { [W.U]::mouse_event(1, 3, 0, 0, [UIntPtr]::Zero); Start-Sleep 2; [W.U]::mouse_event(1, -3, 0, 0, [UIntPtr]::Zero); Start-Sleep 2 }`;
const hands = spawn("powershell.exe", ["-NoProfile", "-Command", HANDS], { stdio: "ignore" });
const LOOK = `
Add-Type -Namespace W -Name L -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct I { public uint s; public uint t; }
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref I i);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
'@
`;
const idle = () =>
  Number(ps(`${LOOK}$i = New-Object W.L+I; $i.s = 8; [void][W.L]::GetLastInputInfo([ref]$i); [int](([Environment]::TickCount - $i.t) / 1000)`));
const front = () =>
  ps(`${LOOK}$p = 0; [void][W.L]::GetWindowThreadProcessId([W.L]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`);
/** Broom app's own process, with the arguments it was started with. */
const main = () => {
  const t = ps(
    `Get-CimInstance Win32_Process -Filter "Name='Broom.exe'" | Where-Object { $_.CommandLine -match '--app' -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress`,
  );
  return t ? [JSON.parse(t)].flat()[0] : null;
};
const desktop = (name) =>
  ps(
    `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $m = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($m); $g.CopyFromScreen(0, 0, 0, 0, $m.Size); $m.Save('${join(OUT, `${name}.png`)}')`,
  );
const safely = (f) => {
  try {
    return f();
  } catch (e) {
    log("(couldn't)", String(e).slice(0, 200));
    return null;
  }
};

try {
  spawn(EXE, ["--app", "--remote-debugging-port=9333"], { detached: true, stdio: "ignore" }).unref();
  const browser = await until(90, () =>
    puppeteer.connect({ browserURL: "http://127.0.0.1:9333", defaultViewport: null }),
  );
  if (!browser) throw new Error("Broom opened no window");
  const page = await until(60, async () => (await browser.pages()).find((p) => p.url().includes("index.html")));
  const text = () => page.evaluate(() => document.body.innerText);
  check(`it runs as ${old}, and says so`, await until(60, async () => (await text()).includes(`גרסה ${old}`)), await text());
  await page.evaluate(() => void (location.hash = "#/clients"));
  await page.bringToFront();
  await wait(1500);
  await page.screenshot({ path: join(OUT, "1-before.png") });
  log("idle seconds:", safely(idle), "| in front:", safely(front));
  check("the PC counts as used", (safely(idle) ?? 99) < 30, safely(idle));

  // 5. Published: found within a minute, on the day it first saw the version before.
  const looked = await until(120, () => asked.length > 0);
  check("it reads the feed", looked, asked.length);
  await wait(70_000);
  published = true;
  const at = Date.now();
  log("published", real);
  const seen = await until(100, () => {
    const s = json(join(app, "release-watch.json"));
    return s.version === real && s.since;
  });
  check("the new version is seen within a minute", seen && seen - at < 66_000, seen ? `${(seen - at) / 1000} s` : "never");
  if (seen) log("seen after", Math.round((seen - at) / 1000), "s");
  const ready = await until(300, async () => (await text()).includes(`גרסה ${real} מוכנה`));
  check("it is down, and the button says so", ready, await text().catch(() => "gone"));
  log("ready after", Math.round((Date.now() - at) / 1000), "s");
  await page.screenshot({ path: join(OUT, "2-ready.png") }).catch(() => null);

  // 6. Under his hands it stays.
  const pid = main()?.ProcessId;
  log("in front:", safely(front));
  await wait(150_000);
  check("it isn't installed while its window is in use", main()?.ProcessId === pid, JSON.stringify(main()));

  // 7. He goes to another program; the PC is still in use.
  spawn("notepad.exe", [], { detached: true, stdio: "ignore" }).unref();
  await wait(4000);
  safely(() => ps(`${LOOK}$n = Get-Process notepad | Select-Object -First 1; [void][W.L]::SetForegroundWindow($n.MainWindowHandle)`));
  const away = Date.now();
  log("in front:", safely(front), "| idle seconds:", safely(idle));
  desktop("3-another-program");
  const gone = await until(300, () => main()?.ProcessId !== pid);
  const closedAfter = (Date.now() - away) / 1000;
  check("it closes by itself once he is elsewhere", gone, "still there");
  log("closed after", Math.round(closedAfter), "s of another program in front");
  check("not before two minutes", closedAfter >= 115, `${closedAfter} s`);
  safely(() => desktop("4-while-it-updates"));

  // 8. Back.
  const back = await until(600, () => {
    const m = main();
    return m && m.ProcessId !== pid && json(join(APP, "package.json")).version === real ? m : null;
  });
  check(`it is ${real} now and open again`, back, existsSync(join(APP, "package.json")) ? json(join(APP, "package.json")).version : "no app");
  log("back after", Math.round((Date.now() - away) / 1000 - closedAfter), "s");
  if (back) {
    log("started with:", back.CommandLine.replace(EXE, "Broom.exe"));
    await wait(20_000);
    const icon = safely(() => ps(`${LOOK}[W.L]::IsIconic((Get-Process -Id ${back.ProcessId}).MainWindowHandle)`));
    check("its window is minimised", icon === "True", icon);
    const f = safely(front);
    check("nothing came over his work", f !== null && !/broom/i.test(f), f);
    desktop("5-back");
    // What is typed now goes on into the program he was in.
    safely(() => ps(`Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.SendKeys]::SendWait('still here')`));
    await wait(1000);
    safely(() => desktop("5b-typed"));
    // Broom answers which screen it is on (its own way for whoever works on it from outside).
    mkdirSync(join(app, "screen"), { recursive: true });
    writeFileSync(join(app, "screen", "request.json"), JSON.stringify({ hash: "live" }));
    const live = await until(30, () => json(join(app, "screen", "answer.json")));
    check("on the same screen", live?.hash === "#/clients", live?.hash);
    const told = await until(120, () => json(join(engine, "license.json")).version === real);
    check("the license server heard the new version", told, "not told");
    safely(() => ps(`${LOOK}$h = (Get-Process -Id ${back.ProcessId}).MainWindowHandle; [void][W.L]::ShowWindow($h, 9); [void][W.L]::SetForegroundWindow($h)`));
    await wait(5000);
    desktop("6-opened");
  }
  const crashes = join(app, "crashes.log");
  check("no crash was written", !existsSync(crashes) || !/uncaught|gone/.test(readFileSync(crashes, "utf8")), "crashes.log");
} catch (e) {
  problems.push(String(e));
  log("STOPPED", e);
  safely(() => desktop("9-stopped"));
} finally {
  hands.kill();
}
log(problems.length ? `${problems.length} PROBLEMS:\n${problems.join("\n")}` : "all passed");
process.exit(problems.length ? 1 : 0);
