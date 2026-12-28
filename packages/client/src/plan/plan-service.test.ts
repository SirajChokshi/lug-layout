import {
  SCENE_BACKEND,
  type BufferMemory,
  type ISceneBackend,
  type PlanOverlay,
  type RebaseEvent,
  type WorldBox,
} from "@brr/render";
import { lduFromMm } from "@brr/math";
import type { RealSetMatch } from "@brr/schema/bundle";
import { settleOutcome } from "@brr/schema/outcome";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  emptyFacts,
  FACT_FLAGS,
  FACT_NEVER_PRODUCED,
  FACT_SET_DRAWN_NEVER_PRODUCED,
  FLAG_ROAD_PART_SKIPPED,
  FLAG_UNMEASURED,
  LABEL_AT,
  NO_MEETINGS,
  PlanDelta,
  RealElementStandIns,
  TRACK_OPEN_END,
  TRACK_REVERSING,
  type PlanChange,
  type PieceBox,
  type PlacementKey,
  type PlanShape,
  type RealElements,
} from "@brr/domain";
import { mainThreadModules } from "../client.module.ts";
import { serveRunFramesInTests } from "../edit/run-frame-judge.test-support.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import {
  writeFullRebuild,
  writeModelUpdates,
  writeViewUpdate,
  type PlanModelSource,
} from "./plan-producer.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { outcomeText } from "../outcomes/outcome-text.ts";
import { planEditOutcome } from "../outcomes/plan-outcome.ts";
import { notMadeReach, planCoverage } from "./plan-coverage.ts";
import { buildableAsPlanned } from "./plan-verdict.ts";
import { planRecord } from "./plan-document.ts";
import { PlanService, type IPlanService } from "./plan-service.ts";
import { describeRealElements, elementCounts } from "./real-elements-text.ts";

class IssueBoxBackend implements ISceneBackend {
  issueBoxes: ReadonlyArray<WorldBox> = [];
  overlays: ReadonlyArray<PlanOverlay> = [];
  async init(): Promise<never> {
    throw new Error("not used");
  }
  setPalette(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  placeFitGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setPlanOverlays(overlays: ReadonlyArray<PlanOverlay>): void {
    this.overlays = overlays;
  }
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.issueBoxes = boxes;
  }
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  rayThrough(): void {}
  rayThroughNdc(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(): void {}
}

const useTestEngine = await preloadedLayoutEngine();

function planService() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  const backend = new IssueBoxBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  return { plans: container.get(PLAN_SERVICE), backend };
}

function unreadableBox(): WorldBox {
  return Object.defineProperty(
    { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 },
    "minX",
    {
      get(): number {
        throw new Error("box is gone");
      },
    },
  );
}

function baseplateWithBox(box: WorldBox): PlanModelSource {
  return {
    id: 1,
    order: 1,
    handle: { chunkKey: 5, slot: 2, x: 0, z: 0, name: null },
    placeable: { id: "ldraw:3811", label: "3811" },
    box,
    shape: null,
    carried: null,
    facts: emptyFacts(),
    meetings: NO_MEETINGS,
  };
}

const HUT_SHAPE: PlanShape = {
  footing: Float64Array.of(-40, -20, 40, 20),
  occupancy: Float64Array.of(-60, -40, 60, 40),
};
const ON_TYRES_SHAPE: PlanShape = { ...HUT_SHAPE, footing: new Float64Array(0) };

function standingAt(slot: number, x: number, shape: PlanShape): PlanModelSource {
  return {
    ...baseplateWithBox({ minX: x - 60, minY: 0, minZ: 280, maxX: x + 60, maxY: 96, maxZ: 360 }),
    id: slot,
    order: slot,
    handle: { chunkKey: 5, slot, x, z: 320, name: null },
    shape,
  };
}

const slotOf = ({ slot }: PlacementKey): number => slot;

it("counts a user's truck on its tyres, which seats on no stud, as standing where its box is: on the one table under it, and on neither alone once the box crosses the seam its footing would keep clear of", () => {
  const { plans } = planService();
  const { planId, tableId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 1280 });
  const { tableId: other } = plans.drawTable({ minX: 1280, minZ: 0, maxX: 2560, maxZ: 1280 });
  const delta = new PlanDelta();
  const models = [
    standingAt(1, 320, HUT_SHAPE),
    standingAt(2, 640, ON_TYRES_SHAPE),
    standingAt(3, 1230, HUT_SHAPE),
    standingAt(4, 1230, ON_TYRES_SHAPE),
    standingAt(5, 1920, ON_TYRES_SHAPE),
  ];
  writeFullRebuild(delta, models, null);
  plans.apply(delta);

  expect([tableId, other].map((id) => plans.standingOnlyOn(planId, id)?.map(slotOf))).toEqual([
    [1, 2, 3],
    [5],
  ]);
});

it("counts a user's hut that passes a seam by no more than the plan's allowed overhang as standing on the table it's mostly on, one that passes it further as standing on both, and a lamp post right beside the seam as standing where it is", () => {
  const { plans } = planService();
  const { planId, tableId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 1280 });
  const { tableId: other } = plans.drawTable({ minX: 1280, minZ: 0, maxX: 2560, maxZ: 1280 });
  const lampPost: PlanShape = { ...HUT_SHAPE, footing: Float64Array.of(-10, -10, 10, 10) };
  const delta = new PlanDelta();
  const models = [
    standingAt(1, 1260, HUT_SHAPE),
    standingAt(2, 1270, HUT_SHAPE),
    standingAt(3, 1290, lampPost),
  ];
  writeFullRebuild(delta, models, null);
  plans.apply(delta);
  const standing = () =>
    [tableId, other].map((id) => plans.standingOnlyOn(planId, id)?.map(slotOf) ?? null);
  const noOverhang = standing();
  plans.updatePlan(planId, { maxOverhangMm: 10 });

  expect({ noOverhang, tenMm: standing() }).toEqual({
    noOverhang: [[], [3]],
    tenMm: [[1], [3]],
  });
});

it("knows what stands on a table before its models' part numbers are read, and says it can't tell only while a model on that very table hasn't loaded", () => {
  const { plans } = planService();
  const { planId, tableId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 1280 });
  const { tableId: other } = plans.drawTable({ minX: 1280, minZ: 0, maxX: 2560, maxZ: 1280 });
  const facts = emptyFacts();
  facts[FACT_FLAGS] = FLAG_UNMEASURED;
  const delta = new PlanDelta();
  const models = [standingAt(1, 320, HUT_SHAPE), standingAt(2, 1920, HUT_SHAPE)];
  writeFullRebuild(
    delta,
    models.map((model) => ({ ...model, facts })),
    null,
  );
  plans.apply(delta);
  const standing = () =>
    [tableId, other].map((id) => plans.standingOnlyOn(planId, id)?.map(slotOf) ?? null);
  const unread = standing();
  plans.setUnloaded([{ x: 640, z: 640, label: "my-hut.ldr" }]);

  expect(plans.unmeasuredCount(planId)).toBe(2);
  expect({ unread, unloaded: standing() }).toEqual({ unread: [[1], [2]], unloaded: [null, [2]] });
});

