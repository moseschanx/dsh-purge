/**
 * Plugin-level settings (zero dependencies): currently just one item — **the cap on
 * concurrently running agents**.
 *
 * Why not an environment variable: `REDTEAM_MAX_AGENTS` can only be set before launch,
 * so every change needs a restart of dsh web; yet "how many agents to run at once" is the
 * item tuned most often, and it should be editable straight from the panel.
 * So we write a JSON file at the root of the fact store: `$DSH_HOME/redteam/settings.json`.
 *
 * Precedence: settings.json → environment variable `REDTEAM_MAX_AGENTS` → default 3.
 * The tool side (the redteam_agent_slot gate) and the panel side (the "Agents" page) read
 * the same file, so the two sides do not drift apart.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from './atomic-write.js'
import { join } from 'node:path'

/** Default concurrency cap (the user's rule: 3 execution agents by default across the project). */
export const DEFAULT_MAX_AGENTS = 3

/** Hard cap: more will not go any faster — the concurrency/rate limit of a single API key arrives first and only disturbs the test. */
export const MAX_AGENTS_LIMIT = 10

/** Path of the settings file (same root as the fact store; backed up/migrated with it). */
export function settingsPathOf(root) {
  return join(String(root || '.'), 'settings.json')
}

/** Read all settings (missing or corrupt both yield an empty object; never throws). */
export function readSettings(root) {
  try {
    if (!existsSync(settingsPathOf(root))) return {}
    const parsed = JSON.parse(readFileSync(settingsPathOf(root), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch { return {} }
}

/** Merge and write several settings, returning the full settings after the write. */
export function writeSettings(root, patch) {
  const next = Object.assign({}, readSettings(root), patch)
  mkdirSync(String(root || '.'), { recursive: true })
  atomicWriteFileSync(settingsPathOf(root), JSON.stringify(next, null, 2) + '\n')
  return next
}

/** Clamp any input to an integer in [1, MAX_AGENTS_LIMIT]. */
export function clampMaxAgents(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return DEFAULT_MAX_AGENTS
  return Math.min(Math.max(n, 1), MAX_AGENTS_LIMIT)
}

/**
 * The concurrency cap currently in effect.
 * @param root - root of the fact store (`ctx.redteam.root`).
 * @param env - environment table (for test injection).
 * @returns the effective integer cap.
 */
export function maxAgentsOf(root, env = process.env) {
  const fromFile = Number(readSettings(root).maxAgents)
  if (Number.isFinite(fromFile) && fromFile > 0) return clampMaxAgents(fromFile)
  const fromEnv = Number(env && env.REDTEAM_MAX_AGENTS)
  if (Number.isFinite(fromEnv) && fromEnv > 0) return clampMaxAgents(fromEnv)
  return DEFAULT_MAX_AGENTS
}

/** Save the concurrency cap, returning the value actually in effect. */
export function saveMaxAgents(root, value) {
  const applied = clampMaxAgents(value)
  writeSettings(root, { maxAgents: applied })
  return applied
}

/** Where the current setting came from (the panel must say so honestly, to avoid the illusion that "I changed it but nothing happened"). */
export function maxAgentsSourceOf(root, env = process.env) {
  const fromFile = Number(readSettings(root).maxAgents)
  if (Number.isFinite(fromFile) && fromFile > 0) return 'settings'
  const fromEnv = Number(env && env.REDTEAM_MAX_AGENTS)
  if (Number.isFinite(fromEnv) && fromEnv > 0) return 'env'
  return 'default'
}
