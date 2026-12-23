import { pose16, zeta16, type Pose16 } from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import {
  PLAN_ASK_FINDINGS,
  PLAN_MEETS_TABLE,
  PLAN_TRACK_CROSSES_PLAN_EDGE,
  PLAN_TRACK_CROSSES_SEAM,
  PLAN_TRACK_OFF_TABLES,
  PLAN_TRACK_OUT_OF_REACH,
  PLAN_TRACK_OVER_OBSTACLE,
  PLAN_TRACK_OVERHANGS,
} from "../layout-kernel.ts";
import type { PlanRegion } from "./plan-region.ts";
import {
  placementIssues,
  regionContext,
  type PlanIssue,
  type PlanPlacement,
  type PlanRegionContext,
} from "./plan-rules.ts";
import { OutlineEdges, TrackOutline } from "./track-outline.ts";

const kernel = freshLayoutKernel();
const TABLE_MM = 400;
const ROOM_MM = 1200;
const LENGTH_STUDS = 16;
const SPAN_STUDS = 25;
const TURNS = 16;
const FLAG_OF: Partial<Record<PlanIssue["rule"], number>> = {
  crossesRegion: PLAN_TRACK_CROSSES_PLAN_EDGE,
  fit: PLAN_TRACK_OVER_OBSTACLE,
  trackSeam: PLAN_TRACK_CROSSES_SEAM,
  reach: PLAN_TRACK_OUT_OF_REACH,
};

const units = (ldu: number) => ldu * OUTLINE_UNITS_PER_LDU;
const STRAIGHT = new OutlineEdges([
  [
    [units(-9), units(-80)],
    [units(329), units(-80)],
    [units(329), units(80)],
    [units(-9), units(80)],
  ],
]);
const ENDS = [
  pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 8),
  pose16(zeta16([BigInt(LENGTH_STUDS), 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0),
];

const straightAt = (x: number, z: number, heading = 0) =>
  pose16(zeta16([BigInt(x), 0n, 0n, 0n, BigInt(z), 0n, 0n, 0n]), heading);
const rect = (x: number, z: number, width: number, depth: number) => ({ x, z, width, depth });

function plan(rooms: PlanRegion["footprint"]["rooms"], roomDepthMm: number): PlanRegion {
  return {
    id: "plan",
    name: "Club room",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: {
      roomWidthMm: 2 * TABLE_MM,
      roomDepthMm,
      rooms,
      tables: [0, 1].map((t) => ({
        id: `t${t}`,
        number: t + 1,
        name: `Table ${t + 1}`,
        rect: rect(t * TABLE_MM, 0, TABLE_MM, TABLE_MM),
        heightMm: 750,
      })),
      obstacles: [{ id: "p", name: "Pillar", kind: "pillar", rect: rect(80, 80, 64, 64) }],
      aisles: [],
    },
    maxOverhangMm: 0,
    maxReachMm: 160,
  };
}

const PLANS = {
  "no room drawn, so no walls": plan([], TABLE_MM),
  "a room of two rectangles": plan(
    [
      { id: "a", name: "Hall", rect: rect(0, 0, TABLE_MM, ROOM_MM) },
      { id: "b", name: "Wing", rect: rect(TABLE_MM, 0, TABLE_MM, TABLE_MM + 80) },
    ],
    ROOM_MM,
  ),
};

function ruleFlags(issues: ReadonlyArray<PlanIssue>): number {
  return issues.reduce((flags, issue) => {
    if (issue.rule !== "trackOffTable") return flags | (FLAG_OF[issue.rule] ?? 0);
    return flags | (issue.entirelyOffTables ? PLAN_TRACK_OFF_TABLES : PLAN_TRACK_OVERHANGS);
  }, 0);
}

function poses(): ReadonlyArray<Pose16> {
  const found: Pose16[] = [];
  for (let heading = 0; heading < TURNS; heading++) {
    for (let x = -SPAN_STUDS; x <= 4 * SPAN_STUDS; x += 5) {
      for (let z = -SPAN_STUDS; z <= 3 * SPAN_STUDS; z += 5) {
        found.push(straightAt(x, z, heading));
      }
    }
  }
  return found;
}

function boxOf({ minX, minZ, maxX, maxZ }: TrackOutline): PlanPlacement["box"] {
  return { minX: minX + 1, minZ: minZ + 1, maxX: maxX - 1, maxZ: maxZ - 1 };
}

function judged(context: PlanRegionContext, pose: Pose16): { warned: number; listed: number } {
  const outline = new TrackOutline(STRAIGHT, pose, ENDS);
  const box = boxOf(outline);
  kernel.trackPlanOpen([outline.kernelOutline()], 1, 1, [context], PLAN_ASK_FINDINGS);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  kernel.trackPlanFloats.set([box.minX, box.minZ, box.maxX, box.maxZ], kernel.trackPlanPieceFloat);
  const warned = (kernel.trackPlanRun()[0] ?? 0) & ~PLAN_MEETS_TABLE;
  const issues: PlanIssue[] = [];
  placementIssues(
    context,
    {
      key: { chunkKey: 0, slot: 0 },
      ref: "straight",
      label: "straight",
      box,
      outline,
    },
    issues,
  );
  return { warned, listed: ruleFlags(issues) };
}

it.each(Object.entries(PLANS))(
  "moved laid track is warned of exactly what the plan's rows then say of it: %s",
  (_name, region) => {
    const context = regionContext(region, { kernel });
    const differ: string[] = [];
    let seen = 0;
    for (const pose of poses()) {
      const { warned, listed } = judged(context, pose);
      seen |= listed;
      if (warned !== listed) {
        differ.push(`${pose.position.join(",")} at ${pose.heading}: ${warned} for ${listed}`);
      }
    }
    expect(differ).toEqual([]);
    expect(seen & PLAN_TRACK_CROSSES_PLAN_EDGE).toBe(
      region.footprint.rooms.length > 0 ? PLAN_TRACK_CROSSES_PLAN_EDGE : 0,
    );
  },
);

it("a joiner tongue through a room's wall crosses the plan's edge", () => {
  const context = regionContext(PLANS["a room of two rectangles"], { kernel });
  expect(judged(context, straightAt(0, 5)).listed & PLAN_TRACK_CROSSES_PLAN_EDGE).not.toBe(0);
  expect(judged(context, straightAt(1, 5)).listed & PLAN_TRACK_CROSSES_PLAN_EDGE).toBe(0);
});

it("track wholly within reach by the rounded end of an aisle isn't out of reach", () => {
  const room = plan([], TABLE_MM);
  const [table] = room.footprint.tables;
  if (table === undefined) throw new Error("the plan has no table");
  const region: PlanRegion = {
    ...room,
    footprint: {
      ...room.footprint,
      roomWidthMm: 2960,
      roomDepthMm: 2560,
      tables: [{ ...table, rect: rect(400, 0, 2560, 2560) }],
      obstacles: [],
      aisles: [{ id: "crew", name: "Crew", rect: rect(0, 0, 400, 1024), side: "crew" }],
    },
    maxReachMm: 750,
  };
  const context = regionContext(region, { kernel });
  expect(judged(context, straightAt(56, 215)).listed).toBe(0);
  expect(judged(context, straightAt(57, 215)).listed).toBe(PLAN_TRACK_OUT_OF_REACH);
});
