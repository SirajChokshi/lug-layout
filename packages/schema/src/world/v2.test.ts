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
import { decode } from "../decode/index.ts";
import {
  CREDITS_FILE,
  MANIFEST_FILE,
  NoteShardV2,
  WorldHeader,
  WorldManifestV2,
  WorldShardV2,
  canonicalJson,
  decodeWorldManifest,
  noteShardEntry,
  noteShards,
  readWorldFiles,
  shardEntry,
  worldArchiveFiles,
  worldHeader,
  worldManifest,
  worldNotes,
  worldShards,
  worldTrack,
  type NoteRecordV2,
  type PlacementRecordV2,
  type TrackRecordV2,
} from "./index.ts";

function filesOf(entries: Readonly<Record<string, unknown>>): Map<string, string> {
  return new Map(Object.entries(entries).map(([name, json]) => [name, canonicalJson(json)]));
}

const V1 = filesOf({
  [MANIFEST_FILE]: v1Manifest,
  "shards/-1_0.json": v1ShardWest,
  "shards/0_0.json": v1Shard,
});

const MIGRATED = filesOf({
  [MANIFEST_FILE]: migratedManifest,
  "shards/-1_0.json": migratedShardWest,
  "shards/0_0.json": migratedShard,
});

const RICH = filesOf({
  [MANIFEST_FILE]: richManifest,
  "shards/0_0.json": richShard,
  "notes/-1_0.json": richNotesWest,
  "notes/0_0.json": richNotes,
});

