import { afterEach, describe, expect, it, vi } from "vitest";
import { leavePlayForTool } from "../commands/shell-mode.ts";
import { Builder, type Parts, type Step } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 120_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const SUITCASE = ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 4449.dat"];
const ROAD = ["1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat"];
const PLAIN: Parts = { bricks: [BRICK, ["1 1 20 0 0 1 0 0 0 1 0 0 0 1 3010.dat"]] };
const OWN: Parts = { bricks: [SUITCASE, BRICK] };
const TABLE: Parts = { ...OWN, table: { minX: 320, minZ: 320, maxX: 480, maxZ: 400 } };
const WIDE_TABLE: Parts = {
  ...PLAIN,
  table: { minX: -1280, minZ: -1280, maxX: 1280, maxZ: 1280 },
};
const TRACK: Parts = { bricks: [BRICK], items: ["track-piece:ldraw:74746"] };
const ARM: Parts = {
  bricks: [["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"], BRICK],
  placed: [
    "1 0 0 -40 0 1 0 0 0 1 0 0 0 1 3815.dat",
    "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3817.dat",
    "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3816.dat",
    "1 4 0 -72 0 1 0 0 0 1 0 0 0 1 973.dat",
  ],
};
const TURN: Step = { kind: "turn", direction: 1 };
const ESCAPE: Step = { kind: "escape" };
const NUDGE: Step = { kind: "nudge" };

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

function pick(part: number): Step {
  return { kind: "pick", part };
}

function dragAcross(x: number, toX: number, turned = false): Step {
  return { kind: "drag", x, z: 320, toX, toZ: 320, turned };
}

async function patiently(builder: Builder, steps: ReadonlyArray<Step>): Promise<void> {
  for (const step of steps) {
    builder.act(step);
    await builder.settled();
  }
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
    name: "a part picked and turned while the click before it waits",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), pick(1), TURN, clickAt(320)],
    layout: ["part 0 at 0,0 up 0 turned 0", "part 1 at 320,0 up 0 turned 1"],
  },
  {
    name: "a part turned while it's still loading",
    parts: OWN,
    held: [],
    quick: [pick(0), pick(1), TURN, clickAt(0), clickAt(320)],
    loading: true,
    layout: ["part 1 at 0,0 up 0 turned 1", "part 1 at 320,0 up 0 turned 1"],
  },
  {
    name: "my suitcase placed just before I show another part from the Checks panel",
    parts: OWN,
    held: [pick(0)],
    quick: [clickAt(0), { kind: "show" }],
    layout: ["part 0 at 0,0 up 0 turned 0"],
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
    name: "a brick placed twice before Escape and Delete",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), clickAt(320), ESCAPE, clickAt(320), { kind: "delete" }],
    layout: ["part 0 at 0,0 up 0 turned 0"],
  },
  {
    name: "a brick selected and turned right after it was placed",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), ESCAPE, clickAt(0), TURN],
    layout: ["part 0 at 0,0 up 0 turned 1"],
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
    name: "a brick copied and pasted right after it was placed",
    parts: PLAIN,
    held: [pick(0)],
    quick: [clickAt(0), ESCAPE, clickAt(0), { kind: "copy" }, { kind: "paste" }, clickAt(0, 640)],
    layout: ["part 0 at 0,0 up 0 turned 0", "part 0 at 0,640 up 0 turned 0"],
  },
  {
    name: "two bricks grouped and moved right after they were placed",
    parts: PLAIN,
    held: [pick(0)],
    quick: [
      clickAt(0),
      clickAt(320),
      ESCAPE,
      { kind: "select all" },
      { kind: "group" },
      clickAt(0),
      NUDGE,
    ],
    layout: ["part 0 at 20,0 up 0 turned 0", "part 0 at 340,0 up 0 turned 0"],
  },
];

