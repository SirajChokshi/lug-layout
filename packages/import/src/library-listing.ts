import { LibraryFilesFile, unpackSortedPaths, type LibraryFilesRef } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import type { FetchFunction, MirrorSource } from "./ldraw-mirror.ts";
import { VerifiedFiles, type IByteCache } from "./verified-files.ts";

export interface LibraryFilesSource {
  readonly url: string;
  readonly pin: LibraryFilesRef;
}

export interface ListedFiles {
  readonly source: MirrorSource;
  readonly files: ReadonlySet<string>;
  readonly texts: ReadonlyMap<string, string>;
}

export interface ILibraryListing {
  read(): Promise<ListedFiles>;
}

export class LibraryListing implements ILibraryListing {
  private readonly files: VerifiedFiles;
  private listed: Promise<ListedFiles> | null = null;

  constructor(
    private readonly pin: LibraryFilesRef,
    url: string,
    fetchUrl: FetchFunction,
    cache: IByteCache,
  ) {
    this.files = new VerifiedFiles(url, fetchUrl, cache);
  }

  read(): Promise<ListedFiles> {
    const loading = (this.listed ??= this.load());
    return loading.catch((error: unknown) => {
      if (this.listed === loading) this.listed = null;
      throw error;
    });
  }

  private async load(): Promise<ListedFiles> {
    const { file, sha256 } = this.pin;
    const bytes = await this.files.referenced(file, sha256);
    const listing = decodedOrThrow(
      decode(LibraryFilesFile, JSON.parse(new TextDecoder().decode(bytes))),
      file,
    );
    return {
      source: listing.source,
      files: new Set(unpackSortedPaths(listing.files)),
      texts: new Map(Object.entries(listing.texts)),
    };
  }
}
