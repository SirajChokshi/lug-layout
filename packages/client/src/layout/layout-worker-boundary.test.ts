import { LAYOUT_BATCH, LAYOUT_EDIT, type LayoutRequest } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { IDBFactory } from "fake-indexeddb";
import type { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { PartSolids } from "../catalog/part-solids.ts";
import { PlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { declareOutsideParts } from "../import/in-thread-importer.test-support.ts";
import type { IEditor } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAYOUT_LINK, LAYOUT_MODULE, PLACEABLE_CATALOG, PLAN_SERVICE } from "../tokens.ts";
import {
  editorOn,
  holdingYard,
  hoversIn,
  settle,
  type Wire,
} from "./layout-worker-boundary.test-support.ts";

const SILENCE_MS = 16_000;
const CHECKING = "Checking where it lands";
const SET_WITH_TRACK = "omr:7936-1";
const CHECKED_WITHIN_FRAMES = 20;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function engineState(container: Container): string {
  return container.get(LAYOUT_MODULE).status.state;
}

it("restarts a failed layout worker, ends the old one, and replays the world the builder made", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  const placed = editor.snapshot().placements;
  const first = wires[0];
  if (!first) throw new Error("no layout worker started");
  first.fail("the layout worker stopped answering");
  await settle(wires);
  const second = wires[1];
  if (!second) throw new Error("the layout worker wasn't restarted");
  const replayed = second.sent.filter((request) => request.kind === "facts").length;
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const hover = editor.snapshot().hover;

  expect({
    placed,
    workers: wires.length,
    terminated: first.terminated,
    replayed: replayed > 0,
    state: engineState(container),
    status: editor.snapshot().status === "error",
    answered: hover !== null && hover.waiting === null,
  }).toEqual({
    placed: 1,
    workers: 2,
    terminated: 1,
    replayed: true,
    state: "loaded",
    status: false,
    answered: true,
  });
}, 120_000);

