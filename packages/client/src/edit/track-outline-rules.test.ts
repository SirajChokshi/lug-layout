import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartBundle,
} from "@brr/catalog";
import { NO_MEETINGS, PlanDelta, emptyFacts, type PlanIssue, type TrackOutline } from "@brr/domain";
import { chunkKey, mmFromLdu, pose16, zeta16, type Pose16 } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { writeTrackChange, writeViewUpdate, type PlanModelSource } from "../plan/plan-producer.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { TrackDrawing } from "./track-drawing.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const STRAIGHT = "ldraw:74746";
const CURVE = "ldraw:74747";
const PLASTIC_STRAIGHT = "ldraw:53401";
const RIGHT_SWITCH = "ldraw:75541-f1";
const BRICK_HEIGHT_LDU = 24;
const ROOM_MM = 8000;
const SEAM_LDU = 2000;
const SEAM_STUDS = BigInt(SEAM_LDU / 20);
const EAST = 0;
const NORTH = 4;
const SOUTH_EAST = 14;
const OUTLINE_RULES: ReadonlySet<string> = new Set(["trackSeam", "trackOffTable", "fit", "seam"]);

interface LduTable {
  readonly name: string;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

let bundle: PartBundle;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
});

function studPose(x: bigint, z: bigint, heading: number): Pose16 {
  return pose16(zeta16([x, 0n, 0n, 0n, z, 0n, 0n, 0n]), heading);
}

function planOf(
  tables: ReadonlyArray<LduTable>,
  overhangMm: number,
): { readonly plans: IPlanService; readonly planId: string } {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: ROOM_MM,
    roomDepthMm: ROOM_MM,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.updatePlan(planId, { maxReachMm: ROOM_MM, maxOverhangMm: overhangMm });
  for (const table of tables) {
    plans.addTable(planId, {
      name: table.name,
      rect: {
        x: mmFromLdu(table.minX),
        z: mmFromLdu(table.minZ),
        width: mmFromLdu(table.maxX - table.minX),
        depth: mmFromLdu(table.maxZ - table.minZ),
      },
      heightMm: 750,
    });
  }
  return { plans, planId };
}

interface LaidPlan {
  readonly plans: IPlanService;
  readonly planId: string;
  readonly drawing: TrackDrawing;
}

function piecesLaidIn(
  tables: ReadonlyArray<LduTable>,
  pieces: ReadonlyArray<readonly [string, Pose16]>,
  overhangMm = 0,
): LaidPlan {
  const { plans, planId } = planOf(tables, overhangMm);
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle));
  const change = {
    lift: [],
    lay: pieces.map(([partId, pose], index) => ({
      index,
      piece: bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId)),
      pose,
      yPlates: 0,
      rise: 0,
      layer: 0,
      group: null,
    })),
  };
  drawing.applyTrack(change);
  const delta = new PlanDelta();
  writeTrackChange(delta, drawing, change);
  plans.apply(delta);
  return { plans, planId, drawing };
}

function laidIn(
  tables: ReadonlyArray<LduTable>,
  start: Pose16,
  partIds: ReadonlyArray<string>,
  overhangMm = 0,
): LaidPlan {
  return piecesLaidIn(tables, chainedPoses(bundle, start, partIds), overhangMm);
}

function outlineRows(plan: { plans: IPlanService; planId: string }): ReadonlyArray<string> {
  return plan.plans
    .issues(plan.planId)
    .filter((issue: PlanIssue) => OUTLINE_RULES.has(issue.rule))
    .map((issue) => `${issue.rule}: ${issue.message}`);
}

const WEST_TABLE: LduTable = { name: "A", minX: 0, minZ: 0, maxX: SEAM_LDU, maxZ: 2000 };
const EAST_TABLE: LduTable = { name: "B", minX: SEAM_LDU, minZ: 0, maxX: 4000, maxZ: 2000 };
const ABUTTING = [WEST_TABLE, EAST_TABLE];
const ACROSS_THE_SEAM = 'between tables "A" and "B"; a seam must fall between placements.';
const EIGHT_EITHER_WAY = 'Move 8 studs toward "A" or 8 toward "B".';
const NO_END_FACES_ACROSS = "No move · no end faces across the seam.";

