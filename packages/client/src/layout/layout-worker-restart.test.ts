import {
  CLEAR_QUERY_WORDS,
  GroupTable,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  placementChoice,
  SECTION_ROUND,
  SETTLED_AT_ONCE,
  worldPlacements,
  type KernelClosureBegin,
  type LayoutRequest,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { DEFAULT_WORLD_DOCUMENT, worldShards } from "@brr/schema/world";
import { readFile } from "node:fs/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { IEditor } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { NO_PLANS } from "../plan/plan-document.ts";
import {
  LAYOUT_CLOSURES,
  LAYOUT_LINK,
  LAYOUT_MODULE,
  PLACEMENT_SEARCH,
  PLAN_SERVICE,
  SNAP_SHAPES,
} from "../tokens.ts";
import { isLayoutPending, LAYOUT_PENDING } from "./layout-link.ts";
import { editorOn, holdingYard, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const SILENCE_MS = 16_000;
const DECK_FILE = "my-brick-deck.ldr";
const DECK_COLUMNS = 8;
const DECK_ROWS = 4;
const DECK_PLATES = 3;
const DECKS_AT = [-320, 320];
const RUN_FROM = -800;
const RUN_STEP = 200;
const RUN_STEPS = 8;
const NEW_SHAPE_SIZE = 7.3;
const BASEPLATE = "ldraw:3811@2";
const STROKE_STEPS = 8;
const STROKE_STUDS = 48;
const REPEATED_EDITS = 4000;
const PUMP_FILE = "my-fuel-pump.ldr";
const PUMP_AT = 100;
const PUMP_BESIDE = 104;

setFlagsFromString("--expose-gc");
const collectGarbage: () => void = runInNewContext("gc");

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function pumped<T>(wires: Wire[], promise: Promise<T>): Promise<T> {
  const ended = { done: false };
  const end = (): void => {
    ended.done = true;
  };
  promise.then(end, end);
  while (!ended.done) await settle(wires);
  return promise;
}

function brickDeck(): Uint8Array<ArrayBuffer> {
  const bricks = Array.from({ length: DECK_COLUMNS * DECK_ROWS }, (_, index) => {
    const x = (index % DECK_COLUMNS) * 80 - 280;
    const z = Math.floor(index / DECK_COLUMNS) * 40 - 60;
    return `1 4 ${x} -24 ${z} 1 0 0 0 1 0 0 0 1 3001.dat`;
  });
  return new TextEncoder().encode(
    [
      "0 My deck of 2 x 4 bricks",
      `0 Name: ${DECK_FILE}`,
      "0 Author: Brick Railroad tests",
      ...bricks,
      "",
    ].join("\n"),
  );
}

async function importedDeck(wires: Wire[], editor: IEditor): Promise<string> {
  await pumped(wires, editor.importModelFile({ name: DECK_FILE, bytes: brickDeck() }));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the deck didn't import");
  return item;
}

type Opened = Awaited<ReturnType<typeof editorOn>>;

async function frames(wires: Wire[], { editor }: Opened, count: number): Promise<void> {
  for (let frame = 0; frame < count; frame++) {
    await settle(wires);
    editor["frameWork"](performance.now());
  }
  await settle(wires);
}

async function placedAt(wires: Wire[], opened: Opened, item: string, x: number, z: number) {
  const { editor, backend } = opened;
  await pumped(wires, chosen(editor, item));
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  await frames(wires, opened, 1);
  editor.click(0, 0, 0);
  await frames(wires, opened, 2);
  editor.chooseItem(null);
}

async function trackDrawn(
  wires: Wire[],
  opened: Opened,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<number> {
  const { editor, backend } = opened;
  const before = editor.dump().laidTrack.length;
  editor.chooseItem(trackToolId("ldraw:74746"));
  await frames(wires, opened, 2);
  backend.aim(from[0] * STUD_LDU, from[1] * STUD_LDU);
  editor.pointerMove(0, 0);
  await frames(wires, opened, 1);
  editor.dragStart(0, 0);
  for (let step = 1; step <= STROKE_STEPS; step++) {
    const along = (step / STROKE_STEPS) * STUD_LDU;
    const back = STUD_LDU - along;
    backend.aim(from[0] * back + to[0] * along, from[1] * back + to[1] * along);
    editor.dragMove(0, 0);
    await frames(wires, opened, 1);
  }
  editor.dragEnd(0, 0, 0);
  await frames(wires, opened, 3);
  editor.dropTrackEnd();
  editor.chooseItem(null);
  return editor.dump().laidTrack.length - before;
}

async function raisedRunOnDecks(wires: Wire[]) {
  const opened = await editorOn(wires, true);
  const { editor, backend } = opened;
  const deck = await importedDeck(wires, editor);
  editor.chooseItem(trackToolId("ldraw:74746"));
  editor.setTrackBuildPiers(false);
  editor.raiseTrack(DECK_PLATES);
  backend.aim(RUN_FROM, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= RUN_STEPS; step++) {
    backend.aim(RUN_FROM + step * RUN_STEP, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  for (const x of DECKS_AT) {
    await pumped(wires, chosen(editor, deck));
    backend.aim(x, 0);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  return opened;
}

function stopped(wires: ReadonlyArray<Wire>, index: number): Wire {
  wires[index]?.fail("the layout worker stopped answering");
  const next = wires[index + 1];
  if (!next) throw new Error(`layout worker ${index} wasn't replaced`);
  return next;
}

it("asks a restarted layout worker nothing before it has started and knows the world, so a support check made meanwhile is answered without a second restart", async () => {
  const wires: Wire[] = [];
  const { editor, container } = await raisedRunOnDecks(wires);
  const link = container.get(LAYOUT_LINK);
  const placed = Array.from(editor.dump().placements.x);
  const asked = vi.spyOn(link, "engineAnswer");
  const second = stopped(wires, 0);
  editor.undo(0);
  const restsAsked = asked.mock.calls.filter(([key]) => key.startsWith("rest ")).length;
  const beforeReady = second.sent.map((request) => request.kind);
  await settle(wires);

  expect({
    placed,
    left: Array.from(editor.dump().placements.x),
    restsAsked: restsAsked > 0,
    beforeReady,
    workers: wires.length,
    failures: second.received.filter((reply) => reply.kind === "failed"),
    state: container.get(LAYOUT_MODULE).status.state,
    status: editor.snapshot().status,
    owed: link["owedReplies"],
  }).toEqual({
    placed: DECKS_AT,
    left: DECKS_AT.slice(0, 1),
    restsAsked: true,
    beforeReady: ["start"],
    workers: 2,
    failures: [],
    state: "loaded",
    status: "ready",
    owed: 0,
  });
}, 120_000);

function heldBy(worker: Wire | undefined): boolean[] {
  const search = worker?.session?.search;
  if (!search) throw new Error("the layout worker hasn't started");
  return DECKS_AT.map((_, k) => search.has(k + 1));
}

it("keeps an edit made while the layout worker is replaced when that worker is replaced too, though new connector shapes arrived in between", async () => {
  const wires: Wire[] = [];
  const { editor, container } = await raisedRunOnDecks(wires);
  const placed = heldBy(wires[0]);
  const second = stopped(wires, 0);
  editor.undo(0);
  container.get(SNAP_SHAPES).intern(0, false, [SECTION_ROUND], [NEW_SHAPE_SIZE], [NEW_SHAPE_SIZE]);
  await settle(wires);
  const undone = heldBy(second);
  const third = stopped(wires, 1);
  await settle(wires);

  expect({
    placed,
    undone,
    undoneStill: heldBy(third),
    workers: wires.length,
    status: editor.snapshot().status,
  }).toEqual({
    placed: [true, true],
    undone: [true, false],
    undoneStill: [true, false],
    workers: 3,
    status: "ready",
  });
}, 120_000);

it("restarts a layout worker that stays silent when the only questions it owes were asked together in a list", async () => {
  const wires: Wire[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { container } = await editorOn(wires);
  await settle(wires);
  const link = container.get(LAYOUT_LINK);
  const [first] = wires;
  if (!first) throw new Error("no layout worker started");
  first.holdWorker = true;
  const before = link["owedReplies"];
  expect(() => {
    link.askEach(1, () => {
      link.engineAnswer("rest on nothing", (ticket) => ({
        op: "studdedRest",
        ticket,
        tops: 1,
        outline: new Float64Array(8),
        cells: new Uint32Array(0),
      }));
    });
  }).toThrow("hasn't answered yet");
  const owed = link["owedReplies"];
  vi.advanceTimersByTime(SILENCE_MS);
  vi.useRealTimers();
  await settle(wires);

  expect({ before, owed, workers: wires.length, terminated: first.terminated }).toEqual({
    before: 0,
    owed: 1,
    workers: 2,
    terminated: 1,
  });
}, 120_000);

it("draws track after the layout worker was replaced, though the track drawn before crossed other track", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor } = opened;
  const crossed = [
    await trackDrawn(wires, opened, [-STROKE_STUDS, 0], [STROKE_STUDS, 0]),
    await trackDrawn(wires, opened, [0, -STROKE_STUDS], [0, STROKE_STUDS]),
  ];
  stopped(wires, 0);
  await frames(wires, opened, 2);
  const drawn = await trackDrawn(wires, opened, [-STROKE_STUDS, 100], [STROKE_STUDS, 100]);

  expect({
    crossed: crossed.every((pieces) => pieces > 0),
    drawn,
    workers: wires.length,
    status: editor.snapshot().status,
  }).toEqual({ crossed: true, drawn: 6, workers: 2, status: "ready" });
}, 120_000);

it("draws track after the layout worker was replaced, though the track drawn before was in a world since closed", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const track = container.get(LAYOUT_LINK).trackEngine();
  await trackDrawn(wires, opened, [-STROKE_STUDS, 0], [STROKE_STUDS, 0]);
  await pumped(wires, editor.newWorld("Second"));
  await vi.waitFor(() => {
    collectGarbage();
    expect(track["kits"].size).toBe(0);
  });
  stopped(wires, 0);
  await frames(wires, opened, 2);
  const drawn = await trackDrawn(wires, opened, [-STROKE_STUDS, 60], [STROKE_STUDS, 60]);

  expect({ drawn, workers: wires.length, status: editor.snapshot().status }).toEqual({
    drawn: 6,
    workers: 2,
    status: "ready",
  });
}, 120_000);

it("carries a building with the baseplate it stands on after the layout worker was replaced", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor } = opened;
  const deck = await importedDeck(wires, editor);
  await placedAt(wires, opened, BASEPLATE, 0, 0);
  await placedAt(wires, opened, deck, 0, 0);
  const before = Array.from(editor.dump().placements.x);
  stopped(wires, 0);
  await frames(wires, opened, 2);
  await placedAt(wires, opened, BASEPLATE, 100 * STUD_LDU, 0);
  editor.undo(0);
  await frames(wires, opened, 1);
  const [plate] = editor["placed"].models();
  if (!plate) throw new Error("the baseplate wasn't placed");
  editor["select"]([{ kind: "model", model: plate }]);
  editor.moveSelectionBy(STUD_LDU, 0, 0);
  await frames(wires, opened, 2);

  expect({
    placed: before.length,
    moved: Array.from(editor.dump().placements.x, (x, k) => x - (before[k] ?? 0)),
    workers: wires.length,
  }).toEqual({ placed: 2, moved: [STUD_LDU, STUD_LDU], workers: 2 });
}, 120_000);

it("still compares the layout with an old version after the layout worker was replaced", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor } = opened;
  await placedAt(wires, opened, BASEPLATE, 0, 0);
  const contents = editor.contents();
  const stored = {
    shards: worldShards(worldPlacements(contents.world, contents.refs), contents.track),
    consists: [],
    models: [],
    sheets: [],
    notes: [],
    stations: [],
    stationRoutes: [],
    stationNextId: 0,
    newerStations: null,
    document: DEFAULT_WORLD_DOCUMENT,
    plans: NO_PLANS,
    groups: GroupTable.empty,
  };
  await pumped(wires, editor.compareWith({ version: 1, name: "One baseplate", stored }));
  stopped(wires, 0);
  await frames(wires, opened, 2);
  await placedAt(wires, opened, BASEPLATE, 100 * STUD_LDU, 0);
  await frames(wires, opened, 2);

  expect(editor.comparison).toMatchObject({ added: 1, removed: 0, moved: 0 });
}, 120_000);

