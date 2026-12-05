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
const MISSING = "import:no-longer-in-the-catalog";
const SKETCH = "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E";
const BLUEPRINT: CatalogItemView = {
  ...catalogItem("track-blueprint:oval:ldraw:74746", "Oval", 120, 88, null),
  kind: "track",
  thumbnail: SKETCH,
};
const PICTURED_SET: CatalogItemView = {
  ...catalogItem("omr:10185-1", "Green Grocer", 32, 32, null),
  thumbnail: "https://bundle.example/standard/10185-1.png",
};
describe("hotbar view", () => {
  it("draws each footprint as a share of the largest one in the hotbar, in the catalog colour when there is one, marks pinned slots, and keeps the number of a file imported under a name the library already had apart from its caption", () => {
    const hotbar = hotbarWithPinToggled(
      [PLATE.id, IMPORTED.id, EDITED.id, MISSING].reduce(hotbarWith, EMPTY_HOTBAR),
      0,
    );

    expect(hotbarView(hotbar, [PLATE, IMPORTED, EDITED])).toEqual([
      {
        item: PLATE.id,
        label: "Baseplate 32 x 32, Green",
        caption: "Baseplate 32 x 32, Green",
        captionNumber: null,
        footprint: { studsWide: 32, studsDeep: 32, wideShare: 1, deepShare: 1 },
        color: GREEN.rgb,
        sketch: null,
        pinned: true,
        pinnable: true,
      },
      {
        item: IMPORTED.id,
        label: "Custom yard",
        caption: "Custom_yard",
        captionNumber: null,
        footprint: { studsWide: 16, studsDeep: 8, wideShare: 0.5, deepShare: 0.25 },
        color: null,
        sketch: null,
        pinned: false,
        pinnable: true,
      },
      {
        item: EDITED.id,
        label: "Custom yard (2)",
        caption: "Custom_yard",
        captionNumber: 2,
        footprint: { studsWide: 16, studsDeep: 8, wideShare: 0.5, deepShare: 0.25 },
        color: null,
        sketch: null,
        pinned: false,
        pinnable: true,
      },
      {
        item: MISSING,
        label: MISSING,
        caption: MISSING,
        captionNumber: null,
        footprint: null,
        color: null,
        sketch: null,
        pinned: false,
        pinnable: true,
      },
    ]);
  });

  it("shows a track blueprint's plan sketch in its slot, and keeps a set's footprint in its slot though the set has a rendered thumbnail", () => {
    const hotbar = [BLUEPRINT.id, PICTURED_SET.id].reduce(hotbarWith, EMPTY_HOTBAR);

    expect(
      hotbarView(hotbar, [BLUEPRINT, PICTURED_SET]).map(({ item, sketch, footprint }) => ({
        item,
        sketch,
        footprint: footprint !== null,
      })),
    ).toEqual([
      { item: BLUEPRINT.id, sketch: SKETCH, footprint: true },
      { item: PICTURED_SET.id, sketch: null, footprint: true },
    ]);
  });
});
