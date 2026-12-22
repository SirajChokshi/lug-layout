const NAMED_PARTNERS = 8;
export const UNNAMED_PARTNER = -1;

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
