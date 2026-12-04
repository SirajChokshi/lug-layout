import {
  SCENE_BACKEND,
  type BufferMemory,
  type ISceneBackend,
  type RebaseEvent,
  type WorldBox,
} from "@brr/render";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { emptyFacts, FACT_NEVER_PRODUCED, NO_MEETINGS, PlanDelta } from "@brr/domain";
import { mainThreadModules } from "../client.module.ts";
import { writeFullRebuild } from "./plan-producer.ts";
import { PLAN_SERVICE } from "../tokens.ts";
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

it("names a placement's never-produced pairs once the plan learns them, though its issues were already built", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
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
        handle: { chunkKey: 5, slot: 2, x: 0, z: 0 },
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
  }));

  expect({ before, after: neverProduced() }).toEqual({
    before: ["3001 at stud 0, 0 uses 2 part and colour pairs that were never produced."],
    after: [
      "3001 at stud 0, 0 uses 2 part and colour pairs that were never produced: 3001 in Glow In Dark Opaque ×1; 3001 in Chrome Gold ×1.",
    ],
  });
});
