import type { LatticePose } from "../connect/candidate-poses.ts";
import type { WalkReport as MateReport } from "./kernel-placement-walk.ts";
import type { OverlapHit } from "../volume-index.ts";
import type { Footing, PlacementChoice } from "./kernel-search-world.ts";

const INITIAL_WORDS = 64;
const FOOTINGS: ReadonlyArray<Footing> = [
  "mated",
  "table",
  "loose",
  "tips",
  "below-table",
  "nothing",
];
const NO_SHAPE_WORD = -1;
const NOT_ENGAGED = -1;
const ENGAGEMENT_WORDS = 6;
const OVERLAP_WORDS = 9;
export const ABSENT = -1;
const POOLED_ID_SETS = 8;

export class IdSets {
  readonly sets: ReadonlyArray<Set<number>> = Array.from(
    { length: POOLED_ID_SETS },
    () => new Set<number>(),
  );
  next = 0;
}

export class IdList {
  readonly ids: number[] = [];
  count = 0;

  push(id: number): void {
    this.ids[this.count++] = id;
  }

  at(k: number): number {
    return this.ids[k] ?? ABSENT;
  }
}

export class LayoutWords {
  words = new Float64Array(INITIAL_WORDS);
  count = 0;

  reset(): this {
    this.count = 0;
    return this;
  }

  push(value: number): void {
    if (this.count === this.words.length) this.grow(this.count + 1);
    this.words[this.count++] = value;
  }

  private grow(least: number): void {
    const grown = new Float64Array(Math.max(this.words.length * 2, least));
    grown.set(this.words);
    this.words = grown;
  }

  pair(tag: number, value: number): void {
    if (this.count + 2 > this.words.length) this.grow(this.count + 2);
    const words = this.words;
    const at = this.count;
    words[at] = tag;
    words[at + 1] = value;
    this.count = at + 2;
  }

  numbers(values: ArrayLike<number>): void {
    const length = values.length;
    if (this.count + 1 + length > this.words.length) this.grow(this.count + 1 + length);
    const words = this.words;
    let at = this.count;
    words[at++] = length;
    for (let k = 0; k < length; k++) words[at + k] = values[k] ?? 0;
    this.count = at + length;
  }

  text(text: string): void {
    const length = text.length;
    if (this.count + 1 + length > this.words.length) this.grow(this.count + 1 + length);
    const words = this.words;
    let at = this.count;
    words[at++] = length;
    for (let k = 0; k < length; k++) words[at + k] = text.charCodeAt(k);
    this.count = at + length;
  }

  floats(tag: number, values: Float64Array, length: number): void {
    if (this.count + 2 + length > this.words.length) this.grow(this.count + 2 + length);
    const words = this.words;
    let at = this.count;
    words[at++] = tag;
    words[at++] = length;
    for (let k = 0; k < length; k++) words[at + k] = values[k] ?? 0;
    this.count = at + length;
  }

  ints(tag: number, values: Int32Array | Uint32Array, length: number): void {
    if (this.count + 2 + length > this.words.length) this.grow(this.count + 2 + length);
    const words = this.words;
    let at = this.count;
    words[at++] = tag;
    words[at++] = length;
    for (let k = 0; k < length; k++) words[at + k] = values[k] ?? 0;
    this.count = at + length;
  }

  copy(values: ArrayLike<number>, from: number, count: number): void {
    if (this.count + count > this.words.length) this.grow(this.count + count);
    const words = this.words;
    let at = this.count;
    for (let k = 0; k < count; k++) words[at++] = values[from + k] ?? 0;
    this.count = at;
  }

  pose(pose: LatticePose): void {
    this.push(pose.x);
    this.push(pose.z);
    this.push(pose.yPlates);
    this.push(pose.rot);
  }

  readonly pushId = (id: number): void => {
    this.push(id);
  };

  ids(ids: ReadonlySet<number>): void {
    this.push(ids.size);
    ids.forEach(this.pushId);
  }

  list(values: ArrayLike<number>, count: number = values.length): void {
    this.push(count);
    for (let k = 0; k < count; k++) this.push(values[k] ?? 0);
  }

  overlap(hit: OverlapHit): void {
    if (this.count + OVERLAP_WORDS > this.words.length) this.grow(this.count + OVERLAP_WORDS);
    const words = this.words;
    let at = this.count;
    words[at++] = hit.owner;
    words[at++] = hit.instance;
    words[at++] = hit.candidateInstance;
    words[at++] = hit.bottomLdu;
    words[at++] = hit.topLdu;
    words[at++] = hit.cellX;
    words[at++] = hit.cellZ;
    words[at++] = hit.candidateBottomLdu;
    words[at++] = hit.candidateTopLdu;
    this.count = at;
  }

  choice(choice: PlacementChoice): void {
    this.push(choice.accepted ? 1 : 0);
    this.push(choice.x);
    this.push(choice.z);
    this.push(choice.yPlates);
    this.push(choice.rot);
    this.push(choice.votes);
    this.push(choice.walked);
    this.push(FOOTINGS.indexOf(choice.footing));
    this.push(choice.footedBy);
    this.overlap(choice.overlap);
  }

