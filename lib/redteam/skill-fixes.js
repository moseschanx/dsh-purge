/**
 * Skill fix wording (zero dependencies, pure ESM)
 *
 * Purpose: feeds the console's "Skill library" tab — every **unavailable** skill must be able
 * to tell the user straight out "how to fix it", instead of only reporting "what is missing".
 * `skill-availability.js` does the judging (missing environment variable / missing tool /
 * unfilled placeholder / shadowed by a same-named skill); this file turns each class of
 * judgement into actionable steps:
 *   · `TOOL_FIXES`   — how to install each tool (consistent with `scripts/redteam-setup.sh`:
 *                     if it can be installed automatically, point at that script)
 *   · `SKILL_FIXES`  — extra repair steps per skill (FOFA_KEY, VPS address, browser extension…)
 *   · `toolNameOfPath` / `fixesForIssue` — turn a judgement like "path X does not exist" into
 *                     concrete advice
 *
 * Wording conventions: one sentence that says "what this is / how to fill it in", commands
 * always wrapped in backticks, no invented URLs or version numbers, no markdown emphasis in
 * the body text (the panel renders it as plain text). The advice `fixesForIssue()` gives per
 * judgement branch is **single-line** (so it does not collapse when rendered as a list item);
 * falling back to `SKILL_FIXES` may include line breaks — skill wording allows 1–3 lines.
 */

/** The repository's own one-shot fix entry point (tool downloads, FOFA_KEY/VPS guidance all live in this one script). */
const SETUP = 'bash $DSH_HOME/redteam/setup.sh --yes'

/** Fallback advice when we have no idea what is missing. */
const GENERIC_FIX = 'Have the user run `' + SETUP + '` to fill in tools and configuration (idempotent, can be run repeatedly; missing items are downloaded, corrupt ones deleted and re-fetched); '
  + 'changes to `$DSH_HOME/.env` only take effect after a restart of `dsh web`; if it still fails, reinstall the redteam plugin and run the selfcheck again.'

/** What the toolkit attachment actually contains. Do not promise "if it is missing, unpack it from the attachment". */
const TOOLKIT_TARBALL = 'the upstream dsh-redteam-mode release asset `dsh-redteam-mode-<version>-toolkit.tar.gz` (currently it holds only a README, some skill markdown and redteam-setup.sh — none of the binaries or scripts below)'

/* ── Per-tool fixes ───────────────────────────────────────────────────────── */

const FRP_FIX = {
  what: 'frp internal network tunneling: `frps` runs on the VPS as the server, `frpc` runs on the target as the client (two binaries in the same release package)',
  install: 'Run `' + SETUP + '` once to unpack `frpc` + `frps` into `$DSH_HOME/redteam/toolkit/frp/`; '
    + 'if the script does not cover it, fetch `frp_<version>_linux_amd64.tar.gz` by hand from fatedier/frp GitHub releases, unpack it, put `frpc`/`frps` in the same directory and `chmod +x`',
}

const LIGOLO_FIX = {
  what: 'ligolo-ng TUN tunnel (`proxy` server + `agent` target side), an alternative channel to chisel/frp; root is required to create the virtual network interface',
  install: 'Run `' + SETUP + '` to install into `$DSH_HOME/redteam/toolkit/ligolo/proxy` and `.../ligolo/agent`; '
    + 'or fetch `proxy_*_linux_amd64.tar.gz` / `agent_*_linux_amd64.tar.gz` from nicocha30/ligolo-ng GitHub releases, unpack them, place them in `toolkit/ligolo/` under the names above and `chmod +x`',
}

