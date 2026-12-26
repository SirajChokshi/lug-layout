import { isPlacementPose } from "@brr/math";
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
import { describe, expect, it } from "vitest";
import { decode, issueText } from "../decode/index.ts";
import {
  CREDITS_FILE,
  MANIFEST_FILE,
  PlacementRecordV3,
  decodeWorldShard,
  TrackRecordV3,
  WorldManifestV3,
  WorldShardV3,
  canonicalJson,
  consistFromV3,
  consistToV3,
  readWorldFiles,
  worldArchiveFiles,
  type ConsistRecordV1,
} from "./index.ts";

function filesOf(entries: Readonly<Record<string, unknown>>): Map<string, string> {
  return new Map(Object.entries(entries).map(([name, json]) => [name, canonicalJson(json)]));
}

const V1 = filesOf({
  [MANIFEST_FILE]: v1Manifest,
  "shards/-1_0.json": v1ShardWest,
  "shards/0_0.json": v1Shard,
});

const V2 = filesOf({
  [MANIFEST_FILE]: migratedManifest,
  "shards/-1_0.json": migratedShardWest,
  "shards/0_0.json": migratedShard,
});

const RICH_V2 = filesOf({
  [MANIFEST_FILE]: richManifest,
  "shards/0_0.json": richShard,
  "notes/-1_0.json": richNotesWest,
  "notes/0_0.json": richNotes,
});

const RICH_V3 = filesOf({
  [MANIFEST_FILE]: richManifestV3,
  "shards/0_0.json": richShardV3,
  "notes/-1_0.json": richNotesWest,
  "notes/0_0.json": richNotes,
});

function readOk(files: ReadonlyMap<string, string>) {
  const read = readWorldFiles(files);
  if (!read.ok) throw new Error(read.issues.map((i) => `${i.path} ${i.message}`).join("; "));
  return read.value;
}

function written(world: ReturnType<typeof readOk>): Map<string, string> {
  return new Map(
    worldArchiveFiles({ ...world, credits: "credits" }).flatMap((file) =>
      file.name === CREDITS_FILE ? [] : [[file.name, file.text]],
    ),
  );
}

function pose(heading: number, position: ReadonlyArray<number>, height: number) {
  return { heading, position: position.map(String), height };
}

const AT_ORIGIN = [0, 0, 0, 0, 0, 0, 0, 0];