  mates(report: MateReport, shapeOf: (shape: number) => number): void {
    this.push(report.count);
    for (let k = 0; k < report.count; k++) {
      const shape = report.shape[k] ?? NO_SHAPE_WORD;
      const partnerShape = report.partnerShape[k] ?? NO_SHAPE_WORD;
      this.push(report.connector[k] ?? 0);
      this.push(shape === NO_SHAPE_WORD ? NO_SHAPE_WORD : shapeOf(shape));
      this.push(report.gender[k] ?? 0);
      this.push(partnerShape === NO_SHAPE_WORD ? NO_SHAPE_WORD : shapeOf(partnerShape));
      this.push(report.partnerGender[k] ?? 0);
      this.push(report.sourceMask[k] ?? 0);
      this.push(report.status[k] ?? 0);
      this.push(report.family[k] ?? 0);
      this.push(report.partner[k] ?? 0);
      this.push(report.instance[k] ?? 0);
      this.push(report.partnerInstance[k] ?? 0);
      const at = k * ENGAGEMENT_WORDS;
      for (let f = 0; f < ENGAGEMENT_WORDS; f++) this.push(report.engagement[at + f] ?? 0);
    }
  }
}

export class LayoutCursor {
  private words: ArrayLike<number> = [];
  at = 0;
  private readonly engagement = new Float64Array(ENGAGEMENT_WORDS);

  over(words: ArrayLike<number>, at = 0): this {
    this.words = words;
    this.at = at;
    return this;
  }

  remaining(): number {
    return this.words.length - this.at;
  }

  peek(offset: number): number {
    return this.words[this.at + offset] ?? 0;
  }

  next(): number {
    const value = this.words[this.at++] ?? 0;
    const whole = value | 0;
    return whole === value ? whole : value;
  }

  copyInto(into: Int32Array | Uint32Array | Float64Array, count: number): void {
    const words = this.words;
    const from = this.at;
    for (let k = 0; k < count; k++) into[k] = words[from + k] ?? 0;
    this.at = from + count;
  }

  readInto(into: Int32Array | Uint32Array | Float64Array): number {
    const words = this.words;
    const length = words[this.at + 1] ?? 0;
    const from = this.at + 2;
    const count = Math.min(length, into.length);
    for (let k = 0; k < count; k++) into[k] = words[from + k] ?? 0;
    this.at = from + length;
    return length;
  }

  pose<T extends { x: number; z: number; yPlates: number; rot: number }>(out: T): T {
    out.x = this.next();
    out.z = this.next();
    out.yPlates = this.next();
    out.rot = this.next();
    return out;
  }

  ids(out: Set<number>): Set<number> {
    if (out.size > 0) out.clear();
    const count = this.next();
    for (let k = 0; k < count; k++) out.add(this.next());
    return out;
  }

  pooledIds(pool: IdSets): Set<number> {
    const count = this.next();
    const first = this.at;
    const sets = pool.sets;
    for (let s = 0; s < sets.length; s++) {
      const set = sets[s];
      if (!set) continue;
      this.at = first;
      if (set.size !== count) continue;
      let same = true;
      for (let k = 0; same && k < count; k++) same = set.has(this.next());
      if (same) return set;
    }
    this.at = first;
    const out = pool.sets[pool.next] ?? new Set<number>();
    pool.next = (pool.next + 1) % pool.sets.length;
    if (out.size > 0) out.clear();
    for (let k = 0; k < count; k++) out.add(this.next());
    return out;
  }

  idList(out: IdList): IdList {
    out.count = this.next();
    for (let k = 0; k < out.count; k++) out.ids[k] = this.next();
    return out;
  }

  list(out: number[]): number[] {
    const count = this.next();
    out.length = count;
    for (let k = 0; k < count; k++) out[k] = this.next();
    return out;
  }

  overlap(out: OverlapHit): void {
    const words = this.words;
    let at = this.at;
    out.owner = words[at++] ?? 0;
    out.instance = words[at++] ?? 0;
    out.candidateInstance = words[at++] ?? 0;
    out.bottomLdu = words[at++] ?? 0;
    out.topLdu = words[at++] ?? 0;
    out.cellX = words[at++] ?? 0;
    out.cellZ = words[at++] ?? 0;
    out.candidateBottomLdu = words[at++] ?? 0;
    out.candidateTopLdu = words[at++] ?? 0;
    this.at = at;
  }

  choice(out: PlacementChoice): PlacementChoice {
    out.accepted = this.next() === 1;
    out.x = this.next();
    out.z = this.next();
    out.yPlates = this.next();
    out.rot = this.next();
    out.votes = this.next();
    out.walked = this.next();
    out.footing = FOOTINGS[this.next()] ?? "nothing";
    out.footedBy = this.next();
    this.overlap(out.overlap);
    return out;
  }

  mates(out: MateReport, shapeOf: (shape: number) => number): MateReport {
    out.clear();
    const count = this.next();
    const engagement = this.engagement;
    for (let k = 0; k < count; k++) {
      const connector = this.next();
      const shape = this.next();
      const gender = this.next();
      const partnerShape = this.next();
      const partnerGender = this.next();
      const sourceMask = this.next();
      const status = this.next();
      const family = this.next();
      const partner = this.next();
      const instance = this.next();
      const partnerInstance = this.next();
      for (let f = 0; f < ENGAGEMENT_WORDS; f++) engagement[f] = this.next();
      out.push(
        connector,
        shape === NO_SHAPE_WORD ? NO_SHAPE_WORD : shapeOf(shape),
        gender,
        partnerShape === NO_SHAPE_WORD ? NO_SHAPE_WORD : shapeOf(partnerShape),
        partnerGender,
        sourceMask,
        status,
        partner,
        instance,
        partnerInstance,
        engagement[0] === NOT_ENGAGED ? null : engagement,
      );
      out.assignFamily(k, family);
    }
    return out;
  }
}
