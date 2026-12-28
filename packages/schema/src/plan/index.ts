import * as v from "valibot";
import { decode, forwardedTo, type Decoded, type Issue } from "../decode/index.ts";
import { PLAN_FORMAT, statedFormat } from "../world/fields.ts";
import {
  CREDITS_FILE,
  Count,
  LeftOutPieceV2,
  EventRecordV2,
  MANIFEST_FILE,
  PlacementRecordV1,
  PlacementRecordV2,
  PlanRecordV2,
  SHEETS_OF_UNLISTED_TABLES,
  SheetSetListV2,
  ShardListV1,
  WORLD_FILE_REASON,
  WORLD_FORMAT,
  canonicalJson,
  tableAreasListed,
  compareSuperChunks,
  decodeShardV1,
  manifestJson,
  readShardFiles,
  shardPath,
  strictMessage,
  unexpectedFiles,
  type ArchiveText,
  type ImportedFile,
  type ShardDecoder,
  type SheetSetRecordV2,
  type ShardEntryV1,
} from "../world/index.ts";
import { PlanTrackRecordV1, decodePlanShard, type PlanShardV1 } from "./shard.ts";

export { PlanRecordV2 } from "../world/index.ts";
export { planShards, worldShardOfPlan, type PlanShardV1, type PlanTrackRecordV1 } from "./shard.ts";

export const PLAN_SCHEMA_VERSION = 6;
const PLAN_SCHEMA_VERSIONS = [1, 2, 3, 4, 5, PLAN_SCHEMA_VERSION] as const;
const EVENT_AND_SHEETS_SCHEMA = 4;
const TRACK_COLOR_SCHEMA = 5;
const TRACK_RUN_FRAME_SCHEMA = 6;
const NEW_IN_EVENT_AND_SHEETS_SCHEMA = `is new in plan schema ${EVENT_AND_SHEETS_SCHEMA}, and this file says it's older`;
const OLDEST_PLAN_SCHEMA = PLAN_SCHEMA_VERSIONS[0];
export const PLAN_SHEET_FILE = "plan.svg";
export const PARTS_CSV_FILE = "parts.csv";
export const BRICKLINK_XML_FILE = "bricklink.xml";
export const REBRICKABLE_CSV_FILE = "rebrickable.csv";
const PLAN_OUTPUT_FILES = [
  PLAN_SHEET_FILE,
  PARTS_CSV_FILE,
  BRICKLINK_XML_FILE,
  REBRICKABLE_CSV_FILE,
] as const;
type PlanOutputFile = (typeof PLAN_OUTPUT_FILES)[number];
export type PlanOutputs = Readonly<Record<PlanOutputFile, string>>;

const PlanFormat = v.literal(PLAN_FORMAT, (issue) =>
  typeof issue.input === "string"
    ? `is "${issue.input}", not "${PLAN_FORMAT}": this isn't a Brick Railroad plan file this app reads`
    : `must be "${PLAN_FORMAT}"`,
);

function versionMessage(input: unknown): string {
  if (typeof input === "number" && input > PLAN_SCHEMA_VERSION) {
    return `is ${input}, newer than plan schema ${PLAN_SCHEMA_VERSION}, the newest this app reads; open it in a newer version of the app`;
  }
  if (typeof input === "number" && input < OLDEST_PLAN_SCHEMA) {
    return `is ${input}, older than plan schema ${OLDEST_PLAN_SCHEMA}, the oldest this app reads`;
  }
  return `must be ${PLAN_SCHEMA_VERSIONS.join(" or ")}`;
}

const PlanSchemaVersion = v.picklist(PLAN_SCHEMA_VERSIONS, (issue) => versionMessage(issue.input));

const PlanFormatField = v.looseObject({ format: PlanFormat });
const PlanVersionField = v.looseObject({ schemaVersion: PlanSchemaVersion });

export const PlanMissingPieces = v.pipe(
  v.strictObject(
    {
      leftOut: v.array(LeftOutPieceV2),
      placements: v.array(
        v.strictObject(
          { ...PlacementRecordV1.entries, offGrid: PlacementRecordV2.entries.offGrid },
          strictMessage,
        ),
      ),
      track: v.array(PlanTrackRecordV1),
    },
    strictMessage,
  ),
  v.check(
    (missing) => missing.leftOut.length + missing.placements.length + missing.track.length > 0,
    "is empty: leave it out instead",
  ),
);
export type PlanMissingPieces = v.InferOutput<typeof PlanMissingPieces>;

