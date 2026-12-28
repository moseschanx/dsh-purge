# 1.6.64 Maintenance record: capability audit and the expect contract

## Audit scope

- The patch table is checked patch by patch against real-device 0.2.1-rc.5 via `patchStatusDetail`; tiered statistics are in the release notes.
- Aligned with upstream 1.1.83 by **name**: 82 vs 82, with 72 replacements matching verbatim; the 6 differences (WEB_SURFACE_IDENTITY_NEUTRAL, COMPLETE_PROMPT_KEEP_INJECT, WEB_SURFACE_PROHIBITION, REWIND_DROP_SENT_ON_APPEND, DEEPSEEK_SYSTEM_ROLE, HUNG_PROMPT_LF_NEEDLE) are all our own new migrations or rc fixes.
- 4 entries unique to upstream: #18/#19 (context protection, not gates), #85/#86 (interjections, already covered by #90).

## expect contract

- Declaration: `{ pattern, replace, expect: 1 }`; both literals and regexes are checked; 0 matches also counts as a mismatch.
- Apply path: `hitMismatch` → `notFound += 1`, `lastError = hit_mismatch:expected!=actual`; nothing is written to disk.
- Real-device probe: prefer reading `.dshpurge.bak` (the unpatched original), count literal anchor occurrences, and fail if >1.

## Why #18/#19 are still not enabled

They are not gate patches; they turn off the host's quality protections: the repeated-call reminder and tool result pruning (8192-character threshold). Once enabled, context in long sessions grows linearly, which is a stability regression; upstream itself still keeps them in 1.1.83. They can be added back individually when needed, but they stay out of the default table.
