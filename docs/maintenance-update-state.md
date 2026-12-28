# Update state leftovers and pending-restart determination (1.6.41)

## Root cause

The old scheduler only cleared the pending-restart record when `pendingVersion === runningVersion`. After auto-installing 1.6.33 and then upgrading straight to 1.6.40, 1.6.33 would remain there forever; the same stale record would also block later auto-installs. A single successful metadata check also once hid the install-failure notice when `hasUpdate=false`.

## The evidence now

- Running version: fixed when the module first loads; it does not change as packages are swapped on disk while the process runs.
- Disk version: read from the current profile's logical `node_modules/dsh-purge-community/package.json`; a package in the old pnpm store is not treated as the current install, and other profiles are not borrowed.
- Both equal: clear the old `pendingVersion/restartRequired`; keep `lastPendingVersion`, `pendingResolution`, install time, and failed-target records. Even when a lower version loaded after a rollback is running, the outdated waiting state can still be cleared.
- Both differ: show the actual disk version and running version and keep waiting for a manual restart. Applies to both upgrade and rollback. Only partial failure across multiple profiles for the same pending version can use the existing repair-and-retry path; it will not overwrite another manual rollback because of that.
- Version unknown, wrong package identity, missing or unreadable file: explicitly show a status-check error and pause auto-install. It must not be treated as "recovered" or used to hide the old record.
- Install failure and check failure are kept separately; a successful network check, no new version, or the restart itself cannot prove the failed target is fixed. Only a successful install retry clears the install error.

Startup and automatic checks migrate the state; the maintenance page GET only returns the view computed by the same rules and writes no settings or installs. Auto check/install switches, check interval, prompts, rules, permissions, and other plugins are unchanged. No patches are auto-applied and no restart is triggered.

## Users already stuck by the old version

An old process cannot obtain the new scheduler on its own. First use the maintenance page to manually install the official 1.6.41 (or the standalone installer); do not toggle the update switch repeatedly and do not delete the whole state directory. After installing, the user still needs to quit and reopen DSH once themselves. Old records are automatically checked and handled after the new version loads. On rollback the original auto-update switch is unchanged; to stay on an old version long-term, use the existing version-pinning option.

## Regression entry points

- `test/update-status.test.mjs`: cross-version, pending restart, rollback, read failure, install failure, and concurrent manual package swaps.
- `test/update-policy.test.mjs` / `test/update-recovery.test.mjs`: independent switches, retries, multi-profile partial failure, and failure recovery.
- Panel maintenance tests: running/disk version notice, unknown status, network and install errors shown at the same time; no install or restart is triggered.
- `scripts/verify-rollback-runtime.mjs`: install a package, roll back, re-upgrade, and inject failure recovery through the real DSH CLI; keeps loaded modules while also checking the pnpm logical install path and running version.

Acceptance uses only temporary profiles. Do not modify the user's update-preferences.json, prompts, proxy, or start/quit the user's DSH for verification.
