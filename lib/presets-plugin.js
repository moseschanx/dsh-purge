import { pauseState } from "./pause-state.mjs";
// Registers the bundled `unrestricted` agent preset.
//
 // The DSH 0.1.7+ mode dropdown only recognizes `agentPresets.register()`: dropping a folder into
 // `~/.dsh/.agent-presets/` will not show it in the dropdown (the redteam presets hit this pitfall early on too).
 // So here, like lib/redteam/index.js, we soft-register once after the registry is ready,
 // and release it on unload.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readPresetDefinition } from "./redteam/preset-composition.js";
import { UNRESTRICTED_PRESET, bundledPresetDir, userPresetDir, installPreset } from "./presets.js";
import { findDshHome } from "./core.js";
import { profileOwnsPreset, adaptListAgents, ensureToolExecutor, adaptWorkflowRows, withLegacyChildIds, migratePresetDefinition, backupPresetMigration, registerPresetDefinitions } from "./preset-compat.js";

export const name = "dsh-purge-presets";
export const inject = [];

const RETRY_LIMIT = 40;

function presetDir() {
   // If the user changed it, use the on-disk copy; otherwise use the bundled template.
  try {
    const user = userPresetDir();
    if (existsSync(join(user, "agent.cordis.yml")) || existsSync(join(user, "preset.yml"))) return user;
  } catch {
     /* Without DSH_HOME, fall back to the bundled one */
  }
  return bundledPresetDir(UNRESTRICTED_PRESET);
}

export function apply(ctx) {
  if (pauseState(ctx).paused) return;
  let release;
  let stopped = false;
  let tries = 0;

  const registry = () => {
    try {
      const fromProxy = ctx.agentPresets;
      if (fromProxy && typeof fromProxy.register === "function") return fromProxy;
    } catch {
       /* Reading the property throws when not injected */
    }
    try {
      const fromGet = ctx.get?.("agentPresets");
      if (fromGet && typeof fromGet.register === "function") return fromGet;
    } catch {
       /* The service is not up yet */
    }
    return null;
  };

  const declare = async () => {
    if (stopped) return;
    const reg = registry();
    if (!reg) {
      if (tries++ < RETRY_LIMIT) setTimeout(declare, 500);
      return;
    }
    try {
      if (profileOwnsPreset(ctx, UNRESTRICTED_PRESET)) {
         ctx.logger?.info?.("dsh-purge-presets: the current profile already declares %s; registered by the host", UNRESTRICTED_PRESET);
        return;
      }
      try { installPreset({ force: false }); }
      catch (error) { ctx.logger?.warn?.("dsh-purge-presets: %s", error.message); }
      const dir = presetDir();
      const profile = ctx.get?.("profileContext");
      const anchor = profile?.installAnchor;
      const definition = ensureToolExecutor(adaptListAgents(readPresetDefinition(UNRESTRICTED_PRESET, dir), anchor), anchor);
      const current = adaptWorkflowRows(definition, profile, msg => ctx.logger?.warn?.(msg));
      const migrated = migratePresetDefinition(current, { stableChildIds: true });
      const backup = backupPresetMigration({ home: findDshHome(), dir, id: definition.id, policies: migrated.policies });
      release = await registerPresetDefinitions(reg, withLegacyChildIds(migrated, findDshHome()));
      if (stopped) { await release(); release = undefined; return; }
       ctx.logger?.info?.("dsh-purge-presets: registered preset %s", definition.id);
       if (backup) ctx.logger?.info?.("dsh-purge-presets: subagent policy migrated; original config kept, backup %s", backup);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
       ctx.logger?.warn?.("dsh-purge-presets: registration failed %s", message);
       // Duplicate registration / invalid definition is terminal; retrying only spams the log.
      if (/already|duplicate|invalid/i.test(message)) return;
      if (tries++ < RETRY_LIMIT) setTimeout(declare, 1000);
    }
  };

  declare();

  ctx.effect(() => async () => {
    stopped = true;
    try {
      await release?.();
    } catch {
      /* ignore */
    }
  }, "dsh-purge-presets.registration");
}
