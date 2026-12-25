import { LIBRARY_FILES_FORMAT, type GithubMirror, type LibraryFilesFile } from "@brr/schema/bundle";
import { readTarGz } from "./catalog/tar.ts";

export const SEARCH_DIRECTORIES = ["parts/", "p/"] as const;
const LISTED_EXTENSION = ".dat";

export function libraryPathIn(entryPath: string, root: string): string | undefined {
  const slash = entryPath.indexOf("/");
  if (slash < 0) return undefined;
  const inRepository = entryPath.slice(slash + 1);
  if (root === "") return inRepository;
  const prefix = `${root}/`;
  return inRepository.startsWith(prefix) ? inRepository.slice(prefix.length) : undefined;
}

function isListed(path: string): boolean {
  return (
    path.endsWith(LISTED_EXTENSION) &&
    SEARCH_DIRECTORIES.some((directory) => path.startsWith(directory))
  );
}

export async function readLibraryFiles(
  archivePath: string,
  source: GithubMirror,
): Promise<LibraryFilesFile> {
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
  return {
    format: LIBRARY_FILES_FORMAT,
    source,
    files: files.toSorted(),
  };
}
