---
name: nuclei-scan
description: nuclei template-based vulnerability scanning: 13,000+ templates covering CVE/exposures/misconfiguration/default credentials — the main detection tool for Nday and 1day
whenToUse: In the vulnerability-discovery phase, once there is a list of live assets, for bulk Nday/1day detection; or when a component version is known and you want to confirm quickly whether a template exists
role: vuln-scan
enabled: true
---

# nuclei (template-based vulnerability detection)

`nuclei` is **the main tool** in the vulnerability-discovery phase: one command covers CVEs, exposures, misconfiguration, default credentials and unauthenticated access.
The local template library is in place (see the paths below); **do not go online hunting for POCs again**.

## Local binary and templates

| Item | Value |
| --- | --- |
| Binary | `/usr/bin/nuclei` (v3.11.1) |
| Template library | `~/.local/nuclei-templates` (**13,742 templates**) |
| Template version | v10.4.9 (updated 2026-09-18) |
| Config | `~/.config/nuclei/config.yaml`, `.templates-config.json` |

Template distribution (cite by category in reports): `http/` 11,364 (of which `http/cves` 4,320, `http/misconfiguration` 981,
`http/vulnerabilities` 961, `http/exposures` 707, `http/default-logins` 307), `cloud/` 663, `file/` 447,
`network/` 282, `dast/` 251.

**Updating templates**: `nuclei -update-templates` (no more than once a week; after updating, run `-tl` first to confirm nothing broke).

## Basic usage

```bash
# 1) quick single-target check (see what would match first, without actually firing)
nuclei -u https://target.example.com -severity critical,high,medium -rl 30 -c 15

# 2) bulk: a live URL list exported from the asset database
nuclei -l runs/alive-urls.txt -severity critical,high -rl 50 -c 25 \
  -jsonl -o runs/nuclei-$(date +%m%d-%H%M).jsonl

# 3) specific templates (known component version → precise strike; high hit rate, low noise)
nuclei -u http://target:8080 -t http/cves/2021/CVE-2021-44228.yaml
nuclei -u http://target -t http/exposures/ -t http/default-logins/

# 4) bulk by tags
nuclei -l runs/alive-urls.txt -tags seeyon,weaver,panel,exposure -rl 20

# 5) only list the templates that would run (no packets sent; assess coverage first)
nuclei -l runs/alive-urls.txt -tags cve -tl
```

## Key parameters (common in this scenario)

| Parameter | Purpose | Recommendation |
| --- | --- | --- |
| `-rl` | max requests per second | 30–50 on the internet side; drop to 5 once a WAF notices you |
| `-c` | number of concurrent templates | 15–25; higher can knock over small sites |
| `-severity` | only run the given severities | the drill only cares about `critical,high` (medium/low do not score) |
| `-tags` / `-t` | template filtering | prefer when you have fingerprint clues; do not fire everything |
| `-jsonl -o` | structured output | **must land under `runs/`**; the report cites it |
| `-proxy` | go through a proxy | use `cn-proxy-pool` for noise reduction; **for internal targets use the suo5 tunnel with `-proxy socks5://127.0.0.1:1080`** |
| `-H` | custom headers | carry Cookie/Token to test post-login functionality |
| `-duc` | disable template update checks | saves time on bulk runs |
| `-stats -si 30` | progress output | watch progress on long jobs |

## Working with the knowledge base (search first, no duplicate work)

Before acting, run `redteam_poc_search` (by CVE / component / version / body signature) — it searches two layers at once: **the local POC knowledge base + the local nuclei template library**.
If something matches, use `redteam_poc_get` for the full text or run `nuclei -t <template>` directly; only when neither layer has it do you search the internet, and hand-rolling comes last.

Backfill newly verified templates/EXPs into the knowledge base with `redteam_poc_add` (with `category` + `engagement` + `asset_target` + `verified` + `verified_note`, redacting this engagement's target details).

## Noise reduction and self-preservation (important)

1. **The default ignore file already excludes dangerous tags**: `~/.config/nuclei/.nuclei-ignore` ignores `dos`, `local`, `fuzz`, `bruteforce`, `txt-service` by default —
   **do not remove those ignores "to scan more thoroughly"**; DoS templates can take down production systems and kill the drill outright.
2. **Probe before firing**: run a first pass with `-severity critical,high`; only dig deeper into individual hits afterwards; do not fire everything at once.
3. **WAF/bans**: when blocked, first drop `-rl` to 5 and add `--delay 1s`, change the UA (`-H "User-Agent: ..."`),
   and if needed use skill `cn-proxy-pool` to change egress; **if the same target blocks you more than 3 times in total, abandon it immediately** (`redteam_asset_test` status=abandoned + blocked=true) and move to the next target.
4. **Keep production systems out of business peaks**: verify templates that behave like scheduled or batch jobs (e.g. triggering a sync or a reindex) on test/staging assets first.

## Output and persistence (mandatory)

Persist right after the run; **do not let it pile up until the end**:

1. Read `runs/nuclei-*.jsonl` and call `redteam_vuln_add` for each entry:
   - `title` (template name + hit point), `severity`, `cve` (the template's `classification.cve-id`), `target` (**with port**),
     `evidence` (hit output / response signature / matched-at), `confidence=confirmed` (a nuclei hit means confirmed at the response level),
     `gained` (what it gets you), `agent=vuln-scan`.
2. **Pair each confirmed vulnerability with a `redteam_http_evidence_add`**: request line + Host + key request headers + response summary (the template's `curl-command` field can be used directly).
3. For each key action, `redteam_chain_add`: `stage_code=recon` or `internet`,
   put **the actual command text** in `tool` (e.g. `nuclei -l runs/alive-urls.txt -severity critical,high -rl 50 -jsonl -o runs/nuclei-0918.jsonl`),
   and an output summary in `result` (e.g. `3 hits: CVE-2023-xxxx (critical) ...`).
4. Right after testing an asset, write back with `redteam_asset_test`: `status` (testing/tested/no_surface/blocked), `test` (append-only conclusions), `surface` (what is left to test).
5. **Only record surface that can score**: information disclosure, version exposure, CORS/CSRF, SSL and response-header issues unrelated to scoring get **at most a one-line exclusion note** — no digging deeper, no re-running.

## Common pitfalls

| Symptom | Cause | Handling |
| --- | --- | --- |
| Zero hits | The target is not HTTP, or the template is ignored | Add `-tl` to see which templates actually run; confirm the protocol `-t http/` vs `network/` |
| Lots of `could not resolve` | Dead links in the URL list | Filter for liveness with `pd-httpx` first: `pd-httpx -l all.txt -o alive-urls.txt -silent` |
| A pile of low/info hits | severity was not limited | Add `-severity critical,high,medium` for the drill |
| The target falls over | concurrency too high / a dos template ran | Lower `-rl`/`-c`; confirm the ignore file was not touched |
| Internal targets unreachable | not going through the tunnel | Add `-proxy socks5://127.0.0.1:<suo5 port>` (skill `suo5-tunnel`) |
