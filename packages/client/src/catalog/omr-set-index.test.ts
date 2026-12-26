import { OMR_SETS_FORMAT, type OmrSetsFile } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { LibraryQuery } from "./library-query.ts";
import { OmrSetIndex, omrModelLabel, pinnedOmrModel, type OmrSetFilter } from "./omr-set-index.ts";
import { OmrSetIndexSource } from "./omr-set-index-source.ts";
import { OmrSetSearch, type OmrSetSearchView } from "./omr-set-search.ts";

const BASE_URL = "https://mirror.test/models/";
const sha = (digit: string): string => digit.repeat(64);

const FILE: OmrSetsFile = {
  format: OMR_SETS_FORMAT,
  source: { kind: "github-mirror", repo: "owner/mirror", commit: "c", root: "models" },
  baseUrl: BASE_URL,
  sources: {},
  themes: [
    ["Train", "9V"],
    ["Train", "12V"],
    ["City", "Trains"],
  ],
  sets: {
    number: ["4551-1", "60197-1", "7740-1", "10022-1"],
    name: [
      "Crocodile Locomotive",
      "Passenger Train",
      "Inter-City Passenger Train",
      "Santa Fe Cars - Set II",
    ],
    year: [1991, 2018, 1980, 2002],
    theme: [0, 2, 1, 0],
    parts: [314, 677, 787, 411],
  },
  models: {
    file: ["10022-1_Observation-Car.mpd", "10022-1_Sleeping-Car.mpd", "4551-1.mpd", "7740-1.mpd"],
    variant: ["Observation Car", "Sleeping Car", "", ""],
    sha256: [sha("a"), sha("b"), sha("d"), sha("e")],
    bytes: [17547, 18469, 14314, 39155],
    set: [3, 3, 0, 2],
    shape: [null, null, null, null],
  },
  palette: { file: [], variant: [], set: [], sha256: [], shape: [], name: [], year: [], theme: [] },
};

const NOTHING_IN_CATALOG: ReadonlySet<string> = new Set();

function numbers(index: OmrSetIndex, text: string): ReadonlyArray<string> {
  return index
    .search(LibraryQuery.parse(text), 10, NOTHING_IN_CATALOG)
    .hits.map((set) => set.number);
}

function found(index: OmrSetIndex, text: string, filter?: OmrSetFilter) {
  const { hits, withoutModel } = index.search(
    LibraryQuery.parse(text),
    10,
    NOTHING_IN_CATALOG,
    filter,
  );
  return { sets: hits.map((set) => [set.number, set.quality]), withoutModel };
}

function counts({ hits, sets, modelled }: OmrSetSearchView) {
  return { listed: hits.map((set) => set.number), sets, modelled };
}

function variants(index: OmrSetIndex, text: string, inCatalog: ReadonlySet<string>) {
  return index
    .search(LibraryQuery.parse(text), 10, inCatalog)
    .hits.map((set) => [set.number, set.models.map((model) => model.variant)]);
}

