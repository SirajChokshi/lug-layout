import { type PartFileCount, UNCOUNTED_FILES } from "./import-progress.ts";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import type { ILibraryListing, ListedFiles } from "./library-listing.ts";
import { NO_BYTE_CACHE, type IByteCache } from "./verified-files.ts";

export interface MirrorSource {
  readonly repo: string;
  readonly commit: string;
  readonly root: string;
}

export type FetchFunction = (url: string) => Promise<Response>;

export function sameSource(a: MirrorSource, b: MirrorSource): boolean {
  return a.repo === b.repo && a.commit === b.commit && a.root === b.root;
}

export interface MirrorStats {
  readonly requests: number;
  readonly found: number;
  readonly notFound: number;
  readonly bytes: number;
}

const GITHUB_RAW_BASE_URL = "https://raw.githubusercontent.com";
const HTTP_NOT_FOUND = 404;
const TRAILING_SLASHES = /\/+$/u;
const SEARCH_PREFIXES = ["p/8/", "parts/", "p/"] as const;
const UNPREFIXED_RANK = SEARCH_PREFIXES.length;
const SEGMENTS_NO_LIBRARY_FILE_HAS: ReadonlySet<string> = new Set(["", ".", ".."]);

function staysInTheLibrary(path: string): boolean {
  return !path.split("/").some((segment) => SEGMENTS_NO_LIBRARY_FILE_HAS.has(segment));
}

function searchRank(path: string): number {
  const rank = SEARCH_PREFIXES.findIndex((prefix) => path.startsWith(prefix));
  return rank < 0 ? UNPREFIXED_RANK : rank;
}

function referenceOf(path: string): string {
  const prefix = SEARCH_PREFIXES.find((candidate) => path.startsWith(candidate));
  return prefix ? path.slice(prefix.length) : path;
}

export interface Probe {
  readonly found: ReadonlyMap<string, string>;
  readonly absent: ReadonlyArray<string>;
  readonly failed?: ReadonlyArray<string>;
}

export class LdrawMirror {
  private requests = 0;
  private found = 0;
  private notFound = 0;
  private bytes = 0;
  private files: PartFileCount = UNCOUNTED_FILES;
  readonly baseUrl: string;

  constructor(
    readonly source: MirrorSource,
    private readonly fetchUrl: FetchFunction,
    baseUrl: string = GITHUB_RAW_BASE_URL,
    private readonly listing: ILibraryListing | null = null,
    private readonly cache: IByteCache = NO_BYTE_CACHE,
  ) {
    this.baseUrl = baseUrl.replace(TRAILING_SLASHES, "");
  }

  url(path: string): string {
    return `${this.baseUrl}/${this.pinnedPath(path).split("/").map(encodeURIComponent).join("/")}`;
  }

  private pinnedPath(path: string): string {
    return [this.source.repo, this.source.commit, this.source.root, path]
      .filter((segment) => segment !== "")
      .join("/");
  }

  countFilesIn(files: PartFileCount): void {
    this.files = files;
  }

  async file(path: string): Promise<string | undefined> {
    const progress = this.files;
    progress.asked(1);
    try {
      return await this.fetched(path);
    } finally {
      progress.settled();
    }
  }

  private async fetched(path: string): Promise<string | undefined> {
    if (this.listing !== null) {
      const listed = await this.listed(this.listing, path);
      if (!listed.files.has(path)) return undefined;
      const shipped = listed.texts.get(path);
      if (shipped !== undefined) return this.read(shipped);
    }
    const cacheKey = `ldraw-file/${this.pinnedPath(path)}`;
    if (!staysInTheLibrary(path)) return undefined;
    const kept = await this.cache.get(cacheKey);
    if (kept !== undefined) return this.read(new TextDecoder().decode(kept));
    const url = this.url(path);
    this.requests++;
    const response = await this.fetchUrl(url).catch((error: unknown) => {
      throw new PartLibraryUnanswered(path, error);
    });
    if (response.status === HTTP_NOT_FOUND && this.listing === null) {
      this.notFound++;
      return undefined;
    }
    if (!response.ok) {
      const failure = new Error(`GET ${url} failed with ${response.status}`);
      throw new PartLibraryUnserved(path, failure, response.status);
    }
    const text = await response.text().catch((error: unknown) => {
      throw new PartLibraryUnanswered(path, error);
    });
    await this.cache.put(cacheKey, new TextEncoder().encode(text));
    return this.read(text);
  }

  private read(text: string): string {
    this.found++;
    this.bytes += text.length;
    return text;
  }

  private async listed(listing: ILibraryListing, path: string): Promise<ListedFiles> {
    const listed = await listing.read().catch((error: unknown) => {
      throw new PartLibraryUnanswered(path, error);
    });
    if (!sameSource(listed.source, this.source)) {
      throw new PartLibraryUnanswered(
        path,
        new Error(`the library listing is of ${listed.source.repo}@${listed.source.commit}`),
      );
    }
    return listed;
  }

  async unlisted(paths: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
    if (this.listing === null) return [];
    const listed = await this.listing.read();
    if (!sameSource(listed.source, this.source)) return [];
    return paths.filter((path) => !listed.files.has(path));
  }

  async probe(
    paths: ReadonlyArray<string>,
    concurrency: number,
    optional: ReadonlySet<string> = new Set(),
  ): Promise<Probe> {
    const progress = this.files;
    const groups = new Map<string, string[]>();
    for (const path of paths) {
      const key = referenceOf(path);
      groups.set(key, [...(groups.get(key) ?? []), path]);
    }
    progress.asked(groups.size);
    const found = new Map<string, string>();
    const absent: string[] = [];
    const failed: string[] = [];
    const queue = [...groups.values()].map((group) =>
      group.toSorted((a, b) => searchRank(a) - searchRank(b)),
    );
    const worker = async (): Promise<void> => {
      for (let group = queue.shift(); group; group = queue.shift()) {
        for (const [index, path] of group.entries()) {
          let text: string | undefined;
          try {
            text = await this.fetched(path);
          } catch (error) {
            const remaining = group.slice(index);
            if (
              (error instanceof PartLibraryUnanswered || error instanceof PartLibraryUnserved) &&
              remaining.every((candidate) => optional.has(candidate))
            ) {
              failed.push(...remaining);
              break;
            }
            throw error;
          }
          if (text === undefined) {
            absent.push(path);
            continue;
          }
          found.set(path, text);
          break;
        }
        progress.settled();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
    return failed.length === 0 ? { found, absent } : { found, absent, failed };
  }

  stats(): MirrorStats {
    return {
      requests: this.requests,
      found: this.found,
      notFound: this.notFound,
      bytes: this.bytes,
    };
  }
}
