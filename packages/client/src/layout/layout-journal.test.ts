import {
  AXIS_NEG_Y,
  AXIS_POS_Y,
  ConnectorTable,
  GENDER_FEMALE,
  GENDER_MALE,
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  LayoutSession,
  SETTLED_AT_ONCE,
  SOURCE_SHADOW,
  STATUS_VERIFIED,
  type SnapShapes,
  encodeRunInput,
  placementChoice,
  type BodyFacts,
  type KernelZetaPose,
  type LayoutReply,
  type LayoutRequest,
  type RunFrameInput,
  type RunScene,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import type { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { Editor } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAID_TRACK, LAYOUT_LINK, PLACEMENT_SEARCH, PLAN_SERVICE, SNAP_SHAPES } from "../tokens.ts";
import { rawHasSlanted, rawSlanted } from "./kernel-slanted.ts";
import { LayoutJournal } from "./layout-journal.ts";
import { isLayoutPending } from "./layout-link.ts";
import { layoutKernelOf, layoutModuleBytes } from "./layout-module.test-support.ts";
import {
  editorOn,
  envelopeRequests,
  settle,
  type Wire,
} from "./layout-worker-boundary.test-support.ts";

const NO_RUNS: RunFrameInput = {
  frame: new Float64Array(8),
  runs: Float64Array.of(0),
  body: Float64Array.of(0),
  bodyRevision: 0,
};
const EMPTY_TABLE: RunScene = {
  tables: Float64Array.of(0, 0, 1920, 960),
  reachLdu: 0,
  seams: new Float64Array(0),
};
setFlagsFromString("--expose-gc");
const collectGarbage: () => void = runInNewContext("gc");
const PLATE = "ldraw:3811@2";
const STRAIGHT = "ldraw:74746";
const ROAD_PLATE = "ldraw:44336p04@72";
const TRAIN_SET = "omr:10133-1";
const PUMP = "my-fuel-pump.ldr";
const PUMP_FILE = new URL(`../../../import/test-data/${PUMP}`, import.meta.url);
const ARCH_CELLS = 16;
const ARCH_UNDERSIDE_LDU = 480;
const ARCH_TOP_LDU = 488;
const ARCH_BOX = Float64Array.of(1000, 0, -320, 1020, ARCH_TOP_LDU, 0);
const OVER_THE_TRACK = { x: 1000, z: -160, yPlates: 0, rot: 0 };
const NO_GUIDEWAY = -1;
const COUNTING_ROUNDS = 3;
const TOLD: ReadonlySet<LayoutRequest["kind"]> = new Set([
  "facts",
  "pins",
  "laid",
  "roads",
  "connectors",
  "batch",
  "engine",
  "closure",
  "envelopes",
]);
const CRASHED = "the layout worker stopped answering";
const MORE_CRASHES_THAN_RESTARTS = 8;
const RESTARTS = 4;
const AT_ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };
const TURNED_AWAY: KernelZetaPose = { position: [16n, 0n, 0n, 0n, 3n, 0n, 0n, 0n], heading: 9 };

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Rig {
  readonly wires: Wire[];
  readonly editor: Editor;
  readonly container: Container;
  frames(count: number): Promise<void>;
  finished<T>(pending: Promise<T>): Promise<T>;
  hold(item: string | null): Promise<void>;
  pointAt(x: number, z: number): Promise<void>;
  place(item: string, x: number, z: number): Promise<void>;
  stroke(from: readonly [number, number], to: readonly [number, number]): Promise<void>;
  importPump(): Promise<string>;
  crash(): Promise<void>;
  standing(): ReadonlyArray<string>;
}

