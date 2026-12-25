import {
  ASSET_FETCHER,
  BUNDLE_MANIFEST_FILE,
  catalogModule,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type IPartBundleLoader,
} from "@brr/catalog";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { LibraryQuery } from "./library-query.ts";
import { OmrSetIndex, OMR_SETS_LOD, type OmrSetFilter, type OmrSetHit } from "./omr-set-index.ts";
import { OmrSetIndexSource } from "./omr-set-index-source.ts";
import { OmrSetSearch, type OmrSetSearchView } from "./omr-set-search.ts";

const BUNDLE = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NINE_VOLT: OmrSetFilter = { modelledOnly: false, theme: ["Train", "9V"] };
const NOTHING_IN_CATALOG: ReadonlySet<string> = new Set();
const LIMIT = 500;

class BundleDirectory implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, BUNDLE));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, BUNDLE), "utf8");
  }
}

async function bundleLoader(): Promise<IPartBundleLoader> {
  const container = new Container();
  await container.load(catalogModule);
  container.bind(BUNDLE_MANIFEST_FILE).toConstantValue("manifest.json");
  container.bind(ASSET_FETCHER).toConstantValue(new BundleDirectory());
  return container.get(PART_BUNDLE_LOADER);
}

function viewWhen(
  search: OmrSetSearch,
  matches: (view: OmrSetSearchView) => boolean,
): Promise<OmrSetSearchView> {
  const now = search.view();
  if (matches(now)) return Promise.resolve(now);
  return new Promise((resolve) => {
    const unsubscribe = search.subscribe(() => {
      const view = search.view();
      if (!matches(view)) return;
      unsubscribe();
      resolve(view);
    });
  });
}

function listed(hits: ReadonlyArray<OmrSetHit>): ReadonlyArray<readonly [string, string]> {
  return hits.map((hit) => [hit.number, hit.quality]);
}

it("browses a theme as soon as the More sets list loads, holds a query at loading until its search is built, then gives the hits a fully built index gives", async () => {
  const loader = await bundleLoader();
  const file = await loader.loadOmrSets(OMR_SETS_LOD);
  if (file === null) throw new Error("the shipped bundle has no More sets list");
  const query = LibraryQuery.parse("cargo train");
  const search = new OmrSetSearch(new OmrSetIndexSource(loader));

  search.open();
  await viewWhen(search, (view) => view.sets > 0);

  search.search(LibraryQuery.parse(""), NOTHING_IN_CATALOG, NINE_VOLT);
  const browsed = search.view();
  search.search(query, NOTHING_IN_CATALOG);
  const asked = search.view();
  const settled = await viewWhen(search, (view) => view.status !== "loading");
  const built = new OmrSetIndex(file).search(query, LIMIT, NOTHING_IN_CATALOG);

  expect({
    browsed: {
      status: browsed.status,
      browsing: browsed.browsing,
      nineVolt: browsed.hits.length > 0 && browsed.hits.every((hit) => hit.theme[1] === "9V"),
    },
    asked: { status: asked.status, hits: asked.hits.length },
    settled: { status: settled.status, total: settled.total, hits: listed(settled.hits) },
  }).toEqual({
    browsed: { status: "ready", browsing: true, nineVolt: true },
    asked: { status: "loading", hits: 0 },
    settled: { status: "ready", total: built.total, hits: listed(built.hits) },
  });
  expect(built.hits.length).toBeGreaterThan(0);
});
