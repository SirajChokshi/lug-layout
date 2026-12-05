import {
  AXIS_FREE,
  GENDER_MALE,
  NO_PART_INSTANCE,
  VolumeIndex,
  axisDimension,
  axisSign,
  oppositeAxis,
  rotatedAxis,
  type CellVolumes,
  type FootprintGrid,
  type LatticePose,
  type ModelConnectors,
  type OverlapHit,
  type OwnerFilter,
  type PairExcuse,
  type SnapMating,
  type VolumeHit,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import { inject, injectable } from "inversify";
import { SNAP_MATING } from "../tokens.ts";
import { acrossU, acrossV, type ConnectorLines } from "./connector-lines.ts";
import { copyBlocker, type OwnerOrder } from "./mate-zones.ts";
import { posedBox } from "./part-boxes.ts";
import { CellBounds, PosedCells, TurnedGrids } from "./posed-cells.ts";
import { SOLID_FLOATS, type StudCells, type StudSolids } from "./stud-solids.ts";

export interface PlacedStuds {
  readonly studs: StudSolids;
  readonly pose: LatticePose;
}

export type Bystander = (owner: number) => boolean;

export interface IStudClearance {
  add(placement: number, studs: StudSolids, pose: LatticePose): void;
  remove(placement: number): void;
  clear(): void;
  pushesIn(
    studs: StudSolids,
    volumes: CellVolumes,
    pose: LatticePose,
    bodies: VolumeIndex,
    placed: ReadonlyMap<number, PlacedStuds>,
    bystander: Bystander,
    ahead: OwnerOrder,
    out: OverlapHit,
  ): boolean;
  restsOnTops(underside: CellVolumes, pose: LatticePose, ignore: OwnerFilter): boolean;
}

interface ReachRow {
  readonly row: number;
  readonly grid: FootprintGrid;
  readonly studs: StudSolids;
  readonly rot: number;
}

interface TopsRow {
  readonly row: number;
  readonly grid: FootprintGrid;
  readonly tops: StudCells;
  readonly rot: number;
}

const COORDINATES = 3;
const MAX = 3;
const X = 0;
const Y = 1;
const Z = 2;
const TURNS = 4;
const HELD_STUDS = 0;
const PLACED_STUDS = 1;
const NO_BYSTANDER: Bystander = () => false;
const NEVER_AHEAD: OwnerOrder = () => false;

function turnCos(rot: number): number {
  return isRot90(rot) ? rot90Cos(rot) : 1;
}

function turnSin(rot: number): number {
  return isRot90(rot) ? rot90Sin(rot) : 0;
}

function worldAxis(axis: number, rot: number): number {
  return axis === AXIS_FREE ? AXIS_FREE : rotatedAxis(axis, rot % TURNS);
}

function localAxis(axis: number, rot: number): number {
  return worldAxis(axis, (TURNS - (rot % TURNS)) % TURNS);
}

function gapTo(centre: number, lo: number, hi: number): number {
  return Math.max(lo - centre, 0, centre - hi);
}

function overlapsAlong(a: Float64Array, b: Float64Array, k: number): boolean {
  return Math.max(a[k] ?? 0, b[k] ?? 0) < Math.min(a[MAX + k] ?? 0, b[MAX + k] ?? 0);
}

function solidMeets(solid: Float64Array, axis: number, region: Float64Array): boolean {
  if (axis === AXIS_FREE) {
    return (
      overlapsAlong(solid, region, X) &&
      overlapsAlong(solid, region, Y) &&
      overlapsAlong(solid, region, Z)
    );
  }
  const along = axisDimension(axis);
  if (!overlapsAlong(solid, region, along)) return false;
  const u = acrossU(along);
  const v = acrossV(along);
  const radiusU = ((solid[MAX + u] ?? 0) - (solid[u] ?? 0)) / 2;
  const radiusV = ((solid[MAX + v] ?? 0) - (solid[v] ?? 0)) / 2;
  const gapU = gapTo((solid[u] ?? 0) + radiusU, region[u] ?? 0, region[MAX + u] ?? 0);
  const gapV = gapTo((solid[v] ?? 0) + radiusV, region[v] ?? 0, region[MAX + v] ?? 0);
  if (gapU >= radiusU || gapV >= radiusV) return false;
  return (
    gapU * gapU * radiusV * radiusV + gapV * gapV * radiusU * radiusU <
    radiusU * radiusU * radiusV * radiusV
  );
}

@injectable()
export class StudClearance implements IStudClearance, PairExcuse {
  private readonly reach = new VolumeIndex();
  private readonly rows = new Map<number, ReachRow>();
  private readonly grids = new TurnedGrids<StudSolids>();
  private readonly latticeTops = new VolumeIndex();
  private readonly topsRows = new Map<number, TopsRow>();
  private readonly topsGrids = new TurnedGrids<StudCells>();
  private readonly cells = new PosedCells(0);
  private readonly bounds = new CellBounds();
  private readonly solid = new Float64Array(SOLID_FLOATS);
  private readonly turned = new Int32Array(COORDINATES);
  private heldStuds: StudSolids | null = null;
  private heldPose: LatticePose | null = null;
  private placed: ReadonlyMap<number, PlacedStuds> | null = null;
  private pushing = HELD_STUDS;
  private bystander = NO_BYSTANDER;
  private ahead = NEVER_AHEAD;
  private leader = 0;
  private readonly rival: OverlapHit = {
    owner: 0,
    instance: NO_PART_INSTANCE,
    candidateInstance: NO_PART_INSTANCE,
    bottomLdu: 0,
    topLdu: 0,
    cellX: 0,
    cellZ: 0,
    candidateBottomLdu: 0,
    candidateTopLdu: 0,
  };

  private readonly contact: VolumeHit = {
    owner: 0,
    instance: NO_PART_INSTANCE,
    bottomLdu: 0,
    topLdu: 0,
  };

  private readonly notAheadOfLeader = (owner: number): boolean =>
    this.bystander(owner) || !this.ahead(owner, this.leader);

  constructor(@inject(SNAP_MATING) private readonly mating: SnapMating) {}

  add(placement: number, studs: StudSolids, pose: LatticePose): void {
    if (this.rows.has(placement) || this.topsRows.has(placement)) {
      throw new RangeError(`placement ${placement} already has studs`);
    }
    this.addTops(placement, studs.latticeTops, pose);
    if (studs.cells.count === 0) return;
    const world = this.cells.place(studs.cells, pose);
    const bounds = this.bounds.measure(world);
    const yLdu = pose.yPlates * PLATE_LDU;
    const grid = this.grids.take(studs, pose.rot, world, bounds, yLdu);
    const row = this.reach.add(placement, grid, bounds.cellX0, bounds.cellZ0, yLdu);
    this.rows.set(placement, { row, grid, studs, rot: pose.rot });
  }

  private addTops(placement: number, tops: StudCells, pose: LatticePose): void {
    if (tops.count === 0) return;
    const world = this.cells.place(tops, pose);
    const bounds = this.bounds.measure(world);
    const yLdu = pose.yPlates * PLATE_LDU;
    const grid = this.topsGrids.take(tops, pose.rot, world, bounds, yLdu);
    const row = this.latticeTops.add(placement, grid, bounds.cellX0, bounds.cellZ0, yLdu);
    this.topsRows.set(placement, { row, grid, tops, rot: pose.rot });
  }

  remove(placement: number): void {
    const tops = this.topsRows.get(placement);
    if (tops) {
      this.latticeTops.remove(tops.row);
      this.topsGrids.release(tops.tops, tops.rot, tops.grid);
      this.topsRows.delete(placement);
    }
    const placed = this.rows.get(placement);
    if (!placed) return;
    this.reach.remove(placed.row);
    this.grids.release(placed.studs, placed.rot, placed.grid);
    this.rows.delete(placement);
  }

  clear(): void {
    this.reach.clear();
    this.rows.clear();
    this.grids.clear();
    this.latticeTops.clear();
    this.topsRows.clear();
    this.topsGrids.clear();
  }

  pushesIn(
    studs: StudSolids,
    volumes: CellVolumes,
    pose: LatticePose,
    bodies: VolumeIndex,
    placed: ReadonlyMap<number, PlacedStuds>,
    bystander: Bystander,
    ahead: OwnerOrder,
    out: OverlapHit,
  ): boolean {
    this.heldStuds = studs;
    this.heldPose = pose;
    this.placed = placed;
    this.bystander = bystander;
    this.ahead = ahead;
    try {
      return (
        this.heldStudsPushIn(studs, pose, bodies, bystander, out) ||
        this.placedStudsPushIn(volumes, pose, bystander, out)
      );
    } finally {
      this.heldStuds = null;
      this.heldPose = null;
      this.placed = null;
      this.bystander = NO_BYSTANDER;
      this.ahead = NEVER_AHEAD;
    }
  }

  restsOnTops(underside: CellVolumes, pose: LatticePose, ignore: OwnerFilter): boolean {
    if (underside.count === 0) return false;
    const world = this.cells.place(underside, pose);
    for (let c = 0; c < world.count; c++) {
      const cellX = world.cellX[c] ?? 0;
      const cellZ = world.cellZ[c] ?? 0;
      if (
        this.latticeTops.firstContactBelow(cellX, cellZ, world, c, ignore, this.contact) ||
        this.reach.firstContactBelow(cellX, cellZ, world, c, ignore, this.contact)
      ) {
        return true;
      }
    }
    return false;
  }

  excuses(
    owner: number,
    heldInstance: number,
    placedInstance: number,
    region: Float64Array,
  ): boolean {
    const other = this.placed?.get(owner);
    const held = this.heldStuds;
    const pose = this.heldPose;
    if (!other) throw new RangeError(`placement ${owner} has volume but no studs`);
    if (!held || !pose) return false;
    if (this.pushing === HELD_STUDS) {
      return this.clearOrMated(held, heldInstance, pose, other.studs, other.pose, region);
    }
    return this.clearOrMated(other.studs, placedInstance, other.pose, held, pose, region);
  }

  private heldStudsPushIn(
    studs: StudSolids,
    pose: LatticePose,
    bodies: VolumeIndex,
    bystander: Bystander,
    out: OverlapHit,
  ): boolean {
    if (studs.cells.count === 0) return false;
    this.pushing = HELD_STUDS;
    const world = this.cells.place(studs.cells, pose);
    for (let e = 0; e < world.count; e++) {
      const cellX = world.cellX[e] ?? 0;
      const cellZ = world.cellZ[e] ?? 0;
      if (!bodies.firstUnexcusedOverlapExcept(cellX, cellZ, world, e, bystander, this, out)) {
        continue;
      }
      this.leastAt(bodies, cellX, cellZ, world, e, out);
      out.cellX = cellX;
      out.cellZ = cellZ;
      out.candidateInstance = studs.instance[out.candidateInstance] ?? NO_PART_INSTANCE;
      return true;
    }
    return false;
  }

  private placedStudsPushIn(
    volumes: CellVolumes,
    pose: LatticePose,
    bystander: Bystander,
    out: OverlapHit,
  ): boolean {
    if (this.rows.size === 0) return false;
    this.pushing = PLACED_STUDS;
    const world = this.cells.place(volumes, pose);
    for (let c = 0; c < world.count; c++) {
      if ((world.topLdu[c] ?? 0) <= (world.bottomLdu[c] ?? 0)) continue;
      const cellX = world.cellX[c] ?? 0;
      const cellZ = world.cellZ[c] ?? 0;
      if (!this.reach.firstUnexcusedOverlapExcept(cellX, cellZ, world, c, bystander, this, out)) {
        continue;
      }
      this.leastAt(this.reach, cellX, cellZ, world, c, out);
      out.cellX = cellX;
      out.cellZ = cellZ;
      const studs = this.placed?.get(out.owner)?.studs;
      out.instance = studs?.instance[out.instance] ?? NO_PART_INSTANCE;
      return true;
    }
    return false;
  }

  private leastAt(
    index: VolumeIndex,
    cellX: number,
    cellZ: number,
    world: CellVolumes,
    cell: number,
    out: OverlapHit,
  ): void {
    const rival = this.rival;
    this.leader = out.owner;
    while (
      index.firstUnexcusedOverlapExcept(
        cellX,
        cellZ,
        world,
        cell,
        this.notAheadOfLeader,
        this,
        rival,
      )
    ) {
      copyBlocker(rival.owner, rival, out);
      this.leader = rival.owner;
    }
  }

  private clearOrMated(
    studs: StudSolids,
    stud: number,
    pose: LatticePose,
    other: StudSolids,
    otherPose: LatticePose,
    region: Float64Array,
  ): boolean {
    posedBox(studs.solid, stud, pose, this.solid);
    const axis = worldAxis(studs.axis[stud] ?? AXIS_FREE, pose.rot);
    if (!solidMeets(this.solid, axis, region)) return true;
    return this.engagesOnLine(studs, stud, pose, other, otherPose);
  }

  private engagesOnLine(
    studs: StudSolids,
    stud: number,
    ownPose: LatticePose,
    other: StudSolids,
    otherPose: LatticePose,
  ): boolean {
    const model = studs.model;
    const lines = other.lines;
    for (let l = studs.lineStart[stud] ?? 0; l < (studs.lineStart[stud + 1] ?? 0); l++) {
      const k = studs.lineConnector[l] ?? 0;
      const axis = localAxis(worldAxis(model.axis[k] ?? AXIS_FREE, ownPose.rot), otherPose.rot);
      if (axis === AXIS_FREE) continue;
      this.originIn(model, k, ownPose, otherPose);
      const dimension = axisDimension(axis);
      const u = this.turned[acrossU(dimension)] ?? 0;
      const v = this.turned[acrossV(dimension)] ?? 0;
      const along = this.turned[dimension] ?? 0;
      for (let e = lines.first(dimension, u, v); lines.holds(e, dimension, u, v); e++) {
        if (this.engagesAt(model, k, axis, along, other.model, lines, e)) return true;
      }
    }
    return false;
  }

  private engagesAt(
    model: ModelConnectors,
    k: number,
    axis: number,
    along: number,
    otherModel: ModelConnectors,
    lines: ConnectorLines,
    entry: number,
  ): boolean {
    const c = lines.connector[entry] ?? 0;
    if (otherModel.gender[c] === model.gender[k]) return false;
    if (otherModel.axis[c] !== oppositeAxis(axis)) return false;
    const otherAlong = lines.along(entry);
    if (model.gender[k] === GENDER_MALE) {
      return this.mating.engages(
        model.shape[k] ?? 0,
        otherModel.shape[c] ?? 0,
        (otherAlong - along) * axisSign(axis),
      );
    }
    return this.mating.engages(
      otherModel.shape[c] ?? 0,
      model.shape[k] ?? 0,
      (along - otherAlong) * axisSign(oppositeAxis(axis)),
    );
  }

  private originIn(model: ModelConnectors, k: number, from: LatticePose, to: LatticePose): void {
    const at = k * COORDINATES;
    const x = model.origin[at + X] ?? 0;
    const y = model.origin[at + Y] ?? 0;
    const z = model.origin[at + Z] ?? 0;
    const fromCos = turnCos(from.rot);
    const fromSin = turnSin(from.rot);
    const worldX = fromCos * x + fromSin * z + (from.x - to.x) * SIXTEENTHS_PER_LDU;
    const worldZ = -fromSin * x + fromCos * z + (from.z - to.z) * SIXTEENTHS_PER_LDU;
    const toCos = turnCos(to.rot);
    const toSin = turnSin(to.rot);
    this.turned[X] = toCos * worldX - toSin * worldZ;
    this.turned[Y] = y + (from.yPlates - to.yPlates) * PLATE_LDU * SIXTEENTHS_PER_LDU;
    this.turned[Z] = toSin * worldX + toCos * worldZ;
  }
}
