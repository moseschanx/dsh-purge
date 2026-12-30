import { activeProfileDir, hostWriteError } from "./runtime-drift.mjs";
import { profileRuntimeOnly } from "./profile-scope.mjs?scope=664";
import { pauseState } from "./pause-state.mjs";
import {requireRuntime} from "./windows-runtime-check.mjs";
import { confirmWindowsAsarHandoff } from "./windows-asar-handoff.js?ack=657";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./core.js";
import { cliRepairBlocksApply } from "./apply-gate.js";
import { operationErrors } from "./restore-host.mjs";
import { hostLayoutEvidence } from "./host-layout.js";
import { supervisedCoreId } from "./web-restart-guard.mjs?supervisor=702";
import { processStartedAt, sameObservedProcess } from "./runtime-evidence.js";
import { atomicWriteSync } from "./atomic-files.js";

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

export function pluginVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "package.json"), "utf8"));
    return String(pkg.version || "");
  } catch {
    return "";
  }
}

function installedRevPath(home = core.findDshHome()) {
  return path.join(home, "dsh-purge", "installed-rev");
}

function installedRev(home) {
  try {
    return fs.readFileSync(installedRevPath(home), "utf8").trim();
  } catch {
    return "";
  }
}

function appliedStampPath(home = core.findDshHome()) {
  return path.join(home, "dsh-purge", "applied.json");
}

function settleGuardPath() {
  return path.join(core.findDshHome(), "dsh-purge", "settle-restart.guard");
}

export function readAppliedStamp(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(appliedStampPath(home), "utf8"));
    return {
      version: String(raw.version || ""),
      sha: String(raw.sha || ""),
      ...(raw.at ? { at: String(raw.at) } : {}),
      ...(raw.phase ? { phase: String(raw.phase) } : {}),
      ...(Number.isInteger(raw.pid) ? { pid: raw.pid } : {}),
      ...(Number.isSafeInteger(raw.core_thread_id) && raw.core_thread_id > 0 ? { core_thread_id: raw.core_thread_id } : {}),
      ...(raw.process_started_at ? { process_started_at: String(raw.process_started_at) } : {}),
    };
  } catch {
    return null;
  }
}

function sameRev(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
   // Only git shas may use a short prefix; apply:<version> placeholders must match as a whole string.
  const isSha = /^[0-9a-f]{7,40}$/i.test(a) && /^[0-9a-f]{7,40}$/i.test(b);
  if (!isSha) return false;
  return a.startsWith(b) || b.startsWith(a);
}

function isApplyPlaceholder(sha) {
  const text = String(sha || "");
  return text.startsWith("apply:") || text === "applied";
}

function applyPlaceholderVersion(sha) {
  const m = String(sha || "").trim().match(/^apply:(.+)$/);
  return m ? m[1] : "";
}

 /** Manual apply may not have written installed-rev; an empty sha makes settle always consider itself unaligned and restart forever. */
export function resolveApplySha(explicit, current = installedRev(), version = pluginVersion()) {
  const wanted = String(explicit ?? "").trim() || current;
  if (wanted && !(version && applyPlaceholderVersion(wanted))) return wanted;
  return version ? `apply:${version}` : "applied";
}

function writeInstalledRev(sha, home) {
  const value = String(sha || "").trim();
  if (!value) return;
  atomicWriteSync(installedRevPath(home), `${value}\n`);
}

function writeAppliedStamp(sha, phase, home, version) {
  atomicWriteSync(appliedStampPath(home), `${JSON.stringify({
    version,
    sha: String(sha || "").trim(),
    at: new Date().toISOString(),
    phase: ["boot-verified", "pending-reload", "stamp-renewed"].includes(phase) ? phase : "pending-reload",
    pid: process.pid,
    process_started_at: processStartedAt(),
    core_thread_id: supervisedCoreId(),
  }, null, 2)}\n`, "utf8");
}

 /** When the current plugin version matches the version the patches were last written for, startup does not need to revert and reapply. */
export function stampMatches(stamp, version, rev) {
  if (!stamp || !stamp.version || stamp.version !== version) return false;
   // An empty sha means the stamp is incomplete (an empty string was once written by mistake) and cannot be treated as aligned (#56).
  if (!stamp.sha) return false;
  const current = String(rev || "").trim();
  if (!current) return true;
   // When a manual-apply placeholder stamp coexists with a later git rev, trust only version to avoid another futile restart.
  if (isApplyPlaceholder(stamp.sha) || isApplyPlaceholder(current)) return true;
  if (!sameRev(current, stamp.sha)) return false;
  return true;
}

/**
  * The stamp matches, but if the host was pushed back to sealed by an official update or the scrub marker is gone, it still counts as unaligned (#57).
  * Not finding the plugin root (early web startup, pure CLI) does not mean the patches are lost; otherwise it would loop reapply+restart forever (#59).
 */
