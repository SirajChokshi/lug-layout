import {
  NO_SWITCH,
  type LayerTable,
  RAIL_SPOT_FLOATS,
  RailNetwork,
  SPOT_DISTANCE,
  SPOT_EDGE,
  WORLD_TRACK_FRAME,
  sameCarrier,
  simTrackFromGraph,
  trackPoint,
  type CarrierPose,
  type ConsistAnchor,
  type TrackPieceRef,
  type LaidPieceRef,
  type SimTrack,
  type TrackGraph,
} from "@brr/domain";
import { PLATE_LDU, pose16 } from "@brr/math";
import type { TrackPiece } from "@brr/schema/bundle";
import {
  decodeTrackPosition,
  encodeTrackPosition,
  type ConsistPieceV1,
  type LaidPieceV1,
  type StationRecordV1,
} from "@brr/schema/world";
import type { PlayTrack } from "../edit/track-drawing.ts";
import { routeLifts, routeSegments } from "../sim/sim-track-input.ts";

export interface SwitchChoice {
  readonly control: number;
  readonly choice: number;
}

export interface RailHead {
  readonly edge: number;
  readonly offsetLdu: number;
}

export interface RailCarrier {
  readonly pose: CarrierPose;
  readonly first: number;
  readonly count: number;
}

export interface SwitchSite {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface SwitchLegSpan {
  readonly switchIndex: number;
  readonly leg: number;
  readonly first: number;
  readonly count: number;
}

export interface SwitchLegs {
  readonly points: Float64Array;
  readonly spans: ReadonlyArray<SwitchLegSpan>;
}

export const SWITCH_LEG_POINT_FLOATS = 3;
const SWITCH_LEG_SAMPLES = 13;

export type SwitchBranch = "left" | "right";

type PieceKey = Omit<LaidPieceRef, "kind">;

function keyText(key: PieceKey): string {
  return [
    key.piece,
    key.placement.heading,
    key.yPlates,
    ...encodeTrackPosition(key.placement.position),
  ].join(" ");
}

function outerRailEdges(play: PlayTrack): ReadonlyMap<string, number> {
  return new Map(play.railHeads.map(({ railPart, outer }) => [railPart, Number(outer)]));
}

export function railTopOfPlacement(play: PlayTrack, placement: number): number {
  return play.pieceRailTops[play.layout.piece(placement)] ?? play.railTopY;
}

function lineDirections(track: SimTrack): Uint8Array {
  const routes = track.edgeCount / 2;
  const against = new Uint8Array(routes);
  const met = new Uint8Array(routes);
  const line = new Int32Array(routes);
  let end = 0;
  const follow = (from: number, turn: number): void => {
    const last = track.successorStart[from + 1] ?? 0;
    for (let i = track.successorStart[from] ?? 0; i < last; i++) {
      const edge = (track.successors[i] ?? 0) ^ turn;
      if (met[edge >> 1] === 1) continue;
      met[edge >> 1] = 1;
      against[edge >> 1] = edge & 1;
      line[end++] = edge;
    }
  };
  for (let root = 0; root < routes; root++) {
    if (met[root] === 1) continue;
    met[root] = 1;
    end = 0;
    line[end++] = root * 2;
    for (let i = 0; i < end; i++) {
      const edge = line[i] ?? 0;
      follow(edge, 0);
      follow(edge ^ 1, 1);
    }
  }
  return against;
}

export class RailTrack {
  readonly graph: TrackGraph;
  readonly network: RailNetwork;
  readonly switchStates: Uint8Array;
  private readonly authored: Uint8Array;
  readonly sites: ReadonlyArray<SwitchSite>;
  private readonly placements = new Map<string, number>();
  private readonly firstEdge: Int32Array;
  private readonly switchOfEnd: Int32Array;
  private readonly legRailReach: Float64Array;
  private readonly legSpot = new Float64Array(RAIL_SPOT_FLOATS);
  private readonly simTrack: SimTrack;
  private hiddenPlacements = new Uint8Array(0);
  private layersVersion = 0;
  private readonly segments: ReturnType<typeof routeSegments>;
  private readonly againstLine: Uint8Array;
  private legs: SwitchLegs | null = null;

  readonly railLift = (placement: number): number =>
    railTopOfPlacement(this.play, placement) - this.play.railTopY;