it("owes no replies once the replacement layout worker answers the questions asked while it started", async () => {
  const wires: Wire[] = [];
  const { container } = await editorOn(wires);
  const link = container.get(LAYOUT_LINK);
  await settle(wires);
  const second = stopped(wires, 0);
  const fitted = link.runFrameJudge(new Float64Array(0), true);
  expect(() => link.heldBy(new Int32Array(0), 0, new Int32Array(0))).toThrow("hasn't answered yet");
  link.envelopes({
    op: "check",
    handle: 1,
    job: 2,
    parts: {
      boxes: new Float64Array(0),
      instances: new Int32Array(0),
      counts: new Int32Array(0),
      bodies: new Int32Array(0),
      poses: new Int32Array(0),
      studReachLdu: 0,
    },
    budget: 1,
    units: 1,
  });
  await new Promise((resolve) => setImmediate(resolve));
  const beforeReady = second.sent.map((request) => request.kind);
  await settle(wires);
  await fitted;

  expect({ beforeReady, workers: wires.length, owed: link.owed }).toEqual({
    beforeReady: ["start"],
    workers: 2,
    owed: 0,
  });
}, 120_000);

it("restarts a layout worker that stays silent though the page keeps asking it", async () => {
  const wires: Wire[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { editor, backend } = await holdingYard(wires);
  const [first] = wires;
  if (!first) throw new Error("no layout worker started");
  first.holdWorker = true;
  for (let second = 0; second < SILENCE_MS / 1000; second++) {
    backend.aim(RUN_FROM + second * STUD_LDU, 0);
    editor.pointerMove(0, 0);
    vi.advanceTimersByTime(1000);
  }
  vi.useRealTimers();

  expect({ workers: wires.length, terminated: first.terminated }).toEqual({
    workers: 2,
    terminated: 1,
  });
}, 120_000);

it("fills the tables though the layout worker is being replaced when asked to", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Club hall",
    roomWidthMm: 2000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Table",
    rect: { x: 0, z: 0, width: 512, depth: 256 },
    heightMm: 750,
  });
  await pumped(wires, chosen(editor, BASEPLATE));
  await frames(wires, opened, 1);
  stopped(wires, 0);
  editor.fillTables(0);
  await frames(wires, opened, 3);

  expect({ placements: editor.snapshot().placements, workers: wires.length }).toEqual({
    placements: 2,
    workers: 2,
  });
}, 120_000);

