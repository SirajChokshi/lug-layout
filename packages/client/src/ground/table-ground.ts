import { NO_ROW } from "@brr/domain";
import { CHUNK_LDU, lduFromMm, STUD_LDU } from "@brr/math";
import {
  SCENE_BACKEND,
  type GroundRect,
  type GroundSettings,
  type GroundUnderlay,
  type ISceneBackend,
} from "@brr/render";
import type { TablePlane } from "@brr/schema/bundle";
import { inject, injectable } from "inversify";
import { DEFAULT_TABLE_HEIGHT_MM, type IPlanService } from "../plan/plan-service.ts";
import { PLAN_SERVICE } from "../tokens.ts";

export interface DisplayStyle {
  readonly showStage: boolean;
  readonly skirtSrgb: number | null;
}

export interface GroundView {
  readonly showGrid: boolean;
  readonly display: DisplayStyle;
}

export const DEFAULT_DISPLAY: DisplayStyle = { showStage: true, skirtSrgb: null };

export interface ITableGround {
  view(): GroundView;
  subscribe(listener: () => void): () => void;
  lay(tablePlane: TablePlane): void;
  holdEmpty(footprints: ReadonlyArray<GroundRect>): void;
  setShowGrid(show: boolean): void;
  setDisplay(display: DisplayStyle): void;
  setUnderlay(underlay: GroundUnderlay | null): void;
  topHit(ray: Float64Array): number;
  stage(): GroundRect | null;
  emptyWorldStage(): GroundRect;
}

const STAGE_BORDER_STUDS = 8;
export const STAGE_BORDER_LDU = STAGE_BORDER_STUDS * STUD_LDU;
export const TWO_CHUNKS_SQUARE: GroundRect = {
  minX: -CHUNK_LDU,
  minZ: -CHUNK_LDU,
  maxX: CHUNK_LDU,
  maxZ: CHUNK_LDU,
};

function emptyStageAround(footprints: ReadonlyArray<GroundRect>): GroundRect {
  const bounds = new Bounds();
  for (const { minX, minZ, maxX, maxZ } of footprints) {
    const half = Math.max(maxX - minX, maxZ - minZ) / 2;
    bounds.take(-half, -half, half, half);
  }
  const around = bounds.bordered();
  if (around === null) return TWO_CHUNKS_SQUARE;
  const reach = Math.max(CHUNK_LDU, around.maxX, around.maxZ);
  return { minX: -reach, minZ: -reach, maxX: reach, maxZ: reach };
}

class Bounds {
  minX = Number.POSITIVE_INFINITY;
  minZ = Number.POSITIVE_INFINITY;
  maxX = Number.NEGATIVE_INFINITY;
  maxZ = Number.NEGATIVE_INFINITY;

  take(minX: number, minZ: number, maxX: number, maxZ: number): void {
    if (!Number.isFinite(minX + minZ + maxX + maxZ)) return;
    this.minX = Math.min(this.minX, minX);
    this.minZ = Math.min(this.minZ, minZ);
    this.maxX = Math.max(this.maxX, maxX);
    this.maxZ = Math.max(this.maxZ, maxZ);
  }

  bordered(): GroundRect | null {
    if (this.minX > this.maxX) return null;
    return {
      minX: Math.floor(this.minX / STUD_LDU) * STUD_LDU - STAGE_BORDER_LDU,
      minZ: Math.floor(this.minZ / STUD_LDU) * STUD_LDU - STAGE_BORDER_LDU,
      maxX: Math.ceil(this.maxX / STUD_LDU) * STUD_LDU + STAGE_BORDER_LDU,
      maxZ: Math.ceil(this.maxZ / STUD_LDU) * STUD_LDU + STAGE_BORDER_LDU,
    };
  }
}

function covers(rect: GroundRect, x: number, z: number): boolean {
  return x >= rect.minX && x <= rect.maxX && z >= rect.minZ && z <= rect.maxZ;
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
    a.underlay === b.underlay &&
    sameRect(a.table, b.table) &&
    a.skirtSrgb === b.skirtSrgb
  );
}

@injectable()
export class TableGround implements ITableGround {
  private readonly listeners = new Set<() => void>();
  private state: GroundView = { showGrid: true, display: DEFAULT_DISPLAY };
  private topYLdu: number | null = null;
  private shown: GroundSettings | null = null;
  private emptyStage: GroundRect = TWO_CHUNKS_SQUARE;
  private stageRectShown: GroundRect | null = null;
  private underlay: GroundUnderlay | null = null;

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

  holdEmpty(footprints: ReadonlyArray<GroundRect>): void {
    this.emptyStage = emptyStageAround(footprints);
    this.draw();
  }

  setDisplay(display: DisplayStyle): void {
    const held = this.state.display;
    if (display.showStage === held.showStage && display.skirtSrgb === held.skirtSrgb) return;
    this.state = { ...this.state, display };
    this.draw();
    for (const listener of this.listeners) listener();
  }

  setShowGrid(show: boolean): void {
    if (show === this.state.showGrid) return;
    this.state = { ...this.state, showGrid: show };
    this.draw();
  }

  setUnderlay(underlay: GroundUnderlay | null): void {
    this.underlay = underlay;
    this.draw();
  }

  topHit(ray: Float64Array): number {
    const topYLdu = this.topYLdu;
    const dirY = ray[4] ?? 0;
    if (topYLdu === null || !(dirY < 0)) return Number.POSITIVE_INFINITY;
    const t = (topYLdu - (ray[1] ?? 0)) / dirY;
    if (!(t >= 0)) return Number.POSITIVE_INFINITY;
    const x = (ray[0] ?? 0) + (ray[3] ?? 0) * t;
    const z = (ray[2] ?? 0) + (ray[5] ?? 0) * t;
    return this.topCovers(x, z) ? t : Number.POSITIVE_INFINITY;
  }

  private topCovers(x: number, z: number): boolean {
    const table = this.stageRectShown;
    return table ? covers(table, x, z) : false;
  }

  stage(): GroundRect | null {
    return this.stageRectShown;
  }

  emptyWorldStage(): GroundRect {
    return this.emptyStage;
  }

  private stageRect(): GroundRect {
    const bounds = new Bounds();
    const view = this.plans.placements();
    for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
      bounds.take(view.minX(row), view.minZ(row), view.maxX(row), view.maxZ(row));
    }
    for (const region of this.plans.tableRegions()) {
      for (const { surface } of region.tables) {
        bounds.take(surface.minX, surface.minZ, surface.maxX, surface.maxZ);
      }
    }
    return bounds.bordered() ?? this.emptyStage;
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
    const stage = this.stageRect();
    this.stageRectShown = stage;
    const { display } = this.state;
    const ground: GroundSettings = {
      topYLdu,
      floorYLdu: topYLdu - lduFromMm(this.planTableHeightMm() ?? DEFAULT_TABLE_HEIGHT_MM),
      grid: this.state.showGrid,
      table: display.showStage ? stage : null,
      ...(display.skirtSrgb === null ? {} : { skirtSrgb: display.skirtSrgb }),
    };
    const settings: GroundSettings =
      this.underlay === null ? ground : { ...ground, underlay: this.underlay };
    if (sameSettings(settings, this.shown)) return;
    this.shown = settings;
    this.backend.setGround(settings);
    for (const listener of this.listeners) listener();
  }
}