export function hostStillHasAppliedPatches() {
  try {
    if (core.desktopAsarStillSealed()) return false;
  } catch {
     /* non-desktop surface */
  }
  try {
    const aiBase = core.findAiBase();
    if (!aiBase) return true;
    return core.hostCleanMarkersPresent(aiBase);
  } catch {
    return true;
  }
}

 /** An empty sha may be stamped in place only when "not sealed and not explicitly missing the marker". */
export function canHealEmptyStamp({ sealed = false, hasAiBase = false, markersPresent = false } = {}) {
  if (sealed) return false;
  if (hasAiBase && !markersPresent) return false;
  return true;
}

export function patchesMatchInstall() {
  if (!stampMatches(readAppliedStamp(), pluginVersion(), installedRev())) return false;
  return hostStillHasAppliedPatches();
}

 /** The full patch status must be applied/inactive for every entry; unknown or bad states cannot count as verified. */
export function allPatchesReady(status, patches = core.ALL_PATCHES) {
  if (!status || typeof status !== "object" || !Array.isArray(patches) || patches.length === 0) return false;
  return patches.every((patch) => core.patchStatusReady(status[patch.id], patch));
}

 /** Read and actually check every patch; a read failure, an unlocated host, partial/drift/unknown all do not count as passing. */
export async function hostPatchesFullyReady() {
  try {
    const aiBase = core.findAiBase();
    if (!aiBase) return false;
    return allPatchesReady(await core.patchStatus(aiBase), core.ALL_PATCHES);
  } catch {
    return false;
  }
}

 /** Keep the old export so callers can tell "whether anything is still pending"; it cannot be used alone as startup evidence. */
export async function hostPatchesStillPending() {
  try {
    const aiBase = core.findAiBase();
    if (!aiBase) return false;
    const status = await core.patchStatus(aiBase);
    return Object.values(status).some((row) => row === "pending");
  } catch {
    return false;
  }
}

 /** Even if the fast path passes, do the full check; only when every patch is applied/inactive does it match the installation. */
export async function patchesMatchInstallStrict() {
  if (!patchesMatchInstall()) return false;
  return hostPatchesFullyReady();
}

/**
  * The host still has an active scrub, only the version stamp is old. Startup must not revertAll because of that,
  * otherwise after the user clicks Apply and restarts, the page returns to "needs scrubbing again".
 */
export async function hostCleanEnoughToKeep() {
  let aiBase = "";
  try {
    aiBase = core.findAiBase() || "";
  } catch {
    return false;
  }
  if (!aiBase || !core.hostCleanMarkersPresent(aiBase)) return false;
  return hostPatchesFullyReady();
}

 /** There is an applied stamp but the host is back on a sealed asar / the scrub marker is gone: the panel says "patches lost" (#57). Not finding the root does not count as lost. */
