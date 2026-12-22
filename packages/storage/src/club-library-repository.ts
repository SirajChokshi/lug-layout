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

export interface IClubLibraryRepository {
  read(): Promise<Decoded<ClubLibraryRecord | null>>;
  bytes(sha256: string): Promise<Uint8Array | null>;
  write(record: ClubLibraryRecord, bytes: ReadonlyMap<string, Uint8Array>): Promise<void>;
  update(record: ClubLibraryRecord): Promise<void>;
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

  read(): Promise<Decoded<ClubLibraryRecord | null>> {
    return this.withClub(async (db) => {
      const stored: unknown = await requestResult(
        db.transaction(CLUB_INDEX).objectStore(CLUB_INDEX).get(CLUB_KEY),
      );
      if (stored === undefined) return { ok: true, value: null };
      return decode(ClubLibraryRecord, stored, "saved club library");
    });
  }

  bytes(sha256: string): Promise<Uint8Array | null> {
    return this.withClub(async (db) => {
      const value: unknown = await requestResult(
        db.transaction(CLUB_BYTES).objectStore(CLUB_BYTES).get(sha256),
      );
      return value instanceof Uint8Array ? value : null;
    });
  }

  async write(record: ClubLibraryRecord, bytes: ReadonlyMap<string, Uint8Array>): Promise<void> {
    await this.withClub(async (db) => {
      const transaction = db.transaction([CLUB_INDEX, CLUB_BYTES], "readwrite");
      transaction.objectStore(CLUB_INDEX).put(record, CLUB_KEY);
      const files = transaction.objectStore(CLUB_BYTES);
      files.clear();
      for (const [sha256, file] of bytes) files.put(file, sha256);
      await transactionDone(transaction);
    });
    this.storage?.persist().catch(() => false);
  }

  update(record: ClubLibraryRecord): Promise<void> {
    return this.withClub(async (db) => {
      const transaction = db.transaction(CLUB_INDEX, "readwrite");
      transaction.objectStore(CLUB_INDEX).put(record, CLUB_KEY);
      await transactionDone(transaction);
    });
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