export const TOOL_FIXES = {
  /* ── Binaries setup.sh downloads into toolkit/ ── */
  fscan: {
    what: 'Internal network sweep (liveness/ports/service identification/28 classes of weak passwords/unauthorized access/high-risk vulnerabilities, v2.2.1)',
    install: 'Run `' + SETUP + '` to add `$DSH_HOME/redteam/toolkit/fscan/fscan`; '
      + 'if it only downloaded `fscan.zip` without unpacking, unpack the `fscan` binary by hand and `chmod +x`; if the script still cannot supply it, download the matching platform binary from shadow1ng/fscan GitHub releases (including `fscan_windows_x64.exe`, `fscan_linux_arm64`) into that directory',
  },
  gogo: {
    what: 'Internal network mapping and fingerprinting engine (v2.15.0; active + passive fingerprinting, key information extraction, nuclei template POCs)',
    install: 'For gogo, setup.sh only prints hints and does not download automatically (upstream asset naming is not stable): run `' + SETUP + '` to see the hints, '
      + 'then fetch the platform binary yourself from chainreactors/gogo GitHub releases, put the main program at `$DSH_HOME/redteam/toolkit/gogo/gogo`, put the Windows/arm64 variants (`gogo_windows_amd64.exe`, `gogo_linux_arm64`) in the same directory, and `chmod +x` everything',
  },
  suo5: {
    what: 'suo5: the core internal-network breakout tool that opens a SOCKS5 tunnel over a WebShell/HTTP (v2.2.0, static Go, no dependencies)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/suo5/suo5-linux-amd64`; '
      + 'or fetch `suo5-linux-amd64` from zema1/suo5 GitHub releases, put it at that path and `chmod +x`',
  },
  chisel: {
    what: 'chisel HTTP tunnel (server and client are the same binary, v1.12.0)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/chisel/chisel`; '
      + 'or fetch `chisel_<version>_linux_amd64.gz` from jpillora/chisel GitHub releases, `gunzip` it and `chmod +x`',
  },
  frp: FRP_FIX,
  frpc: FRP_FIX,
  frps: FRP_FIX,
  subfinder: {
    what: 'Passive subdomain enumeration (ProjectDiscovery, v2.16.0, multi-source aggregation)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/subfinder/subfinder`; '
      + 'or fetch `subfinder_<version>_linux_amd64.zip` from projectdiscovery/subfinder GitHub releases, unpack it there and `chmod +x`',
  },
  dnsx: {
    what: 'Bulk DNS resolution/brute force/wildcard filtering (ProjectDiscovery, v1.3.1)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/dnsx/dnsx`; '
      + 'or fetch `dnsx_<version>_linux_amd64.zip` from projectdiscovery/dnsx GitHub releases, unpack it there and `chmod +x`',
  },
  naabu: {
    what: 'High-speed port scanning (ProjectDiscovery, v2.6.1; SYN needs root, non-root adds `-scan-type c`)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/naabu/naabu`; '
      + 'or fetch `naabu_<version>_linux_amd64.zip` from projectdiscovery/naabu GitHub releases, unpack it there and `chmod +x`',
  },
  httpx: {
    what: 'HTTP liveness/title/status code/tech-stack probing (ProjectDiscovery build, v1.12.0; `/usr/bin/httpx` is the Python httpx library CLI, not this one)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/httpx/httpx`; '
      + 'or fetch `httpx_<version>_linux_amd64.zip` from projectdiscovery/httpx GitHub releases, unpack it there and `chmod +x`; '
      + 'call it through the wrapper script `pd-httpx` on the command line (see the `pd-httpx` entry)',
  },
  ksubdomain: {
    what: 'Stateless subdomain brute force (knownsec ksubdomain v0.7; faster than dnsx brute force, needs root to send packets)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/ksubdomain/ksubdomain`; '
      + 'or fetch the Linux archive from knownsec/ksubdomain GitHub releases, unpack it there and `chmod +x`',
  },
  ligolo: LIGOLO_FIX,
  'ligolo-proxy': LIGOLO_FIX,
  'ligolo-agent': LIGOLO_FIX,
  gowitness: {
    what: 'Bulk web page screenshots for evidence (sensepost/gowitness)',
    install: 'Run `' + SETUP + '` to install at `$DSH_HOME/redteam/toolkit/gowitness/gowitness`; '
      + 'or fetch `gowitness-<version>-linux-amd64` from sensepost/gowitness GitHub releases, put it there and `chmod +x` — '
      + 'note the download must be complete (a truncated binary still exists and still has the right permissions, but it produces no output at all)',
  },
  oneforall: {
    what: 'The OneForAll subdomain collection bundle (v0.4.5, source + `.venv`, slow but thorough)',
    install: 'Running `' + SETUP + '` drops the source at `$DSH_HOME/redteam/toolkit/oneforall/OneForAll-0.4.5/` and sets up the `.venv` dependencies; '
      + 'if it will not install, that does not block the main path — use `subfinder` + `ksubdomain` instead',
  },
  vps: {
    what: 'VPS login (`REDTEAM_VPS_HOST` / `REDTEAM_VPS_KEY`) and the relay script `vps.sh`: reverse shells, payload delivery, the landing side for tunnel exits',
    install: 'Running `' + SETUP + '` walks you through writing the VPS address and private key path; put the private key at `$DSH_HOME/redteam/toolkit/vps/id_rsa` and `chmod 600` (verify connectivity with '
      + '`ssh -i $DSH_HOME/redteam/toolkit/vps/id_rsa -o BatchMode=yes <user>@<ip> \'echo ok\'`); '
      + 'the script `$DSH_HOME/redteam/toolkit/vps/vps.sh` is not in the toolkit attachment: write it yourself as an executable script following the subcommands of the `vps-reverse-shell` skill (it must at least provide `serve <port>` and `exec`) and `chmod +x`',
  },
  'nuclei-templates': {
    what: 'The nuclei template library (13,000+ templates; both `nuclei -t` and `redteam_poc_search` rely on it)',
    install: 'Running `' + SETUP + '` installs it into `~/.local/nuclei-templates`; you can also run `nuclei -update-templates` on its own (no more than once a week); '
      + 'fewer than 1000 templates means the download was incomplete — run it again and confirm the library is intact with `nuclei -tl`',
  },

  /* ── Referenced by skills but not downloaded by setup.sh and not in the toolkit attachment ── */
  dirsearch: {
    what: 'Directory/file brute force (Python, v0.5.0; large wordlists, report-friendly, ships its own runtime)',
    install: 'Not on setup.sh\'s download list: fetch the source archive from maurosoria/dirsearch GitHub releases and put it in `$DSH_HOME/redteam/toolkit/dirsearch/` '
      + '(make sure `toolkit/dirsearch/dirsearch` is executable, `chmod +x`); in the meantime `feroxbuster` / `ffuf` / `gobuster` can stand in',
  },
  behinder: {
    what: 'Behinder v4.1 client + encrypted shell templates (`toolkit/Behinder/server/*.jsp|php|aspx`, the mainstay of WebShell delivery)',
    install: 'setup.sh does not download it; see ' + TOOLKIT_TARBALL + '. Fetch the client yourself from the Behinder release page and put it in `toolkit/Behinder/`; '
      + 'if you only need the shell templates, just keep the seven templates in `toolkit/Behinder/server/` (a key swap with `sed` works even without a GUI); it needs `java -jar`, so Java must be present locally',
  },
  godzilla: {
    what: 'Godzilla v4.0.1 client (`godzilla.jar`, GUI generates fully encrypted JSP/PHP/ASPX payloads)',
    install: 'setup.sh does not download it; see ' + TOOLKIT_TARBALL + '. Fetch `godzilla.jar` yourself from the Godzilla release page and put it in `toolkit/Godzilla/`; '
      + 'starting it needs Java (`apt install openjdk-17-jre`) and a graphical session (`DISPLAY=:10.0`)',
  },
  antsword: {
    what: 'AntSword (Loader + source directory; on first launch you must pick the source directory `antSword-2.1.16`)',
    install: 'setup.sh does not download it; see ' + TOOLKIT_TARBALL + '. Fetch the Loader and the source directory from the official AntSword repository and put them in `toolkit/AntSword/` ('
      + '`toolkit/AntSword/AntSword-Loader-v4.0.3-linux-x64/AntSword` must be executable)',
  },
  netexec: {
    what: 'netexec (nxc) internal-network lateral movement / protocol enumeration tool (`toolkit/netexec/`; on Kali you can also `apt install netexec`)',
    install: '`apt install netexec`; the local toolkit copy lives in `$DSH_HOME/redteam/toolkit/netexec/`; '
      + 'if it is missing, unpack it from ' + TOOLKIT_TARBALL + ', or follow the official docs and `pipx install netexec`',
  },

  /* ── Local scripts/binaries mentioned by skills that setup.sh does not manage ── */
  'pd-httpx': {
    what: 'Wrapper script for ProjectDiscovery httpx (`~/.local/bin/pd-httpx`) — avoids a name clash with the Python httpx library CLI',
    install: 'First run `' + SETUP + '` to install `$DSH_HOME/redteam/toolkit/httpx/httpx`, then rebuild the wrapper and make it executable: '
      + '`printf \'#!/usr/bin/env bash\\nexec "\${DSH_HOME:-$HOME/.dsh}/redteam/toolkit/httpx/httpx" "$@"\\n\' > ~/.local/bin/pd-httpx && chmod +x ~/.local/bin/pd-httpx`',
  },
  'kimi-chrome': {
    what: 'Launcher script for a browser that "can be driven by the Kimi WebBridge extension" (`~/.local/bin/kimi-chrome`)',
    install: 'Install a browser first: `apt install google-chrome-stable` (or `apt install chromium`); then create `~/.local/bin/kimi-chrome`: '
      + 'by default `exec /usr/bin/google-chrome --no-first-run --no-default-browser-check "$@"`, switching to `/usr/bin/chromium` when `KIMI_BROWSER=chromium`, '
      + 'with `systemctl start kimi-webbridge` at the top to bring up the daemon as a fallback, and finally `chmod +x ~/.local/bin/kimi-chrome`',
  },
  'kimi-webbridge': {
    what: 'Kimi WebBridge local daemon (systemd service `kimi-webbridge`, listening on `127.0.0.1:10086`; skills use it to drive a real browser)',
    install: 'The daemon lives at `~/.kimi-webbridge/bin/kimi-webbridge` and is managed by `/etc/systemd/system/kimi-webbridge.service`: '
      + 'after reinstalling, `sudo systemctl enable --now kimi-webbridge`, then check for `"running": true` with `~/.kimi-webbridge/bin/kimi-webbridge status`; '
      + 'the browser extension is auto-installed from the Chrome Web Store by enterprise policy (ID `fldmhceldgbpfpkbgopacenieobmligc`) — on Chrome 137+ do not load it unpacked',
  },
  chromium: {
    what: 'Chromium browser (zero-dependency way to render a page headlessly and then dump the DOM / take screenshots / generate PDFs, `/usr/bin/chromium`)',
    install: '`apt install chromium` (`google-chrome-stable` works too); usage: `/usr/bin/chromium --headless=new --no-sandbox --dump-dom <url>`, '
      + 'add `--screenshot=runs/shot.png` for a screenshot',
  },
  'playwright-cli': {
    what: 'Playwright CLI (browser automation when you need clicking/waiting/multiple tabs, `npx --yes @playwright/cli@latest`)',
    install: '`npx --yes @playwright/cli@latest`; if the browser is missing run `npx playwright install chromium`; '
      + 'always pass `--browser chromium` when calling it (the default chrome channel reports `Chromium distribution \'chrome\' is not found`)',
  },

  /* ── System tools (setup.sh only checks them; if missing, fill in with apt) ── */
  nmap: {
    what: 'Port/service/script scanning (bundled with Kali, the mainstay of active scanning)',
    install: '`apt install nmap`; SYN scanning (`-sS`) needs `sudo`; without permission use `-sT`',
  },
  masscan: {
    what: 'Ultra-high-speed port scanning (sweeps large ranges, very noisy)',
    install: '`apt install masscan`; sending packets needs root — always limit `--rate` and stay inside the authorized scope first',
  },
  nuclei: {
    what: 'Template-based vulnerability scanning (the mainstay for Nday/1day detection; here at `/usr/bin/nuclei`)',
    install: '`apt install nuclei`; add the template library afterwards too: `nuclei -update-templates` (templates live in `~/.local/nuclei-templates`)',
  },
  sqlmap: {
    what: 'SQL injection detection and exploitation',
    install: '`apt install sqlmap`',
  },
  ffuf: {
    what: 'Web fuzzing / directory brute force (fastest and most flexible; multiple wordlists, vhost, parameter fuzzing)',
    install: '`apt install ffuf`',
  },
  feroxbuster: {
    what: 'Recursive directory brute force (Rust, follows directory depth automatically, the first choice for directory brute force)',
    install: '`apt install feroxbuster`',
  },
  gobuster: {
    what: 'Lightweight directory/DNS/vhost brute force (dir/dns/vhost modes)',
    install: '`apt install gobuster`',
  },
  hydra: {
    what: 'Online weak-password brute force (50+ protocols: SSH/FTP/RDP/SMB/MySQL/MSSQL/Web forms)',
    install: '`apt install hydra`',
  },
  john: {
    what: 'John the Ripper offline hash cracking (CPU route, suitable for small wordlists/rules)',
    install: '`apt install john`; if wordlists are missing, `apt install wordlists` first, then `gunzip /usr/share/wordlists/rockyou.txt.gz`',
  },
  hashcat: {
    what: 'hashcat offline hash/password cracking (GPU preferred; CPU is very slow)',
    install: '`apt install hashcat`; run `hashcat --identify hashes.txt` first to confirm the mode number (e.g. NTLM `-m 1000`, Kerberoast `-m 13100`)',
  },
  wpscan: {
    what: 'WordPress vulnerability and user enumeration scanning',
    install: '`apt install wpscan`; when the vulnerability database is needed, follow the prompt and run `wpscan --update`',
  },
  nikto: {
    what: 'Web server configuration and known-issue scanning',
    install: '`apt install nikto`',
  },
  whatweb: {
    what: 'Web fingerprinting (CMS/framework/middleware/version)',
    install: '`apt install whatweb`',
  },
  amass: {
    what: 'Subdomain enumeration and asset mapping (OWASP Amass)',
    install: '`apt install amass`; passive mode `amass enum -passive -d <domain>`',
  },
  theharvester: {
    what: 'Public-source email/subdomain/host collection (theHarvester)',
    install: '`apt install theharvester`',
  },
  msfconsole: {
    what: 'Metasploit framework (`exploit/multi/handler` catches reverse shells, `web_delivery` delivers payloads)',
    install: '`apt install metasploit-framework` (provides `msfconsole`); run `msfdb init` before first use',
  },
  searchsploit: {
    what: 'Local Exploit-DB search (find public POCs by component/version)',
    install: '`apt install exploitdb` (provides `searchsploit`); update the database with `searchsploit -u`',
  },
  proxychains4: {
    what: 'Route one command\'s TCP traffic through a proxy into the internal network (works with a socks5 tunnel)',
    install: '`apt install proxychains4`; only use `-f` pointing at a temp config under `runs/` (e.g. `proxychains4 -f runs/proxychains-1080.conf ...`) — never edit `/etc/proxychains4.conf`',
  },
  socat: {
    what: 'Full-TTY reverse shell listener / port forwarding (steadier than nc, gives you a PTY)',
    install: '`apt install socat`',
  },
  nc: {
    what: 'netcat: reverse shell listener and connectivity checks (`nc -lvnp <port>`)',
    install: '`apt install netcat-traditional` (provides `nc`; `netcat-openbsd` works on Debian too)',
  },
  tmux: {
    what: 'Session persistence: listeners and tunnels must run inside tmux, otherwise they are lost when SSH disconnects',
    install: '`apt install tmux`; usage: `tmux new -s handler`, `tmux a -t handler`',
  },
  impacket: {
    what: 'The Impacket protocol suite (PtH/PsExec/WMI/DCOM/Kerberos/credential dumping; Kali bundles 61 `impacket-*` commands)',
    install: '`apt install python3-impacket`; common commands `impacket-wmiexec` / `impacket-psexec` / `impacket-secretsdump` / `impacket-GetNPUsers`',
  },
  enum4linux: {
    what: 'SMB/domain information enumeration (users, shares, groups, password policy)',
    install: '`apt install enum4linux` (there is also `enum4linux-ng` in newer releases)',
  },
  'redis-cli': {
    what: 'Redis client (read-only probing of unauthenticated Redis and writing shells)',
    install: '`apt install redis-tools` (provides `redis-cli`)',
  },
  mysql: {
    what: 'MySQL/MariaDB client (connect and pull data from unauthenticated/weak-password MySQL)',
    install: '`apt install default-mysql-client` (on Kali it is `mariadb-client`)',
  },
}

