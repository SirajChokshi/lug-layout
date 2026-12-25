import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";

export const PINNED_LIBRARIES = [
  "../../../../.cache/ldraw/",
  "../../../../.cache/ldraw-audit/",
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

export function scratchLibrary(prefix: string, pinned: ReadonlyArray<string>) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, "parts", "s"), { recursive: true });
  mkdirSync(join(root, "p"));
  writeFileSync(
    join(root, "p", "head.dat"),
    ["0 Head top", "4 16 -1 0 -1 1 0 -1 1 0 1 -1 0 1"].join("\n"),
  );
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    library: () => new LdrawLibrary([root, ...pinned]),
    writePart: (name: string, title: string, lines: ReadonlyArray<string>): void =>
      writeFileSync(
        join(root, "parts", `${name}.dat`),
        [
          `0 ${title}`,
          `0 Name: ${name}.dat`,
          "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
          ...lines,
        ].join("\r\n"),
      ),
  };
}