describe("world schema v3", () => {
  it("keeps stations in their own versioned file, leaves the manifest and notes as they were, and keeps a stations file of a newer version as it was written", () => {
    const stations = {
      format: "brr.stations",
      schemaVersion: 1,
      nextId: 8,
      stations: [
        {
          id: 7,
          piece: {
            on: "track",
            ref: "ldraw:53401",
            heading: 0,
            position: AT_ORIGIN.map(String),
            yPlates: 0,
          },
          route: 0,
          direction: "backward",
          offsetSixteenths: 1280,
          stopSide: "left",
          dwellTicks: 180,
        },
      ],
      routes: [
        {
          train: {
            on: "track",
            ref: "ldraw:53401",
            heading: 0,
            position: AT_ORIGIN.map(String),
            yPlates: 0,
          },
          stops: [7],
        },
      ],
    } as const;
    const files = new Map(RICH_V3);
    files.set("stations.json", JSON.stringify(stations));
    const read = readOk(files);
    expect(read.stations).toEqual(stations);
    const back = written(read);
    expect(JSON.parse(back.get("stations.json") ?? "null")).toEqual(stations);
    back.delete("stations.json");
    expect(back).toEqual(RICH_V3);

    const newerText = JSON.stringify({ ...stations, schemaVersion: 2, platforms: [] }, null, 2);
    const newer = new Map(RICH_V3);
    newer.set("stations.json", newerText);
    const newerRead = readOk(newer);
    expect(newerRead.stations).toEqual({ keptStations: newerText, schemaVersion: 2 });
    expect(written(newerRead).get("stations.json")).toBe(newerText);

    const { nextId: _nextId, ...older } = stations;
    const beforeNextId = new Map(RICH_V3);
    beforeNextId.set("stations.json", JSON.stringify(older));
    expect(readOk(beforeNextId).stations).toEqual(older);

    const reused = new Map(RICH_V3);
    reused.set("stations.json", JSON.stringify({ ...stations, nextId: 7 }));
    expect(readWorldFiles(reused).ok).toBe(false);

    const dangling = new Map(RICH_V3);
    dangling.set(
      "stations.json",
      JSON.stringify({ ...stations, routes: [{ ...stations.routes[0], stops: [8] }] }),
    );
    expect(readWorldFiles(dangling).ok).toBe(false);
  });

  it("reads a v2 world and its v3 golden as the same world, and writes the golden back byte for byte", () => {
    expect(readOk(RICH_V3)).toEqual(readOk(RICH_V2));
    expect(written(readOk(RICH_V3))).toEqual(RICH_V3);
  });

  it("writes a v1 world as v3 exactly as it writes the v1 world's v2 migration, consists included", () => {
    const fromV1 = written(readOk(V1));
    expect(fromV1).toEqual(written(readOk(V2)));
    const manifest: unknown = JSON.parse(fromV1.get(MANIFEST_FILE) ?? "{}");
    expect(decode(WorldManifestV3, manifest).ok).toBe(true);
    const shards = [...fromV1].filter(([name]) => name.startsWith("shards/"));
    expect(shards.map(([, text]) => decode(WorldShardV3, JSON.parse(text)).ok)).toEqual(
      shards.map(() => true),
    );
  });

  it("keeps the builder a train belongs to when a v2 world is written as v3 and read back", () => {
    const [first] = v1Manifest.consists;
    const [owner] = richManifest.contributors;
    if (!first || !owner) throw new Error("the fixtures hold no train or no builder");
    const consists = [{ ...first, owner: owner.id }];
    const owned = new Map(RICH_V2).set(MANIFEST_FILE, canonicalJson({ ...richManifest, consists }));

    const reopened = readOk(written(readOk(owned)));

    expect(reopened.manifest.consists).toEqual(consists);
  });

  it("stores a model at exactly the poses the placer admits", () => {
    const lduSteps = [0, 20, -40, 10, 7, -5];
    for (const x of lduSteps) {
      for (const z of lduSteps) {
        for (const rot of [0, 1, 2, 3]) {
          const record = {
            ref: "ldraw:3001",
            color: 4,
            pose: pose((16 - 4 * rot) % 16, [x * 16, 0, 0, 0, z * 16, 0, 0, 0], 3 * 128),
          };
          expect(decode(PlacementRecordV3, record).ok).toBe(isPlacementPose(x, z, 3, rot));
        }
      }
    }
    const between = [
      pose(2, AT_ORIGIN, 0),
      pose(0, AT_ORIGIN, 64),
      pose(0, [0, 320, 0, 0, 0, 0, 0, 0], 0),
      pose(0, [1, 0, 0, 0, 0, 0, 0, 0], 0),
    ];
    for (const off of between) {
      const read = decode(PlacementRecordV3, { ref: "ldraw:3001", color: 4, pose: off });
      expect(read.ok ? [] : read.issues.map((issue) => issue.path)).toEqual(["$.pose"]);
    }
  });

  it("stores track anywhere on the ℤ[ζ₁₆] stud lattice, and nowhere between its studs", () => {
    const curved = {
      index: 0,
      ref: "ldraw:74746",
      pose: pose(1, [960, 320, 0, -640, 320, 0, 320, 0], 256),
    };
    expect(decode(TrackRecordV3, curved).ok).toBe(true);
    const between = { ...curved, pose: pose(1, [960, 320, 0, -640, 320, 0, 320, 16], 256) };
    const read = decode(TrackRecordV3, between);
    expect(read.ok ? [] : read.issues.map((issue) => issue.path)).toEqual(["$.pose"]);
  });

  it("carries a consist's laid and carried pieces through v3 unchanged", () => {
    const laid: ConsistRecordV1 = {
      ref: "omr:10133-1",
      color: 0,
      route: 0,
      reversed: false,
      offsetLdu: 120,
      track: {
        on: "track",
        ref: "ldraw:74746",
        heading: 5,
        position: ["3", "1", "0", "-2", "1", "0", "1", "0"],
        yPlates: 2,
      },
    };
    const carried: ConsistRecordV1 = {
      ...laid,
      track: {
        on: "model",
        ref: "omr:10128-1",
        color: 0,
        x: -40,
        z: 60,
        yPlates: 1,
        rot: 3,
        piece: 2,
      },
    };
    for (const consist of [laid, carried]) {
      expect(consistFromV3(consistToV3(consist))).toEqual(consist);
    }
    expect(consistToV3(carried).track).toMatchObject({
      pose: pose(4, [-640, 0, 0, 0, 960, 0, 0, 0], 128),
    });
  });

  it("keeps each pose in the super-chunk its shard names", () => {
    const shard = {
      format: "brr.shard",
      schemaVersion: 3,
      superChunk: [0, 0],
      placements: [
        { ref: "ldraw:3001", color: 4, pose: pose(0, [-16 * 20, 0, 0, 0, 0, 0, 0, 0], 0) },
      ],
      track: [],
    };
    const read = decode(WorldShardV3, shard);
    expect(read.ok ? [] : read.issues).toEqual([
      { path: "$.placements", message: "must all lie inside the shard's super-chunk" },
    ]);
  });
});

const SHARD_FILE = "shards/0_0.json";
const BRICK = { ref: "ldraw:3001", color: 4, pose: pose(0, AT_ORIGIN, 0) };
const CURVE = {
  index: 0,
  ref: "ldraw:74746",
  pose: pose(1, [960, 320, 0, -640, 320, 0, 320, 0], 256),
};
const HALF_RED_BRICK = { ...BRICK, color: 4.5 };
const HALF_RED_ISSUE = { path: `${SHARD_FILE}.placements.1.color`, message: "must be an integer" };

