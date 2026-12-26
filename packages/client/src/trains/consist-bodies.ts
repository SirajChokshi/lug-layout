import type { PartAsset } from "@brr/catalog";
import {
  SOLID_MATRIX_FLOATS,
  VEHICLE_POSE_FLOATS,
  VEHICLE_POSE_FRONT_BOGIE,
  VEHICLE_POSE_REAR_BOGIE,
  composeAffine,
  rigidLift,
  rigidPitch,
  writeRigidFrame,
} from "@brr/domain";
import { INSTANCE_MATRIX_FLOATS, type ChunkInstances, type ISceneBackend } from "@brr/render";
import type { PlayModel } from "../play/play-models.ts";
import { withStuds } from "../scene/stud-stream.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";
import type { ConsistVehicle, RigidBodyInstances, StandingRemainder } from "../sim/consist.ts";
import type { IVehicleIds } from "./vehicle-ids.ts";

const NO_BODY = -1;
const BODIES_PER_VEHICLE = 3;
const BODY = 0;
const FRONT_BOGIE = 1;
const REAR_BOGIE = 2;
const POSE_BODY = 0;
const RIGID_POSE_FLOATS = 3;

export interface StandingConsist {
  readonly vehicles: ReadonlyArray<ConsistVehicle>;
  readonly vehicleModels: ReadonlyArray<PlayModel>;
  readonly parts: ReadonlyArray<PartAsset>;
  readonly colors: ColorTable;
}

export function rigidBodies(vehicle: ConsistVehicle): ReadonlyArray<RigidBodyInstances | null> {
  return [vehicle.body, vehicle.frontBogie, vehicle.rearBogie];
}

function vehicleModel(consist: StandingConsist, v: number): PlayModel {
  const model = consist.vehicleModels[v];
  if (!model) throw new Error(`a standing consist has no model for vehicle ${v}`);
  return model;
}

function rigidChunk(
  rigid: RigidBodyInstances,
  consist: StandingConsist,
  model: PlayModel,
): ChunkInstances {
  const count = rigid.instances.length;
  const partIndex = new Uint16Array(count);
  const colorIndex = new Uint16Array(count);
  for (let k = 0; k < count; k++) {
    const i = rigid.instances[k] ?? 0;
    partIndex[k] = model.model.partIndex[i] ?? 0;
    colorIndex[k] = model.colorIndex[i] ?? 0;
  }
  return withStuds(
    { originX: 0, originZ: 0, count, partIndex, colorIndex, matrices: rigid.matrices },
    consist.parts,
    consist.colors,
  );
}

function bodyPoseAt(v: number, body: number): number {
  const o = v * VEHICLE_POSE_FLOATS;
  if (body === FRONT_BOGIE) return o + VEHICLE_POSE_FRONT_BOGIE;
  if (body === REAR_BOGIE) return o + VEHICLE_POSE_REAR_BOGIE;
  return o + POSE_BODY;
}

interface PosedBody {
  readonly rigid: RigidBodyInstances;
  readonly model: PlayModel;
  readonly at: number;
  readonly y: number;
  readonly onRails: { readonly vehicleAt: number; readonly body: number } | null;
}

export function writeFlatFrame(
  poses: Float64Array,
  at: number,
  y: number,
  out: Float64Array,
): void {
  const c = Math.cos(poses[at + 2] ?? 0);
  const s = Math.sin(poses[at + 2] ?? 0);
  out.set([c, 0, -s, poses[at] ?? 0, 0, 1, 0, y, s, 0, c, poses[at + 1] ?? 0]);
}

