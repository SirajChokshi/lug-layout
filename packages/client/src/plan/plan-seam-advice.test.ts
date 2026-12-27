import {
  emptyFacts,
  LABEL_NUMBERED,
  NO_MEETINGS,
  OutlineEdges,
  PlanDelta,
  TRACK_SEGMENT,
  TrackOutline,
} from "@brr/domain";
import { chunkKey, pose16, zeta16, type Zeta16 } from "@brr/math";
import type { RpcPort } from "@brr/rpc";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { LayoutLink } from "../layout/layout-link.ts";
import {
  bindTestLayoutLoader,
  layoutLinkForTests,
  loopbackLayout,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_LINK, LAYOUT_WORKER } from "../tokens.ts";
import {
  writeTrackChange,
  writeViewUpdate,
  type PlanModelSource,
  type PlanTrackSource,
} from "./plan-producer.ts";
import { PlanService } from "./plan-service.ts";
import { RecordingBackend } from "./plan-sync.test-support.ts";

const TABLE_MM = 800;
const EAST = 0;
const WEST = 8;
const HALF_STRAIGHT_STUDS = 8n;
const STRAIGHT = new OutlineEdges([
  (
    [
      [-160, -80],
      [160, -80],
      [160, 80],
      [-160, 80],
    ] as const
  ).map(([x, z]) => [x * OUTLINE_UNITS_PER_LDU, z * OUTLINE_UNITS_PER_LDU] as const),
]);
const ENDS = [
  pose16(studs(-HALF_STRAIGHT_STUDS, 0n), WEST),
  pose16(studs(HALF_STRAIGHT_STUDS, 0n), EAST),
];

function studs(x: bigint, z: bigint): Zeta16 {
  return zeta16([x, 0n, 0n, 0n, z, 0n, 0n, 0n]);
}

function straightsAt(centres: ReadonlyArray<bigint>): PlanTrackSource {
  return {
    pieceCount: centres.length,
    writeFootprint(piece, delta, kind) {
      const outline = new TrackOutline(
        STRAIGHT,
        pose16(studs(centres[piece] ?? 0n, 50n), EAST),
        ENDS,
      );
      const entry = delta.write(
        kind,
        TRACK_SEGMENT,
        piece,
        piece,
        "ldraw:74746",
        LABEL_NUMBERED,
        "Straight",
      );
      delta.chunkKey[entry] = chunkKey(0, 0);
      delta.labelA[entry] = piece + 1;
      delta.outline[entry] = outline;
      delta.box.set([outline.minX, 0, outline.minZ, outline.maxX, 24, outline.maxZ], entry * 6);
    },
    writeIssues(delta) {
      delta.writeTrackIssues();
      delta.writeTrackRuns(centres.length).fill(0, 0, centres.length);
    },
  };
}

function modelAcrossTheSeam(footing: ReadonlyArray<number>): PlanModelSource {
  const rects = Float64Array.from(footing);
  return {
    id: 1,
    order: 1,
    handle: { chunkKey: chunkKey(0, 0), slot: 1, x: 1900, z: 1200, name: null },
    placeable: { id: "import:my-hut", label: "my hut" },
    box: { minX: 1900, minY: 0, minZ: 1200, maxX: 2060, maxY: 72, maxZ: 1280 },
    shape: { footing: rects, occupancy: rects },
    carried: null,
    facts: emptyFacts(),
    meetings: NO_MEETINGS,
  };
}

function hallOn(link: LayoutLink, tables: number): { plans: PlanService; planId: string } {
  const plans = new PlanService(new RecordingBackend(), link);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 30_000,
    roomDepthMm: 10_000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (let n = 0; n < tables; n++) {
    const rect = { x: n * TABLE_MM, z: 0, width: TABLE_MM, depth: TABLE_MM };
    plans.addTable(planId, { name: `Table ${n + 1}`, rect, heightMm: 750 });
  }
  return { plans, planId };
}

async function workerLink(): Promise<LayoutLink> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  bindTestLayoutLoader(container);
  const loopback = loopbackLayout();
  container.rebind(LAYOUT_WORKER).toConstantValue((): RpcPort => {
    const port = loopback.start();
    return {
      postMessage: (message, transfer) => port.postMessage(message, transfer),
      addEventListener: (type, listener) =>
        port.addEventListener(type, (event) => {
          const held = { data: structuredClone(event.data) };
          setImmediate(() => listener(held));
        }),
      onFailure: () => undefined,
    };
  });
  container.rebind(LAYOUT_DRIVE).toConstantValue(loopback.drive);
  const link = container.get(LAYOUT_LINK);
  await link.start();
  return link;
}

async function settledAdvice(link: LayoutLink): Promise<ReadonlyArray<string>> {
  const { plans, planId } = hallOn(link, 3);
  const delta = new PlanDelta();
  const track = straightsAt([75n, 91n, 107n]);
  const lay = [0, 1, 2].map((index) => ({ index }) as never);
  writeTrackChange(delta, track, { lift: [], lay });
  plans.apply(delta);
  writeViewUpdate(delta, { removed: [], added: [modelAcrossTheSeam([0, 0, 160, 80])] });
  plans.apply(delta);
  await vi.waitFor(() => {
    plans.issues(planId);
    expect(link.coverage.unsettled).toBe(false);
  });
  return plans
    .issues(planId)
    .filter((issue) => issue.rule === "trackSeam" || issue.rule === "seam")
    .map((issue) => issue.message);
}

it("gives the same advice for track and a model across a seam once the layout worker has answered as when the engine answers at once", async () => {
  const atOnce = await settledAdvice(await layoutLinkForTests());
  expect(atOnce).toEqual([
    expect.stringContaining('Move it 3 studs toward "Table 1" or 5 toward "Table 2".'),
    expect.stringContaining(
      'Move the whole run 1 stud toward "Table 2" or 15 studs toward "Table 1".',
    ),
  ]);
  expect(await settledAdvice(await workerLink())).toEqual(atOnce);
});
