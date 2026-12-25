import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  landBatch,
  passingBatch,
  type Candidate,
  type Landing,
  type LeftOut,
  type MainBranch,
  type Merging,
} from "./batch.ts";
import { output } from "./git.ts";

const OPENED_FOR_ALL = 100;
let repository: string;

function git(...args: ReadonlyArray<string>): string {
  return output("git", args, repository).trim();
}

function commit(files: Readonly<Record<string, string>>, message: string): string {
  for (const [file, text] of Object.entries(files)) writeFileSync(join(repository, file), text);
  git("add", "--all");
  git("commit", "--quiet", "--message", message);
  return git("rev-parse", "HEAD");
}

function pullRequest(
  number: number,
  files: Readonly<Record<string, string>>,
  from = "main",
): Candidate {
  git("checkout", "--quiet", "-b", `pull-${number}`, from);
  const head = commit(files, `work on ${number}`);
  git("checkout", "--quiet", "main");
  return { number, head, title: `Change ${number}`, message: `Why ${number}` };
}

function everyCallResolves(tip: string): boolean {
  const lines = git("grep", "-h", "-E", "^(define|call) ", tip).split("\n");
  const defined = new Set(lines.flatMap((line) => /^define (\w+)$/.exec(line)?.[1] ?? []));
  return lines.every((line) => {
    const called = /^call (\w+)$/.exec(line)?.[1];
    return called === undefined || defined.has(called);
  });
}

function tested(runs: string[] = []): (landings: ReadonlyArray<Landing>) => Promise<boolean> {
  return async (landings) => {
    const tip = landings.at(-1)?.commit ?? "main";
    runs.push(git("rev-parse", `${tip}^{tree}`));
    return everyCallResolves(tip);
  };
}

function mainThatMerges(
  before: (merging: Merging) => void = () => {},
  mergedTree: (merging: Merging) => string = ({ head }) =>
    git("merge-tree", "--write-tree", "main", head),
): MainBranch {
  return {
    tip: () => git("rev-parse", "main"),
    openedForAll: (landings) => ({
      number: OPENED_FOR_ALL,
      head: landings.at(-1)?.commit ?? "main",
      title: `Land ${landings.length} pull requests`,
      message: "",
      method: "merge",
    }),
    mergedTree: async (merging) => mergedTree(merging),
    merge: async (landing) => {
      before(landing);
      const subject = `${landing.title} (#${landing.number})`;
      if (landing.method === "merge") {
        git("merge", "--quiet", "--no-ff", "--no-stat", "--message", subject, landing.head);
      } else {
        git("merge", "--quiet", "--squash", "--no-stat", landing.head);
        git("commit", "--quiet", "--message", subject);
      }
      return git("rev-parse", "main");
    },
  };
}

async function landedInGroups(pulls: ReadonlyArray<Candidate>): Promise<ReadonlyArray<LeftOut>> {
  const leftOut: LeftOut[] = [];
  let waiting = pulls;
  while (waiting.length > 0) {
    const base = git("rev-parse", "main");
    const group = await passingBatch(repository, base, waiting, tested());
    await landBatch(repository, base, group.landings, mainThatMerges());
    leftOut.push(...group.leftOut);
    waiting = group.later;
  }
  return leftOut;
}

function subjects(...range: ReadonlyArray<string>): ReadonlyArray<string> {
  const log = git("log", "--reverse", "--first-parent", "--format=%s", ...range);
  return log === "" ? [] : log.split("\n");
}

function subjectsSince(base: string): ReadonlyArray<string> {
  return subjects(`${base}..main`);
}

