# #40: Desktop archive entry and disk diagnostic target disagree

## Reproduced root cause

1.6.31's panel status finds the actual directory via `gatherState → findAiBase`, while selfcheck locates it from the current launch script via
`currentHost → normalizeHostBase`. When Electron starts from
`Resources/app.asar/dsh/.../dsh-desktop-host/lib/index.js`, the latter yields the root inside the archive.
The patch checker's `isFile` explicitly excludes paths inside `.asar/`, so it reports required targets there as
`missing_file`, even though the same installation's `Resources/app/dsh/...` already has the corresponding files.

A temporary archive on real Electron 44.7.0 reproduced it: for the same test file, the actual directory was `applied`,
and the archive path was `missing_file`. This proves the code defect exists; it does not mean the reporter's screenshot alone confirmed the cause of
every red item. #40 still needs the DSH version, launch method, target path, and layout details.

## What 1.6.32 does

- Adds a read-only `diagnosticHost`, shared by panel status, selfcheck, diagnose, and CLI diagnose.
- Resolves only the selected installation's archive entry to an actual directory under the same Resources: prefer `app`,
  then `app.asar.unpacked`. An existing but incomplete/unreadable preferred directory is not switched to a healthier directory.
- An explicit actual path keeps its original target; without launch or explicit instance evidence, return unknown and do not scan other installations.
- `currentHost`, install, apply, patch table, migration, prompt, and permission logic stay unchanged.
- Raw patch details and layered selfcheck use the same disk target; the panel's merged display groups and raw entry counts still differ.
  The read-only preset applicability judgment from #76 is also retained; do not force the two numbers to be equal.
- While `app.asar` still exists, continue reporting the layout issue; missing files, failures, unknowns, and permission mismatches are not hidden.
  Disk applied does not prove the current process loaded the change.

## Verification

`npm run test:electron` adds a real ASAR scenario and verifies target consistency through the actual
status/selfcheck/diagnose HTTP handlers registered with Cordis. It uses neutral diagnostic fixtures and does not call a model.
It also checks that truly missing items, sealed archives, and deliberately configured permission differences still error, and that temporary prompt/profile bytes are unchanged.
`test/instance.test.mjs` covers the two physical directories, partial directories, the not-unpacked case, permission denial,
explicit targets, and no instance evidence. Existing default preset, unknown/failure priority, and npm nested directory tests continue to run.

CI runs real Electron diagnostics on macOS and Windows; all three platforms continue installer and packaging tests.
Real desktop UI, the reporter's macOS 15 installation, and current-process load state are not replaced by these tests.

## Troubleshooting and rollback boundaries

First collect the exact DSH version, install/launch method, and whether DSH was just updated; check status.ai_base,
selfcheck.host, host-status's disk/process fields, and error entries. Redact usernames and
private directory names before sharing; do not upload prompts, credentials, full config, or the entire backup.

Do not change permissions, delete the archive, or reapply all patches just to clear reds. If the user must fully quit, explain why first;
do not restart automatically. This fix does not migrate user data; rolling back the plugin package restores the old diagnostic behavior but must not restore old user settings.

Windows CI's full Node test suite pins `--test-concurrency=2` to avoid cold-start contention when multiple test files start
PowerShell at the same time. A 12-second status wait timeout and another PowerShell case taking about 26 seconds were reproduced on a GitHub runner;
the same source passed the full suite on a 4090. Only test concurrency is limited; the test list,
assertions, production helper timeouts, and failure checks stay unchanged.

## 1.6.35: Independent root cause and handling after reporter follow-up

The reporter supplied macOS 15.7.4, official Desktop 0.2.1-rc.2 nightly, a standalone Homebrew CLI, and on-site disk evidence. The target split from 1.6.32 is gone; the remaining archive is still the official original, not a false red. At that time macOS HTTP apply did not schedule a wait-for-exit helper like Windows, so "prompting for restart" could not guarantee the repack happened.

