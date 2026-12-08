import type { PlanState } from "@brr/domain";
import type { ConsistRecordV1, TrackRecordV2 } from "@brr/schema/world";
import type { PlacedModel } from "./placed-chunks.ts";

export function modelKey({ placeable, handle }: PlacedModel): string {
  return `model ${placeable.id} ${handle.colorId} ${handle.x} ${handle.z} ${handle.yPlates} ${handle.rot}`;
}

export function pieceKey(record: TrackRecordV2): string {
  return `track ${record.ref} ${record.heading} ${JSON.stringify(record.position)} ${record.yPlates} ${record.rise ?? 0}`;
}

export function trainKey(record: ConsistRecordV1): string {
  return `train ${JSON.stringify(record)}`;
}

export function vehicleKey(record: ConsistRecordV1, member: number): string {
  return `vehicle ${member} ${JSON.stringify(record)}`;
}

export function withActivePlan(plans: PlanState, activePlanId: string | null): PlanState {
  if (activePlanId === null || activePlanId === plans.activePlanId) return plans;
  return plans.regions.some((region) => region.id === activePlanId)
    ? { ...plans, activePlanId }
    : plans;
}
