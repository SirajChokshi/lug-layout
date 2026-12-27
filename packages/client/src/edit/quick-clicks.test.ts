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
const TRACK: Parts = {
  bricks: [BRICK],
  items: ["track-piece:ldraw:74746", "track-piece:ldraw:53400", "track:ldraw:74746"],
};
const TURN: Step = { kind: "turn", direction: 1 };
const ESCAPE: Step = { kind: "escape" };
const UNDO: Step = { kind: "undo" };
const REDO: Step = { kind: "redo" };
const SHOW: Step = { kind: "show" };
const DELETE: Step = { kind: "delete" };
const FILL: Step = { kind: "fill tables" };
const PLAN_VIEW: Step = { kind: "plan view" };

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

function dragAcross(x: number, toX: number, turned = false): Step {
  return { kind: "drag", x, z: 320, toX, toZ: 320, turned };
}

function pick(part: number): Step {
  return { kind: "pick", part };
}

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
];

it.each(CASES.map((each) => [each.name, each] as const))(
  "keeps %s when the layout worker answers only after the last click",
  async (_name, { parts, held, quick, loading = false, layout }) => {
    const builder = await builderWith(parts);
    for (const step of held) builder.act(step);
    await builder.settled();
    builder.hold({ loading });
    for (const step of quick) builder.act(step);
    const placedAtOnce = builder.layout();
    await builder.give();

    expect({ placedAtOnce, layout: builder.layout() }).toEqual({ placedAtOnce: [], layout });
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
  "copy",
  "paste",
  "place more",
  "group",
  "undo",
];
const WITHOUT_MODE = ACTS.filter((act) => act !== "mode");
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
        return { kind, part: Math.floor(random() * partCount) };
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
    parts: { bricks: [ROAD], items: ["ldraw:44336p04@72"] },
    xs: [0, 640, 660, 10],
    zs: [0, 640],
    acts: ["click", "turn"],
    seeds: [1, 2, 3, 4, 5, 6, 7, 8],
  },
  {
    of: "track",
    parts: TRACK,
    xs: [0, 320, 640, 960],
    zs: [0, 640],
    seeds: [2, 16, 30, 36, 47, 55],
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
    acts: WITHOUT_MODE,
    seeds: [1, 2, 3, 4],
  },
  {
    of: "an axle beside a brick with holes",
    parts: {
      bricks: [["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"], BRICK],
      placed: ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3701.dat", ...BRICK],
    },
    xs: [0, 20, 40, 320],
    zs: [10, 0, 100],
    acts: WITHOUT_MODE,
    seeds: [1, 2, 3, 4],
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
