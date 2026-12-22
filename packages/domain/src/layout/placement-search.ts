import {
  BodyIndex,
  LazyHeld,
  type HeldCells,
  type SearchBody,
  type TableCellCovered,
} from "../connect/body-index.ts";
import { CandidatePoses, type LatticePose, type SnapWindow } from "../connect/candidate-poses.ts";
import { ConnectionSolver } from "../connect/connection-solver.ts";
import { Candidates, ConnectorBoxes } from "../connect/connector-boxes.ts";
import { AXIS_POS_Y, ConnectorTable } from "../connect/connector-table.ts";
import { FrozenTechnic } from "../connect/frozen-technic.ts";
import { REST_RESTS, REST_UNTOUCHED, type RestAnswer } from "../connect/kernel-rest-faces.ts";
import { MateReport, NO_PARTNER } from "../connect/mate-report.ts";
import { SnapMating } from "../connect/mating.ts";
import { ModelConnectors, type ModelTrackPiece } from "../connect/model-connectors.ts";
import { partBoxes } from "../connect/part-boxes.ts";
import { FrozenVolumes, type PlaceableColumns } from "../connect/placeable-volumes.ts";
import { placementBefore } from "../connect/placement-order.ts";
import { PosedCells, posedCellX, posedCellZ } from "../connect/posed-cells.ts";
import { ProposalProgress } from "../connect/proposal-progress.ts";
import { RestFaces } from "../connect/rest-faces.ts";
import { SnapShapes } from "../connect/snap-shapes.ts";
import { StudSolids, type StudSources } from "../connect/stud-solids.ts";
import type { PartInstances } from "../connect/submodel-frames.ts";
import { TrackEndFinder } from "../connect/track-end-finder.ts";
import { SOLVER_FAMILIES, TRACK_FAMILY, type LayoutKernel } from "../layout-kernel.ts";
import type { TrackEnd } from "../track/end-gaps.ts";
import { type CellVolumes, NO_PART_INSTANCE, type OverlapHit } from "../volume-index.ts";
import { PLATE_LDU } from "@brr/math";
import type { PartTechnic } from "@brr/schema/bundle";
import type { IHoleWorld } from "./kernel-hole-world.ts";
import { KernelPlacementCheck, PlacementCheckAnswer, copyHit } from "./kernel-placement-check.ts";
import { KernelPlacementWalk, registerSearch, type WalkScratch } from "./kernel-placement-walk.ts";
import { TrackNetworkService } from "./kernel-track-network-service.ts";

const EXTENT_X0 = 0;
const EXTENT_Z0 = 1;
const EXTENT_X1 = 2;
const EXTENT_Z1 = 3;
const EXTENT_INTS = 4;
const NO_PLACEMENT = -1;
const ANY_TABLE_Y_PLATES = 0;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
export const SETTLED_AT_ONCE = 0;

export type SearchStep = "settled" | "running" | "stale";

export type Footing = "mated" | "table" | "loose" | "tips" | "below-table" | "nothing";

export interface PlacementChoice {
  accepted: boolean;
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  votes: number;
  walked: number;
  footing: Footing;
  footedBy: number;
  readonly overlap: OverlapHit;
}

export type Stranding =
  | { readonly kind: "none" }
  | { readonly kind: "stranded"; readonly placement: number };

const NOT_STRANDED: Stranding = { kind: "none" };

export function placementChoice(): PlacementChoice {
  return {
    accepted: false,
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
    votes: 0,
    walked: 0,
    footing: "nothing",
    footedBy: NO_PLACEMENT,
    overlap: {
      owner: NO_PLACEMENT,
      instance: NO_PART_INSTANCE,
      candidateInstance: NO_PART_INSTANCE,
      bottomLdu: 0,
      topLdu: 0,
      cellX: 0,
      cellZ: 0,
      candidateBottomLdu: 0,
      candidateTopLdu: 0,
    },
  };
}

export type RestsOnTable = (placement: number) => boolean;

export interface PlacementBody extends SearchBody {
  readonly model: ModelConnectors;
  readonly volumes: FrozenVolumes;
}

export interface PlacementWindow extends SnapWindow {
  readonly radiusLdu: number;
  readonly firstTurn: number;
}

export type TableColumns = { readonly [K in keyof ConnectorTable]: ConnectorTable[K] };

