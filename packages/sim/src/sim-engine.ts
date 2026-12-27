import type { SimTrack } from "@brr/domain";

export const SIM_ENGINE_PROTOCOL = 8;

export type SimEngineModule = object;

interface SimExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  brr_sim_protocol(): number;
  brr_sim_ints(length: number): number;
  brr_sim_floats(length: number): number;
  brr_sim_open(
    edges: number,
    switches: number,
    trains: number,
    vehicles: number,
    derail: number,
  ): void;
  brr_sim_placements(placements: number): void;
  brr_sim_obstacles(): void;
  brr_sim_add_train(edge: number, offset: number, vehicles: number): number;
  brr_sim_max_train_length(): number;
  brr_sim_view(which: number): number;
  brr_sim_throttle(train: number, speed: number): void;
  brr_sim_drive(train: number, signed: number): void;
  brr_sim_top_speed(train: number): void;
  brr_sim_cancel_turn(train: number): void;
  brr_sim_throttle_share(train: number, share: number): void;
  brr_sim_unblock(train: number): void;
  brr_sim_turn_pending(train: number): number;
  brr_sim_reversed(train: number): number;
  brr_sim_rerail(train: number): void;
  brr_sim_reverse(train: number): number;
  brr_sim_complete_turn(train: number): number;
  brr_sim_solve_body(train: number): void;
  brr_sim_advance(train: number): void;
  brr_sim_end_tick(): number;
  brr_sim_poses(): void;
  brr_sim_hash(): number;
  brr_sim_open_ends(derail: number): void;
  brr_sim_couplers(vehicles: number): void;
  brr_sim_coupling(train: number): number;
  brr_sim_couple(train: number, other: number): number;
  brr_sim_uncouple(train: number, cut: number, keepRear: number): number;
  brr_sim_trail(train: number): number;
  brr_sim_trackside(count: number): number;
  brr_sim_trackside_locations(): number;
  brr_sim_trackside_count(): number;
}

declare const WebAssembly: {
  readonly Instance: new (module: SimEngineModule) => { readonly exports: SimExports };
};

const VIEW_SWITCHES = 0;
const VIEW_EDGE = 1;
const VIEW_OFFSET = 2;
const VIEW_SPEED = 3;
const VIEW_THROTTLE = 4;
const VIEW_BODY_LENGTH = 5;
const VIEW_BRAKING = 6;
const VIEW_DERAIL_SPEED = 7;
const VIEW_BLOCKED_BY = 8;
const VIEW_PIVOTS = 9;
const VIEW_POSES = 10;
const VIEW_BOGIES_OFF = 11;
const VIEW_SEPARATION = 12;
const VIEW_VEHICLE_EDGES = 13;
const VIEW_VEHICLE_ORDER = 14;
const VIEW_COUPLING = 15;
const VIEW_TRAIL = 16;
const VIEW_TRAIN_LIMITS = 17;
export const TRACKSIDE_FLOATS = 7;

export const ENGINE_PATH_SHORT = -2;
export const HELD_INTS = 3;

const TRACK_INT_HEADER = 2;
const LIFT_FLOATS = 5;
const TRAIN_FLOAT_HEADER = 4;
const ADVANCE_INT_HEADER = 3;
const HELD_CAPACITY = 64;
const PIVOT_FLOATS = 4;
const POSE_FLOATS = 15;
const SEPARATION_FLOATS = 3;

let installed: SimEngineModule | null = null;

export function installSimEngine(module: SimEngineModule): void {
  installed = module;
}

export interface SimObstacleWords {
  readonly ints: Int32Array;
  readonly floats: Float64Array;
}

export interface SimTrainMirrors {
  readonly edge: Int32Array;
  readonly offset: Float64Array;
  readonly speed: Float64Array;
  readonly throttle: Float64Array;
  readonly body: Float64Array;
  readonly braking: Float64Array;
  readonly derail: Float64Array;
  readonly blocked: Int32Array;
}

export class SimEngine {
  private readonly wasm: SimExports;
  readonly protocol: number;
  private intBase = 0;
  private floatBase = 0;
  private intLength = 0;
  private floatLength = 0;
  private bound: ArrayBuffer;
  private readonly addresses: number[] = [];
  private ints = new Int32Array(0);
  private floats = new Float64Array(0);
  private switches = new Uint8Array(0);
  private edges = new Int32Array(0);
  private offsets = new Float64Array(0);
  private speeds = new Float64Array(0);
  private throttles = new Float64Array(0);
  private bodies = new Float64Array(0);
  private brakings = new Float64Array(0);
  private derails = new Float64Array(0);
  private blocked = new Int32Array(0);
  private pivots = new Float64Array(0);
  private poses = new Float64Array(0);
  private bogiesOff = new Float64Array(0);
  private separation = new Float64Array(0);
  private vehicleEdges = new Int32Array(0);
  private trainLimits = new Float64Array(0);

