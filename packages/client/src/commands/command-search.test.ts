import { STUD_LDU } from "@brr/math";
import type { ItemSize } from "../edit/size-labels.ts";
import { describe, expect, it } from "vitest";
import type { CatalogRow } from "../catalog/catalog-results.ts";
import type { CatalogSearchView } from "../catalog/catalog-search.ts";
import type { LibraryPartHit } from "../catalog/library-part-index.ts";
import { LibraryQuery } from "../catalog/library-query.ts";
import type { OmrSetHit } from "../catalog/omr-set-index.ts";
import { PaletteIndex } from "../catalog/palette-index.ts";
import type { MatchQuality } from "../catalog/search-text.ts";
import { AssemblyIndex } from "../catalog/set-assemblies.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import type { NamedGroup, PlacedCopy } from "../edit/editor.ts";
import {
  itemsNotListedAsParts,
  searchPalette,
  type PaletteResult,
  type PaletteSources,
} from "./command-search.ts";
import type { CommandId } from "./editor-commands.ts";

function studField(wide: number, deep: number): ItemSize {
  return { kind: "field", studs: [wide, deep], reachLdu: [wide * STUD_LDU, deep * STUD_LDU] };
}

function baseplate(
  part: string,
  studs: number,
  code: number,
  colorName: string,
  rgb: string,
  elements: ReadonlyArray<string> = [],
): CatalogItemView {
  const title = `Baseplate ${studs} x ${studs}`;
  return {
    id: `ldraw:${part}@${code}`,
    label: `${part} ${title}, ${colorName}`,
    group: `ldraw:${part}`,
    shortLabel: `${part} ${studs}×${studs}`,
    groupLabel: `${part} ${title}`,
    color: { code, name: colorName, rgb },
    kind: "baseplate",
    parts: 1,
    studsWide: studs,
    studsDeep: studs,
    size: studField(studs, studs),
    thumbnail: null,
    aliases: [],
    elements,
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  };
}

function roadPlate(part: string, title: string, studs: number, alias: string): CatalogItemView {
  return {
    id: `ldraw:${part}@72`,
    label: `${part} ${title}, Dark_Bluish_Grey`,
    group: `ldraw:${part}`,
    shortLabel: `${part} ${studs}×${studs}`,
    groupLabel: `${part} ${title}`,
    color: { code: 72, name: "Dark_Bluish_Grey", rgb: "#6C6E68" },
    kind: "road-plate",
    parts: 1,
    studsWide: studs,
    studsDeep: studs,
    size: studField(studs, studs),
    thumbnail: null,
    aliases: [alias],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  };
}

const catalog: ReadonlyArray<CatalogItemView> = [
  baseplate("3811", 32, 10, "Bright_Green", "#58AB41"),
  baseplate("3811", 32, 2, "Green", "#00852B", ["381128", "4219692"]),
  baseplate("3811", 32, 1, "Blue", "#1E5AA8"),
  baseplate("3867", 16, 2, "Green", "#00852B"),
  {
    id: "ldraw:44336p01@2",
    label: "44336p01 Baseplate 32 x 32 Road 6-Stud Straight with Yellow Road Edge Pattern, Green",
    group: "ldraw:44336p01",
    shortLabel: "44336p01 32×32",
    groupLabel: "44336p01 Baseplate 32 x 32 Road 6-Stud Straight with Yellow Road Edge Pattern",
    color: { code: 2, name: "Green", rgb: "#00852B" },
    kind: "road-plate",
    parts: 1,
    studsWide: 32,
    studsDeep: 32,
    size: studField(32, 32),
    thumbnail: null,
    aliases: ["44336pr0001"],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  },
  roadPlate(
    "44336p03",
    "Baseplate 32 x 32 Road 6-Stud Straight with Runway Pattern",
    32,
    "44336pr0003",
  ),
  roadPlate("2358p02", "Baseplate 48 x 48 Road 7-Stud Crossroads", 48, "2358pr0002"),
  baseplate("4186", 48, 2, "Green", "#00852B"),
];

