/**
 * Skill availability selfcheck (zero dependencies; the **single** piece of judging logic
 * shared by tools and the UI).
 *
 * Why it exists: skill bodies mention "local paths / environment variables / VPS addresses",
 * but **a skill being listed does not mean it can run**. A missing `FOFA_KEY`, a tool that
 * never landed in `$DSH_HOME/redteam/toolkit/`, a VPS that is still a placeholder — all of
 * that is only noticed once work actually starts, and by then someone is already inside the
 * range. So the judgement is collected in one place:
 *   · Agent side — `redteam_preflight` runs it before starting and asks the user directly
 *     for whatever is missing;
 *   · Panel side — the "Skill library" tab marks each skill with its availability status.
 *
 * Every issue comes with a **fix** too (`issues[].fix`, wording in `skill-fixes.js`): the
 * panel does not just say "what is unavailable", it tells the user "how to fix it".
 * `problems` is kept as a plain-text view (for older callers).
 *
 * What is judged (all of it objectively readable from the skill body):
 *   ① whether the body loads — only "the body cannot be read either, and the file really is
 *      not on this machine" marks the whole skill unavailable.
 *      A body in hand (the host supplied content) means the model can load that skill; a
 *      missing recorded path here is only a trace of **an older installation / another
 *      machine** (skill paths are absolute, so they inevitably point nowhere on a different
 *      machine) and must not be reported as unavailable because of it;
 *   ② environment variables (`os.environ["X"]` / `process.env.X`; `os.environ.get("X", "…")`
 *      with a default does not count);
 *   ③ local paths referenced in the body (absolute paths under toolkit / bin / local,
 *      `$DSH_HOME`, `~/`);
 *   ④ external infrastructure placeholders (such as an unfilled `<YOUR_VPS_IP>`).
 * ②③④ are only recorded as gaps. When the skill body describes a fallback, the skill can
 * still load while a tool or key is missing.
 *
 * Not judged: semantic correctness, permissions, target reachability — those are only known
 * once you actually attack.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixesForIssue } from './skill-fixes.js'

/** Expand $DSH_HOME / ${DSH_HOME} / ~ (all of these forms appear in skill bodies). */
export function expandSkillPath(p, env = process.env) {
  const dshHome = env.DSH_HOME || resolve(homedir(), '.dsh')
  let out = String(p).trim()
  out = out.replace(/\$\{DSH_HOME\}/g, dshHome).replace(/\$DSH_HOME/g, dshHome)
  if (out.startsWith('~/')) out = resolve(homedir(), out.slice(2))
  return out
}

/**
 * The two possible sources of `$DSH_HOME` on this machine.
 *
 * The plugin process resolves `process.env.DSH_HOME || homedir()/.dsh`; the host side's
 * `dshHomePath()` uses its own home. On a machine with a different disk / profile / an empty
 * `HOME` the two diverge, and trusting only one side marks the skill copies and toolkit paths
 * all as "missing" (the main reason skills show as unavailable on someone else's computer).
 */
export function dshHomeCandidates(env = process.env) {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  push(env.DSH_HOME)
  push(resolve(homedir(), '.dsh'))
  return out
}

/** A local path in the body counts as existing if it exists under **any** candidate home (trusting env alone would misreport the whole toolkit as missing). */
export function existsUnderAnyHome(raw, env = process.env) {
  for (const home of dshHomeCandidates(env)) {
    if (existsSync(expandSkillPath(raw, { ...env, DSH_HOME: home }))) return true
  }
  return false
}

