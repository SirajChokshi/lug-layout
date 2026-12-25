import type { CatalogReader } from "./catalog-queries.ts";
import { CatalogRelease, ReleaseRow } from "@brr/schema/catalog-api";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { CURRENT_RELEASE_TABLE, RELEASES_TABLE } from "./release-schema.ts";

const RELEASE_MEMO_MS = 300_000;
const CURRENT_MEMO_MS = 30_000;
const KEPT_MISSES = 256;
const releaseColumns = Object.keys(ReleaseRow.entries)
  .map((column) => `r.${column}`)
  .join(", ");

interface Memo<T> {
  readonly value: T;
  readonly expires: number;
}

export class ReleaseDirectory {
  private readonly known = new Map<string, Memo<CatalogRelease>>();
  private readonly missExpiries = new Map<string, number>();
  private current: Memo<CatalogRelease | undefined> | undefined;

  async find(db: CatalogReader, id: string, now: number): Promise<CatalogRelease | undefined> {
    const memo = this.known.get(id);
    if (memo !== undefined && memo.expires > now) return memo.value;
    const missExpires = this.missExpiries.get(id);
    if (missExpires !== undefined && missExpires > now) return undefined;
    const row = await db
      .prepare(`SELECT ${releaseColumns} FROM ${RELEASES_TABLE} r WHERE r.id = ?1`)
      .bind(id)
      .first();
    if (row === null) {
      this.rememberMiss(id, now + CURRENT_MEMO_MS);
      return undefined;
    }
    const release = toRelease(row);
    this.known.set(id, { value: release, expires: now + RELEASE_MEMO_MS });
    return release;
  }

  async findCurrent(db: CatalogReader, now: number): Promise<CatalogRelease | undefined> {
    if (this.current !== undefined && this.current.expires > now) return this.current.value;
    const row = await db
      .prepare(
        `SELECT ${releaseColumns} FROM ${CURRENT_RELEASE_TABLE} c JOIN ${RELEASES_TABLE} r ON r.id = c.release_id WHERE c.slot = 'current'`,
      )
      .first();
    const release = row === null ? undefined : toRelease(row);
    this.current = { value: release, expires: now + CURRENT_MEMO_MS };
    return release;
  }

  private rememberMiss(id: string, expires: number): void {
    this.missExpiries.delete(id);
    this.missExpiries.set(id, expires);
    for (const oldest of this.missExpiries.keys()) {
      if (this.missExpiries.size <= KEPT_MISSES) return;
      this.missExpiries.delete(oldest);
    }
  }
}

function toRelease(row: unknown): CatalogRelease {
  return decodedOrThrow(decode(CatalogRelease, row), RELEASES_TABLE);
}
