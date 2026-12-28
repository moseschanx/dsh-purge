import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create } from "react-test-renderer";
import * as locale from "../src/shared/locale.js";

// Transform one component file at a time. Never resolve the panel dependency
// tree or load the host. Only the supplied stubs and real locale are available.
function isolated(name, stubs) {
  const file = new URL("../src/components/" + name + ".js", import.meta.url);
  const { code } = transformSync(readFileSync(file, "utf8"), { format: "cjs" });
  const module = { exports: {} };
  const imports = new Map(
    Object.entries({
      "../shared/locale.js": locale,
      "../shared/react.js": { ...React, h: React.createElement },
      ...stubs,
    }),
  );
  runInNewContext(
    code,
    {
      module,
      require: (id) => imports.get(id) ?? {},
      __PANEL_VERSION__: "test",
    },
    { filename: name },
  );
  return module.exports;
}

afterEach(() => locale.setTranslate(undefined));
const { StatusStrip, LayoutNotice, VersionNotice } = isolated("page", {
  "./primitives.js": { HelpTip: ({ children }) => children },
  "./patch-status.js": { patchEvidence: () => ({ kind: "unknown" }) },
});
const render = (component, info) =>
  renderToStaticMarkup(React.createElement(component, { info }));

test("host language switches refresh the compatibility tip and layout notices", () => {
  let lang = locale.en;
  locale.setTranslate((key) => lang[key]);
  const compat = {
    compatibility: {
      level: "qualified",
      message:
        "DSH 0.3.0-rc.4 passed regression tests for each patch anchor. You can apply now. A backup is created automatically before writing.",
    },
  };
  const electron = {
    host_layout: {
      note: "The service starts from app.asar. This does not confirm that files from the unpacked directory were loaded. runtime/bin was not found.",
    },
  };
  const tauri = {
    host_layout: {
      family: "tauri",
      note: "Tauri Desktop: Verified DSH 1.2 and the CLI entry point in the managed archive. This read-only check inspects the current entry point and does not replace the archive.",
    },
  };
  for (lang of [locale.en, locale.zh, locale.en]) {
    assert.match(render(StatusStrip, compat), /0\.3\.0-rc\.4 passed regression/);
    assert.match(
      render(LayoutNotice, electron),
      /app\.asar.*does not confirm.*runtime\/bin was not found/,
    );
    assert.match(render(LayoutNotice, tauri), /Verified DSH 1\.2/);
  }
});

test("status failures show translated notices and escape unknown dynamic details", () => {
  locale.setTranslate((key) => locale.en[key]);
  assert.match(
    render(VersionNotice, {
      ok: false,
      error:
        "Cannot reach the API. Check that DSH is running, then press Ctrl+F5",
    }),
    /press Ctrl\+F5\. Host/,
  );
  assert.match(
    render(VersionNotice, { ok: false, error: "<file> & {error}" }),
    /&lt;file&gt; &amp; \{error\}/,
  );
});

test("compaction alert translates a mock warning again when the locale changes", async () => {
  let lang = locale.en;
  locale.setTranslate((key) => lang[key]);
  const { CompactionGuardSection } = isolated("compaction-guard", {
    "../api/client.js": {
      apiJson: async () => ({ warning: "Invalid session ID.", mode: "off" }),
    },
    "../state/session-context.js": { useCurrentSessionId: () => null },
    "./patch-status.js": { Switch: () => null },
    "./primitives.js": { Btn: () => null },
  });
  let tree;
  const view = () =>
    React.createElement(CompactionGuardSection, { active: false });
  try {
    await act(async () => {
      tree = create(view());
    });
    const alert = () => tree.root.findByProps({ role: "alert" }).children[0];
    assert.equal(alert(), "Invalid session ID.");
    lang = locale.zh;
    act(() => tree.update(view()));
    assert.equal(alert(), "Invalid session ID.");
  } finally {
    act(() => tree?.unmount());
  }
});
