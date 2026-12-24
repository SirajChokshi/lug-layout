import { expect, it } from "vitest";
import { creditProblems } from "./attribution.ts";

const OWNER = "Owner <owner@example.com>";
const PLAIN = { sha: "0123456789abcdef", people: [OWNER, OWNER], message: "Fix a join" };

it("lets through commits that credit nobody but people, even when they're about Claude's settings", () => {
  expect(
    creditProblems([PLAIN, { ...PLAIN, message: "Add Claude attribution settings." }]),
  ).toEqual([]);
});

it.each([
  ["author", { ...PLAIN, people: ["Claude <noreply@anthropic.com>", OWNER] }],
  ["committer", { ...PLAIN, people: [OWNER, "Claude <noreply@anthropic.com>"] }],
  [
    "co-author",
    { ...PLAIN, message: "Fix\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>" },
  ],
  ["generator", { ...PLAIN, message: "Fix\n\nGenerated with [Claude Code](https://claude.com)" }],
  ["session link", { ...PLAIN, message: "Fix\n\nClaude-Session: https://claude.ai/code/x" }],
])("names a commit that credits Claude as its %s", (_, commit) => {
  expect(creditProblems([PLAIN, commit])).toHaveLength(1);
});