it("restarts a failed layout worker on a world with trains without stopping the editor", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  editor.chooseItem("omr:10133-1");
  await settle(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor["frameWork"](performance.now());
  await settle(wires);
  const trains = editor.snapshot().trains.length;
  const first = wires[0];
  if (!first) throw new Error("no layout worker started");
  first.fail("the layout worker stopped answering");
  const during: string[] = [];
  editor["frameWork"](performance.now());
  during.push(editor.snapshot().status);
  backend.aim(200, 0);
  editor.pointerMove(0, 0);
  editor["frameWork"](performance.now());
  during.push(editor.snapshot().status);
  await settle(wires);
  editor["frameWork"](performance.now());
  await settle(wires);
  const link = container.get(LAYOUT_LINK);
  backend.aim(400, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor["frameWork"](performance.now());
  await settle(wires);

  expect({
    trains: trains > 0,
    workers: wires.length,
    during: during.every((status) => status !== "error"),
    status: editor.snapshot().status === "error",
    state: engineState(container),
    owed: link["owedReplies"],
    trainsAfter: editor.snapshot().trains.length,
  }).toEqual({
    trains: true,
    workers: 2,
    during: true,
    status: false,
    state: "loaded",
    owed: 0,
    trainsAfter: trains,
  });
}, 120_000);

it("reports a layout worker whose script won't load, and ignores anything that worker says later", async () => {
  const wires: Wire[] = [];
  const { editor, container } = await editorOn(wires);
  const first = wires[0];
  if (!first) throw new Error("no layout worker started");
  first.fail("the layout worker stopped answering");
  const second = wires[1];
  if (!second) throw new Error("the layout worker wasn't restarted");
  await settle(wires);
  const restarted = engineState(container);
  first.fail("the old layout worker stopped answering");
  first.deliverToMain();
  await settle(wires);
  const kept = {
    workers: wires.length,
    state: engineState(container),
    terminated: second.terminated,
  };
  second.dropWorker = true;
  second.fail("the layout worker stopped answering");
  const third = wires[2];
  if (!third) throw new Error("the layout worker wasn't restarted again");
  third.dropWorker = true;
  third.fail("the layout worker's script didn't load");
  await settle(wires);
  const failed = editor.snapshot();
  first.fail("the old layout worker stopped answering");
  first.deliverToMain();
  second.deliverToMain();
  third.deliverToMain();
  await settle(wires);

  expect({
    restarted,
    kept,
    status: failed.status,
    error: failed.error,
    state: engineState(container),
    later: editor.snapshot().status,
    workers: wires.length,
    terminated: third.terminated,
  }).toEqual({
    restarted: "loaded",
    kept: { workers: 2, state: "loaded", terminated: 0 },
    status: "error",
    error:
      "The layout engine stopped: the layout worker's script didn't load. Reload the page to keep building.",
    state: "failed",
    later: "error",
    workers: 3,
    terminated: 1,
  });
}, 120_000);

it("leaves a busy worker alone while nothing is owed, and restarts one that stays silent while a reply is owed", async () => {
  const wires: Wire[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { editor, backend } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  vi.advanceTimersByTime(SILENCE_MS);
  const idleWorkers = wires.length;
  const first = wires[0];
  if (!first) throw new Error("no layout worker started");
  first.holdWorker = true;
  backend.aim(400, 0);
  editor.pointerMove(0, 0);
  vi.advanceTimersByTime(SILENCE_MS);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await settle(wires);

  expect({
    idleWorkers,
    silentWorkers: wires.length,
    terminated: first.terminated,
    status: editor.snapshot().status === "error",
  }).toEqual({ idleWorkers: 1, silentWorkers: 2, terminated: 1, status: false });
}, 120_000);

it("finishes checking a set that has its own track, so a move and an undo after placing it go through", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  for (const wire of wires) wire.quiet = true;
  const picked = { done: false };
  void chosen(editor, SET_WITH_TRACK).then(() => {
    picked.done = true;
  });
  while (!picked.done) await settle(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  const checked = async (): Promise<number> => {
    let frames = 0;
    while (editor.layoutWaiting() && frames < CHECKED_WITHIN_FRAMES) {
      await settle(wires);
      frames++;
    }
    return frames;
  };
  const placed = (await checked()) < CHECKED_WITHIN_FRAMES;
  editor.chooseItem(null);
  editor.selectAll();
  editor.moveSelectionBy(STUD_LDU, 0, 1000);
  const moved = (await checked()) < CHECKED_WITHIN_FRAMES;
  const away = Array.from(editor.dump().placements.x);
  editor.undo(2000);
  const undone = (await checked()) < CHECKED_WITHIN_FRAMES;

  expect({ placed, moved, undone, away, back: Array.from(editor.dump().placements.x) }).toEqual({
    placed: true,
    moved: true,
    undone: true,
    away: [STUD_LDU],
    back: [0],
  });
}, 120_000);

it("shows Checking where it lands after the held model moves to another cell, until the worker answers", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const settled = editor.snapshot().hover?.waiting ?? null;
  const current = wires[0];
  if (!current) throw new Error("no layout worker started");
  current.holdMain = true;
  backend.aim(200, 120);
  editor.pointerMove(0, 0);
  current.deliverToWorker();
  const immediately = editor.snapshot().hover?.waiting ?? null;
  await new Promise((resolve) => setTimeout(resolve, 200));
  const moving = editor.snapshot().hover?.waiting ?? null;
  current.holdMain = false;
  await settle(wires);
  const landed = editor.snapshot().hover?.waiting ?? null;

  expect({ settled, immediately, moving, landed }).toEqual({
    settled: null,
    immediately: null,
    moving: CHECKING,
    landed: null,
  });
}, 120_000);

it("sends one hover request for each lattice move, from the pointer handler", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const current = wires[0];
  if (!current) throw new Error("no layout worker started");
  const counts: number[] = [];
  for (const [x, z] of [
    [100, 0],
    [200, 40],
    [300, 80],
    [400, 120],
  ] as const) {
    const from = current.sent.length;
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const posted = hoversIn(current.sent.slice(from));
    await settle(wires);
    counts.push(posted + 10 * (hoversIn(current.sent.slice(from)) - posted));
  }

  expect(counts).toEqual([1, 1, 1, 1]);
}, 120_000);

