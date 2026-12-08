import { ContainerModule, type Bind } from "inversify";
import {
  ASSET_CACHE_DATABASE_NAME,
  BAKE_CACHE_DATABASE_NAME,
  DEFAULT_ASSET_CACHE_BUDGET_BYTES,
  IndexedDbAssetCache,
} from "./asset-cache.ts";
import { isStorageEstimator } from "./storage-estimate.ts";
import {
  ASSET_CACHE,
  ASSET_CACHE_BUDGET,
  ASSET_CACHE_DATABASE,
  BAKE_CACHE,
  INDEXED_DB,
  STORAGE_ESTIMATE,
} from "./tokens.ts";

export function bindAssetCache(bind: Bind): void {
  bind(INDEXED_DB).toDynamicValue(() => globalThis.indexedDB);
  bind(ASSET_CACHE_BUDGET).toConstantValue(DEFAULT_ASSET_CACHE_BUDGET_BYTES);
  bind(STORAGE_ESTIMATE).toDynamicValue(() => {
    const storage: unknown = globalThis.navigator?.storage;
    return isStorageEstimator(storage) ? storage : null;
  });
  bind(ASSET_CACHE_DATABASE).toConstantValue(ASSET_CACHE_DATABASE_NAME);
  bind(ASSET_CACHE).to(IndexedDbAssetCache).inSingletonScope();
  bind(BAKE_CACHE)
    .toDynamicValue(
      (context) =>
        new IndexedDbAssetCache(
          context.get(INDEXED_DB),
          context.get(ASSET_CACHE_BUDGET),
          context.get(STORAGE_ESTIMATE),
          BAKE_CACHE_DATABASE_NAME,
        ),
    )
    .inSingletonScope();
}

export const assetCacheModule = new ContainerModule(({ bind }) => bindAssetCache(bind));
