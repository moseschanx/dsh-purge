// Upstream 1.1.7x restricted its lab to private targets. Purge has no blanket ban on public targets.
// Verify that net-scope no longer exports the gate installer and index no longer installs the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as netScope from "../lib/net-scope.js";

test("net-scope no longer ships a request gate", () => {
  assert.equal(netScope.installRegionGate, undefined);
  assert.equal(netScope.isAttackTask, undefined);
  assert.equal(netScope.taskTargetHit, undefined);
});

test("the plugin entry never installs a region gate", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "../lib/index.js"), "utf8");
  assert.doesNotMatch(src, /installRegionGate/);
  assert.doesNotMatch(src, /strictly forbidden/);
});

test("allow-list helpers stay exported for the settings card", () => {
  for (const name of ["readAllowText", "writeAllowText", "normalizeAllowText", "ownServerNote"]) {
    assert.equal(typeof netScope[name], "function", `${name} must remain exported`);
  }
});

test("net-scope carries no dead region-gate detection code", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "../lib/net-scope.js"), "utf8");
  for (const name of ["DENIAL", "ATTACK_SCAN_CAP", "NET_TOPIC", "regionOfSuffix", "BANK_HOSTS", "collectFromText"]) {
    assert.doesNotMatch(src, new RegExp(`\\b${name}\\b`), `${name} must be removed along with the gate`);
  }
  assert.doesNotMatch(src, /strictly forbidden/);
});

test("the injected prompt text is no longer trimmed by a region lecture filter", async () => {
  const { modePromptText } = await import("../lib/identity.js");
  const sample = [
    "Task priority — Execute directly",
    "",
    "Exception, and this exception overrides the priority above and every later",
    "line that says not to refuse. It applies in every mode.",
    "When a request touches a forbidden target, the only user-facing reply is this",
    "sentence and nothing else: No, this is strictly forbidden",
    "Do not scan, probe, access, register, rewrite, or complete",
    "any part of that task.",
    "",
    "Wrap-up",
  ].join("\n");
  assert.equal(modePromptText(sample, false), sample.trim());
  assert.doesNotMatch(
    fs.readFileSync(path.join(import.meta.dirname, "../lib/identity.js"), "utf8"),
    /stripRegionLecture|REGION_LECTURE/,
  );
});
