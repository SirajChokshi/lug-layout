import v1Manifest from "../../../test-fixtures/world-schema/v1/manifest.json" with { type: "json" };
import v1ShardWest from "../../../test-fixtures/world-schema/v1/shards/-1_0.json" with { type: "json" };
import v1Shard from "../../../test-fixtures/world-schema/v1/shards/0_0.json" with { type: "json" };
import migratedManifest from "../../../test-fixtures/world-schema/v1-migrated/manifest.json" with { type: "json" };
import migratedShardWest from "../../../test-fixtures/world-schema/v1-migrated/shards/-1_0.json" with { type: "json" };
import migratedShard from "../../../test-fixtures/world-schema/v1-migrated/shards/0_0.json" with { type: "json" };
import richManifest from "../../../test-fixtures/world-schema/v2/manifest.json" with { type: "json" };
import richNotesWest from "../../../test-fixtures/world-schema/v2/notes/-1_0.json" with { type: "json" };
import richNotes from "../../../test-fixtures/world-schema/v2/notes/0_0.json" with { type: "json" };
import richShard from "../../../test-fixtures/world-schema/v2/shards/0_0.json" with { type: "json" };
import richManifestV3 from "../../../test-fixtures/world-schema/v3/manifest.json" with { type: "json" };
import richShardV3 from "../../../test-fixtures/world-schema/v3/shards/0_0.json" with { type: "json" };
import {
  CREDITS_FILE,
  MANIFEST_FILE,
  canonicalJson,
  readWorldFiles,
  worldArchiveFiles,
} from "./index.ts";

export function filesOf(entries: Readonly<Record<string, unknown>>): Map<string, string> {
  return new Map(Object.entries(entries).map(([name, json]) => [name, canonicalJson(json)]));
}

export const V1 = filesOf({
  [MANIFEST_FILE]: v1Manifest,
  "shards/-1_0.json": v1ShardWest,
  "shards/0_0.json": v1Shard,
});

export const MIGRATED = filesOf({
  [MANIFEST_FILE]: migratedManifest,
  "shards/-1_0.json": migratedShardWest,
  "shards/0_0.json": migratedShard,
});

export const RICH_V2 = filesOf({
  [MANIFEST_FILE]: richManifest,
  "shards/0_0.json": richShard,
  "notes/-1_0.json": richNotesWest,
  "notes/0_0.json": richNotes,
});

export const RICH_V3 = filesOf({
  [MANIFEST_FILE]: richManifestV3,
  "shards/0_0.json": richShardV3,
  "notes/-1_0.json": richNotesWest,
  "notes/0_0.json": richNotes,
});

export function readOk(files: ReadonlyMap<string, string>) {
  const read = readWorldFiles(files);
  if (!read.ok) throw new Error(read.issues.map((i) => `${i.path} ${i.message}`).join("; "));
  return read.value;
}

export function written(world: ReturnType<typeof readOk>): Map<string, string> {
  const files = worldArchiveFiles({ ...world, credits: "credits" });
  return new Map(
    files.flatMap((file) => (file.name === CREDITS_FILE ? [] : [[file.name, file.text]])),
  );
}
