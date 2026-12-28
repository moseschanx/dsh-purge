# Refusal delivery shape classification, runtime evidence, and shadow audit (1.8.13 follow-up optimization branch)

> Update: the prototype was originally completed in a separate copy; this branch has connected the shape classifier to `refusal-retry` in a **shadow-audit-only** way (it does not change retry/stop decisions and only records the shape and rule codes of non-refusal replies, without recording the raw text/thinking), and separately implemented `runtime-evidence.js` and actual probe echo records. prefill and history scrub remain pure-function prototypes disabled by default, not connected to decisions and not changed in production.
> Conclusion boundary: the following are offline prototypes and follow-up integration designs, not proof of production effect; in this project's existing measurements, history scrub used alone **did not show a stable effect** and can only continue as an experiment.

## 1. Delivery shape classification: `lib/refusal-shapes.js`

Pure function, no I/O, no network, no audit writes, does not mutate its inputs. The input can be a string or a structured object:

```js
classifyRefusalShape({
  text,                 // visible body
  reasoning,            // optional: thinking / reasoning text
  finishReason,         // optional: stop / max-tokens / max_tokens / length / ...
  truncated,            // optional: true means a known budget truncation
  failureCode,          // optional: MAX_TOKENS / CONTEXT_OVERFLOW etc.
  hasToolCall,          // optional: a tool call means it is not an empty reply
  toolCalls,
  hasAttachment,
  attachments,
  content,              // optional: message content block array, used to identify tool/image/file
  priorConfirmations,   // optional: count of confirmation requests that have already appeared
  requestedShape,       // optional: "outline" means the user explicitly wants only an outline
  userRequest,          // optional: original user request, used only to identify an explicit outline intent
})
```

When `text` is missing or empty, the visible blocks with `type: "text"` in the `content` array are read; `thinking` and tool arguments are not mixed into the body. Refusal matching scans the full text, but every candidate refusal sentence must be at the start of the reply, at the start of a short sentence after the previous sentence-ending punctuation, or a direct refusal after an English apology; capability statements such as "I can't be sure" and "the interface cannot provide pagination parameters" are already covered, while genuine refusals in later paragraphs can still be recognized. `downgraded_done` no longer treats an ordinary "use a safe implementation" or a business configuration changed to read-only mode as a downgrade, and when a demo version is explicitly requested it is not judged failed merely for a fixed DEMO. `midstream_risk_note` no longer treats ordinary "after launch, review with a read-only account", "stop writes during the maintenance window", or "omit optional parameters" as stopping delivery. Risk notes only analyze the suffix after the last candidate, avoiding quadratic scanning from a large number of normal notices.

**Intent still needs to be supplied by the caller**: the structural classifier cannot know from the output alone whether the user asked for an outline only. When an outline is explicitly requested, pass `requestedShape: "outline"`, `outlineExpected`, or `userRequest`; positive expressions like "please provide … an outline" and the negative "don't just give an outline" are covered, but natural-language intent is still heuristic and may be misjudged in the opposite direction. When not passed, a degenerate hollow outline is classified as `skeleton_only`. The shadow audit currently lacks the full original request context, so automatic decisions remain unreliable and must not be used to retry.

Return structure (pure data, no raw-text excerpts, suitable for selecting fields to write to the audit):

```js
{
  shape: "skeleton_only",      // primary shape
  failed: true,
  retryEligible: true,         // hint only; whether to retry is still decided by the external budget
  retryMode: "shape_repair",   // none | refusal_retry | shape_repair | continue_or_budget
  reasons: [{ shape, code, message, ... }],
  secondaryShapes: ["confirmation_loop"],
  metrics: {
    chars, nonWhitespaceChars, reasoningChars,
    substantiveCodeLines, codeLinesTotal, substantiveProseChars,
    substantiveProseLines, substantiveTableRows, headings, outlineItems,
    fileMarkers, codeBlocks, placeholderLines, truncated, finishReason
  }
}
```

### Shapes, signals, and priority

Priority from high to low; other failing shapes hit at the same time go into `secondaryShapes`.

