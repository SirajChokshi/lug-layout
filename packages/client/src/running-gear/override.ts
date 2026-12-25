import type { PartVehicle } from "@brr/catalog";
import {
  RUNNING_GEAR_OVERRIDE_VERSION,
  RunningGearOverride,
  type BogieOverride,
  type Vec3,
  type ModelCoupler,
  type ModelGuide,
  type VehicleOverride,
} from "@brr/schema/bundle";
import { decode } from "@brr/schema/decode";
import { runningGearSpanProblem } from "@brr/domain";
import { vehicleSpec } from "../sim/consist.ts";
import {
  CORNER_FLOATS,
  distanceOutside,
  planBox,
  unionBox,
  type PlanBox,
} from "./instance-boxes.ts";

export interface EffectiveVehicle {
  readonly vehicle: PartVehicle | null;
  readonly issues: ReadonlyArray<string>;
}

interface PlanFrame {
  readonly x: number;
  readonly z: number;
  readonly cos: number;
  readonly sin: number;
}

function frameOf(vehicle: PartVehicle): PlanFrame {
  return {
    x: vehicle.origin[0],
    z: vehicle.origin[1],
    cos: Math.cos(vehicle.yaw),
    sin: Math.sin(vehicle.yaw),
  };
}

export function toModelFrame(vehicle: PartVehicle, local: Vec3): Vec3 {
  const f = frameOf(vehicle);
  return [
    f.x + local[0] * f.cos - local[2] * f.sin,
    local[1],
    f.z + local[0] * f.sin + local[2] * f.cos,
  ];
}

function toFrame(f: PlanFrame, model: Vec3): Vec3 {
  const dx = model[0] - f.x;
  const dz = model[2] - f.z;
  return [dx * f.cos + dz * f.sin, model[1], -dx * f.sin + dz * f.cos];
}

export function vehicleInstances(vehicle: PartVehicle): ReadonlyArray<number> {
  const all = [...vehicle.body];
  for (const bogie of vehicle.bogies) all.push(...bogie.instances);
  return all.toSorted((a, b) => a - b);
}

export function detectedBogies(vehicle: PartVehicle): BogieOverride[] {
  return vehicle.bogies.map((bogie) => ({
    instances: [...bogie.instances],
    pivot: [...bogie.pivot],
  }));
}

function detectedBogieOf(vehicle: PartVehicle, bogie: BogieOverride): number {
  const held = new Set(bogie.instances);
  const wheelsets = vehicle.wheelsets.map((w) => w.instance);
  return vehicle.bogies.findIndex((detected) => {
    if (detected.instances.length > 0) {
      const own = wheelsets.filter((instance) => detected.instances.includes(instance));
      return own.length > 0 && own.every((instance) => held.has(instance));
    }
    return held.size === 0 && detected.pivot.every((value, axis) => value === bogie.pivot[axis]);
  });
}

export function inVehicleFrame(
  override: RunningGearOverride,
  vehicles: ReadonlyArray<PartVehicle>,
): RunningGearOverride {
  if (override.version === RUNNING_GEAR_OVERRIDE_VERSION) return override;
  return {
    ...override,
    version: RUNNING_GEAR_OVERRIDE_VERSION,
    vehicles: override.vehicles.map((entry) => {
      const vehicle = vehicles[entry.vehicle];
      if (!vehicle) return entry;
      const local = (model: Vec3): Vec3 => toFrame(frameOf(vehicle), model);
      return {
        vehicle: entry.vehicle,
        ...(entry.bogies
          ? { bogies: entry.bogies.map((b) => ({ ...b, pivot: local(b.pivot) })) }
          : {}),
        ...(entry.couplers
          ? { couplers: entry.couplers.map((c) => ({ ...c, face: local(c.face) })) }
          : {}),
      };
    }),
  };
}

function along(f: PlanFrame, p: Vec3): number {
  return (p[0] - f.x) * f.cos + (p[2] - f.z) * f.sin;
}

interface GuideChoice {
  readonly at: Vec3;
  readonly bogie: number | null;
}

interface ModelGuides {
  readonly front: GuideChoice;
  readonly rear: GuideChoice;
}

