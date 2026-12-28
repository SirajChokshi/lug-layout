import {
  KNOWN_OUTLINE,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  NO_OBSTACLE,
  outlineBox,
  TRACK_ENGINE,
  TrackClearance,
  TrackDrag,
  type LayoutRequest,
} from "@brr/domain";
import type { RpcPort } from "@brr/rpc";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { lcg as seeded } from "../plan/plan-sync.test-support.ts";
import { LAYOUT_LINK, LAYOUT_MODULE } from "../tokens.ts";
import { isLayoutPending, type LayoutLink } from "./layout-link.ts";
import {
  layoutEngine,
  layoutKernelForTests,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "./layout-module.test-support.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const EDIT_HEAD = 3;
const ASK_HEAD = 4;
const RECT_LDU = 20;
const STRAIGHT_LDU = 320;
const SPACING_LDU = 40;
const FEW = 12;
const MANY = 400;
const SEED = 20261227;
const ROUNDS = 400;
const FEWEST_HITS = 200;
const CLEARANCES = 4;
const SPOTS = 12;
const RESTARTED_EVERY = 10;
const FEWEST_UNSENT = 15;
const HALF_A_SHOW = 6000;
const MOST_KEPT_WORDS = 1 << 16;
const REPLACED = 0;
const ADDED = 1;
const CUT = 2;
const STOPPED = "the layout worker stopped answering";

type Rect = readonly [number, number];

afterEach(() => {
  vi.unstubAllGlobals();
});

function outlinesTold(request: LayoutRequest): number[] {
  const told: number[] = [];
  if (request.kind !== "batch") return told;
  const { words, count } = request;
  for (let at = 0; at < count;) {
    const head = words[at] === LAYOUT_BATCH.ask ? ASK_HEAD : EDIT_HEAD;
    const from = at + head;
    at = from + (words[from - 1] ?? 0);
    if (head === ASK_HEAD || words[from - 2] !== LAYOUT_EDIT.trackEngine) continue;
    if (words[from] !== TRACK_ENGINE.clearanceAdd) continue;
    for (let entry = from + 3; entry < at;) {
      const number = words[entry] ?? 0;
      if (words[entry + 1] === KNOWN_OUTLINE) {
        entry += 2;
        continue;
      }
      told.push(number);
      entry += 3 + (words[entry + 2] ?? 0);
    }
  }
  return told;
}

async function tappedLink() {
  const sent: LayoutRequest[][] = [];
  const failures: Array<(reason: string) => void> = [];
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: (): RpcPort => {
        const near = worker.start();
        const requests: LayoutRequest[] = [];
        sent.push(requests);
        return {
          postMessage: (message, transfer) => {
            const { body } = message as { readonly body?: LayoutRequest };
            if (body?.kind === "batch") requests.push(structuredClone(body));
            near.postMessage(message, transfer);
          },
          addEventListener: (type, listener) => near.addEventListener(type, listener),
          onFailure: (listener) => {
            failures.push(listener);
          },
        };
      },
      layoutDrive: worker.drive,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  return {
    link,
    sent,
    worker,
    restart: (reason = STOPPED) => failures.at(-1)?.(reason),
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

function clearanceOf(drag: TrackDrag, rects: ReadonlyArray<Rect>): TrackClearance {
  const clearance = new TrackClearance();
  for (const [x, z] of rects) clearance.addRect(x, z, x + RECT_LDU, z + RECT_LDU);
  clearance.bind(drag);
  return clearance;
}

function row(count: number): Rect[] {
  return Array.from({ length: count }, (_, k) => [k * SPACING_LDU, 0]);
}

const PROBE = Float64Array.of(-5, -5, 5, -5, 5, 5, -5, 5);
const PROBE_BOX = new Float64Array(4);
outlineBox(PROBE, PROBE_BOX, 0);

function blockerAt(clearance: TrackClearance, x: number, z: number): number {
  return clearance.blocker(PROBE, PROBE_BOX, 0, x, z, NO_OBSTACLE, NO_OBSTACLE);
}

function coveringAt(clearance: TrackClearance, x: number, z: number): number[] {
  const ids: number[] = [];
  for (;;) {
    const id = clearance.blocker(PROBE, PROBE_BOX, 0, x, z, NO_OBSTACLE, NO_OBSTACLE, ids);
    if (id === NO_OBSTACLE) return ids;
    ids.push(id);
  }
}

async function toldWhenBuiltAgain(count: number) {
  const { link, sent } = await tappedLink();
  const { drag } = link.trackEngine();
  const rects = row(count);
  const first = clearanceOf(drag, rects);
  await answered(link, () => coveringAt(first, 5, 5));
  const [requests = []] = sent;
  const all = requests.flatMap(outlinesTold).length;
  requests.length = 0;
  const between: Rect = [0, RECT_LDU];
  const middle = count / 2;
  const second = clearanceOf(drag, [...rects.slice(0, middle), between, ...rects.slice(middle)]);
  const over = await answered(link, () => blockerAt(second, 10, RECT_LDU + 10));
  return {
    first: all === count,
    over: over === middle,
    told: requests.flatMap(outlinesTold).length,
    messages: requests.length,
  };
}

it("tells the layout worker only the outline that is new when a clearance is built again with one more in the middle, however many are in it", async () => {
  const few = await toldWhenBuiltAgain(FEW);
  expect(few).toEqual({ first: true, over: true, told: 1, messages: 1 });
  expect(await toldWhenBuiltAgain(MANY)).toEqual(few);
});

it("keeps the answers about one clearance when another is built or let go", async () => {
  const { link, sent } = await tappedLink();
  const engine = link.trackEngine();
  const standing = clearanceOf(engine.drag, row(FEW));
  const before = await answered(link, () => blockerAt(standing, SPACING_LDU, 0));
  const other = clearanceOf(engine.drag, row(FEW + 1));
  await answered(link, () => coveringAt(other, 5, 5));
  engine.clearanceDrop(other.mirror.handle());
  await link.idle();
  const [requests = []] = sent;
  requests.length = 0;

  expect({ before, after: blockerAt(standing, SPACING_LDU, 0), sent: requests.length }).toEqual({
    before: 1,
    after: 1,
    sent: 0,
  });
});

it("tells a restarted layout worker each outline once, in however many clearances it lies", async () => {
  const { link, sent, restart } = await tappedLink();
  const { drag } = link.trackEngine();
  const clearances = [row(MANY), row(FEW), row(MANY).toReversed()].map((rects) =>
    clearanceOf(drag, rects),
  );
  for (const one of clearances) await answered(link, () => coveringAt(one, 5, 5));
  link.resetJournal();
  restart();
  await link.idle();
  const found: number[][] = [];
  for (const one of clearances) found.push(await answered(link, () => coveringAt(one, 5, 5)));
  const told = sent[1]?.flatMap(outlinesTold) ?? [];

  expect({
    found,
    told: told.length,
    different: new Set(told).size,
    state: link.status.state,
    workers: sent.length,
  }).toEqual({
    found: [[0], [0], [MANY - 1]],
    told: MANY,
    different: MANY,
    state: "loaded",
    workers: 2,
  });
});

it("sends the outlines of half a show in parts and keeps no large buffer afterwards, for a first layout worker and for the one after it", async () => {
  const { link, sent, restart } = await tappedLink();
  const show = clearanceOf(link.trackEngine().drag, row(HALF_A_SHOW));
  const far = (HALF_A_SHOW - 1) * SPACING_LDU + 5;
  const found = [await answered(link, () => coveringAt(show, far, 5))];
  restart();
  await link.idle();
  found.push(await answered(link, () => coveringAt(show, far, 5)));

  const kept = [link["batchWords"], link["editWordsBuffer"]].map(({ words }) => words.length);
  const largest = sent.map((requests) =>
    Math.max(...requests.map((request) => (request.kind === "batch" ? request.count : 0))),
  );
  expect({ found, told: sent.map((requests) => requests.flatMap(outlinesTold).length) }).toEqual({
    found: [[HALF_A_SHOW - 1], [HALF_A_SHOW - 1]],
    told: [HALF_A_SHOW, HALF_A_SHOW],
  });
  expect(Math.max(...kept, ...largest)).toBeLessThanOrEqual(MOST_KEPT_WORDS);
});

it("starts the layout worker again and tells it everything when it is asked about an outline it was never told", async () => {
  const { link, sent, worker, restart } = await tappedLink();
  const standing = clearanceOf(link.trackEngine().drag, row(FEW));
  const before = await answered(link, () => coveringAt(standing, 5, 5));
  const stray = [TRACK_ENGINE.clearanceAdd, standing.mirror.handle(), 1, MANY, KNOWN_OUTLINE];
  const words = Float64Array.of(LAYOUT_BATCH.edit, LAYOUT_EDIT.trackEngine, stray.length, ...stray);
  let thrown = "";
  try {
    worker.session()?.handle({ kind: "batch", words, count: words.length });
  } catch (error) {
    thrown = String(error);
  }
  restart(thrown);
  standing.addRect(0, 0, RECT_LDU, RECT_LDU);

  expect({
    thrown,
    before,
    after: await answered(link, () => coveringAt(standing, 5, 5)),
    told: sent[1]?.flatMap(outlinesTold).length,
    workers: sent.length,
    state: link.status.state,
  }).toEqual({
    thrown: `RangeError: the page never sent track outline ${MANY}`,
    before: [0],
    after: [0, FEW],
    told: FEW,
    workers: 2,
    state: "loaded",
  });
});

it("gives the answers of a layout engine on the page after any changes to several clearances, also when the layout worker is lost just before a change or while one hasn't been sent yet", async () => {
  const { link, sent, restart } = await tappedLink();
  const engine = link.trackEngine();
  const { drag } = engine;
  const alone = new TrackDrag(await layoutKernelForTests());
  const random = seeded(SEED);
  const below = (limit: number) => Math.floor(random() * limit);
  const spot = (): Rect => [below(SPOTS) * 15, below(4) * 15];
  const rects: Rect[][] = Array.from({ length: CLEARANCES }, () => []);
  const pairs = rects.map((own) => [clearanceOf(drag, own), clearanceOf(alone, own)] as const);
  const wrong: string[] = [];
  const whileRestarting = new Set<number>();
  let unsent = 0;
  let hits = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const at = below(CLEARANCES);
    const own = rects[at] ?? [];
    const act = below(3);
    const restarted = round % RESTARTED_EVERY === 0;
    const beforeEdit = round % (2 * RESTARTED_EVERY) === 0;
    if (restarted && beforeEdit) {
      restart();
      whileRestarting.add(act);
    }
    if (act === REPLACED) {
      own.splice(below(own.length + 1), below(2), ...Array.from({ length: below(4) }, spot));
      const old = pairs[at]?.[0].mirror.handle();
      if (old !== undefined) engine.clearanceDrop(old);
      pairs[at] = [clearanceOf(drag, own), clearanceOf(alone, own)];
    } else if (act === ADDED) {
      const more = spot();
      own.push(more);
      for (const clearance of pairs[at] ?? []) {
        clearance.addRect(more[0], more[1], more[0] + RECT_LDU, more[1] + RECT_LDU);
      }
    } else {
      own.length = Math.max(own.length - below(4), 0);
      for (const clearance of pairs[at] ?? []) clearance.truncate(own.length);
    }
    if (restarted && !beforeEdit) {
      if (link["batchWords"].count > 0) unsent++;
      restart();
    }
    for (const [sentTo, onPage] of pairs) {
      const [x, z] = spot();
      const got = await answered(link, () => [
        ...coveringAt(sentTo, x + 7, z + 7),
        blockerAt(sentTo, x, z),
      ]);
      const expected = [...coveringAt(onPage, x + 7, z + 7), blockerAt(onPage, x, z)];
      if (expected.length > 1) hits++;
      if (got.join() !== expected.join()) wrong.push(`${round}: ${got.join()} not ${expected}`);
    }
  }

  expect({ wrong, workers: sent.length, state: link.status.state, whileRestarting }).toEqual({
    wrong: [],
    workers: ROUNDS / RESTARTED_EVERY + 1,
    state: "loaded",
    whileRestarting: new Set([REPLACED, ADDED, CUT]),
  });
  expect(hits).toBeGreaterThan(FEWEST_HITS);
  expect(unsent).toBeGreaterThan(FEWEST_UNSENT);
}, 60_000);

it("tells the layout worker as many outlines when a straight is laid beside four pieces as beside twenty", async () => {
  const straight = trackToolId("ldraw:74746");
  const toldWhenLaid = async (pieces: number) => {
    const wires: Wire[] = [];
    const { editor, backend } = await editorOn(wires);
    const drawFrom = async (x: number, z: number, count: number) => {
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      for (let step = 1; step <= count; step++) {
        backend.aim(x + step * STRAIGHT_LDU, z);
        editor.dragMove(0, 0);
        await settle(wires);
      }
      editor.dragEnd(0, 0, 0);
      await settle(wires);
      editor["frameWork"](performance.now());
      await settle(wires);
    };
    editor.chooseItem(straight);
    await settle(wires);
    await drawFrom(-3200, 0, pieces);
    const before = editor.dump().laidTrack.length;
    const [wire] = wires;
    if (!wire) throw new Error("no layout worker started");
    wire.sent.length = 0;
    await drawFrom(-3200, 1600, 1);
    const laid = editor.dump().laidTrack.length - before;
    return { before, laid, told: wire.sent.flatMap(outlinesTold).length };
  };

  const few = await toldWhenLaid(4);
  const many = await toldWhenLaid(20);
  expect({ few, many }).toEqual({
    few: { before: 4, laid: 1, told: 1 },
    many: { before: 20, laid: 1, told: 1 },
  });
}, 240_000);