async function rigged(): Promise<Rig> {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  const frames = async (count: number): Promise<void> => {
    for (let k = 0; k < count; k++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const finished = async <T>(pending: Promise<T>): Promise<T> => {
    const done = { value: false };
    const finish = (): void => {
      done.value = true;
    };
    void pending.then(finish, finish);
    while (!done.value) {
      await settle(wires);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return pending;
  };
  const pointAt = async (x: number, z: number): Promise<void> => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await frames(1);
  };
  const hold = async (item: string | null): Promise<void> => {
    if (item === null) editor.chooseItem(null);
    else await finished(chosen(editor, item));
    await frames(1);
  };
  return {
    wires,
    editor,
    container,
    frames,
    finished,
    hold,
    pointAt,
    place: async (item, x, z) => {
      await hold(item);
      await pointAt(x, z);
      editor.click(0, 0, 0);
      await frames(2);
      await hold(null);
    },
    stroke: async (from, to) => {
      editor.chooseItem(trackToolId(STRAIGHT));
      await frames(2);
      await pointAt(...from);
      editor.dragStart(0, 0);
      for (let step = 1; step <= 8; step++) {
        backend.aim(
          from[0] + ((to[0] - from[0]) * step) / 8,
          from[1] + ((to[1] - from[1]) * step) / 8,
        );
        editor.dragMove(0, 0);
        await frames(1);
      }
      editor.dragEnd(0, 0, 0);
      await frames(3);
      editor.dropTrackEnd();
      await hold(null);
    },
    importPump: async () => {
      const bytes = new Uint8Array(await readFile(PUMP_FILE));
      expect(await finished(editor.importModelFile({ name: PUMP, bytes }))).toBe(true);
      while (editor.snapshot().studChecks > 0) await frames(1);
      return editor.snapshot().modelImport?.item ?? "";
    },
    crash: async () => {
      wires[wires.length - 1]?.fail(CRASHED);
      await frames(2);
    },
    standing: () => {
      const { refs, placements } = editor.dump();
      return placements.refId
        .map(
          (ref, k) =>
            `${refs[ref] ?? ""} ${placements.x[k] ?? 0},${placements.z[k] ?? 0} y${placements.yPlates[k] ?? 0}`,
        )
        .toSorted();
    },
  };
}

function layTable(container: Container): void {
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
}

function sessionTold(
  module: WebAssembly.Module,
  requests: Iterable<LayoutRequest>,
): { readonly session: LayoutSession; readonly replies: LayoutReply[] } {
  const replies: LayoutReply[] = [];
  const session = new LayoutSession(
    layoutKernelOf(module),
    (reply) => replies.push(structuredClone(reply)),
    () => performance.now(),
  );
  for (const request of requests) session.handle(structuredClone(request));
  replies.length = 0;
  return { session, replies };
}

const ANSWERED_WITH_TRACK_ENGINE: ReadonlySet<number> = new Set([
  LAYOUT_ASK.trackEngine,
  LAYOUT_ASK.standsOnTable,
]);

function questionsIn(requests: ReadonlyArray<LayoutRequest>): Float64Array[] {
  const questions = new Map<string, Float64Array>();
  for (const request of requests) {
    if (request.kind !== "batch") continue;
    for (let at = 0; at < request.count;) {
      const asks = request.words[at] === LAYOUT_BATCH.ask;
      const head = asks ? 4 : 3;
      const end = at + head + (request.words[at + head - 1] ?? 0);
      const op = request.words[at + 1] ?? 0;
      if (asks && !ANSWERED_WITH_TRACK_ENGINE.has(op)) {
        const words = request.words.slice(at, end);
        words[2] = 0;
        questions.set(words.join(","), words);
      }
      at = end;
    }
  }
  return [...questions.values()];
}

async function viewsLetGo(journal: LayoutJournal): Promise<void> {
  await vi.waitFor(() => {
    collectGarbage();
    expect([...kindsOf([...journal.requests()])]).not.toContain("roads view");
  });
}

const EDIT_NAMES: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(LAYOUT_EDIT).map(([name, op]) => [op, name]),
);

function kindsOf(requests: ReadonlyArray<LayoutRequest>): ReadonlySet<string> {
  const kinds = new Set<string>();
  for (const request of requests) {
    if (request.kind !== "batch") {
      kinds.add("call" in request ? `${request.kind} ${request.call.op}` : request.kind);
      continue;
    }
    for (let at = 0; at < request.count;) {
      const asks = request.words[at] === LAYOUT_BATCH.ask;
      const head = asks ? 4 : 3;
      if (!asks) kinds.add(`edit ${EDIT_NAMES[request.words[at + 1] ?? 0]}`);
      at += head + (request.words[at + head - 1] ?? 0);
    }
  }
  return kinds;
}

function answersIn(replies: ReadonlyArray<LayoutReply>): ReadonlyArray<unknown> {
  return replies.map((reply) =>
    reply.kind === "answer"
      ? [reply.error, ...reply.answer.subarray(0, reply.answerCount)]
      : reply.kind,
  );
}

it("tells a new layout worker enough to answer every question the editor asked as the old one does, once each", async () => {
  const rig = await rigged();
  const { editor, wires } = rig;
  const pump = await rig.importPump();
  layTable(rig.container);
  await rig.place(PLATE, 0, 0);
  await rig.place(ROAD_PLATE, 2000, 2000);
  await rig.place(ROAD_PLATE, 2640, 2000);
  await rig.place(pump, 100, 100);
  await rig.place(pump, 100, 100);
  await rig.stroke([-60 * STUD_LDU, 0], [60 * STUD_LDU, 0]);
  await rig.stroke([0, -60 * STUD_LDU], [0, 60 * STUD_LDU]);
  editor.selectAll();
  editor.moveSelectionBy(STUD_LDU, 0, 0);
  await rig.frames(2);
  editor.undo(0);
  await rig.frames(2);
  await rig.place(TRAIN_SET, 0, -2000);
  await rig.hold(ROAD_PLATE);
  await rig.pointAt(2640, 2640);
  const journal = rig.container.get(LAYOUT_LINK)["journal"];
  await viewsLetGo(journal);
  const sent = (wires[0]?.sent ?? []).filter((request) => TOLD.has(request.kind));
  const kept = [...journal.requests()];
  const module = new WebAssembly.Module(await layoutModuleBytes());
  const old = sessionTold(module, sent);
  const fresh = sessionTold(module, kept);
  const questions = questionsIn(sent);
  const differ = questions.filter((words) => {
    old.replies.length = 0;
    fresh.replies.length = 0;
    old.session.handle({ kind: "batch", words: words.slice(), count: words.length });
    fresh.session.handle({ kind: "batch", words: words.slice(), count: words.length });
    expect(fresh.replies.length).toBeGreaterThan(0);
    return JSON.stringify(answersIn(old.replies)) !== JSON.stringify(answersIn(fresh.replies));
  });

  expect({
    asked: questions.length > 100,
    shorter: kept.length < sent.length / 2,
    differ: differ.map((words) => words.slice(0, 12).join(" ")),
    told: [...kindsOf(kept)].toSorted(),
  }).toEqual({
    asked: true,
    shorter: true,
    differ: [],
    told: [
      "edit add",
      "edit insertFixed",
      "edit ownerTop",
      "edit pinModels",
      "engine heldBy",
      "engine slantedHold",
      "facts",
      "laid",
      "pins",
      "roads add",
      "roads body",
      "roads cells",
      "roads place",
      "roads surface",
    ],
  });
}, 120_000);

it("tells a new layout worker the snaps, footprints, road views and rail envelopes in use, and none that were taken back", () => {
  const journal = new LayoutJournal();
  const words = new Int32Array(0);
  const floats = new Float64Array(0);
  const guideway = { routes: [], successorStart: [0], successors: [] };
  const inUse: ReadonlyArray<LayoutRequest> = [
    { kind: "roads", call: { op: "view", view: 1, exempt: [], carryLdu: 0 } },
    { kind: "connectors", call: { op: "place", placement: 1, words } },
    { kind: "connectors", call: { op: "hold", lattice: 1, words } },
    { kind: "engine", call: { op: "slantedHold", body: 1, raw: floats, slanted: true } },
    { kind: "engine", call: { op: "slantedParts", body: 1, parts: floats, solids: words } },
    { kind: "engine", call: { op: "holdFootprints", words: new Uint32Array(0), floats } },
    { kind: "envelopes", call: { op: "guideway", handle: 1, guideway } },
    { kind: "envelopes", call: { op: "envelope", handle: 2, guideway: 1, sections: [] } },
    { kind: "envelopes", call: { op: "outline", handle: 2, job: 2, stepLdu: 1, pairs: 1 } },
  ];
  for (const request of inUse) journal.note(request);
  const told = [...journal.requests()];
  journal.answered(2);
  const takenBack: ReadonlyArray<LayoutRequest> = [
    { kind: "roads", call: { op: "dropView", view: 1 } },
    { kind: "connectors", call: { op: "clear" } },
    { kind: "engine", call: { op: "slantedRelease", body: 1 } },
    { kind: "engine", call: { op: "releaseFootprints" } },
    { kind: "envelopes", call: { op: "dropEnvelope", handle: 2 } },
    { kind: "envelopes", call: { op: "dropGuideway", handle: 1 } },
  ];
  for (const request of takenBack) journal.note(request);

  expect({ told, left: [...journal.requests()] }).toEqual({
    told: inUse,
    left: [{ kind: "connectors", call: { op: "hold", lattice: 1, words } }],
  });
});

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

function tiltedBody(shapes: SnapShapes, gender: number): BodyFacts {
  const stud = shapes.intern(0, false, [0], [12], [4]);
  const axis = gender === GENDER_MALE ? AXIS_POS_Y : AXIS_NEG_Y;
  const cos = Math.cos(Math.PI / 6);
  const upright = [1, 0, 0, gender * 100 + 100, 0, 1, 0, 0, 0, 0, 1, 0];
  return {
    cells: {
      cellX0: 0,
      cellZ0: 0,
      width: 1,
      depth: 1,
      columnBottom: Int32Array.of(0),
      columnTop: Int32Array.of(8),
      parts: {
        start: Int32Array.of(0, 1),
        instance: Uint32Array.of(0),
        cellBox: Int16Array.of(0, 0, 320, 320),
        heightBox: Int32Array.of(0, 128),
      },
    },
    slabBoxes: new Float32Array(0),
    road: null,
    tables: [
      new ConnectorTable(
        Uint16Array.of(stud),
        Uint8Array.of(gender),
        Uint8Array.of(SOURCE_SHADOW),
        Uint8Array.of(STATUS_VERIFIED),
        new Int32Array(3),
        Int8Array.of(axis),
        new Float64Array(3),
        Uint16Array.of(0),
        new Float64Array(3),
        [],
      ),
    ],
    instances: {
      count: 2,
      partIndex: new Int32Array(2),
      matrices: Float64Array.from([cos, -0.5, 0, 0, 0.5, cos, 0, 0, 0, 0, 1, 0, ...upright]),
    },
    trackEnds: [],
    trackPieces: [],
    partBoxes: [],
    technic: [null],
    studParts: [undefined],
    primitiveBoxes: [],
  };
}

function archBody(shapes: SnapShapes): BodyFacts {
  const facts = tiltedBody(shapes, GENDER_MALE);
  const cells = Array.from({ length: ARCH_CELLS }, (_, cell) => cell);
  const undersides = cells.map((cell) =>
    cell === 0 || cell === ARCH_CELLS - 1 ? 0 : ARCH_UNDERSIDE_LDU,
  );
  return {
    ...facts,
    cells: {
      cellX0: 0,
      cellZ0: -ARCH_CELLS / 2,
      width: 1,
      depth: ARCH_CELLS,
      columnBottom: Int32Array.from(undersides),
      columnTop: new Int32Array(ARCH_CELLS).fill(ARCH_TOP_LDU),
      parts: {
        start: Int32Array.from([...cells, ARCH_CELLS]),
        instance: new Uint32Array(ARCH_CELLS),
        cellBox: Int16Array.from(cells.flatMap(() => [0, 0, 320, 320])),
        heightBox: Int32Array.from(undersides.flatMap((ldu) => [ldu * 16, ARCH_TOP_LDU * 16])),
      },
    },
  };
}

it("tells a new layout worker that a model held by a tilted joint alone is held", async () => {
  const { wires, container } = await rigged();
  const link = container.get(LAYOUT_LINK);
  const search = container.get(PLACEMENT_SEARCH);
  const held = new Int32Array(2);
  for (const [node, gender] of [GENDER_MALE, GENDER_FEMALE].entries()) {
    const facts = tiltedBody(container.get(SNAP_SHAPES), gender);
    const body = await answered(wires, () => search.body(`tilted-${node}`, facts));
    const raw = rawSlanted(facts.tables, facts.instances);
    link.slantedHold(body, raw, rawHasSlanted(raw));
    const words = link.editWords();
    words.push(node);
    words.push(link.bodyId(body));
    words.pose({ x: 0, z: 0, yPlates: 0, rot: 0 });
    words.push(node === 0 ? 1 : 0);
    link.edit(LAYOUT_EDIT.add);
  }
  expect(() => link.heldBy(Int32Array.of(0, 1, 1, 0), 2, held)).toThrow("hasn't answered yet");
  link.flush();
  await settle(wires);
  const module = new WebAssembly.Module(await layoutModuleBytes());
  const { session, replies } = sessionTold(module, link["journal"].requests());
  session.handle({ kind: "engine", call: { op: "supportSettle" } });
  const settled = replies.flatMap((reply) => (reply.kind === "support" ? [...reply.settled] : []));

  expect(
    Object.fromEntries([
      [settled[0], settled[1]],
      [settled[2], settled[3]],
    ]),
  ).toEqual({
    0: 0,
    1: 0,
  });
}, 120_000);

it.each([false, true])(
  "carries what stands on a baseplate when it is moved after the layout worker was replaced: %s",
  async (crashed) => {
    const rig = await rigged();
    const { editor } = rig;
    const pump = await rig.importPump();
    await rig.place(PLATE, 0, 0);
    await rig.place(pump, 100, 100);
    await rig.place(pump, 100, 100);
    if (crashed) await rig.crash();
    await rig.place(PLATE, 2000, 0);
    editor.undo(0);
    await rig.frames(1);
    const plate = editor["placed"].models()[0];
    if (!plate) throw new Error("the baseplate wasn't placed");
    editor["select"]([{ kind: "model", model: plate }]);
    editor.moveSelectionBy(STUD_LDU, 0, 0);
    await rig.frames(2);

    expect({ standing: rig.standing(), workers: rig.wires.length }).toEqual({
      standing: [`${pump} 120,100 y0`, `${pump} 140,100 y9`, `${PLATE} 20,0 y0`],
      workers: crashed ? 2 : 1,
    });
  },
  120_000,
);

it("keeps the editor working when the layout worker is replaced in a world opened after the first", async () => {
  const rig = await rigged();
  const { editor, wires } = rig;
  await rig.place(PLATE, 0, 0);
  const first = editor.snapshot().world?.id ?? "";
  expect(await rig.finished(editor.newWorld("Second"))).toBe(true);
  expect(await rig.finished(editor.openWorld(first))).toBe(true);
  await rig.place(PLATE, 4000, 0);
  await rig.crash();
  await rig.place(PLATE, 8000, 0);

  expect({
    standing: rig.standing(),
    workers: wires.length,
    waiting: rig.container.get(LAYOUT_LINK).waiting,
    status: editor.snapshot().status,
  }).toEqual({
    standing: [`${PLATE} 0,0 y0`, `${PLATE} 4000,0 y0`, `${PLATE} 8000,0 y0`],
    workers: 2,
    waiting: false,
    status: "ready",
  });
}, 120_000);

it("draws track after the layout worker is replaced, though the track drawn before was in a world since closed", async () => {
  const rig = await rigged();
  const { editor, wires } = rig;
  await rig.stroke([-40 * STUD_LDU, 0], [40 * STUD_LDU, 0]);
  expect(await rig.finished(editor.newWorld("Second"))).toBe(true);
  const track = rig.container.get(LAYOUT_LINK).trackEngine();
  await vi.waitFor(() => {
    collectGarbage();
    expect(track["kits"].size).toBe(0);
  });
  await rig.crash();
  await rig.stroke([-40 * STUD_LDU, 1200], [40 * STUD_LDU, 1200]);

  expect({
    status: editor.snapshot().status,
    laid: editor.dump().laidTrack.length > 0,
    workers: wires.length,
  }).toEqual({ status: "ready", laid: true, workers: 2 });
}, 120_000);

it("keeps the editor working when the layout worker is replaced after track was drawn across track", async () => {
  const rig = await rigged();
  const { editor, wires } = rig;
  await rig.stroke([-48 * STUD_LDU, 0], [48 * STUD_LDU, 0]);
  await rig.stroke([0, -48 * STUD_LDU], [0, 48 * STUD_LDU]);
  const laid = editor.dump().laidTrack.length;
  await rig.crash();
  await rig.stroke([-48 * STUD_LDU, 100 * STUD_LDU], [48 * STUD_LDU, 100 * STUD_LDU]);

  expect({
    crossed: laid > 6,
    drawn: editor.dump().laidTrack.length - laid,
    workers: wires.length,
    status: editor.snapshot().status,
  }).toEqual({ crossed: true, drawn: 6, workers: 2, status: "ready" });
}, 120_000);

it("asks again what the old layout worker never answered", async () => {
  const rig = await rigged();
  const { wires, container } = rig;
  const laid = container.get(LAID_TRACK);
  const link = container.get(LAYOUT_LINK);
  const asked = (): boolean => {
    try {
      laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, 1);
      return true;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      return false;
    }
  };
  const before = asked();
  link.flush();
  await rig.crash();
  const after = asked();
  link.flush();
  await settle(wires);

  expect({ before, after, answered: asked(), waiting: link.waiting }).toEqual({
    before: false,
    after: false,
    answered: true,
    waiting: false,
  });
}, 120_000);

