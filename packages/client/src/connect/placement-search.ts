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
  NO_STUD_TOP,
  ProposalProgress,
  REST_RESTS,
  REST_TIPS,
  REST_UNTOUCHED,
  StudTopLift,
  axisDimension,
  ModelConnectors,
  type CellVolumes,
  type ConnectionSolver,
  type ConnectorTable,
  type LatticePose,
  type OverlapHit,
  type PartInstances,
  type RestAnswer,
  type RestModel,
  type SnapMating,
  type SnapWindow,
  type TechnicSet,
  type ModelTrackPiece,
  type TrackEnd,
  NearFootprints,
} from "@brr/domain";
import { PLATE_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import { inject, injectable } from "inversify";
import type { ITrackNetwork } from "../layout/track-network.ts";
import {
  BODY_INDEX,
  CONNECTION_SOLVER,
  HOLE_PINS,
  REST_FACES,
  SNAP_MATING,
  STUD_CLEARANCE,
  TRACK_NETWORK,
} from "../tokens.ts";
import type { IHoleWorld } from "../edit/hole-pins.ts";
import {
  HeldPartIndex,
  LazyHeld,
  LiveExemptions,
  PartlyPosedHeld,
  type BodyExemptions,
  type HeldCells,
  type IBodyIndex,
  type TableCellCovered,
} from "./body-index.ts";
import { Candidates, ConnectorBoxes } from "./connector-boxes.ts";
import { TRACK_FAMILY } from "./finders.ts";
import { MateZones, copyBlocker, type OwnerOrder, type PlacedParts } from "./mate-zones.ts";
import { placementBefore } from "./placement-order.ts";
import { BLOCKED, FREE, PoseMemo, UNKNOWN } from "./pose-memo.ts";
import type { FrozenTechnic } from "./frozen-technic.ts";
import type { PartBoxes } from "./part-boxes.ts";
import { NO_CELL, type FrozenVolumes } from "./placeable-volumes.ts";
import { PosedCells, placeCell, posedCellX, posedCellZ } from "./posed-cells.ts";
import type { RestFaces } from "./rest-faces.ts";
import type { IStudClearance } from "./stud-clearance.ts";
import type { StudSolids } from "./stud-solids.ts";

const POSE_WORDS = 4;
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
const RESTS_ON_ADDED_PINS = 3;
const NO_PLACEMENT = -1;
const NO_CONNECTOR_FACING_DOWN = 0x3fff_ffff;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();

function standsWithoutAddedPins(support: number): boolean {
  return support === RESTS || support === RESTS_PRESSING_UP;
}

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
    trackPieces?: ReadonlyArray<ModelTrackPiece>,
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
  insertFixed(owner: number, model: ModelConnectors): void;
  removeFixed(owner: number): void;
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
  restingOnInto(
    volumes: CellVolumes,
    pose: LatticePose,
    moving: number | null,
    out: number[],
  ): number;
  bridgesChanged(): void;
  strandedByRemoval(placements: ReadonlySet<number>, restsOnTable: RestsOnTable): Stranding;
  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T;
  settleWithdrawn(): void;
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
  matedPartners(placement: number, out: Set<number>): void;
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

const FIXED_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };

@injectable()
export class PlacementSearch implements IPlacementSearch {
  private readonly placed = new Map<number, Placed>();
  private readonly fixed = new Map<number, PosedConnectors>();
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
  private readonly passedPose = new Pose();
  private readonly hit = placementChoice().overlap;
  private readonly zones = new MateZones();
  private readonly nearFootprints = new NearFootprints();
  private readonly extent = new Int32Array(EXTENT_INTS);
  private moving = NO_PLACEMENT;
  private levelSlots = new Int32Array(0);
  private levelPoses = new Int32Array(0);
  private cursorOverlaps = false;
  private withheld = NO_PLACEMENTS;
  private readonly withdrawing: Array<[number, PosedConnectors]> = [];
  private withdrawingCount = 0;
  private lowestModel: ModelConnectors | null = null;
  private lowestY = NO_CONNECTOR_FACING_DOWN;
  private readonly rest: RestAnswer = { verdict: REST_UNTOUCHED, owners: [] };
  private readonly levelsFound: number[] = [];

