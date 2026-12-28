# Maintenance, migration, and recovery

Current version **1.9.5**. Package name `dsh-purge-community`; source is this repository's official GitHub Releases only; keeps the internal Cordis ID `dsh-purge`, HTTP `/dsh-purge/*`, and the user data directory. The main installation steps and mirror-failure decision tree are unified in the [installation guide](INSTALLATION.md); [AGENTS.md](../AGENTS.md) is the agent operations guide.

## Release version numbers

New official releases use `major.minor.patch`, with no leading zeros on any of the three numbers. For example `1.7.1` and `1.7.11` are both valid.

This project limits new patch numbers to 0–99. After `.99`, the next release starts a new minor line and resets the patch number to zero. This convention applies only to new releases; the published `1.6.100` and `1.6.101` keep their original version, tag, and historical identity.

## GitHub Release body

The release process uses `docs/releases/<version>.md`. The first line is `# <version>`, followed by several bullet points describing user-visible changes, actions needed when upgrading, and remaining limitations. Detailed diagnostics, test records, and previous updates are linked. The whole body is capped at 8 KiB, and `npm run check:docs` checks it at commit and release time. The `release-notes.md` at the repo root is for browsing cumulative history.

## Compatibility and operation boundaries

Verified host targets are governed by the [compatibility matrix](compatibility.md), including Desktop 0.3.0-rc.5 stable and 0.4.0-alpha.1 preview; later 0.3 versions enter the layout probe only after component names, paired versions, and actual implementation all pass verification; if evidence does not match, stop writing. Other versions are marked unverified, and component version mismatches are only reported. Compatibility status is not a guarantee that "all patches are in effect"; check item by item with selfcheck/diagnose. Installer support for the Windows entry point does not mean full Windows patch/UI acceptance.

Install/update, applying host patches, and restarting are separate actions. Back up before installing and before applying host patches; do not automatically apply or restart because installation succeeded. Update checks and automatic installation are set separately; by default checks are on and installation is off, and existing preferences are retained.

## Snapshots

Path `$DSH_HOME/dsh-purge-community/backups/<id>/manifest.json`; the integrity manifest includes SHA256 and the original profile and Purge bundles; large-file content-addressed deduplication is in `objects/`. By default, keep the last 5, one per day for 7 days, 200MB cap; the current operation snapshot is protected. The maintenance lock prevents concurrency; for a lock left by an abnormal exit, first confirm no maintenance process is running — do not blindly delete the lock.

Includes the installed Purge package, profile's package.json/cordis.patch.yml/pnpm-lock.yaml, Purge state, prompt-inject.md, and rules. Does not additionally scan standalone credentials, sessions, or the Qwen gallery/models. The profile itself may contain private connection information — **do not make the whole backup public**.

## Failure recovery

Download/verification failure does not enter migration; once migration starts, snapshot first, then install. The install package is copied to a persistent pkgs directory, avoiding file: dependencies pointing at temporary downloads. Failure returns the backup ID; the original package.json is restored only if no other dependency changed concurrently, and we do not claim the entire node_modules/lockfile rolled back atomically. Verify actual state before rolling back.

Rollback first verifies the snapshot, backs up the current state, installs the snapshot code with the current instance's DSH CLI, restores only the Purge enabled entry, and preserves the current prompts, rules, and other plugin config. If the user wants their content back, select files manually from the snapshot; do not overwrite the whole profile. Original lockfiles from a failed installer are available for comparison and must not overwrite newer changes from other plugins.

```sh
purge-community backup
purge-community rollback <backup-id>
# When the installed plugin cannot load, use a separately verified release package CLI:
# Set PURGE_DSH_CLI / DSH_HOME / DSH_PROFILE, then run
node package/bin/community.js rollback <backup-id>
```

Stop if the profile does not exist/is multiple and no explicit choice was made. Web/Headless uses only the current service CLI; see [instance locating](WEB-MAINTENANCE.md). Do not scan and mistakenly operate on other desktop installations.

## Mirrors and updates

The standalone migrator performs one scoped official-source retry only for issue #7's explicit public-package missing-version error. Incomplete official metadata, private/unknown sources, and real release-time/integrity/trust failures all stop. Install-failure logs keep the original error; do not clear locks, clear the global cache, disable verification, or change the source globally. The DSH marketplace install happens before the plugin loads, so choose the official source or switch to the standalone entry point.

## Release constraints

Synchronize the current version across package.json, release-notes, README.md, README.zh-CN.md, the English guide, AGENTS.md, and the maintenance and installation docs. `npm run check:docs` checks consistency of the Chinese copy and key installation boundaries. CI runs functional/packaging regressions and installer tests on three operating systems; the Windows entry simultaneously runs PowerShell 5.1/7; after passing, tag and publish the tgz, stable alias, and SHA256. The marketplace index follows official releases. Report real host acceptance and simulation tests separately; do not write unknown platforms as verified.

