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

export interface FreshBake {
  readonly key: string;
  readonly reply: Uint8Array;
}

export interface CachedBake {
  readonly outcome: BakeOutcome;
  readonly cached: boolean;
  readonly fresh: FreshBake | null;
}

export interface LookedUpBake {
  readonly key: string;
  readonly kept: BakeOutcome | null;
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
    const looked = await this.lookUp(compiler, request, library, records);
    return this.bakeLookedUp(looked, compiler, request, library, records);
  }

  async lookUp(
    compiler: BrickCompiler,
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
  ): Promise<LookedUpBake> {
    const key = await this.keyOf(request, library, records, compiler.donorTable());
    const stored = await this.cache.get(key);
    return { key, kept: stored === undefined ? null : storedBake(stored) };
  }

  bakeLookedUp(
    { key, kept }: LookedUpBake,
    compiler: BrickCompiler,
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
  ): CachedBake {
    if (kept !== null) return { outcome: kept, cached: true, fresh: null };
    const { outcome, reply } = compiler.bakeWithReply(request, library, records);
    return { outcome, cached: false, fresh: outcome.status === "baked" ? { key, reply } : null };
  }

  keep({ key, reply }: FreshBake): Promise<void> {
    return this.cache.put(key, reply);
  }

  private keyOf(
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
    donors: ReturnType<BrickCompiler["donorTable"]>,
  ): Promise<string> {
    const named = utf8.encode(JSON.stringify([this.compilerKey]));
    const identity = bakeIdentity(request, library, records, donors);
    const content = new Uint8Array(named.length + identity.length);
    content.set(named);
    content.set(identity, named.length);
    return sha256Hex(content).then((digest) => `${KEY_PREFIX}${digest}`);
  }
}
