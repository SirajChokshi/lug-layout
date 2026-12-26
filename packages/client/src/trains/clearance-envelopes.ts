import {
  ENVELOPE_BOX_FLOATS,
  ENVELOPE_SEGMENT_FLOATS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  posedBoxBounds,
  type GuideGeometry,
  type KernelBogie,
  type KernelClearance,
  type KernelGuide,
  type KernelGuideway,
  type KernelRoute,
  type KernelTrainSection,
  type LayoutKernel,
} from "@brr/domain";
import { HALF_TURN_16, PLATE_LDU, normalizeHeading16, type Pose16 } from "@brr/math";
import type { PieceKind } from "@brr/schema/bundle";
import type { IPartSolids } from "../catalog/part-solids.ts";
import type { PlayModel } from "../play/play-models.ts";
import type { ConsistVehicle, RigidBodyInstances } from "../sim/consist.ts";
import { railTopOfPlacement, type RailTrack } from "./rail-track.ts";
import { withoutYear } from "../catalog/model-label.ts";
import { trainLabel, type RailTrain } from "./rail-yard.ts";

const MIN_Y = 1;
const MAX_Y = 4;
export const CLEARANCE_BUDGET = 20_000;
const OUTLINE_PAIRS_PER_CALL = 1;
const CHECK_UNITS_PER_CALL = 1;

export interface ClearanceSources {
  kernel(): LayoutKernel | null;
  rails(): RailTrack | null;
  trains(): ReadonlyArray<RailTrain>;
  trainsVersion(): number;
  namesVersion(): number;
  solids(): IPartSolids;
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
      readonly piece: number;
      readonly where: string | null;
      readonly xLdu: number;
      readonly zLdu: number;
    };

