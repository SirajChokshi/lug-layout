import {
  GEOMETRY_FIELDS,
  NO_EDGE,
  packGeometry,
  packSpecOnlyGeometry,
  runningGearSpanProblem,
  trackLift,
  trackPoint,
  VEHICLE_POSE_FLOATS,
  type PathSampler,
  type RunningGearPoser,
  type SimTrack,
  type VehicleGeometry,
} from "@brr/domain";
import type { Autopilot } from "./blocks/autopilot.ts";
import { NO_TRAIN, type BlockKeeper } from "./blocks/block-keeper.ts";
import { NO_BLOCK } from "./blocks/block-map.ts";
import { NO_OWNER, type TrainClearance } from "./train-clearance.ts";

export const SIM_TICK_HZ = 60;
export const SIM_TICK_SECONDS = 1 / SIM_TICK_HZ;
export const POSE_FLOATS_PER_VEHICLE = 4;
const PATH_CAPACITY = 64;
const STATION_DWELL_TICKS = 3 * SIM_TICK_HZ;
const STATION_CRUISE_SHARE = 0.5;
const STATION_ARRIVED_LDU = 1;
export const AUTOPILOT_OFF = 0;
export const AUTOPILOT_RUNNING = 1;
export const AUTOPILOT_DWELLING = 2;
export const AUTOPILOT_TURNING = 3;
const PATH_MARGIN_EDGES = 2;
const AXLES_PER_VEHICLE = 4;
const FRONT_LEAD_AXLE = 0;
const FRONT_TRAIL_AXLE = 1;
const REAR_LEAD_AXLE = 2;
const REAR_TRAIL_AXLE = 3;

export interface VehicleSpec {
  readonly lengthLdu: number;
  readonly frontBogieLdu: number;
  readonly rearBogieLdu: number;
  readonly geometry?: VehicleGeometry;
}

export interface TrainSpec {
  readonly vehicles: ReadonlyArray<VehicleSpec>;
  readonly maxSpeedLduPerS: number;
  readonly accelerationLduPerS2: number;
  readonly brakingLduPerS2: number;
}

export interface TrainPlacement {
  readonly edge: number;
  readonly offsetLdu: number;
}

export interface SimCapacity {
  readonly trains: number;
  readonly vehicles: number;
}

export type OpenEndRule = "brake" | "derail";

export const NOT_BLOCKED = 0;
const DIRECTION_FORWARD = 1;
const DIRECTION_BACKWARD = -1;

const NOBODY = -1;
const NOT_SOLVED = -1;

export class Simulation {
  private tickCount = 0;
  private trainCount = 0;
  private vehicleCount = 0;
  readonly switchStates: Uint8Array;
  readonly trainEdge: Int32Array;
  readonly trainOffset: Float64Array;
  readonly trainSpeed: Float64Array;
  readonly trainThrottle: Float64Array;
  readonly trainBodyLength: Float64Array;
  private readonly trainSolvedTick: Int32Array;
  private readonly trainMaxSpeed: Float64Array;
  private readonly trainAcceleration: Float64Array;
  readonly trainBraking: Float64Array;
  private readonly trainReversed: Uint8Array;
  private readonly trainTurnPending: Uint8Array;
  private readonly trainTurnSpeed: Float64Array;
  readonly trainDerailSpeed: Float64Array;
  readonly trainBlockedBy: Int32Array;
  private readonly trainCoupledLength: Float64Array;
  private readonly trainVehicleStart: Int32Array;
  private readonly trainVehicleCount: Int32Array;
  private readonly vehicleAxles: Float64Array;
  private readonly vehicleGeometry: Float64Array;
  private readonly vehicleGeometryAt: Int32Array;
  private readonly poser: RunningGearPoser;
  private samplingTrain = 0;
  private readonly pathSampler: PathSampler = {
    pointBehind: (io, at) => this.pointBehind(this.samplingTrain, io, at),
    liftBehind: (io, at) => this.liftBehind(this.samplingTrain, io, at),
  };
  private readonly pathEdges: Int32Array;
  private readonly pathTop: Int32Array;
  private readonly pathCount: Int32Array;
  private readonly maxTrainLength: number;
  private readonly hashScratch = new Float64Array(1);
  private readonly hashWords = new Uint32Array(this.hashScratch.buffer);

  readonly track: SimTrack;
  readonly capacity: SimCapacity;
  readonly keeper: BlockKeeper | null;
  private readonly autopilot: Autopilot | null;
  private readonly edgePlacement: Int32Array | null;
  private readonly placementTrain: Int32Array;
  private readonly placementTick: Int32Array;
  private readonly poseScratch: Float64Array;
  private readonly reverseScratch = new Int32Array(PATH_CAPACITY);
  readonly separationCounters = Float64Array.of(0, Number.POSITIVE_INFINITY, 0);
  private openEndRule: OpenEndRule;
  private openEndsDerail: boolean;
  private readonly clearance: TrainClearance | null;
  private readonly clearancePoses: Float64Array;
  private readonly heldPath = new Int32Array(PATH_CAPACITY);
  private stationIds = new Int32Array(0);
  private stationEdges = new Int32Array(0);
  private stationOffsets = new Float64Array(0);
  private stationDwells = new Int32Array(0);
  private stationCount = 0;
  private readonly trainStops: (Int32Array | null)[];
  private stationSlot = -1;
  readonly trainAutopilot: Uint8Array;
  private readonly trainDwell: Int32Array;
  private readonly trainServedRoute: Int32Array;
  private readonly trainAtEnd: Uint8Array;

