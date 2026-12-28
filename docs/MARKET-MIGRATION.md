# Installing or migrating Purge from the plugin market

For a first install, in DSH go to Plugins → Discover → Add index source, enter `https://kingcharleslzy-ai.github.io/dsh-purge/index.json`, search for `dsh-purge-community`, and check that the author is `kingcharleslzy-ai`. If you arrive from a third-party market, first check the version and install source shown on the card. If the card is out of date or the search finds nothing, add the index above directly. [Example of how to fill in the install dialog](INSTALLATION.md#install-addresses)

## How third-party markets follow stable releases

- **Integrating with the DSH index**: on each refresh, match the full package name `dsh-purge-community` and `repository.url` in the `plugins` of the index above. Choose a stable version compatible with the target host, and keep the `source.url`, full `source.commit`, and `engines` from **the same** version record. The catalog also has other plugins, so the first entry must not be taken as the community edition.
- **Showing a TGZ install button**: on refresh, read the tag from the [latest stable GitHub release](https://github.com/kingcharleslzy-ai/dsh-purge/releases/latest), pick the TGZ in that release whose name contains the same version number, and give DSH its full download URL. When the user specifies a version, use the matching tag. For a long-lived listing, link to the release page or re-resolve at refresh time; copying a command for one README version as a permanent entry will install an old package.
- **Keep a reproducible install source**: pass a pinned-version TGZ or a fixed commit to DSH. Writing `releases/latest/download/…` directly into a profile leaves a floating dependency, and pnpm may request it again when later installing other plugins offline. [Migration notes for existing floating dependencies](INSTALLATION.md#a-floating-download-url-in-an-old-profile-blocks-other-plugins-164)

## Old version installed: migrate directly, do not uninstall first

A market message saying "already installed as dsh-purge" does not mean the community edition is installed. Both packages use the same entry ID; forcing both on at once conflicts. Use the [README's macOS / Windows install entry](../README.md); it verifies the source and SHA256, backs up first, and then migrates the current profile. **Do not uninstall first, delete DSH_HOME, or clear your prompts.**

1. Confirm the target DSH, data directory, and profile. Run the installer's `--dry-run` (Windows `-DryRun`) to check; when the path is ambiguous, specify it explicitly. Do not copy another user's paths.
2. Drop dry-run and perform the migration. Other installs must finish first; there is no need to stop chats or auto-restart DSH.
3. The installer preserves prompts, rules, update preferences, permissions, other plugins, and old package files. It only switches the Purge bundle and recognized old-package `name` references; configuration values and comments are preserved.
4. After success, record `backup_id`. When convenient, the user manually quits and reopens and checks the loaded version; install, apply host patches, and restart are three separate actions, and the latter two are not automatic.

### Agent must note

- The official host's install rules are consistent, but third-party markets may add catalog filtering, duplicate-install protection, source conversion, and load verification. A plugin listed on the market's web page does not mean its `index.json` contains the plugin.
- No npm publication does not mean there is no install package. The standalone index is <https://kingcharleslzy-ai.github.io/dsh-purge/index.json>, and Git versions pin a full commit SHA. A missing third-party index entry should be fixed in its generator; do not fake npm metadata or weaken integrity checks.
- Migration recognizes only the standard entries `dsh-purge`, redteam, presets, store, and ui. Manual `insert`, unknown IDs, dynamic package names, and invalid YAML stay failed and restore dependencies; report the specific entry conflict, and do not delete parameters or blindly disable things to make the error go away.
- `migrated_references` is the number of package references actually rewritten. 0 does not mean failure: when there is no explicit old-package override, no configuration needs changing. After success, also check that the enabled list contains only the community package, that config composition has no duplicate IDs, and that user configuration values are still present.
- Roll back with `purge-community rollback <backup_id>`, which restores the old package entry and keeps current configuration values. Concurrent configuration changes, a corrupt migration record, or a failed restore must be reported explicitly with the recovery directory kept; the existence of a backup must not be taken as rollback success.
- On failure, request only the sanitized market name/version, DSH version, OS, install source, and error code; do not collect full prompts, secrets, configuration, or backups.

## Tests and boundaries

`scripts/check-market-migration-runtime.mjs <official CLI> <old tgz> <candidate tgz>` creates a fresh isolated home, performs real install, config composition, rollback, re-upgrade, and failure recovery, and checks private-content sentinels. It does not start the host or run the plugin apply, and it is not a full model-behavior test. It must be run on both Mac and Windows.

The third-party dsh-market's migration hint and community index generator need to be merged and released by their maintainers. Our new standalone installer can be used for migration first; updating Purge cannot change market interception logic that runs before Purge is loaded.
