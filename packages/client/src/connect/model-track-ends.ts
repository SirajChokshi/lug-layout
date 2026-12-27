import type { PartShapeAsset } from "@brr/catalog";
import {
  MODEL_TRACK,
  MODEL_TRACK_CATALOG,
  NOT_JOINED,
  WORLD_NETWORK_FRAME,
  WORLD_TRACK_FRAME,
  WORLD_TRACK_RUN,
  ModelJobs,
  type ModelTrackPiece,
  type NetworkAmongKernel,
  type NetworkAmongEnd,
  type TrackEnd,
  type TrackFrame,
} from "@brr/domain";
import {
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  composePose16,
  normalizeHeading16,
  pose16,
  zeta16,
  zeta16Direction,
  type PlaneStuds,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import type { PoseStatus, TrackCatalog } from "@brr/schema/bundle";

const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const LATTICE_X_POWER = 0;
const LATTICE_Z_POWER = ZETA16_COEFFICIENT_COUNT / 2;

function latticePoint(xStuds: number, zStuds: number): Zeta16 {
  const coefficients = Array.from({ length: ZETA16_COEFFICIENT_COUNT }, () => 0n);
  coefficients[LATTICE_X_POWER] = BigInt(xStuds);
  coefficients[LATTICE_Z_POWER] = BigInt(zStuds);
  return zeta16(coefficients);
}

export interface TrackInstances {
  readonly count: number;
  readonly partIndex: ArrayLike<number>;
  readonly matrices: Float64Array;
  readonly owner?: ArrayLike<number>;
  readonly subparts?: ReadonlyMap<number, ReadonlyArray<readonly [number, Float64Array]>>;
}

export interface PlacedTrackSubPart {
  readonly partId: string;
  readonly catalogPart: string;
  readonly matrix: Float64Array;
}

export interface HeldTrackPiece {
  readonly catalogIndex: number;
  readonly placement: Pose16;
  readonly yPlates: number;
  readonly instance: number;
}

export interface FramedTrackPiece extends HeldTrackPiece {
  readonly frame: TrackFrame;
}

type RunOrigin = PlaneStuds & Readonly<Record<"lowX" | "highX" | "lowZ" | "highZ", number>>;
export interface TrackRun {
  readonly pieces: ReadonlyArray<HeldTrackPiece>;
  readonly originStuds: RunOrigin;
}

type UncertifiedReason = "notFlat" | "noAnchor" | "overLimit" | "contradiction";
interface UncertifiedPiece {
  readonly partId: string;
  readonly reason: UncertifiedReason;
}

export interface TrackPartCount {
  readonly catalogIndex: number;
  readonly count: number;
}

export interface ModelTrackEnds {
  readonly pieces: ReadonlyArray<HeldTrackPiece>;
  readonly openEnds: ReadonlyArray<TrackEnd>;
  readonly modelPieces: ReadonlyArray<ModelTrackPiece>;
  readonly runs: ReadonlyArray<TrackRun>;
  readonly uncertified: ReadonlyArray<UncertifiedPiece>;
  readonly unverified: ReadonlyArray<TrackPartCount>;
  readonly unidentified: ReadonlyArray<TrackPartCount>;
  readonly derived: number;
}

const UNVERIFIED: ReadonlySet<PoseStatus> = new Set(["unverified"]);
const ANY_STATUS: ReadonlySet<PoseStatus> = new Set(["certified", "unverified"]);
function firstPieceOfPart(
  catalog: TrackCatalog,
  statuses: ReadonlySet<PoseStatus>,
): Map<string, number> {
  const byPart = new Map<string, number>();
  catalog.pieces.forEach((piece, index) => {
    if (statuses.has(piece.status) && !byPart.has(piece.part)) {
      byPart.set(piece.part, index);
    }
  });
  return byPart;
}

function countedByPart(
  partIds: ReadonlyArray<string>,
  byPart: ReadonlyMap<string, number>,
): ReadonlyArray<TrackPartCount> {
  const counts = new Map<number, number>();
  for (const partId of partIds) {
    const catalogIndex = byPart.get(partId);
    if (catalogIndex !== undefined) counts.set(catalogIndex, (counts.get(catalogIndex) ?? 0) + 1);
  }
  return [...counts].map(([catalogIndex, count]) => ({ catalogIndex, count }));
}

const POSE_WORDS = 2 * ZETA16_COEFFICIENT_COUNT + 1;
const [TRACK_HEADER, NO_PIECE, DUPLICATE_PIECE] = [5, -1, -2];
const NO_TRACK_ENDS: ModelTrackEnds = {
  pieces: [],
  openEnds: [],
  modelPieces: [],
  runs: [],
  uncertified: [],
  unverified: [],
  unidentified: [],
  derived: 0,
};
const REASONS: ReadonlyArray<UncertifiedReason> = [
  "notFlat",
  "noAnchor",
  "overLimit",
  "contradiction",
];
const poseBits = new BigInt64Array(1);
const poseWords = new Int32Array(poseBits.buffer);
const floatBits = new Float64Array(poseBits.buffer);
const floatWords = poseWords;

function stageCatalog(kernel: ModelJobs, catalog: TrackCatalog): ReadonlyMap<string, number> {
  const byPart = new Map<string, number>();
  catalog.pieces.forEach((piece, index) => {
    byPart.set(piece.part, byPart.has(piece.part) ? DUPLICATE_PIECE : index);
  });
  let ends = 0;
  for (const piece of catalog.pieces) ends += piece.connectors.length;
  const { words, floats } = kernel.modelStage(
    1 + catalog.pieces.length * 2 + ends * POSE_WORDS,
    catalog.pieces.length * 2,
  );
  let w = 0;
  words[w++] = catalog.pieces.length;
  catalog.pieces.forEach((piece, i) => {
    words[w++] = piece.connectors.length;
    words[w++] = piece.partFrame.headingHalfSteps;
    floats[2 * i] = piece.partFrame.xLdu;
    floats[2 * i + 1] = piece.partFrame.zLdu;
    for (const connector of piece.connectors) {
      for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
        poseBits[0] = connector.pose.position[k] ?? 0n;
        words[w++] = poseWords[0] ?? 0;
        words[w++] = poseWords[1] ?? 0;
      }
      words[w++] = connector.pose.heading;
    }
  });
  kernel.modelCall(MODEL_TRACK_CATALOG);
  return byPart;
}