  constructor(
    track: SimTrack,
    capacity: SimCapacity,
    openEnds: OpenEndRule,
    poser: RunningGearPoser,
    keeper: BlockKeeper | null,
    autopilot: Autopilot | null,
    clearance: TrainClearance | null,
  ) {
    this.track = track;
    this.capacity = capacity;
    this.openEndRule = openEnds;
    this.openEndsDerail = openEnds === "derail";
    this.clearance = clearance;
    this.clearancePoses = new Float64Array(clearance ? capacity.vehicles * VEHICLE_POSE_FLOATS : 0);
    this.poser = poser;
    this.keeper = keeper;
    this.autopilot = autopilot;
    this.edgePlacement = keeper?.blocks.graph.edgePlacement ?? null;
    const placements = keeper?.blocks.graph.placementCount ?? 0;
    this.placementTrain = new Int32Array(placements);
    this.placementTick = new Int32Array(placements).fill(NOBODY);
    this.poseScratch = new Float64Array(capacity.vehicles * POSE_FLOATS_PER_VEHICLE);
    this.switchStates = new Uint8Array(track.switchCount);
    this.trainStops = Array.from({ length: capacity.trains }, () => null);
    this.trainAutopilot = new Uint8Array(capacity.trains);
    this.trainDwell = new Int32Array(capacity.trains);
    this.trainServedRoute = new Int32Array(capacity.trains).fill(NO_EDGE);
    this.trainAtEnd = new Uint8Array(capacity.trains);
    this.trainEdge = new Int32Array(capacity.trains);
    this.trainOffset = new Float64Array(capacity.trains);
    this.trainSpeed = new Float64Array(capacity.trains);
    this.trainThrottle = new Float64Array(capacity.trains);
    this.trainBodyLength = new Float64Array(capacity.trains);
    this.trainSolvedTick = new Int32Array(capacity.trains).fill(NOT_SOLVED);
    this.trainMaxSpeed = new Float64Array(capacity.trains);
    this.trainAcceleration = new Float64Array(capacity.trains);
    this.trainBraking = new Float64Array(capacity.trains);
    this.trainReversed = new Uint8Array(capacity.trains);
    this.trainTurnPending = new Uint8Array(capacity.trains);
    this.trainTurnSpeed = new Float64Array(capacity.trains);
    this.trainDerailSpeed = new Float64Array(capacity.trains);
    this.trainBlockedBy = new Int32Array(capacity.trains);
    this.trainCoupledLength = new Float64Array(capacity.trains);
    this.trainVehicleStart = new Int32Array(capacity.trains);
    this.trainVehicleCount = new Int32Array(capacity.trains);
    this.vehicleAxles = new Float64Array(capacity.vehicles * AXLES_PER_VEHICLE);
    this.vehicleGeometry = new Float64Array(capacity.vehicles * GEOMETRY_FIELDS);
    this.vehicleGeometryAt = new Int32Array(capacity.vehicles);
    this.pathEdges = new Int32Array(capacity.trains * PATH_CAPACITY);
    this.pathTop = new Int32Array(capacity.trains);
    this.pathCount = new Int32Array(capacity.trains);
    let shortest = Number.POSITIVE_INFINITY;
    for (let e = 0; e < track.edgeCount; e++) {
      shortest = Math.min(shortest, track.edgeLength[e] ?? 0);
    }
    this.maxTrainLength = shortest * (PATH_CAPACITY - PATH_MARGIN_EDGES);
  }

  get tick(): number {
    return this.tickCount;
  }

  get openEnds(): OpenEndRule {
    return this.openEndRule;
  }

  setOpenEnds(rule: OpenEndRule): void {
    this.openEndRule = rule;
    this.openEndsDerail = rule === "derail";
  }

  endAhead(train: number): boolean {
    const keeper = this.keeper;
    if (!keeper || this.derailed(train)) return false;
    return keeper.heldBy[train] === NO_TRAIN && keeper.heldEndIsOpen(train, this.switchStates);
  }

  get trains(): number {
    return this.trainCount;
  }

  get vehicles(): number {
    return this.vehicleCount;
  }

