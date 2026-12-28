// This switch owns only its per-profile, pinned offline source, never a registry install.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { atomic, compatibility, profilePluginCli } from "./community.js";
import { desktopPnpmFiles, withDesktopPnpm } from "./desktop-pnpm.js";
import { assertNoLinkedDescendants } from "./path-boundary.js";
import { versionIsNewer } from "./update-state.js";

export const LIANGSHEN_PACKAGE = "@linxin666/dsh-liangshen";
export const LIANGSHEN_VERSION = "0.4.35";
export const LIANGSHEN_TARBALL = "dsh-liangshen-0.4.35.tgz";
export const LIANGSHEN_SHA256 = "af2c83277a351a5b2e163e5800aeae5cd66a863965f5a26b4515fa67c31c2a01";

export function liangshenVendorPath() {
  return fileURLToPath(new URL("../vendor/" + LIANGSHEN_TARBALL, import.meta.url));
}

function verifiedBytes(file) {
  const stat = fs.lstatSync(file);
   if (!stat.isFile() || stat.size > 1024 * 1024) throw Error("The Liangshen offline package file is invalid");
  const bytes = fs.readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== LIANGSHEN_SHA256)
     throw Error("Liangshen offline package SHA256 verification failed; reinstall the complete Purge distribution package");
  return bytes;
}

// pnpm persists the archive path. Keep it valid across Purge updates and rollbacks.
function archive(manager) {
  return assertNoLinkedDescendants(manager.home, path.join(manager.base, "optional",
    manager.profileName, LIANGSHEN_SHA256, LIANGSHEN_TARBALL));
}

function ownedSource(spec, manager) {
  if (typeof spec !== "string" || !spec.startsWith("file:")) return false;
  let raw = spec.slice(5);
  if (raw.startsWith("~/")) raw = path.join(os.homedir(), raw.slice(2));
  const source = path.resolve(manager.profile, raw);
  if (!path.relative(archive(manager), source)) return true;
  // 1.8.27 used its own vendor path. pnpm may retain the previous
  // package in this profile's virtual store after upgrading Purge.
  if (path.basename(source) !== LIANGSHEN_TARBALL) return false;
  try {
    const actual = fs.realpathSync(source);
    if (actual === fs.realpathSync(liangshenVendorPath())) return true;
    const store = path.join(manager.profile, "node_modules", ".pnpm");
    const parts = path.relative(store, actual).split(path.sep);
    if (parts.length !== 5 || !parts[0].startsWith("dsh-purge-community@") ||
        parts.slice(1).join("/") !== "node_modules/dsh-purge-community/vendor/" + LIANGSHEN_TARBALL)
      return false;
    const manifest = path.resolve(path.dirname(actual), "..", "package.json");
    const owner = JSON.parse(fs.readFileSync(assertNoLinkedDescendants(manager.profile, manifest), "utf8"));
    if (owner.name !== "dsh-purge-community" || owner.version !== "1.8.27") return false;
    verifiedBytes(actual);
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

export function liangshenIntegrationStatus(manager, preset) {
  const {home, profile, profileName} = manager;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(profileName) ||
      path.relative(path.join(home, "profiles", profileName), profile) ||
       path.relative(fs.realpathSync(profile), profile)) throw Error("The current profile does not belong to this DSH instance");
  const pkg = JSON.parse(fs.readFileSync(assertNoLinkedDescendants(profile, path.join(profile, "package.json")), "utf8"));
  const bundles = pkg.dsh?.profile?.bundles;
   if (!Array.isArray(bundles)) throw Error("Cannot verify the current profile's plugin list; check package.json");
  const spec = pkg.dependencies?.[LIANGSHEN_PACKAGE];
  const registered = bundles.includes(LIANGSHEN_PACKAGE);
  const loaded = Boolean(preset && !preset.broken);
  const dir = path.join(profile, "node_modules", LIANGSHEN_PACKAGE);
  let installedPkg;
  try { installedPkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const other = ["devDependencies","optionalDependencies","peerDependencies"].some(k => Object.hasOwn(pkg[k] || {}, LIANGSHEN_PACKAGE));
  const present = Boolean(spec != null || registered || installedPkg || other);
  const installed = Boolean(spec && registered && installedPkg?.name === LIANGSHEN_PACKAGE);
  const managed = installed && !other && installedPkg.version === LIANGSHEN_VERSION && ownedSource(spec, manager);
  let blocked = "";
  if (!managed && present)
     blocked = "Detected a standalone install or an incomplete Liangshen dependency. The original config was kept; check DSH plugin management.";
  else if (!installed && preset)
     blocked = "The current instance still has a preset with the same name; fully reopen DSH first. If it is still there, manage it from the original install entry point.";
  else if (!installed) {
    const version = compatibility(manager.aiBase).host_version;
    if (version && version !== "unknown" && versionIsNewer("0.3.0-rc.4", version))
       blocked = "Liangshen 0.4.35 requires DSH 0.3.0-rc.4 or later. Other presets remain usable.";
    else {
      try { verifiedBytes(liangshenVendorPath()); }
       catch (e) { blocked = "Cannot use the built-in Liangshen offline package: " + e.message; }
    }
  }
  return {
    package: LIANGSHEN_PACKAGE, pinnedVersion: LIANGSHEN_VERSION, present, installed, loaded, managed, blocked,
    errorDetail: preset?.broken || "", restartRequired: installed !== loaded,
    state: present && !managed ? "unmanaged" : installed ? (loaded ? "enabled" : "enabled-restart-pending")
      : (loaded ? "disabled-restart-pending" : "disabled"),
  };
}

export async function setLiangshenEnabled(enabled, manager, preset) {
  assertNoLinkedDescendants(manager.home, manager.base);
  return manager.locked(async () => {
    const before = liangshenIntegrationStatus(manager, preset);
    if (before.blocked) throw Error(before.blocked);
    if (before.installed === enabled) return before;
    const runtime = manager.preflight();
    let args = ["remove", LIANGSHEN_PACKAGE];
    if (enabled) {
      const file = archive(manager);
      const bytes = verifiedBytes(liangshenVendorPath());
      if (!fs.existsSync(file)) atomic(file, bytes);
      verifiedBytes(file);
      args = ["add", fs.realpathSync.native(file)];
    }
    // DSH owns its package lock and its manifest/lockfile recovery. Never edit
    // the profile directly or retry a failed mutation against a different CLI.
    manager.beat();
    try {
      await withDesktopPnpm(runtime, desktopPnpmFiles(runtime, manager.home),
        selected => profilePluginCli(manager, selected)(args));
    } catch (error) {
      const detail = String(error.stderr || error.message).trim().slice(-500);
       throw Error("Liangshen dependency operation failed; refresh and check the current profile: " + detail);
    }
    manager.beat();
    const after = liangshenIntegrationStatus(manager, preset);
    if (enabled ? !after.managed : after.present)
       throw Error("The DSH command returned, but Liangshen dependencies and the plugin list have not finished syncing; refresh and check.");
    return after;
  });
}
