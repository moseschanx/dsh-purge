/**
 * Scoring rules: the judging vocabulary + the default score points (zero dependencies, only
 * node: built-in modules).
 *
 * Extracted from core.js, and **the one piece of code this project most deserves to be read
 * on its own**: the panel / report / attack chain totals must agree, and that rests on
 * applyScoreCaps and evaluateScoreBoard here being the **single implementation** — writing
 * them three times would inevitably drift into three different vocabularies.
 *
 * Division of labour:
 *   · applyScoreCaps       — given hit rows, mark which ones score and which are capped/over the cap;
 *   · evaluateScoreBoard   — wraps "read metadata + call applyScoreCaps + fill in the marks" into one entry;
 *   · DEFAULT_SCORE_POINTS — the score point definitions expanded from the rules document (src/rule/cap/dedup_scope).
 */

/* targetHasIpv6Host has to recognize IPv6 literals: reuse the one implementation in ip-utils so two regexes cannot drift apart */
import { isIpv6 } from './ip-utils.js'

/* ------------------------------------------------------------------ Judging rules */

/* ------------------------------------------------------------------ Judging rules */

/**
 * What counts as a "real tunnel" (the proof of a boundary breach / internal breach):
 * **it must cross the target boundary**, i.e. one end of the channel is on the target side.
 * Three cases:
 *   · target-outbound: the target connects out to my server (reverse shell landing, frp/Stowaway client running on the target)
 *   · target-http: over a target WebShell/HTTP channel (suo5, Neo-ReGeorg, reGeorg, a self-written HTTP tunnel)
 *   · target-agent: a tunnel forwarded through a controlled process/session on the target (SSH -R initiated by the target, etc.)
 * What does not count: self-only — a proxy or server opened only on your own VPS / self-hosted server, never touching the target.
 */
const TUNNEL_ENTRY_KINDS = {
  'target-outbound': 'the target connects outbound (reverse shell / frp client running on the target)',
  'target-http': 'over a target WebShell/HTTP channel (suo5 / Neo-ReGeorg)',
  'target-agent': 'forwarded through a controlled process/session on the target (SSH -R etc.)',
  'self-only': 'on your own VPS/self-hosted server only (not a breach)',
}
export { TUNNEL_ENTRY_KINDS }

/** Whether this tunnel counts as "crossing the target boundary". Undeclared (old data / not filled in) returns null; the UI shows it as "to be confirmed". */
export function tunnelIsLegit(entryKind) {
  const k = String(entryKind || '').trim()
  if (k === '') return null
  return k !== 'self-only'
}

/**
 * Account/privilege score points: **an account you registered or created yourself does not
 * count as gaining privileges** (drill scoring is about "getting holds of what someone else
 * already has"). When these score points are hit they require a self_created declaration, so
 * self-registration is not counted as a result.
 */
const ACCOUNT_POINT_CODES = ['web-account-user', 'web-account-admin', 'server-shell', 'db-access', 'internal-pivot', 'core-system']
export { ACCOUNT_POINT_CODES }

/**
 * Score points capped per "service": **the same port on the same asset scores only once**.
 *
 *   · Account type (web-account-user / web-account-admin) — getting the highest-privilege
 *     account fills that service: a normal account is 10 points, an administrator 20, and
 *     further accounts on the same service do not add anything
 *     (the two account types count as **one class**: take a normal account first and an
 *     administrator later and only the administrator entry scores, the total using the
 *     highest one).
 *   · Database type (db-access) — the same rule: one database privilege fills it; a second
 *     database account on the same service does not score again.
 *
 * Other score points (webshell/rce/sensitive-data/boundary/…) still have no cap and add up
 * per hit.
 */
const SERVICE_CAPPED_POINT_CODES = ['web-account-user', 'web-account-admin', 'db-access']
export { SERVICE_CAPPED_POINT_CODES }

// Only a bracketed IPv6 literal can carry an explicit port. Drop user
// information before building report labels or grouping service records.
function splitAuthority(target) {
  const text = String(target || '').trim()
  const parts = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/?#\s]+)/i.exec(text)
  if (!parts) return null
  const scheme = (parts[1] || '').toLowerCase()
  const hostport = parts[2].slice(parts[2].lastIndexOf('@') + 1).toLowerCase()
  if (hostport.indexOf(':') !== hostport.lastIndexOf(':') && isIpv6(hostport)) {
    return { scheme, host: '[' + hostport + ']', port: null }
  }
  const match = /^(\[[^\]]+\]|[^:\[\]]+)(?::(\d{1,5}))?$/.exec(hostport)
  if (!match || (match[1].startsWith('[') && !isIpv6(match[1].slice(1, -1)))) return null
  const port = normalizePort(match[2])
  if (match[2] && port === null) return null
  return { scheme, host: match[1], port }
}

/**
 * Parse the port out of target: `http://h:8080/x`, `10.0.0.5:6379`, `10.0.0.5:22`.
 * Returns null when there is no port or it cannot be parsed (**do not invent 80/443**, or
 * different services get merged into one).
 */
export function parseTargetPort(target) {
  return splitAuthority(target)?.port ?? null
}

/** The port value from the store column (an old store may hold null/0/an empty string). */
function normalizePort(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null
}

/**
 * Take the "service identifier" host[:port] from target.
 *   · the port is the explicitly written one; when absent, infer the protocol default
 *     (http→80, https→443, anything else→no inference), so `http://h/x` and
 *     `http://h:80/y` land on the same service;
 *   · path/parameters/query string are all dropped (`http://h:8080/a/b?c=1` → `h:8080`).
 * Returns null when no host can be parsed.
 */
function targetAuthority(target) {
  const parsed = splitAuthority(target)
  if (parsed === null) return null
  const { scheme } = parsed
  let port = parsed.port
  /* when no port is written, fill the protocol default: otherwise two spellings of one service would be counted as two services and scored twice */
  if (port === null) {
    if (scheme === 'http') port = 80
    else if (scheme === 'https') port = 443
  }
  return port === null ? parsed.host : parsed.host + ':' + port
}

/**
 * The "service" key: the granularity of score capping = one port on one asset.
 *   · target parses to host[:port] → use it (`t10.20.30.40:3306`) — the same service may be
 *     recorded by different people, some with asset_id and some with only a target; going by
 *     the target is the only way to group them together;
 *   · target does not parse (missing / only a name) → fall back to the asset: with a port
 *     use `a<id>:<port>`, without one record `a<id>:0` (that asset's unknown port);
 *   · neither available → null (no service information; this hit takes no part in capping).
 */
export function scoreServiceKey(hit = {}) {
  const authority = targetAuthority(hit.target)
  if (authority !== null) return 't' + authority
  const assetId = hit.asset_id === null || hit.asset_id === undefined || hit.asset_id === '' ? null : Number(hit.asset_id)
  if (assetId === null) return null
  const port = normalizePort(hit.port)
  return 'a' + assetId + ':' + (port === null ? 0 : port)
}

/** A readable "service" label for alerts/reports (e.g. `10.1.2.3:8080`). */
export function serviceLabel(hit = {}, assetIp) {
  const ip = assetIp || hit.asset_ip || ''
  const port = normalizePort(hit.port) ?? parseTargetPort(hit.target)
  if (ip !== '') return port === null ? ip : ip + ':' + port
  /* without an asset id, use the target's host[:port] (drop the path and parameters; do not use the whole URL as a service name); fill the port from the store column when target does not write it, so the service is obvious at a glance. */
  const authority = targetAuthority(hit.target)
  if (authority === null) return hit.target && !String(hit.target).includes('@') ? String(hit.target) : '(unlabelled service)'
  if (port !== null && !/:\d{1,5}$/.test(authority)) return authority + ':' + port
  return authority
}