it("searches for a track closure again on the worker that replaced the one searching", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const closures = opened.container.get(LAYOUT_CLOSURES);
  const begun: KernelClosureBegin[] = [];
  const begin = closures.closureBegin.bind(closures);
  vi.spyOn(closures, "closureBegin").mockImplementation((asked) => {
    begun.push(asked);
    return begin(asked);
  });
  await trackDrawn(wires, opened, [-STROKE_STUDS, 0], [STROKE_STUDS, 0]);
  await trackDrawn(wires, opened, [STROKE_STUDS, 0], [-STROKE_STUDS, 0]);
  const [asked] = begun;
  if (!asked) throw new Error("no track closure was searched for");
  const job = begin({ ...asked, fewestPieces: asked.fewestPieces + 1 });
  const query = new Int32Array(CLEAR_QUERY_WORDS);
  const advanced = (): string => {
    try {
      return closures.closureAdvance(job, 1, query);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      return "waiting";
    }
  };
  advanced();
  await settle(wires);
  const second = stopped(wires, 0);
  await settle(wires);
  advanced();
  await settle(wires);
  const status = advanced();
  closures.closureDrop(job);
  await settle(wires);

  expect({
    status: status !== "waiting",
    workers: wires.length,
    failures: second.received.filter((reply) => reply.kind === "failed"),
  }).toEqual({ status: true, workers: 2, failures: [] });
}, 120_000);

