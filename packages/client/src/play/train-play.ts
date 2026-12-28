import {
  RAIL_AIM_FLOATS,
  rigidLift,
  SPOT_EDGE,
  SPOT_OFFSET,
  type ConsistHandle,
} from "@brr/domain";
import type { SignalRecordV1, StationRecordV1 } from "@brr/schema/world";
import { STUD_LDU } from "@brr/math";
import {
  PROJECTED_IN_VIEW,
  PROJECTION_FLOATS,
  RAY_FLOATS,
  SCENE_BACKEND,
  type ISceneBackend,
} from "@brr/render";
import type {
  SimCommand,
  SimFrameLayout,
  SimRegroupCommand,
  SimTrainLoad,
  TrainSpec,
  VehicleEnd,
} from "@brr/sim";
import { inject, injectable } from "inversify";
import type { CapturedView, IEditorCamera } from "../camera/editor-camera.ts";
import type { IEditor } from "../edit/editor.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import type { IRunningGear } from "../running-gear/running-gear-editor.ts";
import type { PlayModel } from "./play-models.ts";
import {
  memberVehicles as membersVehicles,
  turnedVehicle,
  type ConsistVehicle,
} from "../sim/consist.ts";
import { consistLabel } from "../catalog/model-label.ts";
import type { ISimClient } from "../sim/sim-client.ts";
import { routeLifts, routeSegments, simTopology } from "../sim/sim-track-input.ts";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { catalogPartTitle } from "../bom/part-labels.ts";
import { errorText } from "../edit/error-text.ts";
import {
  EDITOR,
  EDITOR_CAMERA,
  LAYER_SERVICE,
  ENGINE_MODULES,
  LAYOUT_LINK,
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
import { playObstacleQuery } from "./play-model-query.ts";
import { playObstacles } from "./play-obstacles.ts";
import {
  packSignalModels,
  sameSignalModel,
  signalModel,
  signalViews,
  type PlaySignalState,
  type PlaySignalView,
  type SignalModel,
} from "./play-signals.ts";
import type { IEngineModules } from "../engine/engine-modules.ts";
import type { LayoutLink } from "../layout/layout-link.ts";
import { POSE_FRONT_PIVOT, POSE_REAR_PIVOT, rayMeetsVehicle } from "./vehicle-pick.ts";
import { ConsistBodies } from "../trains/consist-bodies.ts";
import {
  railPartAt,
  trainLabel,
  trainNamed,
  vehicleBoxes,
  type IRailYard,
  type TrainMember,
} from "../trains/rail-yard.ts";
import { BOX_FLOATS } from "../edit/local-box.ts";
import {
  pieceRecord,
  type PieceRefs,
  type RailTrack,
  type SwitchBranch,
} from "../trains/rail-track.ts";
import type { IVehicleIds } from "../trains/vehicle-ids.ts";

export type PlayStatus = "idle" | "waiting" | "loading" | "running" | "empty" | "error";
export type PlayMissing = "track" | "train";

export interface SwitchLock {
  readonly why: string;
  readonly unlock: string;
  readonly notice: string;
}

export function trainName(train: Pick<PlayTrainView, "index" | "label" | "named">): string {
  return train.named ? train.label : `${train.index + 1} · ${train.label}`;
}

function switchLock(
  label: string,
  holder: string,
  hold: number,
  reversed: boolean,
  derailed: boolean,
  layout: SimFrameLayout,
): SwitchLock {
  const onward = reversed ? "Back" : "Forward";
  const away = reversed ? "Forward" : "Back";
  let where = `${holder} is on it`;
  let unlock = `Drive ${holder} off this switch to unlock it`;
  if (hold === layout.switchHoldAhead) {
    where = `${holder} is about to reach it`;
    unlock = `Use ${away} to move ${holder} away and unlock it`;
  } else if (hold === layout.switchHoldBehind) {
    where = `${holder} has only just left it`;
    unlock = `Use ${onward} to move ${holder} a little further and unlock it`;
  }
  if (derailed) unlock = `Rerail ${holder}, then drive it clear of this switch to unlock it`;
  return {
    why: `Locked: ${where}`,
    unlock,
    notice: `${label} is locked: ${where}. ${unlock}.`,
  };
}

export interface PlaySwitchView {
  readonly index: number;
  readonly label: string;
  readonly leg: number;
  readonly branch: SwitchBranch | null;
  readonly branches: number;
  readonly lock: SwitchLock | null;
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
  readonly targetLduPerS: number;
  readonly speedLduPerS: number;
  readonly direction: number;
  readonly derailSpeedLduPerS: number;
  readonly bogiesOffTrack: number;
  readonly blockedBy: string | null;
  readonly heldBy: string | null;
  readonly heldByTrain: number | null;
  readonly endAhead: boolean;
  readonly signal: string | null;
  readonly xLdu: number;
  readonly zLdu: number;
  readonly route: number;
  readonly routes: ReadonlyArray<PlayRouteView>;
  readonly autopilot: PlayAutopilot;
  readonly active?: boolean;
  readonly uncoupleAfter?: ReadonlyArray<number>;
  readonly coupleWith?: number | null;
}

export interface PlayRouteView {
  readonly index: number;
  readonly kind: "loop" | "shuttle";
  readonly behind: boolean;
  readonly lengthLdu: number;
  readonly edges: Int32Array;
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
  readonly refusedThrows: number;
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
  readonly signals: ReadonlyArray<PlaySignalView>;
  readonly choosingSignals: boolean;
  readonly markingStations: boolean;
  readonly stationsNotice: string | null;
  readonly autopilot: PlayAutopilot;
  readonly openEnds: number;
  readonly derailAtOpenEnds: boolean;
  readonly camera: PlayCameraMode;
  readonly tick: number;
  readonly routable: boolean;
}

export interface ITrainPlay {
  subscribe(listener: () => void): () => void;
  snapshot(): PlaySnapshot;
  start(): Promise<void>;
  puttingDown(): boolean;
  stop(): void;
  drive(signedSpeedLduPerS: number): void;
  toggleRun(): void;
  chooseDriven(train: number): void;
  uncouple(cut: number): void;
  couple(): void;
  route(train: number, route: number): void;
  runAll(): void;
  renameTrain(train: number, name: string, eventTimeMs: number): void;
  throwSwitch(index: number): void;
  setAutopilot(on: boolean): void;
  setMarkingStations(on: boolean): void;
  removeStation(index: number): void;
  setChoosingSignals(on: boolean): void;
  setSignal(index: number, state: PlaySignalState): void;
  rerail(): void;
  setCamera(mode: PlayCameraMode): void;
  setDerailAtOpenEnds(on: boolean): void;
  click(ndcX: number, ndcY: number): boolean;
  projectSwitches(out: Float64Array): void;
  projectStations(out: Float64Array): void;
  projectSignals(out: Float64Array): void;
  projectTrains(out: Float64Array): void;
  routeLines(): PlayRouteLines;
  projectRouteLines(out: Float64Array): void;
}

export interface PlayRouteLine {
  readonly train: number;
  readonly first: number;
  readonly count: number;
}

export interface PlayRouteLines {
  readonly lines: ReadonlyArray<PlayRouteLine>;
  readonly points: number;
}

function playMissing(yard: Pick<IRailYard, "rails" | "trains">): PlayMissing | null {
  if (!yard.rails()) return "track";
  return yard.trains().length === 0 ? "train" : null;
}

export function playing(status: PlayStatus): boolean {
  return status === "loading" || status === "running";
}

export function underWay(run: Pick<PlayTrainView, "targetLduPerS" | "autopilot">): boolean {
  return run.targetLduPerS !== 0 || run.autopilot !== "off";
}

export function inPlay(status: PlayStatus): boolean {
  return status !== "idle";
}

const MISSING_REASON: Readonly<Record<PlayMissing, ReasonCode>> = {
  track: REASON.noTrack,
  train: REASON.noTrain,
};

const ROUTE_AUTOPILOT_RUNNING = 5;
const ROUTE_AUTOPILOT_DWELLING = 6;
const ROUTE_AUTOPILOT_TURNING = 8;
const AUTOPILOTS: ReadonlyMap<number, PlayAutopilot> = new Map([
  [ROUTE_AUTOPILOT_RUNNING, "running"],
  [ROUTE_AUTOPILOT_DWELLING, "dwelling"],
  [ROUTE_AUTOPILOT_TURNING, "turning"],
]);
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
const MANUAL_ROUTE = -1;
const ROUTE_LINE_SAMPLES = 5;
const ACCELERATION_LDU_PER_S2 = 150;
const BRAKING_LDU_PER_S2 = 300;
const LONGEST_SKID_LDU = MAX_SPEED_LDU_PER_S ** 2 / (2 * BRAKING_LDU_PER_S2);
const SWITCH_PICK_RADIUS_LDU = 4 * STUD_LDU;
const STATUS_INTERVAL_MS = 100;
const ENGINE_SILENCE_LIMIT_MS = 10_000;
const LONGEST_COUNTED_STEP_MS = 100;
const NO_TICK = -1;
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

function taggedVehicle(train: RunningTrain): number {
  const count = train.bodies.consist.vehicles.length;
  const middle = (count - 1) / 2;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let k = 0; k < count; k++) {
    if (!train.bodies.shown(k)) continue;
    const distance = Math.abs(k - middle);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = k;
    }
  }
  return best;
}

