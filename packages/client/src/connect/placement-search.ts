import {
  CandidatePoses,
  type EditCheckOp,
  MateReport,
  NO_PARTNER,
  NO_PART_INSTANCE,
  ProposalProgress,
  ModelConnectors,
  type CellVolumes,
  type ConnectionSolver,
  type ConnectorTable,
  type KernelModelTable,
  type LatticePose,
  type OverlapHit,
  type PartInstances,
  type SnapMating,
  type SnapWindow,
  type ModelTrackPiece,
  type TrackEnd,
} from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { inject, injectable } from "inversify";
import type { ITrackNetwork } from "../layout/track-network.ts";
import {
  BODY_INDEX,
  CONNECTION_SOLVER,
  HOLE_PINS,
  REST_FACES,
  SNAP_MATING,
  TRACK_NETWORK,
} from "../tokens.ts";
import type { IHoleWorld } from "../edit/hole-pins.ts";
import {
  LazyHeld,
  type HeldCells,
  type IBodyIndex,
  type SearchBody,
  type TableCellCovered,
} from "./body-index.ts";
import { KernelEditChecks } from "../layout/kernel-edit-checks.ts";
import { placementBefore } from "./placement-order.ts";
import type { FrozenVolumes } from "./placeable-volumes.ts";
import { PosedCells } from "./posed-cells.ts";
import type { RestFaces } from "./rest-faces.ts";
import {
  KernelPlacementCheck,
  PlacementCheckAnswer,
  copyHit,
} from "../layout/kernel-placement-check.ts";
import { KernelPlacementWalk, type WalkScratch } from "../layout/kernel-placement-walk.ts";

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

