import {
  COLOR_CHANNELS,
  GHOST_PART_PLAIN,
  INSTANCE_MATRIX_FLOATS,
  type ChunkInstances,
} from "../scene-backend.ts";
import { grownCapacity, slimCapacity } from "./grown-capacity.ts";
import type { StudBasisTable } from "./stud-basis-table.ts";

export const MATRIX4_FLOATS = 16;

export function writeMatrix4(
  source: Float32Array,
  sourceIndex: number,
  target: Float32Array,
  targetIndex: number,
): void {
  const s = sourceIndex * INSTANCE_MATRIX_FLOATS;
  const t = targetIndex * MATRIX4_FLOATS;
  target[t] = source[s] ?? 0;
  target[t + 1] = source[s + 4] ?? 0;
  target[t + 2] = source[s + 8] ?? 0;
  target[t + 3] = 0;
  target[t + 4] = source[s + 1] ?? 0;
  target[t + 5] = source[s + 5] ?? 0;
  target[t + 6] = source[s + 9] ?? 0;
  target[t + 7] = 0;
  target[t + 8] = source[s + 2] ?? 0;
  target[t + 9] = source[s + 6] ?? 0;
  target[t + 10] = source[s + 10] ?? 0;
  target[t + 11] = 0;
  target[t + 12] = source[s + 3] ?? 0;
  target[t + 13] = source[s + 7] ?? 0;
  target[t + 14] = source[s + 11] ?? 0;
  target[t + 15] = 1;
}

const CLASS_NOT_UPRIGHT = 1;
const CLASS_VOXELIZED = 2;
const CLASS_MIRRORED = 4;
const UPRIGHT_TOLERANCE = 1e-6;

export interface InstanceRuns {
  readonly shape: Uint16Array;
  readonly lookSlot: Uint8Array;
  readonly instanceClass: Uint8Array;
  readonly start: Uint32Array;
  readonly end: Uint32Array;
}

export interface InstancePage {
  readonly originX: number;
  readonly originZ: number;
  readonly partCount: number;
  readonly instanceCount: number;
  readonly matrices: Float32Array;
  readonly linearColors: Float32Array;
  readonly colorIndex: Uint32Array;
  readonly voxelized: Uint8Array;
  readonly shape: Uint16Array;
  readonly studTranslations: Float32Array;
  readonly studBasisAndColorIndex: Uint32Array;
  readonly studMirrored: Uint8Array;
  readonly owners: Uint32Array;
  readonly partRuns: InstanceRuns;
  readonly studRuns: InstanceRuns;
}

export interface InstanceMarks {
  readonly parts: Uint8Array | null;
  readonly studs: Uint8Array | null;
}

export const TRANSLATION_FLOATS = 3;
export const STUD_BASIS_INDEX_MASK = 0xffff;
export const STUD_COLOR_INDEX_SHIFT = 16;

interface RunKeys {
  readonly count: number;
  readonly shape: ArrayLike<number>;
}

interface PartSource extends RunKeys {
  readonly matrices: Float32Array;
  readonly colorIndex: ArrayLike<number>;
  readonly voxelized: ArrayLike<number>;
  readonly owners: ArrayLike<number> | null;
}

interface StudSource extends RunKeys {
  readonly translations: Float32Array;
  readonly basisAndColorIndex: Uint32Array;
  readonly mirrored: Uint8Array;
  readonly owners: ArrayLike<number> | null;
}

export function isNotUpright(instanceClass: number): boolean {
  return (instanceClass & CLASS_NOT_UPRIGHT) !== 0;
}

export function isVoxelized(instanceClass: number): boolean {
  return (instanceClass & CLASS_VOXELIZED) !== 0;
}

export function isMirrored(instanceClass: number): boolean {
  return (instanceClass & CLASS_MIRRORED) !== 0;
}

function sameHandedness(a: number, b: number): boolean {
  return (a & CLASS_MIRRORED) === (b & CLASS_MIRRORED);
}

function isMirroredMatrix4(matrices: Float32Array, i: number): boolean {
  const o = i * MATRIX4_FLOATS;
  const xx = matrices[o] ?? 0;
  const xy = matrices[o + 4] ?? 0;
  const xz = matrices[o + 8] ?? 0;
  const yx = matrices[o + 1] ?? 0;
  const yy = matrices[o + 5] ?? 0;
  const yz = matrices[o + 9] ?? 0;
  const zx = matrices[o + 2] ?? 0;
  const zy = matrices[o + 6] ?? 0;
  const zz = matrices[o + 10] ?? 0;
  return xx * (yy * zz - yz * zy) - xy * (yx * zz - yz * zx) + xz * (yx * zy - yy * zx) < 0;
}

function isMirroredRows(matrices: Float32Array, i: number): boolean {
  const o = i * INSTANCE_MATRIX_FLOATS;
  const xx = matrices[o] ?? 0;
  const xy = matrices[o + 1] ?? 0;
  const xz = matrices[o + 2] ?? 0;
  const yx = matrices[o + 4] ?? 0;
  const yy = matrices[o + 5] ?? 0;
  const yz = matrices[o + 6] ?? 0;
  const zx = matrices[o + 8] ?? 0;
  const zy = matrices[o + 9] ?? 0;
  const zz = matrices[o + 10] ?? 0;
  return xx * (yy * zz - yz * zy) - xy * (yx * zz - yz * zx) + xz * (yx * zy - yy * zx) < 0;
}

export function studBasisIndexOf(basisAndColorIndex: number): number {
  return basisAndColorIndex & STUD_BASIS_INDEX_MASK;
}

