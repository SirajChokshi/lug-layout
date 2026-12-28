import { describe, expect, it } from "vitest";
import {
  CREDITS_FILE,
  MANIFEST_FILE,
  WORLD_FILE_REASON,
  canonicalJson,
  importRef,
  readWorldArchive,
  shardEntry,
  type EventRecordV2,
  type PlacementRecordV1,
  type SheetSetRecordV2,
} from "../world/index.ts";
import {
  PLAN_SCHEMA_VERSION,
  PLAN_SHEET_FILE,
  planArchiveFiles,
  planManifest,
  planShards,
  readPlanFiles,
  type PlanOutputs,
  type PlanRecordV2,
  type PlanTrackRecordV1,
} from "./index.ts";

const SHA = "a".repeat(64);
const OUTPUTS: PlanOutputs = {
  "plan.svg": "<svg/>",
  "parts.csv": "Part,Color,Quantity\n",
  "bricklink.xml": "<INVENTORY/>",
  "rebrickable.csv": "Part,Color,Quantity\n",
};

const plan: PlanRecordV2 = {
  name: "Club table",
  originChunkX: -2,
  originChunkZ: 3,
  maxOverhangMm: 0,
  maxReachMm: 700,
  footprint: {
    roomWidthMm: 2400,
    roomDepthMm: -5,
    tables: [
      { name: "Table 1", rect: { x: 0, z: 0, width: 768, depth: 512.5 }, heightMm: 750 },
      { name: "Corner", rect: { x: 768, z: 0, width: 512, depth: 768 }, heightMm: 750 },
    ],
    obstacles: [
      { name: "Pillar", rect: { x: -40, z: 600, width: 80, depth: 80 } },
      { name: "Fire door", rect: { x: 2000, z: 0, width: 400, depth: 100 }, kind: "door" },
      { name: "Socket", rect: { x: 300, z: 100, width: 100, depth: 100 }, kind: "power" },
    ],
    rooms: [{ name: "Hall", rect: { x: 0, z: 0, width: 2400, depth: 1600 } }],
    aisles: [{ name: "Crew", rect: { x: 0, z: 700, width: 2400, depth: 600 }, side: "crew" }],
    joinedTables: [[1, 2]],
    markedEnds: [
      { x: -1280, z: 1920.2843137254902, kind: "dead-end" },
      { x: -1253.4314575050762, z: 2000, kind: "continues" },
    ],
    isolatedLoops: [
      {
        pieces: [
          [-2040.0482535107421, 0, 1280, -1239.9517464892579, 56, 2080],
          [-1240, 0, 1600, -920, 56, 1680],
        ],
      },
    ],
  },
};

const placements: PlacementRecordV1[] = [
  { ref: "ldraw:3811", color: 2, x: -1280, z: 1920, yPlates: 0, rot: 0 },
  { ref: importRef(SHA), color: 0, x: -1220, z: 2020, yPlates: 1, rot: 3 },
];

const DARK_GRAY = 8;

const uncoloredPiece: PlanTrackRecordV1 = {
  index: 0,
  ref: "ldraw:74746",
  heading: 3,
  position: ["-63", "0", "0", "0", "97", "0", "0", "1"],
  yPlates: 1,
};
const track: PlanTrackRecordV1[] = [
  uncoloredPiece,
  {
    ...uncoloredPiece,
    index: 1,
    position: ["-60", "0", "0", "0", "97", "0", "0", "1"],
    color: DARK_GRAY,
  },
  {
    ...uncoloredPiece,
    index: 2,
    runFrame: { xLdu: -587.8209008072236, zLdu: 241.22939671365745 },
  },
];

function byValue(records: ReadonlyArray<PlacementRecordV1>): PlacementRecordV1[] {
  const sorted = [...records];
  sorted.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
  return sorted;
}

