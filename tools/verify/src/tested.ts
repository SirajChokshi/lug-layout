import type { WorkflowRun } from "./github.ts";

export interface MainRun {
  readonly event: string;
  readonly ref: string;
  readonly commit: string;
}

export interface Reads {
  readonly treeOf: (commit: string) => string;
  readonly leftToMain: () => ReadonlyArray<string>;
  readonly pushRunsOfGroups: () => ReadonlyArray<WorkflowRun>;
  readonly mainBefore: (commit: string) => Iterable<string>;
  readonly reusedIn: (run: WorkflowRun) => ReadonlyArray<string>;
  readonly passedOnMain: (commit: string) => boolean;
  readonly changedSince: (base: string, commit: string) => ReadonlyArray<string>;
  readonly tip: () => string;
  readonly mainRunsOf: (commit: string) => ReadonlyArray<WorkflowRun>;
  readonly pause: (milliseconds: number) => Promise<void>;
}

export type Decision =
  | { readonly tests: "everything"; readonly why: string }
  | {
      readonly tests: "nothing";
      readonly because: "tested";
      readonly tree: string;
      readonly url: string;
    }
  | {
      readonly tests: "nothing";
      readonly because: "superseded";
      readonly tip: string;
      readonly url: string;
    };

export const GROUP_PREFIX = "land-group/";
export const GROUP_WORKFLOW_PATH = ".github/workflows/pr.yml";
export const MAIN_REF = "refs/heads/main";
export const DECIDES_WHAT_RUNS =
  /^(?:\.github\/|tools\/verify\/|tools\/asset-pipeline\/src\/run-scope\/)/u;
export const TIP_READS = 5;
export const TIP_PAUSE_MS = 5_000;

const OBJECT_NAME = /^[0-9a-f]{40}$/u;

function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function testedIt(run: WorkflowRun, tree: string): boolean {
  return (
    run.event === "push" &&
    run.path === GROUP_WORKFLOW_PATH &&
    run.head_branch?.startsWith(GROUP_PREFIX) === true &&
    run.status === "completed" &&
    run.conclusion === "success" &&
    run.run_attempt === 1 &&
    run.head_commit?.tree_id === tree
  );
}

function givesAVerdict({ status, conclusion }: WorkflowRun): boolean {
  return status !== "completed" || conclusion === "success" || conclusion === "failure";
}

function lastPassed(commit: string, reads: Reads): string | undefined {
  for (const earlier of reads.mainBefore(commit)) if (reads.passedOnMain(earlier)) return earlier;
  return undefined;
}

function alreadyTested({ commit }: MainRun, reads: Reads): Decision {
  const tree = reads.treeOf(commit);
  if (!OBJECT_NAME.test(tree)) {
    throw new Error(`${commit}'s tree reads as "${tree}", not a tree hash`);
  }
  const left = reads.leftToMain();
  if (left.length > 0) {
    return {
      tests: "everything",
      why: `a landing group's run leaves these to main's run: ${left.join(", ")}`,
    };
  }
  const run = reads
    .pushRunsOfGroups()
    .toSorted((a, b) => b.id - a.id)
    .find((one) => testedIt(one, tree));
  if (run === undefined) {
    return {
      tests: "everything",
      why: `no landing group's run passed first time on tree ${tree}`,
    };
  }
  const passed = lastPassed(commit, reads);
  if (passed === undefined) {
    return {
      tests: "everything",
      why: "main's own run passed on none of the commits before this one",
    };
  }
  const deciding = reads
    .changedSince(passed, commit)
    .filter((file) => DECIDES_WHAT_RUNS.test(file));
  const [first] = deciding;
  if (first !== undefined) {
    const others = deciding.length === 1 ? "" : ` and ${deciding.length - 1} more`;
    return {
      tests: "everything",
      why: `${first}${others} changed since ${passed}, the last commit main's own run passed on, and a change to what decides which tests run is tested by main's own run`,
    };
  }
  return { tests: "nothing", because: "tested", tree, url: run.html_url };
}

export function waitsForGreenMain(commit: string, reads: Reads): string | undefined {
  try {
    const decision = alreadyTested({ event: "push", ref: MAIN_REF, commit }, reads);
    if (decision.tests === "everything") return decision.why;
    const tree = reads.treeOf(commit);
    const other = reads
      .pushRunsOfGroups()
      .find((run) => run.head_commit?.tree_id === tree && !testedIt(run, tree));
    if (other !== undefined) {
      return `a run on these files didn't pass first time: ${other.html_url}`;
    }
    const reused = reads
      .pushRunsOfGroups()
      .filter((run) => testedIt(run, tree))
      .flatMap((run) => reads.reusedIn(run));
    if (reused.length > 0) return `its run reused an earlier pass in ${reused.join(", ")}`;
    return undefined;
  } catch (error) {
    return `looking for a run that tested it failed: ${said(error)}`;
  }
}

async function superseded({ commit }: MainRun, reads: Reads): Promise<Decision | undefined> {
  for (let read = 1; read <= TIP_READS; read += 1) {
    const tip = reads.tip();
    if (!OBJECT_NAME.test(tip)) throw new Error(`main's tip reads as ${tip}, not a commit hash`);
    if (tip !== commit) {
      const deciding = reads.mainRunsOf(tip).find(givesAVerdict);
      if (deciding === undefined) throw new Error(`main moved to ${tip}, which has no run`);
      return { tests: "nothing", because: "superseded", tip, url: deciding.html_url };
    }
    if (read < TIP_READS) await reads.pause(TIP_PAUSE_MS);
  }
  return undefined;
}

export async function mainRunDecision(run: MainRun, reads: Reads): Promise<Decision> {
  if (run.event !== "push" || run.ref !== MAIN_REF) {
    return { tests: "everything", why: `a ${run.event} run of ${run.ref} always tests everything` };
  }
  if (!OBJECT_NAME.test(run.commit)) {
    return { tests: "everything", why: `the run's commit reads as ${run.commit}` };
  }
  let untested: Decision;
  try {
    untested = alreadyTested(run, reads);
  } catch (error) {
    return { tests: "everything", why: `looking for a run that tested it failed: ${said(error)}` };
  }
  if (untested.tests === "nothing") return untested;
  try {
    return (await superseded(run, reads)) ?? untested;
  } catch (error) {
    return { tests: "everything", why: `${untested.why}, and ${said(error)}` };
  }
}

export function outputsOf(decision: Decision): string {
  const runs = decision.tests === "everything";
  const noVerdict = decision.tests === "nothing" && decision.because === "superseded";
  return `run=${runs}\nsuperseded=${noVerdict}\n`;
}

export function summaryOf({ commit }: MainRun, decision: Decision): string {
  if (decision.tests === "everything") {
    return `This run tests everything: ${decision.why}.\n`;
  }
  if (decision.because === "tested") {
    return `This run skips every test: a landing group's run already passed on exactly these files, tree \`${decision.tree}\`: ${decision.url}\n`;
  }
  return `This run skips every test and gives no verdict: \`${commit}\` is no longer main's tip. \`${decision.tip}\` is, and its own run decides: ${decision.url}\n`;
}