export function studColorIndexOf(basisAndColorIndex: number): number {
  return basisAndColorIndex >>> STUD_COLOR_INDEX_SHIFT;
}

function isUpright(matrices: Float32Array, i: number): boolean {
  const o = i * MATRIX4_FLOATS;
  return (
    Math.abs(matrices[o + 4] ?? 0) < UPRIGHT_TOLERANCE &&
    Math.abs(matrices[o + 6] ?? 0) < UPRIGHT_TOLERANCE &&
    Math.abs(matrices[o + 1] ?? 0) < UPRIGHT_TOLERANCE &&
    Math.abs(matrices[o + 9] ?? 0) < UPRIGHT_TOLERANCE &&
    Math.abs((matrices[o + 5] ?? 0) - 1) < UPRIGHT_TOLERANCE
  );
}

function writePartClasses(parts: PartSource, classes: Uint8Array): void {
  for (let i = 0; i < parts.count; i++) {
    const voxelized = (parts.voxelized[i] ?? 0) !== 0 ? CLASS_VOXELIZED : 0;
    const mirrored = isMirroredMatrix4(parts.matrices, i) ? CLASS_MIRRORED : 0;
    classes[i] = voxelized | mirrored | (isUpright(parts.matrices, i) ? 0 : CLASS_NOT_UPRIGHT);
  }
}

function writeStudClasses(studs: StudSource, classes: Uint8Array): void {
  for (let i = 0; i < studs.count; i++) {
    classes[i] = (studs.mirrored[i] ?? 0) !== 0 ? CLASS_MIRRORED : 0;
  }
}

function writePartSlots(parts: PartSource, colorLookSlot: Uint8Array, slots: Uint8Array): void {
  for (let i = 0; i < parts.count; i++) slots[i] = colorLookSlot[parts.colorIndex[i] ?? 0] ?? 0;
}

function writeStudSlots(studs: StudSource, colorLookSlot: Uint8Array, slots: Uint8Array): void {
  for (let i = 0; i < studs.count; i++) {
    slots[i] = colorLookSlot[studColorIndexOf(studs.basisAndColorIndex[i] ?? 0)] ?? 0;
  }
}

const SLOT_KEY_SPAN = 256;
const SHAPE_KEY_SPAN = SLOT_KEY_SPAN * SLOT_KEY_SPAN;

interface OrderScratch {
  readonly keys: Float64Array;
  readonly sorted: Uint32Array;
  readonly groupStart: Uint32Array;
  readonly firstIndex: Uint32Array;
  readonly groups: Uint32Array;
  readonly buckets: KeyBuckets;
}

function orderScratch(count: number, buckets = new KeyBuckets()): OrderScratch {
  return {
    keys: new Float64Array(count),
    sorted: new Uint32Array(count),
    groupStart: new Uint32Array(count + 1),
    firstIndex: new Uint32Array(count),
    groups: new Uint32Array(count),
    buckets,
  };
}

const NO_BUCKET = -1;
const INITIAL_BUCKET_SLOTS = 16;
const HASH_MULTIPLIER = 0x9e3779b1;
const UINT32_BITS = 32;

class KeyBuckets {
  private slotKey = new Float64Array(INITIAL_BUCKET_SLOTS);
  private slotBucket = new Int32Array(INITIAL_BUCKET_SLOTS).fill(NO_BUCKET);
  private slotBits = Math.log2(INITIAL_BUCKET_SLOTS);
  private bucketKey = new Float64Array(INITIAL_BUCKET_SLOTS);
  private bucketSlot = new Uint32Array(INITIAL_BUCKET_SLOTS);
  private bucketStart = new Uint32Array(INITIAL_BUCKET_SLOTS);
  private bucketOrder = new Uint32Array(INITIAL_BUCKET_SLOTS);
  private bucketSorted = new Uint32Array(INITIAL_BUCKET_SLOTS);
  private bucketOf = new Uint32Array(0);
  private size = 0;

  sort(indices: Uint32Array, count: number, keys: Float64Array, out: Uint32Array): void {
    if (count > this.bucketOf.length)
      this.bucketOf = new Uint32Array(grownCapacity(this.bucketOf.length, count));
    for (let i = 0; i < count; i++) {
      const bucket = this.bucketFor(keys[i] ?? 0);
      this.bucketOf[i] = bucket;
      this.bucketStart[bucket] = (this.bucketStart[bucket] ?? 0) + 1;
    }
    for (let b = 0; b < this.size; b++) this.bucketOrder[b] = b;
    sortByKey(this.bucketOrder, this.size, this.bucketKey, this.bucketSorted);
    let at = 0;
    for (let r = 0; r < this.size; r++) {
      const bucket = this.bucketOrder[r] ?? 0;
      const size = this.bucketStart[bucket] ?? 0;
      this.bucketStart[bucket] = at;
      at += size;
    }
    for (let i = 0; i < count; i++) {
      const bucket = this.bucketOf[i] ?? 0;
      const slot = this.bucketStart[bucket] ?? 0;
      out[slot] = indices[i] ?? 0;
      this.bucketStart[bucket] = slot + 1;
    }
    for (let i = 0; i < count; i++) indices[i] = out[i] ?? 0;
    this.clear();
  }

  private bucketFor(key: number): number {
    let slot = this.slotOf(key);
    while ((this.slotBucket[slot] ?? NO_BUCKET) !== NO_BUCKET) {
      if (this.slotKey[slot] === key) return this.slotBucket[slot] ?? 0;
      slot = (slot + 1) & (this.slotKey.length - 1);
    }
    if ((this.size + 1) * 2 > this.slotKey.length) {
      this.grow();
      return this.bucketFor(key);
    }
    const bucket = this.size++;
    this.slotKey[slot] = key;
    this.slotBucket[slot] = bucket;
    this.bucketKey[bucket] = key;
    this.bucketSlot[bucket] = slot;
    this.bucketStart[bucket] = 0;
    return bucket;
  }