class TrackReader {
  at = TRACK_HEADER;
  constructor(readonly out: Int32Array) {}

  next(): number {
    return this.out[this.at++] ?? 0;
  }
  float(): number {
    floatWords[0] = this.next();
    floatWords[1] = this.next();
    return floatBits[0] ?? 0;
  }
  floats(count: number): number[] {
    return Array.from({ length: count }, () => this.float());
  }

  pose(): Pose16 {
    const coefficients: bigint[] = [];
    for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
      poseWords[0] = this.next();
      poseWords[1] = this.next();
      coefficients.push(poseBits[0] ?? 0n);
    }
    return pose16(zeta16(coefficients), this.next());
  }

  piece(): HeldTrackPiece {
    const [catalogIndex, yPlates, instance] = [this.next(), this.next(), this.next()];
    return { catalogIndex, placement: this.pose(), yPlates, instance };
  }
}

export function openEndsAmong(
  ends: ReadonlyArray<TrackEnd>,
  kernel: NetworkAmongKernel,
): ReadonlyArray<TrackEnd> {
  const { partner } = kernel.networkAmong(
    ends.map((end) => ({ pose: end.pose, yPlates: end.yPlates, frame: end.frame.id })),
  );
  return ends.filter((_, k) => partner[k] === NOT_JOINED);
}

export function openTrackEnds(
  pieces: ReadonlyArray<ModelTrackPiece>,
  kernel: NetworkAmongKernel,
): ReadonlyArray<TrackEnd> {
  const among: NetworkAmongEnd[] = [];
  const held: ModelTrackPiece[] = [];
  for (const piece of pieces) {
    const frame = piece.run === WORLD_TRACK_RUN ? WORLD_NETWORK_FRAME : piece.run + 1;
    piece.ends.forEach((pose, connector) => {
      among.push({ pose, yPlates: piece.yPlates, frame, connector });
      held.push(piece);
    });
  }
  const { partner } = kernel.networkAmong(among);
  const open: TrackEnd[] = [];
  among.forEach(({ pose, connector = 0 }, k) => {
    const piece = held[k];
    if (!piece || partner[k] !== NOT_JOINED || piece.run !== WORLD_TRACK_RUN) return;
    const { yPlates, instance } = piece;
    open.push({ pose, yPlates, instance, connector, frame: WORLD_TRACK_FRAME });
  });
  return open;
}