it("commits an unchecked plan, tables kept, when a placement box cannot be read", () => {
  const { plans, backend } = planService();
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 800, z: 800, width: 2400, depth: 1200 },
    heightMm: 750,
  });
  const unreadable = unreadableBox();
  const delta = new PlanDelta();
  writeFullRebuild(delta, [baseplateWithBox(unreadable)], null);
  plans.apply(delta);
  const placement = {
    key: { chunkKey: 5, slot: 2 },
    ref: "ldraw:3811",
    label: "3811 (outside Table 1, 100 studs past the left edge and 100 studs past the back edge)",
    box: unreadable,
  };

  const dump = plans.materialize();
  expect(dump.placements).toEqual([placement]);
  expect(plans.regionView(planId).tables.map((t) => t.studs.studsWide)).toEqual([300]);
  expect(dump.checks[0]?.issues.map((i) => [i.rule, i.message])).toEqual([
    ["unchecked", 'Plan "Room" could not be checked: Error: box is gone'],
  ]);
  expect(backend.issueBoxes).toEqual([]);
});

function carrier(id: number, x: number, minY: number) {
  return {
    id,
    order: id,
    handle: { chunkKey: 5, slot: id, x, z: 320, name: null },
    placeable: { id: "my-run.ldr", label: "my-run.ldr" },
    box: { minX: x - 160, minY, minZ: 160, maxX: x + 160, maxY: minY + 24, maxZ: 480 },
    shape: null,
    carried: { outlines: [], bodyBox: null },
    facts: emptyFacts(),
    meetings: NO_MEETINGS,
  };
}

it("counts raised track by the pieces the drawing reports raised, whatever the carrying model's box, and holds headroom at not checked there until a train has been measured", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 0, z: 0, width: 2400, depth: 1200 },
    heightMm: 750,
  });
  const delta = new PlanDelta();
  const headroom = () =>
    planCoverage(plans, planId).rules.find((rule) => rule.rule === "clearance");
  const flatOnTheTable = carrier(1, 320, 0);
  const floating = carrier(2, 960, 24);
  const viaductOnTheTable = carrier(3, 1600, 0);
  writeFullRebuild(delta, [flatOnTheTable, floating, viaductOnTheTable], null);
  plans.apply(delta);

  const nothingReported = headroom();
  plans.setRaisedTrack(new Map(), new Map([[viaductOnTheTable.id, 3]]));
  const viaductReported = headroom();
  plans.setLowClearance(new Map(), new Map(), "Burlington Northern Santa Fe Locomotive");
  const measured = headroom();

  expect({
    nothingReported: nothingReported?.coverage,
    viaductReported: viaductReported?.coverage,
    measured: measured?.coverage,
  }).toEqual({
    nothingReported: { kind: "nothingToCheck" },
    viaductReported: {
      kind: "notChecked",
      notChecked: { count: 3, text: "3 raised track pieces" },
      why: "until the catalog's trains and the space under raised track are measured",
    },
    measured: { kind: "ok", checked: { count: 3, text: "3 raised track pieces" } },
  });
});

const MODULE_LDU = 640;

function myModule(id: number, minX: number, flags = 0): PlanModelSource {
  const facts = emptyFacts();
  facts[FACT_FLAGS] = flags;
  const square = Float64Array.of(0, 0, MODULE_LDU, MODULE_LDU);
  return {
    id,
    order: id,
    handle: { chunkKey: 1, slot: id, x: minX, z: 0, name: null },
    placeable: { id: "my-module.ldr", label: "my-module.ldr" },
    box: { minX, minY: -24, minZ: 0, maxX: minX + MODULE_LDU, maxY: 0, maxZ: MODULE_LDU },
    shape: { footing: square, occupancy: square },
    carried: null,
    facts,
    meetings: NO_MEETINGS,
  };
}

function onATable(
  models: ReadonlyArray<PlanModelSource>,
  prepare: (plans: IPlanService) => void = () => {},
) {
  const { plans } = planService();
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 3 * MODULE_LDU, maxZ: MODULE_LDU });
  const delta = new PlanDelta();
  writeFullRebuild(delta, models, null);
  plans.apply(delta);
  prepare(plans);
  return {
    buildable: buildableAsPlanned(plans, planId),
    notMade: planCoverage(plans, planId)
      .notMade.filter((row) => notMadeReach(row) === "applies")
      .map((row) => row.id),
  };
}

it("updates every plan's Real set list when a model without issues is added, moved and deleted", () => {
  const { plans } = planService();
  const planIds = [4000, 4000].map((width, i) => {
    const planId = plans.createPlan({
      name: `Room ${i + 1}`,
      roomWidthMm: 4000,
      roomDepthMm: 3000,
      originChunkX: 0,
      originChunkZ: 0,
    });
    plans.addTable(planId, {
      name: "Table",
      rect: { x: 0, z: 0, width, depth: 1000 },
      heightMm: 750,
    });
    return planId;
  });
  const match: RealSetMatch = {
    set: "custom",
    inventory: null,
    verdict: "exact",
    matched: 1,
    missing: [],
    surplus: [],
    unmapped: [],
  };
  plans.realSetsWith((ref) => (ref === "my-module.ldr" ? match : null));
  const delta = new PlanDelta();
  const initial = myModule(1, 0);
  const moved = myModule(1, 2 * MODULE_LDU);
  const observed: Record<string, unknown> = {};
  const read = (stage: string) => {
    observed[stage] = planIds.map((planId) => ({
      sets: plans.realSets(planId),
      issues: plans.issues(planId),
    }));
  };

  read("before adding");
  writeViewUpdate(delta, { added: [initial], removed: [] });
  plans.apply(delta);
  read("added");

  delta.reset();
  writeModelUpdates(delta, [moved], 1);
  plans.apply(delta);
  read("moved");

  writeViewUpdate(delta, { added: [], removed: [moved] });
  plans.apply(delta);
  read("deleted");

  const empty = { sets: [], issues: [] };
  const atStart = {
    sets: [
      {
        key: { chunkKey: 1, slot: 1 },
        label: "my-module.ldr (on Table, 0 studs from the left and 0 studs from the back)",
        realSet: match,
      },
    ],
    issues: [],
  };
  const afterMove = {
    sets: [
      {
        key: { chunkKey: 1, slot: 1 },
        label: "my-module.ldr (on Table, 64 studs from the left and 0 studs from the back)",
        realSet: match,
      },
    ],
    issues: [],
  };
  expect(observed).toEqual({
    "before adding": [empty, empty],
    added: [atStart, atStart],
    moved: [afterMove, afterMove],
    deleted: [empty, empty],
  });
});

const NO_TRACK: ReadonlySet<number> = new Set();

function raiseTrack(plans: IPlanService): void {
  plans.setRaisedTrack(new Map(), new Map([[1, 3]]));
}

