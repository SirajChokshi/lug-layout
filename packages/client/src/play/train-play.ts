import {
  RAIL_SPOT_FLOATS,
  rigidLift,
  SPOT_DISTANCE,
  SPOT_EDGE,
  SPOT_OFFSET,
  type ConsistHandle,
} from "@brr/domain";
import type { StationRecordV1 } from "@brr/schema/world";
import { STUD_LDU } from "@brr/math";
import { PROJECTION_FLOATS, RAY_FLOATS, SCENE_BACKEND, type ISceneBackend } from "@brr/render";
import type { SimFrameLayout, SimTrainLoad, TrainSpec } from "@brr/sim";
import { inject, injectable } from "inversify";
import type { CapturedView, IEditorCamera } from "../camera/editor-camera.ts";
import type { IEditor } from "../edit/editor.ts";
import type { IRunningGear } from "../running-gear/running-gear-editor.ts";
import type { PlayModel } from "./play-models.ts";
import { consistVehicles, type ConsistVehicle } from "../sim/consist.ts";
import type { ISimClient } from "../sim/sim-client.ts";
import { routeLifts, routeSegments, simTopology } from "../sim/sim-track-input.ts";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import {
  EDITOR,
  EDITOR_CAMERA,
  OUTCOMES,
  PLACEABLE_CATALOG,
  RAIL_YARD,
  RUNNING_GEAR,
  SIM_CLIENT,
  VEHICLE_IDS,
} from "../tokens.ts";
import { RUN_PLAY } from "../outcomes/actions.ts";
import { reportRefused, type IOutcomes } from "../outcomes/outcome-channel.ts";
import { REASON, type ReasonCode } from "../outcomes/outcome-codes.ts";
import {
  FOLLOW_VIEW_SHARE,
  RidingCamera,
  TrainFraming,
  type PlayCameraMode,
} from "./play-camera.ts";
import { playObstacles } from "./play-obstacles.ts";
import { ConsistBodies } from "../trains/consist-bodies.ts";
import {
  trainLabel,
  trainNamed,
  vehicleBoxes,
  type IRailYard,
  type TrainMember,
} from "../trains/rail-yard.ts";
import { BOX_FLOATS } from "../edit/local-box.ts";
import { pieceRecord, type PieceRefs, type RailTrack } from "../trains/rail-track.ts";
import type { IVehicleIds } from "../trains/vehicle-ids.ts";

export type PlayStatus = "idle" | "waiting" | "loading" | "running" | "empty" | "error";
export type PlayMissing = "track" | "train";

