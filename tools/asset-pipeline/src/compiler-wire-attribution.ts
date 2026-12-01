import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectivityLock } from "./fetch-ldraw.ts";
import { PATCH_ATTRIBUTION, shadowLibraryAttribution } from "./library-connectors/assemble.ts";

export const COMPILER_WIRE_DIRECTORY = join("packages", "test-fixtures", "compiler-wire");
const EXCHANGE_EXTENSION = ".json";
const CORPUS_AUTHOR = "Brick Railroad";
const CORPUS_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";

export async function renderCompilerWireAttribution(
  repoRoot: string,
  connectivity: ConnectivityLock,
): Promise<string> {
  const exchanges = (await readdir(join(repoRoot, COMPILER_WIRE_DIRECTORY)))
    .filter((name) => name.endsWith(EXCHANGE_EXTENSION))
    .toSorted();
  const { repo, commit, root } = connectivity.source;
  const shadow = shadowLibraryAttribution({ kind: "github-archive", repo, commit, root });
  return [
    "## Compiler wire corpus",
    "",
    `The request and reply headers in \`${COMPILER_WIRE_DIRECTORY}\` are written by \`pnpm wire-corpus\` from the exchanges \`crates/brick-compile-wasm/src/wire_corpus.rs\` drives through the compiler. They carry what the compiler read or measured from its inputs: LDraw part headers and library paths, connector records, rolling surfaces and track ends, modified from LDraw by measuring them; the section sizes and connectivity derived from the LDCad Shadow Library; and the project shadow patches.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| ${shadow} | Roland Melkert and the LDCad Shadow Library contributors | CC BY-SA 4.0 |`,
    `| ${PATCH_ATTRIBUTION} | ${CORPUS_AUTHOR} | CC BY-SA 4.0 |`,
    `| \`packages/import/test-data/my-container-and-tank-wagons.ldr\`, \`packages/test-fixtures/bluebrick/synthetic-yard.bbm\` and the parts, models and maps \`wire_corpus.rs\` writes | ${CORPUS_AUTHOR} | ${CORPUS_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    ...exchanges.map((name) => `| \`${join(COMPILER_WIRE_DIRECTORY, name)}\` |`),
    "",
  ].join("\n");
}
