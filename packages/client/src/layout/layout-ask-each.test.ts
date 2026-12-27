import { NO_OBSTACLE, outlineBox, TrackClearance, type KernelZetaPose } from "@brr/domain";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { LAID_TRACK, LAYOUT_LINK, LAYOUT_MODULE } from "../tokens.ts";
import { isLayoutPending, type LayoutLink } from "./layout-link.ts";
import {
  layoutEngine,
  layoutKernelForTests,
  layoutKernelOf,
  layoutLinkForTests,
  loopbackLayout,
  messageChannelPorts,
} from "./layout-module.test-support.ts";

const AT_ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };
const TURNED_AWAY: KernelZetaPose = { position: [16n, 0n, 0n, 0n, 3n, 0n, 0n, 0n], heading: 9 };
const SHORT_LIST = 40;
const LONG_LIST = 600;
const BLOCKS = 24;
const LAST_BLOCK = (BLOCKS - 1) * 40 + 10;
const STUD_CELL = Float64Array.of(0, 0, 20, 0, 20, 20, 0, 20);

async function deferredLink(failures: Array<(reason: string) => void> = []) {
  const posted = { count: 0 };
  const worker = loopbackLayout(layoutKernelOf, () => {
    const [near, far] = messageChannelPorts(posted);
    return [{ ...near, onFailure: (listener) => failures.push(listener) }, far];
  });
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker.start,
      layoutDrive: worker.drive,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  return { posted, worker, link: container.get(LAYOUT_LINK), laid: container.get(LAID_TRACK) };
}

async function answered<T>(link: LayoutLink, ask: () => T): Promise<T> {
  for (;;) {
    try {
      return ask();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      await link.idle();
    }
  }
}

function blocksAskedOf(link: LayoutLink) {
  const engine = link.trackEngine();
  const blocks = new TrackClearance();
  blocks.bind(engine.drag);
  for (let k = 0; k < BLOCKS; k++) blocks.addRect(k * 40, 0, k * 40 + 20, 20);
  const probe = Float64Array.of(-2, 8, 2, 8, 2, 12, -2, 12);
  const box = new Float64Array(4);
  outlineBox(probe, box, 0);
  return (x: number) => blocks.blocker(probe, box, 0, x, 0, NO_OBSTACLE, NO_OBSTACLE);
}

it("sends the shapes a track change adds and the question after them in one message", async () => {
  const { link, posted } = await deferredLink();
  const askFirst = blocksAskedOf(link);
  await answered(link, () => askFirst(0));
  const before = posted.count;
  const askAt = blocksAskedOf(link);
  expect(() => askAt(LAST_BLOCK)).toThrow("hasn't answered yet");
  const messages = posted.count - before;

  const alone = blocksAskedOf(await layoutLinkForTests())(LAST_BLOCK);
  expect({ messages, found: await answered(link, () => askAt(LAST_BLOCK)) }).toEqual({
    messages: 1,
    found: alone,
  });
});

it("still knows the shapes a track change added when the worker is lost before they were sent", async () => {
  const failures: Array<(reason: string) => void> = [];
  const { link } = await deferredLink(failures);
  const askFirst = blocksAskedOf(link);
  await answered(link, () => askFirst(0));
  const askAt = blocksAskedOf(link);
  failures[0]?.("the layout worker stopped answering");
  const found = await answered(link, () => askAt(LAST_BLOCK));

  const alone = blocksAskedOf(await layoutLinkForTests())(LAST_BLOCK);
  expect({ found, workers: failures.length, state: link.status.state }).toEqual({
    found: alone,
    workers: 2,
    state: "loaded",
  });
});

