// Covers three issues the owner raised in the 2026-11-01 "Changes requested" review of PR #102.
//   1. compatibility checked only the core version and returned qualified:true for NEXT.
//   2. The app.asar.unpacked fallback masked missing components in the preferred app directory.
//   3. The catch-all in usableAiBase reported EACCES/EIO as an invalid directory.
//
// On macOS, os.tmpdir() uses /var/... and realpath resolves it under /private/var/.
// Call realpath before comparing paths to prevent spurious fixture failures on macOS CI.
//
// Run with node --test test/owner-review-fixes.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const inst = await import(pathToFileURL(PLUGIN + "/lib/instance.js").href);
const { compatibility } = await import(pathToFileURL(PLUGIN + "/lib/community.js").href);

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "purge-owner-")));
/** Use realpath on both sides to normalize /var and /private/var across platforms.
 *  Some tests expect the path to be missing, so fall back to resolve if realpath fails. */
const realOr = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const same = (a, b) => realOr(a) === realOr(b);
const norm = (p) => String(p).split(path.sep).join("/");

function write(file, text = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
function buildAsar(target, entries) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const files = {};
  const blobs = [];
  let offset = 0;
  const insert = (rel, info) => {
    const parts = rel.split("/");
    let node = { files };
    for (let i = 0; i < parts.length - 1; i++) {
      node.files[parts[i]] ??= { files: {} };
      node = node.files[parts[i]];
    }
    node.files[parts.at(-1)] = info;
  };
  for (const [rel, text] of Object.entries(entries)) {
    const buf = Buffer.from(text, "utf8");
    insert(rel, { size: buf.length, offset });
    blobs.push(buf);
    offset += buf.length;
  }
  const json = Buffer.from(JSON.stringify({ files }), "utf8");
  const headerSize = json.length + 10;
  const pre = Buffer.alloc(16);
  pre.writeUInt32LE(4, 0);
  pre.writeUInt32LE(headerSize, 4);
  pre.writeUInt32LE(json.length + 6, 8);
  pre.writeUInt32LE(json.length, 12);
  fs.writeFileSync(
    target,
    Buffer.concat([pre, json, Buffer.alloc(8 + headerSize - 16 - json.length), ...blobs]),
  );
}

/** Create a host fixture by writing package.json for several components under @deepseek-ai. */
function seedHost(base, { version = "0.2.1-rc.2", withLib = true } = {}) {
  for (const pkg of ["dsh-agent-instructions", "dsh-agent-loop", "dsh-system-prompt"]) {
    write(path.join(base, pkg, "package.json"), JSON.stringify({ name: pkg, version }));
  }
  if (withLib) write(path.join(base, "dsh-agent-instructions", "lib", "index.js"), "// host");
  return base;
}

/** In the NEXT desktop layout, resources/app.asar identifies the NEXT package. */
function makeResources(root, { identity = "next" } = {}) {
  const resources = path.join(root, "resources");
  buildAsar(path.join(resources, "app.asar"), {
    "package.json": JSON.stringify({
      name: identity === "next" ? "dsh-desktop-next" : "@deepseek-ai/dsh-desktop-host",
      version: "2.0.21-next",
      main: "lib/main.js",
    }),
    "lib/main.js": "// main",
  });
  return resources;
}

/* ---------------- 1. Qualification by core version and host family ---------------- */

test("NEXT + rc.2 passes core regression tests but does not qualify as a complete host", () => {
  const resources = makeResources(path.join(TMP, "c-next"));
  const base = seedHost(path.join(resources, "app", "node_modules", "@deepseek-ai"));

  const compat = compatibility(base);
  assert.equal(compat.host_family, "next");
  assert.equal(compat.kernel.qualified, true, "rc.2 is on the verified core list and must qualify");
  assert.equal(compat.family_qualified, false, "The NEXT host family remains unverified");
  assert.equal(compat.qualified, false, "Both checks must pass for the host to qualify");
  assert.equal(compat.level, "kernel-verified", "The result must distinguish core verification from qualified and unverified");
  assert.match(compat.message, /core passed regression tests/);
  assert.match(compat.message, /remain unverified/);
});

