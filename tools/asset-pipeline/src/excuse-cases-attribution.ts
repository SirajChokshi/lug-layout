import { CONNECTIVITY_LICENSE } from "@brr/schema/bundle";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectivityLock } from "./fetch-ldraw.ts";
import { SHADOW_AUTHORS } from "./section-vocabulary.ts";

const EXCUSE_CASES = join("packages", "test-fixtures", "excuse-cases.json");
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
    `\`${EXCUSE_CASES}\` is a golden record, replayed by \`crates/brick-layout-wasm/src/excuse_cases.rs\`. It was recorded once, while the TypeScript excuses still existed, and can't be written again. Each entry is one call the placement search's kernel driver made to the layout module, with the words it staged and the answer the TypeScript excuses gave. The staged words carry what the editor derived from its models at load: cell volumes, part boxes, Technic holes and shafts, stud solids and connector origins, modified from LDraw by measuring them, and the snap shapes their connectors mate by.`,
    "",
    "When the layout module began building its own mate classes (#1571), the record's inputs were converted mechanically, not recorded again. Each of its 12 uploads of TypeScript class tables became a staging of the snap shapes those classes stand for into the module's shape mirror, and each body's connectors name their shape and gender instead of a class. The conversion was checked before it was committed: the staged shapes rebuild every uploaded table word for word, pair for pair and range for range, through the module's own mate classes, the module numbers every body connector with its recorded class, and every other call is unchanged. The TypeScript excuses' answers are untouched.",
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| LDCad Shadow Library, github.com/${repo} at ${commit} | ${SHADOW_AUTHORS} | ${CONNECTIVITY_LICENSE} |`,
    `| Brick Railroad shadow patches, \`${SHADOW_PATCHES}\` | ${CASES_AUTHOR} | ${CONNECTIVITY_LICENSE} |`,
    `| \`packages/import/test-data/terrain-module.ldr\` and the users' files and generated models the recording wrote | ${CASES_AUTHOR} | ${CASES_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${EXCUSE_CASES}\` |`,
    "",
  ].join("\n");
}