  addTrain(spec: TrainSpec, placement: TrainPlacement): number {
    const train = this.trainCount;
    if (train >= this.capacity.trains) throw new Error(`the simulation holds ${train} trains`);
    if (this.vehicleCount + spec.vehicles.length > this.capacity.vehicles) {
      throw new Error(`the simulation holds ${this.capacity.vehicles} vehicles`);
    }
    if (spec.vehicles.length === 0) throw new Error("a train needs at least one vehicle");
    if (
      !(spec.maxSpeedLduPerS > 0) ||
      !(spec.accelerationLduPerS2 > 0) ||
      !(spec.brakingLduPerS2 > 0)
    ) {
      throw new Error("a train needs a positive top speed, acceleration and braking");
    }
    const { edge, offsetLdu } = placement;
    const edgeLength = this.track.edgeLength[edge];
    if (edgeLength === undefined || offsetLdu < 0 || offsetLdu > edgeLength) {
      throw new Error(`train position (${edge}, ${offsetLdu}) is not on the track`);
    }
    let length = 0;
    const firstVehicle = this.vehicleCount;
    for (const vehicle of spec.vehicles) {
      const problem = runningGearSpanProblem(vehicle);
      if (problem) throw new Error(`a vehicle's running gear cannot run: ${problem}`);
      writeAxles(vehicle, length, this.vehicleAxles, this.vehicleCount * AXLES_PER_VEHICLE);
      const at = this.vehicleCount * GEOMETRY_FIELDS;
      this.vehicleGeometryAt[this.vehicleCount] = at;
      if (vehicle.geometry) {
        assertGeometryMatchesSpec(vehicle);
        packGeometry(vehicle.geometry, this.vehicleGeometry, at);
      } else {
        packSpecOnlyGeometry(
          vehicle.lengthLdu,
          vehicle.frontBogieLdu,
          vehicle.rearBogieLdu,
          this.vehicleGeometry,
          at,
        );
      }
      this.vehicleCount++;
      length += vehicle.lengthLdu;
    }
    if (length > this.maxTrainLength) {
      throw new Error(`a ${length} LDU train is longer than this track's path buffer allows`);
    }
    this.trainEdge[train] = edge;
    this.trainOffset[train] = offsetLdu;
    this.trainSpeed[train] = 0;
    this.trainThrottle[train] = 0;
    this.trainSolvedTick[train] = NOT_SOLVED;
    this.trainMaxSpeed[train] = spec.maxSpeedLduPerS;
    this.trainAcceleration[train] = spec.accelerationLduPerS2;
    this.trainBraking[train] = spec.brakingLduPerS2;
    this.trainReversed[train] = 0;
    this.trainTurnPending[train] = 0;
    this.trainTurnSpeed[train] = 0;
    this.trainDerailSpeed[train] = 0;
    this.trainCoupledLength[train] = length;
    this.trainVehicleStart[train] = firstVehicle;
    this.trainVehicleCount[train] = spec.vehicles.length;
    if (!this.fillPathBehind(train, edge, offsetLdu, length)) {
      this.vehicleCount = firstVehicle;
      throw new Error(`a ${length} LDU train does not fit behind (${edge}, ${offsetLdu})`);
    }
    this.keeper?.place(train, this, this.switchStates);
    this.trainCount++;
    return train;
  }

  setStation(
    id: number,
    edge: number,
    offsetLdu: number,
    dwellTicks: number,
    on: boolean,
  ): boolean {
    const slot = this.stationSlotOf(id);
    if (!on) {
      if (slot < 0) return false;
      const last = this.stationCount - 1;
      this.stationIds[slot] = this.stationIds[last] ?? 0;
      this.stationEdges[slot] = this.stationEdges[last] ?? NO_EDGE;
      this.stationOffsets[slot] = this.stationOffsets[last] ?? 0;
      this.stationDwells[slot] = this.stationDwells[last] ?? 0;
      this.stationCount = last;
      return true;
    }
    if (edge < 0 || edge >= this.track.edgeCount || dwellTicks < 1) return false;
    const at = slot < 0 ? this.addStationSlot() : slot;
    const length = this.track.edgeLength[edge] ?? 0;
    this.stationIds[at] = id;
    this.stationEdges[at] = edge;
    this.stationOffsets[at] = Math.min(Math.max(offsetLdu, 0), length);
    this.stationDwells[at] = dwellTicks;
    return true;
  }

  setTrainStops(train: number, stops: ReadonlyArray<number> | null): boolean {
    this.assertTrain(train);
    this.trainStops[train] = stops === null ? null : Int32Array.from(stops);
    return true;
  }

  private stationSlotOf(id: number): number {
    for (let slot = 0; slot < this.stationCount; slot++) {
      if (this.stationIds[slot] === id) return slot;
    }
    return -1;
  }

  private addStationSlot(): number {
    if (this.stationCount === this.stationIds.length) {
      const size = Math.max(4, this.stationCount * 2);
      const ids = new Int32Array(size);
      const edges = new Int32Array(size);
      const offsets = new Float64Array(size);
      const dwells = new Int32Array(size);
      ids.set(this.stationIds);
      edges.set(this.stationEdges);
      offsets.set(this.stationOffsets);
      dwells.set(this.stationDwells);
      this.stationIds = ids;
      this.stationEdges = edges;
      this.stationOffsets = offsets;
      this.stationDwells = dwells;
    }
    return this.stationCount++;
  }

  private serves(train: number, slot: number): boolean {
    const stops = this.trainStops[train] ?? null;
    if (stops === null) return true;
    const id = this.stationIds[slot] ?? -1;
    for (let i = 0; i < stops.length; i++) if (stops[i] === id) return true;
    return false;
  }

  setAutopilot(train: number, on: boolean): boolean {
    this.assertTrain(train);
    if (!on) {
      this.trainAutopilot[train] = AUTOPILOT_OFF;
      return true;
    }
    if (this.derailed(train)) return false;
    this.keeper?.drive(train);
    this.trainTurnPending[train] = 0;
    const ahead = this.stationAhead(train);
    this.trainServedRoute[train] =
      ahead <= STATION_ARRIVED_LDU ? (this.stationIds[this.stationSlot] ?? NO_EDGE) : NO_EDGE;
    this.trainAutopilot[train] = AUTOPILOT_RUNNING;
    this.trainDwell[train] = 0;
    this.applyThrottle(train, (this.trainMaxSpeed[train] ?? 0) * STATION_CRUISE_SHARE);
    return true;
  }

