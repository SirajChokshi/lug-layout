import * as v from "valibot";
import { forwardedTo, type Issue } from "../decode/index.ts";
import {
  BASE_LAYER_ID,
  ContributorId,
  DEFAULT_WORLD_DOCUMENT,
  GroupId,
  Label,
  LayerId,
  WorldDocumentEntries,
  activePlanListed,
  documentOwners,
  ownersListed,
  plansOnPlanLayers,
  typedTablesFit,
  worldDocument,
  type WorldDocument,
  type WorldDocumentIndex,
} from "./document.ts";
import {
  CREDITS_FILE,
  Count,
  SHARD_FORMAT,
  SuperChunk,
  WORLD_FORMAT,
  WorldName,
  byIndex,
  compareSuperChunks,
  groupBySuperChunk,
  placementsInside,
  schemaVersionField,
  strictMessage,
  trackInside,
} from "./fields.ts";
import { NoteShardListV2, type NoteShardEntryV2, type NoteShardV2 } from "./notes.ts";
import type { StoredStations } from "./stations.ts";
import {
  PlanSheetsListV2,
  SHEETS_OF_UNLISTED_TABLES,
  tableAreasListed,
  type SheetSetRecordV2,
} from "./sheets.ts";
import {
  ConsistRecordV1,
  PlacementRecordV1,
  SavedViewV1,
  ShardListV1,
  TrackRecordV1,
  shardTotals,
  type ShardEntryV1,
  type WorldManifestV1,
  type WorldShardV1,
} from "./v1.ts";

const SchemaVersion = schemaVersionField(2);

const RecordTags = {
  layer: v.exactOptional(
    v.config(
      v.pipe(
        LayerId,
        v.check((id) => id !== BASE_LAYER_ID, "is left out on the base layer"),
      ),
      { abortPipeEarly: true },
    ),
  ),
  owner: v.exactOptional(ContributorId),
  group: v.exactOptional(GroupId),
};

export const PlacementRecordV2 = v.strictObject(
  {
    ...PlacementRecordV1.entries,
    ...RecordTags,
    name: v.exactOptional(Label),
    offGrid: v.exactOptional(
      v.pipe(
        v.tuple([v.pipe(v.number(), v.finite()), v.pipe(v.number(), v.finite())]),
        v.readonly(),
      ),
    ),
  },
  strictMessage,
);
export type PlacementRecordV2 = v.InferOutput<typeof PlacementRecordV2>;

export const TrackRecordV2 = v.strictObject(
  {
    ...TrackRecordV1.entries,
    ...RecordTags,
    runFrame: v.exactOptional(
      v.pipe(
        v.strictObject({ xLdu: v.number(), zLdu: v.number() }),
        v.description(
          "the offset of the model run frame the piece was laid in, written only for track laid beside a model's off-grid run",
        ),
      ),
    ),
    color: v.exactOptional(
      v.pipe(
        Count,
        v.description(
          "the LDraw colour the piece was laid in, written only when it isn't the colour its part is drawn in",
        ),
      ),
    ),
  },
  strictMessage,
);
export type TrackRecordV2 = v.InferOutput<typeof TrackRecordV2>;

