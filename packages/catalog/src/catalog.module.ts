import { ContainerModule } from "inversify";
import { HttpCatalogApi } from "./catalog-api-client.ts";
import { DEFAULT_FETCH_POOL_POLICY, FetchPool } from "./fetch-pool.ts";
import { HttpAssetFetcher, HttpPartBundleLoader } from "./http-part-bundle-loader.ts";
import { HttpLibraryPartCatalog } from "./library-part-catalog.ts";
import { bindLinkProgress } from "./link-progress/link-progress.module.ts";
import {
  CATALOG_API,
  FETCH_POOL,
  FETCH_POOL_POLICY,
  LIBRARY_PART_CATALOG,
  NETWORK_ASSET_FETCHER,
  PART_BUNDLE_LOADER,
} from "./tokens.ts";

export const catalogModule = new ContainerModule(({ bind }) => {
  bind(FETCH_POOL_POLICY).toConstantValue(DEFAULT_FETCH_POOL_POLICY);
  bind(FETCH_POOL)
    .toDynamicValue((context) => new FetchPool(context.get(FETCH_POOL_POLICY)))
    .inSingletonScope();
  bindLinkProgress(bind);
  bind(NETWORK_ASSET_FETCHER).to(HttpAssetFetcher).inSingletonScope();
  bind(PART_BUNDLE_LOADER).to(HttpPartBundleLoader).inSingletonScope();
  bind(CATALOG_API).to(HttpCatalogApi).inSingletonScope();
  bind(LIBRARY_PART_CATALOG).to(HttpLibraryPartCatalog).inSingletonScope();
});
