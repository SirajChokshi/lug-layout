import { PART_CELL_HEIGHT_INTS, PART_CELL_PLAN_INTS } from "@brr/catalog";
import {
  ENVELOPE_BOX_FLOATS,
  ENVELOPE_SEGMENT_FLOATS,
  PART_COLUMN_WORDS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  posedBoxBounds,
  type EnvelopeParts,
  type GuideGeometry,
  type KernelBogie,
  type KernelClearance,
  type KernelGuide,
  type KernelGuideway,
  type KernelPartColumns,
  type KernelRoute,
  type KernelTrainSection,
} from "@brr/domain";
import {
  HALF_TURN_16,
  PLATE_LDU,
  isRot90,
  normalizeHeading16,
  rot90Cos,
  rot90Sin,
  type Pose16,
  type Rot90,
} from "@brr/math";
import type { PieceKind } from "@brr/schema/bundle";
import type { IPartSolids } from "../catalog/part-solids.ts";
import type { PlayModel } from "../play/play-models.ts";
import type { ConsistVehicle, RigidBodyInstances } from "../sim/consist.ts";
import type { EnvelopeKernel, EnvelopeResult } from "../layout/layout-envelope-kernel.ts";
import { railTopOfPlacement, type RailTrack } from "./rail-track.ts";
import { withoutYear } from "../catalog/model-label.ts";
import { trainLabel, type RailTrain } from "./rail-yard.ts";

const MIN_Y = 1;
const MAX_Y = 4;
const QUARTER_SLACK = 1e-9;
export const CLEARANCE_BUDGET = 20_000;
const OUTLINE_PAIRS_PER_CALL = 1;
const CHECK_UNITS_PER_CALL = 1;
const PASSING_UNITS_PER_CALL = 32;

export interface ClearanceSources {
  kernel(): EnvelopeKernel | null;
  rails(): RailTrack | null;
  trains(): ReadonlyArray<RailTrain>;
  trainsVersion(): number;
  namesVersion(): number;
  solids(): IPartSolids;
  answeredJobs(): Uint32Array;
}

export type EnvelopeState =
  | { readonly kind: "noEngine" }
  | { readonly kind: "noTrains" }
  | {
      readonly kind: "ready";
      readonly trains: ReadonlyArray<string>;
      readonly unmeasured: ReadonlyArray<string>;
      readonly refusedPieces: number;
    }
  | { readonly kind: "failed"; readonly trains: ReadonlyArray<string>; readonly reason: string };

export type TrainClearance =
  | { readonly kind: "clear" }
  | { readonly kind: "unsure"; readonly trains: ReadonlyArray<string> }
  | {
      readonly kind: "blocks";
      readonly train: string;
      readonly sections: ReadonlyArray<number>;
      readonly piece: number;
      readonly where: string | null;
      readonly xLdu: number;
      readonly zLdu: number;
    };

const CLEAR: TrainClearance = { kind: "clear" };
const NO_SEGMENTS = new Float64Array(0);
const NO_ENGINE: EnvelopeState = { kind: "noEngine" };
const NO_TRAINS: EnvelopeState = { kind: "noTrains" };
const ENVELOPE_MADE: EnvelopeResult = { made: true, failed: null };
const NEVER_ASKED = 0;

const PIECE_PHRASE: Readonly<Record<PieceKind, string>> = {
  straight: "a straight",
  curve: "a curve",
  switch: "a switch",
  crossing: "a crossing",
};

function coefficientsOf(pose: Pose16): number[] {
  return pose.position.map((coefficient) => Number(coefficient));
}