beforeEach(() => {
  repository = mkdtempSync(join(tmpdir(), "verify-batch-"));
  git("init", "--quiet", "--initial-branch", "main");
  git("config", "user.name", "Builder");
  git("config", "user.email", "builder@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "/dev/null");
  commit({ "library.txt": "define snap\n", "notes.txt": "first\n" }, "start");
});

afterEach(() => rmSync(repository, { recursive: true }));

describe("a group of pull requests", { timeout: 60_000 }, () => {
  it("is tested once and lands in one merge that holds one merge per pull request, though main moved since they branched", async () => {
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "two.txt": "call snap\n" }),
      pullRequest(3, { "three.txt": "call snap\n" }),
    ];
    const base = commit({ "other.txt": "define seat\n" }, "main moves");
    const runs: string[] = [];
    const { landings, leftOut, later } = await passingBatch(repository, base, pulls, tested(runs));
    await landBatch(repository, base, landings, mainThatMerges());

    expect([leftOut, later]).toEqual([[], []]);
    expect(subjectsSince(base)).toEqual(["Land 3 pull requests (#100)"]);
    expect(subjects("main^2", "--not", base)).toEqual([
      "Change 1 (#1)",
      "Change 2 (#2)",
      "Change 3 (#3)",
    ]);
    expect(runs).toEqual([git("rev-parse", "main^{tree}")]);
    for (const { head } of pulls) expect(git("merge-base", "main", head)).toBe(head);
  });

  it("can give one of its pull requests back while the others stay", async () => {
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "two.txt": "call snap\n" }),
      pullRequest(3, { "three.txt": "call snap\n" }),
    ];
    const base = git("rev-parse", "main");
    const { landings } = await passingBatch(repository, base, pulls, tested());
    await landBatch(repository, base, landings, mainThatMerges());
    git("revert", "--no-edit", "--mainline", "1", landings[1]?.commit ?? "");

    expect(git("ls-files").split("\n")).toEqual([
      "library.txt",
      "notes.txt",
      "one.txt",
      "three.txt",
    ]);
  });

  it("squashes a pull request that lands alone, unless its commits are to be kept", async () => {
    const base = git("rev-parse", "main");
    const pull = pullRequest(1, { "one.txt": "call snap\n" });
    const methods = await Promise.all(
      [false, true].map(async (keepCommits) => {
        const group = await passingBatch(repository, base, [pull], tested(), keepCommits);
        return group.landings.map(({ method }) => method);
      }),
    );
    const { landings } = await passingBatch(repository, base, [pull], tested());
    await landBatch(repository, base, landings, mainThatMerges());

    expect(methods).toEqual([["squash"], ["merge"]]);
    expect(subjectsSince(base)).toEqual(["Change 1 (#1)"]);
  });

  it("lands what passed before the first pull request that fails, and tries the ones after it again", async () => {
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "two.txt": "call snap\n" }),
      pullRequest(3, { "three.txt": "call missing\n" }),
      pullRequest(4, { "three.txt": "define rail\n" }),
      pullRequest(5, { "five.txt": "call snap\n" }),
    ];
    const base = git("rev-parse", "main");
    const { landings, leftOut, later } = await passingBatch(repository, base, pulls, tested());

    expect(landings.map(({ number }) => number)).toEqual([1, 2]);
    expect(leftOut.map(({ number, why }) => [number, why])).toEqual([
      [3, "fails its tests on top of main, #1, #2"],
    ]);
    expect(later.map(({ number }) => number)).toEqual([4, 5]);
    expect(everyCallResolves(landings.at(-1)?.commit ?? "")).toBe(true);
  });

  it("leaves out only the pull requests that conflict, repeat main or break the ones before them", async () => {
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "library.txt": "define click\n" }),
      pullRequest(3, { "notes.txt": "third\n" }),
      pullRequest(4, { "notes.txt": "fourth\n" }),
      pullRequest(5, { "five.txt": "call missing\n" }),
      pullRequest(6, { "six.txt": "define rail\ncall rail\n" }),
      pullRequest(7, { "seven.txt": "shipped\n" }),
    ];
    const base = commit({ "seven.txt": "shipped\n" }, "the same change as 7");
    const leftOut = await landedInGroups(pulls);

    expect(new Map(leftOut.map(({ number, why }) => [number, why]))).toEqual(
      new Map([
        [2, "fails its tests on top of main, #1"],
        [4, "conflicts with #3; merge main into it once that is in, and push"],
        [5, "fails its tests on top of main, #3"],
        [7, "changes nothing on top of main, #6"],
      ]),
    );
    expect(subjectsSince(base)).toEqual(["Change 1 (#1)", "Change 3 (#3)", "Change 6 (#6)"]);
    expect(everyCallResolves("main")).toBe(true);
  });

  it("lands a pull request in the same group as the one its branch is built on", async () => {
    const first = pullRequest(1, { "notes.txt": "first, then one\n" });
    const pulls = [
      first,
      pullRequest(2, { "notes.txt": "first, then one, then two\n" }, first.head),
      pullRequest(3, { "three.txt": "call snap\n" }),
    ];
    const base = commit({ "other.txt": "define seat\n" }, "main moves");
    const runs: string[] = [];
    const { landings, leftOut, later } = await passingBatch(repository, base, pulls, tested(runs));
    await landBatch(repository, base, landings, mainThatMerges());

    expect([leftOut, later]).toEqual([[], []]);
    expect(subjects("main^2", "--not", base)).toEqual([
      "Change 1 (#1)",
      "Change 2 (#2)",
      "Change 3 (#3)",
    ]);
    expect(runs).toEqual([git("rev-parse", "main^{tree}")]);
    expect(git("show", "main:notes.txt")).toBe("first, then one, then two");
  });

  it("leaves out a pull request built on one that was left out, so its commits can't land under another name", async () => {
    const broken = pullRequest(1, { "one.txt": "call missing\n" });
    const pulls = [
      broken,
      pullRequest(2, { "two.txt": "call snap\n" }, broken.head),
      pullRequest(3, { "three.txt": "call snap\n" }, git("rev-parse", "pull-2")),
      pullRequest(4, { "four.txt": "call snap\n" }),
    ];
    const base = git("rev-parse", "main");
    const leftOut = await landedInGroups(pulls);

    expect(new Map(leftOut.map(({ number, why }) => [number, why]))).toEqual(
      new Map([
        [1, "fails its tests on top of main"],
        [2, "is built on #1, which was left out"],
        [3, "is built on #1, which was left out"],
      ]),
    );
    expect(subjectsSince(base)).toEqual(["Change 4 (#4)"]);
  });

  it("holds back what is built on a refused pull request, and nothing else", async () => {
    const refused = { ...pullRequest(1, { "one.txt": "call snap\n" }), refused: "isn't open" };
    const pulls = [
      refused,
      pullRequest(2, { "two.txt": "call snap\n" }, refused.head),
      pullRequest(3, { "three.txt": "call snap\n" }),
    ];
    const base = git("rev-parse", "main");
    const leftOut = await landedInGroups(pulls);

    expect(leftOut).toEqual([
      { number: 1, why: "isn't open" },
      { number: 2, why: "is built on #1, which was left out" },
    ]);
    expect(subjectsSince(base)).toEqual(["Change 3 (#3)"]);
  });

  it("still lands one of two pull requests built on the same one when the other fails", async () => {
    const shared = pullRequest(1, { "notes.txt": "first, then one\n" });
    const pulls = [
      shared,
      pullRequest(2, { "two.txt": "call missing\n" }, shared.head),
      pullRequest(3, { "notes.txt": "first, then one, then three\n" }, shared.head),
    ];
    const base = git("rev-parse", "main");
    const leftOut = await landedInGroups(pulls);

    expect(leftOut).toEqual([{ number: 2, why: "fails its tests on top of main, #1" }]);
    expect(subjectsSince(base)).toEqual(["Change 1 (#1)", "Change 3 (#3)"]);
    expect(git("show", "main:notes.txt")).toBe("first, then one, then three");
  });

  it("lands a pull request built on an older head of one that has since moved on", async () => {
    const olderHead = pullRequest(1, { "notes.txt": "first, then one\n" }).head;
    const second = pullRequest(2, { "notes.txt": "first, then one, then two\n" }, olderHead);
    git("checkout", "--quiet", "pull-1");
    const first = { number: 1, head: commit({ "one.txt": "call snap\n" }, "more work on 1") };
    git("checkout", "--quiet", "main");
    const pulls = [{ ...first, title: "Change 1", message: "Why 1" }, second];
    const base = git("rev-parse", "main");
    const leftOut = await landedInGroups(pulls);

    expect(leftOut).toEqual([]);
    expect(subjects("main^2", "--not", base)).toEqual(["Change 1 (#1)", "Change 2 (#2)"]);
    expect(git("show", "main:notes.txt")).toBe("first, then one, then two");
  });

  it("merges nothing when GitHub's merge of a pull request isn't the files that were tested", async () => {
    const base = git("rev-parse", "main");
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "two.txt": "call snap\n" }),
    ];
    const { landings } = await passingBatch(repository, base, pulls, tested());
    const main = mainThatMerges(
      () => {},
      () => git("rev-parse", "main^{tree}"),
    );

    await expect(landBatch(repository, base, landings, main)).rejects.toThrow(
      /GitHub would merge #100 into files that aren't the ones tested/,
    );
    expect(subjectsSince(base)).toEqual([]);
  });

  it("lands nothing once main has moved past the commit it was tested on", async () => {
    const base = git("rev-parse", "main");
    const pulls = [pullRequest(1, { "one.txt": "call snap\n" })];
    const { landings } = await passingBatch(repository, base, pulls, tested());
    commit({ "other.txt": "define seat\n" }, "someone else lands");

    await expect(landBatch(repository, base, landings, mainThatMerges())).rejects.toThrow(
      /main moved/,
    );
    expect(subjectsSince(base)).toEqual(["someone else lands"]);
  });

  it("merges nothing when main moves while GitHub works out the merge", async () => {
    const base = git("rev-parse", "main");
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "two.txt": "call snap\n" }),
    ];
    const { landings } = await passingBatch(repository, base, pulls, tested());
    const main = mainThatMerges(undefined, ({ head }) => {
      const tree = git("merge-tree", "--write-tree", "main", head);
      commit({ "other.txt": "define seat\n" }, "someone else lands");
      return tree;
    });

    await expect(landBatch(repository, base, landings, main)).rejects.toThrow(/main moved/);
    expect(subjectsSince(base)).toEqual(["someone else lands"]);
  });

  it("says main is untested when main moved in the same moment as the merge", async () => {
    const base = git("rev-parse", "main");
    const pulls = [
      pullRequest(1, { "one.txt": "call snap\n" }),
      pullRequest(2, { "two.txt": "call snap\n" }),
    ];
    const { landings } = await passingBatch(repository, base, pulls, tested());
    const main = mainThatMerges(() => commit({ "other.txt": "define seat\n" }, "a racing push"));

    await expect(landBatch(repository, base, landings, main)).rejects.toThrow(
      /#100 landed as .* aren't the ones tested/,
    );
    expect(subjectsSince(base)).toEqual(["a racing push", "Land 2 pull requests (#100)"]);
  });
});
