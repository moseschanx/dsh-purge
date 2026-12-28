# Installation, upgrade, and troubleshooting

Current version **1.9.5**. For users and for agents helping with installation. Supported installer environments: Linux CLI/Web; macOS Desktop; Windows 11 PowerShell 5.1/7. Full Windows host patch and UI acceptance is separate from installer tests; a passing install does not mean all features work.

## Before installing

- Confirm user authorization, read the actual DSH version and app path, and open it once first to initialize the profile.
- Default data directory `~/.dsh`; old Desktop CLI default profile `desktop`; new desktop shells with a standalone `@deepseek-ai/dsh` CLI and CLI/Web default to `web`. Different directories/profiles must be specified explicitly; another instance must not be chosen automatically.
- Keep running tasks; installation does not stop processes or auto-restart. The user manually reopens after tasks finish.
- No administrator privileges or global Node/pnpm are needed; the Desktop entry uses the application's Electron runtime and CLI. For permission problems, check the paths first; do not blindly escalate privileges.

<a id="android-profile-access"></a>

### dsh-go phone local engine reports EACCES

The phone local engine reads and writes the profile with the identity Android assigned to the app. The `root` shown in a proot terminal may be an emulated identity. The real root on the Android host can write files that only it can read, so the install command succeeds while the app cannot read its own `package.json` on the next start. Use plugin management inside the app, or operate from that app's own terminal. When the phone connects to a computer over SSH, the profile to check is the one on the computer.

On `EACCES`, check the profile named in the error in **the app's own terminal**. Below is a read-only check for the default web profile; when using another profile, change the final `web` to the actual name.

```sh
profile="${DSH_HOME:-$HOME/.dsh}/profiles/web"
ls -ldn "$profile" "$profile/package.json" "$profile/node_modules/.bin" "$profile/.plugin-manager"
if [ -r "$profile/package.json" ]; then
  echo 'package.json is readable by the current identity'
else
  echo 'Check the paths above, directory traversal permissions, and file ownership'
fi
```

The numeric UID shown by proot may also be mapped; trust the actual read result as the app identity. If the error is `rename`, also check whether the parent directories listed in the error allow the app to write and traverse. A missing optional directory alone does not prove a permission problem. Keep the original paths and error codes, and avoid recursively changing permissions for the whole app data directory.

<a id="install-addresses"></a>

## The three addresses in the install dialog

