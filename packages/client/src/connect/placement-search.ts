import {
  AXIS_FREE,
  AXIS_NEG_Y,
  AXIS_POS_Y,
  CELL_BOX_INTS,
  CandidatePoses,
  HEIGHT_BOX_INTS,
  MateReport,
  NO_OVERLAP,
  NO_PARTNER,
  NO_PART_INSTANCE,
  NO_SHAPE,
  NO_STUD_TOP,
  ProposalProgress,
  REST_RESTS,
  REST_TIPS,
  REST_UNTOUCHED,
  StudTopLift,
  VolumeIndex,
  axisDimension,
  firstOverlapFrom,
  overlapsAt,
  ModelConnectors,
  type CellParts,
  type CellVolumes,
  type ConnectionSolver,
  type ConnectorTable,
  type FootprintGrid,
  type LatticePose,
  type OverlapHit,
  type PartInstances,
  type RestAnswer,
  type RestModel,
  type SnapMating,
  type SnapWindow,
  type TechnicSet,
  type TrackEnd,
  type VolumeHit,
  NearFootprints,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import { inject, injectable } from "inversify";
import { CONNECTION_SOLVER, REST_FACES, SNAP_MATING, STUD_CLEARANCE } from "../tokens.ts";
import { Candidates, ConnectorBoxes } from "./connector-boxes.ts";
import { TRACK_FAMILY } from "./finders.ts";
import { MateZones, copyBlocker, type OwnerOrder, type PlacedParts } from "./mate-zones.ts";
import { placementBefore } from "./placement-order.ts";
import { BLOCKED, FREE, PoseMemo, UNKNOWN } from "./pose-memo.ts";
import type { FrozenTechnic } from "./frozen-technic.ts";
import type { PartBoxes } from "./part-boxes.ts";
import { NO_CELL, type FrozenVolumes } from "./placeable-volumes.ts";
import {
  CellBounds,
  PosedCells,
  TurnedGrids,
  placeCell,
  posedCellX,
  posedCellZ,
} from "./posed-cells.ts";
import type { RestFaces } from "./rest-faces.ts";
import type { IStudClearance } from "./stud-clearance.ts";
import type { StudSolids } from "./stud-solids.ts";

const ORIGIN_INTS = 3;
const EXTENT_X0 = 0;
const EXTENT_Z0 = 1;
const EXTENT_X1 = 2;
const EXTENT_Z1 = 3;
const EXTENT_INTS = 4;
const Y = 1;
const HANGS = 0;
const RESTS = 1;
const RESTS_PRESSING_UP = 2;
const NO_PLACEMENT = -1;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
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
    volumes: FrozenVolumes,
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
    volumes: FrozenVolumes,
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
    volumes: FrozenVolumes,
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

export type TableCellCovered = (cellX: number, cellZ: number) => boolean;

export const BARE_TABLE: TableCellCovered = () => false;

interface Placed extends PlacedParts {
  readonly item: string;
  readonly model: ModelConnectors;
  readonly volumes: FrozenVolumes;
  readonly technic: FrozenTechnic;
  readonly studs: StudSolids;
  readonly row: number;
  readonly grid: FootprintGrid;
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

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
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
  rise = 0;
  reach = 0;
  joints = 0;
  votes = 0;

  reset(): void {
    this.found = false;
  }

  consider(key: number, rise: number, reach: number, joints: number, votes: number): void {
    if (this.found && !this.outrankedBy(rise, reach, joints, votes)) return;
    this.found = true;
    this.key = key;
    this.rise = rise;
    this.reach = reach;
    this.joints = joints;
    this.votes = votes;
  }

  private outrankedBy(rise: number, reach: number, joints: number, votes: number): boolean {
    if (rise !== this.rise) return rise < this.rise;
    if (reach !== this.reach) return reach < this.reach;
    return joints > this.joints || (joints === this.joints && votes > this.votes);
  }
}

class Flight implements PlacementWindow {
  studTopYPlates = 0;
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
  volumes: FrozenVolumes | null = null;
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
  readonly loose = new Candidate();
  restLevels = new Uint8Array(0);
  levels = 0;
  restsAtCursor = false;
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
  private readonly volumes = new VolumeIndex();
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
  private readonly oneCell = new PosedCells(1);
  private readonly slab = new SlabUnder();
  private readonly hints = new Int32Array(HINTS).fill(NO_OVERLAP);
  private nextHint = 0;
  private readonly scratch = new PosedCells(0);
  private readonly pose = new Pose();
  private readonly hit = placementChoice().overlap;
  private readonly contact: VolumeHit = {
    owner: NO_PLACEMENT,
    instance: NO_PART_INSTANCE,
    bottomLdu: 0,
    topLdu: 0,
  };
  private readonly zones = new MateZones();
  private readonly bounds = new CellBounds();
  private readonly nearFootprints = new NearFootprints();
  private readonly extent = new Int32Array(EXTENT_INTS);
  private readonly grids = new TurnedGrids<FrozenVolumes>();
  private moving = NO_PLACEMENT;
  private cursorOverlaps = false;
  private withheld = NO_PLACEMENTS;
  private readonly withdrawing: Array<[number, Placed]> = [];
  private withdrawingCount = 0;
  private lowestModel: ModelConnectors | null = null;
  private lowestY = Number.POSITIVE_INFINITY;
  private standing = NO_PLACEMENT;
  private readonly rest: RestAnswer = { verdict: REST_UNTOUCHED, owners: [] };
  private readonly levelsFound: number[] = [];
  private laidTrack: ModelConnectors | null = null;

  constructor(
    @inject(CONNECTION_SOLVER) private readonly solver: ConnectionSolver,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
    @inject(STUD_CLEARANCE) private readonly studClearance: IStudClearance,
    @inject(REST_FACES) private readonly rests: RestFaces,
  ) {}

  private readonly isStanding = (owner: number): boolean => owner === this.standing;

  private readonly studTops = new StudTopLift();
  private readonly placedConnectors = (owner: number): Placed | undefined => this.placed.get(owner);
  private readonly exempt = (
    owner: number,
    cellX: number,
    cellZ: number,
    heldCell: number,
  ): boolean => this.bystands(owner) || this.zones.exempts(owner, cellX, cellZ, heldCell);

  private readonly bystands = (owner: number): boolean =>
    owner === this.moving || (this.withheld.size > 0 && this.withheld.has(owner));

  private readonly rival = placementChoice().overlap;
  private leader: Placed | null = null;
  private readonly restingPlaced: Array<Placed | undefined> = [];
  private readonly connectorBoxes = new ConnectorBoxes();
  private readonly strandCandidates = new Candidates();
  private readonly strandedResults: Array<Stranding | undefined> = [];
  private strandRemoved: ReadonlySet<number> = NO_PLACEMENTS;
  private strandReach = 0;
  private sequence = 0;

  private readonly requirePlaced = (placement: number): void => {
    if (!this.placed.has(placement)) throw new RangeError(`placement ${placement} is not placed`);
  };

  private readonly withdrawRest = (placement: number): void => {
    this.rests.remove(placement);
  };

  private readonly restoreRest = (placement: number): void => {
    const placed = this.records[placement];
    if (placed) this.rests.insert(placed.volumes, placed.pose, placement);
  };

  private readonly collectStrandCandidates = (removed: number): void => {
    const removing = this.strandRemoved;
    const candidates = this.strandCandidates;
    this.connectorBoxes.collectReaching(removed, this.strandReach, removing, candidates);
    const placed = this.records[removed];
    if (placed) this.collectRestingOn(removed, placed, removing, candidates);
    if (!placed || placed.model.trackEndCount === 0) return;
    const report = this.report;
    this.solver.familyMates(TRACK_FAMILY, placed.model, placed.pose, report);
    for (let k = 0; k < report.count; k++) {
      this.connectorBoxes.collect(report.partner[k] ?? NO_PARTNER, removing, candidates);
    }
  };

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
    const world = this.scratch.place(volumes, at);
    const bounds = this.bounds.measure(world);
    const yLdu = at.yPlates * PLATE_LDU;
    const grid = this.grids.take(volumes, at.rot, world, bounds, yLdu);
    const row = this.volumes.add(placement, grid, bounds.cellX0, bounds.cellZ0, yLdu);
    this.edits++;
    this.solver.insert(model, at, placement);
    this.connectorBoxes.add(placement, model, at);
    this.studClearance.add(placement, studs, at);
    this.rests.insert(volumes, at, placement);
    const placed: Placed = {
      item,
      model,
      volumes,
      boxes,
      technic,
      studs,
      pose: at,
      row,
      grid,
      cellX0: bounds.cellX0,
      cellZ0: bounds.cellZ0,
      cellX1: bounds.cellX0 + bounds.width - 1,
      cellZ1: bounds.cellZ0 + bounds.depth - 1,
      sequence: this.sequence++,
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
    this.volumes.remove(placed.row);
    this.edits++;
    this.grids.release(placed.volumes, placed.pose.rot, placed.grid);
    this.studClearance.remove(placement);
    this.rests.remove(placement);
    this.solver.remove(placed.model, placed.pose, placement);
    this.connectorBoxes.remove(placement);
    this.placed.delete(placement);
    this.records[placement] = undefined;
  }

  clear(): void {
    if (this.placed.size > 0 || this.laidTrack) {
      this.volumes.clear();
      this.solver.clear();
      this.studClearance.clear();
      this.rests.clear();
      this.connectorBoxes.clear();
      this.placed.clear();
      this.grids.clear();
      this.laidTrack = null;
      this.edits++;
    }
    this.records.length = 0;
  }

  search(
    model: ModelConnectors,
    volumes: FrozenVolumes,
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
    volumes: FrozenVolumes,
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
    const studTopPlates =
      this.cursorOverlaps && reachesBeyondCursor(window)
        ? this.studTops.lowestPlates(
            this.scratch.place(volumes, window),
            this.volumes,
            this.exempt,
            this.placedConnectors,
          )
        : NO_STUD_TOP;
    this.flight.studTopYPlates =
      studTopPlates === NO_STUD_TOP ? window.yPlates : window.yPlates + studTopPlates;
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
    flight.restsAtCursor = out.accepted;
    this.markRestLevels(flight, volumes);
    this.prepareMemo(model, flight.keyCount);
    flight.nextKey = 0;
    flight.resting.reset();
    flight.loose.reset();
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
    volumes: FrozenVolumes,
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
    this.cursorOverlaps = false;
    if (pose.yPlates < tableYPlates) {
      out.footing = "below-table";
      return;
    }
    if (this.blocked(model, volumes, boxes, technic, studs, pose, out.votes > 0, false)) {
      copyHit(this.hit, out.overlap);
      this.cursorOverlaps = true;
      return;
    }
    if (out.votes > 0) out.footing = "mated";
    else if (pose.yPlates === tableYPlates) out.footing = "table";
    else this.footOnFaces(volumes, pose, out);
    out.accepted = out.footing === "mated" || out.footing === "table" || out.footing === "loose";
  }

  private footOnFaces(volumes: RestModel, pose: LatticePose, out: PlacementChoice): void {
    const rest = this.rest;
    this.rests.rests(volumes, pose, this.movingOrNull(), rest);
    out.footedBy = rest.owners[0] ?? NO_PLACEMENT;
    switch (rest.verdict) {
      case REST_RESTS:
        out.footing = "loose";
        return;
      case REST_TIPS:
        out.footing = "tips";
        return;
      case REST_UNTOUCHED:
        out.footing = "nothing";
        return;
      default: {
        const unhandled: never = rest.verdict;
        throw new Error(`unhandled rest verdict ${String(unhandled)}`);
      }
    }
  }

  private movingOrNull(): number | null {
    return this.moving === NO_PLACEMENT ? null : this.moving;
  }

  private markRestLevels(flight: Flight, volumes: RestModel): void {
    const levels = 2 * flight.plates + 1;
    const size = TURNS * levels;
    if (flight.restLevels.length < size) flight.restLevels = new Uint8Array(size);
    flight.restLevels.fill(0, 0, size);
    flight.levels = levels;
    if (flight.restsAtCursor) return;
    const window = this.countPose;
    for (let turn = flight.firstTurn; turn < flight.turns; turn++) {
      window.x = flight.x;
      window.z = flight.z;
      window.yPlates = flight.yPlates;
      window.rot = (flight.rot + turn) % TURNS;
      this.rests.levels(
        volumes,
        window,
        flight.cells,
        flight.plates,
        this.movingOrNull(),
        this.levelsFound,
      );
      const found = this.levelsFound;
      for (let k = 0; k < found.length; k++) {
        const y = found[k] ?? flight.yPlates;
        flight.restLevels[window.rot * levels + (y - flight.yPlates + flight.plates)] = 1;
      }
    }
  }

  private restLevelAt(flight: Flight, pose: LatticePose): boolean {
    const level = pose.yPlates - flight.yPlates + flight.plates;
    return flight.restLevels[pose.rot * flight.levels + level] === 1;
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
      if (flight.resting.found && flight.resting.rise === 0 && reach > flight.resting.reach) {
        flight.nextKey = flight.keyCount;
        return true;
      }
      const slot = memo.slot(pose.x, pose.z, pose.yPlates, pose.rot);
      if (memo.dense[slot] === UNKNOWN) this.countLevel(model, flight, pose.rot, pose.yPlates);
      const dense = memo.dense[slot] ?? 0;
      const proposed = memo.proposed[slot] === 1;
      const restLevel = this.restLevelAt(flight, pose);
      if (dense === 0 && !proposed && !restLevel) continue;
      if (memo.verdict[slot] === 0) {
        const blocked = this.blocked(model, volumes, boxes, technic, studs, pose, proposed, true);
        memo.verdict[slot] = blocked ? BLOCKED : FREE;
      }
      if (memo.verdict[slot] === BLOCKED) continue;
      const votes = dense + this.proposalAt(model, pose, slot);
      if (votes === 0 && !restLevel) continue;
      out.walked++;
      const rise = Math.min(
        Math.abs(pose.yPlates - flight.yPlates),
        Math.abs(pose.yPlates - flight.studTopYPlates),
      );
      if (votes > 0 && this.carriedAt(model, volumes, pose, flight.tableYPlates)) {
        flight.resting.consider(key, rise, reach, this.tieReport.jointCount, votes);
      } else if (votes === 0 && !flight.loose.found && this.restsLooseAt(volumes, pose)) {
        flight.loose.consider(key, rise, reach, 0, 0);
      }
    }
    return true;
  }

  private carriedAt(
    model: ModelConnectors,
    volumes: RestModel,
    pose: LatticePose,
    tableYPlates: number,
  ): boolean {
    const carried = this.support(model, pose, tableYPlates);
    if (carried !== HANGS) return carried === RESTS;
    return this.restsLooseAt(volumes, pose);
  }

  private restsLooseAt(volumes: RestModel, pose: LatticePose): boolean {
    this.rests.rests(volumes, pose, this.movingOrNull(), this.rest);
    return this.rest.verdict === REST_RESTS;
  }

  private finishWalk(flight: Flight): void {
    const out = flight.out;
    const chosen = flight.resting.found ? flight.resting : flight.loose;
    if (!chosen.found || !out) return;
    const pose = this.pose;
    this.decode(flight, chosen.key, pose);
    this.chooseAt(out, pose, chosen.votes);
    out.accepted = true;
    if (chosen.votes > 0) {
      out.footing = "mated";
      return;
    }
    const volumes = flight.volumes;
    if (volumes) this.footOnFaces(volumes, pose, out);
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
    const j = (rest % across) | 0;
    rest = (rest - j) / across;
    const i = (rest % across) | 0;
    rest = (rest - i) / across;
    const level = (rest % levels) | 0;
    rest = (rest - level) / levels;
    const turnRank = (rest % TURN_KEYS) | 0;
    out.x = window.x + (i - window.cells) * STUD_LDU;
    out.z = window.z + (j - window.cells) * STUD_LDU;
    out.yPlates = window.yPlates + level - window.plates;
    out.rot = (window.rot + (turnRank % TURNS)) % TURNS;
    return (rest - turnRank) / TURN_KEYS;
  }

  private blocked(
    model: ModelConnectors,
    volumes: FrozenVolumes,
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
      this.volumes,
      this.placed,
      this.bystands,
      this.ahead,
      this.hit,
    );
  }

  private bodiesMeet(
    model: ModelConnectors,
    volumes: FrozenVolumes,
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

  private firstOverlappingCell(volumes: FrozenVolumes, pose: LatticePose): number {
    const near = this.nearFootprints;
    this.posedExtent(volumes, pose);
    const extent = this.extent;
    this.volumes.footprintsMeeting(
      extent[EXTENT_X0] ?? 0,
      extent[EXTENT_Z0] ?? 0,
      extent[EXTENT_X1] ?? -1,
      extent[EXTENT_Z1] ?? -1,
      this.bystands,
      near,
    );
    if (near.count === 0) return NO_OVERLAP;
    const at = this.firstOverlapNear(volumes, pose, near);
    if (at !== NO_OVERLAP) this.remember(at);
    return at;
  }

  private firstOverlapNear(
    volumes: FrozenVolumes,
    pose: LatticePose,
    near: NearFootprints,
  ): number {
    const scratch = this.scratch.prepare(volumes, pose);
    const extent = this.extent;
    let x0 = extent[EXTENT_X1] ?? 0;
    let z0 = extent[EXTENT_Z1] ?? 0;
    let x1 = extent[EXTENT_X0] ?? 0;
    let z1 = extent[EXTENT_Z0] ?? 0;
    for (let k = 0; k < near.count; k++) {
      x0 = Math.min(x0, Math.max(near.cellX0[k] ?? 0, extent[EXTENT_X0] ?? 0));
      z0 = Math.min(z0, Math.max(near.cellZ0[k] ?? 0, extent[EXTENT_Z0] ?? 0));
      x1 = Math.max(x1, Math.min(near.cellX1[k] ?? 0, extent[EXTENT_X1] ?? 0));
      z1 = Math.max(z1, Math.min(near.cellZ1[k] ?? 0, extent[EXTENT_Z1] ?? 0));
    }
    const rot = isRot90(pose.rot) ? pose.rot : 0;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    const originX = posedCellX(0, 0, pose);
    const originZ = posedCellZ(0, 0, pose);
    const ax = cos * (x0 - originX) - sin * (z0 - originZ);
    const az = sin * (x0 - originX) + cos * (z0 - originZ);
    const bx = cos * (x1 - originX) - sin * (z1 - originZ);
    const bz = sin * (x1 - originX) + cos * (z1 - originZ);
    const fromZ = Math.max(Math.min(az, bz), volumes.minCellZ);
    const toZ = Math.min(Math.max(az, bz), volumes.maxCellZ);
    const fromX = Math.max(Math.min(ax, bx), volumes.minCellX);
    const toX = Math.min(Math.max(ax, bx), volumes.maxCellX);
    for (let localZ = fromZ; localZ <= toZ; localZ++) {
      for (let localX = fromX; localX <= toX; localX++) {
        const cell = volumes.cellAt(localX, localZ);
        if (cell === NO_CELL) continue;
        const cellX = originX + cos * localX + sin * localZ;
        const cellZ = originZ - sin * localX + cos * localZ;
        if (!near.contains(cellX, cellZ)) continue;
        placeCell(volumes, pose, cell, scratch, cell);
        if (!overlapsAt(scratch, this.volumes, this.exempt, this.hit, cell, this.bystands))
          continue;
        scratch.place(volumes, pose);
        return cell;
      }
    }
    return NO_OVERLAP;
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

  private blockingCell(
    model: ModelConnectors,
    boxes: PartBoxes,
    technic: TechnicSet,
    pose: LatticePose,
    overlapping: number,
    exemptable: boolean,
  ): number {
    if (!exemptable || this.collectZones(model, boxes, technic, pose) === 0) return overlapping;
    const placed = this.scratch;
    const uncovered = firstOverlapFrom(
      placed,
      this.volumes,
      this.exempt,
      this.hit,
      NO_OVERLAP,
      this.bystands,
    );
    if (uncovered !== NO_OVERLAP) return uncovered;
    return this.zones.firstOverlap(this.volumes, placed, this.hit);
  }

  private nameBlocker(cell: number): void {
    const hit = this.hit;
    if (this.zones.covers(hit.owner, hit.cellX, hit.cellZ)) {
      this.zones.leastOverlapAt(this.volumes, this.scratch, cell, this.ahead, hit);
      return;
    }
    this.leader = this.placedAt(hit.owner);
    this.volumes.firstOverlap(
      hit.cellX,
      hit.cellZ,
      this.scratch,
      cell,
      this.collectBlocker,
      this.rival,
    );
    this.leader = null;
  }

  private hintBlocks(volumes: FrozenVolumes, pose: LatticePose): boolean {
    const one = this.oneCell;
    one.posedAs(volumes, pose);
    for (let h = 0; h < HINTS; h++) {
      const cell = this.hints[h] ?? NO_OVERLAP;
      if (cell < 0 || cell >= volumes.count) continue;
      placeCell(volumes, pose, cell, one, 0);
      if ((one.topLdu[0] ?? 0) <= (one.bottomLdu[0] ?? 0)) continue;
      const x = one.cellX[0] ?? 0;
      const z = one.cellZ[0] ?? 0;
      if (!this.volumes.firstOverlap(x, z, one, 0, this.exempt, this.hit, this.bystands)) continue;
      this.hit.cellX = x;
      this.hit.cellZ = z;
      return true;
    }
    return false;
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
    const placed = this.scratch.place(volumes, pose);
    const owners: number[] = [];
    const passed = (owner: number): boolean => owner === moving || owners.includes(owner);
    for (let c = 0; c < placed.count; c++) {
      if ((placed.topLdu[c] ?? 0) <= (placed.bottomLdu[c] ?? 0)) continue;
      const x = placed.cellX[c] ?? 0;
      const z = placed.cellZ[c] ?? 0;
      while (this.volumes.firstContactBelow(x, z, placed, c, passed, this.contact)) {
        owners.push(this.contact.owner);
      }
    }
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
      if (restsOnRemoved > 0 && this.restsLoose(other, placed)) continue;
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
    if (!this.rests.onKernel) return;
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

  private restsLoose(placement: number, placed: Placed): boolean {
    this.rests.rests(placed.volumes, placed.pose, placement, this.rest);
    return this.rest.verdict === REST_RESTS;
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

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.solver.pinModels(models);
  }

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    this.withdrawingCount = 0;
    placements.forEach(this.collectWithdrawn);
    this.withheld = placements;
    const withdrawing = this.withdrawing;
    const count = this.withdrawingCount;
    for (let w = 0; w < count; w++) {
      const entry = withdrawing[w];
      if (entry) this.rests.remove(entry[0]);
    }
    try {
      return this.solver.withdrawn(withdrawing, during, count);
    } finally {
      for (let w = 0; w < count; w++) {
        const entry = withdrawing[w];
        if (entry) this.rests.insert(entry[1].volumes, entry[1].pose, entry[0]);
      }
      this.withheld = NO_PLACEMENTS;
    }
  }

  private readonly collectWithdrawn = (placement: number): void => {
    const placed = this.placed.get(placement);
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
    const world = this.scratch.place(placed.volumes, placed.pose);
    const table = tableYPlates * PLATE_LDU;
    this.standing = placement;
    try {
      for (let c = 0; c < world.count; c++) {
        const bottom = world.bottomLdu[c] ?? 0;
        if (bottom > table || (world.topLdu[c] ?? 0) <= bottom) continue;
        const x = world.cellX[c] ?? 0;
        const z = world.cellZ[c] ?? 0;
        if (covered(x, z)) continue;
        const slab = this.slab.under(x, z, bottom);
        if (!this.volumes.firstOverlap(x, z, slab, 0, this.isStanding, this.hit)) return true;
      }
      return false;
    } finally {
      this.standing = NO_PLACEMENT;
    }
  }

  private placedAt(placement: number): Placed {
    const placed = this.records[placement];
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    return placed;
  }

  check(
    model: ModelConnectors,
    volumes: FrozenVolumes,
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
    out.footing = "nothing";
    out.footedBy = NO_PLACEMENT;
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
