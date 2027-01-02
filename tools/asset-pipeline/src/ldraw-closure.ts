import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readTarGz } from "./catalog/tar.ts";
import { libraryPathIn } from "./library-files.ts";
import { parseLdraw, snapIncludeReferences, subfileReferences } from "./ldraw/parse.ts";

export interface LdrawFiles {
  read(paths: ReadonlyArray<string>): Promise<ReadonlyMap<string, Uint8Array>>;
}

export interface PinnedDirectory {
  readonly directory: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface BundleClosureRoots {
  readonly config: ReadonlyArray<string>;
  readonly references: ReadonlyArray<string>;
}

export interface ClosureFiles {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly connectivity: ReadonlyMap<string, Uint8Array>;
}

export interface AuditClosureFiles extends ClosureFiles {
  readonly absentParts: ReadonlyArray<string>;
}

export const SEARCH_DIRECTORIES = ["parts/", "p/"] as const;
const LOW_RESOLUTION_DIRECTORY = "p/8/";
const CONNECTIVITY_LICENSE = "LICENSE.md";

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function directoryFiles(directory: string): LdrawFiles {
  return {
    async read(paths) {
      const found = new Map<string, Uint8Array>();
      for (const path of paths) {
        const bytes = await readFile(join(directory, path)).catch(() => undefined);
        if (bytes !== undefined) found.set(path, bytes);
      }
      return found;
    },
  };
}

class ShadowPins {
  readonly files = new Map<string, Uint8Array>();
  private readonly shadow: LdrawFiles;
  private readonly patches: LdrawFiles;
  private readonly tried = new Set<string>();

  constructor(shadow: LdrawFiles, patches: LdrawFiles) {
    this.shadow = shadow;
    this.patches = patches;
  }

  async pin(paths: ReadonlyArray<string>): Promise<string[]> {
    const fresh = [...new Set(paths)].filter((path) => !this.tried.has(path));
    for (const path of fresh) this.tried.add(path);
    const found = await this.shadow.read(fresh);
    for (const [path, bytes] of found) this.files.set(path, bytes);
    const patched = await this.patches.read(fresh);
    return [...found.values(), ...patched.values()].flatMap((bytes) =>
      snapIncludeReferences(parseLdraw(text(bytes))),
    );
  }
}

interface Resolved {
  readonly path: string;
  readonly bytes: Uint8Array;
}

async function resolveAll(
  library: LdrawFiles,
  references: ReadonlyArray<string>,
): Promise<Map<string, Resolved>> {
  const found = await library.read(
    references.flatMap((reference) => SEARCH_DIRECTORIES.map((directory) => directory + reference)),
  );
  const resolved = new Map<string, Resolved>();
  for (const reference of references) {
    for (const directory of SEARCH_DIRECTORIES) {
      const bytes = found.get(directory + reference);
      if (bytes === undefined) continue;
      resolved.set(reference, { path: directory + reference, bytes });
      break;
    }
  }
  return resolved;
}

function unseen(references: ReadonlyArray<string>, seen: Set<string>): string[] {
  const next: string[] = [];
  for (const reference of references) {
    if (seen.has(reference)) continue;
    seen.add(reference);
    next.push(reference);
  }
  return next;
}

function hasLowResolution(path: string): boolean {
  return path.startsWith("p/") && !path.startsWith(LOW_RESOLUTION_DIRECTORY);
}

export async function bundleClosure(
  roots: BundleClosureRoots,
  library: LdrawFiles,
  shadow: LdrawFiles,
  patches: LdrawFiles,
): Promise<ClosureFiles> {
  const files = new Map<string, Uint8Array>();
  const pins = new ShadowPins(shadow, patches);
  await pins.pin([CONNECTIVITY_LICENSE]);
  const config = await library.read(roots.config);
  for (const path of roots.config) {
    const bytes = config.get(path);
    if (bytes === undefined) throw new Error(`missing config file ${path}`);
    files.set(path, bytes);
  }
  await pins.pin(roots.config);
  const seen = new Set<string>();
  let frontier = unseen(roots.references, seen);
  while (frontier.length > 0) {
    const resolved = await resolveAll(library, frontier);
    const stored: Resolved[] = frontier.map((reference) => {
      const found = resolved.get(reference);
      if (found === undefined) throw new Error(`unresolved LDraw reference ${reference}`);
      return found;
    });
    const lowResolution = stored
      .filter(({ path }) => hasLowResolution(path))
      .map(({ path }) => LOW_RESOLUTION_DIRECTORY + path.slice("p/".length));
    const low = await library.read(lowResolution);
    for (const path of lowResolution) {
      const bytes = low.get(path);
      if (bytes !== undefined) stored.push({ path, bytes });
    }
    for (const { path, bytes } of stored) files.set(path, bytes);
    frontier = unseen(
      [
        ...(await pins.pin(stored.map(({ path }) => path))),
        ...stored.flatMap(({ bytes }) => subfileReferences(parseLdraw(text(bytes)))),
      ],
      seen,
    );
  }
  return { files, connectivity: pins.files };
}

const NO_CONNECTIVITY: LdrawFiles = { read: async () => new Map() };

export async function geometryClosure(
  references: ReadonlyArray<string>,
  library: LdrawFiles,
): Promise<ReadonlyMap<string, Uint8Array>> {
  const roots = { config: [], references };
  return (await bundleClosure(roots, library, NO_CONNECTIVITY, NO_CONNECTIVITY)).files;
}

export async function auditClosure(
  seeds: ReadonlyArray<string>,
  vocabularySnaps: ReadonlyArray<string>,
  library: LdrawFiles,
  shadow: LdrawFiles,
): Promise<AuditClosureFiles> {
  const files = new Map<string, Uint8Array>();
  const absentParts: string[] = [];
  const pins = new ShadowPins(shadow, NO_CONNECTIVITY);
  await pins.pin([CONNECTIVITY_LICENSE]);
  const seedSet = new Set(seeds);
  const seen = new Set<string>();
  let frontier = unseen([...seeds, ...(await pins.pin(vocabularySnaps))], seen);
  while (frontier.length > 0) {
    const resolved = await resolveAll(library, frontier);
    const stored: Resolved[] = [];
    for (const reference of frontier) {
      const found = resolved.get(reference);
      if (found !== undefined) {
        stored.push(found);
        continue;
      }
      if (!seedSet.has(reference)) throw new Error(`unresolved LDraw reference ${reference}`);
      absentParts.push(reference.replace(/\.dat$/u, ""));
    }
    for (const { path, bytes } of stored) files.set(path, bytes);
    frontier = unseen(
      [
        ...(await pins.pin(stored.map(({ path }) => path))),
        ...stored.flatMap(({ bytes }) => subfileReferences(parseLdraw(text(bytes)))),
      ],
      seen,
    );
  }
  return { files, connectivity: pins.files, absentParts: absentParts.toSorted() };
}

export class RestoredFiles implements LdrawFiles {
  private readonly archive: string;
  private readonly root: string;
  private readonly pinned: ReadonlyArray<PinnedDirectory>;
  private listing: Set<string> | null = null;
  private readonly unpinned = new Map<string, Uint8Array>();

