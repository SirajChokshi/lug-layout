import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SnapMating } from "./mating.ts";
import { SECTION_SPHERE, SnapShapes } from "./snap-shapes.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";

type Section = readonly [code: number, size: number, length: number];

interface VectorShape {
  readonly caps: number;
  readonly slide: boolean;
  readonly group: string;
  readonly sections: ReadonlyArray<Section>;
}

interface VectorPair {
  readonly name: string;
  readonly male: VectorShape;
  readonly female: VectorShape;
  readonly engaged: ReadonlyArray<readonly [number, number]>;
}

const VECTORS = new URL("../../../test-fixtures/snap-mating-vectors.json", import.meta.url);
const { pairs } = JSON.parse(readFileSync(VECTORS, "utf8")) as {
  readonly pairs: ReadonlyArray<VectorPair>;
};

function interned(shapes: SnapShapes, shape: VectorShape): number {
  return shapes.intern(
    shape.caps,
    shape.slide,
    shape.sections.map(([code]) => code),
    shape.sections.map(([, size]) => size),
    shape.sections.map(([, , length]) => length),
    shape.group,
  );
}

describe("the shared mating vectors the bake's port is held to", () => {
  it.each(pairs.map((pair) => [pair.name, pair] as const))("%s", (_, pair) => {
    const shapes = new SnapShapes();
    const male = interned(shapes, pair.male);
    const female = interned(shapes, pair.female);
    expect(
      Array.from(new SnapMating(freshLayoutKernel().bindShapes(shapes)).ranges(male, female)),
    ).toEqual(pair.engaged.flat());
  });
});

it("mates a ball with a socket of its own size through the layout module, and not with a wider one", () => {
  const shapes = new SnapShapes();
  const ball = (radius: number) => shapes.intern(0, false, [SECTION_SPHERE], [radius], [0]);
  const [male, fitting, wider] = [ball(4), ball(4), ball(6)];
  const mating = new SnapMating(freshLayoutKernel().bindShapes(shapes));
  expect([mating.engages(male, fitting, 0), mating.engages(male, wider, 0)]).toEqual([true, false]);
});
