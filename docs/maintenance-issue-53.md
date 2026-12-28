# #53: isolate prompt injection per preset

1.6.40 adds `excludePresets`. Default `[]`, preserving legacy configuration behavior.

## Configuration

Back up the current profile's `cordis.patch.yml`, and merge into the `config` of the existing `id: dsh-purge` (`name: dsh-purge-community`) entry:

```yaml
excludePresets: [roleplay, minimal]
```

Do not add a duplicate plugin entry and do not overwrite other fields. Use preset IDs, ignore case and leading/trailing whitespace, and match exactly (`roleplay-extra` does not match `roleplay`). Setting it back to `[]` restores the old injection behavior.

At runtime it prefers the currently mounted preset, then the latest selection event, the projection and the session header. A subagent uses its own effective preset; it does not inherit other sessions' state through a shared "last preset" variable. When an exclusion list is configured but the host provides no resolvable preset, injection pauses and logs `assemble.excluded unknown=true`; check the host context/reload rather than injecting unconditionally.

## Coverage

- Main prompt, head/tail/both, capability protocol, boost, probe, postPrompt;
- assembly rewrites and the host fallback; optional refusalRetry looks up the actual Agent by the request's sessionId; when the session cannot be identified, no prompt is appended;
- cleans up sections that carry the Purge namespace; rewrites produced by this version carry an in-memory source record, used to restore the native sections it rewrote, deleted or added;
- does not change user text and does not guess at content to delete from historical plain text. Source records are not persisted and are not sent to the model; plain text left over from older versions that has lost its source information should be reassembled, and erasing it from past chats cannot be promised.

Excluded sessions keep the persona, workspace rules, tools and variables provided by the assembly service, and Purge no longer performs prompt identity rewrites for them. Already-installed global host patches, deployment configuration (for example `includeHarnessIdentity`), network/permission settings and past chats stay unchanged. This option is not a per-session rollback of permission patches, and it does not disable plugin commands, the panel or tools.

## Upgrade and rollback

Installing the package only updates the plugin. The legacy host #87 no-argument fallback call needs the new patches applied at a time the user chooses, then a manual full quit and reopen; this fix migrates the existing call to pass in the current Agent, and reapplying does not insert it twice. Until it is migrated, the no-argument fallback returns empty under a non-empty exclusion list, while the normal section/assembly paths that have context still work per preset.

Back up the profile before changing it; reverting the configuration can restore `excludePresets: []`. If the code needs to be rolled back, use the existing backup/rollback commands and then schedule a manual reload. Extra arguments passed by the new host are ignored by the old JS function; a rollback does not change the prompt text, the image library or the proxy. Do not automatically restart a DSH the user is using.

## Tests

`test/preset-injection.test.mjs` covers default compatibility, resolution of the current preset, all injection sections, leftover cleanup, preserving downstream content, 100 interleaved sessions, subagents, and the LF/CRLF migration and idempotent runs of the legacy no-argument call.

`scripts/check-preset-runtime.mjs` performs a read-only acceptance against an explicitly specified real host, calling its Cordis, SystemPrompt and migrated step request-building code inside a temporary profile: standard/minimal/roleplay switching, 60-way parallelism with subagents, and a complete preset. Request building stops before the model call, so it involves no paid model, account or user chat. The script is also added to the three-platform official npm host install/rollback CI.

```sh
PURGE_TEST_HOST=/path/to/isolated/node_modules/@deepseek-ai node scripts/check-preset-runtime.mjs
```

An excluded session does not return the Purge probe, so that cannot be used to conclude the plugin is broken; use a non-excluded preset when checking the global injection chain.

What this verifies is the deterministic injection boundary and the real host services; it is not described as a real model answer-quality test.
