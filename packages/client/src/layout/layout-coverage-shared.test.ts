import {
  NETWORK_POSE_WORDS,
  PLAN_ASK_SEAMS,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  TrackQuestionReader,
  type EditorAnswer,
  type EngineCall,
  type RequiredTrackPlan,
} from "@brr/domain";
import { expect, it } from "vitest";
import { LayoutCoverage } from "./layout-coverage.ts";

type CoverageCall = Extract<EngineCall, { op: "planCoverage" }>;
type CoverageAnswer = Extract<EditorAnswer, { op: "planCoverage" }>;

function question(surface: number, position: number, unique: number | null = null) {
  const points = 8;
  const words = new Uint32Array(4 + 3 + 3 + NETWORK_POSE_WORDS + PLAN_PIECE_WORDS + 6);
  let w = 0;
  words.set([1, 1, 1, PLAN_ASK_SEAMS, points, 1, 1, 0, 1, 1], w);
  w += 10 + NETWORK_POSE_WORDS + PLAN_PIECE_WORDS;
  words.set([8, 0, 0, 0, 0, 0], w);
  const floats = new Float64Array(1 + points * 2 + PLAN_PIECE_FLOATS + 6 + 32);
  floats[0] = 1;
  for (let i = 0; i < points * 2; i++) floats[1 + i] = unique === null ? i * 20 : unique + i;
  floats[1 + points * 2] = position;
  const surfaces = 1 + points * 2 + PLAN_PIECE_FLOATS + 6;
  for (let i = 0; i < 32; i++) floats[surfaces + i] = surface + i * 20;
  return { words, floats };
}

function bitsOf(floats: Float64Array): Uint32Array {
  return new Uint32Array(floats.slice().buffer);
}

class Worker {
  readonly calls: CoverageCall[] = [];
  asked = 0;
  readonly coverage = new LayoutCoverage({
    sendCoverage: (call) => {
      this.calls.push(call);
      this.asked += call.tracks.count;
    },
    coverageState: () => "ready",
    coverageAnswersNow: () => false,
    trackEngine: (): RequiredTrackPlan => {
      throw new Error("not used");
    },
  });

  ask(q: ReturnType<typeof question>): number | "pending" {
    const answer = this.coverage.trackPlan(q.words, q.words.length, q.floats, q.floats.length);
    return answer[0] === 0 ? "pending" : (answer[0] ?? 0);
  }

  answer(): void {
    const reader = new TrackQuestionReader();
    this.coverage.settle();
    for (let call = this.calls.shift(); call !== undefined; call = this.calls.shift()) {
      const count = call.tracks.count;
      const tracks = new Int32Array(count);
      const trackStarts = new Uint32Array(count + 1);
      for (let k = 0; k < count; k++) {
        reader.read(call.tracks, k);
        let hash = 2166136261;
        const bits = bitsOf(reader.floats);
        for (let i = 0; i < bits.length; i++) hash = Math.imul(hash ^ (bits[i] ?? 0), 16777619);
        tracks[k] = (hash >>> 1) + 1;
        trackStarts[k + 1] = k + 1;
      }
      const answer: CoverageAnswer = {
        op: "planCoverage",
        status: new Int32Array(0),
        out: new Float64Array(0),
        outStarts: new Uint32Array(1),
        tracks,
        trackStarts,
      };
      this.coverage.landed(call.ticket, answer);
    }
  }

  resolve(q: ReturnType<typeof question>): number | "pending" {
    const first = this.ask(q);
    if (first !== "pending") return first;
    this.answer();
    return this.ask(q);
  }
}

it("reuses answers only for exactly the same track question across shared outlines and tables", () => {
  const worker = new Worker();
  const questions = [
    question(0, 0),
    question(0, -0),
    question(0, 20),
    question(20, 0),
    question(0, Number.NaN),
    question(0, 0, 400),
  ];
  const answers = questions.map((q) => worker.resolve(q));
  expect(worker.asked).toBe(questions.length);
  expect(new Set(answers).size).toBe(questions.length);
  expect(questions.map((q) => worker.ask(q))).toEqual(answers);
  expect(worker.asked).toBe(questions.length);

  worker.coverage.forget();
  expect(questions.map((q) => worker.resolve(q))).toEqual(answers);
  expect(worker.asked).toBe(questions.length * 2);
});

it("keeps exact answers when unused shared track data is released", () => {
  const worker = new Worker();
  const kept = question(0, 40);
  const keptAnswer = worker.resolve(kept);
  for (let i = 0; i < 32_767; i++) {
    worker.ask(question(0, i, 10_000 + i * 100));
    if (i % 1000 === 999) worker.answer();
  }
  worker.answer();
  expect(worker.ask(kept)).toBe(keptAnswer);

  const next = question(80, 40, 900_000);
  const nextAnswer = worker.resolve(next);
  expect(worker.ask(kept)).toBe(keptAnswer);
  expect(worker.ask(next)).toBe(nextAnswer);

  const other = question(80, 60, 900_000);
  const otherAnswer = worker.resolve(other);
  expect(otherAnswer).not.toBe(nextAnswer);
  expect(worker.ask(other)).toBe(otherAnswer);
  expect(worker.ask(kept)).toBe(keptAnswer);
});

it("sends every outline and table list once, and the worker reads back exactly what was asked", () => {
  const worker = new Worker();
  const questions = [
    question(0, 0),
    question(0, -0),
    question(0, 20),
    question(20, Number.NaN),
    question(20, 0, 400),
    { words: Uint32Array.of(7, 8), floats: Float64Array.of(-0, 0.1, Number.NaN) },
    { words: Uint32Array.of(9), floats: new Float64Array(0) },
  ];
  for (const q of questions) worker.ask(q);
  worker.coverage.settle();
  const [call] = worker.calls;
  if (!call) throw new Error("nothing was sent");
  const reader = new TrackQuestionReader();
  const read = questions.map((_, k) => {
    reader.read(call.tracks, k);
    return { words: reader.words.slice(), floats: reader.floats.slice() };
  });
  expect(read.map(({ words }) => words)).toEqual(questions.map(({ words }) => words));
  expect(read.map(({ floats }) => bitsOf(floats))).toEqual(questions.map((q) => bitsOf(q.floats)));
  expect(call.tracks.count).toBe(questions.length);

  const blocks = Array.from(call.tracks.blockStarts.subarray(1), (end, b) =>
    bitsOf(call.tracks.blocks.slice(call.tracks.blockStarts[b], end)).join(),
  );
  expect(new Set(blocks).size).toBe(blocks.length);
  const sent = call.tracks.blocks.length + call.tracks.runs.length;
  const asked = questions.reduce((sum, q) => sum + q.words.length + q.floats.length, 0);
  expect(sent).toBeLessThan(asked * 0.75);
});
