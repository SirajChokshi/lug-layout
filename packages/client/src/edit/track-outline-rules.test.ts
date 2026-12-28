import { trackKernelFor } from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartBundle,
} from "@brr/catalog";
import {
  NO_MEETINGS,
  coverageContext,
  outlinePlanFindings,
  PlanDelta,
  PLAN_MEETS_TABLE,
  PLAN_PIECE_FLOATS,
  RUN_SELECTED,
  WORLD_TRACK_FRAME,
  emptyFacts,
  type LayoutKernel,
  type PlanIssue,
  type TrackFrame,
  type TrackOutline,
} from "@brr/domain";
import { chunkKey, mmFromLdu, pose16, zeta16, type Pose16 } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { writeTrackChange, writeViewUpdate, type PlanModelSource } from "../plan/plan-producer.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { TrackDrawing } from "./track-drawing.ts";
import {
  layoutKernelForTests,
  sessionKernel,
  sessionOf,
  trackSessionKernel,
} from "../layout/layout-module.test-support.ts";

const useTestEngine = await preloadedLayoutEngine();

const kernel = await layoutKernelForTests();
const onKernel = await trackKernelFor();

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
  useTestEngine(container);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
});

function studPose(x: bigint, z: bigint, heading: number): Pose16 {
  return pose16(zeta16([x, 0n, 0n, 0n, z, 0n, 0n, 0n]), heading);
}

function planOf(tables: ReadonlyArray<LduTable>, overhangMm: number): Omit<LaidPlan, "drawing"> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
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
  const engine = sessionKernel(sessionOf(container));
  return { plans, planId, engine };
}

interface LaidPlan {
  readonly engine: LayoutKernel;
  readonly plans: IPlanService;
  readonly planId: string;
  readonly drawing: TrackDrawing;
}

function piecesLaidIn(
  tables: ReadonlyArray<LduTable>,
  pieces: ReadonlyArray<readonly [string, Pose16]>,
  overhangMm = 0,
  frame = WORLD_TRACK_FRAME,
): LaidPlan {
  const { plans, planId, engine } = planOf(tables, overhangMm);
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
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
      color: null,
      frame,
    })),
  };
  drawing.applyTrack(change);
  const delta = new PlanDelta();
  writeTrackChange(delta, drawing, change);
  plans.apply(delta);
  return { plans, planId, drawing, engine };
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
const NO_END_FACES_ACROSS =
  "No move puts a joint on the seam: none of its ends faces straight across it.";
const REDRAW_ON_SEAM = " Redraw the curve so a joint sits on the seam.";
const ONE_TOP = "If these tables are one fixed top, mark them as one top under Tables.";

