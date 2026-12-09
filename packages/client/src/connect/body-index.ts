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
  type MateReport,
  type OverlapHit,
  type NearFootprints,
  type OwnerFilter,
  type OwnerSkip,
  type PairExcuse,
  type PartOverlaps,
  type PlacedPartIndex,
  type PlacedPartVisitor,
  type SnapMating,
  type TechnicSet,
  type VolumeHit,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { LayoutKernel } from "@brr/domain";
import { KernelBodyIndex } from "../layout/kernel-body-index.ts";
import { MateZones, copyBlocker, type OwnerOrder } from "./mate-zones.ts";
import type { PartBoxes } from "./part-boxes.ts";
import { placementBefore } from "./placement-order.ts";
import { CellBounds, PosedCells, TurnedGrids, placeCell } from "./posed-cells.ts";
import { StudClearance } from "./stud-clearance.ts";
import type { StudSolids } from "./stud-solids.ts";

export const NO_MOVING = -1;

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

export interface PairScans {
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

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const NOT_STANDING = -1;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const NO_RESTING_OWNERS: number[] = [];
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

interface PlacedBody {
  readonly boxes: PartBoxes;
  readonly technic: TechnicSet;
  readonly studs: StudSolids;
  readonly pose: LatticePose;
  readonly item: string;
}

export class TsBodyIndex implements IBodyIndex, PairScans {
  private readonly volumes = new VolumeIndex();
  private readonly grids = new TurnedGrids<CellVolumes>();
  private readonly bounds = new CellBounds();
  private readonly world = new PosedCells(0);
  private readonly oneCell = new PosedCells(1);
  private readonly slab = new SlabUnder();
  private readonly indexed = new Map<number, Indexed>();
  private readonly bodies = new Map<number, PlacedBody>();
  private readonly zones = new MateZones();
  private readonly clearance: StudClearance;
  private readonly held = new LazyHeld(new PosedCells(0));
  private readonly contact: VolumeHit = { owner: 0, instance: 0, bottomLdu: 0, topLdu: 0 };
  private withheld = NO_PLACEMENTS;
  private moving = NO_MOVING;
  private standing = NOT_STANDING;
  private leader = NO_MOVING;
  private naming: OverlapHit | null = null;
  private readonly isStanding = (owner: number): boolean => owner === this.standing;
  private restingMoving = NOT_STANDING;
  private restingOwners: number[] = NO_RESTING_OWNERS;
  private restingCount = 0;
  private readonly bystands = (owner: number): boolean =>
    owner === this.moving || (this.withheld.size > 0 && this.withheld.has(owner));
  private readonly exempt: OwnerFilter = (owner, cellX, cellZ, heldCell) =>
    this.bystands(owner) || this.zones.exempts(owner, cellX, cellZ, heldCell);
  private readonly ahead: OwnerOrder = (owner, than) => {
    const placed = this.placedBody(owner);
    const leader = this.placedBody(than);
    return placementBefore(placed.pose, placed.item, leader.pose, leader.item);
  };
  private readonly collectBlocker: OwnerFilter = (owner, cellX, cellZ) => {
    const hit = this.naming;
    if (hit === null || owner === hit.owner || owner === this.moving) return true;
    if (
      this.ahead(owner, this.leader) &&
      !(this.withheld.size > 0 && this.withheld.has(owner)) &&
      !this.zones.covers(owner, cellX, cellZ)
    ) {
      copyBlocker(owner, this.rival, hit);
      this.leader = owner;
    }
    return true;
  };
  private readonly rival: OverlapHit = {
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

  constructor(mating: SnapMating) {
    this.clearance = new StudClearance(mating);
  }

  private placedBody(owner: number): PlacedBody {
    const placed = this.bodies.get(owner);
    if (!placed) throw new RangeError(`placement ${owner} has volume but no body`);
    return placed;
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    const local = body.volumes;
    const world = this.world.place(local, pose);
    const bounds = this.bounds.measure(world);
    const yLdu = pose.yPlates * PLATE_LDU;
    const grid = this.grids.take(local, pose.rot, world, bounds, yLdu);
    const row = this.volumes.add(placement, grid, bounds.cellX0, bounds.cellZ0, yLdu);
    this.indexed.set(placement, { local, rot: pose.rot, row, grid });
    const { boxes, technic, studs } = body;
    this.bodies.set(placement, { boxes, technic, studs, pose, item });
    this.clearance.add(placement, studs, pose);
  }

  remove(placement: number): void {
    const indexed = this.indexed.get(placement);
    if (!indexed) throw new RangeError(`placement ${placement} has no volume`);
    this.volumes.remove(indexed.row);
    this.grids.release(indexed.local, indexed.rot, indexed.grid);
    this.indexed.delete(placement);
    this.bodies.delete(placement);
    this.clearance.remove(placement);
  }

  clear(): void {
    if (this.indexed.size > 0) {
      this.volumes.clear();
      this.grids.clear();
      this.indexed.clear();
      this.bodies.clear();
      this.clearance.clear();
    }
  }

  withhold(placements: ReadonlySet<number>): void {
    this.withheld = placements;
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    moving: number,
    out: OverlapHit,
  ): number {
    this.moving = moving;
    const one = this.oneCell;
    one.posedAs(held.local, held.pose);
    for (let h = 0; h < hints.length; h++) {
      const cell = hints[h] ?? NO_OVERLAP;
      if (cell < 0 || cell >= held.local.count) continue;
      placeCell(held.local, held.pose, cell, one, 0);
      if ((one.topLdu[0] ?? 0) <= (one.bottomLdu[0] ?? 0)) continue;
      const x = one.cellX[0] ?? 0;
      const z = one.cellZ[0] ?? 0;
      if (!this.volumes.firstOverlap(x, z, one, 0, this.bystands, out)) continue;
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
    moving: number,
    out: OverlapHit,
  ): boolean {
    this.moving = moving;
    return this.volumes.firstOverlap(cellX, cellZ, held.posed, heldCell, this.bystands, out);
  }

  collectZones(report: MateReport, body: SearchBody, pose: LatticePose): number {
    return this.zones.collect(report, body.boxes, body.technic, pose, this.bodies);
  }

  clearZones(): void {
    this.zones.clear();
  }

  firstZonedOverlap(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): number {
    this.moving = moving;
    const held = this.held.as(body.volumes, pose);
    const uncovered = firstOverlapFrom(held.posed, this.volumes, this.exempt, out, NO_OVERLAP);
    if (uncovered !== NO_OVERLAP) return uncovered;
    return this.zones.firstOverlap(this, held, out);
  }

  nameBlocker(
    body: SearchBody,
    pose: LatticePose,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): void {
    this.moving = moving;
    const held = this.held.as(body.volumes, pose);
    if (this.zones.covers(out.owner, out.cellX, out.cellZ)) {
      this.zones.leastOverlapAt(this, held, heldCell, this.ahead, out);
      return;
    }
    this.leader = out.owner;
    this.naming = out;
    try {
      this.volumes.firstOverlap(
        out.cellX,
        out.cellZ,
        held.posed,
        heldCell,
        this.collectBlocker,
        this.rival,
      );
    } finally {
      this.naming = null;
    }
  }

  pushesIn(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): boolean {
    this.moving = moving;
    return this.clearance.pushesIn(
      body.studs,
      body.volumes,
      pose,
      this,
      this.bodies,
      this.bystands,
      this.ahead,
      out,
    );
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

interface ReplayedBody {
  readonly body: SearchBody;
  readonly pose: LatticePose;
  readonly item: string;
}

export class BodyIndex implements IBodyIndex {
  private inner: IBodyIndex;
  private placed: Map<number, ReplayedBody> | null = new Map();
  private withheld = NO_PLACEMENTS;
  private kernelled = false;

  constructor(private readonly mating: SnapMating) {
    this.inner = new TsBodyIndex(mating);
  }

  get onKernel(): boolean {
    return this.kernelled;
  }

  useKernel(kernel: LayoutKernel): void {
    if (this.placed === null) return;
    const inner = new KernelBodyIndex(kernel, this.mating);
    for (const [placement, { body, pose, item }] of this.placed) {
      inner.add(placement, body, pose, item);
    }
    inner.withhold(this.withheld);
    this.inner = inner;
    this.placed = null;
    this.kernelled = true;
  }

  withoutKernel(): void {
    this.placed = null;
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    this.placed?.set(placement, {
      body,
      pose: { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot },
      item,
    });
    this.inner.add(placement, body, pose, item);
  }

  remove(placement: number): void {
    this.placed?.delete(placement);
    this.inner.remove(placement);
  }

  clear(): void {
    this.placed?.clear();
    this.inner.clear();
  }

  withhold(placements: ReadonlySet<number>): void {
    this.withheld = placements;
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
