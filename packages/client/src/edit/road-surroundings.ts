import { NOTHING_BESIDE, type RoadSurroundings } from "@brr/domain";
import { IDENTIFICATION_ACCEPTED_DEVIATION_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { PlacedChunks, PlacedModel } from "./placed-chunks.ts";

const HALF_STUD_LDU = STUD_LDU / 2;
const IDENTIFIED_SIXTEENTHS = IDENTIFICATION_ACCEPTED_DEVIATION_LDU * SIXTEENTHS_PER_LDU;

function topInSixteenths(topLdu: number): number {
  const sixteenths = topLdu * SIXTEENTHS_PER_LDU;
  const whole = Math.round(sixteenths);
  return Math.abs(sixteenths - whole) <= IDENTIFIED_SIXTEENTHS ? whole : sixteenths;
}

export class PlacedSurroundings implements RoadSurroundings {
  readonly met = new Map<number, PlacedModel>();
  recording = false;
  private readonly point = {
    minX: 0,
    maxX: 0,
    minY: Number.NEGATIVE_INFINITY,
    maxY: Number.POSITIVE_INFINITY,
    minZ: 0,
    maxZ: 0,
  };
  private readonly found: PlacedModel[] = [];
  private readonly highest = new Float64Array(1);

  constructor(private readonly placed: () => Pick<PlacedChunks, "over">) {}

  besideAt(
    cellX: number,
    cellZ: number,
    fromX: number,
    fromZ: number,
    topSixteenths: Float64Array,
  ): number {
    const x = cellX * STUD_LDU + HALF_STUD_LDU;
    const z = cellZ * STUD_LDU + HALF_STUD_LDU;
    const point = this.point;
    point.minX = x;
    point.maxX = x;
    point.minZ = z;
    point.maxZ = z;
    const count = this.placed().over(point, this.found);
    let beside: PlacedModel | null = null;
    let top = Number.NEGATIVE_INFINITY;
    for (let m = 0; m < count; m++) {
      const model = this.found[m];
      if (!model || model.placeable.road !== null) continue;
      const at = this.topOf(model, x, z);
      if (at <= top || this.covers(model, fromX, fromZ)) continue;
      top = at;
      beside = model;
    }
    if (beside === null) return NOTHING_BESIDE;
    if (this.recording) this.met.set(beside.id, beside);
    topSixteenths[0] = topInSixteenths(top);
    return beside.id;
  }

  private topOf(model: PlacedModel, x: number, z: number): number {
    this.highest[0] = Number.NEGATIVE_INFINITY;
    model.raiseToTopOver(x, z, this.highest);
    return this.highest[0] ?? Number.NEGATIVE_INFINITY;
  }

  private covers(model: PlacedModel, cellX: number, cellZ: number): boolean {
    const top = this.topOf(
      model,
      cellX * STUD_LDU + HALF_STUD_LDU,
      cellZ * STUD_LDU + HALF_STUD_LDU,
    );
    return top !== Number.NEGATIVE_INFINITY;
  }
}