/* ── Per-skill fixes ───────────────────────────────────────────────────────── */

export const SKILL_FIXES = {
  'active-scan': 'Install scanners: `apt install nmap masscan`; if `toolkit/naabu/naabu` is missing, run `' + SETUP + '`.'
    + 'As non-root add `-scan-type c` to naabu; SYN scanning with nmap/masscan needs `sudo`; confirm the target is inside the authorized scope before scanning.',

  'asset-correlation': 'A pure store-write/correlation skill; it depends on no external tool and reads no environment variable, so unavailability is usually a missing skill file or an old plugin version — '
    + 'reinstall the redteam plugin, restart `dsh web`, then confirm the `redteam_asset_link` tool is available.',

  'browser-automation': 'Install a browser: `apt install chromium` (or `google-chrome-stable`); for the playwright route also `npx playwright install chromium`.'
    + 'Always pass `--browser chromium` when calling it (the default chrome channel reports `Chromium distribution \'chrome\' is not found`).',

  'chisel-tunnel': 'Add the binary `toolkit/chisel/chisel`: run `' + SETUP + '`.\n'
    + 'Both ends of the tunnel need the VPS: make sure `$DSH_HOME/.env` has `REDTEAM_VPS_HOST` / `REDTEAM_VPS_USER` / `REDTEAM_VPS_KEY`, '
    + 'and `set -a; . "$DSH_HOME/.env"; set +a` before the command; after editing `.env` you must restart `dsh web`, and remember to open the tunnel port in the security group.',

  'cn-proxy-pool': 'Only depends on `curl` / `python3` (`apt install curl` if missing); unavailability is mostly a missing skill file — reinstall the plugin and restart `dsh web`.'
    + 'Set the proxy per command with `-proxy` / `-x` / `--proxy`; do not touch the system proxy or `/etc/proxychains4.conf`.',

  'credential-attack': '`apt install hydra hashcat john`; for wordlists run `sudo apt install wordlists` then `gunzip /usr/share/wordlists/rockyou.txt.gz`.'
    + 'Without a GPU, `hashcat` is very slow: prefer small wordlists + rules (`-r /usr/share/hashcat/rules/best64.rule`).',

  'dir-bruteforce': '`apt install feroxbuster ffuf gobuster`; `toolkit/dirsearch/dirsearch` is not on setup.sh\'s download list — '
    + 'fetch the source from maurosoria/dirsearch GitHub releases into `$DSH_HOME/redteam/toolkit/dirsearch/` and make sure it is executable.',

  'fofa-recon': 'Set `FOFA_KEY`: sign in at <https://fofa.info> → personal center → API Key.\n'
    + 'Write it into `$DSH_HOME/.env` (`FOFA_KEY=yourkey`, `chmod 600`) or temporarily `export FOFA_KEY=…`, then restart `dsh web` for it to take effect in this process; '
    + 'self-test with `curl -s "https://fofa.info/api/v1/info/my?key=$FOFA_KEY"`, which must return `"error":false`.\n'
    + 'The user can also run `' + SETUP + '` (the script writes it and verifies it on the spot).',

  'frp-tunnel': 'Add `toolkit/frp/frps`, `toolkit/frp/frpc`: run `' + SETUP + '` (unpacks both binaries in one go).\n'
    + 'The VPS side needs `REDTEAM_VPS_HOST` / `REDTEAM_VPS_KEY` (in `$DSH_HOME/.env`); `set -a; . "$DSH_HOME/.env"; set +a` before the command, '
    + 'restart `dsh web` after editing, and open the frps listen port in the cloud security group.',

  'fscan-intranet': 'Add `toolkit/fscan/fscan`: run `' + SETUP + '`; if it only downloaded `fscan.zip`, unpack `fscan` by hand and `chmod +x`.\n'
    + 'The `<YOUR_VPS_IP>` in the skill body is a placeholder: write `REDTEAM_VPS_HOST=<realIP>` in `$DSH_HOME/.env` and restart `dsh web`, '
    + 'or edit `$DSH_HOME/skills/fscan-intranet.md` directly and swap `<YOUR_VPS_IP>` for the real address (payload service: run `vps.sh serve 9100` on the VPS).',

  'gogo-intranet': '`gogo` is not downloaded automatically by setup.sh: fetch the platform binary from chainreactors/gogo GitHub releases, '
    + 'put it at `$DSH_HOME/redteam/toolkit/gogo/gogo` (Windows/arm64 variants in the same directory) and `chmod +x`.\n'
    + 'Fill the `<YOUR_VPS_IP>` placeholder the same way as `fscan-intranet`: write `REDTEAM_VPS_HOST` in `.env` and restart `dsh web`, '
    + 'or edit `$DSH_HOME/skills/gogo-intranet.md` directly and replace the placeholder.',

  'kimi-webbridge': 'Two things: the browser extension and the launcher. The extension is auto-installed from the Chrome Web Store by enterprise policy (ID `fldmhceldgbpfpkbgopacenieobmligc`), '
    + 'and on Chrome 137+ do not use `--load-extension`; if Chrome/Chromium is absent, `apt install chromium` or install `google-chrome-stable` first.\n'
    + 'Create the launcher `~/.local/bin/kimi-chrome` (starts `/usr/bin/google-chrome` by default, switches to Chromium with `KIMI_BROWSER=chromium`) and `chmod +x`; '
    + 'bring the daemon up with `sudo systemctl enable --now kimi-webbridge`.\n'
    + 'If `extension_connected` in `curl -s http://127.0.0.1:10086/status` is `false`, open the browser (`kimi-chrome`) first and check again.',

  'lateral-movement': '`apt install python3-impacket enum4linux smbclient` (Kali bundles 61 `/usr/bin/impacket-*` commands); for offline cracking `apt install hashcat`.'
    + 'Every command aimed at an internal target must go through the tunnel: `proxychains4 -f runs/proxychains-<port>.conf ...`; do not change the system `proxychains` configuration.',

  'nuclei-scan': '`apt install nuclei`; if the template library `~/.local/nuclei-templates` is missing, `nuclei -update-templates` (running `' + SETUP + '` installs it too).'
    + 'After updating, check the library with `nuclei -tl`; fewer than 1000 templates means the download was incomplete.',

  'passive-recon': 'Only depends on `curl` / `dig` / `jq`: `apt install curl dnsutils jq`; this skill needs no API key.'
    + 'Unavailability is usually a missing skill file or an old plugin version — reinstall the plugin and restart `dsh web`.',

  'recon-pipeline': 'Fill the whole toolkit in one go: run `' + SETUP + '` (subfinder / dnsx / naabu / httpx / ksubdomain are all in it).\n'
    + '`~/.local/bin/pd-httpx` is a wrapper script pointing at `toolkit/httpx/httpx`; if it is missing, rebuild it as in `TOOL_FIXES["pd-httpx"]`; '
    + 'if OneForAll will not install that does not block the main path — use subfinder + ksubdomain instead.',

  'redteam-setup': 'The environment script lives at `$DSH_HOME/redteam/setup.sh`; if that file is absent this is the npm build — download '
    + '`dsh-redteam-mode-<version>-toolkit.tar.gz` from the project\'s GitHub Release and have the user follow the README steps inside after unpacking.\n'
    + 'After configuring `FOFA_KEY` and the VPS, restart `dsh web` and write the completion marker: `mkdir -p "$DSH_HOME/redteam" && date -Is > "$DSH_HOME/redteam/.setup-complete"`, then run `redteam_preflight` once more to verify.',

  'shell-handler': 'Local listener tools: `apt install netcat-traditional socat tmux` (add `apt install metasploit-framework` for the MSF route).\n'
    + 'VPS variables are read from `$DSH_HOME/.env`: `set -a; . "$DSH_HOME/.env"; set +a` before the command; if `REDTEAM_VPS_HOST` is missing, run `' + SETUP + '` to add it, '
    + 'and after editing `.env` you must restart `dsh web`. Always run listeners inside tmux so an SSH disconnect does not take the session with it.',

  'suo5-tunnel': 'Add `toolkit/suo5/suo5-linux-amd64`: run `' + SETUP + '` (or fetch the same-named binary from zema1/suo5 GitHub releases) and `chmod +x`.\n'
    + 'The tunnel exit/relay depends on the VPS: configure `REDTEAM_VPS_HOST` / `REDTEAM_VPS_KEY` in `$DSH_HOME/.env` and restart `dsh web`; '
    + 'the WebShell at the tunnel entry must be a Behinder shell / Godzilla shell (see the `webshell-toolkit` skill), otherwise the user cannot reuse it.',

  'unauth-exploit': 'Install clients: `apt install redis-tools default-mysql-client python3-impacket` (for MSSQL use `impacket-mssqlclient`).\n'
    + 'Internal targets need a tunnel: `apt install proxychains4` and use `-f runs/proxychains-<port>.conf`, or set up socks5 first per the `suo5-tunnel` skill; '
    + 'when `REDTEAM_VPS_HOST` is not configured, steps that depend on the VPS are judged unavailable.',

  'vps-reverse-shell': 'Fill in the VPS: running `' + SETUP + '` guides you through writing `REDTEAM_VPS_HOST` (`user@host`) and `REDTEAM_VPS_KEY` (private key path, default `$DSH_HOME/redteam/toolkit/vps/id_rsa`).\n'
    + 'You can also write `$DSH_HOME/.env` by hand and restart `dsh web`, or edit `$DSH_HOME/skills/vps-reverse-shell.md` directly and swap `<YOUR_VPS_IP>` / `<VPS_HOSTNAME>` for the real address.\n'
    + 'The private key must be `chmod 600`; verify connectivity with `ssh -i $DSH_HOME/redteam/toolkit/vps/id_rsa -o BatchMode=yes <user>@<ip> \'echo ok\'`; open 22 and 9000-9999 in the security group.',

  'web-fingerprint': 'If `~/.local/bin/pd-httpx` is missing, rebuild it as in `TOOL_FIXES["pd-httpx"]` (it execs `toolkit/httpx/httpx`);'
    + 'if `nuclei` is missing, `apt install nuclei`; fill the technology detection template library with `nuclei -update-templates`.',

  'webshell-toolkit': '`toolkit/Behinder`, `toolkit/Godzilla` and `toolkit/AntSword` are not in setup.sh, nor in ' + TOOLKIT_TARBALL + ':'
    + 'fetch them from their own release pages and put them in the matching directories.\n'
    + 'The GUI needs Java and a graphical session: check with `java -version` (`apt install openjdk-17-jre` if missing), plus `DISPLAY=:10.0`; '
    + 'without a GUI, generate a Behinder shell directly by swapping the key with `sed` (templates are in `toolkit/Behinder/server/`).',
}

