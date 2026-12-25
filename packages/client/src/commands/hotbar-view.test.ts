import { STUD_LDU } from "@brr/math";
import type { ItemSize } from "../edit/size-labels.ts";
import { describe, expect, it } from "vitest";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import { EMPTY_HOTBAR, hotbarWith, hotbarWithPinToggled } from "./hotbar.ts";
import { hotbarView, type HotbarSlotView } from "./hotbar-view.ts";

function studField(wide: number, deep: number): ItemSize {
  return { kind: "field", studs: [wide, deep], reachLdu: [wide * STUD_LDU, deep * STUD_LDU] };
}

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
    size: studField(studsWide, studsDeep),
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
const IMPORTED = catalogItem(`import:${"a".repeat(64)}`, "Custom_yard", 16, 8, null);
const LARGE_SET = catalogItem("omr:large", "Large set", 120, 88, null);
const LARGE_YARD = catalogItem(`import:${"b".repeat(64)}`, "Large_yard", 120, 88, null);
const EDITED: CatalogItemView = {
  ...catalogItem(`import:${"c".repeat(64)}`, "Custom_yard (2)", 16, 8, null),
  numbered: { name: "Custom_yard", number: 2 },
};
const TREE: CatalogItemView = {
  ...catalogItem("import:tree", "3470 Plant Tree Oval 4 x 4 x 6, Green", 4, 4, GREEN),
  shortLabel: "Plant Tree Oval 4 x 4 x 6",
  listing: { kind: "part", item: "ldraw:3470@2" },
};
const MISSING = "import:no-longer-in-the-catalog";
const SKETCH = "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E";
const BLUEPRINT: CatalogItemView = {
  ...catalogItem("track-blueprint:oval:ldraw:74746", "Oval", 120, 88, null),
  kind: "track",
  planSketch: SKETCH,
};
const PICTURED_SET: CatalogItemView = {
  ...catalogItem("omr:10185-1", "Green Grocer", 32, 32, null),
  thumbnail: "https://bundle.example/standard/10185-1.png",
};
describe("hotbar view", () => {
  it("draws each footprint as a share of the largest one in the hotbar, in the catalog colour when there is one, marks pinned slots, names a library part by its part and colour, keeps the number of a file imported under a name the library already had apart from its caption, and leaves out a slot whose item is not in the catalog", () => {
    const hotbar = [
      { item: IMPORTED.id, pick: IMPORTED.id },
      { item: EDITED.id, pick: EDITED.id },
      { item: "ldraw:3470@2", pick: TREE.id },
      { item: MISSING, pick: MISSING },
    ].reduce(
      hotbarWith,
      hotbarWithPinToggled(hotbarWith(EMPTY_HOTBAR, { item: PLATE.id, pick: PLATE.id }), 0),
    );

    expect(hotbarView(hotbar, [PLATE, IMPORTED, EDITED, TREE])).toEqual([
      {
        item: PLATE.id,
        pick: PLATE.id,
        label: "Baseplate 32 x 32, Green",
        caption: "Baseplate 32 x 32, Green",
        captionNumber: null,
        footprint: { studsWide: 32, studsDeep: 32, sizeLabel: "32×32", wideShare: 1, deepShare: 1 },
        color: GREEN.rgb,
        sketch: null,
        thumbnail: null,
        pinned: true,
        pinnable: true,
      },
      {
        item: IMPORTED.id,
        pick: IMPORTED.id,
        label: "Custom yard",
        caption: "Custom_yard",
        captionNumber: null,
        footprint: {
          studsWide: 16,
          studsDeep: 8,
          sizeLabel: "16×8",
          wideShare: 0.5,
          deepShare: 0.25,
        },
        color: null,
        sketch: null,
        thumbnail: null,
        pinned: false,
        pinnable: true,
      },
      {
        item: EDITED.id,
        pick: EDITED.id,
        label: "Custom yard (2)",
        caption: "Custom_yard",
        captionNumber: 2,
        footprint: {
          studsWide: 16,
          studsDeep: 8,
          sizeLabel: "16×8",
          wideShare: 0.5,
          deepShare: 0.25,
        },
        color: null,
        sketch: null,
        thumbnail: null,
        pinned: false,
        pinnable: true,
      },
      {
        item: "ldraw:3470@2",
        pick: TREE.id,
        label: "3470 Plant Tree Oval 4 x 4 x 6, Green",
        caption: "Plant Tree Oval 4 x 4 x 6",
        captionNumber: null,
        footprint: {
          studsWide: 4,
          studsDeep: 4,
          sizeLabel: "4×4",
          wideShare: 0.125,
          deepShare: 0.125,
        },
        color: GREEN.rgb,
        sketch: null,
        thumbnail: null,
        pinned: false,
        pinnable: true,
      },
    ]);
  });

  it("shows a track blueprint's plan sketch in its slot, gives a set's slot the picture its library row shows, and leaves the picture of a slot whose item has none in the bundle to be drawn, keeping the footprint for the wait", () => {
    const hotbar = [
      { item: BLUEPRINT.id, pick: BLUEPRINT.id },
      { item: PICTURED_SET.id, pick: PICTURED_SET.id },
      { item: IMPORTED.id, pick: IMPORTED.id },
      { item: "ldraw:3470@2", pick: TREE.id },
    ].reduce(hotbarWith, EMPTY_HOTBAR);

    expect(
      hotbarView(hotbar, [BLUEPRINT, PICTURED_SET, IMPORTED, TREE]).map(
        ({ pick, sketch, thumbnail, footprint }) => ({
          pick,
          sketch,
          thumbnail,
          footprint: footprint !== null,
        }),
      ),
    ).toEqual([
      { pick: BLUEPRINT.id, sketch: SKETCH, thumbnail: null, footprint: true },
      {
        pick: PICTURED_SET.id,
        sketch: null,
        thumbnail: PICTURED_SET.thumbnail,
        footprint: true,
      },
      { pick: IMPORTED.id, sketch: null, thumbnail: null, footprint: true },
      { pick: TREE.id, sketch: null, thumbnail: null, footprint: true },
    ]);
  });

  it("scales the footprint shapes that stand in for pictures only against slots that can draw one, so a blueprint, whose slot draws its sketch, leaves a 32 × 32 plate's shape the size it is without it, and a 120 × 88 set or imported model shrinks it to 32/120", () => {
    const plateOnly = hotbarWith(EMPTY_HOTBAR, { item: PLATE.id, pick: PLATE.id });
    const withBlueprint = hotbarWith(plateOnly, { item: BLUEPRINT.id, pick: BLUEPRINT.id });
    const withLargeYard = hotbarWith(plateOnly, { item: LARGE_YARD.id, pick: LARGE_YARD.id });
    const withLargeSet = hotbarWith(plateOnly, { item: LARGE_SET.id, pick: LARGE_SET.id });
    const plateShape = (views: ReadonlyArray<HotbarSlotView>) =>
      views.find(({ item }) => item === PLATE.id)?.footprint;
    const shrunk = {
      studsWide: 32,
      studsDeep: 32,
      sizeLabel: "32×32",
      wideShare: 32 / 120,
      deepShare: 32 / 120,
    };

    expect(plateShape(hotbarView(withBlueprint, [PLATE, BLUEPRINT]))).toEqual(
      plateShape(hotbarView(plateOnly, [PLATE])),
    );
    expect(plateShape(hotbarView(withLargeYard, [PLATE, LARGE_YARD]))).toEqual(shrunk);
    expect(plateShape(hotbarView(withLargeSet, [PLATE, LARGE_SET]))).toEqual(shrunk);
  });
});
