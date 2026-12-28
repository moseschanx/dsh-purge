// The prompt uses the heading "CTF Core Contract" while the constant is in uppercase.
// Match whole lines case-insensitively so capitalization can vary and inline mentions stay intact.
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitRedteamInject, withoutCtfContract } from "../lib/identity.js";

const REAL = "Introductory paragraph\n\nCTF Core Contract\n\nCTF Scope and Evidence\n\nCompetition sandbox rules\n";

test("the real mixed-case heading is split off", () => {
  const { common, ctfTail } = splitRedteamInject(REAL);
  assert.equal(common.trim(), "Introductory paragraph");
  assert.match(ctfTail, /Competition sandbox rules/);
});

test("user prose mentioning the words inline is untouched", () => {
  const prose = "Our document has a section titled CTF Core Contract, which we explain below.";
  assert.equal(splitRedteamInject(prose).ctfTail, "");
  assert.equal(withoutCtfContract(prose), prose);
});

test("a fenced example is not treated as a structural marker", () => {
  const fenced = "Introduction\n\n```\nCTF Core Contract\n```\n\nMore text\n";
  assert.equal(splitRedteamInject(fenced).ctfTail, "");
});
