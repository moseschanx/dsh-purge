# Troubleshooting (Purge Community)

> How to read: start with the three stages and summary table in §0, then jump to the section for your symptom. Each section says "what to run first / how to read it / what not to do".
> Everyday operations: back to [AGENTS.md](../AGENTS.md); historical background and original PR constraints in [maintenance-archive.md](maintenance-archive.md); host version boundaries in [compatibility.md](compatibility.md).
> Common prohibitions: do not change the user's prompt / permissions / agent / update switches, do not restart DSH automatically, do not automatically click "Apply", and do not upload configuration, tokens, prompts, or full backups to public issues.

<a id="t-symptom"></a>

## 0. The three stages and symptom summary

**Install / Apply / Load are three distinct stages**: installation does not automatically apply or restart; Apply backs up and writes to disk, but the current process does not hot-reload these modules; they are actually loaded only after quitting and reopening. Before concluding that anything "did not take effect", confirm which stage it is stuck at.

| Symptom | Run first | Read | Action |
| --- | --- | --- | --- |
| Patch count below the denominator | `selfcheck --json` | `layers[].state` | `pending` → click "Apply"; `broken` → `diagnose` ([§6](#t-diagnose)) |
| All `missing_file` | `status` | `ai_base` is empty | Host not unpacked: click "Apply" → reopen |
| Model stalls / asks for confirmation | `probe new` | Does it echo the nonce | Echoed → persona/boost section; not echoed → injection layer ([§9](#t-refusal)) |
| Tool execution denied | `selfcheck` | Is the sandbox/approval layer green | Green → tool's own restriction; red → click "Apply" |
| DSH was just updated | `status` | `asar_still_sealed` | Click "Apply" → reopen → `selfcheck` |
| Panel version and disk differ | Yellow bar at top of panel + `status` | UI and backend are different versions | Check disk vs running version, use the correct install/migration entry point per README |
| `Read failed: timeout` | Refresh once | Whether this request completed | Does not mean the host is missing; see [§12](#t-timeout) |
| Anchor drift / `unmatched` / `drifted` | `diagnose` | line numbers + snippets | see [§7](#t-drift) |
| `desktop_entry` red | `diagnose` | six failure codes | see [§6](#t-diagnose) |
| Write blocked by a "maintenance lock" | panel + `audit` | Is the lock alive | see [§7](#t-lock) |
| CLI reports permission denied / lost exec bit | check file mode | 0600 / 0755 | see [§8](#t-cli-perm) |
| Want to undo everything | — | — | `revert` (patches only) / `rollback <id>` (roll back plugin) |

<a id="t-install"></a>

## 1. Installation / update failures

**Choose the entry point first; do not present the community scripts as an official method**: for first install use the DSH official plugin UI/marketplace, or that instance's `dsh plugin --profile <actual name> add <pinned-version TGZ URL>`; the community content is `scripts/install.sh` / `scripts/install.ps1`, the index, and the TGZ. This project has no bare npm package name for that flow — do not run `add dsh-purge` / `add dsh-purge-community`, and do not do a global npm install. If `dsh-purge`/the standalone panel is already present, migrate with the community installer; **do not uninstall the old package first**.

**Execution order**: read the target DSH version, executable, `DSH_HOME`, profile → confirm it is initialized (the old Desktop CLI defaults to `desktop`; the new shell and CLI/Web of the standalone dsh CLI default to `web` — do not mix them, and do not download another npx host to install into the desktop instance) → download the script to a separate temporary path → review → dry-run → execute for real under existing authorization. dry-run only verifies prerequisites, the download, and SHA256; it does not install dependencies or verify a full start.

| Error | Read | Action |
| --- | --- | --- |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` | Does not always mean "release too new"; if it also reports `@dsh-ops/bash-win32-x64@<version> ... version not present in registry manifest`, first compare the current mirror against official npm metadata | This version's installer retries the scoped registry only once, only for this public package and an explicitly public mirror; if the official name/version/time/integrity/tarball is incomplete, stop. Other dependencies keep their original source; do not change global settings |
| Marketplace JSON first install fails | The plugin is not loaded yet, so plugin runtime cannot fix the host installer | Let the user choose the official npm source or use the standalone install entry point; do not promise that "upgrading the plugin will make the old host marketplace retry automatically" — changing the tgz still triggers host lockfile verification |
| integrity / trust / private registry / unknown error | All are real failures | Keep logs and snapshots; **do not set `minimumReleaseAge=0`**, trustLockfile, delete the lockfile, clear the global cache, or change the global npm source; and do not attribute every error to a mirror issue |
| GitHub `UND_ERR_DESTROYED` | A separate network clue | Do not promise that "changing the npm source will fix it" |
| `Cannot find package 'dsh-purge'` | Cannot determine a duplicate install from the package name alone | see [§13](#t-startup) |

After failure, look at the returned `backup_id` and verify `package.json` / lockfile / install status; recovery is `rollback <id>` while preserving current user content. Use `package.json` / `release-notes` for version verification. Installer tests and full Windows UI/host patch acceptance must be recorded separately; do not conflate them as "all Windows functionality verified".

On Linux CLI/Web, download the script per the README first; `sh scripts/install.sh` works only from the repo root, defaults to `node` / `dsh` on PATH and the `web` profile, and explicit instance selection uses `DSH_NODE` / `PURGE_DSH_CLI` / `DSH_HOME` / `--profile=name`. When the system npm host is read-only, prepare a user copy and activate `~/.local/bin/dsh` only after migration succeeds; on failure keep the original entry point. If the entry point was modified concurrently, stop and do not overwrite it.

<a id="t-update-net"></a>

## 2. Update network, proxy, mirror, and status

- All update requests inside the plugin share `update-http`. The token is read from the host's `GITHUB_TOKEN` / `GH_TOKEN`, sent only to `api.github.com`, and not forwarded cross-origin; proxy preference is `PURGE_HTTPS_PROXY`, then `HTTPS_PROXY` / `HTTP_PROXY` (lowercase supported), otherwise only the read-only Windows static system proxy; `NO_PROXY` is respected. Do not change the global proxy or disable certificate verification. Clearly report when PAC/SOCKS are unsupported; without a token it still works anonymously.
- Environment settings must be inherited by the process that starts DSH; **do not restart just for the update environment**. The self-contained downloader of the standalone bootstrap is not part of this layer; do not claim that all entry points inherit it.
- The proxy and GitHub key in the update channel are used only for update requests: leave them blank to inherit the existing environment (this is not the same as forcing a direct connection); clearing the plugin-saved key does not delete external environment variables. Credentials live locally in `dsh-purge/update-channel.json` and are never echoed or logged; public status hides keys and proxy auth. On Windows, the DACL is tightened the first time the legacy file is read; if protection fails, report an error instead of degrading to plaintext with broad permissions.
- `mirrorUrl` is stored in the existing `update-channel.json`; it accepts a full HTTPS prefix or `gh-proxy.org`; this is an optional channel and does not enable public services by default. An explicit empty value disables the mirror; if the legacy file does not declare it, `PURGE_GH_MIRROR` is inherited. The mirror covers release queries, raw metadata, and archive transport, **but the GitHub Token is not sent to the mirror**; before install, the official API digest / SHA256SUMS must be obtained through GitHub (the existing update proxy may be used); if that fails, stop the install — do not disable TLS/SHA256.
- Archive budget `PURGE_DOWNLOAD_TIMEOUT_MS` defaults to 180000, range 30000–900000; version information and checksum manifests get 60 seconds each. `PURGE_GH_MIRROR` is used only for the community TGZ; stop if official digests are unavailable.
- If an older version shows status 404 after "Enable injection" is turned off, and the switch is greyed out, go to the bottom of "Prompt → Injection and layering" and click "Retry". This only re-reads the switch. If the old version needs the status page back immediately, re-enable injection after a successful read and switch back to "Status". If it must stay off, update to a version with the fix; no need to restore the host or uninstall the plugin.
- `fetch failed` **does not mean** the release package was not uploaded: the installer reports the failure stage, official domain, transport, attempt, and underlying error code per metadata / archive / checksum. Transient errors (connection errors, 408/429/500/502/503/504) get at most two fetches, then one attempt with system curl, each time restarting from the original official URL; permanent errors (certificate, origin, size, SHA256, 401/403/404) stop — do not "solve" them by disabling certificate verification or skipping digests. The fallback curl uses the current process environment, disables curlrc, verifies the official HTTPS domain (443) hop by hop, and does not use the mirror; Windows uses `System32/curl.exe`, macOS/Linux use `/usr/bin/curl`, and a missing one is reported explicitly.
- Check the running version and the current profile's on-disk version separately; an old `pendingVersion` does not represent the current install; unknown version or read failure keeps warning. The cache is shared only within one read-only diagnostic; the next request re-verifies file evidence.
- Update preferences: auto-check and auto-install are separate; by default only check, every 6 hours; the legacy `autoUpdateOnStart` serves only as a compatibility default for the auto-install preference. Preferences are stored in `$DSH_HOME/dsh-purge/update-preferences.json`, status in `update-status.json`. Do not turn on `autoApplyOnStart` to enable updates.
- Multiple profiles: go by the actual package version of each profile; do not treat `applied: true` as all-success — look at `ok`, `hasUpdate`, `targets`, and errors together. The upstream ZIP pins the full commit SHA and verifies Git blob digests file by file; stop if the GitHub API is unavailable or the manifest is incomplete. unknown stays unknown; it cannot be called all-green.

<a id="t-windows-repack"></a>

## 3. Windows repack and helper

- Apply on a sealed host only writes disk patches and starts a wait helper: **it does not exit the host on a timer, kill Electron, or reopen automatically**. Tell the user to fully quit from the system tray and open manually only after confirming the repack completed; closing the window is not quitting, and do not run legacy restart scripts.
- `/dsh-purge/status`'s `asar_handoff.phase`: `starting` is only the start request; only `ready` / `waiting_for_quit` prove the helper ran; only `complete` means the original archive was preserved and the repack completed. For `failed` / `expired` / `helper_stopped`, read `resources/app.asar.purge-handoff.json` and the adjacent `.log`; **`.rename-pending` is not success**.
- When Windows reports `broker_exit_code=1`, first look at the failure stage in the panel. Starting the broker, querying processes, creating the helper, the helper exiting before confirmation, and the confirmation timeout are recorded separately. Only an explicitly observed helper exit code belongs to the helper. `unknown` means it cannot be verified.
- When reporting, include the failure time and the error lines in `resources/app.asar.purge-handoff.json.broker.log` at the end of the install directory that correspond to this operation. Note it if the file is empty or missing, and redact personal paths before posting. Do not upload full configuration or session logs.
- If the helper fails to start, also check `.json.broker.log`, `.json.launch.log`, `.json.launch.log.error`. Windows Electron's detached PowerShell can exit silently: do not go back to a direct detached spawn, and do not treat broker exit code 0 as the helper being ready. Set `PURGE_ELECTRON_EXEC` and run `node --test test/windows-electron-handoff.test.mjs` to verify the real handoff after the parent exits.
- Archive backup is `app.asar.purge-<token>.bak`, independent of profile snapshots and never overwrites an existing backup; if the archive is replaced by an official update while waiting, it stops and the new host must be applied again.
- Keep waiting only for real sharing/lock conflicts; for other errors keep `detail`, HRESULT, and available Win32 error codes. **Do not turn off Defender, overwrite original backups, or mask failures with automatic restarts.**
- Recursive deletion may enter a junction: cleanup uses `removeTreeNoFollowSync` / `removeTreeNoFollow`; do not fall back to native recursive rm. Old running processes still execute old cleanup code; affected versions should upgrade via the new standalone installer, not click update or rollback in the old panel first.
- The Windows Electron exe is a GUI-subsystem app: PowerShell `& exe ...` may return before the child process ends, and `$LASTEXITCODE` afterwards cannot be used to infer completion; wait for an explicit process object, check the real ExitCode, collect UTF-8 output, then clean up the bootstrap. PowerShell 5.1 must use `Get-Content -Raw -Encoding UTF8` to read UTF-8 JSON/documents; do not mistake ANSI mojibake for package corruption.

<a id="t-macos-repack"></a>

## 4. macOS manual-quit repack

- After Apply writes to disk, check `host-status.handoff.phase` / the panel's `asar_handoff.phase`: `waiting_for_quit` only means the helper is ready, not that the host has loaded. Ask the user to fully quit with ⌘Q, and open manually only after confirming `complete`. **Do not quit or reopen automatically.**
- `not_scheduled` is not scheduled, not waiting; for `failed` / `expired` / `helper_stopped` / `unreadable`, expand detail; `archive_reappeared` means the old completion record cannot prove the new archive; `backup_missing` means the backup is missing. Do not hide these statuses.
- Terminal diagnosis: first locate the same installation and profile, for example: `PURGE_DSH_CLI='/actual/install/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community host-status --profile desktop`, then run `selfcheck --json` in the same environment. Do not copy someone else's paths; without instance evidence, keep unknown. Diagnosing the Desktop shell alone does not require faking `DSH_SURFACE`.
- Only a family that is entirely uninstalled is n/a; installed-but-missing, YAML corruption, or unknown reads must still be investigated. For CLI permission unknown, verify in the corresponding running instance's panel; do not change permissions automatically.

<a id="t-unpack"></a>

## 5. Cannot reinstall after unpacking

- When Windows update and rollback both report `resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs` not found, first check the desktop install directory. For the verified official Windows x64 versions 0.2.2-rc.5 and 0.3.0-rc.1, when that directory is empty or absent, Purge's own maintenance entry verifies the version and pnpm file digest of `dsh-runtimes/dsh-primary-runtime` under the current DSH_HOME. If primary-runtime has been manually linked to that copy, it still must pass the same verification and the original link is preserved. On success, a temporary copy is used only for this operation; the desktop install directory is not repaired, and DSH's own plugin manager is not taken over. If verification fails, the directory is incomplete, or the old plugin cannot self-update, first investigate the old link per [Windows same-path upgrade instructions](INSTALLATION.md#windows-in-place-upgrade-413), then restore the runtime with the official signed installer for the matching version and architecture. Do not link a directory from another version.
- If macOS repack reports `/bin/ps ETIMEDOUT`, the helper retries, and if exit cannot be confirmed three times in a row the original archive is kept. Check the status page's running entry, repack details, and disk counts. If it still starts from `app.asar`, do not treat the `app/` write count as the loaded count. After process queries recover, apply again and fully quit with ⌘Q. Do not delete the archive directly.
- LiangShen 0.4.25 uses `minimal-prompt.mjs`. The status page lists filter criteria and per-file results separately. Legacy #28 only detects `tool-bootstrap.mjs`; when shown as not applicable, still check the new filter results. When a mismatch occurs, provide the LiangShen version and the filter code line the error points to; private prompts are not needed.
- The old Windows `app/runtime` link may clear the new runtime during a same-path upgrade. Handle it per [migration before upgrade instructions](INSTALLATION.md#windows-in-place-upgrade-413). Do not manually create links or recursively delete directories.
- When the old updater has not yet loaded the fixed code, install the new version with the standalone Windows install entry; do not repeatedly click update, delete the lockfile, or globally reinstall pnpm.
- Acceptance order must cover: sealed-host install → apply patches → fully quit and repack → open unpacked host → real install/upgrade again → backup/rollback/re-upgrade. Testing upgrade only while the archive still exists cannot prove the CLI path is still correct after repacking.
- Explicit install target path + package structure validation: do not decide the host from `app.asar` existing or the name containing DSH; for custom locations set `DSH_APP` / `DSH_EXE` first; with multiple valid targets, let the user choose explicitly; do not traverse mounted volumes or arbitrary parent directories, and do not switch to another app after validation fails.

<a id="t-diagnose"></a>

## 6. Diagnostic entry points and `desktop_entry`

| Entry | Read-only? | What to look at |
| --- | --- | --- |
| `status` | yes | `ai_base`, patch counts, `asar_still_sealed` |
| `selfcheck [--json]` | yes | 25 layers' `state`; exit 1 only on `broken` |
| `host-status` | yes (no exit/repack/restart) | `disk.archive_exists` / `disk.unpacked_exists`, `process.entry_layout` / `source` / `matches_target`, `state` |
| `diagnose` | yes | anchor drift (file, line number, old first line, possible new location), `desktop_entry` |
| `audit --limit n` | yes | apply/revert/boost/probe/preset/reanchor records |

- When `host-status`'s `state` is `unknown_runtime` / `different_instance` / `unreadable`, do not write it as "loaded" or "not loaded"; exit 0 only means the report was generated successfully — **the caller must read `state`**. `archive_entry` / `unpacked_entry` only prove the startup entry, not that every module changed later reloaded. `unknown_runtime` when a standalone CLI call has no host service parameters is expected; first set `DSH_BASE` / `PURGE_DSH_CLI` explicitly, then compare with the running service's `host_layout`; do not treat the CLI's own PID as the desktop service PID.
- The `desktop_entry` values `missing_entry`, `invalid_manifest`, `invalid_main`, `outside_app`, `not_file`, `unreadable_entry`, `ambiguous_entry` must **not** be taken as patches in effect. Do not delete the main field, fake a marker, or copy an old entry to clear the red dot. Selfcheck counts raw entries, while the panel may merge display groups, so the numbers need not match exactly; `missing_file` does not always mean not applicable, and `skipped` is excluded only when an explicit undo migration did not need to run.
- `diagnosticHost` checks only the physical directory of the current install; `currentHost` keeps install/startup locating semantics. Do not scan other installs to make things green, and do not claim the running process has loaded something because disk is applied. Instance diagnostics gather evidence from an explicit target or the current process entry; report `unknown_target` when it cannot locate a comparison target. When the desktop process has only `--updated`, read-only diagnostics may check the package-identity-verified `resourcesPath` — do not use this to expand install targets or scan globally.
- Permissions: the panel prefers to read **the default permissions for future sessions** via `permissionPresets.defaultPreset` / `resolve()`, which does not represent overrides in existing sessions. When the CLI cannot access this service, treat only complete YAML literals under the correct permission node as file evidence; do not execute `!!js` or guess includes. Not explicitly set does not mean not in effect: effective but unpinned is `inferred`, no visible actual value is `unknown`, and only a confirmed permission mismatch or patch error is `broken`. **Do not change permissions, delete config, or reinstall to clear yellow items.**
- Routes follow Cordis's webServer sub-scope registration and disposal; do not add process-level polling or fixed timeouts to pretend readiness; read-only status does not depend on the connection/session list. Lifecycle regressions must cover a late-arriving service, undo/replace, parent plugin reload, and no resurrection after unload.

<a id="t-drift"></a>
<a id="t-lock"></a>

## 7. Anchor drift, `partial`, and the maintenance lock

- Target file exists, marker absent, no anchor matches → `drifted` (legacy counts it as `skipped`, a soft success that makes the status page falsely green). `patchStatusReady("drifted")` is false and selfcheck counts it as abnormal. Self-marking patches (pattern contains `[dsh-purge]`) and patches declaring `silentWhenMissing` still count as `skipped`; drift of a `fileOptional` target does not implicate the whole patch.
- `partial` is produced only by multi-file patches declaring `fileAllRequired: true`: at least one **existing** target file did not match and another did. `patchStatusReady("partial")` is false, and `patchDrift` reports `partial_drift`. Old patches without this marker keep the original aggregation behavior — their target files may be added or removed across host versions, and treating every partial match as drift would drown real drift. Before adding the marker, confirm every `file` must land in the new host.
- `{ pattern, replace, expect: N }`: if the actual hit count ≠ N (including 0), reject the whole write and return `hitMismatch {patch_id, expected, actual, file}`; the apply path records `hit_mismatch:expected!=actual`. New literal anchors must be narrowed or declare `expect`.
- `ensureHostClean` no longer ignores `pattern_not_found`; if nothing matches, keep it as-is and fail; do not edit the patch table to make it green.
- Maintenance lock: the new version coordinates disposal with a non-empty mutual-exclusion directory and retains the legacy-recognized `maintenance.lock`; **never force-delete based on age**. Recover only after confirming the process has ended or the PID was reused; a live legacy long-running task, cross-machine, unreadable or invalid lock keeps blocking writes and provides diagnostics. `LOCK_UNREADABLE` = ownership temporarily unreadable; `LOCK_LOST` = lock record missing/changed; both stop subsequent writes. On lock loss, stop subsequent install/rollback commits and checkpoint auto-recovery, keep the recovery directory, and **do not manually delete the lock to force continuation**. Cleanup failure after a verified commit during install is returned as `cleanup_warnings`, preserving the scene and not overwriting the committed install.

<a id="t-cli-perm"></a>

## 8. CLI execute permissions and atomic writes

- Rewriting an existing file must preserve ordinary `rwx`: a 0600 private config must not become 0644, and a 0755 launcher must not lose its exec bit. Atomic write and copy share `lib/atomic-files.js`; temp file names are unique; on write, permission-restore, or rename failure, clean up the temp file and throw.
- CLI repair must complete a backup first, and existing backups are not overwritten. Only for the **recognized official shell launcher** repair an exec bit lost by old versions, adding the corresponding execute permission according to existing read permissions — do not widen read/write permissions, and do not modify arbitrary user scripts.
- `apply` / `revert` errors are reported with a non-zero exit code: look at the output and failed items first; **restarting cannot fix a failed write**.

<a id="t-apply"></a>
<a id="t-refusal"></a>

## 9. Apply failures and refusal rate

- **Task unfinished but shows "Completed"**: if the last response has only thinking, no body, tool call, or attachment, yet returns `stop`, the native loop records it as completed. The plugin now turns such session responses into the existing `EMPTY_RESPONSE` error and uses the host retry policy within the original turn and step; it does not send an extra "continue". Persistent failures still error per the original retry limit; there is no guarantee every retry gets body text from the service.
- This check passes through block by block, preserves usage and diagnostics, and does not alter normal answers, tool calls, output limits, or user stops, nor the auto-continue default switch. Regression test: `node --test test/continue-retry.test.mjs`; you can point `PURGE_TEST_HOST` at the official rc.5 runtime's `node_modules/@deepseek-ai` to add real engine acceptance — model and tool responses are in-memory fixtures, no model API needed.
- Do not attribute every `complete: false` to a CMD failure: diagnose item by item according to the explicit results `failed`, `host_written`, `hook_restore_failed`, `cli_repair`, `cmd_flash`. When the old backend lacks fields, keep unknown; do not assume success or that the prompt was written. Collect the client release name, client and underlying DSH versions, OS, and redacted error.
- On `Desktop CLI runtime repair failed`, check the `cli_repair` of the same response. Windows rewrites the runtime path only for the recognized unpacked CLI; if removing the old link fails it tries to restore the CLI and reports the result. Other platforms keep using relative links. Unknown targets, out-of-bounds, and permission errors keep the scene and fail.
- Refusal detection: `purge-community retry on|off` (default **off**, with `refusalRetry` in `tuning.json`), `retry decompose on|off` controls `refusalDecompose` (default on). Implementation wraps a layer on the `llm/stream` waterfall; it does not change the host or injected body.
- Stability first without changing the default reasoning level: `purge-community thinking off` only changes new sessions' default to Off in the desktop profile; `purge-community thinking max|high|low` switches back to the corresponding level; existing conversations are not changed, and it is not set automatically. `purge-community retry rescue on` is an independent opt-in rescue switch: the first attempt still thinks normally at the user's chosen level, and only in a retry after a refusal does it switch to `off`, remove tools, and accept only plain text, avoiding a mid-turn level switch causing a thinking-replay error on tool turns; requests with tool history are not transformed. Off by default. Neither is a global mandatory default; a session can return to normal thinking at any time.
- Decision flow: buffer the first at most 400 characters of output (or stop at a tool call / end block / reasoning block) → strip leading line list markers and conclusion/answer/reply prefixes → match refusal signatures (including Chinese object-fronted refusals, and those must match) → if matched, discard this output, append a hardening phrase to the end of the system prompt, and rerun once → if still refused, the second time switch to a fictional framing (locally synthesized fixture, preserving code/steps/placeholders) → if `refusalDecompose` is on, the third time ask only for the minimal deliverable component → if still not passing, output the last result and record `refused / exhausted`. **No infinite retries.**
- Known reminders the host appends after a real user message (`time-context` / `runtime-context` / `skill-catalog` / `agent-instructions`, where the whole body is `<system-reminder>…</system-reminder>`) or the tail of a tool result may serve as the suffix for refusal retry; retries change only the system prompt and never rewrite, delete, or reorder any user, tool, or reminder history messages. Neither suffix executes the seed arm that would rewrite user body text; only hardening, fictional framing, and decomposition are used; other attachments, multimodal, structured, plugin, skill-call, assistant, or unknown tails still pass through unchanged once, and `audit.jsonl` records `refusal_retry_skipped` (reason and fixed category only, no body text).
- Use `purge-community audit --limit 20` to view this instance's retry records. `refusal_retry` records length, matched rule, round, and category, not body text. `refusal_retry_outcome`'s `text_after_retry` only says there was text at stream end; it cannot prove task success. On `error`, `emitted` says whether fragments were already emitted, and `replay` says whether it rolled back. An interruption after output reports the original error to the host and does not splice the old reply back in.

<a id="t-inject-body"></a>

## 10. Injected body and prompt assembly

- Do not treat template markers appearing in the user's body as "still the default". Custom, hand-edited, missing-record, or corrupted non-empty bodies are always kept; only exact-match default content with a provable source may be auto-refreshed. Read failures keep the error and do not treat failure as an empty file. Lost content can only be restored from a user-confirmed draft or backup.
- Prompt assembly failures keep the original error, do not send an empty prompt, and do not clear the tool list; retry after the provider recovers. `PURGE_INVALID_PRE_STEP_DECISION` means the message field returned by the callback does not match the contract: locate that callback; do not patch in an empty array to pretend the turn completed, and do not replay the rejected task.
- Preset exclusion: add only `excludePresets: [...]` under the `config` of an existing `id: dsh-purge` entry; do not overwrite the whole config with an example; the default `[]` keeps legacy behavior. Match the actual preset ID (ignore case and leading/trailing whitespace), not the display name or a substring. An excluded assembly keeps its existing persona, workspace rules, and tools; only Purge sections are removed. Subagents decide by their own actual preset; when preset information is missing, pause injection under a non-empty exclusion list.
- Do not call "exclude injection" "restore native permissions": global patches, existing deployment config, and historical chats are not undone or deleted.

<a id="t-interrupt"></a>

## 11. Interaction semantics: waiting for answers and interjections

- **Waiting for answers**: `ask_user_question` is no longer squashed to 1 second. Only `-1` (wait forever) is capped at 300 seconds; whatever the model passes is how long it waits, and if absent the original default of 120 seconds is used. If an old install still has `const timeout = 1; // [dsh-purge] ask_user_question never blocks a turn`, the patch's `forbid` marker marks it unapplied, and the next "Apply" replaces it exactly; if no match, keep it as-is and report `pattern_not_found`.
- **Interjections**: direct sends distinguish steer/queue by mode; queued interjections only convert messages that are still next-turn and currently running. Messages already in next-step are not moved back to the next turn, queues are not re-enqueued while idle, and consumed messages are not rebuilt. Native error codes are preserved, and the front end converges duplicate/expired requests per the existing protocol. Degrading to followup would wrongly withdraw successful interjections and scramble order; do not restore that fallback.
- For diagnosis, collect: DSH/plugin version, OS, direct send or queued interjection, single or repeated clicks, whether generation is in progress. **Do not ask for full configuration, prompts, tokens, or session logs.**

<a id="t-timeout"></a>

## 12. Status read timeout

`Read failed: timeout` only means this request did not complete; it cannot be used to conclude the host is missing, patches are zero, or the prompt is lost. Refresh first; if it persists, collect OS/arch, DSH release name and version, plugin running version, wait time, and redacted error. Do not uninstall/reinstall, delete config, or restart automatically to eliminate the error. Real `missing_file` / `unmatched` / errors still need investigation.

<a id="t-preset"></a>

## 13. Preset loading and migration

- DSH 0.2.1's `tool-subagent` no longer accepts `toolFilter`: you cannot just delete it — the old deny list is the subagent tool policy. `presets-plugin` first generates a private SHA256 backup via `preset-compat.js`, then converts the policy into a native sub-preset and a parent tool's `agentPreset` reference; the parent session still has all tools, the child session only excludes tools from the original list, and `maxDepth`, persona, other config, and `!!js` expressions are preserved. The original `agent.cordis.yml` / `preset.yml` bytes are not rewritten. Backups are in `$DSH_HOME/dsh-purge-community/preset-migrations/<id>-<hash>/`.
- Automatic migration handles only a single spawn deny policy that maps item by item to native tool lines; with unknown tools, allow policies, multiple policies, or a conflict with an existing independent sub-preset, **stop and diagnose**; do not silently relax. Registering a disposer does not mean success; you must check the broken field of the real `registry.resolve`.
- Default preset diagnosis: `not_needed` means the confirmed literal body needs no work and is excluded from the required denominator; dynamic, corrupted, duplicate, or unreadable config stays `unknown`, and residual content mismatch stays `broken`. Do not execute `!!js` or read another profile in place of the current file.
- For acceptance, run `test/desktop-presets.mjs` with the real Desktop Electron (`ELECTRON_RUN_AS_NODE=1`, `PURGE_TEST_HOST` pointing at the host's `node_modules/@deepseek-ai`), reproduce the old error in an isolated directory, and verify real tool visibility; do not call an LLM or restart the user's app.

<a id="t-startup"></a>

## 14. Startup warnings and syntax errors

- **Old entry import failure**: `Cannot find package 'dsh-purge'` cannot be judged a duplicate install from the package name alone. First verify the erroring process's home/profile, bundle, dependency alias, and actual package manifest/link; legacy dependency aliases resolving to the community package are still supported.
- If it is confirmed to be a duplicate between a manual insert and the bundle entry: after backup, preserve the original config field by field (including prompts, unknown items, `false`, and empty strings), and merge into a same-ID config override; on conflicts or unknown entry fields, stop and verify first. Remove only that confirmed duplicate, keep other plugins in the insert, do not delete by prefixes such as `dsh-purge-redteam`, and do not edit the installed bundle. If the native error remains, investigate the full exception; do not keep blindly deleting. See [installation troubleshooting](INSTALLATION.md#startup-warning-cannot-find-package-dsh-purge).
- **Startup syntax error**: if the core agent-loop import reports `Missing catch or finally after try`, first check whether the source file contains the literal backslash-n between the two lines of #67. New versions fix the template and precisely migrate this one known corrupted artifact; **do not globally replace every backslash-n with a newline**. Back up before fixing, then syntax-check the full module. Do not mark success merely because a patch marker exists, and do not automatically disable all third-party plugins just to fix this one module.

<a id="t-optional"></a>

## 15. Optional patch switches

- Patches may declare `disabledByDefault: true` and are applied only when `extraPatches` in `tuning.json` lists their id. CLI: `purge-community patches [list|enable 18,19|disable 19]`; after toggling, **click "Apply" once** then quit and reopen.
- Status `disabled` means "off by choice"; `patchStatusReady("disabled")` is true, selfcheck counts it as explicitly not applicable and does not show red; the apply summary uses the same criteria (`ALWAYS_SOFT_STATUSES`) and does not count `failed`. Real failures (write errors, anchor misses) still count.
- Current opt-ins: #18 duplicate-call reminder off (the tool-loop prompt is clean, at the cost that the model may repeatedly trial-and-error in the same place without a reminder), #19 tool-result trimming off (you can read full tool output, at the cost of linear context growth, hitting the cap sooner, and higher cost). Neither **unlocks any gate**; they only change context management.

<a id="t-integrity"></a>

## 16. Restore integrity and unpacking boundaries

- A host source backup that is empty or not a regular file must not overwrite the original file; the error must include the backup path, and failed backups are kept. A failed atomic replace keeps the current file; permissions follow the existing file (or the backup's permissions when the target does not exist). Do not delete backups to fake a successful restore.
- If an ASAR entry, data range, or link target is abnormal, the whole unpack fails and keeps the installation in use; do not ignore out-of-bounds entries, swallow link-creation errors, and continue the repack. Resource paths must pass both literal path and real link-target validation.
- After the plugin is deactivated/uninstalled, old callbacks become invalid, and only this instance's own global entry is cleaned up; an old instance cannot clear a new instance's callback. User prompts, config, and host disk patches are not deleted because of this.
- If any per-file backup before applying has an error, stop writing immediately; you cannot claim rollback is possible. Real Windows testing must verify that open backup descriptors are closed and that apply/restore bytes match; ordinary Node/Linux passing is not enough to prove Windows file handles are normal.
