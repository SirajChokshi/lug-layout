import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { expect, it } from "vitest";
import type { LduRect, PlanObstacle, PlanRegion, PlanTable } from "./plan-region.ts";
import {
  BOX_STRIDE,
  CoverageScratch,
  heldPlanFacts,
  placementIssues,
  regionContext,
  type HeldPlanFacts,
  type PlanIssue,
} from "./plan-rules.ts";
import type { PlanShape } from "./plan-shape.ts";

const layoutKernel = freshLayoutKernel();
const ON_KERNEL = { kernel: layoutKernel };

const CASES = 4000;
const STUD = 20;
const ROOM_MM = 4000;
const OVERHANG_LIMITS_MM: ReadonlyArray<number> = [0, 0, 4, 13];
const REACH_LIMITS_MM: ReadonlyArray<number> = [100_000, 450, 250];
const FRACTIONS: ReadonlyArray<number> = [0, 0, 0, 0.5, 0.0625, 0.1, 1 / 3];

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 2 ** 32;
  };
}

function pick<T>(next: () => number, values: ReadonlyArray<T>): T {
  const value = values[Math.floor(next() * values.length)];
  if (value === undefined) throw new Error("nothing to pick");
  return value;
}

function tablesOf(next: () => number): PlanTable[] {
  const count = 1 + Math.floor(next() * 3);
  const tables: PlanTable[] = [];
  let x = 400 + Math.floor(next() * 4) * 8;
  for (let i = 0; i < count; i++) {
    const width = 400 + Math.floor(next() * 10) * 80;
    const depth = 400 + Math.floor(next() * 16) * 80;
    tables.push({
      id: `t${i}`,
      number: i + 1,
      name: `Table ${i + 1}`,
      rect: { x, z: 400 + Math.floor(next() * 3) * 40, width, depth },
      heightMm: 750,
    });
    x += width + pick(next, [0, 0, 8, 160]);
  }
  return tables;
}

function obstaclesOf(next: () => number, tables: ReadonlyArray<PlanTable>): PlanObstacle[] {
  const under = pick(next, tables).rect;
  if (next() < 0.5) return [];
  return [
    {
      id: "pillar",
      name: "Pillar",
      kind: "pillar",
      rect: {
        x: under.x + Math.floor(next() * (under.width / 80)) * 80,
        z: under.z + Math.floor(next() * (under.depth / 80)) * 80,
        width: 160,
        depth: 160,
      },
    },
  ];
}

const ROOM_CUTS_MM: ReadonlyArray<number> = [800, 1200, 1560];

function roomsOf(next: () => number): PlanRegion["footprint"]["rooms"] {
  if (next() < 0.5) return [];
  const cutX = pick(next, ROOM_CUTS_MM);
  const cutZ = pick(next, ROOM_CUTS_MM);
  return [
    { id: "a", name: "Hall", rect: { x: 0, z: 0, width: ROOM_MM, depth: cutZ } },
    { id: "b", name: "Wing", rect: { x: 0, z: cutZ, width: cutX, depth: ROOM_MM - cutZ } },
  ];
}

function regionOf(next: () => number): PlanRegion {
  const tables = tablesOf(next);
  return {
    id: "plan",
    name: "Generated room",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: {
      roomWidthMm: ROOM_MM,
      roomDepthMm: ROOM_MM,
      rooms: roomsOf(next),
      tables,
      obstacles: obstaclesOf(next, tables),
      aisles: [],
    },
    maxOverhangMm: pick(next, OVERHANG_LIMITS_MM),
    maxReachMm: pick(next, REACH_LIMITS_MM),
  };
}

function boxOf(next: () => number, region: PlanRegion): LduRect {
  const near =
    next() < 0.2
      ? { x: 0, z: 0, width: ROOM_MM, depth: ROOM_MM }
      : pick(next, region.footprint.tables).rect;
  const minX =
    (near.x * 5) / 2 + Math.floor((next() - 0.2) * (near.width / 8)) * STUD + pick(next, FRACTIONS);
  const minZ =
    (near.z * 5) / 2 + Math.floor((next() - 0.2) * (near.depth / 8)) * STUD + pick(next, FRACTIONS);
  const width = (4 + Math.floor(next() * 40)) * STUD + pick(next, FRACTIONS);
  const depth = (4 + Math.floor(next() * 40)) * STUD + pick(next, FRACTIONS);
  return { minX, minZ, maxX: minX + width, maxZ: minZ + depth };
}

type Footing = "whole box" | "two feet" | "inset";

const FOOTINGS: ReadonlyArray<Footing> = ["whole box", "two feet", "inset"];
const FOOT_STUDS = 2;

