import type { LayoutKernel } from "../layout-kernel.ts";
import type { TechnicSet } from "../technic-fit.ts";
import type { CellVolumes } from "../volume-index.ts";
import type { LatticePose } from "./candidate-poses.ts";
import type { SnapMating } from "./mating.ts";
import { KernelBodyIndex } from "../layout/kernel-body-index.ts";
import type { PartBoxes } from "./part-boxes.ts";
import type { PosedCells } from "./posed-cells.ts";
import type { StudSolids } from "./stud-solids.ts";

export interface SearchBody {
  readonly volumes: CellVolumes;
  readonly boxes: PartBoxes;
  readonly technic: TechnicSet;
  readonly studs: StudSolids;
}

export interface HeldCells {
  readonly local: CellVolumes;
  readonly pose: LatticePose;
  readonly posed: CellVolumes;
}

export type TableCellCovered = (cellX: number, cellZ: number) => boolean;

export interface IBodyIndex {
  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void;
  remove(placement: number): void;
  clear(): void;
  withhold(placements: ReadonlySet<number>): void;
  checkIndex(): KernelBodyIndex;
  restingOn(held: HeldCells, moving: number): number[];
  restingOnInto(held: HeldCells, moving: number, out: number[]): number;
  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean;
}

export class LazyHeld implements HeldCells {
  local: CellVolumes;
  private readonly at = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private fresh = false;

  constructor(private readonly scratch: PosedCells) {
    this.local = scratch;
  }

  get pose(): LatticePose {
    return this.at;
  }

  get posed(): CellVolumes {
    if (!this.fresh) {
      this.scratch.place(this.local, this.at);
      this.fresh = true;
    }
    return this.scratch;
  }

  as(local: CellVolumes, pose: LatticePose): this {
    this.local = local;
    this.at.x = pose.x;
    this.at.z = pose.z;
    this.at.yPlates = pose.yPlates;
    this.at.rot = pose.rot;
    this.fresh = false;
    return this;
  }
}

export class PartlyPosedHeld implements HeldCells {
  local: CellVolumes;
  private readonly at = { x: 0, z: 0, yPlates: 0, rot: 0 };

  constructor(readonly posed: PosedCells) {
    this.local = posed;
  }

  get pose(): LatticePose {
    return this.at;
  }

  as(local: CellVolumes, pose: LatticePose): this {
    this.local = local;
    this.at.x = pose.x;
    this.at.z = pose.z;
    this.at.yPlates = pose.yPlates;
    this.at.rot = pose.rot;
    return this;
  }
}

export class BodyIndex implements IBodyIndex {
  private readonly inner: KernelBodyIndex;

  constructor(kernel: LayoutKernel, mating: SnapMating) {
    this.inner = new KernelBodyIndex(kernel, mating);
  }

  checkIndex(): KernelBodyIndex {
    return this.inner;
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    this.inner.add(placement, body, pose, item);
  }

  remove(placement: number): void {
    this.inner.remove(placement);
  }

  clear(): void {
    this.inner.clear();
  }

  withhold(placements: ReadonlySet<number>): void {
    this.inner.withhold(placements);
  }

  restingOn(held: HeldCells, moving: number): number[] {
    return this.inner.restingOn(held, moving);
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    return this.inner.restingOnInto(held, moving, out);
  }

  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean {
    return this.inner.standsOnTable(held, standing, tableLdu, covered);
  }
}
