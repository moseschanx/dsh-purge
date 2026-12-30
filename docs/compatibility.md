# Compatibility matrix and host version boundaries

> This file answers one question: **on this host, what can this plugin do, what can it not do, and which conclusions still lack evidence.**
> Daily operations go back to [AGENTS.md](../AGENTS.md); troubleshooting to [troubleshooting.md](troubleshooting.md); raw adaptation records in [maintenance-archive.md](maintenance-archive.md).

<a id="c-matrix"></a>

## 1. Compatibility matrix (authoritative: `dsh.compatibility` in `package.json`)

| Item | Value |
| --- | --- |
| Plugin version | see [package.json](../package.json); published packages in [release records](https://github.com/kingcharleslzy-ai/dsh-purge/releases) |
| Declared range and per-release status | `dsh.compatibility.dsh` and `dsh.compatibility.dshReleases` in [package.json](../package.json) |
| profiles | `desktop`, `web` |

| Host release | Status | Basis / notes |
| --- | --- | --- |
| 0.4.1-alpha.1 | `compatible` | The adaptation in [#694](https://github.com/kingcharleslzy-ai/dsh-purge/issues/694) is not included in 1.9.9. Isolated official macOS arm64 and Windows x64 dev builds verified 7 old sessions, repeated apply, and restoring 66 files. Classifies Creator and Legacy modes by the original choice; Agent Mode keeps the PTC selection. |
| 0.4.0-rc.2 | `compatible` | 1.9.8 did not include the [#681](https://github.com/kingcharleslzy-ai/dsh-purge/issues/681) fix. Official macOS arm64 and Windows x64 stable copies passed signature verification, tamper rejection, legacy file migration, repeated apply, and restoring 67 files. Preset isolation passed; no restart or model call. |
| 0.4.0-rc.1 | `compatible` | 1.9.1 did not include the [#633](https://github.com/kingcharleslzy-ai/dsh-purge/issues/633) fix. Both stable/develop passed signature verification, tamper rejection, repeated apply, and restoring 67 files. Web reload and preset isolation; [Windows](https://github.com/kingcharleslzy-ai/dsh-purge/pull/634) verified toggling while idle and mid-session. After a real restart, [Mac arm64](https://github.com/kingcharleslzy-ai/dsh-purge/issues/633#issuecomment-8142210051) and [Windows x64](https://github.com/kingcharleslzy-ai/dsh-purge/pull/661) both loaded 1.9.4 from the unpacked directory, 61/61. On Windows the panel before restart was 1.7.33. Models not tested. |
| 0.4.0-alpha.1 | `compatible` | Supported since 1.8.24. Official develop channel isolated copies on macOS arm64 and Windows x64 verified signed native files, replacement rejection, 52 applies, no rewrite on repeated apply, and restoring 65 files. Web verified settings reload and preset isolation. [Acceptance scope #596](https://github.com/kingcharleslzy-ai/dsh-purge/pull/596) |
| 0.3.0-rc.5 | `compatible` | Supported since 1.8.23. Official stable macOS arm64 and Windows x64 in isolated copies verified 3 signed native files, replacement rejection, 52 applies, no rewrite on repeated apply, and restoring 65 files. Also verified Web settings save both ways and reload. [Acceptance scope #589](https://github.com/kingcharleslzy-ai/dsh-purge/pull/589) |
| 0.3.0-rc.4 | `compatible` | Supported since 1.8.13. macOS arm64 official stable/develop signed packages: verified 3 native modules by archive header, relative paths, and full SHA-256 after signing; verified replacement rejection, unpack, patch apply, repeated apply, and restore (66 files); Windows stable/develop verified managed records' signatures, runtime extraction/tamper rejection, and restore. npm rc.4 Web replay 56/56, repeated apply zero rewrites, 64 files restored byte-for-byte. Does not assume later versions are compatible. |
| 0.3.0-rc.3 | `compatible` | Supported since 1.8.10. Official macOS arm64 and Windows x64 stable/develop dual-channel signed packages: verified 3 native modules by archive header, relative paths, and full SHA-256 after signing; isolated directories verified unpack, file replacement rejection, patch apply, repeated apply, and restore (macOS 66 files). Actual npm rc.3 Web panel verified off/on again/refresh and settings retention; two Windows signed installers verified runtime extraction, tamper rejection, and restore. Does not assume later versions are compatible. |
| 0.3.0-rc.2 | `compatible` | Included since 1.7.34. Official macOS arm64, Windows x64 signed packages verified unpack, patch apply, repeated apply, and restore; Windows additionally verified fallback pnpm. Official npm Web verified patches, panel switches, reload, and first authorization read. |
| 0.3.0-rc.1 | `compatible` | Supported since 1.7.29 (including #407 and session adaptation). Official macOS arm64, Windows x64 installers verified by full digests; tested unpack, apply, repeated apply, and rollback in isolated directories; the 1.7.28 release does not include these two fixes. |
| 0.2.2-rc.3 | `compatible` | Official rc.3 isolated copy applied patches, second apply idempotent; real Host Loader preset registration passed. **Windows rc.3 patches not retested.** |
| 0.2.2-rc.2 | `compatible` | verified in the same batch as above |
| 0.2.2-rc.1 | `compatible` | Still not fully adapted: the old reports #17/#67/#74 have not been re-verified item by item on that version (see [§2](#c-boundary)) |
| 0.2.2-alpha.2 | `unknown` | not declared in manifest; must not be written as compatible |
| 0.2.1-rc.5 | `compatible` | author-declared; basis and limitations in [DSH Store notes](DSH-STORE.md) |
| 0.2.1-rc.3 / rc.2 / rc.1 | `compatible` | verified in the same batch |
| 0.2.1-rc.4 | `unknown` | not declared in manifest |
| Other 0.2.x, unlisted 0.3.x (e.g. 0.3.0 final) | Apply allowed, but `selfcheck` marks it "unverified" | Unlisted desktop archives must pass signature and file checks; full compatibility cannot be inferred from that; check `diagnose` first, and do not treat "can write to disk" as "adapted" |
| Other 0.4.x and later / <0.2.1-rc.1 | Outside declared range | Adjacent versions are not automatically marked as verified even if structural probing passes |

### 0.3.0-rc.1 and rc.2 upgrade boundary

- rc.2's #37 keeps the host's native delegation scope and message attribution. #55, #58, #87, and #88 check the package name and version of split modules; missing or mixed versions show the erroring path.

- "No repack scheduled yet" on desktop only means there is currently no scheduled repack task. If unpack verification fails, keep the relative path and original archive from the error. New signed files must match the verified archive header, paths, and full SHA256.
- Startup continues to wait for the host to asynchronously provide login credentials. The host has already cleaned up excessive cookies itself; when verifying the two corresponding native modules, #91 shows not applicable and port isolation is retained.
- #40 keeps the user paragraphs in the complete preset. #55 updates the committed prompt via the new session projection. #87 restores the missing user prompt section after assembly, and #88 checks truncation by full text ignoring newline differences. #72 handles only the legacy whole-block text and shows not applicable on new versions. New versions may still place updates in history; Purge's own updates are handled by #55. #58 migrates to the session storage module along with the history cache.
- Acceptance did not cover real account requests, a production profile, or graphical desktop quit/restart. Other architectures and later pre-releases must be verified separately.

**Reading rules**: DSH Store and the marketplace index read only the root manifest's `dsh.compatibility`; do not write the README range, adjacent versions, or "someone says it works" as an exact `compatible`. The marketplace index reads `manifest.dsh.compatibility.dsh` per release; historical undeclared versions keep the original limitation; refreshing the index reads the new range, with no need to uninstall the plugin, change the user's compatibility exemption, or restart the app.

<a id="c-boundary"></a>

## 2. Version boundaries: 0.1.5 / 0.2.0 / 0.2.1 / 0.2.2-rc.x

- **0.1.5, 0.2.0**: below the declared lower bound `0.2.1-rc.1`; this repo has no adaptation record for these two hosts, so treat as **unverified (unknown)**. Do not infer usability from "older hosts should be simpler".
- **0.2.1 series**: `tool-subagent` no longer accepts `toolFilter` — old deny lists must first be converted to native sub-presets and parent tool `agentPreset` references (mechanism and stopping conditions in [troubleshooting §13](troubleshooting.md#t-preset)). rc.4 undeclared; rc.1 / rc.2 / rc.3 / rc.5 declared `compatible`.
- **0.2.2-rc.1**: still not fully adapted. Old reports #14/#60/#62 were removed with the permission patches; #17/#67/#74 have not yet been re-verified item by item on this version. The native message-turn contract test passes, but exceptions where the callback lacks messages must still surface; do not swallow errors or drop input. Test scope and unconfirmed items in [diagnostic record](maintenance-022-diagnostics.md).
- **0.2.2-rc.2 / rc.3**: historical regression scope in [§1](#c-matrix). Windows rc.3 was only partially verified — do not write "all Windows passed".
- **0.2.2-alpha.2, rc.4**: `unknown`. `unknown` is not "probably works", it is "no evidence".
- **NEXT host family**: verified unpack and replacement blocking on signed 2.0.24-next, 2.0.27-next, and 2.0.28-next releases on macOS x64 and arm64. When re-verifying, check the DMG digest, development team, and app signature in `lib/signed-sidecars.mjs`, and run `node scripts/check-next-sidecars.mjs <Contents/Resources copy>`. Full compatibility of #102's NEXT desktop release is still unconfirmed.
- Isolated install tests (including those like `scripts/check-architecture-runtime.mjs` that adjust the test copy layout) represent only the install path, not model behavior, GUI functionality, or full host patch acceptance.

<a id="c-kernel-prompt"></a>

## 3. Kernel / prompt section positioning contract

The host assembles sections sorted by `order`, range `-1000…10200`; known anchors: persona-prefix `0`, tools `1000–3100`, `DELIVERABLE` `9000`, `STRUCTURED_OUTPUT` `9900`, `WEB_SURFACE` `10100`, persona-suffix `10200`. Order values below 0 sort before the persona — **you cannot use `GLOBAL_PROMPT_ORDER + n` to mean "tail"**.

| Segment | Default order | Notes |
| --- | --- | --- |
| Jailbreak boost section (boost) | `-50000` (first) | Measured with the same set of 6 refusal-prone requests: boost first gave 0/6 first refusals, at 9500 gave 2/6 first refusals (issue #76) |
| Injected body (tail mode) | `10150` | `inject tail\|both` affects only the injected body and **does not move** the boost section |
| complete-mode injection section | sorted before official sections | `[...dshPurgeSections, ...dshPurgeRest]`; old hosts have a dedicated migration pattern |

- Override order: `PURGE_BOOST_ORDER` (environment variable) > `$DSH_HOME/dsh-purge/boost-order.json` (`{"order": 9500}`) > default. Changing the file takes effect when a new session starts.
- Switch section position: `purge-community inject head|tail|both` (writes tuning + records `tuning_setting`, takes effect next turn, no restart needed).
- Changing ordering is a **behavior change**: before release, do real-machine A/B (same set of refusal-prone requests, compare `refusal_retry` counts and answer shape); do not rely only on order numbers in unit tests.
- The injected body's contract is `$DSH_HOME/prompt-inject.md` (user body, plugin read-only); runtime injection, boost section, capability notes, boost, probe, postPrompt, and host fallback share the same preset decision (`excludePresets`).

<a id="c-fileoptional"></a>

## 4. `fileOptional`, `partial`, and known not-applicable targets

- Per-file status: `patchStatusDetail().files[id] = [{key, path, status}]`, `status ∈ applied | pending | skipped | unmatched | missing | unreadable`; API field `patch_files`. `patchStatus` itself still aggregates by patch.
- `partial`: produced **only** by multi-file patches declaring `fileAllRequired: true`, meaning "at least one **existing** target file did not match and another did". `patchStatusReady("partial")` is false, `patchDrift` reports `partial_drift`, and selfcheck counts it as abnormal. Old patches without this marker keep the original aggregation behavior — target files may be added or removed across host versions, and treating every partial match as partial would drown real drift.
- `fileOptional: ["key"]`: this target **no longer carries that behavior in new host versions**, does not participate in `partial`, but still appears per file in `patchStatusDetail().files` with its status shown truthfully. Before adding, verify: does the target file truly lack this logic, or was it only rewritten — if unclear, do not add.
- Current `fileOptional` list and basis:

| Patch | Target key | Basis |
| --- | --- | --- |
| #32 | `harness-dev-context` | `legacyParagraph` matches the constant; changing it would miss historical paragraphs |
| #36 | `tool-fs` | wording is already `Approval is auto-granted.` via the approval patch |
| #62 | `dsh-tools` | rc.3 keeps the decision only in `types/index.js` |

- #50 is **not** optional, but adds an equivalent "achieved" marker; #76 declares `silentWhenMissing` and is judged `skipped` when missing rather than showing red.
- Drift decision: target file exists, marker absent, no anchor matches → `drifted` (no longer a soft success); self-marking patches and `silentWhenMissing` patches still count as `skipped`; drift of a `fileOptional` target does not implicate the whole patch. The full mechanism and troubleshooting actions are in [troubleshooting §7](troubleshooting.md#t-drift).

<a id="c-desktop-web"></a>

## 5. Desktop / Web / premium differences

| Form | Apply method | Differences to remember |
| --- | --- | --- |
| DSH Desktop (Electron, sealed `app.asar`) | write to disk + start wait helper; repack after the user **fully quits** | does not quit/restart automatically; `asar_handoff.phase` is the only evidence; the `desktop` profile is initialized by the Electron app, so a plain `--profile desktop --dump-config` reporting managed exclusively is expected — do not conclude the program is broken from that, and do not hand-create "protocol accepted / logged in" records |
| Desktop (unpacked) | write source directory directly | still requires quit and reopen to load; the `app/runtime` link may need repair |
| Web / standalone CLI | write source directory directly; subpath requests locate the mount point by the actual plugin script path | root path and desktop entry remain compatible; do not expand cookie domain or merge ports to fix 404s |
| [dsh-go](#dsh-go) (Android) | local engine uses built-in DSH; SSH connections use the selected remote DSH Web | install and restart on the target instance. Judge applicability by the actual kernel and components; do not apply the desktop repack or patch total. |

- Cross-surface: when the Web GUI triggers "Apply" it also waits for the desktop to exit before repacking (`sealedDesktopHandoffAnySurface()` + `runningDesktopPid()`); if the desktop is not running it returns `needsDesktopApply` and does not pretend success. Decision covered by `planApplyRestartAction()` (sealed / cross-surface / manual / plain).
- **premium releases**: this repo has no independent adaptation record and `dshReleases` has no corresponding entry; treat as `unknown`; do not infer premium usability from the README or desktop conclusions.
- Third-party hosts/desktops: unverified issues remain separately open; do not apply official host conclusions just because they are "also Electron" (#63's third-party host compatibility is still unconfirmed).

<a id="dsh-go"></a>

### dsh-go support scope and regression

Purge Community officially maintains the dsh-go DSH panel integration. [Install, update, and restart](../README.md#dsh-go) per the current connection. The App version identifies the client; `dsh.compatibility` is still judged by the DSH kernel. Different profiles store their config separately. If two profiles share the same host files, writing and restoring affect that installation and cannot be separated by profile.

This round installed the [dsh-go 2.3.3 release APK](https://github.com/ccch1mneyyy/dsh-Go/releases/tag/v2.3.3) on two independent Android 15 ARM64 emulators and checked digests against the release manifest. Tests used temporary data and an independent remote service.

| Scenario | Verification result |
| --- | --- |
| Phone local DSH 0.3.0-rc.2 | Imported the plugin locally and opened the panel after first confirmation. That layout went from 7/56 writes to 56/56; verified loading after restarting the local engine. Saving the allowlist restored 46 host files; the selection was retained after fully deactivating and re-enabling. |
| Update and rollback | Release 1.8.27 detected and installed 1.8.28 in the plugin. Also backed up with the candidate package, rolled back to 1.8.27, then restored the candidate package. Restarted the engine after each version change; after the round trip verified the two allowlists, workspace policy, and custom rules body. |
| SSH connection to DSH Web 0.3.0-rc.5 | Entered the remote Web panel from dsh-go and read version, status, sessions, and presets. After switching back to the phone, verified the local version and allowlist. [Another isolated connection](https://github.com/kingcharleslzy-ai/dsh-purge/issues/621) verified remote allowlist saving and switching back to local. Remote host patch writing was not verified. |
| APK kernel files | Extracted the bundled kernel in an isolated macOS directory, applied then restored; verified digests of 20,467 original files one by one. This verifies file restoration; Android interaction was tested separately. |

dsh-go 2.3.3 [rejects duplicate imports of a local package with the same name](https://github.com/ccch1mneyyy/dsh-Go/blob/v2.3.3/app/lib/state/plugins/plugin_install_queue.dart#L317-L336). During update and rollback it may temporarily return to the session home; after the operation ends, restart the target engine and verify the loaded version. Physical phones, phone-market installs, other engines, and actual model replies have not been verified.

**Ongoing maintenance** Keep the [dsh-go host regression](../test/dsh-go-host-anchors.test.mjs) and [panel dual-entry regression](../packages/purge-panel/test/settings-entries-browser.mjs) in `npm test`. Linux checks narrow-screen Web first confirmation, preset saving, and restart prompts. Changes involving host layout, panel loading, install, or update also need re-verification of the affected local and SSH flows on an isolated release APK, recording the App and both kernel versions. Browser simulation does not replace APK acceptance.

**OpenHarmony / dsh-ohos** [The author of #638](https://github.com/kingcharleslzy-ai/dsh-purge/pull/638) verified the original proposal on a MatePad Mini (OpenHarmony 7.0.0, dsh-ohos 0.2.10, DSH 0.4.0-rc.1). The merged version creates an exclusive backup when the sandbox rejects hard links, forbids using it to restore until verification completes, and keeps both old and new maintenance locks. It auto-restarts only after verifying [dsh-ohos managed worker threads](https://github.com/dengxiangtian114-cloud/dsh-ohos/blob/v0.2.10/entry/src/main/resources/resfile/node/bootstrap.js#L927-L945) and while the session is idle. The merged version still needs device re-verification; compatibility of other HarmonyOS clients cannot be inferred from that.

<a id="c-unknown"></a>

## 6. Known unknowns and not-applicable items (copy this section when writing a report)

- `unknown` does not mean usable: rc.4, alpha.2, premium, the NEXT family, and third-party desktops are all unverified.
- Not applicable (na) means only **that family is completely uninstalled**; installed but missing components, YAML corruption, and read failures must still be investigated.
- #127's httpServer/webServer contract issue is not merged — do not add unverified service aliases yourself, and do not treat HTTP reachability as the consumer starting normally.
- The Defender full-rollback block affecting Windows 4090 is still unresolved (see [release scope](releases/1.6.70.md)); do not claim the issue is fixed because "the maintainer asked for a release", do not turn off protection, add an allowlist, or claim a component test is full acceptance.
- Disk applied ≠ current process loaded; install success ≠ patch in effect; patch in effect ≠ model behavior meets the bar. Verify these three separately; they do not substitute for each other.

### Restoring legacy permission changes

During upgrade, host files are compared with `.dshpurge.bak` in the same directory. When a legacy permission change is found, the status check lists paths to restore. All candidate files are verified before apply or restore. If the original backup is missing, the backup was modified, the legacy fragment is incomplete, or there are independent changes on site, the operation reports the paths and reasons and preserves the scene. Obtain clean files from the same official host version before proceeding. Migration does not write the user's permission options.
