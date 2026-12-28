// The report is a view that can be copied and downloaded. Only the output copy is changed; the original evidence, user settings and scoring inputs stay untouched.
export const MASK = '[REDACTED]'
export const PRIVACY_NOTICE = '> [REDACTED] marks hidden authentication information. The report is for reading, not for use as the original request. Before sharing, check screenshots, attachments and free text separately.'

const privateNames = new Set([
  'authorization', 'proxyauthorization', 'auth', 'authz', 'bearer', 'cookie', 'cookie2',
  'setcookie', 'setcookie2', 'key', 'jwt', 'session', 'sessionid', 'sid', 'jsessionid',
  'phpsessid', 'pass', 'password', 'passwd', 'passkey', 'pwd', 'secretvalue', 'secretkey',
  'sig', 'tokens', 'csrf', 'xsrf', 'authkey', 'securitykey', 'apikeyid',
  'amzcredential', 'googcredential', 'awsaccesskeyid',
])

function sensitive(name) {
  let key = name
  if (key.includes('%')) {
    try { key = decodeURIComponent(key) } catch { return true }
  }
  // Recognize password, profile[password] and profile.password in forms alike.
  const parts = key.toLowerCase().split(/[.\[\]]/).filter(Boolean)
  return parts.some(part => {
    const name = part.replace(/^x[-_]/, '').replace(/[-_]/g, '')
    return privateNames.has(name) || /(?:token|apikey|accesskey|privatekey|secret|signature|password)$/.test(name)
  })
}