  private slotOf(key: number): number {
    return Math.imul(key >>> 0, HASH_MULTIPLIER) >>> (UINT32_BITS - this.slotBits);
  }

  private grow(): void {
    const slots = this.slotKey.length * 2;
    const keys = this.bucketKey.subarray(0, this.size);
    const counts = this.bucketStart.subarray(0, this.size);
    const size = this.size;
    const keptKeys = Float64Array.from(keys);
    const keptCounts = Uint32Array.from(counts);
    this.slotKey = new Float64Array(slots);
    this.slotBucket = new Int32Array(slots).fill(NO_BUCKET);
    this.slotBits++;
    this.bucketKey = new Float64Array(slots);
    this.bucketSlot = new Uint32Array(slots);
    this.bucketStart = new Uint32Array(slots);
    this.bucketOrder = new Uint32Array(slots);
    this.bucketSorted = new Uint32Array(slots);
    this.size = 0;
    for (let b = 0; b < size; b++) {
      const bucket = this.bucketFor(keptKeys[b] ?? 0);
      this.bucketStart[bucket] = keptCounts[b] ?? 0;
    }
  }

  private clear(): void {
    for (let b = 0; b < this.size; b++) this.slotBucket[this.bucketSlot[b] ?? 0] = NO_BUCKET;
    this.size = 0;
  }
}

function sortByKey(
  indices: Uint32Array,
  count: number,
  keys: ArrayLike<number>,
  scratch: Uint32Array,
): void {
  let source = indices;
  let target = scratch;
  for (let width = 1; width < count; width *= 2) {
    for (let low = 0; low < count; low += 2 * width) {
      const middle = Math.min(low + width, count);
      const high = Math.min(low + 2 * width, count);
      let left = low;
      let right = middle;
      let out = low;
      while (left < middle && right < high) {
        const a = source[left] ?? 0;
        const b = source[right] ?? 0;
        if (((keys[a] ?? 0) - (keys[b] ?? 0) || a - b) < 0) {
          target[out++] = a;
          left++;
        } else {
          target[out++] = b;
          right++;
        }
      }
      while (left < middle) target[out++] = source[left++] ?? 0;
      while (right < high) target[out++] = source[right++] ?? 0;
    }
    const swapped = source;
    source = target;
    target = swapped;
  }
  if (source !== indices) {
    for (let i = 0; i < count; i++) indices[i] = source[i] ?? 0;
  }
}

function writePageOrder(
  keys: RunKeys,
  slots: Uint8Array,
  classes: Uint8Array,
  order: Uint32Array,
  scratch: OrderScratch,
): void {
  const { shape } = keys;
  const sortKeys = scratch.keys;
  for (let i = 0; i < keys.count; i++) {
    order[i] = i;
    sortKeys[i] =
      (shape[i] ?? 0) * SHAPE_KEY_SPAN + (slots[i] ?? 0) * SLOT_KEY_SPAN + (classes[i] ?? 0);
  }
  scratch.buckets.sort(order, keys.count, sortKeys, scratch.sorted);
  orderGroupsByFirstIndex(order, keys, slots, classes, scratch);
}

function sameGroup(
  keys: RunKeys,
  slots: Uint8Array,
  classes: Uint8Array,
  a: number,
  b: number,
): boolean {
  return (
    keys.shape[a] === keys.shape[b] &&
    slots[a] === slots[b] &&
    sameHandedness(classes[a] ?? 0, classes[b] ?? 0)
  );
}

function orderGroupsByFirstIndex(
  order: Uint32Array,
  keys: RunKeys,
  slots: Uint8Array,
  classes: Uint8Array,
  scratch: OrderScratch,
): void {
  const { groupStart, firstIndex, groups, sorted } = scratch;
  const count = keys.count;
  let groupCount = 0;
  for (let n = 0; n < count; n++) {
    const i = order[n] ?? 0;
    if (n === 0 || !sameGroup(keys, slots, classes, i, order[n - 1] ?? 0)) {
      groupStart[groupCount] = n;
      firstIndex[groupCount] = i;
      groupCount++;
    } else if (i < (firstIndex[groupCount - 1] ?? 0)) {
      firstIndex[groupCount - 1] = i;
    }
  }
  groupStart[groupCount] = count;
  for (let g = 0; g < groupCount; g++) groups[g] = g;
  sortByKey(groups, groupCount, firstIndex, sorted);
  let to = 0;
  for (let k = 0; k < groupCount; k++) {
    const g = groups[k] ?? 0;
    for (let n = groupStart[g] ?? 0; n < (groupStart[g + 1] ?? 0); n++) {
      sorted[to++] = order[n] ?? 0;
    }
  }
  for (let n = 0; n < count; n++) order[n] = sorted[n] ?? 0;
}

function sameRun(
  keys: RunKeys,
  slots: Uint8Array,
  classes: Uint8Array,
  a: number,
  b: number,
): boolean {
  return keys.shape[a] === keys.shape[b] && slots[a] === slots[b] && classes[a] === classes[b];
}

function runCountOf(
  keys: RunKeys,
  order: Uint32Array,
  slots: Uint8Array,
  classes: Uint8Array,
): number {
  let count = 0;
  for (let n = 0; n < keys.count; n++) {
    if (n === 0 || !sameRun(keys, slots, classes, order[n] ?? 0, order[n - 1] ?? 0)) count++;
  }
  return count;
}

