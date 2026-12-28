# Panel rollback and update network maintenance (1.6.29)

## #34: panel rollback missing dependencies

`Maintenance.rollback()` used to extract a snapshot and hand it straight to the DSH install directory, so the package manager wrote a `link:` while the snapshot contained no `node_modules`. An installation command succeeding therefore did not mean the plugin could load. What 1.6.28 fixed was another legacy updater directory-restore path and did not cover the panel rollback; its release notes cannot be read as this entry point having passed verification.

Now the complete, snapshot-verified file tree is packed into a `.tgz` and installed through the current instance's DSH CLI. After installation, the package name, version, declared dependency resolution and entry import are verified in a new process, so that host module caching does not hide missing dependencies. It only imports the module; it does not call the plugin's apply, does not modify the host, and does not start or restart DSH.

Before installing, this round's profile dependency graph, package.json and lockfile are kept; on failure the installation from before this round started is restored, while the failed directory and the backup are kept. If concurrent changes to other dependencies or profile metadata are detected, automatic overwrite stops and incomplete recovery is reported explicitly. After success the temporary dependency copy is cleaned up; a rollback needs extra space for a copy of the current dependency graph. Old snapshots are never used to overwrite current prompts, rules or other plugin settings.

Legacy schema 1/2 snapshots are supported. "Linking the yaml in from elsewhere" cannot replace dependency resolution, otherwise dependencies of different legacy versions can still mismatch. On Windows Node 22, recursive `fs.cpSync` exits natively on a real link tree, so the temporary graph copy was changed to an explicit traversal that does not follow links recursively.

## #35: unify the two update request paths

The community release package and the legacy update channel share `lib/update-http.js`. TLS, the redirect allowlist, size limits, the overall timeout, authentication and proxy selection are unified. The official package SHA256 and the legacy ZIP Git tree verification are still required.

- Token: reads `GITHUB_TOKEN` from **the host process's existing environment**, then `GH_TOKEN`. Sent only to HTTPS `api.github.com`, recomputed on every hop; not sent to the download CDN, atom pages or proxy CONNECT. Anonymous requests are still supported without a token.
- Proxy: `PURGE_HTTPS_PROXY` → `https_proxy` / `HTTPS_PROXY` → `http_proxy` / `HTTP_PROXY` → the Windows current-user static system proxy. Respects `no_proxy` / `NO_PROXY`. An explicitly empty `PURGE_HTTPS_PROXY` means this update request goes direct. Supports HTTP/HTTPS CONNECT (including proxy authentication) and keeps certificate verification.
- Only **reads** the Windows `Internet Settings`; it does not modify the registry, Clash, the system proxy, the global Node Agent, SSH, user prompts or permissions. macOS/Linux use an explicit environment proxy; this release added no Linux install entry point.
- PAC/WPAD is not executed; when only PAC is set and there is no static proxy, an explicit hint is given to use an environment proxy. SOCKS is not supported yet; configuring it errors out explicitly instead of silently going direct.
- Environment variables must exist in the process environment that started DSH; setting them in another terminal does not change an already running desktop process. The user decides when to reopen manually; there is no automatic restart. Do not write tokens into issues, screenshots, logs or public configuration.
- A 403 does not always mean rate limiting: combine the rate-limit response headers to distinguish quota exhaustion, authentication/permission, 404, connection errors and timeouts. When the quota is exhausted the reset time is shown. A failed atom fallback and the use of an old list both come with a visible explanation; the old list is not called "confirmed latest".
- The standalone bootstrap install script runs before the plugin loads and is still a self-contained downloader; the environment-proxy compatibility layer in this section applies to update requests inside the plugin, and legacy hosts or all download tools cannot be claimed as converted.

## Acceptance requirements

1. In a temporary DSH_HOME/profile, install public 1.6.28 with the real DSH CLI; the old panel rollback produces a link and reproduces the missing dependency.
2. The new installer repairs the broken link; the new panel rolls back to the old snapshot and upgrades again; import the entry in a new process at each step.
3. After a real installation completes, inject one verification failure and confirm that package.json, the lockfile, the original version's dependencies and the entry are restored.
4. Run the flow above and the automatic tests on the real Windows 4090 machine; compare the original settings files and the proxy registry digests, without operating the running DSH.
5. A local temporary HTTPS service and CONNECT proxy verify real TLS, proxy authentication, cross-origin token isolation, the response limit and the overall timeout. The test CA is loaded only through the test child process environment and does not enter the system certificate store.
6. Before release, save the real artifacts, test results and verification records. Node/Electron import and service-registration verification is not the same as full user desktop GUI acceptance.

Reusable measurement entry point: `scripts/verify-rollback-runtime.mjs`. It uses only a newly created isolated profile, explicitly sets `PURGE_TEST_HOME`, `PURGE_TEST_PROFILE` and `PURGE_DSH_CLI`, and passes in the legacy and candidate tgz; using a daily user profile as a test fixture is forbidden.
