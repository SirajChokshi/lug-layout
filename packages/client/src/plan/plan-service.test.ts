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

it("holds the headroom check at not checked until a train has been measured, whatever the plan already carries", () => {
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
  writeFullRebuild(
    delta,
    [
      {
        id: 1,
        handle: { chunkKey: 5, slot: 2, x: 320, z: 320 },
        placeable: { id: "ldraw:3811", label: "3811" },
        box: { minX: 160, minY: 0, minZ: 160, maxX: 480, maxY: 8, maxZ: 480 },
        shape: null,
        carried: { outlines: [], bodyBox: null },
        facts: emptyFacts(),
        meetings: NO_MEETINGS,
      },
    ],
    null,
  );
  plans.apply(delta);
  const headroom = () =>
    planCoverage(plans, planId).rules.find((rule) => rule.rule === "clearance");

  const beforeMeasuring = headroom();
  plans.setLowClearance(new Map(), new Map(), "Burlington Northern Santa Fe Locomotive");
  const measured = headroom();
  plans.setLowClearance(new Map(), new Map(), "");
  const measurementLost = headroom();

  expect({
    beforeMeasuring: beforeMeasuring?.coverage,
    measured: measured?.coverage,
    measurementLost: measurementLost?.coverage,
  }).toEqual({
    beforeMeasuring: {
      kind: "notChecked",
      notChecked: { count: 1, text: "1 model with track" },
      why: "until a train is measured",
    },
    measured: { kind: "ok", checked: { count: 1, text: "1 model with track" } },
    measurementLost: {
      kind: "notChecked",
      notChecked: { count: 1, text: "1 model with track" },
      why: "until a train is measured",
    },
  });
});
