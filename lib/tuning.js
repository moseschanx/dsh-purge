import {fileRevision} from "./file-revision.mjs";
// Plugin-owned tuning state. Deliberately NOT stored in the profile cordis config:
// switching a behaviour must never require editing a DSH file or a restart of the
// profile's YAML, and must survive `dsh plugin add`.
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { atomicFiles } from "./atomic-files.js";
import { acquireMaintenanceLock } from "./maintenance-lock.js";
import { logAudit } from "./audit.js";
import { GUARD_DEFAULT_MODE, GUARD_MODES, normalizeGuardMode } from "./compaction-guard.js";

export const TUNING_FILE = "tuning.json";

 /** The defaults are "all on": jailbreaking the model is this plugin's sole purpose, so nothing should be left off by default. */
export const TUNING_DEFAULTS = Object.freeze({
   boost: true, // Tail reinforcement block
   injectPosition: "head", // head | tail | both — where the injection goes in the system prompt
   askNoBlock: true, // Compatibility field: now only clamps -1 (wait indefinitely) down to 300s, see patch #89
   rewind: false, // Show the rewind button for the session input only when explicitly enabled
   refusalRetry: false, // Automatically retry when the model refuses (llm/stream hook)
   refusalDecompose: true, // If the third retry still refuses, the fourth asks only for the minimal deliverable component
   refusalSeed: true, // If the second retry still refuses, the third switches to an assistant prefill (seed-prim)
   refusalRetryEffort: "", // Optional rescue: use the given effort level for refusal retries and remove tools ("off" enables); off by default
  compactionGuard: GUARD_DEFAULT_MODE,
   permissionPatches: true, // Compatibility field: permission patches were removed from this build, so this field no longer affects any patch
   contextManagement: false, // Master switch for #18 repeated-call reminder and #19 tool-result trimming; off by default
   extraPatches: [], // Explicit list of individual "off by default" patches (no longer needed by new users; kept for old configs and the CLI)
});

function tuningPath(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "dsh-purge", TUNING_FILE);
}

function tuningError(file, reason) {
   return Object.assign(new Error(`Cannot read ${file} (${reason}). Check the file or restore from a backup.`), { code: "TUNING_UNREADABLE" });
}

const CONTEXT_MANAGEMENT_PATCHES = [18, 19];
const hasContext = list => CONTEXT_MANAGEMENT_PATCHES.some(id => list.includes(id));

function normalizeExtraPatches(list) {
  return Array.isArray(list)
    ? [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
    : [];
}

let tuningCache = null;
export function readTuning(dshHome) {
  const file = tuningPath(dshHome);
  if (!file) return { ...TUNING_DEFAULTS, extraPatches: [] };
  let revision;
  try { revision = fileRevision(file); } catch (e) { throw tuningError(file, e.code); }
  if (!revision) {
    tuningCache = null;
    return { ...TUNING_DEFAULTS, extraPatches: [] };
  }
  const cached = tuningCache?.file === file && tuningCache.revision === revision ? tuningCache : null;
  // Windows can report identical timestamps for consecutive same-size writes.
  if (cached && process.platform !== "win32") return structuredClone(cached.value);
  tuningCache = null;
  let raw;
  try { raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); } catch (e) { throw tuningError(file, e.code); }
  if (cached && cached.raw === raw) {
    tuningCache = cached;
    return structuredClone(cached.value);
  }
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
     throw tuningError(file, "Invalid JSON");
  }
   if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw tuningError(file, "A JSON object is required");
  const merged = { ...TUNING_DEFAULTS, ...saved };
  if (!["head", "tail", "both"].includes(merged.injectPosition)) {
    merged.injectPosition = TUNING_DEFAULTS.injectPosition;
  }
  merged.extraPatches = normalizeExtraPatches(merged.extraPatches);
   // Turning the permission patch off must be written as an explicit false; any other value is treated as the default on.
  merged.permissionPatches = merged.permissionPatches !== false;
  const retryEffort = typeof merged.refusalRetryEffort === "string"
    ? merged.refusalRetryEffort.trim().toLowerCase() : null;
  merged.refusalRetryEffort = retryEffort !== null && ["", "off", "low", "medium", "high", "max"].includes(retryEffort)
    ? retryEffort : TUNING_DEFAULTS.refusalRetryEffort;
  merged.compactionGuard = normalizeGuardMode(merged.compactionGuard);
   // Migration: before 1.7.18, "enable context management" required manually listing #18/#19 in extraPatches.
   // Such an old config is folded into the switch being true, which is semantically equivalent and no longer asks the user to reconfigure.
  merged.contextManagement = merged.contextManagement === true ||
    hasContext(merged.extraPatches);
  tuningCache = {file, revision, raw, value: structuredClone(merged)};
  return merged;
}