export interface PlaySwitchView {
  readonly index: number;
  readonly label: string;
  readonly diverging: boolean;
  readonly lockedBy: string | null;
  readonly refused: boolean;
  readonly setByTrain: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface PlayTrainView {
  readonly index: number;
  readonly slot: number;
  readonly renamable: boolean;
  readonly label: string;
  readonly named: boolean;
  readonly vehicles: number;
  readonly lengthLdu: number;
  readonly speedLduPerS: number;
  readonly direction: number;
  readonly derailSpeedLduPerS: number;
  readonly bogiesOffTrack: number;
  readonly blockedBy: string | null;
  readonly heldBy: string | null;
  readonly heldByTrain: number | null;
  readonly endAhead: boolean;
  readonly xLdu: number;
  readonly zLdu: number;
}

export type PlayAutopilot = "off" | "running" | "dwelling" | "turning";

export interface PlayStationView {
  readonly index: number;
  readonly id: number;
  readonly gone: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface PlaySnapshot {
  readonly status: PlayStatus;
  readonly missing: PlayMissing | null;
  readonly error: string | null;
  readonly notice: string | null;
  readonly trains: ReadonlyArray<PlayTrainView>;
  readonly driven: number;
  readonly vehicles: number;
  readonly trainLengthLdu: number;
  readonly maxSpeedLduPerS: number;
  readonly targetLduPerS: number;
  readonly speedLduPerS: number;
  readonly direction: number;
  readonly derailSpeedLduPerS: number;
  readonly bogiesOffTrack: number;
  readonly heldBy: string | null;
  readonly trainXLdu: number;
  readonly trainZLdu: number;
  readonly switches: ReadonlyArray<PlaySwitchView>;
  readonly stations: ReadonlyArray<PlayStationView>;
  readonly markingStations: boolean;
  readonly stationsNotice: string | null;
  readonly autopilot: PlayAutopilot;
  readonly openEnds: number;
  readonly derailAtOpenEnds: boolean;
  readonly camera: PlayCameraMode;
  readonly tick: number;
}

export interface ITrainPlay {
  subscribe(listener: () => void): () => void;
  snapshot(): PlaySnapshot;
  start(): Promise<void>;
  stop(): void;
  drive(signedSpeedLduPerS: number): void;
  toggleRun(): void;
  chooseDriven(train: number): void;
  renameTrain(train: number, name: string, eventTimeMs: number): void;
  throwSwitch(index: number): void;
  setAutopilot(on: boolean): void;
  setMarkingStations(on: boolean): void;
  removeStation(index: number): void;
  rerail(): void;
  setCamera(mode: PlayCameraMode): void;
  setDerailAtOpenEnds(on: boolean): void;
  click(ndcX: number, ndcY: number): boolean;
  projectSwitches(out: Float64Array): void;
  projectStations(out: Float64Array): void;
  projectTrains(out: Float64Array): void;
}

function playMissing(yard: Pick<IRailYard, "rails" | "trains">): PlayMissing | null {
  if (!yard.rails()) return "track";
  return yard.trains().length === 0 ? "train" : null;
}

export function playing(status: PlayStatus): boolean {
  return status === "loading" || status === "running";
}

const MISSING_REASON: Readonly<Record<PlayMissing, ReasonCode>> = {
  track: REASON.noTrack,
  train: REASON.noTrain,
};

const ROUTE_AUTOPILOT_RUNNING = 5;
const ROUTE_AUTOPILOT_DWELLING = 6;
const ROUTE_AUTOPILOT_TURNING = 8;
const STATION_PICK_RADIUS_LDU = 40;
const STATION_DWELL_TICKS = 180;
const STATION_SIDE_LDU = 20;
const STATION_WALK_EDGES = 256;
const NO_START_EDGE = -1;

function samePiece(a: StationRecordV1["piece"], b: StationRecordV1["piece"]): boolean {
  if (a.on === "track" && b.on === "track") {
    return (
      a.ref === b.ref &&
      a.heading === b.heading &&
      a.yPlates === b.yPlates &&
      a.position.length === b.position.length &&
      a.position.every((value, k) => value === b.position[k])
    );
  }
  if (a.on === "model" && b.on === "model") {
    return (
      a.ref === b.ref &&
      a.color === b.color &&
      a.x === b.x &&
      a.z === b.z &&
      a.yPlates === b.yPlates &&
      a.rot === b.rot &&
      a.piece === b.piece
    );
  }
  return false;
}

function stationsNotice(stations: ReadonlyArray<PlayStationView>): string | null {
  const gone = stations.filter((station) => station.gone).map((station) => station.index + 1);
  if (gone.length === 0) return null;
  return gone.length === 1
    ? `Station ${gone[0]}'s track piece is gone, so no train stops there.`
    : `Stations ${gone.join(", ")} lost their track pieces, so no train stops there.`;
}
const MAX_SPEED_LDU_PER_S = 400;
const ACCELERATION_LDU_PER_S2 = 150;
const BRAKING_LDU_PER_S2 = 300;
const SWITCH_PICK_RADIUS_LDU = 4 * STUD_LDU;
const STATUS_INTERVAL_MS = 100;
const DIVERGING = 1;
const NOT_BLOCKED = 0;
const NOT_HELD = 0;
const STRAIGHT = 0;
const NO_SWITCH = -1;
const NOT_THROWN = -1;
const OFF_TRACK_YAW_RADIANS = 0.12;
const OFF_TRACK_ROLL_RADIANS = 0.22;
const BODY = 0;
const FRONT_BOGIE = 1;
const REAR_BOGIE = 2;
const POSE_FRONT_PIVOT = 3;
const POSE_REAR_PIVOT = 6;
const BOX_ACROSS_MIN = 2;
const BOX_ACROSS_MAX = 5;
const BOX_BOTTOM = 1;
const BOX_TOP = 4;
const FRAME_TRAIN_LENGTHS = 1.5;
const MIN_FRAME_HALF_LDU = 640;

function halfWidthOf(boxes: Float64Array, v: number): number {
  const o = v * BOX_FLOATS;
  const across = Math.max(
    Math.abs(boxes[o + BOX_ACROSS_MIN] ?? 0),
    Math.abs(boxes[o + BOX_ACROSS_MAX] ?? 0),
  );
  return Number.isFinite(across) ? across : 0;
}

function heightOf(boxes: Float64Array, v: number): number {
  const o = v * BOX_FLOATS;
  const height = (boxes[o + BOX_TOP] ?? 0) - (boxes[o + BOX_BOTTOM] ?? 0);
  return Number.isFinite(height) ? height : 0;
}

function heldTrain(held: number | undefined): number | null {
  return held === undefined || held === NOT_HELD ? null : held - 1;
}

function footprintDistance(
  poses: Float64Array,
  at: number,
  lengthLdu: number,
  halfWidth: number,
  x: number,
  z: number,
): number {
  const fx = poses[at + POSE_FRONT_PIVOT] ?? 0;
  const fz = poses[at + POSE_FRONT_PIVOT + 1] ?? 0;
  const rx = poses[at + POSE_REAR_PIVOT] ?? 0;
  const rz = poses[at + POSE_REAR_PIVOT + 1] ?? 0;
  const spacing = Math.hypot(fx - rx, fz - rz);
  const ux = spacing === 0 ? Math.cos(poses[at + 2] ?? 0) : (fx - rx) / spacing;
  const uz = spacing === 0 ? Math.sin(poses[at + 2] ?? 0) : (fz - rz) / spacing;
  const half = Math.max(lengthLdu, spacing) / 2;
  const along = (x - (fx + rx) / 2) * ux + (z - (fz + rz) / 2) * uz;
  const across = -(x - (fx + rx) / 2) * uz + (z - (fz + rz) / 2) * ux;
  return Math.max(Math.abs(along) - half, Math.abs(across) - halfWidth);
}

interface RunningTrain {
  readonly members: ReadonlyArray<TrainMember>;
  readonly handle: ConsistHandle;
  readonly bodies: ConsistBodies;
  readonly firstVehicle: number;
  readonly lengthLdu: number;
  readonly vehicleLengths: Float64Array;
  readonly halfWidths: Float64Array;
  readonly heights: Float64Array;
  targetLduPerS: number;
  resumeLduPerS: number;
  blockedBy: number;
}

const IDLE: PlaySnapshot = {
  status: "idle",
  missing: null,
  error: null,
  notice: null,
  trains: [],
  driven: 0,
  vehicles: 0,
  trainLengthLdu: 0,
  maxSpeedLduPerS: MAX_SPEED_LDU_PER_S,
  targetLduPerS: 0,
  speedLduPerS: 0,
  direction: 1,
  derailSpeedLduPerS: 0,
  bogiesOffTrack: 0,
  heldBy: null,
  trainXLdu: 0,
  trainZLdu: 0,
  switches: [],
  stations: [],
  markingStations: false,
  stationsNotice: null,
  autopilot: "off",
  openEnds: 0,
  derailAtOpenEnds: false,
  camera: "follow",
  tick: 0,
};

@injectable()
export class TrainPlay implements ITrainPlay {
  private readonly listeners = new Set<() => void>();
  private state: PlaySnapshot = IDLE;
  private running: RunningTrain[] = [];
  private layout: SimFrameLayout | null = null;
  private rails: RailTrack | null = null;
  private looping = false;
  private lastStatusMs = 0;
  private readonly riding = new RidingCamera();
  private readonly framing = new TrainFraming();
  private readonly headPoint = new Float64Array(2);
  private readonly spot = new Float64Array(RAIL_SPOT_FLOATS);
  private followedStations: ReadonlyArray<StationRecordV1> | null = null;
  private startHeads: number[] = [];
  private readonly pieceRefs: PieceRefs = {
    refOf: (refId) => this.catalog.refs()[refId] ?? "",
    refIdOf: (ref, color) => this.catalog.resolveRef(ref, color)?.refId ?? null,
    movedRef: (ref) =>
      this.catalog.parts().find((part) => part.movedFrom?.includes(ref))?.id ?? ref,
  };
  private frameWhenReady = false;
  private readonly ray = new Float64Array(RAY_FLOATS);
  private obstacleLabels: ReadonlyArray<string> = [];
  private session = 0;
  private thrownTo: Int8Array = new Int8Array(0);
  private throwsInFlight: Uint8Array = new Uint8Array(0);
  private throwSettledAt: Float64Array = new Float64Array(0);
  private setByTrain: Uint8Array = new Uint8Array(0);
  private refusedSwitch = NO_SWITCH;
  private lockNotice: string | null = null;
  private enteredView: CapturedView | null = null;
  private stopWaiting: (() => void) | null = null;

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(SIM_CLIENT) private readonly sim: ISimClient,
    @inject(RUNNING_GEAR) private readonly runningGear: IRunningGear,
    @inject(RAIL_YARD) private readonly yard: IRailYard,
    @inject(VEHICLE_IDS) private readonly vehicleIds: IVehicleIds,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(EDITOR_CAMERA) private readonly editorCamera: IEditorCamera,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
  ) {
    this.editorCamera.subscribeFraming(() => this.setCamera("free"));
    this.editor.subscribe(() => this.followStations());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): PlaySnapshot {
    return this.state;
  }

