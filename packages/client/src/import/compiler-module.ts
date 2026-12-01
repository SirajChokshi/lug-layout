import type { PostedCompiler } from "@brr/import";
import { inject, injectable } from "inversify";
import { COMPILER_MODULE_SOURCE } from "../tokens.ts";

export type CompilerModuleSource = { readonly url: string } | { readonly bytes: Uint8Array };

export interface ICompilerModule {
  load(): Promise<PostedCompiler>;
}

const NO_COMPILER = "this app was composed without a compiler module";

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function compiled(source: CompilerModuleSource): Promise<PostedCompiler> {
  if ("bytes" in source) {
    const bytes = new Uint8Array(source.bytes);
    return { module: await WebAssembly.compile(bytes), key: await sha256Hex(bytes) };
  }
  const response = await fetch(source.url);
  if (!response.ok) throw new Error(`GET ${source.url} failed with ${response.status}`);
  return { module: await WebAssembly.compile(await response.arrayBuffer()), key: source.url };
}

@injectable()
export class CompilerModule implements ICompilerModule {
  private loading: Promise<PostedCompiler> | null = null;

  constructor(
    @inject(COMPILER_MODULE_SOURCE) private readonly source: CompilerModuleSource | null,
  ) {}

  load(): Promise<PostedCompiler> {
    if (this.source === null) return Promise.reject(new Error(NO_COMPILER));
    const loading = this.loading ?? compiled(this.source);
    if (this.loading === null) {
      this.loading = loading;
      loading.catch(() => {
        if (this.loading === loading) this.loading = null;
      });
    }
    return loading;
  }
}
