# Slow-network updates, config composition, and audit permissions (#44 / PR #45–47)

## Order of operations for the updating agent

First confirm whether the failure happened at version lookup, download, verification, or install. Reaching the official API does not mean the release-assets domain is reachable. The official TGZ used a 30-second download budget, so not all failures can be attributed to the other path's 12-second default.

1. No configuration by default: the official archive download total budget is 180 seconds, including redirects and the response body; metadata keeps the original request budget.
2. On slow networks set `PURGE_DOWNLOAD_TIMEOUT_MS=300000` (milliseconds, range 30000–900000); it affects only official release archives.
3. Without a CONNECT proxy but with a trusted URL-prefix service, the user may explicitly set `PURGE_GH_MIRROR=https://mirror.example/`. This is an example address; the project does not bundle or automatically select a public mirror. Only an HTTPS prefix on the default port with no username/password, query string, or fragment is allowed; a prefix with a path is also supported.
4. The mirror carries only official community TGZs. The API, checksum manifests, README, branches, and source ZIP are not rewritten through this entry; the source channel keeps the 1.6.37 fix pointing at this repository. Mirror mode re-fetches the release asset's SHA256 from the official GitHub API; for old releases with no digest, fetch SHA256SUMS from the official original URL. Stop if the official digest cannot be obtained, the version/asset does not match, or byte verification fails — the mirror must not provide both the package and the trust basis.
5. Variables must be inherited by the process that starts DSH; containers set them in their own service configuration. Do not put the URL-prefix mirror into `HTTPS_PROXY`: the latter needs HTTP CONNECT. Do not automatically change the user's proxy, disable TLS verification, or restart DSH. If the existing process has not inherited the new environment, wait until the user restarts it when convenient.
6. Only after download, digest, and archive identity checks complete does backup and install begin; network failure does not run install rollback. Install-stage failures still use the original backup/restore flow, and rollback must not be turned off because of this. A cached file does not mean installed.

Resume is not yet supported. A connection with no progress is still subject to the overall time limit. A broken mirror must fail explicitly; it does not automatically try a series of third-party sites. The GitHub Token is sent only to api.github.com, not to the mirror.

## Config composition

Delete the same-name `dsh-purge` inject modification before the insert, keeping the complete definition inside the insert. New installs no longer produce the warning for that entry with a missing target; existing custom items are not overwritten by this redundant section. A user's later override still takes precedence; do not delete the red-team legacy package migration section or suppress other warnings. Tests use the real host `composeEntries`, not just string assertions on YAML.

## Audit directory and running user

Do not migrate the log path, do not recursively chown, and do not loosen a private directory to 755. New directories stay 700, new logs stay 600, and existing permissions are kept. Only when invoked as root, handle root ownership of the known audit directory and `audit.jsonl`, `.1`, `.2`; files must be regular files with no hard links, and symlinks are refused. Linux uses opened directory and file descriptors to constrain the modification target; logs created after rotation are also handed to the target user.

- If DSH_HOME belongs to a regular user: use that UID/GID as the audit running user.
- If the container's DSH_HOME itself belongs to root: the user after `gosu` cannot be known automatically. First confirm the service's numeric UID/GID read-only, then have the user explicitly provide `PURGE_AUDIT_UID` and `PURGE_AUDIT_GID`. They must be provided as a pair; stop the repair if the non-root home conflicts with the specified UID. Do not guess a username or recursively modify the whole data directory.
- A regular user has no chown permission: the plugin does not attempt privilege escalation; old root files need an administrator to act under the explicit user context above. Windows has no POSIX ownership repair; macOS cross-user directory repair does not run automatically.
- An audit write failure still returns false and warns without blocking the main task; a read that hits a permission error fails explicitly instead of pretending to be an empty record.

These fixes do not promise to repair other root-owned backup or config files. Diagnose those paths separately; do not mix them into this audit fix.

## Verification and rollback

Regression covers slow continuous transfer, stall timeout, mirror redirects, unavailable official digests, tampered packages, download failure not installing/rolling back, and preserving original recovery semantics after install failure. Linux CI uses real root and an unprivileged child process to cover new directories, legacy root logs, historical rotation, explicit container UID/GID, and symlink-escape negative cases.

Three-platform official npm host acceptance uses separate directories: install 1.6.36 → install candidate package → rollback → upgrade again → injection rollback verifies failure and recovery; compare original bytes of config and prompts. Existing macOS/Windows Electron manual-quit repack tests keep running. It does not start or restart the user's DSH and does not call a model.

Windows official npm host acceptance reproduced an ENOENT where mixing an 8.3 temp-directory alias with a long path made the pnpm store index file name too long. The install entry resolves only archives that actually exist to their native real path; it does not modify global pnpm config, clear caches, or change backup identity.

Rolling back the install package uses the existing Maintenance snapshot. The fixed audit ownership is not automatically changed back to root, otherwise regular users would again be unable to write; original log content and permissions are not deleted or loosened.

This version keeps the 1.6.37 source fix: the beta / source ZIP channel and the official release channel both point at this repository; the old constant name is kept as a compatibility alias. The source ZIP does not go through the TGZ mirror entry above. Historical upstream inaccessibility does not block community official version updates.
