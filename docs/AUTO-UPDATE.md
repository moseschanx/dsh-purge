# Update checks and automatic installation

The maintenance area has two independent switches: `autoCheck` (default true) and `autoInstall` (default false; if the legacy `autoUpdateOnStart=true`, that preference is kept). The check starts after a 30-second delay, and the interval `intervalHours` is an integer from 1–168 hours, default 6.

Turning off checking pauses installation but does not clear the install preference; these two are unrelated to `autoApplyOnStart`. Settings are saved in `$DSH_HOME/dsh-purge/update-preferences.json`; reading defaults does not write a migration file. Existing profiles, prompts, other plugin config, and channel locks are unchanged.

Automatic install targets only unlocked official community versions, keeping SHA256 verification, backup, and install-failure recovery. After the network check returns, the switch is read again; if it is now off or the plugin has been uninstalled, installation does not start. An install already started is not forcibly terminated, and the result is persisted after completion.

`update-status.json` records the check time, errors, available version, and pending-restart version. If the check fails or only a stale cache can be read, `hasUpdate` is `null` and `availableVersion` keeps the last confirmed value; the reason for this check is recorded in `error`. If the official GitHub latest release metadata is still readable, that version number is shown separately in the prompt; that information cannot confirm the install package. After a successful install, wait for the user to restart manually and pause the next automatic install; once a new process loads the corresponding version, clear the pending-restart marker. The update flow has no restart or client refresh action; the panel explicitly prompts for a manual restart.

Unknown fields, invalid intervals, or a corrupted preference file report an error; they do not quietly restore defaults and install. A failed check is retried in the next cycle, but does not pretend to be the latest version. A pinned version is not automatically crossed.

Verification includes lifecycle cancellation, request deduplication, switching off, partial updates, error messages, and settings retention. Real release package install/rollback uses the existing maintenance tests; it is not tested by automatically installing into a DSH the user is actively working in.
