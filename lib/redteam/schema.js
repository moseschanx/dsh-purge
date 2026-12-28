import { DatabaseSync } from 'node:sqlite'
/* The single implementation of the scoring/judging rules lives in score-rules.js; this
   file keeps only the DDL and the migrations. parseTargetPort, used in migrate(), comes
   from there too; no local copy is kept. */
import { parseTargetPort } from './score-rules.js'

/**
 * Fact store schema and incremental migrations (zero dependencies).
 *
 * Extracted from core.js as its own module: **the DDL and migrations are the single
 * definition of the "shape of the data"**. Separating them from "how the data is used"
 * (the RedteamStore methods) means reading the schema no longer requires walking past
 * 500 lines of scoring logic, and changing a table structure no longer risks touching
 * business code by accident.
 *
 * Both migrations follow the same discipline: **check PRAGMA first, then ADD COLUMN**,
 * so they can run repeatedly and an old store never needs rebuilding.
 * An unreadable table structure is always treated as "no such column" (returns false),
 * leaving it to ensure to try the ALTER; treating it as "the column exists" instead would
 * make the migration be skipped silently, moving the failure point from "migration failed"
 * to the remote SQL execution path.
 */

/* ------------------------------------------------------------------ FTS5 capability detection */

/**
 * Whether this machine's `node:sqlite` ships FTS5.
 *
 * **It must be detected**: FTS5 is a compile-time option and differs between Node builds —
 * Node 22.14's `node:sqlite` lacks it (`no such module: fts5`), 22.23 has it. So it cannot
 * be assumed: when CI and local Node versions differ, the whole DDL fails to build.
 * Semantics: only when FTS5 is absent does search fall back to LIKE — machines with FTS5
 * behave exactly as before.
 *
 * `REDTEAM_NO_FTS5=1` forces the fallback path: once CI's Node switches to a version with
 * FTS5, the fallback branch would never run again, so a switch is kept that can trigger it
 * deliberately (see test/fts-fallback.test.mjs).
 */
export const HAS_FTS5 = (() => {
  if (process.env.REDTEAM_NO_FTS5 === '1') return false
  try {
    const probe = new DatabaseSync(':memory:')
    try {
      probe.exec('CREATE VIRTUAL TABLE __fts5_probe USING fts5(x)')
      return true
    } finally {
      probe.close()
    }
  } catch {
    return false
  }
})()

/* ------------------------------------------------------------------ FTS virtual table DDL */

/**
 * Two full-text search virtual tables. They are **exported separately** because they
 * depend on FTS5: on a build without FTS5, creating them throws
 * `no such module: fts5` and takes the whole DDL down with it.
 * Callers decide by `HAS_FTS5` whether to splice them into the DDL (see db() / kb() in
 * core.js).
 */
export const ASSET_FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS asset_fts USING fts5(
  asset_id UNINDEXED, ip, names, banners, titles, fingerprints
);
`

export const POC_FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS poc_fts USING fts5(
  poc_id UNINDEXED, title, cve, component, versions, tags, description, content
);
`

/* ------------------------------------------------------------------ Target store schema */

export const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS scan_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_session_id TEXT, tool TEXT, argv TEXT,
  started_at TEXT, finished_at TEXT, status TEXT DEFAULT 'running'
);

CREATE TABLE IF NOT EXISTS segment (
  cidr TEXT PRIMARY KEY, ip_start TEXT, ip_end TEXT,
  org TEXT, asn TEXT, country TEXT, city TEXT,
  source TEXT, first_seen TEXT, last_seen TEXT
);

CREATE TABLE IF NOT EXISTS asset (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  segment_cidr TEXT NOT NULL, ip TEXT NOT NULL, ip_int INTEGER,
  state TEXT DEFAULT 'unknown', primary_name TEXT, confidence REAL,
  first_seen TEXT, last_seen TEXT, discovered_at TEXT,
  test_status TEXT DEFAULT 'untested', test_notes TEXT, test_surface TEXT,
  test_updated_at TEXT, test_updated_by TEXT, blocked_count INTEGER DEFAULT 0,
  priority TEXT, potential TEXT, assess_reason TEXT, assessed_at TEXT, assessed_by TEXT,
  UNIQUE(segment_cidr, ip)
);

CREATE TABLE IF NOT EXISTS asset_name (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT,
  provenance TEXT, tool TEXT, first_seen TEXT, last_seen TEXT,
  UNIQUE(asset_id, name, kind)
);

CREATE TABLE IF NOT EXISTS port (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, proto TEXT DEFAULT 'tcp', port INTEGER NOT NULL,
  state TEXT DEFAULT 'open', provenance TEXT, tool TEXT, banner TEXT,
  url TEXT, title TEXT,
  first_seen TEXT, last_seen TEXT,
  UNIQUE(asset_id, proto, port)
);

