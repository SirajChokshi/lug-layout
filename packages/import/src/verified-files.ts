import { AssetResponseError } from "@brr/catalog/asset-response-error";
import { contentAddressedFile, contentDigestOf } from "@brr/schema/bundle";
import type { FetchFunction } from "./ldraw-mirror.ts";

const TRAILING_SLASHES = /\/+$/u;
const HEX_RADIX = 16;
const HEX_PAIR = 2;
const RECENT_BUDGET_BYTES = 32 * 1024 * 1024;

export interface IByteCache {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}

export interface RecordStats {
  readonly fetched: number;
  readonly cached: number;
  readonly bytes: number;
}

export const NO_BYTE_CACHE: IByteCache = {
  get: async () => undefined,
  put: async () => undefined,
};

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
  return [...digest].map((byte) => byte.toString(HEX_RADIX).padStart(HEX_PAIR, "0")).join("");
}

export class VerifiedFiles {
  private readonly baseUrl: string;
  private fetched = 0;
  private cached = 0;
  private bytesRead = 0;
  private readonly recent = new Map<string, Promise<Uint8Array>>();
  private recentBytes = 0;

  constructor(
    baseUrl: string,
    private readonly fetchUrl: FetchFunction,
    private readonly cache: IByteCache,
  ) {
    this.baseUrl = baseUrl.replace(TRAILING_SLASHES, "");
  }

  async addressed(file: string): Promise<Uint8Array<ArrayBuffer>> {
    const known = this.recent.get(file);
    if (known !== undefined) {
      const bytes = await known;
      this.cached++;
      return bytes.slice();
    }
    const reading = this.readAddressed(file);
    this.recent.set(file, reading);
    try {
      const bytes = await reading;
      this.keepRecent(bytes.length);
      return bytes.slice();
    } catch (error) {
      this.recent.delete(file);
      throw error;
    }
  }

  keep(files: Iterable<readonly [string, Uint8Array]>): void {
    let added = 0;
    for (const [file, bytes] of files) {
      if (this.recent.has(file)) continue;
      this.recent.set(file, Promise.resolve(bytes));
      added += bytes.length;
    }
    this.keepRecent(added);
  }

  private keepRecent(added: number): void {
    this.recentBytes += added;
    if (this.recentBytes <= RECENT_BUDGET_BYTES) return;
    this.recent.clear();
    this.recentBytes = 0;
  }

  async restore(file: string): Promise<boolean> {
    const known = this.recent.get(file);
    if (known !== undefined)
      return known.then(
        () => true,
        () => false,
      );
    const digest = contentDigestOf(file);
    if (digest === null) return false;
    const hit = await this.cachedBytes(file, digest);
    if (hit === undefined) return false;
    if (!this.recent.has(file)) {
      this.recent.set(file, Promise.resolve(hit));
      this.keepRecent(hit.length);
    }
    return true;
  }

  private async cachedBytes(file: string, digest: string): Promise<Uint8Array | undefined> {
    const hit = await this.cache.get(file);
    return hit !== undefined && (await sha256Hex(hit)).startsWith(digest) ? hit : undefined;
  }

  private async readAddressed(file: string): Promise<Uint8Array> {
    const digest = contentDigestOf(file);
    if (digest === null) throw new Error(`${file} is not content-addressed`);
    const hit = await this.cachedBytes(file, digest);
    if (hit !== undefined) {
      this.cached++;
      return hit;
    }
    const bytes = await this.download(file);
    if (!(await sha256Hex(bytes)).startsWith(digest)) {
      throw new Error(`${file} differs from its content address`);
    }
    await this.cache.put(file, bytes);
    return bytes;
  }

  async kept(file: string): Promise<Uint8Array> {
    const digest = contentDigestOf(file);
    if (digest === null) return this.download(file);
    const hit = await this.cache.get(file);
    if (hit !== undefined && (await sha256Hex(hit)).startsWith(digest)) {
      this.cached++;
      return hit;
    }
    const bytes = await this.download(file);
    if ((await sha256Hex(bytes)).startsWith(digest)) await this.cache.put(file, bytes);
    return bytes;
  }

  async referenced(file: string, sha256: string): Promise<Uint8Array> {
    const digest = contentDigestOf(file);
    if (digest === null || !sha256.startsWith(digest)) {
      throw new Error(`${file} is not content-addressed by ${sha256}`);
    }
    const hit = await this.cache.get(file);
    if (hit !== undefined && (await sha256Hex(hit)) === sha256) {
      this.cached++;
      return hit;
    }
    const bytes = await this.download(file);
    if ((await sha256Hex(bytes)) !== sha256) throw new Error(`${file} differs from its SHA-256`);
    await this.cache.put(file, bytes);
    return bytes;
  }

  async pinned(file: string, sha256: string): Promise<Uint8Array | null> {
    const addressed = contentAddressedFile(file, sha256);
    const cached = await this.cache.get(addressed);
    if (cached !== undefined && (await sha256Hex(cached)) === sha256) {
      this.cached++;
      return cached;
    }
    const bytes = await this.download(addressed);
    if ((await sha256Hex(bytes)) !== sha256) return null;
    await this.cache.put(addressed, bytes);
    return bytes;
  }

  stats(): RecordStats {
    return { fetched: this.fetched, cached: this.cached, bytes: this.bytesRead };
  }

  private async download(file: string): Promise<Uint8Array> {
    const url = `${this.baseUrl}/${file}`;
    const response = await this.fetchUrl(url);
    if (!response.ok) throw new AssetResponseError(url, response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    this.fetched++;
    this.bytesRead += bytes.length;
    return bytes;
  }
}