it("reads a user's modules on a table as buildable as planned with the aisle width and parallel track spacing listed as not checked, and holds it back while any other check that applies to them isn't made", () => {
  const modules = [myModule(1, 0), myModule(2, MODULE_LDU)];
  const checking = { kind: "checking" } as const;

  expect({
    modules: onATable(modules),
    skippedRoad: onATable([myModule(1, 0, FLAG_ROAD_PART_SKIPPED)]),
    raisedWithNoTrain: onATable(modules, raiseTrack),
    raisedUnderAMeasuredTrain: onATable(modules, (plans) => {
      raiseTrack(plans);
      plans.setLowClearance(new Map(), new Map(), "my-train.ldr");
    }),
    trainsBeingChecked: onATable(modules, (plans) => {
      plans.setTrainClearance(new Map(), checking);
      plans.setTrains(1);
    }),
    noTrainsToCheck: onATable(modules, (plans) => plans.setTrainClearance(new Map(), checking)),
    trackOverRoad: onATable(modules, (plans) => plans.setTrackOverRoad(NO_TRACK, new Set([1]))),
    trackOverRoadElsewhere: onATable(modules, (plans) =>
      plans.setTrackOverRoad(NO_TRACK, new Set([3])),
    ),
    ownTrack: onATable([{ ...myModule(1, 0), carried: { outlines: [], bodyBox: null } }]),
  }).toEqual({
    modules: { buildable: true, notMade: ["aisleWidth"] },
    skippedRoad: { buildable: false, notMade: ["skippedRoadParts", "aisleWidth"] },
    raisedWithNoTrain: { buildable: false, notMade: ["headroom", "aisleWidth"] },
    raisedUnderAMeasuredTrain: { buildable: true, notMade: ["aisleWidth"] },
    trainsBeingChecked: { buildable: false, notMade: ["trainsPastModels", "aisleWidth"] },
    noTrainsToCheck: { buildable: true, notMade: ["aisleWidth"] },
    trackOverRoad: { buildable: false, notMade: ["crossingParts", "aisleWidth"] },
    trackOverRoadElsewhere: { buildable: true, notMade: ["aisleWidth"] },
    ownTrack: { buildable: true, notMade: ["aisleWidth", "parallelTrack"] },
  });
});

it("names a plan drawn with no plan active after the lowest plan number not in use, so deleting a plan never leaves two of one name", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  const plans = container.get(PLAN_SERVICE);
  const drawn = [0, 1, 2].map((i) => {
    plans.activatePlan(null);
    return plans.drawTable({ minX: i * 6400, minZ: 0, maxX: i * 6400 + 1280, maxZ: 640 }).planId;
  });
  plans.removePlan(drawn[1] ?? "");
  plans.activatePlan(null);
  plans.drawTable({ minX: 19_200, minZ: 0, maxX: 20_480, maxZ: 640 });

  expect(plans.plans().map((plan) => plan.name)).toEqual(["Plan 1", "Plan 3", "Plan 2"]);
});

it("names a drawn aisle with the lowest number no aisle has, after the first of two is removed", () => {
  const { plans } = planService();
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  const first = plans.drawAisle({ minX: 0, minZ: 640, maxX: 1280, maxZ: 1280 });
  plans.drawAisle({ minX: 0, minZ: 1280, maxX: 1280, maxZ: 1920 });
  plans.removeVenueItem(planId, "aisles", first ?? "");
  plans.drawAisle({ minX: 0, minZ: 1920, maxX: 1280, maxZ: 2560 });

  expect(plans.plans()[0]?.footprint.aisles.map((aisle) => aisle.name)).toEqual([
    "Aisle 2",
    "Aisle 1",
  ]);
});

it("a plan file added to a world keeps its name unless a plan there has it, and then takes a numbered copy of it", () => {
  const { plans } = planService();
  const { planId } = plans.drawTable(tableRectAt(0));
  const first = plans.plans().find((plan) => plan.id === planId);
  if (!first) throw new Error("the plan is gone");
  const hall = { ...planRecord(first), name: "Club hall" };
  plans.updatePlan(planId, { name: "Club hall" });

  for (const record of [hall, hall, { ...hall, name: "Station yard" }]) {
    plans.restore(plans.addition(record).after);
  }

  expect(plans.plans().map((plan) => plan.name)).toEqual([
    "Club hall",
    "Club hall (2)",
    "Club hall (3)",
    "Station yard",
  ]);
});

const ONE_STUD = 20;

interface TrackRow {
  readonly kind: number;
  readonly x: number;
  readonly z: number;
  readonly owner: string;
  readonly box: ReadonlyArray<number>;
  readonly stud: readonly [number, number];
}

function rebuiltWithTrackRow(models: ReadonlyArray<PlanModelSource>, row: TrackRow): PlanDelta {
  const delta = new PlanDelta();
  writeFullRebuild(delta, models, null);
  const rows = delta.writeTrackIssues();
  const issue = rows.add(row.kind, "", "");
  rows.x[issue] = row.x;
  rows.z[issue] = row.z;
  const owner = rows.addOwner(issue, LABEL_AT, row.owner, 0);
  rows.setOwnerBox(owner, Float64Array.from(row.box), 0);
  [rows.ownerLabelA[owner], rows.ownerLabelB[owner]] = row.stud;
  return delta;
}

const MY_MODULE_END = { x: 1280, z: 960.2843137254902 } as const;

function myModuleOpenEnd(end: { readonly x: number; readonly z: number }): TrackRow {
  return {
    kind: TRACK_OPEN_END,
    ...end,
    owner: "my-mils-straight.ldr",
    box: [640, 0, 640, 1280, 56, 1280],
    stud: [48, 48],
  };
}

it("never calls my MILS module's end, marked as continuing, stale while the plan can't be checked, even with the end moved a stud away; keeps it once checked with the end there, and calls it stale once checked with the end moved", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Club room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.markEnd(planId, MY_MODULE_END, "continues");
  const stateAfter = (delta: PlanDelta) => {
    plans.apply(delta);
    return {
      marks: plans.markedEnds(planId),
      rows: plans.issues(planId).map((issue) => [issue.rule, issue.severity]),
    };
  };
  const mark = { ...MY_MODULE_END, kind: "continues" };
  const there = myModuleOpenEnd(MY_MODULE_END);
  const gone = myModuleOpenEnd({ ...MY_MODULE_END, x: MY_MODULE_END.x + ONE_STUD });

  expect({
    uncheckedEndGone: stateAfter(rebuiltWithTrackRow([baseplateWithBox(unreadableBox())], gone)),
    checkedEndThere: stateAfter(rebuiltWithTrackRow([], there)),
    checkedEndGone: stateAfter(rebuiltWithTrackRow([], gone)),
  }).toEqual({
    uncheckedEndGone: { marks: [{ ...mark, stale: false }], rows: [["unchecked", "error"]] },
    checkedEndThere: { marks: [{ ...mark, stale: false }], rows: [] },
    checkedEndGone: { marks: [{ ...mark, stale: true }], rows: [["trackOpenEnd", "error"]] },
  });
});

const MY_BALLOON: PieceBox = [-1240.0482535107421, 0, 640, -439.9517464892578, 56, 1440];

function myBalloonLoop(balloon: PieceBox): TrackRow {
  return {
    kind: TRACK_REVERSING,
    x: -440,
    z: 1040,
    owner: "my-balloon.ldr",
    box: balloon,
    stud: [-62, 52],
  };
}