function emptyRuns(count: number): InstanceRuns {
  return {
    shape: new Uint16Array(count),
    lookSlot: new Uint8Array(count),
    instanceClass: new Uint8Array(count),
    start: new Uint32Array(count),
    end: new Uint32Array(count),
  };
}

function writeRuns(
  keys: RunKeys,
  order: Uint32Array,
  slots: Uint8Array,
  classes: Uint8Array,
  pageOffset: number,
  runs: InstanceRuns,
): void {
  let run = -1;
  for (let n = 0; n < keys.count; n++) {
    const i = order[n] ?? 0;
    if (n === 0 || !sameRun(keys, slots, classes, i, order[n - 1] ?? 0)) {
      run++;
      runs.shape[run] = keys.shape[i] ?? 0;
      runs.lookSlot[run] = slots[i] ?? 0;
      runs.instanceClass[run] = classes[i] ?? 0;
      runs.start[run] = pageOffset + n;
    }
    runs.end[run] = pageOffset + n + 1;
  }
}

function copyParts(
  parts: PartSource,
  order: Uint32Array,
  linearColors: Float32Array,
  page: InstancePage,
  partMarks: ArrayLike<number> | null,
  marksOut: Uint8Array | null,
): void {
  for (let n = 0; n < parts.count; n++) {
    const i = order[n] ?? 0;
    for (let f = 0; f < MATRIX4_FLOATS; f++) {
      page.matrices[n * MATRIX4_FLOATS + f] = parts.matrices[i * MATRIX4_FLOATS + f] ?? 0;
    }
    const color = parts.colorIndex[i] ?? 0;
    for (let channel = 0; channel < COLOR_CHANNELS; channel++) {
      page.linearColors[n * COLOR_CHANNELS + channel] =
        linearColors[color * COLOR_CHANNELS + channel] ?? 0;
    }
    page.colorIndex[n] = color;
    page.shape[n] = parts.shape[i] ?? 0;
    page.voxelized[n] = parts.voxelized[i] ?? 0;
    page.owners[n] = parts.owners?.[i] ?? 0;
    if (marksOut) marksOut[n] = partMarks?.[i] ?? GHOST_PART_PLAIN;
  }
}

function copyStuds(
  studs: StudSource,
  order: Uint32Array,
  page: InstancePage,
  studMarks: ArrayLike<number> | null,
  studMarksFrom: number,
  marksOut: Uint8Array | null,
): void {
  for (let n = 0; n < studs.count; n++) {
    const i = order[n] ?? 0;
    for (let axis = 0; axis < TRANSLATION_FLOATS; axis++) {
      page.studTranslations[n * TRANSLATION_FLOATS + axis] =
        studs.translations[i * TRANSLATION_FLOATS + axis] ?? 0;
    }
    page.studBasisAndColorIndex[n] = studs.basisAndColorIndex[i] ?? 0;
    page.studMirrored[n] = studs.mirrored[i] ?? 0;
    page.owners[page.partCount + n] = studs.owners?.[i] ?? 0;
    page.shape[page.partCount + n] = studs.shape[i] ?? 0;
    if (marksOut) {
      marksOut[page.partCount + n] = studMarks?.[studMarksFrom + i] ?? GHOST_PART_PLAIN;
    }
  }
}

function build(
  originX: number,
  originZ: number,
  parts: PartSource,
  studs: StudSource,
  linearColors: Float32Array,
  colorLookSlot: Uint8Array,
  partMarks: ArrayLike<number> | null,
  studMarks: ArrayLike<number> | null,
  studMarksFrom: number,
  marksOut: Uint8Array | null,
): InstancePage {
  const scratch = orderScratch(Math.max(parts.count, studs.count));
  const partSlots = new Uint8Array(parts.count);
  const partClasses = new Uint8Array(parts.count);
  const partOrder = new Uint32Array(parts.count);
  writePartSlots(parts, colorLookSlot, partSlots);
  writePartClasses(parts, partClasses);
  writePageOrder(parts, partSlots, partClasses, partOrder, scratch);
  const studSlots = new Uint8Array(studs.count);
  const studClasses = new Uint8Array(studs.count);
  const studOrder = new Uint32Array(studs.count);
  writeStudSlots(studs, colorLookSlot, studSlots);
  writeStudClasses(studs, studClasses);
  writePageOrder(studs, studSlots, studClasses, studOrder, scratch);
  const partRuns = emptyRuns(runCountOf(parts, partOrder, partSlots, partClasses));
  const studRuns = emptyRuns(runCountOf(studs, studOrder, studSlots, studClasses));
  writeRuns(parts, partOrder, partSlots, partClasses, 0, partRuns);
  writeRuns(studs, studOrder, studSlots, studClasses, parts.count, studRuns);
  const page: InstancePage = {
    originX,
    originZ,
    partCount: parts.count,
    instanceCount: parts.count + studs.count,
    matrices: new Float32Array(parts.count * MATRIX4_FLOATS),
    linearColors: new Float32Array(parts.count * COLOR_CHANNELS),
    colorIndex: new Uint32Array(parts.count),
    voxelized: new Uint8Array(parts.count),
    shape: new Uint16Array(parts.count + studs.count),
    studTranslations: new Float32Array(studs.count * TRANSLATION_FLOATS),
    studBasisAndColorIndex: new Uint32Array(studs.count),
    studMirrored: new Uint8Array(studs.count),
    owners: new Uint32Array(parts.count + studs.count),
    partRuns,
    studRuns,
  };
  copyParts(parts, partOrder, linearColors, page, partMarks, marksOut);
  copyStuds(studs, studOrder, page, studMarks, studMarksFrom, marksOut);
  return page;
}