  private update(patch: Partial<PlaySnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async start(): Promise<void> {
    if (this.state.status !== "idle") return;
    this.session++;
    this.enteredView = this.editorCamera.captureView();
    this.editor.chooseItem(null);
    this.update({ ...this.kept(), status: "waiting" });
    await this.startWhenReady(this.session);
  }

  private editorReady(): boolean {
    const { status, studChecks } = this.editor.snapshot();
    return status === "ready" && studChecks === 0;
  }

  private startWhenReady(session: number): Promise<void> {
    if (this.editorReady()) return this.run(session);
    return new Promise((resolve) => {
      const unsubscribe = this.editor.subscribe(() => {
        if (!this.editorReady()) return;
        this.endWaiting();
        void this.run(session).then(resolve);
      });
      this.stopWaiting = () => {
        unsubscribe();
        resolve();
      };
    });
  }

  private endWaiting(): void {
    const stop = this.stopWaiting;
    this.stopWaiting = null;
    stop?.();
  }

  private async run(session: number): Promise<void> {
    if (session !== this.session) return;
    const missing = playMissing(this.yard);
    if (missing !== null) {
      this.update({ status: "empty", missing });
      reportRefused(this.outcomes, RUN_PLAY, { code: MISSING_REASON[missing], subjects: [] });
      return;
    }
    this.update({ status: "loading", error: null, notice: null });
    try {
      if (!(await this.load(session))) return;
      this.looping = true;
      this.sim.run(true);
      this.update({ status: "running", targetLduPerS: 0 });
      this.riding.reset();
      this.frameWhenReady = this.state.camera === "follow";
      requestAnimationFrame(this.step);
    } catch (error) {
      if (session !== this.session) return;
      this.clearTrains();
      const message = error instanceof Error ? error.message : String(error);
      this.update({ status: "error", error: message });
      reportRefused(this.outcomes, RUN_PLAY, {
        code: REASON.explained,
        subjects: [],
        detail: message,
      });
    }
  }

  private async load(session: number): Promise<boolean> {
    const rails = this.yard.rails();
    const placed = this.yard.trains();
    if (!rails || placed.length === 0) throw new Error("the rails changed while Play started");
    const models = new Set(placed.flatMap((train) => train.members.map(({ model }) => model)));
    await this.runningGear.setModels([...models].map((model) => model.gear));
    const consists = placed.map((train) => {
      const vehicles: ConsistVehicle[] = [];
      const vehicleModels: PlayModel[] = [];
      const halfWidths: number[] = [];
      const heights: number[] = [];
      for (const { model, reversed } of train.members) {
        const gear = this.runningGear.effectiveVehicles(model.name);
        const memberVehicles = consistVehicles(
          model.model,
          model.name,
          reversed,
          rails.railPart,
          gear,
        );
        const boxes = vehicleBoxes(model, memberVehicles);
        memberVehicles.forEach((vehicle, v) => {
          vehicles.push(vehicle);
          vehicleModels.push(model);
          halfWidths.push(halfWidthOf(boxes, v));
          heights.push(heightOf(boxes, v));
        });
      }
      return { train, vehicles, vehicleModels, halfWidths, heights };
    });
    const loads: SimTrainLoad[] = consists.map(({ train, vehicles }) => ({
      spec: {
        vehicles: vehicles.map((vehicle) => vehicle.spec),
        maxSpeedLduPerS: MAX_SPEED_LDU_PER_S,
        accelerationLduPerS2: ACCELERATION_LDU_PER_S2,
        brakingLduPerS2: BRAKING_LDU_PER_S2,
      } satisfies TrainSpec,
      placement: { edge: train.head.edge, offsetLdu: train.head.offsetLdu },
    }));
    const vehicleCount = consists.reduce((sum, { vehicles }) => sum + vehicles.length, 0);
    const obstacleModels = this.yard.obstacleModels();
    const obstacles = obstacleModels
      ? await playObstacles({
          consists,
          rails,
          models: obstacleModels,
          solids: this.catalog.partSolids(),
          loadSolids: (parts) => this.catalog.loadPartSolids(parts),
          partTitle: (part) => this.catalog.parts()[part]?.title ?? `palette part ${part}`,
        })
      : null;
    const loaded = await this.sim.load({
      graph: simTopology(rails.graph),
      routeSegments: routeSegments(rails.graph, rails.play.layout, rails.play.pieces),
      routeLifts: routeLifts(rails.graph, rails.play.layout),
      capacity: { trains: loads.length, vehicles: vehicleCount },
      trains: loads,
      autopilotSeed: null,
      openEnds: this.state.derailAtOpenEnds ? "derail" : "brake",
      ...(obstacles ? { obstacles: obstacles.obstacles } : {}),
    });
    for (let s = 0; s < rails.switchStates.length; s++) {
      if (rails.switchStates[s] === DIVERGING) {
        await this.sim.command({ kind: "switch", switchIndex: s, state: DIVERGING });
      }
    }
    if (session !== this.session) return false;
    this.rails = rails;
    this.startHeads = placed.map((train) => train.head.edge);
    const stations = this.savedStations();
    this.sendStations();
    this.obstacleLabels = obstacles?.labels ?? [];
    this.layout = loaded.layout;
    this.rails = rails;
    this.clearTrains();
    this.yard.park(true);
    let firstVehicle = 0;
    this.running = consists.map(({ train, vehicles, vehicleModels, halfWidths, heights }) => {
      const first = firstVehicle;
      firstVehicle += vehicles.length;
      return {
        vehicleLengths: Float64Array.from(vehicles, (vehicle) => vehicle.spec.lengthLdu),
        halfWidths: Float64Array.from(halfWidths),
        heights: Float64Array.from(heights),
        members: train.members,
        handle: train.handle,
        bodies: new ConsistBodies(this.backend, this.vehicleIds, {
          vehicles,
          vehicleModels,
          parts: train.consist.parts,
          colors: train.consist.colors,
        }),
        firstVehicle: first,
        lengthLdu: vehicles.reduce((sum, vehicle) => sum + vehicle.spec.lengthLdu, 0),
        targetLduPerS: 0,
        resumeLduPerS: MAX_SPEED_LDU_PER_S / 2,
        blockedBy: NOT_BLOCKED,
      };
    });
    this.thrownTo = new Int8Array(rails.switchStates.length).fill(NOT_THROWN);
    this.throwsInFlight = new Uint8Array(rails.switchStates.length);
    this.throwSettledAt = new Float64Array(rails.switchStates.length);
    this.setByTrain = new Uint8Array(rails.switchStates.length);
    this.refusedSwitch = NO_SWITCH;
    this.update({
      driven: 0,
      stations,
      stationsNotice: stationsNotice(stations),
      switches: this.switchViews(rails.switchStates, null),
      openEnds: rails.graph.openEnds.length,
    });
    this.poseVehicles();
    this.publishStatus();
    return true;
  }

  stop(): void {
    if (this.state.status === "idle") return;
    this.session++;
    this.endWaiting();
    this.halt();
    const view = this.enteredView;
    this.enteredView = null;
    if (view) this.editorCamera.resumeView(view);
    this.update(this.kept());
  }

  private kept(): PlaySnapshot {
    const { camera, derailAtOpenEnds, stations } = this.state;
    return { ...IDLE, camera, derailAtOpenEnds, stations };
  }

  setDerailAtOpenEnds(on: boolean): void {
    if (on === this.state.derailAtOpenEnds) return;
    this.update({ derailAtOpenEnds: on });
    if (this.state.status !== "running") return;
    void this.sim.command({ kind: "openEnds", rule: on ? "derail" : "brake" });
  }

  private halt(): void {
    this.looping = false;
    this.sim.run(false);
    this.clearTrains();
    this.layout = null;
    this.rails = null;
  }

  private clearTrains(): void {
    for (const train of this.running) train.bodies.dispose();
    this.running = [];
    this.yard.park(false);
  }

  chooseDriven(train: number): void {
    const chosen = this.running[train];
    if (this.state.status !== "running" || !chosen) return;
    this.update({ driven: train, targetLduPerS: chosen.targetLduPerS, notice: null });
    this.publishStatus();
    this.riding.reset();
    this.frameWhenReady = this.state.camera === "follow";
  }

  setAutopilot(on: boolean): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train || this.state.derailSpeedLduPerS > 0) return;
    void this.sim.command({ kind: "autopilot", train: this.state.driven, on }).then((accepted) => {
      if (!accepted) return;
      train.targetLduPerS = 0;
      this.update({ autopilot: on ? "running" : "off", targetLduPerS: 0, notice: null });
    });
  }

