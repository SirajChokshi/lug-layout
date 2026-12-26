import { LIBRARY_PARTS_FORMAT, type BundleColor } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { LibraryPartIndex } from "./library-part-index.ts";
import { LibraryQuery } from "./library-query.ts";

interface Part {
  readonly id: string;
  readonly title: string;
  readonly otherWords?: string;
  readonly category: string;
  readonly keywords?: ReadonlyArray<string>;
  readonly rebrickable?: string;
  readonly group?: string;
  readonly uses?: number;
  readonly colors: ReadonlyArray<number>;
}

const COLORS: ReadonlyArray<BundleColor> = [
  { code: 1, name: "Blue", rgb: "#1E5AA8", alpha: 255 },
  { code: 2, name: "Green", rgb: "#00852B", alpha: 255 },
  { code: 4, name: "Red", rgb: "#B40000", alpha: 255 },
  { code: 10, name: "Bright_Green", rgb: "#4B9F4A", alpha: 255 },
  { code: 15, name: "White", rgb: "#F4F4F4", alpha: 255 },
  { code: 71, name: "Light_Bluish_Grey", rgb: "#A0A5A9", alpha: 255 },
];

const PARTS: ReadonlyArray<Part> = [
  { id: "2456", title: "Brick  2 x  6", category: "Brick", colors: [4, 15] },
  { id: "3001", title: "Brick  2 x  4", category: "Brick", colors: [4, 15, 1, 71] },
  {
    id: "3001p11",
    title: "Brick  2 x  4 with Black Stripes Pattern",
    category: "Brick",
    colors: [15],
  },
  { id: "3010", title: "Brick  1 x  4", category: "Brick", colors: [4] },
  {
    id: "3020",
    title: "Plate  2 x  4",
    category: "Plate",
    keywords: ["Bricklink 3020b"],
    colors: [4, 71],
  },
  {
    id: "3471",
    title: "Plant Tree Pyramidal 4 x 4 x 6.667 Type 1",
    category: "Plant",
    keywords: ["pine", "Christmas"],
    colors: [2],
  },
  { id: "3633", title: "Fence Lattice  1 x  4 x  1", category: "Fence", colors: [15, 4] },
  {
    id: "44343",
    title: "Baseplate 16 x 16 Road Street Pattern",
    category: "Baseplate",
    colors: [71],
  },
  { id: "4073", title: "Plate  1 x  1 Round", category: "Plate", rebrickable: "6141", colors: [4] },
  { id: "69858", title: "Flame 4L", category: "Plant", keywords: ["tree", "bush"], colors: [4] },
  { id: "3004", title: "Brick  1 x  2", category: "Brick", colors: [4, 15] },
  { id: "3004prc", title: "Brick  1 x  2 with Red Cross Pattern", category: "Brick", colors: [15] },
  {
    id: "4066bp2i",
    title: "Duplo Brick  1 x  2 x  2 with Pineapples Pattern",
    category: "Duplo",
    colors: [15],
  },
];

const SET_PARTS: ReadonlyArray<Part> = [
  {
    id: "10128p01",
    title: "Bigfig Hulk Body with Dark Purple Trousers, Black Hair and Angry Face Pattern",
    category: "Bigfig",
    keywords: ["BrickLink 10121c02pb02", "Rebrickable 10128pr0002", "set 76018"],
    colors: [2],
  },
  {
    id: "3297p15",
    title: "Slope Brick 33 3 x 4 with Train Railyard Switching Pattern",
    category: "Slope",
    keywords: ["BrickLink 3297px22", "Rebrickable 3297pr0001", "Set 10128"],
    colors: [15],
  },
  {
    id: "30010",
    title: "Panel  1 x  2 x  1 with Square Corners",
    category: "Panel",
    colors: [15],
  },
];