it("never calls my balloon loop's isolated mark stale while the plan can't be checked, even with the loop moved a stud away; keeps it once checked with the loop there, and calls it stale once checked with the loop moved", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Spare room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: -4,
    originChunkZ: 0,
  });
  plans.markLoopIsolated(planId, [MY_BALLOON], true);
  const moved: PieceBox = [
    MY_BALLOON[0] + ONE_STUD,
    MY_BALLOON[1],
    MY_BALLOON[2],
    MY_BALLOON[3] + ONE_STUD,
    MY_BALLOON[4],
    MY_BALLOON[5],
  ];
  const stateAfter = (delta: PlanDelta) => {
    plans.apply(delta);
    return {
      marks: plans.isolatedLoops(planId),
      rows: plans.issues(planId).map((issue) => [issue.rule, issue.severity]),
    };
  };
  const there = myBalloonLoop(MY_BALLOON);
  const gone = myBalloonLoop(moved);

  expect({
    uncheckedLoopGone: stateAfter(rebuiltWithTrackRow([baseplateWithBox(unreadableBox())], gone)),
    checkedLoopThere: stateAfter(rebuiltWithTrackRow([], there)),
    checkedLoopGone: stateAfter(rebuiltWithTrackRow([], gone)),
  }).toEqual({
    uncheckedLoopGone: {
      marks: [{ pieces: [MY_BALLOON], stale: false }],
      rows: [["unchecked", "error"]],
    },
    checkedLoopThere: {
      marks: [{ pieces: [MY_BALLOON], stale: false }],
      rows: [["trackReversing", "warning"]],
    },
    checkedLoopGone: {
      marks: [{ pieces: [MY_BALLOON], stale: true }],
      rows: [["trackReversing", "error"]],
    },
  });
});

it("gives my balloon loop the same reason outside any plan as inside one, without the isolated mark only a plan can hold", () => {
  const { plans } = planService();
  plans.apply(rebuiltWithTrackRow([], myBalloonLoop(MY_BALLOON)));
  const outside = plans.sandboxIssues().map((issue) => issue.message);
  const planId = plans.createPlan({
    name: "Spare room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: -4,
    originChunkZ: 0,
  });
  const inside = plans.issues(planId).map((issue) => issue.message);
  const [reason = "", mark] = inside[0]?.split(" · ") ?? [];

  expect(inside).toHaveLength(1);
  expect(mark).toBeDefined();
  expect(outside).toEqual([reason]);
});

it("measures a new plan's reach at 750 mm, keeps an opened plan file's own limit, shades the back of a 768 mm table beyond reach of a crew aisle, and adds the reach band once it's shown", () => {
  const { plans, backend } = planService();
  const planId = plans.createPlan({
    name: "Spare room",
    roomWidthMm: 3600,
    roomDepthMm: 4200,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Shelf",
    rect: { x: 0, z: 0, width: 3600, depth: 768 },
    heightMm: 750,
  });
  plans.addVenueItem(planId, "aisles", {
    name: "Crew",
    rect: { x: 0, z: 768, width: 3600, depth: 1200 },
    side: "crew",
  });
  const beyondOnly = backend.overlays[0]?.reach;
  plans.showReach(true);
  const banded = backend.overlays[0]?.reach;
  const opened = plans.addition({
    name: "Club plan",
    originChunkX: 0,
    originChunkZ: 0,
    maxOverhangMm: 0,
    maxReachMm: 700,
    footprint: { roomWidthMm: 1000, roomDepthMm: 1000, tables: [], obstacles: [] },
  });

  expect({
    reach: plans.plans()[0]?.maxReachMm,
    beyondOnly: beyondOnly && [Array.from(beyondOnly.beyond), beyondOnly.within.length],
    banded: banded && [Array.from(banded.beyond), Array.from(banded.within)],
    opened: opened.after.regions.at(-1)?.maxReachMm,
  }).toEqual({
    reach: 750,
    beyondOnly: [[0, 0, 9000, 45], 0],
    banded: [
      [0, 0, 9000, 45],
      [0, 45, 9000, 1920],
    ],
    opened: 700,
  });
});

it("joins two butted tables as one top and parts them again, each one plan edit, and forgets a removed table's joints", () => {
  const { plans } = planService();
  const edits: number[] = [];
  plans.onEdit(() => edits.push(edits.length));
  const planId = plans.createPlan({
    name: "Shelf",
    roomWidthMm: 3000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const x of [0, 768, 1536]) {
    plans.addTable(planId, {
      name: `Table at ${x}`,
      rect: { x, z: 0, width: 768, depth: 768 },
      heightMm: 750,
    });
  }
  const before = edits.length;
  plans.joinTables(planId, 2, 1, true);
  plans.joinTables(planId, 2, 3, true);
  plans.joinTables(planId, 1, 2, true);
  const joined = plans.tableJoints(planId);
  plans.joinTables(planId, 2, 3, false);
  const parted = plans.plans()[0]?.footprint.joinedTables;
  plans.removeTable(planId, plans.plans()[0]?.footprint.tables[0]?.id ?? "");

  expect({
    edits: edits.length - before,
    joined,
    parted,
    afterRemoval: plans.plans()[0]?.footprint.joinedTables,
  }).toEqual({
    edits: 4,
    joined: [
      { low: 1, high: 2, butted: true, oneTop: true },
      { low: 2, high: 3, butted: true, oneTop: true },
    ],
    parted: [[1, 2]],
    afterRemoval: undefined,
  });
});

it("adds each new table the size of the last, beside it in the room and clear of a pillar but not of a power point, and past every table, growing the room, once the room is full", () => {
  const { plans } = planService();
  const hall = plans.createPlan({
    name: "Hall",
    roomWidthMm: 3840,
    roomDepthMm: 1536,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const pillared = plans.createPlan({
    name: "Pillared",
    roomWidthMm: 3840,
    roomDepthMm: 1536,
    originChunkX: 40,
    originChunkZ: 0,
  });
  for (const planId of [hall, pillared]) {
    plans.addTable(planId, {
      name: "Table 1",
      rect: { x: 0, z: 0, width: 1920, depth: 768 },
      heightMm: 800,
    });
  }
  plans.addVenueItem(hall, "obstacles", {
    name: "Socket",
    rect: { x: 2000, z: 100, width: 100, depth: 100 },
    kind: "power",
  });
  plans.addVenueItem(pillared, "obstacles", {
    name: "Pillar",
    rect: { x: 2000, z: 100, width: 400, depth: 400 },
    kind: "pillar",
  });
  for (let i = 0; i < 4; i++) plans.addNextTable(hall);
  plans.addNextTable(pillared);
  const footprint = (planId: string) => plans.plans().find((plan) => plan.id === planId)?.footprint;

  expect({
    hall: {
      room: [footprint(hall)?.roomWidthMm, footprint(hall)?.roomDepthMm],
      tables: footprint(hall)?.tables.map(({ rect, heightMm }) => ({ ...rect, heightMm })),
    },
    pillared: footprint(pillared)?.tables.map(({ rect }) => rect),
  }).toEqual({
    hall: {
      room: [5760, 1536],
      tables: [
        { x: 0, z: 0, width: 1920, depth: 768, heightMm: 800 },
        { x: 1920, z: 0, width: 1920, depth: 768, heightMm: 800 },
        { x: 1920, z: 768, width: 1920, depth: 768, heightMm: 800 },
        { x: 0, z: 768, width: 1920, depth: 768, heightMm: 800 },
        { x: 3840, z: 768, width: 1920, depth: 768, heightMm: 800 },
      ],
    },
    pillared: [
      { x: 0, z: 0, width: 1920, depth: 768 },
      { x: 0, z: 768, width: 1920, depth: 768 },
    ],
  });
});

it("keeps a plan as large as its rooms when a smaller width is typed, as no edit to undo, and adds a table clear of an aisle", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Two rooms",
    roomWidthMm: 6400,
    roomDepthMm: 1600,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const [name, x] of [
    ["Hall", 0],
    ["Annex", 3200],
  ] as const) {
    plans.addVenueItem(planId, "rooms", { name, rect: { x, z: 0, width: 3200, depth: 1600 } });
  }
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 0, z: 0, width: 1600, depth: 800 },
    heightMm: 800,
  });
  plans.addVenueItem(planId, "aisles", {
    name: "Aisle 1",
    rect: { x: 1600, z: 0, width: 800, depth: 1600 },
    side: "crew",
  });
  let edits = 0;
  plans.onEdit(() => edits++);
  plans.updatePlan(planId, { roomWidthMm: 3200, roomDepthMm: 800 });
  const editsTypingSmaller = edits;
  plans.addNextTable(planId);
  const footprint = plans.plans().find((plan) => plan.id === planId)?.footprint;

  expect({
    size: [footprint?.roomWidthMm, footprint?.roomDepthMm],
    editsTypingSmaller,
    added: footprint?.tables.at(-1)?.rect,
  }).toEqual({
    size: [6400, 1600],
    editsTypingSmaller: 0,
    added: { x: 0, z: 800, width: 1600, depth: 800 },
  });
});

