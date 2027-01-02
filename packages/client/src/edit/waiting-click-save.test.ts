import { afterEach, expect, it, vi } from "vitest";
import { Builder } from "./quick-clicks.test-support.ts";

const TIMEOUT_MS = 120_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const SUITCASE = ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 4449.dat"];
const AXLE = ["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"];
const SAVING = { unsavedEdits: true, save: "saving" };
const SAVED = { unsavedEdits: false, save: "saved" };

const builders: Builder[] = [];

afterEach(() => {
  for (const builder of builders.splice(0)) builder.editor.dispose();
  vi.unstubAllGlobals();
});

function saved({ editor }: Builder) {
  const { unsavedEdits, world } = editor.snapshot();
  return { unsavedEdits, save: world?.save };
}

function untilSaved(builder: Builder): Promise<void> {
  return vi.waitFor(() => expect(saved(builder)).toEqual(SAVED), 10_000);
}

async function builderWith(bricks: ReadonlyArray<string>): Promise<Builder> {
  const builder = await Builder.start({ bricks: [bricks], stored: true });
  builders.push(builder);
  await untilSaved(builder);
  return builder;
}

function click(builder: Builder): void {
  builder.act({ kind: "click", x: 0, z: 0 });
}

async function release(builder: Builder): Promise<number> {
  await builder.give();
  await untilSaved(builder);
  return builder.layout().length;
}

it.each([
  ["bricks", BRICK, "layout"],
  ["my suitcases", SUITCASE, "copy"],
  ["my suitcases that are still loading", SUITCASE, "download"],
] as const)(
  "doesn't say my world is saved while I wait for %s I clicked",
  async (_name, bricks, waitsFor) => {
    const builder = await builderWith(bricks);
    if (waitsFor === "download") {
      builder.hold({ loading: true });
      builder.act({ kind: "pick", part: 0 });
    } else {
      await builder.patiently([{ kind: "pick", part: 0 }]);
      await untilSaved(builder);
      builder.hold();
    }
    click(builder);
    if (waitsFor === "copy") await builder.giveUntilCopyBuilds();
    const whileWaiting = saved(builder);
    const placed = await release(builder);

    expect({ whileWaiting, placed }).toEqual({ whileWaiting: SAVING, placed: 1 });
  },
  TIMEOUT_MS,
);

it(
  "says my world is saved again once a click that waited for its part is refused",
  async () => {
    const builder = await builderWith(SUITCASE);
    builder.hold({ loading: true });
    builder.act({ kind: "pick", part: 0 });
    click(builder);
    const waiting = saved(builder);
    builder.layers.setLocked(builder.layers.activeLayer(), true);
    const placed = await release(builder);

    expect({ waiting, placed }).toEqual({ waiting: SAVING, placed: 0 });
  },
  TIMEOUT_MS,
);

it(
  "doesn't say my world is saved while a row of my axles waits for its copy",
  async () => {
    const builder = await builderWith(AXLE);
    await builder.patiently([{ kind: "pick", part: 0 }]);
    await untilSaved(builder);
    builder.hold();
    builder.act({ kind: "drag", x: 320, z: 320, toX: 480, toZ: 320, turned: false });
    await builder.giveUntilRowWaits();
    const whileWaiting = saved(builder);
    const placed = await release(builder);

    expect({ whileWaiting, placed }).toEqual({ whileWaiting: SAVING, placed: 3 });
  },
  TIMEOUT_MS,
);
