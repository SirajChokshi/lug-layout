import {
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  admitsPlacementPose,
  exactPose,
  exactPoseLaid,
  exactPoseLattice,
  isLatticePose,
  laidExactPose,
  latticeExactPose,
  PLATE_SIXTEENTHS,
  STUD_LDU,
  pose16,
  SIXTEENTHS_PER_LDU,
  zeta16FloorStuds,
  type ExactPose,
  type LatticePlacementPose,
} from "@brr/math";
import * as v from "valibot";
import { decodeZeta16, encodeZeta16 } from "../bundle/index.ts";
import { decode, forwardedTo, type Decoded } from "../decode/index.ts";
import {
  Coefficient,
  FiniteNumber,
  SHARD_FORMAT,
  SafeInteger,
  SuperChunk,
  compareSuperChunks,
  decodeWorldSchemaVersion,
  readablePosition,
  schemaVersionField,
  strictMessage,
  superChunkOf,
} from "./fields.ts";
import {
  CarriedPieceV1,
  LaidPieceV1,
  WorldManifestV1,
  WorldShardV1,
  type ConsistPieceV1,
} from "./v1.ts";
import {
  ConsistRecordV2,
  PlacementRecordV2,
  TrackRecordV2,
  WorldManifestV2,
  WorldShardV2,
  migrateManifestV1,
  migrateShardV1,
  worldShard,
} from "./v2.ts";

const SchemaVersion = schemaVersionField(3);

const HEADING_MESSAGE = `must be a heading 0-${ZETA16_ORDER - 1}`;
const MODEL_POSE_MESSAGE =
  "must be a pose this app places a model at: x and z in whole LDU, whole plates and a quarter turn";
const TRACK_POSE_MESSAGE = "must be a pose track is laid at: whole studs and whole plates";
const LDU_SCALE = BigInt(SIXTEENTHS_PER_LDU);

const LATTICE_FIELDS = ["x", "z", "yPlates", "rot"] as const;
const LAID_FIELDS = ["heading", "position", "yPlates"] as const;

function floorLdu(sixteenths: bigint): number {
  const below = ((sixteenths % LDU_SCALE) + LDU_SCALE) % LDU_SCALE;
  return Number((sixteenths - below) / LDU_SCALE);
}

function floorOfPosition(position: ReadonlyArray<string>): {
  readonly x: number;
  readonly z: number;
} {
  const floor = zeta16FloorStuds(decodeZeta16(position));
  return { x: floorLdu(floor.x), z: floorLdu(floor.z) };
}

const PoseHeading = v.config(
  v.pipe(
    SafeInteger,
    v.minValue(0, HEADING_MESSAGE),
    v.maxValue(ZETA16_ORDER - 1, HEADING_MESSAGE),
  ),
  { abortPipeEarly: true },
);

const PosePosition = v.config(
  v.pipe(
    v.array(Coefficient),
    v.length(ZETA16_COEFFICIENT_COUNT, `must have ${ZETA16_COEFFICIENT_COUNT} coefficients`),
    v.check((position: string[]) => {
      const floor = floorOfPosition(position);
      return isLatticePose(floor.x, floor.z, 0);
    }, "is outside the int32 LDU range"),
  ),
  { abortPipeEarly: true },
);

const PoseHeight = v.config(
  v.pipe(
    SafeInteger,
    v.check(
      (height) => isLatticePose(0, 0, Math.floor(height / PLATE_SIXTEENTHS)),
      "is outside the int16 plate range",
    ),
  ),
  { abortPipeEarly: true },
);

export const PoseRecordV3 = v.strictObject(
  { heading: PoseHeading, position: PosePosition, height: PoseHeight },
  strictMessage,
);
type PoseRecordV3 = v.InferOutput<typeof PoseRecordV3>;

export function poseOfRecord(record: PoseRecordV3): ExactPose {
  return exactPose(decodeZeta16(record.position), record.heading, record.height);
}