function shardOf(placements: ReadonlyArray<unknown>, track: ReadonlyArray<unknown>) {
  return { format: "brr.shard", schemaVersion: 3, superChunk: [0, 0], placements, track };
}

function shardIssues(placements: ReadonlyArray<unknown>, track: ReadonlyArray<unknown>) {
  const read = decodeWorldShard(shardOf(placements, track), SHARD_FILE);
  return read.ok ? [] : read.issues;
}

describe("world schema v3 poses that can't be read", () => {
  it("names a track piece's heading between ζ₁₆ steps, and keeps the shard's other issues", () => {
    const halfStep = { ...CURVE, pose: { ...CURVE.pose, heading: 1.5 } };

    expect(shardIssues([BRICK, HALF_RED_BRICK], [halfStep])).toEqual([
      HALF_RED_ISSUE,
      { path: `${SHARD_FILE}.track.0.pose.heading`, message: "must be an integer" },
    ]);
  });

  it("names a placement's height between sixteenths of an LDU, and keeps the shard's other issues", () => {
    const halfSixteenth = { ...BRICK, pose: { ...BRICK.pose, height: 64.5 } };

    expect(shardIssues([halfSixteenth, HALF_RED_BRICK], [])).toEqual([
      { path: `${SHARD_FILE}.placements.0.pose.height`, message: "must be an integer" },
      HALF_RED_ISSUE,
    ]);
  });

  it("names a placement's position with seven coefficients, and keeps the shard's other issues", () => {
    const seven = { ...BRICK, pose: { ...BRICK.pose, position: AT_ORIGIN.slice(1).map(String) } };

    expect(shardIssues([seven, HALF_RED_BRICK], [])).toEqual([
      { path: `${SHARD_FILE}.placements.0.pose.position`, message: "must have 8 coefficients" },
      HALF_RED_ISSUE,
    ]);
  });

  it("names a track piece's coefficient that isn't an integer, and keeps the shard's other issues", () => {
    const position = CURVE.pose.position.map((coefficient, i) =>
      i === 3 ? "-640.5" : coefficient,
    );
    const fractional = { ...CURVE, pose: { ...CURVE.pose, position } };

    expect(shardIssues([BRICK, HALF_RED_BRICK], [fractional])).toEqual([
      HALF_RED_ISSUE,
      {
        path: `${SHARD_FILE}.track.0.pose.position.3`,
        message: "must be a canonical decimal integer",
      },
    ]);
  });
});

function firstRefusal(coefficient: string): string | undefined {
  const position = CURVE.pose.position.map((kept, i) => (i === 3 ? coefficient : kept));
  const [first] = shardIssues([BRICK], [{ ...CURVE, pose: { ...CURVE.pose, position } }]);
  return first === undefined ? undefined : `${first.path}: ${first.message}`;
}

describe("a coefficient far too long to be a number this app stores", () => {
  it("refuses a track coefficient twenty million digits long as outside the int64 range, without working the number out", () => {
    expect(firstRefusal("9".repeat(20_000_000))).toBe(
      `${SHARD_FILE}.track.0.pose.position.3: is outside the int64 range`,
    );
  }, 5_000);

  it("still reads the longest coefficients an int64 holds, which the pose then refuses as further than a world reaches", () => {
    const tooFar = `${SHARD_FILE}.track.0.pose.position: is outside the int32 LDU range`;
    const tooLong = `${SHARD_FILE}.track.0.pose.position.3: is outside the int64 range`;

    expect(
      [
        "-9223372036854775808",
        "9223372036854775807",
        "-9223372036854775809",
        "9223372036854775808",
      ].map(firstRefusal),
    ).toEqual([tooFar, tooFar, tooLong, tooLong]);
  });
});

describe("a shard filled with things that aren't records", () => {
  it("names every one of 200,000 entries that isn't a placement without the work growing with the square of their number", () => {
    const junk = { ...richShardV3, placements: Array.from({ length: 200_000 }, () => 0) };

    const decoded = decodeWorldShard(junk, "shards/0_0.json");

    expect(decoded.ok ? [] : [decoded.issues.length, decoded.issues.at(-1)]).toEqual([
      200_000,
      { path: "shards/0_0.json.placements.199999", message: "must be an object" },
    ]);
  }, 5_000);

  it("refuses a world file whose shard lists 250,000 things that aren't placements, naming the first hundred and counting the rest", () => {
    const junk = { ...richShardV3, placements: Array.from({ length: 250_000 }, () => 0) };

    const read = readWorldFiles(new Map([...RICH_V3, ["shards/0_0.json", JSON.stringify(junk)]]));
    const told = read.ok ? [] : issueText(read.issues).split("; ");

    expect([told.length, told[0], told[99], told[100]]).toEqual([
      101,
      "shards/0_0.json.placements.0: must be an object",
      "shards/0_0.json.placements.99: must be an object",
      "and 249900 more",
    ]);
  }, 5_000);
});
