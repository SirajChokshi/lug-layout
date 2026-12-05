import { describe, expect, it } from "vitest";
import { importedFiles, libraryPicks, unpinnedLibraryPicks } from "./e2e-imports.ts";

const SOURCE = {
  kind: "github-mirror",
  repo: "ldraw/library",
  commit: "pinned",
  root: "",
} as const;
const LIBRARY_PARTS_SPEC = "tools/e2e/tests/library-parts.spec.ts";

describe("libraryPicks and unpinnedLibraryPicks", () => {
  it("name each part a spec picks from the part library that the lock pins in neither parts/ nor p/, once per spec, and never the picking helper's own definition", () => {
    const spec = [
      'import { libraryPart } from "./library-part.ts";',
      'const SIGNAL_MAST = libraryPart("4168");',
      'const TECHNIC_PIN = { part: libraryPart("3673"), color: 71 };',
      'const AGAIN = libraryPart("4168");',
      "export function libraryPart(number: string): LibraryPart {",
    ].join("\n");
    const lock = { source: SOURCE, files: { "parts/3673.dat": "0".repeat(64) } };

    expect(unpinnedLibraryPicks(lock, libraryPicks(LIBRARY_PARTS_SPEC, spec))).toEqual([
      `${LIBRARY_PARTS_SPEC} picks 4168 from the part library, but ldraw.lock.json doesn't pin 4168.dat; run fetch-ldraw`,
    ]);
  });

  it("refuse a pick whose part isn't written out in double quotes, since nothing could pin it", () => {
    expect(() =>
      libraryPicks(LIBRARY_PARTS_SPEC, "const picked = libraryPart(number);"),
    ).toThrowError(`${LIBRARY_PARTS_SPEC} calls libraryPart(number)`);
  });
});

describe("importedFiles", () => {
  it("names the committed LDraw files a spec imports by their repository path, and nothing else it reads", () => {
    const spec = [
      'const WAGONS = fileURLToPath(new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url));',
      'const MODULE = join(REPO_ROOT, "packages/import/test-data/terrain-module.ldr");',
      'const OWNED = new URL("../../../packages/test-fixtures/owned-parts.csv", import.meta.url);',
      "const BUILT = `../../../packages/test-fixtures/user-files/${name}`;",
    ].join("\n");

    expect(importedFiles(spec)).toEqual([
      "packages/import/test-data/my-container-and-tank-wagons.ldr",
      "packages/import/test-data/terrain-module.ldr",
    ]);
  });
});