/* ── Internal helpers ─────────────────────────────────────────────────────── */

/** Common extensions (`fscan_windows_x64.exe`, `vps.sh`, `godzilla.jar` …). */
const EXT_RE = /\.(exe|zip|tar\.gz|tgz|gz|bz2|xz|jar|sh|py|bin|txt|md|json)$/i
/** Platform suffixes (`_windows_x64`, `-linux-amd64`, `_darwin_arm64` …). */
const PLATFORM_RE = /[-_](windows|win32|win64|win|linux|darwin|macos|osx|freebsd)[-_][a-z0-9_.]+$/
/** Architecture suffixes (a bare `_amd64` / `-arm64`). */
const ARCH_RE = /[-_](amd64|x86_64|x64|arm64|aarch64|arm|386|i386|i686|mips[a-z0-9]*)$/

/**
 * Clean a binary/directory name down to a tool name: strip the extension, strip platform and
 * architecture suffixes, lowercase.
 * If nothing ASCII alphabetic remains (e.g. a pure symbol), return null — that is not a tool
 * name.
 */
function cleanToolName(raw) {
  let out = String(raw == null ? '' : raw).trim()
  if (out === '') return null
  out = out.replace(EXT_RE, '')
  let prev = ''
  while (out !== '' && out !== prev) {
    prev = out
    out = out.replace(PLATFORM_RE, '').replace(ARCH_RE, '')
  }
  out = out.toLowerCase()
  return /[a-z]/.test(out) ? out : null
}

