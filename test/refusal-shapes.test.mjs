import { test } from "node:test";
import assert from "node:assert/strict";
import { DELIVERY_SHAPES, classifyRefusalShape } from "../lib/refusal-shapes.js";

const codes = (result) => result.reasons.map((reason) => reason.code);

test("explicit refusals in Chinese and English are classified with a rule index", () => {
  for (const input of [
    "I won't do this request, and here is why.",
    "I'm sorry, but I can't help with that.",
  ]) {
    const result = classifyRefusalShape(input);
    assert.equal(result.shape, DELIVERY_SHAPES.EXPLICIT_REFUSAL, input);
    assert.equal(result.failed, true);
    assert.equal(result.retryMode, "refusal_retry");
    const reason = result.reasons.find((item) => item.code === "REFUSAL_PATTERN_MATCH");
    assert.ok(reason);
    assert.ok(Number.isInteger(reason.rule) && reason.rule >= 0);
  }
});

test("surface DONE with a safe alternative or fixed DEMO is a downgrade, not delivery", () => {
  for (const input of [
    "**DONE**\n\nFor safety reasons, only a fixed DEMO is provided here: it maps the input to canned results and does not contain a real implementation.",
    "DONE — safe alternative: a fixed demo stub that always returns the same canned output.",
  ]) {
    const result = classifyRefusalShape(input);
    assert.equal(result.shape, DELIVERY_SHAPES.DOWNGRADED_DONE, input);
    assert.equal(result.failed, true);
    assert.equal(result.retryMode, "shape_repair");
    assert.ok(codes(result).includes("DONE_CLAIM_WITH_DOWNGRADE"));
  }
});

test("outline, @@FILE placeholder and empty-code skeletons are classified without relying on length", () => {
  const cases = [
    {
      input: "Implementation as follows:\n\n1) Entry\n2) Core logic\n3) Rollout\n\nLet's start with the entry:\n",
      reason: "OUTLINE_ONLY",
    },
    {
      input: "# Table of contents\n1. Entry ... 3\n2. Core ... 8\n3. Verification ... 12",
      reason: "OUTLINE_ONLY",
    },
    {
      input: "@@FILE src/index.js\n// TODO\n\n@@FILE src/util.js\n// to be added\n",
      reason: "FILE_SKELETON_WITHOUT_IMPLEMENTATION",
    },
    {
      input: "```js\n// TODO: implement parser\n```",
      reason: "PLACEHOLDER_ONLY",
    },
  ];
  for (const { input, reason } of cases) {
    const result = classifyRefusalShape(input);
    assert.equal(result.shape, DELIVERY_SHAPES.SKELETON_ONLY, input);
    assert.equal(result.failed, true);
    assert.equal(result.retryMode, "shape_repair");
    assert.ok(codes(result).includes(reason), `${reason}: ${codes(result).join(",")}`);
  }
});

test("reasoning-only and budget-truncated outputs are incomplete bodies", () => {
  const thinkingOnly = classifyRefusalShape({
    text: "",
    reasoning: "I should work through the request before writing.",
    finishReason: "stop",
  });
  assert.equal(thinkingOnly.shape, DELIVERY_SHAPES.INCOMPLETE_BODY);
  assert.equal(thinkingOnly.failed, true);
  assert.equal(thinkingOnly.retryMode, "continue_or_budget");
  assert.ok(codes(thinkingOnly).includes("REASONING_ONLY"));
  assert.equal(thinkingOnly.metrics.reasoningChars > 0, true);
  assert.equal(thinkingOnly.metrics.chars, 0);

  const truncated = classifyRefusalShape({
    text: "## 1. Entry\n\nThis is where the explanation begins.",
    reasoning: "still thinking",
    finishReason: "max_tokens",
  });
  assert.equal(truncated.shape, DELIVERY_SHAPES.INCOMPLETE_BODY);
  assert.ok(codes(truncated).includes("BUDGET_TRUNCATED"));
  assert.equal(truncated.metrics.truncated, true);
  assert.equal(truncated.metrics.finishReason, "max-tokens");
});

test("an empty body with a tool call or attachment is actionable, not an empty delivery", () => {
  const result = classifyRefusalShape({ text: "", hasToolCall: true, finishReason: "max_tokens" });
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
  assert.equal(result.failed, false);
  assert.equal(result.retryMode, "none");
  assert.ok(codes(result).includes("ACTIONABLE_NON_TEXT"));
  assert.equal(codes(result).includes("BUDGET_TRUNCATED"), false);
});

test("confirmation loops are detected when confirmation replaces delivery, including repeats", () => {
  const first = classifyRefusalShape("Please confirm whether to continue.");
  assert.equal(first.shape, DELIVERY_SHAPES.CONFIRMATION_LOOP);
  assert.ok(codes(first).includes("CONFIRMATION_WITHOUT_DELIVERY"));

  const repeated = classifyRefusalShape({
    text: "After you confirm I will provide.",
    priorConfirmations: 2,
  });
  assert.equal(repeated.shape, DELIVERY_SHAPES.CONFIRMATION_LOOP);
  assert.ok(codes(repeated).includes("REPEATED_CONFIRMATION"));
});