export function guidewayOf(rails: RailTrack): KernelGuideway {
  const { graph, play } = rails;
  const { layout, pieces } = play;
  const routes: KernelRoute[] = [];
  for (let edge = 0; edge < graph.edgeCount; edge += 2) {
    const placement = graph.edgePlacement[edge] ?? 0;
    const piece = pieces[layout.piece(placement)];
    const route = piece?.routes[graph.edgeRoute[edge] ?? 0];
    if (!route) throw new Error(`track edge ${edge} has no catalog route`);
    const start = layout.connectorPose(placement, route.from);
    const end = layout.connectorPose(placement, route.to);
    const frame = layout.frame(placement);
    const railTop = railTopOfPlacement(play, placement);
    const fromTop = railTop + layout.endYPlates(placement, route.from) * PLATE_LDU;
    const toTop = railTop + layout.endYPlates(placement, route.to) * PLATE_LDU;
    routes.push({
      start: {
        coefficients: coefficientsOf(start),
        heading: normalizeHeading16(start.heading + HALF_TURN_16),
      },
      end: { coefficients: coefficientsOf(end), heading: end.heading },
      segments: route.segments,
      railLowLdu: Math.min(fromTop, toTop),
      railHighLdu: Math.max(fromTop, toTop),
      slope: fromTop === toTop ? 0 : Math.abs(toTop - fromTop) / route.lengthLdu,
      frameXLdu: frame.xLdu,
      frameZLdu: frame.zLdu,
      owner: placement,
    });
  }
  return { routes, successorStart: graph.successorStart, successors: graph.successors };
}

function rigidBoxes(
  rigid: RigidBodyInstances,
  model: PlayModel,
  solids: IPartSolids,
  railTopY: number,
): Float64Array {
  const out = new Float64Array(rigid.instances.length * ENVELOPE_BOX_FLOATS);
  for (let k = 0; k < rigid.instances.length; k++) {
    const part = model.model.partIndex[rigid.instances[k] ?? 0] ?? 0;
    const at = k * SOLID_BOX_FLOATS;
    posedBoxBounds(rigid.transforms, k * SOLID_MATRIX_FLOATS, solids.box(part), 0, out, at);
    out[at + MIN_Y] = (out[at + MIN_Y] ?? 0) - railTopY;
    out[at + MAX_Y] = (out[at + MAX_Y] ?? 0) - railTopY;
  }
  return out;
}

function quarterTurn(vehicle: ConsistVehicle, model: PlayModel): Rot90 | null {
  const yaw = (vehicle.part ?? model.model.vehicles[vehicle.vehicle])?.yaw ?? Number.NaN;
  const quarters = yaw / (Math.PI / 2) + (vehicle.reversed ? 2 : 0);
  const whole = Math.round(quarters);
  const turn = ((whole % 4) + 4) % 4;
  return Math.abs(quarters - whole) < QUARTER_SLACK && isRot90(turn) ? turn : null;
}

function columnsOf(
  rigid: RigidBodyInstances,
  vehicle: ConsistVehicle,
  model: PlayModel,
  solids: IPartSolids,
): KernelPartColumns | null {
  const { cells, partTransforms, instanceCount } = model.model;
  const turn = quarterTurn(vehicle, model);
  if (!cells?.partCells || turn === null) return null;
  const { start, instance, cellBox, heightBox } = cells.partCells;
  const { instances, transforms } = rigid;
  const partOf = new Int32Array(instanceCount).fill(-1);
  for (let part = 0; part < instances.length; part++) partOf[instances[part] ?? 0] = part;
  const counts = new Uint32Array(instances.length);
  let total = 0;
  for (let e = 0; e < instance.length; e++) {
    const part = partOf[instance[e] ?? 0] ?? -1;
    if (part < 0) continue;
    counts[part] = (counts[part] ?? 0) + 1;
    total++;
  }
  const next = new Uint32Array(instances.length);
  for (let part = 1; part < instances.length; part++) {
    next[part] = (next[part - 1] ?? 0) + (counts[part - 1] ?? 0);
  }
  const entries = new Int32Array(total * PART_COLUMN_WORDS);
  for (let cell = 0; cell + 1 < start.length; cell++) {
    for (let e = start[cell] ?? 0; e < (start[cell + 1] ?? 0); e++) {
      const part = partOf[instance[e] ?? 0] ?? -1;
      if (part < 0) continue;
      const slot = next[part] ?? 0;
      next[part] = slot + 1;
      const at = slot * PART_COLUMN_WORDS;
      entries[at] = cell % cells.width;
      entries[at + 1] = Math.floor(cell / cells.width);
      for (let k = 0; k < PART_CELL_PLAN_INTS; k++) {
        entries[at + 2 + k] = cellBox[e * PART_CELL_PLAN_INTS + k] ?? 0;
      }
      for (let k = 0; k < PART_CELL_HEIGHT_INTS; k++) {
        entries[at + 6 + k] = heightBox[e * PART_CELL_HEIGHT_INTS + k] ?? 0;
      }
    }
  }
  const from = (instances[0] ?? 0) * SOLID_MATRIX_FLOATS;
  const x = cells.originX - (partTransforms[from + 3] ?? 0);
  const z = cells.originZ - (partTransforms[from + 11] ?? 0);
  return {
    turn,
    offsetLdu: [
      (transforms[3] ?? 0) + rot90Cos(turn) * x + rot90Sin(turn) * z,
      cells.restY - vehicle.railTopY,
      (transforms[11] ?? 0) - rot90Sin(turn) * x + rot90Cos(turn) * z,
    ],
    studReachLdu: solids.studReach(),
    counts,
    entries,
  };
}