it("waits for nothing more once a new layout worker has answered what was asked while it started", async () => {
  const { container, wires, finished } = await rigged();
  const link = container.get(LAYOUT_LINK);
  const walk = link.beginWalk();
  link.walkRunning(walk);
  const rails: string[] = [];
  link.onEnvelopeReply((reply) => rails.push(reply.kind));
  wires[0]?.fail(CRASHED);
  link.walkCancelled(walk);
  link.envelopes({
    op: "guideway",
    handle: 1,
    guideway: { routes: [], successorStart: [0], successors: [] },
  });
  link.envelopes({ op: "envelope", handle: 2, guideway: 1, sections: [] });
  const pins = link.openPins([]);
  const judged = link.runFrameJudge(encodeRunInput(EMPTY_TABLE, [], NO_RUNS));
  await finished(link.idle());

  expect({
    rails,
    pins: await finished(pins),
    judged: (await finished(judged)) !== null,
    workers: wires.length,
  }).toEqual({
    rails: ["guideway", "envelope"],
    pins: [],
    judged: true,
    workers: 2,
  });
}, 120_000);

it("fills the tables though the layout worker is being replaced when asked to", async () => {
  const { container, editor, wires, hold, frames } = await rigged();
  layTable(container);
  await hold(PLATE);
  wires[0]?.fail(CRASHED);
  editor.fillTables(0);
  await frames(3);

  expect({ placements: editor.snapshot().placements, workers: wires.length }).toEqual({
    placements: 2,
    workers: 2,
  });
}, 120_000);

