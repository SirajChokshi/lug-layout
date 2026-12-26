import type { SignalRecordV1 } from "@brr/schema/world";
import type { PoseChange } from "@brr/domain";
import type { PlacedModel } from "../edit/placed-chunks.ts";

export type PlaySignalState = "off" | "stop" | "go";

export interface PlaySignalView {
  readonly index: number;
  readonly label: string;
  readonly state: PlaySignalState;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SignalModel {
  readonly model: PlacedModel;
  readonly record: Omit<SignalRecordV1, "state">;
}

export const SIGNAL_MODEL_FLOATS = 7;
const SIGNAL_LOCATION_FLOATS = 2;

export function signalModel(model: PlacedModel, ref: string): SignalModel {
  const h = model.handle;
  return {
    model,
    record: {
      ref,
      color: h.colorId,
      x: h.x,
      z: h.z,
      yPlates: h.yPlates,
      rot: h.rot,
      ...(h.offGrid ? { offGrid: h.offGrid } : {}),
    },
  };
}

export function sameSignalModel(
  a: Omit<SignalRecordV1, "state">,
  b: Omit<SignalRecordV1, "state">,
): boolean {
  return (
    a.ref === b.ref &&
    a.color === b.color &&
    a.x === b.x &&
    a.z === b.z &&
    a.yPlates === b.yPlates &&
    a.rot === b.rot &&
    (a.offGrid?.[0] ?? 0) === (b.offGrid?.[0] ?? 0) &&
    (a.offGrid?.[1] ?? 0) === (b.offGrid?.[1] ?? 0)
  );
}

function keyOf(record: Omit<SignalRecordV1, "state">): string {
  return JSON.stringify([
    record.ref,
    record.color,
    record.x,
    record.z,
    record.yPlates,
    record.rot,
    record.offGrid?.[0] ?? 0,
    record.offGrid?.[1] ?? 0,
  ]);
}

export function packSignalModels(
  models: ReadonlyArray<SignalModel>,
  saved: ReadonlyArray<SignalRecordV1>,
): Float64Array {
  const states = new Map(saved.map((signal) => [keyOf(signal), signal.state]));
  const out = new Float64Array(models.length * SIGNAL_MODEL_FLOATS);
  models.forEach(({ model, record }, i) => {
    const box = signalBox(model);
    const state = model.handle.live ? states.get(keyOf(record)) : undefined;
    out.set(
      [
        box.minX,
        box.minY,
        box.minZ,
        box.maxX,
        box.maxY,
        box.maxZ,
        state === "stop" ? 2 : state === "go" ? 1 : 0,
      ],
      i * SIGNAL_MODEL_FLOATS,
    );
  });
  return out;
}

export function signalViews(
  models: ReadonlyArray<SignalModel>,
  locations: Float64Array | undefined,
  saved: ReadonlyArray<SignalRecordV1>,
): PlaySignalView[] {
  if (!locations) return [];
  const states = new Map(saved.map((signal) => [keyOf(signal), signal.state]));
  return models.flatMap(({ model, record }, index) => {
    if ((locations[index * SIGNAL_LOCATION_FLOATS] ?? -1) < 0 || !model.handle.live) return [];
    const box = signalBox(model);
    return [
      {
        index,
        label: model.handle.name ?? model.placeable.label,
        state: states.get(keyOf(record)) ?? ("off" as const),
        x: (box.minX + box.maxX) / 2,
        y: box.maxY,
        z: (box.minZ + box.maxZ) / 2,
      },
    ];
  });
}

export function signalBox(model: PlacedModel): PlacedModel["box"] {
  const body = model.carried?.bodyBox;
  if (!body) return model.box;
  return {
    minX: body[0] ?? model.box.minX,
    minY: body[1] ?? model.box.minY,
    minZ: body[2] ?? model.box.minZ,
    maxX: body[3] ?? model.box.maxX,
    maxY: body[4] ?? model.box.maxY,
    maxZ: body[5] ?? model.box.maxZ,
  };
}

export function followSignalEdits(
  saved: ReadonlyArray<SignalRecordV1>,
  changes: ReadonlyArray<PoseChange>,
  refs: ReadonlyArray<string>,
): ReadonlyArray<SignalRecordV1> {
  const recordOf = (pose: NonNullable<PoseChange["before"]>): Omit<SignalRecordV1, "state"> => {
    const offGrid = "offGrid" in pose ? pose.offGrid : undefined;
    return {
      ref: refs[pose.refId] ?? "",
      color: pose.colorId,
      x: pose.x,
      z: pose.z,
      yPlates: pose.yPlates,
      rot: pose.rot,
      ...(Array.isArray(offGrid) && typeof offGrid[0] === "number" && typeof offGrid[1] === "number"
        ? { offGrid: [offGrid[0], offGrid[1]] as const }
        : {}),
    };
  };
  const moved = new Map<string, Omit<SignalRecordV1, "state"> | null>();
  for (const change of changes) {
    if (change.before) {
      moved.set(keyOf(recordOf(change.before)), change.after ? recordOf(change.after) : null);
    }
  }
  let changed = false;
  const next: SignalRecordV1[] = [];
  for (const signal of saved) {
    const key = keyOf(signal);
    if (!moved.has(key)) {
      next.push(signal);
      continue;
    }
    const to = moved.get(key);
    if (to === null || to === undefined) {
      changed = true;
    } else if (keyOf(to) !== key) {
      changed = true;
      next.push({ ...to, state: signal.state });
    } else {
      next.push(signal);
    }
  }
  return changed ? next : saved;
}
