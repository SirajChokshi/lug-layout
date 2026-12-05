import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { byCodePoints } from "./code-point-order.ts";
import { pinsReference, type InputLock, type UserFile } from "./fetch-ldraw.ts";

const SPEC_SOURCE = ".ts";
const LIBRARY_PICK = /(?<!function )\blibraryPart\(([^)]*)\)/gu;
const QUOTED_PART = /^"([^"\\]+)"$/u;
const IMPORTED_FILE = /["'`](?:\.\.\/)*(packages\/[^"'`\s]+\.(?:ldr|mpd))["'`]/gu;

export interface LibraryPick {
  readonly spec: string;
  readonly part: string;
}

export interface E2eImports {
  readonly picks: ReadonlyArray<LibraryPick>;
  readonly files: ReadonlyArray<UserFile>;
}

async function specSources(repoRoot: string, directory: string): Promise<string[]> {
  const entries = await readdir(join(repoRoot, directory), { withFileTypes: true });
  const sources: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) sources.push(...(await specSources(repoRoot, path)));
    else if (entry.name.endsWith(SPEC_SOURCE)) sources.push(path);
  }
  return sources.toSorted(byCodePoints);
}

export function libraryPicks(spec: string, source: string): LibraryPick[] {
  const picks = new Map<string, LibraryPick>();
  for (const [, argument = ""] of source.matchAll(LIBRARY_PICK)) {
    const part = QUOTED_PART.exec(argument.trim())?.[1];
    if (part === undefined) {
      throw new Error(
        `${spec} calls libraryPart(${argument}), not with a part number in double quotes, so fetch-ldraw can't tell which part to pin`,
      );
    }
    picks.set(part, { spec, part });
  }
  return [...picks.values()];
}

export function importedFiles(source: string): string[] {
  return [...source.matchAll(IMPORTED_FILE)].flatMap(([, path]) => (path ? [path] : []));
}

export async function readE2eImports(repoRoot: string, directory: string): Promise<E2eImports> {
  const picks: LibraryPick[] = [];
  const paths = new Set<string>();
  for (const spec of await specSources(repoRoot, directory)) {
    const source = await readFile(join(repoRoot, spec), "utf8");
    picks.push(...libraryPicks(spec, source));
    for (const path of importedFiles(source)) paths.add(path);
  }
  const files = await Promise.all(
    [...paths].toSorted(byCodePoints).map(async (path) => ({
      path,
      source: await readFile(join(repoRoot, path), "utf8"),
    })),
  );
  return { picks, files };
}

export function unpinnedLibraryPicks(lock: InputLock, picks: ReadonlyArray<LibraryPick>): string[] {
  return picks
    .filter(({ part }) => !pinsReference(lock, `${part}.dat`))
    .map(
      ({ spec, part }) =>
        `${spec} picks ${part} from the part library, but ldraw.lock.json doesn't pin ${part}.dat; run fetch-ldraw`,
    );
}
