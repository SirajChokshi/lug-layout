import {
  HALF_TURN_16,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  subtractZeta16,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import type { ModelTrackEnds } from "../connect/model-track-ends.ts";

const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const LATTICE_X_POWER = 0;
const LATTICE_Z_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const NO_DRAWING_VERSION = -1;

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

class TurnedEndJoins {
  private readonly turned: ReadonlyArray<Pose16>;
  private drawing: LaidOpenEnds | null = null;
  private drawingVersion = NO_DRAWING_VERSION;
  private pairStart = new Int32Array(1);
  private pairOpen = new Int32Array(0);
  private pairXStuds = new Float64Array(0);
  private pairZStuds = new Float64Array(0);
  private pairExact = new Uint8Array(0);

  constructor(track: HeldTrackEnds, rot: number) {
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    this.turned = track.openEnds.map((end) =>
      pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading),
    );
  }

  joinCount(
    xStuds: number,
    zStuds: number,
    yPlates: number,
    heldPlates: Int32Array,
    drawing: LaidOpenEnds,
  ): number {
    let joins = 0;
    for (let end = 0; end < this.turned.length; end++) {
      const plates = yPlates + (heldPlates[end] ?? 0);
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

  refresh(drawing: LaidOpenEnds): void {
    if (drawing !== this.drawing || drawing.version !== this.drawingVersion) this.pairWith(drawing);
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

export class HeldEndJoins {
  private track: HeldTrackEnds | null = null;
  private heldPlates = new Int32Array(0);
  private readonly turns = new Map<number, TurnedEndJoins>();
  private turn: TurnedEndJoins | null = null;

  prepare(track: HeldTrackEnds, rot: number, drawing: LaidOpenEnds): void {
    if (track !== this.track) {
      this.track = track;
      this.heldPlates = Int32Array.from(track.openEnds, (end) => end.yPlates);
      this.turns.clear();
    }
    let turn = this.turns.get(rot);
    if (!turn) {
      turn = new TurnedEndJoins(track, rot);
      this.turns.set(rot, turn);
    }
    turn.refresh(drawing);
    this.turn = turn;
  }

  joinCount(xStuds: number, zStuds: number, yPlates: number, drawing: LaidOpenEnds): number {
    return this.turn?.joinCount(xStuds, zStuds, yPlates, this.heldPlates, drawing) ?? 0;
  }
}