it("gives up a placement search the replaced layout worker was running, so it is asked again", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, backend, container } = opened;
  const search = container.get(PLACEMENT_SEARCH);
  const bytes = new Uint8Array(
    await readFile(new URL(`../../../import/test-data/${PUMP_FILE}`, import.meta.url)),
  );
  await pumped(wires, editor.importModelFile({ name: PUMP_FILE, bytes }));
  while (editor.snapshot().studChecks > 0) await frames(wires, opened, 1);
  const pump = editor.snapshot().modelImport?.item ?? "";
  editor.setPlacementMode("assist");
  await placedAt(wires, opened, pump, PUMP_AT, PUMP_AT);
  await pumped(wires, chosen(editor, pump));
  backend.aim(0, PUMP_BESIDE);
  editor.pointerMove(0, 0);
  await frames(wires, opened, 1);
  const held = editor["active"];
  if (!held) throw new Error("the editor holds nothing");
  const body = editor["connectedOf"](held);
  const [first] = wires;
  if (first) first.pauseBackground = true;
  const begin = (): number => search.begin(body, editor["pick"], 0, null, placementChoice());
  let ticket = SETTLED_AT_ONCE;
  for (;;) {
    try {
      ticket = begin();
      break;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      await settle(wires);
    }
  }
  stopped(wires, 0);
  await settle(wires);

  expect({ running: ticket !== SETTLED_AT_ONCE, step: search.step(ticket, 1) }).toEqual({
    running: true,
    step: "stale",
  });
}, 120_000);