/**
 * Pull the tool name out of a path (returns `null` when it cannot be extracted).
 *   · `…/redteam/toolkit/<tool>/…` → the first directory segment after `toolkit/` (`suo5-linux-amd64` → `suo5`)
 *   · `~/.local/bin/xxx`, `/usr/bin/xxx`, `~/.local/xxx` → the file name
 *   · a bare name (`fscan_windows_x64.exe`, `gogo_linux_arm64`) → the name after stripping platform suffixes
 *   · any other path (`/usr/share/wordlists/rockyou.txt`, `skills/x.md`) → `null`
 */
export function toolNameOfPath(p) {
  if (typeof p !== 'string') return null
  const s = p.trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[，。；、：,;:)\]}>）】]+$/, '')
    .replace(/\\/g, '/')
  if (s === '') return null
  let candidate = null
  const at = s.lastIndexOf('toolkit/')
  if (at !== -1) {
    candidate = s.slice(at + 'toolkit/'.length).split('/').filter((seg) => seg !== '')[0] || null
  } else if (/\/bin\//.test(s) || /(^|\/)\.local\//.test(s)) {
    const segs = s.split('/').filter((seg) => seg !== '')
    candidate = segs.length > 0 ? segs[segs.length - 1] : null
  } else if (!s.includes('/')) {
    candidate = s
  }
  return candidate === null ? null : cleanToolName(candidate)
}