/**
 * The **single implementation** of score capping and deduplication (data-driven since v0.11.0).
 *
 * The deciding fields come from the score point itself (`score_point.rule / cap / dedup_scope`)
 * rather than a hardcoded list in code:
 *   · `dedup_scope = service` — one (asset, port) counts only its highest-scoring hit;
 *   · `dedup_scope = system`  — one (asset, port, system name) counts only its highest
 *     privilege hit, used for "a system counts its highest privilege only once" (mail/OA/
 *     central systems etc.);
 *   · `dedup_scope = target`  — the whole target counts once (crossing a network boundary,
 *     IPv6 bonus);
 *   · `dedup_scope = none`    — no deduplication; adds up per machine/card/node (compute
 *     cards etc.).
 * After that hits accumulate per `rule` group, and anything above that rule's `cap` is marked
 * `capped` (cap = 0 means no cap).
 *
 * `self_created = 1` (an account you registered/created yourself) never scores anyway — it
 * neither competes nor takes a slot.
 *
 * @param {Array} rows - hit rows (need code / points / asset_id / port / target / recorded_at;
 *                       optional system_key for `system` scope)
 * @param {Map|Object|null} pointsByCode - code → `{rule, cap, dedup_scope, points}`;
 *                       when omitted it degrades to "each code its own group, dedupe only, no
 *                       cap" (for older callers)
 * @returns {{capped:number, items:Array, caps:Map}} the marked rows + number of capped hits + cap usage per rule
 */
export function applyScoreCaps(rows = [], pointsByCode = null, nameByAsset = null) {
  const metaOf = (r) => {
    const m = pointsByCode === null || pointsByCode === undefined
      ? undefined
      : (typeof pointsByCode.get === 'function' ? pointsByCode.get(r.code) : pointsByCode[r.code])
    const rule = m && m.rule !== null && m.rule !== undefined ? Number(m.rule) : null
    const legacyScope = legacyCapGroup(r.code)
    return {
      group: rule === null ? 'code:' + String(r.code || '') : 'rule:' + rule,
      cap: m && Number(m.cap) > 0 ? Number(m.cap) : 0,
      scope: (m && m.dedup_scope) || legacyScope || 'none',
      rule,
    }
  }
  const flagged = (rows || []).map((r) => {
    const m = metaOf(r)
    return {
      ...r, capped: false, capped_by_id: null, capped_reason_kind: null,
      service_key: null, cap_group: m.group, dedup_scope: m.scope, rule: m.rule, rule_cap: m.cap,
    }
  })

  /* ① Deduplicate by counting scope: within one scope key keep only the highest-scoring hit (ties go to the earlier record) */
  const buckets = new Map()
  for (const r of flagged) {
    if (Number(r.self_created) === 1) continue
    const scope = r.dedup_scope
    if (scope === 'none' || scope === null || scope === undefined) continue
    let key
    if (scope === 'target') key = 'target'
    else if (scope === 'system') key = 'sys:' + String(systemKeyOf(r, nameByAsset) || '')
    else {
      /* The `service` scope needs a real service key (`t<host[:port]>` / `a<id>:<port>`).
         When no service information is available it **takes no part in deduplication**, rather
         than falling back to "each row its own key" — the latter makes keys like `svc:#hit7`
         knock out every other hit of the same scope: measured, 61 of 62 terminal-access hits
         without a target were judged dedup and not scored, leaving only 1, which silently eats
         results. Better to cap too little than to cap wrongly: if the service cannot be
         identified, each hit counts on its own. */
      const svc = scoreServiceKey(r)
      if (svc === null || svc === undefined || String(svc) === '') continue
      key = 'svc:' + String(svc)
    }
    if (key === '' || key === 'svc:null' || key === 'sys:null') continue
    const k = r.cap_group + '|' + key
    if (!buckets.has(k)) buckets.set(k, [])
    buckets.get(k).push(r)
  }
  let capped = 0
  for (const list of buckets.values()) {
    if (list.length < 2) continue
    const best = pickBestHit(list)
    for (const r of list) {
      if (r === best) continue
      r.capped = true
      r.capped_by_id = best.id
      r.capped_by_points = Number(best.points) || 0
      r.capped_by_evidence = best.evidence || null
      r.capped_reason_kind = 'dedup'
      capped += 1
    }
  }

  /* ② Rule cap: scoring hits of the same rule must not accumulate past cap (accumulate from highest to lowest score; anything beyond is marked capped) */
  const caps = new Map()
  const byRule = new Map()
  for (const r of flagged) {
    if (r.capped === true || Number(r.self_created) === 1) continue
    if (r.rule_cap <= 0) continue
    if (!byRule.has(r.cap_group)) byRule.set(r.cap_group, [])
    byRule.get(r.cap_group).push(r)
  }
  for (const [group, list] of byRule.entries()) {
    const cap = list[0].rule_cap
    const ordered = [...list].sort((a, b) => {
      const pa = Number(a.points) || 0; const pb = Number(b.points) || 0
      if (pb !== pa) return pb - pa
      return Number(a.id) - Number(b.id)
    })
    let used = 0; let nCapped = 0
    for (const r of ordered) {
      const pts = Number(r.points) || 0
      if (used + pts > cap) {
        r.capped = true
        r.capped_reason_kind = 'cap'
        r.capped_by_points = null
        nCapped += 1
        capped += 1
      } else {
        used += pts
      }
    }
    caps.set(group, { rule: list[0].rule, cap, used, capped: nCapped })
  }
  return { capped, items: flagged, caps }
}

/**
 * The "system key" used for `system` scope deduplication.
 *
 * The rule wording is "a system counts its highest privilege only once" (mail, OA, central
 * systems etc.). Judgement order:
 *   ① the hit's own `system_key` (explicitly given by the caller, the most accurate);
 *   ② the asset's `primary_name` (the preferred name of the system/domain); asset names
 *      usually cover one system, the closest thing to "the same system";
 *   ③ fall back to the service key (asset:port).
 * If all three are unavailable, return null — then it **takes no part in that scope's
 * deduplication**; better no cap than a wrong one.
 */
function systemKeyOf(hit = {}, nameByAsset = null) {
  const svc = scoreServiceKey(hit)
  const svcText = svc === null || svc === undefined ? '' : String(svc)

  /* ① The caller's explicit system_key: **only trusted when it carries the service key prefix
     (t<host[:port]> / a<id>:<port>)**. Callers (listScorePoints / scoreReport / scoreChain)
     prebuild keys like `asset name|port`, which degrade to `"|8080"` when the asset has no
     name yet — trusting that directly would merge 10.7.7.7:8080 and 10.7.7.8:8080 into "the
     same system" and waste another host's results on a cap.
     When it cannot be trusted, **keep going** and fall back to the service key, rather than
     dropping the whole system scope. */
  const explicit = String(hit.system_key || '').trim()
  if (explicit !== '' && (svcText === '' || explicit.includes(svcText))) {
    /* with no service key to verify against, require the name part to be non-empty (so a stray key that only knows a port does not merge every service) */
    const head = explicit.split('|')[0]
    if (svcText !== '' || String(head).trim() !== '') return explicit
  }

  /* ② Asset name (preferred system/domain name) + service key — **this is the main system
     scope path**. The rule wording is "a system counts its highest privilege only once",
     covering "same system + same port": one system running on several hosts or ports is
     several instances, each counting its own highest privilege.
     ⚠️ If you really need "once across hosts and ports", pass an explicit system_key and use
     the same value everywhere (see ① above) — but then confirm yourself that these hits really
     are the same system instance. */
  const id = hit.asset_id === null || hit.asset_id === undefined || hit.asset_id === '' ? null : Number(hit.asset_id)
  const nameOf = (assetId) => {
    if (assetId === null || nameByAsset === null || nameByAsset === undefined) return null
    const raw = typeof nameByAsset.get === 'function' ? nameByAsset.get(assetId) : nameByAsset[assetId]
    const text = raw === null || raw === undefined ? '' : String(raw).trim()
    return text === '' ? null : text
  }
  const name = nameOf(id)
  if (name !== null) return name + '|' + svcText

  /* ③ Fall back to the service key: one (asset, port) counts its highest privilege once —
     equivalent to the service scope, and the fallback for "system, application and database
     privileges on one host count the highest privilege only once" (G1). */
  if (svcText !== '') return svcText

  /* ④ All three unavailable (no asset_id, no system name, target parses to no host): fall back
     to **this hit's own id** — i.e. "all different", each counts on its own.
     Better to cap too little than to cap wrongly: calling two indistinguishable hits "the same
     system" would waste the user's results for nothing.
     ⚠️ Math.random() must **not** be used here: the same hit would get different keys on two
     calls (panel / report / attack chain) and the counting would become unstable. */
  return '#hit' + String(hit.id ?? '0')
}

