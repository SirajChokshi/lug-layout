import { INHERIT_COLOR, type ModelStudCover, type PartShapeAsset } from "@brr/catalog";
import {
  GHOST_PART_PLAIN,
  INSTANCE_MATRIX_FLOATS,
  type ChunkInstances,
  type StudInstances,
} from "@brr/render";
import type { ChunkPartInstances } from "./placements.ts";
import type { ColorTable } from "./viewer-scene.ts";

interface PartInstances {
  readonly count: number;
  readonly partIndex: Uint16Array;
  readonly colorIndex: Uint16Array;
  readonly matrices: Float32Array;
}

function composeInto(
  outer: Float32Array,
  o: number,
  inner: Float32Array,
  n: number,
  target: Float32Array,
  t: number,
): void {
  for (let row = 0; row < 3; row++) {
    const a0 = outer[o + row * 4] ?? 0;
    const a1 = outer[o + row * 4 + 1] ?? 0;
    const a2 = outer[o + row * 4 + 2] ?? 0;
    const a3 = outer[o + row * 4 + 3] ?? 0;
    for (let col = 0; col < 4; col++) {
      target[t + row * 4 + col] =
        a0 * (inner[n + col] ?? 0) +
        a1 * (inner[n + 4 + col] ?? 0) +
        a2 * (inner[n + 8 + col] ?? 0) +
        (col === 3 ? a3 : 0);
    }
  }
}

export function studPartOf(
  base: ChunkPartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  bakedCover?: ModelStudCover,
): Uint16Array {
  let totalStuds = 0;
  for (let i = 0; i < base.count; i++) {
    totalStuds += parts[base.partIndex[i] ?? 0]?.studPrimitiveIndex.length ?? 0;
  }
  const owners = new Uint16Array(totalStuds);
  let stud = 0;
  let count = 0;
  for (let i = 0; i < base.count; i++) {
    const index = base.partIndex[i] ?? 0;
    const part = parts[index];
    if (!part) continue;
    for (let s = 0; s < part.studPrimitiveIndex.length; s++, stud++) {
      if (bakedVisible(bakedCover, stud)) owners[count++] = index;
    }
  }
  return owners.slice(0, count);
}

export function withStuds(
  base: ChunkPartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  colors: ColorTable,
  bakedCover?: ModelStudCover,
): ChunkInstances {
  const studs = studStream(parts, colors, base, bakedCover);
  STUD_PARTS.set(studs, studPartOf(base, parts, bakedCover));
  return { ...base, studs };
}

export function recoloredStuds(
  studs: StudInstances,
  part: PartShapeAsset | undefined,
  colorIndex: number,
): StudInstances {
  const colors = studs.colorIndex.slice();
  for (let i = 0; i < colors.length; i++) {
    if ((part?.studColors[i] ?? INHERIT_COLOR) === INHERIT_COLOR) colors[i] = colorIndex;
  }
  const recolored = { ...studs, colorIndex: colors };
  const owners = STUD_PARTS.get(studs);
  if (owners !== undefined) STUD_PARTS.set(recolored, owners);
  return recolored;
}

const STUD_PARTS = new WeakMap<StudInstances, Uint16Array>();

export function studPartsOf(studs: StudInstances): Uint16Array | undefined {
  return STUD_PARTS.get(studs);
}

export function studMarks(
  instances: ChunkInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  partMarks: Uint8Array,
  reused: Uint8Array,
): Uint8Array {
  const needed = instances.studs.count;
  const marks =
    reused.length >= needed ? reused : new Uint8Array(Math.max(needed, reused.length * 2));
  let stud = 0;
  for (let i = 0; i < instances.count; i++) {
    const studs = parts[instances.partIndex[i] ?? 0]?.studPrimitiveIndex.length ?? 0;
    marks.fill(partMarks[i] ?? GHOST_PART_PLAIN, stud, stud + studs);
    stud += studs;
  }
  if (stud !== needed) {
    throw new Error(`the parts place ${stud} studs but the instances hold ${needed}`);
  }
  return marks;
}

const BITS_PER_WORD = 32;

export function bakedVisible(cover: ModelStudCover | undefined, stud: number): boolean {
  if (!cover) return true;
  return (((cover.visibleBits[stud >>> 5] ?? 0) >>> (stud & (BITS_PER_WORD - 1))) & 1) === 1;
}

function studStream(
  parts: ReadonlyArray<PartShapeAsset>,
  colors: ColorTable,
  instances: PartInstances,
  bakedCover: ModelStudCover | undefined,
): StudInstances {
  let totalStuds = 0;
  for (let i = 0; i < instances.count; i++) {
    totalStuds += parts[instances.partIndex[i] ?? 0]?.studPrimitiveIndex.length ?? 0;
  }
  if (bakedCover && bakedCover.studs !== totalStuds) {
    throw new Error(
      `the bake's stud cover lists ${bakedCover.studs} studs but the model's parts have ${totalStuds}`,
    );
  }
  let stud = 0;
  const primitiveIndex = new Uint8Array(totalStuds);
  const owner = new Uint32Array(totalStuds);
  const colorIndex = new Uint16Array(totalStuds);
  const matrices = new Float32Array(totalStuds * INSTANCE_MATRIX_FLOATS);
  let count = 0;
  for (let i = 0; i < instances.count; i++) {
    const part = parts[instances.partIndex[i] ?? 0];
    if (!part) continue;
    const o = i * INSTANCE_MATRIX_FLOATS;
    for (let s = 0; s < part.studPrimitiveIndex.length; s++, stud++) {
      if (!bakedVisible(bakedCover, stud)) continue;
      const t = count * INSTANCE_MATRIX_FLOATS;
      composeInto(
        instances.matrices,
        o,
        part.studMatrices,
        s * INSTANCE_MATRIX_FLOATS,
        matrices,
        t,
      );
      const code = part.studColors[s] ?? INHERIT_COLOR;
      primitiveIndex[count] = part.studPrimitiveIndex[s] ?? 0;
      owner[count] = i;
      colorIndex[count] =
        code === INHERIT_COLOR ? (instances.colorIndex[i] ?? 0) : colors.indexOfCode(code);
      count++;
    }
  }
  return {
    count,
    primitiveIndex: primitiveIndex.slice(0, count),
    colorIndex: colorIndex.slice(0, count),
    matrices: matrices.slice(0, count * INSTANCE_MATRIX_FLOATS),
    part: owner.slice(0, count),
  };
}
