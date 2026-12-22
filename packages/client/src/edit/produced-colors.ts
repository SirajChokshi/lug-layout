import type { CatalogCrosswalk } from "@brr/catalog";
import type { LibraryPartsFile } from "@brr/schema/bundle";

function byPart<T>(
  file: LibraryPartsFile,
  crosswalk: CatalogCrosswalk,
  valueAt: (row: number, firstColor: number) => T,
): ReadonlyMap<string, T> {
  const { rebrickable, colorCount } = file.parts;
  const byRebrickable = new Map<string, T>();
  let at = 0;
  for (let i = 0; i < rebrickable.length; i++) {
    const element = rebrickable[i] ?? "";
    if (!byRebrickable.has(element)) byRebrickable.set(element, valueAt(i, at));
    at += colorCount[i] ?? 0;
  }
  const values = new Map<string, T>();
  for (const [part, ids] of crosswalk.parts) {
    const value = ids.rebrickable === null ? undefined : byRebrickable.get(ids.rebrickable);
    if (value !== undefined) values.set(part, value);
  }
  return values;
}

export function producedColors(
  file: LibraryPartsFile,
  crosswalk: CatalogCrosswalk,
): ReadonlyMap<string, ReadonlyArray<number>> {
  const { colorCount, colors } = file.parts;
  return byPart(file, crosswalk, (row, at) => colors.slice(at, at + (colorCount[row] ?? 0)));
}

export function inventoryCounts(
  file: LibraryPartsFile,
  crosswalk: CatalogCrosswalk,
): ReadonlyMap<string, number> {
  const { inventoryCount } = file.parts;
  return byPart(file, crosswalk, (row) => inventoryCount[row] ?? 0);
}
