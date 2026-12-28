import { STUD_LDU } from "@brr/math";
import type { ItemSize } from "../edit/size-labels.ts";
import { expect, it } from "vitest";
import { LibraryQuery } from "./library-query.ts";
import type { CatalogItemView } from "./placeable-catalog.ts";
import { PaletteIndex, itemInColor } from "./palette-index.ts";
import { understoodQuery } from "./understood-query.ts";

function studField(wide: number, deep: number): ItemSize {
  return { kind: "field", studs: [wide, deep], reachLdu: [wide * STUD_LDU, deep * STUD_LDU] };
}

const GREEN = { code: 2, name: "Green", rgb: "#237841" };
const DARK_GREEN = { code: 288, name: "Dark_Green", rgb: "#184632" };
const TAN = { code: 19, name: "Tan", rgb: "#E4CD9E" };
const LIGHT_GREY = { code: 151, name: "Very_Light_Bluish_Grey", rgb: "#E6E3E0" };
const DARK_GREY = { code: 72, name: "Dark_Bluish_Grey", rgb: "#6C6E68" };

function plate(
  id: string,
  title: string,
  kind: "baseplate" | "road-plate",
  studs: number,
  colors: ReadonlyArray<CatalogItemView["color"] & object>,
  produced: {
    readonly rebrickable?: string;
    readonly elements?: Record<number, string[]>;
    readonly display?: number;
  } = {},
): ReadonlyArray<CatalogItemView> {
  return colors.map((color) => ({
    id: `ldraw:${id}@${color.code}`,
    label: `${id} ${title}, ${color.name}`,
    group: `ldraw:${id}`,
    shortLabel: `${id} ${studs}×${studs}`,
    groupLabel: `${id} ${title}`,
    color,
    kind,
    parts: 1,
    studsWide: studs,
    studsDeep: studs,
    size: studField(studs, studs),
    thumbnail: null,
    aliases: produced.rebrickable ? [produced.rebrickable] : [],
    elements: produced.elements?.[color.code] ?? [],
    displayColor: produced.display === color.code,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  }));
}

const catalog: ReadonlyArray<CatalogItemView> = [
  ...plate("4186", "Baseplate 48 x 48", "baseplate", 48, [GREEN, TAN, LIGHT_GREY]),
  ...plate("3811", "Baseplate 32 x 32", "baseplate", 32, [GREEN, DARK_GREEN, TAN, DARK_GREY], {
    elements: { [GREEN.code]: ["381128", "4219692"], [TAN.code]: ["4106730"] },
    display: DARK_GREY.code,
  }),
  ...plate("3867", "Baseplate 16 x 16", "baseplate", 16, [GREEN, DARK_GREY]),
  ...plate("44336p03", "Baseplate 32 x 32 Road 6-Stud Runway", "road-plate", 32, [DARK_GREY], {
    rebrickable: "44336pr0003",
  }),
  ...plate("2358p02", "Baseplate 48 x 48 Road Crossroads", "road-plate", 48, [DARK_GREY], {
    rebrickable: "2358pr0002",
  }),
  {
    id: "omr:7938-1",
    label: "7938-1 Passenger Train",
    group: "omr:7938-1",
    shortLabel: "7938-1 Passenger Train",
    groupLabel: "7938-1 Passenger Train",
    color: null,
    kind: "model",
    parts: 663,
    studsWide: 8,
    studsDeep: 90,
    size: studField(8, 90),
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  },
  {
    id: "track:ldraw:74746",
    label: "Track: 9V straights and R40 curves",
    group: "track:ldraw:74746",
    shortLabel: "Track",
    groupLabel: "Track: 9V straights and R40 curves",
    color: null,
    kind: "track",
    parts: 2,
    studsWide: 16,
    studsDeep: 8,
    size: studField(16, 8),
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: false,
    toggleable: true,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  },
];

