import * as v from "valibot";
import { decode, forwardedTo } from "../decode/index.ts";
import {
  byIndex,
  groupBySuperChunk,
  placementsInside,
  schemaVersionField,
  trackInside,
} from "../world/fields.ts";
import {
  PlacementRecordV1,
  SHARD_FORMAT,
  SuperChunk,
  TrackRecordV1,
  TrackRecordV2,
  strictMessage,
  worldShard,
  type ShardDecoder,
  type WorldShardV2,
} from "../world/index.ts";

const PLAN_SHARD_SCHEMA_VERSION = 1;

export const PlanTrackRecordV1 = v.strictObject(
  {
    ...TrackRecordV1.entries,
    runFrame: TrackRecordV2.entries.runFrame,
    color: TrackRecordV2.entries.color,
  },
  strictMessage,
);
export type PlanTrackRecordV1 = v.InferOutput<typeof PlanTrackRecordV1>;

export const PlanShardV1 = v.pipe(
  v.strictObject(
    {
      format: v.literal(SHARD_FORMAT, `must be "${SHARD_FORMAT}"`),
      schemaVersion: schemaVersionField(PLAN_SHARD_SCHEMA_VERSION),
      superChunk: SuperChunk,
      placements: v.array(PlacementRecordV1),
      track: v.array(PlanTrackRecordV1),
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
      (shard) => placementsInside(shard.superChunk, shard.placements),
      "must all lie inside the shard's super-chunk",
    ),
    "placements",
  ),
  forwardedTo(
    v.partialCheck(
      [["superChunk"], ["track"]],
      (shard) => trackInside(shard.superChunk, shard.track),
      "must all lie inside the shard's super-chunk",
    ),
    "track",
  ),
);
export type PlanShardV1 = v.InferOutput<typeof PlanShardV1>;

export const decodePlanShard: ShardDecoder<PlanShardV1> = (value, path) =>
  decode(PlanShardV1, value, path);

function comparePlacements(a: PlacementRecordV1, b: PlacementRecordV1): number {
  if (a.ref !== b.ref) return a.ref < b.ref ? -1 : 1;
  return a.color - b.color || a.x - b.x || a.z - b.z || a.yPlates - b.yPlates || a.rot - b.rot;
}

function untaggedPlacement(placement: PlacementRecordV1): PlacementRecordV1 {
  return {
    ref: placement.ref,
    color: placement.color,
    x: placement.x,
    z: placement.z,
    yPlates: placement.yPlates,
    rot: placement.rot,
  };
}

function untaggedPiece(piece: PlanTrackRecordV1): PlanTrackRecordV1 {
  return {
    ...(piece.runFrame === undefined ? {} : { runFrame: piece.runFrame }),
    index: piece.index,
    ref: piece.ref,
    heading: piece.heading,
    position: piece.position,
    yPlates: piece.yPlates,
    ...(piece.rise === undefined ? {} : { rise: piece.rise }),
    ...(piece.color === undefined ? {} : { color: piece.color }),
  };
}

export function planShards(
  placements: ReadonlyArray<PlacementRecordV1>,
  track: ReadonlyArray<PlanTrackRecordV1>,
): PlanShardV1[] {
  return groupBySuperChunk(placements, track).map((group) => {
    const sortedPlacements = group.placements.map(untaggedPlacement);
    sortedPlacements.sort(comparePlacements);
    return {
      format: SHARD_FORMAT,
      schemaVersion: PLAN_SHARD_SCHEMA_VERSION,
      superChunk: group.superChunk,
      placements: sortedPlacements,
      track: byIndex(group.track).map(untaggedPiece),
    };
  });
}

export function worldShardOfPlan(shard: PlanShardV1): WorldShardV2 {
  return worldShard(shard.superChunk, shard.placements, shard.track);
}
