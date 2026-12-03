import { expect, it } from "vitest";
import { hypot3Of } from "./hypot3.ts";

const SAMPLES = 200_000;
const SEED = 0x7a3c_1e55;
const MAGNITUDES = [1e-3, 1, 640, 1e5, 1e300];
const EDGE_CASES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [-0, 0, -0],
  [3, 4, 0],
  [-320, 8, 160],
  [Number.POSITIVE_INFINITY, Number.NaN, 1],
  [Number.NaN, 2, 3],
  [Number.MAX_VALUE, Number.MAX_VALUE, 1],
  [Number.MIN_VALUE, 0, Number.MIN_VALUE],
];

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

it("measures three deltas exactly as Math.hypot does, bit for bit, over scales from a thousandth of an LDU to the largest doubles, sixteenth-identified coordinates, zeros, infinities and NaN", () => {
  const random = seeded(SEED);
  const deltas = new Float64Array(3);
  const out = new Float64Array(1);
  const differing: string[] = [];
  const check = (x: number, y: number, z: number) => {
    deltas[0] = x;
    deltas[1] = y;
    deltas[2] = z;
    hypot3Of(deltas, out, 0);
    if (!Object.is(out[0], Math.hypot(x, y, z))) differing.push(`${x}, ${y}, ${z}`);
  };
  for (let i = 0; i < SAMPLES; i++) {
    const magnitude = MAGNITUDES[i % MAGNITUDES.length] ?? 1;
    check(
      (random() - 0.5) * magnitude,
      (random() - 0.5) * magnitude,
      Math.round((random() - 0.5) * magnitude * 16) / 16,
    );
  }
  for (const [x, y, z] of EDGE_CASES) check(x, y, z);

  expect(differing).toEqual([]);
});
