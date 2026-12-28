import {
  NO_TRAIN,
  SWITCH_AHEAD,
  SWITCH_BEHIND,
  SWITCH_FREE,
  SWITCH_ON,
} from "./blocks/block-keeper.ts";
import type { BlockTopology } from "./blocks/block-map.ts";
import { MANUAL_ROUTE } from "./routing/train-routes.ts";
import { VEHICLE_POSE_FLOATS, type LayoutKernel, type SimTrack } from "@brr/domain";
import {
  AUTOPILOT_DWELLING,
  AUTOPILOT_OFF,
  AUTOPILOT_RUNNING,
  AUTOPILOT_TURNING,
  POSE_FLOATS_PER_VEHICLE,
  type OpenEndRule,
  type SimCapacity,
  type Simulation,
  type TrainPlacement,
  type TrainSpec,
} from "./simulation.ts";
import type { SimObstacles } from "./train-clearance.ts";

export type SimCommand =
  | { readonly kind: "throttle"; readonly train: number; readonly speedLduPerS: number }
  | { readonly kind: "drive"; readonly train: number; readonly signedSpeedLduPerS: number }
  | { readonly kind: "rerail"; readonly train: number }
  | {
      readonly kind: "uncouple";
      readonly train: number;
      readonly cut: number;
      readonly keepRear: boolean;
    }
  | { readonly kind: "couple"; readonly train: number; readonly other: number }
  | { readonly kind: "switch"; readonly switchIndex: number; readonly state: number }
  | { readonly kind: "reverse"; readonly train: number }
  | { readonly kind: "goTo"; readonly train: number; readonly placement: number }
  | { readonly kind: "openEnds"; readonly rule: OpenEndRule }
  | { readonly kind: "route"; readonly train: number; readonly route: number }
  | { readonly kind: "dispatch" }
  | { readonly kind: "autopilot"; readonly train: number; readonly on: boolean }
  | {
      readonly kind: "station";
      readonly id: number;
      readonly edge: number;
      readonly offsetLdu: number;
      readonly dwellTicks: number;
      readonly on: boolean;
    }
  | { readonly kind: "trackside"; readonly models: Float64Array }
  | {
      readonly kind: "trainStops";
      readonly train: number;
      readonly stops: ReadonlyArray<number> | null;
    };

export interface SimTrainLoad {
  readonly spec: TrainSpec;
  readonly placement: TrainPlacement;
}

interface SimRailway {
  readonly topology: BlockTopology;
  readonly autopilotSeed: number | null;
  readonly kernel?: LayoutKernel;
}

export interface SimScenario {
  readonly track: SimTrack;
  readonly switchStates?: Uint8Array;
  readonly capacity: SimCapacity;
  readonly trains: ReadonlyArray<SimTrainLoad>;
  readonly railway?: SimRailway;
  readonly openEnds?: OpenEndRule;
  readonly obstacles?: SimObstacles | null;
  readonly trackside?: Float64Array;
}

export type SimSessionFactory = (scenario: SimScenario) => SimSession;

const ROUTE_STATE_CODES = {
  manual: 0,
  waiting: 1,
  routed: 2,
  arrived: 3,
  reversing: 4,
  line: 7,
} as const;
export const ROUTE_AUTOPILOT_RUNNING = 5;
export const ROUTE_AUTOPILOT_DWELLING = 6;
export const ROUTE_AUTOPILOT_TURNING = 8;
const NOT_HELD = 0;

export interface SimFrameLayout {
  readonly vehicles: number;
  readonly trains: number;
  readonly switches: number;
  readonly poseStart: number;
  readonly trainEdgeStart: number;
  readonly trainOffsetStart: number;
  readonly trainSpeedStart: number;
  readonly switchStart: number;
  readonly vehiclePoseStart: number;
  readonly vehiclePoseFloats: number;
  readonly trainDirectionStart: number;
  readonly trainFacingStart: number;
  readonly trainDerailSpeedStart: number;
  readonly bogiesOffTrackStart: number;
  readonly trainBlockedStart: number;
  readonly trainHeldStart: number;
  readonly switchHeldStart: number;
  readonly trainEndAheadStart: number;
  readonly trainRouteStart: number;
  readonly switchHoldStart: number;
  readonly trainThrottleStart: number;
  readonly switchHoldOn: number;
  readonly switchHoldAhead: number;
  readonly switchHoldBehind: number;
  readonly vehicleEdgeStart: number;
  readonly routeStateStart: number;
  readonly trainCouplingStart: number;
  readonly trainLimitStart: number;
  readonly floats: number;
}

