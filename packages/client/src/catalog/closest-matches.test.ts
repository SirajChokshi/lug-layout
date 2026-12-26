import { describe, expect, it } from "vitest";
import type { CatalogRow } from "./catalog-results.ts";
import type { CatalogIndexes } from "./catalog-words.ts";
import { closestRows, type ClosestSources } from "./closest-matches.ts";
import { LibraryQuery } from "./library-query.ts";
import { ANY_OMR_SET } from "./omr-set-index.ts";
import { searchedCatalog } from "./searched-catalog.test-support.ts";
import { AssemblyIndex, type SetAssemblyView } from "./set-assemblies.ts";

const NOTHING: ReadonlySet<string> = new Set();
const CATALOG = searchedCatalog({
  parts: {
    "3228": "Train Track Straight",
    "3229": "Train Track Curved",
    "2878": "Train Wheel",
    "3001": "Brick 2 x 4",
    "3002": "Brick 2 x 3",
    "3003": "Brick 2 x 2",
    "3004": "Brick 1 x 2",
    "3633": "Fence Lattice 1 x 4 x 1",
  },
  sets: { "4551-1": "Crocodile Locomotive", "10194-1": "Emerald Night" },
});

type Closest = Partial<Pick<ClosestSources, "accepts" | "items" | keyof CatalogIndexes>>;

function closest(
  typed: string,
  { listed = [], ...sources }: Closest & { readonly listed?: ReadonlyArray<CatalogRow> } = {},
): ReadonlyArray<string> {
  return closestRows(
    LibraryQuery.parse(typed),
    {
      ...CATALOG,
      items: () => [],
      accepts: () => true,
      rowOfPart: new Map(),
      offeredParts: NOTHING,
      itemIds: NOTHING,
      setFilter: ANY_OMR_SET,
      ...sources,
    },
    listed,
  ).map((row) => row.key);
}

function modelInGarage(item: string, title: string): SetAssemblyView {
  return {
    item,
    set: "import:garage",
    setLabel: "10264-1 Corner Garage",
    name: `${title}.ldr`,
    title,
    parts: 9,
  };
}

describe("closest matches", () => {
  it("lists the rows with most of what was typed first, a word few rows hold counting for more than one many hold", () => {
    expect(closest("crocodile brick")).toEqual(["set:4551-1"]);
    expect(closest("curved train fence")).toEqual(["part:3229", "part:3633"]);
  });

  it("passes over a word nothing in the catalog holds", () => {
    expect(closest("emerald night express")).toEqual(["set:10194-1"]);
    expect(closest("lovely fence")).toEqual(["part:3633"]);
    expect(closest("lovely")).toEqual([]);
  });

  it("lists what a corrected spelling finds ahead of rows with only some of the words", () => {
    expect(closest("trian wheel")[0]).toBe("part:2878");
  });

  it("lists a few rows a far commoner word finds in place of a known one that no row holds with the rest, then the rows with the words as typed", () => {
    const catalog = searchedCatalog({
      parts: {
        "1": "Horse Cattle",
        ...Object.fromEntries(
          Array.from({ length: 30 }, (_, nth) => [`90${nth}`, `Castle Wagon ${nth}`]),
        ),
      },
    });
    const found = closest("cattle wagon", catalog);

    expect(found.indexOf("part:1")).toBe(8);
  });

  it("leaves out the rows already listed, and says which parts those and the closer rows are, so none comes back as a row of its own", () => {
    const fence = CATALOG.parts?.search(LibraryQuery.parse("fence"), 1, NOTHING).hits[0];
    if (fence === undefined) throw new Error("the catalog has no fence");
    const listed: ReadonlyArray<CatalogRow> = [
      { kind: "part", key: "part:3633", quality: "named", hit: fence },
    ];
    const told: Array<ReadonlyArray<string>> = [];
    const items: ClosestSources["items"] = (_hits, parts) => {
      told.push(parts.map(({ part }) => part.id));
      return [];
    };

    expect(closest("lovely fence", { listed })).toEqual([]);
    expect(closest("curved train fence", { listed, items })).toEqual(["part:3229"]);
    expect(told.at(-1)).toEqual(expect.arrayContaining(["3633", "3229"]));
  });

  it("fills its list with rows the caller accepts, however many closer ones it doesn't", () => {
    const parts = Object.fromEntries(
      Array.from({ length: 40 }, (_, nth) => [`90${nth}`, `Lantern Post ${nth}`]),
    );
    const crowded = searchedCatalog({ parts, sets: { "1-1": "Lantern Festival" } });

    expect(closest("lovely lantern", crowded)).not.toContain("set:1-1");
    expect(closest("lovely lantern", { ...crowded, accepts: (row) => row.kind === "set" })).toEqual(
      ["set:1-1"],
    );
  });

  it("finds a part made in either of two colours typed, though it is in neither at once", () => {
    expect(closest("red white fence")).toEqual(["part:3633"]);
  });

  it("lists a model inside a set for its own title, not once for each model of a set named by a word", () => {
    const assemblies = new AssemblyIndex([
      modelInGarage("import:garage#1", "Tow truck"),
      modelInGarage("import:garage#2", "First floor"),
    ]);

    expect(closest("lovely garage", { assemblies })).toEqual([]);
    expect(closest("lovely truck", { assemblies })).toEqual(["assembly:import:garage#1"]);
  });

  it("lists only rows with every quoted, numbered and excluded word as typed", () => {
    expect(closest("curved train fence -lattice")).toEqual(["part:3229"]);
    expect(closest("curved train fence #3633")).toEqual(["part:3633"]);
    expect(closest('curved train fence "fence lattice"')).toEqual(["part:3633"]);
    expect(closest('curved fence "train fence"')).toEqual([]);
  });

  it("offers a single known word nothing but a far commoner word that starts alike", () => {
    const common = Array.from({ length: 30 }, (_, nth) => [
      [`90${nth}`, `Castle Heat ${nth}`],
      [`80${nth}`, `Lantern ${nth}`],
    ]).flat();
    const catalog = searchedCatalog({
      parts: { "1": "Wheat", "2": "Lattern", ...Object.fromEntries(common) },
    });

    expect(closest("wheat", catalog)).toEqual([]);
    expect(closest("lantern", catalog)).toEqual([]);
    expect(closest("lattern", catalog)).toHaveLength(8);
  });
});
