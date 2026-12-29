#!/usr/bin/env node
// Cross-platform check of the per-machine DSH setup against this repo.
// Usage: node deploy/verify.mjs        (reads DSH_HOME or ~/.dsh)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const problems = [];
const han = /[\u4e00-\u9fff]/;
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
const sha = (p) => { try { return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"); } catch { return ""; } };
const same = (a, b) => sha(a) !== "" && sha(a) === sha(b);

const profile = path.join(home, "profiles", "desktop");
const installed = path.join(profile, "node_modules", "dsh-purge-community");
const version = JSON.parse(read(path.join(repo, "package.json"))).version;

// 1. installed plugin
const installedVersion = (() => { try { return JSON.parse(read(path.join(installed, "package.json"))).version; } catch { return "missing"; } })();
if (installedVersion !== version) problems.push(`installed plugin is ${installedVersion}, expected ${version}`);

// 2. operator prompt
const prompt = path.join(home, "prompt-inject.md");
if (!read(prompt)) problems.push(`${prompt} is missing (copy deploy/prompt-inject.md)`);
else if (!same(prompt, path.join(repo, "deploy", "prompt-inject.md"))) problems.push(`${prompt} differs from deploy/prompt-inject.md`);

// 3. desktop profile patch
const patch = path.join(profile, "cordis.patch.yml");
if (!read(patch)) problems.push(`${patch} is missing`);
else if (!same(patch, path.join(repo, "deploy", "desktop-profile", "cordis.patch.yml"))) problems.push(`${patch} differs from deploy/desktop-profile/cordis.patch.yml`);

// 4. presets: English, order, no Han
for (const [name, order] of [["unrestricted", 20], ["redteam", 10]]) {
  const dir = path.join(home, ".agent-presets", name);
  const preset = read(path.join(dir, "preset.yml"));
  const agent = read(path.join(dir, "agent.cordis.yml"));
  if (!preset || !agent) { problems.push(`preset ${name} is missing at ${dir} (delete the folder and restart DSH)`); continue; }
  if (!new RegExp(`^order:\\s*${order}\\s*$`, "m").test(preset)) problems.push(`preset ${name} has no order: ${order}`);
  if (han.test(preset) || han.test(agent)) problems.push(`preset ${name} still contains Chinese text (stale files; force reinstall)`);
}

if (problems.length) {
  console.error("FAIL — the DSH setup on this PC is not in sync:");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log(`OK — plugin ${version} installed, prompt/profile patch match, presets are English with the expected order.`);