const trackSiding: CatalogItemView = {
  id: "generated:station-track-siding",
  label: "Station Track Siding",
  group: "generated:station-track-siding",
  shortLabel: "Station Track Siding",
  groupLabel: "Station Track Siding",
  color: null,
  kind: "model",
  parts: 30,
  studsWide: 32,
  studsDeep: 32,
  size: studField(32, 32),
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

const index = new PaletteIndex(catalog, [
  { entryKey: "track:ldraw:74746", terms: ["2865", "Train Track 9V Straight", "2867"] },
]);

function keys(query: string, filter: Parameters<PaletteIndex["search"]>[1] = "all") {
  return index.search(LibraryQuery.parse(query), filter).map((hit) => hit.entry.key);
}

function nearestWord(typed: string) {
  return index.vocabulary().near(typed)[0]?.word;
}

function colorsOf(query: string, key: string) {
  return index
    .search(LibraryQuery.parse(query), "all")
    .find((hit) => hit.entry.key === key)
    ?.items.map((item) => item.color?.name);
}

it("ranks an exact part number above parts that only contain it", () => {
  expect(keys("3811")[0]).toBe("ldraw:3811");
  expect(keys("44336")).toEqual(["ldraw:44336p03"]);
  expect(keys("2865")).toEqual(["track:ldraw:74746"]);
});

it("ranks a printed variant of a number above a longer number that only starts with it", () => {
  const bricks = new PaletteIndex([
    ...plate("3001", "Brick 2 x 4", "baseplate", 2, [GREEN]),
    ...plate("30010", "Panel 1 x 2 x 1 with Square Corners", "baseplate", 1, [GREEN]),
    ...plate("3001p01", "Brick 2 x 4 with Pattern", "baseplate", 2, [GREEN]),
  ]);
  expect(bricks.search(LibraryQuery.parse("3001"), "all").map((hit) => hit.entry.key)).toEqual([
    "ldraw:3001",
    "ldraw:3001p01",
    "ldraw:30010",
  ]);
});

it("finds a part by its Rebrickable number and a colour by its LEGO element id, codes exactly", () => {
  expect(keys("44336pr0003")).toEqual(["ldraw:44336p03"]);
  expect(keys("44336pr0004")).toEqual([]);
  expect(keys("2358pr")).toEqual(["ldraw:2358p02"]);
  expect(colorsOf("4219692", "ldraw:3811")).toEqual(["Green"]);
  expect(colorsOf("41067", "ldraw:3811")).toEqual(["Tan"]);
  expect(keys("4219693")).toEqual([]);
  expect(keys("3812")).toEqual([]);
});

it("matches a size however it is written, in either order", () => {
  const sixteen = ["ldraw:3867"];
  expect(keys("16x16")).toEqual(sixteen);
  expect(keys("16×16")).toEqual(sixteen);
  expect(keys("16 x 16")).toEqual(sixteen);
  expect(keys("8x90")).toEqual(["omr:7938-1"]);
  expect(keys("90x8")).toEqual(["omr:7938-1"]);
});

it("narrows a part to the colours a colour word names, and drops parts without one", () => {
  expect(colorsOf("green 32x32", "ldraw:3811")).toEqual(["Green", "Dark_Green"]);
  expect(colorsOf("dark green", "ldraw:3811")).toEqual(["Dark_Green"]);
  expect(colorsOf("gray", "ldraw:4186")).toEqual(["Very_Light_Bluish_Grey"]);
  expect(keys("tan baseplate")).toEqual(["ldraw:4186", "ldraw:3811"]);
  expect(keys("dark green road")).toEqual([]);
});

it("reads the initials of a colour of three or more words as that colour", () => {
  expect(colorsOf("dbg baseplate 32x32", "ldraw:3811")).toEqual(["Dark_Bluish_Grey"]);
  expect(keys("dbg baseplate -road")).toEqual(["ldraw:3811", "ldraw:3867"]);
  expect(keys("vlbg baseplate")).toEqual(["ldraw:4186"]);
});

it("keeps every colour when the words describe the part, not a colour", () => {
  expect(colorsOf("baseplate 32", "ldraw:3811")).toHaveLength(4);
});

it("finds a word with letters left out but ranks exact words first", () => {
  expect(keys("crosroads")).toEqual(["ldraw:2358p02"]);
  expect(keys("basplate 16")).toEqual(["ldraw:3867"]);
  expect(keys("runwy")).toEqual(["ldraw:44336p03"]);
  expect(keys("passenger")[0]).toBe("omr:7938-1");
});

it("leaves out words that only contain a known search word, and keeps approximate matches for a misspelt word", () => {
  const street = shelved("import:street", "My market street", null);
  const tree = shelved("import:tree", "My oak tree", null);
  const house = shelved("import:house", "My house", null);
  const firehouse = shelved("import:firehouse", "My firehouse", null);
  const racetrack = plate(
    "425p01",
    "Baseplate 32 x 32 Road 9-Stud Layby with Racetrack Pattern",
    "road-plate",
    32,
    [TAN],
  );
  const filed = new PaletteIndex([...racetrack, ...catalog, street, tree, house, firehouse]);
  const wider = new PaletteIndex([
    shelved("import:fire", "Fire truck", null),
    shelved("import:race", "Race car", null),
  ]);
  const found = (query: string) =>
    filed
      .search(understoodQuery(LibraryQuery.parse(query), [filed, wider]), "all")
      .map((hit) => hit.entry.key);

  expect(found("tree")).toEqual(["import:tree"]);
  expect(found("house")).toEqual(["import:house", "import:firehouse"]);
  expect(found("track")).toEqual(["track:ldraw:74746", "ldraw:425p01"]);
  expect(found("crosroads")).toEqual(["ldraw:2358p02"]);
  expect(found("gren 3811")).toEqual(["ldraw:3811"]);
  expect(found("gren")).toContain("ldraw:4186");
});

it("finds a colour with a letter left out, but never reads one real colour word as another", () => {
  expect(colorsOf("gren 3811", "ldraw:3811")?.[0]).toBe("Green");
  for (const key of ["ldraw:4186", "ldraw:3811", "ldraw:3867"]) {
    expect(colorsOf("baseplate gren", key)?.[0]).toBe("Green");
  }
  expect(colorsOf("green", "ldraw:3867")).toEqual(["Green"]);
});

it("knows the words of its rows' names, kinds and colours, to correct a misspelt one", () => {
  expect(nearestWord("crosraods")).toBe("crossroads");
  expect(nearestWord("grownd")).toBe("ground");
  expect(nearestWord("graen")).toBe("green");
});

it("counts a row made in two colours typed for either colour, never for both at once", () => {
  const [baseplate, tan, green] = [1, 2, 4];
  const held = index.coverage([
    { word: "3811", whole: true },
    { word: "tan", whole: true },
    { word: "green", whole: true },
  ]);

  expect(held.get(baseplate + tan)).toBe(1);
  expect(held.get(baseplate + green)).toBe(1);
  expect(held.has(baseplate + tan + green)).toBe(false);
});

it("matches the words for a kind of part as typed or abbreviated, never with a letter wrong", () => {
  expect(keys("ground")).toEqual(["ldraw:4186", "ldraw:3811", "ldraw:3867"]);
  expect(keys("grou")).toEqual(["ldraw:4186", "ldraw:3811", "ldraw:3867"]);
  expect(keys("plan")).toEqual([]);
});

it("reads quoted phrases, minus to exclude, and # for numbers only", () => {
  expect(keys('"road crossroads"')).toEqual(["ldraw:2358p02"]);
  expect(keys('"crossroads road"')).toEqual([]);
  expect(keys("baseplate -road")).toEqual(["ldraw:4186", "ldraw:3811", "ldraw:3867"]);
  expect(colorsOf("32x32 -dark", "ldraw:3811")).toEqual(["Tan", "Green"]);
  expect(keys('green -"dark green"')).toContain("ldraw:3811");
  expect(colorsOf('green -"dark green"', "ldraw:3811")).toEqual(["Green"]);
  expect(keys("#7938")).toEqual(["omr:7938-1"]);
  expect(keys("#32")).toEqual([]);
  expect(keys("32x32 -#3811")).toEqual(["ldraw:44336p03"]);
});

function shelved(
  id: string,
  label: string,
  shelf: CatalogItemView["shelf"],
  theme?: ReadonlyArray<string>,
): CatalogItemView {
  return {
    ...trackSiding,
    id,
    group: id,
    label,
    shortLabel: label,
    groupLabel: label,
    shelf,
    ...(theme === undefined ? {} : { theme }),
  };
}

it("finds a model by the shelf it is filed on and by its set's theme, and puts shelf matches ahead of items whose title only names the word", () => {
  const trains = { id: "trains", label: "Trains" };
  const stations = { id: "stations", label: "Stations" };
  const modular = { id: 'theme:["Modular Buildings"]', label: "Modular Buildings" };
  const yours = { id: "yours", label: "Your models" };
  const filed = new PaletteIndex([
    shelved("omr:2150-1", "2150-1 Train Station (1996)", stations, ["Train", "9V"]),
    shelved("omr:7936-1", "7936-1 Level Crossing (2010)", stations, ["City", "Trains"]),
    shelved("omr:10014-1", "10014-1 Caboose (2001)", trains, ["Train", "9V"]),
    shelved("omr:4555-1", "4555-1 Cargo Station (1995)", trains, ["Train", "9V"]),
    shelved("omr:10264-1", "10264-1 Corner Garage (2019)", modular, ["Modular Buildings"]),
    shelved("import:0123", "my-corner-shop", yours, ["Modular Buildings"]),
    shelved("import:4567", "club-diorama.ldr", yours),
    shelved("track:ldraw:74747", "74747 Train Track 9V Curved", null),
  ]);
  const found = (query: string) =>
    filed
      .search(LibraryQuery.parse(query), "all")
      .map((hit) => `${hit.entry.key} ${hit.quality === "filed" ? "filed" : "named"}`);

  expect(found("train")).toEqual([
    "omr:10014-1 filed",
    "omr:2150-1 named",
    "omr:7936-1 named",
    "omr:4555-1 named",
    "track:ldraw:74747 named",
  ]);
  expect(found("trains")).toEqual(found("train"));
  expect(found("modular")).toEqual(["omr:10264-1 filed", "import:0123 named"]);
  expect(found('"modular buildings"')).toEqual(["omr:10264-1 filed", "import:0123 named"]);
  expect(found("station")).toEqual(["omr:2150-1 filed", "omr:4555-1 filed", "omr:7936-1 filed"]);
  expect(found("city")).toEqual(["omr:7936-1 named"]);
  expect(found("your")).toEqual(["import:0123 filed", "import:4567 filed"]);
  expect(found("station -train")).toEqual([]);
});

it("ranks a model by what its own name calls it, whichever shelf it is filed on", () => {
  const trains = { id: "trains", label: "Trains" };
  const stations = { id: "stations", label: "Stations" };
  const yours = { id: "yours", label: "Your models" };
  const filed = new PaletteIndex([
    shelved("import:crossing", "My level crossing", stations),
    shelved("import:cargo", "My cargo station (1995)", trains),
    shelved("import:engine", "My steam locomotive", trains),
    shelved("import:wagon", "My freight wagons", yours),
  ]);
  const found = (query: string) =>
    filed.search(LibraryQuery.parse(query), "all").map((hit) => hit.entry.key);

  expect(found("station")).toEqual(["import:cargo", "import:crossing"]);
  expect(found("train")[0]).toBe("import:engine");
  expect(found("train")).toContain("import:wagon");
  expect(found("locomotive")).toEqual(["import:engine"]);
});

it("keeps models ahead when a search names their kind or a broader shelf", () => {
  const trains = { id: "trains", label: "Trains" };
  const stations = { id: "stations", label: "Stations" };
  const city = { id: "theme:City", label: "City" };
  const filed = new PaletteIndex([
    shelved("import:cargo", "Cargo station", trains),
    shelved("import:crossing", "10128-1 Train level crossing", stations),
    shelved("import:station", "2150-1 Train station", stations),
    shelved("import:freight", "Freight train set", trains),
    shelved("import:chief", "Santa Fe Super Chief", trains),
    shelved("import:police", "Police station", city),
    shelved("import:other", "Other", { id: "other", label: "Other sets" }),
  ]);
  const found = (query: string) =>
    filed.search(LibraryQuery.parse(query), "all").map((hit) => hit.entry.key);

  expect(found("train station")).toEqual(["import:station", "import:cargo", "import:crossing"]);
  expect(found("train").slice(0, 2)).toEqual(["import:freight", "import:chief"]);
  expect(filed.search(LibraryQuery.parse("city"), "all")[0]).toMatchObject({
    entry: { key: "import:police" },
    quality: "filed",
  });
});

it("finds a baseplate typed as two words as exactly as the one word", () => {
  const [first] = index.search(LibraryQuery.parse("base plate"), "all");

  expect(first).toMatchObject({ entry: { key: "ldraw:4186" }, quality: "named" });
});

it("finds a switch by the names railway builders use for it, and lists track before a road that names the same word", () => {
  const railway = new PaletteIndex([
    ...plate("44342p02", "Baseplate 32 x 32 Road 6-Stud Curve", "road-plate", 32, [DARK_GREY]),
    trackPiece("75541", "Train Track 9V Switch Right"),
    trackPiece("74747", "Train Track 9V Curved"),
  ]);
  const found = (query: string) =>
    railway.search(LibraryQuery.parse(query), "all").map((hit) => [hit.entry.key, hit.quality]);
  const switches = [["track-piece:ldraw:75541", "named"]];

  expect(found("turnout")).toEqual(switches);
  expect(found("points")).toEqual(switches);
  expect(found('"switch right"')).toEqual(switches);
  expect(found("curve")).toEqual([
    ["track-piece:ldraw:74747", "named"],
    ["ldraw:44342p02", "named"],
  ]);
});

it("searches only the chosen category", () => {
  expect(keys("32", "road")).toEqual(["ldraw:44336p03"]);
  expect(keys("straight", "baseplates")).toEqual([]);
  expect(keys("", "sets")).toEqual(["omr:7938-1"]);
});

it("offers each colour the parts come in once, with how many parts, colours before greys", () => {
  const choices = index.colorChoices("baseplates");
  expect(choices.map(({ color, parts }) => [color.name, parts])).toEqual([
    ["Tan", 2],
    ["Green", 3],
    ["Dark_Green", 1],
    ["Very_Light_Bluish_Grey", 1],
    ["Dark_Bluish_Grey", 2],
  ]);
  const [sixteen] = index.entries("baseplates").filter((entry) => entry.key === "ldraw:3867");
  expect(sixteen && itemInColor(sixteen, TAN.code)).toBeUndefined();
  expect(sixteen && itemInColor(sixteen, GREEN.code)?.id).toBe("ldraw:3867@2");
});

it("defaults a part to the current colour, else its display colour, else its section's commonest", () => {
  const items = (key: string) =>
    index.entries("all").find((entry) => entry.key === key)?.items ?? [];
  const pick = (key: string, current: number | null) => index.defaultItem(items(key), current)?.id;
  expect(items("ldraw:4186")[0]?.color?.name).toBe("Tan");
  expect(pick("ldraw:4186", null)).toBe("ldraw:4186@2");
  expect(pick("ldraw:3811", null)).toBe("ldraw:3811@72");
  expect(pick("ldraw:3811", TAN.code)).toBe("ldraw:3811@19");
  expect(pick("ldraw:3867", TAN.code)).toBe("ldraw:3867@2");
  const [searched] = index.search(LibraryQuery.parse("4186"), "all");
  expect(searched && index.defaultItem(searched.items, null)?.id).toBe("ldraw:4186@2");
});

function trackPiece(number: string, title: string): CatalogItemView {
  return {
    id: `track-piece:ldraw:${number}`,
    label: `${number} ${title}`,
    group: "track-pieces",
    shortLabel: "Track",
    groupLabel: "Track pieces",
    color: null,
    kind: "track",
    parts: 1,
    studsWide: 16,
    studsDeep: 8,
    size: studField(16, 8),
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: false,
    toggleable: true,
    listedUnder: "track:ldraw:74746",
    customParts: 0,
    shelf: null,
  };
}

it("keeps colourless parts that share a group as separate parts", () => {
  const pieces = new PaletteIndex([
    trackPiece("74746", "Train Track 9V Straight"),
    trackPiece("75541-f1", "Train Track 9V Switch Right Straight"),
  ]);
  const found = (query: string) =>
    pieces.search(LibraryQuery.parse(query), "all").map((hit) => hit.items.map((item) => item.id));
  expect(found("75541")).toEqual([["track-piece:ldraw:75541-f1"]]);
  expect(found("straight")).toEqual([["track-piece:ldraw:74746"], ["track-piece:ldraw:75541-f1"]]);
});

it("ranks a part named by the word above parts that only mention it", () => {
  const withSiding = new PaletteIndex([trackSiding, ...catalog]);
  expect(withSiding.search(LibraryQuery.parse("track"), "all").map((hit) => hit.entry.key)).toEqual(
    ["track:ldraw:74746", "generated:station-track-siding"],
  );
});

it("finds a part by the size with a height in its title, whole, turned or by the footprint alone, and doesn't read that size as a part number", () => {
  const pieces = new PaletteIndex([
    trackPiece("88393", "Brick 1 x 2 x 5 with Groove"),
    trackPiece("4865b", "Panel 1 x 2 x 1 with Rounded Corners"),
  ]);
  const found = (query: string) =>
    pieces
      .search(LibraryQuery.parse(query), "all")
      .map((hit) => [hit.entry.title.split(" ")[0], hit.quality]);
  expect(found("1x2x5")).toEqual([["88393", "named"]]);
  expect(found("1 x 2 x 5")).toEqual([["88393", "named"]]);
  expect(found("2x1x5")).toEqual([["88393", "named"]]);
  expect(found("brick 1x2")).toEqual([["88393", "named"]]);
  expect(found("1x2")).toEqual([
    ["88393", "named"],
    ["4865b", "named"],
  ]);
  expect(found("#1x2x5")).toEqual([]);
});

it("finds a hyphenated word of a title typed as one word, as it is spelt, or as two words", () => {
  const pieces = new PaletteIndex([trackPiece("6072", "Train Cross-Over")]);
  const found = (query: string) =>
    pieces.search(LibraryQuery.parse(query), "all").map((hit) => hit.quality);
  expect(found("crossover")).toEqual(["named"]);
  expect(found("cross-over")).toEqual(["named"]);
  expect(found("cross over")).toEqual(["named"]);
});

it("finds a builder's own model by the title its file gives it, as well as by its file name", () => {
  const mine: CatalogItemView = {
    ...trackSiding,
    id: "import:hill",
    group: "import:hill",
    label: "dana-07.ldr",
    groupLabel: "dana-07.ldr",
    shortLabel: "dana-07.ldr",
    title: "Hill with a footbridge",
  };
  const found = (query: string) =>
    new PaletteIndex([...catalog, mine])
      .search(LibraryQuery.parse(query), "all")
      .map((hit) => [hit.entry.key, hit.quality]);
  expect(found("footbridge")).toEqual([["import:hill", "named"]]);
  expect(found("dana-07")).toEqual([["import:hill", expect.any(String)]]);
});

const IMPORTED: CatalogItemView = {
  id: "import:abc",
  label: "Bakery 32x32",
  group: "import:abc",
  shortLabel: "Bakery",
  groupLabel: "Bakery 32x32",
  color: null,
  kind: "model",
  parts: 40,
  studsWide: 32,
  studsDeep: 32,
  size: studField(32, 32),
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

const TRACK_WORDS = [{ entryKey: "track:ldraw:74746", terms: ["12v rail"] }];

it.each([
  { change: "a model arrives", items: [...catalog, IMPORTED], terms: TRACK_WORDS },
  { change: "a model arrives first", items: [IMPORTED, ...catalog], terms: TRACK_WORDS },
  { change: "an entry goes", items: catalog.slice(3), terms: TRACK_WORDS },
  { change: "a color goes", items: catalog.slice(1), terms: TRACK_WORDS },
  {
    change: "an entry's extra words change",
    items: catalog,
    terms: [{ entryKey: "track:ldraw:74746", terms: ["monorail"] }],
  },
  { change: "an entry loses its extra words", items: catalog, terms: [] },
  {
    change: "an item is replaced under its own id",
    items: catalog.map((item) =>
      item.id === "omr:7938-1"
        ? { ...item, label: "7938-1 Night Express", groupLabel: "7938-1 Night Express" }
        : item,
    ),
    terms: TRACK_WORDS,
  },
])("builds the same index from the one before it when $change", ({ items, terms }) => {
  const before = new PaletteIndex(catalog, TRACK_WORDS);
  const built = new PaletteIndex(items, terms, before);
  const fresh = new PaletteIndex(items, terms);
  expect(built).toEqual(fresh);
  for (const query of ["bakery", "12v", "monorail", "night", "passenger", "tan", "32x32"]) {
    expect(built.search(LibraryQuery.parse(query), "all")).toEqual(
      fresh.search(LibraryQuery.parse(query), "all"),
    );
  }
});

it("doesn't read the words of an unchanged entry again when a model arrives", () => {
  let reads = 0;
  const counted = catalog.map((item) =>
    Object.defineProperty({ ...item }, "aliases", {
      enumerable: true,
      get: () => {
        reads += 1;
        return item.aliases;
      },
    }),
  );
  const before = new PaletteIndex(counted);
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  const after = new PaletteIndex([...counted, IMPORTED], [], before);
  expect(reads).toBe(0);
  expect(after.search(LibraryQuery.parse("bakery"), "all")).toHaveLength(1);
});