export function standingGhost(
  consist: StandingConsist,
  poses: Float64Array,
  railTopY: number,
  remainders: ReadonlyArray<StandingRemainder>,
  groundY: number,
  hidden: (vehicle: number) => boolean,
): { readonly instances: ChunkInstances; readonly x: number; readonly z: number } {
  const originX = poses[POSE_BODY] ?? 0;
  const originZ = poses[POSE_BODY + 1] ?? 0;
  const posed: PosedBody[] = [];
  consist.vehicles.forEach((vehicle, v) => {
    if (hidden(v)) return;
    const y = railTopY - vehicle.railTopY;
    const model = vehicleModel(consist, v);
    rigidBodies(vehicle).forEach((rigid, body) => {
      if (!rigid) return;
      const onRails = { vehicleAt: v * VEHICLE_POSE_FLOATS, body };
      posed.push({ rigid, model, at: bodyPoseAt(v, body), y, onRails });
    });
  });
  for (const remainder of remainders) {
    if (hidden(remainder.vehicle)) continue;
    posed.push({
      rigid: remainder.body,
      model: vehicleModel(consist, remainder.vehicle),
      at: bodyPoseAt(remainder.vehicle, BODY),
      y: groundY - remainder.lowestY,
      onRails: null,
    });
  }
  let count = 0;
  for (const { rigid } of posed) count += rigid.instances.length;
  const partIndex = new Uint16Array(count);
  const colorIndex = new Uint16Array(count);
  const matrices = new Float32Array(count * INSTANCE_MATRIX_FLOATS);
  let slot = 0;
  const frame = new Float64Array(SOLID_MATRIX_FLOATS);
  const lifts = new Float64Array(1);
  const posedPart = new Float64Array(SOLID_MATRIX_FLOATS);
  for (const { rigid, model, at, y, onRails } of posed) {
    lifts[0] = y;
    if (onRails) writeRigidFrame(poses, onRails.vehicleAt, onRails.body, lifts, 0, frame, 0);
    else writeFlatFrame(poses, at, y, frame);
    frame[3] = (frame[3] ?? 0) - originX;
    frame[11] = (frame[11] ?? 0) - originZ;
    for (let k = 0; k < rigid.instances.length; k++) {
      const i = rigid.instances[k] ?? 0;
      partIndex[slot] = model.model.partIndex[i] ?? 0;
      colorIndex[slot] = model.colorIndex[i] ?? 0;
      composeAffine(frame, 0, rigid.matrices, k * INSTANCE_MATRIX_FLOATS, posedPart, 0);
      matrices.set(posedPart, slot * INSTANCE_MATRIX_FLOATS);
      slot++;
    }
  }
  return {
    instances: withStuds(
      { originX: 0, originZ: 0, count, partIndex, colorIndex, matrices },
      consist.parts,
      consist.colors,
    ),
    x: originX,
    z: originZ,
  };
}

const POSE_STRIDE = 6;

export interface VehicleLayers {
  placementOf(edge: number): number;
  placementHidden(placement: number): boolean;
}

export class StandingRemainderBody {
  private id = NO_BODY;
  private shown = true;
  private readonly chunk: ChunkInstances;
  private readonly pose: Float64Array;
  readonly vehicle: number;

  constructor(
    private readonly backend: ISceneBackend,
    private readonly vehicleIds: IVehicleIds,
    consist: StandingConsist,
    remainder: StandingRemainder,
    poses: Float64Array,
    groundY: number,
  ) {
    this.id = vehicleIds.take();
    this.vehicle = remainder.vehicle;
    this.chunk = rigidChunk(remainder.body, consist, vehicleModel(consist, remainder.vehicle));
    const at = bodyPoseAt(remainder.vehicle, BODY);
    this.pose = Float64Array.of(
      poses[at] ?? 0,
      groundY - remainder.lowestY,
      poses[at + 1] ?? 0,
      poses[at + 2] ?? 0,
      0,
      0,
    );
    this.draw();
  }

  show(shown: boolean): void {
    if (this.id === NO_BODY || shown === this.shown) return;
    this.shown = shown;
    if (shown) this.draw();
    else this.backend.deleteVehicle(this.id);
  }

  private draw(): void {
    const p = this.pose;
    this.backend.setVehicle(this.id, this.chunk);
    this.backend.setVehiclePose(this.id, p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0);
  }

  dispose(): void {
    if (this.id === NO_BODY) return;
    if (this.shown) this.backend.deleteVehicle(this.id);
    this.vehicleIds.release(this.id);
    this.id = NO_BODY;
  }
}

export class ConsistBodies {
  private readonly ids: Int32Array;
  private readonly chunks: Array<ChunkInstances | null>;
  private readonly poses: Float64Array;
  private readonly hidden: Uint8Array;

  constructor(
    private readonly backend: ISceneBackend,
    private readonly vehicleIds: IVehicleIds,
    readonly consist: StandingConsist,
  ) {
    const slots = consist.vehicles.length * BODIES_PER_VEHICLE;
    this.ids = new Int32Array(slots).fill(NO_BODY);
    this.chunks = Array.from({ length: slots }, () => null);
    this.poses = new Float64Array(slots * POSE_STRIDE);
    this.hidden = new Uint8Array(consist.vehicles.length);
    consist.vehicles.forEach((vehicle, v) => {
      rigidBodies(vehicle).forEach((rigid, body) => {
        if (!rigid) return;
        const id = vehicleIds.take();
        const chunk = rigidChunk(rigid, consist, vehicleModel(consist, v));
        backend.setVehicle(id, chunk);
        const slot = v * BODIES_PER_VEHICLE + body;
        this.ids[slot] = id;
        this.chunks[slot] = chunk;
      });
    });
  }