CREATE TABLE IF NOT EXISTS service (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  port_id INTEGER NOT NULL, name TEXT, product TEXT, version TEXT, cpe TEXT,
  provenance TEXT, tool TEXT, first_seen TEXT, last_seen TEXT
);

CREATE TABLE IF NOT EXISTS fingerprint (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, port_id INTEGER,
  category TEXT, vendor TEXT, product TEXT, version TEXT,
  evidence TEXT, confidence REAL, provenance TEXT, tool TEXT,
  first_seen TEXT, last_seen TEXT
);

CREATE TABLE IF NOT EXISTS observation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_kind TEXT NOT NULL, entity_id INTEGER NOT NULL,
  attr TEXT, value TEXT, provenance TEXT, tool TEXT,
  scan_run_id INTEGER, collected_at TEXT, raw_ref TEXT
);

CREATE TABLE IF NOT EXISTS edge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  src_kind TEXT NOT NULL, src_id TEXT NOT NULL,
  dst_kind TEXT NOT NULL, dst_id TEXT NOT NULL,
  relation TEXT NOT NULL, confidence REAL, scan_run_id INTEGER,
  first_seen TEXT, last_seen TEXT,
  UNIQUE(src_kind, src_id, dst_kind, dst_id, relation)
);

CREATE TABLE IF NOT EXISTS tag (
  entity_kind TEXT NOT NULL, entity_id INTEGER NOT NULL, tag TEXT NOT NULL,
  note TEXT, created_by TEXT, created_at TEXT,
  PRIMARY KEY (entity_kind, entity_id, tag)
);

CREATE TABLE IF NOT EXISTS vuln (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, port_id INTEGER, cve TEXT, title TEXT, severity TEXT,
  source TEXT, confidence REAL, status TEXT, evidence TEXT, target TEXT,
  found_by_agent TEXT, found_at TEXT, gained TEXT, agent TEXT
);

/* Score points: taken from the attack-defense drill scoring rules; user-editable (points, enabled, category) */
CREATE TABLE IF NOT EXISTS score_point (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  category TEXT,
  points INTEGER DEFAULT 0,
  max_hits INTEGER DEFAULT 1,
  description TEXT,
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT, updated_at TEXT,
  /* ── Judging fields added for the "Breach and Intrusion Scoring Rules" (v0.11.0) ──
     rule: rule number (RULE 1…25); **score points in the same rule share that rule's cap**
     tier: tier within a rule (normal privilege / administrator privilege / bonus points…);
           the panel and the report group by it
     cap: cumulative score cap for that rule (0 = no cap)
     dedup_scope: how points are counted — service (same asset + same port counts only the
                  highest hit) / system (same system counts the highest privilege once)
                  / target (the whole target counts once) / none (sum per node on the map)
     legacy: 1 = legacy score point (kept after migration but disabled; historical reference
             only, not counted under the new rules) */
  /* src: the original serial number in the "Breach and Intrusion Scoring Rules (merged version)" (a merged row records the first original number); used only to reconcile against the original table */
  src INTEGER,
  rule INTEGER,
  tier TEXT,
  cap INTEGER DEFAULT 0,
  dedup_scope TEXT DEFAULT 'service',
  legacy INTEGER DEFAULT 0,
  /* builtin: 1 = a built-in score point shipped with the "Breach and Intrusion Scoring
     Rules" (points/cap/counting are locked by the rules, the user can only toggle
     enabled/disabled); 0 = a user-created point (freely editable and never removed by the
     seeding logic). Whether a point is built-in **must be decided by this flag**, not by a
     code list: a user-created score point judged to be a leftover of the old system would
     be deleted together with its hits the next time the scoring panel is read, while the
     write side still reports success. */
  builtin INTEGER DEFAULT 0
);

/* Score hit: a score point was achieved on a target */
/* Operation stage: the five stages of the full-chain attack path graph (content is editable) */
CREATE TABLE IF NOT EXISTS stage (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subtitle TEXT,
  color TEXT,
  goal TEXT,
  sections TEXT,
  tools TEXT,
  transition TEXT,
  sort_order INTEGER DEFAULT 0,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS score_hit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  point_id INTEGER NOT NULL,
  asset_id INTEGER, vuln_id INTEGER, step_id INTEGER, target TEXT,
  evidence TEXT, note TEXT,
  self_created INTEGER DEFAULT 0,
  port INTEGER,
  recorded_by TEXT, recorded_at TEXT,
  /* The actual points for this hit (NULL = use the score point's default points).
     The merged version folds several tiers of the same item into one row (e.g. server host
     privilege "normal 10 / admin 50", domain control "tier 1 50 / tier 2 20"), so **the
     tier difference can only live on each individual hit**; otherwise "only the highest
     privilege counts, once" cannot be expressed. */
  points INTEGER,
  /* Multiplier: G5 data volume doubled (×2) / G6 IPv6 results ×3. **It applies to the
     privilege points**, multiplying with points before being counted toward the cap. It is
     stored so the panel and report can explain "why this entry is worth 200 points",
     instead of leaving readers thinking the score is wrong. */
  multiplier REAL DEFAULT 1
);

