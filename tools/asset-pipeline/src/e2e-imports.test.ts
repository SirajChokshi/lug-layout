import { describe, expect, it } from "vitest";
import {
  specImports,
  unpinnedLibraryPicks,
  unpinnedWrittenNames,
  writtenLibraryReferences,
} from "./e2e-imports.ts";

const SOURCE = {
  kind: "github-mirror",
  repo: "ldraw/library",
  commit: "pinned",
  root: "",
} as const;
const SPEC = "tools/e2e/tests/library-parts.spec.ts";
const PICK_IMPORT = 'import { libraryPart } from "./library-part.ts";';
const NOT_A_DEFINITION = false;

function pinning(...paths: ReadonlyArray<string>) {
  return { source: SOURCE, files: Object.fromEntries(paths.map((path) => [path, "0".repeat(64)])) };
}

describe("specImports' library picks", () => {
  it('takes each libraryPart("<number>") a spec writes, and unpinnedLibraryPicks names, with its line, each one the lock pins in neither parts/ nor p/', () => {
    const spec = [
      PICK_IMPORT,
      'const SIGNAL_MAST = libraryPart("4168");',
      'const TECHNIC_PIN = { part: libraryPart("3673"), color: 71 };',
    ].join("\n");
    const found = specImports(SPEC, spec, NOT_A_DEFINITION);

    expect(found.refused).toEqual([]);
    expect(unpinnedLibraryPicks(pinning("parts/3673.dat"), found.picks)).toEqual([
      `${SPEC}:2 picks 4168 from the part library, but ldraw.lock.json doesn't pin 4168.dat; run fetch-ldraw`,
    ]);
  });

  it("accepts libraryPart's own definition only in the module that defines it", () => {
    const definition =
      "export function libraryPart(number: string): LibraryPart {\n  return number;\n}";

    expect(specImports("tools/e2e/tests/library-part.ts", definition, true).refused).toEqual([]);
    expect(specImports(SPEC, definition, NOT_A_DEFINITION).refused).toEqual([
      expect.stringContaining(
        `${SPEC}:1 uses libraryPart other than as libraryPart("<part number>")`,
      ),
    ]);
  });

  it.each([
    ["mapped over a list", `${PICK_IMPORT}\nconst parts = ["4073"].map(libraryPart);`, 2],
    ["imported under another name", 'import { libraryPart as pick } from "./library-part.ts";', 1],
    ["re-exported by name", 'export { libraryPart } from "./library-part.ts";', 1],
    ["re-exported wholesale", 'export * from "./library-part.ts";', 1],
    ["read off a namespace import", 'import * as parts from "./library-part.ts";', 1],
    [
      "destructured from a dynamic import",
      'const { libraryPart: pick } = await import("./library-part.ts");',
      1,
    ],
    ["held in a variable", `${PICK_IMPORT}\nconst pick = libraryPart;\npick("4073");`, 2],
    ["called with a variable", `${PICK_IMPORT}\nconst picked = libraryPart(number);`, 2],
    ["called with a template literal", `${PICK_IMPORT}\nconst picked = libraryPart(\`4073\`);`, 2],
    [
      "called inside a template expression, past a regex full of quotes",
      `${PICK_IMPORT}\nconst QUOTES = /["'\`]/u;\nconst label = \`\${[{ at: 1 }][0]?.at} \${libraryPart(number).number}\`;`,
      3,
    ],
  ])("refuses libraryPart %s, naming the file and line", (_, spec, line) => {
    expect(specImports(SPEC, spec, NOT_A_DEFINITION).refused).toContainEqual(
      expect.stringMatching(new RegExp(`^${SPEC}:${line} `, "u")),
    );
  });
});

describe("specImports' written LDraw", () => {
  it("names each LDraw library file a spec writes that the lock doesn't pin, and never the user's own parts, a section the text defines, a name built at run time, or a regex", () => {
    const spec = [
      "const lines = [",
      '  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",',
      "  `1 16 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 4168.dat`,",
      '  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 S\\\\3005s01.dat",',
      '  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 own-stud.dat",',
      '  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3062b.dat",',
      '  "0 FILE 3062b.dat",',
      "  `1 16 0 0 0 1 0 0 0 1 0 0 0 1 ${prefix}3004.dat`,",
      "];",
      "const STUD = /stud\\.dat/u;",
    ].join("\n");
    const library = new Set([
      "parts/3001.dat",
      "parts/4168.dat",
      "parts/s/3005s01.dat",
      "parts/3062b.dat",
      "parts/3004.dat",
      "p/stud.dat",
    ]);
    const found = specImports(SPEC, spec, NOT_A_DEFINITION);

    expect(unpinnedWrittenNames(pinning("parts/3001.dat"), found.written, library)).toEqual([
      `${SPEC}:3 writes 4168.dat, which the LDraw library has as parts/4168.dat, but ldraw.lock.json doesn't pin it; run fetch-ldraw`,
      `${SPEC}:4 writes s/3005s01.dat, which the LDraw library has as parts/s/3005s01.dat, but ldraw.lock.json doesn't pin it; run fetch-ldraw`,
    ]);
    expect(writtenLibraryReferences(found.written, library)).toEqual([
      "3001.dat",
      "4168.dat",
      "s/3005s01.dat",
    ]);
  });

  it.each([
    ["a division after a postfix ++", 'const a = i++ / 2; add("3001.dat"); half(1 / 2);'],
    ["a division after a non-null !", 'const a = size! / 2; add("3001.dat"); half(1 / 2);'],
    ["a division after a call", 'const a = f(1) / 2; add("3001.dat"); half(1 / 2);'],
    ["a division after a member named like a keyword", 'a.of / 2; add("3001.dat"); half(1 / 2);'],
    ["a regex after an if's condition", 'if (ok) /["]/u.test(line); add("3001.dat");'],
    [
      "a regex after a for await's head",
      'for await (const a of b) /["]/u.test(a); add("3001.dat");',
    ],
    [
      "a regex that starts a statement after a block",
      'if (ok) {}\n/["]/u.test(line); add("3001.dat");',
    ],
  ])("reads the names past %s", (_, spec) => {
    expect(specImports(SPEC, spec, NOT_A_DEFINITION).written.map(({ name }) => name)).toEqual([
      "3001.dat",
    ]);
  });
});

describe("specImports' imported files", () => {
  it("names the committed LDraw files a spec imports by their repository path, and nothing else it reads", () => {
    const spec = [
      'const WAGONS = fileURLToPath(new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url));',
      'const MODULE = join(REPO_ROOT, "packages/import/test-data/terrain-module.ldr");',
      'const OWNED = new URL("../../../packages/test-fixtures/owned-parts.csv", import.meta.url);',
      "const BUILT = `../../../packages/test-fixtures/user-files/${name}`;",
    ].join("\n");

    expect(specImports(SPEC, spec, NOT_A_DEFINITION).files).toEqual([
      "packages/import/test-data/my-container-and-tank-wagons.ldr",
      "packages/import/test-data/terrain-module.ldr",
    ]);
  });
});
