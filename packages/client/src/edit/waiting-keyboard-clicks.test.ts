import { afterEach, expect, it, vi } from "vitest";
import { Builder, type Parts } from "./quick-clicks.test-support.ts";

type Step = (builder: Builder) => void;

const TEST_TIMEOUT_MS = 120_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const LONG_BRICK = ["1 1 20 0 0 1 0 0 0 1 0 0 0 1 3010.dat"];
const SUITCASE = ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 4449.dat"];
const ROAD = ["1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat"];
const TRACK = "track-piece:ldraw:74746";

const ENTER: Step = (builder) => builder.key("Enter");
const RIGHT: Step = (builder) => builder.key("ArrowRight", false, true);
const DOWN: Step = (builder) => builder.key("ArrowDown", false, true);
const TURN: Step = (builder) => builder.key("r");
const ESCAPE: Step = (builder) => builder.key("Escape");
const UNDO: Step = (builder) => builder.key("z", true);

const clickAt =
  (x: number, z = 0): Step =>
  (builder) =>
    builder.act({ kind: "click", x, z });
const pointAt =
  (x: number, z = 0): Step =>
  (builder) =>
    builder.act({ kind: "point", x, z });
const pick =
  (part: number): Step =>
  (builder) =>
    builder.act({ kind: "pick", part });
const keyboardPick =
  (part: number): Step =>
  (builder) =>
    builder.keyboardPick(part);
const hotbar =
  (part: number): Step =>
  (builder) =>
    builder.hotbar(part);

const builders: Builder[] = [];

afterEach(() => {
  for (const builder of builders.splice(0)) builder.editor.dispose();
  vi.unstubAllGlobals();
});

interface Case {
  readonly name: string;
  readonly parts: Parts;
  readonly held: ReadonlyArray<Step>;
  readonly quick: ReadonlyArray<Step>;
  readonly loading?: boolean;
  readonly hotbar?: boolean;
}

const BRICKS: Parts = { bricks: [BRICK, LONG_BRICK] };
const OWN: Parts = { bricks: [SUITCASE, BRICK] };
const ROADS: Parts = { bricks: [ROAD, BRICK] };

const CASES: ReadonlyArray<Case> = [
  {
    name: "Enter right after a click and a keyboard pick",
    parts: BRICKS,
    held: [pick(0)],
    quick: [clickAt(320), keyboardPick(1), ENTER],
  },
  {
    name: "an arrow key and Enter right after a click and a hotbar pick",
    parts: BRICKS,
    held: [pick(0)],
    quick: [clickAt(320), hotbar(1), RIGHT, ENTER],
    hotbar: true,
  },
  {
    name: "R after a keyboard pick while a click waits",
    parts: BRICKS,
    held: [pick(0)],
    quick: [clickAt(320), keyboardPick(1), TURN, RIGHT, ENTER],
  },
  {
    name: "R after a hotbar pick while my own parts load",
    parts: OWN,
    held: [keyboardPick(1)],
    quick: [RIGHT, ENTER, hotbar(0), TURN, RIGHT, ENTER],
    loading: true,
    hotbar: true,
  },
  {
    name: "a keyboard pick and Enter while an edit waits",
    parts: ROADS,
    held: [keyboardPick(0)],
    quick: [RIGHT, ENTER, keyboardPick(1), ENTER],
  },
  {
    name: "Enter and arrow keys around a keyboard pick while my own parts load",
    parts: OWN,
    held: [keyboardPick(1)],
    quick: [RIGHT, ENTER, keyboardPick(0), ENTER, RIGHT, ENTER, DOWN],
    loading: true,
  },
  {
    name: "Escape and then a hotbar pick after Enter",
    parts: BRICKS,
    held: [keyboardPick(0)],
    quick: [RIGHT, ENTER, ESCAPE, hotbar(1), RIGHT, ENTER],
    hotbar: true,
  },
  {
    name: "undo and then an arrow key after Enter",
    parts: BRICKS,
    held: [keyboardPick(0)],
    quick: [RIGHT, ENTER, UNDO, RIGHT, ENTER],
  },
  {
    name: "a track piece picked with the keyboard while a click waits",
    parts: { bricks: [BRICK], items: [TRACK] },
    held: [pick(0)],
    quick: [clickAt(320), keyboardPick(1), ENTER, RIGHT, ENTER],
  },
  {
    name: "a pointer move after Enter and a keyboard pick",
    parts: BRICKS,
    held: [keyboardPick(0)],
    quick: [RIGHT, ENTER, keyboardPick(1), pointAt(640, 640)],
  },
  {
    name: "a keyboard pick after a pointer move while a click waits",
    parts: BRICKS,
    held: [keyboardPick(0)],
    quick: [RIGHT, ENTER, keyboardPick(1), pointAt(640, 640), keyboardPick(0), ENTER],
  },
  ...[false, true].map((loading): Case => ({
    name: `a pointer move and a keyboard pick after two Enters${loading ? " while my parts load" : ""}`,
    parts: BRICKS,
    held: [keyboardPick(0)],
    quick: [RIGHT, ENTER, RIGHT, ENTER, pointAt(800, 800), keyboardPick(1), ENTER],
    loading,
  })),
];

async function leftBy(
  { parts, held, quick, loading = false, hotbar: withHotbar = false }: Case,
  patient: boolean,
) {
  const builder = await Builder.start(parts);
  builders.push(builder);
  builder.useKeyboard();
  if (withHotbar) await builder.fillHotbar();
  for (const step of held) {
    step(builder);
    await builder.settled();
  }
  if (!patient) builder.hold({ loading });
  for (const step of quick) {
    step(builder);
    if (patient) await builder.settled();
  }
  if (!patient) await builder.give();
  return {
    layout: builder.layout(),
    keyboardCursor: builder.editor.snapshot().keyboardCursor,
    held: builder.held(),
    undoDepth: builder.undoDepth,
  };
}

it.each(CASES.map((each) => [each.name, each] as const))(
  "%s leaves what waiting after each key leaves",
  async (_name, each) => {
    const wanted = await leftBy(each, true);
    const left = await leftBy(each, false);

    expect(left).toEqual(wanted);
  },
  TEST_TIMEOUT_MS,
);

async function selectedWhileMoving(): Promise<{ builder: Builder; release: () => void }> {
  const builder = await Builder.start({ ...BRICKS, placed: BRICK });
  builders.push(builder);
  builder.useKeyboard();
  clickAt(0)(builder);
  await builder.settled();
  return { builder, release: await builder.nudgeBeforeShapesArrive() };
}

it(
  "turns the view at once and leaves an idle Enter alone while a moved selection waits",
  async () => {
    const { builder, release } = await selectedWhileMoving();
    const orbit = vi.spyOn(builder.camera, "orbit");
    builder.key("ArrowRight", false, true);
    const during = { orbits: orbit.mock.calls.length, enter: builder.key("Enter") };
    release();
    await builder.settled();

    expect(during).toEqual({ orbits: 1, enter: "native" });
  },
  TEST_TIMEOUT_MS,
);

it(
  "moves the cursor of a part picked while a moved selection waits",
  async () => {
    const { builder, release } = await selectedWhileMoving();
    const orbit = vi.spyOn(builder.camera, "orbit");
    builder.keyboardPick(1);
    builder.key("ArrowRight", false, true);
    builder.key("Enter");
    release();
    await builder.settled();

    expect({ orbits: orbit.mock.calls.length, placed: builder.layout().length }).toEqual({
      orbits: 0,
      placed: 2,
    });
  },
  TEST_TIMEOUT_MS,
);
