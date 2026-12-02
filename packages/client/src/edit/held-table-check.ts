import {
  BOX_STRIDE,
  CoverageScratch,
  HELD_ACROSS_SEAM,
  HELD_OFF_TABLES,
  heldPlacementWarnings,
  type CarriedTrack,
  type PlanRegionContext,
} from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { posedBodyBox, writePosedBox, type CarriedTrackParts } from "./placed-chunks.ts";
import type { Placeable } from "./placeable.ts";
import { PlanShapes } from "./plan-shapes.ts";

export interface TableWarnings {
  readonly offTables: boolean;
  readonly acrossSeam: boolean;
}

export interface HeldPose {
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly yPlates: number;
}

export type CarriedTrackAt = (
  placeable: Placeable,
  pose: Pick<HeldPose, "x" | "z" | "rot">,
) => CarriedTrackParts | null;

const NO_INSTANCES: ReadonlySet<number> = new Set();

export const NO_TABLE_WARNINGS: TableWarnings = { offTables: false, acrossSeam: false };

const WARNINGS: ReadonlyArray<TableWarnings> = [
  NO_TABLE_WARNINGS,
  { offTables: true, acrossSeam: false },
  { offTables: false, acrossSeam: true },
  { offTables: true, acrossSeam: true },
];

function warningsOf(flags: number): TableWarnings {
  return WARNINGS[flags & (HELD_OFF_TABLES | HELD_ACROSS_SEAM)] ?? NO_TABLE_WARNINGS;
}

export class HeldTableCheck {
  private readonly scratch = new CoverageScratch();
  private readonly shapes = new PlanShapes();
  private readonly box = new Float64Array(BOX_STRIDE);
  private lastRegions: ReadonlyArray<PlanRegionContext> | null = null;
  private lastPlaceable: Placeable | null = null;
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  private lastRot = Number.NaN;
  private lastYPlates = Number.NaN;
  private lastFlags = 0;

  constructor(
    private readonly regions: () => ReadonlyArray<PlanRegionContext>,
    private readonly carriedAt: CarriedTrackAt,
  ) {}

  of(placeable: Placeable, pose: HeldPose): TableWarnings {
    return warningsOf(this.flagsOf(placeable, pose));
  }

  ofAll(
    models: ReadonlyArray<{ readonly placeable: Placeable; readonly pose: HeldPose }>,
  ): TableWarnings {
    let flags = 0;
    for (const { placeable, pose } of models) flags |= this.flagsOf(placeable, pose);
    return warningsOf(flags);
  }

  private flagsOf(placeable: Placeable, pose: HeldPose): number {
    const regions = this.regions();
    if (regions.length === 0) return 0;
    if (this.unchanged(regions, placeable, pose)) return this.lastFlags;
    const yLdu = pose.yPlates * PLATE_LDU;
    const parts = this.carriedAt(placeable, pose);
    const carried: CarriedTrack | null =
      parts === null
        ? null
        : {
            outlines: parts.outlines,
            bodyBox: posedBodyBox(placeable.partBoxes, pose, yLdu, parts.instances),
          };
    const held = {
      box: writePosedBox(placeable.box, pose, yLdu, this.box),
      shape: this.shapes.of(placeable, pose.rot, parts?.instances ?? NO_INSTANCES),
      anchorX: pose.x,
      anchorZ: pose.z,
      carried,
    };
    let flags = 0;
    for (const region of regions) flags |= heldPlacementWarnings(region, held, this.scratch);
    this.remember(regions, placeable, pose, flags);
    return flags;
  }

  private unchanged(
    regions: ReadonlyArray<PlanRegionContext>,
    placeable: Placeable,
    pose: HeldPose,
  ): boolean {
    return (
      regions === this.lastRegions &&
      placeable === this.lastPlaceable &&
      pose.x === this.lastX &&
      pose.z === this.lastZ &&
      pose.rot === this.lastRot &&
      pose.yPlates === this.lastYPlates
    );
  }

  private remember(
    regions: ReadonlyArray<PlanRegionContext>,
    placeable: Placeable,
    pose: HeldPose,
    flags: number,
  ): void {
    this.lastRegions = regions;
    this.lastPlaceable = placeable;
    this.lastX = pose.x;
    this.lastZ = pose.z;
    this.lastRot = pose.rot;
    this.lastYPlates = pose.yPlates;
    this.lastFlags = flags;
  }
}