it.each(CASES.map((each) => [each.name, each] as const))(
  "keeps %s when the layout worker answers only after the last click",
  async (_name, { parts, held, quick, loading = false, layout }) => {
    const builder = await builderWith(parts);
    await patiently(builder, held);
    builder.hold({ loading });
    for (const step of quick) builder.act(step);
    const placedAtOnce = builder.layout();
    await builder.give();

    expect({ placedAtOnce, layout: builder.layout() }).toEqual({ placedAtOnce: [], layout });
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps a turn made after picking a brick again while two clicks on a placed model wait",
  async () => {
    const builder = await builderWith({
      bricks: [BRICK],
      placed: [
        "1 0 0 -8 0 1 0 0 0 1 0 0 0 1 3031.dat",
        "1 4 0 -32 0 0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107 3700.dat",
      ],
    });
    await patiently(builder, [pick(0)]);
    builder.hold();
    const steps: ReadonlyArray<Step> = [
      clickAt(8),
      clickAt(14, 8),
      ESCAPE,
      pick(0),
      TURN,
      clickAt(320),
    ];
    for (const step of steps) builder.act(step);
    await builder.give();

    expect(builder.layout()).toContain("part 0 at 320,0 up 0 turned 1");
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps a drop and the pick after it in order while earlier clicks wait",
  async () => {
    const builder = await builderWith(OWN);
    await patiently(builder, [pick(0), pointAt(0)]);
    builder.hold();
    for (const x of [960, 1920, 2880]) builder.act(clickAt(x));
    await builder.giveUntilBothWait();
    builder.dropAt(3840, 0);
    builder.act(pick(1));
    builder.act(clickAt(0, 640));
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 1920,0 up 0 turned 0",
      "part 0 at 2880,0 up 0 turned 0",
      "part 0 at 3840,0 up 0 turned 0",
      "part 0 at 960,0 up 0 turned 0",
      "part 1 at 0,640 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "fills tables after a click on a part that is still loading",
  async () => {
    const outcomes = [];
    for (const waits of [true, false]) {
      const builder = await builderWith(TABLE);
      const steps: ReadonlyArray<Step> = [pick(1), clickAt(0), { kind: "fill tables" }];
      if (waits) await patiently(builder, steps);
      else {
        builder.hold({ loading: true });
        for (const step of steps) builder.act(step);
        await builder.give();
      }
      outcomes.push(await builder.outcome(0));
    }
    const [waited, hurried] = outcomes;
    expect(waited?.layout.length).toBeGreaterThan(1);
    expect(hurried).toEqual(waited);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  {
    name: "Delete",
    key: "Delete",
    ctrl: false,
    before: [clickAt(0), ESCAPE, clickAt(0)],
    after: [],
    layout: [],
  },
  {
    name: "select all",
    key: "a",
    ctrl: true,
    before: [clickAt(0), ESCAPE],
    after: [NUDGE],
    layout: ["part 0 at 20,0 up 0 turned 0"],
  },
  {
    name: "R",
    key: "r",
    ctrl: false,
    before: [clickAt(0), ESCAPE, clickAt(0)],
    after: [],
    layout: ["part 0 at 0,0 up 0 turned 1"],
  },
])(
  "takes the $name key pressed right after a waiting click",
  async ({ key, ctrl, before, after, layout }) => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0)]);
    builder.hold();
    for (const step of before) builder.act(step);
    builder.key(key, ctrl);
    for (const step of after) builder.act(step);
    await builder.give();

    expect(builder.layout()).toEqual(layout);
  },
  TEST_TIMEOUT_MS,
);

it(
  "takes the paste key pressed right after Escape while a click waits",
  async () => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0), { kind: "copy" }, pick(1)]);
    builder.hold();
    builder.act(clickAt(320));
    builder.key("Escape");
    builder.key("v", true);
    builder.act(clickAt(0, 640));
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 0,640 up 0 turned 0",
      "part 1 at 320,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps loading the library set I picked when I press paste while holding a part",
  async () => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0), { kind: "copy" }, pick(1)]);
    builder.hold();
    builder.act(clickAt(320));
    builder.editor.loadingPick("A set");
    builder.key("v", true);
    await builder.give();

    expect(builder.editor.snapshot().pickCue).toEqual({ name: "A set", failed: false });
  },
  TEST_TIMEOUT_MS,
);

