import { readFile } from "node:fs/promises";
import { declareOutsideParts } from "../import/in-thread-importer.test-support.ts";

export const STARTER_OUTSIDE_PARTS = "tools/asset-pipeline/starter-outside-parts.json";
const repoRoot = new URL("../../../../", import.meta.url);

export interface StarterImportParts {
  readonly file: string;
  readonly parts: ReadonlyArray<string>;
}

export async function recordedOutsideParts(
  world: string,
): Promise<ReadonlyArray<StarterImportParts>> {
  const record: unknown = JSON.parse(
    await readFile(new URL(STARTER_OUTSIDE_PARTS, repoRoot), "utf8"),
  );
  if (typeof record !== "object" || record === null) {
    throw new Error(`${STARTER_OUTSIDE_PARTS} records no starter imports`);
  }
  return Object.entries(record).flatMap(([path, parts]: [string, unknown]) => {
    if (!path.startsWith(`${world}/`)) return [];
    const named = Array.isArray(parts) ? parts.filter((part) => typeof part === "string") : [];
    if (!Array.isArray(parts) || named.length !== parts.length) {
      throw new Error(
        `${STARTER_OUTSIDE_PARTS} names ${path}'s outside parts as anything but text`,
      );
    }
    return [{ file: path.slice(path.lastIndexOf("/") + 1), parts: named }];
  });
}

export function declareStarterImports(imports: ReadonlyArray<StarterImportParts>): void {
  for (const { file, parts } of imports) declareOutsideParts(file, parts);
}

export async function declareStarterOutsideParts(world: string): Promise<void> {
  declareStarterImports(await recordedOutsideParts(world));
}
