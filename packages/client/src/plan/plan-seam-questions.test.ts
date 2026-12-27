import { emptyFacts, NO_MEETINGS, PlanDelta } from "@brr/domain";
import { chunkKey } from "@brr/math";
import { expect, it, vi } from "vitest";
import { layoutLinkForTests } from "../layout/layout-module.test-support.ts";
import { writeViewUpdate, type PlanModelSource } from "./plan-producer.ts";
import { PlanService } from "./plan-service.ts";
import { RecordingBackend } from "./plan-sync.test-support.ts";

const TABLE_MM = 800;

const HUT: PlanModelSource = {
  id: 1,
  order: 1,
  handle: { chunkKey: chunkKey(0, 0), slot: 1, x: 100, z: 100, name: null },
  placeable: { id: "import:my-hut", label: "my hut" },
  box: { minX: 100, minY: 0, minZ: 100, maxX: 180, maxY: 72, maxZ: 140 },
  shape: { footing: Float64Array.of(0, 0, 80, 40), occupancy: Float64Array.of(0, 0, 80, 40) },
  carried: null,
  facts: emptyFacts(),
  meetings: NO_MEETINGS,
};

interface Asked {
  readonly questions: number;
  readonly footprintFloats: number;
}

async function askedAboutOneModelBeside(tables: number): Promise<Asked> {
  const link = await layoutLinkForTests();
  const plans = new PlanService(new RecordingBackend(), link);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 40_000,
    roomDepthMm: 10_000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (let n = 0; n < tables; n++) {
    const rect = { x: n * TABLE_MM, z: 0, width: TABLE_MM, depth: TABLE_MM };
    plans.addTable(planId, { name: `Table ${n}`, rect, heightMm: 750 });
  }
  const delta = new PlanDelta();
  writeViewUpdate(delta, { removed: [], added: [HUT] });
  const covers = vi.spyOn(link.coverage, "cover").mockClear();
  const tracks = vi.spyOn(link.coverage, "trackPlan").mockClear();
  plans.apply(delta);
  const questions = covers.mock.calls.length + tracks.mock.calls.length;
  expect(questions).toBeGreaterThan(0);
  let footprintFloats = 0;
  for (const [, , , , , , length] of covers.mock.calls) footprintFloats += length;
  return { questions, footprintFloats };
}

it("asks the layout worker as much about a model on the first of 30 tables as on the first of two", async () => {
  expect(await askedAboutOneModelBeside(30)).toEqual(await askedAboutOneModelBeside(2));
});