const index = new PaletteIndex(catalog);
const SERVER_OFF: CatalogSearchView = { query: "", status: "off", hits: [] };
interface LibraryMatches {
  readonly query: string;
  readonly hits: ReadonlyArray<LibraryPartHit>;
  readonly offered: ReadonlyArray<LibraryPartHit>;
}

const NO_PARTS: LibraryMatches = { query: "", hits: [], offered: [] };
const NO_SETS = {
  rowOfPart: new Map<string, string>(),
  assemblies: new AssemblyIndex([]),
  sets: { query: "", hits: [] },
};
const AS_TYPED: Pick<PaletteSources, "understood" | "closest"> = {
  understood: (query) => query,
  closest: () => [],
};
const LIBRARY_GREEN = { code: 2, name: "Green", rgb: "#00852B" };
const TREE: LibraryPartHit = {
  part: {
    id: "3470",
    title: "Plant Tree Oval 4 x 4 x 6",
    category: "Plant",
    group: "Plants & Trees",
    uses: 70,
    rebrickable: "3470",
    colors: [LIBRARY_GREEN],
  },
  colors: [LIBRARY_GREEN],
  quality: "exact",
};

function served(query: string, ids: ReadonlyArray<string>): CatalogSearchView {
  return {
    query,
    status: "ready",
    hits: ids.map((id) => ({
      id,
      label: id,
      section: "baseplates",
      kind: "baseplate",
      file: null,
    })),
  };
}

function search(
  query: string,
  recent: ReadonlyArray<string> = [],
  remote: CatalogSearchView = SERVER_OFF,
  library: LibraryMatches = NO_PARTS,
  placed: ReadonlyArray<PlacedCopy> = [],
  sets: Pick<PaletteSources, "rowOfPart" | "assemblies" | "sets"> = NO_SETS,
  groups: ReadonlyArray<NamedGroup> = [],
) {
  return searchPalette(query, {
    catalog,
    index,
    recent,
    remote,
    library,
    ...sets,
    ...AS_TYPED,
    enabled: (id: CommandId) => id !== "delete",
    placed: (items, named) =>
      placed.filter((copy) => items.has(copy.item) || (copy.name !== null && named(copy.name))),
    groups: (named) => groups.filter((group) => named(group.name)),
  });
}

function name(result: PaletteResult | undefined): string {
  if (!result) return "nothing";
  switch (result.kind) {
    case "item":
      return result.item.id;
    case "part":
      return `part:${result.hit.part.id}`;
    case "command":
      return result.spec.id;
    case "placed":
      return result.label;
    case "group":
      return `group:${result.name} (${result.pieces})`;
    case "assembly":
      return `assembly:${result.assembly.title}`;
    case "set":
      return `set:${result.set.number}`;
    default: {
      const unhandled: never = result;
      throw new Error(`unhandled palette result ${String(unhandled)}`);
    }
  }
}

function kindOf(result: PaletteResult): string {
  switch (result.kind) {
    case "item":
    case "placed":
      return result.catalogKind;
    case "part":
      return "part";
    case "command":
    case "assembly":
    case "set":
    case "group":
      return result.kind;
    default: {
      const unhandled: never = result;
      throw new Error(`unhandled palette result ${String(unhandled)}`);
    }
  }
}

function modelledSet(number: string, title: string, quality: MatchQuality): OmrSetHit {
  const model = {
    item: `import:${number}`,
    file: `${number}.mpd`,
    variant: null,
    sha256: "0".repeat(64),
    bytes: 1,
    url: `https://mirror.test/${number}.mpd`,
  };
  return {
    number,
    name: title,
    year: 2009,
    theme: ["Creator"],
    parts: 1,
    models: [model],
    quality,
  };
}

function copyOf(
  item: string,
  slot: number,
  x: number,
  z: number,
  given: string | null = null,
): PlacedCopy {
  return {
    item,
    name: given,
    key: { chunkKey: 0, slot },
    x,
    z,
    location: `on Table 1, ${x / STUD_LDU} studs from the left and ${z / STUD_LDU + 32} studs from the back`,
  };
}