function simFrameLayout(vehicles: number, trains: number, switches: number): SimFrameLayout {
  const poseStart = 0;
  const trainEdgeStart = poseStart + vehicles * POSE_FLOATS_PER_VEHICLE;
  const trainOffsetStart = trainEdgeStart + trains;
  const trainSpeedStart = trainOffsetStart + trains;
  const switchStart = trainSpeedStart + trains;
  const vehiclePoseStart = switchStart + switches;
  const trainDirectionStart = vehiclePoseStart + vehicles * VEHICLE_POSE_FLOATS;
  const trainFacingStart = trainDirectionStart + trains;
  const trainDerailSpeedStart = trainFacingStart + trains;
  const bogiesOffTrackStart = trainDerailSpeedStart + trains;
  const trainBlockedStart = bogiesOffTrackStart + vehicles;
  const trainHeldStart = trainBlockedStart + trains;
  const switchHeldStart = trainHeldStart + trains;
  const trainEndAheadStart = switchHeldStart + switches;
  const trainRouteStart = trainEndAheadStart + trains;
  const switchHoldStart = trainRouteStart + trains;
  const vehicleEdgeStart = switchHoldStart + switches;
  const routeStateStart = vehicleEdgeStart + vehicles;
  const trainThrottleStart = routeStateStart + trains;
  const trainCouplingStart = trainThrottleStart + trains;
  const trainLimitStart = trainCouplingStart + trains;
  return {
    vehicles,
    trains,
    switches,
    poseStart,
    trainEdgeStart,
    trainOffsetStart,
    trainSpeedStart,
    switchStart,
    vehiclePoseStart,
    vehiclePoseFloats: VEHICLE_POSE_FLOATS,
    trainDirectionStart,
    trainFacingStart,
    trainDerailSpeedStart,
    bogiesOffTrackStart,
    trainBlockedStart,
    trainHeldStart,
    switchHeldStart,
    trainEndAheadStart,
    trainRouteStart,
    switchHoldStart,
    trainThrottleStart,
    switchHoldOn: SWITCH_ON,
    switchHoldAhead: SWITCH_AHEAD,
    switchHoldBehind: SWITCH_BEHIND,
    vehicleEdgeStart,
    routeStateStart,
    trainCouplingStart,
    trainLimitStart,
    floats: trainLimitStart + trains,
  };
}

export class SimSession {
  layout: SimFrameLayout;
  private couplingState = new Float64Array(0);
  private couplingCache = new Int32Array(0);

  constructor(readonly simulation: Simulation) {
    this.layout = simFrameLayout(
      simulation.vehicles,
      simulation.trains,
      simulation.track.switchCount,
    );
  }

  apply(command: SimCommand): boolean {
    const accepted = applyCommand(this.simulation, command);
    if (
      accepted &&
      (command.kind === "uncouple" || command.kind === "couple") &&
      this.simulation.trains !== this.layout.trains
    ) {
      this.layout = simFrameLayout(
        this.simulation.vehicles,
        this.simulation.trains,
        this.simulation.track.switchCount,
      );
    }
    return accepted;
  }

  private updateCouplings(count: number): void {
    const sim = this.simulation;
    let changed = this.couplingCache.length !== count;
    if (changed) {
      this.couplingCache = new Int32Array(count);
      this.couplingState = new Float64Array(count * 4 + 1);
    }
    const state = this.couplingState;
    for (let t = 0; t < count; t++) {
      const at = t * 4;
      const moving = (sim.trainSpeed[t] ?? 0) !== 0;
      const edge = moving ? 0 : (sim.trainEdge[t] ?? 0);
      const offset = moving ? 0 : (sim.trainOffset[t] ?? 0);
      const speed = moving ? 1 : 0;
      const derail = moving ? 0 : (sim.trainDerailSpeed[t] ?? 0);
      if (
        state[at] !== edge ||
        state[at + 1] !== offset ||
        state[at + 2] !== speed ||
        state[at + 3] !== derail
      ) {
        changed = true;
        state[at] = edge;
        state[at + 1] = offset;
        state[at + 2] = speed;
        state[at + 3] = derail;
      }
    }
    if (state[count * 4] !== sim.regroupings) {
      changed = true;
      state[count * 4] = sim.regroupings;
    }
    if (!changed) return;
    for (let t = 0; t < count; t++) {
      const coupling = sim.trainSpeed[t] === 0 && sim.active(t) ? sim.coupling(t) : null;
      this.couplingCache[t] = coupling ? coupling.train + 1 : NOT_HELD;
    }
  }

