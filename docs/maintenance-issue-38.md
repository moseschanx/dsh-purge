# #38: the diagnostic status of the default preset

## Root cause

The statistical tightening in 1.6.30 was meant to stop missing required files from showing as success, but it failed to test the actual state of the bundled default preset. When #76 has no matching target, the core status is still skipped; the old statistics ignored optional items, and the new statistics judged it broken.

## Fix boundary

No broad settleWhenAbsent is added to #76, and core's check or write logic is not changed. Only the skipped result of #76 is refined inside selfCheck: it reads `.agent-presets/unrestricted/agent.cordis.yml` under the explicit DSH_HOME and checks the single persona's literal prefix through the YAML AST. It does not execute `!!js`, and it does not resolve aliases or read from another home.

- The body does not contain that target sentence: not_needed, excluded only from the selfcheck required denominator, keeping the explanation.
- The body still contains the target sentence but the current anchor does not match: stays skipped/broken.
- Unreadable, structurally abnormal, dynamic or inherited configuration: unknown; do not claim it is done, and do not suggest clearing it through repeated applies or permission changes.
- pending/applied/na and the other patch statuses are unchanged. Do not generalize this to "all optional/skipped count as success".

So core status/diagnose and selfcheck's raw status may differ; selfcheck has additional read-only static evidence, and not_needed is not a successful apply.

## Tests and maintenance

`node --test test/selfcheck.test.mjs` covers the real default preset, the actual patchStatus, the selfCheck summary and the abnormal boundaries. Both the source and the release package are tested. The install path and the backup/rollback implementation are unchanged, and this version has no user configuration migration; rolling back to an old version restores the old false alarm, but does not require restoring or overwriting user preset files.

On-machine verification: macOS 207/212 passed with 5 platform skips; Windows 209/212 passed with 3 platform skips (the actual TLS and Electron handoff both ran). Electron 44.7.0 and the release-package smoke passed on both sides. The test script's ASAR file must be deleted after the Electron test child process exits, and Windows' npm.cmd is started through a fixed command; none of these modify the actual installer or the host. Three-platform CI adds the packaging check as a follow-up release gate.
