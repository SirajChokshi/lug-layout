import { afterEach, expect, it, vi } from "vitest";
import { Builder, type Parts, type Step } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 180_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const AXLE = ["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"];
const HOLED_BRICK = ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3701.dat", ...BRICK];
const AXLES: Parts = { bricks: [AXLE], placed: HOLED_BRICK };
const TURN: Step = { kind: "turn", direction: 1 };
const ESCAPE: Step = { kind: "escape" };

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

function pick(part: number): Step {
  return { kind: "pick", part };
}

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
    await builder.patiently(steps);

    expect(builder.layout()).toEqual([
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 320,400 up 0 turned 1",
      "part 0 at 320,480 up 0 turned 1",
      "placed at 0,0 up 0 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "leaves no gap in a row of my turned axles dragged out straight from the hole one was in",
  async () => {
    const builder = await builderWith(AXLES);
    const steps: ReadonlyArray<Step> = [
      pick(0),
      TURN,
      { kind: "point", x: 20, z: 0 },
      { kind: "drag", x: 320, z: 320, toX: 320, toZ: 480, turned: false },
    ];
    await builder.patiently(steps);

    expect(builder.layout()).toEqual([
      "part 0 at 320,320 up 0 turned 1",
      "part 0 at 320,400 up 0 turned 1",
      "part 0 at 320,480 up 0 turned 1",
      "placed at 0,0 up 0 turned 0",
    ]);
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
    await builder.patiently(steps);

    expect([...builder.editor.placedModels.values()].toSorted()).toEqual([1, 2]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "leaves no gap in a row like the axle in a hole of the world I reopened",
  async () => {
    const before = await builderWith(AXLES);
    await before.patiently([pick(0), TURN, clickAt(20), ESCAPE]);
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
    await after.patiently(steps);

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
