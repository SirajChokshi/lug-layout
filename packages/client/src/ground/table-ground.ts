import { CHUNK_LDU, lduFromMm, STUD_LDU } from "@brr/math";
import {
  SCENE_BACKEND,
  type GroundRect,
  type GroundSettings,
  type ISceneBackend,
} from "@brr/render";
import type { TablePlane } from "@brr/schema/bundle";
import { inject, injectable } from "inversify";
import { placementsBox } from "../plan/placements-box.ts";
import { DEFAULT_TABLE_HEIGHT_MM, type IPlanService } from "../plan/plan-service.ts";
import { PLAN_SERVICE } from "../tokens.ts";

export interface GroundView {
  readonly showGrid: boolean;
}

export interface ITableGround {
  view(): GroundView;
  subscribe(listener: () => void): () => void;
  lay(tablePlane: TablePlane): void;
  fit(): void;
  setShowGrid(show: boolean): void;
}

const TABLE_BORDER_STUDS = 8;
const TABLE_BORDER_LDU = TABLE_BORDER_STUDS * STUD_LDU;
const EMPTY_WORLD_TABLE: GroundRect = {
  minX: -CHUNK_LDU,
  minZ: -CHUNK_LDU,
  maxX: CHUNK_LDU,
  maxZ: CHUNK_LDU,
};

function studsDown(ldu: number): number {
  return Math.floor(ldu / STUD_LDU) * STUD_LDU;
}

function studsUp(ldu: number): number {
  return Math.ceil(ldu / STUD_LDU) * STUD_LDU;
}

function union(a: GroundRect, b: GroundRect): GroundRect {
  return {
    minX: Math.min(a.minX, b.minX),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

function sameRect(a: GroundRect | null, b: GroundRect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.minX === b.minX && a.minZ === b.minZ && a.maxX === b.maxX && a.maxZ === b.maxZ;
}

function sameSettings(a: GroundSettings, b: GroundSettings | null): boolean {
  return (
    b !== null &&
    a.topYLdu === b.topYLdu &&
    a.floorYLdu === b.floorYLdu &&
    a.grid === b.grid &&
    sameRect(a.table, b.table)
  );
}

@injectable()
export class TableGround implements ITableGround {
  private readonly listeners = new Set<() => void>();
  private state: GroundView = { showGrid: true };
  private topYLdu: number | null = null;
  private fitted: GroundRect = EMPTY_WORLD_TABLE;
  private shown: GroundSettings | null = null;

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: Pick<ISceneBackend, "setGround">,
    @inject(PLAN_SERVICE) private readonly plans: IPlanService,
  ) {
    plans.subscribe(() => this.draw());
  }

  view(): GroundView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  lay(tablePlane: TablePlane): void {
    this.topYLdu = -tablePlane.depthBelowTopLdu;
    this.draw();
  }

  fit(): void {
    this.fitted = this.laidFootprint() ?? EMPTY_WORLD_TABLE;
    this.draw();
  }

  setShowGrid(show: boolean): void {
    if (show === this.state.showGrid) return;
    this.state = { showGrid: show };
    this.draw();
    for (const listener of this.listeners) listener();
  }

  private laidFootprint(): GroundRect | null {
    const box = placementsBox(this.plans.placements());
    if (!box) return null;
    const { minX, minZ, maxX, maxZ } = box;
    if (![minX, minZ, maxX, maxZ].every(Number.isFinite)) return null;
    return {
      minX: studsDown(minX) - TABLE_BORDER_LDU,
      minZ: studsDown(minZ) - TABLE_BORDER_LDU,
      maxX: studsUp(maxX) + TABLE_BORDER_LDU,
      maxZ: studsUp(maxZ) + TABLE_BORDER_LDU,
    };
  }

  private planTableHeightMm(): number | null {
    const regions = this.plans.plans();
    const active = this.plans.activePlanId();
    const tabled =
      regions.find((plan) => plan.id === active && plan.footprint.tables.length > 0) ??
      regions.find((plan) => plan.footprint.tables.length > 0);
    return tabled?.footprint.tables[0]?.heightMm ?? null;
  }

  private draw(): void {
    const topYLdu = this.topYLdu;
    if (topYLdu === null) return;
    const planTableHeightMm = this.planTableHeightMm();
    const laid = this.laidFootprint();
    const settings: GroundSettings = {
      topYLdu,
      floorYLdu: topYLdu - lduFromMm(planTableHeightMm ?? DEFAULT_TABLE_HEIGHT_MM),
      grid: this.state.showGrid,
      table: planTableHeightMm !== null ? null : laid ? union(this.fitted, laid) : this.fitted,
    };
    if (sameSettings(settings, this.shown)) return;
    this.shown = settings;
    this.backend.setGround(settings);
  }
}
