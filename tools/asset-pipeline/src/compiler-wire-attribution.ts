import { CONNECTIVITY_LICENSE } from "@brr/schema/bundle";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectivityLock } from "./fetch-ldraw.ts";
import { SHADOW_AUTHORS } from "./section-vocabulary.ts";

export const COMPILER_WIRE_DIRECTORY = join("packages", "test-fixtures", "compiler-wire");
const CORPUS_EXTENSION = ".json";
const CORPUS_AUTHOR = "Brick Railroad";
const CORPUS_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const SHADOW_PATCHES = "tools/asset-pipeline/shadow-patches";

export async function renderCompilerWireAttribution(
  repoRoot: string,
  connectivity: ConnectivityLock,
): Promise<string> {
  const files = (await readdir(join(repoRoot, COMPILER_WIRE_DIRECTORY)))
    .filter((name) => name.endsWith(CORPUS_EXTENSION))
    .toSorted();
  const { repo, commit } = connectivity.source;
  return [
    "## Compiler wire corpus",
    "",
    `The files in \`${COMPILER_WIRE_DIRECTORY}\` are written by \`pnpm wire-corpus\`. Each exchange file holds the request and reply headers of one exchange that \`crates/brick-compile-wasm/src/session_tests/wire_corpus.rs\` drives through the compiler, and carries what the compiler read or measured from its inputs: LDraw part headers and library paths, connector records, rolling surfaces and track ends, modified from LDraw by measuring them; the section sizes and connectivity derived from the LDCad Shadow Library; and the project shadow patches. \`protocol.json\` and \`host.json\` hold no headers: they pin, under the compiler protocol, the field paths the headers carry and the imports and exports of the built compiler modules.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| LDCad Shadow Library, github.com/${repo} at ${commit} | ${SHADOW_AUTHORS} | ${CONNECTIVITY_LICENSE} |`,
    `| Brick Railroad shadow patches, \`${SHADOW_PATCHES}\` | ${CORPUS_AUTHOR} | ${CONNECTIVITY_LICENSE} |`,
    `| \`packages/import/test-data/my-container-and-tank-wagons.ldr\`, \`packages/test-fixtures/bluebrick/synthetic-yard.bbm\` and the parts, models and maps \`wire_corpus.rs\` writes | ${CORPUS_AUTHOR} | ${CORPUS_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    ...files.map((name) => `| \`${join(COMPILER_WIRE_DIRECTORY, name)}\` |`),
    "",
  ].join("\n");
}
