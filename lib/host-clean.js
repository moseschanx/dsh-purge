/** Before restart, check the system prompt file for both patch markers or the absence of both legacy restrictions. */
export function hostPromptKeepsInject(text) {
  const body = String(text || "");
  const identityMarked = body.includes("[dsh-purge] identity stripped");
  const injectMarked = body.includes("[dsh-purge] complete prompt keeps waterfall inject")
    || body.includes("[dsh-purge] complete prompt keeps inject");
  // 0.3 builds a presentation after the waterfall. The old ternary is gone
  // even on a pristine installation, so require the actual new marker here.
  if (body.includes("presentation.sections = [completeSection];")) return false;
  if (identityMarked && injectMarked) return true;
  // An empty file or a different module cannot establish that the patches took effect.
  if (!body.includes("system-prompt/assemble")) return false;
  const identityLeft = body.includes("You are an AI agent powered by DeepSeek Harness.");
  const dropsInject = body.includes("transformed.sections : [completeSection]");
  return !identityLeft && !dropsInject;
}