function acrossTables(label: string, tables: string, move: string): string {
  return `trackSeam: ${label} stands across the seam between tables ${tables}; a seam must fall between placements. ${move}`;
}

function across(label: string, move: string): string {
  return acrossTables(label, '"A" and "B"', move);
}

describe("track across the seam between two abutting tables, from each piece's outline and its exact ends", () => {
  it("two 9V straights joined exactly on the seam: their joiner tabs bridge it and neither is across it", () => {
    const plan = laidIn(ABUTTING, studPose(SEAM_STUDS - 16n, 50n, EAST), [STRAIGHT, STRAIGHT]);
    expect(plan.drawing.footprintAt(0).box.maxX).toBeGreaterThan(SEAM_LDU);
    expect(plan.drawing.footprintAt(1).box.minX).toBeLessThan(SEAM_LDU);
    expect(outlineRows(plan)).toEqual([]);
  });

  it("a 9V straight whose body spans the seam is across it", () => {
    const plan = laidIn(ABUTTING, studPose(SEAM_STUDS - 8n, 50n, EAST), [STRAIGHT]);
    expect(outlineRows(plan)).toEqual([across("Train Track 9V Straight #1", EIGHT_EITHER_WAY)]);
  });

  it("a 9V curve starting on the seam and facing back across it is excused; one starting a stud short spans it", () => {
    const onSeam = laidIn(ABUTTING, studPose(SEAM_STUDS, 50n, EAST), [CURVE]);
    const short = laidIn(ABUTTING, studPose(SEAM_STUDS - 1n, 50n, EAST), [CURVE]);
    expect(onSeam.drawing.footprintAt(0).box.minX).toBeLessThan(SEAM_LDU);
    expect([outlineRows(onSeam), outlineRows(short)]).toEqual([
      [],
      [across("Train Track 9V Curved #1", 'Move 1 stud toward "B".')],
    ]);
  });

  it("a 9V curve whose end sits on the seam but faces along it is across it", () => {
    const plan = laidIn(ABUTTING, studPose(SEAM_STUDS, 20n, NORTH), [CURVE]);
    expect(outlineRows(plan)).toEqual([across("Train Track 9V Curved #1", NO_END_FACES_ACROSS)]);
  });

  it("a 9V straight joined to a curve exactly on the seam: neither is across it", () => {
    const plan = laidIn(ABUTTING, studPose(SEAM_STUDS - 16n, 50n, EAST), [STRAIGHT, CURVE]);
    expect(outlineRows(plan)).toEqual([]);
  });
});

function straightsFrom(x: bigint): ReadonlyArray<string> {
  return outlineRows(laidIn(ABUTTING, studPose(x, 50n, EAST), [STRAIGHT, STRAIGHT, STRAIGHT]));
}

const ELEVEN_STRAIGHTS: ReadonlyArray<string> = Array.from({ length: 11 }, () => STRAIGHT);

function threeTablesFrom(widthLdu: number, x: bigint): ReadonlyArray<string> {
  const tables = ["A", "B", "C"].map((name, i) => ({
    name,
    minX: i * widthLdu,
    minZ: 0,
    maxX: (i + 1) * widthLdu,
    maxZ: 2000,
  }));
  return outlineRows(laidIn(tables, studPose(x, 50n, EAST), ELEVEN_STRAIGHTS));
}

