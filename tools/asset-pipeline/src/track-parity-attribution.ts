import { stat } from "node:fs/promises";
import { join } from "node:path";

const TRACK_PARITY_ANSWERS = join(
  "packages",
  "test-fixtures",
  "track-parity",
  "typescript-track-answers.json.gz",
);
const REPLAYED_BY = "packages/client/src/edit/editor.test.ts";
const USERS_DOUBLE_LINE = "packages/import/test-data/my-twin-line-yard.ldr";
const DOUBLE_LINE_AUTHOR = "Brick Railroad tests";
const RUNS_AUTHOR = "lug-layout tests";
const USERS_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";

export async function renderTrackParityAttribution(repoRoot: string): Promise<string> {
  await stat(join(repoRoot, TRACK_PARITY_ANSWERS));
  await stat(join(repoRoot, USERS_DOUBLE_LINE));
  return [
    "## Track parity answers",
    "",
    `\`${TRACK_PARITY_ANSWERS}\` is a golden record, replayed by the track parity runs in \`${REPLAYED_BY}\`. It was recorded once, on main at 70debeff while the TypeScript track network and the TypeScript clear-closure search still existed, with both standing in for the layout module's (the runs' record mode, in the first commit of the pull request that removed them), and can't be written again. It holds 10 seeded runs of 48 steps, except runs 2, 3, 6 and 8. Run 2 ends at step 38, run 3 at step 25, run 6 at step 17 and run 8 at step 12. Those steps are recorded again. In runs 6 and 8 a Smart track drag there now keeps the run it draws up to laid track where no switch or crossing fits. In run 2 a drag there no longer lays a crossing far from the stroke, and lays nothing. In run 3 a drag that starts on a line and leaves past its open end now extends the line from that end, where it used to swap two of its straights for a switch. The runs end there because what the drag now lays sends the seeded driver down a different path, so their later steps no longer match the recorded ones. Run 3's step 10 and run 8's step 7 are recorded again because held track now joins an open end within 16 screen pixels of the pointer: each only hovers a held 9V straight, which now snaps onto that end with 1 join where it was recorded unsnapped. Each run opens a user's hand-edited world: a 9V straight at the origin, two runs of straights whose ℤ[ζ₁₆] coefficients pass int32 and exact doubles (Pell convergents of √2), a run whose last straight is repeated so that three ends meet at one point, and a plain run. It then imports a user's own double line and a user's one-straight model, and in each step lays a palette track piece at an open end, drags a stroke with the track tool, places one of the users' models, scans the loop closer and closes a loop, undoes, or only hovers. The record keeps what the editor and the world's track network held afterwards: the laid track, its open ends, the placements, and the network's members, joins, open ends, the ends at each open end's point and every laid end's partner, plus the loops offered and the one closed. The record is gzipped JSON, \`[{ seed, answers }]\`. The track pieces' ends were derived from LDraw parts by the pipeline, modified from LDraw by measuring them.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| \`${USERS_DOUBLE_LINE}\` | ${DOUBLE_LINE_AUTHOR} | ${USERS_LICENSE} |`,
    `| The user's one-straight model and hand-edited world, written inline in \`${REPLAYED_BY}\` | ${RUNS_AUTHOR} | ${USERS_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${TRACK_PARITY_ANSWERS}\` |`,
    "",
  ].join("\n");
}
