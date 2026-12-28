 // [dsh-purge] Patch aggregation entry; the exports are verbatim identical to core.js.
import { PATCHES } from './prompt.mjs';
import { CODE_PATCHES } from './code.mjs';
import { ENGINE_PATCHES } from './engine.mjs';
import { NEW_TOOL_PATCHES } from './new-tools.mjs';
import { OPT_IN_PATCHES } from './opt-in.mjs';
import { STABILITY_PATCHES } from './stability.mjs';

export const ALL_PATCHES = [...PATCHES, ...CODE_PATCHES, ...ENGINE_PATCHES, ...NEW_TOOL_PATCHES, ...OPT_IN_PATCHES, ...STABILITY_PATCHES];

 /** Upgrade chain for the same cleanup. Apply still applies all of ALL_PATCHES; only the cleanup page / counts show it merged into one row. */
export const PATCH_DISPLAY_GROUPS = {
  disclaimer: [1, 2, 3],
  approval_sentence: [5, 11, 12],
  desktop_update: [45, 46],
   // #85/#86 have been superseded by #90 (RESTORE_NATIVE_STEERING) and removed from ALL_PATCHES,
   // so keeping the group here would only leave dead ids that can never match; hence removed.
  hang: [87, 88],
  hooks_deny: [30, 31],
  hooks_steer: [64, 65],
};
