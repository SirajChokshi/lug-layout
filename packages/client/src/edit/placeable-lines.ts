import type { PartAsset } from "@brr/catalog";
import type { BomLine } from "@brr/domain";
import type { ColorTable } from "../scene/viewer-scene.ts";
import type { Placeable } from "./placeable.ts";

export function placeableLines(
  placeable: Placeable,
  assets: ReadonlyArray<PartAsset>,
  colors: ColorTable,
): BomLine[] {
  const { parts } = placeable;
  const lines = new Map<string, BomLine>();
  for (let i = 0; i < parts.count; i++) {
    const partIndex = parts.partIndex[i] ?? 0;
    const part = assets[partIndex]?.id;
    if (part === undefined)
      throw new RangeError(`part index ${partIndex} is not in the part table`);
    const ldrawColor = colors.codeAt(parts.colorIndex[i] ?? 0);
    const key = `${part}\u0000${ldrawColor}`;
    lines.set(key, { part, ldrawColor, quantity: (lines.get(key)?.quantity ?? 0) + 1 });
  }
  return [...lines.values()];
}
