import {
  HALF_TURN_16,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_EXACT_NUMBER_BOUND,
  ZETA16_ORDER,
  composePose16,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  subtractZeta16,
  writeZeta16NumberStuds,
  writeZeta16Numbers,
  zeta16ToStuds,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { latticeFrame, type ModelTrackEnds } from "../connect/model-track-ends.ts";

const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const LATTICE_X_POWER = 0;
const LATTICE_Z_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const NO_DRAWING_VERSION = -1;
export const NO_HELD_END_PAIR = -1;

export type HeldTrackEnds = Pick<ModelTrackEnds, "openEnds">;

export interface LaidOpenEnds {
  readonly version: number;
  endPoses(): ReadonlyArray<Pose16>;
  endHeight(end: number): number;
}

function latticeShift(shift: Zeta16): boolean {
  for (let power = 0; power < ZETA16_COEFFICIENT_COUNT; power++) {
    if (power === LATTICE_X_POWER || power === LATTICE_Z_POWER) continue;
    if (shift[power] !== 0n) return false;
  }
  return true;
}

function exactly(value: number, coefficient: bigint): boolean {
  return Number.isFinite(value) && BigInt(value) === coefficient;
}

export class HeldEndJoins {
  private track: HeldTrackEnds | null = null;
  private rot = 0;
  private drawing: LaidOpenEnds | null = null;
  private drawingVersion = NO_DRAWING_VERSION;
  private turned: ReadonlyArray<Pose16> = [];
  private heldPlates = new Int32Array(0);
  private coefficients = new Float64Array(0);
  private inNumbers = new Uint8Array(0);
  private pairStart = new Int32Array(1);
  private pairOpen = new Int32Array(0);
  private pairXStuds = new Float64Array(0);
  private pairZStuds = new Float64Array(0);
  private pairExact = new Uint8Array(0);

  get ends(): number {
    return this.turned.length;
  }

  prepare(track: HeldTrackEnds, rot: number, drawing: LaidOpenEnds): void {
    if (track !== this.track || rot !== this.rot) {
      this.turnEnds(track, rot);
      this.drawing = null;
    }
    if (drawing !== this.drawing || drawing.version !== this.drawingVersion) this.pairWith(drawing);
  }

  joinCount(xStuds: number, zStuds: number, yPlates: number, drawing: LaidOpenEnds): number {
    let joins = 0;
    for (let end = 0; end < this.turned.length; end++) {
      const plates = yPlates + (this.heldPlates[end] ?? 0);
      const last = this.pairStart[end + 1] ?? 0;
      for (let pair = this.pairStart[end] ?? 0; pair < last; pair++) {
        if (
          this.pairExact[pair] === 1 &&
          this.pairXStuds[pair] === xStuds &&
          this.pairZStuds[pair] === zStuds &&
          drawing.endHeight(this.pairOpen[pair] ?? 0) === plates
        ) {
          joins++;
          break;
        }
      }
    }
    return joins;
  }

  heldPlatesOf(end: number): number {
    return this.heldPlates[end] ?? 0;
  }

  writeEndLdu(end: number, xLdu: number, zLdu: number, out: Float64Array): void {
    const xStuds = xLdu / STUD_LDU;
    const zStuds = zLdu / STUD_LDU;
    if (
      this.inNumbers[end] === 1 &&
      Math.abs(xStuds) <= ZETA16_EXACT_NUMBER_BOUND &&
      Math.abs(zStuds) <= ZETA16_EXACT_NUMBER_BOUND
    ) {
      writeZeta16NumberStuds(
        this.coefficients,
        end * ZETA16_COEFFICIENT_COUNT,
        xStuds,
        zStuds,
        out,
      );
    } else {
      this.writeExactEndStuds(end, xLdu, zLdu, out);
    }
    out[0] = (out[0] ?? 0) * STUD_LDU;
    out[1] = (out[1] ?? 0) * STUD_LDU;
  }

  pairWithOpenEnd(end: number, open: number): number {
    const last = this.pairStart[end + 1] ?? 0;
    for (let pair = this.pairStart[end] ?? 0; pair < last; pair++) {
      if (this.pairOpen[pair] === open) return pair;
    }
    return NO_HELD_END_PAIR;
  }

  writePairSpotLdu(pair: number, out: Float64Array): void {
    out[0] = (this.pairXStuds[pair] ?? 0) * STUD_LDU;
    out[1] = (this.pairZStuds[pair] ?? 0) * STUD_LDU;
  }

  private writeExactEndStuds(end: number, xLdu: number, zLdu: number, out: Float64Array): void {
    const own = this.track?.openEnds[end];
    const frame = latticeFrame(xLdu, zLdu, this.rot);
    if (!own || !frame) throw new RangeError(`held end ${end} has no lattice frame`);
    const at = zeta16ToStuds(composePose16(frame, own.pose).position);
    out[0] = at.x;
    out[1] = at.z;
  }

  private turnEnds(track: HeldTrackEnds, rot: number): void {
    const ends = track.openEnds;
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    this.track = track;
    this.rot = rot;
    this.turned = ends.map((end) =>
      pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading),
    );
    this.heldPlates = Int32Array.from(ends, (end) => end.yPlates);
    this.coefficients = new Float64Array(ends.length * ZETA16_COEFFICIENT_COUNT);
    this.inNumbers = Uint8Array.from(this.turned, (end, e) =>
      writeZeta16Numbers(end.position, this.coefficients, e * ZETA16_COEFFICIENT_COUNT) ? 1 : 0,
    );
  }

  private pairWith(drawing: LaidOpenEnds): void {
    const open = drawing.endPoses();
    const starts = new Int32Array(this.turned.length + 1);
    const opens: number[] = [];
    const xs: number[] = [];
    const zs: number[] = [];
    const exact: number[] = [];
    this.turned.forEach((held, end) => {
      starts[end] = opens.length;
      open.forEach((laid, index) => {
        if (normalizeHeading16(laid.heading - held.heading) !== HALF_TURN_16) return;
        const shift = subtractZeta16(laid.position, held.position);
        if (!latticeShift(shift)) return;
        const x = shift[LATTICE_X_POWER] ?? 0n;
        const z = shift[LATTICE_Z_POWER] ?? 0n;
        const xStuds = Number(x);
        const zStuds = Number(z);
        opens.push(index);
        xs.push(xStuds);
        zs.push(zStuds);
        exact.push(exactly(xStuds, x) && exactly(zStuds, z) ? 1 : 0);
      });
    });
    starts[this.turned.length] = opens.length;
    this.pairStart = starts;
    this.pairOpen = Int32Array.from(opens);
    this.pairXStuds = Float64Array.from(xs);
    this.pairZStuds = Float64Array.from(zs);
    this.pairExact = Uint8Array.from(exact);
    this.drawing = drawing;
    this.drawingVersion = drawing.version;
  }
}
