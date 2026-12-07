import { expect, it } from "vitest";
import { NO_OWNER, StudLevel } from "./stud-level.ts";

const WORD_BITS = 32;
const OWNER = 7;
const SEED = 2082;

interface Raster {
  readonly name: string;
  readonly bits: Uint32Array;
  readonly rows: number;
  readonly words: number;
}

function level(cells: (add: (x: number, z: number) => void) => void): StudLevel {
  const built = new StudLevel();
  cells((x, z) => built.add(x, z, OWNER));
  return built;
}

function square(x0: number, z0: number, side: number) {
  return (add: (x: number, z: number) => void) => {
    for (let z = z0; z < z0 + side; z++) for (let x = x0; x < x0 + side; x++) add(x, z);
  };
}

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

const LEVELS: ReadonlyArray<readonly [string, StudLevel]> = [
  [
    "a 3811 on the origin, its western tile's words with the top bit set",
    level(square(-16, -16, 32)),
  ],
  [
    "the top bit of every word alone",
    level((add) => {
      for (let z = -8; z < 8; z++) for (let x = -33; x < 96; x += WORD_BITS) add(x, z);
    }),
  ],
  [
    "a checkerboard across four tiles",
    level((add) => {
      for (let z = -40; z < 40; z++)
        for (let x = -48; x < 48; x++) if (((x + z) & 1) === 0) add(x, z);
    }),
  ],
  [
    "a seeded scatter",
    level((add) => {
      const next = lcg(SEED);
      for (let k = 0; k < 600; k++) add((next() % 120) - 60, (next() % 90) - 45);
    }),
  ],
];

function raster(
  name: string,
  rows: number,
  words: number,
  word: (row: number, w: number) => number,
): Raster {
  const bits = new Uint32Array(rows * words);
  for (let row = 0; row < rows; row++) {
    for (let w = 0; w < words; w++) bits[row * words + w] = word(row, w) >>> 0;
  }
  return { name, bits, rows, words };
}

const RASTERS: ReadonlyArray<Raster> = [
  raster("a 16 x 16 plate", 16, 1, () => 0xffff),
  raster("full 32-stud rows, the top bit set", 3, 1, () => 0xffffffff),
  raster("a two-word checker", 5, 2, (row, w) => ((row + w) % 2 === 0 ? 0xaaaaaaaa : 0x55555555)),
];

function referenceCount(placed: StudLevel, held: Raster, cellX: number, cellZ: number): number {
  let n = 0;
  for (let row = 0; row < held.rows; row++) {
    for (let w = 0; w < held.words; w++) {
      const word = held.bits[row * held.words + w] ?? 0;
      for (let bit = 0; bit < WORD_BITS; bit++) {
        if (((word >>> bit) & 1) === 0) continue;
        if (placed.ownerAt(cellX + w * WORD_BITS + bit, cellZ + row) !== NO_OWNER) n++;
      }
    }
  }
  return n;
}

it("counts the placed studs under a held raster exactly as reading each cell's owner does, for words with the top bit set, unaligned shifts and negative cells", () => {
  const mismatches: string[] = [];
  let compared = 0;
  let studs = 0;
  for (const [levelName, placed] of LEVELS) {
    for (const held of RASTERS) {
      for (let cellZ = -52; cellZ <= 34; cellZ += 7) {
        for (let cellX = -73; cellX <= 45; cellX += 3) {
          const counted = placed.countRows(held.bits, 0, held.rows, held.words, cellX, cellZ);
          const expected = referenceCount(placed, held, cellX, cellZ);
          compared++;
          studs += expected;
          if (counted !== expected) {
            mismatches.push(
              `${levelName}, ${held.name} at ${cellX}, ${cellZ}: ${counted} not ${expected}`,
            );
          }
        }
      }
    }
  }
  const [, baseplate] = LEVELS[0] ?? [];
  const [plate] = RASTERS;
  const centred =
    baseplate && plate ? baseplate.countRows(plate.bits, 0, plate.rows, plate.words, -8, -8) : 0;

  expect({ mismatches, centred, covers: compared > 0 && studs > 0 }).toEqual({
    mismatches: [],
    centred: 256,
    covers: true,
  });
});