describe("how far track across a seam must move to put a joint on it, from its ends' exact poses", () => {
  it("a run of 9V straights whose joints fall 3 studs past the seam: 3 studs toward A or 13 toward B, and laid either distance over it is clear", () => {
    expect([
      straightsFrom(SEAM_STUDS - 29n),
      straightsFrom(SEAM_STUDS - 32n),
      straightsFrom(SEAM_STUDS - 16n),
    ]).toEqual([
      [across("Train Track 9V Straight #2", 'Move 3 studs toward "A" or 13 toward "B".')],
      [],
      [],
    ]);
  });

  it("a turn of four curves leaves the straights after it on the stud grid, so they can move; with a diagonal straight between its curves they are off it, so no move puts a joint on the seam", () => {
    const rows: ReadonlyArray<LduTable> = [
      { name: "A", minX: 0, minZ: 0, maxX: 4000, maxZ: 2240 },
      { name: "B", minX: 0, minZ: 2240, maxX: 4000, maxZ: 4000 },
    ];
    const turn = (track: ReadonlyArray<string>) =>
      outlineRows(laidIn(rows, studPose(50n, 50n, EAST), track));
    const straights = [STRAIGHT, STRAIGHT, STRAIGHT];
    expect([
      turn([CURVE, CURVE, CURVE, CURVE, ...straights]),
      turn([CURVE, CURVE, STRAIGHT, CURVE, CURVE, ...straights]),
    ]).toEqual([
      [across("Train Track 9V Straight #6", 'Move 6 studs toward "B" or 10 toward "A".')],
      [across("Train Track 9V Straight #6", "No move · ends off the stud grid.")],
    ]);
  });

  it("one run across two seams 150 studs apart, or across one with a joint already on the other: no single move puts its 16-stud joints on both, so no row offers a move", () => {
    const apart = "No single move · seams 150 studs apart, joints every 16.";
    expect([threeTablesFrom(3000, 141n), threeTablesFrom(3000, 134n)]).toEqual([
      [
        acrossTables("Train Track 9V Straight #1", '"A" and "B"', apart),
        acrossTables("Train Track 9V Straight #10", '"B" and "C"', apart),
      ],
      [acrossTables("Train Track 9V Straight #11", '"B" and "C"', apart)],
    ]);
  });

  it("one run across two seams 160 studs apart: both rows offer the same move, and laid either distance over it is clear of both", () => {
    expect([
      threeTablesFrom(3200, 157n),
      threeTablesFrom(3200, 160n),
      threeTablesFrom(3200, 144n),
    ]).toEqual([
      [
        acrossTables(
          "Train Track 9V Straight #1",
          '"A" and "B"',
          'Move 3 studs toward "B" or 13 toward "A".',
        ),
        acrossTables(
          "Train Track 9V Straight #11",
          '"B" and "C"',
          'Move 3 studs toward "C" or 13 toward "B".',
        ),
      ],
      [],
      [],
    ]);
  });

  it("a run that takes in track it wasn't joined to is judged again, though none of its rows changed", () => {
    const plan = piecesLaidIn(
      [
        { name: "A", minX: 0, minZ: 0, maxX: SEAM_LDU, maxZ: 2000 },
        { name: "B", minX: SEAM_LDU, minZ: 0, maxX: 2900, maxZ: 2000 },
        { name: "C", minX: 2900, minZ: 0, maxX: 4000, maxZ: 2000 },
      ],
      [
        [STRAIGHT, studPose(SEAM_STUDS - 8n, 50n, EAST)],
        [STRAIGHT, studPose(SEAM_STUDS + 24n, 50n, EAST)],
      ],
    );
    const apart = outlineRows(plan);
    const joined = new PlanDelta();
    joined.writeTrackRuns(2).set([0, 0]);
    plan.plans.apply(joined);
    expect([apart, outlineRows(plan)]).toEqual([
      [across("Train Track 9V Straight #1", EIGHT_EITHER_WAY)],
      [across("Train Track 9V Straight #1", 'Move 8 studs toward "A".')],
    ]);
  });

  it("a run near a table edge: a move that would take track off the tables is dropped, and with both edges near none is left", () => {
    const run = [STRAIGHT, STRAIGHT, STRAIGHT];
    const narrow = (westLdu: number) =>
      outlineRows(
        laidIn(
          [
            { ...WEST_TABLE, minX: westLdu },
            { ...EAST_TABLE, maxX: SEAM_LDU + 400 },
          ],
          studPose(SEAM_STUDS - 29n, 50n, EAST),
          run,
        ),
      );
    expect([narrow(0), narrow(SEAM_LDU - 600)]).toEqual([
      [across("Train Track 9V Straight #2", 'Move 3 studs toward "A".')],
      [across("Train Track 9V Straight #2", "No move keeps track on the tables.")],
    ]);
  });

  it("between tables whose seam is off the stud grid, no move puts a joint on it", () => {
    const seamLdu = SEAM_LDU + 10;
    const plan = laidIn(
      [
        { ...WEST_TABLE, maxX: seamLdu },
        { ...EAST_TABLE, minX: seamLdu },
      ],
      studPose(SEAM_STUDS - 8n, 50n, EAST),
      [STRAIGHT],
    );
    expect(outlineRows(plan)).toEqual([
      across("Train Track 9V Straight #1", "No move · seam off the stud grid."),
    ]);
  });
});

