import type { TableTypeNeed } from "@brr/domain";

export function tableShortText(need: TableTypeNeed): string {
  return `${need.name}: ${need.placed} placed, ${need.owned} owned, ${need.toGet} to get`;
}
