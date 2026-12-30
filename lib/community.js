import {assertNoLinkedDescendants} from "./path-boundary.js";
import {diskFs} from "./extract-asar.js";
import { removeTreeNoFollowSync } from "./remove-tree.js";
import { downloadArchive, mirrorPrefix, releaseHosts, checksumRedirect, parseReleaseChecksums } from './update-download.js';
import fs from "node:fs";
import { acquireMaintenanceLock } from "./maintenance-lock.js";
import { atomicFiles } from "./atomic-files.js";
const writeAtomic = atomicFiles(fs).atomicWriteSync;
import { migrateReferences, installedYaml, readProfilePatch, aliasRollbackReferences } from "./market-migration.js";
import { requestUpdate } from "./update-http.js";
import { desktopPnpmFiles, withDesktopPnpm } from "./desktop-pnpm.js";
import { resolveProfile, resolveDshCli, normalizeHostBase, desktopResourcesForHost } from "./instance.js";
import { cliManifestEvidence, desktopIdentity, desktopVersionConflict, sealedHostEvidence } from "./desktop-identity.js";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { installWithRegistryRecovery } from "./install-registry.js";
import { packRestoredPackage, verifyInstalledPackage, verifyInstalledPackageOhos, checkpointOpenHarmony, checkpointProfile } from "./rollback-transaction.js?ohos=702";
const exec = promisify(execFile);
export const REPOSITORY = "kingcharleslzy-ai/dsh-purge";
export const PACKAGE = "dsh-purge-community";
export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const PURGE_PACKAGES = ["dsh-purge", "dsh-purge-panel", PACKAGE];

export function readJSON(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
export function atomic(file, value) {
  writeAtomic(file, value, "utf8", { exactMode: 0o600, directoryMode: 0o700, durable: true });
}
const hash = (data) => createHash("sha256").update(data).digest("hex");
function treeBytes(root) {
  let total = 0;
  const walk = (dir) => {
    try { if (fs.lstatSync(dir).isSymbolicLink()) return; } catch { return; }
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fp = path.join(dir, entry.name);
      try {
        const stat = fs.lstatSync(fp);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) walk(fp);
        else if (stat.isFile()) total += stat.size;
      } catch { /* Ignore concurrent deletions. */ }
    }
  };
  walk(root);
  return total;
}

/**
 * Host versions verified against every patch anchor.
 * Each new entry needs a regression test against the original host source
 * in test/patch-anchors. A successful run on this machine alone is insufficient.
 */
// Check all anchors in ALL_PATCHES against the original host source first (patchDrift => drifted 0).
// 0.2.2-rc.3 — Official 2026-11-13 desktop build. Of 86 patches, 74 applied with zero drift.
// Only the #13 SandboxEscalationError anchor needed updating. Preset registration and the tool catalog passed with the real Loader.
// 0.2.2-rc.2 — Official 2026-11-11 desktop build. Of 86 patches, 74 applied with zero drift. Self-check passed.
// The Purge gate, runtime probe and rc.2 compaction fallback anchor passed on macOS. Windows patches were not retested.
// 0.2.1-rc.5 — Official nightly build from 2026-10-29. All 82 patches had zero drift. The five desktop shell
// patches (#45/#46/#82/#83/#84) also matched under Resources/app. Users still need to run a self-check after updating.
// 0.3.0-rc.1: official macOS arm64 and Windows x64 archives, isolated apply,
// repeat apply and rollback. This is a patch layout check, not a live restart.
export const QUALIFIED_HOST_VERSIONS = Object.freeze(["0.3.0-rc.1", "0.2.2-rc.3", "0.2.2-rc.2", "0.2.2-rc.1", "0.2.1-rc.1", "0.2.1-rc.2", "0.2.1-rc.3", "0.2.1-rc.5"]);
// Newer builds need platform or Web layout evidence too. A version range alone
// never certifies a release, and an absent release record stays unverified.
const hostReleases = readJSON(path.join(ROOT, "package.json"))?.dsh?.compatibility?.dshReleases;

function readVersion(reader, aiBase, pkg) {
  try {
    return JSON.parse(
      reader.readFileSync(path.join(aiBase, pkg, "package.json"), "utf8"),
    ).version;
  } catch {
    return "";
  }
}

// A Web workspace owns its node_modules/@deepseek-ai. Only use that direct
// owner if the sibling package is absent, never over a broken npm install.
function cliEvidence(aiBase, reader, resources) {
  if (!aiBase) return {};
  const sibling = path.join(aiBase, "dsh");
  const modules = path.dirname(aiBase);
  const read = root => {
    const pkg = JSON.parse(reader.readFileSync(path.join(root, "package.json"), "utf8"));
    return cliManifestEvidence(pkg);
  };
  try {
    try { return read(sibling); }
    catch (error) {
      if (error.code !== "ENOENT" || path.basename(aiBase) !== "@deepseek-ai"
        || path.basename(modules) !== "node_modules") throw error;
      if (reader.lstatSync?.(sibling, { throwIfNoEntry: false })) return { error: "Incomplete sibling dsh package" };
      if (resources) return {};
      return read(path.dirname(modules));
    }
  } catch (error) {
    return { error: error instanceof SyntaxError ? "Invalid package.json" : error.code || "Read failed" };
  }
}

/** Identify the host family from package evidence alone. An empty string means the path is outside desktop resources. */
export function hostFamilyOf(aiBase) {
  const resources = desktopResourcesForHost(aiBase);
  if (!resources) return "";
  try {
    return (desktopIdentity(resources) || {}).kind || "";
  } catch {
    return "";
  }
}

/**
 * Compatibility report. **Diagnostics only.**
 * Allow patch writes once the host is located and backed up. Report anchor drift
 * for each patch to avoid disabling patches across all versions.
 *
 * Keep the two checks separate when determining qualified status.
 * - kernel checks whether each component version passed the patch regression tests.
 * - family checks whether regression tests covered installation and archive replacement
 *   for this shell (official bundled-host / third-party NEXT / legacy community).
 * A tested kernel alone cannot qualify a third-party shell whose own code has never been tested.
 */
