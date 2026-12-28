import { stat } from "node:fs/promises";
import { join } from "node:path";

const ROAD_PARITY_ANSWERS = join(
  "packages",
  "test-fixtures",
  "road-parity",
  "typescript-road-answers.json.gz",
);
const REPLAYED_BY = "packages/client/src/edit/editor.test.ts";
const RUNS_AUTHOR = "lug-layout tests";
const RUNS_LICENSE = "(no !LICENSE line)";

export async function renderRoadParityAttribution(repoRoot: string): Promise<string> {
  await stat(join(repoRoot, ROAD_PARITY_ANSWERS));
  return [
    "## Road parity answers",
    "",
    `\`${ROAD_PARITY_ANSWERS}\` is a golden record, replayed by the road parity runs in \`${REPLAYED_BY}\`. It was recorded once, while the TypeScript road snap, road network and lift cover still existed (#1578's screening), and can't be written again. It holds 9 seeded runs, 330 steps in all: in each step the editor holds a palette road plate, a user's road file or a user's bricks, turns it, hovers it at a stud, and clicks, undoes or only hovers, and the record keeps what the editor showed and held afterwards (the settled hover, the road snap, the refusal, the placements and the road report). Its six lift runs were dropped when a lifting click began laying plates around the model, which the TypeScript lift cover never did. Its refusals in 37 steps of seeds 1, 2, 4, 6 and 8 were edited when a refused plate swap began naming what stops it (the locked layer, or the laid track a model would cross), and its refusals in the steps of seeds 5 and 8 that named a stranded part were edited when a refused plate swap began naming the plate it would replace and what to move; no placement, snap, road report or pose changed. The road plates' names in 124 steps of all nine seeds were edited when a plate's colour began to be written in words (\`Dark_Bluish_Grey\` became \`Dark Bluish Grey\`), and nothing else in those steps changed. Its answers in 31 steps of seeds 1, 4, 5 and 7 were replaced with the editor's own when a flat piece refused at the cursor began settling on a near pose that fits: 5 of those steps are hovers that settle now, and the rest follow in a world those steps' clicks changed. The part names in 330 strings, in 151 steps of all nine seeds, were rewritten when a placed part's name began to read "32 × 32" where the LDraw title has "32 x 32": the same rewrite turns every old name into the editor's own, and nothing else in the record differs. The record is gzipped JSON, \`{ road: [{ seed, span, answers }] }\`. What the hovers read was derived from LDraw parts by the editor: road cells, part boxes and connectors, modified from LDraw by measuring them.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| The users' road files and bricks the runs import, written inline in \`${REPLAYED_BY}\` | ${RUNS_AUTHOR} | ${RUNS_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${ROAD_PARITY_ANSWERS}\` |`,
    "",
  ].join("\n");
}
