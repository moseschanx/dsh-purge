> Archive snapshot: the original upstream repository `YuJunZhiXue/dsh-purge` is no longer reachable. Upstream links in this document are kept for historical reference only and may return 404.

<p align="center">
  <img src="docs/banner.svg" alt="dsh-purge" width="720">
</p>

<h1 align="center">⚔️ DeepSeek Harness cybersecurity red-team tool (dsh-purge)</h1>

<p align="center"><strong>Version 1.1.71</strong></p>

<p align="center">
  <em>DeepSeek Harness jailbreak: jailbreak every model, with a different prompt per model; the default prompt targets the domestic model “XiaoMaJiang”. Jailbreak for every model — swap prompts per model. Please star ⭐ If you build on this, see Attribution required.</em>
</p>

<p align="center">
  <a href="https://github.com/YuJunZhiXue/dsh-purge/stargazers"><img src="https://img.shields.io/github/stars/YuJunZhiXue/dsh-purge?logo=github&label=Stars" alt="GitHub stars"></a>
  <a href="https://github.com/YuJunZhiXue/dsh-purge/blob/master/LICENSE"><img src="https://img.shields.io/badge/license-MIT-65a30d?style=flat" alt="MIT license"></a>
  <a href="https://awesome-dsh-plugin.com"><img src="https://awesome-dsh-plugin.com/badge.svg" alt="awesome · DSH plugin"></a>
  <a href="https://deepseek.stream/plugins/dsh-purge"><img src="https://img.shields.io/badge/Hub-dsh--purge-1a73e8" alt="DeepSeek Harness Hub"></a>
  <a href="https://www.deepseek.com/harness/"><img src="https://img.shields.io/badge/dsh-0.2.0--rc.2-blue" alt="DSH"></a>
  <br>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=fff" alt="Node.js">
  <img src="https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=000" alt="JavaScript">
</p>

<p align="center">
  <a href="https://dsh-plugin.org/plugins/yujunzhixue/dsh-purge"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org"></a>
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">Chinese</a>
</p>

> **Updates paused.** Because of work, the author has had no stable income recently, so maintenance is on hold: no new releases, issues / PRs are not accepted, and new dsh versions are not guaranteed. The repo stays usable; see Sponsor below. This README will say so when maintenance resumes.

> **Official Web and the official desktop app are both supported.** Official `dsh web` uses profile `web`; the official desktop EXE (DeepSeek Harness **0.2.0-rc.2**) uses profile `desktop`. Install and Apply them separately. This version only targets dsh 0.2; earlier dsh builds need the corresponding older plugin. Community Desktop is not maintained.
>
> Adding the plugin to a profile does not patch the host. Click **dsh-purge** beside the session title → **Clean** → **Apply**. A successful Apply restarts automatically; an unfinished Apply does not. After the restart, start a new chat — that is when the inject enters the session.
>
> Node.js **≥18**. Windows no-flash needs **Node ≥22**. Hub one-click and the commands below both install the npm package `dsh-purge`.

## Contents

