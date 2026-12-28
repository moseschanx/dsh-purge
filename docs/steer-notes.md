# Steer delivery and escalation acceptance (1.6.27)

## What this fixed

DSH's `next-step` means the message is consumed at the next step of the current turn; `next-turn` means a later turn. A steer does not interrupt a model request that has already been sent; it is consumed at the next step boundary.

Upstream 1.1.69 changed the public `steer()`, and 1.1.71 only restored the lower layers while still turning UI queue steers into followups (upstream #121). This fork's 1.6.26 restored the UI branch, but the newly added degradation logic conflated two states: the message is already at next-step, or the agent is no longer running. Both were deleted and re-appended to next-turn.

Consequently: after the first successful steer, a repeated request withdraws that delivery; steering an idle queue [a,b] with a turns it into [b,a]. The frontend relies on stale requests converging as a no-op, and may use a queue projection that has not been updated yet, so these cases cannot all be converted into followup.

1.6.27 restores only the native guard, the prompt(mode) split, the queue case and the public steer. Duplicate/stale requests keep the native error codes and frontend handling; messages are not rebuilt or reordered. The native post-abort send handling is preserved. Waiting for answers, other patches and user prompts are out of scope for this change.

## Precise migration and status

#90 covers the controller and agent-loop:

- Native files: once all required branches are confirmed, treated as complete and not written.
- Old #85, queue #86, 1.1.69 public steer, 1.1.71 restore comment, 1.6.26 #90: only reverse-replace recognized fragments.
- Mixed legacy leftovers: write only when the whole target file can be confirmed recovered.
- Unrecognized rewrites: no partial writes; strictFiles reports pattern_not_found; diagnose first, do not overwrite user content.

Migrated files carry a behaviorless #90 comment, so that the generic host-upgrade detection does not mistake a restored file for a fresh original and overwrite existing backups. Reapplying does not append content. Plugin rollback and host restore are different actions; use the existing backup flow, check targets and hashes, and keep settings the user changed afterwards. Do not overwrite the current configuration with a whole old profile.

## Tests

- `test/steer-migration.test.mjs`: native, 1.1.69, 1.1.71, old fork, 1.6.26, mixed states; LF/CRLF, reapply, unknown rewrites.
- `test/steering-runtime.test.mjs`: runs the real DSH 0.2.1-rc.2 controller, inbox, send and UI steerQueue methods; in-memory services and projections simulate repeated shortcuts, delayed refresh, turn-state switches, already-claimed messages, FIFO, editing and deletion.
- `test/steering-files.test.mjs`: real backup, write, reapply and restore in a temporary host directory; the user-configuration sentinel stays unchanged.

The old implementation serves as a negative control and must reproduce the failure; the new implementation must pass the same scenarios. Fixtures contain only public host methods, with no personal sessions, addresses, prompts or tokens. Sources and file SHA256 are recorded in the fixtures.

You can use `PURGE_TEST_HOST=/path/to/node_modules/@deepseek-ai node --test test/steering-runtime.test.mjs` to load the local methods read-only and run after migrating in memory. It does not start or restart DSH and does not call a model. This is a function- and protocol-level runtime test, not a full desktop/model acceptance.

## Confirmation checklist for #25

The reporter needs to provide the system, the DSH version and the plugin version, and confirm whether it has been applied after installation and manually reopened. Distinguish steering directly from the input box, the queue button and the empty-input shortcut; describe single or repeated operations, and whether the agent is still generating. If a single operation still fails, the shortest reproduction steps with an ordinary task or redacted error codes are needed; a whole configuration/log is not required.

This version fixes the confirmed regression; until the reporter provides the information above, not all possible causes of #25 are marked as resolved.