function footingRects(box: LduRect, footing: Footing): ReadonlyArray<LduRect> {
  switch (footing) {
    case "whole box":
      return [box];
    case "two feet":
      return [
        { ...box, maxX: box.minX + FOOT_STUDS * STUD },
        { ...box, minX: box.maxX - FOOT_STUDS * STUD },
      ];
    case "inset":
      return [
        {
          minX: box.minX + STUD,
          minZ: box.minZ + STUD,
          maxX: box.maxX - STUD,
          maxZ: box.maxZ - STUD,
        },
      ];
    default: {
      const unhandled: never = footing;
      throw new Error(`unhandled footing ${String(unhandled)}`);
    }
  }
}

function relativeRects(rects: ReadonlyArray<LduRect>, x: number, z: number): Float64Array {
  return Float64Array.from(
    rects.flatMap((rect) => [rect.minX - x, rect.minZ - z, rect.maxX - x, rect.maxZ - z]),
  );
}

function cornerRects(box: LduRect): ReadonlyArray<LduRect> {
  const armX = box.minX + FOOT_STUDS * STUD;
  const armZ = box.minZ + FOOT_STUDS * STUD;
  return [
    { ...box, maxZ: armZ },
    { ...box, minZ: armZ, maxX: armX },
  ];
}

function boxShape(
  box: LduRect,
  x: number,
  z: number,
  footing: Footing,
  corner: boolean,
): PlanShape {
  return {
    footing: relativeRects(footingRects(box, footing), x, z),
    occupancy: relativeRects(corner ? cornerRects(box) : [box], x, z),
  };
}

function isOffTable(issue: PlanIssue): boolean {
  return issue.overhangMm > 0 || issue.entirelyOffTables || issue.offTableMm2 > 0;
}

function factsOfIssues(issues: ReadonlyArray<PlanIssue>): HeldPlanFacts {
  const fits = issues.filter((issue) => issue.rule === "fit");
  const offTable = fits.filter(isOffTable);
  return {
    planEdge: issues.some((issue) => issue.rule === "crossesRegion"),
    obstacle: fits.some((issue) => !isOffTable(issue)),
    offTables: offTable.some((issue) => issue.entirelyOffTables),
    overhangShownMm: Math.max(
      0,
      ...offTable.filter((issue) => !issue.entirelyOffTables).map((i) => i.overhangShownMm),
    ),
    trackOverhang: issues.some((issue) => issue.rule === "trackOffTable"),
    seam: issues.some((issue) => issue.rule === "seam"),
    reach: issues.some((issue) => issue.rule === "reach"),
  };
}

it("says what the plan's own issues say about a held box standing on its whole footprint, on two feet or on an inset footing, of a whole or an L-shaped model, on generated tables, seams, open floors and L-shaped rooms, pillars, overhang and reach limits, whole, sixteenth and decimal coordinates, or leaves it to the issues", () => {
  const next = random(20261203);
  const scratch = new CoverageScratch();
  const box = new Float64Array(BOX_STRIDE);
  const differing: unknown[] = [];
  let decided = 0;
  for (let c = 0; c < CASES; c++) {
    const region = regionOf(next);
    const ctx = regionContext(region, ON_KERNEL);
    const rect = boxOf(next, region);
    const x = Math.round((rect.minX + rect.maxX) / 2);
    const z = Math.round((rect.minZ + rect.maxZ) / 2);
    const shape = next() < 0.5 ? null : boxShape(rect, x, z, pick(next, FOOTINGS), next() < 0.5);
    box[0] = rect.minX;
    box[2] = rect.minZ;
    box[3] = rect.maxX;
    box[5] = rect.maxZ;
    const facts: HeldPlanFacts = {
      planEdge: false,
      obstacle: false,
      offTables: false,
      overhangShownMm: 0,
      trackOverhang: false,
      seam: false,
      reach: false,
    };
    const issues: PlanIssue[] = [];
    placementIssues(
      ctx,
      {
        key: { chunkKey: -1, slot: -1 },
        ref: "held",
        label: "held",
        box: rect,
        shape,
        anchor: { x, z },
      },
      issues,
    );
    if (!heldPlanFacts(ctx, box, shape, null, null, x, z, scratch, facts)) continue;
    decided++;
    const expected = factsOfIssues(issues);
    if (JSON.stringify(facts) !== JSON.stringify(expected))
      differing.push({ c, rect, facts, expected });
  }

  expect({ differing: differing.slice(0, 3), mostDecided: decided > CASES * 0.75 }).toEqual({
    differing: [],
    mostDecided: true,
  });
});
