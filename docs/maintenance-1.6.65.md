# 1.6.65 Maintenance record: #18/#19 switches

## Why they are not on by default

Both patches remove context protection rather than gates:

| Patch | Effect | Benefit | Cost |
|---|---|---|---|
| #18 REPEAT_TOOL_REMINDER_DISABLED | Turn off the repeated-call reminder | Cleaner prompts in tool loops | The model may retry the same spot over and over |
| #19 TOOL_RESULT_PRUNER_DISABLED | Turn off 8192-character tool result pruning | The model can see the full output | Tool output occupies context long-term, hits the limit sooner, and costs more |

## Status semantics

- `disabled`: not listed in `tuning.extraPatches`; `patchStatusReady("disabled") === true` (this is a choice, not a failure).
- selfcheck `tallyPatchStatus.disabled` counts toward `not_applicable` and does not enter the required denominator.
- `patchDrift` skips disabled entries and reports no drift.
- apply summary: `disabled` counts as a soft pass in `ALWAYS_SOFT_STATUSES` and does not enter `failed`; the panel no longer renders "off by choice" in red; real failures such as `write_failed` and anchor mismatch are still counted as before.

## Acceptance

- `test/opt-in-patches.test.mjs`: rejects writing by default, writes and flips status after an explicit enable, tuning dedupe/filter; it also asserts that disabled is a soft pass in the apply summary while real failures such as `write_failed` still enter `failed`.
- Real-device flow: `patches enable 19` → apply to an isolated rc.5 tree → status applied; `patches disable 19` → status disabled.
