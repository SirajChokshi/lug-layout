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

function part(id: string, quality: MatchQuality, unplaceable = false): LibraryPartHit {
  const view = {
    id,
    title: id,
    category: "",
    group: null,
    uses: 0,
    rebrickable: id,
    colors: [],
    ...(unplaceable ? { unplaceable: true as const } : {}),
  };
  return { part: view, colors: [], quality };
}

function set(number: string, modelled: boolean, quality: MatchQuality): OmrSetHit {
  const models = modelled ? [MODEL] : [];
  return { number, name: number, year: 2000, theme: [], parts: 1, models, quality };
}

describe("one ranked catalog list", () => {
  it("puts a row the query names above rows that only mention it, whole words above the start of a word", () => {
    const rows = rankedRows({
      items: [{ row: item("track-tool"), quality: "exact" }],
      unplaceable: [],
      parts: [part("61068p01", "exact"), part("88930p01", "prefix")],
      sets: [set("10194-1", true, "named"), set("10195-1", true, "named-prefix")],
    });

    expect(rows.map((row) => row.key)).toEqual([
      "set:10194-1",
      "item:track-tool",
      "part:61068p01",
      "set:10195-1",
      "part:88930p01",
    ]);
  });

  it("puts a set the query identifies above parts that only mention it even when it has no model, but below a part of that number", () => {
    const named: OmrSetHit = { ...set("3001-1", false, "named"), identified: true };
    const rows = rankedRows({
      items: [],
      unplaceable: [],
      parts: [part("3001", "named"), part("92339", "exact")],
      sets: [named, set("10219-1", false, "named")],
    });

    expect(rows.map((row) => row.key)).toEqual([
      "part:3001",
      "set:3001-1",
      "part:92339",
      "set:10219-1",
    ]);
  });

  it("puts a set with a model whose whole name was typed above parts that match as well, but below the builder's own items, and a set with no model or a longer name behind those parts", () => {
    const whole: OmrSetHit = { ...set("10261-1", true, "named"), namedInFull: true };
    const bare: OmrSetHit = {
      ...set("970-1", false, "named"),
      identified: true,
      namedInFull: true,
    };
    const rows = rankedRows({
      items: [{ row: item("omr:7936-1"), quality: "named" }],
      unplaceable: [],
      parts: [part("26021", "named")],
      sets: [whole, set("31084-1", true, "named"), bare],
    });

    expect(rows.map((row) => row.key)).toEqual([
      "item:omr:7936-1",
      "set:10261-1",
      "part:26021",
      "set:31084-1",
      "set:970-1",
    ]);
  });

  it("lists everything a builder can place before anything it can't, and within each, exact matches above partial ones, and within those, what places now before sets with a model to download", () => {
    const rows = rankedRows({
      items: [
        { row: item("omr:7936-1"), quality: "exact" },
        { row: item("ldraw:3811"), quality: "fuzzy" },
      ],
      unplaceable: [],
      parts: [part("3470", "exact"), part("2435", "prefix"), part("30102", "exact", true)],
      sets: [
        set("1000-1", false, "exact"),
        set("2150-1", true, "exact"),
        set("3000-1", true, "prefix"),
        set("5000-1", false, "fuzzy"),
      ],
    });

    expect(rows.map((row) => row.key)).toEqual([
      "item:omr:7936-1",
      "part:3470",
      "set:2150-1",
      "part:2435",
      "set:3000-1",
      "item:ldraw:3811",
      "part:30102",
      "set:1000-1",
      "set:5000-1",
    ]);
  });
});
