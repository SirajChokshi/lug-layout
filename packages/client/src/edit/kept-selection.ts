import type { PlanState } from "@brr/domain";
import type { ConsistRecordV1, TrackRecordV2 } from "@brr/schema/world";
import type { PlacedModel } from "./placed-chunks.ts";

const CHILD_KEY = /^child (\d+) (model .+)$/u;

export function modelKey({ placeable, handle }: PlacedModel): string {
  return `model ${placeable.id} ${handle.colorId} ${handle.x} ${handle.z} ${handle.yPlates} ${handle.rot}`;
}

export function childKey(model: PlacedModel, node: number): string {
  return `child ${node} ${modelKey(model)}`;
}

export function childOfKey(key: string): { readonly node: number; readonly model: string } | null {
  const parts = CHILD_KEY.exec(key);
  const node = parts?.[1];
  const model = parts?.[2];
  return node === undefined || model === undefined ? null : { node: Number(node), model };
}

export function pieceKey(record: TrackRecordV2): string {
  return `track ${record.ref} ${record.heading} ${JSON.stringify(record.position)} ${record.yPlates} ${record.rise ?? 0}`;
}

export function trainKey(record: ConsistRecordV1): string {
  return `train ${JSON.stringify(record)}`;
}

export function withActivePlan(plans: PlanState, activePlanId: string | null): PlanState {
  if (activePlanId === null || activePlanId === plans.activePlanId) return plans;
  return plans.regions.some((region) => region.id === activePlanId)
    ? { ...plans, activePlanId }
    : plans;
}