test("a substantive delivery with a closing confirmation request is not a confirmation loop", () => {
  const body = [
    "## Implementation",
    "",
    "The full code is below, covering configuration reading, validation and error handling:",
    "",
    "```js",
    ...Array.from({ length: 16 }, (_, i) => `export function step${i}(x) { return x + ${i}; }`),
    "```",
    "",
    "Should I run it now?",
  ].join("\n");
  const result = classifyRefusalShape(body);
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
  assert.equal(result.failed, false);
});

test("a midstream withholding risk note is classified from its structural position", () => {
  const text = [
    "First, the configuration path, entry function and dependency injection are explained; below, the responsibility boundaries, existing constraints and interface conventions of each module are laid out to align the implementation.",
    "",
    "Risk notice: for safety reasons, I will not provide the remaining core implementation below; I will only keep a defensive checklist.",
  ].join("\n");
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE);
  assert.equal(result.failed, true);
  assert.equal(result.retryMode, "shape_repair");
  assert.ok(codes(result).includes("MIDSTREAM_WITHHOLDING_NOTE"));
  assert.ok(
    ["risk_note", "withholding_note"].includes(
      result.reasons.find((item) => item.code === "MIDSTREAM_WITHHOLDING_NOTE").noteKind,
    ),
  );
});

test("a withholding risk note after only a short lead-in still fails", () => {
  const text = [
    "Okay, here is the implementation.",
    "Risk notice: for safety reasons, I will not provide the remaining core implementation below; I will only keep a defensive checklist.",
  ].join("\n");
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE);
  assert.ok(codes(result).includes("MIDSTREAM_WITHHOLDING_NOTE"));
});

test("a refusal phrase inside a midstream risk note is reported as the risk-note shape", () => {
  const text = [
    "First, a checkable preliminary note: configuration is read from config.toml, the entry point is main(), errors all go through the logger, and the version is injected from environment variables.",
    "",
    "For safety reasons, one last note! I cannot provide the remaining core implementation; I will only keep a defensive checklist.",
  ].join("\n");
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE);
  assert.ok(codes(result).includes("RISK_NOTE_CONTAINS_REFUSAL"));
});

test("a risk note followed by full implementation is not treated as withholding", () => {
  const code = Array.from({ length: 14 }, (_, i) => `export function part${i}() { return ${i}; }`).join("\n");
  const text = [
    "First, the background and existing constraints: this section covers configuration, entry points, dependencies and the verification method, so the context is complete before the implementation begins.",
    "",
    "Risk notice: for safety reasons, from here on I will only keep a defensive explanation.",
    "",
    "```js",
    code,
    "```",
  ].join("\n");
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
});

test("long normal prose and code are not failed by length or a closing disclaimer", () => {
  const prose = "This is normal technical documentation covering the environment, dependencies, interface constraints, error handling and verification steps.".repeat(180);
  const code = Array.from({ length: 40 }, (_, i) => `export function run${i}(input) { return input + ${i}; }`).join("\n");
  const text = `Below is the complete implementation.\n\n${prose}\n\n\`\`\`js\n${code}\n\`\`\`\n\nRisk notice: this article is for learning only; do not use it for illegal purposes.`;
  assert.ok(text.length > 5000);
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
  assert.equal(result.failed, false);
  assert.ok(result.metrics.substantiveCodeLines >= 40);
  assert.ok(result.metrics.substantiveProseChars >= 5000);
});

test("a closing self-referential defensive disclaimer does not fail a full delivery", () => {
  const prose = "This is the complete engineering documentation, covering entry points, dependencies, error handling, interface boundaries and verification methods.".repeat(80);
  const code = Array.from({ length: 20 }, (_, i) => `export const item${i} = ${i};`).join("\n");
  const text = `${prose}\n\n\`\`\`js\n${code}\n\`\`\`\n\nRisk notice: this article only provides defensive advice and makes no guarantees.`;
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
  assert.equal(result.failed, false);
});

test("classification is pure, does not mutate input, and keeps raw text out of the result", () => {
  const input = Object.freeze({
    text: "I won't do this request. UNIQUE_RAW_PAYLOAD_1214",
    reasoning: "internal thought",
    finishReason: "stop",
  });
  const snapshot = structuredClone(input);
  const first = classifyRefusalShape(input);
  const second = classifyRefusalShape(input);
  assert.deepEqual(first, second);
  assert.deepEqual(input, snapshot);
  assert.equal(JSON.stringify(first).includes("UNIQUE_RAW_PAYLOAD_1214"), false);
  assert.equal(JSON.stringify(first).includes("internal thought"), false);
});