it("stops with the reason once new layout workers keep failing", async () => {
  const rig = await rigged();
  layTable(rig.container);
  await rig.place(PLATE, 0, 0);
  for (let k = 0; k < MORE_CRASHES_THAN_RESTARTS; k++) {
    rig.wires[rig.wires.length - 1]?.fail(CRASHED);
    await settle(rig.wires);
  }

  expect({
    workers: rig.wires.length,
    status: rig.editor.snapshot().status,
    layout: rig.container.get(LAYOUT_LINK).status,
  }).toEqual({
    workers: 1 + RESTARTS,
    status: "stopped",
    layout: { state: "failed", reason: CRASHED },
  });
}, 120_000);

it("lets go of a search the layout worker was still running once new workers keep failing", async () => {
  const { wires, editor, container, ...rig } = await rigged();
  const search = container.get(PLACEMENT_SEARCH);
  const pump = await rig.importPump();
  editor.setPlacementMode("assist");
  await rig.place(pump, 100, 100);
  await rig.hold(pump);
  await rig.pointAt(0, 104);
  const held = editor["active"];
  if (!held) throw new Error("the editor holds nothing");
  const body = editor["connectedOf"](held);
  const [wire] = wires;
  if (wire) wire.pauseBackground = true;
  const begin = () => search.begin(body, editor["pick"], 0, null, placementChoice());
  const ticket = await answered(wires, begin);
  for (let k = 0; k <= RESTARTS; k++) {
    wires[wires.length - 1]?.fail(CRASHED);
    await settle(wires);
  }

  expect(ticket).not.toBe(SETTLED_AT_ONCE);
  expect(container.get(LAYOUT_LINK).status).toEqual({ state: "failed", reason: CRASHED });
  expect(() => search.cancel()).not.toThrow();
}, 120_000);