  private stationAhead(train: number): number {
    let edge = this.trainEdge[train] ?? 0;
    let offset = this.trainOffset[train] ?? 0;
    let travelled = 0;
    const served = this.trainServedRoute[train] ?? NO_EDGE;
    this.stationSlot = -1;
    for (let i = 0; i < PATH_CAPACITY; i++) {
      let nearest = Number.POSITIVE_INFINITY;
      for (let slot = 0; slot < this.stationCount; slot++) {
        if (this.stationEdges[slot] !== edge || this.stationIds[slot] === served) continue;
        const stop = this.stationOffsets[slot] ?? 0;
        if (stop < offset || stop >= nearest || !this.serves(train, slot)) continue;
        nearest = stop;
        this.stationSlot = slot;
      }
      if (this.stationSlot >= 0) return travelled + nearest - offset;
      travelled += (this.track.edgeLength[edge] ?? 0) - offset;
      const next = this.successor(edge);
      if (next === NO_EDGE) return Number.POSITIVE_INFINITY;
      edge = next;
      offset = 0;
    }
    return Number.POSITIVE_INFINITY;
  }

  private runAutopilot(train: number): void {
    const state = this.trainAutopilot[train] ?? AUTOPILOT_OFF;
    if (state === AUTOPILOT_OFF || this.derailed(train)) return;
    const served = this.trainServedRoute[train] ?? NO_EDGE;
    if (served !== NO_EDGE) {
      const slot = this.stationSlotOf(served);
      const edge = this.trainEdge[train] ?? 0;
      const stop = this.stationOffsets[slot] ?? 0;
      if (
        slot < 0 ||
        this.stationEdges[slot] !== edge ||
        (this.trainOffset[train] ?? 0) > stop + STATION_ARRIVED_LDU
      ) {
        this.trainServedRoute[train] = NO_EDGE;
      }
    }
    if (state === AUTOPILOT_DWELLING || state === AUTOPILOT_TURNING) {
      this.trainThrottle[train] = 0;
      const left = (this.trainDwell[train] ?? 0) - 1;
      this.trainDwell[train] = left;
      if (left > 0) return;
      if (this.trainAtEnd[train] === 1) {
        this.trainAtEnd[train] = 0;
        this.reverse(train);
      }
      this.trainAutopilot[train] = AUTOPILOT_RUNNING;
      this.applyThrottle(train, (this.trainMaxSpeed[train] ?? 0) * STATION_CRUISE_SHARE);
      return;
    }
    if ((this.trainSpeed[train] ?? 0) > 0) return;
    const ahead = this.stationAhead(train);
    if (ahead <= STATION_ARRIVED_LDU) {
      const slot = this.stationSlot;
      this.trainServedRoute[train] = this.stationIds[slot] ?? NO_EDGE;
      this.trainAutopilot[train] = AUTOPILOT_DWELLING;
      this.trainDwell[train] = this.stationDwells[slot] ?? STATION_DWELL_TICKS;
      this.trainThrottle[train] = 0;
      return;
    }
    if (this.endAhead(train)) {
      this.trainAtEnd[train] = 1;
      this.trainAutopilot[train] = AUTOPILOT_TURNING;
      this.trainDwell[train] = STATION_DWELL_TICKS;
      this.trainThrottle[train] = 0;
    }
  }

  setThrottle(train: number, speedLduPerS: number): void {
    this.assertTrain(train);
    this.trainAutopilot[train] = AUTOPILOT_OFF;
    this.keeper?.drive(train);
    this.trainTurnPending[train] = 0;
    this.applyThrottle(train, speedLduPerS);
  }

  drive(train: number, signedSpeedLduPerS: number): boolean {
    this.assertTrain(train);
    if (this.derailed(train)) return false;
    this.trainAutopilot[train] = AUTOPILOT_OFF;
    this.keeper?.drive(train);
    const wanted = signedSpeedLduPerS < 0 ? DIRECTION_BACKWARD : DIRECTION_FORWARD;
    const facing = this.trainReversed[train] === 1 ? DIRECTION_BACKWARD : DIRECTION_FORWARD;
    const speed = Math.abs(signedSpeedLduPerS);
    if (wanted === facing || speed === 0) {
      this.trainTurnPending[train] = 0;
      this.applyThrottle(train, speed);
      return true;
    }
    this.trainTurnPending[train] = 1;
    this.trainTurnSpeed[train] = speed;
    this.trainThrottle[train] = 0;
    return true;
  }

  facing(train: number): number {
    return this.trainReversed[train] === 1 ? DIRECTION_BACKWARD : DIRECTION_FORWARD;
  }

  direction(train: number): number {
    const facingBackward = this.trainReversed[train] === 1;
    const turning = this.trainTurnPending[train] === 1;
    return facingBackward !== turning ? DIRECTION_BACKWARD : DIRECTION_FORWARD;
  }

  derailed(train: number): boolean {
    return (this.trainDerailSpeed[train] ?? 0) > 0;
  }

  overrunLdu(train: number): number {
    const edge = this.trainEdge[train] ?? 0;
    return Math.max((this.trainOffset[train] ?? 0) - (this.track.edgeLength[edge] ?? 0), 0);
  }

  private axleBehindHead(train: number, vehicle: number, axle: number): number {
    const at = this.vehicleAxles[vehicle * AXLES_PER_VEHICLE + axle] ?? 0;
    return this.trainReversed[train] === 1 ? (this.trainCoupledLength[train] ?? 0) - at : at;
  }

