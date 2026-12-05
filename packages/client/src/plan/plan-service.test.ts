import {
  SCENE_BACKEND,
  type BufferMemory,
  type ISceneBackend,
  type RebaseEvent,
  type WorldBox,
} from "@brr/render";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { emptyFacts, NO_MEETINGS, PlanDelta } from "@brr/domain";
import { mainThreadModules } from "../client.module.ts";
import { writeFullRebuild } from "./plan-producer.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { planCoverage } from "./plan-coverage.ts";
import { planRecord } from "./plan-document.ts";

class IssueBoxBackend implements ISceneBackend {
  issueBoxes: ReadonlyArray<WorldBox> = [];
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
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.issueBoxes = boxes;
  }
  setGuides(): void {}
  setNoteShapes(): void {}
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

it("commits an unchecked plan, tables kept, when a placement box cannot be read", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const backend = new IssueBoxBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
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
    rect: { x: 800, z: 800, width: 2400, depth: 1200 },
    heightMm: 750,
  });
  const unreadable: WorldBox = Object.defineProperty(
    { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 },
    "minX",
    {
      get(): number {
        throw new Error("box is gone");
      },
    },
  );
  const delta = new PlanDelta();
  writeFullRebuild(
    delta,
    [
      {
        id: 1,
        order: 1,
        handle: { chunkKey: 5, slot: 2, x: 0, z: 0 },
        placeable: { id: "ldraw:3811", label: "3811" },
        box: unreadable,
        shape: null,
        carried: null,
        facts: emptyFacts(),
        meetings: NO_MEETINGS,
      },
    ],
    null,
  );
  plans.apply(delta);
  const placement = {
    key: { chunkKey: 5, slot: 2 },
    ref: "ldraw:3811",
    label: "3811 at stud 0, 0",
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
    handle: { chunkKey: 5, slot: id, x, z: 320 },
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
      why: "until a train is measured",
    },
    measured: { kind: "ok", checked: { count: 3, text: "3 raised track pieces" } },
  });
});

function planService() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(SCENE_BACKEND).toConstantValue(new IssueBoxBackend());
  return container.get(PLAN_SERVICE);
}

it("adds each new table the size of the last, beside it in the room and clear of a pillar but not of a power point, and past every table, growing the room, once the room is full", () => {
  const plans = planService();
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

it("adds no table when every free spot on a plan's room rectangles is taken, rather than one outside their walls", () => {
  const plans = planService();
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

it("starts a plan's first table clear of a pillar at the room's corner when the table doesn't fit the room", () => {
  const plans = planService();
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

function tableRectAt(x: number) {
  return { minX: x, minZ: 0, maxX: x + 640, maxZ: 320 };
}

it("a table drawn in a reopened plan file whose tables skip a number takes a name no table there has", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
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
  const names = plans
    .plans()
    .find((plan) => plan.id === opened)
    ?.footprint.tables.map((table) => table.name);

  expect(names).toEqual(["Table 1", "Table 3", "Table 2"]);
});
