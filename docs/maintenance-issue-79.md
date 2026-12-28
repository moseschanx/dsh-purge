# #79 / #77: runtime link migration and error details

## Reproduced failure

When an older version created `app/runtime → ../runtime` in a flat directory, and the host layout later changed to `runtime/<process.arch>/primary-runtime/...`, the old link still survived but could not satisfy the CLI's flat loading path. 1.6.51 returns `runtime_conflict` for this; earlier flat detection returned `missing_runtime`. This is a rebuilt and verified failure path; it does not mean the reporter's system and directory layout were confirmed.

The backend's apply failure response includes `cli_repair`; the old front end kept only the overall error string, and the specific reason, launcher read/write errors, and recovery state were discarded. 1.6.54 shows these allowlisted fields while still keeping the HTTP error and original failure state, without exposing full config/prompts. Responses with HTTP 200 but an incompletely successful apply use the same detailed error format.

## Migration and recovery boundaries

- Migrate only the old link of the same installation's outer runtime; the current process architecture directory and pnpm loader must actually exist and resolve inside that runtime.
- First rename the old link to a unique `.dshpurge-link-*.bak`, then create the new link. Windows uses an absolute Junction, macOS uses a relative symlink.
- If creation/verification fails, preserve any new link separately and restore the old link; a restore failure explicitly returns `rollback_failed` and the backup location. Do not recursively delete links or any target files.
- Real directories, live links to other targets, external architectures/loaders, unknown architectures, permission and read failures are not resolved by overwriting or skipping. A target disappearing during the check must not be mistaken for a corrupted old link either.
- Backup success does not equal migration success; migration success does not equal the host having reloaded. The plugin does not automatically quit or reopen DSH.

## Reproduction and acceptance

The maintenance script `scripts/check-runtime-migration.mjs` may use only a new temporary CLI copy marked with `.purge-install-test-fixture`; the Mac copy must not contain `.app` or Info.plist identity. Arguments are the test copy path and the unpacked directory of a verified release package. It must run under `ELECTRON_RUN_AS_NODE=1` with the copy's own Electron.

The script first uses the old release package's real link function to create a flat link and run pnpm, then rebuilds the architecture layout. After verifying the old version fails, it injects link-creation and restore failures, checks the original link/backup/target content, then performs the new migration and real pnpm. Error injection is used only for failure branches; the filesystem and Electron/pnpm are executed for real.

Then run `scripts/check-install-lifecycle-runtime.mjs`: a fresh install with the real official CLI/pnpm, old package migration, community package and alias upgrade, rollback, upgrade again; inject validation failure after the real package manager transaction, and confirm the dependency manifest, lockfile, settings, and subsequent user edits are restored/preserved. The install does not start a host service, apply host patches, or test the model or preset dropdown.

This differs from full desktop UI acceptance: directory changes are manually rebuilt, the host auto-updater was not run, and the reporter's specific client, marketplace click, or preset disappearing after restart were not verified. HTTP error regression uses a real local HTTP service and a real front-end parser; responses are constructed diagnostic data, not real DSH apply API calls.

## What to collect from the reporter

No need to uninstall/reinstall. First verify the running plugin version, DSH release name/version, OS, and architecture; if it still fails after upgrading, provide the reason/code/recovery result from this detailed error, with paths redacted. Do not ask for prompts, full config, keys, or environment variables. The preset-disappears-after-restart issue remains independently open for confirmation; do not attribute it to the user not clicking "Apply" solely from the overall error.
