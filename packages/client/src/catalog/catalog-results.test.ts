import { describe, expect, it } from "vitest";
import { rankedRows, type RankedItem } from "./catalog-results.ts";
import type { LibraryPartHit } from "./library-part-index.ts";
import type { OmrModelView, OmrSetHit } from "./omr-set-index.ts";
import type { MatchQuality } from "./search-text.ts";

const MODEL: OmrModelView = {
  item: "import:station",
  file: "2150-1.mpd",
  variant: null,
  sha256: "0".repeat(64),
  bytes: 1,
  url: "https://mirror.test/2150-1.mpd",
};

function item(key: string): RankedItem {
  return {
    entry: { key, category: "sets", title: key, partNumber: null, size: "", items: [] },
    items: [],
    chosen: undefined,
    preview: undefined,
    trackBrush: null,
  };
}

function part(id: string, quality: MatchQuality): LibraryPartHit {
  const view = { id, title: id, category: "", group: null, uses: 0, rebrickable: id, colors: [] };
  return { part: view, colors: [], quality };
}

function set(number: string, modelled: boolean, quality: MatchQuality): OmrSetHit {
  const models = modelled ? [MODEL] : [];
  return { number, name: number, year: 2000, theme: [], parts: 1, models, quality };
}

describe("one ranked catalog list", () => {
  it("ranks every exact match above every partial one, and within each, what places now, then sets with a model to download, then sets without one", () => {
    const rows = rankedRows({
      items: [
        { row: item("omr:7936-1"), quality: "exact" },
        { row: item("ldraw:3811"), quality: "fuzzy" },
      ],
      unplaceable: [],
      parts: [part("3470", "exact"), part("2435", "prefix")],
      sets: [
        set("1000-1", false, "exact"),
        set("2150-1", true, "exact"),
        set("3000-1", true, "prefix"),
      ],
    });

    expect(rows.map((row) => row.key)).toEqual([
      "item:omr:7936-1",
      "part:3470",
      "set:2150-1",
      "set:1000-1",
      "part:2435",
      "set:3000-1",
      "item:ldraw:3811",
    ]);
  });
});