  constructor(
    readonly play: PlayTrack,
    private readonly carriers: ReadonlyArray<RailCarrier>,
    private readonly layers: Uint16Array = new Uint16Array(0),
  ) {
    const { layout, pieces, graph } = play;
    this.graph = graph;
    this.firstEdge = new Int32Array(layout.count).fill(-1);
    for (let edge = graph.edgeCount - 1; edge >= 0; edge--) {
      this.firstEdge[graph.edgePlacement[edge] ?? 0] = edge;
    }
    for (let p = 0; p < layout.count; p++) {
      if (layout.frame(p).id !== WORLD_TRACK_FRAME.id) continue;
      const text = keyText({
        piece: layout.piece(p),
        placement: layout.pose(p),
        yPlates: layout.yPlates(p),
      });
      if (!this.placements.has(text)) this.placements.set(text, p);
    }
    this.segments = routeSegments(graph, layout, pieces);
    const sites: SwitchSite[] = [];
    const outerRail = outerRailEdges(play);
    this.switchStates = new Uint8Array(graph.switchCount);
    this.switchOfEnd = new Int32Array(graph.endCount).fill(NO_SWITCH);
    this.legRailReach = new Float64Array(graph.switchCount).fill(Number.NaN);
    for (let s = 0; s < graph.switchCount; s++) {
      const points = graph.switchEnd[s] ?? 0;
      const placement = graph.endPlacement[points] ?? 0;
      const piece = pieces[layout.piece(placement)];
      const railPart = piece?.connectors[graph.endConnector[points] ?? 0]?.railPart;
      this.switchOfEnd[points] = s;
      this.legRailReach[s] = (railPart ? outerRail.get(railPart) : undefined) ?? Number.NaN;
      let x = graph.endXLdu[points] ?? 0;
      let z = graph.endZLdu[points] ?? 0;
      let ends = 1;
      for (let k = graph.outStart[points] ?? 0; k < (graph.outStart[points + 1] ?? 0); k++) {
        const end = graph.edgeToEnd[graph.outEdges[k] ?? 0] ?? 0;
        if (graph.switchEnd.includes(end)) continue;
        x += graph.endXLdu[end] ?? 0;
        z += graph.endZLdu[end] ?? 0;
        ends++;
      }
      this.switchStates[s] = this.setLeg(s, piece?.form?.setRoute) ?? this.straightLeg(s);
      sites.push({
        label: `Switch ${s + 1} (${piece?.title ?? "switch"})`,
        x: x / ends,
        y: play.railTopY + this.railLift(placement) + layout.yPlates(placement) * PLATE_LDU,
        z: z / ends,
      });
    }
    this.sites = sites;
    this.authored = this.switchStates.slice();
    const { track } = simTrackFromGraph(
      graph,
      this.segments,
      routeLifts(graph, layout, this.railLift),
    );
    this.simTrack = track;
    this.againstLine = lineDirections(track);
    this.network = new RailNetwork(track, this.switchStates);
  }

  showLayers(layers: Pick<LayerTable, "isHidden">): boolean {
    const count = this.play.layout.count;
    if (this.hiddenPlacements.length !== count) this.hiddenPlacements = new Uint8Array(count);
    let anyHidden = false;
    this.layersVersion++;
    for (let p = 0; p < count; p++) {
      const hidden = layers.isHidden(this.layerOf(p));
      this.hiddenPlacements[p] = hidden ? 1 : 0;
      anyHidden ||= hidden;
    }
    return anyHidden;
  }

  layerOf(placement: number): number {
    return this.layers[placement] ?? 0;
  }

  placementHidden(placement: number): boolean {
    return this.hiddenPlacements[placement] === 1;
  }

  anyHidden(): boolean {
    return this.hiddenPlacements.includes(1);
  }

  layersRevision(): number {
    return this.layersVersion;
  }

  switchHidden(switchIndex: number): boolean {
    const points = this.graph.switchEnd[switchIndex] ?? -1;
    if (points < 0) return false;
    return this.placementHidden(this.graph.endPlacement[points] ?? -1);
  }

  pointAt(edge: number, offsetLdu: number, out: Float64Array): void {
    out[0] = Math.max(offsetLdu, 0);
    trackPoint(this.simTrack, edge, out, 0);
  }

