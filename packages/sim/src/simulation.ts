import {
  GEOMETRY_FIELDS,
  NO_EDGE,
  ROUTE_MOTION_HOLD,
  ROUTE_MOTION_LOST,
  ROUTE_MOTION_RUN,
  ROUTE_MOTION_TURN,
  packGeometry,
  packSpecOnlyGeometry,
  runningGearSpanProblem,
  VEHICLE_POSE_FLOATS,
  type SimTrack,
  type VehicleGeometry,
} from "@brr/domain";
import type { Autopilot } from "./blocks/autopilot.ts";
import { grownArray, NO_TRAIN, type BlockKeeper } from "./blocks/block-keeper.ts";
import { NO_BLOCK } from "./blocks/block-map.ts";
import { ENGINE_PATH_SHORT, SimEngine, type SimTrainMirrors } from "./sim-engine.ts";
import { MANUAL_ROUTE, type TrainRoutes } from "./routing/train-routes.ts";
import { obstacleWords, type SimObstacles } from "./train-clearance.ts";

const ROUTE_SPEED_SHARE = 1 / 2;

export const SIM_TICK_HZ = 60;
export const SIM_TICK_SECONDS = 1 / SIM_TICK_HZ;
const STATION_SEARCH_EDGES = 64;
const STATION_DWELL_TICKS = 3 * SIM_TICK_HZ;
const STATION_CRUISE_SHARE = 0.5;
const STATION_ARRIVED_LDU = 1;
export const AUTOPILOT_OFF = 0;
export const AUTOPILOT_RUNNING = 1;
export const AUTOPILOT_DWELLING = 2;
export const AUTOPILOT_TURNING = 3;
export const POSE_FLOATS_PER_VEHICLE = 4;
const AXLES_PER_VEHICLE = 4;
const FRONT_LEAD_AXLE = 0;
const FRONT_TRAIL_AXLE = 1;
const REAR_LEAD_AXLE = 2;
const REAR_TRAIL_AXLE = 3;

export type VehicleEnd = "none" | "coupler" | "sharedBogie";

export interface VehicleSpec {
  readonly lengthLdu: number;
  readonly frontBogieLdu: number;
  readonly rearBogieLdu: number;
  readonly geometry?: VehicleGeometry;
  readonly ends?: readonly [VehicleEnd, VehicleEnd];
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
const NO_CHAIN = new Int32Array(0);
const DIRECTION_FORWARD = 1;
const DIRECTION_BACKWARD = -1;

export class Simulation {
  private tickCount = 0;
  private trainCount = 0;
  private vehicleCount = 0;
  readonly switchStates: Uint8Array;
  trainEdge: Int32Array;
  trainOffset: Float64Array;
  trainSpeed: Float64Array;
  trainThrottle: Float64Array;
  trainBodyLength: Float64Array;
  trainBraking: Float64Array;
  trainDerailSpeed: Float64Array;
  trainBlockedBy: Int32Array;
  readonly track: SimTrack;
  readonly capacity: SimCapacity;
  readonly keeper: BlockKeeper | null;
  routes: TrainRoutes | null = null;
  private readonly autopilot: Autopilot | null;
  readonly separationCounters = Float64Array.of(0, Number.POSITIVE_INFINITY, 0);
  private openEndRule: OpenEndRule;
  private readonly engine: SimEngine;
  private readonly mirrors: SimTrainMirrors;
  private readonly vehicleEnds: VehicleEnd[] = [];
  private readonly inactive = new Set<number>();
  private stationIds = new Int32Array(0);
  private stationEdges = new Int32Array(0);
  private stationOffsets = new Float64Array(0);
  private stationDwells = new Int32Array(0);
  private stationCount = 0;
  private readonly trainStops: (Int32Array | null)[];
  private stationSlot = -1;
  trainAutopilot: Uint8Array;
  private trainDwell: Int32Array;
  private trainServedRoute: Int32Array;
  private trainAtEnd: Uint8Array;