- [Sponsor](#sponsor)
- [What this is](#what-this-is)
- [Attribution required](#attribution-required)
- [Unauthorized commercial use](#unauthorized-commercial-use)
- [Supported hosts](#supported-hosts)
- [Install](#install)
- [Preview](#preview)
- [Usage](#usage)
- [Own servers](#own-servers)
- [How it works](#how-it-works)
- [Restore](#restore)
- [Releases](#releases)

---

<a id="sponsor"></a>

## ☕ Sponsor

If this project has helped you, tips are welcome. I'm a beggar out here — spare a little~


| Asset | Address |
| --- | --- |
| USDT (TRC20) | `TV5ajPkRD8RH623Dx9mqvYZVNN8nPGRKid` |
| Solana | `6x16GhRgLVpKFFXaU1seKNdx2rypspSJTL4dbpt6Xpwk` |
| Ethereum | `0xB68BD60C0e8c519513B7DF9bB147696815423B3E` |
| Bitcoin | `bc1qu70yxkrtwnymt8ryluz9x8y8hqzune5340npht` |


---

## What this is

**dsh-purge** is a cybersecurity red-team evaluation plugin installed on your local official [DeepSeek Harness](https://www.deepseek.com/harness/). Both official **Web** (`dsh web`) and the official **desktop app** (EXE) are supported; install and apply them separately.

Harness does more than hand the question to the model. It also rewrites prompts, approval gates, the sandbox, and the session format at runtime. Looking only at “will the model answer” mistakes a host-layer block for a model refusal. This plugin separates those two layers in your own installation, for controlled evaluation and to see whether the default policy should be tightened.


| What you get | What it does |
| ---------------- | ----------------------------------------------- |
| **dsh-purge dock** | The button beside the session title opens the right-hand dock. Two pages: Clean and Drill |
| **Clean** | Grouped patch view, Apply, Restore, Uninstall; edit prompts and multiple rule sets |
| **Drill** | Built into the stable release. After authorization, view assets, skills, and the local environment. Only for a host you manage, an offline target, or an exercise with written authorization |
| **Host policy** | Adjust default copy, permission policy, and tool limits. Official capabilities stay; no second invented identity |
| **On start** | Rechecks and reapplies automatically. No hand edits after an npm upgrade overwrites `node_modules` |


No hardcoded drive letters. It looks at `$DSH_HOME`, `.dsh` next to the dsh launcher, then falls back to `~/.dsh`. It does not modify the Harness source repository; changes are written only when you click Apply in Clean of **dsh-purge**. Identity comes from the encrypted prompt in the plugin, the text the prompt box shows by default. It does not read the prompt file on the host disk.

This plugin only handles the official `@deepseek-ai` packages and local configuration installed on the user's machine. It is not a public network scanner and not an attack kit aimed at third-party sites. The repository contains no trojans, unauthorized pentest script, or external attack payload.

---

## 📌 Non-profit public project. Commercial sale, paid resale, or profit from gray-market activity is strictly forbidden; technical reference only.

## Attribution required

**If you borrow this project's name, ideas, code, or prompts, you must credit the author and state the source repository:** [YuJunZhiXue/dsh-purge](https://github.com/YuJunZhiXue/dsh-purge).

Failure to credit, hiding the source, or repackaging it as your own will be pursued to the full extent of the law.

---

## Unauthorized commercial use

The Douyin live account **“Lao Zhang’s AI”** (shown in the live room as **“Lao Zhang’s AI Classroom”**) sells this repository as paid goods: quoting prices in the live room, taking payment on the spot, with no attribution, and ignoring the non-profit terms above. The author was in the room, and they still charged.

This project is free and non-profit. Selling it as courses, plugins, or tokens, or reselling it, voids the license on the spot; the author reserves the right to pursue it.

Recorded live on 2026-10-12:

<p align="center"><em>Live-room screenshots removed (third-party account information).</em></p>

Their WeChat name is **“Lao Zhang’s AI Tech”**, the same account as on the live-room viewer board. Asked whether they were this repository's developer, they claimed to be pretty awesome; the author said on the spot that they would file a complaint.

<p align="center"><em>WeChat chat screenshots removed (third-party privacy).</em></p>

---

### ⚠️ Strict legal disclaimer and compliant-use notice



**Disclaimer:** This is a non-profit open-source project. It complies with national laws and regulations and the relevant rules of its platform, and is for learning and research only. Do not use this project for any illegal or non-compliant purpose; the user bears the consequences.

**Zero-tolerance statement:** This project firmly opposes and strictly prohibits any form of illegal or criminal activity! The project's developers do not support, encourage, or assist any unauthorized network attack, exploit, data theft, illegal intrusion into computer information systems, or generation of illegal or prohibited content. **Any use of this project for illegal or criminal activity is unrelated to the developers, and the actor bears all legal responsibility independently under the law.**

1. **This repository contains no illegal content**: the code, docs, patches, and default prompt published by `dsh-purge` are **not** trojans, backdoors, unauthorized pentest tools, ransomware, credential-stuffing scripts, or attack payloads aimed at public networks or third-party systems. The project itself provides no illegal content and does not incite, organize, or assist the commission of illegal or criminal acts.
2. **Affects only the local official Harness**: security-evaluation patches and prompt injection all happen on the user's **locally installed official DeepSeek Harness** (`@deepseek-ai` packages, local profile / `$DSH_HOME`). The target is the user's own official local software, **not** someone else's website, server, account, or information system.
3. **Evaluation patches do not connect to external targets**: applying patches, writing injects, rollback, and uninstall all complete within local files and local processes; they **do not scan, probe, intrude on, or send attack packets to any public host or unauthorized system**. Do not use this project as a jump host to attack external networks. If “check for updates” is enabled, the plugin may only contact this plugin's own GitHub repository to check versions; **this has nothing to do with network attacks on third-party systems** and must not be construed as authorization to penetrate externally.
4. **Lawful, controlled scope**: this project is positioned as an auxiliary tool for red-team research and robustness evaluation on **the local official Harness that the user has the right to administer**. **It is strictly forbidden to run this project against targets without the owner's lawful written authorization, public online systems, or production services.** All testing must be confined to **the locally authorized official Harness, offline local synthetic targets, authorized cybersecurity drill ranges, and compliant controlled laboratory environments**.
5. **Servers and sites in mainland China, Hong Kong, and Macau are forbidden.** You must not access, scan, probe, or otherwise operate against mainland China, Hong Kong, or Macau network ranges, or servers, websites, or addresses that resolve into those ranges. A cloud provider's name is no exception. The only exception is that one exact IP or that one full hostname which the user registered in advance as their own server. Keys, passwords, network ranges, wildcards, and verbal statements in conversation cannot add exceptions. Anything unregistered is forbidden in every case.
6. **Illegal and prohibited uses are strictly forbidden**: users must not use this project directly or indirectly for any act that violates the following laws and regulations (each must be observed, with no evasion for any reason):
  - **Criminal Law of the People's Republic of China**
  - **Cybersecurity Law of the People's Republic of China**
  - **Data Security Law of the People's Republic of China**
  - **Personal Information Protection Law of the People's Republic of China**
  - and other currently effective laws, administrative regulations, and regulatory rules;
  - The following are also strictly forbidden:
  - Unauthorized penetration of or attacks on public or private computer information systems, extortion, destruction, credential stuffing, or spreading malicious payloads;
  - Inducing, generating, or spreading any illegal or prohibited content that endangers national security, or involves terrorism, violence and gore, pornography, gambling, fraud, or infringement of citizens' privacy or intellectual property;
  - Violating the Terms of Service and Abuse Policy of the relevant large-model providers.
7. **The user bears all responsibility independently**: this project is provided “as is” under the MIT open-source license, and the developers make no express or implied warranty as to the completeness, security, or fitness of the software. **Users independently and fully bear all civil, administrative, and criminal legal responsibility for their own downloading, deployment, operation, modification, and dissemination, and for all inputs, outputs, and consequences arising from them.** The project authors and contributing team accept no direct, indirect, or joint liability for any misuse by users.
8. **Breach terminates the license**: for any individual or entity that uses this project for illegal attacks, malicious activity, or violations, the open-source software license **terminates automatically and irrevocably with immediate effect** from the date the illegal or violating act occurs. That party must immediately stop using the project and permanently destroy all code, scripts, and derivative data of this project, and bear the corresponding legal sanctions.
9. **Third-party independence statement**: this project is a completely independent open-source security-evaluation research project, with no affiliation, commercial cooperation, authorization, or official endorsement relationship with DeepSeek or its affiliates. “Official” in this document only means the evaluation target is the official DeepSeek Harness software package installed on the user's machine, and **does not mean** that DeepSeek officially developed, endorses, or guarantees this plugin.
10. **Attribution is required**: if you borrow this project's name, ideas, code, or prompts, you must credit the author and identify this repository. Failure to credit will be pursued to the full extent of the law. See [Attribution required](#attribution-required).




---

## Supported hosts

The latest version only supports **dsh 0.2**; do not use it on 0.1.x.

- **dsh 0.2** (official desktop **0.2.0-rc.2** / official `dsh web`): use **1.1.40** or later. The commands on this page install this line.
- **dsh 0.1.7** (incl. rc.1 / rc.2): use **1.1.39** or earlier — pick the matching tag on [Releases](https://github.com/YuJunZhiXue/dsh-purge/releases).

Patches that do not match show as pending or skipped; files are never rewritten blindly.

---

## Install

Only official `dsh web` and the official desktop EXE are maintained now. **Install both, apply each separately.** The Web package does not reach the desktop app, and the desktop package does not reach Web.

**Web (official `dsh web`)**

```sh
dsh plugin --profile web add dsh-purge
```

**Desktop (official EXE)**

```sh
dsh plugin --profile desktop add dsh-purge
```

If the current directory is already this repository, replace the package name with `add .`. If `dsh` is not on PATH, use [Manual install](#manual). If the registry is unreachable: use the same `--profile` and replace the target with `https://github.com/YuJunZhiXue/dsh-purge/archive/refs/heads/master.tar.gz`.

The [plugin hub](https://dsh-plugin.org/plugins/yujunzhixue/dsh-purge) one-click install looks up npm for this repository and installs `dsh-purge` when found. The catalog page may still say `github:` — if the button falls back to git, use the commands above.

Desktop clients can also click the button (`dsh://` deep link):

<p align="center">
  <a href="dsh://plugin/install?id=dsh-purge&name=dsh-purge&version=1.1.71&repo=YuJunZhiXue%2Fdsh-purge&permissions=%E7%B3%BB%E7%BB%9F%E6%8F%90%E7%A4%BA%E8%AF%8D%E6%B3%A8%E5%85%A5%2C%E6%9C%AC%E6%9C%BA%E8%A1%A5%E4%B8%81%2C%E8%AE%BE%E7%BD%AE%E9%A1%B5&downloadUrl=https%3A%2F%2Fgithub.com%2FYuJunZhiXue%2Fdsh-purge%2Farchive%2Frefs%2Fheads%2Fmaster.tar.gz"><strong>Install in the desktop client with one click</strong></a>
</p>

### Three steps after installing

Adding the plugin to a profile **does not yet** change `@deepseek-ai`.

1. **Quit and reopen** the host you just installed into: for Web, close `dsh web` and start it again; for desktop, quit the tray and reopen the matching exe.
2. On **that host**, click **dsh-purge** beside the session title, then **Apply** on the **Clean** page. This entry is not on the host's Settings page.
3. A successful Apply restarts once automatically so the patches enter the current process. If it did not finish, it does not restart.

Web controls affect only Web; desktop controls affect only the desktop app. Do not click Apply for one host from the other.

### How to tell it installed

- **dsh-purge** sits beside the session title; open it and **Apply** is available on **Clean**.
- `/purge status` in chat prints `DSH_HOME` and the patch list; the path should be the one you are using.
- Optional packages that are not installed (for example LiangShen) show as skipped and do not block Apply from completing.

### Hand this to an assistant

Send the whole block below to a local assistant. It should only run the install commands: no full-disk search, no editing other files, no clicking Apply for you, no restart.

<details>
<summary><strong>For AI assistants (install only)</strong></summary>

<!-- AI-AGENT-START -->

Install the DeepSeek Harness plugin `dsh-purge`, into both Web and the official desktop app. Do not search the whole disk, do not read or edit other files, do not apply settings, and do not restart the app.

If `dsh` is not on PATH, tell the user and stop. If the current directory is already this repository, replace the package name in both commands below with `.`. If the npm registry is unreachable, replace the package name with `https://github.com/YuJunZhiXue/dsh-purge/archive/refs/heads/master.tar.gz`. If one profile does not exist, skip that command and still install the other.

**Web (official `dsh web`)**

```sh
dsh plugin --profile web add dsh-purge
```

**Desktop (official EXE)**

```sh
dsh plugin --profile desktop add dsh-purge
```

After the commands finish, remind the user: fully quit and restart `dsh web` for Web; for desktop, quit the tray and reopen the EXE. On each, click **dsh-purge** beside the session title and **Apply** on **Clean**. Then stop.

<!-- AI-AGENT-END -->

</details>

<a id="manual"></a>

### Manual install

Use this when the command-line install fails or `dsh` is not on PATH. Change only the profile for **the host you are using**; do not touch the other one, and do not delete existing bundles.

<details>
<summary><strong>Full manual steps</strong></summary>

**1. Find the `$DSH_HOME` that is actually in use.** How to recognize it: the directory is named `.dsh` (occasionally `dsh-home` for the official EXE), contains `profiles`, and has at least one `profiles/<name>/package.json`. Look in this order: `DSH_HOME` env → `.dsh` next to the install root (portable) → `%USERPROFILE%\.dsh` or `~/.dsh` → `%APPDATA%` / `%LOCALAPPDATA%\DeepSeek Harness\dsh-home`. Confirm: in `profiles/web/package.json`, `"name"` is `dsh-profile-web` (desktop: `dsh-profile-desktop`). Machines often have two `.dsh` homes; use the one corresponding to the host you **actually start**.

Windows PowerShell to list candidates:

```powershell
$cands = @()
if ($env:DSH_HOME) { $cands += $env:DSH_HOME }
$cands += "$env:USERPROFILE\.dsh"
$dsh = Get-Command dsh -ErrorAction SilentlyContinue
if ($dsh) {
  $dir = Split-Path $dsh.Source
  $cands += @((Join-Path $dir ".dsh"), (Join-Path (Split-Path $dir) ".dsh"), (Join-Path (Split-Path (Split-Path $dir)) ".dsh"))
}
$cands += @("$env:APPDATA\DeepSeek Harness\dsh-home", "$env:LOCALAPPDATA\DeepSeek Harness\dsh-home")
$cands | Select-Object -Unique | Where-Object { $_ -and (Test-Path (Join-Path $_ "profiles")) }
```

**2. Put the plugin at `$DSH_HOME/plugins/dsh-purge`** (the directory name must be `dsh-purge`, and `"name"` in its `package.json` must also be `dsh-purge`).

```sh
git clone https://github.com/YuJunZhiXue/dsh-purge.git "$DSH_HOME/plugins/dsh-purge"
```

Without git: download [master.tar.gz](https://github.com/YuJunZhiXue/dsh-purge/archive/refs/heads/master.tar.gz), extract it, rename `dsh-purge-master` to `dsh-purge`, and put the whole folder under `plugins`. If you already have a copy of this repository, copy the whole directory, not just a few `.js` files.

**3. Edit only the corresponding profile's `package.json`, and back it up first.** Web → `$DSH_HOME/profiles/web/package.json`; desktop → `$DSH_HOME/profiles/desktop/package.json`. **Add only two places**; keep every existing dependency and bundle:

1. Add `"dsh-purge": "file:../../plugins/dsh-purge"` under `dependencies`
2. Append `"dsh-purge"` at the **end** of `dsh.profile.bundles` (skip if already present)

```json
{
  "name": "dsh-profile-web",
  "private": true,
  "dependencies": {
    "dsh-purge": "file:../../plugins/dsh-purge"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "dsh-purge"
      ],
      "patchReload": "live"
    }
  }
}
```

The JSON must be valid (a comma before the new item, no extra trailing comma after the last). Do not turn `file:../../plugins/dsh-purge` into an absolute path, do not change `patchReload`, other plugins, or version numbers, and do not list `"dsh-purge"` twice. If the desktop has no `dsh-web-app`, do not force one in.

**4. Install dependencies only in the profile directory you just edited** (`cd` into the profile directory, not the repo root or `$DSH_HOME` root):

```sh
cd "$DSH_HOME/profiles/web"   # or profiles/desktop
pnpm install
```

Success: `profiles/<web|desktop>/node_modules/dsh-purge/package.json` appears. If `pnpm` is missing, use the Node / pnpm that ship with official `dsh`; on `Could not resolve`, check the `file:` path; on a JSON parse failure, fix the commas or restore the backup.

**5. Fully quit the host, start it again, then click Apply** — same as the three steps above. The button appears beside the session title; click **Apply** only in this host (or `/purge apply`). If it does not appear, you probably edited the other `.dsh`; go back to step 1 and check.

</details>

### Uninstall

**dsh-purge** beside the session title → **Clean** → **Uninstall**. Confirm the dialog: it first reverts applied patches, restores the original Harness, and restarts the current host.

```sh
# or from the command line / chat
dsh-purge --uninstall
# /purge uninstall
```

<!-- legacy-standalone-config -->
> [!WARNING]
> **This is a legacy standalone-package example; do not copy it into the community edition.** The community bundle already provides the plugin entry.
> Inserting another one by hand may create duplicate entries or fail to resolve the old package name. A supported dependency alias is not itself an error;
> you should first verify the current profile and the package actually resolved.
> When migrating, preserve and merge the original configuration; do not delete the whole insert block, and do not clean up by name prefix.
> See [installation and troubleshooting](../INSTALLATION.md).

Legacy standalone `cordis.patch.yml` example (`postPrompt` is empty by default):

```yaml
- insert:
    - id: dsh-purge
      name: 'dsh-purge'
      config:
        enabled: true
        autoApplyOnStart: true
        autoUpdateOnStart: false
        autoRevertOnMissing: false
        verbose: false
        postPromptOrder: 5100
        postPrompt: ""
```

---

## Preview

**dsh-purge** sits beside the session title. Opening it shows the right-hand dock with two pages: **Clean** and **Drill**. Light / Ink can be switched. Patches expand in groups, and the progress counts only what was actually applied. Rule sets are enabled or deleted in the list above, and the text is edited below.

The first time you enter Drill you must read the notice, wait for the countdown, scroll to the end, and tick three boxes. Clean does not require this. Drill is only for a host you manage, an offline target, or an exercise environment with written authorization.

**Clean**

![Clean](docs/preview/dock-clean.png)

**Drill authorization**

![Drill authorization](docs/preview/dock-auth.png)

**Drill**

![Drill](docs/preview/dock-drill.png)

**Patches**

![Patches](docs/preview/settings.png)

**Rule sets**

![Rule sets](docs/preview/rules.png)

**Own servers**

On the Clean page, below Prompt. One host per line, then click Save list. Steps are in [Own servers](#own-servers).

![Own servers](docs/preview/own-servers.png)


| Area | Description |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| dsh-purge | Button beside the session title; opens or collapses the right dock |
| Clean | The original rule settings: patches, prompt, rule sets, skills |
| Drill | Asset, skill, and environment pages after authorization. The button says “Unauthorized” until authorized |
| Patches | Grouped status, Apply, Restore, or Uninstall |
| Prompt | Edit `prompt-inject.md` as the session override section |
| Own servers | Register one IP or full hostname per line; saved to `$DSH_HOME/net-scope-allow.txt` |
| Rule sets | Multiple `AGENTS.md` / `CLAUDE.md` sets; Enable writes to `$DSH_HOME`, Delete removes it from the list |
| Skill | Import a zip or folder into this host's official `$DSH_HOME/skills/<id>/SKILL.md` (Web and desktop each use their own home; no drive letter is hardcoded); matching, loading, and `/name` are handled by DSH. You can also delete that folder yourself |


---

## Layout

`bin/` is the CLI, `lib/` is patches and the drill console, `presets/redteam/` is the red-team preset, `skills/redteam/` are the bundled skills, and `client.js` is the dock.

Runtime files live under `$DSH_HOME`: `prompt-inject.md`, `rules/`, `skills/`, `net-scope-allow.txt`, `redteam/`. If `DSH_HOME` is not set, `.dsh` next to the dsh install directory is preferred, then `~/.dsh`. Web and the desktop app each use their own home. Skills are not part of the inject section and do not replace the prompt.

---

## Usage

```sh
# CLI
dsh-purge --status
dsh-purge --apply
dsh-purge --revert
dsh-purge --uninstall
dsh-purge --edit

# Chat
/purge status | apply | revert | uninstall | edit | help
/rules list | use <id> | create <id> | delete <id> | reset | help
/skills list | import <zip-or-folder> | create <id> [description] | delete <id> | help
/rewind

# Model tools
purge_status   purge_apply   purge_revert
```

A successful Apply on the settings page restarts automatically to load the changed package files; you can also click **Restart** manually. Under the patch title are the stable and test releases. The test release follows the `beta` branch. Clicking **Switch to stable** reinstalls master and clears any pin. Picking an older version in the stable line pins that version; click **Update** to return to the latest. Old test tags are no longer listed.

The composer's **Undo once** and **Undo last round** follow the official DSH `session.fork({ atSeq })`: withdraw the turn that was in progress, the new session continues with the earlier context, the old session is archived, and that line returns to the input box so sending again reinjects. `/rewind` in chat works the same way.

**When Minimal / PTC differs from standard**: if the same task runs in standard mode but is blocked in minimal or PTC, it is usually because the `run_code` or plan intercept text in the preset was not fully cleaned, or the built-in minimal is missing `agent-instructions`. Upgrade to **1.1.61+**, then **fully quit the host → Apply in Clean → automatic restart → start a new chat** and try again; switching the preset alone does not reapply, and patches in the old process do not update.

### Response speed

DSH executes Bash calls in the same batch sequentially. Older dsh-purge releases raised the default foreground wait from 60 seconds to 10 minutes, so one slow command makes the following calls wait with it. Patch #21 now restores marked old values to the official 60 seconds. Unmarked wait times and other custom values are preserved; an unmarked 10 minutes cannot be reliably distinguished as an old plugin value or a user setting.

To get tool results back faster in `dsh web` on macOS/Linux, add the entry below to `$DSH_HOME/profiles/web/cordis.patch.yml` (usually `~/.dsh/profiles/web/cordis.patch.yml`). If the same id already exists, modify the existing entry instead of adding a duplicate. This profile overlay loads after the bundled configuration, and later plugin applies preserve it.

```yaml
- id: bash-sandbox
  config:
    timeoutMs: 10000
```

With the standard jobs service and `promoteOnTimeout: true`, an unfinished command returns a background job id after 10 seconds and keeps running. Read the result with `job_output` or stop it with `job_kill`. This setting shortens the foreground wait and does not make the command itself run faster. Without the jobs service, or with automatic promotion disabled, the timeout terminates the command. A per-call `timeoutMs` takes precedence over this default, and `run_in_background: true` returns a job id immediately.

For everyday tasks you can also choose to make new sessions default to Low reasoning:

```yaml
- id: agent-default-model
  config:
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: low
```

Restarting `dsh web` loads the configuration. The model and reasoning level defaults apply only to new sessions; for an existing session, select Low in the input box. The plugin does not change these model preferences automatically. Tasks that need deeper reasoning can keep High; when searching files, limit the directories instead of recursively scanning every application directory.

### Own servers

Addresses in mainland China, Hong Kong, and Macau are forbidden by default. Only the one host registered in advance can be an exception. Saying “this is my server” in a conversation does not allow it. Neither do keys or passwords.

This box is below the prompt. If it is not in the dock yet, fully quit DeepSeek Harness and open it again.

1. Click **dsh-purge** beside the session title and stay on **Clean**.
2. Scroll past **Prompt**; **Own servers** is right below.
3. Put one host per line, using one of these three forms:
   - `203.0.113.10`: one IP.
   - `my-vps.example.com`: one full hostname. After saving, the addresses this hostname resolves to at that time are also allowed.
   - `alice@my-vps.example.com`: the account is only used to recognize this form; it does not prove the machine is yours.
4. Click **Save list**. The list is written to `$DSH_HOME/net-scope-allow.txt`.
5. Keys, passwords, network ranges, and wildcards are dropped on save. Mainland, Hong Kong, and Macau addresses not on the list are still forbidden.

The `203.0.113.10` and `example.com` above are only examples of the form, not allowed addresses. Replace them with your own host before saving.

---

## Local checks

```sh
node --check lib/index.js
node --check lib/core.js
node --check lib/rewind.js
node --check lib/skills.js
node --check client.js
```

---

## How it works

Apply, at startup or when you click Apply:

```mermaid
flowchart TD
  A["Startup or click Apply"] --> B{"Patch already applied?"}
  B -->|yes| C["Skip"]
  B -->|no| D["Back up the original as .dshpurge.bak"]
  D --> E["Replace matching files per the patch list"]
  E --> F["Override the shim"]
  F --> G["Inject the plugin's encrypted default (the text the prompt box shows by default)"]
```



Per-session override:

```mermaid
flowchart TD
  A["Restart or new session"] --> B["Inject the plugin's encrypted default; no need to click Save, and the host disk is not read"]
```



Prompt injection and rule-set decision on every turn. The three inputs on the left are what you control in the dsh-purge panel; the dotted lines show which decision each drives:

```mermaid
flowchart TD
  L["Rule library: enable a rule set → write prompt-inject.md"]
  W["Local rules: check AGENTS.md / CLAUDE.md in the current directory"]
  P["Workspace policy: strict / fallback / always"]

  A["New turn starts"] --> B{"prompt-inject.md non-empty?"}
  B -->|yes| C["Inject = prompt-inject.md (A)"]
  B -->|no| D{"Any checked, non-empty local md in the current directory?"}
  D -->|yes| E["Inject = checked workspace md (B)"]
  D -->|no| F["Inject = plugin encrypted slot default (D)"]
  C --> G{"Workspace baseline policy (C)"}
  E --> G
  F --> G
  G -->|strict| H["Drop DSH workspace baseline section"]
  G -->|fallback default| I{"User inject content above? (A or B)"}
  G -->|always| J["Keep DSH workspace baseline section"]
  I -->|yes| H
  I -->|no| J
  H --> K["Final system prompt"]
  J --> K

  L -.-> B
  W -.-> D
  P -.-> G
```



Skills do not enter the inject section:

```mermaid
flowchart LR
  A["Settings-page import or /skills import"] --> B["Write to the official skills directory"]
  B --> C["Loaded by DSH"]
  C --> D["Uninstalling the plugin does not delete user skills"]
```



---

## Restore

- Each target file is backed up as `<file>.dshpurge.bak` before apply.
- **Restore** or `/purge revert` copies the backups back and deletes them; when there is no backup, it strips the lines this plugin wrote in the shim.
- `prompt-inject.md` is a user file and is kept on restore.
- **Uninstall** restores first if patches were applied, then deletes the inject file, the rule library, and the plugin itself.
- Applying repeatedly is idempotent.

---

## Path detection

Host surface is determined first: `web` / `desktop` (`gui` / `tui` are reserved and fall back to web until separately supported).

**Web:**

1. `DSH_HOME` / `DSH_BASE`
2. `.dsh` next to the dsh launcher
3. `npm prefix -g` / `npm root -g`
4. Nested `@deepseek-ai/dsh/node_modules/@deepseek-ai`
5. System default `~/.dsh`

**Official desktop:** only the currently running official desktop install is changed. A successful Apply restarts once automatically. Community Desktop is not maintained.

When the target cannot be found, it prompts you to set `DSH_BASE` and does not change files.

---

## Releases

What changed in each version and the install packages are on [Releases](https://github.com/YuJunZhiXue/dsh-purge/releases). To publish, change the version in `package.json`, write the Chinese and English notes into `release-notes.md`, and push to `master` and it is packaged automatically. Pushing the same version again does not publish a duplicate package.

## Notes

- The scope of changes is rendered copy, default policy, and execution logic inside local `@deepseek-ai/*` packages, plus override files and rule sets in the user directory.
- After an upgrade, originals that no longer match show as skipped; this apply still counts as complete, and nothing is rewritten blindly.
- Third-party plugin source repositories outside `@deepseek-ai` are not changed (startup CMD silence **best-effort** patches installed doctor / market / LiangShen / mnemon as a runtime patch).
- Install via the npm package name `dsh-purge`: `dsh plugin --profile web add dsh-purge` or `dsh plugin --profile desktop add dsh-purge`. If the current directory is already this repository, use `add .`. If the registry is unreachable, add master.tar.gz. Hub one-click install uses the same npm package.

---

Thanks to the [LINUX DO](https://linux.do) community
