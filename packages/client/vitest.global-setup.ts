import { extractPinnedLibrary } from "./src/import/ldraw-library-archive.test-support.ts";

export async function setup(): Promise<void> {
  await extractPinnedLibrary();
}