it("drops a click queued before another world opens, so it never lands in the new world", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const current = wires[0];
  if (!current) throw new Error("no layout worker started");
  current.holdHovers = true;
  backend.aim(300, 200);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const queued = editor.snapshot().queuedPlacement !== null;
  const opening = editor.newWorld("Fresh");
  const opened = { done: false };
  void opening.then(() => {
    opened.done = true;
  });
  while (!opened.done) await settle(wires);
  current.holdHovers = false;
  await settle(wires);

  expect({ queued, opened: await opening, placements: editor.snapshot().placements }).toEqual({
    queued: true,
    opened: true,
    placements: 0,
  });
}, 120_000);

it("undoes a click that was still waiting on the worker, and keeps the placement made before it", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  const before = Array.from(editor.dump().placements.x);
  const current = wires[0];
  if (!current) throw new Error("no layout worker started");
  current.holdHovers = true;
  backend.aim(1280, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const queued = editor.snapshot().queuedPlacement !== null;
  editor.undo(0);
  current.holdHovers = false;
  await settle(wires);

  const after = Array.from(editor.dump().placements.x);
  editor.redo(0);
  await settle(wires);
  expect({
    before,
    queued,
    after,
    redone: Array.from(editor.dump().placements.x),
    queuedAfter: editor.snapshot().queuedPlacement,
  }).toEqual({
    before: [0],
    queued: true,
    after: [0],
    redone: [0, 1280],
    queuedAfter: null,
  });
}, 120_000);

function revived(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const tagged = value as Readonly<Record<string, number[] | undefined>>;
  const f64 = tagged["__f64"];
  const u32 = tagged["__u32"];
  const i32 = tagged["__i32"];
  const f32 = tagged["__f32"];
  if (f64) return Float64Array.from(f64);
  if (u32) return Uint32Array.from(u32);
  if (i32) return Int32Array.from(i32);
  if (f32) return Float32Array.from(f32);
  return value;
}

type EnvelopeRequest = Extract<LayoutRequest, { kind: "envelopes" }>;

async function envelopeRequests(): Promise<EnvelopeRequest[]> {
  const text = await readFile(
    new URL("./envelope-requests.test-support.json", import.meta.url),
    "utf8",
  );
  return JSON.parse(text, revived) as EnvelopeRequest[];
}

async function envelopeEditor() {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const current = wires[0];
  if (!current?.session) throw new Error("no layout session");
  const requests = await envelopeRequests();
  const session = current.session;
  for (const request of requests.slice(0, 2)) session.handle(request);
  const check = requests[2];
  if (!check || check.call.op !== "check") throw new Error("the envelope fixture has no check");
  return { ...opened, wires, session, current, check };
}

it("leaves a clearance outline for background slices instead of answering it inside the request", async () => {
  const { session, current, check } = await envelopeEditor();
  const replies = current.received;
  replies.length = 0;
  current.pauseBackground = true;
  session.handle({
    kind: "envelopes",
    call: { op: "outline", handle: check.call.handle, job: 700, stepLdu: 4, pairs: 1 },
  });
  const before = replies.filter((reply) => reply.kind === "outline").length;
  for (let k = 0; k < 100 && session.busy; k++) session.drive(performance.now() + 1000);
  const after = replies.filter((reply) => reply.kind === "outline").length;

  expect({ before, after }).toEqual({ before: 0, after: 1 });
}, 120_000);

it("cancels a clearance check still owed when another check arrives on the same envelope", async () => {
  const { session, current, check } = await envelopeEditor();
  const replies = current.received;
  replies.length = 0;
  current.pauseBackground = true;
  session.handle(check);
  const again = check.call;
  if (again.op !== "check") throw new Error("the envelope fixture has no check");
  session.handle({ kind: "envelopes", call: { ...again, job: 9999 } });
  for (let k = 0; k < 1000 && session.busy; k++) session.drive(performance.now() + 4);
  current.holdMain = false;
  const verdicts = replies.flatMap((reply) =>
    reply.kind === "clearance" ? [reply.verdict.kind] : [],
  );

  expect(verdicts[0]).toBe("cancelled");
  expect(verdicts.length).toBe(2);
  expect(verdicts[1]).not.toBe("cancelled");
}, 120_000);