export interface IPlacementSearch {
  model(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd>,
    trackPieces?: ReadonlyArray<ModelTrackPiece>,
    table?: KernelModelTable,
  ): ModelConnectors;
  add(placement: number, body: PlacementBody, pose: LatticePose, item: string): void;
  remove(placement: number): void;
  insertFixed(owner: number, model: ModelConnectors): void;
  removeFixed(owner: number): void;
  clear(): void;
  search(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void;
  begin(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number;
  advance(ticket: number, deadlineMs: number): SearchStep;
  step(ticket: number, budget: number): SearchStep;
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
  check(body: PlacementBody, pose: LatticePose, tableYPlates: number, out: PlacementChoice): void;
  accepts(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    overlap: OverlapHit,
  ): boolean;
  revision(): number;
  has(placement: number): boolean;
  holdingMates(placement: number, holders?: Set<number>): number;
  matedPartners(placement: number, out: Set<number>): void;
  matedPartnersOf(placements: ReadonlySet<number>, out: Set<number>): void;
  heldBy(asked: Int32Array, count: number, connections: Int32Array): void;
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

interface Placed {
  readonly item: string;
  readonly body: PlacementBody;
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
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

@injectable()
export class PlacementSearch implements IPlacementSearch {
  private readonly placed = new Map<number, Placed>();
  private readonly fixed = new Map<number, PosedConnectors>();
  private readonly records: Array<Placed | undefined> = [];
  private readonly report = new MateReport();
  private readonly pluginMates = new MateReport();
  private readonly answer = new PlacementCheckAnswer();
  private checker: KernelPlacementCheck | null = null;
  private walker: KernelPlacementWalk | null = null;
  private editChecks: KernelEditChecks | null = null;
  private editPayload = new Int32Array(16);
  private payloadAt = 1;
  private readonly stageId = (id: number): void => void (this.editPayload[this.payloadAt++] = id);
  private readonly onePartner = new Set<number>();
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
  private withheld = NO_PLACEMENTS;
  private readonly withdrawing: Array<[number, PosedConnectors]> = [];
  private withdrawingCount = 0;

  constructor(
    @inject(CONNECTION_SOLVER) private readonly solver: ConnectionSolver,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
    @inject(HOLE_PINS) private readonly holes: IHoleWorld,
    @inject(BODY_INDEX) private readonly bodies: IBodyIndex,
    @inject(REST_FACES) private readonly rests: RestFaces,
    @inject(TRACK_NETWORK) trackNetwork: Pick<ITrackNetwork, "onLaidChange">,
  ) {
    trackNetwork.onLaidChange(() => {
      this.edits++;
      this.editChecks?.networkChanged();
    });
  }

  private readonly heldCells = new LazyHeld(this.scratch);

  private held(local: CellVolumes, pose: LatticePose): HeldCells {
    return this.heldCells.as(local, pose);
  }

  private readonly restingPlaced: Array<Placed | undefined> = [];
  private readonly strandedResults: Array<Stranding | undefined> = [];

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
    if (placed) this.rests.insert(placed.body.volumes, placed.pose, placement);
  };

  model(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    ends: ReadonlyArray<TrackEnd>,
    pieces: ReadonlyArray<ModelTrackPiece> = [],
    table = ModelConnectors.table(this.solver.engine.kernel, parts, instances, this.mating.shapes),
  ): ModelConnectors {
    return ModelConnectors.fromTable(table, parts, instances, this.mating.shapes, ends, pieces);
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
    this.rests.insert(volumes, at, placement);
    this.editEngine().track(placement, model);
    const placed: Placed = {
      item,
      body,
      model,
      pose: at,
    };
    this.placed.set(placement, placed);
    while (this.records.length < placement) this.records.push(undefined);
    this.records[placement] = placed;
  }

  insertFixed(owner: number, model: ModelConnectors): void {
    if (this.fixed.has(owner)) throw new RangeError(`fixed connectors ${owner} are already in`);
    this.solver.insert(model, FIXED_POSE, owner);
    this.editEngine().track(owner, model);
    this.fixed.set(owner, { model, pose: FIXED_POSE });
    this.edits++;
  }

  removeFixed(owner: number): void {
    const fixed = this.fixed.get(owner);
    if (!fixed) throw new RangeError(`fixed connectors ${owner} aren't in`);
    this.solver.remove(fixed.model, FIXED_POSE, owner);
    this.editChecks?.untrack(owner);
    this.fixed.delete(owner);
    this.edits++;
  }

  remove(placement: number): void {
    const placed = this.placedAt(placement);
    this.bodies.remove(placement);
    this.edits++;
    this.rests.remove(placement);
    this.solver.remove(placed.model, placed.pose, placement);
    this.holes.remove(placement);
    this.editChecks?.untrack(placement);
    this.placed.delete(placement);
    this.records[placement] = undefined;
  }

  clear(): void {
    if (this.placed.size > 0 || this.fixed.size > 0) {
      this.bodies.clear();
      this.solver.clear();
      this.holes.clear();
      this.rests.clear();
      this.editChecks?.clear();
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
    return this.walks().advanceUntil(deadlineMs, out) === "settled" ? this.settled() : "running";
  }

  step(ticket: number, budget: number): SearchStep {
    const out = this.flown(ticket);
    if (!out) return "stale";
    return this.walks().advance(budget, out) === "settled" ? this.settled() : "running";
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

  private settled(): SearchStep {
    this.cancel();
    return "settled";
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

  private editEngine(): KernelEditChecks {
    const index = this.bodies.checkIndex();
    let edits = this.editChecks;
    if (edits?.bodies !== index) {
      edits = new KernelEditChecks(index.kernel, this.solver, index, this.rests.kernel);
      this.editChecks = edits;
    }
    return edits;
  }

  private payload(length: number): Int32Array {
    if (this.editPayload.length < length) this.editPayload = new Int32Array(length * 2);
    return this.editPayload;
  }

  private editCheck(op: EditCheckOp, length: number): Int32Array {
    if (this.withheld.size === 0) this.solver.reinsertWithdrawn();
    return this.editEngine().run(op, this.editPayload, length);
  }

  strandedByRemoval(placements: ReadonlySet<number>, restsOnTable: RestsOnTable): Stranding {
    placements.forEach(this.requirePlaced);
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    this.payload(placements.size + 1)[0] = placements.size;
    this.payloadAt = 1;
    placements.forEach(this.stageId);
    const stranded = this.editCheck("strand", this.payloadAt);
    const count = this.editEngine().answered;
    for (let c = 0; c < count; c++) {
      const other = stranded[c] ?? NO_PLACEMENT;
      if (!restsOnTable(other)) return this.strandedResult(other);
    }
    return NOT_STRANDED;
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
    this.placedAt(placement);
    this.payload(1)[0] = placement;
    const found = this.editCheck("holders", 1);
    const count = this.editEngine().answered;
    if (holders) for (let k = 1; k < count; k++) holders.add(found[k] ?? NO_PARTNER);
    return count - 1;
  }

  matedPartners(placement: number, out: Set<number>): void {
    this.onePartner.clear();
    this.onePartner.add(placement);
    this.matedPartnersOf(this.onePartner, out);
  }

  matedPartnersOf(placements: ReadonlySet<number>, out: Set<number>): void {
    const payload = this.payload(placements.size + 1);
    payload[0] = placements.size;
    let at = 1;
    for (const id of placements) {
      this.placedAt(id);
      payload[at++] = id;
    }
    const partners = this.editCheck("partners", at);
    const count = this.editEngine().answered;
    for (let k = 0; k < count; k++) out.add(partners[k] ?? NO_PARTNER);
  }

  heldBy(asked: Int32Array, count: number, connections: Int32Array): void {
    const payload = this.payload(count * 2 + 1);
    payload[0] = count;
    for (let i = 0; i < count * 2; i++) payload[i + 1] = asked[i] ?? 0;
    const answered = this.editCheck("support", count * 2 + 1);
    for (let i = 0; i < count; i++) connections[i] = answered[i] ?? 0;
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
    this.placedAt(placement);
    this.payload(1)[0] = placement;
    return this.editCheck("holders", 1)[0] ?? 0;
  }

  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean {
    this.placedAt(placement);
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const payload = this.payload(4);
    payload[0] = 1;
    payload[1] = placement;
    payload[2] = dxLdu;
    payload[3] = dzLdu;
    return this.editCheck("keeps", 4)[0] === 1;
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
      this.held(placed.body.volumes, placed.pose),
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