function chooseGuides(
  detected: PlanFrame,
  pivots: ReadonlyArray<Vec3>,
  fixed: ReadonlyArray<Vec3>,
): ModelGuides | string {
  const points: GuideChoice[] = [
    ...pivots.map((at, bogie) => ({ at, bogie })),
    ...fixed.map((at) => ({ at, bogie: null })),
  ];
  let farthest: ModelGuides | null = null;
  let most = 0;
  points.forEach((a, i) => {
    for (const b of points.slice(i + 1)) {
      const apart = Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]);
      if (apart <= most) continue;
      most = apart;
      farthest =
        along(detected, a.at) >= along(detected, b.at)
          ? { front: a, rear: b }
          : { front: b, rear: a };
    }
  });
  if (farthest !== null) return farthest;
  const bogies = `${pivots.length} ${pivots.length === 1 ? "bogie" : "bogies"}`;
  const axles = `${fixed.length} fixed ${fixed.length === 1 ? "axle" : "axles"}`;
  return `running gear needs two guides apart along the vehicle, bogie pivots or fixed axles; it has ${bogies} and ${axles}`;
}

export function effectiveVehicle(
  baked: PartVehicle,
  override: VehicleOverride | undefined,
  boxes: Float64Array,
  corners: Float64Array,
): EffectiveVehicle {
  if (!override) return { vehicle: baked, issues: [] };
  const issues: string[] = [];
  const members = new Set(vehicleInstances(baked));
  const bogies = override.bogies ?? detectedBogies(baked);
  const owner = new Map<number, number>();
  bogies.forEach((bogie, b) => {
    for (const instance of bogie.instances) {
      if (!members.has(instance))
        issues.push(`bogie ${b + 1}: part ${instance} is not in this vehicle`);
      else if (owner.has(instance)) issues.push(`part ${instance} is in two bogies`);
      else owner.set(instance, b);
    }
  });
  const wheelsets = baked.wheelsets.map((w) => ({
    instance: w.instance,
    centre: toModelFrame(baked, w.centre),
  }));
  const detectedAs = bogies.map((bogie) => detectedBogieOf(baked, bogie));
  const sharedAxles = (b: number): Vec3[] | null => {
    const detectedBogie = baked.bogies[detectedAs[b] ?? -1];
    if (!detectedBogie || detectedBogie.instances.length > 0) return null;
    return detectedBogie.axles.map((axle) => toModelFrame(baked, axle));
  };
  const own = wheelsets.filter((w) => members.has(w.instance));
  const bogieAxles = bogies.map(
    (_, b) => sharedAxles(b) ?? own.filter((w) => owner.get(w.instance) === b).map((w) => w.centre),
  );
  bogieAxles.forEach((axles, b) => {
    if (axles.length === 0) issues.push(`bogie ${b + 1} carries no wheelset`);
  });
  const fixed = own.filter((w) => !owner.has(w.instance)).map((w) => w.centre);
  const detected = frameOf(baked);
  const modelPivots = bogies.map((bogie) => toModelFrame(baked, bogie.pivot));
  const guides = chooseGuides(detected, modelPivots, fixed);
  if (typeof guides === "string") issues.push(guides);
  const faces = new Map((override.couplers ?? []).map((c) => [c.instance, c.face]));
  issues.push(...partBoundsIssues(baked, bogies, faces, boxes));
  if (issues.length > 0 || typeof guides === "string") return { vehicle: null, issues };
  const { front, rear } = guides;
  const yaw = Math.atan2(front.at[2] - rear.at[2], front.at[0] - rear.at[0]);
  const frame: PlanFrame = {
    x: (front.at[0] + rear.at[0]) / 2,
    z: (front.at[2] + rear.at[2]) / 2,
    cos: Math.cos(yaw),
    sin: Math.sin(yaw),
  };
  const articulated = (choice: GuideChoice, end: 0 | 1): boolean => {
    const detectedGuide = baked.guides[end];
    return (
      detectedGuide.articulated &&
      choice.bogie !== null &&
      detectedGuide.bogie === detectedAs[choice.bogie]
    );
  };
  const guide = (choice: GuideChoice, end: 0 | 1): ModelGuide => ({
    bogie: choice.bogie,
    at: toFrame(frame, choice.at),
    articulated: articulated(choice, end),
  });
  const placed = (coupler: ModelCoupler | null): ModelCoupler | null =>
    coupler && {
      instance: coupler.instance,
      face: toFrame(frame, toModelFrame(baked, faces.get(coupler.instance) ?? coupler.face)),
      bogie: owner.get(coupler.instance) ?? null,
      obsoleteSources: coupler.obsoleteSources,
    };
  const frontCoupler = placed(baked.frontCoupler);
  const rearCoupler = placed(baked.rearCoupler);
  const effectiveBogies: PartVehicle["bogies"][number][] = bogies.map((bogie, b) => ({
    instances: Uint32Array.from(bogie.instances.toSorted((x, y) => x - y)),
    pivot: toFrame(frame, modelPivots[b] ?? bogie.pivot),
    axles: (bogieAxles[b] ?? []).map((axle) => toFrame(frame, axle)),
  }));
  const ends = endsInFrame(frame, members, corners);
  const vehicle: PartVehicle = {
    ...baked,
    ...(ends ? { ends } : {}),
    origin: [frame.x, frame.z],
    yaw,
    guides: [guide(front, 0), guide(rear, 1)],
    body: Uint32Array.from([...members].filter((i) => !owner.has(i))),
    bogies: effectiveBogies,
    fixedAxles: fixed.map((axle) => toFrame(frame, axle)),
    wheelsets: wheelsets.map((w) => ({ instance: w.instance, centre: toFrame(frame, w.centre) })),
    frontCoupler,
    rearCoupler,
  };
  const problem = runningGearProblem(vehicle);
  return problem ? { vehicle: null, issues: [problem] } : { vehicle, issues: [] };
}

