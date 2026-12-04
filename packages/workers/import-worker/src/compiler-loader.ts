import { BrickCompiler, type PostedCompiler } from "@brr/import";
import { injectable } from "inversify";

export interface LoadedCompiler {
  readonly compiler: BrickCompiler;
  readonly key: string;
}

export interface ICompilerLoader {
  use(posted: PostedCompiler): void;
  load(): Promise<LoadedCompiler>;
}

const NOT_POSTED = "the import worker was never given a compiler";

@injectable()
export class CompilerLoader implements ICompilerLoader {
  private posted: { readonly key: string; readonly loaded: Promise<LoadedCompiler> } | null = null;

  use({ module, key }: PostedCompiler): void {
    if (this.posted?.key === key) return;
    const loaded = Promise.resolve().then(() => ({ compiler: new BrickCompiler(module), key }));
    loaded.catch(() => undefined);
    this.posted = { key, loaded };
  }

  load(): Promise<LoadedCompiler> {
    return this.posted?.loaded ?? Promise.reject(new Error(NOT_POSTED));
  }
}
