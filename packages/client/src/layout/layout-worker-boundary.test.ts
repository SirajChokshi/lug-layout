import { LAYOUT_BATCH, LAYOUT_EDIT, type LayoutRequest } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import type { ISceneBackend } from "@brr/render";
import type { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { AimedBackend } from "../edit/aimed-backend.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { declareOutsideParts } from "../import/in-thread-importer.test-support.ts";
import type { Editor, IEditor } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAYOUT_LINK, LAYOUT_MODULE } from "../tokens.ts";
import {
  editorOn,
  holdingYard,
  hoversIn,
  settle,
  type Wire,
} from "./layout-worker-boundary.test-support.ts";

const SILENCE_MS = 16_000;
const NEVER_STARTS_MS = 61_000;
const CHECKING = "Checking where it lands";
const SET_WITH_TRACK = "omr:7936-1";
const CHECKED_WITHIN_FRAMES = 20;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function picked(wires: Wire[], editor: Editor, item: string): Promise<void> {
  const loading = { done: false };
  void chosen(editor, item).then(() => {
    loading.done = true;
  });
  while (!loading.done) await settle(wires);
}

function engineState(container: Container): string {
  return container.get(LAYOUT_MODULE).status.state;
}

async function layStraightRun(editor: IEditor, backend: AimedBackend, wires: Wire[]) {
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
}

function drawnGhost(scene: ISceneBackend): () => { x: number; z: number } | null {
  let held = false;
  let drawn: { x: number; z: number } | null = null;
  vi.spyOn(scene, "setGhost").mockImplementation((ghost) => {
    held = ghost !== null;
    drawn = null;
  });
  vi.spyOn(scene, "placeGhost").mockImplementation((x, _yLdu, z) => {
    if (held) drawn = { x, z };
  });
  return () => drawn;
}

it.each([
  { where: "on the table", item: "omr:10185-1", x: 200, z: 120, onRails: false },
  { where: "on laid track", item: "omr:10133-1", x: 0, z: 0, onRails: true },
])(
  "draws a set picked for the first time where the pointer rests $where, once the worker has answered",
  async ({ item, x, z, onRails }) => {
    const wires: Wire[] = [];
    const { editor, backend } = await editorOn(wires);
    if (onRails) await layStraightRun(editor, backend, wires);
    editor.chooseItem(null);
    const drawn = drawnGhost(backend);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.chooseItem(item);
    do await settle(wires);
    while (editor.snapshot().pendingItem !== null);
    await settle(wires);

    expect({ onRails: editor.snapshot().hover?.onRails, drawn: drawn() }).toEqual({
      onRails,
      drawn: { x: expect.closeTo(x), z: expect.closeTo(z) },
    });
  },
  120_000,
);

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
  await layStraightRun(editor, backend, wires);
  await picked(wires, editor, "omr:10133-1");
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

it("restarts a layout worker that stays silent though the page keeps asking it", async () => {
  const wires: Wire[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { editor, backend } = await holdingYard(wires);
  const first = wires[0];
  if (!first) throw new Error("no layout worker started");
  first.holdWorker = true;
  for (let second = 0; second < SILENCE_MS / 1000; second++) {
    backend.aim(400 + second * 20, 0);
    editor.pointerMove(0, 0);
    vi.advanceTimersByTime(1000);
  }
  vi.useRealTimers();

  expect({ workers: wires.length, terminated: first.terminated }).toEqual({
    workers: 2,
    terminated: 1,
  });
}, 120_000);

it("says the engine is gone when the layout worker that replaces another one never starts", async () => {
  const wires: Wire[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { editor } = await holdingYard(wires);
  wires[0]?.fail("the layout worker stopped answering");
  const second = wires[1];
  if (!second) throw new Error("no layout worker took over");
  second.holdWorker = true;
  vi.advanceTimersByTime(NEVER_STARTS_MS);
  vi.useRealTimers();
  await settle(wires);

  expect({
    workers: wires.length,
    terminated: second.terminated,
    status: editor.snapshot().status,
  }).toEqual({ workers: 2, terminated: 1, status: "error" });
}, 120_000);

it("finishes checking a set that has its own track, so a move and an undo after placing it go through", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  for (const wire of wires) wire.quiet = true;
  await picked(wires, editor, SET_WITH_TRACK);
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
  const check: EnvelopeRequest = { kind: "envelopes", call: { ...recorded, body } };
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

it("finishes a clearance check on a new layout worker, though its model was let go of before the old one failed", async () => {
  const { container, wires, current, check } = await envelopeEditor();
  const link = container.get(LAYOUT_LINK);
  const owed = check.call;
  if (owed.op !== "check") throw new Error("the envelope fixture has no check");
  current.pauseBackground = true;
  const [guideway, envelope] = await envelopeRequests();
  for (const request of [guideway, envelope, check]) if (request) link.envelopes(request.call);
  const letGo = current.sent.flatMap((request) =>
    request.kind === "facts"
      ? request.facts.bodies.flatMap(({ body, model }) => (body === owed.body ? [body, model] : []))
      : [],
  );
  link["journal"].note({
    kind: "facts",
    facts: {
      firstShape: 0,
      shapes: {
        caps: [],
        slides: [],
        sectionCounts: [],
        codes: [],
        sizes: [],
        lengths: [],
        groups: [],
      },
      models: [],
      bodies: [],
      forgotten: letGo,
      primitives: null,
      solids: [],
    },
  });
  current.fail("the layout worker stopped answering");
  await settle(wires);

  expect({
    letGo: letGo.length,
    workers: wires.length,
    judged: wires[1]?.received.flatMap((reply) => (reply.kind === "clearance" ? [reply.job] : [])),
  }).toEqual({ letGo: 2, workers: 2, judged: [owed.job] });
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