  constructor(
    track: SimTrack,
    private trains: number,
    private readonly vehicles: number,
    derail: boolean,
  ) {
    const module = installed;
    if (module === null) throw new Error("the train simulation engine is not loaded");
    this.wasm = new WebAssembly.Instance(module).exports;
    this.protocol = this.wasm.brr_sim_protocol();
    if (this.protocol !== SIM_ENGINE_PROTOCOL) {
      throw new Error(
        `brick-sim speaks protocol ${this.protocol}, but this app speaks protocol ${SIM_ENGINE_PROTOCOL}`,
      );
    }
    this.bound = this.wasm.memory.buffer;
    this.stageTrack(track);
    this.wasm.brr_sim_open(track.edgeCount, track.switchCount, trains, vehicles, derail ? 1 : 0);
    this.switchCount = track.switchCount;
    this.railOpened = true;
    this.reserve(ADVANCE_INT_HEADER + HELD_INTS * HELD_CAPACITY, TRAIN_FLOAT_HEADER);
  }

  private switchCount = 0;
  private railOpened = false;

  placements(edgePlacement: Int32Array, placementCount: number): void {
    this.reserve(edgePlacement.length, 0);
    this.ints.set(edgePlacement);
    this.wasm.brr_sim_placements(placementCount);
    this.relocate();
  }

  obstacles(words: SimObstacleWords): void {
    this.reserve(words.ints.length, words.floats.length);
    this.ints.set(words.ints);
    this.floats.set(words.floats);
    this.wasm.brr_sim_obstacles();
    this.relocate();
  }

  maxTrainLength(): number {
    return this.wasm.brr_sim_max_train_length();
  }

  trackside(models: Float64Array): Float64Array | null {
    this.reserve(0, models.length);
    this.floats.set(models);
    if (this.wasm.brr_sim_trackside(models.length / TRACKSIDE_FLOATS) === 0) return null;
    this.settle();
    return new Float64Array(
      this.bound,
      this.wasm.brr_sim_trackside_locations(),
      this.wasm.brr_sim_trackside_count(),
    ).slice();
  }

  copyTrainLimits(out: Float64Array, start: number): void {
    this.settle();
    for (let t = 0; t < this.trains; t++) out[start + t] = this.trainLimits[t] ?? -1;
  }

  addTrain(
    edge: number,
    offset: number,
    speeds: readonly [number, number, number],
    length: number,
    axles: Float64Array,
    geometry: Float64Array,
    vehicles: number,
  ): number {
    this.reserve(0, TRAIN_FLOAT_HEADER + axles.length + geometry.length);
    const f = this.floats;
    f[0] = speeds[0];
    f[1] = speeds[1];
    f[2] = speeds[2];
    f[3] = length;
    f.set(axles, TRAIN_FLOAT_HEADER);
    f.set(geometry, TRAIN_FLOAT_HEADER + axles.length);
    return this.wasm.brr_sim_add_train(edge, offset, vehicles);
  }

  couplers(ends: Int32Array): void {
    this.reserve(ends.length, 0);
    this.ints.set(ends);
    this.wasm.brr_sim_couplers(ends.length / 2);
  }

  coupling(
    train: number,
  ): { readonly train: number; readonly ahead: boolean; readonly turned: boolean } | null {
    const other = this.wasm.brr_sim_coupling(train);
    if (other < 0) return null;
    const at = this.wasm.brr_sim_view(VIEW_COUPLING);
    const view = new Int32Array(this.wasm.memory.buffer, at, 3);
    return { train: other, ahead: view[1] === 1, turned: view[2] === 1 };
  }

  couple(train: number, other: number): boolean {
    const accepted = this.wasm.brr_sim_couple(train, other) === 1;
    this.relocate();
    return accepted;
  }

  uncouple(train: number, cut: number, keepRear: boolean, trains: number): number {
    const added = this.wasm.brr_sim_uncouple(train, cut, keepRear ? 1 : 0);
    if (added >= 0) this.trains = Math.max(this.trains, trains, added + 1);
    this.relocate();
    return added;
  }

