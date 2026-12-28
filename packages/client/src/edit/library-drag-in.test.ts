import { worldShards } from "@brr/schema/world";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Builder, type Parts, type Step } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 120_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const PLAIN: Parts = {
  bricks: [
    BRICK,
    ["1 1 20 0 0 1 0 0 0 1 0 0 0 1 3010.dat"],
    ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"],
  ],
};
const KIT_AXLES: Parts = {
  bricks: [BRICK],
  kit: ["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"],
  placed: ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3701.dat", ...BRICK],
};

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

function clickAt(x: number, z: number): Step {
  return { kind: "click", x, z };
}

function pick(part: number): Step {
  return { kind: "pick", part };
}

it(
  "gives back the brick I picked just before I dragged another part in",
  async () => {
    const builder = await builderWith(PLAIN);
    builder.act(pick(0));
    await builder.settled();
    builder.hold();
    builder.act(clickAt(0, 640));
    builder.act(pick(1));
    builder.dragIn(2, 0, 1280);
    builder.act(clickAt(640, 640));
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
      ["a brick", false, ["part 0 at 0,1280 up 0 turned 0"]],
      ["a brick and Escape", true, []],
    ] satisfies ReadonlyArray<readonly [string, boolean, ReadonlyArray<string>]>)(
      "lands where I dropped it after %s, and then gives back what I held",
      async (_after, escapes, next) => {
        const builder = await builderWith(KIT_AXLES);
        builder.act(pick(0));
        await builder.settled();
        builder.hold();
        builder.act(clickAt(0, 640));
        if (escapes) builder.act({ kind: "escape" });
        const arrives = builder.dragInWhileItLoads(320, 640);
        if (first) await arrives();
        else {
          await builder.give();
          await arrives();
        }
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
    const arrives = builder.dragInWhileItLoads(320, 640);
    builder.act(pick(0));
    await builder.settled();
    await arrives();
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
  "holds a kit I asked for while a part I had dragged in was still loading",
  async () => {
    const builder = await builderWith(KIT_AXLES);
    const { editor } = builder;
    builder.act(pick(0));
    await builder.settled();
    const arrives = builder.dragInWhileItLoads(320, 640);
    const claim = editor.claimHand();
    await arrives();
    const shards = worldShards(
      [{ ref: builder.item(0), color: 0, x: 0, z: 0, yPlates: 0, rot: 0 }],
      [],
    );
    const issues = await editor.holdKit("Kit", { shards, builders: [] }, claim);
    await builder.settled();

    expect({ issues, carried: editor.snapshot().gesture?.kind ?? null }).toEqual({
      issues: [],
      carried: "paste",
    });
  },
  TEST_TIMEOUT_MS,
);

describe.each([
  ["dropped", true],
  ["let go off the layout", false],
] as const)("another part dragged out and %s while a dragged-in part loads", (_how, dropped) => {
  it.each([
    ["after", false],
    ["before", true],
  ] as const)(
    "lands the first part when it arrives %s that drag ends, and gives back what I held",
    async (_when, arrivesFirst) => {
      const builder = await builderWith(PLAIN);
      builder.act(pick(0));
      await builder.settled();
      const arrives = builder.dragInLoading(["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat"], 0, 640);
      const finish = builder.dragOut(1);
      await builder.settled();
      if (arrivesFirst) await arrives();
      if (dropped) finish([640, 640]);
      else finish();
      await builder.settled();
      if (!arrivesFirst) await arrives();

      expect({ layout: builder.layout(), held: builder.held()?.item }).toEqual({
        layout: [
          ...(dropped ? ["part 1 at 640,640 up 0 turned 0"] : []),
          "part 3 at 0,640 up 0 turned 0",
        ],
        held: "part 0",
      });
    },
    TEST_TIMEOUT_MS,
  );
});

it(
  "gives back the brick I picked between two drags while the first one's part loaded",
  async () => {
    const builder = await builderWith(PLAIN);
    builder.act(pick(0));
    await builder.settled();
    const arrives = builder.dragInLoading(["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat"], 0, 640);
    builder.act(pick(2));
    await builder.settled();
    builder.dragIn(1, 640, 640);
    await builder.settled();
    await arrives();

    expect({ layout: builder.layout(), held: builder.held()?.item }).toEqual({
      layout: ["part 1 at 640,640 up 0 turned 0"],
      held: "part 2",
    });
  },
  TEST_TIMEOUT_MS,
);