it("keeps one entry for each thing that stands in the world, however often it is moved", async () => {
  const rig = await rigged();
  const { editor } = rig;
  await rig.place(PLATE, 0, 0);
  await rig.stroke([-48 * STUD_LDU, 40 * STUD_LDU], [48 * STUD_LDU, 40 * STUD_LDU]);
  const link = rig.container.get(LAYOUT_LINK);
  const kept = (): readonly [number, number] => {
    const requests = [...link["journal"].requests()].filter((request) => request.kind !== "facts");
    const words = requests.map((request) => (request.kind === "batch" ? request.count : 0));
    return [requests.length, Math.max(...words)];
  };
  const moved = async (dx: number): Promise<void> => {
    editor.selectAll();
    editor.moveSelectionBy(dx, 0, 0);
    await rig.frames(2);
  };
  await moved(8 * STUD_LDU);
  await moved(-8 * STUD_LDU);
  const once = kept();
  for (let k = 0; k < 10; k++) {
    await moved(8 * STUD_LDU);
    await moved(-8 * STUD_LDU);
  }

  expect(kept()).toEqual(once);
}, 120_000);

const ENGINE_COPIES = [
  ["solverLoad", "solverUnload"],
  ["volumesLoad", "volumesUnload"],
  ["volumesBody", "volumesBodyUnload"],
  ["restLoad", "restUnload"],
] as const;

