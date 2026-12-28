---
name: active-scan
description: Active port and service scanning (nmap/masscan), strictly within the authorized scope
whenToUse: When asset liveness and open ports need to be confirmed
role: recon
enabled: true
---

## Pre-checks
1. Confirm the target CIDR is inside the authorized scope.
2. Confirm that the current time window allows active scanning.

## Commands
- Quick liveness: `nmap -sn <cidr>`
- All ports (rate-limited): `nmap -sS -p- --min-rate 1000 -T4 <target> -oX runs/nmap-full.xml`
- Service versions: `nmap -sV -sC -p <ports> <target> -oX runs/nmap-svc.xml`

## Locally prepared tools (absolute paths; prefer them, don't hand-roll anything)
| Purpose | Command |
| --- | --- |
| Port scanning | `nmap` / `masscan` / `~/.dsh/redteam/toolkit/naabu/naabu` (SYN needs root; otherwise add `-scan-type c`) |
| Internal network full scan | `~/.dsh/redteam/toolkit/fscan/fscan` (skill fscan-intranet) |
| Internal network mapping / fingerprinting | `~/.dsh/redteam/toolkit/gogo/gogo` (skill gogo-intranet) |
| HTTP probing (ProjectDiscovery) | `~/.local/bin/pd-httpx` (**Note: `/usr/bin/httpx` is the CLI of the Python httpx library, not this one**) |
| Subdomain / resolution | `~/.dsh/redteam/toolkit/subfinder/subfinder`, `~/.dsh/redteam/toolkit/dnsx/dnsx` |
| POC scanning | `nuclei` (templates are already at `~/.local/nuclei-templates`) |
| Directory brute force | `ffuf`, `~/.dsh/redteam/toolkit/dirsearch/dirsearch` |
| Tunneling | `~/.dsh/redteam/toolkit/suo5/suo5-linux-amd64`, `toolkit/chisel/chisel`, `toolkit/frp/{frpc,frps}` |
| Full inventory | `~/.dsh/redteam/toolkit/inventory.md`, `skill-tool-inventory.md` |

`setup.sh` does not download dirsearch. `inventory.md` is a documentation file; if it is missing that does not mean the scanner is not installed. Windows and ARM builds are also not included in the install script.

## Persistence requirements
provenance = `active`, tool = `nmap`/`masscan`, record a scan_run.