it("keeps a plan the size of its rooms as one is added, narrowed or removed, never cutting off a table, and leaves a larger size typed for it alone", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const size = () => {
    const footprint = plans.plans().find((plan) => plan.id === planId)?.footprint;
    return [footprint?.roomWidthMm, footprint?.roomDepthMm];
  };
  const room = (name: string, x: number, width: number) =>
    plans.addVenueItem(planId, "rooms", { name, rect: { x, z: 0, width, depth: 3000 } });
  const resized = (id: string, width: number) => {
    plans.updateVenueItem(planId, "rooms", id, { rect: { x: 4000, z: 0, width, depth: 1600 } });
    return size();
  };
  room("Hall", 0, 4000);
  const annex = room("Annex", 4000, 4000);
  const added = size();
  const narrowed = resized(annex, 1200);
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 4000, z: 0, width: 1100, depth: 800 },
    heightMm: 800,
  });
  const underATable = resized(annex, 600);
  plans.updatePlan(planId, { roomWidthMm: 6000 });
  const typed = resized(annex, 1200);
  plans.updatePlan(planId, { roomWidthMm: 0 });
  plans.removeTable(planId, plans.regionView(planId).tables[0]?.id ?? "");
  plans.removeVenueItem(planId, "rooms", annex);

  expect({ added, narrowed, underATable, typed, removed: size() }).toEqual({
    added: [8000, 3000],
    narrowed: [5200, 3000],
    underATable: [5100, 3000],
    typed: [6000, 3000],
    removed: [4000, 3000],
  });
});

it("adds no table when every free spot on a plan's room rectangles is taken, rather than one outside their walls", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Walled",
    roomWidthMm: 3840,
    roomDepthMm: 1536,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addVenueItem(planId, "rooms", {
    name: "Room 1",
    rect: { x: 0, z: 0, width: 1920, depth: 768 },
  });
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 0, z: 0, width: 1920, depth: 768 },
    heightMm: 800,
  });
  const added = plans.addNextTable(planId);
  const tables = plans.plans().find((plan) => plan.id === planId)?.footprint.tables;

  expect({ added, tables: tables?.map(({ rect }) => rect) }).toEqual({
    added: null,
    tables: [{ x: 0, z: 0, width: 1920, depth: 768 }],
  });
});

it("adds a table in the one gap it exactly fits though the gap is off the 64 mm grid, then turned where only that fits, and reports no free spot after that", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Church hall",
    roomWidthMm: 3800,
    roomDepthMm: 1600,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const room = plans.addVenueItem(planId, "rooms", {
    name: "Room 1",
    rect: { x: 0, z: 0, width: 3800, depth: 1600 },
  });
  const size = { width: 1900, depth: 800 };
  for (const [x, z] of [
    [1900, 0],
    [0, 800],
    [0, 0],
  ] as const) {
    plans.addTable(planId, { name: `Table ${x} ${z}`, rect: { x, z, ...size }, heightMm: 800 });
  }
  const tables = () => plans.plans().find((plan) => plan.id === planId)?.footprint.tables ?? [];
  plans.addNextTable(planId);
  const flush = tables().at(-1)?.rect;
  plans.updateVenueItem(planId, "rooms", room, {
    rect: { x: 0, z: 0, width: 4600, depth: 1900 },
  });
  plans.addNextTable(planId);
  const turned = tables().at(-1)?.rect;

  expect({ flush, turned, full: plans.addNextTable(planId), tables: tables().length }).toEqual({
    flush: { x: 1900, z: 800, width: 1900, depth: 800 },
    turned: { x: 3800, z: 0, width: 800, depth: 1900 },
    full: null,
    tables: 5,
  });
});