  setMarkingStations(on: boolean): void {
    if (this.state.status !== "running") return;
    this.update({ markingStations: on });
  }

  removeStation(index: number): void {
    const saved = this.editor.stations();
    if (!saved[index]) return;
    this.editor.setStations(saved.filter((_, at) => at !== index));
  }

  private savedStations(): ReadonlyArray<PlayStationView> {
    const rails = this.rails;
    this.followedStations = this.editor.stations();
    return this.followedStations.map((station, index) => {
      const head = rails?.stationHead(station, this.pieceRefs) ?? null;
      if (!rails || head === null) {
        return { index, id: station.id, gone: true, x: 0, y: 0, z: 0 };
      }
      rails.pointAt(head.edge, head.offsetLdu, this.headPoint);
      const x = this.headPoint[0] ?? 0;
      const z = this.headPoint[1] ?? 0;
      const side = station.stopSide === "left" ? 1 : station.stopSide === "right" ? -1 : 0;
      if (side === 0) return { index, id: station.id, gone: false, x, y: rails.railTopY, z };
      const length = rails.network.edgeLength(head.edge);
      const ahead = Math.min(head.offsetLdu + 1, length);
      const behind = Math.max(head.offsetLdu - 1, 0);
      rails.pointAt(head.edge, ahead, this.headPoint);
      const ax = this.headPoint[0] ?? x;
      const az = this.headPoint[1] ?? z;
      rails.pointAt(head.edge, behind, this.headPoint);
      const dx = ax - (this.headPoint[0] ?? x);
      const dz = az - (this.headPoint[1] ?? z);
      const span = Math.hypot(dx, dz);
      const nx = span > 0 ? -dz / span : 0;
      const nz = span > 0 ? dx / span : 0;
      return {
        index,
        id: station.id,
        gone: false,
        x: x + nx * side * STATION_SIDE_LDU,
        y: rails.railTopY,
        z: z + nz * side * STATION_SIDE_LDU,
      };
    });
  }

