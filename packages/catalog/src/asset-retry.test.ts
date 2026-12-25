import { afterEach, expect, it, vi } from "vitest";
import { retryingFetch } from "./asset-retry.ts";

const FIRST_WAIT_MS = 1_000;
const ALL_WAITS_MS = 31_000;
const ATTEMPTS_IN_ALL_WAITS = 17;
const PATIENCE_RETURNS_AFTER_MS = 30_000;
const TOO_MANY_REQUESTS = 429;
const SERVICE_UNAVAILABLE = 503;
const OK = 200;
const PART = "https://mirror.test/parts/3001.dat";
const BUCKET = "https://bucket.test";
const MIRROR = "https://mirror.test";
const INDEX = `${BUCKET}/library-bake/index.json`;

type Answer = "no answer" | number;

function repeated(answer: Answer, attempts: number): ReadonlyArray<Answer> {
  return Array.from({ length: attempts }, () => answer);
}

function network(answers: Readonly<Record<string, ReadonlyArray<Answer>>>): {
  readonly fetchUrl: (url: string) => Promise<Response>;
  readonly asked: (origin: string) => number;
} {
  const asked = new Map<string, number>();
  return {
    fetchUrl: async (url) => {
      const { origin } = new URL(url);
      const before = asked.get(origin) ?? 0;
      asked.set(origin, before + 1);
      const scripted = answers[origin] ?? [];
      const answer = scripted[Math.min(before, scripted.length - 1)] ?? OK;
      if (answer === "no answer") throw new TypeError("Failed to fetch");
      return new Response(null, { status: answer });
    },
    asked: (origin) => asked.get(origin) ?? 0,
  };
}

function outcomes(read: (url: string) => Promise<Response>): (url: string) => Promise<Answer> {
  return (url) =>
    read(url).then(
      (response) => response.status,
      () => "no answer",
    );
}

async function soFar(reading: Promise<Answer>): Promise<Answer | "waiting"> {
  await vi.advanceTimersByTimeAsync(0);
  return Promise.race([reading, Promise.resolve("waiting" as const)]);
}

function fakeClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
}

afterEach(() => {
  vi.unstubAllGlobals();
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

it("fails nine reads in a row of an origin that gives no answer within one 31 s schedule, asking it once for each read after the first, while a read of another origin still gets its retries", async () => {
  fakeClock();
  const { fetchUrl, asked } = network({
    [BUCKET]: ["no answer"],
    [MIRROR]: ["no answer", OK],
  });
  const read = retryingFetch(fetchUrl);
  const files = Array.from({ length: 9 }, (_, model) => `${BUCKET}/library-bake/${model}.json`);
  let failed = 0;
  const reading = (async (): Promise<void> => {
    for (const file of files) await read(file).catch(() => (failed += 1));
  })();

  await vi.advanceTimersByTimeAsync(ALL_WAITS_MS);

  expect({ failed, asked: asked(BUCKET) }).toEqual({
    failed: files.length,
    asked: ATTEMPTS_IN_ALL_WAITS + files.length - 1,
  });
  await reading;
  const elsewhere = read(PART);
  await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);
  expect({ status: (await elsewhere).status, asked: asked(MIRROR) }).toEqual({
    status: OK,
    asked: 2,
  });
});

it("gives an origin its whole schedule back once it answers, once the browser comes back online, and once 30 s pass after the last read of it that got no answer", async () => {
  fakeClock();
  const browser = new EventTarget();
  vi.stubGlobal("addEventListener", browser.addEventListener.bind(browser));
  const returns: Record<string, (read: (url: string) => Promise<Answer>) => Promise<unknown>> = {
    answered: (read) => read(INDEX),
    online: async () => browser.dispatchEvent(new Event("online")),
    unasked: () => vi.advanceTimersByTimeAsync(PATIENCE_RETURNS_AFTER_MS),
  };
  for (const [how, patienceReturns] of Object.entries(returns)) {
    const { fetchUrl } = network({
      [BUCKET]: [
        ...repeated("no answer", ATTEMPTS_IN_ALL_WAITS + 1),
        ...(how === "answered" ? [OK] : []),
        "no answer",
        OK,
      ],
    });
    const read = outcomes(retryingFetch(fetchUrl));

    const first = read(INDEX);
    await vi.advanceTimersByTimeAsync(ALL_WAITS_MS);
    const unreachable = { first: await soFar(first), second: await soFar(read(INDEX)) };
    await patienceReturns(read);
    const next = read(INDEX);
    const nextAtOnce = await soFar(next);
    await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);

    expect({ how, unreachable, next: { atOnce: nextAtOnce, after1s: await soFar(next) } }).toEqual({
      how,
      unreachable: { first: "no answer", second: "no answer" },
      next: { atOnce: "waiting", after1s: OK },
    });
  }
});

it("lets a read that was already under way when another read of its origin ran out of waits finish its own 31 s", async () => {
  fakeClock();
  const startedLaterByMs = 10_000;
  const read = outcomes(retryingFetch(network({ [BUCKET]: ["no answer"] }).fetchUrl));

  const first = read(INDEX);
  await vi.advanceTimersByTimeAsync(startedLaterByMs);
  const underWay = read(INDEX);
  await vi.advanceTimersByTimeAsync(ALL_WAITS_MS - startedLaterByMs);
  const whenTheFirstFails = { first: await soFar(first), underWay: await soFar(underWay) };
  await vi.advanceTimersByTimeAsync(startedLaterByMs);

  expect({ whenTheFirstFails, underWay: await soFar(underWay) }).toEqual({
    whenTheFirstFails: { first: "no answer", underWay: "waiting" },
    underWay: "no answer",
  });
});

it("treats an origin that answers 503 as busy, not gone: after a read runs out of waits on 503s, or on 503s and then no answer, the next read that gets no answer is still tried again", async () => {
  fakeClock();
  const { fetchUrl, asked } = network({
    [BUCKET]: [
      ...repeated(SERVICE_UNAVAILABLE, ATTEMPTS_IN_ALL_WAITS),
      "no answer",
      ...repeated(SERVICE_UNAVAILABLE, ATTEMPTS_IN_ALL_WAITS - 2),
      "no answer",
      "no answer",
      OK,
    ],
  });
  const read = outcomes(retryingFetch(fetchUrl));

  const busy = read(INDEX);
  await vi.advanceTimersByTimeAsync(ALL_WAITS_MS);
  const cutOff = read(INDEX);
  const cutOffAtOnce = await soFar(cutOff);
  await vi.advanceTimersByTimeAsync(ALL_WAITS_MS);
  const next = read(INDEX);
  const nextAtOnce = await soFar(next);
  await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);

  expect({
    busy: await soFar(busy),
    cutOff: { atOnce: cutOffAtOnce, after31s: await soFar(cutOff) },
    next: { atOnce: nextAtOnce, after1s: await soFar(next) },
    asked: asked(BUCKET),
  }).toEqual({
    busy: SERVICE_UNAVAILABLE,
    cutOff: { atOnce: "waiting", after31s: "no answer" },
    next: { atOnce: "waiting", after1s: OK },
    asked: ATTEMPTS_IN_ALL_WAITS + ATTEMPTS_IN_ALL_WAITS + 2,
  });
});