/* Credential: secret_value stores the plaintext password/key (shown directly in the panel
   for easy reuse at any time), secret_ref points at the evidence file under runs/.
   Note: this store is local only; never commit the store file or exported contents to any
   repository. */
CREATE TABLE IF NOT EXISTS credential (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, host TEXT, username TEXT, secret_type TEXT,
  secret_value TEXT, secret_ref TEXT,
  privilege TEXT, source TEXT, tool TEXT, note TEXT,
  found_by_agent TEXT, found_at TEXT, agent TEXT,
  UNIQUE(host, username, secret_type)
);

/* Access session: a controlled access record obtained after gaining a foothold (the starting point for lateral movement) */
CREATE TABLE IF NOT EXISTS access_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, host TEXT, username TEXT, method TEXT, privilege TEXT,
  session_ref TEXT, note TEXT, found_by_agent TEXT, obtained_at TEXT
);

/* WebShell: a controllable entry that is already live. Agents can reuse it at any time, so nobody "reaches the end and forgets there is still a webshell" */
CREATE TABLE IF NOT EXISTS webshell (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, url TEXT NOT NULL, shell_type TEXT, pass_key TEXT,
  secret_ref TEXT, privilege TEXT,
  status TEXT DEFAULT 'unknown', last_check TEXT, check_note TEXT, latency_ms INTEGER,
  note TEXT, found_by_agent TEXT, created_at TEXT, updated_at TEXT, agent TEXT,
  UNIQUE(url, pass_key)
);

/* Internal tunnel: suo5 / socks5 / ssh -R / frp and the like. Records the entry, the listen address and the reachable segments */
CREATE TABLE IF NOT EXISTS tunnel (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, webshell_id INTEGER, kind TEXT, listen TEXT,
  entry TEXT, reach TEXT,
  entry_kind TEXT,
  status TEXT DEFAULT 'unknown', last_check TEXT, check_note TEXT, latency_ms INTEGER,
  pid TEXT, command TEXT, note TEXT, found_by_agent TEXT, created_at TEXT, updated_at TEXT, agent TEXT
);

/* HTTP evidence: the raw request/response, ready to paste into Burp Suite / Yakit for replay */
CREATE TABLE IF NOT EXISTS http_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vuln_id INTEGER, asset_id INTEGER, label TEXT,
  method TEXT, url TEXT, status INTEGER,
  request TEXT, response TEXT, note TEXT,
  captured_by TEXT, captured_at TEXT
);

/* Attack file: a script/POC/EXP that actually worked against a target (only verified, effective ones are recorded) */
CREATE TABLE IF NOT EXISTS attack_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target TEXT NOT NULL, target_kind TEXT, name TEXT NOT NULL, kind TEXT,
  path TEXT NOT NULL, description TEXT, evidence TEXT,
  asset_id INTEGER, vuln_id INTEGER, created_by TEXT, created_at TEXT,
  UNIQUE(target, name)
);

/* Attack chain step: a chain node recorded by a human or an agent, used by the attack chain
   page and the report. The tool/agent/result columns are the evidence for "how this step was
   done": explaining in the report where an account and password came from and how a tunnel
   was built relies on the tool and the raw command recorded on the step. */
CREATE TABLE IF NOT EXISTS attack_step (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seq INTEGER, stage TEXT, title TEXT, detail TEXT,
  asset_id INTEGER, vuln_id INTEGER, access_id INTEGER, point_id INTEGER,
  evidence_ref TEXT, tool TEXT, agent TEXT, result TEXT,
  recorded_by TEXT, recorded_at TEXT
);

/* Evidence screenshot: the "visible" material for a scoring result.
   Stored at: <target directory>/shots/; the store holds only the file name and metadata —
   images never go into SQLite.
   kind: screenshot = an on-site capture; card = an evidence excerpt card generated from the
   record. The report must label the two differently. */
CREATE TABLE IF NOT EXISTS shot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  point_id INTEGER, hit_id INTEGER, asset_id INTEGER, vuln_id INTEGER,
  target TEXT, label TEXT, note TEXT,
  file TEXT NOT NULL,
  kind TEXT DEFAULT 'screenshot',
  mime TEXT, bytes INTEGER, width INTEGER, height INTEGER, sha256 TEXT,
  source_ref TEXT, captured_at TEXT, found_by_agent TEXT, agent TEXT, created_at TEXT,
  UNIQUE(file)
);


