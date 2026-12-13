import type { PartTechnic } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { modelTechnic } from "./technic-fit.ts";

const Z = 2;
const STEPS = 16;
const WIDE = 8 * STEPS;
const BORE = 6 * STEPS;
const BORE_RADII = [WIDE, WIDE, ...Array.from({ length: 16 }, () => BORE), WIDE, WIDE];
const BORE_LINE = [0, 14] as const;
const BLOCK_BOX = [-20, 0, -10, 20, 24, 10];
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function bored(line: readonly [number, number] = BORE_LINE): PartTechnic {
  return {
    stepsPerLdu: STEPS,
    holes: [{ axis: Z, at: [line[0], line[1]], from: -10, radii: BORE_RADII }],
    shaft: null,
  };
}

function rod(fromZ: number, length: number, radius: number): PartTechnic {
  return {
    stepsPerLdu: STEPS,
    holes: [],
    shaft: {
      axis: Z,
      at: [BORE_LINE[0], BORE_LINE[1]],
      components: [{ from: fromZ, radii: Array.from({ length }, () => radius), pin: null }],
    },
  };
}

describe("modelTechnic", () => {
  it("turns each profiled instance by its exact quarter-turn matrix and skips instances it can't identify", () => {
    const sideways = [0, 0, 1, 40, 0, 1, 0, 0, -1, 0, 0, 0];
    const tilted = [
      Math.SQRT1_2,
      0,
      Math.SQRT1_2,
      0,
      0,
      1,
      0,
      0,
      -Math.SQRT1_2,
      0,
      Math.SQRT1_2,
      0,
    ];
    const off = [1, 0, 0, 0.25, 0, 1, 0, 0, 0, 0, 1, 0];
    const blocks = modelTechnic(
      [bored()],
      {
        count: 4,
        partIndex: [0, 0, 0, 0],
        matrices: Float64Array.from([...IDENTITY, ...sideways, ...tilted, ...off]),
      },
      [...BLOCK_BOX, 30, 0, -20, 50, 24, 20, ...BLOCK_BOX, ...BLOCK_BOX],
    );
    const rodAlongX = modelTechnic(
      [rod(-40, 80, BORE)],
      { count: 1, partIndex: [0], matrices: Float64Array.from(sideways) },
      [0, 8, -6, 80, 20, 6],
    );
    expect({
      items: Array.from(blocks.itemOfInstance),
      sidewaysBore: [blocks.axis[1], blocks.atU[1], blocks.atV[1], blocks.from[1]],
      rodLine: [rodAlongX.axis[0], rodAlongX.atU[0], rodAlongX.atV[0], rodAlongX.from[0]],
    }).toEqual({
      items: [0, 1, -1, -1],
      sidewaysBore: [0, 14, 0, 30],
      rodLine: [0, 14, 0, 0],
    });
  });
});