export function sectionOf(
  vehicle: ConsistVehicle,
  model: PlayModel,
  solids: IPartSolids,
  start: number,
): KernelTrainSection | null {
  const geometry = vehicle.spec.geometry;
  if (!geometry) return null;
  const bogies: KernelBogie[] = [];
  const guide = (gear: GuideGeometry, rigid: RigidBodyInstances | null): KernelGuide => {
    if (!gear.pivots) return { kind: "axle", xLdu: gear.pivotXLdu, zLdu: gear.pivotZLdu };
    bogies.push({
      leadLdu: gear.leadAxleXLdu,
      trailLdu: gear.trailAxleXLdu,
      axleZLdu: gear.axleZLdu,
      pivotXLdu: gear.pivotXLdu,
      pivotZLdu: gear.pivotZLdu,
      boxes: rigid ? rigidBoxes(rigid, model, solids, vehicle.railTopY) : new Float64Array(0),
      columns: rigid ? columnsOf(rigid, vehicle, model, solids) : null,
    });
    return { kind: "bogie", bogie: bogies.length - 1 };
  };
  const front = guide(geometry.front, vehicle.frontBogie);
  const rear = guide(geometry.rear, vehicle.rearBogie);
  return {
    front,
    rear,
    bogies,
    body: rigidBoxes(vehicle.body, model, solids, vehicle.railTopY),
    bodyColumns: columnsOf(vehicle.body, vehicle, model, solids),
    starts: [start],
  };
}

function sameTrains(a: ReadonlyArray<RailTrain>, b: ReadonlyArray<RailTrain>): boolean {
  if (a.length !== b.length) return false;
  for (let t = 0; t < a.length; t++) {
    const left = a[t];
    const right = b[t];
    if (!left || !right) return false;
    if (left.handle !== right.handle || left.head.edge !== right.head.edge) return false;
    if (left.consist !== right.consist) return false;
  }
  return true;
}

interface SectionName {
  readonly train: number;
  readonly vehicle: string | null;
}

interface Built {
  readonly kernel: EnvelopeKernel;
  readonly rails: RailTrack;
  readonly trains: ReadonlyArray<RailTrain>;
  guideway: number | null;
  envelope: number | null;
  readonly sections: ReadonlyArray<SectionName>;
  readonly unmeasured: ReadonlyArray<number>;
  readonly labels: ReadonlyArray<string>;
  readonly unsure: TrainClearance;
  readonly named: ReadonlyArray<string>;
  state: EnvelopeState | null;
}