CREATE INDEX IF NOT EXISTS ix_asset_segment ON asset(segment_cidr);
CREATE INDEX IF NOT EXISTS ix_asset_ip_int ON asset(ip_int);
CREATE INDEX IF NOT EXISTS ix_port_asset ON port(asset_id);
CREATE INDEX IF NOT EXISTS ix_port_port ON port(port);
CREATE INDEX IF NOT EXISTS ix_service_port ON service(port_id);
CREATE INDEX IF NOT EXISTS ix_service_name ON service(name, product, version);
CREATE INDEX IF NOT EXISTS ix_fp_asset ON fingerprint(asset_id);
CREATE INDEX IF NOT EXISTS ix_fp_product ON fingerprint(product, version);
CREATE INDEX IF NOT EXISTS ix_edge_src ON edge(src_kind, src_id);
CREATE INDEX IF NOT EXISTS ix_edge_dst ON edge(dst_kind, dst_id);
CREATE INDEX IF NOT EXISTS ix_obs_entity ON observation(entity_kind, entity_id);
CREATE INDEX IF NOT EXISTS ix_vuln_asset ON vuln(asset_id);
CREATE INDEX IF NOT EXISTS ix_vuln_sev ON vuln(severity, status);
CREATE INDEX IF NOT EXISTS ix_vuln_cve ON vuln(cve);
CREATE INDEX IF NOT EXISTS ix_cred_host ON credential(host);
CREATE INDEX IF NOT EXISTS ix_access_host ON access_session(host);
CREATE INDEX IF NOT EXISTS ix_webshell_status ON webshell(status);
CREATE INDEX IF NOT EXISTS ix_tunnel_status ON tunnel(status);
CREATE INDEX IF NOT EXISTS ix_shot_point ON shot(point_id);
CREATE INDEX IF NOT EXISTS ix_shot_hit ON shot(hit_id);
CREATE INDEX IF NOT EXISTS ix_shot_asset ON shot(asset_id);
CREATE INDEX IF NOT EXISTS ix_http_vuln ON http_evidence(vuln_id);
CREATE INDEX IF NOT EXISTS ix_http_asset ON http_evidence(asset_id);
CREATE INDEX IF NOT EXISTS ix_step_seq ON attack_step(seq, id);
CREATE INDEX IF NOT EXISTS ix_attack_target ON attack_file(target);
CREATE INDEX IF NOT EXISTS ix_score_hit_point ON score_hit(point_id);
/* The report/attack chain reads hits ordered by time (scoreReport's ORDER BY h.recorded_at, h.id) */
CREATE INDEX IF NOT EXISTS ix_score_hit_time ON score_hit(recorded_at, id);
/* The report's "which attack steps does this step link to" looks up by asset_id / vuln_id / step_id */
CREATE INDEX IF NOT EXISTS ix_score_hit_vuln ON score_hit(vuln_id);
CREATE INDEX IF NOT EXISTS ix_score_hit_step ON score_hit(step_id);
/* Attack steps looked up by asset/vuln (used by report provenance and by #hitTrace's fallback attribution) */
CREATE INDEX IF NOT EXISTS ix_step_asset ON attack_step(asset_id);
CREATE INDEX IF NOT EXISTS ix_step_vuln ON attack_step(vuln_id);
CREATE INDEX IF NOT EXISTS ix_step_recorded ON attack_step(recorded_at);
/* Assets filtered by C segment + state (clicking a C segment on the left of asset mapping uses this index) */
CREATE INDEX IF NOT EXISTS ix_asset_segment_state ON asset(segment_cidr, state);
/* HTTP evidence matched by target URL with a LIKE fallback (used when scoreReport finds no explicit link) */
CREATE INDEX IF NOT EXISTS ix_http_url ON http_evidence(url);
/* Tunnels/shells looked up by asset and status (needed by the session page and the attack chain) */
CREATE INDEX IF NOT EXISTS ix_tunnel_asset ON tunnel(asset_id);
CREATE INDEX IF NOT EXISTS ix_webshell_asset ON webshell(asset_id);
CREATE INDEX IF NOT EXISTS ix_credential_asset ON credential(asset_id);
CREATE INDEX IF NOT EXISTS ix_access_asset ON access_session(asset_id);
CREATE INDEX IF NOT EXISTS ix_score_hit_asset ON score_hit(asset_id);

