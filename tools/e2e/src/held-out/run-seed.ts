import { randomInt } from "node:crypto";

const SEED_RANGE = 2 ** 31;

export function seedFrom(given: string | undefined): number {
  if (given === undefined || given === "") return randomInt(SEED_RANGE);
  const seed = Number(given);
  if (!Number.isInteger(seed) || seed < 0) throw new Error(`HELD_OUT_SEED ${given} is not a seed`);
  return seed;
}
