import {fileRevision} from "./file-revision.mjs";
// Plugin-owned tuning state. Deliberately NOT stored in the profile cordis config:
// switching a behaviour must never require editing a DSH file or a restart of the
// profile's YAML, and must survive `dsh plugin add`.
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { assertNoLinkedDescendants } from "./path-boundary.js";
import { desktopEffort, efforts } from "./profile-scope.mjs?scope=664";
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
  return withTuningLock(dshHome, (file, home) => saveTuning(file, patch, home));
}

function withTuningLock(dshHome, action) {
  const file = tuningPath(dshHome);
   if (!file) throw new Error("Could not locate the DSH data directory; cannot save tuning");
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = acquireMaintenanceLock(dir);
  const release = () => {
    const warning = lock.release();
    if (warning) console.warn("[dsh-purge] tuning lock:", warning);
  };
  let result;
  try {
    result = action(file, path.dirname(dir), lock);
  } finally {
    if (!(result instanceof Promise)) release();
  }
  return result instanceof Promise ? result.finally(release) : result;
}

const writeSettings = atomicFiles(fs).atomicWriteSync;

export function readThinkingEffort(dshHome) {
  try { return desktopEffort(dshHome || findDshHome()).value; }
  catch { return null; } // Optional in the cross-platform CLI diagnostic.
}

export function offStartState(home, tuning, options) {
  try {
    const {value, key} = desktopEffort(home, options);
    const saved = tuning.offStartRestore;
    return {
      thinkingEffort:value,
      offStartRetry:value === "off" && tuning.refusalRetry === true && (saved === undefined || saved?.key === key),
    };
  } catch (err) {
    return {thinkingEffort:null, offStartRetry:false, offStartUnavailable:err.message};
  }
}

function localTuning(home) {
   if (!home) throw Error("Could not locate the DSH data directory");
  const root = fs.realpathSync(home);
  return assertNoLinkedDescendants(root, tuningPath(root));
}

function settingChange(root, file, current, baseline, lock) {
  return {file, target:file, current, baseline, mode:0o600, check(expected = current) {
    lock.check();
    assertNoLinkedDescendants(root, file);
    if (fs.readFileSync(file, "utf8") !== expected) throw Error("Desktop configuration was modified by another program; state kept. " + file);
  }};
}

function effortChange(current, value, lock, quote = current.quote || (value === "off" ? '"' : "")) {
  const {root, file, text, start, end} = current;
  const after = value === current.value ? text : text.slice(0,start) + quote + value + quote + text.slice(end);
  return settingChange(root, file, text, after, lock);
}

function editEffort(current, value, lock, finish, quote) {
  const {file, value:previous} = current;
  const {current:text, baseline:after, check} = effortChange(current,value,lock,quote);
  const replace = (from, to) => writeSettings(file, to, "utf8", {durable:true, beforeRename:()=>check(from)});
  if (after !== text) replace(text, after);
  try {
    check(after);
    const tuning = finish?.(()=>check(after));
    return {file, previous, reasoningEffort:value, tuning};
  } catch (error) {
    if (after !== text) {
      try { replace(after, text); check(text); }
      catch (cause) { throw Error(error.message + ". Desktop default was not rolled back; check cordis.patch.yml. " + cause.message, {cause:error}); }
    }
    throw error;
  }
}

export function writeThinkingEffort(mode, dshHome, options) {
  const value = String(mode || "").toLowerCase();
  if (!efforts.includes(value)) throw Error("Unsupported reasoning level");
  return withTuningLock(dshHome, (_, home, lock) => editEffort(desktopEffort(home, options), value, lock));
}

function priorEffort(current, saved) {
  if (current.value !== "off" || saved?.key !== current.key || !efforts.includes(saved.previous)) return;
  return {key:current.key, previous:saved.previous, quote:["", "'", '"'].includes(saved.quote) ? saved.quote : current.quote};
}

// Include only the default this instance actually changed. The existing preset
// transaction checks both snapshots and rolls them back if the editor rejects.
export function restorePresetDefault(home, options, commit) {
  if (!home || !readTuning(home).offStartRestore?.key) return commit([]);
  const file = localTuning(home);
  return withTuningLock(home, (_, dir, lock) => {
    const raw = fs.readFileSync(file, "utf8");
    const tuning = JSON.parse(raw.replace(/^\uFEFF/, ""));
    const current = desktopEffort(dir, options);
    const saved = priorEffort(current, tuning.offStartRestore);
    if (!saved) return commit([]);
    const profile = effortChange(current, saved.previous, lock, saved.quote);
    tuning.offStartRestore = null;
    const settings = settingChange(current.root, file, raw, JSON.stringify(tuning,null,2), lock);
    return profile.current === profile.baseline ? commit([settings]) : commit([profile, settings], true);
  });
}

export function setOffStartRetry(enable, dshHome, options) {
  localTuning(dshHome);
  return withTuningLock(dshHome, (file, home, lock) => {
    const current = desktopEffort(home, options);
    const revision = fileRevision(file);
    const tuning = readTuning(home);
    // Old versions did not record a previous value. Never infer Max from Off.
    const restore = priorEffort(current, tuning.offStartRestore) ||
      {key:current.key, previous:current.value, quote:current.quote};
    const value = enable ? "off" : restore.previous;
    const patch = enable
      ? {offStartRestore:restore, refusalRetry:true, refusalRetryEffort:""}
      : {offStartRestore:null};
    return editEffort(current, value, lock, check => saveTuning(file, patch, home, () => {
      check();
      localTuning(home);
      if (fileRevision(file) !== revision) throw Error("Plugin settings were modified by another program; new settings were not overwritten.");
    }), enable ? undefined : restore.quote);
  });
}

function saveTuning(file, patch, dshHome, beforeRename) {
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
  writeSettings(target, JSON.stringify(next, null, 2), "utf8", { mode: 0o600, durable: true, beforeRename });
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