function editsIn(requests: ReadonlyArray<LayoutRequest>): number {
  let edits = 0;
  for (const request of requests) {
    if (request.kind !== "batch") continue;
    for (let at = 0; at < request.count;) {
      const asking = request.words[at] === LAYOUT_BATCH.ask;
      const head = asking ? 4 : 3;
      if (!asking) edits++;
      at += head + (request.words[at + head - 1] ?? 0);
    }
  }
  return edits;
}

it("tells a replacement layout worker only what still stands after many edits", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const link = container.get(LAYOUT_LINK);
  const deck = await importedDeck(wires, editor);
  await placedAt(wires, opened, BASEPLATE, 0, 0);
  await placedAt(wires, opened, deck, 0, 0);
  const [plate] = editor["placed"].models();
  const owner = plate ? editor["searchIds"].get(plate.id) : undefined;
  if (!plate || owner === undefined) throw new Error("the baseplate wasn't placed");
  for (let k = 0; k < REPEATED_EDITS; k++) {
    const words = link.editWords();
    words.push(owner);
    words.push(k);
    link.edit(LAYOUT_EDIT.ownerTop);
    link.roads({ op: "touch", minCellX: 0, minCellZ: 0, maxCellX: 1, maxCellZ: 1 });
  }
  await frames(wires, opened, 1);
  const before = Array.from(editor.dump().placements.x);
  const second = stopped(wires, 0);
  await frames(wires, opened, 2);
  const top = second.session?.["ownerTops"].get(owner);
  const told = editsIn(second.sent);
  editor["select"]([{ kind: "model", model: plate }]);
  editor.moveSelectionBy(STUD_LDU, 0, 0);
  await frames(wires, opened, 2);

  expect({
    top,
    few: told < REPEATED_EDITS / 4,
    moved: Array.from(editor.dump().placements.x, (x, k) => x - (before[k] ?? 0)),
  }).toEqual({ top: REPEATED_EDITS - 1, few: true, moved: [STUD_LDU, STUD_LDU] });
}, 120_000);

async function answered<T>(wires: Wire[], ask: () => T): Promise<T> {
  for (;;) {
    try {
      return ask();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      await settle(wires);
    }
  }
}