function offTable(limitMm: number, label = "Train Track 9V Straight #1"): string {
  return `trackOffTable: ${label} overhangs the tables: part of its outline is more than ${limitMm} mm past the edge of every table.`;
}

const EDGE_TABLE: LduTable = { name: "Table", minX: 0, minZ: 0, maxX: 4000, maxZ: 2000 };
const EDGE_STUDS = BigInt(EDGE_TABLE.maxX / 20);

describe("track off the table, from each laid piece's outline and the plan's overhang limit", () => {
  const z = 1000;
  const flush: LduTable = { name: "Table", minX: 0, minZ: 0, maxX: 4000, maxZ: z + 80 };
  const twoMillimetresShort: LduTable = { ...flush, maxZ: z + 75 };
  const straight = (table: LduTable, overhangMm = 0) =>
    laidIn([table], studPose(50n, BigInt(z / 20), EAST), [STRAIGHT], overhangMm);

  it("a straight whose outline is flush with the table's edge stands on it; 2 mm over the edge, it overhangs unless the limit allows 2 mm", () => {
    expect([
      outlineRows(straight(flush)),
      outlineRows(straight(twoMillimetresShort)),
      outlineRows(straight(twoMillimetresShort, 2)),
      outlineRows(straight(twoMillimetresShort, 1)),
    ]).toEqual([[], [offTable(0)], [], [offTable(1)]]);
  });

  it("a straight whose end sits exactly on the table's outer edge, facing off it, stands on it though its joiner tabs reach past; a stud further out it overhangs", () => {
    const onEdge = laidIn([EDGE_TABLE], studPose(EDGE_STUDS - 16n, 50n, EAST), [STRAIGHT]);
    const past = laidIn([EDGE_TABLE], studPose(EDGE_STUDS - 15n, 50n, EAST), [STRAIGHT]);
    expect(onEdge.drawing.footprintAt(0).box.maxX).toBeGreaterThan(EDGE_TABLE.maxX);
    expect([outlineRows(onEdge), outlineRows(past)]).toEqual([[], [offTable(0)]]);
  });

  it("a 9V switch whose straight end sits on the edge still overhangs: its diverging leg reaches past that end's face", () => {
    const plan = laidIn([EDGE_TABLE], studPose(EDGE_STUDS - 32n, 50n, EAST), [RIGHT_SWITCH]);
    expect(outlineRows(plan)).toEqual([offTable(0, "Train Track 9V Switch Right Straight #1")]);
  });

  it("a straight entirely beyond the table says so", () => {
    const plan = laidIn([flush], studPose(250n, 50n, EAST), [STRAIGHT]);
    expect(outlineRows(plan)).toEqual([`${offTable(0)} It is entirely off the tables.`]);
  });

  it("a straight at a diagonal heading over the inside corner of an L of two tables stands on them, though its footprint box reaches into the notch, and crosses their seam", () => {
    const lower: LduTable = { name: "A", minX: 0, minZ: 0, maxX: 2000, maxZ: 1000 };
    const upper: LduTable = { name: "B", minX: 0, minZ: 1000, maxX: 1000, maxZ: 2000 };
    const plan = laidIn([lower, upper], studPose(39n, 51n, SOUTH_EAST), [STRAIGHT]);
    const { box } = plan.drawing.footprintAt(0);
    expect([box.maxX > 1000, box.maxZ > 1000]).toEqual([true, true]);
    expect(outlineRows(plan)).toEqual([across("Train Track 9V Straight #1", NO_END_FACES_ACROSS)]);
  });
});