test("the official bundled-host + rc.2 still qualifies", () => {
  const resources = makeResources(path.join(TMP, "c-official"), { identity: "official" });
  const base = seedHost(path.join(resources, "app", "node_modules", "@deepseek-ai"));

  const compat = compatibility(base);
  assert.equal(compat.family_qualified, true);
  assert.equal(compat.kernel.qualified, true);
  assert.equal(compat.qualified, true);
  assert.equal(compat.level, "qualified");
});

test("the official bundled-host + 0.2.2-rc.2 qualifies once the version is on the verified list", () => {
  const resources = makeResources(path.join(TMP, "c-official-022rc2"), { identity: "official" });
  const base = seedHost(path.join(resources, "app", "node_modules", "@deepseek-ai"), { version: "0.2.2-rc.2" });
  const compat = compatibility(base);
  assert.equal(compat.kernel.qualified, true, "0.2.2-rc.2 must be on the verified list");
  assert.equal(compat.family_qualified, true);
  assert.equal(compat.qualified, true);
  assert.equal(compat.level, "qualified");
});

test("a global npm install qualifies based on the core alone, regardless of host family", () => {
  const base = seedHost(path.join(TMP, "c-npm", "node_modules", "@deepseek-ai"));
  const compat = compatibility(base);
  assert.equal(compat.host_family, "unknown");
  assert.equal(compat.kernel.qualified, true);
  assert.equal(compat.qualified, true);
});

test("NEXT with an unlisted version fails both qualification checks", () => {
  const resources = makeResources(path.join(TMP, "c-next-old"));
  const base = seedHost(path.join(resources, "app", "node_modules", "@deepseek-ai"), { version: "0.2.0" });
  const compat = compatibility(base);
  assert.equal(compat.kernel.qualified, false);
  assert.equal(compat.qualified, false);
  assert.equal(compat.level, "unverified");
});

/* ---------------- 2. Fallbacks must preserve missing-component diagnostics for the preferred app ---------------- */

test("when app lacks @deepseek-ai, return its expected path without falling back to the unpacked copy", () => {
  const resources = makeResources(path.join(TMP, "s-scope-missing"));
  // The preferred app directory exists but lacks @deepseek-ai.
  fs.mkdirSync(path.join(resources, "app"), { recursive: true });
  // The fallback contains a usable copy, as in the owner's reproduction.
  seedHost(path.join(resources, "app.asar.unpacked", "node_modules", "@deepseek-ai"));

  const host = inst.diagnosticHost({
    env: {},
    reader: fs,
    diskReader: fs,
    resourcesPath: resources,
    electron: "44.7.0",
    argv: [],
  });
  assert.equal(
    same(host, path.join(resources, "app", "node_modules", "@deepseek-ai")),
    true,
    "Resolution must stop at the expected path in the preferred app directory",
  );
  assert.ok(!norm(host).includes("app.asar.unpacked"), "Must not fall back to the unpacked directory");
});

test("when @deepseek-ai in app lacks lib, keep that copy even if the unpacked copy is complete", () => {
  const resources = makeResources(path.join(TMP, "s-partial"));
  seedHost(path.join(resources, "app", "node_modules", "@deepseek-ai"), { withLib: false });
  seedHost(path.join(resources, "app.asar.unpacked", "node_modules", "@deepseek-ai"));

  const host = inst.diagnosticHost({
    env: {},
    reader: fs,
    diskReader: fs,
    resourcesPath: resources,
    electron: "44.7.0",
    argv: [],
  });
  assert.equal(same(host, path.join(resources, "app", "node_modules", "@deepseek-ai")), true);
  assert.ok(!norm(host).includes("app.asar.unpacked"));

  const compat = compatibility(host);
  assert.equal(compat.layout_found, false, "A missing lib directory must be reported as a missing layout");
  assert.equal(compat.level, "no-host");
});

