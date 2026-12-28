# Agent preset scope, session exclusion, and layer switches

## Selecting presets in the panel

The "Presets" page next to "Status" automatically reads the current DSH Agent presets and supports searching by name or ID. After adding or removing presets you can click "Refresh presets". After checking allowlist entries, click "Save and apply"; for other modes click "Save scope". Saving uses the current profile's configEditor and does not modify preset files.

| Mode | Rule | New preset |
| --- | --- | --- |
| All presets | `presetMode: all`, ignores both lists | enabled by default |
| Allowlist | `presetMode: allowlist`, accepts only exact IDs in `includePresets` | disabled by default |
| Exclude specified | `presetMode: exclude`, excludes per the legacy `excludePresets` | enabled by default |

- Legacy config without a mode keeps the original all-or-exclude behavior. Entering the allowlist for the first time makes no preselection. Display names do not participate in matching. Deleting and reusing the same ID keeps the previous selection; the list keeps removed entries so you can uncheck them.
- An empty allowlist, an invalid mode, or a missing verifiable identity means no injection. Subagents decide by their own preset. Session exclusion, layers, and the master switch can still narrow the scope further.
- Auto-continuation, request retries, and message handling also check the preset the request belongs to under allowlists. No new global patch or global management tool is added. Selected sessions support filtering the empty-fallback marker; cross-session whole-round rollback is not enabled in this mode. Panel and manual management commands are retained.
- Host files already written affect all profiles using the same installation. Saving the allowlist preserves existing desktop shell fixes and automatically restores other verifiable shared files. Fully quit and reopen as the dialog instructs; no need to click restore again. See [item-by-item notes and session-log caveats](preset-isolation.md). Changes to the shared host by other profiles can still affect the current profile. Switching back to all or exclude mode also does not automatically write patches. To restore patches, apply manually.
- Preset scope controls only Purge's current session handling. Workspace files, personal skills, independent presets, and historical messages read by DSH itself are not deleted or blocked.

## Historical background of session and layer settings

> Adds two **purely optional** settings: `excludeSessions` (exclude by session id) and `layers` (turn off by layer).
> **When unconfigured, behavior is identical to 1.7.20 word for word**; no default values change.

## 1. Why this is needed

Current state (1.7.20):

- Prompt injection, the boost section, and the capability protocol section all share **the same** `enabled` switch,
  either all on or all off.
- The only exclusion granularity is `excludePresets` — exclude by **preset**, with no way to exclude a **specific session**.

Two real needs arise:

1. A session is running sensitive content and should not be affected by injection, while other sessions continue as usual.
2. Only the boost section (whose wording is stronger) should be turned off, while keeping the main injection and capability protocol.

## 2. New settings

```yaml
- id: dsh-purge
  config:
    enabled: true          # Keeps original semantics: master switch; false overrides everything
    excludePresets: []     # Existing field; semantics unchanged
    # ---- Everything below is optional; omit = behavior unchanged ----
    excludeSessions: []    # Exact exclusion by session id
    layers:                # Turn off per layer; omitted layers stay on
      main: true           # Main injection (prompt-inject.md)
      boost: true          # Tail boost section
      protocol: true       # Capability protocol description
```

### `excludeSessions`

Exact match on session id (case-sensitive, no substring matching). If matched, **none of the three layers are injected** for that session.

- When the session id is unavailable (e.g., `context` missing), exclusion is **not** triggered, to avoid false positives.
- Subagents use their own session id, consistent with the existing `excludePresets` convention.

### `layers`

| Key | Segment | When off |
| --- | --- | --- |
| `main` | `prompt-inject.md` injection | The user-injected body no longer enters the system prompt |
| `boost` | tail boost section | no longer appends the `dsh-purge-boost` section |
| `protocol` | capability protocol description | no longer appends the capability section |

An omitted layer is treated as `true` — turn off only the layer you care about and leave the rest as-is.

## 3. Default-behavior equivalence