CREATE VIEW IF NOT EXISTS v_asset_summary AS
SELECT a.id, a.ip, a.segment_cidr, a.state, a.primary_name, a.first_seen, a.last_seen,
  (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') AS open_ports,
  (SELECT COUNT(*) FROM observation o WHERE o.entity_kind = 'asset' AND o.entity_id = a.id AND o.provenance = 'passive') AS passive_signals,
  (SELECT COUNT(*) FROM observation o WHERE o.entity_kind = 'asset' AND o.entity_id = a.id AND o.provenance = 'active') AS active_signals
FROM asset a;

CREATE VIEW IF NOT EXISTS v_asset_service AS
SELECT p.asset_id, p.port, p.proto, p.provenance AS port_provenance,
       s.name AS service, s.product, s.version, s.provenance AS service_provenance
FROM port p LEFT JOIN service s ON s.port_id = p.id;
`

/* ------------------------------------------------------------------ Knowledge base schema */

export const KNOWLEDGE_DDL = `
CREATE TABLE IF NOT EXISTS poc (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,                -- stable identifier (slug); agents can reference it directly
  title TEXT NOT NULL,
  kind TEXT,                         -- poc | exp | script | template | payload
  category TEXT,                     -- category: rce / deserialization / file-upload / sqli / unauthorized / auth-bypass / weak-password / ssrf / xxe / path-traversal / file-read / info-leak / privesc / tunnel / other
  cve TEXT,                          -- CVE / CNVD / vendor identifier
  component TEXT,                    -- component/product (Weblogic, Shiro, Weaver OA…)
  versions TEXT,                     -- affected versions
  severity TEXT,
  language TEXT,                     -- python | go | java | bash | http | nuclei | js | php
  source TEXT,                       -- web | self | manual | nuclei-template | kb
  source_url TEXT,
  description TEXT,
  usage TEXT,                        -- usage / command-line example
  content TEXT,                      -- body (script / POC / raw request)
  path TEXT,                         -- location on disk (pocs/<code>/<file>), so an agent can cat it directly
  verified INTEGER DEFAULT 0,        -- whether it has been verified by an actual test
  verified_note TEXT,                -- evidence of verification (which target, what output)
  hit_count INTEGER DEFAULT 0,       -- number of times reused
  used_on TEXT,                      -- the target that last used it
  -- Provenance: the target and the asset where this knowledge was discovered/verified (creation time is created_at)
  engagement_id TEXT,
  engagement_name TEXT,
  asset_target TEXT,
  found_by_agent TEXT,
  tags TEXT,
  created_by TEXT, created_at TEXT, updated_at TEXT,
  UNIQUE(code)
);
CREATE INDEX IF NOT EXISTS ix_poc_cve ON poc(cve);
CREATE INDEX IF NOT EXISTS ix_poc_component ON poc(component);
CREATE INDEX IF NOT EXISTS ix_poc_kind ON poc(kind, verified);
/* Note: the category / source-engagement indexes **must not be written here** — an old
   knowledge.db's poc table does not have these columns yet, and CREATE INDEX throws
   "no such column: category" right inside exec(DDL), so the migration that adds the columns
   never even runs. They are created in migrateKnowledge() after the columns are added. */
`

/* ------------------------------------------------------------------ Knowledge base categories */



/**
 * Knowledge base categories (aligned with the score point / attack surface vocabulary): an
 * agent has to pick one when writing back, and the panel groups by it so the user can read
 * "one class at a time" instead of hundreds of flat rows.
 */
const POC_CATEGORIES = [
  { code: 'rce', name: 'Remote command execution', hint: 'Framework/middleware/component RCE, expression injection, template injection' },
  { code: 'deserialization', name: 'Deserialization', hint: 'Java/PHP/.NET deserialization chains, fastjson/jackson and the like' },
  { code: 'file-upload', name: 'File upload getshell', hint: 'Upload bypass, parser bugs, second-pass rendering, races' },
  { code: 'sqli', name: 'SQL injection', hint: 'Inject point validation, dumping the database, writing files, privilege escalation' },
  { code: 'unauthorized', name: 'Unauthorized access', hint: 'Unauthenticated interfaces/services (Redis, Docker, Actuator, Swagger calls)' },
  { code: 'auth-bypass', name: 'Auth bypass / privilege escalation', hint: 'Login bypass, JWT flaws, unauthorized read/write, logic flaws' },
  { code: 'weak-password', name: 'Weak password / password brute force', hint: 'Weak admin passwords, weak database passwords, default passwords' },
  { code: 'ssrf', name: 'SSRF', hint: 'Server-side request forgery, cloud metadata, internal probing jump host' },
  { code: 'xxe', name: 'XXE', hint: 'XML external entity reads and SSRF' },
  { code: 'path-traversal', name: 'Path traversal / arbitrary file read', hint: 'Path traversal, arbitrary file read, source/config reads' },
  { code: 'info-leak', name: 'Information disclosure', hint: 'Config/credential/source/backup leaks (the ones that can be upgraded to a score)' },
  { code: 'privesc', name: 'Privilege escalation / lateral movement', hint: 'Local privilege escalation, credential reuse, Pass-the-Hash, lateral movement tools' },
  { code: 'tunnel', name: 'Tunnel / proxy', hint: 'suo5, frp, chisel, Neo-ReGeorg, internal proxies' },
  { code: 'other', name: 'Other', hint: 'Does not belong to any class above (state the purpose)' },
]
export { POC_CATEGORIES }

/** Category code → display name (unknown values are returned as-is; user-defined values are allowed). */
export function pocCategoryName(code) {
  const hit = POC_CATEGORIES.find((c) => c.code === String(code || ''))
  return hit ? hit.name : (code ? String(code) : 'Uncategorized')
}

/**
 * Category guess for old entries (tags entries whose category is empty during migration).
 * It is driven by keywords in code/title/component — a hit puts it in that class, and only
 * when nothing matches does it fall to `other`.
 * Order is priority: the more specific comes first (e.g. "arbitrary file upload" beats the
 * generic "upload").
 * Newly written entries use the `category` argument of `redteam_poc_add` and do not go
 * through here.
 */
export function guessPocCategory(text) {
  const t = String(text || '').toLowerCase()
  const has = (...words) => words.some((w) => t.includes(w))
  if (has('deserialization', 'deserial', 'shiro', 'fastjson', 'weblogic', 'log4j', 'jackson')) return 'deserialization'
  if (has('file upload', 'file-upload', 'fileupload', 'upload', 'getshell', 'webshell', 'write shell')) return 'file-upload'
  if (has('sql injection', 'sqli', 'sql-injection', 'database dump', 'union select')) return 'sqli'
  if (has('weak password', 'brute', 'default password', 'default credential', 'hydra')) return 'weak-password'
  if (has('tunnel', 'socks', 'suo5', 'frp', 'chisel', 'regeorg', 'proxy')) return 'tunnel'
  if (has('unauthorized', 'unauth', 'no auth', 'without authentication', 'unauthenticated', 'no authentication')) return 'unauthorized'
  if (has('auth bypass', 'authentication bypass', 'authorization bypass', 'jwt', 'logic flaw', 'captcha bypass', 'auth-bypass')) return 'auth-bypass'
  if (has('rce', 'command execution', 'code execution', 'expression injection', 'template injection', 'ssti', 'command injection', 'remote execution')) return 'rce'
  if (has('ssrf', 'server-side request forgery')) return 'ssrf'
  if (has('xxe', 'external entity')) return 'xxe'
  if (has('arbitrary file read', 'file read', 'directory traversal', 'path traversal', 'lfi', 'arbitrary file download')) return 'path-traversal'
  if (has('privilege escalation', 'lateral movement', 'pass-the-hash', 'mimikatz', 'impacket', 'credential reuse')) return 'privesc'
  if (has('information disclosure', 'config leak', 'sensitive information', 'source leak', 'leak')) return 'info-leak'
  return 'other'
}

/* ------------------------------------------------------------------ Target store migrations */

/**
 * Lightweight migration: add columns to an existing store. Check PRAGMA, then ADD COLUMN;
 * safe to run repeatedly. It only runs when a column is new, so an old target store never
 * needs rebuilding.
 */
export function migrate(db) {
  const has = (table, column) => {
    try {
      return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)
    } catch {
      /* an unreadable table structure must return false (= "no such column") so ensure
         tries the ALTER. Returning true would make the migration be skipped silently and the
         code would then write SQL against the new column, surfacing as a remote SQL error
         rather than a failed migration. */
      return false
    }
  }
  const ensure = (table, column, ddl) => {
    if (has(table, column)) return false
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`) } catch { /* ignore during concurrent migrations */ }
    return true
  }
  ensure('vuln', 'target', 'TEXT')
  ensure('vuln', 'found_by_agent', 'TEXT')
  ensure('vuln', 'found_at', 'TEXT')
  ensure('port', 'url', 'TEXT')
  ensure('port', 'title', 'TEXT')
  ensure('asset', 'test_status', "TEXT DEFAULT 'untested'")
  ensure('asset', 'test_notes', 'TEXT')
  ensure('asset', 'test_surface', 'TEXT')
  ensure('asset', 'test_updated_at', 'TEXT')
  ensure('asset', 'test_updated_by', 'TEXT')
  ensure('asset', 'blocked_count', 'INTEGER DEFAULT 0')
  ensure('asset', 'priority', 'TEXT')
  ensure('asset', 'potential', 'TEXT')
  ensure('asset', 'assess_reason', 'TEXT')
  ensure('asset', 'assessed_at', 'TEXT')
  ensure('asset', 'assessed_by', 'TEXT')
  /* Discovery time: the moment this asset **first entered this store** (not refreshed on
     repeated collection, so "when was this one found" is answerable).
     It is not the same as first_seen (the first-seen time given by the data source/tool);
     both are kept. */
  ensure('asset', 'discovered_at', 'TEXT')
  /* The agent role that produced this record (recon/assess/vuln-scan/exploit/internal);
     the report must spell out "who found it, and how it was obtained" */
  ensure('vuln', 'agent', 'TEXT')
  ensure('credential', 'agent', 'TEXT')
  ensure('webshell', 'agent', 'TEXT')
  ensure('tunnel', 'agent', 'TEXT')
  /* Attack step: which tool/command was used, and who recorded it. "How the tunnel was built, how the shell was dropped" is spelled out by these three columns */
  ensure('attack_step', 'tool', 'TEXT')
  ensure('attack_step', 'agent', 'TEXT')
  ensure('attack_step', 'result', 'TEXT')
  /* Internal/external dimension: internal (internal/private address) | external (reachable from the internet). Manual assignment takes precedence over automatic derivation */
  ensure('asset', 'scope', 'TEXT')
  /* What was gained through this vulnerability: account privileges / server privileges / internal tunnel / score points and so on */
  ensure('vuln', 'gained', 'TEXT')
  /* Plaintext credential: the panel must show the password directly, not just a reference (the store is local; exporting/committing it is forbidden) */
  ensure('credential', 'secret_value', 'TEXT')
  /* Score points restructured for the "Breach and Intrusion Scoring Rules" (v0.11.0):
     rule/tier/cap/dedup_scope carry "rule number + tier + cap for that rule + counting rule".
     After the columns are added to an old store, seedScorePoints() runs a one-time migration
     (old default points become legacy and disabled; score points for 25 rules are added);
     user-created score points and all historical hits are always kept. */
  ensure('score_point', 'rule', 'INTEGER')
  ensure('score_point', 'tier', 'TEXT')
  ensure('score_point', 'cap', 'INTEGER DEFAULT 0')
  ensure('score_point', 'dedup_scope', "TEXT DEFAULT 'service'")
  ensure('score_point', 'legacy', 'INTEGER DEFAULT 0')
  /* builtin: distinguishes built-in points from user-created points (see the schema comment).
     An old store gets the column as 0 first, then seedScorePoints backfills it from the code
     list in DEFAULT_SCORE_POINTS. */
  ensure('score_point', 'builtin', 'INTEGER DEFAULT 0')
  ensure('score_point', 'src', 'INTEGER')
  /* G5 / G6 multiplier (added to old stores; default 1 = no amplification) */
  ensure('score_hit', 'multiplier', 'REAL DEFAULT 1')
  /* Each hit carries its own points (required once the merged version folded tiers into one row; see the score_hit table comment) */
  ensure('score_hit', 'points', 'INTEGER')
  /* Score categories have no limit on the number of hits (the max_hits column is kept only for compatibility with old store layouts; scoring no longer uses it) */
  /* Score ↔ vulnerability/step links: used to fetch the raw request for the report and to draw flow-chart edges */
  ensure('score_hit', 'vuln_id', 'INTEGER')
  ensure('score_hit', 'step_id', 'INTEGER')
  ensure('attack_step', 'point_id', 'INTEGER')
  /* The attack chain was rebuilt from scratch: the old five-stage rows are voided entirely and the attck column is removed */
  try {
    /* Note: 'target' has the same name in both the old and the new version, so it must be distinguished by name, or the second open would delete the new-version stage */
    db.prepare("DELETE FROM stage WHERE code IN ('external','foothold','tunnel','privilege')").run()
    db.prepare("DELETE FROM stage WHERE code = 'target' AND name = 'Target system privilege'").run()
    db.prepare("DELETE FROM stage WHERE code NOT IN ('recon','internet','boundary','internal','target')").run()
  } catch { /* the table does not exist yet; ignore */ }
  if (has('stage', 'attck')) {
    try { db.exec('ALTER TABLE stage DROP COLUMN attck') } catch { /* keep it if the old SQLite does not support this */ }
  }
  /* The stage on an attack step: old values are the previous version's stage codes, cleared
     so they can be remapped from the legacy stage.
     Note: 'target' is still a valid stage in the new version (⑤ target privileges) and must
     not be cleared along with them — otherwise every time a target is opened, steps and
     scores that "explicitly specify ⑤" fall back to automatic derivation. */
  try {
    db.prepare("UPDATE attack_step SET stage_code = NULL WHERE stage_code IN ('external','foothold','tunnel','privilege')").run()
    db.prepare("UPDATE score_hit SET stage_code = NULL WHERE stage_code IN ('external','foothold','tunnel','privilege')").run()
  } catch { /* ignore */ }
  /* Stage attribution is now derived automatically per hit; stage_code on score points is obsolete */
  if (has('score_point', 'stage_code')) {
    try { db.exec('ALTER TABLE score_point DROP COLUMN stage_code') } catch { /* ignore */ }
  }
  /* The blue-team perspective was removed from the operation stages: drop that column from old stores (ignore failure; it does not affect use) */
  if (has('stage', 'blue_team')) {
    try { db.exec('ALTER TABLE stage DROP COLUMN blue_team') } catch { /* keep it if the old SQLite does not support this */ }
  }
  /* Stage attribution: a hit may override it explicitly (derived automatically by default); attack steps record their stage */
  ensure('score_hit', 'stage_code', 'TEXT')
  /* Self-created account flag: an account you registered/created yourself does not count as a scored privilege, it is process record only (old data defaults to 0) */
  ensure('score_hit', 'self_created', 'INTEGER DEFAULT 0')
  /* Which "service" the score falls on: account scores are capped per (asset, port), so one
     service counts its highest privilege only once.
     The port is resolved at write time (the port passed by the tool → the port in target →
     the single port registered for that asset); old data is backfilled once from target when
     the target is opened. */
  ensure('score_hit', 'port', 'INTEGER')
  try {
    const p = db.prepare("SELECT COUNT(*) AS n FROM score_hit WHERE port IS NULL AND target IS NOT NULL AND target <> ''").get().n
    if (p > 0) {
      const upd = db.prepare('UPDATE score_hit SET port = ? WHERE id = ?')
      for (const row of db.prepare("SELECT id, target FROM score_hit WHERE port IS NULL AND target IS NOT NULL AND target <> ''").all()) {
        const port = parseTargetPort(row.target)
        if (port !== null) upd.run(port, row.id)
      }
    }
  } catch { /* the table does not exist yet; ignore */ }
  /* Tunnel entry ownership: decides whether this channel really crosses the target boundary (self-only is not a breach) */
  ensure('tunnel', 'entry_kind', 'TEXT')
  if (ensure('attack_step', 'stage_code', 'TEXT')) {
    try {
      const stmt = db.prepare('UPDATE attack_step SET stage_code = ? WHERE stage = ?')
      for (const [legacy, code] of Object.entries(LEGACY_STAGE_MAP)) stmt.run(code, legacy)
    } catch { /* ignore */ }
  }
  /* Old store backfill: distinguish internal/external automatically by IP ownership */
  try {
    db.exec(`UPDATE asset SET scope = (${SCOPE_SQL}) WHERE scope IS NULL OR scope = ''`)
  } catch { /* the table is empty on first creation; ignore */ }
  /* Old store backfill of the discovery time: fill a missing discovered_at from first_seen (better than blank) */
  try {
    db.exec("UPDATE asset SET discovered_at = COALESCE(first_seen, last_seen) WHERE discovered_at IS NULL OR discovered_at = ''")
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ Knowledge base migrations */

/**
 * Lightweight knowledge base migration: add columns to an existing knowledge.db (category /
 * provenance). Like the target store migration it checks PRAGMA before ADD COLUMN, is safe
 * to run repeatedly, and needs no rebuild of an old store.
 */
export function migrateKnowledge(db) {
  const has = (column) => {
    try {
      return db.prepare('PRAGMA table_info(poc)').all().some((row) => row.name === column)
    } catch { return true }
  }
  const ensure = (column, ddl) => {
    if (has(column)) return
    try { db.exec(`ALTER TABLE poc ADD COLUMN ${column} ${ddl}`) } catch { /* ignore during concurrent migrations */ }
  }
  ensure('category', 'TEXT')
  ensure('engagement_id', 'TEXT')
  ensure('engagement_name', 'TEXT')
  ensure('asset_target', 'TEXT')
  ensure('found_by_agent', 'TEXT')
  try { db.exec('CREATE INDEX IF NOT EXISTS ix_poc_category ON poc(category)') } catch { /* ignore */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS ix_poc_engagement ON poc(engagement_id)') } catch { /* ignore */ }
  /* Old entries have no category: guess one from code/title/component keywords (the guessing logic has a single copy; see guessPocCategory) */
  try {
    const rows = db.prepare("SELECT id, code, title, component FROM poc WHERE COALESCE(category, '') = ''").all()
    const upd = db.prepare('UPDATE poc SET category = ? WHERE id = ?')
    for (const row of rows) {
      upd.run(guessPocCategory([row.code, row.title, row.component].filter(Boolean).join(' ')), row.id)
    }
  } catch { /* ignore */ }
}
