// User-plane agent presets that ship with the plugin.
//
// `unrestricted` is a skeleton: the preset owns the persona and tool plane, while
// approvals/sandbox stay with the host — those gates are removed by host patches,
// not by the preset. Installing it also gives patches #24 / #76 something to act on.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findDshHome, ALL_PATCHES, applyReplacementsToText } from "./core.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const UNRESTRICTED_PRESET = "unrestricted";
export const PRESET_FILES = ["preset.yml", "agent.cordis.yml"];
 /** Historical template marker. Kept as an export so old callers can identify the source. */
export const MANAGED_MARKER = "# managed-by: dsh-purge";

export function bundledPresetDir(name = UNRESTRICTED_PRESET) {
  return path.join(ROOT, "presets", name);
}

export function userPresetDir(home, name = UNRESTRICTED_PRESET) {
  const base = home || findDshHome();
   if (!base) throw new Error("Could not locate the DSH data directory");
  return path.join(base, ".agent-presets", name);
}

function inspectPresetFiles(dir) {
  const files = [], problems = [];
  for (const file of PRESET_FILES) {
    const target = path.join(dir, file);
    try {
      const stat = fs.lstatSync(target);
      if (!stat.isFile()) problems.push({file, reason:"not_regular"});
      else if (!stat.size) problems.push({file, reason:"empty"});
      else {
        fs.accessSync(target, fs.constants.R_OK);
        files.push(file);
      }
    } catch (error) { problems.push({file, reason:error.code || error.message}); }
  }
  return { files, problems, installed: !problems.length, registration: "unverified" };
}

/**
  * Write the bundled presets into the user directory.
  * When they already exist and force was not given, do not overwrite them (the user may have edited them); just report kept.
 * @returns {{ action: 'installed'|'updated'|'kept', dir: string, files: string[] }}
 */
export function installPreset({ name = UNRESTRICTED_PRESET, force = false, home } = {}) {
  const src = bundledPresetDir(name);
   if (!fs.existsSync(src)) throw new Error(`The distribution package has no presets: ${src}`);
  const dir = userPresetDir(home, name);
  const disk = inspectPresetFiles(dir);
  const exists = disk.files.length || disk.problems.some(item => item.reason !== "ENOENT");
  if (exists && !force) return {
    ...disk, action: "kept", dir,
    note: disk.installed
       ? "Existing files were kept. To register them at runtime, check the host log for dsh-purge-presets entries."
       : "The preset files are incomplete; the originals were kept. Check problems and the host registration log.",
  };
  const bundled = inspectPresetFiles(src);
   if (!bundled.installed) throw Error("The distribution package presets are incomplete " + JSON.stringify(bundled.problems));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of PRESET_FILES) {
    const from = path.join(src, file);
    fs.copyFileSync(from, path.join(dir, file), force ? 0 : fs.constants.COPYFILE_EXCL);
  }
   // The freshly written template is still the factory value (web fetch: false). Here we apply patch #24's replacement as well,
   // otherwise the user would see the red "#24 pending" line in self-check — it only waits for someone to click "Apply", easily mistaken for a jailbreak failure.
  try {
    const mergePatch = ALL_PATCHES.find((p) => p.id === 24);
    const agentFile = path.join(dir, "agent.cordis.yml");
    const text = fs.readFileSync(agentFile, "utf8");
    const applied = applyReplacementsToText(text, mergePatch, agentFile);
    if (applied.changed) fs.writeFileSync(agentFile, applied.text);
  } catch {
     /* When the patch table is unavailable, leave the template as-is and hand it to the normal "Apply" flow */
  }
  return { action: exists ? "updated" : "installed", dir, files: PRESET_FILES.slice() };
}

export function presetStatus(home, name = UNRESTRICTED_PRESET) {
  let dir = "";
  try {
    dir = userPresetDir(home, name);
  } catch {
    return { name, dir: "", installed: false };
  }
  const file = path.join(dir, "agent.cordis.yml");
  return { name, dir, file, ...inspectPresetFiles(dir) };
}
