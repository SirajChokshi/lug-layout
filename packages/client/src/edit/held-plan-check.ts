import {
  placementInRegion,
  placementIssues,
  type PlanIssue,
  type PlanRegionContext,
} from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import type { Placeable } from "./placeable.ts";
import { planFootprint, posedBox, type CarriedTrackSource } from "./placed-chunks.ts";
import { NO_HELD_PLAN_HINTS, type HeldPlanHint } from "./held-plan-hint.ts";
import { PlanShapes } from "./plan-shapes.ts";

const HELD_KEY = { chunkKey: -1, slot: -1 } as const;
const HELD_LABEL = "The held item";

interface HeldAt {
  readonly placeable: Placeable;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
  readonly regions: ReadonlyArray<PlanRegionContext>;
}

function sameHeld(a: HeldAt | null, b: HeldAt): boolean {
  return (
    a !== null &&
    a.placeable === b.placeable &&
    a.x === b.x &&
    a.z === b.z &&
    a.yPlates === b.yPlates &&
    a.rot === b.rot &&
    a.regions === b.regions
  );
}

function isOffTable(issue: PlanIssue): boolean {
  return issue.overhangMm > 0 || issue.entirelyOffTables || issue.offTableMm2 > 0;
}

function hintsOf(issues: ReadonlyArray<PlanIssue>): ReadonlyArray<HeldPlanHint> {
  let overhangMm = 0;
  let offTables = false;
  const kinds = new Set<HeldPlanHint["kind"]>();
  for (const issue of issues) {
    switch (issue.rule) {
      case "fit":
        if (!isOffTable(issue)) kinds.add("obstacle");
        else if (issue.entirelyOffTables) offTables = true;
        else overhangMm = Math.max(overhangMm, issue.overhangShownMm);
        break;
      case "seam":
        kinds.add("seam");
        break;
      case "reach":
        kinds.add("reach");
        break;
      case "crossesRegion":
        kinds.add("planEdge");
        break;
      default:
        break;
    }
  }
  const hints: HeldPlanHint[] = [];
  if (offTables) hints.push({ kind: "offTables" });
  else if (overhangMm > 0) hints.push({ kind: "overhang", mm: overhangMm });
  for (const kind of ["obstacle", "seam", "reach", "planEdge"] as const) {
    if (kinds.has(kind)) hints.push({ kind });
  }
  return hints.length === 0 ? NO_HELD_PLAN_HINTS : hints;
}

export class HeldPlanCheck {
  private readonly shapes = new PlanShapes();
  private checked: HeldAt | null = null;
  private hints: ReadonlyArray<HeldPlanHint> = NO_HELD_PLAN_HINTS;

  constructor(private readonly carriedTrack: CarriedTrackSource) {}

  hintsFor(held: HeldAt): ReadonlyArray<HeldPlanHint> {
    if (sameHeld(this.checked, held)) return this.hints;
    this.checked = held;
    this.hints = this.evaluate(held);
    return this.hints;
  }

  private evaluate(held: HeldAt): ReadonlyArray<HeldPlanHint> {
    const { placeable, x, z, yPlates, rot, regions } = held;
    if (regions.length === 0) return NO_HELD_PLAN_HINTS;
    const box = posedBox(placeable.box, x, z, yPlates * PLATE_LDU, rot);
    const { shape, carried } = planFootprint(placeable, held, this.carriedTrack, this.shapes);
    const issues: PlanIssue[] = [];
    for (const region of regions) {
      if (!placementInRegion(region.region, box)) continue;
      placementIssues(
        region,
        {
          key: HELD_KEY,
          ref: placeable.id,
          label: HELD_LABEL,
          box,
          shape,
          carried,
          anchor: { x, z },
        },
        issues,
      );
    }
    return hintsOf(issues);
  }
}