it("takes the outline off my MILS module's end once the end is marked in the only plan that listed it, and draws it again when the mark goes", () => {
  const { plans, backend } = planService();
  const planId = plans.createPlan({
    name: "Club room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.apply(rebuiltWithTrackRow([], myModuleOpenEnd(MY_MODULE_END)));
  const outlined = (["continues", null, "dead-end"] as const).map((mark) => {
    plans.markEnd(planId, MY_MODULE_END, mark);
    return [mark, backend.issueBoxes.length];
  });

  expect(outlined).toEqual([
    ["continues", 0],
    [null, 1],
    ["dead-end", 0],
  ]);
});

it("names the plan, not its tables, when a plan with tables is deleted between two others", () => {
  const { plans } = planService();
  const changes: PlanChange[] = [];
  plans.onEdit((change) => changes.push(change));
  const planned = ["Lobby", "Hall", "Annex"].map((name, i) => {
    const planId = plans.createPlan({
      name,
      roomWidthMm: 8000,
      roomDepthMm: 4000,
      originChunkX: i * 100,
      originChunkZ: 0,
    });
    plans.addNextTable(planId);
    if (name !== "Lobby") plans.addNextTable(planId);
    return planId;
  });
  plans.removePlan(planned[1] ?? "");
  const change = changes.at(-1);
  const outcome = change ? planEditOutcome(change, []) : null;
  if (!outcome) throw new Error("deleting the plan said nothing");
  const settled = settleOutcome([...outcome.changes], [...outcome.reasons], "no-change");

  expect(outcomeText(outcome.action, settled).headline).toBe("Removed Hall");
});

it("starts a plan's first table clear of a pillar at the room's corner when the table doesn't fit the room", () => {
  const { plans } = planService();
  const planId = plans.createPlan({
    name: "Small",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addVenueItem(planId, "obstacles", {
    name: "Pillar",
    rect: { x: 0, z: 0, width: 400, depth: 400 },
    kind: "pillar",
  });
  plans.addNextTable(planId);
  const tables = plans.plans().find((plan) => plan.id === planId)?.footprint.tables;

  expect(tables?.map(({ rect }) => rect)).toEqual([{ x: 1024, z: 0, width: 2400, depth: 1200 }]);
});

it("adds a plan's first table as the club's own table type, at that type's size and height, and the next one beside it", () => {
  const { plans } = planService();
  const trestle = plans.addTableType({
    name: "Club trestle",
    widthMm: 1829,
    depthMm: 762,
    heightMm: 740,
    owned: 4,
    color: "#b58b5a",
  });
  if (!trestle.ok) throw new Error("the club trestle type was refused");
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 6000,
    roomDepthMm: 6000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addNextTable(planId);
  plans.addNextTable(planId);
  const tables = plans.plans().find((plan) => plan.id === planId)?.footprint.tables;

  expect(tables?.map(({ rect, heightMm, typeId }) => ({ ...rect, heightMm, typeId }))).toEqual([
    { x: 0, z: 0, width: 1829, depth: 762, heightMm: 740, typeId: trestle.value },
    { x: 1829, z: 0, width: 1829, depth: 762, heightMm: 740, typeId: trestle.value },
  ]);
});

it("keeps tables that stand flush flush when their type's size is corrected, an L of them with a drawn table on its end included, and leaves a table standing apart where it was", () => {
  const { plans } = planService();
  const trestle = plans.addTableType({
    name: "Club trestle",
    widthMm: 1829,
    depthMm: 762,
    heightMm: 740,
    owned: 5,
    color: "#b58b5a",
  });
  if (!trestle.ok) throw new Error("the club trestle type was refused");
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 8000,
    roomDepthMm: 6000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const placed = [
    { x: 1829, z: 0, width: 1829, depth: 762 },
    { x: 0, z: 0, width: 1829, depth: 762 },
    { x: 2896, z: 762, width: 762, depth: 1829 },
    { x: 0, z: 4000, width: 1829, depth: 762 },
  ];
  for (const { x, z, width, depth } of placed) {
    plans.drawTable(
      {
        minX: lduFromMm(x),
        minZ: lduFromMm(z),
        maxX: lduFromMm(x + width),
        maxZ: lduFromMm(z + depth),
      },
      trestle.value,
    );
  }
  plans.addTable(planId, {
    name: "Drawn",
    rect: { x: 3658, z: 762, width: 600, depth: 800 },
    heightMm: 740,
  });
  const rects = () =>
    plans
      .plans()
      .find((plan) => plan.id === planId)
      ?.footprint.tables.map(({ rect }) => rect);

  plans.updateTableType(trestle.value, { widthMm: 1800, depthMm: 750 });
  const narrowed = rects();
  plans.updateTableType(trestle.value, { widthMm: 1829, depthMm: 762 });

  expect(narrowed).toEqual([
    { x: 1800, z: 0, width: 1800, depth: 750 },
    { x: 0, z: 0, width: 1800, depth: 750 },
    { x: 2850, z: 750, width: 750, depth: 1800 },
    { x: 0, z: 4000, width: 1800, depth: 750 },
    { x: 3600, z: 750, width: 600, depth: 800 },
  ]);
  expect(rects()).toEqual([...placed, { x: 3658, z: 762, width: 600, depth: 800 }]);
});

it("keeps a turned table turned when its type's width and depth are swapped one after the other, in either order, though the type is square in between", () => {
  const sizes = [{ widthMm: 1800 }, { depthMm: 750 }];
  const swapped = [sizes, sizes.toReversed()].map((edits) => {
    const { plans } = planService();
    const trestle = plans.addTableType({
      name: "Trestle",
      widthMm: 750,
      depthMm: 1800,
      heightMm: 740,
      owned: 3,
      color: "#b58b5a",
    });
    if (!trestle.ok) throw new Error("the trestle type was refused");
    const place = (minX: number, minZ: number, width: number, depth: number) =>
      plans.drawTable(
        {
          minX: lduFromMm(minX),
          minZ: lduFromMm(minZ),
          maxX: lduFromMm(minX + width),
          maxZ: lduFromMm(minZ + depth),
        },
        trestle.value,
      );
    const { planId, tableId } = place(0, 0, 750, 1800);
    place(4000, 0, 750, 1800);
    place(0, 4000, 1800, 750);
    plans.turnTable(planId, tableId);
    for (const edit of edits) plans.updateTableType(trestle.value, edit);
    return plans
      .plans()[0]
      ?.footprint.tables.map(({ rect, typeId }) => [rect.width, rect.depth, typeId]);
  });

  const [turned, straight] = [
    [750, 1800, 0],
    [1800, 750, 0],
  ];
  expect(swapped).toEqual([
    [turned, straight, turned],
    [turned, straight, turned],
  ]);
});

it("gives a new table that takes a turned one's number the type's own way round, and a renamed turned table its turn, when the type was square in between", () => {
  const { plans } = planService();
  const trestle = plans.addTableType({
    name: "Trestle",
    widthMm: 750,
    depthMm: 1800,
    heightMm: 740,
    owned: 3,
    color: "#b58b5a",
  });
  if (!trestle.ok) throw new Error("the trestle type was refused");
  const place = (leftMm: number) =>
    plans.drawTable(
      {
        minX: lduFromMm(leftMm),
        minZ: 0,
        maxX: lduFromMm(leftMm + 1800),
        maxZ: lduFromMm(750),
      },
      trestle.value,
    );
  const { planId, tableId } = place(0);
  const kept = place(4000).tableId;
  plans.updateTableType(trestle.value, { widthMm: 1800 });
  plans.removeTable(planId, tableId);
  plans.updateTable(planId, kept, { name: "Table 9" });
  plans.addNextTable(planId);
  plans.updateTableType(trestle.value, { depthMm: 750 });
  const tables = plans.plans()[0]?.footprint.tables ?? [];

  expect(tables.map(({ name, rect }) => [name, rect.width, rect.depth])).toEqual([
    ["Table 9", 750, 1800],
    ["Table 1", 1800, 750],
  ]);
});

it("keeps a turned table's turn through undo and redo of its removal and of its type's squaring, while the type is square", () => {
  const { plans } = planService();
  const changes: PlanChange[] = [];
  plans.onEdit((change) => changes.push(change));
  const trestle = plans.addTableType({
    name: "Trestle",
    widthMm: 750,
    depthMm: 1800,
    heightMm: 740,
    owned: 3,
    color: "#b58b5a",
  });
  if (!trestle.ok) throw new Error("the trestle type was refused");
  const { planId, tableId } = plans.drawTable(
    { minX: 0, minZ: 0, maxX: lduFromMm(1800), maxZ: lduFromMm(750) },
    trestle.value,
  );
  const last = (): PlanChange => {
    const change = changes.at(-1);
    if (!change) throw new Error("no plan change");
    return change;
  };
  plans.updateTableType(trestle.value, { widthMm: 1800 });
  const squared = last();
  plans.restore(squared.before);
  plans.restore(squared.after);
  plans.removeTable(planId, tableId);
  plans.restore(last().before);
  plans.updateTableType(trestle.value, { depthMm: 750 });
  const rect = plans.plans()[0]?.footprint.tables[0]?.rect;

  expect([rect?.width, rect?.depth]).toEqual([750, 1800]);
});

it("keeps a block of flush tables against the left and back walls when its type's width and then its depth are corrected, two turned tables filling the long one's width included", () => {
  const { plans } = planService();
  const trestle = plans.addTableType({
    name: "Trestle",
    widthMm: 1220,
    depthMm: 610,
    heightMm: 740,
    owned: 3,
    color: "#b58b5a",
  });
  if (!trestle.ok) throw new Error("the trestle type was refused");
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 6000,
    roomDepthMm: 4000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const room = { x: 0, z: 0, width: 6000, depth: 4000 };
  plans.addVenueItem(planId, "rooms", { name: "Room 1", rect: room });
  for (const { x, z, width, depth } of [
    { x: 0, z: 0, width: 1220, depth: 610 },
    { x: 610, z: 610, width: 610, depth: 1220 },
    { x: 0, z: 610, width: 610, depth: 1220 },
  ]) {
    plans.drawTable(
      {
        minX: lduFromMm(x),
        minZ: lduFromMm(z),
        maxX: lduFromMm(x + width),
        maxZ: lduFromMm(z + depth),
      },
      trestle.value,
    );
  }
  const laidOut = () => {
    const plan = plans.plans().find(({ id }) => id === planId);
    return {
      roomWidthMm: plan?.footprint.roomWidthMm,
      room: plan?.footprint.rooms[0]?.rect,
      tables: plan?.footprint.tables.map(({ rect }) => rect),
      issues: plans.issues(planId).map(({ message }) => message),
    };
  };

  plans.updateTableType(trestle.value, { widthMm: 1200 });
  const narrowed = laidOut();
  plans.updateTableType(trestle.value, { depthMm: 600 });

  const walls = { roomWidthMm: 6000, room, issues: [] };
  expect(narrowed).toEqual({
    ...walls,
    tables: [
      { x: 20, z: 0, width: 1200, depth: 610 },
      { x: 610, z: 610, width: 610, depth: 1200 },
      { x: 0, z: 610, width: 610, depth: 1200 },
    ],
  });
  expect(laidOut()).toEqual({
    ...walls,
    tables: [
      { x: 0, z: 0, width: 1200, depth: 600 },
      { x: 600, z: 600, width: 600, depth: 1200 },
      { x: 0, z: 600, width: 600, depth: 1200 },
    ],
  });
});

function tableRectAt(x: number) {
  return { minX: x, minZ: 0, maxX: x + 640, maxZ: 320 };
}

it("a plan file added to a world keeps its name unless a plan there has it, and then takes a numbered copy of it", () => {
  const { plans } = planService();
  const hall = {
    name: "Club hall",
    originChunkX: 0,
    originChunkZ: 0,
    maxOverhangMm: 0,
    maxReachMm: 750,
    footprint: { roomWidthMm: 1000, roomDepthMm: 1000, tables: [], obstacles: [] },
  };

  for (const record of [hall, hall, hall, { ...hall, name: "Station yard" }]) {
    plans.restore(plans.addition(record).after);
  }

  expect(plans.plans().map((plan) => plan.name)).toEqual([
    "Club hall",
    "Club hall (2)",
    "Club hall (3)",
    "Station yard",
  ]);
});

it("a plan file reopened after a table was removed numbers each table by the number in its name, and so does a table drawn next", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable(tableRectAt(0));
  const { tableId: middle } = plans.drawTable(tableRectAt(1280));
  plans.drawTable(tableRectAt(2560));
  plans.removeTable(planId, middle);
  const hall = plans.plans().find((plan) => plan.id === planId);
  if (!hall) throw new Error("the plan is gone");

  plans.restore(plans.addition(planRecord(hall)).after);
  const opened = plans.activePlanId();
  plans.drawTable(tableRectAt(3840));
  const tables = plans
    .plans()
    .find((plan) => plan.id === opened)
    ?.footprint.tables.map((table) => [table.number, table.name]);

  expect(tables).toEqual([
    [1, "Table 1"],
    [3, "Table 3"],
    [2, "Table 2"],
  ]);
});

it("a table renamed to another number keeps an id of its own when another table is drawn next", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  const plans = container.get(PLAN_SERVICE);
  const { planId, tableId } = plans.drawTable(tableRectAt(0));

  plans.updateTable(planId, tableId, { name: "Table 5" });
  plans.drawTable(tableRectAt(1280));

  const tables = plans.plans().find((plan) => plan.id === planId)?.footprint.tables ?? [];
  expect(tables.map((table) => [table.id, table.number, table.name])).toEqual([
    [`${planId}-table-5`, 5, "Table 5"],
    [`${planId}-table-1`, 1, "Table 1"],
  ]);
});

it("a renamed table takes the number its new name carries, a custom name keeps a free number, and joined tables stay joined", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  const plans = container.get(PLAN_SERVICE);
  const { planId, tableId: first } = plans.drawTable(tableRectAt(0));
  plans.drawTable(tableRectAt(640));
  const { tableId: third } = plans.drawTable(tableRectAt(1280));
  plans.joinTables(planId, 1, 2, true);

  plans.updateTable(planId, first, { name: "Show table" });
  plans.updateTable(planId, third, { name: "table 1" });

  const region = plans.plans().find((plan) => plan.id === planId);
  expect({
    tables: region?.footprint.tables.map((table) => [table.number, table.name]),
    joined: region?.footprint.joinedTables,
  }).toEqual({
    tables: [
      [3, "Show table"],
      [2, "Table 2"],
      [1, "table 1"],
    ],
    joined: [[2, 3]],
  });
});

it("names a placement's never-produced pairs once the plan learns them, though its issues were already built", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable(tableRectAt(0));
  const facts = emptyFacts();
  facts[FACT_NEVER_PRODUCED] = 2;
  const delta = new PlanDelta();
  writeFullRebuild(
    delta,
    [
      {
        id: 1,
        order: 1,
        handle: { chunkKey: 5, slot: 2, x: 0, z: 0, name: null },
        placeable: { id: "ldraw:3001", label: "3001" },
        box: { minX: 200, minY: 0, minZ: 100, maxX: 280, maxY: 24, maxZ: 140 },
        shape: null,
        carried: null,
        facts,
        meetings: NO_MEETINGS,
      },
    ],
    null,
  );
  plans.apply(delta);
  const neverProduced = () =>
    plans
      .issues(planId)
      .filter((issue) => issue.rule === "realElements")
      .map((issue) => issue.message);

  const before = neverProduced();
  plans.describeElementsWith(() => ({
    neverProduced: ["3001 in Glow In Dark Opaque ×1", "3001 in Chrome Gold ×1"],
    explained: [],
    unverifiable: [],
    officialSet: null,
  }));

  expect({ before, after: neverProduced() }).toEqual({
    before: [
      "3001 (on Table 1, 10 studs from the left and 5 studs from the back) uses 2 part and colour pairs that were never produced.",
    ],
    after: [
      "3001 (on Table 1, 10 studs from the left and 5 studs from the back) uses 2 part and colour pairs that were never produced: 3001 in Glow In Dark Opaque ×1; 3001 in Chrome Gold ×1.",
    ],
  });
});

