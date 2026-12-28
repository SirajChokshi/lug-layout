import { afterEach, expect, it, vi } from "vitest";
import { Builder, type Parts, type Step } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 120_000;
const KIT: Parts = {
  bricks: [["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]],
  kit: ["1 1 0 0 0 1 0 0 0 1 0 0 0 1 3010.dat"],
};
const PICK: Step = { kind: "pick", part: 0 };
const CLICK: Step = { kind: "click", x: 0, z: 640 };
const ESCAPE: Step = { kind: "escape" };
const WAITS = [
  ["layout worker", false],
  ["download", true],
] as const;

const builders: Builder[] = [];

afterEach(() => {
  for (const builder of builders.splice(0)) builder.editor.dispose();
  vi.unstubAllGlobals();
});

async function holdingBrick(loading = false): Promise<Builder> {
  const builder = await Builder.start(KIT);
  builders.push(builder);
  builder.act(ESCAPE);
  await builder.settled();
  if (loading) builder.hold({ loading });
  builder.act(PICK);
  if (!loading) {
    await builder.settled();
    builder.hold();
  }
  return builder;
}

it.each(WAITS)(
  "hands over a part out of my kit picked after a brick that waits for its %s and Escape",
  async (_what, loading) => {
    const builder = await holdingBrick(loading);
    builder.act(CLICK);
    builder.act(ESCAPE);
    const arrives = builder.pickWhileItLoads();
    await builder.give();
    await arrives();

    expect({ layout: builder.layout(), held: builder.held()?.item }).toEqual({
      layout: ["part 0 at 0,640 up 0 turned 0"],
      held: "part 1",
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "hands over a part out of my kit picked after a row of bricks that waits for the layout worker",
  async () => {
    const builder = await holdingBrick();
    builder.act({ kind: "drag", x: 320, z: 320, toX: 480, toZ: 320, turned: false });
    const arrives = builder.pickWhileItLoads();
    await builder.give();
    await arrives();

    expect({ placed: builder.layout().length, held: builder.held()?.item }).toEqual({
      placed: 3,
      held: "part 1",
    });
  },
  TEST_TIMEOUT_MS,
);

it.each(
  WAITS.flatMap(([what, loading]) => [false, true].map((early) => ({ what, loading, early }))),
)(
  "keeps the brick I picked again after a part out of my kit while a brick waits for its $what (loads early: $early)",
  async ({ loading, early }) => {
    const builder = await holdingBrick(loading);
    builder.act(CLICK);
    const arrives = builder.pickWhileItLoads();
    builder.act(PICK);
    if (early) await arrives();
    await builder.give();
    if (!early) await arrives();

    expect(builder.held()?.item).toBe("part 0");
  },
  TEST_TIMEOUT_MS,
);

it.each(WAITS)(
  "keeps the ruler I took up after a part out of my kit while a brick waits for its %s",
  async (_what, loading) => {
    const builder = await holdingBrick(loading);
    const { editor } = builder;
    builder.act(CLICK);
    const arrives = builder.pickWhileItLoads();
    editor.inOrder(() => editor.setMeasuring(true), false, "tool");
    await arrives();
    await builder.give();

    expect(editor.snapshot().mode).toBe("measure");
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["after I dropped another brick", true, false],
  ["after I let another brick go off the layout", false, false],
  ["while I was dragging another brick", true, true],
] as const)(
  "hands over a part out of my kit that finished loading %s",
  async (_when, dropped, during) => {
    const builder = await Builder.start(KIT);
    builders.push(builder);
    builder.act(ESCAPE);
    await builder.settled();
    const arrives = builder.pickWhileItLoads();
    const finish = builder.dragOut(0);
    await builder.settled();
    if (during) await arrives();
    finish(dropped ? [0, 640] : undefined);
    await builder.settled();
    if (!during) await arrives();

    expect({ layout: builder.layout(), held: builder.held()?.item }).toEqual({
      layout: dropped ? ["part 0 at 0,640 up 0 turned 0"] : [],
      held: "part 1",
    });
  },
  TEST_TIMEOUT_MS,
);
