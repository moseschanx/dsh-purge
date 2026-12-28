# 1.6.63 Maintenance record: upstream 1.1.78–1.1.83 comparison

Choices after reading each commit and release note:

| Upstream item | Conclusion |
|---|---|
| #188 drifted determination (general part) | **Adopted**: `filePatchOutcome` gains `drifted`; `ensureHostClean` no longer filters `pattern_not_found`; panel/selfcheck synced |
| #188 expect hit-count contract | Not adopted for now: the change surface covers all 82 patterns and needs a separate round of verification |
| #174 DSH NEXT identification | Not adopted: third-party shells need an independent host family (this repo #98 / PR #102) |
| #180 / #185 allowBuilds, pnpm 11/12 | Not adopted: this fork does not write `pnpm-workspace.yaml`; it goes through `dsh plugin add` |
| #191 empty `[]` cordis.patch.yml | Not adopted: this fork does not automatically append insert lines |
| #108 selectedDefault cleanup | Not adopted: no redteam preset, so the user's default selection is not changed |
| #170 zip directory entries | Already present (`endsWith("/")` creates directories) |
| Subagent reads the preset along with the parent session | Not adopted: the #53 contract is "a child agent judges by its own actual preset", already locked by tests |
| Public-network gates / range restrictions | Never take these |

## Determination details

- Self-marked patches: `replacements[].pattern` contains `[dsh-purge]`, meaning the pattern is a trace the plugin itself wrote; not found = never added, stays `skipped`.
- `silentWhenMissing`: explicitly declares "missing is correct" patches (currently only #76, the user preset identity line), avoiding reporting a clean preset as drift.
- Real-device 0.2.1-rc.5 result: 74 applied / 6 na (third party not installed) / 2 skipped, with `diagnose` reporting zero drift.