const BLUE = 1;
const NO_STAND_INS = new RealElementStandIns([]);
const blueParrot: RealElements = {
  level: "never-produced",
  checked: 1,
  relative: [],
  neverProduced: [
    {
      part: "ldraw:2546",
      ldrawColor: BLUE,
      quantity: 1,
      expandedFrom: null,
      rebrickablePart: "2546",
      rebrickableColor: BLUE,
    },
  ],
  unverifiable: [],
};

function withABlueParrot(label: string, officialSet: string | null) {
  const { plans } = planService();
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 3 * MODULE_LDU, maxZ: MODULE_LDU });
  const counts = elementCounts(blueParrot, NO_STAND_INS, officialSet);
  const model = { ...myModule(1, 0), placeable: { id: label, label } };
  model.facts[FACT_NEVER_PRODUCED] = counts.neverProduced;
  model.facts[FACT_SET_DRAWN_NEVER_PRODUCED] = counts.setDrawn;
  const delta = new PlanDelta();
  writeFullRebuild(delta, [model], null);
  plans.apply(delta);
  plans.describeElementsWith(() =>
    describeRealElements(
      blueParrot,
      (code) => (code === BLUE ? "Blue" : null),
      NO_STAND_INS,
      officialSet,
    ),
  );
  return {
    rows: plans.issues(planId).map((issue) => [issue.rule, issue.severity, issue.message]),
    counted: plans.issueCount(planId),
    buildable: buildableAsPlanned(plans, planId),
  };
}