async function deckOnPlate(wires: Wire[]) {
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const search = container.get(PLACEMENT_SEARCH);
  const deck = await importedDeck(wires, editor);
  await placedAt(wires, opened, BASEPLATE, 0, 0);
  await placedAt(wires, opened, deck, 0, 0);
  const standing = editor["placed"].models()[1];
  const owner = standing ? editor["searchIds"].get(standing.id) : undefined;
  if (!standing || owner === undefined) throw new Error("the deck wasn't placed");
  const body = editor["connectedOf"](standing.placeable);
  const { x, z, yPlates, rot } = standing.handle;
  const put = (): void => search.add(owner, body, { x, z, yPlates, rot }, true);
  const held = (): number => {
    const connections = new Int32Array(1);
    search.heldBy(Int32Array.of(owner, 0), 1, connections);
    return connections[0] ?? 0;
  };
  return { search, owner, put, held };
}

function failuresIn(wires: ReadonlyArray<Wire>): unknown[] {
  return wires.flatMap((wire) => wire.received.filter((reply) => reply.kind === "failed"));
}

it("answers what holds a model placed while the layout worker is being replaced", async () => {
  const wires: Wire[] = [];
  const { search, owner, put, held } = await deckOnPlate(wires);
  const expected = await answered(wires, held);
  search.remove(owner);
  await settle(wires);
  stopped(wires, 0);
  put();
  const during = await answered(wires, held);
  const third = stopped(wires, 1);
  await settle(wires);
  const kept = third.sent.some(
    (request) =>
      request.kind === "engine" &&
      request.call.op === "heldBy" &&
      request.call.asked.some((word, k) => k % 2 === 1 && word === owner),
  );

  expect({ held: expected > 0, during, kept, failures: failuresIn(wires) }).toEqual({
    held: true,
    during: expected,
    kept: true,
    failures: [],
  });
}, 120_000);

it("answers questions about a model staged for a moment while the layout worker is being replaced", async () => {
  const wires: Wire[] = [];
  const { search, owner, put, held } = await deckOnPlate(wires);
  const expected = {
    connections: await answered(wires, () => search.connections(owner)),
    held: await answered(wires, held),
  };
  search.remove(owner);
  await settle(wires);
  stopped(wires, 0);
  const staged = (): { connections: number; held: number } => {
    put();
    try {
      const asked = [() => search.connections(owner), held].map((ask) => {
        try {
          return ask();
        } catch (error) {
          if (!isLayoutPending(error)) throw error;
          return null;
        }
      });
      const [connections, support] = asked;
      if (connections == null || support == null) throw LAYOUT_PENDING;
      return { connections, held: support };
    } finally {
      search.remove(owner);
    }
  };
  const during = await answered(wires, staged);
  await settle(wires);

  expect({
    joined: expected.connections > 0 && expected.held > 0,
    during,
    workers: wires.length,
    failures: failuresIn(wires),
  }).toEqual({ joined: true, during: expected, workers: 2, failures: [] });
}, 120_000);

it("keeps the track joins of a world opened while the layout worker is being replaced", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const link = container.get(LAYOUT_LINK);
  await trackDrawn(wires, opened, [-STROKE_STUDS, 0], [STROKE_STUDS, 0]);
  await frames(wires, opened, 3);
  const ends = editor.dump().trackEnds.length;
  const first = editor.snapshot().world?.id ?? "";
  await pumped(wires, editor.newWorld("Second"));
  await frames(wires, opened, 3);
  const second = stopped(wires, 0);
  second.holdWorker = true;
  const opening = editor.openWorld(first);
  await vi.waitFor(() => expect(editor.dump().laidTrack.length).toBe(6));
  second.holdWorker = false;
  await pumped(wires, opening);
  await frames(wires, opened, 3);

  expect({
    ends,
    reopened: editor.dump().trackEnds.length,
    owed: link.owed,
    workers: wires.length,
    failures: failuresIn(wires),
  }).toEqual({ ends: 2, reopened: 2, owed: 0, workers: 2, failures: [] });
}, 120_000);