export interface BodyFacts extends PlaceableColumns {
  readonly tables: ReadonlyArray<TableColumns | null>;
  readonly instances: PartInstances;
  readonly trackEnds: ReadonlyArray<TrackEnd>;
  readonly trackPieces: ReadonlyArray<ModelTrackPiece>;
  readonly partBoxes: ArrayLike<number>;
  readonly technic: ReadonlyArray<PartTechnic | null>;
  readonly studParts: StudSources["parts"];
  readonly primitiveBoxes: ReadonlyArray<Float64Array>;
}

function tableOf(table: TableColumns | null): ConnectorTable | null {
  if (table === null || table instanceof ConnectorTable) return table;
  const { shape, gender, source, status, origin, axis, axisFree, piece, originFree } = table;
  return new ConnectorTable(
    shape,
    gender,
    source,
    status,
    origin,
    axis,
    axisFree,
    piece,
    originFree,
    table.unreadable,
  );
}

interface Placed {
  readonly item: string;
  readonly body: PlacementBody;
  readonly model: ModelConnectors;
  readonly volumes: FrozenVolumes;
  readonly pose: LatticePose;
  readonly cellX0: number;
  readonly cellZ0: number;
  readonly cellX1: number;
  readonly cellZ1: number;
  readonly sequence: number;
}

function candidatesHold(candidates: Candidates, owner: number): boolean {
  for (let c = 0; c < candidates.count; c++) if (candidates.list[c] === owner) return true;
  return false;
}

function footprintsMeet(a: Placed, b: Placed): boolean {
  return (
    a.cellX0 <= b.cellX1 && b.cellX0 <= a.cellX1 && a.cellZ0 <= b.cellZ1 && b.cellZ0 <= a.cellZ1
  );
}

interface PosedConnectors {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
}

function asWhole(value: number): number {
  if (!Number.isInteger(value)) throw new RangeError(`${value} is not a whole number`);
  return value === 0 ? 0 : Math.trunc(value);
}

class Pose implements LatticePose {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;

  wholeFrom(from: LatticePose): this {
    this.x = asWhole(from.x);
    this.z = asWhole(from.z);
    this.yPlates = asWhole(from.yPlates);
    this.rot = asWhole(from.rot);
    return this;
  }
}

const FIXED_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };

export class PlacementSearch {
  readonly shapes: SnapShapes;
  readonly network: TrackNetworkService;
  readonly trackEnds: TrackEndFinder;
  readonly mates = new MateReport();
  readonly candidates = new CandidatePoses();
  private readonly solver: ConnectionSolver;
  private readonly bodies: BodyIndex;
  private readonly rests: RestFaces;
  private readonly placed = new Map<number, Placed>();
  private readonly fixed = new Map<number, PosedConnectors>();
  private readonly records: Array<Placed | undefined> = [];
  private readonly report = new MateReport();
  private readonly pluginMates = new MateReport();
  private readonly answer = new PlacementCheckAnswer();
  private checker: KernelPlacementCheck | null = null;
  private walker: KernelPlacementWalk | null = null;
  private readonly walkScratch: WalkScratch = {
    cursor: new MateReport(),
    at: new MateReport(),
    held: new CandidatePoses(),
    turned: new CandidatePoses(),
    progress: new ProposalProgress(),
  };
  private ticket = SETTLED_AT_ONCE;
  private flying = false;
  private flightRevision = 0;
  private flightOut: PlacementChoice | null = null;
  private edits = 0;
  private readonly scratch = new PosedCells(0);
  private readonly pose = new Pose();
  private readonly passedPose = new Pose();
  private readonly extent = new Int32Array(EXTENT_INTS);
  private withheld = NO_PLACEMENTS;
  private readonly withdrawing: Array<[number, PosedConnectors]> = [];
  private withdrawingCount = 0;
  private readonly rest: RestAnswer = { verdict: REST_UNTOUCHED, owners: [] };

