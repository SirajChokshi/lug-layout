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

async function deferredLink() {
  const posted = { count: 0 };
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts(posted));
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
  return { posted, link: container.get(LAYOUT_LINK), laid: container.get(LAID_TRACK) };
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
