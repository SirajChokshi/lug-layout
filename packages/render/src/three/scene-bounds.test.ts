import { describe, expect, it } from "vitest";
import { type SceneExtent, SceneBounds } from "./scene-bounds.ts";

const WEST = { minX: -5_000, maxX: -4_000, minY: 0, maxY: 900, minZ: 0, maxZ: 640 };
const MIDDLE = { minX: 0, maxX: 640, minY: -8, maxY: 24, minZ: 1_280, maxZ: 1_920 };
const NORTH_EAST = { minX: 9_000, maxX: 9_640, minY: 0, maxY: 300, minZ: 7_000, maxZ: 7_640 };

function sides(bounds: SceneBounds): SceneExtent {
  const { minX, maxX, minY, maxY, minZ, maxZ } = bounds;
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

describe("SceneBounds", () => {
  it("covers every extent it is given, on every side and in height", () => {
    const bounds = new SceneBounds();
    for (const extent of [WEST, MIDDLE, NORTH_EAST]) bounds.extend(extent);

    expect(sides(bounds)).toEqual({
      minX: -5_000,
      maxX: 9_640,
      minY: -8,
      maxY: 900,
      minZ: 0,
      maxZ: 7_640,
    });
  });

  it("after an invalidation, refreshes to the live extents alone on every side", () => {
    const bounds = new SceneBounds();
    for (const extent of [WEST, MIDDLE, NORTH_EAST]) bounds.extend(extent);
    bounds.invalidate();
    bounds.refresh([MIDDLE]);

    expect(sides(bounds)).toEqual(MIDDLE);
  });
});
