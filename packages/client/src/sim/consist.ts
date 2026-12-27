import type { PartModel, PartVehicle } from "@brr/catalog";
import type { ModelCoupler, ModelGuide } from "@brr/schema/bundle";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import type { CouplerGeometry, CouplerMount, GuideGeometry, VehicleGeometry } from "@brr/domain";
import type { VehicleSpec } from "@brr/sim";
import { BOX_FLOATS } from "../edit/local-box.ts";

const HEADING_BASELINE_LDU = 2;

export interface RigidBodyInstances {
  readonly instances: Uint32Array;
  readonly matrices: Float32Array;
  readonly transforms: Float64Array;
}

export interface VehicleCouplers {
  readonly front: boolean;
  readonly rear: boolean;
}

export interface ConsistVehicle {
  readonly model: string;
  readonly vehicle: number;
  readonly part?: PartVehicle;
  readonly reversed: boolean;
  readonly spec: VehicleSpec;
  readonly couplers: VehicleCouplers;
  readonly sharedBogies?: VehicleCouplers;
  readonly body: RigidBodyInstances;
  readonly frontBogie: RigidBodyInstances | null;
  readonly rearBogie: RigidBodyInstances | null;
  readonly railTopY: number;
  readonly wheelsets: number;
}

type PartBogie = PartVehicle["bogies"][number];

interface Orientation {
  readonly vehicle: PartVehicle;
  readonly sign: number;
}

function along(orientation: Orientation, x: number): number {
  return orientation.sign * x;
}

function couplerAt(orientation: Orientation, end: "front" | "rear"): ModelCoupler | null {
  const { frontCoupler, rearCoupler } = orientation.vehicle;
  return (end === "front") === orientation.sign > 0 ? frontCoupler : rearCoupler;
}

function endAt(orientation: Orientation, end: "front" | "rear"): number {
  const [front, rear] = orientation.vehicle.ends;
  return along(orientation, (end === "front") === orientation.sign > 0 ? front : rear);
}

function couplersOf(orientation: Orientation): VehicleCouplers {
  return {
    front: couplerAt(orientation, "front") !== null,
    rear: couplerAt(orientation, "rear") !== null,
  };
}

function guideAt(orientation: Orientation, end: "front" | "rear"): ModelGuide {
  const [front, rear] = orientation.vehicle.guides;
  return (end === "front") === orientation.sign > 0 ? front : rear;
}

function bogieAt(orientation: Orientation, end: "front" | "rear"): number | null {
  return guideAt(orientation, end).bogie;
}

function guideBogie(orientation: Orientation, end: "front" | "rear"): PartBogie | null {
  const b = bogieAt(orientation, end);
  if (b === null) return null;
  const bogie = orientation.vehicle.bogies[b];
  if (!bogie)
    throw new Error(`the vehicle's ${end} guide names bogie ${b}, which it does not have`);
  return bogie;
}

function guideGeometry(orientation: Orientation, end: "front" | "rear"): GuideGeometry {
  const bogie = guideBogie(orientation, end);
  if (bogie) {
    const xs = bogie.axles.map((axle) => along(orientation, axle[0]));
    const zs = bogie.axles.map((axle) => along(orientation, axle[2]));
    const lead = Math.max(...xs);
    const trail = Math.min(...xs);
    const widened = Math.max(0, HEADING_BASELINE_LDU - (lead - trail)) / 2;
    return {
      pivotXLdu: along(orientation, bogie.pivot[0]),
      pivotZLdu: along(orientation, bogie.pivot[2]),
      leadAxleXLdu: lead + widened,
      trailAxleXLdu: trail - widened,
      axleZLdu: mean(zs),
      pivots: true,
    };
  }
  const { at } = guideAt(orientation, end);
  const x = along(orientation, at[0]);
  const z = along(orientation, at[2]);
  return {
    pivotXLdu: x,
    pivotZLdu: z,
    leadAxleXLdu: x,
    trailAxleXLdu: x,
    axleZLdu: z,
    pivots: false,
  };
}

function guideMount(end: "front" | "rear"): CouplerMount {
  return end === "front" ? "frontBogie" : "rearBogie";
}

