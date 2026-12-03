import { describe, expect, it } from "vitest";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import { EMPTY_HOTBAR, hotbarWith, hotbarWithPinToggled } from "./hotbar.ts";
import { hotbarView } from "./hotbar-view.ts";

const GREEN = { code: 2, name: "Green", rgb: "#237841" };

function catalogItem(
  id: string,
  label: string,
  studsWide: number,
  studsDeep: number,
  color: CatalogItemView["color"],
): CatalogItemView {
  return {
    id,
    label,
    shortLabel: label,
    group: id,
    groupLabel: label,
    color,
    kind: "model",
    parts: 1,
    studsWide,
    studsDeep,
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  };
}

const PLATE = catalogItem("plate", "Baseplate 32 x 32, Green", 32, 32, GREEN);
const IMPORTED = catalogItem("import:custom", "Custom_yard", 16, 8, null);
const EDITED: CatalogItemView = {
  ...catalogItem("import:edited", "Custom_yard (2)", 16, 8, null),
  numbered: { name: "Custom_yard", number: 2 },
};
const TREE: CatalogItemView = {
  ...catalogItem("import:tree", "3470 Plant Tree Oval 4 x 4 x 6, Green", 4, 4, GREEN),
  shortLabel: "Plant Tree Oval 4 x 4 x 6",
  listing: { kind: "part", item: "ldraw:3470@2" },
};
const MISSING = "import:no-longer-in-the-catalog";
describe("hotbar view", () => {
  it("draws each footprint as a share of the largest one in the hotbar, in the catalog colour when there is one, marks pinned slots, names a library part by its part and colour, and keeps the number of a file imported under a name the library already had apart from its caption", () => {
    const hotbar = hotbarWithPinToggled(
      [
        { item: PLATE.id, pick: PLATE.id },
        { item: IMPORTED.id, pick: IMPORTED.id },
        { item: EDITED.id, pick: EDITED.id },
        { item: "ldraw:3470@2", pick: TREE.id },
        { item: MISSING, pick: MISSING },
      ].reduce(hotbarWith, EMPTY_HOTBAR),
      0,
    );

    expect(hotbarView(hotbar, [PLATE, IMPORTED, EDITED, TREE])).toEqual([
      {
        item: PLATE.id,
        pick: PLATE.id,
        label: "Baseplate 32 x 32, Green",
        caption: "Baseplate 32 x 32, Green",
        captionNumber: null,
        footprint: { studsWide: 32, studsDeep: 32, wideShare: 1, deepShare: 1 },
        color: GREEN.rgb,
        pinned: true,
        pinnable: true,
      },
      {
        item: IMPORTED.id,
        pick: IMPORTED.id,
        label: "Custom yard",
        caption: "Custom_yard",
        captionNumber: null,
        footprint: { studsWide: 16, studsDeep: 8, wideShare: 0.5, deepShare: 0.25 },
        color: null,
        pinned: false,
        pinnable: true,
      },
      {
        item: EDITED.id,
        pick: EDITED.id,
        label: "Custom yard (2)",
        caption: "Custom_yard",
        captionNumber: 2,
        footprint: { studsWide: 16, studsDeep: 8, wideShare: 0.5, deepShare: 0.25 },
        color: null,
        pinned: false,
        pinnable: true,
      },
      {
        item: "ldraw:3470@2",
        pick: TREE.id,
        label: "3470 Plant Tree Oval 4 x 4 x 6, Green",
        caption: "Plant Tree Oval 4 x 4 x 6",
        captionNumber: null,
        footprint: { studsWide: 4, studsDeep: 4, wideShare: 0.125, deepShare: 0.125 },
        color: GREEN.rgb,
        pinned: false,
        pinnable: true,
      },
      {
        item: MISSING,
        pick: MISSING,
        label: MISSING,
        caption: MISSING,
        captionNumber: null,
        footprint: null,
        color: null,
        pinned: false,
        pinnable: true,
      },
    ]);
  });
});