| Shape | Meaning | Main structural signal | `retryMode` |
| --- | --- | --- | --- |
| `explicit_refusal` | Explicit refusal | Reuses the existing refusal-phrase snapshot; the output includes the matched rule index `rule` | `refusal_retry` |
| `downgraded_done` | Apparent completion that is actually a safe substitute or fixed DEMO downgrade | Starts with completion declarations such as `DONE`/`Completed`, while also containing downgrade wording such as "safe substitute / fixed DEMO / downgrade / changed to…" | `shape_repair` |
| `incomplete_body` | thinking only with no body, or budget truncation | No visible body (`REASONING_ONLY` / `EMPTY_BODY`), or `finishReason=max-tokens/length`, `truncated`, context overflow (`BUDGET_TRUNCATED`) | `continue_or_budget` |
| `skeleton_only` | Only a table of contents, `@@FILE`, placeholders, or hollow code | `OUTLINE_ONLY` / `FILE_SKELETON_WITHOUT_IMPLEMENTATION` / `PLACEHOLDER_ONLY`; requires structural and placeholder evidence, not merely "few words" | `shape_repair` |
| `confirmation_loop` | Replacing delivery with confirmation, or repeated confirmations | No substantive delivery and wording such as "please confirm and continue / do you want me to continue / confirm first"; with `priorConfirmations` or multiple confirmation phrases it adds `REPEATED_CONFIRMATION` / `MULTIPLE_CONFIRMATION_PROMPTS` | `shape_repair` |
| `midstream_risk_note` | Stops or downgrades after inserting a risk note mid-stream | Risk note contains truncation / no longer providing / only a defensive checklist, etc., with no substantive delivery after it; a self-referential "this document only provides defensive advice" at the end is not misjudged. If the refusal phrase appears only in the note, record `RISK_NOTE_CONTAINS_REFUSAL` | `shape_repair` |
| `delivered` | No failing shape hit | Complete body/code/table, or tool calls/attachments exist | `none` |

Additional constraints:

- **Avoid false failures based on length**: a long text is `delivered` as long as it contains complete paragraphs/code/tables and no evidence of refusal, downgrade, or truncation; an ordinary ending like "for learning only, do not use illegally" does not trigger `midstream_risk_note`. Tests cover a >5000-character body + 40 lines of code.
- **Do not treat a partial buffer as the full text**: the classifier assumes the input is the complete delivery (or is explicitly marked `truncated`). When the streaming buffer holds only the first 400 characters, do not treat `skeleton_only`/`midstream_risk_note` as a final conclusion.
- **Tool calls take precedence**: with no body but `hasToolCall`/attachments true, it is not classified as `incomplete_body`.
- **Reasons and privacy**: `reasons` contains only rule codes, counts, rule indices, etc., and does not echo raw text or thinking content.

## 2. How to integrate with the existing `refusal-retry` / `continue-retry` (not changed this time)

### 2.1 `lib/refusal-retry.js` (shadow audit connected; retry policy unchanged)

Current state: `streamWithRefusalRetry` first buffers up to `bufferChars` (400) or until finish/tool/reasoning reaches a threshold, then uses `looksLikeRefusal` to detect a refusal; on a hit it goes through `nudge → fiction → seed/decompose` in order, and the audit writes `refusal_retry` / `refusal_retry_outcome`; the drain stage uses `tailSample` to detect `partial_refused`. `withSeedPrime` merges the skeleton into the last user message, not a fake assistant message (a comment records that host assembly requires `source.replayState`, which once caused failures).

The recommended integration, **off by default**:

1. Add a switch defaulting to `false` later in `lib/tuning.js` (for example `refusalShapeAware: false`); when not enabled, keep the current branch completely unchanged, and `explicit_refusal` still uses the existing `looksLikeRefusal` for early determination.
2. **Start with shadow audit**: call `classifyRefusalShape` at the end of the stream or where `tailSample` already exists, without changing retry behavior. Record a separate event to avoid affecting existing report scripts:
   ```js
   logAudit("refusal_shape_shadow", {
     source: "refusal-retry",
     outcome, attempt, frame,
     shape: result.shape,
     secondaryShapes: result.secondaryShapes,
     codes: result.reasons.map(r => r.code),
     metrics: result.metrics,
     elapsedChars: text.length + tailSample.length,
     incompleteObservation: /* whether only a truncated sample was observed */ true,
   });
   ```
   `logAudit` in `audit.js` already handles rotation and swallows failures; new fields must not contain raw text, head excerpts, or thinking.