test("a complete app resolves to the physical app directory as usual", () => {
  const resources = makeResources(path.join(TMP, "s-full"));
  const base = seedHost(path.join(resources, "app", "node_modules", "@deepseek-ai"));
  const host = inst.diagnosticHost({
    env: {},
    reader: fs,
    diskReader: fs,
    resourcesPath: resources,
    electron: "44.7.0",
    argv: [],
  });
  assert.equal(same(host, base), true);
});

/* ---------------- 3. Preserve the cause of read errors ---------------- */

test("probeAiBase reports EACCES as unreadable and retains the error code", () => {
  const fake = {
    statSync() {
      const error = new Error("EAccess denied");
      error.code = "EACCES";
      throw error;
    },
  };
  const probe = inst.probeAiBase("/some/host", fake);
  assert.equal(probe.usable, false);
  assert.equal(probe.reason, "unreadable");
  assert.equal(probe.code, "EACCES");
  assert.match(probe.error, /denied/);
});

test("probeAiBase reports ENOENT as missing", () => {
  const fake = {
    statSync() {
      const error = new Error("no such file");
      error.code = "ENOENT";
      throw error;
    },
  };
  const probe = inst.probeAiBase("/some/host", fake);
  assert.equal(probe.reason, "missing");
  assert.equal(probe.code, "ENOENT");
});

test("resolveInstance reports the specific read error for an unreadable DSH_BASE", () => {
  const base = seedHost(path.join(TMP, "r-eacces"));
  const real = fs;
  const reader = {
    ...real,
    statSync(target, ...rest) {
      if (String(target).includes("dsh-agent-instructions")) {
        const error = new Error("EIO while reading");
        error.code = "EIO";
        throw error;
      }
      return real.statSync(target, ...rest);
    },
  };
  const resolved = inst.resolveInstance({ env: { DSH_BASE: base }, reader, argv: [] });
  assert.equal(resolved.resolved, false);
  assert.equal(resolved.probe.reason, "unreadable");
  assert.equal(resolved.probe.code, "EIO");
  assert.match(resolved.reason, /cannot be read/);
  assert.match(resolved.reason, /EIO/);
});

/* ---------------- 4. Simulate write failures across platforms without chmod ---------------- */

test("replacing the target with a directory forces a write failure without chmod and prevents applied status", async () => {
  const core = await import(pathToFileURL(PLUGIN + "/lib/core.js").href);
  const home = path.join(TMP, "w-home");
  write(path.join(home, "profiles", "desktop", "package.json"), JSON.stringify({ name: "dsh-profile-desktop" }));
  const savedHome = process.env.DSH_HOME;
  const savedBase = process.env.DSH_BASE;
  process.env.DSH_HOME = home;
  try {
    const aiBase = seedHost(path.join(TMP, "w-host", "node_modules", "@deepseek-ai"));
    const patch = core.ALL_PATCHES.find((p) => p.id === 1);
    const target = path.join(aiBase, "dsh-agent-instructions", "lib", "index.js");
    const original = patch.replacements[0].pattern + ";";
    write(target, original);
    // Replacing the file with a directory of the same name forces a write failure on every platform.
    fs.rmSync(target);
    fs.mkdirSync(target);
    process.env.DSH_BASE = aiBase;

    let status = null;
    try {
      const run = await core.applyPatchesAllHosts([patch], {});
      status = run.report[0].status;
    } catch (error) {
      status = "throw:" + (error.code || error.message);
    }
    assert.notEqual(status, "applied", "A failed write must never report applied");
    assert.equal(fs.statSync(target).isDirectory(), true, "The target must stay intact after a failure");
  } finally {
    if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome;
    if (savedBase === undefined) delete process.env.DSH_BASE; else process.env.DSH_BASE = savedBase;
  }
});