  nearBox(box: ArrayLike<number>, at: number, reachLdu: number, pastEndsLdu: number): boolean {
    const halfX = ((box[at + 3] ?? 0) - (box[at] ?? 0)) / 2;
    const halfZ = ((box[at + 5] ?? 0) - (box[at + 2] ?? 0)) / 2;
    const x = (box[at] ?? 0) + halfX;
    const z = (box[at + 2] ?? 0) + halfZ;
    const radius = Math.sqrt(halfX * halfX + halfZ * halfZ);
    if (this.network.nearDisk(x, z, radius, reachLdu)) return true;
    const { openEnds, endXLdu, endZLdu } = this.graph;
    const within = radius + reachLdu + pastEndsLdu;
    return openEnds.some((end) => {
      const [dx, dz] = [x - (endXLdu[end] ?? 0), z - (endZLdu[end] ?? 0)];
      return dx * dx + dz * dz < within * within;
    });
  }

  onward(edge: number): number {
    return (edge & ~1) | (this.againstLine[edge >> 1] ?? 0);
  }

  legCount(switchIndex: number): number {
    const points = this.graph.switchEnd[switchIndex] ?? 0;
    return (this.graph.outStart[points + 1] ?? 0) - (this.graph.outStart[points] ?? 0);
  }

  railHeight(edge: number, offsetLdu: number): number {
    const lift = new Float64Array([offsetLdu]);
    this.network.lift(edge, lift, 0);
    return this.railTopY + (lift[0] ?? 0);
  }

  branchOf(switchIndex: number, state: number): SwitchBranch | null {
    const points = this.graph.switchEnd[switchIndex] ?? 0;
    const leg = Math.min(state, this.legCount(switchIndex) - 1);
    const edge = this.graph.outEdges[(this.graph.outStart[points] ?? 0) + leg] ?? 0;
    const segments = this.segments[edge >> 1] ?? [];
    const backwards = edge % 2 === 1;
    const arcs = segments.filter((segment) => segment.kind === "arc");
    const first = backwards ? arcs.at(-1) : arcs[0];
    if (!first) return null;
    return first.sweepRadians > 0 === backwards ? "left" : "right";
  }

  private setLeg(switchIndex: number, route: number | undefined): number | null {
    const first = this.graph.outStart[this.graph.switchEnd[switchIndex] ?? 0] ?? 0;
    for (let leg = 0; leg < this.legCount(switchIndex); leg++) {
      if (this.graph.edgeRoute[this.graph.outEdges[first + leg] ?? 0] === route) return leg;
    }
    return null;
  }

  private straightLeg(switchIndex: number): number {
    for (let leg = 0; leg < this.legCount(switchIndex); leg++) {
      if (this.branchOf(switchIndex, leg) === null) return leg;
    }
    return 0;
  }

  branchCount(switchIndex: number): number {
    let branches = 0;
    for (let leg = 0; leg < this.legCount(switchIndex); leg++) {
      if (this.branchOf(switchIndex, leg) !== null) branches++;
    }
    return branches;
  }

  switchLegs(): SwitchLegs {
    this.legs ??= this.sampleSwitchLegs();
    return this.legs;
  }

  private sampleSwitchLegs(): SwitchLegs {
    const { graph } = this;
    const spans: SwitchLegSpan[] = [];
    let total = 0;
    for (let s = 0; s < graph.switchCount; s++) {
      for (let leg = 0; leg < this.legCount(s); leg++) {
        spans.push({ switchIndex: s, leg, first: total, count: SWITCH_LEG_SAMPLES });
        total += SWITCH_LEG_SAMPLES;
      }
    }
    const points = new Float64Array(total * SWITCH_LEG_POINT_FLOATS);
    const at = new Float64Array(2);
    for (const { switchIndex, leg, first } of spans) {
      const end = graph.switchEnd[switchIndex] ?? 0;
      const edge = graph.outEdges[(graph.outStart[end] ?? 0) + leg] ?? 0;
      const length = this.simTrack.edgeLength[edge] ?? 0;
      const y = this.sites[switchIndex]?.y ?? 0;
      for (let k = 0; k < SWITCH_LEG_SAMPLES; k++) {
        at[0] = (length * k) / (SWITCH_LEG_SAMPLES - 1);
        trackPoint(this.simTrack, edge, at, 0);
        const o = (first + k) * SWITCH_LEG_POINT_FLOATS;
        points[o] = at[0] ?? 0;
        points[o + 1] = y;
        points[o + 2] = at[1] ?? 0;
      }
    }
    return { points, spans };
  }

