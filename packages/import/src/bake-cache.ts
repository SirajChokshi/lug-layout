import {
  bakeIdentity,
  storedBake,
  type BakeOutcome,
  type BakeRequest,
  type BrickCompiler,
  type LibraryFiles,
  type RecordFiles,
} from "./brick-compiler.ts";
import { sha256Hex, type IByteCache } from "./verified-files.ts";

const KEY_PREFIX = "bake/";
const utf8 = new TextEncoder();

export interface CachedBake {
  readonly outcome: BakeOutcome;
  readonly cached: boolean;
}

export class BakeCache {
  constructor(
    private readonly compilerKey: string,
    private readonly cache: IByteCache,
  ) {}

  async bake(
    compiler: BrickCompiler,
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
  ): Promise<CachedBake> {
    const key = await this.keyOf(request, library, records);
    const stored = await this.cache.get(key);
    const kept = stored === undefined ? null : storedBake(stored);
    if (kept !== null) return { outcome: kept, cached: true };
    const { outcome, reply } = compiler.bakeWithReply(request, library, records);
    if (outcome.status === "baked") await this.cache.put(key, reply);
    return { outcome, cached: false };
  }

  private keyOf(
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
  ): Promise<string> {
    const named = utf8.encode(JSON.stringify([this.compilerKey]));
    const identity = bakeIdentity(request, library, records);
    const content = new Uint8Array(named.length + identity.length);
    content.set(named);
    content.set(identity, named.length);
    return sha256Hex(content).then((digest) => `${KEY_PREFIX}${digest}`);
  }
}
