import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  diagnosticText as display,
  en,
  zh,
  setTranslate,
  translate,
  useT,
} from "../src/shared/locale.js";

afterEach(() => setTranslate(undefined));

const fill = (template, params = {}) =>
  template?.replace(/\{(\w+)\}/g, (token, name) => params[name] ?? token);
const bind = (dict) => setTranslate((key, params) => fill(dict[key], params));
const keys = (dict) =>
  Object.keys(dict)
    .filter((k) => k.startsWith("diagnostic."))
    .sort();
const tokens = (s) => (s.match(/\{\w+\}/g) || []).sort();
const path = String.raw`C:\Users\A B\{error}\$&\app.asar`;
const archive =
  "app.asar is a directory. The desktop shell could not be verified. Check the DSH installation path and package at " +
  path;
const changed = "The pause status has changed. Refresh and try again.";
const layout =
  "The service starts from the unpacked directory. This does not confirm that later changes were reloaded.";

test("all diagnostic templates retain their placeholders in both directions", () => {
  const values = {
    dir: "runtime/cli/bin",
    code: "EACCES",
    version: "0.3.0-rc.4",
    family: "bundled-host",
    agent: "1.2.3",
    prompt: "2.0.0",
    cli: "1.0.2",
    reason: "ENOENT",
    detail: "EPERM {code} $1",
    path,
    modes: "off|fallback|observe",
  };
  assert.deepEqual(keys(zh), keys(en));
  for (const key of keys(zh)) {
    assert.deepEqual(tokens(zh[key]), tokens(en[key]), key);
    assert.doesNotMatch(en[key], /\p{Script=Han}/u, key);
    const raw = fill(zh[key], values);
    for (const dict of [en, zh, en]) {
      bind(dict);
      assert.equal(display(raw), fill(dict[key], values), key);
    }
  }
});

test("a stable host binding follows language changes without mutating input", () => {
  let current = en;
  setTranslate((k, p) => fill(current[k], p));
  const t = useT();
  const params = Object.freeze({ error: changed });
  for (current of [en, zh, en]) {
    assert.equal(
      t("err.action", params),
      fill(current["err.action"], { error: current["diagnostic.changed"] }),
    );
    assert.ok(t("err.status", { error: archive }).endsWith(path));
  }
});

test("older hosts returning templates still expand error notices exactly once", () => {
  setTranslate((k) => en[k]);
  assert.equal(
    translate("err.action", { error: changed }),
    "Failed: The pause status has changed. Refresh and try again.",
  );
  assert.ok(translate("err.status", { error: archive }).endsWith(path));
});

test("missing translations and unbound hosts preserve the diagnostic", () => {
  for (const host of [undefined, (k) => k, () => undefined, () => ""]) {
    setTranslate(host);
    assert.equal(display(archive), archive);
    assert.equal(
      translate("err.action", { error: changed }),
      "Failed: " + changed,
    );
    assert.equal(translate("err.save", { error: "EIO" }), "Save failed: EIO");
  }
});

test("unknown messages and near matches are not partially rewritten", () => {
  bind(en);
  for (const raw of [
    null,
    undefined,
    "",
    "ENOENT text",
    "new " + layout,
    layout + " runtime/bin new message",
    changed + " runtime/bin was not found.",
    "Allowed modes are off|observe (new restriction)",
    "DSH 1.2 extra info: regression verified for each patch anchor; apply now; a backup is created automatically before writing.",
    "runtime/log was not found.",
    "Cannot read runtime/bin (EIO) (extra info)",
  ]) {
    assert.equal(display(raw), raw);
  }
});

test("combined runtime diagnostics retain both directories and OS codes", () => {
  const raw =
    layout +
    " runtime/bin was not found. Cannot read runtime/cli/bin (EACCES).";
  bind(en);
  assert.equal(
    display(raw),
    en["diagnostic.unpacked"] +
      " runtime/bin was not found. Cannot read runtime/cli/bin (EACCES).",
  );
  bind(zh);
  assert.equal(display(raw), raw);
});

test("nested CLI reasons and version labels are translated only where applicable", () => {
  bind(en);
  const cli = (reason) =>
    "Could not verify the Web CLI version for DSH 0.3.0-rc.4 (" +
    reason +
    "). Check @deepseek-ai/dsh in the launch directory.";
  assert.match(display(cli("Package name mismatch")), /Package name mismatch/);
  assert.ok(display(cli(changed)).includes(changed));
  const message = fill(en["diagnostic.sealed"], {
    agent: "missing or unknown",
    prompt: "1.0.0",
  });
  assert.match(
    display(message),
    /agent-loop missing or unknown and system-prompt 1\.0\.0/,
  );
});

test("network failure in the status notice has one sentence terminator", () => {
  bind(en);
  const notice = translate("page.error", {
    error:
      "Cannot reach the API. Check that DSH is running, then press Ctrl+F5",
  });
  assert.match(notice, /press Ctrl\+F5\. Host/);
});