function engineCopies(wires: ReadonlyArray<Wire>): () => Readonly<Record<string, number>> {
  const engine = wires[0]?.session?.["kernel"];
  if (!engine) throw new Error("the layout worker has no engine");
  const watch = (name: string, seen: (key: unknown) => void): void => {
    const call: unknown = Reflect.get(engine, name);
    if (typeof call !== "function") throw new Error(`the engine has no ${name}`);
    Reflect.set(engine, name, (...args: ReadonlyArray<unknown>): unknown => {
      seen(args[1]);
      return Reflect.apply(call, engine, args);
    });
  };
  const kept = ENGINE_COPIES.map(([load, unload]) => {
    const keys = new Set<unknown>();
    watch(load, (key) => keys.add(key));
    watch(unload, (key) => keys.delete(key));
    return [load, keys] as const;
  });
  return () => Object.fromEntries(kept.map(([load, keys]) => [load, keys.size]));
}

async function fewestKept(
  countKept: () => Promise<Readonly<Record<string, number>>>,
): Promise<Readonly<Record<string, number>>> {
  const fewest: Record<string, number> = {};
  for (let round = 0; round < COUNTING_ROUNDS; round++) {
    for (const [kind, count] of Object.entries(await countKept())) {
      fewest[kind] = Math.min(count, fewest[kind] ?? count);
    }
  }
  return fewest;
}

