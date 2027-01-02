import { afterEach, expect, it, vi } from "vitest";
import { Builder, type Parts } from "./quick-clicks.test-support.ts";

const TIMEOUT_MS = 120_000;
const BRICK = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const SUITCASE = ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 4449.dat"];
const AXLE = ["1 0 0 0 4 1 0 0 0 1 0 0 0 1 3705.dat"];
const MODULE = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
];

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

function newLayer(builder: Builder, name: string): number {
  const made = builder.layers.create(name, "parts");
  if (!made.ok) throw new Error(`the layer ${name} wasn't made`);
  return made.value;
}

function layersInUse({ editor, layers }: Builder): string[] {
  const { placements } = editor.dump();
  return placements.layer
    .map((layer, k) => `${placements.x[k]} on ${layers.table().layer(layer)?.name}`)
    .toSorted();
}

function clickAt(builder: Builder, x: number): void {
  builder.act({ kind: "click", x, z: 0 });
}

it.each([
  ["bricks", BRICK, false],
  ["my suitcases", SUITCASE, false],
  ["my suitcases that are still loading", SUITCASE, true],
] as const)(
  "puts %s on the layer each click was made on, though I pick other layers before they're placed",
  async (_name, bricks, loading) => {
    const builder = await builderWith({ bricks: [bricks] });
    const { layers } = builder;
    const base = layers.activeLayer();
    const upper = newLayer(builder, "Upper");
    const locked = newLayer(builder, "Locked");
    layers.setLocked(locked, true);
    layers.setActiveLayer(base);
    if (!loading) await builder.patiently([{ kind: "pick", part: 0 }]);
    builder.hold({ loading });
    if (loading) builder.act({ kind: "pick", part: 0 });
    clickAt(builder, 0);
    layers.setActiveLayer(upper);
    clickAt(builder, 320);
    layers.setActiveLayer(locked);
    clickAt(builder, 640);
    await builder.give();

    expect(layersInUse(builder)).toEqual(["0 on Parts", "320 on Upper"]);
  },
  TIMEOUT_MS,
);

it(
  "places a brick on the layer I just switched to from a locked one, at the spot I was pointing at",
  async () => {
    const builder = await builderWith({ bricks: [BRICK] });
    const { layers } = builder;
    const base = layers.activeLayer();
    layers.setLocked(newLayer(builder, "Locked"), true);
    await builder.patiently([
      { kind: "pick", part: 0 },
      { kind: "point", x: 0, z: 0 },
    ]);
    layers.setActiveLayer(base);
    await builder.patiently([{ kind: "click", x: 0, z: 0 }]);

    expect(layersInUse(builder)).toEqual(["0 on Parts"]);
  },
  TIMEOUT_MS,
);

it(
  "lays a row of my axles that waited for its copy on the layer I dragged it out on",
  async () => {
    const builder = await builderWith({ bricks: [AXLE] });
    const { layers } = builder;
    const base = layers.activeLayer();
    const upper = newLayer(builder, "Upper");
    layers.setActiveLayer(base);
    builder.hold();
    builder.act({ kind: "pick", part: 0 });
    builder.act({ kind: "drag", x: 320, z: 320, toX: 480, toZ: 320, turned: false });
    await builder.giveUntilRowWaits();
    layers.setActiveLayer(upper);
    clickAt(builder, 0);
    await builder.give();

    expect(layersInUse(builder)).toEqual([
      "0 on Upper",
      "320 on Parts",
      "400 on Parts",
      "480 on Parts",
    ]);
  },
  TIMEOUT_MS,
);

it(
  "pastes my module onto baseplates after I switch away from a locked layer I was pointing on",
  async () => {
    const builder = await builderWith({ bricks: [MODULE], items: ["ldraw:3811@2"] });
    const { editor, layers } = builder;
    const base = layers.activeLayer();
    await builder.patiently([
      { kind: "pick", part: 0 },
      { kind: "click", x: 1600, z: 0 },
      { kind: "escape" },
      { kind: "click", x: 1600, z: 0 },
      { kind: "copy" },
      { kind: "pick", part: 1 },
      { kind: "click", x: 0, z: 0 },
      { kind: "escape" },
    ]);
    layers.setLocked(newLayer(builder, "Locked"), true);
    await builder.patiently([
      { kind: "pick", part: 0 },
      { kind: "point", x: 0, z: 0 },
      { kind: "escape" },
    ]);
    layers.setActiveLayer(base);
    await builder.patiently([{ kind: "paste" }]);

    const gesture = editor.snapshot().gesture;
    expect(gesture?.kind === "paste" ? gesture.refusal : "no paste").toBeNull();
  },
  TIMEOUT_MS,
);