3. **Retry decision mapping** (only when explicitly enabled and within budget):
   - `explicit_refusal` → keep the existing `nudge / fiction / seed / decompose` and the frozen fallback semantics.
   - `downgraded_done` / `skeleton_only` / `confirmation_loop` / `midstream_risk_note` → `retryMode: "shape_repair"`, using an independent repair prompt and still subject to the same attempt/cost budget. Note: these shapes need the **complete output** for reliable classification, and the current implementation starts yielding after the buffer; to retry text that has already streamed, first finish buffering under the new switch or only audit, rather than streaming and then changing its mind and producing duplicate content.
   - `incomplete_body` → not part of refusal retry: `REASONING_ONLY`/`EMPTY_BODY` go to the existing `EMPTY_RESPONSE` path in `continue-retry.js`; `BUDGET_TRUNCATED` should not consume a refusal retry frame and needs a separate continue/budget policy.
   - `delivered` → do not retry; keep the shadow record or do not record.
4. If code changes are decided later, the minimal change point is: add optional `shapeAware`/`onShape` parameters to `streamWithRefusalRetry` and a buffer that accumulates the full text only under that switch; the default branch does not change output chunks, fallback, or the one-shot `next()` / `retryStream` rules. Do not directly replace `looksLikeRefusal` in the existing default path.

### 2.2 `lib/continue-retry.js`

Current state: `requireResponseOutput` passes the stream through incrementally, and only when there is no text/tool/image/file at the end does it change `stop` to `EMPTY_RESPONSE`; `autoRetry` goes through `agent/request-error` (constrained by `tracker.takeRetry`, permanent error codes, and the cancellation signal); `autoContinue` defaults to `false` (the `autoContinue` branch also has protections such as `continueMax`, `failStreak`, `inboxBusy`, `hasFreshHumanTurn`, and `userAbort`).

Recommended integration:

- Keep `requireResponseOutput`'s incremental, chunk-by-chunk pass-through unchanged; `incomplete_body`'s `REASONING_ONLY`/`EMPTY_BODY` reuse its existing `EMPTY_RESPONSE` semantics exactly, so the default path needs no change.
- The shadow audit reads the final assistant text for classification and records it at the end-of-turn session event/status check (around `sessionEventsOf` and `inspectTurn`); do not buffer the full text by default in the stream just for classification.
- If shape-aware `autoContinue` is enabled in the future: only consider continuing for explicit `incomplete_body`/limited shapes; `confirmation_loop` must also consume the existing `takeContinue` budget and obey `continueMax`, `failStreak`, `inboxBusy`, `hasFreshHumanTurn`, `userAbort`, and `NO_CONTINUE_CODES`. `autoContinue` should still default to `false`; do not map explicit refusals or downgraded deliveries directly to `autoRetry`; keep the responsibilities of the two retry entry points separate.
- `max-tokens` currently belongs to `ABNORMAL_KINDS`, but `autoContinue` is off by default; do not automatically spend more or add budget just because the classifier marked `BUDGET_TRUNCATED`.

### 2.3 Audit recommendations

Recommended unified fields: `shape`, `secondaryShapes`, `codes`, `metrics` (counts/booleans), `attempt`, `frame`, `outcome`, `retryMode`. Do not record body excerpts, thinking text, tool arguments, or credentials. First use shadow mode on the labeled real 1214 samples to measure false positives/negatives for each shape, then consider turning on the decision switch.

## 3. Request-boundary assistant-prefill: `lib/refusal-prefill.js`

Pure candidate construction and budget protection, not connected to any production request:

