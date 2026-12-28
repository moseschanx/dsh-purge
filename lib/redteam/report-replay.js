import { MASK, redactCommand, redactText } from './report-privacy.js'

/**
 * Report replay helpers (pure functions, zero dependencies).
 *
 * Goal: give **every score in the report** a reproduction entry that can be followed,
 * instead of just saying "no original request was recorded". The data is all in the
 * store (the tool of the attack step, the target URL, the evidence text); here it is
 * turned into messages Yakit can replay and commands a terminal can run directly.
 *
 * Two hard rules:
 *   · **Anything synthesized must be labelled as such** (`synthesized: true`) — an
 *     inferred request is not the same level of trust as a real capture, and the report
 *     must make that obvious at a glance so the reviewer never mistakes inference for
 *     evidence.
 *   · Synthesize only when "there is enough information": only with a URL or an explicit
 *     curl/httpie command, otherwise leave it empty and give instructions for filling it
 *     in rather than inventing something.
 */

/**
 * Parse scheme / host / port / path out of target, to complete a synthesized request.
 *
 * The bracketed IPv6 form must be handled explicitly: in `http://[2001:db8::1]:8080/x`
 * the "colons inside the IPv6 address" and the "port separator colon" are mixed
 * together, so one regex matching both goes wrong (measured: host parsed as
 * `2001:db8:`, path became `:8080/x`, and the first line of the synthesized message
 * turned into `GET :8080/x HTTP/1.1`).
 * So it is done in two steps: take the authority from the brackets first, then strip the
 * port at the "last colon".
 *
 * @param target - a string like `http://h:8080/p` / `10.0.0.5:6379` / `[::1]:22`.
 * @returns `{ scheme, host, port, path, authority }`; null when it cannot be parsed.
 */