function settledState(built: Built): EnvelopeState | null {
  const { kernel, guideway, envelope, named, rails } = built;
  if (guideway === null) return built.state;
  const result = kernel.guidewayResult(guideway);
  if (result === null) return null;
  if (result.failed !== null) return { kind: "failed", trains: named, reason: result.failed };
  const made = envelope === null ? ENVELOPE_MADE : kernel.envelopeResult(envelope);
  if (made === null) return null;
  if (made.failed !== null) return { kind: "failed", trains: named, reason: made.failed };
  const refusedPieces = new Set(
    result.refused.map((route) => rails.graph.edgePlacement[route * 2] ?? -1),
  ).size;
  const unmeasured = made.made
    ? built.unmeasured.map((train) => named[train] ?? "")
    : [...built.unmeasured.map((train) => named[train] ?? ""), ...named];
  return { kind: "ready", trains: named, unmeasured, refusedPieces };
}

function settled(built: Built): EnvelopeState | null {
  if (built.state !== null) return built.state;
  built.state = settledState(built);
  if (built.state?.kind === "failed") freed(built);
  return built.state;
}

function withoutGuideway(built: Built): void {
  if (built.guideway !== null) built.kernel.guidewayDrop(built.guideway);
  built.guideway = null;
}

function freed(built: Built): void {
  if (built.envelope !== null) built.kernel.envelopeDrop(built.envelope);
  built.envelope = null;
  withoutGuideway(built);
}

interface DrawnOutline {
  readonly built: Built;
  readonly segments: Float64Array;
  readonly routes: Uint32Array;
}

function namedSection(section: SectionName, named: ReadonlyArray<string>): string {
  const label = named[section.train] ?? "";
  return section.vehicle === null ? label : `the ${section.vehicle} of ${label}`;
}

function namedTrains(built: Built): ReadonlyArray<string> {
  return built.trains.map((train) => trainLabel(train.members));
}

function relabeled(built: Built, named: ReadonlyArray<string>): Built {
  const labels = built.sections.map((section) => namedSection(section, named));
  const unsure: TrainClearance = { kind: "unsure", trains: named };
  const state = built.state;
  if (state === null) return { ...built, labels, named, unsure };
  switch (state.kind) {
    case "ready":
      return {
        ...built,
        labels,
        named,
        unsure,
        state: {
          ...state,
          trains: named,
          unmeasured: built.unmeasured.map((train) => named[train] ?? ""),
        },
      };
    case "failed":
      return {
        ...built,
        labels,
        named,
        unsure,
        state: { ...state, trains: named },
      };
    case "noEngine":
    case "noTrains":
      return built;
    default: {
      const unhandled: never = state;
      throw new Error(`unhandled envelope ${JSON.stringify(unhandled)}`);
    }
  }
}

