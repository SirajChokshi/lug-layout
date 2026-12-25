import {
  LIBRARY_FILES_FORMAT,
  packSortedPaths,
  type GithubMirror,
  type LibraryFilesFile,
} from "@brr/schema/bundle";
import { readTarGz } from "./catalog/tar.ts";
import { byCodePoints } from "./code-point-order.ts";

const LISTED_DIRECTORIES = ["parts/", "p/"] as const;
const LISTED_EXTENSION = ".dat";

export function libraryPathIn(entryPath: string, root: string): string | undefined {
  const inRepository = entryPath.slice(entryPath.indexOf("/") + 1);
  if (root === "") return inRepository;
  const prefix = `${root}/`;
  return inRepository.startsWith(prefix) ? inRepository.slice(prefix.length) : undefined;
}

function isListed(path: string): boolean {
  return (
    path.endsWith(LISTED_EXTENSION) &&
    LISTED_DIRECTORIES.some((directory) => path.startsWith(directory))
  );
}

export async function readLibraryPaths(
  archivePath: string,
  source: GithubMirror,
): Promise<ReadonlyArray<string>> {
  const files: string[] = [];
  await readTarGz(
    archivePath,
    (entryPath) => {
      const path = libraryPathIn(entryPath, source.root);
      if (path !== undefined && isListed(path)) files.push(path);
      return false;
    },
    () => undefined,
  );
  if (files.length === 0) {
    throw new Error(`${archivePath} has no .dat files under parts/ or p/ in ${source.root}/`);
  }
  return files.toSorted();
}

export function libraryFilesFile(
  source: GithubMirror,
  files: ReadonlyArray<string>,
  texts: ReadonlyMap<string, Uint8Array>,
): LibraryFilesFile {
  return {
    format: LIBRARY_FILES_FORMAT,
    source,
    files: packSortedPaths(files),
    texts: Object.fromEntries(
      [...texts]
        .toSorted(([a], [b]) => byCodePoints(a, b))
        .map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]),
    ),
  };
}
