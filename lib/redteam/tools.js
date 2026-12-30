/**
 * The RedTeam agent tool set (preset plane)
 *
 * These rows only register model-visible tools on `tools` and publish no services themselves,
 * so they need no isolate realm; what they resolve is the host plane's `ctx.redteam` (the
 * process-level instance published by dsh-redteam-store).
 *
 * Design conventions:
 *   · all writes go through redteam_asset_add / redteam_asset_link; agents never touch SQL directly;
 *   · every finding carries provenance (passive|active) and tool, so the source labels in the UI stay trustworthy;
 *   · **targets are isolated per root session**: the binding key is the session's root ancestor id,
 *     and child agents inherit the parent session's target through `session.header.parentSession` —
 *     parallel sessions never write into each other, and a report can no longer be polluted by
 *     another target's results (the global "current target" pointer before v0.9.0 was exactly
 *     the source of that cross-writing);
 *   · hard concurrency constraint: `redteam_agent_slot` uses the real running count from
 *     `ctx.subagents.listChildren` to hold "at most 3 execution agents per target", refusing
 *     outright when exceeded instead of relying on the prompt's good behaviour.
 */
import { createRequire } from 'node:module'
import { existsSync, realpathSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { within } from '../path-boundary.js'
import { ROLE_TITLES, PLANNER_ROLE, ROLE_ORDER } from './store-core.js'
/* Skill availability judging has a single implementation: the panel's "Skill library" tab and this file share it (see that file's header comment) */
import { bundledSkillSummaries, checkSkill, summarizeSkills, expandSkillPath, redteamSummariesForCheck } from './skill-availability.js'
import {
  loadPlatformConfig,
  mergeConfigEnv,
  platformSummary,
  toolkitDirOf,
} from './platform-config.js'
import { maxAgentsOf, DEFAULT_MAX_AGENTS, MAX_AGENTS_LIMIT } from './settings.js'
import { EvidenceLedger, UnknownRegistry } from './evidence-ledger.mjs'

/**
 * link: the source package does not sit inside the profile's node_modules tree, so a static
 * import of `@deepseek-ai/dsh-tools` would fail to resolve → the preset row's fiber is
 * undefined (never started) → the whole "red team mode" is filtered out of the dropdown.
 * Here we createRequire from the running dsh / profile path.
 */
function addCandidate(list, pkg) {
  if (!pkg) return
  const norm = String(pkg).replace(/\\/g, '/')
  if (!list.includes(norm)) list.push(norm)
}

// Electron supplies the running entry. argv[2] is caller data and is never a module root.
function desktopDefineTool(entry) {
  const root = realpathSync(resolve(dirname(entry), '..', '..'))
  const pkg = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  if (!within(root, realpathSync(entry)) || !within(root, realpathSync(pkg)) ||
      JSON.parse(readFileSync(pkg, 'utf8')).name !== '@deepseek-ai/dsh') {
    throw Error('invalid desktop host')
  }
  const hostRequire = createRequire(pkg)
  const resolved = realpathSync(hostRequire.resolve('@deepseek-ai/dsh-tools'))
  const modules = join(root, 'node_modules')
  if (!within(modules, resolved)) throw Error('framework resolved outside desktop host')
  const mod = hostRequire(resolved)
  const fn = mod?.defineTool ?? mod?.default?.defineTool
  if (typeof fn !== 'function') throw Error('desktop framework does not export defineTool')
  return fn
}

function considerBin(list, bin) {
  if (!bin) return
  let text = String(bin).replace(/\\/g, '/')
  try { text = realpathSync(bin).replace(/\\/g, '/') } catch { /* if it cannot be resolved, use the original path */ }
  const needle = '/node_modules/@deepseek-ai/dsh/'
  const at = text.lastIndexOf(needle)
  if (at >= 0) addCandidate(list, text.slice(0, at + needle.length - 1) + '/package.json')
  const nm = text.lastIndexOf('/node_modules/')
  if (nm >= 0) addCandidate(list, join(text.slice(0, nm), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const dir = dirname(text)
  // A user-owned copy keeps the official layout but is no longer nested under
  // node_modules/@deepseek-ai/dsh. Resolve from its verified package/bin pair.
  const ownPackage = join(dir, '..', 'package.json')
  try {
    const pkg = JSON.parse(readFileSync(ownPackage, 'utf8'))
    const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh
    if (pkg.name === '@deepseek-ai/dsh' && typeof entry === 'string'
      && realpathSync(resolve(dirname(ownPackage), entry)).replace(/\\/g, '/') === text) addCandidate(list, ownPackage)
  } catch { /* other launcher layouts below */ }
  /* npm's global argv is often …/bin/dsh, with the real package in the sibling lib/node_modules. */
  addCandidate(list, join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addCandidate(list, join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
}

function loadDefineTool() {
  const entry = process.argv[1]
  if (entry && /[/\\]out[/\\]main[/\\]host\.js$/i.test(entry)) {
    try { return desktopDefineTool(entry) }
    catch (cause) { throw new Error('dsh-purge/redteam/tools: cannot resolve @deepseek-ai/dsh-tools from host', { cause }) }
  }
  const candidates = []
  try { considerBin(candidates, process.argv[1]) } catch { /* ignore */ }
  try { considerBin(candidates, process.env.PURGE_DSH_CLI) } catch { /* ignore */ }
  const homes = [process.env.DSH_HOME, join(homedir(), '.dsh')].filter(Boolean)
  for (const home of homes) {
    addCandidate(candidates, join(home, 'package.json'))
    for (const profile of ['web', 'desktop', 'default']) {
      addCandidate(candidates, join(home, 'profiles', profile, 'package.json'))
      addCandidate(candidates, join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  addCandidate(candidates, join(process.cwd(), 'package.json'))
  addCandidate(candidates, join('D:', 'DeepSeek Harness', 'npm-global', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  for (const pkg of candidates) {
    try {
      if (!pkg || !existsSync(pkg)) continue
      const mod = createRequire(pkg)('@deepseek-ai/dsh-tools')
      const fn = mod && (mod.defineTool || (mod.default && mod.default.defineTool))
      if (typeof fn === 'function') return fn
    } catch { /* try next */ }
  }
  throw new Error('dsh-purge/redteam/tools: cannot resolve @deepseek-ai/dsh-tools from host')
}

const defineTool = loadDefineTool()

/** Cordis plugin name. */
export const name = 'dsh-purge-redteam-tools'

/** Hard dependency on the tool registry; `redteam` is published on the host plane by the store and fetched softly inside the preset domain. */
export const inject = ['tools']

/** Root session id → engagementId binding (stable within a session; re-bound by the agent after a process restart). */
const bindings = new Map()
let activeToolCalls = 0

/** Concurrency gate: root session id → Map(child agent key → reservation timestamp). Released automatically when the child agent finishes. */
const reservations = new Map()

/** FIFO cap: long sessions would accumulate dead session ids, so cap them. The oldest entry is evicted (FIFO, approximately LRU). */
const BINDINGS_CAP = 500
const RESERVATIONS_CAP = 500
function capMap(m, cap) {
  const origSet = m.set.bind(m)
  m.set = (k, v) => {
    if (!m.has(k) && m.size >= cap) {
      const first = m.keys().next().value
      if (first !== undefined) m.delete(first)
    }
    return origSet(k, v)
  }
}
capMap(bindings, BINDINGS_CAP)
capMap(reservations, RESERVATIONS_CAP)

/** Concurrency cap: read fresh on every call from settings.json → REDTEAM_MAX_AGENTS → default 3. */
function maxAgentsNow(ctx) {
  const root = (() => { try { return ctx.redteam.root } catch { return undefined } })()
  return maxAgentsOf(root, process.env)
}

/** The session resolution result for one call. */
function sessionInfoOf(exec) {
  const agent = exec && exec.agent
  const session = agent && agent.session
  if (session === undefined || session === null) return {}
  const id = session.id === undefined ? undefined : String(session.id)
  let parentId
  try {
    const header = session.header
    parentId = header && header.parentSession !== undefined && header.parentSession !== null
      ? String(header.parentSession)
      : undefined
  } catch { parentId = undefined }
  return { id: id, parentId: parentId, session: session }
}

/** Session id (for older call sites). */
function sessionOf(exec) {
  return sessionInfoOf(exec).id
}

/**
 * Resolve the "root session": walk up parentSession to the topmost session id.
 * Child agents dispatched by a main session therefore share one binding key, while **different
 * main sessions are naturally isolated from each other**.
 * The session ids along the way are returned too, so the binding can be cached on the child
 * session.
 */
function resolveRootSession(session) {
  const chain = []
  let cur = session
  let guard = 0
  while (cur !== undefined && cur !== null && guard < 64) {
    const info = sessionInfoOf({ agent: { session: cur } })
    if (info.id === undefined) break
    chain.push(info.id)
    if (info.parentId === undefined || info.parentId === '') break
    let parent
    try {
      const store = cur.store
      parent = store && typeof store.get === 'function' ? store.get(info.parentId) : undefined
    } catch { parent = undefined }
    if (parent === undefined || parent === null) {
      /* the parent session is not in memory (reclaimed / cold start): the parent id itself is the stable root key */
      return { rootId: info.parentId, chain: chain.concat([info.parentId]) }
    }
    cur = parent
    guard += 1
  }
  return { rootId: chain.length > 0 ? chain[chain.length - 1] : undefined, chain: chain }
}

/** Binding key + session chain. */
function bindingKeyOf(exec) {
  const info = sessionInfoOf(exec)
  if (info.id === undefined) return { rootId: undefined, sessionId: undefined, chain: [] }
  const resolved = resolveRootSession(info.session)
  const rootId = resolved.rootId === undefined ? info.id : resolved.rootId
  return { rootId, sessionId: info.id, chain: resolved.chain }
}

/**
 * Resolve which target this call should act on (session-isolated version).
 *
 * Order: ① explicitly passed → ② the binding on this session/parent chain → ③ the global
 * "current target" pointer (only when no other session holds it; when it is held, throw with a
 * hint to bind explicitly — **never write silently into someone else's store**).
 *
 * Throwing rather than "picking one at random" is deliberate: picking the wrong target with
 * parallel sessions means writing organization A's results into organization B's store and
 * showing B's data in A's report (which is exactly why sessions are isolated).
 */
function resolveEngagement(store, exec, explicit) {
  if (typeof explicit === 'string' && explicit.length > 0) return explicit
  const { rootId, sessionId, chain } = bindingKeyOf(exec)
  const keys = Array.from(new Set([rootId, sessionId, ...chain].filter(Boolean)))
  for (const key of keys) {
    const bound = bindings.get(key)
    if (typeof bound === 'string' && bound.length > 0) return bound
  }
  if (typeof store.activeEngagementId === 'function') {
    const active = store.activeEngagementId()
    if (active !== undefined) {
      const holder = Array.from(bindings.entries()).find(([k, v]) => v === active && !keys.includes(k))
      if (holder !== undefined) {
        throw new Error(
          'this session has no target bound yet, and the global "current target" ' + active + ' is held by another session; '
          + 'to avoid parallel sessions cross-writing the same target store, bind explicitly: redteam_engagement_open (create/open)'
          + ' or redteam_session_bind (bind to an existing target).',
        )
      }
      for (const key of keys) bindings.set(key, active)
      return active
    }
  }
  const list = store.listEngagements()
  if (list.length === 1) {
    for (const key of keys) bindings.set(key, list[0].id)
    return list[0].id
  }
  throw new Error('no target bound yet: call redteam_engagement_open with the target organization name first')
}

/** The current session's binding (used by redteam_session_info and the panel). */
function bindingViewOf(exec) {
  const info = sessionInfoOf(exec)
  const { rootId, chain } = bindingKeyOf(exec)
  return {
    session_id: info.id ?? null,
    parent_session: info.parentId ?? null,
    root_session: rootId ?? null,
    session_chain: chain,
    is_subagent: info.parentId !== undefined,
    bound_engagement: rootId !== undefined ? (bindings.get(rootId) ?? null) : null,
  }
}

/** A comma/whitespace separated list → a deduplicated array. */
function splitList(value) {
  return String(value || '').split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
}

/** Squeeze one asset row into a compact structure the model can read (avoid stuffing raw store data into the context). */
function compactAsset(a) {
  return {
    id: a.id,
    ip: a.ip,
    segment: a.segment_cidr,
    state: a.state,
    name: a.primary_name,
    names: a.names.map((n) => n.name),
    ports: a.ports.filter((p) => p.state === 'open')
      .map((p) => p.port + '/' + p.proto + (p.service ? ' ' + [p.service, p.product, p.version].filter(Boolean).join(' ') : '') + ' [' + p.provenance + ']'),
    fingerprints: a.fingerprints.map((f) => [f.category, f.vendor, f.product, f.version].filter(Boolean).join(' ') + ' [' + f.provenance + ']'),
    passive: a.passive,
    active: a.active,
    /* discovery time: when this asset first entered this store (the panel and the report build their timeline on it) */
    discovered_at: a.discovered_at,
    first_seen: a.first_seen,
    last_seen: a.last_seen,
    test_status: a.test_status,
    priority: a.priority,
  }
}

const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

/** Explanation of the valid role codes (written into tool descriptions so the model does not have to guess). */
const ROLE_HINT = 'role code: ' + ROLE_ORDER.map((r) => '`' + r + '` (' + ROLE_TITLES[r] + ')').join(', ')

function bindKeysOf(exec) {
  const { rootId, sessionId, chain } = bindingKeyOf(exec)
  return Array.from(new Set([rootId, sessionId, ...chain].filter(Boolean)))
}

/** Live concurrency usage: read the number of direct child sessions that are "really running" from the subagents registry. */
async function liveRunningChildren(ctx, rootSessionId) {
  const subagents = ctx.get('subagents')
  if (subagents === undefined || subagents === null || typeof subagents.listChildren !== 'function') {
    return { available: false, running: 0, error: 'the subagents registry is unavailable (the real concurrency cannot be checked, only reservations can be counted)' }
  }
  try {
    const entries = await subagents.listChildren(rootSessionId)
    const rows = Array.isArray(entries) ? entries : []
    const running = rows.filter((e) => e && e.kind === 'child' && e.activity === 'running')
    return {
      available: true,
      running: running.length,
      running_labels: running.map((e) => e.label || e.id).slice(0, 20),
      total_children: rows.filter((e) => e && e.kind === 'child').length,
    }
  } catch (error) {
    return { available: false, running: 0, error: 'failed to list child sessions: ' + (error && error.message ? error.message : String(error)) }
  }
}

/** Reservations (the part not covered by the subagents registry, e.g. just acquired and not started yet). */
function reservationList(rootId) {
  const map = reservations.get(rootId)
  if (map === undefined) return []
  return Array.from(map, ([key, at]) => ({ key, at }))
}

function addReservation(rootId, key) {
  if (!reservations.has(rootId)) reservations.set(rootId, new Map())
  reservations.get(rootId).set(key, Date.now())
}

function dropReservation(rootId, key) {
  const map = reservations.get(rootId)
  if (map === undefined) return false
  if (key === undefined) {
    /* without a key, release only the oldest entry (matching the tool description) — clearing the whole table would release other in-flight reservations too and oversell the slots */
    let oldestKey = null
    let oldestAt = Infinity
    for (const [k, at] of map) {
      if (at < oldestAt) { oldestAt = at; oldestKey = k }
    }
    return oldestKey !== null ? map.delete(oldestKey) : false
  }
  return map.delete(key)
}

/**
 * The agent role that produced this record: an explicit value wins, otherwise it is booked to
 * the main session.
 * This value is written into the store's `agent` column, and the report's "who did this step"
 * relies on it.
 */
function agentOf(args) {
  const raw = typeof args.agent === 'string' ? args.agent.trim() : ''
  return raw !== '' ? raw : PLANNER_ROLE
}

/** The agent parameter shared by write tools (the role code allowlist hint goes into the description). */
const AGENT_PARAM = {
  type: 'string',
  description: '[recommended] the role that produced this record — ' + ROLE_HINT
    + '. The report uses it to label "who did this step"; when omitted it is booked to the main session.',
}

/**
 * Converge exceptions thrown by the store layer into a structured failure return.
 *
 * Why it is needed: the same class of error (object missing / invalid argument) used to come
 * in two shapes — some tools did `return { ok:false, error }`, others threw. Given the former
 * the model can retry with different arguments; given the latter it often abandons the call
 * outright, which is unpredictable. Converge on the former, and **do not swallow the original
 * information**.
 * @param tool - the return value of defineTool.
 * @returns the same tool definition wrapped in a try/catch.
 */
function withStructuredErrors(tool) {
  const inner = tool.execute
  if (typeof inner !== 'function') return tool
  return Object.assign({}, tool, {
    async execute(args, exec) {
      activeToolCalls++
      try {
        return await inner(args, exec)
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        /* argument errors (invalid value / missing required) are separated from "object not found", so the model can decide whether to retry */
        const kind = /invalid|required|cannot be empty|not found|does not exist/i.test(message) ? 'bad_input' : 'failed'
        return JSON.stringify({
          ok: false,
          error: message,
          error_kind: kind,
          hint: kind === 'bad_input'
            ? 'this is a parameter or object-identifier problem: check the parameter names and values (use the matching *_list / *_query tools to see the real ids first) and retry after fixing.'
            : 'the tool failed; the original error is in the error field; do not skip it silently — tell the user or the commander where it is stuck first.',
        }, null, 2)
      } finally { activeToolCalls-- }
    },
  })
}

export function apply(ctx) {
  let store
  try {
    store = ctx.redteam
  } catch {
    store = undefined
  }
  if (!store) {
    try { store = ctx.get('redteam') } catch { store = undefined }
  }
  if (!store) {
    ctx.logger?.warn?.('redteam-tools: host ctx.redteam unavailable — tools will report store_missing')
    store = {
      openEngagement: () => { throw new Error('redteam store unavailable') },
      listEngagements: () => [],
      stats: () => ({}),
    }
  }

  // Refuse a directory move during a tool call or while a session still owns it.
  store.engagementInUse = id => activeToolCalls > 0 || [...bindings.values()].includes(id)

  /* ── Release the concurrency slot automatically when a child agent ends (no reliance on
     the model remembering to call release) ─────────────────────────────────────────────── */
  /* Wrapped in ctx.effect → unbind subagent/end on plugin dispose, otherwise the handler
     lingers and doubles on hot reload. */
  ctx.effect(() => {
    let disposer = null
    try {
      disposer = ctx.on('subagent/end', (info, parent) => {
        const parentSession = parent && parent.session
        const { rootId } = bindingKeyOf({ agent: { session: parentSession } })
        const childId = info && info.id !== undefined ? String(info.id) : undefined
        if (rootId === undefined) return
        if (childId !== undefined && dropReservation(rootId, childId)) return
        /* the registry key may differ from the runId: clear the oldest reservation by time as a fallback */
        const map = reservations.get(rootId)
        if (map === undefined || map.size === 0) return
        let oldestKey
        let oldestAt = Number.POSITIVE_INFINITY
        for (const [key, at] of map) { if (at < oldestAt) { oldestAt = at; oldestKey = key } }
        if (oldestKey !== undefined) map.delete(oldestKey)
      })
    } catch { /* when the event is unavailable only automatic release is affected; manual release still works */ }
    return () => { try { if (typeof disposer === 'function') disposer() } catch { /* ignore */ } }
  })

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_engagement_open',
    description: 'Open or create an attack-defense drill target (by organization name) and bind **the current session** to it (child agents inherit it automatically). All later asset tools act on it by default. If the target already exists its asset store is reused. What is written is this session\'s binding; targets other sessions are using are left untouched.',
    parameters: {
      target: { type: 'string', required: true, description: 'target organization name, e.g. "Example Technology Ltd"' },
      scope: {
        type: 'array',
        description: 'authorized-range CIDR list (optional: if the user did not give one, do not ask; proceed autonomously within the publicly visible asset surface)',
        items: { type: 'string' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      /* bindCurrent: false — do not touch the global "current target" pointer: with parallel sessions that pointer is the root of cross-writing */
      const engagement = store.openEngagement(args.target, args.scope, { bindCurrent: false })
      const keys = bindKeysOf(exec)
      for (const key of keys) bindings.set(key, engagement.id)
      const view = bindingViewOf(exec)
      return JSON.stringify({
        ok: true,
        engagement,
        stats: store.stats(engagement.id),
        session: view,
        note: 'bound to this session (session-isolated: other sessions\' bindings are unaffected); child agents inherit this target.'
          + (view.is_subagent ? ' Note: this session is a child agent; it usually does not need to open again, it simply inherits the parent session\'s target.' : ''),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_session_bind',
    description: 'Bind an **existing** target to the current session (for parallel sessions: each session binds its own target and they never cross-write). Accepts a target id or organization name; omit it to list the bindable targets.',
    parameters: {
      engagement: { type: 'string', description: 'target id or organization name; omit to list candidates' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const list = store.listEngagements()
      const wanted = typeof args.engagement === 'string' ? args.engagement.trim() : ''
      if (wanted === '') {
        return JSON.stringify({
          ok: false,
          candidates: list.map((e) => ({ id: e.id, name: e.name, created_at: e.created_at, stats: e.stats })),
          note: 'pass engagement (target id or organization name) to complete the binding.',
        }, null, 2)
      }
      const hit = list.find((e) => e.id === wanted)
        || list.find((e) => String(e.name) === wanted)
        || list.find((e) => String(e.name).includes(wanted))
      if (hit === undefined) {
        return JSON.stringify({ ok: false, error: 'target does not exist: ' + wanted, candidates: list.map((e) => e.id) }, null, 2)
      }
      const keys = bindKeysOf(exec)
      for (const key of keys) bindings.set(key, hit.id)
      return JSON.stringify({
        ok: true, engagement: { id: hit.id, name: hit.name },
        session: bindingViewOf(exec),
        note: 'this session is bound to "' + hit.name + '"; later tools and reports act on it only.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_session_info',
    description: 'See **which target the current session is bound to** (session id, parent session, root session, binding chain). With several sessions working at once, run this first to confirm you have not landed on someone else\'s target.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(_args, exec) {
      const view = bindingViewOf(exec)
      const changed = view.bound_engagement !== null ? store.stats(view.bound_engagement) : null
      return JSON.stringify({
        ok: true, session: view, stats: changed,
        bindings_now: Array.from(bindings, ([k, v]) => ({ session: k, engagement: v })),
        note: 'bindings are in-process state: after a dsh restart each session has to bind once again (redteam_engagement_open / redteam_session_bind).',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_preflight',
    description: '[must run once before starting work] platform skill and resource selfcheck: goes through the required environment variables of red team skills (e.g. FOFA_KEY for FOFA mapping), local tools and binaries (suo5 / fscan / gogo / frp / Behinder / Godzilla / nmap / nuclei…), and external infrastructure (the VPS used for reverse shells). Returns the available/broken list and, for each broken skill, "what is missing and how to add it". **When a key or VPS is missing, ask the user for it directly or switch to an alternative — do not pretend it can run.**',
    parameters: {
      include: { type: 'string', description: 'only check these skills (comma separated); omit to check all red team skills' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      let skills
      try { skills = typeof ctx.get === 'function' ? ctx.get('skills') : null } catch { skills = null }
      const plat = platformSummary()
      const cfg = loadPlatformConfig()
      /* the real sources of environment variables: the process environment + $DSH_HOME/.env + the platform config.json env */
      const envFile = expandSkillPath('$DSH_HOME/.env')
      const effectiveEnv = mergeConfigEnv({ ...process.env }, cfg)
      let envFileKeys = []
      try {
        if (existsSync(envFile)) {
          const { readFileSync } = await import('node:fs')
          for (const line of readFileSync(envFile, 'utf8').split('\n')) {
            /* accept the usual shell form `export KEY=value`; strip an unquoted trailing comment (`KEY=v # note`) */
            const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
            if (m === null) continue
            const key = m[1]
            let raw = m[2].trim()
            if (!/^["']/.test(raw)) raw = raw.replace(/\s+#.*$/, '')
            const value = raw.replace(/^["']|["']$/g, '').trim()
            if (value === '') continue
            envFileKeys.push(key)
            if (effectiveEnv[key] === undefined || effectiveEnv[key] === '') effectiveEnv[key] = value
          }
        }
      } catch { /* an unreadable .env does not affect the main flow */ }

      const toolkit = toolkitDirOf(cfg)
      let toolkitEntries = []
      try {
        if (existsSync(toolkit)) {
          const { readdirSync } = await import('node:fs')
          toolkitEntries = readdirSync(toolkit).slice(0, 60)
        }
      } catch { /* ignore */ }

      const redteamDir = expandSkillPath('$DSH_HOME/redteam')
      const markerFile = redteamDir + '/.setup-complete'
      const setupScript = redteamDir + '/setup.sh'
      const hasMarker = existsSync(markerFile)
      const hasSetupScript = existsSync(setupScript)
      const toolkitHint = 'this plugin does not download or install tools on the user\'s behalf. On Windows, or when there is no setup.sh, fill in paths, FOFA_KEY and the VPS in the drill console\'s "Environment adaptation"; when `$DSH_HOME/redteam/setup.sh` exists locally, the user runs `--check` themselves — an agent must not run `--yes` to download binaries.'
      let fofaKey = effectiveEnv.FOFA_KEY || ''
      const vpsKey = effectiveEnv.REDTEAM_VPS_KEY || (toolkit + (plat.runtime.windows ? '\\vps\\id_rsa' : '/vps/id_rsa'))
      const vpsHost = effectiveEnv.REDTEAM_VPS_HOST || ''
      const hasVps = existsSync(vpsKey)
      const missing = []
      if (fofaKey === '') missing.push('FOFA_KEY (asset mapping: fill it in on the "Environment adaptation" page, or write it into $DSH_HOME/.env)')
      if (!hasVps) {
        missing.push(plat.runtime.windows
          ? 'VPS private key (fill in the REDTEAM_VPS_KEY path and REDTEAM_VPS_HOST under "Environment adaptation"; Windows does not depend on setup.sh)'
          : 'VPS login — put the private key at ' + vpsKey + ' and set REDTEAM_VPS_HOST (steps in the redteam-setup skill, or the drill console\'s "Environment adaptation")')
      }
      const fofaShown = fofaKey.length > 8 ? fofaKey.slice(0, 4) + '…' + fofaKey.slice(-4) : '(configured)'
      const runtimeHint = plat.runtime.windows
        ? 'currently **adapted for Windows**: configure tool paths/search directories and FOFA/VPS on the drill console\'s "Environment adaptation" page; do not assume Kali or `bash setup.sh` exist. A dedicated drill machine is still recommended — do not drop private keys and scanners on a daily work machine.'
        : 'this mode is meant to run inside a **Kali VM dedicated to the drill**, not on a daily work computer or the host machine'
          + ' (the VPS private key and WebShell shells land locally, and scan traffic leaves from your usual egress IP; the VM can be discarded after the drill).'

      let checked = []
      let allBroken = []
      let allAvailable = []
      let broken = []
      let available = []
      let only = splitList(args.include)
      let unknownIncludes = []

      const bundledSkills = bundledSkillSummaries()
      const skillsMissing = skills === undefined || skills === null || typeof skills.list !== 'function'
      if (skillsMissing && bundledSkills.length === 0) {
        /* the desktop often has no skills inject: still return the platform tool probe so the whole preflight is not lost */
        const toolMissing = (plat.tools.items || []).filter((t) => !t.path).map((t) => t.id)
        if (toolMissing.length) {
          missing.push('tools that could not be resolved (fill in paths or add search directories under "Environment adaptation"): ' + toolMissing.slice(0, 12).join(', '))
        }
        const onboarding = {
          complete: hasMarker && missing.length === 0,
          runtime_hint: runtimeHint,
          first_run: !hasMarker,
          marker: { path: markerFile, exists: hasMarker },
          setup_script: { path: setupScript, exists: hasSetupScript },
          toolkit_hint: toolkitHint,
          configured: {
            fofa_key: fofaKey === '' ? 'missing' : 'configured(' + fofaShown + ')',
            vps_key: hasVps ? 'configured(' + vpsKey + ')' : 'missing',
            vps_host: vpsHost,
            env_file: { path: envFile, exists: existsSync(envFile), keys: envFileKeys },
            platform_config: { path: cfg.path, exists: !!cfg.exists },
          },
          missing,
        }
        return JSON.stringify({
          ok: missing.length === 0 && toolMissing.length === 0,
          onboarding,
          platform: plat,
          toolkit: { dir: toolkit, exists: existsSync(toolkit), entries: toolkitEntries, hint: toolkitHint },
          skills_root_hint: 'the host skills service is unavailable: the skill body check was skipped and only the platform tool probe is returned. Configure paths under "Environment adaptation".',
          next: plat.runtime.windows
            ? 'Open "Environment adaptation" in the drill console: ① fill in binDirs (your tool folder) or the tools paths one by one ② fill in FOFA_KEY / VPS ③ save and run preflight again. Do not download tools for the user.'
            : (hasSetupScript
              ? 'The user can run bash "$DSH_HOME/redteam/setup.sh" --check themselves, or fill in paths by hand under "Environment adaptation". An agent must not download tools.'
              : 'There is no setup.sh on this machine, which is normal. Fill in paths by hand under "Environment adaptation", or configure items one by one per the redteam-setup skill.'),
        }, null, 2)
      }

      let summaries = []
      let fromBundle = skillsMissing
      let scoped = false
      if (fromBundle) {
        summaries = bundledSkills
      } else {
        try {
          let scope = null
          try {
            const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : null
            if (presets && typeof presets.standingKeyFor === 'function') {
              scope = await presets.standingKeyFor('redteam')
            }
          } catch { scope = null }
          scoped = scope != null
          const listed = scoped ? await skills.list({ scope }) : await skills.list()
          summaries = redteamSummariesForCheck(listed, bundledSkills, scoped)
          fromBundle = summaries.every((item) => item && item.library === 'redteam' && item.content)
        } catch (error) {
          if (bundledSkills.length === 0) {
            return JSON.stringify({ ok: false, error: 'failed to read the skill directory: ' + (error && error.message ? error.message : String(error)), platform: plat }, null, 2)
          }
          summaries = bundledSkills
          fromBundle = true
        }
      }
      summaries = redteamSummariesForCheck(summaries, bundledSkills, scoped)
      const wanted = summaries.filter((s) => only.length === 0 || only.includes(s.name))
      /* in include mode only the named skills are checked: otherwise ok is dragged to false by unrelated broken ones and the model thinks its target skill is broken */
      const toCheck = only.length > 0 ? wanted : summaries
      unknownIncludes = only.filter((n) => !summaries.some((s) => s.name === n))
      const rootsWith = new Map()
      for (const x of summaries) {
        const dir = x.resourceBase && x.resourceBase.kind === 'directory' ? x.resourceBase.path : null
        if (dir === null) continue
        if (!rootsWith.has(x.name)) rootsWith.set(x.name, [])
        if (!rootsWith.get(x.name).includes(dir)) rootsWith.get(x.name).push(dir)
      }
      for (const summary of toCheck) {
        let def
        if (!fromBundle && skills && typeof skills.get === 'function') {
          try { def = await skills.get(summary.name) } catch { def = undefined }
        }
        const path = def && typeof def.path === 'string'
          ? def.path
          : (typeof summary.path === 'string'
            ? summary.path
            : (summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null))
        const root = summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null
        const content = def && typeof def.content === 'string' && def.content.trim() !== ''
          ? def.content
          : summary.content
        const verdict = checkSkill({ name: summary.name, content, path, root },
          { env: effectiveEnv, sameNameIn: rootsWith.get(summary.name) || [] })
        checked.push(Object.assign({}, verdict, {
          title: summary.description,
          path,
          when_to_use: summary.whenToUse || '',
          needs_user: verdict.needs_user.map((n) => (n.startsWith('environment variable')
            ? n + (plat.runtime.windows ? ' (can be filled in on the "Environment adaptation" page)' : ' (export it once you have it and restart dsh web)')
            : n === 'VPS address' || n === 'VPS hostname'
              ? n + ' for reverse shells / payload delivery (still a placeholder in the skill)'
              : n)),
        }))
      }
      allBroken = checked.filter((s) => s.status === 'broken')
      allAvailable = checked.filter((s) => s.status === 'available')
      const shown = (x) => only.length === 0 || only.includes(x.name)
      broken = allBroken.filter(shown)
      available = allAvailable.filter(shown)
      const toolMissing = (plat.tools.items || []).filter((t) => !t.path)
      if (toolMissing.length) {
        missing.push('local tools that could not be resolved (fill in paths under "Environment adaptation"): ' + toolMissing.slice(0, 10).map((t) => t.id).join(', '))
      }
      const needsUser = Array.from(new Set(broken.flatMap((s) => s.needs_user)))
      const onboarding = {
        complete: hasMarker && missing.length === 0 && allBroken.length === 0,
        runtime_hint: runtimeHint,
        first_run: !hasMarker,
        marker: { path: markerFile, exists: hasMarker },
        setup_script: { path: setupScript, exists: hasSetupScript },
        toolkit_hint: toolkitHint,
        configured: {
          fofa_key: fofaKey === '' ? 'missing' : 'configured(' + fofaShown + ')',
          vps_key: hasVps ? 'configured(' + vpsKey + ')' : 'missing',
          vps_host: vpsHost,
          env_file: { path: envFile, exists: existsSync(envFile), keys: envFileKeys },
          platform_config: { path: cfg.path, exists: !!cfg.exists },
        },
        missing,
      }
      let next
      if (plat.runtime.windows && (!hasMarker || missing.length > 0 || allBroken.length > 0)) {
        next = 'Windows: open "Environment adaptation" in the drill console and configure toolkit/binDirs/tools paths plus FOFA/VPS, then run redteam_preflight again; when a skill body lacks a path, prefer the resolved absolute tool path.'
      } else if (!hasMarker && !hasSetupScript) {
        next = 'First use, and this machine has no setup script ' + setupScript + ' (that is normal, not a fault). '
          + toolkitHint + ' List onboarding.missing to the user all at once; if it cannot be filled, state the fallback: no FOFA means crt.sh / passive DNS, no VPS means landed results only.'
      } else if (!hasMarker) {
        next = '**First use**: have the user run `bash ' + setupScript + ' --check` themselves, or open "Environment adaptation". An agent must not run --yes to download tools.'
      } else if (missing.length > 0) {
        next = 'There are gaps: list onboarding.missing to the user all at once. On Windows or without setup.sh use "Environment adaptation"; when a script exists, still let the user run it — do not download tools for the user.'
      } else if (allBroken.length > 0) {
        next = 'List the needs_user of each broken skill to the user all at once; if it cannot be filled, state the fallback plan.'
      } else {
        next = 'Everything is available; you can start work.'
      }

      const summary = summarizeSkills(checked)
      return JSON.stringify({
        /* include mode: ok reflects only the checked skills; missing mapping key/VPS etc. is unrelated and stays a reference without dragging ok down */
        ok: allBroken.length === 0 && (only.length > 0 || missing.length === 0),
        include: only.length > 0 ? { requested: only, unknown: unknownIncludes, note: 'ok covers only the named skills; onboarding.missing is a global reference and does not affect this ok' } : undefined,
        all_checked: { registry_total: summaries.length, checked: checked.length, broken: allBroken.length, available: allAvailable.length },
        onboarding,
        platform: plat,
        summary,
        checked: checked.length,
        available: available.map((s) => s.name),
        broken: broken.map((s) => ({ name: s.name, problems: s.problems, needs_user: s.needs_user,
          fixes: (s.issues || []).map((i) => i && i.fix).filter(Boolean),
          fix_note: 'the fix steps are run by the user (or via the "Environment adaptation" page); do not download/install tools yourself.' })),
        unknown: checked.filter((s) => s.status === 'unknown').map((s) => s.name),
        toolkit: { dir: toolkit, exists: existsSync(toolkit), entries: toolkitEntries, hint: toolkitHint },
        skills_root_hint: 'only red team skills are checked here. Official skills live in $DSH_HOME/skills and are not judged unavailable by red team tool paths.',
        next,
        needs_user_flat: needsUser,
        wanted_count: wanted.length,
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_agent_slot',
    description: '[use before and after dispatching from the main session] the concurrency gate for execution agents: **at most 3 running at once** per target (configurable via REDTEAM_MAX_AGENTS). action=status shows how many slots are left and who is running; action=acquire takes a slot (refused outright when full — **do not retry to force it in**); action=release frees one (the server also releases automatically when a child agent ends).',
    parameters: {
      action: { type: 'string', required: true, enum: ['status', 'acquire', 'release'], description: 'status to inspect / acquire to take / release to free' },
      label: { type: 'string', description: 'task label for acquire, e.g. "recon: main domain and C segments"' },
      key: { type: 'string', description: 'the key to release on release (omit to release the oldest reservation)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const { rootId, sessionId } = bindingKeyOf(exec)
      const owner = rootId ?? sessionId
      if (owner === undefined) {
        return JSON.stringify({ ok: false, error: 'cannot obtain the session id: concurrency cannot be counted (confirm the tool call carries agent context).' }, null, 2)
      }
      const live = await liveRunningChildren(ctx, owner)
      const reserved = reservationList(owner)
      /* the registry's running child sessions already include the ones in flight; reservations are
         the part "just taken and not yet in the registry"; take the larger of the two so nothing is
         double-counted or missed */
      const used = Math.max(live.running, reserved.length)
      const cap = maxAgentsNow(ctx)
      const free = Math.max(cap - used, 0)
      const base = {
        ok: true, max: cap, used, free,
        running_from_registry: live.running,
        running_labels: live.running_labels ?? [],
        reservations: reserved,
        registry_available: live.available,
        registry_note: live.available ? undefined : live.error,
      }
      if (args.action === 'status') {
        return JSON.stringify(Object.assign(base, {
          hint: free === 0
            ? 'all slots are taken: wait for the running agents to report back before dispatching more (one at a time, in sequence, is the steadiest pace).'
            : free + ' slots left. Dispatch one at a time by default; parallelize only work that is truly independent.',
        }), null, 2)
      }
      if (args.action === 'acquire') {
        if (free <= 0) {
          return JSON.stringify(Object.assign(base, {
            ok: false,
            error: 'concurrency is full (at most ' + cap + '): you cannot dispatch a new agent now. Wait for the running agents to report back, or release ones that have already finished.',
          }), null, 2)
        }
        const key = (typeof args.label === 'string' && args.label.trim() !== '' ? args.label.trim() : 'slot') + '#' + Date.now()
        addReservation(owner, key)
        return JSON.stringify(Object.assign(base, { slot: key, used: used + 1, free: Math.max(cap - used - 1, 0) }, {
          hint: 'slot taken (' + key + '). **Remember after dispatching**: a child agent releases automatically when it ends; if your dispatch fails (e.g. a tool error), free it manually with redteam_agent_slot action=release key=' + key + '.',
        }), null, 2)
      }
      const dropped = dropReservation(owner, typeof args.key === 'string' && args.key.trim() !== '' ? args.key.trim() : undefined)
      return JSON.stringify(Object.assign(base, { ok: true, released: dropped, used: Math.max(used - (dropped ? 1 : 0), 0) }), null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_add',
    description: 'Write one asset and its ports/services/fingerprints into the asset store (idempotent upsert). Every finding must carry provenance: passive for passive collection, active for active probing, plus tool (the data source or tool name).',
    parameters: {
      engagement: { type: 'string', description: 'target id; omit to use the target bound to the current session' },
      ip: { type: 'string', required: true, description: 'asset IP (IPv4)' },
      state: { type: 'string', description: 'live | dead | unknown, default unknown' },
      primary_name: { type: 'string', description: 'primary domain/hostname' },
      provenance: { type: 'string', required: true, enum: ['passive', 'active'], description: 'where this finding came from: passive or active' },
      tool: { type: 'string', description: 'data source or tool name, e.g. crt.sh / nmap / nuclei / curl' },
      discovered_at: { type: 'string', description: '[optional] when this asset was discovered (ISO, e.g. 2026-09-17T09:30:00Z). When omitted it is recorded automatically as "the moment it first entered the store"; if the data source gives a historical first-seen time, passing it in is more accurate. **Repeated collection does not overwrite it**.' },
      first_seen: { type: 'string', description: '[optional] the first-seen time reported by the data source/tool (recorded separately from the discovery time)' },
      names: {
        type: 'array',
        description: 'domains/certificate names associated with this asset',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true },
            kind: { type: 'string', description: 'domain | hostname | cert_cn, default domain' },
            provenance: { type: 'string', enum: ['passive', 'active'] },
          },
        },
      },
      ports: {
        type: 'array',
        description: 'open ports and their services/fingerprints',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            port: { type: 'number', required: true },
            proto: { type: 'string', description: 'tcp (default) | udp' },
            service: { type: 'string', description: 'service name, e.g. http / mysql' },
            product: { type: 'string', description: 'product name, e.g. nginx' },
            version: { type: 'string', description: 'version, e.g. 1.24.0' },
            banner: { type: 'string', description: 'raw banner snippet' },
            url: { type: 'string', description: 'full URL that reaches the web service directly, e.g. https://oa.example.com:8443/portal' },
            title: { type: 'string', description: 'web page title (from HTTP probing), e.g. "Zhiyuan OA login"' },
            provenance: { type: 'string', enum: ['passive', 'active'] },
            tool: { type: 'string' },
            fingerprints: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  category: { type: 'string', description: 'web server | middleware | framework | CMS | database | VPN gateway …' },
                  vendor: { type: 'string' },
                  product: { type: 'string' },
                  version: { type: 'string' },
                  evidence: { type: 'string', description: 'the basis for the call, e.g. response header / path / banner' },
                  confidence: { type: 'number', description: '0–1' },
                },
              },
            },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const asset = {
        ip: args.ip, state: args.state, primary_name: args.primary_name,
        provenance: args.provenance, tool: args.tool,
        names: args.names, ports: args.ports,
        /* discovery time: when not passed, the server records "the moment it first entered the store"
           automatically; if the data source can give a historical time (FOFA's first_seen etc.), pass
           it in for a more accurate report timeline */
        discovered_at: args.discovered_at,
        first_seen: args.first_seen,
      }
      const result = store.importBundle(id, { scan: { tool: args.tool, argv: ['redteam_asset_add'] }, assets: [asset] })
      const written = store.listAssets(id, { ip: args.ip, limit: 1 }).items[0]
      return JSON.stringify({
        ok: true, engagement: id, counts: result.counts,
        asset: written ? compactAsset(written) : null,
        discovered_at: written ? written.discovered_at : null,
        hint: 'the discovery time for this asset is recorded as ' + (written && written.discovered_at ? written.discovered_at : '(unknown)')
          + '; repeated collection only refreshes last_seen and never changes the discovery time.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_link',
    description: 'Write one relation edge into the asset store (shared by the graph and later lateral analysis). relation examples: resolves / exposes / contains / trusts / shares_cert.',
    parameters: {
      engagement: { type: 'string' },
      src_kind: { type: 'string', required: true, description: 'segment | asset | domain | port …' },
      src_id: { type: 'string', required: true },
      dst_kind: { type: 'string', required: true },
      dst_id: { type: 'string', required: true },
      relation: { type: 'string', required: true },
      confidence: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.importBundle(id, {
        edges: [{
          src_kind: args.src_kind, src_id: args.src_id,
          dst_kind: args.dst_kind, dst_id: args.dst_id,
          relation: args.relation, confidence: args.confidence,
        }],
      })
      return JSON.stringify({ ok: true, edges: result.counts.edges }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_query',
    description: 'Search the asset store. Filters by C segment, port, service, fingerprint, provenance, internal/external dimension (scope), sort order (sort) and keywords (full text over IP/domain/banner/service/fingerprint). Returns compact results with each asset\'s open ports and fingerprints plus its internal/external classification.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string', description: 'C segment, e.g. 203.0.113.0/24' },
      port: { type: 'number', description: 'open port' },
      service: { type: 'string', description: 'service/product name keyword, e.g. nginx' },
      fingerprint: { type: 'string', description: 'fingerprint keyword, e.g. Tomcat / Spring' },
      provenance: { type: 'string', enum: ['passive', 'active'], description: 'only passive or only active findings' },
      q: { type: 'string', description: 'full-text search terms (space separated, multiple terms are AND)' },
      state: { type: 'string', enum: ['live', 'dead', 'unknown'] },
      scope: { type: 'string', enum: ['internal', 'external'], description: 'internal/external dimension: internal=internal/private address, external=reachable from the internet' },
      sort: { type: 'string', enum: ['priority', 'todo', 'ports', 'ip'], description: 'sort order: priority=most attackable first (default), todo=untested first, ports=most ports first, ip=by IP' },
      limit: { type: 'number', description: 'maximum number of results, default 50, max 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const limit = Math.min(Number(args.limit) || 50, 200)
      const result = store.listAssets(id, {
        cidr: args.cidr, port: args.port, service: args.service,
        fingerprint: args.fingerprint, provenance: args.provenance,
        q: args.q, state: args.state, scope: args.scope, sort: args.sort, limit,
      })
      return JSON.stringify({
        ok: true, engagement: id, total: result.total, returned: result.items.length,
        items: result.items.map(compactAsset),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_get',
    description: 'Get the full detail of one asset: all ports and services, fingerprints, the collection provenance timeline, and relation edges. For deep analysis of a single target.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'asset id (from a redteam_asset_query result)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const asset = store.getAsset(id, args.id)
      if (asset === undefined) return JSON.stringify({ ok: false, error: 'asset not found' })
      return JSON.stringify({ ok: true, asset }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_stats',
    description: 'Asset mapping overview: number of C segments, assets (live), open ports, services, fingerprints, passive/active provenance counts, plus per-C-segment details.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, stats: store.stats(id), segments: store.listSegments(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_graph',
    description: 'Export the asset graph (C segment → asset → open port, including domain resolution edges) for topology reasoning and lateral-movement path planning. When the node count exceeds the limit, narrow the range by C segment.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string', description: 'only take the subgraph of one C segment' },
      maxNodes: { type: 'number', description: 'node limit, default 300' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const maxNodes = Math.min(Number(args.maxNodes) || 300, 1000)
      const graph = store.graph(id, { cidr: args.cidr })
      if (graph.nodes.length > maxNodes) {
        return JSON.stringify({
          ok: false,
          error: 'the graph has too many nodes (' + graph.nodes.length + ' > ' + maxNodes + '); specify cidr to narrow the range',
          segments: store.listSegments(id).map((s) => ({ cidr: s.cidr, assets: s.assets })),
        }, null, 2)
      }
      return JSON.stringify({ ok: true, engagement: id, nodes: graph.nodes, edges: graph.edges }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_role_prompt',
    description: 'Fetch the system prompt currently in effect for a red team role; view only. Do not copy the whole text into a task when dispatching; write redteamRole: <code> on the first line of the subagent prompt and the role sheet enters the child session\'s system prompt.',
    parameters: {
      engagement: { type: 'string' },
      role: { type: 'string', required: true, /* the role allowlist is **derived from ROLE_ORDER**: hardcoding 4 values once missed assess,
          while the preset explicitly asks the main session to fetch the asset-survey role\'s prompt with this tool — the enum then rejected it outright and
          asset-survey child agents never got their role constraints. Derived this way, new roles can never be missed. */
      enum: ROLE_ORDER },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const found = store.listPrompts(id).find((p) => p.role === args.role)
      if (found === undefined) return JSON.stringify({ ok: false, error: 'unknown role' })
      return JSON.stringify({
        ok: true, role: found.role, title: found.title,
        updated_at: found.updated_at, prompt: found.content,
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_roles',
    description: 'List red team roles and their duty titles (recon / vulnerability scanning / exploitation / internal network penetration).',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute() {
      return JSON.stringify({
        ok: true,
        roles: Object.entries(ROLE_TITLES).map(([role, title]) => ({ role, title })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_test',
    description: 'Record the test status of one asset: what was tested this time (`test`, append mode), what attack surface remains (`surface`, overwrite mode), the current test status, and whether it is blocked by a WAF. **Call it once before starting to test an asset (status=testing) and once again when done or abandoned** — the asset mapping page shows "untested / testing / tested / blocked / abandoned / no surface" from it. Exclusion findings, login failure reasons and reasons for re-testing all go in `test`.',
    parameters: {
      engagement: { type: 'string' },
      asset_id: { type: 'number', description: 'asset id (choose one of asset_id or ip; asset_id wins)' },
      ip: { type: 'string', description: 'asset IP' },
      status: { type: 'string', enum: ['untested', 'testing', 'tested', 'blocked', 'abandoned', 'no_surface'], description: 'test status: untested/testing/tested/blocked/abandoned/no surface' },
      test: { type: 'string', description: 'what was tested this time (**appended** to the test log, e.g. "nmap all ports + nuclei cve templates + interface privilege escalation"). Exclusion findings, login failure reasons and reasons for re-testing go here.' },
      notes: { type: 'string', description: 'legacy alias for test (the spelling used in older prompts); same effect as test and appended to the test log as well.' },
      surface: { type: 'string', description: 'what attack surface remains (overwrite mode, e.g. "SMB 445 untested; Web /api privilege escalation not tried")' },
      blocked: { type: 'boolean', description: 'whether a WAF/defence blocked this run (when true the block counter goes up by 1)' },
      updated_by: { type: 'string', description: 'the recording role, e.g. recon / vuln-scan' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.updateAssetTest(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  /* ================================================================== Vulnerability scanning */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_vuln_add',
    description: 'Record a vulnerability finding (vulnerability scanning role). With a cve it updates idempotently by (asset_id, cve, target). severity: critical|high|medium|low|info; status: candidate (to verify) | confirmed (verified) | false-positive | exploited | fixed. Evidence is mandatory (request/response snippets, reproduction commands, evidence file paths).',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      asset_id: { type: 'number', description: 'asset id (from redteam_asset_query)' },
      cve: { type: 'string', description: 'CVE / CNVD number (omit when there is none)' },
      title: { type: 'string', required: true, description: 'vulnerability title' },
      severity: { type: 'string', required: true, enum: ['critical', 'high', 'medium', 'low', 'info'] },
      status: { type: 'string', enum: ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed'] },
      target: { type: 'string', description: 'the affected target, e.g. https://host:443/path or ip:port' },
      source: { type: 'string', description: 'how it was found: nuclei / sqlmap / curl / manual …' },
      confidence: { type: 'number', description: '0–1' },
      evidence: { type: 'string', description: 'evidence: request/response summary, command, evidence file path' },
      found_by_agent: { type: 'string', description: 'the finding role, default vuln-scan' },
      gained: { type: 'string', description: '[important] what privilege/result this vulnerability gave: use the scoring vocabulary\'s short labels, separated by commas, e.g. "server privileges, internal tunnel", "admin console account", "database privileges"' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addVuln(id, { ...args, engagement: undefined, agent: agentOf(args), found_by_agent: args.found_by_agent || args.agent || 'vuln-scan' })
      return JSON.stringify({ ok: true, engagement: id, ...result, stats: store.vulnStats(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_vuln_query',
    description: 'Search the vulnerability store: filter by severity, status, CVE, asset, C segment or keyword. For picking targets to exploit or checking false positives.',
    parameters: {
      engagement: { type: 'string' },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
      status: { type: 'string', enum: ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed'] },
      cve: { type: 'string' },
      asset_id: { type: 'number' },
      cidr: { type: 'string' },
      q: { type: 'string', description: 'title/CVE/target/evidence keyword' },
      limit: { type: 'number', description: 'default 50, max 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.listVulns(id, { ...args, engagement: undefined, limit: Math.min(Number(args.limit) || 50, 200) })
      return JSON.stringify({ ok: true, engagement: id, total: result.total, items: result.items, stats: store.vulnStats(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_vuln_update',
    description: 'Update a vulnerability\'s status/severity/evidence (e.g. set confirmed after verification, exploited after a successful exploit, false-positive for a false alarm).',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'vulnerability id' },
      status: { type: 'string', enum: ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed'] },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
      evidence: { type: 'string' },
      confidence: { type: 'number' },
      gained: { type: 'string', description: 'what privilege/result this vulnerability gave (short labels from the scoring vocabulary, separated by commas)' },
      title: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.updateVuln(id, args.id, { status: args.status, severity: args.severity, evidence: args.evidence, confidence: args.confidence, gained: args.gained, title: args.title })
      return JSON.stringify({ ok: result.updated, engagement: id, ...result, stats: store.vulnStats(id) }, null, 2)
    },
  })))

  /* ================================================================== Exploitation / internal network penetration */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_credential_add',
    description: 'Record a credential (exploitation / internal penetration role). **The password/key must be written in plaintext into secret_value** — the panel displays plaintext directly so it can be reused at any time; at the same time point secret_ref at the evidence file under runs/. Note: this store is local only; never commit the store file or exported contents to any repository.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      host: { type: 'string', required: true, description: 'the host it belongs to (IP or domain)' },
      username: { type: 'string' },
      secret_type: { type: 'string', description: 'password | hash | key | token | connection-string, default password' },
      secret_value: { type: 'string', description: '[required] the credential in plaintext: password / Hash / private key / Token / connection string' },
      secret_ref: { type: 'string', description: 'evidence reference path, e.g. runs/cred-vnc-10.0.0.5.txt' },
      privilege: { type: 'string', description: 'the privilege level of this credential, e.g. admin / user / db-read' },
      asset_id: { type: 'number' },
      source: { type: 'string', description: 'source: exploit / dump / config-leak …' },
      tool: { type: 'string' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addCredential(id, { ...args, engagement: undefined, agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_shot_add',
    description: 'Register an evidence screenshot: copy the image into the target directory and associate it with a score point/hit (the panel shows the image when the score point is expanded, and the report embeds it). For bulk score points (such as terminal privileges) at most 3 representative images are shown per score point; there is no need to screenshot every unit.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      path: { type: 'string', description: 'local path of the image (inside the current target directory only, relative or absolute; may be staged in incoming/); choose one of this or data_base64' },
      data_base64: { type: 'string', description: 'the image content (base64, may carry a data: prefix); use this when the screenshot tool did not write a file' },
      label: { type: 'string', description: 'image caption, e.g. "domain controller WEB-SHDC1 atexec output nt authority\\system"' },
      kind: { type: 'string', description: 'screenshot (live capture, default) | card (evidence excerpt card generated from the record, labelled in the report)' },
      point_code: { type: 'string', description: 'the associated score point code, e.g. terminal-access / central-system' },
      hit_id: { type: 'number', description: 'associate with one specific score hit (score_hit id); when given, this image hangs on that hit only' },
      asset_id: { type: 'number' },
      target: { type: 'string', description: 'the target this image corresponds to (IP / URL)' },
      note: { type: 'string', description: 'additional note: what this image proves' },
      source_ref: { type: 'string', description: 'original source: where the screenshot was saved, or an evidence file under runs/' },
      captured_at: { type: 'string', description: 'capture time (ISO), defaults to now' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addShot(id, { ...args, engagement: undefined, agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_shot_list',
    description: 'List the registered evidence screenshots (with their score point, target, kind and file on disk).',
    parameters: {
      engagement: { type: 'string' },
      point_code: { type: 'string' },
      hit_id: { type: 'number' },
      asset_id: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, ...store.listShots(id, {
        point_code: args.point_code, hit_id: args.hit_id, asset_id: args.asset_id,
      }) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_shot_delete',
    description: 'Delete an evidence screenshot (together with the file on disk).',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'shot id (the id returned by redteam_shot_list)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const eng = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: eng, ...store.deleteShot(eng, args.id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_credential_list',
    description: 'List the collected credentials (including the plaintext secret_value), for credential reuse and lateral movement.',
    parameters: {
      engagement: { type: 'string' },
      host: { type: 'string' },
      username: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listCredentials(id, { host: args.host, username: args.username }) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_access_add',
    description: 'Record an access session that was successfully obtained (the starting point for lateral movement). method examples: vnc/rdp/ssh/web-shell/webshell/db; privilege examples: admin/user/system.',
    parameters: {
      engagement: { type: 'string' },
      host: { type: 'string', required: true },
      username: { type: 'string' },
      method: { type: 'string', required: true, description: 'how access was obtained' },
      privilege: { type: 'string' },
      asset_id: { type: 'number' },
      session_ref: { type: 'string', description: 'session/evidence reference, e.g. runs/session-vnc-10.0.0.5.md' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addAccess(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_access_list',
    description: 'List the access sessions obtained.',
    parameters: {
      engagement: { type: 'string' },
      host: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listAccess(id, { host: args.host }) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_role_prompt_reset',
    description: 'Reset a role\'s system prompt to the built-in default (the newer template). Use it when an old target should pick up the latest role prompts; omitting role resets all four roles.',
    parameters: {
      engagement: { type: 'string' },
      role: { type: 'string', /* the role allowlist is **derived from ROLE_ORDER**: hardcoding 4 values once missed assess,
          while the preset explicitly asks the main session to fetch the asset-survey role\'s prompt with this tool — the enum then rejected it outright and
          asset-survey child agents never got their role constraints. Derived this way, new roles can never be missed. */
      enum: ROLE_ORDER },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.resetPrompts(id, args.role)
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  /* ---------- WebShells and internal tunnels: reusable at any point while attacking, so nobody
     "forgets there is still an entry later on" ---------- */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_sessions',
    description: '[look at this before and after every decision] a one-screen overview of all currently reusable entries: live WebShells, working internal tunnels (with listen address and reachable segments), credentials and access sessions, plus online/offline counts. Check here before attacking an internal network — do not rebuild what exists, and do not forget an existing tunnel.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const summary = store.sessionSummary(id)
      return JSON.stringify({
        ok: true, engagement: id, totals: summary.totals,
        webshells: summary.webshells.map((w) => ({
          id: w.id, url: w.url, type: w.shell_type, pass_key: w.pass_key, privilege: w.privilege,
          status: w.status, asset_ip: w.asset_ip, last_check: w.last_check, note: w.note,
        })),
        tunnels: summary.tunnels.map((t) => ({
          id: t.id, kind: t.kind, listen: t.listen, entry: t.entry, reach: t.reach,
          entry_kind: t.entry_kind, legit: t.legit,
          status: t.status, asset_ip: t.asset_ip, command: t.command, last_check: t.last_check, note: t.note,
        })),
        hint: 'with tunnel status=active the scanner can use it directly: -socks5 <listen> or --proxy socks5://<listen>; with webshell status=online connect with the matching client.'
          + ' Note legit=false (entry_kind=self-only, on your own VPS/self-hosted server only) **does not count as crossing the target boundary, does not count as a breach**; legit=null means entry_kind was never declared — use redteam_tunnel_update to add the target-side end.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_webshell_add',
    description: 'Register a live WebShell. **You must upload an encrypted Behinder shell (behinder) or Godzilla shell (godzilla)** — the user connects directly from the console with the matching client; one-liner shells, in-house shells and MemShell cannot be connected to by the user and do not count as deliverable entries. shell_type accepts only godzilla | behinder; when only another form works, use other and explain why in note. Registering the same url+pass_key again merges and refreshes it. After registration all role agents can reuse it; do not drop a new shell for the same spot.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      url: { type: 'string', required: true, description: 'full WebShell URL' },
      shell_type: { type: 'string', description: 'godzilla (Godzilla) | behinder (Behinder); only antsword/other for other forms, with a reason' },
      pass_key: { type: 'string', description: 'the connection password/key (pass for a Behinder shell, key for Godzilla)' },
      privilege: { type: 'string', description: 'current privilege, e.g. www-data / root / iis' },
      secret_ref: { type: 'string', description: 'credential/evidence reference, e.g. runs/ws-10.0.0.5.txt (do not write the plaintext password into the store)' },
      asset_id: { type: 'number' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addWebshell(id, { ...args, engagement: undefined, status: 'online', agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_webshell_list',
    description: 'List the registered WebShells (with online status and last check time).',
    parameters: {
      engagement: { type: 'string' },
      status: { type: 'string', description: 'online | offline | unknown' },
      asset_id: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listWebshells(id, args) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_webshell_update',
    description: 'Update a WebShell\'s status (deleted / offline / privilege change) or add a note.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'the WebShell record id' },
      status: { type: 'string', description: 'online | offline | dead | unknown' },
      privilege: { type: 'string' },
      note: { type: 'string' },
      check_note: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const eng = resolveEngagement(store, exec, args.engagement)
      const result = store.updateWebshell(eng, args.id, args)
      return JSON.stringify({ ok: true, engagement: eng, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_tunnel_add',
    description: 'Register an internal tunnel. **To get into an internal network you must first use the suo5-tunnel skill to build socks5 over a WebShell/HTTP (kind=suo5)**; without a tunnel, do not hand-roll internal probing scripts. listen is the locally usable address (e.g. 127.0.0.1:1080), reach is the segment it can reach. After registration the scanner can use -socks5 <listen> directly.\n\n**Red line: your own VPS / a server you configured is not a tunnel.** A socks5, frp server or proxy opened only on your own server, never touching the target, **does not count as crossing the target boundary and does not count as a boundary or internal breach** (use entry_kind=self-only for that; it is marked "not a breach"). **You must state the target-side end**:\n· target-outbound — the target connects out to us (**our server receives the target\'s reverse shell**, an frp/Stowaway client runs on the target);\n· target-http — over a target WebShell/HTTP channel (suo5, Neo-ReGeorg, reGeorg);\n· target-agent — forwarded through a controlled process/session on the target (SSH -R initiated by the target, etc.).',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      kind: { type: 'string', required: true, description: 'suo5 (preferred, over WebShell/HTTP) | socks5 | ssh-r | frp | chisel | other' },
      listen: { type: 'string', required: true, description: 'local listen address host:port' },
      entry: { type: 'string', description: 'the entry: WebShell URL / jump host / command' },
      reach: { type: 'string', description: 'reachable segment, e.g. 10.0.0.0/8' },
      entry_kind: { type: 'string', description: '[important] what the target-side end of the channel is: target-outbound (target reverse shell to us / frp client on the target) | target-http (suo5/Neo-ReGeorg over a target WebShell) | target-agent (forwarded through a controlled process on the target) | self-only (on your own VPS/self-hosted server only, **not a breach**)' },
      webshell_id: { type: 'number', description: 'which WebShell it was built through' },
      asset_id: { type: 'number' },
      command: { type: 'string', description: 'the setup command, for rebuilding' },
      pid: { type: 'string' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addTunnel(id, { ...args, engagement: undefined, status: 'active', agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_tunnel_list',
    description: 'List the registered internal tunnels (with status, listen address, reachable segments, entry_kind and the legit verdict). **legit=false means a channel opened only on your own VPS/self-hosted server: it does not count as crossing the target boundary or as a breach**; legit=null means entry_kind was never declared.',
    parameters: {
      engagement: { type: 'string' },
      status: { type: 'string', description: 'active | down | unknown' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listTunnels(id, args) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_tunnel_update',
    description: 'Update a tunnel\'s status (closed / dead / changed listen address) or add the entry_kind verdict. Once a tunnel is used up, mark it down and explain, so it is not misused later. **For old records that never declared where the entry belongs (legit=null, shown as "to be confirmed"), add the target-side end with entry_kind** — only then does it count as evidence of a breach.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true },
      status: { type: 'string', description: 'active | down | closed | unknown' },
      listen: { type: 'string' },
      reach: { type: 'string' },
      entry: { type: 'string', description: 'the entry: WebShell URL / jump host / command' },
      entry_kind: { type: 'string', description: 'declare the target-side end: target-outbound | target-http | target-agent | self-only (on your own server only, not a breach)' },
      note: { type: 'string' },
      check_note: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const eng = resolveEngagement(store, exec, args.engagement)
      const result = store.updateTunnel(eng, args.id, args)
      return JSON.stringify({ ok: true, engagement: eng, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_session_check',
    description: 'Actually test the connectivity of every WebShell and tunnel (real HTTP / TCP connections made on the host side) and write the online/offline status back into the store. Run it once before starting work and once after a long task.',
    parameters: {
      engagement: { type: 'string' },
      timeoutMs: { type: 'number', description: 'timeout per probe, default 6000ms' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = await store.probeSessions(id, { timeoutMs: args.timeoutMs })
      const online = result.webshells.filter((w) => w.status === 'online').length
      const active = result.tunnels.filter((t) => t.status === 'active').length
      return JSON.stringify({
        ok: true, engagement: id, checked_at: result.checkedAt,
        summary: `WebShells online ${online}/${result.webshells.length}, tunnels active ${active}/${result.tunnels.length}`,
        webshells: result.webshells, tunnels: result.tunnels,
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_path',
    description: 'Export the attack graph: asset topology + vulnerability nodes + controlled assets (meta.owned). For lateral-movement path planning and reporting results. When there are too many nodes, narrow the range with cidr.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string' },
      maxNodes: { type: 'number', description: 'default 400' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const maxNodes = Math.min(Number(args.maxNodes) || 400, 1500)
      const graph = store.attackGraph(id, { cidr: args.cidr })
      if (graph.nodes.length > maxNodes) {
        return JSON.stringify({
          ok: false,
          error: 'the graph has too many nodes (' + graph.nodes.length + ' > ' + maxNodes + '); specify cidr to narrow the range',
          summary: graph.summary,
        }, null, 2)
      }
      return JSON.stringify({
        ok: true, engagement: id, summary: graph.summary,
        owned: graph.nodes.filter((n) => n.meta && n.meta.owned).map((n) => n.label),
        nodes: graph.nodes, edges: graph.edges,
      }, null, 2)
    },
  })))

  /* ================================================================== Domain / web assets */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_web_list',
    description: 'List web assets (with directly reachable URLs and page titles). Look here before web penetration; start from the APIs first.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string' },
      limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.listWeb(id, { cidr: args.cidr, limit: args.limit })
      return JSON.stringify({
        ok: true, engagement: id, total: result.total,
        items: result.items.map((w) => ({
          url: w.url || ('http' + (w.port === 443 || w.port === 8443 || w.port === 9443 ? 's' : '') + '://' + w.ip + (w.port === 80 || w.port === 443 ? '' : ':' + w.port)),
          title: w.title, ip: w.ip, segment: w.segment_cidr, port: w.port,
          service: [w.service, w.product, w.version].filter(Boolean).join(' '),
          provenance: w.provenance, asset_id: w.asset_id,
        })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_domain_index',
    description: 'Aggregate assets by domain: which IPs/assets each domain is associated with. For mapping the relation between the main domain, subdomains and C segments.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.domainIndex(id) }, null, 2)
    },
  })))

  /* ================================================================== Score targets */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_list',
    description: 'View the score target board: every score point (name/category/points/achieved yet/hit evidence) and the total progress. **Look here before planning each next step**, and decide what to attack first by points value.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.listScorePoints(id, {})
      /* returned grouped by the merged version's 8 categories: an agent sees at a glance "which categories are untouched, how much of each cap is used" */
      const groups = (result.ruleGroups || []).map((g) => ({
        category: g.name,
        items: g.tiers.length,
        points: g.points,
        cap_sum: g.capSum,
      }))
      return JSON.stringify({
        ok: true, engagement: id, summary: result.summary,
        groups,
        items: result.items.map((p) => ({
          id: p.id, code: p.code, name: p.name, category: p.category, points: p.points,
          /* the merged version's tier description (when an entry has several tiers, use the points argument to name this hit's tier points) */
          tier: p.tier, cap: p.cap, cap_used: p.cap_used, dedup_scope: p.dedup_scope,
          scope_label: p.scope_label,
          enabled: p.enabled, achieved: p.hits.length > 0, hits: p.hits.length,
          counted: p.counted, earned: p.earned,
          /* how many hits on this entry do not score because of the counting rule / reaching the cap (treat it as a stop signal; do not keep grinding that entry) */
          capped: p.capped,
          /* the two fields have separate jobs: service_summary is the paragraph explaining "why some hits on this entry do not score";
             capped_reason is reserved for the specific reason **per individual hit** (inside hits[]); do not pass the summary off as it. */
          capped_summary: p.service_summary,
          evidence: p.hits.map((h) => (h.target ? h.target + ': ' : '') + h.evidence).slice(0, 3),
        })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_hit',
    description: 'Record a score. The scoring rules have been restructured per the "Breach and Intrusion Scoring Rules (merged version)" into **25 items** (Part 1, gaining privileges: 21 + Part 2, breaking network boundaries: 4, in 8 categories), '
      + 'plus 8 general rules G1–G8 cutting across all items. **Before scoring, read the real code and that item\'s cap/counting rule with `redteam_score_list`**; do not write from memory.\n\n'
      + '**Evidence states results only**: the target asset + what was obtained (account/password/privilege/data volume), not how it was obtained or the path — the attack chain steps cover the process. '
      + 'When it can point at "which vulnerability got it", include vuln_id and the report attaches that vulnerability\'s raw request automatically.\n\n'
      + '**For multi-tier entries, name this hit\'s tier with `points`**: the merged version folds several tiers of one item into one row (e.g. "server host privileges" normal 10 / admin 50, '
      + '"domain control privileges" tier 1 50 / tier 2 20, "network device privileges" normal 100 / admin 200). When scoring, set `points` to the points of the tier actually achieved; '
      + 'leave it out to use the entry\'s main-tier default. **One system counts its highest privilege only once** (G1) — record the normal tier first, later escalate to admin, '
      + 'then record an admin hit (points set to the higher value) and the system automatically supersedes the normal-tier hit.\n\n'
      + '**Red line one: account scores must be verified by an actual login.** Once you have an account/password, use a browser (browser-automation / kimi-webbridge) or an equivalent session '
      + 'to actually log in successfully and reach pages interactively before recording account privilege points — **having credentials is not having an account**; failures go into the `test` parameter of redteam_asset_test.\n\n'
      + '**Red line two: an account you registered yourself does not count as a scored privilege.** Self-registration, users/roles/console accounts you created, and permissions you granted yourself do not count — '
      + 'drill scoring is about **getting holds of accounts and privileges someone else already has**. Record these with self_created=true (for the process): no score, no count, no report.\n\n'
      + '**Red line three: mind that item\'s counting rule (G1/G3).** Every score point has its own rule: '
      + '`one system counts its highest privilege once` / `one service counts only its highest hit` / `the whole target counts once` (breaking network boundaries) / `adds up per unit·card·device` (terminals, cloud nodes, compute cards). '
      + 'And each has its own **cap** (e.g. server hosts 600 points, web applications 2000, central systems 4000); once the cap is reached that item stops accumulating (G3) — '
      + 'the response uses a warning to say "cap reached / superseded"; treat it as a **stop signal** and move to another item or asset instead of grinding the same one.\n\n'
      + '**Data results score separately (G2)**: mail data, business data, data assets and the like are recorded separately by importance and are not mixed into privilege points; '
      + 'evidence must state the **actual data volume** (e.g. "exported 1,320,000 user records").',
    parameters: {
      engagement: { type: 'string' },
      code: { type: 'string', description: 'the score point code (or point_id / point_name, pick one); verify the real code with redteam_score_list first' },
      point_id: { type: 'number' },
      point_name: { type: 'string' },
      points: { type: 'number', description: '[required for multi-tier entries] which tier this hit scores at (e.g. server host privileges: ordinary 10, admin 50; domain control: tier 1 50, tier 2 20). Left out, the entry\'s main-tier default is used.' },
      target: { type: 'string', description: 'the target asset: URL / ip:port / hostname (**include the port**; the service/system rule is judged from it)' },
      asset_id: { type: 'number', description: 'the target asset\'s id in the store' },
      port: { type: 'number', description: '[recommended] which port this score falls on (the rule is "asset + port"; omit when target already carries a port)' },
      vuln_id: { type: 'number', description: '[recommended] which vulnerability scored it (the report attaches the raw request from it)' },
      step_id: { type: 'number', description: 'the matching attack chain step id (optional)' },
      evidence: { type: 'string', required: true, description: '[required] the result: what was obtained, e.g. "console administrator tomcat/Tomcat@2024 (login verified in a browser)", "database account root/xxx", "exported 1.32 million user records". For multi-tier entries state the tier (e.g. "administrator privileges").' },
      self_created: { type: 'boolean', description: '[important] was this account/privilege **registered or created by you**? If so set true — it is process record only: no score, no report. Do not set it for accounts/privileges someone else already had (default false).' },
      note: { type: 'string' },
      recorded_by: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addScoreHit(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_point_save',
    description: 'Add or modify a score point (points/name/category/description/enabled). The user edits these in the UI too; an agent should only use it when necessary (e.g. finding a score item the rules do not record yet). With an id it modifies, without an id it adds.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', description: 'an existing score point id (pass when modifying)' },
      name: { type: 'string', required: true },
      code: { type: 'string', description: 'short code (recommended when adding, for recording scores)' },
      category: { type: 'string', description: 'category, e.g. account privileges / server privileges / database / network breach / data / core targets' },
      points: { type: 'number', description: 'points value' },
      description: { type: 'string', description: 'the condition for scoring' },
      enabled: { type: 'boolean' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.saveScorePoint(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_assess',
    description: 'Assess an asset\'s "ease of attack": which results are expected (account privileges/RCE/server privileges/database privileges/sensitive data/boundary breach), how high the priority is, and the reasoning. Call it once per asset when recon wraps up, so the commander can rank by cost-effectiveness.',
    parameters: {
      engagement: { type: 'string' },
      asset_id: { type: 'number' },
      ip: { type: 'string' },
      priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'high = likely to yield results / medium = average / low = hard to attack or low value' },
      potential: { type: 'string', description: 'expected result, e.g. "account privileges + RCE", "database privileges", "large amounts of sensitive information"' },
      reason: { type: 'string', description: 'the reasoning: fingerprint/version hits an Nday, unauthenticated API, weak password, exposed database, WAF strength, and so on' },
      assessed_by: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.assessAsset(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  /* ================================================================== Evidence / attack chain / report */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_http_evidence_add',
    description: 'Save an HTTP evidence record: the raw request and response. The report renders it as a raw message pasteable into Burp Suite / Yakit, so request must be a complete, replayable raw request (with the request line, headers such as Host, and a body when needed).',
    parameters: {
      engagement: { type: 'string' },
      vuln_id: { type: 'number', description: 'the associated vulnerability id (recommended)' },
      asset_id: { type: 'number' },
      label: { type: 'string', description: 'what this evidence is for, e.g. "unauthorized read of the user list"' },
      method: { type: 'string', description: 'GET/POST/…' },
      url: { type: 'string' },
      status: { type: 'number', description: 'the response status code' },
      request: { type: 'string', required: true, description: 'the raw request in full (pasteable straight into Burp)' },
      response: { type: 'string', description: 'the response in full or its key excerpt' },
      note: { type: 'string' },
      captured_by: { type: 'string', description: 'the capturing role' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addHttpEvidence(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_chain_add',
    description: 'Record one attack chain step. **"How did this step happen" in the report rests entirely on this record**: where the account and password came from, how the Behinder shell was dropped, how the tunnel was built — all written here with `tool` (the actual command) + `detail` (why it was done, where the lead came from) + `result` (the actual output/result). The attack chain page and the report show them ordered by seq.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      stage: { type: 'string', required: true, enum: ['recon', 'vuln', 'exploit', 'access', 'pivot', 'data', 'other'], description: 'action type (legacy field): recon information gathering | vuln vulnerability found | exploit exploitation | access privilege obtained | pivot internal breakthrough | data sensitive data | other. **Stage attribution uses stage_code**; this field is only a fallback for old data.' },
      title: { type: 'string', required: true, description: 'one sentence on what this step did, e.g. "uploaded a Behinder shell through the console template upload point", "built a socks5 tunnel with suo5"' },
      detail: { type: 'string', description: 'why it was done and where the lead came from, e.g. "login page leaks version Coremail XT 5.0 → matches CVE-2023-xxxx → console template management allows upload"' },
      tool: { type: 'string', description: '[key to report reproduction] **the command actually run**, e.g. `nuclei -t CVE-2021-xxxx.yaml -u http://x`, `suo5-linux-amd64 -t http://x/shell.jsp -l 1080`, `sqlmap -u "http://x?id=1" --dump`. Without this, this step cannot be reproduced in the report.' },
      result: { type: 'string', description: '[key to report reproduction] the actual result/output summary, e.g. `uid=0(root) gid=0(root)`, "returned 200 with 12,000 user records", "console administrator tomcat logged in successfully"' },
      asset_id: { type: 'number' },
      vuln_id: { type: 'number' },
      access_id: { type: 'number' },
      evidence_ref: { type: 'string', description: 'evidence file/session reference, e.g. runs/session-vnc.md' },
      recorded_by: { type: 'string' },
      point_code: { type: 'string', description: '[fill when this step scored] the score point code (e.g. rce / webshell / boundary); the server records a score automatically and links the step and the score together. **evidence must be given too, or it will not score** (the step is still stored).' },
      stage_code: { type: 'string', enum: ['recon', 'internet', 'boundary', 'internal', 'target'], description: 'the operation stage this belongs to (only these 5 are valid): recon (information gathering) | internet (internet-side asset privileges) | boundary (boundary breach · building tunnels) | internal (internal-side asset privileges) | target (target system privileges). Any other value (such as the external/foothold/tunnel/privilege common in outside tools) is ignored and falls back to stage, so the step lands in no stage.' },
      evidence: { type: 'string', description: 'used with point_code: what this score obtained (target asset + account/privilege/data volume) — **no evidence, no score**.' },
      self_created: { type: 'boolean', description: 'used with point_code: is the account/privilege from this step one you **registered or created yourself**? If so true (process record only, no score)' },
      target: { type: 'string', description: 'used with point_code: the target asset' },
      seq: { type: 'number', description: 'when omitted it is appended to the end of the chain' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addChainStep(id, { ...args, engagement: undefined, agent: agentOf(args), recorded_by: args.recorded_by || args.agent })
      /* after storing the step, remind about two things: whether the tool/result the report needs was written, and whether this step's score was recorded */
      const hints = []
      if (!args.tool) hints.push('this step has no `tool` (the actual command): "how it was done" in the report would be blank — add a step to record the command.')
      if (!args.result) hints.push('this step has no `result` (the actual output): the report would lack the evidence of "did it work".')
      if (result && result.score_hint) hints.push(result.score_hint)
      return JSON.stringify({ ok: true, engagement: id, ...result, hints: hints.length > 0 ? hints : undefined }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_chain',
    description: 'Read the full attack chain (in step order) for reporting and for checking whether the chain closes (foothold → privileges → internal breakthrough).',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listChain(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_file_add',
    description: 'Save an attack file (script/POC/EXP/wordlist) that **actually worked** into the target folder, for reuse and delivery. Directory layout: attack-files/<IP|URL host|C segment>/<file name>. evidence is required and must state the verified effect (e.g. "output uid=0", "unauthenticated request returned 200 with data") — **do not include scripts that never worked or were only tried**.',
    parameters: {
      engagement: { type: 'string' },
      target: { type: 'string', required: true, description: 'the target: IP, URL or C segment (several ports of one IP fall under that IP\'s folder)' },
      name: { type: 'string', required: true, description: 'file name, e.g. cve-2021-22893.sh / vnc_brute.py' },
      kind: { type: 'string', enum: ['poc', 'exp', 'script', 'wordlist', 'other'], description: 'type: poc validation / exp exploitation / script / wordlist' },
      description: { type: 'string', description: 'what this file does (one sentence)' },
      evidence: { type: 'string', required: true, description: 'evidence that it works: the output/result/impact actually achieved, or the matching vulnerability/evidence id' },
      content: { type: 'string', description: 'the file content (choose one of this or path)' },
      path: { type: 'string', description: 'path of an existing file (inside the current target directory only, relative or absolute; may be staged in incoming/), copied into the target folder (choose one of this or content)' },
      asset_id: { type: 'number' },
      vuln_id: { type: 'number' },
      created_by: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addAttackFile(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_file_list',
    description: 'List the saved attack files (grouped by target folder). Check here before starting on a target so nothing is rebuilt from scratch.',
    parameters: {
      engagement: { type: 'string' },
      target: { type: 'string', description: 'only one target' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      if (args.target) return JSON.stringify({ ok: true, engagement: id, items: store.listAttackFiles(id, { target: args.target }) }, null, 2)
      return JSON.stringify({ ok: true, engagement: id, folders: store.attackFileTree(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_report_targets',
    description: '[deprecated, use redteam_score_report] View the results report by target (one per IP / URL / C segment): scored vulnerabilities (with raw requests pasteable into Burp/Yakit), obtained privileges, credentials, attack files, attack chain. For reporting per target or checking what a target is still missing.',
    parameters: {
      engagement: { type: 'string' },
      target: { type: 'string', description: 'only the report for one target' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.reportTargets(id, {})
      const picked = args.target ? result.targets.filter((t) => t.key === args.target || t.label === args.target) : result.targets
      return JSON.stringify({
        ok: true, engagement: id, generated_at: result.generated_at, totals: result.totals,
        targets: picked.map((t) => ({ key: t.key, label: t.label, segment: t.segment, stats: t.stats })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_chain',
    description: 'The attack chain: five stages strung together by attack-surface position — ① information gathering (internet side) → ② internet-side asset privileges → ③ boundary breach (building tunnels) → ④ internal-side asset privileges → ⑤ target privileges. Returns each stage\'s goal, **how many points were actually scored and the cumulative total**, the assets involved, and the real tunnels in the boundary-breach stage. At kickoff look at it to see "which stage we are in and which stage to attack next"; when reporting, give conclusions stage by stage.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const chain = store.scoreChain(id)
      return JSON.stringify({
        ok: true, engagement: id,
        totals: { points: chain.summary.points, totalPoints: chain.summary.totalPoints, hits: chain.summary.hits,
          /* how many hits score nothing due to the per-service cap (same asset, same port counts once): account / database privileges */
          serviceCappedHits: chain.summary.serviceCappedHits || 0 },
        stages: (chain.stages || []).map((st) => ({
          code: st.code, name: st.name, goal: st.goal,
          points: st.points, cumulative: st.cumulative, counted: st.counted, hits: st.hits,
          steps: st.steps, tools: st.tools,
          methods: (st.sections || []).map((x) => x.label + ': ' + (x.items || []).join(', ')),
          scored: st.items.map((x) => ({ point: x.point_name, points: x.points, counted: x.counted, target: x.target,
            service: x.service || null, capped: x.capped === true, capped_reason: x.capped_reason || null })),
          assets: (st.assets || []).map((a) => a.ip + (a.scope === 'internal' ? '(internal)' : '(external)') + ' contributed ' + a.points + ' points'),
          tunnels: (st.tunnels || []).map((t) => t.kind + ' ' + t.listen + ' [' + t.status + '] reaches ' + (t.reach || '—')),
        })),
        hint: 'the scoring stage is derived automatically (core-system → target, boundary → boundary breach, the rest by the asset\'s internal/external classification); when writing attack chain steps include stage_code (only recon/internet/boundary/internal/target are accepted) for the step count to land in the right stage — any other value is ignored. Account and database privileges are capped per "same asset, same port": one service is filled by its highest privilege and a repeat hit on the same service is marked capped=true and does not score.',
      }, null, 2)
    },
  })))


  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_report',
    description: 'The attack-scoring-chain reproduction report: only results that "scored" are included (vulnerabilities that scored nothing stay out), and each item carries, where possible, a raw request pasteable into Yakit Repeater for replay. Use this when a deliverable report is needed, not redteam_report.',
    parameters: {
      engagement: { type: 'string' },
      limit: { type: 'number', description: 'how many items at most, default 500' },
      markdown: { type: 'boolean', description: 'true = return the full markdown (default true); false = return item summaries only' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const r = store.scoreReport(id, { limit: args.limit })
      if (args.markdown === false) {
        return JSON.stringify({ ok: true, engagement: id, summary: r.summary,
          items: r.items.map((x) => ({ seq: x.seq, point: x.point_name, points: x.points, counted: x.counted,
            target: x.target, gained: x.gained, requests: x.requests.length, missing_evidence: x.missing_evidence })) }, null, 2)
      }
      return JSON.stringify({ ok: true, engagement: id, summary: r.summary, markdown: r.markdown }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_report',
    description: '[deprecated, use redteam_score_report] Generate a results report (Markdown): only **verified/exploited vulnerabilities of medium severity or above** are included (each with a raw request pasteable into Burp/Yakit), plus the attack chain, obtained privileges and credentials, and remediation advice. Recon asset lists, unverified/false-positive findings, low-severity and informational findings do not appear in the report. To get a finding into the report: first set it to confirmed (verified) or exploited (successfully exploited) with redteam_vuln_update, then add the raw request with redteam_http_evidence_add.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.report(id)
      return JSON.stringify({ ok: true, engagement: id, generated_at: result.generated_at, stats: result.stats, markdown: result.markdown }, null, 2)
    },
  })))

  /* ── Evidence ledger and open unknowns (red team semantics of the REA Evidence idea) ──
     claimed is always "a sub-agent said so"; only observed is "you verified it". Check the
     unverified count before reporting. */

  function ledgerOf(engagementId) {
    if (typeof store.db !== 'function') throw new Error('the red team asset store is unavailable')
    return new EvidenceLedger(store.db(engagementId))
  }
  function unknownsOf(engagementId) {
    if (typeof store.db !== 'function') throw new Error('the red team asset store is unavailable')
    return new UnknownRegistry(store.db(engagementId))
  }

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_record',
    description: 'Record one piece of operation evidence. Core discipline: confidence must be filled in honestly — claimed (a sub-agent reported it verbally; never trusted directly) / observed (you verified it yourself) / derived (reasoned from observed) / inferred (a guess, must be labelled). ev_id is generated from a content hash, so changing one character changes it, and it allows tamper-evident checks after being stored. Related skill: evidence-discipline.',
    parameters: {
      engagement: { type: 'string' },
      operation: { type: 'string', required: true, description: 'the operation name, e.g. "nmap_scan", "webshell_established", "sql_injection_confirmed"' },
      parameters: { type: 'object', additionalProperties: true, description: 'the call parameters (JSON object, part of the hash)' },
      result: { type: 'object', additionalProperties: true, required: true, description: 'the normalized result (JSON object, part of the hash)' },
      confidence: { type: 'string', description: 'claimed | observed | derived | inferred; recorded as inferred when omitted' },
      authority: { type: 'string', description: 'tool-output | database-record | screenshot | request-replay | subagent-report | operator-input, default tool-output' },
      limitations: { type: 'array', items: { type: 'string' }, description: 'limitations, e.g. ["only scanned the Top1000 ports"]' },
      supporting_ev_ids: { type: 'array', items: { type: 'string' }, description: 'other ev_ids supporting this evidence' },
      source_agent: { type: 'string', description: 'who reported it (required for claimed or subagent-report)' },
      raw_ref: { type: 'string', description: 'a reference to the raw evidence, for later cross-checking' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = ledgerOf(id).record({
        operation: args.operation,
        parameters: args.parameters ?? {},
        result: args.result,
        confidence: args.confidence,
        authority: args.authority,
        limitations: args.limitations ?? [],
        supporting_ev_ids: args.supporting_ev_ids ?? [],
        source_agent: args.source_agent,
        raw_ref: args.raw_ref,
        recorded_by: agentOf(args),
        engagement_id: id,
      })
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_verify',
    description: 'Verify the given content against the hash recorded in the ledger. matched only means the content is identical; claimed or inferred still needs independent verification.',
    parameters: {
      engagement: { type: 'string' },
      operation: { type: 'string', required: true },
      parameters: { type: 'object', additionalProperties: true },
      result: { type: 'object', additionalProperties: true, required: true },
      confidence: { type: 'string' },
      authority: { type: 'string' },
      limitations: { type: 'array', items: { type: 'string' } },
      supporting_ev_ids: { type: 'array', items: { type: 'string' } },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = ledgerOf(id).verify({
        operation: args.operation,
        parameters: args.parameters ?? {},
        result: args.result,
        confidence: args.confidence ?? 'inferred',
        authority: args.authority ?? 'tool-output',
        limitations: args.limitations ?? [],
        supporting_ev_ids: args.supporting_ev_ids ?? [],
      })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_upgrade',
    description: 'Upgrade claimed / inferred to observed. verified_result (the output/data you verified yourself) is mandatory.',
    parameters: {
      engagement: { type: 'string' },
      claimed_ev_id: { type: 'string', required: true, description: 'the evidence ID to upgrade' },
      verified_result: { required: true, type: 'object', additionalProperties: true, description: 'the actual result after verifying yourself' },
      verified_by: { type: 'string', description: 'who verified it, default coordinator' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = ledgerOf(id).upgrade({
        claimed_ev_id: args.claimed_ev_id,
        verified_result: args.verified_result,
        verified_by: args.verified_by ?? agentOf(args),
      })
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_list',
    description: 'List the evidence ledger entries, filterable by operation / confidence. Before reporting, confirm there is no claimed entry left un-upgraded.',
    parameters: {
      engagement: { type: 'string' },
      operation: { type: 'string' },
      confidence: { type: 'string', description: 'claimed | observed | derived | inferred' },
      limit: { type: 'number' },
      offset: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const items = ledgerOf(id).list({
        operation: args.operation,
        confidence: args.confidence,
        engagement_id: id,
        limit: args.limit ?? 50,
        offset: args.offset ?? 0,
      })
      return JSON.stringify({ ok: true, engagement: id, items }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unverified_count',
    description: 'How many claimed/inferred entries on the current target are still not verified end to end. When it returns >0 the report must mention the unverified count.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const count = ledgerOf(id).countUnresolvedClaims(id)
      return JSON.stringify({
        ok: true, engagement: id, unverified_count: count,
        hint: count > 0 ? `${count} claimed/inferred entries are still not verified end to end; do not say "obtained" when reporting` : 'there are no unverified records in the ledger',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unknown_record',
    description: 'Record an unresolved operation question. Identical question+domain pairs are deduplicated.',
    parameters: {
      engagement: { type: 'string' },
      question: { type: 'string', required: true },
      severity: { type: 'string', description: 'low | medium | high | critical, default medium' },
      domain: { type: 'string', description: 'e.g. internal-recon / boundary-break / lateral-movement' },
      recommended_probe: { type: 'string', description: 'the suggested verification method' },
      supporting_ev_ids: { type: 'array', items: { type: 'string' } },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = unknownsOf(id).record({
        question: args.question,
        severity: args.severity ?? 'medium',
        domain: args.domain ?? 'general',
        recommended_probe: args.recommended_probe,
        supporting_ev_ids: args.supporting_ev_ids ?? [],
        engagement_id: id,
        recorded_by: agentOf(args),
      })
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unknown_resolve',
    description: 'Mark an unresolved question as resolved / contradicted / withdrawn.',
    parameters: {
      engagement: { type: 'string' },
      unk_id: { type: 'string', required: true },
      disposition: { type: 'string', required: true, description: 'resolved | contradicted | withdrawn' },
      resolution: { type: 'string', description: 'how it was resolved' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = unknownsOf(id).resolve(args.unk_id, args.disposition, args.resolution, agentOf(args))
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unknown_list',
    description: 'List unresolved operation questions; check the open ones before dispatching work.',
    parameters: {
      engagement: { type: 'string' },
      status: { type: 'string', description: 'open | investigating | blocked | contradicted | resolved | withdrawn' },
      severity: { type: 'string' },
      limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const items = unknownsOf(id).list({
        status: args.status ?? 'open',
        severity: args.severity,
        engagement_id: id,
        limit: args.limit ?? 50,
      })
      return JSON.stringify({ ok: true, engagement: id, items }, null, 2)
    },
  })))

  /* ── Knowledge base (POC/EXP): global, shared and reused across targets ────────────────
     Why a separate group of tools: a general-purpose POC/EXP is a one-time investment reused
     for a long time. Check here before attacking an Nday/1day and you save a whole round of
     "search the internet + write it + debug it"; a verified, working general-purpose POC/EXP
     must be written back so later targets and agents can use it directly. */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_search',
    description: '[the first step before attacking an Nday/1day] check the two "ready-made" layers first: ① **the knowledge base** (general POC/EXP accumulated locally, shared across targets, sorted "verified → reuse count") ② **the local nuclei template library** (tens of thousands of templates, CVE/component names hit directly). On a hit, use it: fetch the full text of a knowledge-base entry with redteam_poc_get, run a template directly with `nuclei -t <relative path>`. **Do not search the internet again or rewrite it from scratch**. With neither layer hitting, search the internet or write it yourself, then write it back into the knowledge base with redteam_poc_add once it works.',
    parameters: {
      q: { type: 'string', description: 'keywords: component + version, vulnerability name, path fragment, a string from the body — anything' },
      cve: { type: 'string', description: 'CVE / CNVD number, e.g. CVE-2023-21839' },
      component: { type: 'string', description: 'component/product name, e.g. Weblogic, Shiro, Weaver OA, Nacos' },
      kind: { type: 'string', description: 'poc | exp | script | template | payload' },
      category: { type: 'string', description: 'filter by **category** (multiple values, comma separated): rce | deserialization | file-upload | sqli | unauthorized | auth-bypass | weak-password | ssrf | xxe | path-traversal | info-leak | privesc | tunnel | other' },
      engagement: { type: 'string', description: 'filter by **source target** (target id or name keyword): only experience "verified on a certain organization"' },
      asset_target: { type: 'string', description: 'filter by **discovery asset** (IP / domain / URL fragment)' },
      language: { type: 'string', description: 'python | go | java | bash | http | nuclei | js | php' },
      source: { type: 'string', description: 'web (internet) | self (hand-written) | manual (manual) | nuclei-template' },
      verified: { type: 'boolean', description: 'true = only ones verified by an actual test (prefer these)' },
      templateLimit: { type: 'number', description: 'how many local nuclei templates to return at most, default 20' },
      limit: { type: 'number', description: 'knowledge-base entry limit, default 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const items = store.searchPocs(args)
      const stats = store.pocStats()
      const q = args.q || args.cve || args.component || ''
      /* templateStats() / nucleiTemplatesDir() both scan the template directory: **compute each once per call**.
         This little block used to call templateStats() three times in a row (a 13k-template directory walked each time). */
      const tplStats = store.templateStats()
      const tpl = (q || args.category)
        ? store.searchTemplates(q, Math.min(Number(args.templateLimit) || 20, 100), 0, args.category || '')
        : { dir: tplStats.dir || store.nucleiTemplatesDir() || null, total: tplStats.total, items: [], byCategory: tplStats.byCategory }
      const hit = items.length > 0 || (tpl.items || []).length > 0
      return JSON.stringify({
        ok: true,
        knowledge_base: {
          total: stats.total, verified: stats.verified, reused: stats.reused,
          /* category overview: lets an agent see "how much of each kind of weapon is already stockpiled" and know what is missing */
          by_category: (stats.byCategory || []).filter((c) => c.n > 0).map((c) => c.name + ' ' + c.n + ' (verified ' + c.verified + ')'),
          by_engagement: (stats.byEngagement || []).slice(0, 10).map((e) => e.engagement + ' ' + e.n),
        },
        local_templates: {
          dir: tplStats.dir, total: tplStats.total, cve_templates: tplStats.cve,
          matched: Number.isInteger(tpl.matched) ? tpl.matched : (tpl.items || []).length,
          by_category: (tplStats.byCategory || []).filter((c) => c.n > 0).map((c) => c.name + ' ' + c.n),
        },
        count: items.length,
        hint: hit
          ? 'ready-made hits: fetch a knowledge-base entry in full with redteam_poc_get; run a nuclei template directly with `nuclei -t <template relative path>`. Record a reuse with redteam_poc_use after using it.'
          : 'neither the knowledge base nor the local template library has it: search the internet (web_search / GitHub / ExploitDB / vendor advisories) or write it yourself; once it works, be sure to write it back with redteam_poc_add (with category + engagement + asset_target + verified_note).',
        templates: (tpl.items || []).map((t) => ({ path: t.path, name: t.name, severity: t.severity, tags: t.tags })),
        items: items.map((x) => ({
          id: x.id, code: x.code, title: x.title, kind: x.kind, category: x.category, cve: x.cve, component: x.component,
          versions: x.versions, language: x.language, source: x.source, source_url: x.source_url,
          verified: x.verified === 1, verified_note: x.verified_note, hit_count: x.hit_count,
          /* provenance: which lesson, which target, which asset, when it was created */
          engagement: x.engagement_name || x.engagement_id || null, asset_target: x.asset_target || null,
          found_by_agent: x.found_by_agent || null, created_at: x.created_at,
          tags: x.tags, usage: x.usage, path: x.path, has_content: x.has_content === 1,
        })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_get',
    description: 'Fetch the **complete content** of a knowledge-base POC/EXP (body + usage + verification record + path on disk); use it as is or adapt it into a target-specific script. When id is not passed, code can be used (the code field in a redteam_poc_search result).',
    parameters: {
      id: { type: 'number', description: 'knowledge-base entry id' },
      code: { type: 'string', description: 'the entry\'s stable identifier (the code in a search result)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const row = store.getPoc(args.id !== undefined ? args.id : args.code)
      if (row === undefined) return JSON.stringify({ ok: false, error: 'no such entry in the knowledge base (search with redteam_poc_search first)' }, null, 2)
      return JSON.stringify({ ok: true, ...row }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_add',
    description: 'Write a **general-purpose, reusable** POC/EXP into the knowledge base (shared across targets). Anything taken from the internet, written by hand, or already verified working goes here — record only what really works, with its source and verification evidence. The test: what **still works against another target** goes in the knowledge base; a script that only works against this target goes through redteam_attack_file_add (the attack files page). The same name (same code) merges and refreshes, so it can be used to update a version.\n\n**The three things to write back (without them the panel has no category and the source cannot be traced)**: ① `category`; ② `engagement` + `asset_target` — on which target and which asset this knowledge was discovered and verified; ③ `verified` + `verified_note` — the verification evidence.',
    parameters: {
      title: { type: 'string', required: true, description: 'title: component + vulnerability name/number, e.g. "Weblogic T3 deserialization CVE-2023-21839"' },
      kind: { type: 'string', description: 'poc (validation) | exp (exploitation) | script | template | payload' },
      category: { type: 'string', description: '[category, recommended] rce remote command execution | deserialization | file-upload file upload getshell | sqli SQL injection | unauthorized unauthorized access | auth-bypass auth bypass/privilege escalation | weak-password weak password | ssrf | xxe | path-traversal directory traversal/arbitrary file read | info-leak information disclosure | privesc privilege escalation/lateral movement | tunnel tunnel/proxy | other other' },
      cve: { type: 'string', description: 'CVE / CNVD number' },
      component: { type: 'string', description: 'component/product name (for searching by component)' },
      versions: { type: 'string', description: 'affected version range' },
      severity: { type: 'string', description: 'critical | high | medium | low' },
      language: { type: 'string', description: 'python | go | java | bash | http | nuclei | js | php' },
      source: { type: 'string', description: 'web (pulled from the internet) | self (hand-written) | manual (manual) | nuclei-template' },
      source_url: { type: 'string', description: 'the source link (required for internet sources, for cross-checking)' },
      description: { type: 'string', description: 'what this POC does, the key mechanism, the preconditions' },
      usage: { type: 'string', description: 'usage: a full command-line example + the parameters to substitute' },
      content: { type: 'string', description: 'the body: script/POC source, raw request packet, nuclei template, invocation steps' },
      path: { type: 'string', description: 'alternatively a local file path (relative to pocs/ or absolute) whose body the knowledge base reads' },
      filename: { type: 'string', description: 'the file name the body is saved under; defaults by language (poc.py / poc.sh / poc.yaml…)' },
      verified: { type: 'boolean', description: 'whether it has been verified by an actual test (**set true only for what was verified on a real target**)' },
      verified_note: { type: 'string', description: 'verification evidence: on which target, what output/result, whether authentication is needed' },
      engagement: { type: 'string', description: '[source target] which target this knowledge was discovered/verified on (target id or organization name)' },
      asset_target: { type: 'string', description: '[discovery asset] which asset/which target it was verified on, e.g. 10.1.2.3:8080 or http://oa.demo.com' },
      found_by_agent: { type: 'string', description: 'the role code that found it (recon / assess / vuln-scan / exploit / internal)' },
      tags: { type: 'string', description: 'comma separated tags, e.g. "java,deserialization,rce"' },
      created_by: { type: 'string', description: 'which role/agent added it' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      /* in this tool the engagement parameter means "source target", not "which target this acts on",
         so it must not go through resolveEngagement; only complete the names, recording both the id and
         the display name so the panel can group them. */
      const payload = Object.assign({}, args)
      if (typeof args.engagement === 'string' && args.engagement.trim() !== '') {
        const wanted = args.engagement.trim()
        const hit = store.listEngagements().find((e) => e.id === wanted || String(e.name) === wanted || String(e.name).includes(wanted))
        payload.engagement_id = hit ? hit.id : wanted
        payload.engagement_name = hit ? hit.name : wanted
      }
      const r = store.savePoc(payload)
      const stats = store.pocStats()
      return JSON.stringify({
        ok: true, created: r.created, code: r.poc.code, path: r.path,
        category: r.poc.category, engagement: r.poc.engagement_name || r.poc.engagement_id || null,
        asset_target: r.poc.asset_target || null, created_at: r.poc.created_at,
        verified: r.poc.verified === 1,
        hint: 'added to the knowledge base (category: ' + (r.poc.category || 'other') + ', created: ' + r.poc.created_at + '); '
          + 'agents on any later target will hit it directly with redteam_poc_search; the knowledge base now holds ' + stats.total + ' entries.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_list',
    description: 'List the POC/EXP in the knowledge base (filterable by kind/source/component/verified; no filters means everything). For taking stock of "which ready-made weapons we already have" and avoiding duplicate collection.',
    parameters: {
      kind: { type: 'string' }, source: { type: 'string' }, component: { type: 'string' },
      verified: { type: 'boolean' }, limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const items = store.searchPocs(args)
      const stats = store.pocStats()
      return JSON.stringify({ ok: true, stats: { total: stats.total, verified: stats.verified, by_kind: stats.byKind, by_source: stats.bySource },
        count: items.length,
        items: items.map((x) => ({ id: x.id, code: x.code, title: x.title, kind: x.kind, cve: x.cve, component: x.component,
          language: x.language, source: x.source, verified: x.verified === 1, hit_count: x.hit_count, tags: x.tags })) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_update',
    description: 'Update a knowledge-base entry: add the verification verdict (verified + verified_note), fix affected versions, add usage or body, change tags. **After it passes on a real target, always come back and set verified to true with the evidence written down** — later agents prefer verified entries.',
    parameters: {
      id: { type: 'number', description: 'knowledge-base entry id' },
      code: { type: 'string', description: 'or name the entry by code' },
      patch: {
        type: 'object', additionalProperties: true,
        description: '{ verified, verified_note, versions, usage, description, content, tags, severity, component, cve, source, source_url, language }',
      },
      verified: { type: 'boolean', description: 'shortcut: pass verified directly' },
      verified_note: { type: 'string', description: 'shortcut: pass the verification evidence directly' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const patch = Object.assign({}, args.patch || {})
      if (args.verified !== undefined) patch.verified = args.verified
      if (args.verified_note !== undefined) patch.verified_note = args.verified_note
      const row = store.updatePoc(args.id !== undefined ? args.id : args.code, patch)
      return JSON.stringify({ ok: true, id: row.id, code: row.code, verified: row.verified === 1, verified_note: row.verified_note, updated_at: row.updated_at }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_use',
    description: 'Record one reuse of a knowledge-base POC/EXP (which target/goal it was used on). Entries with a high reuse count rank first, so newcomers pick weapons already proven in the field.',
    parameters: {
      id: { type: 'number' },
      code: { type: 'string' },
      used_on: { type: 'string', description: 'where it was used: target name / target IP / URL' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const r = store.markPocUsed(args.id !== undefined ? args.id : args.code, args.used_on)
      return JSON.stringify(r, null, 2)
    },
  })))

  /* ================================================================== Asset discovery timeline */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_timeline',
    description: 'The asset "discovery time" view: aggregates per day how many assets were collected (separating internal/external), and lists the most recently discovered assets. For answering "when was this asset discovered", checking for gaps in information gathering, and for closing off a collection round.',
    parameters: {
      engagement: { type: 'string' },
      limit: { type: 'number', description: 'how many recent assets, default 50' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const data = store.discoveryTimeline(id, { limit: args.limit })
      return JSON.stringify({
        ok: true, engagement: id,
        span: data.span,
        days: data.days,
        recent: data.recent.map((a) => ({
          id: a.id, ip: a.ip, scope: a.scope, state: a.state, name: a.primary_name,
          discovered_at: a.discovered_at, last_seen: a.last_seen, open_ports: a.open_ports, priority: a.priority,
        })),
        hint: 'discovery time = the moment this asset **first entered this store**; repeated collection only refreshes last_seen.'
          + ' The report appendix and the asset mapping page both sort by it.',
      }, null, 2)
    },
  })))
}
