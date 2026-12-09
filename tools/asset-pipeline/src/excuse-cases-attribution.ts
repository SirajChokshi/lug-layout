import { CONNECTIVITY_LICENSE } from "@brr/schema/bundle";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectivityLock } from "./fetch-ldraw.ts";
import { SHADOW_AUTHORS } from "./section-vocabulary.ts";

const EXCUSE_CASES = join("packages", "test-fixtures", "excuse-cases.json");
const RECORDER = "packages/client/src/layout/excuse-cases.test-support.ts";
const CASES_AUTHOR = "Brick Railroad";
const CASES_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const SHADOW_PATCHES = "tools/asset-pipeline/shadow-patches";

export async function renderExcuseCasesAttribution(
  repoRoot: string,
  connectivity: ConnectivityLock,
): Promise<string> {
  await stat(join(repoRoot, EXCUSE_CASES));
  const { repo, commit } = connectivity.source;
  return [
    "## Excuse cases",
    "",
    `\`${EXCUSE_CASES}\` is written by \`pnpm --filter @brr/client record:excuse-cases\`, and \`crates/brick-layout-wasm/src/excuse_cases.rs\` replays it. Each entry is one call the placement search's kernel driver made to the layout module, with the words it staged and the answer the TypeScript excuses gave. The staged words carry what the editor derived from its models at load: cell volumes, part boxes, Technic holes and shafts, stud solids and connector origins, modified from LDraw by measuring them, and mate classes derived from the connector shapes.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| LDCad Shadow Library, github.com/${repo} at ${commit} | ${SHADOW_AUTHORS} | ${CONNECTIVITY_LICENSE} |`,
    `| Brick Railroad shadow patches, \`${SHADOW_PATCHES}\` | ${CASES_AUTHOR} | ${CONNECTIVITY_LICENSE} |`,
    `| \`packages/import/test-data/terrain-module.ldr\` and the users' files and generated models that \`${RECORDER}\` writes | ${CASES_AUTHOR} | ${CASES_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${EXCUSE_CASES}\` |`,
    "",
  ].join("\n");
}