/** Pick "the one that scores" from a group of hits in the same scope: highest score, ties go to the earlier record (the smaller id). */
function pickBestHit(list) {
  return list.reduce((a, b) => {
    const pa = Number(a.points) || 0; const pb = Number(b.points) || 0
    if (pb !== pa) return pb > pa ? b : a
    return Number(b.id) < Number(a.id) ? b : a
  }, list[0])
}

/** Legacy grouping (compatible with v0.10 and earlier: account and database types capped per "same asset, same port"). */
function legacyCapGroup(code) {
  const c = String(code || '').trim()
  if (c === 'web-account-user' || c === 'web-account-admin') return 'service'
  return SERVICE_CAPPED_POINT_CODES.includes(c) ? 'service' : null
}


/**
 * Read score point metadata (code → `{ rule, cap, dedup_scope, points, enabled, builtin, src }`).
 * Shared by the panel / report / attack chain, so "the same rules read three times and a
 * different field missed each time" cannot happen.
 * @param db - the target store handle.
 */
function loadScoreMeta(db) {
  return new Map(db.prepare('SELECT code, rule, cap, dedup_scope, points, enabled, builtin, src FROM score_point')
    .all()
    .map((r) => [String(r.code), {
      rule: r.rule === null || r.rule === undefined ? null : Number(r.rule),
      cap: Number(r.cap) || 0,
      dedup_scope: r.dedup_scope || 'service',
      points: Number(r.points) || 0,
      enabled: r.enabled === null || r.enabled === undefined ? 1 : Number(r.enabled),
      builtin: Number(r.builtin) === 1,
      src: r.src === null || r.src === undefined ? null : Number(r.src),
    }]))
}

/**
 * Asset id → system name (primary_name); the `system` scope uses it to group "the same system"
 * together.
 * @param db - the target store handle.
 */
function loadAssetNames(db) {
  return new Map(db.prepare('SELECT id, primary_name FROM asset').all()
    .filter((a) => a.primary_name).map((a) => [Number(a.id), a.primary_name]))
}

/**
 * The **actual points** of this hit = tier points × multiplier.
 *   · tier points: the hit's own value wins (the merged version carries several tiers in one
 *     row), falling back to the score point's default;
 *   · multiplier: G5 data scale doubled (over 100 million rows / 10TB, or controlling a
 *     knowledge-base related system) ×2, G6 IPv6 results ×3. The multiplier applies to the
 *     **privilege points**, so it is multiplied into the points and capped together with them
 *     (the document requires "the cap is still the original cap of that system type; a
 *     multiplier never breaks the cap").
 */
function hitPointsOf(hit = {}, metaByCode = null) {
  let base = 0
  if (hit.points !== null && hit.points !== undefined && hit.points !== '') {
    base = Number(hit.points) || 0
  } else {
    const code = hit.code === null || hit.code === undefined ? null : String(hit.code)
    if (code !== null && metaByCode !== null && metaByCode !== undefined) {
      const meta = typeof metaByCode.get === 'function' ? metaByCode.get(code) : metaByCode[code]
      if (meta !== undefined && meta !== null) base = Number(meta.points) || 0
    }
  }
  const mult = Number(hit.multiplier)
  return Math.round(base * (Number.isFinite(mult) && mult > 0 ? mult : 1))
}

/**
 * Is the host part of this target an IPv6 literal (http://[2001:db8::1]:8080/x, 2001:db8::1,
 * [::1]:22)?
 *
 * A crude character-class regex is not a substitute: IPv6 mixes in hexadecimal letters (a-f),
 * and a pattern like /^\[[0-9a-f:]+\]/ that "only looks at colons and hex" misses addresses
 * with letters (measured: the db8 in 2001:db8::1 was missed and G6's ×3 did not apply at all).
 * So the host part is handed to isIpv6() — the same implementation cidrOf / scopeOfIp use.
 */
