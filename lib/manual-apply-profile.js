import { desktopResourcesForHost, resolveProfile } from "./instance.js";
import { detectSurface } from "./surface.js";

// A bundled CLI may run a Web session in an Electron process. Resolve the
// same profile as Maintenance before desktop cleanup, extraction or backup.
export function manualApplyProfileError(state, options = {}) {
  const caller = detectSurface(options);
  const desktop = state.surface === "desktop" || desktopResourcesForHost(state.ai_base);
  if (!desktop && caller !== "desktop") return "";
  if (state.surface === "web" && caller === "desktop")
     return "The desktop process does not match the Web target; apply stopped. Check the host entry point.";
  if (caller !== "desktop")
     return "The current process is not a desktop host; writes to the desktop installation are blocked. Do this in the corresponding desktop instance.";
  let profile;
  try {
    profile = resolveProfile(state.dsh_home, options);
  } catch (error) {
     return "Could not confirm the desktop app target; the desktop installation was not written." + error.message;
  }
  if (/^(web|tui|headless)$/i.test(profile.name))
     return "The current profile is " + profile.name + "; writes to the desktop installation are blocked. Check the launch entry point and DSH_PROFILE.";
  return "";
}