export function recordOfPose(pose: ExactPose): PoseRecordV3 {
  return { heading: pose.heading, position: encodeZeta16(pose.position), height: pose.height };
}

function readablePose(record: PoseRecordV3): boolean {
  return (
    Number.isSafeInteger(record.heading) &&
    Number.isSafeInteger(record.height) &&
    readablePosition(record.position)
  );
}

export const ModelPoseV3 = v.pipe(
  PoseRecordV3,
  v.check(
    (record) => !readablePose(record) || admitsPlacementPose(poseOfRecord(record)),
    MODEL_POSE_MESSAGE,
  ),
);

export const TrackPoseV3 = v.pipe(
  PoseRecordV3,
  v.check(
    (record) => !readablePose(record) || exactPoseLaid(poseOfRecord(record)) !== null,
    TRACK_POSE_MESSAGE,
  ),
);

const StudPhase = v.pipe(
  FiniteNumber,
  v.minValue(-STUD_LDU / 2),
  v.maxValue(STUD_LDU / 2),
  v.description(
    "the signed offset in LDU of the model's content from the stud grid in its own frame, kept from the compiler",
  ),
);
const OffGrid = v.pipe(v.tuple([StudPhase, StudPhase]), v.readonly());

export const PlacementRecordV3 = v.strictObject(
  {
    ...v.omit(PlacementRecordV2, LATTICE_FIELDS).entries,
    pose: ModelPoseV3,
    offGrid: v.exactOptional(OffGrid),
  },
  strictMessage,
);
export type PlacementRecordV3 = v.InferOutput<typeof PlacementRecordV3>;

export const TrackRecordV3 = v.strictObject(
  { ...v.omit(TrackRecordV2, LAID_FIELDS).entries, pose: TrackPoseV3 },
  strictMessage,
);
export type TrackRecordV3 = v.InferOutput<typeof TrackRecordV3>;

export const LaidPieceV3 = v.strictObject(
  { ...v.omit(LaidPieceV1, LAID_FIELDS).entries, pose: TrackPoseV3 },
  strictMessage,
);
type LaidPieceV3 = v.InferOutput<typeof LaidPieceV3>;

export const CarriedPieceV3 = v.strictObject(
  { ...v.omit(CarriedPieceV1, LATTICE_FIELDS).entries, pose: ModelPoseV3 },
  strictMessage,
);
type CarriedPieceV3 = v.InferOutput<typeof CarriedPieceV3>;

export const ConsistPieceV3 = v.variant("on", [LaidPieceV3, CarriedPieceV3], (issue) =>
  issue.received === "undefined" ? "is missing" : `must be "track" or "model"`,
);
type ConsistPieceV3 = v.InferOutput<typeof ConsistPieceV3>;

export const ConsistRecordV3 = v.strictObject(
  { ...ConsistRecordV2.entries, track: ConsistPieceV3 },
  strictMessage,
);
export type ConsistRecordV3 = v.InferOutput<typeof ConsistRecordV3>;

const ConsistListV3 = v.exactOptional(
  v.pipe(v.array(ConsistRecordV3), v.minLength(1, "is empty: leave it out instead")),
);

function superChunkOfPose(record: PoseRecordV3): SuperChunk {
  const floor = floorOfPosition(record.position);
  return superChunkOf(floor.x, floor.z);
}

function posesInside(
  superChunk: Readonly<SuperChunk>,
  records: ReadonlyArray<{ readonly pose: PoseRecordV3 }>,
): boolean {
  return records.every(
    (record) =>
      !readablePosition(record.pose.position) ||
      compareSuperChunks(superChunkOfPose(record.pose), superChunk) === 0,
  );
}