  constructor(
    kernel: LayoutKernel,
    private readonly holes: IHoleWorld,
    private readonly now: () => number,
    readonly mating: SnapMating = new SnapMating(new SnapShapes()),
  ) {
    this.shapes = mating.shapes;
    this.network = new TrackNetworkService(kernel);
    this.trackEnds = new TrackEndFinder(this.network);
    this.solver = new ConnectionSolver(this.mating, SOLVER_FAMILIES, [this.trackEnds]);
    this.solver.useKernel(kernel);
    this.bodies = new BodyIndex(kernel, this.mating);
    this.rests = new RestFaces(kernel);
    this.network.onLaidChange(() => {
      this.edits++;
    });
  }

  private readonly heldCells = new LazyHeld(this.scratch);

  private held(local: CellVolumes, pose: LatticePose): HeldCells {
    return this.heldCells.as(local, pose);
  }

  private readonly restingPlaced: Array<Placed | undefined> = [];
  private readonly connectorBoxes = new ConnectorBoxes();
  private readonly strandCandidates = new Candidates();
  private readonly strandedResults: Array<Stranding | undefined> = [];
  private strandRemoved: ReadonlySet<number> = NO_PLACEMENTS;
  private strandReach = 0;
  private sequence = 0;

  private readonly requirePlaced = (placement: number): void => {
    if (!this.placed.has(placement) && !this.fixed.has(placement)) {
      throw new RangeError(`placement ${placement} is not placed`);
    }
  };

  private readonly withdrawRest = (placement: number): void => {
    if (this.records[placement]) this.rests.remove(placement);
  };

  private readonly restoreRest = (placement: number): void => {
    const placed = this.records[placement];
    if (placed) this.rests.insert(placed.volumes, placed.pose, placement);
  };

  private readonly collectStrandCandidates = (removed: number): void => {
    const removing = this.strandRemoved;
    const candidates = this.strandCandidates;
    const report = this.report;
    const fixed = this.fixed.get(removed);
    if (fixed) {
      this.solver.evaluate(fixed.model, FIXED_POSE, report);
    } else {
      this.connectorBoxes.collectReaching(removed, this.strandReach, removing, candidates);
      const placed = this.records[removed];
      if (placed) this.collectRestingOn(removed, placed, removing, candidates);
      if (!placed || placed.model.trackEndCount === 0) return;
      this.solver.familyMates(TRACK_FAMILY, placed.model, placed.pose, report);
    }
    for (let k = 0; k < report.count; k++) {
      this.connectorBoxes.collect(report.partner[k] ?? NO_PARTNER, removing, candidates);
    }
  };

  static readonly settledAtOnce = SETTLED_AT_ONCE;
  static readonly choice = placementChoice;
  static model(
    mating: SnapMating,
    parts: ReadonlyArray<TableColumns | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd>,
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
  ): ModelConnectors {
    return ModelConnectors.fromParts(parts.map(tableOf), instances, mating, trackEnds, trackPieces);
  }

  static body(mating: SnapMating, facts: BodyFacts): PlacementBody {
    const { instances, primitiveBoxes } = facts;
    const tables = facts.tables.map(tableOf);
    const model = PlacementSearch.model(
      mating,
      tables,
      instances,
      facts.trackEnds,
      facts.trackPieces,
    );
    const boxes = partBoxes(facts.partBoxes);
    return {
      model,
      volumes: FrozenVolumes.ofPlaceable(facts),
      boxes,
      technic: FrozenTechnic.ofParts(facts.technic, instances, boxes),
      studs: StudSolids.of({ instances, parts: facts.studParts, tables, primitiveBoxes, model }),
    };
  }

  add(placement: number, body: PlacementBody, pose: LatticePose, item: string): void {
    if (this.placed.has(placement))
      throw new RangeError(`placement ${placement} is already placed`);
    const { model, volumes } = body;
    const at: LatticePose = { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot };
    this.bodies.add(placement, body, at, item);
    this.edits++;
    this.solver.insert(model, at, placement);
    this.holes.insert(placement, model, at);
    this.connectorBoxes.add(placement, model, at);
    this.rests.insert(volumes, at, placement);
    this.posedExtent(volumes, at);
    const extent = this.extent;
    const placed: Placed = {
      item,
      body,
      model,
      volumes,
      pose: at,
      cellX0: extent[EXTENT_X0] ?? 0,
      cellZ0: extent[EXTENT_Z0] ?? 0,
      cellX1: extent[EXTENT_X1] ?? -1,
      cellZ1: extent[EXTENT_Z1] ?? -1,
      sequence: this.sequence++,
    };
    this.placed.set(placement, placed);
    while (this.records.length < placement) this.records.push(undefined);
    this.records[placement] = placed;
  }