function planFiles(laid: ReadonlyArray<PlanTrackRecordV1> = track): Map<string, string> {
  const shards = planShards(placements, laid);
  const manifest = planManifest(
    { bundleVersion: "1fd935a2278f8b65", plan, disclaimer: "disclaimer" },
    shards.map(shardEntry),
  );
  return new Map(
    planArchiveFiles({ manifest, shards, credits: "credits", outputs: OUTPUTS }).map((file) => [
      file.name,
      file.text,
    ]),
  );
}

const EVENT: EventRecordV2 = {
  title: "Winter Show",
  club: "Bay Area LUG",
  startDate: "2027-01-16",
};
const SHEETS: ReadonlyArray<SheetSetRecordV2> = [
  {
    name: "Club table plan",
    content: "placements",
    layers: ["tables", "models", "notes"],
    layout: { kind: "tiled", paper: "a4", orientation: "landscape", denominator: 2, overlapMm: 10 },
    format: "svg",
  },
  {
    name: "Table 2 setup",
    content: "placements",
    area: { kind: "table", table: 2 },
    layers: ["tables", "models"],
    layout: { kind: "fit", paper: "a4", orientation: "auto" },
    format: "pdf",
  },
];

function showPlanFiles(laid: ReadonlyArray<PlanTrackRecordV1> = track): Map<string, string> {
  const shards = planShards(placements, laid);
  const manifest = planManifest(
    {
      bundleVersion: "1fd935a2278f8b65",
      plan,
      disclaimer: "disclaimer",
      event: EVENT,
      sheets: SHEETS,
    },
    shards.map(shardEntry),
  );
  return new Map(
    planArchiveFiles({ manifest, shards, credits: "credits", outputs: OUTPUTS }).map((file) => [
      file.name,
      file.text,
    ]),
  );
}

function uncoloredPlanFiles(): Map<string, string> {
  return planFiles([uncoloredPiece]);
}

function withManifest(files: Map<string, string>, patch: Record<string, unknown>) {
  const manifest: unknown = JSON.parse(files.get(MANIFEST_FILE) ?? "{}");
  return new Map([...files, [MANIFEST_FILE, canonicalJson({ ...Object(manifest), ...patch })]]);
}

