# Update integrity and diagnostic review (#27–#30)

These changes only touch updates, backup/rollback, version comparison, and diagnostics. Prompt filtering, permission settings, the tool table, and user configuration were not changed, and host patches are not auto-applied, nor is DSH exited or restarted.

## #28: per-profile checks and retries

The old logic treated any successful install as installed and checked for updates against the version of the current plugin copy. After two profiles partially succeeded, the failed copy could be missed.

The new logic reads each profile's `node_modules/dsh-purge-community/package.json` one by one. Profiles sharing the same package directory are also handled separately, because the manifest and the link are independent. Missing or unreadable packages are shown as needing repair, not as up to date.

- `ok` means all targets succeeded; `applied` only means this run actually changed at least one target.
- A partial failure keeps `hasUpdate` and each target's error, does not commit a global version pin, and does not write the auto-update completion guard marker.
- The next automatic check still obeys the user's check/install switches and version locking; only when a version split is confirmed on disk may it bypass the "waiting for restart" guard and install the failed targets.
- Profiles already at the target version are not reinstalled. Auto-update does not downgrade a newer copy; if the user explicitly selects a historical version, rollback is still possible.
- Back up before installing, roll back per target on failure, and verify the actual package version after installing. A release version is never passed off as the running version.
- When a manual switch to a historical locked version partially fails, keep showing the failure and retry that specific version; do not change the original pin or turn it into an auto-update.

## #29: validation of the old ZIP channel

The official TGZ channel already had SHA256SUMS validation. This adds the upstream source ZIP path:

1. Resolve the user-selected branch/tag to a full commit SHA through the GitHub API.
2. Read the full Git tree for that commit; truncation, unknown file types, or invalid paths fail outright.
3. Download only the codeload ZIP for the fixed SHA, no longer following a moving branch during download.
4. Use a size-limited Node extractor that only creates regular files/directories and does not create symlinks from inside the archive.
5. For every file, compute the object digest in Git blob format and compare it with that commit's tree; extra files, missing files, or changed content all fail. Only after everything passes is it written to the install directory.
6. Record the commit that was actually verified; do not re-query a possibly moved branch after installation.

This proves that "the downloaded content matches the commit the GitHub API points to", not a distributor signature or an endorsement of the upstream code's safety. Its trust source is still GitHub HTTPS/API; when the API is unavailable, rate-limited, or the manifest is incomplete, it stays failed and does not degrade to an unverified install. User settings, the existing install, and backups are preserved.

## PR #27 review and additions

The contributor's diagnostics, version comparison, status stamps, brief-contention retries, and rollback fixes are kept, plus:

- When the status read throws or returns an incomplete record, it is unknown and must not show green. An explicit `missing_file`/`na` is still distinguished from "no status returned".
- SemVer ignores build metadata; pre-release numeric fields compare as integers and support numbers beyond Number's exact range.
- On rollback, `node_modules` and `.git` that were not part of the backup are kept; if any move-back fails, that rollback is undone and an error is reported — do not leave only a retired directory while claiming success.
- Regular-file snapshot copies preserve rwx permissions so the CLI execute bit is not lost after rollback.
- A half-installed directory left by a failed new install is moved to an isolated location to keep diagnostic evidence; a directory that already existed beforehand is not deleted on a whim. The installer error still keeps the snapshot ID.

Boundary: automatic restoration of the entire dependency graph/lock file after a package-manager failure is not a transactional guarantee newly added here. The existing snapshot rollback capability is kept; a failure path that only restores the manifest must not be called a full dependency-graph rollback.

## #30: ordinary-task capability investigation

At present, "the model has become less intelligent" cannot be confirmed, and there is no evidence for "it inevitably interrupts thinking" or for the conclusion "you can only split the task or disable the plugin".

Observation of isolated ordinary tasks (no model calls, no touching the user's installation):

| Item | Observation |
| --- | --- |
| Project rules and memory carried by system sections | Removed when the corresponding filtering policy is enabled; kept when that filtering is off |
| Tool descriptions, skill catalog, ordinary user task fixtures | Both groups are kept |
| Default wait for questions, explicit 60 seconds | Current code keeps 120 seconds and 60 seconds respectively; no longer fixed at 1 second |
| Explicit unlimited wait | Still differs from native: currently capped at 300 seconds |
| Interjection | A real method-body regression test already exists; that does not prove the reporter's install has applied and loaded the new code |

**Where it is carried matters**: the rule loss above only proves the behavior of specific system sections, not that all workspace rules are lost. Message-type `agent-instructions` in DSH rc.2 and system sections are different paths. The user's version, policy, actual input, and host load state must be checked separately.

Follow-up model-level comparisons should fix the DSH/model version, reasoning level, tools, and the ordinary task repository; use a clean native copy and a plugin copy, alternate and repeat at least three times, and record completion rate, constraint following, repeated tool calls, elapsed time, and tokens. Turning off only the plugin is not a clean baseline, because host disk modifications may still be present.

Ask the reporter for: DSH and plugin versions, one ordinary task they can share publicly, the expected result versus the actual error, and whether they manually applied and reopened after the update. Do not request private prompts, full configuration, tokens, or the whole chat log. Until a reproducible sample is available, the investigation stays open and there is no promise that this maintenance change will improve model output quality.
