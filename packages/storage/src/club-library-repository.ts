import { ClubLibraryRecord } from "@brr/schema/club-library";
import { decode, type Decoded } from "@brr/schema/decode";
import { inject, injectable } from "inversify";
import { openDatabase, requestResult, transactionDone } from "./indexed-db.ts";
import type { PersistentStorage } from "./persistent-storage.ts";
import { INDEXED_DB, PERSISTENCE_REQUESTS } from "./tokens.ts";

const CLUB_DATABASE = "brr-club-library";
const CLUB_INDEX = "library";
const CLUB_BYTES = "files";
const CLUB_KEY = "club";

export interface StoredClubLibrary {
  readonly record: ClubLibraryRecord;
  readonly bytes: ReadonlyMap<string, Uint8Array>;
}

export interface IClubLibraryRepository {
  read(): Promise<Decoded<StoredClubLibrary | null>>;
  write(library: StoredClubLibrary): Promise<void>;
  clear(): Promise<void>;
}

@injectable()
export class IndexedDbClubLibraryRepository implements IClubLibraryRepository {
  constructor(
    @inject(INDEXED_DB) private readonly factory: IDBFactory,
    @inject(PERSISTENCE_REQUESTS) private readonly storage: Pick<
      PersistentStorage,
      "persist"
    > | null,
  ) {}

  private async withClub<T>(use: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await openDatabase(this.factory, CLUB_DATABASE, [
      { name: CLUB_INDEX },
      { name: CLUB_BYTES },
    ]);
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  read(): Promise<Decoded<StoredClubLibrary | null>> {
    return this.withClub(async (db) => {
      const transaction = db.transaction([CLUB_INDEX, CLUB_BYTES]);
      const files = transaction.objectStore(CLUB_BYTES);
      const [stored, keys, values] = await Promise.all([
        requestResult(transaction.objectStore(CLUB_INDEX).get(CLUB_KEY)),
        requestResult(files.getAllKeys()),
        requestResult(files.getAll()),
      ]);
      if (stored === undefined) return { ok: true, value: null };
      const record = decode(ClubLibraryRecord, stored, "saved club library");
      if (!record.ok) return record;
      const bytes = new Map<string, Uint8Array>();
      keys.forEach((key, at) => {
        const value: unknown = values[at];
        if (typeof key === "string" && value instanceof Uint8Array) bytes.set(key, value);
      });
      return { ok: true, value: { record: record.value, bytes } };
    });
  }

  async write({ record, bytes }: StoredClubLibrary): Promise<void> {
    await this.withClub(async (db) => {
      const transaction = db.transaction([CLUB_INDEX, CLUB_BYTES], "readwrite");
      transaction.objectStore(CLUB_INDEX).put(record, CLUB_KEY);
      const files = transaction.objectStore(CLUB_BYTES);
      files.clear();
      for (const [sha256, file] of bytes) files.put(file.slice(), sha256);
      await transactionDone(transaction);
    });
    this.storage?.persist().catch(() => false);
  }

  clear(): Promise<void> {
    return this.withClub(async (db) => {
      const transaction = db.transaction([CLUB_INDEX, CLUB_BYTES], "readwrite");
      transaction.objectStore(CLUB_INDEX).clear();
      transaction.objectStore(CLUB_BYTES).clear();
      await transactionDone(transaction);
    });
  }
}
