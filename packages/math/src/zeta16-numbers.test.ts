import { expect, it } from "vitest";
import {
  writeZeta16NumberStuds,
  writeZeta16Numbers,
  zeta16,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_EXACT_NUMBER_BOUND,
  zeta16ToStuds,
  type Zeta16,
} from "./zeta16.ts";

const REAL_POWER = 0;
const IMAGINARY_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const OFFSET = ZETA16_COEFFICIENT_COUNT;
const BOUND = ZETA16_EXACT_NUMBER_BOUND;
const COEFFICIENTS = [
  1,
  -1,
  3,
  -7,
  12_345,
  -987_654_321,
  2 ** 40 + 1,
  -(2 ** 51) + 3,
  BOUND - 1,
  BOUND,
  -BOUND,
];
const SHIFTS = [0, 1, -1, 37, -4_096, 2 ** 31, -(2 ** 40) - 9, BOUND - 5, -BOUND];
const SEED = 0x2545f491;
const MIXED_VALUES = 2_000;
const WORD = 2 ** 32;

function valueOf(coefficients: ReadonlyArray<number>): Zeta16 {
  return zeta16(coefficients.map((coefficient) => BigInt(coefficient)));
}

function shifted(value: Zeta16, real: number, imaginary: number): Zeta16 {
  return zeta16(
    value.map((coefficient, power) =>
      power === REAL_POWER
        ? coefficient + BigInt(real)
        : power === IMAGINARY_POWER
          ? coefficient + BigInt(imaginary)
          : coefficient,
    ),
  );
}

function unit(power: number, coefficient: number): ReadonlyArray<number> {
  return Array.from({ length: ZETA16_COEFFICIENT_COUNT }, (_, at) =>
    at === power ? coefficient : 0,
  );
}

function nextRandom(state: { value: number }): number {
  state.value = (Math.imul(state.value, 1_664_525) + 1_013_904_223) >>> 0;
  return state.value;
}

function boundedCoefficient(state: { value: number }): number {
  const high = nextRandom(state) % 2 ** 20;
  const low = nextRandom(state);
  const magnitude = Math.min(high * WORD + low, BOUND);
  return nextRandom(state) % 2 === 0 ? magnitude : -magnitude;
}

function numberStudsDiffer(coefficients: ReadonlyArray<number>, real: number, imaginary: number) {
  const value = valueOf(coefficients);
  const numbers = new Float64Array(OFFSET + ZETA16_COEFFICIENT_COUNT);
  const studs = new Float64Array(2);
  if (!writeZeta16Numbers(value, numbers, OFFSET)) return { coefficients, real, imaginary };
  writeZeta16NumberStuds(numbers, OFFSET, real, imaginary, studs);
  const exact = zeta16ToStuds(shifted(value, real, imaginary));
  return Object.is(studs[0], exact.x) && Object.is(studs[1], exact.z)
    ? null
    : { coefficients, real, imaginary, numbers: [studs[0], studs[1]], exact: [exact.x, exact.z] };
}

it("places a ℤ[ζ₁₆] value shifted on 1 and i in studs bit for bit as zeta16ToStuds does, for each of the eight powers alone and for mixed values within 2^52", () => {
  const differences = [];
  for (let power = 0; power < ZETA16_COEFFICIENT_COUNT; power++) {
    for (const coefficient of COEFFICIENTS) {
      for (const real of SHIFTS) {
        for (const imaginary of SHIFTS) {
          const difference = numberStudsDiffer(unit(power, coefficient), real, imaginary);
          if (difference) differences.push(difference);
        }
      }
    }
  }
  const state = { value: SEED };
  for (let sample = 0; sample < MIXED_VALUES; sample++) {
    const coefficients = Array.from({ length: ZETA16_COEFFICIENT_COUNT }, () =>
      boundedCoefficient(state),
    );
    const real = SHIFTS[nextRandom(state) % SHIFTS.length] ?? 0;
    const imaginary = SHIFTS[nextRandom(state) % SHIFTS.length] ?? 0;
    const difference = numberStudsDiffer(coefficients, real, imaginary);
    if (difference) differences.push(difference);
  }

  expect(differences).toEqual([]);
});

it("writes a ℤ[ζ₁₆] value's coefficients as numbers up to ±2^52 and refuses one with any coefficient past that, leaving the numbers untouched", () => {
  const outcomes = [];
  for (let power = 0; power < ZETA16_COEFFICIENT_COUNT; power++) {
    for (const coefficient of [BOUND, -BOUND]) {
      const numbers = new Float64Array(ZETA16_COEFFICIENT_COUNT);
      const written = writeZeta16Numbers(valueOf(unit(power, coefficient)), numbers, 0);
      outcomes.push({ power, coefficient: `${coefficient}`, written, at: numbers[power] });
    }
    for (const past of [BigInt(BOUND) + 1n, -BigInt(BOUND) - 1n]) {
      const numbers = new Float64Array(ZETA16_COEFFICIENT_COUNT).fill(Number.NaN);
      const coefficients = Array.from({ length: ZETA16_COEFFICIENT_COUNT }, (_, at) =>
        at === power ? past : 1n,
      );
      const written = writeZeta16Numbers(zeta16(coefficients), numbers, 0);
      outcomes.push({
        power,
        coefficient: `${past}`,
        written,
        untouched: numbers.every((number) => Number.isNaN(number)),
      });
    }
  }

  expect(outcomes).toEqual(
    Array.from({ length: ZETA16_COEFFICIENT_COUNT }, (_, power) => [
      { power, coefficient: `${BOUND}`, written: true, at: BOUND },
      { power, coefficient: `${-BOUND}`, written: true, at: -BOUND },
      { power, coefficient: `${BigInt(BOUND) + 1n}`, written: false, untouched: true },
      { power, coefficient: `${-BigInt(BOUND) - 1n}`, written: false, untouched: true },
    ]).flat(),
  );
});
