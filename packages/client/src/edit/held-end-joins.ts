import { ZETA16_COEFFICIENT_COUNT, attachPose16, isLatticePose16, type Pose16 } from "@brr/math";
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

function exactly(value: number, coefficient: bigint): boolean {
  return Number.isFinite(value) && BigInt(value) === coefficient;
}

export class HeldEndJoins {
  private track: HeldTrackEnds | null = null;
  private heading = 0;
  private drawing: LaidOpenEnds | null = null;
  private drawingVersion = NO_DRAWING_VERSION;
  private heldPlates = new Int32Array(0);
  private pairStart = new Int32Array(1);
  private pairOpen = new Int32Array(0);
  private pairXStuds = new Float64Array(0);
  private pairZStuds = new Float64Array(0);
  private pairExact = new Uint8Array(0);

  prepare(track: HeldTrackEnds, heading: number, drawing: LaidOpenEnds): void {
    if (track !== this.track || heading !== this.heading) {
      this.track = track;
      this.heading = heading;
      this.heldPlates = Int32Array.from(track.openEnds, (end) => end.yPlates);
      this.drawing = null;
    }
    if (drawing !== this.drawing || drawing.version !== this.drawingVersion) this.pairWith(drawing);
  }

  joinCount(xStuds: number, zStuds: number, yPlates: number, drawing: LaidOpenEnds): number {
    let joins = 0;
    for (let end = 0; end < this.heldPlates.length; end++) {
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

  private pairWith(drawing: LaidOpenEnds): void {
    const held = this.track?.openEnds ?? [];
    const open = drawing.endPoses();
    const starts = new Int32Array(held.length + 1);
    const opens: number[] = [];
    const xs: number[] = [];
    const zs: number[] = [];
    const exact: number[] = [];
    held.forEach((end, index) => {
      starts[index] = opens.length;
      open.forEach((laid, laidIndex) => {
        if (!drawing.endMayJoin(laidIndex)) return;
        const frame = attachPose16(end.pose, laid);
        if (frame.heading !== this.heading || !isLatticePose16(frame)) return;
        const x = frame.position[LATTICE_X_POWER] ?? 0n;
        const z = frame.position[LATTICE_Z_POWER] ?? 0n;
        const xStuds = Number(x);
        const zStuds = Number(z);
        opens.push(laidIndex);
        xs.push(xStuds);
        zs.push(zStuds);
        exact.push(exactly(xStuds, x) && exactly(zStuds, z) ? 1 : 0);
      });
    });
    starts[held.length] = opens.length;
    this.pairStart = starts;
    this.pairOpen = Int32Array.from(opens);
    this.pairXStuds = Float64Array.from(xs);
    this.pairZStuds = Float64Array.from(zs);
    this.pairExact = Uint8Array.from(exact);
    this.drawing = drawing;
    this.drawingVersion = drawing.version;
  }
}