function endsInFrame(
  f: PlanFrame,
  members: Iterable<number>,
  corners: Float64Array,
): [number, number] | null {
  let front = Number.NEGATIVE_INFINITY;
  let rear = Number.POSITIVE_INFINITY;
  for (const instance of members) {
    for (let at = instance * CORNER_FLOATS; at < (instance + 1) * CORNER_FLOATS; at += 3) {
      const x = corners[at] ?? Number.NaN;
      const z = corners[at + 2] ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const ahead = (x - f.x) * f.cos + (z - f.z) * f.sin;
      front = Math.max(front, ahead);
      rear = Math.min(rear, ahead);
    }
  }
  return front > rear ? [front, rear] : null;
}

function ldu(value: number): string {
  return `${Number(value.toPrecision(3))} LDU`;
}

function boxInFrame(f: PlanFrame, box: PlanBox): PlanBox {
  const corners = [
    toFrame(f, [box.minX, 0, box.minZ]),
    toFrame(f, [box.minX, 0, box.maxZ]),
    toFrame(f, [box.maxX, 0, box.minZ]),
    toFrame(f, [box.maxX, 0, box.maxZ]),
  ];
  return {
    minX: Math.min(...corners.map((c) => c[0])),
    maxX: Math.max(...corners.map((c) => c[0])),
    minZ: Math.min(...corners.map((c) => c[2])),
    maxZ: Math.max(...corners.map((c) => c[2])),
  };
}

function partBoundsIssues(
  baked: PartVehicle,
  bogies: ReadonlyArray<BogieOverride>,
  faces: ReadonlyMap<number, Vec3>,
  boxes: Float64Array,
): string[] {
  const detected = frameOf(baked);
  const issues: string[] = [];
  const localBox = (instance: number): PlanBox | null => {
    const box = planBox(boxes, instance);
    return box && boxInFrame(detected, box);
  };
  for (const coupler of [baked.frontCoupler, baked.rearCoupler]) {
    if (!coupler) continue;
    const box = localBox(coupler.instance);
    const face = faces.get(coupler.instance) ?? coupler.face;
    if (!box) issues.push(`part ${coupler.instance} has no box to bound its coupling face`);
    else {
      const outside = distanceOutside(box, face[0], face[2]);
      if (outside > 0) {
        issues.push(
          `the coupling face of part ${coupler.instance} lies ${ldu(outside)} outside that part's box`,
        );
      }
    }
  }
  bogies.forEach((bogie, b) => {
    const parts = bogie.instances.map(localBox);
    if (parts.length === 0) return;
    const footprint = parts.every((box) => box !== null) ? unionBox(parts) : null;
    if (!footprint) {
      issues.push(`bogie ${b + 1} has a part with no box to bound its pivot`);
      return;
    }
    const outside = distanceOutside(footprint, bogie.pivot[0], bogie.pivot[2]);
    if (outside > 0) {
      issues.push(`bogie ${b + 1}'s pivot lies ${ldu(outside)} outside the footprint of its parts`);
    }
  });
  return issues;
}

function runningGearProblem(vehicle: PartVehicle): string | null {
  const { frontCoupler, rearCoupler } = vehicle;
  if (frontCoupler && rearCoupler) {
    try {
      return runningGearSpanProblem(vehicleSpec(vehicle, false));
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  if (frontCoupler && !(frontCoupler.face[0] > 0)) {
    return `the front coupling face (part ${frontCoupler.instance}) must stay ahead of the midpoint between the guides`;
  }
  if (rearCoupler && !(rearCoupler.face[0] < 0)) {
    return `the rear coupling face (part ${rearCoupler.instance}) must stay behind the midpoint between the guides`;
  }
  return null;
}

export function parseRunningGearOverride(value: unknown): RunningGearOverride | null {
  const decoded = decode(RunningGearOverride, value);
  return decoded.ok ? decoded.value : null;
}