  trail(train: number): number[] {
    const count = this.wasm.brr_sim_trail(train);
    const at = this.wasm.brr_sim_view(VIEW_TRAIL);
    return Array.from(new Int32Array(this.wasm.memory.buffer, at, count));
  }

  vehicleOrder(): Int32Array {
    const at = this.wasm.brr_sim_view(VIEW_VEHICLE_ORDER);
    return new Int32Array(this.wasm.memory.buffer, at, this.vehicles * 3).slice();
  }

  throttle(train: number, speed: number): void {
    this.wasm.brr_sim_throttle(train, speed);
  }

  drive(train: number, signed: number): void {
    this.wasm.brr_sim_drive(train, signed);
  }

  topSpeed(train: number): void {
    this.wasm.brr_sim_top_speed(train);
  }

  cancelTurn(train: number): void {
    this.wasm.brr_sim_cancel_turn(train);
  }

  throttleShare(train: number, share: number): void {
    this.wasm.brr_sim_throttle_share(train, share);
  }

  unblock(train: number): void {
    this.wasm.brr_sim_unblock(train);
  }

  turnPending(train: number): boolean {
    return this.wasm.brr_sim_turn_pending(train) === 1;
  }

  reversed(train: number): boolean {
    return this.wasm.brr_sim_reversed(train) === 1;
  }

  rerail(train: number): void {
    this.wasm.brr_sim_rerail(train);
  }

  reverse(train: number): number {
    return this.wasm.brr_sim_reverse(train);
  }

  completeTurn(train: number): number {
    return this.wasm.brr_sim_complete_turn(train);
  }

  solveBody(train: number): void {
    this.wasm.brr_sim_solve_body(train);
  }

  advance(
    train: number,
    keeper: boolean,
    runsOff: boolean,
    clear: number,
    stopAhead: number,
    held: Int32Array,
    heldCount: number,
  ): void {
    const needed = ADVANCE_INT_HEADER + heldCount * HELD_INTS;
    if (needed > this.intLength) this.reserve(needed, 0);
    const i = this.ints;
    i[0] = keeper ? 1 : 0;
    i[1] = runsOff ? 1 : 0;
    i[2] = heldCount;
    for (let k = 0; k < heldCount * HELD_INTS; k++) i[ADVANCE_INT_HEADER + k] = held[k] ?? 0;
    this.floats[0] = clear;
    this.floats[1] = stopAhead;
    this.wasm.brr_sim_advance(train);
    this.settle();
  }

  endTick(): number {
    const tick = this.wasm.brr_sim_end_tick();
    this.settle();
    return tick;
  }

  writePoses(): void {
    this.wasm.brr_sim_poses();
    this.settle();
  }

  hash(): number {
    return this.wasm.brr_sim_hash() >>> 0;
  }

  setOpenEnds(derail: boolean): void {
    this.wasm.brr_sim_open_ends(derail ? 1 : 0);
  }

  pushSwitches(switches: Uint8Array): void {
    this.settle();
    this.switches.set(switches);
  }

  pull(switches: Uint8Array, trains: SimTrainMirrors): void {
    this.settle();
    switches.set(this.switches);
    trains.edge.set(this.edges);
    trains.offset.set(this.offsets);
    trains.speed.set(this.speeds);
    trains.throttle.set(this.throttles);
    trains.body.set(this.bodies);
    trains.braking.set(this.brakings);
    trains.derail.set(this.derails);
    trains.blocked.set(this.blocked);
  }

  pullTrain(train: number, switches: Uint8Array, trains: SimTrainMirrors): void {
    this.settle();
    switches.set(this.switches);
    trains.edge[train] = this.edges[train] ?? 0;
    trains.offset[train] = this.offsets[train] ?? 0;
    trains.speed[train] = this.speeds[train] ?? 0;
    trains.throttle[train] = this.throttles[train] ?? 0;
    trains.body[train] = this.bodies[train] ?? 0;
    trains.braking[train] = this.brakings[train] ?? 0;
    trains.derail[train] = this.derails[train] ?? 0;
    trains.blocked[train] = this.blocked[train] ?? 0;
  }

  pullSeparation(out: Float64Array): void {
    out.set(this.separation);
  }

  copyPivots(out: Float64Array, start: number, length: number): void {
    for (let k = 0; k < length; k++) out[start + k] = this.pivots[k] ?? 0;
  }

