import { inject, injectable } from "inversify";
import { STARTER_FILE_FETCH, STARTER_FILE_URLS } from "../tokens.ts";

export interface IStarterFiles {
  paths(): ReadonlyArray<string>;
  read(path: string): Promise<Uint8Array>;
  url(path: string): string | null;
}

@injectable()
export class FetchedStarterFiles implements IStarterFiles {
  constructor(
    @inject(STARTER_FILE_URLS) private readonly urls: ReadonlyMap<string, string>,
    @inject(STARTER_FILE_FETCH) private readonly fetchUrl: (url: string) => Promise<Response>,
  ) {}

  paths(): ReadonlyArray<string> {
    return [...this.urls.keys()];
  }

  async read(path: string): Promise<Uint8Array> {
    const url = this.url(path);
    if (url === null) throw new Error(`the app ships no starter file ${path}`);
    const response = await this.fetchUrl(url);
    if (!response.ok) throw new Error(`${path} can't be fetched: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  url(path: string): string | null {
    return this.urls.get(path) ?? null;
  }
}
