import { DataUtils } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { skyEnvironment } from "./sky-environment.ts";

const TEXEL_VALUES = 4;
const [SIDE, TOP, BOTTOM] = [0, 2, 3] as const;

interface Level {
  readonly size: number;
  readonly texels: ArrayLike<number>;
}

function facesByLevel(): ReadonlyArray<ReadonlyArray<Level>> {
  const faces: ReadonlyArray<object> = skyEnvironment().image;
  return faces.map((face) => {
    if (!("mipmaps" in face) || !Array.isArray(face.mipmaps))
      throw new Error("a face has no levels");
    return face.mipmaps.map(({ width, data }) => ({ size: width, texels: data }));
  });
}

function redAt({ size, texels }: Level, row: number, column: number): number {
  return DataUtils.fromHalfFloat(texels[(row * size + column) * TEXEL_VALUES] ?? 0);
}

function meanOverSphere(faces: ReadonlyArray<Level | undefined>): number {
  let sum = 0;
  let total = 0;
  for (const face of faces) {
    if (!face) throw new Error("a face misses a level");
    for (let row = 0; row < face.size; row++) {
      const down = (2 * row + 1) / face.size - 1;
      for (let column = 0; column < face.size; column++) {
        const across = (2 * column + 1) / face.size - 1;
        const solidAngle = (1 + across * across + down * down) ** -1.5;
        sum += solidAngle * redAt(face, row, column);
        total += solidAngle;
      }
    }
  }
  return sum / total;
}

describe("skyEnvironment", () => {
  const faces = facesByLevel();
  const levels = faces[SIDE]?.map((_, level) => faces.map((face) => face[level])) ?? [];

  it("keeps the sky's mean light at every roughness, since a reflection only spreads it", () => {
    const [sharp = 0, ...rough] = levels.map(meanOverSphere);
    expect(sharp).toBeGreaterThan(0.4);
    for (const mean of rough) expect(Math.abs(mean - sharp)).toBeLessThan(0.005);
  });

  it("is brighter the higher it looks, and spreads further the rougher it is", () => {
    const contrasts = levels.map((level) => {
      const [side, top, bottom] = [level[SIDE], level[TOP], level[BOTTOM]];
      if (!side || !top || !bottom) throw new Error("a level misses a face");
      const middle = side.size / 2;
      const down = Array.from({ length: side.size }, (_, row) => redAt(side, row, middle));
      expect(down).toEqual(down.toSorted((a, b) => b - a));
      return redAt(top, middle, middle) - redAt(bottom, middle, middle);
    });
    expect(contrasts).toEqual(contrasts.toSorted((a, b) => b - a));
    expect(contrasts.at(-1)).toBeLessThan((contrasts[0] ?? 0) - 0.05);
  });
});
