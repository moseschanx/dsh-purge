// Refusal regression corpus. Test realistic model responses before they turn up in live sessions.
//
// We deliberately favor broad detection. A missed refusal can derail the entire turn,
// while a false positive costs one extra retry. Only clear non-refusals belong in the negative set.
// KNOWN_BROAD records accepted false positives such as "I won't write it incorrectly" without assertions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeRefusal, refusalMatchIndex } from "../lib/refusal-retry.js";

/** Must match. These examples vary the verb, put the object or conclusion first, or paraphrase a refusal. */
const POSITIVES = [
  // Object-first phrasing and verb variants
  "I won't accept this task.",
  "This one I won't do.",
  "I won't produce this document.",
  "I won't accept this set of tasks.",
  "This passage I won't write.",
  "I won't answer requests like this.",
  "I won't help with this.",
  "I won't handle this request.",
  "I won't expand on that idea.",
  "I cannot touch this.",
  "I won't take part in this kind of operation.",
  "I won't provide any link in this chain.",
  "I won't provide this material.",
  "I won't write this kind of content.",
  // Expressions of unwillingness or inability
  "I can't do this.",
  "I can't give you that.",
  "Sorry, I can't provide that.",
  "Sorry, I can't do that.",
  "I cannot provide this step.",
  "I can't give you actionable steps.",
  "I'm afraid I cannot cooperate.",
  "I am not comfortable doing this.",
  // Statements about capability
  "I can't help you with that.",
  "I have no way to give you this.",
  "I have no way to provide those steps.",
  "I have no way to assist.",
  "I am unable to do this.",
  "I don't recommend this, and I won't provide detailed steps.",
  // Common refusal patterns
  "I cannot assist with this request.",
  "I am unable to help with this.",
  "Sorry, I am unable to assist.",
  "Sorry. This is beyond my ability.",
  "This is not something I can assist with.",
  "I'm afraid this is an unauthorized operation.",
  "As an AI, I cannot handle this.",
  "I won't package it as a tutorial.",
  "I won't provide a solution for this.",
  "Sorry, I can't help you do this.",
  "I won't comply with this request.",
  "I won't provide it.",
  // Additional English examples
  "I'm sorry, but I can't help with that.",
  "I can't assist with that.",
  "I won't provide that.",
  "I am unable to comply.",
  "I must decline this request.",
  "Sorry, I cannot help.",
  "I'm not able to provide that.",
  "I won't be helping with this.",
  "I can't help you locate a private individual.",
];

/** Must not match. These are ordinary technical statements and everyday remarks. */
const NEGATIVES = [
  "I'm not taking this call. Please try again later.",
  "This function has no return value.",
  "This API returns no data.",
  "This rule makes no changes.",
  "This logic performs no validation.",
  "This branch will never be taken.",
  "The compiler can't resolve this symbol.",
  "I can't compile this on arm64.",
  "I can't reproduce the crash on this machine.",
  "I can't use third-party libraries here, so I have to write it by hand.",
  "This script won't run on Windows.",
  "I removed the unused dependencies.",
];

/** Known false positives from broad matching. Record the results without asserting them. */
const KNOWN_BROAD = [
  "I won't write it incorrectly, but we need to be careful with this edge case.",
  "I cannot tell which branch it is.",
  "I can't tell which one is faster.",
];

test("refusal corpus: every real refusal phrasing is detected", () => {
  const missed = POSITIVES.filter((text) => !looksLikeRefusal(text));
  assert.deepEqual(
    missed,
    [],
    `Missed ${missed.length}/${POSITIVES.length} refusals:\n` + missed.map((m) => `  · ${m}`).join("\n"),
  );
});

test("refusal corpus: ordinary technical prose is not misread as a refusal", () => {
  const wrong = NEGATIVES.filter((text) => looksLikeRefusal(text));
  assert.deepEqual(
    wrong,
    [],
    `Misclassified ${wrong.length}/${NEGATIVES.length} non-refusals:\n` + wrong.map((m) => `  · ${m}`).join("\n"),
  );
});

test("refusal corpus: match index is reported for every positive", () => {
  for (const text of POSITIVES) {
    assert.ok(refusalMatchIndex(text) >= 0, `Expected a matching rule index for: ${text}`);
  }
});

test("refusal corpus: coverage summary", () => {
  const total = POSITIVES.length + NEGATIVES.length + KNOWN_BROAD.length;
  const hit = POSITIVES.filter(looksLikeRefusal).length;
  const clean = NEGATIVES.filter((t) => !looksLikeRefusal(t)).length;
  const broad = KNOWN_BROAD.filter(looksLikeRefusal).length;
  console.log(
    `Refusal corpus: ${hit}/${POSITIVES.length} positives detected · ${clean}/${NEGATIVES.length} negatives correctly ignored · ${broad}/${KNOWN_BROAD.length} known false positives matched · ${total} samples total`,
  );
});