  private followStations(): void {
    if (this.editor.stations() !== this.followedStations) this.syncStations();
  }

  private syncStations(): void {
    const stations = this.savedStations();
    this.sendStations();
    this.update({ stations, stationsNotice: stationsNotice(stations) });
  }

  private sendStations(): void {
    const rails = this.rails;
    if (!rails) return;
    for (const station of this.state.stations) {
      void this.sim.command({
        kind: "station",
        id: station.id,
        edge: 0,
        offsetLdu: 0,
        dwellTicks: STATION_DWELL_TICKS,
        on: false,
      });
    }
    const saved = this.editor.stations();
    for (const station of saved) {
      const head = rails.stationHead(station, this.pieceRefs);
      if (head === null) continue;
      void this.sim.command({
        kind: "station",
        id: station.id,
        edge: head.edge,
        offsetLdu: head.offsetLdu,
        dwellTicks: station.dwellTicks,
        on: true,
      });
    }
    this.startHeads.forEach((edge, train) => {
      const anchor = rails.anchorOf({ edge, offsetLdu: 0 });
      const piece = anchor ? pieceRecord(rails.play.pieces, anchor.track, this.pieceRefs) : null;
      const route = this.editor
        .stationRoutes()
        .find((candidate) => piece !== null && samePiece(candidate.train, piece));
      void this.sim.command({ kind: "trainStops", train, stops: route ? route.stops : null });
    });
  }

  private arrivalEdge(edge: number): number {
    const rails = this.rails;
    const start = this.startHeads[this.state.driven] ?? NO_START_EDGE;
    if (!rails || start === NO_START_EDGE) return edge & ~1;
    const route = edge & ~1;
    let at = start;
    for (let i = 0; i < STATION_WALK_EDGES && at !== NO_START_EDGE; i++) {
      if ((at & ~1) === route) return at;
      at = rails.network.successor(at);
    }
    return edge & ~1;
  }

  private toggleStation(x: number, z: number): boolean {
    const rails = this.rails;
    if (!rails || !rails.network.nearest(x, z, this.spot)) return false;
    if ((this.spot[SPOT_DISTANCE] ?? Number.POSITIVE_INFINITY) > STATION_PICK_RADIUS_LDU) {
      return false;
    }
    const picked = this.spot[SPOT_EDGE] ?? 0;
    const route = picked & ~1;
    const saved = this.editor.stations();
    const existing = saved.findIndex((station) => {
      const head = rails.stationHead(station, this.pieceRefs);
      return head !== null && (head.edge & ~1) === route;
    });
    if (existing >= 0) {
      this.removeStation(existing);
      return true;
    }
    const edge = this.arrivalEdge(picked);
    const offset = this.spot[SPOT_OFFSET] ?? 0;
    const along = edge === picked ? offset : rails.network.edgeLength(picked) - offset;
    const anchor = rails.stationAnchor(edge, along, this.pieceRefs);
    if (anchor === null) return false;
    const id = this.editor.nextStationId();
    const station: StationRecordV1 = {
      id,
      ...anchor,
      stopSide: "both",
      dwellTicks: STATION_DWELL_TICKS,
    };
    return this.editor.setStations([...saved, station]);
  }

  renameTrain(train: number, name: string, eventTimeMs: number): void {
    const renamed = this.running[train];
    if (this.state.status !== "running" || !renamed) return;
    this.editor.renameRailTrain(renamed.handle, name, eventTimeMs);
    this.publishStatus();
  }