it(
  "doesn't place a click again when a late answer replays it after an undo",
  async () => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0)]);
    builder.hold();
    builder.act(clickAt(0));
    const replay = builder.lateReplay();
    builder.act({ kind: "undo" });
    await builder.give();
    replay();
    await builder.settled();

    expect(builder.layout()).toEqual([]);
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
    for (const x of [0, 320, 640]) builder.act(clickAt(x));
    const raised = fail(builder);
    await builder.give();
    const placed = builder.layout();
    builder.hold();
    builder.act(clickAt(1280));
    await builder.give();

    const others = ["part 0 at 320,0 up 0 turned 0", "part 0 at 640,0 up 0 turned 0"];
    expect(raised).toHaveLength(1);
    expect(placed).toEqual(others);
    expect(builder.layout()).toEqual(["part 0 at 1280,0 up 0 turned 0", ...others]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "turns a selection after a move that waits for part shapes",
  async () => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0)]);
    const shapesArrive = await builder.nudgeBeforeShapesArrive();
    builder.act(TURN);
    shapesArrive();
    await builder.settled();

    expect(builder.layout()).toEqual(["part 0 at 20,0 up 0 turned 1"]);
  },
  TEST_TIMEOUT_MS,
);

const DRAG_DOWN: Step = { kind: "drag", x: 0, z: 0, toX: 0, toZ: 320, turned: false };

it.each(
  [
    {
      name: "from where the move left it",
      after: [DRAG_DOWN],
      layout: ["part 0 at 20,320 up 0 turned 0", "part 0 at 640,0 up 0 turned 0"],
    },
    {
      name: "after clicking another part",
      after: [clickAt(640), DRAG_DOWN],
      layout: ["part 0 at 20,0 up 0 turned 0", "part 0 at 640,0 up 0 turned 0"],
    },
  ].flatMap((each) => [
    { ...each, when: "while it waits for shapes", early: false },
    { ...each, when: "before it waits for shapes", early: true },
  ]),
)(
  "drags $name, pressed $when",
  async ({ after, layout, early }) => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0), clickAt(0), clickAt(640), ESCAPE, clickAt(0)]);
    const shapesArrive = await builder.nudgeBeforeShapesArrive(early ? after : []);
    if (!early) for (const step of after) builder.act(step);
    shapesArrive();
    await builder.settled();

    expect(builder.layout()).toEqual(layout);
  },
  TEST_TIMEOUT_MS,
);

it(
  "places the part I picked behind a waiting move when I turn a table before clicking",
  async () => {
    const builder = await builderWith(WIDE_TABLE);
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0)]);
    const shapesArrive = await builder.nudgeBeforeShapesArrive();
    builder.act(pick(1));
    builder.hold();
    builder.turnTable();
    builder.turnTable();
    builder.act(clickAt(640));
    shapesArrive();
    await builder.passFrames(5);
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 20,0 up 0 turned 0",
      "part 1 at 640,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  {
    name: "opening the Plan tab after picking the track tool",
    before: [pick(2)],
    last: (editor: Builder["editor"]) => editor.putDownTrack(),
    mode: "select",
    selected: 0,
  },
  {
    name: "selecting all after putting a picked part down",
    before: [pick(1), ESCAPE],
    last: (editor: Builder["editor"]) => editor.selectAll(),
    mode: "select",
    selected: 1,
  },
  {
    name: "selecting the next part after putting a picked part down",
    before: [pick(1), ESCAPE],
    last: (editor: Builder["editor"]) => editor.selectNext(1),
    mode: "select",
    selected: 1,
  },
])(
  "keeps $name in order while a move and a table edit wait",
  async ({ before, last, mode, selected }) => {
    const builder = await builderWith({ ...WIDE_TABLE, items: ["track:ldraw:74746"] });
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0)]);
    const shapesArrive = await builder.nudgeBeforeShapesArrive();
    builder.hold();
    builder.turnTable();
    builder.turnTable();
    for (const step of before) builder.act(step);
    last(builder.editor);
    shapesArrive();
    await builder.passFrames(5);
    await builder.give();

    const snapshot = builder.editor.snapshot();
    expect({ mode: snapshot.mode, selected: snapshot.selection?.members.length ?? 0 }).toEqual({
      mode,
      selected,
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "drops a waiting paste with the arrow and Enter I pressed after turning a table",
  async () => {
    const builder = await builderWith(WIDE_TABLE);
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0), { kind: "copy" }]);
    builder.editor.pointerLeave();
    await builder.settled();
    const shapesArrive = await builder.nudgeBeforeShapesArrive();
    builder.key("v", true);
    builder.hold();
    builder.turnTable();
    builder.turnTable();
    builder.key("ArrowRight");
    builder.key("Enter");
    shapesArrive();
    await builder.passFrames(5);
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 20,0 up 0 turned 0",
      "part 0 at 20,160 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "places the part I picked after turning a table while a click waits",
  async () => {
    const builder = await builderWith(WIDE_TABLE);
    await patiently(builder, [pick(0)]);
    builder.hold();
    builder.act(clickAt(0));
    builder.turnTable();
    builder.turnTable();
    builder.act(pick(1));
    builder.act(clickAt(640));
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 0,0 up 0 turned 0",
      "part 1 at 640,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it.each(["groupRefusal", "commitGroup"] as const)(
  "places the brick I clicked after a move that waited for part shapes and then fails in %s",
  async (broken) => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0), clickAt(0), ESCAPE, clickAt(0)]);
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