  insertFixed(owner: number, model: ModelConnectors): void {
    if (this.fixed.has(owner)) throw new RangeError(`fixed connectors ${owner} are already in`);
    this.solver.insert(model, FIXED_POSE, owner);
    this.fixed.set(owner, { model, pose: FIXED_POSE });
    this.edits++;
  }

  removeFixed(owner: number): void {
    const fixed = this.fixed.get(owner);
    if (!fixed) throw new RangeError(`fixed connectors ${owner} aren't in`);
    this.solver.remove(fixed.model, FIXED_POSE, owner);
    this.fixed.delete(owner);
    this.edits++;
  }

  remove(placement: number): void {
    const placed = this.placed.get(placement);
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    this.bodies.remove(placement);
    this.edits++;
    this.rests.remove(placement);
    this.solver.remove(placed.model, placed.pose, placement);
    this.holes.remove(placement);
    this.connectorBoxes.remove(placement);
    this.placed.delete(placement);
    this.records[placement] = undefined;
  }

  clear(): void {
    if (this.placed.size > 0 || this.fixed.size > 0) {
      this.bodies.clear();
      this.solver.clear();
      this.holes.clear();
      this.rests.clear();
      this.connectorBoxes.clear();
      this.placed.clear();
      this.fixed.clear();
      this.edits++;
    }
    this.records.length = 0;
  }

