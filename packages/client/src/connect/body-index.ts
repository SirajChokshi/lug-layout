import type {
  CellVolumes,
  LatticePose,
  LayoutKernel,
  MateReport,
  NearFootprints,
  OverlapHit,
  OwnerFilter,
  OwnerSkip,
  PartOverlaps,
  PlacedPartIndex,
  PlacedPartVisitor,
  SnapMating,
  TechnicSet,
} from "@brr/domain";
import { KernelBodyIndex } from "../layout/kernel-body-index.ts";
import { layoutEngineMissing } from "../layout/layout-engine-missing.ts";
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
  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    moving: number,
    out: OverlapHit,
  ): number;
  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): boolean;
  collectZones(report: MateReport, body: SearchBody, pose: LatticePose): number;
  clearZones(): void;
  firstZonedOverlap(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): number;
  nameBlocker(
    body: SearchBody,
    pose: LatticePose,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): void;
  pushesIn(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): boolean;
  restingOn(held: HeldCells, moving: number): number[];
  restingOnInto(held: HeldCells, moving: number, out: number[]): number;
  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean;
  overlappingParts(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void;
  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void;
  footprintsMeeting(
    cellX0: number,
    cellZ0: number,
    cellX1: number,
    cellZ1: number,
    skip: OwnerSkip,
    out: NearFootprints,
  ): void;
}

export class HeldPartIndex implements PlacedPartIndex {
  constructor(
    private readonly bodies: IBodyIndex,
    private readonly held: HeldCells,
  ) {}

  overlappingParts(
    cellX: number,
    cellZ: number,
    _posed: CellVolumes,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void {
    this.bodies.overlappingParts(this.held, cellX, cellZ, heldCell, ignore, out);
  }

  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void {
    this.bodies.placedPartsAt(cellX, cellZ, heldCell, ignore, out);
  }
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
  private installed: KernelBodyIndex | null = null;

  constructor(private readonly mating: SnapMating) {}

  useKernel(kernel: LayoutKernel): void {
    this.installed = new KernelBodyIndex(kernel, this.mating);
  }

  private get inner(): KernelBodyIndex {
    return this.installed ?? layoutEngineMissing();
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    this.inner.add(placement, body, pose, item);
  }

  remove(placement: number): void {
    this.inner.remove(placement);
  }

  clear(): void {
    this.installed?.clear();
  }

  withhold(placements: ReadonlySet<number>): void {
    this.inner.withhold(placements);
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    moving: number,
    out: OverlapHit,
  ): number {
    return this.inner.firstOverlapAtHints(held, hints, moving, out);
  }

  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): boolean {
    return this.inner.firstOverlapAt(held, cellX, cellZ, heldCell, moving, out);
  }

  collectZones(report: MateReport, body: SearchBody, pose: LatticePose): number {
    return this.inner.collectZones(report, body, pose);
  }

  clearZones(): void {
    this.inner.clearZones();
  }

  firstZonedOverlap(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): number {
    return this.inner.firstZonedOverlap(body, pose, moving, out);
  }

  nameBlocker(
    body: SearchBody,
    pose: LatticePose,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): void {
    this.inner.nameBlocker(body, pose, heldCell, moving, out);
  }

  pushesIn(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): boolean {
    return this.inner.pushesIn(body, pose, moving, out);
  }

  restingOn(held: HeldCells, moving: number): number[] {
    return this.inner.restingOn(held, moving);
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    return this.inner.restingOnInto(held, moving, out);
  }

  overlappingParts(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void {
    this.inner.overlappingParts(held, cellX, cellZ, heldCell, ignore, out);
  }

  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void {
    this.inner.placedPartsAt(cellX, cellZ, heldCell, ignore, out);
  }

  footprintsMeeting(
    cellX0: number,
    cellZ0: number,
    cellX1: number,
    cellZ1: number,
    skip: OwnerSkip,
    out: NearFootprints,
  ): void {
    this.inner.footprintsMeeting(cellX0, cellZ0, cellX1, cellZ1, skip, out);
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
