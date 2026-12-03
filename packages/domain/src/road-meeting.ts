export const NAMED_PARTNERS = 8;
export const UNNAMED_PARTNER = -1;
export const NOTHING_BESIDE = -1;

export interface RoadSurroundings {
  besideAt(
    cellX: number,
    cellZ: number,
    fromX: number,
    fromZ: number,
    topSixteenths: Float64Array,
  ): number;
}

export class RoadMeeting {
  rows = 0;
  readonly partner = new Int32Array(NAMED_PARTNERS);
  readonly continues = new Int32Array(NAMED_PARTNERS);
  readonly level = new Int32Array(NAMED_PARTNERS);
  readonly mismatched = new Int32Array(NAMED_PARTNERS);
  readonly ends = new Int32Array(NAMED_PARTNERS);
  readonly stepped = new Int32Array(NAMED_PARTNERS);
  readonly stepSixteenths = new Int32Array(NAMED_PARTNERS);
  readonly unevenSteps = new Uint8Array(NAMED_PARTNERS);

  reset(): this {
    this.rows = 0;
    this.continues.fill(0);
    this.level.fill(0);
    this.mismatched.fill(0);
    this.ends.fill(0);
    this.stepped.fill(0);
    this.stepSixteenths.fill(0);
    this.unevenSteps.fill(0);
    return this;
  }

  rowOf(partner: number): number {
    for (let row = 0; row < this.rows; row++) {
      if (this.partner[row] === partner) return row;
    }
    if (this.rows < NAMED_PARTNERS) {
      const row = this.rows++;
      this.partner[row] = partner;
      return row;
    }
    const last = NAMED_PARTNERS - 1;
    this.partner[last] = UNNAMED_PARTNER;
    return last;
  }

  step(row: number, riseSixteenths: number): void {
    const before = this.stepped[row] ?? 0;
    this.stepped[row] = before + 1;
    if (before === 0) this.stepSixteenths[row] = riseSixteenths;
    else if (this.stepSixteenths[row] !== riseSixteenths) this.unevenSteps[row] = 1;
  }

  get mismatchedCells(): number {
    return sum(this.mismatched, this.rows);
  }

  get endedCells(): number {
    return sum(this.ends, this.rows);
  }
}

function sum(counts: Int32Array, rows: number): number {
  let total = 0;
  for (let row = 0; row < rows; row++) total += counts[row] ?? 0;
  return total;
}
