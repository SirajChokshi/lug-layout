import {
  CoverageScratch,
  heldPlanFacts,
  LayoutSession,
  type EditorAnswer,
  type EngineCall,
  type HeldPlanFacts,
  type LayoutKernel,
  type PlanIssue,
} from "@brr/domain";
import { LayoutCoverage } from "../layout/layout-coverage.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";
import type { PlanService } from "./plan-service.ts";
import { deepSame, layoutLink, lcg, Pair, withPlan } from "./plan-sync.test-support.ts";

type CoverageCall = Extract<EngineCall, { op: "planCoverage" }>;
type CoverageAnswer = Extract<EditorAnswer, { op: "planCoverage" }>;

const EDITS = 80;
const SHARE_HELD = 0.3;
const SHARE_SENT = 0.7;
const SHARE_ANSWERED = 0.5;
const SHARE_RESTARTED = 0.03;
const SHARE_SETTLED = 0.25;

export class LateLayoutWorker {
  private session: LayoutSession;
  private readonly owed: Array<{ readonly ticket: number; readonly answer: CoverageAnswer }> = [];

  readonly coverage = new LayoutCoverage({
    sendCoverage: (call: CoverageCall) => {
      const answer = this.session["planCoverage"](structuredClone(call));
      this.owed.push({ ticket: call.ticket, answer });
    },
    coverageState: () => "ready",
    coverageAnswersNow: () => false,
    trackEngine: () => layoutLink.trackEngine(),
  });

  readonly layout: ConstructorParameters<typeof PlanService>[1] = {
    boundsGrow: (bounds) => layoutLink.boundsGrow(bounds),
    planCoverage: { kernel: null, remote: this.coverage },
    start: () => layoutLink.start(),
    onAnswers: () => undefined,
    waiting: false,
    settle: (compute) => layoutLink.settle(compute),
  };

  constructor(private readonly kernel: LayoutKernel) {
    this.session = this.newSession();
  }

  private newSession(): LayoutSession {
    return new LayoutSession(
      this.kernel,
      () => undefined,
      () => 0,
    );
  }

  get owing(): number {
    return this.owed.length;
  }

  send(): void {
    this.coverage.settle();
  }

  answer(which: number): void {
    const [reply] = this.owed.splice(which, 1);
    if (reply) this.coverage.landed(reply.ticket, reply.answer);
  }

  answerEverything(): void {
    for (this.send(); this.owed.length > 0; this.send()) this.answer(0);
  }

  restart(): void {
    this.owed.length = 0;
    this.session = this.newSession();
    this.coverage.forget();
  }

  aside(ask: () => void): void {
    this.coverage.aside = true;
    try {
      ask();
    } finally {
      this.coverage.aside = false;
    }
  }
}

function holdOver(service: PlanService, box: Float64Array): void {
  const scratch = new CoverageScratch();
  const facts: HeldPlanFacts = {
    planEdge: false,
    obstacle: false,
    offTables: false,
    overhangShownMm: 0,
    trackOverhang: false,
    seam: false,
    reach: false,
  };
  for (const region of service.tableRegions()) {
    heldPlanFacts(region, box, null, null, null, 0, 0, scratch, facts);
  }
}

function problemOf(issue: PlanIssue): string {
  const where = issue.placements.map((key) => `${key.chunkKey}:${key.slot}`);
  return [issue.rule, issue.item?.id ?? "", ...where].join(" ");
}

export interface LateRun {
  readonly mismatches: ReadonlyArray<unknown>;
  readonly answered: number;
  readonly outOfOrder: number;
  readonly changedByAnAnswer: number;
  readonly comparedWhileWaiting: number;
  readonly comparedInFull: number;
  readonly restarts: number;
}

export async function runWithLateAnswers(seed: number): Promise<LateRun> {
  const worker = new LateLayoutWorker(await layoutKernelForTests());
  const next = lcg(seed);
  const pair = new Pair(seed, lcg(seed + 1), worker.layout);
  const mismatches: unknown[] = [];
  const run = {
    answered: 0,
    outOfOrder: 0,
    changedByAnAnswer: 0,
    comparedWhileWaiting: 0,
    comparedInFull: 0,
    restarts: 0,
  };
  let told = 0;
  pair.sut.subscribe(() => told++);
  const shown = (): ReadonlyArray<ReadonlyArray<PlanIssue>> =>
    pair.sut.plans().map(({ id }) => pair.sut.issues(id));
  const compare = (after: string): void => {
    const ours = shown();
    if (worker.coverage.unsettled) {
      run.comparedWhileWaiting++;
      const full = pair.today.snapshot().checks;
      ours.forEach((issues, i) => {
        const all = new Set(full[i]?.issues.map(problemOf));
        const wrong = issues.map(problemOf).filter((problem) => !all.has(problem));
        if (wrong.length > 0) mismatches.push({ seed, step: pair.step, after, wrong });
      });
      return;
    }
    run.comparedInFull++;
    pair.compare();
    mismatches.push(...pair.mismatchList);
  };
  const land = (which: number): void => {
    const before = shown();
    told = 0;
    worker.answer(which);
    run.answered++;
    if (which > 0) run.outOfOrder++;
    const changed = !deepSame(before, shown());
    if (changed) run.changedByAnAnswer++;
    if (told > 1 || (changed && told === 0)) mismatches.push({ seed, step: pair.step, told });
    compare("an answer");
  };
  withPlan(pair);
  for (pair.step = 0; pair.step < EDITS && mismatches.length === 0; pair.step++) {
    pair.randomEdit();
    compare("an edit");
    if (next() < SHARE_HELD) {
      const { minX, minY, minZ, maxX, maxY, maxZ } = pair.randomBox();
      const box = Float64Array.of(minX, minY, minZ, maxX, maxY, maxZ);
      worker.aside(() => holdOver(pair.sut, box));
    }
    if (next() < SHARE_SENT) worker.send();
    while (worker.owing > 0 && next() < SHARE_ANSWERED) land(Math.floor(next() * worker.owing));
    if (next() < SHARE_RESTARTED) {
      worker.restart();
      run.restarts++;
      compare("a restart");
    }
    if (next() < SHARE_SETTLED) {
      for (worker.send(); worker.owing > 0; worker.send()) land(0);
    }
  }
  return { ...run, mismatches: mismatches.slice(0, 3) };
}