## Windows repack status and offline recovery (issue #10)

1.6.26 no longer repacks by exiting the background or killing the desktop shell on a timer. After the user clicks "Apply", the helper waits for all DSH processes with the same installation path to exit, saves a unique backup of the original archive, verifies SHA256, then stops; the user opens it themselves. Other running installations are unaffected. If the official archive is replaced while waiting, it reports an error and keeps the new archive, and the new version must be applied again.

Diagnostics are in `resources/app.asar.purge-handoff.json` and `.json.log`. `starting` is not ready, `waiting_for_quit` is not complete, and the disk patch count is not the current process having loaded. When the helper has not confirmed readiness, ends early, or times out, the host keeps running. Do not declare a fix by merely deleting the pending marker, and do not disable antivirus, adjust permissions globally, or modify host crash prompts to hide errors.

Startup errors also appear in `.json.broker.log`, `.json.launch.log`, `.json.launch.log.error`. Real machines revealed that Electron's detached PowerShell can exit 0 without executing the script, hence a short broker starts the standalone helper. Broker success does not mean handshake success; the final authority is the status file. Maintenance regressions must provide real Electron and verify that the helper stays alive after the launching process exits until the archive repack completes.

When the helper never completes: keep the logs first, fully quit DSH from the system tray, and confirm Task Manager has no process for **that installation path**. Only when this "Apply" succeeded and `resources/app/package.json` and host files are complete should you rename and preserve `resources/app.asar` as a new timestamped `.bak` in a standalone PowerShell, then open DSH manually. This bypasses the failed handoff process, not rewriting patches. If files are still in use or permission is insufficient, keep the original and stop; do not delete app.asar or force-kill all Electron processes. This step must not be applied to a new archive just replaced by an official update.

Returning to the original host: after fully quitting, verify the `backup` and `archive_sha256` recorded in the status file, check that original archive backup with `Get-FileHash -Algorithm SHA256`, and confirm it is not from a different official version. Keep the current unpacked directory and existing archive, then copy the original backup back to `resources/app.asar` and open manually. This process does not restore the profile and does not overwrite current prompts, rules, or other plugin settings. Plugin version rollback still uses `rollback <id>` above; do not confuse the two rollbacks.

## Native settings interface and #42 migration (issue #9)

The new version only adds settings update events on the native `describe` / `replace` host, without inventing a hybrid API. An already-injected exact legacy shim of the old version is removed on the next "Apply" and takes effect after a manual quit and reopen. The user's entry Config, settings.yaml/imported/legacy documents are all preserved; this fix does not silently merge data historically written to the wrong storage. If other plugins previously wrote data into old documents, back up first and let the user migrate selectively. Unknown third-party-modified shims stop apply, preserving the original file, backup, and diagnostics.

## Missing pnpm path after unpacking

After the 1.6.9 pre-release, it was found that a Windows relative junction points wrong depending on the launch directory. 1.6.26 uses an absolute target, fixes the current instance's link before installation, and renames the old bad link for retention. If the old updater already reports pnpm.mjs missing, use the standalone install entry pinned to 1.6.26; do not delete the contents of the app/runtime directory or manually clear the lockfile. If the runtime is unavailable before repacking, keep the original archive.

## Command name collision, API 404, and yellow selfcheck items (1.6.26)

The author of #12 has corrected the initial guess: the actual interruption point was a `/rewind` name collision, not an inactive context. The new version keeps the command's original owner and continues to provide Purge functionality through an alternate command. No need to uninstall other plugins or add process-level polling.

#15 confused the raw file value with the effective value. The new version separates `inferred`, `unknown`, and `broken`; panel question marks show the evidence and scope. The CLI does not execute config expressions or guess the current instance by scanning other installations. See AGENTS §16; do not automatically change user permissions.

## Preset migration and rollback (1.6.26)

`tool-subagent: toolFilter is no longer supported` is a preset activation compatibility issue; you cannot substitute permission selfcheck or "YAML parses" for acceptance. The new version converts expressible legacy spawn deny policies into native sub-presets before registration; original user files are untouched. Backups are in `$DSH_HOME/dsh-purge-community/preset-migrations/`, each with a SHA256 manifest; stop if backup permission is missing or an existing snapshot is corrupted.

Do not use `preset install --force` to overwrite custom files to clear red boxes, and do not just delete `toolFilter`. Parent session tools are complete, child sessions still exclude the original tools, and depth, persona, and settings are retained. At this stage only a single spawn deny list is supported; unknown tools/existing agentPreset/allow/multiple policies need a separate design and cannot be auto-guessed.

