# PR #58–#61: reliability fixes and what was kept

## Original PRs stay open

This version uses independent fix commits; it does not close the original PRs and does not claim all four proposals are fully implemented.

| PR | What was done here | What was not taken |
| --- | --- | --- |
| #58 | Kept the original implementation | Prompt ordering adjustments were not merged |
| #59 | Tightened legacy marker detection to protect ordinary bodies, quotes, and code examples | Case-insensitive broader matching was not merged |
| #60 | Stopped propagation to upstream; only record transfer completion, failure, and cancellation | Broader refusal detection and changed retry wording were not merged |
| #61 | Unified settings audit; corrected the retry effectiveness description | The new inject CLI write entry point was not merged; rewind still requires a UI reload |

Review findings: #58's default boost section is also affected by the ordering change, so a test that merely copies host constants cannot prove compatibility; #59's unanchored matching would hit ordinary bodies; #60's added entries would hit normal technical discussion; #61's claim that rewind takes effect immediately disagrees with the frontend cache. The original PRs are kept open so discussion of these unresolved items can continue.

Thanks to loLollipop for the proposals and issue leads. This change does not modify the existing detection modes, retry prompts, default switches, or host patch table.

## Reproducible problems

In an isolated 1.6.41 source copy, a legacy marker appearing in an ordinary sentence truncated the text after it; when a consumer cancels ordinary output, the upstream generator's finally does not run; writing settings directly produces no audit entry. For the same input, the new regression requires the body to be intact, upstream to be closed, and an actual settings change to be recorded only once.

The old segmentation behavior still uses structural markers as boundaries; this change protects non-structural bodies and examples and does not claim to understand arbitrary user documents automatically. A marker still has to be the legacy uppercase text outside a code fence, unindented, and occupying the whole line.

## Status and log semantics

- `tuning_setting` records only valid changes to known switches and enums; invalid types show `invalid`, and arbitrary strings or objects are not copied into the audit. Unknown fields stay in the configuration as they are.
- A write failure does not produce a success record. Audit failures keep the existing warning and do not change the result of saving settings or the output stream.
- `refusal_retry_outcome` records the transfer type after the source stream ends and must not be used as evidence that the answer was correct, the task succeeded, or how the model behaved.
- `text`, `tool_call`, `reasoning_only`, `empty` distinguish output shapes; `error`, `cancelled` distinguish exceptions and consumer cancellation. A late error is not recorded early as success.
- New stream diagnostics do not record the body, reasoning content, tool arguments, raw error text, or URLs.
- retry reads settings on the next request; the rewind frontend visibility cache still requires a reload. The plugin does not restart anything automatically.

## Verification

`test/review-integrity.test.mjs` covers chunk-by-chunk preservation of an ordinary technical answer, no extra requests, protection of ordinary bodies/quotes/code fences, consumer cancellation, late errors, synchronous creation errors, tool-call streams, reasoning-only streams, no output, audit failures, real CLI subprocesses, repeated saves, write failures, and preservation of unknown configuration.

The HTTP cases start a server listening only on 127.0.0.1, consume the first chunk, cancel, and assert that the server connection closes. The tests do not call external models or touch the user's profile.

The full regression and the three-platform install/rollback workflow continue to run. Automated stream tests are not an actual model-quality evaluation; npm host install acceptance is also not equivalent to acceptance of all UI functions on all three platforms.