function mean(values: ReadonlyArray<number>): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function articulation(orientation: Orientation, end: "front" | "rear"): CouplerGeometry | null {
  if (!guideAt(orientation, end).articulated) return null;
  const bogie = guideBogie(orientation, end);
  if (!bogie) throw new Error(`the vehicle's ${end} end turns on a shared bogie it does not name`);
  return {
    xLdu: mean(bogie.axles.map((axle) => along(orientation, axle[0]))),
    zLdu: mean(bogie.axles.map((axle) => along(orientation, axle[2]))),
    mount: guideMount(end),
  };
}

function couplerGeometry(orientation: Orientation, end: "front" | "rear"): CouplerGeometry {
  const joint = articulation(orientation, end);
  if (joint) return joint;
  const coupler = couplerAt(orientation, end);
  if (!coupler) return { xLdu: endAt(orientation, end), zLdu: 0, mount: "body" };
  const ends = ["front", "rear"] as const;
  const guided = ends.find(
    (own) => coupler.bogie !== null && bogieAt(orientation, own) === coupler.bogie,
  );
  return {
    xLdu: along(orientation, coupler.face[0]),
    zLdu: along(orientation, coupler.face[2]),
    mount: guided === undefined ? "body" : guideMount(guided),
  };
}

export function vehicleSpec(vehicle: PartVehicle, reversed: boolean): VehicleSpec {
  const orientation: Orientation = { vehicle, sign: reversed ? -1 : 1 };
  const geometry: VehicleGeometry = {
    front: guideGeometry(orientation, "front"),
    rear: guideGeometry(orientation, "rear"),
    frontCoupler: couplerGeometry(orientation, "front"),
    rearCoupler: couplerGeometry(orientation, "rear"),
  };
  const front = geometry.frontCoupler.xLdu;
  return {
    lengthLdu: front - geometry.rearCoupler.xLdu,
    frontBogieLdu: front - geometry.front.pivotXLdu,
    rearBogieLdu: front - geometry.rear.pivotXLdu,
    geometry,
  };
}

function writeLocal(
  source: ArrayLike<number>,
  instances: Uint32Array,
  vehicle: PartVehicle,
  sign: number,
  pivotX: number,
  pivotZ: number,
  out: Float32Array | Float64Array,
): void {
  const cos = Math.cos(vehicle.yaw);
  const sin = Math.sin(vehicle.yaw);
  for (let k = 0; k < instances.length; k++) {
    const i = (instances[k] ?? 0) * INSTANCE_MATRIX_FLOATS;
    const o = k * INSTANCE_MATRIX_FLOATS;
    for (let col = 0; col < 4; col++) {
      const x = (source[i + col] ?? 0) - (col === 3 ? vehicle.origin[0] : 0);
      const y = source[i + 4 + col] ?? 0;
      const z = (source[i + 8 + col] ?? 0) - (col === 3 ? vehicle.origin[1] : 0);
      const u = sign * (x * cos + z * sin) - (col === 3 ? pivotX : 0);
      const v = sign * (-x * sin + z * cos) - (col === 3 ? pivotZ : 0);
      out[o + col] = u;
      out[o + 4 + col] = y;
      out[o + 8 + col] = v;
    }
  }
}

function rigidBody(
  model: Omit<PartModel, "studCover">,
  instances: Uint32Array,
  vehicle: PartVehicle,
  sign: number,
  pivotX: number,
  pivotZ: number,
): RigidBodyInstances {
  const matrices = new Float32Array(instances.length * INSTANCE_MATRIX_FLOATS);
  const transforms = new Float64Array(instances.length * INSTANCE_MATRIX_FLOATS);
  writeLocal(model.matrices, instances, vehicle, sign, pivotX, pivotZ, matrices);
  writeLocal(model.partTransforms, instances, vehicle, sign, pivotX, pivotZ, transforms);
  return { instances, matrices, transforms };
}

export interface StandingRemainder {
  readonly vehicle: number;
  readonly body: RigidBodyInstances;
  readonly lowestY: number;
}

const BOX_MIN_Y = 1;

function bodyInstances(vehicle: PartVehicle): Uint32Array {
  const guides = new Set(vehicle.guides.map((guide) => guide.bogie));
  const followers = vehicle.bogies.filter((_, b) => !guides.has(b));
  if (followers.length === 0) return vehicle.body;
  const instances = [...vehicle.body, ...followers.flatMap((bogie) => [...bogie.instances])];
  return Uint32Array.from(instances.toSorted((a, b) => a - b));
}

