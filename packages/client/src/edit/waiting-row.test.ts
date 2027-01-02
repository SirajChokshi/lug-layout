import { World } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { Builder, type Parts, type Step } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 180_000;
const COPY_LIMIT_MS = 30_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const PLAIN: Parts = { bricks: [BRICK, ["1 1 20 0 0 1 0 0 0 1 0 0 0 1 3010.dat"]] };
const AXLE = ["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"];
const HOLED_BRICK = ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3701.dat", ...BRICK];
const AXLES: Parts = { bricks: [AXLE, BRICK], placed: HOLED_BRICK };
const KIT_AXLES: Parts = { bricks: [BRICK], kit: AXLE, placed: HOLED_BRICK };
const TABLE = { minX: 320, minZ: 320, maxX: 480, maxZ: 400 };
const PLACED = "placed at 0,0 up 0 turned 0";
const ESCAPE: Step = { kind: "escape" };
const FILL: Step = { kind: "fill tables" };

const builders: Builder[] = [];

afterEach(() => {
  for (const builder of builders.splice(0)) builder.editor.dispose();
  vi.unstubAllGlobals();
});

async function builderWith(parts: Parts): Promise<Builder> {
  const builder = await Builder.start(parts);
  builders.push(builder);
  return builder;
}

function pick(part: number): Step {
  return { kind: "pick", part };
}

function clickAt(x: number, z: number): Step {
  return { kind: "click", x, z };
}

function dragAcross(x: number, toX: number, z = 320, turned = false): Step {
  return { kind: "drag", x, z, toX, toZ: z, turned };
}

function heldOnce(part: number): ReadonlyArray<Step> {
  return [pick(part), { kind: "point", x: 320, z: 320 }, ESCAPE];
}

function rowOf(part: number): ReadonlyArray<string> {
  return [320, 400, 480].map((x) => `part ${part} at ${x},320 up 0 turned 0`);
}

async function rowWaitingForCopy(parts: Parts, part = 0): Promise<Builder> {
  const builder = await builderWith(parts);
  builder.hold();
  builder.act(pick(part));
  builder.act(dragAcross(320, 480));
  await builder.giveUntilRowWaits();
  return builder;
}

const CASES: ReadonlyArray<{
  readonly name: string;
  readonly parts: Parts;
  readonly part: number;
  readonly quick: ReadonlyArray<Step>;
  readonly layout: ReadonlyArray<string>;
}> = [
  {
    name: "a row of my axles dragged out and turned as soon as I pick one, then a brick",
    parts: AXLES,
    part: 0,
    quick: [pick(0), dragAcross(320, 400, 320, true), pick(1), clickAt(0, 640)],
    layout: [
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 360,320 up 0 turned 1",
      "part 0 at 400,320 up 0 turned 1",
      "part 1 at 0,640 up 0 turned 0",
      PLACED,
    ],
  },
  {
    name: "a row of my axles dragged out just before Escape, then a brick placed and undone",
    parts: AXLES,
    part: 0,
    quick: [pick(0), dragAcross(320, 480), ESCAPE, pick(1), clickAt(0, 640), { kind: "undo" }],
    layout: [...rowOf(0), PLACED],
  },
  {
    name: "a row of my axles dragged out from a hole as soon as I pick one",
    parts: AXLES,
    part: 0,
    quick: [pick(0), dragAcross(20, 200, 0)],
    layout: ["part 0 at 100,0 up 0 turned 0", "part 0 at 180,0 up 0 turned 0", PLACED],
  },
  {
    name: "a row of an axle out of my kit dragged out as soon as I pick it again, then a brick",
    parts: KIT_AXLES,
    part: 1,
    quick: [pick(1), dragAcross(320, 480), pick(0), clickAt(0, 640)],
    layout: ["part 0 at 0,640 up 0 turned 0", ...rowOf(1), PLACED],
  },
];

