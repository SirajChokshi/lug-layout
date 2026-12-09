import {
  HALF_TURN_16,
  QUARTER_TURN_16,
  ZETA16_COEFFICIENT_COUNT,
  normalizeHeading16,
  rotateZeta16,
  subtractZeta16,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import type { ModelTrackEnds } from "../connect/model-track-ends.ts";

const LATTICE_X_POWER = 0;
const LATTICE_Z_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const NO_DRAWING_VERSION = -1;

export type HeldTrackEnds = Pick<ModelTrackEnds, "openEnds">;

export interface LaidOpenEnds {
  readonly version: number;
  endPoses(): ReadonlyArray<Pose16>;
  endHeight(end: number): number;
  endMayJoin(end: number): boolean;
}

interface TurnedEnd {
  readonly position: Zeta16;
  readonly heading: number;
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
  private turned: ReadonlyArray<TurnedEnd> = [];
  private heldPlates = new Int32Array(0);
  private pairStart = new Int32Array(1);
  private pairOpen = new Int32Array(0);
  private pairXStuds = new Float64Array(0);
  private pairZStuds = new Float64Array(0);
  private pairExact = new Uint8Array(0);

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

  private turnEnds(track: HeldTrackEnds, rot: number): void {
    const ends = track.openEnds;
    const turn = normalizeHeading16(-QUARTER_TURN_16 * rot);
    this.track = track;
    this.rot = rot;
    this.turned = ends.map((end) => ({
      position: rotateZeta16(end.pose.position, turn),
      heading: turn + end.pose.heading,
    }));
    this.heldPlates = Int32Array.from(ends, (end) => end.yPlates);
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
        if (!drawing.endMayJoin(index)) return;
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
