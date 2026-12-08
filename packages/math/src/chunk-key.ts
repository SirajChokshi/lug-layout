import { LATTICE_LIMITS } from "./lattice.ts";
import { CHUNK_LDU } from "./units.ts";

const CHUNK_KEY_OFFSET = 2 ** 22;
const CHUNK_KEY_STRIDE = 2 ** 23;
const LDU_SCRATCH = new Float64Array(1);

export function chunkOfAt(ldu: Float64Array, at: number): number {
  return Math.floor((ldu[at] ?? 0) / CHUNK_LDU);
}

export function chunkOf(ldu: number): number {
  LDU_SCRATCH[0] = ldu;
  return chunkOfAt(LDU_SCRATCH, 0);
}

const MIN_CHUNK = chunkOf(LATTICE_LIMITS.INT32_MIN);
const MAX_CHUNK = chunkOf(LATTICE_LIMITS.INT32_MAX);

function inChunkRange(chunk: number): boolean {
  return Number.isInteger(chunk) && chunk >= MIN_CHUNK && chunk <= MAX_CHUNK;
}

export function assertChunkInRange(chunkX: number, chunkZ: number): void {
  if (!inChunkRange(chunkX) || !inChunkRange(chunkZ)) {
    throw new RangeError(
      `chunk (${chunkX}, ${chunkZ}) is outside the int32 LDU world (chunks ${MIN_CHUNK} to ${MAX_CHUNK})`,
    );
  }
}

export function chunkKey(chunkX: number, chunkZ: number): number {
  assertChunkInRange(chunkX, chunkZ);
  return (chunkX + CHUNK_KEY_OFFSET) * CHUNK_KEY_STRIDE + (chunkZ + CHUNK_KEY_OFFSET);
}

export function chunkXOfKey(key: number): number {
  return Math.floor(key / CHUNK_KEY_STRIDE) - CHUNK_KEY_OFFSET;
}

export function chunkZOfKey(key: number): number {
  return (key % CHUNK_KEY_STRIDE) - CHUNK_KEY_OFFSET;
}