it.each(CASES.map((each) => [each.name, each] as const))(
  "keeps %s when the layout worker answers only after the last click",
  async (_name, { parts, part, quick, layout }) => {
    const builder = await builderWith(parts);
    await builder.patiently(heldOnce(part));
    await builder.quickly(quick);

    expect(builder.layout()).toEqual(layout);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["my axles", AXLES, 0],
  ["an axle out of my kit", KIT_AXLES, 1],
] as const)(
  "lays the copy of %s a patient drag lays when I drag a row out the first time I pick one",
  async (_of, parts, part) => {
    const row = [pick(part), dragAcross(320, 480)];
    const patient = await builderWith(parts);
    await patient.patiently(row);
    const quick = await builderWith(parts);
    await quick.quickly(row);

    expect(quick.layout()).toEqual([...rowOf(part), PLACED]);
    expect(quick.copies()).toEqual(patient.copies());
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["my axles", AXLES, 0],
  ["an axle out of my kit", KIT_AXLES, 1],
] as const)(
  "lays the row of %s I drag out slowly right after picking one",
  async (_of, parts, part) => {
    const builder = await builderWith(parts);
    builder.act(pick(part));
    const press = builder.press(320, 320);
    await builder.settled();
    press.move(480, 320);
    await builder.settled();
    press.release(480, 320);
    await builder.settled();

    expect(builder.layout()).toEqual([...rowOf(part), PLACED]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "runs what I press while a row waits for its copy after that row",
  async () => {
    const builder = await rowWaitingForCopy(AXLES);
    for (const step of [
      { kind: "grid" },
      { kind: "turn", direction: 1 },
      clickAt(0, 640),
      pick(1),
      clickAt(640, 640),
    ] satisfies Step[])
      builder.act(step);
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 0,640 up 0 turned 1",
      ...rowOf(0),
      "part 1 at 640,640 up 0 turned 0",
      PLACED,
    ]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["my axles", { bricks: [BRICK, AXLE] }],
  ["an axle out of my kit", { bricks: [BRICK], kit: AXLE }],
] as const)(
  "holds the paste I asked for after putting down %s whose row waits for its copy",
  async (_of, parts) => {
    const builder = await builderWith(parts);
    await builder.patiently([pick(0), clickAt(0, 0), ESCAPE, clickAt(0, 0), { kind: "copy" }]);
    await builder.quickly([pick(1), dragAcross(320, 480), ESCAPE, { kind: "paste" }]);

    expect({ layout: builder.layout(), held: builder.editor.snapshot().gesture?.kind }).toEqual({
      layout: ["part 0 at 0,0 up 0 turned 0", ...rowOf(1)],
      held: "paste",
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps the placement mode a row of my axles was pressed in when I hold Alt right after",
  async () => {
    const builder = await builderWith(AXLES);
    builder.hold();
    builder.act(pick(0));
    builder.act(dragAcross(0, 160, -30));
    builder.editor.setPlacementModeOverride(true);
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 0,-40 up 0 turned 0",
      "part 0 at 160,-40 up 0 turned 0",
      "part 0 at 80,-40 up 0 turned 0",
      PLACED,
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "shows the brick turned when I press R with the mouse button still down on it",
  async () => {
    const builder = await builderWith(PLAIN);
    await builder.patiently([pick(0)]);
    const press = builder.press(640, 0);
    await builder.settled();
    await builder.patiently([{ kind: "turn", direction: 1 }]);
    const shown = builder.editor["query"].placement?.pose.rot;
    press.release(640, 0);
    await builder.settled();

    expect({ shown, layout: builder.layout() }).toEqual({
      shown: 1,
      layout: ["part 0 at 640,0 up 0 turned 1"],
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "puts a brick at the keyboard cursor with the mouse button still down somewhere else",
  async () => {
    const builder = await builderWith(PLAIN);
    const { editor } = builder;
    await builder.patiently([pick(0)]);
    builder.press(320, 320);
    await builder.settled();
    editor.inOrder(() =>
      editor.aimKeyboard({ kind: "keyboard-step", cell: { x: 0, z: 640 }, dx: 0, dz: 0 }),
    );
    editor.inOrder(() => editor.commitKeyboard(0), false, "click");
    await builder.settled();

    expect(builder.layout()).toEqual(["part 0 at 0,640 up 0 turned 0"]);
  },
  TEST_TIMEOUT_MS,
);

async function framesUntil(builder: Builder, done: () => boolean, missing: string) {
  const until = performance.now() + COPY_LIMIT_MS;
  while (!done()) {
    if (performance.now() > until) throw new Error(missing);
    await builder.passFrames(1);
  }
}

function holdCopies(builder: Builder, kit: boolean) {
  const { editor } = builder;
  const copy = Promise.withResolvers<void>();
  const state = { asked: false };
  const hold = (): Promise<void> => {
    state.asked = true;
    return copy.promise;
  };
  if (kit) {
    const tables = editor["connectorTables"];
    const load = tables.load.bind(tables);
    const held = builder.item(0);
    vi.spyOn(tables, "load").mockImplementation(async (part) => {
      if (part.id !== held && part.id === editor.snapshot().pendingItem) await hold();
      return load(part);
    });
  } else {
    const session = editor["session"];
    const add = session.addFrameVariant.bind(session);
    vi.spyOn(session, "addFrameVariant").mockImplementation(async (...wanted) => {
      await hold();
      return add(...wanted);
    });
  }
  return {
    asked: () => framesUntil(builder, () => state.asked, "no copy was asked for"),
    finish: () => copy.resolve(),
  };
}

it.each([
  ["my axle", { bricks: [AXLE] }, false],
  ["an axle out of my kit", { bricks: [], kit: AXLE }, true],
] as const)(
  "places %s with Enter while the mouse button is down and its copy is still being made",
  async (_of, parts, kit) => {
    const builder = await builderWith(parts);
    const copy = holdCopies(builder, kit);
    builder.act(pick(0));
    await framesUntil(builder, () => builder.editor["active"] !== null, "nothing was held");
    if (!kit) {
      builder.act({ kind: "point", x: 320, z: 320 });
      await copy.asked();
    }
    const press = builder.press(320, 320);
    if (kit) press.move(480, 320);
    await copy.asked();
    builder.key("ArrowRight");
    await builder.passFrames(20);
    builder.key("Enter");
    await builder.passFrames(20);
    copy.finish();
    await builder.settled();
    press.release(kit ? 480 : 320, 320);
    await builder.settled();

    expect(builder.layout()).toEqual(["part 0 at 320,320 up 0 turned 0"]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "undoes the first row of a world when I press Ctrl+Z while it waits for its copy",
  async () => {
    const builder = await rowWaitingForCopy({ bricks: [AXLE] });
    builder.key("z", true);
    await builder.give();

    expect(builder.layout()).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "lays no row that waited for its copy once the world has become read-only",
  async () => {
    const builder = await rowWaitingForCopy(AXLES);
    const session = builder.editor["session"];
    const view = session.view.bind(session);
    vi.spyOn(session, "view").mockImplementation(() => ({ ...view(), readOnly: true }));
    builder.editor["sessionChanged"]();
    await builder.give();

    expect(builder.editor.snapshot().readOnly).toBe(true);
    expect(builder.layout()).toEqual([PLACED]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "places the axle I clicked after a row that waited for its copy and then fails",
  async () => {
    const builder = await rowWaitingForCopy(AXLES);
    builder.act(clickAt(0, 640));
    const raised = builder.failNext("commitFill");
    await builder.give();

    expect(raised).toHaveLength(1);
    expect(builder.layout()).toEqual(["part 0 at 0,640 up 0 turned 0", PLACED]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "takes down the row that waited for its copy and then fails, and fills a table after it",
  async () => {
    const builder = await rowWaitingForCopy(AXLES);
    builder.failNext("commitFill");
    await builder.give();
    const { fillDraft } = builder.editor.snapshot();
    builder.plan.drawTable(TABLE);
    await builder.settled();
    await builder.patiently([FILL]);

    expect(fillDraft).toBeNull();
    expect(builder.layout()).toContain("part 0 at 440,380 up 0 turned 0");
  },
  TEST_TIMEOUT_MS,
);

it(
  "places my next brick after the copy of a row I dragged out can't be loaded",
  async () => {
    const builder = await builderWith(KIT_AXLES);
    const tables = builder.editor["connectorTables"];
    const load = tables.load.bind(tables);
    const failing = vi.spyOn(tables, "load").mockImplementation(async (part) => {
      if (part.id === builder.editor.snapshot().pendingItem) throw new Error("the network is down");
      return load(part);
    });
    builder.hold();
    builder.act(pick(1));
    builder.act(dragAcross(320, 480));
    await builder.giveUntilRowWaits();
    builder.act(pick(0));
    builder.act(clickAt(0, 640));
    await builder.give();
    failing.mockRestore();

    expect(builder.layout()).toEqual(["part 0 at 0,640 up 0 turned 0", PLACED]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["my axles", AXLES],
  ["bricks", PLAIN],
] as const)(
  "fills a table in the world that opens while a row of %s I dragged out waits",
  async (_of, parts) => {
    const builder = await builderWith(parts);
    builder.hold();
    builder.act(pick(0));
    builder.act(dragAcross(320, 480));
    if (parts === AXLES) await builder.giveUntilRowWaits();
    builder.editor["replaceWorld"](
      {
        world: new World(),
        handles: [],
        consists: [],
        unresolved: [],
        unresolvedTrack: [],
        unresolvedConsists: [],
      },
      "opened",
    );
    await builder.give();
    builder.plan.drawTable(TABLE);
    await builder.patiently([pick(1), FILL]);

    expect(builder.layout()).toContain("part 1 at 360,380 up 0 turned 0");
  },
  TEST_TIMEOUT_MS,
);