it("lets go of the models nothing uses any more, however often track is moved", async () => {
  const rig = await rigged();
  const { editor, wires } = rig;
  const inEngine = engineCopies(wires);
  await rig.stroke([-48 * STUD_LDU, 40 * STUD_LDU], [48 * STUD_LDU, 40 * STUD_LDU]);
  const link = rig.container.get(LAYOUT_LINK);
  const moved = async (dx: number): Promise<void> => {
    editor.selectAll();
    editor.moveSelectionBy(dx, 0, 0);
    await rig.frames(2);
  };
  const kept = async () => {
    collectGarbage();
    await rig.frames(1);
    await moved(8 * STUD_LDU);
    collectGarbage();
    await rig.frames(1);
    return {
      page: link["journal"]["defined"].size,
      worker: wires[0]?.session?.["models"].size ?? 0,
      ...inEngine(),
    };
  };
  const atFirst = await fewestKept(kept);
  const made = link["nextId"];
  for (let k = 0; k < 10; k++) await moved(8 * STUD_LDU);

  const later = await fewestKept(kept);

  expect({ later, made: link["nextId"] - made > (atFirst["page"] ?? 0) * 2 }).toEqual({
    later: atFirst,
    made: true,
  });
}, 120_000);

it("finds that an arch clears the trains under it though the page lets go of the arch while the check runs", async () => {
  const { wires, container, frames } = await rigged();
  const [worker] = wires;
  if (!worker) throw new Error("no layout worker started");
  const link = container.get(LAYOUT_LINK);
  const search = container.get(PLACEMENT_SEARCH);
  const made = (name: string) => {
    const facts = archBody(container.get(SNAP_SHAPES));
    return answered(wires, () => search.body(name, facts));
  };
  const [guideway, envelope, recorded] = await envelopeRequests();
  const check = recorded?.call;
  if (!guideway || !envelope || check?.op !== "check") throw new Error("no recorded check");
  link.envelopes(guideway.call);
  link.envelopes(envelope.call);
  worker.pauseBackground = true;
  const checked = await (async () => {
    const body = link.bodyId(await made("checked"));
    link.envelopes({
      ...check,
      body,
      parts: { ...check.parts, boxes: ARCH_BOX, pose: OVER_THE_TRACK },
    });
    return body;
  })();
  const letGo = (): boolean =>
    worker.sent.some(
      (request) => request.kind === "facts" && request.facts.forgotten.includes(checked),
    );
  for (let k = 0; k < 20 && !letGo(); k++) {
    collectGarbage();
    await frames(1);
    link.bodyId(await made(`other-${k}`));
    link.envelopes({ op: "dropGuideway", handle: NO_GUIDEWAY });
    await settle(wires);
  }
  collectGarbage();
  await frames(1);
  const owed = worker.session?.busy;
  while (worker.session?.busy) worker.session.drive(performance.now() + 1000);

  expect({
    letGo: letGo(),
    owed,
    verdicts: worker.received.flatMap((reply) =>
      reply.kind === "clearance" ? [reply.verdict.kind] : [],
    ),
  }).toEqual({ letGo: true, owed: true, verdicts: ["clear"] });
}, 120_000);

