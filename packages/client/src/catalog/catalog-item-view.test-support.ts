import { STUD_LDU } from "@brr/math";
import type { CatalogItemView } from "./placeable-catalog.ts";

type VariedFields = "id" | "label" | "kind";

export function catalogItemView(
  studsWide: number,
  studsDeep: number,
  item: Pick<CatalogItemView, VariedFields> & Partial<CatalogItemView>,
): CatalogItemView {
  return {
    group: item.id,
    shortLabel: item.label,
    groupLabel: item.label,
    color: null,
    parts: 1,
    studsWide,
    studsDeep,
    size: {
      kind: "field",
      studs: [studsWide, studsDeep],
      reachLdu: [studsWide * STUD_LDU, studsDeep * STUD_LDU],
    },
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
    ...item,
  };
}
