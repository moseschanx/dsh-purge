# DSH Store: main plugin path and compatibility declaration

This page corresponds to two metadata issues in [DSH Store #1650](https://github.com/AI-Scarlett/DSH-Store/issues/1650). DSH Store is a third-party marketplace; its static inclusion rules are not the official DSH plugin specification, nor are they equivalent to runtime acceptance.

## Single installation target

- Repository: `https://github.com/kingcharleslzy-ai/dsh-purge`
- **Plugin path (optional): `.`**
- manifest: `package.json`
- Package name: `dsh-purge-community`
- Bundle: `cordis.patch.yml`

[Open the application form with the main plugin directory filled in](https://github.com/AI-Scarlett/DSH-Store/issues/new?template=plugin-submission.yml&repository=https%3A%2F%2Fgithub.com%2Fkingcharleslzy-ai%2Fdsh-purge&plugin-path=.). Confirm the path field is still `.` before submitting. The form currently prompts "leave the root directory empty", but its `safeRelativeDirectory()` treats an empty value as auto-discovery; in a multi-plugin repository this produces `SUBMISSION_PACKAGE_AMBIGUOUS`. An explicit `.` is what means the root directory.

`packages/purge-panel` is a retained standalone panel package, not the main plugin install target for this submission. Do not delete it or change its functionality to eliminate discovery ambiguity. Do not treat `tree/master` as a reliable root-directory choice; in the current parser it still falls back to auto-discovery.

## Meaning of the compatibility declaration

`package.json` uses the `dsh.compatibility.dsh`, `profiles`, and `dshReleases` that the marketplace actually reads; the Node.js range remains the existing `engines.node >=18`. This adds no `engines.dsh` install block and does not change the plugin's existing host locating or runtime behavior.

| Full DSH version | Declaration | Basis and limitations |
| --- | --- | --- |
| 0.2.1-rc.1 / rc.2 / rc.3 | compatible | existing supported versions and isolated host verification; see README compatibility table, maintenance records, and CI |
| 0.2.1-rc.4 | unknown | no complete evidence for an equivalent version; not inferred from adjacent versions |
| 0.2.1-rc.5 | compatible | [1.6.62 host source verification](maintenance-1.6.62.md) and [1.6.63 real-machine diagnostic record](maintenance-1.6.63.md); it is the author's host compatibility declaration |
| 0.2.2-alpha.2 | unknown | verification for that version was not completed; do not mark compatible just because the version range matches |

The range describes the target host API release line; the exact version status is the marketplace's compatibility declaration. `compatible` here does not mean every platform, all install methods, or all features have completed end-to-end acceptance. There are no per-version `dshOperations` records for this fixed commit; the marketplace should keep install/start/uninstall/rollback evidence as unknown and must not automatically move old records to a new commit. Windows Defender detection is an independent install-environment issue; metadata cannot exempt it.

## Re-check and boundaries

- This is a metadata correction; it keeps the main branch's existing SemVer (currently 1.6.64), does not replace existing Release assets, and does not mix an unreleased installer candidate into the marketplace application.
- The marketplace will re-pin the full commit of the default branch; choose the root directory explicitly when submitting. If the source changes, the same version also needs a new commit re-check.
- Fixing these two issues does not mean it is listed. Dependencies, permissions, static source, and protected host operations are still reviewed under the marketplace's original rules; failures should keep the specific reason.
- Do not delete features, hide permissions, fake compatibility, or tamper with scan results to pass marketplace checks. The main plugin contains host maintenance capabilities and should be disclosed truthfully; whether the marketplace accepts such plugins is decided by its rules and maintainers.

## 2026-10-30 fixed-source pre-check

Used DSH Store's own checker commit `66e6c77a316450da08648458e25da3438e278c46` to run a read-only pre-check on the public fix commit `96e88852ec3532e12a11955088a3c2e1d216364e`:

- Empty path: reproduces `SUBMISSION_PACKAGE_AMBIGUOUS`, with candidates `.` and `packages/purge-panel`.
- Explicit `.`: reads only the root `package.json` and `cordis.patch.yml`, no longer reads the panel manifest, and the directory ambiguity disappears.
- The marketplace's `inferredCompatibility()` can read the exact version declarations; rc.4/alpha.2 stay unknown, rc.5 is compatible, and per-item operation evidence is empty rather than faked as passed.
- The full pre-check still stops at the Bundle stage: `SUBMISSION_PATCH_AMBIGUOUS: Unsupported Patch inline sequence requires review`. This is another threshold; the first two fixes cannot be presented as the whole pre-check passing.

The existing Bundle contains `inject: [systemPrompt, tools]`, a legacy plugin `disabled` migration entry, and a `!!js` path config; the marketplace's bounded parser accepts only narrower syntax and operations. Even if strings are quoted, later syntax/operations still need independent review. Keep the Bundle as-is; do not delete config, lower functionality, or tamper with the marketplace checker.
