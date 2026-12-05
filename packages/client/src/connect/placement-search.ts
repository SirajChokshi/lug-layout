import {
  AXIS_FREE,
  AXIS_NEG_Y,
  AXIS_POS_Y,
  CandidatePoses,
  MateReport,
  NO_OVERLAP,
  NO_PARTNER,
  NO_PART_INSTANCE,
  NO_SHAPE,
  ProposalProgress,
  axisDimension,
  ModelConnectors,
  type CellVolumes,
  type ConnectionSolver,
  type ConnectorTable,
  type LatticePose,
  type OverlapHit,
  type PartInstances,
  type SnapMating,
  type SnapWindow,
  type TechnicSet,
  type TrackEnd,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import { inject, injectable } from "inversify";
import { BODY_INDEX, CONNECTION_SOLVER, SNAP_MATING, STUD_CLEARANCE } from "../tokens.ts";
import {
  LazyHeld,
  LiveExemptions,
  type BodyExemptions,
  type HeldCells,
  type IBodyIndex,
  type TableCellCovered,
} from "./body-index.ts";
import { TRACK_FAMILY } from "./finders.ts";
import { MateZones, copyBlocker, type OwnerOrder, type PlacedParts } from "./mate-zones.ts";
import { placementBefore } from "./placement-order.ts";
import { BLOCKED, FREE, PoseMemo, UNKNOWN } from "./pose-memo.ts";
import type { FrozenTechnic } from "./frozen-technic.ts";
import type { PartBoxes } from "./part-boxes.ts";
import type { FrozenVolumes } from "./placeable-volumes.ts";
import { PosedCells } from "./posed-cells.ts";
import type { IStudClearance } from "./stud-clearance.ts";
import type { StudSolids } from "./stud-solids.ts";

const ORIGIN_INTS = 3;
const X = 0;
const Y = 1;
const Z = 2;
const HANGS = 0;
const RESTS = 1;
const RESTS_PRESSING_UP = 2;
const NO_PLACEMENT = -1;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const INITIAL_STRAND_CANDIDATES = 64;
const LAID_TRACK_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const NO_CONNECTOR_TABLES: ReadonlyArray<ConnectorTable | null> = [];
const NO_PART_INSTANCES: PartInstances = {
  count: 0,
  partIndex: new Int32Array(0),
  matrices: new Float64Array(0),
};

function bearsAcrossItsAxis(axis: number): boolean {
  return axis !== AXIS_FREE && axisDimension(axis) !== Y;
}

export const SETTLED_AT_ONCE = 0;

export type SearchStep = "settled" | "running" | "stale";

export interface PlacementChoice {
  accepted: boolean;
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  votes: number;
  walked: number;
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

export interface PlacementWindow extends SnapWindow {
  readonly radiusLdu: number;
  readonly firstTurn: number;
}

export interface IPlacementSearch {
  model(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd>,
  ): ModelConnectors;
  add(
    placement: number,
    model: ModelConnectors,
    volumes: FrozenVolumes,
    boxes: PartBoxes,
    technic: FrozenTechnic,
    studs: StudSolids,
    pose: LatticePose,
    item: string,
  ): void;
  remove(placement: number): void;
  trackModel(ends: ReadonlyArray<TrackEnd>): ModelConnectors;
  setLaidTrack(ends: ReadonlyArray<TrackEnd>): void;
  rankTrackJoins(track: ModelConnectors, window: SnapWindow, out: CandidatePoses): void;
  clear(): void;
  search(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void;
  begin(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number;
  advance(ticket: number, deadlineMs: number): SearchStep;
  cancel(): void;
  evaluate(model: ModelConnectors, pose: LatticePose, out: MateReport): void;
  restingOn(volumes: CellVolumes, pose: LatticePose, moving: number | null): ReadonlyArray<number>;
  strandedByRemoval(placements: ReadonlySet<number>, restsOnTable: RestsOnTable): Stranding;
  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T;
  pinModels(models: ReadonlySet<ModelConnectors>): void;
  check(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    pose: LatticePose,
    tableYPlates: number,
    out: PlacementChoice,
  ): void;
  revision(): number;
  has(placement: number): boolean;
  holdingMates(placement: number): number;
  partnersReaching(placement: number, region: Float64Array, out: Set<number>): void;
  partnersOfConnectors(model: ModelConnectors, pose: LatticePose, out: Set<number>): void;
  connectorCount(placement: number): number;
  connections(placement: number): number;
  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean;
  overlapOf(placement: number): number;
  standsOnTable(placement: number, tableYPlates: number, covered: TableCellCovered): boolean;
}

export type { TableCellCovered };

export const BARE_TABLE: TableCellCovered = () => false;

interface Placed extends PlacedParts {
  readonly item: string;
  readonly model: ModelConnectors;
  readonly volumes: FrozenVolumes;
  readonly technic: FrozenTechnic;
  readonly studs: StudSolids;
  readonly verticalX0: number;
  readonly verticalZ0: number;
  readonly verticalX1: number;
  readonly verticalZ1: number;
}

function verticalBoxesMeet(a: Placed, b: Placed): boolean {
  return (
    a.verticalX0 <= b.verticalX1 &&
    b.verticalX0 <= a.verticalX1 &&
    a.verticalZ0 <= b.verticalZ1 &&
    b.verticalZ0 <= a.verticalZ1
  );
}

function meetsAnyVerticalBox(
  placed: Placed,
  removed: ReadonlyArray<readonly [number, Placed]>,
): boolean {
  for (let r = 0; r < removed.length; r++) {
    const other = removed[r];
    if (other && verticalBoxesMeet(placed, other[1])) return true;
  }
  return false;
}

const TURNS = 4;
const INITIAL_KEYS = 64;
const TURN_KEYS = 3 * TURNS;
const NO_REGION = -1;
const COVER_ATTEMPTS = 2;
const HINTS = 8;
const PROPOSAL_SLOTS = 64;
const RESTARTS_BEFORE_UNSLICED_WALK = 2;
const PHASE_IDLE = 0;
const PHASE_COVER = 1;
const PHASE_WALK = 2;
const COVER_HELD = 0;
const COVER_TURNED = 1;
const COVER_DONE = 0;
const COVER_RUNNING = 1;
const COVER_NO_ROOM = 2;
const LOCAL_X0 = 0;
const LOCAL_Z0 = 1;
const LOCAL_X1 = 2;
const LOCAL_Z1 = 3;

function localVerticalBox(model: ModelConnectors): Float64Array {
  const box = Float64Array.of(
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  );
  for (let c = 0; c < model.count; c++) {
    const axis = model.axis[c];
    if (axis !== AXIS_POS_Y && axis !== AXIS_NEG_Y) continue;
    const mx = model.origin[c * ORIGIN_INTS + X] ?? 0;
    const mz = model.origin[c * ORIGIN_INTS + Z] ?? 0;
    box[LOCAL_X0] = Math.min(box[LOCAL_X0] ?? mx, mx);
    box[LOCAL_Z0] = Math.min(box[LOCAL_Z0] ?? mz, mz);
    box[LOCAL_X1] = Math.max(box[LOCAL_X1] ?? mx, mx);
    box[LOCAL_Z1] = Math.max(box[LOCAL_Z1] ?? mz, mz);
  }
  return box;
}

class VerticalBox {
  x0 = Number.POSITIVE_INFINITY;
  z0 = Number.POSITIVE_INFINITY;
  x1 = Number.NEGATIVE_INFINITY;
  z1 = Number.NEGATIVE_INFINITY;
  private readonly local = new WeakMap<ModelConnectors, Float64Array>();

  measure(model: ModelConnectors, pose: LatticePose): this {
    let box = this.local.get(model);
    if (!box) {
      box = localVerticalBox(model);
      this.local.set(model, box);
    }
    const lx0 = box[LOCAL_X0] ?? Number.POSITIVE_INFINITY;
    const lz0 = box[LOCAL_Z0] ?? Number.POSITIVE_INFINITY;
    const lx1 = box[LOCAL_X1] ?? Number.NEGATIVE_INFINITY;
    const lz1 = box[LOCAL_Z1] ?? Number.NEGATIVE_INFINITY;
    if (lx0 > lx1) {
      this.x0 = Number.POSITIVE_INFINITY;
      this.z0 = Number.POSITIVE_INFINITY;
      this.x1 = Number.NEGATIVE_INFINITY;
      this.z1 = Number.NEGATIVE_INFINITY;
      return this;
    }
    const rot = isRot90(pose.rot) ? pose.rot : 0;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    const offsetX = pose.x * SIXTEENTHS_PER_LDU;
    const offsetZ = pose.z * SIXTEENTHS_PER_LDU;
    this.x0 = Math.min(cos * lx0, cos * lx1) + Math.min(sin * lz0, sin * lz1) + offsetX;
    this.x1 = Math.max(cos * lx0, cos * lx1) + Math.max(sin * lz0, sin * lz1) + offsetX;
    this.z0 = Math.min(-sin * lx0, -sin * lx1) + Math.min(cos * lz0, cos * lz1) + offsetZ;
    this.z1 = Math.max(-sin * lx0, -sin * lx1) + Math.max(cos * lz0, cos * lz1) + offsetZ;
    return this;
  }
}

function copyHit(from: OverlapHit, to: OverlapHit): void {
  to.owner = from.owner;
  to.instance = from.instance;
  to.candidateInstance = from.candidateInstance;
  to.bottomLdu = from.bottomLdu;
  to.topLdu = from.topLdu;
  to.cellX = from.cellX;
  to.cellZ = from.cellZ;
  to.candidateBottomLdu = from.candidateBottomLdu;
  to.candidateTopLdu = from.candidateTopLdu;
}

class Pose implements LatticePose {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;
}

class RegionWindow implements SnapWindow {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;
  cells = NO_REGION;
  plates = 0;
  turns = 1;

  copy(from: SnapWindow): void {
    this.x = from.x;
    this.z = from.z;
    this.yPlates = from.yPlates;
    this.rot = from.rot;
    this.cells = from.cells;
    this.plates = from.plates;
    this.turns = from.turns;
  }
}

class Candidate {
  found = false;
  key = 0;
  reach = 0;
  joints = 0;
  votes = 0;

  reset(): void {
    this.found = false;
  }

  consider(key: number, reach: number, joints: number, votes: number): void {
    if (
      this.found &&
      (reach !== this.reach ||
        joints < this.joints ||
        (joints === this.joints && votes <= this.votes))
    ) {
      return;
    }
    this.found = true;
    this.key = key;
    this.reach = reach;
    this.joints = joints;
    this.votes = votes;
  }
}

class Flight implements PlacementWindow {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;
  cells = 0;
  plates = 0;
  turns = 1;
  radiusLdu = 0;
  firstTurn = 0;
  model: ModelConnectors | null = null;
  volumes: CellVolumes | null = null;
  boxes: PartBoxes | null = null;
  technic: TechnicSet | null = null;
  studs: StudSolids | null = null;
  out: PlacementChoice | null = null;
  tableYPlates = 0;
  moving = NO_PLACEMENT;
  revision = -1;
  keyCount = 0;
  nextKey = 0;
  readonly resting = new Candidate();
  coverAttempt = 0;
  coverStage = COVER_HELD;
  covering = false;
  coverRevision = -1;
  coverRestarts = 0;
  phase = PHASE_IDLE;
  ticket = SETTLED_AT_ONCE;

  copyWindow(window: PlacementWindow): void {
    this.x = window.x;
    this.z = window.z;
    this.yPlates = window.yPlates;
    this.rot = window.rot;
    this.cells = window.cells;
    this.plates = window.plates;
    this.turns = window.turns;
    this.radiusLdu = window.radiusLdu;
    this.firstTurn = window.firstTurn;
  }

  release(): void {
    this.phase = PHASE_IDLE;
    this.covering = false;
    this.coverRestarts = 0;
    this.model = null;
    this.volumes = null;
    this.boxes = null;
    this.technic = null;
    this.studs = null;
    this.out = null;
    this.ticket++;
  }
}

function reachesBeyondCursor(window: PlacementWindow): boolean {
  return window.radiusLdu > 0 || window.plates > 0 || window.turns > 1;
}

function quarterTurnsBetween(a: number, b: number): number {
  const turns = (((a - b) % TURNS) + TURNS) % TURNS;
  return Math.min(turns, TURNS - turns);
}

@injectable()
export class PlacementSearch implements IPlacementSearch {
  private readonly placed = new Map<number, Placed>();
  private readonly records: Array<Placed | undefined> = [];
  private readonly report = new MateReport();
  private readonly tieReport = new MateReport();
  private keys = new Float64Array(INITIAL_KEYS);
  private readonly proposals = new CandidatePoses();
  private readonly memo = new PoseMemo();
  private readonly heldRegion = new RegionWindow();
  private readonly turnedRegion = new RegionWindow();
  private readonly proposing = new RegionWindow();
  private readonly progress = new ProposalProgress();
  private readonly flight = new Flight();
  private memoModel: ModelConnectors | null = null;
  private memoRevision = -1;
  private memoMoving = NO_PLACEMENT;
  private edits = 0;
  private readonly countPose = new Pose();
  private readonly hints = new Int32Array(HINTS).fill(NO_OVERLAP);
  private nextHint = 0;
  private readonly scratch = new PosedCells(0);
  private readonly pose = new Pose();
  private readonly hit = placementChoice().overlap;
  private readonly zones = new MateZones();
  private readonly verticalBox = new VerticalBox();
  private moving = NO_PLACEMENT;
  private withheld = NO_PLACEMENTS;
  private lowestModel: ModelConnectors | null = null;
  private lowestY = Number.POSITIVE_INFINITY;
  private laidTrack: ModelConnectors | null = null;

  constructor(
    @inject(CONNECTION_SOLVER) private readonly solver: ConnectionSolver,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
    @inject(STUD_CLEARANCE) private readonly studClearance: IStudClearance,
    @inject(BODY_INDEX) private readonly bodies: IBodyIndex,
  ) {
    this.exemptions = new LiveExemptions(
      () => this.moving,
      () => this.withheld,
      this.zones,
    );
  }

  private readonly exemptions: BodyExemptions;
  private readonly heldCells = new LazyHeld(this.scratch);

  private held(local: CellVolumes, pose: LatticePose): HeldCells {
    return this.heldCells.as(local, pose);
  }

  private readonly bystands = (owner: number): boolean =>
    owner === this.moving || (this.withheld.size > 0 && this.withheld.has(owner));

  private readonly rival = placementChoice().overlap;
  private leader: Placed | null = null;
  private readonly restingPlaced: Array<Placed | undefined> = [];
  private strandCandidates = new Int32Array(INITIAL_STRAND_CANDIDATES);

  private readonly ahead: OwnerOrder = (owner, than) => {
    const placed = this.placedAt(owner);
    const leader = this.placedAt(than);
    return placementBefore(placed.pose, placed.item, leader.pose, leader.item);
  };

  private readonly collectBlocker = (owner: number, cellX: number, cellZ: number): boolean => {
    const leader = this.leader;
    if (leader === null || owner === this.hit.owner || owner === this.moving) return true;
    const placed = this.records[owner];
    if (
      placed !== undefined &&
      placementBefore(placed.pose, placed.item, leader.pose, leader.item) &&
      !(this.withheld.size > 0 && this.withheld.has(owner)) &&
      !this.zones.covers(owner, cellX, cellZ)
    ) {
      copyBlocker(owner, this.rival, this.hit);
      this.leader = placed;
    }
    return true;
  };

  model(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd>,
  ): ModelConnectors {
    return ModelConnectors.fromParts(parts, instances, this.mating, trackEnds);
  }

  add(
    placement: number,
    model: ModelConnectors,
    volumes: FrozenVolumes,
    boxes: PartBoxes,
    technic: FrozenTechnic,
    studs: StudSolids,
    pose: LatticePose,
    item: string,
  ): void {
    if (this.placed.has(placement))
      throw new RangeError(`placement ${placement} is already placed`);
    const at: LatticePose = { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot };
    this.bodies.add(placement, volumes, at);
    this.edits++;
    this.solver.insert(model, at, placement);
    this.studClearance.add(placement, studs, at);
    const vertical = this.verticalBox.measure(model, at);
    const placed: Placed = {
      item,
      model,
      volumes,
      boxes,
      technic,
      studs,
      pose: at,
      verticalX0: vertical.x0,
      verticalZ0: vertical.z0,
      verticalX1: vertical.x1,
      verticalZ1: vertical.z1,
    };
    this.placed.set(placement, placed);
    while (this.records.length < placement) this.records.push(undefined);
    this.records[placement] = placed;
  }

  trackModel(ends: ReadonlyArray<TrackEnd>): ModelConnectors {
    return ModelConnectors.fromParts(NO_CONNECTOR_TABLES, NO_PART_INSTANCES, this.mating, ends);
  }

  setLaidTrack(ends: ReadonlyArray<TrackEnd>): void {
    if (this.laidTrack) this.solver.remove(this.laidTrack, LAID_TRACK_POSE, NO_PARTNER);
    this.laidTrack = ends.length === 0 ? null : this.trackModel(ends);
    if (this.laidTrack) this.solver.insert(this.laidTrack, LAID_TRACK_POSE, NO_PARTNER);
    this.edits++;
  }

  rankTrackJoins(track: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    this.solver.rank(track, window, out);
  }

  remove(placement: number): void {
    const placed = this.placed.get(placement);
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    this.bodies.remove(placement);
    this.edits++;
    this.studClearance.remove(placement);
    this.solver.remove(placed.model, placed.pose, placement);
    this.placed.delete(placement);
    this.records[placement] = undefined;
  }

  clear(): void {
    if (this.placed.size > 0 || this.laidTrack) {
      this.bodies.clear();
      this.solver.clear();
      this.studClearance.clear();
      this.placed.clear();
      this.laidTrack = null;
      this.edits++;
    }
    this.records.length = 0;
  }

  search(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void {
    const ticket = this.begin(
      model,
      volumes,
      boxes,
      technic,
      studs,
      window,
      tableYPlates,
      moving,
      out,
    );
    if (ticket !== SETTLED_AT_ONCE) this.advance(ticket, Number.POSITIVE_INFINITY);
  }

  begin(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number {
    this.cancel();
    this.moving = moving ?? NO_PLACEMENT;
    out.walked = 0;
    this.atCursor(model, volumes, boxes, technic, studs, window, tableYPlates, out);
    this.zones.clear();
    const matedAtCursor = out.accepted && out.votes > 0;
    if (
      !reachesBeyondCursor(window) ||
      (matedAtCursor && this.support(model, this.pose, tableYPlates) !== HANGS)
    ) {
      this.moving = NO_PLACEMENT;
      return SETTLED_AT_ONCE;
    }
    const flight = this.flight;
    flight.copyWindow(window);
    flight.model = model;
    flight.volumes = volumes;
    flight.boxes = boxes;
    flight.technic = technic;
    flight.studs = studs;
    flight.tableYPlates = tableYPlates;
    flight.moving = this.moving;
    flight.out = out;
    flight.revision = this.edits;
    flight.keyCount = this.reachOrder(flight, tableYPlates);
    this.prepareMemo(model, flight.keyCount);
    flight.nextKey = 0;
    flight.resting.reset();
    flight.coverAttempt = 0;
    flight.coverStage = COVER_HELD;
    flight.covering = false;
    flight.coverRestarts = 0;
    flight.phase = PHASE_COVER;
    this.moving = NO_PLACEMENT;
    return flight.ticket;
  }

  advance(ticket: number, deadlineMs: number): SearchStep {
    const flight = this.flight;
    if (ticket !== flight.ticket || flight.phase === PHASE_IDLE) return "stale";
    if (flight.revision !== this.edits) {
      this.cancel();
      return "stale";
    }
    this.moving = flight.moving;
    if (flight.phase === PHASE_COVER && this.coverStep(flight, deadlineMs)) {
      flight.phase = PHASE_WALK;
    }
    const settled = flight.phase === PHASE_WALK && this.walkStep(flight, deadlineMs);
    this.moving = NO_PLACEMENT;
    this.zones.clear();
    if (!settled) return "running";
    this.finishWalk(flight);
    this.cancel();
    return "settled";
  }

  cancel(): void {
    this.flight.release();
  }

  private atCursor(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    window: LatticePose,
    tableYPlates: number,
    out: PlacementChoice,
  ): void {
    const pose = this.pose;
    pose.x = window.x;
    pose.z = window.z;
    pose.yPlates = window.yPlates;
    pose.rot = window.rot;
    this.chooseAt(out, pose, this.solver.votes(model, pose));
    out.walked++;
    out.accepted = false;
    if (pose.yPlates < tableYPlates) return;
    if (this.blocked(model, volumes, boxes, technic, studs, pose, out.votes > 0, false)) {
      copyHit(this.hit, out.overlap);
      return;
    }
    out.accepted = out.votes > 0 || pose.yPlates === tableYPlates;
  }

  private prepareMemo(model: ModelConnectors, count: number): void {
    if (
      model === this.memoModel &&
      this.edits === this.memoRevision &&
      this.moving === this.memoMoving &&
      this.memo.roomFor(count)
    ) {
      return;
    }
    this.memo.reset();
    this.memoModel = model;
    this.memoRevision = this.edits;
    this.memoMoving = this.moving;
    this.heldRegion.cells = NO_REGION;
    this.turnedRegion.cells = NO_REGION;
  }

  private placedRevision(): number {
    this.solver.reinsertWithdrawn();
    return this.solver.revision;
  }

  private coverStep(flight: Flight, deadlineMs: number): boolean {
    for (;;) {
      const held = flight.coverStage === COVER_HELD;
      const turns = held ? 1 : flight.turns - 1;
      if ((held && flight.firstTurn !== 0) || turns <= 0) {
        if (!held) return true;
        flight.coverStage = COVER_TURNED;
        continue;
      }
      const region = held ? this.heldRegion : this.turnedRegion;
      const rot = held ? flight.rot : (flight.rot + 1) % TURNS;
      const covered = this.coverRegion(flight, region, rot, turns, deadlineMs);
      if (covered === COVER_RUNNING) return false;
      if (covered === COVER_NO_ROOM) {
        this.memo.reset();
        this.heldRegion.cells = NO_REGION;
        this.turnedRegion.cells = NO_REGION;
        flight.coverAttempt++;
        flight.coverStage = COVER_HELD;
        continue;
      }
      if (!held) return true;
      flight.coverStage = COVER_TURNED;
    }
  }

  private coverRegion(
    flight: Flight,
    region: RegionWindow,
    rot: number,
    turns: number,
    deadlineMs: number,
  ): number {
    const proposing = this.proposing;
    if (flight.covering && this.placedRevision() !== flight.coverRevision) {
      flight.covering = false;
      flight.coverRestarts++;
    }
    const pausable = flight.coverRestarts < RESTARTS_BEFORE_UNSLICED_WALK;
    if (!flight.covering) {
      if (
        region.cells !== NO_REGION &&
        region.rot === rot &&
        region.turns >= turns &&
        Math.abs(flight.x - region.x) + flight.cells * STUD_LDU <= region.cells * STUD_LDU &&
        Math.abs(flight.z - region.z) + flight.cells * STUD_LDU <= region.cells * STUD_LDU &&
        Math.abs(flight.yPlates - region.yPlates) + flight.plates <= region.plates
      ) {
        return COVER_DONE;
      }
      proposing.x = flight.x;
      proposing.z = flight.z;
      proposing.yPlates = flight.yPlates;
      proposing.rot = rot;
      proposing.turns = turns;
      proposing.cells = flight.cells;
      proposing.plates = flight.plates;
      this.progress.restart();
      flight.coverRevision = this.placedRevision();
      flight.covering = true;
    }
    const model = flight.model;
    if (!model) throw new Error("a placement search flight lost its held model");
    const proposals = this.proposals;
    while (
      !this.solver.proposeMatesFrom(model, proposing, proposals, this.progress, PROPOSAL_SLOTS)
    ) {
      if (pausable && performance.now() >= deadlineMs) return COVER_RUNNING;
    }
    flight.covering = false;
    flight.coverRestarts = 0;
    const lastAttempt = flight.coverAttempt >= COVER_ATTEMPTS - 1;
    if (!lastAttempt && !this.memo.roomFor(flight.keyCount + proposals.count)) return COVER_NO_ROOM;
    region.copy(proposing);
    for (let q = 0; q < proposals.count; q++) {
      const x = proposals.x[q] ?? 0;
      const z = proposals.z[q] ?? 0;
      if ((x - flight.x) % STUD_LDU !== 0 || (z - flight.z) % STUD_LDU !== 0) continue;
      const slot = this.memo.slot(x, z, proposals.yPlates[q] ?? 0, proposals.rot[q] ?? 0);
      this.memo.proposed[slot] = 1;
    }
    return COVER_DONE;
  }

  private walkStep(flight: Flight, deadlineMs: number): boolean {
    const model = flight.model;
    const volumes = flight.volumes;
    const boxes = flight.boxes;
    const technic = flight.technic;
    const studs = flight.studs;
    const out = flight.out;
    if (!model || !volumes || !boxes || !technic || !studs || !out) {
      throw new Error("a placement search flight lost its held model");
    }
    const memo = this.memo;
    const pose = this.pose;
    let first = true;
    while (flight.nextKey < flight.keyCount) {
      if (!first && performance.now() >= deadlineMs) return false;
      first = false;
      const key = this.keys[flight.nextKey++] ?? 0;
      const reach = this.decode(flight, key, pose);
      if (flight.resting.found && reach > flight.resting.reach) {
        flight.nextKey = flight.keyCount;
        return true;
      }
      const slot = memo.slot(pose.x, pose.z, pose.yPlates, pose.rot);
      if (memo.dense[slot] === UNKNOWN) this.countLevel(model, flight, pose.rot, pose.yPlates);
      const dense = memo.dense[slot] ?? 0;
      const proposed = memo.proposed[slot] === 1;
      if (dense === 0 && !proposed) continue;
      if (memo.verdict[slot] === 0) {
        const blocked = this.blocked(model, volumes, boxes, technic, studs, pose, proposed, true);
        memo.verdict[slot] = blocked ? BLOCKED : FREE;
      }
      if (memo.verdict[slot] === BLOCKED) continue;
      const votes = dense + this.proposalAt(model, pose, slot);
      if (votes === 0) continue;
      out.walked++;
      if (this.support(model, pose, flight.tableYPlates) !== RESTS) continue;
      flight.resting.consider(key, reach, this.tieReport.jointCount, votes);
    }
    return true;
  }

  private finishWalk(flight: Flight): void {
    const out = flight.out;
    const chosen = flight.resting;
    if (!chosen.found || !out) return;
    const pose = this.pose;
    this.decode(flight, chosen.key, pose);
    this.chooseAt(out, pose, chosen.votes);
    out.accepted = true;
  }

  private proposalAt(model: ModelConnectors, pose: LatticePose, slot: number): number {
    const memo = this.memo;
    if (memo.proposed[slot] === 0) return 0;
    if (memo.proposal[slot] === UNKNOWN)
      memo.proposal[slot] = this.solver.proposalVotes(model, pose);
    return memo.proposal[slot] ?? 0;
  }

  private countLevel(
    model: ModelConnectors,
    window: PlacementWindow,
    rot: number,
    yPlates: number,
  ): void {
    const memo = this.memo;
    const radiusSquared = window.radiusLdu * window.radiusLdu;
    const counted = this.countPose;
    counted.rot = rot;
    counted.yPlates = yPlates;
    const dyLdu = (yPlates - window.yPlates) * PLATE_LDU;
    for (let i = -window.cells; i <= window.cells; i++) {
      const dx = i * STUD_LDU;
      for (let j = -window.cells; j <= window.cells; j++) {
        const dz = j * STUD_LDU;
        if (dx * dx + dz * dz + dyLdu * dyLdu > radiusSquared) continue;
        counted.x = window.x + dx;
        counted.z = window.z + dz;
        const slot = memo.slot(counted.x, counted.z, yPlates, rot);
        if (memo.dense[slot] === UNKNOWN) memo.dense[slot] = this.solver.denseVotes(model, counted);
      }
    }
  }

  private reachOrder(window: PlacementWindow, tableYPlates: number): number {
    const across = 2 * window.cells + 1;
    const levels = 2 * window.plates + 1;
    const capacity = window.turns * levels * across * across;
    if (this.keys.length < capacity) this.keys = new Float64Array(capacity);
    const radiusSquared = window.radiusLdu * window.radiusLdu;
    let count = 0;
    for (let turn = window.firstTurn; turn < window.turns; turn++) {
      const turnRank = quarterTurnsBetween(window.rot + turn, window.rot) * TURNS + turn;
      for (let level = 0; level < levels; level++) {
        const dy = level - window.plates;
        if (window.yPlates + dy < tableYPlates) continue;
        const dyLdu = dy * PLATE_LDU;
        for (let i = 0; i < across; i++) {
          const dx = (i - window.cells) * STUD_LDU;
          for (let j = 0; j < across; j++) {
            const dz = (j - window.cells) * STUD_LDU;
            const reach = dx * dx + dz * dz + dyLdu * dyLdu;
            if (reach > radiusSquared || (reach === 0 && turn === 0)) continue;
            this.keys[count++] =
              (((reach * TURN_KEYS + turnRank) * levels + level) * across + i) * across + j;
          }
        }
      }
    }
    this.keys.fill(Number.POSITIVE_INFINITY, count);
    this.keys.sort();
    return count;
  }

  private support(model: ModelConnectors, pose: LatticePose, tableYPlates: number): number {
    const report = this.tieReport;
    this.solver.evaluate(model, pose, report);
    const lowest = this.lowestFacingDown(model);
    let carried = pose.yPlates === tableYPlates;
    let pressesUp = false;
    for (let k = 0; k < report.count; k++) {
      if (report.shape[k] === NO_SHAPE) continue;
      const connector = report.connector[k] ?? 0;
      const axis = model.axis[connector];
      if (axis === AXIS_POS_Y) pressesUp = true;
      if (axis === AXIS_NEG_Y && model.origin[connector * ORIGIN_INTS + Y] === lowest) {
        carried = true;
      }
      if (axis !== undefined && bearsAcrossItsAxis(axis)) carried = true;
    }
    if (!carried) return HANGS;
    return pressesUp ? RESTS_PRESSING_UP : RESTS;
  }

  private lowestFacingDown(model: ModelConnectors): number {
    if (model === this.lowestModel) return this.lowestY;
    let lowest = Number.POSITIVE_INFINITY;
    for (let c = 0; c < model.count; c++) {
      if (model.axis[c] !== AXIS_NEG_Y) continue;
      lowest = Math.min(lowest, model.origin[c * ORIGIN_INTS + Y] ?? lowest);
    }
    this.lowestModel = model;
    this.lowestY = lowest;
    return lowest;
  }

  private decode(window: PlacementWindow, key: number, out: Pose): number {
    const across = 2 * window.cells + 1;
    const levels = 2 * window.plates + 1;
    let rest = key;
    const j = rest % across;
    rest = (rest - j) / across;
    const i = rest % across;
    rest = (rest - i) / across;
    const level = rest % levels;
    rest = (rest - level) / levels;
    const turnRank = rest % TURN_KEYS;
    out.x = window.x + (i - window.cells) * STUD_LDU;
    out.z = window.z + (j - window.cells) * STUD_LDU;
    out.yPlates = window.yPlates + level - window.plates;
    out.rot = (window.rot + (turnRank % TURNS)) % TURNS;
    return (rest - turnRank) / TURN_KEYS;
  }

  private blocked(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    pose: LatticePose,
    exemptable: boolean,
    hinted: boolean,
  ): boolean {
    if (this.bodiesMeet(model, volumes, boxes, technic, pose, exemptable, hinted)) return true;
    return this.studsPushIn(studs, volumes, pose);
  }

  private studsPushIn(studs: StudSolids, volumes: CellVolumes, pose: LatticePose): boolean {
    return this.studClearance.pushesIn(
      studs,
      volumes,
      pose,
      this.bodies,
      this.placed,
      this.bystands,
      this.ahead,
      this.hit,
    );
  }

  private bodiesMeet(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    pose: LatticePose,
    exemptable: boolean,
    hinted: boolean,
  ): boolean {
    this.zones.clear();
    if (hinted && !exemptable && this.hintBlocks(volumes, pose)) return true;
    const overlapping = this.firstOverlappingCell(volumes, pose);
    if (overlapping === NO_OVERLAP) return false;
    if (hinted && exemptable && !this.hitPairJoins(model, pose)) return true;
    const blocking = this.blockingCell(model, boxes, technic, pose, overlapping, exemptable);
    if (blocking === NO_OVERLAP) return false;
    if (!hinted) this.nameBlocker(blocking);
    return true;
  }

  private firstOverlappingCell(volumes: CellVolumes, pose: LatticePose): number {
    const at = this.bodies.firstOverlapFrom(this.held(volumes, pose), this.exemptions, this.hit);
    if (at !== NO_OVERLAP) this.remember(at);
    return at;
  }

  private blockingCell(
    model: ModelConnectors,
    boxes: PartBoxes,
    technic: TechnicSet,
    pose: LatticePose,
    overlapping: number,
    exemptable: boolean,
  ): number {
    if (!exemptable || this.collectZones(model, boxes, technic, pose) === 0) return overlapping;
    const uncovered = this.bodies.firstOverlapFrom(this.heldCells, this.exemptions, this.hit);
    if (uncovered !== NO_OVERLAP) return uncovered;
    return this.zones.firstOverlap(this.bodies, this.heldCells, this.hit);
  }

  private nameBlocker(cell: number): void {
    const hit = this.hit;
    if (this.zones.covers(hit.owner, hit.cellX, hit.cellZ)) {
      this.zones.leastOverlapAt(this.bodies, this.heldCells, cell, this.ahead, hit);
      return;
    }
    this.leader = this.placedAt(hit.owner);
    this.bodies.firstOverlapAt(
      this.heldCells,
      hit.cellX,
      hit.cellZ,
      cell,
      this.collectBlocker,
      this.rival,
    );
    this.leader = null;
  }

  private hintBlocks(volumes: CellVolumes, pose: LatticePose): boolean {
    const held = this.held(volumes, pose);
    return (
      this.bodies.firstOverlapAtHints(held, this.hints, this.exemptions, this.hit) !== NO_OVERLAP
    );
  }

  private hitPairJoins(model: ModelConnectors, pose: LatticePose): boolean {
    const hit = this.hit;
    return this.solver.joinsPart(model, pose, hit.candidateInstance, hit.owner, hit.instance);
  }

  private remember(cell: number): void {
    for (let h = 0; h < HINTS; h++) if (this.hints[h] === cell) return;
    this.hints[this.nextHint] = cell;
    this.nextHint = (this.nextHint + 1) % HINTS;
  }

  evaluate(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    this.solver.evaluate(model, pose, out);
  }

  revision(): number {
    return this.edits;
  }

  restingOn(volumes: CellVolumes, pose: LatticePose, moving: number | null): ReadonlyArray<number> {
    const owners = this.bodies.restingOn(this.held(volumes, pose), moving ?? NO_PLACEMENT);
    if (owners.length > 1) this.sortByPlacement(owners);
    return owners;
  }

  private sortByPlacement(owners: number[]): void {
    const order = this.restingPlaced;
    for (let i = 0; i < owners.length; i++) order[i] = this.records[owners[i] ?? NO_PLACEMENT];
    for (let i = 1; i < owners.length; i++) {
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
    for (let i = 0; i < owners.length; i++) order[i] = undefined;
  }

  private restsBefore(placed: Placed, other: Placed | undefined): boolean {
    return other !== undefined && placementBefore(placed.pose, placed.item, other.pose, other.item);
  }

  strandedByRemoval(placements: ReadonlySet<number>, restsOnTable: RestsOnTable): Stranding {
    const removed: Array<readonly [number, Placed]> = [];
    for (const placement of placements) {
      const placed = this.placed.get(placement);
      if (!placed) throw new RangeError(`placement ${placement} is not placed`);
      removed.push([placement, placed]);
    }
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const partners = this.partnersOf(removed);
    let candidates = 0;
    for (const [other, placed] of this.placed) {
      if (placements.has(other)) continue;
      if (!partners.has(other) && !meetsAnyVerticalBox(placed, removed)) continue;
      this.solver.evaluate(placed.model, placed.pose, this.report);
      if (this.report.count === 0) continue;
      if (candidates === this.strandCandidates.length) {
        const grownCandidates = new Int32Array(candidates * 2);
        grownCandidates.set(this.strandCandidates);
        this.strandCandidates = grownCandidates;
      }
      this.strandCandidates[candidates++] = other;
    }
    for (const [placement, placed] of removed) {
      this.solver.remove(placed.model, placed.pose, placement);
    }
    let stranded: number | null = null;
    let strandedPlaced: Placed | undefined;
    for (let c = 0; c < candidates; c++) {
      const other = this.strandCandidates[c] ?? NO_PLACEMENT;
      const placed = this.records[other];
      if (!placed) continue;
      if (strandedPlaced !== undefined && !this.restsBefore(placed, strandedPlaced)) continue;
      this.solver.evaluate(placed.model, placed.pose, this.report);
      if (this.report.count === 0 && !restsOnTable(other)) {
        stranded = other;
        strandedPlaced = placed;
      }
    }
    for (const [placement, placed] of removed) {
      this.solver.insert(placed.model, placed.pose, placement);
    }
    return stranded === null ? NOT_STRANDED : { kind: "stranded", placement: stranded };
  }

  private partnersOf(removed: ReadonlyArray<readonly [number, Placed]>): ReadonlySet<number> {
    const partners = new Set<number>();
    for (const [, placed] of removed) {
      this.solver.partMates(placed.model, placed.pose, this.report);
      for (let k = 0; k < this.report.count; k++) {
        partners.add(this.report.partner[k] ?? NO_PARTNER);
      }
    }
    return partners;
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.solver.pinModels(models);
  }

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const removed: Array<readonly [number, Placed]> = [];
    for (const placement of placements) {
      const placed = this.placed.get(placement);
      if (placed) removed.push([placement, placed]);
    }
    this.withheld = placements;
    try {
      return this.solver.withdrawn(removed, during);
    } finally {
      this.withheld = NO_PLACEMENTS;
    }
  }

  has(placement: number): boolean {
    return this.placed.has(placement);
  }

  holdingMates(placement: number): number {
    const { model, pose } = this.placedAt(placement);
    const report = this.report;
    this.solver.evaluate(model, pose, report);
    let holding = 0;
    for (let k = 0; k < report.count; k++) {
      if (report.family[k] === TRACK_FAMILY) continue;
      if (model.axis[report.connector[k] ?? 0] !== AXIS_POS_Y) holding++;
    }
    return holding;
  }

  partnersReaching(placement: number, region: Float64Array, out: Set<number>): void {
    const { model, pose } = this.placedAt(placement);
    const reaching = model.reaching(this.mating.shapes, pose, region);
    out.clear();
    if (reaching.count + reaching.trackEndCount === 0) return;
    const report = this.report;
    this.solver.evaluate(reaching, pose, report);
    for (let k = 0; k < report.count; k++) {
      const partner = report.partner[k] ?? NO_PARTNER;
      if (partner !== NO_PARTNER && partner !== placement) out.add(partner);
    }
  }

  partnersOfConnectors(model: ModelConnectors, pose: LatticePose, out: Set<number>): void {
    out.clear();
    const report = this.report;
    this.solver.evaluate(model, pose, report);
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
    this.solver.evaluate(model, pose, report);
    let connections = 0;
    for (let k = 0; k < report.count; k++) {
      if (report.family[k] !== TRACK_FAMILY) connections++;
    }
    return connections;
  }

  overlapOf(placement: number): number {
    const { model, volumes, boxes, technic, studs, pose } = this.placedAt(placement);
    const moving = this.moving;
    this.moving = placement;
    try {
      this.solver.reinsertWithdrawn();
      this.zones.clear();
      const overlapping = this.firstOverlappingCell(volumes, pose);
      if (overlapping !== NO_OVERLAP) {
        const mated = this.solver.votes(model, pose) > 0;
        const blocking = this.blockingCell(model, boxes, technic, pose, overlapping, mated);
        if (blocking !== NO_OVERLAP) {
          this.nameBlocker(blocking);
          return this.hit.owner;
        }
      }
      return this.studsPushIn(studs, volumes, pose) ? this.hit.owner : NO_PLACEMENT;
    } finally {
      this.moving = moving;
      this.zones.clear();
    }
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

  check(
    model: ModelConnectors,
    volumes: CellVolumes,
    boxes: PartBoxes,
    technic: TechnicSet,
    studs: StudSolids,
    pose: LatticePose,
    tableYPlates: number,
    out: PlacementChoice,
  ): void {
    out.walked = 0;
    this.atCursor(model, volumes, boxes, technic, studs, pose, tableYPlates, out);
    this.zones.clear();
  }

  private chooseAt(out: PlacementChoice, pose: LatticePose, votes: number): void {
    out.x = pose.x;
    out.z = pose.z;
    out.yPlates = pose.yPlates;
    out.rot = pose.rot;
    out.votes = votes;
    out.overlap.owner = NO_PLACEMENT;
  }

  private collectZones(
    model: ModelConnectors,
    boxes: PartBoxes,
    technic: TechnicSet,
    pose: LatticePose,
  ): number {
    this.solver.partMates(model, pose, this.report);
    return this.zones.collect(this.report, boxes, technic, pose, this.placed);
  }
}
