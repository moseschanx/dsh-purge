# Context compaction

Off by default. DSH handles automatic compaction, manual compaction, and retries. Purge does not record new compaction diagnostics and does not intercept summary requests. No configuration is needed for everyday use.

| Need | Action |
| --- | --- |
| Continue in the original session as far as possible | Turn on "Automatic local fallback" under Status |
| Investigate repeated summary refusals | Expand "Status → Advanced options" and check "Record compaction failures only" |
| Restore native behavior | Turn off the option that is currently on |

The two options are mutually exclusive and take effect immediately when switched. Allowlist mode only handles selected presets. New, unselected, or unidentified presets, as well as explicitly excluded sessions and models, keep native behavior.

## Automatic fallback in the original session

Enabled only when the user selects `fallback`. DSH itself chooses the range that needs compaction. When the native summary is explicitly refused, exceeds the context window (`CONTEXT_WINDOW_EXCEEDED`), or hits the output limit (`MAX_TOKENS`), the plugin extracts from that range the beginning, the most recent user request, the most recent assistant body, and fragments of existing checkpoints. It does not proactively call other models, and it does not replace the summary on timeout, rate limiting, or cancellation.

Excerpts lose detail. They enter **DSH's session log and subsequent model requests**, and are not written to the guard's state file or handoff file. The plugin does not directly excerpt system prompts, tool results, or thinking blocks. DSH still checks whether the summary is smaller and whether the history range is stable, and it performs the commit. If there is no suitable body, the host does not support this interface, or the commit fails, the panel does not report a successful recovery. The original events are still retained by DSH. One compaction is not guaranteed to free enough space.

When DSH Web mounts the compaction service inside a preset, the plugin hooks into that preset's engine only when a qualifying session starts compaction. Concurrent sessions under the same preset are judged separately, and the temporary handling is removed once the last participating session finishes compaction. When no interface is available, native behavior is kept.

When the host provides the current session's usage, the panel shows the most recent estimate. With automatic fallback on, it warns when usage reaches 90% of the window. The actual available space depends on the output reservation and this turn's new content.

## Advanced options

"Record compaction failures only" records explicit summary refusals, including `CONTENT_REFUSED` and a provider-returned `content_filter`. Timeouts, rate limiting, and ordinary network failures are not counted. Diagnostics do not generate summaries, replace native retries, or switch sessions.

Diagnostic records are saved in `$DSH_HOME/dsh-purge/compaction-guard.json`. At most 64 entries are kept, containing an anonymous session identifier, failure category, time, count, turn, and message-structure counts, without bodies or raw errors. A later successful compaction clears that session's records, and single records can also be cleared manually. Turning the feature off does not delete an existing file.

## Legacy settings compatibility

Saved `fallback` and `observe` values continue to apply. Missing, invalid, boolean values, and the legacy `guard` are all treated as `off`. Reading does not rewrite the configuration. Legacy interception records are read only as diagnostic data, old handoff files stay in their original directory, and the plugin no longer generates or exports handoff files.