This is a hard constraint of this change, pinned by `test/preset-injection-granular.test.mjs`:

- The implementation keeps a **reference implementation (oracle) of the original 1.7.20 decision**;
- For all combinations of 9 `config` × 5 `preset` × 3 layers, assert
  `injectionPolicy(...).allowed` is **equal one by one** to the oracle result;
- Also covers the `context === undefined` path.

That is: **as long as you do not write `excludeSessions` / `layers`, behavior after installing is no different from before.**

`enabled: false` still overrides everything, keeping the original master-switch semantics (covered by dedicated cases).

## 4. Relationship with `excludePresets`

They are independent and cumulative. Decision order:

```
enabled === false            → no injection (master switch)
excludeSessions matches      → no injection
layers[layer] === false      → no injection for that layer
current preset outside enabled scope → no injection
preset info missing and exclusion list non-empty → no injection (existing leak-prevention convention)
```

## 5. Boundaries

- This change **does not touch** host patches, permissions, sandbox, or approvals.
- No default values are modified: defaults for `enabled`, `excludePresets`, `boost`, `refusalRetry`
  are all preserved as-is.
- Excluded sessions keep the persona, workspace rules, tools, and variables supplied by the assembly service;
  only Purge's own sections are cleaned (following the existing `withoutPurgeInjection` logic).

## 6. Panel UI

Preset selection is on the "Presets" page. Other settings are under "Prompt → Injection and layering".

| Control | Written field |
| --- | --- |
| Enable injection | `enabled` |
| Main injection / tail boost section / capability protocol description | `layers.main` / `layers.boost` / `layers.protocol` |
| Preset mode / allowlist | `presetMode` / `includePresets` |
| Exclude by preset | `excludePresets` |
| Exclude by session | `excludeSessions` |

After turning off "Enable injection", Purge keeps the panel and saved layer/exclusion settings and does not automatically restore injection. You can switch to "Status" to view the host, then return to "Prompt → Injection and layering" to turn it on again. Deactivation in the DSH plugin manager is still handled by the host.

If the host cannot temporarily confirm identity or read the switch value, the panel shows the specific error. Clicking "Re-read injection settings" only reads the current value and does not resend the last save request.

### Write paths

The preset page reads the list via `GET /dsh-purge/presets`, and saving uses POST on the same path and verifies the scope version from the last read. Other injection settings use `POST /dsh-purge/inject-config`. Both call the host service
`ctx.get("configEditor").edit(entry, change)`:

- Validation, persistence, and Loader coordination are all left to the host; do not hand-write profile files;
- If `configEditor` is unavailable or the entry cannot be located, return `503` and show it in the UI;
  **do not set up a direct-file-write fallback**;
- Only relevant fields are written (`presetMode` / `includePresets` / `excludePresets` / `excludeSessions` / `layers` / `enabled`),
  other config is kept as-is, avoiding the UI overwriting other items the user wrote by hand.

### Reload safety

`configEditor.edit` makes the Loader re-coordinate that entry. The host contract's
`systemPrompt.section(section)` returns a disposer (`() => void`), and `addPromptSection`
already registers cleanup via `ctx.effect`, so the old section is correctly disposed on reload and is not registered twice.

### Build artifacts

`client.js` is regenerated with the repo's own script and verified by the upstream check mode:

```sh
node packages/purge-panel/scripts/build.mjs --community --check
# PASS: checked-in bundle matches source
```

## 7. Regression

```sh
node --test test/preset-injection-granular.test.mjs test/inject-config.test.mjs
```

23 new items added (11 decision-equivalence + 12 config read/write), all passing.

Full comparison against upstream master:

| | tests | pass | fail |
| --- | --- | --- | --- |
| Upstream master | 792 | 757 | 4 |
| This change | 815 | 780 | 4 |

Failures are exactly the same (`cwd-compat`, `desktop-presets`, `desktop-registration`, and one concurrent status read,
all limited by the local environment), **no new failures**.
