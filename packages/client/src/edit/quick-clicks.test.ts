import { World } from "@brr/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Builder, type Parts, type Step } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 180_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const SUITCASE = ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 4449.dat"];
const ROAD = ["1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat"];
const PLAIN: Parts = {
  bricks: [
    BRICK,
    ["1 1 20 0 0 1 0 0 0 1 0 0 0 1 3010.dat"],
    ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"],
  ],
};
const OWN: Parts = { bricks: [SUITCASE, BRICK] };
const AXLE = ["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"];
const HOLED_BRICK = ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3701.dat", ...BRICK];
const AXLES: Parts = { bricks: [AXLE, BRICK], placed: HOLED_BRICK };
const KIT_AXLES: Parts = { bricks: [BRICK], kit: AXLE, placed: HOLED_BRICK };
const PINS: Parts = {
  bricks: [["1 0 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat"], BRICK],
  placed: [
    "1 0 0 -8 0 1 0 0 0 1 0 0 0 1 3031.dat",
    "1 4 0 -32 0 0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107 3700.dat",
  ],
};
const TRACK: Parts = {
  bricks: [BRICK],
  items: ["track-piece:ldraw:74746", "track-piece:ldraw:53400", "track:ldraw:74746"],
};
const ROADS: Parts = { bricks: [ROAD], items: ["ldraw:44336p04@72"] };
const TURN: Step = { kind: "turn", direction: 1 };
const ESCAPE: Step = { kind: "escape" };
const UNDO: Step = { kind: "undo" };
const REDO: Step = { kind: "redo" };
const SHOW: Step = { kind: "show" };
const DELETE: Step = { kind: "delete" };
const NUDGE: Step = { kind: "nudge" };
const FILL: Step = { kind: "fill tables" };
const GRID: Step = { kind: "grid" };
const PLAN_VIEW: Step = { kind: "plan view" };
const ENTER: Step = { kind: "enter" };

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

function clickAt(x: number, z = 0): Step {
  return { kind: "click", x, z };
}

function pointAt(x: number, z = 0): Step {
  return { kind: "point", x, z };
}

function dragAcross(x: number, toX: number, turned = false): Step {
  return { kind: "drag", x, z: 320, toX, toZ: 320, turned };
}

function pick(part: number): Step {
  return { kind: "pick", part };
}

function pickWithKeys(part: number): Step {
  return { kind: "keyboard pick", part };
}

function cursorTo(x: number, z = 0): Step {
  return { kind: "keyboard cursor", x, z };
}

const PUT_DOWN: ReadonlyArray<Step> = [pick(0), { kind: "point", x: 320, z: 320 }, ESCAPE];

interface Case {
  readonly name: string;
  readonly parts: Parts;
  readonly held: ReadonlyArray<Step>;
  readonly quick: ReadonlyArray<Step>;
  readonly loading?: boolean;
  readonly layout: ReadonlyArray<string>;
}

