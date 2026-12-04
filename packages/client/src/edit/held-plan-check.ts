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

const HINT_ORDER = ["obstacle", "seam", "reach", "planEdge"] as const;

type FlagHint = (typeof HINT_ORDER)[number];

class HintTally {
  overhangMm = 0;
  offTables = false;
  readonly flags = new Map<FlagHint, boolean>(HINT_ORDER.map((kind) => [kind, false]));

  clear(): void {
    this.overhangMm = 0;
    this.offTables = false;
    for (const kind of HINT_ORDER) this.flags.set(kind, false);
  }

  add(issue: PlanIssue): void {
    switch (issue.rule) {
      case "fit":
        if (!isOffTable(issue)) this.flags.set("obstacle", true);
        else if (issue.entirelyOffTables) this.offTables = true;
        else this.overhangMm = Math.max(this.overhangMm, issue.overhangShownMm);
        break;
      case "seam":
        this.flags.set("seam", true);
        break;
      case "reach":
        this.flags.set("reach", true);
        break;
      case "crossesRegion":
        this.flags.set("planEdge", true);
        break;
      default:
        break;
    }
  }

  sizeHint(): HeldPlanHint | null {
    if (this.offTables) return { kind: "offTables" };
    return this.overhangMm > 0 ? { kind: "overhang", mm: this.overhangMm } : null;
  }

  matches(hints: ReadonlyArray<HeldPlanHint>): boolean {
    let index = 0;
    const size = hints[index];
    if (this.offTables || this.overhangMm > 0) {
      if (size === undefined) return false;
      if (this.offTables ? size.kind !== "offTables" : size.kind !== "overhang") return false;
      if (size.kind === "overhang" && size.mm !== this.overhangMm) return false;
      index++;
    }
    for (const kind of HINT_ORDER) {
      if (this.flags.get(kind) !== true) continue;
      if (hints[index]?.kind !== kind) return false;
      index++;
    }
    return index === hints.length;
  }

  hints(): ReadonlyArray<HeldPlanHint> {
    const hints: HeldPlanHint[] = [];
    const size = this.sizeHint();
    if (size !== null) hints.push(size);
    for (const kind of HINT_ORDER) if (this.flags.get(kind) === true) hints.push({ kind });
    return hints.length === 0 ? NO_HELD_PLAN_HINTS : hints;
  }
}

export class HeldPlanCheck {
  private readonly shapes = new PlanShapes();
  private readonly issues: PlanIssue[] = [];
  private readonly tally = new HintTally();
  private checked: HeldAt | null = null;
  private hints: ReadonlyArray<HeldPlanHint> = NO_HELD_PLAN_HINTS;
  private before: ReadonlyArray<HeldPlanHint> = NO_HELD_PLAN_HINTS;

  constructor(private readonly carriedTrack: CarriedTrackSource) {}

  hintsFor(held: HeldAt): ReadonlyArray<HeldPlanHint> {
    if (sameHeld(this.checked, held)) return this.hints;
    this.checked = held;
    this.evaluate(held);
    const { tally } = this;
    if (tally.matches(this.hints)) return this.hints;
    const recalled = tally.matches(this.before) ? this.before : tally.hints();
    this.before = this.hints;
    this.hints = recalled;
    return recalled;
  }

  private evaluate(held: HeldAt): void {
    const { placeable, x, z, yPlates, rot, regions } = held;
    const { issues, tally } = this;
    issues.length = 0;
    tally.clear();
    if (regions.length === 0) return;
    const box = posedBox(placeable.box, x, z, yPlates * PLATE_LDU, rot);
    const { shape, carried } = planFootprint(placeable, held, this.carriedTrack, this.shapes);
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
    for (const issue of issues) tally.add(issue);
  }
}