Now macOS apply schedules a standalone CJS helper that runs in a temporary directory outside the app, uses the real disk fs, and waits for all processes inside the selected `.app/Contents` to exit (excluding the helper itself). The backup uses an exclusive hard link on the same filesystem and verifies inode, device, and SHA-256, then removes the original entry; existing backups are never overwritten. While waiting it verifies archive identity, and after exit re-verifies the main entry and known runtime links. Missing write permission, lock conflicts, archive updates, or incomplete unpack all stop and preserve the original; there is no automatic privilege escalation.

- `handoff`: `not_scheduled`, `starting/ready/waiting_for_quit/moving`, `complete`, `failed/expired/helper_stopped/unreadable`, etc. Wait up to 30 minutes; an unknown old lock is not preempted. An old completion record encountering a new archive returns `archive_reappeared`; a missing backup returns `backup_missing`.
- `disk` and `process` stay independent: a completed repack does not prove the code loaded on the next run; the standalone CLI's unknown process/permissions are still kept.
- The Desktop shell path is resolved from the explicit target's Resources; the terminal itself being Web/Node no longer causes the #83 false missing; when a target file is truly missing, do not look for another installation to substitute.
- #71's family detection is limited to the current DSH_HOME: local presets, each profile's actual package, fallback packages, and dependency declarations. Only when there is no family is it n/a; an incomplete installation is still missing, YAML corruption is still unmatched, and insufficient read/parse dependencies are still unknown. Do not change the patch table or existing handling behavior.

### User actions and redacted diagnostics

First upgrade the plugin; click "Apply" in the desktop panel, and once you see "waiting for full exit", press **⌘Q**. The helper does not open DSH automatically. You can check in a terminal using the verified same installation path:

```sh
PURGE_DSH_CLI='/actual/install/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community host-status --profile desktop
PURGE_DSH_CLI='/actual/install/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community selfcheck --json --profile desktop
```

Shell diagnosis does not require setting DSH_SURFACE; do not treat the example path as the real path. A bare CLI without an explicit target continues to report unknown, which is the correct boundary. After `handoff.phase=complete`, open manually and retest in the panel. Feedback only needs plugin/DSH/macOS versions, handoff.phase/detail, disk/process, and remaining red items; paths may be redacted; do not send prompts/keys/full config.

### Failures and rollback

1. When incomplete, the original archive is usually still there. First check phase/detail, whether processes of the same installation are still running, the unpack entry/runtime and current directory write permissions; do not directly delete locks/archives or globally change permissions. After the helper is failed/expired, have the user reapply once the original problem is resolved; an unknown old lock needs manual ownership confirmation.
2. After completion, if the next open is abnormal, first have the user fully quit. Verify the **same installation's** backup path and archive_sha256 from the status record; the original app.asar must not exist, the backup must exist and the hash must match, then restore the backup to app.asar. If a new archive already exists, do not overwrite it; diagnose the version conflict first. After restore, the user opens it manually.
3. Rolling back the plugin package uses the existing snapshot flow; it does not write back old prompts, profiles, permissions, or gallery data. Host archive restore and plugin rollback are performed separately.

### New real verification

`test/macos-handoff.test.mjs` runs a real standalone process covering manual-quit waiting, repeated requests, backups, archive updates, bad entry/runtime, timeouts, bad records, old locks, launch failures, and invalidation of old completion records.
`scripts/check-macos-handoff.mjs` uses a standalone **Electron.app 44.7.0** copy to actually launch from ASAR; after apply, the test app quits itself, confirming the helper stayed alive, the backup hash, and no automatic reopen, then a second explicit launch confirms the entry is `Resources/app`; isolated settings hash unchanged.
This does not mean the reporter's signed, permissioned, nightly build was verified; they still need to report back following the steps above. The original Windows helper code is unchanged; Windows Electron and full install/rollback tests continue to run.