it("moves hover traffic across the worker boundary as transferred buffers", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const current = wires[0];
  if (!current) throw new Error("no layout worker started");
  const from = current.sent.length;
  backend.aim(160, 80);
  editor.pointerMove(0, 0);
  await settle(wires);
  const batches = current.sent
    .slice(from)
    .map((request, k) => ({ request, transfer: current.transferred[from + k] ?? 0 }))
    .filter(({ request }) => request.kind === "batch");
  const recycled = current.sent.slice(from).filter((request) => request.kind === "recycle");

  expect({
    batches: batches.length > 0,
    transferred: batches.every(({ transfer }) => transfer === 1),
    recycled: recycled.length > 0,
    state: container.get(LAYOUT_LINK)["current"].state,
  }).toEqual({ batches: true, transferred: true, recycled: true, state: "loaded" });
}, 120_000);

const MILS_FIXTURES = new URL("../../../test-fixtures/mils/", import.meta.url);
const PINNED_MODULE = "mils-module-528882929.mpd";
const HOLED_PARTNER = "mils-partner-528882929.mpd";
const PARTNER_FLUSH_Z = -640;
const SEAM_MATE = { x: STUD_LDU, z: PARTNER_FLUSH_Z, yPlates: 0, rot: 0 };
const SEAM_MATE_JOINTS = 2;
const MILS_STRAIGHT = "my-mils-straight.ldr";
const UNPINNED_STRAIGHT = "my-mils-unpinned.ldr";
const MILS_DECK_PLATE = "ldraw:91405";
const PIN_LINE = /2780\.dat\s*$/u;
const MODULE_LDU = 32 * STUD_LDU;
const PIN_HOLES = 6;
const SETTLE_ROUNDS = 400;
const PIN_SETTLE_MS = 30_000;

async function pumped<T>(wires: Wire[], pending: Promise<T>): Promise<T> {
  const done = { value: false };
  const finish = () => {
    done.value = true;
  };
  void pending.then(finish, finish);
  while (!done.value) await settle(wires);
  return pending;
}

async function importedOn(
  wires: Wire[],
  editor: IEditor,
  name: string,
  bytes: Uint8Array,
): Promise<string> {
  expect(await pumped(wires, editor.importModelFile({ name, bytes }))).toBe(true);
  for (let k = 0; k < SETTLE_ROUNDS && editor.snapshot().studChecks > 0; k++) await settle(wires);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

function milsFixture(name: string): Promise<Uint8Array> {
  return readFile(new URL(name, MILS_FIXTURES)).then((bytes) => new Uint8Array(bytes));
}

async function settledHover(wires: Wire[], editor: IEditor) {
  const deadline = performance.now() + PIN_SETTLE_MS;
  while (performance.now() < deadline) {
    await settle(wires);
    const placement = editor.snapshot().hover?.placement;
    if (placement?.settled && !placement.bridges.some((bridge) => bridge.waiting)) return placement;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return editor.snapshot().hover?.placement;
}

async function heldInAssistBeside(
  wires: Wire[],
  opened: Awaited<ReturnType<typeof editorOn>>,
  placed: string,
  held: string,
  x: number,
  z: number,
) {
  const { editor, backend } = opened;
  await pumped(wires, chosen(editor, placed));
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settledHover(wires, editor);
  editor.click(0, 0, 0);
  for (let k = 0; k < SETTLE_ROUNDS && editor.snapshot().placements === 0; k++) {
    await settle(wires);
  }
  editor.setPlacementMode("assist");
  await pumped(wires, chosen(editor, held));
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  const placement = await settledHover(wires, editor);
  return { placed: editor.snapshot().placements, placement };
}

it("snaps a held generated MILS partner onto its pinned module's seam mate through the layout worker, as the search on the main thread does", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const pinned = await importedOn(
    wires,
    opened.editor,
    PINNED_MODULE,
    await milsFixture(PINNED_MODULE),
  );
  const partner = await importedOn(
    wires,
    opened.editor,
    HOLED_PARTNER,
    await milsFixture(HOLED_PARTNER),
  );
  const { placed, placement } = await heldInAssistBeside(
    wires,
    opened,
    pinned,
    partner,
    3 * STUD_LDU,
    PARTNER_FLUSH_Z,
  );

  expect({
    placed,
    pose: placement?.pose,
    accepted: placement?.accepted,
    joints: placement?.joints,
  }).toEqual({ placed: 1, pose: SEAM_MATE, accepted: true, joints: SEAM_MATE_JOINTS });
}, 240_000);

it("snaps a held MILS straight without its pins flush beside a placed copy through the layout worker, and once the pins load offers the ones its click adds", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const straight = new TextDecoder().decode(await milsFixture(MILS_STRAIGHT));
  const unpinned = straight
    .split("\n")
    .filter((line) => !PIN_LINE.test(line))
    .join("\n");
  const item = await importedOn(
    wires,
    opened.editor,
    declareOutsideParts(UNPINNED_STRAIGHT, [MILS_DECK_PLATE]),
    new TextEncoder().encode(unpinned),
  );
  const { placed, placement } = await heldInAssistBeside(
    wires,
    opened,
    item,
    item,
    MODULE_LDU + 2 * STUD_LDU,
    0,
  );

  expect({
    placed,
    pose: placement?.pose,
    accepted: placement?.accepted,
    bridges: placement?.bridges.map((bridge) => ({
      pinned: bridge.pin !== null,
      holes: bridge.holes,
      waiting: bridge.waiting,
    })),
  }).toEqual({
    placed: 1,
    pose: { x: MODULE_LDU, z: 0, yPlates: 0, rot: 0 },
    accepted: true,
    bridges: [{ pinned: true, holes: PIN_HOLES, waiting: false }],
  });
}, 240_000);

