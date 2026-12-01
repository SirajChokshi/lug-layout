import { inject, injectable } from "inversify";
import { ENGINE_MODULE_FETCH, ENGINE_MODULE_SOURCES } from "../tokens.ts";

export type EngineModuleSource =
  | { readonly url: string }
  | { readonly bytes: Uint8Array<ArrayBuffer> }
  | null;

export interface EngineModuleSources {
  readonly layout: EngineModuleSource;
  readonly compiler: EngineModuleSource;
}

export type EngineModuleName = keyof EngineModuleSources;

export const NO_ENGINE_MODULES: EngineModuleSources = { layout: null, compiler: null };

export interface IEngineModules {
  module(name: EngineModuleName): Promise<WebAssembly.Module | null>;
}

async function compiled(
  name: EngineModuleName,
  source: EngineModuleSource,
  fetchUrl: (url: string) => Promise<Response>,
) {
  if (source === null) return null;
  if ("bytes" in source) return WebAssembly.compile(source.bytes);
  const response = await fetchUrl(source.url);
  if (!response.ok) {
    throw new Error(`the ${name} module at ${source.url} answered ${response.status}`);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

@injectable()
export class EngineModules implements IEngineModules {
  private readonly compiling = new Map<EngineModuleName, Promise<WebAssembly.Module | null>>();

  constructor(
    @inject(ENGINE_MODULE_SOURCES) private readonly sources: EngineModuleSources,
    @inject(ENGINE_MODULE_FETCH) private readonly fetchUrl: (url: string) => Promise<Response>,
  ) {}

  module(name: EngineModuleName): Promise<WebAssembly.Module | null> {
    const known = this.compiling.get(name);
    if (known) return known;
    const module = compiled(name, this.sources[name], this.fetchUrl);
    this.compiling.set(name, module);
    module.catch(() => {
      if (this.compiling.get(name) === module) this.compiling.delete(name);
    });
    return module;
  }
}