export const WorldShardV3 = v.pipe(
  v.strictObject(
    {
      format: v.literal(SHARD_FORMAT, `must be "${SHARD_FORMAT}"`),
      schemaVersion: SchemaVersion,
      superChunk: SuperChunk,
      placements: v.array(PlacementRecordV3),
      track: v.array(TrackRecordV3),
    },
    strictMessage,
  ),
  v.check(
    (shard) => shard.placements.length + shard.track.length > 0,
    "must hold a placement or a track piece",
  ),
  forwardedTo(
    v.partialCheck(
      [["superChunk"], ["placements"]],
      (shard) => posesInside(shard.superChunk, shard.placements),
      "must all lie inside the shard's super-chunk",
    ),
    "placements",
  ),
  forwardedTo(
    v.partialCheck(
      [["superChunk"], ["track"]],
      (shard) => posesInside(shard.superChunk, shard.track),
      "must all lie inside the shard's super-chunk",
    ),
    "track",
  ),
);
export type WorldShardV3 = v.InferOutput<typeof WorldShardV3>;

export const WorldManifestV3 = v.strictObject(
  { ...WorldManifestV2.pipe[0].entries, schemaVersion: SchemaVersion, consists: ConsistListV3 },
  strictMessage,
);
export type WorldManifestV3 = v.InferOutput<typeof WorldManifestV3>;

