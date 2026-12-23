import type { PlanState } from "@brr/domain";
import type { ConsistRecordV1, TrackRecordV2 } from "@brr/schema/world";
import type { PlacedModel } from "./placed-chunks.ts";

export function modelKey({ placeable, handle }: PlacedModel): string {
  return `model ${placeable.id} ${handle.colorId} ${handle.x} ${handle.z} ${handle.yPlates} ${handle.rot}`;
}

const CHILD_KEY = /^child (\d+) (model .*)$/u;

export function childKey(model: PlacedModel, node: number): string {
  return `child ${node} ${modelKey(model)}`;
}

export function keptChildren(keys: Iterable<string>): ReadonlyMap<string, ReadonlyArray<number>> {
  const kept = new Map<string, number[]>();
  for (const key of keys) {
    const match = CHILD_KEY.exec(key);
    if (!match) continue;
    const [, node, model] = match;
    if (node === undefined || model === undefined) continue;
    kept.set(model, [...(kept.get(model) ?? []), Number(node)]);
  }
  return kept;
}

export function pieceKey(record: TrackRecordV2): string {
  return `track ${record.ref} ${record.heading} ${JSON.stringify(record.position)} ${record.yPlates} ${record.rise ?? 0}`;
}

function unnamedTrain(record: ConsistRecordV1): string {
  const { name: _, ...standing } = record;
  return JSON.stringify(standing);
}

export function trainKey(record: ConsistRecordV1): string {
  return `train ${unnamedTrain(record)}`;
}

export function vehicleKey(record: ConsistRecordV1, member: number): string {
  return `vehicle ${member} ${unnamedTrain(record)}`;
}

export function withActivePlan(plans: PlanState, activePlanId: string | null): PlanState {
  if (activePlanId === null || activePlanId === plans.activePlanId) return plans;
  return plans.regions.some((region) => region.id === activePlanId)
    ? { ...plans, activePlanId }
    : plans;
}