export const WorldShardV2 = v.pipe(
  v.strictObject(
    {
      format: v.literal(SHARD_FORMAT, `must be "${SHARD_FORMAT}"`),
      schemaVersion: SchemaVersion,
      superChunk: SuperChunk,
      placements: v.array(PlacementRecordV2),
      track: v.array(TrackRecordV2),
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
export type WorldShardV2 = v.InferOutput<typeof WorldShardV2>;

export const ConsistRecordV2 = v.strictObject(
  {
    ...ConsistRecordV1.entries,
    owner: v.exactOptional(ContributorId),
  },
  strictMessage,
);
export type ConsistRecordV2 = v.InferOutput<typeof ConsistRecordV2>;

export const ConsistListV2 = v.exactOptional(
  v.pipe(v.array(ConsistRecordV2), v.minLength(1, "is empty: leave it out instead")),
);

const SHA256_HEX = /^[0-9a-f]{64}$/u;

function ascendingStrings(values: ReadonlyArray<string>): boolean {
  for (let i = 1; i < values.length; i++) {
    const previous = values[i - 1];
    const current = values[i];
    if (previous === undefined || current === undefined || previous >= current) return false;
  }
  return true;
}

export const KeptModelListV2 = v.exactOptional(
  v.pipe(
    v.array(v.pipe(v.string(), v.regex(SHA256_HEX, "must be a SHA-256 in lowercase hex"))),
    v.minLength(1, "is empty: leave it out instead"),
    v.check(
      (models) => ascendingStrings(models),
      "must list each SHA-256 once, in ascending order",
    ),
  ),
);

const WorldManifestFieldsV2 = v.strictObject(
  {
    format: v.literal(WORLD_FORMAT, `must be "${WORLD_FORMAT}"`),
    schemaVersion: SchemaVersion,
    name: WorldName,
    bundleVersion: v.string(),
    placements: Count,
    track: Count,
    shards: ShardListV1,
    notes: Count,
    noteShards: NoteShardListV2,
    view: SavedViewV1,
    credits: v.literal(CREDITS_FILE, `must be "${CREDITS_FILE}"`),
    disclaimer: v.pipe(v.string(), v.minLength(1, "is empty")),
    consists: ConsistListV2,
    models: KeptModelListV2,
    sheets: PlanSheetsListV2,
    ...WorldDocumentEntries,
  },
  strictMessage,
);

const PLANS_OFF_PLAN_LAYERS = "must each lie on a plan layer the manifest lists";
const SHEETS_OF_UNLISTED_PLANS = "must each belong to a plan the manifest lists";

function sheetsOfListedPlans(manifest: {
  readonly sheets?: ReadonlyArray<{ readonly plan: number }>;
  readonly plans?: ReadonlyArray<unknown>;
}): boolean {
  const plans = manifest.plans?.length ?? 0;
  return (manifest.sheets ?? []).every((entry) => entry.plan < plans);
}

function sheetsNameListedTables(manifest: {
  readonly sheets?: ReadonlyArray<{
    readonly plan: number;
    readonly sets: ReadonlyArray<SheetSetRecordV2>;
  }>;
  readonly plans?: ReadonlyArray<{
    readonly footprint: { readonly tables: ReadonlyArray<unknown> };
  }>;
}): boolean {
  return (manifest.sheets ?? []).every((entry) => {
    const plan = manifest.plans?.[entry.plan];
    return plan === undefined || tableAreasListed(entry.sets, plan.footprint.tables);
  });
}

const OWNERS_UNLISTED =
  "must list every contributor its groups, tables, aisles and trains name as their owner";

function everyOwnerListed(
  manifest: Pick<WorldDocument, "contributors" | "groups" | "plans"> & {
    readonly consists?: ReadonlyArray<{ readonly owner?: number }>;
  },
): boolean {
  const trains = (manifest.consists ?? []).flatMap((consist) =>
    consist.owner === undefined ? [] : [consist.owner],
  );
  return ownersListed(manifest, [...documentOwners(manifest), ...trains]);
}
const ACTIVE_PLAN_UNLISTED = "must be the index of a listed plan";
const TABLE_TYPE_MISFIT =
  "must give each typed table a table type the manifest lists, with its width and depth in either orientation and its height";

export const WorldManifestV2 = v.pipe(
  WorldManifestFieldsV2,
  forwardedTo(
    v.partialCheck(
      [["placements"], ["shards"]],
      (manifest) => manifest.placements === shardTotals(manifest.shards).placements,
      "must equal the sum of the shards' placements",
    ),
    "placements",
  ),
  forwardedTo(
    v.partialCheck(
      [["track"], ["shards"]],
      (manifest) => manifest.track === shardTotals(manifest.shards).track,
      "must equal the sum of the shards' track pieces",
    ),
    "track",
  ),
  forwardedTo(
    v.partialCheck(
      [["notes"], ["noteShards"]],
      (manifest) =>
        manifest.notes === manifest.noteShards.reduce((sum, entry) => sum + entry.notes, 0),
      "must equal the sum of the note shards' notes",
    ),
    "notes",
  ),
  forwardedTo(
    v.partialCheck([["layers"], ["plans"]], plansOnPlanLayers, PLANS_OFF_PLAN_LAYERS),
    "plans",
  ),
  forwardedTo(
    v.partialCheck([["plans"], ["activePlan"]], activePlanListed, ACTIVE_PLAN_UNLISTED),
    "activePlan",
  ),
  forwardedTo(
    v.partialCheck([["plans"], ["tableTypes"]], typedTablesFit, TABLE_TYPE_MISFIT),
    "plans",
  ),
  forwardedTo(
    v.partialCheck(
      [["contributors"], ["groups"], ["plans"], ["consists"]],
      everyOwnerListed,
      OWNERS_UNLISTED,
    ),
    "contributors",
  ),
  forwardedTo(
    v.partialCheck([["sheets"], ["plans"]], sheetsOfListedPlans, SHEETS_OF_UNLISTED_PLANS),
    "sheets",
  ),
  forwardedTo(
    v.partialCheck([["sheets"], ["plans"]], sheetsNameListedTables, SHEETS_OF_UNLISTED_TABLES),
    "sheets",
  ),
);
export type WorldManifestV2 = v.InferOutput<typeof WorldManifestV2>;

export const WorldHeader = v.pipe(
  v.pick(WorldManifestFieldsV2, [
    "name",
    "bundleVersion",
    "view",
    "disclaimer",
    "consists",
    "models",
    "sheets",
    "layers",
    "groups",
    "contributors",
    "plans",
    "activePlan",
    "tableTypes",
    "event",
    "underlay",
    "allowThirdParty",
    "leftOut",
  ]),
  forwardedTo(
    v.partialCheck([["layers"], ["plans"]], plansOnPlanLayers, PLANS_OFF_PLAN_LAYERS),
    "plans",
  ),
  forwardedTo(
    v.partialCheck([["plans"], ["activePlan"]], activePlanListed, ACTIVE_PLAN_UNLISTED),
    "activePlan",
  ),
  forwardedTo(
    v.partialCheck([["plans"], ["tableTypes"]], typedTablesFit, TABLE_TYPE_MISFIT),
    "plans",
  ),
  forwardedTo(
    v.partialCheck(
      [["contributors"], ["groups"], ["plans"], ["consists"]],
      everyOwnerListed,
      OWNERS_UNLISTED,
    ),
    "contributors",
  ),
  forwardedTo(
    v.partialCheck([["sheets"], ["plans"]], sheetsOfListedPlans, SHEETS_OF_UNLISTED_PLANS),
    "sheets",
  ),
  forwardedTo(
    v.partialCheck([["sheets"], ["plans"]], sheetsNameListedTables, SHEETS_OF_UNLISTED_TABLES),
    "sheets",
  ),
);
export type WorldHeader = v.InferOutput<typeof WorldHeader>;

interface RecordTagsOf {
  readonly layer?: number;
  readonly owner?: number;
  readonly group?: number;
  readonly name?: string;
}

function compareNames(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : 1;
}

function compareTags(a: RecordTagsOf, b: RecordTagsOf): number {
  return (
    (a.layer ?? BASE_LAYER_ID) - (b.layer ?? BASE_LAYER_ID) ||
    (a.owner ?? -1) - (b.owner ?? -1) ||
    (a.group ?? -1) - (b.group ?? -1) ||
    compareNames(a.name, b.name)
  );
}

function comparePlacements(a: PlacementRecordV2, b: PlacementRecordV2): number {
  if (a.ref !== b.ref) return a.ref < b.ref ? -1 : 1;
  return (
    a.color - b.color ||
    a.x - b.x ||
    a.z - b.z ||
    a.yPlates - b.yPlates ||
    a.rot - b.rot ||
    compareTags(a, b)
  );
}

export function worldShard(
  superChunk: SuperChunk,
  placements: ReadonlyArray<PlacementRecordV2>,
  track: ReadonlyArray<TrackRecordV2>,
): WorldShardV2 {
  const sortedPlacements = [...placements];
  sortedPlacements.sort(comparePlacements);
  return {
    format: SHARD_FORMAT,
    schemaVersion: 2,
    superChunk,
    placements: sortedPlacements,
    track: byIndex(track),
  };
}

export function worldShards(
  placements: ReadonlyArray<PlacementRecordV2>,
  track: ReadonlyArray<TrackRecordV2>,
): WorldShardV2[] {
  return groupBySuperChunk(placements, track).map((group) =>
    worldShard(group.superChunk, group.placements, group.track),
  );
}

export function worldTrack<Piece extends { readonly index: number }>(
  shards: ReadonlyArray<{ readonly track: ReadonlyArray<Piece> }>,
): Piece[] {
  return byIndex(shards.flatMap((shard) => shard.track));
}

export function shardEntry(shard: {
  readonly superChunk: SuperChunk;
  readonly placements: ReadonlyArray<unknown>;
  readonly track: ReadonlyArray<unknown>;
}): ShardEntryV1 {
  return {
    superChunk: shard.superChunk,
    placements: shard.placements.length,
    track: shard.track.length,
  };
}

export function worldHeader(manifest: WorldManifestV2): WorldHeader {
  return {
    name: manifest.name,
    bundleVersion: manifest.bundleVersion,
    view: manifest.view,
    disclaimer: manifest.disclaimer,
    ...(manifest.consists ? { consists: manifest.consists } : {}),
    ...(manifest.models ? { models: manifest.models } : {}),
    ...(manifest.sheets ? { sheets: manifest.sheets } : {}),
    ...worldDocument(manifest),
  };
}

export function worldManifest(
  header: WorldHeader,
  shards: ReadonlyArray<ShardEntryV1>,
  noteShards: ReadonlyArray<NoteShardEntryV2> = [],
): WorldManifestV2 {
  const entries = [...shards];
  entries.sort((a, b) => compareSuperChunks(a.superChunk, b.superChunk));
  const noteEntries = [...noteShards];
  noteEntries.sort((a, b) => compareSuperChunks(a.superChunk, b.superChunk));
  const totals = shardTotals(entries);
  return {
    format: WORLD_FORMAT,
    schemaVersion: 2,
    name: header.name,
    bundleVersion: header.bundleVersion,
    placements: totals.placements,
    track: totals.track,
    shards: entries,
    notes: noteEntries.reduce((sum, entry) => sum + entry.notes, 0),
    noteShards: noteEntries,
    view: header.view,
    credits: CREDITS_FILE,
    disclaimer: header.disclaimer,
    ...(header.consists ? { consists: header.consists } : {}),
    ...(header.models ? { models: header.models } : {}),
    ...(header.sheets ? { sheets: header.sheets } : {}),
    ...worldDocument(header),
  };
}

export function migrateShardV1(shard: WorldShardV1): WorldShardV2 {
  return worldShard(shard.superChunk, shard.placements, shard.track);
}

export function migrateManifestV1(manifest: WorldManifestV1): WorldManifestV2 {
  return worldManifest(
    {
      name: manifest.name,
      bundleVersion: manifest.bundleVersion,
      view: manifest.view,
      disclaimer: manifest.disclaimer,
      ...(manifest.consists ? { consists: manifest.consists } : {}),
      ...DEFAULT_WORLD_DOCUMENT,
    },
    manifest.shards,
  );
}

export interface WorldContentsV2 {
  readonly manifest: WorldManifestV2;
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly notes: ReadonlyArray<NoteShardV2>;
  readonly stations?: StoredStations;
  readonly ungrouped?: ReadonlyArray<SuperChunk>;
}

export function migrateWorldV1(world: {
  readonly manifest: WorldManifestV1;
  readonly shards: ReadonlyArray<WorldShardV1>;
}): WorldContentsV2 {
  return {
    manifest: migrateManifestV1(world.manifest),
    shards: world.shards.map(migrateShardV1),
    notes: [],
  };
}

function tagIssues(
  index: WorldDocumentIndex,
  tags: RecordTagsOf,
  path: string,
  issues: Issue[],
): void {
  const layer = index.layerIssue(tags.layer ?? BASE_LAYER_ID, "parts");
  if (layer !== null) issues.push({ path: `${path}.layer`, message: layer });
  const owner = tags.owner === undefined ? null : index.ownerIssue(tags.owner);
  if (owner !== null) issues.push({ path: `${path}.owner`, message: owner });
  const group = tags.group === undefined ? null : index.groupIssue(tags.group);
  if (group !== null) issues.push({ path: `${path}.group`, message: group });
}

function withoutLostGroup<T extends RecordTagsOf>(index: WorldDocumentIndex, record: T): T {
  if (record.group === undefined || index.groupIssue(record.group) === null) return record;
  const { group: _dissolved, ...loose } = record;
  return loose as T;
}

export function withoutLostGroups(
  index: WorldDocumentIndex,
  shards: ReadonlyArray<WorldShardV2>,
): Pick<WorldContentsV2, "shards" | "ungrouped"> {
  const ungrouped: SuperChunk[] = [];
  const mended = shards.map((shard) => {
    const placements = shard.placements.map((record) => withoutLostGroup(index, record));
    const track = shard.track.map((record) => withoutLostGroup(index, record));
    const untouched =
      placements.every((record, i) => record === shard.placements[i]) &&
      track.every((record, i) => record === shard.track[i]);
    if (untouched) return shard;
    ungrouped.push(shard.superChunk);
    return worldShard(shard.superChunk, placements, track);
  });
  return ungrouped.length === 0 ? { shards } : { shards: mended, ungrouped };
}

export function shardReferenceIssues(
  index: WorldDocumentIndex,
  shard: WorldShardV2,
  path: string,
): Issue[] {
  const issues: Issue[] = [];
  shard.placements.forEach((placement, i) =>
    tagIssues(index, placement, `${path}.placements.${i}`, issues),
  );
  shard.track.forEach((piece, i) => tagIssues(index, piece, `${path}.track.${i}`, issues));
  return issues;
}

export function noteShardReferenceIssues(
  index: WorldDocumentIndex,
  shard: NoteShardV2,
  path: string,
): Issue[] {
  const issues: Issue[] = [];
  shard.notes.forEach((note, i) => {
    const layer = index.layerIssue(note.layer, "notes");
    if (layer !== null) issues.push({ path: `${path}.notes.${i}.layer`, message: layer });
    const owner = note.owner === undefined ? null : index.ownerIssue(note.owner);
    if (owner !== null) issues.push({ path: `${path}.notes.${i}.owner`, message: owner });
  });
  return issues;
}