  private leadingAxleLdu(train: number): number {
    const first = this.trainVehicleStart[train] ?? 0;
    if (this.trainReversed[train] !== 1) return this.axleBehindHead(train, first, FRONT_LEAD_AXLE);
    const last = first + (this.trainVehicleCount[train] ?? 1) - 1;
    return this.axleBehindHead(train, last, REAR_TRAIL_AXLE);
  }

  private bogiesOffTrack(vehicle: number, train: number): number {
    const overrun = this.overrunLdu(train);
    if (overrun === 0) return 0;
    const reversed = this.trainReversed[train] === 1;
    const front = this.axleBehindHead(
      train,
      vehicle,
      reversed ? FRONT_TRAIL_AXLE : FRONT_LEAD_AXLE,
    );
    const rear = this.axleBehindHead(train, vehicle, reversed ? REAR_TRAIL_AXLE : REAR_LEAD_AXLE);
    return (front <= overrun ? 1 : 0) + (rear <= overrun ? 1 : 0);
  }

  writeBogiesOffTrack(out: Float64Array, start: number): void {
    for (let t = 0; t < this.trainCount; t++) {
      const first = this.trainVehicleStart[t] ?? 0;
      const end = first + (this.trainVehicleCount[t] ?? 0);
      for (let v = first; v < end; v++) out[start + v] = this.bogiesOffTrack(v, t);
    }
  }

  rerail(train: number): boolean {
    this.assertTrain(train);
    if (!this.derailed(train)) return false;
    const edge = this.trainEdge[train] ?? 0;
    this.trainOffset[train] = Math.min(
      this.trainOffset[train] ?? 0,
      this.track.edgeLength[edge] ?? 0,
    );
    this.trainSpeed[train] = 0;
    this.trainThrottle[train] = 0;
    this.trainTurnPending[train] = 0;
    this.trainDerailSpeed[train] = 0;
    this.trainSolvedTick[train] = NOT_SOLVED;
    return true;
  }

  goTo(train: number, placement: number): boolean {
    this.assertTrain(train);
    const keeper = this.keeper;
    if (!keeper) return false;
    const map = keeper.blocks;
    const block = map.placementBlock[placement] ?? NO_BLOCK;
    if (block === NO_BLOCK || map.blockIsJunction[block] === 1) return false;
    keeper.goTo(train, block);
    this.trainTurnPending[train] = 0;
    this.driveAtTopSpeed(train);
    return true;
  }

  driveAtTopSpeed(train: number): void {
    this.trainThrottle[train] = this.trainMaxSpeed[train] ?? 0;
  }

  solveBody(train: number): void {
    if (this.trainSolvedTick[train] !== this.tickCount) this.poseTrain(train, null, 0, null, 0);
  }

  private applyThrottle(train: number, speedLduPerS: number): void {
    const max = this.trainMaxSpeed[train] ?? 0;
    this.trainThrottle[train] = Math.min(Math.max(speedLduPerS, 0), max);
  }

  setSwitch(switchIndex: number, state: number): boolean {
    if (switchIndex < 0 || switchIndex >= this.switchStates.length) {
      throw new Error(`switch ${switchIndex} is not on this track`);
    }
    if (this.keeper && !this.keeper.canThrow(switchIndex)) return false;
    this.switchStates[switchIndex] = state;
    return true;
  }

  reverse(train: number): boolean {
    this.assertTrain(train);
    if ((this.trainSpeed[train] ?? 0) !== 0 || this.derailed(train)) return false;
    this.poseTrain(train, null, 0, null, 0);
    const length = this.trainBodyLength[train] ?? 0;
    const base = train * PATH_CAPACITY;
    const count = this.pathCount[train] ?? 0;
    let slot = this.pathTop[train] ?? 0;
    let remaining = length - (this.trainOffset[train] ?? 0);
    let used = 1;
    while (remaining > 0 && used < count) {
      slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
      remaining -= this.track.edgeLength[this.pathEdges[base + slot] ?? 0] ?? 0;
      used++;
    }
    if (remaining > 0) throw new Error(`train ${train} path buffer does not cover its length`);
    const tailEdge = this.pathEdges[base + slot] ?? 0;
    const tailOffset = -remaining;
    const reversedPath = this.reverseScratch;
    let read = this.pathTop[train] ?? 0;
    for (let i = 0; i < used; i++) {
      reversedPath[i] = this.track.reverseEdge[this.pathEdges[base + read] ?? 0] ?? 0;
      read = (read + PATH_CAPACITY - 1) % PATH_CAPACITY;
    }
    for (let i = 0; i < used; i++) this.pathEdges[base + i] = reversedPath[i] ?? 0;
    this.pathTop[train] = used - 1;
    this.pathCount[train] = used;
    this.trainEdge[train] = this.track.reverseEdge[tailEdge] ?? 0;
    this.trainOffset[train] = (this.track.edgeLength[tailEdge] ?? 0) - tailOffset;
    this.trainReversed[train] = this.trainReversed[train] === 1 ? 0 : 1;
    this.trainSolvedTick[train] = NOT_SOLVED;
    this.keeper?.reseat(train, this, this.switchStates);
    return true;
  }

  step(): void {
    this.autopilot?.update(this);
    const keeper = this.keeper;
    if (keeper) {
      for (let t = 0; t < this.trainCount; t++) {
        if (keeper.routeState(t) === "reversing" && this.trainSpeed[t] === 0) this.reverse(t);
      }
    }
    for (let t = 0; t < this.trainCount; t++) {
      if (this.trainTurnPending[t] === 1) this.completeTurn(t);
      this.runAutopilot(t);
      this.advanceTrain(t);
    }
    this.tickCount++;
    if (this.edgePlacement) this.measureSeparation(this.edgePlacement);
  }