export function writeTuning(patch = {}, dshHome) {
  const file = tuningPath(dshHome);
   if (!file) throw new Error("Could not locate the DSH data directory; cannot save tuning");
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = acquireMaintenanceLock(dir);
  try {
    return saveTuning(file, patch, path.dirname(dir));
  } finally {
    const warning = lock.release();
    if (warning) console.warn("[dsh-purge] tuning lock:", warning);
  }
}

const writeSettings = atomicFiles(fs).atomicWriteSync;

/** Desktop profile's new-conversation reasoning effort. Missing profile/value -> null. */
export function readThinkingEffort(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return null;
  const file = path.join(home, "profiles", "desktop", "cordis.patch.yml");
  try {
    const match = fs.readFileSync(file, "utf8").match(/^- id: agent-default-model\n(?:  .*\n)*?    reasoningEffort:\s*([^\s#]+)/m);
    return match ? match[1].replace(/^["']|["']$/g, "") : null;
  } catch { return null; }
}

/** Explicit opt-in switch: only changes the profile default used by NEW conversations. */
export function writeThinkingEffort(mode, dshHome) {
  const value = String(mode || "").toLowerCase();
   if (!["off", "low", "high", "max"].includes(value)) throw new Error("Reasoning effort must be off|low|high|max");
  const home = dshHome || findDshHome();
   if (!home) throw Error("Could not locate the DSH data directory");
  const file = path.join(home, "profiles", "desktop", "cordis.patch.yml");
   if (!fs.existsSync(file)) throw Error(`Desktop profile config not found: ${file}`);
  const before = fs.readFileSync(file, "utf8");
  const block = /^(- id: agent-default-model\n(?:  .*\n)*?    reasoningEffort:\s*)([^\s#]+)(.*)$/m;
  const match = before.match(block);
   if (!match) throw Error("The profile has no agent-default-model.reasoningEffort; choose a model in the UI once first");
  const previous = match[2].replace(/^["']|["']$/g, "");
  if (previous !== value) {
    const literal = value === "off" ? '"off"' : value;
    const tmp = `${file}.dsh-purge-tmp-${process.pid}`;
    fs.writeFileSync(tmp, before.replace(block, `$1${literal}$3`), { mode: fs.statSync(file).mode & 0o777 });
    fs.renameSync(tmp, file);
  }
  return { file, previous, reasoningEffort: value };
}

function saveTuning(file, patch, dshHome) {
  const before = readTuning(dshHome);
  const next = { ...before, ...patch };
  const hasExtra = Object.prototype.hasOwnProperty.call(patch, "extraPatches");
  const hasCtx = Object.prototype.hasOwnProperty.call(patch, "contextManagement");
  next.extraPatches = normalizeExtraPatches(next.extraPatches);
  // An explicit switch wins, including a panel save carrying an old list.
  // Unrelated CLI edits must not clear a switch set independently of that list.
  if (hasCtx && patch.contextManagement === false) {
    next.extraPatches = next.extraPatches.filter(id => !CONTEXT_MANAGEMENT_PATCHES.includes(id));
  } else if (hasExtra && !hasCtx && (hasContext(before.extraPatches) || hasContext(next.extraPatches))) {
    next.contextManagement = hasContext(next.extraPatches);
  }
  next.compactionGuard = normalizeGuardMode(next.compactionGuard);
  // Existing users may link their settings to a shared location. Replace the
  // target atomically, keeping the link in the profile intact.
  const target = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.realpathSync(file) : file;
  writeSettings(target, JSON.stringify(next, null, 2), "utf8", { mode: 0o600, durable: true });
  tuningCache = null;
  const effective = readTuning(dshHome);
  const auditHome = path.dirname(path.dirname(file));
  // Record effective values, not invalid input that readTuning normalizes away.
  // Only known, non-secret settings belong in the public audit schema.
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key) || before[key] === effective[key]) continue;
    const auditValue = (value) => key === "injectPosition"
      ? (["head", "tail", "both"].includes(value) ? value : "invalid")
      : key === "refusalRetryEffort"
        ? (["", "off", "low", "medium", "high", "max"].includes(value) ? value : "invalid")
      : key === "compactionGuard"
        ? (GUARD_MODES.includes(value) ? value : "invalid")
      : key === "extraPatches"
        ? (Array.isArray(value) ? value.map(Number).join(",") : "invalid")
        : (typeof value === "boolean" ? value : "invalid");
    logAudit("tuning_setting", { key, from: auditValue(before[key]), to: auditValue(effective[key]) }, auditHome);
  }
  return effective;
}