/** Extract the names of environment variables that are "required but not set" from the skill body. */
export function requiredEnvOf(content) {
  const names = new Set()
  const body = String(content || '')
  /* Node side: process.env.X (there is no such thing as a default) */
  for (const m of body.matchAll(/process\.env\.([A-Z][A-Z0-9_]{2,})/g)) names.add(m[1])
  /* Python side: os.environ["X"] is required; os.environ.get("X", "default") has a fallback and does not count */
  for (const m of body.matchAll(/os\.environ(?:\.get)?[\[(]\s*["']([A-Z][A-Z0-9_]{2,})["']\s*(,)?/g)) {
    if (m[2] === undefined) names.add(m[1])
  }
  /* shell side: ${X:?required} is explicitly required; a bare $X is not judged (skills are full of placeholders like $TARGET) */
  for (const m of body.matchAll(/\$\{([A-Z][A-Z0-9_]{2,}):\?/g)) names.add(m[1])
  return Array.from(names)
}

/** A documentation file is not a tool. A file name for another OS or another CPU is not used to judge this machine as unavailable either. */
export function pathCountsOnThisHost(raw, platform = process.platform, arch = process.arch) {
  const base = String(raw).replace(/\\/g, '/').split('/').pop() || ''
  if (/\.(md|txt|json|ya?ml|csv)$/i.test(base)) return false
  const token = (name) => new RegExp('(?:^|[._-])(?:' + name + ')(?:[._-]|$)', 'i').test(base)
  if (platform === 'win32' && /\.(sh|bash)$/i.test(base)) return false
  if (platform === 'win32' && /\/\.local\/|\/\.kimi-webbridge\//.test(String(raw).replace(/\\/g, '/'))) return false
  const isWinName = /\.exe$/i.test(base) || token('windows|win32|win64')
  const isDarwin = token('darwin|macos')
  const isLinux = token('linux')
  const isArm = token('arm64|aarch64')
  const isAmd = token('amd64|x64|x86_64')
  if (platform === 'win32' && (isLinux || isDarwin)) return false
  if (platform === 'darwin' && (isWinName || isLinux)) return false
  if (platform !== 'win32' && platform !== 'darwin' && (isWinName || isDarwin)) return false
  if (isArm && arch !== 'arm64') return false
  if (isAmd && arch !== 'x64') return false
  return true
}

/** Local paths referenced in the body whose existence can be judged (absolute paths under toolkit / bin / local). */
export function referencedPathsOf(content) {
  const out = new Set()
  for (const m of String(content || '').matchAll(/(?:~|\$DSH_HOME|\/home\/[^\s"'`,)]+?)\/[\w./\u4e00-\u9fa5-]+/g)) {
    const raw = m[0].replace(/[，。；、：)）\]]+$/, '')
    if (!/\/(toolkit|bin|local)\//.test(raw)) continue
    if (/[<>{}*|]/.test(raw)) continue
    if (!pathCountsOnThisHost(raw)) continue
    out.add(raw)
  }
  return Array.from(out)
}

/** When the host skill service cannot list them, use this package's skills/redteam and $DSH_HOME/redteam/skills. */
export function bundledSkillSummaries() {
  const here = dirname(fileURLToPath(import.meta.url))
  /* Scan both candidate homes: the host uses its own home when listing skills by dshHomePath, so scanning only the env one gives "installed but not listed" on machines where the two diverge. */
  const dirs = [join(here, '..', '..', 'skills', 'redteam')]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'redteam', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  const seen = new Set()
  const out = []
  for (const dir of dirs) {
    let names
    try { names = readdirSync(dir) } catch { continue }
    for (const file of names) {
      if (!file.endsWith('.md')) continue
      const name = file.slice(0, -3)
      if (seen.has(name)) continue
      const filePath = join(dir, file)
      let content = ''
      try { content = readFileSync(filePath, 'utf8') } catch { content = '' }
      if (!content.trim()) continue
      seen.add(name)
      const title = (content.match(/^#\s+(.+)$/m) || [])[1] || name
      out.push({
        name,
        description: String(title).trim(),
        content,
        path: filePath,
        library: 'redteam',
        resourceBase: { kind: 'directory', path: dir },
      })
    }
  }
  return out
}

/** Official skills live in `$DSH_HOME/skills`. Red team skills live in this package's `skills/redteam` or `$DSH_HOME/redteam/skills`. */
export function skillLibraryOf(summary) {
  if (!summary || typeof summary !== 'object') return ''
  if (summary.library === 'official' || summary.library === 'redteam') return summary.library
  const n = [summary.path, summary.dir, summary.root, summary.resourceBase && summary.resourceBase.path]
    .filter((item) => typeof item === 'string')
    .join('\n')
    .replace(/\\/g, '/')
  if (/\/skills\/redteam(\/|$)/.test(n) || /\/redteam\/skills(\/|$)/.test(n)) return 'redteam'
  if (/\/skills(\/|$)/.test(n)) return 'official'
  return ''
}

/** Official user skills. Red team tool paths are not used to judge their availability. */
export function officialSkillSummaries() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dir = join(home, 'skills')
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const out = []
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || entry.name === '.system' || entry.name.startsWith('.')) continue
    let filePath = ''
    let name = ''
    if (entry.isDirectory()) {
      filePath = join(dir, entry.name, 'SKILL.md')
      name = entry.name
    } else if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'SKILL.md') {
      filePath = join(dir, entry.name)
      name = entry.name.slice(0, -3)
    } else {
      continue
    }
    if (seen.has(name) || !existsSync(filePath)) continue
    let content = ''
    try { content = readFileSync(filePath, 'utf8') } catch { continue }
    if (!content.trim()) continue
    seen.add(name)
    const title = (content.match(/^description:\s*(.+)$/m) || content.match(/^#\s+(.+)$/m) || [])[1] || name
    out.push({
      name,
      description: String(title).trim().replace(/^['"]|['"]$/g, ''),
      content,
      path: filePath,
      library: 'official',
      resourceBase: { kind: 'directory', path: dir },
    })
  }
  return out
}

/** The red team selfcheck only uses red team skills. Official skills do not take part in path judgement even when they appear in the host list. */
export function redteamSummariesForCheck(summaries, bundled, scoped) {
  const base = Array.isArray(bundled) ? bundled : []
  const names = new Set(base.map((item) => item && item.name).filter(Boolean))
  const picked = []
  const seen = new Set()
  for (const summary of Array.isArray(summaries) ? summaries : []) {
    if (!summary || !summary.name || seen.has(summary.name)) continue
    const library = skillLibraryOf(summary)
    if (library === 'official') continue
    if (library === 'redteam' || scoped === true || names.has(summary.name)) {
      seen.add(summary.name)
      picked.push(summary)
    }
  }
  for (const item of base) {
    if (!item || !item.name || seen.has(item.name)) continue
    seen.add(item.name)
    picked.push(item)
  }
  return picked
}

/** Read the body of the skill of the same name from a given skill root (null when unreadable). */
export function readSkillFromRoot(root, name) {
  if (typeof root !== 'string' || root === '') return null
  for (const dir of [root, resolve(root, String(name || ''))]) {
    for (const file of [resolve(dir, String(name || '') + '.md'), resolve(dir, 'SKILL.md')]) {
      try { if (existsSync(file)) return { path: file, content: readFileSync(file, 'utf8') } } catch { /* try the next one */ }
    }
  }
  return null
}

/** Call the fix-wording generator; any exception degrades to an empty string (the availability check must not fail because wording failed). */
function safeFix(issue) {
  try { return String(fixesForIssue(issue) || '') } catch { return '' }
}

/**
 * Check the availability of one skill.
 *
 * @param skill - `{ name, description?, content?, path?, root? }` (content is the skill body, root is the skill root it came from).
 * @param options - `{ env?: NodeJS.ProcessEnv, sameNameIn?: string[] }`.
 *   `sameNameIn` holds the **other roots that also register a skill of the same name**: skills
 *   of the same name are ranked by root order and the later one gets "shadowed". It is used
 *   here to catch "what actually loaded is the bundled placeholder version, while your own
 *   configured version sits after it".
 * @returns `{ name, status: 'available'|'broken'|'unknown', issues, problems, needs_user, checked, shadowed_by? }`
 *   `issues` is a list of `{ kind, detail, fix }` (`kind` ∈ file-missing / content-missing /
 *   env-missing / path-missing / placeholder / shadowed); `problems` is its detail text view.
 *   A missing path, a missing key and an unfilled placeholder all stay in issues and never
 *   set status to broken.
 *   status='unknown' means "the body cannot be read, so it cannot be judged" (e.g. a remote
 *   skill with metadata only whose body failed to load).
 */
export function checkSkill(skill, options = {}) {
  const env = options.env || process.env
  const name = skill && skill.name ? String(skill.name) : '(unnamed)'
  const content = skill && typeof skill.content === 'string' ? skill.content : ''
  const file = skill && typeof skill.path === 'string' ? skill.path : null
  const root = skill && typeof skill.root === 'string' ? skill.root : null
  const issues = []
  const needsUser = []
  /** Record one issue: detail is the "reason it is unavailable" shown to the user, fix is "how to fix it" (see skill-fixes.js). */
  const addIssue = (kind, detail, extra) => {
    const payload = Object.assign({ kind, skill: name }, extra || {})
    let fix = ''
    try { fix = String(fixesForIssue(payload) || '') } catch { fix = '' }
    issues.push(Object.assign({ kind, detail, fix }, extra || {}))
  }

  if (content.trim() === '') {
    /* The body cannot be read; two cases: the file should be on this machine but is not (it
       really cannot load → broken), and everything else (metadata only / a remote skill
       source / the host gave no body → cannot be judged → unknown). */
    const gone = file !== null && !existsSync(file)
    const detail = gone
      ? 'the skill file does not exist on this machine and the body cannot be read either: ' + file
      : 'the skill body cannot be read (metadata only): availability cannot be judged; load it once with the `skill` tool when needed'
    const kind = gone ? 'file-missing' : 'content-missing'
    return {
      name,
      status: gone ? 'broken' : 'unknown',
      issues: [{ kind, detail, fix: safeFix({ kind, skill: name, file: file || undefined }) }],
      problems: [detail],
      needs_user: [],
      checked: { file, env: [], paths: [] },
    }
  }
  /* A body in hand = the skill can load. The path here is only a hint: it is an absolute path
     resolved on some machine before, and on a different machine it inevitably points nowhere
     — record a non-blocking file-stale and do not mark the whole skill unavailable. */
  if (file !== null && !existsSync(file)) {
    addIssue('file-stale', 'the file path recorded for the skill does not exist on this machine (the skill body still loads): ' + file, { file })
  }

  const envNames = requiredEnvOf(content)
  const missingEnv = envNames.filter((n) => !env[n])
  for (const n of missingEnv) {
    addIssue('env-missing', 'missing environment variable ' + n, { env: n })
  }

  const paths = referencedPathsOf(content)
  const missingPaths = paths.filter((p) => !existsUnderAnyHome(p, env))
  if (missingPaths.length > 0) {
    addIssue('path-missing', 'referenced local paths do not exist: ' + missingPaths.slice(0, 6).join(', ')
      + (missingPaths.length > 6 ? ' and ' + missingPaths.length + ' in total' : ''), { paths: missingPaths })
  }

  /* External infrastructure placeholders: a `<YOUR_VPS_IP>` in a skill means it is not
     configured yet.
     But **an already configured deployment must not be misreported**: as soon as
     REDTEAM_VPS_HOST has a value, the placeholder in the skill body is just documentation
     (real commands substitute the configured value) and no longer counts as a gap.
     The order must be "check the configuration first, then the placeholder", otherwise these
     skills would always show broken on a machine with a configured VPS (template placeholders
     mixed with real configuration). */
  const vpsConfigured = typeof env.REDTEAM_VPS_HOST === 'string' && env.REDTEAM_VPS_HOST.trim() !== ''
  const placeholders = []
  if (!vpsConfigured) {
    if (content.includes('<YOUR_VPS_IP>') || content.includes('<YOUR_VPSIP>')) placeholders.push('VPS address')
    if (content.includes('<YOUR_VPS_HOSTNAME>') || content.includes('<VPS_HOSTNAME>')) placeholders.push('VPS hostname')
  }
  for (const p of placeholders) {
    addIssue('placeholder', p + ' is still a placeholder (the skill contains a placeholder, which means this machine/environment is not configured yet)', { placeholder: p })
    needsUser.push(p)
  }
  for (const n of missingEnv) needsUser.push('environment variable ' + n)

  /* Fallback: the same-named skill has a version with "fewer problems" in another root
     (usually the one the user configured themselves, but shadowed by the bundled placeholder
     version ranked ahead of it). Say so honestly instead of letting the user think the
     environment is unconfigured. */
  let shadowed = null
  for (const other of Array.isArray(options.sameNameIn) ? options.sameNameIn : []) {
    if (other === root) continue
    const alt = readSkillFromRoot(other, name)
    if (alt === null || alt.content === content) continue
    const verdict = checkSkill({ name, content: alt.content, path: alt.path }, { env })
    if (verdict.status === 'available' || verdict.problems.length < issues.length) {
      shadowed = { root: other, path: alt.path, status: verdict.status }
      addIssue('shadowed', '`' + other + '` also has a skill of the same name (' + verdict.status + '), '
        + 'but by skill root order this is the one loaded now (the unavailability reasons above come from this one)', { other_root: other })
      break
    }
  }

  /* Getting here means the body was certainly read → available. A missing tool / key /
     placeholder / a path from another machine is only recorded as a gap. */
  return {
    name,
    status: 'available',
    issues,
    problems: issues.map((x) => x.detail),
    needs_user: Array.from(new Set(needsUser)),
    ...(shadowed === null ? {} : { shadowed_by: shadowed.root, shadowed_path: shadowed.path }),
    checked: { file, env: envNames, missing_env: missingEnv, paths, missing_paths: missingPaths },
  }
}

/** Summarize the statuses of a batch of skills (used by the panel's top tags and the preflight return value). */
export function summarizeSkills(results) {
  const out = { total: results.length, available: 0, broken: 0, unknown: 0 }
  for (const r of results) out[r.status] = (out[r.status] || 0) + 1
  return out
}
