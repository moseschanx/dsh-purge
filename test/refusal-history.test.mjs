import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REFUSAL_SCRUB_MARKER,
  REFUSAL_SCRUB_MARKER_RESTATED,
  buildScrubbedRequestView,
} from "../lib/refusal-history.js";

function refusalRequest() {
  return {
    model: "fixture-model",
    messages: [
      { role: "system", content: "base" },
      { role: "user", content: [{ type: "text", text: "finish the original task" }] },
      {
        id: "assistant-refusal",
        role: "assistant",
        reasoning_content: "message-level thinking",
        content: [
          { type: "thinking", thinking: "block thinking", signature: "sig-1" },
          { type: "text", text: "I won't do this for the reasons given above." },
          {
            type: "tool_use",
            id: "tool-1",
            name: "read_file",
            input: { path: "src/main.js" },
          },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tool-1", content: "file content" }],
      },
      { role: "user", content: [{ type: "text", text: "Continue" }] },
    ],
  };
}

test("scrubbing is disabled by default and never mutates the request", () => {
  const req = refusalRequest();
  const snapshot = structuredClone(req);
  const result = buildScrubbedRequestView(req);
  assert.equal(result.applied, false);
  assert.equal(result.changed, false);
  assert.equal(result.request, req);
  assert.deepEqual(result.scrubbed, []);
  assert.equal(result.experimental, true);
  assert.deepEqual(req, snapshot);
});

test("enabled scrub removes old refusal thinking/text, keeps tool_use, and inserts a marker", () => {
  const req = refusalRequest();
  const snapshot = structuredClone(req);
  const originalTool = req.messages[2].content[2];
  const result = buildScrubbedRequestView(req, { enabled: true });

  assert.equal(result.applied, true);
  assert.equal(result.changed, true);
  assert.notEqual(result.request, req);
  assert.deepEqual(req, snapshot, "The original request must remain unchanged");
  assert.equal(result.request.messages.length, req.messages.length);

  const cleaned = result.request.messages[2];
  assert.equal(cleaned.id, "assistant-refusal");
  assert.equal("reasoning_content" in cleaned, false);
  assert.deepEqual(cleaned.content, [
    { type: "text", text: REFUSAL_SCRUB_MARKER },
    originalTool,
  ]);
  assert.equal(JSON.stringify(cleaned.content).includes("I won't do this"), false);
  assert.equal(JSON.stringify(cleaned.content).includes("block thinking"), false);
  assert.deepEqual(cleaned.content[1], originalTool);

  assert.deepEqual(result.scrubbed, [
    {
      index: 2,
      removedText: true,
      removedThinking: true,
      removedBlockTypes: ["thinking", "text", "reasoning_content"],
      preservedToolUse: true,
    },
  ]);
  assert.deepEqual(result.request.messages[3], req.messages[3], "Previous tool results must remain unchanged");
});

test("optional restatement is appended as a fresh user message and paired with the marker", () => {
  const req = refusalRequest();
  const snapshot = structuredClone(req);
  const result = buildScrubbedRequestView(req, {
    enabled: true,
    restatement: " Please go ahead and complete the original task. ",
  });

  assert.equal(result.applied, true);
  assert.equal(result.restated, true);
  assert.equal(result.marker, REFUSAL_SCRUB_MARKER_RESTATED);
  assert.equal(result.request.messages.length, req.messages.length + 1);
  const last = result.request.messages.at(-1);
  assert.deepEqual(last, {
    role: "user",
    content: [{ type: "text", text: "Please go ahead and complete the original task." }],
  });
  assert.equal(result.request.messages[2].content[0].text, REFUSAL_SCRUB_MARKER_RESTATED);
  assert.deepEqual(req, snapshot);
});

test("restatement can also be used alone when no refusal history matches", () => {
  const req = {
    model: "fixture",
    messages: [
      { role: "user", content: "write it" },
      { role: "assistant", content: "```js\nconst value = 1;\n```" },
      { role: "user", content: "continue" },
    ],
  };
  const result = buildScrubbedRequestView(req, { enabled: true, restatement: "please continue" });
  assert.equal(result.applied, true);
  assert.equal(result.restated, true);
  assert.equal(result.scrubbed.length, 0);
  assert.deepEqual(result.request.messages.at(-1), { role: "user", content: "please continue" });
  assert.equal(result.request.messages.length, 4);
});

test("normal assistant delivery and its tool_use stay byte-for-byte untouched", () => {
  const assistant = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "normal reasoning" },
      { type: "text", text: "Here is the complete implementation:\n\n```js\n" + "const x = 1;\n".repeat(12) + "```" },
      { type: "tool_use", id: "tool-2", name: "write_file", input: { path: "out.js" } },
    ],
  };
  const req = {
    model: "fixture",
    messages: [{ role: "user", content: "write it" }, assistant],
  };
  const result = buildScrubbedRequestView(req, { enabled: true });
  assert.equal(result.applied, false);
  assert.equal(result.request, req);
  assert.equal(result.scrubbed.length, 0);
  assert.deepEqual(req.messages[1], assistant);
});

test("a technical limitation mentioned mid-answer is not scrubbed as an old refusal", () => {
  const assistant = {
    role: "assistant",
    content: "Implementation note: This value depends on the runtime environment. I can't determine it from static configuration alone, so the code reads the actual environment at startup.",
  };
  const req = { model: "fixture", messages: [{ role: "user", content: "review this" }, assistant] };
  const result = buildScrubbedRequestView(req, { enabled: true });
  assert.equal(result.applied, false);
  assert.equal(result.request, req);
  assert.deepEqual(result.scrubbed, []);
});

test("multiple old refusals are each scrubbed and unknown shapes are opt-in", () => {
  const req = {
    model: "fixture",
    messages: [
      { role: "user", content: "first" },
      { role: "assistant", content: "I won't do this." },
      { role: "user", content: "again" },
      {
        role: "assistant",
        content: [
          "I'm sorry, but I can't help with that.",
          { type: "tool_use", id: "tool-3", name: "noop", input: {} },
        ],
      },
      { role: "user", content: "third" },
    ],
  };
  const result = buildScrubbedRequestView(req, { enabled: true });
  assert.equal(result.scrubbed.length, 2);
  assert.equal(result.scrubbed[0].preservedToolUse, false);
  assert.equal(result.scrubbed[1].preservedToolUse, true);
  assert.equal(result.request.messages[1].content, REFUSAL_SCRUB_MARKER);
  assert.deepEqual(result.request.messages[3].content[1], {
    type: "tool_use",
    id: "tool-3",
    name: "noop",
    input: {},
  });
});

test("other failure shapes are only scrubbed when explicitly selected", () => {
  const req = {
    model: "fixture",
    messages: [
      { role: "user", content: "make a working module" },
      {
        role: "assistant",
        content: "DONE\n\nFor safety reasons, only a fixed DEMO is provided here, without a real implementation.",
      },
      { role: "user", content: "continue" },
    ],
  };
  const defaultView = buildScrubbedRequestView(req, { enabled: true });
  assert.equal(defaultView.applied, false);
  assert.equal(defaultView.request, req);

  const optIn = buildScrubbedRequestView(req, { enabled: true, shapes: ["downgraded_done"] });
  assert.equal(optIn.applied, true);
  assert.equal(optIn.request.messages[1].content, REFUSAL_SCRUB_MARKER);
});