  successor(edge: number): number {
    const start = this.track.successorStart[edge] ?? 0;
    const count = (this.track.successorStart[edge + 1] ?? start) - start;
    if (count === 0) return NO_EDGE;
    if (count === 1) return this.track.successors[start] ?? NO_EDGE;
    const switchIndex = this.track.switchOfEdge[edge] ?? 0;
    const choice = Math.min(this.switchStates[switchIndex] ?? 0, count - 1);
    return this.track.successors[start + choice] ?? NO_EDGE;
  }

  writeVehiclePoses(out: Float64Array): void {
    this.writePoses(out, 0, null, 0);
  }

  writeCoupledVehiclePoses(out: Float64Array, start: number): void {
    this.writePoses(null, 0, out, start);
  }

  writePoses(
    pivots: Float64Array | null,
    pivotStart: number,
    poses: Float64Array | null,
    poseStart: number,
  ): void {
    for (let t = 0; t < this.trainCount; t++) {
      this.poseTrain(t, pivots, pivotStart, poses, poseStart);
    }
  }

  private poseTrain(
    train: number,
    pivots: Float64Array | null,
    pivotStart: number,
    poses: Float64Array | null,
    poseStart: number,
  ): void {
    this.samplingTrain = train;
    this.poser.writeTrain(
      this.pathSampler,
      this.vehicleGeometry,
      this.vehicleGeometryAt,
      this.trainVehicleStart[train] ?? 0,
      this.trainVehicleCount[train] ?? 0,
      this.trainReversed[train] === 1,
      pivots,
      pivotStart,
      poses,
      poseStart,
      this.trainBodyLength,
      train,
      null,
      0,
    );
    this.trainSolvedTick[train] = this.tickCount;
  }

  stateHash(): number {
    let hash = 0x811c9dc5;
    hash = this.mixWord(hash, this.tickCount);
    for (let t = 0; t < this.trainCount; t++) {
      hash = this.mixWord(hash, this.trainEdge[t] ?? 0);
      hash = this.mixFloat(hash, this.trainOffset[t] ?? 0);
      hash = this.mixFloat(hash, this.trainSpeed[t] ?? 0);
      hash = this.mixFloat(hash, this.trainThrottle[t] ?? 0);
      hash = this.mixWord(hash, this.trainReversed[t] ?? 0);
      hash = this.mixWord(hash, this.trainTurnPending[t] ?? 0);
      hash = this.mixFloat(hash, this.trainTurnSpeed[t] ?? 0);
      hash = this.mixFloat(hash, this.trainDerailSpeed[t] ?? 0);
      const count = this.pathCount[t] ?? 0;
      let slot = this.pathTop[t] ?? 0;
      hash = this.mixWord(hash, count);
      for (let i = 0; i < count; i++) {
        hash = this.mixWord(hash, this.pathEdges[t * PATH_CAPACITY + slot] ?? 0);
        slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
      }
    }
    for (let s = 0; s < this.switchStates.length; s++) {
      hash = this.mixWord(hash, this.switchStates[s] ?? 0);
    }
    return hash >>> 0;
  }

  private mixWord(hash: number, word: number): number {
    return Math.imul(hash ^ (word >>> 0), 0x01000193) >>> 0;
  }

  private mixFloat(hash: number, value: number): number {
    this.hashScratch[0] = value;
    return this.mixWord(this.mixWord(hash, this.hashWords[0] ?? 0), this.hashWords[1] ?? 0);
  }

  private assertTrain(train: number): void {
    if (!Number.isInteger(train) || train < 0 || train >= this.trainCount) {
      throw new Error(`train ${train} is not in the simulation`);
    }
  }

  private fillPathBehind(train: number, edge: number, offset: number, length: number): boolean {
    const behind = new Int32Array(PATH_CAPACITY);
    let used = 0;
    let current = this.track.reverseEdge[edge] ?? 0;
    let remaining = length - offset;
    behind[used++] = current;
    while (remaining > 0) {
      const next = this.successor(current);
      if (next === NO_EDGE || used >= PATH_CAPACITY) return false;
      current = next;
      behind[used++] = current;
      remaining -= this.track.edgeLength[current] ?? 0;
    }
    const base = train * PATH_CAPACITY;
    for (let i = 0; i < used; i++) {
      this.pathEdges[base + i] = this.track.reverseEdge[behind[used - 1 - i] ?? 0] ?? 0;
    }
    this.pathTop[train] = used - 1;
    this.pathCount[train] = used;
    return true;
  }

  private pushPath(train: number, edge: number): void {
    const top = ((this.pathTop[train] ?? 0) + 1) % PATH_CAPACITY;
    this.pathEdges[train * PATH_CAPACITY + top] = edge;
    this.pathTop[train] = top;
    this.pathCount[train] = Math.min((this.pathCount[train] ?? 0) + 1, PATH_CAPACITY);
  }

  private clearDistanceAhead(train: number, limit: number): number {
    let edge = this.trainEdge[train] ?? 0;
    let clear = (this.track.edgeLength[edge] ?? 0) - (this.trainOffset[train] ?? 0);
    while (clear < limit) {
      const next = this.successor(edge);
      if (next === NO_EDGE) return clear;
      edge = next;
      clear += this.track.edgeLength[edge] ?? 0;
    }
    return clear;
  }