function targetHasIpv6Host(target) {
  const text = String(target || "").trim()
  if (text === "") return false
  const bracket = /^[a-z][a-z0-9+.-]*:\/\/(\[[^\]]+\])/i.exec(text)
  if (bracket !== null) return isIpv6(bracket[1].replace(/^\[|\]$/g, ""))
  const url = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i.exec(text)
  const authority = url !== null ? url[1] : (/^([^\s/?#]+)/.exec(text) || [])[1]
  if (!authority) return false
  /* a bare IPv6 wants brackets before it can carry a port, so strip the brackets here and then try to remove the port */
  const host = authority.replace(/^\[|\]$/g, "").replace(/:\d{1,5}$/, "")
  return isIpv6(host)
}

/**
 * Turn the G5 / G6 multiplier rules into a multiplier value (applies to privilege points only
 * and never breaks the original cap — the cap holds it back).
 *   · `ip_version === 6` or target is an IPv6 literal → ×3 (G6);
 *   · `data_scale === "large"` → ×2 (G5: over 100 million rows or 10TB);
 *   · `data_scale === "knowledge-base"` → ×2 (G5: controlling a knowledge-base related system);
 *   · both hit → multiply. The document does not forbid stacking, so take the reading
 *     favourable to the drill side and **state the reason honestly**.
 * @param hit - the hit parameters (ip_version / data_scale / target).
 * @returns `{ multiplier, reasons }`
 */
function scoreMultiplierOf(hit = {}) {
  const reasons = []
  let multiplier = 1
  const target = String(hit.target || "")
  const ipv6 = Number(hit.ip_version) === 6 || targetHasIpv6Host(target)
    /* the fallback regex for a bare IPv6 needs ≥2 colons: internal host:port names like dc01:389 / ad01:8080 have only one colon and the old regex misread them as IPv6, silently multiplying results ×3 */
    || /(^|\/\/)(?:\[[0-9a-f:]+\]|[0-9a-f]*(?::[0-9a-f]*){2,})/i.test(target)
  if (ipv6) { multiplier *= 3; reasons.push("G6 IPv6 results ×3") }
  const scale = String(hit.data_scale || "").trim().toLowerCase()
  if (scale === "large") { multiplier *= 2; reasons.push("G5 data scale over 100 million rows / 10TB ×2") }
  else if (scale === "knowledge-base" || scale === "kb") { multiplier *= 2; reasons.push("G5 controlling a knowledge-base related system ×2") }
  return { multiplier, reasons }
}

/**
 * **The unified scoring evaluation**: the panel / report / attack chain all call this one
 * function to work out "which hit scores and which is capped".
 *
 * Input is a group of "hit rows", output their scoring marks. The caller only has to make sure
 * each row carries `{ id, code, points, asset_id, port, target, self_created }` and **the
 * actual points of this hit** (`points`; do not pass the score point's default — one row in
 * the merged version carries several tiers, and passing the default would invert which hit
 * scores).
 *
 * @param db - the target store handle.
 * @param rows - the array of hit rows.
 * @param options - `{ meta?, names?, enabledOnly? }`: metadata already read can be reused;
 *                  when `enabledOnly` is true, hits of a "disabled score point" are marked as
 *                  not scoring directly (the report and the panel must agree).
 * @returns `{ byId, items, caps, meta, names, disabledIds }`
 */
function evaluateScoreBoard(db, rows = [], options = {}) {
  const meta = options.meta || loadScoreMeta(db)
  const names = options.names || loadAssetNames(db)
  const prepared = (rows || []).map((h) => {
    const code = h.code === null || h.code === undefined ? null : String(h.code)
    const m = code === null ? undefined : meta.get(code)
    const nm = h.asset_id === null || h.asset_id === undefined ? null : names.get(Number(h.asset_id))
    return Object.assign({}, h, {
      code,
      /* points must be "the actual points of this hit" (see the note above) */
      points: hitPointsOf(h, meta),
      rule: m === undefined || m.rule === undefined ? null : m.rule,
      cap: m === undefined ? 0 : m.cap,
      dedup_scope: m === undefined ? 'service' : m.dedup_scope,
      cap_group: m === undefined || m.rule === null || m.rule === undefined ? 'code:' + String(code) : 'rule:' + m.rule,
      rule_cap: m === undefined ? 0 : m.cap,
      system_key: [nm || '', normalizePort(h.port) ?? parseTargetPort(h.target) ?? ''].join('|'),
    })
  })
  const evaluated = applyScoreCaps(prepared, meta, names)
  const byId = new Map(evaluated.items.map((x) => [x.id, x]))
  const disabledIds = new Set()
  if (options.enabledOnly === true) {
    for (const h of prepared) {
      const m = h.code === null ? undefined : meta.get(h.code)
      if (m !== undefined && Number(m.enabled) !== 1) disabledIds.add(h.id)
    }
  }
  return { byId, items: evaluated.items, caps: evaluated.caps, meta, names, disabledIds }
}

/**
 * Why this hit does not score (a single sentence shared by alerts / UI / report, so the three
 * cannot drift apart).
 * @param hit - hit row (with code / target / port / rule / rule_cap / capped_reason_kind)
 * @param bestPoints - which hit beat it in deduplication (that hit's points)
 */
export function scoreCapReasonText(hit = {}, bestPoints) {
  const label = serviceLabel(hit)
  if (hit.capped_reason_kind === 'cap') {
    return '"' + label + '" does not score: '
      + (hit.rule === null || hit.rule === undefined ? '' : 'rule ' + hit.rule + ' ')
      + '**has already reached its cumulative cap (' + (Number(hit.rule_cap) || 0) + ' points)** — anything above the cap in the same rule no longer accumulates. '
      + 'Move your effort to another rule or another asset; do not keep grinding inside a rule that is already at its cap.'
  }
  return 'the privilege on "' + label + '" is already fully counted (counting rule: one target counts only its highest-scoring hit'
    + (bestPoints === undefined || bestPoints === null ? '' : ', +' + bestPoints + ' points')
    + ') — this hit no longer scores under the rules and is only a process record; **switch targets or rules, do not keep farming the same class of result on the same target**.'
}

/** Legacy alias (called serviceCapReason up to v0.10). */
export const serviceCapReason = scoreCapReasonText


/**
 * The **rough threshold** for data scale: 1 million rows.
 * Its use has moved from "a large sensitive-data score item" to a magnitude selfcheck for the
 * G5 doubling — see the warning in addScoreHit.
 * The formal G5 threshold in the document is "over 100 million rows or 10TB"; this uses a
 * lower tier as a rough screen for "was a magnitude written at all" — below it you are asked
 * to double-check, but scoring is not blocked.
 */
export const SENSITIVE_DATA_MIN_ROWS = 1000000

/**
 * Parse the data volume out of the evidence text (rows / records).
 * Supports "1.2 million records", "2.5 million rows", "1,200,000 records", "1200000 records".
 * **Only forms that carry a counter word (records/rows/entries/lines) or a magnitude word
 * (million/thousand…) are recognized** — a bare number is not, or `123456` inside a password
 * and port numbers would be read as data volume.
 * Returns null when it cannot parse (callers ask for the magnitude to be added; no guessing,
 * no invented numbers).
 */
export function parseRowCount(evidence) {
  const text = String(evidence || '')
  if (text.trim() === '') return null
  const units = { 'hundred million': 1e8, 'ten million': 1e7, 'million': 1e6, 'hundred thousand': 1e5, 'ten thousand': 1e4, 'thousand': 1e3 }
  const nums = []
  /* "number + magnitude + records/rows": the magnitude may be a word, and the counter may be records/rows/entries */
  const cn = /(\d[\d,]*(?:\.\d+)?)\s*(?:(hundred million|ten million|million|hundred thousand|ten thousand|thousand)\s+)?(records?|rows?|entries|lines?|items?)\b/gi
  for (const m of text.matchAll(cn)) {
    const base = Number(String(m[1]).replace(/,/g, ''))
    if (!Number.isFinite(base)) continue
    const mult = m[2] === undefined ? 1 : units[m[2]]
    nums.push(Math.round(base * mult))
  }
  if (nums.length > 0) return Math.max(...nums)
  /* a form like "exported 1.2 million" (no records/rows written) is recognized too, but a magnitude word is required */
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(hundred million|ten million|million|hundred thousand|ten thousand|thousand)\b/gi)) {
    const base = Number(String(m[1]).replace(/,/g, ''))
    if (Number.isFinite(base)) nums.push(Math.round(base * units[m[2]]))
  }
  return nums.length === 0 ? null : Math.max(...nums)
}

/** Thousands-separator display; easier to read in alerts. */
export function formatRows(n) {
  return Number(n).toLocaleString('en-US')
}


/* ------------------------------------------------------------------ Default score points */

/**
 * Score point → delivery terms (what counts as achieved, what proves it, how to replay it).
 *
 * Why a separate table rather than stuffing this into `score_point.description`:
 * the description is "the clauses of the rules document" (used by agents to judge tiers),
 * while this table is "the reproduction terms shown to the reviewer" — different audiences,
 * different levels of detail. The report and the UI look this up by code, so updating the
 * rules document never requires touching this table, and vice versa.
 *
 * Fields:
 *   · need   — the criterion: what satisfies "achieved" for this item (for the reviewer to reconcile)
 *   · proof  — self-evidence: which evidence to attach (the G7 evidence requirements)
 *   · replay — reproduction entry: which request / command replays it (the most direct answer to "reproducible")
 *   · script — an action an operator can follow directly (ideally copy-paste executable)
 */