const CASES: ReadonlyArray<Case> = [
  {
    name: "a brick turned, placed, turned again and placed twice",
    parts: PLAIN,
    held: [pick(0)],
    quick: [TURN, clickAt(0), TURN, clickAt(320), clickAt(640)],
    layout: [
      "part 0 at 0,0 up 0 turned 1",
      "part 0 at 320,0 up 0 turned 2",
      "part 0 at 640,0 up 0 turned 2",
    ],
  },
  {
    name: "my suitcase placed three times, turned, and placed twice while it's still loading",
    parts: OWN,
    held: [],
    quick: [pick(0), clickAt(0), clickAt(320), clickAt(640), TURN, clickAt(960), clickAt(1280)],
    loading: true,
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 1280,0 up 0 turned 1",
      "part 0 at 320,0 up 0 turned 0",
      "part 0 at 640,0 up 0 turned 0",
      "part 0 at 960,0 up 0 turned 1",
    ],
  },
  {
    name: "a part turned while it's still loading, picked while another one was",
    parts: OWN,
    held: [],
    quick: [pick(0), pick(1), TURN, clickAt(0), clickAt(320)],
    loading: true,
    layout: ["part 1 at 0,0 up 0 turned 1", "part 1 at 320,0 up 0 turned 1"],
  },
  {
    name: "a part clicked twice while it's still loading, then another one",
    parts: OWN,
    held: [],
    quick: [pick(0), clickAt(0), clickAt(320), pick(1), clickAt(640)],
    loading: true,
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 320,0 up 0 turned 0",
      "part 1 at 640,0 up 0 turned 0",
    ],
  },
  {
    name: "a brick placed just before Escape",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(320), ESCAPE, clickAt(640)],
    layout: ["part 0 at 0,0 up 0 turned 0", "part 0 at 320,0 up 0 turned 0"],
  },
  {
    name: "my suitcase placed at four spots, turned before the last",
    parts: OWN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(320), clickAt(640), TURN, clickAt(960)],
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 320,0 up 0 turned 0",
      "part 0 at 640,0 up 0 turned 0",
      "part 0 at 960,0 up 0 turned 1",
    ],
  },
  {
    name: "two bricks undone, one of them redone, and a turned one placed",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(320), UNDO, UNDO, REDO, TURN, clickAt(640)],
    layout: ["part 0 at 0,0 up 0 turned 0", "part 0 at 640,0 up 0 turned 1"],
  },
  {
    name: "my suitcase placed just before I show another part from the Checks panel",
    parts: OWN,
    held: [pick(0)],
    quick: [clickAt(0), SHOW],
    layout: ["part 0 at 0,0 up 0 turned 0"],
  },
  {
    name: "a row of turned bricks dragged out after another one was placed",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), TURN, dragAcross(320, 400)],
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 360,320 up 0 turned 1",
      "part 0 at 400,320 up 0 turned 1",
    ],
  },
  {
    name: "a row of bricks turned while I drag it out after another one was placed",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), dragAcross(320, 400, true)],
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 360,320 up 0 turned 1",
      "part 0 at 400,320 up 0 turned 1",
    ],
  },
  {
    name: "my suitcase placed before I drag out a turned row of them",
    parts: OWN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(640), TURN, dragAcross(320, 400)],
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 360,320 up 0 turned 1",
      "part 0 at 400,320 up 0 turned 1",
      "part 0 at 640,0 up 0 turned 0",
    ],
  },
  {
    name: "a row of my axles dragged out and turned as soon as I pick one, then a brick",
    parts: AXLES,
    held: PUT_DOWN,
    quick: [pick(0), dragAcross(320, 400, true), pick(1), clickAt(0, 640)],
    layout: [
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 360,320 up 0 turned 1",
      "part 0 at 400,320 up 0 turned 1",
      "part 1 at 0,640 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ],
  },
  {
    name: "a row of my axles dragged out just before Escape, then a brick placed and undone",
    parts: AXLES,
    held: PUT_DOWN,
    quick: [pick(0), dragAcross(320, 480), ESCAPE, pick(1), clickAt(0, 640), UNDO],
    layout: [
      "part 0 at 320,320 up 0 turned 0",
      "part 0 at 400,320 up 0 turned 0",
      "part 0 at 480,320 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ],
  },
  {
    name: "a row of my axles dragged out from a hole as soon as I pick one",
    parts: AXLES,
    held: PUT_DOWN,
    quick: [pick(0), { kind: "drag", x: 20, z: 0, toX: 200, toZ: 0, turned: false }],
    layout: [
      "part 0 at 100,0 up 0 turned 0",
      "part 0 at 180,0 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ],
  },
  {
    name: "a row of an axle out of my kit dragged out as soon as I pick it, then a brick",
    parts: KIT_AXLES,
    held: PUT_DOWN,
    quick: [pick(1), dragAcross(320, 480), pick(0), clickAt(0, 640)],
    layout: [
      "part 0 at 0,640 up 0 turned 0",
      "part 1 at 320,320 up 0 turned 0",
      "part 1 at 400,320 up 0 turned 0",
      "part 1 at 480,320 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ],
  },
  {
    name: "a row of my axles dragged out just before I change the fill grid",
    parts: AXLES,
    held: PUT_DOWN,
    quick: [pick(0), dragAcross(320, 480), GRID],
    layout: [
      "part 0 at 320,320 up 0 turned 0",
      "part 0 at 400,320 up 0 turned 0",
      "part 0 at 480,320 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ],
  },
  {
    name: "a brick placed with Enter right after a click and picking it with the keyboard",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(320), pickWithKeys(1), ENTER],
    layout: ["part 0 at 320,0 up 0 turned 0", "part 1 at 320,0 up 3 turned 0"],
  },
  {
    name: "my suitcase placed with Enter right after picking it with the keyboard, and again further on",
    parts: OWN,
    held: [pickWithKeys(1)],
    quick: [cursorTo(320), ENTER, pickWithKeys(0), ENTER, cursorTo(640), ENTER],
    loading: true,
    layout: [
      "part 0 at 0,160 up 0 turned 0",
      "part 0 at 640,0 up 0 turned 0",
      "part 1 at 320,0 up 0 turned 0",
    ],
  },
  {
    name: "a track piece laid just before I open the plan view",
    parts: TRACK,
    held: [pick(1)],
    quick: [clickAt(0), clickAt(640), PLAN_VIEW],
    layout: [
      "ldraw:74746 at 0,0,0,0,0,0,0,0 up 0 heading 0",
      "ldraw:74746 at 16,0,0,0,0,0,0,0 up 0 heading 0",
    ],
  },
  {
    name: "a track piece laid as my first click, and a brick placed on it",
    parts: TRACK,
    held: [],
    quick: [pick(1), clickAt(640, 640), pick(0), clickAt(640, 640)],
    layout: ["ldraw:74746 at 32,0,0,0,32,0,0,0 up 0 heading 0", "part 0 at 640,640 up 1 turned 0"],
  },
  {
    name: "a table filled with bricks turned after another one was placed",
    parts: { ...PLAIN, table: { minX: 320, minZ: 320, maxX: 480, maxZ: 400 } },
    held: [pick(0)],
    quick: [clickAt(0), TURN, FILL],
    layout: [
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 340,360 up 0 turned 1",
      "part 0 at 380,360 up 0 turned 1",
      "part 0 at 420,360 up 0 turned 1",
      "part 0 at 460,360 up 0 turned 1",
    ],
  },
  {
    name: "a brick placed twice before Escape and Delete",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(320), ESCAPE, clickAt(320), DELETE],
    layout: ["part 0 at 0,0 up 0 turned 0"],
  },
  {
    name: "two bricks placed just before I select everything and move it",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(320), ESCAPE, { kind: "select all" }, NUDGE],
    layout: ["part 0 at 20,0 up 0 turned 0", "part 0 at 340,0 up 0 turned 0"],
  },
  {
    name: "a brick placed just before I step to it and move it",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), ESCAPE, { kind: "select next" }, NUDGE],
    layout: ["part 0 at 20,0 up 0 turned 0"],
  },
  {
    name: "a line of track I draw and the next piece I click in its preview",
    parts: TRACK,
    held: [pick(3)],
    quick: [{ kind: "drag", x: 0, z: 640, toX: 200, toZ: 640, turned: false }, clickAt(640, 640)],
    layout: [
      "ldraw:74746 at 0,0,0,0,32,0,0,0 up 0 heading 0",
      "ldraw:74746 at 16,0,0,0,32,0,0,0 up 0 heading 0",
    ],
  },
  {
    name: "an area of road plates beside the two its first one lies between",
    parts: ROADS,
    held: [pick(1), clickAt(0), clickAt(640), clickAt(640, 640)],
    quick: [{ kind: "drag", x: 320, z: -640, toX: 320, toZ: 0, turned: false }],
    layout: [
      "part 1 at 0,-640 up 0 turned 0",
      "part 1 at 0,0 up 0 turned 0",
      "part 1 at 640,0 up 0 turned 0",
      "part 1 at 640,640 up 0 turned 0",
    ],
  },
  {
    name: "a road plate I click after turning the one before it in a drag, just before I move on beside it",
    parts: ROADS,
    held: [pick(0)],
    quick: [
      clickAt(0),
      { kind: "drag", x: -320, z: 320, toX: -120, toZ: 320, turned: true },
      clickAt(320, -640),
      { kind: "point", x: 200, z: -640 },
    ],
    layout: ["part 0 at 0,-640 up 0 turned 1", "part 0 at 0,0 up 0 turned 1"],
  },
  {
    name: "a track switch turned round to join the one laid just before it",
    parts: TRACK,
    held: [pick(2)],
    quick: [clickAt(640, 640), TURN, clickAt(640, 640), clickAt(960, 640)],
    layout: [
      "ldraw:53400 at 32,0,0,-40,72,0,0,0 up 0 heading 15",
      "ldraw:53400 at 32,0,0,0,32,0,0,0 up 0 heading 0",
    ],
  },
  {
    name: "track drawn on beside a join I made just before",
    parts: TRACK,
    held: [pick(3)],
    quick: [
      { kind: "drag", x: 320, z: 0, toX: 640, toZ: 160, turned: false },
      clickAt(640),
      { kind: "drag", x: 640, z: 0, toX: 960, toZ: 160, turned: false },
    ],
    layout: [
      "ldraw:74746 at 16,0,0,0,40,-40,0,0 up 0 heading 1",
      "ldraw:74746 at 16,16,0,0,40,-40,0,0 up 0 heading 1",
      "ldraw:74747 at 16,0,0,0,0,0,0,0 up 0 heading 0",
    ],
  },
];

