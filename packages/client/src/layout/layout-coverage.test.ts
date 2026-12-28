import {
  TrackQuestionReader,
  type CoverAnswer,
  type EditorAnswer,
  type EngineCall,
  type RequiredTrackPlan,
} from "@brr/domain";
import { expect, it } from "vitest";
import { LayoutCoverage } from "./layout-coverage.ts";

type CoverageCall = Extract<EngineCall, { op: "planCoverage" }>;
type CoverageAnswer = Extract<EditorAnswer, { op: "planCoverage" }>;

const SHOW_QUESTIONS = 80_000;
const SMALL_PLAN_QUESTIONS = 100;
const SHORT_DRAG_QUESTIONS = 3_000;
const LONG_DRAG_QUESTIONS = 200_000;
const DRAG_ANSWERS_AT_ONCE = 1_000;
const STUD_LDU = 20;
const STUDS_ACROSS = 80;
const STUDS = STUDS_ACROSS * 50;
const COVER_HEADER = 5;
const TABLE_SET = 1;
const TABLE_EDGES = Float64Array.of(0, 0, 400, 400);
const RECTS = 0;

function doubled(call: CoverageCall): CoverageAnswer {
  const status: number[] = [];
  const out: number[] = [];
  const outStarts = [0];
  for (let at = 0; at < call.covers.length; at += COVER_HEADER + (call.covers[at + 4] ?? 0)) {
    const question = call.covers[at + COVER_HEADER] ?? Number.NaN;
    status.push(question);
    out.push(question);
    outStarts.push(out.length);
  }
  const reader = new TrackQuestionReader();
  const tracks = Array.from({ length: call.tracks.count }, (_, t) => {
    reader.read(call.tracks, t);
    return (reader.words[0] ?? 0) * 2;
  });
  return {
    op: "planCoverage",
    status: Int32Array.from(status),
    out: Float64Array.from(out),
    outStarts: Uint32Array.from(outStarts),
    tracks: Int32Array.from(tracks),
    trackStarts: Uint32Array.from({ length: tracks.length + 1 }, (_, t) => t),
  };
}

class SlowLayoutWorker {
  private readonly calls: CoverageCall[] = [];
  private readonly cover: CoverAnswer = { status: 0, pending: false };
  private out: Float64Array = new Float64Array(8);
  asked = 0;

  readonly coverage = new LayoutCoverage({
    sendCoverage: (call) => {
      this.calls.push(call);
      this.asked += doubled(call).status.length + call.tracks.count;
    },
    coverageState: () => "ready",
    coverageAnswersNow: () => false,
    trackEngine: (): RequiredTrackPlan => {
      throw new Error("not used");
    },
  });

  ask(question: number): number | "pending" {
    if (question % 2 === 1) {
      const words = Uint32Array.of(question);
      const answer = this.coverage.trackPlan(words, 1, new Float64Array(0), 0)[0] ?? 0;
      return answer === 0 ? "pending" : answer;
    }
    this.out = this.coverage.cover(
      TABLE_SET,
      TABLE_EDGES,
      RECTS,
      1,
      0,
      Float64Array.of(question),
      1,
      this.out,
      this.cover,
    );
    return this.cover.pending ? "pending" : this.cover.status + (this.out[0] ?? Number.NaN);
  }

  answerEverything(): void {
    this.coverage.settle();
    for (let call = this.calls.shift(); call !== undefined; call = this.calls.shift()) {
      this.coverage.landed(call.ticket, doubled(call));
      this.coverage.settle();
    }
  }
}

function drag(worker: SlowLayoutWorker, first: number, questions: number): void {
  for (let q = 0; q < questions; q++) {
    worker.ask(first + q);
    if (q % DRAG_ANSWERS_AT_ONCE === DRAG_ANSWERS_AT_ONCE - 1) worker.answerEverything();
  }
}

function keepPlanChecked(
  worker: SlowLayoutWorker,
  first: number,
  questions: number,
  followUp: number | null = null,
): { wrong: number } {
  const plan = { wrong: 0 };
  let followsUp = false;
  const check = (): void => {
    plan.wrong = 0;
    if (followsUp && followUp !== null && worker.ask(followUp) !== followUp * 2) plan.wrong++;
    for (let q = first; q < first + questions; q++) if (worker.ask(q) !== q * 2) plan.wrong++;
    followsUp = true;
  };
  worker.coverage.onSettled(check);
  check();
  worker.answerEverything();
  return plan;
}

it("keeps every answer a show's plan needs when the pointer asks one more question", () => {
  const worker = new SlowLayoutWorker();
  const plan = keepPlanChecked(worker, 1, SHOW_QUESTIONS);
  const askedByThePlan = worker.asked;

  worker.ask(SHOW_QUESTIONS + 1);
  worker.answerEverything();

  expect({ askedByThePlan, askedInAll: worker.asked, wrong: plan.wrong }).toEqual({
    askedByThePlan: SHOW_QUESTIONS,
    askedInAll: SHOW_QUESTIONS + 1,
    wrong: 0,
  });
});

it("keeps a show's answers when the first of them make its plan ask one more question", () => {
  const worker = new SlowLayoutWorker();
  drag(worker, 1, SHORT_DRAG_QUESTIONS);
  const first = SHORT_DRAG_QUESTIONS + 1;
  const plan = keepPlanChecked(worker, first, SHOW_QUESTIONS, first + SHOW_QUESTIONS);

  expect({ asked: worker.asked, wrong: plan.wrong }).toEqual({
    asked: SHORT_DRAG_QUESTIONS + SHOW_QUESTIONS + 1,
    wrong: 0,
  });
});

it("lets go of a long drag's answers and keeps the plan's", () => {
  const worker = new SlowLayoutWorker();
  drag(worker, 1, SHORT_DRAG_QUESTIONS);
  const planFrom = SHORT_DRAG_QUESTIONS + 1;
  const plan = keepPlanChecked(worker, planFrom, SMALL_PLAN_QUESTIONS);
  const dragFrom = planFrom + SMALL_PLAN_QUESTIONS;
  drag(worker, dragFrom, LONG_DRAG_QUESTIONS);
  const lastAsked = dragFrom + LONG_DRAG_QUESTIONS - 1;

  expect({
    asked: worker.asked,
    wrong: plan.wrong,
    startOfTheDrag: worker.ask(dragFrom),
    endOfTheDrag: worker.ask(lastAsked),
  }).toEqual({
    asked: lastAsked,
    wrong: 0,
    startOfTheDrag: "pending",
    endOfTheDrag: lastAsked * 2,
  });
});

it("finds an answer about one stud's position without walking through every other stud's", () => {
  const { coverage } = new SlowLayoutWorker();
  const words = Uint32Array.of(1);
  for (let stud = 0; stud < STUDS; stud++) {
    const x = (stud % STUDS_ACROSS) * STUD_LDU;
    const z = Math.floor(stud / STUDS_ACROSS) * STUD_LDU;
    coverage.trackPlan(words, 1, Float64Array.of(x, z), 2);
  }

  const chains = coverage["slots"].filter((first) => first >= 0).length;

  expect(chains).toBeGreaterThan(STUDS / 2);
});
