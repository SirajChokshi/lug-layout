import { CHUNK_LDU } from "@brr/math";
import type { Decoded, Issue } from "@brr/schema/decode";
import {
  BASE_LAYER_ID,
  compareSuperChunks,
  encodeTrackPosition,
  shardName,
  superChunkOf,
  superChunkOfChunk,
  superChunkOfTrack,
  worldShards,
  type PlacementRecordV2,
  type SuperChunk,
  type TrackRecordV2,
  type WorldShardV2,
} from "@brr/schema/world";
import type { TaggedPose, TrackPieceAt } from "./edit-history.ts";
import { SLOT_LIVE, groupAt, ownerAt, type PlacementHandle, type World } from "./world.ts";

export interface PlacementTarget {
  readonly refId: number;
  readonly colorId: number;
}

export function worldPlacements(
  world: World,
  refs: ReadonlyArray<string>,
  only?: ReadonlySet<string>,
): PlacementRecordV2[] {
  const placements: PlacementRecordV2[] = [];
  for (const chunk of world.chunks()) {
    const name = world.nameIn(chunk);
    const offGrid = world.offGridIn(chunk);
    if (chunk.liveCount === 0) continue;
    const superChunk = superChunkOfChunk(chunk.originX / CHUNK_LDU, chunk.originZ / CHUNK_LDU);
    if (only && !only.has(shardName(superChunk))) continue;
    for (let slot = 0; slot < chunk.count; slot++) {
      if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
      const refId = chunk.refId[slot] ?? 0;
      const ref = refs[refId];
      if (ref === undefined) throw new Error(`placement refId ${refId} has no catalog id`);
      const layer = chunk.layer[slot] ?? BASE_LAYER_ID;
      const group = groupAt(chunk, slot);
      const owner = ownerAt(chunk, slot);
      const named = name(slot);
      const phase = offGrid(slot);
      placements.push({
        ref,
        color: chunk.colorId[slot] ?? 0,
        x: chunk.x[slot] ?? 0,
        z: chunk.z[slot] ?? 0,
        yPlates: chunk.yPlates[slot] ?? 0,
        rot: chunk.rot[slot] ?? 0,
        ...(layer === BASE_LAYER_ID ? {} : { layer }),
        ...(owner === null ? {} : { owner }),
        ...(group === null ? {} : { group }),
        ...(named === null ? {} : { name: named }),
        ...(phase === null ? {} : { offGrid: phase }),
      });
    }
  }
  return placements;
}

export interface ShardChange {
  readonly put: ReadonlyArray<WorldShardV2>;
  readonly drop: ReadonlyArray<SuperChunk>;
}

const NOT_CONFIRMED: ReadonlyMap<string, string> = new Map();

export class DirtyShards {
  private readonly dirty = new Map<string, SuperChunk>();
  private readonly forced = new Set<string>();
  private readonly stored = new Map<string, string>();
  private readonly saving = new Map<ShardChange, ReadonlyMap<string, string>>();

  get size(): number {
    return this.dirty.size;
  }

  clear(): void {
    this.dirty.clear();
    this.forced.clear();
    this.forgetStored();
  }

  forgetStored(): void {
    this.stored.clear();
    this.distrustSaves();
  }

  private distrustSaves(): void {
    for (const change of this.saving.keys()) this.saving.set(change, NOT_CONFIRMED);
  }

  accept(change: ShardChange): void {
    for (const [name, text] of this.saving.get(change) ?? NOT_CONFIRMED) {
      this.stored.set(name, text);
    }
    this.saving.delete(change);
  }

  restore(change: ShardChange): void {
    this.saving.delete(change);
    this.touchShards(change.put.map((shard) => shard.superChunk));
    this.touchShards(change.drop);
  }

  touch(x: number, z: number): void {
    this.force(superChunkOf(x, z));
  }

  touchShards(superChunks: Iterable<SuperChunk>): void {
    for (const superChunk of superChunks) this.force(superChunk);
  }

  private force(superChunk: SuperChunk): void {
    const name = shardName(superChunk);
    this.dirty.set(name, superChunk);
    this.forced.add(name);
  }

  touchTrack(track: ReadonlyArray<TrackRecordV2>): void {
    for (const piece of track) {
      const superChunk = superChunkOfTrack(piece.position);
      this.dirty.set(shardName(superChunk), superChunk);
    }
  }