function writeMatrices4(source: Float32Array, count: number, target: Float32Array): void {
  for (let i = 0; i < count; i++) writeMatrix4(source, i, target, i);
}

function writeStudSource(
  instances: ChunkInstances,
  studBases: StudBasisTable,
  translations: Float32Array,
  basisAndColorIndex: Uint32Array,
  mirrored: Uint8Array,
): void {
  const { studs } = instances;
  for (let i = 0; i < studs.count; i++) {
    const s = i * INSTANCE_MATRIX_FLOATS;
    translations[i * TRANSLATION_FLOATS] = studs.matrices[s + 3] ?? 0;
    translations[i * TRANSLATION_FLOATS + 1] = studs.matrices[s + 7] ?? 0;
    translations[i * TRANSLATION_FLOATS + 2] = studs.matrices[s + 11] ?? 0;
    const color = studs.colorIndex[i] ?? 0;
    basisAndColorIndex[i] =
      ((color << STUD_COLOR_INDEX_SHIFT) | studBases.indexOf(studs.matrices, i)) >>> 0;
    mirrored[i] = isMirroredRows(studs.matrices, i) ? 1 : 0;
  }
}

function studSourceOf(instances: ChunkInstances, studBases: StudBasisTable): StudSource {
  const { studs } = instances;
  const translations = new Float32Array(studs.count * TRANSLATION_FLOATS);
  const basisAndColorIndex = new Uint32Array(studs.count);
  const mirrored = new Uint8Array(studs.count);
  writeStudSource(instances, studBases, translations, basisAndColorIndex, mirrored);
  return {
    count: studs.count,
    shape: studs.primitiveIndex,
    translations,
    basisAndColorIndex,
    mirrored,
    owners: instances.studOwners ?? null,
  };
}

function checkedMarks(marks: Uint8Array | null, count: number, of: string): Uint8Array | null {
  if (marks && marks.length < count) {
    throw new Error(`${marks.length} marks can't cover ${count} ${of}`);
  }
  return marks;
}

export function pageOf(
  instances: ChunkInstances,
  linearColors: Float32Array,
  colorLookSlot: Uint8Array,
  studBases: StudBasisTable,
  marks: InstanceMarks | null = null,
  marksOut: Uint8Array | null = null,
): InstancePage {
  const studCount = instances.studs.count;
  const matrices = new Float32Array(instances.count * MATRIX4_FLOATS);
  writeMatrices4(instances.matrices, instances.count, matrices);
  return build(
    instances.originX,
    instances.originZ,
    {
      count: instances.count,
      matrices,
      shape: instances.partIndex,
      colorIndex: instances.colorIndex,
      voxelized: instances.voxelized ?? new Uint8Array(instances.count),
      owners: instances.owners ?? null,
    },
    studSourceOf(instances, studBases),
    linearColors,
    colorLookSlot,
    checkedMarks(marks?.parts ?? null, instances.count, "parts"),
    checkedMarks(marks?.studs ?? null, studCount, "studs"),
    0,
    checkedMarks(marksOut, instances.count + studCount, "instances"),
  );
}

type PooledArray = Uint8Array | Uint16Array | Uint32Array | Float32Array | Float64Array;

export interface StorageKeep {
  readonly views: number;
  readonly grown: (capacity: number, needed: number) => number;
}

const NO_VIEW = -1;
const KEPT_IN_FIELDS = 4;

export const HELD_STORAGE: StorageKeep = { views: 64, grown: grownCapacity };
export const CHUNK_STORAGE: StorageKeep = { views: KEPT_IN_FIELDS, grown: slimCapacity };

class KeptViews<T> {
  private lengthA = NO_VIEW;
  private viewA: T | null = null;
  private lengthB = NO_VIEW;
  private viewB: T | null = null;
  private lengthC = NO_VIEW;
  private viewC: T | null = null;
  private lengthD = NO_VIEW;
  private viewD: T | null = null;
  private more: Map<number, T> | null = null;

  constructor(protected readonly keep: StorageKeep) {}

  protected keptView(length: number): T | null {
    if (length === this.lengthA && this.viewA) return this.viewA;
    if (length === this.lengthB && this.viewB) return this.viewB;
    if (length === this.lengthC && this.viewC) return this.viewC;
    if (length === this.lengthD && this.viewD) return this.viewD;
    return this.more?.get(length) ?? null;
  }

  protected keepView(length: number, made: T): void {
    if (this.keep.views > KEPT_IN_FIELDS) {
      this.more ??= new Map();
      if (this.more.size >= this.keep.views - KEPT_IN_FIELDS) this.more.clear();
      this.more.set(length, made);
    }
    this.lengthD = this.lengthC;
    this.viewD = this.viewC;
    this.lengthC = this.lengthB;
    this.viewC = this.viewB;
    this.lengthB = this.lengthA;
    this.viewB = this.viewA;
    this.lengthA = length;
    this.viewA = made;
  }

  protected forgetViews(): void {
    this.lengthA = NO_VIEW;
    this.viewA = null;
    this.lengthB = NO_VIEW;
    this.viewB = null;
    this.lengthC = NO_VIEW;
    this.viewC = null;
    this.lengthD = NO_VIEW;
    this.viewD = null;
    this.more?.clear();
  }
}

class GrownArray<T extends PooledArray> extends KeptViews<T> {
  private array: T;

  constructor(
    private readonly make: (length: number) => T,
    private readonly view: (array: T, length: number) => T,
    keep: StorageKeep,
  ) {
    super(keep);
    this.array = make(0);
  }

  atLeast(length: number): T {
    if (length > this.array.length) this.grow(length);
    return this.array;
  }

