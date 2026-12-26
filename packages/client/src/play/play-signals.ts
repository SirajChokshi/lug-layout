import type { SignalRecordV1 } from "@brr/schema/world";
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
    const { box } = model;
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
    const { box } = model;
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