it("lets go of the bodies nothing uses any more, once they stood in the world and were taken away", async () => {
  const { wires, container, frames } = await rigged();
  const link = container.get(LAYOUT_LINK);
  const search = container.get(PLACEMENT_SEARCH);
  const inEngine = engineCopies(wires);
  let placement = 0;
  const placedOnce = async (): Promise<void> => {
    placement++;
    const item = `body-${placement}`;
    const facts = tiltedBody(container.get(SNAP_SHAPES), GENDER_MALE);
    const body = await answered(wires, () => search.body(item, facts));
    search.add(placement, body, { x: 0, z: 0, yPlates: 0, rot: 0 }, item);
    link.flush();
    await settle(wires);
    search.remove(placement);
    link.flush();
    await settle(wires);
  };
  const kept = async () => {
    collectGarbage();
    await frames(1);
    await placedOnce();
    collectGarbage();
    await frames(1);
    return {
      page: link["journal"]["defined"].size,
      worker: wires[0]?.session?.["bodies"].size ?? 0,
      ...inEngine(),
    };
  };
  await placedOnce();
  const atFirst = await fewestKept(kept);
  for (let k = 0; k < 10; k++) await placedOnce();

  expect(await fewestKept(kept)).toEqual(atFirst);
}, 120_000);
