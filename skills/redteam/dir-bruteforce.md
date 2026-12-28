---
name: dir-bruteforce
description: Directory and file brute force: admin entry points, backup files, configuration leaks, source and repository exposure (ffuf/feroxbuster/dirsearch/gobuster)
whenToUse: Web is confirmed live but the fingerprint gives no direct Nday lead; when you need to find hidden paths such as admin entries, backups, configuration, source code, upload points
role: vuln-scan
enabled: true
---

# Directory and file brute force (the main way to find entry points)

**In practice most entry points are not opened with a CVE — they are found by directory brute force**: admin panels `/admin`, backups `www.zip`, configs `.env`,
source `.git/`, API docs `swagger-ui.html`, upload points, debug pages, actuator/druid consoles.
This skill covers four tools already in place on this machine; **do not use only one** — their dictionaries and detection logic differ, and they complement each other.

## Local tools

| Tool | Path | Version | Characteristics |
| --- | --- | --- | --- |
| **feroxbuster** | `/usr/bin/feroxbuster` | 2.13.1 | Rust; the strongest recursive brute forcer, follows directory levels automatically; **first choice** |
| **ffuf** | `/usr/bin/ffuf` | 2.1.0-dev | Fastest and most flexible; supports multiple dictionaries/vhost/parameter fuzzing |
| **dirsearch** | `$DSH_HOME/redteam/toolkit/dirsearch/dirsearch` | v0.5.0 | Python. `setup.sh` does not download it; you must place it at that path yourself |
| **gobuster** | `/usr/bin/gobuster` | — | Lightweight and stable; dir/dns/vhost modes |

## 1. feroxbuster (first choice: recursion + automatic filtering)

```bash
feroxbuster -u https://target.example.com \
  -w /usr/share/seclists/Discovery/Web-Content/raft-large-directories.txt \
  -x php,asp,aspx,jsp,html,js,zip,tar.gz,bak,sql,txt,xml,json,config \
  -d 3 -t 30 --rate-limit 80 --timeout 10 \
  --filter-status 404 --filter-size 0 \
  -o runs/ferox-target.txt --json -o runs/ferox-target.json
```

Key points: do not set `-d 3` (recursion depth) too high; `--rate-limit` gives the server room to breathe; the `-x` extension list must include **backup and config types**.

## 2. ffuf (fastest; multiple dictionaries / vhost / parameters)

```bash
# directories and files (two rounds: directories first, then extensions on the directories that hit)
ffuf -u https://target/FUZZ -w /usr/share/seclists/Discovery/Web-Content/raft-medium-directories.txt \
  -mc 200,204,301,302,307,401,403,500 -fc 404 -t 40 -rate 80 -timeout 10 \
  -o runs/ffuf-dir.json -of json

# sensitive files (backups/configs/source/keys)
ffuf -u https://target/FUZZ -w /usr/share/seclists/Discovery/Web-Content/quickhits.txt \
  -mc all -fc 404 -t 40 -o runs/ffuf-quick.json -of json

# vhost discovery (many sites on one IP; edge assets often show up here)
ffuf -u https://target/ -H "Host: FUZZ.example.com" \
  -w /usr/share/seclists/Discovery/DNS/subdomains-top1million-20000.txt \
  -fs 0 -mc all -t 50 -o runs/ffuf-vhost.json -of json
```

## 3. dirsearch (comprehensive dictionaries; good for filling gaps)

```bash
$DSH_HOME/redteam/toolkit/dirsearch/dirsearch \
  -u https://target.example.com -e php,asp,aspx,jsp,zip,bak,txt,sql,json \
  --random-agent -t 30 --delay 0.1 --exclude-status 404 \
  -r -R 3 --format json -o runs/dirsearch-target.json
```

## 4. gobuster (lightweight fallback)

```bash
gobuster dir -u https://target -w /usr/share/seclists/Discovery/Web-Content/common.txt \
  -x php,asp,aspx,jsp,zip,bak -t 30 -k -o runs/gobuster-target.txt
```

