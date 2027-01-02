import {
  ConsistHandle,
  GEOMETRY_FIELDS,
  NO_EDGE,
  AIM_X,
  AIM_Z,
  RAIL_AIM_FLOATS,
  RailRun,
  RunningGearPoser,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SPOT_EDGE,
  SPOT_OFFSET,
  VEHICLE_POSE_FLOATS,
  composeAffine,
  packGeometry,
  posedBoxBounds,
  raiseVehicle,
  rigidLift,
  rigidPitch,
  runningGearSpanProblem,
  writeRigidFrame,
  type ConsistAnchor,
  type LayerTable,
  type ConsistPose,
  type RailNetwork,
  type VehicleGeometry,
} from "@brr/domain";
import type { PartVehicle } from "@brr/catalog";
import { PLATE_LDU, STUD_LDU, UNROUNDED_TOLERANCE_LDU } from "@brr/math";
import { SCENE_BACKEND, type ChunkInstances, type ISceneBackend, type WorldBox } from "@brr/render";
import { inject, injectable } from "inversify";
import { consistLabel } from "../catalog/model-label.ts";
import { railPartOf } from "../edit/rail-heads.ts";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { BOX_FLOATS } from "../edit/local-box.ts";
import { rayBoxDistance, type PlacedModel } from "../edit/placed-chunks.ts";
import type { Placeable } from "../edit/placeable.ts";
import type { PlayTrack } from "../edit/track-drawing.ts";
import type { PlayModel } from "../play/play-models.ts";
import {
  memberVehicles,
  standingRemainder,
  type ConsistVehicle,
  type StandingRemainder,
  type VehicleCouplers,
} from "../sim/consist.ts";
import type { IRunningGear } from "../running-gear/running-gear-editor.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import { LAYER_SERVICE, PLACEABLE_CATALOG, RUNNING_GEAR, VEHICLE_IDS } from "../tokens.ts";
import {
  ConsistBodies,
  StandingRemainderBody,
  rigidBodies,
  standingGhost,
  writeFlatFrame,
  type StandingConsist,
} from "./consist-bodies.ts";
import {
  CLASH_RANK,
  NO_CLASH_PART,
  NO_SKIP,
  clashOut,
  emptyBounds,
  growBounds,
  type ClashOut,
  type PartClash,
  type PosedParts,
} from "./part-clash.ts";
import { RailTrack, type RailCarrier, type RailHead, type SwitchChoice } from "./rail-track.ts";
import type { IVehicleIds } from "./vehicle-ids.ts";
import { isLayoutPending } from "../layout/layout-link.ts";

interface SavedSpan {
  readonly geometry: VehicleGeometry;
  readonly origin: readonly [number, number];
  readonly yaw: number;
  readonly reversed: boolean;
  readonly railTopY: number;
}

export interface SavedMember {
  readonly x: number;
  readonly z: number;
  readonly modelYaw: number;
  readonly front: ConsistAnchor;
  readonly yPlates: number;
}

function endGuide(x: number): VehicleGeometry["front"] {
  return {
    pivotXLdu: x,
    pivotZLdu: 0,
    leadAxleXLdu: x,
    trailAxleXLdu: x,
    axleZLdu: 0,
    pivots: false,
  };
}

function refusedSpan(model: PlayModel, reversed: boolean): SavedSpan {
  const boxes = model.gear.instanceBoxes;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < model.model.instanceCount; i++) {
    const b = i * BOX_FLOATS;
    const x0 = boxes[b] ?? Number.POSITIVE_INFINITY;
    const x1 = boxes[b + 3] ?? Number.NEGATIVE_INFINITY;
    if (!(x1 >= x0)) continue;
    minX = Math.min(minX, x0);
    maxX = Math.max(maxX, x1);
    minY = Math.min(minY, boxes[b + 1] ?? minY);
    minZ = Math.min(minZ, boxes[b + 2] ?? minZ);
    maxZ = Math.max(maxZ, boxes[b + 5] ?? maxZ);
  }
  const alongX = maxX - minX >= maxZ - minZ;
  const yaw = alongX ? 0 : -Math.PI / 2;
  const origin: [number, number] = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  const half = Math.max(maxX - minX, maxZ - minZ) / 2;
  return {
    geometry: {
      front: endGuide(half),
      rear: endGuide(-half),
      frontCoupler: { xLdu: half, zLdu: 0, mount: "body" },
      rearCoupler: { xLdu: -half, zLdu: 0, mount: "body" },
    },
    origin,
    yaw,
    reversed,
    railTopY: minY,
  };
}

export interface CarriedTrain {
  readonly carriedBy: PlacedModel;
  readonly members: ReadonlyArray<TrainMember>;
  readonly head: RailHead;
  readonly legs: ReadonlyArray<readonly [number, number]>;
}

export interface TrainMember {
  readonly model: PlayModel;
  readonly reversed: boolean;
  readonly only?: ReadonlyArray<number>;
  readonly inside?: PlacedModel;
  readonly train?: Pick<ConsistHandle, "pose">;
}

export type CoupledEnd = "front" | "rear";

export interface RailSeat {
  readonly anchor: ConsistAnchor;
  readonly head: RailHead;
  readonly consist: StandingConsist;
  readonly vehicleMembers: Int32Array;
  readonly solidVehicles: Int32Array;
  readonly poses: Float64Array;
  readonly leadArcs: Float64Array;
  readonly edges: Int32Array;
  readonly pieces: ReadonlySet<number>;
  readonly stretch: Float64Array;
  readonly lengthLdu: number;
  readonly remainders: ReadonlyArray<StandingRemainder>;
  readonly groundY: number;
  readonly boxes: Float64Array;
  readonly tops: Float64Array;
  readonly solids: PosedParts;
  readonly remainderSolids: PosedParts;
}

export type RailAim =
  | { readonly kind: "off" }
  | { readonly kind: "seat"; readonly seat: RailSeat }
  | {
      readonly kind: "couple";
      readonly seat: RailSeat;
      readonly holder: ConsistHandle;
      readonly end: CoupledEnd;
      readonly reversed: boolean;
    }
  | { readonly kind: "refused"; readonly reason: string; readonly seat: RailSeat | null }
  | { readonly kind: "waiting"; readonly reason: string; readonly seat: RailSeat };

type SeatAim = Extract<RailAim, { readonly kind: "off" | "seat" | "refused" }>;

const HELD_IN_HAND = "It";
const OFF_THE_RAILS = { kind: "off" } as const;
const STRETCH_EDGE = 0;
const STRETCH_LO = 1;
const STRETCH_HI = 2;
const STRETCH_FLOATS = 3;
const COUPLED_HEAD_TRIES = 4;
const ROUNDED_HEADS_LDU = 2;
const NO_TRAINS: ReadonlySet<ConsistHandle> = new Set();
const RIGID_BODIES = 3;
const RIGID_POSE_FLOATS = 3;
const SOLID_ROTATION_COLUMNS = 3;
const SOLID_ROW_Y = 4;
const SOLID_ROW_Z = 8;
const SOLID_TRANSLATION_X = 3;
const SOLID_TRANSLATION_Y = 7;
const SOLID_TRANSLATION_Z = 11;

export interface RailTrain {
  readonly handle: ConsistHandle;
  readonly members: ReadonlyArray<TrainMember>;
  readonly head: RailHead;
  readonly edges: Int32Array;
  readonly consist: StandingConsist;
}

export interface FootprintOut {
  readonly outline: Float64Array;
  railTopLdu: number;
  topLdu: number;
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export const FOOTPRINT_OUTLINE_FLOATS = 8;

export interface VehicleFootprint {
  readonly outline: Float64Array;
  readonly railTopLdu: number;
  readonly topLdu: number;
  readonly label: string;
}

export interface StandingFootprint extends VehicleFootprint {
  readonly handle: ConsistHandle;
}

const FOOTPRINT_CORNERS = [0, 1, 3, 2] as const;
const BODY = 0;
const FRONT_BOGIE = 1;
const REAR_BOGIE = 2;

export type BehindHead = "turned" | "turnedShort" | "vacated" | "joint";

export interface RailPick {
  handle: ConsistHandle | null;
  member: number;
  t: number;
}

export interface RailGhost {
  readonly instances: ChunkInstances;
  readonly x: number;
  readonly z: number;
}

export interface SeatMove {
  readonly turn: number;
  readonly fromX: number;
  readonly fromZ: number;
  readonly toX: number;
  readonly toZ: number;
  readonly liftLdu: number;
}

export interface ObstacleModels {
  models(): ReadonlyArray<PlacedModel>;
  carriedParts(placeable: Placeable): ReadonlySet<number>;
  hideRiding(riding: ReadonlyMap<PlacedModel, ReadonlySet<number>>): void;
}

export interface IRailYard {
  setTrack(
    track: PlayTrack | null,
    carriers: ReadonlyArray<RailCarrier>,
    layers: Uint16Array,
  ): void;
  showLayers(layers: Pick<LayerTable, "isHidden">): void;
  anyLayerHidden(): boolean;
  vehicleHidden(handle: ConsistHandle, member: number): boolean;
  trainHidden(handle: ConsistHandle): boolean;
  shownEdgeOf(handle: ConsistHandle): number;
  watchModels(models: ObstacleModels): void;
  obstacleModels(): ObstacleModels | null;
  rails(): RailTrack | null;
  standingGhosts(): ReadonlyArray<RailGhost>;
  aim(
    model: PlayModel,
    ray: Float64Array,
    reversed: boolean,
    holds?: ((bottomLdu: number) => boolean) | null,
  ): RailAim;
  aimStanding(
    handle: ConsistHandle,
    ray: Float64Array,
    reversed: boolean,
    holds?: ((bottomLdu: number) => boolean) | null,
  ): RailAim;
  seatOf(handle: ConsistHandle): RailSeat | null;
  savedMembers(pose: ConsistPose, members: ReadonlyArray<TrainMember>): SavedMember[] | null;
  runsSameWay(held: RailSeat, standing: RailSeat): boolean | null;
  runsAgainstLine(seat: RailSeat): boolean;
  ghost(seat: RailSeat): RailGhost;
  add(handle: ConsistHandle, members: ReadonlyArray<TrainMember>): void;
  finishOwedTrains(): void;
  carry(trains: ReadonlyArray<CarriedTrain>, rails: RailTrack | null): void;
  ridingInstances(): ReadonlyMap<PlacedModel, ReadonlySet<number>>;
  gearFor(model: PlayModel): ReadonlyArray<PartVehicle>;
  carriers(): ReadonlyArray<PlayModel>;
  conflictedSwitches(): ReadonlyArray<PlacedModel>;
  watchGear(changed: () => void): void;
  remove(handle: ConsistHandle): void;
  arrange(order: ReadonlyArray<ConsistHandle>): void;
  clear(): void;
  pick(ray: Float64Array, out: RailPick, holds?: ((bottomLdu: number) => boolean) | null): boolean;
  box(handle: ConsistHandle): WorldBox | null;
  shownBox(handle: ConsistHandle): WorldBox | null;
  standingFootprints(): ReadonlyArray<StandingFootprint>;
  seatFootprints(seat: RailSeat, label: string): ReadonlyArray<VehicleFootprint>;
  footprintInto(seat: RailSeat, vehicle: number, out: FootprintOut): void;
  planOutlineInto(seat: RailSeat, vehicle: number, out: Float64Array, offset: number): void;
  trainWithin(area: WorldBox, except: ReadonlySet<ConsistHandle>): boolean;
  standingClash(
    parts: PosedParts,
    skip: ReadonlySet<number>,
    clash: PartClash,
    out: ClashOut,
    except?: ReadonlySet<ConsistHandle>,
  ): string | null;
  remainderClash(
    seat: RailSeat,
    clash: PartClash,
    out: ClashOut,
    except: ReadonlySet<ConsistHandle>,
    checkVehicles?: boolean,
    movingModels?: ReadonlySet<PlacedModel>,
  ): string | null;
  memberRemainderClash(seat: RailSeat, clash: PartClash, out: ClashOut): string | null;
  remainderModelSkip(
    model: PosedParts,
    skip: ReadonlySet<number>,
    loose: PosedParts,
  ): ReadonlySet<number>;
  movedSeat(seat: RailSeat, move: SeatMove): RailSeat;
  keptSeat(seat: RailSeat, move: SeatMove | null): RailSeat;
  memberBox(handle: ConsistHandle, member: number): WorldBox | null;
  memberCouplers(handle: ConsistHandle): ReadonlyArray<VehicleCouplers> | null;
  memberOffsets(handle: ConsistHandle): Float64Array | null;
  anchorBehind(handle: ConsistHandle, distanceLdu: number, head: BehindHead): ConsistAnchor | null;
  seatOnRails(
    members: ReadonlyArray<TrainMember>,
    anchor: ConsistAnchor,
    rails: RailTrack | null,
  ): RailSeat | null;
  trial(
    members: ReadonlyArray<TrainMember>,
    anchor: ConsistAnchor,
    except: ReadonlySet<ConsistHandle>,
  ): RailSeat | string;
  standingOn(placement: number): ConsistHandle | null;
  trains(): ReadonlyArray<RailTrain>;
  trainsVersion(): number;
  namesVersion(): number;
  renamed(): void;
  park(hidden: boolean): void;
}

interface Prepared {
  readonly vehicles: ReadonlyArray<ConsistVehicle>;
  readonly vehicleModels: ReadonlyArray<PlayModel>;
  readonly vehicleMembers: Int32Array;
  readonly geometry: Float64Array;
  readonly geometryAt: Int32Array;
  readonly straightLdu: number;
  readonly boxes: Float64Array;
  readonly tops: Float64Array;
  readonly solids: VehicleSolids;
  readonly remainderSolids: VehicleSolids;
  readonly remainders: ReadonlyArray<StandingRemainder>;
}

interface Unprepared {
  readonly refusal: string;
}

interface VehicleSolids {
  readonly local: Float64Array;
  readonly parts: Uint16Array;
  readonly vehicleAt: Int32Array;
  readonly rigid: Uint8Array;
  readonly lift: Float64Array;
}

const ALL_SHOWN: Pick<LayerTable, "isHidden"> = { isHidden: () => false };

interface Parked {
  readonly handle: ConsistHandle;
  readonly members: ReadonlyArray<TrainMember>;
  seat: RailSeat | null;
  bodies: ConsistBodies | null;
  remainders: ReadonlyArray<StandingRemainderBody>;
  readonly carriedBy: PlacedModel | null;
}

const RAY_ORIGIN = 0;
const RAY_DIRECTION = 3;
const RAY_FLOATS = 6;

const NO_PARKED: ReadonlySet<Parked> = new Set();

function edgeBehindHead(rails: RailTrack, head: RailHead, behind: number): number {
  const network = rails.network;
  let edge = head.edge;
  let offset = head.offsetLdu - behind;
  for (let step = 0; offset < 0 && step < network.edgeCount; step++) {
    const previous = network.predecessor(edge);
    if (previous < 0) break;
    edge = previous;
    offset += network.edgeLength(edge);
  }
  return edge;
}

export function railPartAt(rails: RailTrack, edge: number): string {
  const { graph, play } = rails;
  const placement = graph.edgePlacement[edge] ?? -1;
  const piece = placement < 0 ? undefined : play.pieces[play.layout.piece(placement)];
  return (piece ? railPartOf(piece) : null) ?? rails.railPart;
}

function sameRiding(
  a: ReadonlyMap<PlacedModel, ReadonlySet<number>>,
  b: ReadonlyMap<PlacedModel, ReadonlySet<number>>,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [model, parts] of a) {
    const other = b.get(model);
    if (!other || other.size !== parts.size) return false;
    for (const part of parts) if (!other.has(part)) return false;
  }
  return true;
}

