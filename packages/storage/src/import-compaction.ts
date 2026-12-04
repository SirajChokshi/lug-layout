import { inject, injectable } from "inversify";
import { requestResult, transactionDone } from "./indexed-db.ts";
import { INDEXED_DB } from "./tokens.ts";
import {
  contentSha256,
  IMPORT_DATABASE,
  IMPORT_STORE,
  storedImport,
  withImportDatabase,
} from "./world-repository.ts";

export interface ImportCompaction {
  readonly compacted: number;
  readonly mismatched: number;
  readonly freedBytes: number;
}

export interface IImportCompactor {
  compact(pause: () => Promise<void>): Promise<ImportCompaction>;
}

type RecordOutcome =
  | { readonly kind: "kept" }
  | { readonly kind: "mismatched" }
  | { readonly kind: "compacted"; readonly freedBytes: number };

const KEPT: RecordOutcome = { kind: "kept" };
const MISMATCHED: RecordOutcome = { kind: "mismatched" };

function sharesItsBuffer(bytes: Uint8Array): boolean {
  return bytes.buffer.byteLength !== bytes.byteLength;
}

@injectable()
export class IndexedDbImportCompactor implements IImportCompactor {
  constructor(@inject(INDEXED_DB) private readonly factory: IDBFactory) {}

  async compact(pause: () => Promise<void>): Promise<ImportCompaction> {
    if (!(await this.importsStored())) return { compacted: 0, mismatched: 0, freedBytes: 0 };
    return withImportDatabase(this.factory, async (db) => {
      db.addEventListener("versionchange", () => db.close());
      const keys = await requestResult(
        db.transaction(IMPORT_STORE).objectStore(IMPORT_STORE).getAllKeys(),
      );
      let compacted = 0;
      let mismatched = 0;
      let freedBytes = 0;
      for (const key of keys) {
        await pause();
        const outcome = await compactRecord(db, key);
        if (outcome.kind === "mismatched") mismatched++;
        if (outcome.kind === "compacted") {
          compacted++;
          freedBytes += outcome.freedBytes;
        }
      }
      return { compacted, mismatched, freedBytes };
    });
  }

  private async importsStored(): Promise<boolean> {
    if (typeof this.factory.databases !== "function") return true;
    const databases = await this.factory.databases();
    return databases.some((database) => database.name === IMPORT_DATABASE);
  }
}

async function compactRecord(db: IDBDatabase, key: IDBValidKey): Promise<RecordOutcome> {
  const stored = storedImport(
    await requestResult(db.transaction(IMPORT_STORE).objectStore(IMPORT_STORE).get(key)),
  );
  if (!stored || !sharesItsBuffer(stored.bytes)) return KEPT;
  const own = stored.bytes.slice();
  if ((await contentSha256(own)) !== stored.sha256) return MISMATCHED;
  const sharedBytes = stored.bytes.buffer.byteLength;
  const transaction = db.transaction(IMPORT_STORE, "readwrite");
  const done = transactionDone(transaction);
  const files = transaction.objectStore(IMPORT_STORE);
  const record = storedImport(await requestResult(files.get(key)));
  const unchanged =
    record !== null &&
    record.sha256 === stored.sha256 &&
    record.bytes.byteLength === own.byteLength &&
    sharesItsBuffer(record.bytes);
  if (unchanged) files.put({ ...record, bytes: own });
  await done;
  return unchanged ? { kind: "compacted", freedBytes: sharedBytes - own.byteLength } : KEPT;
}