Use the current Desktop's real Electron to run `test/desktop-presets.mjs`, covering old-error reproduction, real parent/child Agent tool catalogs, repeated loading, uninstall, and backup byte verification. This test creates a blank Agent in an isolated home and sends no model requests. Code rollback undoes the runtime conversion without overwriting user files; reloading the old version also encounters the new host's old-parameter error again. Do not automatically restart the user's app.


## 1.6.26 permission restore and read-only diagnostics

[#20](https://github.com/kingcharleslzy-ai/dsh-purge/issues/20) atomic replacement losing the executable bit is fixed. A CLI backup failure stops writing; old backups are kept. Rolling back a launcher requires restoring both content and ordinary rwx permissions, not just copying text. The backup is the same-directory `.dsh-purge.bak`; if the backup comes from a version with already-corrupted permissions, you cannot assume it has the correct execute bit. Do not recursively chmod the whole app, and do not apply host patches or restart the app to fix the launcher.

[#19](https://github.com/kingcharleslzy-ai/dsh-purge/issues/19) remains under investigation. Use `purge-community host-status` or the status interface `host_layout` to check the disk layout and the current service entry separately. An app.asar existing on disk is insufficient to prove the current service loads from the archive; the archive being moved away is also insufficient to prove the old process reloaded. Web/CLI paths differ from Desktop paths; retain and compare specific instance evidence; do not move the archive, overwrite old backups, or repeatedly restart to "clear red".

This time only generic file operations, CLI error reporting, and read-only diagnostics are adjusted; host patches, the repack helper, prompts, and permission policy are unchanged. Full verification in [1.6.26](releases/1.6.26.md).

## 1.6.29: rollback and network

Panel rollback installs via the archive and verifies the new process loaded; on failure it restores the dependency graph from before this round. The update proxy applies only to plugin requests and does not modify the system; tokens go only to the GitHub API. Environment variables must be inherited by the actual host process. A broken legacy link can be recovered using a verified new release package through the standalone entry; do not delete user settings or the global cache. Limits and real testing methods in [maintenance notes](maintenance-issues-34-35.md).

## 1.6.39: slow-network updates and audit ownership

The archive budget uses `PURGE_DOWNLOAD_TIMEOUT_MS` (default 180000, range 30000–900000); the optional `PURGE_GH_MIRROR` transports only the community TGZ and stops if official digests are unavailable. A container root home needs an explicit service UID/GID; do not widen permissions or change the global proxy. Full steps, variables, and test boundaries in [maintenance notes](maintenance-issues-44-47.md). No automatic restart.

Standalone installer download and network troubleshooting in [#52 maintenance notes](maintenance-issue-52.md); do not misinterpret network failure as install corruption or ask the user to clear config.

## 1.6.41: update status verification

Check the running version and the current profile's on-disk version separately; an old pendingVersion does not represent the current install. Unknown versions or read failures keep warning; an install failure is not masked by a successful check. When an old version is stuck, first install the new version manually and have the user quit and reopen once manually; do not delete settings, change update switches, or restart automatically. Details in [status migration and test notes](maintenance-update-state.md).

## Update channel network and Windows credential protection (1.6.67 / #122)

Proxy probing, network transport, HTTP auth/rate limiting, and credential file permissions are reported separately. Transient errors get only limited retries; certificate, source, or digest verification errors cannot be hidden. On Windows, the ACL is migrated the first time old credentials are read; the staging directory and files are protected before writing, and a failed atomic replace keeps the old file. Do not disable protection, widen regular-user permissions, or change the global proxy. Testing methods and the reporter's still-unconfirmed environment in [details](update-channel-122.md).

## 1.6.75 install layout, mirrors, and marketplace

1.6.75 was approved for release after the maintainer learned of real Windows machine limitations. Fix scope, real-run evidence, and the Windows Defender block are in the [#130/#132/#137 acceptance record](update-layout-130-132-137.md). Passing component tests or a pnpm version query does not substitute for full Windows install, migration, and rollback passing. Do not automatically restart, clear caches, or modify protection.

### Compatibility behavior when the request omits the tool list

By default, tool calls returned by legacy hosts that do not declare a tool list are kept. Only when you confirm that the adapter in use treats an omitted list as meaning no tools should you set the boolean `"strictOmittedTools": true` in `$DSH_HOME/dsh-purge/continue-retry.json`, preserving other settings in the file. It takes effect on the next plugin load. The option affects only requests with a session ID. When neither the request nor its headers provide a tool list, the plugin filters out tool-call blocks, keeping the body and usage. If only an empty reply remains, it reports `EMPTY_RESPONSE`. An explicitly passed empty list always means no tools, and a non-empty list always allows tool calls.