  get railTopY(): number {
    return this.play.railTopY;
  }

  legChoice(edge: number, next: number): SwitchChoice | null {
    const { successorStart, successors, switchOfEdge } = this.simTrack;
    const start = successorStart[edge] ?? 0;
    const count = (successorStart[edge + 1] ?? start) - start;
    if (count < 2) return null;
    const control = switchOfEdge[edge] ?? NO_SWITCH;
    if (control < 0 || control >= this.switchStates.length) return null;
    for (let choice = 0; choice < count; choice++) {
      if (successors[start + choice] === next) return { control, choice };
    }
    return null;
  }

  switchPlacement(control: number): number {
    const points = this.graph.switchEnd[control] ?? -1;
    return points < 0 ? -1 : (this.graph.endPlacement[points] ?? -1);
  }

  authoredSwitches(): Uint8Array {
    return this.authored;
  }

  edgeLine(edge: number, samples: number, out: Float64Array, at: number): void {
    const length = this.simTrack.edgeLength[edge] ?? 0;
    const point = new Float64Array(2);
    for (let k = 0; k < samples; k++) {
      const offset = (length * k) / (samples - 1);
      point[0] = offset;
      trackPoint(this.simTrack, edge, point, 0);
      const o = at + k * SWITCH_LEG_POINT_FLOATS;
      out[o] = point[0] ?? 0;
      out[o + 1] = this.railHeight(edge, offset);
      out[o + 2] = point[1] ?? 0;
    }
  }

  preferSetLeg(x: number, z: number, spot: Float64Array): void {
    const route = (spot[SPOT_EDGE] ?? 0) & ~1;
    for (let edge = route; edge <= route + 1; edge++) {
      const points = this.graph.edgeFromEnd[edge] ?? 0;
      const s = this.switchOfEnd[points] ?? NO_SWITCH;
      if (s !== NO_SWITCH) {
        this.setLegAt(s, points, x, z, spot);
        return;
      }
    }
  }

  private setLegAt(s: number, points: number, x: number, z: number, spot: Float64Array): void {
    const reach = this.legRailReach[s] ?? Number.NaN;
    const first = this.graph.outStart[points] ?? 0;
    const legs = (this.graph.outStart[points + 1] ?? first) - first;
    const set = this.graph.outEdges[first + Math.min(this.switchStates[s] ?? 0, legs - 1)] ?? 0;
    let reached = 0;
    let setReached = false;
    for (let k = 0; k < legs; k++) {
      const leg = this.graph.outEdges[first + k] ?? 0;
      this.network.nearestOnRoute(leg, x, z, this.legSpot);
      if (!((this.legSpot[SPOT_DISTANCE] ?? Number.POSITIVE_INFINITY) <= reach)) continue;
      reached++;
      if (leg === set) setReached = true;
    }
    if (reached > 1 && setReached) this.network.nearestOnRoute(set, x, z, spot);
  }

  get railPart(): string {
    return this.play.railPart;
  }

  placementOf(edge: number): number {
    return this.graph.edgePlacement[edge] ?? -1;
  }

  anchorOf(head: RailHead): ConsistAnchor | null {
    const { layout } = this.play;
    const placement = this.placementOf(head.edge);
    if (placement < 0) return null;
    const route = this.graph.edgeRoute[head.edge] ?? 0;
    const reversed = head.edge % 2 === 1;
    const offsetLdu = head.offsetLdu;
    const carrier = this.carriers.find(
      ({ first, count }) => placement >= first && placement < first + count,
    );
    if (carrier) {
      const piece = placement - carrier.first;
      return {
        track: { kind: "carried", carrier: carrier.pose, piece },
        route,
        reversed,
        offsetLdu,
      };
    }
    if (layout.frame(placement).id !== WORLD_TRACK_FRAME.id) return null;
    const track = {
      kind: "laid",
      piece: layout.piece(placement),
      placement: layout.pose(placement),
      yPlates: layout.yPlates(placement),
    } as const;
    return { track, route, reversed, offsetLdu };
  }

  private placementOfAnchor(anchor: ConsistAnchor): number | null {
    const { track } = anchor;
    switch (track.kind) {
      case "laid":
        return this.placements.get(keyText(track)) ?? null;
      case "carried": {
        const carrier = this.carriers.find((candidate) =>
          sameCarrier(candidate.pose, track.carrier),
        );
        return carrier && track.piece < carrier.count ? carrier.first + track.piece : null;
      }
      default: {
        const unhandled: never = track;
        throw new Error(`unhandled track piece ref ${String(unhandled)}`);
      }
    }
  }

