import {
  BOX_MAX_X,
  BOX_MAX_Y,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Y,
  BOX_MIN_Z,
  BOX_STRIDE,
  CoverageScratch,
  placementInside,
  trackOffTables,
  uncoveredPieces,
  type PlanRegionContext,
  type TrackOutline,
} from "@brr/domain";
import {
  POSE16_IDENTITY,
  STUD_LDU,
  ZETA16_ORDER,
  normalizeHeading16,
  pose16,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import type { WorldBox } from "@brr/render";

export type OutlineAt = (catalogIndex: number, pose: Pose16) => TrackOutline;

const NO_REGIONS: ReadonlyArray<PlanRegionContext> = [];
const BOUND_MARGIN_LDU = 1;
const LOCAL_MIN_X = 0;
const LOCAL_MIN_Z = 1;
const LOCAL_MAX_X = 2;
const LOCAL_MAX_Z = 3;

export class TableOverhang {
  private regions: ReadonlyArray<PlanRegionContext> = NO_REGIONS;
  private changes = 0;
  private readonly scratch = new CoverageScratch();
  private readonly box = new Float64Array(BOX_STRIDE);
  private readonly bound = new Float64Array(BOX_STRIDE);
  private boundFor: Pose16 | null = null;
  private readonly localBounds = new Map<number, Float64Array>();

  constructor(private readonly outlineAt: OutlineAt) {}

  get version(): number {
    return this.changes;
  }

  get active(): boolean {
    return this.regions.length > 0;
  }

  aim(regions: ReadonlyArray<PlanRegionContext>): boolean {
    if (regions === this.regions) return false;
    this.regions = regions;
    this.changes++;
    return true;
  }

  onOneTable(box: WorldBox): boolean {
    const { regions } = this;
    if (regions.length === 0) return true;
    for (const region of regions) {
      for (const { surface } of region.tables) {
        if (surface.minX > box.minX || box.maxX > surface.maxX) continue;
        if (surface.minZ <= box.minZ && box.maxZ <= surface.maxZ) return true;
      }
    }
    return false;
  }

  overhangs(box: WorldBox, catalogIndex: number, pose: Pose16): boolean {
    const { regions } = this;
    const at = this.box;
    at[BOX_MIN_X] = box.minX;
    at[BOX_MIN_Y] = box.minY;
    at[BOX_MIN_Z] = box.minZ;
    at[BOX_MAX_X] = box.maxX;
    at[BOX_MAX_Y] = box.maxY;
    at[BOX_MAX_Z] = box.maxZ;
    this.boundFor = null;
    let outline: TrackOutline | null = null;
    for (let r = 0; r < regions.length; r++) {
      const region = regions[r];
      if (region === undefined || !placementInside(region, at, 0)) continue;
      if (this.boundOnTables(region, catalogIndex, pose)) continue;
      outline ??= this.outlineAt(catalogIndex, pose);
      if (trackOffTables(region, at, 0, outline, this.scratch)) return true;
    }
    return false;
  }

  private boundOnTables(region: PlanRegionContext, catalogIndex: number, pose: Pose16): boolean {
    const bound = this.bound;
    if (this.boundFor !== pose) {
      const local = this.localBound(catalogIndex, pose.heading);
      const { x, z } = zeta16ToStuds(pose.position);
      bound[BOX_MIN_X] = x * STUD_LDU + (local[LOCAL_MIN_X] ?? Number.NaN) - BOUND_MARGIN_LDU;
      bound[BOX_MIN_Z] = z * STUD_LDU + (local[LOCAL_MIN_Z] ?? Number.NaN) - BOUND_MARGIN_LDU;
      bound[BOX_MAX_X] = x * STUD_LDU + (local[LOCAL_MAX_X] ?? Number.NaN) + BOUND_MARGIN_LDU;
      bound[BOX_MAX_Z] = z * STUD_LDU + (local[LOCAL_MAX_Z] ?? Number.NaN) + BOUND_MARGIN_LDU;
      this.boundFor = pose;
    }
    return uncoveredPieces(region.coverage, bound, 0, this.scratch) === 0;
  }

  private localBound(catalogIndex: number, heading: number): Float64Array {
    const turned = normalizeHeading16(heading);
    const key = catalogIndex * ZETA16_ORDER + turned;
    const known = this.localBounds.get(key);
    if (known) return known;
    const outline = this.outlineAt(catalogIndex, pose16(POSE16_IDENTITY.position, turned));
    const bound = Float64Array.of(outline.minX, outline.minZ, outline.maxX, outline.maxZ);
    this.localBounds.set(key, bound);
    return bound;
  }
}
