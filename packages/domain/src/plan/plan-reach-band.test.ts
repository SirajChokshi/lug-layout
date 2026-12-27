import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { lduFromMm } from "@brr/math";
import { describe, expect, it } from "vitest";
import { reachBands, type ReachBands } from "./plan-reach-band.ts";
import { rectsOutOfReach } from "../kernel-track-plan.ts";
import type { PlanAisle, PlanRegion, PlanTable } from "./plan-region.ts";
import { regionContext } from "./plan-rules.ts";

const layoutKernel = freshLayoutKernel();
const ON_KERNEL = { kernel: layoutKernel };

const PROBE_LDU = 1;
const PROBE_STEP_LDU = 37;

function table(number: number, x: number, z: number, width: number, depth: number): PlanTable {
  return {
    id: `t${number}`,
    number,
    name: `Table ${number}`,
    rect: { x, z, width, depth },
    heightMm: 750,
  };
}

function region(
  tables: ReadonlyArray<PlanTable>,
  aisles: ReadonlyArray<PlanAisle>,
  maxReachMm: number,
): PlanRegion {
  return {
    id: "plan",
    name: "Spare room",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: { roomWidthMm: 3600, roomDepthMm: 4200, rooms: [], tables, obstacles: [], aisles },
    maxOverhangMm: 0,
    maxReachMm,
  };
}

function crewAisle(x: number, z: number, width: number, depth: number): PlanAisle {
  return { id: "crew", name: "Crew", rect: { x, z, width, depth }, side: "crew" };
}

function bandsOf(plan: PlanRegion): ReachBands {
  const ctx = regionContext(plan, ON_KERNEL);
  if (!ctx.reach) throw new Error("the plan measures no reach");
  return reachBands(ctx.reach, ctx.coverage.surfaces);
}

function inside(rects: Float64Array, x: number, z: number): boolean {
  const middleX = x + PROBE_LDU / 2;
  const middleZ = z + PROBE_LDU / 2;
  for (let r = 0; r < rects.length; r += 4) {
    const minX = rects[r] ?? Number.NaN;
    const minZ = rects[r + 1] ?? Number.NaN;
    const maxX = rects[r + 2] ?? Number.NaN;
    const maxZ = rects[r + 3] ?? Number.NaN;
    if (minX < middleX && middleX < maxX && minZ < middleZ && middleZ < maxZ) return true;
  }
  return false;
}

describe("the reach band drawn on the plan", () => {
  it("shows the back 18 mm of a 768 mm table out of reach of a crew aisle along its front at the 750 mm default", () => {
    const shelf = region([table(1, 0, 1000, 3600, 768)], [crewAisle(0, 1768, 3600, 1200)], 750);
    const front = lduFromMm(1768);
    const width = lduFromMm(3600);
    const reach = lduFromMm(750);
    expect(bandsOf(shelf)).toEqual({
      within: Float64Array.of(0, front - reach, width, front),
      beyond: Float64Array.of(0, lduFromMm(1000), width, front - reach),
    });
  });

  it("draws within reach the part of a table that only the end of the next table's free edge reaches round to, short of the spots past it, and a table standing alone wholly within reach", () => {
    const stair = region(
      [table(1, 0, 0, 1830, 1500), table(2, 915, 1500, 1830, 1500), table(3, 5000, 0, 1830, 1500)],
      [],
      750,
    );
    const { within, beyond } = bandsOf(stair);
    const drawn = (xMm: number, zMm: number): string => {
      const x = lduFromMm(xMm);
      const z = lduFromMm(zMm);
      return `${inside(within, x, z) ? "within" : ""}${inside(beyond, x, z) ? "beyond" : ""}`;
    };
    expect({
      roundTheCorner: drawn(1700, 1600),
      pastTheCorner: drawn(1668, 2246),
      aloneAtItsMiddle: drawn(5915, 700),
      aloneAtItsCorner: drawn(5002, 2),
    }).toEqual({
      roundTheCorner: "within",
      pastTheCorner: "beyond",
      aloneAtItsMiddle: "within",
      aloneAtItsCorner: "within",
    });
  });

  it("never draws as within reach a spot the reach rule finds out of reach, and draws every spot of the tables as one or the other", () => {
    const room = region(
      [table(1, 0, 0, 768, 2400), table(2, 768, 0, 2064, 768), table(3, 2832, 0, 768, 2400)],
      [crewAisle(768, 768, 2064, 1632)],
      750,
    );
    const ctx = regionContext(room, ON_KERNEL);
    const reach = ctx.reach;
    if (!reach) throw new Error("the room measures no reach");
    const { within, beyond } = reachBands(reach, ctx.coverage.surfaces);
    const contradictions: string[] = [];
    let probed = 0;
    for (const surface of ctx.coverage.surfaces) {
      for (let x = surface.minX; x + PROBE_LDU <= surface.maxX; x += PROBE_STEP_LDU) {
        for (let z = surface.minZ; z + PROBE_LDU <= surface.maxZ; z += PROBE_STEP_LDU) {
          const probe = Float64Array.of(x, z, x + PROBE_LDU, z + PROBE_LDU);
          const fails = rectsOutOfReach(ctx.coverage, reach, probe, 1);
          probed++;
          if (fails && inside(within, x, z)) contradictions.push(`${x},${z} drawn in reach`);
          if (!fails && !inside(within, x, z) && !inside(beyond, x, z)) {
            contradictions.push(`${x},${z} not drawn`);
          }
        }
      }
    }
    expect({ contradictions, probed: probed > 10_000, beyond: beyond.length > 0 }).toEqual({
      contradictions: [],
      probed: true,
      beyond: true,
    });
  });
});
