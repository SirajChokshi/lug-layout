import { expect, it } from "vitest";
import { creditProblems, ownerProblems } from "./attribution.ts";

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
  ["bare session link", { ...PLAIN, message: "Fix\n\nhttps://claude.ai/code/session_1" }],
  ["session link", { ...PLAIN, message: "Fix\n\nClaude-Session: https://claude.ai/code/x" }],
])("names a commit that credits Claude as its %s", (_, commit) => {
  expect(creditProblems([PLAIN, commit])).toHaveLength(1);
});

function ownedBy(author: string, committer: string): ReadonlyArray<string> {
  return ownerProblems([{ ...PLAIN, people: [author, committer] }]);
}

it("lets a group land only commits by the owner, whoever pressed the merge button on GitHub", () => {
  const owner = "Siraj Chokshi <SirajChokshi@users.noreply.github.com>";
  const numbered = "Siraj Chokshi <19193347+SirajChokshi@users.noreply.github.com>";
  const github = "GitHub <noreply@github.com>";
  const robot = "robot[bot] <1+robot[bot]@users.noreply.github.com>";

  expect([ownedBy(owner, owner), ownedBy(numbered, numbered), ownedBy(owner, github)]).toEqual([
    [],
    [],
    [],
  ]);
  expect(ownedBy(robot, github)).toEqual([`0123456789ab's author is ${robot}`]);
  expect(ownedBy(owner, OWNER)).toEqual([`0123456789ab's committer is ${OWNER}`]);
  expect(ownedBy(github, github)).toEqual([`0123456789ab's author is ${github}`]);
});
