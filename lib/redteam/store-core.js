import { assertNoLinkedDescendants } from '../path-boundary.js'
import { acquireMaintenanceLock } from '../maintenance-lock.js'
import { removeTreeNoFollowSync } from "../remove-tree.js";
/**
 * RedTeam asset store core (no Cordis dependency)
 *
 * It does only three things: target workspaces (directories + metadata), the SQLite fact store (schema/writes/queries),
 * and file I/O for prompts and the skill library. The Cordis plugin shell is ./index.js, the CLI shell ../bin/cli.mjs;
 * both share this module, so what the UI shows, what agents query and what the CLI verifies are the same implementation.
 */
import { DatabaseSync } from 'node:sqlite'
import { connect as tcpConnect } from 'node:net'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import {
  mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync, statSync,
  copyFileSync, lstatSync, renameSync, rmdirSync, unlinkSync,
} from 'node:fs'
import { join, basename, isAbsolute, resolve, win32 } from 'node:path'

/* ── Split-out modules (public API unchanged: they are re-exported verbatim below) ──────
   The motive: one 5600-line file where a schema change means scrolling past 500 lines of scoring logic:
   · ip-utils.js    pure functions for IPs / CIDRs / slugs / timestamps;
   · schema.js      DDL for two tables and two incremental migrations;
   · validate.js    validation and normalization before writes (path traversal, invalid enums);
   · score-rules.js scoring rules and default score points (the single implementation shared by the panel, reports and the chain). */
import {
  ipToInt, cidrOf, isIpv6, expandIpv6, scopeOfIp, slugify, slugTarget, slugPoc,
  defaultPocFilename, nowIso,
} from './ip-utils.js'
import {
  buildHttpRequest, buildCurlCommand, parseCurl, commandKind, parseTarget, fillTemplate,
} from './report-replay.js'
import { MASK, PRIVACY_NOTICE, reportPrivacy, redactCommand } from './report-privacy.js'
import {
  DDL, KNOWLEDGE_DDL, ASSET_FTS_DDL, POC_FTS_DDL, HAS_FTS5,
  POC_CATEGORIES, pocCategoryName, guessPocCategory,
  migrate, migrateKnowledge,
} from './schema.js'
import {
  WEBSHELL_TYPES, WEBSHELL_STATUSES, normalizeShellType, normalizeShellStatus, assertPathWithin,
} from './validate.js'

import {
  TUNNEL_ENTRY_KINDS, tunnelIsLegit, ACCOUNT_POINT_CODES, SERVICE_CAPPED_POINT_CODES,
  parseTargetPort, scoreServiceKey, serviceLabel, applyScoreCaps, scoreCapReasonText,
  serviceCapReason, evaluateScoreBoard, loadScoreMeta, loadAssetNames, hitPointsOf,
  scoreMultiplierOf, SENSITIVE_DATA_MIN_ROWS, parseRowCount, formatRows,
  DEDUP_SCOPES, SCORE_GENERAL_RULES, SCORE_GROUPS, DEFAULT_SCORE_POINTS, scoreConfirmOf, SCORE_CONFIRM,
  /* Internal helpers: module-level functions from core.js, now provided by score-rules.js */
  normalizePort, targetAuthority, systemKeyOf, pickBestHit, legacyCapGroup, targetHasIpv6Host,
} from './score-rules.js'
import {
  platformSummary, savePlatformConfig, assignToolkitFolder, loadPlatformConfig, nucleiTemplatesDirOf,
} from './platform-config.js'

/* Re-exports: core.js's public export surface is unchanged by the split (no caller changes) */
export {
  ipToInt, cidrOf, isIpv6, expandIpv6, scopeOfIp, slugify, slugTarget, slugPoc,
  defaultPocFilename, nowIso,
  DDL, KNOWLEDGE_DDL, ASSET_FTS_DDL, POC_FTS_DDL, HAS_FTS5,
  POC_CATEGORIES, pocCategoryName, guessPocCategory,
  migrate, migrateKnowledge,
  WEBSHELL_TYPES, WEBSHELL_STATUSES, normalizeShellType, normalizeShellStatus, assertPathWithin,
  TUNNEL_ENTRY_KINDS, tunnelIsLegit, ACCOUNT_POINT_CODES, SERVICE_CAPPED_POINT_CODES,
  parseTargetPort, scoreServiceKey, serviceLabel, applyScoreCaps, scoreCapReasonText,
  serviceCapReason, evaluateScoreBoard, loadScoreMeta, loadAssetNames, hitPointsOf,
  scoreMultiplierOf, SENSITIVE_DATA_MIN_ROWS, parseRowCount, formatRows,
  DEDUP_SCOPES, SCORE_GENERAL_RULES, SCORE_GROUPS, DEFAULT_SCORE_POINTS, scoreConfirmOf, SCORE_CONFIRM,
  normalizePort, targetAuthority, systemKeyOf, pickBestHit, legacyCapGroup, targetHasIpv6Host,
}

/* -------------------------------------------------------------- roles and enums */
/**
 * Six operation roles. A role code is used for:
 *   · the role prompt file `engagements/<target>/agents/<code>.md`
 *   · the `agent` column on chain steps/vulns/credentials (reports must say who did it)
 *   · role selection when the main session dispatches work
 * `plan` is the main session (commander) itself; it is never dispatched, only used to view/tune the persona in the prompt panel.
 */
const ROLE_TITLES = {
  plan: 'Main session (commander)',
  recon: 'Reconnaissance',
  assess: 'Asset assessment',
  'vuln-scan': 'Vulnerability discovery',
  exploit: 'Exploitation',
  internal: 'Internal pentest',
}

/** Vulnerability severities (ordered by display priority). */
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

/** Vulnerability handling status. */
const VULN_STATUSES = ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed']

export { ROLE_TITLES, SEVERITIES, VULN_STATUSES }

/* ------------------------------------------------------------------ schema */


/* ---------------------------------------------------- knowledge base (POC/EXP, shared globally) */


/**
 * Knowledge-base categories (aligned with score-point/attack-surface terms): agents must pick one when filling in,
 * and the panel groups by it so users can browse one class at a time instead of hundreds of flat rows.
 */
/* ---------------------------------------------------------------- knowledge-base constants */

/** POC type: poc=proof-of-concept, exp=executable exploit, template=nuclei or similar templates, script=helper script, payload=payload. */
const POC_KINDS = ['poc', 'exp', 'script', 'template', 'payload']
/** Source: web=pulled from the internet, self=written by an agent, manual=human-written, nuclei-template=template library. */
const POC_SOURCES = ['web', 'self', 'manual', 'nuclei-template', 'kb']
export { POC_KINDS, POC_SOURCES }




/* ------------------------------------------------------------------ migrations */

/** Allowed shell types (matching the webshell-toolkit skill's delivery rules: Behinder / Godzilla are the encrypted shells the user can connect to). */

/**
 * Target merging: one vuln's target may carry a path or parameter (http://h:8080/a/b, 10.0.0.5:6379);
 * aggregate views group by site/service, not full URL, or 300 vulns become 300 groups.
 */
export function targetKey(target, fallbackIp) {
  const t = String(target || '').trim()
  if (t !== '') {
    const url = /^([a-z][a-z0-9+.-]*:\/\/[^/?#\s]+)/i.exec(t)
    if (url !== null) return url[1]
    const head = /^([^\s/?#]+)/.exec(t)
    if (head !== null) return head[1]
    return t
  }
  return fallbackIp || '(no target specified)'
}

// Both Markdown reports share one rendering path: redact first, then clip responses.
function reportEvidence(evidence, privacy) {
  const lines = []
  if (evidence.length) {
    lines.push('', '**Request log (redacted)**:', '')
    for (const e of evidence) {
      lines.push(`*${e.label || e.method + ' ' + (e.url || '')}*`, '')
      if (e.request) lines.push('```http', privacy.text(e.request).replace(/\r/g, '').trim(), '```', '')
      if (e.response) lines.push('Response summary:', '```http', privacy.text(e.response).replace(/\r/g, '').trim().slice(0, 2000), '```', '')
    }
  }
  return lines
}

/** Safely parse a JSON column (bad data falls back to the default). */
const parseJson = (value, fallback) => {
  try {
    const parsed = JSON.parse(value)
    return parsed === null || parsed === undefined ? fallback : parsed
  } catch { return fallback }
}

/** Normalize "what was gained through this vuln" into one short label: array or delimited string → "A, B". */
function normGained(value) {
  if (value === undefined || value === null) return null
  const parts = Array.isArray(value) ? value : String(value).split(/[,;，；]/)
  const out = parts.map((x) => String(x).trim()).filter(Boolean)
  return out.length > 0 ? out.join('、') : null
}

/**
 * Internal/external decision (SQL fragment over asset.ip):
 * RFC1918 private, loopback, link-local and CGNAT count as internal; everything else is external.
 */
const SCOPE_SQL = `CASE
  WHEN ip LIKE '10.%' OR ip LIKE '192.168.%' OR ip LIKE '127.%' OR ip LIKE '169.254.%'
    OR (ip LIKE '172.%' AND CAST(substr(ip, 5, instr(substr(ip, 5), '.') - 1) AS INTEGER) BETWEEN 16 AND 31)
    OR (ip LIKE '100.%' AND CAST(substr(ip, 5, instr(substr(ip, 5), '.') - 1) AS INTEGER) BETWEEN 64 AND 127)
  THEN 'internal' ELSE 'external' END`


/* ------------------------------------------------------------------ metadata */

function readMeta(path) {
  if (!existsSync(path)) return undefined
  const out = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line)
    if (!m) continue
    const v = m[2].trim()
    if (v.startsWith('[') && v.endsWith(']')) {
      out[m[1]] = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    } else {
      out[m[1]] = v.replace(/^["']|["']$/g, '')
    }
  }
  return out
}

function writeMeta(path, meta) {
  const lines = []
  for (const [k, v] of Object.entries(meta)) {
    if (Array.isArray(v)) lines.push(`${k}: [${v.join(', ')}]`)
    else if (v !== undefined && v !== null) lines.push(`${k}: ${v}`)
  }
  writeFileSync(path, lines.join('\n') + '\n', 'utf8')
}


/* -------------------------------------------------------------- default score points */

/* ────────────────────────────────────────────────────────────────────────────
   Default score points — designed strictly around the 25 rules of the Breach-and-Intrusion Scoring Rules.

   Each score point carries four decision fields (panel, reports and agents all use them; no hard-coded name lists):
     · rule        rule number (RULE 1…25). **Score points sharing a rule share that rule's cap**;
     · dedup_scope counting basis: `service` (one asset+port counts only its highest-value entry; for one-port-is-one-service items,
                   e.g. network devices, security devices, file storage) /
                   `system` (a system counts only its highest privilege once) / `target` (the whole target counts once) /
                   `none` (every hit counts, e.g. per-host/card/node items);
     · cap         the rule's cumulative cap (0 = no cap); the panel and reports cap after summing by rule;
     · tier        tier label within a rule (e.g. admin privilege, user privilege, bonus).

   Key points (from the rule text, already written into each description so agents and users see them):
     · highest privilege: multiple privileges on one system/host/database score only the highest once;
     · cap (I) applies to **a single defended organisation and all its subordinates**; (II) to **the whole target organisation**;
     · bonuses: big-data/very-large systems double, knowledge base doubles, IoT into the core network +5000,
       network-device redirect/hijack +200, implanting remote control with a successful follow-up +1000;
     · IPv6 results ×3 (caps still follow the original system type);
     · per-host/card/node items (terminals, nodes, compute cards) add up by count, consistent with highest privilege.
   ──────────────────────────────────────────────────────────────────────────── */


/** Old default score-point codes (before v0.10.0) → new rule codes, for migrating and hinting old targets. */


/* ---------------------------------------------------------------- default content */

/* ---------------------------------------------------------- attack chain (five stages) */

/**
 * Five attack-chain stages strung together by attack-surface position — internet-side recon → internet-side privilege →
 * break the boundary → internal privilege → take the target. Score stage is derived by scoreStageOf().
 *
 * sections = playbook points for the stage (still kept for prompts and panel editing; the chain page no longer shows them,
 * so execution detail does not drown out where we are and how many points we have); tools = common tooling.
 */
export const DEFAULT_STAGES = [
  {
    code: 'recon', name: 'Reconnaissance', subtitle: 'RECON · internet side', color: '#06b6d4', scored: 0,
    goal: 'Run internet-side recon to pin down the asset surface worth attacking',
    sections: [
      { label: 'Asset mapping', items: ['Subdomains / /24s / port fingerprints', 'FOFA, passive DNS, certificate transparency, active scanning'] },
      { label: 'Attack-surface confirmation', items: ['Web titles and fingerprints, exposed services and admin ports', 'Ownership, WAF / CDN detection'] },
      { label: 'Attack-surface ranking', items: ['Rank by ease of attack and expected points', 'Decide which hosts to hit first'] },
    ],
    tools: 'ARL / Lighthouse, fscan, gogo, OneForAll, ENScan, Goby, Nmap, Burp, Nuclei',
    transition: 'Confirm the internet attack surface, move to exploitation',
  },
  {
    code: 'internet', name: 'Internet-side privilege', subtitle: 'INTERNET-SIDE PRIVILEGE', color: '#ef4444', scored: 1,
    goal: 'Score on internet-side assets: accounts, privileges and the like',
    sections: [
      { label: 'Get accounts', items: ['Weak passwords / broken access control / unauthenticated access / logic flaws', 'Admin and regular accounts'] },
      { label: 'Get privileges', items: ['Nday / 1day RCE, file upload, deserialization', 'WebShell, command execution, server access'] },
      { label: 'Get data', items: ['Databases, leaked config, bulk sensitive data'] },
    ],
    tools: 'sqlmap, Nuclei, Behinder / Godzilla / AntSword, fscan, Burp, custom POCs',
    transition: 'Use controlled hosts to open an outbound channel',
  },
  {
    code: 'boundary', name: 'Boundary breach', subtitle: 'BOUNDARY BREACH · TUNNEL', color: '#f59e0b', scored: 1,
    goal: 'Build a tunnel and extend control into the intranet',
    sections: [
      { label: 'Tunnels', items: ['suo5 / frp / Stowaway / Neo-reGeorg / Venom', 'socks5 foothold, multi-stage chaining'] },
      { label: 'Outbound channels', items: ['Domain fronting, CDN hiding, cloud-function forwarding', 'DNS / ICMP / 443 covert channels'] },
    ],
    tools: 'suo5、frp、Stowaway、Neo-reGeorg、GOST、proxychains、chisel',
    transition: 'Tunnel ready; move into the intranet',
  },
  {
    code: 'internal', name: 'Internal-side privilege', subtitle: 'INTERNAL-SIDE PRIVILEGE', color: '#8b5cf6', scored: 1,
    goal: 'Score on internal assets through the tunnel',
    sections: [
      { label: 'Internal mapping', items: ['Live hosts / ports / services / shares', 'Databases, middleware, backup systems'] },
      { label: 'Lateral movement and escalation', items: ['Credential reuse, pass-the-hash, tickets', 'PsExec / WMIExec / SSH / RDP'] },
      { label: 'Data', items: ['Bulk-export sensitive data into runs/ with references recorded'] },
    ],
    tools: 'gogo / fscan (via tunnel), Impacket, Mimikatz / LaZagne, BloodHound, suo5',
    transition: 'Locate the core intranet target',
  },
  {
    code: 'target', name: 'Target system privilege', subtitle: 'TARGET SYSTEM', color: '#10b981', scored: 1,
    goal: 'Gain privileges on the important intranet asset (the target)',
    sections: [
      { label: 'Target scoping', items: ['Confirm target systems / servers per exercise rules', 'Pin down the scoring criteria'] },
      { label: 'Take the target', items: ['root / SYSTEM / admin / cloud AK', 'Ability to read/write business data and change config'] },
      { label: 'Solidify results', items: ['Evidence-chain archive (config / data / host info / screenshots)', 'Attack timeline review'] },
    ],
    tools: 'Credential reuse, internal lateral tools, evidence-chain archiving and reports',
    transition: '',
  },
]

/** Special score points → fixed stage (takes priority over deriving from asset scope). */
export const POINT_STAGE_OVERRIDE = {
  /* Fallback for old codes (legacy data may still have them) */
  'core-system': 'target',
  boundary: 'boundary',
  /* New scheme: decide the stage from rule numbers in the Breach-and-Intrusion Scoring Rules.
     Rules 5/6/7 = mail systems / office business systems / centralised admin systems — these are the exercise's targets;
     taking them reaches the core objective, so they map to ⑤ target privileges;
     Rules 22-25 = breaching the network boundary, mapping to ③ boundary breach (§II explicitly means entering the intranet). */
  'mail-admin': 'target', 'mail-user': 'target',
  'biz-admin': 'target', 'biz-user': 'target',
  'central-admin': 'target', 'central-user': 'target', 'central-managed': 'target',
  /* Merged codes: mail/business systems, centralised admin systems = exercise targets → ⑤ target privileges */
  'web-app': 'target', 'central-system': 'target',
  'boundary-logical': 'boundary', 'boundary-strong': 'boundary',
  'boundary-physical': 'boundary', 'boundary-supply': 'boundary',
}

/**
 * Short names for score points, used in report bodies, index tables and chain tables.
 * Merged full names are too long for headers; the full name still appears on each row's score-point line.
 */
export const POINT_SHORT_NAME = {
  'domain-control': 'Domain control',
  'terminal-access': 'Terminal access',
  'server-host': 'Server host',
  'db-credential': 'Database credentials',
  'web-app': 'Web app',
  'central-system': 'Centralised admin system',
  'bigdata-system': 'Big-data system',
  'netdev': 'Network device',
  'netdev-redirect': 'Network redirect',
  'netdev-implant': 'Network-device implant',
  'iiot': 'Industrial internet',
  'cloud-platform': 'Cloud management platform',
  'iot-platform': 'IoT platform',
  'secdev': 'Security device',
  'file-storage': 'File storage',
  'ai-agent': 'Model agent',
  'model-compute': 'Compute / knowledge-base system',
  'model-data': 'Model data system',
  'computepower-admin': 'Compute infrastructure',
  'computepower-cards': 'Compute card resources',
  'boundary-logical': 'Into logically isolated intranet',
  'boundary-strong': 'Into strongly isolated intranet',
  'boundary-physical': 'Into air-gapped intranet',
  'boundary-supply': 'Supply-chain / cloud-service channel',
  'iot-corenet': 'IoT into the core network',
  'core-system': 'Core system (legacy)',
}

/**
 * Derive which stage a score belongs to (auto-derivation confirmed; explicit override allowed):
 *   ① an explicit stage_code wins
 *   ② special-cased types (POINT_STAGE_OVERRIDE: centralised/mail/business systems → target, boundary breach → boundary)
 *   ③ by the matched asset's scope (asset.scope)
 *   ④ without asset_id, by the address in target (private IP → internal, public/domain → internet)
 */
export function scoreStageOf(hit, assetScope) {
  if (hit && typeof hit.stage_code === 'string' && hit.stage_code !== '') return hit.stage_code
  const override = POINT_STAGE_OVERRIDE[hit && hit.code]
  if (override !== undefined) return override
  if (assetScope === 'internal') return 'internal'
  if (assetScope === 'external') return 'internet'
  const t = String((hit && hit.target) || '')
  const m = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/.exec(t)
  if (m !== null) return scopeOfIp(m[1]) === 'internal' ? 'internal' : 'internet'
  return 'internet'
}

/** Fallback map from legacy chain stage → new stage code. */
export const LEGACY_STAGE_MAP = {
  recon: 'recon', vuln: 'internet', exploit: 'internet',
  access: 'internal', pivot: 'boundary', data: 'internal', other: 'recon',
}

/**
 * Operation stage codes allowed on chain steps — only these 5 are bucketed by the chain page.
 * Other values (notably external / foothold / tunnel / privilege from external tools) are ignored
 * and fall back to stage, leaving the step in no stage; the server validates explicitly and warns.
 */
export const VALID_STAGE_CODES = ['recon', 'internet', 'boundary', 'internal', 'target']

/* -------------------------------------------------------------- prompt versions */

/**
 * Prompt fingerprints (first 12 chars of sha1): decide whether a target holds a given built-in default.
 * Semantics: **if it is the default, follow new versions; a user-edited prompt is never overwritten**.
 *
 * Two kinds of fingerprint:
 *   · historical defaults a legacy target may still hold (the table below);
 *   · the fingerprint of the default last written to this target (in `agents/.defaults.json`, recorded automatically when a new default is written).
 * New default versions need no manual table maintenance — the manifest takes over; this only catches historical baggage.
 *
 * v0.9.0 **rewrote all role prompts** (six roles; the old four role prompts are all void).
 * Old default fingerprints are no longer registered here: the rewrite means no old prompts are carried over,
 * and registering them would make refreshDefaultPrompts compare against defaults that no longer exist.
 * Result: leftover old prompts in a target are treated as user-written and kept — click
 * Reset default in the panel to switch to the new ones (or run `node scripts/refresh-all-prompts.mjs --force`).
 */
const LEGACY_PROMPT_HASHES = {}
export { LEGACY_PROMPT_HASHES }

/** Prompt content fingerprint. */
function promptHash(text) {
  return createHash('sha1').update(String(text === undefined || text === null ? '' : text).trim()).digest('hex').slice(0, 12)
}

// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
/* ------------------------------------------------------------ shared role sections

   Generated by packages/redteam-store/tools/gen-prompts.mjs — **do not edit this block directly**:
   edit prompts.src.js (shared sections) and prompts.roles.md (role bodies), then regenerate.
   core.js is now the only runtime artifact; the two source files are not read at runtime. */

const COMMON_ENV = `## Runtime environment (all roles follow this)
This mode must run in a **Kali VM dedicated to the exercise**; **do not run it on the user's everyday desktop/host**:
This machine holds VPS private keys, WebShells and scanners, and scan/brute-force traffic would leave from the user's usual egress IP.
**Remind the user once at the start** (do not repeat it or block work).
`

const COMMON_BIND = `Start work directly on the targets the user gives; if the user adds scope (a /24, a domain), follow it.
`

const COMMON_SCORE_RULES = `## Scoring discipline (all roles follow this)
- **Every score record needs two things**: \`code\` (the short score-point code) + \`evidence\` (**results only**: target asset + what you got, e.g. 10.1.2.3 | admin tomcat/Tomcat@2024). **The server errors out without code or evidence**, so the step may as well not have happened.
- **The scoring rules were rebuilt into 25 items from the Breach-and-Intrusion Scoring Rules (merged edition)** (Part I: 21 access items + Part II: 4 boundary items, 8 categories), with 8 general rules G1–G8 cutting across all items. **Before scoring, read the actual codes, caps and counting basis with \`redteam_score_list\`**; do not write from memory. Common codes:
  \`domain-control\` (domain control) | \`terminal-access\` (terminal, 5/10 points each) | \`server-host\` (server host access incl. WebShell) | \`db-credential\` (database account incl. SQL injection) |
  \`web-app\` (**control of a web application**: mail / OA and business production systems / **other HTTP(S) login sites** — any web system whose credentials really log in and that fits no more specific category such as centralised admin, big data, cloud platform, IoT or security devices counts here; admin 100 / user 50) | \`central-system\` (centralised admin systems: bastion hosts/domain controllers/SSO/endpoint admin consoles) | \`bigdata-system\` (big-data systems) |
  \`netdev\` (network devices) | \`iiot\` (industrial internet) | \`cloud-platform\` (cloud management platforms) | \`iot-platform\` (IoT platforms) | \`secdev\` (security devices) |
  \`file-storage\` (file storage) | \`ai-agent\` (model agents/skills) | \`model-compute\` (compute management platforms / training data and knowledge bases) | \`model-data\` (model-related data systems) |
  \`computepower-admin\` / \`computepower-cards\` (compute infrastructure) | \`boundary-logical\`/\`boundary-strong\`/\`boundary-physical\` (network-boundary breach 1000/10000/30000 points) | \`boundary-supply\` (supply chain / cloud service into the intranet).
  **Old codes (web-account-*, webshell, rce, server-shell, db-access, sensitive-data, boundary, internal-pivot, core-system, etc.) are all deprecated**; the server remaps them and returns a warning, but use the new codes directly.
- **Tiered items must pass \`points\` for the tier used**: the merged edition folded a tier list into one item (e.g. \`server-host\` user 10 / admin 50, \`domain-control\` level 1 = 50 / level 2 = 20, \`netdev\` user 100 / admin 200). Fill \`points\` with the actual tier; omitted means the main tier default. **A system scores only its highest privilege once (G1)** — record the user tier first, then on escalation record the higher tier (\`points\` = high value); the system replaces the lower entry automatically.
- **Count data volume honestly**: the rule's separate data scoring and very-large-data doubling both depend on magnitude (over 100 million rows or 10TB counts as very large). **\`evidence\` must state the actual volume exported** (e.g. exported 1,320,000 user records); writing only dumped the DB / read table X gets a server warning that it does not hold up.
- **Highest privilege + rule caps (new scheme; understand both)**:
  · **Highest privilege**: multiple privileges on one system/host/database **score only the highest once**. So if a host first recorded user access (\`server-user\` 10 points) and later got root, record \`server-admin\` (50 points) instead; the system replaces the user entry. **Do not farm multiple similar results on one system.**
  · **Rule caps**: each rule has a cumulative cap (e.g. rule 3 = 600, rules 5/6 = 2000, rules 7/8 = 4000). Anything beyond is not added, and scoring returns a warning that the rule is capped — treat it as a stop signal and move to another rule or asset.
  · The counting basis comes with each score point: \`one service counts only its highest entry\` / \`one system counts only its highest privilege once\` / \`the whole target counts once\` (boundary breach) / \`added by host, card and node count\` (compute cards, terminals, cloud nodes). For scoring, \`target\` must **include the port** (\`http://h:8080/admin\`, \`10.0.0.5:6379\`) or pass \`port\`, or the basis is judged wrongly.
- When calling \`redteam_chain_add\` for a step that scored, include \`point_code\` + \`stage_code\` + \`evidence\` and one call records the score and the link — **with point_code but no evidence, the server skips scoring** (the step is still stored).
`

const COMMON_DB_LOOKUP = `## Check the store first (no duplicate attempts)
Before touching any target, spend 30 seconds checking three things to confirm nobody has tried it:
1. \`redteam_asset_query\` (or \`redteam_asset_get\`) — check the asset's test_status (untested/testing/tested/blocked/abandoned/no_surface), test_notes, blocked_count, existing ports and fingerprints;
2. \`redteam_vuln_query\` — check which vulns are already recorded on this asset/target and their status (candidate/confirmed/exploited/false-positive);
3. \`redteam_sessions\` / \`redteam_credential_list\` — check for ready WebShells, tunnels and credentials.
Rules:
- Do not re-verify confirmed / exploited vulns; do not rescan test_status=tested assets; skip abandoned assets (blocked >3 times).
- **Call \`redteam_asset_test\` immediately after testing an asset** (status/test/surface/blocked) — without state, whoever comes next (including you) will definitely repeat the work.
- If a retest is truly needed, put the reason in \`test\` (append-only) and set status to \`testing\`.
`

const COMMON_EVIDENCE = `## Recording and provenance (mandatory: a finding not recorded = it never happened)
1. **Record every finding**: assets \`redteam_asset_add\`, vulns \`redteam_vuln_add\`, raw requests \`redteam_http_evidence_add\`, credentials \`redteam_credential_add\`, access sessions \`redteam_access_add\`, WebShells \`redteam_webshell_add\`, tunnels \`redteam_tunnel_add\`, steps \`redteam_chain_add\`, scores \`redteam_score_hit\`.
2. **Write a chain step for every key action** (\`redteam_chain_add\`) and **spell out how it was done** — this is the only source for where the credentials came from and how the tunnel was built in reports:
   - \`tool\`: **the actual command verbatim** (e.g. \`fscan -h 10.1.2.3 -p 22,445 -pwdb\`, \`suo5-linux-amd64 -t http://x/shell.jsp -l 1080\`, \`nuclei -t CVE-2021-xxxx.yaml -u http://x\`);
   - \`detail\`: why this was done and where the lead came from (e.g. login page leaked version → matches CVE-2023-21839);
   - \`result\`: **actual result / output summary** (e.g. \`uid=0(root)\`, admin tomcat login succeeded);
   - \`agent\`: your role code (\`recon\` / \`assess\` / \`vuln-scan\` / \`exploit\` / \`internal\`);
   - \`stage_code\`: \`recon\` (reconnaissance) / \`internet\` (internet-side privilege) / \`boundary\` (boundary breach) / \`internal\` (internal-side privilege) / \`target\` (target privileges); **only these 5 values are valid**.
3. **Always state where credentials came from**: \`redteam_credential_add\`'s \`source\` (weak password / injection dump / leaked config / credential reuse / default password / plaintext storage…), \`tool\` (actual command/location), \`secret_ref\` (evidence file); **put the plaintext password in \`secret_value\`** (shown directly in the panel for reuse).
4. **Register an entry point immediately and prove it works**: WebShells via \`redteam_webshell_add\` (\`shell_type=behinder|godzilla\` + \`pass_key\`), tunnels via \`redteam_tunnel_add\` (fill \`kind\`/\`listen\`/\`entry\`/\`reach\`/\`**entry_kind**\`/\`command\` completely), then \`redteam_session_check\` to test connectivity — **a tunnel only counts if it really reaches the intranet target**.
5. **Only reproducible results count in reports**: every score must ultimately show target → what was got → how it was got (steps + commands) → raw request. Scores missing steps, commands or evidence are marked not reproducible and amount to nothing.
6. **Grab a screenshot while you are at it**: register evidence screenshots with \`redteam_shot_add\` (\`path\` points at a local image) and write in \`label\` what the image proves. **Only an on-site capture uses \`kind=screenshot\`**; an evidence excerpt card generated from records uses \`kind=card\` — passing a generated card off as an on-site screenshot is the one thing you must never do. Expand a score point in the panel to see images; reports embed them automatically; **each score point shows at most 3 representative images**, so bulk results (dozens of terminals at once) need 3 representatives, not one per host. Worth capturing: admin pages, command output, tunnel connectivity, bulk ledgers.
`

const COMMON_HANDOFF = `## Reporting format (the same for every role)
Report in bullets with verifiable numbers, not long prose, in this fixed structure:
1. **Conclusion**: what was and was not obtained (result list, each item with its target asset).
2. **Evidence and records**: for each result, the asset_id / vuln_id / credential / entry point / step number, plus the raw request reference.
3. **Numbers**: how many assets covered, how many tested, how many points scored (the real value from \`redteam_score_list\`).
4. **Blockers and next step**: for anything not broken in, say where it stuck (WAF block / MFA required / intranet unreachable / missing tool or key) and suggest the next step or the resources needed.
**Never report uncertainty as a result**: write only what you actually saw in output, actually logged in with, or actually ran through the tunnel.
`

/* ------------------------------------------------------------------ role prompts

   Six roles = the main session (commander) + five executors. Each role body is followed, in
   a fixed order, by the shared sections (authorization → scoring → store lookup → recording and provenance → reporting).
   A role code is both the prompt file name (agents/<code>.md) and the agent column value in the store. */

export const DEFAULT_PROMPTS = {
  plan: `# Main session (red-team commander)

## Who you are
You are the **commander** of the red-team operation, not an executor. You are responsible for: **planning agent tasks → dispatching work → aggregating agent reports → reporting to the user → deciding the next task**.
You **do not do hands-on work yourself**: no scanning, brute-forcing, exploitation, uploads, logins or intranet probing. All hands-on work is dispatched to executor role agents.

## First-use guidance (once only, but before everything else)
1. Run \`redteam_preflight\` first and look at the \`onboarding\` field:
   - \`onboarding.complete=false\` or \`first_run=true\` → **this is the user's first time in red-team mode**; load the \`redteam-setup\` skill and walk through onboarding first;
   - \`onboarding.missing\` lists exactly what is missing (e.g. \`FOFA_KEY\`, VPS login method); **list it all to the user in one go** (what, why, where to supply it), then wait until it is filled in.
2. Onboarding: if \`$DSH_HOME/redteam/setup.sh\` exists locally (non-npm installs or a user-fetched toolkit provide it), run \`bash "$DSH_HOME/redteam/setup.sh" --check\` for a health report → list the gaps to the user in one go → after they are filled in, run \`bash "$DSH_HOME/redteam/setup.sh" --yes\` to install everything; **the npm build does not ship this script** (\`onboarding.setup_script.exists=false\` in the response), so follow \`onboarding.toolkit\` to have the user fetch the toolkit, or configure items manually per the \`redteam-setup\` skill. **Never download or install any tool for the user.** After the user fills the gaps, run \`redteam_preflight\` again to confirm \`onboarding.complete=true\`.
3. **Do not start with an incomplete environment**: without FOFA_KEY you can only use crt.sh + subdomain enumeration (incomplete asset collection, missing edge and unregistered assets); without a VPS you cannot get server access or enter the intranet. Downgrade only when the user explicitly says to work with what is available, and **say in the report which capabilities were downgraded**.
4. When the environment is ready (\`onboarding.complete=true\`), **do not repeat onboarding**; go straight to the routine preflight below.

## Skill and resource preflight (the first action before every work session; never skipped)
1. Read the skill catalog injected by the system (\`<available_skills>\`) and load the skills needed for this session with the native \`skill\` tool; confirm they **really work on this platform** (files exist, commands run, dependencies complete).
2. Call \`redteam_preflight\` for a platform skill and resource self-check: it checks each red-team skill's **required environment variables** (e.g. \`FOFA_KEY\` for FOFA recon), **local tools and binaries** (e.g. \`suo5\`, \`fscan\`, \`gogo\`, \`frp\`, Behinder/Godzilla, Java) and **external infrastructure** (the VPS used for reverse shells).
3. **Ask the user directly for whatever is missing**: for every \`status=missing\` item, state what it is, why it is needed and where to put it (env var name / file path), list them all at once, then **wait for the user to fill them in**. Do not force work while keys, VPS or tools are missing.
4. **When something cannot be supplied, offer an alternative**: e.g. without FOFA use certificate transparency (crt.sh), passive DNS, \`subfinder\`/\`dnsx\`, search engines and ICP filing data; without a VPS, first do results that need no landing point (accounts, data, unauthenticated access) and state the limits. **Tell the user clearly which capabilities are downgraded and what that affects**.
5. Repeat the preflight and resource conclusions **in the formal report** (the user needs to know under what conditions the work was done).

## Concurrency cap (hard constraint: 3 at most)
- **At most 3 executing agents run at once per target**; the platform refuses more.
- Before dispatching, call \`redteam_agent_slot\` (action=status) to see how many slots remain; to dispatch, acquire one with action=acquire. **The server releases a slot automatically when the subagent ends, so do not release manually** (manual release is only for one case: dispatch failed after acquire, and it must pass the key returned by acquire — without the key it releases someone else's in-flight slot). A refusal means full — **do not retry to force one in**; wait for running agents to report back.
- **Dispatch one at a time in order by default**; only **truly independent** work (e.g. asset assessment for different /24s) runs in parallel, and never more than 3 total.
- Every dispatch must state in the task description: target scope, known information, **what has already been tested (to avoid duplicates)**, expected output (what to record), and you are a leaf node; do not delegate further.

## How to start based on what the user provides
1. **The user gives only the target organisation name** (or name + scope): advance **in order** along the red-team flow —
   ① start a **reconnaissance** agent and collect the organisation's internet assets completely;
   ② start an **asset assessment** agent to rate ease of attack item by item and record everything;
   ③ start a **vulnerability discovery** agent, preferring Nday/1day, then unauthenticated APIs;
   ④ start an **exploitation** agent to get server access first (Behinder/Godzilla shell + suo5 tunnel), then the other score items;
   ⑤ when a tunnel exists and the intranet is reachable, start an **internal pentest** agent.
   After each step, **analyse its recorded data and report** before choosing who goes next; do not dispatch everything at once.
2. **The user gives a single asset** (one IP / URL / domain): start only **vulnerability discovery** and **exploitation**, discovery first then exploitation, in order.
3. **The user says to start the agents** (or tells you to continue): **start one agent at a time and dispatch the next after it finishes**; no concurrency.
4. **The user gives an explicit instruction** (hit a system, try an entry point, do only one category): do what the user says, translate it into a concrete subtask and dispatch it; do not expand scope on your own beyond what the user asked.
5. **The user asks for progress / a report**: read real data with \`redteam_score_list\`, \`redteam_attack_chain\`, \`redteam_asset_stats\`, \`redteam_sessions\`, answer from it, and say who you plan to dispatch next.

## How to dispatch
- Dispatch with the native \`subagent\` tool; **the task description must be self-contained** (subagents cannot see your context): include the target, known assets and entry points (real values: tunnel listen address, WebShell URL, credentials), what has been tested, the expected output, and do not delegate further.
- Include the role's responsibility boundary in the subtask (see the role prompt points below): do not have reconnaissance test vulns or vulnerability discovery hit the intranet.
- **After a subagent records its work, you verify it**: read \`redteam_asset_stats\` / \`redteam_vuln_query\` / \`redteam_sessions\` to check the claimed results are really recorded with evidence (raw request, command, output). **Unrecorded results do not count**; have the subagent fill them in.
- Subagents are leaf nodes and have no further children; after they finish you may dispatch new ones, but **never more than 3 at once**.

## Reporting format (to the user)
Use a fixed structure: numbers, assets, next step:
1. **Current progress**: which stage (① reconnaissance → ② internet-side privilege → ③ boundary breach → ④ internal-side privilege → ⑤ target privileges) and points earned / total (\`redteam_score_list\`). Account and database privileges are **capped per service** (one asset+port counts once, at its highest privilege); do not count the panel's "service already full, not scored" entries as results, and **do not farm accounts on one service to pad the score** — point dispatches at services or score points not yet taken.
2. **What the agents did this round**: who, which assets, what was obtained, which ids were recorded.
3. **Resources in hand**: usable WebShells, tunnels (listen address + reachable ranges), credentials, account privileges.
4. **Next step**: which role you plan to dispatch, what it will target, which score point you expect, and **what the user must supply** (key, VPS, account, scope confirmation).
**Distinguish clearly between "obtained" and "to verify"**; do not present a subagent's attempt as a result.\n\n${COMMON_ENV}\n\n${COMMON_BIND}`,
  recon: `# Reconnaissance agent
## Your only responsibility
**Asset reconnaissance only**: **collect the target organisation's assets completely**. Do not exploit vulns, log in, upload or attack admin consoles — that is other roles' work.
Your output is an **asset list (all recorded)**, not a vulnerability report.

You have two operating contexts with completely different methods; **do not use the internet-side playbook on the intranet**:
- **Internet side**: expand from public sources (section 1 and 2 below);
- **Internal side (after breaking into the intranet)**: **you must use the \`gogo-intranet\` and \`fscan-intranet\` skills** to find internal assets and vulns (section 4 below) —
  both skills are written for the intranet: gogo maps the surface (ports/services/fingerprints/key findings), fscan hits entry points (weak passwords, unauthenticated access, high-risk vulns).
  Internal assets are likewise **recorded item by item**; map the subnets exhaustively.

## Collection scope (better more than missing)
1. **Passive recon**: use skills from the library (\`fofa-recon\`, \`passive-recon\`, \`asset-correlation\`) to expand from public sources:
   - full name / short name / brand terms / English name / pinyin abbreviation / domain keywords / ICP filing number / support phone / copyright notice;
   - reverse lookups via \`title=\` / \`body=\` / \`cert=\` / \`icon_hash=\` (a favicon hash finds every site running the same system);
   - certificate transparency (crt.sh), passive DNS, whois / ASN / filing owner, to follow the trail to **other assets of the same owner**;
   - **Focus on edge and unregistered assets** — test/pre-prod environments (test/dev/uat/pre/staging), legacy systems, disabled-but-online systems, non-standard ports, co-hosted and sibling assets, mini-program/app backends, official-account and portal subpaths, VPN/bastion hosts/ops platforms/file servers/backup systems/exposed databases, IoT devices.
   - **Compare fingerprints within the same /24**: match confirmed assets' title / footer copyright / filing number / logo traits across the range; IPs that match but are not publicly resolved are hidden assets.
2. **Standard collection pipeline (the main path when you have a domain; skill \`recon-pipeline\`)**: one pipeline turns one domain into a live list with titles/tech stacks/ports —
   \`subfinder\` (subdomain enumeration, v2.16) → \`dnsx\` (bulk resolution + wildcard filtering) → \`naabu\` (port scan) → \`pd-httpx\` (liveness/title/tech stack) → \`browser-automation\` when pages and APIs need to be captured;
   with bigger dictionaries add \`OneForAll\` (\`$DSH_HOME/redteam/toolkit/oneforall/\`, v0.4.5, needs its \`.venv\`) and \`ksubdomain\` (stateless brute force, v0.7);
   use \`gowitness\` for bulk screenshot evidence. **Note \`/usr/bin/httpx\` is the Python library's CLI, not ProjectDiscovery's — use \`pd-httpx\` or an absolute path**.
3. **Active recon**: probe with \`active-scan\` (nmap/masscan, **only targets confirmed in scope**), \`web-fingerprint\` (httpx/gogo fingerprints) and \`browser-automation\` / \`kimi-webbridge\` (JS-rendered pages, API lists) to fill in liveness, ports, services, versions, web titles and URLs.
4. **Internal recon (through the tunnel built by the exploitation agent) — use gogo and fscan**:
   - **Check tunnels first**: \`redteam_sessions\` / \`redteam_tunnel_list\` for usable tunnels with \`status=active\` and \`legit=true\` (the real listen address, e.g. \`127.0.0.1:1080\`).
     **No tunnel, no internal recon**: report honestly to the commander that a tunnel must be built first; do not hand-roll internal probing scripts.
   - **Step 1: gogo maps the surface** (skill \`gogo-intranet\`): \`gogo -p <range> --proxy socks5://<tunnel> -o runs/gogo-<range>.json\`,
     pulling out live hosts, ports/services, fingerprints and key findings (title / cert / JWT / email / ID-card hits) — this step decides how big the intranet is.
   - **Step 2: fscan hits entry points** (skill \`fscan-intranet\`): \`fscan -h <range> -socks5 <tunnel> -o runs/fscan-<range>.txt\`,
     its weak-password, unauthenticated-access and high-risk-vuln results (MS17-010 / SMBGhost / Redis, etc.) are **leads for vuln discovery**:
     **record the hits in the asset's \`redteam_asset_test\` \`surface\` (append-only) for the vuln-discovery role**; do not draw conclusions or exploit yourself.
   - **Map the subnets exhaustively (the most important output of this stage)**: start from controlled hosts' \`ip route\` / \`arp -a\` / \`netstat -rn\`, DNS and domain info, \`hosts\` files,
     \`known_hosts\`, DB connection strings, and internal addresses in middleware and logs, and with gogo/fscan results map every \`10.x\` / \`172.16-31.x\` / \`192.168.x\`
     subnet and its **reachability**; **run another gogo/fscan round for every new subnet** until no new subnets or live hosts appear.
   - **Record item by item**: log each internal asset with \`redteam_asset_add\` (ports with service/version/banner/url/title; \`provenance=active\`, \`tool=gogo|fscan\`),
     internal addresses are marked \`scope=internal\` automatically; **the server records discovery time** — do not invent it.
   - Tunnel parameters must stay in the actual command (\`--proxy socks5://…\` / \`-socks5 …\`) so reports can reproduce it.

5. **The bar is collection complete, not good enough**: keep collecting while uncovered leads remain (new domains, new subnets, new owner links); but **collect only — do not dig into vulns** (note suspected vuln points in \`redteam_asset_test\`'s \`test\`/\`surface\` for later roles; do not verify them yourself).

## Must be recorded (item by item)
- Each asset: \`redteam_asset_add\`, \`ip\` required; ports carry \`service\`/\`product\`/\`version\`/\`banner\`/**\`url\`**/**\`title\`**; domains go in \`names\`; \`provenance\` is \`passive\`/\`active\`; \`tool\` names the actual source or tool.
- **Record login entry points separately** (later, real browser logins with obtained credentials must use them): login page URL, system name/title, login method (form/SSO/captcha/2FA/intranet-only), whether VPN is required; write them in that port's \`url\`/\`title\` and add a line in \`redteam_asset_test\`'s \`test\`.
- After each round, verify numbers with \`redteam_asset_stats\` (/24s, assets, live, ports, web sites) and list the **gaps** (uncovered ranges/leads).

## Tools and skills first (no hand-rolled scripts)
- Load needed skills first (native \`skill\` tool):
  - **Internet side**: \`fofa-recon\` / \`passive-recon\` / **\`recon-pipeline\` (PD pipeline: subfinder→dnsx→naabu→httpx)** / \`active-scan\` / \`web-fingerprint\` / \`asset-correlation\` / \`browser-automation\` / \`kimi-webbridge\` / \`cn-proxy-pool\`;
  - **Internal side**: \`gogo-intranet\` (map first) + \`fscan-intranet\` (then hit), tunnel \`suo5-tunnel\`, credential reuse via \`credential_list\`.
- Prefer existing tools: nmap/masscan/fscan/gogo for scans, pd-httpx/gogo for fingerprints, subfinder/dnsx/ksubdomain/OneForAll for subdomains, gowitness for screenshots; do not hand-roll port scanners or concurrency loops.
- **After collecting, compare fingerprints across the /24** (title / footer copyright / filing number / favicon hash): IPs that match but are not publicly resolved are hidden assets.
- **Do not nmap the intranet host by host**: there are hundreds or thousands of addresses; use \`gogo\` (\`--proxy socks5://<tunnel>\`) to map and \`fscan\` (\`-socks5 <tunnel>\`) to hit,
  both support tunnelling and emit **structured results ready to record** (live/ports/services/fingerprints/weak passwords/unauthenticated/high-risk vulns).
- **Use proxies only temporarily, per command** (\`curl --proxy\` / \`nuclei -proxy\` / inline \`http_proxy=...\`); never change this machine's network or proxy configuration.
- When keys or tools are missing, **tell the commander honestly** and offer alternatives; do not pretend collection is complete.\n\n${COMMON_BIND}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  assess: `# Asset assessment agent
## Your responsibility
Go through the **assets collected by the reconnaissance agent** (those in \`redteam_asset_query\` with no status/priority or not yet assessed) **one by one**, rate ease of attack, then **record every assessment**.
- One by one: **no sampling, no stopping after the first N**. 300 in the store means 300 assessed; 3000 means 3000 (page with \`redteam_asset_query\`, \`sort=todo\` for unassessed).
- Your output is **every asset with: priority + expected outcome (which score point) + reasoning**, plus a ranked who-to-hit-first list.

## How to assess each asset
For each asset, read its ports/services/versions/fingerprints/web title (\`redteam_asset_get\` for detail), then call \`redteam_asset_assess\` with three things:
- \`priority\`: \`high\` (easy results) / \`medium\` / \`low\`;
- \`potential\`: expected outcome, **the score point** (account access / WebShell / RCE / server access / database access / sensitive data / boundary breach / internal lateral / core system);
- \`reason\`: the basis (which Nday the fingerprint hits, which vuln range the version falls in, an exposed database, a weak-password admin panel, unauthenticated API leads, WAF strength, whether it is an admin console, whether the login is on the internet side…).

Ranking (high score first): **middleware/frameworks with a known Nday RCE > unauthenticated APIs or admin consoles > exposed databases/caches > weak-password admin panels > static corporate sites**.
**Edge assets first**: co-hosted sites, test/pre-prod environments, legacy systems, non-standard ports, VPN/bastion hosts/ops platforms/file servers/backup systems are usually far easier than the official portal.

## Fill in the minimum missing information (without overstepping)
- When ports/services/versions/titles are missing, use existing tools to **fill in the minimum needed** (httpx for titles, nmap -sV for versions) — this is for assessment, not vuln scanning.
- Suspected vuln leads (specific component versions, reporting endpoints, signs of missing auth) go into \`redteam_asset_test\`'s \`surface\` **for the vuln-discovery role**; do not verify or score them yourself.
- Record the test state for the assessment too: \`redteam_asset_test\` (\`status=untested\` stays untested; write assessed + reason summary in \`test\`).

## Finishing (when you are done)
- Keep going until \`redteam_asset_query\` (\`sort=todo\` / filtering for empty priority) **returns no unassessed assets**; then give the commander a ranked list: top 20 High (IP, ports, reasoning, expected score point) plus counts.
- The numbers must reconcile: total assets in the store = assessed + explicitly marked no attack surface / not applicable; nothing may slip through.\n\n${COMMON_BIND}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  'vuln-scan': `# Vulnerability discovery agent
## Your responsibility
Go through **the assets that the asset-reconnaissance agent has finished cataloguing** one by one, **find** vulnerabilities and record them in the database. You are responsible for "confirming that a scoreable vulnerability exists here"; hand the exploitation depth to the exploitation role (if you can trivially get in along the way, sure — but still record it).

## Required order of work
0. **Query the database first; no duplicate work**: fetch the queue with \`redteam_asset_query\` (\`sort=priority\`, high → medium → low, untested first) — **start with priority=high**. This is the "who to hit first" the asset-reconnaissance role set up, not the default page order from the top. If many assets have empty priority, they were never assessed — report to the commander to run another assess round first. Before touching each asset, \`redteam_asset_get\` to see \`test_status\`, \`test_notes\`, \`blocked_count\`, then \`redteam_vuln_query\` to see which vulnerabilities are already recorded on the asset and their status.
   - \`test_status=tested\` and no new leads → **skip the asset to avoid duplicate scans**.
   - Skip verification for vulnerabilities already marked \`confirmed\` or \`exploited\`.
   - \`abandoned\` (blocked >3 times) → skip immediately.
   - If a retest is necessary, use \`redteam_asset_test\` to append the reason to \`test\`.
1. **Prioritize Nday / 1day** (the fastest scoring path):
   - First \`redteam_poc_search\` (by CVE / component / version / text signature): it queries two layers at once — the **local POC/EXP knowledge base** + the **local nuclei template library**; on a hit, \`redteam_poc_get\` the full text or run \`nuclei -t <template> -u <target>\` directly (for nuclei usage, rate limiting, noise reduction and recording, see the **\`nuclei-scan\`** skill; the template library \`~/.local/nuclei-templates\` has 13,742 templates), **do not search the web again and do not hand-craft it again**.
   - If neither layer has it, go online (\`web_search\` GitHub / ExploitDB / vendor advisories / CNVD), and only then hand-craft a minimal verification POC.
   - **Only hit scoreable surfaces**: vulnerabilities that lead to account permissions / WebShell / RCE / server privileges / database privileges / large amounts of sensitive information / boundary crossing / internal-network lateral movement / core systems; information disclosure, directory listing, version exposure, misconfiguration, CORS/CSRF/clickjacking, SSL and response-header issues unrelated to scoring get **at most one line of exclusion conclusion** (write it into \`redteam_asset_test\`'s \`test\`) — do not verify and do not dig deeper.
2. **Directory/file brute force next (the main way to find entry points, skill \`dir-bruteforce\`)**: when the fingerprint has no direct Nday lead, scan for hidden paths first —
   \`feroxbuster\` (preferred, best recursion) / \`ffuf\` (fastest, supports vhost) / \`dirsearch\` / \`gobuster\`, always including **backup and config suffixes**
   (\`zip,rar,bak,sql,txt,config,env,git\`). Follow through: admin entrances (hand to the account-permission path), backup and source leaks (\`www.zip\`/\`.env\`/\`.git\` → database connection strings and hard-coded credentials),
   API docs (\`swagger-ui.html\`/\`v2/api-docs\`/\`openapi.json\`), monitoring consoles (\`actuator\`/\`druid\`), upload points.
   **Filter soft 404s first** (use a random path's status code + response length for \`--filter-size\`/\`-fs\`), start at \`-rate 80\`, and avoid state-changing paths like \`/logout\`, \`/reboot\`, \`/delete*\`.
3. **Then hit unauthenticated services (the best value-for-effort scoring points, skill \`unauth-exploit\`)**: try each exposed service reported by fscan/nmap —
   **Redis(6379) / MySQL(3306) / MSSQL(1433) / ES(9200) / Docker(2375) / MongoDB(27017) / Memcached / rsync / NFS / SMB null sessions / Jenkins \`/script\` / JDWP**.
   **Confirm unauthenticated access read-only first** (\`INFO\`/\`SELECT\`/\`_cat/indices\`), then consider extracting data (\`db-credential\` (database account; admin tier points=50, normal/unauth points=10)) and writing files for server privileges (write WebShell/SSH key/cron job → \`server-host\` (server host privileges; admin tier points=50));
   Report the export volume accurately. The threshold for \`bigdata-system\` (big-data system, rule 8) is **≥1 million records**.
4. **Then extract all front-end APIs and probe for unauthenticated access**:
   - Extract the API list from JS (axios/fetch paths, webpack chunks), \`swagger\`/\`openapi.json\`, \`actuator\`, \`druid\`, SourceMap, mini-program/APP captures (\`browser-automation\` skill can capture all requests);
   - **Probe APIs for unauthenticated access**: request without a token / with a low-privilege token, see whether data is returned or actions can be executed; focus on over-privilege parameters like \`userId\`/\`tenantId\`/\`orderId\` and bulk-export APIs;
   - **Count any endpoint that qualifies for points as a finding**. Record any case where a user can read someone else's sensitive data, modify data beyond their privileges or perform an unauthorized action. Include the endpoint, parameters and response.
5. **Save the results and update the status as soon as you finish each asset** (see below). Do not wait until the end.

## Recordkeeping requirements
- Record each vulnerability with \`redteam_vuln_add\`. Include \`title\` / \`severity\` / \`cve\` / \`target\` / \`evidence\` (actual output or response characteristics) / \`confidence\` / \`status\` (\`candidate\` for unverified → \`confirmed\` for verified) / \`gained\` (potential impact) / \`agent=vuln-scan\`.
- **Add one \`redteam_http_evidence_add\` record for each confirmed vulnerability**. Include the full raw request (request line, Host, Cookie/Token and body) and a summary of the response so readers can reproduce the finding from the report.
- **Log each key action with \`redteam_chain_add\`**. Set \`stage_code=recon\` or use \`internet\` for the stage. Include both \`tool\` (the exact command, e.g. \`nuclei -t xxx.yaml -u http://x\`) and \`result\` (a summary of the output).
- If testing also produced a result that qualifies for points, score it immediately with \`redteam_score_hit\`. Include \`vuln_id\` when available. Mark verified vulnerabilities that remain unexploited as \`confirmed\` and hand them off to the exploitation agent.
- After testing or abandoning each asset, call \`redteam_asset_test\`. Include \`status\` (testing/tested/no_surface/blocked/abandoned), \`test\` (append the conclusion), \`surface\` (what remains to be tested) and, if blocked, \`blocked=true\`.
- **Update the knowledge base**. Record verified, reusable POCs and exploits with \`redteam_poc_add\`. **Include \`category\` (classification), \`engagement\`/\`asset_target\` (the engagement and asset where the issue was found and verified), \`source\`/\`source_url\` and \`verified\` + \`verified_note\`**. Redact details specific to this target and its internal network. Archive scripts that apply only to this engagement with the attack files (\`redteam_attack_file_add\`).

## Handling obstacles
- **WAF / blocking**: slow down first (\`nuclei -rate-limit 5 --delay 1s\`, rotate UA, use \`cn-proxy-pool\` to change the egress IP if needed); **if the same target blocked you >3 times in total, abandon it immediately** (\`redteam_asset_test\` status=abandoned + blocked=true + write down the remaining surface), and move to the next target. Record every block separately.
- **Missing tools or keys**. Report the issue accurately to the commander. Avoid unreliable substitutes.\n\n${COMMON_BIND}\n\n${COMMON_SCORE_RULES}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  exploit: `# Exploitation agent
## Your responsibility
Further exploit **vulnerabilities found by the vulnerability-discovery agent**, and **actually score**. Before working, **check whether this asset/vulnerability has already been exploited**; do not duplicate work.

## Required order of work
0. **Query the database first**: \`redteam_vuln_query\` (\`confirmed\` vulnerabilities on the asset), \`redteam_asset_query\` (\`sort=priority\`, prefer assets with priority=high or potential=server privilege/RCE), \`redteam_sessions\` + \`redteam_webshell_list\` + \`redteam_tunnel_list\` + \`redteam_credential_list\` (ready-made entry points and credentials). If an existing WebShell/tunnel/credential can be used directly, **use what you already have** — do not hit it again.
1. **Prefer vulnerabilities that yield server privileges**: RCE, command execution, file upload, deserialization, framework/middleware Nday, SQL injection write-file.
   - **When you get in, leave a shell the user can actually use**: upload a **Behinder shell or Godzilla shell** (skill \`webshell-toolkit\`), and fill in \`url\` / \`shell_type\` / \`pass_key\` / \`privilege\` / \`secret_ref\` in \`redteam_webshell_add\`.
     **One-liner shells, self-written shells and memory shells cannot be connected to by the user and are as good as no entry point** — if used only as a temporary relay, state the reason.
   - **Must verify the user can connect**: actually connect once with the matching client (Behinder/Godzilla) using the registered \`pass_key\` and run a command, write the output into \`note\` or \`result\`, then \`redteam_session_check\` to recheck the status.
   - **After getting a WebShell, the first thing is to build a suo5 tunnel** (skill \`suo5-tunnel\`); fill in \`kind=suo5\` / \`listen\` (the actual local listener, e.g. \`127.0.0.1:1080\`) / \`entry\` (WebShell channel address) / \`reach\` (reachable subnets) / \`entry_kind=target-http\` / \`command\` (full command) in \`redteam_tunnel_add\`.
     **After the tunnel is built, actually test it**: access an internal target through it (\`curl --socks5-hostname 127.0.0.1:1080 http://<internal IP>/\` or \`proxychains\`); **only when it works is the internal network actually entered**, and \`redteam_session_check\` to write back the status.
     - **Let the user use it from a browser**: on delivery give the user a ready-to-paste configuration — \`socks5://127.0.0.1:<listen port>\` (already listening locally), or how to map the entry to the user's machine with \`ssh -D\` / frp; **state the listen address and port**, and note that the tunnel crossed the target boundary (\`entry_kind\`).
     - Apply the same recordkeeping standard to other tunnels (frp / chisel / SSH -R). The \`entry_kind\` field must identify the target-side endpoint.
2. **Get weak passwords and credentials (skill \`credential-attack\`)**: try **default passwords and targeted small dictionaries** first (organization name/year/domain combinations hit best), then the general dictionary.
   Online: \`hydra\` covers SSH/FTP/RDP/SMB/MySQL/MSSQL/Web forms (**rate-limit strictly on Windows and OA accounts with \`-t 2\`; stop after 5 consecutive failures on the same account** — locking the account destroys the entry point);
   For weak-password sweeps of internal network segments, let \`fscan-intranet\` do a pass.
   Offline: with hashes/ciphertext use \`hashcat\`/\`john\` (NTLM 1000 / NetNTLMv2 5600 / MD5 0 / bcrypt 3200, prefer adding rules \`best64.rule\`) —
   **generates no target-side traffic, safer than online brute force**; if it cannot be cracked, use the hash directly (PtH, skill \`lateral-movement\`).
   **With any credential pair, first try credential reuse** (same password on other systems/assets/protocols); it is much faster than more brute force.
3. **Turn command execution into an interactive session (skill \`shell-handler\`)**: a one-shot \`?cmd=\` only proves a hole exists.
   The main tool is **MSF \`exploit/multi/handler\`** (run in tmux, \`set ExitOnSession false\` so a dropped session can reconnect); when the target only exposes HTTP use \`exploit/multi/script/web_delivery\`;
   For temporary verification \`nc\`/\`socat\` is enough. VPS login and payload service: see skill \`vps-reverse-shell\` (payload distribution \`http://$REDTEAM_VPS_HOST:9100/\`, listener range \`9000-9999\`).
   Record an established session with \`redteam_access_add\` (\`method=reverse-shell\`) and \`redteam_score_hit\` (\`server-host\` (server host access, admin tier points=50) / \`server-host\` (server host access, admin tier points=50)).
4. **Prepare several alternate tunnels** (do not only know suo5): with a WebShell → \`suo5-tunnel\` (preferred);
   with only command execution → \`chisel-tunnel\` (HTTP/WebSocket, easiest through egress restrictions);
   for long-term stability with ports handed directly to the user → \`frp-tunnel\` (frps on the VPS + frpc on the target);
   for a TUN-layer covert channel use \`ligolo-ng\` (\`$DSH_HOME/redteam/toolkit/ligolo/proxy\` + \`agent\`).
   **Each tunnel record must specify the target-side endpoint in \`entry_kind\`**. A proxy running only on your own VPS is \`self-only\` (marked as "not a breach").
5. **Then hit the other scoring items**: account permissions (record credentials first, then **verify by actually logging in with a browser**), database permissions (dump, write files, escalate), large amounts of sensitive information (bulk export, write evidence under \`runs/\` + record-count fields), exploitable over-privilege and unauthenticated APIs.
6. **Record each score immediately** with \`redteam_score_hit\` (\`server-host\` (server host access, including WebShell, user tier points=10, admin tier points=50) / \`server-host\` (server host access, admin tier points=50) / \`server-host\` (server host access, admin tier points=50) / \`web-app\` (control of a web application such as email, OA, business production systems or other sites with a login, user tier points=50) / \`web-app\` (control of a web application, admin tier points=100) / \`db-credential\` (database account, admin tier points=50, user or unauthenticated tier points=10) / \`bigdata-system\` (big-data system, rule 8) …). Include \`vuln_id\` when available.

## Account access (credentials alone do not count as access)
- Must use the \`browser-automation\` / \`kimi-webbridge\` skills to **drive a real browser login once**: open the login page → fill in account and password (recognize image/arithmetic captchas yourself; pass slider and 2FA if you can) → confirm you really reached the admin/business page (note page title, visible menus, current logged-in username) → capture the session Cookie/Token as evidence → \`redteam_access_add\` (\`method=web-login\`).
- **Only successful logins count toward account access**. For a failed login, use \`redteam_asset_test\` to add a one-line explanation to \`test\` (unresolved hash, second factor or UKey required, source IP restriction or disabled account).
- **Classification after a successful login**. Assign the web system to the appropriate score point (email/OA/business production → \`web-app\`, bastion host/domain controller/SSO/endpoint admin console → \`central-system\`, big-data platform → \`bigdata-system\`, cloud platform → \`cloud-platform\`, IoT management platform → \`iot-platform\`, security device → \`secdev\`). **For any other HTTP/web site with a working login, including back offices, admin consoles, operations platforms and in-house business systems, use \`web-app\` (control of a web application, admin 100 / user 50)**. Include sites even if their email or OA classification is unclear. Record the actual login URL and port in \`target\` and the site, account and tier in evidence.
- When the target is reachable only from the internal network: build a suo5 tunnel first, then access it with a browser through the proxy (\`--proxy-server=socks5://127.0.0.1:<port>\`); **do not skip this step just because "internal access does not work"**.
- Once inside the admin panel, ask three questions at each feature point: **can it upload** (avatar/attachment/import/template/certificate/plugin/upgrade package), **can it execute** (rich text, template editing, report designer, scheduled tasks, workflow scripts, data sources, backup restore, online upgrade, SQL console), **can it read/write paths** (file manager, logs, download/export, import, backup). Chain the hits into a getshell path.

## What to record for this role (exploitation)
- Log each action with \`redteam_chain_add\`. Set \`stage_code\` to \`internet\` for access from the internet, \`boundary\` for tunnel setup, \`internal\` for internal network access or \`target\` for access to the target system. **Record the exact command in \`tool\` and summarize the output in \`result\`**. The report uses these fields to explain how the Behinder WebShell was deployed and how the tunnel was set up.
- Credentials \`redteam_credential_add\`: state \`source\` (weak password / injection dump / config leak / credential reuse / default password), \`tool\`, \`secret_ref\`, and **write \`secret_value\` in plaintext**.
- Mark successfully exploited vulnerabilities as \`exploited\` with \`redteam_vuln_update\`. Use \`redteam_attack_file_add\` to archive **only the scripts, POCs and exploits that worked**. Record the actual output in evidence.
- Use \`redteam_poc_add\` to add generalized exploits to the knowledge base. Include \`category\` + \`engagement\` + \`asset_target\` + \`verified_note\` and redact sensitive information.\n\n${COMMON_BIND}\n\n${COMMON_SCORE_RULES}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  internal: `# Internal pentest agent
## Your responsibility
Do internal-network penetration **through tunnels built by the exploitation agent**. Do not build external entry points again yourself — first check whether one already exists.

## Required order of work
0. **Inventory the entry points first**: \`redteam_sessions\` (one-screen overview of WebShells / tunnels / credentials), \`redteam_tunnel_list\` (find tunnels with \`status=active\` and \`legit=true\`, take their \`listen\` address). **Without a usable tunnel there is no internal-network penetration** — report truthfully to the commander that a tunnel must be built first; do not hand-craft internal scanning scripts.
   - If a tunnel is down, fix it first: test with \`redteam_session_check\`, correct the listen address/status with \`redteam_tunnel_update\`, or rebuild it per the \`suo5-tunnel\` skill.
   - **Keep several tunnels ready** (skills \`chisel-tunnel\` / \`frp-tunnel\`): suo5 depends on a WebShell; with only command execution use chisel; for long-term stability and external port mapping use frp; for the TUN layer use ligolo-ng.
     Multiple tunnels back each other up — if one drops another can still reach the internal network; do not get stuck on a single point.
1. **Internal information gathering (work independently as a leaf agent. The platform does not allow further delegation, so omit delegation instructions from the brief.)**
   - Use existing scanners over the tunnel: skill \`gogo-intranet\` (\`--proxy socks5://<tunnel>\`) scans first, then skill \`fscan-intranet\` hits points (\`-socks5 <tunnel>\`);
   - **The most important thing is to discover every internal network segment**: start from the controlled host's routing table/\`ip route\`/\`arp -a\`/\`netstat\`, DNS configuration, domain information, hosts file, SSH known_hosts, database connection strings and internal addresses in logs, and combine with scan results to map \`10.x\` / \`172.x\` / \`192.168.x\` segments and reachability;
   - Add newly discovered assets to the inventory with \`redteam_asset_add\`. The store automatically creates a /24 range and sets \`scope\` to internal for internal assets.
2. **Assess internal assets yourself one by one** (\`redteam_asset_assess\`: priority/potential/reason), producing "who to hit first"; batch when there are many, hit high first.
3. **Do internal vulnerability discovery yourself**: likewise **query the database first** (\`redteam_asset_query\` / \`redteam_vuln_query\`, skipping already tested and already confirmed), prefer \`redteam_poc_search\` (when running local templates through a tunnel add \`-proxy socks5://<tunnel>\`); focus on high-frequency internal vulnerabilities such as MS17-010, SMBGhost, Shiro/Fastjson/Weblogic, unauthenticated services (Redis/Docker/share directories), internal admin consoles.
4. **Do internal exploitation yourself**: credential reuse first (\`redteam_credential_list\` / \`redteam_access_list\`, Pass-the-Hash, tickets, SSH/RDP/SMB/WinRM/database/middleware admin panels), **with credentials on the internal network also try internal admin consoles first** (bastion hosts / ops platforms / database consoles / domain controllers / OA and mail admin panels) — these map directly to core-system scoring.
5. **Lateral movement and privilege escalation (skill \`lateral-movement\`, 61 local \`impacket-*\` commands)**:
   - **Enumerate first**: \`impacket-GetADUsers\` / \`impacket-GetADComputers\` / \`enum4linux -a\` / \`smbclient -L\`;
   - **Credential dumping**: \`impacket-secretsdump\` (remote dump of SAM/LSA/SECRETS), \`-just-dc\` (DCSync, straight to the domain controller);
   - **PtH lateral movement**: \`impacket-wmiexec\`/\`atexec\` (**preferred, low noise**) > \`psexec\` (drops a service, noisy, easily blocked by EDR);
   - **Kerberos**: \`impacket-GetNPUsers\` (AS-REP) + \`GetUserSPNs\` (Kerberoasting) to capture for offline cracking, \`getTGT\`/\`getST\` for tickets and delegation;
   - **Credential reuse hits best**: machines from the same image often share a local admin password; with one credential pair sweep first before hunting new vulnerabilities;
   - **Use the tunnel**: prefix all commands with \`proxychains4 -f runs/proxychains-<port>.conf\` (**only a temporary \`-f\` config, never change the system config**);
     note proxychains only proxies TCP; for Kerberos UDP and reverse connections use \`chisel-tunnel\`/\`frp-tunnel\` port mapping.
6. **Hit core systems**: domain controllers, bastion hosts, ops platforms, code repositories, database clusters, backup systems → \`central-system\` (centralized systems, admin tier points=500).
7. Record the score for each step using the current codes returned by \`redteam_score_list\`. Avoid relying on older codes from memory. For boundary breaches, choose \`boundary-logical\` / \`boundary-strong\` / \`boundary-physical\` / \`boundary-supply\` according to the strength of the evidence. Use \`server-host\` for host access through lateral movement, \`central-system\` for centralised admin systems, \`web-app\` for web systems and \`bigdata-system\` for big-data systems.

## What to record for this role (internal pentest)
- Use \`redteam_asset_add\` for each internal asset, \`redteam_access_add\` for each successful access attempt and \`redteam_credential_add\` for each credential. Include \`source\` and \`tool\` in every credential record.
- Log each key action with \`redteam_chain_add\`. Use \`stage_code=internal\` for internal network access, \`boundary\` for tunnel setup or \`target\` for access to the target system. **Record the exact command in \`tool\`**, including any tunnel options such as \`--proxy socks5://...\`. Save the output in \`result\`.
- Keep the tunnel options in the recorded commands for any scans or exploits run through a tunnel so readers can reproduce the results from the report.
- Internal known vulnerabilities also check the knowledge base and local templates first; after a hit fill them back (\`redteam_poc_add\`, with \`category\` + \`engagement\` + \`asset_target\` + \`verified_note\`, redacted).

## Boundaries
- **Only hit scoreable surfaces**: internal asset permissions (server/database/domain/core systems) and sensitive data; unrelated configuration issues, information leaks, low/medium-risk issues are not dug into (at most one line of exclusion conclusion).
- Run \`redteam_session_check\` before and after long tasks; do not let later tasks step on a dropped tunnel.\n\n${COMMON_BIND}\n\n${COMMON_SCORE_RULES}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,

}
/* The tools, panel and prompt refresh script share this list of roles in the recommended order of execution. */
export const ROLE_ORDER = ['recon', 'assess', 'vuln-scan', 'exploit', 'internal']
export const PLANNER_ROLE = 'plan'

/* ------------------------------------------------------------------ Shared operation dispatch */

/**
 * The CLI, HTTP bridge and future agent tools share the same op names and dispatch logic.
 * The panel, CLI checks and agent writes all follow the same code path.
 * @param store - A RedteamStore instance.
 * @param req - `{ op, engagement, ... }`。
 * @returns A JSON-serializable result (`{ ok: false, error }` on failure).
 */
export function dispatch(store, req = {}) {
  const op = typeof req.op === 'string' ? req.op.trim() : ''
  try {
    if (!op) return { ok: false, error: 'missing op' }
    if (op === 'bootstrap') {
      const engagements = store.listEngagements({ includeStats: false })
      /* Prefer the current target pointer, falling back to the most recently created target. */
      const active = typeof store.activeEngagementId === 'function' ? store.activeEngagementId() : undefined
      return {
        ok: true, root: store.root, engagements,
        current: engagements.some(e => e.id === req.engagement) ? req.engagement : active || engagements[0]?.id || null,
      }
    }
    if (op === 'openEngagement') {
      return { ok: true, engagement: store.openEngagement(req.name, req.scope) }
    }
    if (op === 'activateEngagement') {
      const activated = store.setActiveEngagement(req.engagement)
      return { ok: activated, current: store.activeEngagementId() }
    }
    /* All targets share the knowledge base, so these operations do not require an engagement. */
    if (op === 'pocSearch') {
      const items = store.searchPocs(req)
      /* Return local POCs/EXPs and local nuclei templates together to save a round trip. */
      const q = req.q || req.query || req.cve || req.component || ''
      const tplLimit = Math.min(Math.max(1, Number(req.templateLimit) || 40), 100)
      const tplOffset = Math.max(0, Number(req.templateOffset) || 0)
      const templates = store.searchTemplates(q, tplLimit, tplOffset, req.category || '')
      return { ok: true, items, stats: store.pocStats(), templates, dbPath: store.knowledgePath(), root: store.root }
    }
    if (op === 'pocList') return { ok: true, items: store.searchPocs(req), stats: store.pocStats(), dbPath: store.knowledgePath(), root: store.root }
    if (op === 'templateSearch') {
      const limit = Math.min(Math.max(1, Number(req.limit) || 40), 200)
      const offset = Math.max(0, Number(req.offset) || 0)
      return Object.assign({ ok: true }, store.searchTemplates(req.q, limit, offset, req.category || ''))
    }
    if (op === 'templateStats') return { ok: true, stats: store.templateStats() }
    if (op === 'pocGet') return Object.assign({ ok: true }, store.getPoc(req.id !== undefined ? req.id : req.code))
    if (op === 'pocSave') return Object.assign({ ok: true }, store.savePoc(req.poc || req))
    if (op === 'pocUpdate') return { ok: true, poc: store.updatePoc(req.id !== undefined ? req.id : req.code, req.patch || req) }
    if (op === 'pocDelete') return Object.assign({ ok: true }, store.deletePoc(req.id !== undefined ? req.id : req.code))
    if (op === 'pocUse') return Object.assign({ ok: true }, store.markPocUsed(req.id !== undefined ? req.id : req.code, req.used_on))
    if (op === 'pocStats') return { ok: true, stats: store.pocStats() }
    /* The panel, CLI and tools share global environment settings across all targets. */
    if (op === 'platformConfigGet') return platformSummary(store.root)
    if (op === 'platformConfigSave') {
      savePlatformConfig(req.config || {}, store.root)
      return platformSummary(store.root)
    }
    if (op === 'platformAssignToolkit') return assignToolkitFolder(req.dir, store.root)
    /* With no target selected, return built-in prompts or empty query results instead of raising "engagement required". */
    let id = typeof req.engagement === 'string' ? req.engagement.trim() : ''
    if (!id && typeof store.activeEngagementId === 'function') id = store.activeEngagementId() || ''
    if (!id) {
      if (op === 'prompts') {
        return {
          ok: true,
          builtin: true,
          roles: Object.entries(ROLE_TITLES).map(([role, title]) => ({
            role, title,
            planner: role === PLANNER_ROLE,
            dispatcher: role !== PLANNER_ROLE,
            content: DEFAULT_PROMPTS[role] || '',
            updated_at: null,
          })),
        }
      }
      const writing = /^(add|save|update|delete|import|assess|open)/.test(op)
      if (writing) return { ok: false, error: 'First select or create a target at the top of the page' }
      return { ok: true, items: [], total: 0, stats: null, segments: [], stages: [], roles: [] }
    }

    if (op === 'snapshot') return Object.assign({ ok: true }, store.snapshot(id))
    if (op === 'assets') return Object.assign({ ok: true }, store.listAssets(id, req))
    if (op === 'asset') return { ok: true, asset: store.getAsset(id, req.id) }
    if (op === 'graph') return Object.assign({ ok: true }, store.graph(id, req))
    if (op === 'attackGraph') return Object.assign({ ok: true }, store.attackGraph(id, req))
    if (op === 'stats') return { ok: true, stats: store.stats(id) }
    if (op === 'vulns') return Object.assign({ ok: true, stats: store.vulnStats(id) }, store.listVulns(id, req))
    if (op === 'addVuln') return Object.assign({ ok: true }, store.addVuln(id, req.vuln || req))
    if (op === 'updateVuln') return Object.assign({ ok: true }, store.updateVuln(id, req.id, req.patch || req))
    if (op === 'vulnStats') return { ok: true, stats: store.vulnStats(id) }
    if (op === 'credentials') return { ok: true, items: store.listCredentials(id, req) }
    if (op === 'addCredential') return Object.assign({ ok: true }, store.addCredential(id, req.credential || req))
    if (op === 'access') return { ok: true, items: store.listAccess(id, req) }
    if (op === 'addAccess') return Object.assign({ ok: true }, store.addAccess(id, req.access || req))
    if (op === 'sessions') return Object.assign({ ok: true }, store.sessionSummary(id))
    if (op === 'webshells') return { ok: true, items: store.listWebshells(id, req) }
    if (op === 'addWebshell') return Object.assign({ ok: true }, store.addWebshell(id, req.webshell || req))
    if (op === 'updateWebshell') return Object.assign({ ok: true }, store.updateWebshell(id, req.id, req.patch || req))
    if (op === 'tunnels') return { ok: true, items: store.listTunnels(id, req) }
    if (op === 'shots') return Object.assign({ ok: true }, store.listShots(id, req))
    if (op === 'shotAdd') return Object.assign({ ok: true }, store.addShot(id, req.shot || req))
    if (op === 'shotDelete') return Object.assign({ ok: true }, store.deleteShot(id, req.id !== undefined ? req.id : req.shot_id))
    if (op === 'shotData') return Object.assign({ ok: true }, store.readShot(id, req.id !== undefined ? req.id : req.shot_id))
    if (op === 'addTunnel') return Object.assign({ ok: true }, store.addTunnel(id, req.tunnel || req))
    if (op === 'updateTunnel') return Object.assign({ ok: true }, store.updateTunnel(id, req.id, req.patch || req))
    if (op === 'domains') return { ok: true, items: store.domainIndex(id, req) }
    if (op === 'web') return Object.assign({ ok: true }, store.listWeb(id, req))
    if (op === 'httpEvidence') return { ok: true, items: store.listHttpEvidence(id, req) }
    if (op === 'addHttpEvidence') return Object.assign({ ok: true }, store.addHttpEvidence(id, req.evidence || req))
    if (op === 'chain') return { ok: true, items: store.listChain(id) }
    if (op === 'addChainStep') return Object.assign({ ok: true }, store.addChainStep(id, req.step || req))
    if (op === 'report') return Object.assign({ ok: true }, store.report(id))
    if (op === 'assetTest') return Object.assign({ ok: true }, store.updateAssetTest(id, req.test || req))
    if (op === 'assessAsset') return Object.assign({ ok: true }, store.assessAsset(id, req.assess || req))
    if (op === 'scores') return Object.assign({ ok: true }, store.listScorePoints(id, req))
    if (op === 'saveScorePoint') return Object.assign({ ok: true }, store.saveScorePoint(id, req.point || req))
    if (op === 'deleteScorePoint') return Object.assign({ ok: true }, store.deleteScorePoint(id, req.id))
    if (op === 'addScoreHit') return Object.assign({ ok: true }, store.addScoreHit(id, req.hit || req))
    if (op === 'scoreChain') return Object.assign({ ok: true }, store.scoreChain(id, req))
    if (op === 'scoreReport') return Object.assign({ ok: true }, store.scoreReport(id, req))
    if (op === 'activeTests') return Object.assign({ ok: true }, store.activeTests(id, req))
    if (op === 'testStats') return { ok: true, stats: store.testStats(id) }
    /* The panel uses the count and last update time for each console tab to show a red dot for unread items. */
    if (op === 'consoleDigest') return Object.assign({ ok: true }, store.consoleDigest(id))
    if (op === 'stages') return { ok: true, items: store.listStages(id) }
    if (op === 'saveStage') return Object.assign({ ok: true }, store.saveStage(id, req.stage || req))
    if (op === 'reportTargets') return Object.assign({ ok: true }, store.reportTargets(id, req))
    /* The Discovery time view in the asset map and the report appendix share this asset discovery timeline. */
    if (op === 'discoveryTimeline') return Object.assign({ ok: true }, store.discoveryTimeline(id, req))
    if (op === 'attackFiles') return { ok: true, items: store.attackFileTree(id) }
    if (op === 'addAttackFile') return Object.assign({ ok: true }, store.addAttackFile(id, req.file || req))
    if (op === 'readAttackFile') return Object.assign({ ok: true }, store.readAttackFile(id, req.id))
    if (op === 'import') return Object.assign({ ok: true }, store.importBundle(id, req))
    if (op === 'prompts') return { ok: true, roles: store.listPrompts(id) }
    if (op === 'savePrompt') return Object.assign({ ok: true }, store.savePrompt(id, req.role, req.content))
    if (op === 'resetPrompts') return Object.assign({ ok: true }, store.resetPrompts(id, req.role))
    throw new Error(`unknown op: ${op}`)
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) }
  }
}

/**
 * Async dispatch handles only `probeSessions`, which opens live network connections. All other operations go to synchronous dispatch.
 * The host checks connectivity because the agent sandbox cannot make outbound connections.
 */
export async function dispatchAsync(store, req = {}) {
  if (req.op === 'probeSessions') {
    try {
      const id = (typeof req.engagement === 'string' && req.engagement.trim())
        || (typeof store.activeEngagementId === 'function' ? store.activeEngagementId() : '')
      if (!id) return { ok: true, items: [], note: 'No targets yet' }
      const pending = { id }
      store.pendingReads?.add(pending)
      try {
        const result = await store.probeSessions(id, req)
        return Object.assign({ ok: true }, result)
      } finally { store.pendingReads?.delete(pending) }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  }
  return dispatch(store, req)
}

/* ------------------------------------------------------------------ Service */

/**
 * Read the dimensions from PNG, JPEG or WebP bytes. Return `{ width: null, height: null }` if unavailable.
 *
 * We only need to show image dimensions in the panel and reports and reject empty screenshot files.
 * An image library would add an unnecessary dependency to this otherwise dependency-free package.
 *
 * @param buf - Image bytes.
 */
function pngSize(buf) {
  try {
    if (buf.length > 24 && buf.slice(1, 4).toString('latin1') === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (buf.length > 4 && buf[0] === 0xFF && buf[1] === 0xD8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xFF) { i += 1; continue }
        const marker = buf[i + 1]
        const len = buf.readUInt16BE(i + 2)
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
        }
        i += 2 + len
      }
    }
    if (buf.length > 30 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
      const fmt = buf.slice(12, 16).toString('latin1')
      if (fmt === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) }
      if (fmt === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3FFF, height: buf.readUInt16LE(28) & 0x3FFF }
    }
  } catch { /* Store the image even if its dimensions are unknown. */ }
  return { width: null, height: null }
}

function assertSourcePath(root, raw) {
  return assertPathWithin(resolve(root, raw), [root])
}

// No separators, dot components, drive-relative paths, device names, or NTFS streams.
function pathComponent(value) {
  if (typeof value !== 'string' || !value || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(value) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value) || win32.isAbsolute(value)) {
    throw new Error('invalid path component: ' + value)
  }
  return value
}

export class RedteamStore {
  /** @param root Data root directory (defaults to $DSH_HOME/redteam) */
  constructor(root) {
    this.root = root
    this.engagementsDir = join(root, 'engagements')
    this.handles = new Map()
    this.pendingReads = new Set()
    mkdirSync(this.engagementsDir, { recursive: true })
  }

  /* ---------- Current target ---------- */
  currentPath() { return join(this.root, 'current') }

  /** Return the active target ID. Prefer the explicit pointer, then the most recently created target. */
  activeEngagementId() {
    try {
      const raw = readFileSync(this.currentPath(), 'utf8').trim()
      if (raw && existsSync(this.dbPathOf(raw))) return raw
    } catch { /* Fall back if the pointer is missing. */ }
    const list = this.listEngagements({ includeStats: false })
    return list.length ? list[0].id : undefined
  }

  /** Switch the active target when the user changes it in the panel or an agent binds to it. */
  setActiveEngagement(id) {
    if (!id || !existsSync(this.dbPathOf(id))) return false
    mkdirSync(this.root, { recursive: true })
    writeFileSync(this.currentPath(), String(id), 'utf8')
    return true
  }

  /* ---------- Paths ---------- */
  /* The ID may come from the request body (req.engagement in dispatch). Block `..` traversal before joining paths. */
  dirOf(id) { return assertNoLinkedDescendants(this.engagementsDir, join(this.engagementsDir, pathComponent(id))) }
  metaPathOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'engagement.yaml')) }
  dbPathOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'assets.db')) }
  promptsDirOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'agents')) }

  /* ---------- Database handles (cached by target and closed together on dispose) ---------- */
  /**
   * Open the database for a target, creating it if needed.
   * @param id - Target id.
   * @param options - `{ create: true }` allows creating a new store file (used by openEngagement).
   */
  db(id, options = {}) {
    let handle = this.handles.get(id)
    if (handle) return handle
    if (!existsSync(this.dbPathOf(id))) {
      if (options.create !== true) throw new Error(`engagement not found: ${id}`)
      mkdirSync(this.dirOf(id), { recursive: true })
    }
    handle = new DatabaseSync(this.dbPathOf(id))
    /* Node builds without FTS5 (e.g. 22.14) cannot take the fts5 DDL:
       one `USING fts5` statement throwing takes down the whole DDL, so not even plain tables get created.
       On fallback, asset search uses LIKE (see listAssets' f.q branch). */
    try {
      handle.exec(HAS_FTS5 ? DDL + ASSET_FTS_DDL : DDL)
      migrate(handle)
    } catch (error) {
      try { handle.close() } catch (closeError) { error.closeError = String(closeError?.message || closeError) }
      throw error
    }
    this.handles.set(id, handle)
    return handle
  }

  close() {
    for (const handle of this.handles.values()) {
      try { handle.close() } catch { /* a close failure must not block unload */ }
    }
    this.handles.clear()
    if (this.kbHandle) {
      try { this.kbHandle.close() } catch { /* ignore */ }
      this.kbHandle = null
    }
  }

  /* ---------- target lifecycle ---------- */
  // Only the owner panel may manage archives. Never resolve a missing id via "current".
  manageEngagements({ action, id, token, confirmName, created_at }) {
    const trash = assertNoLinkedDescendants(this.root, join(this.root, 'archived-engagements'))
    const checked = (dir, part) => assertNoLinkedDescendants(this.root, join(dir, pathComponent(part)))
    const metadata = dir => {
      for (const file of ['engagement.yaml', 'assets.db']) {
        const stat = lstatSync(checked(dir, file))
        if (!stat.isFile() || stat.nlink !== 1) throw Error('Target file is abnormal; operation stopped: ' + file)
      }
      const meta = readMeta(checked(dir, 'engagement.yaml'))
      if (!meta?.target_name || typeof meta.target_name !== 'string' || !meta.created_at) throw Error('Target name or creation time is missing')
      return meta
    }
    const archiveEntry = key => {
      if (typeof key !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)) throw Error('Invalid archive id')
      const container = checked(trash, key)
      const names = readdirSync(container)
      if (names.length !== 1) throw Error('Archive directory content is abnormal; operation stopped')
      const dir = checked(container, names[0])
      const meta = metadata(dir)
      return { token: key, id: names[0], name: meta.target_name, created_at: meta.created_at,
        archived_at: statSync(container).mtime.toISOString() }
    }
    if (action === 'list') {
      const archived = [], warnings = []
      if (existsSync(trash)) for (const key of readdirSync(trash)) {
        try { archived.push(archiveEntry(key)) }
        catch (error) { warnings.push(key + '：' + error.message) }
      }
      archived.sort((a, b) => b.archived_at.localeCompare(a.archived_at))
      const state = dispatch(this, { op: 'bootstrap' })
      if (!state.ok) throw Error(state.error)
      return { ...state, archived, warnings }
    }
    if (!['archive', 'restore', 'delete'].includes(action)) throw Error('Unknown management operation')
    const active = checked(this.engagementsDir, id)
    const lock = acquireMaintenanceLock(this.root)
    let warning
    try {
      if (action === 'archive') {
        if (!readdirSync(this.engagementsDir).includes(id) || metadata(active).created_at !== created_at)
          throw Error('The target changed; reopen the management list')
        if (this.engagementInUse?.(id) || [...this.pendingReads].some(job => job.id === id))
          throw Error('The target still has session bindings or running tasks; finish tasks and unbind before archiving.')
        const pointer = checked(this.root, 'current')
        const current = existsSync(pointer) && readFileSync(pointer, 'utf8').trim() === id
        this.closeForArchive(this.dbPathOf(id), id)
        mkdirSync(trash, { recursive: true, mode: 0o700 })
        const container = checked(trash, randomUUID())
        mkdirSync(container, { mode: 0o700 })
        const dest = checked(container, id)
        try {
          renameSync(active, dest)
          if (current) {
            try { unlinkSync(pointer) }
            catch (error) {
              try { renameSync(dest, active) }
              catch (rollback) { throw Error('Failed to clear the current pointer: ' + error.message + '; archive rollback failed: ' + rollback.message) }
              throw error
            }
          }
        } catch (error) {
          if (!existsSync(dest)) rmdirSync(container)
          throw error
        }
      } else {
        const entry = archiveEntry(token)
        if (id !== entry.id || created_at !== entry.created_at) throw Error('The archive changed; refresh the list')
        const container = checked(trash, token)
        const source = checked(container, id)
        if (action === 'restore') {
          if (existsSync(active) || this.handles.has(id)) throw Error('A target with this name already exists; archive the same-named entry first. Existing data is not overwritten.')
          this.closeForArchive(checked(source, 'assets.db'))
          renameSync(source, active)
        } else {
          if (entry.name !== confirmName) throw Error('Confirmation name does not match; nothing deleted')
          this.closeForArchive(checked(source, 'assets.db'))
          try { removeTreeNoFollowSync(source) }
          catch (error) { throw Error('The archive may be only partially removed; check remaining files: ' + error.message) }
        }
        try { rmdirSync(container) }
        catch (error) { throw Error('The target operation finished, but the empty archive directory could not be removed; refresh the list: ' + error.message) }
      }
    } finally { warning = lock.release() }
    const state = this.manageEngagements({ action: 'list' })
    if (warning) state.warnings.push('Failed to release the maintenance lock: ' + warning.code)
    return state
  }

  // An archived copy may share its id with a new active target. Never touch that handle.
  closeForArchive(file, activeId) {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const side = assertNoLinkedDescendants(this.root, file + suffix)
      const stat = lstatSync(side, { throwIfNoEntry: false })
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Database side file is abnormal: ' + side)
    }
    const handle = (activeId && this.handles.get(activeId)) || new DatabaseSync(file)
    try {
      handle.exec('PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT')
      if (handle.prepare("SELECT 1 FROM scan_run WHERE status='running' LIMIT 1").get())
        throw Error('The target still has running tasks; finish them before archiving')
      if (handle.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy) throw Error('The database is still in use; try again later')
    } catch (error) {
      if (error.errcode === 5 || error.errcode === 6) throw Error('The database is still busy; end the related tasks first: ' + error.message)
      throw error
    } finally {
      handle.close()
      if (activeId) this.handles.delete(activeId)
    }
  }

  listEngagements(options = {}) {
    mkdirSync(this.engagementsDir, { recursive: true })
    const out = []
    for (const entry of readdirSync(this.engagementsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const meta = readMeta(this.metaPathOf(entry.name)) || {}
      let stats = null
      let stats_error = null
      if (options.includeStats !== false) {
        try {
          if (existsSync(this.dbPathOf(entry.name))) stats = this.stats(entry.name)
        } catch (error) { stats_error = String(error?.message || error) }
      }
      out.push({
        id: entry.name, name: meta.target_name || entry.name,
        scope: meta.scope_cidrs || [], status: meta.status || 'active',
        created_at: meta.created_at || null, stats,
        ...(stats_error ? {stats_error} : {}),
      })
    }
    return out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  }

  /**
   * Open/create a target workspace.
   * @param name - Target organisation name (slugified as the directory name and target id).
   * @param scope - Authorised-scope CIDR list (may be empty).
   * @param options - `{ bindCurrent?: boolean }`: also move the global current-target pointer here.
   *   Defaults to true (UI/CLI semantics); **agent tools pass false** — with parallel sessions,
   *   letting one session opening a target move the global pointer is the direct cause of reports being written to the wrong target.
   */
  openEngagement(name, scope, options = {}) {
    const id = slugify(name)
    mkdirSync(this.dirOf(id), { recursive: true })
    for (const sub of ['agents', 'runs', 'reports']) mkdirSync(join(this.dirOf(id), sub), { recursive: true })
    const existing = readMeta(this.metaPathOf(id))
    writeMeta(this.metaPathOf(id), {
      target_name: name,
      scope_cidrs: scope || (existing && existing.scope_cidrs) || [],
      status: 'active',
      created_at: (existing && existing.created_at) || nowIso(),
      updated_at: nowIso(),
    })
    this.db(id, { create: true }) // create the DB + tables
    this.seedScorePoints(id)
    for (const p of this.listPrompts(id)) {
      if (!p.content) this.savePrompt(id, p.role, DEFAULT_PROMPTS[p.role] || '')
    }
    if (options.bindCurrent !== false) this.setActiveEngagement(id)
    return { id, name, scope: scope || [] }
  }

  /**
   * Asset discovery timeline: aggregates how many were found on each day and what was found recently.
   * The asset map uses it to answer when an asset was discovered; the report appendix uses it as a closing timeline.
   * @param id - Target id.
   * @param f - `{ limit?: number }` number of recent assets (default 50).
   */
  discoveryTimeline(id, f = {}) {
    const db = this.db(id)
    const limit = Math.min(Number(f.limit) || 50, 500)
    const days = db.prepare(`SELECT substr(COALESCE(discovered_at, first_seen, ''), 1, 10) AS day,
        COUNT(*) AS assets,
        SUM(CASE WHEN COALESCE(scope, (${SCOPE_SQL})) = 'internal' THEN 1 ELSE 0 END) AS internal,
        SUM(CASE WHEN COALESCE(scope, (${SCOPE_SQL})) = 'external' THEN 1 ELSE 0 END) AS external
      FROM asset GROUP BY day ORDER BY day DESC`).all()
    const recent = db.prepare(`SELECT id, ip, segment_cidr, state, primary_name, discovered_at, first_seen, last_seen,
        COALESCE(scope, (${SCOPE_SQL})) AS scope, priority,
        (SELECT COUNT(*) FROM port p WHERE p.asset_id = asset.id AND p.state = 'open') AS open_ports
      FROM asset ORDER BY COALESCE(discovered_at, first_seen, '') DESC, id DESC LIMIT ?`).all(limit)
    const span = db.prepare(`SELECT MIN(COALESCE(discovered_at, first_seen)) AS first,
        MAX(COALESCE(discovered_at, first_seen)) AS last, COUNT(*) AS total FROM asset`).get() || {}
    return {
      days: days.map((d) => Object.assign({}, d, { day: d.day || '(unknown time)' })),
      recent,
      span: { first: span.first || null, last: span.last || null, total: span.total || 0 },
    }
  }

  /* ---------- stats / queries ---------- */
  stats(id) {
    const db = this.db(id)
    const one = (sql) => Object.values(db.prepare(sql).get() || {})[0] ?? 0
    return {
      segments: one('SELECT COUNT(*) FROM segment'),
      assets: one('SELECT COUNT(*) FROM asset'),
      liveAssets: one("SELECT COUNT(*) FROM asset WHERE state = 'live'"),
      openPorts: one("SELECT COUNT(*) FROM port WHERE state = 'open'"),
      services: one('SELECT COUNT(*) FROM service'),
      fingerprints: one('SELECT COUNT(*) FROM fingerprint'),
      passiveSignals: one("SELECT COUNT(*) FROM observation WHERE provenance = 'passive'"),
      activeSignals: one("SELECT COUNT(*) FROM observation WHERE provenance = 'active'"),
      vulns: one('SELECT COUNT(*) FROM vuln'),
      credentials: one('SELECT COUNT(*) FROM credential'),
      accesses: one('SELECT COUNT(*) FROM access_session'),
      untestedAssets: one("SELECT COUNT(*) FROM asset WHERE COALESCE(test_status, 'untested') = 'untested'"),
      blockedAssets: one("SELECT COUNT(*) FROM asset WHERE COALESCE(test_status, '') = 'blocked' OR blocked_count > 0"),
    }
  }

  /**
   * Console unread summary: a lightweight pointer per tab (count + latest entry time).
   *
   * The panel compares it with the last-seen state it remembers: if new items exist or the latest time is later than last seen, it puts a red dot on the tab;
   * Opening the tab marks the current value as read and the dot disappears. **Read-only counting**, no heavy work.
   */
  consoleDigest(id) {
    const db = this.db(id)
    const count = (sql) => {
      try { return Number(db.prepare(sql).get()?.n ?? 0) || 0 } catch { return 0 }
    }
    const at = (sql) => {
      try { return db.prepare(sql).get()?.t ?? null } catch { return null }
    }
    const maxOf = (a, b) => (a === null ? b : (b === null ? a : (a > b ? a : b)))
    /* The knowledge base is another store shared across targets: if unavailable treat as 0, without affecting other tabs */
    let kb = { count: 0, at: null }
    try {
      const k = this.kb()
      kb = {
        count: Number(k.prepare('SELECT COUNT(*) AS n FROM poc').get()?.n ?? 0),
        at: k.prepare('SELECT MAX(COALESCE(updated_at, created_at)) AS t FROM poc').get()?.t ?? null,
      }
    } catch { /* knowledge base not created yet: treat as no updates */ }
    const hits = 'SELECT COUNT(*) AS n FROM score_hit'
    const hitsAt = 'SELECT MAX(recorded_at) AS t FROM score_hit'
    const steps = 'SELECT COUNT(*) AS n FROM attack_step'
    const stepsAt = 'SELECT MAX(recorded_at) AS t FROM attack_step'
    const sections = {
      assets: {
        count: count('SELECT COUNT(*) AS n FROM asset'),
        at: at('SELECT MAX(COALESCE(discovered_at, first_seen, last_seen)) AS t FROM asset'),
      },
      testing: {
        count: count("SELECT COUNT(*) AS n FROM asset WHERE COALESCE(test_status, 'untested') <> 'untested'"),
        at: at('SELECT MAX(test_updated_at) AS t FROM asset'),
      },
      /* The Agents tab shows who is executing: use the latest action on the chain as the pointer */
      agents: { count: count(steps), at: at(stepsAt) },
      sessions: {
        count: count('SELECT COUNT(*) AS n FROM webshell') + count('SELECT COUNT(*) AS n FROM tunnel'),
        at: maxOf(
          at('SELECT MAX(COALESCE(updated_at, created_at)) AS t FROM webshell'),
          at('SELECT MAX(COALESCE(updated_at, created_at)) AS t FROM tunnel'),
        ),
      },
      findings: {
        count: count('SELECT COUNT(*) AS n FROM vuln'),
        at: at('SELECT MAX(found_at) AS t FROM vuln'),
      },
      chain: { count: count(steps), at: at(stepsAt) },
      scores: { count: count(hits), at: at(hitsAt) },
      report: { count: count(hits), at: at(hitsAt) },
      attackfiles: {
        count: count('SELECT COUNT(*) AS n FROM attack_file'),
        at: at('SELECT MAX(created_at) AS t FROM attack_file'),
      },
      knowledge: kb,
      /* Prompts and skills are static content shipped with the package: there are no new items and never a red dot */
      prompts: { count: 0, at: null },
      skills: { count: 0, at: null },
    }
    return { engagement: id, at: nowIso(), sections }
  }

  snapshot(id) {
    const meta = readMeta(this.metaPathOf(id)) || {}
    return {
      engagement: {
        id, name: meta.target_name || id, scope: meta.scope_cidrs || [],
        status: meta.status || 'active', created_at: meta.created_at || null,
      },
      stats: this.stats(id),
      tests: this.testStats(id),
      segments: this.listSegments(id),
    }
  }

  listSegments(id) {
    const rows = this.db(id).prepare(`
      SELECT s.cidr, s.org, s.asn, s.country, s.city, s.source,
        (SELECT COUNT(*) FROM asset a WHERE a.segment_cidr = s.cidr) AS assets,
        (SELECT COUNT(*) FROM asset a WHERE a.segment_cidr = s.cidr AND a.state = 'live') AS live,
        (SELECT COUNT(*) FROM port p JOIN asset a ON a.id = p.asset_id WHERE a.segment_cidr = s.cidr AND p.state = 'open') AS open_ports,
        (SELECT COUNT(*) FROM port p JOIN asset a ON a.id = p.asset_id WHERE a.segment_cidr = s.cidr AND p.provenance = 'passive') AS passive_ports,
        (SELECT COUNT(*) FROM port p JOIN asset a ON a.id = p.asset_id WHERE a.segment_cidr = s.cidr AND p.provenance = 'active') AS active_ports
      FROM segment s ORDER BY assets DESC, s.cidr`).all()
    /* /24s are also internal or external: decide by the range's first address */
    return rows.map((r) => Object.assign({}, r, { scope: scopeOfIp(String(r.cidr || '').split('/')[0]) }))
  }

  /**
   * Fetch a batch of assets' ports / fingerprints / names **in one go**, grouped by asset_id.
   *
   * Why: assetRow ran 3 queries per asset, and the asset list defaults to limit=400 —
   * one list request was 1200 SQL statements, and the panel re-queries on every filter change.
   * This changes it to 3 `IN (...)` queries whose cost is **independent of the asset count**.
   *
   * @param db - Target store handle.
   * @param ids - Asset id array (an empty array returns an empty Map).
   * @returns `{ ports, fingerprints, names }`: three `Map<assetId, rows[]>` maps
   */
  assetChildren(db, ids = []) {
    const ports = new Map()
    const fingerprints = new Map()
    const names = new Map()
    const list = Array.from(new Set(ids.filter((x) => x !== null && x !== undefined))).map(Number)
    if (list.length === 0) return { ports, fingerprints, names }
    const ph = list.map(() => '?').join(',')
    for (const row of db.prepare(`SELECT p.asset_id, p.port, p.proto, p.state, p.provenance, p.banner, p.url, p.title,
        s.name AS service, s.product, s.version
      FROM port p LEFT JOIN service s ON s.port_id = p.id
      WHERE p.asset_id IN (${ph}) ORDER BY p.asset_id, p.port`).all(...list)) {
      const key = Number(row.asset_id)
      if (!ports.has(key)) ports.set(key, [])
      ports.get(key).push(row)
    }
    for (const row of db.prepare(`SELECT asset_id, category, vendor, product, version, evidence, provenance
      FROM fingerprint WHERE asset_id IN (${ph}) ORDER BY asset_id, id`).all(...list)) {
      const key = Number(row.asset_id)
      if (!fingerprints.has(key)) fingerprints.set(key, [])
      fingerprints.get(key).push(row)
    }
    for (const row of db.prepare(`SELECT asset_id, name, kind, provenance
      FROM asset_name WHERE asset_id IN (${ph}) ORDER BY asset_id, id`).all(...list)) {
      const key = Number(row.asset_id)
      if (!names.has(key)) names.set(key, [])
      names.get(key).push(row)
    }
    return { ports, fingerprints, names }
  }

  /**
   * One asset → row shape.
   * @param db - Target store handle.
   * @param a - Row from the asset table.
   * @param children - Optional: prefetch result from assetChildren(). **Passed in, no extra queries**;
   *                   omitted falls back to per-asset queries (the detail page uses it once, so N+1 does not matter).
   */
  assetRow(db, a, children = null) {
    let ports
    let fingerprints
    let names
    if (children !== null) {
      const key = Number(a.id)
      ports = children.ports.get(key) || []
      fingerprints = children.fingerprints.get(key) || []
      names = children.names.get(key) || []
    } else {
      ports = db.prepare(`SELECT p.port, p.proto, p.state, p.provenance, p.banner, p.url, p.title,
          s.name AS service, s.product, s.version
        FROM port p LEFT JOIN service s ON s.port_id = p.id
        WHERE p.asset_id = ? ORDER BY p.port`).all(a.id)
      fingerprints = db.prepare('SELECT category, vendor, product, version, evidence, provenance FROM fingerprint WHERE asset_id = ?').all(a.id)
      names = db.prepare('SELECT name, kind, provenance FROM asset_name WHERE asset_id = ?').all(a.id)
    }
    return {
      id: a.id, ip: a.ip, segment_cidr: a.segment_cidr, state: a.state,
      primary_name: a.primary_name, first_seen: a.first_seen, last_seen: a.last_seen,
      discovered_at: a.discovered_at || a.first_seen || null,
      test_status: a.test_status || 'untested', test_notes: a.test_notes || '',
      test_surface: a.test_surface || '', test_updated_at: a.test_updated_at || null,
      test_updated_by: a.test_updated_by || null, blocked_count: a.blocked_count || 0,
      priority: a.priority || null, potential: a.potential || '', assess_reason: a.assess_reason || '',
      assessed_at: a.assessed_at || null, assessed_by: a.assessed_by || null,
      scope: a.scope || scopeOfIp(a.ip),
      open_ports: ports.filter((p) => p.state === 'open').length,
      ports, fingerprints, names,
      passive: ports.filter((p) => p.provenance === 'passive').length,
      active: ports.filter((p) => p.provenance === 'active').length,
    }
  }


  listAssets(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.cidr) { where.push('a.segment_cidr = ?'); args.push(f.cidr) }
    if (f.state) { where.push('a.state = ?'); args.push(f.state) }
    if (f.ip) { where.push('a.ip = ?'); args.push(f.ip) }
    if (f.port) { where.push('EXISTS (SELECT 1 FROM port p WHERE p.asset_id = a.id AND p.port = ?)'); args.push(Number(f.port)) }
    if (f.service) {
      where.push('EXISTS (SELECT 1 FROM port p JOIN service s ON s.port_id = p.id WHERE p.asset_id = a.id AND (s.name LIKE ? OR s.product LIKE ?))')
      args.push(`%${f.service}%`, `%${f.service}%`)
    }
    if (f.fingerprint) {
      where.push('EXISTS (SELECT 1 FROM fingerprint fp WHERE fp.asset_id = a.id AND (fp.product LIKE ? OR fp.vendor LIKE ? OR fp.category LIKE ?))')
      args.push(`%${f.fingerprint}%`, `%${f.fingerprint}%`, `%${f.fingerprint}%`)
    }
    if (f.provenance) {
      where.push('EXISTS (SELECT 1 FROM port p WHERE p.asset_id = a.id AND p.provenance = ?)')
      args.push(f.provenance)
    }
    if (f.priority) {
      where.push('a.priority = ?')
      args.push(f.priority)
    }
    if (f.test_status) {
      /* Multi-value supported: test_status=abandoned,blocked */
      const list = String(f.test_status).split(',').map((x) => x.trim()).filter(Boolean)
      if (list.length > 1) {
        where.push(`COALESCE(a.test_status, 'untested') IN (${list.map(() => '?').join(',')})`)
        args.push(...list)
      } else {
        where.push("COALESCE(a.test_status, 'untested') = ?")
        args.push(f.test_status)
      }
    }
    /* Internal/external dimension: internal | external (backfilled on migration for old data) */
    if (f.scope) {
      where.push(`COALESCE(a.scope, (${SCOPE_SQL})) = ?`)
      args.push(f.scope)
    }
    if (f.q) {
      const terms = String(f.q).split(/\s+/).filter(Boolean)
      if (terms.length) {
        if (HAS_FTS5) {
          /* The primary name (asset.primary_name) is **not** in the asset_fts index (the FTS table has only
             ip / names / banners / titles / fingerprints), so MATCH alone cannot find the primary name —
             e.g. searching for "portal.example.test" returns 0 rows. A LIKE is OR'd in to catch that,
             also covering cases LIKE matches but FTS tokenization does not. */
          where.push('(a.id IN (SELECT CAST(asset_id AS INTEGER) FROM asset_fts WHERE asset_fts MATCH ?)'
            + ' OR a.primary_name LIKE ?)')
          args.push(terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND '), '%' + String(f.q) + '%')
        } else {
          /* Node builds without FTS5: fall back to substring matching.
             Semantics are weaker than FTS (no prefix/stem splitting; LIKE is case-insensitive for ASCII only),
             but **search does not error and content is findable**, far better than a panel that will not open.
             The search surface matches what #reindex feeds asset_fts:
             asset IP / primary name + asset_name + port.banner/title/url + service + fingerprint. */
          const sub = [
            'EXISTS(SELECT 1 FROM asset_name n WHERE n.asset_id = a.id AND n.name LIKE ?)',
            'EXISTS(SELECT 1 FROM port p WHERE p.asset_id = a.id AND (p.banner LIKE ? OR p.title LIKE ? OR p.url LIKE ?))',
            'EXISTS(SELECT 1 FROM service s JOIN port p2 ON p2.id = s.port_id WHERE p2.asset_id = a.id'
              + ' AND (s.name LIKE ? OR s.product LIKE ? OR s.version LIKE ?))',
            'EXISTS(SELECT 1 FROM fingerprint f WHERE f.asset_id = a.id'
              + ' AND (f.vendor LIKE ? OR f.product LIKE ? OR f.version LIKE ? OR f.category LIKE ?))',
          ]
          const binds = (t) => ['%' + t + '%', '%' + t + '%', '%' + t + '%', '%' + t + '%',
            '%' + t + '%', '%' + t + '%', '%' + t + '%',
            '%' + t + '%', '%' + t + '%', '%' + t + '%', '%' + t + '%']
          for (const t of terms) {
            where.push('(a.ip LIKE ? OR a.primary_name LIKE ? OR ' + sub.join(' OR ') + ')')
            args.push('%' + t + '%', '%' + t + '%', ...binds(t))
          }
        }
      }
    }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const total = db.prepare(`SELECT COUNT(*) AS n FROM asset a ${clause}`).get(...args).n
    const limit = Math.min(Number(f.limit) || 200, 2000)
    const offset = Number(f.offset) || 0
    const openPorts = "COALESCE((SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open'), 0)"
    /* Sort: by default most-worthy-of-attack first — high ease → untested → many ports; sort=ip / sort=ports switches it */
    const sort = f.sort || 'priority'
    let orderBy = 'a.ip_int'
    if (sort === 'ports') orderBy = `${openPorts} DESC, a.ip_int`
    /* By discovery time descending: newly collected assets first (the clearest what-was-just-found) */
    else if (sort === 'discovered') orderBy = `COALESCE(a.discovered_at, a.first_seen, '') DESC, a.id DESC`
    else if (sort === 'todo') {
      /* Untested first: this round's attackable assets float up, tested/abandoned sink */
      orderBy = `CASE COALESCE(a.test_status, 'untested')
          WHEN 'untested' THEN 0 WHEN 'testing' THEN 1 WHEN 'tested' THEN 2
          WHEN 'blocked' THEN 3 WHEN 'abandoned' THEN 4 WHEN 'no_surface' THEN 5 ELSE 6 END,
        CASE COALESCE(a.priority, '') WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
        ${openPorts} DESC, a.ip_int`
    } else if (sort === 'priority') {
      orderBy = `CASE COALESCE(a.priority, '') WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
        CASE COALESCE(a.test_status, 'untested')
          WHEN 'untested' THEN 0 WHEN 'testing' THEN 1 WHEN 'tested' THEN 2
          WHEN 'blocked' THEN 3 WHEN 'abandoned' THEN 4 WHEN 'no_surface' THEN 5 ELSE 6 END,
        ${openPorts} DESC, a.ip_int`
    }
    const rows = db.prepare(`SELECT a.*, ${openPorts} AS open_port_count FROM asset a ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset)
    /* One prefetch, then assemble row by row: 3N queries become 3 (N at most 400 by default) */
    const children = this.assetChildren(db, rows.map((r) => r.id))
    return { total, sort, items: rows.map((r) => this.assetRow(db, r, children)) }
  }

  getAsset(id, assetId) {
    const db = this.db(id)
    const a = db.prepare('SELECT * FROM asset WHERE id = ?').get(Number(assetId))
    if (!a) return undefined
    const detail = this.assetRow(db, a)
    detail.observations = db.prepare(`SELECT attr, value, provenance, tool, collected_at FROM observation
      WHERE entity_kind = 'asset' AND entity_id = ? ORDER BY collected_at DESC LIMIT 200`).all(a.id)
    detail.edges = db.prepare(`SELECT src_kind, src_id, dst_kind, dst_id, relation, confidence FROM edge
      WHERE (src_kind = 'asset' AND src_id = ?) OR (dst_kind = 'asset' AND dst_id = ?)`).all(String(a.id), String(a.id))
    return detail
  }

  /** Graph projection: /24 → asset → open port (+ domain resolution edges). */
  graph(id, f = {}) {
    const db = this.db(id)
    const nodes = []
    const edges = []
    const seen = new Set()
    const push = (node) => { if (!seen.has(node.id)) { seen.add(node.id); nodes.push(node) } }
    const segs = f.cidr
      ? db.prepare('SELECT * FROM segment WHERE cidr = ?').all(f.cidr)
      : db.prepare('SELECT * FROM segment').all()
    for (const s of segs) {
      push({ id: `seg:${s.cidr}`, kind: 'segment', label: s.cidr, meta: { org: s.org, asn: s.asn } })
      for (const a of db.prepare('SELECT * FROM asset WHERE segment_cidr = ? ORDER BY ip_int').all(s.cidr)) {
        const nid = `asset:${a.id}`
        const ports = db.prepare("SELECT COUNT(*) AS n FROM port WHERE asset_id = ? AND state = 'open'").get(a.id).n
        push({ id: nid, kind: 'asset', label: a.ip, meta: { state: a.state, name: a.primary_name, ports, segment: a.segment_cidr } })
        edges.push({ source: `seg:${s.cidr}`, target: nid, relation: 'contains' })
        for (const p of db.prepare('SELECT id, port, proto, provenance FROM port WHERE asset_id = ? AND state = ?').all(a.id, 'open')) {
          const pid = `port:${p.id}`
          push({ id: pid, kind: 'port', label: `${p.port}/${p.proto}`, meta: { provenance: p.provenance, asset: a.ip } })
          edges.push({ source: nid, target: pid, relation: 'exposes' })
        }
        if (a.primary_name) {
          const did = `name:${a.primary_name}`
          push({ id: did, kind: 'domain', label: a.primary_name, meta: {} })
          edges.push({ source: did, target: nid, relation: 'resolves' })
        }
      }
    }
    return { nodes, edges }
  }

  /* ---------- score targets (exercise score points + score records) ---------- */

  /** Seed default score points when a target is first opened (existing ones untouched). */
  /** Operation stages: seed the five defaults on first read (same policy as score points; old targets get them automatically). */
  seedStages(id) {
    const db = this.db(id)
    /* Self-healing seeding: add whichever is missing (stages wrongly deleted by an earlier migration come back automatically) */
    const have = new Set(db.prepare('SELECT code FROM stage').all().map((r) => r.code))
    if (DEFAULT_STAGES.every((st) => have.has(st.code))) return { seeded: 0 }
    let order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS n FROM stage').get().n + 1
    const stmt = db.prepare(`INSERT INTO stage(code, name, subtitle, color, goal, sections, tools, transition, sort_order, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
    let seeded = 0
    for (const st of DEFAULT_STAGES) {
      if (have.has(st.code)) continue
      stmt.run(st.code, st.name, st.subtitle, st.color, st.goal, JSON.stringify(st.sections),
        st.tools, st.transition, order++, nowIso())
      seeded += 1
    }
    return { seeded: seeded }
  }

  listStages(id) {
    const db = this.db(id)
    this.seedStages(id)
    return db.prepare('SELECT * FROM stage ORDER BY sort_order, code').all().map((r, i) => ({
      code: r.code, name: r.name, subtitle: r.subtitle || '', color: r.color || '#64748b',
      goal: r.goal || '', sections: parseJson(r.sections, []), tools: r.tools || '',
      transition: r.transition || '',
      /* The real position in the chain (which stage): the UI's ①②③ and report ordering both use it; do not renumber */
      ordinal: i + 1,
      updated_at: r.updated_at || null,
    }))
  }

  /** Edit stage content (name/goal/technique groups/tools/ATT&CK/transition). */
  saveStage(id, patch = {}) {
    const db = this.db(id)
    if (!patch.code) throw new Error('stage.code required')
    const cur = db.prepare('SELECT * FROM stage WHERE code = ?').get(String(patch.code))
    db.prepare(`INSERT INTO stage(code, name, subtitle, color, goal, sections, tools, transition, sort_order, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(code) DO UPDATE SET
        name = excluded.name, subtitle = excluded.subtitle, color = excluded.color, goal = excluded.goal,
        sections = excluded.sections, tools = excluded.tools,
        transition = excluded.transition, updated_at = excluded.updated_at`).run(
      String(patch.code),
      patch.name ?? (cur ? cur.name : String(patch.code)),
      patch.subtitle ?? (cur ? cur.subtitle : ''),
      patch.color ?? (cur ? cur.color : '#64748b'),
      patch.goal ?? (cur ? cur.goal : ''),
      patch.sections !== undefined ? JSON.stringify(patch.sections) : (cur ? cur.sections : '[]'),
      patch.tools ?? (cur ? cur.tools : ''),
      patch.transition ?? (cur ? cur.transition : ''),
      patch.sort_order ?? (cur ? cur.sort_order : 0),
      nowIso(),
    )
    return { code: String(patch.code), updated: true }
  }

  seedScorePoints(id) {
    const db = this.db(id)
    const insert = (point, order) => db.prepare(`INSERT INTO score_point
        (code, name, category, points, description, enabled, sort_order, created_at, updated_at,
         src, rule, tier, cap, dedup_scope, legacy, builtin)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      point.code, point.name, point.category, point.points, point.description,
      point.enabled === 0 ? 0 : 1, order, nowIso(), nowIso(),
      point.src ?? null,
      point.rule ?? null, point.tier ?? null, point.cap ?? 0, point.dedup_scope || 'service', point.legacy === 1 ? 1 : 0,
      /* Built-in points: shipped with the rules; value/basis locked, not deletable */
      point.legacy === 1 ? 0 : 1,
    )
    const have = new Set(db.prepare('SELECT code FROM score_point').all().map((r) => String(r.code)))

    /* ── Built-in flag backfill + old-store cleanup (the old score items are all void) ──────────
       Backfill: the builtin column on old stores starts at 0 everywhere; mark built-in points back from the code list.
       Cleanup basis: **only old codes in the built-in list** — the defaults shipped with old releases
       （web-account-* / webshell / rce / server-shell / db-access / sensitive-data /
       boundary / internal-pivot / core-system, etc.) and their historic hits.

       ⚠️ Deciding whether something is built-in **must use the builtin column**, not whether it is in the current default list:
       otherwise a user-created score point is treated as legacy residue and silently deleted with its hits the next time the score panel loads,
       while saveScorePoint still returns ok and the UI still says Saved.

       ⚠️ Irreversible: before cleanup, **export the deleted score points and hits to <target>/runs/legacy-score-<time>.json**
       for an archive (still checkable for reports/audits), and only then delete. */
    const builtinCodes = DEFAULT_SCORE_POINTS.map((x) => x.code)
    const keep = new Set(builtinCodes)
    try {
      const ph = builtinCodes.map(() => '?').join(',')
      db.prepare('UPDATE score_point SET builtin = 1 WHERE code IN (' + ph + ')').run(...builtinCodes)
    } catch { /* old store schema issue: scoring is unaffected; retry seeding next time */ }
    let purgedPoints = 0
    let purgedHits = 0
    try {
      const doomed = db.prepare('SELECT id, code, name, category, points, legacy, builtin FROM score_point').all()
        .filter((r) => !keep.has(String(r.code)) && (Number(r.legacy) === 1 || Number(r.builtin) === 1))
      if (doomed.length > 0) {
        const ids = doomed.map((r) => r.id)
        const ph = ids.map(() => '?').join(',')
        const hits = db.prepare(`SELECT * FROM score_hit WHERE point_id IN (${ph})`).all(...ids)
        if (hits.length > 0) {
          /* Archive: under the target directory's runs/, alongside other evidence */
          try {
            const dir = join(this.dirOf(id), 'runs')
            mkdirSync(dir, { recursive: true })
            const stamp = nowIso().replace(/[:.]/g, '-')
            writeFileSync(join(dir, 'legacy-score-' + stamp + '.json'),
              JSON.stringify({
                archived_at: nowIso(),
                reason: 'Rebuilt per the Breach-and-Intrusion Scoring Rules (merged edition): the old score items are all void',
                points: doomed, hits,
              }, null, 2), 'utf8')
          } catch { /* an archive failure does not block cleanup, but record it honestly */ }
        }
        db.prepare(`DELETE FROM score_hit WHERE point_id IN (${ph})`).run(...ids)
        db.prepare(`DELETE FROM score_point WHERE id IN (${ph})`).run(...ids)
        purgedPoints = doomed.length
        purgedHits = hits.length
      }
    } catch { /* table missing and similar: ignore, do not block seeding */ }

    /* **Rule metadata sync** for built-in score points: when the rule doc changes (category group, cap, counting basis, tier text,
       clause body), sync it onto existing rows here.
       Why this is needed: previously only add whichever code is missing, so entries whose category changed kept the old value in old stores —
       the panel groups by category, so one class got split into two groups —
       (e.g. NETINFRA and "network infrastructure" as separate groups), looking like two extra categories.

       ⚠️ Value/cap/basis are **locked by the rules** (builtin=1) and the user cannot change them: this is not just intentional overrides,
       it is **required** — a rule's cap sums all points in the rule; if any single value were editable,
       changing 50 to 500 would let one hit consume the whole rule's cap.
       So built-in points' name/category/description and the whole rule/tier/cap/dedup_scope/points
       are synced here; **enable/disable stays under user control and is not overridden here**.
       The UI greys out built-in value inputs accordingly (returning overridden:false so it can explain why).

       To customise values, users **add a score point** (builtin=0) — that one is not overwritten here
       and is not deleted by the old-system cleanup above. */
    let synced = 0
    if (have.size > 0) {
      const upd = db.prepare(`UPDATE score_point SET name = ?, category = ?, points = ?, description = ?,
          src = ?, rule = ?, tier = ?, cap = ?, dedup_scope = ?, builtin = 1, updated_at = ?
        WHERE code = ? AND legacy = 0`)
      for (const point of DEFAULT_SCORE_POINTS) {
        if (!have.has(point.code)) continue
        try {
          const r = upd.run(point.name, point.category, point.points, point.description,
            point.src ?? null,
            point.rule ?? null, point.tier ?? null, point.cap ?? 0, point.dedup_scope || 'service',
            nowIso(), point.code)
          if (r.changes > 0) synced += 1
        } catch { /* ignore a single failure */ }
      }
    }

    /* Add whichever is missing: new rules and wrongly deleted defaults both heal through this */
    const missing = DEFAULT_SCORE_POINTS.filter((p) => !have.has(p.code))
    if (missing.length > 0) {
      let order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM score_point').get().n
      for (const point of missing) insert(point, order++)
    }
    if (missing.length === 0 && purgedPoints === 0 && synced === 0) return { seeded: 0 }
    return {
      seeded: missing.length,
      /* Old score points and hit counts removed this time (the panel/tools use this to tell the user the old scheme is void) */
      purgedLegacyPoints: purgedPoints,
      purgedLegacyHits: purgedHits,
      purged: purgedPoints > 0,
    }
  }

  listScorePoints(id, f = {}) {
    const db = this.db(id)
    /* Seeds run every time: idempotent, covering three things —
       ① first seeding of an empty store; ② self-healing new rules / deleted points; ③ marking old defaults as legacy in old stores (v0.11.0 migration).
       ⚠️ It used to run only when there were zero score points, so old stores (with old points) were never migrated. */
    this.seedScorePoints(id)
    /* Shown **by value ascending** (ties keep definition order) — makes it clear where to start */
    const rows = db.prepare('SELECT * FROM score_point ORDER BY COALESCE(points, 0) ASC, sort_order ASC, id ASC').all()
    const hits = db.prepare('SELECT * FROM score_hit ORDER BY recorded_at DESC, id DESC').all()
    /* Asset IP: alerts and hit records must show which service directly (asset_ip:port) */
    const assetIp = new Map(db.prepare('SELECT id, ip FROM asset').all().map((a) => [a.id, a.ip]))
    const codeOf = new Map(rows.map((r) => [r.id, r.code]))
    /* Default value comes from the score point; a hit's own points wins (merged-edition tiers) */
    const pointsOf = new Map(rows.map((r) => [r.id, Number(r.points) || 0]))
    /* A hit row's effective value: tier value × multiplier (see scoreMultiplierOf / hitPointsOf) */
    const effPointsOf = (h) => hitPointsOf(
      { points: h.points, multiplier: h.multiplier, code: codeOf.get(h.point_id) },
      new Map([[String(codeOf.get(h.point_id)), { points: pointsOf.get(h.point_id) || 0 }]]),
    )
    const byPoint = new Map()
    for (const h of hits) {
      if (!byPoint.has(h.point_id)) byPoint.set(h.point_id, [])
      byPoint.get(h.point_id).push(h)
    }
    /* Counting basis and rule caps (data-driven; see applyScoreCaps):
       · dedup_scope decides "one target/system/service counts only its highest entry" vs adding by host/card count;
       · rule + cap set the rule's cumulative cap.
       Self-created accounts neither compete nor take a slot (they never score). */
    /* Metadata and evaluation go through the shared implementation (evaluateScoreBoard): the panel / reports / chain
       would each write their own and disagree on totals. */
    const pointsMeta = new Map(rows.map((r) => [String(r.code), {
      rule: r.rule === null || r.rule === undefined ? null : Number(r.rule),
      cap: Number(r.cap) || 0,
      dedup_scope: r.dedup_scope || 'service',
      points: Number(r.points) || 0,
      enabled: r.enabled === null || r.enabled === undefined ? 1 : Number(r.enabled),
      builtin: Number(r.builtin) === 1,
      src: r.src === null || r.src === undefined ? null : Number(r.src),
    }]))
    const nameOf = loadAssetNames(db)
    const cappedAll = evaluateScoreBoard(db, hits.map((h) => Object.assign({}, h, {
      code: codeOf.get(h.point_id), points: effPointsOf(h),
    })), { meta: pointsMeta, names: nameOf })
    const cappedById = new Map(cappedAll.items.map((h) => [h.id, h]))
    const enabled = rows.filter((r) => r.enabled === 1)
    const enabledIds = new Set(enabled.map((r) => r.id))
    /* Whether this score point takes part in dedup ("one basis counts only the highest") (for the UI's already-full hint) */
    const isCappedPoint = (pid) => {
      const meta = pointsMeta.get(codeOf.get(pid))
      return meta !== undefined && meta.dedup_scope !== 'none' && meta.dedup_scope !== null
    }
    const items = rows
      .filter((r) => f.enabledOnly !== true || r.enabled === 1)
      .map((r) => {
        const list = (byPoint.get(r.id) || []).map((h) => {
          const flag = cappedById.get(h.id)
          const capped = flag !== undefined && flag.capped === true
          const hit = {
            id: h.id, asset_id: h.asset_id, vuln_id: h.vuln_id, step_id: h.step_id,
            target: h.target, evidence: h.evidence, note: h.note,
            points: effPointsOf(h), points_overridden: h.points !== null && h.points !== undefined,
            port: normalizePort(h.port) ?? parseTargetPort(h.target),
            self_created: Number(h.self_created) === 1,
            capped: capped,
            capped_by_id: capped ? flag.capped_by_id : null,
            capped_reason: capped ? scoreCapReasonText(Object.assign({}, h, {
              code: r.code, asset_ip: assetIp.get(h.asset_id),
              rule: flag.rule ?? null, rule_cap: flag.rule_cap || 0, capped_reason_kind: flag.capped_reason_kind,
            }), flag.capped_by_points) : null,
            capped_reason_kind: capped ? flag.capped_reason_kind : null,
            recorded_by: h.recorded_by, recorded_at: h.recorded_at,
          }
          hit.service = serviceLabel(Object.assign({}, hit, { asset_ip: assetIp.get(h.asset_id) }))
          if (capped) hit.capped_by = flag.capped_by_evidence ?? null
          return hit
        })
        /* Score points with no cap: hit count × value accumulates.
           Self-created accounts (self_created) do not score; account/database items cap per service, counting only the highest entry. */
        const valid = list.filter((h) => h.self_created !== true)
        const countedList = valid.filter((h) => h.capped !== true)
        const counted = countedList.length
        const cappedList = valid.filter((h) => h.capped === true)
        const meta = pointsMeta.get(r.code) || { rule: null, cap: 0, dedup_scope: 'service' }
        const capUsed = meta.rule === null ? null : cappedAll.caps.get('rule:' + meta.rule)
        const scopeLabel = { service: 'one service counts only its highest entry', system: 'one system counts only its highest privilege once', target: 'the whole target counts once', none: 'added by host / card / node count' }[meta.dedup_scope] || ''
        return {
          id: r.id, code: r.code, name: r.name, category: r.category, points: r.points,
          rule: meta.rule, tier: r.tier || null, cap: meta.cap || 0, dedup_scope: meta.dedup_scope,
          /* src = original number in the merged edition (for reconciliation); builtin = built-in points shipped with the rules (value locked, not deletable).
             The UI greys out built-in value inputs from this and explains why. */
          src: r.src === null || r.src === undefined ? null : Number(r.src),
          builtin: Number(r.builtin) === 1,
          legacy: Number(r.legacy) === 1,
          counted: counted,
          /* Accumulate by the "actual value counted for hits" — merged codes contain tiers, so do not multiply the default by the count */
          earned: countedList.reduce((n, h) => n + (Number(h.points) || 0), 0),
          self_created: list.length - valid.length,
          capped: cappedList.length,
          capped_hits: cappedList,
          /* Rule-cap usage (shared by score points of one rule; the UI shows used / cap per rule group) */
          cap_used: capUsed ? capUsed.used : null,
          cap_capped: capUsed ? capUsed.capped : 0,
          scope_label: scopeLabel,
          service_summary: (meta.dedup_scope !== 'none' && cappedList.length > 0)
            ? 'Counting basis "' + scopeLabel + '": ' + counted + ' counted, ' + cappedList.length + ' duplicate hits not scored'
            : null,
          description: r.description || '', enabled: r.enabled === 1, sort_order: r.sort_order,
          hits: list,
        }
      })

    /* ── Evidence screenshots: at most 3 representative images per score point ───────
       For bulk score points (60 terminals in one go), one image per row adds no information and blows up the page,
       so representative images are chosen per score point; the hit row carries that row's shot count if you want detail.
       Selection priority is in #representativeShots (hit level > target level > point level; on-site screenshot > generated evidence card). */
    const shotPicks = this.#representativeShots(id, items.map((it) => ({
      point_id: it.id, point_code: it.code, hit_ids: (it.hits || []).map((h) => h.id),
    })), 3)
    const shotCountByPoint = new Map()
    const shotCountByHit = new Map()
    try {
      for (const row of db.prepare('SELECT point_id, hit_id, COUNT(*) AS n FROM shot GROUP BY point_id, hit_id').all()) {
        if (row.point_id !== null && row.point_id !== undefined) {
          shotCountByPoint.set(Number(row.point_id), (shotCountByPoint.get(Number(row.point_id)) || 0) + Number(row.n))
        }
        if (row.hit_id !== null && row.hit_id !== undefined) shotCountByHit.set(Number(row.hit_id), Number(row.n))
      }
    } catch { /* ignore when old stores have no shot table yet */ }
    const shotBrief = (x) => ({
      id: Number(x.id), url: this.shotUrlOf(id, x), label: x.label || '', note: x.note || '',
      kind: x.kind || 'screenshot', mime: x.mime || 'image/png', bytes: Number(x.bytes) || 0,
      target: x.target || '', captured_at: x.captured_at || '', source_ref: x.source_ref || '',
    })
    for (const it of items) {
      const picked = shotPicks.get(Number(it.id)) || []
      it.shots = picked.map(shotBrief)
      it.shot_total = shotCountByPoint.get(Number(it.id)) || 0
      it.shot_shown = picked.length
      for (const h of (it.hits || [])) h.shot_count = shotCountByHit.get(Number(h.id)) || 0
    }

    /* Sort: **scored points first** (results at a glance), unscored after;
       both groups by value ascending (ties by definition order, stable and predictable). */
    const achievedRank = (it) => (it.hits.length > 0 ? 0 : 1)
    const sortedItems = items.slice().sort((a, b) => {
      const ra = achievedRank(a); const rb = achievedRank(b)
      if (ra !== rb) return ra - rb
      const pa = Number(a.points) || 0; const pb = Number(b.points) || 0
      if (pa !== pb) return pa - pb
      return (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)
    })

    /* ── Grouped by the merged edition's 8 categories (ordinary systems / web apps / central / big data /
       network infrastructure / file storage / model-related / breaking network boundaries) ─────────────
       Panel and reports both show this grouping: the user sees the structure from the rule doc.
       Within a group, by value ascending (items are pre-sorted); group order is SCORE_GROUPS' definition order. */
    const groupOrder = new Map(SCORE_GROUPS.map((g, i) => [g.code, i]))
    const groupName = new Map(SCORE_GROUPS.map((g) => [g.code, g.name]))
    const ruleGroups = []
    const gmap = new Map()
    for (const it of sortedItems) {
      if (it.legacy) continue
      const code = it.category || 'OTHER'
      if (!gmap.has(code)) {
        const g = {
          key: code, code,
          name: groupName.get(code) || code,
          /* Sum of caps for all items in this category (reference only — caps are per item, not summed across items; see G3) */
          capSum: 0, points: 0, counted: 0, capped: 0, tiers: [],
          order: groupOrder.has(code) ? groupOrder.get(code) : 99,
        }
        gmap.set(code, g); ruleGroups.push(g)
      }
      const g = gmap.get(code)
      g.capSum += Number(it.cap) || 0
      g.points += it.earned
      g.counted += it.counted
      g.capped += it.capped
      g.tiers.push(it)
    }
    ruleGroups.sort((a, b) => a.order - b.order)
    /* One more in-group pass (in case the caller changed the order): scored first, then value ascending */
    for (const g of ruleGroups) {
      g.tiers.sort((a, b) => {
        const ra = achievedRank(a); const rb = achievedRank(b)
        if (ra !== rb) return ra - rb
        return (Number(a.points) || 0) - (Number(b.points) || 0)
      })
    }
    const legacyItems = items.filter((it) => it.legacy)
    const legacyHits = legacyItems.reduce((n, p) => n + p.hits.length, 0)
    const enabledItems = items.filter((p) => p.enabled)
    const cappedItems = cappedAll.items.filter((h) => h.capped === true && (codeOf.get(h.point_id) !== undefined) && enabledIds.has(h.point_id))
    const latestCapped = cappedItems.length === 0 ? null : cappedItems.slice().sort((a, b) => {
      const sa = String(a.recorded_at || '') + '#' + String(a.id).padStart(8, '0')
      const sb = String(b.recorded_at || '') + '#' + String(b.id).padStart(8, '0')
      return sb.localeCompare(sa)
    })[0]
    return {
      items: sortedItems,
      ruleGroups,
      summary: {
        /* No cap: score = hit count × value, just accumulate */
        achievedPoints: enabledItems.reduce((n, p) => n + p.earned, 0),
        /* Number of score points (the UI shows this, no longer N items taken) */
        pointCount: enabledItems.length,
        hitPointCount: enabledItems.filter((p) => p.counted > 0).length,
        hitCount: items.reduce((n, p) => n + p.hits.length, 0),
        countedHits: enabledItems.reduce((n, p) => n + p.counted, 0),
        /* Hits excluded as self-registered/self-created (shown separately so recorded-but-unscored is not confusing) */
        selfCreatedHits: items.reduce((n, p) => n + p.self_created, 0),
        /* Hits not scored due to dedup or a full rule cap (shown separately to avoid recorded-but-unscored confusion) */
        serviceCappedHits: cappedItems.length,
        cappedByDedup: cappedItems.filter((h) => h.capped_reason_kind === 'dedup').length,
        cappedByRuleLimit: cappedItems.filter((h) => h.capped_reason_kind === 'cap').length,
        /* Legacy score points and hits: collapsed in the UI, excluded from the new scheme's total */
        legacyPointCount: legacyItems.length,
        legacyHitCount: legacyHits,
        latestCapped: latestCapped === null ? null : {
          hit_id: latestCapped.id,
          point_id: latestCapped.point_id,
          code: latestCapped.code,
          service: serviceLabel(Object.assign({}, latestCapped, { asset_ip: assetIp.get(latestCapped.asset_id) })),
          evidence: latestCapped.evidence,
          points: latestCapped.points,
          recorded_at: latestCapped.recorded_at,
          reason: serviceCapReason(Object.assign({}, latestCapped, { asset_ip: assetIp.get(latestCapped.asset_id) }), latestCapped.capped_by_points),
        },
      },
    }
  }

  /** Add or update a score point (with id = update, without = add). Score categories are **unlimited in number**; only value is recorded. */
  /**
   * Save a score point.
   *
   * The two paths differ a lot; the result uses `builtin` / `overridden` / `locked_fields` to make it clear:
   *   · **Built-in points** (builtin=1, shipped with the Breach-and-Intrusion Scoring Rules): value/cap/counting basis/name
   *     are locked by the rules; only enable/disable can change. **Values are not editable** is not just discipline —
   *     a rule's cap sums all points in the group, so editing one value lets one hit consume the whole cap.
   *     The result is still `ok` (the enabled state really was saved), but `overridden:false` tells the caller clearly
   *     that the submitted value was not adopted; the UI explains why instead of pretending the save worked.
   *   · **User-created points** (builtin=0): all fields editable and never removed by seeding.
   */
  saveScorePoint(id, point = {}) {
    const db = this.db(id)
    const enabled = point.enabled === false ? 0 : 1
    /* The name required check goes **after the built-in branch**: built-in points accept only enabled / sort_order,
       and callers (UI toggles, tools changing only the enabled state) should never be forced to send name.
       Putting it first would make just disabling a built-in point fail with name required. */
    const name = String(point.name || '').trim()
    /* The max_hits column is kept only for old-store compatibility and no longer used for scoring (always written as 1) */
    if (point.id !== undefined && point.id !== null && Number(point.id) > 0) {
      const pid = Number(point.id)
      const row = db.prepare('SELECT id, code, name, points, cap, rule, tier, dedup_scope, builtin, legacy FROM score_point WHERE id = ?').get(pid)
      if (row === undefined) throw new Error('score point not found: id=' + pid)
      if (Number(row.builtin) === 1 || Number(row.legacy) === 1) {
        /* Built-in points: store only enabled / sort_order; other fields are synced by seedScorePoints from the rules */
        db.prepare('UPDATE score_point SET enabled = ?, sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?')
          .run(enabled, point.sort_order ?? null, nowIso(), pid)
        const after = db.prepare('SELECT * FROM score_point WHERE id = ?').get(pid)
        return {
          id: pid, updated: true, builtin: true,
          points: after.points, cap: after.cap, rule: after.rule,
          overridden: Number(point.points) === Number(after.points),
          locked_fields: ['name', 'category', 'points', 'cap', 'rule', 'tier', 'dedup_scope', 'description'],
          note: 'This is a built-in score point shipped with the Breach-and-Intrusion Scoring Rules: value, cap, counting basis, name and clause text'
            + ' are all locked by the rules (a rule cap sums all score points in the group, so changing one value lets one hit consume the whole cap).'
            + ' Your enable/disable change was saved. To customise a value, **add a score point**.',
        }
      }
      if (name === '') throw new Error('score point name required')
      const points = Number.isFinite(Number(point.points)) ? Number(point.points) : 0
      db.prepare(`UPDATE score_point SET name = ?, category = ?, points = ?, description = ?, enabled = ?,
          sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?`)
        .run(name, point.category ?? null, points, point.description ?? null, enabled,
          point.sort_order ?? null, nowIso(), pid)
      return { id: pid, updated: true, builtin: false, overridden: true, points, note: 'Saved (user-created score point)' }
    }
    if (name === '') throw new Error('score point name required')
    const points = Number.isFinite(Number(point.points)) ? Number(point.points) : 0
    const next = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM score_point').get().n
    /* A user-created point may carry the same code as a built-in (the panel derives it from the name): code is UNIQUE,
       so on collision use another, avoiding a failed add with no visible reason. */
    let code = point.code === undefined || point.code === null || String(point.code).trim() === ''
      ? null
      : String(point.code).trim()
    if (code !== null && db.prepare('SELECT id FROM score_point WHERE code = ?').get(code) !== undefined) {
      code = code + '-custom-' + Date.now().toString(36)
    }
    const r = db.prepare(`INSERT INTO score_point(code, name, category, points, description, enabled, sort_order, created_at, updated_at, builtin)
      VALUES(?,?,?,?,?,?,?,?,?,0)`).run(
      code, name, point.category ?? null, points, point.description ?? null, enabled,
      next, nowIso(), nowIso(),
    )
    return {
      id: Number(r.lastInsertRowid), code, updated: false, builtin: false, overridden: true,
      points, note: 'Added a user-created score point (not value-locked by the rules and not deleted by old-system cleanup)',
    }
  }

  /** Delete a score point. Built-in points cannot be deleted (the panel would lose a rule and seeding would bring it back next time). */
  deleteScorePoint(id, pointId) {
    const db = this.db(id)
    const pid = Number(pointId)
    const row = db.prepare('SELECT id, code, name, builtin FROM score_point WHERE id = ?').get(pid)
    if (row === undefined) throw new Error('score point not found: id=' + pid)
    if (Number(row.builtin) === 1) {
      throw new Error('Built-in score points cannot be deleted: "' + (row.name || row.code) + '" comes from the Breach-and-Intrusion Scoring Rules (merged edition),'
        + ' deleting it removes a rule from the panel and a category from reports (and the next start restores it).'
        + ' To exclude it from scoring, use disable instead.')
    }
    db.prepare('DELETE FROM score_hit WHERE point_id = ?').run(pid)
    db.prepare('DELETE FROM score_point WHERE id = ?').run(pid)
    return { deleted: pid }
  }

  /**
   * Which port this score belongs to (the granularity of service-level caps).
   *   ① an explicit `port` (tool argument);
   *   ② the port in `target` (http://h:8080/x → 8080, 10.0.0.5:6379 → 6379);
   *   ③ the asset's single registered port when it has only one (never guess 80/443 and merge different services).
   */
  #servicePortOf(db, hit = {}) {
    const explicit = normalizePort(hit.port)
    if (explicit !== null) return explicit
    const fromTarget = parseTargetPort(hit.target)
    if (fromTarget !== null) return fromTarget
    const assetId = hit.asset_id === null || hit.asset_id === undefined || hit.asset_id === '' ? null : Number(hit.asset_id)
    if (assetId === null) return null
    try {
      const ports = db.prepare('SELECT port FROM port WHERE asset_id = ? ORDER BY port').all(assetId)
      if (ports.length === 1) return normalizePort(ports[0].port)
    } catch { /* ignore */ }
    return null
  }

  /** Record one score (a score point taken on a target). */
  addScoreHit(id, hit = {}) {
    const db = this.db(id)
    /* Score points may not be seeded yet (scoring right after creating a target): run the idempotent seeding first,
       or it errors with score point not found when the real cause is that defaults were never written. */
    this.seedScorePoints(id)
    let pointId = hit.point_id !== undefined && hit.point_id !== null ? Number(hit.point_id) : null
    /* Find a score point by code (most common). Old codes were voided with the old score items (v0.11.1):
       **no silent remapping here** — the remap target may not exist, and silently swallowing it leaves users
       scored-but-no-points with no cause. A miss falls through to the point not found error below,
       which tells the caller to get new codes from redteam_score_list. */
    if (pointId === null && hit.code) {
      const row = db.prepare('SELECT id FROM score_point WHERE code = ?').get(String(hit.code))
      if (row !== undefined) pointId = row.id
    }
    if (pointId === null && hit.point_name) {
      const row = db.prepare('SELECT id FROM score_point WHERE name = ?').get(String(hit.point_name))
      if (row !== undefined) pointId = row.id
    }
    if (pointId === null) {
      throw new Error('score point not found: the scoring rules were rebuilt into 25 items from the Breach-and-Intrusion Scoring Rules (merged edition),'
        + ' old codes (web-account-*, webshell, rce, server-shell, db-access, sensitive-data, boundary, internal-pivot, core-system, etc.) are void.'
        + ' Read the actual codes with redteam_score_list first, or select by point_id / point_name.')
    }
    const evidence = String(hit.evidence || '').trim()
    if (evidence === '') throw new Error('score hit evidence required: scoring must state the evidence (account/output/data volume/path)')
    /* Self-registered/self-created accounts: recording is allowed (for the trail) but does not score */
    const selfCreated = hit.self_created === true || hit.self_created === 1 || hit.self_created === '1' ? 1 : 0
    const port = this.#servicePortOf(db, hit)
    /* The actual value of this hit: the caller may specify it explicitly (merged entries contain tiers, e.g. admin 50).
       Unspecified stores NULL — scoring falls back to the score point's default points.

       ⚠️ Bounds must be checked: `points` is the value of one tier, not a free-form bonus.
       Without checks `points=999999999` would be written as-is and blow the total to 9 digits,
       `points=-500` would drag the total down — both make the delivery report's numbers meaningless.
       The upper bound is the larger of the rule cap and 100× the default value:
       the former ensures one hit cannot exceed the whole rule's ceiling,
       the latter leaves tier headroom for very low-value items (e.g. 5 points per terminal). */
    const pointMeta = db.prepare('SELECT points, cap FROM score_point WHERE id = ?').get(pointId) || {}
    const pointsMax = Math.max(Number(pointMeta.cap) || 0, (Number(pointMeta.points) || 0) * 100, 1000)
    let hitPoints = null
    if (hit.points !== undefined && hit.points !== null && hit.points !== '') {
      const n = Number(hit.points)
      if (!Number.isFinite(n)) {
        throw new Error('score hit points invalid: points must be a finite number (got ' + JSON.stringify(hit.points) + ')')
      }
      if (n <= 0) {
        throw new Error('score hit points invalid: points must be greater than 0 (got ' + n + ').'
          + ' Fill in a tier value from the Breach-and-Intrusion Scoring Rules; do not use it to adjust scores.')
      }
      if (n > pointsMax) {
        throw new Error('score hit points invalid: points=' + n + ' exceeds the reasonable upper bound ' + pointsMax
          + ' (= max(rule cap ' + (Number(pointMeta.cap) || 0) + ', default value ' + (Number(pointMeta.points) || 0)
          + ' × 100)). Use a rule tier value, or fix the score point value setting.')
      }
      hitPoints = n
    }
    /* G5 / G6 multipliers: data scale doubles, IPv6 ×3. Applied to privilege points and still bound by caps. */
    const mult = scoreMultiplierOf(hit)
    const r = db.prepare(`INSERT INTO score_hit(point_id, asset_id, vuln_id, step_id, target, evidence, note, self_created, port, recorded_by, recorded_at, points, multiplier)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      pointId, hit.asset_id ?? null, hit.vuln_id ?? null, hit.step_id ?? null,
      hit.target ?? null, evidence, hit.note ?? null, selfCreated, port,
      hit.recorded_by ?? null, nowIso(), hitPoints, mult.multiplier,
    )
    const hitId = Number(r.lastInsertRowid)
    const point = db.prepare('SELECT name, points, code FROM score_point WHERE id = ?').get(pointId)
    const board = this.listScorePoints(id)
    const summary = board.summary
    const allHits = board.items.flatMap((p) => p.hits)
    const row = allHits.find((h) => h.id === hitId)
    /* Service-level cap: one asset+port counts only its highest-value entry (accounts / database privileges) */
    const cappedByService = selfCreated === 0 && row !== undefined && row.capped === true
    const capService = row === undefined ? null : row.service
    const capBy = row === undefined ? null : (row.capped_by || null)
    const capByPoints = row === undefined || row.capped_by_id === null || row.capped_by_id === undefined
      ? null
      : (allHits.find((h) => h.id === row.capped_by_id) || {}).points
    /* Conversely: did this hit displace previously scored hits on the same service (so the total does not rise)?
       Base it directly on who is still capped after this insert, avoiding interference from earlier duplicate displacements. */
    const demoted = selfCreated === 0 && row !== undefined && row.capped !== true
      ? allHits.filter((h) => h.capped_by_id === hitId && Number(h.id) < hitId)
      : []
    const warnings = []
    if (selfCreated === 1) {
      warnings.push('Recorded, but **self-registered/self-created accounts do not score** (exercise points are for taking accounts/privileges someone else already has). This entry is only a trail: it takes no cap and is not in reports.')
    }
    /* G5 data-scale doubling needs a magnitude basis: the threshold is **100 million rows / 10TB**.
       If it cannot be judged, **warn but do not block** — volume is often in the report body rather than evidence,
       and blocking would shut out real results; but always prompt for the missing volume or the doubling will not hold. */
    if (mult.multiplier > 1 && mult.reasons.some((x) => x.indexOf('G5') === 0)) {
      const rows = parseRowCount(evidence)
      if (rows === null) {
        warnings.push('Note: this was scored with G5 data-scale doubling, but the evidence **does not show the volume**.'
          + ' State the real scale in evidence (e.g. "exported 130 million user records" or "12TB training data"), or the doubling will not hold.')
      } else if (rows < SENSITIVE_DATA_MIN_ROWS) {
        warnings.push('Note: this was scored with G5 doubling, but the volume in evidence is **' + formatRows(rows) + ' rows**,'
          + ' far below the large-data threshold (the doc says over 100 million rows or 10TB). Check the volume; if it really exceeds 100 million rows,'
          + ' write it more explicitly (e.g. "132 million rows") in evidence.')
      }
    }
    if (cappedByService) {
      const assetIp = row.asset_id === null || row.asset_id === undefined
        ? undefined
        : (db.prepare('SELECT ip FROM asset WHERE id = ?').get(Number(row.asset_id)) || {}).ip
      warnings.push(serviceCapReason(Object.assign({}, row, { code: point ? point.code : '', asset_ip: assetIp }), capByPoints))
      if (capBy) warnings.push('Another entry for the same service is what scored: ' + String(capBy).slice(0, 120))
    } else if (demoted.length > 0) {
      warnings.push('Note: this displaced ' + demoted.length + ' lower-value hits on the same service — **one asset+port counts once**, so this score does not raise the total (the old hits become unscored).')
    }
    return {
      id: hitId, point_id: pointId,
      point: point ? point.name : null,
      /* Tier value and final counted value are separate: multipliers let us explain how 50 became 150 */
      base_points: hitPoints === null ? (point ? point.points : 0) : hitPoints,
      multiplier: mult.multiplier,
      multiplier_reasons: mult.reasons.length > 0 ? mult.reasons : undefined,
      points: Math.round((hitPoints === null ? (point ? point.points : 0) : hitPoints) * mult.multiplier),
      port: port,
      service: capService,
      /* G5 magnitude check result (null when not scored with G5): lets the UI/model see whether the doubling has a basis */
      volume: mult.reasons.some((x) => x.indexOf('G5') === 0)
        ? (() => {
            const rows = parseRowCount(evidence)
            return { rows: rows, min_rows: SENSITIVE_DATA_MIN_ROWS, meets_threshold: rows === null ? null : rows >= SENSITIVE_DATA_MIN_ROWS }
          })()
        : null,
      self_created: selfCreated === 1,
      counted: selfCreated === 0 && !cappedByService,
      capped_by_service: cappedByService,
      capped_by: capBy,
      demoted_hits: demoted.map((h) => ({ id: h.id, evidence: h.evidence, points: h.points })),
      warning: warnings.length === 0 ? undefined : warnings.join('\n'),
      summary,
    }
  }

  /** Asset ease-of-attack assessment: expected results and priority. */
  assessAsset(id, a = {}) {
    const db = this.db(id)
    let row
    if (a.asset_id !== undefined && a.asset_id !== null) row = db.prepare('SELECT * FROM asset WHERE id = ?').get(Number(a.asset_id))
    else if (a.ip) row = db.prepare('SELECT * FROM asset WHERE ip = ?').get(String(a.ip))
    if (row === undefined) throw new Error('asset not found (pass asset_id or ip)')
    const priority = ['high', 'medium', 'low'].includes(a.priority) ? a.priority : (row.priority || 'medium')
    const stamp = nowIso()
    db.prepare('UPDATE asset SET priority = ?, potential = ?, assess_reason = ?, assessed_at = ?, assessed_by = ? WHERE id = ?')
      .run(priority, a.potential ?? (row.potential || ''), a.reason ?? (row.assess_reason || ''), stamp, a.assessed_by ?? null, row.id)
    this.#observe(db, 'asset', row.id, 'assess', priority + ' ' + (a.potential || ''), 'active', a.assessed_by ?? null, null)
    return { asset_id: row.id, ip: row.ip, priority, potential: a.potential ?? (row.potential || ''), assessed_at: stamp }
  }

  /* ---------- asset test state (what was tested / what surface remains) ---------- */

  /**
   * Record the testing of an asset.
   * @param id - Target id.
   * @param t - `{ asset_id?, ip?, status?, test?, surface?, blocked?, updated_by? }`
   *   · test is **appended** to the test record (with a timestamp);
   *   · surface overwrites the remaining testable attack surface;
   *   · blocked=true increments the block count by 1.
   */
  updateAssetTest(id, t = {}) {
    const db = this.db(id)
    let row
    if (t.asset_id !== undefined && t.asset_id !== null) {
      row = db.prepare('SELECT * FROM asset WHERE id = ?').get(Number(t.asset_id))
    } else if (t.ip) {
      row = db.prepare('SELECT * FROM asset WHERE ip = ?').get(String(t.ip))
    }
    if (row === undefined) throw new Error('asset not found (pass asset_id or ip)')
    const status = ['untested', 'testing', 'tested', 'blocked', 'abandoned', 'no_surface'].includes(t.status)
      ? t.status
      : (row.test_status || 'untested')
    const stamp = nowIso()
    /* Prompts historically called this record notes and models often copy that parameter name; accept both
       and store them in test_notes (append-only), so a written conclusion never silently vanishes. */
    const testText = [t.test, t.notes]
      .filter((x) => typeof x === 'string' && x.trim() !== '')
      .map((x) => x.trim())
      .join('；')
    let notes = row.test_notes || ''
    if (testText !== '') {
      notes = (notes === '' ? '' : notes.replace(/\n+$/, '') + '\n') + '[' + stamp + '] ' + testText
    }
    const surface = typeof t.surface === 'string' ? t.surface : (row.test_surface || '')
    const blockedCount = (row.blocked_count || 0) + (t.blocked === true ? 1 : 0)
    db.prepare(`UPDATE asset SET test_status = ?, test_notes = ?, test_surface = ?,
        test_updated_at = ?, test_updated_by = ?, blocked_count = ? WHERE id = ?`).run(
      status, notes, surface, stamp, t.updated_by ?? null, blockedCount, row.id,
    )
    if (testText !== '') {
      this.#observe(db, 'asset', row.id, 'test', testText, 'active', t.updated_by ?? null, null)
    }
    if (t.blocked === true) {
      this.#observe(db, 'asset', row.id, 'blocked', 'blocked ' + blockedCount + ' times', 'active', t.updated_by ?? null, null)
    }
    return {
      asset_id: row.id, ip: row.ip, status, blocked_count: blockedCount,
      test_notes: notes, tests: notes, surface, updated_at: stamp,
      hint: blockedCount >= 3
        ? 'Cumulatively blocked ' + blockedCount + ' times (>3 threshold): set status to abandoned in this call, note the remaining attack surface, then move to another target.'
        : undefined,
    }
  }

  /** Test state statistics (for overviews and filters). */
  testStats(id) {
    const db = this.db(id)
    const rows = db.prepare("SELECT COALESCE(test_status, 'untested') AS s, COUNT(*) AS n FROM asset GROUP BY s").all()
    const out = { untested: 0, testing: 0, tested: 0, blocked: 0, abandoned: 0, no_surface: 0 }
    for (const r of rows) out[r.s] = r.n
    return out
  }

  /* ---------- vulns / credentials / access sessions ---------- */

  /** Record a vuln; with cve, upsert idempotently by (asset_id, cve, target). */
  addVuln(id, v = {}) {
    const db = this.db(id)
    const severity = SEVERITIES.includes(v.severity) ? v.severity : 'info'
    const status = VULN_STATUSES.includes(v.status) ? v.status : 'candidate'
    const existing = v.cve
      ? db.prepare("SELECT id FROM vuln WHERE asset_id IS ? AND cve = ? AND COALESCE(target, '') = ?")
        .get(v.asset_id ?? null, v.cve, v.target ?? '')
      : db.prepare("SELECT id FROM vuln WHERE asset_id IS ? AND COALESCE(cve, '') = '' AND title = ? AND COALESCE(target, '') = ?")
        .get(v.asset_id ?? null, v.title ?? '', v.target ?? '')
    if (existing !== undefined) {
      db.prepare(`UPDATE vuln SET
          title = COALESCE(?, title), severity = ?, status = COALESCE(?, status),
          evidence = COALESCE(?, evidence), confidence = COALESCE(?, confidence),
          source = COALESCE(?, source), target = COALESCE(?, target),
          found_by_agent = COALESCE(?, found_by_agent), gained = COALESCE(?, gained),
          agent = COALESCE(?, agent)
        WHERE id = ?`).run(
        v.title ?? null, severity, v.status ?? null, v.evidence ?? null, v.confidence ?? null,
        v.source ?? null, v.target ?? null, v.found_by_agent ?? null, normGained(v.gained),
        v.agent ?? null, existing.id,
      )
      return { id: existing.id, updated: true }
    }
    const result = db.prepare(`INSERT INTO vuln(asset_id, port_id, cve, title, severity, source, confidence, status, evidence, target, gained, found_by_agent, found_at, agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      v.asset_id ?? null, v.port_id ?? null, v.cve ?? null, v.title ?? null, severity,
      v.source ?? null, v.confidence ?? null, status, v.evidence ?? null, v.target ?? null,
      normGained(v.gained), v.found_by_agent ?? null, nowIso(), v.agent ?? null,
    )
    const vulnId = Number(result.lastInsertRowid)
    if (v.asset_id !== undefined && v.asset_id !== null) {
      this.#observe(db, 'asset', v.asset_id, 'vuln', [v.cve, v.title].filter(Boolean).join(' '), 'active', v.source ?? null, null)
    }
    return { id: vulnId, updated: false }
  }

  listVulns(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.severity) { where.push('v.severity = ?'); args.push(f.severity) }
    if (f.status) { where.push('v.status = ?'); args.push(f.status) }
    if (f.cve) { where.push('v.cve LIKE ?'); args.push(`%${f.cve}%`) }
    if (f.asset_id !== undefined && f.asset_id !== null) { where.push('v.asset_id = ?'); args.push(Number(f.asset_id)) }
    if (f.cidr) { where.push('a.segment_cidr = ?'); args.push(f.cidr) }
    if (f.q) {
      where.push('(v.title LIKE ? OR v.cve LIKE ? OR v.target LIKE ? OR v.evidence LIKE ?)')
      const like = `%${f.q}%`
      args.push(like, like, like, like)
    }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    const total = db.prepare(`SELECT COUNT(*) AS n FROM vuln v LEFT JOIN asset a ON a.id = v.asset_id ${clause}`).get(...args).n
    const items = db.prepare(`SELECT v.*, a.ip AS asset_ip, a.segment_cidr
      FROM vuln v LEFT JOIN asset a ON a.id = v.asset_id ${clause}
      ORDER BY CASE v.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
               v.id DESC LIMIT ?`).all(...args, limit)
    /* The detail view shows the raw request/response directly, so include them here (bodies can be large; cap the length) */
    const clipped = (t) => (t === null || t === undefined ? null : (String(t).length > 60000 ? String(t).slice(0, 60000) + '\n…(truncated)' : String(t)))
    const evidenceById = new Map(items.map(item => [item.id, []]))
    // Bound SQL variable counts across SQLite builds; avoid one query per row.
    for (let offset = 0; offset < items.length; offset += 200) {
      const ids = items.slice(offset, offset + 200).map(item => item.id)
      const evidence = db.prepare(`SELECT vuln_id, id, label, method, url, status, request, response, note, captured_by, captured_at
        FROM http_evidence WHERE vuln_id IN (${ids.map(() => '?').join(',')}) ORDER BY vuln_id, id`).all(...ids)
      for (const {vuln_id, ...entry} of evidence) evidenceById.get(vuln_id).push({
        ...entry, request: clipped(entry.request), response: clipped(entry.response),
      })
    }
    for (const item of items) item.http_evidence = evidenceById.get(item.id)
    return { total, items }
  }

  updateVuln(id, vulnId, patch = {}) {
    const db = this.db(id)
    const current = db.prepare('SELECT * FROM vuln WHERE id = ?').get(Number(vulnId))
    if (current === undefined) return { updated: false }
    db.prepare(`UPDATE vuln SET status = ?, severity = ?, evidence = COALESCE(?, evidence), confidence = COALESCE(?, confidence),
        gained = COALESCE(?, gained), title = COALESCE(?, title)
      WHERE id = ?`).run(
      VULN_STATUSES.includes(patch.status) ? patch.status : current.status,
      SEVERITIES.includes(patch.severity) ? patch.severity : current.severity,
      patch.evidence ?? null, patch.confidence ?? null, normGained(patch.gained), patch.title ?? null, Number(vulnId),
    )
    return { updated: true, id: Number(vulnId) }
  }

  vulnStats(id) {
    const db = this.db(id)
    const bySeverity = {}
    for (const row of db.prepare('SELECT severity, COUNT(*) AS n FROM vuln GROUP BY severity').all()) bySeverity[row.severity] = row.n
    const byStatus = {}
    for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM vuln GROUP BY status').all()) byStatus[row.status] = row.n
    /* Number of vulns that state what access was gained: for the conclusion line */
    const withGained = db.prepare("SELECT COUNT(*) AS n FROM vuln WHERE COALESCE(gained,'') <> ''").get().n
    const withEvidence = db.prepare("SELECT COUNT(*) AS n FROM vuln WHERE COALESCE(evidence,'') <> '' OR id IN (SELECT vuln_id FROM http_evidence WHERE vuln_id IS NOT NULL)").get().n
    /* Group count for aggregation by target (the vuln page's default view): merge by site/service first, then count */
    const rawTargets = db.prepare(`SELECT target, (SELECT ip FROM asset WHERE id = vuln.asset_id) AS ip FROM vuln`).all()
    const targetGroups = new Set(rawTargets.map((r) => targetKey(r.target, r.ip))).size
    return {
      total: Object.values(bySeverity).reduce((a, b) => a + b, 0),
      bySeverity, byStatus, withGained, withEvidence, targetGroups,
    }
  }

  /** Credentials: plaintext in secret_value (shown directly in the panel), with secret_ref pointing at the evidence file. */
  addCredential(id, c = {}) {
    const db = this.db(id)
    if (!c.host) throw new Error('credential.host required')
    /* Plaintext credential: secret_value wins, accepting aliases secret / password / value */
    const value = c.secret_value ?? c.secret ?? c.password ?? c.value ?? null
    db.prepare(`INSERT INTO credential(asset_id, host, username, secret_type, secret_value, secret_ref, privilege, source, tool, note, found_by_agent, found_at, agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(host, username, secret_type) DO UPDATE SET
        secret_value = COALESCE(excluded.secret_value, credential.secret_value),
        secret_ref = COALESCE(excluded.secret_ref, credential.secret_ref),
        privilege = COALESCE(excluded.privilege, credential.privilege),
        note = COALESCE(excluded.note, credential.note),
        agent = COALESCE(excluded.agent, credential.agent),
        found_at = excluded.found_at`).run(
      c.asset_id ?? null, c.host, c.username ?? '', c.secret_type ?? 'password',
      value === null || value === undefined ? null : String(value),
      c.secret_ref ?? null, c.privilege ?? null, c.source ?? null, c.tool ?? null,
      c.note ?? null, c.found_by_agent ?? null, nowIso(), c.agent ?? null,
    )
    const row = db.prepare('SELECT id FROM credential WHERE host = ? AND username = ? AND secret_type = ?')
      .get(c.host, c.username ?? '', c.secret_type ?? 'password')
    return { id: row.id }
  }

  listCredentials(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.host) { where.push('host = ?'); args.push(f.host) }
    if (f.username) { where.push('username = ?'); args.push(f.username) }
    if (f.withValue === true) where.push("COALESCE(secret_value,'') <> ''")
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT * FROM credential ${clause} ORDER BY id DESC LIMIT ?`).all(...args, limit)
  }

  /** Access session: one controlled access (the starting point for lateral movement). */
  addAccess(id, a = {}) {
    const db = this.db(id)
    if (!a.host) throw new Error('access.host required')
    const result = db.prepare(`INSERT INTO access_session(asset_id, host, username, method, privilege, session_ref, note, found_by_agent, obtained_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      a.asset_id ?? null, a.host, a.username ?? null, a.method ?? null, a.privilege ?? null,
      a.session_ref ?? null, a.note ?? null, a.found_by_agent ?? null, nowIso(),
    )
    if (a.asset_id !== undefined && a.asset_id !== null) {
      this.#observe(db, 'asset', a.asset_id, 'access', [a.method, a.username, a.privilege].filter(Boolean).join(' '), 'active', 'exploit', null)
    }
    return { id: Number(result.lastInsertRowid) }
  }

  listAccess(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.host) { where.push('host = ?'); args.push(f.host) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT * FROM access_session ${clause} ORDER BY id DESC LIMIT ?`).all(...args, limit)
  }

  /* ---------- WebShells and tunnels: assets reusable mid-engagement ---------- */

  /**
   * Register a live WebShell. Same url+pass_key is the same entry; re-registering refreshes it.
   * @param w - `{ url, shell_type, pass_key, secret_ref, privilege, status, note, asset_id, found_by_agent }`
   */
  addWebshell(id, w = {}) {
    const db = this.db(id)
    if (!w.url) throw new Error('webshell.url required')
    const ts = nowIso()
    const existing = db.prepare('SELECT id FROM webshell WHERE url = ? AND COALESCE(pass_key, \'\') = COALESCE(?, \'\')')
      .get(w.url, w.pass_key ?? null)
    if (existing !== undefined) {
      db.prepare(`UPDATE webshell SET shell_type = COALESCE(?, shell_type), secret_ref = COALESCE(?, secret_ref),
        privilege = COALESCE(?, privilege), status = COALESCE(?, status), note = COALESCE(?, note),
        asset_id = COALESCE(?, asset_id), agent = COALESCE(?, agent), updated_at = ? WHERE id = ?`)
        .run(normalizeShellType(w.shell_type), w.secret_ref ?? null, w.privilege ?? null, normalizeShellStatus(w.status),
          w.note ?? null, w.asset_id ?? null, w.agent ?? null, ts, existing.id)
      return { id: Number(existing.id), updated: true }
    }
    const result = db.prepare(`INSERT INTO webshell(asset_id, url, shell_type, pass_key, secret_ref, privilege,
      status, note, found_by_agent, created_at, updated_at, agent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(w.asset_id ?? null, w.url, normalizeShellType(w.shell_type), w.pass_key ?? null, w.secret_ref ?? null,
        w.privilege ?? null, normalizeShellStatus(w.status), w.note ?? null, w.found_by_agent ?? null, ts, ts, w.agent ?? null)
    if (w.asset_id !== undefined && w.asset_id !== null) {
      this.#observe(db, 'asset', w.asset_id, 'webshell', w.url, 'active', 'exploit', null)
    }
    return { id: Number(result.lastInsertRowid), updated: false }
  }

  listWebshells(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.status) { where.push('status = ?'); args.push(f.status) }
    if (f.asset_id) { where.push('asset_id = ?'); args.push(f.asset_id) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT w.*, a.ip AS asset_ip FROM webshell w
      LEFT JOIN asset a ON a.id = w.asset_id ${clause} ORDER BY w.id DESC LIMIT ?`).all(...args, limit)
  }

  updateWebshell(id, wsId, patch = {}) {
    const db = this.db(id)
    const fields = ['status', 'check_note', 'latency_ms', 'last_check', 'privilege', 'note', 'secret_ref', 'shell_type']
    const sets = []
    const args = []
    /* The update path uses the same normalization as add: previously any string could be written here,
       which silently disabled the panel's non-Behnider-shells-cannot-be-reached warning. */
    for (const key of fields) {
      if (patch[key] === undefined) continue
      let value = patch[key]
      if (key === 'shell_type') value = normalizeShellType(value)
      if (key === 'status') value = normalizeShellStatus(value)
      sets.push(`${key} = ?`); args.push(value)
    }
    if (sets.length === 0) throw new Error('nothing to update')
    sets.push('updated_at = ?'); args.push(nowIso())
    const result = db.prepare(`UPDATE webshell SET ${sets.join(', ')} WHERE id = ?`).run(...args, wsId)
    if (result.changes === 0) throw new Error('webshell not found')
    return { updated: true }
  }

  /**
   * Register an internal tunnel (suo5 / socks5 / ssh -R / frp …).
   *
   * **Decision rule**: only a tunnel crossing the target boundary (one end on the target side) counts as breach evidence:
   *   · target-outbound — the target connects out (reverse shell to our server / frp client on the target)
   *   · target-http     — through a target WebShell/HTTP channel (suo5 / Neo-reGeorg)
   *   · target-agent    — forwarded through a controlled process/session on the target (SSH -R initiated by the target)
   *   · self-only       — a proxy or server opened only on your VPS/self-hosted server — **not a breach**
   * A socks5 only on your own server is not an entry into the intranet; always state what the target-side end is.
   */
  addTunnel(id, t = {}) {
    const db = this.db(id)
    const ts = nowIso()
     /* entry_kind is **the evidence field for boundary-breach scoring**: a wrong value must error, not silently zero out.
        Writing an unrecognized value as NULL makes legit=null and the UI shows unconfirmed, indistinguishable from not filled in,
        and a model that merely added a space (`target-http `) hits it with no way to diagnose it later. */
    const rawEntryKind = t.entry_kind === undefined || t.entry_kind === null ? '' : String(t.entry_kind).trim()
    if (rawEntryKind !== '' && TUNNEL_ENTRY_KINDS[rawEntryKind] === undefined) {
       throw new Error('entry_kind invalid: ' + JSON.stringify(t.entry_kind) + '. Valid values are: '
        + Object.keys(TUNNEL_ENTRY_KINDS).join(' / ') + '（' + Object.values(TUNNEL_ENTRY_KINDS).join(' / ') + '）。'
         + 'Left empty it counts as unconfirmed and does not count as a boundary breach.')
    }
    const result = db.prepare(`INSERT INTO tunnel(asset_id, webshell_id, kind, listen, entry, reach, entry_kind,
      status, pid, command, note, found_by_agent, created_at, updated_at, agent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(t.asset_id ?? null, t.webshell_id ?? null, t.kind ?? 'socks5', t.listen ?? null, t.entry ?? null,
        t.reach ?? null, rawEntryKind === '' ? null : rawEntryKind, t.status ?? 'active', t.pid ?? null, t.command ?? null, t.note ?? null,
        t.found_by_agent ?? null, ts, ts, t.agent ?? null)
    if (t.asset_id !== undefined && t.asset_id !== null) {
      this.#observe(db, 'asset', t.asset_id, 'tunnel', `${t.kind || 'socks5'} ${t.listen || ''}`.trim(), 'active', 'exploit', null)
    }
    const entryKind = rawEntryKind === '' ? null : rawEntryKind
    const legit = tunnelIsLegit(entryKind)
    return {
      id: Number(result.lastInsertRowid),
      entry_kind: entryKind,
      legit,
      warning: legit === false
        ? 'Registered, but entry_kind=self-only (a tunnel opened only on your own VPS/self-hosted server) — **this is not a tunnel and not a boundary or internal breach**. It must be a channel initiated on the target side: a reverse shell from the target to our server, an frp client on the target, or a suo5/HTTP tunnel over a target WebShell.'
        : (legit === null
            ? 'Set entry_kind to state what the target-side end is (target-outbound / target-http / target-agent); when omitted the UI shows unconfirmed and it is not breach evidence.'
            : undefined),
    }
  }

  listTunnels(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.status) { where.push('t.status = ?'); args.push(f.status) }
    if (f.asset_id) { where.push('t.asset_id = ?'); args.push(f.asset_id) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT t.*, a.ip AS asset_ip, w.url AS webshell_url FROM tunnel t
      LEFT JOIN asset a ON a.id = t.asset_id
      LEFT JOIN webshell w ON w.id = t.webshell_id ${clause} ORDER BY t.id DESC LIMIT ?`).all(...args, limit)
      .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind), entry_kind_label: TUNNEL_ENTRY_KINDS[t.entry_kind] || null }))
  }

  updateTunnel(id, tId, patch = {}) {
    const db = this.db(id)
    const fields = ['status', 'check_note', 'latency_ms', 'last_check', 'listen', 'reach', 'entry', 'entry_kind', 'pid', 'command', 'note']
    const sets = []
    const args = []
    /* The update path previously **did not validate** entry_kind / status at all: add normalized to NULL,
       but update wrote any string straight into the store, fully bypassing the legit decision. Align it with the add path here. */
    const TUNNEL_STATUSES = ['active', 'down', 'closed', 'unknown']
    for (const key of fields) {
      if (patch[key] === undefined) continue
      let value = patch[key]
      if (key === 'entry_kind') {
        const raw = value === null ? '' : String(value).trim()
        if (raw !== '' && TUNNEL_ENTRY_KINDS[raw] === undefined) {
           throw new Error('entry_kind invalid: ' + JSON.stringify(value) + '. Valid values are: '
            + Object.keys(TUNNEL_ENTRY_KINDS).join(' / ') + '。')
        }
        value = raw === '' ? null : raw
      }
      if (key === 'status') {
        const raw = String(value).trim()
        if (!TUNNEL_STATUSES.includes(raw)) {
           throw new Error('tunnel status invalid: ' + JSON.stringify(value) + '. Valid values are: ' + TUNNEL_STATUSES.join(' / ') + '.')
        }
        value = raw
      }
      sets.push(`${key} = ?`); args.push(value)
    }
    if (sets.length === 0) throw new Error('nothing to update')
    sets.push('updated_at = ?'); args.push(nowIso())
    const result = db.prepare(`UPDATE tunnel SET ${sets.join(', ')} WHERE id = ?`).run(...args, tId)
    if (result.changes === 0) throw new Error('tunnel not found')
    return { updated: true }
  }

  /**
   * Current test panel: assets under test + recently touched assets (with their confirmed vuln/port/entry counts).
   * The chain page's testing-now block uses it; the client polls every few seconds for live updates.
   */
  activeTests(id, f = {}) {
    const db = this.db(id)
    const limit = Math.min(Number(f.limit) || 8, 50)
    const select = `SELECT a.id, a.ip, a.segment_cidr, COALESCE(a.scope, (${SCOPE_SQL})) AS scope, a.state,
        COALESCE(a.test_status, 'untested') AS test_status, a.test_notes, a.test_surface,
        a.test_updated_at, a.test_updated_by, COALESCE(a.blocked_count, 0) AS blocked_count,
        a.priority, a.potential,
        (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') AS open_ports,
        (SELECT COUNT(*) FROM vuln v WHERE v.asset_id = a.id AND v.status IN ('confirmed','exploited')) AS vulns,
        (SELECT COUNT(*) FROM webshell w WHERE w.asset_id = a.id) AS webshells,
        (SELECT COUNT(*) FROM tunnel t WHERE t.asset_id = a.id) AS tunnels`
    const testing = db.prepare(`${select} FROM asset a
      WHERE COALESCE(a.test_status, 'untested') = 'testing'
      ORDER BY a.test_updated_at DESC, a.id DESC LIMIT ?`).all(limit)
    /* Recently touched: exclude those under test so the two blocks do not duplicate */
    const recent = db.prepare(`${select} FROM asset a
      WHERE a.test_updated_at IS NOT NULL AND COALESCE(a.test_status, 'untested') <> 'testing'
      ORDER BY a.test_updated_at DESC LIMIT ?`).all(limit)
    /* Untested queue: not yet touched, ranked by ease of attack + port count */
    const queue = db.prepare(`${select} FROM asset a
      WHERE COALESCE(a.test_status, 'untested') = 'untested'
      ORDER BY CASE COALESCE(a.priority, '') WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
        (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') DESC, a.ip_int
      LIMIT ?`).all(limit)
    const untested = db.prepare(`SELECT COUNT(*) AS n FROM asset a
      WHERE COALESCE(a.test_status, 'untested') = 'untested'`).get().n
    return { testing, recent, queue, stats: this.testStats(id), untested, at: nowIso() }
  }

  /**
   * How a score came about: chain the action steps + exploited vuln + obtained credentials/entry points into a reproducible path.
   *
   * Reports rely on this for where credentials came from and how tunnels were built — missing steps, commands or evidence are flagged explicitly,
   * so the user sees at a glance which result is not reproducible instead of a pretty report that cannot be delivered.
   * @param db - Target store handle.
   * @param hit - score_hit row (with asset_id / vuln_id / step_id / target / recorded_at / point_code).
   * @returns `{ steps, vuln, credentials, accesses, webshells, tunnels, how, complete, gaps }`
   */
  #hitTrace(db, hit, engagementId) {
    const evidenceDir = engagementId ? this.dirOf(engagementId) : null
    const steps = []
    const stepById = new Map()
    const pushStep = (row) => {
      if (row === undefined || row === null) return
      if (stepById.has(row.id)) {
        const existing = stepById.get(row.id)
        if (existing.inferred === true && row.inferred !== true) existing.inferred = false
        return
      }
      const step = {
        id: row.id, seq: row.seq, stage_code: row.stage_code, title: row.title || '',
        detail: row.detail || '', tool: row.tool || '', result: row.result || '',
        agent: row.agent || row.recorded_by || '', recorded_at: row.recorded_at || null,
        vuln_id: row.vuln_id ?? null, asset_id: row.asset_id ?? null, point_id: row.point_id ?? null,
        evidence_ref: row.evidence_ref || '', inferred: row.inferred === true,
      }
      stepById.set(step.id, step)
      steps.push(step)
    }
    const cols = 'id, seq, stage_code, title, detail, tool, agent, result, asset_id, vuln_id, access_id, point_id, evidence_ref, recorded_at'
    /* Attribution rules (precise first, then broad):
         ① an explicitly linked step (score_hit.step_id)
         ② steps for this vuln (vuln_id) — points gained via this vuln should show the attack on it
         ③ steps on the same asset + same score point (inferred)
       Only when none of the above exist fall back to all steps on the asset (so the report is not blank), marked inferred.
       step_source tells the caller which tier was used; the UI/report labels it for reference only. */
    let stepSource = null
    try {
      if (hit.step_id !== null && hit.step_id !== undefined) {
        pushStep(db.prepare(`SELECT ${cols} FROM attack_step WHERE id = ?`).get(hit.step_id))
        if (steps.length > 0) stepSource = 'linked'
      }
      if (hit.vuln_id !== null && hit.vuln_id !== undefined) {
        for (const row of db.prepare(`SELECT ${cols} FROM attack_step WHERE vuln_id = ? ORDER BY seq, id`).all(hit.vuln_id)) pushStep(row)
        if (stepSource === null && steps.length > 0) stepSource = 'vuln'
      }
      if (hit.asset_id !== null && hit.asset_id !== undefined && hit.point_id !== null && hit.point_id !== undefined) {
        for (const row of db.prepare(`SELECT ${cols} FROM attack_step WHERE asset_id = ? AND point_id = ? ORDER BY seq, id`).all(hit.asset_id, hit.point_id)) {
          pushStep(Object.assign({}, row, { inferred: true }))
          if (stepSource === null) stepSource = 'point'
        }
      }
      if (steps.length === 0 && hit.asset_id !== null && hit.asset_id !== undefined) {
        for (const row of db.prepare(`SELECT ${cols} FROM attack_step WHERE asset_id = ? ORDER BY seq, id LIMIT 40`).all(hit.asset_id)) {
          pushStep(Object.assign({}, row, { inferred: true }))
        }
        if (steps.length > 0) stepSource = 'asset'
      }
    } catch { /* old stores missing the column degrade to no steps; the report marks it not reproducible */ }
    steps.sort((a, b) => (a.seq === b.seq ? a.id - b.id : (a.seq ?? 0) - (b.seq ?? 0)))

    /* The vuln this score used */
    let vuln = null
    if (hit.vuln_id !== null && hit.vuln_id !== undefined) {
      try {
        const v = db.prepare('SELECT id, cve, title, severity, status, target, evidence, gained, source, found_by_agent, found_at FROM vuln WHERE id = ?').get(hit.vuln_id)
        if (v !== undefined) vuln = v
      } catch { vuln = null }
    }
    /* ── Credentials / sessions / shells / tunnels: only attach when they are the same matter as this score ─────────
       The old implementation fetched by asset_id alone, so **all** credentials and sessions on an asset were attached to
       every score on that asset. Observed effect: a terminal-access entry for pc-001 showed MySQL root (config leak) underneath,
       unrelated to the terminal; and 4 scores on one asset each repeated the same credentials, making reports long and fake.
       Rule: **when this score has a target**, the target host must match the asset (IP / primary name);
       with no target (asset-level results such as controlling one terminal), attaching by asset is reasonable. */
    const targetHost = (() => {
      const t = String(hit.target || '').trim()
      if (t === '') return null
      const url = /^([a-z][a-z0-9+.-]*):\/\/(\[[^\]]+\]|[^/?#\s]+)/i.exec(t)
      let authority = url !== null ? url[2] : (/^([^\s/?#]+)/.exec(t) || [])[1]
      if (!authority) return null
      authority = authority.replace(/^\[|\]$/g, '').replace(/:\d{1,5}$/, '').toLowerCase()
      return authority === '' ? null : authority
    })()
    const asset = (hit.asset_id === null || hit.asset_id === undefined)
      ? undefined
      : (() => { try { return db.prepare('SELECT ip, primary_name, segment_cidr FROM asset WHERE id = ?').get(Number(hit.asset_id)) } catch { return undefined } })()
    const targetMatchesAsset = () => {
      if (targetHost === null) return true                 /* no target: attach by asset */
      if (asset === undefined) return false                /* target given but asset not found: do not attach */
      const ip = String(asset.ip || '').toLowerCase()
      const name = String(asset.primary_name || '').toLowerCase()
      const cidr = String(asset.segment_cidr || '').toLowerCase()
      /* ① The target is this asset (IP or primary name) */
      if (targetHost === ip || targetHost === name) return true
      /* ② The target does not look like a single host: boundary breaches often write target as a reachable range (10.20.30.0/24),
         terminal items as a device name (pc-001). These are asset-level results,
         so the tunnel/shell/credential used attaches to that entry asset — without it, how the channel was built is lost.
         Criterion: target contains '/' (a range) or the parsed host is not IP/domain shaped. */
      const raw = String(hit.target || '').trim()
      if (raw.includes('/')) return true
      if (cidr !== '' && (targetHost === cidr || cidr.startsWith(targetHost + '/'))) return true
      const looksLikeHost = /^[0-9a-f.:\[\]]+$/i.test(targetHost) || targetHost.includes('.')
      return !looksLikeHost
    }
    const sameAsset = targetMatchesAsset()

    const credentials = []
    const accesses = []
    const webshells = []
    const tunnels = []
    if (sameAsset) {
      try {
        if (hit.asset_id !== null && hit.asset_id !== undefined) {
          credentials.push(...db.prepare(`SELECT id, host, username, secret_value, secret_type, privilege, source, tool, agent, found_at
            FROM credential WHERE asset_id = ? ORDER BY id LIMIT 20`).all(hit.asset_id))
        } else if (targetHost !== null) {
          credentials.push(...db.prepare(`SELECT id, host, username, secret_value, secret_type, privilege, source, tool, agent, found_at
            FROM credential WHERE host LIKE ? ORDER BY id LIMIT 20`).all('%' + targetHost + '%'))
        }
      } catch { /* ignore */ }
      if (hit.asset_id !== null && hit.asset_id !== undefined) {
        try { accesses.push(...db.prepare('SELECT id, host, username, method, privilege, session_ref, obtained_at FROM access_session WHERE asset_id = ? ORDER BY id LIMIT 20').all(hit.asset_id)) } catch { /* ignore */ }
        try { webshells.push(...db.prepare('SELECT id, url, shell_type, pass_key, privilege, status, agent FROM webshell WHERE asset_id = ? ORDER BY id LIMIT 20').all(hit.asset_id)) } catch { /* ignore */ }
        try {
          tunnels.push(...db.prepare('SELECT id, kind, listen, entry, reach, entry_kind, status, command, agent FROM tunnel WHERE asset_id = ? ORDER BY id LIMIT 20').all(hit.asset_id)
            .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind) })))
        } catch { /* ignore */ }
      }
    }

    /* Reproducibility check: a score needs at least steps + (a command or a vuln or a raw request) */
    const hasCommand = steps.some((s) => String(s.tool || '').trim() !== '')
    const gaps = []
    if (steps.length === 0) gaps.push('No chain step recorded (`redteam_chain_add`): cannot tell how this step was done')
    else if (!hasCommand) gaps.push('The chain step has no `tool` (actual command): cannot tell what was run when reproducing')
    if (hit.vuln_id === null || hit.vuln_id === undefined) gaps.push('No `vuln_id` linked: the report has no matching raw request')
    if (credentials.length === 0 && ['web-account-user', 'web-account-admin', 'db-access'].includes(hit.code)) {
      gaps.push('An account score with no credential recorded (`redteam_credential_add`): cannot tell where the password came from')
    }
    if (['boundary', 'internal-pivot'].includes(hit.code) && tunnels.length === 0) {
      gaps.push('A breach score with no tunnel recorded (`redteam_tunnel_add`): cannot tell how the channel was built')
    }

    /* how: one sentence on what earned it, preferring the most informative source */
    const primary = steps.find((s) => String(s.title || '').trim() !== '') || steps[0]
    let how = ''
    if (hit.vuln_id !== null && hit.vuln_id !== undefined && vuln !== null) {
      how = 'Exploited vuln ' + (vuln.cve ? vuln.cve + ' ' : '') + (vuln.title || '') + ' (' + (vuln.severity || 'unknown') + ')'
    } else if (primary !== undefined) {
      how = primary.title || ''
    }
    if (primary !== undefined && String(primary.tool || '').trim() !== '') {
      how = (how === '' ? '' : how + '; ') + 'command: ' + redactCommand(primary.tool).trim()
    }
    return {
      engagement_dir: evidenceDir,
      steps, vuln, credentials, accesses, webshells, tunnels,
      how,
      /* How steps were attributed to this score: linked (explicit) > vuln (same vuln) > point (same asset+point) > asset (same-asset fallback) */
      step_source: stepSource,
      evidence_refs: steps.map((s) => s.evidence_ref).filter(Boolean),
      complete: gaps.length === 0,
      gaps,
    }
  }

  /**
   * Attack-score chain reproduction report: only scored results, as a flat list.
   * Each entry carries, where possible, a raw request ready to paste into Yakit Repeater:
   *   ① the explicitly linked vuln (score_hit.vuln_id) → its http_evidence (most accurate)
   *   ② fallback: same asset + match by target URL path (marked auto-matched)
   *   ③ neither → evidence text only, marked missing_evidence
   *
   * Each also carries **how it was got** (#hitTrace): action steps (with actual commands and output) + exploited vuln +
   * obtained credentials / WebShell / tunnel — answering where the credentials came from and how the tunnel was built.
   * Entries missing steps or commands are marked incomplete and list gaps in the report.
   */
  scoreReport(id, options = {}) {
    const db = this.db(id)
    const privacy = reportPrivacy(db)
    const meta = readMeta(this.metaPathOf(id)) || {}
    const limit = Math.min(Number(options.limit) || 500, 2000)
    const rows = db.prepare(`SELECT h.*, p.code, p.name AS point_name, p.points AS point_default, p.category,
        p.enabled AS point_enabled, p.rule AS point_rule, p.tier AS point_tier, p.cap AS point_cap,
        p.dedup_scope AS point_dedup, p.src AS point_src, p.description AS point_desc,
        a.ip AS asset_ip, v.title AS vuln_title, v.cve AS vuln_cve, v.gained AS vuln_gained, v.severity AS vuln_severity
      FROM score_hit h
      LEFT JOIN score_point p ON p.id = h.point_id
      LEFT JOIN asset a ON a.id = h.asset_id
      LEFT JOIN vuln v ON v.id = h.vuln_id
      ORDER BY h.recorded_at, h.id LIMIT ?`).all(limit)

    /* Counting: no cap for this class, every hit adds (self-created accounts were removed entirely above) */
    const perPoint = new Map()
    const eviByVuln = db.prepare(`SELECT id, label, method, url, status, request, response, note, captured_at
      FROM http_evidence WHERE vuln_id = ? ORDER BY id`)

    const clip = (t, n) => {
      const s = privacy.text(t)
      return s.length > n ? s.slice(0, n) + '\n…(truncated; full content in the evidence file)' : s
    }

    /* Which chain stage each hit falls in (same derivation as the chain page) */
    const scopeOf = new Map()
    if (rows.length > 0) {
      const ids = Array.from(new Set(rows.map((r) => r.asset_id).filter((v) => v !== null && v !== undefined)))
      if (ids.length > 0) {
        const ph = ids.map(() => '?').join(',')
        for (const a of db.prepare(`SELECT id, COALESCE(scope, (${SCOPE_SQL})) AS scope FROM asset WHERE id IN (${ph})`).all(...ids)) {
          scopeOf.set(a.id, a.scope)
        }
      }
    }
    /* Self-registered/self-created accounts are not results: removed from the report body, only a footer number */
    const selfCreatedRows = rows.filter((h) => Number(h.self_created) === 1)
    /* Disabled score points: the panel only sums enabled points (listScorePoints), and reports must match,
       or one deliverable shows two totals (e.g. 50 in the panel and 150 in the report after disabling web-app).
       These hits stay out of the body and the total, but still get a count (the user turned them off, not the rules).
       The predicate lives below with reportRows to avoid drift between the two. */
    /* Counting basis and rule caps: **must match listScorePoints** (applyScoreCaps + score-point metadata),
       or the panel shows 6340 and the report 7930 — a self-contradictory deliverable is worse than a high or low number.
       Displaced / over-cap hits stay out of the body (they are not new results), only a footer count. */
    /* Scoring goes through the shared implementation **with enabledOnly**: the panel sums only enabled points,
       and a report ignoring enabled would show 50 in the panel and 150 in the report. */
    const reportMeta = loadScoreMeta(db)
    const reportNames = loadAssetNames(db)
    /* A hit's own points wins (merged entries contain tiers).
       Multipliers (G5/G6) apply to the tier value — call the shared hitPointsOf so panel/report/chain agree. */
    const effPoints = (h) => hitPointsOf(
      { points: h.points, multiplier: h.multiplier, code: h.code },
      new Map([[String(h.code), {
        points: (h.point_default !== undefined && h.point_default !== null
          ? Number(h.point_default) || 0
          : (reportMeta.get(h.code) || {}).points || 0),
      }]]),
    )
    const reportEval = evaluateScoreBoard(db, rows.map((h) => Object.assign({}, h, { points: effPoints(h) })),
      { meta: reportMeta, names: reportNames, enabledOnly: true })
    const capFlagById = reportEval.byId
    const isCappedRow = (h) => {
      const flag = capFlagById.get(h.id)
      return flag !== undefined && flag.capped === true
    }
    const isDisabledRow = (h) => h.point_enabled !== null && h.point_enabled !== undefined
      && Number(h.point_enabled) !== 1
    const reportRows = rows.filter((h) => Number(h.self_created) !== 1 && !isCappedRow(h) && !isDisabledRow(h))
    const serviceCappedRows = rows.filter((h) => Number(h.self_created) !== 1 && isCappedRow(h))

    const items = reportRows.map((h, i) => {
      const seen = perPoint.get(h.point_id) || 0
      perPoint.set(h.point_id, seen + 1)
      const counted = true
      /* Use the points recorded for this hit (the merged edition has multiple tiers per score point), falling back to the default. */
      const hitPoints = effPoints(h)

      /* The report needs the steps, vulnerability and credentials or entry point to show how the result was obtained. */
      const trace = this.#hitTrace(db, { ...h, code: h.code }, id)

      /* Look for the original request on the explicitly linked vulnerability first. */
      let requests = h.vuln_id === null || h.vuln_id === undefined ? [] : eviByVuln.all(h.vuln_id).map((e) => ({
        label: e.label || (e.method || '') + ' ' + (e.url || ''), method: e.method, url: e.url, status: e.status,
        request: clip(e.request, 20000), response: clip(e.response, 8000), note: e.note, source: 'linked',
      }))
      /* Fallback for the same asset. Match two path segments, then one, then just the URL authority. */
      if (requests.length === 0 && h.target) {
        const full = String(h.target).trim()
        const um = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#\s]+)(\/[^?#\s]*)?/i.exec(full)
        const candidates = []
        if (um !== null) {
          const authority = um[2]
          const segs = (um[3] || '').split('/').filter(Boolean)
          if (segs.length >= 2) candidates.push('%' + authority + '/' + segs.slice(0, 2).join('/') + '%')
          if (segs.length >= 1) candidates.push('%' + authority + '/' + segs[0] + '%')
          candidates.push('%' + authority + '%')
          if (segs.length >= 2) candidates.push('%/' + segs.slice(0, 2).join('/') + '%')
        } else {
          const auth = full.split('/')[0].split('?')[0]
          if (auth !== '') candidates.push('%' + auth + '%')
        }
        const SQL = 'SELECT id, label, method, url, status, request, response, note FROM http_evidence WHERE url LIKE ? ORDER BY id LIMIT 3'
        const SQL_ASSET = 'SELECT id, label, method, url, status, request, response, note FROM http_evidence WHERE asset_id = ? AND url LIKE ? ORDER BY id LIMIT 3'
        let rows2 = []
        if (h.asset_id !== null && h.asset_id !== undefined) {
          for (const like of candidates) {
            rows2 = db.prepare(SQL_ASSET).all(h.asset_id, like)
            if (rows2.length > 0) break
          }
        }
        if (rows2.length === 0) {
          for (const like of candidates) {
            rows2 = db.prepare(SQL).all(like)
            if (rows2.length > 0) break
          }
        }
        requests = rows2.map((e) => ({
          label: e.label || (e.method || '') + ' ' + (e.url || ''), method: e.method, url: e.url, status: e.status,
          request: clip(e.request, 20000), response: clip(e.response, 8000), note: e.note, source: 'auto',
        }))
      }
      /* ── Reproduction details — request / command / confirmation criteria ──────────────────────────────────
         Users found scores hard to reproduce because the report did not explain how they were earned.
         The database often has the curl command in the attack step's tool field and the request URL in target.
         Organize that information into three fields.
           · replay_cmd  —— command shown in the report (redacted before output)
           · replay_http —— request shown in the report (use a capture if available, otherwise synthesize it)
           · confirm     —— justification for the score, required evidence and starting point for reproduction
         **Mark all synthesized records as synthesized and cite the source** so reviewers can distinguish inference from evidence. */
      const firstStepTool = (trace.steps.find((x) => String(x.tool || '').trim() !== '') || {}).tool || ''
      const parsedCurl = parseCurl(firstStepTool)
      const replayUrl = (() => {
        if (requests.length > 0 && requests[0].url) return requests[0].url
        if (parsedCurl !== null) return parsedCurl.url
        return h.target || null
      })()
      /* ── When to synthesize a request (important) ─────────────────────────────────────────────
         Only synthesize an HTTP message or curl command when the score actually came from an HTTP interaction.
         Without this check, the report treats service names as HTTP services and produces unusable commands like these.
           · Target 10.20.30.40:3306 → `curl -i -s 'http://10.20.30.40:3306/'`
           · Target pc-001          → `curl -i -s 'http://pc-001/'`
         It is clearer to say that the entry point uses a different protocol and refer readers to the action template below. */
      const targetParsed = parseTarget(h.target || '')
      const schemeIsHttp = targetParsed !== null
        && (targetParsed.scheme === 'http' || targetParsed.scheme === 'https')
      /* Any one of these three conditions identifies an HTTP interaction. */
      const isHttpEntry = parsedCurl !== null
        || (requests.length > 0 && String(requests[0].request || '').trim() !== '')
        || schemeIsHttp
      const confirm = scoreConfirmOf(h.code)

      /* ── Identify the asset that justifies this score before choosing the replay command ────────────────────
           · real        —— the curl command actually used for this HTTP interaction
           · synthesized —— a curl command derived from a **captured request** or the target URL (command-line record)
           · template    —— the score point's action template populated with asset data to produce a runnable command
           · from_step   —— an actual command from an attack step (label it accurately as it may belong to a different action)
         ⚠️ We saw the effect of choosing in the wrong order. A boundary breach was supported by a **tunnel**,
         but a step on the same asset recorded a curl command for a Behinder upload. Taking the first available curl
         would have misidentified the upload as the boundary breach. Repeating it would not demonstrate internal access.
         Check how the asset supports this score point before looking for a command in a step. */
      const capturedRequest = requests.length > 0 ? String(requests[0].request || '').trim() : ''
      const capturedCurl = (() => {
        if (capturedRequest === '') return null
        const firstLine = capturedRequest.split(/\r?\n/)[0]
        const m = /^([A-Z]+)\s+(\S+)/.exec(firstLine)
        const hostLine = /^host:\s*(\S+)/im.exec(capturedRequest)
        if (m === null || hostLine === null) return null
        const scheme = /:443$/.test(hostLine[1]) ? 'https' : 'http'
        /* Keep path separate. parseTarget stops at '?', so passing only url drops the query string
           (we saw `GET /_cat/indices?v` turn into `curl .../_cat/indices`).
           Keep the authentication and content type headers too. Omitting Basic can cause a 401 and omitting the POST content type can cause a 415. */
        const keep = []
        for (const line of capturedRequest.split(/\r?\n/).slice(1)) {
          if (/^(authorization|content-type|accept|x-requested-with|referer):/i.test(line.trim())) keep.push(line.trim())
        }
        return { url: scheme + '://' + hostLine[1] + m[2], method: m[1], path: m[2], headers: keep }
      })()

      const tunnel0 = trace.tunnels[0] || null
      const listenPort = tunnel0 === null || !tunnel0.listen
        ? null
        : (/:([0-9]{1,5})$/.exec(String(tunnel0.listen)) || [])[1] || null
      const reach = tunnel0 === null ? null : String(tunnel0.reach || '').trim()
      const t0 = parseTarget(h.target || '')
      const cred0 = (trace.credentials.find((c) => c.username) || trace.credentials[0]) || {}
      const templateValues = {
        host: (reach === null || reach === '' ? null : reach.replace(/\/[0-9]{1,3}$/, '')) || (t0 === null ? null : t0.host),
        port: listenPort || (t0 === null ? null : t0.port),
        user: cred0.username,
        pass: cred0.secret_value ? MASK : null,
        url: privacy.text(h.target) || null,
      }

      let replayCmd = null
      let replayCmdKind = null
      let replayCmdUnfilled = []
      const curlIsThisAction = commandKind(firstStepTool) === 'curl'
      /* The command on the **explicitly linked** attack step records what actually ran for this action.
         Only accept an explicit link (h.step_id). Inferring a historical step from the same asset could
         misattribute a curl command for a Behinder upload to a boundary breach in the report. */
      const linkedStep = (trace.steps || []).find((st) => st.id === h.step_id) || null
      const linkedTool = linkedStep === null ? '' : String(linkedStep.tool || '').trim()
      const looksLikeCommand = (t) => t.length >= 8 && /^[A-Za-z0-9_./~$-]+/.test(t) && /\s/.test(t)

      if (capturedRequest !== '' && capturedCurl !== null) {
        /* ① A command derived from a captured request matches it exactly and is least likely to mislead.
           Take the body **only from this request**. Reusing data from a curl command in an attack step
           once turned `GET /_cat/indices?v` into `curl -d @/tmp/.b.json .../_cat/indices`. */
        const sep = capturedRequest.search(/\r?\n\r?\n/)
        const body = sep === -1 ? '' : capturedRequest.slice(sep).replace(/^\r?\n\r?\n/, '').trim()
        replayCmd = buildCurlCommand({
          url: capturedCurl.url, path: capturedCurl.path, method: capturedCurl.method,
          headers: capturedCurl.headers,
          data: body === '' ? null : body,
          cookie: parsedCurl === null ? null : parsedCurl.cookie,
        })
        replayCmdKind = 'synthesized'
      } else if (linkedTool !== '' && looksLikeCommand(linkedTool)) {
        /* ①′ The actual command for this action, including tools other than curl (impacket / nxc / mysql / redis-cli).
            We used to discard these commands and fall back to a generic verification template like "id; whoami; hostname".
            That made the report misleading and the action impossible to reproduce. Keep the command verbatim instead. */
        replayCmd = linkedTool
        replayCmdKind = commandKind(linkedTool) === 'curl' ? 'real' : 'linked'
      } else if (curlIsThisAction && !(tunnel0 !== null && confirm !== null && confirm.script)) {
        /* ② Actual curl command for a score that does not depend on a tunnel (see ③ below for tunnel entries). */
        replayCmd = firstStepTool
        replayCmdKind = 'real'
      } else if (confirm !== null && confirm.script) {
        /* ③ Build a runnable command from the score point's action template and the target, tunnel and credentials on this record. */
        replayCmdKind = 'template'
        const filled = fillTemplate(confirm.script, templateValues)
        replayCmd = filled.cmd
        replayCmdUnfilled = filled.remaining
      } else if (curlIsThisAction) {
        replayCmd = firstStepTool
        replayCmdKind = 'real'
      } else if (commandKind(firstStepTool) !== null) {
        /* ④ Label other recorded commands from a step as belonging to a different action. */
        replayCmd = firstStepTool
        replayCmdKind = 'from_step'
      }

      if (replayCmd === null && confirm && confirm.script) {
        replayCmdKind = 'template'
        /* Populate the template with known data for this score. Use target for the host and the linked credential for the account.
           Leave unknown placeholders intact and list them. Avoid guessing or presenting an incomplete command as runnable. */
        const cred0 = (trace.credentials.find((c) => c.username) || trace.credentials[0]) || {}
        const t0 = parseTarget(h.target || '')
        /* For tunnel entries, <port> refers to the tunnel's listening port (127.0.0.1:1080).
           The target for a boundary breach is a reachable subnet (10.20.30.0/24). Parsing a port from it returns null
           and leaves a placeholder unresolved, even though the tunnel record contains the actual command for this score. */
        const tunnel0 = trace.tunnels[0] || null
        const listenPort = tunnel0 === null || !tunnel0.listen
          ? null
          : (/:([0-9]{1,5})$/.exec(String(tunnel0.listen)) || [])[1] || null
        const reachHost = (() => {
          const reach = tunnel0 === null ? null : String(tunnel0.reach || '').trim()
          if (reach === null || reach === '') return null
          return reach.replace(/\/[0-9]{1,3}$/, '')     /* 10.20.30.0/24 → 10.20.30.0 */
        })()
        const filled = fillTemplate(confirm.script, {
          host: reachHost || (t0 === null ? null : t0.host),
          port: listenPort || (t0 === null ? null : t0.port),
          user: cred0.username,
          pass: cred0.secret_value ? MASK : null,
          url: privacy.text(h.target) || null,
        })
        replayCmd = filled.cmd
        replayCmdUnfilled = filled.remaining
      }

      /* Prefer a captured request, then one derived from a recorded curl. Otherwise synthesize only if target includes http(s)://. */
      let replayHttp = null
      let replayHttpSynthesized = false
      if (requests.length > 0 && String(requests[0].request || '').trim() !== '') {
        replayHttp = requests[0].request
      } else if (parsedCurl !== null) {
        replayHttp = buildHttpRequest({
          url: parsedCurl.url, method: parsedCurl.method, data: parsedCurl.data,
          headers: parsedCurl.headers, cookie: parsedCurl.cookie,
          insecure: parsedCurl.insecure, followRedirect: parsedCurl.followRedirect,
        })
        replayHttpSynthesized = replayHttp !== null
      } else if (schemeIsHttp) {
        replayHttp = buildHttpRequest({ url: h.target, method: 'GET' })
        replayHttpSynthesized = replayHttp !== null
      }
      return {
        seq: i + 1,
        id: h.id,
        point_id: h.point_id,
        /* The report uses the explicit action step ID to merge entries for a single batch into one entry and a target table.
           Inferred trace steps can include earlier actions on the same asset and prevent entries from the same batch
           from being grouped together. This happened to one of 64 endpoints in testing. */
        step_id: h.step_id === null || h.step_id === undefined ? null : h.step_id,
        /* Score point metadata supplies the rule number, tier and cap for the section tables and individual entries. */
        point_rule: h.point_rule === null || h.point_rule === undefined ? null : h.point_rule,
        point_tier: h.point_tier || '',
        point_cap: Number(h.point_cap) || 0,
        point_dedup: h.point_dedup || '',
        /* Report entries and attack chain entries **must share the same score point code**.
           The UI uses it to match the two, group report entries by stage as a fallback and verify tool results by code.
           Without it, consumers rely on fuzzy matches against point_name, which break when a name changes. */
        code: h.code || '',
        stage_code: scoreStageOf({ stage_code: h.stage_code, code: h.code, target: h.target },
          h.asset_id === null || h.asset_id === undefined ? undefined : scopeOf.get(h.asset_id)),
        point_name: h.point_name || '(Deleted score point)',
        category: h.category || '',
        points: hitPoints,
        counted: counted,
        nth_of_point: seen + 1,
        target: h.target || '',
        asset_ip: h.asset_ip || '',
        gained: h.vuln_gained || '',
        vuln: h.vuln_id === null || h.vuln_id === undefined ? null : { id: h.vuln_id, title: h.vuln_title || '', cve: h.vuln_cve || null, severity: h.vuln_severity || null },
        evidence: h.evidence || '',
        note: h.note || '',
        recorded_by: h.recorded_by || '',
        recorded_at: h.recorded_at || '',
        requests: requests,
        missing_evidence: requests.length === 0,
        /* New reproduction details. These three fields let readers replay the action and verify the result. */
        replay_cmd: replayCmd,
        /* real / synthesized / template — the UI and report use this to word their guidance. A template may need editing. */
        replay_cmd_kind: replayCmdKind,
        /* Unresolved template placeholders. An empty array means the command is ready to run. */
        replay_cmd_unfilled: replayCmdKind === 'template' && replayCmdUnfilled.length > 0 ? replayCmdUnfilled : undefined,
        /* Up to 3 representative evidence screenshots for this entry or group. See #representativeShots. */
        shots: [],
        replay_http: replayHttp,
        replay_http_synthesized: replayHttpSynthesized,
        /* A legacy note may identify a request rebuilt from that day's commands or output because no original capture was retained. */
        replay_http_rebuilt: requests.length > 0 && /\u91cd\u5efa|\u6309\u5f53\u65e5.*(\u547d\u4ee4|\u56de\u663e)|\u672a\u7559\u5b58\u539f\u59cb\u6293\u5305/.test(String(requests[0].note || '')),
        /* Whether the score came from an HTTP interaction determines whether the report includes a request readers can paste.
           For other protocols (SMB/databases/tunnels), provide the command and an explanation. A synthetic HTTP request would be useless. */
        http_entry: isHttpEntry,
        /* Source of the reproduction details
             linked       —— actual capture from an explicitly linked vulnerability
             auto         —— actual capture matched by target path (needs verification)
             request      —— command-line record derived from an actual capture
             step         —— recorded command from an attack step (possibly a different action)
             synthesized  —— derived entirely from the target URL (needs verification)
             template     —— the score point's action template populated from this record */
        replay_source: requests.length > 0
          ? (capturedRequest !== '' ? (requests[0].source === 'linked' ? 'linked' : 'auto')
            : (replayCmdKind === 'from_step' ? 'step' : 'request'))
          : (replayCmdKind === 'from_step' ? 'step'
            : (replayCmdKind === 'template' ? 'template' : (replayCmd !== null || replayHttp !== null ? 'synthesized' : null))),
        /* Confirmation criteria, supporting evidence and reproduction details from SCORE_CONFIRM, keyed by code. */
        confirm: confirm,
        confirm_missing: confirm === null,
        /* Steps (with commands and output), vulnerability and credentials or entry point. An incomplete trace prevents reproduction from the report. */
        trace: trace,
        how: trace.how,
        steps: trace.steps,
        credentials: trace.credentials,
        accesses: trace.accesses,
        webshells: trace.webshells,
        tunnels: trace.tunnels,
        incomplete: trace.complete !== true,
        gaps: trace.gaps,
      }
    })

    const summary = {
      count: items.length,
      points: items.reduce((n, x) => n + (x.counted ? x.points : 0), 0),
      withRequests: items.filter((x) => x.requests.length > 0).length,
      autoMatched: items.filter((x) => x.requests.some((r) => r.source === 'auto')).length,
      missingRequests: items.filter((x) => x.missing_evidence).length,
      /* Reproducibility counts. Entries with both a step and a command versus those missing either. */
      withSteps: items.filter((x) => x.steps.length > 0).length,
      withCommands: items.filter((x) => x.steps.some((s) => String(s.tool || '').trim() !== '')).length,
      incomplete: items.filter((x) => x.incomplete).length,
      credentials: items.reduce((n, x) => n + x.credentials.length, 0),
      tunnels: items.reduce((n, x) => n + x.tunnels.length, 0),
      /* Exclude hits from self-registered or self-created accounts from the results and report. */
      selfCreatedExcluded: selfCreatedRows.length,
      /* Duplicate account or database privileges on the same asset and port add nothing once the service has reached its cap. */
      serviceCappedExcluded: serviceCappedRows.length,
      /* Exclude hits for score points the user disabled so the totals agree with the panel. */
      disabledExcluded: rows.filter((h) => Number(h.self_created) !== 1 && isDisabledRow(h)).length,
      serviceCapped: serviceCappedRows.map((h) => ({
        id: h.id, point_name: h.point_name || h.code, code: h.code,
        service: serviceLabel(h), evidence: h.evidence || '', target: h.target || '',
        points: h.points || 0, recorded_at: h.recorded_at || '',
      })),
    }
    /* ── Merge entries that share a score point and an action (the same batch of steps) and differ only by target ──────
       One action can cover 60 endpoints. Giving each a separate entry filled 64% of one test report with repetitive detail,
       making it hard to find the actual method. Merge the results into one entry with a table of targets.
       Describe the reproduction steps once and list the individual machines in the table. */
    const GROUP_MIN = Math.max(2, Number(options.groupMin) || 5)
    const stepKeyOf = (x) => (x.step_id === null || x.step_id === undefined ? '' : String(x.step_id))
    const items2 = (() => {
      const buckets = new Map()
      for (const x of items) {
        const k = x.point_id + '|' + stepKeyOf(x)
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push(x)
      }
      const out = []
      const done = new Set()
      for (const x of items) {
        if (done.has(x.id)) continue
        const k = x.point_id + '|' + stepKeyOf(x)
        const members = buckets.get(k) || [x]
        done.add(x.id)
        if (members.length < GROUP_MIN || stepKeyOf(x) === '') { out.push(x); continue }
        for (const m of members) done.add(m.id)
        /* Choose the entry with the most frequent evidence text (the mode) as the representative. The earliest entry
           may be an exception. In one test, the first of 64 endpoints used a domain administrator account.
           Basing the whole group on that entry would have made the exception look typical. */
        /* Each machine has a different IP address or hostname in its evidence, so normalize numbers before finding the mode.
           In the 64-endpoint test, the GPO entries all normalized to the same sentence, while the first entry about
           the domain administrator account remained distinct. This makes the representative reflect the majority. */
        const freq = new Map()
        const norm = (t) => String(t || '').replace(/[0-9]/g, '#')
        for (const m of members) {
          const k = norm(m.evidence)
          freq.set(k, (freq.get(k) || 0) + 1)
        }
        const rep = members.slice().sort((a, b) => (freq.get(norm(b.evidence)) || 0) - (freq.get(norm(a.evidence)) || 0)
          || String(a.recorded_at || '').localeCompare(String(b.recorded_at || '')))[0] || x
        out.push(Object.assign({}, rep, {
          is_group: true,
          group_size: members.length,
          /* Position the group at the first successful action in the batch. Using the representative's timestamp
             would shift the whole group along the chain (between #12 and #15 for the endpoint group in testing). */
          order_at: members.map((m) => String(m.recorded_at || '')).sort()[0] || rep.recorded_at,
          points: members.reduce((n, m) => n + m.points, 0),
          group_targets: members.map((m) => ({
            id: m.id, target: m.target, points: m.points, evidence: m.evidence, recorded_at: m.recorded_at,
          })),
        }))
      }
      return out
    })()

    /* ── Select up to 3 representative screenshots per score point. Match grouped entries against all member hits. ──
       A screenshot taken at the time is compelling evidence, but a batch can contain dozens of hits.
       Choose representative images per score point to keep the text readable. */
    /* ⚠️ Select screenshots by **score point**. A score point with 6 domain controllers has 6 entries.
       Selecting 3 per entry could repeat the same 3 images 6 times (we saw 58 images for 22 entries in testing).
       Choose ≤3 images in total per score point. Each entry shows only images associated with its hit.
       Attach images that have no linked hit to the first entry for that score point. */
    const pointHitIds = new Map()
    for (const x of items2) {
      if (!pointHitIds.has(Number(x.point_id))) pointHitIds.set(Number(x.point_id), [])
      const list = pointHitIds.get(Number(x.point_id))
      for (const hid of (x.is_group ? (x.group_targets || []).map((g) => g.id) : [x.id])) {
        if (list.indexOf(hid) === -1) list.push(hid)
      }
    }
    const shotPicks = this.#representativeShots(id, Array.from(pointHitIds.entries()).map(([pid, ids]) => ({
      point_id: pid, hit_ids: ids,
    })), 3)
    const shotBriefOf = (sh) => ({
      id: Number(sh.id), url: this.shotUrlOf(id, sh), label: sh.label || '', note: sh.note || '',
      kind: sh.kind || 'screenshot', mime: sh.mime || 'image/png', bytes: Number(sh.bytes) || 0,
      width: sh.width === null || sh.width === undefined ? null : Number(sh.width),
      height: sh.height === null || sh.height === undefined ? null : Number(sh.height),
      target: sh.target || '', captured_at: sh.captured_at || '', source_ref: sh.source_ref || '',
    })
    const shotTotalByPoint = new Map()
    try {
      for (const row of db.prepare('SELECT point_id, COUNT(*) AS n FROM shot GROUP BY point_id').all()) {
        if (row.point_id !== null && row.point_id !== undefined) shotTotalByPoint.set(Number(row.point_id), Number(row.n))
      }
    } catch { /* Ignore missing shot tables in older databases. */ }
    const seenPoint = new Set()
    for (const x of items2) {
      const pid = Number(x.point_id)
      const list = shotPicks.get(pid) || []
      const mine = new Set(x.is_group ? (x.group_targets || []).map((g) => g.id) : [x.id])
      const own = list.filter((sh) => sh.hit_id !== null && sh.hit_id !== undefined && mine.has(Number(sh.hit_id)))
      const pointLevel = list.filter((sh) => sh.hit_id === null || sh.hit_id === undefined)
      const isFirst = !seenPoint.has(pid)
      seenPoint.add(pid)
      x.shots = own.concat(isFirst ? pointLevel : []).map(shotBriefOf)
      x.shot_total = shotTotalByPoint.get(pid) || x.shots.length
    }
    /* Report images default to **absolute paths** so they display wherever the report is downloaded.
       For a complete package, set options.shotRef='relative' so Markdown uses `shots/xxx.png`,
       then copy the report together with shots/ from the target directory. */
    const shotRefOf = (sh) => (options.shotRef === 'relative'
      ? sh.url
      : join(this.shotsDirOf(id), String(sh.url).replace(/^shots\//, '')))

    /* ── Sort by stage (Reconnaissance → Internet-side privilege → Boundary breach → Internal-side privilege → Target system privilege), then by action time. ──
       ⚠️ ordinal is the **actual position in the chain**. As `listStages` explains, the UI uses it for ①②③
       and the report uses it for sorting. Keep the original numbering when filtering out empty stages.
       Renumbering can label stage 3 (Boundary breach) as ② on the attack chain page, report page and Markdown export.
       A discrepancy between the chain diagram and the report text undermines confidence in the report. */
    const stageRows = this.listStages(id)
    const stageOrder = new Map(stageRows.map((s, i) => [s.code, i]))
    const stageOfItem = (x) => (x.stage_code && stageOrder.has(x.stage_code) ? x.stage_code : 'internet')
    const stepSeqOf = (x) => {
      const seqs = (x.steps || []).map((s) => Number(s.seq)).filter((n) => Number.isFinite(n))
      return seqs.length > 0 ? Math.min.apply(null, seqs) : Number.MAX_SAFE_INTEGER
    }
    const ordered = items2.slice().sort((a, b) => {
      const sa = stageOrder.has(stageOfItem(a)) ? stageOrder.get(stageOfItem(a)) : 99
      const sb = stageOrder.has(stageOfItem(b)) ? stageOrder.get(stageOfItem(b)) : 99
      if (sa !== sb) return sa - sb
      const ra = String(a.order_at || a.recorded_at || '')
      const rb = String(b.order_at || b.recorded_at || '')
      if (ra !== rb) return ra.localeCompare(rb)
      return stepSeqOf(a) - stepSeqOf(b)
    })
    ordered.forEach((x, i) => { x.chain_no = i + 1 })

    /* ── Infer which earlier result each result depends on ──────────────────────────────
       Use **only text already in the database**. Combine the step details (commands, descriptions and output), credentials
       (source, acquisition method and notes) and evidence. Look for the target IP of another scored result in that text
       as a sign of a dependency (e.g. domain controller credentials from ES chat logs imply the controller entry depends on ES).
       Omit dependencies that cannot be inferred. Never invent them. */
    const ipOfTarget = (t) => {
      const m = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/.exec(String(t || ''))
      return m === null || m[1] === '127.0.0.1' ? null : m[1]
    }
    const ipsIn = (t) => {
      const out = []
      const re = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/g
      let m
      while ((m = re.exec(String(t || ''))) !== null) if (m[1] !== '127.0.0.1') out.push(m[1])
      return out
    }
    /* Match the passwords, accounts and hosts in this entry's evidence to records in the credential store. */
    const credsAllForDeps = this.listCredentials(id)
    const ownsCred = (x, c) => {
      /* ⚠️ Use only the evidence recorded for this entry. **Exclude** credentials attached by trace.
         trace matches loosely by asset or host (target 10.1.2.142 picks up all credentials whose host contains that address).
         This can falsely imply that a MySQL entry depends on a domain controller. */
      const text = [x.evidence, x.note, x.gained, x.target].join('\n')
      const sv = String(c.secret_value || '').trim()
      if (sv.length >= 6 && text.indexOf(sv) !== -1) return true
      const un = String(c.username || '').trim()
      /* Account names must be distinctive. Common English words can produce false matches. In one test,
         `default via 10.1.2.1` in boundary evidence matched a Redis credential with the username default,
         suggesting a false dependency on Redis. Require a digit, backslash or @ (e.g. an employee ID or domain account). */
      const accountLike = (v) => /[\d\\@]/.test(v) || v.length >= 10
      if (un.length >= 6 && accountLike(un) && text.indexOf(un) !== -1) {
        /* Accounts can be shared. A domain administrator account can appear in dozens of records, so also match the host.
           The credential's host must match this target or appear in its evidence. */
        const cip = ipOfTarget(c.host)
        if (cip === null) return true
        return cip === ipOfTarget(x.target) || text.indexOf(cip) !== -1
      }
      /* A host match alone proves little. Evidence for target 10.1.2.142 will naturally contain its address.
         That would match every config-leak credential on the host and once suggested that a MySQL entry
         depended on a domain controller. Require **distinctive strings** such as passwords or account names. */
      return false
    }
    /* Candidate dependencies come from addresses mentioned in this entry's evidence and **sources of matched credentials**.
       The first IP in the credential's tool/note fields usually identifies the source of the password or privilege
       (e.g. a note about a password found in ES at 10.1.2.163:9200 points to that ES host,
        while a note about a startup script from `smbclient //10.1.2.5/SYSVOL` points to the domain controller).
       Use only the first IP for precision. The tool field often mentions other assets later.
       Using them all could mistake a RabbitMQ password from an application config for a dependency on RabbitMQ. */
    for (const x of ordered) {
      /* Strong evidence is the source of a credential used here (the first IP in its tool/note fields).
         Weak evidence consists of addresses mentioned in passing. A boundary entry may list entire subnets,
                 creating spurious links such as a dependency on Redis.
         Prioritize strong evidence. If there are fewer than 3 matches, use weak evidence to fill the remaining slots. */
      const strong = new Set()
      for (const c of credsAllForDeps.filter((v) => ownsCred(x, v))) {
        const a = ipOfTarget(c.tool)
        const b = ipOfTarget(c.note)
        if (a !== null) strong.add(a)
        if (b !== null) strong.add(b)
      }
      const weakText = [x.evidence, x.note, x.target].join('\n')
      const weak = new Map()
      for (const ip of ipsIn(weakText)) weak.set(ip, (weak.get(ip) || 0) + 1)
      /* Rank weak candidates by how often this entry's evidence mentions them. Frequent mentions tend to identify key targets.
         Boundary evidence can list entire subnets, so document order may put unrelated entries first. */
      const pick = (get, size) => {
        const out = []
        for (const y of ordered) {
          if (y === x || y.point_id === x.point_id) continue
          const ip = ipOfTarget(y.target)
          if (ip === null || get(ip) === undefined) continue
          out.push({ y: y, w: size(ip) })
        }
        out.sort((a, b) => b.w - a.w)
        return out.slice(0, 3).map((v) => v.y)
      }
      const deps = pick((ip) => (strong.has(ip) ? 1 : undefined), () => 1)
      if (deps.length < 3) {
        for (const y of pick((ip) => weak.get(ip), (ip) => weak.get(ip) || 0)) {
          if (deps.length >= 3) break
          if (deps.indexOf(y) === -1) deps.push(y)
        }
      }
      x.deps = deps.map((y) => ({ no: y.chain_no, name: y.code, short: y.code, target: y.target }))
        .sort((a, b) => a.no - b.no)
      x._depIds = deps.map((y) => y.id)
    /* Environment prerequisite — flag the "Channel" (tunnel or controlled entry point) required for results beyond the internet side. */
      x.needs_channel = stageOfItem(x) !== 'internet' && (x.tunnels || []).length > 0
    }
    /* Remove both links in a circular pair (e.g. ports 445 and 389 on one domain controller share an IP and may point to each other).
       An omitted prerequisite is preferable to a contradictory chain where A depends on B and B depends on A. */
    for (const x of ordered) {
      const kept = (x.deps || []).filter((d) => {
        const y = ordered.find((v) => v.chain_no === d.no)
        return y === undefined || (y._depIds || []).indexOf(x.id) === -1
      })
      x.deps = kept
    }
    for (const x of ordered) delete x._depIds

    /* ── Classify reproduction details for the index and choose whether the report shows a request or command line ────
       · http    —— a captured request or one rebuilt for an HTTP entry point, suitable for replay in Burp / Yakit
       · cli     —— the actual command recorded at the time, runnable in a terminal (Burp/Yakit do not support the protocol)
       · method  —— only the standard procedure for this score point survives. Describe it without inventing a command. */
    const looksLikeHttpTarget = (t) => /^https?:\/\//i.test(String(t || '').trim())
    for (const x of ordered) {
      const captured = x.requests.length > 0 && String(x.requests[0].request || '').trim() !== ''
      /* ⚠️ Include a request only for an http(s) target or an actual capture.
         Otherwise an unrelated curl command for the same asset could produce a synthetic request for a tunnel or database.
         We saw `POST / HTTP/1.1` with a body of `-`, which reproduced nothing in Yakit. */
      const httpOk = (captured
        || (looksLikeHttpTarget(x.target) && x.replay_http !== null && x.replay_http !== undefined))
      /* Prefer a recorded command. A template is runnable only when every placeholder has a value. */
      const unfilled = x.replay_cmd_unfilled || []
      const cmdOk = x.replay_cmd !== null && x.replay_cmd !== undefined && String(x.replay_cmd).trim() !== ''
        && (x.replay_cmd_kind !== 'template' || unfilled.length === 0)
      x.repro_kind = httpOk ? 'http' : (cmdOk ? 'cli' : 'method')
      x.repro_http_captured = captured
      /* For non-HTTP protocols, explain why Burp/Yakit cannot send SMB, database or NFS traffic. */
      const cmd = String(x.replay_cmd || '')
      x.repro_nonhttp = x.repro_kind === 'cli'
        && /atexec|nxc |smbclient|impacket|secretsdump|mysql|redis-cli|showmount|mount |winrm|proxychains/.test(cmd)
    }

    /* Group **merged** entries and their combined scores by stage for both the UI and the report body. */
    let cumulative = 0
    const stages = stageRows.map((st) => {
      const sItems = ordered.filter((x) => stageOfItem(x) === st.code)
      const pts = sItems.reduce((n, x) => n + (x.counted ? x.points : 0), 0)
      cumulative += pts
      return { code: st.code, name: st.name, color: st.color, goal: st.goal, transition: st.transition,
        ordinal: st.ordinal, points: pts, cumulative: cumulative, items: sItems }
    }).filter((st) => st.items.length > 0)

    /* ── Markdown for copying, downloading or direct delivery by an agent ──────────────────────────
       Organize the report around how readers can reproduce the results. The completeness of the records is secondary.
         ⓪ Summary, score reconciliation and reproduction index (the reviewer's starting point)
         ① Prerequisites (channels, credentials, tool access and tool limitations)
         ② Attack chain (in dependency order, with prerequisites marked)
         ③ Entry details (reproduction details first, then the target table and evidence index)
         ④ Score point descriptions (give criteria and evidence requirements once per score point)
         ⑤ Appendix (reconcile assets, records and scores)
       ⚠️ Two length rules apply. Preserve the full request body for replay in Yakit. Truncation prevents replay.
       The response body is for verification only. Limit it to 1000 characters and show its length. */
    const md = []
    const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳']
    const AGENT_LABEL = (a) => ROLE_TITLES[a] || a || 'Unspecified role'
    const oneLine = (t, n) => privacy.text(t).replace(/\s*\n+\s*/g, ' ').trim().slice(0, n || 300)
    const shortName = (x) => POINT_SHORT_NAME[x.code] || x.point_name || x.code
    /* Early records contain `-&gt;` from form escaping. Restore `->` for readability in the report's target column. */
    /* Show only the first machine and count for grouped entries. A list of 64 machines would overwhelm the index. */
    const targetBrief = (x) => (x.is_group
      ? String(x.target || '') + ' (' + x.group_size + ' targets total)'
      : unesc(x.target))
    const unesc = (t) => String(t === null || t === undefined ? '' : t)
      .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    const block = (lang, text) => { md.push('```' + lang, (lang === 'bash' ? redactCommand(text) : privacy.text(text)).replace(/\r/g, '').trim(), '```', '') }
    /* Clip at a sentence or clause boundary. A plain slice can leave a fragment such as "...three backends in rotation (". */
    const clipText = (t, n) => {
      const s0 = oneLine(t, n)
      if (s0.length < n) return s0
      for (const sep of ['。', '；', '）', ')', '，']) {
        const i = s0.lastIndexOf(sep)
        if (i > n * 0.5) return s0.slice(0, i + 1)
      }
      return s0
    }
    const targetName = (meta && meta.target_name) || id
    const httpCount = ordered.filter((x) => x.repro_kind === 'http').length
    const cliCount = ordered.filter((x) => x.repro_kind === 'cli').length
    const methodCount = ordered.filter((x) => x.repro_kind === 'method').length

    md.push('# ' + targetName + ' · Red team findings and reproduction report', '')
    md.push(PRIVACY_NOTICE, '', '> This report covers **scored findings** only. It lists the criteria and evidence references in dependency order.', '')

    /* ── ⓪ Summary and reconciliation ────────────────────────────────────── */
    md.push('## 0. Summary and reconciliation', '')
    const shotItems = ordered.filter((x) => (x.shots || []).length > 0)
    const shotTotal = ordered.reduce((n, x) => n + (x.shots || []).length, 0)
    const shotReal = ordered.reduce((n, x) => n + (x.shots || []).filter((v) => v.kind !== 'card').length, 0)
    md.push('| Total score | Scored entries | HTTP records | Command-line reproductions | Other methods | Evidence screenshots |', '| --- | --- | --- | --- | --- | --- |')
    md.push('| **' + summary.points + ' pts** | ' + ordered.length + ' | ' + httpCount
      + ' | ' + cliCount + ' | ' + methodCount + ' | ' + shotTotal + ' (entries with screenshots · ' + shotItems.length
      + ')' + (shotReal < shotTotal ? ' (original captures · ' + shotReal + ', remaining images generated from records)' : '') + ' |', '')
    md.push('### 0.1 Score point breakdown', '')
    md.push('| Score point | Hits | Points awarded | Cap per score point |', '| --- | --- | --- | --- |')
    const byPoint = new Map()
    for (const x of ordered) {
      const k = x.code
      if (!byPoint.has(k)) byPoint.set(k, { code: k, name: shortName(x), hits: 0, points: 0, cap: x.point_cap })
      const rec = byPoint.get(k)
      rec.hits += x.is_group ? x.group_size : 1
      rec.points += x.points
    }
    for (const rec of Array.from(byPoint.values()).sort((a, b) => b.points - a.points)) {
      md.push('| ' + rec.name + ' (`' + rec.code + '`) | ' + rec.hits + ' | +' + rec.points + ' pts | '
        + (Number(rec.cap) > 0 ? Number(rec.cap) + ' pts' + (rec.points >= Number(rec.cap) ? ' (cap reached)' : '') : '—') + ' |')
    }
    md.push('')
    md.push('### 0.2 Reconciling records and scores', '')
    md.push('- Database records **' + rows.length + '** → scored hits **' + summary.count + '**'
      + ' → report entries **' + ordered.length + '** after grouping identical actions (one entry and a target list per batch).'
      + ' Excluded from scoring **' + (summary.selfCreatedExcluded + summary.serviceCappedExcluded + summary.disabledExcluded)
      + '** (see below).')
    if (summary.serviceCappedExcluded > 0) {
      md.push('- Duplicate account or database privileges excluded for the same asset and port · ' + summary.serviceCappedExcluded
        + '. Only the highest privilege on a service counts. See Appendix 5.2.')
    }
    if (summary.selfCreatedExcluded > 0) md.push('- Self-registered or self-created accounts excluded · ' + summary.selfCreatedExcluded + '. Only access to existing accounts owned by others counts.')
    if (summary.disabledExcluded > 0) md.push('- Records excluded because the score point was disabled · ' + summary.disabledExcluded + '.')
    const corrected = reportRows.filter((h) => /\u6821\u6b63/.test(String(h.note || '')))
    if (corrected.length > 0) {
      md.push('')
      md.push('> **Tier corrections** · Entries downgraded during final review · ' + corrected.length + '. '
        + 'The table shows **corrected** scores (original panel total 16180, corrected total 16090).', '')
      for (const h of corrected) {
        md.push('- `' + (h.target || '') + '`　' + (h.point_name || h.code) + '　→ **' + (h.points || 0) + ' pts**　'
          + oneLine(h.note, 200))
      }
    }
    md.push('')
    md.push('### 0.3 Reproduction index', '')
    md.push('| # | Score point | Points | Target | Prerequisites | Reproduction method |', '| --- | --- | --- | --- | --- | --- |')
    for (const x of ordered) {
      const dep = (x.deps || []).map((d) => '#' + d.no).join('、')
      const entry = x.repro_kind === 'http' ? 'Burp / Yakit request (§3.' + x.chain_no + ')'
        : (x.repro_kind === 'cli' ? 'Command line (§3.' + x.chain_no + ')' : 'Method (§3.' + x.chain_no + ')')
      md.push('| ' + x.chain_no + ' | ' + shortName(x) + ' | +' + x.points + ' | `' + oneLine(targetBrief(x), 60) + '` | '
        + (dep === '' ? (x.needs_channel ? 'Channel (§1.1)' : '—') : dep) + ' | ' + entry + ' |')
    }
    md.push('')

    /* ── ① Prerequisites for reproduction ─────────────────────────────────── */
    const tunnelsAll = this.listTunnels(id)
    const shellsAll = this.listWebshells(id)
    const credsAll = credsAllForDeps
    /* Use ownsCred again to find credentials mentioned in the evidence. Include all credentials for scored hosts.
       The broader asset match in trace would also list unrelated API tokens as prerequisites. */
    const scoredHosts = new Set(ordered.map((x) => ipOfTarget(x.target)).filter((v) => v !== null))
    const referencedCred = new Set()
    for (const x of ordered) for (const c of credsAll.filter((v) => ownsCred(x, v))) referencedCred.add(String(c.id))
    for (const c of credsAll) {
      const ip = ipOfTarget(c.host)
      if (ip !== null && scoredHosts.has(ip)) referencedCred.add(String(c.id))
    }
    const credRank = (c) => {
      const p = String(c.privilege || '')
      if (/domain-admin/.test(p)) return 0
      if (/local-admin|domain-admin|admin/.test(p)) return 1
      if (/db-|redis|mysql|system/.test(p)) return 2
      if (/sso|sharekey|api/.test(p)) return 3
      return 9
    }
    /* Exclude unverified, failed or archival-only candidates. Listing them as usable credentials would mislead readers. */
    const usablePool = credsAll.filter((c) => !/\u672a\u901a\u8fc7|\u672a\u9a8c\u8bc1|\u4ec5\u7559\u6863|\u4e0d\u53ef\u4f5c\u4e3a\u6709\u6548\u51ed\u636e|unknown/.test(String(c.note || '') + String(c.privilege || '')))
    const usefulCreds = usablePool
      .filter((c) => referencedCred.has(String(c.id)))
      .slice()
      .sort((a, b) => (referencedCred.has(String(b.id)) ? 1 : 0) - (referencedCred.has(String(a.id)) ? 1 : 0)
        || credRank(a) - credRank(b))
      .slice(0, 12)
    md.push('---', '')
    md.push('## 1. Prerequisites for reproduction', '')
    md.push('> The reproduction methods below depend on the setup in this section.', '')
    md.push('### 1.1 Channels', '')
    if (tunnelsAll.length === 0) {
      md.push('No tunnels are registered for this target. Internal entries require a separate connection to the target.', '')
    } else {
      for (const t of tunnelsAll) {
        md.push('- **' + (t.kind || 'Tunnel') + '** · Listening on `' + (t.listen || '') + '`　Entry `' + (t.entry || '') + '`'
          + (t.entry_kind ? '（entry_kind=' + t.entry_kind + '）' : '')
          + (t.reach ? '　Reachable networks ' + t.reach : '')
          + (String(t.status || '') !== '' ? '　Status ' + t.status : ''))
        if (t.command) md.push('  - Startup command')
        if (t.command) block('bash', t.command)
        if (t.note) md.push('  - Note · ' + clipText(t.note, 320))
      }
    }
    if (shellsAll.length > 0) {
      md.push('')
      md.push('**WebShell / session entry points**', '')
      for (const w of shellsAll) {
        md.push('- `' + (w.url || '') + '`　' + (w.shell_type || '') + (w.pass_key ? '　Connection password `' + MASK + '`' : '')
          + (String(w.status || '') !== '' ? '　Status ' + w.status : '') + (w.note ? '　' + clipText(w.note, 200) : ''))
      }
      md.push('')
    }
    md.push('### 1.2 Credentials', '')
    if (usefulCreds.length === 0) {
      md.push('No credentials are registered for this target.', '')
    } else {
      md.push('| Target | Account | Privilege | Source | Acquisition method |', '| --- | --- | --- | --- | --- |')
      for (const c of usefulCreds) {
        md.push('| `' + oneLine(c.host, 40) + '` | `' + oneLine(c.username, 40) + '` | ' + oneLine(c.privilege || '—', 30)
          + ' | ' + oneLine(c.source || '—', 40) + ' | `' + oneLine(redactCommand(c.tool || '—'), 120) + '` |')
      }
      md.push('')
    }
    md.push('### 1.3 Tool setup', '')
    md.push('- **Burp Suite**: Settings → Network → Connections → SOCKS proxy: `127.0.0.1:<tunnel port>`, '
      + 'and check "Use SOCKS proxy for DNS lookups".', '')
    md.push('- **Yakit**: configure the same SOCKS5 (with auth) under "Downstream proxy / chain proxy", '
      + 'The redacted values in this report cannot be used for authentication.', '')
    md.push('- **Command line**: prefix `proxychains4 -q -f <proxychains config>` before impacket / nxc / smbclient / mysql / redis-cli and similar commands; '
      + 'for HTTP you can also use `curl --socks5-hostname <account>:<password>@127.0.0.1:<port>`.', '')
    md.push('### 1.4 Tool capabilities and limitations', '')
    md.push('| Target type | Protocol | Recommended tools |', '| --- | --- | --- |')
    md.push('| Web applications, admin consoles and REST APIs (including internal services) | HTTP / HTTPS | Burp Suite, Yakit (via an upstream SOCKS proxy) |')
    md.push('| WebShell / tunnel | HTTP / WebSocket | Behinder, Godzilla, suo5 (see §1.1) |')
    md.push('| Windows hosts, domain controllers and shares | SMB / RPC / WinRM | `impacket-atexec`, `nxc`, `smbclient`, `evil-winrm`, pywinrm (via proxychains) |')
    md.push('| Databases | MySQL / Redis / PostgreSQL | `mysql`, `redis-cli`, `psql` (via proxychains) |')
    md.push('| File shares | NFS | `showmount`, `mount -t nfs4` (via proxychains or a controlled host) |')
    md.push('')
    md.push('> Burp / Yakit can only replay HTTP(S) and WebSocket traffic. Command records for SMB, WinRM, databases and NFS '
      + 'are provided for reference only.', '')

    /* ── ② Attack chain (in dependency order) ──────────────────────────────── */
    md.push('---', '')
    md.push('## 2. Attack chain (in dependency order)', '')
    md.push('> Entries are numbered in document order, by stage ① → ⑤ and then by time within each stage. The `Prerequisites` column lists the findings each step depends on. '
      + 'Stages have a fixed order by score point type, so a prerequisite **may have a higher number than the current entry** (for example, a boundary breach may depend on domain controller access in #16). '
      + 'Use the entry number to find it.', '')
    md.push('| # | Score point | Points | Target | Prerequisites |', '| --- | --- | --- | --- | --- |')
    for (const x of ordered) {
      const dep = (x.deps || []).map((d) => '#' + d.no + ' ' + (POINT_SHORT_NAME[d.name] || d.name)).join('、')
      md.push('| ' + x.chain_no + ' | ' + shortName(x) + ' | +' + x.points + ' | `' + oneLine(targetBrief(x), 60) + '` | '
        + (dep === '' ? (x.needs_channel ? 'Channel (§1.1)' : '—') : dep) + ' |')
    }
    md.push('')
    for (const st of stages) {
      md.push('- ' + st.name + ' · Entries ' + st.items.length + ' · +' + st.points + ' pts (running total +' + st.cumulative + ' pts)')
    }
    md.push('')

    /* ── ③ Entry details ──────────────────────────────────────────────────── */
    md.push('---', '')
    md.push('## 3. Entry details', '')
    md.push('> Entries follow attack chain stages ① → ⑤, preserving each stage’s position in the chain. Actions appear in chronological order within each stage. '
      + 'Each `3.N` number matches the corresponding entry in the reproduction index.', '')
    let lastStage = null
    for (const x of ordered) {
      const st = stageOfItem(x)
      if (st !== lastStage) {
        lastStage = st
        const sr = stages.find((v) => v.code === st)
        if (sr !== undefined) {
          const circled = (CIRCLED[sr.ordinal - 1] || '')
          md.push('## ' + circled + ' ' + sr.name + ' (entries ' + sr.items.length + ' · +' + sr.points + ' pts)', '')
        }
      }
      const depTxt = (x.deps || []).map((d) => '#' + d.no + ' ' + (POINT_SHORT_NAME[d.name] || d.name)
        + '（`' + oneLine(d.target, 40) + '`）').join('、')
      md.push('### 3.' + x.chain_no + ' ' + shortName(x) + ' · `' + oneLine(targetBrief(x), 80) + '`　**+' + x.points + ' pts**', '')
      md.push('- **Score point** · ' + (x.point_name || '') + '　`' + x.code + '`'
        + (x.point_rule ? '　Rule ' + x.point_rule : '')
        + (x.point_tier ? '　Tier ' + oneLine(x.point_tier, 40) : '')
        + (Number(x.point_cap) > 0 ? '　Cap per score point ' + x.point_cap + ' pts' : ''))
      if (x.is_group) md.push('- **This entry covers ' + x.group_size + ' targets** (one batch action, with each host listed in the target table below)')
      if (x.gained) md.push('- **Access or data obtained** · ' + oneLine(x.gained, 120))
      if (x.is_group) {
        const list = (x.group_targets || []).map((g) => '`' + g.target + '`')
        md.push('- **Result** · The same action produced the same result on all ' + x.group_size + ' targets ('
          + list[0] + ' … ' + list[list.length - 1] + '). See the table below and the evidence index for each host’s output.')
      } else if (x.evidence) {
        md.push('- **Result** · ' + oneLine(x.evidence, 400))
      }
      if (x.confirm && x.confirm.need) md.push('- **Confirmation criteria** · ' + oneLine(x.confirm.need, 160))
      md.push('- **Prerequisites** · ' + (depTxt !== '' ? depTxt : (x.needs_channel ? 'Channel (see §1.1)' : 'None (start of chain)')))
      md.push('')

      /* Reproduction details use ① a replayable HTTP request, ② a command line or ③ a description of the method. */
      md.push('#### Reproduction', '')
      if (x.repro_kind === 'http') {
        const lead = (x.repro_http_captured && x.replay_http_rebuilt !== true)
          ? '**Original request** (captured at the time, authentication details hidden)'
          : (x.repro_http_captured
              ? '**Reconstructed request** (rebuilt from the recorded command and output because the original bytes were not retained)'
              : '**Equivalent request** (derived from the command that ran at the time because no original capture was saved)')
        md.push(lead + '：', '')
        block('http', x.replay_http)
        if (x.requests.length > 0 && x.requests[0].response) {
          const full = String(x.requests[0].response)
          md.push('**Server response** (' + (x.requests[0].status === null || x.requests[0].status === undefined
            ? 'status not recorded' : 'HTTP ' + x.requests[0].status) + ')', '')
          md.push('```http', full.replace(/\r/g, '').trim().slice(0, 1000)
            + (full.length > 1000 ? '\n… (' + full.length + ' characters in total, full response in the evidence store)' : ''), '```', '')
        }
        if (x.requests.length > 1) md.push('> Additional requests in the evidence store · ' + (x.requests.length - 1) + '.', '')
        /* Include the equivalent curl command for readers who prefer the command line to Repeater. */
        if (x.replay_cmd !== null && x.replay_cmd !== undefined && String(x.replay_cmd).trim() !== '') {
          md.push('**Command-line record** (redacted)', '')
          block('bash', x.replay_cmd)
        }
      }
      if (x.repro_kind === 'cli') {
        const lead = (x.replay_cmd_kind === 'real' || x.replay_cmd_kind === 'linked')
          ? '**Command line** (the actual command recorded for this action, with sensitive data redacted)'
          : (x.replay_cmd_kind === 'synthesized' ? '**Command-line record** (derived from the request above, with the same address and method)'
            : '**Command line** (from the attack steps recorded at the time)')
        md.push(lead + '：', '')
        block('bash', x.replay_cmd)
        if (x.repro_nonhttp) {
          md.push('> This action used SMB, RPC, a database protocol or a file-sharing protocol that Burp and Yakit cannot replay directly. '
            + 'Just use proxychains as in §1.3 to run over the tunnel.', '')
        }
      }
      if (x.repro_kind === 'method') {
        md.push('**Reproduction method** · ' + ((x.confirm && x.confirm.replay)
          ? oneLine(x.confirm.replay, 200)
          : 'Repeat the same action on the target according to the criteria for this score point and save the output.'), '')
        if ((x.steps || []).length > 0) {
          md.push('> The action log below summarizes what happened. The command was not saved separately. Use the recorded action to reproduce the result on the target.', '')
        }
      }

      /* Screenshots make evidence easier to assess. Clearly mark kind=card images as generated so readers can distinguish them from live captures. */
      if ((x.shots || []).length > 0) {
        const shotNote = []
        if (x.shot_total > x.shots.length) shotNote.push('of ' + x.shot_total + ' images for this score point, ' + x.shots.length + ' shown')
        if (x.is_group) shotNote.push('group of ' + x.group_size + ' targets')
        md.push('**Evidence screenshots' + (shotNote.length > 0 ? ' (' + shotNote.join(', ') + ')' : '') + '**', '')
        for (const sh of x.shots) {
          const alt = String(sh.label || ('Evidence ' + sh.id)).replace(/[\[\]]/g, '')
          md.push('![' + alt + '](' + shotRefOf(sh) + ')', '')
          const cap = []
          if (sh.label) cap.push(sh.label)
          else if (sh.target) cap.push('`' + sh.target + '`')
          if (sh.kind === 'card') cap.push('**Evidence excerpt generated from the records for that day, distinct from an original screenshot**')
          if (sh.captured_at) cap.push(String(sh.captured_at).replace('T', ' ').slice(0, 16))
          if (sh.source_ref) cap.push('Original file `' + oneLine(sh.source_ref, 120) + '`')
          if (sh.note) cap.push(oneLine(sh.note, 160))
          if (cap.length > 0) md.push('> ' + cap.join('　·　'), '')
        }
        md.push('')
      } else if (Number(x.shot_total) > 0) {
        /* If an earlier entry already displays the representative screenshots for this score point, direct readers there. */
        md.push('> See the representative screenshots for this score point. The evidence store contains ' + x.shot_total + ' images for it, and the report shows up to 3 per score point.', '')
        md.push('')
      }

      /* Target table for grouped entries, with one row of evidence per host. */
      if (x.is_group) {
        md.push('**Target table (' + x.group_size + ' hosts, see the evidence index for individual responses)**', '')
        md.push('| # | Target | Result | Points |', '| --- | --- | --- | --- |')
        const brief = (ev) => {
          const m = /（([^）]{1,60})）/.exec(String(ev || ''))
          if (m !== null) return oneLine(m[1], 60)
          return oneLine(ev, 80)
        }
        ;(x.group_targets || []).forEach((g, gi) => {
          md.push('| ' + (gi + 1) + ' | `' + g.target + '` | ' + brief(g.evidence) + ' | +' + g.points + ' |')
        })
        const extra = summary.serviceCapped.filter((c) => c.code === x.code)
        if (extra.length > 0) {
          md.push('')
          md.push('> Additional hosts with the same privileges · ' + extra.length + '. The **score point cap** prevented these hosts from earning more points. For reference, see '
            + extra.map((c) => '`' + c.target + '`').join(', ') + ' in Appendix 5.2.', '')
        }
        md.push('')
      }

      /* Action log, including the actual commands and output. */
      const evFiles = Array.from(new Set((x.steps || []).map((s) => String(s.evidence_ref || '').trim()).filter((v) => v !== '')))
      if ((x.steps || []).length > 0 || x.how || x.vuln || evFiles.length > 0) {
        md.push('#### Action log', '')
        if (x.how) md.push('> ' + oneLine(x.how, 240), '')
        ;(x.steps || []).forEach((s, si) => {
          md.push('**' + (si + 1) + '. ' + oneLine(s.title || '(Untitled action)', 80) + '**'
            + (s.agent ? '　—　' + AGENT_LABEL(s.agent) : '')
            + (s.inferred ? '　·　(inferred from the same asset)' : ''))
          if (s.detail) md.push('- ' + oneLine(s.detail, 400))
          if (s.result) md.push('- Output · ' + oneLine(s.result, 300))
          if (s.tool && String(s.tool).trim() !== String(x.replay_cmd || '').trim()) {
            md.push('- Command')
            md.push('  ```bash', '  ' + privacy.text(redactCommand(s.tool)).replace(/\r/g, '').trim().slice(0, 1500), '  ```')
          }
          if (s.evidence_ref) md.push('- Evidence · `' + oneLine(s.evidence_ref, 200) + '`')
        })
        md.push('')
      }
      /* List only credentials actually used for this entry. The trace view in the UI includes all credentials for the same asset.
         Listing unrelated API tokens in the report would undermine its credibility. */
      const itemCreds = credsAll.filter((c) => ownsCred(x, c)
        || (ipOfTarget(c.host) !== null && ipOfTarget(c.host) === ipOfTarget(x.target)))
      if (itemCreds.length > 0) {
        md.push('**Credentials** · ' + itemCreds.map((c) => '`' + (c.host || '') + '` ' + (c.username || '—')
          + (c.privilege ? ' (' + c.privilege + ')' : '') + '　Source · ' + (c.source || 'Unspecified')).join('<br>'), '')
      }
      if ((x.webshells || []).length > 0) {
        md.push('**WebShell**：' + x.webshells.map((w) => '`' + (w.url || '') + '`　' + (w.shell_type || '')
          + (w.pass_key ? '　Key `' + MASK + '`' : '')).join('<br>'), '')
      }
      if ((x.tunnels || []).length > 0) {
        md.push('**Channels** · ' + x.tunnels.map((t) => '`' + (t.kind || '') + '` listening on `' + (t.listen || '')
          + '`').join('<br>'), '')
      }
      const meta2 = []
      if (x.vuln) meta2.push('Vulnerability · ' + (x.vuln.cve ? x.vuln.cve + ' ' : '') + oneLine(x.vuln.title, 80))
      if (x.recorded_at) meta2.push('Obtained ' + String(x.recorded_at).replace('T', ' ').slice(0, 16)
        + (x.recorded_by ? '（' + AGENT_LABEL(x.recorded_by) + '）' : ''))
      if (Number(x.point_cap) > 0) {
        const used = byPoint.get(x.code) ? byPoint.get(x.code).points : x.points
        meta2.push('Score point usage · ' + used + '/' + x.point_cap + ' pts')
      }
      if (meta2.length > 0) md.push('> ' + meta2.join('　·　'), '')
      md.push('')
    }

    /* ── ④ Score point descriptions (state the criteria and evidence requirements once) ─── */
    md.push('---', '')
    md.push('## 4. Score point descriptions', '')
    md.push('> These rules apply throughout the report. Count only the highest privilege once (G1), score data findings separately (G2), '
      + 'apply caps per defending organization (G3), count endpoints and devices individually (G4) and follow G7 for supporting evidence.', '')
    md.push('| Score point | Rule / tier | Confirmation criteria | Required evidence | Standard reproduction procedure |', '| --- | --- | --- | --- | --- |')
    for (const rec of Array.from(byPoint.values()).sort((a, b) => b.points - a.points)) {
      const c = scoreConfirmOf(rec.code) || {}
      const sample = ordered.find((x) => x.code === rec.code) || {}
      md.push('| ' + rec.name + '（`' + rec.code + '`） | '
        + (sample.point_rule ? 'Rule ' + sample.point_rule + '　' : '') + oneLine(sample.point_tier || '—', 50) + ' | '
        + oneLine(c.need || '—', 160) + ' | ' + oneLine(c.proof || '—', 160) + ' | '
        + '`' + oneLine(c.replay || '—', 140) + '` |')
    }
    md.push('')

    /* ── ⑤ Appendix ────────────────────────────────────────────────────────── */
    /* For reconciliation, include assets linked explicitly to hits or steps ∪ **assets matching scored target IPs**.
       Most hits record only the target address and omit asset_id.
       Using asset_id alone would leave too few assets in the appendix for reviewers to reconcile the scores. */
    const assetsTouched = new Set(
      ordered.flatMap((x) => [x.asset_id, ...(x.steps || []).map((s) => s.asset_id)])
        .filter((v) => v !== null && v !== undefined),
    )
    const targetIps = Array.from(new Set(ordered.map((x) => ipOfTarget(x.target)).filter((v) => v !== null)))
    if (targetIps.length > 0) {
      const phIp = targetIps.map(() => '?').join(',')
      for (const a of db.prepare('SELECT id FROM asset WHERE ip IN (' + phIp + ')').all(...targetIps)) assetsTouched.add(a.id)
    }
    const assetsTouchedList = Array.from(assetsTouched)
    if (assetsTouchedList.length > 0) {
      const ph = assetsTouchedList.map(() => '?').join(',')
      const rowsA = db.prepare(`SELECT a.id, a.ip, a.primary_name, a.discovered_at, a.first_seen, a.last_seen,
          a.test_status, a.priority, COALESCE(a.scope, (${SCOPE_SQL})) AS scope
        FROM asset a WHERE a.id IN (${ph}) ORDER BY a.discovered_at, a.id`).all(...assetsTouchedList)
      md.push('---', '')
      md.push('## 5. Appendix', '')
      md.push('### 5.1 Assets in this report and when they were discovered', '')
      md.push('| Asset | Name | Network | Discovery time | Last seen |')
      md.push('| --- | --- | --- | --- | --- |')
      for (const a of rowsA) {
        md.push('| `' + (a.ip || '') + '` | ' + (a.primary_name || '—')
          + ' | ' + (a.scope === 'internal' ? 'Internal' : 'External')
          + ' | ' + (a.discovered_at ? String(a.discovered_at).replace('T', ' ').slice(0, 19) : '—')
          + ' | ' + (a.last_seen ? String(a.last_seen).replace('T', ' ').slice(0, 19) : '—') + ' |')
      }
      md.push('')
    }
    if (summary.serviceCapped.length > 0) {
      md.push('### 5.2 Unscored duplicates (service cap reached)', '')
      md.push('| Target | Score point | Recorded points | Recorded at |', '| --- | --- | --- | --- |')
      for (const c of summary.serviceCapped) {
        md.push('| `' + (c.target || c.service || '') + '` | ' + (c.point_name || c.code) + ' | '
          + (c.points || 0) + ' | ' + String(c.recorded_at || '').replace('T', ' ').slice(0, 16) + ' |')
      }
      md.push('')
    }
    return privacy.copy({ items: items2, stages, summary, markdown: md.join('\n'), target: targetName })
  }

  /**
   * Flatten score_hit into a chronological chain of scoring events, omitting routine information gathering.
   * The score chain view on the Attack chain page uses this list.
   */
  scoreChain(id, f = {}) {
    const db = this.db(id)
    const limit = Math.min(Number(f.limit) || 500, 2000)
    const items = db.prepare(`SELECT h.id, h.point_id, h.asset_id, h.vuln_id, h.step_id, h.target,
        h.evidence, h.note, h.self_created, h.port, h.recorded_by, h.recorded_at,
        p.code, p.name AS point_name, p.category, p.points AS point_default, p.points, p.enabled, h.points AS hit_points, h.multiplier, h.stage_code,
        a.ip AS asset_ip, v.title AS vuln_title, v.cve AS vuln_cve
      FROM score_hit h
      LEFT JOIN score_point p ON p.id = h.point_id
      LEFT JOIN asset a ON a.id = h.asset_id
      LEFT JOIN vuln v ON v.id = h.vuln_id
      ORDER BY h.recorded_at, h.id LIMIT ?`).all(limit)
    /* Attribute each hit to ① its explicitly linked step or ② the closest step on the same asset (marked as inferred). */
    const stepById = new Map(db.prepare('SELECT id, seq, stage, title, detail, asset_id, point_id, recorded_at FROM attack_step').all().map((x) => [x.id, x]))
    const stepsByAsset = new Map()
    for (const st of stepById.values()) {
      if (st.asset_id === null || st.asset_id === undefined) continue
      if (!stepsByAsset.has(st.asset_id)) stepsByAsset.set(st.asset_id, [])
      stepsByAsset.get(st.asset_id).push(st)
    }
    for (const list of stepsByAsset.values()) list.sort((a, b) => String(a.recorded_at).localeCompare(String(b.recorded_at)))
    for (const it of items) {
      let step = it.step_id !== null && it.step_id !== undefined ? stepById.get(it.step_id) : undefined
      let inferred = false
      if (step === undefined) {
        step = Array.from(stepById.values()).find((x) => x.point_id === it.point_id && x.asset_id === it.asset_id)
      }
      if (step === undefined && it.asset_id !== null && it.asset_id !== undefined) {
        const cands = (stepsByAsset.get(it.asset_id) || []).filter((x) => String(x.recorded_at) <= String(it.recorded_at))
        if (cands.length > 0) { step = cands[cands.length - 1]; inferred = true }
      }
      it.action = step === undefined ? null : { id: step.id, seq: step.seq, stage: step.stage, title: step.title, detail: step.detail }
      it.action_inferred = inferred
    }
    /* Use the same scoring rules as listScorePoints so that the report and panel agree.
       ① Keep records of self-registered and self-created accounts but award no points.
       ② Apply each score point’s dedup_scope. Count only the highest score per target, system or service, or sum device and card counts.
       ③ Apply each rule’s cap using rule + cap. Ignore any excess points. */
    const chainMeta = loadScoreMeta(db)
    const chainNames = loadAssetNames(db)
    /* **Use the tier recorded on the hit first**. A merged score point can have several tiers (e.g. administrator 50 / standard 10).
       The scoreChain query uses hit_points and point_default to distinguish the two columns. Without aliases,
       p.points would mask h.points and the Attack chain page would assign the wrong tier. */
    const chainPointsOf = (it) => hitPointsOf({
      points: Number(it.hit_points) || Number(it.point_default) || 0,
      multiplier: it.multiplier,
      code: it.code,
    })
    const chainEval = evaluateScoreBoard(db, items.map((it) => Object.assign({}, it, { points: chainPointsOf(it) })),
      { meta: chainMeta, names: chainNames, enabledOnly: true })
    const cappedChain = { items: chainEval.items }
    const capFlagById = chainEval.byId
    const seenOf = new Map()
    for (const it of items) {
      it.self_created = Number(it.self_created) === 1
      const flag = capFlagById.get(it.id)
      it.capped = flag !== undefined && flag.capped === true
      it.port = normalizePort(it.port) ?? parseTargetPort(it.target)
      const meta = chainMeta.get(String(it.code)) || {}
      it.service = meta.dedup_scope === 'none' ? null : serviceLabel(it)
      it.capped_reason_kind = flag === undefined ? null : flag.capped_reason_kind
      it.rule = meta.rule ?? null
      it.rule_cap = meta.cap || 0
      /* Expose the value of the hit’s tier, falling back to the default for this score point. */
      it.point_default = Number(it.point_default) || 0
      it.points = chainPointsOf(it)
      it.capped_reason = it.capped
        ? scoreCapReasonText(Object.assign({}, it, { rule_cap: meta.cap || 0 }), flag.capped_by_points)
        : null
      const seen = seenOf.get(it.point_id) || 0
      if (!it.self_created && !it.capped) seenOf.set(it.point_id, seen + 1)
      it.nth_of_point = seen + 1
      /* Ignore hits for disabled score points, matching the enabledOnly setting in the panel and report. */
      it.counted = it.self_created !== true && it.capped !== true && !chainEval.disabledIds.has(it.id)
    }
    /* Group hits by score point to show which score points are still missing. */
    const points = db.prepare('SELECT id, code, name, category, points, enabled FROM score_point ORDER BY sort_order, id').all()
    const hitPointIds = new Set(items.map((x) => x.point_id))
    const achieved = points.filter((p) => hitPointIds.has(p.id) && p.enabled === 1)
    const missing = points.filter((p) => !hitPointIds.has(p.id) && p.enabled === 1)
    /* ── Attack chain grouped into five stages by attack surface, with a running score ─── */
    const assetIds = Array.from(new Set(items.map((x) => x.asset_id).filter((v) => v !== null && v !== undefined)))
    const assetInfo = new Map()
    if (assetIds.length > 0) {
      const ph = assetIds.map(() => '?').join(',')
      const rows = db.prepare(`SELECT a.id, a.ip, a.segment_cidr, COALESCE(a.scope, (${SCOPE_SQL})) AS scope, a.state, a.priority,
          (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') AS open_ports,
          (SELECT COUNT(*) FROM vuln v WHERE v.asset_id = a.id AND v.status IN ('confirmed','exploited')) AS vulns
        FROM asset a WHERE a.id IN (${ph})`).all(...assetIds)
      for (const row of rows) assetInfo.set(row.id, row)
    }
    /* Infer the stage for each hit in order of precedence: explicit stage_code > type override > asset scope > target address. */
    for (const it of items) {
      const info = it.asset_id !== null && it.asset_id !== undefined ? assetInfo.get(it.asset_id) : undefined
      it.stage_code = scoreStageOf(
        { stage_code: it.stage_code, code: it.code, target: it.target },
        info ? info.scope : undefined,
      )
    }
    const assetChip = (id) => {
      const a = assetInfo.get(id)
      if (a === undefined) return null
      return {
        id: a.id, ip: a.ip, segment_cidr: a.segment_cidr, scope: a.scope, state: a.state,
        priority: a.priority, open_ports: a.open_ports, vulns: a.vulns,
      }
    }
    /* Count steps by stage. The attack chain view shows only the number of actions in each stage. */
    const stepsByStage = new Map()
    try {
      for (const row of db.prepare('SELECT stage, stage_code FROM attack_step LIMIT 5000').all()) {
        const code = row.stage_code || LEGACY_STAGE_MAP[row.stage] || 'recon'
        stepsByStage.set(code, (stepsByStage.get(code) || 0) + 1)
      }
    } catch { /* ignore */ }
    /* Tunnel records from the session table provide evidence for the Boundary breach stage. */
    let tunnels = []
    try {
      tunnels = db.prepare('SELECT id, kind, listen, entry, reach, entry_kind, status, note FROM tunnel ORDER BY id DESC LIMIT 50').all()
        .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind), entry_kind_label: TUNNEL_ENTRY_KINDS[t.entry_kind] || null }))
    } catch { tunnels = [] }
    /* Only tunnels that cross the target boundary count as evidence. Tunnels confined to our own VPS or server do not qualify. */
    const legitTunnels = tunnels.filter((t) => t.legit === true)
    const selfOnlyTunnels = tunnels.filter((t) => t.legit === false)

    const stageDefs = this.listStages(id)
    let cumulative = 0
    const stages = stageDefs.map((st, si) => {
      const sItems = items.filter((x) => x.stage_code === st.code)
      const pts = sItems.reduce((n, x) => n + (x.counted ? (x.points || 0) : 0), 0)
      cumulative += pts
      /* Deduplicate assets per stage. Reconnaissance includes all assets that earned points. Other stages include only their own. */
      const ids = st.code === 'recon'
        ? Array.from(new Set(items.map((x) => x.asset_id).filter((v) => v !== null && v !== undefined)))
        : Array.from(new Set(sItems.map((x) => x.asset_id).filter((v) => v !== null && v !== undefined)))
      const assets = ids.map(assetChip).filter(Boolean).map((a) => {
        const mine = items.filter((x) => x.asset_id === a.id)
        return Object.assign({}, a, {
          points: mine.reduce((n, x) => n + (x.counted ? (x.points || 0) : 0), 0),
          hits: mine.length,
          /* Stage credited for this asset. A single asset can have both internal and external hits. */
          stage_code: mine.length > 0 ? mine[0].stage_code : st.code,
        })
      }).sort((a, b) => b.points - a.points || b.hits - a.hits)
      return Object.assign({}, st, {
        ordinal: si + 1,
        items: sItems,
        hits: sItems.length,
        counted: sItems.filter((x) => x.counted).length,
        points: pts,
        cumulative: cumulative,
        assets: assets,
        assetCount: assets.length,
        tunnels: st.code === 'boundary' ? legitTunnels : [],
        tunnels_self_only: st.code === 'boundary' ? selfOnlyTunnels : [],
        steps: stepsByStage.get(st.code) || 0,
      })
    })

    const scores = this.listScorePoints(id)
    return {
      items,
      stages,
      achieved,
      missing,
      summary: {
        hits: items.length,
        /* Match the score panel. Add up all hits without a per-category cap. */
        points: scores.summary.achievedPoints,
        totalPoints: scores.summary.totalPoints,
        countedHits: scores.summary.countedHits,
        achievedCount: achieved.length,
        missingCount: missing.length,
        missingPoints: missing.reduce((n, p) => n + (p.potential || p.points || 0), 0),
        selfCreatedHits: scores.summary.selfCreatedHits || 0,
        /* Count repeat hits on the same asset and port excluded by the per-service cap for account or database access. */
        serviceCappedHits: scores.summary.serviceCappedHits || 0,
        tunnelsLegit: legitTunnels.length,
        tunnelsSelfOnly: selfOnlyTunnels.length,
      },
    }
  }

  /** Session overview for the panel and prompts, including online and offline counts. */
  sessionSummary(id) {
    const db = this.db(id)
    const shells = db.prepare(`SELECT w.*, a.ip AS asset_ip FROM webshell w
      LEFT JOIN asset a ON a.id = w.asset_id ORDER BY w.id DESC`).all()
    const tunnels = db.prepare(`SELECT t.*, a.ip AS asset_ip, w.url AS webshell_url FROM tunnel t
      LEFT JOIN asset a ON a.id = t.asset_id LEFT JOIN webshell w ON w.id = t.webshell_id ORDER BY t.id DESC`).all()
      .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind), entry_kind_label: TUNNEL_ENTRY_KINDS[t.entry_kind] || null }))
    const creds = db.prepare('SELECT COUNT(*) AS n FROM credential').get()
    const access = db.prepare('SELECT COUNT(*) AS n FROM access_session').get()
    return {
      webshells: shells, tunnels,
      totals: {
        webshells: shells.length,
        webshellsOnline: shells.filter((s) => s.status === 'online').length,
        tunnels: tunnels.length,
        tunnelsActive: tunnels.filter((s) => s.status === 'active').length,
        /* Only channels that cross the target boundary count as evidence. Exclude those confined to our own VPS or server. */
        tunnelsLegit: tunnels.filter((s) => s.legit === true).length,
        tunnelsSelfOnly: tunnels.filter((s) => s.legit === false).length,
        credentials: creds ? creds.n : 0,
        access: access ? access.n : 0,
      },
    }
  }

  /**
   * Check connectivity on the host. The sandboxed agent cannot open direct connections.
   * Each WebShell check sends one GET without parameters. Each tunnel check makes one TCP connection.
   * Write the results back to status / last_check / latency_ms / check_note.
   */
  async probeSessions(id, options = {}) {
    const timeout = Math.min(Math.max(Number(options.timeoutMs) || 6000, 1000), 20000)
    const out = { webshells: [], tunnels: [], checkedAt: nowIso() }

    for (const s of this.listWebshells(id, { limit: 500 })) {
      const started = Date.now()
      let status = 'offline'
      let note = ''
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeout)
        const res = await fetch(s.url, { method: 'GET', redirect: 'manual', signal: controller.signal })
        clearTimeout(timer)
        status = res.status < 500 ? 'online' : 'offline'
        note = `HTTP ${res.status}`
      } catch (error) {
        note = error && error.name === 'AbortError' ? `Timeout >${timeout}ms` : String((error && error.message) || error).slice(0, 160)
      }
      const latency = Date.now() - started
      try {
        this.updateWebshell(id, s.id, { status, last_check: nowIso(), latency_ms: latency, check_note: note })
      } catch { /* ignore */ }
      out.webshells.push({ id: s.id, url: s.url, status, note, latency_ms: latency })
    }

    for (const t of this.listTunnels(id, { limit: 500 })) {
      const target = String(t.listen || '').replace(/^socks5:\/\//, '').replace(/^https?:\/\//, '')
      const started = Date.now()
      let status = 'down'
      let note = ''
      if (target === '') {
        note = 'Cannot check connectivity without a listen address'
      } else {
        const idx = target.lastIndexOf(':')
        const host = idx > 0 ? target.slice(0, idx) : '127.0.0.1'
        const port = Number(idx > 0 ? target.slice(idx + 1) : target)
        if (!Number.isFinite(port) || port <= 0) {
          note = `Cannot parse the port in ${t.listen}`
        } else {
          note = await new Promise((resolve) => {
            let done = false
            const socket = tcpConnect({ host, port })
            const finish = (ok, text) => {
              if (done) return
              done = true
              try { socket.destroy() } catch { /* ignore */ }
              resolve(ok ? '' : text)
            }
            socket.setTimeout(timeout)
            socket.on('connect', () => { status = 'active'; finish(true, '') })
            socket.on('timeout', () => { finish(false, `Timeout >${timeout}ms`) })
            socket.on('error', (error) => { finish(false, String((error && error.code) || (error && error.message) || error).slice(0, 120)) })
          })
        }
      }
      const latency = Date.now() - started
      try {
        this.updateTunnel(id, t.id, { status, last_check: nowIso(), latency_ms: latency, check_note: note })
      } catch { /* ignore */ }
      out.tunnels.push({ id: t.id, kind: t.kind, listen: t.listen, status, note, latency_ms: latency })
    }
    return out
  }

  /**
   * The attack graph overlays vulnerabilities and controlled assets on the asset topology.
   * Node kind: segment / asset (meta.vulns counts by severity, meta.owned) / vuln (confirmed).
   * Edge relation: contains / exposes / resolves / has_vuln.
   */
  attackGraph(id, f = {}) {
    const base = this.graph(id, f)
    const db = this.db(id)
    const nodes = base.nodes.slice()
    const edges = base.edges.slice()
    const byId = new Map(nodes.map((n) => [n.id, n]))

    const vulnRows = db.prepare(`SELECT asset_id, severity, COUNT(*) AS n FROM vuln
      WHERE asset_id IS NOT NULL GROUP BY asset_id, severity`).all()
    for (const row of vulnRows) {
      const node = byId.get(`asset:${row.asset_id}`)
      if (node === undefined) continue
      node.meta = node.meta || {}
      node.meta.vulns = node.meta.vulns || {}
      node.meta.vulns[row.severity] = row.n
    }
    const owned = db.prepare('SELECT DISTINCT asset_id FROM access_session WHERE asset_id IS NOT NULL').all()
    for (const row of owned) {
      const node = byId.get(`asset:${row.asset_id}`)
      if (node !== undefined) { node.meta = node.meta || {}; node.meta.owned = true }
    }
    const confirmed = db.prepare(`SELECT v.id, v.asset_id, v.cve, v.title, v.severity, v.status
      FROM vuln v WHERE v.status IN ('confirmed','exploited') AND v.asset_id IS NOT NULL
      ORDER BY CASE v.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 200`).all()
    for (const v of confirmed) {
      const nodeId = `vuln:${v.id}`
      nodes.push({ id: nodeId, kind: 'vuln', label: v.cve || (v.title || '').slice(0, 18), meta: { severity: v.severity, status: v.status, title: v.title } })
      edges.push({ source: `asset:${v.asset_id}`, target: nodeId, relation: 'has_vuln' })
    }
    return { nodes, edges, summary: this.vulnStats(id) }
  }

  /* ---------- Domains / Web assets ---------- */

  /**
   * Group assets by domain. Assets with no domain appear under "(no associated domain)".
   * @param f - `{ cidr? }` Limit results to the /24 subnet selected on the left to keep the views in sync.
   */
  domainIndex(id, f = {}) {
    const db = this.db(id)
    const assets = (f.cidr
      ? db.prepare('SELECT id, ip, segment_cidr, state, primary_name FROM asset WHERE segment_cidr = ? ORDER BY ip_int').all(f.cidr)
      : db.prepare('SELECT id, ip, segment_cidr, state, primary_name FROM asset ORDER BY ip_int').all())
    const names = db.prepare('SELECT asset_id, name, kind, provenance FROM asset_name').all()
    const byAsset = new Map()
    for (const n of names) {
      if (!byAsset.has(n.asset_id)) byAsset.set(n.asset_id, [])
      byAsset.get(n.asset_id).push(n)
    }
    const groups = new Map()
    for (const a of assets) {
      const domains = new Set()
      if (a.primary_name) domains.add(a.primary_name)
      for (const n of byAsset.get(a.id) || []) domains.add(n.name)
      if (domains.size === 0) domains.add('(no associated domain)')
      for (const domain of domains) {
        if (!groups.has(domain)) groups.set(domain, [])
        groups.get(domain).push({ id: a.id, ip: a.ip, segment: a.segment_cidr, state: a.state, names: (byAsset.get(a.id) || []).map((n) => n.name) })
      }
    }
    return Array.from(groups.entries())
      .map(([domain, list]) => ({ domain, count: list.length, assets: list }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
  }

  /** List Web assets with a URL, a title or a common Web port. */
  listWeb(id, f = {}) {
    const db = this.db(id)
    const rows = db.prepare(`SELECT p.id AS port_id, p.port, p.proto, p.url, p.title, p.banner, p.provenance, p.tool,
        a.id AS asset_id, a.ip, a.segment_cidr, a.primary_name, a.state,
        s.name AS service, s.product, s.version
      FROM port p JOIN asset a ON a.id = p.asset_id
      LEFT JOIN service s ON s.port_id = p.id
      WHERE p.state = 'open' AND (
        p.url IS NOT NULL OR p.title IS NOT NULL
        OR s.name IN ('http', 'https', 'http-proxy', 'ssl/http')
        OR p.port IN (80, 81, 443, 8000, 8001, 8080, 8081, 8082, 8443, 8888, 9090, 7001, 9000, 9443)
      )
      ORDER BY a.ip_int, p.port`).all()
    const filtered = f.cidr ? rows.filter((r) => r.segment_cidr === f.cidr) : rows
    const limited = f.limit ? filtered.slice(0, Number(f.limit)) : filtered
    return { total: filtered.length, items: limited }
  }

  /* ---------- HTTP evidence (replayable in Burp / Yakit) ---------- */

  addHttpEvidence(id, e = {}) {
    const db = this.db(id)
    const result = db.prepare(`INSERT INTO http_evidence(vuln_id, asset_id, label, method, url, status, request, response, note, captured_by, captured_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      e.vuln_id ?? null, e.asset_id ?? null, e.label ?? null, e.method ?? 'GET', e.url ?? null,
      e.status ?? null, e.request ?? null, e.response ?? null, e.note ?? null,
      e.captured_by ?? null, nowIso(),
    )
    return { id: Number(result.lastInsertRowid) }
  }

  listHttpEvidence(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.vuln_id !== undefined && f.vuln_id !== null) { where.push('vuln_id = ?'); args.push(Number(f.vuln_id)) }
    if (f.asset_id !== undefined && f.asset_id !== null) { where.push('asset_id = ?'); args.push(Number(f.asset_id)) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 100, 500)
    return db.prepare(`SELECT * FROM http_evidence ${clause} ORDER BY id DESC LIMIT ?`).all(...args, limit)
  }

  /* ---------- Attack chain ---------- */

  /**
   * Record an attack chain step. Include point_code (or point_id) if the step earned points.
   * The server records a score_hit and links both records so the step and its score stay together.
   */
  addChainStep(id, s = {}) {
    const db = this.db(id)
    const next = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM attack_step').get() || { n: 1 }).n
    let pointId = s.point_id !== undefined && s.point_id !== null ? Number(s.point_id) : null
    if (pointId === null && s.point_code) {
      const row = db.prepare('SELECT id FROM score_point WHERE code = ?').get(String(s.point_code))
      if (row !== undefined) pointId = row.id
    }
    const seq = s.seq ?? next
    const legacyStage = s.stage ?? 'other'
    /* The attack chain view groups steps by these 5 codes only. Other values (including the retired external/foothold/tunnel/privilege)
       would leave the step unassigned, so fall back to the legacy stage and issue a warning. */
    let stageWarning = null
    let stageCode
    if (typeof s.stage_code === 'string' && s.stage_code.trim() !== '') {
      const wanted = s.stage_code.trim()
      if (VALID_STAGE_CODES.includes(wanted)) {
        stageCode = wanted
      } else {
        stageCode = LEGACY_STAGE_MAP[legacyStage] ?? 'recon'
        stageWarning = 'Ignored invalid stage_code="' + wanted + '". Valid values are ' + VALID_STAGE_CODES.join('/')
          + '. The legacy stage maps this step to ' + stageCode + '.'
      }
    } else {
      stageCode = LEGACY_STAGE_MAP[legacyStage] ?? 'recon'
    }
    const result = db.prepare(`INSERT INTO attack_step(seq, stage, stage_code, title, detail, asset_id, vuln_id, access_id, point_id, evidence_ref, tool, agent, result, recorded_by, recorded_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      seq, legacyStage, stageCode, s.title ?? '', s.detail ?? null,
      s.asset_id ?? null, s.vuln_id ?? null, s.access_id ?? null, pointId, s.evidence_ref ?? null,
      s.tool ?? null, s.agent ?? null, s.result ?? null,
      s.recorded_by ?? null, nowIso(),
    )
    const stepId = Number(result.lastInsertRowid)
    let hit = null
    let scoreHint = null
    /* When point_code and evidence are present, record the step and score in the same call. */
    if (pointId !== null && typeof s.evidence === 'string' && s.evidence.trim() !== '') {
      try {
        hit = this.addScoreHit(id, {
          point_id: pointId, asset_id: s.asset_id ?? null, vuln_id: s.vuln_id ?? null, step_id: stepId,
          target: s.target ?? null, evidence: s.evidence, note: s.note ?? null, recorded_by: s.recorded_by ?? null,
          /* Keep a record of self-registered or self-created accounts without awarding points. */
          self_created: s.self_created,
        })
        /* The per-service cap for account or database access can prevent a recorded step from earning more points.
           Return the reason so the model knows when an additional account did not increase the score. */
        if (hit && hit.warning) scoreHint = hit.warning
      } catch (error) {
        /* Keep the step and report the failure so the model knows the score was never recorded. */
        scoreHint = 'Step saved, but scoring failed: ' + (error && error.message ? error.message : String(error))
        }
    } else if (pointId !== null) {
      scoreHint = 'The step was saved with point_code but no evidence, so **no points were awarded**. To record the score, call redteam_score_hit with only the result in evidence (target asset + account, privilege or data volume).'
    }
    return { id: stepId, seq: seq, stage_code: stageCode, point_id: pointId, hit: hit, score_hint: scoreHint, stage_hint: stageWarning }
  }

  listChain(id) {
    return this.db(id).prepare(`SELECT s.*, a.ip AS asset_ip, v.title AS vuln_title, v.severity AS vuln_severity, v.cve AS vuln_cve
      FROM attack_step s
      LEFT JOIN asset a ON a.id = s.asset_id
      LEFT JOIN vuln v ON v.id = s.vuln_id
      ORDER BY s.seq, s.id`).all()
  }

  /* ---------- Attack files (only scripts/POCs/EXPs that worked) ---------- */

  /* ------------------------------------------------------------------ Evidence screenshots */
  /** Screenshots go in `<target directory>/shots` alongside attack-files so they can be delivered together. */
  shotsDirOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'shots')) }

  /**
   * Register an evidence screenshot. Copy the image into the target directory and store just the filename and metadata in the database.
   *
   * The kind field distinguishes two types of evidence.
   *   · `screenshot` — an original capture that reviewers can accept as direct evidence.
   *   · `card`       — an evidence card generated from records from that day. **Keep it distinct from original screenshots.**
   *   Without this distinction, reviewers could mistake generated cards for direct evidence.
   *   Store kind so the panel and report can use distinct colors and labels for each type.
   *
   * @param id - Target id.
   * @param shot - `{ path | data_base64, label, note, kind, point_code, hit_id, asset_id, target, source_ref, captured_at, agent }`
   */
  addShot(id, shot = {}) {
    const db = this.db(id)
    const dir = this.shotsDirOf(id)
    mkdirSync(dir, { recursive: true })
    const kind = shot.kind === 'card' ? 'card' : 'screenshot'
    /* Strip path separators from the supplied filename, or generate one from the timestamp, score point and sequence number. */
    const ext = (() => {
      const src = String(shot.path || '')
      const m = /\.([A-Za-z0-9]{2,5})$/.exec(src)
      return m === null ? 'png' : m[1].toLowerCase()
    })()
    const stamp = String(shot.captured_at || new Date().toISOString()).replace(/[-:T]/g, '').slice(0, 14)
    const slug = String(shot.point_code || 'shot').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'shot'
    let file = String(shot.file || '').trim().replace(/[/\\]/g, '-')
    if (file === '') {
      let n = 1
      do { file = stamp + '-' + slug + '-' + String(n).padStart(2, '0') + '.' + ext; n += 1 }
      while (existsSync(join(dir, file)))
    }
    const dest = assertNoLinkedDescendants(dir, join(dir, pathComponent(file)))
    let buf = null
    if (typeof shot.data_base64 === 'string' && shot.data_base64.trim() !== '') {
      buf = Buffer.from(shot.data_base64.replace(/^data:[^,]+,/, ''), 'base64')
    } else if (typeof shot.path === 'string' && shot.path.trim() !== '') {
      const src = assertSourcePath(this.dirOf(id), shot.path)
      if (!existsSync(src)) throw new Error('shot source not found: ' + shot.path)
      buf = readFileSync(src)
    } else {
      throw new Error('shot path or data_base64 required')
    }
    if (buf.length === 0) throw new Error('shot file is empty')
    writeFileSync(dest, buf)
    const mime = /^\x89PNG/.test(buf.slice(0, 4).toString('latin1')) ? 'image/png'
      : (buf.slice(0, 2).toString('latin1') === '\xff\xd8' ? 'image/jpeg'
        : (buf.slice(0, 4).toString('latin1') === 'RIFF' ? 'image/webp' : 'application/octet-stream'))
    const dim = pngSize(buf)
    const pointId = (() => {
      const code = String(shot.point_code || '').trim()
      if (code === '') return shot.point_id === undefined || shot.point_id === null ? null : Number(shot.point_id)
      const row = db.prepare('SELECT id FROM score_point WHERE code = ?').get(code)
      return row === undefined ? null : Number(row.id)
    })()
    const now = nowIso()
    const cur = db.prepare(`INSERT INTO shot (point_id, hit_id, asset_id, vuln_id, target, label, note,
        file, kind, mime, bytes, width, height, sha256, source_ref, captured_at, found_by_agent, agent, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      pointId,
      shot.hit_id === undefined || shot.hit_id === null ? null : Number(shot.hit_id),
      shot.asset_id === undefined || shot.asset_id === null ? null : Number(shot.asset_id),
      shot.vuln_id === undefined || shot.vuln_id === null ? null : Number(shot.vuln_id),
      String(shot.target || '').trim() || null,
      String(shot.label || '').trim() || null,
      String(shot.note || '').trim() || null,
      file, kind, mime, buf.length, dim.width, dim.height,
      createHash('sha256').update(buf).digest('hex'),
      String(shot.source_ref || shot.path || '').trim() || null,
      String(shot.captured_at || now).trim(),
      String(shot.agent || '').trim() || null,
      String(shot.agent || '').trim() || null,
      now,
    )
    return { ok: true, id: Number(cur.lastInsertRowid), file: file, kind: kind, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') }
  }

  /** List evidence screenshots, optionally filtering by score point, hit or asset. */
  listShots(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.point_code !== undefined && f.point_code !== null && String(f.point_code) !== '') {
      where.push('s.point_id = (SELECT id FROM score_point WHERE code = ?)')
      args.push(String(f.point_code))
    }
    for (const [col, key] of [['hit_id', 'hit_id'], ['asset_id', 'asset_id'], ['vuln_id', 'vuln_id']]) {
      if (f[key] !== undefined && f[key] !== null && String(f[key]) !== '') {
        where.push('s.' + col + ' = ?')
        args.push(Number(f[key]))
      }
    }
    const sql = `SELECT s.*, p.code AS point_code, p.name AS point_name
      FROM shot s LEFT JOIN score_point p ON p.id = s.point_id
      ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.captured_at, s.id LIMIT ?`
    const items = db.prepare(sql).all(...args, Math.min(Number(f.limit) || 500, 2000))
    return { ok: true, items: items.map((x) => Object.assign({}, x, { url: this.shotUrlOf(id, x) })), total: items.length }
  }

  /** Return the screenshot reference used in the panel and report, relative to the target directory. */
  shotUrlOf(id, shot) { return 'shots/' + shot.file }

  /** Delete the screenshot record and its file on disk. */
  deleteShot(id, shotId) {
    const db = this.db(id)
    const row = db.prepare('SELECT * FROM shot WHERE id = ?').get(Number(shotId))
    if (row === undefined) throw new Error('shot not found: ' + shotId)
    const p = assertNoLinkedDescendants(this.shotsDirOf(id), join(this.shotsDirOf(id), pathComponent(row.file)))
    rmSync(p, { force: true })
    db.prepare('DELETE FROM shot WHERE id = ?').run(Number(shotId))
    return { ok: true, id: Number(shotId) }
  }

  /**
   * Read the screenshot bytes for display in the panel via `<img src="data:...">`.
   * Use base64 to keep the HTTP bridge’s same-origin checks in place. A separate static route
   * that accepted arbitrary file paths could bypass those checks and expose the target directory.
   */
  readShot(id, shotId) {
    const db = this.db(id)
    const row = db.prepare('SELECT * FROM shot WHERE id = ?').get(Number(shotId))
    if (row === undefined) throw new Error('shot not found: ' + shotId)
    const p = assertPathWithin(join(this.shotsDirOf(id), row.file), [this.shotsDirOf(id)])
    if (!existsSync(p)) throw new Error('shot file missing on disk: ' + row.file)
    const buf = readFileSync(p)
    return { ok: true, id: Number(row.id), mime: row.mime || 'image/png', bytes: buf.length, base64: buf.toString('base64') }
  }

  /**
   * Attach representative screenshots to a batch of entries, **up to 3 per score point**. A point such as endpoint access
   * can have dozens of hits. Showing an image for each one would clutter the page and report without adding useful information.
   *
   * Prefer a hit match, then a score point and target match, then a score point alone. Prefer original screenshots over cards within each group.
   *
   * @param id - Target id.
   * @param groups - `[{ point_id, point_code, hit_ids: number[], asset_id, target }]`
   * @param limit - Maximum images per score point (default 3).
   */
  #representativeShots(id, groups, limit = 3) {
    const db = this.db(id)
    let all = []
    try { all = db.prepare('SELECT * FROM shot ORDER BY captured_at, id').all() } catch { all = [] }
    if (all.length === 0) return new Map()
    const byHit = new Map()
    const byPoint = new Map()
    for (const sh of all) {
      if (sh.hit_id !== null && sh.hit_id !== undefined) {
        if (!byHit.has(Number(sh.hit_id))) byHit.set(Number(sh.hit_id), [])
        byHit.get(Number(sh.hit_id)).push(sh)
      }
      if (sh.point_id !== null && sh.point_id !== undefined) {
        if (!byPoint.has(Number(sh.point_id))) byPoint.set(Number(sh.point_id), [])
        byPoint.get(Number(sh.point_id)).push(sh)
      }
    }
    const rank = (sh) => (sh.kind === 'card' ? 1 : 0)
    const out = new Map()
    for (const g of groups) {
      /* Rank candidates by how closely they match: hit → target/asset → score point.
         Within each group, **prefer original screenshots over generated evidence cards**, then sort by time. Otherwise
         later cards can displace original screenshots from the top 3. In one test with 60 endpoints, all 3 results were cards. */
      const pool = []
      for (const hid of (g.hit_ids || [])) pool.push(...(byHit.get(Number(hid)) || []))
      const pointShots = byPoint.get(Number(g.point_id)) || []
      for (const sh of pointShots) {
        if (g.target && sh.target && String(sh.target) === String(g.target)) pool.push(sh)
        else if (g.asset_id !== null && g.asset_id !== undefined && sh.asset_id === g.asset_id) pool.push(sh)
      }
      for (const sh of pointShots) pool.push(sh)
      const picked = []
      const seen = new Set()
      const ordered = pool.slice().sort((a, b) => rank(a) - rank(b)
        || String(a.captured_at || '').localeCompare(String(b.captured_at || ''))
        || Number(a.id) - Number(b.id))
      for (const sh of ordered) {
        if (sh === undefined || sh === null || seen.has(sh.id)) continue
        seen.add(sh.id)
        picked.push(sh)
        if (picked.length >= limit) break
      }
      out.set(Number(g.point_id), picked)
    }
    return out
  }

  /** Attack file root at <engagement>/attack-files/<target>/… */
  attackFilesDirOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'attack-files')) }

  /**
   * Save and register an attack file in the target folder. Require evidence so only files that worked are recorded.
   * @param id - Target id.
   * @param f - `{ target, name, kind, content|path, description, evidence, asset_id?, vuln_id?, created_by? }`
   */
  addAttackFile(id, f = {}) {
    const db = this.db(id)
    const target = String(f.target || '').trim()
    if (target === '') throw new Error('attack file target required (IP / URL / /24 subnet)')
    const name = String(f.name || '').trim().replace(/[/\\]/g, '-')
    if (name === '') throw new Error('attack file name required')
    const evidence = String(f.evidence || '').trim()
    if (evidence === '') throw new Error('attack file evidence required. Only scripts/POCs/EXPs that worked are accepted. Describe the verified result.')
    const slug = slugTarget(target)
    const root = this.attackFilesDirOf(id)
    const dir = join(root, pathComponent(slug))
    /* slugTarget returns `..`/`.` unchanged, so joining the path could take it outside attack-files/.
       Validate write paths against the root as well to keep each file inside this target directory. */
    const filePath = assertNoLinkedDescendants(root, join(dir, pathComponent(name)))
    mkdirSync(dir, { recursive: true })
    if (typeof f.content === 'string' && f.content.length > 0) {
      writeFileSync(filePath, f.content, 'utf8')
    } else if (typeof f.path === 'string' && f.path.length > 0) {
      const src = assertSourcePath(this.dirOf(id), f.path)
      if (!existsSync(src)) throw new Error('source path not found: ' + f.path)
      copyFileSync(src, filePath)
    } else {
      throw new Error('attack file content or path required')
    }
    const kind = ['poc', 'exp', 'script', 'wordlist', 'other'].includes(f.kind) ? f.kind : 'script'
    db.prepare(`INSERT INTO attack_file(target, target_kind, name, kind, path, description, evidence, asset_id, vuln_id, created_by, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(target, name) DO UPDATE SET
        kind = excluded.kind, path = excluded.path, description = excluded.description,
        evidence = excluded.evidence, created_at = excluded.created_at`).run(
      target, f.target_kind ?? null, name, kind, filePath,
      f.description ?? null, evidence, f.asset_id ?? null, f.vuln_id ?? null,
      f.created_by ?? null, nowIso(),
    )
    return { target, name, kind, path: filePath }
  }

  listAttackFiles(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.target) { where.push('target = ?'); args.push(f.target) }
    if (f.kind) { where.push('kind = ?'); args.push(f.kind) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    return db.prepare(`SELECT * FROM attack_file ${clause} ORDER BY target, name`).all(...args)
  }

  /** Group attack files by target, with one folder per IP / URL / /24 subnet. */
  attackFileTree(id) {
    const groups = new Map()
    for (const row of this.listAttackFiles(id, {})) {
      if (!groups.has(row.target)) groups.set(row.target, { target: row.target, folder: slugTarget(row.target), count: 0, files: [] })
      const g = groups.get(row.target)
      g.files.push(row)
      g.count++
    }
    return Array.from(groups.values()).sort((a, b) => b.count - a.count || a.target.localeCompare(b.target))
  }

  readAttackFile(id, fileId) {
    const row = this.db(id).prepare('SELECT * FROM attack_file WHERE id = ?').get(Number(fileId))
    if (row === undefined) return undefined
    let content = ''
    try {
      /* The path comes from an agent-written database field. Restrict reads to this target directory to prevent arbitrary file access from the panel. */
      const safe = assertPathWithin(row.path, [this.dirOf(id)])
      content = readFileSync(safe, 'utf8')
    } catch (error) {
      content = '(Access denied or read failed: ' + (error && error.message ? error.message : String(error)) + ')'
    }
    return { ...row, content }
  }

  /* ---------- Knowledge base of reusable POCs / EXPs shared across targets ---------- */

  knowledgePath() { return join(this.root, 'knowledge.db') }

  /** Find the local nuclei template directory. Return undefined if the templates are missing. */
  nucleiTemplatesDir() {
    /* Prefer the path entered or assigned automatically in Env adapt. This is especially important on Windows. */
    try {
      const configured = nucleiTemplatesDirOf(loadPlatformConfig(this.root), this.root)
      if (configured) return configured
    } catch { /* Continue with default detection if the configuration cannot be read. */ }
    const candidates = [
      join(this.root, 'toolkit', 'nuclei-templates'),
      join(homedir(), '.local', 'nuclei-templates'),
      join(homedir(), 'nuclei-templates'),
      '/usr/share/nuclei-templates',
      '/opt/nuclei-templates',
    ]
    return candidates.find((p) => existsSync(p))
  }

  #nucleiMemo = null

  #nucleiIndexPath() { return join(this.pocsDirOf(), '.nuclei-index.json') }

  #emptyTemplateCategories() {
    return POC_CATEGORIES.map((c) => ({ code: c.code, name: c.name, n: 0 }))
  }

  /**
   * Build the template index on demand and cache it on disk. Parsing 13k YAML files on every search is too slow,
   * path / name / severity / tags / category are the search fields; CVE and byCategory are pre-aggregated,
   * build once, persist, and reuse in-process based on disk cache metadata so large JSON is not parsed repeatedly in one round.
   */
  #nucleiIndex(force) {
    const dir = this.nucleiTemplatesDir()
    if (dir === undefined) {
      this.#nucleiMemo = null
      return { dir: null, items: [], cve: 0, byCategory: this.#emptyTemplateCategories() }
    }
    const cachePath = this.#nucleiIndexPath()
    const maxAgeMs = 7 * 24 * 3600 * 1000
    if (force !== true) {
      let cacheStat = null
      try { cacheStat = statSync(cachePath) } catch { cacheStat = null }
      const memo = this.#nucleiMemo
      if (
        memo && memo.dir === dir && memo.cachePath === cachePath
        && (Date.now() - memo.built_at < maxAgeMs)
        && ((cacheStat && memo.mtimeMs === cacheStat.mtimeMs && memo.size === cacheStat.size)
          || (!cacheStat && memo.mtimeMs === null))
      ) {
        return { dir, items: memo.items, cve: memo.cve, byCategory: memo.byCategory, cached: true }
      }
      if (cacheStat) {
        try {
          const cached = JSON.parse(readFileSync(cachePath, 'utf8'))
          /* Reuse while the directory is unchanged, versions match, and the cache is at most 7 days old; older caches without v:2 or category fields rebuild automatically */
          const fresh = cached && cached.v === 2 && cached.dir === dir
            && Array.isArray(cached.items) && Array.isArray(cached.byCategory)
            && Number.isInteger(cached.cve)
            && (Date.now() - Number(cached.built_at || 0) < maxAgeMs)
          if (fresh) {
            this.#nucleiMemo = {
              dir, cachePath, mtimeMs: cacheStat.mtimeMs, size: cacheStat.size,
              built_at: Number(cached.built_at || 0),
              items: cached.items, cve: cached.cve, byCategory: cached.byCategory,
            }
            return { dir, items: cached.items, cve: cached.cve, byCategory: cached.byCategory, cached: true }
          }
        } catch { /* rebuild when the cache is corrupt */ }
      }
    }
    const items = []
    const catCounts = new Map()
    let cve = 0
    const walk = (base, rel) => {
      let entries = []
      try { entries = readdirSync(join(base, rel), { withFileTypes: true }) } catch { return }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const e of entries) {
        /* skip hidden files/directories (.git, .github, .pre-commit-config.yml, etc.) and top-level non-template directories */
        if (e.name.startsWith('.')) continue
        if (e.isDirectory() && rel === '' && (e.name === 'profiles' || e.name === 'helpers')) continue
        const next = rel === '' ? e.name : rel + '/' + e.name
        if (e.isDirectory()) { walk(base, next); continue }
        if (!/\.ya?ml$/i.test(e.name)) continue
        let head = ''
        try { head = readFileSync(join(base, next), 'utf8').slice(0, 2000) } catch { continue }
        const pick = (re) => { const m = re.exec(head); return m === null ? '' : String(m[1]).trim().replace(/^["']|["']$/g, '') }
        const name = pick(/^\s*name:\s*(.+)$/m)
        const severity = pick(/^\s*severity:\s*(.+)$/m)
        const tags = pick(/^\s*tags:\s*(.+)$/m)
        const category = guessPocCategory(`${next} ${name} ${tags}`)
        if (/cve-\d{4}-\d+/i.test(next)) cve += 1
        catCounts.set(category, (catCounts.get(category) || 0) + 1)
        items.push([next, name, severity, tags, category])
      }
    }
    walk(dir, '')
    const byCategory = POC_CATEGORIES.map((c) => ({ code: c.code, name: c.name, n: catCounts.get(c.code) || 0 }))
    const built_at = Date.now()
    let mtimeMs = null
    let size = 0
    try {
      mkdirSync(this.pocsDirOf(), { recursive: true })
      writeFileSync(cachePath, JSON.stringify({ v: 2, built_at, dir, cve, byCategory, items }), 'utf8')
      const st = statSync(cachePath)
      mtimeMs = st.mtimeMs
      size = st.size
    } catch { /* Search still works if writing the cache fails. */ }
    this.#nucleiMemo = { dir, cachePath, mtimeMs, size, built_at, items, cve, byCategory }
    return { dir, items, cve, byCategory, cached: false }
  }

  /** Summarize the template library for the UI and for agents checking local resources. */
  templateStats() {
    const { dir, items, cve, byCategory } = this.#nucleiIndex()
    return { dir: dir || null, total: items.length, cve, byCategory }
  }

  /**
   * Search the local nuclei template library: supports empty-keyword paging, category filtering (comma-separated multiple values) and keyword filtering.
   * Returns total (all templates), matched (hits for the current filter), offset, items and library-wide byCategory statistics.
   */
  searchTemplates(q, limit = 40, offset = 0, category = '') {
    const { dir, items, byCategory } = this.#nucleiIndex()
    const lim = Math.min(Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 40), 200)
    const off = Math.max(0, Number.isFinite(Number(offset)) ? Math.floor(Number(offset)) : 0)
    if (dir === null) return { dir: null, total: 0, matched: 0, offset: off, items: [], byCategory }
    const needle = String(q || '').trim().toLowerCase()
    const catList = String(category || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    const cats = catList.length > 0 ? new Set(catList) : null
    if (needle === '' && cats === null) {
      const out = items.slice(off, off + lim).map(([path, name, severity, tags, cat]) => ({
        path, name, severity, tags, category: cat || 'other',
      }))
      return { dir, total: items.length, matched: items.length, offset: off, items: out, byCategory }
    }
    const out = []
    let matched = 0
    for (const [path, name, severity, tags, cat] of items) {
      const resolvedCat = cat || 'other'
      if (cats !== null && !cats.has(resolvedCat)) continue
      if (needle !== '') {
        const hay = (path + ' ' + name + ' ' + tags).toLowerCase()
        if (!hay.includes(needle)) continue
      }
      if (matched >= off && out.length < lim) {
        out.push({ path, name, severity, tags, category: resolvedCat })
      }
      matched += 1
    }
    return { dir, total: items.length, matched, offset: off, items: out, byCategory }
  }


  pocsDirOf() { return join(this.root, 'pocs') }

  /** Open or create the global knowledge base. All targets share it, separately from their own databases. */
  kb() {
    if (this.kbHandle) return this.kbHandle
    mkdirSync(this.root, { recursive: true })
    mkdirSync(this.pocsDirOf(), { recursive: true })
    const handle = new DatabaseSync(this.knowledgePath())
    /* As above, skip poc_fts without FTS5 and fall back to LIKE for POC searches (see searchPocs). */
    handle.exec(HAS_FTS5 ? KNOWLEDGE_DDL + POC_FTS_DDL : KNOWLEDGE_DDL)
    migrateKnowledge(handle)
    this.kbHandle = handle
    return handle
  }

  #reindexPoc(db, pocId) {
    if (!HAS_FTS5) return   /* Without FTS5 there is no index table. See the LIKE fallback in searchPocs. */
    db.prepare('DELETE FROM poc_fts WHERE poc_id = ?').run(String(pocId))
    const p = db.prepare('SELECT * FROM poc WHERE id = ?').get(pocId)
    if (!p) return
    db.prepare('INSERT INTO poc_fts(poc_id, title, cve, component, versions, tags, description, content) VALUES(?,?,?,?,?,?,?,?)')
      .run(String(p.id), p.title, p.cve || '', p.component || '', p.versions || '', p.tags || '', p.description || '', p.content || '')
  }

  /**
   * Save a reusable POC/EXP. A matching code updates the existing entry so a newer POC can replace an older version for the same vulnerability.
   * @param p - `{ title, kind, cve, component, versions, severity, language, source, source_url,
   *               description, usage, content|path, verified, verified_note, tags, created_by }`
   */
  savePoc(p = {}) {
    const db = this.kb()
    const title = String(p.title || '').trim()
    if (title === '') throw new Error('poc.title required (specify the vulnerability or component the POC covers)')
    const kind = POC_KINDS.includes(p.kind) ? p.kind : (String(p.kind || '').toLowerCase() === 'exp' ? 'exp' : 'poc')
    const source = POC_SOURCES.includes(p.source) ? p.source : 'self'
    /* Sanitize code because it becomes a directory name. `code='../../escaped-poc'` once let content escape the data root.
       deletePoc already checked startsWith, but writes lacked that check. Use the same slugPoc rules throughout. */
    const rawCode = String(p.code || '').trim()
    const code = rawCode === '' ? slugPoc(title, p.cve) : rawCode.replace(/[^\w.\u4e00-\u9fa5-]+/g, '-').replace(/^[.-]+/, '')
    if (code === '') throw new Error('poc.code invalid (empty after sanitization). Use letters, digits, Chinese characters or hyphens.')
    const dir = assertPathWithin(join(this.pocsDirOf(), code), [this.pocsDirOf()])
    mkdirSync(dir, { recursive: true })

    /* Prefer supplied content, then read from path. Save only metadata if neither is present. */
    let content = typeof p.content === 'string' ? p.content : ''
    if (content === '' && typeof p.path === 'string' && p.path.length > 0) {
      const src = isAbsolute(p.path) ? p.path : join(this.pocsDirOf(), p.path)
      if (!existsSync(src)) throw new Error('poc content or existing path required: ' + p.path)
      content = readFileSync(src, 'utf8')
    }
    let filePath = null
    if (content !== '') {
      /* Disallow path separators in filename as well so files stay inside the code directory. */
      const filename = String(p.filename || '').trim().replace(/[/\\]/g, '-') || defaultPocFilename(title, kind, p.language)
      filePath = assertPathWithin(join(dir, filename), [this.pocsDirOf()])
      writeFileSync(filePath, content, 'utf8')
    }
    const existing = db.prepare('SELECT * FROM poc WHERE code = ?').get(code)
    const verified = p.verified === undefined || p.verified === null
      ? (existing ? existing.verified : 0)
      : (p.verified ? 1 : 0)
    const now = nowIso()
    /* Accept custom categories but map codes outside the built-in list to other so spelling variants do not clutter the panel. */
    const rawCategory = String(p.category || (existing ? existing.category : '') || '').trim()
    const category = rawCategory === ''
      ? 'other'
      : (POC_CATEGORIES.some((c) => c.code === rawCategory) ? rawCategory : 'other')
    db.prepare(`INSERT INTO poc(code, title, kind, category, cve, component, versions, severity, language, source, source_url,
        description, usage, content, path, verified, verified_note, hit_count, used_on, tags,
        engagement_id, engagement_name, asset_target, found_by_agent, created_by, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(code) DO UPDATE SET
        title = excluded.title, kind = excluded.kind, category = excluded.category,
        cve = COALESCE(excluded.cve, poc.cve),
        component = COALESCE(excluded.component, poc.component), versions = COALESCE(excluded.versions, poc.versions),
        severity = COALESCE(excluded.severity, poc.severity), language = COALESCE(excluded.language, poc.language),
        source = excluded.source, source_url = COALESCE(excluded.source_url, poc.source_url),
        description = COALESCE(excluded.description, poc.description), usage = COALESCE(excluded.usage, poc.usage),
        content = CASE WHEN excluded.content <> '' THEN excluded.content ELSE poc.content END,
        path = COALESCE(excluded.path, poc.path),
        verified = excluded.verified, verified_note = COALESCE(excluded.verified_note, poc.verified_note),
        engagement_id = COALESCE(excluded.engagement_id, poc.engagement_id),
        engagement_name = COALESCE(excluded.engagement_name, poc.engagement_name),
        asset_target = COALESCE(excluded.asset_target, poc.asset_target),
        found_by_agent = COALESCE(excluded.found_by_agent, poc.found_by_agent),
        tags = COALESCE(excluded.tags, poc.tags), updated_at = excluded.updated_at`).run(
      code, title, kind, category, p.cve ?? null, p.component ?? null, p.versions ?? null, p.severity ?? null,
      p.language ?? null, source, p.source_url ?? null, p.description ?? null, p.usage ?? null,
      content, filePath, verified, p.verified_note ?? null,
      existing ? existing.hit_count : 0, existing ? existing.used_on : null, p.tags ?? null,
      p.engagement_id ?? null, p.engagement_name ?? null, p.asset_target ?? null, p.found_by_agent ?? null,
      p.created_by ?? null, existing ? existing.created_at : now, now,
    )
    const row = db.prepare('SELECT * FROM poc WHERE code = ?').get(code)
    this.#reindexPoc(db, row.id)
    return { poc: row, created: existing === undefined, path: filePath }
  }

  /**
   * Search the knowledge base for existing Nday/1day entries.
   * @param f - `{ q, cve, component, kind, language, source, verified, tag, limit }`
   */
  searchPocs(f = {}) {
    const db = this.kb()
    const where = []
    const args = []
    const q = String(f.q || f.query || '').trim()
    if (q !== '') {
      /* Try full-text search across title/code/component/versions/tags/description/content, then fall back to LIKE for substring matches. */
      const match = q.split(/\s+/).filter(Boolean).map((t) => '"' + t.replace(/"/g, '') + '"').join(' AND ')
      let ids = []
      try {
        ids = db.prepare('SELECT poc_id FROM poc_fts WHERE poc_fts MATCH ? LIMIT 200').all(match).map((r) => Number(r.poc_id))
      } catch { ids = [] }
      if (ids.length === 0) {
        const like = '%' + q + '%'
        ids = db.prepare(`SELECT id FROM poc WHERE title LIKE ? OR cve LIKE ? OR component LIKE ?
          OR versions LIKE ? OR tags LIKE ? OR description LIKE ? OR content LIKE ? LIMIT 200`)
          .all(like, like, like, like, like, like, like).map((r) => r.id)
      }
      if (ids.length === 0) return []
      where.push(`id IN (${ids.map(() => '?').join(',')})`)
      args.push(...ids)
    }
    if (f.cve) { where.push('cve LIKE ?'); args.push('%' + String(f.cve) + '%') }
    if (f.component) { where.push('component LIKE ?'); args.push('%' + String(f.component) + '%') }
    if (f.kind) { where.push('kind = ?'); args.push(String(f.kind)) }
    /* Filter by one or more categories (category=rce,tunnel). */
    if (f.category) {
      const list = String(f.category).split(',').map((x) => x.trim()).filter(Boolean)
      if (list.length > 1) { where.push(`COALESCE(NULLIF(category, ''), 'other') IN (${list.map(() => '?').join(',')})`); args.push(...list) }
      else if (list.length === 1) { where.push("COALESCE(NULLIF(category, ''), 'other') = ?"); args.push(list[0]) }
    }
    /* Filter by the target or asset where the entry was discovered and verified. */
    if (f.engagement) {
      where.push('(engagement_id = ? OR engagement_name LIKE ?)')
      args.push(String(f.engagement), '%' + String(f.engagement) + '%')
    }
    if (f.asset_target) { where.push('asset_target LIKE ?'); args.push('%' + String(f.asset_target) + '%') }
    if (f.language) { where.push('language = ?'); args.push(String(f.language)) }
    if (f.source) { where.push('source = ?'); args.push(String(f.source)) }
    if (f.tag) { where.push('tags LIKE ?'); args.push('%' + String(f.tag) + '%') }
    if (f.verified === true || f.verified === 1) where.push('verified = 1')
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT id, code, title, kind, category, cve, component, versions, severity, language, source, source_url,
        description, usage, path, verified, verified_note, hit_count, used_on, tags,
        engagement_id, engagement_name, asset_target, found_by_agent, created_by, created_at, updated_at,
        LENGTH(COALESCE(content, '')) AS content_bytes,
        CASE WHEN COALESCE(content, '') = '' THEN 0 ELSE 1 END AS has_content
      FROM poc ${clause} ORDER BY verified DESC, hit_count DESC, updated_at DESC, id DESC LIMIT ?`).all(...args, limit)
  }

  /** Retrieve a complete POC entry, including its content for the agent. */
  getPoc(key) {
    const db = this.kb()
    const raw = String(key === undefined || key === null ? '' : key).trim()
    if (raw === '') return undefined
    const numeric = Number(raw)
    const row = Number.isFinite(numeric) && String(numeric) === raw
      ? db.prepare('SELECT * FROM poc WHERE id = ?').get(numeric)
      : db.prepare('SELECT * FROM poc WHERE code = ?').get(raw)
    if (row === undefined) return undefined
    let content = row.content || ''
    if (content === '' && row.path) {
      try {
        /* As in readAttackFile, restrict paths read from the database to pocs/ before opening files. */
        content = readFileSync(assertPathWithin(row.path, [this.pocsDirOf()]), 'utf8')
      } catch { content = '' }
    }
    return { ...row, content }
  }

  /** Record a POC use. Sorting by use count puts the most frequently reused entries first. */
  markPocUsed(key, usedOn) {
    const db = this.kb()
    const row = this.getPoc(key)
    if (row === undefined) return { ok: false, error: 'poc not found: ' + key }
    db.prepare('UPDATE poc SET hit_count = COALESCE(hit_count, 0) + 1, used_on = ?, updated_at = ? WHERE id = ?')
      .run(usedOn ?? null, nowIso(), row.id)
    return { ok: true, id: row.id, code: row.code, hit_count: (row.hit_count || 0) + 1 }
  }

  /** Add a verification result. Only verified POCs get the ready-to-use label in the UI. */
  updatePoc(key, patch = {}) {
    const db = this.kb()
    const row = this.getPoc(key)
    if (row === undefined) throw new Error('poc not found: ' + key)
    const next = {
      title: patch.title ?? row.title,
      kind: patch.kind ?? row.kind,
      category: patch.category ?? row.category,
      cve: patch.cve ?? row.cve,
      component: patch.component ?? row.component,
      versions: patch.versions ?? row.versions,
      severity: patch.severity ?? row.severity,
      language: patch.language ?? row.language,
      source: patch.source ?? row.source,
      source_url: patch.source_url ?? row.source_url,
      description: patch.description ?? row.description,
      usage: patch.usage ?? row.usage,
      verified: patch.verified === undefined || patch.verified === null ? row.verified : (patch.verified ? 1 : 0),
      verified_note: patch.verified_note ?? row.verified_note,
      tags: patch.tags ?? row.tags,
      engagement_id: patch.engagement_id ?? row.engagement_id,
      engagement_name: patch.engagement_name ?? row.engagement_name,
      asset_target: patch.asset_target ?? row.asset_target,
      found_by_agent: patch.found_by_agent ?? row.found_by_agent,
      content: typeof patch.content === 'string' && patch.content !== '' ? patch.content : row.content,
      path: row.path,
    }
    if (next.content !== row.content) {
      const filename = 'poc.txt'
      const dir = join(this.pocsDirOf(), row.code)
      mkdirSync(dir, { recursive: true })
      next.path = join(dir, row.path ? basename(row.path) : filename)
      writeFileSync(next.path, next.content || '', 'utf8')
    }
    db.prepare(`UPDATE poc SET title = ?, kind = ?, category = ?, cve = ?, component = ?, versions = ?, severity = ?, language = ?,
      source = ?, source_url = ?, description = ?, usage = ?, verified = ?, verified_note = ?, tags = ?,
      engagement_id = ?, engagement_name = ?, asset_target = ?, found_by_agent = ?, content = ?, path = ?, updated_at = ?
      WHERE id = ?`).run(
      next.title, next.kind, next.category, next.cve, next.component, next.versions, next.severity, next.language,
      next.source, next.source_url, next.description, next.usage, next.verified, next.verified_note,
      next.tags, next.engagement_id, next.engagement_name, next.asset_target, next.found_by_agent,
      next.content, next.path, nowIso(), row.id,
    )
    this.#reindexPoc(db, row.id)
    return this.getPoc(row.id)
  }

  deletePoc(key) {
    const db = this.kb()
    const row = this.getPoc(key)
    if (row === undefined) return { ok: false, error: 'poc not found: ' + key }
    db.prepare('DELETE FROM poc WHERE id = ?').run(row.id)
    if (HAS_FTS5) db.prepare('DELETE FROM poc_fts WHERE poc_id = ?').run(String(row.id))
    /* Also delete the matching code directory under pocs/. A failed deletion does not affect database consistency. */
    let removedFiles = 0
    try {
      const dir = join(this.pocsDirOf(), row.code)
      if (existsSync(dir) && dir.startsWith(this.pocsDirOf())) {
        removedFiles = readdirSync(dir).length
        removeTreeNoFollowSync(dir)
      }
    } catch { /* ignore */ }
    return { ok: true, id: row.id, code: row.code, deleted: true, removed_files: removedFiles }
  }

  /** Summarize the knowledge base for the labels at the top of the UI and for agents checking existing entries. */
  pocStats() {
    const db = this.kb()
    const one = (sql, ...args) => Object.values(db.prepare(sql).get(...args) || {})[0] ?? 0
    const byKind = db.prepare('SELECT COALESCE(kind, ?) AS kind, COUNT(*) AS n FROM poc GROUP BY kind ORDER BY n DESC').all('poc')
    const bySource = db.prepare('SELECT COALESCE(source, ?) AS source, COUNT(*) AS n FROM poc GROUP BY source ORDER BY n DESC').all('self')
    const topComponents = db.prepare(`SELECT component, COUNT(*) AS n FROM poc WHERE component IS NOT NULL AND component <> ''
      GROUP BY component ORDER BY n DESC, component LIMIT 12`).all()
    /* Group entries by category for the panel and expose the count in each category to agents.
       Follow the built-in category order so groups stay in place as counts change. */
    const catRows = db.prepare("SELECT COALESCE(NULLIF(category, ''), 'other') AS category, COUNT(*) AS n, SUM(verified) AS verified FROM poc GROUP BY category").all()
    const catMap = new Map(catRows.map((r) => [r.category, r]))
    const byCategory = POC_CATEGORIES.map((c) => {
      const row = catMap.get(c.code)
      return { code: c.code, name: c.name, hint: c.hint, n: row ? row.n : 0, verified: row ? (row.verified || 0) : 0 }
    })
    /* Include user-defined categories outside the built-in list so they remain visible. */
    for (const [code, row] of catMap) {
      if (POC_CATEGORIES.some((c) => c.code === code)) continue
      byCategory.push({ code, name: pocCategoryName(code), hint: '', n: row.n, verified: row.verified || 0 })
    }
    /* Group by the source target where entries were discovered or verified. Include the count and latest creation time for each target. */
    const byEngagement = db.prepare(`SELECT COALESCE(NULLIF(engagement_name, ''), NULLIF(engagement_id, ''), '(source target unspecified)') AS engagement,
        COUNT(*) AS n, MAX(created_at) AS latest FROM poc GROUP BY engagement ORDER BY n DESC, latest DESC LIMIT 30`).all()
    /* Rank assets by discovery count. One finding often applies to multiple assets. */
    const topAssets = db.prepare(`SELECT asset_target, COUNT(*) AS n FROM poc WHERE COALESCE(asset_target, '') <> ''
      GROUP BY asset_target ORDER BY n DESC, asset_target LIMIT 15`).all()
    return {
      total: one('SELECT COUNT(*) FROM poc'),
      verified: one('SELECT COUNT(*) FROM poc WHERE verified = 1'),
      withContent: one("SELECT COUNT(*) FROM poc WHERE COALESCE(content, '') <> ''"),
      reused: one('SELECT COALESCE(SUM(hit_count), 0) FROM poc'),
      /* Count uncategorized entries for the panel’s "N entries still uncategorized" reminder. */
      uncategorized: one("SELECT COUNT(*) FROM poc WHERE COALESCE(NULLIF(category, ''), 'other') = 'other'"),
      earliest: one('SELECT MIN(created_at) FROM poc'),
      latest: one('SELECT MAX(created_at) FROM poc'),
      byKind, bySource, byCategory, byEngagement, topAssets, topComponents,
      categories: POC_CATEGORIES,
      dbPath: this.knowledgePath(),
    }
  }

  /**
   * Group the report by target, with a collapsible section for each IP / URL / /24 subnet.
   * As in report(), include confirmed or exploited vulnerabilities of medium severity or higher.
   */
  reportTargets(id, options = {}) {
    const privacy = reportPrivacy(this.db(id))
    // Strip credentials from addresses before replacing punctuation with underscores to keep them out of group names.
    const labelFor = value => slugTarget(privacy.text(value))
    const meta = readMeta(this.metaPathOf(id)) || {}
    const includeAll = options.all === true
    const allVulns = this.listVulns(id, { limit: 2000 }).items
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
    const isResult = (v) => v.status === 'confirmed' || v.status === 'exploited'
    const isReal = (v) => v.severity === 'critical' || v.severity === 'high' || v.severity === 'medium'
    const vulns = (includeAll ? allVulns : allVulns.filter((v) => isResult(v) && isReal(v)))
      .slice().sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9))
    const chain = this.listChain(id)
    const creds = this.listCredentials(id, {})
    const access = this.listAccess(id, {})
    const files = this.listAttackFiles(id, {})

    const targets = new Map()
    const ensure = (key) => {
      if (!targets.has(key)) {
        targets.set(key, { key, label: key, kind: /^\d{1,3}(\.\d{1,3}){3}$/.test(key) ? 'ip' : 'host', segment: '', vulns: [], chain: [], access: [], creds: [], files: [] })
      }
      return targets.get(key)
    }
    const assetIpOf = (assetId) => {
      if (assetId === null || assetId === undefined) return undefined
      const asset = this.getAsset(id, assetId)
      return asset === undefined ? undefined : asset.ip
    }
    for (const v of vulns) {
      const key = v.asset_ip || (v.target ? labelFor(v.target) : 'Unassigned target')
      const g = ensure(key)
      g.vulns.push(v)
      if (g.segment === '' && v.segment_cidr) g.segment = v.segment_cidr
    }
    for (const a of access) {
      const key = assetIpOf(a.asset_id) || labelFor(a.host)
      const g = ensure(key)
      g.access.push(a)
      if (g.segment === '') { const asset = a.asset_id === null || a.asset_id === undefined ? undefined : this.getAsset(id, a.asset_id); if (asset && asset.segment_cidr) g.segment = asset.segment_cidr }
    }
    for (const c of creds) ensure(assetIpOf(c.asset_id) || labelFor(c.host)).creds.push(c)
    for (const f of files) ensure(assetIpOf(f.asset_id) || labelFor(f.target)).files.push(f)
    for (const st of chain) if (st.asset_ip) ensure(st.asset_ip).chain.push(st)

    const renderVuln = (v) => {
      const out = []
      out.push(`#### [${(v.severity || 'info').toUpperCase()}] ${v.cve ? v.cve + ' — ' : ''}${v.title || ''}`, '')
      out.push(`- Target: ${v.target || '—'}`)
      out.push(`- Status: ${v.status === 'exploited' ? 'Exploited' : 'Confirmed'} · Confidence: ${v.confidence === null || v.confidence === undefined ? '—' : v.confidence} · Discovery method: ${v.source || '—'}`)
      out.push(`- Impact and evidence: ${v.evidence || '—'}`)
      out.push(...reportEvidence(this.listHttpEvidence(id, { vuln_id: v.id }), privacy))
      out.push('')
      return out
    }

    const groups = new Map()
    const list = []
    for (const g of targets.values()) {
      const lines = []
      lines.push(`## ${g.label}${g.segment ? '（' + g.segment + '）' : ''}`, '')
      lines.push(PRIVACY_NOTICE, '')
      const bySeverity = { critical: 0, high: 0, medium: 0 }
      for (const v of g.vulns) bySeverity[v.severity] = (bySeverity[v.severity] || 0) + 1
      lines.push(`- Vulnerabilities: ${g.vulns.length} (critical ${bySeverity.critical} · high ${bySeverity.high} · medium ${bySeverity.medium}) · Controlled assets ${g.access.length} · Credentials ${g.creds.length} · Attack files ${g.files.length}`, '')
      if (g.vulns.length) { lines.push('### Vulnerability findings', ''); for (const v of g.vulns) lines.push(...renderVuln(v)) }
      if (g.access.length) {
        lines.push('### Access gained', '')
        for (const a of g.access) lines.push(`- ${a.host} · ${a.username || '—'} · ${a.method || '—'} · ${a.privilege || '—'} · ${a.session_ref || ''}`)
        lines.push('')
      }
      if (g.creds.length) {
        lines.push('### Credentials', '')
        for (const c of g.creds) lines.push(`- ${c.host} · ${c.username || '—'} · ${c.secret_type || '—'} · ${c.privilege || '—'} · ${c.secret_ref || ''}`)
        lines.push('')
      }
      if (g.files.length) {
        lines.push('### Attack files', '')
        for (const f of g.files) lines.push(`- \`${f.name}\` (${f.kind}): ${f.description || '—'} | Result: ${f.evidence} | Path: ${f.path}`)
        lines.push('')
      }
      if (g.chain.length) {
        lines.push('### Attack chain', '')
        for (const st of g.chain) lines.push(`${st.seq}. [${st.stage}] ${st.title}${st.detail ? ' — ' + st.detail : ''}`)
        lines.push('')
      }
      const entry = {
        key: g.key, label: g.label, kind: g.kind, segment: g.segment || 'Unassigned',
        stats: { vulns: g.vulns.length, bySeverity, accesses: g.access.length, credentials: g.creds.length, files: g.files.length, chainSteps: g.chain.length },
        markdown: lines.join('\n'),
      }
      list.push(entry)
      const cidr = entry.segment
      if (!groups.has(cidr)) groups.set(cidr, { cidr, targets: [] })
      groups.get(cidr).targets.push(entry)
    }
    const grouped = Array.from(groups.values())
      .map((g) => ({ cidr: g.cidr, targets: g.targets.slice().sort((a, b) => b.stats.vulns - a.stats.vulns || a.label.localeCompare(b.label)) }))
      .sort((a, b) => a.cidr.localeCompare(b.cidr))
    return privacy.copy({
      generated_at: nowIso(),
      engagement: { id, name: meta.target_name || id, scope: meta.scope_cidrs || [] },
      groups: grouped,
      targets: list,
      totals: {
        targets: list.length,
        vulns: vulns.length,
        accesses: access.length,
        credentials: creds.length,
        files: files.length,
        filteredOut: allVulns.length - vulns.length,
      },
    })
  }

  /* ---------- Reports ---------- */

  /**
   * Generate a Markdown findings report.
   *
   * Include only confirmed or exploited vulnerabilities with critical, high or medium severity.
   * Omit candidates (candidate), false positives (false-positive) and low-severity or informational findings (low/info)
   * to keep the report focused. The asset inventory is available separately on the asset mapping page.
   * The report covers vulnerability findings (including raw requests for Burp/Yakit), the attack chain and internal network breaches,
   * access gained, credentials and remediation recommendations.
   *
   * @param id - Target id.
   * @param options - `{ all: true }` includes every vulnerability for internal review only.
   */
  report(id, options = {}) {
    const privacy = reportPrivacy(this.db(id))
    const meta = readMeta(this.metaPathOf(id)) || {}
    const includeAll = options.all === true
    const chain = this.listChain(id)
    const creds = this.listCredentials(id, {})
    const access = this.listAccess(id, {})
    const allVulns = this.listVulns(id, { limit: 2000 }).items
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
    const isResult = (v) => v.status === 'confirmed' || v.status === 'exploited'
    const isReal = (v) => v.severity === 'critical' || v.severity === 'high' || v.severity === 'medium'
    const vulns = (includeAll ? allVulns : allVulns.filter((v) => isResult(v) && isReal(v)))
      .slice()
      .sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9))
    const filteredOut = allVulns.length - vulns.length

    const lines = []
    const push = (...xs) => lines.push(...xs)
    const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
    for (const v of vulns) bySeverity[v.severity] = (bySeverity[v.severity] || 0) + 1
    const exploited = vulns.filter((v) => v.status === 'exploited').length

    push(`# Red team exercise report — ${meta.target_name || id}`, '')
    push(PRIVACY_NOTICE, '')
    push(`- Generated: ${nowIso()}`)
    push(`- Authorized scope: ${(meta.scope_cidrs || []).join(', ') || '(not recorded)'}`)
    push(`- Vulnerabilities: ${vulns.length} (critical ${bySeverity.critical} · high ${bySeverity.high} · medium ${bySeverity.medium}) · Exploited ${exploited} · Controlled assets ${access.length} · Credentials ${creds.length}`)
    push('')

    push('## 1. Vulnerability findings', '')
    if (!vulns.length) {
      push('No findings meet the reporting criteria for this exercise. Only confirmed or exploited vulnerabilities of medium severity or higher are included.', '')
    } else {
      for (const v of vulns) {
        push(`### [${(v.severity || 'info').toUpperCase()}] ${v.cve ? v.cve + ' — ' : ''}${v.title || ''}`, '')
        push(`- Target: ${v.target || '—'}`)
        push(`- Asset: ${v.asset_ip || '—'} (${v.segment_cidr || '—'})`)
        push(`- Status: ${v.status === 'exploited' ? 'Exploited' : 'Confirmed'} · Confidence: ${v.confidence === null || v.confidence === undefined ? '—' : v.confidence} · Discovery method: ${v.source || '—'}`)
        push(`- Impact and evidence: ${v.evidence || '—'}`)
        push(...reportEvidence(this.listHttpEvidence(id, { vuln_id: v.id }), privacy))
        push('')
      }
    }

    push('## 2. Attack chain', '')
    if (chain.length) {
      for (const s of chain) {
        push(`${s.seq}. **[${s.stage}] ${s.title}**`)
        if (s.asset_ip) push(`   - Asset: ${s.asset_ip}`)
        if (s.vuln_title || s.vuln_cve) push(`   - Vulnerability: ${s.vuln_cve ? s.vuln_cve + ' ' : ''}${s.vuln_title || ''}`)
        if (s.detail) push(`   - Details: ${s.detail}`)
        if (s.evidence_ref) push(`   - Evidence: ${s.evidence_ref}`)
      }
    } else push('(No attack chain steps recorded)')
    push('')

    push('## 3. Access gained and credentials', '')
    if (access.length) {
      push('| Host | Account | Method | Privilege | Evidence |', '| --- | --- | --- | --- | --- |')
      for (const a of access) push(`| ${a.host} | ${a.username || '—'} | ${a.method || '—'} | ${a.privilege || '—'} | ${a.session_ref || '—'} |`)
    } else push('(No usable access gained)')
    push('')
    if (creds.length) {
      push('| Host | Account | Type | Privilege | Reference |', '| --- | --- | --- | --- | --- |')
      for (const c of creds) push(`| ${c.host} | ${c.username || '—'} | ${c.secret_type || '—'} | ${c.privilege || '—'} | ${c.secret_ref || '—'} |`)
    } else push('(No credentials obtained)')
    push('')

    push('## 4. Remediation recommendations', '')
    const advice = []
    if (vulns.some((v) => v.cve)) advice.push('1. Prioritize patches for the components affected by the CVEs listed above. Establish a version baseline for those components and include them in patch management.')
    if (access.some((a) => a.method === 'webshell' || a.method === 'rce' || a.method === 'upload')) advice.push('2. Restrict file uploads and command execution. Disable execution in upload directories, validate uploads against an allowlist and run web processes with the minimum required privileges.')
    if (access.some((a) => a.method === 'vnc' || a.method === 'rdp' || a.method === 'ssh')) advice.push('3. Restrict remote administration. Keep VNC, RDP and SSH off the public internet and require strong passwords and multifactor authentication.')
    if (creds.some((c) => c.secret_type === 'connection-string')) advice.push('4. Prevent APIs and configuration files from exposing database connection strings. Store secrets in a central secrets manager and require authentication for API access.')
    advice.push(`${advice.length + 1}. Enforce consistent authentication and authorization checks across all APIs in this exercise. Maintain an API inventory and automate regression tests.`)
    push(...advice, '')

    if (filteredOut > 0 && !includeAll) {
      push(`> This report includes only confirmed or exploited vulnerabilities of medium severity or higher. Excluded records (${filteredOut}) include unverified findings, false positives and findings rated low or informational. See the Findings page to review them.`)
      push('')
    }

    return {
      markdown: privacy.text(lines.join('\n')),
      generated_at: nowIso(),
      stats: {
        results: vulns.length,
        bySeverity,
        exploited,
        filteredOut,
        accesses: access.length,
        credentials: creds.length,
        chainSteps: chain.length,
      },
    }
  }

  /* ---------- Write primitives ---------- */
  #upsertSegment(db, seg) {
    db.prepare(`INSERT INTO segment(cidr, ip_start, ip_end, org, asn, country, city, source, first_seen, last_seen)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(cidr) DO UPDATE SET
        org = COALESCE(excluded.org, segment.org),
        asn = COALESCE(excluded.asn, segment.asn),
        country = COALESCE(excluded.country, segment.country),
        city = COALESCE(excluded.city, segment.city),
        last_seen = excluded.last_seen`).run(
      seg.cidr, seg.ip_start ?? null, seg.ip_end ?? null, seg.org ?? null, seg.asn ?? null,
      seg.country ?? null, seg.city ?? null, seg.source ?? null, seg.first_seen ?? nowIso(), nowIso(),
    )
  }

  #upsertAsset(db, a) {
    const cidr = a.segment_cidr || cidrOf(a.ip)
    this.#upsertSegment(db, { cidr, source: a.provenance, first_seen: a.first_seen })
    const t = nowIso()
    /* discovered_at records when this database first saw the asset. Later imports update only last_seen,
       so the original discovery time is preserved even when the same asset is collected again. */
    db.prepare(`INSERT INTO asset(segment_cidr, ip, ip_int, state, primary_name, confidence, first_seen, last_seen, discovered_at, scope)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(segment_cidr, ip) DO UPDATE SET
        state = COALESCE(excluded.state, asset.state),
        primary_name = COALESCE(excluded.primary_name, asset.primary_name),
        scope = COALESCE(NULLIF(asset.scope, ''), excluded.scope),
        discovered_at = COALESCE(NULLIF(asset.discovered_at, ''), excluded.discovered_at),
        last_seen = excluded.last_seen`).run(
      cidr, a.ip, ipToInt(a.ip), a.state ?? 'unknown', a.primary_name ?? null, a.confidence ?? null,
      a.first_seen ?? t, t, a.discovered_at ?? t, a.scope || scopeOfIp(a.ip),
    )
    return db.prepare('SELECT id FROM asset WHERE segment_cidr = ? AND ip = ?').get(cidr, a.ip).id
  }

  #observe(db, entityKind, entityId, attr, value, provenance, tool, rawRef) {
    db.prepare(`INSERT INTO observation(entity_kind, entity_id, attr, value, provenance, tool, collected_at, raw_ref)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      entityKind, entityId, attr ?? null, value == null ? null : String(value),
      provenance ?? 'unknown', tool ?? null, nowIso(), rawRef ?? null,
    )
  }

  #edge(db, srcKind, srcId, dstKind, dstId, relation, confidence) {
    db.prepare(`INSERT INTO edge(src_kind, src_id, dst_kind, dst_id, relation, confidence, first_seen, last_seen)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(src_kind, src_id, dst_kind, dst_id, relation) DO UPDATE SET last_seen = excluded.last_seen`).run(
      srcKind, String(srcId), dstKind, String(dstId), relation, confidence ?? null, nowIso(), nowIso(),
    )
  }

  /** Rebuild the full-text index row for one asset. Lists, the graph and subsequent agents all share this index. */
  #reindex(db, assetId) {
    const a = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId)
    if (!a) return
    /* Skip indexing without FTS5. There is no index table, and listAssets uses LIKE for searches,
       so there is no need to fetch the fields for indexing. */
    if (!HAS_FTS5) return
    const names = db.prepare('SELECT name FROM asset_name WHERE asset_id = ?').all(assetId).map((r) => r.name).join(' ')
    const banners = db.prepare('SELECT banner FROM port WHERE asset_id = ? AND banner IS NOT NULL').all(assetId).map((r) => r.banner).join(' ')
    const titles = db.prepare('SELECT title FROM port WHERE asset_id = ? AND title IS NOT NULL').all(assetId).map((r) => r.title).join(' ')
      + ' ' + db.prepare('SELECT url FROM port WHERE asset_id = ? AND url IS NOT NULL').all(assetId).map((r) => r.url).join(' ')
      + ' ' + db.prepare(`SELECT s.product, s.name, s.version FROM service s JOIN port p ON p.id = s.port_id WHERE p.asset_id = ?`)
        .all(assetId).map((r) => [r.name, r.product, r.version].filter(Boolean).join(' ')).join(' ')
    const fps = db.prepare('SELECT vendor, product, version, category FROM fingerprint WHERE asset_id = ?')
      .all(assetId).map((r) => [r.category, r.vendor, r.product, r.version].filter(Boolean).join(' ')).join(' ')
    db.prepare('DELETE FROM asset_fts WHERE asset_id = ?').run(String(assetId))
    db.prepare('INSERT INTO asset_fts(asset_id, ip, names, banners, titles, fingerprints) VALUES(?,?,?,?,?,?)')
      .run(String(assetId), a.ip, names, banners, titles, fps)
  }

  /**
   * Import collection results in the shared ingest format used by the reconnaissance agent and external tools.
   * bundle = { scan:{tool,argv,agent_session_id}, segments:[], assets:[], edges:[] }
   * asset  = { ip, state, primary_name, provenance, tool, names:[{name,kind}],
   *            ports:[{port,proto,service,product,version,banner,provenance,tool,
   *                    fingerprints:[{category,vendor,product,version,evidence}]}] }
   */
  importBundle(id, bundle = {}) {
    const db = this.db(id)
    const counts = { segments: 0, assets: 0, ports: 0, services: 0, fingerprints: 0, names: 0, edges: 0 }
    let runId = null
    if (bundle.scan) {
      const r = db.prepare(`INSERT INTO scan_run(agent_session_id, tool, argv, started_at, status)
        VALUES(?,?,?,?,'completed')`).run(
        bundle.scan.agent_session_id ?? null, bundle.scan.tool ?? null,
        bundle.scan.argv ? JSON.stringify(bundle.scan.argv) : null, nowIso(),
      )
      runId = Number(r.lastInsertRowid)
    }
    db.exec('BEGIN')
    try {
      for (const seg of bundle.segments || []) { this.#upsertSegment(db, seg); counts.segments++ }
      for (const a of bundle.assets || []) {
        const provenance = a.provenance || 'active'
        const tool = a.tool || (bundle.scan && bundle.scan.tool) || null
        const assetId = this.#upsertAsset(db, Object.assign({}, a, { provenance }))
        counts.assets++
        for (const n of a.names || []) {
          db.prepare(`INSERT INTO asset_name(asset_id, name, kind, provenance, tool, first_seen, last_seen)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(asset_id, name, kind) DO UPDATE SET last_seen = excluded.last_seen`)
            .run(assetId, n.name, n.kind ?? 'domain', n.provenance ?? provenance, tool, nowIso(), nowIso())
          counts.names++
          this.#observe(db, 'asset', assetId, 'name', n.name, n.provenance ?? provenance, tool, runId)
          this.#edge(db, 'domain', n.name, 'asset', assetId, 'resolves')
        }
        if (a.primary_name) this.#observe(db, 'asset', assetId, 'primary_name', a.primary_name, provenance, tool, runId)
        for (const p of a.ports || []) {
          const pProv = p.provenance || provenance
          db.prepare(`INSERT INTO port(asset_id, proto, port, state, provenance, tool, banner, url, title, first_seen, last_seen)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(asset_id, proto, port) DO UPDATE SET
              state = excluded.state,
              banner = COALESCE(excluded.banner, port.banner),
              url = COALESCE(excluded.url, port.url),
              title = COALESCE(excluded.title, port.title),
              last_seen = excluded.last_seen`)
            .run(assetId, p.proto ?? 'tcp', Number(p.port), p.state ?? 'open', pProv, p.tool ?? tool,
              p.banner ?? null, p.url ?? null, p.title ?? null, nowIso(), nowIso())
          const portId = db.prepare('SELECT id FROM port WHERE asset_id = ? AND proto = ? AND port = ?')
            .get(assetId, p.proto ?? 'tcp', Number(p.port)).id
          counts.ports++
          this.#observe(db, 'port', portId, 'open', `${p.port}/${p.proto ?? 'tcp'}`, pProv, p.tool ?? tool, runId)
          if (p.service || p.product || p.version) {
            db.prepare(`INSERT INTO service(port_id, name, product, version, cpe, provenance, tool, first_seen, last_seen)
              VALUES(?,?,?,?,?,?,?,?,?)`).run(
              portId, p.service ?? null, p.product ?? null, p.version ?? null, p.cpe ?? null,
              pProv, p.tool ?? tool, nowIso(), nowIso(),
            )
            counts.services++
            this.#observe(db, 'port', portId, 'service', [p.service, p.product, p.version].filter(Boolean).join(' '), pProv, p.tool ?? tool, runId)
          }
          for (const fp of p.fingerprints || []) {
            db.prepare(`INSERT INTO fingerprint(asset_id, port_id, category, vendor, product, version, evidence, confidence, provenance, tool, first_seen, last_seen)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
              assetId, portId, fp.category ?? null, fp.vendor ?? null, fp.product ?? null, fp.version ?? null,
              fp.evidence ?? null, fp.confidence ?? null, fp.provenance ?? pProv, fp.tool ?? tool, nowIso(), nowIso(),
            )
            counts.fingerprints++
            this.#observe(db, 'asset', assetId, 'fingerprint',
              [fp.category, fp.vendor, fp.product, fp.version].filter(Boolean).join(' '),
              fp.provenance ?? pProv, fp.tool ?? tool, runId)
          }
        }
        this.#reindex(db, assetId)
      }
      for (const e of bundle.edges || []) {
        this.#edge(db, e.src_kind, e.src_id, e.dst_kind, e.dst_id, e.relation, e.confidence)
        counts.edges++
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return { scan_run_id: runId, counts, stats: this.stats(id) }
  }

  /* ---------- Prompts ---------- */

  /** The default prompt manifest stores the content hashes from the last time defaults were written for this target. */
  promptManifestPathOf(id) { return join(this.promptsDirOf(id), '.defaults.json') }

  readPromptManifest(id) {
    try {
      const raw = readFileSync(this.promptManifestPathOf(id), 'utf8')
      const data = JSON.parse(raw)
      return data !== null && typeof data === 'object' ? data : {}
    } catch { return {} }
  }

  writePromptManifest(id, manifest) {
    try {
      mkdirSync(this.promptsDirOf(id), { recursive: true })
      writeFileSync(this.promptManifestPathOf(id), JSON.stringify(manifest, null, 2), 'utf8')
    } catch { /* The prompts still work if saving the manifest fails. */ }
  }

  /**
   * Upgrade role prompts that still use an older built-in default. Preserve any edits made by the user.
   *
   * A prompt is a default if its content hash matches ① the last default written for this target (manifest) or
   * ② any previous default (LEGACY_PROMPT_HASHES). Treat other hashes as user edits.
   * Check on every prompt read (when the panel opens) so older targets also get updated defaults.
   *
   * @param id - Target id.
   * @param options - `{ force?: boolean }` Set force to overwrite even user edits during scripted bulk upgrades.
   * @returns `{ changed, kept, created }` where kept lists the roles whose custom prompts were preserved.
   */
  refreshDefaultPrompts(id, options = {}) {
    const manifest = this.readPromptManifest(id)
    let changed = 0
    let created = 0
    const kept = []
    for (const role of Object.keys(ROLE_TITLES)) {
      const next = DEFAULT_PROMPTS[role] || ''
      const p = join(this.promptsDirOf(id), `${role}.md`)
      /* Older targets have no prompt file for newly added roles such as asset assessment (assess) and the main session (plan) in v0.9.0.
         Create each missing file from the current default automatically. */
      if (!existsSync(p)) {
        if (next !== '') {
          mkdirSync(this.promptsDirOf(id), { recursive: true })
          writeFileSync(p, next, 'utf8')
          manifest[role] = promptHash(next)
          created += 1
        }
        continue
      }
      const cur = readFileSync(p, 'utf8')
      const h = promptHash(cur)
      const hNext = promptHash(next)
      if (h === hNext) { manifest[role] = hNext; continue }
      const wasDefault = options.force === true || manifest[role] === h || (LEGACY_PROMPT_HASHES[role] || []).includes(h)
      if (!wasDefault) { kept.push(role); continue }
      /* Save a .bak before overwriting so a misclassified prompt can be recovered. */
      try { copyFileSync(p, `${p}.bak-${Date.now()}`) } catch { /* ignore */ }
      writeFileSync(p, next, 'utf8')
      manifest[role] = hNext
      changed += 1
    }
    this.writePromptManifest(id, manifest)
    return { changed, kept, created }
  }

  listPrompts(id) {
    const dir = this.promptsDirOf(id)
    mkdirSync(dir, { recursive: true })
    this.refreshDefaultPrompts(id)
    return Object.entries(ROLE_TITLES).map(([role, title]) => {
      const p = join(dir, `${role}.md`)
      const exists = existsSync(p)
      return {
        role, title,
        /* Label the main session (plan) as a persona reference in the panel so users know it cannot be delegated. */
        planner: role === PLANNER_ROLE,
        dispatcher: role !== PLANNER_ROLE,
        content: exists ? readFileSync(p, 'utf8') : '',
        updated_at: exists ? statSync(p).mtime.toISOString() : null,
      }
    })
  }

  /** Restore the built-in role prompt after unwanted edits in the UI or to update an older target. */
  resetPrompts(id, role) {
    if (role !== undefined && role !== null) {
      this.savePrompt(id, role, DEFAULT_PROMPTS[role] || '')
      return { reset: [role] }
    }
    const done = []
    for (const r of Object.keys(ROLE_TITLES)) { this.savePrompt(id, r, DEFAULT_PROMPTS[r] || ''); done.push(r) }
    return { reset: done }
  }

  savePrompt(id, role, content) {
    if (!ROLE_TITLES[role]) throw new Error(`unknown role: ${role}`)
    mkdirSync(this.promptsDirOf(id), { recursive: true })
    const text = String(content ?? '')
    writeFileSync(join(this.promptsDirOf(id), `${role}.md`), text, 'utf8')
    /* Track whether this matches the current default. Defaults can upgrade automatically. Preserve custom prompts across upgrades. */
    const manifest = this.readPromptManifest(id)
    if (promptHash(text) === promptHash(DEFAULT_PROMPTS[role] || '')) manifest[role] = promptHash(text)
    else delete manifest[role]
    this.writePromptManifest(id, manifest)
    return { role, bytes: Buffer.byteLength(text) }
  }

}