function turnedMembers(members: ReadonlyArray<TrainMember>): ReadonlyArray<TrainMember> {
  return members.toReversed().map((member) => ({ ...member, reversed: !member.reversed }));
}

export function membersOfTrain(
  members: ReadonlyArray<TrainMember>,
  train: Pick<ConsistHandle, "pose">,
): ReadonlyArray<TrainMember> {
  return members.map((member) => ({ ...member, train }));
}

function stretchOf(
  run: RailRun,
  head: RailHead,
  lengthLdu: number,
  network: RailNetwork,
): Float64Array {
  const stretch = new Float64Array(run.edgeCount * STRETCH_FLOATS);
  let remaining = lengthLdu;
  for (let i = 0; i < run.edgeCount; i++) {
    const edge = run.edge(i);
    const hi = i === 0 ? head.offsetLdu : network.edgeLength(edge);
    const lo = Math.max(0, hi - remaining);
    remaining -= hi - lo;
    stretch[i * STRETCH_FLOATS + STRETCH_EDGE] = edge;
    stretch[i * STRETCH_FLOATS + STRETCH_LO] = lo;
    stretch[i * STRETCH_FLOATS + STRETCH_HI] = hi;
  }
  return stretch;
}

const WHOLE_HEAD_LDU = 1;

function sharedLdu(a: Float64Array, b: Float64Array, rails: RailTrack): number {
  let shared = 0;
  for (let i = 0; i < a.length; i += STRETCH_FLOATS) {
    const edge = a[i + STRETCH_EDGE] ?? 0;
    const placement = rails.placementOf(edge);
    for (let j = 0; j < b.length; j += STRETCH_FLOATS) {
      const other = b[j + STRETCH_EDGE] ?? 0;
      if (rails.placementOf(other) !== placement) continue;
      if (other >> 1 !== edge >> 1) return Number.POSITIVE_INFINITY;
      const length = rails.network.edgeLength(edge);
      const lo = b[j + STRETCH_LO] ?? 0;
      const hi = b[j + STRETCH_HI] ?? 0;
      const from = other === edge ? lo : length - hi;
      const to = other === edge ? hi : length - lo;
      const overlap = Math.min(a[i + STRETCH_HI] ?? 0, to) - Math.max(a[i + STRETCH_LO] ?? 0, from);
      shared += Math.max(0, overlap);
    }
  }
  return shared;
}

function standsAlike(a: RailSeat, b: RailSeat): boolean {
  return (
    a.consist.vehicles === b.consist.vehicles &&
    a.consist.parts === b.consist.parts &&
    a.consist.colors === b.consist.colors &&
    a.groundY === b.groundY &&
    a.poses.every((value, at) => value === b.poses[at])
  );
}

function setPartRange(
  out: Writable<PosedParts>,
  parts: PosedParts,
  from: number,
  to: number,
): void {
  const count = to - from;
  const index =
    out.partIndex instanceof Uint16Array && out.partIndex.length >= count
      ? out.partIndex
      : new Uint16Array(count);
  emptyBounds(out.bounds);
  for (let i = 0; i < count; i++) {
    index[i] = parts.partIndex[from + i] ?? 0;
    growBounds(out.bounds, parts.boxes, (from + i) * SOLID_BOX_FLOATS);
  }
  out.count = count;
  out.partIndex = index;
  out.matrices = parts.matrices.subarray(from * SOLID_MATRIX_FLOATS, to * SOLID_MATRIX_FLOATS);
  out.boxes = parts.boxes.subarray(from * SOLID_BOX_FLOATS, to * SOLID_BOX_FLOATS);
}

function memberPartEnd(seat: RailSeat, from: number, member: number, remainder: boolean): number {
  if (remainder) {
    let end = 0;
    for (let r = 0; r < seat.remainders.length; r++) {
      const rest = seat.remainders[r];
      if (!rest) continue;
      if ((seat.vehicleMembers[rest.vehicle] ?? 0) > member) break;
      end += rest.body.instances.length;
    }
    return end;
  }
  let end = from;
  while (
    end < seat.solids.count &&
    (seat.vehicleMembers[seat.solidVehicles[end] ?? 0] ?? 0) <= member
  ) {
    end++;
  }
  return end;
}

class SupportSkip extends Set<number> {
  private model: PosedParts | null = null;
  private existing: ReadonlySet<number> = NO_SKIP;
  private bottom = 0;

  constructor(private readonly catalog: IPlaceableCatalog) {
    super();
  }

  of(model: PosedParts, existing: ReadonlySet<number>, loose: PosedParts): ReadonlySet<number> {
    this.model = model;
    this.existing = existing;
    this.bottom = loose.bounds[1] ?? 0;
    return this;
  }

  override has(index: number): boolean {
    if (this.existing.has(index)) return true;
    const model = this.model;
    if (model === null) return false;
    const part = this.catalog.parts()[model.partIndex[index] ?? 0];
    if (!part) return false;
    const row = index * SOLID_MATRIX_FLOATS + SOLID_ROW_Y;
    const m = model.matrices;
    let top = m[row + 3] ?? 0;
    for (let k = 0; k < 3; k++) {
      const coefficient = m[row + k] ?? 0;
      top += Math.max(
        coefficient * (part.boundsMin[k] ?? 0),
        coefficient * (part.boundsMax[k] ?? 0),
      );
    }
    return top <= this.bottom;
  }
}