function acrossTables(label: string, tables: string, move: string): string {
  return `trackSeam: ${label} stands across the seam between tables ${tables}; a seam must fall between placements. ${move} ${ONE_TOP}`;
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

  it("a 9V switch whose straight end sits on the seam is across it, because its diverging leg reaches onto the next table; with its single end there it isn't", () => {
    const straightEnd = laidIn(ABUTTING, studPose(SEAM_STUDS - 32n, 50n, EAST), [RIGHT_SWITCH]);
    const singleEnd = laidIn(ABUTTING, studPose(SEAM_STUDS, 50n, EAST), [RIGHT_SWITCH]);
    expect([outlineRows(straightEnd).length, outlineRows(singleEnd).length]).toEqual([1, 0]);
  });

  it("a 9V curve whose end sits on the seam but faces along it is across it, and its row says to redraw the curve so a joint sits on the seam, unless the seam is off the stud grid", () => {
    const plan = laidIn(ABUTTING, studPose(SEAM_STUDS, 20n, NORTH), [CURVE]);
    const offGrid = laidIn(
      [
        { ...WEST_TABLE, maxX: SEAM_LDU + 10 },
        { ...EAST_TABLE, minX: SEAM_LDU + 10 },
      ],
      studPose(SEAM_STUDS, 20n, NORTH),
      [CURVE],
    );
    expect([outlineRows(plan), outlineRows(offGrid)]).toEqual([
      [across("Train Track 9V Curved #1", `${NO_END_FACES_ACROSS}${REDRAW_ON_SEAM}`)],
      [across("Train Track 9V Curved #1", NO_END_FACES_ACROSS)],
    ]);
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

const TABLE_OF_SEVEN_STRAIGHTS_LDU = 7 * 320;

function checksAcrossTables(tableCount: number): {
  readonly seams: number;
  readonly checks: number;
} {
  const tables = Array.from({ length: tableCount }, (_, i) => ({
    name: `T${i + 1}`,
    minX: i * TABLE_OF_SEVEN_STRAIGHTS_LDU,
    minZ: 0,
    maxX: (i + 1) * TABLE_OF_SEVEN_STRAIGHTS_LDU,
    maxZ: 2000,
  }));
  const run = Array.from({ length: tableCount * 7 - 1 }, () => STRAIGHT);
  const plan = laidIn(tables, studPose(3n, 50n, EAST), run);
  const asked = vi.spyOn(plan.engine, "trackPlanStaged");
  const seams = outlineRows(plan).length;
  const checks = asked.mock.calls.length;
  asked.mockRestore();
  return { seams, checks };
}

describe("how far track across a seam must move to put a joint on it, from its ends' exact poses", () => {
  it("a run of 9V straights whose joints fall 3 studs past the seam: 3 studs toward A or 13 toward B, and laid either distance over it is clear", () => {
    expect([
      straightsFrom(SEAM_STUDS - 29n),
      straightsFrom(SEAM_STUDS - 32n),
      straightsFrom(SEAM_STUDS - 16n),
    ]).toEqual([
      [
        across(
          "Train Track 9V Straight #2",
          'Move the whole run 3 studs toward "A" or 13 toward "B".',
        ),
      ],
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
      [
        across(
          "Train Track 9V Straight #6",
          'Move the whole run 6 studs toward "B" or 10 toward "A".',
        ),
      ],
      [
        across(
          "Train Track 9V Straight #6",
          "No move of whole studs puts a joint on the seam: its ends across it are off the stud grid.",
        ),
      ],
    ]);
  });

  it("one run across two seams 150 studs apart, or across one with a joint already on the other: no single move puts its 16-stud joints on both, so no row offers a move", () => {
    const apart =
      "No single move puts joints on both seams: they're 150 studs apart, and its joints are every 16.";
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
          'Move the whole run 3 studs toward "B" or 13 toward "A".',
        ),
        acrossTables(
          "Train Track 9V Straight #11",
          '"B" and "C"',
          'Move the whole run 3 studs toward "C" or 13 toward "B".',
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
      [across("Train Track 9V Straight #1", 'Move the whole run 8 studs toward "A".')],
    ]);
  });

  it("two runs side by side across one seam: each row's move is for its own run until both are selected, then one move is for the selected track", () => {
    const plan = piecesLaidIn(ABUTTING, [
      [STRAIGHT, studPose(SEAM_STUDS - 8n, 30n, EAST)],
      [STRAIGHT, studPose(SEAM_STUDS - 3n, 70n, EAST)],
    ]);
    const apart = outlineRows(plan);
    const selected = new PlanDelta();
    selected.writeTrackRuns(2).set([0, 0]);
    selected.trackRunScopes.set([RUN_SELECTED, RUN_SELECTED]);
    plan.plans.apply(selected);
    expect([apart, outlineRows(plan)]).toEqual([
      [
        across("Train Track 9V Straight #1", EIGHT_EITHER_WAY),
        across("Train Track 9V Straight #2", 'Move 3 studs toward "B" or 13 toward "A".'),
      ],
      [
        across(
          "Train Track 9V Straight #1",
          'Move the selected track 8 studs toward "B" or 13 toward "A".',
        ),
        across(
          "Train Track 9V Straight #2",
          'Move the selected track 8 studs toward "B" or 13 toward "A".',
        ),
      ],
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
      [across("Train Track 9V Straight #2", 'Move the whole run 3 studs toward "A".')],
      [
        across(
          "Train Track 9V Straight #2",
          "No move that lands a joint on the seam keeps track on the tables.",
        ),
      ],
    ]);
  });

  it("a run four times as long, across four times the tables, takes about four times the outline checks, not sixteen", () => {
    const short = checksAcrossTables(2);
    const long = checksAcrossTables(8);
    expect([short.seams, long.seams]).toEqual([1, 7]);
    expect(long.checks).toBeLessThan(short.checks * 6);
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
      across(
        "Train Track 9V Straight #1",
        "No move of whole studs puts a joint on the seam: the seam is off the stud grid.",
      ),
    ]);
  });
});

function offTable(limitMm: number, label = "Train Track 9V Straight #1"): string {
  return `trackOffTable: ${label} overhangs the tables: part of its outline is more than ${limitMm} mm past the edge of every table.`;
}

const EDGE_TABLE: LduTable = { name: "Table", minX: 0, minZ: 0, maxX: 4000, maxZ: 2000 };
const EDGE_STUDS = BigInt(EDGE_TABLE.maxX / 20);

