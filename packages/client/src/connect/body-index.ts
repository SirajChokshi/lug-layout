import {
  CELL_BOX_INTS,
  HEIGHT_BOX_INTS,
  NO_OVERLAP,
  NO_PART_INSTANCE,
  VolumeIndex,
  firstOverlapFrom,
  type CellParts,
  type CellVolumes,
  type FootprintGrid,
  type LatticePose,
  type OverlapHit,
  type NearFootprints,
  type OwnerFilter,
  type OwnerSkip,
  type PairExcuse,
  type PartOverlaps,
  type PlacedPartIndex,
  type PlacedPartVisitor,
  type VolumeHit,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { LayoutKernel } from "@brr/domain";
import { KernelBodyIndex } from "./kernel-body-index.ts";
import { CellBounds, PosedCells, TurnedGrids, placeCell } from "./posed-cells.ts";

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

function exemptFilter(exempt: BodyExemptions): OwnerFilter {
  return (owner, cellX, cellZ, heldCell) =>
    owner === exempt.moving ||
    (exempt.withheld.size > 0 && exempt.withheld.has(owner)) ||
    exempt.zones.exempts(owner, cellX, cellZ, heldCell);
}

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const NOT_STANDING = -1;
const NO_RESTING_OWNERS: number[] = [];
const NOTHING_EXEMPT: OwnerFilter = () => false;
const BOX_X1 = 2;
const BOX_Z1 = 3;
const BOTTOM = 0;
const TOP = 1;

class SlabUnder implements CellVolumes {
  readonly count = 1;
  readonly cellX = new Int32Array(1);
  readonly cellZ = new Int32Array(1);
  readonly bottomLdu = new Int32Array(1);
  readonly topLdu = new Int32Array(1);
  readonly partsAt = new Int32Array(1);
  readonly turn = 0;
  readonly sixteenthsUp = 0;
  private readonly heightBox = new Int32Array(HEIGHT_BOX_INTS);
  readonly parts: CellParts;

  constructor() {
    const cellBox = new Int16Array(CELL_BOX_INTS);
    cellBox[BOX_X1] = CELL_SIXTEENTHS;
    cellBox[BOX_Z1] = CELL_SIXTEENTHS;
    this.parts = {
      start: Int32Array.of(0, 1),
      instance: Int32Array.of(NO_PART_INSTANCE),
      cellBox,
      heightBox: this.heightBox,
    };
  }

  under(cellX: number, cellZ: number, bottomLdu: number): this {
    this.cellX[0] = cellX;
    this.cellZ[0] = cellZ;
    this.bottomLdu[0] = bottomLdu - 1;
    this.topLdu[0] = bottomLdu;
    this.heightBox[BOTTOM] = (bottomLdu - 1) * SIXTEENTHS_PER_LDU;
    this.heightBox[TOP] = bottomLdu * SIXTEENTHS_PER_LDU;
    return this;
  }
}

interface Indexed {
  readonly local: CellVolumes;
  readonly rot: number;
  readonly row: number;
  readonly grid: FootprintGrid;
}

export class TsBodyIndex implements IBodyIndex {
  private readonly volumes = new VolumeIndex();
  private readonly grids = new TurnedGrids<CellVolumes>();
  private readonly bounds = new CellBounds();
  private readonly world = new PosedCells(0);
  private readonly oneCell = new PosedCells(1);
  private readonly slab = new SlabUnder();
  private readonly indexed = new Map<number, Indexed>();
  private readonly contact: VolumeHit = { owner: 0, instance: 0, bottomLdu: 0, topLdu: 0 };
  private standing = NOT_STANDING;
  private readonly isStanding = (owner: number): boolean => owner === this.standing;
  private restingMoving = NOT_STANDING;
  private restingOwners: number[] = NO_RESTING_OWNERS;
  private restingCount = 0;
  private filtered: BodyExemptions | null = null;
  private filter: OwnerFilter = NOTHING_EXEMPT;
  private readonly standingHit: OverlapHit = {
    owner: 0,
    instance: 0,
    bottomLdu: 0,
    topLdu: 0,
    cellX: 0,
    cellZ: 0,
    candidateInstance: 0,
    candidateBottomLdu: 0,
    candidateTopLdu: 0,
  };

  add(placement: number, local: CellVolumes, pose: LatticePose): void {
    const world = this.world.place(local, pose);
    const bounds = this.bounds.measure(world);
    const yLdu = pose.yPlates * PLATE_LDU;
    const grid = this.grids.take(local, pose.rot, world, bounds, yLdu);
    const row = this.volumes.add(placement, grid, bounds.cellX0, bounds.cellZ0, yLdu);
    this.indexed.set(placement, { local, rot: pose.rot, row, grid });
  }

  remove(placement: number): void {
    const indexed = this.indexed.get(placement);
    if (!indexed) throw new RangeError(`placement ${placement} has no volume`);
    this.volumes.remove(indexed.row);
    this.grids.release(indexed.local, indexed.rot, indexed.grid);
    this.indexed.delete(placement);
  }

  clear(): void {
    if (this.indexed.size > 0) {
      this.volumes.clear();
      this.grids.clear();
      this.indexed.clear();
    }
  }

  firstOverlapFrom(held: HeldCells, exempt: BodyExemptions, out: OverlapHit): number {
    return firstOverlapFrom(held.posed, this.volumes, this.filterOf(exempt), out, NO_OVERLAP);
  }

  private filterOf(exempt: BodyExemptions): OwnerFilter {
    if (exempt !== this.filtered) {
      this.filtered = exempt;
      this.filter = exemptFilter(exempt);
    }
    return this.filter;
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    exempt: BodyExemptions,
    out: OverlapHit,
  ): number {
    const one = this.oneCell;
    one.posedAs(held.local, held.pose);
    const ignore = this.filterOf(exempt);
    for (let h = 0; h < hints.length; h++) {
      const cell = hints[h] ?? NO_OVERLAP;
      if (cell < 0 || cell >= held.local.count) continue;
      placeCell(held.local, held.pose, cell, one, 0);
      if ((one.topLdu[0] ?? 0) <= (one.bottomLdu[0] ?? 0)) continue;
      const x = one.cellX[0] ?? 0;
      const z = one.cellZ[0] ?? 0;
      if (!this.volumes.firstOverlap(x, z, one, 0, ignore, out)) continue;
      out.cellX = x;
      out.cellZ = z;
      return cell;
    }
    return NO_OVERLAP;
  }

  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: OverlapHit,
  ): boolean {
    return this.volumes.firstOverlap(cellX, cellZ, held.posed, heldCell, ignore, out);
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
    return this.volumes.firstUnexcusedOverlap(
      cellX,
      cellZ,
      held.posed,
      heldCell,
      owner,
      excuse,
      out,
    );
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
    return this.volumes.firstUnexcusedOverlapExcept(
      cellX,
      cellZ,
      held.posed,
      heldCell,
      ignore,
      excuse,
      out,
    );
  }

  overlappingParts(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void {
    this.volumes.overlappingParts(cellX, cellZ, held.posed, heldCell, ignore, out);
  }

  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void {
    this.volumes.placedPartsAt(cellX, cellZ, heldCell, ignore, out);
  }

  footprintsMeeting(
    cellX0: number,
    cellZ0: number,
    cellX1: number,
    cellZ1: number,
    skip: OwnerSkip,
    out: NearFootprints,
  ): void {
    this.volumes.footprintsMeeting(cellX0, cellZ0, cellX1, cellZ1, skip, out);
  }

  restingOn(held: HeldCells, moving: number): number[] {
    const owners: number[] = [];
    this.restingOnInto(held, moving, owners);
    return owners;
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    const placed = held.posed;
    this.restingMoving = moving;
    this.restingOwners = out;
    this.restingCount = 0;
    try {
      for (let c = 0; c < placed.count; c++) {
        if ((placed.topLdu[c] ?? 0) <= (placed.bottomLdu[c] ?? 0)) continue;
        const x = placed.cellX[c] ?? 0;
        const z = placed.cellZ[c] ?? 0;
        while (this.volumes.firstContactBelow(x, z, placed, c, this.restingPassed, this.contact)) {
          out[this.restingCount++] = this.contact.owner;
        }
      }
    } finally {
      this.restingOwners = NO_RESTING_OWNERS;
    }
    return this.restingCount;
  }

  private readonly restingPassed = (owner: number): boolean => {
    if (owner === this.restingMoving) return true;
    for (let i = 0; i < this.restingCount; i++) if (this.restingOwners[i] === owner) return true;
    return false;
  };

  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean {
    const world = held.posed;
    this.standing = standing;
    try {
      for (let c = 0; c < world.count; c++) {
        const bottom = world.bottomLdu[c] ?? 0;
        if (bottom > tableLdu || (world.topLdu[c] ?? 0) <= bottom) continue;
        const x = world.cellX[c] ?? 0;
        const z = world.cellZ[c] ?? 0;
        if (covered(x, z)) continue;
        const slab = this.slab.under(x, z, bottom);
        if (!this.volumes.firstOverlap(x, z, slab, 0, this.isStanding, this.standingHit)) {
          return true;
        }
      }
      return false;
    } finally {
      this.standing = NOT_STANDING;
    }
  }
}

interface PlacedBody {
  readonly local: CellVolumes;
  readonly pose: LatticePose;
}

export class BodyIndex implements IBodyIndex {
  private inner: IBodyIndex = new TsBodyIndex();
  private placed: Map<number, PlacedBody> | null = new Map();
  private kernelled = false;

  get onKernel(): boolean {
    return this.kernelled;
  }

  useKernel(kernel: LayoutKernel): void {
    if (this.placed === null) return;
    const inner = new KernelBodyIndex(kernel);
    for (const [placement, { local, pose }] of this.placed) inner.add(placement, local, pose);
    this.inner = inner;
    this.placed = null;
    this.kernelled = true;
  }

  withoutKernel(): void {
    this.placed = null;
  }

  add(placement: number, local: CellVolumes, pose: LatticePose): void {
    this.placed?.set(placement, {
      local,
      pose: { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot },
    });
    this.inner.add(placement, local, pose);
  }

  remove(placement: number): void {
    this.placed?.delete(placement);
    this.inner.remove(placement);
  }

  clear(): void {
    this.placed?.clear();
    this.inner.clear();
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