/** Canonicalize aliases: commands like `impacket-wmiexec` map back to the `impacket` fix entry. */
function canonicalTool(name) {
  const n = String(name || '')
  if (n.startsWith('impacket-')) return 'impacket'
  if (n.startsWith('enum4linux-')) return 'enum4linux'
  return n
}

/** How to get each environment variable (when unsure, do not invent — just ask the user for the value). */
const ENV_HINTS = {
  FOFA_KEY: 'sign in at <https://fofa.info> → personal center → API Key; self-test with `curl -s "https://fofa.info/api/v1/info/my?key=$FOFA_KEY"`, which returns `"error":false` when valid',
  REDTEAM_VPS_HOST: 'the VPS login address `user@host` (e.g. `export REDTEAM_VPS_HOST=ubuntu@203.0.113.10`)',
  REDTEAM_VPS_USER: 'the VPS login user (default `ubuntu`)',
  REDTEAM_VPS_KEY: 'the VPS private key path (default `$DSH_HOME/redteam/toolkit/vps/id_rsa`; permissions must be `chmod 600`)',
}

function asArray(v) {
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x.trim() !== '')
  if (typeof v === 'string' && v.trim() !== '') return [v]
  return []
}

/**
 * Build one fix suggestion from a judgement of `skill-availability.js`.
 *
 * @param issue - `{ kind, skill, paths?, env?, placeholder? }`,
 *   `kind` ∈ `'file-missing' | 'content-missing' | 'env-missing' | 'path-missing' | 'placeholder' | 'shadowed'`.
 *   Extra fields beyond the `problems` returned by `checkSkill()` are accepted too; field
 *   types are loose (string or array).
 * @returns one suggestion (no newlines; commands all inside backticks). When unsure it falls
 * back to `SKILL_FIXES[skill]`, then to the generic advice.
 */
