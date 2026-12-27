import type { ServiceIdentifier } from "inversify";
import type { IAssetCache } from "./asset-cache.ts";
import type { IClubLibraryRepository } from "./club-library-repository.ts";
import type { IImportCompactor } from "./import-compaction.ts";
import type { IOwnedPartsRepository } from "./owned-parts-repository.ts";
import type { IPersistenceRequests } from "./persistence-requests.ts";
import type { PersistentStorage } from "./persistent-storage.ts";
import type { IStoredData } from "./stored-data.ts";
import type { StorageEstimator } from "./storage-estimate.ts";
import type { IWorldDeletions } from "./world-deletions.ts";
import type { IWorldLocks } from "./world-locks.ts";
import type { IWorldRepository } from "./world-repository.ts";
import type { IWorldSaves } from "./world-saves.ts";

export const INDEXED_DB: ServiceIdentifier<IDBFactory> = Symbol.for("brr.storage.IndexedDb");
export const PERSISTENT_STORAGE: ServiceIdentifier<PersistentStorage | null> = Symbol.for(
  "brr.storage.PersistentStorage",
);
export const PERSISTENCE_REQUESTS: ServiceIdentifier<IPersistenceRequests> = Symbol.for(
  "brr.storage.PersistenceRequests",
);
export const WORLD_REPOSITORY: ServiceIdentifier<IWorldRepository> = Symbol.for(
  "brr.storage.WorldRepository",
);
export const WORLD_LOCKS: ServiceIdentifier<IWorldLocks> = Symbol.for("brr.storage.WorldLocks");
export const WORLD_SAVES: ServiceIdentifier<IWorldSaves> = Symbol.for("brr.storage.WorldSaves");
export const WORLD_DELETIONS: ServiceIdentifier<IWorldDeletions> = Symbol.for(
  "brr.storage.WorldDeletions",
);
export const OWNED_PARTS_REPOSITORY: ServiceIdentifier<IOwnedPartsRepository> = Symbol.for(
  "brr.storage.OwnedPartsRepository",
);
export const CLUB_LIBRARY_REPOSITORY: ServiceIdentifier<IClubLibraryRepository> = Symbol.for(
  "brr.storage.ClubLibraryRepository",
);
export const ASSET_CACHE_BUDGET: ServiceIdentifier<number> = Symbol.for(
  "brr.storage.AssetCacheBudget",
);
export const ASSET_CACHE_DATABASE: ServiceIdentifier<string> = Symbol.for(
  "brr.storage.AssetCacheDatabase",
);
export const ASSET_CACHE: ServiceIdentifier<IAssetCache> = Symbol.for("brr.storage.AssetCache");
export const BAKE_CACHE: ServiceIdentifier<IAssetCache> = Symbol.for("brr.storage.BakeCache");
export const STORAGE_ESTIMATE: ServiceIdentifier<StorageEstimator | null> = Symbol.for(
  "brr.storage.StorageEstimate",
);
export const IMPORT_COMPACTOR: ServiceIdentifier<IImportCompactor> = Symbol.for(
  "brr.storage.ImportCompactor",
);
export const STORED_DATA: ServiceIdentifier<IStoredData> = Symbol.for("brr.storage.StoredData");