const GROUPED: ReadonlyArray<Part> = [
  {
    id: "3471",
    title: "Plant Tree Pyramidal 4 x 4 x 6.667 Type 1",
    category: "Plant",
    group: "Plants & Trees",
    uses: 40,
    colors: [2],
  },
  {
    id: "3470",
    title: "Plant Tree Oval 4 x 4 x 6",
    category: "Plant",
    group: "Plants & Trees",
    uses: 900,
    colors: [2],
  },
  {
    id: "3741",
    title: "Plant Flower Stem",
    category: "Plant",
    group: "Plants & Trees",
    uses: 900,
    colors: [2],
  },
  {
    id: "3626c",
    title: "Minifig Head",
    category: "Minifig",
    group: "Minifig Heads",
    uses: 5000,
    colors: [15],
  },
  {
    id: "3001",
    title: "Brick  2 x  4",
    category: "Brick",
    group: "Bricks",
    uses: 9000,
    colors: [4],
  },
  { id: "3010", title: "Brick  1 x  4", category: "Brick", group: "Bricks", uses: 80, colors: [4] },
  {
    id: "3004",
    title: "Brick  1 x  2",
    category: "Brick",
    group: "Bricks",
    uses: 7000,
    colors: [4],
  },
  {
    id: "4066bp2i",
    title: "Duplo Brick  1 x  2 x  2 with Pineapples Pattern",
    category: "Duplo",
    colors: [15],
  },
];

function index(
  parts: ReadonlyArray<Part> = PARTS,
  unplaceable: ReadonlyArray<string> = [],
): LibraryPartIndex {
  const categories = [...new Set(parts.map((part) => part.category))].toSorted();
  const groups = [...new Set(parts.flatMap((part) => part.group ?? []))].toSorted();
  return new LibraryPartIndex({
    colors: COLORS,
    file: {
      format: LIBRARY_PARTS_FORMAT,
      sources: {},
      categories,
      groups,
      unplaceable: [...unplaceable],
      parts: {
        id: parts.map((part) => part.id),
        title: parts.map((part) => part.title),
        otherWords: parts.map((part) => part.otherWords ?? ""),
        category: parts.map((part) => categories.indexOf(part.category)),
        keywords: parts.map((part) => [...(part.keywords ?? [])]),
        rebrickable: parts.map((part) => part.rebrickable ?? part.id),
        group: parts.map((part) => (part.group === undefined ? null : groups.indexOf(part.group))),
        colorCount: parts.map((part) => part.colors.length),
        colors: parts.flatMap((part) => part.colors),
        uses: parts.map((part) => part.uses ?? 0),
        inventoryCount: parts.map((part) => part.colors.length),
      },
    },
  });
}

const NOTHING: ReadonlySet<string> = new Set();

function ids(
  query: string,
  excluded = NOTHING,
  parts: ReadonlyArray<Part> = PARTS,
): ReadonlyArray<string> {
  return index(parts)
    .search(LibraryQuery.parse(query), 10, excluded)
    .hits.map((hit) => hit.part.id);
}

function matches(
  query: string,
  parts: ReadonlyArray<Part>,
): ReadonlyArray<readonly [string, string, ReadonlyArray<number>]> {
  return index(parts)
    .search(LibraryQuery.parse(query), 10, NOTHING)
    .hits.map((hit) => [hit.part.id, hit.quality, hit.colors.map((color) => color.code)]);
}

function colorsOf(query: string): ReadonlyArray<number> {
  return index()
    .search(LibraryQuery.parse(query), 1, NOTHING)
    .hits.flatMap((hit) => hit.colors.map((color) => color.code));
}

