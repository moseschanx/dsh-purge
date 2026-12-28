// Resolve fixtures relative to the test file. The wrapper changes the cwd on Windows runners,
// so path.resolve('test/fixtures/x.ps1') can point to a nonexistent file and cause a FileNotFoundException.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

test("every fixture referenced by a test resolves from the test file, not the cwd", () => {
  const offenders = [];
  for (const name of fs.readdirSync(here).filter((f) => f.endsWith(".test.mjs"))) {
    if (name === "fixture-paths.test.mjs") continue; // Ignore the pattern literals in this file
    const source = fs.readFileSync(path.join(here, name), "utf8");
    // Look only for actual calls like path.resolve('test/...') / join(process.cwd(), 'test/...')
    for (const m of source.matchAll(/path\.resolve\(\s*['"]test\//g)) offenders.push(`${name}: path.resolve('test/...')`);
    for (const m of source.matchAll(/process\.cwd\(\)[^;\n]*['"]test\//g)) offenders.push(`${name}: process.cwd() + 'test/...'`);
  }
  assert.deepEqual(offenders, [], "Resolve fixture paths relative to import.meta.url");
});

test("the Windows handoff fixture exists where the test looks for it", () => {
  const fixture = path.join(root, "test", "fixtures", "windows-handoff-errors.ps1");
  assert.ok(fs.existsSync(fixture), `missing fixture: ${fixture}`);
});