it.each(CASES.map((each) => [each.name, each] as const))(
  "keeps %s when the layout worker answers only after the last click",
  async (_name, { parts, held, quick, loading = false, layout }) => {
    const builder = await builderWith(parts);
    for (const step of held) {
      builder.act(step);
      await builder.settled();
    }
    const before = builder.layout();
    builder.hold({ loading });
    for (const step of quick) builder.act(step);
    const placedAtOnce = builder.layout();
    await builder.give();

    expect({ placedAtOnce, layout: builder.layout() }).toEqual({
      placedAtOnce: before,
      layout,
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "lays the next piece of track when I rest on its preview and click it slowly",
  async () => {
    const builder = await builderWith(TRACK);
    builder.act(pick(3));
    await builder.dragSlowly({ kind: "drag", x: 0, z: 640, toX: 200, toZ: 640, turned: false });
    builder.act(pointAt(640, 640));
    await builder.settled();
    await builder.dragSlowly({ kind: "drag", x: 640, z: 640, toX: 640, toZ: 640, turned: false });

    expect(builder.layout()).toEqual([
      "ldraw:74746 at 0,0,0,0,32,0,0,0 up 0 heading 0",
      "ldraw:74746 at 16,0,0,0,32,0,0,0 up 0 heading 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "puts a pin back into the angled hole it was just undone from",
  async () => {
    const builder = await builderWith(PINS);
    for (const step of [pick(0), clickAt(8)]) {
      builder.act(step);
      await builder.settled();
    }
    const placed = builder.layout();
    builder.act(UNDO);
    await builder.settled();
    const undone = builder.layout();
    builder.act(clickAt(8));
    await builder.settled();

    expect(undone).toEqual(["placed at 0,0 up 0 turned 0"]);
    expect(placed).toHaveLength(undone.length + 1);
    expect(builder.layout()).toEqual(placed);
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
    await builder.dragSlowly({ kind: "drag", x: 320, z: 320, toX: 480, toZ: 320, turned: false });

    expect(builder.layout()).toEqual([
      `part ${part} at 320,320 up 0 turned 0`,
      `part ${part} at 400,320 up 0 turned 0`,
      `part ${part} at 480,320 up 0 turned 0`,
      "placed at 0,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["assist", []],
  ["precise", [{ kind: "mode" }]],
] satisfies ReadonlyArray<readonly [string, ReadonlyArray<Step>]>)(
  "leaves no gap in a row of my turned axles dragged out in %s mode after one passed a hole",
  async (_placement, before) => {
    const builder = await builderWith(AXLES);
    const steps: ReadonlyArray<Step> = [
      pick(0),
      TURN,
      { kind: "point", x: 20, z: 0 },
      ...before,
      { kind: "point", x: 320, z: 320 },
      { kind: "drag", x: 320, z: 320, toX: 320, toZ: 480, turned: false },
    ];
    for (const step of steps) {
      builder.act(step);
      await builder.settled();
    }

    expect(builder.layout()).toEqual([
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 320,400 up 0 turned 1",
      "part 0 at 320,480 up 0 turned 1",
      "placed at 0,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["bricks", PLAIN],
  ["my suitcases", OWN],
])(
  "puts %s on the layer each click was made on, though I pick other layers before they're placed",
  async (_name, parts) => {
    const builder = await builderWith(parts);
    const { layers } = builder;
    const base = layers.activeLayer();
    const upper = layers.create("Upper", "parts");
    const locked = layers.create("Locked", "parts");
    if (!upper.ok || !locked.ok) throw new Error("the layers weren't made");
    layers.setLocked(locked.value, true);
    layers.setActiveLayer(base);
    builder.act(pick(0));
    await builder.settled();
    builder.hold();
    builder.act(clickAt(0));
    layers.setActiveLayer(upper.value);
    builder.act(clickAt(320));
    layers.setActiveLayer(locked.value);
    builder.act(clickAt(640));
    await builder.give();

    expect(builder.layersInUse().toSorted()).toEqual(["0 on Parts", "320 on Upper"]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["bricks", PLAIN, false],
  ["my suitcases", OWN, false],
  ["my suitcases that are still loading", OWN, true],
])(
  "doesn't say my world is saved while I wait for %s I clicked",
  async (_name, parts, loading) => {
    const builder = await builderWith({ ...parts, stored: true });
    const saved = (): unknown => {
      const { unsavedEdits, world } = builder.editor.snapshot();
      return { unsavedEdits, save: world?.save };
    };
    const untilSaved = (): Promise<void> =>
      vi.waitFor(() => expect(saved()).toEqual({ unsavedEdits: false, save: "saved" }), 10_000);
    if (!loading) builder.act(pick(0));
    await builder.settled();
    await untilSaved();
    builder.hold({ loading });
    if (loading) builder.act(pick(0));
    builder.act(clickAt(0));
    const whileWaiting = saved();
    await builder.give();
    await untilSaved();

    expect({ whileWaiting, layout: builder.layout() }).toEqual({
      whileWaiting: { unsavedEdits: true, save: "saving" },
      layout: ["part 0 at 0,0 up 0 turned 0"],
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "says my world is saved again once Escape takes back a click that waits for its part",
  async () => {
    const builder = await builderWith({ ...OWN, stored: true });
    const saves = (): string | undefined => builder.editor.snapshot().world?.save;
    await vi.waitFor(() => expect(saves()).toBe("saved"), 10_000);
    builder.hold({ loading: true });
    builder.act(pick(0));
    builder.act(clickAt(0));
    const waiting = saves();
    builder.act(ESCAPE);

    await vi.waitFor(() => expect(saves()).toBe("saved"), 10_000);

    expect({ waiting, unsaved: builder.editor.snapshot().unsavedEdits }).toEqual({
      waiting: "saving",
      unsaved: false,
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "places another axle just like the one in a hole when I ask for more in precise placement",
  async () => {
    const builder = await builderWith(AXLES);
    const steps: ReadonlyArray<Step> = [
      pick(0),
      TURN,
      clickAt(20),
      ESCAPE,
      clickAt(20, -50),
      { kind: "mode" },
      { kind: "place more" },
      clickAt(320, 320),
    ];
    for (const step of steps) {
      builder.act(step);
      await builder.settled();
    }

    expect([...builder.editor.placedModels.values()].toSorted()).toEqual([1, 2]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "leaves no gap in a row like the axle in a hole of the world I reopened",
  async () => {
    const before = await builderWith(AXLES);
    for (const step of [pick(0), TURN, clickAt(20), ESCAPE]) {
      before.act(step);
      await before.settled();
    }
    const { bytes } = await before.editor.exportWorld();
    const after = await builderWith({ bricks: [BRICK] });
    expect(await after.editor.importWorld(bytes)).toBe(true);
    await after.settled();
    const steps: ReadonlyArray<Step> = [
      clickAt(20, -50),
      { kind: "place more" },
      { kind: "point", x: 320, z: 320 },
      { kind: "drag", x: 320, z: 320, toX: 320, toZ: 480, turned: false },
    ];
    for (const step of steps) {
      after.act(step);
      await after.settled();
    }

    const spots = after.layout().map((placed) => placed.slice(placed.indexOf("at ")));
    expect(spots).toEqual([
      "at 0,0 up 0 turned 0",
      "at 20,-20 up 4 turned 1",
      "at 320,320 up 0 turned 1",
      "at 320,400 up 0 turned 1",
      "at 320,480 up 0 turned 1",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "shows the brick turned when I press R with the mouse button still down on it",
  async () => {
    const builder = await builderWith(PLAIN);
    builder.act(pick(0));
    await builder.settled();
    const press = builder.press(640, 0);
    await builder.settled();
    builder.act(TURN);
    await builder.settled();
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
    builder.act(pick(0));
    await builder.settled();
    builder.press(320, 320);
    await builder.settled();
    editor.aimKeyboard({ kind: "keyboard-step", cell: { x: 0, z: 640 }, dx: 0, dz: 0 });
    editor.commitKeyboard(0);
    await builder.settled();

    expect(builder.layout()).toEqual(["part 0 at 0,640 up 0 turned 0"]);
  },
  TEST_TIMEOUT_MS,
);

const WAITING_ROWS: ReadonlyArray<readonly [string, Parts]> = [
  ["my axles", AXLES],
  ["bricks", PLAIN],
];

it.each(WAITING_ROWS)(
  "lays no row of %s I just dragged out once the world has become read-only",
  async (_of, parts) => {
    const builder = await builderWith(parts);
    const before = builder.layout();
    builder.hold();
    builder.act(pick(0));
    builder.act(dragAcross(320, 480));
    if (parts === AXLES) await builder.giveUntilRowWaits();
    builder.editor["update"]({ readOnly: true });
    await builder.give();

    expect(builder.layout()).toEqual(before);
  },
  TEST_TIMEOUT_MS,
);

describe.each([
  ["late", false],
  ["while the click still waits", true],
] as const)("a part out of my kit that loads %s", (_when, early) => {
  it.each([
    { after: "a brick and Escape", quick: [clickAt(0, 640), ESCAPE], meanwhile: [], hand: 1 },
    { after: "a row of bricks", quick: [dragAcross(320, 480)], meanwhile: [], hand: 1 },
    {
      after: "a brick, before another brick",
      quick: [clickAt(0, 640)],
      meanwhile: [pick(0)],
      hand: 0,
    },
  ] satisfies ReadonlyArray<{
    readonly after: string;
    readonly quick: ReadonlyArray<Step>;
    readonly meanwhile: ReadonlyArray<Step>;
    readonly hand: number;
  }>)(
    "leaves the last part I picked in hand when it was picked after $after",
    async ({ quick, meanwhile, hand }) => {
      const builder = await builderWith(KIT_AXLES);
      builder.act(pick(0));
      await builder.settled();
      builder.hold();
      for (const step of quick) builder.act(step);
      const piece = builder.pickWhileItLoads();
      for (const step of meanwhile) builder.act(step);
      if (early) await piece.arrives();
      await builder.give();
      if (!early) await piece.arrives();
      await builder.settled();
      builder.act(clickAt(0, 1280));
      await builder.settled();

      expect(builder.layout()).toContain(`part ${hand} at 0,1280 up 0 turned 0`);
    },
    TEST_TIMEOUT_MS,
  );
});

it(
  "places the axle I clicked after a row that waited for its copy and then fails",
  async () => {
    const builder = await builderWith(AXLES);
    builder.hold();
    builder.act(pick(0));
    builder.act(dragAcross(320, 480));
    await builder.giveUntilRowWaits();
    builder.act(clickAt(0, 640));
    const raised = builder.failNext("commitFill");
    await builder.give();

    expect(raised).toHaveLength(1);
    expect(builder.layout()).toEqual([
      "part 0 at 0,640 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "takes down the row that waited for its copy and then fails, and fills a table after it",
  async () => {
    const builder = await builderWith(AXLES);
    builder.hold();
    builder.act(pick(0));
    builder.act(dragAcross(320, 480));
    await builder.giveUntilRowWaits();
    builder.failNext("commitFill");
    await builder.give();
    const { fillDraft } = builder.editor.snapshot();
    builder.plan.drawTable({ minX: 320, minZ: 320, maxX: 480, maxZ: 400 });
    await builder.settled();
    builder.act(FILL);
    await builder.settled();

    expect(fillDraft).toBeNull();
    expect(builder.layout()).toContain("part 0 at 440,380 up 0 turned 0");
  },
  TEST_TIMEOUT_MS,
);

it(
  "gives back the brick I picked just before I dragged another part in",
  async () => {
    const builder = await builderWith(PLAIN);
    builder.act(pick(0));
    await builder.settled();
    builder.hold();
    const quick: ReadonlyArray<Step> = [
      clickAt(0, 640),
      pick(1),
      { kind: "drag in", part: 2, x: 0, z: 1280 },
      clickAt(640, 640),
    ];
    for (const step of quick) builder.act(step);
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 0,640 up 0 turned 0",
      "part 1 at 640,640 up 0 turned 0",
      "part 2 at 0,1280 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

describe.each([
  ["before", true],
  ["after", false],
] as const)(
  "a part of my kit dragged in, loaded %s the click before it is placed",
  (_when, first) => {
    it.each([
      ["a brick", [], ["part 0 at 0,1280 up 0 turned 0"]],
      ["a brick and Escape", [ESCAPE], []],
    ] satisfies ReadonlyArray<readonly [string, ReadonlyArray<Step>, ReadonlyArray<string>]>)(
      "lands where I dropped it after %s, and then gives back what I held",
      async (_after, more, next) => {
        const builder = await builderWith(KIT_AXLES);
        builder.act(pick(0));
        await builder.settled();
        builder.hold();
        for (const step of [clickAt(0, 640), ...more]) builder.act(step);
        const piece = builder.dragInWhileItLoads(320, 640);
        if (first) await piece.arrives();
        else await builder.give();
        if (!first) await piece.arrives();
        builder.act(clickAt(0, 1280));
        await builder.give();

        expect(builder.layout()).toEqual([
          ...next,
          "part 0 at 0,640 up 0 turned 0",
          "part 1 at 320,640 up 0 turned 0",
          "placed at 0,0 up 0 turned 0",
        ]);
      },
      TEST_TIMEOUT_MS,
    );
  },
);

it(
  "keeps the brick I picked while a part I dragged in was loading, and places neither at the drop",
  async () => {
    const builder = await builderWith(KIT_AXLES);
    const piece = builder.dragInWhileItLoads(320, 640);
    builder.act(pick(0));
    await builder.settled();
    await piece.arrives();
    builder.act(clickAt(0, 1280));
    await builder.settled();

    expect(builder.layout()).toEqual([
      "part 0 at 0,1280 up 0 turned 0",
      "placed at 0,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "places my next brick after the part of a row I dragged out can't be loaded",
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
    await builder.give();
    failing.mockRestore();
    builder.act(pick(0));
    await builder.settled();
    builder.act(clickAt(0, 640));
    await builder.settled();

    expect(builder.layout()).toContain("part 0 at 0,640 up 0 turned 0");
  },
  TEST_TIMEOUT_MS,
);

it.each(WAITING_ROWS)(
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
    builder.plan.drawTable({ minX: 320, minZ: 320, maxX: 480, maxZ: 400 });
    builder.act(pick(1));
    await builder.settled();
    builder.act(FILL);
    await builder.settled();

    expect(builder.layout()).toContain("part 1 at 360,380 up 0 turned 0");
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["before it's placed", false, (builder: Builder) => builder.failWaitingClick()],
  ["while it's placed", false, (builder: Builder) => builder.failNext("clickHeld")],
  ["once the brick has loaded", true, (builder: Builder) => builder.failWaitingClick()],
] as const)(
  "places the bricks I clicked after one whose click fails %s, and none of them later",
  async (_when, loading, fail) => {
    const builder = await builderWith(PLAIN);
    if (loading) builder.hold({ loading });
    builder.act(pick(0));
    if (!loading) await builder.settled();
    builder.hold();
    for (const x of [0, 320, 640, 960]) builder.act(clickAt(x));
    const raised = fail(builder);
    await builder.give();
    const placed = builder.layout();
    builder.hold();
    builder.act(clickAt(1280));
    await builder.give();

    const others = [
      "part 0 at 320,0 up 0 turned 0",
      "part 0 at 640,0 up 0 turned 0",
      "part 0 at 960,0 up 0 turned 0",
    ];
    expect(raised).toHaveLength(1);
    expect(placed).toEqual(others);
    expect(builder.layout()).toEqual(["part 0 at 1280,0 up 0 turned 0", ...others]);
  },
  TEST_TIMEOUT_MS,
);

it.each(["groupRefusal", "commitGroup"] as const)(
  "places the brick I clicked after a move that waited for part shapes and then fails in %s",
  async (broken) => {
    const builder = await builderWith(PLAIN);
    for (const step of [pick(0), clickAt(0), ESCAPE, clickAt(0)]) {
      builder.act(step);
      await builder.settled();
    }
    const shapesArrive = await builder.nudgeBeforeShapesArrive();
    for (const step of [pick(0), clickAt(640)]) builder.act(step);
    const raised = builder.failNext(broken);
    shapesArrive();
    await builder.settled();

    expect(raised).toHaveLength(1);
    expect(builder.layout()).toEqual([
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 640,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "shows the part in hand under my pointer after two clicks made while it loads",
  async () => {
    const builder = await builderWith(OWN);
    builder.hold({ loading: true });
    for (const step of [pick(0), clickAt(0), clickAt(320)]) builder.act(step);
    builder.act({ kind: "point", x: 960, z: 0 });
    await builder.give();
    const { hover } = builder.editor.snapshot();

    expect({ layout: builder.layout(), hover: hover && [hover.x, hover.z] }).toEqual({
      layout: ["part 0 at 0,0 up 0 turned 0", "part 0 at 320,0 up 0 turned 0"],
      hover: [960, 0],
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "pasting bricks at the nearest spot that fits and moving the pointer on at once leaves them where they land when I wait there",
  async () => {
    const left = [];
    for (const waits of [true, false]) {
      const builder = await builderWith(PLAIN);
      const before = [pick(1), TURN, clickAt(0, 120), pick(0), clickAt(-20, 60)];
      for (const step of [...before, pick(1), TURN, clickAt(0, -20), ESCAPE]) {
        builder.act(step);
        await builder.settled();
      }
      builder.editor.selectAll();
      builder.act({ kind: "copy" });
      builder.act(pointAt(1500, 1500));
      builder.act({ kind: "paste" });
      await builder.settled();
      builder.hold();
      builder.act(clickAt(0, 140));
      if (waits) await builder.give();
      builder.act(pointAt(220));
      await builder.give();
      left.push(builder.layout());
    }

    const [waited, quick] = left;
    expect(waited).toHaveLength(6);
    expect(quick).toEqual(waited);
  },
  TEST_TIMEOUT_MS,
);

function randomOf(seed: number): () => number {
  let state = Math.imul(seed, 2_654_435_761) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Walk {
  readonly of: string;
  readonly parts: Parts;
  readonly xs: ReadonlyArray<number>;
  readonly zs: ReadonlyArray<number>;
  readonly acts?: ReadonlyArray<Step["kind"]>;
  readonly loading?: boolean;
  readonly seeds: ReadonlyArray<number>;
}

const STEPS = 12;
const QUICK_PAUSE = 0.4;
const LONGEST_PAUSE = 6;
const TURNED_DRAGS = 0.3;
const ACTS: ReadonlyArray<Step["kind"]> = [
  "click",
  "click",
  "click",
  "turn",
  "turn",
  "mode",
  "pick",
  "escape",
  "view",
  "point",
  "undo",
  "redo",
];
const BUTTONS: ReadonlyArray<Step["kind"]> = [
  ...ACTS,
  "drag",
  "drag",
  "show",
  "plan view",
  "ruler",
  "ruler off",
];
const SELECTING: ReadonlyArray<Step["kind"]> = [
  "click",
  "click",
  "click",
  "click",
  "turn",
  "pick",
  "escape",
  "escape",
  "point",
  "delete",
  "nudge",
  "select all",
  "copy",
  "paste",
  "place more",
  "group",
  "undo",
];
const DRAGGING: ReadonlyArray<Step["kind"]> = [...ACTS, "drag", "drag"];
const DRAGGING_IN: ReadonlyArray<Step["kind"]> = [...ACTS, "drag in", "drag in", "drag in"];
const KEYS_WHILE_LOADING: ReadonlyArray<Step["kind"]> = [
  "keyboard cursor",
  "keyboard cursor",
  "keyboard cursor",
  "enter",
  "enter",
  "enter",
  "keyboard pick",
  "keyboard pick",
  "turn",
  "mode",
  "click",
  "point",
];
const KEYS: ReadonlyArray<Step["kind"]> = [...KEYS_WHILE_LOADING, "escape", "undo", "redo"];
const WHILE_LOADING: ReadonlyArray<Step["kind"]> = [
  "click",
  "click",
  "click",
  "turn",
  "turn",
  "mode",
  "pick",
  "view",
  "point",
];

function walked({ parts, xs, zs, acts = ACTS }: Walk, seed: number) {
  const random = randomOf(seed);
  const oneOf = <T>(choices: ReadonlyArray<T>, otherwise: T): T =>
    choices[Math.floor(random() * choices.length)] ?? otherwise;
  const partCount = parts.bricks.length + (parts.items?.length ?? 0);
  const stepOf = (kind: Step["kind"]): Step => {
    switch (kind) {
      case "click":
      case "point":
      case "keyboard cursor":
        return { kind, x: oneOf(xs, 0), z: oneOf(zs, 0) };
      case "view":
        return {
          kind,
          x: oneOf([0, 1000], 0),
          z: oneOf([0, 500], 0),
          zoom: oneOf([1, 1, 0.25], 1),
        };
      case "turn":
        return { kind, direction: random() < 0.75 ? 1 : -1 };
      case "pick":
      case "keyboard pick":
        return { kind, part: Math.floor(random() * partCount) };
      case "drag in":
        return {
          kind,
          part: Math.floor(random() * partCount),
          x: oneOf(xs, 0),
          z: oneOf(zs, 0),
        };
      case "drag": {
        const x = oneOf(xs, 0);
        const z = oneOf(zs, 0);
        const toX = x + oneOf([200, 320], 200);
        const toZ = z + oneOf([0, 160], 0);
        return { kind, x, z, toX, toZ, turned: random() < TURNED_DRAGS };
      }
      default:
        return { kind };
    }
  };
  const steps = [stepOf("pick"), stepOf("point")];
  while (steps.length < STEPS) steps.push(stepOf(oneOf(acts, "click")));
  const answersAfter = steps.map(() =>
    random() < QUICK_PAUSE ? Math.floor(random() * LONGEST_PAUSE) : 0,
  );
  return { steps, answersAfter };
}

const WALKS: ReadonlyArray<Walk> = [
  {
    of: "plain bricks",
    parts: PLAIN,
    xs: [0, 40, 320, 640],
    zs: [0, 320],
    seeds: [1, 2, 3, 4, 5, 6],
  },
  {
    of: "plain bricks, fill drags and buttons",
    parts: PLAIN,
    xs: [0, 40, 320, 640],
    zs: [0, 320],
    acts: BUTTONS,
    seeds: [1, 2, 3, 4, 5, 6, 7, 8],
  },
  {
    of: "plain bricks I select, move, copy and delete",
    parts: PLAIN,
    xs: [0, 40, 320, 640],
    zs: [0, 320],
    acts: SELECTING,
    seeds: [1, 2, 3, 4, 5, 6, 7, 8],
  },
  {
    of: "pins and an angled hole",
    parts: PINS,
    xs: [8, 8, 14, 320],
    zs: [8, 0],
    acts: ["click", "click", "click", "pick", "pick", "turn", "undo", "redo", "escape", "point"],
    seeds: [1, 2, 9, 17, 101, 118],
  },
  {
    of: "plain bricks placed with the keyboard",
    parts: PLAIN,
    xs: [0, 40, 320, 640],
    zs: [0, 320],
    acts: KEYS,
    seeds: [2, 3, 4, 7, 16, 19],
  },
  {
    of: "my own parts placed with the keyboard while they load",
    parts: OWN,
    xs: [0, 60, 320],
    zs: [0, 200],
    acts: KEYS_WHILE_LOADING,
    loading: true,
    seeds: [2, 3, 4, 7, 10, 13],
  },
  {
    of: "my own parts while they load",
    parts: OWN,
    xs: [0, 60, 320],
    zs: [0, 200],
    acts: WHILE_LOADING,
    loading: true,
    seeds: [1, 2, 3, 4, 5, 6],
  },
  {
    of: "road plates beside each other",
    parts: { bricks: [ROAD, BRICK], placed: ROAD },
    xs: [40, 0, 660, 1000],
    zs: [660, 0, 640],
    seeds: [17, 30, 33, 46, 3057, 3150],
  },
  {
    of: "road plates on an open table",
    parts: ROADS,
    xs: [0, 640, 660, 10],
    zs: [0, 640],
    acts: ["click", "turn"],
    seeds: [1, 2, 3, 4, 5, 6, 7, 8],
  },
  {
    of: "areas of road plates on an open table",
    parts: ROADS,
    xs: [-640, -320, 0, 320, 640],
    zs: [0, 0, 640, -640, 320],
    acts: ["click", "click", "click", "drag", "drag", "turn"],
    seeds: [1, 2, 3, 4, 5, 6, 7, 8, 35],
  },
  {
    of: "track",
    parts: TRACK,
    xs: [0, 320, 640, 960],
    zs: [0, 640],
    seeds: [2, 16, 30, 36, 47, 55],
  },
  {
    of: "track and bricks dragged in from the library",
    parts: TRACK,
    xs: [0, 320, 640, 960],
    zs: [0, 640],
    acts: DRAGGING_IN,
    seeds: [1, 2, 3, 4, 5, 6],
  },
  {
    of: "my own parts dragged in from the library while they load",
    parts: OWN,
    xs: [0, 60, 320],
    zs: [0, 200],
    acts: [...WHILE_LOADING, "drag in", "drag in", "drag in"],
    loading: true,
    seeds: [1, 2, 3, 4, 5, 6],
  },
  {
    of: "an arm beside a figure's shoulder",
    parts: {
      bricks: [["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"], BRICK],
      placed: [
        "1 0 0 -40 0 1 0 0 0 1 0 0 0 1 3815.dat",
        "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3817.dat",
        "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3816.dat",
        "1 4 0 -72 0 1 0 0 0 1 0 0 0 1 973.dat",
      ],
    },
    xs: [12, 12, -12, 200, 400],
    zs: [0],
    acts: DRAGGING,
    seeds: Array.from({ length: 24 }, (_, k) => k + 1),
  },
  {
    of: "an axle beside a brick with holes",
    parts: AXLES,
    xs: [0, 20, 40, 320],
    zs: [10, 0, 100],
    acts: DRAGGING,
    seeds: Array.from({ length: 24 }, (_, k) => k + 1),
  },
];

describe.each(WALKS)("quick clicks, turns, picks, undos and view moves with $of", (walk) => {
  it(
    "leave the layout, the undo steps and the part in hand that waiting after each step leaves",
    async () => {
      const patient = await builderWith(walk.parts);
      const quick = await builderWith(walk.parts);
      const left: unknown[] = [];
      const wanted: unknown[] = [];
      for (const seed of walk.seeds) {
        const { steps, answersAfter } = walked(walk, seed);
        const patientDepth = patient.undoDepth;
        for (const step of steps) {
          patient.act(step);
          await patient.settled();
        }
        wanted.push({ seed, ...(await patient.outcome(patientDepth)) });
        const quickDepth = quick.undoDepth;
        quick.hold({ loading: walk.loading ?? false });
        for (const [k, step] of steps.entries()) {
          quick.act(step);
          for (let given = 0; given < (answersAfter[k] ?? 0); given++) await quick.giveOne();
        }
        await quick.give();
        left.push({ seed, ...(await quick.outcome(quickDepth)) });
        await patient.clear();
        await quick.clear();
      }

      expect(left).toEqual(wanted);
    },
    TEST_TIMEOUT_MS,
  );
});
