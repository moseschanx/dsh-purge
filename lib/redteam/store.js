import { pauseState } from "../pause-state.mjs";
/**
 * RedTeam asset store — Cordis Host plugin shell
 *
 * Responsibility: publish {@link RedteamStore} as the process-scoped service `ctx.redteam`, for
 *   · the client UI (via the dsh-redteam-ui HTTP bridge)
 *   · each role agent's tool row (preset plane, injected with ctx.redteam)
 * to read the same SQLite fact store.
 *
 * Plane: host. Asset data must be shared across sessions with later vuln-detection, exploitation
 * and intranet agents, so the service instance must be process-wide, not per-preset.
 *
 * Zero external dependencies: only node: built-ins, since profiles may not resolve node_modules.
 */
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { RedteamStore } from './store-core.js'

/** Cordis plugin name. */
export const name = 'redteam-store'

/** No hard dependencies: the data layer activates on its own. */
export const inject = []

/**
 * Resolve the data root: explicit config > REDTEAM_HOME > $DSH_HOME/redteam.
 * The composition layer usually passes an absolute path via `!!js dshHomePath('redteam')`.
 */
function resolveRoot(config) {
  if (config && typeof config.root === 'string' && config.root.length > 0) return config.root
  if (process.env.REDTEAM_HOME) return process.env.REDTEAM_HOME
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'redteam')
}

/**
 * This plugin's own package name and version (for the UI's version + auto-update display).
 *
 * Why both locations are tried: the marketplace package `dsh-redteam-mode` keeps package.json next to
 * this file (generated lib/); when this package is mounted on its own it is one level up. If neither is readable, return null —
 * the UI shows "version unknown" and nothing breaks.
 */
function readSelfPackage() {
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
      if (pkg && typeof pkg.name === 'string' && typeof pkg.version === 'string') {
        return {
          name: pkg.name,
          version: pkg.version,
          description: typeof pkg.description === 'string' ? pkg.description : '',
          homepage: typeof pkg.homepage === 'string' ? pkg.homepage : null,
        }
      }
    } catch { /* try the next candidate */ }
  }
  return null
}

/**
 * @param ctx - Plugin context.
 * @param config - `{ root?: string }`。
 */
export function apply(ctx, config = {}) {
  if (pauseState(ctx).paused) return;
  const root = resolveRoot(config)
  const store = new RedteamStore(root)
  /* Package identity is attached to the store: the UI bridge (redteam-ui) reads its version
     display and update logic from here, so nothing hard-codes the version in the build. */
  const self = readSelfPackage()
  if (self !== null) {
    try { store.plugin = Object.freeze(self) } catch { /* ignore */ }
  }

  // The service closes when the fiber unloads: all SQLite handles are released in one place.
  ctx.effect(() => () => store.close())

  ctx.provide('redteam', store)
}

export { RedteamStore }