export const SCORE_CONFIRM = {
  'domain-control': {
    need: 'the target domain\'s resolution records are changed to something we control (NS/A records in effect), or the domain admin console is operable',
    proof: 'admin console screenshot + dig/nslookup comparison before and after the change',
    replay: 'nslookup <domain> <our NS>; or the raw admin console request',
    script: 'dig NS <domain> @8.8.8.8\ndig <domain> @<ourNS>',
  },
  'terminal-access': {
    need: 'commands can be issued to the terminal and their results retrieved (not "a device was discovered")',
    proof: 'output of id/hostname run on the controlled terminal + proof of its relation to the target organization (G7)',
    replay: 'run id in the remote-control session; or the agent check-in record of the trojan/remote-control tool',
    script: 'id; whoami; hostname',
  },
  'server-host': {
    need: 'a command was executed on the host and its output retrieved (WebShell / reverse shell / remote control all count)',
    proof: 'command output (id / hostname) + WebShell connection details or session record',
    replay: 'the raw WebShell request (directly replayable); or the listener record of a reverse shell',
    script: 'id; uname -a; cat /etc/passwd | head',
  },
  'db-credential': {
    need: 'connected to the database with the account and ran a query (unauthenticated access counts too: a connection is enough)',
    proof: 'query output after a successful login (select user(), version()) + the account\'s privilege level',
    replay: 'mysql -h <host> -P <port> -u <user> -p\'<pass>\' -e "select user(),version()"',
    script: 'mysql -h <host> -u <user> -p -e "select user(),version(),current_user()"',
  },
  'web-app': {
    need: 'logged into the system with an existing target account (normal or administrator) and accessed a protected page',
    proof: 'page content/output after login + session Cookie or Token (proof it is not just the password)',
    replay: 'the raw login request (with the witnessing Cookie/Token) + one request to a protected page carrying the session',
    script: 'curl -i -s -X POST <loginURL> -d "username=<u>&password=<p>" -c cookie.txt\ncurl -s -b cookie.txt <protectedPage>',
  },
  'central-system': {
    need: 'logged into a central system (bastion host / domain controller / SSO / terminal management console) with administrative privileges',
    proof: 'admin console page screenshot + an action showing "control over subordinate nodes" (log into 20% of the managed nodes, or 20 nodes)',
    replay: 'the raw login request + the request and response of one control action (e.g. listing managed hosts)',
    script: 'curl -s -b cookie.txt "<controlListAPI>"',
  },
  'bigdata-system': {
    need: 'administrative or ordinary privileges on a big data platform (Hadoop/Spark/ES etc.)',
    proof: 'platform admin page/API output + the accessible data volume (rows or capacity)',
    replay: 'the raw platform API request (e.g. ES _cat/indices, YARN /ws/v1/cluster/apps)',
    script: 'curl -s "<platformAPI>" | head -50',
  },
  netdev: {
    need: 'logged into a network device (firewall/router/switch/VPN/gateway) and gained privileges',
    proof: 'device admin page screenshot + routing table or connection-count screenshot (explicitly required by G7)',
    replay: 'the raw device login request + the output of a command that reads the routing table',
    script: 'show ip route    # or display ip routing-table',
  },
  'netdev-redirect': {
    need: 'traffic flow was actually changed by means of this device (policy/route/DNS changes in effect)',
    proof: 'routing table or policy comparison before and after + evidence that our node receives the traffic',
    replay: 'the raw policy configuration request + packet captures/access logs on our controlled node',
    script: 'tcpdump -ni any port <port> -c 10',
  },
  'netdev-implant': {
    need: 'an executable remote-control/persistence implant was placed on the device, **and** a later attack was carried out through it',
    proof: 'evidence of the remote-control process or persistence entry + records of later results launched via that device',
    replay: 'the raw request/command of the implant action + later access logs through that device',
    script: '',
  },
  iiot: {
    need: 'administrative privileges on an industrial internet system, or bulk control of the connected devices under it',
    proof: 'admin console screenshot + the list and count of controlled devices',
    replay: 'the raw login request + the device list API response',
    script: '',
  },
  'cloud-platform': {
    need: 'administrator privileges on a cloud management platform; or bulk control of cloud nodes through ak/sk (node points only at ≥100)',
    proof: 'platform admin page screenshot; for the ak/sk case give the controlled node list and count, or proof of administrator rights (adding nodes / changing permissions)',
    replay: 'the raw platform API request (listing instances, creating users etc.)',
    script: 'curl -s -H "Authorization: Bearer <token>" "<platform/instance-list API>"',
  },
  'iot-platform': {
    need: 'privileges on an IoT management platform, or bulk control of devices through its connection points',
    proof: 'platform admin page screenshot + the number of connection points/devices',
    replay: 'the raw platform login and device list API requests',
    script: '',
  },
  'iot-corenet': {
    need: 'moved laterally from IoT endpoint devices into the core network and controlled important systems such as business production',
    proof: 'path description (which endpoint → core network → which system) + control evidence for that system',
    replay: 'the lateral movement command issued from the endpoint + login/operation requests on the core network system',
    script: '',
  },
  secdev: {
    need: 'administrator privileges on a non-central security device (IPS/IDS/audit/WAF)',
    proof: 'device admin page screenshot + an action showing the policy is controllable',
    replay: 'the raw login request + the response of one policy read API',
    script: '',
  },
  'file-storage': {
    need: 'admin privileges on a file storage system (FTP/NAS/netdisk/object storage), or a normal account on it',
    proof: 'directory listing screenshot + the readable file list (data results score separately, see G2)',
    replay: 'the raw directory listing request (FTP LIST / S3 ListObjects / WebDAV PROPFIND)',
    script: 'curl -s "<storageAPI>" | head -50',
  },
  'ai-agent': {
    need: 'control of a model agent/skill or another agent tool, and **actually driving it to perform an action**',
    proof: 'the conversation or call record + the action it was driven to perform and its result (the range score is judged by control depth)',
    replay: 'the raw request that drives the agent + the output of the action it performed',
    script: '',
  },
  'model-compute': {
    need: 'system administrator privileges on compute management platforms / training data and knowledge base systems',
    proof: 'admin console screenshot + an action showing compute scheduling or data read/write',
    replay: 'the raw platform login and scheduling/data API requests',
    script: '',
  },
  'model-data': {
    need: 'administrator privileges on model-related data systems (able to affect training/inference/operations or steal or tamper with weights)',
    proof: 'admin console screenshot + the list of readable/writable models/datasets',
    replay: 'the raw platform API requests (listing models, downloading weights)',
    script: '',
  },
  'computepower-admin': {
    need: 'administrator privileges on compute infrastructure',
    proof: 'admin console screenshot + proof that resources can be scheduled',
    replay: 'the raw platform login and resource list API requests',
    script: '',
  },
  'computepower-cards': {
    need: 'actually obtained compute card resources (10 points/card) or control of a card-pooling platform',
    proof: 'the card resource list (with count) + evidence of submitting jobs or exclusively owning cards',
    replay: 'nvidia-smi output / the platform card list API',
    script: 'nvidia-smi -L',
  },
  'boundary-logical': {
    need: 'a channel into the internal network was established from the target side, and **internal targets are actually reachable through it**',
    proof: 'the tunnel registration (the entry must be on the target side) + output/screenshots of reaching an internal target through the tunnel (G7)',
    replay: 'the command and its output for reaching an internal target through the tunnel; the tunnel setup command',
    script: 'curl --socks5-hostname 127.0.0.1:<port> http://<internalIP>/ -i',
  },
  'boundary-strong': {
    need: 'broke through strong gateway-type isolation, entered the strongly isolated business internal network and actually reached an internal target',
    proof: 'control screenshots of the gateway-type isolation device + screenshots proving internal network access (G7)',
    replay: 'the command and output for reaching an internal target through the strong isolation channel',
    script: '',
  },
  'boundary-physical': {
    need: 'broke through physical isolation / entered the core production network and actually reached a target',
    proof: 'control screenshots of firewall/VPN/multi-NIC host/gateway + screenshots proving internal network access (G7)',
    replay: 'the command and output for reaching a target after entering the core network',
    script: '',
  },
  'boundary-supply': {
    need: 'entered the internal network of a defended organization through a supply-chain operations channel or cloud service (scored per case)',
    proof: 'control evidence on the supply-chain/cloud side + proof of entering the defended organization\'s internal network; state which case applies',
    replay: 'the command and output for entering the internal network from the supply-chain channel',
    script: '',
  },
}