export function patchesLostAfterHostReset(home, target, surface) {
  const stamp = readAppliedStamp(home);
  if (!stamp?.version || !stamp?.sha) return false;
  try {
    if (core.desktopAsarStillSealed({surface})) return true;
  } catch {
     /* non-desktop surface */
  }
  try {
    const aiBase = target ?? core.findAiBase();
    if (aiBase && !core.hostCleanMarkersPresent(aiBase)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

 /** After a successful manual "Apply", stamp it too, otherwise after a restart settle thinks the patches are unaligned and asks for another restart. */
export function markPatchesApplied(sha, { phase = "pending-reload", home = core.findDshHome(), version = pluginVersion() } = {}) {
  const current = installedRev(home);
   // Reuse the git rev written by the existing update channel if there is one; otherwise use the resolve result (including the apply:version placeholder).
  const finalSha = current && !isApplyPlaceholder(current) ? current : resolveApplySha(sha, current, version);
  if (current !== finalSha) writeInstalledRev(finalSha, home);
  writeAppliedStamp(finalSha, phase, home, version);
  return finalSha;
}

/**
  * #59/#60: an empty sha or a missing installed-rev makes settle reapply+restart on every startup.
  * When the versions are already aligned, write a non-empty stamp / seed rev first to break the self-restart loop; actually missing patches are reapplied by later logic.
 */
export function healEmptyAppliedStamp() {
  const stamp = readAppliedStamp();
  const version = pluginVersion();
  if (!stamp || stamp.version !== version) return false;
  if (stamp.sha) {
    if (!installedRev()) writeInstalledRev(stamp.sha);
    return false;
  }
  let sealed = false;
  try { sealed = core.desktopAsarStillSealed(); } catch { /* ignore */ }
  let hasAiBase = false;
  let markersPresent = false;
  try {
    const aiBase = core.findAiBase();
    hasAiBase = Boolean(aiBase);
    markersPresent = Boolean(aiBase && core.hostCleanMarkersPresent(aiBase));
  } catch {
     /* root not located yet */
  }
   // Sealed, or clearly no scrub marker was applied: cannot stamp it as aligned, otherwise #57 would stop self-healing.
  if (!canHealEmptyStamp({ sealed, hasAiBase, markersPresent })) return false;
   // Here the disk marker alone cannot prove the full patch set was checked, so startup evidence must not be written.
  markPatchesApplied(undefined, { phase: "pending-reload" });
  return true;
}

 /** If there is no installed-rev after installation, write a placeholder first (common for tarball / manual apply). */
export function ensureInstalledRevSeed() {
  const current = installedRev();
  if (current) {
     // When installed-rev exists, do not unilaterally raise apply:<old version> to the current plugin version:
     // applied.json is written only by markPatchesApplied; raising rev alone would make the two stamps diverge forever
     // (when upgrading to a new version without clicking "Apply", that is rev=new version / stamp=old version).
    return current;
  }
  const stamp = readAppliedStamp();
  if (stamp?.sha) {
    writeInstalledRev(stamp.sha);
    return stamp.sha;
  }
  const sha = resolveApplySha();
  writeInstalledRev(sha);
  return sha;
}

 /** If settle just restarted, cool down to prevent "reapply→restart→reapply again" becoming an infinite loop. */
export function shouldSkipSettleRestart(windowMs = 180000) {
  try {
    const raw = JSON.parse(fs.readFileSync(settleGuardPath(), "utf8"));
    if (String(raw.version || "") !== pluginVersion()) return false;
    const at = Date.parse(String(raw.at || "")) || 0;
    return at > 0 && Date.now() - at < windowMs;
  } catch {
    return false;
  }
}

export function markSettleRestart() {
  const fp = settleGuardPath();
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, `${JSON.stringify({
    version: pluginVersion(),
    at: new Date().toISOString(),
  }, null, 2)}\n`, "utf8");
}

// On Windows, disk state alone cannot identify which Desktop actually loaded.
// A same-process hot reload is not a new startup, on any host.
export function verifyBoot({strict, desktop}) {
  const stamp = readAppliedStamp();
  if ((stamp?.phase === "pending-reload" || stamp?.phase === "stamp-renewed") &&
      sameObservedProcess(stamp, {version:stamp.version})) return false;
  if (process.platform === "openharmony" && !strict) return false;
  if (desktop && process.platform === "win32") {
    if (!strict) return false;
    const layout = hostLayoutEvidence(core.findAiBase());
    if (layout.state !== "unpacked_entry" || layout.process.matches_target !== true ||
        layout.disk.archive_exists !== false || !layout.disk.unpacked_exists) return false;
  }
  markPatchesApplied(undefined, { phase:"boot-verified" });
  return true;
}

// One target, one extraction and one completion decision for every Desktop
// entry point. Only the caller that created a replacement owns its recovery.
export async function applySelectedHost(state, {
  ctx, upgrade = false, preserveClientBundles = false, preservePersonalPresets = false,
  beforeApply, scheduleSwap = ["win32","darwin"].includes(process.platform),
} = {}) {
  const drift = hostWriteError(ctx, state.dsh_home);
  if (drift) throw drift;
  const located = await core.resolveOfficialAiBase(state.ai_base, { forApply:true, upgrade, exe:state.desktop_exe });
  const {aiBase, handoff, extracted} = located;
  if (!aiBase) throw Error(core.missingAiBaseMessage());
  const restore = () => extracted && handoff.prev ? core.restoreSealedExtract(handoff.appDir, handoff.prev) : false;
  let committed = false;
  try {
    const changed = hostWriteError(ctx, state.dsh_home);
    if (changed) throw changed;
    const cliRepair = handoff?.cliRepair ?? (located.exe ? core.repairOfficialCliAfterUnpack(located.exe) : null);
    if (cliRepairBlocksApply({handoff, sealed:Boolean(handoff), cliRepair}) ||
        (process.platform === "win32" && cliRepair?.symlink?.ok === false)) {
      const reason = cliRepair?.error || cliRepair?.symlink?.error || cliRepair?.reason || "CLI runtime";
      throw Object.assign(Error("Desktop CLI runtime repair failed; original archive retained. " + reason), {cliRepair});
    }
    const scrubbed = state.surface === "desktop" ? core.sanitizeDesktopCommandRuntimes(aiBase) : [];
    if (beforeApply) await beforeApply({aiBase, extracted});
    const multi = await core.applyPatchesAllHosts(core.ALL_PATCHES, {
      resolvedAiBase:aiBase, preserveClientBundles, preservePersonalPresets, forApply:true,
    });
    const shim = await core.patchAllShims();
    const summary = core.summarizeApplyReport(multi.report);
    const flash = multi.hosts[0]?.flash;
    const hostWritten = core.allPatchHostsWritten(multi.hosts);
    const hookDenyRestoreFailed = multi.hookDenyRestoreFailed.length > 0;
    const errors = operationErrors({shim, scrubbed});
     if (!hostWritten) errors.push("Host file write was not confirmed complete");
     if (hookDenyRestoreFailed) errors.push("Host hook restore did not complete");
     if (!flash?.ok) errors.push("Desktop command entry write did not complete");
    for (const row of flash?.liangshenDetails?.files || []) if (row.error) errors.push(row.file + " " + row.error);
    const complete = !errors.length && !summary.failed.length;
    const result = {multi, shim, flash, summary, complete, hostWritten, hookDenyRestoreFailed,
      errors, scrubbed, cliRepair, handoff, extracted};
    if (!complete) {
      if (handoff && scheduleSwap) errors.push("Required step not completed; handoff not scheduled.");
      committed = true; // a failed restore must never be attempted a second time
      return {...result, restored:restore()};
    }
    let swap = handoff && scheduleSwap ? core.scheduleSealedDesktopRestart(handoff) : null;
    // A live helper may already be moving the archive. Never roll the tree
    // back underneath it, even if recording the receipt fails.
    committed = true;
    if (swap && process.platform === "win32") {
      try { swap = await confirmWindowsAsarHandoff(handoff, swap); }
      catch (error) {
        errors.push("Host files written, but the handoff is not complete. " + error.message);
        return {...result, complete:false};
      }
    }
    if (handoff?.archive) core.writeUnpackedAsarStamp(handoff.archive);
    return {...result, swap};
  } catch (error) {
    if (!committed) {
      try { restore(); }
       catch (failure) { throw Error(error.message + "; failed to restore the previous unpacked directory " + failure.message, {cause:error}); }
    }
    throw error;
  }
}

/**
  * Restore the host files from the backup first, then rewrite them with the patches from this plugin copy.
  * The lower version carries its own patch list, the higher version its own; whichever version you roll back to, apply that version's patches.
 */
export async function reapplyInstalled(options = {}) {
  if (pauseState(options.ctx).paused) return { ok:true, skipped:"paused" };
  try {
    const profile = activeProfileDir(options.ctx);
    const home = core.findDshHome();
    if (profileRuntimeOnly(home, {profile})) return {ok:true, skipped:"preset-allowlist"};
    const drift = hostWriteError(options.ctx, home);
    if (drift) throw drift;
  } catch (error) {
    return {ok:false, error:error.message};
  }
  core.applyRuntimeEnv();
  const preserveClientBundles = options.preserveClientBundles !== false;
  let revertedCount = 0;
  let result;
  try {
    const state = await core.gatherState();
    requireRuntime(state);
    result = await applySelectedHost(state, {
      ctx:options.ctx, upgrade:options.upgrade === true, preserveClientBundles,
      scheduleSwap:options.scheduleSwap !== false,
      async beforeApply({aiBase, extracted}) {
        if (extracted) return;
        const reverted = await core.revertAll(aiBase, { preserveClientBundles, refreshForUpgrade:true });
        if (reverted.errors.length) throw Error("Host rollback failed: " + reverted.errors.join("\n"));
        revertedCount = reverted.reverted.length;
        await core.revertAllShims();
      },
    });
  } catch (e) {
    return {ok:false, error:String(e?.message || e)};
  }
  const {complete:clean, summary, flash, errors, restored, swap} = result;
   const incomplete = ["The scrub did not complete", ...errors, restored && "The previous unpacked directory was put back"].filter(Boolean).join(", ");
  if (clean) {
    markPatchesApplied(installedRev() || undefined);
    try {
      const seed = core.seedPromptInjectAtBoot(core.findDshHome());
      if (seed && seed.action === "error") {
        console.warn("[dsh-purge] seed prompt-inject failed:", seed.reason);
      }
    } catch (e) {
      console.warn("[dsh-purge] seed prompt-inject exception:", String(e && e.message ? e.message : e));
    }
  }
  const renamed = Boolean(swap?.renamed);
  const pending = Boolean(swap && !renamed && swap.handoff?.phase !== "already_unsealed");
   // Only when app.asar was really moved away is the current process still on the old package and needs one more reopen.
   // When the official side is already running in resources/app, do not pop "restart needed" merely because of ELECTRON_RUN_AS_NODE,
   // otherwise every time the panel is opened it would ask for another restart.
  return {
    ok: clean, restored,
    error: clean ? "" : incomplete,
    version: pluginVersion(),
    reverted: revertedCount,
    applied: summary.applied || 0,
    failed: summary.failed.length,
    renamed,
    needsFullQuit: renamed || pending,
    cmdFlashOk: flash.ok === true,
  };
}