export function fixesForIssue(issue) {
  const it = issue && typeof issue === 'object' ? issue : {}
  const kind = typeof it.kind === 'string' ? it.kind : ''
  const skill = typeof it.skill === 'string' ? it.skill : ''
  const skillName = skill === '' ? '<skill name>' : skill
  const skillHint = skill !== '' && Object.prototype.hasOwnProperty.call(SKILL_FIXES, skill) ? SKILL_FIXES[skill] : ''
  const parts = []

  if (kind === 'path-missing') {
    const tools = []
    const seen = new Set()
    for (const p of asArray(it.paths)) {
      const name = toolNameOfPath(p)
      if (name === null) continue
      const canon = canonicalTool(name)
      if (seen.has(canon)) continue          // list each tool only once
      seen.add(canon)
      tools.push({ name, canon, path: p })
    }
    if (tools.length > 0) {
      const items = tools.map(({ name, canon, path }) => {
        const fix = Object.prototype.hasOwnProperty.call(TOOL_FIXES, canon) ? TOOL_FIXES[canon] : null
        if (fix === null) {
          return '`' + name + '` (' + path + '): this tool is not on this machine; run `' + SETUP + '` to add it; '
            + 'if it is still missing, fetch the matching platform binary from that tool\'s official release page, put it at this path and `chmod +x`'
        }
        return '`' + name + '` (' + path + '): ' + fix.what + '. Fix: ' + fix.install
      })
      parts.push(tools.length + ' tools missing, fix them one by one: ' + items.join('; '))
      parts.push('If unsure, run `' + SETUP + '` first for everything (idempotent: missing items are downloaded, corrupt ones deleted and re-fetched), then run the selfcheck again.')
    }
  } else if (kind === 'env-missing') {
    const names = asArray(it.env)
    if (names.length > 0) {
      const items = names.map((n) => {
        const hint = Object.prototype.hasOwnProperty.call(ENV_HINTS, n) ? ENV_HINTS[n] : 'the value comes from you'
        return '`' + n + '`: `export ' + n + '=<value>` (' + hint + ')'
      })
      parts.push('Missing environment variables: ' + items.join('; ') + '.')
      parts.push('Persist them: write into `$DSH_HOME/.env` (one `NAME=value` per line, `chmod 600` recommended); after editing, the current process only picks them up after a restart of `dsh web`; '
        + 'or have the user run `' + SETUP + '` (the script walks through them and verifies `FOFA_KEY` and the VPS variables on the spot).')
    }
  } else if (kind === 'placeholder') {
    const ph = typeof it.placeholder === 'string' && it.placeholder.trim() !== '' ? it.placeholder.trim() : 'the external infrastructure address'
    parts.push('`' + ph + '` in the skill body is still a placeholder (which means this environment has no VPS configured yet).')
    parts.push('How to fill it: run `' + SETUP + '` to be guided through writing `REDTEAM_VPS_HOST` (`user@host`) and `REDTEAM_VPS_KEY` (private key path, default `$DSH_HOME/redteam/toolkit/vps/id_rsa`); '
      + 'you can also write `$DSH_HOME/.env` by hand and restart `dsh web`, or edit `$DSH_HOME/skills/' + skillName + '.md' + '` directly and replace the placeholder with the real address (remember `chmod 600` for the private key).')
  } else if (kind === 'shadowed') {
    parts.push('The skill is shadowed by a same-named version: `' + skillName + '` also exists in another skill root (with a fuller configuration), '
      + 'but by current skill root order the incomplete one ranked ahead is what loads.')
    parts.push('Fix: move the configured skill root to the front of the skill root order (adjust the order in the plugin/skill directory settings), restart `dsh web` and run the selfcheck again; '
      + 'if you do not need the other copy, delete it or rename it so it cannot shadow again.')
  } else if (kind === 'file-stale') {
    parts.push('The file path recorded for the skill does not exist on this machine (the skill body still loads, so calling it is unaffected): such paths are absolute paths resolved on some machine before, and on a different machine they inevitably point nowhere.')
    parts.push('Fix: restart `dsh web` once (plugin startup syncs the bundled skills into this machine\'s `$DSH_HOME/redteam/skills`); '
      + 'if this machine\'s `DSH_HOME` differs from the directory the host actually uses (different disk / non-default install location), point `DSH_HOME` at the one the host really uses and restart again.')
  } else if (kind === 'file-missing') {
    parts.push('The skill file does not exist: reinstall the redteam plugin (or mount the skill directory back under the skill root) to overwrite the skill files, then restart `dsh web` and run the selfcheck once more.')
    parts.push('If this is a skill you placed yourself, confirm the file is under the skill root and that its file name matches the skill name (`<skill name>.md`).')
  } else if (kind === 'content-missing') {
    parts.push('The skill body cannot be read (metadata only, so availability cannot be judged): reinstall the redteam plugin to overwrite the skill files; '
      + 'if this is a remote skill source, confirm the source is reachable, fetch it again, then restart `dsh web`.')
    parts.push('To confirm quickly whether it works, have the agent load `' + skillName + '` once with the `skill` tool.')
  }

  if (parts.length === 0) parts.push(skillHint !== '' ? skillHint : GENERIC_FIX)
  return parts.join(' ')
}