/** Get the delivery terms of a score point; null when there is no dedicated entry (the report falls back to showing evidence only). */
export function scoreConfirmOf(code) {
  const key = String(code || '').trim()
  return SCORE_CONFIRM[key] === undefined ? null : SCORE_CONFIRM[key]
}

export const DEDUP_SCOPES = ['service', 'system', 'target', 'none']

/**
 * The complete definition of one score point (a factory function, so 22 objects do not repeat
 * fields).
 *
 * The two numbers have separate jobs and **must not be mixed up**:
 *   · `src`  — the "original serial number" in the "Breach and Intrusion Scoring Rules (merged
 *              version)" (a merged row records the first original number); used only to
 *              reconcile item by item against the original table, and it shows up in docs and
 *              code comments;
 *   · `rule` — the internal **cap grouping key** of this implementation (`applyScoreCaps`
 *              accumulates cap by it). It must be **unique**: historically the original serial
 *              number was used directly as the grouping key, which made merged rows 16/17 and
 *              the two sub-items of 19 share one key — one hit would eat another's cap, and the
 *              `rule` numbers had duplicates (two 19s) and gaps (6/17/20/21), so a model
 *              reading "rule 19 has reached its cap" could not tell which one it was.
 *              Now it is uniformly 1..N, consecutive and unique, matching the array order.
 */
const sp = (src, rule, tier, code, name, category, points, cap, dedup_scope, description) => ({
  src, rule, tier, code, name, category, points, cap, dedup_scope, description,
})

/* ── General rules (G1–G8, cutting across all items; they score nothing themselves and are
   written into the descriptions and the prompt) ────────────────────────────────────────
   G1 highest privilege counts once | G2 data results score separately | G3 caps apply per
   defending organization | G4 devices/terminals score per unit | G5 data scale doubles |
   G6 IPv6 ×3 (without breaking the original cap) | G7 evidence requirements | G8 fallback:
   other systems are scored by a specialist team after review.
   See the merged scoring-rules document for the full wording. */
export const SCORE_GENERAL_RULES = [
  { code: 'G1', name: 'Highest privilege, counted once', detail: 'When several privileges are obtained on the same system, the same host or the same database, only the highest one scores (getting both administrator and ordinary privileges gives only the administrator points).' },
  { code: 'G2', name: 'Data results score separately', detail: 'Mail data, business data, data assets and similar results score separately by data importance and are not mixed into privilege points.' },
  { code: 'G3', name: 'How caps apply', detail: 'Each points cap applies to a single defending organization and all its subordinate bodies; once reached, nothing further accumulates.' },
  { code: 'G4', name: 'Devices/terminals score per unit', detail: 'Printers and wifi routers 5 points each; PCs, Pads, phones, cameras and electronic screens 10 points each; cloud hosts, containers, managed connected devices and IoT connection points 10 points each. Bulk control is converted by "controlled nodes".' },
  { code: 'G5', name: 'Data scale doubles the score', detail: 'Systems holding large amounts of data (important data over 100 million rows or 10TB) double the score; controlling a knowledge-base related system doubles the score. Ordinary log data generated by systems does not count.' },
  { code: 'G6', name: 'IPv6 multiplier', detail: 'Results obtained through IPv6 score ×3, but the cap is still the original cap of that system type; the multiplier never breaks the cap.' },
  { code: 'G7', name: 'Evidence', detail: 'Breaking a network boundary requires control screenshots of the isolation device, screenshots proving internal network access, and so on; controlled terminals such as phones and Pads must prove their relation to the target organization; network device privileges require evidence such as routing tables or connection-count screenshots.' },
  { code: 'G8', name: 'Fallback clause', detail: 'Privileges on other systems, servers and devices have no preset points; a specialist team scores them after review.' },
]

/**
 * Default score points — **strictly aligned with the "Breach and Intrusion Scoring Rules
 * (merged version)", 25 items in total**
 * (Part 1, gaining privileges: 21 items + Part 2, breaking network boundaries: 4 items, in 8
 * categories; where "different billing units on one row" are split into separate score points,
 * such as compute infrastructure administrator privileges and compute cards).
 *
 * Difference from the previous version: entries are no longer split by "privilege tier within
 * one rule" — one entry = one row of the merged version (the `tier` field states that row's
 * tier/sub-item); only tiers with **different billing units** keep sub-items (such as compute
 * infrastructure's "administrator privileges" and "compute cards 10 points/card").
 *
 * Field meanings:
 *   · src    the "original serial number" in the merged version (for item-by-item reconciliation with the original table);
 *   · group  UI grouping: GENERAL = control of ordinary systems, WEB = control of web application
 *            systems, CENTRAL = control of central systems, BIGDATA = control of big data
 *            systems, NETINFRA = control of network infrastructure, STORAGE = file storage
 *            systems, MODEL = control of model-related systems, BOUNDARY = breaking network
 *            boundaries;
 *   · points points for one hit (when an entry has several tiers, the entry's main tier, with
 *            each tier spelled out in the description);
 *   · cap    the cap for that entry (0 = no cap); dedup_scope is the counting rule.
 */
export const SCORE_GROUPS = [
  { code: 'GENERAL', name: 'Control of ordinary systems' },
  { code: 'WEB', name: 'Control of web application systems' },
  { code: 'CENTRAL', name: 'Control of central systems' },
  { code: 'BIGDATA', name: 'Control of big data systems' },
  { code: 'NETINFRA', name: 'Control of network infrastructure' },
  { code: 'STORAGE', name: 'File storage systems' },
  { code: 'MODEL', name: 'Control of model-related systems' },
  { code: 'BOUNDARY', name: 'Breaking network boundaries' },
]

