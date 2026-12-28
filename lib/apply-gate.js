// Keep the 1.7.27 export for existing callers. Manual entry points import
// the guard directly so that an older cached gate cannot omit it.
export { manualApplyProfileError } from "./manual-apply-profile.js";

/**
 * Check CLI repair status before replacing the archive.
 *
 * Previously, `repairOfficialCliAfterUnpack()` used `ok===true` for both successful and unnecessary repairs.
 * Third-party hosts had to report a fictitious `ok:true` to proceed with archive replacement.
 * The gate now distinguishes these outcomes.
 *  - `ok === true`            Repair succeeded.
 *  - `notApplicable === true` No repair applies. Proceed without one.
 *  - Anything else            Repair failed. Keep the archive and cancel replacement.
 */

export function cliRepairBlocksApply({ handoff = null, sealed = false, cliRepair = null } = {}) {
  if (!handoff || !sealed) return false;
  if (!cliRepair) return true;
  if (cliRepair.ok === true) return false;
  if (cliRepair.notApplicable === true) return false;
  return true;
}

/** Normalize the status for the panel and logs so a skipped repair never appears as a success. */
export function describeCliRepair(cliRepair = null) {
  if (!cliRepair) return { state: "missing", ok: false, notApplicable: false };
  if (cliRepair.ok === true) return { ...cliRepair, state: "repaired" };
  if (cliRepair.notApplicable === true) return { ...cliRepair, state: "not_applicable" };
  return { ...cliRepair, state: "failed" };
}
