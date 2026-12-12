import { tableNeeds, type PlanRegion, type TableType, type TableTypeNeed } from "@brr/domain";

export function shortTableTypes(
  region: PlanRegion,
  types: ReadonlyArray<TableType>,
): ReadonlyArray<TableTypeNeed> {
  return tableNeeds(region, types).types.filter((need) => need.toGet > 0);
}

export function tableShortText(need: TableTypeNeed): string {
  return `${need.name}: ${need.placed} placed, ${need.owned} owned, ${need.toGet} to get`;
}