it.each(["pins", "the engine"] as const)(
  "deletes the pasted brick when Delete waited for %s and showing its selection waits too",
  async (waitsFor) => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [
      pick(0),
      clickAt(0),
      ESCAPE,
      clickAt(0),
      { kind: "copy" },
      { kind: "show" },
      pointAt(640),
      { kind: "paste" },
      pointAt(640),
    ]);
    const land = await builder.dropWaitingFor(waitsFor, clickAt(640));
    builder.key("Delete");
    const shown = builder.delayShowingNextEdit("showSelection");
    land();
    await builder.passFrames(5);
    const waiting = builder.layout();
    builder.key("z", true);
    shown();
    await builder.settled();

    expect(waiting).toEqual(["part 0 at 0,0 up 0 turned 0", "part 0 at 640,0 up 0 turned 0"]);
    expect(builder.layout()).toEqual(waiting);
  },
  TEST_TIMEOUT_MS,
);

it(
  "stacks the next brick after switching mode on one whose edit is still being finished",
  async () => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0)]);
    builder.hold();
    builder.act(clickAt(0));
    builder.act({ kind: "mode" });
    builder.act(clickAt(0));
    const shown = builder.delayShowingNextEdit("searchable");
    builder.release();
    await builder.passFrames(5);
    const waiting = builder.layout();
    shown();
    await builder.settled();

    expect(waiting).toEqual(["part 0 at 0,0 up 0 turned 0"]);
    expect(builder.layout()).toEqual([
      "part 0 at 0,0 up 0 turned 0",
      "part 0 at 0,0 up 3 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "places the next part I clicked while it loads and showing the selection waits",
  async () => {
    const builder = await builderWith(PLAIN);
    await patiently(builder, [pick(0)]);
    builder.hold({ loading: true });
    builder.act(clickAt(0));
    builder.act(pick(1));
    builder.act(clickAt(640, 640));
    const shown = builder.delayShowingNextEdit("showSelection");
    builder.release();
    await builder.passFrames(8);
    shown();
    await builder.give();

    expect(builder.layout()).toEqual([
      "part 0 at 0,0 up 0 turned 0",
      "part 1 at 640,640 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "starts Play once the clicks before it have landed",
  async () => {
    const builder = await builderWith(PLAIN);
    const { editor, play } = builder;
    await patiently(builder, [pick(0)]);
    builder.hold();
    builder.act(clickAt(0));
    builder.act(clickAt(320));
    editor.subscribe(() => leavePlayForTool(editor, play));
    const started = play.start();
    await builder.give();
    await started;

    expect({ layout: builder.layout(), playing: play.snapshot().status !== "idle" }).toEqual({
      layout: ["part 0 at 0,0 up 0 turned 0", "part 0 at 320,0 up 0 turned 0"],
      playing: true,
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "starts Play after a click that waits for a turned copy",
  async () => {
    const builder = await builderWith(ARM);
    const { editor, play } = builder;
    const copyArrives = builder.holdTurnedCopies();
    builder.act(pick(0));
    await builder.passFrames(30);
    builder.act(pointAt(12));
    await builder.passFrames(30);
    builder.act(clickAt(12));
    editor.subscribe(() => leavePlayForTool(editor, play));
    await builder.passFrames(30);
    const started = play.start();
    const whileWaiting = play.snapshot().status;
    copyArrives();
    await builder.settled();
    await started;

    expect({
      whileWaiting,
      placed: builder.layout().length,
      playing: play.snapshot().status !== "idle",
    }).toEqual({ whileWaiting: "waiting", placed: 2, playing: true });
  },
  TEST_TIMEOUT_MS,
);

it(
  "remembers a turn made while a turned copy stands in for my arm",
  async () => {
    const builder = await builderWith(ARM);
    await patiently(builder, [pick(0), pointAt(12)]);
    const standIn = builder.editor.snapshot().activeItem;
    await patiently(builder, [TURN, ESCAPE, pointAt(400), pick(0), pointAt(400)]);

    expect({ stoodIn: standIn !== builder.item(0), turn: builder.held()?.turn }).toEqual({
      stoodIn: true,
      turn: 1,
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "looks for rail ends through the view a waiting track click was made in",
  async () => {
    const outcomes = [];
    for (const waits of [true, false]) {
      const builder = await builderWith(TRACK);
      await patiently(builder, [pick(1), clickAt(0), { kind: "view", x: 0, z: 0, zoom: 0.25 }]);
      const depth = builder.undoDepth;
      const steps: ReadonlyArray<Step> = [
        clickAt(520, 100),
        { kind: "view", x: 0, z: 0, zoom: 4 },
        pointAt(520, 100),
      ];
      if (waits) await patiently(builder, steps);
      else {
        builder.hold();
        for (const step of steps) builder.act(step);
        await builder.give();
      }
      outcomes.push(await builder.outcome(depth));
    }
    const [waited, hurried] = outcomes;
    expect(hurried).toEqual(waited);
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
  readonly acts: ReadonlyArray<Step["kind"]>;
  readonly seeds: ReadonlyArray<number>;
}

const STEPS = 12;
const QUICK_PAUSE = 0.4;
const LONGEST_PAUSE = 6;
const TURNED_DRAGS = 0.3;

function walked({ parts, xs, zs, acts }: Walk, seed: number) {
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
    of: "areas of road plates",
    parts: { bricks: [ROAD], items: ["ldraw:44336p04@72"] },
    xs: [-640, -320, 0, 320, 640],
    zs: [0, 0, 640, -640, 320],
    acts: ["click", "click", "click", "drag", "drag", "turn"],
    seeds: [1, 4],
  },
  {
    of: "road plates beside each other",
    parts: { bricks: [ROAD, BRICK], placed: ROAD },
    xs: [40, 0, 660, 1000],
    zs: [660, 0, 640],
    acts: [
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
    ],
    seeds: [3057],
  },
];

describe.each(WALKS)("quick clicks, turns and picks with $of", (walk) => {
  it(
    "leave the layout, the undo steps and the part in hand that waiting after each step leaves",
    async () => {
      const patient = await builderWith(walk.parts);
      const quick = await builderWith(walk.parts);
      for (const seed of walk.seeds) {
        const { steps, answersAfter } = walked(walk, seed);
        const patientDepth = patient.undoDepth;
        await patiently(patient, steps);
        const wanted = await patient.outcome(patientDepth);
        const quickDepth = quick.undoDepth;
        quick.hold();
        for (const [k, step] of steps.entries()) {
          quick.act(step);
          for (let given = 0; given < (answersAfter[k] ?? 0); given++) await quick.giveOne();
        }
        await quick.give();

        expect({ seed, ...(await quick.outcome(quickDepth)) }).toEqual({ seed, ...wanted });
        await patient.clear();
        await quick.clear();
      }
    },
    TEST_TIMEOUT_MS,
  );
});