export function compatibility(aiBase, reader = fs) {
  aiBase = normalizeHostBase(aiBase, reader);
  const resources = desktopResourcesForHost(aiBase);
  let sealed = null;
  if (resources) {
    let unpacked = false;
    try { diskFs().lstatSync(path.join(resources, "app")); unpacked = true; }
    catch (error) { if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error; }
    if (!unpacked) sealed = sealedHostEvidence(resources);
  }
  const { version: cliVersion, error: cliError } = sealed
    ? { version: sealed.cliVersion, error: sealed.cliError } : cliEvidence(aiBase, reader, resources);
  const version = sealed?.version || readVersion(reader, aiBase, "dsh-agent-loop");
  const promptVersion = sealed?.promptVersion || readVersion(reader, aiBase, "dsh-system-prompt");
  const family = hostFamilyOf(aiBase);
  const desktopVersion = family === "bundled-host"
    ? (sealed ? sealed.desktopVersion : readVersion(reader, aiBase, "dsh-desktop-host")) : "";
  const conflict = desktopVersionConflict(desktopVersion, version, promptVersion, cliVersion);
  const invalidCli = family === "bundled-host" && !!cliError;
  const mixed = !!conflict || (!!version && !!promptVersion && version !== promptVersion);
  let layout = false;
  try {
    layout = !!aiBase
      && reader.statSync(
        path.join(aiBase, "dsh-agent-instructions", "lib"),
      ).isDirectory();
  } catch {
    layout = false;
  }
  layout = layout || Boolean(sealed);
  // Include only desktop platforms where we checked signed archives and verified Apply and Restore.
  const testedRc = typeof version === "string" && hostReleases?.[version] === "compatible";
  const desktopRc = testedRc && family === "bundled-host"
    && ((process.platform === "win32" && process.arch === "x64")
      || (process.platform === "darwin" && process.arch === "arm64"));
  // Both Web layouts require the same CLI and component versions.
  const webRc = testedRc && !resources && layout && cliVersion === version;
  const kernelQualified = !mixed && !invalidCli
    && !!version
    && version === promptVersion
    && (QUALIFIED_HOST_VERSIONS.includes(version) || desktopRc || webRc);
  // NEXT is a separate family. Its installation remains unverified because we have yet to test each anchor in its shell.
  const familyQualified = family !== "next" && family !== "bundled-cli";
  const qualified = kernelQualified && familyQualified;
  // A missing host prevents writes. Component version mismatches are advisory.
  // Keep applying each relevant patch and rely on individual results and backups for recovery.
  const patchWritesAllowed = layout && !sealed;
  const runtimeSupported = !mixed && !invalidCli && !!version && !!promptVersion && version === promptVersion;
  return {
    cli_version: cliVersion || "unknown",
    host_version: version || "unknown",
    prompt_version: promptVersion || "unknown",
    runtime_supported: runtimeSupported,
    patch_writes_allowed: patchWritesAllowed,
    layout_found: layout,
    host_family: family || "unknown",
    kernel: {
      version: version || "unknown",
      prompt_version: promptVersion || "unknown",
      qualified: kernelQualified,
    },
    family_qualified: familyQualified,
    qualified,
    sealed_host: Boolean(sealed),
    ...(sealed ? {sealed_component_path:path.join(resources, "app.asar", sealed.relative)} : {}),
    level: mixed
      ? "mixed"
      : invalidCli ? "unverified"
      : sealed ? "sealed"
      : !layout
        ? "no-host"
        : qualified
          ? "qualified"
          : kernelQualified && !familyQualified
            ? "kernel-verified"
            : "unverified",
    message: conflict ? conflict + ". Repair DSH with the official installer of the same version first."
      : invalidCli ? `Desktop CLI component could not be verified (${cliError}). Check the @deepseek-ai/dsh package in the installation directory.`
      : sealed ? `Found the archived host${mixed ? ". Versions differ between" : " with"} agent-loop ${version || "missing or unknown"} and system-prompt ${promptVersion || "missing or unknown"}. The archive must be unpacked before writing. Installing the plugin does not confirm that host changes took effect.` : mixed
      ? "The agent-loop and system-prompt versions differ. Repair the DSH installation before applying patches."
      : !layout
        ? "DSH installation not found. Check the launch path and active profile in host diagnostics."
        : qualified
          ? `DSH ${version} passed regression tests for each patch anchor. You can apply now. A backup is created automatically before writing.`
          : kernelQualified && !familyQualified
            ? `The DSH ${version} core passed regression tests. Installation and archive replacement for ${family} remain unverified. You can still apply with an automatic backup. Check each diagnostic result.`
            : !version || !promptVersion
            ? "Host component versions are unverified. Check the individual agent-loop and system-prompt versions."
            : testedRc && !resources
            ? `${cliError ? "Could not verify the Web CLI version for DSH " + version + " (" + cliError + ")" : "Web CLI " + cliVersion + " does not match the DSH " + version + " components"}. Check @deepseek-ai/dsh in the launch directory.`
            : `DSH ${version} has not been tested. Apply creates a backup first. Check patch details afterward.`,
  };
}

/**
 * For legacy callers, reject writes if the host directory is unavailable.
 * Unknown versions and anchor drift appear in the status report without blocking writes.
 */
export function requirePatchCompatibility(aiBase, reader = fs) {
  const value = compatibility(aiBase, reader);
  if (!value.layout_found)
    throw Error(`Purge could not locate the host directory for writing. ${value.message}`);
  if (value.sealed_host) throw Error("The host is still in the read-only app.asar archive. Unpack the target installation first. Purge made no changes to the archive or any other installation.");
  // Report mixed versions and let callers display value.message.
  if (value.level === "mixed") console.warn(`[dsh-purge] ${value.message}`);
  return value;
}

/** Check individual anchors to see which patch patterns changed after a host upgrade. */
export async function diagnosePatches(aiBase, coreModule) {
  const core = coreModule || (await import("./core.js"));
  const status = await core.patchStatus(aiBase);
  return core.ALL_PATCHES.map((p) => ({
    id: p.id,
    name: p.name,
    layer: p.layer,
    optional: !!p.optional,
    status: status[p.id],
    keys: Array.isArray(p.file) ? p.file.slice() : [p.file],
  })).filter((row) => row.status !== "applied" && row.status !== "na");
}
/** Shared by maintenance and read-only diagnostics; never guess desktop. */
export function defaultProfile(home, options) {
  return resolveProfile(home, options).directory;
}
function copyTree(source, dest) {
  const st = fs.lstatSync(source);
  if (st.isSymbolicLink()) throw Error("Backup stopped because the source contains a symbolic link");
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(source))
      if (!["node_modules", ".git"].includes(name))
        copyTree(path.join(source, name), path.join(dest, name));
  } else if (st.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.copyFileSync(source, dest);
    fs.chmodSync(dest, 0o600);
  } else throw Error("Only regular files and directories can be backed up");
}
/**
 * Content-addressed deduplication stores files at or above DEDUPE_MIN once under base/objects/<sha256>.
 * Copy small files directly into each backup to avoid creating objects for a few hundred bytes.
 * Eight snapshots of the same client.js share a single copy.
 */
export const DEDUPE_MIN = 32 * 1024;

function copyTreeDedup(source, dest, objects, blobs, rel = "", beat = null) {
  // Check ownership during synchronous snapshot traversal too.
  beat?.();
  const st = fs.lstatSync(source);
  if (st.isSymbolicLink()) throw Error("Backup stopped because the source contains a symbolic link");
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(source))
      if (!["node_modules", ".git"].includes(name))
        copyTreeDedup(
          path.join(source, name),
          path.join(dest, name),
          objects,
          blobs,
          rel ? path.posix.join(rel, name) : name,
          beat,
        );
    return;
  }
  if (!st.isFile()) throw Error("Only regular files and directories can be backed up");
  const key = rel;
  if (st.size >= DEDUPE_MIN) {
    const data = fs.readFileSync(source);
    const sum = hash(data);
    const blob = path.join(objects, sum);
    if (!fs.existsSync(blob)) {
      fs.mkdirSync(objects, { recursive: true, mode: 0o700 });
      const tmp = blob + "." + randomBytes(4).toString("hex") + ".tmp";
      fs.writeFileSync(tmp, data, { mode: 0o600 });
      fs.renameSync(tmp, blob);
    }
    blobs[key] = sum;
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.copyFileSync(source, dest);
  fs.chmodSync(dest, 0o600);
}

