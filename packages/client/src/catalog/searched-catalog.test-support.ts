import { LIBRARY_PARTS_FORMAT, OMR_SETS_FORMAT } from "@brr/schema/bundle";
import type { CatalogIndexes } from "./catalog-words.ts";
import { LibraryPartIndex } from "./library-part-index.ts";
import { OmrSetIndex } from "./omr-set-index.ts";
import { PaletteIndex } from "./palette-index.ts";
import { AssemblyIndex } from "./set-assemblies.ts";

const RED = { code: 4, name: "Red", rgb: "#B40000", alpha: 255 };
const WHITE = { code: 15, name: "White", rgb: "#F4F4F4", alpha: 255 };

const PRODUCED = [RED.code, WHITE.code];

interface CatalogContent {
  readonly parts?: Readonly<Record<string, string>>;
  readonly sets?: Readonly<Record<string, string>>;
}

export function searchedCatalog({ parts = {}, sets = {} }: CatalogContent): CatalogIndexes {
  const partNumbers = Object.keys(parts);
  const setNumbers = Object.keys(sets);
  const omrSets = new OmrSetIndex({
    format: OMR_SETS_FORMAT,
    source: { kind: "github-mirror", repo: "owner/mirror", commit: "c", root: "models" },
    baseUrl: "https://mirror.test/models/",
    sources: {},
    themes: [["Theme"]],
    sets: {
      number: setNumbers,
      name: Object.values(sets),
      year: setNumbers.map(() => 2000),
      theme: setNumbers.map(() => 0),
      parts: setNumbers.map(() => 10),
    },
    models: {
      file: setNumbers.map((number) => `${number}.mpd`),
      variant: setNumbers.map(() => ""),
      sha256: setNumbers.map((_, nth) => nth.toString(16).padStart(64, "0")),
      bytes: setNumbers.map(() => 100),
      set: setNumbers.map((_, nth) => nth),
      shape: setNumbers.map(() => null),
    },
    palette: {
      file: [],
      variant: [],
      set: [],
      sha256: [],
      shape: [],
      name: [],
      year: [],
      theme: [],
    },
  });
  omrSets.indexForSearch(setNumbers.length);
  return {
    index: new PaletteIndex([]),
    assemblies: new AssemblyIndex([]),
    parts: new LibraryPartIndex({
      colors: [RED, WHITE],
      file: {
        format: LIBRARY_PARTS_FORMAT,
        sources: {},
        categories: ["Part"],
        groups: [],
        unplaceable: [],
        parts: {
          id: partNumbers,
          title: Object.values(parts),
          otherWords: partNumbers.map(() => ""),
          category: partNumbers.map(() => 0),
          keywords: partNumbers.map(() => []),
          rebrickable: partNumbers,
          group: partNumbers.map(() => null),
          colorCount: partNumbers.map(() => PRODUCED.length),
          colors: partNumbers.flatMap(() => PRODUCED),
          uses: partNumbers.map(() => 1),
          inventoryCount: partNumbers.map(() => 1),
        },
      },
    }),
    sets: omrSets,
  };
}