  constructor(
    @inject(CONNECTION_SOLVER) private readonly solver: ConnectionSolver,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
    @inject(STUD_CLEARANCE) private readonly studClearance: IStudClearance,
    @inject(HOLE_PINS) private readonly holes: IHoleWorld,
    @inject(BODY_INDEX) private readonly bodies: IBodyIndex,
    @inject(REST_FACES) private readonly rests: RestFaces,
    @inject(TRACK_NETWORK) trackNetwork: Pick<ITrackNetwork, "onLaidChange">,
  ) {
    trackNetwork.onLaidChange(() => {
      this.edits++;
    });
    this.exemptions = new LiveExemptions(
      () => this.moving,
      () => this.withheld,
      this.zones,
    );
    this.heldParts = new HeldPartIndex(this.bodies, this.heldCells);
  }

  private readonly exemptions: BodyExemptions;
  private readonly heldCells = new LazyHeld(this.scratch);
  private readonly nearHeld = new PartlyPosedHeld(this.scratch);
  private readonly heldParts: HeldPartIndex;

  private held(local: CellVolumes, pose: LatticePose): HeldCells {
    return this.heldCells.as(local, pose);
  }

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
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
  ): ModelConnectors {
    return ModelConnectors.fromParts(parts, instances, this.mating, trackEnds, trackPieces);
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
    this.holes.insert(placement, model, at);
    this.connectorBoxes.add(placement, model, at);
    this.studClearance.add(placement, studs, at);
    this.rests.insert(volumes, at, placement);
    this.posedExtent(volumes, at);
    const extent = this.extent;
    const placed: Placed = {
      item,
      model,
      volumes,
      boxes,
      technic,
      studs,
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
    this.studClearance.remove(placement);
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
      this.studClearance.clear();
      this.rests.clear();
      this.connectorBoxes.clear();
      this.placed.clear();
      this.fixed.clear();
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
            this.held(volumes, window).posed,
            this.heldParts,
            this.exempt,
            this.placedConnectors,
          )
        : NO_STUD_TOP;
    this.flight.studTopYPlates =
      studTopPlates === NO_STUD_TOP ? window.yPlates : window.yPlates + studTopPlates;
    if (
      !reachesBeyondCursor(window) ||
      (matedAtCursor && standsWithoutAddedPins(this.support(model, this.pose, tableYPlates)))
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
    const pose = this.pose.wholeFrom(window);
    this.chooseAt(out, pose, this.solver.votes(model, pose) + this.bridged(model, pose));
    out.walked++;
    out.accepted = false;
    this.cursorOverlaps = false;
    const blocked = this.blocked(model, volumes, boxes, technic, studs, pose, out.votes > 0, false);
    if (blocked) copyHit(this.hit, out.overlap);
    if (pose.yPlates < tableYPlates) {
      out.footing = "below-table";
      return;
    }
    if (blocked) {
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
      window.x = asWhole(flight.x);
      window.z = asWhole(flight.z);
      window.yPlates = asWhole(flight.yPlates);
      window.rot = asWhole((flight.rot + turn) % TURNS);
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
    counted.rot = asWhole(rot);
    counted.yPlates = asWhole(yPlates);
    const dyLdu = (yPlates - window.yPlates) * PLATE_LDU;
    const across = 2 * window.cells + 1;
    if (this.levelSlots.length < across * across) {
      this.levelSlots = new Int32Array(across * across);
      this.levelPoses = new Int32Array(across * across * POSE_WORDS);
    }
    let fresh = 0;
    for (let i = -window.cells; i <= window.cells; i++) {
      const dx = i * STUD_LDU;
      for (let j = -window.cells; j <= window.cells; j++) {
        const dz = j * STUD_LDU;
        if (dx * dx + dz * dz + dyLdu * dyLdu > radiusSquared) continue;
        counted.x = asWhole(window.x + dx);
        counted.z = asWhole(window.z + dz);
        const slot = memo.slot(counted.x, counted.z, yPlates, rot);
        if (memo.dense[slot] !== UNKNOWN) continue;
        memo.dense[slot] = this.solver.denseVotes(model, counted);
        this.levelSlots[fresh] = slot;
        const word = fresh * POSE_WORDS;
        this.levelPoses[word] = counted.x;
        this.levelPoses[word + 1] = counted.z;
        this.levelPoses[word + 2] = yPlates;
        this.levelPoses[word + 3] = rot;
        fresh++;
      }
    }
    if (fresh === 0) return;
    const bridged = this.holes.countPoses(
      model,
      this.levelPoses,
      fresh,
      this.moving === NO_PLACEMENT ? null : this.moving,
    );
    if (!bridged) return;
    for (let k = 0; k < fresh; k++) {
      const slot = this.levelSlots[k] ?? 0;
      memo.dense[slot] = (memo.dense[slot] ?? 0) + (bridged[k] ?? 0);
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
    this.solver.evaluate(model, this.whole(pose), report);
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
    if (!carried) return this.bridged(model, pose) > 0 ? RESTS_ON_ADDED_PINS : HANGS;
    return pressesUp ? RESTS_PRESSING_UP : RESTS;
  }

  private lowestFacingDown(model: ModelConnectors): number {
    if (model === this.lowestModel) return this.lowestY;
    let lowest = NO_CONNECTOR_FACING_DOWN;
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
    out.x = asWhole(window.x + (i - window.cells) * STUD_LDU);
    out.z = asWhole(window.z + (j - window.cells) * STUD_LDU);
    out.yPlates = asWhole(window.yPlates + level - window.plates);
    out.rot = asWhole((window.rot + (turnRank % TURNS)) % TURNS);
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
      this.bodies,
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
    const at = this.firstOverlapAmongNear(volumes, pose);
    this.held(volumes, pose);
    if (at !== NO_OVERLAP) this.remember(at);
    return at;
  }

  private firstOverlapAmongNear(volumes: FrozenVolumes, pose: LatticePose): number {
    const near = this.nearFootprints;
    this.posedExtent(volumes, pose);
    const extent = this.extent;
    this.bodies.footprintsMeeting(
      extent[EXTENT_X0] ?? 0,
      extent[EXTENT_Z0] ?? 0,
      extent[EXTENT_X1] ?? -1,
      extent[EXTENT_Z1] ?? -1,
      this.bystands,
      near,
    );
    if (near.count === 0) return NO_OVERLAP;
    return this.firstOverlapNear(volumes, pose, near);
  }

  private firstOverlapNear(
    volumes: FrozenVolumes,
    pose: LatticePose,
    near: NearFootprints,
  ): number {
    const scratch = this.scratch.prepare(volumes, pose);
    const held = this.nearHeld.as(volumes, pose);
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
        if ((scratch.topLdu[cell] ?? 0) <= (scratch.bottomLdu[cell] ?? 0)) continue;
        const x = scratch.cellX[cell] ?? 0;
        const z = scratch.cellZ[cell] ?? 0;
        if (!this.bodies.firstOverlapAt(held, x, z, cell, this.exempt, this.hit)) continue;
        this.hit.cellX = x;
        this.hit.cellZ = z;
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

  private hintBlocks(volumes: FrozenVolumes, pose: LatticePose): boolean {
    const held = this.held(volumes, pose);
    return (
      this.bodies.firstOverlapAtHints(held, this.hints, this.exemptions, this.hit) !== NO_OVERLAP
    );
  }

  private hitPairJoins(model: ModelConnectors, pose: LatticePose): boolean {
    const hit = this.hit;
    return this.solver.joinsPart(
      model,
      this.whole(pose),
      hit.candidateInstance,
      hit.owner,
      hit.instance,
    );
  }

  private remember(cell: number): void {
    for (let h = 0; h < HINTS; h++) if (this.hints[h] === cell) return;
    this.hints[this.nextHint] = cell;
    this.nextHint = (this.nextHint + 1) % HINTS;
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

  private bridged(model: ModelConnectors, pose: LatticePose): number {
    return this.holes.count(model, pose, this.moving === NO_PLACEMENT ? null : this.moving);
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
    const withdrawing = this.withdrawing;
    const count = this.withdrawingCount;
    for (let w = 0; w < count; w++) this.withdrawRest(withdrawing[w]?.[0] ?? NO_PLACEMENT);
    try {
      return this.solver.withdrawn(withdrawing, during, count);
    } finally {
      for (let w = 0; w < count; w++) this.restoreRest(withdrawing[w]?.[0] ?? NO_PLACEMENT);
      this.withheld = NO_PLACEMENTS;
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

  holdingMates(placement: number): number {
    const { model, pose } = this.placedAt(placement);
    const report = this.report;
    this.solver.evaluate(model, this.whole(pose), report);
    let holding = 0;
    for (let k = 0; k < report.count; k++) {
      if (report.family[k] === TRACK_FAMILY) continue;
      if (model.axis[report.connector[k] ?? 0] !== AXIS_POS_Y) holding++;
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
    const { model, volumes, boxes, technic, studs, pose } = this.placedAt(placement);
    const moving = this.moving;
    this.moving = placement;
    try {
      this.solver.reinsertWithdrawn();
      this.zones.clear();
      const overlapping = this.firstOverlappingCell(volumes, pose);
      if (overlapping !== NO_OVERLAP) {
        const mated = this.solver.votes(model, this.whole(pose)) > 0;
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
    this.solver.partMates(model, this.whole(pose), this.report);
    return this.zones.collect(this.report, boxes, technic, pose, this.placed);
  }
}
