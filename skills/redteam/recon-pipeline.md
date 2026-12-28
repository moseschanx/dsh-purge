---
name: recon-pipeline
description: ProjectDiscovery recon pipeline: subfinder→dnsx→naabu→httpx→katana, spreading the domain asset surface in one go
whenToUse: After the recon phase produces a domain or org name, systematically spread out subdomain→resolution→port→liveness→pages and APIs
role: recon
enabled: true
---

# External recon pipeline (ProjectDiscovery)

Turning "one domain" into "a list of live assets with titles, tech stack and ports" is the standard move in the recon phase.
The four tools **have a fixed order**: enumerate subdomains first → resolve → probe ports → decide liveness → finally crawl pages and APIs.

## Local tools

| Tool | Path | Version | Purpose |
| --- | --- | --- | --- |
| subfinder | `$DSH_HOME/redteam/toolkit/subfinder/subfinder` | v2.16.0 | Passive subdomain enumeration (multi-source aggregation) |
| dnsx | `$DSH_HOME/redteam/toolkit/dnsx/dnsx` | v1.3.1 | Bulk resolution, DNS brute force, wildcard filtering |
| naabu | `$DSH_HOME/redteam/toolkit/naabu/naabu` | v2.6.1 | High-speed port scanning (SYN needs root, otherwise `-scan-type c`) |
| httpx | `$DSH_HOME/redteam/toolkit/httpx/httpx` (wrapper `~/.local/bin/pd-httpx`) | v1.12.0 | HTTP liveness / titles / tech stack / status codes |
| katana | ❌ not installed (use skill `browser-automation` for crawling) | — | Crawler for pages and APIs |
| ksubdomain | `$DSH_HOME/redteam/toolkit/ksubdomain/ksubdomain` | v0.7 | Stateless subdomain brute force (faster than dnsx brute force) |
| OneForAll | `$DSH_HOME/redteam/toolkit/oneforall/OneForAll-0.4.5/` (source, needs a `.venv`) | v0.4.5 | Subdomain-collection all-in-one (big dictionaries; slow but thorough) |

> ⚠️ **`/usr/bin/httpx` is the CLI of the Python httpx library, not ProjectDiscovery's** — you must use `pd-httpx` or the absolute path.

## Standard pipeline

```bash
mkdir -p runs
TK=$DSH_HOME/redteam/toolkit
D=example.com

# 1) Subdomain enumeration (passive, multiple sources)
$TK/subfinder/subfinder -d $D -all -silent -o runs/subfinder-$D.txt
# Extra: stateless brute force (when you have a dictionary)
# $TK/ksubdomain/ksubdomain -d $D -f /usr/share/seclists/Discovery/DNS/subdomains-top1million-20000.txt

# 2) Wildcard filtering + resolve liveness (dnsx strips wildcard noise; this step is critical)
cat runs/subfinder-$D.txt | $TK/dnsx/dnsx -silent -a -resp -o runs/dnsx-$D.txt
awk '{print $1}' runs/dnsx-$D.txt | sort -u > runs/alive-domains-$D.txt

# 3) Port scanning (run top100 quickly first, then all ports on the live hosts)
$TK/naabu/naabu -l runs/alive-domains-$D.txt -top-ports 100 -silent -o runs/naabu-$D.txt
# All ports (slow; confirm it is in scope before doing this): -p - -rate 1000

# 4) HTTP liveness and fingerprinting (title/status code/tech stack/server)
$TK/httpx/httpx -l runs/alive-domains-$D.txt -ports 80,443,8080,8443,8000,8888,9000 \
  -title -status-code -tech-detect -web-server -follow-redirects -silent \
  -json -o runs/httpx-$D.jsonl

# 5) Organize into an asset list (the URL list feeds directory brute force / vulnerability scanning)
python3 - <<'PY'
import json
out=set()
for line in open('runs/httpx-'+'$D'+'.jsonl'):
    try: j=json.loads(line)
    except: continue
    if j.get('url'): out.add(j['url'])
open('runs/alive-urls.txt','w').write('\n'.join(sorted(out)))
print('live URLs:', len(out))
PY
```

## Single-command cheat sheet (when you don't want the whole pipeline)

```bash
# Subdomains only
$TK/subfinder/subfinder -d example.com -all -silent

# Live URLs only (given a domain list)
pd-httpx -l domains.txt -silent -o alive.txt

# Ports only (single IP, all ports)
nmap -sS -p- --min-rate 1000 -T4 1.2.3.4 -oX runs/nmap-1.2.3.4.xml   # skill active-scan
$TK/naabu/naabu -host 1.2.3.4 -p - -rate 1000 -silent
```

## Division of labor with other skills

| Scenario | Use |
| --- | --- |
| Org name / domain → internet asset surface (including unregistered, same-entity assets) | **`fofa-recon`** (mapping; finds the most) |
| Domain → subdomain → liveness → fingerprint | **this skill** (pipeline, standardized) |
| Without touching the target (purely passive) | `passive-recon` (crt.sh/dig/whois) |
| Large internal network range mapping | `gogo-intranet` (**do not use this skill against internal networks**) |
| SPA/JS-rendered pages, API inventory | `browser-automation` / `kimi-webbridge` |
| Live host ports / service versions | `active-scan` (nmap/masscan) |

**Recommended order**: `fofa-recon` spreads the surface (get the org's full asset picture) → this skill runs the pipeline for each domain (get liveness and fingerprints) → `active-scan` pins versions on the key IPs.

## Discipline

1. **Only test targets inside the authorized scope**: naabu all-ports and ksubdomain brute force are both **active** behaviour — confirm scope first.
2. **Rate limiting**: start at `naabu -rate 1000`; `subfinder` is quieter without `-all` (and consumes less quota).
3. **Wildcards**: `dnsx` filters them; if the results contain lots of random subdomains on the same IP, the target has wildcard DNS — switch to `-wd` or change the brute-force dictionary.
4. **API keys (optional enhancement)**: configure `~/.config/subfinder/provider-config.yaml` to hook up
   Shodan/Censys/VirusTotal and other sources (**needs a key supplied by the user**, see skill `redteam-setup`); free sources work without a key.

## Output and persistence (mandatory)

1. **`redteam_asset_add` one entry at a time**: `target` (domain/IP), `names` (domains), `ports` (with `url=host`, `title`, `product=server`),
   `provenance=passive` (subfinder/dnsx phases) or `active` (naabu/httpx active probing), `tool` (the specific tool name).
2. **C-segments created automatically per /24** (`redteam_asset_add` handles this) → use `redteam_asset_link` to create
   `resolves` (domain→IP) and `contains` (C-segment→IP) relationships, forming the graph (skill `asset-correlation`).
3. For each phase, `redteam_chain_add`: `stage_code=recon`, put the actual command text in `tool`, and a count summary in `result`
   (e.g. `subfinder found 42 subdomains → dnsx 31 alive → naabu 87 open ports → httpx 19 live sites`).
4. **Flag edge assets explicitly**: test/staging environments (test/dev/uat/pre/staging), legacy systems, non-standard ports,
   sites on the same C-segment/IP but under a different registrant — write them into `note`; these are high-priority targets in the asset organizing phase.
5. When reporting the conclusion to the commander, **give numbers**: subdomain count / live IP count / open port count / live site count / how many of those are high priority.