function everyVehicleShown(train: RunningTrain): boolean {
  for (let k = 0; k < train.bodies.consist.vehicles.length; k++) {
    if (!train.bodies.shown(k)) return false;
  }
  return true;
}

function trainShown(train: RunningTrain): boolean {
  for (let k = 0; k < train.bodies.consist.vehicles.length; k++) {
    if (train.bodies.shown(k)) return true;
  }
  return false;
}

interface PlayCar {
  readonly vehicle: ConsistVehicle;
  readonly model: PlayModel;
  readonly member: TrainMember;
  readonly halfWidth: number;
  readonly height: number;
}

function vehicleEnds(vehicle: ConsistVehicle): readonly [VehicleEnd, VehicleEnd] {
  const end = (front: boolean): VehicleEnd => {
    if (front ? vehicle.sharedBogies?.front : vehicle.sharedBogies?.rear) return "sharedBogie";
    return (front ? vehicle.couplers.front : vehicle.couplers.rear) ? "coupler" : "none";
  };
  return [end(true), end(false)];
}

function uncouplePoints(train: RunningTrain): number[] {
  if (train.active === false) return [];
  const vehicles = train.bodies.consist.vehicles;
  const cuts: number[] = [];
  for (let k = 1; k < vehicles.length; k++) {
    const before = vehicles[k - 1];
    const after = vehicles[k];
    if (
      before &&
      after &&
      vehicleEnds(before)[1] === "coupler" &&
      vehicleEnds(after)[0] === "coupler"
    ) {
      cuts.push(k);
    }
  }
  return cuts;
}

function runningLabel(train: RunningTrain): string {
  return train.playLabel ?? trainLabel(train.members);
}

interface RunningTrain {
  readonly members: ReadonlyArray<TrainMember>;
  readonly active?: boolean;
  readonly anchor?: number;
  readonly playLabel?: string | undefined;
  readonly playNamed?: boolean | undefined;
  readonly handle: ConsistHandle;
  readonly bodies: ConsistBodies;
  readonly firstVehicle: number;
  readonly lengthLdu: number;
  readonly vehicleLengths: Float64Array;
  readonly halfWidths: Float64Array;
  readonly heights: Float64Array;
  readonly carried: boolean;
  targetLduPerS: number;
  resumeLduPerS: number;
  blockedBy: number;
  readonly routes: ReadonlyArray<PlayRouteView>;
  drivesInFlight: number;
  driveSettledAt: number;
}

const IDLE: PlaySnapshot = {
  status: "idle",
  missing: null,
  error: null,
  notice: null,
  refusedThrows: 0,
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
  signals: [],
  choosingSignals: false,
  markingStations: false,
  stationsNotice: null,
  autopilot: "off",
  openEnds: 0,
  derailAtOpenEnds: false,
  camera: "follow",
  tick: 0,
  routable: false,
};