describe("library part search", () => {
  it("keeps every placeable match within a limit smaller than the matches when unplaceable parts outnumber and outscore them, and counts every match", () => {
    const parts: ReadonlyArray<Part> = [
      { id: "1", title: "Door", category: "Door", colors: [4] },
      { id: "2", title: "Door", category: "Door", colors: [4] },
      { id: "3", title: "Door", category: "Door", colors: [4] },
      { id: "4", title: "Door Frame 1 x 4 x 6", category: "Door", colors: [4] },
      { id: "5", title: "Door Frame 1 x 2 x 2", category: "Door", colors: [4] },
    ];
    const limit = 3;
    const { hits, total } = index(parts, ["1", "2", "3"]).search(
      LibraryQuery.parse("door"),
      limit,
      NOTHING,
    );

    expect(hits.length).toBeLessThanOrEqual(limit);
    expect(hits.filter((hit) => hit.part.unplaceable !== true).map((hit) => hit.part.id)).toEqual([
      "4",
      "5",
    ]);
    expect(total).toBe(parts.length);
  });

  it.each([
    ["brick 2 x 4", ["3001", "3001p11"]],
    ["2x4 brick", ["3001", "3001p11"]],
    ["brick 4 x 2", ["3001", "3001p11"]],
    ["brick 4 x", ["3001", "3010", "3001p11"]],
    ["fen", ["3633"]],
  ])(
    "needs every word of %j to start a word of the part, and ranks shorter titles first",
    (query, expected) => {
      expect(ids(query)).toEqual(expected);
    },
  );

  it("finds a part by a size with its height, typed joined, spaced or with the footprint turned, and still by the footprint alone", () => {
    expect(ids("fence 1x4x1")).toEqual(["3633"]);
    expect(ids("fence 1 x 4 x 1")).toEqual(["3633"]);
    expect(ids("fence 4x1x1")).toEqual(["3633"]);
    expect(ids("fence 1x4x")).toEqual(["3633"]);
    expect(ids("fence 1x4")).toEqual(["3633"]);
    expect(ids("fence 4x1")).toEqual(["3633"]);
    expect(ids("fence 1x4x2")).toEqual([]);
    expect(ids("fence 1x1x4")).toEqual([]);
    expect(ids("tree 4x4")).toEqual(["3471"]);
    expect(ids("tree 4x4x6.667")).toEqual(["3471"]);
    expect(ids("tree 4 x 4 x 6.667")).toEqual(["3471"]);
    expect(ids("tree 6.667")).toEqual(["3471"]);
  });

  it("finds a hyphenated word of a title typed as one word, as it is spelt, or as two words", () => {
    const clip: Part = {
      id: "2555",
      title: "Tile  1 x  1 with Clip-On Base",
      category: "Tile",
      colors: [15],
    };
    expect(matches("clipon", [clip])).toEqual([["2555", "named", [15]]]);
    expect(matches("clip-on", [clip])).toEqual([["2555", "named", [15]]]);
    expect(matches("clip on", [clip])).toEqual([["2555", "named", [15]]]);
  });

  it("matches part numbers, Rebrickable and BrickLink numbers and keywords, exactly or as a prefix", () => {
    expect(ids("3001")).toEqual(["3001", "3001p11"]);
    expect(ids("6141")).toEqual(["4073"]);
    expect(ids("3020b")).toEqual(["3020"]);
    expect(ids("christmas")).toEqual(["3471"]);
  });

  it("ranks an exact number in any field above a number that only starts with it, and a longer number with more digits last", () => {
    const parts = [...PARTS, ...SET_PARTS];
    expect(ids("10128", NOTHING, parts)).toEqual(["3297p15", "10128p01"]);
    expect(ids("3001", NOTHING, parts)).toEqual(["3001", "3001p11", "30010"]);
  });

  it("matches the start of words only, so a word inside another word finds nothing", () => {
    expect(ids("tree")).toEqual(["3471", "69858"]);
    expect(ids("ree")).toEqual([]);
  });

  it("ranks a word of the part's own title above the same word in its category or keywords, and an exact keyword above a title word it only starts", () => {
    expect(ids("tree")[0]).toBe("3471");
    expect(ids("pine")).toEqual(["3471", "4066bp2i"]);
  });

  it("ranks a part made in the named colour above a part whose title only mentions it", () => {
    expect(ids("red brick 1 x 2")).toEqual(["3004", "3004prc"]);
  });

  it("narrows the colours offered to the colour a word names, and drops parts never made in it", () => {
    expect(colorsOf("red brick 2 x 4")).toEqual([4]);
    expect(colorsOf("brick 2 x 4 gray")).toEqual([71]);
    expect(ids("green brick")).toEqual([]);
  });

  it("gives a word that only starts a part's title the same match and rank whether or not it also starts one of the part's colour names, and a whole colour word still narrows to its colour", () => {
    const brightBrick: Part = { id: "3002", title: "Brick 2 x 3", category: "Brick", colors: [10] };
    const redBrick: Part = { id: "3001", title: "Brick 2 x 4", category: "Brick", colors: [4] };

    expect(
      matches("bri", [
        { ...brightBrick, uses: 100 },
        { ...redBrick, uses: 200 },
      ]),
    ).toEqual([
      ["3001", "named-prefix", [4]],
      ["3002", "named-prefix", [10]],
    ]);
    expect(
      matches("bri", [
        { ...brightBrick, uses: 200 },
        { ...redBrick, uses: 100 },
      ]),
    ).toEqual([
      ["3002", "named-prefix", [10]],
      ["3001", "named-prefix", [4]],
    ]);
    expect(matches("bright brick", [brightBrick, redBrick])).toEqual([["3002", "named", [10]]]);
  });

  it("counts a word that only starts a colour name as a prefix match scored like a title word it only starts, and a whole colour word still narrows exactly", () => {
    const tree: Part = {
      id: "3470",
      title: "Plant Tree Oval 4 x 4 x 6",
      category: "Plant",
      colors: [2, 10],
    };
    const bridgeTile: Part = {
      id: "3068bp01",
      title: "Tile 2 x 2 Tree Bridge",
      category: "Tile",
      colors: [4],
    };

    expect(
      matches("tree bri", [
        { ...tree, uses: 100 },
        { ...bridgeTile, uses: 200 },
      ]),
    ).toEqual([
      ["3068bp01", "named-prefix", [4]],
      ["3470", "named-prefix", [10]],
    ]);
    expect(
      matches("tree bri", [
        { ...tree, uses: 200 },
        { ...bridgeTile, uses: 100 },
      ]),
    ).toEqual([
      ["3470", "named-prefix", [10]],
      ["3068bp01", "named-prefix", [4]],
    ]);
    expect(matches("tree bright", [tree, bridgeTile])).toEqual([["3470", "named", [10]]]);
  });

  it('reads the words after "with" in a title that ends in "Pattern" as printed on the part: they still find it, and a part named by the word leads however often the printed one is used', () => {
    const printed: Part = {
      id: "3004pf1",
      title: "Brick  1 x  2 with Fence and Gate Pattern",
      category: "Brick",
      uses: 900,
      colors: [15],
    };
    const fence: Part = {
      id: "30055",
      title: "Fence Spindled  1 x  4 x  2",
      category: "Bar",
      uses: 10,
      colors: [15],
    };

    expect(matches("fence", [printed, fence])).toEqual([
      ["30055", "named", [15]],
      ["3004pf1", "exact", [15]],
    ]);
    expect(matches("gate", [printed, fence])).toEqual([["3004pf1", "exact", [15]]]);
    expect(matches("brick fence", [printed, fence])).toEqual([["3004pf1", "exact", [15]]]);
    expect(matches("street", PARTS)).toEqual([["44343", "named", [71]]]);
  });

  it("lifts a named part that is also filed under the word by its category or group, and not one whose keyword or printed pattern repeats its name", () => {
    const filed: Part = {
      id: "2878",
      title: "Train Wheel RC",
      category: "Wheel",
      uses: 10,
      colors: [15],
    };
    const grouped: Part = {
      id: "4180",
      title: "Train Wheel Holder",
      category: "Train",
      group: "Wheels",
      uses: 5,
      colors: [15],
    };
    const keyworded: Part = {
      id: "2926",
      title: "Plate  1 x  4 with Wheel Holders",
      category: "Plate",
      keywords: ["Wheel"],
      uses: 900,
      colors: [15],
    };
    const printed: Part = {
      id: "3068p1",
      title: "Tile  2 x  2 Wheel Cover with Wheel Pattern",
      category: "Tile",
      uses: 800,
      colors: [15],
    };

    expect(ids("wheel", NOTHING, [keyworded, printed, grouped, filed])).toEqual([
      "2878",
      "4180",
      "2926",
      "3068p1",
    ]);
  });

  it("finds a word by its start and never by a guess at its spelling, which the whole catalog corrects at once", () => {
    expect(ids("fen")).toEqual(["3633"]);
    expect(ids("flam")).toEqual(["69858"]);
    expect(ids("fense")).toEqual([]);
    expect(ids("fnc")).toEqual([]);
    expect(ids("3002")).toEqual([]);
  });

  it("finds a part by a word only its Rebrickable name has, behind the parts whose own title has it, and not when nothing else it needs is there", () => {
    const parts: ReadonlyArray<Part> = [
      { id: "2453", title: "Pillar 1 x 1 x 5", category: "Brick", colors: [4] },
      {
        id: "3940",
        title: "Support 2 x 2 x 11 Pillar",
        otherWords: "column girder",
        category: "Support",
        uses: 900,
        colors: [4],
      },
      { id: "4287", title: "Slope Girder", category: "Slope", colors: [4] },
    ];

    expect(matches("girder", parts)).toEqual([
      ["4287", "named", [4]],
      ["3940", "exact", [4]],
    ]);
    expect(matches("support col", parts)).toEqual([["3940", "prefix", [4]]]);
    expect(matches("red girders 2x2", parts)).toEqual([["3940", "exact", [4]]]);
    expect(matches("slope column", parts)).toEqual([]);
  });

  it("leaves out a part when a minus excludes a word of its Rebrickable name, as it does for the part's own title and keywords", () => {
    const parts: ReadonlyArray<Part> = [
      {
        id: "a",
        title: "Support Lamppost",
        otherWords: "column grey",
        category: "Support",
        colors: [4, 15],
      },
      {
        id: "b",
        title: "Support Frame",
        keywords: ["column"],
        category: "Support",
        colors: [4, 15],
      },
      { id: "c", title: "Support Column", category: "Support", colors: [4] },
      { id: "d", title: "Support Beam", otherWords: "girder", category: "Support", colors: [15] },
    ];
    const library = index(parts);
    const found = (query: string, offered: ReadonlySet<string> = NOTHING) => {
      const result = library.search(LibraryQuery.parse(query), 10, offered);
      return {
        hits: result.hits.map((hit) => hit.part.id).toSorted(),
        offered: result.offered.map((hit) => hit.part.id).toSorted(),
        total: result.total,
      };
    };

    expect(found("support").hits).toEqual(["a", "b", "c", "d"]);
    expect(found("support -column")).toEqual({ hits: ["d"], offered: [], total: 1 });
    expect(found("support -COLUMNS").hits).toEqual(["d"]);
    expect(found("-col support").hits).toEqual(["d"]);
    expect(found("support -gray").hits).toEqual(["b", "c", "d"]);
    expect(found("support -girder -frame").hits).toEqual(["a", "c"]);
    expect(found("lamp post").hits).toEqual(["a"]);
    expect(found("lamp post -column").hits).toEqual([]);
    expect(found("support -column", new Set(["a", "d"]))).toEqual({
      hits: [],
      offered: ["d"],
      total: 0,
    });
    expect(found("support -umn").hits).toEqual(["a", "b", "c", "d"]);
    expect(
      matches("support -white", parts).toSorted(([left], [right]) => left.localeCompare(right)),
    ).toEqual([
      ["a", "named", [4]],
      ["b", "named", [4]],
      ["c", "named", [4]],
    ]);
    expect(found('support -"support frame" -#c').hits).toEqual(["a", "d"]);
  });

  it("counts the parts by which of several words they hold, a colour word held by every part made in that colour", () => {
    const lookups = [
      { word: "brick", whole: true },
      { word: "red", whole: true },
      { word: "stri", whole: false },
      { word: "glass", whole: true },
    ];
    const [brick, red, stripes] = [1, 2, 4];

    expect(index().coverage(lookups)).toEqual(
      new Map([
        [brick + red, 5],
        [brick + stripes, 1],
        [brick, 1],
        [red, 4],
      ]),
    );
  });

  it.each([
    ["sheriff's hat", "Minifig Hat Sheriff's"],
    ["sheriffs hat", "Minifig Hat Sheriff's"],
    ["sheriff hat", "Minifig Hat Sheriff's"],
    ["women hat", "Minifig Hat Women's"],
    ["uss sticker", "Sticker for U.S.S. Constellation"],
    ["u.s.s. sticker", "Sticker for USS Constellation"],
    ["slope 1/2", "Slope 0.5 Curved"],
    ["brick 5 1/3", "Brick 2 x 2 x 5.333"],
    ["brick 5 & 1/3", "Brick 2 x 2 x 5.333"],
    ["brick 2x2x5 1/3", "Brick 2 x 2 x 5.333"],
    ["slope 1x1x2/3", "Slope 1 x 1 x 0.667"],
    ["9 volt motor", "Electric Train Motor 9V"],
    ["9v motor", "Electric Train Motor 9 Volt"],
    ["plate 2*4", "Plate 2 x 4"],
    ["plate 2 by 4", "Plate 2 x 4"],
    ["plate 2 by", "Plate 2 x 4"],
    ["plate 1/8", "Plate 1 x 8"],
    ["plate 2/4", "Plate 2 x 4"],
    ["track 16x24", "Car Track 24 x 16 x 2 V-Branching"],
  ])("finds what %j writes one way in %j, which writes it another", (query, title) => {
    const part: Part = { id: "1", title, category: "Other", colors: [4] };

    expect(matches(query, [part]).map(([id]) => id)).toEqual(["1"]);
  });

  it.each([
    ["gray tire", "Grey Tyre"],
    ["minifigure", "Minifig Torso"],
    ["train loco", "Train Locomotive Front"],
    ["technic beam", "Technic Liftarm 1 x 5"],
    ["printed tile", "Tile 1 x 1 with Red Cross Pattern"],
    ["plant leaf", "Plant Leaves 6 x 5"],
    ["policeman hat", "Policemen Hat"],
  ])("finds what %j names in %j by the other name builders use for it", (query, title) => {
    const part: Part = { id: "1", title, category: "Other", colors: [4] };

    expect(matches(query, [part]).map(([id]) => id)).toEqual(["1"]);
  });

  it("reads the initials of a colour of three or more words as that colour", () => {
    expect(matches("lbg brick 2x4", PARTS)).toEqual([["3001", "named", [71]]]);
    expect(matches("brick 2x4 lbg", PARTS)).toEqual([["3001", "named", [71]]]);
    expect(ids("lbg fence")).toEqual([]);
    expect(ids("bg brick")).toEqual([]);
  });

  it("finds a part by its number without the letter that marks its version, ahead of longer numbers, and not by the number of its print", () => {
    const jumpers: ReadonlyArray<Part> = [
      { id: "37940", title: "Bracket", category: "Bracket", uses: 900, colors: [15] },
      { id: "3794a", title: "Plate  1 x  2 Jumper", category: "Plate", uses: 10, colors: [15] },
      { id: "3794b", title: "Plate  1 x  2 Jumper", category: "Plate", uses: 500, colors: [15] },
      { id: "3794ap01", title: "Plate Printed", category: "Plate", uses: 700, colors: [15] },
    ];
    expect(ids("3794", NOTHING, jumpers)).toEqual(["3794b", "3794a", "3794ap01", "37940"]);
    expect(ids("#3794", NOTHING, jumpers)).toEqual(["3794b", "3794a", "3794ap01", "37940"]);
    expect(ids("3794a", NOTHING, jumpers)).toEqual(["3794a", "3794ap01"]);
  });

  it("lists a part for a colour word alone only when its own title says it, and keeps every produced colour when no colour is named", () => {
    expect(ids("red")).toEqual(["3004prc"]);
    expect(colorsOf("brick 2 x 4")).toEqual([4, 15, 1, 71]);
  });

  it("reads quoted phrases in order and # as numbers only, and a minus before either excludes all of it, colour names included", () => {
    expect(ids('"brick 2 x 4"')).toEqual(["3001", "3001p11"]);
    expect(ids('"2 x 4 brick"')).toEqual([]);
    expect(ids("#6141")).toEqual(["4073"]);
    expect(ids("#brick")).toEqual([]);
    expect(ids("brick 2 x 4 -#3001p11")).toEqual(["3001"]);
    expect(ids('brick 2 x 4 -"black stripes"')).toEqual(["3001"]);
    expect(ids('brick 2 x 4 -"stripes black"')).toEqual(["3001", "3001p11"]);
    expect(colorsOf('brick 2 x 4 "light bluish"')).toEqual([71]);
    expect(colorsOf('brick 2 x 4 -"bluish grey"')).toEqual([4, 15, 1]);
  });

  it("leaves out parts whose word a minus excludes, and parts the caller already offers", () => {
    expect(ids("brick 2 x 4 -pattern")).toEqual(["3001"]);
    expect(ids("brick 2 x 4", new Set(["3001"]))).toEqual(["3001p11"]);
  });

  it("collapses LDraw's padded titles for display", () => {
    expect(index().part("3001")?.title).toBe("Brick 2 x 4");
  });

  it("finds a part by the plural of a word of its title, as exactly as by the word itself", () => {
    expect(ids("trees", NOTHING, GROUPED)).toEqual(ids("tree", NOTHING, GROUPED));
    expect(ids("bricks 1 x", NOTHING, GROUPED)).toEqual(["3004", "3010", "4066bp2i"]);
  });

  it("finds a compound word typed as two words, ahead of parts the two words only start to match, and still narrows by colour", () => {
    const parts: ReadonlyArray<Part> = [
      { id: "2039", title: "Support Lamppost", category: "Support", colors: [4, 15] },
      { id: "9001", title: "Lampshade Poster", category: "Tile", uses: 500, colors: [4] },
      { id: "9002", title: "Brick", category: "Brick", colors: [4] },
    ];

    expect(matches("lamp post", parts)).toEqual([
      ["2039", "named", [4, 15]],
      ["9001", "named-prefix", [4]],
    ]);
    expect(matches("red lamp post", parts)[0]).toEqual(["2039", "named", [4]]);
    expect(matches('"lamp post"', parts)).toEqual([]);
    expect(matches("lamp -post", parts).map(([id]) => id)).toEqual(["2039"]);
  });

  it("lists a part titled by the two words as typed ahead of a more used part that joins them into one word, and still lists the joined one ahead of parts the words only start to match", () => {
    const parts: ReadonlyArray<Part> = [
      { id: "2039", title: "Support Lamppost", category: "Support", uses: 900, colors: [4] },
      { id: "9003", title: "Lamp Post Base", category: "Support", uses: 10, colors: [4] },
      { id: "9001", title: "Lampshade Poster", category: "Tile", uses: 500, colors: [4] },
    ];

    expect(matches("lamp post", parts)).toEqual([
      ["9003", "named", [4]],
      ["2039", "named", [4]],
      ["9001", "named-prefix", [4]],
    ]);
    expect(matches("lamppost", parts)).toEqual([["2039", "named", [4]]]);
  });

  it("ranks a part whose title and category both name the word above a more used part whose title only mentions it", () => {
    const treeTile: Part = {
      id: "98138p0n",
      title: "Tile 1 x 1 Round with Tree Stump Pattern",
      category: "Tile",
      group: "Tiles Round and Curved",
      uses: 9000,
      colors: [2],
    };
    expect(ids("tree", NOTHING, [...GROUPED, treeTile])).toEqual([
      "3470",
      "3471",
      "98138p0n",
      "3741",
    ]);
  });

  it("finds a part by the words of its Rebrickable part category", () => {
    expect(ids("plants", NOTHING, GROUPED)).toEqual(["3741", "3470", "3471"]);
    expect(ids("heads", NOTHING, GROUPED)).toEqual(["3626c"]);
  });

  it("ranks parts that match equally by how many inventories list them, after every part whose own title matches better", () => {
    expect(ids("brick 1 x", NOTHING, GROUPED)).toEqual(["3004", "3010", "4066bp2i"]);
    expect(ids("tree", NOTHING, GROUPED)).toEqual(["3470", "3471", "3741"]);
  });
});

describe("library part shelves", () => {
  it("shelves the parts by Rebrickable part category in name order, the most used first on each shelf, and parts with no category last", () => {
    const shelves = index(GROUPED)
      .shelves()
      .map(({ group, parts }) => [group, parts.map((part) => part.id)]);

    expect(shelves).toEqual([
      ["Bricks", ["3001", "3004", "3010"]],
      ["Minifig Heads", ["3626c"]],
      ["Plants & Trees", ["3741", "3470", "3471"]],
      [null, ["4066bp2i"]],
    ]);
  });
});