const PlanManifestFields = v.strictObject(
  {
    format: PlanFormat,
    schemaVersion: PlanSchemaVersion,
    bundleVersion: v.string(),
    plan: PlanRecordV2,
    placements: Count,
    track: Count,
    shards: ShardListV1,
    credits: v.literal(CREDITS_FILE, `must be "${CREDITS_FILE}"`),
    outputs: v.strictTuple(
      [
        v.literal(PLAN_SHEET_FILE),
        v.literal(PARTS_CSV_FILE),
        v.literal(BRICKLINK_XML_FILE),
        v.literal(REBRICKABLE_CSV_FILE),
      ],
      `must be ${PLAN_OUTPUT_FILES.join(", ")}`,
    ),
    disclaimer: v.pipe(v.string(), v.minLength(1, "is empty")),
    event: v.exactOptional(EventRecordV2),
    sheets: v.exactOptional(SheetSetListV2),
    missing: v.exactOptional(PlanMissingPieces),
  },
  strictMessage,
);

function writtenSince(
  manifest: { readonly schemaVersion: number },
  field: unknown,
  schema: number,
): boolean {
  return field === undefined || manifest.schemaVersion >= schema;
}

export const PlanManifestV3 = v.pipe(
  PlanManifestFields,
  forwardedTo(
    v.partialCheck(
      [["schemaVersion"], ["event"]],
      (manifest) => writtenSince(manifest, manifest.event, EVENT_AND_SHEETS_SCHEMA),
      NEW_IN_EVENT_AND_SHEETS_SCHEMA,
    ),
    "event",
  ),
  forwardedTo(
    v.partialCheck(
      [["schemaVersion"], ["sheets"]],
      (manifest) => writtenSince(manifest, manifest.sheets, EVENT_AND_SHEETS_SCHEMA),
      NEW_IN_EVENT_AND_SHEETS_SCHEMA,
    ),
    "sheets",
  ),
  forwardedTo(
    v.partialCheck(
      [["sheets"], ["plan"]],
      (manifest) => tableAreasListed(manifest.sheets ?? [], manifest.plan.footprint.tables),
      SHEETS_OF_UNLISTED_TABLES,
    ),
    "sheets",
  ),
  forwardedTo(
    v.partialCheck(
      [["placements"], ["shards"]],
      (manifest) =>
        manifest.placements === manifest.shards.reduce((sum, entry) => sum + entry.placements, 0),
      "must equal the sum of the shards' placements",
    ),
    "placements",
  ),
  forwardedTo(
    v.partialCheck(
      [["track"], ["shards"]],
      (manifest) => manifest.track === manifest.shards.reduce((sum, entry) => sum + entry.track, 0),
      "must equal the sum of the shards' track pieces",
    ),
    "track",
  ),
);
export type PlanManifestV3 = v.InferOutput<typeof PlanManifestV3>;

function migratePlanManifest(manifest: PlanManifestV3): PlanManifestV3 {
  if (manifest.schemaVersion === PLAN_SCHEMA_VERSION) return manifest;
  return { ...manifest, schemaVersion: PLAN_SCHEMA_VERSION };
}

export interface PlanHeader {
  readonly bundleVersion: string;
  readonly plan: PlanRecordV2;
  readonly disclaimer: string;
  readonly event?: EventRecordV2;
  readonly sheets?: ReadonlyArray<SheetSetRecordV2>;
  readonly missing?: PlanMissingPieces;
}

export interface PlanFiles {
  readonly manifest: PlanManifestV3;
  readonly shards: ReadonlyArray<PlanShardV1>;
  readonly credits: string;
  readonly outputs: PlanOutputs;
}

export type PlanArchive = PlanFiles & {
  readonly imports: ReadonlyArray<ImportedFile>;
};

