/**
 * Validation and normalization before writing to the store (zero dependencies).
 *
 * Extracted from core.js as its own module: these functions decide "which values
 * may enter the store", and they are the security boundary (path traversal,
 * invalid enums). They deserve their own place, their own review, and their own
 * tests.
 */

import { assertWithinRoots } from '../path-boundary.js'

export const WEBSHELL_TYPES = ['behinder', 'godzilla', 'antSword', 'antsword', 'custom']
export const WEBSHELL_STATUSES = ['online', 'offline', 'dead', 'unknown']

/**
 * Normalize the shell type: case-insensitive, with English aliases for the
 * Chinese product names (Behinder / Godzilla / AntSword).
 * If it cannot be recognized it throws instead of silently storing the raw value —
 * the panel's "user cannot connect" red flag and the session page's connection
 * password copy both judge by this field; storing a misspelled value raises no
 * error, it only makes those two checks silently stop working.
 * @param value - raw value (may be empty).
 * @returns the normalized value or null (empty is valid = undeclared).
 */
export function normalizeShellType(value) {
  const raw = value === undefined || value === null ? '' : String(value).trim()
  if (raw === '') return null
  const lower = raw.toLowerCase()
  if (/behinder|ice scorpion/.test(lower)) return 'behinder'
  if (/godzilla/.test(lower)) return 'godzilla'
  if (/antsword/.test(lower)) return 'antSword'
  if (lower === 'custom' || lower === 'custom-shell' || /custom|self-developed|in-house/i.test(raw)) return 'custom'
  throw new Error("invalid webshell shell_type: " + JSON.stringify(value)
    + ". The delivery requirement is **a Behinder shell (behinder) / a Godzilla shell (godzilla)** (the user has to be able to connect on their own); "
    + 'for any other type use custom (temporary relay only; the panel marks it "user cannot connect").')
}

/** Normalize the shell status (the UI displays the three states online/offline/unknown). */
export function normalizeShellStatus(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  const aliases = { up: 'online', alive: 'online', down: 'offline', failed: 'offline', removed: 'dead' }
  const normalized = aliases[raw] || raw
  if (normalized === '') return 'online'
  if (!WEBSHELL_STATUSES.includes(normalized)) {
    throw new Error("invalid webshell status: " + JSON.stringify(value) + ". The only valid values are " + WEBSHELL_STATUSES.join(" / ") + ".")
  }
  return normalized
}


/**
 * The path must stay inside an allowed root (directory traversal guard).
 *
 * Why this is needed: `readAttackFile` / `pocGet` read the **path column in the
 * database**, and that column is written by the agent itself through
 * `addAttackFile` / `savePoc` — in other words, untrusted input. Once it is set to
 * `/etc/passwd` or `~/.ssh/id_rsa`, one click in the panel reads that file into the
 * browser. `deletePoc` already had a startsWith guard, but the read and write paths
 * did not; this fills the gap with one shared implementation.
 * @param target - the path to validate.
 * @param allowedRoots - the allowed roots (array).
 * @returns the normalized absolute path.
 * @throws throws when out of bounds (callers treat it as "not found"; do not
 * silently return the contents).
 */
export function assertPathWithin(target, allowedRoots) {
  return assertWithinRoots(target, allowedRoots)
}