it.each([
  { when: "inside a held list", workers: 1 },
  { when: "while the layout worker is replaced", workers: 2 },
])(
  "keeps a track change made $when between the check before it and the check after it",
  async ({ workers }) => {
    const failures: Array<(reason: string) => void> = [];
    const { link } = await deferredLink(failures);
    const askFirst = blocksAskedOf(link);
    await answered(link, () => askFirst(0));
    const engine = link.trackEngine();
    const rest = { bare: -1, rests: (_covered: number): boolean => false };
    const change = (): void => {
      const bare = engine.clearanceNew();
      rest.rests = (covered) => {
        const answer = link.engineAnswer(`rest ${bare} ${covered}`, (ticket) => ({
          op: "studdedRest",
          ticket,
          tops: bare,
          outline: STUD_CELL,
          cells: Uint32Array.of(0, 0),
        }));
        return answer.kind === "studdedRest" && answer.rests;
      };
      expect(() => rest.rests(0)).toThrow("hasn't answered yet");
      engine.trackClearanceAppend(bare, STUD_CELL);
      expect(() => rest.rests(1)).toThrow("hasn't answered yet");
    };
    if (workers === 1) link.askEach(1, change);
    else {
      failures[0]?.("the layout worker stopped answering");
      change();
    }

    expect({
      before: await answered(link, () => rest.rests(0)),
      after: await answered(link, () => rest.rests(1)),
      workers: failures.length,
    }).toEqual({ before: true, after: false, workers });
  },
);

it("asks hundreds of different track checks, each more than once and in another order, in one message and gives each its own answer", async () => {
  const { link, posted } = await deferredLink();
  const places = Array.from({ length: BLOCKS * 13 }, (_, index) => index * 3 + 0.5);
  const asked = [...places, ...places.toReversed(), ...places];
  const askAt = blocksAskedOf(link);
  await answered(link, () => askAt(places[0] ?? 0));
  const before = posted.count;
  const batched = await answered(link, () =>
    link.trackEngine().withBatchedBlockers(() => asked.map(askAt)),
  );
  const messages = posted.count - before;

  const alone = asked.map(blocksAskedOf(await layoutLinkForTests()));
  expect(new Set(alone).size).toBe(BLOCKS + 1);
  expect({ batched, messages }).toEqual({ batched: alone, messages: 1 });
});

it("keeps only a few of the message buffers the worker sends back, however many questions were out at once", async () => {
  const { link, laid, posted, worker } = await deferredLink();
  worker.session()?.transferBuffers();
  const ask = (miss: number) => () => laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, miss);
  await answered(link, ask(0));
  const before = posted.count;
  for (let miss = 1; miss <= LONG_LIST; miss++) {
    expect(ask(miss)).toThrow("hasn't answered yet");
  }
  const messages = posted.count - before;
  await link.idle();

  expect({ messages, kept: link["spareBatches"].length }).toEqual({
    messages: LONG_LIST,
    kept: 16,
  });
});

it("asks a list of questions in one message, says the list waits until every answer has arrived, and sends a list longer than it keeps open in parts", async () => {
  const { link, laid, posted } = await deferredLink();
  const fits = (count: number): ReadonlyArray<unknown> | null => {
    const answers: unknown[] = [];
    try {
      link.askEach(count, (index) => {
        answers.push(laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, index + 1));
      });
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      return null;
    }
    return answers;
  };
  fits(1);
  await link.idle();
  const messagesFor = async (count: number) => {
    const before = posted.count;
    let answers = fits(count);
    while (answers === null) {
      await link.idle();
      answers = fits(count);
    }
    return { answers, messages: posted.count - before };
  };

  const kernel = await layoutKernelForTests();
  const expected = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      kernel.trackFitMiss(AT_ORIGIN, TURNED_AWAY, index + 1),
    );
  expect(await messagesFor(SHORT_LIST)).toEqual({ answers: expected(SHORT_LIST), messages: 1 });
  expect(await messagesFor(LONG_LIST)).toEqual({ answers: expected(LONG_LIST), messages: 2 });
  expect(await messagesFor(LONG_LIST)).toEqual({ answers: expected(LONG_LIST), messages: 0 });
});

it("stops a list at the first question that fails for another reason, and still sends what it asked before", async () => {
  const link = await layoutLinkForTests();
  const failure = new Error("not a question");
  const asked: number[] = [];

  expect(() => {
    link.askEach(3, (index) => {
      asked.push(index);
      if (index === 1) throw failure;
    });
  }).toThrow(failure);

  expect({ asked, held: link.held }).toEqual({ asked: [0, 1], held: false });
});