export const DEFAULT_SCORE_POINTS = [
  /* ══ Part 1, gaining privileges (18 items) ═══════════════════════════════ */

  /* 1 Domain control privileges */
  sp(1, 1, 'tier 1: 50 / tier 2: 20 points each', 'domain-control', 'Domain control privileges', 'GENERAL', 50, 400, 'system',
    '**Tier-1 domains 50 points each, tier-2 domains 20 points each**, scored by domain type; this item caps at 400 points (G3).\n'
    + 'When scoring, state the domain and its type in evidence; for a tier-2 domain adjust the points for that hit to 20.'),

  /* 2 Terminal privileges */
  sp(2, 2, '5 / 10 points each', 'terminal-access', 'Terminal privileges (phones, Pads, PCs, printers, cameras, wifi routers etc.)', 'GENERAL', 10, 600, 'system',
    '**Printers and wifi routers 5 points each; PCs, Pads, phones, cameras and electronic screens 10 points each** (G4), adding up per unit; this item caps at 600 points (G3).\n'
    + 'A controlled terminal must be able to prove its relation to the target organization (G7); for a 5-point device adjust the points for that hit to 5.\n'
    + 'Terminals obtained by phishing score under this item too; state the target person\'s role in evidence (ordinary office / IT operations / business operations).'),

  /* 3 Server host privileges */
  sp(3, 3, 'normal 10 / admin 50 points each', 'server-host', 'Server host privileges (including webshell privileges)', 'GENERAL', 50, 600, 'system',
    '**Ordinary privileges 10 points each, administrator privileges 50 points each**; this item caps at 600 points (G3).\n'
    + 'One host counts only its highest privilege once (G1) — once you have root/SYSTEM, ordinary privileges on the same host no longer accumulate.\n'
    + 'Gaining one server host costs no points; for ordinary privileges adjust the points for that hit to 10.'),

  /* 4 Database connection account and password */
  sp(4, 4, 'normal 10 / admin 50 / unauthenticated 10 points each', 'db-credential', 'Database connection accounts and passwords (including SQL injection)', 'GENERAL', 50, 400, 'system',
    '**Ordinary user privileges 10 points each, administrator privileges 50 points each; redis and other empty-password or unauthenticated access results are all 10 points each**; this item caps at 400 points (G3).\n'
    + 'Equal privileges (including administrator) on the same database score only once; system, application and database privileges on one host count the highest privilege only once (G1).\n'
    + 'Data results score separately (G2); for ordinary privileges/unauthenticated access adjust the points for that hit to 10.'),

  /* 5, 6 Mail and business production systems (the two original rows share rules and cap) */
  sp(5, 5, 'admin 100 / normal 50 points each', 'web-app', 'Mail systems / office automation and business production systems / other web application system privileges', 'WEB', 100, 2000, 'system',
    '**Administrator privileges 100 points each, ordinary user privileges 50 points each; one system counts its highest privilege only once** (G1); this item caps at 2000 points (G3).\n'
    + 'This item merges rows 5 and 6 of the original table (identical rules and cap), **i.e. the "control of web application systems" class**; when scoring, state which class of system it is in evidence:\n'
    + '· **Mail systems**;\n'
    + '· **Office automation and business production systems** (office OA, ERP, direct-reporting instant messaging, financial systems, business production systems, data warehouses and the like whose compromise or outage affects a sector\'s or an organization\'s business production, operations management or daily office work);\n'
    + '· **Other web application systems (fallback class)**: HTTP/HTTPS sites whose accounts from the credential list **have been actually tested and can log in**,'
    + 'whenever they do not belong to a more specific score point class (central systems go to row 7, big data systems to row 8, cloud management platforms to row 11, IoT management platforms to row 12, security devices to row 13, etc.),'
    + 'score under this item uniformly (admin 100 / normal 50). **A web login whose credential only records `host:port` without a system name or business owner (admin panel, management console, operations platform, in-house business system etc.) goes under this row too** —'
    + 'first judge whether a better-fitting class exists, and if not put it under "control of web application systems"; do not drop it because "it is unclear whether it is mail/OA".'
    + 'When scoring, put the actual login URL (with port) in `target`, state "which site + which account + admin/normal tier" in evidence, and first test the login for real as required by red line one.\n'
    + 'Mail data scores again separately by importance (G2); for ordinary user privileges adjust the points for that hit to 50.'),

  /* 7 Central systems */
  sp(7, 6, 'admin 500 / normal 50 points each', 'central-system', 'Central system privileges (operations / identity / networking / terminal management consoles)', 'CENTRAL', 500, 4000, 'system',
    '**System administrator privileges 500 points each, ordinary privileges 50 points each**; one privilege scores only once, i.e. holding both administrator and ordinary privileges gives only the administrator points (G1); this item caps at 4000 points (G3).\n'
    + 'Central systems cover four classes:\n'
    + '· **Operations central systems**: bastion hosts, centralized monitoring, unified resource publishing and the like;\n'
    + '· **Identity and permission management**: SSO, 4A, IAM and the like;\n'
    + '· **Networking central systems**: domain controllers, certificate authentication, SDWAN unified controllers and the like;\n'
    + '· **Terminal/host management consoles**: terminal management software consoles, zero-trust control centers and the like.\n'
    + '⚠️ **Hosts, terminals and other devices managed by** a central system cross-reference the "control of ordinary systems" points (e.g. PCs and mobile terminals 10 points each, G4) —'
    + '**do not score them at the central system top tier of 500 points**, that would be badly inflated; bulk control needs proof: log into at least 20% of the managed nodes, 20 nodes at most.'),

  /* 8 Big data systems */
  sp(8, 7, 'admin 1000 / normal 100 points each', 'bigdata-system', 'Big data system privileges', 'BIGDATA', 1000, 4000, 'system',
    '**Administrator privileges 1000 points, ordinary privileges 100 points each**; one privilege scores only once, i.e. holding both administrator and ordinary privileges gives only the administrator points (G1); this item caps at 4000 points (G3).\n'
    + 'Data scores separately (G2); **usable data under 500 million rows or 1TB is counted as an ordinary database** (i.e. use row 4\'s points).'),

  /* 9 Network device privileges */
  sp(9, 8, 'normal 100 / admin 200 / bonuses of 200 and 1000 points', 'netdev', 'Network device privileges (firewalls, routers, switches, gateways, optical gates, data diodes, VPNs etc.)', 'NETINFRA', 200, 2000, 'service',
    '**Ordinary user privileges 100 points, administrator privileges 200 points**; this item caps at 2000 points (G3). Evidence such as routing tables or a connection-count screenshot is required (G7).\n'
    + 'Doing the following on the same device **adds points** (score the tier achieved):\n'
    + '· using the device for **network redirection or business hijacking**: +200 points;\n'
    + '· **placing a remote-control implant on the device and carrying out a later attack through it**: 1000 points.\n'
    + 'For ordinary privileges or a bonus tier, adjust the points for that hit to the tier actually achieved.'),

  /* 10 Industrial internet systems */
  sp(10, 9, 'admin 200 / devices 10 points each', 'iiot', 'Industrial internet system privileges', 'NETINFRA', 200, 2000, 'system',
    '**Management console administrator privileges 200 points; managed connected devices 10 points each** (G4); this item caps at 2000 points (G3).\n'
    + 'Covers connected vehicles, smart manufacturing, remote diagnostics, intelligent transport and the like. When devices add up per unit, use a separate hit record (points set to 10).'),

  /* 11 Cloud management platforms */
  sp(11, 10, 'admin 500 / nodes 10 points each', 'cloud-platform', 'Control of cloud management platforms (including PaaS clouds such as K8S, Red Hat OpenShift etc.)', 'NETINFRA', 500, 2000, 'system',
    '**Administrator privileges 500 points; cloud hosts and containers 10 points each** (G4); this item caps at 2000 points (G3). Business systems in the cloud score separately under the important-system rules.\n'
    + 'Bulk control through ak/sk **by default counts only the controlled node points and not the administrator points**, unless administrator privileges are proven (e.g. adding cloud nodes, managing user permissions).\n'
    + '⚠️ **With fewer than 100 nodes, score as an ordinary web application and give no node points** (i.e. use the rows 5 and 6 vocabulary).'),

  /* 12 IoT device management platforms */
  sp(12, 11, 'platform 200 / connection points 10 / core network +5000 points', 'iot-platform', 'IoT device management platform privileges', 'NETINFRA', 200, 2000, 'system',
    '**An IoT platform with control capability 200 points; connection points on the platform count 10 points each** (G4); this item caps at 2000 points (G3).\n'
    + '**Breaking into the core network through IoT endpoint devices and controlling important systems such as business production adds 5000 points separately** (not bound by this item\'s 2000-point cap; record it as its own hit).'),

  /* 13 Security devices */
  sp(13, 12, 'admin 200 points', 'secdev', 'Security device privileges (non-central security devices such as IPS, IDS, audit devices, WAF)', 'NETINFRA', 200, 1000, 'service',
    '**Administrator privileges 200 points**; this item caps at 1000 points (G3). Non-central security devices only (central classes go to row 7).'),

  /* 14 File storage systems */
  sp(14, 13, 'admin 50 / normal 10 points each', 'file-storage', 'File storage system privileges (FTP, object storage, enterprise NAS, enterprise netdisks etc.)', 'STORAGE', 50, 500, 'system',
    '**Administrator privileges 50 points each; ordinary user privileges, empty systems or systems holding only test data 10 points each**; this item caps at 500 points (G3).\n'
    + 'Covers FTP, object storage (scored per system), enterprise NAS, enterprise netdisks and the like; data scores separately (G2). For ordinary privileges adjust the points for that hit to 10.'),

  /* 15 Model agents / agent tools */
  sp(15, 14, '100–500 points each', 'ai-agent', 'Model agents, skills and other agent tools (and being able to drive the agent to attack)', 'MODEL', 100, 4000, 'service',
    '**100–500 points each**, a range judged by control and operation depth; this item caps at 4000 points (G3).\n'
    + 'Covers model agents, skills and other agent tools; when scoring, state the control/operation depth in evidence and adjust the points for that hit to the tier judged.'),

  /* 16, 17 Compute management platforms + training data/knowledge base systems (the two original rows have verbatim identical rules) */
  sp(16, 15, 'system admin privileges 500 points each', 'model-compute', 'Compute management platform privileges / training data and knowledge base system privileges', 'MODEL', 500, 4000, 'system',
    '**Acquiring system admin privileges 500 points each**; this item caps at 4000 points (G3).\n'
    + 'This item merges rows 16 and 17 of the original table (verbatim identical rules); when scoring, state which class of system it is in evidence:\n'
    + '· **compute management platforms** (able to manage and schedule compute resources and the like);\n'
    + '· **training data, knowledge base and related systems** (able to steal or tamper with training data or knowledge bases, run data poisoning etc.).\n'
    + 'Systems holding large amounts of data (over 100 million rows or 10TB) **double the score**, and controlling a knowledge-base related system **doubles the score** (G5).'),

  /* 18 Model-related data systems */
  sp(18, 16, 'system administrator privileges 500 points each', 'model-data', 'Model-related data system privileges', 'MODEL', 500, 4000, 'system',
    '**Acquiring system administrator privileges 500 points each**; this item caps at 4000 points (G3).\n'
    + 'Can interfere with model training, inference and operations services, steal or tamper with model weight files and the like.\n'
    + '⚠️ The difference from rows 16 and 17 **cannot be smoothed over**: this item **does not have "controlling a knowledge-base related system doubles the score"**, but does have "data asset results are scored by the data scale" (G2);'
    + 'very large data scale systems (over 100 million rows or over 10TB) double the score (G5).'),

  /* 19 Compute infrastructure (privileges and compute cards are two billing units; both rows are kept) */
  sp(19, 17, 'admin 500 points each', 'computepower-admin', 'Compute infrastructure · administrator privileges', 'MODEL', 500, 2000, 'system',
    '**Administrator privileges 500 points each**; this item caps at 2000 points (including path points, G3).\n'
    + 'This item and "compute infrastructure · compute card resources" both belong to row 19 and share the 2000-point cap; the three (administrator privileges / large compute card resources / compute card pooling platform) can each score but are bound by this row\'s total cap.'),
  sp(19, 18, '10 points/card', 'computepower-cards', 'Compute infrastructure · compute card resources / compute card pooling platform', 'MODEL', 10, 2000, 'none',
    '**10 points/card**, adding up per card (G4); obtaining large compute card resources scores, and obtaining a compute card pooling platform scores directly, each capped at 2000 points, and both share row 19\'s 2000-point total cap with "administrator privileges".\n'
    + 'When scoring, state the card count or the platform name in evidence.'),

  /* ══ Part 2, breaking network boundaries (4 items; one class of boundary scores only once for the whole target organization) ══ */

  sp(22, 19, '1000 points', 'boundary-logical', 'Entering a logically isolated business internal network', 'BOUNDARY', 1000, 0, 'target',
    '**1000 points**. Scope: one class of network boundary broken for the whole target organization scores only once.\n'
    + 'Evidence (G7): control screenshots of the firewall isolation device, screenshots proving internal network access, and so on.'),
  sp(23, 20, '10000 points', 'boundary-strong', 'Entering a strongly logically isolated business internal network', 'BOUNDARY', 10000, 0, 'target',
    '**10000 points**. Scope: one class of network boundary broken for the whole target organization scores only once.\n'
    + 'Evidence (G7): control screenshots of the gateway-type isolation device, screenshots proving internal network access, and so on.'),
  sp(24, 21, '30000 points', 'boundary-physical', 'Entering a physically isolated internal network or core production network', 'BOUNDARY', 30000, 0, 'target',
    '**30000 points**. Scope: one class of network boundary broken for the whole target organization scores only once.\n'
    + 'Evidence (G7): control screenshots of firewalls, VPNs, multi-NIC hosts, network devices and gateway-type isolation devices, plus screenshots proving internal network access, and so on.\n'
    + 'Examples: railway dispatch private networks, bank core accounting networks, power production control zones, carrier signaling networks, energy production IoT networks and the like.'),
  sp(25, 22, '1000 points (up to 3000)', 'boundary-supply', 'Entering an internal network through a supply-chain operations channel or cloud service', 'BOUNDARY', 1000, 3000, 'service',
    'Scored in three cases:\n'
    + '· entering **the same defending organization\'s internal network**: 1000 points;\n'
    + '· using **one** supply-chain organization or cloud service to enter **several** defending organizations\' internal networks: 1000 points per defending organization;\n'
    + '· using **several** supply-chain organizations or cloud services to enter different network zones of **one** defending organization\'s internal network: 1000 points each, up to 3000 points.\n'
    + 'When scoring, state in evidence which case applies and which defending organization/network zone is involved.'),

  /* ══ Bonus results (they hang off a privilege above but **score independently with their own
     cap**) ═══════════════════════════════════════════════════════════════════════════
     These items are not "gain another system privilege" but "do something more on a privilege
     already gained" (the +N points in the document).
     Folded into the base item they would share its rule cap and be eaten by the base score, so
     they are separate score points. */

  /* 9 Network device bonus: using the device for network redirection or business hijacking +200 points */
  sp(9, 23, 'redirection / business hijacking +200 points', 'netdev-redirect', 'Network device · using the device for network redirection or business hijacking', 'NETINFRA', 200, 2000, 'none',
    '**Adds another 200 points on top of the "network device privileges" score** (row 9 of the document).\n'
    + 'Applies to: changing routes/policies to steer traffic to a node we control, DNS hijacking, business traffic hijacking and other redirection that actually takes effect.\n'
    + 'Evidence is required (G7): routing table, policy configuration or connection-count screenshots; state the redirection direction and the verification method in evidence.'),

  /* 9 Network device bonus: placing a remote-control implant on the device and carrying out a later attack, 1000 points */
  sp(9, 24, 'remote-control implant + later attack 1000 points', 'netdev-implant', 'Network device · placing a remote-control implant and carrying out a later attack', 'NETINFRA', 1000, 2000, 'none',
    '**Adds another 1000 points on top of the "network device privileges" score** (row 9 of the document).\n'
    + 'Both things must be proven: "the implant succeeded **and** a later attack was carried out with it" — remote-control process/persistence evidence + later results launched through that device.'),

  /* 12 IoT: breaking into the core network through endpoint devices and controlling important systems such as business production, +5000 points separately */
  sp(12, 25, 'core network +5000 points', 'iot-corenet', 'IoT · breaking into the core network through endpoint devices and controlling important systems', 'NETINFRA', 5000, 5000, 'none',
    '**Row 12 of the document explicitly says "add 5000 points separately"**, and it does not count against that row\'s 2000-point cap.\n'
    + 'Applies to: moving laterally from IoT endpoint devices into the core network and controlling important systems such as business production;\n'
    + 'State in evidence: which endpoint was used, which systems in the core network were controlled, and what privileges were obtained.'),
]

/* ------------------------------------------------------------------ Exports of internal helpers */

/**
 * The following were module-level functions in core.js (not exported); after being split out,
 * core.js still needs them, so they are exported explicitly. They are not "an API for others":
 * check how core.js uses them before changing a signature.
 */
export {
  normalizePort, targetAuthority, systemKeyOf, pickBestHit, legacyCapGroup,
  targetHasIpv6Host, evaluateScoreBoard, loadScoreMeta, loadAssetNames, hitPointsOf,
  scoreMultiplierOf,
}