const RICH_WRITTEN = filesOf({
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
  const files = worldArchiveFiles({ ...world, credits: "credits" });
  return new Map(
    files.flatMap((file) => (file.name === CREDITS_FILE ? [] : [[file.name, file.text]])),
  );
}

function jsonOf(files: ReadonlyMap<string, string>, name: string): Record<string, unknown> {
  return JSON.parse(files.get(name) ?? "{}");
}

function withJson(
  files: ReadonlyMap<string, string>,
  name: string,
  patch: (json: Record<string, unknown>) => Record<string, unknown>,
): Map<string, string> {
  return new Map([...files, [name, canonicalJson(patch(jsonOf(files, name)))]]);
}

type Json = Record<string, unknown>;

function rows(json: Json, key: string): Json[] {
  const value = json[key];
  if (!Array.isArray(value)) throw new Error(`the fixture's ${key} is not a list`);
  return value.map((row: unknown) => ({ ...Object(row) }));
}

function backwards<T>(list: ReadonlyArray<T>): T[] {
  return list.flatMap((_, i) => list.slice(list.length - 1 - i, list.length - i));
}

function replaced(list: ReadonlyArray<Json>, index: number, patch: Json): Json[] {
  return list.map((row, i) => (i === index ? { ...row, ...patch } : row));
}

const RICH_MANIFEST = jsonOf(RICH, MANIFEST_FILE);
const YARD_SHEET: Json = {
  name: "Yard plan",
  content: "placements",
  layers: ["tables", "models", "notes"],
  layout: { kind: "tiled", paper: "a4", orientation: "landscape", denominator: 2, overlapMm: 10 },
  format: "svg",
};
const TRAIN: Json = {
  ref: "omr:10020-1",
  color: 0,
  track: {
    on: "track",
    ref: "ldraw:53401",
    heading: 0,
    position: ["0", "0", "0", "0", "0", "0", "0", "0"],
    yPlates: 0,
  },
  route: 0,
  reversed: false,
  offsetLdu: 0,
};
const RICH_SHARD = jsonOf(RICH, "shards/0_0.json");
const RICH_NOTES = jsonOf(RICH, "notes/0_0.json");
const LAYERS = rows(RICH_MANIFEST, "layers");
const PLANS = rows(RICH_MANIFEST, "plans");
const NOTE_SHARD_ENTRIES = rows(RICH_MANIFEST, "noteShards");
const EVENT = { ...Object(RICH_MANIFEST["event"]) };
const TABLE_TYPES = rows(RICH_MANIFEST, "tableTypes");
const FOOTPRINT: Json = { ...Object(PLANS[0]?.["footprint"]) };
const TABLES = rows(FOOTPRINT, "tables");
const UNDERLAY = { ...Object(RICH_MANIFEST["underlay"]) };
const OBSTACLES = rows(FOOTPRINT, "obstacles");
const AISLES = rows(FOOTPRINT, "aisles");

function manifestWith(patch: Json): Json {
  return { ...RICH_MANIFEST, ...patch };
}

function underlayWith(patch: Json): Json {
  return manifestWith({ underlay: { ...UNDERLAY, ...patch } });
}

function footprintWith(patch: Json): Json {
  return manifestWith({ plans: replaced(PLANS, 0, { footprint: { ...FOOTPRINT, ...patch } }) });
}

function tablesWith(tables: ReadonlyArray<Json>): Json {
  return footprintWith({ tables });
}

function tableWith(index: number, patch: Json): Json {
  return tablesWith(replaced(TABLES, index, patch));
}

function tableTypeWith(index: number, patch: Json): Json {
  return manifestWith({ tableTypes: replaced(TABLE_TYPES, index, patch) });
}

const HEADER_KEYS = new Set([
  "name",
  "bundleVersion",
  "view",
  "disclaimer",
  "consists",
  "sheets",
  "layers",
  "groups",
  "contributors",
  "plans",
  "activePlan",
  "tableTypes",
  "event",
]);

function worldHeaderFields(manifest: Json): Json {
  return Object.fromEntries(Object.entries(manifest).filter(([key]) => HEADER_KEYS.has(key)));
}

function eventWith(patch: Json): Json {
  return manifestWith({ event: { ...EVENT, ...patch } });
}

function placementWith(patch: Json): Json {
  return { ...RICH_SHARD, placements: replaced(rows(RICH_SHARD, "placements"), 0, patch) };
}

function trackWith(patch: Json): Json {
  return { ...RICH_SHARD, track: replaced(rows(RICH_SHARD, "track"), 0, patch) };
}

function noteWith(index: number, patch: Json): Json {
  return { ...RICH_NOTES, notes: replaced(rows(RICH_NOTES, "notes"), index, patch) };
}

function farCancelling(studs: string, rootTwos: string): string[] {
  return [studs, "0", `-${rootTwos}`, "0", "0", "0", rootTwos, "0"];
}

const MISFIT =
  "must give each typed table a table type the manifest lists, with its width and depth in either orientation and its height";
const JOINED_PATH = "$.plans.0.footprint.joinedTables";
const MARKED_PATH = "$.plans.0.footprint.markedEnds";
const LOOPS_PATH = "$.plans.0.footprint.isolatedLoops";

const SAME_POINT_RULER = {
  kind: "ruler",
  index: 0,
  layer: 2,
  from: { on: "point", x: 5, z: 5 },
  to: { on: "point", x: 5, z: 5 },
  color: "#000000",
};

describe("world schema v2", () => {
  it("reads a v1 world exactly as its v2 golden migration", () => {
    expect(readOk(V1)).toEqual(readOk(MIGRATED));
  });

  it("reads a world using every document field and writes it as the current golden, byte for byte", () => {
    const world = readOk(RICH);
    expect(written(world)).toEqual(RICH_WRITTEN);
    expect(world.manifest.layers.map((layer) => layer.kind)).toEqual([
      "parts",
      "parts",
      "plan",
      "notes",
    ]);
    expect(worldNotes(world.notes).map((note) => note.kind)).toEqual([
      "zone",
      "legend",
      "text",
      "ruler",
    ]);
  });

  it("decodes a v1 manifest on its own as its v2 migration", () => {
    const v1 = jsonOf(V1, MANIFEST_FILE);
    const v2 = jsonOf(MIGRATED, MANIFEST_FILE);
    const decoded = decodeWorldManifest(v1, MANIFEST_FILE);
    expect(decoded.ok && canonicalJson(decoded.value)).toBe(canonicalJson(v2));
  });

  it.each([
    [
      "a schema version newer than this app reads",
      4,
      { message: "is 4, newer than the schema version 3 this app reads", code: "lug:file-newer" },
    ],
    ["a schema version this app never wrote", 0, { message: "must be 1, 2 or 3" }],
  ])("refuses a world with %s before reading anything else", (_name, schemaVersion, issue) => {
    const files = withJson(RICH, MANIFEST_FILE, (json) => ({ ...json, schemaVersion, layers: [] }));
    expect(readWorldFiles(files)).toEqual({
      ok: false,
      issues: [{ path: `${MANIFEST_FILE}.schemaVersion`, ...issue }],
    });
  });

  it.each([
    ["no base layer", manifestWith({ layers: LAYERS.slice(1) }), "$.layers"],
    [
      "a base layer that isn't a parts layer",
      manifestWith({ layers: replaced(LAYERS, 0, { kind: "notes" }) }),
      "$.layers",
    ],
    ["a repeated layer id", manifestWith({ layers: replaced(LAYERS, 1, { id: 2 }) }), "$.layers"],
    [
      "a layer of no known kind",
      manifestWith({ layers: replaced(LAYERS, 0, { kind: "area" }) }),
      "$.layers.0.kind",
    ],
    [
      "an opacity past 100 percent",
      manifestWith({ layers: replaced(LAYERS, 0, { opacity: 101 }) }),
      "$.layers.0.opacity",
    ],
    [
      "a layer id past 65535",
      manifestWith({ layers: replaced(LAYERS, 1, { id: 65536 }) }),
      "$.layers.1.id",
    ],
    ["an empty group list", manifestWith({ groups: [] }), "$.groups"],
    [
      "groups out of id order",
      manifestWith({
        groups: [
          { id: 2, name: "B" },
          { id: 1, name: "A" },
        ],
      }),
      "$.groups",
    ],
    [
      "a group inside a group the manifest doesn't list",
      manifestWith({ groups: [{ id: 1, name: "A", parent: 9 }] }),
      "$.groups",
    ],
    [
      "groups nested inside each other",
      manifestWith({
        groups: [
          { id: 1, name: "A", parent: 2 },
          { id: 2, name: "B", parent: 1 },
        ],
      }),
      "$.groups",
    ],
    [
      "a contributor colour in upper case",
      manifestWith({ contributors: [{ id: 0, name: "Ada", color: "#1F77B4" }] }),
      "$.contributors.0.color",
    ],
    [
      "a repeated contributor id",
      manifestWith({
        contributors: [
          { id: 0, name: "Ada", color: "#1f77b4" },
          { id: 0, name: "Grace", color: "#ff7f0e" },
        ],
      }),
      "$.contributors",
    ],
    [
      "a plan on a notes layer",
      manifestWith({ plans: replaced(PLANS, 0, { layer: 2 }) }),
      "$.plans",
    ],
    ["an active plan past the plans", manifestWith({ activePlan: 1 }), "$.activePlan"],
    [
      "an active plan with no plans",
      Object.fromEntries(Object.entries(RICH_MANIFEST).filter(([key]) => key !== "plans")),
      "$.activePlan",
    ],
    ["an empty event", manifestWith({ event: {} }), "$.event"],
    [
      "an end date without a start date",
      manifestWith({ event: { endDate: "2027-03-14" } }),
      "$.event.endDate",
    ],
    ["an end date before the start date", eventWith({ endDate: "2027-03-11" }), "$.event.endDate"],
    ["the thirtieth of February", eventWith({ startDate: "2027-02-30" }), "$.event.startDate"],
    ["a blank event title", eventWith({ title: "   " }), "$.event.title"],
    [
      "an underlay whose two points are the same pixel",
      underlayWith({ to: UNDERLAY["from"] }),
      "$.underlay.to",
    ],
    ["an underlay distance of zero", underlayWith({ distanceMm: 0 }), "$.underlay.distanceMm"],
    ["an underlay point between pixels", underlayWith({ from: [0.5, 0] }), "$.underlay.from.0"],
    [
      "an underlay image named by something other than its SHA-256",
      underlayWith({ image: "floor-plan.png" }),
      "$.underlay.image",
    ],
    ["a note count that disagrees with its shards", manifestWith({ notes: 5 }), "$.notes"],
    [
      "note shards out of order",
      manifestWith({ noteShards: backwards(NOTE_SHARD_ENTRIES) }),
      "$.noteShards",
    ],
    ["an unknown key", manifestWith({ layer: 0 }), "$.layer"],
    ["an empty list of kept models", manifestWith({ models: [] }), "$.models"],
    [
      "print sheets of a plan the manifest doesn't list",
      manifestWith({ sheets: [{ plan: 1, sets: [YARD_SHEET] }] }),
      "$.sheets",
    ],
    [
      "print sheets on a paper this app doesn't print",
      manifestWith({
        sheets: [
          {
            plan: 0,
            sets: [{ ...YARD_SHEET, layout: { kind: "fit", paper: "a5", orientation: "auto" } }],
          },
        ],
      }),
      "$.sheets.0.sets.0.layout.paper",
    ],
    [
      "a print sheet of a table its plan doesn't list",
      manifestWith({
        sheets: [
          { plan: 0, sets: [{ ...YARD_SHEET, area: { kind: "table", table: TABLES.length + 1 } }] },
        ],
      }),
      "$.sheets",
    ],
    [
      "a print sheet of an area this app doesn't print",
      manifestWith({ sheets: [{ plan: 0, sets: [{ ...YARD_SHEET, area: { kind: "aisle" } }] }] }),
      "$.sheets.0.sets.0.area.kind",
    ],
    [
      "a kept model that isn't a SHA-256",
      manifestWith({ models: ["my-module.ldr"] }),
      "$.models.0",
    ],
    [
      "kept models out of order",
      manifestWith({ models: ["b".repeat(64), "a".repeat(64)] }),
      "$.models",
    ],
    ["an empty table type list", manifestWith({ tableTypes: [] }), "$.tableTypes"],
    [
      "table types out of id order",
      manifestWith({ tableTypes: backwards(TABLE_TYPES) }),
      "$.tableTypes",
    ],
    ["a table type no mm wide", tableTypeWith(0, { widthMm: 0 }), "$.tableTypes.0.widthMm"],
    [
      "a table type a fraction of a mm deep",
      tableTypeWith(0, { depthMm: 600.5 }),
      "$.tableTypes.0.depthMm",
    ],
    ["a negative count owned", tableTypeWith(1, { owned: -1 }), "$.tableTypes.1.owned"],
    ["a blank table type name", tableTypeWith(1, { name: " " }), "$.tableTypes.1.name"],
    ["a table type id past 65535", tableTypeWith(1, { id: 65536 }), "$.tableTypes.1.id"],
    [
      "a table with no number",
      tablesWith([
        Object.fromEntries(Object.entries(TABLES[2] ?? {}).filter(([k]) => k !== "number")),
      ]),
      "$.plans.0.footprint.tables.0.number",
    ],
    ["a table numbered 0", tableWith(0, { number: 0 }), "$.plans.0.footprint.tables.0.number"],
    ["a repeated table number", tableWith(1, { number: 1 }), "$.plans.0.footprint.tables"],
    ["an empty room list", footprintWith({ rooms: [] }), "$.plans.0.footprint.rooms"],
    ["an empty aisle list", footprintWith({ aisles: [] }), "$.plans.0.footprint.aisles"],
    [
      "a pillar's kind written out",
      footprintWith({ obstacles: replaced(OBSTACLES, 0, { kind: "pillar" }) }),
      "$.plans.0.footprint.obstacles.0.kind",
    ],
    [
      "an obstacle of no known kind",
      footprintWith({ obstacles: replaced(OBSTACLES, 1, { kind: "window" }) }),
      "$.plans.0.footprint.obstacles.1.kind",
    ],
    [
      "an aisle on no known side",
      footprintWith({ aisles: replaced(AISLES, 1, { side: "staff" }) }),
      "$.plans.0.footprint.aisles.1.side",
    ],
    ["an empty list of joined tables", footprintWith({ joinedTables: [] }), JOINED_PATH],
    ["a table joined to itself", footprintWith({ joinedTables: [[2, 2]] }), `${JOINED_PATH}.0`],
    [
      "a pair with the higher number first",
      footprintWith({ joinedTables: [[3, 2]] }),
      `${JOINED_PATH}.0`,
    ],
    [
      "joined pairs out of order",
      footprintWith({
        joinedTables: [
          [2, 3],
          [1, 3],
        ],
      }),
      JOINED_PATH,
    ],
    [
      "a joined table the plan doesn't list",
      footprintWith({ joinedTables: [[3, 4]] }),
      JOINED_PATH,
    ],
    ["an empty list of marked ends", footprintWith({ markedEnds: [] }), MARKED_PATH],
    ["an empty list of isolated loops", footprintWith({ isolatedLoops: [] }), LOOPS_PATH],
    [
      "an isolated loop with no pieces",
      footprintWith({ isolatedLoops: [{ pieces: [] }] }),
      `${LOOPS_PATH}.0.pieces`,
    ],
    [
      "the same isolated loop twice",
      footprintWith({
        isolatedLoops: [{ pieces: [[0, 0, 0, 20, 8, 20]] }, { pieces: [[0, 0, 0, 20, 8, 20]] }],
      }),
      LOOPS_PATH,
    ],
    [
      "an end marked as neither continuing nor a dead end",
      footprintWith({ markedEnds: [{ x: 0, z: 0, kind: "buffer" }] }),
      `${MARKED_PATH}.0.kind`,
    ],
    [
      "one end marked twice",
      footprintWith({
        markedEnds: [
          { x: 0, z: 0, kind: "continues" },
          { x: 0, z: 0, kind: "dead-end" },
        ],
      }),
      MARKED_PATH,
    ],
  ])("rejects a manifest with %s at its path", (_name, value, path) => {
    const decoded = decode(WorldManifestV2, value);
    expect(decoded.ok ? [] : decoded.issues.map((issue) => issue.path)).toContain(path);
  });

  it.each([
    ["a typed table whose type the manifest doesn't list", tableWith(2, { type: 7 }), MISFIT],
    [
      "typed tables but no table types",
      Object.fromEntries(Object.entries(RICH_MANIFEST).filter(([key]) => key !== "tableTypes")),
      MISFIT,
    ],
    [
      "a typed table a stud wider than its type",
      tableWith(0, { rect: { x: 0, z: 0, width: 1532, depth: 762 } }),
      MISFIT,
    ],
    ["a typed table at another height than its type", tableWith(1, { heightMm: 900 }), MISFIT],
    ["an untyped table given a type whose size it doesn't have", tableWith(2, { type: 1 }), MISFIT],
  ])("rejects a manifest with %s", (_name, value, message) => {
    const decoded = decode(WorldManifestV2, value);
    expect(decoded.ok ? [] : decoded.issues).toContainEqual({ path: "$.plans", message });
    expect(decode(WorldHeader, worldHeaderFields(value)).ok).toBe(false);
  });

  it.each([
    ["the room, which it leaves out", {}],
    ["the plan's tables", { area: { kind: "tables" } }],
    ["each of the plan's tables", { area: { kind: "each-table" } }],
    [
      "one table, by its place in the plan's list",
      { area: { kind: "table", table: TABLES.length } },
    ],
  ])(
    "keeps a plan's print sheet of %s in the manifest, and in the header it writes",
    (_area, area) => {
      const sheeted = manifestWith({ sheets: [{ plan: 0, sets: [{ ...YARD_SHEET, ...area }] }] });
      const decoded = decode(WorldManifestV2, sheeted);

      expect(decoded.ok && canonicalJson(decoded.value)).toBe(canonicalJson(sheeted));
      expect(decode(WorldHeader, worldHeaderFields(sheeted)).ok).toBe(true);
    },
  );

  it("refuses a header that names a print sheet for a table its plan doesn't list", () => {
    const header = worldHeaderFields(
      manifestWith({
        sheets: [
          { plan: 0, sets: [{ ...YARD_SHEET, area: { kind: "table", table: TABLES.length + 1 } }] },
        ],
      }),
    );
    const decoded = decode(WorldHeader, header);

    expect(decoded.ok ? [] : decoded.issues).toContainEqual({
      path: "$.sheets",
      message: "must each name a table its plan lists",
    });
  });

  it("keeps the owners of groups, tables, aisles and trains, and the name and owner of a train, when the roster lists each owner", () => {
    const owned = manifestWith({
      groups: [
        { id: 1, name: "Station", owner: 4 },
        { id: 2, name: "Platform", parent: 1 },
      ],
      plans: replaced(PLANS, 0, {
        footprint: {
          ...FOOTPRINT,
          tables: replaced(TABLES, 0, { owner: 0 }),
          aisles: replaced(AISLES, 1, { owner: 4 }),
        },
      }),
      consists: [{ ...TRAIN, name: "Santa Fe express", owner: 0 }],
    });
    const decoded = decode(WorldManifestV2, owned);

    expect(decoded.ok && canonicalJson(decoded.value)).toBe(canonicalJson(owned));
    expect(decode(WorldHeader, worldHeaderFields(owned)).ok).toBe(true);
  });

  it.each([
    [
      "a group",
      manifestWith({
        groups: [
          { id: 1, name: "Station", owner: 9 },
          { id: 2, name: "Platform", parent: 1 },
        ],
      }),
    ],
    ["a table", tableWith(0, { owner: 9 })],
    ["an aisle", footprintWith({ aisles: replaced(AISLES, 0, { owner: 9 }) })],
    ["a train", manifestWith({ consists: [{ ...TRAIN, owner: 9 }] })],
  ])("rejects %s owned by a contributor the roster doesn't list", (_name, value) => {
    const decoded = decode(WorldManifestV2, value);
    expect(decoded.ok ? [] : decoded.issues).toContainEqual({
      path: "$.contributors",
      message:
        "must list every contributor its groups, tables, aisles and trains name as their owner",
    });
    expect(decode(WorldHeader, worldHeaderFields(value)).ok).toBe(false);
  });

  it("accepts the 29th of February only in a leap year", () => {
    expect(
      decode(WorldManifestV2, eventWith({ startDate: "2028-02-29", endDate: "2028-03-01" })).ok,
    ).toBe(true);
    expect(decode(WorldManifestV2, eventWith({ startDate: "2100-02-29" })).ok).toBe(false);
  });

  it.each([
    ["the base layer written out", placementWith({ layer: 0 }), "$.placements.0.layer"],
    ["a fractional owner", placementWith({ owner: 1.5 }), "$.placements.0.owner"],
    ["a negative group", placementWith({ group: -1 }), "$.placements.0.group"],
    ["an unknown key", placementWith({ contributor: 4 }), "$.placements.0.contributor"],
    [
      "a model further off the stud grid than half a stud",
      placementWith({ offGrid: [0, 10.5] }),
      "$.placements.0.offGrid.1",
    ],
    [
      "a track piece whose coefficients cancel but don't fit in sixteenths of an LDU",
      trackWith({ position: farCancelling("6882627592338442563", "4866752642924153522") }),
      "$.track.0.position.0",
    ],
  ])("rejects a shard with %s at its path", (_name, value, path) => {
    const decoded = decode(WorldShardV2, value);
    expect(decoded.ok ? [] : decoded.issues.map((issue) => issue.path)).toContain(path);
  });

  it.each([
    ["a model half a stud off the grid", () => placementWith({ offGrid: [10, -10] })],
    [
      "a track piece whose coefficients cancel and fit in sixteenths of an LDU",
      () => trackWith({ position: farCancelling("5964153172084899", "4217293152016490") }),
    ],
  ])("opens %s and reads back what it wrote", (_name, shard) => {
    const opened = readOk(withJson(RICH, "shards/0_0.json", shard));

    expect(readOk(written(opened)).shards).toEqual(opened.shards);
  });

  it.each([
    [
      "a zone with two corners",
      noteWith(0, {
        outline: [
          [0, 0],
          [20, 0],
        ],
      }),
      "$.notes.0.outline",
    ],
    [
      "a zone on one line",
      noteWith(0, {
        outline: [
          [0, 0],
          [20, 0],
          [40, 0],
        ],
      }),
      "$.notes.0.outline",
    ],
    [
      "a zone repeating a corner back to back",
      noteWith(0, {
        outline: [
          [0, 0],
          [20, 0],
          [20, 0],
          [20, 20],
        ],
      }),
      "$.notes.0.outline",
    ],
    [
      "a zone corner between studs",
      noteWith(0, {
        outline: [
          [0, 0],
          [30, 0],
          [20, 20],
        ],
      }),
      "$.notes.0.outline.1.0",
    ],
    [
      "a zone corner at a fraction of an LDU",
      noteWith(0, {
        outline: [
          [0, 0],
          [20.5, 0],
          [20, 20],
        ],
      }),
      "$.notes.0.outline.1.0",
    ],
    [
      "a zone corner too large for a number",
      noteWith(0, {
        outline: [
          [0, 0],
          [20, 0],
          [20, Number.POSITIVE_INFINITY],
        ],
      }),
      "$.notes.0.outline.2.1",
    ],
    ["a text zero studs high", noteWith(1, { heightStuds: 0 }), "$.notes.1.heightStuds"],
    ["a text off the stud lattice", noteWith(1, { x: 210 }), "$.notes.1.x"],
    [
      "a ruler whose ends are the same point",
      { ...RICH_NOTES, notes: [SAME_POINT_RULER] },
      "$.notes.0.to",
    ],
    ["a note of no known kind", noteWith(0, { kind: "area" }), "$.notes.0.kind"],
    [
      "a note anchored outside the shard's super-chunk",
      noteWith(0, {
        outline: [
          [-20, 0],
          [20, 0],
          [20, 20],
        ],
      }),
      "$.notes",
    ],
    ["no notes", { ...RICH_NOTES, notes: [] }, "$"],
  ])("rejects a note shard with %s at its path", (_name, value, path) => {
    const decoded = decode(NoteShardV2, value);
    expect(decoded.ok ? [] : decoded.issues.map((issue) => issue.path)).toContain(path);
  });

  it.each([
    [
      "a placement on a layer the manifest doesn't list",
      withJson(RICH, "shards/0_0.json", () => placementWith({ layer: 7 })),
      "shards/0_0.json.placements.0.layer",
      "names layer 7, which the manifest doesn't list",
    ],
    [
      "a placement on a notes layer",
      withJson(RICH, "shards/0_0.json", () => placementWith({ layer: 2 })),
      "shards/0_0.json.placements.0.layer",
      "names layer 2, a notes layer, not a parts one",
    ],
    [
      "a track piece owned by a contributor the manifest doesn't list",
      withJson(RICH, "shards/0_0.json", (shard) => ({
        ...shard,
        track: replaced(rows(shard, "track"), 0, { owner: 9 }),
      })),
      "shards/0_0.json.track.0.owner",
      "names contributor 9, whom the manifest doesn't list",
    ],
    [
      "a note on a parts layer",
      withJson(RICH, "notes/0_0.json", () => noteWith(0, { layer: 3 })),
      "notes/0_0.json.notes.0.layer",
      "names layer 3, a parts layer, not a notes one",
    ],
    [
      "note indices that skip one",
      withJson(RICH, "notes/0_0.json", () => noteWith(0, { index: 4 })),
      MANIFEST_FILE,
      "the note shards' note indices must run 0, 1, 2, … once each",
    ],
    [
      "a note shard the manifest lists but the archive lacks",
      new Map([...RICH].filter(([name]) => name !== "notes/-1_0.json")),
      "notes/-1_0.json",
      "is listed in the manifest but missing",
    ],
    [
      "a note shard the manifest doesn't list",
      new Map([...RICH, ["notes/9_9.json", RICH.get("notes/-1_0.json") ?? ""]]),
      "notes/9_9.json",
      "is not part of a world",
    ],
  ])("refuses a world with %s", (_name, files, path, message) => {
    const read = readWorldFiles(files);
    expect(read.ok ? [] : read.issues).toContainEqual({ path, message });
  });

  describe("canonical writing", () => {
    const world = readOk(RICH);
    const placements: PlacementRecordV2[] = world.shards.flatMap((shard) => shard.placements);
    const track: TrackRecordV2[] = worldTrack(world.shards);
    const notes: NoteRecordV2[] = worldNotes(world.notes);

    function archive(
      placed: ReadonlyArray<PlacementRecordV2>,
      laid: ReadonlyArray<TrackRecordV2>,
      noted: ReadonlyArray<NoteRecordV2>,
    ): Map<string, string> {
      const shards = worldShards(placed, laid);
      const notesShards = noteShards(noted);
      const manifest = worldManifest(
        worldHeader(world.manifest),
        shards.map(shardEntry),
        notesShards.map(noteShardEntry),
      );
      return written({ manifest, shards, notes: notesShards });
    }

    it("writes the same bytes whatever order the records arrive in", () => {
      expect(archive(backwards(placements), backwards(track), backwards(notes))).toEqual(
        RICH_WRITTEN,
      );
    });

    it("writes a zone outline from its lowest corner, counter-clockwise, however it was drawn", () => {
      const zone = notes[0];
      if (zone?.kind !== "zone") throw new Error("the rich world's first note is a zone");
      const outlines = [
        [
          [1280, 640],
          [1280, 0],
          [0, 0],
          [0, 640],
        ],
        [
          [0, 640],
          [1280, 640],
          [1280, 0],
          [0, 0],
        ],
        [
          [1280, 0],
          [1280, 640],
          [0, 640],
          [0, 0],
        ],
      ];
      for (const outline of outlines) {
        const redrawn: NoteRecordV2 = {
          ...zone,
          outline: outline.map(([x, z]) => [x ?? 0, z ?? 0]),
        };
        expect(archive(placements, track, [redrawn, ...notes.slice(1)])).toEqual(RICH_WRITTEN);
      }
    });

    it("keeps the header's document tables through worldHeader and worldManifest", () => {
      const header = worldHeader(world.manifest);
      expect(decode(WorldHeader, header).ok).toBe(true);
      expect(
        canonicalJson(worldManifest(header, world.manifest.shards, world.manifest.noteShards)),
      ).toBe(RICH.get(MANIFEST_FILE));
    });
  });
});

it("opens a world file whose part is in a group the manifest doesn't list with that part loose, naming its super-chunk", () => {
  const read = readWorldFiles(withJson(RICH, "shards/0_0.json", () => placementWith({ group: 5 })));
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  const placed = read.value.shards.flatMap((shard) => shard.placements);

  expect(read.value.ungrouped).toEqual([[0, 0]]);
  expect(placed.filter(({ group }) => group === 5)).toEqual([]);
  expect(placed).toHaveLength(read.value.manifest.placements);
});