const LONG_HOLED_EDGES = "my-long-holed-edges.ldr";
const EDGE_BRICKS_Z = Array.from({ length: 8 }, (_, k) => k * 80 - 280);
const EDGE_ROWS_Y = [-24, -48, -72];
const HOLES_A_BRICK = 3;

it("settles where a held module lands beside a placed copy, and the pins its click adds, though each of the 72 Technic holes where they meet asks the layout worker about its pin", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const item = await importedOn(
    wires,
    opened.editor,
    LONG_HOLED_EDGES,
    new TextEncoder().encode(
      [
        "0 My module with three rows of Technic holes along two edges",
        `0 Name: ${LONG_HOLED_EDGES}`,
        "0 Author: Brick Railroad tests",
        "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
        ...[-310, 310].flatMap((x) =>
          EDGE_ROWS_Y.flatMap((y) =>
            EDGE_BRICKS_Z.map((z) => `1 0 ${x} ${y} ${z} 0 0 1 0 1 0 -1 0 0 3701.dat`),
          ),
        ),
        "",
      ].join("\n"),
    ),
  );
  const { placed, placement } = await heldInAssistBeside(
    wires,
    opened,
    item,
    item,
    MODULE_LDU + 2 * STUD_LDU,
    0,
  );

  expect({
    placed,
    settled: placement?.settled,
    pose: placement?.pose,
    bridges: placement?.bridges.map((bridge) => ({
      pinned: bridge.pin !== null,
      holes: bridge.holes,
      waiting: bridge.waiting,
    })),
  }).toEqual({
    placed: 1,
    settled: true,
    pose: { x: MODULE_LDU, z: 0, yPlates: 0, rot: 0 },
    bridges: [
      {
        pinned: true,
        holes: EDGE_ROWS_Y.length * EDGE_BRICKS_Z.length * HOLES_A_BRICK,
        waiting: false,
      },
    ],
  });
}, 240_000);
function builtAndLaid(requests: ReadonlyArray<LayoutRequest>): string[] {
  const steps: string[] = [];
  for (const request of requests) {
    if (request.kind === "engine" && request.call.op === "modelBuild") steps.push("build");
    if (request.kind !== "batch") continue;
    const words = request.words;
    for (let at = 0; at < request.count;) {
      const asking = words[at] === LAYOUT_BATCH.ask;
      const head = asking ? 4 : 3;
      if (!asking && words[at + 1] === LAYOUT_EDIT.insertFixed) steps.push("lay");
      at += head + (words[at + head - 1] ?? 0);
    }
  }
  return steps;
}

it("lays a whole run of track in the layout worker after one round of questions, and every answer brings only its own words", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  await settle(wires);
  const worker = wires[0];
  if (!worker) throw new Error("no layout worker started");
  worker.sent.length = 0;
  worker.received.length = 0;
  backend.aim(-800, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  const pieces = editor["trackWorld"].pieceCount;
  const steps = builtAndLaid(worker.sent);
  const answers = worker.received.filter((reply) => reply.kind === "answer");

  expect(pieces).toBeGreaterThan(4);
  expect(steps).toEqual([
    ...Array.from({ length: pieces }, () => "build"),
    ...Array.from({ length: pieces }, () => "lay"),
  ]);
  expect(answers.length).toBeGreaterThan(0);
  expect(
    answers.filter(
      ({ args, argCount, answer, answerCount }) =>
        args.length !== argCount || answer.length !== answerCount,
    ),
  ).toEqual([]);
}, 120_000);

