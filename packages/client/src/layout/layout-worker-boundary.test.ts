import { LAYOUT_BATCH, LAYOUT_EDIT, type LayoutRequest } from "@brr/domain";
import { STUD_LDU, ZETA16_ORDER } from "@brr/math";
import type { ISceneBackend } from "@brr/render";
import { IDBFactory } from "fake-indexeddb";
import type { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { PartSolids } from "../catalog/part-solids.ts";
import { PlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { declareOutsideParts } from "../import/in-thread-importer.test-support.ts";
import type { IEditor, TrainClearanceView } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import {
  LAYOUT_LINK,
  LAYOUT_MODULE,
  OUTCOMES,
  PLACEABLE_CATALOG,
  PLAN_SERVICE,
} from "../tokens.ts";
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
  await pumped(wires, chosen(editor, "omr:10133-1"));
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  await vi.waitFor(
    async () => {
      await settle(wires);
      expect(editor.snapshot().trains).toHaveLength(1);
    },
    { timeout: 30_000 },
  );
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
  while (editor.snapshot().queuedPlacement !== null) await settle(wires);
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

it("undoes a click that was still waiting on the worker after it lands, keeps the placement made before it, and redoes the clicked placement", async () => {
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

async function heldBody(
  { editor, backend }: Awaited<ReturnType<typeof editorOn>>,
  wires: Wire[],
): Promise<number> {
  const brick = new TextEncoder().encode("0 my brick\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n");
  const item = await importedOn(wires, editor, "my-brick.ldr", brick);
  await pumped(wires, chosen(editor, item));
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settledHover(wires, editor);
  const [held] = wires.flatMap(({ sent }) =>
    sent.flatMap((request) => (request.kind === "facts" ? request.facts.bodies : [])),
  );
  if (!held) throw new Error("the held brick has no body");
  return held.body;
}

async function envelopeEditor() {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const body = await heldBody(opened, wires);
  const current = wires[0];
  if (!current?.session) throw new Error("no layout session");
  const requests = await envelopeRequests();
  const session = current.session;
  for (const request of requests.slice(0, 2)) session.handle(request);
  const recorded = requests[2]?.call;
  if (recorded?.op !== "check") throw new Error("the envelope fixture has no check");
  const parts = { ...recorded.parts, bodies: Int32Array.of(body) };
  const check: EnvelopeRequest = { kind: "envelopes", call: { ...recorded, parts } };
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

it("answers clearance checks sent together as it answers each one alone", async () => {
  const { session, current, check } = await envelopeEditor();
  const call = check.call;
  if (call.op !== "check") throw new Error("the envelope fixture has no check");
  const replies = current.received;
  replies.length = 0;
  current.pauseBackground = true;
  const settleAll = () => {
    for (let k = 0; k < 1000 && session.busy; k++) session.drive(performance.now() + 4);
  };
  const near = call.parts;
  const far = {
    ...near,
    boxes: near.boxes.map((value, i) => (i % 3 === 0 ? value + 100_000 : value)),
    poses: near.poses.map((value, i) => (i === 0 ? value + 100_000 : value)),
  };
  session.handle({ kind: "envelopes", call: { ...call, job: 8001, parts: near } });
  settleAll();
  session.handle({ kind: "envelopes", call: { ...call, job: 8002, parts: far } });
  settleAll();
  const both = {
    ...near,
    boxes: Float64Array.of(...near.boxes, ...far.boxes),
    instances: Int32Array.of(...near.instances, ...far.instances),
    counts: Int32Array.of(...near.counts, ...far.counts),
    bodies: Int32Array.of(...near.bodies, ...far.bodies),
    poses: Int32Array.of(...near.poses, ...far.poses),
  };
  session.handle({ kind: "envelopes", call: { ...call, job: 8003, parts: both, each: true } });
  settleAll();
  current.holdMain = false;
  const answers = replies.flatMap((reply) => (reply.kind === "clearance" ? [reply] : []));
  const alone = answers.filter((reply) => reply.job !== 8003).map((reply) => reply.verdict);
  const together = answers.flatMap((reply) => (reply.job === 8003 ? (reply.verdicts ?? []) : []));
  expect({ together, finished: answers.at(-1)?.more ?? false }).toEqual({
    together: alone,
    finished: false,
  });
}, 120_000);

const STRAIGHT = trackToolId("ldraw:74746");
const CABOOSE = "omr:10014-1";
const SIDING_Z = 32 * STUD_LDU;
const LONELY_TRACK_Z = 64 * STUD_LDU;

function gantryFile(name: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}`,
      `0 Name: ${name}`,
      "0 Author: A Builder",
      ...[0, 1, 2, 3].map((k) => `1 4 0 ${-24 * k} 0 1 0 0 0 1 0 0 0 1 3005.dat`),
      "1 4 0 -80 -70 0 0 -1 0 1 0 1 0 0 3460.dat",
      "",
    ].join("\n"),
  );
}

async function gantriesBesideTwoTracks() {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const layTrack = (z: number) => {
    editor.chooseItem(STRAIGHT);
    backend.aim(-40 * STUD_LDU, z);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    for (let step = 1; step <= 8; step++) {
      backend.aim((-40 + 10 * step) * STUD_LDU, z);
      editor.dragMove(0, 0);
    }
    editor.dragEnd(0, 0, 0);
    editor.chooseItem(null);
  };
  const place = async (item: string, x: number, z: number) => {
    await pumped(wires, chosen(editor, item));
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
    editor.chooseItem(null);
  };
  const frame = async () => {
    editor["frameWork"](performance.now());
    await settle(wires);
  };
  const checked = async () => {
    for (let turn = 0; turn < 400; turn++) {
      await frame();
      const session = wires.at(-1)?.session;
      if (!session) throw new Error("no layout session");
      for (let k = 0; k < 1000 && session.busy; k++) session.drive(performance.now() + 4);
      const { state, checking } = editor.snapshot().trainClearance;
      if (state === "ready" && !checking) break;
    }
    return editor.snapshot().trainClearance;
  };
  layTrack(0);
  layTrack(SIDING_Z);
  await settle(wires);
  await place(CABOOSE, -24 * STUD_LDU, 0);
  for (const [name, z] of [
    ["my-gantry.ldr", 0],
    ["my-siding-gantry.ldr", SIDING_Z],
    ["my-far-gantry.ldr", -40 * STUD_LDU],
  ] as const) {
    const item = await importedOn(wires, editor, name, gantryFile(name));
    await place(item, 8 * STUD_LDU, z - 9 * STUD_LDU);
  }
  const moveTrainToSiding = async () => {
    editor.selectPlacements([]);
    backend.aim(-24 * STUD_LDU, 0);
    editor.click(0, 0, 0);
    editor.selectDragStart(0, 0, false);
    backend.aim(-24 * STUD_LDU, SIDING_Z);
    editor.selectDragMove(0, 0);
    editor.selectDragEnd(0, 0, 0);
    await settle(wires);
    editor.selectPlacements([]);
  };
  const askedAgain = async () => {
    const before = checksSent(wires.at(-1));
    editor["clearance"].dispose();
    editor["clearance"]["seenTrains"] = -1;
    const { blocked } = await checked();
    return { asked: checksSent(wires.at(-1)) - before, blocked };
  };
  return {
    editor,
    container,
    wires,
    frame,
    checked,
    askedAgain,
    layTrack,
    moveTrainToSiding,
    first: await checked(),
  };
}

function blockedModels(clearance: TrainClearanceView): ReadonlyArray<string> {
  return clearance.blocked.map(({ model }) => model);
}

function checksSent(wire: Wire | undefined): number {
  return (wire?.sent ?? []).reduce(
    (asked, request) =>
      request.kind === "envelopes" && request.call.op === "check"
        ? asked + request.call.parts.counts.length
        : asked,
    0,
  );
}

it("checks the gantry on the line a train is moved to while the answers from before the last track change are still being compared", async () => {
  const yard = await gantriesBesideTwoTracks();
  const worker = yard.wires[0];
  if (!worker) throw new Error("no layout worker started");
  const before = checksSent(worker);
  worker.noSpareTime = true;
  yard.layTrack(LONELY_TRACK_Z);
  await yard.frame();
  const comparing = yard.editor.snapshot().trainClearance.state;
  await yard.moveTrainToSiding();
  await yard.frame();
  const stillComparing = yard.editor.snapshot().trainClearance.state;
  worker.noSpareTime = false;
  const moved = await yard.checked();
  const asked = checksSent(worker) - before;
  const full = await yard.askedAgain();

  expect({
    comparing,
    stillComparing,
    asked,
    owed: yard.container.get(LAYOUT_LINK)["owedReplies"],
  }).toEqual({ comparing: "building", stillComparing: "building", asked: 2, owed: 0 });
  expect(blockedModels(yard.first)).toEqual(["my-gantry.ldr"]);
  expect(blockedModels(moved)).toEqual(["my-siding-gantry.ldr"]);
  expect(full).toEqual({ asked: 3, blocked: moved.blocked });
}, 180_000);

it("checks every model again when the layout worker fails while it is comparing answers from before a track change", async () => {
  const yard = await gantriesBesideTwoTracks();
  const worker = yard.wires[0];
  if (!worker) throw new Error("no layout worker started");
  worker.noSpareTime = true;
  yard.layTrack(LONELY_TRACK_Z);
  await yard.frame();
  const comparing = yard.editor.snapshot().trainClearance.state;
  worker.fail("the layout worker stopped answering");
  await settle(yard.wires);
  const restarted = await yard.checked();
  const asked = checksSent(yard.wires[1]);
  const full = await yard.askedAgain();

  expect({
    comparing,
    workers: yard.wires.length,
    asked,
    state: engineState(yard.container),
    owed: yard.container.get(LAYOUT_LINK)["owedReplies"],
  }).toEqual({ comparing: "building", workers: 2, asked: 3, state: "loaded", owed: 0 });
  expect(restarted).toMatchObject({ state: "ready", checking: false });
  expect(blockedModels(restarted)).toEqual(["my-gantry.ldr"]);
  expect(full).toEqual({ asked: 3, blocked: restarted.blocked });
}, 180_000);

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

function drawnGhost(scene: ISceneBackend): () => { x: number; z: number } | null {
  let held: unknown = null;
  let drawn: { x: number; z: number } | null = null;
  vi.spyOn(scene, "setGhost").mockImplementation((ghost) => {
    if (ghost === held) return;
    held = ghost;
    drawn = null;
  });
  vi.spyOn(scene, "placeGhost").mockImplementation((x, _yLdu, z) => {
    if (held !== null) drawn = { x, z };
  });
  return () => drawn;
}

it.each([
  { what: "a set", item: "omr:10185-1" },
  { what: "a user's own module", item: PINNED_MODULE },
])(
  "draws $what where the pointer rests when it is first picked and when it is picked again",
  async ({ item }) => {
    const wires: Wire[] = [];
    const custom = item === PINNED_MODULE;
    const { editor, backend } = await editorOn(wires, custom);
    const picked = custom ? await importedOn(wires, editor, item, await milsFixture(item)) : item;
    editor.chooseItem(null);
    const drawn = drawnGhost(backend);
    backend.aim(200, 120);
    editor.pointerMove(0, 0);
    const pick = async () => {
      await pumped(wires, chosen(editor, picked));
      await settle(wires);
      return drawn();
    };
    const resting = { x: expect.closeTo(200), z: expect.closeTo(120) };

    expect({ first: await pick(), again: await pick() }).toEqual({
      first: resting,
      again: resting,
    });
  },
  120_000,
);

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

function fileSection(name: string, ...body: ReadonlyArray<string>): ReadonlyArray<string> {
  return [
    `0 FILE ${name}`,
    `0 ${name}, by a user`,
    `0 Name: ${name}`,
    "0 Author: lug-layout test",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...body,
    "0 NOFILE",
  ];
}

it("warns that a user's own two straights would stand across a table seam or overhang the tables while the pointer rests there, and of nothing else while the layout worker answers", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 2560 });
  await settle(wires);
  plans.drawTable({ minX: 1280, minZ: 0, maxX: 2560, maxZ: 2560 });
  await settle(wires);
  const file = [
    ...fileSection(
      "my-pair.mpd",
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat",
    ),
    ...fileSection(
      "my-straight.dat",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2865a.dat",
      "1 494 0 0 -50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
      "1 494 0 0 50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
    ),
    "",
  ].join("\n");
  const item = await importedOn(wires, editor, "my-pair.mpd", new TextEncoder().encode(file));
  await pumped(wires, chosen(editor, item));
  const plansAt = async (x: number) => {
    const kinds = new Set<string>();
    const watch = () => editor.snapshot().hover?.plan.forEach(({ kind }) => kinds.add(kind));
    backend.aim(x, 1280);
    editor.pointerMove(0, 0);
    const unwatch = editor.subscribe(watch);
    await settledHover(wires, editor);
    await settle(wires);
    unwatch();
    return { settled: editor.snapshot().hover?.plan, seen: [...kinds] };
  };

  expect({
    seamOnTheJoint: await plansAt(1280),
    oneStraightOffTheTables: await plansAt(2600),
    seamUnderAStraight: await plansAt(1120),
  }).toEqual({
    seamOnTheJoint: { settled: [], seen: [] },
    oneStraightOffTheTables: { settled: [{ kind: "trackOverhang" }], seen: ["trackOverhang"] },
    seamUnderAStraight: { settled: [{ kind: "seam" }], seen: ["seam"] },
  });
}, 120_000);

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

it("says a loop closed once the layout worker has answered, for the edit that closed it and no other", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const outcomes = container.get(OUTCOMES);
  const said = async () => {
    await settle(wires);
    return outcomes.latest()?.text.headline;
  };
  const lay = async (from: readonly [number, number], to: readonly [number, number]) => {
    backend.aim(...from);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.dragStart(0, 0);
    for (let step = 1; step <= 16; step++) {
      const [x, z] = [0, 1].map(
        (k) => (from[k] ?? 0) + (((to[k] ?? 0) - (from[k] ?? 0)) * step) / 16,
      );
      backend.aim(x ?? 0, z ?? 0);
      editor.dragMove(0, 0);
      await settle(wires);
    }
    editor.dragEnd(0, 0, 0);
    return said();
  };
  editor.chooseItem(trackToolId("ldraw:74746"));
  await settle(wires);
  const straight = await lay([-400, 0], [400, 0]);
  const [east, west] = [0, ZETA16_ORDER / 2].map((heading) => {
    const end = editor.dump().trackEnds.find((open) => open.heading === heading);
    if (!end) throw new Error("a straight run has two ends");
    return [end.xLdu, end.zLdu].map((ldu) => Math.round(ldu / STUD_LDU) * STUD_LDU);
  });
  const loop = await lay([east?.[0] ?? 0, east?.[1] ?? 0], [west?.[0] ?? 0, west?.[1] ?? 0]);
  const lone = await lay([-160, 4800], [160, 4800]);
  editor.chooseItem(null);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.deleteSelection(0);
  const opened = await said();
  editor.undo(0);
  const undone = await said();
  editor.redo(0);
  const redone = await said();

  expect({ straight, loop, lone, opened, undone, redone }).toEqual({
    straight: expect.stringMatching(/^Laid \d+ track pieces$/u),
    loop: expect.stringMatching(/^Laid \d+ track pieces, closed the loop$/u),
    lone: "Laid 1 track piece",
    opened: "Deleted 1 track piece",
    undone: "Undid delete 1 track piece, closed the loop",
    redone: "Redid delete 1 track piece",
  });
}, 240_000);

it.each(["drawn", "imported"] as const)(
  "says a loop closed once when quick successive track edits close %s track, and not when they leave it open or another world opens",
  async (source) => {
    const wires: Wire[] = [];
    const { editor, backend, container } = await editorOn(wires, source === "imported");
    const outcomes = container.get(OUTCOMES);
    const lay = async (from: readonly [number, number], to: readonly [number, number]) => {
      backend.aim(...from);
      editor.pointerMove(0, 0);
      await settle(wires);
      editor.dragStart(0, 0);
      for (let step = 1; step <= 16; step++) {
        const [x, z] = [0, 1].map(
          (k) => (from[k] ?? 0) + (((to[k] ?? 0) - (from[k] ?? 0)) * step) / 16,
        );
        backend.aim(x ?? 0, z ?? 0);
        editor.dragMove(0, 0);
        await settle(wires);
      }
      editor.dragEnd(0, 0, 0);
      await settle(wires);
    };
    if (source === "imported") {
      const name = "my-track-module-fixed.ldr";
      const item = await importedOn(wires, editor, name, await milsFixture(name));
      await pumped(wires, chosen(editor, item));
      backend.aim(0, 0);
      editor.pointerMove(0, 0);
      await settledHover(wires, editor);
      editor.click(0, 0, 0);
      for (let k = 0; k < SETTLE_ROUNDS && editor.snapshot().placements === 0; k++) {
        await settle(wires);
      }
      await settle(wires);
    }
    const importedEnds = editor.dump().trackEnds;
    editor.chooseItem(trackToolId("ldraw:74746"));
    await settle(wires);
    if (source === "imported") await lay([-400, 4800], [400, 4800]);
    else await lay([-400, 0], [400, 0]);
    const ends = [0, ZETA16_ORDER / 2].map((heading) => {
      const end = (source === "imported" ? importedEnds : editor.dump().trackEnds).find(
        (open) => open.heading === heading,
      );
      if (!end) throw new Error("a straight run has two ends");
      return {
        x: Math.round(end.xLdu / STUD_LDU) * STUD_LDU,
        z: Math.round(end.zLdu / STUD_LDU) * STUD_LDU,
      };
    });
    const [east, west] = ends;
    if (!east || !west) throw new Error("a straight run has two ends");
    await lay([east.x, east.z], [west.x, west.z]);
    editor.chooseItem(null);
    await settle(wires);
    editor.undo(0);
    await settle(wires);
    editor.undo(0);
    await settle(wires);

    const quick = async (steps: ReadonlyArray<"undo" | "redo">, leave = false) => {
      const before = outcomes.latest()?.serial ?? 0;
      for (const wire of wires) wire.holdMain = true;
      for (const step of steps) editor[step](0);
      const opening = leave ? editor.newWorld("Second") : null;
      if (opening !== null) await new Promise((resolve) => setTimeout(resolve, 50));
      for (const wire of wires) wire.holdMain = false;
      if (opening !== null && !(await opening)) throw new Error("the second world didn't open");
      await settle(wires);
      await settle(wires);
      return {
        latest: outcomes.latest()?.text.headline,
        closed: outcomes
          .recent()
          .filter(
            (reported) =>
              reported.serial > before && /closed the (track )?loop/iu.test(reported.text.headline),
          )
          .map((reported) => reported.text.headline),
        openEnds: editor.dump().trackEnds.length,
      };
    };

    expect(editor.snapshot().placements).toBe(source === "imported" ? 1 : 0);
    const closed = await quick(["redo", "redo"]);
    const openedAndClosed = await quick(["undo", "redo"]);
    const reopened = await quick(["undo", "undo"]);
    const closedAndReopened = await quick(["redo", "redo", "undo"]);
    const closedAgain = await quick(["redo"]);
    const slow = async (step: "undo" | "redo") => {
      editor[step](0);
      await settle(wires);
    };
    const laySeparate = async (z: number) => {
      editor.chooseItem(trackToolId("ldraw:74746"));
      await settle(wires);
      await lay([-400, z], [400, z]);
      editor.chooseItem(null);
      await settle(wires);
    };
    await laySeparate(6400);
    await slow("undo");
    await slow("undo");
    const closedThenUnrelated = await quick(["redo", "redo"]);
    await slow("undo");
    await slow("undo");
    editor["loopCircuits"].clear();
    const unseenThenUnrelated = await quick(["redo", "redo"]);
    await slow("undo");

    const carrierBetween = async () => {
      if (source === "drawn") return null;
      await laySeparate(8000);
      editor.selectAll();
      editor["select"](editor["selection"].members.filter((member) => member.kind === "model"));
      editor.deleteSelection(0);
      await settle(wires);
      await laySeparate(9600);
      const restoredBetween = await quick(["undo", "undo", "undo"]);
      const openedBetween = await quick(["redo", "redo", "redo"]);
      await slow("undo");
      await slow("undo");
      await slow("undo");
      const moveCarrier = async (dz: number) => {
        editor.selectAll();
        editor["select"](editor["selection"].members.filter((member) => member.kind === "model"));
        editor.moveSelectionBy(0, dz, 0);
        await settle(wires);
      };
      await moveCarrier(-1600);
      await moveCarrier(1600);
      await laySeparate(11200);
      await slow("undo");
      await slow("undo");
      const restoredThenUnrelated = await quick(["redo", "redo"]);
      for (let k = 0; k < 3; k++) await slow("undo");
      return { restoredBetween, openedBetween, restoredThenUnrelated };
    };
    const carrier = await carrierBetween();

    editor.undo(0);
    await settle(wires);
    editor.undo(0);
    await settle(wires);
    const separateEnds = source === "imported" ? 2 : 0;
    const left = await quick(["redo", "redo"], true);

    expect({ closed, openedAndClosed, reopened, closedAndReopened, closedAgain, left }).toEqual({
      closed: {
        latest: expect.stringMatching(/^Redid lay \d+ track pieces, closed the loop$/u),
        closed: [expect.stringMatching(/^Redid lay \d+ track pieces, closed the loop$/u)],
        openEnds: separateEnds,
      },
      openedAndClosed: {
        latest: expect.stringMatching(/^Redid lay \d+ track pieces, closed the loop$/u),
        closed: [expect.stringMatching(/^Redid lay \d+ track pieces, closed the loop$/u)],
        openEnds: separateEnds,
      },
      reopened: {
        latest: expect.stringMatching(/^Undid lay \d+ track pieces$/u),
        closed: [],
        openEnds: separateEnds,
      },
      closedAndReopened: {
        latest: expect.stringMatching(/^Undid lay \d+ track pieces$/u),
        closed: [],
        openEnds: 2 + separateEnds,
      },
      closedAgain: {
        latest: expect.stringMatching(/^Redid lay \d+ track pieces, closed the loop$/u),
        closed: [expect.stringMatching(/^Redid lay \d+ track pieces, closed the loop$/u)],
        openEnds: separateEnds,
      },
      left: {
        latest: expect.not.stringMatching(/closed the (track )?loop/iu),
        closed: [],
        openEnds: 0,
      },
    });
    const closing = closedAgain.latest;
    const unrelatedClosed = {
      latest: closing,
      closed: [closing],
      openEnds: separateEnds + 2,
    };
    expect.soft({ closedThenUnrelated, unseenThenUnrelated }).toEqual({
      closedThenUnrelated: unrelatedClosed,
      unseenThenUnrelated: {
        latest: "Closed the track loop",
        closed: ["Closed the track loop"],
        openEnds: separateEnds + 2,
      },
    });
    const undoClosed = "Undid delete my-track-module-fixed.ldr, closed the loop";
    const expectedCarrier = {
      restoredBetween: {
        latest: undoClosed,
        closed: [undoClosed],
        openEnds: 2,
      },
      openedBetween: {
        latest: expect.not.stringMatching(/closed the (track )?loop/iu),
        closed: [],
        openEnds: 8,
      },
      restoredThenUnrelated: {
        latest: "Redid move 1 model and 2 track pieces, closed the loop",
        closed: ["Redid move 1 model and 2 track pieces, closed the loop"],
        openEnds: 4,
      },
    };
    expect(carrier).toEqual(source === "imported" ? expectedCarrier : null);
  },
  240_000,
);

const OWN_COTTAGE = [
  "0 A cottage a member built",
  "0 Name: members-cottage.ldr",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const LOOP_HALF_WIDTH = 75 * STUD_LDU;
const LOOP_HALF_DEPTH = 49 * STUD_LDU;
const LOOP_CORNER = 40 * STUD_LDU;

type Aim = readonly [number, number];

function drawnLoop(): Aim[] {
  const [edgeX, edgeZ] = [LOOP_HALF_WIDTH - LOOP_CORNER, LOOP_HALF_DEPTH - LOOP_CORNER];
  const corners: ReadonlyArray<readonly [number, number, number]> = [
    [edgeX, -edgeZ, 270],
    [edgeX, edgeZ, 0],
    [-edgeX, edgeZ, 90],
    [-edgeX, -edgeZ, 180],
  ];
  const bends = corners.flatMap(([x, z, from]) =>
    Array.from({ length: 7 }, (_, k): Aim => {
      const angle = ((from + k * 15) * Math.PI) / 180;
      return [
        Math.round(x + LOOP_CORNER * Math.cos(angle)),
        Math.round(z + LOOP_CORNER * Math.sin(angle)),
      ];
    }),
  );
  return [
    [0, -LOOP_HALF_DEPTH],
    ...bends,
    ...[80, 60, 40, 20, 0].map((left): Aim => [(-left * edgeX) / 100, -LOOP_HALF_DEPTH]),
  ];
}

async function finished<T>(wires: Wire[], work: Promise<T>): Promise<T> {
  const state = { done: false };
  void work.then(() => {
    state.done = true;
  });
  while (!state.done) await settle(wires);
  return work;
}

async function besideOwnCottages(wires: Wire[], spots: ReadonlyArray<Aim>) {
  const { editor, backend } = await editorOn(wires);
  const bytes = new TextEncoder().encode(OWN_COTTAGE);
  await finished(wires, editor.importModelFile({ name: "members-cottage.ldr", bytes }));
  await finished(wires, chosen(editor, editor.snapshot().modelImport?.item ?? ""));
  for (const spot of spots) {
    backend.aim(...spot);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  expect(editor.snapshot().placements).toBe(spots.length);
  await finished(wires, chosen(editor, trackToolId("ldraw:74746")));
  const draw = async ([first = [0, 0], ...rest]: ReadonlyArray<Aim>): Promise<number[]> => {
    backend.aim(...first);
    editor.pointerMove(0, 0);
    await settle(wires);
    expect(editor.dragStart(0, 0)).toBe(true);
    await settle(wires);
    const messages: number[] = [];
    for (const aim of rest) {
      const before = wires[0]?.traffic ?? 0;
      backend.aim(...aim);
      editor.dragMove(0, 0);
      await settle(wires);
      messages.push((wires[0]?.traffic ?? 0) - before);
    }
    return messages;
  };
  return { editor, draw };
}

it("settles each pointer move near the end of a drawn loop in a few messages to the layout worker, beside eight of a builder's own cottages, and closes the loop", async () => {
  const wires: Wire[] = [];
  const inside = LOOP_HALF_DEPTH - 200;
  const cottages = [-480, -160, 160, 480].flatMap((x): Aim[] => [
    [x, inside],
    [x, -inside],
  ]);
  const { editor, draw } = await besideOwnCottages(wires, cottages);
  const messages = await draw(drawnLoop());
  expect(Math.max(...messages)).toBeLessThan(120);
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  expect(editor.dump().laidTrack.length).toBeGreaterThan(20);
  expect(editor.dump().trackEnds).toHaveLength(0);
}, 120_000);

const WIDE_YARD_LINES_STUDS = [0, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352];
const WIDE_YARD_HALF_STUDS = 160;
const WIDE_YARD_STROKE: ReadonlyArray<Aim> = [
  [-10, 0.4],
  [32, 10.2],
  [60, 40],
  [60, 288.4],
];

it("settles every pointer move of a stroke across a wide yard of eleven lines and lays nothing when no branch reaches its end", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const link = container.get(LAYOUT_LINK);
  await finished(wires, chosen(editor, trackToolId("ldraw:74746")));
  const aim = (x: number, z: number) => backend.aim(x * STUD_LDU, z * STUD_LDU);
  const settled = async () => {
    for (let round = 0; round < 10 && (round === 0 || link.waiting); round++) await settle(wires);
    return !link.waiting;
  };
  for (const line of WIDE_YARD_LINES_STUDS) {
    aim(-WIDE_YARD_HALF_STUDS, line);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.dragStart(0, 0);
    for (let x = -WIDE_YARD_HALF_STUDS + 16; x <= WIDE_YARD_HALF_STUDS; x += 16) {
      aim(x, line);
      editor.dragMove(0, 0);
    }
    editor.dragEnd(0, 0, 0);
    await settled();
  }
  const yard = editor.dump().laidTrack.length;
  const [press = [0, 0]] = WIDE_YARD_STROKE;
  aim(...press);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.dragStart(0, 0);
  await settled();
  const stalled: Aim[] = [];
  for (let i = 1; i < WIDE_YARD_STROKE.length && stalled.length === 0; i++) {
    const [fromX, fromZ] = WIDE_YARD_STROKE[i - 1] ?? press;
    const [toX, toZ] = WIDE_YARD_STROKE[i] ?? press;
    const steps = Math.ceil(Math.hypot(toX - fromX, toZ - fromZ) / 8);
    for (let k = 1; k <= steps && stalled.length === 0; k++) {
      const at: Aim = [fromX + ((toX - fromX) * k) / steps, fromZ + ((toZ - fromZ) * k) / steps];
      aim(...at);
      editor.dragMove(0, 0);
      if (!(await settled())) stalled.push(at);
    }
  }
  editor.dragEnd(0, 0, 0);
  await settled();

  expect({ yard, stalled, after: editor.dump().laidTrack.length }).toEqual({
    yard: WIDE_YARD_LINES_STUDS.length * 20,
    stalled: [],
    after: yard,
  });
}, 180_000);

const BASEPLATE = "ldraw:3811@2";
const SMALL_BASEPLATE = "ldraw:3867@2";
const SMALL_BASEPLATES_UNDER = [
  [-160, -160],
  [160, -160],
  [-160, 160],
  [160, 160],
] as const;
const AWAY_X = 1920;

it("asks the layout worker as much, and takes placements away as often, for a baseplate held over the four small ones it would replace as over one", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  const worker = wires[0];
  if (!worker?.session) throw new Error("no layout worker started");
  const withdrawn = vi.spyOn(worker.session.search, "withdrawn");
  const checked = vi.spyOn(worker.session.search, "accepts");
  const pointAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
  };
  const place = async (item: string, x: number, z: number) => {
    await pumped(wires, chosen(editor, item));
    await pointAt(x, z);
    editor.click(0, 0, 0);
    await settle(wires);
  };
  const heldOverThem = async () => {
    await pumped(wires, chosen(editor, BASEPLATE));
    await pointAt(AWAY_X / 2, 0);
    withdrawn.mockClear();
    checked.mockClear();
    const sent = worker.sent.length;
    await pointAt(0, 0);
    return {
      replaces: editor.snapshot().hover?.placement?.lifts.length,
      sent: worker.sent.length - sent,
      checked: checked.mock.calls.length,
      withdrawn: withdrawn.mock.calls.length,
    };
  };
  await place(BASEPLATE, AWAY_X, 0);
  const [first, ...others] = SMALL_BASEPLATES_UNDER;
  await place(SMALL_BASEPLATE, ...first);
  const overOne = await heldOverThem();
  for (const [x, z] of others) await place(SMALL_BASEPLATE, x, z);
  const overFour = await heldOverThem();

  expect(overOne.replaces).toBe(1);
  expect(overFour).toEqual({ ...overOne, replaces: 4 });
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

it("seats a user's own lamp once a shape that didn't download arrives, though its studs were checked meanwhile", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, container } = opened;
  const socket = await userFileOn(wires, editor, "my-lamp-socket.mpd");
  const lamp = await userFileOn(wires, editor, "my-lamp.mpd");
  const catalog = catalogOf(container);
  const missing = vi.spyOn(catalog.partSolids(), "readiness").mockReturnValue("missing");
  const { placement } = await heldInAssistBeside(wires, opened, socket, lamp, 0, 0);
  for (const item of [socket, lamp]) {
    const body = editor["connected"].get(item);
    const placeable = body && editor["slantedParts"].get(body.studs.model);
    if (!placeable) throw new Error(`${item} has no body`);
    editor["studsLanded"](placeable, placeable);
    editor["connectedOf"](placeable);
  }
  await settle(wires);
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