function straightsNudged(xLdu: number): ReadonlyArray<string> {
  const table = { ...EDGE_TABLE, maxX: EDGE_TABLE.maxX + RUN_OFF_THE_GRID.xLdu };
  const track = chainedPoses(bundle, studPose(EDGE_STUDS - 32n, 50n, EAST), [STRAIGHT, STRAIGHT]);
  return outlineRows(piecesLaidIn([table], track, 0, { ...RUN_OFF_THE_GRID, xLdu }));
}

describe("two straights of a run off the stud grid", () => {
  it("fit a table whose edge they end on exactly, and overhang it a sixteenth of an LDU further", () => {
    expect(straightsNudged(RUN_OFF_THE_GRID.xLdu)).toEqual([]);
    expect(straightsNudged(RUN_OFF_THE_GRID.xLdu + 1 / 16)).toEqual([
      expect.stringMatching(/^trackOffTable: Train Track 9V Straight #2 overhangs the tables/),
    ]);
  });
});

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

interface UserModel extends UserRun {
  readonly label: string;
  readonly beside?: UserRun;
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
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const outlines = [model, ...(model.beside ? [model.beside] : [])].flatMap((run) =>
    chainedPoses(bundle, run.start, run.track).map(([partId, pose]) =>
      drawing.outlineAt(bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId)), pose),
    ),
  );
  const { body, footing } = model;
  const rects = [...outlines, ...(body ? [body] : [])];
  const source: PlanModelSource = {
    id: 1,
    order: 1,
    handle: { chunkKey: chunkKey(0, 0), slot: 0, x: 0, z: 0, name: null },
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

function carriedAcross(move: string, left = 75.5, back = 46): string {
  return across(
    `Track carried by my-run.ldr (on A, ${left} studs from the left and ${back} studs from the back)`,
    move,
  );
}

function onTheSeam(track: ReadonlyArray<string>): Pose16 {
  return studPose(SEAM_STUDS - 16n * BigInt(track.length), 50n, EAST);
}

function wallAt(minX: number): LduTable {
  return { name: "wall", minX, minZ: 980, maxX: minX + 20, maxZ: 1000 };
}

function trackSeamRowsOfModuleMoved(studs: number): ReadonlyArray<string> {
  const maxX = SEAM_LDU + (10 + studs) * 20;
  const module: LduTable = { name: "module", minX: maxX - 680, minZ: 900, maxX, maxZ: 1100 };
  const start = studPose(SEAM_STUDS - 24n + BigInt(studs), 50n, EAST);
  const model = { label: "my-run.ldr", start, track: [STRAIGHT, STRAIGHT] };
  const plan = carriedIn(ABUTTING, { ...model, body: module, footing: module }, 16);
  return outlineRows(plan).filter((row) => row.startsWith("trackSeam"));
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

const RUN_OFF_THE_GRID: TrackFrame = { id: 7, xLdu: 3.25, zLdu: -7.5 };

describe("the moved laid track's footprint", () => {
  it.each([
    ["on the stud grid", WORLD_TRACK_FRAME],
    ["off the stud grid", RUN_OFF_THE_GRID],
  ])(
    "is staged for the plan check exactly as the plan rows measure each piece %s, on every heading",
    (_where, frame) => {
      const catalog = bundle.trackCatalog.pieces.map((piece) => piece.part);
      const laid: Array<readonly [string, Pose16]> = [];
      for (const id of catalog) {
        for (let heading = 0; heading < 16; heading++) {
          laid.push([id, studPose(BigInt(20 + laid.length * 3), BigInt(30 + heading), heading)]);
        }
      }
      const plan = piecesLaidIn(ABUTTING, laid, 0, frame);
      const poses = laid.map(([, pose]) => pose);
      const catalogs = laid.map(([id]) =>
        bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, id)),
      );
      const planKernel = trackSessionKernel(onKernel[1]);
      const run = planKernel.trackPlanRun.bind(planKernel);
      const staged: number[][] = [];
      planKernel.trackPlanRun = () => {
        for (let index = 0; index < laid.length; index++) {
          const at = planKernel.trackPlanPieceFloat + index * PLAN_PIECE_FLOATS;
          staged.push(Array.from(planKernel.trackPlanFloats.subarray(at, at + PLAN_PIECE_FLOATS)));
        }
        return run();
      };
      try {
        plan.drawing.movedPlanFindings(
          laid.length,
          {
            catalogIndex: (index) => catalogs[index] ?? 0,
            pose: (index) => poses[index] ?? studPose(0n, 0n, EAST),
            offset: () => frame,
          },
          plan.plans.tableRegions(),
        );
      } finally {
        planKernel.trackPlanRun = run;
      }
      const rows = laid.map((_, index) => {
        const { box } = plan.drawing.footprintAt(index);
        return [box.minX, box.minZ, box.maxX, box.maxZ, frame.xLdu, frame.zLdu];
      });
      expect(staged).toEqual(rows);
    },
  );
});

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
      [carriedAcross('Move 24 studs toward "A" or 28 toward "B".', 71.5)],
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

  it("a move that would stand the model's own footing across the seam is dropped, though its track would be clear", () => {
    const wall = wallAt(SEAM_LDU + 150);
    const plan = carriedIn(ABUTTING, {
      label: "my-run.ldr",
      start: studPose(SEAM_STUDS - 24n, 50n, EAST),
      track: [STRAIGHT, STRAIGHT],
      body: wall,
      footing: wall,
    });
    expect(outlineRows(plan)).toEqual([carriedAcross('Move 8 studs toward "B".')]);
  });

  it("a move that leaves the model's own footing past the seam by no more than the plan's allowed overhang is offered, and lands its track clear of it", () => {
    expect([0, -8, 24].map(trackSeamRowsOfModuleMoved)).toEqual([
      [carriedAcross('Move 8 studs toward "A" or 24 toward "B".', 75.5, 45)],
      [],
      [],
    ]);
  });

  it("a wall standing past the run's end, in the cell its joiner reaches into, is judged by its own footing", () => {
    const run = { label: "my-run.ldr", start: onTheSeam([STRAIGHT]), track: [STRAIGHT] };
    const astride = wallAt(SEAM_LDU - 10);
    const beyond = wallAt(SEAM_LDU);
    const besideTheJoiner = carriedIn(ABUTTING, { ...run, body: beyond, footing: beyond });
    const [straight] = besideTheJoiner.outlines;
    expect(
      straight &&
        (outlinePlanFindings(
          straight,
          coverageContext([beyond], 0, { kernel }),
          new Float64Array(0),
        ) &
          PLAN_MEETS_TABLE) !==
          0,
    ).toBe(true);
    expect([
      outlineRows(carriedIn(ABUTTING, { ...run, body: astride, footing: astride })),
      outlineRows(besideTheJoiner),
    ]).toEqual([
      [
        `seam: my-run.ldr (on A, 83.5 studs from the left and 46 studs from the back) stands across the seam ${ACROSS_THE_SEAM} Move it 1 stud toward "A" or 1 stud toward "B". ${ONE_TOP}`,
      ],
      [],
    ]);
  });

  it("a user's run of two 9V straights, like my-9v-run.ldr, whose end sits on the table's outer edge stands on it; a stud further out it overhangs", () => {
    expect([userRunFrom(EDGE_STUDS - 32n), userRunFrom(EDGE_STUDS - 31n)]).toEqual([
      [],
      [
        "trackOffTable: Track carried by my-9v-run.ldr (on Table, 168.5 studs from the left and 46 studs from the back) overhangs the tables: part of its outline is more than 0 mm past the edge of every table.",
      ],
    ]);
  });

  it("a user's run lying wholly past the table's edge, one straight inside the allowed overhang and one beyond it, is entirely off the tables", () => {
    const plan = carriedIn(
      [EDGE_TABLE],
      {
        label: "my-9v-run.ldr",
        start: studPose(EDGE_STUDS + 30n, 50n, EAST),
        track: [STRAIGHT, STRAIGHT],
      },
      400,
    );
    const [inBand, beyond] = plan.outlines;
    expect([
      (inBand?.minX ?? 0) > EDGE_TABLE.maxX,
      (inBand?.maxX ?? 0) < EDGE_TABLE.maxX + 1000,
      (beyond?.maxX ?? 0) > EDGE_TABLE.maxX + 1000,
    ]).toEqual([true, true, true]);
    expect(outlineRows(plan)).toEqual([
      "trackOffTable: Track carried by my-9v-run.ldr (outside Table, 29.5 studs past the right edge and 46 studs from the back) overhangs the tables: part of its outline is more than 400 mm past the edge of every table. It is entirely off the tables.",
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
      "trackOffTable: Track carried by my-run.ldr (on Table, 49.5 studs from the left and 0 studs from the back) overhangs the tables: part of its outline is more than 0 mm past the edge of every table.",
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
    expect(outlineRows(plan)).toEqual([carriedAcross(NO_END_FACES_ACROSS, 36.1, 36.8)]);
  });
});
