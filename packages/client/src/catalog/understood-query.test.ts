import { describe, expect, it } from "vitest";
import { wordSources } from "./catalog-words.ts";
import { LibraryQuery } from "./library-query.ts";
import { searchedCatalog } from "./searched-catalog.test-support.ts";
import { AssemblyIndex } from "./set-assemblies.ts";
import { understoodQuery } from "./understood-query.ts";

const CATALOG = searchedCatalog({
  parts: {
    "3001": "Brick 2 x 4",
    "3633": "Fence Lattice 1 x 4 x 1",
    "2878": "Train Wheel",
    "3228": "Train Track Straight",
    "9900": "Trailer Hitch",
    "9901": "Trailer Plate",
    "3069": "Tile 1 x 2",
  },
  sets: {
    "4551-1": "Crocodile Locomotive",
    "7740-1": "Inter-City Passenger Train",
    "60198-1": "Fire Truck",
    "31051-1": "Crossroads Diner",
  },
});

function understood(typed: string, catalog = CATALOG): string {
  return understoodQuery(LibraryQuery.parse(typed), wordSources(catalog)).text;
}

describe("understood query", () => {
  it("keeps a query as typed while one row holds all its words or their starts, two of them written as one included", () => {
    for (const typed of [
      "brick 2x4",
      "Fence",
      "crocodile loco",
      "crocod",
      "red fen",
      "passenger tr",
      "passen trai",
      "fen lattice",
      "inter city train",
      "cross roads diner",
      "cross ro",
    ]) {
      expect(understood(typed)).toBe(typed);
    }
  });

  it("keeps words the catalog knows, though no row holds them together and a far commoner word is one letter away", () => {
    const catalog = searchedCatalog({
      parts: {
        "1": "Horse Cattle",
        ...Object.fromEntries(
          Array.from({ length: 30 }, (_, nth) => [`90${nth}`, `Castle Wagon ${nth}`]),
        ),
      },
    });

    expect(understood("cattle wagon", catalog)).toBe("cattle wagon");
    expect(understood("catle wagon", catalog)).toBe("castle wagon");
  });

  it("corrects a misspelt word, whichever part of the catalog knows it", () => {
    expect(understood("fense")).toBe("fence");
    expect(understood("red brik 2x4")).toBe("red brick 2x4");
    expect(understood("crocodlie")).toBe("crocodile");
    expect(understood("pasenger trian")).toBe("passenger train");
    expect(understood("wihte fence")).toBe("white fence");
  });

  it("corrects a word from the title of a model inside a set", () => {
    const assemblies = new AssemblyIndex([
      {
        item: "import:show#1",
        set: "import:show",
        setLabel: "Club show",
        name: "gazebo.ldr",
        title: "Gazebo",
        parts: 9,
      },
    ]);

    expect(understood("gazbeo")).toBe("gazbeo");
    expect(understood("gazbeo", { ...CATALOG, assemblies })).toBe("gazebo");
  });

  it("takes the nearest word that names more of its own list, so a model of the builder's own isn't lost to a commoner word for parts", () => {
    const catalog = searchedCatalog({
      parts: { "1": "Moon", "2": "Moon Rover", "3": "Fence", "4": "Door", "5": "Window" },
    });
    const withModels = (...titles: ReadonlyArray<string>) => ({
      ...catalog,
      assemblies: new AssemblyIndex(
        titles.map((title) => ({
          item: `import:holland#${title}`,
          set: "import:holland",
          setLabel: "Holland",
          name: `${title}.ldr`,
          title,
          parts: 9,
        })),
      ),
    });

    expect(understood("moln", catalog)).toBe("moon");
    expect(understood("moln", withModels("Molen", "Kerk"))).toBe("molen");
    expect(understood("moln", withModels("Molen", "Kerk", "Huis", "Brug"))).toBe("moon");
  });

  it("chooses the correction that one row holds with the other words", () => {
    const catalog = searchedCatalog({
      parts: { "1": "Train Door", "2": "Train Seat", "3": "Trail Marker" },
    });

    expect(understood("traim", catalog)).toBe("train");
    expect(understood("traim marker", catalog)).toBe("trail marker");
  });

  it("splits words typed together", () => {
    expect(understood("firetruck")).toBe("fire truck");
    expect(understood("brick2x4")).toBe("brick 2x4");
    expect(understood("trainwheels")).toBe("train wheel");
  });

  it("corrects what it can when no row holds every word", () => {
    expect(understood("crocodlie fence")).toBe("crocodile fence");
    expect(understood("zzzzz trian")).toBe("zzzzz train");
    expect(understood("fenc zzzzz")).toBe("fence zzzzz");
  });

  it("leaves quoted, numbered and excluded words, short words and unknown numbers as typed", () => {
    expect(understood('"fense"')).toBe('"fense"');
    expect(understood("trian -wheal")).toBe("train -wheal");
    expect(understood("#3o01")).toBe("#3o01");
    expect(understood("fnc")).toBe("fnc");
    expect(understood("3002")).toBe("3002");
  });

  it("answers a sentence longer than it can weigh as typed", () => {
    const typed = "a trian brik for the fense of my own garden behind that house";

    expect(understood(typed)).toBe(typed);
  });
});