function copyParts(parts: PosedParts): PosedParts {
  return {
    ...parts,
    matrices: parts.matrices.slice(),
    boxes: parts.boxes.slice(),
    bounds: parts.bounds.slice(),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function studs(ldu: number): number {
  return Math.round(ldu / STUD_LDU);
}

function rayInPartFrame(
  m: Float64Array,
  at: number,
  ray: Float64Array,
  out: Float64Array,
): boolean {
  const a = m[at] ?? 0;
  const b = m[at + 1] ?? 0;
  const c = m[at + 2] ?? 0;
  const d = m[at + 4] ?? 0;
  const e = m[at + 5] ?? 0;
  const f = m[at + 6] ?? 0;
  const g = m[at + 8] ?? 0;
  const h = m[at + 9] ?? 0;
  const i = m[at + 10] ?? 0;
  const r00 = e * i - f * h;
  const r01 = c * h - b * i;
  const r02 = b * f - c * e;
  const r10 = f * g - d * i;
  const r11 = a * i - c * g;
  const r12 = c * d - a * f;
  const r20 = d * h - e * g;
  const r21 = b * g - a * h;
  const r22 = a * e - b * d;
  const det = a * r00 + b * r10 + c * r20;
  if (det === 0) return false;
  const px = (ray[RAY_ORIGIN] ?? 0) - (m[at + 3] ?? 0);
  const py = (ray[RAY_ORIGIN + 1] ?? 0) - (m[at + 7] ?? 0);
  const pz = (ray[RAY_ORIGIN + 2] ?? 0) - (m[at + 11] ?? 0);
  const dx = ray[RAY_DIRECTION] ?? 0;
  const dy = ray[RAY_DIRECTION + 1] ?? 0;
  const dz = ray[RAY_DIRECTION + 2] ?? 0;
  out[RAY_ORIGIN] = (r00 * px + r01 * py + r02 * pz) / det;
  out[RAY_ORIGIN + 1] = (r10 * px + r11 * py + r12 * pz) / det;
  out[RAY_ORIGIN + 2] = (r20 * px + r21 * py + r22 * pz) / det;
  out[RAY_DIRECTION] = (r00 * dx + r01 * dy + r02 * dz) / det;
  out[RAY_DIRECTION + 1] = (r10 * dx + r11 * dy + r12 * dz) / det;
  out[RAY_DIRECTION + 2] = (r20 * dx + r21 * dy + r22 * dz) / det;
  return true;
}

function trainOf(members: ReadonlyArray<TrainMember>): Pick<ConsistHandle, "pose"> | undefined {
  return members.find((member) => member.train !== undefined)?.train;
}

export function trainNamed(members: ReadonlyArray<TrainMember>): boolean {
  return trainOf(members)?.pose.name !== undefined;
}

export function trainLabel(members: ReadonlyArray<TrainMember>): string {
  return trainOf(members)?.pose.name ?? consistLabel(members.map((member) => member.model.label));
}

function joinedBoxes(parts: ReadonlyArray<Float64Array>): Float64Array {
  const out = new Float64Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function vehicleBoxes(
  model: PlayModel,
  vehicles: ReadonlyArray<ConsistVehicle>,
): Float64Array {
  const boxes = new Float64Array(vehicles.length * BOX_FLOATS);
  const source = model.gear.instanceBoxes;
  vehicles.forEach((consistVehicle, v) => {
    const vehicle = consistVehicle.part ?? model.model.vehicles[consistVehicle.vehicle];
    const o = v * BOX_FLOATS;
    boxes.fill(Number.POSITIVE_INFINITY, o, o + 3);
    boxes.fill(Number.NEGATIVE_INFINITY, o + 3, o + BOX_FLOATS);
    if (!vehicle) return;
    const cos = Math.cos(vehicle.yaw);
    const sin = Math.sin(vehicle.yaw);
    for (const instance of vehicle.body) {
      const b = instance * BOX_FLOATS;
      for (let corner = 0; corner < 4; corner++) {
        const dx = (source[b + (corner & 1 ? 3 : 0)] ?? 0) - vehicle.origin[0];
        const dz = (source[b + (corner & 2 ? 5 : 2)] ?? 0) - vehicle.origin[1];
        const u = dx * cos + dz * sin;
        const w = -dx * sin + dz * cos;
        boxes[o] = Math.min(boxes[o] ?? 0, u);
        boxes[o + 2] = Math.min(boxes[o + 2] ?? 0, w);
        boxes[o + 3] = Math.max(boxes[o + 3] ?? 0, u);
        boxes[o + 5] = Math.max(boxes[o + 5] ?? 0, w);
      }
      boxes[o + 1] = Math.min(boxes[o + 1] ?? 0, source[b + 1] ?? 0);
      boxes[o + 4] = Math.max(boxes[o + 4] ?? 0, source[b + 4] ?? 0);
    }
  });
  return boxes;
}

function vehicleSolids(
  vehicles: ReadonlyArray<ConsistVehicle>,
  models: ReadonlyArray<PlayModel>,
  railTopY: number,
): VehicleSolids {
  let count = 0;
  for (const vehicle of vehicles) {
    for (const rigid of rigidBodies(vehicle)) count += rigid?.instances.length ?? 0;
  }
  const solids: VehicleSolids = {
    local: new Float64Array(count * SOLID_MATRIX_FLOATS),
    parts: new Uint16Array(count),
    vehicleAt: new Int32Array(count),
    rigid: new Uint8Array(count),
    lift: new Float64Array(count),
  };
  let e = 0;
  vehicles.forEach((vehicle, v) => {
    const partIndex = models[v]?.model.partIndex;
    rigidBodies(vehicle).forEach((rigid, body) => {
      if (!rigid) return;
      for (let k = 0; k < rigid.instances.length; k++, e++) {
        solids.local.set(
          rigid.transforms.subarray(k * SOLID_MATRIX_FLOATS, (k + 1) * SOLID_MATRIX_FLOATS),
          e * SOLID_MATRIX_FLOATS,
        );
        solids.parts[e] = partIndex?.[rigid.instances[k] ?? 0] ?? 0;
        solids.vehicleAt[e] = v * VEHICLE_POSE_FLOATS;
        solids.rigid[e] = body;
        solids.lift[e] = railTopY - vehicle.railTopY;
      }
    });
  });
  return solids;
}

function boundsWithin(bounds: PosedParts["bounds"], area: WorldBox): boolean {
  return (
    (bounds[0] ?? 0) < area.maxX &&
    (bounds[1] ?? 0) < area.maxY &&
    (bounds[2] ?? 0) < area.maxZ &&
    (bounds[3] ?? 0) > area.minX &&
    (bounds[4] ?? 0) > area.minY &&
    (bounds[5] ?? 0) > area.minZ
  );
}

function remainderSolids(
  remainders: ReadonlyArray<StandingRemainder>,
  models: ReadonlyArray<PlayModel>,
): VehicleSolids {
  let count = 0;
  for (const remainder of remainders) count += remainder.body.instances.length;
  const solids: VehicleSolids = {
    local: new Float64Array(count * SOLID_MATRIX_FLOATS),
    parts: new Uint16Array(count),
    vehicleAt: new Int32Array(count),
    rigid: new Uint8Array(count),
    lift: new Float64Array(count),
  };
  let e = 0;
  for (const remainder of remainders) {
    const partIndex = models[remainder.vehicle]?.model.partIndex;
    const { instances, transforms } = remainder.body;
    for (let k = 0; k < instances.length; k++, e++) {
      solids.local.set(
        transforms.subarray(k * SOLID_MATRIX_FLOATS, (k + 1) * SOLID_MATRIX_FLOATS),
        e * SOLID_MATRIX_FLOATS,
      );
      solids.parts[e] = partIndex?.[instances[k] ?? 0] ?? 0;
      solids.vehicleAt[e] = remainder.vehicle * VEHICLE_POSE_FLOATS;
      solids.rigid[e] = BODY;
      solids.lift[e] = -remainder.lowestY;
    }
  }
  return solids;
}

@injectable()
export class RailYard implements IRailYard {
  private track: RailTrack | null = null;
  private run: RailRun | null = null;
  private otherRun: RailRun | null = null;
  private readonly poser = new RunningGearPoser();
  private readonly spot = new Float64Array(RAIL_AIM_FLOATS);
  private movedPoses = new Float64Array(0);
  private movedSolids: Writable<PosedParts> | null = null;
  private movedRemainderSolids: Writable<PosedParts> | null = null;
  private movedSeatOut: Writable<RailSeat> | null = null;
  private movedSeatOf: RailSeat | null = null;
  private readonly lengths = new Float64Array(1);
  private readonly vehicleFrame = new Float64Array(SOLID_MATRIX_FLOATS);
  private readonly partRay = new Float64Array(RAY_FLOATS);
  private hitPart = 0;
  private readonly trainClash = clashOut();
  private readonly endPoints = new Float64Array(6);
  private readonly prepared = new Map<string, Prepared | Unprepared>();
  private readonly modelKeys = new WeakMap<PlayModel, number>();
  private nextModelKey = 0;
  private readonly parked: Parked[] = [];
  private readonly owedStanding = new Set<Parked>();
  private changes = 0;
  private names = 0;
  private hidden = false;
  private layers: Pick<LayerTable, "isHidden"> = ALL_SHOWN;
  private layersHidden = false;
  private gearModels = "";
  private watched: ObstacleModels | null = null;

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(VEHICLE_IDS) private readonly vehicleIds: IVehicleIds,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(RUNNING_GEAR) private readonly runningGear: IRunningGear,
    @inject(LAYER_SERVICE) layers: Pick<ILayerService, "table" | "subscribe">,
  ) {
    this.supportSkip = new SupportSkip(catalog);
    runningGear.subscribe(() => {
      this.prepared.clear();
      this.restandAll();
      this.gearChanged?.();
    });
    this.layers = layers.table();
    layers.subscribe(() => this.showLayers(layers.table()));
  }

  watchGear(changed: () => void): void {
    this.gearChanged = changed;
  }

  carriers(): ReadonlyArray<PlayModel> {
    return this.gearCarriers;
  }

  gearFor(model: PlayModel): ReadonlyArray<PartVehicle> {
    this.gearCarriers = [...new Set([...this.gearCarriers, model])];
    this.registerGear();
    return this.gearOf(model);
  }

  private restandAll(): void {
    this.ridingAt = -1;
    for (const parked of this.parked) this.restand(parked);
    this.hideRiding();
  }

  private forgetUnseated(): void {
    const seated = new Set(this.parked.map(({ seat }) => seat?.consist.vehicles));
    for (const [key, prepared] of this.prepared) {
      if ("refusal" in prepared || !seated.has(prepared.vehicles)) this.prepared.delete(key);
    }
  }

  private registerGear(): void {
    const models = [
      ...new Set([
        ...this.gearCarriers,
        ...this.parked.flatMap((parked) => parked.members.map((member) => member.model)),
      ]),
    ];
    const files = models
      .map((model) => model.gear.sha256)
      .toSorted()
      .join("\n");
    if (files === this.gearModels) return;
    this.gearModels = files;
    void this.runningGear.setModels(models.map((model) => model.gear));
  }

  private gearCarriers: ReadonlyArray<PlayModel> = [];

  private gearOf(model: PlayModel): ReadonlyArray<PartVehicle> {
    const registered =
      this.gearCarriers.includes(model) ||
      this.parked.some(({ members }) => members.some((member) => member.model === model));
    return registered ? this.runningGear.effectiveVehicles(model.gear) : model.model.vehicles;
  }

  setTrack(
    track: PlayTrack | null,
    carriers: ReadonlyArray<RailCarrier>,
    layers: Uint16Array,
  ): void {
    this.track = track && track.layout.count > 0 ? new RailTrack(track, carriers, layers) : null;
    this.layersHidden = this.track?.showLayers(this.layers) ?? false;
    this.run = this.track ? new RailRun(this.track.network) : null;
    this.otherRun = this.track ? new RailRun(this.track.network) : null;
    this.forgetUnseated();
    this.restandAll();
  }

  rails(): RailTrack | null {
    return this.track;
  }

  standingGhosts(): ReadonlyArray<RailGhost> {
    return this.parked.flatMap(({ seat }) => (seat === null ? [] : [this.ghost(seat)]));
  }

  watchModels(models: ObstacleModels): void {
    this.watched = models;
    this.obstacles = null;
  }

  private obstacles: {
    readonly watched: ObstacleModels;
    readonly riding: ReadonlyMap<PlacedModel, ReadonlySet<number>>;
    readonly models: ObstacleModels;
  } | null = null;
  private gearChanged: (() => void) | null = null;
  private ridingAt = -1;
  private ridingCache: ReadonlyMap<PlacedModel, ReadonlySet<number>> = new Map();

  obstacleModels(): ObstacleModels | null {
    const watched = this.watched;
    if (!watched) return null;
    const riding = this.ridingInstances();
    if (riding.size === 0) {
      this.obstacles = null;
      return watched;
    }
    const cached = this.obstacles;
    if (cached && cached.watched === watched && sameRiding(cached.riding, riding)) {
      return cached.models;
    }
    const standIns = new Map<Placeable, ReadonlySet<number>>();
    const placed = new Map<PlacedModel, PlacedModel>();
    for (const [model, parts] of riding) {
      const placeable = { ...model.placeable };
      standIns.set(placeable, new Set([...watched.carriedParts(model.placeable), ...parts]));
      placed.set(model, Object.assign(Object.create(model) as PlacedModel, { placeable }));
    }
    let listed: ReadonlyArray<PlacedModel> = [];
    let source: ReadonlyArray<PlacedModel> = [];
    const models: ObstacleModels = {
      models: () => {
        const now = watched.models();
        if (now.length !== source.length || now.some((model, i) => model !== source[i])) {
          source = now.slice();
          listed = now.map((model) => placed.get(model) ?? model);
        }
        return listed;
      },
      carriedParts: (placeable) => standIns.get(placeable) ?? watched.carriedParts(placeable),
      hideRiding: (hidden) => watched.hideRiding(hidden),
    };
    this.obstacles = { watched, riding, models };
    return models;
  }

  aim(
    model: PlayModel,
    ray: Float64Array,
    reversed: boolean,
    holds: ((bottomLdu: number) => boolean) | null = null,
  ): RailAim {
    const rails = this.track;
    if (!rails) return OFF_THE_RAILS;
    const held = [{ model, reversed: false }];
    const aimed = this.seatAt(held, HELD_IN_HAND, ray, reversed, rails, holds);
    if (aimed.kind !== "seat") return aimed;
    const holder = this.clashing(aimed.seat, NO_PARKED, rails);
    return holder ? this.couple(held, aimed.seat, holder, null, rails) : aimed;
  }

  aimStanding(
    handle: ConsistHandle,
    ray: Float64Array,
    reversed: boolean,
    holds: ((bottomLdu: number) => boolean) | null = null,
  ): RailAim {
    const rails = this.track;
    const parked = this.parked.find((candidate) => candidate.handle === handle);
    if (!rails || !parked) return OFF_THE_RAILS;
    const label = trainLabel(parked.members);
    const aimed = this.seatAt(parked.members, label, ray, reversed, rails, holds);
    if (aimed.kind !== "seat") return aimed;
    const other = this.clashing(aimed.seat, new Set([parked]), rails);
    return other ? this.couple(parked.members, aimed.seat, other, parked, rails) : aimed;
  }

  seatOf(handle: ConsistHandle): RailSeat | null {
    const parked = this.parked;
    for (let i = 0; i < parked.length; i++) {
      const candidate = parked[i];
      if (candidate?.handle === handle) return candidate.seat;
    }
    return null;
  }

  savedMembers(pose: ConsistPose, members: ReadonlyArray<TrainMember>): SavedMember[] | null {
    const rails = this.track;
    const run = this.run;
    if (!rails || !run) return null;
    const head = rails.headOf(pose.anchor);
    if (!head) return null;
    const spans: SavedSpan[] = [];
    for (const { model, reversed, only } of members) {
      const gear = this.gearOf(model);
      if (gear.length > 0) {
        for (const vehicle of memberVehicles(
          model.model,
          model.name,
          reversed,
          rails.railPart,
          gear,
          only,
        )) {
          const geometry = vehicle.spec.geometry;
          if (!geometry) {
            spans.push(refusedSpan(model, reversed));
            continue;
          }
          spans.push({
            geometry,
            origin: vehicle.part?.origin ?? model.model.vehicles[vehicle.vehicle]?.origin ?? [0, 0],
            yaw: vehicle.part?.yaw ?? model.model.vehicles[vehicle.vehicle]?.yaw ?? 0,
            reversed,
            railTopY: vehicle.railTopY,
          });
        }
        continue;
      }
      spans.push(refusedSpan(model, reversed));
    }
    if (spans.length === 0) return null;
    const geometry = new Float64Array(spans.length * GEOMETRY_FIELDS);
    const geometryAt = new Int32Array(spans.length);
    let straight = 0;
    spans.forEach((span, v) => {
      packGeometry(span.geometry, geometry, v * GEOMETRY_FIELDS);
      geometryAt[v] = v * GEOMETRY_FIELDS;
      straight += span.geometry.frontCoupler.xLdu - span.geometry.rearCoupler.xLdu;
    });
    const network = rails.network;
    const reach = network.reachBehind(head.edge, head.offsetLdu, straight);
    if (!run.standAt(head.edge, head.offsetLdu, Math.min(reach, straight))) return null;
    const poses = new Float64Array(spans.length * VEHICLE_POSE_FLOATS);
    const leadArcs = new Float64Array(spans.length);
    this.poser.writeTrain(
      run,
      geometry,
      geometryAt,
      0,
      spans.length,
      false,
      null,
      0,
      poses,
      0,
      this.lengths,
      0,
      leadArcs,
      0,
    );
    const saved: SavedMember[] = [];
    let v = 0;
    for (const { model } of members) {
      const count = Math.max(1, this.gearOf(model).length);
      const span = spans[v];
      if (!span) return null;
      const at = v * VEHICLE_POSE_FLOATS;
      const yaw = poses[at + 2] ?? 0;
      const modelYaw = yaw - (span.reversed ? -span.yaw : span.yaw) + (span.reversed ? Math.PI : 0);
      const mc = Math.cos(modelYaw);
      const ms = Math.sin(modelYaw);
      const [ox, oz] = span.origin;
      const x = (poses[at] ?? 0) - (ox * mc - oz * ms);
      const z = (poses[at + 1] ?? 0) - (ox * ms + oz * mc);
      const front = this.anchorAlong(head, leadArcs[v] ?? 0, rails) ?? pose.anchor;
      const placement = rails.placementOf(head.edge);
      saved.push({
        x,
        z,
        modelYaw,
        front,
        yPlates: placement < 0 ? 0 : rails.play.layout.yPlates(placement),
      });
      v += count;
    }
    return saved;
  }

  private anchorAlong(head: RailHead, distance: number, rails: RailTrack): ConsistAnchor | null {
    const { network } = rails;
    const back = head.edge ^ 1;
    network.advance(back, network.edgeLength(head.edge) - head.offsetLdu, distance, this.spot);
    const reached = this.spot[SPOT_EDGE] ?? back;
    const length = network.edgeLength(reached);
    const at = Math.min(length, Math.max(0, this.spot[SPOT_OFFSET] ?? 0));
    return rails.anchorOf({ edge: reached ^ 1, offsetLdu: length - at });
  }

  private seatAt(
    members: ReadonlyArray<TrainMember>,
    label: string,
    ray: Float64Array,
    reversed: boolean,
    rails: RailTrack,
    holds: ((bottomLdu: number) => boolean) | null,
  ): SeatAim {
    const network = rails.network;
    const within = rails.play.halfWidthLdu;
    if (!network.nearestUnderRay(ray, rails.railTopY, within, this.spot, holds)) {
      return OFF_THE_RAILS;
    }
    rails.preferSetLeg(this.spot[AIM_X] ?? 0, this.spot[AIM_Z] ?? 0, this.spot);
    const aimed = this.spot[SPOT_EDGE] ?? 0;
    const onward = rails.onward(aimed);
    const edge = reversed ? onward ^ 1 : onward;
    const along = this.spot[SPOT_OFFSET] ?? 0;
    const offset = edge === aimed ? along : network.edgeLength(aimed) - along;
    const prepared = this.prepare(members, rails);
    if (typeof prepared === "string") return { kind: "refused", reason: prepared, seat: null };
    if (!network.seat(edge, offset, prepared.straightLdu, this.spot)) {
      return { kind: "refused", reason: this.tooLong(label, prepared.straightLdu), seat: null };
    }
    const head = { edge: this.spot[SPOT_EDGE] ?? edge, offsetLdu: this.spot[SPOT_OFFSET] ?? 0 };
    const stood = this.stand(label, prepared, rails, head, { edge, offsetLdu: offset });
    if (typeof stood === "string") return { kind: "refused", reason: stood, seat: null };
    return { kind: "seat", seat: stood };
  }

  private couple(
    held: ReadonlyArray<TrainMember>,
    stood: RailSeat,
    holder: Parked,
    dragged: Parked | null,
    rails: RailTrack,
  ): RailAim {
    const standing = holder.seat;
    const label = trainLabel(holder.members);
    const heldLabel = dragged === null ? HELD_IN_HAND : trainLabel(held);
    if (holder.carriedBy) {
      return {
        kind: "refused",
        reason: `${heldLabel} would stand on track that ${label}, inside ${holder.carriedBy.placeable.label}, already stands on.`,
        seat: stood,
      };
    }
    const blocked = `${heldLabel} would stand on track that ${label} already stands on. Put it on a free stretch of track, or right behind or in front of it on the same line to couple it.`;
    if (!standing) return { kind: "refused", reason: blocked, seat: stood };
    const sameWay = this.runsSameWay(stood, standing);
    if (sameWay === null) return { kind: "refused", reason: blocked, seat: stood };
    const end = this.nearerEnd(stood, standing);
    const reversed = !sameWay;
    const oriented = reversed ? turnedMembers(held) : held;
    const uncoupled = this.uncoupledJoint(oriented, heldLabel, holder, end, rails);
    if (uncoupled) return { kind: "refused", reason: uncoupled, seat: stood };
    const keeper =
      holder.handle.pose.name === undefined && dragged?.handle.pose.name !== undefined
        ? dragged.handle
        : holder.handle;
    const members = membersOfTrain(
      end === "rear" ? [...holder.members, ...oriented] : [...oriented, ...holder.members],
      keeper,
    );
    const coupledLabel = trainLabel(members);
    const prepared = this.prepare(members, rails);
    if (typeof prepared === "string") return { kind: "refused", reason: prepared, seat: stood };
    const coupled =
      end === "rear"
        ? this.stand(coupledLabel, prepared, rails, standing.head)
        : this.standAhead(coupledLabel, prepared, rails, standing, stood.lengthLdu);
    if (coupled === null) {
      const reason = `${heldLabel} doesn't fit in front of ${label}: the track ends there.`;
      return { kind: "refused", reason, seat: stood };
    }
    if (typeof coupled === "string") return { kind: "refused", reason: coupled, seat: stood };
    const other = this.crowded(coupled, dragged ? [holder, dragged] : [holder], rails);
    if (other) {
      const reason = `${coupledLabel} would reach track that ${trainLabel(other.members)} already stands on.`;
      return { kind: "refused", reason, seat: coupled };
    }
    return { kind: "couple", seat: coupled, holder: holder.handle, end, reversed };
  }

  private uncoupledJoint(
    held: ReadonlyArray<TrainMember>,
    heldLabel: string,
    holder: Parked,
    end: CoupledEnd,
    rails: RailTrack,
  ): string | null {
    const standing = trainLabel(holder.members);
    const ahead = this.prepare(end === "rear" ? holder.members : held, rails);
    const behind = this.prepare(end === "rear" ? held : holder.members, rails);
    if (typeof ahead === "string") return ahead;
    if (typeof behind === "string") return behind;
    const leading = ahead.vehicles.at(-1)?.couplers.rear ?? false;
    const trailing = behind.vehicles[0]?.couplers.front ?? false;
    const side = end === "rear" ? "behind" : "in front of";
    if (end === "rear" ? !leading : !trailing) {
      return `${standing} has no coupler at its ${end}, so nothing can couple ${side} it.`;
    }
    if (end === "rear" ? !trailing : !leading) {
      const own = end === "rear" ? "front" : "rear";
      return `${heldLabel} has no coupler at its ${own}, so it can't couple ${side} ${standing}.`;
    }
    return null;
  }

  runsSameWay(held: RailSeat, standing: RailSeat): boolean | null {
    const run = this.run;
    const other = this.otherRun;
    if (!run || !other) return null;
    if (!run.standAt(standing.head.edge, standing.head.offsetLdu, standing.lengthLdu)) return null;
    if (!other.standAt(held.head.edge, held.head.offsetLdu, held.lengthLdu)) return null;
    for (let i = 0; i < other.edgeCount; i++) {
      const edge = other.edge(i);
      for (let j = 0; j < run.edgeCount; j++) {
        const along = run.edge(j);
        if (along === edge) return true;
        if (along === (edge ^ 1)) return false;
      }
    }
    return null;
  }

  runsAgainstLine(seat: RailSeat): boolean {
    const { edge } = seat.head;
    return this.track !== null && this.track.onward(edge) !== edge;
  }

  private nearerEnd(held: RailSeat, standing: RailSeat): CoupledEnd {
    const run = this.run;
    const ends = this.endPoints;
    if (!run) return "rear";
    run.standAt(held.head.edge, held.head.offsetLdu, held.lengthLdu);
    ends[0] = held.lengthLdu / 2;
    run.pointBehind(ends, 0);
    run.standAt(standing.head.edge, standing.head.offsetLdu, standing.lengthLdu);
    ends[2] = 0;
    run.pointBehind(ends, 2);
    ends[4] = standing.lengthLdu;
    run.pointBehind(ends, 4);
    const x = ends[0] ?? 0;
    const z = ends[1] ?? 0;
    const toFront = ((ends[2] ?? 0) - x) ** 2 + ((ends[3] ?? 0) - z) ** 2;
    const toRear = ((ends[4] ?? 0) - x) ** 2 + ((ends[5] ?? 0) - z) ** 2;
    return toFront < toRear ? "front" : "rear";
  }

  private standAhead(
    label: string,
    prepared: Prepared,
    rails: RailTrack,
    standing: RailSeat,
    heldLdu: number,
  ): RailSeat | string | null {
    const standingFirst = prepared.vehicles.length - standing.consist.vehicles.length;
    let head = this.headAhead(standing.head, heldLdu);
    for (let tries = 0; head && tries < COUPLED_HEAD_TRIES; tries++) {
      const coupled = this.stand(label, prepared, rails, head);
      if (typeof coupled === "string") {
        return this.standFurtherAhead(label, prepared, rails, head) ?? coupled;
      }
      const settled = this.headAhead(standing.head, coupled.leadArcs[standingFirst] ?? heldLdu);
      if (settled && settled.edge === head.edge && settled.offsetLdu === head.offsetLdu) {
        return coupled;
      }
      head = settled;
    }
    return head && this.stand(label, prepared, rails, head);
  }

  private standFurtherAhead(
    label: string,
    prepared: Prepared,
    rails: RailTrack,
    refused: RailHead,
  ): RailSeat | null {
    for (let further = 1; further <= ROUNDED_HEADS_LDU; further++) {
      const head = this.headAhead(refused, further);
      const stood = head && this.stand(label, prepared, rails, head);
      if (stood && typeof stood !== "string") return stood;
    }
    return null;
  }

  private headAhead(head: RailHead, distanceLdu: number): RailHead | null {
    const network = this.track?.network;
    if (!network) return null;
    if (network.advance(head.edge, head.offsetLdu, distanceLdu, this.spot) < distanceLdu) {
      return null;
    }
    return this.wholeAhead(network, this.spot[SPOT_EDGE] ?? head.edge, this.spot[SPOT_OFFSET] ?? 0);
  }

  ghost(seat: RailSeat): RailGhost {
    return standingGhost(
      seat.consist,
      seat.poses,
      this.track?.railTopY ?? 0,
      seat.remainders,
      seat.groundY,
      (v) => this.seatedHidden(seat, v),
    );
  }

  add(handle: ConsistHandle, train: ReadonlyArray<TrainMember>): void {
    const members = membersOfTrain(train, handle);
    const parked: Parked = {
      handle,
      members,
      seat: null,
      bodies: null,
      remainders: [],
      carriedBy: null,
    };
    this.parked.push(parked);
    this.changes++;
    this.registerGear();
    this.restand(parked);
  }

  private switchConflicts: PlacedModel[] = [];

  conflictedSwitches(): ReadonlyArray<PlacedModel> {
    return this.switchConflicts;
  }

  private wantedSwitches(train: CarriedTrain, rails: RailTrack): SwitchChoice[] | null {
    const wanted: SwitchChoice[] = [];
    for (const [edge, next] of train.legs) {
      const leg = rails.legChoice(edge, next);
      if (leg === null) return null;
      const known = wanted.find((own) => own.control === leg.control);
      if (known && known.choice !== leg.choice) return null;
      if (!known) wanted.push(leg);
    }
    return wanted;
  }

  private switchesTaken(
    wanted: ReadonlyArray<SwitchChoice>,
    claimed: ReadonlyMap<number, number>,
    rails: RailTrack,
  ): boolean {
    return wanted.some(({ control, choice }) => {
      const claim = claimed.get(control);
      if (claim !== undefined) return claim !== choice;
      if (rails.switchStates[control] === choice) return false;
      const placement = rails.switchPlacement(control);
      return this.parked.some(
        (parked) => parked.carriedBy === null && (parked.seat?.pieces.has(placement) ?? false),
      );
    });
  }

  carry(trains: ReadonlyArray<CarriedTrain>, rails: RailTrack | null): void {
    this.switchConflicts = [];
    const kept = this.parked.filter((parked) => parked.carriedBy === null);
    const dropped = kept.length < this.parked.length;
    this.parked.length = 0;
    this.parked.push(...kept);
    this.gearCarriers = [
      ...new Set([
        ...this.gearCarriers,
        ...trains.flatMap((train) => train.members.map((member) => member.model)),
      ]),
    ];
    this.registerGear();
    this.track?.switchStates.set(this.track.authoredSwitches());
    if (rails && rails === this.track) {
      const claimed = new Map<number, number>();
      for (const train of trains) {
        const wanted = this.wantedSwitches(train, rails);
        if (wanted === null || this.switchesTaken(wanted, claimed, rails)) {
          this.switchConflicts.push(train.carriedBy);
          continue;
        }
        const before = rails.switchStates.slice();
        for (const { control, choice } of wanted) rails.switchStates[control] = choice;
        const prepared = this.prepare(train.members, rails, railPartAt(rails, train.head.edge));
        const stood =
          typeof prepared === "string"
            ? prepared
            : this.stand(trainLabel(train.members), prepared, rails, train.head);
        if (typeof stood === "string" || this.clashing(stood, NO_PARKED, rails)) {
          rails.switchStates.set(before);
          continue;
        }
        for (const { control, choice } of wanted) claimed.set(control, choice);
        const anchor = stood.anchor;
        const handle = new ConsistHandle({
          refId: train.carriedBy.handle.refId,
          colorId: train.carriedBy.handle.colorId,
          leadReversed: train.members[0]?.reversed ?? false,
          anchor,
          coupled: [],
        });
        this.parked.push({
          handle,
          members: membersOfTrain(train.members, handle),
          seat: stood,
          bodies: null,
          remainders: [],
          carriedBy: train.carriedBy,
        });
      }
    }
    if (dropped || this.parked.length > kept.length) this.changes++;
    this.registerGear();
    this.hideRiding();
  }

  remove(handle: ConsistHandle): void {
    const index = this.parked.findIndex((parked) => parked.handle === handle);
    const parked = this.parked[index];
    if (!parked) return;
    parked.bodies?.dispose();
    for (const remainder of parked.remainders) remainder.dispose();
    this.parked.splice(index, 1);
    this.owedStanding.delete(parked);
    this.changes++;
    this.registerGear();
  }

  arrange(order: ReadonlyArray<ConsistHandle>): void {
    const places = new Map(order.map((handle, place) => [handle, place]));
    const placeOf = ({ handle }: Parked) => places.get(handle) ?? order.length;
    this.parked.sort((a, b) => placeOf(a) - placeOf(b));
  }

  clear(): void {
    for (const parked of this.parked) {
      parked.bodies?.dispose();
      for (const remainder of parked.remainders) remainder.dispose();
    }
    this.parked.length = 0;
    this.owedStanding.clear();
    this.changes++;
    this.registerGear();
    this.hideRiding();
  }

  pick(
    ray: Float64Array,
    out: RailPick,
    holds: ((bottomLdu: number) => boolean) | null = null,
  ): boolean {
    let best: ConsistHandle | null = null;
    let bestT = Number.POSITIVE_INFINITY;
    let bestMember = 0;
    for (let i = 0; i < this.parked.length; i++) {
      const parked = this.parked[i];
      const seat = parked?.seat;
      if (!parked || !seat || parked.carriedBy) continue;
      if (holds !== null && !holds(seat.solids.bounds[1] ?? 0)) continue;
      const t = this.partsHit(parked, seat, ray);
      if (t < bestT) {
        best = parked.handle;
        bestT = t;
        bestMember = seat.vehicleMembers[seat.solidVehicles[this.hitPart] ?? 0] ?? 0;
      }
    }
    if (best === null) return false;
    out.handle = best;
    out.member = bestMember;
    out.t = bestT;
    return true;
  }

  memberBox(handle: ConsistHandle, member: number): WorldBox | null {
    const seat = this.seatOf(handle);
    if (!seat) return null;
    const { boxes, count } = seat.solids;
    const bounds = new Float64Array(SOLID_BOX_FLOATS);
    emptyBounds(bounds);
    for (let e = 0; e < count; e++) {
      const vehicle = seat.solidVehicles[e] ?? -1;
      if (seat.vehicleMembers[vehicle] === member) growBounds(bounds, boxes, e * SOLID_BOX_FLOATS);
    }
    if (!((bounds[0] ?? 0) <= (bounds[3] ?? -1))) return null;
    return {
      minX: bounds[0] ?? 0,
      minY: bounds[1] ?? 0,
      minZ: bounds[2] ?? 0,
      maxX: bounds[3] ?? 0,
      maxY: bounds[4] ?? 0,
      maxZ: bounds[5] ?? 0,
    };
  }

  memberCouplers(handle: ConsistHandle): ReadonlyArray<VehicleCouplers> | null {
    const seat = this.seatOf(handle);
    if (!seat) return null;
    const ends: { front: boolean; rear: boolean }[] = [];
    seat.consist.vehicles.forEach((vehicle, v) => {
      const member = seat.vehicleMembers[v] ?? 0;
      const own = (ends[member] ??= { front: vehicle.couplers.front, rear: vehicle.couplers.rear });
      own.rear = vehicle.couplers.rear;
    });
    return ends;
  }

  memberOffsets(handle: ConsistHandle): Float64Array | null {
    const seat = this.seatOf(handle);
    if (!seat) return null;
    const count = (seat.vehicleMembers.at(-1) ?? -1) + 1;
    const offsets = new Float64Array(count + 1);
    offsets.fill(Number.NaN);
    for (let v = 0; v < seat.vehicleMembers.length; v++) {
      const member = seat.vehicleMembers[v] ?? 0;
      if (Number.isNaN(offsets[member] ?? Number.NaN)) offsets[member] = seat.leadArcs[v] ?? 0;
    }
    offsets[count] = seat.lengthLdu;
    return offsets;
  }

  anchorBehind(handle: ConsistHandle, distanceLdu: number, head: BehindHead): ConsistAnchor | null {
    const rails = this.track;
    const seat = this.seatOf(handle);
    if (!rails || !seat) return null;
    const { network } = rails;
    const { edge, offsetLdu } = seat.head;
    if (network.reachBehind(edge, offsetLdu, distanceLdu) < distanceLdu) return null;
    const back = edge ^ 1;
    network.advance(back, network.edgeLength(edge) - offsetLdu, distanceLdu, this.spot);
    const reached = this.spot[SPOT_EDGE] ?? back;
    const length = network.edgeLength(reached);
    const at = Math.min(length, Math.max(0, this.spot[SPOT_OFFSET] ?? 0));
    return rails.anchorOf(this.headBehind(network, reached, length, at, head));
  }

  private headBehind(
    network: RailNetwork,
    reached: number,
    length: number,
    at: number,
    head: BehindHead,
  ): RailHead {
    switch (head) {
      case "turned":
        return this.wholeAhead(network, reached, at);
      case "turnedShort":
        return { edge: reached, offsetLdu: Math.floor(at + UNROUNDED_TOLERANCE_LDU) };
      case "vacated":
        return this.wholeAhead(network, reached ^ 1, length - at);
      case "joint":
        return { edge: reached ^ 1, offsetLdu: Math.floor(length - at + UNROUNDED_TOLERANCE_LDU) };
      default: {
        const unhandled: never = head;
        throw new Error(`unhandled head behind a train ${String(unhandled)}`);
      }
    }
  }

  private wholeAhead(network: RailNetwork, edge: number, at: number): RailHead {
    const ahead = Math.ceil(at - UNROUNDED_TOLERANCE_LDU);
    if (ahead <= network.edgeLength(edge)) return { edge, offsetLdu: ahead };
    const next = network.successor(edge);
    return next === NO_EDGE ? { edge, offsetLdu: Math.floor(at) } : { edge: next, offsetLdu: 0 };
  }

  seatOnRails(
    members: ReadonlyArray<TrainMember>,
    anchor: ConsistAnchor,
    rails: RailTrack | null,
  ): RailSeat | null {
    if (!rails) return null;
    const head = rails.headOf(anchor);
    if (!head) return null;
    const label = trainLabel(members);
    const prepared = this.prepare(members, rails);
    if (typeof prepared === "string") return null;
    const stood = this.stand(label, prepared, rails, head);
    return typeof stood === "string" ? null : stood;
  }

  trial(
    members: ReadonlyArray<TrainMember>,
    anchor: ConsistAnchor,
    except: ReadonlySet<ConsistHandle>,
  ): RailSeat | string {
    const rails = this.track;
    const label = trainLabel(members);
    if (!rails) return `${label} has no track to stand on.`;
    const head = rails.headOf(anchor);
    if (!head) return `${label} can't stand there: the track it would stand on isn't laid.`;
    const prepared = this.prepare(members, rails);
    if (typeof prepared === "string") return prepared;
    const stood = this.stand(label, prepared, rails, head);
    if (typeof stood === "string") return stood;
    const before = this.parked.filter((parked) => except.has(parked.handle));
    const other = this.crowded(stood, before, rails);
    if (other) {
      return `${label} would stand on track that ${trainLabel(other.members)} already stands on.`;
    }
    return stood;
  }

  private partsHit(parked: Parked, seat: RailSeat, ray: Float64Array): number {
    const parts = seat.solids;
    const bodies = this.layersHidden ? parked.bodies : null;
    const { bounds } = parts;
    const reach = rayBoxDistance(
      ray,
      bounds[0] ?? 0,
      bounds[1] ?? 0,
      bounds[2] ?? 0,
      bounds[3] ?? 0,
      bounds[4] ?? 0,
      bounds[5] ?? 0,
    );
    if (reach === Number.POSITIVE_INFINITY) return reach;
    const solids = this.catalog.partSolids();
    let nearest = Number.POSITIVE_INFINITY;
    this.hitPart = 0;
    for (let e = 0; e < parts.count; e++) {
      if (bodies && !bodies.shown(seat.solidVehicles[e] ?? 0)) continue;
      const at = e * SOLID_MATRIX_FLOATS;
      if (!rayInPartFrame(parts.matrices, at, ray, this.partRay)) continue;
      const box = solids.box(parts.partIndex[e] ?? 0);
      const t = rayBoxDistance(
        this.partRay,
        box[0] ?? 0,
        box[1] ?? 0,
        box[2] ?? 0,
        box[3] ?? 0,
        box[4] ?? 0,
        box[5] ?? 0,
      );
      if (t < nearest) {
        nearest = t;
        this.hitPart = e;
      }
    }
    return nearest;
  }

  shownBox(handle: ConsistHandle): WorldBox | null {
    const seat = this.seatOf(handle);
    if (!seat || !this.layersHidden) return this.box(handle);
    const { boxes, count } = seat.solids;
    const bounds = new Float64Array(SOLID_BOX_FLOATS);
    emptyBounds(bounds);
    for (let e = 0; e < count; e++) {
      const vehicle = seat.solidVehicles[e] ?? -1;
      if (!this.seatedHidden(seat, vehicle)) growBounds(bounds, boxes, e * SOLID_BOX_FLOATS);
    }
    if (!((bounds[0] ?? 0) <= (bounds[3] ?? -1))) return null;
    return {
      minX: bounds[0] ?? 0,
      minY: bounds[1] ?? 0,
      minZ: bounds[2] ?? 0,
      maxX: bounds[3] ?? 0,
      maxY: bounds[4] ?? 0,
      maxZ: bounds[5] ?? 0,
    };
  }

  box(handle: ConsistHandle): WorldBox | null {
    const bounds = this.seatOf(handle)?.solids.bounds;
    if (!bounds) return null;
    return {
      minX: bounds[0] ?? 0,
      minY: bounds[1] ?? 0,
      minZ: bounds[2] ?? 0,
      maxX: bounds[3] ?? 0,
      maxY: bounds[4] ?? 0,
      maxZ: bounds[5] ?? 0,
    };
  }

  standingFootprints(): ReadonlyArray<StandingFootprint> {
    return this.parked.flatMap(({ handle, members, seat }) =>
      seat
        ? this.seatFootprints(seat, trainLabel(members)).map((stood) => ({ ...stood, handle }))
        : [],
    );
  }

  seatFootprints(seat: RailSeat, label: string): ReadonlyArray<VehicleFootprint> {
    return seat.consist.vehicles.map((_, v) => {
      const out = { outline: new Float64Array(FOOTPRINT_OUTLINE_FLOATS), railTopLdu: 0, topLdu: 0 };
      this.footprintInto(seat, v, out);
      return { ...out, label };
    });
  }

  planOutlineInto(seat: RailSeat, v: number, out: Float64Array, offset: number): void {
    const boxes = seat.boxes;
    const o = v * BOX_FLOATS;
    const at = v * VEHICLE_POSE_FLOATS;
    const x = seat.poses[at] ?? 0;
    const z = seat.poses[at + 1] ?? 0;
    const c = Math.cos(seat.poses[at + 2] ?? 0);
    const s = Math.sin(seat.poses[at + 2] ?? 0);
    const pitch = rigidPitch(seat.poses, at, BODY);
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    let rear = Number.POSITIVE_INFINITY;
    let front = Number.NEGATIVE_INFINITY;
    for (let end = 0; end < 2; end++) {
      const along = boxes[o + end * 3] ?? 0;
      for (let side = 0; side < 2; side++) {
        const up = boxes[o + 1 + side * 3] ?? 0;
        const ahead = along * cosPitch - up * sinPitch;
        rear = Math.min(rear, ahead);
        front = Math.max(front, ahead);
      }
    }
    for (let k = 0; k < FOOTPRINT_CORNERS.length; k++) {
      const corner = FOOTPRINT_CORNERS[k] ?? 0;
      const u = corner & 1 ? front : rear;
      const w = boxes[o + (corner & 2 ? 5 : 2)] ?? 0;
      out[offset + 2 * k] = x + c * u - s * w;
      out[offset + 2 * k + 1] = z + s * u + c * w;
    }
  }

  footprintInto(seat: RailSeat, v: number, out: FootprintOut): void {
    const { boxes, tops } = seat;
    const railTopY = this.track?.railTopY ?? 0;
    const o = v * BOX_FLOATS;
    const at = v * VEHICLE_POSE_FLOATS;
    const x = seat.poses[at] ?? 0;
    const z = seat.poses[at + 1] ?? 0;
    const c = Math.cos(seat.poses[at + 2] ?? 0);
    const s = Math.sin(seat.poses[at + 2] ?? 0);
    const pitch = rigidPitch(seat.poses, at, BODY);
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    const y = this.vehicleY(seat, v) + rigidLift(seat.poses, at, BODY);
    const top = tops[v] ?? Number.NEGATIVE_INFINITY;
    let rear = Number.POSITIVE_INFINITY;
    let front = Number.NEGATIVE_INFINITY;
    let highest = Number.NEGATIVE_INFINITY;
    for (let end = 0; end < 2; end++) {
      const along = boxes[o + end * 3] ?? 0;
      for (let side = 0; side < 2; side++) {
        const up = boxes[o + 1 + side * 3] ?? 0;
        const ahead = along * cosPitch - up * sinPitch;
        rear = Math.min(rear, ahead);
        front = Math.max(front, ahead);
      }
      highest = Math.max(highest, along * sinPitch + top * cosPitch);
    }
    for (let k = 0; k < FOOTPRINT_CORNERS.length; k++) {
      const corner = FOOTPRINT_CORNERS[k] ?? 0;
      const u = corner & 1 ? front : rear;
      const w = boxes[o + (corner & 2 ? 5 : 2)] ?? 0;
      out.outline[2 * k] = x + c * u - s * w;
      out.outline[2 * k + 1] = z + s * u + c * w;
    }
    const underFront = rigidLift(seat.poses, at, FRONT_BOGIE);
    const underRear = rigidLift(seat.poses, at, REAR_BOGIE);
    out.railTopLdu = railTopY + Math.min(underFront, underRear);
    out.topLdu = y + highest;
  }

  trainWithin(area: WorldBox, except: ReadonlySet<ConsistHandle>): boolean {
    for (let p = 0; p < this.parked.length; p++) {
      const parked = this.parked[p];
      if (!parked?.seat || except.has(parked.handle)) continue;
      const { solids, remainderSolids: loose } = parked.seat;
      if (boundsWithin(solids.bounds, area)) return true;
      if (loose.count > 0 && boundsWithin(loose.bounds, area)) return true;
    }
    return false;
  }

  standingClash(
    parts: PosedParts,
    skip: ReadonlySet<number>,
    clash: PartClash,
    out: ClashOut,
    except: ReadonlySet<ConsistHandle> = NO_TRAINS,
  ): string | null {
    out.kind = "clear";
    out.part = NO_CLASH_PART;
    let label: string | null = null;
    for (let p = 0; p < this.parked.length; p++) {
      const parked = this.parked[p];
      const seat = parked?.seat;
      if (!parked || !seat || except.has(parked.handle)) continue;
      const vehicles = this.recordClash(clash, seat.solids, parts, skip, out);
      const remainders = this.recordClash(
        clash,
        seat.remainderSolids,
        parts,
        this.supportSkip.of(parts, skip, seat.remainderSolids),
        out,
      );
      if (vehicles || remainders) label = trainLabel(parked.members);
      if (CLASH_RANK[out.kind] === CLASH_RANK.clash) return label;
    }
    return label;
  }

  remainderClash(
    seat: RailSeat,
    clash: PartClash,
    out: ClashOut,
    except: ReadonlySet<ConsistHandle>,
    checkVehicles = false,
    movingModels?: ReadonlySet<PlacedModel>,
  ): string | null {
    out.kind = "clear";
    out.part = NO_CLASH_PART;
    let label: string | null = null;
    for (let p = 0; p < this.parked.length; p++) {
      const parked = this.parked[p];
      const standing = parked?.seat;
      if (!parked || !standing || except.has(parked.handle)) continue;
      if (parked.carriedBy !== null && movingModels?.has(parked.carriedBy)) continue;
      let changed =
        checkVehicles && this.recordClash(clash, seat.solids, standing.solids, NO_SKIP, out);
      changed =
        this.recordClash(clash, seat.remainderSolids, standing.solids, NO_SKIP, out) || changed;
      changed =
        this.recordClash(clash, seat.remainderSolids, standing.remainderSolids, NO_SKIP, out) ||
        changed;
      changed =
        this.recordClash(clash, seat.solids, standing.remainderSolids, NO_SKIP, out) || changed;
      if (changed) label = trainLabel(parked.members);
      if (CLASH_RANK[out.kind] === CLASH_RANK.clash) return label;
    }
    return label;
  }

  private readonly memberViews: ReadonlyArray<Writable<PosedParts>> = Array.from(
    { length: 4 },
    () => ({
      count: 0,
      partIndex: new Uint16Array(0),
      matrices: new Float64Array(0),
      boxes: new Float64Array(0),
      bounds: new Float64Array(SOLID_BOX_FLOATS),
    }),
  );

  memberRemainderClash(seat: RailSeat, clash: PartClash, out: ClashOut): string | null {
    out.kind = "clear";
    out.part = NO_CLASH_PART;
    const members = seat.vehicleMembers;
    const last = members[members.length - 1] ?? 0;
    if (seat.remainderSolids.count === 0 || last === 0) return null;
    const views = this.memberViews;
    const firstVehicles = views[0];
    const secondVehicles = views[1];
    const firstRemainders = views[2];
    const secondRemainders = views[3];
    if (!firstVehicles || !secondVehicles || !firstRemainders || !secondRemainders) return null;
    let label: string | null = null;
    for (let first = 0; first <= last; first++) {
      const firstVehicleStart = first === 0 ? 0 : memberPartEnd(seat, 0, first - 1, false);
      const firstVehicleEnd = memberPartEnd(seat, firstVehicleStart, first, false);
      const firstRestStart = first === 0 ? 0 : memberPartEnd(seat, 0, first - 1, true);
      const firstRestEnd = memberPartEnd(seat, firstRestStart, first, true);
      let secondVehicleStart = firstVehicleEnd;
      let secondRestStart = firstRestEnd;
      for (let second = first + 1; second <= last; second++) {
        const secondVehicleEnd = memberPartEnd(seat, secondVehicleStart, second, false);
        const secondRestEnd = memberPartEnd(seat, secondRestStart, second, true);
        if (firstRestEnd > firstRestStart || secondRestEnd > secondRestStart) {
          setPartRange(firstVehicles, seat.solids, firstVehicleStart, firstVehicleEnd);
          setPartRange(secondVehicles, seat.solids, secondVehicleStart, secondVehicleEnd);
          setPartRange(firstRemainders, seat.remainderSolids, firstRestStart, firstRestEnd);
          setPartRange(secondRemainders, seat.remainderSolids, secondRestStart, secondRestEnd);
          let changed = this.recordClash(clash, firstRemainders, secondVehicles, NO_SKIP, out);
          changed =
            this.recordClash(clash, firstRemainders, secondRemainders, NO_SKIP, out) || changed;
          changed =
            this.recordClash(clash, secondRemainders, firstVehicles, NO_SKIP, out) || changed;
          if (changed) {
            const vehicle = members.indexOf(second);
            label = seat.consist.vehicleModels[vehicle]?.label ?? label;
          }
          if (CLASH_RANK[out.kind] === CLASH_RANK.clash) return label;
        }
        secondVehicleStart = secondVehicleEnd;
        secondRestStart = secondRestEnd;
      }
    }
    return label;
  }

  private readonly supportSkip: SupportSkip;

  remainderModelSkip(
    model: PosedParts,
    skip: ReadonlySet<number>,
    loose: PosedParts,
  ): ReadonlySet<number> {
    return this.supportSkip.of(model, skip, loose);
  }

  private recordClash(
    clash: PartClash,
    a: PosedParts,
    b: PosedParts,
    skip: ReadonlySet<number>,
    out: ClashOut,
  ): boolean {
    if (out.kind === "clash" || a.count === 0 || b.count === 0) return false;
    clash.first(a, NO_SKIP, b, skip, this.trainClash);
    const { kind, part } = this.trainClash;
    if (CLASH_RANK[kind] <= CLASH_RANK[out.kind]) return false;
    out.kind = kind;
    out.part = part;
    return true;
  }

  movedSeat(seat: RailSeat, move: SeatMove): RailSeat {
    const cos = Math.cos(move.turn);
    const sin = Math.sin(move.turn);
    if (this.movedPoses.length < seat.poses.length) {
      this.movedPoses = new Float64Array(seat.poses.length);
    }
    const poses = this.movedPoses;
    poses.set(seat.poses);
    const poseFloats = seat.poses.length;
    for (let at = 0; at < poseFloats; at += VEHICLE_POSE_FLOATS) {
      for (let rigid = 0; rigid < RIGID_BODIES; rigid++) {
        const o = at + rigid * RIGID_POSE_FLOATS;
        const x = (poses[o] ?? 0) - move.fromX;
        const z = (poses[o + 1] ?? 0) - move.fromZ;
        poses[o] = move.toX + x * cos - z * sin;
        poses[o + 1] = move.toZ + x * sin + z * cos;
        poses[o + 2] = (poses[o + 2] ?? 0) + move.turn;
      }
      raiseVehicle(poses, at, move.liftLdu);
    }
    const moved = this.moveParts(seat.solids, move, this.movedSolids);
    this.movedSolids = moved;
    let movedRemainders = seat.remainderSolids;
    if (movedRemainders.count > 0) {
      this.movedRemainderSolids = this.moveParts(movedRemainders, move, this.movedRemainderSolids);
      movedRemainders = this.movedRemainderSolids;
    }
    const out = (this.movedSeatOut ??= { ...seat });
    if (this.movedSeatOf !== seat) {
      Object.assign(out, seat);
      this.movedSeatOf = seat;
    }
    out.poses = poses;
    out.solids = moved;
    out.remainderSolids = movedRemainders;
    out.groundY = seat.groundY + move.liftLdu;
    return out;
  }

  private moveParts(
    parts: PosedParts,
    move: SeatMove,
    previous: Writable<PosedParts> | null,
  ): Writable<PosedParts> {
    const cos = Math.cos(move.turn);
    const sin = Math.sin(move.turn);
    const { count, partIndex } = parts;
    const matrices =
      previous !== null && previous.matrices.length >= parts.matrices.length
        ? previous.matrices
        : new Float64Array(parts.matrices.length);
    const boxes =
      previous !== null && previous.boxes.length >= count * SOLID_BOX_FLOATS
        ? previous.boxes
        : new Float64Array(count * SOLID_BOX_FLOATS);
    matrices.set(parts.matrices);
    const bounds = previous?.bounds ?? new Float64Array(SOLID_BOX_FLOATS);
    emptyBounds(bounds);
    const solids = this.catalog.partSolids();
    for (let e = 0; e < count; e++) {
      const m = e * SOLID_MATRIX_FLOATS;
      for (let column = 0; column < SOLID_ROTATION_COLUMNS; column++) {
        const x = matrices[m + column] ?? 0;
        const z = matrices[m + SOLID_ROW_Z + column] ?? 0;
        matrices[m + column] = x * cos - z * sin;
        matrices[m + SOLID_ROW_Z + column] = x * sin + z * cos;
      }
      const x = (matrices[m + SOLID_TRANSLATION_X] ?? 0) - move.fromX;
      const z = (matrices[m + SOLID_TRANSLATION_Z] ?? 0) - move.fromZ;
      matrices[m + SOLID_TRANSLATION_X] = move.toX + x * cos - z * sin;
      matrices[m + SOLID_TRANSLATION_Y] = (matrices[m + SOLID_TRANSLATION_Y] ?? 0) + move.liftLdu;
      matrices[m + SOLID_TRANSLATION_Z] = move.toZ + x * sin + z * cos;
      posedBoxBounds(matrices, m, solids.box(partIndex[e] ?? 0), 0, boxes, e * SOLID_BOX_FLOATS);
      growBounds(bounds, boxes, e * SOLID_BOX_FLOATS);
    }
    const moved = previous ?? { count, partIndex, matrices, boxes, bounds };
    moved.count = count;
    moved.partIndex = partIndex;
    moved.matrices = matrices;
    moved.boxes = boxes;
    return moved;
  }

  keptSeat(seat: RailSeat, move: SeatMove | null): RailSeat {
    const from = move === null ? seat : this.movedSeat(seat, move);
    return {
      ...from,
      poses: from.poses.slice(),
      solids: copyParts(from.solids),
      remainderSolids: copyParts(from.remainderSolids),
    };
  }

  standingOn(placement: number): ConsistHandle | null {
    return this.parked.find((parked) => parked.seat?.pieces.has(placement))?.handle ?? null;
  }

  trains(): ReadonlyArray<RailTrain> {
    return this.parked.flatMap(({ handle, members, seat }) =>
      seat ? [{ handle, members, head: seat.head, edges: seat.edges, consist: seat.consist }] : [],
    );
  }

  trainsVersion(): number {
    return this.changes;
  }

  showLayers(layers: Pick<LayerTable, "isHidden">): void {
    this.layers = layers;
    this.layersHidden = this.track?.showLayers(layers) ?? false;
    for (const parked of this.parked) this.followLayers(parked);
  }

  anyLayerHidden(): boolean {
    return this.layersHidden;
  }

  shownEdgeOf(handle: ConsistHandle): number {
    const seat = this.seatOf(handle);
    if (!seat) return NO_EDGE;
    for (let v = 0; v < seat.edges.length; v++) {
      if (!this.seatedHidden(seat, v)) return seat.edges[v] ?? NO_EDGE;
    }
    return seat.edges[0] ?? NO_EDGE;
  }

  trainHidden(handle: ConsistHandle): boolean {
    const seat = this.seatOf(handle);
    if (!seat || !this.layersHidden) return false;
    for (let v = 0; v < seat.consist.vehicles.length; v++) {
      if (!this.seatedHidden(seat, v)) return false;
    }
    return true;
  }

  vehicleHidden(handle: ConsistHandle, member: number): boolean {
    const seat = this.seatOf(handle);
    if (!seat || !this.layersHidden) return false;
    for (let v = 0; v < seat.vehicleMembers.length; v++) {
      if (seat.vehicleMembers[v] === member && !this.seatedHidden(seat, v)) return false;
    }
    return true;
  }

  private seatedHidden(seat: RailSeat, v: number): boolean {
    const rails = this.track;
    if (!rails || !this.layersHidden) return false;
    const edge = seat.edges[v] ?? NO_EDGE;
    return edge !== NO_EDGE && rails.placementHidden(rails.placementOf(edge));
  }

  private followLayers(parked: Parked): void {
    const seat = parked.seat;
    const bodies = parked.bodies;
    if (!seat) return;
    for (let v = 0; v < seat.consist.vehicles.length; v++) {
      const shown = !this.seatedHidden(seat, v);
      bodies?.show(v, shown);
      for (const remainder of parked.remainders) {
        if (remainder.vehicle === v) remainder.show(shown);
      }
    }
  }

  namesVersion(): number {
    return this.names;
  }

  renamed(): void {
    this.names++;
  }

  park(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    for (const parked of this.parked) this.show(parked);
    this.hideRiding();
  }

  ridingInstances(): ReadonlyMap<PlacedModel, ReadonlySet<number>> {
    if (this.ridingAt === this.changes) return this.ridingCache;
    this.ridingAt = this.changes;
    this.ridingCache = this.collectRiding();
    return this.ridingCache;
  }

  private collectRiding(): ReadonlyMap<PlacedModel, ReadonlySet<number>> {
    const riding = new Map<PlacedModel, Set<number>>();
    for (const parked of this.parked) {
      if (!parked.carriedBy || !parked.seat) continue;
      for (const member of parked.members) {
        const inside = member.inside ?? parked.carriedBy;
        const hidden = riding.get(inside) ?? new Set<number>();
        for (const index of member.only ?? []) {
          const vehicle = this.gearOf(member.model)[index];
          if (!vehicle) continue;
          for (const instance of vehicle.body) hidden.add(instance);
          for (const bogie of vehicle.bogies)
            for (const instance of bogie.instances) hidden.add(instance);
        }
        riding.set(inside, hidden);
      }
    }
    return riding;
  }

  private hideRiding(): void {
    this.watched?.hideRiding(this.hidden ? this.ridingInstances() : new Map());
  }

  private stoodAgain(parked: Parked): RailSeat | null {
    const rails = this.track;
    const head = rails?.headOf(parked.handle.pose.anchor) ?? null;
    if (!rails || !head) return null;
    const prepared = this.prepare(
      parked.members,
      rails,
      parked.carriedBy ? railPartAt(rails, head.edge) : rails.railPart,
    );
    if (typeof prepared === "string") return null;
    const stood = this.stand(trainLabel(parked.members), prepared, rails, head);
    return typeof stood === "string" ? null : stood;
  }

  finishOwedTrains(): void {
    for (const parked of this.owedStanding) {
      if (this.parked.includes(parked)) this.restand(parked);
      else this.owedStanding.delete(parked);
    }
  }

  private restand(parked: Parked): void {
    try {
      this.standParked(parked);
      this.owedStanding.delete(parked);
    } catch (error) {
      if (isLayoutPending(error)) this.owedStanding.add(parked);
      throw error;
    }
  }

  private standParked(parked: Parked): void {
    this.changes++;
    const before = parked.seat;
    const stood = this.stoodAgain(parked);
    parked.seat = stood;
    if (before && stood && standsAlike(before, stood) && !this.owedStanding.has(parked)) {
      this.followLayers(parked);
      return;
    }
    parked.bodies?.dispose();
    parked.bodies = null;
    for (const remainder of parked.remainders) remainder.dispose();
    parked.remainders = [];
    if (!stood) return;
    this.show(parked);
    parked.remainders = stood.remainders.map(
      (remainder) =>
        new StandingRemainderBody(
          this.backend,
          this.vehicleIds,
          stood.consist,
          remainder,
          stood.poses,
          stood.groundY,
        ),
    );
    this.followLayers(parked);
  }

  private show(parked: Parked): void {
    parked.bodies?.dispose();
    parked.bodies = null;
    const seat = parked.seat;
    if (this.hidden || !seat || parked.carriedBy) return;
    parked.bodies = new ConsistBodies(this.backend, this.vehicleIds, seat.consist);
    parked.bodies.stand(seat.poses, this.track?.railTopY ?? 0);
    this.followLayers(parked);
  }

  private membersKey(members: ReadonlyArray<TrainMember>): string {
    return members
      .map(({ model, reversed, only }) => {
        let key = this.modelKeys.get(model);
        if (key === undefined) {
          key = this.nextModelKey++;
          this.modelKeys.set(model, key);
        }
        const way = reversed ? `${key}r` : `${key}`;
        return only ? `${way}:${only.join(".")}` : way;
      })
      .join(",");
  }

  private prepare(
    members: ReadonlyArray<TrainMember>,
    rails: RailTrack,
    railPart: string = rails.railPart,
  ): Prepared | string {
    const key = `${this.membersKey(members)}|${railPart}|${rails.railTopY}`;
    const known = this.prepared.get(key);
    if (known !== undefined) {
      return "refusal" in known ? `${trainLabel(members)} ${known.refusal}` : known;
    }
    let prepared: Prepared | Unprepared;
    try {
      const vehicles: ConsistVehicle[] = [];
      const vehicleModels: PlayModel[] = [];
      const vehicleMembers: number[] = [];
      const boxes: Float64Array[] = [];
      const tops: number[] = [];
      const remainders: StandingRemainder[] = [];
      for (const [member, entry] of members.entries()) {
        const { model, reversed, only } = entry;
        const gear = this.gearOf(model);
        const own = memberVehicles(model.model, model.name, reversed, railPart, gear, only);
        const first = vehicles.length;
        for (const vehicle of own) {
          vehicles.push(vehicle);
          vehicleModels.push(model);
          vehicleMembers.push(member);
          tops.push(model.vehicleTops[vehicle.vehicle] ?? Number.NEGATIVE_INFINITY);
        }
        boxes.push(vehicleBoxes(model, own));
        const remainder = only
          ? null
          : standingRemainder(model.model, own, gear, model.gear.instanceBoxes);
        if (remainder) remainders.push({ ...remainder, vehicle: first + remainder.vehicle });
      }
      const geometry = new Float64Array(vehicles.length * GEOMETRY_FIELDS);
      const geometryAt = new Int32Array(vehicles.length);
      let straightLdu = 0;
      const problems: string[] = [];
      vehicles.forEach((vehicle, v) => {
        const problem = runningGearSpanProblem(vehicle.spec);
        if (problem) problems.push(problem);
        const { geometry: shape } = vehicle.spec;
        if (!shape) throw new Error(`vehicle ${v} has no running gear geometry`);
        geometryAt[v] = v * GEOMETRY_FIELDS;
        packGeometry(shape, geometry, v * GEOMETRY_FIELDS);
        straightLdu += vehicle.spec.lengthLdu;
      });
      prepared =
        problems.length > 0
          ? { refusal: `can't run: ${problems.join("; ")}` }
          : {
              vehicles,
              vehicleModels,
              vehicleMembers: Int32Array.from(vehicleMembers),
              geometry,
              geometryAt,
              straightLdu,
              boxes: joinedBoxes(boxes),
              tops: Float64Array.from(tops),
              solids: vehicleSolids(vehicles, vehicleModels, rails.railTopY),
              remainderSolids: remainderSolids(remainders, vehicleModels),
              remainders,
            };
    } catch (error) {
      prepared = { refusal: `can't go on the rails: ${errorText(error)}` };
    }
    this.prepared.set(key, prepared);
    return "refusal" in prepared ? `${trainLabel(members)} ${prepared.refusal}` : prepared;
  }

  private stand(
    label: string,
    prepared: Prepared,
    rails: RailTrack,
    head: RailHead,
    aimed: RailHead | null = null,
    recentred = false,
  ): RailSeat | string {
    const run = rails === this.track ? this.run : new RailRun(rails.network);
    if (!run) return `${label} has no track to stand on.`;
    const network = rails.network;
    const reach = network.reachBehind(head.edge, head.offsetLdu, prepared.straightLdu);
    const shortOfItsLength = reach < prepared.straightLdu;
    if (!run.standAt(head.edge, head.offsetLdu, Math.min(reach, prepared.straightLdu))) {
      return this.longerThanTheLoop(label);
    }
    const count = prepared.vehicles.length;
    const poses = new Float64Array(count * VEHICLE_POSE_FLOATS);
    const leadArcs = new Float64Array(count);
    this.poser.writeTrain(
      run,
      prepared.geometry,
      prepared.geometryAt,
      0,
      count,
      false,
      null,
      0,
      poses,
      0,
      this.lengths,
      0,
      leadArcs,
      0,
    );
    const lengthLdu = this.lengths[0] ?? prepared.straightLdu;
    const endsBehind = network.reachBehind(head.edge, head.offsetLdu, lengthLdu) < lengthLdu;
    if (aimed && (endsBehind || (!recentred && lengthLdu > prepared.straightLdu))) {
      if (!network.seat(aimed.edge, aimed.offsetLdu, lengthLdu, this.spot)) {
        return this.tooLong(label, lengthLdu);
      }
      const reseated = {
        edge: this.spot[SPOT_EDGE] ?? aimed.edge,
        offsetLdu: this.spot[SPOT_OFFSET] ?? 0,
      };
      return this.stand(label, prepared, rails, reseated, aimed, true);
    }
    const cutShort = shortOfItsLength && (run.sampledLdu > reach || !(lengthLdu <= reach));
    if (cutShort || endsBehind) return this.pastTheTrackEnd(label);
    if (!run.standAt(head.edge, head.offsetLdu, lengthLdu)) return this.longerThanTheLoop(label);
    const pieces = new Set<number>();
    for (let i = 0; i < run.edgeCount; i++) {
      const edge = run.edge(i);
      if (edge !== NO_EDGE) pieces.add(rails.placementOf(edge));
    }
    const edges = Int32Array.from(leadArcs, (arc, v) =>
      edgeBehindHead(rails, head, arc + (prepared.vehicles[v]?.spec.lengthLdu ?? 0) / 2),
    );
    const anchor = rails.anchorOf(head);
    if (!anchor) return `${label} can't stand on this track: no laid piece or model holds it.`;
    const stretch = stretchOf(run, head, lengthLdu, network);
    const consist: StandingConsist = {
      vehicles: prepared.vehicles,
      vehicleModels: prepared.vehicleModels,
      parts: this.catalog.parts(),
      colors: this.catalog.colors(),
    };
    const { remainders, boxes, tops } = prepared;
    const groundY = this.laidAt(pieces, rails);
    const solids = this.seatSolids(prepared.solids, poses);
    return {
      anchor,
      head,
      consist,
      vehicleMembers: prepared.vehicleMembers,
      solidVehicles: Int32Array.from(prepared.solids.vehicleAt, (at) => at / VEHICLE_POSE_FLOATS),
      poses,
      leadArcs,
      edges,
      pieces,
      stretch,
      lengthLdu,
      remainders,
      groundY,
      boxes,
      tops,
      solids,
      remainderSolids: this.seatSolids(prepared.remainderSolids, poses, groundY),
    };
  }

  private seatSolids(
    vehicle: VehicleSolids,
    poses: Float64Array,
    groundY: number | null = null,
  ): PosedParts {
    const count = vehicle.parts.length;
    const matrices = new Float64Array(count * SOLID_MATRIX_FLOATS);
    const boxes = new Float64Array(count * SOLID_BOX_FLOATS);
    const bounds = new Float64Array(SOLID_BOX_FLOATS);
    emptyBounds(bounds);
    const solids = this.catalog.partSolids();
    const frame = this.vehicleFrame;
    for (let e = 0; e < count; e++) {
      if (groundY === null) {
        writeRigidFrame(
          poses,
          vehicle.vehicleAt[e] ?? 0,
          vehicle.rigid[e] ?? 0,
          vehicle.lift,
          e,
          frame,
          0,
        );
      } else {
        writeFlatFrame(poses, vehicle.vehicleAt[e] ?? 0, groundY + (vehicle.lift[e] ?? 0), frame);
      }
      const m = e * SOLID_MATRIX_FLOATS;
      const b = e * SOLID_BOX_FLOATS;
      composeAffine(frame, 0, vehicle.local, m, matrices, m);
      posedBoxBounds(matrices, m, solids.box(vehicle.parts[e] ?? 0), 0, boxes, b);
      growBounds(bounds, boxes, b);
    }
    return { count, partIndex: vehicle.parts, matrices, boxes, bounds };
  }

  private laidAt(pieces: ReadonlySet<number>, rails: RailTrack): number {
    let plates = Number.POSITIVE_INFINITY;
    for (const piece of pieces) plates = Math.min(plates, rails.play.layout.yPlates(piece));
    if (plates === Number.POSITIVE_INFINITY) throw new Error("a standing train covers no track");
    return plates * PLATE_LDU;
  }

  private longerThanTheLoop(label: string): string {
    return `${label} is longer than this loop of track.`;
  }

  private pastTheTrackEnd(label: string): string {
    return `${label} would run past the end of the track.`;
  }

  private tooLong(label: string, lengthLdu: number): string {
    return `${label} is ${studs(lengthLdu)} studs long and doesn't fit on this run of track.`;
  }

  private clashing(seat: RailSeat, except: ReadonlySet<Parked>, rails: RailTrack): Parked | null {
    for (const parked of this.parked) {
      if (!parked.seat || except.has(parked)) continue;
      const shared = sharedLdu(seat.stretch, parked.seat.stretch, rails);
      if (shared > UNROUNDED_TOLERANCE_LDU) return parked;
    }
    return null;
  }

  private crowded(seat: RailSeat, before: ReadonlyArray<Parked>, rails: RailTrack): Parked | null {
    for (const other of this.parked) {
      if (!other.seat || before.includes(other)) continue;
      const { stretch } = other.seat;
      const shared = sharedLdu(seat.stretch, stretch, rails);
      if (shared <= UNROUNDED_TOLERANCE_LDU) continue;
      let kept = 0;
      for (const train of before) {
        const already = train.seat ? sharedLdu(train.seat.stretch, stretch, rails) : 0;
        if (Number.isFinite(already)) kept = Math.max(kept, already);
      }
      if (
        kept <= UNROUNDED_TOLERANCE_LDU ||
        shared > kept + WHOLE_HEAD_LDU + UNROUNDED_TOLERANCE_LDU
      )
        return other;
    }
    return null;
  }

  private vehicleY(seat: RailSeat, v: number): number {
    return (this.track?.railTopY ?? 0) - (seat.consist.vehicles[v]?.railTopY ?? 0);
  }
}
