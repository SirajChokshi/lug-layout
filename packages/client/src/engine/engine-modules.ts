import { inject, injectable } from "inversify";
import { ENGINE_MODULE_FETCH, ENGINE_MODULE_SOURCES } from "../tokens.ts";

export type EngineModuleSource =
  | { readonly url: string }
  | { readonly bytes: Uint8Array<ArrayBuffer> }
  | null;

export interface EngineModuleSources {
  readonly layout: EngineModuleSource;
  readonly compiler: EngineModuleSource;
  readonly sim: EngineModuleSource;
  readonly plan: EngineModuleSource;
}

export type EngineModuleName = keyof EngineModuleSources;

export const NO_ENGINE_MODULES: EngineModuleSources = {
  layout: null,
  compiler: null,
  sim: null,
  plan: null,
};

export interface IEngineModules {
  module(name: EngineModuleName): Promise<WebAssembly.Module | null>;
  digest(name: EngineModuleName): Promise<string | null>;
}

interface Compiled {
  readonly module: WebAssembly.Module;
  readonly sha256: string;
}

const FIRST_SERVER_ERROR = 500;

export class EngineModuleUnreachable extends Error {
  constructor(name: EngineModuleName, url: string, why: string) {
    super(`the ${name} module at ${url} couldn't be fetched: ${why}`);
    this.name = "EngineModuleUnreachable";
  }
}

function unreachable(name: EngineModuleName, url: string, error: unknown): EngineModuleUnreachable {
  return new EngineModuleUnreachable(
    name,
    url,
    error instanceof Error ? error.message : String(error),
  );
}

async function fetched(
  name: EngineModuleName,
  url: string,
  fetchUrl: (url: string) => Promise<Response>,
): Promise<ArrayBuffer> {
  const response = await fetchUrl(url).catch((error: unknown) => {
    throw unreachable(name, url, error);
  });
  if (response.status >= FIRST_SERVER_ERROR) {
    throw new EngineModuleUnreachable(name, url, `it answered ${response.status}`);
  }
  if (!response.ok) throw new Error(`the ${name} module at ${url} answered ${response.status}`);
  return response.arrayBuffer().catch((error: unknown) => {
    throw unreachable(name, url, error);
  });
}

async function sourceBytes(
  name: EngineModuleName,
  source: Exclude<EngineModuleSource, null>,
  fetchUrl: (url: string) => Promise<Response>,
): Promise<ArrayBuffer | Uint8Array<ArrayBuffer>> {
  return "bytes" in source ? source.bytes : fetched(name, source.url, fetchUrl);
}

async function compiled(
  name: EngineModuleName,
  source: EngineModuleSource,
  fetchUrl: (url: string) => Promise<Response>,
): Promise<Compiled | null> {
  if (source === null) return null;
  const bytes = await sourceBytes(name, source, fetchUrl);
  const [module, digest] = await Promise.all([
    WebAssembly.compile(bytes),
    crypto.subtle.digest("SHA-256", bytes),
  ]);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  return { module, sha256: sha256.join("") };
}

@injectable()
export class EngineModules implements IEngineModules {
  private readonly compiling = new Map<EngineModuleName, Promise<Compiled | null>>();

  constructor(
    @inject(ENGINE_MODULE_SOURCES) private readonly sources: EngineModuleSources,
    @inject(ENGINE_MODULE_FETCH) private readonly fetchUrl: (url: string) => Promise<Response>,
  ) {}

  module(name: EngineModuleName): Promise<WebAssembly.Module | null> {
    return this.compiledOf(name).then((built) => built?.module ?? null);
  }

  digest(name: EngineModuleName): Promise<string | null> {
    return this.compiledOf(name).then((built) => built?.sha256 ?? null);
  }

  private compiledOf(name: EngineModuleName): Promise<Compiled | null> {
    const known = this.compiling.get(name);
    if (known) return known;
    const built = compiled(name, this.sources[name], this.fetchUrl);
    this.compiling.set(name, built);
    built.catch(() => {
      if (this.compiling.get(name) === built) this.compiling.delete(name);
    });
    return built;
  }
}