  exactly(length: number): T {
    if (length > this.array.length) this.grow(length);
    const kept = this.keptView(length);
    if (kept) return kept;
    const made = this.view(this.array, length);
    this.keepView(length, made);
    return made;
  }

  private grow(length: number): void {
    this.array = this.make(this.keep.grown(this.array.length, length));
    this.forgetViews();
  }
}
const makeUint8 = (length: number): Uint8Array<ArrayBuffer> => new Uint8Array(length);
const makeUint16 = (length: number): Uint16Array<ArrayBuffer> => new Uint16Array(length);
const makeUint32 = (length: number): Uint32Array<ArrayBuffer> => new Uint32Array(length);
const makeFloat32 = (length: number): Float32Array<ArrayBuffer> => new Float32Array(length);
const viewUint8 = (array: Uint8Array<ArrayBuffer>, length: number): Uint8Array<ArrayBuffer> =>
  array.subarray(0, length);
const viewUint16 = (array: Uint16Array<ArrayBuffer>, length: number): Uint16Array<ArrayBuffer> =>
  array.subarray(0, length);
const viewUint32 = (array: Uint32Array<ArrayBuffer>, length: number): Uint32Array<ArrayBuffer> =>
  array.subarray(0, length);
const viewFloat32 = (array: Float32Array<ArrayBuffer>, length: number): Float32Array<ArrayBuffer> =>
  array.subarray(0, length);

function grownUint8(keep: StorageKeep = HELD_STORAGE): GrownArray<Uint8Array<ArrayBuffer>> {
  return new GrownArray(makeUint8, viewUint8, keep);
}

function grownUint16(keep: StorageKeep = HELD_STORAGE): GrownArray<Uint16Array<ArrayBuffer>> {
  return new GrownArray(makeUint16, viewUint16, keep);
}

function grownUint32(keep: StorageKeep = HELD_STORAGE): GrownArray<Uint32Array<ArrayBuffer>> {
  return new GrownArray(makeUint32, viewUint32, keep);
}

function grownFloat32(keep: StorageKeep = HELD_STORAGE): GrownArray<Float32Array<ArrayBuffer>> {
  return new GrownArray(makeFloat32, viewFloat32, keep);
}

class GrownRuns extends KeptViews<InstanceRuns> {
  private capacity = 0;
  private shape = new Uint16Array(0);
  private lookSlot = new Uint8Array(0);
  private instanceClass = new Uint8Array(0);
  private start = new Uint32Array(0);
  private end = new Uint32Array(0);

  exactly(count: number): InstanceRuns {
    if (count > this.capacity) this.grow(count);
    const kept = this.keptView(count);
    if (kept) return kept;
    const runs: InstanceRuns = {
      shape: this.shape.subarray(0, count),
      lookSlot: this.lookSlot.subarray(0, count),
      instanceClass: this.instanceClass.subarray(0, count),
      start: this.start.subarray(0, count),
      end: this.end.subarray(0, count),
    };
    this.keepView(count, runs);
    return runs;
  }

  private grow(count: number): void {
    this.capacity = this.keep.grown(this.capacity, count);
    this.shape = new Uint16Array(this.capacity);
    this.lookSlot = new Uint8Array(this.capacity);
    this.instanceClass = new Uint8Array(this.capacity);
    this.start = new Uint32Array(this.capacity);
    this.end = new Uint32Array(this.capacity);
    this.forgetViews();
  }
}

const NO_RUNS: InstanceRuns = emptyRuns(0);

class PooledPartSource implements PartSource {
  count = 0;
  matrices = new Float32Array(0);
  shape: ArrayLike<number> = NO_RUNS.shape;
  colorIndex: ArrayLike<number> = NO_RUNS.shape;
  voxelized: ArrayLike<number> = NO_RUNS.lookSlot;
  owners: ArrayLike<number> | null = null;
}

class PooledStudSource implements StudSource {
  count = 0;
  shape: ArrayLike<number> = NO_RUNS.shape;
  translations = new Float32Array(0);
  basisAndColorIndex = new Uint32Array(0);
  mirrored = new Uint8Array(0);
  owners: ArrayLike<number> | null = null;
}

class PooledPage implements InstancePage {
  originX = 0;
  originZ = 0;
  partCount = 0;
  instanceCount = 0;
  matrices = new Float32Array(0);
  linearColors = new Float32Array(0);
  colorIndex = new Uint32Array(0);
  voxelized = new Uint8Array(0);
  shape = new Uint16Array(0);
  studTranslations = new Float32Array(0);
  studBasisAndColorIndex = new Uint32Array(0);
  studMirrored = new Uint8Array(0);
  owners = new Uint32Array(0);
  partRuns = NO_RUNS;
  studRuns = NO_RUNS;
}

export class PageWriteScratch {
  readonly parts = new PooledPartSource();
  readonly studs = new PooledStudSource();
  readonly sourceMatrices = grownFloat32();
  readonly sourceVoxelized = grownUint8();
  readonly sourceTranslations = grownFloat32();
  readonly sourceBasisAndColorIndex = grownUint32();
  readonly sourceMirrored = grownUint8();
  readonly partSlots = grownUint8();
  readonly partClasses = grownUint8();
  readonly partOrder = grownUint32();
  readonly studSlots = grownUint8();
  readonly studClasses = grownUint8();
  readonly studOrder = grownUint32();
  private scratchCapacity = 0;
  private scratch = orderScratch(0);

  orderScratchFor(count: number): OrderScratch {
    if (count > this.scratchCapacity) {
      this.scratchCapacity = grownCapacity(this.scratchCapacity, count);
      this.scratch = orderScratch(this.scratchCapacity, this.scratch.buckets);
    }
    return this.scratch;
  }
}