interface UserRun {
  readonly start: Pose16;
  readonly track: ReadonlyArray<string>;
}

interface RunFrameRun extends UserRun {
  readonly shift: {
    readonly minX: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxZ: number;
  };
}

interface UserModel extends UserRun {
  readonly label: string;
  readonly beside?: UserRun;
  readonly runFrame?: RunFrameRun;
  readonly body?: LduTable;
  readonly footing?: LduTable;
}

function carriedIn(
  tables: ReadonlyArray<LduTable>,
  model: UserModel,
  overhangMm = 0,
): {
  readonly plans: IPlanService;
  readonly planId: string;
  readonly outlines: ReadonlyArray<TrackOutline>;
} {
  const plan = planOf(tables, overhangMm);
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle));
  const outlines = [model, ...(model.beside ? [model.beside] : [])].flatMap((run) =>
    chainedPoses(bundle, run.start, run.track).map(([partId, pose]) =>
      drawing.outlineAt(bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId)), pose),
    ),
  );
  const { body, footing, runFrame } = model;
  const runs = runFrame
    ? [
        {
          outlines: chainedPoses(bundle, runFrame.start, runFrame.track).map(([partId, pose]) =>
            drawing.outlineAt(
              bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId)),
              pose,
            ),
          ),
          shift: runFrame.shift,
        },
      ]
    : [];
  const rects = [...outlines, ...runs.flatMap((run) => run.outlines), ...(body ? [body] : [])];
  const source: PlanModelSource = {
    id: 1,
    order: 1,
    handle: { chunkKey: chunkKey(0, 0), slot: 0, x: 0, z: 0 },
    placeable: { id: `user:${model.label}`, label: model.label },
    box: {
      minX: Math.min(...rects.map((rect) => rect.minX)),
      minY: 0,
      minZ: Math.min(...rects.map((rect) => rect.minZ)),
      maxX: Math.max(...rects.map((rect) => rect.maxX)),
      maxY: BRICK_HEIGHT_LDU,
      maxZ: Math.max(...rects.map((rect) => rect.maxZ)),
    },
    shape: footing
      ? {
          footing: Float64Array.of(footing.minX, footing.minZ, footing.maxX, footing.maxZ),
          occupancy: Float64Array.of(footing.minX, footing.minZ, footing.maxX, footing.maxZ),
        }
      : null,
    carried: {
      outlines,
      runs,
      bodyBox: body
        ? Float64Array.of(body.minX, 0, body.minZ, body.maxX, BRICK_HEIGHT_LDU, body.maxZ)
        : null,
    },
    facts: emptyFacts(),
    meetings: NO_MEETINGS,
  };
  const delta = new PlanDelta();
  writeViewUpdate(delta, { added: [source], removed: [] });
  plan.plans.apply(delta);
  return { ...plan, outlines };
}

function carriedAcross(move: string): string {
  return across("Track carried by my-run.ldr at stud 0, 0", move);
}

function onTheSeam(track: ReadonlyArray<string>): Pose16 {
  return studPose(SEAM_STUDS - 16n * BigInt(track.length), 50n, EAST);
}

function wallAt(minX: number): LduTable {
  return { name: "wall", minX, minZ: 980, maxX: minX + 20, maxZ: 1000 };
}

function userRunFrom(x: bigint): ReadonlyArray<string> {
  return outlineRows(
    carriedIn([EDGE_TABLE], {
      label: "my-9v-run.ldr",
      start: studPose(x, 50n, EAST),
      track: [STRAIGHT, STRAIGHT],
    }),
  );
}

