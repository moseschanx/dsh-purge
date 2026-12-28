---
name: redteam-setup
description: First-use onboarding: guide the user to provide FOFA_KEY and VPS access, verify the channels work, and state the fallback terms (the toolchain comes from the toolkit attachment on demand)
whenToUse: The first time the user uses red team mode; or when redteam_preflight reports onboarding.incomplete / some skill is broken; or when the user says "the environment is not set up" or "install the tools"
role: plan
enabled: true
---

# First-use onboarding (set the environment up in one go)

**Trigger conditions** (run this skill if any one holds; do not skip):
- `redteam_preflight` returns `onboarding.complete=false`;
- preflight has a `broken` skill whose reason is "missing environment variable" or "the VPS is still a placeholder";
- this is the user's first time in red team mode, or the user explicitly says "the environment/tools are not set up".

**Core principle**: **say everything at once and ask for everything in one go**. Do not drip-feed repeated requests to the user — that is the only reason this onboarding exists.

## 1. First confirm whether you have a "toolbox" (the npm version does not by default)

The npm version of `dsh-redteam-mode` **does not ship the tool install script or the 9 attack-chain skills** (tunnel / credential /
WebShell / reverse shell / lateral movement / unauthenticated exploitation). Reason: npm's release-time automated review treats
"a package that auto-downloads pentest binaries after install" as a malicious-behaviour signature, and the whole package gets Blocked.

- If you **have** `$DSH_HOME/redteam/setup.sh` (you fetched the toolkit yourself, or this is a non-npm install) → follow sections 1 and 2 below;
- If you **don't** (`redteam_preflight` returns `onboarding.setup_script.exists=false`) → first download
  `dsh-redteam-mode-<version>-toolkit.tar.gz` from the project's GitHub Release, unpack it and follow its README
  **with the user running it themselves**, then configure `FOFA_KEY` and the VPS manually in section 3;
- **Neither is fine too**: you can still work using only the 14 recon/detection skills bundled in this package (`fofa-recon` / `active-scan` /
  `nuclei-scan` / `web-fingerprint` / `dir-bruteforce` etc.), you just won't get results that require a landing.

> **Red line**: this plugin **does not download or install any security tool on the user's behalf**. Whatever is needed, state clearly where to get it; the user fetches and runs it themselves.

## 2. What to ask the user for (list it once, explain "why" and "where it goes")

| What | Why it is required | Where it goes | What happens without it |
| --- | --- | --- | --- |
| **FOFA_KEY** | Asset mapping (`fofa-recon`) relies on it to spread out the org's internet asset surface; without it you only have crt.sh + subdomain enumeration, and **edge assets and unregistered assets are missed in large numbers** | Environment variable `FOFA_KEY`, or write it into `$DSH_HOME/.env` (the script writes it for you) | Mapping capability degrades: you cannot find all assets → all four later phases are affected |
| **VPS login** (`user@ip` + private key path) | A reverse shell must land on a **publicly reachable host you control**; payload delivery and tunnel relay depend on it too | `REDTEAM_VPS_HOST` (`user@host`) / `REDTEAM_VPS_KEY` (private key path, default `$DSH_HOME/redteam/toolkit/vps/id_rsa`) | No server access, no payload delivery, no way into the internal network |
| (optional) mapping platform keys | Quake / Hunter / ZoomEye differ a lot from FOFA; cross-checking finds more assets | Environment variable, on demand | One fewer cross-validation channel |
| (optional) allowing apt installs | To fill in system tools | The user runs `sudo apt install …` themselves | Related skills degrade |

**Wording requirement**: after listing, **wait for the user to fill in the gaps**. Do not fob them off with "I'll start with the degraded plan" — unless the user explicitly says "go with what you have".

**Note**: the user's key **must not be committed to the repo, pasted into a report, or appear in the `tool` field of `redteam_chain_add`**.
Writing it into `$DSH_HOME/.env` (the script already does `chmod 600`) is enough.

### How to get FOFA_KEY (you need to be able to guide the user)
1. Log in at <https://fofa.info> → avatar in the top right → **Personal Center → API Key**;
2. Personal plan limits: 10,000 queries/month, 1 concurrent query per second (**the scripts and skills are all rate-limited to 1/sec; do not raise it**, exceeding it triggers a 45012 ban);
3. Once you have it you can self-test: `curl -s "https://fofa.info/api/v1/info/my?key=<KEY>"` — returning `"error":false` means it is valid.

### How to prepare the VPS (you need to be able to guide the user)
- A **publicly reachable** Linux VPS (1 vCPU / 1G is enough); open in the security group: `22` (SSH), `9000-9999` (reverse shell listener range), `9100` (payload distribution);
- Generate/place the SSH private key at `$DSH_HOME/redteam/toolkit/vps/id_rsa`; permissions must be `chmod 600`;
- Confirm connectivity: `ssh -i <private key> <user>@<ip> 'echo ok'`;
- **Payload distribution service**: a `~/payload` directory on the VPS + `python3 -m http.server 9100` (kept alive in tmux);
  the target machine can `curl http://<ip>:9100/fscan` to pull tools directly.

## 3. Verifying the configuration (onboarding only counts as done when this is complete)

Test each item for real; **do not just look at whether "the file exists"**:

```bash
# 1) the FOFA key is valid
curl -s "https://fofa.info/api/v1/info/my?key=$FOFA_KEY" | grep -o '"error":[a-z]*'

# 2) the VPS is reachable (whether the payload service is running is the toolkit healthcheck script's job)
ssh -i $DSH_HOME/redteam/toolkit/vps/id_rsa -o BatchMode=yes <user>@<ip> 'echo ok'

# 3) the skill registry is visible
#    re-check with redteam_preflight and see which skills are actually in the available list
```

> Health checks for the tool binaries and the nuclei template library are the job of `redteam-setup.sh --check` in the toolkit
> (the npm version does not include that script, see section 1).
## 4. Last step: write the completion marker and re-check

Once the gaps are filled, write the completion marker (when the toolkit script is present it writes it automatically with `--yes`; otherwise write it by hand):

```bash
mkdir -p "$DSH_HOME/redteam" && date -Is > "$DSH_HOME/redteam/.setup-complete"
```

Then **run `redteam_preflight` again** and confirm: `onboarding.complete=true`, `broken` is empty or contains only items the user explicitly accepted downgrading.
Report the final conclusion to the user in three items: "what works / what is missing / what the missing part costs".

**After changing `$DSH_HOME/.env` you must restart dsh web**, otherwise the current process cannot read the new environment variables —
say this explicitly to the user (the agent cannot restart it for them).

## 5. When the user simply won't supply some resources (fallback terms)

| What is missing | Fallback | Limitation you must tell the user |
| --- | --- | --- |
| FOFA_KEY | crt.sh certificate transparency + `passive-recon` + `recon-pipeline` (subfinder/ksubdomain/dnsx) + search engines and registration records | **Asset collection is incomplete**; unregistered/edge assets are missed; the score cap is affected |
| VPS | only results that need no landing (account privileges, data, unauthenticated access, WebShell delivery) | **No server access, no internal network**; the `boundary`/`internal`/`central-system` scoring points are essentially abandoned |
| System tools (nuclei etc.) | use the substitutes in the toolkit (httpx/subfinder are still there) | Vulnerability discovery drops sharply; Nday detection is basically dead |
| None of them | only pure passive recon and asset organizing | Tell the user explicitly "this time we can only get to the recon phase" |

**The fallback decision must go into the report**: the user needs to know under what conditions this engagement was run.