  copyPoses(out: Float64Array, start: number, length: number): void {
    for (let k = 0; k < length; k++) out[start + k] = this.poses[k] ?? 0;
  }

  copyBogiesOff(out: Float64Array, start: number, length: number): void {
    for (let k = 0; k < length; k++) out[start + k] = this.bogiesOff[k] ?? 0;
  }

  copyVehicleEdges(out: Float64Array, start: number, length: number): void {
    for (let k = 0; k < length; k++) out[start + k] = this.vehicleEdges[k] ?? 0;
  }

  private stageTrack(track: SimTrack): void {
    const edges = track.edgeCount;
    const successors = track.successors.length;
    const segments = track.segmentX.length;
    this.reserve(
      TRACK_INT_HEADER + edges * 4 + 2 + successors,
      edges + segments * 5 + edges * LIFT_FLOATS,
    );
    const i = this.ints;
    let at = 0;
    i[at++] = successors;
    i[at++] = segments;
    for (const column of [
      track.reverseEdge.subarray(0, edges),
      track.successorStart.subarray(0, edges + 1),
      track.successors,
      track.switchOfEdge.subarray(0, edges),
      track.segmentStart.subarray(0, edges + 1),
    ]) {
      i.set(column, at);
      at += column.length;
    }
    const f = this.floats;
    let ft = 0;
    for (const column of [
      track.edgeLength.subarray(0, edges),
      track.segmentX,
      track.segmentZ,
      track.segmentHeading,
      track.segmentCurvature,
      track.segmentLength,
      track.edgeLift.subarray(0, edges * LIFT_FLOATS),
    ]) {
      f.set(column, ft);
      ft += column.length;
    }
  }

  private reserve(ints: number, floats: number): void {
    this.intLength = Math.max(this.intLength, ints, ADVANCE_INT_HEADER + HELD_INTS * HELD_CAPACITY);
    this.floatLength = Math.max(this.floatLength, floats, 1);
    this.wasm.brr_sim_ints(this.intLength);
    this.wasm.brr_sim_floats(this.floatLength);
    this.relocate();
  }

  private relocate(): void {
    this.intBase = this.wasm.brr_sim_ints(this.intLength);
    this.floatBase = this.wasm.brr_sim_floats(this.floatLength);
    this.addresses.length = 0;
    if (this.railOpened) {
      for (let which = VIEW_SWITCHES; which <= VIEW_VEHICLE_EDGES; which++) {
        this.addresses.push(this.wasm.brr_sim_view(which));
      }
    }
    this.bound = this.wasm.memory.buffer;
    this.bind();
  }

  private settle(): void {
    if (this.wasm.memory.buffer === this.bound) return;
    this.bound = this.wasm.memory.buffer;
    this.bind();
  }

  private bind(): void {
    const b = this.bound;
    this.ints = new Int32Array(b, this.intBase, this.intLength);
    this.floats = new Float64Array(b, this.floatBase, this.floatLength);
    if (this.addresses.length === 0) return;
    const a = this.addresses;
    const t = this.trains;
    const v = this.vehicles;
    this.switches = new Uint8Array(b, a[VIEW_SWITCHES], this.switchCount);
    this.edges = new Int32Array(b, a[VIEW_EDGE], t);
    this.offsets = new Float64Array(b, a[VIEW_OFFSET], t);
    this.speeds = new Float64Array(b, a[VIEW_SPEED], t);
    this.throttles = new Float64Array(b, a[VIEW_THROTTLE], t);
    this.bodies = new Float64Array(b, a[VIEW_BODY_LENGTH], t);
    this.brakings = new Float64Array(b, a[VIEW_BRAKING], t);
    this.derails = new Float64Array(b, a[VIEW_DERAIL_SPEED], t);
    this.blocked = new Int32Array(b, a[VIEW_BLOCKED_BY], t);
    this.pivots = new Float64Array(b, a[VIEW_PIVOTS], v * PIVOT_FLOATS);
    this.poses = new Float64Array(b, a[VIEW_POSES], v * POSE_FLOATS);
    this.bogiesOff = new Float64Array(b, a[VIEW_BOGIES_OFF], v);
    this.separation = new Float64Array(b, a[VIEW_SEPARATION], SEPARATION_FLOATS);
    this.vehicleEdges = new Int32Array(b, a[VIEW_VEHICLE_EDGES], v);
    this.trainLimits = new Float64Array(b, this.wasm.brr_sim_view(VIEW_TRAIN_LIMITS), t);
  }
}
