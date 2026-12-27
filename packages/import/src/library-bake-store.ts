import {
  decodeCatalogPack,
  LIBRARY_BAKE_INDEX_FILE,
  LIBRARY_BAKE_PACK_LISTING,
  LibraryBakeBucket,
  LibraryBakeIndex,
  LibraryBakePack,
  libraryBakeBucket,
  RollingDiagnosticsFile,
  type LibraryBakePart,
  type PrimitiveConnectorTable,
  type RecordPackRef,
  type RollingDiagnosticsRef,
  type UnreadBandDiagnostic,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { sameSource, type FetchFunction, type MirrorSource } from "./ldraw-mirror.ts";
import { VerifiedFiles, type IByteCache, type RecordStats } from "./verified-files.ts";

export { NO_BYTE_CACHE, type IByteCache, type RecordStats } from "./verified-files.ts";

export interface PinnedRecords {
  readonly file: string;
  readonly sha256: string;
}

export interface RecordOptions {
  readonly source: MirrorSource;
  readonly studPrimitives: ReadonlyArray<string>;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly primitives: PrimitiveConnectorTable | null;
}

export interface IPartRecords {
  readonly key: string;
  lookup(
    partIds: ReadonlyArray<string>,
    options: RecordOptions,
  ): Promise<ReadonlyMap<string, LibraryBakePart>>;
  bytes(file: string): Promise<Uint8Array>;
  rollingDiagnostics(
    partIds: ReadonlyArray<string>,
  ): Promise<ReadonlyMap<string, ReadonlyArray<UnreadBandDiagnostic>>>;
  stats(): RecordStats;
}

interface ListedBucket {
  readonly parts: ReadonlyMap<string, LibraryBakePart>;
  readonly rollingDiagnostics: RollingDiagnosticsRef | null;
}

type ListedParts = ReadonlyMap<string, LibraryBakePart>;

const LEAST_WANTED_SHARE = 0.25;
const EMPTY_BUCKET: ListedBucket = { parts: new Map(), rollingDiagnostics: null };

function json(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

function sameList(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key) => Object.hasOwn(b, key) && sameValue(Reflect.get(a, key), Reflect.get(b, key)),
    )
  );
}

export class LibraryBakeStore implements IPartRecords {
  readonly key: string;
  private readonly files: VerifiedFiles;
  private index: Promise<LibraryBakeIndex | null> | null = null;
  private readonly packs = new Map<string, Promise<ListedParts | null>>();
  private readonly buckets = new Map<number, Promise<ListedBucket>>();

  constructor(
    baseUrl: string,
    private readonly pinned: PinnedRecords,
    fetchUrl: FetchFunction,
    cache: IByteCache,
  ) {
    this.key = pinned.sha256;
    this.files = new VerifiedFiles(baseUrl, fetchUrl, cache);
  }

  async lookup(
    partIds: ReadonlyArray<string>,
    options: RecordOptions,
  ): Promise<ReadonlyMap<string, LibraryBakePart>> {
    const index = await this.loadIndex();
    if (
      index === null ||
      !sameSource(index.source, options.source) ||
      !sameList(index.options.studPrimitives, options.studPrimitives) ||
      !sameList(index.options.unofficialAllowlist, options.unofficialAllowlist) ||
      !sameValue(index.options.primitives, options.primitives)
    ) {
      return new Map();
    }
    const wanted = new Set(partIds);
    const found = new Map<string, LibraryBakePart>();
    const packs = index.packs ?? [];
    await Promise.all(
      packs
        .filter((ref) => !this.packs.has(ref.file) && ref.parts.some((id) => wanted.has(id)))
        .map(async (ref) => {
          if (await this.files.restore(ref.file)) await this.pack(ref.file);
        }),
    );
    for (const parts of await Promise.all(this.packsFor(packs, wanted))) {
      for (const [id, part] of parts ?? []) if (wanted.delete(id)) found.set(id, part);
    }
    const buckets = [...new Set([...wanted].map(libraryBakeBucket))];
    const listed = await Promise.all(buckets.map((bucket) => this.bucket(index, bucket)));
    for (const { parts } of listed) {
      for (const [id, part] of parts) if (wanted.has(id)) found.set(id, part);
    }
    return found;
  }

  bytes(file: string): Promise<Uint8Array> {
    return this.files.addressed(file);
  }

