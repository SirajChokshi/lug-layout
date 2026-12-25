import { commitOf, mergedTree, treeOf } from "./git.ts";

export interface Candidate {
  readonly number: number;
  readonly head: string;
  readonly title: string;
  readonly message: string;
}

export interface Landing extends Candidate {
  readonly commit: string;
  readonly tree: string;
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

export interface MainBranch {
  tip(): string;
  squash(landing: Landing): Promise<string>;
}

export type Verdict = (landings: ReadonlyArray<Landing>) => Promise<boolean>;

export function names(landings: ReadonlyArray<Candidate>): string {
  return ["main", ...landings.map(({ number }) => `#${number}`)].join(", ");
}

function stack(
  repository: string,
  base: string,
  candidates: ReadonlyArray<Candidate>,
): Pick<Batch, "landings" | "leftOut"> {
  const landings: Landing[] = [];
  const leftOut: LeftOut[] = [];
  let tip = base;
  for (const candidate of candidates) {
    const { number, head, title, message } = candidate;
    const tree = mergedTree(tip, head, repository);
    if (tree === null) {
      leftOut.push({ number, why: `conflicts with ${names(landings)}` });
      continue;
    }
    if (tree === treeOf(tip, repository)) {
      leftOut.push({ number, why: `changes nothing on top of ${names(landings)}` });
      continue;
    }
    const commit = commitOf(tree, [tip], [`${title} (#${number})`, message], repository);
    landings.push({ ...candidate, commit, tree });
    tip = commit;
  }
  return { landings, leftOut };
}

export async function passingBatch(
  repository: string,
  base: string,
  candidates: ReadonlyArray<Candidate>,
  passes: Verdict,
): Promise<Batch> {
  const { landings, leftOut } = stack(repository, base, candidates);
  if (landings.length === 0 || (await passes(landings))) return { landings, leftOut, later: [] };
  let passing = 0;
  let failing = landings.length;
  while (failing - passing > 1) {
    const middle = Math.floor((passing + failing) / 2);
    if (await passes(landings.slice(0, middle))) passing = middle;
    else failing = middle;
  }
  const passed = landings.slice(0, passing);
  const order = candidates.map(({ number }) => number);
  const failed = order.indexOf(landings[passing]?.number ?? Number.NaN);
  return {
    landings: passed,
    leftOut: [
      ...leftOut.filter(({ number }) => order.indexOf(number) < failed),
      { number: order[failed] ?? Number.NaN, why: `fails its tests on top of ${names(passed)}` },
    ],
    later: candidates.slice(failed + 1),
  };
}

export async function landBatch(
  repository: string,
  base: string,
  landings: ReadonlyArray<Landing>,
  main: MainBranch,
  landed: (landing: Landing, commit: string) => void,
): Promise<void> {
  let expected = base;
  for (const landing of landings) {
    const tip = main.tip();
    if (tip !== expected) {
      throw new Error(
        `main moved to ${tip} while the group was tested on ${expected}, so #${landing.number} and later weren't landed; land them again`,
      );
    }
    expected = await main.squash(landing);
    main.tip();
    if (treeOf(expected, repository) !== landing.tree) {
      throw new Error(
        `#${landing.number} landed as ${expected}, whose files aren't the ones tested, because main moved as it merged; watch main's run and land the rest again`,
      );
    }
    landed(landing, expected);
  }
}
