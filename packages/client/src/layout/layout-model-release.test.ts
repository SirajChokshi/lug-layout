import {
  AXIS_NEG_Y,
  AXIS_POS_Y,
  ConnectorTable,
  GENDER_MALE,
  readModelTable,
  SOURCE_SHADOW,
  stageModelTable,
  STATUS_VERIFIED,
  type BodyFacts,
  type ModelConnectors,
  type PlacementBody,
  type SnapShapes,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAYOUT_LINK, PLACEMENT_SEARCH, SNAP_SHAPES } from "../tokens.ts";
import { isLayoutPending, LAYOUT_PENDING } from "./layout-link.ts";
import type { IPlacementSearch } from "./layout-placement-search.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const STROKE_STUDS = 48;
const STROKE_STEPS = 8;
const MOVES = 10;
const BODIES = 12;
const RELEASE_TRIES = 50;
const AT_ORIGIN = { x: 0, z: 0, yPlates: 0, rot: 0 };
const ENGINE_COPIES = [
  ["solverLoad", "solverUnload"],
  ["volumesLoad", "volumesUnload"],
  ["volumesBody", "volumesBodyUnload"],
  ["restLoad", "restUnload"],
] as const;

setFlagsFromString("--expose-gc");
const collectGarbage: () => void = runInNewContext("gc");

afterEach(() => {
  vi.unstubAllGlobals();
});

type Opened = Awaited<ReturnType<typeof editorOn>>;

async function frames(wires: Wire[], { editor }: Opened, count: number): Promise<void> {
  for (let frame = 0; frame < count; frame++) {
    await settle(wires);
    editor["frameWork"](performance.now());
  }
  await settle(wires);
}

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

async function collected(wires: Wire[], opened: Opened): Promise<void> {
  const search = opened.container.get(PLACEMENT_SEARCH);
  for (let k = 0; k < 3; k++) {
    collectGarbage();
    await frames(wires, opened, 1);
    search.bridgesChanged();
    await frames(wires, opened, 1);
  }
}

function bodyFacts(shapes: SnapShapes, gender: number, lift: number, size = 12): BodyFacts {
  const stud = shapes.intern(0, false, [0], [size], [4]);
  const axis = gender === GENDER_MALE ? AXIS_POS_Y : AXIS_NEG_Y;
  const cos = Math.cos(Math.PI / 6);
  const upright = [1, 0, 0, gender * 100 + 100 + lift, 0, 1, 0, 0, 0, 0, 1, 0];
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

function known(wires: ReadonlyArray<Wire>, opened: Opened, inEngine: () => unknown) {
  const link = opened.container.get(LAYOUT_LINK);
  const session = wires[0]?.session;
  return {
    page: link["registeredByModel"].size,
    models: link["registeredModels"].size,
    bodies: link["registeredBodies"].size,
    workerModels: session?.["models"].size ?? 0,
    workerBodies: session?.["bodies"].size ?? 0,
    engine: inEngine(),
  };
}

it("lets go of the models nothing uses any more, however often track is moved", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires, true);
  const { editor, backend, container } = opened;
  const link = container.get(LAYOUT_LINK);
  const inEngine = engineCopies(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  await frames(wires, opened, 2);
  backend.aim(-STROKE_STUDS * STUD_LDU, 0);
  editor.pointerMove(0, 0);
  await frames(wires, opened, 1);
  editor.dragStart(0, 0);
  for (let step = 1; step <= STROKE_STEPS; step++) {
    backend.aim((-STROKE_STUDS + (2 * STROKE_STUDS * step) / STROKE_STEPS) * STUD_LDU, 0);
    editor.dragMove(0, 0);
    await frames(wires, opened, 1);
  }
  editor.dragEnd(0, 0, 0);
  await frames(wires, opened, 3);
  editor.dropTrackEnd();
  editor.chooseItem(null);
  const moved = async (): Promise<void> => {
    editor.selectAll();
    editor.moveSelectionBy(STUD_LDU, STUD_LDU, 0);
    await frames(wires, opened, 2);
  };
  await moved();
  await collected(wires, opened);
  const atFirst = known(wires, opened, inEngine);
  const made = link["nextId"];
  for (let k = 0; k < MOVES; k++) await moved();
  await collected(wires, opened);

  expect({
    later: known(wires, opened, inEngine),
    made: link["nextId"] - made > atFirst.page,
  }).toEqual({
    later: atFirst,
    made: true,
  });
}, 120_000);