  async rollingDiagnostics(
    partIds: ReadonlyArray<string>,
  ): Promise<ReadonlyMap<string, ReadonlyArray<UnreadBandDiagnostic>>> {
    const index = await this.loadIndex();
    const found = new Map<string, ReadonlyArray<UnreadBandDiagnostic>>();
    if (index === null) return found;
    const wanted = new Set(partIds);
    for (const bucket of new Set([...wanted].map(libraryBakeBucket))) {
      const { rollingDiagnostics } = await this.bucket(index, bucket);
      if (rollingDiagnostics === null) continue;
      const bytes = await this.files.referenced(rollingDiagnostics.file, rollingDiagnostics.sha256);
      const decoded = decode(RollingDiagnosticsFile, json(bytes));
      if (!decoded.ok)
        throw new Error(`${rollingDiagnostics.file} is not a rolling diagnostics file`);
      for (const [id, rows] of Object.entries(decoded.value.parts)) {
        if (wanted.has(id) && libraryBakeBucket(id) === bucket) found.set(id, rows);
      }
    }
    return found;
  }

  stats(): RecordStats {
    return this.files.stats();
  }

  private async loadIndex(): Promise<LibraryBakeIndex | null> {
    const loading = (this.index ??= this.readIndex().catch(() => null));
    const index = await loading;
    if (index === null && this.index === loading) this.index = null;
    return index;
  }

  private async readIndex(): Promise<LibraryBakeIndex | null> {
    if (this.pinned.file !== LIBRARY_BAKE_INDEX_FILE) return null;
    const bytes = await this.files.pinned(this.pinned.file, this.pinned.sha256);
    if (bytes === null) return null;
    const decoded = decode(LibraryBakeIndex, json(bytes));
    return decoded.ok ? decoded.value : null;
  }

  private packsFor(
    refs: ReadonlyArray<RecordPackRef>,
    partIds: ReadonlySet<string>,
  ): ReadonlyArray<Promise<ListedParts | null>> {
    const wanted = new Set(partIds);
    const chosen: Array<Promise<ListedParts | null>> = [];
    const held = ({ parts }: RecordPackRef) => parts.filter((id) => wanted.has(id));
    const take = (ref: RecordPackRef): void => {
      for (const id of ref.parts) wanted.delete(id);
      chosen.push(this.pack(ref.file));
    };
    for (const ref of refs) if (this.packs.has(ref.file) && held(ref).length > 0) take(ref);
    for (;;) {
      const [best] = refs
        .map((ref) => ({ ref, count: held(ref).length }))
        .filter(({ ref, count }) => count > 0 && count >= ref.parts.length * LEAST_WANTED_SHARE)
        .toSorted((a, b) => b.count - a.count || a.ref.parts.length - b.ref.parts.length);
      if (best === undefined) return chosen;
      take(best.ref);
    }
  }

  private pack(file: string): Promise<ListedParts | null> {
    let loading = this.packs.get(file);
    if (loading === undefined) {
      loading = this.readPack(file).catch(() => {
        this.packs.delete(file);
        return null;
      });
      this.packs.set(file, loading);
    }
    return loading;
  }

  private async readPack(file: string): Promise<ListedParts> {
    const files = decodedOrThrow(decodeCatalogPack(await this.files.addressed(file)), file);
    const listing = files.get(LIBRARY_BAKE_PACK_LISTING);
    if (listing === undefined) throw new Error(`${file} lists no parts`);
    const { parts } = decodedOrThrow(decode(LibraryBakePack, json(listing)), file);
    this.files.keep(files);
    return new Map(Object.entries(parts));
  }

  private bucket(index: LibraryBakeIndex, bucket: number): Promise<ListedBucket> {
    let loading = this.buckets.get(bucket);
    if (loading === undefined) {
      loading = this.readBucket(index, bucket).catch(() => {
        this.buckets.delete(bucket);
        return EMPTY_BUCKET;
      });
      this.buckets.set(bucket, loading);
    }
    return loading;
  }

  private async readBucket(index: LibraryBakeIndex, bucket: number): Promise<ListedBucket> {
    const file = index.buckets[bucket];
    if (file === undefined) return EMPTY_BUCKET;
    const decoded = decode(LibraryBakeBucket, json(await this.bytes(file)));
    if (!decoded.ok || decoded.value.bucket !== bucket) return EMPTY_BUCKET;
    return {
      parts: new Map(
        Object.entries(decoded.value.parts).filter(([id]) => libraryBakeBucket(id) === bucket),
      ),
      rollingDiagnostics: decoded.value.rollingDiagnostics ?? null,
    };
  }
}