const params = /([?&#;])([^&;#?=\s"'<>]+)=([^&;#\s"\x60<>]*)/g
function privateParam(all, prefix, key, value) {
  if (sensitive(key) || /^code$/i.test(key)) return prefix + key + '=' + MASK
  // A redirect URL may wrap another layer of encoded authentication parameters. Do not expand it back into the report.
  if (/%(?:3d|40)/i.test(value)) {
    try {
      const decoded = decodeURIComponent(value)
      if (/\/\/[^\s/?#]+@/.test(decoded)
          || [...decoded.matchAll(params)].some(([, , name]) => sensitive(name) || /^code$/i.test(name))) {
        return prefix + key + '=' + MASK
      }
    } catch { return prefix + key + '=' + MASK }
  }
  return all
}

// Match field names and values separately so a non-sensitive outer field does not swallow keys of a nested object. A truncated quoted value is masked to the end of the line.
function redactFields(text) {
  const names = /(^|[?&#;,\s{("'\[])(["']?)([\w.%\[\]-]+)\2[ \t]*[:=][ \t]*/gm
  const scalar = /\s*("(?:\\.|[^"\\\r\n])*(?:"|$)|'(?:\\.|[^'\\\r\n])*(?:'|$)|\[REDACTED\]|[^\s&;#,"'\x60)}\]]*)/my
  let out = ''
  let cursor = 0
  for (const match of text.matchAll(names)) {
    if (match.index < cursor || !sensitive(match[3])) continue
    const start = match.index + match[0].length
    scalar.lastIndex = start
    const value = scalar.exec(text)?.[1] || ''
    const quote = match[2] === '"' && match[0].includes(':') ? '"' : (/^['"]/.test(value) ? value[0] : '')
    out += text.slice(cursor, start) + quote + MASK + quote
    cursor = scalar.lastIndex
    if ((value.startsWith('[') && value !== MASK) || value.startsWith('{')) {
      // When a complex authentication field cannot be split safely, do not keep a remainder that might still carry credentials.
      const end = text.indexOf('\n', start)
      cursor = end === -1 ? text.length : end
    }
  }
  return out + text.slice(cursor)
}

// Process the complete message first, then truncate for summaries. Authentication headers contain spaces, semicolons and folded lines, so masking only the first word is not enough.
const headers = /^([ \t]*)([\w.-]+)([ \t]*:[ \t]*)([^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/gm
// Attachment content is not parsed. In a multipart form the field name and the field value are on different lines.
const formPart = /(^content-disposition:[ \t]*form-data\b[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n)[\s\S]*?(?=\r?\n--|(?![\s\S]))/gim
function redactPlain(input) {
  const text = input
    .replace(formPart, (all, head) => {
      const field = /;[ \t]*name=[ \t]*["']?([^"';\s]+)/i.exec(head)
      return field && sensitive(field[1]) ? head + MASK : all
    })
    .replace(/<([\w.:-]+)(?:\s+[^<>]*)?>([^<]+|<!\[CDATA\[[\s\S]*?\]\]>)(?=<\/\1\s*>)/gi, (all, tag, content) =>
      sensitive(tag.split(':').pop()) ? all.slice(0, -content.length) + MASK : all)
    .replace(/(\/\/)[^\s/?#]+@/g, '$1')
    .replace(/(^|[\s'"])[\w.%+-]+:[^/?#@\s]+@(?=[\w\[])/gm, '$1')
    .replace(params, privateParam)
    .replace(headers, (all, indent, name, colon, value) => {
      if (sensitive(name)) return indent + name + colon + MASK
      if (/^host$/i.test(name)) return indent + name + colon + value.replace(/^\S+@/, '')
      return all
    })
    .replace(/\bBearer[ \t]+[a-z0-9+/_~.=-]+/gi, MASK)
    .replace(/(^|[\s'"(])((?:proxy-)?authorization|(?:set-)?cookie)[ \t]*:[ \t]*[^\r\n]+/gim,
      (_, prefix, name) => prefix + name + ': ' + MASK)
  return redactFields(text)
}

export function redactText(input) {
  const text = String(input ?? '')
  // Redact complete JSON (including request/response bodies) by key. Preserve the original formatting when no sensitive field is present.
  const gap = /\r?\n\r?\n/.exec(text)
  const start = gap && !/^\s*[{\[]/.test(text) ? gap.index + gap[0].length : 0
  const body = text.slice(start)
  if (!/^\s*[{\[]/.test(body) || !/[}\]]\s*$/.test(body)) return redactPlain(text)
  let data
  try { data = JSON.parse(body) } catch { return redactPlain(text) }
  let changed = false
  const prefix = redactPlain(text.slice(0, start))
  try {
    const json = JSON.stringify(data, (key, original) => {
      const cleaned = sensitive(key) ? MASK : typeof original === 'string' ? redactPlain(original) : original
      if (cleaned !== original) changed = true
      return cleaned
    })
    return prefix + (changed ? json : body)
  } catch (error) {
    if (error instanceof RangeError) return prefix + MASK + ' (JSON nesting too deep; body hidden)'
    throw error
  }
}

// Tool records may contain quotes, continuation lines and several authentication parameters. When they do, do not try to break down or restore the command.
export function redactCommand(value) {
  const text = String(value ?? '')
  if (/(?:^|\s)(?:-[buU]|--(?:cookie|user|proxy-user|oauth2-bearer|password|pass|token|api-key)(?=\s|=|$))/m.test(text)
      || /\b(?:authorization|cookie|api-key|token|secret|password)\s*:/i.test(text)) return MASK
  return redactText(text)
}

export function reportPrivacy(db) {
  // Registered long values may also show up on their own inside notes. Short values are handled by field only, to avoid replacing scores, dates and the like.
  const values = db.prepare(`SELECT secret_value AS value FROM credential WHERE length(secret_value) >= 4
    UNION ALL SELECT pass_key FROM webshell WHERE length(pass_key) >= 4`).all()
    .map(row => row.value).filter(value => typeof value === 'string')
    .sort((a, b) => b.length - a.length)
  function text(value) {
    let out = redactText(value)
    for (const secret of values) {
      if (out.includes(secret)) out = out.replaceAll(secret, MASK)
    }
    return out
  }

  // The same piece of evidence hangs under the phase, the item and the trace at once; the shared rules/template objects are not modified in place.
  const seen = new WeakMap()
  function copy(value, key = '') {
    if (typeof value === 'string') {
      // In grouped reports, key is the identifier the UI uses to pick a target, not an authentication field.
      if (value && key !== 'key' && sensitive(key)) return MASK
      return text(['tool', 'command', 'replay_cmd'].includes(key) ? redactCommand(value) : value)
    }
    if (!value || typeof value !== 'object') return value
    if (seen.has(value)) return seen.get(value)
    const result = Array.isArray(value) ? [] : {}
    seen.set(value, result)
    for (const [name, child] of Object.entries(value)) result[name] = copy(child, name)
    return result
  }
  return { text, copy }
}