it("lets go of the bodies nothing uses any more, once they stood in the world and were taken away", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { container } = opened;
  const search = container.get(PLACEMENT_SEARCH);
  const shapes = container.get(SNAP_SHAPES);
  const inEngine = engineCopies(wires);
  const placedOnce = async (placement: number): Promise<void> => {
    const facts = bodyFacts(shapes, GENDER_MALE, placement);
    const body = await answered(wires, () => search.body(`body-${placement}`, facts));
    search.add(placement, body, AT_ORIGIN, true);
    await settle(wires);
    search.remove(placement);
    await settle(wires);
  };
  await placedOnce(0);
  await collected(wires, opened);
  const atFirst = known(wires, opened, inEngine);
  for (let placement = 1; placement < BODIES; placement++) await placedOnce(placement);
  await collected(wires, opened);

  expect(known(wires, opened, inEngine)).toEqual(atFirst);
}, 120_000);

it("gives a model registered again a new place once the old one was let go", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { container } = opened;
  const link = container.get(LAYOUT_LINK);
  const search = container.get(PLACEMENT_SEARCH);
  const facts = bodyFacts(container.get(SNAP_SHAPES), GENDER_MALE, 0);
  const model = (): Promise<ModelConnectors> =>
    answered(wires, () => search.model(facts.tables, facts.instances, []));
  const ids = async (): Promise<readonly [number, number]> => {
    const body = await answered(wires, () => search.body("again", facts));
    const made = await model();
    search.add(0, body, AT_ORIGIN, true);
    search.insertFixed(1, made);
    await settle(wires);
    search.remove(0);
    search.removeFixed(1);
    await settle(wires);
    return [link.bodyId(body), link.modelId(made)];
  };
  const [oldBody, oldModel] = await ids();
  for (let k = 0; k < RELEASE_TRIES && link["registeredByModel"].has(oldModel); k++) {
    await collected(wires, opened);
  }
  const kept = await answered(wires, () => search.body("again", facts));
  const twin = await model();
  const twinAgain = await model();
  const newBody = link.bodyId(kept);
  const newModel = link.modelId(twin);
  await collected(wires, opened);
  search.add(0, kept, AT_ORIGIN, true);
  search.insertFixed(1, twinAgain);
  await settle(wires);
  const session = wires[0]?.session;
  const worker = {
    body: session?.["bodies"].has(newBody),
    model: session?.["models"].has(newModel),
  };
  wires[0]?.fail("the layout worker stopped answering");
  await settle(wires);
  const next = wires[1]?.session;

  expect({
    fresh: newBody !== oldBody && newModel !== oldModel,
    shared: link.modelId(twinAgain) === newModel,
    old: [link["registeredByModel"].has(oldModel), session?.["bodies"].has(oldBody)],
    worker,
    replayed: [
      next?.["bodies"].has(newBody),
      next?.["models"].has(newModel),
      next?.["bodies"].has(oldBody),
    ],
    failures: wires.flatMap((wire) => wire.received.filter((reply) => reply.kind === "failed")),
  }).toEqual({
    fresh: true,
    shared: true,
    old: [false, false],
    worker: { body: true, model: true },
    replayed: [true, true, false],
    failures: [],
  });
}, 120_000);

