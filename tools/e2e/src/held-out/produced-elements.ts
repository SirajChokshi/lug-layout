import type { BundleColor, CrosswalkFile, ElementExistence } from "@brr/schema/bundle";

export type ProducedColorsOf = (partId: string) => ReadonlyArray<number>;

function lowestLdrawColors(
  crosswalk: CrosswalkFile,
  colors: ReadonlyArray<BundleColor>,
): ReadonlyMap<number, number> {
  const chosen = new Map<number, number>();
  for (const { code } of colors) {
    const rebrickable = crosswalk.colors[String(code)]?.rebrickable;
    if (rebrickable === null || rebrickable === undefined) continue;
    const held = chosen.get(rebrickable);
    if (held === undefined || code < held) chosen.set(rebrickable, code);
  }
  return chosen;
}

export function producedLdrawColors(
  crosswalk: CrosswalkFile,
  existence: ElementExistence,
  colors: ReadonlyArray<BundleColor>,
): ProducedColorsOf {
  const ldrawOf = lowestLdrawColors(crosswalk, colors);
  return (partId) => {
    const ids = crosswalk.parts[partId];
    if (!ids?.rebrickable || ids.components) return [];
    return existence.producedColors(ids.rebrickable).flatMap((color) => {
      const ldraw = ldrawOf.get(color);
      return ldraw === undefined ? [] : [ldraw];
    });
  };
}
