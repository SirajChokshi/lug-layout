import type {
  ContributorRecordV2,
  GroupRecordV2,
  PlacementRecordV2,
  TrackRecordV2,
  WorldShardV2,
} from "@brr/schema/world";
import { builderOf } from "../bom/builders.ts";

export interface MemberContribution {
  readonly id: string;
  readonly kind: "model" | "track";
  readonly name: string;
  readonly builder: number | null;
  readonly group: string | null;
  readonly location: string;
  readonly unavailable: string | null;
}

export interface MemberBuilder {
  readonly id: number;
  readonly name: string;
  readonly color: string;
  readonly status: string;
  readonly conflict: string | null;
}

export interface MemberCheck {
  readonly items: ReadonlyMap<string, string>;
  readonly refusal: string | null;
  readonly builders: ReadonlyArray<MemberBuilder>;
}

export interface MemberChoice {
  readonly selected: ReadonlyArray<string>;
  readonly placement: "hold" | "saved";
}

export interface MemberReview {
  readonly name: string;
  readonly destination: string;
  readonly contributions: ReadonlyArray<MemberContribution>;
  readonly leftBehind: string | null;
  readonly initialCheck: MemberCheck;
  check(selected: ReadonlyArray<string>): Promise<MemberCheck>;
  apply(choice: MemberChoice): Promise<string | null>;
}

export interface MemberPreviewSource {
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly groups: ReadonlyArray<GroupRecordV2>;
  readonly builders: ReadonlyArray<ContributorRecordV2>;
  readonly files: ReadonlyMap<string, string>;
  readonly refusedFiles: ReadonlyMap<string, string>;
}

export type MemberEntry =
  | { readonly id: string; readonly kind: "model"; readonly record: PlacementRecordV2 }
  | { readonly id: string; readonly kind: "track"; readonly record: TrackRecordV2 };

export function memberEntries(shards: ReadonlyArray<WorldShardV2>): ReadonlyArray<MemberEntry> {
  const models = shards.flatMap((shard) => shard.placements);
  const track = shards.flatMap((shard) => shard.track).toSorted((a, b) => a.index - b.index);
  return [
    ...models.map((record, index): MemberEntry => ({
      id: `model:${index}`,
      kind: "model",
      record,
    })),
    ...track.map((record, index): MemberEntry => ({ id: `track:${index}`, kind: "track", record })),
  ];
}

export function memberOwners(
  groups: ReadonlyArray<GroupRecordV2>,
): (record: { readonly owner?: number; readonly group?: number }) => number | null {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const lookup = { group: (id: number) => byId.get(id) };
  return (record) => builderOf(record.owner, record.group, lookup);
}

export function selectedMemberShards(
  shards: ReadonlyArray<WorldShardV2>,
  selected: ReadonlySet<string>,
  groups: ReadonlyArray<GroupRecordV2>,
): ReadonlyArray<WorldShardV2> {
  const owner = memberOwners(groups);
  let modelIndex = 0;
  const tracks = shards.flatMap((shard) => shard.track).toSorted((a, b) => a.index - b.index);
  const chosenTracks = new Map<TrackRecordV2, TrackRecordV2>();
  tracks.forEach((track, index) => {
    if (selected.has(`track:${index}`)) {
      chosenTracks.set(track, { ...track, index: chosenTracks.size });
    }
  });
  return shards.flatMap((shard) => {
    const placements = shard.placements.flatMap((placement) => {
      const id = `model:${modelIndex++}`;
      if (!selected.has(id)) return [];
      const builder = owner(placement);
      return [builder === null ? placement : { ...placement, owner: builder }];
    });
    const track = shard.track.flatMap((piece) => {
      const chosen = chosenTracks.get(piece);
      if (!chosen) return [];
      const builder = owner(piece);
      return [builder === null ? chosen : { ...chosen, owner: builder }];
    });
    return placements.length + track.length === 0 ? [] : [{ ...shard, placements, track }];
  });
}