  constructor(
    track: SimTrack,
    capacity: SimCapacity,
    openEnds: OpenEndRule,
    keeper: BlockKeeper | null,
    autopilot: Autopilot | null,
    obstacles: SimObstacles | null,
  ) {
    this.track = track;
    this.capacity = capacity;
    this.openEndRule = openEnds;
    this.keeper = keeper;
    this.autopilot = autopilot;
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
    this.trainBraking = new Float64Array(capacity.trains);
    this.trainDerailSpeed = new Float64Array(capacity.trains);
    this.trainBlockedBy = new Int32Array(capacity.trains);
    this.mirrors = {
      edge: this.trainEdge,
      offset: this.trainOffset,
      speed: this.trainSpeed,
      throttle: this.trainThrottle,
      body: this.trainBodyLength,
      braking: this.trainBraking,
      derail: this.trainDerailSpeed,
      blocked: this.trainBlockedBy,
    };
    this.engine = new SimEngine(track, capacity.trains, capacity.vehicles, openEnds === "derail");
    const graph = keeper?.blocks.graph;
    if (graph) this.engine.placements(graph.edgePlacement, graph.placementCount);
    if (obstacles) this.engine.obstacles(obstacleWords(obstacles));
  }

  get tick(): number {
    return this.tickCount;
  }

  get openEnds(): OpenEndRule {
    return this.openEndRule;
  }

  setTrackside(models: Float64Array): Float64Array | null {
    return this.engine.trackside(models);
  }

  writeTrainLimits(out: Float64Array, start: number): void {
    this.engine.copyTrainLimits(out, start);
  }

  setOpenEnds(rule: OpenEndRule): void {
    this.openEndRule = rule;
    this.engine.setOpenEnds(rule === "derail");
  }

  endAhead(train: number): boolean {
    const keeper = this.keeper;
    if (!keeper || this.derailed(train)) return false;
    if (this.trainSpeed[train] === 0 && keeper.hasRoomAhead(train)) return false;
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
    const count = spec.vehicles.length;
    const axles = new Float64Array(count * AXLES_PER_VEHICLE);
    const geometry = new Float64Array(count * GEOMETRY_FIELDS);
    let length = 0;
    for (let v = 0; v < count; v++) {
      const vehicle = spec.vehicles[v];
      if (!vehicle) continue;
      const problem = runningGearSpanProblem(vehicle);
      if (problem) throw new Error(`a vehicle's running gear cannot run: ${problem}`);
      writeAxles(vehicle, length, axles, v * AXLES_PER_VEHICLE);
      const at = v * GEOMETRY_FIELDS;
      if (vehicle.geometry) {
        assertGeometryMatchesSpec(vehicle);
        packGeometry(vehicle.geometry, geometry, at);
      } else {
        packSpecOnlyGeometry(
          vehicle.lengthLdu,
          vehicle.frontBogieLdu,
          vehicle.rearBogieLdu,
          geometry,
          at,
        );
      }
      length += vehicle.lengthLdu;
    }
    if (length > this.engine.maxTrainLength()) {
      throw new Error(`a ${length} LDU train is longer than this track's path buffer allows`);
    }
    this.engine.pushSwitches(this.switchStates);
    const added = this.engine.addTrain(
      edge,
      offsetLdu,
      [spec.maxSpeedLduPerS, spec.accelerationLduPerS2, spec.brakingLduPerS2],
      length,
      axles,
      geometry,
      count,
    );
    if (added < 0) {
      throw new Error(`a ${length} LDU train does not fit behind (${edge}, ${offsetLdu})`);
    }
    this.pull();
    this.vehicleCount += count;
    for (const vehicle of spec.vehicles) {
      this.vehicleEnds.push(...(vehicle.ends ?? (["none", "none"] as const)));
    }
    this.keeper?.place(train, this, this.switchStates);
    this.trainCount++;
    return train;
  }

  active(train: number): boolean {
    return train >= 0 && train < this.trainCount && !this.inactive.has(train);
  }

