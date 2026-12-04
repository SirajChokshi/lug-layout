import { ContainerModule } from "inversify";
import { bindAssetCache } from "./asset-cache.module.ts";
import { IndexedDbImportCompactor } from "./import-compaction.ts";
import { IndexedDbOwnedPartsRepository } from "./owned-parts-repository.ts";
import { isPersistentStorage } from "./persistent-storage.ts";
import {
  IMPORT_COMPACTOR,
  OWNED_PARTS_REPOSITORY,
  PERSISTENT_STORAGE,
  WORLD_LOCKS,
  WORLD_REPOSITORY,
  WORLD_SAVES,
} from "./tokens.ts";
import { WebWorldLocks } from "./world-locks.ts";
import { IndexedDbWorldRepository } from "./world-repository.ts";
import { BroadcastWorldSaves } from "./world-saves.ts";

export const storageModule = new ContainerModule(({ bind }) => {
  bindAssetCache(bind);
  bind(PERSISTENT_STORAGE).toDynamicValue(() => {
    const storage: unknown = globalThis.navigator?.storage;
    return isPersistentStorage(storage) ? storage : null;
  });
  bind(WORLD_REPOSITORY).to(IndexedDbWorldRepository).inSingletonScope();
  bind(WORLD_LOCKS).to(WebWorldLocks).inSingletonScope();
  bind(WORLD_SAVES).to(BroadcastWorldSaves).inSingletonScope();
  bind(OWNED_PARTS_REPOSITORY).to(IndexedDbOwnedPartsRepository).inSingletonScope();
  bind(IMPORT_COMPACTOR).to(IndexedDbImportCompactor).inSingletonScope();
});