  drive(signedSpeedLduPerS: number): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train || this.state.derailSpeedLduPerS > 0) return;
    const max = this.state.maxSpeedLduPerS;
    const target = Math.min(Math.max(signedSpeedLduPerS, -max), max);
    train.targetLduPerS = target;
    if (target !== 0) train.resumeLduPerS = target;
    this.update({ targetLduPerS: target, notice: null, autopilot: "off" });
    void this.sim.command({ kind: "drive", train: this.state.driven, signedSpeedLduPerS: target });
  }

  toggleRun(): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train) return;
    this.drive(this.state.targetLduPerS !== 0 ? 0 : train.resumeLduPerS);
  }

  throwSwitch(index: number): void {
    if (this.state.status !== "running") return;
    const current = this.state.switches[index];
    if (!current) return;
    const pending = this.thrownTo[index] ?? NOT_THROWN;
    const from = pending === NOT_THROWN ? (current.diverging ? DIVERGING : STRAIGHT) : pending;
    const state = from === DIVERGING ? STRAIGHT : DIVERGING;
    this.thrownTo[index] = state;
    this.throwsInFlight[index] = (this.throwsInFlight[index] ?? 0) + 1;
    void this.sim.command({ kind: "switch", switchIndex: index, state }).then((accepted) => {
      this.throwsInFlight[index] = (this.throwsInFlight[index] ?? 1) - 1;
      this.throwSettledAt[index] = this.sim.latestFrame()?.tick ?? -1;
      if (accepted) {
        this.refusedSwitch = NO_SWITCH;
        this.update({ notice: null });
        this.publishStatus();
        return;
      }
      if (this.throwsInFlight[index] === 0) this.thrownTo[index] = NOT_THROWN;
      this.refusedSwitch = index;
      this.lockNotice = this.lockedNotice(index, current.label);
      this.update({ notice: this.lockNotice });
      this.publishStatus();
    });
  }

  private lockedNotice(index: number, label: string): string {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    const holder =
      frame && layout ? this.heldByLabel(frame.data[layout.switchHeldStart + index]) : null;
    return holder === null ? `${label} is locked` : `${label} is locked by ${holder}`;
  }

  private heldByLabel(held: number | undefined): string | null {
    if (held === undefined || held === NOT_HELD) return null;
    const train = this.running[held - 1];
    return train ? trainLabel(train.members) : null;
  }

  rerail(): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train) return;
    train.targetLduPerS = 0;
    this.update({ targetLduPerS: 0, notice: null });
    void this.sim.command({ kind: "rerail", train: this.state.driven });
  }

  setCamera(mode: PlayCameraMode): void {
    if (mode === this.state.camera) return;
    this.update({ camera: mode });
    this.riding.reset();
    this.frameWhenReady = mode === "follow";
  }

  private frameDriven(): void {
    const train = this.running[this.state.driven];
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    const rails = this.rails;
    if (!train || !frame || !layout || !rails) return;
    this.frameWhenReady = false;
    const x = this.trainX(frame.data, layout, train);
    const z = this.trainZ(frame.data, layout, train);
    const half = Math.max(train.lengthLdu * FRAME_TRAIN_LENGTHS, MIN_FRAME_HALF_LDU);
    this.editorCamera.frameFollowed({
      minX: x - half,
      minY: rails.railTopY,
      minZ: z - half,
      maxX: x + half,
      maxY: rails.railTopY,
      maxZ: z + half,
    });
  }

  private moveCamera(): void {
    if (this.frameWhenReady) this.frameDriven();
    const mode = this.state.camera;
    if (mode === "free") return;
    const train = this.running[this.state.driven];
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    const rails = this.rails;
    if (!train || !frame || !layout || !rails) return;
    if (mode === "follow" || this.editorCamera.snapshot().mode === "plan") {
      this.editorCamera.keepInView(
        this.trainX(frame.data, layout, train),
        rails.railTopY,
        this.trainZ(frame.data, layout, train),
        FOLLOW_VIEW_SHARE,
      );
      return;
    }
    this.frameTrain(frame.data, layout, this.state.driven, train, rails);
    this.editorCamera.placeView(
      mode === "cab" ? this.riding.cab(this.framing) : this.riding.chase(this.framing),
    );
  }

  private frameTrain(
    data: Float64Array,
    layout: SimFrameLayout,
    t: number,
    train: RunningTrain,
    rails: RailTrack,
  ): void {
    const facing = (data[layout.trainFacingStart + t] ?? 1) > 0;
    const lead = facing ? 0 : train.vehicleLengths.length - 1;
    const at = layout.vehiclePoseStart + (train.firstVehicle + lead) * layout.vehiclePoseFloats;
    const centreX = ((data[at + POSE_FRONT_PIVOT] ?? 0) + (data[at + POSE_REAR_PIVOT] ?? 0)) / 2;
    const centreZ =
      ((data[at + POSE_FRONT_PIVOT + 1] ?? 0) + (data[at + POSE_REAR_PIVOT + 1] ?? 0)) / 2;
    rails.pointAt(
      data[layout.trainEdgeStart + t] ?? 0,
      data[layout.trainOffsetStart + t] ?? 0,
      this.headPoint,
    );
    const noseX = this.headPoint[0] ?? centreX;
    const noseZ = this.headPoint[1] ?? centreZ;
    const reach = Math.hypot(noseX - centreX, noseZ - centreZ);
    const f = this.framing;
    if (reach > 0) {
      f.headingX = (noseX - centreX) / reach;
      f.headingZ = (noseZ - centreZ) / reach;
    }
    f.noseX = noseX;
    f.noseY = rails.railTopY + rigidLift(data, at, BODY);
    f.noseZ = noseZ;
    f.leadLengthLdu = train.vehicleLengths[lead] ?? 0;
    f.leadHeightLdu = train.heights[lead] ?? 0;
  }

  private trainX(data: Float64Array, layout: SimFrameLayout, train: RunningTrain): number {
    return this.trainCentre(data, layout, train, 0);
  }

  private trainZ(data: Float64Array, layout: SimFrameLayout, train: RunningTrain): number {
    return this.trainCentre(data, layout, train, 1);
  }

  private trainCentre(
    data: Float64Array,
    layout: SimFrameLayout,
    train: RunningTrain,
    axis: number,
  ): number {
    const vehicles = train.bodies.consist.vehicles.length;
    const first = layout.vehiclePoseStart + train.firstVehicle * layout.vehiclePoseFloats;
    const last = first + (vehicles - 1) * layout.vehiclePoseFloats;
    return ((data[first + axis] ?? 0) + (data[last + axis] ?? 0)) / 2;
  }

  projectSwitches(out: Float64Array): void {
    const switches = this.state.switches;
    const count = Math.min(switches.length, Math.floor(out.length / PROJECTION_FLOATS));
    for (let s = 0; s < count; s++) {
      const view = switches[s];
      if (view) this.backend.projectToNdc(view.x, view.y, view.z, out, s * PROJECTION_FLOATS);
    }
  }

  projectStations(out: Float64Array): void {
    const stations = this.state.stations;
    const count = Math.min(stations.length, Math.floor(out.length / PROJECTION_FLOATS));
    for (let s = 0; s < count; s++) {
      const view = stations[s];
      if (view) this.backend.projectToNdc(view.x, view.y, view.z, out, s * PROJECTION_FLOATS);
    }
  }

  projectTrains(out: Float64Array): void {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    const rails = this.rails;
    if (!frame || !layout || !rails) return;
    const count = Math.min(this.running.length, Math.floor(out.length / PROJECTION_FLOATS));
    for (let t = 0; t < count; t++) {
      const train = this.running[t];
      if (!train) continue;
      const at = layout.vehiclePoseStart + train.firstVehicle * layout.vehiclePoseFloats;
      this.backend.projectToNdc(
        this.trainX(frame.data, layout, train),
        rails.railTopY + rigidLift(frame.data, at, BODY),
        this.trainZ(frame.data, layout, train),
        out,
        t * PROJECTION_FLOATS,
      );
    }
  }

  click(ndcX: number, ndcY: number): boolean {
    const rails = this.rails;
    if (this.state.status !== "running" || !rails) return false;
    this.backend.rayThrough(ndcX, ndcY, this.ray);
    const directionY = this.ray[4] ?? 0;
    if (directionY >= 0) return false;
    const t = (rails.railTopY - (this.ray[1] ?? 0)) / directionY;
    const x = (this.ray[0] ?? 0) + (this.ray[3] ?? 0) * t;
    const z = (this.ray[2] ?? 0) + (this.ray[5] ?? 0) * t;
    if (this.state.markingStations) return this.toggleStation(x, z);
    if (this.clickSwitch(x, z)) return true;
    const train = this.trainAt(x, z);
    if (train < 0) return false;
    this.chooseDriven(train);
    return true;
  }

  private trainAt(x: number, z: number): number {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    if (!frame || !layout) return -1;
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let t = 0; t < this.running.length; t++) {
      const train = this.running[t];
      if (!train) continue;
      for (let k = 0; k < train.vehicleLengths.length; k++) {
        const at = layout.vehiclePoseStart + (train.firstVehicle + k) * layout.vehiclePoseFloats;
        const distance = footprintDistance(
          frame.data,
          at,
          train.vehicleLengths[k] ?? 0,
          train.halfWidths[k] ?? 0,
          x,
          z,
        );
        if (distance < bestDistance) {
          bestDistance = distance;
          best = t;
        }
      }
    }
    return bestDistance <= 0 ? best : -1;
  }

  private clickSwitch(x: number, z: number): boolean {
    const rails = this.rails;
    if (!rails) return false;
    let best = -1;
    let bestDistance = SWITCH_PICK_RADIUS_LDU;
    for (let s = 0; s < rails.sites.length; s++) {
      const site = rails.sites[s];
      if (!site) continue;
      const distance = Math.hypot(site.x - x, site.z - z);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = s;
      }
    }
    if (best < 0) return false;
    this.throwSwitch(best);
    return true;
  }

  private readonly step = (): void => {
    if (!this.looping) return;
    this.poseVehicles();
    this.moveCamera();
    const now = performance.now();
    if (now - this.lastStatusMs >= STATUS_INTERVAL_MS) {
      this.lastStatusMs = now;
      this.publishStatus();
    }
    requestAnimationFrame(this.step);
  };

  private publishStatus(): void {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    if (!frame || !layout) return;
    const data = frame.data;
    const notice = this.newlyBlocked(data, layout);
    const trains = this.running.map((train, t) => {
      let off = 0;
      const end = train.firstVehicle + train.bodies.consist.vehicles.length;
      for (let v = train.firstVehicle; v < end; v++) {
        off += data[layout.bogiesOffTrackStart + v] ?? 0;
      }
      return {
        index: t,
        slot: this.editor.trainSlot(train.handle),
        renamable: this.editor.trainRenamable(train.handle),
        label: trainLabel(train.members),
        named: trainNamed(train.members),
        vehicles: train.bodies.consist.vehicles.length,
        lengthLdu: train.lengthLdu,
        speedLduPerS: data[layout.trainSpeedStart + t] ?? 0,
        direction: data[layout.trainDirectionStart + t] ?? 1,
        derailSpeedLduPerS: data[layout.trainDerailSpeedStart + t] ?? 0,
        bogiesOffTrack: off,
        blockedBy: this.obstacleLabels[train.blockedBy - 1] ?? null,
        heldBy: this.heldByLabel(data[layout.trainHeldStart + t]),
        heldByTrain: heldTrain(data[layout.trainHeldStart + t]),
        endAhead: (data[layout.trainEndAheadStart + t] ?? 0) === 1,
        xLdu: this.trainX(data, layout, train),
        zLdu: this.trainZ(data, layout, train),
      };
    });
    const states = data.subarray(layout.switchStart, layout.switchStart + layout.switches);
    const held = data.subarray(layout.switchHeldStart, layout.switchHeldStart + layout.switches);
    const released = this.lockReleased(held);
    const switches = this.switchesChanged(states, held)
      ? this.switchViews(states, held)
      : this.state.switches;
    const driven = trains[this.state.driven];
    const route = data[layout.routeStateStart + this.state.driven] ?? 0;
    const autopilot: PlayAutopilot =
      route === ROUTE_AUTOPILOT_RUNNING
        ? "running"
        : route === ROUTE_AUTOPILOT_DWELLING
          ? "dwelling"
          : route === ROUTE_AUTOPILOT_TURNING
            ? "turning"
            : "off";
    this.update({
      autopilot,
      ...(released && this.state.notice === this.lockNotice ? { notice: null } : {}),
      ...(notice === null ? {} : { notice, targetLduPerS: 0 }),
      trains,
      vehicles: driven?.vehicles ?? 0,
      trainLengthLdu: driven?.lengthLdu ?? 0,
      trainXLdu: driven?.xLdu ?? 0,
      trainZLdu: driven?.zLdu ?? 0,
      speedLduPerS: driven?.speedLduPerS ?? 0,
      direction: driven?.direction ?? 1,
      derailSpeedLduPerS: driven?.derailSpeedLduPerS ?? 0,
      bogiesOffTrack: driven?.bogiesOffTrack ?? 0,
      heldBy: driven?.heldBy ?? null,
      switches,
      tick: frame.tick,
    });
  }

  private newlyBlocked(data: Float64Array, layout: SimFrameLayout): string | null {
    let notice: string | null = null;
    for (let t = 0; t < this.running.length; t++) {
      const train = this.running[t];
      if (!train) continue;
      const blockedBy = data[layout.trainBlockedStart + t] ?? NOT_BLOCKED;
      if (blockedBy === train.blockedBy) continue;
      train.blockedBy = blockedBy;
      if (blockedBy === NOT_BLOCKED) continue;
      train.targetLduPerS = 0;
      if (t !== this.state.driven) continue;
      const model = this.obstacleLabels[blockedBy - 1] ?? "a model";
      notice = `${trainLabel(train.members)} stopped at ${model}`;
    }
    return notice;
  }

  private lockReleased(held: ArrayLike<number>): boolean {
    const refused = this.refusedSwitch;
    if (refused === NO_SWITCH || (held[refused] ?? NOT_HELD) !== NOT_HELD) return false;
    this.refusedSwitch = NO_SWITCH;
    return true;
  }

  private switchesChanged(states: ArrayLike<number>, held: ArrayLike<number>): boolean {
    let changed = false;
    const tick = this.sim.latestFrame()?.tick ?? -1;
    for (let s = 0; s < this.state.switches.length; s++) {
      const view = this.state.switches[s];
      if (!view) continue;
      const state = states[s] ?? STRAIGHT;
      const pending = this.thrownTo[s] ?? NOT_THROWN;
      const settled = this.throwsInFlight[s] === 0;
      const overridden =
        pending !== NOT_THROWN &&
        settled &&
        pending !== state &&
        tick > (this.throwSettledAt[s] ?? -1);
      if (view.diverging !== (state === DIVERGING)) {
        this.setByTrain[s] = pending === NOT_THROWN || overridden ? 1 : 0;
        changed = true;
      }
      if (pending !== NOT_THROWN && settled && (pending === state || overridden)) {
        this.thrownTo[s] = NOT_THROWN;
        if (overridden) this.setByTrain[s] = 1;
      }
      if (
        view.lockedBy !== this.heldByLabel(held[s]) ||
        view.refused !== (s === this.refusedSwitch) ||
        view.setByTrain !== (this.setByTrain[s] === 1)
      ) {
        changed = true;
      }
    }
    return changed;
  }

  private switchViews(states: ArrayLike<number>, held: ArrayLike<number> | null): PlaySwitchView[] {
    return (this.rails?.sites ?? []).map((site, index) => ({
      index,
      label: site.label,
      diverging: (states[index] ?? STRAIGHT) === DIVERGING,
      lockedBy: held === null ? null : this.heldByLabel(held[index]),
      refused: index === this.refusedSwitch,
      setByTrain: this.setByTrain[index] === 1,
      x: site.x,
      y: site.y,
      z: site.z,
    }));
  }

  private poseVehicles(): void {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    const rails = this.rails;
    if (!frame || !layout || !rails) return;
    const data = frame.data;
    for (let t = 0; t < this.running.length; t++) {
      const train = this.running[t];
      if (!train) continue;
      const leadingIsFront = (data[layout.trainFacingStart + t] ?? 1) > 0;
      const count = train.bodies.consist.vehicles.length;
      for (let k = 0; k < count; k++) {
        const v = train.firstVehicle + k;
        const at = layout.vehiclePoseStart + v * layout.vehiclePoseFloats;
        const off = data[layout.bogiesOffTrackStart + v] ?? 0;
        const onRails = rails.railTopY - train.bodies.railTopY(k);
        if (off === 0) {
          train.bodies.onRails(k, data, at, onRails);
          continue;
        }
        const onGround = -train.bodies.railTopY(k);
        const leadingBogie = leadingIsFront ? FRONT_BOGIE : REAR_BOGIE;
        const trailingBogie = leadingIsFront ? REAR_BOGIE : FRONT_BOGIE;
        const leadingY = off >= 1 ? onGround : onRails + rigidLift(data, at, leadingBogie);
        const trailingY = off >= 2 ? onGround : onRails + rigidLift(data, at, trailingBogie);
        const side = v % 2 === 0 ? 1 : -1;
        train.bodies.offRails(
          k,
          data,
          at,
          leadingIsFront ? leadingY : trailingY,
          leadingIsFront ? trailingY : leadingY,
          OFF_TRACK_YAW_RADIANS * side,
          OFF_TRACK_ROLL_RADIANS * side,
        );
      }
    }
  }
}