| What you are doing | DSH field | What to enter |
| --- | --- | --- |
| Finding the plugin in Discover | Add index source | `https://kingcharleslzy-ai.github.io/dsh-purge/index.json` |
| Installing directly under Add plugin | Package name or address | Open the [latest stable release](https://github.com/kingcharleslzy-ai/dsh-purge/releases/latest) and copy the download link for the versioned `dsh-purge-community-<version>.tgz` from Assets |
| Downloading plugin dependencies (such as `yaml`) | Install source (npm registry) | Usually leave the original value; the public npm source is `https://registry.npmjs.org/`, and users of a private source keep their working configuration |

When you click Install from a market card, DSH already knows which plugin to install, so you do not need to fill in Package name or address again.

**If the log shows `ERR_PNPM_FETCH_404` with the request path `github.com/…/yaml`**, pnpm is querying a GitHub repository for an npm dependency. Even when the market card's repository and version are correct, DSH may still be using the custom source selected last time in the install dialog, or the host's configured preferred source.

To retry, open Plugins → Add plugin, paste the TGZ download link from the table above into Package name or address, expand Install source, select the official npm source or a working private npm source, and submit. If it still fails, keep the host, path, and status code of the first failed request for troubleshooting, with credentials removed. A failed download of the Git repository or the TGZ itself should be investigated at the corresponding address.

## After an upgrade: application: failed and a missing module export

When upgrading from an old version to 1.7.27, if the log shows `failed to import` and names a missing `resolveWithinRoots` or `manualApplyProfileError`, check the install state and the running state separately. `installed=true` and `enabled=true` in the plugin list only mean the package is registered and selected. Even if the new process can import all entry points, the running host may still hold the old modules.

1. Wait for the install command to finish and keep the first error. If the installer reports a download, verification, or write failure, handle that error first.
2. After installation, save your work first. Fully quit the corresponding Desktop or stop that Web instance, then start it once with the same profile. Refreshing the web page alone does not restart the background service.
3. Check the host log from this start to confirm there is no repeated import error and that the Purge panel opens and reads status. There is no need to re-apply, delete the profile, or clear dependency directories.
4. If the new process still fails, keep the host version, the plugin versions before and after the upgrade, the install entry, and the first import error and file location. Sanitize personal directories; do not submit secrets or full configuration.

## Manual source directory

After downloading the Source code ZIP from GitHub or cloning, enter the directory that contains both the plugin's `package.json` and `package-lock.json`. Run the following two commands there with Node.js and npm, and only after both succeed select this directory in DSH. The outer extracted directory of a downloaded ZIP may have one more subdirectory of the same name.

```sh
npm ci --omit=dev --ignore-scripts
node --input-type=module -e "await import('./lib/index.js'); console.log('Plugin entry loaded successfully')"
```

The source archive does not include runtime dependencies. If the error names a missing `yaml`, first check the working directory and npm's exit status. For other module or syntax errors, keep the original error. Dependencies are resolved by the package manager when adding a release TGZ through the official CLI.

## Web upgrade and rollback in a pnpm source workspace

When starting from the workspace, first check the running process's entry, `DSH_HOME`, and profile. The workspace package name should be `@deepseek-ai/dsh`; read the `bin.dsh` declared in its `package.json`. A link that resolves to `apps/cli` is a normal layout. The revision uses that package's entry for upgrade and rollback.

If an old version shows "cannot locate the CLI of the current DSH instance" in the panel, first run the official CLI from **the same workspace** to add a new release package with a verified SHA256 to the current profile. For example, for the rc.2 layout in the report, run `node ./apps/cli/lib/bin.js plugin --profile web add ./dsh-purge-community.tgz` in the workspace root. This assumes the file is a verified local release package and the terminal's DSH_HOME matches the running service; for other layouts, substitute the actual bin and profile. Wait for the user to manually restart the service, then accept panel upgrade and rollback.

## New desktop layout and update mirror (1.6.75)

On Windows, both `DSH Desktop.exe` and the old `DeepSeek Harness.exe` can be candidates; the in-package CLI identity still has to be verified. The new layout reads the entry from `bin` in `@deepseek-ai/dsh/package.json` and uses the same install's `harness-node-entry.mjs`, packaged pnpm, and lock-recovery launcher. Do not install global pnpm or pick another DSH just to work around "pnpm not found". When multiple candidates coexist, specify with `-DshExe`. Always specify a custom profile with `-Profile` / `--profile`; stop if initialization is missing instead of moving user data to guess a match.

`sealed_host: true` means a host was identified inside `app.asar`, not yet a writable unpacked directory. Diagnostics no longer treat it as "no host", and do not hand a virtual archive path to direct file writes. When an existing unpacked directory is damaged, missing or read failures continue to be reported.

The plugin's Update channel can save an optional HTTPS mirror prefix, such as `https://gh-proxy.org/`. The mirror covers release queries, raw metadata, and package transfer; the GitHub token is not sent to the mirror, including redirects initiated by the mirror. A proxy and a mirror can be used together; they only affect plugin update requests and do not change the system or model proxy. Clearing the mirror disables it; when an old configuration does not declare this field, `PURGE_GH_MIRROR` remains supported.

**A mirror is not a verification source**: installation still needs to get the release digest through the official GitHub API, and for old releases reads the official SHA256SUMS when necessary. GitHub can be reached through the existing update proxy. When official verification is unreachable, stop; do not accept a mirror's self-reported digest or disable TLS or SHA256. The first-install script's download path is separate from the in-plugin update channel; do not claim that a not-yet-installed plugin can read its update settings.

## First distinguish the official entry from the community installer

- **DSH official way**: the plugin UI's install confirmation dialog, or `dsh plugin --profile <actual-name> add <package-source>`. It manages profile dependencies and bundles; a third-party market provides the catalog, and the host still performs the install.
- **Purge community installer**: this repository's `scripts/install.sh` / `scripts/install.ps1` plus bootstrap. On top of the official CLI it adds release download/SHA256, persistent archives, snapshots, old-package migration, and failure recovery; it is not a DeepSeek official script.
- For a first install either is fine; if `dsh-purge` or the split panel is already installed, use the community installer to migrate and avoid duplicate entries. Do not uninstall first, and do not install a same-name npm package.

Official sources: [CLI and bundles](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md), [plugin market](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md).

## Copyable commands and prerequisites

[The README's installation section](../README.md#install) gives macOS, Windows, and Linux commands starting from download, plus the official CLI command for a pinned release TGZ. They do not require cloning this repository. Do not paste repository relative-path commands to a user who has no source directory.

macOS expects `/Applications/DeepSeek Harness.app` by default. Use `DSH_APP` (pointing to the `.app`) for a custom install location and `DSH_HOME` for a custom data directory; pass the same `--profile=<actual-name>` in both calls. Windows supports `-DshExe` (full path to the actual exe), `-DshHome`, `-Profile`, and `-Version`. If the path is ambiguous, stop and specify it; do not guess another copy. The macOS installer reads the XML or binary plist through the system `plutil` and requires `CFBundleExecutable` to be a valid file name inside the bundle; missing, corrupt, out-of-bounds paths, or symlinks report an error and do not fall back to a guessed executable. A renamed app can be chosen explicitly with `DSH_APP`. App identity is based on the DSH host package and CLI files, not on the window name or merely having `app.asar`. This is layout verification, not signature or publisher authentication.

`--dry-run` / `-DryRun` checks the profile, locates the CLI, downloads the release package, and verifies SHA256; **it does not run pnpm, migrate, roll back, or perform full startup verification**. Remove the flag for an actual install. By default it reads the latest stable Release; to pin this release, specify the same published version number in both calls (shell `--version=`, PowerShell `-Version`). Entry scripts and bootstrap still come from this repository's master; the version parameter should not be interpreted as pinning every downloaded script.

After a real install, check the exit code, returned version, `backup_id`, the target profile's dependencies/bundle and package entry; an existing process still running old code does not mean the install failed. Leave processes alone; the user manually reopens when convenient and then checks the running version.

### Linux CLI / Web

Verified on CachyOS x86_64, DSH 0.2.1-rc.2. From the repository run `sh scripts/install.sh --dry-run`, verify the source and SHA256, then drop `--dry-run` to install. By default it uses `node` / `dsh` from PATH and the `web` profile; you can set `DSH_NODE`, `PURGE_DSH_CLI`, `DSH_HOME`, and `--profile=<name>`. With an existing Linux Electron desktop app, set `DSH_APP` explicitly and the default profile becomes `desktop`.

To install unpublished code from this branch, pack first, then use `--archive=/absolute/path/package.tgz --sha256=<expected digest>`. A local package is also verified for package name, version, and repository identity; installing dependencies still needs the network or a cache. Full commands are in [the README's Linux install entry](../README.md#linux--cli--web).

When the system npm directory is not writable, the installer keeps the original install and copies the whole host to the user directory; only after the plugin migration succeeds does it create or switch `~/.local/bin/dsh`. A failed migration keeps the original entry; the inactive copy is reused for retries. If the entry is modified concurrently, stop and do not overwrite the user's command. Exit the old service, start it with that entry, and then apply patches; refreshing the web page does not switch the entry. Existing unrelated launchers are not overwritten, dry-run does not copy the host, and `/usr` permissions are not changed. After updating the system DSH, explicitly select the new system CLI and rerun the installer to create a new copy.

## Installer commitments and boundaries

1. Download only from this repository's stable GitHub Release, with limits on redirect sources, download size, and wait time.
2. SHA256 matches only the downloaded version package; a stable alias in the manifest does not need to be downloaded. Duplicate entries or a mismatch stop.
3. Before unpacking during a real install, check file paths and verify package name/version/repository, then invoke the release-package migrator. dry-run ends after SHA256 verification and does not execute these install stages.
4. The migrator takes a snapshot first, saves the package in a persistent directory, and only then hands it to the DSH CLI, so later resolution does not point at a cleaned-up temporary file.
5. Existing prompts, rules, and other plugin configuration are not rewritten; Purge's dependency version and enabled entry are updated, and the profile lock file is maintained by the DSH package manager.
6. A non-zero exit code is a failure; temporary downloads are cleaned up and persistent snapshots are kept. It does not auto-apply or restart DSH.
7. After unpacking on Windows, it verifies and fixes the desktop CLI's runtime path and removes old junctions verified to point at the same install. macOS and Linux continue to use relative links. Other targets or incomplete real directories report a conflict. See the previous section for the user-copy/launcher behavior when a Linux system host is read-only. Do not promise that "the installer never writes to host directories".
8. SHA256 corresponds to the Release TGZ; entry scripts and bootstrap are downloaded over this repository's HTTPS master and have no independent signature guarantee.

## Issue #7: missing version on a mirror

Log signature: `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, with the only failure being `@dsh-ops/bash-win32-x64@<version>`, explicitly because of `version not present in registry manifest`.

At investigation time the official npm registry had 0.2.1 while npmmirror's metadata lacked that version. This state can change, so do not permanently assume the mirror is missing it; the installer checks the official metadata live each time this error occurs.

The recovery scope is narrow: read the current profile's effective source; only when that scope or the default source is explicitly `https://registry.npmmirror.com/` and the official response has the complete package name, version, publish time, SHA512, and tarball source, add `--config.@dsh-ops:registry=https://registry.npmjs.org/` for this CLI invocation and retry once. Other dependencies keep the original source; `.npmrc` is not written. pnpm still checks publish time, integrity, and trust policies on its own; a package existing officially does not mean installation is necessarily allowed.

Private/unknown sources do not fall back; genuine "published too recently", integrity/trust errors do not fall back; if the official query or the retry fails, stop and do not keep guessing.

A first install from the market JSON runs DSH's package manager first, before the plugin is loaded, so the in-plugin fix cannot be used. Retry by choosing the official npm source in DSH's install dialog, or use this version's standalone installer. Swapping the tarball directly may still fail during host dependency verification. Do not claim we have modified the official DSH installer.

`HEAD https://github.com/... UND_ERR_DESTROYED` is a GitHub network problem. Keep the full sanitized log to distinguish errors; switching npm sources does not guarantee fixing the GitHub connection.

## Startup warning: Cannot find package 'dsh-purge'

The host at startup, or the panel, reports:

```
dsh: warning: 1 entry did not activate
dsh-purge (dsh-purge): failed to import
Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dsh-purge' imported from <profile>
```

This error means the current profile cannot resolve some entry reference; **the error text alone does not prove a duplicate configuration**. Copying the historical standalone-package example from the archived upstream README may leave a manual entry pointing at the old package name; an uninstalled dependency, a dead link, a wrong profile, or a bundle that is not enabled can also cause an import failure.

Troubleshoot in this order; do not uninstall/reinstall or batch-delete by name prefix:

1. Confirm the reporting process's DSH, home, profile, and actually enabled bundle. Check the profile's dependencies, the actual package's `package.json`, and whether link targets exist. The community package name is `dsh-purge-community`; the historical dependency alias `dsh-purge` is also supported when it actually resolves to the community package, so **do not delete it just because of the alias**.
2. Before modifying, back up that profile's `cordis.patch.yml`, `package.json`, and existing lock file. Keep the full error, entry ID, and resolution path for checking, and sanitize before sharing logs.
3. Only when you confirm that the bundle already provides the entry and the profile manually inserted the same entry, migrate that one duplicate. Merge the original entry's **entire `config` (including prompts, unknown fields, and explicit false/empty strings)** into the same-ID profile configuration override; on a same-name field conflict, let the user decide which value to keep and do not overwrite with a default. If the original entry has other entry fields whose meaning you cannot confirm, keep and report them; do not discard them on a whim.
4. After confirming the configuration is preserved, remove only the one confirmed duplicate insertion. An `insert` container may contain other plugins and must be kept; remove the empty container only when it becomes empty. `dsh-purge-redteam*` and similar are legitimate bundle entries; **do not delete by prefix**, and do not directly edit the bundle source files inside the installed package.
5. If the entry exists only in the bundle, add a configuration override by the same `id` in the profile, without adding `insert` or `name`. Below is only a structural example; the actual migration must use the user's original full configuration and must not copy the example values to overwrite:

```yaml
- id: dsh-purge
  config:
    autoUpdateOnStart: false
```

6. After checking the final effective entry, dependency resolution, and preserved configuration, let the user choose when to fully quit and reopen DSH; do not auto-restart. If it still fails, use the full exception to distinguish dependency, link, profile, or service failures; **do not assume there is still a duplicate entry and keep deleting**. When in doubt, stop migrating and keep the backup and the scene.

The installer still refuses to migrate manual entries it cannot judge safely and keeps the configuration; this document adds no automatic config-deletion logic. For more detailed configuration merging, see [maintenance notes](maintenance-issue-53.md).

## Failure, backup, and rollback

- Record the failure stage, DSH/plugin versions, profile, download source, and backup_id; hide usernames, private addresses, and tokens.
- A download/verification failure has not run migration and should not have changed the install. A migration failure keeps the snapshot; do not delete the backup first.
- `purge-community backup` backs up explicitly; `purge-community rollback <id>` verifies the snapshot and then rolls back plugin code and entry while keeping current user content. The original lock file is kept in the snapshot for reference; do not blindly overwrite other plugins' new dependencies.
- If a failure leaves the plugin unable to start, use the verified release package's `bin/community.js rollback <id>` with an explicit current CLI/home/profile. See [maintenance docs](MAINTENANCE.md).
- Generic "fix" actions are forbidden: deleting all lock files, clearing the whole global cache, disabling minimumReleaseAge/trust/integrity, switching the global source, auto-restarting, or auto-reapplying host patches.

<a id="cli-rollback"></a>
## CLI rollback and command location

Rollback restores an existing plugin version from the snapshot; it is not an uninstall. An empty snapshot before the first install has no Purge package to restore, and the CLI reports an explicit error; do not describe it as "one-click back to uninstalled". Only snapshots of upgrades/migrations of an existing version are used to restore the old version.

When the panel is available, prefer the backup under "Purge → Status → Local backups" and confirm the record corresponds to this install. When the panel is unavailable, run the CLI installed in the current profile as below. `purge-community` is a bin inside the profile and is not guaranteed to be on the global PATH; **do not run `npm install -g` to get the command**.

CLI/Web (macOS, Linux; with Node ≥18 and that instance's `dsh` command; red-team tools also need ≥22.5):

```sh
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_PROFILE="${DSH_PROFILE:-web}"
export PURGE_DSH_CLI="$(command -v dsh)"
node "$DSH_HOME/profiles/$DSH_PROFILE/node_modules/dsh-purge-community/bin/community.js" status
```

`status` returns the `backups` array in the maintenance state. After picking an `id` that actually exists, replace `status` at the end of the same command with `rollback "<actual backup ID>"`; do not use an example ID or another instance's ID. After rollback, check the version and bundle and keep user configuration added since the rollback; the old process still needs the user to reopen it manually.

macOS Desktop (the example below is for an install whose executable is still called `DeepSeek Harness`; for a custom app path, change `DSH_APP` first, and a renamed executable must use the verified name from that app's plist; do not guess another install):

```sh
export DSH_APP="${DSH_APP:-/Applications/DeepSeek Harness.app}"
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_PROFILE="${DSH_PROFILE:-desktop}"
ELECTRON_RUN_AS_NODE=1 "$DSH_APP/Contents/MacOS/DeepSeek Harness" "$DSH_HOME/profiles/$DSH_PROFILE/node_modules/dsh-purge-community/bin/community.js" status
```

After picking a backup of this instance, replace `status` at the end with `rollback "<actual backup ID>"`. This uses Electron's Node mode to run maintenance commands without opening or restarting the DSH window. If the original install is damaged, first download and verify a release package per the README, unpack it into a kept recovery directory, and replace the plugin script path above with its `bin/community.js`; do not point at another home.

Windows Desktop: determine the exe from the installer's error message or the actual install location; below you only need to fill in the real path on the first line. Explicit process waiting is used here; `$LASTEXITCODE` after `& exe` cannot tell whether a GUI-subsystem program has finished.

```powershell
$DshExe = Read-Host 'Enter the full path to the current DSH exe (without quotes)'
if (-not (Test-Path -LiteralPath $DshExe -PathType Leaf)) { throw 'DSH exe does not exist' }
$env:DSH_HOME = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$env:DSH_PROFILE = if ($env:DSH_PROFILE) { $env:DSH_PROFILE } else { 'desktop' }
$PurgeCli = Join-Path $env:DSH_HOME "profiles\$env:DSH_PROFILE\node_modules\dsh-purge-community\bin\community.js"
if (-not (Test-Path -LiteralPath $PurgeCli)) { throw 'Community CLI not found in the current profile; use a verified recovery package as described' }
$PurgeLog = Join-Path $env:TEMP ('purge-status-' + [guid]::NewGuid().ToString('N'))
$PreviousElectronMode = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    $p = Start-Process -FilePath $DshExe -ArgumentList @(('"' + $PurgeCli + '"'), 'status') -Wait -PassThru -NoNewWindow -RedirectStandardOutput "$PurgeLog.out" -RedirectStandardError "$PurgeLog.err"
    Get-Content -LiteralPath "$PurgeLog.out", "$PurgeLog.err" -Encoding UTF8
    if ($p.ExitCode -ne 0) { throw "Maintenance command failed: $($p.ExitCode)" }
} finally { $env:ELECTRON_RUN_AS_NODE = $PreviousElectronMode }
```

Pick a backup ID from the output; change `'status'` in `-ArgumentList` to `'rollback', '<actual backup ID>'` and run the same block. Accept only a backup ID of this instance from the output; do not copy the example. If the CLI is broken, use the verified recovery package's `bin/community.js` while keeping the current instance's exe, home, and profile. Do not restart on the user's behalf.

## Development acceptance

`node --test test/install-registry.test.mjs test/bootstrap-install.test.mjs` covers normal install, exact-error retry, private sources, mixed errors, missing official metadata, network failures, SHA256 stable alias, temporary paths, and subprocesses. `test/install-windows.ps1` verifies entry parameters, paths, exit status, and environment restoration under Windows PowerShell 5.1 and PowerShell 7. CI runs installer tests on Linux/macOS/Windows. Migration/rollback with a real DSH isolated profile is recorded separately; none of these tests replaces full Windows DSH UI/host patch acceptance.

## Historical Windows real-runtime regression

The official Desktop is a GUI-subsystem exe, so the PowerShell call operator is not enough to prove installation finished. The installer waits for the process with Start-Process and only deletes the temporary script after reading the actual exit code and UTF-8 output. CI adds a delayed-read bootstrap GUI-subsystem test to prevent false success and MODULE_NOT_FOUND again. Production installs do not need a .NET compiler; the GUI test program is compiled only by development/CI.

A historical version verified download/checksum, install, snapshot, rollback, and settings retention on real Windows 11 Pro (build 26300) using the validly signed official Desktop 0.2.1-rc.2 runtime, a separate app copy, DSH_HOME, and user-data-dir; PowerShell 5.1/7 regression passed. This evidence does not mean login, the full UI, or all host patches have been accepted. See [the 1.6.10 record](releases/1.6.10.md).

1.6.14 fixes the lost macOS CLI execute bit and adds read-only host-status. For this version's test scope see [the 1.6.14 acceptance record](releases/1.6.14.md); do not present historical Windows desktop acceptance as a full UI acceptance rerun in this version.

## 1.6.29: rollback and network

Panel rollback installs from the archive and verifies that the new process loads it; on failure it restores the dependency graph from before this round. The update proxy applies only to plugin requests and does not change the system; the token is sent only to the GitHub API. Environment variables must be inherited by the actual host process. A broken link from an old version can be recovered through a standalone entry using a verified new release package; do not delete user settings or the global cache. For limits and measured methods, see [maintenance notes](maintenance-issues-34-35.md).

## 1.6.39: slow-network updates and audit ownership

The archive budget uses `PURGE_DOWNLOAD_TIMEOUT_MS` (default 180000, range 30000–900000); the optional `PURGE_GH_MIRROR` transfers only the community TGZ, and if the official digest is unavailable it stops. A container root home needs an explicit service UID/GID; do not widen permissions or change the global proxy. Full steps, variables, and test boundaries are in [maintenance notes](maintenance-issues-44-47.md). No auto-restart.

## #52: download failure and the fallback channel

The new standalone installer reports `[download] stage=archive host=github.com transport=fetch attempt=1/3 code=…`. At most two fetches and one system curl; source, certificate, and SHA256 are not relaxed because of this. Re-download the entry script and run dry-run first; keeping only the failing stage and error code is enough, and do not paste proxy passwords, full environment variables, or signed download URLs. See [download diagnostics](maintenance-issue-52.md).

## 1.6.41: update status verification

The running version and the current profile's disk version are checked separately; an old pendingVersion does not represent the current install. Unknown versions or read failures keep warning, and install failures are not hidden by a successful check. When an old version is stuck, manually install the new version first and have the user quit and reopen once; do not delete settings, change update switches, or auto-restart. See [state migration and test notes](maintenance-update-state.md).

<a id="isolated-acceptance"></a>
## Isolated acceptance of the install commands (2026-10-23)

PR #78's candidate package adds five real CLI lifecycle acceptances: official first install, community bootstrapper first install, original-version migration, community-edition upgrade, and old-alias upgrade; each also tests rollback, another upgrade, failure recovery, and retention of later user changes. The execution method, candidate package digest, and uncovered scope are in [the PR #78 install integrity record](pr78-runtime-integrity.md). These results do not replace market UI, cold-cache download, or host feature acceptance, nor do they eliminate the target-identification issue still unresolved in that PR.

Maintainers use `scripts/check-install-instructions-runtime.mjs` to verify this document's installation protocol. It requires an explicit test runtime, the official CLI from the same copy, the old-version archive, the verified release archive, and a test root directory; it does not accept the production app as the macOS test runtime.

```sh
node scripts/check-install-instructions-runtime.mjs "$TEST_RUNTIME" "$TEST_DSH_CLI" "$LEGACY_TGZ" "$RELEASE_TGZ" "$TEST_FIXTURE_ROOT"
```

This is a **development acceptance command**; the variables must be real paths to test resources, not a user install command. Windows uses a separate Desktop copy, and the root directory must have a `.purge-install-test-fixture` marker; the test does not start a desktop window. On macOS, first run `node scripts/prepare-install-cli-fixture.mjs "/test-source/Contents"` to create a command-line copy, then use the output path. The source should be a prepared test host; do not unpack the production app.

macOS does not copy the top-level `Info.plist`, does not create a `.app` path, and does not launch through Finder, `open`, or LaunchServices; it only applies a separately identified local development signature to the newly created test executables, without modifying the production app or system security policy. The acceptance script uses the OS sandbox to prohibit writing to `/Applications`, the default `.dsh`, DSH's Application Support, and log directories, and all install subprocesses inherit that restriction. Do not use a "read-only production runtime" option to fall back to running the user's DSH. If the test is blocked by the system, stop checking the test copy; do not remove the production app's quarantine attributes, re-sign the production app, or ask the user to reinstall.

This acceptance run: macOS / Windows 11, Electron 44.7.0, DSH CLI 0.2.1-rc.2, community edition 1.6.47, old package 1.1.71. Both platforms cover official CLI first install, the downloaded community installer's dry-run and real install, old-package migration, snapshot listing and rollback, check the package version, bundle, and configuration content before and after migration, and verify that rollback keeps user configuration added after installation. Each scenario uses a fresh `DSH_HOME` and a `web` profile that the CLI can initialize; this verifies the CLI/runtime carried by Desktop and the installer paths, and **does not mean desktop login, market click flows, or host patch features were tested this round**. Real users' Desktop profiles still use `desktop`; do not copy the acceptance profile.

### App location boundaries (PR #78)

When a target explicitly specified by `DSH_APP` / `DSH_EXE` fails verification, it stops and does not switch to another app. Maintenance code does not traverse mounted volumes, the working directory, or arbitrary argument parent directories; for a custom install, provide the actual path. When auto-discovery is explicitly requested, known default locations and system registrations may still be queried, but multiple valid targets require the user to choose.

A per-architecture runtime directory is selected by the executing process's `process.arch`, without guessing across architectures. On Windows, the unpacked CLI uses `resources/runtime` under the same install or its architecture subdirectory directly. Relative links on other platforms point directly at a valid architecture subdirectory. An existing real directory or a link to another valid directory is kept; a conflict reports an explicit error and is not overwritten automatically. Measured scope and reproduction steps are in [the PR #78 acceptance record](pr78-runtime-integrity.md).

### Windows in-place upgrade (#413)

**Migrate first, then upgrade DSH.** On an unpacked desktop with an old Purge installed, first update to a version containing [PR #416](https://github.com/kingcharleslzy-ai/dsh-purge/pull/416), click Apply once, confirm the status page shows no old junctions or migration errors, and then fully quit as prompted. Updating only the plugin files does not guarantee old junctions are removed. Check this too before manually overwriting with the official installer.

An old absolute directory junction still points at the new directory after the installer moves the old one. On managed Windows x64, upgrading from 0.2.2-rc.5 to 0.3.0-rc.1 in place with the official signed installer: the group that kept old junctions had an empty new runtime, while the migrated group and the no-junction group both kept 6200 files and the pnpm entry. This comparison used the installer's update parameter and did not operate the in-app update UI.

[#280](https://github.com/kingcharleslzy-ai/dsh-purge/issues/280) and [#345](https://github.com/kingcharleslzy-ai/dsh-purge/issues/345) additionally verified 0.2.1-rc.2 → 0.2.2-rc.5. An absolute junction generated by an old Purge, even if it remains only in a timestamped backup directory, can cause the new pnpm to appear and then be cleaned away. Directories included in the check include `app.dshpurge-prev-<millisecond timestamp>` and `app.dshpurge-failed-<millisecond timestamp>`. Migration only removes old junctions verified to point at this install's runtime, keeping backup directories and other files. After the installer returns, the Node and pnpm entries are checked as well.

If an empty directory has already appeared, on supported Windows x64 versions go to "Purge → Status" to confirm the runtime repair, then click Apply. If the plugin cannot even be installed, check old junctions first, then restore with the official signed installer of the same version and architecture. The user cache may still belong to the previous version; do not junction it into the install directory.

**Fully quit and restart DSH before starting the desktop update (#418).** If the old installer handoff module was loaded during this start, the process still uses the old code after a hot plugin update.

**Also check junctions inside the runtime before upgrading.** Even without an `app/runtime` junction, `runtime/primary-runtime`, `dependencies/node`, or `dependencies/pnpm` in the old install directory may point at the user cache. Before handing off to the Windows official updater, Purge checks the runtime tree in the install directory, the unpacked directory and its backups, `app.asar.unpacked`, and the `app.dshpurge-next*` staging directories. The last two kinds are checked only; junctions are not removed automatically. When an internal link, unknown target, or read failure is found, the scene is kept and the handoff is blocked. Record the error path and version, confirm the junction target, and never recursively delete or directly overwrite the install. Manually running the installer does not go through this check.

When pnpm is missing, the handoff only removes old junctions if all junctions to remove point at a verified empty real directory inside this install (`resources/runtime` or its current architecture subdirectory). If it fails midway, follow the prompt to check the remaining paths, resolve busy or permission issues, and retry; already removed junctions do not need to be recreated. This step does not rewrite the CLI or rebuild the cache. When no update is available, first confirm the old junctions are safely removed, then restore the runtime with the official signed installer of the corresponding version and architecture.

### A floating download URL in an old profile blocks other plugins (#164)

The symptom is that when installing another plugin, the address pnpm complains about is Purge's `releases/latest/download`. Disabling on the plugin page only changes the load state; the profile dependency still participates in resolution.

After obtaining a release package containing this fix and verifying SHA256 as above, use the package's unpacked `bin/community.js migrate <verified local tgz path>` to migrate the original profile. Keep the original DSH_HOME and DSH_PROFILE. The migrator replaces old floating addresses recognized by this project with a local persistent archive; a disabled plugin stays disabled. A failed migration restores the original manifest; keep the error for diagnostics.

### Windows official desktop update handoff (main branch)

After confirming the official desktop update from DSH, the community edition looks for the handoff helper in the desktop and web profiles, supporting both package names `dsh-purge-community` and `dsh-purge`. For an ordinary single-file update, it first compares the SHA512 provided by the official updater, the target version, and DeepSeek's Authenticode publisher, waits for the desktop to exit normally, then runs the installer. The whole process does not automatically rewrite the updated host.

The release TGZ must contain `lib/official-installer.exe` generated by the Windows build job and a matching SHA256 manifest. The helper uses .NET Framework and Windows PowerShell 5.1 system commands to verify the signature and wait for installation to complete; it does not load PowerShell script files or change the execution policy.

Only an unbuilt Git working tree or source ZIP that keeps the `lib/official-installer.source` marker can use the original script helper when the manifest digest is `null` and there is no EXE; under `Restricted` the handoff may not work. `npm pack` excludes that marker. For a manual release, first run `node scripts/build-official-installer.mjs` on Windows, then `npm pack --ignore-scripts` and `node scripts/smoke.mjs --release` to verify the final TGZ. The smoke used in ordinary development allows unbuilt packages and cannot replace release verification.

If the manifest or helper is missing, the digest does not match, or Windows Application Control prevents running, the handoff stops. Check the release package integrity and security software records; if needed, check old junctions per [the in-place upgrade notes](#windows-in-place-upgrade-413), then update with the corresponding official signed installer or a method approved by the administrator.

If the version is unchanged after the update, check the last record in `<DSH_HOME>/logs/official-installer/update-*/result.jsonl`. `waiting-for-exit` means the helper is still waiting for the original desktop process to exit, `failed` records the reason, and `installed` means the installer returned success and the target EXE's FileVersion matches expectations. Split packages and installs requiring elevation are handled directly by the DSH official updater; check the official installer logs.

### Workspace and session permissions

New sessions follow the host and the user-selected permissions. By default, DSH's file fence, subprocess sandbox, and approval checks related to widening permissions are kept. Patch overrides for permissions explicitly selected earlier are still controlled by `tuning.extraPatches`.

After upgrading, click Apply, then exit normally and open DSH manually. Migration uses the `.dshpurge.bak` next to the host files as the baseline, replays the old patches and compares current content, and reverts only permission changes proven to come from the plugin. Other verified patches and user profiles are kept; permission choices already saved in historical sessions are not rewritten. For an incomplete backup, a link, or a change you cannot attribute, check the paths and errors in the patch details and keep the files and backups for comparison.

Permission acceptance must check both file tools and command subprocesses. DSH's "workspace write" also allows extra writable directories explicitly designated by the host and platform temporary directories, so use locations outside those directories when verifying out-of-bounds access.
