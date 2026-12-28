# 1.6.61 Maintenance record

This batch only handles general maintenance work, update networking, Web routing, and skill directory discovery. No host patch definitions, default prompts, permission policies, or auto-restart behavior were changed.

## #92: lock publication, release, and finalization

- The old version wrote metadata only after `open(wx)`, so a process exiting between the two steps left an empty lock. The new version first writes the unique-owner record in full, then atomically publishes the compatible lock using a hard link on the same filesystem. The directory gate continues to coordinate new-version processes, and old versions can still see `maintenance.lock`.
- The two lock names must correspond to the same inode; arbitrary additional hard links are not accepted. When the filesystem does not support this operation, it stops and reports instead of falling back to an implementation with an empty-file window.
- A failed release no longer loses the directory gate. After a bounded number of retries it reports a warning; only the original release closure already recorded by this process may be retried before the next acquisition. Other live processes, unknown hosts, and invalid content are not stolen by age.
- Both `LOCK_UNREADABLE` and `LOCK_LOST` stop writes, but they respectively mean a read failure and a definite record change/absence. Recovery actions must also re-confirm ownership.
- Cleanup errors after the verification commit preserve the recovery directory and return an explicit warning, instead of mistakenly triggering a rollback. Pre-commit failures still recover via the original transaction.
- An existing empty/corrupt lock cannot prove the owner is dead, so it keeps reporting busy. No automatic lock-deletion button was added.
- Official 1.6.59 has no logic for stealing the lock after 30 minutes; no heartbeat system was added for this unproven assumption.

## #106: subpath deployment

The panel detects the mount point from the actually loaded plugin script path; when that evidence is unavailable it uses the same-origin page/base path. API, refresh, environment query, and similar requests share URL resolution; external links are not rewritten and credentials are not sent to a cross-origin base. The root path and desktop entry remain compatible.

## PR #99: update channel

Keeping the contributor's update-channel UI and separate settings file, the request isolation and SOCKS5 handshake were reimplemented:

- Each single async request holds its own environment snapshot; multiple instances do not leak into each other; `process.env` and the system proxy are not written.
- Entering only a token still inherits existing HTTP(S)_PROXY/NO_PROXY; leaving it blank means inherit, not forcing a direct connection.
- The GitHub token is only sent to the API host; cross-host redirects regenerate request headers. Public status does not echo the token or proxy auth information.
- The local credential file is written atomically, POSIX mode 0600. Corrupt reads raise an error instead of silently ignoring the configuration.
- SOCKS5 uses proxy-side DNS resolution and supports optional username/password auth; it validates the negotiation version, auth method, and length, limits response caching, and keeps TLS verification, download source restrictions, and SHA256 verification.

## PR #103: skill discovery

The built-in preset uses the host's default skill directories and does not re-register the user DSH directory. The actual host provider verified the five directory categories user DSH/agents, project DSH/agents, and bundled, preserving `disable-model-invocation`. User-modified presets still go through the original protection and are not forcibly overwritten.

## Installation and boundaries

The default installer confirms the CLI can be located before creating the recovery transaction; on failure it does not move the profile dependencies first. This diagnosis is not a substitute for actual compatibility verification of third-party distributions.

The exact root cause of the office-skills loss/corruption in #95 has not been determined. This batch keeps the real link-target protection tests but does not treat it as fixed on the reporter's site. #89, PR #102, and PR #113 continue to be handled separately; no third-party package-swap gate bypass, cookie port merging, or higher HTTP header limits were enabled, and rc.5/alpha hosts were not automatically marked as verified.

## Acceptance

Acceptance of the local final candidate package:

- macOS Node full suite: 405 items, 393 passed, 12 skipped by platform/runtime, 0 failed.
- Windows 11 / 4090 Node full suite: 405 items, 380 passed, 25 skipped, 0 failed. The real Electron lock and link-deletion tests on Mac and Windows each passed 32 items (explicitly waiting on child processes, checking exit codes and non-empty results).
- Panel regression: 25 passed, while also issuing real HTTP subpath requests; CJS bundling, formatting, docs, and TGZ smoke checks passed.
- On Mac, the actual official CLI + pnpm ran in an isolated directory: first install, upgrade, rollback, re-upgrade, install failure, and rollback-failure recovery; file/link dependencies and external target-file sentinels were preserved. Migration of the old install alias was also verified with the real CLI, with settings and prompt sentinels preserved.
- Real host skill providers on both platforms verified the five directory categories, no duplicates, and the no-model-invocation marker.
- Real local TLS over HTTP CONNECT / SOCKS5 transport verified auth isolation, cross-host redirects, certificate-mismatch rejection, timeouts, and archive SHA256; system trust and the user's proxy were not changed.

Skipped items do not count as passed; Windows/macOS Electron supplemental tests are counted separately from the Node tally. Nothing here claims that the affected users' third-party distribution, on-site office-skills corruption, or full GUI session has been restored. Official DSH, user profiles, and proxies did not take part in test modifications. Cloud checks and release artifacts still need to be checked after merge/release.


### Known limitations of the Windows 4090 full flow

After explicitly waiting on Electron, the actual install flow failed while backing up the old version's files: Defender quarantined `skills/redteam/unauth-exploit.md`, and the read returned `UNKNOWN`. The local protection record's path, time, and exception are consistent; the detection name is `Backdoor:PHP/Chopper.E!dha`; the record shows quarantine succeeded and nothing executed. The scan result alone cannot establish whether it was a false positive.

A byte-for-byte comparison of that file between the released 1.6.60 and this candidate package gives 8298 bytes for both, with SHA256 `d70e456d4c0ae0a2b4c2e767dc5c3d0a3131af3be1dc4f3cdc6ed21a8dcd7129`, and this batch did not modify that content. This evidence cannot replace on-site reproduction by the #95 reporter.

Defender was not disabled, exclusions were not set, quarantined files were not restored, and no skills were trimmed to obtain a pass. The Windows Node tests and Electron lock tests passed, but **the full upgrade/rollback acceptance on the 4090 did not pass**. The initial PowerShell-driven empty log and exit code do not count as evidence; the GitHub three-platform install and real runtime checks subsequently all passed. Having learned of these limitations, the maintainer explicitly asked for the release, so it ships within this scope, with the 4090 blocker kept as a known issue and no claim of on-site restoration.