/** Restore a backup subtree, fetching deduplicated objects by their rel prefix. */
function materializeTree(folder, relDir, dest, blobs, objects) {
  const abs = path.join(folder, relDir);
  if (fs.existsSync(abs)) copyTree(abs, dest);
  const prefix = relDir.split(path.sep).join(path.posix.sep) + "/";
  for (const [rel, sum] of Object.entries(blobs || {})) {
    if (!rel.startsWith(prefix)) continue;
    const target = path.join(dest, rel.slice(prefix.length));
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(objects, sum), target);
    fs.chmodSync(target, 0o600);
  }
}

function blobsIn(manifest) {
  return manifest && manifest.blobs ? manifest.blobs : {};
}

function treeHashes(root, rel = "", out = {}, beat = null) {
  for (const name of fs.readdirSync(path.join(root, rel))) {
    beat?.();
    const key = path.posix.join(rel, name),
      p = path.join(root, key),
      st = fs.lstatSync(p);
    if (st.isSymbolicLink()) throw Error("The backup contains a symbolic link");
    if (st.isDirectory()) treeHashes(root, key, out, beat);
    else if (st.isFile()) out[key] = hash(fs.readFileSync(p));
  }
  return out;
}
function validId(id) {
  if (!/^[0-9TZa-f-]{15,80}$/.test(id || "")) throw Error("Invalid backup ID");
  return id;
}
export class Maintenance {
  constructor({
    home,
    profile,
    root = ROOT,
    aiBase = "",
    installer = installWithDsh,
    verifier = verifyInstalledPackage,
  } = {}) {
    if (process.platform === "openharmony" && installer === installWithDsh) {
      installer = installWithOpenHarmony;
      if (verifier === verifyInstalledPackage) verifier = verifyInstalledPackageOhos;
    }
    if (!home) throw Error("Could not determine the DSH data directory");
    try {
      this.home = fs.realpathSync(home);
    } catch {
      throw Error(`DSH data directory not found at ${home}`);
    }
    try {
      const selected = resolveProfile(this.home, { profile });
      this.profile = selected.directory;
      this.profileName = selected.name;
    } catch (e) {
      throw Error(`Could not locate the current profile (${e.message}). Set PURGE_PROFILE_DIR to specify it.`);
    }
    this.root = path.resolve(root);
    this.aiBase = aiBase;
    this.installer = installer;
    this.preflight = () => {
      if (installer !== installWithDsh) return;
      try {
        const runtime = resolveDshCli({aiBase:this.aiBase});
        desktopPnpmFiles(runtime, this.home);
        return runtime;
      } catch (cause) {
        // Before the checkpoint or any profile mutation. Never apply this
        // marker to an error after the transaction has started.
        throw Object.assign(Error("The preflight check for installation or rollback failed. The existing plugin is unchanged. " + cause.message, {cause}),
          {code:"DSH_CLI_PREFLIGHT"});
      }
    };
    this.verifier = verifier;
    this.base = path.join(this.home, "dsh-purge-community");
    this.backups = path.join(this.base, "backups");
    this.objects = path.join(this.base, "objects");
    // Synchronous file work and every post-await commit check ownership.
    this.beat = null;
  }
  async locked(fn) {
    fs.mkdirSync(this.base, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.base, 0o700);
    const guard = acquireMaintenanceLock(this.base);
    this.beat = guard.check;
    this.maintenanceCommitted = false;
    this.pnpmFallback = false;
    this.storeMigrated = false;
    this.runtimeWarnings = [];
    let result;
    const warn = error => {
      result.cleanup_warnings ??= [];
      result.cleanup_warnings.push(error);
      result.note = (result.note || '') + ` Maintenance cleanup did not finish (${error.stage}:${error.code}). Check the retained files before the next maintenance operation.`;
    };
    try {
      result = await fn();
      try { guard.check(); }
      catch(error) {
        if(!this.maintenanceCommitted) throw error;
        warn({stage:'post-commit-lock',code:error.code || 'LOCK_CHECK_FAILED'});
      }
      return result;
    } finally {
      this.beat = null;
      const warning=guard.release();
      if(warning && result && typeof result==='object') warn(warning);
    }
  }
  list() {
    if (!fs.existsSync(this.backups)) return [];
    return fs
      .readdirSync(this.backups)
      .flatMap((id) => {
        if (!/^[0-9TZa-f-]{15,80}$/.test(id)) return [];
        const m = readJSON(path.join(this.backups, id, "manifest.json"));
        return m?.complete
          ? [
              {
                id,
                created_at: m.created_at,
                reason: m.reason,
                host_version: m.host_version,
                plugins: m.plugins.map((p) => ({
                  name: p.name,
                  version: p.version,
                })),
              },
            ]
          : [];
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  backup(reason = "manual") {
    return this.locked(async () => {
      const saved = this.snapshot(reason);
      this.prune();
      return saved;
    });
  }
  pruneLocked(options) {
    return this.locked(() => this.prune(options));
  }
  /** Current backup disk usage for the panel and CLI. */
  usage() {
    const list = this.list();
    let bytes = 0;
    for (const item of list) bytes += treeBytes(path.join(this.backups, item.id));
    const objects = treeBytes(this.objects);
    return { count: list.length, bytes: bytes + objects, snapshots: bytes, objects };
  }
  /** Delete deduplicated objects that no backups reference. */
  gcObjects() {
    this.beat?.();
    if (!fs.existsSync(this.objects)) return { removed: 0, freed: 0 };
    const referenced = new Set();
    for (const item of this.list()) {
      const m = readJSON(path.join(this.backups, item.id, "manifest.json"));
      for (const sum of Object.values((m && m.blobs) || {})) referenced.add(sum);
    }
    let removed = 0;
    let freed = 0;
    for (const name of fs.readdirSync(this.objects)) {
      this.beat?.();
      if (referenced.has(name)) continue;
      const fp = path.join(this.objects, name);
      try {
        const size = fs.statSync(fp).size;
        fs.rmSync(fp, { force: true });
        removed += 1;
        freed += size;
      } catch {
        /* ignore */
      }
    }
    return { removed, freed };
  }
  /**
   * Keep the latest keepLast backups, then at most one per day for up to keepDays days.
   * Remove the oldest first to meet the size limit. Protect any backup in use.
   * verify() checks the rollback target first. The caller is responsible for passing protect.
   */
  prune({ keepLast = 5, keepDays = 7, maxTotalBytes = 200 * 1024 * 1024, protect = "" } = {}) {
    this.beat?.();
    const list = this.list(); // newest → oldest
    if (!list.length) return { removed: [], freed: 0, kept: 0 };
    const keep = new Set(list.slice(0, Math.max(1, keepLast)).map((b) => b.id));
    if (protect) keep.add(protect);
    const days = new Set();
    for (const item of list) {
      if (keep.has(item.id)) {
        days.add(String(item.created_at).slice(0, 10));
        continue;
      }
      const day = String(item.created_at).slice(0, 10);
      if (days.size >= keepDays || days.has(day)) continue;
      days.add(day);
      keep.add(item.id);
    }
    const removed = [];
    const errors = [];
    let freed = 0;
    for (const item of list.slice().reverse()) {
      // Delete the oldest backups first.
      if (keep.has(item.id)) continue;
      const folder = path.join(this.backups, item.id);
      this.beat?.();
      try {
        const size = treeBytes(folder);
        removeTreeNoFollowSync(folder);
        removed.push(item.id);
        freed += size;
      } catch (error) { errors.push({ stage: "prune", code: error.code || "CLEANUP_FAILED" }); }
    }
    let total = 0;
    const survivors = this.list();
    for (const item of survivors) total += treeBytes(path.join(this.backups, item.id));
    for (const item of survivors.slice().reverse()) {
      if (total <= maxTotalBytes) break;
      if (item.id === protect || item.id === survivors[0].id) continue;
      const folder = path.join(this.backups, item.id);
      this.beat?.();
      try {
        const size = treeBytes(folder);
        removeTreeNoFollowSync(folder);
        removed.push(item.id);
        freed += size;
        total -= size;
      } catch (error) { errors.push({ stage: "prune", code: error.code || "CLEANUP_FAILED" }); }
    }
    const gc = this.gcObjects();
    return { removed, freed, kept: Math.max(0, this.list().length), gc, errors };
  }
  snapshot(reason) {
    this.beat?.();
    const id =
      new Date().toISOString().replace(/[:.]/g, "-") +
      "-" +
      randomBytes(4).toString("hex");
    const folder = path.join(this.backups, id);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const pkg = readJSON(path.join(this.profile, "package.json"), {}),
      plugins = [],
      blobs = {};
    try {
      for (const name of PURGE_PACKAGES) {
        const logical = path.join(this.profile, "node_modules", name);
        if (this.installer === installWithOpenHarmony) assertNoLinkedDescendants(this.profile, logical);
        if (!fs.existsSync(logical)) continue;
        const source = fs.realpathSync(logical),
          meta = readJSON(path.join(source, "package.json"));
        if (meta?.name !== name && !(name === "dsh-purge" && meta?.name === PACKAGE)) throw Error("Plugin package identity mismatch");
        const rel = path.join("plugins", name);
        copyTreeDedup(source, path.join(folder, rel), this.objects, blobs, path.posix.join("plugins", name), this.beat);
        plugins.push({ name, ...(meta.name !== name ? {packageName:meta.name} : {}), version: meta.version, folder: rel });
      }
      for (const [label, p] of [
        ["profile-package", path.join(this.profile, "package.json")],
        ["profile-config", path.join(this.profile, "cordis.patch.yml")],
        ["profile-lock", path.join(this.profile, "pnpm-lock.yaml")],
        ["prompt", path.join(this.home, "prompt-inject.md")],
        ["purge-state", path.join(this.home, "dsh-purge")],
        ["rules", path.join(this.home, "rules")],
      ]) {
        if (fs.existsSync(p))
          copyTreeDedup(p, path.join(folder, "settings", label), this.objects, blobs, path.posix.join("settings", label), this.beat);
      }
      const sums = treeHashes(folder, "", {}, this.beat);
      const m = {
        schema: 2,
        id,
        created_at: new Date().toISOString(),
        reason,
        host_version: compatibility(this.aiBase).host_version,
        profile: this.profile,
        home: this.home,
        plugins,
        sums,
        blobs,
        bundles: (pkg.dsh?.profile?.bundles || []).filter((n) =>
          PURGE_PACKAGES.includes(n),
        ),
        complete: true,
      };
      this.beat?.();
      atomic(path.join(folder, "manifest.json"), JSON.stringify(m, null, 2));
      return {
        id,
        folder,
        plugins: plugins.map(({name, version, packageName}) => ({name, version, ...(packageName ? {packageName} : {})})),
      };
    } catch (e) {
      this.beat?.();
      atomic(
        path.join(folder, "failed.json"),
        JSON.stringify({ error: e.message }),
      );
      throw e;
    }
  }
  verify(id) {
    const folder = path.join(this.backups, validId(id));
    if (fs.realpathSync(folder) !== folder)
      throw Error("The backup path cannot be a symbolic link");
    const m = readJSON(path.join(folder, "manifest.json"));
    if (
      !m?.complete ||
      ![1, 2].includes(m.schema) ||
      m.id !== id ||
      m.home !== this.home ||
      m.profile !== this.profile
    )
      throw Error("The backup does not belong to the current data directory or profile");
    const actual = treeHashes(folder);
    delete actual["manifest.json"];
    const blobs = m.blobs || {};
    if (
      JSON.stringify(Object.keys(actual).sort()) !==
      JSON.stringify(Object.keys(m.sums).sort())
    )
      throw Error("The backup file list does not match the manifest");
    for (const [rel, sum] of Object.entries(m.sums))
      if (actual[rel] !== sum) throw Error("Backup verification failed for " + rel);
    for (const [rel, sum] of Object.entries(blobs)) {
      const blob = path.join(this.objects, sum);
      if (!fs.existsSync(blob)) throw Error("Missing deduplicated object for " + rel);
      if (hash(fs.readFileSync(blob)) !== sum) throw Error("Deduplicated object verification failed for " + rel);
    }
    for (const p of m.plugins)
      if (
        !PURGE_PACKAGES.includes(p.name) ||
        (p.packageName !== undefined && !(p.name === "dsh-purge" && p.packageName === PACKAGE)) ||
        p.folder !== path.join("plugins", p.name)
      )
        throw Error("Invalid plugin path in the backup");
    return { m, folder };
  }
  maintenanceNote(warnings) {
    const fallback = (this.pnpmFallback ? "Purge used a verified temporary copy of pnpm and did not repair the desktop installation directory. " : "") +
      (this.storeMigrated ? "Dependencies for this profile were migrated from pnpm 10 to 11 using the original lockfile. " : "");
    if (!warnings.length) return fallback;
    const details = warnings.map(w => w.stage + ":" + w.code).join(", ");
    return fallback + "Cleanup did not finish (" + details + "). The remaining files were kept. The installation was verified and will not be rolled back automatically. ";
  }
  finishCleanup(checkpoint, protect) {
    this.maintenanceCommitted = true;
    const warnings = [...(this.runtimeWarnings ?? [])];
    try {
      this.beat?.();
      const result = this.prune({ protect });
      warnings.push(...(result.errors || []));
    } catch (error) { warnings.push({ stage: "prune", code: error.code || "CLEANUP_FAILED" }); }
    try { this.beat?.(); checkpoint.finish(); }
    catch (error) { warnings.push({ stage: "checkpoint", code: error.code || "CLEANUP_FAILED" }); }
    return warnings;
  }
  async changeProfile(runtime, folder, backupId, action, change) {
    const checkpoint = this.installer === installWithOpenHarmony
      ? checkpointOpenHarmony(this.profile, folder) : checkpointProfile(this.profile, folder);
    let started = false;
    const beginWrite = () => { this.beat?.(); started = true; };
    try {
      await migrateProfileStore(this, runtime, checkpoint, beginWrite);
      beginWrite();
      return await change(checkpoint);
    } catch (cause) {
      let recovery;
      try {
        this.beat?.();
        if (started) {
          checkpoint.restore();
          recovery = action + " changes were undone. The previous dependencies, installation and manifest were restored";
        } else {
          // Another writer may have updated the lock during the read-only probes.
          // Never restore over it when we have not issued a write.
          checkpoint.finish();
          recovery = "No files were written. The current dependencies and manifest are unchanged";
        }
      } catch (error) { recovery = "Automatic recovery did not finish. " + error.message; }
      throw Object.assign(Error(`${action} failed. ${cause.message} — ${recovery}. The original plugin backup ${backupId} was retained.`, {cause}),
        {backupId, recovery});
    }
  }
  rollback(id) {
    return this.locked(async () => {
      const { m, folder } = this.verify(id);
      if (!m.plugins.length) throw Error("This backup contains no plugins to roll back");
      const runtime = this.preflight();
      const safety = this.snapshot("before-rollback");
      const migrationFile = path.join(this.base, "migrations", id + ".json");
      const migration = fs.existsSync(migrationFile) ? JSON.parse(fs.readFileSync(migrationFile, "utf8")) : null;
      if (migration && (migration.schema !== 1 || !Array.isArray(migration.changes))) throw Error("The migration record is invalid. Rollback was skipped.");
      const patch = readProfilePatch(this.profile);
      const restoreAlias = m.bundles.includes('dsh-purge') && !m.bundles.includes(PACKAGE)
        && m.plugins.some(p => p.name === 'dsh-purge' && p.packageName === PACKAGE);
      const reverse = migration?.changes?.length ? migration.changes : restoreAlias ? aliasRollbackReferences() : [];
      // Disabled profiles can contain both names. Use the recorded migration
      // target as the YAML provider instead of guessing from both directories.
      const parser = this.installer === installWithOpenHarmony && migration?.changes?.length
        ? {dependencyName:String(migration.changes[0]?.to || "").split("/")[0]} : undefined;
      const reverted = reverse.length
        ? migrateReferences(patch.text, installedYaml(this.profile, parser), reverse) : {text: patch.text, changes: []};
      const revertedPatch = reverted.text;
      // Stage immutable restored copies, install through DSH; never restore a whole profile/config file.
      const stage = path.join(
        this.base,
        "restored",
        id + "-" + randomBytes(6).toString("hex"),
      );
      fs.mkdirSync(stage, { recursive: true, mode: 0o700 });
      const archives = [];
      for (const p of m.plugins) {
        const base = path.join(stage, p.name);
        const to = path.join(base, "package");
        materializeTree(folder, p.folder, to, blobsIn(m), this.objects);
        const meta = readJSON(path.join(to,"package.json"));
        if (meta?.name !== (p.packageName || p.name) || meta.version !== p.version) throw Error("Invalid rollback package identity");
        // dsh-ohos supports local directories. Keep the verified materialization
        // as a stable source, separate from the active package and its dependencies.
        const archive = this.installer === installWithOpenHarmony ? to : path.join(base, p.name + ".tgz");
        if (archive !== to) await packRestoredPackage(to, archive);
        this.beat?.();
        archives.push({archive, meta:{...meta, dependencyName:p.name}});
      }
      return this.changeProfile(runtime, path.join(stage, "recovery"), safety.id, "Rollback", async checkpoint => {
        for (const {archive,meta} of archives) {
          this.beat?.();
          await this.installer(archive, this, {dependencyName:meta.dependencyName, runtime, expected:meta, checkpoint});
          this.beat?.();
          await this.verifier(this.profile,meta);
          this.beat?.();
        }
        if (this.storeMigrated) checkpoint.checkPlugins(PURGE_PACKAGES);
        const file = path.join(this.profile, "package.json"),
          pkg = checkpoint.readManifest?.() ?? readJSON(file);
        if (!pkg) throw Error("Invalid package.json in the profile");
        checkpoint.register?.(pkg);
        pkg.dsh ??= {};
        pkg.dsh.profile ??= {};
        pkg.dsh.profile.bundles = [
          ...(pkg.dsh.profile.bundles || []).filter(
            (n) => !PURGE_PACKAGES.includes(n),
          ),
          ...m.bundles,
        ];
        publishProfile(checkpoint, file, pkg);
        if (revertedPatch !== patch.text) {
          if (readProfilePatch(this.profile).text !== patch.text) throw Error("The configuration changed concurrently and was left intact");
          atomic(path.join(this.base, "migrations", safety.id + ".json"), JSON.stringify({schema: 1, changes: reverted.changes}));
          publishProfilePatch(this, patch, revertedPatch);
        }
        // Cleanup is best-effort after verified success; cleanup failure must not
        // enter recovery after the checkpoint has already been removed.
        const cleanupWarnings = this.finishCleanup(checkpoint, id);
        return {
          ok: true,
          backup_id: safety.id,
          restored_id: id,
          restart_required: true,
          preserved_settings: true,
          cleanup_warnings: cleanupWarnings,
          note: this.maintenanceNote(cleanupWarnings) + "Rolled back the plugin and restored its registration. Current prompts, rules, connection settings and other plugins are unchanged. Quit and reopen DSH manually.",
        };
      });
    });
  }
  async install(file, { reason = "before-update", version, verifyTarget } = {}) {
    return this.locked(async () => {
      const expected = await validateArchive(file, version);
      let before;
      try {
        before = this.snapshot(reason);
      } catch (cause) {
        throw Error("The pre-installation backup failed. The installer did not run and registration is unchanged. Check file permissions, protection history and the existing plugin directory. Original error — " + cause.message, {cause});
      }
      const runtime = this.preflight();
      this.beat?.();
      // Copy the tgz to a persistent directory. pnpm records the file: path in package.json,
      // so a copy in /tmp or Downloads may disappear before the next install/remove.
      const stable = path.join(this.base, "pkgs", hash(fs.readFileSync(file)));
      fs.mkdirSync(stable, { recursive: true, mode: 0o700 });
      const keep = path.join(stable, path.basename(file));
      if (path.resolve(file) !== path.resolve(keep)) fs.copyFileSync(file, keep);
      file = keep;
      const manifestFile = path.join(this.profile, "package.json");
      const prior = fs.existsSync(manifestFile) ? readJSON(manifestFile) : {};
      if (!prior) throw Error("The profile package.json was invalid before the upgrade");
      const priorSpec = prior.dependencies?.[PACKAGE];
      const fromRelease = typeof priorSpec === "string" && (
        /^https:\/\/github\.com\/kingcharleslzy-ai\/dsh-purge\/releases\/latest\/download\/dsh-purge-community(?:-[0-9]+\.[0-9]+\.[0-9]+)?\.tgz$/.test(priorSpec) ||
        /^https:\/\/github\.com\/kingcharleslzy-ai\/dsh-purge\/releases\/download\/v([0-9]+\.[0-9]+\.[0-9]+)\/dsh-purge-community-\1\.tgz$/.test(priorSpec)
      );
      const legacyAlias = this.installer === installWithOpenHarmony &&
        before.plugins.some(p => p.name === "dsh-purge" && p.packageName === PACKAGE);
      const keepDisabled = (typeof priorSpec === "string" || legacyAlias) &&
        !(prior.dsh?.profile?.bundles || []).some(name => PURGE_PACKAGES.includes(name));
      const patch = readProfilePatch(this.profile);
      return this.changeProfile(runtime, path.join(this.base, "install-recovery", before.id), before.id, "Installation", async checkpoint => {
        if (fromRelease && this.installer !== installWithOpenHarmony) {
          // pnpm may re-resolve the old URL before processing "add <tgz>".
          // The existing checkpoint covers the manifest and lock on failure.
          const current = readJSON(manifestFile);
          if (current?.dependencies?.[PACKAGE] !== priorSpec) throw Error("The dependency changed before the upgrade");
          current.dependencies[PACKAGE] = "file:" + path.relative(this.profile, file).split(path.sep).join("/");
          atomic(manifestFile, JSON.stringify(current, null, 2) + "\n");
        }
        await this.installer(file, this, {runtime, expected, checkpoint});
        this.beat?.();
        const installed = readJSON(path.join(this.profile, "node_modules", PACKAGE, "package.json"));
        if (installed?.name !== PACKAGE || installed.version !== expected.version) {
          throw Error(`Installed plugin mismatch: expected ${PACKAGE}@${expected.version}, found ${installed?.name || "missing"}@${installed?.version || "unknown"}; backup retained.`);
        }
        // A package manager can return success despite a file disappearing
        // before registration. Check all shipped files, not just the entry.
        const root = fs.realpathSync(path.join(this.profile, "node_modules", PACKAGE));
        for (const rel of expected.archiveEntries) {
          try {
            const installedFile = assertNoLinkedDescendants(root, path.join(root, rel));
            if (!fs.lstatSync(installedFile).isFile()) throw Error("not a regular file");
            fs.accessSync(installedFile, fs.constants.R_OK);
          } catch (cause) {
            throw Error("Missing or unreadable installed file at " + rel + ". Check file permissions and protection history. Original error — " + cause.message, {cause});
          }
        }
        await this.verifier(this.profile, expected);
        if (verifyTarget) await verifyTarget();
        if (this.storeMigrated) checkpoint.checkPlugins(PURGE_PACKAGES);
        this.beat?.();
        // Only migrate references, never copy a stock configuration over the
        // user's profile. Older packages remain available for rollback.
        const migration = /dsh-purge(?:[/'"\s]|$)/.test(patch.text)
          ? migrateReferences(patch.text, installedYaml(this.profile, {dependencyName:PACKAGE})) : {text: patch.text, changes: []};
        if (readProfilePatch(this.profile).text !== patch.text) throw Error("The configuration changed concurrently and was left intact");
        const pkg = checkpoint.readManifest?.() ?? readJSON(manifestFile);
        if (!pkg) throw Error("The profile package.json is invalid after installation");
        checkpoint.register?.(pkg);
        if (fromRelease) {
          const spec = pkg.dependencies?.[PACKAGE];
          if (typeof spec !== "string" || !spec.startsWith("file:") ||
              fs.realpathSync(path.resolve(this.profile, spec.slice(5))) !== fs.realpathSync(file))
            throw Error("DSH did not migrate the old floating dependency to the verified local archive in persistent storage");
        }
        pkg.dsh ??= {};
        pkg.dsh.profile ??= {};
        pkg.dsh.profile.bundles = [
          ...(pkg.dsh.profile.bundles || []).filter(
            (n) => !PURGE_PACKAGES.includes(n),
          ),
          ...(keepDisabled ? [] : [PACKAGE]),
        ];
        publishProfile(checkpoint, manifestFile, pkg);
        if (migration.changes.length) {
          atomic(path.join(this.base, "migrations", before.id + ".json"), JSON.stringify({schema: 1, changes: migration.changes}));
          publishProfilePatch(this, patch, migration.text);
        }
        const cleanupWarnings = this.finishCleanup(checkpoint, before.id);
        return {
          migrated_references: migration.changes.length,
          ok: true,
          backup_id: before.id,
          restart_required: true,
          preserved_settings: true,
          cleanup_warnings: cleanupWarnings,
          note: this.maintenanceNote(cleanupWarnings) + "Installation complete. Quit and reopen DSH manually, then select Purge → Status in the sidebar and click Apply to write the host patches. A backup is created automatically before writing.",
        };
      });
    });
  }
}

function publishProfilePatch(manager, patch, text) {
  writeAtomic(patch.file, text, "utf8", {beforeRename() {
    manager.beat?.();
    if (readProfilePatch(manager.profile).text !== patch.text) throw Error("Configuration was modified concurrently; not overwritten");
  }});
}

function publishProfile(checkpoint, file, pkg) {
  const text = JSON.stringify(pkg, null, 2) + "\n";
  if (checkpoint.publish) checkpoint.publish(text);
  else atomic(file, text);
}

// The embedded Node binary is appspawn. Neither installation nor verification
// may launch a CLI. Reuse the existing bounded tar reader for updates.
async function harmonyArchive(file, version, stage, expectedDigest) {
  const { gunzipSync } = await import("node:zlib");
  const { tarEntries, writeTarEntries } = await import("./tar-import.js?ohos=702");
  const bytes = fs.readFileSync(file);
  const digest = hash(bytes);
  if (expectedDigest && digest !== expectedDigest) throw Error("Install package changed after verification");
  const maxBytes = 100 * 1024 * 1024;
  const entries = tarEntries(gunzipSync(bytes, {maxOutputLength:maxBytes}), {maxBytes, maxEntries:20000, packageOnly:true});
  const files = entries.filter(e => !e.directory);
  const meta = files.find(e => e.name === "package/package.json");
  if (!meta || meta.body.length > 65536 || new Set(files.map(e => e.name)).size !== files.length)
    throw Error("Invalid package manifest or duplicate files");
  const pkg = checkedArchive(JSON.parse(meta.body), version, files.map(e => e.name.slice("package/".length)));
  if (stage) writeTarEntries(entries, stage);
  return { ...pkg, archiveDigest:digest, dependencyName:PACKAGE };
}

async function installWithOpenHarmony(file, manager, {dependencyName = PACKAGE, expected, checkpoint}) {
  if (!PURGE_PACKAGES.includes(dependencyName)) throw Error("Invalid dependency name for installation");
  const stage = path.join(checkpoint.folder, "new-" + dependencyName);
  const staged = path.join(stage, "package");
  if (fs.statSync(file).isDirectory()) copyTree(file, staged);
  else await harmonyArchive(file, expected.version, stage, expected.archiveDigest);
  const rel = path.relative(manager.profile, file).split(path.sep).join("/");
  checkpoint.replace(dependencyName, staged, expected, "file:" + (rel.startsWith(".") ? rel : "./" + rel), manager.beat);
}

export async function installWithDsh(file, manager, options = {}) {
  return withInstallerCli(manager, options, cli => installWithRuntime(file, manager, options, cli));
}

async function withInstallerCli(manager, options, run) {
  const runtime = resolveDshCli({ aiBase: manager.aiBase, ...options });
  // Never switch Desktop installations between preflight and add.
  if (options.runtime && JSON.stringify(runtime) !== JSON.stringify(options.runtime))
    throw Error("Installation stopped because the DSH installer entry point changed after the backup. Locate the host again and retry.");
  // Recheck after staging/backup. A source changed since preflight must
  // fail through the ordinary transaction recovery path.
  const files = desktopPnpmFiles(runtime, manager.home);
  if (files) manager.pnpmFallback = true;
  return withDesktopPnpm(runtime, files, selected => run(profilePluginCli(manager, selected, options)),
    error => manager.runtimeWarnings?.push({stage:"temporary-pnpm", code:error.code || "CLEANUP_FAILED"}));
}

// Share the verified instance, profile boundary and Electron environment with optional bundles.
export function profilePluginCli(manager, runtime, options = {}) {
  const profile = manager.profileName || path.basename(manager.profile);
  let target;
  try {
    target = fs.realpathSync(path.join(manager.home, "profiles", profile));
  } catch {}
  if (target !== manager.profile)
    throw Error("This CLI cannot install into a profile outside the current DSH_HOME/profiles directory");
  // Windows' short temp path and the long workspace path can otherwise
  // produce different importer keys for the same profile.
  const home = process.platform === "win32" ? fs.realpathSync.native(manager.home) : manager.home;
  const cwd = process.platform === "win32" ? fs.realpathSync.native(target) : target;
  const execute = options.execute || exec;
  return async (args) => execute(
    runtime.command,
    [...runtime.args, "plugin", "--profile", profile, ...args],
    {
      cwd,
      timeout: 180000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: {
        ...(options.env || process.env),
        ...runtime.env,
        ...(runtime.node ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        DSH_HOME: home,
        DSH_PROFILE: profile,
      },
    },
  );
}

// pnpm 10 and 11 write JSON to .modules.yaml. Some older installations
// have the original YAML scalar. Never use this path as a command argument.
function profileStore(profile) {
  const file = path.join(profile, "node_modules", ".modules.yaml");
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return ""; throw e; }
  const dir = text.trimStart().startsWith("{") ? JSON.parse(text).storeDir
    : /^storeDir:\s*['"]?(.+?)['"]?\s*$/m.exec(text)?.[1];
  return typeof dir === "string" && path.isAbsolute(dir) ? dir : "";
}

async function migrateProfileStore(manager, runtime, checkpoint, beginWrite) {
  if (!runtime || path.basename(profileStore(manager.profile)) !== "v10") return;
  await withInstallerCli(manager, {runtime}, async cli => {
    // Ask the same DSH instance that will run add/remove, never the global pnpm.
    const target = (await cli(["store", "path"])).stdout.trim().split(/\r?\n/).at(-1);
    manager.beat?.();
    if (!path.isAbsolute(target) || path.basename(target) !== "v11")
      return checkpoint.checkUnchanged(); // A legacy profile may have no lock yet.
    // DSH initialises a one-member workspace in the profile. A parent or a
    // multi-project workspace is outside the scope of this checkpoint.
    const workspace = assertNoLinkedDescendants(manager.profile, path.join(manager.profile, "pnpm-workspace.yaml"));
    if (!fs.statSync(workspace, {throwIfNoEntry:false})?.isFile())
      throw Error("Cannot verify the scope of the store migration because this profile lacks its own pnpm-workspace.yaml");
    const {stdout} = await cli(["config", "get", "packages", "--json"]);
    if (!/^\s*\[\s*"\."\s*\]\s*$/.test(stdout)) throw Error("Could not verify that the pnpm workspace contains only this profile. Dependencies were not rebuilt.");
    for (const name of ["node_modules/.modules.yaml", "node_modules/.pnpm"])
      assertNoLinkedDescendants(manager.profile, path.join(manager.profile,name));
    // The old lock must still match the manifest, including floating URLs.
    checkpoint.checkUnchanged({frozen:true});
    try {
      beginWrite();
      await runInstall(cli, ["install", "--frozen-lockfile", "--ignore-scripts", "--config.recursive-install=false", "--config.confirmModulesPurge=false"]);
      manager.beat?.();
      checkpoint.checkUnchanged({frozen:true});
      const active = profileStore(manager.profile);
      if (!active || path.relative(target, active)) throw Error("Dependencies still do not use the current host’s store directory after migration");
      checkpoint.checkReinstalledTree();
      manager.storeMigrated = true;
    } catch (cause) {
      // The DSH CLI may forward pnpm's error code only on stdout.
      const code = [cause.stdout, cause.stderr].join("\n").match(/\bERR_PNPM_[A-Z0-9_]+\b/)?.[0];
      throw Error("Store migration from pnpm 10 to 11 failed" + (code ? " (" + code + ")" : "") + ". " + cause.message, {cause});
    }
  });
}

function runInstall(cli, args, options = {}) {
  return installWithRegistryRecovery({
    run: flags => cli([...args, ...flags]),
    config: async key => (await cli(["config", "get", key])).stdout,
    request: options.request,
    warn: options.warn,
  });
}

async function installWithRuntime(file, manager, options, cli) {
  // A rollback directory link can pin pnpm to the old source even when add
  // succeeds. Detach only links owned by our rollback staging, retaining their
  // targets and the link itself. A fresh immutable tarball location also avoids
  // reusing an earlier misleading lockfile resolution. No lockfile is deleted,
  // no --force/policy exemption is used, and unrelated links remain untouched.
  const dependencyName = options.dependencyName || PACKAGE;
  if (!PURGE_PACKAGES.includes(dependencyName)) throw Error("Invalid dependency name for installation");
  const link = path.join(manager.profile, "node_modules", dependencyName);
  let savedLink = "";
  try {
    const target = fs.realpathSync(link);
    const relative = path.relative(path.join(manager.base, "restored"), target);
    if (fs.lstatSync(link).isSymbolicLink() && relative && !relative.startsWith("..") && !path.isAbsolute(relative)
      && readJSON(path.join(target, "package.json"))?.name === PACKAGE) {
      const dir = path.join(manager.base, "detached-links", randomBytes(8).toString("hex"));
      fs.mkdirSync(dir, { recursive: true });
      savedLink = path.join(dir, PACKAGE);
      if (fs.statSync(file).isFile()) {
        const stage = path.join(manager.base, "pkgs", randomBytes(8).toString("hex"));
        fs.mkdirSync(stage, { recursive: true });
        const fresh = path.join(stage, path.basename(file));
        fs.copyFileSync(file, fresh);
        file = fresh;
      }
      fs.renameSync(link, savedLink);
    }
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  try {
    // The native hoisted linker can retain a link resolution in its importer
    // even after the symlink is detached. Remove only this managed package via
    // DSH's own CLI, then add the requested source. Maintenance owns the backup
    // and restores the prior manifest/link if this transaction fails.
    if (savedLink) await cli(["remove", dependencyName]);
    if (process.platform === "win32") {
      // pnpm canonicalizes its workspace to the long Windows path. Passing an
      // 8.3/junction alias makes its file: specifier climb out and back in,
      // overflowing the store index filename for restored archives.
      try { file = fs.realpathSync.native(file); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    await runInstall(cli, ["add", options.dependencyName ? `${dependencyName}@file:${file}` : file], options);
  } catch (error) {
    if (savedLink && !fs.existsSync(link)) fs.renameSync(savedLink, link);
    throw error;
  }
}
export async function download(url, max = 50 * 1024 * 1024, request, authoritative = false) {
  return (await requestUpdate(url, {timeout:30000,maxBytes:max,fetch:request,authoritative,headers:{accept:"application/vnd.github+json"}})).body;
}
function releaseDigest(asset) {
  return typeof asset?.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(asset.digest)
    ? asset.digest.slice(7) : "";
}

export async function releasedVersions(request) {
  const data = JSON.parse(
    (
      await requestUpdate(
        `https://api.github.com/repos/${REPOSITORY}/releases?per_page=20`,
        {timeout:30000, maxBytes:2*1024*1024, retryMetadata:true, fetch: request, headers:{accept:"application/vnd.github+json"}}
      )
    ).body.toString(),
  );
  if (!Array.isArray(data)) throw Error("Invalid release list");
  return data
    .filter(
      (r) => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name),
    )
    .flatMap((r) => {
      const version = r.tag_name.slice(1),
        name = `${PACKAGE}-${version}.tgz`;
      const asset = r.assets?.find((a) => a.name === name),
        sums = r.assets?.find((a) => a.name === "SHA256SUMS.txt");
      const base = `https://github.com/${REPOSITORY}/releases/download/${r.tag_name}/`;
      if (asset?.browser_download_url !== base + name) return [];
      // A digest is only a discovery hint. Never forward it as installation authority.
      return (sums ? sums.browser_download_url === base + "SHA256SUMS.txt" : releaseDigest(asset))
        ? [
            {
              id: r.tag_name,
              ref: r.tag_name,
              version,
              channel: "stable",
              label: `dsh-purge Community ${version}`,
              url: r.html_url,
              asset: asset.browser_download_url,
              sums: sums?.browser_download_url ?? "",
            },
          ]
        : [];
    });
}
// Metadata alone may identify a published tag. Installing a digest-only release
// additionally requires its exact asset URL and GitHub-issued digest.
export async function publishedRelease(version, request, timeout = 12000) {
  const ref = version ? `tags/v${version}` : "latest";
  const {body} = await requestUpdate(`https://api.github.com/repos/${REPOSITORY}/releases/${ref}`, {
    authoritative:true, redirects:0, allowedHosts:new Set(["api.github.com"]),
    timeout, maxBytes:2*1024*1024, retryMetadata:true, fetch:request, headers:{accept:"application/vnd.github+json"},
  });
  const release = JSON.parse(body.toString("utf8"));
  const tag = release.tag_name;
  if (release.draft !== false || release.prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(tag) ||
      (version ? tag !== "v" + version : release.html_url !== `https://github.com/${REPOSITORY}/releases/tag/${tag}`))
    throw Error("Official release metadata mismatch");
  const name = `${PACKAGE}-${tag.slice(1)}.tgz`;
  const asset = release.assets?.find(a => a.name === name);
  const sha256 = asset?.browser_download_url === `https://github.com/${REPOSITORY}/releases/download/${tag}/${name}`
    ? releaseDigest(asset) : "";
  return {version:tag.slice(1), sha256, digestOnly:true};
}

// Read the publisher's manifest directly, even for mirrored archives. Only a
// transport failure can try the independent API digest, never invalid content.
export async function releaseChecksums(version, request, timeout = 12000, allowDigest = true) {
  const source = version ? `download/v${version}` : "latest/download";
  let pinned = version;
  let response;
  try {
    response = await requestUpdate(`https://github.com/${REPOSITORY}/releases/${source}/SHA256SUMS.txt`, {
      authoritative:true, allowedHosts:releaseHosts,
      onRedirect: url => { pinned = checksumRedirect(url, REPOSITORY, pinned); },
      timeout, maxBytes:65536, retryMetadata:true, fetch:request,
    });
  } catch (e) {
    if (!allowDigest || !(e.transportFailure || e.status) || (version && !mirrorPrefix())) throw e;
    let release;
    try { release = await publishedRelease(version, request, timeout); }
    catch (cause) { throw Error(`Failed to read official manifest (${e.message}); release digest unavailable: ${cause.message}`); }
    if (!release.sha256 || (pinned && pinned !== release.version))
      throw Object.assign(Error(`Failed to read official manifest (${e.message}); cannot verify the SHA256 of release ${release.version}`), {publishedVersion:release.version});
    return release;
  }
  try { return parseReleaseChecksums(response.body.toString("utf8"), pinned); }
  catch (e) { throw Error(`Official SHA256 verification manifest invalid: ${e.message}`); }
}

export async function prepareRelease(manager, release, request) {
  if (!/^v\d+\.\d+\.\d+$/.test(release.ref)) throw Error("Only stable releases can be installed");
  if (release.ref !== `v${release.version}`) throw Error("The release version does not match the tag");
  const name = `${PACKAGE}-${release.version}.tgz`;
  const officialBase = `https://github.com/${REPOSITORY}/releases/download/${release.ref}/`;
  const digestOnly = release.sums === "";
  if (release.asset !== officialBase + name || (!digestOnly && release.sums !== officialBase + 'SHA256SUMS.txt'))
    throw Error('The package or checksum file is outside the official release location for this project');
  const {sha256:expected} = digestOnly ? await publishedRelease(release.version, request, 30000)
    : await releaseChecksums(release.version, request, 30000);
  if (release.manifestSha256 && expected !== release.manifestSha256)
    throw Error("Official release package SHA256 changed; check for updates again");
  if (!/^[a-f0-9]{64}$/.test(expected || '')) throw Error("The release package has no valid SHA256 checksum");
  const bytes = await downloadArchive(release.asset, { request });
  if (hash(bytes) !== expected) throw Error("Package SHA256 verification failed");
  const cache = path.join(manager.base, "downloads", release.ref);
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const file = path.join(cache, name);
  atomic(file, bytes);
  const {archiveEntries} = await validateArchive(file, release.version);
  if (process.platform === "win32" && archiveEntries.includes("lib/official-installer.json") &&
      !archiveEntries.includes("lib/official-installer.exe"))
    throw Error(`Release ${release.ref} is missing the Windows update helper official-installer.exe. Installation was skipped. Wait for the complete release package.`);
  return file;
}

export async function installRelease(manager, release, request) {
  return manager.install(await prepareRelease(manager, release, request));
}

export async function validateArchive(file, version) {
  if (!fs.statSync(file).isFile() || fs.statSync(file).size > 50 * 1024 * 1024)
    throw Error("The installation package is invalid or too large");
  if (process.platform === "openharmony") return harmonyArchive(file, version);
  const tar = process.platform === "win32"
    ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  const filename = path.basename(file), cwd = path.dirname(path.resolve(file));
  const { stdout: list } = await exec(tar, ["-tzf", filename], {
    cwd,
    maxBuffer: 1024 * 1024,
  });
  if (
    list
      .split("\n")
      .some(
        (p) =>
          p &&
          (!p.startsWith("package/") || p.includes("..") || p.includes("\\")),
      )
  )
    throw Error("Invalid path in the installation package");
  const { stdout: details } = await exec(tar, ["-tvzf", filename], {
    cwd,
    maxBuffer: 1024 * 1024,
  });
  if (details.split("\n").some((l) => l && !["-", "d"].includes(l[0])))
    throw Error("The installation package cannot contain links or special files");
  const { stdout: meta } = await exec(
    tar,
    ["-xOzf", filename, "package/package.json"],
    { cwd, maxBuffer: 65536 },
  );
  // Use the archive inventory, never an author-supplied manifest field.
  const archiveEntries = list.split(/\r?\n/).filter(name => name && !name.endsWith("/"))
    .map(name => name.slice("package/".length));
  return checkedArchive(JSON.parse(meta), version, archiveEntries);
}

function checkedArchive(pkg, version, archiveEntries) {
  if (
    pkg.name !== PACKAGE ||
    (version !== undefined && pkg.version !== version) ||
    ![
      "git+https://github.com/" + REPOSITORY + ".git",
      "https://github.com/" + REPOSITORY + ".git",
    ].includes(pkg.repository?.url)
  )
    throw Error("The installation package identity does not match the release");
  return { ...pkg, archiveEntries };
}