it("reads a plan as buildable as planned when an official set's own file is drawn with a pair that was never produced, warning that the set is sold with its own parts, and holds it back for the same pair in a builder's own model", () => {
  expect({
    officialSet: withABlueParrot("1234-1 Parrot Island (1996)", "1234-1"),
    buildersOwn: withABlueParrot("my-parrot-island.ldr", null),
  }).toEqual({
    officialSet: {
      rows: [
        [
          "realElements",
          "warning",
          "1234-1 Parrot Island (1996) (on Table 1, 0 studs from the left and 0 studs from the back) is drawn with 1 part and colour pair that was never produced: 2546 in Blue ×1. Set 1234-1 is sold with its own parts, so build it from the set.",
        ],
      ],
      counted: 1,
      buildable: true,
    },
    buildersOwn: {
      rows: [
        [
          "realElements",
          "error",
          "my-parrot-island.ldr (on Table 1, 0 studs from the left and 0 studs from the back) uses 1 part and colour pair that was never produced: 2546 in Blue ×1.",
        ],
      ],
      counted: 1,
      buildable: false,
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function plansWithWaitingEdits() {
  const { plans } = planService();
  if (!(plans instanceof PlanService)) throw new Error("the plan service is another class");
  const engine = { answers: false };
  const later = (run: () => void): void =>
    plans["edit"](() => {
      if (!engine.answers) throw LAYOUT_PENDING;
      run();
    });
  const answer = (): void => {
    engine.answers = true;
    plans["resumeEdits"]();
  };
  return { plans, later, answer };
}

it("measures a typed wall distance from the wall a waiting drop leaves, when it is typed while that drop waits", () => {
  const { plans, later, answer } = plansWithWaitingEdits();
  const planId = plans.createPlan({
    name: "Church hall",
    roomWidthMm: 8000,
    roomDepthMm: 4000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addVenueItem(planId, "rooms", {
    name: "Room 1",
    rect: { x: 0, z: 0, width: 8000, depth: 4000 },
  });
  const size = { width: 1024, depth: 512 };
  const [typed, dropped] = [0, 1024].map((x) =>
    plans.addTable(planId, {
      name: x === 0 ? "Table 1" : "Table 2",
      rect: { x, z: 0, ...size },
      heightMm: 750,
    }),
  );
  if (typed === undefined || dropped === undefined) throw new Error("no tables");
  later(() => undefined);
  plans.placeTable(planId, dropped, {
    minX: lduFromMm(4096),
    minZ: lduFromMm(-1024),
    maxX: lduFromMm(5120),
    maxZ: lduFromMm(-512),
  });
  plans.placeFromWalls(planId, typed, { back: 320 });
  answer();
  const footprint = plans.plans()[0]?.footprint;
  const wallZ = footprint?.rooms[0]?.rect.z ?? Number.NaN;

  expect(wallZ).toBeGreaterThan(0);
  expect(footprint?.tables.map(({ rect }) => [rect.x, rect.z - wallZ])).toEqual([
    [0, 320],
    [4096, -1024],
  ]);
});

it("applies none of a closed world's waiting plan edits to the world opened after it", () => {
  for (const opening of ["open", "reload"] as const) {
    const { plans, later, answer } = plansWithWaitingEdits();
    const empty = plans["planState"]();
    const applied: string[] = [];
    later(() => applied.push("closed world"));
    expect(plans.editsWaiting()).toBe(true);
    plans[opening](empty);
    expect(plans.editsWaiting()).toBe(false);
    answer();
    expect(applied).toEqual([]);
  }
});

it("drops a waiting plan edit that fails, says so, and still applies the ones behind it", () => {
  const raised: Array<() => void> = [];
  vi.stubGlobal("queueMicrotask", (run: () => void) => raised.push(run));
  const { plans, later, answer } = plansWithWaitingEdits();
  const applied: string[] = [];
  later(() => {
    throw new Error("the table is gone");
  });
  later(() => applied.push("second"));
  answer();
  expect(applied).toEqual(["second"]);
  expect(plans.editsWaiting()).toBe(false);
  expect(raised).toHaveLength(1);
  expect(raised[0]).toThrow("the table is gone");
});

it("fits a drawn table to a user's module through the plan worker and discards an answer made before the module moved", async () => {
  serveRunFramesInTests();
  const { plans } = planService();
  const { planId, tableId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1920, maxZ: 1280 });
  const place = (minX: number): void => {
    const delta = new PlanDelta();
    writeFullRebuild(delta, [myModule(1, minX)], null);
    plans.apply(delta);
  };
  place(0);
  expect(plans.fittedTable(planId, tableId)).toBeNull();
  place(640);
  plans.fitTable(planId, tableId);
  expect(plans.regionView(planId).tables[0]?.surface).toEqual({
    minX: 0,
    minZ: 0,
    maxX: 1920,
    maxZ: 1280,
  });
  await vi.waitFor(() =>
    expect(plans.fittedTable(planId, tableId)).toEqual({
      minX: 640,
      minZ: 0,
      maxX: 1280,
      maxZ: 640,
    }),
  );
  plans.fitTable(planId, tableId);
  expect(plans.regionView(planId).tables[0]?.surface).toEqual({
    minX: 640,
    minZ: 0,
    maxX: 1280,
    maxZ: 640,
  });
});