describe("a model's own track, judged by its exact outlines like laid track", () => {
  it.each([
    ["two 9V straights", [STRAIGHT, STRAIGHT]],
    ["two plastic straights", [PLASTIC_STRAIGHT, PLASTIC_STRAIGHT]],
  ])(
    "a user's run of %s whose end sits exactly on the seam, facing across it, isn't across it",
    (_, track) => {
      const plan = carriedIn(ABUTTING, { label: "my-run.ldr", start: onTheSeam(track), track });
      expect(plan.outlines.at(-1)?.maxX).toBeGreaterThan(SEAM_LDU);
      expect(outlineRows(plan)).toEqual([]);
    },
  );

  it("a 9V curve the model carries, starting on the seam and facing back across it, isn't across it", () => {
    const plan = carriedIn(ABUTTING, {
      label: "my-run.ldr",
      start: studPose(SEAM_STUDS, 50n, EAST),
      track: [CURVE],
    });
    expect(outlineRows(plan)).toEqual([]);
  });

  it("a user's run whose body spans the seam is across it", () => {
    const plan = carriedIn(ABUTTING, {
      label: "my-run.ldr",
      start: studPose(SEAM_STUDS - 24n, 50n, EAST),
      track: [STRAIGHT, STRAIGHT],
    });
    expect(outlineRows(plan)).toEqual([carriedAcross(EIGHT_EITHER_WAY)]);
  });

  it("the model moves as a whole: with a second run's joints in step it can move 8 either way, and with them 4 studs out of step only far enough to take one run wholly off the seam", () => {
    const track = [STRAIGHT, STRAIGHT, STRAIGHT];
    const model = { label: "my-run.ldr", start: studPose(SEAM_STUDS - 24n, 50n, EAST), track };
    const besideFrom = (x: bigint) =>
      outlineRows(
        carriedIn(ABUTTING, { ...model, beside: { start: studPose(x, 70n, EAST), track } }),
      );
    expect([besideFrom(SEAM_STUDS - 24n), besideFrom(SEAM_STUDS - 28n)]).toEqual([
      [carriedAcross(EIGHT_EITHER_WAY)],
      [carriedAcross('Move 24 studs toward "A" or 28 toward "B".')],
    ]);
  });

  it("a move that would take the model's own footing off the tables is dropped, though its track would still fit", () => {
    const wall = wallAt(SEAM_LDU + 360);
    const plan = carriedIn([WEST_TABLE, { ...EAST_TABLE, maxX: SEAM_LDU + 400 }], {
      label: "my-run.ldr",
      start: studPose(SEAM_STUDS - 24n, 50n, EAST),
      track: [STRAIGHT, STRAIGHT],
      body: wall,
      footing: wall,
    });
    expect(outlineRows(plan)).toEqual([carriedAcross('Move 8 studs toward "A".')]);
  });

  it("a wall standing past the run's end, in the cell its joiner reaches into, is judged by its own footing", () => {
    const run = { label: "my-run.ldr", start: onTheSeam([STRAIGHT]), track: [STRAIGHT] };
    const astride = wallAt(SEAM_LDU - 10);
    const beyond = wallAt(SEAM_LDU);
    const besideTheJoiner = carriedIn(ABUTTING, { ...run, body: beyond, footing: beyond });
    const [straight] = besideTheJoiner.outlines;
    expect(
      straight?.meetsOpenRect(
        Float64Array.of(beyond.minX, beyond.minZ, beyond.maxX, beyond.maxZ),
        0,
      ),
    ).toBe(true);
    expect([
      outlineRows(carriedIn(ABUTTING, { ...run, body: astride, footing: astride })),
      outlineRows(besideTheJoiner),
    ]).toEqual([[`seam: my-run.ldr at stud 0, 0 stands across the seam ${ACROSS_THE_SEAM}`], []]);
  });

  it("a user's run of two 9V straights, like my-9v-run.ldr, whose end sits on the table's outer edge stands on it; a stud further out it overhangs", () => {
    expect([userRunFrom(EDGE_STUDS - 32n), userRunFrom(EDGE_STUDS - 31n)]).toEqual([
      [],
      [
        "trackOffTable: Track carried by my-9v-run.ldr at stud 0, 0 overhangs the tables: part of its outline is more than 0 mm past the edge of every table.",
      ],
    ]);
  });

  it("the model's own track over a table edge overhangs by its outline, and the rest of the model by its own box", () => {
    const table: LduTable = { name: "Table", minX: 0, minZ: 0, maxX: 4000, maxZ: 1075 };
    const brick: LduTable = { name: "brick", minX: 1000, minZ: 0, maxX: 1080, maxZ: 40 };
    const plan = carriedIn([table], {
      label: "my-run.ldr",
      start: studPose(50n, 50n, EAST),
      track: [STRAIGHT],
      body: brick,
      footing: brick,
    });
    expect(outlineRows(plan)).toEqual([
      "trackOffTable: Track carried by my-run.ldr at stud 0, 0 overhangs the tables: part of its outline is more than 0 mm past the edge of every table.",
    ]);
  });

  it("a diagonal straight the model carries over the inside corner of an L stands on the tables, though the model's box reaches into the notch", () => {
    const lower: LduTable = { name: "A", minX: 0, minZ: 0, maxX: 2000, maxZ: 1000 };
    const upper: LduTable = { name: "B", minX: 0, minZ: 1000, maxX: 1000, maxZ: 2000 };
    const plan = carriedIn([lower, upper], {
      label: "my-run.ldr",
      start: studPose(39n, 51n, SOUTH_EAST),
      track: [STRAIGHT],
    });
    const [straight] = plan.outlines;
    expect([(straight?.maxX ?? 0) > 1000, (straight?.maxZ ?? 0) > 1000]).toEqual([true, true]);
    expect(outlineRows(plan)).toEqual([carriedAcross(NO_END_FACES_ACROSS)]);
  });
});

