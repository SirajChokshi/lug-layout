import { commitOf, commitsOutside, mergedTree, treeOf } from "./git.ts";

export interface Candidate {
  readonly number: number;
  readonly head: string;
  readonly title: string;
  readonly message: string;
  readonly refused?: string;
}

export type MergeMethod = "squash" | "merge";

export interface Landing extends Candidate {
  readonly commit: string;
  readonly tree: string;
  readonly method: MergeMethod;
}

export interface LeftOut {
  readonly number: number;
  readonly why: string;
}

export interface Batch {
  readonly landings: ReadonlyArray<Landing>;
  readonly leftOut: ReadonlyArray<LeftOut>;
  readonly later: ReadonlyArray<Candidate>;
}

export type Merging = Pick<Landing, "number" | "head" | "title" | "message" | "method">;

export interface MainBranch {
  tip(): string;
  openedForAll(landings: ReadonlyArray<Landing>): Merging;
  mergedTree(merging: Merging, tip: string): Promise<string>;
  merge(merging: Merging): Promise<string>;
}

export type Verdict = (landings: ReadonlyArray<Landing>) => Promise<boolean>;

export function names(landings: ReadonlyArray<Candidate>): string {
  return ["main", ...landings.map(({ number }) => `#${number}`)].join(", ");
}

interface Dropped {
  readonly number: number;
  readonly carried: ReadonlySet<string>;
}

type Commits = ReadonlyMap<number, ReadonlySet<string>>;

function ownCommits(
  repository: string,
  base: string,
  candidates: ReadonlyArray<Candidate>,
): Commits {
  return new Map(
    candidates.map(({ number, head }) => [number, new Set(commitsOutside(head, base, repository))]),
  );
}

function notBroughtBy(
  commits: Commits,
  landings: ReadonlyArray<Landing>,
  { number }: Candidate,
): ReadonlySet<string> {
  const brought = landings.map((landing) => commits.get(landing.number) ?? new Set<string>());
  const own = commits.get(number) ?? new Set<string>();
  return new Set([...own].filter((commit) => brought.every((set) => !set.has(commit))));
}

function shares(commits: Commits, { number }: Candidate, carried: ReadonlySet<string>): boolean {
  return [...(commits.get(number) ?? [])].some((commit) => carried.has(commit));
}

function heldBy(parent: Dropped): string {
  return `is built on #${parent.number}, which was left out`;
}

function stack(
  repository: string,
  base: string,
  candidates: ReadonlyArray<Candidate>,
  commits: Commits,
  keepCommits: boolean,
): Pick<Batch, "landings" | "leftOut"> & { readonly dropped: ReadonlyArray<Dropped> } {
  const landings: Landing[] = [];
  const leftOut: LeftOut[] = [];
  const dropped: Dropped[] = [];
  const kept = keepCommits || candidates.length > 1;
  let tip = base;
  for (const candidate of candidates) {
    const { number, head, title, message, refused } = candidate;
    const carried = notBroughtBy(commits, landings, candidate);
    const drop = (why: string): void => {
      leftOut.push({ number, why });
      dropped.push({ number, carried });
    };
    const parent = dropped.find((one) => shares(commits, candidate, one.carried));
    if (refused !== undefined) {
      drop(refused);
      continue;
    }
    if (parent !== undefined) {
      drop(heldBy(parent));
      continue;
    }
    const tree = mergedTree(tip, head, repository);
    if (tree === null) {
      const clashes = (commit: string): boolean => mergedTree(commit, head, repository) === null;
      const first = clashes(base) ? undefined : landings.find(({ commit }) => clashes(commit));
      if (first === undefined) drop("conflicts with main; merge main into it and push");
      else drop(`conflicts with #${first.number}; merge main into it once that is in, and push`);
      continue;
    }
    if (tree === treeOf(tip, repository)) {
      leftOut.push({ number, why: `changes nothing on top of ${names(landings)}` });
      continue;
    }
    const subject = `${title} (#${number})`;
    const commit = kept
      ? commitOf(tree, [tip, head], [subject], repository)
      : commitOf(tree, [tip], [subject, message], repository);
    landings.push({ ...candidate, commit, tree, method: kept ? "merge" : "squash" });
    tip = commit;
  }
  return { landings, leftOut, dropped };
}

export async function passingBatch(
  repository: string,
  base: string,
  candidates: ReadonlyArray<Candidate>,
  passes: Verdict,
  keepCommits = false,
): Promise<Batch> {
  const commits = ownCommits(repository, base, candidates);
  const { landings, leftOut, dropped } = stack(repository, base, candidates, commits, keepCommits);
  if (landings.length === 0 || (await passes(landings))) return { landings, leftOut, later: [] };
  let passing = 0;
  let failing = landings.length;
  while (failing - passing > 1) {
    const middle = Math.floor((passing + failing) / 2);
    if (await passes(landings.slice(0, middle))) passing = middle;
    else failing = middle;
  }
  const passed = landings.slice(0, passing);
  const first = landings[passing];
  if (first === undefined)
    throw new Error("a group that fails has a first pull request that fails");
  const failed = candidates.findIndex(({ number }) => number === first.number);
  const culprit = { number: first.number, carried: notBroughtBy(commits, passed, first) };
  const earlier = new Set(candidates.slice(0, failed).map(({ number }) => number));
  const blockers = [...dropped.filter(({ number }) => earlier.has(number)), culprit];
  const after = candidates.slice(failed + 1).map((candidate) => ({
    candidate,
    parent: blockers.find((one) => shares(commits, candidate, one.carried)),
  }));
  return {
    landings: passed,
    leftOut: [
      ...leftOut.filter(({ number }) => earlier.has(number)),
      { number: first.number, why: `fails its tests on top of ${names(passed)}` },
      ...after.flatMap(({ candidate: { number }, parent }) =>
        parent === undefined ? [] : [{ number, why: heldBy(parent) }],
      ),
    ],
    later: after.flatMap(({ candidate, parent }) => (parent === undefined ? [candidate] : [])),
  };
}

export async function landBatch(
  repository: string,
  base: string,
  landings: ReadonlyArray<Landing>,
  main: MainBranch,
): Promise<string | undefined> {
  const [first] = landings;
  const last = landings.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const refuseIfMoved = (): void => {
    const tip = main.tip();
    if (tip === base) return;
    throw new Error(
      `main moved to ${tip} while the group was tested on ${base}, so nothing landed; land it again`,
    );
  };
  refuseIfMoved();
  const merging = landings.length === 1 ? first : main.openedForAll(landings);
  if ((await main.mergedTree(merging, base)) !== last.tree) {
    throw new Error(
      `GitHub would merge #${merging.number} into files that aren't the ones tested, so nothing landed`,
    );
  }
  refuseIfMoved();
  const commit = await main.merge(merging);
  main.tip();
  if (treeOf(commit, repository) !== last.tree) {
    throw new Error(
      `#${merging.number} landed as ${commit}, whose files aren't the ones tested, because main moved as it merged; main is untested until its own run passes`,
    );
  }
  return commit;
}