interface LatticeFields {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

interface LaidFields {
  readonly heading: number;
  readonly position: ReadonlyArray<string>;
  readonly yPlates: number;
}

function modelPose(fields: LatticeFields): PoseRecordV3 {
  const { x, z, yPlates, rot } = fields;
  if (rot !== 0 && rot !== 1 && rot !== 2 && rot !== 3) {
    throw new RangeError(`turn ${rot} is not a quarter turn`);
  }
  if (isLatticePose(x, z, yPlates)) {
    return {
      heading: (ZETA16_ORDER - (rot * ZETA16_ORDER) / 4) % ZETA16_ORDER,
      position: [
        String(x * SIXTEENTHS_PER_LDU + 0),
        "0",
        "0",
        "0",
        String(z * SIXTEENTHS_PER_LDU + 0),
        "0",
        "0",
        "0",
      ],
      height: yPlates * PLATE_SIXTEENTHS + 0,
    };
  }
  return recordOfPose(latticeExactPose({ x, z, yPlates, rot }));
}

function trackPose(fields: LaidFields): PoseRecordV3 {
  const placement = pose16(decodeZeta16(fields.position), fields.heading);
  return recordOfPose(laidExactPose({ placement, yPlates: fields.yPlates }));
}

function latticeOf(record: PoseRecordV3): LatticePlacementPose {
  const lattice = exactPoseLattice(poseOfRecord(record));
  if (lattice === null) throw new RangeError(`${JSON.stringify(record)} ${MODEL_POSE_MESSAGE}`);
  return lattice;
}

function laidOf(record: PoseRecordV3): {
  readonly heading: number;
  readonly position: string[];
  readonly yPlates: number;
} {
  const laid = exactPoseLaid(poseOfRecord(record));
  if (laid === null) throw new RangeError(`${JSON.stringify(record)} ${TRACK_POSE_MESSAGE}`);
  return {
    heading: laid.placement.heading,
    position: encodeZeta16(laid.placement.position),
    yPlates: laid.yPlates,
  };
}

export function placementToV3(placement: PlacementRecordV2): PlacementRecordV3 {
  const { x, z, yPlates, rot, ...rest } = placement;
  return { ...rest, pose: modelPose({ x, z, yPlates, rot }) };
}

function placementFromV3(placement: PlacementRecordV3): PlacementRecordV2 {
  const { pose, ...rest } = placement;
  return { ...rest, ...latticeOf(pose) };
}

export function trackToV3(piece: TrackRecordV2): TrackRecordV3 {
  const { heading, position, yPlates, ...rest } = piece;
  return { ...rest, pose: trackPose({ heading, position, yPlates }) };
}

export function trackFromV3(piece: TrackRecordV3): TrackRecordV2 {
  const { pose, ...rest } = piece;
  return { ...rest, ...laidOf(pose) };
}

function consistPieceToV3(piece: ConsistPieceV1): ConsistPieceV3 {
  if (piece.on === "track") {
    const { heading, position, yPlates, ...rest } = piece;
    return { ...rest, pose: trackPose({ heading, position, yPlates }) };
  }
  const { x, z, yPlates, rot, ...rest } = piece;
  return { ...rest, pose: modelPose({ x, z, yPlates, rot }) };
}

function consistPieceFromV3(piece: ConsistPieceV3): ConsistPieceV1 {
  if (piece.on === "track") {
    const { pose, ...rest } = piece;
    return { ...rest, ...laidOf(pose) };
  }
  const { pose, ...rest } = piece;
  return { ...rest, ...latticeOf(pose) };
}

export function consistToV3(consist: ConsistRecordV2): ConsistRecordV3 {
  return { ...consist, track: consistPieceToV3(consist.track) };
}

export function consistFromV3(consist: ConsistRecordV3): ConsistRecordV2 {
  return { ...consist, track: consistPieceFromV3(consist.track) };
}

export function shardToV3(shard: WorldShardV2): WorldShardV3 {
  return {
    format: SHARD_FORMAT,
    schemaVersion: 3,
    superChunk: shard.superChunk,
    placements: shard.placements.map(placementToV3),
    track: shard.track.map(trackToV3),
  };
}

function shardFromV3(shard: WorldShardV3): WorldShardV2 {
  return worldShard(
    shard.superChunk,
    shard.placements.map(placementFromV3),
    shard.track.map(trackFromV3),
  );
}

export function manifestToV3(manifest: WorldManifestV2): WorldManifestV3 {
  const { consists, ...rest } = manifest;
  return {
    ...rest,
    schemaVersion: 3,
    ...(consists ? { consists: consists.map(consistToV3) } : {}),
  };
}

function manifestFromV3(manifest: WorldManifestV3): WorldManifestV2 {
  const { consists, ...rest } = manifest;
  return {
    ...rest,
    schemaVersion: 2,
    ...(consists ? { consists: consists.map(consistFromV3) } : {}),
  };
}

export function decodeWorldManifestV3(value: unknown, path: string): Decoded<WorldManifestV2> {
  const manifest = decode(WorldManifestV3, value, path);
  return manifest.ok ? decode(WorldManifestV2, manifestFromV3(manifest.value), path) : manifest;
}

export function decodeWorldShardV3(value: unknown, path: string): Decoded<WorldShardV2> {
  const shard = decode(WorldShardV3, value, path);
  return shard.ok ? { ok: true, value: shardFromV3(shard.value) } : shard;
}

export function decodeWorldManifest(value: unknown, path: string): Decoded<WorldManifestV2> {
  const version = decodeWorldSchemaVersion(value, path);
  if (!version.ok) return version;
  switch (version.value) {
    case 1: {
      const manifest = decode(WorldManifestV1, value, path);
      return manifest.ok ? { ok: true, value: migrateManifestV1(manifest.value) } : manifest;
    }
    case 2:
      return decode(WorldManifestV2, value, path);
    case 3:
      return decodeWorldManifestV3(value, path);
    default: {
      const unhandled: never = version.value;
      throw new Error(`unhandled world schema version ${String(unhandled)}`);
    }
  }
}

export function decodeWorldShard(value: unknown, path: string): Decoded<WorldShardV2> {
  const version = decodeWorldSchemaVersion(value, path);
  if (!version.ok) return version;
  switch (version.value) {
    case 1: {
      const shard = decode(WorldShardV1, value, path);
      return shard.ok ? { ok: true, value: migrateShardV1(shard.value) } : shard;
    }
    case 2:
      return decode(WorldShardV2, value, path);
    case 3:
      return decodeWorldShardV3(value, path);
    default: {
      const unhandled: never = version.value;
      throw new Error(`unhandled world schema version ${String(unhandled)}`);
    }
  }
}