describe("OmrSetIndex", () => {
  const index = new OmrSetIndex(FILE);

  it("keeps every set with a model within a limit smaller than the matches when sets without one outnumber and outscore them, and counts every match", () => {
    const crowded = new OmrSetIndex({
      ...FILE,
      sets: {
        number: ["1-1", "2-1", "3-1", "4-1", "5-1"],
        name: ["Station", "Station", "Station", "Stationary Crane", "Stationary Engine"],
        year: [2000, 2000, 2000, 2000, 2000],
        theme: [0, 0, 0, 0, 0],
        parts: [10, 10, 10, 10, 10],
      },
      models: {
        file: ["4-1.mpd", "5-1.mpd"],
        variant: ["", ""],
        sha256: [sha("a"), sha("b")],
        bytes: [100, 100],
        set: [3, 4],
        shape: [null, null],
      },
    });
    const limit = 3;
    const { hits, total } = crowded.search(
      LibraryQuery.parse("station"),
      limit,
      NOTHING_IN_CATALOG,
    );

    expect(hits.length).toBeLessThanOrEqual(limit);
    expect(
      hits
        .filter((set) => set.models.length > 0)
        .map((set) => set.number)
        .toSorted(),
    ).toEqual(["4-1", "5-1"]);
    expect(total).toBe(5);
  });

  const browsed = (theme: ReadonlyArray<string>, modelledOnly = false) => {
    const { hits, total, withoutModel } = index.browse(
      { modelledOnly, theme },
      10,
      NOTHING_IN_CATALOG,
    );
    return { sets: hits.map((set) => set.number), total, withoutModel };
  };
  const searched = (text: string, modelledOnly: boolean) => {
    const { hits, withoutModel } = index.search(LibraryQuery.parse(text), 10, NOTHING_IN_CATALOG, {
      modelledOnly,
      theme: [],
    });
    return { sets: hits.map((set) => set.number).toSorted(), withoutModel };
  };

  it("finds a set by number with its pinned model, downloaded from the index's own base URL", () => {
    const [crocodile] = index.search(LibraryQuery.parse("4551"), 10, NOTHING_IN_CATALOG).hits;

    expect(crocodile?.models).toEqual([
      {
        item: `import:${sha("d")}`,
        file: "4551-1.mpd",
        variant: null,
        sha256: sha("d"),
        bytes: 14314,
        url: `${BASE_URL}4551-1.mpd`,
      },
    ]);
    expect(variants(index, "santa fe", NOTHING_IN_CATALOG)).toEqual([
      ["10022-1", ["Observation Car", "Sleeping Car"]],
    ]);
    expect(index.size).toBe(4);
  });

  it("offers each theme, and each part of a theme, with how many sets it holds and how many have a model", () => {
    expect({ roots: index.themes([]), train: index.themes(["Train"]) }).toEqual({
      roots: [
        { theme: ["City"], sets: 1, modelled: 0 },
        { theme: ["Train"], sets: 3, modelled: 3 },
      ],
      train: [
        { theme: ["Train", "12V"], sets: 1, modelled: 1 },
        { theme: ["Train", "9V"], sets: 2, modelled: 2 },
      ],
    });
  });

  it("browses a theme or a part of it without a query, newest first, and leaves out and counts the sets with no model when asked", () => {
    expect({
      train: browsed(["Train"]),
      nineVolt: browsed(["Train", "9V"]),
      city: browsed(["City"]),
      cityModelled: browsed(["City"], true),
      trainSearch: searched("train", false),
      trainSearchModelled: searched("train", true),
    }).toEqual({
      train: { sets: ["10022-1", "4551-1", "7740-1"], total: 3, withoutModel: 0 },
      nineVolt: { sets: ["10022-1", "4551-1"], total: 2, withoutModel: 0 },
      city: { sets: ["60197-1"], total: 1, withoutModel: 0 },
      cityModelled: { sets: [], total: 0, withoutModel: 1 },
      trainSearch: { sets: ["10022-1", "4551-1", "60197-1", "7740-1"], withoutModel: 0 },
      trainSearchModelled: { sets: ["10022-1", "4551-1", "7740-1"], withoutModel: 1 },
    });
  });

  it("ranks a set with a model before an equally good match without one, which it still lists", () => {
    expect(numbers(index, "passenger train")).toEqual(["7740-1", "60197-1"]);
    expect(numbers(index, "60197")).toEqual(["60197-1"]);
  });

  it("ranks an exact set number or name word above a set whose number only starts with it", () => {
    const numbered = new OmrSetIndex({
      ...FILE,
      sets: {
        number: ["20001-1", "2250-1", "45652-1", "4565-1"],
        name: ["BrickMaster", "Advent Calendar 2000", "Controller", "Freight and Crane Railway"],
        year: [2004, 2000, 2016, 1983],
        theme: [2, 2, 2, 0],
        parts: [1, 24, 1, 434],
      },
      models: { file: [], variant: [], sha256: [], bytes: [], set: [], shape: [] },
    });
    expect(numbers(numbered, "2000")).toEqual(["2250-1", "20001-1"]);
    expect(numbers(numbered, "4565")).toEqual(["4565-1", "45652-1"]);
  });

  it("finds a word by its start and never by a guess at its spelling, and counts the sets without a model that a filter leaves out", () => {
    expect(found(index, "crocodile").sets).toEqual([["4551-1", "named"]]);
    expect(found(index, "cars").sets).toEqual([["10022-1", "named"]]);
    expect(found(index, "crocodlie").sets).toEqual([]);
    expect(found(index, "60198").sets).toEqual([]);
    expect(found(index, "passenger", { theme: [], modelledOnly: true })).toEqual({
      sets: [["7740-1", "named"]],
      withoutModel: 1,
    });
  });

  it("finds a set by a compound word typed as two words, by an acronym with or without its dots, by a colon typed or left out, by its owner without the possessive, by its number ahead of a hyphenated name, and by the other name builders use", () => {
    const names = {
      "1-1": "Crossroads Diner",
      "2-1": "U.S.S. Constellation",
      "3-1": "Railway Bridge",
      "4-1": "M:Tron Hauler",
      "75039-1": "V-Wing Starfighter",
      "6-1": "Luigi's Garage",
    };
    const sets = new OmrSetIndex({
      ...FILE,
      sets: {
        number: Object.keys(names),
        name: Object.values(names),
        year: [2000, 2000, 2000, 2000, 2000, 2000],
        theme: [0, 0, 0, 0, 0, 0],
        parts: [10, 10, 10, 10, 10, 10],
      },
      models: { file: [], variant: [], sha256: [], bytes: [], set: [], shape: [] },
    });
    const listed = (query: string) => found(sets, query).sets;

    expect(listed("cross roads diner")).toEqual([["1-1", "named"]]);
    expect(listed("uss constellation")).toEqual([["2-1", "named"]]);
    expect(listed("u.s.s. constellation")).toEqual([["2-1", "named"]]);
    expect(listed("railroad bridge")).toEqual([["3-1", "named"]]);
    expect(listed("mtron")).toEqual([["4-1", "named"]]);
    expect(listed("m tron")).toEqual([["4-1", "named"]]);
    expect(listed("75039 v-wing")).toEqual([["75039-1", "named"]]);
    expect(listed("luigi garage")).toEqual([["6-1", "named"]]);
  });

  it("finds a set of parts by the size with a height in its name, whole, turned or by the footprint alone", () => {
    const windows = new OmrSetIndex({
      ...FILE,
      sets: {
        number: ["453-1", "454-1"],
        name: ["1 x 6 x 3 Window with Frame", "1 x 4 x 2 Window in Frame"],
        year: [1970, 1970],
        theme: [2, 2],
        parts: [4, 4],
      },
      models: { file: [], variant: [], sha256: [], bytes: [], set: [], shape: [] },
    });
    expect(found(windows, "1x6x3").sets).toEqual([["453-1", "named"]]);
    expect(found(windows, "window 6x1x3").sets).toEqual([["453-1", "named"]]);
    expect(found(windows, "window 1x6").sets).toEqual([["453-1", "named"]]);
  });

  it("finds a hyphenated name typed as one word, as it is spelt, or as two words", () => {
    expect(found(index, "intercity").sets).toEqual([["7740-1", "named"]]);
    expect(found(index, "inter-city").sets).toEqual([["7740-1", "named"]]);
    expect(found(index, "inter city").sets).toEqual([["7740-1", "named"]]);
  });

  it("lists a set whose whole name was typed ahead of a longer name its theme repeats, and marks it as named in full by its name only, never by its number, a word it starts or a word typed twice", () => {
    const stations = new OmrSetIndex({
      ...FILE,
      themes: [["Station"], ["City"]],
      sets: {
        number: ["7822-1", "2150-1", "4554-1"],
        name: ["Station Platform", "Station", "Metro Station"],
        year: [1980, 1996, 1991],
        theme: [0, 1, 1],
        parts: [400, 615, 592],
      },
      models: {
        file: ["7822-1.mpd", "2150-1.mpd", "4554-1.mpd"],
        variant: ["", "", ""],
        sha256: [sha("a"), sha("b"), sha("c")],
        bytes: [100, 100, 100],
        set: [0, 1, 2],
        shape: [null, null, null],
      },
    });
    const full = (text: string) =>
      stations
        .search(LibraryQuery.parse(text), 10, NOTHING_IN_CATALOG)
        .hits.filter((set) => set.namedInFull)
        .map((set) => set.number);

    expect(numbers(stations, "station")).toEqual(["2150-1", "7822-1", "4554-1"]);
    expect(full("station")).toEqual(["2150-1"]);
    expect(full("metro station")).toEqual(["4554-1"]);
    expect(full('"metro station"')).toEqual(["4554-1"]);
    expect(full("metro sta")).toEqual([]);
    expect(full("station station")).toEqual([]);
    expect(full("2150")).toEqual([]);
    expect(full("station 2150")).toEqual([]);
  });

  it("matches theme and year words, and drops sets an excluded word matches", () => {
    expect(numbers(index, "12v")).toEqual(["7740-1"]);
    expect(numbers(index, "train -passenger")).toEqual(["4551-1", "10022-1"]);
  });

  it("leaves out the models the catalog already holds, and a set once it holds them all", () => {
    expect(variants(index, "santa fe", new Set([`import:${sha("b")}`]))).toEqual([
      ["10022-1", ["Observation Car"]],
    ]);
    expect(
      variants(index, "santa fe", new Set([`import:${sha("a")}`, `import:${sha("b")}`])),
    ).toEqual([]);
  });

  it("counts the sets with a model across the whole index, whatever a search or theme lists, in the view the Sets tab's hint reads", async () => {
    const search = new OmrSetSearch(
      new OmrSetIndexSource({ loadOmrSets: () => Promise.resolve(FILE) }),
    );
    const settled = (text: string, filter?: OmrSetFilter) =>
      new Promise<OmrSetSearchView>((resolve) => {
        const unsubscribe = search.subscribe(() => {
          const view = search.view();
          if (view.status === "loading") return;
          unsubscribe();
          resolve(view);
        });
        search.search(LibraryQuery.parse(text), NOTHING_IN_CATALOG, filter);
      });
    const setWithoutModel = await settled("60197");
    const cityWithModelOnly = await settled("", { modelledOnly: true, theme: ["City"] });
    const nineVolt = await settled("", { modelledOnly: false, theme: ["Train", "9V"] });

    expect({
      index: index.modelled,
      setWithoutModel: counts(setWithoutModel),
      cityWithModelOnly: counts(cityWithModelOnly),
      nineVolt: counts(nineVolt),
    }).toEqual({
      index: 3,
      setWithoutModel: { listed: ["60197-1"], sets: 4, modelled: 3 },
      cityWithModelOnly: { listed: [], sets: 4, modelled: 3 },
      nineVolt: { listed: ["10022-1", "4551-1"], sets: 4, modelled: 3 },
    });
  });

  it("names the set and variant a file's SHA-256 pins, and nothing for a file it doesn't", () => {
    const pinned = pinnedOmrModel(FILE, sha("b"));

    expect(pinned && omrModelLabel(pinned)).toBe(
      "10022-1 Santa Fe Cars - Set II, Sleeping Car (2002)",
    );
    expect(pinnedOmrModel(FILE, sha("f"))).toBeNull();
  });
});
