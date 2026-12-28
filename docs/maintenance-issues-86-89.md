# #86 / #87 fixes and the #89 reproduction boundary

## Scope of 1.6.60

- #86: 1.6.58–1.6.59 referenced an undeclared `detail` in the missing-target-file branch, which aborted apply. Only that invalid write was removed; the existing missing_file / na / partial diagnostics and the patch contents are unchanged, and a missing file is still not counted as success.
- #87 / PR #88: fixes the maintenance lock left behind by an abnormal process exit, and protects concurrent maintenance, long-running legacy tasks and install/rollback failure recovery.
- #89: this round only provides an isolated Windows measurement and a diagnostic record; **the repack helper's startup mechanism was not changed, and #89 is not claimed as fixed**.

## Lock and recovery

`maintenance.guard/` is the mutual-exclusion directory shared by the new writer and the reclaimer. The owner file is first written completely inside a unique temporary directory, then the non-empty directory is published atomically. Reclaiming deletes only the unique file of an owner already confirmed finished, then uses a non-recursive rmdir; even if another process has already taken the new lock, that process's new owner file will not be deleted and its directory will not be moved away.

`maintenance.lock` is still maintained to block legacy maintainers, compatible with legacy bare PID, pid:nonce and host:pid:nonce records. New records contain the hostname, PID, creation time and a unique token. Reclaiming happens only when the same machine's PID has disappeared, or when the system process start time is clearly later than the lock's creation time. **Never delete a lock just because it is "over 30 minutes old" or "the heartbeat stopped updating"**; legacy long tasks never had a heartbeat at all. Read failures, cross-machine records, invalid PID/content and the inability to obtain process information all keep the scene and report. Deciding on PID reuse needs the real process start time, not just the process name.

The manual cleanup entry points in the CLI and the panel also take the same maintenance lock, so cleanup does not hit backup objects that are being created.

Install/rollback verify ownership after each asynchronous step, before writing the manifest and configuration, and before cleanup and failure recovery. When the lock is lost or unreadable, further commits stop, and an old checkpoint is not automatically restored on top of a new writer's files; the recovery directory is kept. An external installer that has already started cannot be withdrawn by a JavaScript check, so a live process is never allowed to have its lock taken automatically.

Users are not advised to delete the lock by hand. If ownership is unknown, first confirm the corresponding process, the lock time, the operation records and whether the profile is shared; collect only redacted evidence, and do not ask for prompts, the whole profile or credentials.

## Windows #89

On the 4090, using a temporary Electron runtime, a temporary holder process and a fake archive; the official DSH was not started, stopped or modified:

1. Ordinary Electron launcher exits: the existing helper keeps running; after the holder exits the test archive is moved successfully, with backup content identical.
2. `scripts/check-windows-job-handoff.ps1`: puts the isolated Electron into a Job Object explicitly set to `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and confirms the helper also belongs to that Job; after the test Job is closed the helper is terminated, the state is still waiting_for_quit, and the test archive stays as it was. This reconstructed the failure behavior in the report.

This proves that one specific process-lifetime mechanism can cause the symptom; **it does not prove that the reporter's DSH is necessarily managed by the same Job**. The launch method (ordinary desktop / manager / task agent), the exact quit method, and the helper's parent process and Job membership before exit still need to be confirmed. Do not assert that Windows automatically terminates all descendants just from the parent-child relation.

The script accepts only an isolated Electron under TEMP and only terminates the test processes it created itself. It must not be run against the official DSH, and it is not used for automatic repack repair. If the reproduction conditions are not met it fails and keeps the evidence.

## Acceptance

Lock tests include a real child-process crash, real multi-process mutual exclusion, and controlled interleaving, PID reuse, legacy formats, cross-machine/unknown locks, disk write failure and lock read failure. The install/rollback lock-loss tests use an isolated profile and a constructed installer failure; the full CLI/pnpm install, migration and rollback are run separately by `scripts/check-install-lifecycle-runtime.mjs` on an isolated copy. The two are not lumped together as full desktop UI acceptance, and model reply quality is not tested either.

### Follow-up comparison test with Job Objects

The reporter supplied the measured value of `0x2000` (terminate member processes when the last Job handle closes). Under the same conditions, Windows 11 non-admin PowerShell 5.1 and the real Electron runtime reproduce the 1.6.59 helper being terminated. The revised launcher first checks Job membership and, inside the Job, submits a one-shot helper through local WMI. If system policy refuses creation, the error and the broker log are kept. The helper still uses the original package hash, the operation token and the same-path host exit as the conditions for a repack.

A real archive comparison is done in TEMP using Electron's bundled default_app.asar. `-ExpectLegacyFailure` verifies that the legacy helper disappears with the Job while the original archive stays intact; the default verifies that the new helper survives, waits for a separate test host to exit, completes the repack and restores an identical SHA256 from the backup. This test does not start an official desktop window. Upgrade and rollback of the Windows distribution package on the full plugin must be accepted separately.
