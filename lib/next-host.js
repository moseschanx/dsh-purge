/**
  * The DSH NEXT host family (third-party desktop shell `dsh-desktop-next`).
 *
  * Design constraints (from review comments):
  *  1. Trust only package evidence: the root `package.json` must have `name` + `main`; never look at the exe filename;
  *  2. Completely separate from the official `@deepseek-ai/dsh-desktop-host` family; it does not enter
  *     the `QUALIFIED_HOST_VERSIONS` qualification check, and does not change the failure semantics of the official path;
  *  3. Layout differences are documented here: NEXT's `@deepseek-ai` is at the app root `node_modules/`,
  *     without the official `dsh/node_modules/` prefix.
 */
import path from "node:path";

export const NEXT_FAMILY = Object.freeze({
  id: "dsh-desktop-next",
  product: "DSH NEXT",
   // Separate family: patch anchors have not been regression-tested one by one, so it does not take part in official qualified judgment
  qualified: false,
});

 /** Whether this package.json belongs to the NEXT family (third-party desktop shell). */
export function isNextPackage(meta) {
  return Boolean(meta) && meta.name === NEXT_FAMILY.id;
}

 /** Convert the root package.json into an identity object; the return shape matches the official identity. */
export function nextIdentity(meta) {
  if (!isNextPackage(meta)) return null;
  return {
    kind: "next",
    family: NEXT_FAMILY.id,
    product: NEXT_FAMILY.product,
    package: meta.name,
    version: typeof meta.version === "string" ? meta.version : "",
  };
}

 /** NEXT's @deepseek-ai can only be in these two locations (the unpacked directory takes precedence over the archive bypass). */
export function nextAiBaseCandidates(resources) {
  if (!resources) return [];
  return [
    path.join(resources, "app", "node_modules", "@deepseek-ai"),
    path.join(resources, "app.asar.unpacked", "node_modules", "@deepseek-ai"),
  ];
}

 /** NEXT's official CLI repair location (used to decide "whether the repair is really not applicable"). */
export function nextCliShim(resources) {
  return resources ? path.join(resources, "runtime", "cli", "bin", "dsh") : "";
}

/**
  * CLI repair conclusion. NEXT has no official `runtime/cli/bin/dsh` shim:
  *  - no shim → clearly notApplicable, and `ok` stays false (we really did not repair or verify it);
  *  - a shim unexpectedly exists → this is an unknown variant; treat it as a failure and let the caller stop the handoff.
  * Never return `ok: true` to express "skipped".
 */
export function nextCliRepairVerdict({ shimExists = false } = {}) {
  if (shimExists) {
    return {
      ok: false,
      notApplicable: false,
      status: "unsupported_family",
      reason: "next_family_cli_shim_present_but_unsupported",
    };
  }
  return {
    ok: false,
    notApplicable: true,
    status: "not_applicable",
    reason: "next_family_has_no_runtime_cli",
  };
}
