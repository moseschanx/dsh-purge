# PR #42: Linux install and uninstall boundaries

This change adds Linux CLI/Web install entry points. It does not change the patch table, prompts, permission selection or user settings, and it does not apply patches or restart the host automatically.

## Review findings and fixes

- **Uninstall follows symlinks**: the cleanup list used to run realpath on a link again, bypassing external-directory protection. Now the link is deleted at its original path (including dangling links and Windows junctions), without deleting external sources, shared dependencies or external profiles. Ordinary plugin directories are only cleaned inside the current DSH home. Cleanup does not run when restore or unregistration fails.
- **Install failure switches the entry point too early**: creating the user host copy and activating the entry point are separate. It verifies the package, prepares the copy and runs the migration first; only when the migration succeeds is `~/.local/bin/dsh` switched atomically. On failure the original entry stays exactly as it is; a failed first install leaves no new entry. A complete but inactive copy is kept for reuse on retry; it does not automatically delete a copy that other processes may be using.
- **Concurrent modification**: if the entry point is replaced by the user during migration, activation stops with an explicit error and the user's command is not overwritten. The plugin migration may have succeeded at that point while the startup entry was not switched; check the current entry and retry, and do not treat the error as a fully successful rollback.
- **Path aliases**: both tests and user-copy location work from real paths, compatible with macOS's `/var` alias and Linux symlinked homes.

## Verification scope

`npm test` includes real filesystem link/uninstall tests and success/failure tests of the post-extraction migration child process, covering the unchanged original entry, no activation on a first install, unchanged settings bytes, concurrent entry conflicts, cleanup after a copy failure, unrelated files being preserved, plus the existing diagnostics and functional regressions. The Linux read-only directory test must run as a non-root Linux user; on Windows, junctions verify the uninstall boundary, and a platform skip cannot be counted as a pass.

The GitHub three-platform installer matrix runs the full tests and the packaging smoke; Windows additionally has two PowerShell and real Electron handoff tests, and macOS has a real Electron diagnostic test. The Linux shell entry and download-wrapper tests include isolated stand-ins and are not equivalent to logging in to a real model and completing tasks; the `linux-runtime` job additionally installs the official `@deepseek-ai/dsh@0.2.1-rc.2`, makes the isolated copy read-only, and actually runs bootstrap, the user-copy CLI, plugin import, backup/rollback and failure recovery. It does not start a model service, and it is not equivalent to a full graphical interface or model-capability acceptance.

While maintaining, do not change the user's global npm source, proxy, permissions, prompts or running services. Preparing the copy needs no sudo; system directories always stay as they are.