const USER_FILES = new URL("../../../test-fixtures/user-files/", import.meta.url);
const LAMP_SEAT = { x: 0, z: 0, yPlates: 1, rot: 0 };
const SQUARE_SOCKET = [
  ["[secs=R 6 4]", "[secs=S 6 4]"],
  [
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud4.dat",
    [
      "1 16 6.25 0 0 0.25 0 0 0 -4 0 0 0 6.5 box5.dat",
      "1 16 -6.25 0 0 0.25 0 0 0 -4 0 0 0 6.5 box5.dat",
      "1 16 0 0 6.25 6 0 0 0 -4 0 0 0 0.25 box5.dat",
      "1 16 0 0 -6.25 6 0 0 0 -4 0 0 0 0.25 box5.dat",
    ].join("\n"),
  ],
] as const;

function squared(text: string): string {
  return SQUARE_SOCKET.reduce((edited, [round, square]) => edited.replace(round, square), text);
}

async function userFileOn(
  wires: Wire[],
  editor: IEditor,
  name: string,
  edited: (text: string) => string = (text) => text,
): Promise<string> {
  const text = await readFile(new URL(name, USER_FILES), "utf8");
  return importedOn(wires, editor, name, new TextEncoder().encode(edited(text)));
}

function catalogOf(container: Container): PlaceableCatalog {
  const catalog = container.get(PLACEABLE_CATALOG);
  if (!(catalog instanceof PlaceableCatalog)) throw new Error("the catalog is another class");
  return catalog;
}

function shapesSupplied(wires: Wire[]): number {
  return wires
    .flatMap((wire) => wire.sent)
    .filter((request) => request.kind === "engine" && request.call.op === "slantedParts").length;
}

async function suppliedHover(wires: Wire[], editor: IEditor, supplied: number) {
  for (let k = 0; k < SETTLE_ROUNDS && shapesSupplied(wires) < supplied; k++) await settle(wires);
  return settledHover(wires, editor);
}

it("seats a user's own lamp between the prongs around the stud it joins once the worker has both shapes, and refuses a wider lamp that would cut those prongs", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, backend } = opened;
  const socket = await userFileOn(wires, editor, "my-lamp-socket.mpd");
  const lamp = await userFileOn(wires, editor, "my-lamp.mpd");
  const wideLamp = await userFileOn(wires, editor, "my-wide-lamp.mpd");
  await heldInAssistBeside(wires, opened, socket, lamp, 0, 0);
  const seated = await suppliedHover(wires, editor, 2);
  await pumped(wires, chosen(editor, wideLamp));
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const refused = await suppliedHover(wires, editor, 3);

  expect({
    supplied: shapesSupplied(wires),
    seated: { pose: seated?.pose, accepted: seated?.accepted, joints: seated?.joints },
    refused: { accepted: refused?.accepted, joints: refused?.joints },
  }).toEqual({
    supplied: 3,
    seated: { pose: LAMP_SEAT, accepted: true, joints: 1 },
    refused: { accepted: false, joints: 0 },
  });
}, 240_000);

it("seats a user's own lamp with a square socket between its prongs in a world that already holds a hitch turned off the lattice", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, backend } = opened;
  declareOutsideParts("my-angled-ball-hitch.ldr", ["ldraw:14417"]);
  const hitch = await userFileOn(wires, editor, "my-angled-ball-hitch.ldr");
  const socket = await userFileOn(wires, editor, "my-lamp-socket.mpd");
  const lamp = await userFileOn(wires, editor, "my-lamp.mpd", squared);
  await pumped(wires, chosen(editor, hitch));
  backend.aim(20 * STUD_LDU, 0);
  editor.pointerMove(0, 0);
  await settledHover(wires, editor);
  editor.click(0, 0, 0);
  await settle(wires);
  const before = shapesSupplied(wires);
  await heldInAssistBeside(wires, opened, socket, lamp, 0, 0);
  const seated = await suppliedHover(wires, editor, before + 2);

  expect({
    placed: editor.snapshot().placements,
    pose: seated?.pose,
    accepted: seated?.accepted,
    joints: seated?.joints,
  }).toEqual({ placed: 2, pose: LAMP_SEAT, accepted: true, joints: 1 });
}, 240_000);