  coupling(
    train: number,
  ): { readonly train: number; readonly ahead: boolean; readonly turned: boolean } | null {
    if (!this.active(train) || !this.vehicleEnds.includes("coupler")) return null;
    this.sendCouplers();
    this.engine.pushSwitches(this.switchStates);
    return this.engine.coupling(train);
  }

  private sendCouplers(): void {
    if (this.couplersSent) return;
    this.engine.couplers(
      Int32Array.from(this.vehicleEnds, (end) => {
        switch (end) {
          case "none":
            return 0;
          case "coupler":
            return 1;
          case "sharedBogie":
            return 2;
          default: {
            const unhandled: never = end;
            throw new Error(`unhandled vehicle end ${String(unhandled)}`);
          }
        }
      }),
    );
    this.couplersSent = true;
  }

  private couplersSent = false;

  couple(train: number, other: number): boolean {
    this.assertTrain(train);
    this.assertTrain(other);
    if (!this.active(train) || !this.active(other)) return false;
    this.sendCouplers();
    this.engine.pushSwitches(this.switchStates);
    if (!this.engine.couple(train, other)) return false;
    this.inactive.add(other);
    this.regrouped([train, other], other, train);
    return true;
  }

  uncouple(train: number, cut: number, keepRear: boolean): number {
    this.assertTrain(train);
    if (!this.active(train)) return -1;
    this.sendCouplers();
    this.engine.pushSwitches(this.switchStates);
    let slot = 0;
    while (slot < this.trainCount && !this.inactive.has(slot)) slot++;
    const added = this.engine.uncouple(train, cut, keepRear, this.trainCount);
    if (added < 0) return -1;
    if (added !== slot) throw new Error("the simulation split a train into an unexpected slot");
    if (added === this.trainCount) {
      this.growTrains(added + 1);
      this.trainCount++;
    }
    this.inactive.delete(added);
    this.regrouped([train, added], NO_TRAIN, train);
    return added;
  }

  vehicleOrder(): Int32Array {
    return this.engine.vehicleOrder();
  }

  private growTrains(count: number): void {
    if (count <= this.trainEdge.length) return;
    this.trainEdge = grownArray(this.trainEdge, count);
    this.trainOffset = grownArray(this.trainOffset, count);
    this.trainSpeed = grownArray(this.trainSpeed, count);
    this.trainThrottle = grownArray(this.trainThrottle, count);
    this.trainBodyLength = grownArray(this.trainBodyLength, count);
    this.trainBraking = grownArray(this.trainBraking, count);
    this.trainDerailSpeed = grownArray(this.trainDerailSpeed, count);
    this.trainBlockedBy = grownArray(this.trainBlockedBy, count);
    this.trainAutopilot = grownArray(this.trainAutopilot, count);
    this.trainDwell = grownArray(this.trainDwell, count);
    this.trainServedRoute = grownArray(this.trainServedRoute, count, NO_EDGE);
    this.trainAtEnd = grownArray(this.trainAtEnd, count);
    while (this.trainStops.length < count) this.trainStops.push(null);
    Object.assign(this.mirrors, {
      edge: this.trainEdge,
      offset: this.trainOffset,
      speed: this.trainSpeed,
      throttle: this.trainThrottle,
      body: this.trainBodyLength,
      braking: this.trainBraking,
      derail: this.trainDerailSpeed,
      blocked: this.trainBlockedBy,
    });
  }

  regroupings = 0;

  private regrouped(changed: ReadonlyArray<number>, absorbed: number, survivor: number): void {
    this.regroupings++;
    this.pull();
    for (const train of changed) {
      this.releaseRoute(train);
      this.trainAutopilot[train] = AUTOPILOT_OFF;
      this.trainDwell[train] = 0;
      this.trainAtEnd[train] = 0;
      this.trainServedRoute[train] = NO_EDGE;
    }
    this.trainStops[changed[1] ?? survivor] =
      absorbed === NO_TRAIN ? (this.trainStops[survivor] ?? null) : null;
    this.keeper?.regroup(
      changed,
      changed.map((train) => (this.active(train) ? this.engine.trail(train) : [])),
      this,
      absorbed,
      survivor,
    );
    this.routes?.regroup(
      changed,
      changed.map((train) => (this.active(train) ? (this.trainEdge[train] ?? NO_EDGE) : NO_EDGE)),
    );
    this.pull();
  }

