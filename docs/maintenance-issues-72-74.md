# 1.6.48: custom body protection and install aliases

## #72: body ownership cannot be guessed from keywords

The old version treated a body as the plugin default whenever it contained all three template markers, and even ignored `customized: true`. Saving could succeed, but a later startup sync or apply could replace the custom content with the default.

This version unifies the decision across startup sync, apply, and the default install path:

- Custom content that was explicitly saved is kept; retaining the template markers does not change ownership.
- Non-empty bodies with no state record, a corrupt state, or an unclear origin after manual editing are kept.
- The current default, and old defaults whose `customized: false` and body fingerprint exactly match the record, are still updated by the original logic.
- On a body read error, stop writing and return the error; do not treat the error as an empty file.
- "Reset default" is still an explicit action; it does not change the injection position, boost section, host patches, or existing switches.

Bodies already overwritten by old versions cannot be recovered automatically. First check the user's own saved drafts or local backups, restore only content you have confirmed, and do not restore an entire configuration that would overwrite later changes. Do not ask users to upload private prompts in a public issue. Old defaults whose origin cannot be confirmed are kept; if the user really wants the new default, they choose Reset default explicitly.

## #74: check the dependency name and package identity separately

Support `node_modules/dsh-purge-community`, and also the alias `node_modules/dsh-purge` whose actual `package.json.name` is `dsh-purge-community`. Only check the currently and explicitly selected profile, preferring its enabled bundle; do not substitute the old version in the running process for the disk version, and do not scan other apps or global installs.

A missing package, identity/version mismatch, unreadable package, or multiple different enabled copies still report an error. When two different copies are both unselected, ambiguity is preserved as well. The real upstream `dsh-purge` is not passed off as the community edition. A custom third dependency name is outside this automatic migration's support; the error must not be made to disappear by deleting dependencies or faking versions.

The YAML parser resolves from the verified package's real physical path, covering pnpm's isolated dependency layout. Backups record both the dependency name and the actual package name; rollback installs under the original dependency name and restores the corresponding bundle and known configuration references, preserving prompts, other settings, and content the user added after the backup. Old backup formats remain readable.

Old versions stop auto-install when they have `reconciliationError`, so you cannot just wait for them to upgrade themselves. Use the new standalone installer to upgrade in place; no uninstall, lock-file deletion, or state-file clearing is needed. After installing, the user schedules a manual restart; the current process is still the old code. Rolling back to 1.6.47 or earlier brings back the old body-determination defect as well; files preserved when the rollback completes do not mean the new protection is in place after the old version reloads.

## Verification methods and boundaries

- `test/prompt-preservation.test.mjs`: save, startup sync, apply, old-default migration, missing/corrupt state, manual editing, explicit restore defaults, read failure.
- `test/installed-package.test.mjs`: standard name/alias, pnpm physical path resolution, multiple copies, missing selected entry, wrong package identity, and alias backup.
- `scripts/check-alias-install-runtime.mjs`: uses an explicit Mac CLI-only copy or an idle Windows test copy with a fresh home, installs both names through the real DSH CLI/pnpm, performs auto-upgrade, manual snapshot rollback, re-upgrade, install-failure recovery, and rollback-failure recovery, and compares user data byte for byte. Mac inherits the system write sandbox and is prohibited from writing to the production app and the user's DSH data.
- CI's `scripts/check-npm-alias-runtime.mjs` reuses the same scenario on an isolated official npm host and does not use the production profile.

These tests do not start the desktop app, auto-apply host patches, or call a model, and an installation pass is not presented as verification of all model behavior.

## Actual pre-release record

Isolated copies on Mac and on Windows 11 4090 both used Electron 44.7.0 / Node 24.21.0 and completed 1.6.47 → 1.6.48 with the official DSH CLI/pnpm; both install names passed upgrade, rollback, another upgrade, install-failure recovery, rollback-failure recovery, and byte-for-byte body preservation. Windows hit connection resets and timeouts reaching the official npm registry, then completed the real install from the existing dependency cache; this does not mean that machine's online download path has recovered, and the proxy was not modified.

Local full regression: 360 items, 348 passed, 12 skipped because they apply only to other platforms, 0 failed; UI, docs, client build consistency, and packaging smoke all passed. Cloud runs separately cover the three-platform installer and official npm host tests; the final state is whatever PR #75's check record shows.