function ridingInstances(vehicles: ReadonlyArray<PartVehicle>, count: number): Uint8Array {
  const riding = new Uint8Array(count);
  for (const vehicle of vehicles) {
    for (const i of vehicle.body) riding[i] = 1;
    for (const bogie of vehicle.bogies) for (const i of bogie.instances) riding[i] = 1;
  }
  return riding;
}

function planCentre(instances: Uint32Array, boxes: Float64Array): readonly [number, number] {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const i of instances) {
    const b = i * BOX_FLOATS;
    minX = Math.min(minX, boxes[b] ?? 0);
    minZ = Math.min(minZ, boxes[b + 2] ?? 0);
    maxX = Math.max(maxX, boxes[b + 3] ?? 0);
    maxZ = Math.max(maxZ, boxes[b + 5] ?? 0);
  }
  return [(minX + maxX) / 2, (minZ + maxZ) / 2];
}

function nearestVehicle(
  consist: ReadonlyArray<ConsistVehicle>,
  vehicles: ReadonlyArray<PartVehicle>,
  x: number,
  z: number,
): number {
  let nearest = 0;
  let best = Number.POSITIVE_INFINITY;
  consist.forEach((standing, v) => {
    const origin = vehicles[standing.vehicle]?.origin;
    if (!origin) return;
    const distance = Math.hypot(origin[0] - x, origin[1] - z);
    if (distance < best) {
      best = distance;
      nearest = v;
    }
  });
  return nearest;
}

export function standingRemainder(
  model: Omit<PartModel, "studCover">,
  consist: ReadonlyArray<ConsistVehicle>,
  vehicles: ReadonlyArray<PartVehicle>,
  instanceBoxes: Float64Array,
): StandingRemainder | null {
  const riding = ridingInstances(vehicles, model.instanceCount);
  const left: number[] = [];
  for (let i = 0; i < model.instanceCount; i++) if (riding[i] === 0) left.push(i);
  if (left.length === 0) return null;
  const instances = Uint32Array.from(left);
  const [x, z] = planCentre(instances, instanceBoxes);
  const at = nearestVehicle(consist, vehicles, x, z);
  const standing = consist[at];
  const vehicle = standing ? vehicles[standing.vehicle] : undefined;
  if (!standing || !vehicle) throw new Error("a train with parts left over has no vehicle");
  let lowestY = Number.POSITIVE_INFINITY;
  for (const i of instances) {
    lowestY = Math.min(lowestY, instanceBoxes[i * BOX_FLOATS + BOX_MIN_Y] ?? 0);
  }
  const sign = standing.reversed ? -1 : 1;
  return {
    vehicle: at,
    body: rigidBody(model, instances, vehicle, sign, 0, 0),
    lowestY,
  };
}

function railTopFor(vehicle: PartVehicle, railPart: string): number {
  const contact = vehicle.railContacts.find((c) => c.railPart === railPart);
  if (!contact) throw new Error(`the vehicle has no wheel contact measured on rail ${railPart}`);
  return contact.railTopY;
}

export function memberVehicles(
  model: Omit<PartModel, "studCover">,
  name: string,
  reversed: boolean,
  railPart: string,
  gear: ReadonlyArray<PartVehicle>,
  only: ReadonlyArray<number> | undefined,
): ConsistVehicle[] {
  if (!only) return consistVehicles(model, name, reversed, railPart, gear);
  const kept = only.filter((index) => gear[index] !== undefined);
  const subset = kept.flatMap((index) => gear[index] ?? []);
  return consistVehicles(model, name, reversed, railPart, subset).map((vehicle) => ({
    ...vehicle,
    vehicle: kept[vehicle.vehicle] ?? vehicle.vehicle,
  }));
}

function turnedRows<T extends Float32Array | Float64Array>(source: T): T {
  const out = source.slice() as T;
  for (let at = 0; at < out.length; at += INSTANCE_MATRIX_FLOATS) {
    for (let col = 0; col < 4; col++) {
      out[at + col] = -(source[at + col] ?? 0);
      out[at + 8 + col] = -(source[at + 8 + col] ?? 0);
    }
  }
  return out;
}

function turnedBody(body: RigidBodyInstances): RigidBodyInstances {
  return {
    instances: body.instances,
    matrices: turnedRows(body.matrices),
    transforms: turnedRows(body.transforms),
  };
}