it("seats a user's own lamp once a shape that didn't download arrives", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const socket = await userFileOn(wires, editor, "my-lamp-socket.mpd");
  const lamp = await userFileOn(wires, editor, "my-lamp.mpd");
  const catalog = catalogOf(container);
  const missing = vi.spyOn(catalog.partSolids(), "readiness").mockReturnValue("missing");
  const { placement } = await heldInAssistBeside(wires, opened, socket, lamp, 0, 0);
  missing.mockRestore();
  catalog["notify"]();
  const seated = await suppliedHover(wires, editor, 2);

  expect({
    missing: placement?.accepted,
    arrived: { pose: seated?.pose, accepted: seated?.accepted, joints: seated?.joints },
  }).toEqual({
    missing: false,
    arrived: { pose: LAMP_SEAT, accepted: true, joints: 1 },
  });
}, 240_000);

it("lets a user's own lamp dragged onto its socket stand there once a shape that didn't download arrives, though the pointer left the canvas", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, backend, container } = opened;
  const socket = await userFileOn(wires, editor, "my-lamp-socket.mpd");
  const lamp = await userFileOn(wires, editor, "my-lamp.mpd");
  const catalog = catalogOf(container);
  const missing = vi.spyOn(catalog.partSolids(), "readiness").mockReturnValue("missing");
  await heldInAssistBeside(wires, opened, socket, lamp, 10 * STUD_LDU, 0);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  backend.aim(9.5 * STUD_LDU, -STUD_LDU / 2);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.selectDragStart(0, 0, false);
  await settle(wires);
  editor.pointerLeave();
  backend.aim(-STUD_LDU / 2, -STUD_LDU / 2);
  editor.selectDragMove(0, 0);
  const dragged = async () => {
    await settle(wires);
    const { gesture } = editor.snapshot();
    if (gesture?.kind !== "move") throw new Error("nothing is dragged");
    return { dx: gesture.dx, refused: gesture.refusal !== null };
  };
  const withoutShapes = await dragged();
  missing.mockRestore();
  catalog["notify"]();
  await vi.waitFor(() => expect(shapesSupplied(wires)).toBe(2));

  expect({ withoutShapes, withShapes: await dragged() }).toEqual({
    withoutShapes: { dx: -10 * STUD_LDU, refused: true },
    withShapes: { dx: -10 * STUD_LDU, refused: false },
  });
}, 240_000);

it("drops the overlap a reopened world finds between a user's own lamp and its prongs once both shapes arrive", async () => {
  const indexedDb = new IDBFactory();
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true, indexedDb);
  const { editor } = opened;
  const socket = await userFileOn(wires, editor, "my-lamp-socket.mpd");
  const lamp = await userFileOn(wires, editor, "my-lamp.mpd");
  await heldInAssistBeside(wires, opened, socket, lamp, 0, 0);
  await suppliedHover(wires, editor, 2);
  editor.click(0, 0, 0);
  await vi.waitFor(async () => {
    await settle(wires);
    expect(editor.snapshot()).toMatchObject({ placements: 2, unsavedEdits: false });
  });
  editor.dispose();

  const missing = vi.spyOn(PartSolids.prototype, "readiness").mockReturnValue("missing");
  const again: Wire[] = [];
  const reopened = await editorOn(again, true, indexedDb);
  const catalog = catalogOf(reopened.container);
  const plans = reopened.container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  const overlaps = async (count: number) => {
    await vi.waitFor(async () => {
      await settle(again);
      expect(plans.unmeasuredCount(planId)).toBe(0);
      expect(plans.issues(planId).filter(({ rule }) => rule === "overlap")).toHaveLength(count);
    });
    return count;
  };
  const withoutShapes = await overlaps(2);
  missing.mockRestore();
  catalog["notify"]();

  expect({
    placements: reopened.editor.snapshot().placements,
    withoutShapes,
    withShapes: await overlaps(0),
  }).toEqual({ placements: 2, withoutShapes: 2, withShapes: 0 });
}, 240_000);
