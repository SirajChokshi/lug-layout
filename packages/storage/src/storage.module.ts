import { ContainerModule } from "inversify";
import { bindAssetCache } from "./asset-cache.module.ts";
import { IndexedDbClubLibraryRepository } from "./club-library-repository.ts";
import { IndexedDbImportCompactor } from "./import-compaction.ts";
import { IndexedDbOwnedPartsRepository } from "./owned-parts-repository.ts";
import { PersistenceRequests } from "./persistence-requests.ts";
import { isPersistentStorage } from "./persistent-storage.ts";
import { BrowserStoredData } from "./stored-data.ts";
import {
  CLUB_LIBRARY_REPOSITORY,
  IMPORT_COMPACTOR,
  OWNED_PARTS_REPOSITORY,
  PERSISTENCE_REQUESTS,
  PERSISTENT_STORAGE,
  STORED_DATA,
  WORLD_DELETIONS,
  WORLD_LOCKS,
  WORLD_REPOSITORY,
  WORLD_SAVES,
} from "./tokens.ts";
import { BroadcastWorldDeletions } from "./world-deletions.ts";
import { WebWorldLocks } from "./world-locks.ts";
import { IndexedDbWorldRepository } from "./world-repository.ts";
import { BroadcastWorldSaves } from "./world-saves.ts";

export const storageModule = new ContainerModule(({ bind }) => {
  bindAssetCache(bind);
  bind(PERSISTENT_STORAGE).toDynamicValue(() => {
    const storage: unknown = globalThis.navigator?.storage;
    return isPersistentStorage(storage) ? storage : null;
  });
  bind(PERSISTENCE_REQUESTS).to(PersistenceRequests).inSingletonScope();
  bind(WORLD_REPOSITORY).to(IndexedDbWorldRepository).inSingletonScope();
  bind(WORLD_LOCKS).to(WebWorldLocks).inSingletonScope();
  bind(WORLD_SAVES).to(BroadcastWorldSaves).inSingletonScope();
  bind(WORLD_DELETIONS).to(BroadcastWorldDeletions).inSingletonScope();
  bind(OWNED_PARTS_REPOSITORY).to(IndexedDbOwnedPartsRepository).inSingletonScope();
  bind(CLUB_LIBRARY_REPOSITORY).to(IndexedDbClubLibraryRepository).inSingletonScope();
  bind(STORED_DATA).to(BrowserStoredData).inSingletonScope();
  bind(IMPORT_COMPACTOR).to(IndexedDbImportCompactor).inSingletonScope();
});