  constructor(archive: string, root: string, pinned: ReadonlyArray<PinnedDirectory>) {
    this.archive = archive;
    this.root = root;
    this.pinned = pinned;
  }

  async read(paths: ReadonlyArray<string>): Promise<ReadonlyMap<string, Uint8Array>> {
    const found = new Map<string, Uint8Array>();
    const wanted: string[] = [];
    for (const path of new Set(paths)) {
      const bytes = await this.pinnedBytes(path);
      if (bytes === undefined) wanted.push(path);
      else found.set(path, bytes);
    }
    if (wanted.length > 0) await this.load(wanted);
    for (const path of wanted) {
      const bytes = this.unpinned.get(path);
      if (bytes !== undefined) found.set(path, bytes);
    }
    return found;
  }

  private async pinnedBytes(path: string): Promise<Uint8Array | undefined> {
    for (const { directory, files } of this.pinned) {
      if (!Object.hasOwn(files, path)) continue;
      const bytes = await readFile(join(directory, path)).catch(() => undefined);
      if (bytes !== undefined) return bytes;
    }
    return undefined;
  }

  private async load(paths: ReadonlyArray<string>): Promise<void> {
    const missing = new Set(
      paths.filter(
        (path) => !this.unpinned.has(path) && (this.listing === null || this.listing.has(path)),
      ),
    );
    if (missing.size === 0) return;
    const listing = this.listing === null ? new Set<string>() : null;
    await readTarGz(
      this.archive,
      (entryPath) => {
        const path = libraryPathIn(entryPath, this.root);
        if (path === undefined) return false;
        listing?.add(path);
        return missing.has(path);
      },
      (entryPath, bytes) => {
        const path = libraryPathIn(entryPath, this.root);
        if (path !== undefined) this.unpinned.set(path, bytes);
      },
    );
    if (listing !== null) this.listing = listing;
  }
}

export function pinnedDirectory(
  directory: string,
  files: Readonly<Record<string, string>> | undefined,
): ReadonlyArray<PinnedDirectory> {
  return files === undefined ? [] : [{ directory, files }];
}