function runFrameRows(
  table: ReadonlyArray<LduTable>,
  start: Pose16,
  shift: RunFrameRun["shift"],
): ReadonlyArray<string> {
  return outlineRows(
    carriedIn(table, {
      label: "my-turned-run.ldr",
      start,
      track: [],
      runFrame: { start, track: [STRAIGHT, STRAIGHT], shift },
    }),
  );
}

function shiftAlongX(minX: number, maxX: number): RunFrameRun["shift"] {
  return { minX, minZ: -RESIDUAL_LDU, maxX, maxZ: RESIDUAL_LDU };
}

const RESIDUAL_LDU = 0.0005;
const STRADDLING = shiftAlongX(-RESIDUAL_LDU, RESIDUAL_LDU);
const SHORT_OF_IT = shiftAlongX(-2 * RESIDUAL_LDU, -RESIDUAL_LDU / 4);
const PAST_IT = shiftAlongX(RESIDUAL_LDU / 4, 2 * RESIDUAL_LDU);
const CARRIED_RUN = "Track carried by my-turned-run.ldr at stud 0, 0";

describe("a model's own track in a run frame, judged over every translation its identification allows", () => {
  it("a run whose joint could lie on the seam is undecided; one whose joint is certainly short of it or past it stands across it, with no move, since a run frame has no exact position", () => {
    const start = onTheSeam([STRAIGHT, STRAIGHT]);
    expect([
      runFrameRows(ABUTTING, start, STRADDLING),
      runFrameRows(ABUTTING, start, SHORT_OF_IT),
      runFrameRows(ABUTTING, start, PAST_IT),
    ]).toEqual([
      [
        `trackSeam: ${CARRIED_RUN} is within its run frame's identification residual of the seam between tables "A" and "B"; whether it crosses can't be decided.`,
      ],
      [across(CARRIED_RUN, "No move · run frame has no exact position.")],
      [across(CARRIED_RUN, "No move · run frame has no exact position.")],
    ]);
  });

  it("a run wholly on one table, or spanning the seam with its body, is decided whatever translation the box allows", () => {
    expect([
      runFrameRows(ABUTTING, studPose(SEAM_STUDS - 64n, 50n, EAST), STRADDLING),
      runFrameRows(ABUTTING, studPose(SEAM_STUDS - 24n, 50n, EAST), STRADDLING),
    ]).toEqual([[], [across(CARRIED_RUN, "No move · run frame has no exact position.")]]);
  });

  it("a run whose end could sit on the table's outer edge is undecided; a stud inside it stands on the table and a stud out it overhangs", () => {
    expect([
      runFrameRows([EDGE_TABLE], studPose(EDGE_STUDS - 33n, 50n, EAST), STRADDLING),
      runFrameRows([EDGE_TABLE], studPose(EDGE_STUDS - 32n, 50n, EAST), STRADDLING),
      runFrameRows([EDGE_TABLE], studPose(EDGE_STUDS - 31n, 50n, EAST), STRADDLING),
    ]).toEqual([
      [],
      [
        `trackOffTable: ${CARRIED_RUN} is within its run frame's identification residual of a table edge; whether it overhangs can't be decided.`,
      ],
      [
        `trackOffTable: ${CARRIED_RUN} overhangs the tables: part of its outline is more than 0 mm past the edge of every table.`,
      ],
    ]);
  });

  it("a seam move for the model's exact track keeps each run-frame piece that stands on the tables on them, as it keeps each exact piece, though another piece of that run already overhangs", () => {
    const tables = [WEST_TABLE, { ...EAST_TABLE, maxX: SEAM_LDU + 400 }];
    const model = {
      label: "my-run.ldr",
      start: studPose(SEAM_STUDS - 24n, 50n, EAST),
      track: [STRAIGHT, STRAIGHT],
    };
    const overTheWestEdge = { start: studPose(-12n, 20n, EAST), track: [STRAIGHT, STRAIGHT] };
    const rows = [
      "trackOffTable: Track carried by my-run.ldr at stud 0, 0 overhangs the tables: part of its outline is more than 0 mm past the edge of every table.",
      carriedAcross('Move 8 studs toward "B".'),
    ];
    expect([
      outlineRows(carriedIn(tables, { ...model, beside: overTheWestEdge })),
      outlineRows(
        carriedIn(tables, { ...model, runFrame: { ...overTheWestEdge, shift: STRADDLING } }),
      ),
    ]).toEqual([rows, rows]);
  });

  it("the model's exact track across a seam is offered its own moves though a run-frame run of the model crosses the same seam: the run is left to its own clause, as a piece over a table edge now is", () => {
    const model = {
      label: "my-run.ldr",
      start: studPose(SEAM_STUDS - 24n, 50n, EAST),
      track: [STRAIGHT, STRAIGHT],
    };
    const acrossTheSeam = { start: studPose(SEAM_STUDS - 6n, 20n, EAST), track: [STRAIGHT] };
    expect([
      outlineRows(carriedIn(ABUTTING, model)),
      outlineRows(
        carriedIn(ABUTTING, { ...model, runFrame: { ...acrossTheSeam, shift: STRADDLING } }),
      ),
    ]).toEqual([[carriedAcross(EIGHT_EITHER_WAY)], [carriedAcross(EIGHT_EITHER_WAY)]]);
  });

  it("a run-frame straight whose west end could sit on the table's west edge, joiner tabs past it, but which certainly overhangs the east edge, overhangs", () => {
    const narrow: LduTable = { name: "Table", minX: 0, minZ: 0, maxX: 200, maxZ: 2000 };
    const start = studPose(0n, 50n, EAST);
    expect(
      outlineRows(
        carriedIn([narrow], {
          label: "my-turned-run.ldr",
          start,
          track: [],
          runFrame: { start, track: [STRAIGHT], shift: STRADDLING },
        }),
      ),
    ).toEqual([
      `trackOffTable: ${CARRIED_RUN} overhangs the tables: part of its outline is more than 0 mm past the edge of every table.`,
    ]);
  });
});
