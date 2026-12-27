import { describe, expect, it } from "vitest";
import type { CoverageRemote } from "../kernel-cover.ts";
import { KeptUntilAnswered } from "./late-answers.ts";

function lateRemote(): CoverageRemote & { answer(): void } {
  let answered = false;
  let unanswered = 0;
  let answersIn = 0;
  return {
    installed: true,
    get unsettled() {
      return !answered;
    },
    get unanswered() {
      return unanswered;
    },
    get answersIn() {
      return answersIn;
    },
    revision: 0,
    aside: false,
    stillWaits: () => {
      unanswered++;
    },
    cover: (_set, _edges, _op, _count, _by, _subjects, _length, out, answer) => {
      answer.status = answered ? 1 : 0;
      if (!answered) unanswered++;
      return out;
    },
    trackPlan: () => new Int32Array(0),
    settle: () => undefined,
    onSettled: () => undefined,
    answer: () => {
      answered = true;
      answersIn++;
    },
  };
}

function ask(remote: CoverageRemote): number {
  const answer = { status: 0, pending: false };
  const none = new Float64Array(0);
  remote.cover(0, none, 0, 0, 0, none, 0, none, answer);
  return answer.status;
}

describe("what the plan keeps while an answer is out", () => {
  it("works out a value once per answer, tells every reader that it still waits, and keeps the answered one", () => {
    const remote = lateRemote();
    const kept = new KeptUntilAnswered<string, number>();
    let worked = 0;
    const read = (): { value: number; waits: boolean } => {
      const before = remote.unanswered;
      const value = kept.get(remote, "seam", () => {
        worked++;
        return ask(remote);
      });
      return { value, waits: remote.unanswered !== before };
    };
    const waiting = [read(), read(), read()];
    const workedWaiting = worked;
    remote.answer();
    const answered = [read(), read()];
    remote.answer();
    const later = read();
    expect({ waiting, workedWaiting, answered, later, worked }).toEqual({
      waiting: [
        { value: 0, waits: true },
        { value: 0, waits: true },
        { value: 0, waits: true },
      ],
      workedWaiting: 1,
      answered: [
        { value: 1, waits: false },
        { value: 1, waits: false },
      ],
      later: { value: 1, waits: false },
      worked: 2,
    });
  });
});
