import type { EditKind } from "@brr/domain";

export function stepEditsWorld(kind: EditKind | null): boolean {
  return kind !== "ruler";
}
