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
const SPACING = 40;
const PLACES = 6;
const MOST_ROOMS = 5;
const RANDOM_STEPS = 600;

async function deferredLink() {
  const posted = { count: 0 };
  const failures: Array<(reason: string) => void> = [];
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts(posted));
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => {
        const port = worker.start();
        return {
          postMessage: (message, transfer) => port.postMessage(message, transfer),
          addEventListener: (type, listener) => port.addEventListener(type, listener),
          onFailure: (listener) => {
            failures.push(listener);
          },
        };
      },
      layoutDrive: worker.drive,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  return {
    posted,
    link: container.get(LAYOUT_LINK),
    laid: container.get(LAID_TRACK),
    stopWorker: () => failures.at(-1)?.("the layout worker stopped answering"),
  };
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

function atOnce<T>(ask: () => T): T | "waits" {
  try {
    return ask();
  } catch (error) {
    if (!isLayoutPending(error)) throw error;
    return "waits";
  }
}

function roomOf(link: LayoutLink, places: ReadonlyArray<number>) {
  const layer = new TrackClearance();
  layer.bind(link.trackEngine().drag);
  const probe = Float64Array.of(8, 8, 12, 8, 12, 12, 8, 12);
  const box = new Float64Array(4);
  outlineBox(probe, box, 0);
  const add = (place: number): void => {
    layer.addRect(place * SPACING, 0, place * SPACING + 20, 20);
  };
  for (const place of places) add(place);
  return {
    layer,
    add,
    at: (place: number) =>
      layer.blocker(probe, box, 0, place * SPACING, 0, NO_OBSTACLE, NO_OBSTACLE),
    besideJoin: (place: number, joinedIn: TrackClearance) =>
      layer.blockerBesideJoins(probe, box, 0, place * SPACING, 0, joinedIn, 0, NO_OBSTACLE),
  };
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

it("still knows what blocks a piece in one collision layer after another layer was made, filled, asked about and thrown away", async () => {
  const { link } = await deferredLink();
  const room = roomOf(link, [0, 2]);
  const asked = () => [room.at(0), room.at(1), room.at(2)];
  const answers = await answered(link, asked);

  const other = roomOf(link, [1]);
  const afterFilling = atOnce(asked);
  const otherAnswer = await answered(link, () => other.at(1));
  const afterAsking = atOnce(asked);
  link.trackEngine().clearanceDrop(other.layer.engineHandle());

  expect({ answers, afterFilling, otherAnswer, afterAsking, afterDrop: atOnce(asked) }).toEqual({
    answers: [0, NO_OBSTACLE, 1],
    afterFilling: answers,
    otherAnswer: 0,
    afterAsking: answers,
    afterDrop: answers,
  });
});

it("asks again what blocks a piece once the collision layer it asked about has changed, or the layer of the piece it joins", async () => {
  const { link } = await deferredLink();
  const room = roomOf(link, [0]);
  const beside = roomOf(link, [0]);
  const joined = roomOf(link, [3]);
  const asked = () => [room.at(0), room.at(1), beside.besideJoin(0, joined.layer)];
  const answers: unknown[] = [];
  const next = async () => {
    answers.push([atOnce(asked), await answered(link, asked)]);
  };
  const refill = ({ layer, add }: ReturnType<typeof roomOf>, place: number) => {
    layer.truncate(0);
    add(place);
  };
  await next();
  beside.add(1);
  await next();
  refill(beside, 5);
  await next();
  refill(beside, 0);
  await next();
  refill(joined, 0);
  await next();
  room.add(1);
  await next();
  refill(room, 1);
  await next();

  expect(answers).toEqual([
    ["waits", [0, NO_OBSTACLE, 0]],
    ["waits", [0, NO_OBSTACLE, 0]],
    ["waits", [0, NO_OBSTACLE, NO_OBSTACLE]],
    ["waits", [0, NO_OBSTACLE, 0]],
    ["waits", [0, NO_OBSTACLE, NO_OBSTACLE]],
    ["waits", [0, 1, NO_OBSTACLE]],
    ["waits", [NO_OBSTACLE, 0, NO_OBSTACLE]],
  ]);
});

it("asks again what lies at a spot in a collision layer, and gives out another revision, once that layer has changed", async () => {
  const { link } = await deferredLink();
  const room = roomOf(link, [0]);
  const covering = () => {
    const out: number[] = [];
    room.layer.coveringIds(SPACING + 10, 10, out);
    return out;
  };
  const before = await answered(link, covering);
  room.add(1);
  const changed = atOnce(covering);
  const after = await answered(link, covering);
  const other = roomOf(link, [0]);
  const revision = link.trackEngine().currentRevision();
  other.add(1);

  expect({
    before,
    changed,
    after,
    sameRevision: link.trackEngine().currentRevision() === revision,
  }).toEqual({ before: [], changed: "waits", after: [1], sameRevision: false });
});

it("gives the right answers about the other collision layers when a layer is thrown away while a question about it is out", async () => {
  const { link } = await deferredLink();
  const room = roomOf(link, [0]);
  const old = roomOf(link, [1]);
  const out = [atOnce(() => old.at(1)), atOnce(() => room.at(0))];
  link.trackEngine().clearanceDrop(old.layer.engineHandle());
  const rebuilt = roomOf(link, [3]);

  expect({
    out,
    answers: await answered(link, () => [room.at(0), room.at(1), rebuilt.at(1), rebuilt.at(3)]),
    waiting: link.waiting,
  }).toEqual({
    out: ["waits", "waits"],
    answers: [0, NO_OBSTACLE, NO_OBSTACLE, 0],
    waiting: false,
  });
});

it("asks again what blocks a piece after the laid track has changed", async () => {
  const { link } = await deferredLink();
  const room = roomOf(link, [0]);
  const asked = () => [room.at(0), room.at(1)];
  const answers = await answered(link, asked);
  const known = atOnce(asked);
  link.trackEngine().trackSeamsSet([]);

  expect({ known, moved: atOnce(asked), after: await answered(link, asked) }).toEqual({
    known: answers,
    moved: "waits",
    after: answers,
  });
});

it("asks a restarted layout worker again and gets the same answers, about layers made before and after the restart", async () => {
  const { link, stopWorker } = await deferredLink();
  const room = roomOf(link, [0, 2]);
  const asked = () => [room.at(0), room.at(1), room.at(2)];
  const before = await answered(link, asked);
  const unasked = roomOf(link, [1]);
  stopWorker();
  const atRestart = atOnce(asked);
  const after = await answered(link, asked);
  const made = roomOf(link, [4]);

  expect({
    before,
    atRestart,
    after,
    known: atOnce(asked),
    unasked: await answered(link, () => unasked.at(1)),
    made: await answered(link, () => [made.at(4), made.at(0)]),
  }).toEqual({
    before: [0, NO_OBSTACLE, 1],
    atRestart: "waits",
    after: [0, NO_OBSTACLE, 1],
    known: [0, NO_OBSTACLE, 1],
    unasked: 0,
    made: [0, NO_OBSTACLE],
  });
});

it("answers what blocks a piece as the layers stand now, however layers were made, filled, emptied, asked about, thrown away and lost with their worker before", async () => {
  const { link, stopWorker } = await deferredLink();
  let seed = 20_261_227;
  const random = (below: number): number => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) ^ (seed << 7);
    return (seed >>> 0) % below;
  };
  const rooms: Array<{ room: ReturnType<typeof roomOf>; places: number[] }> = [];
  const wrong: string[] = [];
  let asks = 0;
  let known = 0;
  for (let step = 0; step < RANDOM_STEPS; step++) {
    const chosen = rooms[random(Math.max(1, rooms.length))];
    const action = random(20);
    if (!chosen || (action < 2 && rooms.length < MOST_ROOMS)) {
      const places = Array.from({ length: random(3) }, () => random(PLACES));
      rooms.push({ room: roomOf(link, places), places });
    } else if (action < 5) {
      const place = random(PLACES);
      chosen.room.add(place);
      chosen.places.push(place);
    } else if (action < 8) {
      const kept = random(chosen.places.length + 1);
      chosen.room.layer.truncate(kept);
      chosen.places.length = kept;
    } else if (action === 8) {
      link.trackEngine().clearanceDrop(chosen.room.layer.engineHandle());
      rooms.splice(rooms.indexOf(chosen), 1);
    } else if (action === 9 && step % 7 === 0) {
      stopWorker();
    } else {
      const place = random(PLACES);
      asks++;
      const now = atOnce(() => chosen.room.at(place));
      if (now !== "waits") known++;
      const answer = now === "waits" ? await answered(link, () => chosen.room.at(place)) : now;
      const expected = chosen.places.indexOf(place);
      if (answer !== expected) wrong.push(`step ${step}: ${answer} instead of ${expected}`);
    }
  }

  expect({ wrong, asked: asks > 200, knew: known > 40 }).toEqual({
    wrong: [],
    asked: true,
    knew: true,
  });
}, 60_000);
