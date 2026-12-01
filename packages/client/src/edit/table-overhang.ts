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

const BOUND_MARGIN_LDU = 1;
const LOCAL_MIN_X = 0;
const LOCAL_MIN_Z = 1;
const LOCAL_MAX_X = 2;
const LOCAL_MAX_Z = 3;

export class TableOverhang {
  private tables: PlanRegionContext | null = null;
  private changes = 0;
  private readonly scratch = new CoverageScratch();
  private readonly box = new Float64Array(BOX_STRIDE);
  private readonly bound = new Float64Array(BOX_STRIDE);
  private readonly localBounds = new Map<number, Float64Array>();

  constructor(private readonly outlineAt: OutlineAt) {}

  get version(): number {
    return this.changes;
  }

  aim(tables: PlanRegionContext | null): boolean {
    if (tables === this.tables) return false;
    this.tables = tables;
    this.changes++;
    return true;
  }

  overhangs(box: WorldBox, catalogIndex: number, pose: Pose16): boolean {
    const tables = this.tables;
    if (tables === null) return false;
    const at = this.box;
    at[BOX_MIN_X] = box.minX;
    at[BOX_MIN_Y] = box.minY;
    at[BOX_MIN_Z] = box.minZ;
    at[BOX_MAX_X] = box.maxX;
    at[BOX_MAX_Y] = box.maxY;
    at[BOX_MAX_Z] = box.maxZ;
    if (!placementInside(tables, at, 0)) return false;
    if (this.boundOnTables(tables, catalogIndex, pose)) return false;
    return trackOffTables(tables, at, 0, this.outlineAt(catalogIndex, pose), this.scratch);
  }

  private boundOnTables(tables: PlanRegionContext, catalogIndex: number, pose: Pose16): boolean {
    const local = this.localBound(catalogIndex, pose.heading);
    const { x, z } = zeta16ToStuds(pose.position);
    const bound = this.bound;
    bound[BOX_MIN_X] = x * STUD_LDU + (local[LOCAL_MIN_X] ?? Number.NaN) - BOUND_MARGIN_LDU;
    bound[BOX_MIN_Z] = z * STUD_LDU + (local[LOCAL_MIN_Z] ?? Number.NaN) - BOUND_MARGIN_LDU;
    bound[BOX_MAX_X] = x * STUD_LDU + (local[LOCAL_MAX_X] ?? Number.NaN) + BOUND_MARGIN_LDU;
    bound[BOX_MAX_Z] = z * STUD_LDU + (local[LOCAL_MAX_Z] ?? Number.NaN) + BOUND_MARGIN_LDU;
    return uncoveredPieces(tables.coverage, bound, 0, this.scratch) === 0;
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