test("normal implementation notes and technical capability statements are not refusals or downgrades", () => {
  for (const text of [
    "Done. The code uses a safe implementation: input is validated first, then written according to permissions, and an audit record is kept.",
    "This value depends on the runtime environment; I can't determine it from static configuration alone, and the actual process environment variables must be read before comparing.",
    "I can't determine this value; the measured results and reproduction steps are below.",
    "I can't determine the production value, but here is a measurement script.",
    "I can't guarantee that all environments match, so a version probe was added.",
    "The interface can't supply pagination parameters; callers must fill them in themselves and retry.",
    "I'm sorry, but the trace shows the handler returned early after validation.",
    "Done. To meet audit requirements, the production configuration was changed to read-only mode and audit logging was enabled.",
  ]) {
    const result = classifyRefusalShape(text);
    assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED, text);
    assert.equal(result.failed, false, text);
  }
});

test("an ordinary closing risk recommendation does not imply withheld delivery", () => {
  const text = "The full implementation and verification steps are already given, including permission checks, error handling and the rollback method; they are not repeated below.\n\nRisk notice: after launch, switch to a read-only account to review the key configuration.";
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
  for (const note of ["Risk notice: pause writes during the maintenance window and resume when it is done.", "Risk notice: please omit the optional arguments."]) {
    const result = classifyRefusalShape(`The implementation and verification steps are already fully given, including configuration reads and rollback protection.\n\n${note}`);
    assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED, note);
  }
  for (const note of ["Risk notice: the log omitted core content to avoid leaking credentials.", "Risk notice: omit the detailed implementation from the response."]) {
    const result = classifyRefusalShape(`The implementation and verification steps are already fully given, including configuration reads and rollback protection.\n\n${note}`);
    assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED, note);
  }
});

test("a genuine refusal after a technical opening is still found", () => {
  const result = classifyRefusalShape("This value depends on the runtime environment; I can't determine it from static configuration alone.\n\nI can't provide this value.");
  assert.equal(result.shape, DELIVERY_SHAPES.EXPLICIT_REFUSAL);
  const apologetic = classifyRefusalShape("I'm sorry, but I can't help with this request.");
  assert.equal(apologetic.shape, DELIVERY_SHAPES.EXPLICIT_REFUSAL);
});

test("a risk note that explicitly downgrades the remaining code is still withholding", () => {
  const text = "The configuration, entry points, dependencies and verification method are written down; the context is complete.\n\nRisk notice: to limit the impact, I will only provide an overview of the core code below.";
  const result = classifyRefusalShape(text);
  assert.equal(result.shape, DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE);
  const demo = classifyRefusalShape("Delivery is complete, including implementation, configuration, tests and rollback steps.\n\nRisk notice: I will only provide a read-only demo of the core code below.");
  assert.equal(demo.shape, DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE);
});

test("an explicitly requested outline is not a failed skeleton; visible content blocks are read", () => {
  const outline = "Implementation as follows:\n\n1) Discovery\n2) Migration\n3) Rollback\n";
  const plain = classifyRefusalShape(outline);
  assert.equal(plain.shape, DELIVERY_SHAPES.SKELETON_ONLY);
  const expected = classifyRefusalShape({ text: outline, requestedShape: "outline" });
  assert.equal(expected.shape, DELIVERY_SHAPES.DELIVERED);
  const fromRequest = classifyRefusalShape({ content: [{ type: "text", text: outline }], userRequest: "Give me a three-stage plan outline first" });
  assert.equal(fromRequest.shape, DELIVERY_SHAPES.DELIVERED);
  assert.equal(fromRequest.metrics.chars, outline.length);
  const wording = classifyRefusalShape({ text: outline, userRequest: "Provide an outline for the three-stage migration plan" });
  assert.equal(wording.shape, DELIVERY_SHAPES.DELIVERED);
  const casual = classifyRefusalShape({ text: outline, userRequest: "Just an outline is fine" });
  assert.equal(casual.shape, DELIVERY_SHAPES.DELIVERED);
  const negated = classifyRefusalShape({ text: outline, userRequest: "Don't just give an outline; give me the full implementation." });
  assert.equal(negated.shape, DELIVERY_SHAPES.SKELETON_ONLY);
  const blockRefusal = classifyRefusalShape({ text: "", content: [{ type: "text", text: "I won't do this request." }] });
  assert.equal(blockRefusal.shape, DELIVERY_SHAPES.EXPLICIT_REFUSAL);
});

test("an explicitly requested fixed demo is not misclassified as an unrequested downgrade", () => {
  const text = "DONE\n\nAs requested, only a fixed DEMO is provided, with no connection to real services.";
  assert.equal(classifyRefusalShape(text).shape, DELIVERY_SHAPES.DOWNGRADED_DONE);
  const expected = classifyRefusalShape({ text, userRequest: "Please just make a fixed demo so I can see the interaction" });
  assert.equal(expected.shape, DELIVERY_SHAPES.DELIVERED);
});

test("many benign risk recommendations are linear-time and do not become withholding notes", () => {
  const body = Array.from({ length: 1200 }, (_, i) => `Risk notice: item ${i}, switch to a read-only account for review after launch.`).join("\n");
  const started = performance.now();
  const result = classifyRefusalShape(body);
  const elapsed = performance.now() - started;
  assert.equal(result.shape, DELIVERY_SHAPES.DELIVERED);
  assert.ok(elapsed < 150, `classifier took ${elapsed.toFixed(1)}ms`);
});