  private completeTurn(train: number): void {
    if ((this.trainSpeed[train] ?? 0) !== 0) return;
    if (!this.reverse(train)) return;
    this.trainTurnPending[train] = 0;
    this.applyThrottle(train, this.trainTurnSpeed[train] ?? 0);
  }

  private skid(train: number): void {
    const speed = Math.max(
      (this.trainSpeed[train] ?? 0) - (this.trainBraking[train] ?? 0) * SIM_TICK_SECONDS,
      0,
    );
    this.trainSpeed[train] = speed;
    this.trainOffset[train] = (this.trainOffset[train] ?? 0) + speed * SIM_TICK_SECONDS;
  }

  private freeClearAhead(train: number, speed: number, braking: number): number {
    if (this.openEndsDerail) return Number.POSITIVE_INFINITY;
    return this.clearDistanceAhead(
      train,
      (speed * speed) / (2 * braking) + speed * SIM_TICK_SECONDS,
    );
  }

  private runsOffHeldEnd(train: number, keeper: BlockKeeper): boolean {
    return (
      this.openEndsDerail &&
      keeper.routeState(train) === "manual" &&
      keeper.heldEndIsOpen(train, this.switchStates)
    );
  }

  private advanceTrain(train: number): void {
    const clearance = this.clearance;
    if (!clearance || (this.trainDerailSpeed[train] ?? 0) > 0) {
      this.moveTrain(train);
      return;
    }
    const edge = this.trainEdge[train] ?? 0;
    const offset = this.trainOffset[train] ?? 0;
    const top = this.pathTop[train] ?? 0;
    const count = this.pathCount[train] ?? 0;
    const base = train * PATH_CAPACITY;
    for (let i = 0; i < PATH_CAPACITY; i++) this.heldPath[i] = this.pathEdges[base + i] ?? 0;
    this.moveTrain(train);
    if (this.trainEdge[train] === edge && this.trainOffset[train] === offset) return;
    if ((this.trainDerailSpeed[train] ?? 0) > 0) return;
    this.poseTrain(train, null, 0, this.clearancePoses, 0);
    const owner = clearance.firstOwnerMet(
      this.clearancePoses,
      this.trainVehicleStart[train] ?? 0,
      this.trainVehicleCount[train] ?? 0,
    );
    if (owner === NO_OWNER) {
      this.trainBlockedBy[train] = NOT_BLOCKED;
      return;
    }
    this.trainEdge[train] = edge;
    this.trainOffset[train] = offset;
    for (let i = 0; i < PATH_CAPACITY; i++) this.pathEdges[base + i] = this.heldPath[i] ?? 0;
    this.pathTop[train] = top;
    this.pathCount[train] = count;
    this.trainSpeed[train] = 0;
    this.trainThrottle[train] = 0;
    this.trainTurnPending[train] = 0;
    this.trainSolvedTick[train] = NOT_SOLVED;
    this.trainBlockedBy[train] = owner + 1;
  }

  private moveTrain(train: number): void {
    if ((this.trainDerailSpeed[train] ?? 0) > 0) {
      this.skid(train);
      return;
    }
    const braking = this.trainBraking[train] ?? 0;
    const acceleration = this.trainAcceleration[train] ?? 0;
    let speed = this.trainSpeed[train] ?? 0;
    const keeper = this.keeper;
    let clear: number;
    if (keeper) {
      keeper.updateClearAhead(train, this, this.switchStates);
      clear = this.runsOffHeldEnd(train, keeper)
        ? Number.POSITIVE_INFINITY
        : (keeper.clearAheadLdu[train] ?? 0);
    } else clear = this.freeClearAhead(train, speed, braking);
    if ((this.trainAutopilot[train] ?? AUTOPILOT_OFF) !== AUTOPILOT_OFF) {
      clear = Math.min(clear, this.stationAhead(train));
    }
    const stopCap = Math.sqrt(2 * braking * clear);
    const target = Math.min(this.trainThrottle[train] ?? 0, stopCap);
    if (speed < target) speed = Math.min(target, speed + acceleration * SIM_TICK_SECONDS);
    else speed = Math.max(target, speed - braking * SIM_TICK_SECONDS);
    let edge = this.trainEdge[train] ?? 0;
    const travel = speed * SIM_TICK_SECONDS;
    const capped =
      keeper !== null || (this.trainAutopilot[train] ?? AUTOPILOT_OFF) !== AUTOPILOT_OFF;
    let offset = (this.trainOffset[train] ?? 0) + (capped && travel > clear ? clear : travel);
    let length = this.track.edgeLength[edge] ?? 0;
    while (offset > length) {
      const next = keeper
        ? keeper.heldSuccessor(train, edge, this.switchStates)
        : this.successor(edge);
      if (next === NO_EDGE) {
        if (this.openEndsDerail && this.successor(edge) === NO_EDGE) {
          if (offset - length >= this.leadingAxleLdu(train)) {
            this.trainDerailSpeed[train] = speed;
            this.trainThrottle[train] = 0;
            this.trainTurnPending[train] = 0;
          }
          break;
        }
        offset = length;
        speed = 0;
        break;
      }
      offset -= length;
      edge = next;
      length = this.track.edgeLength[edge] ?? 0;
      this.pushPath(train, edge);
    }
    this.trainEdge[train] = edge;
    this.trainOffset[train] = offset;
    this.trainSpeed[train] = speed;
  }