export class PooledInstancePage {
  private readonly page = new PooledPage();
  private readonly matrices: GrownArray<Float32Array<ArrayBuffer>>;
  private readonly linearColors: GrownArray<Float32Array<ArrayBuffer>>;
  private readonly colorIndex: GrownArray<Uint32Array<ArrayBuffer>>;
  private readonly voxelized: GrownArray<Uint8Array<ArrayBuffer>>;
  private readonly shape: GrownArray<Uint16Array<ArrayBuffer>>;
  private readonly studTranslations: GrownArray<Float32Array<ArrayBuffer>>;
  private readonly studBasisAndColorIndex: GrownArray<Uint32Array<ArrayBuffer>>;
  private readonly studMirrored: GrownArray<Uint8Array<ArrayBuffer>>;
  private readonly owners: GrownArray<Uint32Array<ArrayBuffer>>;
  private readonly partRuns: GrownRuns;
  private readonly studRuns: GrownRuns;

  constructor(
    private readonly scratch: PageWriteScratch = new PageWriteScratch(),
    keep: StorageKeep = HELD_STORAGE,
  ) {
    this.matrices = grownFloat32(keep);
    this.linearColors = grownFloat32(keep);
    this.colorIndex = grownUint32(keep);
    this.voxelized = grownUint8(keep);
    this.shape = grownUint16(keep);
    this.studTranslations = grownFloat32(keep);
    this.studBasisAndColorIndex = grownUint32(keep);
    this.studMirrored = grownUint8(keep);
    this.owners = grownUint32(keep);
    this.partRuns = new GrownRuns(keep);
    this.studRuns = new GrownRuns(keep);
  }

  write(
    instances: ChunkInstances,
    linearColors: Float32Array,
    colorLookSlot: Uint8Array,
    studBases: StudBasisTable,
    marks: InstanceMarks | null = null,
    marksOut: Uint8Array | null = null,
  ): InstancePage {
    const shared = this.scratch;
    const parts = readParts(instances, shared);
    const studs = readStuds(instances, studBases, shared);
    const scratch = shared.orderScratchFor(Math.max(parts.count, studs.count));
    const partSlots = shared.partSlots.atLeast(parts.count);
    const partClasses = shared.partClasses.atLeast(parts.count);
    const partOrder = shared.partOrder.atLeast(parts.count);
    writePartSlots(parts, colorLookSlot, partSlots);
    writePartClasses(parts, partClasses);
    writePageOrder(parts, partSlots, partClasses, partOrder, scratch);
    const studSlots = shared.studSlots.atLeast(studs.count);
    const studClasses = shared.studClasses.atLeast(studs.count);
    const studOrder = shared.studOrder.atLeast(studs.count);
    writeStudSlots(studs, colorLookSlot, studSlots);
    writeStudClasses(studs, studClasses);
    writePageOrder(studs, studSlots, studClasses, studOrder, scratch);
    const page = this.page;
    page.originX = instances.originX;
    page.originZ = instances.originZ;
    page.partCount = parts.count;
    page.instanceCount = parts.count + studs.count;
    page.matrices = this.matrices.exactly(parts.count * MATRIX4_FLOATS);
    page.linearColors = this.linearColors.exactly(parts.count * COLOR_CHANNELS);
    page.colorIndex = this.colorIndex.exactly(parts.count);
    page.voxelized = this.voxelized.exactly(parts.count);
    page.shape = this.shape.exactly(parts.count + studs.count);
    page.studTranslations = this.studTranslations.exactly(studs.count * TRANSLATION_FLOATS);
    page.studBasisAndColorIndex = this.studBasisAndColorIndex.exactly(studs.count);
    page.studMirrored = this.studMirrored.exactly(studs.count);
    page.owners = this.owners.exactly(parts.count + studs.count);
    page.partRuns = this.partRuns.exactly(runCountOf(parts, partOrder, partSlots, partClasses));
    page.studRuns = this.studRuns.exactly(runCountOf(studs, studOrder, studSlots, studClasses));
    writeRuns(parts, partOrder, partSlots, partClasses, 0, page.partRuns);
    writeRuns(studs, studOrder, studSlots, studClasses, parts.count, page.studRuns);
    const allMarksOut = checkedMarks(marksOut, parts.count + studs.count, "instances");
    copyParts(
      parts,
      partOrder,
      linearColors,
      page,
      checkedMarks(marks?.parts ?? null, parts.count, "parts"),
      allMarksOut,
    );
    copyStuds(
      studs,
      studOrder,
      page,
      checkedMarks(marks?.studs ?? null, studs.count, "studs"),
      0,
      allMarksOut,
    );
    return page;
  }
}

function readParts(instances: ChunkInstances, scratch: PageWriteScratch): PartSource {
  const parts = scratch.parts;
  const count = instances.count;
  const matrices = scratch.sourceMatrices.atLeast(count * MATRIX4_FLOATS);
  writeMatrices4(instances.matrices, count, matrices);
  parts.count = count;
  parts.matrices = matrices;
  parts.shape = instances.partIndex;
  parts.colorIndex = instances.colorIndex;
  parts.voxelized = instances.voxelized ?? noVoxels(count, scratch);
  parts.owners = instances.owners ?? null;
  return parts;
}

function noVoxels(count: number, scratch: PageWriteScratch): Uint8Array {
  const voxels = scratch.sourceVoxelized.atLeast(count);
  voxels.fill(0, 0, count);
  return voxels;
}

