export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

export function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", (event) =>
      reject(event.target instanceof IDBRequest ? event.target.error : transaction.error),
    );
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted")),
    );
  });
}

export interface StoreSpec {
  readonly name: string;
  readonly keyPath?: string;
  readonly indexes?: ReadonlyArray<string>;
}

const STORED_VERSION_IS_NEWER = "VersionError";

export class StoredByNewerVersion extends Error {
  constructor() {
    super(
      "a newer version of the editor has updated this browser's storage, so this tab can no longer save. Export the world (File menu, .brr.zip) and reload",
    );
  }
}

function openFailure(request: IDBOpenDBRequest): unknown {
  return request.error?.name === STORED_VERSION_IS_NEWER
    ? new StoredByNewerVersion()
    : request.error;
}

function upgradedStore(request: IDBOpenDBRequest, store: StoreSpec): IDBObjectStore {
  const db = request.result;
  if (db.objectStoreNames.contains(store.name)) {
    const upgrade = request.transaction;
    if (!upgrade) throw new Error(`no upgrade transaction while opening ${db.name}`);
    return upgrade.objectStore(store.name);
  }
  return store.keyPath === undefined
    ? db.createObjectStore(store.name)
    : db.createObjectStore(store.name, { keyPath: store.keyPath });
}

function upgradeBlockedText(name: string): string {
  return `another tab of the editor still has ${name} open from an older version, so this one can't update it. Close the editor's other tabs and reload`;
}

const ANSWER_DEADLINE_MS = 30_000;
const UNANSWERED = "this browser's storage for the site didn't answer";
const ANSWERS = ["upgradeneeded", "blocked", "success", "error"] as const;

function upgradeStores(request: IDBOpenDBRequest, stores: ReadonlyArray<StoreSpec>): void {
  for (const store of stores) {
    const upgraded = upgradedStore(request, store);
    for (const keyPath of store.indexes ?? []) {
      if (!upgraded.indexNames.contains(keyPath)) upgraded.createIndex(keyPath, keyPath);
    }
  }
}

function settledOpen(request: IDBOpenDBRequest, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let refused = false;
    const unanswered = setTimeout(() => {
      refused = true;
      reject(new Error(UNANSWERED));
    }, ANSWER_DEADLINE_MS);
    for (const answer of ANSWERS) {
      request.addEventListener(answer, () => clearTimeout(unanswered));
    }
    request.addEventListener("blocked", () => {
      refused = true;
      reject(new Error(upgradeBlockedText(name)));
    });
    request.addEventListener("success", () => {
      if (refused) request.result.close();
      else resolve(request.result);
    });
    request.addEventListener("error", () => reject(openFailure(request)));
  });
}

export function openDatabase(
  factory: IDBFactory,
  name: string,
  stores: ReadonlyArray<StoreSpec>,
  version = 1,
): Promise<IDBDatabase> {
  const request = factory.open(name, version);
  request.addEventListener("upgradeneeded", () => upgradeStores(request, stores));
  return settledOpen(request, name);
}

export async function openExistingDatabase(
  factory: IDBFactory,
  name: string,
  stores: ReadonlyArray<StoreSpec>,
  version: number,
): Promise<IDBDatabase | null> {
  const request = factory.open(name, version);
  let missing = false;
  request.addEventListener("upgradeneeded", (event) => {
    missing = event.oldVersion === 0;
    if (missing) request.transaction?.abort();
    else upgradeStores(request, stores);
  });
  try {
    return await settledOpen(request, name);
  } catch (error) {
    if (missing) return null;
    throw error;
  }
}

export async function openStoredDatabase(
  factory: IDBFactory,
  name: string,
): Promise<IDBDatabase | null> {
  const request = factory.open(name);
  let missing = false;
  request.addEventListener("upgradeneeded", () => {
    missing = true;
    request.transaction?.abort();
  });
  try {
    return await settledOpen(request, name);
  } catch (error) {
    if (missing) return null;
    throw error;
  }
}

export function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.addEventListener("blocked", () => resolve());
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
}