  attachRoutes(routes: TrainRoutes): void {
    this.routes = routes;
    this.keeper?.followLines(routes);
  }

  route(train: number, route: number): boolean {
    this.assertTrain(train);
    const routes = this.routes;
    const keeper = this.keeper;
    if (!routes || !keeper || this.derailed(train)) return false;
    if (!routes.assign(train, route, this.trainEdge[train] ?? 0)) return false;
    this.settleRoute(train);
    return true;
  }

  dispatchRoutes(): boolean {
    const routes = this.routes;
    if (!routes || !this.keeper) return false;
    const fronts = this.trainEdge.slice(0, this.trainCount);
    for (let t = 0; t < this.trainCount; t++) {
      if (this.derailed(t) || this.inactive.has(t)) fronts[t] = NO_EDGE;
    }
    routes.dispatch(fronts);
    for (let t = 0; t < this.trainCount; t++) {
      if (!this.inactive.has(t)) this.settleRoute(t);
    }
    return true;
  }

  private settleRoute(train: number): void {
    const keeper = this.keeper;
    if (!keeper || !this.routes) return;
    this.engine.cancelTurn(train);
    if (this.routes.route(train) === MANUAL_ROUTE) {
      keeper.drive(train);
      return;
    }
    this.trainAutopilot[train] = AUTOPILOT_OFF;
    keeper.followLine(train, this);
    this.engine.pushSwitches(this.switchStates);
    this.engine.unblock(train);
    this.pull();
  }

  private runRoute(train: number): void {
    const routes = this.routes;
    if (!routes || routes.route(train) === MANUAL_ROUTE || this.derailed(train)) return;
    if ((this.trainBlockedBy[train] ?? NOT_BLOCKED) !== NOT_BLOCKED) return;
    const front = this.trainEdge[train] ?? 0;
    const motion = routes.motion(
      train,
      front,
      this.trainOffset[train] ?? 0,
      (this.trainSpeed[train] ?? 0) === 0,
    );
    if (motion === ROUTE_MOTION_RUN) {
      this.throttleShare(train, ROUTE_SPEED_SHARE);
    } else if (motion === ROUTE_MOTION_HOLD) {
      this.throttleShare(train, 0);
    } else if (motion === ROUTE_MOTION_LOST) {
      this.throttleShare(train, 0);
      this.releaseRoute(train);
      this.keeper?.drive(train);
    } else if (motion === ROUTE_MOTION_TURN) {
      this.throttleShare(train, 0);
      if (this.reverse(train)) {
        if (routes.turned(train, this.trainEdge[train] ?? 0)) this.keeper?.followLine(train, this);
        else this.keeper?.drive(train);
      }
    }
  }

  private throttleShare(train: number, share: number): void {
    this.engine.pushSwitches(this.switchStates);
    this.engine.throttleShare(train, share);
    this.engine.pullTrain(train, this.switchStates, this.mirrors);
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
    if (this.inactive.has(train)) return false;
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
    this.releaseRoute(train);
    this.keeper?.drive(train);
    this.engine.cancelTurn(train);
    const ahead = this.stationAhead(train);
    this.trainServedRoute[train] =
      ahead <= STATION_ARRIVED_LDU ? (this.stationIds[this.stationSlot] ?? NO_EDGE) : NO_EDGE;
    this.trainAutopilot[train] = AUTOPILOT_RUNNING;
    this.trainAtEnd[train] = 0;
    this.trainDwell[train] = 0;
    this.throttleShare(train, STATION_CRUISE_SHARE);
    return true;
  }

  private autopiloted(train: number): boolean {
    return (this.trainAutopilot[train] ?? AUTOPILOT_OFF) !== AUTOPILOT_OFF;
  }

