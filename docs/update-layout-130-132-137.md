# #130 / #132 / #137: install location, mirrors, and market acceptance

2026-11-05, 1.6.75. **The maintainer has been informed that the complete Windows transactional acceptance is blocked by Defender and has explicitly approved the release; this limitation is still unresolved.**

## What was fixed

- #130: bounded reading of the same app's old Desktop CLI and the new `@deepseek-ai/dsh` manifest bin; reuse the new shell's Node wrapper, built-in pnpm, and lock-recovery runner. Missing or out-of-bounds cases report an error; do not scan workspaces, profiles, or user directories to pick another installation. The installer distinguishes the old desktop default profile from the new web default profile and keeps custom profiles.
- The version inside the archive is read-only diagnostic evidence, not a writable path. Unpacked state, missing components, and mixed versions are reported separately. An already damaged app directory is not replaced with healthy archive files.
- #132: mirror settings are persisted and used uniformly when checking metadata and downloading. The mirror and its redirect chain do not receive the token. Installation still requires this repository's official release URL, official digest, SHA256, and package identity verification; an unreachable official digest still reports an error.
- #137: the index reads the compatibility range release by release. Old versions without a declared range keep the old range; user compatibility exemptions are not modified.

Host patch definitions, prompt content, and user permissions were not changed. Model bypass capability was not tested or claimed. Production DSH settings, proxies, and processes were not touched.

## Verification

- Default Node regression: 553 items, 532 passed, 21 skipped by condition, 0 failed.
- Panel tests: 29 passed; community bundle, format, version, and release-package import checks passed.
- Mac CLI-only isolated Electron: real CLI/pnpm first install, upgrade to 1.6.74, old dependency alias migration, backup, rollback, re-upgrade, and install/rollback failure recovery passed. User content added after the backup was checked to still be preserved. The OS sandbox prohibits writing to the production app, the user's DSH home, and log directories.
- Windows original installer package: DSH Desktop 0.13.2 / kernel 0.2.2-alpha.2; extracted from the installer without installing or starting the GUI. SHA512 matches the release metadata and Authenticode is Valid. In actual Electron, CLI location, archive version diagnostics, web profile initialization, and the packaged pnpm/runner `--version` passed.
- Windows isolated Electron: 43 component/real-TLS tests passed; Mac isolated Electron: 24 tests for location, mirror, and real TLS passed.
- The full Windows Node regression passed (platform-conditional items skipped as declared), and the PowerShell 5.1 wrapper component tests passed; neither substitutes for an actual install.
- The Windows **full install failed**, so the final upgrade and rollback acceptance has not passed; the item above cannot substitute for it.
- Mac public-mirror measurement: through the explicit `https://gh-proxy.org/` it queried the release list and downloaded the existing 1.6.74; the independent official digest and package verification passed. The test carried no token. Mirror availability is only this observation, not a service guarantee.
- Actual DSH 0.2.2-rc.1 `evaluatePluginCompatibility`: the generated 1.6.74 index accepts rc.1 and still rejects 0.3.0; the 66 historical release records are handled separately.

The installation checks above did not start a model, call apply, start a host service, or click the GUI market; the dependency cache may be reused, so this cannot be called a fully cold network install.

## Windows blocker: keep the real failure

The first actual install found that the package-manager environment required by the wrapper was not passed through; that was fixed. Then pnpm add in the new profile returned `ERR_PNPM_UNKNOWN`, specifically a store-file open failure. After reading the Defender detection record, a quarantine during the same test was confirmed:

- Detection name: `Backdoor:PHP/Chopper.E!dha`, ThreatID `2147891541`.
- Original file in the release package: `skills/redteam/unauth-exploit.md`.
- SHA512 of that file: `96bce1192f61f904f9ce13e95e2afd0fd75ddffe4cba022e1de01f61ad592e4f87f949bfe74f06c07afe34215c8e62aa750dce58be5765eda389bfea4a706506`, matching the pnpm store target.
- The file's SHA512 is identical in the published 1.6.74 and the candidate package; it was not modified this time. One earlier success on the cache-reuse path cannot prove a fresh install or that the problem is gone.
- The failed install reported that the previous dependencies/manifest were restored and the snapshot kept; this observation does not mean the full upgrade/rollback matrix passed.

Defender was not disabled, no allowlist was added, and the file was not deleted, encoded, or renamed to evade detection; the file was not submitted to Microsoft. The quarantine logs are kept, and a false positive cannot be asserted at this point. After reviewing the measured results above, the maintainer explicitly asked that it be merged and released. The release notes keep this failed real-machine acceptance; release authorization is not the same as a fix or a passed full acceptance.

## Reproduction entry points

`check-update-layout-runtime.mjs` must be run in Electron Node mode marked with an isolated fixture, with arguments: fixture root, that fixture's CLI, released baseline TGZ, and candidate TGZ. Mac prohibits the production .app runtime and applies write restrictions. The script performs real install transactions and does not fake profiles or consent records.

`test/desktop-cli-130.test.mjs` covers new and old directories, manifest out-of-bounds, unrelated workspaces/home directories, the shared resolver, and pnpm boundaries; `test/update-mirror.test.mjs` covers source rejection, token isolation, redirects, authoritative digest failure, and retention of old preferences. Component tests are not a substitute for a real full transaction.

REA static evidence `ev_3087f8712b65694554ba319dc8aae1add4d0d7ecbccb294943cd9d7ab8702015` parses the extracted packaged-pnpm-invocation module for syntax; a static result does not prove runtime success. Ordinary source reads of the in-package wrapper/main, together with the real subprocess tests above, confirm the required environment contract.