export function placedCatalogSubParts(catalog: TrackCatalog): ReadonlyArray<PlacedTrackSubPart> {
  const pieceParts = new Set(catalog.pieces.map((piece) => piece.part));
  return (catalog.placedBy ?? [])
    .filter(({ part }) => !pieceParts.has(part))
    .flatMap(({ part, pieces }) =>
      pieces.map((piece) => ({
        partId: part,
        catalogPart: piece.part,
        matrix: Float64Array.from(piece.matrix, Number),
      })),
    );
}

function placedByPartIndex(
  parts: ReadonlyArray<PartShapeAsset>,
  placed: ReadonlyArray<PlacedTrackSubPart>,
): ReadonlyMap<number, ReadonlyArray<readonly [number, Float64Array]>> {
  const indexOf = new Map(parts.map((part, index) => [part.id, index]));
  const byPart = new Map<number, Array<readonly [number, Float64Array]>>();
  for (const sub of placed) {
    const owner = indexOf.get(sub.partId);
    const catalogPart = indexOf.get(sub.catalogPart);
    if (owner === undefined || catalogPart === undefined) continue;
    const subs = byPart.get(owner) ?? [];
    subs.push([catalogPart, sub.matrix]);
    byPart.set(owner, subs);
  }
  return byPart;
}

export function withPlacedTrackParts(
  instances: TrackInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  placed: ReadonlyArray<PlacedTrackSubPart>,
): TrackInstances {
  const byPart = placedByPartIndex(parts, placed);
  return byPart.size === 0 ? instances : { ...instances, subparts: byPart };
}

function trackSubs(instances: TrackInstances) {
  return [...(instances.subparts ?? [])].flatMap(([host, placed]) =>
    placed.map(([catalogPart, matrix]) => ({ host, catalogPart, matrix })),
  );
}

export function modelTrackEnds(
  kernel: ModelJobs | { modelTrack(jobs: ModelJobs["jobs"]): Uint32Array },
  instances: TrackInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  catalog: TrackCatalog,
  derivedFrom = catalog.pieces.length,
  prebuilt?: Uint32Array,
): ModelTrackEnds {
  const subs = trackSubs(instances);
  const jobs = kernel instanceof ModelJobs ? kernel : new ModelJobs();
  if (!prebuilt) {
    const byPart = stageCatalog(jobs, catalog);
    const count = instances.count;
    const { words, floats } = jobs.modelStage(
      2 + count * 3 + subs.length * 2,
      (count + subs.length) * 13,
    );
    words[0] = count;
    for (let i = 0; i < count; i++) {
      const host = instances.partIndex[i] ?? -1;
      const part = parts[host];
      const piece = part ? (byPart.get(part.id) ?? NO_PIECE) : NO_PIECE;
      words[1 + 3 * i] = piece;
      words[2 + 3 * i] = instances.owner?.[i] ?? i;
      words[3 + 3 * i] = host;
      for (let k = 0; k < INSTANCE_MATRIX_FLOATS; k++) {
        floats[i * INSTANCE_MATRIX_FLOATS + k] =
          instances.matrices[i * INSTANCE_MATRIX_FLOATS + k] ?? 0;
      }
      floats[count * 12 + i] = part?.boundsMin[1] ?? 0;
    }
    let w = 1 + count * 3;
    words[w++] = subs.length;
    const subAt = count * 13;
    subs.forEach(({ host, catalogPart, matrix }, s) => {
      const part = parts[catalogPart];
      words[w++] = host;
      words[w++] = part ? (byPart.get(part.id) ?? NO_PIECE) : NO_PIECE;
      for (let k = 0; k < INSTANCE_MATRIX_FLOATS; k++) {
        floats[subAt + s * 12 + k] = matrix[k] ?? 0;
      }
      floats[subAt + subs.length * 12 + s] = part?.boundsMin[1] ?? 0;
    });
    jobs.modelCall(MODEL_TRACK);
  }
  if (kernel instanceof ModelJobs) return NO_TRACK_ENDS;
  const out = Int32Array.from(prebuilt ?? kernel.modelTrack(jobs.jobs));
  const [pieceCount = 0, heldCount = 0, runCount = 0, openCount = 0, uncertifiedCount = 0] = out;
  const read = new TrackReader(out);
  const pieces: HeldTrackPiece[] = [];
  for (let k = 0; k < pieceCount; k++) pieces.push(read.piece());
  const modelPieces: ModelTrackPiece[] = [];
  for (let k = 0; k < heldCount; k++) {
    const [ends, yPlates, run, instance] = [read.next(), read.next(), read.next(), read.next()];
    const poses: Pose16[] = [];
    for (let e = 0; e < ends; e++) poses.push(read.pose());
    modelPieces.push({ ends: poses, yPlates, run, instance });
  }
  const runs: TrackRun[] = [];
  for (let r = 0; r < runCount; r++) {
    const [x = 0, z = 0, lowX = 0, highX = 0, lowZ = 0, highZ = 0] = read.floats(6);
    const members = read.next();
    const runPieces: HeldTrackPiece[] = [];
    for (let k = 0; k < members; k++) runPieces.push(read.piece());
    runs.push({ originStuds: { x, z, lowX, highX, lowZ, highZ }, pieces: runPieces });
  }
  const openEnds: TrackEnd[] = [];
  for (let k = 0; k < openCount; k++) {
    const [yPlates, instance, connector] = [read.next(), read.next(), read.next()];
    openEnds.push({ pose: read.pose(), yPlates, instance, connector, frame: WORLD_TRACK_FRAME });
  }
  const uncertified: UncertifiedPiece[] = [];
  for (let k = 0; k < uncertifiedCount; k++) {
    const [source, subpart] = [read.next(), read.next()];
    const reason = REASONS[read.next()] ?? "contradiction";
    const part =
      parts[
        subpart >= 0 ? (subs[subpart]?.catalogPart ?? -1) : (instances.partIndex[source] ?? -1)
      ];
    uncertified.push({ partId: part?.id ?? "", reason });
  }
  const catalogIndexes = [...pieces, ...runs.flatMap((run) => run.pieces)].map(
    (piece) => piece.catalogIndex,
  );
  const partsOf = catalogIndexes.map((index) => catalog.pieces[index]?.part ?? "");
  return {
    pieces,
    openEnds,
    modelPieces,
    runs,
    uncertified,
    unverified: countedByPart(partsOf, firstPieceOfPart(catalog, UNVERIFIED)),
    unidentified: countedByPart(
      uncertified.map((piece) => piece.partId),
      firstPieceOfPart(catalog, ANY_STATUS),
    ),
    derived: catalogIndexes.filter((index) => index >= derivedFrom).length,
  };
}

