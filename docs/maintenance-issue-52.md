# #52: standalone installer download failure

## Evidence and root-cause boundaries

The reporter could download the raw install script with curl, but after `Downloading Purge Community 1.6.38...` only saw `fetch failed`. The 1.6.38 Release, archive, and SHA256 manifest all exist; the maintainer side actually downloaded them, verified SHA256, and passed an Electron dry-run. So there is no evidence that the release asset is missing, and this one error line is not enough to conclude the reporter is hitting a proxy, certificate, or timeout problem.

The confirmed code defect is: the standalone bootstrap uses a one-shot Node fetch with no fallback transport; the top level only shows error.message and discards the cause/aggregate connection error. curl and Node/Electron fetch can handle proxies and certificates differently. The fix to the in-plugin update-http did not cover the standalone entry point.

## The fix in 1.6.39

- Keep the bootstrap self-contained, using only Node built-in modules and depending on no package that is not installed yet.
- Each download gets at most two fetches, then one system curl; retry only identified transient network errors or HTTP 408/429/500/502/503/504. Each attempt restarts from the original official address and does not reuse expired signed redirects.
- The metadata/checksum total budget is 60 seconds each; archive defaults to 180 seconds, following `PURGE_DOWNLOAD_TIMEOUT_MS`'s 30000–900000 range. Each fetch hop gets at most 20 seconds, and all retries share the total budget.
- System curl uses a fixed path, does not go through a shell, does not read curlrc, and does not follow redirects automatically. Each hop checks HTTPS, port 443, no URL credentials, and the official domain allowlist; response headers and bodies both have size limits. curl stdout is split into HTTP headers and binary body, supporting interim responses; partially failed content is not reused.
- All channels keep TLS verification. An explicit `CURL_CA_BUNDLE` is passed to curl as `--cacert`, compatible with Windows Schannel; no certificate is installed and the system trust store is not changed. When fetch explicitly reports a certificate error, it stops immediately and does not bypass that error via the fallback channel.
- Source, certificate, size, permanent HTTP errors, and SHA256 mismatches all stay failures. After the download, SHA256, archive paths, package name/version/repository identity must still be checked before entering the original migrator.
- Logs output stage/host/transport/attempt/code and recursively expand cause and AggregateError error codes. The raw error/stderr, proxy URL, signed URL, and token are not output.

## Network and settings boundaries

This fix does not change the system proxy, Clash, DSH settings, profiles, user prompts, presets, or existing features; it does not auto-apply/restart. curl only inherits the process environment and the system default trust store; it does not guarantee reading Windows/macOS GUI proxy settings, PAC, or the plugin-specific `PURGE_HTTPS_PROXY`, and it adds no mirror. If neither channel is reachable in the current environment, report an explicit error rather than changing the network automatically.

A missing system curl reports CURL_UNAVAILABLE. A download or verification failure has not entered migration yet, so there is no need to roll back the install, clear lock files, or delete configuration. `--dry-run`/`-DryRun` still only validates the download and does not install.

## Retest and what the reporter needs to provide

1. Re-download install.sh/install.ps1 from master so the old entry point is not reused; run dry-run.
2. If it succeeds, drop dry-run and install as desired; reopen DSH manually when you need the new version loaded.
3. If it fails, provide the OS/DSH version and the failing `[download]` / `Release download failed` lines, say whether the same release asset downloads in a browser, and whether the terminal inherits the proxy (answer yes/no only; do not paste addresses or credentials).
4. Pay attention to `stage=metadata` (API), `archive` (GitHub/CDN), and `checksum` (manifest); 403/404 should not be generalized into a timeout. The new logs are for identifying the reporter's specific network root cause; there is no claim of having reproduced it on their machine.

## Tests

- `test/bootstrap-download.test.mjs`: retry counts, fallback channel, source/port/credential rejection, error layering and redaction, truncation and limits, budgets, SHA256 failure without installing, and unchanged settings.
- `test/bootstrap-curl.test.mjs`: local real TLS + CONNECT proxy, binary download with the real system curl, interim responses, per-hop source blocking, curlrc not loaded, oversized responses, timeouts, and invalid certificate rejection. The test proxy is injected only into the test subprocess; it does not write the system proxy or certificate store.
- `scripts/check-bootstrap-download-runtime.mjs [version]`: download the real official Release in the selected Node/Electron and verify the digest; run both the default path and a path that injects network errors into fetch only, with the real curl completing the archive and manifest downloads. Use a one-off profile and prohibit entering install.
- All other install, permission, backup, rollback, and host feature regressions are kept. The download measurements cannot replace full DSH GUI or model capability tests.

Local acceptance (2026-10-21): macOS full run, 269 items, 257 passed, 12 skipped for environment/platform; Windows 11 real machine full run, 269 items, 246 passed, 23 skipped for environment/platform. The new real curl/TLS cases executed and passed on both ends without being skipped. Both ends used Electron 44.7.0 to actually download the 1.6.38 official archive and manifest; the default path and the curl path after injecting a fetch failure both passed SHA256; the isolated profile settings kept their original bytes. Existing Electron diagnostics passed; macOS completed the manual exit/package-swap/rollback regression in a one-off Electron copy without restarting the user's DSH. Full three-platform official npm host install/rollback is run separately by PR CI and is not conflated with the download acceptance above.