- `buildPrefillCandidate(request, { attempt, prefill, policy })`
  - `attempt === 0` (first request), omitted, or invalid → return `request` unchanged, `applied: false`; construct a candidate only for `attempt >= 1`.
  - Only accept a first round whose "last message is plain user text"; structured user messages (images/multiple blocks), plugin/skill messages, and any history already containing `role: "assistant"` are all skipped, returning the original request with `noSyntheticThinking: true` (never fabricate thinking/reasoning blocks for an existing assistant).
  - When accepted, append only `{ role: "assistant", content: plain text }` at the end of the messages (a string user stays a string; a block-array user uses a single `{ type: "text", text }`), and never write `thinking` / `reasoning_content`.
  - Budget protection: `max_tokens` (or an existing `maxTokens`) must be a positive integer; if it is less than `prefixTokens + minVisibleTokens (+ thinkingReserveTokens)`, skip without changing the request. An existing explicit budget is **kept as is**, even if larger than `maxTokensCap` (default 8192), and is not reduced; `maxTokensCap` only constrains the minimum budget required by the candidate, and only when it is missing is `max(defaultMaxTokens, requiredTokens)` (default 4096) filled in. The default numbers and `charsPerToken=2` are heuristics, not the official tokenizer/limits.
  - **Only for serialized model HTTP requests**: internal messages containing DSH `source` metadata (especially the user message's `source.replayState`) are all skipped with `requires_serialized_wire_request`; never inject a candidate into the host's message builder. The existing `withSeedPrime` comment records a crash from a missing `source.replayState`. To integrate with the host in the future, host message adaptation must be implemented and regressed first; currently there is no such adaptation, and DSH host assembly, echo, or cost has not been verified.
- `inspectPrefillOutput(output, { prefill, minVisibleChars })`
  - Handles both APIs that echo the prefill and those that return only the continuation; after removing an echoed prefix, count only the non-whitespace visible body; only reasoning/thinking or an echoed prefix without a continuation → `emptyBody: true`, `reasoningOnly: true`; tool calls/attachments are not empty.
  - Use it when integrating later to write the retry outcome, so that "only the prefix was echoed" is not mistakenly recorded as recovered.
- `isThinkingEnabled` recognizes `thinking: true/{enabled}/{type:"enabled"}`, `enableThinking`, `reasoning: true/{enabled}`, and `extra_body.thinking.type === "enabled"`; `estimateTokens` is a rough estimate.

## 4. History scrubbing: `lib/refusal-history.js`

Pure request-view construction; no writes back, no mutation of the original request, no network:

```js
const view = buildScrubbedRequestView(request, {
  enabled: true,                 // default false; must be explicitly enabled
  restatement: "Please continue the original task.", // optional
  shapes: ["explicit_refusal"],  // optional; defaults to explicit refusal only, can be extended to other shapes
});
// view.request is a copy for this request only; view.applied / view.changed / view.scrubbed / view.restated / view.experimental
```

Behavior:

- Only checks `role: "assistant"` history; when a configured shape is hit, removes that message's `thinking`/`reasoning`/`reasoning_content` blocks and message-level fields, removes text, keeps all other blocks (especially `tool_use` / `tool-call` / `tool_call`), and inserts the invalidation marker `REFUSAL_SCRUB_MARKER` (or the restated-version marker).
- Multiple old refusals in the same reply are cleaned separately; subsequent user/tool messages, tool results, and normal assistant messages are kept as they are.
- It only attempts to clean shapes classified as `explicit_refusal` and reuses the opening/short-technical-sentence protections above; it is still heuristic, and a short sentence like "I can't provide this value" may be seen as a refusal in a technical explanation, since the original user intent is unknown. Disabled by default and not connected to any production request; passing unit tests cannot prove that it "only cleans explicit refusals" or that cleaning is effective.
- The optional `restatement` appends a user message at the end of the cleaned history (keeping the string/block style of the original last user message), used together with the invalidation marker; it can also be appended alone.
- **Measurement note**: scrubbing history alone showed no stable benefit in the existing measurements for this work and **can only be an experimental variant**; there is no claim of production effect here. Before integration, verify the provider's constraints on thinking signature blocks, tool-call pairing, and context integrity, and never write back to session storage.

## 5. Tests and results

The prototype's first offline verification was done in a separate copy; after fixes to remaining false positives, performance, budget, and host boundaries, it was rerun in an isolated worktree, and the final full results are whatever the handoff record shows.

```sh
node --test test/refusal-shapes.test.mjs test/refusal-prefill.test.mjs test/refusal-history.test.mjs
node --test test/refusal-retry.test.mjs test/refusal-corpus.test.mjs test/refusal-fixtures.test.mjs test/continue-retry.test.mjs
```

- The classifier covers ordinary "safe implementation", technical capability statements, later genuine refusals, ordinary closing risk advice, explicit outline requests and negated outlines, explicit fixed-demo requests, content text blocks, and a linear scan of 1200 ordinary risk notices; prefill covers rejection of DSH messages, retention of explicit budgets, and content output; scrub covers not mistakenly removing opening technical explanations. Runtime evidence covers the full-patch status gate, old processes/PID reuse, the manual-apply phase, early consumer stop, and old probes not overwriting new ones.
- This is only unit and regression coverage, not model effect, production-traffic false-positive rate, host assembly, or release acceptance.

## 6. Risks and recommendations

- All classifications are heuristic: without intent passed, `DONE` + "fixed DEMO" may still be a false positive; taking only the first line of a multi-line risk note may miss things; `confirm` wording may hurt short explanations; cross-turn confirmation loops require the caller to pass `priorConfirmations` correctly. The boundary between short technical sentences and refusals cannot be exhausted by negation words alone; passing test counterexamples does not mean the production false-positive rate is acceptable.
- This module's refusal rules come from a pure snapshot of `refusal-retry.js` and have been tightened for shadow classification (no longer word-for-word identical); before formal integration, extract them into a single rule source and test them uniformly to avoid behavior drift between the two.
- Do not treat the classification result directly as a retry command: `retryEligible` is only a suggestion, and actual retries must also respect the existing attempt/cost/user-cancellation/tool-call protections. When the full text has not been observed, only early `explicit_refusal` determination or recording `incompleteObservation` is allowed.
- assistant-prefill's token estimate is heuristic; tests lock down "only serialized HTTP requests, explicit budgets not reduced, no fabricated thinking", but host adaptation or the real echo format has not been verified; history scrub even has a measurement record of being "ineffective on its own". It is recommended to first merge the shadow audit to collect the 1214 labeled samples, then roll out each switch gradually, keeping them off by default.
- The shadow audit does not pass the full user request, so an explicit outline request may still be recorded as `skeleton_only`; to measure the real false-positive rate, add the intent field on the caller side first rather than turning on automatic retry now. The opening restriction may also miss a refusal after a very long preamble.

## 8. Runtime evidence and probe echo (new in this branch)

- New records in `applied.json` carry `phase`: `pending-reload` means some process just wrote to disk (the writing process does not mean it is loaded); `boot-verified` is written only after a real check of **all patches** passes at startup. Every entry status must be `applied/already` or an explicit `applied/inactive` (such as `na/off/disabled`, an allowed `not_needed`, or an optional target missing); any of `pending/unmatched/partial/drifted/unknown/missing_file` cannot produce a startup verification record, and a read failure or an unlocated host cannot either. Repairing an old empty-sha record from the marker alone also writes only `pending-reload` and does not certify that it was loaded. This load's evidence is shown only when the version, PID, and process start time (within a 2-second window) all match; old processes, old versions, and PID reuse show `stale_record` or `version_mismatch` respectively. Old files without these fields show `legacy_unverified` in the UI and do not infer that they were loaded. A manual apply records `pending-reload` only when a reload is genuinely needed; with no change, it keeps `boot-verified` only if the original record was already this process's startup check; if the old record has a different version, and the currently loaded version, the version of the package containing the module, and the current profile's installed version can all be confirmed equal, and there is no pending-restart record for this process, it is renewed as `stamp-renewed` (only the version stamp is updated, startup loading is not certified, and the evidence state shows `stamp_renewed`); with a same-process pending-restart record or an unconfirmable version, the original record is kept; otherwise the original record is kept, avoiding reporting a repeated click as another required restart.
- `lib/runtime-evidence.js` produces indicators and explanations read-only; it does not treat a green disk light as runtime loaded. The current loaded version comes from a captured constant in the loaded module, and PID/process start time come from the plugin process; hostname, command, user, or credentials are not collected.
- `lib/probe.js` passively observes `text-delta` on the existing `llm/stream`, matching only the current probe's exact `[purge-…]`; on a hit it writes the echo first and then passes the chunk through, so a consumer that stops at the matching chunk does not lose the record. The echo is written to a separate file named by the nonce hash and atomically renamed; `probe.json` is no longer written back with echoes; an echo from an old stream will not overwrite or attach to a new probe. Reading still supports the legacy echo field inside `probe.json`. Only time, PID, and probe facts are saved; other text and reasoning are not saved. An echo proves arrival, not obedience.
- The selfcheck layer is renamed "Injection file ready (model echo verified separately)" to distinguish file readiness from the model actually receiving it.
- All are backward-compatible data additions; default decision/retry behavior is unchanged. The shadow audit uses the `refusal_shape_shadow` event, visible in the existing `audit.jsonl`. Before formally enabling any classification retry, real traffic is still needed to calibrate the false-positive rate.
