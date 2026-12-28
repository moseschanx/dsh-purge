# The NEXT host family (`dsh-desktop-next`)

This article explains why the third-party desktop shell **DSH NEXT** needs its own host family, how its identity is determined, which path repack and restore take,
and its boundary with the official `@deepseek-ai/dsh-desktop-host` family.

## 1. Why a separate family

DSH NEXT's release package is `dsh-desktop-next` (currently observed version `2.0.19-next`), and it:

- has no `@deepseek-ai/dsh-desktop-host` package;
- places DSH components in the app root's `node_modules/@deepseek-ai`, without the official `dsh/node_modules/` prefix;
- has no official `resources/runtime/cli/bin/dsh` CLI shim;
- uses `lib/host.js` / `lib/main.js` at the app root as entry points, and `process.argv[1]` does not point to the script in a packaged environment either.

Therefore it cannot be directly covered by the "official patch table + official identity determination": the official `QUALIFIED_HOST_VERSIONS`
per-anchor regressions and the failure semantics of `repairOfficialCliAfterUnpack` do not apply to this shell.

## 2. Identity determination (package evidence only)

`lib/next-host.js`:

| Input | Conclusion |
|---|---|
| `resources/app/package.json` has `name === "dsh-desktop-next"` and `main` exists | recognized as `kind: "next"` |
| same for `resources/app.asar/package.json` (readable by asar-aware fs under Electron) | same |
| only an exe with the same name, `resources` is empty | reject |
| `resources/app` belongs to another Electron app | reject |
| archive exists but `package.json` is not NEXT | reject |

**Does not look at the exe file name.** The name list (`dsh next`, `deepseek harness`, etc.) is used only for hints and sorting,
not for validity — otherwise any exe with the same name would be treated as a "host to clean".

## 3. Instance resolution (no longer falls back to global `findAiBase`)

`lib/instance.js#resolveInstance()` is the only entry point; resolution order:

1. `DSH_BASE` (explicit)
2. `PURGE_DSH_CLI` (explicit; if the file does not exist or is not inside the `@deepseek-ai/dsh` package, throw directly)
3. the current process's own entry (`argv[1]` / `process.resourcesPath` / Electron `app.getAppPath()`)

**It does not** scan `DSH_HOME`, npm prefix, shim directories, or other installs. When pointed at the wrong instance it returns
`{ resolved: false, host: "", reason: ... }`, and the panel truthfully shows "not located" instead of substituting another installation's status.

`/dsh-purge/status` and `/dsh-purge/selfcheck` both use this entry; `gatherState({ aiBase: "" })`
is an "explicit empty target" at the core layer and does not trigger discovery logic.

### Partial unpack

`diagnosticHost()` reports only when the candidate directory is **actually usable** (contains `dsh-agent-instructions/lib`).
The several incomplete package copies in `app.asar.unpacked` are not treated as a host; instead this install's "expected path"
`resources/app/node_modules/@deepseek-ai` is returned, and `compatibility()` reports `no-host`.

## 4. Repack and restore

NEXT shares the unpack/commit primitives with the official family, but restore semantics are verified separately within the family:

```
extractAsarToSide(asar, resources/app)   → resources/app.dshpurge-next
overlayAsarUnpacked(asar, next)          → native .node files overlaid into the side directory
commitExtractedDir(app, next)            → app → app.dshpurge-prev; next → app
```

- The `.dshpurge-next` left from a previous interruption is discarded before the next unpack, so it does not contaminate the new directory;
- A commit failure (cross-volume `EXDEV`, in use, etc.) keeps the old `app`, keeps the new directory, and writes
  `app.dshpurge-recover.json` (with `error` / `prev` / `prevRestored`); it can be retried;
- When only `.dshpurge-prev` remains, `newestPreservedDir()` + `restoreSealedExtract()` can put the old directory back;
- The last step of a repack, `renameAsarAside()`, preserves the archive as `app.asar.bak`; on Windows the repack's handoff
  helper renames it to `app.asar.purge-<uuid>.bak` and records `archive_sha256` (matching the backup's actual hash).

## 5. CLI repair: `notApplicable` instead of `ok: true`

`repairOfficialCliAfterUnpack()` returns for NEXT:

```js
{ ok: false, notApplicable: true, status: "not_applicable", reason: "next_family_has_no_runtime_cli" }
```

`ok` stays `false`: we genuinely did not repair it or verify it. If `runtime/cli/bin/dsh` unexpectedly exists,
it returns `status: "unsupported_family"` and treats it as a failure.

Allowance decisions converge on `lib/apply-gate.js#cliRepairBlocksApply()`:

| `cliRepair` | Behavior |
|---|---|
| `ok: true` | allow |
| `notApplicable: true` | allow (explicitly not applicable) |
| other `ok: false` | block, keep the archive |
| no conclusion | block |

That way the official build's `not_official` rejection path stays as-is, and NEXT does not buy passage by faking success.

## 6. Relationship with the official patch table

- NEXT **does not enter** `QUALIFIED_HOST_VERSIONS`; `NEXT_FAMILY.qualified === false`.
- Patches still come from the same `ALL_PATCHES`, but each entry's anchor hit/drift is reported individually; there is no "whole family regressed" conclusion.
- Real-machine (0.2.1-rc.2 inner layer) result: 61/69 writes successful; `#82/#83/#84` are `drifted` because NEXT's `lib/main.js`
  differs from the official one, which is expected.

## 7. Tests

`test/desktop-next-host.test.mjs` (`node --test test/desktop-next-host.test.mjs`, 12 cases) covers:

- Identity: NEXT package evidence accepted; wrong name / missing `main` / bare exe / another Electron app rejected
- Official bundled-host identity regression (unaffected by this family)
- `resolveInstance`: explicit selector takes priority, wrong target does not fall back, `PURGE_DSH_CLI` that does not exist throws
- `diagnosticHost`: returns the expected path on partial unpack
- CLI repair conclusion and repack gate matrix
- Repack: unpack/overlay/residual cleanup/commit preserves the old directory
- Commit failure: `recover.json`, old directory untouched, new directory preserved
- Interruption recovery: restore from `.dshpurge-prev`
- Archive rename preserves the backup
- Patch write failure: status explicitly fails, original and backup can be rolled back, retry after recovery

## 8. Not covered

- Regenerating `app.asar` after a NEXT self-update: requires re-running a repack (no automated regression yet)
- Real OS-level sharing violations (antivirus/indexers): cross-volume `EXDEV` is used instead of injection
- macOS handoff

## 9. Compatibility commitments

1. Official build identity determination, the `not_official` rejection path, and `app.asar` preservation semantics are unchanged;
2. No new channel that determines the host from the file name alone;
3. Panel status reflects only **this process instance**; if not located, it shows not located.