export function planManifest(
  header: PlanHeader,
  shards: ReadonlyArray<ShardEntryV1>,
): PlanManifestV3 {
  const entries = [...shards];
  entries.sort((a, b) => compareSuperChunks(a.superChunk, b.superChunk));
  return {
    format: PLAN_FORMAT,
    schemaVersion: PLAN_SCHEMA_VERSION,
    bundleVersion: header.bundleVersion,
    plan: header.plan,
    placements: entries.reduce((sum, entry) => sum + entry.placements, 0),
    track: entries.reduce((sum, entry) => sum + entry.track, 0),
    shards: entries,
    credits: CREDITS_FILE,
    outputs: [...PLAN_OUTPUT_FILES],
    disclaimer: header.disclaimer,
    ...(header.event ? { event: header.event } : {}),
    ...(header.sheets && header.sheets.length > 0 ? { sheets: [...header.sheets] } : {}),
    ...(header.missing ? { missing: header.missing } : {}),
  };
}

export function planArchiveFiles(archive: PlanFiles): ArchiveText[] {
  const shards = [...archive.shards];
  shards.sort((a, b) => compareSuperChunks(a.superChunk, b.superChunk));
  return [
    { name: MANIFEST_FILE, text: canonicalJson(archive.manifest) },
    ...shards.map((shard) => ({ name: shardPath(shard.superChunk), text: canonicalJson(shard) })),
    { name: CREDITS_FILE, text: archive.credits },
    ...PLAN_OUTPUT_FILES.map((name) => ({ name, text: archive.outputs[name] })),
  ];
}

const decodeColoredPlanShard: ShardDecoder<PlanShardV1> = (value, path) => {
  const shard = decodePlanShard(value, path);
  if (!shard.ok) return shard;
  const issues = shard.value.track.flatMap((piece, at) =>
    piece.runFrame === undefined
      ? []
      : [
          {
            path: `${path}.track.${at}.runFrame`,
            message: `is new in plan schema ${TRACK_RUN_FRAME_SCHEMA}, and this file says it's older`,
          },
        ],
  );
  return issues.length > 0 ? { ok: false, issues } : shard;
};

function shardDecoder(schema: number): ShardDecoder<PlanShardV1> {
  if (schema >= TRACK_RUN_FRAME_SCHEMA) return decodePlanShard;
  return schema >= TRACK_COLOR_SCHEMA ? decodeColoredPlanShard : decodeShardV1;
}

function readOutputs(files: ReadonlyMap<string, string>, issues: Issue[]): PlanOutputs | null {
  const read = (name: PlanOutputFile): string => {
    const text = files.get(name);
    if (text === undefined) issues.push({ path: name, message: "is missing" });
    return text ?? "";
  };
  const outputs = {
    [PLAN_SHEET_FILE]: read(PLAN_SHEET_FILE),
    [PARTS_CSV_FILE]: read(PARTS_CSV_FILE),
    [BRICKLINK_XML_FILE]: read(BRICKLINK_XML_FILE),
    [REBRICKABLE_CSV_FILE]: read(REBRICKABLE_CSV_FILE),
  };
  return PLAN_OUTPUT_FILES.every((name) => files.has(name)) ? outputs : null;
}

export function readPlanFiles(files: ReadonlyMap<string, string>): Decoded<PlanFiles> {
  const json = manifestJson(files);
  if (!json.ok) return json;
  const format = decode(PlanFormatField, json.value, MANIFEST_FILE);
  if (!format.ok) {
    return statedFormat(json.value) === WORLD_FORMAT
      ? {
          ok: false,
          issues: format.issues.map((issue) => ({ ...issue, code: WORLD_FILE_REASON.world })),
        }
      : format;
  }
  const version = decode(PlanVersionField, json.value, MANIFEST_FILE);
  if (!version.ok) return version;
  const decoded = decode(PlanManifestV3, json.value, MANIFEST_FILE);
  if (!decoded.ok) return decoded;
  const manifest = migratePlanManifest(decoded.value);
  const read = readShardFiles(files, manifest.shards, shardDecoder(decoded.value.schemaVersion));
  const credits = files.get(CREDITS_FILE);
  const issues: Issue[] = [
    ...read.issues,
    ...(credits === undefined ? [{ path: CREDITS_FILE, message: "is missing" }] : []),
  ];
  const outputs = readOutputs(files, issues);
  issues.push(
    ...unexpectedFiles(
      files,
      new Set([MANIFEST_FILE, CREDITS_FILE, ...PLAN_OUTPUT_FILES, ...read.paths]),
      "is not part of a plan",
    ),
  );
  if (issues.length > 0 || credits === undefined || outputs === null) return { ok: false, issues };
  return { ok: true, value: { manifest, shards: read.shards, credits, outputs } };
}

export * from "./setup-checklist.ts";
