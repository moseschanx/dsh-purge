import { supervisedCoreId } from "./web-restart-guard.mjs?supervisor=702";

// Read-only evidence for the status page. This never treats a disk stamp alone
// as proof that the running Host loaded those bytes.

export function processStartedAt(now = Date.now(), uptimeSeconds = process.uptime()) {
  return new Date(Math.round(now - Number(uptimeSeconds || 0) * 1000)).toISOString();
}

 /** The startup check record is valid only within the same process, same version, and a two-second window. */
export function sameObservedProcess(stamp, { version = "", pid = process.pid, startedAt = processStartedAt() } = {}) {
  if (!stamp || stamp.pid !== pid || stamp.version !== version || !stamp.process_started_at) return false;
  // A supervised dsh-ohos core restarts inside the same process. Only two
  // positively identified workers can clear a same-process pending stamp.
  const currentCore = supervisedCoreId();
  const priorCore = Number.isSafeInteger(stamp.core_thread_id) && stamp.core_thread_id > 0 ? stamp.core_thread_id : undefined;
  if (currentCore && priorCore && currentCore !== priorCore) return false;
  if (stamp.phase === "boot-verified" && priorCore !== currentCore) return false;
  const recorded = Date.parse(stamp.process_started_at);
  const current = Date.parse(startedAt);
  return Number.isFinite(recorded) && Number.isFinite(current) && Math.abs(recorded - current) <= 2000;
}

 /** When this run has changes or this process still has a pending-restart record, prompt for a full exit. */
export function manualApplyNeedsFullQuit({ shouldRestart = false, prior = null, pid = process.pid, startedAt = processStartedAt() } = {}) {
  return Boolean(shouldRestart || (prior?.phase === "pending-reload" &&
    sameObservedProcess(prior, { version: prior.version, pid, startedAt })));
}

 /** With no changes, renew only the confirmable version and keep the existing pending-restart evidence. */
export function manualApplyStampPhase({
  shouldRestart = false,
  prior = null,
  version = "",
  runningVersion = "",
  installedVersion = "",
  pid = process.pid,
  startedAt = processStartedAt(),
} = {}) {
  if (shouldRestart) return "pending-reload";
  // Never discard a same-process restart requirement, even across plugin versions.
  if (manualApplyNeedsFullQuit({ prior, pid, startedAt })) return null;
  // A stale loaded module or an unreadable profile cannot attest to a new stamp.
  if (!version || version !== runningVersion || version !== installedVersion) return null;
  if (prior?.phase === "boot-verified" && sameObservedProcess(prior, { version, pid, startedAt })) {
    return "boot-verified";
  }
  if (prior?.version && prior.version !== version) return "stamp-renewed";
  return null;
}

/**
 * @param {object} input
 * @param {object|null} input.stamp applied.json fields
 * @param {string} input.loadedVersion version of the plugin module in this process
 * @param {object|null} input.probe current probe.json (with optional echoed_at)
 * @param {number} [input.pid]
 * @param {string} [input.startedAt]
 */
export function buildRuntimeEvidence({ stamp = null, loadedVersion = "", probe = null, pid = process.pid, startedAt = processStartedAt() } = {}) {
  const loaded = { version: String(loadedVersion || ""), pid: Number(pid) || 0, started_at: startedAt };
  const applied = stamp ? {
    version: String(stamp.version || ""),
    sha: String(stamp.sha || ""),
    at: String(stamp.at || ""),
    phase: String(stamp.phase || "legacy"),
    pid: Number(stamp.pid) || 0,
    ...(Number.isSafeInteger(stamp.core_thread_id) && stamp.core_thread_id > 0 ? { core_thread_id: stamp.core_thread_id } : {}),
    process_started_at: String(stamp.process_started_at || ""),
  } : null;
  let hostPatches = "not_applied";
   let note = "No application record found yet.";
  const sameProcess = Boolean(applied && sameObservedProcess(applied, { version: loaded.version, pid: loaded.pid, startedAt }));
  if (applied) {
    // Hot-reloading the plugin cannot reload the host files it just wrote.
    if (manualApplyNeedsFullQuit({ prior: applied, pid: loaded.pid, startedAt })) {
      hostPatches = "pending_reload";
      note = applied.core_thread_id && supervisedCoreId()
        ? "The patch written by the current core still awaits a restart. Restart the core once the session is idle, then check the loaded state."
        : "Patches written by this process still await a restart. Fully quit and reopen the current host, then check.";
    } else if (!loaded.version || applied.version !== loaded.version) {
      hostPatches = "version_mismatch";
       note = `The on-disk application record is ${applied.version || "unknown"} while the loaded version is ${loaded.version || "unknown"}; this cannot be treated as loaded.`;
    } else if (applied.phase === "stamp-renewed") {
      hostPatches = "stamp_renewed";
       note = "The last application needed no host file changes and updated the version record. It is not yet confirmed that the current process loaded the patches.";
    } else if (applied.phase === "boot-verified" && sameProcess) {
      hostPatches = "loaded_observed";
       note = "Before modifying the host, this startup verified that the patches matched the installation, then recorded that evidence.";
    } else if (applied.phase === "boot-verified") {
      hostPatches = "stale_record";
      note = "This is a previous startup record; the current host has not re-verified it and cannot show it as loaded by this run.";
    } else if (applied.phase === "pending-reload") {
      hostPatches = "unconfirmed_after_reload";
      note = "Disk already has an apply record; this startup has not verified loading; check the patch self-check.";
    } else {
      hostPatches = "legacy_unverified";
       note = "The old application record has no phase/process evidence; it only proves that something was written to disk. A full reopen and applying again will generate checkable startup evidence.";
    }
  }
  let probeState = "none";
   let probeNote = "There is no active probe; click the probe and then confirm in a new reply that the nonce echoes back unchanged.";
  if (probe?.nonce) {
    if (probe.echoed_at) {
      probeState = "echoed";
       probeNote = "This probe was observed echoing back unchanged in a model reply; that proves the injection reached the model, but not that the model will obey.";
    } else {
      probeState = "waiting";
       probeNote = "The probe has been generated; no unchanged echo in a model reply has been observed yet.";
    }
  }
  return {
    loaded,
    applied,
    host_patches: { state: hostPatches, note },
    probe: {
      state: probeState,
      active: Boolean(probe?.nonce),
      at: probe?.at ? new Date(Number(probe.at)).toISOString() : "",
      echoed_at: probe?.echoed_at || "",
      echo_pid: Number(probe?.echo_pid) || 0,
      note: probeNote,
    },
  };
}