it("tells a replacement layout worker the models used and let go while it started", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { container } = opened;
  const search = container.get(PLACEMENT_SEARCH);
  const shapes = container.get(SNAP_SHAPES);
  const facts = bodyFacts(shapes, GENDER_MALE, 0);
  const usedOnce = async (): Promise<void> => {
    const model = await answered(wires, () => search.model(facts.tables, facts.instances, []));
    wires[0]?.fail("the layout worker stopped answering");
    search.insertFixed(0, model);
    search.removeFixed(0);
  };
  await usedOnce();
  for (let k = 0; k < 3; k++) {
    collectGarbage();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await settle(wires);
  await collected(wires, opened);

  expect({
    workers: wires.length,
    failures: wires.flatMap((wire) => wire.received.filter((reply) => reply.kind === "failed")),
    kept: container.get(LAYOUT_LINK)["keptWhileRecovering"].length,
  }).toEqual({ workers: 2, failures: [], kept: 0 });
}, 120_000);

it("tells a replacement layout worker a new connector shape before the model that uses it", async () => {
  const wires: Wire[] = [];
  const { container } = await editorOn(wires);
  const link = container.get(LAYOUT_LINK);
  const search = container.get(PLACEMENT_SEARCH);
  const shapes = container.get(SNAP_SHAPES);
  const first = bodyFacts(shapes, GENDER_MALE, 0);
  const table = readModelTable(
    await answered(wires, () =>
      link.modelBuild(stageModelTable(first.tables, first.instances, shapes)),
    ),
    first.instances.count,
  );
  wires[0]?.fail("the layout worker stopped answering");
  const facts = bodyFacts(shapes, GENDER_MALE, 1, 13);
  const model = search.model(facts.tables, facts.instances, [], [], table);
  search.insertFixed(0, model);
  await settle(wires);

  expect({
    workers: wires.length,
    failures: wires.flatMap((wire) => wire.received.filter((reply) => reply.kind === "failed")),
    defined: wires[1]?.session?.["models"].has(link.modelId(model)),
  }).toEqual({ workers: 2, failures: [], defined: true });
}, 120_000);

function placedAndRemoved(search: IPlacementSearch, body: PlacementBody): void {
  search.add(0, body, AT_ORIGIN, true);
  search.remove(0);
}

it.each([
  { work: "edits", holding: false, queue: placedAndRemoved },
  { work: "edits", holding: true, queue: placedAndRemoved },
  {
    work: "a question",
    holding: true,
    queue: (search: IPlacementSearch, body: PlacementBody) => {
      expect(() => search.restingOn(body.volumes, AT_ORIGIN, null)).toThrow(LAYOUT_PENDING);
    },
  },
])(
  "sends $work still waiting before letting go of a body they name: held $holding",
  async ({ queue, holding }) => {
    const wires: Wire[] = [];
    const opened = await editorOn(wires);
    const { container } = opened;
    const link = container.get(LAYOUT_LINK);
    const search = container.get(PLACEMENT_SEARCH);
    const facts = bodyFacts(container.get(SNAP_SHAPES), GENDER_MALE, 0);
    const queued = async (): Promise<number> => {
      const body = await answered(wires, () => search.body("brief", facts));
      search.bridgesChanged();
      link.flush();
      await settle(wires);
      if (holding) link.hold();
      queue(search, body);
      return link.bodyId(body);
    };
    const id = await queued();
    for (let k = 0; k < RELEASE_TRIES && !link["forgotten"].includes(id); k++) {
      collectGarbage();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const released = link["forgotten"].includes(id);
    search.bridgesChanged();
    if (holding) link.release();
    link.flush();
    await settle(wires);
    const replies = wires.flatMap((wire) => wire.received);

    expect({
      released,
      workers: wires.length,
      known: wires[0]?.session?.["bodies"].has(id),
      failures: replies.filter(
        (reply) =>
          reply.kind === "failed" ||
          (reply.kind === "answer" && reply.error != null) ||
          (reply.kind === "hovered" && reply.errors != null),
      ),
    }).toEqual({ released: true, workers: 1, known: false, failures: [] });
  },
  120_000,
);