  stationAnchor(edge: number, offsetLdu: number, refs: PieceRefs): StationAnchor | null {
    const anchor = this.anchorOf({ edge, offsetLdu });
    if (anchor === null) return null;
    return {
      piece: pieceRecord(this.play.pieces, anchor.track, refs),
      route: anchor.route,
      direction: anchor.reversed ? "backward" : "forward",
      offsetSixteenths: Math.min(
        Math.round(offsetLdu * SIXTEENTHS_PER_LDU),
        Math.floor(this.network.edgeLength(edge) * SIXTEENTHS_PER_LDU),
      ),
    };
  }

  stationHead(station: StationAnchor, refs: PieceRefs): RailHead | null {
    const track = pieceRef(this.play.pieces, station.piece, refs);
    if (track === null) return null;
    return this.headOf({
      track,
      route: station.route,
      reversed: station.direction === "backward",
      offsetLdu: station.offsetSixteenths / SIXTEENTHS_PER_LDU,
    });
  }

  headOf(anchor: ConsistAnchor): RailHead | null {
    const placement = this.placementOfAnchor(anchor);
    if (placement === null) return null;
    const routes = this.play.pieces[this.play.layout.piece(placement)]?.routes.length ?? 0;
    if (anchor.route >= routes) return null;
    const edge = (this.firstEdge[placement] ?? 0) + 2 * anchor.route + (anchor.reversed ? 1 : 0);
    if (anchor.offsetLdu > this.network.edgeLength(edge)) return null;
    return { edge, offsetLdu: anchor.offsetLdu };
  }
}

export const SIXTEENTHS_PER_LDU = 16;

export interface PieceRefs {
  refOf(refId: number): string;
  refIdOf(ref: string, color: number): number | null;
  movedRef(ref: string): string;
}

export type StationAnchor = Pick<
  StationRecordV1,
  "piece" | "route" | "direction" | "offsetSixteenths"
>;

export function pieceRecord(
  pieces: ReadonlyArray<TrackPiece>,
  track: TrackPieceRef,
  refs: PieceRefs,
): ConsistPieceV1 {
  switch (track.kind) {
    case "laid":
      return laidPieceRecord(pieces, track);
    case "carried": {
      const { refId, colorId, x, z, yPlates, rot } = track.carrier;
      return {
        on: "model",
        ref: refs.refOf(refId),
        color: colorId,
        x,
        z,
        yPlates,
        rot,
        piece: track.piece,
      };
    }
    default: {
      const unhandled: never = track;
      throw new Error(`unhandled track piece ref ${String(unhandled)}`);
    }
  }
}

export function pieceRef(
  pieces: ReadonlyArray<TrackPiece>,
  record: ConsistPieceV1,
  refs: PieceRefs,
): TrackPieceRef | null {
  switch (record.on) {
    case "track":
      return laidPieceRef(pieces, { ...record, ref: refs.movedRef(record.ref) });
    case "model": {
      const refId = refs.refIdOf(record.ref, record.color);
      if (refId === null) return null;
      const { x, z, yPlates, rot, piece } = record;
      return {
        kind: "carried",
        carrier: { refId, colorId: record.color, x, z, yPlates, rot },
        piece,
      };
    }
    default: {
      const unhandled: never = record;
      throw new Error(`unhandled track piece ${String(unhandled)}`);
    }
  }
}

export function laidPieceRecord(pieces: ReadonlyArray<TrackPiece>, key: PieceKey): LaidPieceV1 {
  const piece = pieces[key.piece];
  if (!piece) throw new Error(`track catalog has no piece ${key.piece}`);
  return {
    on: "track",
    ref: piece.id,
    heading: key.placement.heading,
    position: encodeTrackPosition(key.placement.position),
    yPlates: key.yPlates,
  };
}

export function laidPieceRef(
  pieces: ReadonlyArray<TrackPiece>,
  record: LaidPieceV1,
): LaidPieceRef | null {
  const piece = pieces.findIndex((candidate) => candidate.id === record.ref);
  if (piece < 0) return null;
  return {
    kind: "laid",
    piece,
    placement: pose16(decodeTrackPosition(record.position), record.heading),
    yPlates: record.yPlates,
  };
}