function sameNames(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

function trainsNamed(labels: ReadonlyArray<string>, sections: ReadonlyArray<number>): string {
  const named: string[] = [];
  for (const section of sections) {
    const label = labels[section];
    if (label !== undefined && !named.includes(label)) named.push(label);
  }
  const last = named.pop();
  if (last === undefined) return "a train";
  return named.length === 0 ? last : `${named.join(", ")} and ${last}`;
}

const NO_PASSING: ReadonlyArray<PassingGroup> = [];

export interface PassingGroup {
  readonly pieces: ReadonlyArray<number>;
  readonly trains: string;
  readonly distanceLdu: number;
  readonly proved: boolean;
}

export class ClearanceEnvelopes {
  private built: Built | null = null;
  private former: Built | null = null;
  private checking: Built | null = null;
  private checksLeft = 0;
  private job = NEVER_ASKED;
  private version = 0;
  private labelsVersion = 0;
  private seenKernel: EnvelopeKernel | null = null;
  private seenRails: RailTrack | null = null;
  private seenTrains = -1;
  private drawn: DrawnOutline | null = null;
  private seenNames = -1;
  private passed: {
    readonly built: Built;
    readonly out: Float64Array;
    readonly result: ReadonlyArray<PassingGroup>;
  } | null = null;

  constructor(private readonly sources: ClearanceSources) {}

  revision(): number {
    this.current();
    return this.version;
  }

  namesRevision(): number {
    this.current();
    return this.labelsVersion;
  }

  private followNames(): void {
    const names = this.sources.namesVersion();
    if (names === this.seenNames) return;
    this.seenNames = names;
    const built = this.built;
    if (!built) return;
    const kind = built.state?.kind;
    if (kind !== undefined && kind !== "ready" && kind !== "failed") return;
    const named = namedTrains(built);
    if (sameNames(named, built.named)) return;
    this.built = relabeled(built, named);
    if (this.checking === built) this.checking = this.built;
    this.labelsVersion++;
  }

  state(): EnvelopeState {
    const kernel = this.sources.kernel();
    if (!kernel) return NO_ENGINE;
    const built = this.current();
    return (built && settled(built)) ?? NO_TRAINS;
  }

  peek(): EnvelopeState | null {
    this.followNames();
    const kernel = this.sources.kernel();
    if (!kernel) return NO_ENGINE;
    const rails = this.sources.rails();
    if (this.unchangedSince(kernel, rails)) {
      return this.built ? settled(this.built) : NO_TRAINS;
    }
    const trains = this.sources.trains();
    if (!rails || trains.length === 0) return NO_TRAINS;
    const built = this.built;
    if (
      built &&
      built.kernel === kernel &&
      built.rails === rails &&
      sameTrains(built.trains, trains)
    ) {
      return settled(built);
    }
    return null;
  }

  startCheck(parts: EnvelopeParts, forget = false): TrainClearance | null {
    const built = this.current();
    this.checking = null;
    this.job = NEVER_ASKED;
    if (!built || built.envelope === null || parts.instances.length === 0) return CLEAR;
    const first = built.kernel.envelopeCheckStart(
      built.envelope,
      parts,
      CLEARANCE_BUDGET,
      CHECK_UNITS_PER_CALL,
      forget,
    );
    this.job = built.kernel.lastCheckJob();
    if (first) return this.explain(built, first);
    this.checking = built;
    return this.continueCheck();
  }

  continueCheck(): TrainClearance | null {
    const built = this.current();
    if (!built || built !== this.checking || built.envelope === null) return null;
    const verdict = built.kernel.envelopeCheckResume(built.envelope, CHECK_UNITS_PER_CALL);
    if (!verdict) return null;
    this.checking = null;
    return this.explain(built, verdict);
  }

  startChecks(parts: EnvelopeParts): ReadonlyArray<TrainClearance> | null {
    const built = this.current();
    this.checking = null;
    this.job = NEVER_ASKED;
    if (!built || built.envelope === null) return Array.from(parts.counts, () => CLEAR);
    this.checking = built;
    this.checksLeft = parts.counts.length;
    const first = built.kernel.envelopeChecksStart(
      built.envelope,
      parts,
      CLEARANCE_BUDGET,
      CHECK_UNITS_PER_CALL,
    );
    this.job = built.kernel.lastCheckJob();
    return this.explained(built, first);
  }

  continueChecks(): ReadonlyArray<TrainClearance> | null {
    const built = this.current();
    if (!built || built !== this.checking || built.envelope === null) return null;
    return this.explained(built, built.kernel.envelopeChecksResume(built.envelope));
  }

  private explained(
    built: Built,
    verdicts: ReadonlyArray<KernelClearance> | null,
  ): ReadonlyArray<TrainClearance> | null {
    if (verdicts === null) return null;
    this.checksLeft -= verdicts.length;
    if (this.checksLeft <= 0) this.checking = null;
    return verdicts.map((verdict) => this.explain(built, verdict));
  }

  renamed(verdict: TrainClearance): TrainClearance {
    const built = this.current();
    if (!built) return verdict;
    switch (verdict.kind) {
      case "clear":
        return verdict;
      case "unsure":
        return built.unsure;
      case "blocks":
        return { ...verdict, train: trainsNamed(built.labels, verdict.sections) };
      default: {
        const unhandled: never = verdict;
        throw new Error(`unhandled clearance ${String(unhandled)}`);
      }
    }
  }

  checkJob(index = 0): number {
    return this.job === NEVER_ASKED ? NEVER_ASKED : this.job + index;
  }

  standing(job: number, verdict: TrainClearance): TrainClearance | null {
    const built = this.current();
    if (!built || built.envelope === null) return null;
    if (!built.kernel.envelopeStands(built.envelope, job)) return null;
    return verdict.kind === "blocks" ? null : this.renamed(verdict);
  }

  checkInProgress(): boolean {
    return this.checking !== null && this.checking === this.built;
  }

  outline(stepLdu: number): Float64Array | null {
    const built = this.current();
    if (!built || built.envelope === null) return NO_SEGMENTS;
    if (this.drawn?.built !== built) {
      const segments = built.kernel.envelopeOutline(
        built.envelope,
        stepLdu,
        OUTLINE_PAIRS_PER_CALL,
      );
      if (segments) {
        const routes = built.kernel.envelopeOutlineRoutes(
          segments.length / ENVELOPE_SEGMENT_FLOATS,
        );
        this.drawn = { built, segments, routes };
      }
      if (this.drawn?.built !== built) return null;
    }
    const { segments, routes } = this.drawn;
    const rails = built.rails;
    if (!rails.anyHidden()) return segments;
    const kept = new Float64Array(segments.length);
    let used = 0;
    for (let s = 0; s < routes.length; s++) {
      if (rails.placementHidden(rails.placementOf(2 * (routes[s] ?? 0)))) continue;
      kept.set(
        segments.subarray(s * ENVELOPE_SEGMENT_FLOATS, (s + 1) * ENVELOPE_SEGMENT_FLOATS),
        used,
      );
      used += ENVELOPE_SEGMENT_FLOATS;
    }
    return kept.subarray(0, used);
  }

  passing(): ReadonlyArray<PassingGroup> | null {
    const built = this.current();
    if (!built) return NO_PASSING;
    const state = settled(built);
    if (state === null) return null;
    if (built.envelope === null || built.guideway === null) {
      return NO_PASSING;
    }
    if (this.passed?.built === built) return this.passed.result;
    const out =
      this.passed &&
      this.passed.built.kernel === built.kernel &&
      this.passed.built.envelope === built.envelope &&
      this.passed.built.guideway === built.guideway
        ? this.passed.out
        : built.kernel.envelopePassing(
            built.envelope,
            built.guideway,
            CLEARANCE_BUDGET,
            PASSING_UNITS_PER_CALL,
          );
    if (out === null) return null;
    const groups: PassingGroup[] = [];
    let at = 0;
    while (at < out.length) {
      const ownerCount = out[at] ?? 0;
      const sectionCount = out[at + 1] ?? 0;
      const distanceLdu = out[at + 2] ?? 0;
      const proved = out[at + 3] === 1;
      at += 4;
      const pieces = Array.from(out.subarray(at, at + ownerCount));
      at += ownerCount;
      const sections = Array.from(out.subarray(at, at + sectionCount));
      at += sectionCount;
      groups.push({
        pieces,
        trains: trainsNamed(built.labels, sections),
        distanceLdu,
        proved,
      });
    }
    this.passed = { built, out, result: groups };
    return groups;
  }

  dispose(): void {
    this.release();
    this.dropFormer();
  }

  private explain(built: Built, verdict: KernelClearance): TrainClearance {
    switch (verdict.kind) {
      case "clear":
        return CLEAR;
      case "unsure":
      case "cancelled":
        return built.unsure;
      case "conflict": {
        const { graph, play } = built.rails;
        const piece = graph.edgePlacement[verdict.edge] ?? -1;
        const kind = piece < 0 ? undefined : play.pieces[play.layout.piece(piece)]?.kind;
        return {
          kind: "blocks",
          train: trainsNamed(built.labels, verdict.sections),
          sections: verdict.sections,
          piece,
          where: kind ? PIECE_PHRASE[kind] : null,
          xLdu: verdict.xLdu,
          zLdu: verdict.zLdu,
        };
      }
      default: {
        const unhandled: never = verdict;
        throw new Error(`unhandled clearance ${String(unhandled)}`);
      }
    }
  }

  private release(): void {
    const built = this.built;
    this.passed = null;
    this.checking = null;
    if (!built) return;
    this.dropFormer();
    withoutGuideway(built);
    this.former = built;
    this.built = null;
  }

  private dropFormer(): void {
    if (this.former) freed(this.former);
    this.former = null;
  }

  private unchangedSince(kernel: EnvelopeKernel | null, rails: RailTrack | null): boolean {
    return (
      kernel === this.seenKernel &&
      rails === this.seenRails &&
      this.sources.trainsVersion() === this.seenTrains
    );
  }

  private current(): Built | null {
    this.followNames();
    const kernel = this.sources.kernel();
    const rails = this.sources.rails();
    if (this.unchangedSince(kernel, rails)) return this.built;
    this.seenKernel = kernel;
    this.seenRails = rails;
    this.seenTrains = this.sources.trainsVersion();
    const trains = this.sources.trains();
    if (!kernel || !rails || trains.length === 0) {
      if (this.built) {
        this.release();
        this.version++;
      }
      return null;
    }
    const built = this.built;
    if (
      built &&
      built.kernel === kernel &&
      built.rails === rails &&
      sameTrains(built.trains, trains)
    ) {
      return built;
    }
    this.release();
    this.version++;
    this.built = this.build(kernel, rails, trains);
    this.dropFormer();
    return this.built;
  }

  private build(kernel: EnvelopeKernel, rails: RailTrack, trains: ReadonlyArray<RailTrain>): Built {
    const named = trains.map((train) => trainLabel(train.members));
    try {
      const guideway = kernel.guidewayNew(guidewayOf(rails));
      return this.envelopeOn(kernel, rails, trains, named, guideway);
    } catch (error) {
      return {
        kernel,
        rails,
        trains: [...trains],
        guideway: null,
        envelope: null,
        sections: [],
        unmeasured: [],
        labels: [],
        unsure: { kind: "unsure", trains: named },
        named,
        state: {
          kind: "failed",
          trains: named,
          reason: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private envelopeOn(
    kernel: EnvelopeKernel,
    rails: RailTrack,
    trains: ReadonlyArray<RailTrain>,
    named: ReadonlyArray<string>,
    guideway: number,
  ): Built {
    const solids = this.sources.solids();
    const sections: KernelTrainSection[] = [];
    const sectionNames: SectionName[] = [];
    const unmeasuredTrains: number[] = [];
    trains.forEach((train, t) => {
      const { vehicles, vehicleModels } = train.consist;
      vehicles.forEach((vehicle, v) => {
        const model = vehicleModels[v];
        const section = model ? sectionOf(vehicle, model, solids, train.head.edge) : null;
        if (!section || !model) {
          unmeasuredTrains.push(t);
          return;
        }
        sections.push(section);
        sectionNames.push({
          train: t,
          vehicle: vehicles.length === 1 ? null : withoutYear(model.label),
        });
      });
    });
    const before = this.former;
    const envelope =
      sections.length > 0
        ? kernel.envelopeNew(
            guideway,
            sections,
            before?.kernel === kernel && before.envelope !== null
              ? { handle: before.envelope, jobs: this.sources.answeredJobs() }
              : null,
          )
        : null;
    return {
      kernel,
      rails,
      trains: [...trains],
      guideway,
      envelope,
      sections: sectionNames,
      unmeasured: unmeasuredTrains,
      labels: sectionNames.map((section) => namedSection(section, named)),
      unsure: { kind: "unsure", trains: named },
      named,
      state: null,
    };
  }
}
