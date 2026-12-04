import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const ldrawLock = new URL("../../../../tools/asset-pipeline/ldraw.lock.json", import.meta.url);
const catalogRoot = new URL("../../../../.cache/catalog/", import.meta.url);
const LDRAW_ARCHIVE = "ldraw-library";
const runFile = promisify(execFile);

interface ArchivePin {
  readonly source: { readonly repo: string; readonly commit: string; readonly root: string };
  readonly files: Readonly<Record<string, string>>;
}

export interface LibraryArchive {
  readonly file: string;
  readonly root: string;
  readonly sha256: string;
}

export type ReadLibraryArchive = () => Promise<LibraryArchive>;

const testLibraryRoot = fileURLToPath(
  new URL("../../../../.cache/test-ldraw-library/", import.meta.url),
);
const STAGING_PREFIX = "staging-";
const RESTORE_ARCHIVE_HELP = "run pnpm --filter @brr/asset-pipeline restore-ldraw";

class MissingTestLibrary extends Error {}

export function missingTestLibrary(error: unknown): MissingTestLibrary | null {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof MissingTestLibrary) return cause;
  }
  return null;
}

async function present(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function removeOtherPins(library: string): Promise<void> {
  const root = dirname(library);
  for (const entry of await readdir(root)) {
    if (entry === basename(library) || entry.startsWith(STAGING_PREFIX)) continue;
    await rm(join(root, entry), { recursive: true, force: true });
  }
}

export async function extractLibraryArchive(
  archive: string,
  root: string,
  library: string,
): Promise<void> {
  if (await present(join(library, "parts"))) return;
  if (!(await present(archive))) {
    throw new MissingTestLibrary(
      `the pinned LDraw library archive ${archive} is missing: ${RESTORE_ARCHIVE_HELP}`,
    );
  }
  await mkdir(dirname(library), { recursive: true });
  const staging = await mkdtemp(join(dirname(library), STAGING_PREFIX));
  const removeStaging = () => rm(staging, { recursive: true, force: true });
  await runFile("tar", [
    "-xzf",
    archive,
    "-C",
    staging,
    `--strip-components=${root.split("/").length}`,
    `${root}/parts`,
    `${root}/p`,
  ]).catch(async (error: unknown) => {
    await removeStaging();
    throw error;
  });
  const renamed = await rename(staging, library).then(
    () => true,
    async () => {
      await removeStaging();
      return false;
    },
  );
  if (renamed) await removeOtherPins(library);
}

export const pinnedArchive: ReadLibraryArchive = async () => {
  const lock = JSON.parse(await readFile(ldrawLock, "utf8")) as {
    readonly catalog?: Readonly<Record<string, ArchivePin>>;
  };
  const pin = lock.catalog?.[LDRAW_ARCHIVE];
  const [file, sha256] = Object.entries(pin?.files ?? {})[0] ?? [];
  if (pin === undefined || file === undefined || sha256 === undefined) {
    throw new Error("ldraw.lock.json pins no LDraw library archive");
  }
  return {
    file: fileURLToPath(new URL(`${LDRAW_ARCHIVE}/${file}`, catalogRoot)),
    root: `${pin.source.repo.split("/").at(-1)}-${pin.source.commit}/${pin.source.root}`,
    sha256,
  };
};

const extractedLibraries = new Map<string, Promise<URL>>();

export function archiveLibrary({ file, root, sha256 }: LibraryArchive): Promise<URL> {
  const key = `${file}\u0000${sha256}`;
  let library = extractedLibraries.get(key);
  if (library === undefined) {
    const directory = join(testLibraryRoot, sha256);
    library = extractLibraryArchive(file, root, directory).then(() =>
      pathToFileURL(`${directory}/`),
    );
    extractedLibraries.set(key, library);
  }
  return library;
}

export async function extractPinnedLibrary(): Promise<void> {
  await archiveLibrary(await pinnedArchive()).catch((error: unknown) => {
    if (missingTestLibrary(error) === null) throw error;
  });
}
