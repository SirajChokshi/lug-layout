import type {
  CellVolumes,
  LatticePose,
  LayoutKernel,
  NearFootprints,
  OverlapHit,
  OwnerFilter,
  OwnerSkip,
  PairExcuse,
  PartOverlaps,
  PlacedPartIndex,
  PlacedPartVisitor,
} from "@brr/domain";
import { layoutEngineMissing } from "../layout/layout-engine-missing.ts";
import { KernelBodyIndex } from "./kernel-body-index.ts";
import type { PosedCells } from "./posed-cells.ts";

export interface HeldCells {
  readonly local: CellVolumes;
  readonly pose: LatticePose;
  readonly posed: CellVolumes;
}

export type TableCellCovered = (cellX: number, cellZ: number) => boolean;

export interface ZoneCovers {
  covers(owner: number, cellX: number, cellZ: number): boolean;
  exempts(owner: number, cellX: number, cellZ: number, heldCell: number): boolean;
  coverRects(): Int32Array;
  defer(owner: number, cellX: number, cellZ: number, heldCell: number): void;
}

export interface BodyExemptions {
  readonly moving: number;
  readonly withheld: ReadonlySet<number>;
  readonly zones: ZoneCovers;
}

export interface IBodyIndex {
  add(placement: number, local: CellVolumes, pose: LatticePose): void;
  remove(placement: number): void;
  clear(): void;
  firstOverlapFrom(held: HeldCells, exempt: BodyExemptions, out: OverlapHit): number;
  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    exempt: BodyExemptions,
    out: OverlapHit,
  ): number;
  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: OverlapHit,
  ): boolean;
  firstUnexcusedOverlap(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    owner: number,
    excuse: PairExcuse,
    out: OverlapHit,
  ): boolean;
  firstUnexcusedOverlapExcept(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    excuse: PairExcuse,
    out: OverlapHit,
  ): boolean;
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

export class LiveExemptions implements BodyExemptions {
  constructor(
    private readonly movingOf: () => number,
    private readonly withheldOf: () => ReadonlySet<number>,
    readonly zones: ZoneCovers,
  ) {}

  get moving(): number {
    return this.movingOf();
  }

  get withheld(): ReadonlySet<number> {
    return this.withheldOf();
  }
}

export class BodyIndex implements IBodyIndex {
  private installed: KernelBodyIndex | null = null;

  useKernel(kernel: LayoutKernel): void {
    this.installed = new KernelBodyIndex(kernel);
  }

  private get inner(): KernelBodyIndex {
    return this.installed ?? layoutEngineMissing();
  }

  add(placement: number, local: CellVolumes, pose: LatticePose): void {
    this.inner.add(placement, local, pose);
  }

  remove(placement: number): void {
    this.inner.remove(placement);
  }

  clear(): void {
    this.installed?.clear();
  }

  firstOverlapFrom(held: HeldCells, exempt: BodyExemptions, out: OverlapHit): number {
    return this.inner.firstOverlapFrom(held, exempt, out);
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    exempt: BodyExemptions,
    out: OverlapHit,
  ): number {
    return this.inner.firstOverlapAtHints(held, hints, exempt, out);
  }

  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: OverlapHit,
  ): boolean {
    return this.inner.firstOverlapAt(held, cellX, cellZ, heldCell, ignore, out);
  }

  firstUnexcusedOverlap(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    owner: number,
    excuse: PairExcuse,
    out: OverlapHit,
  ): boolean {
    return this.inner.firstUnexcusedOverlap(held, cellX, cellZ, heldCell, owner, excuse, out);
  }

  firstUnexcusedOverlapExcept(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    excuse: PairExcuse,
    out: OverlapHit,
  ): boolean {
    return this.inner.firstUnexcusedOverlapExcept(
      held,
      cellX,
      cellZ,
      heldCell,
      ignore,
      excuse,
      out,
    );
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