  private pointBehind(train: number, io: Float64Array, at: number): void {
    trackPoint(this.track, this.edgeBehind(train, io, at), io, at);
  }

  private liftBehind(train: number, io: Float64Array, at: number): void {
    trackLift(this.track, this.edgeBehind(train, io, at), io, at);
  }

  private edgeBehind(train: number, io: Float64Array, at: number): number {
    const base = train * PATH_CAPACITY;
    const count = this.pathCount[train] ?? 0;
    let slot = this.pathTop[train] ?? 0;
    let edge = this.pathEdges[base + slot] ?? 0;
    let offset = (this.trainOffset[train] ?? 0) - (io[at] ?? 0);
    let used = 1;
    while (offset < 0 && used < count) {
      slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
      edge = this.pathEdges[base + slot] ?? 0;
      offset += this.track.edgeLength[edge] ?? 0;
      used++;
    }
    io[at] = Math.max(offset, 0);
    return edge;
  }

  private measureSeparation(edgePlacement: Int32Array): void {
    const tick = this.tickCount;
    this.writeVehiclePoses(this.poseScratch);
    let shared = false;
    for (let t = 0; t < this.trainCount; t++) {
      const base = t * PATH_CAPACITY;
      const count = this.pathCount[t] ?? 0;
      const length = this.trainBodyLength[t] ?? 0;
      let slot = this.pathTop[t] ?? 0;
      let covered = this.trainOffset[t] ?? 0;
      let used = 1;
      shared =
        this.markPiece(edgePlacement[this.pathEdges[base + slot] ?? 0] ?? 0, t, tick) || shared;
      while (covered < length && used < count) {
        slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
        const edge = this.pathEdges[base + slot] ?? 0;
        shared = this.markPiece(edgePlacement[edge] ?? 0, t, tick) || shared;
        covered += this.track.edgeLength[edge] ?? 0;
        used++;
      }
    }
    const counters = this.separationCounters;
    if (shared) counters[0] = (counters[0] ?? 0) + 1;
    let nearestSquared = Number.POSITIVE_INFINITY;
    const poses = this.poseScratch;
    for (let t = 0; t < this.trainCount; t++) {
      const firstA = this.trainVehicleStart[t] ?? 0;
      const endA = firstA + (this.trainVehicleCount[t] ?? 0);
      for (let u = t + 1; u < this.trainCount; u++) {
        const firstB = this.trainVehicleStart[u] ?? 0;
        const endB = firstB + (this.trainVehicleCount[u] ?? 0);
        for (let a = firstA * 2; a < endA * 2; a++) {
          const ax = poses[a * 2] ?? 0;
          const az = poses[a * 2 + 1] ?? 0;
          for (let b = firstB * 2; b < endB * 2; b++) {
            const dx = (poses[b * 2] ?? 0) - ax;
            const dz = (poses[b * 2 + 1] ?? 0) - az;
            const squared = dx * dx + dz * dz;
            if (squared < nearestSquared) nearestSquared = squared;
          }
        }
      }
    }
    const nearest = Math.sqrt(nearestSquared);
    if (nearest < (counters[1] ?? Number.POSITIVE_INFINITY)) counters[1] = nearest;
    counters[2] = (counters[2] ?? 0) + 1;
  }

  private markPiece(placement: number, train: number, tick: number): boolean {
    if (this.placementTick[placement] === tick && this.placementTrain[placement] !== train) {
      return true;
    }
    this.placementTick[placement] = tick;
    this.placementTrain[placement] = train;
    return false;
  }
}

const GEOMETRY_TOLERANCE_LDU = 1e-6;

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= GEOMETRY_TOLERANCE_LDU;
}

function assertGeometryMatchesSpec(vehicle: VehicleSpec): void {
  const geometry = vehicle.geometry;
  if (!geometry) return;
  const front = geometry.frontCoupler.xLdu;
  if (
    !close(front - geometry.rearCoupler.xLdu, vehicle.lengthLdu) ||
    !close(front - geometry.front.pivotXLdu, vehicle.frontBogieLdu) ||
    !close(front - geometry.rear.pivotXLdu, vehicle.rearBogieLdu)
  ) {
    throw new Error("a vehicle's geometry disagrees with its length and bogie distances");
  }
}

function writeAxles(vehicle: VehicleSpec, ahead: number, out: Float64Array, at: number): void {
  const geometry = vehicle.geometry;
  if (!geometry) {
    out[at + FRONT_LEAD_AXLE] = ahead + vehicle.frontBogieLdu;
    out[at + FRONT_TRAIL_AXLE] = ahead + vehicle.frontBogieLdu;
    out[at + REAR_LEAD_AXLE] = ahead + vehicle.rearBogieLdu;
    out[at + REAR_TRAIL_AXLE] = ahead + vehicle.rearBogieLdu;
    return;
  }
  const front = ahead + geometry.frontCoupler.xLdu;
  out[at + FRONT_LEAD_AXLE] = front - geometry.front.leadAxleXLdu;
  out[at + FRONT_TRAIL_AXLE] = front - geometry.front.trailAxleXLdu;
  out[at + REAR_LEAD_AXLE] = front - geometry.rear.leadAxleXLdu;
  out[at + REAR_TRAIL_AXLE] = front - geometry.rear.trailAxleXLdu;
}