const CLEAR: TrainClearance = { kind: "clear" };
const NO_SEGMENTS = new Float64Array(0);
const NO_ENGINE: EnvelopeState = { kind: "noEngine" };
const NO_TRAINS: EnvelopeState = { kind: "noTrains" };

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
  readonly kernel: LayoutKernel;
  readonly rails: RailTrack;
  readonly trains: ReadonlyArray<RailTrain>;
  readonly guideway: number | null;
  readonly envelope: number | null;
  readonly sections: ReadonlyArray<SectionName>;
  readonly unmeasured: ReadonlyArray<number>;
  readonly labels: ReadonlyArray<string>;
  readonly unsure: TrainClearance;
  readonly state: EnvelopeState;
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
  const state = built.state;
  switch (state.kind) {
    case "ready":
      return {
        ...built,
        labels,
        unsure: { kind: "unsure", trains: named },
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
        unsure: { kind: "unsure", trains: named },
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

export class ClearanceEnvelopes {
  private built: Built | null = null;
  private checking: Built | null = null;
  private version = 0;
  private labelsVersion = 0;
  private seenKernel: LayoutKernel | null = null;
  private seenRails: RailTrack | null = null;
  private seenTrains = -1;
  private drawn: DrawnOutline | null = null;
  private seenNames = -1;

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
    if (!built || (built.state.kind !== "ready" && built.state.kind !== "failed")) return;
    const named = namedTrains(built);
    if (sameNames(named, built.state.trains)) return;
    this.built = relabeled(built, named);
    if (this.checking === built) this.checking = this.built;
    this.labelsVersion++;
  }

  state(): EnvelopeState {
    const kernel = this.sources.kernel();
    if (!kernel) return NO_ENGINE;
    return this.current()?.state ?? NO_TRAINS;
  }

  peek(): EnvelopeState | null {
    this.followNames();
    const kernel = this.sources.kernel();
    if (!kernel) return NO_ENGINE;
    const rails = this.sources.rails();
    if (this.unchangedSince(kernel, rails)) return this.built?.state ?? NO_TRAINS;
    const trains = this.sources.trains();
    if (!rails || trains.length === 0) return NO_TRAINS;
    const built = this.built;
    if (
      built &&
      built.kernel === kernel &&
      built.rails === rails &&
      sameTrains(built.trains, trains)
    ) {
      return built.state;
    }
    return null;
  }

  startCheck(boxes: Float64Array, count: number, deadlineMs: number): TrainClearance | null {
    const built = this.current();
    this.checking = null;
    if (!built || built.envelope === null || count === 0) return CLEAR;
    const first = built.kernel.envelopeCheckStart(
      built.envelope,
      boxes,
      count,
      CLEARANCE_BUDGET,
      CHECK_UNITS_PER_CALL,
    );
    if (first) return this.explain(built, first);
    this.checking = built;
    return this.continueCheck(deadlineMs);
  }

  continueCheck(deadlineMs: number): TrainClearance | null {
    const built = this.current();
    if (!built || built !== this.checking || built.envelope === null) return null;
    while (performance.now() < deadlineMs) {
      const verdict = built.kernel.envelopeCheckResume(built.envelope, CHECK_UNITS_PER_CALL);
      if (verdict) {
        this.checking = null;
        return this.explain(built, verdict);
      }
    }
    return null;
  }

  checkInProgress(): boolean {
    return this.checking !== null && this.checking === this.built;
  }

  outline(stepLdu: number, deadlineMs: number): Float64Array | null {
    const built = this.current();
    if (!built || built.envelope === null) return NO_SEGMENTS;
    if (this.drawn?.built !== built) {
      for (let calls = 0; calls === 0 || performance.now() < deadlineMs; calls++) {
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
          break;
        }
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

  dispose(): void {
    this.release();
  }

  private explain(built: Built, verdict: KernelClearance): TrainClearance {
    switch (verdict.kind) {
      case "clear":
        return CLEAR;
      case "unsure":
        return built.unsure;
      case "conflict": {
        const { graph, play } = built.rails;
        const piece = graph.edgePlacement[verdict.edge] ?? -1;
        const kind = piece < 0 ? undefined : play.pieces[play.layout.piece(piece)]?.kind;
        return {
          kind: "blocks",
          train: trainsNamed(built.labels, verdict.sections),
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
    this.checking = null;
    if (!built) return;
    if (built.envelope !== null) built.kernel.envelopeDrop(built.envelope);
    if (built.guideway !== null) built.kernel.guidewayDrop(built.guideway);
    this.built = null;
  }

  private unchangedSince(kernel: LayoutKernel | null, rails: RailTrack | null): boolean {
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
    return this.built;
  }

  private build(kernel: LayoutKernel, rails: RailTrack, trains: ReadonlyArray<RailTrain>): Built {
    const named = trains.map((train) => trainLabel(train.members));
    let guideway: number | null = null;
    try {
      const made = kernel.guidewayNew(guidewayOf(rails));
      guideway = made.handle;
      return this.envelopeOn(kernel, rails, trains, named, made.handle, made.refused);
    } catch (error) {
      if (guideway !== null) kernel.guidewayDrop(guideway);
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
        state: {
          kind: "failed",
          trains: named,
          reason: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private envelopeOn(
    kernel: LayoutKernel,
    rails: RailTrack,
    trains: ReadonlyArray<RailTrain>,
    named: ReadonlyArray<string>,
    guideway: number,
    refused: ReadonlyArray<number>,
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
    const made = sections.length > 0 ? kernel.envelopeNew(guideway, sections) : null;
    const envelope = typeof made === "number" ? made : null;
    if (made === "refused") unmeasuredTrains.push(...named.map((_, t) => t));
    const refusedPieces = new Set(
      refused.map((route) => rails.graph.edgePlacement[route * 2] ?? -1),
    ).size;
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
      state: {
        kind: "ready",
        trains: named,
        unmeasured: unmeasuredTrains.map((train) => named[train] ?? ""),
        refusedPieces,
      },
    };
  }
}