## Dictionaries (already on this machine; prefer these)

| Purpose | Path |
| --- | --- |
| Large directory dictionary | `/usr/share/seclists/Discovery/Web-Content/raft-large-directories.txt` |
| Medium directory dictionary | `/usr/share/seclists/Discovery/Web-Content/raft-medium-directories.txt` |
| Common files | `/usr/share/seclists/Discovery/Web-Content/common.txt` |
| Sensitive files (quickhits) | `/usr/share/seclists/Discovery/Web-Content/quickhits.txt` |
| Subdomains (for vhost) | `/usr/share/seclists/Discovery/DNS/subdomains-top1million-20000.txt` |

Dictionary directories: `/usr/share/seclists`, `/usr/share/wordlists`. **When a dictionary is missing**, use the org words already collected in `redteam_credential_list`
(brand names, pinyin abbreviations) to build a small dictionary — a targeted dictionary often hits more than a generic large one.

## High-value targets (follow through when hit)

| Hit | Next step |
| --- | --- |
| `/admin`, `/manage`, `/login`, backend paths | Hand to the account-privilege route: default/weak passwords (skill `credential-attack`) |
| `.git/`, `.svn/`, `.env`, `config.php.bak`, `www.zip`, `web.rar` | **Source and configuration leak**: pull it down and look for database connection strings, keys, hardcoded accounts → `redteam_credential_add` |
| `swagger-ui.html`, `/v2/api-docs`, `/openapi.json` | Extract the full API inventory → unauthenticated and privilege-escalation probing (skill `unauth-exploit`) |
| `actuator`, `druid`, `/console`, `/jmx` | Unauthenticated consoles, often a straight path to RCE or the database |
| Upload points, import, backup restore, template/report design | Hand to the exploit role to string together a getshell chain |
| `.ssh/`, `id_rsa`, `*.pem`, `*.jks` | Private key leak → try logging in directly (`ssh -i`) |

## Noise reduction and self-preservation

1. **You must first filter soft 404s**: request a nonexistent random path first, look at its status code and response length, and use them for `--filter-size` / `-fs`.
2. **Rate limiting**: start with `-rate 80` / `--delay 0.1` / `-t 30`; when a WAF blocks you (lots of 403/429) drop to 5–10 req/s first.
3. **Do not touch dangerous paths**: state-changing paths such as `/logout`, `/reboot`, `/shutdown`, `/delete*`, `/reset*` must not be brute forced,
   and must be excluded even when they appear in the dictionary (they cause business interruption, and the drill scoring does not count them).
4. **Blocked more than 3 times → give up** on that asset (`redteam_asset_test` status=abandoned + blocked=true) and move to the next.
5. **Internal targets go through a tunnel**: feroxbuster `--proxy socks5://127.0.0.1:1080`, ffuf `-x socks5://127.0.0.1:1080`
   (skill `suo5-tunnel`).

## Output and persistence (mandatory)

1. **A hidden path by itself is not a scoring item**, but **every path that yields something must be persisted**:
   - found an admin panel/upload point/API docs → record it in that asset's `redteam_asset_test` `surface` (append-only) and hand it to the next vulnerability discovery/exploitation action;
   - leaked source/config/key/credential → `redteam_credential_add` (`source=configuration leak`, `tool` = the path and command, plaintext in `secret_value`);
   - an unauthenticated interface/console → `redteam_vuln_add` directly (with `evidence` output) + `redteam_http_evidence_add`.
2. For each key action, `redteam_chain_add`: `stage_code=internet` (or `internal`),
   `tool` = the actual command text (e.g. `feroxbuster -u https://target -w raft-large-directories.txt -x php,zip,bak -d 3 --rate-limit 80`),
   `result` = a hit summary (e.g. `hits: /admin/, /backup/www.zip, /.env`).
3. Right after the run, write `status`/`test`/`surface` back with `redteam_asset_test` — if you do not write the status, the next person will definitely scan it again.
4. Dictionaries and result files always go under `runs/` (the report must be reproducible).
