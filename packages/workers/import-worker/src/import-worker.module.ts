import { retryingFetch } from "@brr/catalog/asset-retry";
import {
  LINK_PROGRESS,
  LINK_PROGRESS_SHARE,
  linkProgressModule,
  watchedFetch,
} from "@brr/catalog/link-progress";
import { openLinkProgressBroadcast, type RpcPort } from "@brr/rpc";
import { assetCacheModule, BAKE_CACHE } from "@brr/storage";
import { ContainerModule } from "inversify";
import { BakeHelperRegistry } from "./bake-helper-registry.ts";
import { CompilerLoader } from "./compiler-loader.ts";
import { HeldWrites } from "./held-writes.ts";
import { ImportWorkerHost } from "./import-worker-host.ts";
import { ImportWorkerService } from "./import-worker-service.ts";
import {
  BAKE_HELPER_REGISTRY,
  BAKE_WRITES,
  COMPILER_LOADER,
  IMPORT_CLOCK,
  IMPORT_FETCH,
  IMPORT_PORT,
  IMPORT_WORKER_HOST,
  IMPORT_WORKER_SERVICE,
  PART_LIBRARY_FETCH,
} from "./tokens.ts";

const PART_LIBRARY_NETWORK_RETRIES = 1;

function importWorkerModule(port: RpcPort): ContainerModule {
  return new ContainerModule(({ bind }) => {
    bind(IMPORT_PORT).toConstantValue(port);
    bind(LINK_PROGRESS_SHARE).toDynamicValue(openLinkProgressBroadcast).inSingletonScope();
    bind(IMPORT_FETCH)
      .toDynamicValue((context) =>
        retryingFetch(
          watchedFetch((url, signal) => fetch(url, { signal }), context.get(LINK_PROGRESS)),
        ),
      )
      .inSingletonScope();
    bind(PART_LIBRARY_FETCH)
      .toDynamicValue((context) =>
        retryingFetch(
          watchedFetch((url, signal) => fetch(url, { signal }), context.get(LINK_PROGRESS)),
          PART_LIBRARY_NETWORK_RETRIES,
        ),
      )
      .inSingletonScope();
    bind(IMPORT_CLOCK).toConstantValue(() => performance.now());
    bind(COMPILER_LOADER).to(CompilerLoader).inSingletonScope();
    bind(BAKE_HELPER_REGISTRY).to(BakeHelperRegistry).inSingletonScope();
    bind(BAKE_WRITES)
      .toDynamicValue((context) => new HeldWrites(context.get(BAKE_CACHE)))
      .inSingletonScope();
    bind(IMPORT_WORKER_SERVICE).to(ImportWorkerService).inSingletonScope();
    bind(IMPORT_WORKER_HOST).to(ImportWorkerHost).inSingletonScope();
  });
}

export function importWorkerModules(port: RpcPort): ContainerModule[] {
  return [importWorkerModule(port), assetCacheModule, linkProgressModule];
}
