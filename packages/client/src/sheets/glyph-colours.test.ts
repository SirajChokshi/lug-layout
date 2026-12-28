import type { PlanGlyph } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { glyphColourCells, posedColourPatches } from "./glyph-colours.ts";

const RED = 4;
const WHITE = 15;
const FULL = 16;
const SPARSE = 7;
const GLYPH_TOP = 28;
const LOW_HALF_DROP = 24;

function twoStudGlyph(): PlanGlyph {
  const width = 16;
  const depth = 8;
  const coverage = new Uint8Array(width * depth);
  const colorIndex = new Uint16Array(width * depth);
  const drops = new Uint16Array(width * depth);
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const pixel = z * width + x;
      const right = x >= width / 2;
      const thinCorner = right && x >= 12 && z >= 4;
      coverage[pixel] = thinCorner ? SPARSE : FULL;
      colorIndex[pixel] = right ? 1 : 0;
      drops[pixel] = z >= 4 ? LOW_HALF_DROP : 0;
    }
  }
  return {
    pixelsPerStud: 8,
    samplesPerPixelSide: 4,
    originX: -8,
    originZ: -4,
    width,
    depth,
    topLdu: GLYPH_TOP,
    colors: Uint32Array.of(RED, WHITE),
    coverage,
    colorIndex,
    blendIndex: new Uint16Array(width * depth),
    blendShare: new Uint8Array(width * depth),
    drops,
    loopStarts: new Uint32Array(1),
    vertices: new Uint16Array(0),
  };
}

describe("glyph colours", () => {
  it("fold a glyph into half-stud cells in the colour most of each covers, dropping a cell less than half covered and merging the rest into rectangles in the item's own frame", () => {
    expect(glyphColourCells(twoStudGlyph(), [0, 4, 0], "one")).toEqual([
      { code: RED, topLdu: 32, rects: [{ minX: -20, minZ: -10, maxX: 0, maxZ: 10 }] },
      {
        code: WHITE,
        topLdu: 32,
        rects: [
          { minX: 0, minZ: -10, maxX: 20, maxZ: 0 },
          { minX: 0, minZ: 0, maxX: 10, maxZ: 10 },
        ],
      },
    ]);
  });

  it("keep the cells at each height apart when asked, the lowest first", () => {
    expect(
      glyphColourCells(twoStudGlyph(), [0, 4, 0], "by-height").map(({ code, topLdu, rects }) => ({
        code,
        topLdu,
        minZ: rects.map((rect) => rect.minZ),
      })),
    ).toEqual([
      { code: RED, topLdu: 8, minZ: [0] },
      { code: WHITE, topLdu: 8, minZ: [0] },
      { code: RED, topLdu: 32, minZ: [-10] },
      { code: WHITE, topLdu: 32, minZ: [-10] },
    ]);
  });

  it("turn the cells a quarter turn about the model's position as the plan does, clip them to its footprint, and join cells that resolve to one colour", () => {
    const cells = [
      { code: 16, topLdu: 12, rects: [{ minX: 0, minZ: 0, maxX: 20, maxZ: 10 }] },
      { code: RED, topLdu: 12, rects: [{ minX: 0, minZ: 10, maxX: 20, maxZ: 20 }] },
    ];
    const footprint = { minX: 100, minZ: 170, maxX: 115, maxZ: 200 };
    const red = { srgb: 0xc91a09, alpha: 255 };

    const pose = { x: 100, yLdu: 8, z: 200, rot: 1 };
    expect(posedColourPatches(cells, pose, footprint, () => red)).toEqual([
      {
        ...red,
        top: 20,
        rings: [
          [
            [100, 180],
            [110, 180],
            [110, 200],
            [100, 200],
          ],
          [
            [110, 180],
            [115, 180],
            [115, 200],
            [110, 200],
          ],
        ],
      },
    ]);
  });
});
