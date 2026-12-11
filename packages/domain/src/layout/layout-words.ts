import type { LatticePose } from "../connect/candidate-poses.ts";
import type { MateReport } from "../connect/mate-report.ts";
import type { OverlapHit } from "../volume-index.ts";
import type { Footing, PlacementChoice } from "./kernel-placement-search.ts";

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
export const ABSENT = -1;

export class LayoutWords {
  words = new Float64Array(INITIAL_WORDS);
  count = 0;

  reset(): this {
    this.count = 0;
    return this;
  }

  push(value: number): void {
    if (this.count === this.words.length) {
      const grown = new Float64Array(this.words.length * 2);
      grown.set(this.words);
      this.words = grown;
    }
    this.words[this.count++] = value;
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
    this.push(hit.owner);
    this.push(hit.instance);
    this.push(hit.candidateInstance);
    this.push(hit.bottomLdu);
    this.push(hit.topLdu);
    this.push(hit.cellX);
    this.push(hit.cellZ);
    this.push(hit.candidateBottomLdu);
    this.push(hit.candidateTopLdu);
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

  next(): number {
    return this.words[this.at++] ?? 0;
  }

  pose<T extends { x: number; z: number; yPlates: number; rot: number }>(out: T): T {
    out.x = this.next();
    out.z = this.next();
    out.yPlates = this.next();
    out.rot = this.next();
    return out;
  }

  ids(out: Set<number>): Set<number> {
    out.clear();
    const count = this.next();
    for (let k = 0; k < count; k++) out.add(this.next());
    return out;
  }

  list(out: number[]): number[] {
    const count = this.next();
    out.length = count;
    for (let k = 0; k < count; k++) out[k] = this.next();
    return out;
  }

  overlap(out: OverlapHit): void {
    out.owner = this.next();
    out.instance = this.next();
    out.candidateInstance = this.next();
    out.bottomLdu = this.next();
    out.topLdu = this.next();
    out.cellX = this.next();
    out.cellZ = this.next();
    out.candidateBottomLdu = this.next();
    out.candidateTopLdu = this.next();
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
