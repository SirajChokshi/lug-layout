import { afterEach, describe, expect, it } from "vitest";
import {
  LibraryFilters,
  LocalStorageLibraryFilterStore,
  NO_FILTER,
  readLibraryFilters,
} from "./library-filters.ts";

const TAN = 19;
const WHITE = 15;

function baseplateSearch(): LibraryFilters {
  return LibraryFilters.DEFAULT.withTab("baseplates").withQuery('"32 x 32"').withColor(TAN);
}

const V1_RECORD = {
  version: 1,
  tab: "track",
  shared: { query: "tan", color: WHITE },
  tabs: { baseplates: { query: '"32 x 32"', color: TAN }, track: { query: "9v", color: null } },
};

describe("library filters", () => {
  it("keeps one search and colour for every tab", () => {
    const filters = LibraryFilters.DEFAULT.withTab("baseplates").withQuery("tan").withColor(WHITE);
    expect(filters.withTab("road").current()).toEqual({ query: "tan", color: WHITE });
    expect(filters.withTab("road").withQuery("").withTab("baseplates").current()).toEqual({
      query: "",
      color: WHITE,
    });
  });

  it("reads back what it saved, ignores a tab it doesn't know, and starts from the defaults on anything it can't trust", () => {
    const saved = baseplateSearch();
    expect(readLibraryFilters(JSON.stringify(saved.toRecord()))).toEqual(saved);

    const unknownTab = readLibraryFilters(JSON.stringify({ ...saved.toRecord(), tab: "club" }));
    expect(unknownTab.tab).toBe("all");
    expect(unknownTab.current()).toEqual(saved.current());

    for (const raw of [
      null,
      "{not json",
      JSON.stringify({ ...saved.toRecord(), version: 3 }),
      JSON.stringify({ ...saved.toRecord(), filter: { query: "", color: 1.5 } }),
      JSON.stringify({ ...V1_RECORD, scope: "everywhere" }),
    ]) {
      expect(readLibraryFilters(raw)).toBe(LibraryFilters.DEFAULT);
    }
  });

  it("keeps the search the open tab showed from a record saved when each tab could search on its own", () => {
    const perTab = readLibraryFilters(JSON.stringify({ ...V1_RECORD, scope: "per-tab" }));
    expect({ tab: perTab.tab, ...perTab.current() }).toEqual({
      tab: "track",
      query: "9v",
      color: null,
    });
    const shared = readLibraryFilters(JSON.stringify({ ...V1_RECORD, scope: "shared" }));
    expect({ tab: shared.tab, ...shared.current() }).toEqual({
      tab: "track",
      query: "tan",
      color: WHITE,
    });
    const unsearched = readLibraryFilters(
      JSON.stringify({ ...V1_RECORD, scope: "per-tab", tab: "road" }),
    );
    expect(unsearched.current()).toEqual(NO_FILTER);
  });
});

describe("library filter store", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "localStorage");
  });

  it("saves to and loads from site storage", () => {
    const stored = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });
    new LocalStorageLibraryFilterStore().save(baseplateSearch());
    expect(new LocalStorageLibraryFilterStore().load()).toEqual(baseplateSearch());
  });

  it("starts from the defaults and keeps working when the browser blocks site data or refuses a save", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    expect(new LocalStorageLibraryFilterStore().load()).toBe(LibraryFilters.DEFAULT);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        },
      },
    });
    expect(() => new LocalStorageLibraryFilterStore().save(baseplateSearch())).not.toThrow();
  });
});
