import type { CatalogCrosswalk } from "@brr/catalog";
import type { LibraryPartsFile } from "@brr/schema/bundle";

export function producedColors(
  file: LibraryPartsFile,
  crosswalk: CatalogCrosswalk,
): ReadonlyMap<string, ReadonlyArray<number>> {
  const { rebrickable, colorCount, colors } = file.parts;
  const byRebrickable = new Map<string, ReadonlyArray<number>>();
  let at = 0;
  for (let i = 0; i < rebrickable.length; i++) {
    const count = colorCount[i] ?? 0;
    const element = rebrickable[i] ?? "";
    if (!byRebrickable.has(element)) byRebrickable.set(element, colors.slice(at, at + count));
    at += count;
  }
  const byPart = new Map<string, ReadonlyArray<number>>();
  for (const [part, ids] of crosswalk.parts) {
    const produced = ids.rebrickable === null ? undefined : byRebrickable.get(ids.rebrickable);
    if (produced) byPart.set(part, produced);
  }
  return byPart;
}