  touchTrackPieces(pieces: ReadonlyArray<TrackPieceAt>): void {
    for (const piece of pieces) {
      const superChunk = superChunkOfTrack(encodeTrackPosition(piece.pose.position));
      this.dirty.set(shardName(superChunk), superChunk);
    }
  }

  take(
    world: World,
    refs: ReadonlyArray<string>,
    track: ReadonlyArray<TrackRecordV2>,
    unresolved: ReadonlyArray<PlacementRecordV2> = [],
  ): ShardChange {
    const names = new Set(this.dirty.keys());
    const held = worldShards(
      [
        ...worldPlacements(world, refs, names),
        ...unresolved.filter((placement) =>
          names.has(shardName(superChunkOf(placement.x, placement.z))),
        ),
      ],
      track.filter((piece) => names.has(shardName(superChunkOfTrack(piece.position)))),
    );
    const texts = new Map<string, string>();
    const put = held.filter((shard) => {
      const name = shardName(shard.superChunk);
      const text = JSON.stringify(shard);
      names.delete(name);
      if (!this.forced.has(name) && this.stored.get(name) === text) return false;
      texts.set(name, text);
      return true;
    });
    const drop = [...this.dirty].flatMap(([name, superChunk]) =>
      names.has(name) ? [superChunk] : [],
    );
    for (const name of [...texts.keys(), ...names]) this.stored.delete(name);
    this.dirty.clear();
    this.forced.clear();
    const change = { put, drop };
    const overlaps = this.saving.size > 0;
    if (overlaps) this.distrustSaves();
    this.saving.set(change, overlaps ? NOT_CONFIRMED : texts);
    return change;
  }
}

export function shardPoses(
  shards: ReadonlyArray<WorldShardV2>,
  resolve: (ref: string, color: number) => PlacementTarget | null,
): Decoded<TaggedPose[]> {
  const issues: Issue[] = [];
  const unknown = new Set<string>();
  for (const shard of shards) {
    for (const placement of shard.placements) {
      const key = `${placement.ref} in colour ${placement.color}`;
      if (!unknown.has(key) && resolve(placement.ref, placement.color) === null) {
        unknown.add(key);
        issues.push({
          path: `shard ${shardName(shard.superChunk)}`,
          message: `"${placement.ref}" in colour ${placement.color} is not in this app's catalog`,
        });
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  const poses: TaggedPose[] = [];
  const ordered = [...shards];
  ordered.sort((a, b) => compareSuperChunks(a.superChunk, b.superChunk));
  for (const shard of ordered) {
    for (const placement of shard.placements) {
      const target = resolve(placement.ref, placement.color);
      if (!target) continue;
      poses.push({
        refId: target.refId,
        colorId: target.colorId,
        x: placement.x,
        z: placement.z,
        yPlates: placement.yPlates,
        rot: placement.rot,
        layer: placement.layer ?? BASE_LAYER_ID,
        group: placement.group ?? null,
        ...(placement.owner === undefined ? {} : { owner: placement.owner }),
        ...(placement.name === undefined ? {} : { name: placement.name }),
        ...(placement.offGrid === undefined ? {} : { offGrid: placement.offGrid }),
      });
    }
  }
  return { ok: true, value: poses };
}

export interface ResolvableShards {
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly unresolved: ReadonlyArray<PlacementRecordV2>;
}

export function withoutUnresolved(
  shards: ReadonlyArray<WorldShardV2>,
  resolve: (ref: string, color: number) => PlacementTarget | null,
): ResolvableShards {
  const unresolved: PlacementRecordV2[] = [];
  const resolvable = shards.map((shard) => {
    const placements = shard.placements.filter((placement) => {
      if (resolve(placement.ref, placement.color) !== null) return true;
      unresolved.push(placement);
      return false;
    });
    return placements.length === shard.placements.length ? shard : { ...shard, placements };
  });
  return { shards: resolvable, unresolved };
}

export function addShards(
  world: World,
  shards: ReadonlyArray<WorldShardV2>,
  resolve: (ref: string, color: number) => PlacementTarget | null,
): Decoded<PlacementHandle[]> {
  const poses = shardPoses(shards, resolve);
  if (!poses.ok) return poses;
  return {
    ok: true,
    value: poses.value.map((pose) =>
      world.add(
        pose.refId,
        pose.colorId,
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        pose.layer,
        pose.group,
        pose,
      ),
    ),
  };
}