describe("palette search", () => {
  it.each([
    ["green 32x32", "ldraw:3811@2"],
    ["green 32 x 32", "ldraw:3811@2"],
    ["32×32 green", "ldraw:3811@2"],
    ["bright green", "ldraw:3811@10"],
    ["3867", "ldraw:3867@2"],
    ["green road", "ldraw:44336p01@2"],
    ["undo", "undo"],
    ["remove", "delete"],
    ["track", "draw-track"],
    ["help", "show-shortcuts"],
    ["print", "print-sheets"],
    ["sheets", "print-sheets"],
    ["44336pr0003", "ldraw:44336p03@72"],
    ["4219692", "ldraw:3811@2"],
    ["crosroads", "ldraw:2358p02@72"],
    ["-road baseplate 48", "ldraw:4186@2"],
  ])("puts the best match for %s first", (query, expected) => {
    expect(name(search(query)[0])).toBe(expected);
  });

  it("needs every word to match", () => {
    expect(search("blue road").map(name)).toEqual([]);
    expect(search("bright green 16x16").map(name)).toEqual([]);
  });

  it("keeps a disabled command but ranks an enabled one with the same match above it", () => {
    const results = search("selection");
    const del = results.findIndex((r) => name(r) === "delete");
    const focus = results.findIndex((r) => name(r) === "focus");
    expect(del).toBeGreaterThan(focus);
    expect(results[del]).toMatchObject({ kind: "command", enabled: false });
  });

  it("lists recent parts, then commands that can run now, when the query is empty", () => {
    const results = search("", ["ldraw:3867@2", "ldraw:3811@1"]);
    expect(results.slice(0, 2).map(name)).toEqual(["ldraw:3867@2", "ldraw:3811@1"]);
    const commands = results.slice(2);
    expect(commands.every((result) => result.kind === "command")).toBe(true);
    const firstDisabled = commands.findIndex((r) => r.kind === "command" && !r.enabled);
    expect(commands.slice(firstDisabled).every((r) => r.kind === "command" && !r.enabled)).toBe(
      true,
    );
  });

  it("lifts a recent part above an equal match", () => {
    expect(name(search("baseplate 32", ["ldraw:3811@1"])[0])).toBe("ldraw:3811@1");
  });

  it("ranks a command whose title has the word with the parts named by it, not below them", () => {
    const kinds = search("straight").map((result) => result.kind);
    expect(kinds).toContain("item");
    expect(kinds.lastIndexOf("command")).toBeLessThan(kinds.indexOf("item"));
    expect(
      search("straight")
        .filter((result) => result.kind === "command")
        .map(name),
    ).toEqual(expect.arrayContaining(["extend-straight"]));
    for (const query of ["road", "Show road joins", "Show edges on the table"]) {
      expect(
        search(query)
          .filter((result) => result.kind === "command")
          .map(name),
      ).toContain("toggle-joins");
    }
  });

  it("lists the server's hits on parts the catalog has after every local result, in the server's order, each part once", () => {
    const remote = served("road", [
      "ldraw:3811@1",
      "ldraw:2358p02@72",
      "ldraw:99999@4",
      "ldraw:4186@2",
    ]);

    expect(search("road", [], remote).map(name)).toEqual([
      ...search("road").map(name),
      "ldraw:3811@1",
      "ldraw:4186@2",
    ]);
  });

  it("keeps the server's hits for an earlier query out of the results", () => {
    expect(search("road", [], served("roa", ["ldraw:3811@1"])).map(name)).toEqual(
      search("road").map(name),
    );
  });

  it("lists the parts library's matches for the query typed after every word match and before anything that only holds it inside a word, and marks one placed recently", () => {
    const runways = { query: "unway", hits: [TREE], offered: [] };
    const results = search("unway", ["ldraw:3470@2"], SERVER_OFF, runways);
    const inside = search("unway").map(name);

    expect({
      inside: inside.length > 0,
      order: results.map(name),
      recent: results[0]?.kind === "part" && results[0].recent,
      stale: search("unwa", [], SERVER_OFF, runways).map(name).includes("part:3470"),
    }).toEqual({ inside: true, order: ["part:3470", ...inside], recent: true, stale: false });
  });

  it("lists each placed copy of a matching part at its stud, ranked with its own colour's row, and no copy of a part that doesn't match", () => {
    const placed = [
      copyOf("ldraw:3811@10", 1, 640, 0),
      copyOf("ldraw:3811@2", 2, 0, -320),
      copyOf("ldraw:3867@2", 3, 0, 0),
    ];
    const names = search("green 32x32", [], SERVER_OFF, NO_PARTS, placed).map(name);

    expect(names.filter((found) => found.includes("3811"))).toEqual([
      "ldraw:3811@2",
      "3811 Baseplate 32 x 32, Green (on Table 1, 0 studs from the left and 16 studs from the back)",
      "ldraw:3811@10",
      "3811 Baseplate 32 x 32, Bright_Green (on Table 1, 32 studs from the left and 32 studs from the back)",
    ]);
    expect(names.filter((found) => found.includes("3867"))).toEqual([]);
  });

  it("lists a placed copy and a set's assembly named with a size and a height above a set that only mentions it, whether the size is typed whole, turned or as the footprint alone", () => {
    const placed = [copyOf("ldraw:3867@2", 1, 0, 0, "Yard 48 x 96 x 12")];
    const assemblies = new AssemblyIndex([
      {
        item: "import:shed#1",
        set: "import:shed",
        setLabel: "Goods shed",
        name: "shed 48 x 96 x 12",
        title: "Shed 48 x 96 x 12",
        parts: 9,
      },
    ]);
    const mentioned = [modelledSet("48-1", "Bridge", "exact")];
    const found = (query: string) =>
      search(query, [], SERVER_OFF, NO_PARTS, placed, {
        rowOfPart: new Map(),
        assemblies,
        sets: { query, hits: mentioned },
      }).map(name);

    for (const query of ["48x96x12", "96x48x12", "48x96"]) {
      expect(found(query)).toHaveLength(3);
      expect([query, found(query).at(-1)]).toEqual([query, "set:48-1"]);
    }
  });

  it("lists a picked library part once, as a part, with each of its placed copies, the ones placed through a frame variant of it included, and no row of its own for the variant or, when the parts library lists the part, for the picked file", () => {
    const tree: CatalogItemView = {
      ...baseplate("3470", 4, 2, "Green", "#00852B"),
      id: "import:tree",
      label: "3470 Plant Tree Oval 4 x 4 x 6, Green",
      group: "import:tree",
      groupLabel: "3470 Plant Tree Oval 4 x 4 x 6, Green",
      kind: "model",
      listing: { kind: "part", item: "ldraw:3470@2" },
    };
    const variant: CatalogItemView = {
      ...tree,
      id: "import:tree-variant",
      group: "import:tree-variant",
      listing: { kind: "variant", item: "ldraw:3470@2" },
    };
    const withTree = [...catalog, tree, variant];
    const placed = [copyOf("import:tree", 1, 0, 0), copyOf("import:tree-variant", 2, 160, 0)];
    const sources = {
      ...NO_SETS,
      ...AS_TYPED,
      catalog: withTree,
      index: new PaletteIndex([...catalog, tree]),
      recent: [],
      remote: SERVER_OFF,
      enabled: () => true,
      placed: (items: ReadonlySet<string>) => placed.filter((copy) => items.has(copy.item)),
      groups: () => [],
    };
    const treeRows = (library: LibraryMatches) =>
      searchPalette("tree", { ...sources, library })
        .map((result) => `${name(result)} (${kindOf(result)})`)
        .filter((found) => found.includes("tree") || found.includes("3470"));

    expect({
      picked: treeRows(NO_PARTS),
      inTheLibrary: treeRows({ query: "tree", hits: [TREE], offered: [] }),
    }).toEqual({
      picked: [
        "import:tree (part)",
        "3470 Plant Tree Oval 4 x 4 x 6, Green (on Table 1, 0 studs from the left and 32 studs from the back) (part)",
        "3470 Plant Tree Oval 4 x 4 x 6, Green (on Table 1, 8 studs from the left and 32 studs from the back) (part)",
      ],
      inTheLibrary: [
        "part:3470 (part)",
        "3470 Plant Tree Oval 4 x 4 x 6, Green (on Table 1, 0 studs from the left and 32 studs from the back) (part)",
        "3470 Plant Tree Oval 4 x 4 x 6, Green (on Table 1, 8 studs from the left and 32 studs from the back) (part)",
      ],
    });
  });

  it("lists sets and their named models beside the parts, a set or model named by the query above a part that only mentions it", () => {
    const mentions: LibraryPartHit = { ...TREE, quality: "exact" };
    const assemblies = new AssemblyIndex([
      {
        item: "omr:2150-1/station with platform.ldr",
        set: "omr:2150-1",
        setLabel: "2150-1 Train Station (1996)",
        name: "station with platform.ldr",
        title: "station with platform",
        parts: 40,
      },
    ]);
    const found = (query: string) =>
      search(query, [], SERVER_OFF, { query, hits: [mentions], offered: [] }, [], {
        rowOfPart: new Map(),
        assemblies,
        sets: { query, hits: [modelledSet("10194-1", "Emerald Night", "named")] },
      }).map(name);

    expect({ set: found("emerald night"), assembly: found("station platform")[0] }).toEqual({
      set: ["set:10194-1", "part:3470"],
      assembly: "assembly:station with platform",
    });
  });

  it("finds a placed model by the name its builder gave it, first and under that name, and still by its own title", () => {
    const placed = [
      copyOf("ldraw:3811@2", 1, 0, 0, "Main Street"),
      copyOf("ldraw:3867@2", 2, 320, 0),
    ];
    const found = (query: string) =>
      search(query, [], SERVER_OFF, NO_PARTS, placed).filter((result) => result.kind === "placed");

    expect({
      byName: search("main street", [], SERVER_OFF, NO_PARTS, placed).map(name)[0],
      typing: found("main str").map(name),
      byTitle: found("3811 green").map(name),
      excluded: found("main -street").map(name),
    }).toEqual({
      byName: "Main Street (on Table 1, 0 studs from the left and 32 studs from the back)",
      typing: ["Main Street (on Table 1, 0 studs from the left and 32 studs from the back)"],
      byTitle: ["Main Street (on Table 1, 0 studs from the left and 32 studs from the back)"],
      excluded: [],
    });
  });

  it("finds a group by the name its builder gave it or part of it, as a group with its piece count, after the placed models that name matches and with every other row where it was", () => {
    const placed = [copyOf("ldraw:3811@2", 1, 0, 0, "Green lane")];
    const groups: ReadonlyArray<NamedGroup> = [
      { id: 4, name: "Green yard", pieces: 3, key: { chunkKey: 0, slot: 7 } },
      { id: 6, name: "Anna's station module", pieces: 1, key: { chunkKey: 0, slot: 9 } },
    ];
    const found = (query: string) =>
      search(query, [], SERVER_OFF, NO_PARTS, placed, NO_SETS, groups).map(name);
    const groupRows = (query: string) => found(query).filter((row) => row.startsWith("group:"));
    const withoutGroups = search("green", [], SERVER_OFF, NO_PARTS, placed).map(name);

    expect({
      first: found("green").slice(0, 2),
      others: found("green").filter((row) => !row.startsWith("group:")),
      typing: groupRows("station mod"),
      excluded: groupRows("green -yard"),
      otherWords: groupRows("baseplate"),
      nothingTyped: groupRows(""),
    }).toEqual({
      first: [
        "Green lane (on Table 1, 0 studs from the left and 32 studs from the back)",
        "group:Green yard (3)",
      ],
      others: withoutGroups,
      typing: ["group:Anna's station module (1)"],
      excluded: [],
      otherWords: [],
      nothingTyped: [],
    });
  });

  it("lists every matching part once before any part's other colours", () => {
    const groups = search("baseplate").flatMap((result) =>
      result.kind === "item" ? [result.item.group] : [],
    );
    const firstRepeat = groups.findIndex((group, at) => groups.indexOf(group) < at);
    expect(new Set(groups.slice(0, firstRepeat)).size).toBe(new Set(groups).size);
  });

  it("searches the parts list for what the typed query is understood as, and still finds a placed model or group by the name exactly as typed", () => {
    const placed = [copyOf("ldraw:3867@2", 1, 0, 0, "Tre")];
    const groups: ReadonlyArray<NamedGroup> = [
      { id: 4, name: "Tre", pieces: 3, key: { chunkKey: 0, slot: 7 } },
    ];
    const sources = {
      ...NO_SETS,
      catalog,
      index,
      recent: [],
      remote: SERVER_OFF,
      library: { query: "tree", hits: [TREE], offered: [] },
      enabled: () => true,
      placed: (items: ReadonlySet<string>, named: (name: string) => boolean) =>
        placed.filter((copy) => copy.name !== null && named(copy.name)),
      groups: (named: (name: string) => boolean) => groups.filter((group) => named(group.name)),
      understood: () => LibraryQuery.parse("tree"),
      closest: () => [],
    };
    const results = searchPalette("tre", sources);

    expect(results.map(name)).toContain("part:3470");
    expect(results.filter((result) => result.kind === "placed").map(name)).toHaveLength(1);
    expect(results.map(name)).toContain("group:Tre (3)");
  });

  it("lists the closest matches last and marks them, once each, and only when few rows match every word", () => {
    const treeRow: CatalogRow = { kind: "part", key: "part:3470", quality: "exact", hit: TREE };
    const sources = {
      ...NO_SETS,
      catalog,
      index,
      recent: [],
      remote: SERVER_OFF,
      library: NO_PARTS,
      enabled: () => true,
      placed: () => [],
      groups: () => [],
      understood: (query: LibraryQuery) => query,
      closest: (_query: LibraryQuery, listed: ReadonlyArray<CatalogRow>) =>
        [treeRow].filter(({ key }) => !listed.some((row) => row.key === key)),
    };
    const listed = (query: string, library = NO_PARTS) =>
      searchPalette(query, { ...sources, library }).map(
        (result) => `${name(result)}${result.closest === true ? " (closest)" : ""}`,
      );
    const manyParts = Array.from({ length: 8 }, (_, nth) => ({
      ...TREE,
      part: { ...TREE.part, id: `tree-${nth}` },
    }));

    expect(listed("lovely tree")).toEqual(["part:3470 (closest)"]);
    expect(listed("crossroads").at(-1)).toBe("part:3470 (closest)");
    expect(listed("tree", { query: "tree", hits: [TREE], offered: [] })).not.toContain(
      "part:3470 (closest)",
    );
    expect(listed("tree", { query: "tree", hits: manyParts, offered: [] })).not.toContain(
      "part:3470 (closest)",
    );

    const [green] = itemsNotListedAsParts(
      index,
      index.search(LibraryQuery.parse("4186"), "all"),
      [],
    );
    if (green === undefined) throw new Error("the catalog has no part 4186");
    const fromServer = searchPalette("lovely baseplate", {
      ...sources,
      remote: served("lovely baseplate", ["ldraw:4186@2"]),
      closest: () => [{ kind: "item", key: "item:ldraw:4186", ...green }, treeRow],
    });

    expect(fromServer.map((result) => [name(result), result.closest === true])).toEqual([
      ["ldraw:4186@2", false],
      ["part:3470", true],
    ]);
  });
});
