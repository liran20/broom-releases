// What a run may show: this repository is public, and so is everything a run uploads.
// node tidy.mjs <folder>: only pictures, logs and the few JSON files named here stay in it, and a file
// that holds a license key (the test's own, or any other) is deleted and fails the run.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const MAY = /\.(png|log|txt)$|^(jobs|setup-view|builtin-styles)\.json$/i;
const KEY = /BROOM(-[A-Z0-9]{4}){3}/i;
const own = (process.env.BROOM_TEST_KEY ?? "").trim();
let found = 0;
for (const e of readdirSync(dir, { withFileTypes: true })) {
  const at = join(dir, e.name);
  if (!e.isFile() || !MAY.test(e.name)) {
    rmSync(at, { recursive: true, force: true });
    continue;
  }
  const b = readFileSync(at);
  // (Windows writes some files two bytes a letter.)
  const has = ["latin1", "utf16le"].some((enc) => {
    const t = b.toString(enc);
    return KEY.test(t.replaceAll("BROOM-XXXX-XXXX-XXXX", "")) || (own && t.includes(own));
  });
  if (!has) continue;
  rmSync(at, { force: true });
  console.log(`deleted, it holds a license key: ${e.name}`);
  found++;
}
console.log("uploaded:", readdirSync(dir).join(", "));
process.exit(found ? 1 : 0);