  writeFrame(out: Float64Array): void {
    const sim = this.simulation;
    const layout = this.layout;
    sim.writePoses(out, layout.poseStart, out, layout.vehiclePoseStart);
    sim.writeVehicleEdges(out, layout.vehicleEdgeStart);
    for (let t = 0; t < layout.trains; t++) {
      out[layout.trainEdgeStart + t] = sim.trainEdge[t] ?? 0;
      out[layout.trainOffsetStart + t] = sim.trainOffset[t] ?? 0;
      out[layout.trainSpeedStart + t] = sim.trainSpeed[t] ?? 0;
      out[layout.trainDirectionStart + t] = sim.direction(t);
      out[layout.trainFacingStart + t] = sim.facing(t);
      out[layout.trainDerailSpeedStart + t] = sim.trainDerailSpeed[t] ?? 0;
      out[layout.trainBlockedStart + t] = sim.trainBlockedBy[t] ?? 0;
      out[layout.trainThrottleStart + t] = sim.trainThrottle[t] ?? 0;
    }
    sim.writeBogiesOffTrack(out, layout.bogiesOffTrackStart);
    sim.writeTrainLimits(out, layout.trainLimitStart);
    const keeper = sim.keeper;
    for (let s = 0; s < layout.switches; s++) {
      out[layout.switchStart + s] = sim.switchStates[s] ?? 0;
      out[layout.switchHeldStart + s] = keeper ? keeper.switchHolder(s) + 1 : NOT_HELD;
      out[layout.switchHoldStart + s] = keeper ? keeper.switchHold(s, sim) : SWITCH_FREE;
    }
    this.updateCouplings(layout.trains);
    for (let t = 0; t < layout.trains; t++) {
      out[layout.trainHeldStart + t] = keeper ? (keeper.heldBy[t] ?? NO_TRAIN) + 1 : NOT_HELD;
      out[layout.trainEndAheadStart + t] = sim.endAhead(t) ? 1 : 0;
      out[layout.trainRouteStart + t] = sim.routes?.route(t) ?? MANUAL_ROUTE;
      out[layout.trainCouplingStart + t] = this.couplingCache[t] ?? NOT_HELD;
      const autopilot = sim.trainAutopilot[t] ?? AUTOPILOT_OFF;
      out[layout.routeStateStart + t] =
        autopilot === AUTOPILOT_RUNNING
          ? ROUTE_AUTOPILOT_RUNNING
          : autopilot === AUTOPILOT_DWELLING
            ? ROUTE_AUTOPILOT_DWELLING
            : autopilot === AUTOPILOT_TURNING
              ? ROUTE_AUTOPILOT_TURNING
              : keeper
                ? ROUTE_STATE_CODES[keeper.routeState(t)]
                : 0;
    }
  }
}

function applyCommand(simulation: Simulation, command: SimCommand): boolean {
  if ("train" in command && !simulation.active(command.train)) return false;
  if (command.kind === "couple" && !simulation.active(command.other)) return false;
  switch (command.kind) {
    case "throttle":
      simulation.setThrottle(command.train, command.speedLduPerS);
      return true;
    case "drive":
      return simulation.drive(command.train, command.signedSpeedLduPerS);
    case "rerail":
      return simulation.rerail(command.train);
    case "uncouple":
      return simulation.uncouple(command.train, command.cut, command.keepRear) >= 0;
    case "couple":
      return simulation.couple(command.train, command.other);
    case "switch":
      return simulation.setSwitch(command.switchIndex, command.state);
    case "goTo":
      return simulation.goTo(command.train, command.placement);
    case "reverse":
      return simulation.reverse(command.train);
    case "openEnds":
      simulation.setOpenEnds(command.rule);
      return true;
    case "route":
      return simulation.route(command.train, command.route);
    case "dispatch":
      return simulation.dispatchRoutes();
    case "autopilot":
      return simulation.setAutopilot(command.train, command.on);
    case "station":
      return simulation.setStation(
        command.id,
        command.edge,
        command.offsetLdu,
        command.dwellTicks,
        command.on,
      );
    case "trackside":
      return simulation.setTrackside(command.models) !== null;
    case "trainStops":
      return simulation.setTrainStops(command.train, command.stops);
    default: {
      const unhandled: never = command;
      throw new Error(`unhandled sim command ${String(unhandled)}`);
    }
  }
}
