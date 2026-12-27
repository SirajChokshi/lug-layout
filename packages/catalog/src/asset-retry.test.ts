import { afterEach, expect, it, vi } from "vitest";
import { retryingFetch } from "./asset-retry.ts";

const FIRST_WAIT_MS = 1_000;
const TOO_MANY_REQUESTS = 429;
const OK = 200;
const PART = "https://mirror.test/parts/3001.dat";

afterEach(() => {
  vi.useRealTimers();
});

it("gives a read that gets no answer one retry a second later when allowed one, then fails, while a busy answer is still waited out with backoff", async () => {
  vi.useFakeTimers();
  let unanswered = 0;
  const dead = retryingFetch(async () => {
    unanswered += 1;
    throw new TypeError("Failed to fetch");
  }, 1);
  const failing = dead(PART).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);
  const failure = await failing;

  let answers = 0;
  const busy = retryingFetch(async () => {
    answers += 1;
    return new Response(null, { status: answers < 3 ? TOO_MANY_REQUESTS : OK });
  }, 1);
  const answering = busy(PART);
  await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS * 3);
  const answer = await answering;

  expect({ failure, unanswered, status: answer.status, answers }).toEqual({
    failure: new TypeError("Failed to fetch"),
    unanswered: 2,
    status: OK,
    answers: 3,
  });
});
