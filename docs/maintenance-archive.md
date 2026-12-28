# Maintenance archive (version / PR records)

> **This is a historical archive.** Read it only when tracing old version behavior, checking the original constraints of a PR, or judging whether some behavior is a legacy leftover.
> For everyday use see [AGENTS.md](../AGENTS.md); for troubleshooting see [troubleshooting.md](troubleshooting.md); for compatibility boundaries see [compatibility.md](compatibility.md).
> The body is copied verbatim from `AGENTS.md` (split out at 1.7.18), unabridged and unrewritten; each section only appends one line of troubleshooting / compatibility cross-reference at the end.
> The index is ordered by the version that introduced the entry; entries whose title has no version number (PR #33 / PR #78) are ordered by their position in the original text, and their version column is marked `≈`.

## Index

| Version | In one line | Anchor |
| --- | --- | --- |
| 1.6.5 | Update preferences: auto-check and auto-install are separate, by default it only checks every 6 hours; saving a preference is not installing. | [`#v1-6-5`](#v1-6-5) |
| 1.6.13 | Windows Electron install acceptance: a GUI-subsystem process cannot use `$LASTEXITCODE` to decide completion; the desktop profile is initialized only by the app. | [`#v1-6-13-win`](#v1-6-13-win) |
| 1.6.13 | Windows repack and settings interface: apply only writes to disk + waits for the helper, `asar_handoff.phase` is the evidence; settings cannot be overwritten as a whole. | [`#v1-6-13-repack`](#v1-6-13-repack) |
| 1.6.13 | Cannot install again after unpacking: `app/runtime`'s pnpm.mjs and the absolute target of a Windows junction. | [`#v1-6-13-unpack`](#v1-6-13-unpack) |
| 1.6.13 | Command conflicts and selfcheck evidence: fallback command order, permissionPresets defaults, route lifecycle. | [`#v1-6-13-cmd`](#v1-6-13-cmd) |
| 1.6.13 | The standalone installer cannot depend on the runtime package up front: the CLI top level uses only bundled modules and Node built-ins. | [`#v1-6-13-bootstrap`](#v1-6-13-bootstrap) |
| 1.6.13 | Legacy custom preset fails to load: 0.2.1's `tool-subagent` no longer accepts `toolFilter` and must be converted into a native sub-preset. | [`#v1-6-13-preset`](#v1-6-13-preset) |
| 1.6.14 | CLI execution permissions and runtime entry evidence: rwx/0600/0755 are kept, `host-status` is read-only and must read state. | [`#v1-6-14-perm`](#v1-6-14-perm) |
| 1.6.25 | Interaction semantics: `ask_user_question` is no longer squeezed to 1 second; steering separates steer/queue by mode. | [`#v1-6-25-ask`](#v1-6-25-ask) |
| 1.6.29 | Panel rollback and update network: rollback must go through `.tgz`; update requests share update-http and NO_PROXY. | [`#v1-6-29-rollback`](#v1-6-29-rollback) |
| PR #33 (≈1.6.30) | Nested-layout selfcheck (PR #33): the install root and the component root are separate, and `missing_file` does not mean not applicable. | [`#pr-33`](#pr-33) |
| 1.6.31 | Default preset diagnostics (1.6.31 / #38): only `not_needed` leaves the denominator; unknown/broken are reported as they are. | [`#v1-6-31-preset`](#v1-6-31-preset) |
| 1.6.32 | Desktop archive diagnostic target (1.6.32 / #40): `diagnosticHost` only looks at the physical directory of the current installation. | [`#v1-6-32-diag`](#v1-6-32-diag) |
| 1.6.34 | Refusal detection + single retry (1.6.34): buffer 400 characters to match a refusal → hardening line → fictional frame → decomposition, three times at most. | [`#v1-6-34-retry`](#v1-6-34-retry) |
| 1.6.35 | macOS manual-quit repack (1.6.35): `waiting_for_quit` only means the helper is ready; the user must press ⌘Q. | [`#v1-6-35-macos`](#v1-6-35-macos) |
| 1.6.38 | Slow-network updates and audit ownership: `PURGE_DOWNLOAD_TIMEOUT_MS` 30–900 seconds, `PURGE_GH_MIRROR` only transports TGZ. | [`#v1-6-38-download`](#v1-6-38-download) |
| 1.6.39 | Standalone installer download diagnostics (#52): `fetch failed` ≠ not uploaded, after two transient errors it switches to the system curl. | [`#v1-6-39-dl-diag`](#v1-6-39-dl-diag) |
| 1.6.40 | Excluding prompts by preset (#53): only add `excludePresets` to the existing `dsh-purge` config; do not overwrite the whole configuration with an example. | [`#v1-6-40-exclude`](#v1-6-40-exclude) |
| 1.6.41 | Update status check: look at the running version and the on-disk version separately; an old `pendingVersion` does not represent the current installation. | [`#v1-6-41-state`](#v1-6-41-state) |
| 1.6.42 | Settings and stream diagnostics: `tuning_setting` records known settings changes; `refusal_retry_outcome` only describes the transport shape. | [`#v1-6-42-audit`](#v1-6-42-audit) |
| 1.6.43 | Injection position and boost ordering (1.6.43): boost defaults to −50000 (first), tail injection 10150. | [`#v1-6-43-order`](#v1-6-43-order) |
| 1.6.44 | Market install and legacy package migration: the interception happens before the plugin loads, and an independent installer migrates without uninstalling first. | [`#v1-6-44-market`](#v1-6-44-market) |
| 1.6.45 | Apply failure diagnostics (#64): read `complete:false` item by item as failed/host_written/cmd_flash. | [`#v1-6-45-apply`](#v1-6-45-apply) |
| 1.6.46 | Link target protection (#67): cleanup goes through `removeTreeNoFollow` and does not go back to native recursive rm. | [`#v1-6-46-link`](#v1-6-46-link) |
| 1.6.47 | Install/update failure must-read: choose the entry point first, dry-run, distinguish mirror errors from real release errors, do not set minimumReleaseAge=0. | [`#v1-6-47-install`](#v1-6-47-install) |
| 1.6.47 | Desktop shell entry diagnostics (1.6.47 / #68): none of the six `desktop_entry` failure codes can be taken as the patch being in effect. | [`#v1-6-47-entry`](#v1-6-47-entry) |
| 1.6.48 | Body protection and install aliases (#72 / #74): only refresh default bodies whose source can be proven; alias reconciliation reads only the current profile. | [`#v1-6-48-inject`](#v1-6-48-inject) |
| PR #78 (≈1.6.50) | Install target and architecture runtime (PR #78): explicit `DSH_APP` / `DSH_EXE`, locate the runtime by the actual process architecture. | [`#pr-78`](#pr-78) |
| 1.6.52 | No public-network gate (1.6.52): there is no "refuse once it resolves to a public address" decision; do not restore it. | [`#v1-6-52-gate`](#v1-6-52-gate) |
| 1.6.54 | Legacy runtime links and apply failure diagnostics (#79 / #77): only the outer runtime link of the same installation is migrated. | [`#v1-6-54-runtime`](#v1-6-54-runtime) |
| 1.6.56 | Status reads and caching (#81 / #82 / #83): `Read failed: timeout` does not mean the host is missing; refresh first, then collect fields. | [`#v1-6-56-state`](#v1-6-56-state) |
| 1.6.58 | Per-file patch status (1.6.58 / #85): `patchStatusDetail().files` and `partial` / `fileAllRequired`. | [`#v1-6-58-files`](#v1-6-58-files) |
| 1.6.59 | `fileOptional` and known not-applicable targets (1.6.59): the list and rationale for #32 / #36 / #62. | [`#v1-6-59-optional`](#v1-6-59-optional) |
| 1.6.60 | Missing-target exception and stale maintenance locks (#86 / #87): `detail is not defined` is the missing-target branch exception; locks are not force-deleted by age. | [`#v1-6-60-lock`](#v1-6-60-lock) |
| 1.6.61 | Maintenance locks, subpaths and the update channel: `LOCK_UNREADABLE` / `LOCK_LOST` stop writing; credentials are stored locally only. | [`#v1-6-61-lock`](#v1-6-61-lock) |
| 1.6.63 | Drift detection (general part taken from upstream 1.1.83): no anchor hits → `drifted`, no more soft success. | [`#v1-6-63-drift`](#v1-6-63-drift) |
| 1.6.64 | The expect hit-count contract and capability audit: hit count ≠ N rejects the whole write and returns `hitMismatch`. | [`#v1-6-64-expect`](#v1-6-64-expect) |
| 1.6.65 | Optional patches that are off by default (#18 / #19): `disabledByDefault` + `extraPatches`; `disabled` counts as a soft pass. | [`#v1-6-65-optin`](#v1-6-65-optin) |
| 1.6.66 | Current-host diagnostics and Windows repack errors: an `--updated` process checks `resourcesPath` read-only. | [`#v1-6-66-host`](#v1-6-66-host) |
| 1.6.67 | Update network and credential protection (#122): a failed proxy probe ≠ GitHub received the request; the token is never echoed. | [`#v1-6-67-net`](#v1-6-67-net) |
| 1.6.69 | Restore integrity, unpack boundaries and lifecycle: an empty or non-regular-file backup cannot overwrite the original file. | [`#v1-6-69-integrity`](#v1-6-69-integrity) |
| 1.6.70 | Host diagnostics and module migration: instance diagnostics take evidence from an explicit target; NEXT is a separate, unverified host family. | [`#v1-6-70-modules`](#v1-6-70-modules) |
| 1.6.71 | Diagnostic counts and the 0.2.2-rc.1 boundary: drifted/disabled/partial must be shown; six legacy patches are not adapted. | [`#v1-6-71-counts`](#v1-6-71-counts) |
| 1.6.74 | Retained messages and ordinary prompt errors: `PURGE_INVALID_PRE_STEP_DECISION` points at the callback; includes the legacy entry import failure and the 1.6.73 syntax error. | [`#v1-6-74-messages`](#v1-6-74-messages) |
| 1.6.75 | Target install, market and mirror: #130 CLI entry, #132 `mirrorUrl`, #137 per-release compatibility range. | [`#v1-6-75-target`](#v1-6-75-target) |
| 1.6.81 | Evidence ledger: the `claimed` / `inferred` distinction, submitting actual verification results with `redteam_evidence_upgrade`. | [`#v1-6-81-evidence`](#v1-6-81-evidence) |

---

<a id="v1-6-5"></a>

## 11. Update preferences (from 1.6.5)

The maintenance page sets auto-check and auto-install separately. By default it only checks, every 6 hours; the legacy `autoUpdateOnStart` only serves as a compatibility default for the auto-install preference. The explicit new preferences are stored in `$DSH_HOME/dsh-purge/update-preferences.json`, the status in `update-status.json`. Do not turn on `autoApplyOnStart` in order to enable updates, and do not change prompts or profile permissions.

`GET /dsh-purge/community` returns `update_preferences` and `update_status`; `POST` to the same path with `{op:"preferences",value:{autoCheck:true,autoInstall:false,intervalHours:6}}` saves the preferences. Omitted fields keep their current values; the interval accepts an integer from 1–168. Saving does not mean installing; after installation wait for the user to restart manually, and do not call the restart interface yourself.

The Electron app.asar itself must be read with `diskFs()`; do not take an ordinary Node selfcheck pass as an Electron runtime pass. `npm run test:electron` runs real Electron tests inside a temporary directory and does not change the installation or user settings.

<a id="installation"></a>

<a id="v1-6-13-win"></a>

## 13. Windows Electron install acceptance (1.6.13)

The Windows Desktop exe is a GUI subsystem. PowerShell's `& exe ...` may return before the child process ends, so the `$LASTEXITCODE` after it cannot be used to infer completion. The installer must wait on an explicit process object, check its real ExitCode, and collect UTF-8 output before cleaning up the bootstrap. The regression must cover both an ordinary Node console process and a genuine GUI-subsystem process; simulating Desktop with node.exe alone is not enough.

The `desktop` profile is initialized by the Electron app; an ordinary `--profile desktop --dump-config` reports managed exclusively, which does not mean the program is broken, and you may not hand-fabricate an "agreement accepted / signed in" record. Isolated measurements set DSH_HOME and an independent user-data-dir explicitly, do not touch the default user directory, and do not apply host patches automatically. UI/login/full patch capability and install, backup, rollback are recorded separately; when an agreement or login confirmation appears, leave the decision to the user.

macOS development acceptance may no longer copy a same-named `.app` and run it directly, nor fall back to the official DSH executable. Use a command-line-only copy, an independent test identifier and operating-system write restrictions; the complete install/migration/rollback method and test boundaries are in [Isolated acceptance](docs/INSTALLATION.md#isolated-acceptance). This is a maintainer test rule and does not change the user's normal install entry point.

Generic install acceptance uses the actual CLI/pnpm to perform the first install, legacy package/alias migration, upgrade, rollback and failure recovery, and verifies user content appended after the backup. `scripts/check-install-lifecycle-runtime.mjs` must be run by the isolated Electron's Node mode; the official DSH or a hand-written profile cannot stand in; see [PR #78 acceptance record](docs/pr78-runtime-integrity.md). The report must distinguish component simulation, real CLI transactions, cache reuse and untested UI/host features; one kind of pass cannot stand in for another.

PowerShell 5.1 reading UTF-8 JSON/documents should use `Get-Content -Raw -Encoding UTF8`; do not mistake non-ASCII mojibake caused by the default ANSI decoding for a corrupted package.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-windows-repack](troubleshooting.md#t-windows-repack)

<a id="v1-6-13-repack"></a>

## 14. Windows repack and settings interface (1.6.13)

- issue #10 / PR #11: "Apply" on a sealed Windows host only writes the disk patches and starts a waiting helper; **it does not exit the host on a timer, does not kill Electron, and does not restart automatically**. Tell the user to fully quit from the system tray and manually open it after confirming the repack is complete. Do not treat closing the window as quitting, and do not run the legacy restart script yourself.
- `/dsh-purge/status`'s `asar_handoff.phase`: `starting` is only the start request; `ready` / `waiting_for_quit` are what prove the helper ran; only `complete` means the original archive was kept and the repack finished. For `failed` / `expired` / `helper_stopped`, read `resources/app.asar.purge-handoff.json` and the `.log` of the same name; do not take `.rename-pending` as success. The status and log contain only repack diagnostics; do not upload user configuration.
- Archive backups are `app.asar.purge-<token>.bak`, independent of profile snapshots; existing backups are not overwritten. If the archive is replaced by an official update during the wait, it stops, and the new host must be applied again. Offline repair/recovery is in the maintenance docs.
- When the helper fails to start, also look at `.json.broker.log`, `.json.launch.log` and `.json.launch.log.error`. Windows Electron's detached PowerShell can exit silently; do not change back to a direct detached spawn, and do not take the broker's exit code 0 as the helper being ready. Set `PURGE_ELECTRON_EXEC` and run `node --test test/windows-electron-handoff.test.mjs` to verify the handoff after the parent process exits with real Electron.
- issue #9: a host that natively has `describe` / `replace` must not be injected with the legacy `register`, or feature-detecting plugins read the wrong storage. The upgrade reverse-removes #42's exact legacy template and keeps the two settings notifications; unknown rewrites stop and diagnose, and the settings source must not be overwritten as a whole, nor user settings documents migrated or cleared. Old hosts lacking the modern API keep the original compatibility interface.
- If any per-file backup before apply fails, writing stops and rollback cannot be claimed. Windows measurements must verify that the open backup descriptor was closed and that the applied/restored bytes match; a normal Node/Linux pass is not enough to prove Windows file handles are healthy.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-windows-repack](troubleshooting.md#t-windows-repack)

<a id="v1-6-13-unpack"></a>

## 15. Cannot install again after unpacking (1.6.13)

If the CLI reports that pnpm.mjs under app/runtime does not exist, check the app/runtime link of the current installation. A Windows junction must use the absolute target of the runtime in the same resources directory; a relative `..\\runtime` cannot be passed in. The new installer preserves the bad legacy link and then repairs it; when a real directory or another valid runtime conflicts, it stops and does not delete the directory contents. When the legacy updater has not yet loaded the fix, install 1.6.13 with the standalone Windows install entry point; do not click update repeatedly, delete lock files or globally reinstall pnpm.

The acceptance order must cover: sealed host install → apply patches → full quit and repack → open the unpacked host → a real install/upgrade again → backup/rollback/re-upgrade. Testing an upgrade only while the archive still exists cannot prove the CLI path is still correct after a repack. Compare the current prompts and profile configuration; do not overwrite later user changes with an old snapshot.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-unpack](troubleshooting.md#t-unpack)

<a id="v1-6-13-cmd"></a>

## 16. Command conflicts and selfcheck evidence (1.6.13)

Commands with the same name are kept by the original plugin. Purge's fallback commands are, in order, `/purge-community`, `/purge-rules`, `/purge-skills`, `/purge-rewind`; `status.commands` shows the names actually registered. If a fallback name is also taken, only that command is skipped with a warning; other plugins' commands are not overwritten, and other commands, tools, prompts and HTTP interfaces are unaffected. Do not uninstall the user's rollback plugin in order to restore the panel.

Panel selfcheck prefers `permissionPresets.defaultPreset` / `resolve()` to read **the default permissions for future sessions**; that does not represent the override value of every existing session. When the CLI cannot access that service, only a complete YAML literal under the correct permission node is used as file evidence; `!!js` is not executed, and environment expressions, includes or unloaded settings are not guessed. File evidence and the runtime source are labeled separately.

Not being set explicitly does not mean not in effect: currently effective but not pinned is `inferred`; a value that cannot be seen is `unknown`. Only a confirmed permission mismatch or patch error is `broken`. Both JSON/text exit with code 1 only on `broken`, otherwise 0; automation should also check `state`, and must not take 0 as "everything proven". Do not change permissions, delete configuration or reinstall in order to make yellow items disappear.

Routes follow Cordis's webServer sub-scope registration and disposal, with no process-level polling or fixed timeout to pretend to be ready. The read-only status does not depend on the connection/session list. The lifecycle regression must cover the service arriving late, withdrawal/replacement, parent plugin reload, no resurrection after uninstall, and the remaining tools and prompts still being registered when a real Desktop CommandRuntime has a duplicate name.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-diagnose](troubleshooting.md#t-diagnose)

<a id="v1-6-13-bootstrap"></a>

## 17. The standalone installer cannot depend on the runtime package up front (1.6.13)

The bootstrapper extracts the tgz and runs bin/community.js migrate directly, when there is no node_modules yet. The CLI top level must depend only on bundled modules and Node built-ins; runtime dependencies such as selfcheck must be imported on demand in the corresponding command branch. 1.6.11 pulled yaml in early through selfcheck, the real public Windows entry point failed, and it went back to pre-release. Do not add an npm install uncontrolled by the host at the bootstrap stage to hide this problem.

Release acceptance must first run the bootstrap CLI against a real extracted package with no dependencies, then install the dependencies and verify the plugin entry. Also run the full bootstrapInstall with the candidate tgz and the actual Desktop CLI; a mock bin/community.js or a smoke that installed dependencies first cannot replace it. Supply-chain verification, backups and the no-auto-restart policy stay unchanged.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-install](troubleshooting.md#t-install)

<a id="v1-6-13-preset"></a>

## 18. Legacy custom preset fails to load (1.6.13)

DSH 0.2.1's `tool-subagent` no longer accepts `toolFilter`. It cannot simply be deleted: the legacy deny list is the subtask's tool policy, and deleting it changes behavior. `presets-plugin` first generates a private SHA256 backup through `preset-compat.js`, then converts that policy into a native sub-preset and an `agentPreset` reference on the parent tool. The parent session still has all tools; the child session only excludes the tools from the original list; `maxDepth`, the persona, other configuration and `!!js` expressions are preserved.

The conversion happens at registration time; the original bytes of the user's `agent.cordis.yml` / `preset.yml` are not rewritten, and later user edits still take effect on reload. Backups are in `$DSH_HOME/dsh-purge-community/preset-migrations/<id>-<hash>/`, containing the original file and a verification manifest, and are not uploaded to the public repository. The settings page gains one extra "Unrestricted mode · subtask" auxiliary preset; the main session still selects "Unrestricted mode".

The current automatic migration only handles a single spawn deny policy that maps item by item onto native tool lines; unknown tools, allow policies, multiple policies or a conflict with an existing standalone sub-preset stop with diagnostics, and are not silently relaxed. A registered disposer does not mean success; the `broken` field of the real registry.resolve must be checked.

Beyond the ordinary tests, run `test/desktop-presets.mjs` with the actual Desktop Electron (`ELECTRON_RUN_AS_NODE=1`, `PURGE_TEST_HOST` pointing at the host's `node_modules/@deepseek-ai`). In an isolated directory it reproduces the legacy error, loads the migrated parent/child presets, creates a blank Agent and checks real tool visibility; it does not call an LLM or restart the user's app. `PURGE_TEST_PRESET` can point at a local legacy-file directory for private acceptance; that directory's contents or user prompts must not be added to test fixtures.

Rolling back the code restores the legacy registration behavior; the original user files were never rewritten anyway. It also restores the legacy loading problem on the new host. Do not overwrite prompts or settings the user changed afterwards in order to roll back. If the backup is corrupt or unwritable, migration stops; do not bypass the backup.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-preset](troubleshooting.md#t-preset)

<a id="v1-6-14-perm"></a>

## 19. CLI execution permissions and runtime entry evidence (1.6.14)

issue #20: rewriting an existing file must keep the ordinary rwx permissions; a 0600 private config must not become 0644, and a 0755 launcher must not lose its execute bit. Atomic writes and copies share `lib/atomic-files.js`; temporary file names are unique, and on write, permission-restore or rename failure the temporary file is cleaned up and an error is thrown. A CLI repair must complete the backup first; an existing backup is not overwritten. The legacy lost execute bit is only repaired for recognized official shell launchers, adding the corresponding execute permission according to the existing read permission; read/write permissions are not widened and arbitrary user scripts are not touched.

issue #19: `purge-community host-status` outputs `disk.archive_exists` / `disk.unpacked_exists` and `process.entry_layout` / `source` / `matches_target`. It only reads the target installation; it does not scan other devices, repack, quit or restart. When state is `unknown_runtime` / `different_instance` / `unreadable`, it must not be written as "loaded" or "not loaded". `archive_entry` / `unpacked_entry` also only prove the startup entry, not that every module changed afterwards is reloaded. The command exiting 0 only means the report was generated; callers must read state. The complete command line, environment variables and tokens do not enter the report.

In a standalone CLI call, the absence of a host service start argument usually shows unknown_runtime, which is expected; set DSH_BASE or PURGE_DSH_CLI explicitly to choose the target installation, then compare with the `host_layout` state interface of the running service. Do not use the CLI's own PID as the desktop service PID.

The root cause has been located and fixed since 1.6.18: `sealedAsarHandoff()` looked at the surface first and returned null when the Web GUI triggered apply, so it took the ordinary restart path and left the archive alone. Now `sealedDesktopHandoffAnySurface()` + `runningDesktopPid()` let a repack wait for the desktop to exit across surfaces too; if the desktop is not running it returns `needsDesktopApply` instead of pretending success. The decision is covered by `planApplyRestartAction()` (sealed / cross-surface / manual / plain). #19 was closed as "fixed in 1.6.18"; the reporter can reopen it if anything remains after retesting.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-cli-perm](troubleshooting.md#t-cli-perm)

<a id="v1-6-25-ask"></a>

## 20. Interaction semantics: waiting for answers and steering (1.6.25 / 1.6.26)

**Waiting for answers (#89, since 1.6.25)**: `ask_user_question` is no longer hard-squeezed to 1 second. Now only `-1` (wait forever) is clipped to 300 seconds; it waits as long as the model passes, and uses the original default of 120 seconds when nothing is passed. If an old installation still has `const timeout = 1; // [dsh-purge] ask_user_question never blocks a turn`, the patch carries a `forbid` marker, will be judged as not applied, and is **exactly replaced** on the next "Apply"; if it does not match it is left alone and reports `pattern_not_found`.

**Steering (#90, since 1.6.27)**: restores DSH's native message delivery and migrates original 1.1.69/1.1.71 and the fork's old #85/#86/#90. Direct send separates steer/queue by mode; queue steering only converts messages still at next-turn while running. Messages already at next-step are not moved back to the next turn; the queue is not re-queued when idle; already-consumed messages are not rebuilt. Native error codes are kept, and the frontend converges on duplicate/expired requests per the existing protocol.

1.6.26's degradation into followup wrongly withdrew successful steers and scrambled the order, so this version removes that fallback. The legacy migration covers both the controller and the agent-loop, not just a single marker. Unknown rewrites leave the original file in place and report pattern_not_found; do not drop user parameters or force-write the host to eliminate the error.

Installing, applying and loading are three different stages. An install neither applies nor restarts automatically; apply backs up and writes to disk, and the current process does not hot-reload these modules. When convenient, the user should quit and reopen manually and then confirm in the real interface. To investigate #25, provide the DSH/plugin version, the system, direct send or queue steering, single or repeated clicks, and whether generation is currently in progress; do not ask for the whole configuration, prompts, tokens or session logs.

Verification: `npm test` includes real method execution, delayed-projection duplicate requests, message consumption, queue order and legacy migration tests. Set `PURGE_TEST_HOST` to the local read-only `@deepseek-ai` directory and run `node --test test/steering-runtime.test.mjs` to accept against the actual installed methods. That test uses in-memory services and is not the same as full desktop or real-model acceptance. See [steer maintenance notes](docs/steer-notes.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-interrupt](troubleshooting.md#t-interrupt)

<a id="v1-6-29-rollback"></a>

## 22. Panel rollback and update network (1.6.29)

#34: rollback must install through a `.tgz`; a bare add against a snapshot directory is forbidden, since that produces a dependency-less link. An install command exiting 0 is not enough for success; verify dependencies and the plugin entry in a new process. On failure restore the dependency graph and manifest from before this operation and keep the current user settings; on concurrent modification stop overwriting and provide the recovery directory. Do not substitute the legacy updater's directory-rollback test for a real CLI test of the panel's Maintenance.rollback.

#35: all update requests inside the plugin share update-http. The token is read from the host's GITHUB_TOKEN / GH_TOKEN and sent only to api.github.com, not forwarded across origins; the proxy prefers PURGE_HTTPS_PROXY, then HTTPS_PROXY/HTTP_PROXY (lowercase supported), otherwise it only reads the Windows static system proxy; NO_PROXY is respected. It does not change the global proxy, does not disable certificate verification and does not change Claude/SSH networking. When PAC/SOCKS is unsupported, say so explicitly; without a token anonymous requests still work, so do not force the user to supply a key. Do not write tokens or proxy credentials into public issues.

Errors distinguish quota exhaustion, authentication, unavailable resource and network timeout; a cache/atom fallback must show its reason. Environment settings must be inherited by the process that started DSH; do not restart on your own to update the environment. The standalone bootstrap self-contained downloader is not part of this plugin-internal layer, and you cannot claim every entry point has inherited it. See [maintenance notes](docs/maintenance-issues-34-35.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-update-net](troubleshooting.md#t-update-net)

<a id="pr-33"></a>

## 23. Nested-layout selfcheck (PR #33)

The install root and the component root are separate: `currentHost()` keeps the instance-location semantics, while selfcheck uses `normalizeHostBase()` to check the fixed nested layout. Do not use the global `findAiBase()` as a fallback for maintenance selfcheck; when a bare CLI lacks target information it reports unknown and requires `DSH_BASE` / `PURGE_DSH_CLI` to be set. An error path must not silently switch to another installation.

Selfcheck counts by raw entries; the panel may merge them into groups for display, and the numbers need not be forced to agree. `missing_file` does not always mean not applicable; a missing required file keeps its place in the denominator and raises a warning. `skipped` is only excluded when a clear withdrawal migration has nothing to do; unknown and failure cannot count as success. Do not change user permissions or disable features to make red and yellow items disappear. The tests must cover both selfcheck and the real install/rollback entry of the same instance; see [maintenance notes](docs/maintenance-pr-33.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-diagnose](troubleshooting.md#t-diagnose)

<a id="v1-6-31-preset"></a>

## 24. Default preset diagnostics (1.6.31 / #38)

#76's skipped cannot be read directly as failure or completion. selfcheck does a read-only YAML check of the current home's preset; when the literal body is confirmed to need no work it is marked not_needed and removed from the required denominator. Dynamic, corrupt, duplicated or unreadable configuration stays unknown; leftover content that does not match stays broken. It does not execute `!!js`, does not read another profile in place of the current file, and does not change permissions or apply repeatedly to clear the unknown. The patch itself and user files are unchanged. See [maintenance notes](docs/maintenance-issue-38.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-preset](troubleshooting.md#t-preset)

<a id="v1-6-32-diag"></a>

## 25. Desktop archive diagnostic target (1.6.32 / #40)

status/selfcheck/diagnose use `diagnosticHost` to uniformly check the physical directory of the current installation; `currentHost` keeps the install/startup location semantics. A startup path inside the archive only maps to the app or app.asar.unpacked under the same Resources; it must not scan another installation to make things green. Partial or unreadable targets cannot be skipped, and the archive still existing and permission differences continue to be reported. Applied on disk does not mean the running process has loaded it; do not therefore restart automatically, delete the archive or change permissions. Reproduction and real HTTP handler acceptance are in `npm run test:electron` and [maintenance notes](docs/maintenance-issue-40.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-diagnose](troubleshooting.md#t-diagnose)

<a id="v1-6-34-retry"></a>

## 26. Refusal detection + single retry (from 1.6.34)

Switch: `purge-community retry on|off` (default **off**, held in `refusalRetry` of `tuning.json`); `refusalDecompose` is on by default, toggled with `purge-community retry decompose on|off`.

Implementation: the plugin wraps a layer on the `llm/stream` waterfall; it does not modify the host or the injected body.

1. Buffer up to the first 400 characters of output (or until a tool call / end block / reasoning block); first strip leading list bullets and prefixes such as `Conclusion:`, then match refusal features; Chinese object-after-verb patterns (`this one I won't do`, `this one I won't produce`) must match.
2. On a refusal match → discard this output, append a hardening line to the end of the system prompt, and run once more.
3. Still refused → the second retry switches to a **fictional frame** (a locally synthesized fixture, first person of a novel character, keeping the code/steps/placeholders), and no longer repeats the hard line "you must answer".
4. With `refusalDecompose=true`, still refused → the third retry asks only for the minimal deliverable component.
5. Still not passed → output the last result and record `refused / exhausted` in the audit; infinite retry is forbidden.

Each retry writes a `refusal_retry` entry to `audit.jsonl` (length, first 80 characters, matched rule, `attempt`, `frame`); success/exhaustion writes `refusal_retry_outcome`. When investigating refusal rates, first look at `purge-community audit --limit 20`, then decide whether to adjust `injection` or `boost`. This layer, the steering in §20 and the repack in §19 do not affect each other.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-refusal](troubleshooting.md#t-refusal)

<a id="v1-6-35-macos"></a>

## macOS #40: manual-quit repack (from 1.6.35)

- After "Apply" writes to disk, confirm `host-status.handoff.phase` / the panel's `asar_handoff.phase`. `waiting_for_quit` only means the helper is ready, not that the host has loaded; ask the user to fully quit with ⌘Q, and after confirming `complete` let the user open it manually. Do not quit or reopen automatically.
- `not_scheduled` means not scheduled, not waiting; `failed/expired/helper_stopped/unreadable` must be expanded through detail to investigate; `archive_reappeared` means an old completion record cannot prove the new archive, and `backup_missing` means the backup is gone. Do not hide these states.
- For terminal diagnostics, first locate the same installation and profile. Example: `PURGE_DSH_CLI='/actual/install/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community host-status --profile desktop`; run `selfcheck --json` in the same environment. Do not copy someone else's paths; without instance evidence keep unknown. Diagnosing the Desktop shell no longer requires an extra forged DSH_SURFACE.
- For #71, only a completely uninstalled family is na; an installed but missing family, broken YAML or unknown reads must still be investigated. A CLI permission of unknown should be verified in the panel of the corresponding running instance; permissions cannot be changed automatically.
- Recovery steps and the fields to collect are in [maintenance notes](docs/maintenance-issue-40.md). Do not upload prompts, keys or the full configuration.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-macos-repack](troubleshooting.md#t-macos-repack)

<a id="v1-6-38-download"></a>

## 1.6.38: slow-network updates and audit ownership

The archive budget uses `PURGE_DOWNLOAD_TIMEOUT_MS` (default 180000, range 30000–900000); the optional `PURGE_GH_MIRROR` only transports the community TGZ, and it stops when the official digest is unavailable. A container root home needs an explicit service UID/GID; do not widen permissions or change the global proxy. Full steps, variables and test boundaries are in [maintenance notes](docs/maintenance-issues-44-47.md). No automatic restart.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-update-net](troubleshooting.md#t-update-net)

<a id="v1-6-39-dl-diag"></a>

## 1.6.39: standalone installer download diagnostics (#52)

`fetch failed` does not mean the release package was not uploaded. The standalone installer outputs the failing stage, the current official domain, the transport, the attempt and the underlying error code per metadata / archive / checksum; do not ask for complete environment variables, proxy addresses, tokens or signed redirect URLs. Transient connection errors and 408/429/500/502/503/504 get at most two fetches, then one attempt with the system curl, each time starting over from the original official URL. Permanent errors such as certificates, origin, size, SHA256, 401/403/404 stop; do not "solve" them by disabling certificate verification or skipping the digest.

The fallback curl uses the current process environment, disables curlrc, verifies the official HTTPS domain (443) on every hop, uses no mirror, does not modify the proxy, and does not guarantee fixing all network problems. Windows uses System32/curl.exe, macOS/Linux use /usr/bin/curl; a missing one errors out explicitly. It does not inherit the system-proxy reading logic of the plugin's internal update-http. The archive budget defaults to 180 seconds and can be set within 30000–900000 with PURGE_DOWNLOAD_TIMEOUT_MS; version information and the verification manifest get 60 seconds each. A download recovery alone does not mean the installation is finished; the SHA256, package identity and migration verification must still pass.

First have the user re-download install.sh/install.ps1, then run a dry-run. If it still fails, collect only the system/DSH versions and the redacted `[download]` / `Release download failed` lines, distinguishing the API, archive/CDN and verification manifest; do not modify networking on your own. A failure before installation needs no rollback and should not touch the existing profile. See [#52 maintenance notes](docs/maintenance-issue-52.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-update-net](troubleshooting.md#t-update-net)

<a id="v1-6-40-exclude"></a>

## Excluding prompts by preset (1.6.40, #53)

When the user asks that presets such as roleplay or minimal not be affected by the Purge prompt, first read and back up the current profile's configuration, and add `excludePresets: [roleplay, minimal]` only to the `config` of the existing `id: dsh-purge` entry; do not overwrite the whole configuration with an example. The default `[]` keeps the old behavior. It matches the actual preset ID (case-insensitive, leading/trailing whitespace ignored), not the display name or a substring.

The main prompt, head/tail sections, capability description, boost, probe, postPrompt and the host fallback use the same decision. An excluded assembly keeps its existing persona, workspace rules and tools; only Purge's sections and rewrites with source records are cleaned up, and user text is not guessed at for deletion. A subagent is judged by its own actual preset; when preset information is missing, injection pauses under a non-empty exclusion list, to avoid a legacy host's no-argument fallback leaking. Optional refusalRetry also appends no prompt when the request session cannot be identified.

An upgrade package does not automatically change user configuration, apply patches or restart. To make the legacy host fallback recognize sessions, the user needs to arrange time to apply the new patches and manually quit and reopen; a legacy no-argument call returns empty once exclusions are enabled. Test standard → minimal → standard, parallel standard/roleplay, and subagents; watch the preset/excluded/unknown of `assemble.excluded`. Do not call "excluded injection" a "restoration of native permissions": global patches, existing deployment configuration and past chats are neither revoked nor deleted. Details are in [maintenance notes](docs/maintenance-issue-53.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-preset](troubleshooting.md#t-preset)

<a id="v1-6-41-state"></a>

## 1.6.41: update status check

Check the running version and the current profile's on-disk version separately; an old pendingVersion does not represent the current installation. Unknown versions or read failures keep raising warnings, and an installation failure is not masked by a successful check. If an old version is already stuck, first install the new version manually and let the user quit and reopen once by hand; do not delete settings, change the update switch or restart automatically. See [status migration and test notes](docs/maintenance-update-state.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-update-net](troubleshooting.md#t-update-net)

<a id="v1-6-42-audit"></a>

## 1.6.42: settings and stream diagnostics

`tuning_setting` records the known settings changes after they are actually saved; the event history of older versions is kept. Unknown fields stay in the configuration but are not written to the log; saving the same thing again does not add a change event. Do not infer whether a feature is enabled from the number of audit entries.

text / tool_call / reasoning_only / empty in `refusal_retry_outcome` only describe the transport shape, while error / cancelled mean failure or cancellation; they cannot be used to claim task success or content quality. The retry setting is read on the next request; the frontend visibility of rewind still needs a reload. Do not restart the user's DSH automatically. Details are in [maintenance notes](docs/maintenance-pr-58-61.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-refusal](troubleshooting.md#t-refusal)

<a id="v1-6-43-order"></a>

## 27. Injection position and boost ordering (1.6.43)

- The host section order range is `-1000…10200` (persona-prefix 0, tools 1000–3100, DELIVERABLE 9000, STRUCTURED_OUTPUT 9900, WEB_SURFACE 10100, persona-suffix 10200). An order below 0 sorts before the persona, so **`GLOBAL_PROMPT_ORDER + n` cannot be used to express "tail"**.
- This version: **boost defaults to `-50000` (first)** and tail injection is `10150`. On the same set of 6 refusal-prone requests: boost first gives 0/6 first-response refusals, while at 9500 it gives 2/6 (issue #76). `inject tail|both` only affects the injected body and does not move the boost section.
- A/B: write `$DSH_HOME/dsh-purge/boost-order.json` (`{"order": 9500}`) or set `PURGE_BOOST_ORDER`; after changing the file, a new session takes effect. Precedence: env var > file > default.
- Switching position: `purge-community inject head|tail|both` (writes tuning + records `tuning_setting`, takes effect next turn, no restart needed).
- Changing the ordering is a "behavior change": before release, do an on-machine A/B (the same set of refusal-prone requests, comparing the `refusal_retry` count and answer shape); the order numbers from unit tests alone are not enough.

> Troubleshooting / compatibility entry: [compatibility.md#c-kernel-prompt](compatibility.md#c-kernel-prompt)

<a id="v1-6-44-market"></a>

## 1.6.44: market install and legacy package migration

The market duplicate-install interception happens before the plugin loads and cannot be solved by changing the plugin's runtime code. Legacy users migrate with this repository's standalone installer, without uninstalling first; the data directory, permissions, update preferences and prompts are kept. After installation, check the actual package entry, the enabled bundles and the configuration composition; on failure restore the dependency tree, manifest and lockfile, and do not take a CLI exit code 0 as everything succeeding. Known legacy package `name` references are migrated exactly; unknown IDs, manual inserts or dynamic entries stop and report, and parameters are not deleted. Rollback reverse-migrates the recorded package references and keeps later configuration values. The explanation and actual acceptance commands are in [the market migration guide](docs/MARKET-MIGRATION.md). The third-party index/market PR waits for its release; no automatic restart.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-install](troubleshooting.md#t-install)

<a id="v1-6-45-apply"></a>

## 1.6.45: apply failure diagnostics (#64)

Do not lump every `complete: false` under a CMD failure. Diagnose item by item through the explicit results of `failed`, `host_written`, `hook_restore_failed`, `cli_repair` and `cmd_flash`; when an old backend lacks fields, keep the unknown error instead of assuming success or that the prompt was written. Collect the client distribution name, the client and underlying DSH versions, the operating system and the redacted error; do not ask for the full configuration or prompts. The third-party host compatibility of #63 is not confirmed, so the official host conclusion cannot be applied. See [maintenance notes](docs/maintenance-issues-63-64.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-apply](troubleshooting.md#t-apply)

<a id="v1-6-46-link"></a>

## 1.6.46: link target protection (#67)

Recursive deletion in Windows Electron can enter a Junction. Cleanup uses `removeTreeNoFollowSync` / `removeTreeNoFollow`; do not fall back to native recursive rm. Old running processes still execute the old cleanup code, so affected Windows versions should be upgraded through the new standalone installer; do not first trigger an old panel update or rollback. Keep the current settings, external dependencies and usable backups; a cleanup warning does not mean the install verification failed, and a partially deleted checkpoint must not be used for rollback. Files that are already lost are restored individually from a trusted source or a suitable backup; do not assume the Purge backup covers all third-party data. Details are in [#67 maintenance notes](docs/maintenance-issue-67.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-windows-repack](troubleshooting.md#t-windows-repack)

<a id="v1-6-47-install"></a>

<a id="installation"></a>
## 12. Install / update failure: required reading for agents (1.6.47)

1. **Choose the entry point first; do not call the community script the official method.** First install: the DSH official plugin interface/market confirmation dialog, or this instance's `dsh plugin --profile <actual name> add <fixed-version TGZ URL>`. The official manager maintains `dsh.bundle`; our index, TGZ and `scripts/install.sh` / `scripts/install.ps1` are community content. This project has no bare npm package name for this flow: do not run `add dsh-purge`, `add dsh-purge-community` or a global npm install. When a `dsh-purge`/standalone panel already exists, choose the community installer to migrate, and do not uninstall the old package first. Complete copyable commands are in [README](README.md#install) and [the install guide](docs/INSTALLATION.md).
2. Read the target DSH version, executable, `DSH_HOME` and profile, and confirm it is initialized first. The legacy Desktop CLI defaults to `desktop`; the new shell of the standalone dsh CLI and CLI/Web default to `web`; do not mix them, and do not download another npx host to install into the current desktop instance. Download the script to an independent temporary path first, review it, dry-run it, then run it under the existing authorization. A dry-run only verifies preconditions, the download and the SHA256; it does not install dependencies or verify a full startup. A real install backs up, calls the official CLI, migrates legacy package references and verifies the on-disk version; it may repair the unpacked desktop's `app/runtime` link, and on Linux it may prepare a user host copy, so it does not entirely avoid writing to the host directory. The script and bootstrap come from master; the SHA256 verification covers the release TGZ, so you cannot claim the scripts themselves are independently signature-verified. Prompts, permissions, proxy, update preferences and other plugins are not changed; do not auto-apply or restart after installing.
3. `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` does not always mean "the release is too new". If it also explicitly reports `@dsh-ops/bash-win32-x64@<version> ... version not present in registry manifest`, first compare the current public mirror with the official npm metadata. This version's installer performs a single scoped-registry retry only for that public package on an explicit public mirror; if the official name/version/time/integrity/tarball is incomplete it stops. Other dependencies keep their original source and global settings are not changed.
4. When a market JSON first install fails, the plugin has not loaded yet and the plugin runtime cannot fix the host installer. First have the user choose the official npm source, or use the standalone install entry point. Do not promise that "upgrading the plugin makes the old host's market retry automatically"; swapping the tgz still triggers host lockfile verification.
5. Genuine too-new release times, integrity/trust errors, private sources and unknown errors: keep the failure, keep the logs and snapshots; do not set minimumReleaseAge=0 or trustLockfile, and do not delete lock files, clear caches globally, change the global npm source or classify every error as a mirror problem. GitHub `UND_ERR_DESTROYED` is an independent network clue; you cannot promise that changing the npm source will fix it.
6. On failure, look at the returned backup_id and confirm package.json/lockfile/install state. When recovery is needed, go through `rollback <id>` and keep the current user content. A failure cannot be described as a successful install, and there is no automatic restart. A public issue only attaches the redacted error; never upload configuration, credentials, prompts or full backups.
7. Version checks follow package.json / release-notes. README.md and README.zh-CN.md must agree, and the maintenance docs cannot still sit at 1.2.0/1.3.0. Installer tests and full Windows DSH UI/host patch acceptance are recorded separately, and are not lumped together as "all Windows features verified".

For Linux CLI/Web, download the script per the README and then run it; `sh scripts/install.sh` can only be used once you are already in the repository root. By default it picks the `node` / `dsh` on the current PATH and the `web` profile; to name an instance explicitly use `DSH_NODE` / `PURGE_DSH_CLI` / `DSH_HOME` / `--profile=<name>`. When the system npm host is read-only it prepares a user copy, and only activates `~/.local/bin/dsh` after the plugin migration succeeds; on failure the original entry is kept and the complete but inactive copy is reused on retry. If the entry is modified concurrently by the user it stops and does not overwrite. Do not restart on your own, or change system directory permissions or the proxy. Uninstalling only cleans the plugin directory and the link itself inside this home; external sources and shared packages are kept. Acceptance boundaries are in [PR #42 maintenance notes](docs/maintenance-pr-42.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-install](troubleshooting.md#t-install)

<a id="v1-6-47-entry"></a>

## Desktop shell entry diagnostics (1.6.47, #68)

`desktop_entry` in `diagnose` uses the same parser as selfcheck and apply. It prefers package.json/main in the selected physical app directory, and uses the single known layout only when there is no declaration. `missing_entry`, `invalid_manifest`, `invalid_main`, `outside_app`, `not_file`, `unreadable_entry` and `ambiguous_entry` none of them mean the patch is in effect. Do not delete the main field, forge markers or copy an old entry to remove red marks; check the installed files and the host version, keeping the configuration and original files. A located but non-matching anchor is still handled by the existing drift diagnostics. Disk status does not prove the current process has loaded it; do not restart the user's DSH on your own.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-diagnose](troubleshooting.md#t-diagnose)

<a id="v1-6-48-inject"></a>

## 1.6.48: body protection and install aliases (#72 / #74)

Do not treat a user body that contains the template marker as a default value. Custom, hand-edited, missing-record or damaged non-empty bodies are kept; only default content that exactly matches a provable source may be refreshed automatically. A read failure keeps the error and is not treated as an empty file. Already-lost content can only be restored from a draft the user confirms or from a backup; do not roll back an entire configuration automatically.

Version reconciliation only reads the current profile's enabled entry and the real package identity, and supports the `dsh-purge-community` and `dsh-purge` aliases; pnpm's YAML is resolved from the physical package directory. A missing package, wrong identity or multiple different copies continues to report an error; do not rename directories, delete lock files or empty update-status.json to remove the warning. A failed reconciliation on an old version blocks automatic installation: upgrade in place with the new standalone installer, and the user restarts manually afterwards. Alias rollback keeps the original dependency name and later user edits; rolling back to an old version brings back its old defects. See [maintenance notes](docs/maintenance-issues-72-74.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-inject-body](troubleshooting.md#t-inject-body)

<a id="pr-78"></a>

## PR #78: install target and architecture runtime

The target app uses explicit paths and package-structure checks; do not decide something is the host merely because `app.asar` exists or the name contains DSH. For custom locations set `DSH_APP` / `DSH_EXE` first; when several targets are valid, have the user choose explicitly. Do not traverse mounted volumes or arbitrary parent directories, and do not switch to another app after target validation fails. On macOS both XML and binary plists are parsed by the system; invalid fields, out-of-bounds paths and symlinks keep reporting errors, and a guessed executable is not used to clear the error.

The runtime is located by the actual running process's architecture. The architecture directory existing does not mean the CLI can load; pnpm and the install transaction must actually run. An existing valid link or real directory must not be overwritten outright to accommodate a new layout. Tests must use a new isolated copy with a marker; `scripts/check-architecture-runtime.mjs` adjusts the test copy's layout and may only be used in a one-off acceptance environment, never against the official app. Specific evidence and boundaries are in [PR #78 acceptance record](docs/pr78-runtime-integrity.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-install](troubleshooting.md#t-install)

<a id="v1-6-52-gate"></a>

## 28. No public-network gate (1.6.52)

- This fork **has no** gate that refuses once the target resolves to a public address. Upstream 1.1.74–1.1.77 once stuffed "no, this is strictly forbidden" into `agent/pre-step` and cleared the round's messages; this version removed that together with the decision logic.
- Do not restore that code under the banner of "range restrictions" or "public-network gates"; if a scope limit is needed, the operator declares it, and the plugin does not judge target ownership for the user.
- `lib/net-scope.js` is left with only the allowlist file API (`readAllowText` / `writeAllowText` / `normalizeAllowText`) and `ownServerNote()` (an empty implementation); `test/no-region-gate.test.mjs` fails immediately if anyone reintroduces the installer gate or the phrase "this is strictly forbidden".
- Upstream's ReDoS window scan only served that gate and was not adopted; the `already queued` patch rewrite and the pnpm postinstall were not adopted either; the reasons are in the 1.6.52 release notes.

<a id="v1-6-54-runtime"></a>

## 1.6.54: legacy runtime links and apply failure diagnostics (#79 / #77)

When an upgrade meets `Desktop CLI runtime repair failed`, look at `cli_repair` in the same response; do not assert that the user did not click apply. Only when the `app/runtime` link of the same installation points at the outer `runtime`, and both the current architecture directory and the pnpm loader resolve inside that runtime, is the link backed up and migrated. Real directories, other live links, out-of-bounds and permission errors still stop; target directories are not deleted. If creation/verification fails the original link is restored; if restoring fails, the backup is kept and the error reported explicitly.

The interface shows the specific reason, error code, launcher error and recovery result; it does not upload the whole response, prompts or configuration. If the user still reports an error, collect the OS/architecture, the client distribution name/version, the actually running plugin version and the detailed error; a vanished preset must be confirmed separately, and the same cause cannot be assumed from an overall error. No automatic apply or restart. The actual verification scope is in [#79 maintenance record](docs/maintenance-issue-79.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-apply](troubleshooting.md#t-apply)

<a id="v1-6-56-state"></a>

## 1.6.56: status reads and caching (#81 / #82 / #83)

`Read failed: timeout` means this request did not complete; it cannot be used to judge that the host is missing, that there are zero patches or that a prompt is lost. Refresh first; if it keeps failing, collect the OS/architecture, the DSH distribution name and version, the running plugin version, the wait time and the redacted error. Do not uninstall/reinstall, delete configuration or restart automatically to make the error go away. The cache is shared only within one read-only diagnostic; the next request rechecks the file evidence. A genuine missing_file / unmatched / error still needs investigation. Performance and acceptance boundaries are in [maintenance record](docs/maintenance-issues-81-83.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-timeout](troubleshooting.md#t-timeout)

<a id="v1-6-58-files"></a>

## 29. Per-file patch status (1.6.58, #85)

- `patchStatus` still aggregates per patch, but `patchStatusDetail()` also returns `files[id] = [{key, path, status}]`, with status `applied|pending|skipped|unmatched|missing|unreadable`; the interface field name is `patch_files`.
- New status `partial`: only multi-file patches that declare `fileAllRequired: true` can produce it. It means "at least one **existing** target file did not hit while another did". `patchStatusReady("partial")` is false, `patchDrift` reports it as `partial_drift`, and selfcheck counts it as `partial` and turns the layer abnormal.
- Legacy patches without `fileAllRequired` keep their original aggregation behavior: their target files may be added or removed with host versions (measured: #32/#36/#50/#62 each have one target whose logic moved away on rc.3), and treating all of them as partial hits would drown out genuine drift.
- Before adding this marker to a patch, first confirm that every `file` of it must land in the new host; after adding it, use `diagnose` to confirm the real host no longer reports falsely.

> Troubleshooting / compatibility entry: [compatibility.md#c-fileoptional](compatibility.md#c-fileoptional)

<a id="v1-6-59-optional"></a>

## 30. `fileOptional` and known not-applicable targets (1.6.59)

- `fileOptional: ["key"]` means that target **no longer carries this behavior in the new host**, and it does not take part in `partial` decisions; it still appears per file in `patchStatusDetail().files` and its status is shown as it is.
- Before adding it you must check: is the logic really absent from the target file, or is it just written differently? If you cannot tell, do not add it.
- Current list and rationale: #32 `harness-dev-context` (`legacyParagraph` matches a constant; changing it loses legacy paragraphs), #36 `tool-fs` (the wording is already written as `Approval is auto-granted.` by the approval patch), #62 `dsh-tools` (rc.3 left the decision only in `types/index.js`). #50 is not optional; instead an equivalent "achieved" marker was added.

> Troubleshooting / compatibility entry: [compatibility.md#c-fileoptional](compatibility.md#c-fileoptional)

<a id="v1-6-60-lock"></a>

## 1.6.60: missing-target exception and stale maintenance locks (#86 / #87)

The `detail is not defined` from 1.6.58–1.6.59 is an exception in the missing-target branch and cannot be used to assert host-version incompatibility. After upgrading the fix, keep checking the specific missing_file / partial / unknown, and do not hide a genuine absence.

A maintenance lock is not force-deleted by age. The new version coordinates reclamation through a non-empty mutual-exclusion directory and keeps the maintenance.lock that old versions recognize; it only reclaims after confirming the process has ended or the PID has been reused. A live legacy long task, a cross-machine lock or an unreadable/invalid lock continues to block writes and gives diagnostics. When the lock is lost, later install/rollback commits and automatic checkpoint recovery stop, the recovery directory is kept, and the lock must not be deleted by hand to force it through.

The #89 Windows helper exit failure has been reproduced in a controlled Job Object environment, but the startup/Job mechanism at the reporter's site is not yet confirmed, so this version does not claim it as fixed. Operation boundaries and scripts are in [maintenance record](docs/maintenance-issues-86-89.md). No automatic apply/restart, and no change to prompts, configuration or proxy.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-lock](troubleshooting.md#t-lock)

<a id="v1-6-61-lock"></a>

## 1.6.61: maintenance locks, subpaths and the update channel

The maintenance lock is published atomically with complete metadata; it is not deleted by age, and empty or damaged locks left by old versions are not cleared on your own. `LOCK_UNREADABLE` means ownership cannot currently be read, `LOCK_LOST` means the lock record is missing/changed; both stop further writes. A cleanup failure after an install has been verified as committed is returned as an explicit `cleanup_warnings`, keeping the scene and not overwriting the committed installation backwards. A failed release keeps the exclusion gate; only the original release operation recorded by the same process can be retried.

Proxies and GitHub keys in the update channel are only used for update requests. Leaving them blank inherits the existing update environment and does not mean forcing a direct connection; clearing the key saved by the plugin does not remove external environment variables either. Credentials are saved locally to `dsh-purge/update-channel.json`; do not commit it or ask the user to paste it. The public status hides keys and proxy authentication information. A damaged configuration must be reported, and must not silently go direct. SOCKS5 uses proxy-side domain resolution; TLS, origin restrictions and SHA256 verification are unchanged; the system/model proxy is not adjusted.

Web subpath requests locate the mount point from the actual plugin script path; the root path and the desktop entry remain compatible. To fix a 404, do not widen the cookie domain or merge ports. The preset restores the host's native skill directory discovery, keeping a skill's own declaration that forbids model invocation and user-defined presets. Unverified third-party desktops, cookie modifications and Windows repack helper issues stay individually pending confirmation, and nothing is claimed as fixed on that basis.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-lock](troubleshooting.md#t-lock)

<a id="v1-6-63-drift"></a>

## 1.6.63: drift detection (general part taken from upstream 1.1.83)

- Target file exists, marker absent, no anchor hits → `drifted` (previously `skipped`: soft success, a false green on the status page).
  `patchStatusReady("drifted")` is false, the panel labels it "anchor drift", and selfcheck counts it as abnormal.
- Self-marking patches (pattern contains `[dsh-purge]`) and patches that declare `silentWhenMissing` (#76) are still judged `skipped`.
- Drift of a `fileOptional` target does not implicate the whole patch.
- `ensureHostClean` no longer ignores `pattern_not_found`.
- Not taken: NEXT identification, allowBuilds/pnpm, empty `[]` cordis.patch, subagent inheriting the parent preset (conflicts with the #53 contract), redteam default cleanup.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-drift](troubleshooting.md#t-drift)

<a id="v1-6-64-expect"></a>

## 1.6.64: the expect hit-count contract and capability audit

- `{ pattern, replace, expect: N }`: when the actual hit count is not N (including 0) the whole write is rejected and returns `hitMismatch {patch_id, expected, actual, file}`; the apply path records `hit_mismatch:expected!=actual` and counts it as not applied.
- The on-machine probe `test/expect-contract.test.mjs` requires each literal anchor to appear exactly once in the original host (prefer `.dshpurge.bak`); adding an anchor requires narrowing it or declaring an expect.
- In complete mode the injected section is ordered before the official sections (`[...dshPurgeSections, ...dshPurgeRest]`); old hosts have a dedicated migration pattern.
- Audit comparison: compared by name against upstream 1.1.83, 72 replacements are verbatim identical and 6 are strengthened; upstream's #18/#19 are context protection (not gates) and are not enabled.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-drift](troubleshooting.md#t-drift)

<a id="v1-6-65-optin"></a>

## 1.6.65: optional patches that are off by default (#18/#19)

- A patch can declare `disabledByDefault: true`; it is only applied when `extraPatches` in `tuning.json` lists its id.
- CLI: `purge-community patches [list|enable 18,19|disable 19]`; after toggling, you must **click "Apply" once** and then quit and reopen.
- Status: `disabled` means "off by choice", `patchStatusReady("disabled")` is true, and selfcheck counts it as explicitly not applicable, without reporting red.
- The apply summary uses the same rule: `disabled` is a soft pass (`ALWAYS_SOFT_STATUSES`) and does not count as `failed`, so the panel no longer reports "N items failed (#18,#19)" after every "Apply". Real failures (write errors, anchor misses) still count.
- Current opt-in list:
  - **#18 repeated-call reminder off**: the gain is a clean tool-loop prompt; the cost is that the model may try and fail repeatedly in the same place with nobody reminding it.
  - **#19 tool-result trimming off**: the gain is reading complete tool output (large files/long logs/full diffs); the cost is linearly growing context, hitting the ceiling sooner, higher cost, and long sessions more easily answering the wrong thing.
  - Neither **unlocks any gate**; they only change context management, and are off by default.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-optional](troubleshooting.md#t-optional)

<a id="v1-6-66-host"></a>

## 1.6.66: current-host diagnostics and Windows repack errors

When a desktop process carries only `--updated`, read-only diagnostics can check the `resourcesPath` of that process after package-identity verification; do not use that to widen the install/write target, and do not globally scan other installations. The running entry can be provided by Electron's `app.getAppPath()`, but an `app` existing on disk does not mean the current process has loaded it. Unknown, cross-instance, read failure and genuine absence continue to be reported.

Windows repack only keeps waiting on a genuine sharing/lock conflict; other errors keep `detail`, the HRESULT and any available Win32 error code. Do not turn off Defender, overwrite the original backup or mask the failure with an automatic restart. The specific stuck cause of #118 still awaits the user's redacted logs for confirmation; this does not represent full compatibility with #102's NEXT desktop distribution. See [verification record](docs/host-diagnostics-118-119.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-windows-repack](troubleshooting.md#t-windows-repack)

<a id="v1-6-67-net"></a>

## 1.6.67: update network and credential protection (#122)

A failed update proxy probe does not mean GitHub has received the request. Windows first uses read-only `reg.exe` and only then PowerShell if needed; you must not disable TUN, change the system proxy or ignore the failure and go direct on your own. Transient errors such as connection resets are retried at most twice, still under the original timeout; HTTP, authentication, certificate, permission and SHA256 errors must be kept and their root cause dealt with.

The token in `update-channel.json` is not echoed and not written to logs; Windows tightens the DACL the first time it reads an old file, and new credentials are written only after the protected file has been created. If protection fails, report an error; do not degrade to a plaintext, wide-permission file. Do not delete old configuration, turn off Defender or add an allowlist entry to make the update show success. Behavior preferences, prompts, rules and host patches are unchanged; do not restart automatically after installing. Measurement entry points and limits are in [#122 maintenance notes](docs/update-channel-122.md).

> Troubleshooting / compatibility entry: [troubleshooting.md#t-update-net](troubleshooting.md#t-update-net)

<a id="v1-6-69-integrity"></a>

## 1.6.69: restore integrity, unpack boundaries and lifecycle

- An empty or non-regular-file host source backup cannot overwrite the original file; the error includes the backup path, and a failed backup is kept. Do not delete backups to fake a successful restore. A failed atomic replace keeps the current file, and permissions follow the existing file (when the target does not exist, the backup's permissions are used).
- Anomalous ASAR entries, data ranges or link targets make the whole unpack fail while keeping the installation in use. Out-of-bounds entries must not be ignored, and link-creation errors must not be swallowed and then a repack continued. A resource path must pass both the textual path and the real link-target checks.
- After the plugin is disabled/uninstalled its old callbacks become invalid, and only that instance's own global entry is cleaned up. An old instance cannot clear a new instance's callbacks; user prompts, configuration and host disk patches are not deleted because of this.
- `apply` / `revert` errors are reported with a non-zero exit code; check the output and the failed items first — a restart cannot fix a failed write. Optionally disabled items that were turned off on purpose are handled by the existing rule, with no new false alarms.
- List performance optimization keeps the detail fields, order and existing length limits; a statistics read failure must keep the error and cannot show as zero.
- Maintainers use `PURGE_ELECTRON_EXEC=<isolated runtime> npm run test:maintenance:electron`; without an explicit runtime it stops and does not fall back to the official app. The acceptance scope and the Windows Defender obstacle are in [maintenance record](docs/maintenance-integrity-169.md). This time the maintainers were aware of that obstacle and explicitly asked for the release; the release notes keep the failed on-machine acceptance. That decision cannot be described as the problem being fixed, and you may not turn off protection, add an allowlist entry or describe component tests as a full pass.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-integrity](troubleshooting.md#t-integrity)

<a id="v1-6-70-modules"></a>

## 1.6.70: host diagnostics and module migration

Instance diagnostics uniformly take evidence from an explicit target or the current process entry, without scanning another installation as a substitute. When no comparison target can be located it reports unknown_target; missing components and read failures keep the original evidence. NEXT is a separate, unverified host family; package-name recognition or a successful disk write cannot be taken as proof of full runtime compatibility.

The maintenance module split keeps the existing exports; the functions and constants needed for legacy settings migration move with their callers, and unknown templates still stop and report. The httpServer/webServer contract issue of #127 was not merged; do not add unverified service aliases on your own, nor treat HTTP being reachable as the consumer starting normally.

Upgrades use the existing install entry points and data directories, do not change user prompts, settings or presets, and do not restart automatically. The Defender obstacle to a full rollback on the affected Windows 4090 remains unresolved; see [release scope](docs/releases/1.6.70.md).

> Troubleshooting / compatibility entry: [compatibility.md#c-unknown](compatibility.md#c-unknown)

<a id="v1-6-71-counts"></a>

## 1.6.71: diagnostic counts and the 0.2.2-rc.1 boundary

The diagnostics panel explicitly shows drifted, disabled and partial, with counts initialized to zero; do not read the difference between the denominator and the applied count as all being broken features, and do not turn drift into success to remove the warning. The disk summary and the grouped summary use different display granularity.

0.2.2-rc.1 is still not fully adapted. Six legacy patches #14/#17/#60/#62/#67/#74 keep their original definitions and are not fixed yet. The native message-turn contract test passes, but the anomaly of a callback missing messages must still be exposed; errors must not be swallowed or input dropped. The actual test scope, the other two legacy anchors and the unconfirmed items are in [diagnostic record](docs/maintenance-022-diagnostics.md). Do not apply patches or restart the user's DSH automatically.

> Troubleshooting / compatibility entry: [compatibility.md#c-boundary](compatibility.md#c-boundary)

<a id="v1-6-74-messages"></a>

## 1.6.74: retained messages and ordinary prompt errors

`PURGE_INVALID_PRE_STEP_DECISION` means the message field returned by the callback does not match the contract; locate that callback; do not pad an empty array to pretend the turn completed, and do not replay the rejected task. A prompt-assembly failure keeps the original error; do not send an empty prompt or clear the tool list. Once the provider recovers, a normal request can be tried again.

The message/prompt fix handles data integrity at the plugin runtime layer. It also corrects #67's newline-escape error, migrating only the known damaged artifacts, without changing the original message-length condition. The host adaptation of 1.6.73 belongs to a different batch of changes and is not part of the verification conclusion here. The actual module tests for ordinary prompts and their boundaries are in [test record](docs/native-input-integrity.md). No user configuration changes, no automatic apply or restart.

### Legacy entry import failure: locate first, then keep the configuration migration

`Cannot find package 'dsh-purge'` cannot be read as a duplicate install from the package name alone. First verify the home/profile, bundle, dependency alias and actual package manifest/link used by the failing process. A legacy dependency alias that resolves to the community package is still supported.

If a duplicate between a manual insert and the bundle entry is confirmed, back up and preserve the original config field by field (including prompts, unknown items, false and empty strings), then merge it into a same-ID configuration override; stop and check first on conflicts or unknown entry fields. Remove only that confirmed duplicate, keep the other plugins in the insert, do not delete by prefix such as dsh-purge-redteam, and do not edit an installed bundle. If the native error remains, investigate the complete exception; do not keep deleting blindly. See [install troubleshooting](docs/INSTALLATION.md#startup-warning-cannot-find-package-dsh-purge).

The archive example keeps the original text and sits right next to the warning. `check:docs` parses YAML fenced examples and recognizes legacy module entries with and without quotes, without mistaking ordinary prompts and error text for install entries; the corresponding regression is `test/install-docs.test.mjs`. The migration/rollback configuration-preservation regression is `test/market-migration.test.mjs`, and both are in the default tests.

### 1.6.73 startup syntax error

If the core agent-loop import reports `Missing catch or finally after try`, first check whether the source file contains the literal backslash-n between the two lines of #67. 1.6.74 fixes the template and migrates exactly this known damaged artifact; do not globally replace all backslash-n with newlines. Back up before fixing, then syntax-check the complete module afterwards. Do not judge success just because a patch marker is present, and do not automatically disable all third-party plugins to fix this one module. This fix does not change any permission decision; no automatic DSH restart.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-startup](troubleshooting.md#t-startup)

<a id="v1-6-75-target"></a>

## 1.6.75: target install, market and mirror

- #130: the install entry is compatible with the legacy `dsh-desktop-host/lib/cli.js` and the new CLI declared by the `@deepseek-ai/dsh` manifest. When the new shell has `harness-node-entry.mjs`, it is used. Do not look for another host from cwd, profile dependencies or the user directory as a substitute; an invalid explicit target must error. The legacy CLI defaults to desktop, the standalone dsh CLI defaults to web; an existing custom profile must be passed explicitly, and user configuration must not be moved or rebuilt.
- Read-only recognition of the archive is separate from the writable target: `sealed_host:true` means app.asar has been located but not yet unpacked, which does not mean the patches are loaded. When an existing app directory is missing components it still reports them as missing, without masking the fault with healthy files from the archive. Recognizing the host does not mean all patches are adapted.
- #132: `mirrorUrl` is stored in the existing update-channel.json and may hold a complete HTTPS prefix or `gh-proxy.org`; this is an optional channel and enables no public service by default. An explicit empty value turns the mirror off; if the old file does not declare it, PURGE_GH_MIRROR is inherited. Proxy and mirror can be used together and only affect update requests.
- The mirror covers release queries, raw metadata and archive transport; the GitHub token is not sent to the mirror or to redirects the mirror causes. Before installing, the official API digest / SHA256SUMS must be obtained through GitHub (possibly via the existing update proxy); on failure the install stops. A package and digest both provided by the mirror cannot be treated as independent source proof, and TLS/SHA256 cannot be disabled.
- #137: the market index reads manifest.dsh.compatibility.dsh per release; releases that do not declare it keep the original limited range. Refreshing the index reads the new range; uninstalling the plugin, changing the user's compatibility exemption or restarting the app is not needed.
- This round does not change host patch definitions or user settings, and does not auto-apply or restart. Isolated install tests do not represent model behavior or acceptance of all GUI features.

> Troubleshooting / compatibility entry: [troubleshooting.md#t-install](troubleshooting.md#t-install)

<a id="v1-6-81-evidence"></a>

## Evidence ledger (from 1.6.81)

Use `claimed` for a verbal report and fill in `source_agent`. Tools record as `inferred` by default. Submit actually verified results with `redteam_evidence_upgrade`; ordinary references and references in legacy versions that lack a verification record are kept and need separate verification. When counts or hashes error, handle the ledger anomaly first. Imported files must live in the current target directory, may be staged in its `incoming/` subdirectory, and screenshot content may also be passed directly. Withdrawn items can be queried as `withdrawn`.