  private stationAhead(train: number): number {
    let edge = this.trainEdge[train] ?? 0;
    let offset = this.trainOffset[train] ?? 0;
    let travelled = 0;
    const served = this.trainServedRoute[train] ?? NO_EDGE;
    this.stationSlot = -1;
    for (let i = 0; i < STATION_SEARCH_EDGES; i++) {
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

  private holdStill(train: number): void {
    if ((this.trainThrottle[train] ?? 0) !== 0) this.throttleShare(train, 0);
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
      this.holdStill(train);
      const left = (this.trainDwell[train] ?? 0) - 1;
      this.trainDwell[train] = left;
      if (left > 0) return;
      if (this.trainAtEnd[train] === 1) {
        this.trainAtEnd[train] = 0;
        this.reverse(train);
      }
      this.trainAutopilot[train] = AUTOPILOT_RUNNING;
      this.throttleShare(train, STATION_CRUISE_SHARE);
      return;
    }
    if ((this.trainSpeed[train] ?? 0) > 0) return;
    const ahead = this.stationAhead(train);
    if (ahead <= STATION_ARRIVED_LDU) {
      const slot = this.stationSlot;
      this.trainServedRoute[train] = this.stationIds[slot] ?? NO_EDGE;
      this.trainAutopilot[train] = AUTOPILOT_DWELLING;
      this.trainDwell[train] = this.stationDwells[slot] ?? STATION_DWELL_TICKS;
      this.holdStill(train);
      return;
    }
    if (this.endAhead(train)) {
      this.trainAtEnd[train] = 1;
      this.trainAutopilot[train] = AUTOPILOT_TURNING;
      this.trainDwell[train] = STATION_DWELL_TICKS;
      this.holdStill(train);
    }
  }

  setThrottle(train: number, speedLduPerS: number): void {
    this.assertTrain(train);
    this.trainAutopilot[train] = AUTOPILOT_OFF;
    this.releaseRoute(train);
    this.keeper?.drive(train);
    this.engine.pushSwitches(this.switchStates);
    this.engine.throttle(train, speedLduPerS);
    this.pull();
  }

  private releaseRoute(train: number): void {
    const routes = this.routes;
    if (routes && routes.route(train) !== MANUAL_ROUTE) {
      routes.assign(train, MANUAL_ROUTE, this.trainEdge[train] ?? 0);
    }
  }

  drive(train: number, signedSpeedLduPerS: number): boolean {
    this.assertTrain(train);
    if (this.derailed(train)) return false;
    this.trainAutopilot[train] = AUTOPILOT_OFF;
    this.releaseRoute(train);
    this.keeper?.drive(train);
    this.engine.pushSwitches(this.switchStates);
    this.engine.drive(train, signedSpeedLduPerS);
    this.pull();
    return true;
  }

  facing(train: number): number {
    return this.engine.reversed(train) ? DIRECTION_BACKWARD : DIRECTION_FORWARD;
  }

  direction(train: number): number {
    return this.engine.reversed(train) !== this.engine.turnPending(train)
      ? DIRECTION_BACKWARD
      : DIRECTION_FORWARD;
  }

  derailed(train: number): boolean {
    return (this.trainDerailSpeed[train] ?? 0) > 0;
  }

  overrunLdu(train: number): number {
    const edge = this.trainEdge[train] ?? 0;
    return Math.max((this.trainOffset[train] ?? 0) - (this.track.edgeLength[edge] ?? 0), 0);
  }

  writeBogiesOffTrack(out: Float64Array, start: number): void {
    this.posed();
    this.engine.copyBogiesOff(out, start, this.vehicleCount);
  }

  rerail(train: number): boolean {
    this.assertTrain(train);
    if (!this.derailed(train)) return false;
    this.engine.pushSwitches(this.switchStates);
    this.engine.rerail(train);
    this.pull();
    return true;
  }

  goTo(train: number, placement: number): boolean {
    this.assertTrain(train);
    const keeper = this.keeper;
    if (!keeper) return false;
    const map = keeper.blocks;
    const block = map.placementBlock[placement] ?? NO_BLOCK;
    if (block === NO_BLOCK || map.blockIsJunction[block] === 1) return false;
    this.releaseRoute(train);
    keeper.goTo(train, block);
    this.engine.pushSwitches(this.switchStates);
    this.engine.cancelTurn(train);
    this.engine.topSpeed(train);
    this.pull();
    return true;
  }

  driveAtTopSpeed(train: number): void {
    this.engine.pushSwitches(this.switchStates);
    this.engine.topSpeed(train);
    this.pull();
  }

  solveBody(train: number): void {
    this.engine.pushSwitches(this.switchStates);
    this.engine.solveBody(train);
    this.pull();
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
    this.engine.pushSwitches(this.switchStates);
    if (this.engine.reverse(train) === ENGINE_PATH_SHORT) {
      throw new Error(`train ${train} path buffer does not cover its length`);
    }
    this.pull();
    this.keeper?.reseat(train, this, this.switchStates);
    return true;
  }

  step(): void {
    this.autopilot?.update(this);
    const keeper = this.keeper;
    if (keeper) {
      for (let t = 0; t < this.trainCount; t++) {
        if (
          !this.inactive.has(t) &&
          keeper.routeState(t) === "reversing" &&
          this.trainSpeed[t] === 0
        )
          this.reverse(t);
      }
    }
    for (let t = 0; t < this.trainCount; t++) {
      if (this.inactive.has(t)) continue;
      if (this.engine.turnPending(t)) this.completeTurn(t);
      this.runAutopilot(t);
      this.runRoute(t);
      this.advanceTrain(t);
    }
    this.engine.pushSwitches(this.switchStates);
    this.tickCount = this.engine.endTick();
    this.pull();
    this.engine.pullSeparation(this.separationCounters);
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

  writeVehicleEdges(out: Float64Array, start: number): void {
    this.posed();
    this.engine.copyVehicleEdges(out, start, this.vehicleCount);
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
    this.posed();
    if (pivots)
      this.engine.copyPivots(pivots, pivotStart, this.vehicleCount * POSE_FLOATS_PER_VEHICLE);
    if (poses) this.engine.copyPoses(poses, poseStart, this.vehicleCount * VEHICLE_POSE_FLOATS);
  }

  stateHash(): number {
    this.engine.pushSwitches(this.switchStates);
    return this.engine.hash();
  }

  private posed(): void {
    this.engine.pushSwitches(this.switchStates);
    this.engine.writePoses();
    this.pull();
  }

  private pull(): void {
    this.engine.pull(this.switchStates, this.mirrors);
  }

  private assertTrain(train: number): void {
    if (
      !Number.isInteger(train) ||
      train < 0 ||
      train >= this.trainCount ||
      this.inactive.has(train)
    ) {
      throw new Error(`train ${train} is not in the simulation`);
    }
  }

  private completeTurn(train: number): void {
    this.engine.pushSwitches(this.switchStates);
    const turned = this.engine.completeTurn(train);
    if (turned === ENGINE_PATH_SHORT) {
      throw new Error(`train ${train} path buffer does not cover its length`);
    }
    this.pull();
    if (turned === 1) this.keeper?.reseat(train, this, this.switchStates);
  }

  private advanceTrain(train: number): void {
    const keeper = this.keeper;
    let runsOff = false;
    let clear = 0;
    if (keeper) {
      keeper.updateClearAhead(train, this, this.switchStates);
      runsOff =
        this.openEndRule === "derail" &&
        keeper.routeState(train) === "manual" &&
        keeper.heldEndIsOpen(train, this.switchStates);
      clear = keeper.clearAheadLdu[train] ?? 0;
      keeper.heldChain(train, this.trainEdge[train] ?? 0);
    }
    const stopAhead = this.autopiloted(train) ? this.stationAhead(train) : Number.POSITIVE_INFINITY;
    this.engine.pushSwitches(this.switchStates);
    this.engine.advance(
      train,
      keeper !== null,
      runsOff,
      clear,
      stopAhead,
      keeper ? keeper.chain : NO_CHAIN,
      keeper ? keeper.chainLength : 0,
    );
    this.engine.pullTrain(train, this.switchStates, this.mirrors);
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