function turnedGuide(g: GuideGeometry): GuideGeometry {
  return {
    pivotXLdu: -g.pivotXLdu,
    pivotZLdu: -g.pivotZLdu,
    leadAxleXLdu: -g.trailAxleXLdu,
    trailAxleXLdu: -g.leadAxleXLdu,
    axleZLdu: -g.axleZLdu,
    pivots: g.pivots,
  };
}

function turnedCoupler(c: CouplerGeometry): CouplerGeometry {
  switch (c.mount) {
    case "body":
      return { xLdu: -c.xLdu, zLdu: -c.zLdu, mount: "body" };
    case "frontBogie":
      return { xLdu: -c.xLdu, zLdu: -c.zLdu, mount: "rearBogie" };
    case "rearBogie":
      return { xLdu: -c.xLdu, zLdu: -c.zLdu, mount: "frontBogie" };
    default: {
      const unhandled: never = c.mount;
      throw new Error(`unhandled coupler mount ${String(unhandled)}`);
    }
  }
}

export function turnedVehicle(vehicle: ConsistVehicle): ConsistVehicle {
  const { spec } = vehicle;
  const geometry = spec.geometry;
  return {
    ...vehicle,
    reversed: !vehicle.reversed,
    spec: {
      ...spec,
      frontBogieLdu: spec.lengthLdu - spec.rearBogieLdu,
      rearBogieLdu: spec.lengthLdu - spec.frontBogieLdu,
      ...(geometry
        ? {
            geometry: {
              front: turnedGuide(geometry.rear),
              rear: turnedGuide(geometry.front),
              frontCoupler: turnedCoupler(geometry.rearCoupler),
              rearCoupler: turnedCoupler(geometry.frontCoupler),
            },
          }
        : {}),
      ...(spec.ends ? { ends: [spec.ends[1], spec.ends[0]] as const } : {}),
    },
    couplers: { front: vehicle.couplers.rear, rear: vehicle.couplers.front },
    ...(vehicle.sharedBogies
      ? { sharedBogies: { front: vehicle.sharedBogies.rear, rear: vehicle.sharedBogies.front } }
      : {}),
    body: turnedBody(vehicle.body),
    frontBogie: vehicle.rearBogie && turnedBody(vehicle.rearBogie),
    rearBogie: vehicle.frontBogie && turnedBody(vehicle.frontBogie),
  };
}

export function consistVehicles(
  model: Omit<PartModel, "studCover">,
  name: string,
  reversed: boolean,
  railPart: string,
  vehicles: ReadonlyArray<PartVehicle> = model.vehicles,
): ConsistVehicle[] {
  if (vehicles.length === 0) throw new Error(`model ${name} has no vehicle`);
  const first = vehicles[0];
  const forwardX = Math.cos(first?.yaw ?? 0);
  const forwardZ = Math.sin(first?.yaw ?? 0);
  const order = vehicles
    .map((vehicle, index) => ({
      index,
      ahead: vehicle.origin[0] * forwardX + vehicle.origin[1] * forwardZ,
    }))
    .toSorted((a, b) => (reversed ? a.ahead - b.ahead : b.ahead - a.ahead));
  return order.map(({ index }) => {
    const vehicle = vehicles[index];
    if (!vehicle) throw new Error(`model ${name} has no vehicle ${index}`);
    const sign = reversed ? -1 : 1;
    const orientation: Orientation = { vehicle, sign };
    const bogieBody = (end: "front" | "rear"): RigidBodyInstances | null => {
      const bogie = guideBogie(orientation, end);
      if (!bogie) return null;
      return rigidBody(
        model,
        bogie.instances,
        vehicle,
        sign,
        sign * bogie.pivot[0],
        sign * bogie.pivot[2],
      );
    };
    const wheelsets =
      vehicle.fixedAxles.length +
      vehicle.bogies.reduce(
        (sum, bogie) => sum + (bogie.instances.length > 0 ? bogie.axles.length : 0),
        0,
      );
    return {
      model: name,
      vehicle: index,
      part: vehicle,
      reversed,
      spec: vehicleSpec(vehicle, reversed),
      couplers: couplersOf(orientation),
      sharedBogies: {
        front: guideAt(orientation, "front").articulated,
        rear: guideAt(orientation, "rear").articulated,
      },
      body: rigidBody(model, bodyInstances(vehicle), vehicle, sign, 0, 0),
      frontBogie: bogieBody("front"),
      rearBogie: bogieBody("rear"),
      railTopY: railTopFor(vehicle, railPart),
      wheelsets,
    };
  });
}