export function heldPieces(
  track: ModelTrackEnds,
  frame: Pose16,
  yPlates: number,
): ReadonlyArray<FramedTrackPiece> {
  return track.pieces.map((piece) => ({
    catalogIndex: piece.catalogIndex,
    placement: composePose16(frame, piece.placement),
    yPlates: yPlates + piece.yPlates,
    instance: piece.instance,
    frame: WORLD_TRACK_FRAME,
  }));
}

export function heldOpenEnds(
  track: ModelTrackEnds,
  frame: Pose16,
  yPlates: number,
): ReadonlyArray<TrackEnd> {
  return track.openEnds.map((end) => ({
    pose: composePose16(frame, end.pose),
    yPlates: yPlates + end.yPlates,
    ...(end.connector === undefined ? {} : { connector: end.connector }),
    frame: WORLD_TRACK_FRAME,
  }));
}

export function heldRuns(
  track: ModelTrackEnds,
  frame: Pose16,
  yPlates: number,
  firstFrameId: number,
): ReadonlyArray<FramedTrackPiece> {
  const facing = zeta16Direction(frame.heading);
  return track.runs.flatMap((run, r) => {
    const { x, z } = run.originStuds;
    const runFrame: TrackFrame = {
      id: firstFrameId + r,
      xLdu: (facing.x * x - facing.z * z) * STUD_LDU,
      zLdu: (facing.z * x + facing.x * z) * STUD_LDU,
    };
    return run.pieces.map((piece) => ({
      catalogIndex: piece.catalogIndex,
      placement: composePose16(frame, piece.placement),
      yPlates: yPlates + piece.yPlates,
      instance: piece.instance,
      frame: runFrame,
    }));
  });
}

export function onStudLattice(xLdu: number, zLdu: number): boolean {
  return Number.isInteger(xLdu / STUD_LDU) && Number.isInteger(zLdu / STUD_LDU);
}

export function latticeFrameHeading(rot: number): number {
  return normalizeHeading16(ZETA16_ORDER - QUARTER_TURN_STEPS * rot);
}

export function latticeFrame(xLdu: number, zLdu: number, rot: number): Pose16 | null {
  if (!onStudLattice(xLdu, zLdu)) return null;
  return pose16(latticePoint(xLdu / STUD_LDU, zLdu / STUD_LDU), latticeFrameHeading(rot));
}
