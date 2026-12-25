import { rigidLift, type ConsistHandle } from "@brr/domain";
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
import { POSE_FRONT_PIVOT, POSE_REAR_PIVOT, rayMeetsVehicle } from "./vehicle-pick.ts";
import { ConsistBodies } from "../trains/consist-bodies.ts";
import {
  trainLabel,
  trainNamed,
  vehicleBoxes,
  type IRailYard,
  type TrainMember,
} from "../trains/rail-yard.ts";
import { BOX_FLOATS } from "../edit/local-box.ts";
import type { RailTrack, SwitchBranch } from "../trains/rail-track.ts";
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
  readonly xLdu: number;
  readonly zLdu: number;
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
  rerail(): void;
  setCamera(mode: PlayCameraMode): void;
  setDerailAtOpenEnds(on: boolean): void;
  click(ndcX: number, ndcY: number): boolean;
  projectSwitches(out: Float64Array): void;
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

const MAX_SPEED_LDU_PER_S = 400;
const ACCELERATION_LDU_PER_S2 = 150;
const BRAKING_LDU_PER_S2 = 300;
const SWITCH_PICK_RADIUS_LDU = 4 * STUD_LDU;
const STATUS_INTERVAL_MS = 100;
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
        unsubscribe();
        this.stopWaiting = null;
        resolve(this.run(session));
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
      routeLifts: routeLifts(rails.graph, rails.play.layout, rails.railLift),
      capacity: { trains: loads.length, vehicles: vehicleCount },
      trains: loads,
      autopilotSeed: null,
      openEnds: this.state.derailAtOpenEnds ? "derail" : "brake",
      ...(obstacles ? { obstacles: obstacles.obstacles } : {}),
    });
    for (let s = 0; s < rails.switchStates.length; s++) {
      const state = rails.switchStates[s] ?? STRAIGHT;
      if (state !== STRAIGHT) {
        await this.sim.command({ kind: "switch", switchIndex: s, state });
      }
    }
    if (session !== this.session) return false;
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
      switches: this.switchViews(rails.switchStates, null, null),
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
    const { camera, derailAtOpenEnds } = this.state;
    return { ...IDLE, camera, derailAtOpenEnds };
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
    this.update({ targetLduPerS: target, notice: null });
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
    const legs = this.rails?.legCount(index) ?? 0;
    if (!current || legs === 0) return;
    const pending = this.thrownTo[index] ?? NOT_THROWN;
    const from = pending === NOT_THROWN ? current.leg : pending;
    const state = (from + 1) % legs;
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
    return train ? trainLabel(train.members) : null;
  }

  rerail(): void {
    const train = this.running[this.state.driven];
    if (this.state.status !== "running" || !train) return;
    train.targetLduPerS = 0;
    this.update({ targetLduPerS: 0, notice: null });
    void this.sim.command({ kind: "rerail", train: this.state.driven }).then((accepted) => {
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
      if (!train) continue;
      for (let k = 0; k < train.vehicleLengths.length; k++) {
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
      if (!site) continue;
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
        targetLduPerS: train.targetLduPerS,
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
    this.releaseFreedSwitch(held);
    const switches = this.switchesChanged(states, data, layout)
      ? this.switchViews(states, data, layout)
      : this.state.switches;
    const driven = trains[this.state.driven];
    const previousLock = this.lockNotice;
    this.lockNotice = switches[this.refusedSwitch]?.lock?.notice ?? null;
    this.update({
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
