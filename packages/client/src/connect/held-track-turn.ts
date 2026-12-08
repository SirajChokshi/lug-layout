import { WORLD_TRACK_FRAME, type TrackFrame } from "@brr/domain";
import {
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  writeZeta16Numbers,
  zeta16Direction,
  type Pose16,
} from "@brr/math";
import type { HeldTrackPiece, ModelTrackEnds } from "./model-track-ends.ts";

const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const LATTICE_TURNS = 4;

interface FramedPiece {
  readonly piece: HeldTrackPiece;
  readonly frame: TrackFrame;
}

export interface HeldTrackPose {
  turn: HeldTrackTurn | null;
  xStuds: number;
  zStuds: number;
  yPlates: number;
}

export const NO_HELD_TRACK: Readonly<HeldTrackPose> = {
  turn: null,
  xStuds: 0,
  zStuds: 0,
  yPlates: 0,
};

export class HeldTrackTurn {
  readonly pieces: number;
  readonly catalogIndex: Int32Array;
  readonly yPlates: Int32Array;
  readonly heading: Int32Array;
  readonly coefficients: Float64Array;
  readonly inNumbers: Uint8Array;
  readonly placements: ReadonlyArray<Pose16>;
  readonly frameId: Int32Array;
  readonly frameXLdu: Float64Array;
  readonly frameZLdu: Float64Array;

  constructor(track: ModelTrackEnds, rot: number, firstRunFrameId: number) {
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    const facing = zeta16Direction(turn);
    const framed: FramedPiece[] = [
      ...track.pieces.map((piece) => ({ piece, frame: WORLD_TRACK_FRAME })),
      ...track.runs.flatMap((run, r) => {
        const { x, z } = run.originStuds;
        const frame: TrackFrame = {
          id: firstRunFrameId + r,
          xLdu: (facing.x * x - facing.z * z) * STUD_LDU,
          zLdu: (facing.z * x + facing.x * z) * STUD_LDU,
        };
        return run.pieces.map((piece) => ({ piece, frame }));
      }),
    ];
    this.pieces = framed.length;
    this.catalogIndex = new Int32Array(framed.length);
    this.yPlates = new Int32Array(framed.length);
    this.heading = new Int32Array(framed.length);
    this.coefficients = new Float64Array(framed.length * ZETA16_COEFFICIENT_COUNT);
    this.inNumbers = new Uint8Array(framed.length);
    this.frameId = new Int32Array(framed.length);
    this.frameXLdu = new Float64Array(framed.length);
    this.frameZLdu = new Float64Array(framed.length);
    this.placements = framed.map(({ piece }) =>
      pose16(rotateZeta16(piece.placement.position, turn), turn + piece.placement.heading),
    );
    framed.forEach(({ piece, frame }, p) => {
      const placement = this.placements[p] ?? piece.placement;
      this.catalogIndex[p] = piece.catalogIndex;
      this.yPlates[p] = piece.yPlates;
      this.heading[p] = placement.heading;
      const at = p * ZETA16_COEFFICIENT_COUNT;
      this.inNumbers[p] = writeZeta16Numbers(placement.position, this.coefficients, at) ? 1 : 0;
      this.frameId[p] = frame.id;
      this.frameXLdu[p] = frame.xLdu;
      this.frameZLdu[p] = frame.zLdu;
    });
  }
}

export class HeldTrackTurns {
  private readonly turns: Array<HeldTrackTurn | null> = Array.from(
    { length: LATTICE_TURNS },
    () => null,
  );

  constructor(
    private readonly track: ModelTrackEnds,
    private readonly firstRunFrameId: number,
  ) {}

  at(rot: number): HeldTrackTurn {
    const index = ((rot % LATTICE_TURNS) + LATTICE_TURNS) % LATTICE_TURNS;
    const known = this.turns[index];
    if (known) return known;
    const turned = new HeldTrackTurn(this.track, index, this.firstRunFrameId);
    this.turns[index] = turned;
    return turned;
  }
}
