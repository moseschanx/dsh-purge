import path from "node:path";

// dsh-ohos v0.2.10 creates a supervised Node worker, then runs this exact
// local Web CLI. Neither a platform name nor an arbitrary worker is enough.
export function supervisedCoreId() {
  if (process.platform !== "openharmony") return undefined;
  const worker = process.getBuiltinModule?.("worker_threads");
  const home = process.env.HOME || process.env.DSH_HOME;
  if (!home || !path.isAbsolute(home) || worker?.isMainThread !== false || !worker.parentPort ||
      !(process.env.NODE_BRIDGE_READONLY_ROOT || process.env.DSH_RESFILE)) return undefined;
  const root = process.env.DSH_ROOT || path.join(home, "payload", "dsh");
  const entry = path.join(root, "lib", "bin.js");
  const args = [entry, "--profile", "web", "--port", process.env.DSH_PORT || "3081",
    "--host", "127.0.0.1", "--no-open"];
  if (process.argv.length !== args.length + 1 || !args.every((arg, i) => process.argv[i + 1] === arg)) return undefined;
  return Number.isSafeInteger(worker.threadId) && worker.threadId > 0 ? worker.threadId : undefined;
}

// DSH exposes the live agent registry on the current host. A long-running tool
// can leave session files untouched for minutes. Never infer idleness from disk.
export function webRestartDeferral(ctx) {
  if (process.platform === "openharmony" && !supervisedCoreId()) return {
    ok:false, restarting:false, deferred:true, reason:"unverified-supervisor",
    error:"Could not confirm that the current core is managed by dsh-ohos; automatic restart cancelled. Restart the core manually in the app.",
  };
  const unavailable = {
    ok: false, restarting: false, deferred: true, reason: "turn-status-unavailable",
    error: "Could not confirm that the current DSH Web session is idle; restart cancelled. Restart manually after the task finishes.",
  };
  try {
    const registry = typeof ctx?.get === "function" ? ctx.get("agents") : ctx?.agents;
    const agents = registry?.list?.();
    if (!Array.isArray(agents)) {
      // Unsupported async implementations must not leave unhandled rejections.
      if (typeof agents?.then === "function") Promise.resolve(agents).catch(() => {});
      return unavailable;
    }
    for (const agent of agents) {
      const status = agent?.status;
      if (status === "running") {
        return {
          ok: false, restarting: false, deferred: true, reason: "turn-in-flight",
          error: "DSH Web still has sessions running tasks; restart cancelled. Wait for the tasks to finish before restarting.",
        };
      }
      if (status !== "idle") return unavailable;
    }
    return null;
  } catch {
    return unavailable;
  }
}
