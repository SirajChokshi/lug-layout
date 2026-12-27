import type { PartShapeAsset } from "@brr/catalog";
import {
  NETWORK_POSE_WORDS,
  NETWORK_SEAT_WORDS,
  writeNetworkPose,
  type LayoutKernel,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { OffGridInstance, TrackCatalog } from "@brr/schema/bundle";

const PIECE_WORDS = 7;
const HALF_STEPS_PER_STEP = 2;
const OFFSETS = 2;

export const SEAT_X = 0;
export const SEAT_Z = 1;
export const SEAT_POSE_X = 3;
export const SEAT_POSE_Z = 4;

export interface ModelTrackFrameInput {
  readonly words: Uint32Array;
}

export interface RecordedModel {
  readonly count: number;
  readonly partIndex: ArrayLike<number>;
  readonly offGridInstances: ReadonlyArray<OffGridInstance>;
  readonly frameShift: ReadonlyArray<number>;
}

function sixteenths(ldu: number): number | null {
  const steps = ldu * SIXTEENTHS_PER_LDU;
  return Number.isInteger(steps) ? steps : null;
}

export function modelTrackFrameInput(
  model: RecordedModel,
  parts: ReadonlyArray<PartShapeAsset>,
  catalog: TrackCatalog,
): ModelTrackFrameInput | null {
  const byPart = new Map<string, TrackCatalog["pieces"][number] | null>();
  for (const piece of catalog.pieces) {
    byPart.set(piece.part, byPart.has(piece.part) ? null : piece);
  }
  const shift = [0, 1, 2].map((axis) => sixteenths(model.frameShift[axis] ?? 0));
  if (shift.some((step) => step === null)) return null;
  const chosen: Array<{
    readonly recorded: OffGridInstance;
    readonly piece: TrackCatalog["pieces"][number];
    readonly frame: readonly [number, number];
    readonly underside: number;
  }> = [];
  for (const recorded of model.offGridInstances) {
    if (recorded.instance >= model.count) continue;
    const part = parts[model.partIndex[recorded.instance] ?? -1];
    const piece = part ? byPart.get(part.id) : null;
    if (!part || !piece) continue;
    const frameX = sixteenths(piece.partFrame.xLdu);
    const frameZ = sixteenths(piece.partFrame.zLdu);
    const underside = sixteenths(part.boundsMin[1]);
    if (frameX === null || frameZ === null || underside === null) continue;
    if (piece.partFrame.headingHalfSteps % HALF_STEPS_PER_STEP !== 0) continue;
    chosen.push({ recorded, piece, frame: [frameX, frameZ], underside });
  }
  if (chosen.length === 0) return null;
  let wordCount = 1;
  for (const { piece } of chosen) {
    wordCount += PIECE_WORDS + piece.connectors.length * NETWORK_POSE_WORDS;
  }
  const words = new Uint32Array(wordCount);
  words[0] = chosen.length;
  let w = 1;
  for (const { recorded, piece, frame, underside } of chosen) {
    words[w++] = (recorded.at[0] + (shift[0] ?? 0)) >>> 0;
    words[w++] = (recorded.at[1] + (shift[1] ?? 0) + underside) >>> 0;
    words[w++] = (recorded.at[2] + (shift[2] ?? 0)) >>> 0;
    words[w++] = (recorded.heading - piece.partFrame.headingHalfSteps / HALF_STEPS_PER_STEP) >>> 0;
    words[w++] = frame[0] >>> 0;
    words[w++] = frame[1] >>> 0;
    words[w++] = piece.connectors.length;
    for (const connector of piece.connectors) {
      writeNetworkPose(words, w, connector.pose);
      w += NETWORK_POSE_WORDS;
    }
  }
  return { words };
}

const NO_PIECES = Uint32Array.of(0);

export class ModelTrackFrames {
  private readonly inputs = new WeakMap<object, ModelTrackFrameInput | null>();
  private readonly pose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private loaded: object | null = null;
  private seated = 0;
  readonly seat = new Int32Array(NETWORK_SEAT_WORDS);

  forget(): void {
    this.loaded = null;
  }

  holds(model: object): boolean {
    return this.loaded === model;
  }

  staged(model: object): boolean {
    return this.inputs.has(model);
  }

  load(kernel: LayoutKernel, model: object, input: ModelTrackFrameInput | null): void {
    let staged = this.inputs.get(model);
    if (staged === undefined) {
      staged = input;
      this.inputs.set(model, staged);
    }
    this.loaded = model;
    this.seated = kernel.networkSeatModel(staged?.words ?? NO_PIECES).length / OFFSETS;
  }

  find(
    kernel: LayoutKernel,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    cells: number,
  ): boolean {
    if (this.seated === 0) return false;
    const pose = this.pose;
    pose.x = x;
    pose.z = z;
    pose.yPlates = yPlates;
    pose.rot = rot;
    return kernel.networkSeat(pose, cells, this.seat);
  }
}