  shown(v: number): boolean {
    return this.hidden[v] !== 1;
  }

  show(v: number, shown: boolean): void {
    if (v >= this.hidden.length || shown === this.shown(v)) return;
    this.hidden[v] = shown ? 0 : 1;
    const base = v * BODIES_PER_VEHICLE;
    for (let body = BODY; body <= REAR_BOGIE; body++) {
      const slot = base + body;
      const id = this.ids[slot] ?? NO_BODY;
      const chunk = this.chunks[slot];
      if (id === NO_BODY || !chunk) continue;
      if (!shown) {
        this.backend.deleteVehicle(id);
        continue;
      }
      this.backend.setVehicle(id, chunk);
      const p = slot * POSE_STRIDE;
      const poses = this.poses;
      this.backend.setVehiclePose(
        id,
        poses[p] ?? 0,
        poses[p + 1] ?? 0,
        poses[p + 2] ?? 0,
        poses[p + 3] ?? 0,
        poses[p + 4] ?? 0,
        poses[p + 5] ?? 0,
      );
    }
  }

  followLayers(v: number, rails: VehicleLayers, edge: number): void {
    const placement = edge < 0 ? -1 : rails.placementOf(edge);
    const shown = placement < 0 || !rails.placementHidden(placement);
    if (shown !== this.shown(v)) this.show(v, shown);
  }

  railTopY(v: number): number {
    return this.consist.vehicles[v]?.railTopY ?? 0;
  }

  stand(poses: Float64Array, railTopY: number): void {
    for (let v = 0; v < this.consist.vehicles.length; v++) {
      this.onRails(v, poses, v * VEHICLE_POSE_FLOATS, railTopY - this.railTopY(v));
    }
  }

  onRails(v: number, data: Float64Array, at: number, y: number): void {
    const base = v * BODIES_PER_VEHICLE;
    for (let body = BODY; body <= REAR_BOGIE; body++) {
      this.place(
        base + body,
        data,
        at + body * RIGID_POSE_FLOATS,
        y + rigidLift(data, at, body),
        0,
        rigidPitch(data, at, body),
        0,
      );
    }
  }

  offRails(
    v: number,
    data: Float64Array,
    at: number,
    frontY: number,
    rearY: number,
    kink: number,
    roll: number,
  ): void {
    const base = v * BODIES_PER_VEHICLE;
    const spacing = Math.hypot(
      (data[at + VEHICLE_POSE_FRONT_BOGIE] ?? 0) - (data[at + VEHICLE_POSE_REAR_BOGIE] ?? 0),
      (data[at + VEHICLE_POSE_FRONT_BOGIE + 1] ?? 0) -
        (data[at + VEHICLE_POSE_REAR_BOGIE + 1] ?? 0),
    );
    this.place(
      base + BODY,
      data,
      at + POSE_BODY,
      (frontY + rearY) / 2,
      kink,
      spacing === 0 ? 0 : Math.atan2(frontY - rearY, spacing),
      roll,
    );
    this.place(base + FRONT_BOGIE, data, at + VEHICLE_POSE_FRONT_BOGIE, frontY, kink, 0, roll);
    this.place(base + REAR_BOGIE, data, at + VEHICLE_POSE_REAR_BOGIE, rearY, kink, 0, roll);
  }

  private place(
    slot: number,
    data: Float64Array,
    at: number,
    y: number,
    kink: number,
    pitch: number,
    roll: number,
  ): void {
    const id = this.ids[slot] ?? NO_BODY;
    if (id === NO_BODY) return;
    const p = slot * POSE_STRIDE;
    const poses = this.poses;
    poses[p] = data[at] ?? 0;
    poses[p + 1] = y;
    poses[p + 2] = data[at + 1] ?? 0;
    poses[p + 3] = (data[at + 2] ?? 0) + kink;
    poses[p + 4] = pitch;
    poses[p + 5] = roll;
    if (this.hidden[Math.floor(slot / BODIES_PER_VEHICLE)] === 1) return;
    this.backend.setVehiclePose(
      id,
      data[at] ?? 0,
      y,
      data[at + 1] ?? 0,
      (data[at + 2] ?? 0) + kink,
      pitch,
      roll,
    );
  }

  dispose(): void {
    for (let k = 0; k < this.ids.length; k++) {
      const id = this.ids[k] ?? NO_BODY;
      if (id === NO_BODY) continue;
      if (this.hidden[Math.floor(k / BODIES_PER_VEHICLE)] !== 1) this.backend.deleteVehicle(id);
      this.vehicleIds.release(id);
      this.ids[k] = NO_BODY;
    }
  }
}