describe("plan archive files", () => {
  it("read back to the plan with its venue, its exact placements, its track in the colour it was laid in and on the off-grid run it was drawn from, and its credits", () => {
    const read = readPlanFiles(planFiles());
    expect(read.ok && read.value.manifest.plan).toEqual(plan);
    expect(read.ok && byValue(read.value.shards.flatMap((shard) => shard.placements))).toEqual(
      byValue(placements),
    );
    expect(read.ok && read.value.shards.flatMap((shard) => shard.track)).toEqual(track);
    expect(read.ok && read.value.credits).toBe("credits");
    expect(read.ok && read.value.outputs).toEqual(OUTPUTS);
  });

  it("carry the event and the print sheets, and read a schema 3 file as the latest schema with neither", () => {
    const show = readPlanFiles(showPlanFiles());
    const older = readPlanFiles(withManifest(uncoloredPlanFiles(), { schemaVersion: 3 }));

    expect({
      show: show.ok && [
        show.value.manifest.schemaVersion,
        show.value.manifest.event,
        show.value.manifest.sheets,
      ],
      older: older.ok && [
        older.value.manifest.schemaVersion,
        older.value.manifest.event,
        older.value.manifest.sheets,
      ],
    }).toEqual({
      show: [PLAN_SCHEMA_VERSION, EVENT, SHEETS],
      older: [PLAN_SCHEMA_VERSION, undefined, undefined],
    });
  });

  it.each([1, 2, 3, 4, PLAN_SCHEMA_VERSION])(
    "at schema %i opened as a world, are refused as a plan file",
    (schemaVersion) => {
      expect(readWorldArchive(withManifest(planFiles(), { schemaVersion }))).toEqual({
        ok: false,
        issues: [
          {
            path: `${MANIFEST_FILE}.format`,
            message: `is "brr.plan", not "brr.world": this isn't a Brick Railroad world file this app reads`,
            code: WORLD_FILE_REASON.plan,
          },
        ],
      });
    },
  );

  it("still read a plan file written at schema 4 as it was written, byte for byte but for the schema number", () => {
    const files = withManifest(showPlanFiles([uncoloredPiece]), { schemaVersion: 4 });
    const read = readPlanFiles(files);

    const { manifest, shards } = read.ok ? read.value : { manifest: {}, shards: [] };
    expect({
      manifest: canonicalJson({ ...manifest, schemaVersion: 4 }),
      shards: shards.map(canonicalJson),
    }).toEqual({
      manifest: files.get(MANIFEST_FILE),
      shards: [...files].filter(([name]) => name.startsWith("shards/")).map(([, text]) => text),
    });
  });

  it("still read a plan file written at schema 1, migrated to the latest schema", () => {
    const {
      rooms: _rooms,
      aisles: _aisles,
      joinedTables: _joined,
      markedEnds: _ends,
      isolatedLoops: _loops,
      ...footprint
    } = plan.footprint;
    const obstacles = footprint.obstacles.filter((obstacle) => obstacle.kind === undefined);
    const v1 = { ...plan, footprint: { ...footprint, obstacles } };
    const read = readPlanFiles(withManifest(uncoloredPlanFiles(), { schemaVersion: 1, plan: v1 }));
    expect(read.ok && [read.value.manifest.schemaVersion, read.value.manifest.plan]).toEqual([
      PLAN_SCHEMA_VERSION,
      v1,
    ]);
  });

  it("still read a plan file written at schema 2, before tables could be one top or ends be marked, migrated to the latest schema with its venue kept", () => {
    const {
      joinedTables: _joined,
      markedEnds: _ends,
      isolatedLoops: _loops,
      ...footprint
    } = plan.footprint;
    const v2 = { ...plan, footprint };
    const read = readPlanFiles(withManifest(uncoloredPlanFiles(), { schemaVersion: 2, plan: v2 }));
    expect(read.ok && [read.value.manifest.schemaVersion, read.value.manifest.plan]).toEqual([
      PLAN_SCHEMA_VERSION,
      v2,
    ]);
  });

  it.each([
    [
      "a pair naming a table past the plan's list",
      { joinedTables: [[1, 3]] },
      "plan.footprint.joinedTables",
      "must join only tables the plan lists",
    ],
    [
      "a table joined to itself",
      { joinedTables: [[2, 2]] },
      "plan.footprint.joinedTables.0",
      "must name two different tables, the lower number first",
    ],
    [
      "the same pair twice",
      {
        joinedTables: [
          [1, 2],
          [1, 2],
        ],
      },
      "plan.footprint.joinedTables",
      "must list each pair once, in ascending order",
    ],
    [
      "an end listed twice",
      {
        markedEnds: [
          { x: -1280, z: 2000, kind: "dead-end" },
          { x: -1280, z: 2000, kind: "continues" },
        ],
      },
      "plan.footprint.markedEnds",
      "must list each end once, in ascending order of x, then z",
    ],
    [
      "an end with no mark",
      { markedEnds: [{ x: -1280, z: 2000, kind: "buffer" }] },
      "plan.footprint.markedEnds.0.kind",
      'must be "continues" or "dead-end"',
    ],
    [
      "an isolated loop with a piece listed twice",
      {
        isolatedLoops: [
          {
            pieces: [
              [0, 0, 0, 20, 8, 20],
              [0, 0, 0, 20, 8, 20],
            ],
          },
        ],
      },
      "plan.footprint.isolatedLoops.0.pieces",
      "must list each piece once, in ascending order",
    ],
    [
      "an isolated loop's piece whose box is inside out",
      { isolatedLoops: [{ pieces: [[20, 0, 0, 0, 8, 20]] }] },
      "plan.footprint.isolatedLoops.0.pieces.0",
      "must have each minimum at or below its maximum",
    ],
    [
      "an empty list of ends",
      { markedEnds: [] },
      "plan.footprint.markedEnds",
      "is empty: leave it out instead",
    ],
  ])("refuse %s", (_case, patch, path, message) => {
    const edited = { ...plan, footprint: { ...plan.footprint, ...patch } };
    expect(readPlanFiles(withManifest(planFiles(), { plan: edited }))).toEqual({
      ok: false,
      issues: [{ path: `${MANIFEST_FILE}.${path}`, message }],
    });
  });

  it.each([
    [
      "a different format, like the draft #50 archive",
      (files: Map<string, string>) =>
        new Map([
          ...files,
          [MANIFEST_FILE, JSON.stringify({ format: "brrplan", version: 1, plan: {} })],
        ]),
      [
        {
          path: `${MANIFEST_FILE}.format`,
          message: `is "brrplan", not "brr.plan": this isn't a Brick Railroad plan file this app reads`,
        },
      ],
    ],
    [
      "an older schema version",
      (files: Map<string, string>) => withManifest(files, { schemaVersion: 0 }),
      [
        {
          path: `${MANIFEST_FILE}.schemaVersion`,
          message: "is 0, older than plan schema 1, the oldest this app reads",
        },
      ],
    ],
    [
      "a newer schema version",
      (files: Map<string, string>) => withManifest(files, { schemaVersion: 7 }),
      [
        {
          path: `${MANIFEST_FILE}.schemaVersion`,
          message:
            "is 7, newer than plan schema 6, the newest this app reads; open it in a newer version of the app",
        },
      ],
    ],
    [
      "an event and print sheets in a file that says it's plan schema 3",
      (files: Map<string, string>) =>
        withManifest(files, { schemaVersion: 3, event: EVENT, sheets: SHEETS }),
      [
        {
          path: `${MANIFEST_FILE}.event`,
          message: "is new in plan schema 4, and this file says it's older",
        },
        {
          path: `${MANIFEST_FILE}.sheets`,
          message: "is new in plan schema 4, and this file says it's older",
        },
      ],
    ],
    [
      "laid track with a colour or drawn from an off-grid run in a file that says it's plan schema 4",
      (files: Map<string, string>) => withManifest(files, { schemaVersion: 4 }),
      [
        { path: "shards/-1_0.json.track.1.color", message: "is not part of this format" },
        { path: "shards/-1_0.json.track.2.runFrame", message: "is not part of this format" },
      ],
    ],
    [
      "laid track drawn from an off-grid run in a file that says it's plan schema 5",
      (files: Map<string, string>) => withManifest(files, { schemaVersion: 5 }),
      [
        {
          path: "shards/-1_0.json.track.2.runFrame",
          message: "is new in plan schema 6, and this file says it's older",
        },
      ],
    ],
    [
      "a print sheet of a table the plan doesn't list",
      (files: Map<string, string>) =>
        withManifest(files, {
          sheets: [
            { ...SHEETS[0], area: { kind: "table", table: plan.footprint.tables.length + 1 } },
          ],
        }),
      [{ path: `${MANIFEST_FILE}.sheets`, message: "must each name a table its plan lists" }],
    ],
    [
      "a placement count that disagrees with the shards",
      (files: Map<string, string>) => withManifest(files, { placements: 3 }),
      [
        {
          path: `${MANIFEST_FILE}.placements`,
          message: "must equal the sum of the shards' placements",
        },
      ],
    ],
    [
      "a file that isn't part of a plan, and no credits or printable plan",
      (files: Map<string, string>) =>
        new Map([
          ...[...files].filter(([name]) => name !== CREDITS_FILE && name !== PLAN_SHEET_FILE),
          ["notes.txt", "notes"],
        ]),
      [
        { path: CREDITS_FILE, message: "is missing" },
        { path: PLAN_SHEET_FILE, message: "is missing" },
        { path: "notes.txt", message: "is not part of a plan" },
      ],
    ],
  ])("refuse %s", (_case, edit, issues) => {
    expect(readPlanFiles(edit(planFiles()))).toEqual({ ok: false, issues });
  });
});