function parseTarget(target) {
  const t = String(target || '').trim()
  if (t === '') return null
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s]+)([^#\s]*)?/i.exec(t)
  if (url !== null) {
    const scheme = url[1].toLowerCase()
    const at = url[2].lastIndexOf('@')
    const authority = at === -1 ? url[2] : url[2].slice(at + 1)
    if (authority === '') return null
    const rawPath = redactText(url[3])
    const path = rawPath === '' ? '/' : (rawPath.startsWith('?') ? '/' + rawPath : rawPath)
    /* bracketed IPv6: [2001:db8::1]:8080 → host 2001:db8::1, port 8080 */
    const bracket = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(authority)
    if (bracket !== null) {
      return {
        scheme, host: bracket[1], port: bracket[2] === undefined ? (scheme === 'https' ? 443 : 80) : Number(bracket[2]),
        path, authority, ipv6: true,
      }
    }
    const portMatch = /:(\d{1,5})$/.exec(authority)
    const host = portMatch === null ? authority : authority.slice(0, -portMatch[0].length)
    if (host === '') return null
    return {
      scheme, host,
      port: portMatch === null ? (scheme === 'https' ? 443 : 80) : Number(portMatch[1]),
      path, authority, ipv6: false,
    }
  }
  /* no scheme written: host[:port], brackets must be recognized first here too */
  const bracket = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(t)
  if (bracket !== null) {
    return { scheme: null, host: bracket[1], port: bracket[2] === undefined ? null : Number(bracket[2]), path: null, authority: t, ipv6: true }
  }
  if (t.includes('@')) return null
  const bare = /^([^\s/?#:]+)(?::(\d{1,5}))?$/.exec(t)
  if (bare !== null) {
    return { scheme: null, host: bare[1], port: bare[2] === undefined ? null : Number(bare[2]), path: null, authority: t, ipv6: false }
  }
  /* unrecognized shape (a bare host with a path, etc.): take the first segment as the host and leave the rest to the caller */
  const head = /^([^\s/?#]+)/.exec(t)
  if (head === null) return null
  return { scheme: null, host: head[1], port: null, path: null, authority: t, ipv6: false }
}

/** What tool this command looks like (used to decide whether it can serve as a replay command directly). */
function commandKind(tool) {
  const t = String(tool || '').trim()
  if (t === '') return null
  if (/^curl\b/i.test(t)) return 'curl'
  if (/^http(ie| x)?\b/i.test(t) || /^http\s/i.test(t)) return 'httpie'
  if (/^(nuclei|ffuf|feroxbuster|gobuster|dirsearch|sqlmap|hydra|nmap|masscan|fscan|gogo)\b/i.test(t)) return 'scanner'
  if (/^(msfconsole|use\s|set\s)/i.test(t)) return 'msf'
  if (/^(python|python3|java|go run|node)\b/i.test(t)) return 'script'
  return 'other'
}

/**
 * Pull the URL and method out of a curl command (to fill in a replayable HTTP message).
 * Conservative parsing only: null when it cannot be extracted, no guessing.
 */
function parseCurl(tool) {
  const t = String(tool || '').trim()
  if (!/^curl\b/i.test(t)) return null
  const urlMatch = /(https?:\/\/[^\s'"]+)/i.exec(t)
  if (urlMatch === null) return null
  const methodMatch = /(?:-X|--request)\s+([A-Z]+)/i.exec(t)
  const dataMatch = /(?:-d|--data(?:-raw|-binary|-urlencode)?)\s+(?:'([^']*)'|"([^"]*)"|(\S+))/i.exec(t)
  const headerMatches = Array.from(t.matchAll(/(?:-H|--header)\s+(?:'([^']*)'|"([^"]*)")/gi))
    .map((m) => m[1] !== undefined ? m[1] : m[2])
    .filter((x) => typeof x === 'string' && x.includes(':'))
  const cookieMatch = /(?:-b|--cookie)\s+(?:'([^']*)'|"([^"]*)"|(\S+))/i.exec(t)
  const data = dataMatch === null ? null : (dataMatch[1] ?? dataMatch[2] ?? dataMatch[3] ?? null)
  const method = methodMatch !== null ? methodMatch[1].toUpperCase() : (data === null ? 'GET' : 'POST')
  return {
    url: urlMatch[1], method, data,
    headers: headerMatches,
    cookie: cookieMatch === null ? null : (cookieMatch[1] ?? cookieMatch[2] ?? cookieMatch[3] ?? null),
    insecure: /(^|\s)-k(\s|$)|--insecure/.test(t),
    followRedirect: /(^|\s)-L(\s|$)|--location/.test(t),
  }
}

/**
 * Synthesize an HTTP message that can be pasted into Yakit Repeater.
 * @param options - `{ url, method, data, headers, cookie, insecure, followRedirect }`
 * @returns the message text, or null when there is not enough information.
 */
function buildHttpRequest(options = {}) {
  const target = parseTarget(options.url)
  if (target === null) return null
  const scheme = target.scheme || 'http'
  /* the Host header for IPv6 must carry brackets (RFC 3986), otherwise it is an invalid header */
  const hostText = target.ipv6 ? '[' + target.host + ']' : target.host
  const defaultPort = scheme === 'https' ? 443 : 80
  const hostHeader = (target.port !== null && target.port !== defaultPort)
    ? hostText + ':' + target.port
    : hostText
  const path = options.path !== undefined && options.path !== null && options.path !== ''
    ? options.path
    : (target.path || '/')
  const method = String(options.method || (options.data === undefined || options.data === null ? 'GET' : 'POST')).toUpperCase()
  const headers = Array.isArray(options.headers) ? options.headers.slice() : []
  const hasHeader = (name) => headers.some((h) => String(h).trimStart().toLowerCase().startsWith(name.toLowerCase() + ':'))
  const lines = [method + ' ' + path + ' HTTP/1.1']
  if (!hasHeader('Host')) lines.push('Host: ' + hostHeader)
  if (!hasHeader('User-Agent')) headers.push('User-Agent: Mozilla/5.0')
  if (!hasHeader('Accept')) headers.push('Accept: */*')
  if (options.cookie && !hasHeader('Cookie')) headers.push('Cookie: ' + MASK)
  const body = options.data === undefined || options.data === null ? '' : String(options.data)
  if (body !== '' && !hasHeader('Content-Type')) {
    headers.push(/^\{.*\}$/.test(body.trim()) ? 'Content-Type: application/json' : 'Content-Type: application/x-www-form-urlencoded')
  }
  if (body !== '' && !hasHeader('Content-Length')) headers.push('Content-Length: ' + Buffer.byteLength(body, 'utf8'))
  if (!hasHeader('Connection')) headers.push('Connection: close')
  return redactText([...lines, ...headers, '', body].join('\r\n'))
}

function shellSingleQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

/**
 * Commands are for report display only. Authentication parameters are not shipped with the report.
 */
function buildCurlCommand(options = {}) {
  const raw = String(options.tool || '').trim()
  if (commandKind(raw) === 'curl') return redactCommand(raw)
  const target = parseTarget(options.url)
  if (target === null) return null
  const scheme = target.scheme || 'http'
  const hostText = target.ipv6 ? '[' + target.host + ']' : target.host
  const defaultPort = scheme === 'https' ? 443 : 80
  const hostPart = target.port !== null && target.port !== defaultPort
    ? hostText + ':' + target.port
    : hostText
  const url = scheme + '://' + hostPart + (options.path || target.path?.split('?')[0] || '/')
  const parts = ['curl -i -s' + (options.insecure ? ' -k' : '') + (options.followRedirect ? ' -L' : '')]
  if (options.method && String(options.method).toUpperCase() !== 'GET') parts.push('-X ' + String(options.method).toUpperCase())
  // The raw headers in the report are redacted separately in the request record. Do not copy the whole header set onto the command line.
  if (options.cookie) return MASK
  if (options.data !== undefined && options.data !== null && options.data !== '') parts.push('-d ' + shellSingleQuote(redactText(options.data)))
  parts.push(shellSingleQuote(url))
  return redactCommand(parts.join(' '))
}

/**
 * Fill the placeholders in an action template with the information **this score has
 * already recorded**.
 *
 * Why it is worth doing: the templates of database/terminal/tunnel score items look
 * like this
 *   `mysql -h <host> -u <user> -p -e "..."`
 * and the score itself already knows the host (target) and the account (the mounted
 * credential). Fill in the known parts and an operator can run the report as it is;
 * the placeholders left unfilled **stay as they are and are reported honestly**, no
 * guessing.
 *
 * @param template - a command template containing `<placeholders>`.
 * @param values - the known values, such as `{ host, port, user, pass, url, listen }`.
 * @returns `{ cmd, filled, remaining }`: the filled command + what was filled + which placeholders remain.
 */
function fillTemplate(template, values = {}) {
  let cmd = String(template || '')
  const filled = []
  const table = [
    [/<host>/gi, values.host],
    [/<ip>/gi, values.host],
    [/<port>/gi, values.port],
    [/<user(name)?>/gi, values.user],
    [/<account>/g, values.user],
    [/<username>/g, values.user],
    [/<pass(word)?>/gi, values.pass],
    [/<passphrase>/g, values.pass],
    [/<secret>/g, values.pass],
    [/<pwd>/gi, values.pass],
    [/<url>/gi, values.url],
    [/<domain>/g, values.host],
    [/<targetIP>/g, values.host],
    [/<internalIP>/g, values.host],
    [/<port>/g, values.port],
    [/<listenport>/g, values.port],
    [/<u>/g, values.user],
    [/<p>/g, values.pass],
  ]
  for (const [re, value] of table) {
    if (value === undefined || value === null || String(value) === '') continue
    const needle = new RegExp(re.source, re.flags.replace('g', ''))
    if (!needle.test(cmd)) continue
    cmd = cmd.replace(new RegExp(re.source, re.flags), String(value))
    /* record what was filled in; the report must say so honestly (the template was changed, so readers need to know what was added) */
    filled.push(re.source.replace(/[\\<>?()/]|gi$/g, '') + ' → ' + String(value))
  }
  const remaining = Array.from(new Set(Array.from(cmd.matchAll(/<[^>\s]{1,24}>/g)).map((m) => m[0])))
  return { cmd, filled, remaining }
}

export { parseTarget, commandKind, parseCurl, buildHttpRequest, buildCurlCommand, fillTemplate }