  search(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void {
    const ticket = this.begin(body, window, tableYPlates, moving, out);
    if (ticket !== SETTLED_AT_ONCE) this.step(ticket, Number.POSITIVE_INFINITY);
  }

  begin(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number {
    this.cancel();
    const walker = this.walks();
    if (walker.aim(body, window, tableYPlates, moving ?? NO_PLACEMENT, this.edits, out)) {
      return SETTLED_AT_ONCE;
    }
    this.flying = true;
    this.flightRevision = this.edits;
    this.flightOut = out;
    return this.ticket;
  }

  advance(ticket: number, deadlineMs: number): SearchStep {
    const out = this.flown(ticket);
    if (!out) return "stale";
    return this.walks().advanceUntil(deadlineMs, out) === "settled"
      ? (this.cancel(), "settled")
      : "running";
  }

  step(ticket: number, budget: number): SearchStep {
    const out = this.flown(ticket);
    if (!out) return "stale";
    return this.walks().advance(budget, out) === "settled" ? (this.cancel(), "settled") : "running";
  }

  cancel(): void {
    this.flying = false;
    this.flightOut = null;
    this.ticket++;
  }

  private flown(ticket: number): PlacementChoice | null {
    if (ticket !== this.ticket || !this.flying) return null;
    if (this.flightRevision === this.edits) return this.flightOut;
    this.cancel();
    return null;
  }

  private atCursor(
    body: PlacementBody,
    window: LatticePose,
    tableYPlates: number,
    out: PlacementChoice,
  ): void {
    const pose = this.pose.wholeFrom(window);
    const answer = this.checks().run("cursor", body, pose, tableYPlates, NO_PLACEMENT, this.answer);
    this.chooseAt(out, pose, answer.votes);
    out.walked++;
    out.accepted = answer.accepted;
    out.footing = answer.footing;
    out.footedBy = answer.footedBy;
    if (answer.blocked) copyHit(answer.hit, out.overlap);
  }

  private walks(): KernelPlacementWalk {
    const index = this.bodies.checkIndex();
    let walker = this.walker;
    if (walker?.bodies !== index) {
      walker = new KernelPlacementWalk(
        index.kernel,
        this.solver,
        index,
        this.rests.kernel,
        this.holes,
        this.walkScratch,
        this.now,
      );
      this.walker = walker;
    }
    return walker;
  }

  private checks(): KernelPlacementCheck {
    const index = this.bodies.checkIndex();
    let checker = this.checker;
    if (checker?.bodies !== index) {
      checker = new KernelPlacementCheck(
        index.kernel,
        this.solver,
        index,
        this.rests.kernel,
        this.holes,
        this.pluginMates,
      );
      this.checker = checker;
    }
    return checker;
  }

  private posedExtent(volumes: FrozenVolumes, pose: LatticePose): void {
    const { minCellX: x0, minCellZ: z0, maxCellX: x1, maxCellZ: z1 } = volumes;
    const extent = this.extent;
    if (x1 < x0 || z1 < z0) {
      extent[EXTENT_X0] = 0;
      extent[EXTENT_Z0] = 0;
      extent[EXTENT_X1] = -1;
      extent[EXTENT_Z1] = -1;
      return;
    }
    const ax = posedCellX(x0, z0, pose);
    const az = posedCellZ(x0, z0, pose);
    const bx = posedCellX(x1, z1, pose);
    const bz = posedCellZ(x1, z1, pose);
    extent[EXTENT_X0] = Math.min(ax, bx);
    extent[EXTENT_Z0] = Math.min(az, bz);
    extent[EXTENT_X1] = Math.max(ax, bx);
    extent[EXTENT_Z1] = Math.max(az, bz);
  }

  evaluate(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    this.solver.evaluate(model, this.whole(pose), out);
  }

  private whole(pose: LatticePose): LatticePose {
    return pose instanceof Pose ? pose : this.passedPose.wholeFrom(pose);
  }

  bridgesChanged(): void {
    this.edits++;
  }

  revision(): number {
    return this.edits;
  }

  restingOn(volumes: CellVolumes, pose: LatticePose, moving: number | null): ReadonlyArray<number> {
    const owners = this.bodies.restingOn(this.held(volumes, pose), moving ?? NO_PLACEMENT);
    if (owners.length > 1) this.sortByPlacement(owners, owners.length);
    return owners;
  }

  restingOnInto(
    volumes: CellVolumes,
    pose: LatticePose,
    moving: number | null,
    out: number[],
  ): number {
    const count = this.bodies.restingOnInto(this.held(volumes, pose), moving ?? NO_PLACEMENT, out);
    if (count > 1) this.sortByPlacement(out, count);
    return count;
  }

  private sortByPlacement(owners: number[], count: number): void {
    const order = this.restingPlaced;
    for (let i = 0; i < count; i++) order[i] = this.records[owners[i] ?? NO_PLACEMENT];
    for (let i = 1; i < count; i++) {
      const owner = owners[i] ?? NO_PLACEMENT;
      const resting = order[i];
      if (resting === undefined) continue;
      let j = i - 1;
      for (; j >= 0 && this.restsBefore(resting, order[j]); j--) {
        owners[j + 1] = owners[j] ?? NO_PLACEMENT;
        order[j + 1] = order[j];
      }
      owners[j + 1] = owner;
      order[j + 1] = resting;
    }
    for (let i = 0; i < count; i++) order[i] = undefined;
  }

  private restsBefore(placed: Placed, other: Placed | undefined): boolean {
    return other !== undefined && placementBefore(placed.pose, placed.item, other.pose, other.item);
  }

  strandedByRemoval(placements: ReadonlySet<number>, restsOnTable: RestsOnTable): Stranding {
    placements.forEach(this.requirePlaced);
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const candidates = this.strandCandidates;
    candidates.count = 0;
    this.strandRemoved = placements;
    this.strandReach = this.solver.reach();
    this.connectorBoxes.beginCollecting();
    try {
      placements.forEach(this.collectStrandCandidates);
    } finally {
      this.strandRemoved = NO_PLACEMENTS;
    }
    let restsOnRemoved = 0;
    let held = 0;
    for (let c = 0; c < candidates.count; c++) {
      const other = candidates.list[c] ?? NO_PLACEMENT;
      const placed = this.records[other];
      if (!placed) continue;
      this.solver.evaluate(placed.model, placed.pose, this.report);
      if (this.report.count > 0 && this.matesOutside(placements)) continue;
      this.rests.rests(placed.volumes, placed.pose, other, this.rest);
      if (this.rest.verdict === REST_RESTS && !this.restOwnersAmong(placements)) continue;
      if (this.report.count === 0 && this.rest.verdict !== REST_RESTS) continue;
      if (this.rest.verdict === REST_RESTS) restsOnRemoved++;
      candidates.list[held++] = other;
    }
    candidates.count = held;
    if (restsOnRemoved > 0) placements.forEach(this.withdrawRest);
    let stranded = NO_PLACEMENT;
    let strandedPlaced: Placed | undefined;
    for (let c = 0; c < candidates.count; c++) {
      const other = candidates.list[c] ?? NO_PLACEMENT;
      const placed = this.records[other];
      if (!placed) continue;
      if (strandedPlaced !== undefined && !this.strandsBefore(placed, strandedPlaced)) continue;
      if (restsOnTable(other)) continue;
      if (restsOnRemoved > 0) {
        this.rests.rests(placed.volumes, placed.pose, other, this.rest);
        if (this.rest.verdict === REST_RESTS) continue;
      }
      stranded = other;
      strandedPlaced = placed;
    }
    if (restsOnRemoved > 0) placements.forEach(this.restoreRest);
    return stranded === NO_PLACEMENT ? NOT_STRANDED : this.strandedResult(stranded);
  }

  private collectRestingOn(
    removed: number,
    placed: Placed,
    removing: ReadonlySet<number>,
    candidates: Candidates,
  ): void {
    const records = this.records;
    for (let other = 0; other < records.length; other++) {
      const resting = records[other];
      if (!resting || removing.has(other) || !footprintsMeet(resting, placed)) continue;
      this.rests.rests(resting.volumes, resting.pose, other, this.rest);
      if (this.rest.verdict !== REST_RESTS || !this.rest.owners.includes(removed)) continue;
      if (!candidatesHold(candidates, other)) candidates.push(other);
    }
  }

  private restOwnersAmong(removed: ReadonlySet<number>): boolean {
    const owners = this.rest.owners;
    for (let o = 0; o < owners.length; o++) {
      if (removed.has(owners[o] ?? NO_PLACEMENT)) return true;
    }
    return false;
  }

  private matesOutside(removed: ReadonlySet<number>): boolean {
    const report = this.report;
    for (let k = 0; k < report.count; k++) {
      if (!removed.has(report.partner[k] ?? NO_PARTNER)) return true;
    }
    return false;
  }

  private strandsBefore(placed: Placed, other: Placed): boolean {
    if (placementBefore(placed.pose, placed.item, other.pose, other.item)) return true;
    if (placementBefore(other.pose, other.item, placed.pose, placed.item)) return false;
    return placed.sequence < other.sequence;
  }

  private strandedResult(placement: number): Stranding {
    let result = this.strandedResults[placement];
    if (result === undefined) {
      result = { kind: "stranded", placement };
      this.strandedResults[placement] = result;
    }
    return result;
  }

  settleWithdrawn(): void {
    if (this.withheld.size === 0) this.solver.reinsertWithdrawn();
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.solver.pinModels(models);
  }

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    this.withdrawingCount = 0;
    placements.forEach(this.collectWithdrawn);
    this.holes.withhold(placements);
    this.withheld = placements;
    this.bodies.withhold(placements);
    const withdrawing = this.withdrawing;
    const count = this.withdrawingCount;
    for (let w = 0; w < count; w++) this.withdrawRest(withdrawing[w]?.[0] ?? NO_PLACEMENT);
    try {
      return this.solver.withdrawn(withdrawing, during, count);
    } finally {
      for (let w = 0; w < count; w++) this.restoreRest(withdrawing[w]?.[0] ?? NO_PLACEMENT);
      this.withheld = NO_PLACEMENTS;
      this.bodies.withhold(NO_PLACEMENTS);
      this.holes.release();
    }
  }

  private readonly collectWithdrawn = (placement: number): void => {
    const placed = this.placed.get(placement) ?? this.fixed.get(placement);
    if (!placed) return;
    const entry = this.withdrawing[this.withdrawingCount];
    if (entry) {
      entry[0] = placement;
      entry[1] = placed;
    } else {
      this.withdrawing.push([placement, placed]);
    }
    this.withdrawingCount++;
  };

  has(placement: number): boolean {
    return this.placed.has(placement);
  }

  holdingMates(placement: number, holders?: Set<number>): number {
    const { model, pose } = this.placedAt(placement);
    const report = this.report;
    this.solver.evaluate(model, this.whole(pose), report);
    let holding = 0;
    for (let k = 0; k < report.count; k++) {
      const axis = model.axis[report.connector[k] ?? 0];
      if (report.family[k] === TRACK_FAMILY || axis === AXIS_POS_Y) continue;
      holders?.add(report.partner[k] ?? NO_PARTNER);
      holding++;
    }
    return holding;
  }

  matedPartners(placement: number, out: Set<number>): void {
    const { model, pose } = this.placedAt(placement);
    this.solver.evaluate(model, this.whole(pose), this.report);
    for (let k = 0; k < this.report.count; k++) out.add(this.report.partner[k] ?? NO_PARTNER);
  }

  partnersReaching(placement: number, region: Float64Array, out: Set<number>): void {
    const { model, pose } = this.placedAt(placement);
    const reaching = model.reaching(this.mating.shapes, pose, region);
    out.clear();
    if (reaching.count + reaching.trackEndCount === 0) return;
    const report = this.report;
    this.solver.evaluate(reaching, this.whole(pose), report);
    for (let k = 0; k < report.count; k++) {
      const partner = report.partner[k] ?? NO_PARTNER;
      if (partner !== NO_PARTNER && partner !== placement) out.add(partner);
    }
  }

  partnersOfConnectors(model: ModelConnectors, pose: LatticePose, out: Set<number>): void {
    out.clear();
    const report = this.report;
    this.solver.evaluate(model, this.whole(pose), report);
    for (let k = 0; k < report.count; k++) {
      const partner = report.partner[k] ?? NO_PARTNER;
      if (partner !== NO_PARTNER) out.add(partner);
    }
  }

  connectorCount(placement: number): number {
    const { model } = this.placedAt(placement);
    return model.count + model.trackEndCount;
  }

  connections(placement: number): number {
    const { model, pose } = this.placedAt(placement);
    return this.connectionsAt(model, pose);
  }

  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean {
    const { model, pose } = this.placedAt(placement);
    return this.withdrawn(new Set([placement]), () => {
      const now = this.connectionsAt(model, pose);
      if (now === 0) return true;
      const moved = { x: pose.x + dxLdu, z: pose.z + dzLdu, yPlates: pose.yPlates, rot: pose.rot };
      return this.connectionsAt(model, moved) >= now;
    });
  }

  private connectionsAt(model: ModelConnectors, pose: LatticePose): number {
    const report = this.report;
    this.solver.evaluate(model, this.whole(pose), report);
    let connections = 0;
    for (let k = 0; k < report.count; k++) {
      if (report.family[k] !== TRACK_FAMILY) connections++;
    }
    return connections;
  }

  overlapOf(placement: number): number {
    const { body, pose } = this.placedAt(placement);
    this.solver.reinsertWithdrawn();
    const whole = this.whole(pose);
    const answer = this.checks().run(
      "overlap",
      body,
      whole,
      ANY_TABLE_Y_PLATES,
      placement,
      this.answer,
    );
    return answer.blocked ? answer.hit.owner : NO_PLACEMENT;
  }

  standsOnTable(placement: number, tableYPlates: number, covered: TableCellCovered): boolean {
    const placed = this.placedAt(placement);
    return this.bodies.standsOnTable(
      this.held(placed.volumes, placed.pose),
      placement,
      tableYPlates * PLATE_LDU,
      covered,
    );
  }

  private placedAt(placement: number): Placed {
    const placed = this.records[placement];
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    return placed;
  }

  check(body: PlacementBody, pose: LatticePose, tableYPlates: number, out: PlacementChoice): void {
    out.walked = 0;
    this.atCursor(body, pose, tableYPlates, out);
  }

  accepts(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    overlap: OverlapHit,
  ): boolean {
    const whole = this.pose.wholeFrom(pose);
    const answer = this.checks().run(
      "verdict",
      body,
      whole,
      tableYPlates,
      NO_PLACEMENT,
      this.answer,
    );
    if (answer.blocked) copyHit(answer.hit, overlap);
    else overlap.owner = NO_PLACEMENT;
    return answer.accepted;
  }

  private chooseAt(out: PlacementChoice, pose: LatticePose, votes: number): void {
    out.x = pose.x;
    out.z = pose.z;
    out.yPlates = pose.yPlates;
    out.rot = pose.rot;
    out.votes = votes;
    out.footing = "nothing";
    out.footedBy = NO_PLACEMENT;
    out.overlap.owner = NO_PLACEMENT;
  }
}
registerSearch(PlacementSearch);
export { LayoutSession, type LayoutReplier } from "./layout-session.ts";
