import type { GroupRecordV2 } from "@brr/schema/world";

export interface GroupLookup {
  group(id: number): GroupRecordV2 | undefined;
}

export function builderOf(
  owner: number | null | undefined,
  group: number | null | undefined,
  groups: GroupLookup,
): number | null {
  if (owner !== null && owner !== undefined) return owner;
  let at = group ?? undefined;
  while (at !== undefined) {
    const record = groups.group(at);
    if (!record) return null;
    if (record.owner !== undefined) return record.owner;
    at = record.parent;
  }
  return null;
}
