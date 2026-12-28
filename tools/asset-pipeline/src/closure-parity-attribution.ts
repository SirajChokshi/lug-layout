import { stat } from "node:fs/promises";
import { join } from "node:path";

const CLOSURE_ANSWERS = join(
  "packages",
  "test-fixtures",
  "track-drawing",
  "typescript-closure-answers.json.gz",
);
const REPLAYED_BY = "packages/client/src/edit/smart-track.test.ts";
const STROKE_CORPUS = "packages/client/src/edit/stroke-corpus.test-support.ts";
const USERS_DOUBLE_LINE = "packages/import/test-data/my-twin-line-yard.ldr";
const DOUBLE_LINE_AUTHOR = "Brick Railroad tests";
const USERS_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";

export async function renderClosureParityAttribution(repoRoot: string): Promise<string> {
  await stat(join(repoRoot, CLOSURE_ANSWERS));
  await stat(join(repoRoot, USERS_DOUBLE_LINE));
  return [
    "## Closure parity answers",
    "",
    `\`${CLOSURE_ANSWERS}\` is a golden record, replayed by \`${REPLAYED_BY}\`. It was first recorded on main at 6869a3e0 while the TypeScript clear-closure search still joined drawn strokes and Smart track runs (the test's record mode, in the first commit of the pull request that removed it). It was recorded again when Smart track began to keep the run a stroke draws up to laid track where no switch or crossing fits: only strokes that had laid nothing as blocked changed, each now laying that run and stopping short there. It was rewritten for #1692, where strokes that had laid nothing now lay a switch on the stroke's side, and again when an unfinished Smart branch stopped leaving its switch and stub. It was rewritten when Smart's lead runs began trying the whole-closure fallback: two strokes that had crossed a line 16 studs off their target now cross it in line with the target. It was recorded again when a stroke that finds no exact join began to show the run it followed as the ghost of where it could join exactly: only the ghosts of strokes that found no exact join changed. It was recorded again when a stroke that began on open ground began to lay its run back from the end it reaches: two strokes that had laid nothing now join that end. It was recorded again when a pointer that goes back along its own stroke began to shorten that stroke: only strokes that turn back by 135° or more changed, 53 of 307. It was recorded again when a stroke that turns tighter than the track's curves began to be followed round and back to the drawing: only strokes with a corner of 54° or more within one piece's length changed, 23 of 307, and five of those, which run back into track they can't cross, lay nothing. It was recorded again when the closure search began to know the last twelve pieces to an end exactly: only strokes whose closure the search finds changed, each now closing with no more pieces than before. It holds every blueprint of each track system the bundle draws, at four sizes and both hands, and the strokes a standalone track drawing draws with Smart track on: every stroke of \`${STROKE_CORPUS}\` on its layout, and aimed and seeded strokes on a line at the world's edge, runs of straights whose ℤ[ζ₁₆] coefficients pass int32 and exact doubles (Pell convergents of √2), a user's own double line laid as track, laid reversing-loop, passing-siding and double-oval blueprints, and a comb of short lines. For each stroke it keeps what the drawing showed and laid: the route's pieces, closure and blocker, the ghost's parts and colours, the pieces lifted and laid with their exact poses, and the open ends and joins afterwards. The record is gzipped JSON, \`{ blueprints, corpus, layouts }\`. The track pieces and their outlines were derived from LDraw parts by the pipeline, modified from LDraw by measuring them.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| \`${USERS_DOUBLE_LINE}\` | ${DOUBLE_LINE_AUTHOR} | ${USERS_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${CLOSURE_ANSWERS}\` |`,
    "",
  ].join("\n");
}