@injectable()
export class TrainPlay implements ITrainPlay {
  private readonly listeners = new Set<() => void>();
  private state: PlaySnapshot = IDLE;
  private running: RunningTrain[] = [];
  private cars: PlayCar[] = [];
  private regrouping = false;
  private layersWereHidden = false;
  private layout: SimFrameLayout | null = null;
  private rails: RailTrack | null = null;
  private looping = false;
  private lastStatusMs = 0;
  private lastStepMs = 0;
  private engineSession = -1;
  private lastTick = NO_TICK;
  private silentMs = 0;
  private readonly riding = new RidingCamera();
  private readonly framing = new TrainFraming();
  private readonly headPoint = new Float64Array(2);
  private readonly spot = new Float64Array(RAIL_AIM_FLOATS);
  private followedStations: ReadonlyArray<StationRecordV1> | null = null;
  private followedSignals: ReadonlyArray<SignalRecordV1> | null = null;
  private signalModels: ReadonlyArray<SignalModel> = [];
  private signalLocations: Float64Array | undefined;
  private startHeads: number[] = [];
  private carStartHeads: number[] = [];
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
  private putDownOwed = false;
  private recheckReady: (() => void) | null = null;
  private linesKey = "";
  private linesRails: RailTrack | null = null;
  private lines: PlayRouteLines = { lines: [], points: 0 };
  private linePoints = new Float64Array(0);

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
    @inject(LAYER_SERVICE) private readonly layers: Pick<ILayerService, "subscribe">,
    @inject(ENGINE_MODULES) private readonly engine: IEngineModules,
    @inject(LAYOUT_LINK) private readonly layoutLink: LayoutLink,
  ) {
    layers.subscribe(() => {
      if (this.state.status === "running") this.poseVehicles();
    });
    this.editorCamera.subscribeFraming(() => this.setCamera("free"));
    this.editor.subscribe(() => this.followStations());
    this.editor.onWorldClosed(() => this.stop());
    this.sim.onStopped((error) => {
      if (this.engineSession === this.session) this.fail(error);
    });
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
    if (this.state.status !== "idle" && this.state.status !== "error") return;
    this.session++;
    this.enteredView ??= this.editorCamera.captureView();
    this.editorCamera.storeInstead(this.enteredView);
    const session = this.session;
    this.putDownOwed = true;
    this.editor.afterInput(() => {
      if (session !== this.session) return;
      this.editor.chooseItem(null);
      this.putDownOwed = false;
      queueMicrotask(() => this.recheckReady?.());
    });
    this.update({ ...this.kept(), status: "waiting" });
    await this.startWhenReady(this.session);
  }

  puttingDown(): boolean {
    return this.putDownOwed && this.state.status === "waiting";
  }

  private editorReady(): boolean {
    const { status, studChecks } = this.editor.snapshot();
    return (
      status === "ready" && studChecks === 0 && !this.putDownOwed && !this.editor.layoutWaiting()
    );
  }

  private startWhenReady(session: number): Promise<void> {
    if (this.editorReady()) return this.run(session);
    return new Promise((resolve) => {
      const ready = (): void => {
        if (!this.editorReady()) return;
        this.stopWaiting = null;
        this.recheckReady = null;
        unsubscribe();
        unsubscribeWaiting();
        resolve(this.run(session));
      };
      const unsubscribe = this.editor.subscribe(ready);
      const unsubscribeWaiting = this.editor.subscribeLayoutWaiting(ready);
      this.recheckReady = ready;
      this.stopWaiting = () => {
        this.recheckReady = null;
        unsubscribe();
        unsubscribeWaiting();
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
      const loaded = await this.load(session);
      if (!loaded || session !== this.session) return;
      this.looping = true;
      this.lastTick = NO_TICK;
      this.silentMs = 0;
      this.sim.run(true);
      this.update({ status: "running", targetLduPerS: 0 });
      this.riding.reset();
      this.frameWhenReady = this.state.camera === "follow";
      requestAnimationFrame(this.step);
    } catch (error) {
      if (session === this.session) this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (!playing(this.state.status)) return;
    this.session++;
    this.halt();
    const message = errorText(error);
    this.update({ ...this.kept(), status: "error", error: message });
    reportRefused(this.outcomes, RUN_PLAY, {
      code: REASON.explained,
      subjects: [],
      detail: message,
    });
  }

  private send(command: SimCommand, settled?: (accepted: boolean) => void): void {
    const session = this.session;
    void this.sim.command(command).then(
      (accepted) => {
        if (session === this.session) settled?.(accepted);
      },
      (error: unknown) => {
        if (session === this.session) this.fail(error);
      },
    );
  }

  private async load(session: number): Promise<boolean> {
    const rails = this.yard.rails();
    const placed = this.yard.trains();
    if (!rails || placed.length === 0) throw new Error("the rails changed while Play started");
    const models = new Set([
      ...placed.flatMap((train) => train.members.map(({ model }) => model)),
      ...this.yard.carriers(),
    ]);
    await this.runningGear.setModels([...models].map((model) => model.gear));
    if (session !== this.session) return false;
    const consists = placed.map((train) => {
      const vehicles: ConsistVehicle[] = [];
      const vehicleModels: PlayModel[] = [];
      const halfWidths: number[] = [];
      const heights: number[] = [];
      const cars: PlayCar[] = [];
      for (const member of train.members) {
        const { model, reversed, only } = member;
        const gear = this.runningGear.effectiveVehicles(model.gear);
        const memberVehicles = membersVehicles(
          model.model,
          model.name,
          reversed,
          only ? railPartAt(rails, train.head.edge) : rails.railPart,
          gear,
          only,
        );
        const boxes = vehicleBoxes(model, memberVehicles);
        memberVehicles.forEach((vehicle, v) => {
          vehicles.push(vehicle);
          vehicleModels.push(model);
          halfWidths.push(halfWidthOf(boxes, v));
          heights.push(heightOf(boxes, v));
          cars.push({
            vehicle,
            model,
            member: { ...member, only: [vehicle.vehicle] },
            halfWidth: halfWidthOf(boxes, v),
            height: heightOf(boxes, v),
          });
        });
      }
      return { train, vehicles, vehicleModels, halfWidths, heights, cars };
    });
    this.cars = consists.flatMap(({ cars }) => cars);
    const loads: SimTrainLoad[] = consists.map(({ train, vehicles }) => ({
      spec: {
        vehicles: vehicles.map((vehicle) => ({ ...vehicle.spec, ends: vehicleEnds(vehicle) })),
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
          partTitle: (index) => {
            const part = this.catalog.parts()[index];
            return part
              ? catalogPartTitle(part, () => this.catalog.parts())
              : `palette part ${index}`;
          },
          select: playObstacleQuery(this.layoutLink, rails, LONGEST_SKID_LDU),
        })
      : null;
    const riding = new Set([...this.yard.ridingInstances().keys()].map((model) => model.id));
    const signalModels = (this.yard.obstacleModels()?.models() ?? [])
      .filter(
        (model) =>
          model.placeable.kind === "model" &&
          (model.carried === null || model.carried.bodyBox !== null) &&
          !riding.has(model.id),
      )
      .map((model) => signalModel(model, this.pieceRefs.refOf(model.handle.refId)));
    const savedSignals = this.editor.signals();
    const layout = await this.engine.module("layout");
    if (session !== this.session) return false;
    this.engineSession = session;
    const loaded = await this.sim.load({
      ...(layout ? { layout } : {}),
      graph: simTopology(rails.graph),
      routeSegments: routeSegments(rails.graph, rails.play.layout, rails.play.pieces),
      routeLifts: routeLifts(rails.graph, rails.play.layout, rails.railLift),
      switchStates: rails.switchStates,
      capacity: { trains: loads.length, vehicles: vehicleCount },
      trains: loads,
      autopilotSeed: null,
      openEnds: this.state.derailAtOpenEnds ? "derail" : "brake",
      ...(obstacles ? { obstacles: obstacles.obstacles } : {}),
      ...(signalModels.length > 0
        ? { trackside: packSignalModels(signalModels, savedSignals) }
        : {}),
    });
    if (session !== this.session) return false;
    this.rails = rails;
    this.signalModels = signalModels;
    this.signalLocations = loaded.trackside;
    this.followedSignals = savedSignals;
    this.startHeads = placed.map((train) => train.head.edge);
    this.carStartHeads = consists.flatMap(({ cars }, t) =>
      cars.map(() => placed[t]?.head.edge ?? NO_START_EDGE),
    );
    const stations = this.savedStations();
    this.sendStations();
    this.obstacleLabels = obstacles?.labels ?? [];
    this.layout = loaded.layout;
    this.rails = rails;
    this.clearTrains();
    this.carOrder = this.cars.map((_, index) => index);
    this.regrouping = false;
    this.yard.park(true);
    let firstVehicle = 0;
    this.running = consists.map(({ train, vehicles, vehicleModels, halfWidths, heights }, t) => {
      const first = firstVehicle;
      const offered = loaded.routes[t] ?? [];
      firstVehicle += vehicles.length;
      return {
        vehicleLengths: Float64Array.from(vehicles, (vehicle) => vehicle.spec.lengthLdu),
        halfWidths: Float64Array.from(halfWidths),
        heights: Float64Array.from(heights),
        members: train.members,
        handle: train.handle,
        carried: train.members.some((member) => member.inside !== undefined),
        label: trainLabel(train.members),
        bodies: new ConsistBodies(this.backend, this.vehicleIds, {
          vehicles,
          vehicleModels,
          parts: train.consist.parts,
          colors: train.consist.colors,
        }),
        firstVehicle: first,
        anchor: first,
        lengthLdu: vehicles.reduce((sum, vehicle) => sum + vehicle.spec.lengthLdu, 0),
        targetLduPerS: 0,
        resumeLduPerS: MAX_SPEED_LDU_PER_S / 2,
        blockedBy: NOT_BLOCKED,
        routes: offered.map((route, index) => ({
          index,
          kind: route.kind,
          behind: route.behind,
          lengthLdu: route.lengthLdu,
          edges: route.edges,
        })),
        drivesInFlight: 0,
        driveSettledAt: 0,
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
      signals: signalViews(signalModels, loaded.trackside, savedSignals),
      stationsNotice: stationsNotice(stations),
      switches: this.switchViews(rails.switchStates, null, null),
      openEnds: rails.graph.openEnds.length,
      routable: loaded.routes.some((routes) => routes.length > 0),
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
    this.editorCamera.storeInstead(null);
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
    this.send({ kind: "openEnds", rule: on ? "derail" : "brake" });
  }

  private halt(): void {
    this.looping = false;
    this.sim.run(false);
    this.clearTrains();
    this.layout = null;
    this.rails = null;
    this.signalModels = [];
    this.signalLocations = undefined;
    this.followedSignals = null;
  }

  private clearTrains(): void {
    for (const train of this.running) {
      if (train.active !== false) train.bodies.dispose();
    }
    this.running = [];
    this.regrouping = false;
    this.yard.park(false);
  }

  chooseDriven(train: number): void {
    const chosen = this.running[train];
    if (this.state.status !== "running" || !chosen || chosen.active === false) return;
    const another = train !== this.state.driven;
    this.update({ driven: train, targetLduPerS: chosen.targetLduPerS, notice: null });
    this.publishStatus();
    if (!another) return;
    this.riding.reset();
    this.frameWhenReady = this.state.camera === "follow";
  }

  uncouple(cut: number): void {
    const index = this.state.driven;
    const train = this.running[index];
    if (!train || this.state.status !== "running" || this.regrouping) return;
    const order = this.carOrder;
    const anchorAt = order
      .slice(train.firstVehicle, train.firstVehicle + train.bodies.consist.vehicles.length)
      .indexOf(train.anchor ?? train.firstVehicle);
    this.regroup({ kind: "uncouple", train: index, cut, keepRear: anchorAt >= cut });
  }

  couple(): void {
    const index = this.state.driven;
    const other = this.state.trains[index]?.coupleWith;
    if (other === undefined || other === null || this.state.status !== "running") return;
    this.regroup({ kind: "couple", train: index, other });
  }

  private carOrder: number[] = [];

  private regroup(command: SimRegroupCommand): void {
    if (this.regrouping) return;
    this.regrouping = true;
    const session = this.session;
    void this.sim
      .regroup(command)
      .then((result) => {
        if (session !== this.session) return;
        if (result === null) {
          this.update({
            notice:
              command.kind === "couple"
                ? "Stop both trains with their couplers touching to couple them."
                : "Stop the train before uncoupling its cars.",
          });
          return;
        }
        const previous = this.running;
        const order = result.vehicleOrder;
        this.carOrder = Array.from({ length: order.length / 3 }, (_, v) => order[v * 3] ?? 0);
        const starts = new Map<number, { first: number; count: number }>();
        for (let v = 0; v < this.carOrder.length; v++) {
          const t = order[v * 3 + 2] ?? 0;
          const range = starts.get(t);
          if (range) range.count++;
          else starts.set(t, { first: v, count: 1 });
        }
        const template = previous[command.train];
        if (!template) return;
        for (const train of previous) {
          if (train.active !== false) train.bodies.dispose();
        }
        this.running = Array.from({ length: result.layout.trains }, (_, t) => {
          const old = previous[t];
          const range = starts.get(t);
          const base = old ?? template;
          if (!range) {
            return {
              ...base,
              active: false,
              members: base.members,
              vehicleLengths: new Float64Array(0),
              targetLduPerS: 0,
              routes: [],
            };
          }
          const indices = Array.from({ length: range.count }, (_unused, k) => range.first + k);
          const cars = indices.map((v) => this.cars[order[v * 3] ?? 0]);
          const vehicles = indices.flatMap((v) => {
            const car = this.cars[order[v * 3] ?? 0];
            if (!car) return [];
            return [order[v * 3 + 1] === 1 ? turnedVehicle(car.vehicle) : car.vehicle];
          });
          const present = cars.filter((car): car is PlayCar => car !== undefined);
          const changed =
            t === command.train ||
            (command.kind === "couple"
              ? t === command.other
              : old === undefined || old.active === false);
          const firstCar = order[range.first * 3] ?? 0;
          let anchor = old?.anchor ?? firstCar;
          if (!indices.some((v) => order[v * 3] === anchor)) anchor = firstCar;
          const anchorCar = this.cars[anchor];
          const keepName =
            old !== undefined &&
            old.active !== false &&
            indices.some((v) => order[v * 3] === (old.anchor ?? old.firstVehicle));
          const named = keepName && (old.playNamed ?? trainNamed(old.members));
          const playLabel = named
            ? runningLabel(old)
            : consistLabel([
                anchorCar?.model.label ?? "",
                ...present.slice(1).map((car) => car.model.label),
              ]);
          const members = present.map((car) => car.member);
          const routes = result.routes[t] ?? [];
          return {
            ...base,
            active: true,
            anchor,
            members,
            playLabel: changed ? playLabel : old?.playLabel,
            playNamed: changed ? named : old?.playNamed,
            carried: members.some((member) => member.inside !== undefined),
            vehicleLengths: Float64Array.from(vehicles, (vehicle) => vehicle.spec.lengthLdu),
            halfWidths: Float64Array.from(present, (car) => car.halfWidth),
            heights: Float64Array.from(present, (car) => car.height),
            bodies: new ConsistBodies(this.backend, this.vehicleIds, {
              vehicles,
              vehicleModels: present.map((car) => car.model),
              parts: this.catalog.parts(),
              colors: template.bodies.consist.colors,
            }),
            firstVehicle: range.first,
            lengthLdu: vehicles.reduce((sum, vehicle) => sum + vehicle.spec.lengthLdu, 0),
            targetLduPerS: changed ? 0 : base.targetLduPerS,
            blockedBy: changed ? NOT_BLOCKED : base.blockedBy,
            routes: routes.map((route, index) => ({
              index,
              kind: route.kind,
              behind: route.behind,
              lengthLdu: route.lengthLdu,
              edges: route.edges,
            })),
            drivesInFlight: 0,
          };
        });
        if (command.kind === "uncouple") {
          for (let t = 0; t < this.running.length; t++) {
            const train = this.running[t];
            const before = previous[t];
            if (
              train &&
              train.active !== false &&
              (before === undefined || before.active === false)
            ) {
              const start =
                this.carStartHeads[train.anchor ?? train.firstVehicle] ??
                this.startHeads[command.train];
              if (start !== undefined) this.startHeads[t] = start;
            }
          }
        }
        this.sendTrainStops();
        this.layout = result.layout;
        this.linesKey = "";
        this.update({
          driven:
            this.running[this.state.driven]?.active === false ? command.train : this.state.driven,
          targetLduPerS: 0,
          autopilot: "off",
          notice: null,
          routable: this.running.some((train) => train.active !== false && train.routes.length > 0),
        });
        this.poseVehicles();
        this.publishStatus();
      })
      .catch((error: unknown) => {
        if (session === this.session) this.fail(error);
      })
      .finally(() => {
        if (session === this.session) this.regrouping = false;
      });
  }

  setAutopilot(on: boolean): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train || this.state.derailSpeedLduPerS > 0) return;
    if (!on) {
      this.drive(0);
      return;
    }
    this.send({ kind: "autopilot", train: this.state.driven, on: true }, (accepted) => {
      if (!accepted) return;
      train.targetLduPerS = 0;
      this.update({ autopilot: "running", targetLduPerS: 0, notice: null });
    });
  }

  setMarkingStations(on: boolean): void {
    if (this.state.status !== "running") return;
    this.update({ markingStations: on, ...(on ? { choosingSignals: false } : {}) });
  }

  setChoosingSignals(on: boolean): void {
    if (this.state.status !== "running") return;
    this.update({ choosingSignals: on, ...(on ? { markingStations: false } : {}) });
  }

  setSignal(index: number, state: PlaySignalState): void {
    const chosen = this.signalModels[index];
    if (this.state.status !== "running" || !chosen || !chosen.model.handle.live) return;
    const rest = this.editor.signals().filter((signal) => !sameSignalModel(signal, chosen.record));
    const next = state === "off" ? rest : [...rest, { ...chosen.record, state }];
    if (!this.editor.setSignals(next)) {
      this.update({ notice: "This world is read-only, so its signals can't be changed." });
      return;
    }
    this.followSignals();
  }

  private followSignals(): void {
    const saved = this.editor.signals();
    if (saved === this.followedSignals || this.signalLocations === undefined) return;
    this.followedSignals = saved;
    this.send({
      kind: "trackside",
      models: packSignalModels(this.signalModels, saved),
    });
    this.update({ signals: signalViews(this.signalModels, this.signalLocations, saved) });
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
      const y = rails.railHeight(head.edge, head.offsetLdu);
      const side = station.stopSide === "left" ? 1 : station.stopSide === "right" ? -1 : 0;
      if (side === 0) return { index, id: station.id, gone: false, x, y, z };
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
        y,
        z: z + nz * side * STATION_SIDE_LDU,
      };
    });
  }

  private followStations(): void {
    if (this.editor.stations() !== this.followedStations) this.syncStations();
    this.followSignals();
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
      this.send({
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
      this.send({
        kind: "station",
        id: station.id,
        edge: head.edge,
        offsetLdu: head.offsetLdu,
        dwellTicks: station.dwellTicks,
        on: true,
      });
    }
    this.sendTrainStops();
  }

  private sendTrainStops(): void {
    const rails = this.rails;
    if (!rails) return;
    this.startHeads.forEach((edge, train) => {
      if (this.running[train]?.active === false) return;
      const anchor = rails.anchorOf({ edge, offsetLdu: 0 });
      const piece = anchor ? pieceRecord(rails.play.pieces, anchor.track, this.pieceRefs) : null;
      const route = this.editor
        .stationRoutes()
        .find((candidate) => piece !== null && samePiece(candidate.train, piece));
      this.send({ kind: "trainStops", train, stops: route ? route.stops : null });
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

  private toggleStation(rails: RailTrack): boolean {
    const { network, railTopY } = rails;
    if (!network.nearestUnderRay(this.ray, railTopY, STATION_PICK_RADIUS_LDU, this.spot)) {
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
    train.drivesInFlight++;
    this.send({ kind: "drive", train: this.state.driven, signedSpeedLduPerS: target }, () => {
      train.drivesInFlight--;
      train.driveSettledAt = this.sim.latestFrame()?.tick ?? 0;
    });
  }

  route(train: number, route: number): void {
    const running = this.running[train];
    if (this.state.status !== "running" || !running || !this.state.routable) return;
    if (route !== MANUAL_ROUTE && !running.routes[route]) return;
    running.targetLduPerS = route === MANUAL_ROUTE ? 0 : this.state.maxSpeedLduPerS / 2;
    if (train === this.state.driven) this.update({ targetLduPerS: running.targetLduPerS });
    this.send({ kind: "route", train, route }, (accepted) => {
      if (!accepted) {
        running.targetLduPerS = 0;
        this.update({
          notice: `${runningLabel(running)} isn't on that route now. Drive it back onto it first.`,
        });
      } else if (route === MANUAL_ROUTE) {
        this.send({ kind: "drive", train, signedSpeedLduPerS: 0 });
      }
      this.publishStatus();
    });
    this.update({ notice: null });
  }

  runAll(): void {
    if (this.state.status !== "running" || !this.state.routable) return;
    for (const train of this.running) {
      if (train.active !== false && train.routes.length > 0)
        train.targetLduPerS = this.state.maxSpeedLduPerS / 2;
    }
    const driven = this.running[this.state.driven];
    this.update({ targetLduPerS: driven?.targetLduPerS ?? 0, notice: null });
    this.send({ kind: "dispatch" }, () => this.publishStatus());
  }

  toggleRun(): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train) return;
    this.drive(underWay(this.state) ? 0 : train.resumeLduPerS);
  }

  throwSwitch(index: number): void {
    if (this.state.status !== "running") return;
    const current = this.state.switches[index];
    const legs = this.rails?.legCount(index) ?? 0;
    if (!current || legs === 0) return;
    const pending = this.thrownTo[index] ?? NOT_THROWN;
    const from = pending === NOT_THROWN ? current.leg : pending;
    const state = (from + 1) % legs;
    this.thrownTo[index] = state;
    this.throwsInFlight[index] = (this.throwsInFlight[index] ?? 0) + 1;
    this.send({ kind: "switch", switchIndex: index, state }, (accepted) => {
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
      this.update({
        notice: this.lockNotice,
        refusedThrows: this.state.refusedThrows + 1,
      });
      this.publishStatus();
    });
  }

  private lockedNotice(index: number, label: string): string {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    const lock = frame && layout ? this.lockOf(frame.data, layout, index, label) : null;
    return lock?.notice ?? `${label} is locked`;
  }

  private lockOf(
    data: Float64Array,
    layout: SimFrameLayout,
    index: number,
    label: string,
  ): SwitchLock | null {
    const holder = heldTrain(data[layout.switchHeldStart + index]);
    const train = holder === null ? undefined : this.running[holder];
    if (holder === null || !train) return null;
    return switchLock(
      label,
      trainName({
        index: holder,
        label: trainLabel(train.members),
        named: trainNamed(train.members),
      }),
      data[layout.switchHoldStart + index] ?? 0,
      (data[layout.trainFacingStart + holder] ?? 1) < 0,
      (data[layout.trainDerailSpeedStart + holder] ?? 0) > 0,
      layout,
    );
  }

  private lockChanged(view: PlaySwitchView, data: Float64Array, layout: SimFrameLayout): boolean {
    return this.lockOf(data, layout, view.index, view.label)?.notice !== view.lock?.notice;
  }

  private heldByLabel(held: number | undefined): string | null {
    if (held === undefined || held === NOT_HELD) return null;
    const train = this.running[held - 1];
    return train ? runningLabel(train) : null;
  }

  rerail(): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train) return;
    train.targetLduPerS = 0;
    this.update({ targetLduPerS: 0, notice: null });
    this.send({ kind: "rerail", train: this.state.driven }, (accepted) => {
      if (accepted) return;
      const label = trainLabel(train.members);
      this.update({
        notice: `Another train stands where ${label} would go back on the rails. Move it away first.`,
      });
    });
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
    const railY = rails.railTopY + this.trainLift(frame.data, layout, train);
    const half = Math.max(train.lengthLdu * FRAME_TRAIN_LENGTHS, MIN_FRAME_HALF_LDU);
    this.editorCamera.frameFollowed({
      minX: x - half,
      minY: railY,
      minZ: z - half,
      maxX: x + half,
      maxY: railY,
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
        rails.railTopY + this.trainLift(frame.data, layout, train),
        this.trainZ(frame.data, layout, train),
        FOLLOW_VIEW_SHARE,
      );
      return;
    }
    this.frameTrain(frame.data, layout, this.state.driven, train, rails);
    if (mode === "cab") this.editorCamera.placeView(this.riding.cab(this.framing));
    else {
      const length = train.bodies.writeCorners();
      this.editorCamera.placeChasedTrain(
        this.riding.chase(this.framing),
        train.bodies.corners,
        length,
      );
    }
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

  private trainLift(data: Float64Array, layout: SimFrameLayout, train: RunningTrain): number {
    const first = layout.vehiclePoseStart + train.firstVehicle * layout.vehiclePoseFloats;
    const last = first + (train.bodies.consist.vehicles.length - 1) * layout.vehiclePoseFloats;
    return (rigidLift(data, first, BODY) + rigidLift(data, last, BODY)) / 2;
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
      const at = s * PROJECTION_FLOATS;
      if (view) this.backend.projectToNdc(view.x, view.y, view.z, out, at);
      if (this.rails?.switchHidden(s)) out[at + PROJECTED_IN_VIEW] = 0;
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

  projectSignals(out: Float64Array): void {
    const signals = this.state.signals;
    const count = Math.min(signals.length, Math.floor(out.length / PROJECTION_FLOATS));
    for (let s = 0; s < count; s++) {
      const view = signals[s];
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
      if (!train || train.active === false) {
        out[t * PROJECTION_FLOATS + PROJECTED_IN_VIEW] = 0;
        continue;
      }
      const tagged = taggedVehicle(train);
      const at = layout.vehiclePoseStart + (train.firstVehicle + tagged) * layout.vehiclePoseFloats;
      const partly = tagged !== 0 || !everyVehicleShown(train);
      this.backend.projectToNdc(
        partly ? (frame.data[at] ?? 0) : this.trainX(frame.data, layout, train),
        rails.railTopY +
          (partly ? rigidLift(frame.data, at, BODY) : this.trainLift(frame.data, layout, train)),
        partly ? (frame.data[at + 1] ?? 0) : this.trainZ(frame.data, layout, train),
        out,
        t * PROJECTION_FLOATS,
      );
      if (!trainShown(train)) out[t * PROJECTION_FLOATS + PROJECTED_IN_VIEW] = 0;
    }
  }

  routeLines(): PlayRouteLines {
    const rails = this.rails;
    const chosen = this.state.trains.map((train) => train.route).join(",");
    if (this.linesKey === chosen && this.linesRails === rails) return this.lines;
    this.linesKey = chosen;
    this.linesRails = rails;
    const lines: PlayRouteLine[] = [];
    let points = 0;
    const edgesOf: Int32Array[] = [];
    if (rails && this.state.status === "running") {
      for (const train of this.state.trains) {
        const edges = train.routes[train.route]?.edges;
        if (!edges) continue;
        const seen = new Set<number>();
        const unique = Array.from(edges).filter((edge) => {
          const piece = edge >> 1;
          if (seen.has(piece)) return false;
          seen.add(piece);
          return true;
        });
        edgesOf.push(Int32Array.from(unique));
        for (let k = 0; k < unique.length; k++) {
          lines.push({ train: train.index, first: points, count: ROUTE_LINE_SAMPLES });
          points += ROUTE_LINE_SAMPLES;
        }
      }
    }
    this.linePoints = new Float64Array(points * 3);
    let at = 0;
    if (rails) {
      for (const edges of edgesOf) {
        for (const edge of edges) {
          rails.edgeLine(edge, ROUTE_LINE_SAMPLES, this.linePoints, at);
          at += ROUTE_LINE_SAMPLES * 3;
        }
      }
    }
    this.lines = { lines, points };
    return this.lines;
  }

  projectRouteLines(out: Float64Array): void {
    const count = Math.min(this.lines.points, Math.floor(out.length / PROJECTION_FLOATS));
    for (let p = 0; p < count; p++) {
      this.backend.projectToNdc(
        this.linePoints[p * 3] ?? 0,
        this.linePoints[p * 3 + 1] ?? 0,
        this.linePoints[p * 3 + 2] ?? 0,
        out,
        p * PROJECTION_FLOATS,
      );
    }
  }

  click(ndcX: number, ndcY: number): boolean {
    const rails = this.rails;
    if (this.state.status !== "running" || !rails) return false;
    this.backend.rayThrough(ndcX, ndcY, this.ray);
    if (this.state.choosingSignals) {
      let chosen: PlaySignalView | null = null;
      let nearest = Number.POSITIVE_INFINITY;
      for (const view of this.state.signals) {
        const hit =
          this.signalModels[view.index]?.model.rayHit(this.ray) ?? Number.POSITIVE_INFINITY;
        if (hit < nearest) {
          nearest = hit;
          chosen = view;
        }
      }
      if (chosen !== null) {
        this.setSignal(chosen.index, chosen.state === "stop" ? "go" : "stop");
        return true;
      }
    }
    if (this.state.markingStations) {
      return this.toggleStation(rails);
    }
    const hit = this.trainUnderRay(rails.railTopY);
    const site = this.switchUnderRay(rails, hit.distance);
    if (site !== NO_SWITCH) {
      this.throwSwitch(site);
      return true;
    }
    if (hit.train < 0) return false;
    this.chooseDriven(hit.train);
    return true;
  }

  private trainUnderRay(railTopY: number): { readonly train: number; readonly distance: number } {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    let best = -1;
    let nearest = Number.POSITIVE_INFINITY;
    if (!frame || !layout) return { train: best, distance: nearest };
    for (let t = 0; t < this.running.length; t++) {
      const train = this.running[t];
      if (!train || train.active === false) continue;
      for (let k = 0; k < train.vehicleLengths.length; k++) {
        if (!train.bodies.shown(k)) continue;
        const at = layout.vehiclePoseStart + (train.firstVehicle + k) * layout.vehiclePoseFloats;
        const distance = rayMeetsVehicle(this.ray, frame.data, at, {
          lengthLdu: train.vehicleLengths[k] ?? 0,
          halfWidthLdu: train.halfWidths[k] ?? 0,
          heightLdu: train.heights[k] ?? 0,
          railTopY,
        });
        if (distance < nearest) {
          nearest = distance;
          best = t;
        }
      }
    }
    return { train: best, distance: nearest };
  }

  private switchUnderRay(rails: RailTrack, trainDistance: number): number {
    const directionY = this.ray[4] ?? 0;
    if (directionY >= 0) return NO_SWITCH;
    let best = NO_SWITCH;
    let bestDistance = SWITCH_PICK_RADIUS_LDU;
    for (let s = 0; s < rails.sites.length; s++) {
      const site = rails.sites[s];
      if (!site || rails.switchHidden(s)) continue;
      const t = (site.y - (this.ray[1] ?? 0)) / directionY;
      if (t > trainDistance) continue;
      const distance = Math.hypot(
        (this.ray[0] ?? 0) + (this.ray[3] ?? 0) * t - site.x,
        (this.ray[2] ?? 0) + (this.ray[5] ?? 0) * t - site.z,
      );
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = s;
      }
    }
    return best;
  }

  private readonly step = (): void => {
    if (!this.looping) return;
    const now = performance.now();
    if (this.engineSilent(now)) {
      this.sim.abandon();
      return;
    }
    this.poseVehicles();
    this.moveCamera();
    if (now - this.lastStatusMs >= STATUS_INTERVAL_MS) {
      this.lastStatusMs = now;
      this.publishStatus();
    }
    requestAnimationFrame(this.step);
  };

  private engineSilent(now: number): boolean {
    const tick = this.sim.latestFrame()?.tick ?? NO_TICK;
    const stepMs = Math.min(now - this.lastStepMs, LONGEST_COUNTED_STEP_MS);
    this.lastStepMs = now;
    this.silentMs = tick === this.lastTick ? this.silentMs + stepMs : 0;
    this.lastTick = tick;
    return this.silentMs >= ENGINE_SILENCE_LIMIT_MS;
  }

  private publishStatus(): void {
    const frame = this.sim.latestFrame();
    const layout = this.layout;
    if (!frame || !layout) return;
    const data = frame.data;
    const notice = this.newlyBlocked(data, layout, frame.tick);
    const trains = this.running.map((train, t) => {
      let off = 0;
      const end = train.firstVehicle + train.bodies.consist.vehicles.length;
      for (let v = train.firstVehicle; v < end; v++) {
        off += data[layout.bogiesOffTrackStart + v] ?? 0;
      }
      return {
        index: t,
        slot: this.editor.trainSlot(train.handle),
        renamable: train.playLabel === undefined && this.editor.trainRenamable(train.handle),
        label: runningLabel(train),
        named: train.playNamed ?? trainNamed(train.members),
        vehicles: train.bodies.consist.vehicles.length,
        lengthLdu: train.lengthLdu,
        targetLduPerS: train.targetLduPerS,
        speedLduPerS: data[layout.trainSpeedStart + t] ?? 0,
        direction: data[layout.trainDirectionStart + t] ?? 1,
        derailSpeedLduPerS: data[layout.trainDerailSpeedStart + t] ?? 0,
        bogiesOffTrack: off,
        blockedBy: this.obstacleLabels[train.blockedBy - 1] ?? null,
        heldBy: this.heldByLabel(data[layout.trainHeldStart + t]),
        heldByTrain: heldTrain(data[layout.trainHeldStart + t]),
        endAhead: (data[layout.trainEndAheadStart + t] ?? 0) === 1,
        signal: this.signalName(data[layout.trainLimitStart + t] ?? -1),
        xLdu: this.trainX(data, layout, train),
        zLdu: this.trainZ(data, layout, train),
        route: data[layout.trainRouteStart + t] ?? MANUAL_ROUTE,
        routes: train.routes,
        autopilot: AUTOPILOTS.get(data[layout.routeStateStart + t] ?? 0) ?? "off",
        active: train.active !== false,
        uncoupleAfter: uncouplePoints(train),
        coupleWith: heldTrain(data[layout.trainCouplingStart + t]),
      };
    });
    const states = data.subarray(layout.switchStart, layout.switchStart + layout.switches);
    const held = data.subarray(layout.switchHeldStart, layout.switchHeldStart + layout.switches);
    this.releaseFreedSwitch(held);
    const switches = this.switchesChanged(states, data, layout)
      ? this.switchViews(states, data, layout)
      : this.state.switches;
    const driven = trains[this.state.driven];
    const previousLock = this.lockNotice;
    this.lockNotice = switches[this.refusedSwitch]?.lock?.notice ?? null;
    this.update({
      autopilot: driven?.autopilot ?? "off",
      ...(this.state.notice === previousLock && this.lockNotice !== previousLock
        ? { notice: this.lockNotice }
        : {}),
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

  private signalName(index: number): string | null {
    const model = this.signalModels[index]?.model;
    return model ? (model.handle.name ?? model.placeable.label) : null;
  }

  private newlyBlocked(data: Float64Array, layout: SimFrameLayout, tick: number): string | null {
    let notice: string | null = null;
    for (let t = 0; t < this.running.length; t++) {
      const train = this.running[t];
      if (!train || train.active === false) continue;
      const blockedBy = data[layout.trainBlockedStart + t] ?? NOT_BLOCKED;
      const stoppedAgain =
        train.targetLduPerS !== 0 &&
        train.drivesInFlight === 0 &&
        tick > train.driveSettledAt &&
        data[layout.trainThrottleStart + t] === 0;
      if (blockedBy === train.blockedBy && !stoppedAgain) continue;
      train.blockedBy = blockedBy;
      if (blockedBy === NOT_BLOCKED) continue;
      train.targetLduPerS = 0;
      if (t !== this.state.driven) continue;
      const model = this.obstacleLabels[blockedBy - 1] ?? "a model";
      notice = `${runningLabel(train)} stopped at ${model}`;
    }
    return notice;
  }

  private releaseFreedSwitch(held: ArrayLike<number>): void {
    const refused = this.refusedSwitch;
    if (refused !== NO_SWITCH && (held[refused] ?? NOT_HELD) === NOT_HELD) {
      this.refusedSwitch = NO_SWITCH;
    }
  }

  private switchesChanged(
    states: ArrayLike<number>,
    data: Float64Array,
    layout: SimFrameLayout,
  ): boolean {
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
      if (view.leg !== state) {
        this.setByTrain[s] = pending === NOT_THROWN || overridden ? 1 : 0;
        changed = true;
      }
      if (pending !== NOT_THROWN && settled && (pending === state || overridden)) {
        this.thrownTo[s] = NOT_THROWN;
        if (overridden) this.setByTrain[s] = 1;
      }
      if (
        this.lockChanged(view, data, layout) ||
        view.refused !== (s === this.refusedSwitch) ||
        view.setByTrain !== (this.setByTrain[s] === 1)
      ) {
        changed = true;
      }
    }
    return changed;
  }

  private switchViews(
    states: ArrayLike<number>,
    data: Float64Array | null,
    layout: SimFrameLayout | null,
  ): PlaySwitchView[] {
    const { rails } = this;
    if (!rails) return [];
    return rails.sites.map((site, index) => ({
      index,
      label: site.label,
      leg: states[index] ?? STRAIGHT,
      branch: rails.branchOf(index, states[index] ?? STRAIGHT),
      branches: rails.branchCount(index),
      lock: data === null || layout === null ? null : this.lockOf(data, layout, index, site.label),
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
    const layersHidden = this.yard.anyLayerHidden();
    for (let t = 0; t < this.running.length; t++) {
      const train = this.running[t];
      if (!train || train.active === false) continue;
      const leadingIsFront = (data[layout.trainFacingStart + t] ?? 1) > 0;
      const count = train.bodies.consist.vehicles.length;
      for (let k = 0; k < count; k++) {
        const v = train.firstVehicle + k;
        const at = layout.vehiclePoseStart + v * layout.vehiclePoseFloats;
        const off = data[layout.bogiesOffTrackStart + v] ?? 0;
        const onRails = rails.railTopY - train.bodies.railTopY(k);
        if (layersHidden) {
          train.bodies.followLayers(k, rails, data[layout.vehicleEdgeStart + v] ?? -1);
        } else if (this.layersWereHidden) train.bodies.show(k, true);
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
    this.layersWereHidden = layersHidden;
  }
}