function readStuds(
  instances: ChunkInstances,
  studBases: StudBasisTable,
  scratch: PageWriteScratch,
): StudSource {
  const studs = scratch.studs;
  const count = instances.studs.count;
  const translations = scratch.sourceTranslations.atLeast(count * TRANSLATION_FLOATS);
  const basisAndColorIndex = scratch.sourceBasisAndColorIndex.atLeast(count);
  const mirrored = scratch.sourceMirrored.atLeast(count);
  writeStudSource(instances, studBases, translations, basisAndColorIndex, mirrored);
  studs.count = count;
  studs.shape = instances.studs.primitiveIndex;
  studs.translations = translations;
  studs.basisAndColorIndex = basisAndColorIndex;
  studs.mirrored = mirrored;
  studs.owners = instances.studOwners ?? null;
  return studs;
}

const LOOK_SLOT_LIMIT = 256;
const UNMAPPED_SLOT = -1;

function colorIndexAt(page: InstancePage, instance: number): number {
  return instance < page.partCount
    ? (page.colorIndex[instance] ?? 0)
    : studColorIndexOf(page.studBasisAndColorIndex[instance - page.partCount] ?? 0);
}

function mapsSlotsOneToOne(
  page: InstancePage,
  runs: InstanceRuns,
  colorLookSlot: Uint8Array,
  newSlotOf: Int16Array,
  oldSlotOf: Int16Array,
): boolean {
  for (let run = 0; run < runs.shape.length; run++) {
    const oldSlot = runs.lookSlot[run] ?? 0;
    for (let i = runs.start[run] ?? 0; i < (runs.end[run] ?? 0); i++) {
      const newSlot = colorLookSlot[colorIndexAt(page, i)] ?? 0;
      const mapped = newSlotOf[oldSlot] ?? UNMAPPED_SLOT;
      if (mapped === UNMAPPED_SLOT) {
        if ((oldSlotOf[newSlot] ?? UNMAPPED_SLOT) !== UNMAPPED_SLOT) return false;
        newSlotOf[oldSlot] = newSlot;
        oldSlotOf[newSlot] = oldSlot;
      } else if (mapped !== newSlot) {
        return false;
      }
    }
  }
  return true;
}

export function preservesLookSlotSharing(page: InstancePage, colorLookSlot: Uint8Array): boolean {
  const newSlotOf = new Int16Array(LOOK_SLOT_LIMIT).fill(UNMAPPED_SLOT);
  const oldSlotOf = new Int16Array(LOOK_SLOT_LIMIT).fill(UNMAPPED_SLOT);
  return (
    mapsSlotsOneToOne(page, page.partRuns, colorLookSlot, newSlotOf, oldSlotOf) &&
    mapsSlotsOneToOne(page, page.studRuns, colorLookSlot, newSlotOf, oldSlotOf)
  );
}

export function regroupedPage(
  page: InstancePage,
  linearColors: Float32Array,
  colorLookSlot: Uint8Array,
  marks: Uint8Array | null = null,
  marksOut: Uint8Array | null = null,
): InstancePage {
  if (!preservesLookSlotSharing(page, colorLookSlot)) {
    throw new Error(
      "a page can only be regrouped when the same colours still share each look slot",
    );
  }
  const parts = page.partCount;
  return build(
    page.originX,
    page.originZ,
    {
      count: parts,
      matrices: page.matrices,
      shape: page.shape,
      colorIndex: page.colorIndex,
      voxelized: page.voxelized,
      owners: page.owners,
    },
    {
      count: page.instanceCount - parts,
      shape: page.shape.subarray(parts),
      translations: page.studTranslations,
      basisAndColorIndex: page.studBasisAndColorIndex,
      mirrored: page.studMirrored,
      owners: page.owners.subarray(parts),
    },
    linearColors,
    colorLookSlot,
    checkedMarks(marks, page.instanceCount, "instances"),
    marks,
    parts,
    checkedMarks(marksOut, page.instanceCount, "instances"),
  );
}

export function groupRunEnd(runs: InstanceRuns, firstRun: number): number {
  let end = firstRun + 1;
  while (
    end < runs.shape.length &&
    runs.shape[end] === runs.shape[firstRun] &&
    runs.lookSlot[end] === runs.lookSlot[firstRun] &&
    sameHandedness(runs.instanceClass[end] ?? 0, runs.instanceClass[firstRun] ?? 0)
  ) {
    end++;
  }
  return end;
}

export function usesAnyShape(runs: InstanceRuns, shapes: ReadonlySet<number>): boolean {
  for (let run = 0; run < runs.shape.length; run++) {
    if (shapes.has(runs.shape[run] ?? 0)) return true;
  }
  return false;
}

export function matricesOf(page: InstancePage, start: number, end: number): Float32Array {
  return page.matrices.subarray(start * MATRIX4_FLOATS, end * MATRIX4_FLOATS);
}

export function linearColorsOf(page: InstancePage, start: number, end: number): Float32Array {
  return page.linearColors.subarray(start * COLOR_CHANNELS, end * COLOR_CHANNELS);
}

export function colorIndicesOf(page: InstancePage, start: number, end: number): Uint32Array {
  return page.colorIndex.subarray(start, end);
}

export function studTranslationsOf(page: InstancePage, start: number, end: number): Float32Array {
  return page.studTranslations.subarray(
    (start - page.partCount) * TRANSLATION_FLOATS,
    (end - page.partCount) * TRANSLATION_FLOATS,
  );
}

export function studBasisAndColorIndexOf(
  page: InstancePage,
  start: number,
  end: number,
): Uint32Array {
  return page.studBasisAndColorIndex.subarray(start - page.partCount, end - page.partCount);
}
