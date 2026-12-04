import { lowestLdrawCodeOfRebrickableColor } from "@brr/catalog/crosswalk";
import type { BundleColor, CrosswalkFile, ElementExistence } from "@brr/schema/bundle";

export type ProducedColorsOf = (partId: string) => ReadonlyArray<number>;

function lowestLdrawColors(
  crosswalk: CrosswalkFile,
  colors: ReadonlyArray<BundleColor>,
): ReadonlyMap<number, number> {
  return lowestLdrawCodeOfRebrickableColor(
    Object.entries(crosswalk.colors).map(([code, ids]) => [Number(code), ids.rebrickable] as const),
    new Set(colors.map(({ code }) => code)),
  );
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
